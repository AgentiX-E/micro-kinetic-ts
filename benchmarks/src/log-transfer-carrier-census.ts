/**
 * The `logTransfer` carrier census on FSE'26.
 *
 * ## Question
 *
 * The log callee-transfer term (`logTransfer`) moves a reporting caller's error-log credit to the callee
 * whose inbound latency explains the report, when the caller itself carries a non-zero latency share. On
 * the 22 FSE'26 misses the term is the largest head-minus-truth contribution on three cases (the 554
 * carrier census, register the earlier record). This module replays the term from each case's raw logs and raw
 * `traceEdgeLatency` so a runner can verify the replay against the recorded credits, and lists the
 * caller→callee origins behind every credit so the three cases can be profiled.
 *
 * ## What the replay takes from the record, and why
 *
 * The term's inputs are the log-share map (`computeLogScores`), the latency-share map
 * (`computeEdgeLatencyScores`) and the call graph. The latency share replays from raw `traceEdgeLatency`
 * exactly (verified in a previous revision through {@link replayLatScores}). The log share additionally reads
 * each service's anomaly score through the endpoint single-witness gate; that anomaly score is the one
 * the ranking formula records as `selfAnomalyLog1p` (the slope is `log1p(anomaly)`), so the census reads
 * `anomaly = expm1(slope)` from the same case's recorded terms and replays the log term from raw logs
 * with it. The replay still verifies the engine's log arithmetic against the recorded `log` term on every
 * candidate, and the transfer arithmetic against the recorded `logTransfer` term on every candidate.
 *
 * ## No arms
 *
 * The census is descriptive: it adopts nothing, changes no option and gates no candidate.
 *
 * @module benchmarks/log-transfer-carrier-census
 */

import { buildFSE26CallGraph, toFSE26LogEntry } from '../../src/kinetic/benchmarks/index.js';
import {
  computeLogCalleeTransferScores,
  computeLogScores,
  DEFAULT_LOG_NORMALISATION,
  LOG_TRANSFER_CALLEE_LATENCY_FLOOR,
  LOG_TRANSFER_CALLER_LATENCY_FLOOR,
} from '../../src/tree/index.js';

import type { CallEdge } from '../../src/core/index.js';
import { DEFAULT_FSE26_LOG_MODE, DEFAULT_FSE26_LOG_TRANSFER_WEIGHT } from './fse26-cli.js';
import type { RawLatCase, TermTriple } from './lat-carrier-census.js';
import { replayLatScores } from './lat-carrier-census.js';

/** One raw log row as the FSE'26 bridge writes it. */
export interface TransferLogEntry {
  readonly timestamp: number;
  readonly service: string;
  readonly level: string;
  readonly message: string;
}

/** The raw case fields the census reads: the latency replay fields plus logs and trace edges. */
export interface RawLogTransferCase extends RawLatCase {
  /** Injection instant in Unix milliseconds (`0` = unknown, no time filter). */
  readonly injectTimeMs: number;
  /** Raw log rows; absent when the case carries none. */
  readonly logs?: readonly TransferLogEntry[];
  /** Trace-derived call edges (`[caller, callee]`). */
  readonly traceEdges?: readonly (readonly [string, string])[];
}

/** The log-transfer weight the FSE'26 runner declares (engine default is 0, off). */
export const FSE26_LOG_TRANSFER_WEIGHT = DEFAULT_FSE26_LOG_TRANSFER_WEIGHT;

/** The replayed term maps of one case. */
export interface LogTransferReplay {
  /** Replayed log shares keyed by service (`[0, 1]`, as `computeLogScores` returns them). */
  readonly logScores: ReadonlyMap<string, number>;
  /** Replayed latency shares keyed by callee (`[0, 1]`, as `replayLatScores` returns them). */
  readonly latencyScores: ReadonlyMap<string, number>;
  /** Replayed signed `logTransfer` slopes keyed by service (negative at the caller, positive at the callee). */
  readonly transfer: ReadonlyMap<string, number>;
}

/** One caller→callee credit of the transfer, with the shares that admitted it. */
export interface TransferOrigin {
  readonly caller: string;
  readonly callee: string;
  /** The caller's log share moved to the callee (positive). */
  readonly amount: number;
  /** The caller's own log share. */
  readonly callerLogShare: number;
  /** The caller's own latency share (at least the caller floor). */
  readonly callerLatencyShare: number;
  /** The callee's latency share (at least the callee floor). */
  readonly calleeLatencyShare: number;
}

/** Deterministic code-unit order of two service ids; the machine locale must not decide an order. */
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The case's call graph edges: the static Train Ticket topology layered with the trace edges. */
export function callEdgesOf(raw: RawLogTransferCase): readonly CallEdge[] {
  return buildFSE26CallGraph(Object.keys(raw.metrics), raw.traceEdges).edges;
}

