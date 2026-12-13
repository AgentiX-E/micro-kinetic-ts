/**
 * The three-arm A/B for the containment pass's comparison UNIT, as an instrument rather than as YAML.
 *
 * ## The question
 *
 * The pass inverts an adjacent caller/callee pair when the callee's latency excursion is the larger one. The
 * excursion is measured in BAND WIDTHS, i.e. each service's departure divided by its own fault-free dispersion,
 * and that division is not neutral: a 5 ms service that added 3 ms reads 2.8 band widths out while a 500 ms
 * service that added 30 ms reads 0.25. Iteration 458 priced the reading on RE1 — **4 gained, 11 lost** — and all
 * eleven losses were callers that yielded the head to their own callee (`docs/cell-band.md` §9).
 *
 * `--containment-scale absolute` compares the two DEPARTURES in the channel's own units instead, which is the
 * quantity a call chain propagates: a caller waiting on a slow callee adds nothing of its own, so the callee's
 * added delay exceeds the caller's. This module runs the three configurations that separate the two claims —
 * no band, band in band widths, band in channel units — and prices each against the others.
 *
 * ## Why the pair is an instrument and not three workflow steps
 *
 * An A/B is worth running only if the arms differ in ONE field, and three steps in a workflow can differ in more
 * without saying so. The arms are therefore built HERE from one suite name, each with its own output paths, and
 * the run REFUSES to compare two of them unless their configuration lines are a single token apart — the token
 * that names the axis being moved. The band/absolute pair is one token; the no-band pair is compared to the other
 * two only for the total, and its two-token difference is asserted by name rather than assumed.
 *
 * ## What the diff is read from
 *
 * The TERM dumps, through `arm-diff`: the same instrument the alias and band experiments used, so the three
 * experiments are read the same way and a reader does not have to hold three definitions of "gained".
 *
 * @module benchmarks/containment-scale-ab
 */

import type { ArmDiffRow } from './arm-diff.js';
import { diffArms, formatArmDiff } from './arm-diff.js';
import { assertBandOnlyDifference, configurationLine, type RunnableArm } from './band-ab.js';
import { corpusCellOf } from './pass-ledger.js';
import { parseTermsDump } from './terms-dump.js';

/** The three configurations this experiment separates. */
export type ScaleAbArmName = 'noband' | 'band' | 'absolute';

/** One arm: what it runs, and where its three artifacts go. */
export interface ScaleAbArm {
  /** Which arm this is. The names are the report's three column headings. */
  readonly name: ScaleAbArmName;
  /** Arguments for `run-rcaeval.ts`, after the script name. */
  readonly args: readonly string[];
  /** The run's console transcript, which carries the configuration line. */
  readonly results: string;
  /** The per-candidate term dump, which the diffs are read from. */
  readonly terms: string;
  /** The per-case loss census, kept so a losing cell can be explained without a second dispatch. */
  readonly census: string;
}

/**
 * The three arms.
 *
 * `noband` passes neither flag, so it is the configuration every published artifact was taken in — spelled by
 * omission rather than by `--fault-free-band off`, so a change to either default cannot make it silently stop
 * being the published configuration. `band` adds the band and keeps the shipped comparator; `absolute` adds the
 * comparator beside the band, because the comparator is inert where there is nothing to compare.
 *
 * @param suite - The suite to measure, `re1` by default at the call site.
 * @returns The three arms, in the order the report prints them.
 */
export function scaleAbArms(suite: string): readonly [ScaleAbArm, ScaleAbArm, ScaleAbArm] {
  const arm = (name: ScaleAbArmName, flags: readonly string[]): ScaleAbArm => {
    const stem = `rcaeval-${suite}-scale${name}`;
    return {
      name,
      args: [
        '--suite',
        suite,
        ...flags,
        '--terms-dump',
        `${stem}.ndjson`,
        '--loss-census',
        `${stem}-census.jsonl`,
      ],
      results: `${stem}-results.txt`,
      terms: `${stem}.ndjson`,
      census: `${stem}-census.jsonl`,
    };
  };
  return [
    arm('noband', []),
    arm('band', ['--fault-free-band', 'corpus']),
    arm('absolute', ['--fault-free-band', 'corpus', '--containment-scale', 'absolute']),
  ];
}

/**
 * Refuse a pair whose arms differ in more than one field, and name the field.
 *
 * Token-wise, because the configuration line is a sequence of `key=value` fields. A difference of two tokens is
 * not thereby wrong — the no-band arm differs from the absolute one in the band AND the comparator — but it has
 * to be the two tokens the caller MEANT, so the expected set is passed in rather than inferred from the count.
 *
 * @param left - The first arm's `signals:` line.
 * @param right - The second arm's.
 * @param fields - The field names this pair is allowed to differ in, in any order.
 * @returns The differing tokens, for the report.
 * @throws When the lines differ in a field outside `fields`, or in a different number of them.
 */
