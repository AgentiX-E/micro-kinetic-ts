/**
 * The two-literal conjunction discriminator screen over FSE'26 recorded fingerprints.
 *
 * ## The question (`docs-repository:the pre-registration record)
 *
 * A previous revision closed the twenty univariate content claim families over the recorded fingerprint
 * (register the earlier record): none reached the 0.90 reference line, none cleared the 0.902439 bar, best
 * ceiling precision 0.038251, max repairs 15. What that left open on the deterministic side is
 * **conjunctions**: a per-switch discriminator that fires only when two recorded-fingerprint
 * literals hold together. This module prices that axis offline before a token is spent.
 *
 * ## The grid
 *
 * A fixed 57-literal grid over the recorded candidate features (`nout`, `ninf`, `excursion`,
 * `onsetMin`), the recorded candidate scores and the case margin (`score(head) − score(slot 1)`);
 * every unordered pair of distinct literals is one conjunction (1 596 rows). A case is admitted by
 * a conjunction when at least one non-head candidate satisfies both literals; the metrics are the
 * 565 formulas (admitted, ceiling, repairs, breaks, break-even precision, ceiling precision,
 * ceiling net). The pre-registered decision rule requires a conjunction to clear the 0.902439 bar,
 * be supported (admitted ≥ 10, repairs ≥ 3) and be reachable at the 0.90 reference line before it
 * authorises a hosted arm; otherwise the axis is refused and closed.
 *
 * @module benchmarks/conjunction-discriminator
 */

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import {
  candidateFeatures,
  MIN_BREAK_EVEN_564,
  REFERENCE_ACCURACY,
  type CandidateFeatures,
  type ReadbackCase,
} from './claim-verifier-readback.js';

/** The 564 break-even bar a conjunction's ceiling precision must clear. */
export const DISCRIMINATOR_BAR = MIN_BREAK_EVEN_564;

/** Minimum admitted cases for a conjunction to count as supported. */
export const MIN_SUPPORT_ADMITTED = 10;

/** Minimum repairs for a conjunction to count as supported. */
export const MIN_SUPPORT_REPAIRS = 3;

/** Candidate channel-count thresholds (`nout>=k`, `ninf>=k`). */
export const COUNT_STEPS = [2, 4, 6, 8] as const;

/** Candidate excursion thresholds (`exc>=t`). */
export const EXCURSION_THRESHOLDS = [10, 50, 100, 200] as const;

/** Candidate onset thresholds (`onset<=t`). */
export const ONSET_THRESHOLDS = [250, 1000, 2000, 4000] as const;

/** Head onset thresholds (`head-onset>=t`). */
export const HEAD_ONSET_THRESHOLDS = [500, 1000, 2000, 4000] as const;

/** Difference thresholds (`nout-diff>=d`, `ninf-diff>=d`). */
export const DIFF_STEPS = [1, 2, 3, 4] as const;

/** Excursion ratio thresholds (`exc>r×head`). */
export const EXCURSION_RATIOS = [2, 4, 8] as const;

/** Margin upper thresholds (`margin<=m`). */
export const MARGIN_LOW_THRESHOLDS = [0.05, 0.1, 0.25, 0.5] as const;

/** Margin lower thresholds (`margin>=m`). */
export const MARGIN_HIGH_THRESHOLDS = [0.5, 1] as const;

/** Score-within deficits (`score>=head-δ`). */
export const SCORE_WITHIN = [0.1, 0.5] as const;

/** The onset lead required by `onset-earlier-500`. */
export const ONSET_EARLIER_DELTA = 500;

/** Head score cut points (`head-score<=1`, `head-score>=5`). */
export const HEAD_SCORE_LOW = 1;
export const HEAD_SCORE_HIGH = 5;

