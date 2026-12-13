/**
 * What one arm has that the other does not, case by case, on two dumps of the same corpus.
 *
 * ## The question
 *
 * An A/B is only an A/B if the two runs differ in exactly one thing. This repository dispatches the treated and
 * the control arm as two `workflow_dispatch` inputs over the same commit and the same corpus, so every case is a
 * PAIRED observation: the same telemetry, the same truth, two knobs. The published cell accuracies are then two
 * marginal sums, and a difference between them can be assembled from four kinds of case — correct twice, gained,
 * lost, correct never — that a pair of percentages cannot show.
 *
 * That decomposition is the whole instrument. A treated arm that moves a cell +6 while gaining 9 and losing 3 is a
 * different finding from one that gains 6 and loses 0, and the aggregate accuracy is identical in both.
 *
 * ## Why the answer is read from the dump and not from the report
 *
 * `benchmarks/src/terms-dump.ts` records every case's candidates in the ENGINE's order, so element 0 is the answer
 * and the truth is checkable without re-running anything. The human-readable `rcaeval-re*-results.txt` prints the
 * failures only, so a diff built from it would have to be built from prose and would silently treat every unprinted
 * case as a pass. The dump is the artifact; the report is a rendering of it.
 *
 * ## The column this instrument exists for
 *
 * A graph edit can help two ways: it can move a node the ranking ALREADY held up the list, or it can put the truth
 * into the candidate set for the first time. Only the second is retrieval, and no accuracy delta can separate them —
 * but reachability can, because both dumps record the candidate set. So every row carries the count of cases the
 * truth was unreachable in (in either arm, plus the count where reachability itself CHANGED), and a row whose
 * `unreach` is not zero has an accuracy delta that is partly a retrieval story, not a ranking one.
 *
 * ## What this module refuses to do
 *
 * It does not say which mechanism inside an arm moved a case. The knob is a black box by construction: the diff
 * prices the knob, and attributing the move to one of the mechanisms behind it is the next experiment's job.
 * It also refuses to diff two populations: a case id present in one dump and absent from the other throws, because
 * a paired test with an unpaired case is not paired, and dropping the case would shrink the population silently. The
 * same refusal covers a case that appears TWICE in one arm — a directory holding two dumps pairs a case with another
 * reading of itself, and the difference between two suites would be reported as the effect of the knob.
 *
 * @module benchmarks/arm-diff
 */

import type { PassLedgerInput } from './pass-ledger.js';

/** One cell's paired reading. */
export interface ArmDiffRow {
  /** The cell, spelled by `corpusCellOf` in `pass-ledger.ts` so both instruments name a cell identically. */
  readonly cell: string;
  /** Paired cases. */
  readonly total: number;
  /** Cases the control arm answers correctly. Includes cases whose truth it could not reach. */
  readonly control: number;
  /** Cases the treated arm answers correctly. */
  readonly treated: number;
  /** Correct under both arms. */
  readonly both: number;
  /** Correct only under the treated arm: what the knob GAVE this cell. */
  readonly gained: number;
  /** Correct only under the control arm: what the knob COST this cell. */
  readonly lost: number;
  /** Wrong under both arms, with the truth reachable in both: the part of the error the knob cannot explain. */
  readonly neither: number;
  /**
   * Cases whose acceptable answer is not among the candidates in at least one arm.
   *
   * Excluded from the four-way split: one arm could not have answered, so "gained" or "lost" would be reporting a
   * retrieval difference as a ranking one.
   */
  readonly unreachable: number;
  /** Of `unreachable`, the cases where reachability itself differs between the arms — the knob's retrieval effect. */
  readonly reachChanged: number;
  /** Cases the dump carries no acceptable answer for; counted in `total` and excluded from every count above. */
  readonly unjudged: number;
}

/**
 * Whether a dump row answers its case.
 *
 * @param row - The row, whose candidate order is the engine's answer.
 * @returns Whether the head is an acceptable answer.
 */
function answers(row: PassLedgerInput): boolean {
  const head = row.candidates[0];
  return head !== undefined && row.accepted.includes(head.id);
}

