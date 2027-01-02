/**
 * The `logTransfer` reallocation screen on FSE'26 (a previous revision).
 *
 * ## Question
 *
 * The log callee-transfer term moves a reporting caller's whole log share to the outbound callee with
 * the largest latency share. The 558 census (register the earlier record) verified the replay on all 1 422 cases and
 * showed that on the three `logTransfer`-carrier misses the winner is an ancestor of the truth that
 * receives TWO full shares (2.0 slope = 1.5 score) while the truth carries no log share. Deleting the
 * term does not flip them. This module tests whether one of four label-free reallocation rules on the
 * term's origins wins more Top@1 than it loses on the published order.
 *
 * ## Arms
 *
 * Eight pre-registered arms in four families (`docs-repository:the pre-registration record):
 *
 * - `multiplicity` (`capMax`, `split`): a receiver's inflow is capped at its single largest report
 *   (`capMax`) or replaced by its mean report (`split`).
 * - `descent` (`base`, `self`, `lat`): when a receiver holds no first-hand log share (a relay), its
 *   credit moves one hop down to its outbound callee that is the argmax of the base score, the
 *   `selfAnomalyLog1p` slope or the latency share.
 * - `measuredEdge` (`measured`, `risen`): an origin whose caller→callee pair has no admitted raw
 *   `traceEdgeLatency` row (or, in `risen`, no row with shrunk rise above 1) is cancelled — the caller
 *   keeps its log credit.
 * - `measuredArgmax`: an origin is re-targeted to the caller's outbound callee with the strongest
 *   admitted raw edge whose shrunk rise is above 1, when any exists.
 *
 * An arm that fires re-sorts its case by armed score descending and service id ascending (code-unit
 * order); an arm that fires on no origin of a case keeps the published order.
 *
 * @module benchmarks/log-transfer-reallocation-screen
 */

import { compareIds, FSE26_LOG_TRANSFER_WEIGHT } from './log-transfer-carrier-census.js';

/** The multiplicity family: how a receiver's inflow is bounded. */
export type MultiplicityMode = 'capMax' | 'split';
/** The descent family: which key picks the receiver's outbound heir. */
export type DescentKey = 'base' | 'self' | 'lat';
/** The measured-edge family: which raw edge witnesses an origin. */
export type MeasuredEdgeMode = 'measured' | 'risen';

/** One arm of the 559 screen. */
export type ReallocationArm =
  | { readonly family: 'multiplicity'; readonly mode: MultiplicityMode }
  | { readonly family: 'descent'; readonly by: DescentKey }
  | { readonly family: 'measuredEdge'; readonly mode: MeasuredEdgeMode }
  | { readonly family: 'measuredArgmax' };

/** Every pre-registered arm, in family order. */
export function reallocationArms(): ReallocationArm[] {
  return [
    { family: 'multiplicity', mode: 'capMax' },
    { family: 'multiplicity', mode: 'split' },
    { family: 'descent', by: 'base' },
    { family: 'descent', by: 'self' },
    { family: 'descent', by: 'lat' },
    { family: 'measuredEdge', mode: 'measured' },
    { family: 'measuredEdge', mode: 'risen' },
    { family: 'measuredArgmax' },
  ];
}

/** The stable label of an arm, as the screen prints it. */
export function reallocationArmLabel(arm: ReallocationArm): string {
  if (arm.family === 'multiplicity') return arm.mode;
  if (arm.family === 'descent') return `descent:${arm.by}`;
  if (arm.family === 'measuredEdge') return `measuredEdge:${arm.mode}`;
  return 'measuredArgmax';
}

/** One caller→callee transfer origin of a case. */
export interface ReallocationOrigin {
  readonly caller: string;
  readonly callee: string;
  /** The caller's log share moved by the origin (positive). */
  readonly amount: number;
}

/** One ranked candidate handed to the screen. */
export interface ReallocationCandidate {
  /** The service id. */
  readonly service: string;
  /** The recorded total score (the published ordering key). */
  readonly score: number;
  /** The recorded score with the recorded `logTransfer` contribution removed. */
  readonly base: number;
  /** The recorded `log` slope (log share, `[0, 1]`). */
  readonly logShare: number;
  /** The recorded `selfAnomalyLog1p` slope. */
  readonly selfSlope: number;
  /** The recorded `lat` slope (latency share, `[0, 1]`). */
  readonly latShare: number;
}

/** One case handed to the screen. */
export interface ReallocationCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  /** Candidates in the published order; the published head is `candidates[0]`. */
  readonly candidates: readonly ReallocationCandidate[];
  /** The case's transfer origins; empty when the case carries no transfer. */
  readonly origins: readonly ReallocationOrigin[];
  /** Outbound callees of every service on the full call graph. */
  readonly outbound: ReadonlyMap<string, readonly string[]>;
  /** Strongest admitted raw edge shrunk rise per caller→callee pair, keyed by {@link measuredEdgeKey}. */
  readonly measured: ReadonlyMap<string, number>;
}

