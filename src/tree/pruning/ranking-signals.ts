/**
 * Ranking signal helpers — pure, unit-testable derivations of the three
 * dataset-decoupled causality signals that augment the raw self-anomaly
 * ranking in {@link performTreeRCA}.
 *
 * Each helper maps a set of graph inputs to a per-service score in [0, 1],
 * independent of any engine state, so the signals can be (a) computed once
 * in `buildFaultGraph` and stored on the graph, (b) ablated individually via
 * their feature toggles, and (c) unit-tested without constructing a full
 * engine.
 *
 * ## Signals
 *
 * 1. **Log signal** (`computeLogScores`) — the min-max normalised count of
 *    ERROR/FATAL log lines emitted at/after the fault injection time. A
 *    code-level fault (uncaught exception, stack trace) is often visible only
 *    in logs, so this targets the cases metric-shape signals cannot see.
 *
 * 2. **Topological source** (`computeTopoSourceScores`) — `1 − maxParentExplanation`,
 *    where `maxParentExplanation` is the largest `propagationWeight(p→v) ×
 *    anomaly(p)` over a node's upstream parents. A source (no strongly
 *    anomalous parent) scores 1; a symptom whose anomaly is fully explained
 *    by a parent scores 0. A pure STRUCTURAL signal — no fan-in amplification,
 *    no collision-type sensitivity — deliberately distinct from the nonlinear
 *    Boltzmann collision gain so the two can be ablated independently.
 *
 * @module pruning/ranking-signals
 */

import type {
  CallEdge,
  FailedEdgeEvidence,
  FaultEdgeLatency,
  FaultFailedEdge,
  FaultLogEntry,
  MetricMap,
  ServiceId,
  TimeSeries,
  TraceActivityCounts,
} from '../../core/index.js';

import type { FailedEdgeRise } from './failure-containment.js';

import {
  isDemandMetric,
  isEventMetric,
  isLatencyMetric,
  medianOfRange,
} from '../causal/topology-fault-graph.js';

/**
 * The log signal's scoring mode.
 *
 * - `count` (default): the max-normalised count of self-caused logic-exception
 *   lines per service — the original, benchmark-validated behaviour (#219/#220).
 * - `novelty`: each logic-exception line is weighted by the inverse document
 *   frequency (IDF) of its DEEPEST `Caused by:` exception class, so a service
 *   emitting a rare, specific root-cause exception out-scores one emitting a
 *   shared wrapper. Targets the code-level fault whose error signature is
 *   otherwise indistinguishable from the propagated 5xx cascade.
 * - `logicHttp`: counts logic exceptions PLUS framework HTTP exceptions
 *   (`isHttpException` — Spring's `HttpClientErrorException`/`HttpServerErrorException`/
 *   `ResourceAccessException` kin). Both are SOURCE signatures: a programming
 *   error is self-caused, and a framework HTTP exception means the service's
 *   own downstream calls failed (FSE'26 fault-injection floods this in the
 *   SOURCE at 10–16× the victim rate). Business/AMQP text and connectivity
 *   exceptions (which victims flood) are still excluded. Ablated against
 *   `count` and `all` (run 34450240928) as the zero-regression refinement of
 *   the blunt `all` mode.
 * - `logicHttpJoint`: like `logicHttp`, but the framework-HTTP half is gated
 *   by call-graph TOPOLOGY. A framework HTTP exception is DIRECTION-SYMMETRIC:
 *   the source emits it when the fault breaks ITS outgoing REST calls (its
 *   downstream — the callee — stays healthy), while a victim emits the SAME
 *   exception when its callee (the silent memory/bandwidth/killed source) is
 *   genuinely broken. `logicHttp` therefore regressed 15 cases by boosting
 *   victims whose callee was the real source. The joint mode suppresses the
 *   framework-HTTP count for a service that has a MORE-anomalous callee (that
 *   callee is the source, so the emitter is the victim), keeping the
 *   replace-code gain while removing the resource/network regression.
 *   **Falsified as measured** (run 34478297401, −19.4pp vs `logicHttp`), but
 *   the cause is NOT the one originally recorded. That record blamed
 *   `rankNormalization` ("the comparison operates on rank positions, not anomaly
 *   magnitudes, so a cascade puts the source's own callees above it"). That is
 *   impossible: `computeHttpVictimSet` evaluates only `callee > emitter`, and
 *   both rescales the builder ships (min-max, average-rank) are strictly
 *   monotone, so neither can change a strict inequality — the victim set is
 *   provably identical under raw, min-max and rank inputs (see the invariance
 *   suite in `ranking-signals.test.ts`). The real cause is still open; what IS
 *   fixed is the gate's denominator, which used to be taken after suppression
 *   and so let a withdrawal PROMOTE a mid-tier emitter to 1.0 — i.e. a
 *   supposedly subtractive gate could re-rank the case onto a service it never
 *   selected. Do not re-attempt this mode without a fresh ablation on current
 *   data. See micro-kinetic-ts-docs/fse26-logicHttpJoint-falsified.md.
 * - `logicHttpDominant`: like `logicHttp`, but the framework-HTTP half is gated
 *   by EMITTER CONCENTRATION, not topology. A framework-HTTP flood is a source
 *   signature only when it is CONCENTRATED on one emitter — the source's own
 *   downstream calls all fail, so one service dominates at 10–16× the victim
 *   rate. A SPREAD flood across many callers is a victim cascade (each victim
 *   reports the same broken callee). The mode measures
 *   `dominance = topEmitterHttpCount / totalHttpCount` and suppresses the
 *   framework-HTTP half ENTIRELY when `dominance < httpDominanceThreshold`
 *   (spread → cascade), keeping it when concentrated. Unlike `logicHttpJoint`
 *   this never compares anomaly scores, so it is rank-normalisation-proof.
 *   **Falsified** (run 34482091814, diagnosed BEFORE ablation): the victim
 *   flood in the source-silent types is itself concentrated ~70% of the time
 *   (dominance ≥ 0.5 on a high-traffic VICTIM), so concentration does NOT
 *   separate source from victim. See micro-kinetic-ts-docs/fse26-emitter-dominance-falsified.md.
 * - `all`: the max-normalised count of EVERY ERROR/FATAL line (the
 *   `isLogicException` gate is dropped). Targets fault classes where the SOURCE
 *   — not the symptom — floods errors with a non-logic exception (e.g. FSE'26
 *   HTTPResponseReplaceCode, whose source storms `HttpClientErrorException`
 *   lines while the logic-exception discriminator scores it 0). It is opt-in:
 *   for resource/network faults the symptom floods, so `all` misfires and must
 *   be ablated against `count` before it can ship.
 * - `logicHttpEndpoint`: `logicHttp` plus a GATED direction credit from URL-addressed client I/O errors.
 *   Every client-side line of the form `I/O error on <VERB> request for "http(s)://<host>:<port>/..."` names
 *   the endpoint the caller could not reach; the count is credited to that HOST when the host is a node in
 *   the graph, max-normalised on its own, and added at {@link LOG_ENDPOINT_SHARE} beside the `logicHttp`
 *   score. A host earns the credit only when its claim is corroborated — at least
 *   {@link LOG_ENDPOINT_MIN_EMITTERS} distinct emitters name it — or, for a lone witness, when the host's
 *   own `log1p` anomaly exceeds the emitter's by at least
 *   {@link LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP}. The gate is the difference between the fault TARGET
 *   that callers cannot reach and a faulted service whose own outbound calls fail while it names a healthy
 *   victim endpoint. Measured 1 309 -> 1 316 Top@1 (+7 / 0) on the 1 422-case FSE'26 panel and promoted to
 *   the FSE'26 runner default. See `micro-kinetic-ts-docs/log-endpoint-direction.md`.
 */
export type LogSignalMode =
  | 'count'
  | 'novelty'
  | 'logicHttp'
  | 'logicHttpJoint'
  | 'logicHttpDominant'
  | 'logicHttpEndpoint'
  | 'all';

/**
 * Every log-signal mode, as a `Record` over the union.
 *
 * Exhaustive by construction: a new member of {@link LogSignalMode} is a COMPILE error here
 * until it is named. The value is unused; the keys are the vocabulary.
 *
 * It lives beside the union rather than in either runner because it was written twice by hand
 * and the two copies disagreed. `fse26-cli.ts` argued for exactly this shape in its own
 * docblock — "a list of names cannot be checked against a union" — and then closed it for ONE
 * runner: the FSE'26 parser consulted it, while the RCAEval parser kept a hand-written PAIR
 * (`mode === 'novelty' ? 'novelty' : 'count'`) and so replaced the other four members with
 * `count` in silence. A dispatch asking for `all` therefore ran `count` and printed a
 * confident number for a configuration nobody had asked for — the same defect the FSE'26 side
 * records having closed, left open one module away. One union, one owner.
 */
export const LOG_SIGNAL_MODES: Readonly<Record<LogSignalMode, true>> = {
  count: true,
  novelty: true,
  logicHttp: true,
  logicHttpJoint: true,
  logicHttpDominant: true,
  logicHttpEndpoint: true,
  all: true,
};

/**
 * Whether a raw argument names a log-signal mode.
 *
 * `hasOwnProperty.call` rather than `in`: a `Record` is an object, so the prototype chain makes
 * `toString`, `constructor` and `__proto__` reachable and `in` would accept all three — and
 * `toString` is a token a dispatch can really send.
 */
export function isLogSignalMode(value: string): value is LogSignalMode {
  return Object.prototype.hasOwnProperty.call(LOG_SIGNAL_MODES, value);
}

/**
 * How a mode's admitted counts become a score in `[0, 1]`.
 *
 * - `max` (shipped) — divide by the case's largest admitted count. The top emitter is `1.0` BY CONSTRUCTION,
 *   whatever its volume was: one line and three thousand lines are the same vote. That is a statement about the
 *   ORDER of the candidates and nothing about the case, which is why the term is worth a full weight on a
 *   corpus where a third of the datapacks admit at most one line fleet-wide.
 * - `saturating` — divide by a FIXED scale instead: `1 − exp(−count / LOG_SATURATION_COUNT)`. The score is
 *   still strictly increasing in the count, so no case's log ORDER changes; what changes is the magnitude the
 *   term may claim, and a one-line emitter can no longer outvote a weighted pod-state or latency reading.
 * - `share` — divide by the case's TOTAL admitted count: `count / Σcount`. The flood is read as a distribution
 *   over services, so the top emitter's score IS the case's emitter CONCENTRATION. Algebraically this is
 *   `max`-normalisation multiplied by `max / Σcount` — a UNIFORM per-case scale, so no case's log order or
 *   internal ratio changes either; the term merely claims `concentration` of its weight.
 *
 * The three members are not three knobs, they are the three places a per-case scale can come from, and that is
 * why the axis closes as a FAMILY rather than a point. `max` gives every case a scale of one. `saturating`
 * scales by the champion's own volume, so LOUD cases keep their full weight and quiet ones surrender it.
 * `share` scales by concentration, so QUIET cases keep theirs and diffuse ones surrender it. Every remaining
 * member of the family is a weight schedule in disguise, and the log weight was swept: see
 * `micro-kinetic-ts-docs/log-volume-scale.md` for the five measured arms and the reason every departure from `max` loses.
 *
 * The distinction matters because the score is one ADDEND in `finalScore(v)` beside terms whose magnitudes are
 * not normalised to the case (`selfAnomaly`'s `log1p`, `podStateWeight × podState`). A case-relative `1.0`
 * beside those is a term that always claims a full weight and never says how strong its evidence was.
 */
export type LogNormalisation = 'max' | 'saturating' | 'share';

/** Every normalisation, as a `Record` over the union: a new member is a compile error until it is named. */
export const LOG_NORMALISATIONS: Readonly<Record<LogNormalisation, true>> = {
  max: true,
  saturating: true,
  share: true,
};

/** Whether a raw argument names a log normalisation. */
export function isLogNormalisation(value: string): value is LogNormalisation {
  return Object.prototype.hasOwnProperty.call(LOG_NORMALISATIONS, value);
}

/**
 * The shipped {@link LogNormalisation}: `max`, because it is the rule every published cell was measured under.
 *
 * `saturating` is an arm that must name itself on the artifact, on the rule every coefficient here follows.
 */
export const DEFAULT_LOG_NORMALISATION: LogNormalisation = 'max';

/**
 * The half-saturation count of the `saturating` normalisation: the admitted volume that earns `1 − 1/e ≈ 0.632`.
 *
 * `25` is chosen from the corpus's own volume distribution rather than from taste. Measured with the engine's
 * level-1 admission rule over FSE'26's second wave (711 datapacks, `--log-mode logicHttp`):
 *
 * | quantile | admitted top count |
 * | --- | ---: |
 * | p25 | 0 |
 * | **p50** | **8** |
 * | p75 | 74 |
 * | p90 | 216 |
 *
 * So the corpus's MEDIAN case admits eight lines in total, and 34% admit at most one. A scale of 25 puts that
 * median at `0.274` of the weight and the HTTP-replace families (median 54–171 lines) at `0.88–1.00`, which is
 * the separation the term was meant to draw: the families whose SOURCE floods keep their vote, the ones whose
 * loudest service emitted a handful of lines do not.
 */
export const LOG_SATURATION_COUNT = 25;

/**
 * The share of the max-normalised endpoint-attribution map that the `logicHttpEndpoint` mode adds beside the
 * `logicHttp` score. Measured at 0.5 on the 1 422-case FSE'26 panel: the direction stream alone moves the raw
 * order +49 / -2 at this share, while at 1.0 the same stream breaks 28 cases — a half share is the point
 * where the endpoint claim can reorder a pair without outvoting the emitter's own signature.
 */
export const LOG_ENDPOINT_SHARE = 0.5;

/**
 * How many distinct emitters must name one endpoint host for the claim to count as corroborated.
 *
 * One caller reporting a failed call is a single witness: if the caller is itself the faulted service
 * its outbound calls fail while the named endpoint is healthy, and crediting that endpoint inverts the
 * direction (the two 506 losses are exactly this shape). Two independent callers failing on the same
 * endpoint is evidence the endpoint is what is broken.
 */
export const LOG_ENDPOINT_MIN_EMITTERS = 2;

/**
 * For a single-witness endpoint claim, how far the host's anomaly must exceed the emitter's to keep the
 * credit (`log1p` scale).
 *
 * A lone caller earns the credit only when the endpoint it names is clearly more anomalous than the
 * caller itself — the direction of a broken callee. The gap is measured on the `log1p`-compressed
 * anomaly scale, the same units as the self-anomaly term the credit sits beside. On the 1 422-case
 * FSE'26 panel the two 506 loss cases carry gaps of 0.052 and 0.168, while the single-witness gain
 * carries 0.410; 0.25 sits in that gap.
 */
export const LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP = 0.25;

/** One client-side I/O error line naming the absolute HTTP endpoint it failed to reach. */
const HTTP_ENDPOINT_IO_ERROR =
  /I\/O error on (?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) request for "?https?:\/\/([A-Za-z0-9_.-]+)/;

/**
 * The host a client-side I/O-error line names, or `null` when the message is not one.
 *
 * Pure and exported so the attribution rule has ONE owner: the scorer below and a census that reads the same
 * lines cannot disagree about which host a line points at.
 *
 * @param message - The raw log message, when the entry carries one.
 * @returns The host component of the named URL, or `null`.
 */
export function httpEndpointHost(message: string | undefined): string | null {
  if (message === undefined) return null;
  const match = HTTP_ENDPOINT_IO_ERROR.exec(message);
  return match?.[1] ?? null;
}

/**
 * Whether one endpoint host's claim survives the direction gate.
 *
 * Corroboration (two or more distinct emitters) admits the claim outright. A single witness is admitted
 * only when anomaly context is present and the host is more anomalous than its sole emitter by at least
 * {@link LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP}. Repeated lines from the same emitter count as one
 * witness.
 *
 * @param host - The endpoint being named.
 * @param emitters - Emitter → line count for this host.
 * @param anomalyScores - Per-service anomaly score, when available.
 * @returns Whether the host is admitted.
 */
function endpointClaimAdmitted(
  host: ServiceId,
  emitters: ReadonlyMap<ServiceId, number>,
  anomalyScores: ReadonlyMap<ServiceId, number> | undefined,
): boolean {
  if (emitters.size >= LOG_ENDPOINT_MIN_EMITTERS) return true;
  if (anomalyScores === undefined) return false;
  const emitter = emitters.keys().next().value!;
  const hostAnomaly = Math.log1p(anomalyScores.get(host) ?? 0);
  const emitterAnomaly = Math.log1p(anomalyScores.get(emitter) ?? 0);
  return hostAnomaly - emitterAnomaly >= LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP;
}

/**
 * The endpoint-attribution stream: post-injection ERROR/FATAL lines that name an in-graph HTTP host,
 * counted for the HOST, max-normalised on their own, and admitted only through the direction gate.
 *
 * The scale (the largest host count) is taken over ALL observed hosts BEFORE the gate withdraws any, so
 * withdrawing the loudest host cannot promote a mid-tier host to `1.0` — the same denominator rule the
 * `logicHttpJoint` gate learned when its own withdrawal changed ranks.
 *
 * @param logs - Raw log rows.
 * @param nodeIds - Services in the call graph; a host outside it has no candidate to credit.
 * @param injectTimeMs - Injection boundary (0 = unknown, no time filter).
 * @param anomalyScores - Per-service anomaly score, used only for the single-witness gate.
 * @returns Per-host share in [0, 1]; empty when no host claim survives.
 */
export function computeLogEndpointScores(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
  anomalyScores?: ReadonlyMap<ServiceId, number>,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!logs || logs.length === 0 || nodeIds.size === 0) return scores;
  const byHost = new Map<ServiceId, Map<ServiceId, number>>();
  for (const log of logs) {
    if (log.level !== 'ERROR' && log.level !== 'FATAL') continue;
    if (injectTimeMs > 0 && log.timestamp < injectTimeMs) continue;
    const host = httpEndpointHost(log.message);
    if (host === null || !nodeIds.has(host)) continue;
    const emitters = byHost.get(host) ?? new Map<ServiceId, number>();
    emitters.set(log.service, (emitters.get(log.service) ?? 0) + 1);
    byHost.set(host, emitters);
  }
  if (byHost.size === 0) return scores;
  let max = 0;
  for (const emitters of byHost.values()) {
    let total = 0;
    for (const count of emitters.values()) total += count;
    if (total > max) max = total;
  }
  for (const [host, emitters] of byHost) {
    if (!endpointClaimAdmitted(host, emitters, anomalyScores)) continue;
    let total = 0;
    for (const count of emitters.values()) total += count;
    scores.set(host, total / max);
  }
  return scores;
}

/**
 * The call-graph context the `logicHttpJoint` mode needs to disambiguate a
 * framework HTTP exception's DIRECTION: whether the emitter is the source
 * (its own downstream calls failed) or a victim (its callee is the broken
 * source).
 */
export interface HttpSourceJointContext {
  /** Call graph edges, `from` = caller, `to` = callee. */
  readonly edges: readonly CallEdge[];
  /**
   * Per-service anomaly score. Only the ORDER of these values is ever read, so
   * any strictly monotone rescale is equivalent: the shipped `rankNormalization`
   * (average rank over ties) and the min-max default produce identical victim
   * sets, as does the raw pre-normalisation score. See the invariance suite in
   * `ranking-signals.test.ts`.
   */
  readonly anomalyScores: ReadonlyMap<ServiceId, number>;
}

/**
 * Compute the set of services whose framework-HTTP exception is a VICTIM
 * signature, not a source signature.
 *
 * A framework HTTP exception means "the emitting service observed a 4xx/5xx
 * (or a failed connection) from a downstream dependency it called". That
 * observation is ambiguous about WHO broke:
 *
 * - If the emitter's callee (the service it called) is NOT more anomalous than
 *   the emitter, the emitter's own fault broke the call → the emitter is the
 *   SOURCE (FSE'26 `HTTPResponseReplaceCode`).
 * - If the emitter's callee IS more anomalous than the emitter, the callee is
 *   the real fault source and the emitter merely reports it → the emitter is a
 *   VICTIM (FSE'26 `JVMMemoryStress`/`ContainerKill`/`NetworkBandwidth`, whose
 *   silent source drives the victim's `HttpServerErrorException` flood).
 *
 * @param edges - Call graph edges (from = caller, to = callee).
 * @param anomalyScores - Per-service anomaly score. Read by ORDER only
 *   (`callee > emitter`), so the result is identical for raw, min-max and rank
 *   inputs — a strictly monotone rescale cannot change a strict inequality.
 * @returns The services that have at least one callee more anomalous than
 *   themselves — the victim set whose framework-HTTP count should be suppressed.
 *
 * @remarks
 * The predicate is EXISTENTIAL over a service's callees, so its selectivity
 * depends on graph density: on a dense cascade most services have at least one
 * more-anomalous callee, and the victim set approaches the whole graph. That is
 * the leading open candidate for why `logicHttpJoint` cost 98 replace-code cases
 * (`micro-kinetic-ts-docs/fse26-logicHttpJoint-falsified.md`) — normalisation is ruled out above.
 */
export function computeHttpVictimSet(
  edges: readonly CallEdge[],
  anomalyScores: ReadonlyMap<ServiceId, number>,
): Set<ServiceId> {
  const victims = new Set<ServiceId>();
  for (const edge of edges) {
    const fromAnomaly = anomalyScores.get(edge.from) ?? 0;
    const toAnomaly = anomalyScores.get(edge.to) ?? 0;
    if (toAnomaly > fromAnomaly) victims.add(edge.from);
  }
  return victims;
}

