/**
 * The channel-name screen: does the shipped amplitude statistic generalise to the label families another
 * corpus publishes?
 *
 * ## The question
 *
 * `latencyMagnitude` (enrolled 545 at `latencyMagnitudeWeight = 0.2`, 711 -> 719 on the golden corpus) reads one
 * literal label, `latency-90`. The FSE'26 corpus does not publish that label; it publishes `hubble_http_*` and
 * `http.server.*` duration families instead, so on that corpus the term is inert by construction (its recorded
 * contribution is `null` on every candidate of the an546 terms dump). If the term's value is its STATISTIC — a
 * candidate's own tail-latency level rise read as a capped logarithm — rather than the label spelling, then
 * pointing the same statistic at the family a corpus does publish should move that corpus's misses the same way
 * it moved the golden ones.
 *
 * This module is the screen that asks, offline and at zero cost. It reads a candidate list with its recorded
 * fusion scores, adds `weight × ln(min(max(rise, 1), 100))` from one family's per-service level rises, re-ranks,
 * and reports the top-k counts, the moves, and which cases the family could measure at all.
 *
 * ## What this screen is NOT
 *
 * It does not walk the containment pass, and it must not: the recorded scores are the fusion scores, so the
 * reading is against the fusion baseline of the same dump (1 395 / 1 409 / 1 416 on the an546 dump), and the
 * shipped reading (1 400 / 1 409 / 1 416) is context only. A positive screen is a reason to dispatch a full
 * engine readback, never an enrolment.
 *
 * @module benchmarks/channel-name-screen
 */

/** The duration families a corpus may publish; each is its own single-channel arm. */
export const SCREEN_FAMILIES: readonly string[] = [
  'hubble_http_request_duration_p50_seconds',
  'hubble_http_request_duration_p90_seconds',
  'hubble_http_request_duration_p95_seconds',
  'hubble_http_request_duration_p99_seconds',
  'hubble_http_request_duration_seconds.max',
  'http.server.request.duration',
  'http.server.request.duration.max',
  'http.client.request.duration.max',
];

/** The weights the screen reads, against the shipped term's 0.2. */
export const SCREEN_WEIGHTS: readonly number[] = [0.05, 0.1, 0.2, 0.3];

/** The ceiling the shipped term clamps the rise to before taking the logarithm. */
export const SCREEN_MAGNITUDE_CAP = 100;

/** One family's per-service level rises: `serviceId -> post median / pre median`. */
export type FamilyRises = Readonly<Record<string, number>>;

/** One case's rises, keyed by family then service. */
export type CaseRises = Readonly<Record<string, FamilyRises>>;

/** Every case's rises, keyed by datapack, as the screen's input reads it. */
export type RisesTable = Readonly<Record<string, CaseRises>>;

/** One candidate and the score the run recorded for it (the fusion score). */
export interface ScreenCandidate {
  readonly service: string;
  readonly score: number;
}

/** One case's answer and its scored candidate list. */
export interface ScreenCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly ScreenCandidate[];
}

/** One arm's reading over the cases it was handed. */
export interface ScreenArmReading {
  /** Cases handed to the screen. */
  readonly cases: number;
  /** Cases with at least one candidate, i.e. cases that can be ranked at all. */
  readonly scored: number;
  /** Cases where this family had a rise for at least one candidate — the arm's reach. */
  readonly measured: number;
  /** Cases whose first candidate is accepted, after the term is added. */
  readonly top1: number;
  /** Cases whose first three candidates include an accepted one. */
  readonly top3: number;
  /** Cases whose first five candidates include an accepted one. */
  readonly top5: number;
  /** Cases the term fixed (`top1` gained over the weight-0 ranking). */
  readonly gains: number;
  /** Cases the term broke (`top1` lost against the weight-0 ranking). */
  readonly losses: number;
  /** Cases whose head candidate changed, in either direction. */
  readonly moved: number;
}

/**
 * The shipped term's magnitude for one rise: zero at or below a ratio of 1, capped logarithm above it.
 *
 * The formula and the cap are the shipped term's (`tree/causal/latency-magnitude.ts`); a rise that is not a finite
 * number is treated as 0 so a malformed table cannot poison a ranking.
 *
 * @param rise - The post/pre median ratio, or 0 when unmeasured.
 * @returns `ln(min(rise, cap))` for `rise > 1`, else 0.
 */
