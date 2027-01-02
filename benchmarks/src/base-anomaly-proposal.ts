/**
 * The relaxed-rank base-anomaly proposal (a previous revision).
 *
 * The engine's base term is `selfAnomalyWeight × log1p(s(v))` with `selfAnomalyWeight = 1` and `s(v)` the
 * rank-normalised own anomaly (`rankNormalizeScores`: average 0-index rank divided by `n − 1`, in `[0, 1]`).
 * Five deterministic axes over the recorded twenty-two FSE'26 misses are closed — term reweighting,
 * candidate pool and selector, measurement and four admission gates (the earlier record–the earlier record) — and the
 * remaining lever on this corpus is a change to the base anomaly function itself. A monotone transform of
 * the FINAL score cannot reorder a vector, and a non-negative linear reweighting of the recorded terms
 * cannot clear the 2-miss Farkas conflict of the earlier record.
 *
 * This module fixes ONE pre-registered non-monotone proposal, with no fitted parameter:
 *
 *   g(s) = log1p(s) − λ · max(0, s − θ)^2,  θ = 1/2,  λ = 1
 *
 * On `s ∈ [0, 1]`: `g(0) = 0`, `g(1/2) = log(3/2)`, `C¹` at the seam with derivative `2/3` from both
 * sides, `g'(s) = 1/(1 + s) − 2(s − 1/2)` above the seam, stationary at `s* = (√17 − 1)/4 ≈ 0.780776`
 * with `g(s*) ≈ 0.498214`, and `g(1) = log 2 − 1/4 ≈ 0.443147`: strictly increasing on `[0, s*]` and
 * strictly decreasing on `[s*, 1]`. The hump is the same shape the engine already uses for a transient
 * source (`collisionShape`: a level that returns), here applied to the base anomaly itself; the quadratic
 * excess is the smallest `C¹` departure (zero value and zero slope at the seam) and unit slope states
 * that each unit of rank share past the midpoint cancels a unit of its linear credit.
 *
 * The proposal is fixed in the pre-registration record (pre-registered in the docs repository before this
 * module existed): `H1` is the implementation identity, `H2` the identity-replay baseline of iteration
 * 570, `H3` the 1 422-case screen and `H4` the golden guard. This module changes no engine code, weight,
 * gate or default; the engine digest remains `95dee7f767b7`.
 *
 * @module benchmarks/base-anomaly-proposal
 */

/** The seam of the relaxed-rank function: the midpoint of the rank-share domain. */
export const RELAXATION_ONSET = 0.5;

/** The slope of the squared excess term: unit relaxation, fixed before any screen. */
export const RELAXATION_SLOPE = 1;

/** The proposal's identifier, so a replay artifact names the shape it read. */
export const RELAXED_RANK_VERSION = 'relaxed-rank-v1';

/** The shape of the relaxed-rank function: its peak share and the value the function takes there. */
export interface RelaxedRankPeak {
  /** The interior stationary share `s* = (√17 − 1)/4`. */
  readonly share: number;
  /** `g(s*)`, the maximum of the relaxed-rank function on `[0, 1]`. */
  readonly value: number;
}

/**
 * The relaxed-rank base anomaly at a rank-normalised own-anomaly share.
 *
 * @param share - The candidate's rank-normalised own anomaly `s`, in `[0, 1]`.
 * @returns `log1p(s) − max(0, s − 1/2)^2`.
 * @throws RangeError when `share` is not a finite number in `[0, 1]`.
 */
export function relaxedRankAnomaly(share: number): number {
  if (!Number.isFinite(share)) {
    throw new RangeError('relaxed-rank share must be a finite number');
  }
  if (share < 0 || share > 1) {
    throw new RangeError('relaxed-rank share must lie in [0, 1]');
  }
  const excess = share > RELAXATION_ONSET ? share - RELAXATION_ONSET : 0;
  return Math.log1p(share) - RELAXATION_SLOPE * excess * excess;
}

/**
 * The relaxed-rank base term from a recorded `selfAnomalyLog1p` value.
 *
 * The recorded term is `v = log1p(s)`, so `s = expm1(v)`; the share is clamped at `1` because
 * `expm1(log 2)` can land one ulp above one.
 *
 * @param recordedValue - The recorded `selfAnomalyLog1p` value, in `[0, log 2]`.
 * @returns `g(expm1(recordedValue))`.
 * @throws RangeError when `recordedValue` is not a finite number in `[0, log 2]`.
 */
export function relaxedSelfTerm(recordedValue: number): number {
  if (!Number.isFinite(recordedValue)) {
    throw new RangeError('relaxed-rank recorded self term must be a finite number');
  }
  if (recordedValue < 0 || recordedValue > Math.log(2)) {
    throw new RangeError('relaxed-rank recorded self term must lie in [0, log 2]');
  }
  return relaxedRankAnomaly(Math.min(1, Math.expm1(recordedValue)));
}

/**
 * The interior maximum of the relaxed-rank function.
 *
 * Solving `g'(s) = 1/(1 + s) − 2(s − 1/2) = 0` gives `2s² + s − 2 = 0` and the root in `[0, 1]`,
 * `s* = (√17 − 1)/4`. The retry is a pure function of the fixed constants, so the peak cannot drift from
 * the value the function actually takes there.
 *
 * @returns The peak share and its value.
 */
export function relaxedRankPeak(): RelaxedRankPeak {
  const share = (Math.sqrt(17) - 1) / 4;
  return { share, value: relaxedRankAnomaly(share) };
}
