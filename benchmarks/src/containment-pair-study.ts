/**
 * What the four pair census files of the source A/B say — read as a table rather than by eye.
 *
 * ## Why a reader, and not four numbers in a commit message
 *
 * `--containment-pairs` writes one row per case: the sweep's configuration, then one entry per adjacent pair with its
 * decision, the two excursions and the two own-channel surprises. The dispatch that produced those files answered
 * nothing on its own — the file is four hundred lines of JSONL — and the reading the arm was run for is a COUNT: how
 * many pairs the screen refused, how many inversions had a callee whose own channels were measured and quiet, and
 * how many cases the corpus could not price at all. Counting by hand is how the previous iteration's finding was
 * lost, so the counts are here, beside the artifact, and a test holds them.
 *
 * ## What the tallies are, and what they are not
 *
 * Not accuracies: the census carries no accepted answer and no fault label, which is deliberate — an arm must not
 * condition on the answer it is graded by. What it carries is the pass's own reasoning, so the arithmetic below is
 * about the RULE and never about the ranking's quality. The ranking question is answered by `arm-diff` on the same
 * arms' term dumps, and the two are joined on `datapack`.
 *
 * ## The one number that needs its three states
 *
 * `quietInversions` counts inversions whose callee's own channels were MEASURED and quiet (`lowerOwn === 0`). A
 * callee the profile could not price is absent from the row and is not counted: it is not evidence of quiet, and
 * counting it would make the screen look like it had refused pairs it never saw. That distinction is the whole
 * reason the census was built, so it is kept in the tally rather than folded into a denominator.
 *
 * @module benchmarks/containment-pair-study
 */

import {
  CONTAINMENT_DECISIONS,
  isContainmentDecision,
  type ContainmentDecision,
} from '../../packages/tree/src/index.js';

/** One adjacent pair as the census wrote it. */
export interface PairCensusRow {
  readonly upper: string;
  readonly lower: string;
  readonly decision: ContainmentDecision;
  readonly upperOwn?: number | undefined;
  readonly lowerOwn?: number | undefined;
}

/** One case as the census wrote it. */
export interface PairCensusCase {
  readonly datapack: string;
  readonly empty?: 'no-band' | 'no-edge-pair' | undefined;
  readonly pairs: readonly PairCensusRow[];
}

/** What one arm's census file says, counted. */
export interface PairCensus {
  /** Cases the file carried, including the ones that examined no pair. */
  readonly cases: number;
  /** Cases whose run had no fault-free profile, so the pass was silent for the published reason. */
  readonly noBand: number;
  /** Cases where the profile spoke and no adjacent pair carried a call edge. */
  readonly noEdgePair: number;
  /** Pairs examined across the file. */
  readonly pairs: number;
  /** One count per decision, in {@link CONTAINMENT_DECISIONS} order. */
  readonly byDecision: Readonly<Record<ContainmentDecision, number>>;
  /**
   * The callee's own-channel state at every examined pair.
   *
   * `quiet` is measured-and-zero, `moved` is measured-and-positive, `absent` is not-measured. Three fields rather
   * than one number with a denominator, because a reader who conflated the last two would report the screen as
   * silent on evidence it never had.
   */
  readonly ownStates: {
    readonly moved: number;
    readonly quiet: number;
    readonly absent: number;
  };
  /** Pairs that moved the order: `inverted`, `record-silent` and `excursion-licensed`. */
  readonly inversions: number;
  /** Of those, the ones whose callee spent nothing it could measure — the pairs a source screen refuses. */
  readonly quietInversions: number;
}

/** Decisions that changed the order. */
const INVERSIONS: ReadonlySet<ContainmentDecision> = new Set([
  'inverted',
  'record-silent',
  'excursion-licensed',
]);

/** Refuse a value that is not one of the two emptiness reasons. */
function emptyAt(
  value: unknown,
  source: string,
  line: number,
): 'no-band' | 'no-edge-pair' | undefined {
  if (value === undefined) return undefined;
  if (value === 'no-band' || value === 'no-edge-pair') return value;
  throw new Error(`${source}:${line} carries an unknown emptiness reason: ${String(value)}`);
}