/**
 * Whether the case could be answered from this row's candidate set at all.
 *
 * @param row - The row.
 * @returns Whether an acceptable answer is among the candidates.
 */
function reachable(row: PassLedgerInput): boolean {
  return row.candidates.some((candidate) => row.accepted.includes(candidate.id));
}

/**
 * Pair two arms across a population and split every cell four ways.
 *
 * @param control - The arm with the knob at its shipped position.
 * @param treated - The arm with the knob moved. Must carry the same case ids.
 * @param cellOf - Which cell a case belongs to; `corpusCellOf` is the RCAEval spelling.
 * @returns One row per cell, ordered by cell name so two reports line up line for line — a table ordered by effect
 *   size cannot be compared with the next run's, and comparing runs is what the table is for.
 * @throws When a case id appears in one arm and not the other. The message names the case rather than the count: a
 *   count says the populations differ, a case id says which upload truncated.
 */
export function diffArms(
  control: readonly PassLedgerInput[],
  treated: readonly PassLedgerInput[],
  cellOf: (row: PassLedgerInput) => string,
): ArmDiffRow[] {
  const treatedByCase = new Map<string, PassLedgerInput>();
  for (const row of treated) {
    if (treatedByCase.has(row.datapack)) {
      throw new Error(`arm-diff: the treated arm carries ${row.datapack} twice`);
    }
    treatedByCase.set(row.datapack, row);
  }
  const seen = new Set<string>();
  const byCell = new Map<string, ArmDiffRow>();

  for (const left of control) {
    // A case twice in ONE arm is a directory holding two dumps, and pairing a case with itself or with a different
    // reading of itself is not a paired observation. Caught here because the alternative is a diff that reports a
    // difference between two suites as the effect of a knob.
    if (seen.has(left.datapack)) {
      throw new Error(`arm-diff: the control arm carries ${left.datapack} twice`);
    }
    const right = treatedByCase.get(left.datapack);
    if (right === undefined) {
      throw new Error(
        `arm-diff: ${left.datapack} is in the control arm and not in the treated arm`,
      );
    }
    seen.add(left.datapack);

    // The truth is not the knob. Two dumps of one corpus that disagree about which answers are acceptable are two
    // different corpora, and a diff between them would be reporting the corpus's edit as the arm's effect.
    if (left.accepted.join('\u0000') !== right.accepted.join('\u0000')) {
      throw new Error(
        `arm-diff: ${left.datapack} has acceptable answers [${left.accepted.join(', ')}] in the control arm and` +
          ` [${right.accepted.join(', ')}] in the treated arm`,
      );
    }

    const cell = cellOf(left);
    const current = byCell.get(cell) ?? {
      cell,
      total: 0,
      control: 0,
      treated: 0,
      both: 0,
      gained: 0,
      lost: 0,
      neither: 0,
      unreachable: 0,
      reachChanged: 0,
      unjudged: 0,
    };

    // No acceptable answer: nothing was asked, so neither arm can be right or wrong. Counted and excluded, as in
    // `pass-ledger.ts`, rather than folded into `unreachable` — that column is about the candidate set, not the truth.
    if (left.accepted.length === 0) {
      byCell.set(cell, { ...current, total: current.total + 1, unjudged: current.unjudged + 1 });
      continue;
    }

    const c = answers(left);
    const t = answers(right);
    const rc = reachable(left);
    const rt = reachable(right);
    const comparable = rc && rt;

    byCell.set(cell, {
      cell,
      total: current.total + 1,
      control: current.control + (c ? 1 : 0),
      treated: current.treated + (t ? 1 : 0),
      both: current.both + (comparable && c && t ? 1 : 0),
      gained: current.gained + (comparable && !c && t ? 1 : 0),
      lost: current.lost + (comparable && c && !t ? 1 : 0),
      neither: current.neither + (comparable && !c && !t ? 1 : 0),
      unreachable: current.unreachable + (comparable ? 0 : 1),
      reachChanged: current.reachChanged + (rc === rt ? 0 : 1),
      unjudged: current.unjudged,
    });
  }

  for (const row of treated) {
    if (!seen.has(row.datapack)) {
      throw new Error(`arm-diff: ${row.datapack} is in the treated arm and not in the control arm`);
    }
  }

  // Default sort, deliberately: it is UTF-16 code-unit order, which is the same on every host and needs no
  // comparator — and the nine RCAEval cells spell themselves in the order the published tables print them.
  return [...byCell.keys()].sort().map((cell) => byCell.get(cell)!);
}

