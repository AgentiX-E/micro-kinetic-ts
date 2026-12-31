/**
 * The leaderboard result file: one `result.json` per datapack in the schema the official RCABench
 * evaluator reads.
 *
 * ## Why this exists
 *
 * Every number this repository publishes as its answer to the official board is computed by our own
 * `fse26-board-report` over our own five-wide verdict file. The producer's leaderboard
 * (`OperationsPAI/rcabench-leaderboard`, `src/rcabench_leaderboard/evaluation.py`) scores a different
 * artifact: a per-datapack `result.json` whose `answers` are service-level entries with explicit
 * integer ranks, whose ground truth is read from `injection.json` → `ground_truth.service`, and whose
 * `status` distinguishes an answered case from an `algorithm_error`. Comparing our number with theirs
 * before our run produces that artifact is a same-definition claim, not a reading through the
 * producer's own scoring path.
 *
 * This module is the writer for that artifact. It carries the engine's **full** order, not the
 * published five: the evaluator's `MRR` is a reciprocal of the accepted service's position over the
 * whole ranking, so a five-wide file undershoots it by exactly the reciprocal ranks of the cases whose
 * answer sits at rank six or deeper. The five-wide verdict file stays what it is (a reporting width);
 * this file is the full answer in the board's own terms.
 *
 * ## What it does not do
 *
 * It does not compute metrics, does not change the ranking, and does not decide ground truth: the
 * ranking is passed in as the engine's output, and the accepted set is the corpus's own label that
 * the evaluator reads from `injection.json`. A malformed result is refused before any file is
 * written, so a partial or illegal answer cannot reach a scoring harness silently.
 *
 * @module benchmarks/leaderboard-result
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The schema version the official evaluator expects (`schema_version: 1`). */
export const LEADERBOARD_SCHEMA_VERSION = 1;

/** The algorithm label our results files carry. */
export const LEADERBOARD_ALGORITHM = 'aioi-kinetic';

/** One ranked service answer, as the evaluator reads it (`level == "service"` is the only level it scores). */
export interface LeaderboardAnswer {
  readonly level: 'service';
  readonly name: string;
  readonly rank: number;
}

/** The serialized per-case error of an `algorithm_error` result. */
export interface LeaderboardError {
  readonly type: string;
  readonly message: string;
}

/** One datapack's result file. */
export interface LeaderboardResult {
  readonly schema_version: 1;
  readonly algorithm: string;
  readonly datapack: string;
  readonly duration_seconds: number;
  readonly checkpoint_path: string | null;
  readonly status: 'ok' | 'algorithm_error';
  readonly error: LeaderboardError | null;
  readonly answers: readonly LeaderboardAnswer[];
}

/** Inputs to {@link toLeaderboardResult}. */
export interface LeaderboardResultInput {
  /** The corpus's stable id for the case (the datapack directory name). */
  readonly datapack: string;
  /** The engine's ranking over the WHOLE order, best first. */
  readonly ranking: readonly string[];
  /** Wall-clock seconds this case took, as the evaluator records it. */
  readonly durationSeconds: number;
  /** The algorithm label, defaulting to {@link LEADERBOARD_ALGORITHM}. */
  readonly algorithm?: string;
  /** The engine failure, or `null`/absent when the case was answered. */
  readonly error?: LeaderboardError | null;
}

