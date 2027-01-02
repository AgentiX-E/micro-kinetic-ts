/**
 * The `lat` carrier census on FSE'26.
 *
 * ## Question
 *
 * The per-edge latency term (`lat`) credits a callee by the maximum inbound edge rise its callers
 * observed, log-compressed, max-normalised and raised to the convex share where the case floor allows.
 * On the 22 FSE'26 misses the term carries five cases (the 554 carrier census, register the earlier record). This
 * module replays the term's arithmetic from each case's raw `traceEdgeLatency` so a runner can verify
 * the replay against the recorded credit, and profiles the edges behind each callee's credit.
 *
 * ## No arms
 *
 * The census is descriptive: it adopts nothing, changes no option and gates no candidate. The replay
 * mirrors `computeEdgeLatencyScores` / `resolveLatencyFloor` in `src/tree/pruning/ranking-signals.ts`
 * and `latency-floor-jurisdiction.ts`; the runner verifies it against the recorded credit on the whole
 * panel before anything is read.
 *
 * @module benchmarks/lat-carrier-census
 */

/** Which cases the calibrated latency floor governs, as the engine names it. */
export type LatencyFloorJurisdiction = 'every-case' | 'unadjudicated';

/** The credit shape of the latency share, as the engine names it. */
export type LatencyCreditShape = 'linear' | 'convex';

/** One raw edge-latency tuple `[caller, callee, preMeanMs, postMeanMs]`. */
export type LatEdgeTuple = readonly [string, string, number, number];

/** The raw case fields the census reads. */
export interface RawLatCase {
  /** The metric map keyed by service: its keys are the rankable nodes. */
  readonly metrics: Readonly<Record<string, unknown>>;
  /** Per-edge latency records; absent when the case carries none. */
  readonly traceEdgeLatency?: readonly LatEdgeTuple[];
  /** Failed trace edges; only their presence matters (it arbitrates the floor). */
  readonly failedTraceEdges?: readonly unknown[];
}

/** The configuration the replay resolves the floor and computes shares with. */
export interface LatReplayConfig {
  readonly calibratedFloor: number;
  readonly jurisdiction: LatencyFloorJurisdiction;
  readonly shape: LatencyCreditShape;
  readonly baselineShrinkMs: number;
}

/**
 * The FSE'26 measured configuration: engine `DEFAULT_LAT_MIN_RISE` (10.3), the runner's
 * `unadjudicated` jurisdiction, `convex` share and 3 ms baseline shrink.
 */
export const FSE26_LAT_REPLAY_CONFIG: LatReplayConfig = {
  calibratedFloor: 10.3,
  jurisdiction: 'unadjudicated',
  shape: 'convex',
  baselineShrinkMs: 3,
};

/** The FSE'26 term weight (engine `DEFAULT_LAT_WEIGHT`), used to turn a replayed share into a credit. */
export const FSE26_LAT_WEIGHT = 0.561495;

/** The replayed `lat` scores of one case. */
export interface LatReplay {
  /** The effective rise floor the case was adjudicated by. */
  readonly floor: number;
  /** The champion raw inbound rise (shrink-free), or 0 when no edge is admitted. */
  readonly championRise: number;
  /** Normalised credit shares (convex where the floor allows) keyed by callee. */
  readonly scores: ReadonlyMap<string, number>;
}

/**
 * Whether one edge enters the term's population: rankable endpoints, no self-call, finite positive
 * baseline. Exported so the 557 screen replays the same admission rule as the census.
 */
export function admitsLatEdge(edge: LatEdgeTuple, nodeIds: ReadonlySet<string>): boolean {
  const [caller, callee, preMeanMs, postMeanMs] = edge;
  if (!nodeIds.has(caller) || !nodeIds.has(callee) || caller === callee) return false;
  if (!Number.isFinite(preMeanMs) || !Number.isFinite(postMeanMs)) return false;
  return preMeanMs > 0;
}

/** Replay the engine's `lat` share map from a case's raw edges. */
export function replayLatScores(
  raw: RawLatCase,
  config: LatReplayConfig = FSE26_LAT_REPLAY_CONFIG,
): LatReplay {
  const nodeIds = new Set(Object.keys(raw.metrics));
  const rawMax = new Map<string, number>();
  const shrunkMax = new Map<string, number>();
  let championRise = 0;
  for (const edge of raw.traceEdgeLatency ?? []) {
    if (!admitsLatEdge(edge, nodeIds)) continue;
    const [, callee, preMeanMs, postMeanMs] = edge;
    const rawRise = postMeanMs / preMeanMs;
    const shrunkRise =
      config.baselineShrinkMs > 0
        ? (postMeanMs + config.baselineShrinkMs) / (preMeanMs + config.baselineShrinkMs)
        : rawRise;
    rawMax.set(callee, Math.max(rawMax.get(callee) ?? 0, rawRise));
    shrunkMax.set(callee, Math.max(shrunkMax.get(callee) ?? 0, shrunkRise));
    if (rawRise > championRise) championRise = rawRise;
  }

  const hasFailedEdges = (raw.failedTraceEdges?.length ?? 0) > 0;
  const floor =
    config.jurisdiction !== 'unadjudicated' ||
    hasFailedEdges ||
    championRise >= config.calibratedFloor
      ? config.calibratedFloor
      : Math.max(1, 1 + 0.5 * (championRise - 1));

  const compressed = new Map<string, number>();
  let max = 0;
  for (const [callee, value] of shrunkMax) {
    const gateValue = rawMax.get(callee)!;
    if (gateValue > 1 && gateValue < floor) continue;
    const magnitude = Math.log1p(Math.max(0, value - 1));
    compressed.set(callee, magnitude);
    if (magnitude > max) max = magnitude;
  }
  const scores = new Map<string, number>();
  if (max <= 0) return { floor, championRise, scores };
  const convex = config.shape === 'convex' && floor >= 2;
  for (const [callee, value] of compressed) {
    const share = value / max;
    scores.set(callee, convex ? Math.pow(share, 1.5) : share);
  }
  return { floor, championRise, scores };
}