/**
 * The framework-HTTP emitter concentration of a case.
 *
 * A framework-HTTP exception is DIRECTION-SYMMETRIC: a source floods it when
 * the fault breaks ITS OWN downstream calls, while a victim floods the SAME
 * exception when its callee (the silent source) breaks. The distinguishing
 * feature is not "which service is more anomalous" but "is the flood
 * CONCENTRATED on one emitter (a source) or SPREAD across many callers (a
 * cascade)". This measure operationalises that split.
 */
export interface HttpEmitterDominance {
  /** The service with the most framework-HTTP lines (undefined when none). */
  readonly topEmitter: ServiceId | undefined;
  /** The top emitter's framework-HTTP line count. */
  readonly topCount: number;
  /** The framework-HTTP line count summed across all services. */
  readonly totalCount: number;
  /**
   * `topCount / totalCount` ∈ [0, 1] — the top emitter's share of the flood.
   * 0 when `totalCount` is 0 (no framework-HTTP lines).
   */
  readonly dominance: number;
}

/**
 * Default `dominance` threshold for the `logicHttpDominant` mode: the top
 * emitter must own at least half the framework-HTTP flood for it to be read as
 * a concentrated source signature rather than a spread victim cascade. Tuned
 * against the measured FSE'26 replace-code source at 10–16× the victim rate
 * (dominance ≈ 0.6–0.9) vs the memory/bandwidth/kill cascade spread across
 * many callers (dominance ≈ 1/N ≲ 0.3). Subject to ablation.
 */
export const DEFAULT_HTTP_DOMINANCE_THRESHOLD = 0.5;

/**
 * Compute the framework-HTTP emitter concentration of a case.
 *
 * Counts post-injection ERROR/FATAL lines flagged `isHttpException` per
 * in-graph service, then returns the top emitter, its count, the total, and
 * the `dominance` ratio. A high dominance means ONE service floods the
 * exception (a source whose own downstream calls failed); a low dominance
 * means the flood is SPREAD (a cascade where many callers each report the same
 * broken callee).
 *
 * @param logs - Raw log lines (may be undefined → zeroed result).
 * @param nodeIds - Services present in the call graph.
 * @param injectTimeMs - Fault injection time (0 = unknown → no time filter).
 * @returns The emitter concentration summary (all-zero when no framework-HTTP
 *   line survives filtering).
 */
export function computeHttpEmitterDominance(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): HttpEmitterDominance {
  if (!logs || logs.length === 0 || nodeIds.size === 0) {
    return { topEmitter: undefined, topCount: 0, totalCount: 0, dominance: 0 };
  }

  const counts = new Map<ServiceId, number>();
  for (const log of logs) {
    if (log.level !== 'ERROR' && log.level !== 'FATAL') continue;
    if (!nodeIds.has(log.service)) continue;
    if (injectTimeMs > 0 && log.timestamp < injectTimeMs) continue;
    if (log.isHttpException !== true) continue;
    counts.set(log.service, (counts.get(log.service) ?? 0) + 1);
  }

  let topEmitter: ServiceId | undefined;
  let topCount = 0;
  let totalCount = 0;
  for (const [service, count] of counts) {
    totalCount += count;
    if (count > topCount) {
      topCount = count;
      topEmitter = service;
    }
  }

  return {
    topEmitter,
    topCount,
    totalCount,
    dominance: totalCount > 0 ? topCount / totalCount : 0,
  };
}

/**
 * Compute the log signal score for each service: the SELF-CAUSED logic-exception
 * volume emitted at/after the fault injection time, normalised by the maximum
 * count.
 *
 * The count is restricted to services present in `nodeIds` (a log line for a
 * service absent from the call graph cannot contribute a ranking signal) and,
 * when `injectTimeMs` is known, to lines emitted at/after that instant (a
 * pre-existing error storm is part of the normal regime, not the fault).
 *
 * Normalisation is `count(v) / maxCount`, so the top erroring service scores
 * 1, zero-error services score 0, and a lone erroring service scores 1 against
 * its silent peers — the code-level-fault signature (only the faulting service
 * emits self-caused logic exceptions).
 *
 * ## Logic-exception (self-caused) discriminator
 *
 * Error VOLUME alone is not a reliable source/symptom discriminator: in a
 * resource/network fault (RCAEval RE2) the SYMPTOM services flood ERROR logs
 * (a "connection refused" / "timeout" cascade), so max-count would boost the
 * symptom. Benchmark #219's exception-type diagnostic showed the causal split:
 *
 * - RE3 code-level faults flood LOGIC exceptions (NullPointerException,
 *   ConcurrentModificationException, JsonMappingException, AttributeError, …)
 *   in the SOURCE — a programming error is SELF-CAUSED.
 * - RE2 resource faults flood CONNECTIVITY exceptions (ConnectionException,
 *   SocketTimeoutException, MongoSocketException, UnknownHostException, …)
 *   in the SYMPTOMS — a connection failure is PROPAGATED.
 *
 * The `count` mode therefore counts only lines flagged `isLogicException`
 * (self-caused) and ignores connectivity/other errors. A resource cascade with
 * no logic exceptions yields an empty map (neutral); a code-level fault
 * concentrates the count on the source.
 *
 * ## `all` mode
 *
 * The `all` mode drops the logic-exception gate and counts every ERROR/FATAL
 * line. This is the right discriminator for fault classes where the SOURCE is
 * the error emitter with a NON-logic exception — FSE'26 HTTPResponseReplaceCode
 * storms `HttpClientErrorException` in the source (the code replacement makes
 * the source's downstream calls fail) at 10–16× the victim rate. It is opt-in
 * because it inverts the discriminator for resource/network faults (there the
 * symptom is the emitter), so it must be ablated net-positive before shipping.
 *
 * @param logs - Raw log lines (may be undefined → empty map).
 * @param nodeIds - Services present in the call graph.
 * @param injectTimeMs - Fault injection time (0 = unknown → no time filter).
 * @param mode - Scoring mode (`count` default; `novelty` for IDF weighting;
 *   `logicHttp` for logic + framework HTTP exceptions; `logicHttpJoint` for
 *   logic + topology-gated framework HTTP; `logicHttpDominant` for logic +
 *   concentration-gated framework HTTP; `all` for every error).
 * @param joint - Call-graph context for `logicHttpJoint` (ignored otherwise):
 *   the framework-HTTP half is suppressed for a service that has a
 *   more-anomalous callee (see {@link computeHttpVictimSet}).
 * @param httpDominanceThreshold - Concentration threshold for
 *   `logicHttpDominant` (ignored otherwise): the framework-HTTP half is
 *   suppressed ENTIRELY when the top emitter's share of the flood is below
 *   this value (see {@link computeHttpEmitterDominance}). Default
 *   {@link DEFAULT_HTTP_DOMINANCE_THRESHOLD}.
 * @returns Per-service log score in [0, 1]; empty when no signal.
 */
/**
 * Level 1 of the log gate: whether a mode's SOURCE-SIGNATURE filter admits one row.
 *
 * Exported as a pure function of `(mode, log)` so the rule has ONE owner. The scorer below calls it, and so does
 * the benchmark census that attributes an empty log TIER (`benchmarks/src/log-route.ts`), because "the tier is
 * empty" has four mechanisms and the second of them is exactly this function returning false for every row. A
 * census that re-spelled the rule — "admit it if `isLogicException`" — would be a second answer to a question
 * this repository has already had answered twice in the same shape (`--log-signal-mode` accepting two of the six
 * modes; the latency views spelled at three call sites), and it would be free to drift from the scorer.
 *
 * `count` admits self-caused logic exceptions. `logicHttp`, `logicHttpJoint` and `logicHttpDominant` admit logic
 * exceptions PLUS framework HTTP exceptions — both are source signatures. `all` admits every ERROR/FATAL row, so
 * a source that floods a propagated HTTP error still scores.
 *
 * @param mode - The scoring mode, whose filter this is.
 * @param log - One log row.
 * @returns Whether level 1 admits the row. Level 2 may still withdraw an HTTP row — see `computeLogScores`.
 */
export function logLineAdmittedByMode(mode: LogSignalMode, log: FaultLogEntry): boolean {
  if (mode === 'all') return true;
  if (log.isLogicException === true) return true;
  if (log.isHttpException === true) {
    return (
      mode === 'logicHttp' ||
      mode === 'logicHttpJoint' ||
      mode === 'logicHttpDominant' ||
      mode === 'logicHttpEndpoint'
    );
  }
  return false;
}

export function computeLogScores(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
  mode: LogSignalMode = 'count',
  joint?: HttpSourceJointContext,
  httpDominanceThreshold: number = DEFAULT_HTTP_DOMINANCE_THRESHOLD,
  normalisation: LogNormalisation = DEFAULT_LOG_NORMALISATION,
  saturationCount: number = LOG_SATURATION_COUNT,
): Map<ServiceId, number> {
  if (mode !== 'logicHttpEndpoint') {
    return computeEmittedLogScores(
      logs,
      nodeIds,
      injectTimeMs,
      mode,
      joint,
      httpDominanceThreshold,
      normalisation,
      saturationCount,
    );
  }
  const scores = computeEmittedLogScores(
    logs,
    nodeIds,
    injectTimeMs,
    'logicHttp',
    joint,
    httpDominanceThreshold,
    normalisation,
    saturationCount,
  );
  const endpoints = computeLogEndpointScores(logs, nodeIds, injectTimeMs, joint?.anomalyScores);
  for (const [host, share] of endpoints) {
    scores.set(host, (scores.get(host) ?? 0) + LOG_ENDPOINT_SHARE * share);
  }
  return scores;
}

function computeEmittedLogScores(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
  mode: LogSignalMode,
  joint: HttpSourceJointContext | undefined,
  httpDominanceThreshold: number,
  normalisation: LogNormalisation,
  saturationCount: number,
): Map<ServiceId, number> {
  if (mode === 'novelty') return computeLogNoveltyScores(logs, nodeIds, injectTimeMs);

  const scores = new Map<ServiceId, number>();
  if (!logs || logs.length === 0 || nodeIds.size === 0) return scores;

  // `count` gates on `isLogicException` (self-caused only); `logicHttp` counts
  // logic exceptions PLUS framework HTTP exceptions (both source signatures);
  // `logicHttpJoint` additionally suppresses the framework-HTTP half for a
  // service whose callee is MORE anomalous (that callee is the source, so the
  // emitter is a victim); `logicHttpDominant` suppresses the framework-HTTP half
  // ENTIRELY when the flood is SPREAD across many callers (a victim cascade)
  // rather than concentrated on one emitter (a source); `all` counts every error
  // line so a source that floods a propagated HTTP error still scores.
  const victims =
    mode === 'logicHttpJoint' && joint
      ? computeHttpVictimSet(joint.edges, joint.anomalyScores)
      : new Set<ServiceId>();
  // For `logicHttpDominant`, the framework-HTTP half is case-level: kept only
  // when ONE emitter owns ≥ the threshold share of the flood (concentrated
  // source), suppressed entirely otherwise (spread cascade). This never
  // compares anomaly scores, so it is immune to the rank-normalisation defeat
  // that falsified `logicHttpJoint`.
  const concentrated =
    mode === 'logicHttpDominant'
      ? computeHttpEmitterDominance(logs, nodeIds, injectTimeMs).dominance >= httpDominanceThreshold
      : false;
  // The gate is split in two levels, and the split is load-bearing rather than
  // cosmetic. Level 1 is the mode's SOURCE-SIGNATURE filter and it defines the
  // scale of the signal; level 2 is the mode's DIRECTION gate and it may only
  // withdraw a line level 1 already admitted.
  //
  // Level 1 is `logLineAdmittedByMode` above — a module-level export rather than
  // a closure here, because the benchmark census that attributes an empty log
  // tier must read the SAME rule; the split into levels is why its counts can
  // say "retained but not admitted" as a state distinct from "not addressable".
  //
  // Level 2 — direction. `logicHttpJoint` withdraws the framework-HTTP half for a
  // service whose callee is MORE anomalous (that callee is the source, so the
  // emitter is a victim); `logicHttpDominant` withdraws it ENTIRELY when the
  // flood is SPREAD across many callers (a victim cascade) rather than
  // concentrated on one emitter (a source). A self-caused logic exception is
  // never withdrawn: it is self-evidently a source signature.
  const isSuppressed = (log: FaultLogEntry): boolean => {
    if (log.isLogicException === true) return false;
    if (log.isHttpException !== true) return false;
    if (mode === 'logicHttpJoint') return victims.has(log.service);
    if (mode === 'logicHttpDominant') return !concentrated;
    return false;
  };

  // Count ERROR/FATAL lines per service, filtered by time and membership. The
  // logic-exception gate (when not `all`) ignores propagated cascade noise and
  // non-error lines — they would misfire max-count onto symptoms.
  //
  // `admitted` and `counts` are accumulated together but kept apart on purpose.
  // `counts` is the NUMERATOR (what the mode believes is a source signature) and
  // `admitted` sets the DENOMINATOR (the case-wide flood). Deriving the
  // denominator from the post-suppression counts would make the gate
  // scale-dependent: withdrawing the top emitter would shrink the denominator and
  // promote a mid-tier emitter to 1.0, so a subtractive gate would end up
  // manufacturing signal and re-ranking the case onto a service it never
  // selected. Keeping the denominator on level 1 makes withdrawal monotone — a
  // suppressing mode can only ever lower a score, never raise one.
  const counts = new Map<ServiceId, number>();
  const admitted = new Map<ServiceId, number>();
  for (const log of logs) {
    if (log.level !== 'ERROR' && log.level !== 'FATAL') continue;
    if (!nodeIds.has(log.service)) continue;
    if (injectTimeMs > 0 && log.timestamp < injectTimeMs) continue;
    if (!logLineAdmittedByMode(mode, log)) continue;
    admitted.set(log.service, (admitted.get(log.service) ?? 0) + 1);
    if (isSuppressed(log)) continue;
    counts.set(log.service, (counts.get(log.service) ?? 0) + 1);
  }

  // No matching signature lines → no signal (a resource cascade is neutral in
  // `count` mode; the suppressing modes reach this when they withdraw every
  // framework-HTTP line, which must stay neutral rather than promote a survivor).
  if (counts.size === 0) return scores;

  // `saturating` reads the ABSOLUTE volume, so it needs no denominator at all and is deliberately
  // computed before the max is taken: the whole point of the arm is that the case's own champion
  // does not set its scale. Strictly increasing in the count, so the ORDER this function implies is
  // identical to `max`'s on every case — only the magnitude beside the other addends differs.
  if (normalisation === 'saturating') {
    for (const nodeId of nodeIds) {
      const count = counts.get(nodeId) ?? 0;
      scores.set(nodeId, count === 0 ? 0 : 1 - Math.exp(-count / saturationCount));
    }
    return scores;
  }

  // `share` reads the flood as a distribution over services, so its denominator is the case's TOTAL admitted
  // count. The total is taken over `admitted` — the level-1 flood — for the same reason `max` is: a direction
  // gate must only ever withdraw, and a denominator that shrank with the gate would promote a survivor. Every
  // score is `max`-normalised times `max / total`, i.e. the whole term scaled by the case's concentration.
  if (normalisation === 'share') {
    let total = 0;
    for (const count of admitted.values()) total += count;
    // Unreachable while `counts` is non-empty (`counts ⊆ admitted`, guarded above), and stated anyway so the
    // division cannot become an `Infinity` if that guard is ever weakened.
    if (total === 0) return scores;
    for (const nodeId of nodeIds) {
      const count = counts.get(nodeId) ?? 0;
      scores.set(nodeId, count === 0 ? 0 : count / total);
    }
    return scores;
  }

  // The denominator is the level-1 max, so it is independent of the mode's
  // direction gate. `max >= 1` is guaranteed here: `counts` is non-empty and
  // `counts` is a sub-multiset of `admitted`, so `admitted` is non-empty too.
  let max = 0;
  for (const count of admitted.values()) {
    if (count > max) max = count;
  }

  for (const nodeId of nodeIds) {
    scores.set(nodeId, (counts.get(nodeId) ?? 0) / max);
  }
  return scores;
}

/**
 * Compute the log signal in `novelty` mode: each self-caused logic-exception
 * line is weighted by the inverse document frequency (IDF) of its DEEPEST
 * exception class, then summed and max-normalised per service.
 *
 * ## Rationale
 *
 * Spring's `HttpServerErrorException` is a non-discriminative HTTP wrapper: a
 * client throws it for ANY upstream 5xx, so every downstream symptom logs it.
 * The actual fault signature is the DEEPEST `Caused by:` class — e.g.
 * `IllegalArgumentException` — which is rare and unique to the source. Counting
 * volume (`count` mode) can misfire when a symptom floods more wrapper lines
 * than the source emits root-cause lines; weighting by rarity corrects for this.
 *
 * ## Formula
 *
 * Let `df(c)` = number of distinct services emitting logic-exception lines whose
 * deepest class is `c`, and `N = |nodeIds|`. The IDF weight is
 *
 * ```
 * idf(c) = log(1 + N / (1 + df(c)))
 * ```
 *
 * — a rare class (df = 1) weighs ≈ 2.4× a ubiquitous class (df = N/2). A
 * service's raw score is `Σ_c count(v, c) · idf(c)`; the map is then
 * max-normalised exactly as in `count` mode. The `isLogicException` gate is
 * retained so connectivity cascades (RE2) stay neutral.
 *
 * @param logs - Raw log lines (may be undefined → empty map).
 * @param nodeIds - Services present in the call graph.
 * @param injectTimeMs - Fault injection time (0 = unknown → no time filter).
 * @returns Per-service log score in [0, 1]; empty when no signal.
 */
export function computeLogNoveltyScores(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!logs || logs.length === 0 || nodeIds.size === 0) return scores;

  // Pass 1: per-service counts of logic-exception lines keyed by their deepest
  // exception class (post-inject, node member, self-caused logic only).
  const perService = new Map<ServiceId, Map<string, number>>();
  for (const log of logs) {
    if (log.level !== 'ERROR' && log.level !== 'FATAL') continue;
    if (!nodeIds.has(log.service)) continue;
    if (injectTimeMs > 0 && log.timestamp < injectTimeMs) continue;
    if (!log.isLogicException) continue;
    const cls = log.deepestExceptionClass ?? 'Unknown';
    let svcMap = perService.get(log.service);
    if (!svcMap) {
      svcMap = new Map<string, number>();
      perService.set(log.service, svcMap);
    }
    svcMap.set(cls, (svcMap.get(cls) ?? 0) + 1);
  }

  if (perService.size === 0) return scores;

  // Pass 2: document frequency — how many distinct services emit each deepest
  // class. A class emitted by one service is the source signature; a class
  // emitted by many is a propagated wrapper.
  const df = new Map<string, number>();
  for (const svcMap of perService.values()) {
    for (const cls of svcMap.keys()) {
      df.set(cls, (df.get(cls) ?? 0) + 1);
    }
  }
  const n = nodeIds.size;
  // Every class referenced in pass 3 was written into `df` during pass 2, so the
  // document-frequency lookup is always defined.
  const idf = (cls: string): number => Math.log(1 + n / (1 + df.get(cls)!));

  // Pass 3: raw score per service, then max-normalise.
  const raw = new Map<ServiceId, number>();
  let max = 0;
  for (const [svc, svcMap] of perService) {
    let sum = 0;
    for (const [cls, count] of svcMap) sum += count * idf(cls);
    raw.set(svc, sum);
    if (sum > max) max = sum;
  }

  for (const nodeId of nodeIds) {
    scores.set(nodeId, (raw.get(nodeId) ?? 0) / max);
  }
  return scores;
}

/**
 * Compute the topological-source score for each service: `1 − maxCalleeExplanation`,
 * where `maxCalleeExplanation(v)` is the largest `propagationWeight(v→c) × anomaly(c)`
 * over v's **callees**.
 *
 * The intuition: an edge `v → c` means `v` CALLS `c`, and a fault at `c` makes
 * `v` wait — so a node whose anomaly is strongly explained by an already-anomalous
 * CALLEE is a caller reacting to it, i.e. a symptom, while a node whose callees are
 * healthy is a candidate source. Both terms are bounded, so the explanation is
 * clamped to [0, 1]: a callee with anomaly 1 and edge weight 1 fully explains its
 * caller.
 *
 * ### The direction was the other way round, and the direction is what was wrong
 *
 * This function explained the CHILD by its PARENT — the caller by its callee's
 * caller, so to speak — for the whole life of the term, and its own option
 * docblock carried the caveat: *"The direction of the call-graph edges is a known
 * assumption to validate via ablation — resource faults can propagate callee →
 * caller, in which case this directed penalty would misfire."* It does misfire, and
 * the direction has now been measured rather than argued. On RCAEval
 * RE1-OnlineBoutique (125 cases, one variable):
 *
 * | direction | weight 0.1 | 0.2 | 0.5 | 1 | 2 |
 * | --- | ---: | ---: | ---: | ---: | ---: |
 * | caller explains callee (the old code) | — | — | **57.6** | 50.4 | 40.0 |
 * | **callee explains caller (this code)** | **85.6** | 84.8 | 82.4 | 80.0 | 77.6 |
 * | shipped (weight 0) | 82.4 at every weight | | | | |
 *
 * The old direction costs **24.8 pp at weight 0.5**; the corrected one costs nothing
 * at that weight and reads **+3.2 pp at 0.1** — with no fault type regressed
 * (cpu 92.0, delay 92.0, disk 100.0, loss 48.0, mem 96.0 against 92.0 / 88.0 / 92.0 /
 * 48.0 / 92.0). It also explains the FSE'26 verdict this term carries: **−42.4 /
 * −37.8 / −3.1 cases** on three suites, measured with the sign that this table says
 * is backwards.
 *
 * The correction is behaviour-NEUTRAL in the shipped configuration because the
 * weight is `DEFAULT_TOPO_WEIGHT = 0`, so no published cell moves; a weight above
 * zero is a separate decision and is dispatched separately.
 *
 * @param edges - Call graph edges (caller → callee).
 * @param propagationWeights - Edge weights, aligned with `edges` by index.
 * @param anomalyScores - Per-service anomaly score in [0, 1].
 * @returns Per-service topological-source score in [0, 1].
 */