/** One pre-registered literal of the 57-literal grid. */
export type LiteralSpec =
  | { readonly kind: 'nout-ge'; readonly k: number }
  | { readonly kind: 'ninf-ge'; readonly k: number }
  | { readonly kind: 'exc-ge'; readonly t: number }
  | { readonly kind: 'onset-le'; readonly t: number }
  | { readonly kind: 'ninf-diff-ge'; readonly d: number }
  | { readonly kind: 'nout-diff-ge'; readonly d: number }
  | { readonly kind: 'exc-ratio-gt'; readonly r: number }
  | { readonly kind: 'onset-earlier' }
  | { readonly kind: 'onset-earlier-500' }
  | { readonly kind: 'onset-later' }
  | { readonly kind: 'score-ge-head' }
  | { readonly kind: 'score-within'; readonly delta: number }
  | { readonly kind: 'head-nout-ge'; readonly k: number }
  | { readonly kind: 'head-ninf-ge'; readonly k: number }
  | { readonly kind: 'head-exc-le'; readonly t: number }
  | { readonly kind: 'head-onset-ge'; readonly t: number }
  | { readonly kind: 'margin-le'; readonly m: number }
  | { readonly kind: 'margin-ge'; readonly m: number }
  | { readonly kind: 'head-score-le'; readonly s: number }
  | { readonly kind: 'head-score-ge'; readonly s: number };

/** One candidate with its pre-computed recorded features. */
export interface PreparedAlternative {
  readonly candidate: CandidateFingerprint;
  readonly features: CandidateFeatures;
}

/** One joined case prepared for the screen (features computed once per candidate). */
export interface PreparedCase {
  readonly head: CandidateFingerprint;
  readonly headFeatures: CandidateFeatures;
  readonly margin: number;
  readonly headAccepted: boolean;
  readonly accepted: ReadonlySet<string>;
  readonly alternatives: readonly PreparedAlternative[];
}

/** One literal's, or one conjunction's, reading over the panel. */
export interface DiscriminatorRow {
  readonly first: string;
  readonly second: string;
  readonly label: string;
  /** Cases with a non-empty admission set. */
  readonly admitted: number;
  /** Admitted cases whose head is accepted. */
  readonly admittedHits: number;
  /** Admitted cases whose head is not accepted. */
  readonly admittedMisses: number;
  /** Admitted cases whose admission set contains an accepted candidate. */
  readonly ceiling: number;
  /** Admitted misses with an accepted candidate in the admission set. */
  readonly repairs: number;
  /** Admitted hits with no accepted candidate in the admission set. */
  readonly breaks: number;
  /** `admittedHits / admitted`, or `null` when nothing is admitted. */
  readonly breakEvenPrecision: number | null;
  /** `ceiling / admitted`, or `null` when nothing is admitted. */
  readonly ceilingPrecision: number | null;
  /** `repairs − breaks`. */
  readonly ceilingNet: number;
}

/** What the conjunction screen adds up to against the pre-registered decision rule. */
export interface DiscriminatorVerdict {
  /** Highest ceiling precision over all rows with an admitted case. */
  readonly bestCeilingPrecision: number | null;
  readonly bestCeilingConjunction: string | null;
  /** Highest ceiling precision over supported rows. */
  readonly bestSupportedCeilingPrecision: number | null;
  readonly bestSupportedConjunction: string | null;
  /** Largest repair count over all rows. */
  readonly maxRepairs: number;
  /** Rows clearing the 0.902439 bar (`repairs ≥ 1` and ceiling precision ≥ bar). */
  readonly clearing: readonly string[];
  /** Clearing rows that are also supported (`admitted ≥ 10`, `repairs ≥ 3`). */
  readonly supportedClearing: readonly string[];
  /** Rows authorising a hosted arm (clearing, supported and reachable at the reference). */
  readonly authorising: readonly string[];
  /** True when the pre-registered kill rule refuses the axis. */
  readonly refused: boolean;
}

