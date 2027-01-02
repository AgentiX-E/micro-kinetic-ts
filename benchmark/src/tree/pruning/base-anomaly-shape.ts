/**
 * The SHAPE of the base anomaly term: how a candidate's rank-normalised own anomaly becomes the value the
 * base term pays.
 *
 * The engine's base term is `selfAnomalyWeight × log1p(s(v))`, with `s(v)` the candidate's rank-normalised
 * own anomaly (`rankNormalizeScores`: average 0-index rank divided by `n − 1`, in `[0, 1]`). That function
 * of `s` is the one part of the score that is a quantity of the model rather than a prior over it, and
 * five deterministic axes over the recorded FSE'26 candidate posterior are closed on the 22 misses (term
 * reweighting, pool/selector, measurement, and four admission gates), so the next measurable lever is the
 * shape of this function itself.
 *
 * Two shapes exist:
 *
 * - `'log1p'` — the SHIPPED shape: `log1p(s)`. Every published number was measured with it.
 * - `'relaxed-rank'` — the previous revision pre-registered non-monotone proposal, fixed in
 *   `docs-repository:the pre-registration record:
 *
 *       g(s) = log1p(s) − λ · max(0, s − θ)^2,   θ = 1/2,  λ = 1
 *
 *   `g` agrees with `log1p` on `[0, θ]` (it is `C¹` at the seam: value `log(3/2)`, derivative `2/3` from
 *   both sides), is strictly increasing on `[0, s*]` and strictly decreasing on `[s*, 1]`, with the
 *   interior maximum at `s* = (√17 − 1)/4 ≈ 0.780776`, `g(s*) ≈ 0.498214`, `g(1) = log 2 − 1/4 ≈ 0.443147`.
 *   The hump is the shape the engine already gives a transient collision source (`collisionShape`: a level
 *   that returns), applied to the base anomaly itself.
 *
 * The engine's `relaxedBaseAnomaly` is TOTAL on purpose: the rank-share domain is `[0, 1]` and a run with
 * `rankNormalization: false` can hand out-of-domain shares, so the share is clamped to the domain before
 * the formula is applied rather than throwing inside the ranking path. On `[0, 1]` it agrees with the
 * benchmark proposal module `benchmarks/src/base-anomaly-proposal.ts` (`relaxedRankAnomaly`), which is the
 * strict recorded-value contract; a parity test holds the two together.
 *
 * The proposal is under an identity-gated screen (a previous revision) and changes no default: the shipped
 * `DEFAULT_SELF_ANOMALY_SHAPE` is `'log1p'`, bit-identical to the literal.
 *
 * @module tree/pruning/base-anomaly-shape
 */

/** Which function of the rank-normalised own anomaly the base term pays. */
export type SelfAnomalyShape = 'log1p' | 'relaxed-rank';

/** The shape vocabulary, spelled once so a parser, an artifact field and a report line cannot disagree. */
export const SELF_ANOMALY_SHAPES: Readonly<Record<SelfAnomalyShape, true>> = {
  log1p: true,
  'relaxed-rank': true,
};

/** The SHIPPED shape — every published number was measured at `log1p`. */
export const DEFAULT_SELF_ANOMALY_SHAPE: SelfAnomalyShape = 'log1p';

/**
 * Whether a string names a declared shape.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link SELF_ANOMALY_SHAPES}.
 */
export function isSelfAnomalyShape(value: string): value is SelfAnomalyShape {
  return Object.hasOwn(SELF_ANOMALY_SHAPES, value);
}

/** The seam of the relaxed-rank shape: the midpoint of the rank-share domain. */
export const RELAXED_RANK_ONSET = 0.5;

/** The slope of the squared excess term: unit relaxation, fixed before any screen. */
export const RELAXED_RANK_SLOPE = 1;

/**
 * The relaxed-rank base anomaly at a rank-normalised own-anomaly share.
 *
 * `g(s) = log1p(s) − max(0, s − 1/2)^2` on `[0, 1]`; a share outside the domain is clamped to `[0, 1]`
 * first so the scoring path stays total. The formula and its constants are the previous revision proposal.
 *
 * @param share - The candidate's rank-normalised own anomaly `s`.
 * @returns `g(clamp(s, 0, 1))`.
 */
export function relaxedBaseAnomaly(share: number): number {
  const clamped = Math.min(1, Math.max(0, share));
  const excess = clamped > RELAXED_RANK_ONSET ? clamped - RELAXED_RANK_ONSET : 0;
  return Math.log1p(clamped) - RELAXED_RANK_SLOPE * excess * excess;
}

/**
 * The value of the base term at a rank-normalised own-anomaly share, in the selected shape.
 *
 * @param shape - `'log1p'` (shipped) or `'relaxed-rank'` (the 569 proposal).
 * @param share - The candidate's rank-normalised own anomaly `s`.
 * @returns `log1p(s)` or `relaxedBaseAnomaly(s)`.
 */
export function selfAnomalyTermValue(shape: SelfAnomalyShape, share: number): number {
  return shape === 'relaxed-rank' ? relaxedBaseAnomaly(share) : Math.log1p(share);
}