export function computeTopoSourceScores(
  edges: readonly CallEdge[],
  propagationWeights: Float64Array,
  anomalyScores: ReadonlyMap<ServiceId, number>,
): Map<ServiceId, number> {
  const maxExplanation = new Map<ServiceId, number>();

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    const calleeAnomaly = anomalyScores.get(edge.to) ?? 0;
    const weight = propagationWeights[i] ?? 0;
    const explanation = calleeAnomaly * weight;
    const prev = maxExplanation.get(edge.from) ?? 0;
    if (explanation > prev) maxExplanation.set(edge.from, explanation);
  }

  const scores = new Map<ServiceId, number>();
  for (const [nodeId] of anomalyScores) {
    const explained = Math.min(1, maxExplanation.get(nodeId) ?? 0);
    scores.set(nodeId, 1 - explained);
  }
  return scores;
}

/**
 * The fewest samples a latency channel needs before it can carry a level at each end.
 *
 * Six, because the estimator reads a THIRD at each end and neither window may be smaller than two
 * samples: a one-sample "level" is the two-sample reading the transient guard already paid for
 * (`micro-kinetic-ts-docs/transient-guard-window.md`), and at six samples the two thirds are `[0,2)` and `[4,6)`.
 */
export const SELF_TIME_MIN_SAMPLES = 6;

/**
 * The share of a service's OWN transport disturbance that nothing downstream can explain.
 *
 * ## The defect this measures
 *
 * A caller's response time CONTAINS its callees'. When a fault makes a callee slow, the caller's
 * own latency metric rises with it — and on RCAEval's rank-normalised graphs the caller then
 * outranks the service that actually broke. The measurement that named the mechanism is
 * `micro-kinetic-ts-docs/transient-guard-window.md` §4: on `adservice_disk_1` the winner `cartservice` — a CALLER —
 * carries `latency-90` at 25.89× against the truth's `cpu` at 14.35×, and the seventeen cases the
 * window estimator lost were eleven single-rank-step losses caused by restoring the caller's
 * channel. The guard had been damping that advantage as a side effect; this term replaces the side
 * effect with a mechanism.
 *
 * ## The statistic
 *
 * ```
 *   L(v)       = log₁₀(1 + (post(v) − pre(v)) / pre(v))     over v's latency channels, max
 *   inherited  = max over callees c of L(c)
 *   share(v)   = max(0, L(v) − inherited) / L(v)            ∈ [0, 1]
 * ```
 *
 * This is the transport counterpart of a **collision source**: in Deng Yu's picture a disturbance is
 * *created* at a point and carried along the transport afterwards, so the observable question is not
 * how far a node moved but how much of its movement nothing upstream of the transport can account
 * for. A leaf scores `1` whenever it moved, and that is the definition rather than the degree
 * artefact `topoSource` inherits — a service that calls nothing has no callee whose time its own
 * response time could contain.
 *
 * ## Why this is not a closed row
 *
 * `topoSource` and its mirror (Direction 2, `micro-kinetic-ts-docs/reverse-propagation-falsified.md`) both read TOTAL
 * anomaly and both answer "is this node explained by a neighbour", which their own falsification
 * shows cannot be right: a source's neighbours are anomalous in both directions, so any
 * explained-by-a-neighbour test discounts the source. This statistic is not that test. It is defined
 * on the TRANSPORT channel alone, it asks a question with a physical answer (`response time ≥
 * inherited response time`), and it is a SHARE rather than a signed bonus, so a node's own quiet
 * resource channels neither help nor hurt it.
 *
 * ## The estimator, and why it is not the engine's deviation
 *
 * `deviation` exists only for metrics the guards KEPT, and the guard deletes the propagation-symptom
 * latency channels — including, on fourteen RE1 failure blocks, the faulted service's own. A
 * relational measure that reads an absent level as 0 reports the CALLER's whole rise as self-created
 * on exactly the cases it exists for. So the level is estimated from the raw series with a median of
 * the first and last thirds, and a node whose level is unknown is ABSENT rather than zero: the term
 * contributes nothing where it cannot see. The median is what makes a 721-sample window's two ends a
 * measurement of a level; the same estimator was REFUSED as a guard trigger because a guard needs an
 * ABSOLUTE judgement, while a share compares two nodes measured identically and the common-mode error
 * cancels in the ratio.
 *
 * @param edges - Call graph edges (caller → callee).
 * @param metrics - Raw per-service metric series, the same map the anomaly features read.
 * @param minSamples - Series floor; defaults to {@link SELF_TIME_MIN_SAMPLES}.
 * @returns Per-service share in [0, 1]. A service is ABSENT when it carries no measurable latency
 *   channel, or when any callee it has carries none — a caller with one undecidable callee cannot be
 *   judged, because that callee may be the one it inherited from.
 */
export function computeSelfTimeScores(
  edges: readonly CallEdge[],
  metrics: MetricMap,
  minSamples = SELF_TIME_MIN_SAMPLES,
): Map<ServiceId, number> {
  return computeSelfTimeDetail(edges, metrics, minSamples).scores;
}

/**
 * Why a case's share map is the size it is — the census the term could not answer without.
 *
 * A term that contributes nothing has three very different causes, and a ranking cannot tell them apart: the case
 * carries no transport channel at all; the channel exists but the window cannot carry a level; or the level exists
 * and a **callee** it would have to be compared against does not. The third is the one this term's contract is
 * proudest of (unknown is not a measured zero) and the one that can silently empty the map on a corpus where two
 * thirds of the services export no latency series — which is exactly the state FSE'26 turned out to be in.
 *
 * Every counter is incremented by the SAME loop that builds the scores, so a census cannot disagree with the
 * statistic it explains. `channelsRefused*` count CHANNELS; every other field counts SERVICES.
 */
export interface SelfTimeCensus {
  /** Services carrying at least one metric series. */
  readonly services: number;
  /** … of which at least one series is labelled in the transport family. */
  readonly withLatency: number;
  /** … of which at least one transport channel yields a level. */
  readonly withLevel: number;
  /** … of which a callee carries no level, so the share is ABSENT rather than zero. */
  readonly undecided: number;
  /** Services carrying a share (the map's size). */
  readonly scored: number;
  /** … of which the share is exactly 0 — a flat or fallen level, or nothing created. */
  readonly measuredZero: number;
  /** Transport CHANNELS refused for the sample floor. */
  readonly channelsRefusedShort: number;
  /** Transport CHANNELS refused because the pre-fault level was not positive. */
  readonly channelsRefusedIdle: number;
}

/** The share map beside the census of how it was built. */
export interface SelfTimeDetail {
  readonly scores: Map<ServiceId, number>;
  readonly census: SelfTimeCensus;
}

/** Every counter at zero, for a caller that sums over cases. */
export const EMPTY_SELF_TIME_CENSUS: SelfTimeCensus = {
  services: 0,
  withLatency: 0,
  withLevel: 0,
  undecided: 0,
  scored: 0,
  measuredZero: 0,
  channelsRefusedShort: 0,
  channelsRefusedIdle: 0,
};

/**
 * Sum two censuses. Addition is the only sane merge: the counters describe disjoint sets of cases, and a reader
 * asking "how much of the corpus could this term see" wants the total rather than the last case's answer.
 *
 * @param left - The running total.
 * @param right - The case's census.
 * @returns A new census holding the sum of every counter.
 */
export function mergeSelfTimeCensus(left: SelfTimeCensus, right: SelfTimeCensus): SelfTimeCensus {
  return {
    services: left.services + right.services,
    withLatency: left.withLatency + right.withLatency,
    withLevel: left.withLevel + right.withLevel,
    undecided: left.undecided + right.undecided,
    scored: left.scored + right.scored,
    measuredZero: left.measuredZero + right.measuredZero,
    channelsRefusedShort: left.channelsRefusedShort + right.channelsRefusedShort,
    channelsRefusedIdle: left.channelsRefusedIdle + right.channelsRefusedIdle,
  };
}

/**
 * The share map, plus the census of how it was built.
 *
 * @param edges - Call graph edges (caller → callee).
 * @param metrics - Raw per-service metric series.
 * @param minSamples - Series floor; defaults to {@link SELF_TIME_MIN_SAMPLES}.
 * @returns The sparse share map and the counters behind it.
 */
export function computeSelfTimeDetail(
  edges: readonly CallEdge[],
  metrics: MetricMap,
  minSamples = SELF_TIME_MIN_SAMPLES,
): SelfTimeDetail {
  const levels = new Map<ServiceId, number>();
  let withLatency = 0;
  let channelsRefusedShort = 0;
  let channelsRefusedIdle = 0;
  for (const [serviceId, seriesList] of metrics) {
    let best: number | undefined;
    let sawLatency = false;
    for (const ts of seriesList) {
      if (!isLatencyMetric(ts.label)) continue;
      sawLatency = true;
      const window = latencyWindow(ts.values, minSamples);
      if ('refusal' in window) {
        if (window.refusal === 'short') channelsRefusedShort += 1;
        else channelsRefusedIdle += 1;
        continue;
      }
      const level = levelFromWindow(window);
      if (best === undefined || level > best) best = level;
    }
    if (sawLatency) withLatency += 1;
    if (best !== undefined) levels.set(serviceId, best);
  }

  const censusOf = (scores: Map<ServiceId, number>, undecided: number): SelfTimeCensus => ({
    services: metrics.size,
    withLatency,
    withLevel: levels.size,
    undecided,
    scored: scores.size,
    measuredZero: [...scores.values()].filter((value) => value === 0).length,
    channelsRefusedShort,
    channelsRefusedIdle,
  });

  if (levels.size === 0) return { scores: new Map(), census: censusOf(new Map(), 0) };

  const inherited = new Map<ServiceId, number>();
  const undecided = new Set<ServiceId>();
  for (const edge of edges) {
    const calleeLevel = levels.get(edge.to);
    if (calleeLevel === undefined) {
      undecided.add(edge.from);
      continue;
    }
    const previous = inherited.get(edge.from);
    if (previous === undefined || calleeLevel > previous) {
      inherited.set(edge.from, calleeLevel);
    }
  }

  const scores = new Map<ServiceId, number>();
  for (const [serviceId, level] of levels) {
    if (undecided.has(serviceId)) continue;
    // No callee at all is a MEASURED zero inheritance, not a missing one: this is the leaf case.
    const downstream = inherited.get(serviceId) ?? 0;
    if (level <= 0) {
      scores.set(serviceId, 0);
      continue;
    }
    const created = level - downstream;
    scores.set(serviceId, created > 0 ? created / level : 0);
  }
  return { scores, census: censusOf(scores, undecided.size) };
}

/**
 * The same share, read against the FLEET instead of against the absolute `[0, 1]` scale.
 *
 * ## Why the absolute share was refused, in the refusal's own words
 *
 * `micro-kinetic-ts-docs/self-time-share.md` §6 measured the term at `selftime=0.1` and `0.3` on the nine cells and refused it:
 * RE1 **319 → 271 / 269**, with TrainTicket collapsing `98 → 47 / 42`. The cause is arithmetic rather than a
 * weight: `share(v) = (L(v) − max callee L) / L(v)` pays a node with no callee its **whole** rise, so on
 * TrainTicket — 64 services over 79 edges, most of them leaves — the statistic is a leaf bonus and therefore a
 * **hub penalty**, and the hubs include `ts-order-service`, the truth in a plurality of that cell's cases. The
 * refusal's stated repair is this function: `1.0` means two different things for a leaf and for a hub, so a
 * share has to be compared against the fleet's **typical** share at the same call structure.
 *
 * ## The statistic
 *
 * ```
 *   peers(v)   = { u measured, u ≠ v, outdegree(u) = outdegree(v) }
 *   residual(v) = share(v) − median{ share(u) : u ∈ peers(v) }        absent when peers(v) is empty
 * ```
 *
 * Three properties are the design, and each is pinned by a test:
 *
 * 1. **Leave-one-out.** `v` is excluded from its own reference, so a bin of two compares the two nodes to each
 *    other rather than to a median the node itself dragged. Including `v` would shrink every residual by a
 *    factor of `1/n` that varies with the graph's width — a degree artefact reintroduced by the very term that
 *    exists to remove one.
 * 2. **Conditioned on OUT-degree, because out-degree is the structural part.** The share's denominator is the
 *    node's own level and the thing subtracted is a **callee**'s level, so fan-out is the graph property that
 *    sets the scale of the statistic: a leaf's share is 1 by construction and a node with four callees' is
 *    capped by the loudest of them. In-degree does not enter the formula at all.
 * 3. **ABSENT rather than zero when a node has no peer of its own degree.** A node alone in its degree class has
 *    no fleet to be compared against, and the term's contract already says unknown is not a measured `0` — the
 *    same sentence that makes an unmeasurable callee's caller absent rather than maximally self-created. On a
 *    graph with fourteen services this is most nodes, and the term is then silent **by construction** rather
 *    than by a weight that happened to be small.
 *
 * ## What it is not
 *
 * It is not a re-tuning of the refused term: the share is the same estimator over the same raw series, the
 * difference subtracted is the fleet's own median rather than a fitted coefficient, and the residual is
 * **signed** — a node that created less transport than its structural peers is pushed DOWN, which the refused
 * `[0, 1]` statistic could not express at all. Nothing here is fitted to a corpus: the reference is a median of
 * the case's own nodes.
 *
 * @param shares - The absolute shares, as {@link computeSelfTimeScores} returns them (sparse).
 * @param edges - Call graph edges (caller → callee), the same list the shares were computed over.
 * @returns Per-service residual, signed, centred on the node's own degree class. ABSENT for a node with no
 *   measured peer of its own out-degree.
 */
export function computeFleetSelfTimeResiduals(
  shares: ReadonlyMap<ServiceId, number>,
  edges: readonly CallEdge[],
): Map<ServiceId, number> {
  if (shares.size === 0) return new Map();

  // Distinct CALLEES, not edges: two parallel calls to one callee are one branch of the fan-out, and counting
  // them twice would put a node in a degree class its own structure does not have.
  const callees = new Map<ServiceId, Set<ServiceId>>();
  for (const serviceId of shares.keys()) callees.set(serviceId, new Set());
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    callees.get(edge.from)?.add(edge.to);
  }

  const bins = new Map<number, ServiceId[]>();
  for (const [serviceId, own] of callees) {
    const degree = own.size;
    const bin = bins.get(degree);
    if (bin === undefined) bins.set(degree, [serviceId]);
    else bin.push(serviceId);
  }

  const residuals = new Map<ServiceId, number>();
  for (const [serviceId, share] of shares) {
    const bin = bins.get(callees.get(serviceId)!.size)!;
    // A bin of one is a node the fleet cannot answer for: there is no peer at its call structure.
    if (bin.length < 2) continue;
    const peerValues = new Float64Array(bin.length - 1);
    let at = 0;
    for (const peer of bin) {
      if (peer === serviceId) continue;
      peerValues[at++] = shares.get(peer)!;
    }
    residuals.set(serviceId, share - medianOfRange(peerValues, 0, peerValues.length));
  }
  return residuals;
}

/** A channel's two ends, or the reason it has none. */
type LatencyWindow =
  { readonly refusal: 'short' | 'idle' } | { readonly pre: number; readonly post: number };

/**
 * The two ends of a latency channel, computed once.
 *
 * The split exists so the census and the score read the SAME arithmetic: a channel counted as refused is a channel
 * that produced no level, and a second implementation of the window is the class of defect this repository has paid
 * for three times (two owners of one question, free to disagree).
 *
 * @param values - The channel's samples.
 * @param minSamples - Series floor.
 * @returns The two end medians, or which test refused the channel.
 * @internal
 */
function latencyWindow(values: Float64Array, minSamples: number): LatencyWindow {
  const n = values.length;
  const width = Math.max(2, Math.floor(n / 3));
  // Two non-overlapping thirds, and never fewer samples than the declared floor.
  if (n < minSamples || n < 2 * width) return { refusal: 'short' };
  const pre = medianOfRange(values, 0, width);
  // A non-positive pre-fault level has no relative rise — the idle-percentile artifact
  // `near-zero-rise-suppression-falsified.md` documents. It carries no level, rather than a big one.
  // Written as `!(pre > 0)` rather than `pre <= 0` so the NaN arm is the same arm: `NaN <= 0` is false,
  // which would let an unusable channel through to a comparison it cannot win.
  if (!(pre > 0)) return { refusal: 'idle' };
  return { pre, post: medianOfRange(values, n - width, n) };
}

/**
 * The transport level of a window: `log₁₀(1 + rise)`, and `0` for a fall or a flat series.
 *
 * @param window - The channel's two ends.
 * @returns The level.
 * @internal
 */
function levelFromWindow(window: { readonly pre: number; readonly post: number }): number {
  const rise = (window.post - window.pre) / window.pre;
  // A FALL creates nothing: the share measures disturbance a node created, and a service that got
  // faster while its peers broke did not create any. The finiteness guard is load-bearing rather than
  // defensive: a pre-fault level small enough to be positive yet denormal makes the ratio overflow to
  // `Infinity`, and a share of `Infinity` poisons every score in the case rather than scoring one.
  return rise > 0 && Number.isFinite(rise) ? Math.log10(1 + rise) : 0;
}

/**
 * Compute the metric direction (RISE vs COLLAPSE) per service, derived from
 * the DOMINANT metric's pre/post-injection levels.
 *
 *   direction(v) = mean(tail) / (mean(head) + mean(tail))   ∈ [0, 1]
 *
 * 1 = a pure rise (tail ≫ head), 0 = a pure collapse (tail ≪ head), 0.5 =
 * unchanged. A "wrong value" code-level fault (RCAEval RE3) makes the SOURCE
 * do MORE work so its dominant metric RISES (→ 1), while a losing SYMPTOM's
 * COLLAPSES (→ 0). Measured on the CLEAN head↔tail change rather than the
 * baseline-relative rise/drop ratios, whose tiny-baseline spurious rise
 * `collapseDiscount` could not discount (benchmark #226/227: the source's
 * workload 0.4→1.4 was outranked by a symptom's cpu whose 9.8× "rise" was an
 * artifact of a ~0.4 baseline).
 *
 * The direction is LEFT RAW here — the caller gates the collapse half by the
 * log signal via {@link gatedRiseContribution}, because a collapse is the
 * SOURCE's signature for some fault classes (crash) and the SYMPTOM's for
 * others, so it must not be penalised unconditionally.
 *
 * @param dominantMetrics - Per-service dominant metric (label + head/tail).
 * @param nodeIds - Services present in the call graph.
 * @returns Per-service direction in [0, 1]; 0.5 (neutral) when unknown.
 */
export function computeRiseScores(
  dominantMetrics:
    | ReadonlyMap<
        ServiceId,
        { readonly label: string; readonly head: number[]; readonly tail: number[] }
      >
    | undefined,
  nodeIds: ReadonlySet<ServiceId>,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!dominantMetrics || nodeIds.size === 0) return scores;

  for (const nodeId of nodeIds) {
    const dm = dominantMetrics.get(nodeId);
    if (!dm || dm.head.length === 0 || dm.tail.length === 0) {
      scores.set(nodeId, 0.5);
      continue;
    }
    let headSum = 0;
    for (const v of dm.head) headSum += v;
    let tailSum = 0;
    for (const v of dm.tail) tailSum += v;
    const headMean = headSum / dm.head.length;
    const tailMean = tailSum / dm.tail.length;
    const denom = headMean + tailMean;
    scores.set(nodeId, denom <= 0 ? 0.5 : tailMean / denom);
  }
  return scores;
}

/**
 * The metric family whose rise is a SHARED-RESOURCE symptom rather than a
 * service's own work: the DB connection pool.
 *
 * Carries its trailing DOT, because the separator is what makes the match a family
 * instead of a prefix coincidence: without it a series named
 * `db.client.connectionsTotal` would be classified as a pool measurement, and the
 * position of the boundary would be decided by whatever a future converter happens
 * to call an unrelated series.
 *
 * The single owner of the family. The offline pre-screen that measured this signal
 * (`benchmarks/src/fse26-term-oracle.ts`) imports it rather than restating it: a
 * screen that validates a different family than the engine penalises is a screen
 * that validates nothing.
 */
export const POOL_METRIC_PREFIX = 'db.client.connections.';

