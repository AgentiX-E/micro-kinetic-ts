/**
 * The four-arm A/B for the containment pass's SOURCE SCREEN, as an instrument rather than as YAML.
 *
 * ## The question
 *
 * The pass inverts an adjacent caller/callee pair when the callee's latency excursion is the larger one. Iteration
 * 460 compared the same pairs in the channel's own units and moved one case: on RE1 the eleven demotions it takes
 * include **seven that survive both units** — `checkoutservice_mem_4`, `ts-order-service_cpu_3/5`,
 * `ts-train-service_disk_2` and `ts-travel-service_disk_2/4/5` — where the callee's departure is larger in
 * milliseconds as well. No comparison of those two numbers can refuse them, so the question is not how far the
 * callee moved but whether it moved **on its own account** (the cell-band benchmark note closing paragraph).
 *
 * `--containment-source-screen callee` asks exactly that: a pair that has qualified on latency is additionally
 * required to have left a reading on one of the CALLEE's own channels — a channel that measures what it spent or
 * what its own interfaces failed, excluding what it was seen to deliver (`latency`) and what it was handed
 * (`workload`). A callee further out on latency with nothing of its own moved is a CARRIER: the delay arrived at
 * it.
 *
 * ## The four arms, and why the screen is not a replacement
 *
 * A screen can only REFUSE an inversion, so it composes with the comparator instead of replacing it, and the arms
 * that price it are:
 *
 * | arm        | band | comparator | screen | what it prices                                   |
 * | ---------- | ---- | ---------- | ------ | ------------------------------------------------ |
 * | `noband`   | —    | shipped    | off    | the published configuration (drift check, 345)   |
 * | `band`     | yes  | shipped    | off    | the pass's shipped reading (the earlier record/The earlier record, 338)         |
 * | `screen`   | yes  | shipped    | callee | the screen alone, on the comparator that ships   |
 * | `absolute` | yes  | absolute   | callee | the two corrections composed — the arm to ship   |
 *
 * ## The guards
 *
 * Each pair is refused unless its two configuration lines differ in exactly the field that pair is about:
 * `containmentExcursions` for the band pair, `containmentSourceScreen` for the screen pair, `containmentScale` for
 * the composed pair, and all three for the total. A weight that drifts in any arm makes the tables uninterpretable
 * and the report is never produced.
 *
 * @module benchmarks/containment-source-ab
 */

import type { ArmDiffRow } from './arm-diff.js';
import { diffArms, formatArmDiff } from './arm-diff.js';
import {
  assertBandOnlyDifference,
  assertFieldsDiffer,
  configurationLine,
  type RunnableArm,
} from './band-ab.js';
import {
  formatPairCensus,
  pairCensusOf,
  pairDivergence,
  parsePairDump,
  type PairCensus,
  type PairDivergence,
} from './containment-pair-study.js';
import { corpusCellOf } from './pass-ledger.js';
import { parseTermsDump } from './terms-dump.js';

/** The four configurations this experiment separates. */
export type SourceAbArmName = 'noband' | 'band' | 'screen' | 'absolute';

/** One arm: what it runs, and where its three artifacts go. */
export interface SourceAbArm {
  /** Which arm this is. The names are the report's four column headings. */
  readonly name: SourceAbArmName;
  /** Arguments for `run-rcaeval.ts`, after the script name. */
  readonly args: readonly string[];
  /** The run's console transcript, which carries the configuration line. */
  readonly results: string;
  /** The per-candidate term dump, which the diffs are read from. */
  readonly terms: string;
  /** The per-case loss census, kept so a losing cell can be explained without a second dispatch. */
  readonly census: string;
  /** The containment sweep's pair census — what the pass decided, and what the callee's own channels said. */
  readonly pairs: string;
}

/**
 * The four arms.
 *
 * `noband` passes neither containment flag, so it is the configuration every published artifact was taken in —
 * spelled by omission rather than by an explicit default, so a change to either default cannot silently make it
 * stop being the control. `band` adds the band and keeps the shipped reading; `screen` adds the screen beside it;
 * `absolute` adds the common unit as well, because the screen bounds the inversions and the unit decides which of
 * them the pass makes.
 *
 * @param suite - The suite to measure, `re1` by default at the call site.
 * @returns The four arms, in the order the report prints them.
 */
