/**
 * The `lat` credit gate screen on FSE'26 (a previous revision).
 *
 * ## Question
 *
 * The per-edge latency term (`lat`) credits a callee by the largest admitted inbound edge rise its
 * callers observed. The 556 census (register the earlier record) verified that arithmetic on all 1 422 cases and
 * showed the five `lat`-carrier misses credit a non-truth champion. This module tests whether
 * zeroing the `lat` credit of candidates that fail a per-candidate gate — a property of the case's
 * terms ledger and raw `traceEdgeLatency`, never of the label — wins more than it loses on the
 * published order.
 *
 * ## Arms
 *
 * Four pre-registered families (12 arms, see `docs-repository:the pre-registration record):
 *
 * - `ownShare`: the `lat` credit is zeroed when the candidate's `selfAnomalyLog1p` share over the
 *   case maximum is below `tau`.
 * - `residual`: zeroed when the candidate's strongest admitted inbound shrunk rise does not exceed
 *   `ratio × max(strongest outbound shrunk rise, 1)` — the rise is forwarded, not sourced.
 * - `magnitude`: zeroed when the admitting inbound edge's post mean is below `postMs` milliseconds.
 * - `callerRise`: zeroed when the credit-carrying caller's own strongest admitted inbound shrunk rise
 *   is at least `ratio ×` the candidate's — a slower caller explains the edge rise.
 *
 * A gate that fires re-sorts its case by score descending and service id ascending; a case where no
 * gate fires keeps the published order. The module adopts nothing and changes no engine option.
 *
 * @module benchmarks/lat-credit-screen
 */

import { admitsLatEdge, latEdgeProfiles, type RawLatCase } from './lat-carrier-census.js';

/** One gate arm of the 557 screen. */
export type LatGateArm =
  | { readonly family: 'ownShare'; readonly tau: number }
  | { readonly family: 'residual'; readonly ratio: number }
  | { readonly family: 'magnitude'; readonly postMs: number }
  | { readonly family: 'callerRise'; readonly ratio: number };

/** Family A thresholds: own `selfAnomalyLog1p` share below `tau` fires. */
export const OWN_SHARE_TAUS = [0.5, 0.8, 0.9, 1.0] as const;
/** Family B ratios: inbound shrunk rise at most `ratio × max(outbound shrunk rise, 1)` fires. */
export const RESIDUAL_RATIOS = [1, 1.5, 2] as const;
/** Family C thresholds in milliseconds: admitting edge post mean below `postMs` fires. */
export const MAGNITUDE_POST_MS = [100, 300, 1000] as const;
/** Family D ratios: caller inbound shrunk rise at least `ratio ×` the candidate's fires. */
export const CALLER_RISE_RATIOS = [1, 1.5] as const;

/** The baseline shrink the FSE'26 replay applies to edge latency (milliseconds). */
export const FSE26_BASELINE_SHRINK_MS = 3;

/** Every pre-registered arm, in family order. */
export function latGateArms(): LatGateArm[] {
  const arms: LatGateArm[] = [];
  for (const tau of OWN_SHARE_TAUS) arms.push({ family: 'ownShare', tau });
  for (const ratio of RESIDUAL_RATIOS) arms.push({ family: 'residual', ratio });
  for (const postMs of MAGNITUDE_POST_MS) arms.push({ family: 'magnitude', postMs });
  for (const ratio of CALLER_RISE_RATIOS) arms.push({ family: 'callerRise', ratio });
  return arms;
}

/** The stable label of an arm, as the screen prints it. */
export function latGateLabel(arm: LatGateArm): string {
  if (arm.family === 'ownShare') return `ownShare:${arm.tau}`;
  if (arm.family === 'residual') return `residual:${arm.ratio}`;
  if (arm.family === 'magnitude') return `magnitude:${arm.postMs}`;
  return `callerRise:${arm.ratio}`;
}

/** The replayed edge statistics one credited candidate's gates read. */
export interface LatGateEntry {
  /** The credited callee. */
  readonly id: string;
  /** Strongest admitted inbound edge's `(post + shrink) / (pre + shrink)`. */
  readonly shrunkIn: number;
  /** Largest admitted outbound edge shrunk rise of the callee; 0 when it has none. */
  readonly shrunkOut: number;
  /** Post mean (ms) of the admitting inbound edge. */
  readonly postMs: number;
  /** Strongest admitted inbound shrunk rise of the credit-carrying caller; 0 when it has none. */
  readonly callerShrunkIn: number;
}

/**
 * Replay the gate statistics of every admitted callee from a case's raw `traceEdgeLatency`.
 *
 * Admission is the term's own rule ({@link admitsLatEdge}); the inbound profile is the same one the
 * census reads (`latEdgeProfiles`), so the credit-carrying edge and its shrunk rise agree with the
 * recorded `lat` credit.
 *
 * @param raw - The raw case fields (`metrics`, `traceEdgeLatency`).
 * @param baselineShrinkMs - The baseline shrink the replay applies (FSE'26: 3 ms).
 * @returns One entry per credited callee, in first-seen inbound edge order.
 */