/** Refuse a value that is not a service name. */
function nameAt(value: unknown, field: string, source: string, line: number): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${source}:${line} carries no ${field}`);
  }
  return value;
}

/** Read a number that may be absent, refusing a present non-number. */
function numberAt(value: unknown, field: string, source: string, line: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${source}:${line} carries a non-finite ${field}: ${String(value)}`);
  }
  return value;
}

/** Read one pair row. */
function pairAt(value: unknown, source: string, line: number): PairCensusRow {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`${source}:${line} carries a pair that is not an object`);
  }
  const row = value as Record<string, unknown>;
  // The vocabulary is the ENGINE's, imported rather than re-spelled. This check was written out longhand first,
  // which made it the tenth copy of a list that iteration 461 already had to repair in nine places.
  const decision = row.decision;
  if (!isContainmentDecision(decision)) {
    throw new Error(
      `${source}:${line} carries a decision the engine cannot emit: ${String(decision)}`,
    );
  }
  const upperOwn = numberAt(row.upperOwn, 'upperOwn', source, line);
  const lowerOwn = numberAt(row.lowerOwn, 'lowerOwn', source, line);
  return {
    upper: nameAt(row.upper, 'upper', source, line),
    lower: nameAt(row.lower, 'lower', source, line),
    decision,
    ...(upperOwn === undefined ? {} : { upperOwn }),
    ...(lowerOwn === undefined ? {} : { lowerOwn }),
  };
}

/**
 * Read a census file.
 *
 * A malformed line is refused with the file and the line number rather than skipped: this is the artifact the
 * next reading is taken from, so a row that could not be parsed is a row the reading would silently under-count.
 * An EMPTY file is not malformed — it is a run that recorded nothing, which the dump's own truncate-on-construct
 * makes a real state, and the tally reports it as zero cases.
 *
 * @param text - The ndjson, as read.
 * @param source - The path, for the error message.
 * @returns One entry per case, in file order.
 * @throws When a line is not JSON, carries no case name, or carries a decision outside the engine's vocabulary.
 */
export function parsePairDump(text: string, source: string): readonly PairCensusCase[] {
  const cases: PairCensusCase[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]!;
    if (raw.trim() === '') continue;
    const line = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`${source}:${line} is not JSON`);
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error(`${source}:${line} is not an object`);
    }
    const row = parsed as Record<string, unknown>;
    const datapack = row.datapack;
    if (typeof datapack !== 'string' || datapack === '') {
      throw new Error(`${source}:${line} carries no datapack to join on`);
    }
    if (!Array.isArray(row.pairs)) {
      throw new Error(`${source}:${line} carries no pairs array`);
    }
    const pairs = row.pairs.map((one) => pairAt(one, source, line));
    const empty = emptyAt(row.empty, source, line);
    cases.push({ datapack, ...(empty === undefined ? {} : { empty }), pairs });
  }
  return cases;
}

/**
 * Count one census.
 *
 * @param cases - The parsed file.
 * @returns The tallies.
 */
export function pairCensusOf(cases: readonly PairCensusCase[]): PairCensus {
  const byDecision = Object.fromEntries(
    CONTAINMENT_DECISIONS.map((decision) => [decision, 0]),
  ) as Record<ContainmentDecision, number>;
  let noBand = 0;
  let noEdgePair = 0;
  let pairs = 0;
  let inversions = 0;
  let quietInversions = 0;
  let quiet = 0;
  let moved = 0;
  let absent = 0;
  for (const one of cases) {
    if (one.empty === 'no-band') noBand += 1;
    else if (one.empty === 'no-edge-pair') noEdgePair += 1;
    for (const pair of one.pairs) {
      pairs += 1;
      byDecision[pair.decision] += 1;
      if (pair.lowerOwn === undefined) absent += 1;
      else if (pair.lowerOwn === 0) quiet += 1;
      else moved += 1;
      if (INVERSIONS.has(pair.decision)) {
        inversions += 1;
        // Measured-and-quiet only: an unmeasured callee is not evidence that it spent nothing.
        if (pair.lowerOwn === 0) quietInversions += 1;
      }
    }
  }
  return {
    cases: cases.length,
    noBand,
    noEdgePair,
    pairs,
    byDecision,
    ownStates: { moved, quiet, absent },
    inversions,
    quietInversions,
  };
}

