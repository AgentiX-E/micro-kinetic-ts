/**
 * Turn an engine ranking and a converted OpenRCA case into failure tuples.
 *
 * The deterministic engine ranks components; OpenRCA's scorer expects
 * `(datetime, component, reason)` tuples in chronological order. Two controller layers sit
 * between them because the engine's categories and its ranking both under-perform on the
 * OpenRCA telemetry:
 *
 * 1. Component ranking fuses the engine order with a sustained change-point anomaly score
 *    measured on the case's own series. The anomaly evidence recovers faults on pods and
 *    services whose metric profile the engine's graph prior misses, while the engine prior
 *    keeps JVM/OS components that the engine already separates.
 * 2. Onset time is taken from the strongest sustained change across all entities. Faults
 *    propagate to callers, so the globally strongest pulse tracks the injection minute even
 *    when the component attribution is imperfect.
 *
 * Both translations are pure functions so the producer's choices can be asserted without
 * re-running the engine.
 *
 * @module benchmarks/openrca-rank
 */

import type { OpenRcaCase, OpenRcaFailure, OpenRcaSeries, OpenRcaSystem } from './openrca-model.js';
import {
  detectOnsetFromSeries,
  fallbackQueryMidpointMs,
  OPENRCA_ONSET_PROFILES,
  scoreEntityAnomalies,
  selectGlobalOnsetTimes,
  type EntityAnomaly,
  type OnsetOptions,
} from './openrca-onset.js';
import {
  detectOpenRcaBankReasons,
  detectOpenRcaBankResidualSignal,
  detectOpenRcaTelecomSignal,
  familyScoresForCase,
  inferOpenRcaReasonFromScores,
  isOpenRcaAnomalyNoiseLabel,
} from './openrca-reason.js';

export { OPENRCA_ONSET_PROFILES } from './openrca-onset.js';

/** The minimal ranking shape the assembler reads (a structural subset of RootCauseResult). */
export interface OpenRcaRankedCause {
  readonly serviceId: string;
  readonly faultType?: { readonly category?: string };
}

/** Weight given to anomaly evidence over the engine prior, per system telemetry family. */
export const OPENRCA_ANOMALY_WEIGHTS: Readonly<Record<OpenRcaSystem, number>> = {
  Bank: 0.8,
  Market: 0.9,
  Telecom: 0.9,
};

/** Onset-detector options with ambient engineering families excluded from anomaly scores. */
function anomalyOptions(system: OpenRcaSystem): OnsetOptions {
  return {
    ...OPENRCA_ONSET_PROFILES[system],
    includeLabel: (label) => !isOpenRcaAnomalyNoiseLabel(system, label),
  };
}

/** Engine-rank decay scale in the fusion prior (`1 / (1 + rank / scale)`). */
const ENGINE_RANK_SCALE = 5;

/** Minimum replica peak before a balanced Market replica group may map to its service. */
export const OPENRCA_MARKET_SERVICE_MIN_PEAK = 3;
/** Minimum sibling balance (`minPeak / maxPeak`) for a service-level fault. */
export const OPENRCA_MARKET_SERVICE_BALANCE = 0.4;

const MARKET_REPLICA_PATTERN = /^([a-z][a-z0-9]*)-(\d+)$/;

function replicaBase(entity: string): string | null {
  const match = MARKET_REPLICA_PATTERN.exec(entity);
  return match === null ? null : match[1]!;
}

/**
 * Promote a Market base service when the lead replica's siblings are balanced.
 *
 * A service-level fault hits every replica of the deployment, so all sibling pods
 * show comparable anomaly peaks while a pod-level fault leaves one pod clearly
 * ahead of its siblings. When the fused lead is a replica whose sibling group is
 * both strong and balanced, the base service becomes the root-cause candidate.
 */
export function promoteBalancedMarketService(
  order: readonly string[],
  entityNames: readonly string[],
  peaks: ReadonlyMap<string, number>,
): string[] {
  const top = order[0];
  if (top === undefined) return [...order];
  const base = replicaBase(top);
  if (base === null) return [...order];
  if (!entityNames.includes(base)) return [...order];
  const siblings = entityNames.filter((entity) => replicaBase(entity) === base);
  if (siblings.length < 2) return [...order];
  let maxPeak = 0;
  let minPeak = Number.POSITIVE_INFINITY;
  for (const sibling of siblings) {
    const peak = peaks.get(sibling) ?? 0;
    if (peak > maxPeak) maxPeak = peak;
    if (peak < minPeak) minPeak = peak;
  }
  if (maxPeak < OPENRCA_MARKET_SERVICE_MIN_PEAK) return [...order];
  if (minPeak / maxPeak < OPENRCA_MARKET_SERVICE_BALANCE) return [...order];
  return [base, ...order.filter((entity) => entity !== base)];
}

/**
 * Pick the onset timestamp of one component within the query window.
 *
 * Returns the peak sustained-change bucket across the component's own series. When no
 * series shows a sustained change the query's midpoint is used, which is the least-assuming
 * point inside the declared range.
 */
export function detectComponentOnset(
  series: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
): number {
  return (
    detectOnsetFromSeries(series, queryStartMs, queryEndMs) ??
    fallbackQueryMidpointMs(queryStartMs, queryEndMs)
  );
}