/** Column headings, in reading order. The widths beside them are the formatter's only layout table. */
const HEADER = [
  'cell',
  'n',
  'ctl',
  'trt',
  'delta',
  'both',
  'gave',
  'cost',
  'net',
  'neither',
  'unreach',
  'reachChg',
  'unj',
] as const;

/** Width of each column, position for position with {@link HEADER}. The first is padded right, the rest left. */
const WIDTHS = [22, 5, 5, 5, 6, 5, 5, 5, 5, 8, 8, 8, 4] as const;

/**
 * A count with the sign its direction carries.
 *
 * `+0` is deliberately not printed as `-0` or `0`: a delta of zero and a delta of nothing are the same reading, and
 * a sign column that changes shape at zero makes two reports harder to diff than they have to be.
 *
 * @param value - The count.
 * @returns The count with a leading `+` when it is not negative.
 */
function signed(value: number): string {
  return `${value >= 0 ? '+' : ''}${value}`;
}

/**
 * One row of the report, laid out by {@link WIDTHS} so the header, the cells and the total cannot drift apart.
 *
 * @param cells - The row's cells, position for position with {@link HEADER}.
 * @returns The row as a line.
 */
function line(cells: readonly string[]): string {
  return cells
    .map((cell, index) => (index === 0 ? cell.padEnd(WIDTHS[0]) : cell.padStart(WIDTHS[index]!)))
    .join(' ');
}

/**
 * Render the diff as a fixed-width report.
 *
 * The `net` column is signed because its sign is the finding, and `unreach`/`reachChg` are always printed because a
 * row whose truth was unreachable in one arm cannot be read as a ranking result — a column that appears only when it
 * is non-zero is a column nobody learns to look for.
 *
 * @param rows - The diff.
 * @returns A report ending with the population total and both accuracies.
 */
export function formatArmDiff(rows: readonly ArmDiffRow[]): string {
  const sum = (pick: (row: ArmDiffRow) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0);
  const control = sum((row) => row.control);
  const treated = sum((row) => row.treated);
  const total = sum((row) => row.total);
  const gained = sum((row) => row.gained);
  const lost = sum((row) => row.lost);
  const net = gained - lost;

  const body = rows.map((row) =>
    line([
      row.cell,
      String(row.total),
      String(row.control),
      String(row.treated),
      signed(row.treated - row.control),
      String(row.both),
      String(row.gained),
      String(row.lost),
      signed(row.gained - row.lost),
      String(row.neither),
      String(row.unreachable),
      String(row.reachChanged),
      String(row.unjudged),
    ]),
  );

  const total_ = line([
    '\u2014 total',
    String(total),
    String(control),
    String(treated),
    signed(treated - control),
    String(sum((row) => row.both)),
    String(gained),
    String(lost),
    signed(net),
    String(sum((row) => row.neither)),
    String(sum((row) => row.unreachable)),
    String(sum((row) => row.reachChanged)),
    String(sum((row) => row.unjudged)),
  ]);

  // A population of nothing has no percentage. Printing `0.00%` there would be a claim about an empty set, and
  // printing `NaN` would be a division the reader has to notice.
  const percent = (count: number): string =>
    total === 0 ? '\u2014' : `${((count / total) * 100).toFixed(2)}%`;
  const reading =
    `control ${percent(control)} (${control}/${total})  treated ${percent(treated)} (${treated}/${total})` +
    `  net ${signed(net)} cases  (gained ${gained}, lost ${lost})`;

  return [line(HEADER), ...body, total_, reading].join('\n');
}
