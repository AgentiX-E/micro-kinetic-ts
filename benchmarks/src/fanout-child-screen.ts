/**
 * The fanout child-side dominance gate screen on FSE'26.
 *
 * ## Question
 *
 * The shipped `fanout` term credits an entry service with the part of its inbound latency increment
 * that the median of its outbound edge increments does not explain, and drops an entry whose largest
 * outbound edge rises more than eight times that increment (`FANOUT_CHILD_DOMINANCE_RATIO = 8`). Five
 * FSE'26 misses are all `NetworkBandwidth` cases whose published head is the entry `ts-ui-dashboard`;
 * in two of them the largest child edge is 3.69× / 4.55× the entry's inbound increment (admitted by the
 * bound), in three it is below 1×. The child-side dominance test named in
 * `micro-kinetic-ts-docs/fanout-latency-excess.md` §4 asks whether a quantity computed on the CHILD — not the edge
 * ratio, and not the rank-normalised anomaly a 513 probe rejected — can drop the entry's credit on the
 * five misses without dropping it on the 73 retained cases where the term fires and the head is right.
 *
 * ## Census
 *
 * `computeFanoutChildCensus` replays the term's own arithmetic from a case's raw edges (admission rule
 * identical to `admitsLatencyEdge`/`computeFanoutExcessScores`): the share of each credited entry, and
 * the child-side statistics of its outbound neighbours. A runner verifies the census against the
 * recorded `fanout` credit before any arm is read.
 *
 * ## Gates
 *
 * Two families of 17 arms, scope `zero`:
 *
 * - `childExcess`: gate fires when `childMaxExcess / excess ≥ τ`, τ ∈ {0.5, 0.9, 1.0, 1.5, 2.0}.
 * - `ratioSparse`: gate fires when `ratio ≥ R` and `nPos2 ≤ k`, R ∈ {2, 3, 4, 5}, k ∈ {1, 2, 3},
 *   where `nPos2` counts outbound edges whose increment reaches 10 % of the entry's excess.
 *
 * A fired gate subtracts the entry's positive `fanout` credit from its score and re-sorts the case by
 * score descending, service id ascending; a case whose gate does not fire keeps its published order.
 *
 * @module benchmarks/fanout-child-screen
 */

/** One raw edge-latency tuple `[caller, callee, preMeanMs, postMeanMs]`, in the loader's order. */
export type FanoutLatencyTuple = readonly [string, string, number, number];

/** The raw case fields the census reads. */
export interface RawFanoutCase {
  /** The metric map keyed by service: its keys are the rankable nodes. */
  readonly metrics: Readonly<Record<string, unknown>>;
  /** Call-graph edges `[caller, callee]`. */
  readonly traceEdges: readonly (readonly [string, string])[];
  /** Per-edge latency records. */
  readonly traceEdgeLatency: readonly FanoutLatencyTuple[];
}

/** One outbound neighbour of a credited entry. */
export interface ChildExcess {
  /** The child's service id. */
  readonly id: string;
  /** The entry→child edge increment `post − pre`. */
  readonly edgeDelta: number;
  /** The child's own excess `Δ_in − Δ_out`. */
  readonly excess: number;
}

/** The child-side statistics of one credited entry. */
export interface FanoutEntryStat {
  /** The entry's service id. */
  readonly id: string;
  /** The term's normalised share, as recorded (`excess / case max`). */
  readonly share: number;
  /** `max over admitted inbound edges (post − pre)`. */
  readonly deltaIn: number;
  /** Median over admitted outbound edges of `max(0, post − pre)`; `0` with no outbound edge. */
  readonly deltaOut: number;
  /** `deltaIn − deltaOut`, positive (a non-positive excess is not credited). */
  readonly excess: number;
  /** Max over admitted outbound edges of `max(0, post − pre)`. */
  readonly maxOut: number;
  /** `maxOut / deltaIn`. */
  readonly ratio: number;
  /** Number of admitted outbound edges with increment `≥ 0.1 × excess`. */
  readonly nPos2: number;
  /** Max of the outbound neighbours' excess values; `0` when there is no outbound neighbour. */
  readonly childMaxExcess: number;
  /** The outbound neighbours, in the case's edge order. */
  readonly children: readonly ChildExcess[];
}