export function sourceAbArms(
  suite: string,
): readonly [SourceAbArm, SourceAbArm, SourceAbArm, SourceAbArm] {
  const arm = (name: SourceAbArmName, flags: readonly string[]): SourceAbArm => {
    const stem = `rcaeval-${suite}-src${name}`;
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
        // The pass's PAIR census, on every arm including the two whose screen is `off`: the arm's switch decides
        // whether the pass CONSULTS the own-channel map, and the artifact records what the map said either way —
        // which is the only way a silent arm can be told from an arm that refused nothing because it had no
        // evidence. Carried by all four so the reading is one file per configuration rather than a diagnosis of
        // whichever arm happened to run with the flag.
        '--containment-pairs',
        `${stem}-pairs.jsonl`,
      ],
      results: `${stem}-results.txt`,
      terms: `${stem}.ndjson`,
      census: `${stem}-census.jsonl`,
      pairs: `${stem}-pairs.jsonl`,
    };
  };
  return [
    arm('noband', []),
    arm('band', ['--fault-free-band', 'corpus']),
    arm('screen', ['--fault-free-band', 'corpus', '--containment-source-screen', 'callee']),
    arm('absolute', [
      '--fault-free-band',
      'corpus',
      '--containment-scale',
      'absolute',
      '--containment-source-screen',
      'callee',
    ]),
  ];
}

/** One comparison between two of the four arms. */
export interface SourceAbComparison {
  /** Which two arms, as `left→right`. */
  readonly label: string;
  /** What moved between them. */
  readonly fields: readonly string[];
  /** The paired per-cell table. */
  readonly rows: readonly ArmDiffRow[];
}

/** What one run of the experiment reports. */
export interface SourceAbReport {
  /** The four configuration lines, as the arms printed them. */
  readonly lines: Readonly<Record<SourceAbArmName, string>>;
  /** The four pairwise comparisons: the drift check, the screen, the unit, and the two corrections together. */
  readonly comparisons: readonly SourceAbComparison[];
  /**
   * What each arm's pair census counted.
   *
   * Read from the arm's own `-pairs.jsonl`, so the reading the screen exists to produce — how many inversions had a
   * callee that spent nothing it could measure — is in the transcript rather than in an artifact somebody has to
   * download and count. Every arm is printed, including the two whose screen is `off`: the control's
   * quiet-callee inversions are the population the screen may refuse, and printing them only on the screened arm
   * would make the price of the screen unreadable.
   */
  readonly censuses: Readonly<Record<SourceAbArmName, PairCensus>>;
  /** The control's walk compared with each screened arm's, case by case. */
  readonly divergence: Readonly<Record<'screen' | 'absolute', PairDivergence>>;
}

/** What {@link runSourceAb} needs from its caller, so a test can run it without a corpus. */
export interface SourceAbInput {
  readonly arms: readonly [SourceAbArm, SourceAbArm, SourceAbArm, SourceAbArm];
  /** Executes one arm and returns its console transcript; must throw when the arm fails. */
  readonly run: (arm: RunnableArm) => string;
  /** Writes a transcript to its artifact path, so the configuration line is kept beside the dumps. */
  readonly write: (path: string, text: string) => void;
  /**
   * Reads a text artifact: the term dumps and the pair censuses, and nothing else.
   *
   * Two kinds rather than one, and both are TEXT the arms wrote — a boundary that grew an artifact kind is exactly
   * where a dispatch becomes the first reader, so the census is read through this effect rather than through a
   * second `readFileSync` in the entry point.
   */
  readonly read: (path: string) => string;
}

/**
 * Run all four arms and pair them.
 *
 * The first comparison is a DRIFT CHECK as much as a reading: `band` is the configuration a previous revision measured
 * at 345 → 338, so a run whose band column is not that number has moved for a reason outside this experiment, and
 * the three columns after it would be read against a baseline nobody declared.
 *
 * @param input - The arms and the three effects.
 * @returns The four lines and the four comparisons.
 * @throws When an arm's transcript has no configuration line, when a pair differs in a field that is not its
 *   axis, or when two dumps do not carry the same cases (`arm-diff` throws and names the case).
 */