/** The key of a caller→callee pair in the measured-edge map. */
export function measuredEdgeKey(caller: string, callee: string): string {
  return `${caller}->${callee}`;
}

/** Score descending, then service id ascending in code-unit order. */
function compareScored(
  a: { readonly service: string; readonly score: number },
  b: { readonly service: string; readonly score: number },
): number {
  if (a.score !== b.score) return b.score - a.score;
  return compareIds(a.service, b.service);
}

/** The heaviest outbound callee of `source` among the case's candidates under one key. */
function bestOutbound(
  one: ReallocationCase,
  index: ReadonlyMap<string, ReallocationCandidate>,
  source: string,
  key: DescentKey,
): string | undefined {
  let best: string | undefined;
  let bestValue = -Infinity;
  for (const callee of one.outbound.get(source) ?? []) {
    if (callee === source) continue;
    const candidate = index.get(callee);
    if (candidate === undefined) continue;
    const value =
      key === 'base' ? candidate.base : key === 'self' ? candidate.selfSlope : candidate.latShare;
    if (
      best === undefined ||
      value > bestValue ||
      (value === bestValue && compareIds(callee, best) < 0)
    ) {
      best = callee;
      bestValue = value;
    }
  }
  return best;
}

/** The outbound callee of `source` with the strongest admitted raw edge risen above 1. */
function bestRisenOutbound(
  one: ReallocationCase,
  index: ReadonlyMap<string, ReallocationCandidate>,
  source: string,
): string | undefined {
  let best: string | undefined;
  let bestRise = 1;
  for (const callee of one.outbound.get(source) ?? []) {
    if (callee === source || !index.has(callee)) continue;
    const rise = one.measured.get(measuredEdgeKey(source, callee));
    if (rise === undefined || rise <= 1) continue;
    if (
      best === undefined ||
      rise > bestRise ||
      (rise === bestRise && compareIds(callee, best) < 0)
    ) {
      best = callee;
      bestRise = rise;
    }
  }
  return best;
}

/** Add `delta` to `slopes[service]`. */
function addSlope(slopes: Map<string, number>, service: string, delta: number): void {
  slopes.set(service, (slopes.get(service) ?? 0) + delta);
}

/** The multiplicity arm's slopes over the origin set, or `undefined` when it does not fire. */
function multiplicitySlopes(
  one: ReallocationCase,
  mode: MultiplicityMode,
): Map<string, number> | undefined {
  const inflows = new Map<string, number[]>();
  const outflows = new Map<string, number>();
  for (const origin of one.origins) {
    const list = inflows.get(origin.callee);
    if (list === undefined) inflows.set(origin.callee, [origin.amount]);
    else list.push(origin.amount);
    outflows.set(origin.caller, (outflows.get(origin.caller) ?? 0) + origin.amount);
  }
  let fired = false;
  for (const amounts of inflows.values()) if (amounts.length >= 2) fired = true;
  if (!fired) return undefined;
  const slopes = new Map<string, number>();
  for (const service of new Set([...inflows.keys(), ...outflows.keys()])) {
    let inflow = 0;
    const amounts = inflows.get(service);
    if (amounts !== undefined) {
      if (mode === 'capMax') inflow = Math.max(...amounts);
      else {
        let sum = 0;
        for (const amount of amounts) sum += amount;
        inflow = sum / amounts.length;
      }
    }
    slopes.set(service, inflow - (outflows.get(service) ?? 0));
  }
  return slopes;
}

/** The descent arm's slopes, or `undefined` when no relay origin has an outbound heir. */
function descentSlopes(
  one: ReallocationCase,
  index: ReadonlyMap<string, ReallocationCandidate>,
  by: DescentKey,
): Map<string, number> | undefined {
  const slopes = new Map<string, number>();
  let fired = false;
  for (const origin of one.origins) {
    const receiver = index.get(origin.callee);
    const target =
      receiver !== undefined && receiver.logShare === 0
        ? bestOutbound(one, index, origin.callee, by)
        : undefined;
    if (target !== undefined) fired = true;
    addSlope(slopes, origin.caller, -origin.amount);
    addSlope(slopes, target ?? origin.callee, origin.amount);
  }
  return fired ? slopes : undefined;
}

/** The measured-edge arm's slopes, or `undefined` when every origin has its witness. */
function measuredEdgeSlopes(
  one: ReallocationCase,
  mode: MeasuredEdgeMode,
): Map<string, number> | undefined {
  const slopes = new Map<string, number>();
  let fired = false;
  for (const origin of one.origins) {
    const rise = one.measured.get(measuredEdgeKey(origin.caller, origin.callee));
    const witnessed = rise !== undefined && (mode === 'measured' || rise > 1);
    if (!witnessed) {
      fired = true;
      continue;
    }
    addSlope(slopes, origin.caller, -origin.amount);
    addSlope(slopes, origin.callee, origin.amount);
  }
  return fired ? slopes : undefined;
}