/** The τ grid of the child-excess family. */
export const CHILD_EXCESS_TAUS = [0.5, 0.9, 1.0, 1.5, 2.0] as const;

/** The R grid of the ratio × sparse-outbound family. */
export const GATE_RATIOS = [2, 3, 4, 5] as const;

/** The k grid of the ratio × sparse-outbound family. */
export const SPARSE_LIMITS = [1, 2, 3] as const;

/** One gate arm. */
export type ChildGateArm =
  | { readonly family: 'childExcess'; readonly tau: number }
  | { readonly family: 'ratioSparse'; readonly ratio: number; readonly sparse: number };

/** Every arm of the screen, in a fixed order: 5 child-excess arms then 12 ratio-sparse arms. */
export function childGateArms(): readonly ChildGateArm[] {
  const arms: ChildGateArm[] = [];
  for (const tau of CHILD_EXCESS_TAUS) arms.push({ family: 'childExcess', tau });
  for (const ratio of GATE_RATIOS) {
    for (const sparse of SPARSE_LIMITS) arms.push({ family: 'ratioSparse', ratio, sparse });
  }
  return arms;
}

/** A stable label for an arm. */
export function childGateLabel(arm: ChildGateArm): string {
  return arm.family === 'childExcess'
    ? `childExcess:${arm.tau}`
    : `ratioSparse:${arm.ratio}:${arm.sparse}`;
}

/** Whether a gate arm fires on one credited entry. */
export function childGateFires(entry: FanoutEntryStat, arm: ChildGateArm): boolean {
  if (entry.excess <= 0) return false;
  if (arm.family === 'childExcess') return entry.childMaxExcess / entry.excess >= arm.tau;
  return entry.ratio >= arm.ratio && entry.nPos2 <= arm.sparse;
}

/** One candidate of a screen case. */
export interface FanoutScreenCandidate {
  readonly service: string;
  readonly score: number;
  /** The recorded `fanout` term contribution (`weight × share`); `0` when absent. */
  readonly fanoutCredit: number;
}

/** One case of the screen. */
export interface FanoutScreenCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  /** Candidates in recorded (published) order, best first. */
  readonly candidates: readonly FanoutScreenCandidate[];
  /** Credited entries from the census; empty when no candidate carries credit. */
  readonly entries: readonly FanoutEntryStat[];
}

/** One arm's reading over the cases handed to it. */
export interface FanoutChildReading {
  readonly cases: number;
  readonly scored: number;
  /** Cases where at least one entry's gate fired. */
  readonly reach: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
  readonly gains: number;
  readonly losses: number;
  readonly moved: number;
}

/** One row of the grid. */
export interface FanoutChildRow {
  readonly arm: ChildGateArm;
  readonly label: string;
  readonly reading: FanoutChildReading;
}

/** Score descending, then service id ascending. */
function compareScored(
  a: { readonly service: string; readonly score: number },
  b: { readonly service: string; readonly score: number },
): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/** Whether an edge is admitted by the term's own rule. */
function admits(edge: FanoutLatencyTuple, nodes: ReadonlySet<string>): boolean {
  const [caller, callee, preMeanMs, postMeanMs] = edge;
  if (!nodes.has(caller) || !nodes.has(callee)) return false;
  if (caller === callee) return false;
  if (!Number.isFinite(preMeanMs) || !Number.isFinite(postMeanMs)) return false;
  return preMeanMs > 0;
}

/** Median of a non-empty numeric list; the caller sorts a copy. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The inbound and outbound admitted edges of a case. */
interface EdgeIndex {
  readonly inbound: ReadonlyMap<string, readonly FanoutLatencyTuple[]>;
  readonly outbound: ReadonlyMap<string, readonly FanoutLatencyTuple[]>;
}