export function assertFieldsDiffer(
  left: string,
  right: string,
  fields: readonly string[],
): readonly { readonly left: string; readonly right: string }[] {
  const a = left.split(/\s+/);
  const b = right.split(/\s+/);
  if (a.length !== b.length) {
    throw new Error(
      `containment-scale-ab: the arms' configuration lines carry ${a.length} and ${b.length} fields — ` +
        `the runs are not one configuration apart`,
    );
  }
  const differing = a
    .map((token, index) => ({ left: token, right: b[index]! }))
    .filter((entry) => entry.left !== entry.right);
  if (differing.length !== fields.length) {
    throw new Error(
      `containment-scale-ab: the arms differ in ${differing.length} fields (${differing
        .map((entry) => entry.left.split('=')[0])
        .join(', ')}) where this pair is allowed ${fields.join(' + ')}`,
    );
  }
  for (const entry of differing) {
    const field = entry.left.split('=')[0]!;
    if (!fields.includes(field)) {
      throw new Error(
        `containment-scale-ab: the arms differ in ${field}, which is not this pair's axis`,
      );
    }
  }
  return differing;
}

/** One comparison between two of the three arms. */
export interface ScaleAbComparison {
  /** Which two arms, as `left→right`. */
  readonly label: string;
  /** What moved between them. */
  readonly fields: readonly string[];
  /** The paired per-cell table. */
  readonly rows: readonly ArmDiffRow[];
}

/** What one run of the experiment reports. */
export interface ScaleAbReport {
  /** The three configuration lines, as the arms printed them. */
  readonly lines: Readonly<Record<ScaleAbArmName, string>>;
  /** The three pairwise comparisons: band→no-band (drift), band→absolute (the axis), no-band→absolute (the total). */
  readonly comparisons: readonly ScaleAbComparison[];
}

/** What {@link runScaleAb} needs from its caller, so a test can run it without a corpus. */
export interface ScaleAbInput {
  readonly arms: readonly [ScaleAbArm, ScaleAbArm, ScaleAbArm];
  /** Executes one arm and returns its console transcript; must throw when the arm fails. */
  readonly run: (arm: RunnableArm) => string;
  /** Writes a transcript to its artifact path, so the configuration line is kept beside the dumps. */
  readonly write: (path: string, text: string) => void;
  /** Reads a text artifact — the term dumps, and nothing else. */
  readonly read: (path: string) => string;
}

/**
 * Run all three arms and pair them.
 *
 * The first comparison is a DRIFT CHECK as much as a reading: `band` is the configuration iteration 458 measured
 * at 345 → 338, so a run whose band column is not that number has moved for a reason outside this experiment, and
 * the other two columns would be read against a baseline nobody declared.
 *
 * @param input - The arms and the three effects.
 * @returns The three lines and the three comparisons.
 * @throws When an arm's transcript has no configuration line, when a pair differs in a field that is not its
 *   axis, or when two dumps do not carry the same cases (`arm-diff` throws and names the case).
 */
export function runScaleAb(input: ScaleAbInput): ScaleAbReport {
  const transcripts = input.arms.map((arm) => {
    const text = input.run(arm);
    input.write(arm.results, text);
    return text;
  });
  const [noband, band, absolute] = input.arms;
  const lines = {
    noband: configurationLine(transcripts[0]!),
    band: configurationLine(transcripts[1]!),
    absolute: configurationLine(transcripts[2]!),
  };
  // The band pair keeps the ORIGINAL guard rather than a re-spelling of it: the experiment that produced §9's
  // numbers used it, and a second expression of "these two are one band apart" could accept a pair that one would
  // not.
  assertBandOnlyDifference(lines.noband, lines.band);
  assertFieldsDiffer(lines.band, lines.absolute, ['containmentScale']);
  assertFieldsDiffer(lines.noband, lines.absolute, ['containmentScale', 'containmentExcursions']);

  const table = (left: ScaleAbArm, right: ScaleAbArm): readonly ArmDiffRow[] =>
    diffArms(
      parseTermsDump(input.read(left.terms)),
      parseTermsDump(input.read(right.terms)),
      corpusCellOf,
    );

  return {
    lines,
    comparisons: [
      { label: 'band → no band', fields: ['containmentExcursions'], rows: table(noband, band) },
      { label: 'absolute → band', fields: ['containmentScale'], rows: table(band, absolute) },
      {
        label: 'absolute → no band',
        fields: ['containmentExcursions', 'containmentScale'],
        rows: table(noband, absolute),
      },
    ],
  };
}

/**
 * The report, as the console prints it and the artifact keeps.
 *
 * The three configuration lines come FIRST and in full, then the three tables with their own headings: a reader
 * who takes a table without its heading is taking a delta without the pair of configurations it is a delta of.
 *
 * @param report - The readings.
 * @returns The block of text.
 */
export function formatScaleAbReport(report: ScaleAbReport): string {
  const blocks = report.comparisons.map((one) =>
    [`### ${one.label} (${one.fields.join(' + ')})`, '', formatArmDiff(one.rows)].join('\n'),
  );
  return [
    `noband:   ${report.lines.noband}`,
    `band:     ${report.lines.band}`,
    `absolute: ${report.lines.absolute}`,
    '',
    ...blocks,
  ].join('\n');
}