/**
 * Sum the recorded SLOPE (`value`, not `weight × value`) of one term name over a candidate's triples.
 *
 * A triple whose weight is `null` is an absent term and contributes nothing. The slope is what the
 * census compares its replay against: the recorded `selfAnomalyLog1p` slope is `log1p(anomaly)`, the
 * recorded `log` slope is the log share, the recorded `lat` slope is the latency share and the recorded
 * `logTransfer` slope is the signed transfer.
 */
export function termSlope(terms: readonly TermTriple[], name: string): number {
  let total = 0;
  for (const [termName, weight, value] of terms) {
    if (termName !== name || weight === null || value === null) continue;
    total += value;
  }
  return total;
}

/**
 * The anomaly context the case's recorded `selfAnomalyLog1p` proves: `anomaly = expm1(slope)` per
 * candidate service. Only the endpoint single-witness gate reads it, and it reads `log1p(anomaly)`,
 * which is the recorded slope itself.
 */
export function anomalyContextFromTerms(
  candidates: readonly { readonly id: string; readonly terms: readonly TermTriple[] }[],
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const candidate of candidates) {
    scores.set(candidate.id, Math.expm1(termSlope(candidate.terms, 'selfAnomalyLog1p')));
  }
  return scores;
}

/**
 * Replay the case's `log`, `lat` and `logTransfer` maps from its raw logs and raw edges.
 *
 * The log share is `computeLogScores` under the FSE'26 configuration (`logicHttpEndpoint` mode, `max`
 * normalisation, the full call graph as joint context, the anomaly context supplied by the caller). The
 * latency share is {@link replayLatScores} under its FSE'26 configuration. The transfer is the engine's
 * own `computeLogCalleeTransferScores` at its default floors.
 */
export function replayLogTransfer(
  raw: RawLogTransferCase,
  anomalyScores: ReadonlyMap<string, number>,
): LogTransferReplay {
  const nodeIds = new Set(Object.keys(raw.metrics));
  const edges = callEdgesOf(raw);
  const logs = (raw.logs ?? []).map(toFSE26LogEntry);
  const logScores = computeLogScores(
    logs,
    nodeIds,
    raw.injectTimeMs,
    DEFAULT_FSE26_LOG_MODE,
    { edges, anomalyScores },
    undefined,
    DEFAULT_LOG_NORMALISATION,
  );
  const latencyScores = replayLatScores(raw).scores;
  const transfer = computeLogCalleeTransferScores({ logScores, latencyScores, edges, nodeIds });
  return { logScores, latencyScores, transfer };
}

/** The argmax outbound callee of one caller, ties broken to the smaller service id. */
function bestCallee(
  callees: readonly string[],
  latencyScores: ReadonlyMap<string, number>,
): { callee: string; share: number } {
  let callee = callees[0]!;
  let share = latencyScores.get(callee) ?? 0;
  for (let index = 1; index < callees.length; index++) {
    const candidate = callees[index]!;
    const candidateShare = latencyScores.get(candidate) ?? 0;
    if (candidateShare > share || (candidateShare === share && candidate < callee)) {
      callee = candidate;
      share = candidateShare;
    }
  }
  return { callee, share };
}

/**
 * The caller→callee origins behind a transfer map, in deterministic (caller, callee) code-unit order.
 *
 * Mirrors `computeLogCalleeTransferScores` rule for rule: a caller with a positive log share and a
 * latency share at or above `callerFloor` moves its whole log share to the outbound neighbour with the
 * largest latency share when that share is at or above `calleeFloor`; self-edges and endpoints outside
 * the rankable set are ignored, and ties break to the smaller service id. The census profiler reads
 * the origins; the engine remains the owner of the transfer it replays.
 */
export function transferOrigins(
  logScores: ReadonlyMap<string, number>,
  latencyScores: ReadonlyMap<string, number>,
  edges: readonly CallEdge[],
  nodeIds: ReadonlySet<string>,
  callerFloor: number = LOG_TRANSFER_CALLER_LATENCY_FLOOR,
  calleeFloor: number = LOG_TRANSFER_CALLEE_LATENCY_FLOOR,
): TransferOrigin[] {
  const outbound = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    const list = outbound.get(edge.from);
    if (list === undefined) outbound.set(edge.from, [edge.to]);
    else list.push(edge.to);
  }
  const origins: TransferOrigin[] = [];
  for (const [caller, amount] of logScores) {
    if (!(amount > 0) || !nodeIds.has(caller)) continue;
    const callerLatencyShare = latencyScores.get(caller) ?? 0;
    if (callerLatencyShare < callerFloor) continue;
    const callees = outbound.get(caller);
    if (callees === undefined) continue;
    const { callee, share } = bestCallee(callees, latencyScores);
    if (share < calleeFloor) continue;
    origins.push({
      caller,
      callee,
      amount,
      callerLogShare: amount,
      callerLatencyShare,
      calleeLatencyShare: share,
    });
  }
  // One origin per caller (the log-share map has one entry per service), so caller id is a total order.
  return origins.sort((a, b) => compareIds(a.caller, b.caller));
}