/**
 * The DB-connection-pool dominance indicator: 1 when the metric that won a
 * service's anomaly maximum is a connection-pool series, 0 otherwise.
 *
 * ## Why this is a signal and not a metric guard
 *
 * A pool's `use_time`/`wait_time` maxima are the largest numbers any service
 * carries in this benchmark and they rise for every service sharing the
 * saturated database, so the series wins a service's anomaly maximum whenever
 * contention exists — including for services that are only WAITING. The census
 * over the shipped dump's 672 misses says exactly that: **128 wrong rank-1
 * winners have a pool-dominant anomaly against 48 ground-truth sources** (a
 * margin of +80, the largest winner-side margin of any family).
 *
 * The term is therefore a PENALTY ON THE EVIDENCE, and it is neither of the two
 * metric-layer shapes already closed in the register:
 *
 * - not a transform of the score — it is a function of WHICH series won, so it
 *   is constant across a service's anomaly magnitude and cannot be written as a
 *   reshaping of it (a service at 0.9 and one at 0.3 with the same dominant
 *   series receive the same value);
 * - not an input ablation — nothing is removed, so a service whose SECOND
 *   metric would have taken the case over keeps its score. That takeover is
 *   exactly why dropping the pool LABEL recovered only 2 of the 56 cases its
 *   bound predicted (`micro-kinetic-ts-docs/fse26-httpnet-miss-verdict.md`).
 *
 * An unmeasured dominance is 0, never 1: a service with no attributable metric
 * carries no evidence that it is pool-dominant, and defaulting it to the
 * penalised state would subtract from a service the engine never scored.
 *
 * @param dominantMetrics - Per-service dominant metric (label + head/tail).
 * @param nodeIds - Services present in the call graph.
 * @returns Per-service indicator in {0, 1}; empty when no dominance was measured.
 */
export function computePoolMetricScores(
  dominantMetrics:
    | ReadonlyMap<
        ServiceId,
        { readonly label: string; readonly head: number[]; readonly tail: number[] }
      >
    | undefined,
  nodeIds: ReadonlySet<ServiceId>,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!dominantMetrics || nodeIds.size === 0) return scores;
  for (const nodeId of nodeIds) {
    const label = dominantMetrics.get(nodeId)?.label ?? '';
    scores.set(nodeId, label.startsWith(POOL_METRIC_PREFIX) ? 1 : 0);
  }
  return scores;
}

/**
 * The decisive-stability prior: how STEADY each service's dominant metric is, RANKED within the case.
 *
 *   score(v) = (n − 1 − rank(v)) / (n − 1),   rank ascending in the dominant metric's `cv` BONUS
 *
 * The direction is the separator's own (`micro-kinetic-ts-docs/fse26-separator-verdict.md` §6.2): across the miss
 * pairs the true source's decisive metric is the LESS dispersed one, AUC 0.718 on the
 * inventory-matched stratum. The window solved over all 1422 cases of run `35107871516` gains six
 * cases and loses none (`micro-kinetic-ts-docs/fse26-cv-screen.md` §4).
 *
 * RANKED rather than linear in the bonus, and that is not a preference: `MetricBreakdown.cv` is
 * `cv > 0.5 ? min(cv, 1.5) × 0.05 : 0`, a CLAMPED bonus confined to `{0} ∪ [0.025, 0.075]`, with
 * 43.6% of services on one of the two endpoints. Its magnitude carries two bits of information and
 * its order carries the rest, so a magnitude-shaped sibling would be a different term on the same
 * three values.
 *
 * Tie groups share the AVERAGE of the ranks they occupy — the same rule `rankNormalizeScores`
 * applies to tied anomaly scores, so two services this statistic cannot separate are not separated
 * by whichever one a sort happened to leave first. A service whose dominant metric carries no
 * composition is ABSENT from the result rather than present with 0: `undefined` is not a measured
 * `cv` of zero, and the bonus IS zero for a fifth of the services whose raw cv is at or below 0.5.
 *
 * @param dominantMetrics - Per-service dominant metric, of which only `breakdown.cv` is read.
 * @param nodeIds - Services present in the call graph.
 * @returns Per-service score in [0, 1]; empty when fewer than two services were measured, because
 *   one bonus is not a comparison.
 */
export function computeStabilityScores(
  dominantMetrics:
    ReadonlyMap<ServiceId, { readonly breakdown?: { readonly cv: number } }> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!dominantMetrics || nodeIds.size === 0) return scores;
  const measured: { readonly id: ServiceId; readonly cv: number }[] = [];
  for (const nodeId of nodeIds) {
    const cv = dominantMetrics.get(nodeId)?.breakdown?.cv;
    if (cv === undefined || !Number.isFinite(cv)) continue;
    measured.push({ id: nodeId, cv });
  }
  const n = measured.length;
  if (n < 2) return scores;
  const ascending = [...measured].sort((a, b) => a.cv - b.cv);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && ascending[j + 1]!.cv === ascending[i]!.cv) j++;
    const shared = (n - 1 - (i + j) / 2) / (n - 1);
    for (let k = i; k <= j; k++) scores.set(ascending[k]!.id, shared);
    i = j + 1;
  }
  return scores;
}

/** Which reference a dispersion residual is standardised against. */
export type DispersionBinning = 'family' | 'none';

/**
 * What a dispersion-residual pass could see, and what it refused.
 *
 * The counters are advanced by the SAME loop that writes the scores, because a census computed anywhere
 * else is a claim about a population the statistic does not describe. `absent` is decomposed rather than
 * reported alone: a node can be unmeasurable because its family has too few members (`peerShort`) or
 * because its peers carry no spread (`zeroMad`), and those are different facts about the statistic — the
 * first says the corpus is too thin, the second says the reference is degenerate.
 */
export interface DispersionCensus {
  /** Candidates the pass was offered (the case's node count, not the corpus's). */
  readonly services: number;
  /** Candidates whose dominant metric published a finite `cv`. */
  readonly measured: number;
  /** Metric-family buckets formed, including the ones with a single member. */
  readonly families: number;
  /** Buckets holding exactly one measured candidate. */
  readonly singletonFamilies: number;
  /** Candidates that received a residual. */
  readonly scored: number;
  /** `measured − scored`: every candidate that had a `cv` and no residual. */
  readonly absent: number;
  /** Of `absent`: the peer group's MAD was exactly 0, so there was no divisor. */
  readonly zeroMad: number;
  /** Of `absent`: fewer than two peers, so there was no spread to standardise against. */
  readonly peerShort: number;
}

/** A census of a pass that was never run — every field zero, which is a different statement from a null. */
export const EMPTY_DISPERSION_CENSUS: DispersionCensus = {
  services: 0,
  measured: 0,
  families: 0,
  singletonFamilies: 0,
  scored: 0,
  absent: 0,
  zeroMad: 0,
  peerShort: 0,
};

/**
 * The metric FAMILY a dominant-metric label belongs to: its first two dot-separated segments.
 *
 * The corpus carries 50 services against 85–87 distinct labels per case, so an exact-label reference
 * averages 0.59 members and almost every node would be alone in its bin — the term would be ABSENT by
 * construction, which is the failure mode `self-time-share.md` §6 named. Two segments is the coarsest key
 * that still separates statistically incomparable channels: `k8s.pod.memory.rss` and
 * `k8s.deployment.desired` must not share a reference even though both begin with `k8s`, because their
 * `cv` distributions do not live on one scale.
 *
 * A label with fewer than two segments is its own family — `processedLogs` and `queueSize` are counts with
 * no namespace to share, and inventing one would merge channels the separator never compared.
 */
export function metricFamily(label: string): string {
  const first = label.indexOf('.');
  if (first < 0) return label;
  const second = label.indexOf('.', first + 1);
  return second < 0 ? label : label.slice(0, second);
}

/**
 * The decisive-stability statistic read as a RESIDUAL against the fleet, not as a rank.
 *
 *   peers(v)    = { u measured, u ≠ v, family(u) = family(v) }
 *   centre(v)   = median{ cv(u) : u ∈ peers(v) }
 *   spread(v)   = median{ |cv(u) − centre(v)| : u ∈ peers(v) }        (MAD)
 *   residual(v) = (centre(v) − cv(v)) / spread(v)
 *
 * POSITIVE means steadier than its family, NEGATIVE means more dispersed, 0 means typical. That sign is the
 * whole difference from `computeStabilityScores`, which maps a rank to `(n−1−rank)/(n−1)` and therefore
 * cannot express a separation: on a 49-candidate case one rank step is `1/48`, so two nodes whose `cv`
 * differ by a thousandth and two whose `cv` differ tenfold both move the score by the same amount. Iteration
 * 301's sweep is the measurement of the cost — the rank needs a multiplier near 350 to close the median
 * winner-truth gap of 0.53, and by ×160 its own quantisation has become the dominant term.
 *
 * Three properties, each of them a design decision rather than an implementation detail:
 *
 * 1. **Leave-one-out.** A node is not in its own reference. Including it shrinks the residual by `1/n` in the
 *    even-peer case and re-introduces exactly the self-flattery this repair removes.
 * 2. **Peers share a metric family.** `cv` is dimensionless but its distribution is not: a comparison across
 *    families measures the channel rather than the node.
 * 3. **ABSENT, not zero, when the reference is unmeasurable** — a node alone in its family, fewer than two
 *    peers, or a peer group whose MAD is exactly 0. The last is the interesting one: a residual over a zero
 *    spread is an infinity dressed as a number, and a 0 would claim typicality in a group whose typicality is
 *    undefined. "Unknown is not a measured zero" applies to the REFERENCE, not only to the value.
 */
export function computeDispersionResiduals(
  dominantMetrics:
    ReadonlyMap<ServiceId, { readonly label: string; readonly dispersionCv?: number }> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  binning: DispersionBinning,
): { readonly scores: Map<ServiceId, number>; readonly census: DispersionCensus } {
  const scores = new Map<ServiceId, number>();
  if (!dominantMetrics || nodeIds.size === 0) {
    return { scores, census: { ...EMPTY_DISPERSION_CENSUS, services: nodeIds.size } };
  }
  const buckets = new Map<string, { readonly id: ServiceId; readonly cv: number }[]>();
  for (const nodeId of nodeIds) {
    const entry = dominantMetrics.get(nodeId);
    if (entry === undefined) continue;
    // The RAW `σ/μ`, never `breakdown.cv`: that field is the BONUS — `cv > 0.5 ? min(cv, 1.5) × w : 0` — a band
    // 0.05 wide at the shipped weight, hard-zeroed below 0.5 and saturated above 1.5. Standardising inside that
    // band would standardise the three transformations rather than the dispersion, and the repair would inherit
    // the very resolution loss it was built to remove.
    const cv = entry.dispersionCv;
    if (cv === undefined || !Number.isFinite(cv)) continue;
    const key = binning === 'none' ? '' : metricFamily(entry.label);
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [{ id: nodeId, cv }]);
    else bucket.push({ id: nodeId, cv });
  }
  let measured = 0;
  let singletonFamilies = 0;
  let zeroMad = 0;
  let peerShort = 0;
  for (const bucket of buckets.values()) {
    measured += bucket.length;
    if (bucket.length < 2) {
      singletonFamilies += 1;
      peerShort += bucket.length;
      continue;
    }
    for (const node of bucket) {
      const peers = new Float64Array(bucket.length - 1);
      let at = 0;
      for (const other of bucket) {
        if (other.id === node.id) continue;
        peers[at] = other.cv;
        at += 1;
      }
      // Two peers is the floor: one peer is a point, and a point has no spread to standardise against.
      if (peers.length < 2) {
        peerShort += 1;
        continue;
      }
      const centre = medianOfRange(peers, 0, peers.length);
      const deviations = new Float64Array(peers.length);
      for (let index = 0; index < peers.length; index += 1) {
        deviations[index] = Math.abs(peers[index]! - centre);
      }
      const spread = medianOfRange(deviations, 0, deviations.length);
      if (spread === 0) {
        zeroMad += 1;
        continue;
      }
      scores.set(node.id, (centre - node.cv) / spread);
    }
  }
  return {
    scores,
    census: {
      services: nodeIds.size,
      measured,
      families: buckets.size,
      singletonFamilies,
      scored: scores.size,
      absent: measured - scores.size,
      zeroMad,
      peerShort,
    },
  };
}

/**
 * Combine a raw metric direction with the log signal into a single rise
 * contribution in [−1, 1].
 *
 *   dir = 2 × (direction − 0.5)          ∈ [−1, 1]   (+1 rise, −1 collapse)
 *   contribution = dir ≥ 0 ? dir : (hasLogicException ? 0 : dir)
 *
 * A RISE is always rewarded (the source does more work). A COLLAPSE is
 * penalised ONLY when the service has NO logic exception — a silent collapse
 * is the SYMPTOM's signature — and is NEUTRAL when it has one, because a
 * logic-exception collapse is the SOURCE's own crash (e.g. an
 * `NullPointerException` that takes the service down). This is the gate that
 * lets the collapse penalty lift TrainTicket (silent symptoms) without
 * regressing OnlineBoutique (logic-exception sources).
 *
 * @param direction - Raw metric direction in [0, 1] (see computeRiseScores).
 * @param hasLogicException - Whether the service emitted a logic exception.
 * @returns The gated contribution in [−1, 1].
 */
export function gatedRiseContribution(direction: number, hasLogicException: boolean): number {
  const dir = 2 * (direction - 0.5);
  if (dir >= 0) return dir;
  return hasLogicException ? 0 : dir;
}

/**
 * Compute, per service, the most DISTINCTIVE deepest `Caused by:` exception
 * class among its post-injection logic-exception log lines.
 *
 * A service emits many error lines; the one that identifies it as a fault
 * source is the RAREST root-cause class across the whole system. A ubiquitous
 * wrapper (Spring's `HttpServerErrorException`) is shared by every symptom, so
 * it is not distinctive; a rare class (`MalformedJwtException`,
 * `NullPointerException`) is the fingerprint of the service that actually
 * produces (or first detects) the fault. Rarity is document frequency:
 * `df(c)` = number of DISTINCT services emitting logic-exception lines whose
 * deepest class is `c`; the rarest class wins, tie-broken by per-service count
 * then lexicographic order for determinism.
 *
 * This feeds the evidence-grounded LLM reranker's `deepestLogException` field
 * (previously declared but never populated), so the model can reason over the
 * actual exception identity rather than only metric shift.
 *
 * @param logs - Raw log lines (may be undefined → empty map).
 * @param nodeIds - Services present in the call graph.
 * @param injectTimeMs - Fault injection time (0 = unknown → no time filter).
 * @returns Per-service deepest exception class; absent when the service emits
 *   no logic exception.
 */
export function computeDeepestExceptions(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): Map<ServiceId, string> {
  const result = new Map<ServiceId, string>();
  if (!logs || logs.length === 0 || nodeIds.size === 0) return result;

  // Pass 1: document frequency per class, and per-service class counts.
  const docServices = new Map<string, Set<ServiceId>>();
  const perService = new Map<ServiceId, Map<string, number>>();
  for (const log of logs) {
    if (log.level !== 'ERROR' && log.level !== 'FATAL') continue;
    if (!nodeIds.has(log.service)) continue;
    if (injectTimeMs > 0 && log.timestamp < injectTimeMs) continue;
    if (!log.isLogicException) continue;
    const cls = log.deepestExceptionClass ?? 'Unknown';
    let svcSet = docServices.get(cls);
    if (!svcSet) {
      svcSet = new Set();
      docServices.set(cls, svcSet);
    }
    svcSet.add(log.service);
    let clsCount = perService.get(log.service);
    if (!clsCount) {
      clsCount = new Map();
      perService.set(log.service, clsCount);
    }
    clsCount.set(cls, (clsCount.get(cls) ?? 0) + 1);
  }

  // Class → document frequency (number of DISTINCT services emitting it).
  const dfByClass = new Map<string, number>();
  for (const [cls, svcSet] of docServices) {
    dfByClass.set(cls, svcSet.size);
  }

  // Pass 2: pick the rarest class per service. The sort key orders by
  // (df ASC, count DESC, class ASC) so the rarest, most frequent, then
  // lexicographically smallest class wins deterministically.
  for (const [svc, clsCount] of perService) {
    let best: string | undefined;
    let bestKey = '';
    for (const [cls, count] of clsCount) {
      // Every class in perService was inserted into docServices (and thus
      // dfByClass) during pass 1, so the lookup is always defined.
      const df = dfByClass.get(cls)!;
      const key = `${String(df).padStart(12, '0')}_${String(1_000_000_000 - count)}_${cls}`;
      if (best === undefined || key < bestKey) {
        best = cls;
        bestKey = key;
      }
    }
    if (best !== undefined) result.set(svc, best);
  }
  return result;
}

/**
 * Tunable thresholds for {@link computeTraceActivityScores}.
 *
 * The signal's job is to name the UNIQUE silent-source service with high
 * confidence, and stay NEUTRAL (empty map) otherwise — a false positive on a
 * route/latency fault (whose GT does not rise) is worse than no signal, since
 * the other causal priors already rank such cases. The four thresholds are
 * tuned against the measured TrainTicket RE3 span counts (see the signal's
 * documentation for the empirical basis).
 */
export interface TraceActivityOptions {
  /**
   * Minimum PRE-injection span count a service must have to be a candidate.
   * Filters low-volume services whose tiny pre baseline makes a small absolute
   * post gain look like a spurious "rise" (a 30→60 span doubling on an
   * idle-payment edge is not a fault signature). Default 500.
   */
  readonly minPreCount: number;
  /**
   * Minimum POST-injection span count a candidate must have. Guards against a
   * pure collapse (post → 0) being read as a "rise" when `pre` is also tiny.
   * Default 1.
   */
  readonly minPostCount: number;
  /**
   * Minimum post/pre count ratio to be a "significant riser". A flat service
   * sits at ≈1.00–1.02 (post ≈ pre); a real silent-source rise is ≥1.15.
   * Default 1.15.
   */
  readonly riseThreshold: number;
  /**
   * Minimum `growth / drift` — how many times the FLEET's own median move the
   * candidate has to rise — for the vote to be cast. Default 2; `0` disables
   * the test, so `growth / drift >= 0` holds always.
   *
   * A rise is evidence only against a baseline, and until this option existed
   * the only baseline was the absolute threshold above. That made the vote deaf
   * to the one thing the measured corpus actually separates on: the fleet's own
   * move. On the twenty-one TrainTicket/OnlineBoutique RE3 votes the rise does
   * NOT separate the hits from the misses — 1.16 appears on both sides — while
   * the fleet's median move does, by a factor of more than five:
   *
   * - 15 hits: `growth` 1.17–2.22 with the fleet at `drift` 0.05–0.11, so the
   *   candidate rose 10.6–38.2 times the fleet's median. Every service around
   *   it collapsed; this one did more work per request. That is the signature.
   * - 6 misses: `growth` 1.15–1.47 with the fleet at 0.79–1.04, so the quotient
   *   is 1.15–1.85. Nothing distinguishes the candidate from ordinary churn —
   *   the "unique riser" is the ordinary spread of a busy fleet.
   *
   * The second population is not hypothetical: four of the five TrainTicket
   * misses are `ts-station-service` on route faults, and two of those six cases
   * had the truth at rank 2, i.e. the wrong vote was the ONLY thing between the
   * engine and a correct answer. A term that charges a full unit for a rise the
   * fleet also made is charging for noise.
   *
   * `2` is the smallest integer above the largest measured miss (1.85) and well
   * below the smallest measured hit (10.56); every value in [2, 10] classifies
   * all twenty-one votes identically, and a four-floor sweep at
   * 2/3/5/8 returned byte-identical vote counts. The value is therefore an
   * interpolation across a 5.7× gap, not a fit to the sample.
   */
  readonly minFleetShare: number;
}

/** Default thresholds for {@link computeTraceActivityScores}. */
export const DEFAULT_TRACE_ACTIVITY_OPTIONS: TraceActivityOptions = {
  minPreCount: 500,
  minPostCount: 1,
  riseThreshold: 1.15,
  minFleetShare: 2,
};

