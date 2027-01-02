/**
 * The fault-family census: accuracy read twice, by what was injected and by how far the truth moved.
 *
 * ## Why this exists beside `formatAbsenceLedger`
 *
 * The absence ledger answers "why is a truth absent from the pool", and it reads one mechanism (the
 * topological deduction). The corpus's remaining misses are not one mechanism: `49207810012`'s nine cells read
 * 666/735, and the 69 misses split into families whose accuracies differ by a factor of four —
 * `loss` at 70.8 % against `cpu`, `disk` and `mem` at 99.2 %. A single aggregate cannot say that, and an
 * aggregate is what every published comparison reports, so a defect that lives inside one family is invisible
 * in the number the project quotes about itself.
 *
 * ## The second axis, and why it is NOT fitted
 *
 * A family's accuracy confounds two questions: WHAT was injected and HOW MUCH it moved the truth's own series.
 * A `loss` injection is not intrinsically hard; a `loss` injection that raises the injected service's median
 * latency by 21 % while raising a monitoring sidecar's by more is hard, and the census has to be able to say
 * which of the two it is looking at. So the rows are also bucketed by {@link riseBand}, read from
 * `truthLevelRise` — a statistic of the INPUT, computed before the engine sees the case.
 *
 * The edges are **round numbers fixed in advance**, not quantiles of the observed distribution: `1.3` is
 * "roughly a third above baseline", and `2` is "the level doubled". Choosing them a priori is what makes the
 * monotone accuracy they produce a finding rather than a construction — a band edge placed at the observed
 * median would guarantee a difference between the two halves and prove nothing. The measured curve is reported
 * in `micro-kinetic-ts-docs/fault-family-census.md` and was not used to move these constants.
 *
 * ## What a band is allowed to mean
 *
 * `unmeasured` is a separate band and never merged into `flat`. A truth whose rise could not be computed
 * (fewer than the loader's minimum samples on one side of the anchor, or no positive baseline) has an absent
 * measurement, while a truth that rose 1.05× has a measured one. Collapsing them would let a corpus's
 * instrumentation gaps read as calm.
 *
 * @module benchmarks/fault-family
 */

import { compareCasePaths } from '../../src/kinetic/benchmarks/case-order.js';

/**
 * Below this, the truth's own level rose by less than roughly a third: inside the day-to-day variation a
 * pre-window median already carries on these corpora.
 */
export const RISE_BAND_MILD = 1.3;

/** At or above this the truth's level DOUBLED — a change no median over a window can produce from noise. */
export const RISE_BAND_STRONG = 2;

/** The four bands, in ascending order of the movement they describe. */
export const RISE_BANDS = ['flat', 'mild', 'strong', 'unmeasured'] as const;

/** One band name. */
export type RiseBand = (typeof RISE_BANDS)[number];

/**
 * The band a truth's own level rise falls in.
 *
 * Both edges are INCLUSIVE at the upper band, so the bands partition the real line with no gap: a rise of
 * exactly `1.3` is `mild`, exactly `2` is `strong`. A non-finite rise is `unmeasured` for the reason
 * {@link RISE_BANDS} gives — `NaN` is not a quantity, and `Infinity` is a divide-by-a-vanishing-baseline that
 * the loader already refuses elsewhere.
 *
 * @param rise - The truth's largest post/pre median ratio, or `undefined` when it was not measurable.
 */
export function riseBand(rise: number | undefined): RiseBand {
  if (rise === undefined || !Number.isFinite(rise)) return 'unmeasured';
  if (rise < RISE_BAND_MILD) return 'flat';
  if (rise < RISE_BAND_STRONG) return 'mild';
  return 'strong';
}

/** How many cases a band holds, and how many of them the engine answered correctly. */
export interface BandCount {
  readonly cases: number;
  readonly correct: number;
}

/** One injection family's row. */
export interface FamilyRow {
  /** The corpus's own name for the injection (`loss`, `cpu`, `f1`, …), or `untyped`. */
  readonly family: string;
  readonly cases: number;
  readonly correct: number;
  /** `correct / cases`, or `0` for a family with no cases — which cannot occur, and is stated rather than left to `NaN`. */
  readonly accuracy: number;
  /** The same cases, split by how far the truth's own level moved. */
  readonly bands: Readonly<Record<RiseBand, BandCount>>;
}

/** The three fields this census reads, named rather than inherited from `LossRecord`. */
export interface FamilyRowInput {
  readonly faultType?: string | undefined;
  readonly correct: boolean;
  readonly truthLevelRise?: number | undefined;
}

/** The name a row with no recorded fault type is filed under. */
export const UNTYPED_FAMILY = 'untyped';

/**
 * Group a census by injection family and, inside each, by the truth's own movement.
 *
 * The order is by case count descending, then by name ascending, so the reader sees the families that can
 * move the aggregate first and the order is reproducible from the artifact alone. The tie-break is a plain
 * code-unit comparison rather than a locale collation: a census ordered by the machine's locale is not a
 * census a second machine can reproduce.
 *
 * @param rows - One entry per analysable case; an entry per MISS would hide the families that are working.
 * @returns One row per family, `[]` for no cases.
 */