/**
 * Rank candidate component names by fusing engine order with anomaly evidence.
 *
 * Every entity in the case and every engine candidate is eligible. Anomaly peaks are scaled
 * by the case's largest peak so they live in `[0, 1]`; the engine prior decays as
 * `1 / (1 + rank / 5)`. Ties are broken by raw anomaly peak and then by name, so the result
 * is deterministic even when no telemetry evidence exists (empty scores fall back to the
 * sorted entity names).
 */
export function rankOpenRcaComponents(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  ranking: readonly OpenRcaRankedCause[],
  anomalies: readonly EntityAnomaly[] = scoreEntityAnomalies(
    data.entities,
    data.queryStartMs,
    data.queryEndMs,
    anomalyOptions(system),
  ),
): string[] {
  const weight = OPENRCA_ANOMALY_WEIGHTS[system];
  const engineOrder: string[] = [];
  const engineIndex = new Map<string, number>();
  for (const cause of ranking) {
    if (!engineIndex.has(cause.serviceId)) {
      engineIndex.set(cause.serviceId, engineOrder.length);
      engineOrder.push(cause.serviceId);
    }
  }
  const peakByEntity = new Map<string, number>();
  let maxPeak = 0;
  for (const anomaly of anomalies) {
    peakByEntity.set(anomaly.entity, anomaly.peak);
    if (anomaly.peak > maxPeak) maxPeak = anomaly.peak;
  }
  const candidates = new Set<string>([...Object.keys(data.entities), ...engineOrder]);
  const scored = [...candidates].map((entity) => {
    const peak = peakByEntity.get(entity) ?? 0;
    const anomalyScore = maxPeak > 0 ? peak / maxPeak : 0;
    const rank = engineIndex.get(entity);
    const engineScore = rank === undefined ? 0 : 1 / (1 + rank / ENGINE_RANK_SCALE);
    return { entity, peak, score: weight * anomalyScore + (1 - weight) * engineScore };
  });
  scored.sort((a, b) => b.score - a.score || b.peak - a.peak || (a.entity < b.entity ? -1 : 1));
  const ordered = scored.map((entry) => entry.entity);
  return system === 'Market'
    ? promoteBalancedMarketService(ordered, Object.keys(data.entities), peakByEntity)
    : ordered;
}

/**
 * Assemble the query's predicted failure tuples from the engine ranking.
 *
 * The number of tuples always equals the query's declared failure count: the scorer's
 * object count is part of the protocol and a short list scores zero even when its entries
 * are right. Component slots come from the fused ranking; time slots come from the global
 * onset peaks, which are separated enough that a single pulse cannot fill two failures.
 */
export function selectOpenRcaFailures(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  ranking: readonly OpenRcaRankedCause[],
): OpenRcaFailure[] {
  const anomalies = scoreEntityAnomalies(
    data.entities,
    data.queryStartMs,
    data.queryEndMs,
    anomalyOptions(system),
  );
  const ordered = rankOpenRcaComponents(system, data, ranking, anomalies);
  const onsetTimes = selectGlobalOnsetTimes(anomalies, data.failureCount);
  const fallbackTime = fallbackQueryMidpointMs(data.queryStartMs, data.queryEndMs);
  const familyScores =
    system === 'Bank' ? new Map<string, number>() : familyScoresForCase(system, data);
  const telecomSignal = system === 'Telecom' ? detectOpenRcaTelecomSignal(data) : null;
  const bankSignals = system === 'Bank' ? detectOpenRcaBankReasons(data) : [];
  const bankResidual = system === 'Bank' ? detectOpenRcaBankResidualSignal(data) : null;

  const failures: OpenRcaFailure[] = [];
  const anomalyByEntity = new Map(anomalies.map((entry) => [entry.entity, entry]));
  const usedComponents = new Set<string>();
  for (let index = 0; index < data.failureCount; index += 1) {
    const signal = index === 0 ? telecomSignal : null;
    const bankSlot = system === 'Bank' ? bankSignals[index] : undefined;
    const bankReason =
      system === 'Bank' ? (bankSignals[index]?.reason ?? bankResidual?.reason) : undefined;
    const rankedComponent =
      ordered.find((entity) => !usedComponents.has(entity)) ??
      ordered[index] ??
      ordered[ordered.length - 1] ??
      'unknown';
    const component = signal?.component ?? bankSlot?.component ?? rankedComponent;
    usedComponents.add(component);
    const ownPeak = anomalyByEntity.get(component)?.peakTimeMs ?? null;
    let timeMs =
      data.failureCount === 1
        ? (onsetTimes[0] ?? fallbackTime)
        : (ownPeak ?? onsetTimes[index] ?? fallbackTime);
    if (signal !== null && signal.reason !== 'CPU fault') timeMs = signal.eventTimeMs;
    if (bankSlot !== undefined && bankSlot.timeMs !== null) timeMs = bankSlot.timeMs;
    const reason =
      signal?.reason ?? bankReason ?? inferOpenRcaReasonFromScores(system, familyScores, component);
    failures.push({
      timeMs,
      component,
      reason,
    });
  }

  return failures.sort((a, b) => {
    if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
    if (a.component < b.component) return -1;
    if (a.component > b.component) return 1;
    return 0;
  });
}