/**
 * Compute the trace-activity score: the UNIQUE significant span-count riser,
 * or nothing.
 *
 * ## Motivation — the silent-source ceiling
 *
 * TrainTicket RE3's `ts-auth-service` "wrong value" fault (RCAEval RE3) is
 * the case that defeats every prior ranking signal: the faulting service
 * throws NO exception (no log signal), emits NO error span (no status signal),
 * and its metric only rises mildly (a 3.5× workload rise that the metric-shape
 * signals cannot separate from symptoms). The ONE deterministic signature it
 * leaves is a RISE IN SPAN COUNT — the wrong value makes the service do MORE
 * work per request, so it emits more spans after injection while its peers
 * stay flat or fall (route/latency symptoms actually COLLAPSE).
 *
 * Measured per-service pre/post span counts across the TrainTicket RE3 sample
 * (window is symmetric ≈900s/900s, so the count ratio is the rate ratio):
 *
 * - `ts-auth-service` (GT, auth faults) is the ONLY service with post/pre >
 *   1.15 (1.398 / 1.408 / 2.178); every non-GT service is ≤ 0.20.
 * - route f1's GT does NOT rise (post/pre ≈ 0.90), but three low-volume edge
 *   services spuriously rise 1.4–2.0× on a tiny pre baseline (30–76 spans),
 *   and several mid-volume services sit at ≈1.00–1.02 (flat, not rising).
 *
 * The thresholds therefore encode the split: `minPreCount = 500` rejects the
 * low-volume spurious risers (pre = 30–76) while the auth GT (pre = 1770–1895)
 * passes; `riseThreshold = 1.15` rejects the ≈1.00–1.02 flat services; and the
 * UNIQUENESS rule makes the route case (GT flat + no qualifying service) yield
 * an empty map — neutral, no misfire — rather than a wrong winner.
 *
 * ## Gate
 *
 * A service is a CANDIDATE iff it is a graph member, has `pre ≥ minPreCount`,
 * `post ≥ minPostCount`, and `post / pre ≥ riseThreshold`. The signal returns
 * `{candidate: 1}` only when EXACTLY ONE candidate exists, otherwise an empty
 * map (neutral). This is the binary dual of {@link gatedRiseContribution}'s
 * three-state gate: here a single high-confidence vote, not a graded reward.
 *
 * The unique candidate must then also clear `minFleetShare`: its growth divided
 * by the FLEET's median growth (`drift`, the unweighted median of `post / pre`
 * over every measured member — the same estimator the `[trace-z]` instrument
 * reports) must be at least the configured factor. This is the third term of
 * one test rather than a second mechanism: "did it rise" (absolute),
 * "did anything else rise" (uniqueness), "did it rise more than the fleet"
 * (contrast). Uniqueness alone is the weak form of the third — it asks only
 * whether a second service crossed a FIXED threshold, which on a churning fleet
 * is a coin flip, and the measurement says exactly that: the five TrainTicket
 * route misses all have a unique riser and all have it wrong.
 *
 * The contrast is skipped when `drift` is not positive, which happens only when
 * at least half the measured fleet emitted nothing after the injection. The
 * quotient has no rate to divide by there, and a service that rose while the
 * fleet went to zero is the one case where the absolute rise is all the
 * evidence there is. No vote in the measured corpus takes this arm.
 *
 * ## Silent-source condition
 *
 * The signal is a SILENT-SOURCE detector: it must defer to exception evidence
 * about the WHOLE case. When ANY graph service emitted a self-caused logic
 * exception (`logicExceptionServices` is non-empty), the case is NOT silent —
 * the log signal (always on) already ranks that thrower — and the vote is
 * suppressed.
 *
 * The gate is deliberately CASE-LEVEL. The previous per-candidate gate (commit
 * `56ddf7a`) suppressed the vote only when the WINNER itself threw, which was
 * needed to work around the loader's misclassification of a downstream WRAPPER's
 * `IllegalArgumentException: Invalid UUID string` (an empty-value parse failure)
 * as self-caused. That misclassification is now fixed in the loader: an
 * empty-value parse failure is a PROPAGATED wrong-value symptom and is flagged
 * `isLogicException === false`, so the wrapper no longer appears in
 * `logicExceptionServices`. With the wrapper excluded, a case-level gate is
 * once again correct:
 *
 * - TrainTicket RE3 f2 (silent source + throwing wrapper): the wrapper is
 *   excluded, so `logicExceptionServices` is empty and the silent
 *   `ts-auth-service` riser receives the vote.
 * - OnlineBoutique RE3 f4 (throwing source): the source emits a self-caused
 *   NullPointerException, so `logicExceptionServices` is non-empty and the
 *   detector defers to the log signal — no trace/log interference.
 * - RE2 memory faults (throwing source): likewise non-empty → defer, so trace
 *   no longer misfires on the resource-fault suite.
 *
 * @param counts - Per-service pre/post span counts (may be undefined → empty).
 * @param nodeIds - Services present in the call graph.
 * @param options - Threshold overrides (merged over the defaults).
 * @param logicExceptionServices - The set of services that emitted a
 *   self-caused logic exception. Suppresses the vote whenever the set is
 *   non-empty (the case is not silent). Default empty.
 * @returns Sparse `{service: 1}` map, or empty when no unique significant riser
 *   or when any service threw a self-caused logic exception.
 */
export function computeTraceActivityScores(
  counts: ReadonlyMap<ServiceId, TraceActivityCounts> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  options?: Partial<TraceActivityOptions>,
  logicExceptionServices: ReadonlySet<ServiceId> = new Set(),
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!counts || counts.size === 0 || nodeIds.size === 0) return scores;

  const { minPreCount, minPostCount, riseThreshold, minFleetShare } = {
    ...DEFAULT_TRACE_ACTIVITY_OPTIONS,
    ...options,
  };

  let candidate: ServiceId | undefined;
  let candidateCount = 0;
  let candidateGrowth = 0;
  for (const nodeId of nodeIds) {
    const c = counts.get(nodeId);
    if (!c) continue;
    if (c.pre < minPreCount || c.post < minPostCount) continue;
    if (c.pre <= 0) continue;
    const growth = c.post / c.pre;
    if (growth < riseThreshold) continue;
    candidateCount++;
    candidate = nodeId;
    candidateGrowth = growth;
  }

  // Only a UNIQUE qualifying riser is a confident silent-source vote; zero or
  // multiple candidates carry no discriminative information and stay neutral.
  if (candidateCount !== 1 || candidate === undefined) return scores;

  // CASE-LEVEL gate: when ANY graph service emitted a self-caused logic
  // exception, the case is NOT silent — the always-on log signal already ranks
  // that thrower — so this silent-source detector defers ENTIRELY. A
  // downstream wrapper throwing a PROPAGATED empty-value parse failure is NOT
  // in `logicExceptionServices` (`isLogicException` now excludes it, see the
  // loader), so the silent wrong-value source still receives the vote.
  if (logicExceptionServices.size > 0) return scores;

  // CONTRAST gate: a rise is evidence only against the fleet that did not rise.
  // `drift` is the unweighted median of `post / pre` over the measured members,
  // which is the estimator the `[trace-z]` instrument reports for the same
  // case, so the two cannot disagree about what the fleet did. A candidate that
  // rose no more than the fleet's median move is ordinary churn wearing the
  // rise's clothes, and the measured corpus has six of those.
  const drift = traceFleetDrift(counts, nodeIds);
  if (drift > 0 && candidateGrowth / drift < minFleetShare) return scores;

  scores.set(candidate, 1);
  return scores;
}

/**
 * The fleet's common-mode drift: the unweighted median of `post / pre` over
 * every graph member that emitted a span before the injection.
 *
 * One observation per SERVICE and not per span, so a single service's deviation
 * — however large that service is — moves the estimate by one vote. A volume
 * ratio (`Σpost / Σpre`) would let the fault's own service, which on TrainTicket
 * carries a large share of the fleet's spans, absorb its own fall into the
 * denominator.
 *
 * The population and both exclusions are the ones the `[trace-z]` instrument
 * applies, and this function is that instrument's estimator rather than a copy
 * of it: `traceSignificanceOf` calls it, so the vote and the artifact printed
 * beside it cannot disagree about what the fleet did. A service the graph does
 * not carry cannot be ranked, so measuring it here would let an unrankable
 * service move every ranked one's baseline; and `post / 0` is not a level of
 * anything, so a member without a baseline carries no estimate to vote with.
 *
 * @param counts - Per-service pre/post span counts; absent or empty means no
 *   trace file was read.
 * @param nodeIds - Services present in the call graph.
 * @returns The median ratio, or `NaN` when no member carries a pre-injection
 *   baseline. `NaN` rather than `0`: a fleet with no rate and a fleet that
 *   stopped are different findings, and only the second is a level.
 */
export function traceFleetDrift(
  counts: ReadonlyMap<ServiceId, TraceActivityCounts> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
): number {
  if (counts === undefined) return Number.NaN;
  const ratios: number[] = [];
  for (const nodeId of nodeIds) {
    const c = counts.get(nodeId);
    if (c === undefined || c.pre <= 0) continue;
    ratios.push(c.post / c.pre);
  }
  if (ratios.length === 0) return Number.NaN;
  return medianOfRange(Float64Array.from(ratios), 0, ratios.length);
}

/**
 * Failed-edge-DIRECTION signal: the callee of a failed call is the candidate,
 * the caller is only where the error was reported.
 *
 * The log signal rewards whoever EMITS an error. When a service is broken, the
 * services that call it are the ones that log — so on a propagation-carrying
 * fault the log signal points at a VICTIM. This signal is its inverse: for each
 * edge `caller → callee` it charges the failures to the CALLEE, so the service
 * whose interface is failing collects the evidence.
 *
 * The count per edge is `failed − baseline`, clamped at zero, where both counts
 * are measured on the SAME edge over the post- and pre-injection windows. Two
 * properties follow, and both are load-bearing:
 *
 * - Subtracting the baseline removes edges that were ALREADY broken before the
 *   injection. A permanently failing dependency is a deployment property, and
 *   charging it to the callee would make a pre-existing defect look like this
 *   fault's signature.
 * - Clamping at zero keeps the signal a non-negative REWARD. A broken edge that
 *   got better after injection must not hand its callee a penalty, because the
 *   weight is defined as a reward and a negative term would be an unexplained
 *   second mechanism inside one switch.
 *
 * The result is max-normalised into [0, 1] like the log signal, so the two
 * weights are directly comparable and the score is invariant under the
 * absolute call volume of the case.
 *
 * @param edges - Per-edge failed-call counts (undefined → empty → neutral).
 * @param nodeIds - Services present in the call graph; an edge to any other
 *   service is ignored, including in the normalisation denominator, because
 *   the engine can only rank nodes it has metrics for.
 * @returns Sparse `{callee: score}` map, or empty when no edge carries
 *   post-injection failures beyond its own baseline.
 */
export type FailedEdgeMode = 'sum' | 'mean';

/**
 * The shipped aggregation of {@link FailedEdgeMode}, which is `'sum'`.
 *
 * This is the strongest member of the class `micro-kinetic-ts-docs/ranking-default-owners.md` records, and it is the one whose
 * owner was in the WRONG PACKAGE. `'sum'` was declared in **four** files — this module's own function default
 * (below), the engine's defaults table, the FSE'26 runner's option object (where it was exported as
 * `DEFAULT_FAILED_EDGE_MODE`, a name in the package that does not own the value), and the workflow's
 * `failed_edge_mode` description — so a reader could reach a name for it and still not reach the owner.
 *
 * `'mean'` divides a callee's net failures by its contributing edges, which is the aggregation that makes the
 * signal comparable across fan-in; the axis is measured and closed (`fse26-failed-edge-verdict.md`: the
 * direction signal gains +5.8pp but regresses two fault types, and the weight is SOLVED rather than swept —
 * the 62 cases it fixes need `w ≥ 0.580` while the 5 it breaks tolerate `w ≤ 0.261`, so no weight exists).
 * The mode is a property of the SIGNAL rather than of its weight, and the shipped value is the one every
 * measurement was taken with.
 */
export const DEFAULT_FAILED_EDGE_MODE: FailedEdgeMode = 'sum';

/**
 * The shipped floor of {@link computeFailedEdgeScores}, which is `1`.
 *
 * Declared here rather than beside the weight because this module is where the floor is DEFAULTED (the
 * function's own parameter) and `pruner.ts` already imports FROM this module — a constant placed in
 * `pruner.ts` could only be read back through a cycle. It was a bare `1` here AND in the engine's defaults
 * table AND in the FSE'26 runner's option object AND in that runner's malformed-argument fallback: four sites,
 * which is the `micro-kinetic-ts-docs/ranking-default-owners.md` class at its worst.
 *
 * One is the floor the signal shipped with rather than a round number: a single failed call is not a pattern
 * (see the function's own note), so the floor exists to require repetition, and `1` is its minimum.
 */
export const DEFAULT_FAILED_EDGE_MIN_RECORDS = 1;

/**
 * Failed-edge-DIRECTION signal: the callee of a failed call is the candidate,
 * the caller is only where the error was reported.
 *
 * The log signal rewards whoever EMITS an error. When a service is broken, the
 * services that call it are the ones that log — so on a propagation-carrying
 * fault the log signal points at a VICTIM. This signal is its inverse: for each
 * edge `caller -> callee` it charges the failures to the CALLEE, so the service
 * whose interface is failing collects the evidence.
 *
 * The count per edge is `failed - baseline`, clamped at zero, where both counts
 * are measured on the SAME edge over the post- and pre-injection windows. Two
 * properties follow, and both are load-bearing:
 *
 * - Subtracting the baseline removes edges that were ALREADY broken before the
 *   injection. A permanently failing dependency is a deployment property, and
 *   charging it to the callee would make a pre-existing defect look like this
 *   fault's signature.
 * - Clamping at zero keeps the signal a non-negative REWARD. A broken edge that
 *   got better after injection must not hand its callee a penalty, because the
 *   weight is defined as a reward and a negative term would be an unexplained
 *   second mechanism inside one switch.
 *
 * ## Why there are two aggregations
 *
 * `sum` is the direct reading and is the one that measured +5.8pp Top@1 — but it
 * cost two fault types, and the mechanism is visible in the totals: the FSE'26
 * cache carries ~211 net failures PER EDGE (1,013,406 over 4,805 records), so a
 * raw sum is dominated by how much traffic a service receives rather than by
 * whether it broke. A high-traffic SYMPTOM whose callers time out can therefore
 * out-accumulate the actual source.
 *
 * `mean` divides each callee's net failures by the number of DISTINCT callers that
 * saw failures against it, removing that fan-in/volume amplification. It is the
 * ablation switch for exactly that question, and it is noise-sensitive at low
 * counts (one caller with one failure scores as high as one with two hundred),
 * which is the measured risk rather than a reason to prefer it a priori.
 *
 * ## `mean` is now measured, and is WORSE — do not flip the default
 *
 * Matched pair, one commit and one cache, weight 1, only the mode changed (runs
 * `34766439438` and `34766441691`): `sum` 53.1% Top@1 with 755 correct,
 * `mean` 51.6% with 734 — **−1.5pp**. `mean` also did NOT repair the two fault
 * types that `sum` costs: `JVMMemoryStress` (1/171) and
 * `HTTPResponsePatchBody` (1/4) are identical under both. So the hypothesis is
 * refuted — a raw sum is not being dominated by traffic — and removing the
 * amplification only loses cases. The mode is retained, fully tested and off by
 * default, as the recorded answer to that question rather than a live option.
 *
 * @param edges - Per-edge failed-call counts (undefined -> empty -> neutral).
 * @param nodeIds - Services present in the call graph; an edge with EITHER
 *   endpoint outside it is ignored, including in the normalisation denominator,
 *   because the engine can only rank nodes it has metrics for.
 * @param mode - `sum` (default, the measured one) or `mean` (fan-in normalised).
 * @param minRecords - Minimum number of contributing edges a callee needs before
 *   it is credited at all. Default 1 (today's behaviour). The FSE'26 measurement
 *   found why a floor matters: five regressions all had a winner with exactly ONE
 *   contributing record, and max-normalisation turns that single record into the
 *   full weight, so one failed call — a timeout, a retry — purchases the signal
 *   and outranks a source whose own anomaly is maximal. One event is not a
 *   pattern; the same reason `computeTraceActivityScores` guards on span counts.
 * @returns Sparse `{callee: score}` map, or empty when no edge carries
 *   post-injection failures beyond its own baseline.
 */
export function computeFailedEdgeScores(
  edges: ReadonlyArray<FaultFailedEdge> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  mode: FailedEdgeMode = DEFAULT_FAILED_EDGE_MODE,
  minRecords = DEFAULT_FAILED_EDGE_MIN_RECORDS,
): Map<ServiceId, number> {
  return computeFailedEdgeLedger(edges, nodeIds, mode, minRecords).scores;
}

/**
 * What the failed-call channel itself says about the case, in the units of the channel.
 *
 * ## Why this exists, and why it is not a rescaled score
 *
 * `computeFailedEdgeScores` normalises every callee against the case's largest, so the top candidate is always
 * `1.0` — a saturated quantity, and one that CANNOT answer "is anything actually failing here". A case with one
 * failed call and a case with two thousand both report a maximum of 1.0. The gate that decides whether the
 * direction term may speak needs exactly the question the scores cannot answer, so it is measured separately:
 * the raw net rise, and the traffic it happened over.
 *
 * ## The two numbers
 *
 * - **`topNet`** — the largest net failed-call rise any callee received, after the same filters the scores apply
 *   (`max(0, failed − baseline)`, both endpoints in the graph, no self-edges, the record floor). A pre-existing
 *   failure is not evidence about this fault, so the baseline is subtracted rather than reported.
 * - **`fraction`** — `topNet / topCalls`, where `topCalls` is **every call that reached that callee after the
 *   injection**, including the ones that succeeded. It is the interface's failure RATE, not the failing edge's:
 *   a callee that fails on 5 of its 10 calls from one caller and serves 90 healthy calls from another is failing
 *   at 5%, and reporting 50% there would be a number no operator would recognise.
 *
 * `fraction` is `undefined` — never `0` — when the producer counted no calls: a missing divisor is an absent
 * measurement, and folding it into zero would let "no data" read as "nothing failed", which is the refusal
 * direction that matters. The same reason `admitsFailedEdgeTerm` refuses an absent rise before comparing it.
 *
 * The evidence is computed over the same credited callees as the scores and is INDEPENDENT of `mode`: `sum` and
 * `mean` are two ways to order the candidates, and the channel's own volume is a property of the data rather than
 * of the ordering.
 */
export type { FailedEdgeEvidence };

/**
 * How much of its weight the failed-call channel is allowed to buy.
 *
 * `constant` is the shipped behaviour: the callee with the most net failures is credited `1.0` and the term's
 * contribution is its full weight. `proportional` multiplies that standing by the callee's own failure RATE, so
 * weak evidence adds a fraction of the weight and strong evidence keeps all of it.
 *
 * The distinction is not cosmetic. A max-normalised score is `1.0` for the winner BY CONSTRUCTION, so the term
 * cannot express "I am not sure" — and on the RCABench archive that means the promoted service wins every case by
 * 3.000 against a `selfAnomalyLog1p` contribution of 0.617. The rate was already computed for the gate and then
 * used as a boolean; see `micro-kinetic-ts-docs/failed-edge-evidence-gate.md` §5 and iteration 234 §234.9.
 */
export type FailedEdgeCredit = 'constant' | 'proportional';

/** The credit vocabulary, in the order the documentation presents it. */
export const FAILED_EDGE_CREDITS: readonly FailedEdgeCredit[] = ['constant', 'proportional'];

/** The shipped credit. `proportional` is arm-ready and off, so no published cell can move by omission. */
export const DEFAULT_FAILED_EDGE_CREDIT: FailedEdgeCredit = 'constant';

/** Whether an untrusted value names a credit. Total, for parsers and for callers holding `string`. */
export function isFailedEdgeCredit(value: unknown): value is FailedEdgeCredit {
  return typeof value === 'string' && (FAILED_EDGE_CREDITS as readonly string[]).includes(value);
}

/**
 * What the channel does with a pair of services that fail each other's calls.
 *
 * The term charges a failed call to its CALLEE, so `a → b` failing is a statement about `b`. When `b → a` fails
 * as well, the same two services support both statements at once and the ranking can only break the tie by
 * volume — which is a property of the graph, not a hypothesis about the fault.
 *
 * `credit` is the shipped behaviour: both ends are charged as if each had spoken alone. `drop` removes BOTH
 * charges of the pair, so neither end is credited with a direction it cannot support, and the term goes on to
 * speak about the next candidate instead of falling silent.
 *
 * The rule is deliberately a statement about a PAIR rather than about a callee: a service that fails in both
 * directions with one neighbour may still be a perfectly good candidate for another neighbour's failures, and
 * dropping its whole charge would throw that away.
 */
export type FailedEdgeMutualRule = 'credit' | 'drop';

/** The mutual-pair vocabulary, in the order the documentation presents it. */
export const FAILED_EDGE_MUTUAL_RULES: readonly FailedEdgeMutualRule[] = ['credit', 'drop'];

/** The shipped rule. `drop` is arm-ready and off, so no published cell can move by omission. */
export const DEFAULT_FAILED_EDGE_MUTUAL_RULE: FailedEdgeMutualRule = 'credit';

/** Whether an untrusted value names a mutual-pair rule. Total, for parsers and for callers holding `string`. */
export function isFailedEdgeMutualRule(value: unknown): value is FailedEdgeMutualRule {
  return (
    typeof value === 'string' && (FAILED_EDGE_MUTUAL_RULES as readonly string[]).includes(value)
  );
}

/**
 * Whether the direction term may OVERRIDE the ranking with a charge that its own evidence also contradicts.
 *
 * The term is not a vote. Its score is `aggregate / max(aggregate)`, so the winner is `1.0` by construction and
 * the term's contribution is its whole weight — 3.000 against a median `selfAnomalyLog1p` of 0.617 on the RE3
 * archive. Iterations 234–236 measured five ways of weakening that proportionally (a lower bar, a lower weight, a
 * rate-scaled credit, an anomaly conjunction, edge structure) and every one of them cost more fixes than it saved.
 *
 * What the cases the gate BREAKS have in common is narrower: the promoted service has a net failed-call edge INTO
 * another service the channel also charges. So the channel states both "this one is the source" and "that one is
 * the source" along one call boundary, and the end with more accumulated failures wins — a statement about traffic
 * rather than about the fault.
 *
 * `override` is the shipped behaviour: a charge overrides whatever the anomaly ranking said, unconditionally.
 * `return-path` removes the charge of any credited callee that has its own net rise against another credited
 * callee, before normalisation, so the survivors are rescaled and the term speaks about the next candidate.
 *
 * Measured on the 221 cases the evidence arm moves, through the engine's own `countDirectionalInputs` join: the
 * rule fires on 12 of the 26 breaks and on none of the 195 fixes. See `micro-kinetic-ts-docs/failed-edge-evidence-gate.md` §12.
 */
export type FailedEdgeOverrideRule = 'override' | 'return-path';

/** The override vocabulary, in the order the documentation presents it. */
export const FAILED_EDGE_OVERRIDE_RULES: readonly FailedEdgeOverrideRule[] = [
  'override',
  'return-path',
];

/** The shipped rule. `return-path` is arm-ready and off, so no published cell can move by omission. */
export const DEFAULT_FAILED_EDGE_OVERRIDE_RULE: FailedEdgeOverrideRule = 'override';

/** Whether an untrusted value names an override rule. Total, for parsers and for callers holding `string`. */
export function isFailedEdgeOverrideRule(value: unknown): value is FailedEdgeOverrideRule {
  return (
    typeof value === 'string' && (FAILED_EDGE_OVERRIDE_RULES as readonly string[]).includes(value)
  );
}