export function summarizeFaultFamilies(rows: readonly FamilyRowInput[]): readonly FamilyRow[] {
  const byFamily = new Map<
    string,
    { cases: number; correct: number; bands: Record<RiseBand, { cases: number; correct: number }> }
  >();
  for (const row of rows) {
    const family = row.faultType ?? UNTYPED_FAMILY;
    let entry = byFamily.get(family);
    if (entry === undefined) {
      entry = {
        cases: 0,
        correct: 0,
        bands: {
          flat: { cases: 0, correct: 0 },
          mild: { cases: 0, correct: 0 },
          strong: { cases: 0, correct: 0 },
          unmeasured: { cases: 0, correct: 0 },
        },
      };
      byFamily.set(family, entry);
    }
    entry.cases++;
    if (row.correct) entry.correct++;
    const band = entry.bands[riseBand(row.truthLevelRise)];
    band.cases++;
    if (row.correct) band.correct++;
  }
  return (
    [...byFamily.entries()]
      .map(([family, entry]) => ({
        family,
        cases: entry.cases,
        correct: entry.correct,
        // No zero-denominator guard: a family exists because a row created it, so `cases >= 1` holds by
        // construction and a `0` arm here would be a branch no input can reach — the kind of defensive line that
        // reads as robustness while being permanently unmeasured.
        accuracy: entry.correct / entry.cases,
        bands: entry.bands,
      }))
      // The tie-break is the repository's canonical string order rather than a hand-rolled one: `compareCasePaths`
      // is the single owner of "code units, never `localeCompare`", and it is three-arm, so equal keys answer `0`
      // instead of claiming an order they do not have. A second comparator written here would enter the population
      // that `comparator-population.test.ts` derives from the sources — which is exactly how this line failed CI
      // the first time it was written as `? -1 : 1`.
      .sort((a, b) => b.cases - a.cases || compareCasePaths(a.family, b.family))
  );
}

/** One band cell as the table prints it: `correct/cases`, which carries both numbers a cell needs. */
function cell(count: BandCount): string {
  return `${count.correct}/${count.cases}`;
}

/**
 * Render the census as the block a run prints.
 *
 * The band edges are in the header rather than in a footnote because a table whose columns mean something
 * unstated is a table a reader has to trust. The `ALL` row sums the families, which is also the artifact's
 * case count — the control that says nothing was dropped between the JSONL and the table.
 *
 * @param rows - The output of {@link summarizeFaultFamilies}.
 * @returns The header, one line per family, and the total; the header alone when there are no families.
 */
export function formatFaultFamilies(rows: readonly FamilyRow[]): readonly string[] {
  const lines = [
    '  fault family — accuracy by WHAT was injected, and inside each family by how far the truth’s OWN level',
    `  rose (flat <${RISE_BAND_MILD}, mild <${RISE_BAND_STRONG}, strong >=${RISE_BAND_STRONG}, n/a unmeasured).`,
    '  A band cell is `correct/cases`. The second axis is the one an aggregate cannot show: a family whose',
    '  cases sit in `flat` is a corpus limit, while a family whose cases sit in `strong` and still lose is an',
    '  engine defect.',
    `  ${'family'.padEnd(10)} ${'cases'.padStart(6)} ${'correct'.padStart(7)} ${'acc'.padStart(7)} ` +
      `${'flat'.padStart(8)} ${'mild'.padStart(8)} ${'strong'.padStart(8)} ${'n/a'.padStart(8)}`,
  ];
  const total = {
    cases: 0,
    correct: 0,
    flat: { cases: 0, correct: 0 },
    mild: { cases: 0, correct: 0 },
    strong: { cases: 0, correct: 0 },
    unmeasured: { cases: 0, correct: 0 },
  };
  for (const row of rows) {
    lines.push(
      `  ${row.family.padEnd(10)} ${String(row.cases).padStart(6)} ${String(row.correct).padStart(7)} ` +
        `${`${(100 * row.accuracy).toFixed(1)}%`.padStart(7)} ${cell(row.bands.flat).padStart(8)} ` +
        `${cell(row.bands.mild).padStart(8)} ${cell(row.bands.strong).padStart(8)} ` +
        `${cell(row.bands.unmeasured).padStart(8)}`,
    );
    total.cases += row.cases;
    total.correct += row.correct;
    total.flat.cases += row.bands.flat.cases;
    total.flat.correct += row.bands.flat.correct;
    total.mild.cases += row.bands.mild.cases;
    total.mild.correct += row.bands.mild.correct;
    total.strong.cases += row.bands.strong.cases;
    total.strong.correct += row.bands.strong.correct;
    total.unmeasured.cases += row.bands.unmeasured.cases;
    total.unmeasured.correct += row.bands.unmeasured.correct;
  }
  if (rows.length > 0) {
    lines.push(
      `  ${'ALL'.padEnd(10)} ${String(total.cases).padStart(6)} ${String(total.correct).padStart(7)} ` +
        `${`${((100 * total.correct) / total.cases).toFixed(1)}%`.padStart(7)} ` +
        `${cell(total.flat).padStart(8)} ${cell(total.mild).padStart(8)} ` +
        `${cell(total.strong).padStart(8)} ${cell(total.unmeasured).padStart(8)}`,
    );
  }
  return lines;
}