/** The measured-argmax arm's slopes, or `undefined` when no origin is re-targeted. */
function measuredArgmaxSlopes(
  one: ReallocationCase,
  index: ReadonlyMap<string, ReallocationCandidate>,
): Map<string, number> | undefined {
  const slopes = new Map<string, number>();
  let fired = false;
  for (const origin of one.origins) {
    const best = bestRisenOutbound(one, index, origin.caller);
    const target = best ?? origin.callee;
    if (target !== origin.callee) fired = true;
    addSlope(slopes, origin.caller, -origin.amount);
    addSlope(slopes, target, origin.amount);
  }
  return fired ? slopes : undefined;
}

/**
 * The armed transfer slopes of a case, or `undefined` when the arm fires on no origin.
 *
 * The returned map holds the signed slope deltas `T′` in log-share units; multiplying by the term
 * weight gives the term's contribution. Services absent from the map keep their recorded transfer
 * slope of zero.
 */
export function reallocatedSlopes(
  one: ReallocationCase,
  arm: ReallocationArm,
): Map<string, number> | undefined {
  if (one.origins.length === 0) return undefined;
  if (arm.family === 'multiplicity') return multiplicitySlopes(one, arm.mode);
  if (arm.family === 'measuredEdge') return measuredEdgeSlopes(one, arm.mode);
  const index = new Map(one.candidates.map((candidate) => [candidate.service, candidate]));
  if (arm.family === 'descent') return descentSlopes(one, index, arm.by);
  return measuredArgmaxSlopes(one, index);
}

/** The order an arm produces for one case and whether the arm fired on it. */
function armedOrder(
  one: ReallocationCase,
  arm: ReallocationArm,
): { order: readonly string[]; fired: boolean } {
  const published = one.candidates.map((candidate) => candidate.service);
  const slopes = reallocatedSlopes(one, arm);
  if (slopes === undefined) return { order: published, fired: false };
  const scored = one.candidates.map((candidate) => ({
    service: candidate.service,
    score: candidate.base + FSE26_LOG_TRANSFER_WEIGHT * (slopes.get(candidate.service) ?? 0),
  }));
  scored.sort(compareScored);
  return { order: scored.map((entry) => entry.service), fired: true };
}

/**
 * The order an arm produces for one case.
 *
 * @param one - The screen case.
 * @param arm - The reallocation arm.
 * @returns Services best first; the published order when the arm fires on no origin of the case.
 */
export function reallocationOrder(one: ReallocationCase, arm: ReallocationArm): readonly string[] {
  return armedOrder(one, arm).order;
}

/** One arm's reading over the cases handed to it. */
export interface ReallocationReading {
  readonly cases: number;
  readonly scored: number;
  /** Cases where the arm fired. */
  readonly reach: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
  readonly gains: number;
  readonly losses: number;
  readonly moved: number;
}

/** One row of the grid. */
export interface ReallocationRow {
  readonly arm: ReallocationArm;
  readonly label: string;
  readonly reading: ReallocationReading;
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
export function screenReallocation(
  cases: readonly ReallocationCase[],
  arm: ReallocationArm | undefined,
): ReallocationReading {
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
    const armed = arm === undefined ? { order: published, fired: false } : armedOrder(one, arm);
    if (armed.fired) reach++;
    const baseHit = hitWithin(published, one.accepted, 1);
    const armedHit = hitWithin(armed.order, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed.order, one.accepted, 3)) top3++;
    if (hitWithin(armed.order, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (armed.order[0] !== published[0]) moved++;
  }
  return { cases: cases.length, scored, reach, top1, top3, top5, gains, losses, moved };
}

/**
 * The weight-0 re-sort reading: candidates sorted by the recorded total score, service id ascending.
 *
 * @param cases - The cases to read.
 * @returns The counts; gains and losses are against the published order.
 */
export function screenReallocationResort(cases: readonly ReallocationCase[]): ReallocationReading {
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
    const resorted = [...one.candidates]
      .map((candidate) => ({ service: candidate.service, score: candidate.score }))
      .sort(compareScored)
      .map((entry) => entry.service);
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
export function screenReallocationGrid(cases: readonly ReallocationCase[]): {
  readonly baseline: ReallocationReading;
  readonly rows: readonly ReallocationRow[];
} {
  const baseline = screenReallocation(cases, undefined);
  const rows: ReallocationRow[] = reallocationArms().map((arm) => ({
    arm,
    label: reallocationArmLabel(arm),
    reading: screenReallocation(cases, arm),
  }));
  return { baseline, rows };
}