/** How far one arm's walk left another's. */
export interface PairDivergence {
  /** The control's quiet-callee inversions, i.e. the pairs the screen may refuse. */
  readonly bandQuiet: number;
  /** The screened arm's recorded refusals. */
  readonly screenRefused: number;
  /**
   * Cases where the two counts differ.
   *
   * Expected to be non-zero, and not an error: a refusal leaves the pair in place, so the next comparison in the
   * screened arm is a different pair from the control's. This is the measure of how far the walk left the
   * control's path, which is the number that makes the arms' rankings comparable rather than merely different.
   */
  readonly divergedCases: number;
  /** Cases one arm examined and the other did not — a corpus mismatch, which makes the pair unreadable. */
  readonly onlyInBand: number;
  readonly onlyInScreen: number;
}

/**
 * Compare two arms' censuses case by case.
 *
 * Totals would be enough if a refusal did not change the pairs examined afterwards. It does, so the comparison is
 * per `datapack`: a case present in one file and not the other is reported rather than absorbed into the totals.
 *
 * @param band - The control's parsed census.
 * @param screen - The screened arm's.
 * @returns The counts, and the per-case disagreement.
 */
export function pairDivergence(
  band: readonly PairCensusCase[],
  screen: readonly PairCensusCase[],
): PairDivergence {
  const quietOf = new Map<string, number>();
  for (const one of band) {
    const quietCount = one.pairs.filter(
      (pair) => INVERSIONS.has(pair.decision) && pair.lowerOwn === 0,
    ).length;
    quietOf.set(one.datapack, quietCount);
  }
  const refusedOf = new Map<string, number>();
  for (const one of screen) {
    refusedOf.set(
      one.datapack,
      one.pairs.filter((pair) => pair.decision === 'carrier-callee').length,
    );
  }
  let divergedCases = 0;
  let onlyInBand = 0;
  for (const [datapack, quietCount] of quietOf) {
    const refused = refusedOf.get(datapack);
    if (refused === undefined) {
      onlyInBand += 1;
      continue;
    }
    if (quietCount !== refused) divergedCases += 1;
  }
  let onlyInScreen = 0;
  for (const datapack of refusedOf.keys()) if (!quietOf.has(datapack)) onlyInScreen += 1;
  return {
    bandQuiet: pairCensusOf(band).quietInversions,
    screenRefused: pairCensusOf(screen).byDecision['carrier-callee'],
    divergedCases,
    onlyInBand,
    onlyInScreen,
  };
}

/**
 * The census as one block of text: the population, the decisions that occurred, and the own-channel states.
 *
 * Only non-zero decisions are printed, so a table cannot be read as if the arm had produced a reason it did not.
 *
 * @param label - The arm's name, as the report prints it.
 * @param census - The tallies.
 * @returns The block, without a trailing newline.
 */
export function formatPairCensus(label: string, census: PairCensus): string {
  const decisions = CONTAINMENT_DECISIONS.filter((decision) => census.byDecision[decision] > 0)
    .map((decision) => `${decision} ${census.byDecision[decision]}`)
    .join(' · ');
  const states = census.ownStates;
  return [
    `### pair census — ${label}`,
    `cases ${census.cases} (no band ${census.noBand} · no edge pair ${census.noEdgePair}) · pairs ${census.pairs}`,
    `decisions     ${decisions === '' ? 'none' : decisions}`,
    `own channels  quiet ${states.quiet} · moved ${states.moved} · absent ${states.absent}`,
    `inversions ${census.inversions} · quiet-callee inversions ${census.quietInversions}`,
  ].join('\n');
}