export function runSourceAb(input: SourceAbInput): SourceAbReport {
  const transcripts = input.arms.map((arm) => {
    const text = input.run(arm);
    input.write(arm.results, text);
    return text;
  });
  const [noband, band, screen, absolute] = input.arms;
  const lines = {
    noband: configurationLine(transcripts[0]!),
    band: configurationLine(transcripts[1]!),
    screen: configurationLine(transcripts[2]!),
    absolute: configurationLine(transcripts[3]!),
  };
  // The band pair keeps the ORIGINAL guard rather than a re-spelling of it: the experiment that produced the earlier record's
  // numbers used it, and a second expression of "these two are one band apart" could accept a pair that one would
  // not.
  assertBandOnlyDifference(lines.noband, lines.band);
  assertFieldsDiffer(lines.band, lines.screen, ['containmentSourceScreen']);
  assertFieldsDiffer(lines.screen, lines.absolute, ['containmentScale']);
  assertFieldsDiffer(lines.noband, lines.absolute, [
    'containmentExcursions',
    'containmentScale',
    'containmentSourceScreen',
  ]);

  const table = (left: SourceAbArm, right: SourceAbArm): readonly ArmDiffRow[] =>
    diffArms(
      parseTermsDump(input.read(left.terms)),
      parseTermsDump(input.read(right.terms)),
      corpusCellOf,
    );

  // The census is read from each arm's own file rather than reconstructed from the term dumps, because the term
  // dump records what the ranking became and the census records what the pass decided — the second cannot be
  // recovered from the first, which is why the file exists at all.
  const censusFile = (arm: SourceAbArm) => parsePairDump(input.read(arm.pairs), arm.pairs);
  const casesOf = {
    noband: censusFile(noband),
    band: censusFile(band),
    screen: censusFile(screen),
    absolute: censusFile(absolute),
  } as const;
  const censuses = {
    noband: pairCensusOf(casesOf.noband),
    band: pairCensusOf(casesOf.band),
    screen: pairCensusOf(casesOf.screen),
    absolute: pairCensusOf(casesOf.absolute),
  };

  return {
    lines,
    comparisons: [
      { label: 'band → no band', fields: ['containmentExcursions'], rows: table(noband, band) },
      {
        label: 'screen → band',
        fields: ['containmentSourceScreen'],
        rows: table(band, screen),
      },
      {
        label: 'absolute → band + screen',
        fields: ['containmentScale'],
        rows: table(screen, absolute),
      },
      {
        label: 'absolute → no band',
        fields: ['containmentExcursions', 'containmentScale', 'containmentSourceScreen'],
        rows: table(noband, absolute),
      },
    ],
    censuses,
    divergence: {
      screen: pairDivergence(casesOf.band, casesOf.screen),
      absolute: pairDivergence(casesOf.band, casesOf.absolute),
    },
  };
}

/**
 * The report, as the console prints it and the artifact keeps.
 *
 * The four configuration lines come FIRST and in full, then the four tables with their own headings: a reader who
 * takes a table without its heading is taking a delta without the pair of configurations it is a delta of. The four
 * pair censuses follow the tables, because they answer a different question — not "which cells moved" but "what did
 * the pass do, and how much of it did the screen refuse" — and the two are read together: a screen that refused
 * nought and a screen that refused forty look identical from the cells alone when the refusals did not change a
 * head.
 *
 * @param report - The readings.
 * @returns The block of text.
 */
export function formatSourceAbReport(report: SourceAbReport): string {
  const blocks = report.comparisons.map((one) =>
    [`### ${one.label} (${one.fields.join(' + ')})`, '', formatArmDiff(one.rows)].join('\n'),
  );
  const censuses = (['noband', 'band', 'screen', 'absolute'] as const).map((name) =>
    formatPairCensus(name, report.censuses[name]),
  );
  const divergence = (['screen', 'absolute'] as const).map((name) => {
    const one = report.divergence[name];
    // `diverged` is not a defect count: a refusal leaves the pair in place, so the screened arm's next comparison
    // is a different pair. It is printed as a reading of how far the walk left the control's path.
    return (
      `band vs ${name}: quiet-callee inversions ${one.bandQuiet} · ` +
      `refused ${one.screenRefused} · cases diverged ${one.divergedCases} · ` +
      `only-band ${one.onlyInBand} · only-${name} ${one.onlyInScreen}`
    );
  });
  return [
    `noband:   ${report.lines.noband}`,
    `band:     ${report.lines.band}`,
    `screen:   ${report.lines.screen}`,
    `absolute: ${report.lines.absolute}`,
    '',
    ...blocks,
    '',
    '### pair census',
    '',
    ...censuses.flatMap((block) => [block, '']),
    '### screening price',
    '',
    ...divergence,
  ].join('\n');
}
