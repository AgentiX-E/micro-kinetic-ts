/**
 * The FSE-072 full-order external reading (580).
 *
 * The 579 run wrote one official-schema `result.json` per datapack carrying the engine's FULL order
 * (49–50 services). The 576 protocol (`external-reading.ts`) only ever scored a five-wide verdict
 * file (577). This module is the bridge: it assembles an `ExternalReading` from the run artifacts,
 * scores it through G1/G2 and returns the G4 digest, so the full-order reading is pinned by the
 * same gates as the five-wide one. Fixed in `docs-repository:the pre-registration record before the
 * module existed.
 *
 * @module benchmarks/external-reading-fse
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  EXTERNAL_PROTOCOL_VERSION,
  readingDigest,
  scoreExternalReading,
  validateExternalReading,
  type ExternalCase,
  type ExternalReading,
  type ExternalScore,
} from './external-reading.js';
import { readPerCaseVerdicts } from './fse26-per-case.js';

/** The files a full-order reading is assembled from, plus the identity fields the protocol needs. */
export interface FseReadingSources {
  /** The five-wide verdict file: `caseId`, `dataset` (fault type) and `accepted` come from here. */
  readonly perCasePath: string;
  /** The run's `fse26-results.json`: `cases` and `config` come from here. */
  readonly resultsPath: string;
  /** The directory holding one `<caseId>/result.json` per case, in the official schema. */
  readonly leaderboardDir: string;
  readonly corpusId: string;
  readonly corpusDigest: string;
  readonly engineDigest: string;
  readonly costYuan: number;
}

/** The two head fields `fse26-results.json` contributes to a reading. */
export interface FseResultsHead {
  readonly cases: number;
  readonly config: Readonly<Record<string, unknown>>;
}

/** The four gates' outcome over one reading, plus the reading itself. */
export interface FseReadingResult {
  readonly reading: ExternalReading;
  readonly score: ExternalScore;
  readonly digest: string;
}

/** The parsed CLI arguments of `run-external-reading-fse.ts`. */
export interface FseReadingCliArgs {
  readonly perCasePath: string;
  readonly resultsPath: string;
  readonly leaderboardDir: string;
  readonly corpusId: string;
  readonly corpusDigest: string;
  readonly engineDigest: string;
  readonly costYuan: number;
  readonly out: string;
  readonly compare: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse and validate the two fields a reading takes from `fse26-results.json`.
 *
 * @param text - The results file contents.
 * @param source - The path, for error messages.
 * @returns `cases` (a positive integer) and `config` (an object).
 * @throws Error when the file is not JSON, or either field is missing or the wrong shape.
 */
export function parseResultsHead(text: string, source: string): FseResultsHead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${source}: not JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${source}: not an object`);
  const cases = parsed.cases;
  if (typeof cases !== 'number' || !Number.isInteger(cases) || cases < 1) {
    throw new Error(`${source}: cases must be a positive integer`);
  }
  const config = parsed.config;
  if (!isRecord(config)) throw new Error(`${source}: config must be an object`);
  return { cases, config };
}

/**
 * Read one official-schema `result.json` into the engine's full order.
 *
 * The order is the names sorted by their integer `rank`; every answer must be a service, every name
 * non-empty and unique, and the ranks must be exactly `1..n` — a gap or a duplicate would turn a
 * total order into a partial one without anything on disk looking wrong.
 *
 * @param text - The result file contents.
 * @param caseId - The case id, for error messages.
 * @returns The ranked service names, best first.
 * @throws Error naming the case and the violated rule.
 */
export function parseFullRanking(text: string, caseId: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${caseId}: ranking is not JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${caseId}: ranking is not an object`);
  const answers = parsed.answers;
  if (!Array.isArray(answers) || answers.length === 0) {
    throw new Error(`${caseId}: answers must be a non-empty array`);
  }
  const pairs: { name: string; rank: number }[] = [];
  for (let index = 0; index < answers.length; index += 1) {
    const answer: unknown = answers[index];
    if (!isRecord(answer)) throw new Error(`${caseId}: answer ${index} is not an object`);
    if (answer.level !== 'service') {
      throw new Error(`${caseId}: answer ${index} has level ${JSON.stringify(answer.level)}`);
    }
    if (typeof answer.name !== 'string' || answer.name.trim() === '') {
      throw new Error(`${caseId}: answer ${index} has an empty name`);
    }
    const rank = answer.rank;
    if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1) {
      throw new Error(`${caseId}: answer ${index} has invalid rank ${JSON.stringify(rank)}`);
    }
    pairs.push({ name: answer.name, rank });
  }
  const names = new Set<string>();
  for (const pair of pairs) {
    if (names.has(pair.name)) {
      throw new Error(`${caseId}: duplicate answer name ${JSON.stringify(pair.name)}`);
    }
    names.add(pair.name);
  }
  pairs.sort((left, right) => left.rank - right.rank);
  for (let index = 0; index < pairs.length; index += 1) {
    if (pairs[index]!.rank !== index + 1) {
      throw new Error(`${caseId}: ranks must be 1..${pairs.length} exactly`);
    }
  }
  return pairs.map((pair) => pair.name);
}