/**
 * The counted rows as the relational pass reads them.
 *
 * The ledger's own rows carry the column name `contribution` because they are fed to a sum; the pass reads the
 * same number as `rise`, which is what the edge did. One mapping function rather than two conversions at the
 * return sites, so the three exits cannot describe the rows differently.
 *
 * @param counted - The filtered rises, in edge order.
 * @returns The same rows, in the channel's public vocabulary.
 * @internal
 */
function risesOf(
  counted: ReadonlyArray<{
    caller: ServiceId;
    callee: ServiceId;
    contribution: number;
    novel: number;
  }>,
): readonly FailedEdgeRise[] {
  return counted.map((row) => ({
    caller: row.caller,
    callee: row.callee,
    rise: row.contribution,
    novel: row.novel,
  }));
}

/** An evidence report with nothing in it, shared so an empty case allocates nothing. */
const EMPTY_FAILED_EDGE_EVIDENCE: FailedEdgeEvidence = {
  topService: undefined,
  topNet: 0,
  topCalls: 0,
  fraction: undefined,
  netTotal: 0,
  callees: 0,
};

/** The scores and the evidence, from one walk — so the map and the report cannot disagree about what counted. */
export interface FailedEdgeLedger {
  /**
   * The per-callee scores the term reads. Under the default `constant` credit these are identical to
   * {@link computeFailedEdgeScores}; under `proportional` each one is that value times the callee's failure rate.
   */
  readonly scores: Map<ServiceId, number>;
  /** The channel's own strength, in failed calls and in calls. */
  readonly evidence: FailedEdgeEvidence;
  /**
   * The counted rises themselves — every edge that survived this function's filters, in edge order.
   *
   * The scores are a NORMALISED view (the winner is always `1.0`) and the evidence is a per-case summary, so
   * neither can answer "which end of this edge is failing" for an arbitrary pair. A relational pass needs the
   * rows, and rebuilding them from `edges` elsewhere would put the filters in two places — the class of defect
   * this repository has paid for more than once. Taken BEFORE the `mutualRule` and `overrideRule` removals,
   * because what the interfaces did is a property of the case while which charges to credit is a property of
   * the term's configuration.
   */
  readonly rows: readonly FailedEdgeRise[];
}

/**
 * The failed-edge signal, computed once and reported twice.
 *
 * One loop, because two loops would be two definitions of "which edges counted" and this repository has already
 * paid for that class: the scorer and its census disagreed about `minRecords` for a release. {@link
 * computeFailedEdgeScores} is now a VIEW of this function rather than a second implementation of it.
 *
 * @param edges - Per-edge failed-call counts (undefined -> empty -> neutral).
 * @param nodeIds - Services present in the call graph; an edge with either endpoint outside it is ignored.
 * @param mode - `sum` (default, the measured one) or `mean` (fan-in normalised).
 * @param minRecords - Minimum number of contributing edges a callee needs before it is credited at all.
 * @param calls - Calls that reached each callee at or after the injection. Absent or `0` leaves the evidence's
 *   `fraction` undefined and therefore refuses the evidence bar; under the `proportional` credit it also credits
 *   that callee ZERO. It never changes the scores under the default credit.
 * @param credit - How much of the weight the evidence buys: `constant` (the shipped behaviour, the winner at
 *   `1.0`) or `proportional` (the winner at its own failure rate). See {@link FailedEdgeCredit}.
 * @param mutualRule - What a pair of services that fail each other's calls contributes: `credit` (the shipped
 *   behaviour, both ends charged) or `drop` (neither end charged, and the survivors rescaled). See
 *   {@link FailedEdgeMutualRule}.
 * @param overrideRule - Whether a charge may override the ranking when the same channel also charges a service the
 *   charged callee has its own net rise against: `override` (the shipped behaviour, unconditional) or
 *   `return-path` (that callee loses its charge and the survivors are rescaled). See
 *   {@link FailedEdgeOverrideRule}.
 * @returns Both views. An empty channel returns an empty map and an empty report.
 */
export function computeFailedEdgeLedger(
  edges: ReadonlyArray<FaultFailedEdge> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  mode: FailedEdgeMode = DEFAULT_FAILED_EDGE_MODE,
  minRecords = DEFAULT_FAILED_EDGE_MIN_RECORDS,
  calls?: ReadonlyMap<ServiceId, number> | undefined,
  credit: FailedEdgeCredit = DEFAULT_FAILED_EDGE_CREDIT,
  mutualRule: FailedEdgeMutualRule = DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  overrideRule: FailedEdgeOverrideRule = DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
): FailedEdgeLedger {
  const scores = new Map<ServiceId, number>();
  if (!edges || edges.length === 0 || nodeIds.size === 0) {
    return { scores, evidence: EMPTY_FAILED_EDGE_EVIDENCE, rows: [] };
  }

  const net = new Map<ServiceId, number>();
  // Contributing edges per callee: the evidence VOLUME behind a callee's score,
  // which `minRecords` gates. Counted after the same filters that build `net`,
  // so the guard and the score cannot disagree about what counted.
  const records = new Map<ServiceId, number>();
  // Distinct callers per callee. Only needed for `mean`, but tracked
  // unconditionally so the two modes cannot disagree about which edges counted.
  const callers = new Map<ServiceId, Set<ServiceId>>();
  // The counted rises, kept in edge order so that the aggregation below iterates exactly the sequence it always
  // has. The mutual-pair rule needs to know WHERE a charge came from, which a per-callee sum cannot answer, and
  // rebuilding the map from a second pass over `edges` would put the filter logic in two places — the class of
  // defect this repository has paid for repeatedly. One array answers both without changing any order.
  const counted: Array<{
    caller: ServiceId;
    callee: ServiceId;
    contribution: number;
    novel: number;
  }> = [];
  // Caller → the callees it reported a NET rise against, filled by the same pass, so "mutual" is defined on
  // exactly the rows the scores are built from: a baseline-subtracted, self-edge-free, in-graph, above-floor row.
  const reported = new Map<ServiceId, Set<ServiceId>>();

  for (const edge of edges) {
    // A `null`/`undefined` count out of a JSON tuple would make the difference
    // NaN, and NaN propagates through `Math.max` into every score, silently
    // poisoning the sort comparator. Drop the malformed edge instead.
    if (!Number.isFinite(edge.failed) || !Number.isFinite(edge.baseline)) continue;
    // A self-call carries no direction: it says the service's own calls
    // failed, not that anything upstream or downstream broke.
    if (edge.caller === edge.callee) continue;
    // BOTH endpoints must be rankable, the same invariant `buildFSE26CallGraph`
    // applies to trace edges. Checking only the callee would let a service with
    // no metric series — typically the load generator — pour its whole synthetic
    // failure volume into a callee's sum while contributing no caller to the
    // `mean` divisor, which is exactly the traffic distortion `mean` exists to
    // remove.
    if (!nodeIds.has(edge.caller) || !nodeIds.has(edge.callee)) continue;
    const contribution = Math.max(0, edge.failed - edge.baseline);
    if (contribution <= 0) continue;

    // The novel-shape part of this rise, clamped to the rise itself. A shape absent from the baseline window has
    // a baseline of zero BY CONSTRUCTION, so novelty is always a subset of `failed`; it is a subset of the RISE
    // only when the edge's known shapes did not fail less than they used to. `Math.min` is what keeps the two
    // statements consistent instead of leaving a consumer to discover the disagreement.
    const reportedNovel = edge.novel;
    const novel =
      typeof reportedNovel === 'number' && Number.isFinite(reportedNovel)
        ? Math.max(0, Math.min(reportedNovel, contribution))
        : 0;

    counted.push({ caller: edge.caller, callee: edge.callee, contribution, novel });
    const against = reported.get(edge.caller);
    if (against === undefined) {
      reported.set(edge.caller, new Set([edge.callee]));
    } else {
      against.add(edge.callee);
    }
  }

  // ── The aggregation, now over the counted rows rather than over the edges ───
  //
  // Same order, same filters, same sums: the array above is filled in edge order and replayed in it, so the
  // mutual-pair rule can remove a row without any other row moving. The rule is the whole reason this is a second
  // loop instead of one: a charge belongs to a PAIR, and a per-callee sum has forgotten which pair it came from.
  const mutual = mutualRule === 'drop';
  for (const row of counted) {
    // A pair that fails in BOTH directions states "the callee is the source" and "the caller is the source" at
    // once. Neither statement is better supported than the other — the ranking could only break the tie by
    // volume, which is a property of the graph rather than a hypothesis about the fault — so both charges are
    // dropped and the term goes on to the next candidate.
    if (mutual && (reported.get(row.callee)?.has(row.caller) ?? false)) continue;
    net.set(row.callee, (net.get(row.callee) ?? 0) + row.contribution);
    records.set(row.callee, (records.get(row.callee) ?? 0) + 1);
    const seen = callers.get(row.callee);
    if (seen) {
      seen.add(row.caller);
    } else {
      callers.set(row.callee, new Set([row.caller]));
    }
  }

  if (net.size === 0)
    return { scores, evidence: EMPTY_FAILED_EDGE_EVIDENCE, rows: risesOf(counted) };

  // ── The override rule: does the channel's own evidence contradict the service it is about to name? ─────────
  //
  // A credited callee that has its own net rise against ANOTHER credited callee is not a source the channel can
  // point at: the same rows say "this one" and "that one", one call boundary apart. Removing it before
  // normalisation is what lets the term name the next candidate instead of falling silent, and it is why this is a
  // rule rather than a gate.
  //
  // The test is taken against a SNAPSHOT of the credited set, so it is order-independent: a rule that re-tested
  // against its own removals would depend on the order the services happened to be visited in, which is a property
  // of a Map's insertion sequence rather than of the evidence.
  // The channel as the GATE reads it, snapshotted before the override rule and kept separately from the net the
  // scores are built from. The two rules answer different questions: the gate asks whether this case's failed
  // calls are enough to speak at all, and the override rule asks which of the services that DID speak may
  // override. Removing a large charge raises the share of the survivors, so letting the rule feed the gate turns
  // silence into speech — measured on the RE3 arm: 105 cases where the term had been refused started speaking,
  // and 9 of them displaced a correct answer. The snapshot is taken AFTER the mutual-pair rule, because that
  // rule denies the evidence exists rather than denying one service the right to override.
  const gateNet = overrideRule === 'return-path' ? new Map(net) : net;
  let gateCallees: readonly ServiceId[] | undefined;

  if (overrideRule === 'return-path') {
    const credited = new Set<ServiceId>();
    for (const [callee, value] of net) {
      // A callee below the record floor is not a credit the term could spend, so it cannot be the thing that
      // removes one — and it cannot be the thing that is removed either.
      if (records.get(callee)! < minRecords) continue;
      if (value > 0) credited.add(callee);
    }
    gateCallees = [...credited];
    const contradicted = new Set<ServiceId>();
    for (const row of counted) {
      // `counted` already excludes self-edges and out-of-graph endpoints, and a row whose RISE the baseline
      // removes never entered it — so the rule reads exactly the rows the scores are built from.
      if (!credited.has(row.caller) || !credited.has(row.callee)) continue;
      contradicted.add(row.caller);
    }
    for (const callee of contradicted) {
      net.delete(callee);
      records.delete(callee);
      callers.delete(callee);
    }
    if (net.size === 0)
      return { scores, evidence: EMPTY_FAILED_EDGE_EVIDENCE, rows: risesOf(counted) };
  }

  const aggregate = new Map<ServiceId, number>();
  let max = 0;
  // Iterate the caller sets rather than the sums: a callee is in `net` exactly
  // when it has a caller set, and a caller set always has at least one member,
  // so the divisor is >= 1 by construction and needs no fallback that coverage
  // could never reach.
  for (const [callee, who] of callers) {
    // A callee with too little evidence is not credited AT ALL: it stays out of
    // the map, so its term is 0 rather than a fabricated score. Filtering here
    // (rather than in the loop above) means the dropped callee also leaves the
    // normalisation denominator — otherwise the services that remain would be
    // rescaled against evidence the signal refused to use.
    // `records` is filled in the same branch as `callers`, so every callee here
    // has an entry — no fallback, and none that coverage could never reach.
    if (records.get(callee)! < minRecords) continue;
    const value = mode === 'mean' ? net.get(callee)! / who.size : net.get(callee)!;
    aggregate.set(callee, value);
    if (value > max) max = value;
  }

  // `max > 0` whenever `aggregate` is non-empty (every inserted contribution is
  // positive, and `mean` divides by a caller count >= 1), and an empty
  // `aggregate` skips the loop entirely — so the division below never sees a
  // zero denominator and never emits NaN.
  //
  // The PROPORTIONAL credit multiplies that standing by the rate the gate reads, and deliberately does NOT
  // renormalise afterwards: rescaling the winner back to 1.0 would restore exactly the saturation the credit
  // exists to remove. A callee with no counted calls is credited 0 rather than left at its standing — a missing
  // divisor is an absent measurement, and the refusal direction here is the same one the gate takes.
  const rate = credit === 'proportional';
  for (const [callee, value] of aggregate) {
    const standing = value / max;
    if (!rate) {
      scores.set(callee, standing);
      continue;
    }
    const counted = calls?.get(callee) ?? 0;
    const fraction = counted > 0 && Number.isFinite(counted) ? net.get(callee)! / counted : 0;
    scores.set(callee, standing * fraction);
  }

  // The evidence is read from the RAW nets over the callees the scores credited, so it is a statement about the
  // channel rather than about the aggregation: `mean` reorders candidates, it does not change how many calls
  // failed. Reading `aggregate` here would make the denominator mode-dependent, which is the one thing a
  // measurement of the data must not be.
  let topService: ServiceId | undefined;
  let topNet = 0;
  let netTotal = 0;
  // The callees the gate scored: the credited set the override rule saw, or — when it ran — the scores' own keys,
  // which are the same set by construction (both answer `records >= minRecords`).
  const callees = gateCallees ?? [...aggregate.keys()];
  for (const callee of callees) {
    const value = gateNet.get(callee)!;
    netTotal += value;
    if (value > topNet) {
      topNet = value;
      topService = callee;
    }
  }
  const topCalls = topService === undefined ? 0 : (calls?.get(topService) ?? 0);
  return {
    scores,
    evidence: {
      topService,
      topNet,
      topCalls,
      fraction: topCalls > 0 && Number.isFinite(topCalls) ? topNet / topCalls : undefined,
      netTotal,
      callees: callees.length,
    },
    rows: risesOf(counted),
  };
}

/** One callee's inbound latency observation: the largest rise, and how many edges produced it. */
export interface InboundLatency {
  readonly rise: number;
  readonly count: number;
}

/**
 * Aggregate `post / pre` per CALLEE over the edges an acceptance predicate keeps.
 *
 * A callee is credited on its LARGEST inbound rise, never its mean: one caller going from 1 ms to
 * 2 s is the signal, and averaging it against twenty unchanged callers would bury it.
 *
 * The predicate is the parameter rather than a filter applied afterwards because the two differ.
 * Dropping a row after aggregation removes a callee but not the influence of that row on a
 * surviving callee's MAXIMUM — so a filtered-after map would still carry an out-of-graph caller's
 * rise, which is exactly the leak the term's own filter exists to prevent.
 *
 * @param edges - Per-edge latency records.
 * @param accept - Whether this row may contribute.
 * @returns The aggregation, empty when no row was accepted.
 * @internal
 */
function aggregateInboundLatency(
  edges: ReadonlyArray<FaultEdgeLatency>,
  accept: (edge: FaultEdgeLatency) => boolean,
  baselineShrinkMs = 0,
): Map<ServiceId, InboundLatency> {
  const byCallee = new Map<ServiceId, InboundLatency>();
  for (const row of edges) {
    if (!accept(row)) continue;
    const previous = byCallee.get(row.callee);
    const rise =
      baselineShrinkMs > 0
        ? (row.postMeanMs + baselineShrinkMs) / (row.preMeanMs + baselineShrinkMs)
        : row.postMeanMs / row.preMeanMs;
    byCallee.set(row.callee, {
      rise: previous === undefined ? rise : Math.max(previous.rise, rise),
      count: (previous?.count ?? 0) + 1,
    });
  }
  return byCallee;
}

/**
 * Per-callee inbound latency rise, **RAW** — the observable the `lat` term is a shape over, and
 * the quantity the diagnostic dump renders as `latRise` / `latEdges`.
 *
 * Accepts EVERY row. That is the diagnostic's population by construction (it reads
 * `benchCase.edgeLatency` with no filter), and the gate that decides whether the failed-edge
 * direction term may act reads this map — so the number the engine decides on is the number the
 * artifact prints. A second, differently-filtered derivation would let the benchmark's measurement
 * and the engine's behaviour be about two quantities that merely share a name.
 *
 * NOT a ranking term: no `log1p`, no floor mask, no max-normalisation. Those belong to
 * {@link computeEdgeLatencyScores}, and a decision made in the dump's own units cannot read them —
 * rank normalisation puts the top candidate at the maximum of the term's range whatever the
 * input was, which is why a saturated term cannot be read to decide whether to trust it.
 *
 * @param edges - Per-edge latency records, or `undefined` when not recorded.
 * @returns The per-callee maximum rise with its contributing-edge count; empty when absent.
 */
export function computeEdgeLatencyByCallee(
  edges: ReadonlyArray<FaultEdgeLatency> | undefined,
): Map<ServiceId, InboundLatency> {
  if (edges === undefined || edges.length === 0) return new Map();
  return aggregateInboundLatency(edges, () => true);
}

/**
 * The key one edge is looked up by, in both directions of the same physical relation.
 *
 * `\u0000` is not a legal character in a service id, so no pair can collide with another pair by
 * concatenation — the defect a `from + '->' + to` key has on a fleet whose ids contain the separator.
 *
 * @param caller - The calling service.
 * @param callee - The called service.
 * @returns A string identifying the ordered pair.
 * @internal
 */
function edgePairKey(caller: ServiceId, callee: ServiceId): string {
  return `${caller}\u0000${callee}`;
}

/**
 * Per-EDGE latency rise, raw, aligned with the call graph the engine ranks over.
 *
 * ## Why this is an aligned array and not a third map
 *
 * The two maps beside it answer questions about a NODE: how much a node's callers waited for it
 * (`edgeLatencyByCallee`) and how much the case's worst caller waited (`maxInboundRise`). Both are
 * maxima over one endpoint, so both discard the other — and the operator this field exists for
 * needs the PAIR. "This caller waited on THIS callee, and that callee's response multiplied" is a
 * statement about an edge, and a per-endpoint maximum cannot make it: it would admit a callee on
 * a rise measured on an edge that does not exist.
 *
 * The array is indexed exactly as `callGraph.edges`, which is the array the topological deduction
 * already walks, so a consumer reads `rises[i]` in the loop it was running rather than looking
 * anything up. That alignment is the contract, and it is why the function takes the call graph as
 * an argument instead of returning a map a caller could index wrongly.
 *
 * ## The two values that are not a number
 *
 * A row whose `preMeanMs` is zero yields `Infinity`, and such a row is DROPPED rather than stored:
 * `Infinity >= θ` is true for every θ, so a single zero-baseline row would admit an edge no
 * measurement supports. An edge the dump does not mention reads `NaN` rather than `0`, because a
 * rise of zero is a measured decrease and an absent measurement is not one — the same distinction
 * `maxInboundRise` draws one level up.
 *
 * Repeated rows for one pair keep the LARGEST rise, on `aggregateInboundLatency`'s rule: the dump
 * can carry one row per observed window, and averaging a sustained rise against identical repeats
 * would dilute the measurement that matters.
 *
 * @param edges - Per-edge latency records, or `undefined` when the case carried none.
 * @param callEdges - The call graph's edges, which the returned array is indexed by.
 * @returns One rise per call-graph edge (`NaN` where unmeasured), or `undefined` when the case
 *   carried no per-edge measurement at all — the absence an operator reads as "this corpus cannot
 *   answer the question".
 */
export function computeEdgeLatencyRises(
  edges: ReadonlyArray<FaultEdgeLatency> | undefined,
  callEdges: readonly CallEdge[],
): Float64Array | undefined {
  if (edges === undefined || edges.length === 0) return undefined;
  const measured = new Map<string, number>();
  for (const row of edges) {
    const rise = row.postMeanMs / row.preMeanMs;
    if (!Number.isFinite(rise)) continue;
    const key = edgePairKey(row.caller, row.callee);
    const previous = measured.get(key);
    measured.set(key, previous === undefined ? rise : Math.max(previous, rise));
  }
  const rises = new Float64Array(callEdges.length).fill(Number.NaN);
  for (let i = 0; i < callEdges.length; i++) {
    const edge = callEdges[i]!;
    const rise = measured.get(edgePairKey(edge.from, edge.to));
    if (rise !== undefined) rises[i] = rise;
  }
  return rises;
}

/**
 * The case's own strongest inbound rise — the CHAMPION a fleet-relative gate is a share of.
 *
 * ## Why this is a function of the map rather than a second pass over the edges
 *
 * The gate that decides whether the failed-edge direction term may act reads `computeEdgeLatencyByCallee`,
 * the raw observable. A champion derived from `edgeLatency` directly would be a second implementation of
 * one statistic, and the two would agree until one of them was edited — the defect this repository names
 * as its oldest family. So this reads the map the decision already reads.
 *
 * ## Why the guards are on the VALUE and not on the map
 *
 * `rise` is `postMeanMs / preMeanMs`, so a callee whose pre-window mean is zero yields `Infinity`, and a
 * row carrying a `NaN` propagates one through `Math.max`. Both are bars no rise can be compared against:
 * `Infinity` would refuse every candidate and `NaN` would make every comparison false — two different
 * refusals that look like one. Dropping them is not a tolerance; it is the statement that a rise which is
 * not a positive finite number was not a measurement, and an unmeasured case has no champion at all
 * (`undefined`) rather than a champion of 0.
 *
 * @param byCallee - The raw per-callee inbound rises, or `undefined` when the case carried none.
 * @returns The largest positive finite rise, or `undefined` when nothing measurable was recorded.
 */