/** Build the admitted-edge index for the case's rankable nodes. */
function indexEdges(raw: RawFanoutCase, nodes: ReadonlySet<string>): EdgeIndex {
  const inbound = new Map<string, FanoutLatencyTuple[]>();
  const outbound = new Map<string, FanoutLatencyTuple[]>();
  for (const edge of raw.traceEdgeLatency) {
    if (!admits(edge, nodes)) continue;
    const callee = edge[1];
    const caller = edge[0];
    const ins = inbound.get(callee);
    if (ins === undefined) inbound.set(callee, [edge]);
    else ins.push(edge);
    const outs = outbound.get(caller);
    if (outs === undefined) outbound.set(caller, [edge]);
    else outs.push(edge);
  }
  return { inbound, outbound };
}

/** One node's own `Δ_in`, `Δ_out`, excess and max outbound increment; `undefined` with no inbound edge. */
interface NodeExcess {
  readonly deltaIn: number;
  readonly deltaOut: number;
  readonly excess: number;
  readonly maxOut: number;
}

/** The excess statistic of one node, given its (non-empty) admitted inbound edges. */
function excessOf(ins: readonly FanoutLatencyTuple[], node: string, index: EdgeIndex): NodeExcess {
  let deltaIn = 0;
  for (const edge of ins) {
    const delta = edge[3] - edge[2];
    if (delta > deltaIn) deltaIn = delta;
  }
  const outs = index.outbound.get(node) ?? [];
  let deltaOut = 0;
  let maxOut = 0;
  if (outs.length > 0) {
    const deltas: number[] = [];
    for (const edge of outs) {
      const delta = Math.max(0, edge[3] - edge[2]);
      deltas.push(delta);
      if (delta > maxOut) maxOut = delta;
    }
    deltaOut = median(deltas);
  }
  return { deltaIn, deltaOut, excess: deltaIn - deltaOut, maxOut };
}

/**
 * Recompute the `fanout` term's credited entries and their child-side statistics from a raw case.
 *
 * Mirrors `computeFanoutExcessScores`: an entry is a callee with at least one inbound edge from a
 * call-graph source (a rankable node with no in-graph inbound call edge), whose largest outbound
 * increment does not exceed eight times its inbound increment, with positive excess. Shares are
 * normalised by the case maximum.
 *
 * @param raw - The raw case fields the census reads.
 * @returns The credited entries, in first-seen inbound-edge order.
 */
export function computeFanoutChildCensus(raw: RawFanoutCase): FanoutEntryStat[] {
  const nodes = new Set(Object.keys(raw.metrics));
  const index = indexEdges(raw, nodes);
  if (index.inbound.size === 0) return [];

  const hasCallInbound = new Set<string>();
  for (const [caller, callee] of raw.traceEdges) {
    if (caller === callee) continue;
    if (!nodes.has(caller) || !nodes.has(callee)) continue;
    hasCallInbound.add(callee);
  }
  const sources = new Set<string>();
  for (const id of nodes) if (!hasCallInbound.has(id)) sources.add(id);

  interface RawEntry {
    readonly id: string;
    readonly deltaIn: number;
    readonly deltaOut: number;
    readonly excess: number;
    readonly maxOut: number;
    readonly children: readonly ChildExcess[];
    readonly childMaxExcess: number;
  }
  const rawEntries: RawEntry[] = [];
  let max = 0;
  for (const [callee, ins] of index.inbound) {
    if (!ins.some((edge) => sources.has(edge[0]))) continue;
    const node = excessOf(ins, callee, index);
    if (node.maxOut > 8 * node.deltaIn) continue;
    if (node.excess <= 0) continue;
    const children: ChildExcess[] = [];
    for (const edge of index.outbound.get(callee) ?? []) {
      children.push({
        id: edge[1],
        edgeDelta: edge[3] - edge[2],
        excess: excessOf(index.inbound.get(edge[1])!, edge[1], index).excess,
      });
    }
    let childMaxExcess = 0;
    if (children.length > 0) {
      childMaxExcess = children[0]!.excess;
      for (const child of children)
        if (child.excess > childMaxExcess) childMaxExcess = child.excess;
    }
    rawEntries.push({
      id: callee,
      deltaIn: node.deltaIn,
      deltaOut: node.deltaOut,
      excess: node.excess,
      maxOut: node.maxOut,
      children,
      childMaxExcess,
    });
    if (node.excess > max) max = node.excess;
  }
  if (rawEntries.length === 0) return [];
  return rawEntries.map((entry) => ({
    id: entry.id,
    share: entry.excess / max,
    deltaIn: entry.deltaIn,
    deltaOut: entry.deltaOut,
    excess: entry.excess,
    maxOut: entry.maxOut,
    ratio: entry.maxOut / entry.deltaIn,
    nPos2: entry.children.filter((child) => child.edgeDelta >= 0.1 * entry.excess).length,
    childMaxExcess: entry.childMaxExcess,
    children: entry.children,
  }));
}

