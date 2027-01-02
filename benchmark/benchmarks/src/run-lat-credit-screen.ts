/**
 * Run the `lat` credit gate screen over a recorded terms dump (a previous revision).
 *
 * For every case that records a positive `lat` credit, the runner replays the term from the case's
 * own `case.json` (`replayLatScores` / `computeLatGateEntries`) and verifies the replayed service set
 * and every credit against the recorded values before any arm is read. The screen then re-scores
 * the recorded candidates offline. Nothing here calls a model or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-lat-credit-screen.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> [--cases-500 <list>]
 *
 * @module benchmarks/run-lat-credit-screen
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hashId } from './agentic-sampling.js';
import { FSE26_LAT_WEIGHT, replayLatScores, type RawLatCase } from './lat-carrier-census.js';
import type { LatScreenCandidate, LatScreenCase, LatScreenReading } from './lat-credit-screen.js';
import {
  computeLatGateEntries,
  screenLatCreditGrid,
  screenLatResort,
} from './lat-credit-screen.js';

/** One recorded term triple. */
type TermTriple = readonly [string, number | null, number | null];

/** One candidate line of the terms dump. */
interface TermsCandidate {
  readonly id: string;
  readonly score: number;
  readonly terms: readonly TermTriple[];
}

/** One line of the terms dump, as much of it as the screen reads. */
interface TermsLine {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly TermsCandidate[];
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly dataDir: string;
  readonly cases500: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const terms = map.get('terms') ?? '';
  const dataDir = map.get('data-dir') ?? '';
  const cases500 = map.get('cases-500') ?? '';
  const allowed = new Set(['terms', 'data-dir', 'cases-500']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  if (terms === '' || dataDir === '') throw new Error('--terms and --data-dir are required');
  return { terms, dataDir, cases500 };
}

/** Sum the recorded contribution (`weight × value`) of one term name. */
function termSum(terms: readonly TermTriple[], name: string): number {
  let total = 0;
  for (const [termName, weight, value] of terms) {
    if (termName !== name) continue;
    if (weight === null || value === null) continue;
    total += weight * value;
  }
  return total;
}

/**
 * Read the terms dump into screen cases, verifying the `lat` replay on every credited case.
 *
 * A case is credited when at least one candidate records a positive `lat` contribution. On a
 * credited case the replayed share set and every replayed credit must equal the recorded ones, and
 * every credited candidate must carry a replayed gate entry; any disagreement aborts the run.
 */
function readCases(args: Args): LatScreenCase[] {
  const lines = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const cases: LatScreenCase[] = [];
  let credited = 0;
  for (const line of lines) {
    const row = JSON.parse(line) as TermsLine;
    let selfMax = 0;
    for (const candidate of row.candidates) {
      const own = termSum(candidate.terms, 'selfAnomalyLog1p');
      if (own > selfMax) selfMax = own;
    }
    const candidates: LatScreenCandidate[] = row.candidates.map((candidate) => ({
      service: candidate.id,
      score: candidate.score,
      latCredit: termSum(candidate.terms, 'lat'),
      selfShare: selfMax > 0 ? termSum(candidate.terms, 'selfAnomalyLog1p') / selfMax : 0,
    }));
    const creditedIds = new Set(
      candidates
        .filter((candidate) => candidate.latCredit > 0)
        .map((candidate) => candidate.service),
    );
    let entries: LatScreenCase['entries'] = [];
    if (creditedIds.size > 0) {
      credited++;
      const raw = JSON.parse(
        readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
      ) as RawLatCase;
      const replay = replayLatScores(raw);
      const replayed = new Set(
        [...replay.scores].filter(([, share]) => share > 0).map(([service]) => service),
      );
      if (replayed.size !== creditedIds.size) {
        throw new Error(
          `${row.datapack}: replay names ${replayed.size} credited services, recording names ${creditedIds.size}`,
        );
      }
      for (const candidate of candidates) {
        if (candidate.latCredit <= 0) continue;
        if (!replayed.has(candidate.service)) {
          throw new Error(`${row.datapack}: recorded ${candidate.service} credit has no replay`);
        }
        const share = replay.scores.get(candidate.service);
        if (
          share === undefined ||
          Math.abs(share * FSE26_LAT_WEIGHT - candidate.latCredit) > 1e-6
        ) {
          throw new Error(
            `${row.datapack}: replay credit disagrees with recorded credit on ${candidate.service}`,
          );
        }
      }
      entries = computeLatGateEntries(raw);
      const entryIds = new Set(entries.map((entry) => entry.id));
      for (const service of creditedIds) {
        if (!entryIds.has(service)) {
          throw new Error(`${row.datapack}: credited ${service} has no gate entry`);
        }
      }
    }
    cases.push({ datapack: row.datapack, accepted: row.accepted, candidates, entries });
  }
  process.stderr.write(
    `lat replay verified on ${credited} credited cases (${cases.length} total)\n`,
  );
  return cases;
}

/** Print one reading row. */
function printRow(label: string, reading: LatScreenReading): void {
  const net = reading.gains - reading.losses;
  const cells = [
    label.padEnd(24),
    String(reading.scored).padStart(4),
    String(reading.reach).padStart(5),
    String(reading.top1).padStart(5),
    String(reading.top3).padStart(5),
    String(reading.top5).padStart(5),
    `${reading.gains >= 0 ? '+' : ''}${reading.gains}`.padStart(4),
    `-${reading.losses}`.padStart(4),
    String(reading.moved).padStart(5),
    `${net >= 0 ? '+' : ''}${net}`.padStart(5),
  ];
  process.stdout.write(cells.join(' ').trimEnd() + '\n');
}

/** Print the published baseline, the weight-0 re-sort and every arm over one case list. */
function printGrid(title: string, cases: readonly LatScreenCase[]): void {
  const grid = screenLatCreditGrid(cases);
  process.stdout.write(`=== ${title} (n=${cases.length}) ===\n`);
  process.stdout.write('label'.padEnd(24) + ' scrd reach  top1  top3  top5   gn  ls moved   net\n');
  printRow('published', grid.baseline);
  printRow('re-sort baseline', screenLatResort(cases));
  for (const row of grid.rows) printRow(row.label, row.reading);
}

/** Run the screen and print the panel, both hash halves and the optional 500-case subset. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args);
  printGrid('panel', cases);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const grid = screenLatCreditGrid(half);
    const resort = screenLatResort(half);
    process.stdout.write(`=== half=${remainder} (n=${half.length}) ===\n`);
    printRow('published', grid.baseline);
    printRow('re-sort baseline', resort);
    for (const row of grid.rows) printRow(row.label, row.reading);
  }
  if (args.cases500 !== '') {
    const ids = new Set(
      readFileSync(args.cases500, 'utf8')
        .split(/\s+/u)
        .filter((id) => id !== ''),
    );
    printGrid(
      '500-subset',
      cases.filter((one) => ids.has(one.datapack)),
    );
  }
  const grid = screenLatCreditGrid(cases);
  const halfGrids = [0, 1].map((remainder) => {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    return new Map(screenLatCreditGrid(half).rows.map((row) => [row.label, row.reading]));
  });
  const passing = grid.rows.filter((row) => {
    const net = row.reading.gains - row.reading.losses;
    if (net <= 0) return false;
    if (row.reading.top3 < 1409 || row.reading.top5 < 1416) return false;
    return halfGrids.every((half) => {
      const reading = half.get(row.label);
      return reading !== undefined && reading.gains - reading.losses > 0;
    });
  });
  const bestNet = Math.max(...grid.rows.map((row) => row.reading.gains - row.reading.losses));
  process.stdout.write(
    `decision: ${passing.length > 0 ? 'proceed' : 'refused'} (passing arms=${passing.length}, max net=${bestNet >= 0 ? '+' : ''}${bestNet})\n`,
  );
}

main();