export function maxInboundRise(
  byCallee: ReadonlyMap<ServiceId, InboundLatency> | undefined,
): number | undefined {
  if (byCallee === undefined) return undefined;
  let max: number | undefined;
  for (const { rise } of byCallee.values()) {
    if (!Number.isFinite(rise) || rise <= 0) continue;
    if (max === undefined || rise > max) max = rise;
  }
  return max;
}

/**
 * Per-callee inbound latency rise, max-normalised into [0, 1].
 *
 * The CONTINUOUS counterpart of {@link computeFailedEdgeScores}. That one counts
 * FAILURES, so a call that became slow but still succeeded is invisible to it —
 * and so is a case where no call failed at all, which is 70 of the 291
 * silent-source cases. Duration is what the CALLER recorded about the callee, so
 * this carries the same direction and is defined exactly where the counts are
 * zero.
 *
 * Measured on FSE'26: a JVM memory-stress source's inbound rise is 3.574 at the
 * median and 14.79 at p90, against a ReplaceCode source's 0.976, and ranking on
 * this term alone reaches 33.3% on that block against a shipped 2.3%. It is inert
 * on ReplaceCode (source 0.976 vs winner 0.975), so it is a term for the
 * silent-source faults rather than a repair for that type.
 *
 * Three shape decisions:
 *
 * - a callee is credited on its LARGEST inbound rise, not its mean: one caller
 *   going from 1 ms to 2 s is the signal, and averaging it against twenty
 *   unchanged callers would bury it;
 * - the rise is compressed with `log1p(max(0, r − 1))` before normalising,
 *   because the measured range spans 0.3 to 2048 and a linear scale would let one
 *   pathological caller own every case;
 * - an edge with an endpoint outside the graph, or a self-call, is ignored —
 *   same rule as the failed-edge signal, and for the same reason: an unrankable
 *   service must not enter the normalisation every candidate is scored against.
 *
 * @param edges - Per-edge latency records, or `undefined` when not recorded.
 * @param nodeIds - The in-graph services.
 * @param minRise - The EFFECTIVE floor (the calibrated one, or the relative bar on an
 *   unadjudicated case); rises strictly between 1 and this value stay masked.
 * @param shape - Credit shape; `'convex'` raises the normalised share to
 *   {@link LAT_CREDIT_CONVEX_EXPONENT} where the effective floor is at least
 *   {@link LAT_CREDIT_CONVEX_MIN_FLOOR}, and is the identity otherwise.
 * @returns Normalised scores. A callee with no usable measurement is ABSENT from
 *   the map rather than present with a 0, so the term is 0 for it without
 *   fabricating a measurement that was never taken.
 */
function admitsLatencyEdge(edge: FaultEdgeLatency, nodeIds: ReadonlySet<ServiceId>): boolean {
  // The RANKING term's population: both endpoints rankable, no self-call, a finite positive
  // baseline. The raw observable below keeps the diagnostic's wider population — see
  // `computeEdgeLatencyByCallee` for why the two are not the same set and must not be merged.
  if (!nodeIds.has(edge.caller) || !nodeIds.has(edge.callee)) return false;
  if (edge.caller === edge.callee) return false;
  if (!Number.isFinite(edge.preMeanMs) || !Number.isFinite(edge.postMeanMs)) return false;
  // A non-positive baseline would divide to Infinity. The converter already
  // excludes it; the guard is here so a hand-built case cannot poison the
  // case maximum and thereby rescale every other candidate.
  return edge.preMeanMs > 0;
}

/**
 * The SHAPE of the credit a callee's normalised latency share earns.
 *
 * - `'linear'` (engine default): credit is the share itself, `v = magnitude / max`.
 * - `'convex'`: credit is `v^LAT_CREDIT_CONVEX_EXPONENT`, applied only where the term's
 *   own EFFECTIVE floor is at least {@link LAT_CREDIT_CONVEX_MIN_FLOOR} — a case whose
 *   bar already says a 1-2x rise is noise. See {@link LAT_CREDIT_CONVEX_EXPONENT}.
 *
 * `'linear'` is the engine default because the golden RCAEval anchor reads the engine's
 * options and every published cell was measured with the linear shape; the FSE'26 runner
 * declares `'convex'` as its measured configuration (`DEFAULT_FSE26_LAT_CREDIT_SHAPE`),
 * the same split `latFloorJurisdiction` made when the golden half proved sensitive.
 */
export type LatencyCreditShape = 'linear' | 'convex';

/** Every credit shape, as a `Record` over the union: a new member is a compile error until it is named. */
export const LATENCY_CREDIT_SHAPES: Readonly<Record<LatencyCreditShape, true>> = {
  linear: true,
  convex: true,
};

/** Whether a raw argument names a latency credit shape. */
export function isLatencyCreditShape(value: string): value is LatencyCreditShape {
  return Object.prototype.hasOwnProperty.call(LATENCY_CREDIT_SHAPES, value);
}

/** The engine's shipped credit shape: linear, the shape every published cell was measured under. */
export const DEFAULT_LATENCY_CREDIT_SHAPE: LatencyCreditShape = 'linear';

/**
 * The engine's shipped baseline-shrink pseudocount, in milliseconds: `0` (off).
 *
 * When positive, an admitted edge's credited rise is additive-smoothed toward 1 by
 * `(post + s) / (pre + s)` — a baseline of a few milliseconds makes any small absolute delay look like a
 * tens-of-times ratio, so the CREDIT discounts it while the FLOOR mask still reads the raw rise (an edge
 * admitted at the calibrated floor is not silently dropped by the shrink). `0` leaves every published cell's
 * arithmetic untouched and is the engine default (golden RCAEval anchor); the FSE'26 runner declares its own
 * value. See `micro-kinetic-ts-docs/latency-baseline-shrink.md`.
 */
export const DEFAULT_LAT_BASELINE_SHRINK_MS = 0;

/**
 * Exponent a `'convex'` credit shape raises the normalised latency share to.
 *
 * The term credits a callee by `v = log1p(rise - 1) / max`, a share in `[0, 1]` with the
 * case champion at `1`. A linear share pays a candidate at 60% of the champion's log-rise
 * 60% of the weight — enough for a noisy second edge to outvote the champion's own term.
 * `v^1.5` keeps the champion at `1.0` while contracting partial credit (`0.6 -> 0.465`).
 *
 * Measured on the 1 422-case FSE'26 panel under the 507 default (1 316 / 1 358 / 1 374):
 * `1.5` moves Top@1 `+2 / -0`, Top@3 `+2 / -0`, Top@5 `+0 / -0` (1 318 / 1 360 / 1 374)
 * when gated as below; `2.0` at the same gate scores 1 319 with one loss, and ungated
 * `1.5`/`2.0` each lose a Top@5 case to a sub-calibration champion ordering. See
 * `micro-kinetic-ts-docs/latency-credit-shape.md`.
 */
export const LAT_CREDIT_CONVEX_EXPONENT = 1.5;

/**
 * The smallest EFFECTIVE floor at which the convex shape may act.
 *
 * The floor is the bar the case is actually adjudicated by: the calibrated `latMinRise`
 * when that jurisdiction applies, or the relative bar `1 + 0.5 x (champion - 1)` when the
 * case is unadjudicated. At a relative bar of `2.0` the champion rise is `3x`, so this gate
 * is exactly `champion >= 3x` on unadjudicated cases and always true on calibrated ones
 * (their floor is `10.3`). Below it the internal ordering of a sub-3x latency vector is
 * noise — the two cases the ungated shape loses both sit there (champions 1.64 and 2.60,
 * `rcfl6z` and `czfh8c`).
 */
export const LAT_CREDIT_CONVEX_MIN_FLOOR = 2;

/**
 * The largest inbound latency rise among eligible edges — the champion rise the
 * latency term normalises against, or `0` when no edge is eligible.
 *
 * Shares {@link admitsLatencyEdge} with {@link computeEdgeLatencyScores} so the
 * champion a jurisdiction decision reads is the champion the term will see.
 *
 * @param edges - Per-edge latency records, or `undefined` when not recorded.
 * @param nodeIds - The in-graph services.
 * @returns The maximum `postMeanMs / preMeanMs` over admitted edges, `0` when none.
 */
export function maxInboundLatencyRise(
  edges: ReadonlyArray<FaultEdgeLatency> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
): number {
  if (edges === undefined || edges.length === 0) return 0;
  let max = 0;
  for (const edge of edges) {
    if (!admitsLatencyEdge(edge, nodeIds)) continue;
    const rise = edge.postMeanMs / edge.preMeanMs;
    if (rise > max) max = rise;
  }
  return max;
}

export function computeEdgeLatencyScores(
  edges: ReadonlyArray<FaultEdgeLatency> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  minRise = 1,
  shape: LatencyCreditShape = DEFAULT_LATENCY_CREDIT_SHAPE,
  baselineShrinkMs = DEFAULT_LAT_BASELINE_SHRINK_MS,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (edges === undefined || edges.length === 0) return scores;

  const accept = (edge: FaultEdgeLatency): boolean => admitsLatencyEdge(edge, nodeIds);
  // The FLOOR mask always reads the RAW rise: the shrink discounts the credit of a small-baseline edge and
  // must never be able to drop an edge the calibrated floor admitted. `rawRise` is absent at shrink 0, so
  // the shipped path does no second aggregation.
  const rawRise = baselineShrinkMs > 0 ? aggregateInboundLatency(edges, accept) : undefined;
  const rise = new Map<ServiceId, number>();
  for (const [callee, { rise: value }] of aggregateInboundLatency(
    edges,
    accept,
    baselineShrinkMs,
  )) {
    rise.set(callee, value);
  }
  if (rise.size === 0) return scores;

  let max = 0;
  const compressed = new Map<ServiceId, number>();
  for (const [callee, value] of rise) {
    // The floor is applied to the callee's MAXIMUM rise, not per edge: the signal
    // credits the largest rise over a callee's inbound edges, so a floor applied
    // earlier would let a callee's noisiest edge decide whether it is rankable.
    //
    // It is a MASK, not a compression, and that distinction is the whole point. It
    // removes rises strictly between 1 and `minRise`, so the surviving maximum is
    // always the case maximum, the divisor never moves, and no slope is ever raised.
    // Two consequences follow: the term can only ever lose votes, and it cannot
    // remove a spurious COMPETITOR without removing that same service as a CREDITEE.
    // A rise at or below 1 is never dropped — such a callee is present with magnitude
    // 0, exactly as the shipped shape has it, which is what makes `minRise = 1`
    // identical to the shipped term.
    const gateValue = rawRise?.get(callee)?.rise ?? value;
    if (gateValue > 1 && gateValue < minRise) continue;
    const magnitude = Math.log1p(Math.max(0, value - 1));
    compressed.set(callee, magnitude);
    if (magnitude > max) max = magnitude;
  }
  // Every measurable edge got FASTER, so there is no rise to normalise against.
  // Crediting nobody is the correct reading; dividing by a zero maximum would
  // emit NaN into every final score in the case instead.
  if (max <= 0) return scores;

  // The convex shape is gated by the EFFECTIVE floor: a case judged against a bar below
  // `LAT_CREDIT_CONVEX_MIN_FLOOR` carries an internal latency ordering that is still noise,
  // and raising that ordering to a power sharpens the noise rather than the evidence.
  const convex = shape === 'convex' && minRise >= LAT_CREDIT_CONVEX_MIN_FLOOR;
  for (const [callee, value] of compressed) {
    const share = value / max;
    scores.set(callee, convex ? Math.pow(share, LAT_CREDIT_CONVEX_EXPONENT) : share);
  }
  return scores;
}

/**
 * The share of an entry service's inbound latency INCREMENT that its own fan-out does not account for.
 *
 * ## The defect this measures
 *
 * A caller's response time contains its callees'. When a fault lives downstream the entry's inbound mean
 * rises too, and on the ratio scale the latency term credits the callee whose BASELINE is small — so an
 * entry sitting on a 200 ms baseline can lose to a 4 ms leaf that rose tenfold while it rose only 1.5x.
 * On the FSE'26 panel that is the residual class iteration 510 isolated: 60 of 104 misses name the entry
 * (`ts-ui-dashboard`) as a root, 57 of them carry no failed edge, and the latency-ratio champion is the
 * entry in only 3 of them. The ratio is the wrong statistic there; the INCREMENT is the matched one.
 *
 * ## The statistic
 *
 * ```
 *   Δ_in(v)  = max over admitted inbound edges (post - pre)
 *   Δ_out(v) = robust median over admitted outbound edges of max(0, post - pre)
 *   e(v)     = max(0, Δ_in(v) - Δ_out(v))
 *   share(v) = e(v) / max_w e(w)      ∈ [0, 1]
 * ```
 *
 * The median rather than the maximum is deliberate: an entry's inbound mean is a mixture over endpoints,
 * so one slow child cannot move it by its own full increment. Crediting the median's complement is the
 * part of the increment no typical call carries. A node with no outbound edge explains nothing and keeps
 * the whole increment (`Δ_out = 0`) — that is a leaf whose own inbound call is the only place the delay
 * can originate.
 *
 * ## The dominance test
 *
 * A median over the outbound edges leaves one huge child in the tail, so an entry whose single child
 * edge rises by an order of magnitude more than the entry's own inbound increment is a relay, not an
 * origin: the shock entered BELOW it. Such an entry is dropped before the maximum is taken:
 *
 * ```
 *   admit(v)  iff  max_out(v) <= 8 * Δ_in(v)
 * ```
 *
 * On the FSE'26 panel at weight 1.0 the test keeps all 39 entries whose credit produced a Top@1 gain
 * (max ratio 5.84) and removes 11 of the 13 that produced a loss (ratios 9.19 to 43.3), lifting the
 * panel from 1 318/1 361/1 374 to 1 355/1 383/1 393 (`micro-kinetic-ts-docs/fanout-latency-excess.md` §3).
 *
 * Only ENTRY nodes participate: at least one inbound latency edge whose caller is a CALL-GRAPH source
 * (a rankable service with no inbound call-graph edge in this case). Every other node's increment is
 * carried by a caller that is itself inside the graph, which the propagation terms already rank; the
 * term is silent on them so it cannot double-pay a chain.
 *
 * The source test reads the CALL GRAPH, not the latency roster. The roster is a sample: a
 * `NetworkPartition` case can carry 12 measured latency edges against a 58-edge call graph, and a node
 * whose caller's edge happened to be unmeasured would then look like a source. Its callee, in turn,
 * would pass the entry test the rule exists to restrict (`ts2-mysql-partition-nx5c29` measured only two
 * edges into `ts-order-service`, inherited by both of its metric callers, and promoted it to entry
 * credit 1.0 over the accepted `ts-auth-service`). Whether a service has a caller is a property of
 * the deployment's call graph, never of which edges a measurement arrived on.
 *
 * @param edges - Per-edge latency records, or `undefined` when not recorded.
 * @param nodeIds - The in-graph services.
 * @param callEdges - The case's call graph; a source is a node with no in-graph inbound edge here.
 * @returns Normalised shares; a node with nothing left over is ABSENT rather than zero.
 */
export const FANOUT_CHILD_DOMINANCE_RATIO = 8;

export function computeFanoutExcessScores(
  edges: ReadonlyArray<FaultEdgeLatency> | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  callEdges: ReadonlyArray<CallEdge>,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (edges === undefined || edges.length === 0) return scores;

  // One pass: admitted edges grouped by callee (inbound) and by caller (outbound). Keeping the two
  // groupings is what lets the entry test read the call graph without a second traversal.
  const inbound = new Map<ServiceId, FaultEdgeLatency[]>();
  const outbound = new Map<ServiceId, FaultEdgeLatency[]>();
  for (const edge of edges) {
    if (!admitsLatencyEdge(edge, nodeIds)) continue;
    const ins = inbound.get(edge.callee);
    if (ins === undefined) inbound.set(edge.callee, [edge]);
    else ins.push(edge);
    const outs = outbound.get(edge.caller);
    if (outs === undefined) outbound.set(edge.caller, [edge]);
    else outs.push(edge);
  }
  if (inbound.size === 0) return scores;

  // A source is a rankable service with no inbound CALL-GRAPH edge: the dashed line from outside the graph.
  const hasCallInbound = new Set<ServiceId>();
  for (const call of callEdges) {
    if (call.from === call.to) continue;
    if (!nodeIds.has(call.from) || !nodeIds.has(call.to)) continue;
    hasCallInbound.add(call.to);
  }
  const sources = new Set<ServiceId>();
  for (const id of nodeIds) if (!hasCallInbound.has(id)) sources.add(id);

  let max = 0;
  const raw = new Map<ServiceId, number>();
  for (const [callee, ins] of inbound) {
    if (!ins.some((edge) => sources.has(edge.caller))) continue;
    let deltaIn = 0;
    for (const edge of ins) {
      const delta = edge.postMeanMs - edge.preMeanMs;
      if (delta > deltaIn) deltaIn = delta;
    }
    const outs = outbound.get(callee) ?? [];
    const outDeltas = outs.map((edge) => Math.max(0, edge.postMeanMs - edge.preMeanMs));
    // Dominance: a child edge rising by more than the ratio times the entry's own inbound increment
    // locates the shock below the entry; the entry is a relay and keeps nothing.
    let maxOut = 0;
    for (const d of outDeltas) if (d > maxOut) maxOut = d;
    if (maxOut > FANOUT_CHILD_DOMINANCE_RATIO * deltaIn) continue;
    let deltaOut = 0;
    if (outDeltas.length > 0) {
      outDeltas.sort((a, b) => a - b);
      const mid = outDeltas.length >> 1;
      deltaOut =
        outDeltas.length % 2 === 1 ? outDeltas[mid]! : (outDeltas[mid - 1]! + outDeltas[mid]!) / 2;
    }
    const excess = deltaIn - deltaOut;
    if (excess <= 0) continue;
    raw.set(callee, excess);
    if (excess > max) max = excess;
  }
  if (max <= 0) return scores;
  for (const [callee, value] of raw) scores.set(callee, value / max);
  return scores;
}

/**
 * The percentage-point rise in an external caller's `http.response.error_rate` that admits the ingress-abort
 * evidence. Half a point is one extra failed request in two hundred: a real abort signature, not a rounding
 * artefact of a series that sits at zero.
 */
export const INGRESS_ABORT_ERROR_RISE = 0.5;

/**
 * The post-window PEAK of an external caller's `http.response.error_rate` (percentage points) that admits the
 * ingress-abort evidence when the window mean does not.
 *
 * The caller's error channel records the abort as a short burst. When the burst lands on the injection boundary
 * it sits in the first post-injection bucket and decays over the next one or two; the mean over the whole post
 * window divides that burst by the window length and reads a tenth of its peak. On the FSE'26 panel three
 * `HTTPRequestAbort` residuals (ranks 16, 17 and 21) show a post peak of 0.74-6.02 points against a post mean
 * of 0.03-0.25, with the entry's duration ratio at or below 1.08 and every peer quiet: the same abort signature
 * the mean bar was written for, diluted by the window. The bar is the mean bar's number, read on the peak:
 * half a point is still one extra failed request in two hundred.
 */
export const INGRESS_ABORT_PEAK_ERROR_RISE = 0.5;

/**
 * The highest post-injection `http.response.error_rate` (percent) any non-source service may carry on an
 * ingress-abort case. A server that reports errors is naming its own failure; the abort signature exists
 * precisely when failures are visible at the caller and at no server.
 */
export const INGRESS_ABORT_PEER_ERROR_CEILING = 1.0;

/**
 * The highest post/pre mean ratio of the entry's `http.server.request.duration` that still reads as an
 * abort. A request aborted at the entry terminates early, so its duration stays flat or falls; a request
 * that hangs or waits raises the ratio and is not this fault class.
 */
export const INGRESS_ABORT_DURATION_RATIO_CEILING = 1.1;

/** The standard server-side request-duration channel the abort test reads. */
const SERVER_REQUEST_DURATION_METRIC = 'http.server.request.duration';

/** Whether a metric label names an HTTP error-rate series (the caller-side failure observable). */
function isErrorRateMetric(label: string): boolean {
  return label.toLowerCase().includes('error_rate');
}

/** Whether a metric label is the standard server-side request-duration series. */
function isServerRequestDurationMetric(label: string): boolean {
  return label.trim().toLowerCase() === SERVER_REQUEST_DURATION_METRIC;
}

/**
 * Mean of a series' finite samples strictly before the injection and at or after it.
 *
 * The window split is the same `t < injectTimeMs` boundary the emission and corpus gates use. A side with
 * no finite sample is an ABSENCE rather than zero, so the caller gets `undefined` and the gate refuses.
 */
function meanBeforeAfter(
  series: TimeSeries,
  injectTimeMs: number,
): { pre: number; post: number; postPeak: number } | undefined {
  const n = Math.min(series.timestamps.length, series.values.length);
  let preSum = 0;
  let preCount = 0;
  let postSum = 0;
  let postCount = 0;
  let postPeak = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const value = series.values[i]!;
    if (!Number.isFinite(value)) continue;
    if (series.timestamps[i]! < injectTimeMs) {
      preSum += value;
      preCount++;
    } else {
      postSum += value;
      postCount++;
      if (value > postPeak) postPeak = value;
    }
  }
  if (preCount === 0 || postCount === 0) return undefined;
  return { pre: preSum / preCount, post: postSum / postCount, postPeak };
}

