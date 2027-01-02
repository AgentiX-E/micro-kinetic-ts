/**
 * The entry-attribution screen: does an attribution term require its candidate to carry its own evidence?
 *
 * ## The question
 *
 * `fanout` credits an entry service with the inbound latency increment its outbound edges do not account for;
 * `logTransfer` credits a callee named by the latency channel when a reporting caller's log error is explained
 * by it. Both move score on position in the call graph rather than on the candidate's own anomaly channels.
 * This module asks, offline and at zero cost, whether scaling or gating those credits by the candidate's own
 * `selfAnomalyLog1p` share removes the residual FSE'26 misses the 547 census attributed to them.
 *
 * ## What the screen reads
 *
 * A case list carrying each candidate's recorded score and its positive attribution contributions (`fanout`
 * and `logTransfer`) plus its `selfAnomalyLog1p` contribution. For each candidate the own-evidence share is
 * `ρ_i = s_i / max_j s_j` clamped to `[0, 1]` (zero when the case maximum is zero). An arm removes
 * `(1 − f(ρ_i)) · A_i` from the recorded score, where `A_i` is the positive attribution contribution in the
 * arm's scope and `f` is either a threshold gate or the share itself.
 *
 * ## What this screen is NOT
 *
 * It is not a containment walk. It re-sorts the recorded scores, so its baseline is the weight-0 re-sort of
 * that dump, not the published order; the published order passes through the label prior's head pin, which a
 * score re-sort does not reproduce. A positive screen is a reason to dispatch an engine readback, never an
 * enrolment.
 *
 * @module benchmarks/entry-attribution-screen
 */

/** The attribution terms an arm can scale or gate. */
export type AttributionScope = 'fanout' | 'both';

/** The scopes every grid reads. */
export const ATTRIBUTION_SCOPES: readonly AttributionScope[] = ['fanout', 'both'];

/** The gate thresholds every grid reads (the first is the leader gate). */
export const GATE_THRESHOLDS: readonly number[] = [1.0, 0.9, 0.8, 0.5];

/** One candidate and the recorded contributions the screen reads. */
export interface AttributionCandidate {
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
export interface AttributionCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly AttributionCandidate[];
}

/** One arm: a scope and either a gate threshold or the proportional share. */
export type AttributionArm =
  | { readonly scope: AttributionScope; readonly kind: 'gate'; readonly threshold: number }
  | { readonly scope: AttributionScope; readonly kind: 'share' };

/** One arm's reading over the cases it was handed. */
export interface AttributionArmReading {
  /** Cases handed to the screen. */
  readonly cases: number;
  /** Cases with at least one candidate. */
  readonly scored: number;
  /** Cases where at least one candidate carried a positive attribution contribution in this scope. */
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
export interface AttributionRow {
  readonly arm: AttributionArm;
  /** Stable label for tables and logs. */
  readonly label: string;
  readonly reading: AttributionArmReading;
}

/** The positive attribution contribution in a scope. */
export function attributionAmount(
  candidate: AttributionCandidate,
  scope: AttributionScope,
): number {
  const fanout = Math.max(0, candidate.fanout);
  if (scope === 'fanout') return fanout;
  return fanout + Math.max(0, candidate.logTransfer);
}

/**
 * The own-evidence share: the candidate's self-anomaly contribution over the case maximum.
 *
 * @param self - The candidate's contribution.
 * @param maximum - The case maximum contribution.
 * @returns A number in `[0, 1]`, zero when the maximum is not positive.
 */
export function evidenceShare(self: number, maximum: number): number {
  if (!(maximum > 0) || !(self > 0)) return 0;
  return Math.min(1, self / maximum);
}

/**
 * The fraction of the attribution credit the arm keeps for an own-evidence share.
 *
 * @param ratio - The own-evidence share.
 * @param arm - The arm.
 * @returns 0 or 1 for a gate, the share itself for a share arm.
 */
export function attributionFactor(ratio: number, arm: AttributionArm): number {
  if (arm.kind === 'share') return ratio;
  return ratio > 0 && ratio >= arm.threshold ? 1 : 0;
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
 * Re-rank a case's candidates with an attribution arm applied.
 *
 * @param candidates - The case's recorded candidates.
 * @param arm - The arm, or `undefined` for the weight-0 re-sort.
 * @returns The candidate services in the order the armed ranking produces.
 */
export function rankWithAttribution(
  candidates: readonly AttributionCandidate[],
  arm: AttributionArm | undefined,
): readonly string[] {
  let maximum = 0;
  for (const candidate of candidates) {
    if (candidate.selfAnomaly > maximum) maximum = candidate.selfAnomaly;
  }
  const ranked: RankedCandidate[] = candidates.map((candidate) => {
    const amount = arm === undefined ? 0 : attributionAmount(candidate, arm.scope);
    if (arm === undefined || amount === 0)
      return { service: candidate.service, score: candidate.score };
    const factor = attributionFactor(evidenceShare(candidate.selfAnomaly, maximum), arm);
    return { service: candidate.service, score: candidate.score - (1 - factor) * amount };
  });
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
export function screenAttribution(
  cases: readonly AttributionCase[],
  arm: AttributionArm | undefined,
): AttributionArmReading {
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
      one.candidates.some((candidate) => attributionAmount(candidate, arm.scope) > 0)
    ) {
      reach++;
    }
    const base = rankWithAttribution(one.candidates, undefined);
    const armed = arm === undefined ? base : rankWithAttribution(one.candidates, arm);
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
export function armLabel(arm: AttributionArm): string {
  return arm.kind === 'share'
    ? `${arm.scope}:share`
    : `${arm.scope}:gate:${arm.threshold.toFixed(1)}`;
}

/** Every arm the grid reads: both scopes, four gate thresholds and the share arm. */
export function attributionArms(
  scopes: readonly AttributionScope[] = ATTRIBUTION_SCOPES,
  thresholds: readonly number[] = GATE_THRESHOLDS,
): readonly AttributionArm[] {
  const arms: AttributionArm[] = [];
  for (const scope of scopes) {
    for (const threshold of thresholds) arms.push({ scope, kind: 'gate', threshold });
    arms.push({ scope, kind: 'share' });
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
export function screenAttributionGrid(
  cases: readonly AttributionCase[],
  arms: readonly AttributionArm[] = attributionArms(),
): { readonly baseline: AttributionArmReading; readonly rows: readonly AttributionRow[] } {
  const baseline = screenAttribution(cases, undefined);
  const rows: AttributionRow[] = arms.map((arm) => ({
    arm,
    label: armLabel(arm),
    reading: screenAttribution(cases, arm),
  }));
  return { baseline, rows };
}
