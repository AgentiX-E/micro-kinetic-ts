/**
 * The near-tie per-term statistic screen: can ONE term's own contribution, read on the recorded
 * candidates case by case, correct the twelve FSE'26 misses whose carrier term is `lat` (5),
 * `selfAnomalyLog1p` (3), `log` (2) or `dualFamily` (2)?
 *
 * ## Why a per-term statistic
 *
 * Global re-weighting of these four terms is closed at full resolution (the weight-resolution-floor benchmark note
 * The earlier record): a weight of order `1e-2` can only reach the near-tie census, not the twelve carriers. The
 * carrier of a miss is the term whose head-minus-truth contribution is largest; a per-term statistic is
 * the same term's contribution read on the candidates alone, with no label in the input:
 *
 * - **Family A — term tie-break** (`tiebreak`): inside the head's `ε`-neighbourhood of recorded scores,
 *   the candidate with the highest `c_t` becomes the head (ties keep the recorded order; the rest keep
 *   their recorded relative order).
 * - **Family B — term-margin gate** (`gate`): the head's lead on the term's own contribution over the
 *   best other candidate (`margin = c_t(head) − max_{j≠head} c_t(j)`) gates a debit. When `margin ≤ θ`,
 *   the head loses its positive `c_t` credit (`scope: 'zero'`) or only the part above the best other
 *   candidate (`scope: 'cap'`), and the case is re-sorted by score descending, service id ascending.
 *   A case whose gate does not fire keeps its published order.
 *
 * ## Two baselines, deliberately both reported
 *
 * The recorded array order is the PUBLISHED order (it passes through the label prior's head pin); a
 * score re-sort is not that order. The 549/550 near-tie probe showed the two can disagree in sign, so
 * every arm is decided against the published order and the weight-0 re-sort is disclosed beside it.
 *
 * @module benchmarks/term-near-tie-screen
 */

/** The four terms the twelve carrier misses are carried by. */
export const NEAR_TIE_TERMS = ['lat', 'selfAnomalyLog1p', 'log', 'dualFamily'] as const;

/** One carrier term. */
export type NearTieTerm = (typeof NEAR_TIE_TERMS)[number];

/** The ε grid of the term tie-break family. */
export const TIE_BREAK_EPSILONS = [0.03, 0.06, 0.09, 0.15] as const;

/** The θ grid of the term-margin gate family. */
export const GATE_THRESHOLDS = [0, 0.05, 0.1] as const;

/** Which credit a gate removes. */
export const GATE_SCOPES = ['zero', 'cap'] as const;

/** One gate scope. */
export type GateScope = (typeof GATE_SCOPES)[number];

/** One candidate and its per-term contribution record. */
export interface TermCandidate {
  readonly service: string;
  readonly score: number;
  /** The candidate's contribution `c_t` for each of the four carrier terms. */
  readonly credits: Readonly<Record<NearTieTerm, number>>;
}

/** One case: its accepted answers and its recorded (published) candidate list. */
export interface TermCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  /** In the recorded (published) order, best first. */
  readonly candidates: readonly TermCandidate[];
}

/** One arm of the screen. */
export type NearTieArm =
  | {
      readonly family: 'tiebreak';
      readonly term: NearTieTerm;
      readonly epsilon: number;
    }
  | {
      readonly family: 'gate';
      readonly term: NearTieTerm;
      readonly threshold: number;
      readonly scope: GateScope;
    };

/** One arm's reading over the cases it was handed. */
export interface NearTieReading {
  /** Cases handed to the screen. */
  readonly cases: number;
  /** Cases with at least one candidate. */
  readonly scored: number;
  /** Cases where the arm acted (named another head / applied a positive debit). */
  readonly reach: number;
  /** Cases whose first candidate is accepted. */
  readonly top1: number;
  /** Cases whose first three candidates include an accepted one. */
  readonly top3: number;
  /** Cases whose first five candidates include an accepted one. */
  readonly top5: number;
  /** Cases the arm fixed at Top@1 against the published order. */
  readonly gains: number;
  /** Cases the arm broke at Top@1 against the published order. */
  readonly losses: number;
  /** Cases whose head candidate differs from the published head. */
  readonly moved: number;
}

/** One row of the grid: the arm and its reading. */
export interface NearTieRow {
  readonly arm: NearTieArm;
  /** Stable label for tables and logs. */
  readonly label: string;
  readonly reading: NearTieReading;
}

/** Score descending, then service id ascending; equal ids compare equal. */
function compareScored(
  a: { readonly service: string; readonly score: number },
  b: { readonly service: string; readonly score: number },
): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/**
 * The index of the candidate a term tie-break names as head; `0` when the recorded head keeps it.
 *
 * @param candidates - The case's candidates in recorded order.
 * @param term - The carrier term.
 * @param epsilon - The neighbourhood half-width.
 * @returns The chosen candidate's index; ties keep the recorded (lower) index.
 */
function tieBreakIndex(
  candidates: readonly TermCandidate[],
  term: NearTieTerm,
  epsilon: number,
): number {
  if (candidates.length === 0) return 0;
  const head = candidates[0]!;
  const limit = head.score - epsilon;
  let best = 0;
  let bestCredit = head.credits[term];
  for (let index = 1; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    if (candidate.score < limit) continue;
    if (candidate.credits[term] > bestCredit) {
      best = index;
      bestCredit = candidate.credits[term];
    }
  }
  return best;
}

/**
 * The order a term tie-break arm produces.
 *
 * @param candidates - The case's candidates in recorded order.
 * @param term - The carrier term.
 * @param epsilon - The neighbourhood half-width.
 * @returns The candidate services, best first.
 */