export function screenMagnitude(rise: number): number {
  if (!Number.isFinite(rise) || rise <= 1) return 0;
  return Math.log(Math.min(rise, SCREEN_MAGNITUDE_CAP));
}

/** One scored candidate while the screen sorts. */
interface RankedCandidate {
  readonly service: string;
  readonly score: number;
}

/**
 * The ranking the engine's own sort performs over this shape: score descending, then service id ascending.
 *
 * Written as a three-way comparator rather than the `? -1 : 1` tie-break: equal ids are possible only for a
 * malformed candidate list, and the honest answer for them is 0.
 *
 * @param a - One candidate.
 * @param b - Another candidate.
 * @returns A negative, positive or zero comparison.
 */
function compareRankedCandidates(a: RankedCandidate, b: RankedCandidate): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/**
 * Re-rank a case's candidates with the term added at a weight.
 *
 * @param candidates - The case's recorded candidates.
 * @param rises - The family's per-service rises, or `undefined` when the case has none.
 * @param weight - The weight the term is added at.
 * @returns The candidate services in the order the re-scored ranking produces.
 */
export function rankWithMagnitude(
  candidates: readonly ScreenCandidate[],
  rises: FamilyRises | undefined,
  weight: number,
): readonly string[] {
  const ranked: RankedCandidate[] = candidates.map((candidate) => ({
    service: candidate.service,
    score: candidate.score + weight * screenMagnitude(rises?.[candidate.service] ?? 0),
  }));
  ranked.sort(compareRankedCandidates);
  return ranked.map((entry) => entry.service);
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * Run one family at one weight over a case list.
 *
 * @param cases - The cases to score.
 * @param rises - Every case's rises, keyed by datapack then family.
 * @param family - The family this arm reads.
 * @param weight - The weight the term is added at.
 * @returns The arm's counts; `gains` and `losses` are against the weight-0 ranking of the same cases.
 */
export function screenFamily(
  cases: readonly ScreenCase[],
  rises: RisesTable,
  family: string,
  weight: number,
): ScreenArmReading {
  let scored = 0;
  let measured = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  let gains = 0;
  let losses = 0;
  let moved = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const familyRises = rises[one.datapack]?.[family];
    if (
      familyRises !== undefined &&
      one.candidates.some((candidate) => familyRises[candidate.service] !== undefined)
    ) {
      measured++;
    }
    const base = rankWithMagnitude(one.candidates, undefined, 0);
    const armed = rankWithMagnitude(one.candidates, familyRises, weight);
    const baseHit = hitWithin(base, one.accepted, 1);
    const armedHit = hitWithin(armed, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed, one.accepted, 3)) top3++;
    if (hitWithin(armed, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (base[0] !== armed[0]) moved++;
  }
  return {
    cases: cases.length,
    scored,
    measured,
    top1,
    top3,
    top5,
    gains,
    losses,
    moved,
  };
}

/** One row of the screen's report: a family, a weight, and the reading. */
export interface ScreenRow {
  readonly family: string;
  readonly weight: number;
  readonly reading: ScreenArmReading;
}

/**
 * Run the whole grid: every family at every weight, plus the weight-0 baseline the gains are read against.
 *
 * @param cases - The cases to score.
 * @param rises - Every case's rises.
 * @param families - The families to sweep.
 * @param weights - The weights to sweep.
 * @returns The baseline reading (no term) and the grid rows in family-major order.
 */
export function screenGrid(
  cases: readonly ScreenCase[],
  rises: RisesTable,
  families: readonly string[] = SCREEN_FAMILIES,
  weights: readonly number[] = SCREEN_WEIGHTS,
): { readonly baseline: ScreenArmReading; readonly rows: readonly ScreenRow[] } {
  const baseline = screenFamily(cases, {}, families[0] ?? '', 0);
  const rows: ScreenRow[] = [];
  for (const family of families) {
    for (const weight of weights) {
      rows.push({ family, weight, reading: screenFamily(cases, rises, family, weight) });
    }
  }
  return { baseline, rows };
}
