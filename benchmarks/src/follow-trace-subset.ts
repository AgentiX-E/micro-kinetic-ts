/**
 * The 500-case Follow-the-Trace subset: the vendored case list, its hash pin, and the subset reading.
 *
 * ## Why the list is data with a pin
 *
 * The 500-case numbers this repository records beside its 1 422-case panel are readings over the
 * case sample of the *Follow the Trace* replication package (Zenodo record 23114933,
 * `part1-code.zip` member `follow-the-trace/data/rcabench/cases_500.txt`). Until a previous revision that
 * file was cited by documentation and absent from the repository (the closed-axes-register benchmark note
 * The earlier record); a subset named by a list nobody can hash is not a reproduction. The bytes are vendored at
 * `data/rcabench/cases_500.txt` and this module refuses any file whose SHA-256 is not the pinned
 * digest, whose line count is not 500, or that repeats a case id.
 *
 * ## The judgement is the per-case file's, not a second one
 *
 * A reading is a function of the recorded verdict rows (`datapack`, `accepted`, `ranked`), exactly
 * the row `fse26-per-case.ts` writes, filtered to the 500 cases. A case in the list with no row is
 * reported as `missing` rather than skipped silently: a reading over 499 of the 500 is a reading
 * about a different population.
 *
 * @module benchmarks/follow-trace-subset
 */

import { createHash } from 'node:crypto';

/** How many cases the Follow-the-Trace sample names. */
export const FOLLOW_TRACE_CASE_COUNT = 500;

/** SHA-256 of the vendored `data/rcabench/cases_500.txt` (uncompressed member bytes, verbatim). */
export const FOLLOW_TRACE_LIST_SHA256 =
  '6ea41f4242b276aa4e63ce25cf02921877e12d1de80ea975307db57f4e8ff547';

/** One recorded verdict row: what the run answered and what the corpus accepted. */
export interface VerdictRow {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
}

/** The subset reading: how many of the listed cases were scored, and the three cut counts. */
export interface FollowTraceReading {
  /** How many cases the list names. */
  readonly cases: number;
  /** How many of them had a verdict row. */
  readonly scored: number;
  /** Top@1: the accepted set meets the first ranked candidate. */
  readonly top1: number;
  /** Top@3: the accepted set meets the first three. */
  readonly top3: number;
  /** Top@5: the accepted set meets the first five. */
  readonly top5: number;
  /** Listed cases with no verdict row, in list order. */
  readonly missing: readonly string[];
}

/** SHA-256 of a UTF-8 string, lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Parse the case list: one id per line, 500 distinct ids.
 *
 * Blank lines (including a trailing newline) are ignored; any other count, a repeated id or a file
 * of the wrong size is refused rather than trimmed to something runnable.
 */
export function parseFollowTraceCases(text: string): readonly string[] {
  const cases = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (cases.length !== FOLLOW_TRACE_CASE_COUNT) {
    throw new Error(
      `the Follow-the-Trace list has ${cases.length} cases, expected ${FOLLOW_TRACE_CASE_COUNT}`,
    );
  }
  const seen = new Set<string>();
  for (const one of cases) {
    if (seen.has(one)) throw new Error(`the Follow-the-Trace list repeats ${one}`);
    seen.add(one);
  }
  return cases;
}

/** Verify the pinned digest and parse the list. */
export function verifyFollowTraceList(text: string): readonly string[] {
  const digest = sha256Hex(text);
  if (digest !== FOLLOW_TRACE_LIST_SHA256) {
    throw new Error(
      `the Follow-the-Trace list hashes ${digest}, expected ${FOLLOW_TRACE_LIST_SHA256}`,
    );
  }
  return parseFollowTraceCases(text);
}

/** Whether the accepted set meets the first `cut` ranked candidates. */
function meetsCut(row: VerdictRow, cut: number): boolean {
  return row.ranked.slice(0, cut).some((one) => row.accepted.includes(one));
}

/**
 * Read the subset over recorded verdict rows.
 *
 * Rows outside the list are ignored (the panel it was cut from holds 1 422); a listed case with no
 * row is reported in `missing` and not counted in `scored`.
 */
export function followTraceReading(
  rows: readonly VerdictRow[],
  cases: readonly string[],
): FollowTraceReading {
  const byCase = new Map<string, VerdictRow>();
  for (const row of rows) byCase.set(row.datapack, row);
  let scored = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  const missing: string[] = [];
  for (const one of cases) {
    const row = byCase.get(one);
    if (row === undefined) {
      missing.push(one);
      continue;
    }
    scored += 1;
    if (meetsCut(row, 1)) top1 += 1;
    if (meetsCut(row, 3)) top3 += 1;
    if (meetsCut(row, 5)) top5 += 1;
  }
  return { cases: cases.length, scored, top1, top3, top5, missing };
}