export function tieBreakOrder(
  candidates: readonly TermCandidate[],
  term: NearTieTerm,
  epsilon: number,
): readonly string[] {
  const order = candidates.map((candidate) => candidate.service);
  const best = tieBreakIndex(candidates, term, epsilon);
  if (best === 0) return order;
  const chosen = order[best]!;
  return [chosen, ...order.filter((_, index) => index !== best)];
}

/**
 * The debit a term-margin gate arm applies to the head; `0` when the gate does not fire.
 *
 * @param candidates - The case's candidates in recorded order.
 * @param term - The carrier term.
 * @param threshold - The θ grid value.
 * @param scope - Which credit is removed.
 * @returns The positive score reduction, or `0`.
 */
function gateReduction(
  candidates: readonly TermCandidate[],
  term: NearTieTerm,
  threshold: number,
  scope: GateScope,
): number {
  if (candidates.length < 2) return 0;
  const head = candidates[0]!;
  let maxOther = candidates[1]!.credits[term];
  for (let index = 2; index < candidates.length; index++) {
    const value = candidates[index]!.credits[term];
    if (value > maxOther) maxOther = value;
  }
  const headCredit = head.credits[term];
  const margin = headCredit - maxOther;
  if (margin > threshold) return 0;
  return scope === 'zero' ? Math.max(0, headCredit) : Math.max(0, margin);
}

/**
 * The order a term-margin gate arm produces.
 *
 * @param candidates - The case's candidates in recorded order.
 * @param term - The carrier term.
 * @param threshold - The θ grid value.
 * @param scope - Which credit is removed.
 * @returns The candidate services, best first; the published order when the gate does not fire.
 */
export function gateOrder(
  candidates: readonly TermCandidate[],
  term: NearTieTerm,
  threshold: number,
  scope: GateScope,
): readonly string[] {
  const reduction = gateReduction(candidates, term, threshold, scope);
  if (reduction <= 0) return candidates.map((candidate) => candidate.service);
  const ranked = candidates.map((candidate, index) => ({
    service: candidate.service,
    score: index === 0 ? candidate.score - reduction : candidate.score,
  }));
  ranked.sort(compareScored);
  return ranked.map((entry) => entry.service);
}

/**
 * Whether an arm acts on a case (the tie-break names another head, or the gate applies a debit).
 *
 * @param one - The case.
 * @param arm - The arm.
 * @returns `true` when the arm acts; `false` for an empty case or a non-firing gate.
 */
export function armActs(one: TermCase, arm: NearTieArm): boolean {
  if (one.candidates.length === 0) return false;
  if (arm.family === 'tiebreak') {
    return tieBreakIndex(one.candidates, arm.term, arm.epsilon) > 0;
  }
  return gateReduction(one.candidates, arm.term, arm.threshold, arm.scope) > 0;
}

/**
 * The order an arm produces for a case.
 *
 * @param one - The case.
 * @param arm - The arm.
 * @returns The candidate services, best first.
 */
export function nearTieOrder(one: TermCase, arm: NearTieArm): readonly string[] {
  if (one.candidates.length === 0) return [];
  if (arm.family === 'tiebreak') {
    return tieBreakOrder(one.candidates, arm.term, arm.epsilon);
  }
  return gateOrder(one.candidates, arm.term, arm.threshold, arm.scope);
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * Run one arm (or the published order when `arm` is `undefined`) over a case list.
 *
 * @param cases - The cases to score.
 * @param arm - The arm, or `undefined` for the published order.
 * @returns The arm's counts; gains and losses are against the published order of the same cases.
 */
export function screenNearTie(
  cases: readonly TermCase[],
  arm: NearTieArm | undefined,
): NearTieReading {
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
    const armed = arm === undefined ? published : nearTieOrder(one, arm);
    if (arm !== undefined && armActs(one, arm)) reach++;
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
export function screenResort(cases: readonly TermCase[]): NearTieReading {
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

/** A stable label for an arm. */
export function nearTieArmLabel(arm: NearTieArm): string {
  return arm.family === 'tiebreak'
    ? `tiebreak:${arm.term}:${arm.epsilon}`
    : `gate:${arm.term}:${arm.threshold}:${arm.scope}`;
}

/** Every arm of the screen: 16 tie-break arms then 24 gate arms, in a fixed order. */
export function nearTieArms(): readonly NearTieArm[] {
  const arms: NearTieArm[] = [];
  for (const term of NEAR_TIE_TERMS) {
    for (const epsilon of TIE_BREAK_EPSILONS) {
      arms.push({ family: 'tiebreak', term, epsilon });
    }
  }
  for (const term of NEAR_TIE_TERMS) {
    for (const threshold of GATE_THRESHOLDS) {
      for (const scope of GATE_SCOPES) {
        arms.push({ family: 'gate', term, threshold, scope });
      }
    }
  }
  return arms;
}

/**
 * Run the whole 40-arm grid: the published baseline and one row per arm.
 *
 * @param cases - The cases to score.
 * @param arms - The arms to sweep.
 * @returns The published baseline and rows in the arms' order.
 */
export function screenNearTieGrid(
  cases: readonly TermCase[],
  arms: readonly NearTieArm[] = nearTieArms(),
): { readonly baseline: NearTieReading; readonly rows: readonly NearTieRow[] } {
  const baseline = screenNearTie(cases, undefined);
  const rows: NearTieRow[] = arms.map((arm) => ({
    arm,
    label: nearTieArmLabel(arm),
    reading: screenNearTie(cases, arm),
  }));
  return { baseline, rows };
}