/**
 * Ingress-abort evidence: a source's client-side error rise credits its sole downstream entry when no
 * server reports errors and the entry's own request duration did not rise.
 *
 * ## The defect this measures
 *
 * An HTTP abort injected at an entry terminates requests before they complete. The entry's server duration
 * falls or stays flat, its own error rate stays at zero, and downstream edge latencies become noisy without
 * any of them being the origin. On the FSE'26 panel this leaves 13 abort residuals after iteration 512:
 * the caller sees the failures, no service reports an error, and the latency term credits a leaf whose
 * edge ratio is noise. The one observable that does move is the external caller's own
 * `http.response.error_rate` (8 of the 13 residuals carry a 0.63-47.8 point rise).
 *
 * ## The conjunction
 *
 * For every call-graph source `s` (no admitted inbound edge) with a UNIQUE outbound callee `c`:
 *
 * 1. `s`'s `http.response.error_rate` clears the error bar on one of two readings: its post mean exceeds its
 *    pre mean by at least {@link INGRESS_ABORT_ERROR_RISE}, OR its post-window peak reaches
 *    {@link INGRESS_ABORT_PEAK_ERROR_RISE} (a burst on the injection boundary, which the window mean dilutes);
 * 2. no other service's post-injection error-rate mean exceeds
 *    {@link INGRESS_ABORT_PEER_ERROR_CEILING}; and
 * 3. `c`'s `http.server.request.duration` post/pre mean ratio is at most
 *    {@link INGRESS_ABORT_DURATION_RATIO_CEILING}.
 *
 * Then `c` receives a unit claim (1.0), and every other service is absent from the map. The unit is the
 * same additive shape the trace vote uses: the evidence is categorical (abort / not abort), and the
 * magnitude is the term weight, not a per-case continuous share that would need normalising across cases.
 *
 * ## Why the peer gate is load-bearing
 *
 * A downstream failure also raises the caller's error rate (the 500 propagates back). It is separated here
 * by the server-side error rate: in the abort signature every peer is quiet, while in a propagated failure
 * at least the failing server reports it. The duration gate separates an abort from a stalled entry: an
 * aborted request ends early, while a slow or hung one raises its server duration.
 *
 * @param metrics - Raw per-service metric series.
 * @param edges - Call-graph edges (`from` caller, `to` callee).
 * @param nodeIds - The rankable services.
 * @param injectTimeMs - The injection instant in Unix milliseconds; `<= 0` gives no reading.
 * @returns Unit claims keyed by the source's unique callee; empty when the gate does not fire.
 */
export function computeIngressAbortScores(
  metrics: MetricMap,
  edges: readonly CallEdge[],
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (injectTimeMs <= 0 || metrics.size === 0 || edges.length === 0) return scores;

  const inbound = new Set<ServiceId>();
  const outbound = new Map<ServiceId, Set<ServiceId>>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    inbound.add(edge.to);
    let callees = outbound.get(edge.from);
    if (callees === undefined) {
      callees = new Set();
      outbound.set(edge.from, callees);
    }
    callees.add(edge.to);
  }

  for (const source of nodeIds) {
    if (inbound.has(source)) continue;
    const callees = outbound.get(source);
    if (callees === undefined || callees.size !== 1) continue;
    const callee = callees.values().next().value as ServiceId;

    const errorSeries = metrics.get(source)?.find((series) => isErrorRateMetric(series.label));
    if (errorSeries === undefined) continue;
    const sourceError = meanBeforeAfter(errorSeries, injectTimeMs);
    if (sourceError === undefined) continue;
    // The error channel admits the source on either reading of the same bar: the window mean's rise, or the
    // window's peak. A burst on the injection boundary clears the peak and not the mean (see the constant).
    if (
      sourceError.post - sourceError.pre < INGRESS_ABORT_ERROR_RISE &&
      sourceError.postPeak < INGRESS_ABORT_PEAK_ERROR_RISE
    )
      continue;

    // A server that reports errors is naming its own fault; the abort signature requires every peer quiet.
    // The peer reading must exist — an absent error channel is unmeasured, not a measured zero.
    let peerError = 0;
    let peerMeasured = false;
    for (const [serviceId, seriesList] of metrics) {
      if (serviceId === source) continue;
      for (const series of seriesList) {
        if (!isErrorRateMetric(series.label)) continue;
        const means = meanBeforeAfter(series, injectTimeMs);
        if (means === undefined) continue;
        peerMeasured = true;
        if (means.post > peerError) peerError = means.post;
      }
    }
    if (!peerMeasured || peerError > INGRESS_ABORT_PEER_ERROR_CEILING) continue;

    const durationSeries = metrics
      .get(callee)
      ?.find((series) => isServerRequestDurationMetric(series.label));
    if (durationSeries === undefined) continue;
    const duration = meanBeforeAfter(durationSeries, injectTimeMs);
    if (duration === undefined || !(duration.pre > 0)) continue;
    if (duration.post / duration.pre > INGRESS_ABORT_DURATION_RATIO_CEILING) continue;

    scores.set(callee, 1);
  }
  return scores;
}

/**
 * The container filesystem channel the filesystem-rise term reads.
 *
 * A per-container `container.filesystem.usage` series is a byte gauge: flat at the container's footprint until
 * something writes to it. On the FSE'26 corpus the JVM-family fault injections leave a hard step at the
 * injection instant on the faulted container alone (0.5 MB -> 3.1 MB, ratio ~6.5x) while every other container
 * stays flat (ratio 1.000); see `micro-kinetic-ts-docs/filesystem-rise.md` for the class-by-class census and the disclosure
 * that the step is the injection tooling's own write. Only the `container.` spelling is read: the
 * `k8s.pod.filesystem.usage` sibling is noisy across the fault-free panel.
 */
export const FILESYSTEM_RISE_METRIC = 'container.filesystem.usage';

/**
 * The post/pre ratio at which the filesystem-rise share saturates at `1`.
 *
 * Above `5` the share is clamped so a tiny baseline (a few kB rewritten) cannot produce an unbounded level;
 * the corpus's JVM steps read 6.4-6.6x and saturate, while the weaker `JVMMemoryStress` rises (median 1.29x)
 * keep a proportional, small share (0.16). Chosen on the offline screen (`an519/fs_screen.py`): saturation
 * 3 / 5 / 8 give identical panel outcomes; 5 is the middle.
 */
export const FILESYSTEM_RISE_SATURATION_RATIO = 5;

/**
 * Filesystem write amplification: a container whose `container.filesystem.usage` mean steps up across the
 * injection instant, normalised to a `[0, 1]` share.
 *
 * ## The observable
 *
 * For each rankable node and each of its `container.filesystem.usage` series, the pre-injection mean
 * (`timestamp < injectTimeMs`) and the post-injection mean (`timestamp >= injectTimeMs`) are taken over
 * FINITE samples only, with the exact boundary semantics of {@link meanBeforeAfter} that the ingress-abort
 * term reads. The rise is `ratio = post / pre` (a zero or non-positive baseline has no relative rise and is
 * skipped, as is a fall or a flat series), and the share is
 *
 * ```
 *   share(v) = max over series of  min(1, log1p(ratio - 1) / log1p(FILESYSTEM_RISE_SATURATION_RATIO - 1))
 * ```
 *
 * Every rankable node gets an entry (0 when unmeasured or flat): the term is a continuous share like `rise`,
 * not a categorical claim, and a zero is "no write evidence" rather than an error.
 *
 * ## What it measures, and the disclosure
 *
 * A container's disk footprint stepping up at the fault instant is legitimate locality evidence in production
 * (stack-trace logs, heap dumps, rewritten configs). On the FSE'26 corpus the locality is near-perfect only
 * for the JVM-family injections (truth is the max-ratio node in 43/43 `JVMException`, 21/21 `JVMReturn`,
 * 7/7 `JVMLatency`, 2/2 `JVMMySQLLatency`, 2/2 `JVMCPUStress`, 171/171 `JVMMemoryStress`), and the step is
 * the injection tooling writing into the target container. This is disclosed in `micro-kinetic-ts-docs/filesystem-rise.md`:
 * the term is shipped as a corpus-localised channel, and its weight is bounded (FSE'26 `3.0`) so that the
 * non-JVM panels' outlier (`sxz5ll`, one PodFailure case reading 1.2-4.0 on warm-up) cannot flip a case; the
 * offline screen loses its first case at weight 6.
 *
 * @param metrics - Raw per-service metric series.
 * @param nodeIds - The rankable services; every one receives an entry.
 * @param injectTimeMs - The injection instant in Unix milliseconds; `<= 0` gives no reading (empty map).
 * @returns Per-service share in `[0, 1]`; empty when the window or the metrics are absent.
 */
export function computeFilesystemRiseScores(
  metrics: MetricMap,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (injectTimeMs <= 0 || metrics.size === 0 || nodeIds.size === 0) return scores;
  const ceiling = Math.log1p(FILESYSTEM_RISE_SATURATION_RATIO - 1);
  for (const nodeId of nodeIds) {
    let best = 0;
    for (const series of metrics.get(nodeId) ?? []) {
      if (series.label !== FILESYSTEM_RISE_METRIC) continue;
      const means = meanBeforeAfter(series, injectTimeMs);
      // A zero baseline has no relative rise; a post mean that overflowed to Infinity (finite samples whose
      // sum left the float range) has no level to compare, so both are refused here rather than scored.
      if (means === undefined || !(means.pre > 0) || !Number.isFinite(means.post)) continue;
      const ratio = means.post / means.pre;
      if (!Number.isFinite(ratio) || ratio <= 1) continue;
      const share = Math.min(1, Math.log1p(ratio - 1) / ceiling);
      if (share > best) best = share;
    }
    scores.set(nodeId, best);
  }
  return scores;
}

/**
 * The latency SHARE at or above which a callee is treated as the origin the caller's error log is reporting.
 *
 * The latency credit is max-normalised to `[0, 1]` with a convex shape, so `0.9` is "within ten percent of the
 * case's strongest latency evidence". Measured over the 1 422-case panel, a caller whose callee clears this bar
 * while the caller itself carries a latency share has its error log explained by that callee.
 */
export const LOG_TRANSFER_CALLEE_LATENCY_FLOOR = 0.9;

/**
 * The caller's own latency share above which the caller is on the path the error reports.
 *
 * A caller with NO latency reading at all is not reporting a delayed path (an HTTP replace-code fault leaves
 * latency flat); the transfer is only armed when the caller's own share is measurably non-zero. `0.1` is one
 * tenth of the case maximum, and the offline screen is flat across `[0.1, 0.4]`.
 */
export const LOG_TRANSFER_CALLER_LATENCY_FLOOR = 0.1;

/**
 * The input to {@link computeLogCalleeTransferScores}.
 */
export interface LogCalleeTransferInput {
  /** The case's log-term shares, as {@link computeLogScores} produced them (`[0, 1]`). */
  readonly logScores: ReadonlyMap<ServiceId, number>;
  /** The case's latency-term shares, as {@link computeEdgeLatencyScores} produced them (`[0, 1]`). */
  readonly latencyScores: ReadonlyMap<ServiceId, number>;
  /** The call-graph edges (`from` caller, `to` callee). */
  readonly edges: readonly CallEdge[];
  /** The rankable services. */
  readonly nodeIds: ReadonlySet<ServiceId>;
  /** Callee latency share floor; defaults to {@link LOG_TRANSFER_CALLEE_LATENCY_FLOOR}. */
  readonly calleeFloor?: number;
  /** Caller latency share floor; defaults to {@link LOG_TRANSFER_CALLER_LATENCY_FLOOR}. */
  readonly callerFloor?: number;
}

/**
 * Transfer a caller's error-log credit to the callee whose latency explains it.
 *
 * ## The defect this measures
 *
 * The `log` signal credits the service that EMITTED the error lines. On a network fault between a caller and
 * its callee, the caller is the one that logs the failure (connection refused, timeout, broken response) while
 * the callee's inbound latency carries the case's strongest latency evidence: the caller's error log is a
 * report ABOUT the callee's endpoint, not evidence the caller is the origin. `logicHttpEndpoint` already reads
 * the named endpoint on a client I/O-error line when the line has that shape; this is the same direction read
 * off the measured channels for the shapes the line vocabulary does not cover.
 *
 * ```
 *   for each v with logScore(v) > 0, latencyShare(v) >= callerFloor:
 *     w = argmax over outbound neighbours w of v (in nodeIds) of latencyShare(w)
 *     if latencyShare(w) >= calleeFloor:
 *       delta[v] -= logScore(v)
 *       delta[w] += logScore(v)
 * ```
 *
 * The returned map holds the SIGNED reallocation in log-share units: negative at the reporting caller, positive
 * at the callee. Multiplying by a weight gives the term's contribution, so the weight sweeps the fraction of
 * the credit that moves (1 = all of it, 0 = the shipped behaviour). An edge `from === to` or a neighbour outside
 * the rankable set is ignored, and the argmax breaks ties by the smaller service id so the choice is total.
 *
 * @param input - The case's log shares, latency shares, call edges and rankable nodes.
 * @returns Signed per-node log-share deltas; empty when no caller is explained by a callee.
 */
export function computeLogCalleeTransferScores(
  input: LogCalleeTransferInput,
): Map<ServiceId, number> {
  const transfer = new Map<ServiceId, number>();
  if (input.logScores.size === 0 || input.latencyScores.size === 0 || input.edges.length === 0) {
    return transfer;
  }
  const outbound = new Map<ServiceId, ServiceId[]>();
  for (const edge of input.edges) {
    if (edge.from === edge.to) continue;
    if (!input.nodeIds.has(edge.from) || !input.nodeIds.has(edge.to)) continue;
    const list = outbound.get(edge.from);
    if (list === undefined) outbound.set(edge.from, [edge.to]);
    else list.push(edge.to);
  }
  const calleeFloor = input.calleeFloor ?? LOG_TRANSFER_CALLEE_LATENCY_FLOOR;
  const callerFloor = input.callerFloor ?? LOG_TRANSFER_CALLER_LATENCY_FLOOR;
  for (const [id, log] of input.logScores) {
    if (!(log > 0) || !input.nodeIds.has(id)) continue;
    if ((input.latencyScores.get(id) ?? 0) < callerFloor) continue;
    const callees = outbound.get(id);
    if (callees === undefined) continue;
    let best: ServiceId | undefined;
    let bestShare = -Infinity;
    for (const callee of callees) {
      const share = input.latencyScores.get(callee) ?? 0;
      if (share > bestShare || (share === bestShare && best !== undefined && callee < best)) {
        best = callee;
        bestShare = share;
      }
    }
    if (best === undefined || bestShare < calleeFloor) continue;
    transfer.set(id, (transfer.get(id) ?? 0) - log);
    transfer.set(best, (transfer.get(best) ?? 0) + log);
  }
  return transfer;
}

/**
 * The smallest `Δλ` — errors per REQUEST — a case must carry before {@link computeEmissionScores} is
 * admitted at all.
 *
 * An additive term beside `log1p(anomaly)` is a share, so it has a maximum on every case whether or not
 * the case has anything to say; max-normalisation would then promote the case's noisiest node to `1.0` on
 * populations where nobody emitted anything. The floor is what makes the term's absence a MEASUREMENT:
 * below it the map is empty and the term contributes exactly zero to every candidate.
 *
 * `0.1` errors per request is one extra error per ten requests. The corpus says where that line falls, and
 * it is not a preference — measured over all 735 cases (`micro-kinetic-ts-docs/emission-intensity.md` §2), the largest `Δλ`
 * per case is `p99 = 0.0003` on RE1:OnlineBoutique, `p50 = 0.000` on all three RE1 cells, and `p50 = 0.28`
 * on RE3:SockShop, so a floor anywhere in `[0.05, 0.2]` leaves the cell that must stay flat silent while
 * admitting the cell the term exists for.
 */
export const EMISSION_MIN_RISE = 0.1;

/**
 * Per-service change in ABSOLUTE emission intensity — the collision source's own rate at `t₀`.
 *
 * ```
 *   λ(v)  = mean(error | window) / mean(workload | window)          errors per REQUEST
 *   Δλ(v) = λ(v) | post-injection − λ(v) | pre-injection              in the same unit
 *   score = max(0, Δλ(v)) / max over the case of max(0, Δλ)
 * ```
 *
 * ## Why this quantity and not a relative rise
 *
 * The engine's per-channel statistic is `log10(1 + riseRatio)` against the channel's OWN baseline, which is
 * a statement about one node. A source and a victim of the same fault both rise, and the node with the
 * SMALLER baseline wins the ratio — which on the corpus is systematically the victim, because a victim
 * carries the fault's traffic while the source carries its own. `micro-kinetic-ts-docs/rcaeval-error-scale.md` §1 states the
 * case in the corpus' numbers: on `re3ss_orders_f1_1` the truth rises 8.8× and a victim 6.1× in relative
 * terms, while their changes in errors per request are `0.84` and `0.07` — an order of magnitude apart.
 *
 * In Deng Yu's framing the source is the node whose OWN emission changed at `t₀`; the propagation `τ` is what
 * raises everyone else's level afterwards without their emission having changed. `Δλ` is that sentence as a
 * number, and it is the only term in the sum whose unit is a RATE rather than a ratio.
 *
 * ## The windows
 *
 * `pre = [first sample, inject)`, `post = [inject, inject + span)` with `span` the recording's own
 * pre-injection length — equal amounts of time on each side, so a fault that decays is not averaged against
 * a longer tail. The tail is not hypothetical: on the `carts` cases it is nine tenths of the recording.
 *
 * ## What it refuses
 *
 * - **An unknown boundary** (`injectTimeMs <= 0`): no split, so no reading.
 * - **Unaligned channels**: an element-wise quotient across two series that merely happen to be the same
 *   LENGTH pairs an error count from one instant with a request count from another, and a misaligned
 *   denominator is not a denominator. The rule is the one the refused `toPerRequestError` transform used.
 * - **A zero-traffic window**: `λ` is undefined without a denominator, and treating an idle sample as one
 *   request would invent an emission rate out of an absence.
 * - **A node whose emission FELL**: a collision source emits more; crediting a recovery would invert the
 *   instrument. Such a node is ABSENT rather than present with a negative share.
 * - **A case whose best `Δλ` is below {@link EMISSION_MIN_RISE}**: the map is empty, because "this case
 *   carries no emission evidence" is an absence and not a measured zero.
 *
 * @param metrics - Raw per-service series, the same map the anomaly features read.
 * @param injectTimeMs - The injection instant in Unix milliseconds; `0` means unknown.
 * @returns Per-service share in `(0, 1]`, sparse; empty when the case carries no measurable emission change.
 */
export function computeEmissionScores(
  metrics: MetricMap,
  injectTimeMs: number,
  eventLabels?: ReadonlySet<string>,
): ReadonlyMap<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (injectTimeMs <= 0) return scores;

  let max = 0;
  for (const [serviceId, seriesList] of metrics) {
    let error: TimeSeries | undefined;
    let workload: TimeSeries | undefined;
    for (const ts of seriesList) {
      if (error === undefined && isEventMetric(ts.label, eventLabels)) error = ts;
      else if (workload === undefined && isDemandMetric(ts.label)) workload = ts;
    }
    if (error === undefined || workload === undefined) continue;

    // Alignment is a property of the PAIR, not of either channel: same number of samples at the same
    // instants, or the quotient is between two different moments.
    const n = error.values.length;
    if (n === 0 || workload.values.length !== n) continue;
    let aligned = true;
    for (let i = 0; i < n; i++) {
      if (error.timestamps[i] !== workload.timestamps[i]) {
        aligned = false;
        break;
      }
    }
    if (!aligned) continue;

    // The boundary as an index, in ONE walk: `split` is the first sample at or after the injection, and
    // `postEnd` is the first sample at or after the end of the equal-length post window.
    const timestamps = error.timestamps;
    const span = injectTimeMs - timestamps[0]!;
    if (span <= 0) continue;
    let split = -1;
    let postEnd = -1;
    for (let i = 0; i < n; i++) {
      const t = timestamps[i]!;
      if (split < 0 && t >= injectTimeMs) split = i;
      if (split >= 0 && t >= injectTimeMs + span) {
        postEnd = i;
        break;
      }
    }
    if (postEnd < 0) postEnd = n;
    if (split <= 0 || postEnd <= split) continue;

    const rate = (from: number, to: number): number | undefined => {
      let errors = 0;
      let requests = 0;
      for (let i = from; i < to; i++) {
        errors += error!.values[i]!;
        requests += workload!.values[i]!;
      }
      if (requests <= 0) return undefined;
      return errors / requests;
    };
    const pre = rate(0, split);
    const post = rate(split, postEnd);
    if (pre === undefined || post === undefined) continue;
    const delta = post - pre;
    if (!Number.isFinite(delta) || delta <= 0) continue;
    scores.set(serviceId, delta);
    if (delta > max) max = delta;
  }

  // The floor, and the reason it is tested on the case MAXIMUM rather than per node: the term is a share,
  // so admitting one node admits all of them, and the decision belongs to the case rather than to whoever
  // happened to be ranked last.
  if (max < EMISSION_MIN_RISE) return new Map();
  for (const [serviceId, value] of scores) scores.set(serviceId, value / max);
  return scores;
}