/**
 * The order an arm produces for one case.
 *
 * @param one - The screen case.
 * @param arm - The gate arm.
 * @returns Services best first; the published order when no entry's gate fires.
 */
export function fanoutGateOrder(one: FanoutScreenCase, arm: ChildGateArm): readonly string[] {
  const fired = new Set<string>();
  for (const entry of one.entries) {
    if (childGateFires(entry, arm)) fired.add(entry.id);
  }
  if (fired.size === 0) return one.candidates.map((candidate) => candidate.service);
  const rescored = one.candidates.map((candidate) => ({
    service: candidate.service,
    score: fired.has(candidate.service)
      ? candidate.score - Math.max(0, candidate.fanoutCredit)
      : candidate.score,
  }));
  rescored.sort(compareScored);
  return rescored.map((entry) => entry.service);
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * Run one arm (or the published order when `arm` is `undefined`) over the cases.
 *
 * @param cases - The cases to score.
 * @param arm - The arm, or `undefined` for the published order.
 * @returns The counts; gains and losses are against the published order of the same cases.
 */
export function screenFanoutChild(
  cases: readonly FanoutScreenCase[],
  arm: ChildGateArm | undefined,
): FanoutChildReading {
  let scored = 0;
  let reach = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  let gains = 0;
  let losses = 0;
  let moved = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const published = one.candidates.map((candidate) => candidate.service);
    const armed = arm === undefined ? published : fanoutGateOrder(one, arm);
    if (arm !== undefined && firedOn(one, arm)) reach++;
    const baseHit = hitWithin(published, one.accepted, 1);
    const armedHit = hitWithin(armed, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed, one.accepted, 3)) top3++;
    if (hitWithin(armed, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (armed[0] !== published[0]) moved++;
  }
  return { cases: cases.length, scored, reach, top1, top3, top5, gains, losses, moved };
}

/** Whether any entry of the case satisfies the arm's gate. */
function firedOn(one: FanoutScreenCase, arm: ChildGateArm): boolean {
  return one.entries.some((entry) => childGateFires(entry, arm));
}

/**
 * The weight-0 re-sort reading: candidates sorted by recorded score, service id ascending.
 *
 * @param cases - The cases to read.
 * @returns The counts; gains and losses are against the published order.
 */
export function screenFanoutResort(cases: readonly FanoutScreenCase[]): FanoutChildReading {
  let scored = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  let gains = 0;
  let losses = 0;
  let moved = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const published = one.candidates.map((candidate) => candidate.service);
    const resorted = [...one.candidates].sort(compareScored).map((candidate) => candidate.service);
    const baseHit = hitWithin(published, one.accepted, 1);
    const resortHit = hitWithin(resorted, one.accepted, 1);
    if (resortHit) top1++;
    if (hitWithin(resorted, one.accepted, 3)) top3++;
    if (hitWithin(resorted, one.accepted, 5)) top5++;
    if (resortHit && !baseHit) gains++;
    if (!resortHit && baseHit) losses++;
    if (resorted[0] !== published[0]) moved++;
  }
  return { cases: cases.length, scored, reach: 0, top1, top3, top5, gains, losses, moved };
}

/** One row per arm, baseline first. */
export function screenFanoutGrid(cases: readonly FanoutScreenCase[]): {
  readonly baseline: FanoutChildReading;
  readonly rows: readonly FanoutChildRow[];
} {
  const baseline = screenFanoutChild(cases, undefined);
  const rows: FanoutChildRow[] = childGateArms().map((arm) => ({
    arm,
    label: childGateLabel(arm),
    reading: screenFanoutChild(cases, arm),
  }));
  return { baseline, rows };
}