/** The 57-literal grid in the pre-registered order. */
export function literalGrid(): readonly LiteralSpec[] {
  const grid: LiteralSpec[] = [];
  for (const k of COUNT_STEPS) grid.push({ kind: 'nout-ge', k });
  for (const k of COUNT_STEPS) grid.push({ kind: 'ninf-ge', k });
  for (const t of EXCURSION_THRESHOLDS) grid.push({ kind: 'exc-ge', t });
  for (const t of ONSET_THRESHOLDS) grid.push({ kind: 'onset-le', t });
  for (const d of DIFF_STEPS) grid.push({ kind: 'ninf-diff-ge', d });
  for (const d of DIFF_STEPS) grid.push({ kind: 'nout-diff-ge', d });
  for (const r of EXCURSION_RATIOS) grid.push({ kind: 'exc-ratio-gt', r });
  grid.push({ kind: 'onset-earlier' });
  grid.push({ kind: 'onset-earlier-500' });
  grid.push({ kind: 'onset-later' });
  grid.push({ kind: 'score-ge-head' });
  for (const delta of SCORE_WITHIN) grid.push({ kind: 'score-within', delta });
  for (const k of COUNT_STEPS) grid.push({ kind: 'head-nout-ge', k });
  for (const k of COUNT_STEPS) grid.push({ kind: 'head-ninf-ge', k });
  for (const t of EXCURSION_THRESHOLDS) grid.push({ kind: 'head-exc-le', t });
  for (const t of HEAD_ONSET_THRESHOLDS) grid.push({ kind: 'head-onset-ge', t });
  for (const m of MARGIN_LOW_THRESHOLDS) grid.push({ kind: 'margin-le', m });
  for (const m of MARGIN_HIGH_THRESHOLDS) grid.push({ kind: 'margin-ge', m });
  grid.push({ kind: 'head-score-le', s: HEAD_SCORE_LOW });
  grid.push({ kind: 'head-score-ge', s: HEAD_SCORE_HIGH });
  return grid;
}

/** The stable label of a literal. */
export function literalLabel(spec: LiteralSpec): string {
  switch (spec.kind) {
    case 'nout-ge':
      return `nout>=${spec.k}`;
    case 'ninf-ge':
      return `ninf>=${spec.k}`;
    case 'exc-ge':
      return `exc>=${spec.t}`;
    case 'onset-le':
      return `onset<=${spec.t}`;
    case 'ninf-diff-ge':
      return `ninf-diff>=${spec.d}`;
    case 'nout-diff-ge':
      return `nout-diff>=${spec.d}`;
    case 'exc-ratio-gt':
      return `exc>${spec.r}x`;
    case 'onset-earlier':
      return 'onset-earlier';
    case 'onset-earlier-500':
      return 'onset-earlier-500';
    case 'onset-later':
      return 'onset-later';
    case 'score-ge-head':
      return 'score>=head';
    case 'score-within':
      return `score>=head-${spec.delta}`;
    case 'head-nout-ge':
      return `head-nout>=${spec.k}`;
    case 'head-ninf-ge':
      return `head-ninf>=${spec.k}`;
    case 'head-exc-le':
      return `head-exc<=${spec.t}`;
    case 'head-onset-ge':
      return `head-onset>=${spec.t}`;
    case 'margin-le':
      return `margin<=${spec.m}`;
    case 'margin-ge':
      return `margin>=${spec.m}`;
    case 'head-score-le':
      return `head-score<=${spec.s}`;
    case 'head-score-ge':
      return `head-score>=${spec.s}`;
  }
}

/** Orders onsets with `null` as `+∞`. */
function onsetValue(onset: number | null): number {
  return onset === null ? Number.POSITIVE_INFINITY : onset;
}

/**
 * Evaluate one literal on a switch `head → candidate`.
 *
 * @param spec - The literal.
 * @param head - The head candidate.
 * @param headFeatures - The head's recorded features.
 * @param candidate - The alternative candidate.
 * @param features - The alternative's recorded features.
 * @param margin - `score(head) − score(candidates[1])` of the case.
 * @returns Whether the literal holds.
 */
export function literalHolds(
  spec: LiteralSpec,
  head: CandidateFingerprint,
  headFeatures: CandidateFeatures,
  candidate: CandidateFingerprint,
  features: CandidateFeatures,
  margin: number,
): boolean {
  switch (spec.kind) {
    case 'nout-ge':
      return features.nout >= spec.k;
    case 'ninf-ge':
      return features.ninf >= spec.k;
    case 'exc-ge':
      return features.excursion >= spec.t;
    case 'onset-le':
      return features.onsetMin !== null && features.onsetMin <= spec.t;
    case 'ninf-diff-ge':
      return features.ninf - headFeatures.ninf >= spec.d;
    case 'nout-diff-ge':
      return features.nout - headFeatures.nout >= spec.d;
    case 'exc-ratio-gt':
      return features.excursion > 0 && features.excursion > spec.r * headFeatures.excursion;
    case 'onset-earlier':
      return onsetValue(features.onsetMin) < onsetValue(headFeatures.onsetMin);
    case 'onset-earlier-500':
      return (
        features.onsetMin !== null &&
        headFeatures.onsetMin !== null &&
        features.onsetMin <= headFeatures.onsetMin - ONSET_EARLIER_DELTA
      );
    case 'onset-later':
      return (
        features.onsetMin !== null &&
        headFeatures.onsetMin !== null &&
        features.onsetMin >= headFeatures.onsetMin
      );
    case 'score-ge-head':
      return candidate.score >= head.score;
    case 'score-within':
      return candidate.score >= head.score - spec.delta;
    case 'head-nout-ge':
      return headFeatures.nout >= spec.k;
    case 'head-ninf-ge':
      return headFeatures.ninf >= spec.k;
    case 'head-exc-le':
      return headFeatures.excursion <= spec.t;
    case 'head-onset-ge':
      return headFeatures.onsetMin !== null && headFeatures.onsetMin >= spec.t;
    case 'margin-le':
      return margin <= spec.m;
    case 'margin-ge':
      return margin >= spec.m;
    case 'head-score-le':
      return head.score <= spec.s;
    case 'head-score-ge':
      return head.score >= spec.s;
  }
}