export function computeLatGateEntries(
  raw: RawLatCase,
  baselineShrinkMs: number = FSE26_BASELINE_SHRINK_MS,
): LatGateEntry[] {
  const nodeIds = new Set(Object.keys(raw.metrics));
  const profiles = latEdgeProfiles(raw, baselineShrinkMs);

  const strongestIn = new Map<string, number>();
  const strongestOut = new Map<string, number>();
  for (const edge of raw.traceEdgeLatency ?? []) {
    if (!admitsLatEdge(edge, nodeIds)) continue;
    const [caller, callee, preMeanMs, postMeanMs] = edge;
    const shrunkRise = (postMeanMs + baselineShrinkMs) / (preMeanMs + baselineShrinkMs);
    const inPrevious = strongestIn.get(callee);
    if (inPrevious === undefined || shrunkRise > inPrevious) strongestIn.set(callee, shrunkRise);
    const outPrevious = strongestOut.get(caller);
    if (outPrevious === undefined || shrunkRise > outPrevious) strongestOut.set(caller, shrunkRise);
  }

  const entries: LatGateEntry[] = [];
  for (const [callee, profile] of profiles) {
    entries.push({
      id: callee,
      shrunkIn: profile.shrunkRise,
      shrunkOut: strongestOut.get(callee) ?? 0,
      postMs: profile.postMeanMs,
      callerShrunkIn: strongestIn.get(profile.caller) ?? 0,
    });
  }
  return entries;
}

/** One ranked candidate of a case handed to the screen. */
export interface LatScreenCandidate {
  /** The service id. */
  readonly service: string;
  /** The recorded total score. */
  readonly score: number;
  /** The recorded `lat` contribution (0 when absent). */
  readonly latCredit: number;
  /** `selfAnomalyLog1p` over the case maximum (0 when the case maximum is not positive). */
  readonly selfShare: number;
}

/** One case handed to the screen. */
export interface LatScreenCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  /** Candidates in the published order; the published head is `candidates[0]`. */
  readonly candidates: readonly LatScreenCandidate[];
  /** Replayed gate statistics, one per credited callee. */
  readonly entries: readonly LatGateEntry[];
}

/** One arm's reading over the cases handed to it. */
export interface LatScreenReading {
  readonly cases: number;
  readonly scored: number;
  /** Cases where at least one candidate's gate fired. */
  readonly reach: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
  readonly gains: number;
  readonly losses: number;
  readonly moved: number;
}

/** One row of the grid. */
export interface LatScreenRow {
  readonly arm: LatGateArm;
  readonly label: string;
  readonly reading: LatScreenReading;
}

/** Score descending, then service id ascending in code-unit order. */
function compareScored(
  a: { readonly service: string; readonly score: number },
  b: { readonly service: string; readonly score: number },
): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/** Whether an arm's gate fires on one candidate of a case. */
function latGateFires(
  candidate: LatScreenCandidate,
  entries: ReadonlyMap<string, LatGateEntry>,
  arm: LatGateArm,
): boolean {
  if (candidate.latCredit <= 0) return false;
  if (arm.family === 'ownShare') return candidate.selfShare < arm.tau;
  const entry = entries.get(candidate.service);
  if (entry === undefined) return false;
  if (arm.family === 'residual') {
    return entry.shrunkIn <= arm.ratio * Math.max(entry.shrunkOut, 1);
  }
  if (arm.family === 'magnitude') return entry.postMs < arm.postMs;
  return entry.callerShrunkIn >= arm.ratio * entry.shrunkIn;
}

/** Whether any candidate of the case satisfies the arm's gate. */
function firedOn(one: LatScreenCase, arm: LatGateArm): boolean {
  const entries = new Map(one.entries.map((entry) => [entry.id, entry]));
  return one.candidates.some((candidate) => latGateFires(candidate, entries, arm));
}

/**
 * The order an arm produces for one case.
 *
 * @param one - The screen case.
 * @param arm - The gate arm.
 * @returns Services best first; the published order when no candidate's gate fires.
 */
export function latGateOrder(one: LatScreenCase, arm: LatGateArm): readonly string[] {
  const entries = new Map(one.entries.map((entry) => [entry.id, entry]));
  let fired = false;
  const rescored = one.candidates.map((candidate) => {
    if (!latGateFires(candidate, entries, arm)) {
      return { service: candidate.service, score: candidate.score };
    }
    fired = true;
    return { service: candidate.service, score: candidate.score - candidate.latCredit };
  });
  if (!fired) return one.candidates.map((candidate) => candidate.service);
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
export function screenLatCredit(
  cases: readonly LatScreenCase[],
  arm: LatGateArm | undefined,
): LatScreenReading {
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
    const armed = arm === undefined ? published : latGateOrder(one, arm);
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

/**
 * The weight-0 re-sort reading: candidates sorted by recorded score, service id ascending.
 *
 * @param cases - The cases to read.
 * @returns The counts; gains and losses are against the published order.
 */
export function screenLatResort(cases: readonly LatScreenCase[]): LatScreenReading {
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
export function screenLatCreditGrid(cases: readonly LatScreenCase[]): {
  readonly baseline: LatScreenReading;
  readonly rows: readonly LatScreenRow[];
} {
  const baseline = screenLatCredit(cases, undefined);
  const rows: LatScreenRow[] = latGateArms().map((arm) => ({
    arm,
    label: latGateLabel(arm),
    reading: screenLatCredit(cases, arm),
  }));
  return { baseline, rows };
}