/**
 * Assemble the full-order reading from the run artifacts and pass it through G1, G2 and G4.
 *
 * @param sources - The artifact paths and identity fields.
 * @returns The reading, its G2 score and its G4 digest.
 * @throws Error when a verdict row, a result head, a ranking or G1 refuses the reading.
 */
export function buildFseReading(sources: FseReadingSources): FseReadingResult {
  const verdicts = readPerCaseVerdicts(sources.perCasePath);
  const head = parseResultsHead(readFileSync(sources.resultsPath, 'utf8'), sources.resultsPath);
  const cases: ExternalCase[] = verdicts.map((verdict) => ({
    caseId: verdict.datapack,
    dataset: verdict.faultType,
    accepted: verdict.accepted,
    ranked: parseFullRanking(
      readFileSync(join(sources.leaderboardDir, verdict.datapack, 'result.json'), 'utf8'),
      verdict.datapack,
    ),
  }));
  const reading: ExternalReading = {
    protocolVersion: EXTERNAL_PROTOCOL_VERSION,
    corpusId: sources.corpusId,
    corpusDigest: sources.corpusDigest,
    engineDigest: sources.engineDigest,
    config: head.config,
    expectedCases: head.cases,
    cases,
    costYuan: sources.costYuan,
  };
  const validation = validateExternalReading(reading);
  if (!validation.ok) {
    throw new Error(`invalid external reading: ${validation.problems.join('; ')}`);
  }
  return {
    reading,
    score: scoreExternalReading(reading),
    digest: readingDigest(reading),
  };
}

/** Format one fixed-decimal number for the report. */
function fixed(value: number): string {
  return value.toFixed(6);
}

/**
 * Render the reading's G1/G2/G4 outcome as text.
 *
 * @param result - The built reading.
 * @returns One line per gate, then one row per dataset, sorted by dataset name.
 */
export function formatFseReadingReport(result: FseReadingResult): string {
  const lines: string[] = [];
  lines.push(
    `External reading — ${result.reading.corpusId} (protocol ${String(result.reading.protocolVersion)})`,
  );
  lines.push(
    `G1 completeness: ok, ${String(result.reading.expectedCases)} cases, corpusDigest ${result.reading.corpusDigest}, engineDigest ${result.reading.engineDigest}`,
  );
  const overall = result.score.overall;
  lines.push(
    `G2 overall: cases=${String(overall.cases)} absent=${String(overall.absent)} AC@1=${fixed(overall.acAt1)} AC@5=${fixed(overall.acAt5)} Avg@5=${fixed(overall.avgAt5)}`,
  );
  lines.push(`G4 digest: ${result.digest}`);
  lines.push(`by dataset (${String(result.score.byDataset.length)}):`);
  for (const row of result.score.byDataset) {
    lines.push(
      `  ${row.dataset} cases=${String(row.cases)} absent=${String(row.absent)} AC@1=${fixed(row.acAt1)} AC@5=${fixed(row.acAt5)} Avg@5=${fixed(row.avgAt5)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

const REQUIRED_FLAGS: readonly (readonly [string, keyof FseReadingCliArgs])[] = [
  ['--per-case', 'perCasePath'],
  ['--results', 'resultsPath'],
  ['--leaderboard-dir', 'leaderboardDir'],
  ['--corpus-id', 'corpusId'],
  ['--corpus-digest', 'corpusDigest'],
  ['--engine-digest', 'engineDigest'],
];

/**
 * Parse the CLI arguments of `run-external-reading-fse.ts`.
 *
 * @param argv - The argument vector, without the script name.
 * @returns The parsed arguments, with `--out` and `--compare` empty and `--cost-yuan` 0 by default.
 * @throws Error naming the flag on an unknown flag, a missing value, a bad cost or a missing required flag.
 */
export function parseFseReadingArgs(argv: readonly string[]): FseReadingCliArgs {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (!flag.startsWith('--')) throw new Error(`unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} requires a value`);
    values.set(flag, value);
    index += 1;
  }
  const known = new Set([
    ...REQUIRED_FLAGS.map(([flag]) => flag),
    '--cost-yuan',
    '--out',
    '--compare',
  ]);
  for (const flag of values.keys()) {
    if (!known.has(flag)) throw new Error(`unknown argument: ${flag}`);
  }
  const pick: Record<string, string> = {};
  for (const [flag, field] of REQUIRED_FLAGS) {
    const value = values.get(flag);
    if (value === undefined || value.trim() === '') {
      throw new Error(`missing required flag ${flag}`);
    }
    pick[field] = value;
  }
  const costRaw = values.get('--cost-yuan') ?? '0';
  const costYuan = Number(costRaw);
  if (costRaw.trim() === '' || !Number.isFinite(costYuan) || costYuan < 0) {
    throw new Error(
      `--cost-yuan must be a finite non-negative number, got ${JSON.stringify(costRaw)}`,
    );
  }
  return {
    perCasePath: pick['perCasePath']!,
    resultsPath: pick['resultsPath']!,
    leaderboardDir: pick['leaderboardDir']!,
    corpusId: pick['corpusId']!,
    corpusDigest: pick['corpusDigest']!,
    engineDigest: pick['engineDigest']!,
    costYuan,
    out: values.get('--out') ?? '',
    compare: values.get('--compare') ?? '',
  };
}