/** The verdict of {@link validateLeaderboardResult}. */
export interface LeaderboardValidation {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Build one result file from the engine's full order.
 *
 * An error result carries no answers: `algorithm_error` is the evaluator's auditable miss, and a
 * ranking beside it would be a partial order reported as an answer.
 */
export function toLeaderboardResult(input: LeaderboardResultInput): LeaderboardResult {
  const error = input.error ?? null;
  return {
    schema_version: LEADERBOARD_SCHEMA_VERSION,
    algorithm: input.algorithm ?? LEADERBOARD_ALGORITHM,
    datapack: input.datapack,
    duration_seconds: input.durationSeconds,
    checkpoint_path: null,
    status: error === null ? 'ok' : 'algorithm_error',
    error,
    answers:
      error === null
        ? input.ranking.map((name, index) => ({ level: 'service' as const, name, rank: index + 1 }))
        : [],
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Serialize a thrown failure into the evaluator's `algorithm_error` record.
 *
 * An `Error` keeps its own name and message; anything else is recorded as `Error` with its string
 * form, so a thrown string still produces a non-empty message the validator accepts.
 */
export function leaderboardError(err: unknown): LeaderboardError {
  if (err instanceof Error) return { type: err.name, message: err.message };
  return { type: 'Error', message: String(err) };
}

/**
 * Check every rule the evaluator's reader and our own artifact contract depend on.
 *
 * All problems are collected rather than thrown on the first, so one call names the whole defect.
 */
export function validateLeaderboardResult(result: LeaderboardResult): LeaderboardValidation {
  const problems: string[] = [];
  if (result.schema_version !== LEADERBOARD_SCHEMA_VERSION)
    problems.push('schema_version must be 1');
  if (!isNonEmptyString(result.datapack)) {
    problems.push('datapack must be a non-empty string');
  } else if (result.datapack.includes('/') || result.datapack.includes('\\')) {
    problems.push('datapack must not contain a path separator');
  } else if (result.datapack === '.' || result.datapack === '..') {
    problems.push('datapack must not be a relative path segment');
  }
  if (!isNonEmptyString(result.algorithm)) problems.push('algorithm must be a non-empty string');
  if (
    typeof result.duration_seconds !== 'number' ||
    !Number.isFinite(result.duration_seconds) ||
    result.duration_seconds < 0
  ) {
    problems.push('duration_seconds must be a finite non-negative number');
  }
  if (result.status !== 'ok' && result.status !== 'algorithm_error') {
    problems.push('status must be ok or algorithm_error');
  } else if (result.status === 'ok') {
    if (result.error !== null) problems.push('an ok result must carry a null error');
  } else if (result.error === null) {
    problems.push('an algorithm_error result must carry an error');
  } else {
    if (!isNonEmptyString(result.error.type))
      problems.push('error.type must be a non-empty string');
    if (!isNonEmptyString(result.error.message)) {
      problems.push('error.message must be a non-empty string');
    }
  }
  if (!Array.isArray(result.answers)) {
    problems.push('answers must be an array');
    return { ok: false, problems };
  }
  const firstIndexByName = new Map<string, number>();
  result.answers.forEach((answer, index) => {
    const label = `answer ${index + 1}`;
    if (answer.level !== 'service') problems.push(`${label} level must be service`);
    if (!isNonEmptyString(answer.name)) {
      problems.push(`${label} name must be a non-empty string`);
    } else if (firstIndexByName.has(answer.name)) {
      problems.push(`${label} name duplicates answer ${firstIndexByName.get(answer.name)! + 1}`);
    } else {
      firstIndexByName.set(answer.name, index);
    }
    if (!Number.isInteger(answer.rank) || answer.rank < 1) {
      problems.push(`${label} rank must be a positive integer`);
    } else if (answer.rank !== index + 1) {
      problems.push('answers must be ranked 1..n without gaps, duplicates or reordering');
    }
  });
  return { ok: problems.length === 0, problems };
}

/**
 * Validate every result, then write `<outDir>/<datapack>/result.json` for each.
 *
 * Validation runs over the whole batch first: a batch with one malformed row writes no file at all,
 * so a scoring harness never sees a directory that looks complete and is not. Returns the number of
 * files written.
 */
export function writeLeaderboardResults(
  outDir: string,
  results: readonly LeaderboardResult[],
): number {
  for (const result of results) {
    const verdict = validateLeaderboardResult(result);
    if (!verdict.ok) {
      throw new Error(
        `leaderboard result ${result.datapack} is invalid: ${verdict.problems.join('; ')}`,
      );
    }
  }
  for (const result of results) {
    const caseDir = join(outDir, result.datapack);
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  }
  return results.length;
}