/** The raw and shrunk rise of the one edge that carries a callee's credit. */
export interface LatEdgeProfile {
  readonly callee: string;
  readonly caller: string;
  readonly preMeanMs: number;
  readonly postMeanMs: number;
  /** Largest shrink-free `post / pre` over the callee's admitted edges. */
  readonly rawRise: number;
  /** Largest `(post + s) / (pre + s)` over the callee's admitted edges. */
  readonly shrunkRise: number;
}

/**
 * Profile every admitted callee's strongest inbound edge.
 *
 * Admission mirrors {@link admitsLatEdge}. The chosen edge is the one with the largest shrunk rise (the
 * value that decides the credit); `rawRise` is the largest shrink-free rise, which the floor gate
 * reads and which may come from a different edge.
 */
export function latEdgeProfiles(
  raw: RawLatCase,
  baselineShrinkMs: number = FSE26_LAT_REPLAY_CONFIG.baselineShrinkMs,
): Map<string, LatEdgeProfile> {
  const nodeIds = new Set(Object.keys(raw.metrics));
  const profiles = new Map<string, LatEdgeProfile>();
  const rawRiseOf = new Map<string, number>();
  for (const edge of raw.traceEdgeLatency ?? []) {
    if (!admitsLatEdge(edge, nodeIds)) continue;
    const [caller, callee, preMeanMs, postMeanMs] = edge;
    const rawRise = postMeanMs / preMeanMs;
    const shrunkRise = (postMeanMs + baselineShrinkMs) / (preMeanMs + baselineShrinkMs);
    rawRiseOf.set(callee, Math.max(rawRiseOf.get(callee) ?? 0, rawRise));
    const previous = profiles.get(callee);
    if (previous !== undefined && previous.shrunkRise >= shrunkRise) continue;
    profiles.set(callee, { callee, caller, preMeanMs, postMeanMs, rawRise, shrunkRise });
  }
  return new Map(
    [...profiles].map(([callee, profile]) => [
      callee,
      { ...profile, rawRise: rawRiseOf.get(callee)! },
    ]),
  );
}

/** The directed relation of `from` to `to` on the case's call graph. */
export type GraphRelation = 'self' | 'ancestor' | 'descendant' | 'unrelated';

/** Whether `start` reaches `target` through directed caller→callee edges. */
function reaches(
  adjacency: ReadonlyMap<string, readonly string[]>,
  start: string,
  target: string,
): boolean {
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index]!;
    for (const next of adjacency.get(node) ?? []) {
      if (next === target) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/**
 * How `from` stands to `to` on the call graph: `ancestor` when `from` can reach `to` (it calls through
 * to it), `descendant` when `to` can reach `from`, `self` when they are one service, else `unrelated`.
 */
export function graphRelation(
  callEdges: readonly (readonly [string, string])[],
  from: string,
  to: string,
): GraphRelation {
  if (from === to) return 'self';
  const adjacency = new Map<string, string[]>();
  for (const [caller, callee] of callEdges) {
    const list = adjacency.get(caller);
    if (list === undefined) adjacency.set(caller, [callee]);
    else list.push(callee);
  }
  if (reaches(adjacency, from, to)) return 'ancestor';
  if (reaches(adjacency, to, from)) return 'descendant';
  return 'unrelated';
}

/** One recorded term triple `[name, weight, value]`; nulls mark an absent or unweighted term. */
export type TermTriple = readonly [string, number | null, number | null];

/** Sum the recorded contribution (`weight × value`) of one term name over a candidate's terms. */
export function termContribution(terms: readonly TermTriple[], name: string): number {
  let total = 0;
  for (const [termName, weight, value] of terms) {
    if (termName !== name) continue;
    if (weight === null || value === null) continue;
    total += weight * value;
  }
  return total;
}

/**
 * The carrier term of one miss: the term name with the largest head-minus-truth contribution among the
 * terms the head records. Ties keep the first name in the head's term order; `undefined` when the head
 * records no weighted term.
 */
export function carrierTerm(
  headTerms: readonly TermTriple[],
  truthTerms: readonly TermTriple[],
): string | undefined {
  let carrier: string | undefined;
  let best = -Infinity;
  for (const [name, weight, value] of headTerms) {
    if (weight === null || value === null) continue;
    const difference = weight * value - termContribution(truthTerms, name);
    if (difference > best) {
      best = difference;
      carrier = name;
    }
  }
  return carrier;
}