/**
 * Prepare the joined cases once: per-candidate features, head flag, accepted set and margin.
 *
 * @param cases - Joined readback cases (`n ≥ 2` guaranteed by the join).
 * @returns The prepared cases in input order.
 */
export function prepareDiscriminatorCases(cases: readonly ReadbackCase[]): readonly PreparedCase[] {
  return cases.map((one) => {
    const head = one.candidates[0]!;
    const second = one.candidates[1]!;
    return {
      head,
      headFeatures: candidateFeatures(head),
      margin: head.score - second.score,
      headAccepted: one.accepted.includes(head.service),
      accepted: new Set(one.accepted),
      alternatives: one.candidates.slice(1).map((candidate) => ({
        candidate,
        features: candidateFeatures(candidate),
      })),
    };
  });
}

/** Evaluate a row over prepared cases for an arbitrary switch predicate. */
function rowFor(
  prepared: readonly PreparedCase[],
  first: string,
  second: string,
  label: string,
  holds: (one: PreparedCase, alternative: PreparedAlternative) => boolean,
): DiscriminatorRow {
  let admitted = 0;
  let admittedHits = 0;
  let ceiling = 0;
  let repairs = 0;
  let breaks = 0;
  for (const one of prepared) {
    let fired = false;
    let landed = false;
    for (const alternative of one.alternatives) {
      if (!holds(one, alternative)) continue;
      fired = true;
      if (one.accepted.has(alternative.candidate.service)) landed = true;
    }
    if (!fired) continue;
    admitted += 1;
    if (one.headAccepted) admittedHits += 1;
    if (landed) ceiling += 1;
    if (!one.headAccepted && landed) repairs += 1;
    if (one.headAccepted && !landed) breaks += 1;
  }
  return {
    first,
    second,
    label,
    admitted,
    admittedHits,
    admittedMisses: admitted - admittedHits,
    ceiling,
    repairs,
    breaks,
    breakEvenPrecision: admitted === 0 ? null : admittedHits / admitted,
    ceilingPrecision: admitted === 0 ? null : ceiling / admitted,
    ceilingNet: repairs - breaks,
  };
}

/** Evaluate one literal as a diagnostic row (single-literal screen). */
export function singleRow(cases: readonly ReadbackCase[], spec: LiteralSpec): DiscriminatorRow {
  const prepared = prepareDiscriminatorCases(cases);
  const label = literalLabel(spec);
  return rowFor(prepared, label, label, label, (one, alternative) =>
    literalHolds(
      spec,
      one.head,
      one.headFeatures,
      alternative.candidate,
      alternative.features,
      one.margin,
    ),
  );
}

/** Evaluate one conjunction `first && second` over the panel. */
export function conjunctionRow(
  cases: readonly ReadbackCase[],
  first: LiteralSpec,
  second: LiteralSpec,
): DiscriminatorRow {
  const prepared = prepareDiscriminatorCases(cases);
  const firstLabel = literalLabel(first);
  const secondLabel = literalLabel(second);
  return rowFor(
    prepared,
    firstLabel,
    secondLabel,
    `${firstLabel} && ${secondLabel}`,
    (one, alt) =>
      literalHolds(first, one.head, one.headFeatures, alt.candidate, alt.features, one.margin) &&
      literalHolds(second, one.head, one.headFeatures, alt.candidate, alt.features, one.margin),
  );
}

