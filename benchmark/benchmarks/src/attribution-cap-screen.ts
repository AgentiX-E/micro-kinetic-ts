/**
 * The absolute-cap attribution screen: is an attribution credit unbounded relative to its candidate's own
 * evidence?
 *
 * ## The question
 *
 * The 548 screen removed the positive attribution credit (`fanout`, positive `logTransfer`) from candidates
 * whose own `selfAnomalyLog1p` share was small, and lost more heads than it fixed: the credit is load-bearing
 * when its candidate is not the anomaly leader. This module asks the softer question: keep the credit, but
 * trim only the part that exceeds `k` times the candidate's own contribution.
 *
 * ## What the screen reads
 *
 * A case list carrying each candidate's recorded score, its positive attribution contributions and its
 * `selfAnomalyLog1p` contribution. An arm is a scope and a multiplier `k`: the armed score is
 * `score - max(0, A - k * max(0, selfAnomaly))`, where `A` is the positive attribution credit in scope. At
 * `k = 0` the credit is removed entirely (the no-attribution counterfactual), so the grid brackets both ends.
 *
 * ## What this screen is NOT
 *
 * It is not a containment walk. It re-sorts the recorded scores, so its baseline is the weight-0 re-sort of
 * that dump, not the published order; the published order passes through the label prior's head pin, which a
 * score re-sort does not reproduce. A positive screen is a reason to dispatch an engine readback, never an
 * enrolment.
 *
 * @module benchmarks/attribution-cap-screen
 */

/** The attribution credit a cap arm can trim. */
export type CapScope = 'fanout' | 'both';

/** The scopes every grid reads. */
export const CAP_SCOPES: readonly CapScope[] = ['fanout', 'both'];

/** The multipliers every grid reads; zero removes the credit entirely. */
export const CAP_MULTIPLIERS: readonly number[] = [0, 1, 2, 3, 4];

/** One candidate and the recorded contributions the screen reads. */
export interface CapCandidate {
  readonly service: string;
  /** The recorded score (fusion score) the screen adjusts. */
  readonly score: number;
  /** The candidate's `selfAnomalyLog1p` contribution (`w·slope`). */
  readonly selfAnomaly: number;
  /** The candidate's `fanout` contribution (`w·slope`), signed as recorded. */
  readonly fanout: number;
  /** The candidate's `logTransfer` contribution (`w·slope`), signed as recorded. */
  readonly logTransfer: number;
}

/** One case's accepted answers and its scored candidates. */
export interface CapCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly CapCandidate[];
}

/** One arm: a scope and a cap multiplier. */
export interface CapArm {
  readonly scope: CapScope;
  readonly multiplier: number;
}

/** One arm's reading over the cases it was handed. */
export interface CapArmReading {
  /** Cases handed to the screen. */
  readonly cases: number;
  /** Cases with at least one candidate. */
  readonly scored: number;
  /** Cases where at least one candidate's credit is actually trimmed. */
  readonly reach: number;
  /** Cases whose first candidate is accepted after the arm. */
  readonly top1: number;
  /** Cases whose first three candidates include an accepted one. */
  readonly top3: number;
  /** Cases whose first five candidates include an accepted one. */
  readonly top5: number;
  /** Cases the arm fixed (`top1` gained over the weight-0 ranking). */
  readonly gains: number;
  /** Cases the arm broke (`top1` lost against the weight-0 ranking). */
  readonly losses: number;
  /** Cases whose head candidate changed, in either direction. */
  readonly moved: number;
}

/** One row of the grid: the arm and its reading. */
export interface CapRow {
  readonly arm: CapArm;
  /** Stable label for tables and logs. */
  readonly label: string;
  readonly reading: CapArmReading;
}

/** The positive attribution credit in a scope. */
export function capAttribution(candidate: CapCandidate, scope: CapScope): number {
  const fanout = Math.max(0, candidate.fanout);
  if (scope === 'fanout') return fanout;
  return fanout + Math.max(0, candidate.logTransfer);
}

/**
 * The amount of credit an arm trims from a candidate.
 *
 * @param candidate - The candidate.
 * @param arm - The arm.
 * @returns `max(0, A - k * max(0, selfAnomaly))`, never negative; zero when the credit is within the cap.
 */
export function trimmedCredit(candidate: CapCandidate, arm: CapArm): number {
  const credit = capAttribution(candidate, arm.scope);
  const own = Math.max(0, candidate.selfAnomaly);
  return Math.max(0, credit - arm.multiplier * own);
}

/** One scored candidate while the screen sorts. */
interface RankedCandidate {
  readonly service: string;
  readonly score: number;
}

/** Score descending, then service id ascending; equal ids compare equal. */
function compareRankedCandidates(a: RankedCandidate, b: RankedCandidate): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/**
 * Re-rank a case's candidates with a cap arm applied.
 *
 * @param candidates - The case's recorded candidates.
 * @param arm - The arm, or `undefined` for the weight-0 re-sort.
 * @returns The candidate services in the order the armed ranking produces.
 */
export function rankWithCap(
  candidates: readonly CapCandidate[],
  arm: CapArm | undefined,
): readonly string[] {
  const ranked: RankedCandidate[] = candidates.map((candidate) =>
    arm === undefined
      ? { service: candidate.service, score: candidate.score }
      : { service: candidate.service, score: candidate.score - trimmedCredit(candidate, arm) },
  );
  ranked.sort(compareRankedCandidates);
  return ranked.map((entry) => entry.service);
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * Run one arm over a case list.
 *
 * @param cases - The cases to score.
 * @param arm - The arm, or `undefined` for the baseline re-sort.
 * @returns The arm's counts; gains and losses are against the baseline re-sort of the same cases.
 */
export function screenCap(cases: readonly CapCase[], arm: CapArm | undefined): CapArmReading {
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
    if (
      arm !== undefined &&
      one.candidates.some((candidate) => trimmedCredit(candidate, arm) > 0)
    ) {
      reach++;
    }
    const base = rankWithCap(one.candidates, undefined);
    const armed = arm === undefined ? base : rankWithCap(one.candidates, arm);
    const baseHit = hitWithin(base, one.accepted, 1);
    const armedHit = hitWithin(armed, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed, one.accepted, 3)) top3++;
    if (hitWithin(armed, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (base[0] !== armed[0]) moved++;
  }
  return { cases: cases.length, scored, reach, top1, top3, top5, gains, losses, moved };
}

/** A stable label for an arm. */
export function capArmLabel(arm: CapArm): string {
  return `${arm.scope}:cap:${arm.multiplier}`;
}

/** Every arm the grid reads: both scopes across the multipliers. */
export function capArms(
  scopes: readonly CapScope[] = CAP_SCOPES,
  multipliers: readonly number[] = CAP_MULTIPLIERS,
): readonly CapArm[] {
  const arms: CapArm[] = [];
  for (const scope of scopes) {
    for (const multiplier of multipliers) arms.push({ scope, multiplier });
  }
  return arms;
}

/**
 * Run the whole grid: every arm, plus the baseline re-sort the gains are read against.
 *
 * @param cases - The cases to score.
 * @param arms - The arms to sweep.
 * @returns The baseline reading and the rows in the arms' order.
 */
export function screenCapGrid(
  cases: readonly CapCase[],
  arms: readonly CapArm[] = capArms(),
): { readonly baseline: CapArmReading; readonly rows: readonly CapRow[] } {
  const baseline = screenCap(cases, undefined);
  const rows: CapRow[] = arms.map((arm) => ({
    arm,
    label: capArmLabel(arm),
    reading: screenCap(cases, arm),
  }));
  return { baseline, rows };
}