/**
 * Screen the panel with every unordered pair of distinct literals, in grid order.
 *
 * @param cases - Joined readback cases.
 * @param literals - Literal grid; defaults to the 57 pre-registered literals.
 * @returns One row per conjunction (`literals.length × (literals.length − 1) / 2`).
 */
export function discriminatorScreen(
  cases: readonly ReadbackCase[],
  literals: readonly LiteralSpec[] = literalGrid(),
): readonly DiscriminatorRow[] {
  const prepared = prepareDiscriminatorCases(cases);
  const labels = literals.map((literal) => literalLabel(literal));
  const rows: DiscriminatorRow[] = [];
  for (let first = 0; first < literals.length; first++) {
    for (let second = first + 1; second < literals.length; second++) {
      const a = literals[first]!;
      const b = literals[second]!;
      rows.push(
        rowFor(
          prepared,
          labels[first]!,
          labels[second]!,
          `${labels[first]!} && ${labels[second]!}`,
          (one, alt) =>
            literalHolds(a, one.head, one.headFeatures, alt.candidate, alt.features, one.margin) &&
            literalHolds(b, one.head, one.headFeatures, alt.candidate, alt.features, one.margin),
        ),
      );
    }
  }
  return rows;
}

/** Whether a row clears the 564 bar: `repairs ≥ 1` and ceiling precision ≥ bar. */
export function clearsBar(row: DiscriminatorRow, bar: number = DISCRIMINATOR_BAR): boolean {
  return row.repairs >= 1 && row.ceilingPrecision !== null && row.ceilingPrecision >= bar;
}

/** Whether a row is supported: `admitted ≥ 10` and `repairs ≥ 3`. */
export function isSupported(row: DiscriminatorRow): boolean {
  return row.admitted >= MIN_SUPPORT_ADMITTED && row.repairs >= MIN_SUPPORT_REPAIRS;
}

/** Whether a row authorises a hosted arm: clears, supported and reachable at the reference. */
export function authorisesArm(
  row: DiscriminatorRow,
  bar: number = DISCRIMINATOR_BAR,
  reference: number = REFERENCE_ACCURACY,
): boolean {
  return (
    clearsBar(row, bar) &&
    isSupported(row) &&
    row.breakEvenPrecision !== null &&
    row.breakEvenPrecision <= reference
  );
}

/**
 * Apply the pre-registered decision rule to the conjunction rows.
 *
 * @param rows - The conjunction rows.
 * @param bar - Bar to clear; defaults to 0.902439.
 * @param reference - Reachability reference; defaults to 0.90.
 * @returns Best ceiling precision overall and among supported rows, max repairs, the clearing,
 *   supported-clearing and authorising lists, and `refused` when nothing authorises.
 */
export function discriminatorVerdict(
  rows: readonly DiscriminatorRow[],
  bar: number = DISCRIMINATOR_BAR,
  reference: number = REFERENCE_ACCURACY,
): DiscriminatorVerdict {
  let best: DiscriminatorRow | null = null;
  let bestSupported: DiscriminatorRow | null = null;
  let maxRepairs = 0;
  const clearing: string[] = [];
  const supportedClearing: string[] = [];
  const authorising: string[] = [];
  for (const row of rows) {
    if (
      row.ceilingPrecision !== null &&
      (best === null || row.ceilingPrecision > best.ceilingPrecision!)
    ) {
      best = row;
    }
    if (isSupported(row)) {
      if (
        row.ceilingPrecision !== null &&
        (bestSupported === null || row.ceilingPrecision > bestSupported.ceilingPrecision!)
      ) {
        bestSupported = row;
      }
      if (clearsBar(row, bar)) supportedClearing.push(row.label);
    }
    if (row.repairs > maxRepairs) maxRepairs = row.repairs;
    if (clearsBar(row, bar)) clearing.push(row.label);
    if (authorisesArm(row, bar, reference)) authorising.push(row.label);
  }
  return {
    bestCeilingPrecision: best === null ? null : best.ceilingPrecision,
    bestCeilingConjunction: best === null ? null : best.label,
    bestSupportedCeilingPrecision: bestSupported === null ? null : bestSupported.ceilingPrecision,
    bestSupportedConjunction: bestSupported === null ? null : bestSupported.label,
    maxRepairs,
    clearing,
    supportedClearing,
    authorising,
    refused: authorising.length === 0,
  };
}
