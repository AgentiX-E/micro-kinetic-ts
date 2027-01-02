/**
 * Run the fanout child-side dominance gate screen over a recorded terms dump.
 *
 * For every case the terms dump records a positive `fanout` credit on, the census is recomputed from
 * the case's own `case.json` (`computeFanoutChildCensus`) and verified against the recorded credit
 * before any arm is read. The screen then re-scores the recorded candidates offline. Nothing here
 * calls a model or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-fanout-child-screen.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> [--cases-500 <list>]
 *
 * @module benchmarks/run-fanout-child-screen
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hashId } from './agentic-sampling.js';
import type { FanoutChildReading, FanoutScreenCase } from './fanout-child-screen.js';
import {
  computeFanoutChildCensus,
  screenFanoutGrid,
  screenFanoutResort,
  type RawFanoutCase,
} from './fanout-child-screen.js';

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

/** Sum the recorded `fanout` credit of one candidate. */
function fanoutCreditOf(terms: readonly TermTriple[]): number {
  let credit = 0;
  for (const [name, weight, slope] of terms) {
    if (name !== 'fanout') continue;
    if (weight === null || slope === null) continue;
    credit += weight * slope;
  }
  return credit;
}

/** Read the terms dump into screen cases, recomputing and verifying the census where credit exists. */
function readCases(args: Args): FanoutScreenCase[] {
  const lines = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const cases: FanoutScreenCase[] = [];
  let credited = 0;
  for (const line of lines) {
    const row = JSON.parse(line) as TermsLine;
    const candidates = row.candidates.map((candidate) => ({
      service: candidate.id,
      score: candidate.score,
      fanoutCredit: fanoutCreditOf(candidate.terms),
    }));
    const creditedIds = candidates.filter((candidate) => candidate.fanoutCredit > 0);
    let entries: FanoutScreenCase['entries'] = [];
    if (creditedIds.length > 0) {
      credited++;
      const raw = JSON.parse(
        readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
      ) as RawFanoutCase;
      const census = computeFanoutChildCensus(raw);
      const byId = new Map(census.map((entry) => [entry.id, entry]));
      for (const candidate of creditedIds) {
        const entry = byId.get(candidate.service);
        if (entry === undefined) {
          throw new Error(
            `${row.datapack}: recorded ${candidate.service} credit has no census entry`,
          );
        }
        if (Math.abs(entry.share - candidate.fanoutCredit) > 1e-6) {
          throw new Error(
            `${row.datapack}: census share ${entry.share} disagrees with recorded credit ${candidate.fanoutCredit}`,
          );
        }
      }
      if (census.length !== creditedIds.length) {
        throw new Error(
          `${row.datapack}: census names ${census.length} entries, recording names ${creditedIds.length}`,
        );
      }
      entries = census;
    }
    cases.push({ datapack: row.datapack, accepted: row.accepted, candidates, entries });
  }
  process.stderr.write(`census verified on ${credited} credited cases (${cases.length} total)\n`);
  return cases;
}

/** Print one reading row. */
function printRow(label: string, reading: FanoutChildReading): void {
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
function printGrid(title: string, cases: readonly FanoutScreenCase[]): void {
  const grid = screenFanoutGrid(cases);
  process.stdout.write(`=== ${title} (n=${cases.length}) ===\n`);
  process.stdout.write('label'.padEnd(24) + ' scrd reach  top1  top3  top5   gn  ls moved   net\n');
  printRow('published', grid.baseline);
  printRow('re-sort baseline', screenFanoutResort(cases));
  for (const row of grid.rows) printRow(row.label, row.reading);
}

/** Run the screen and print the panel, both hash halves and the optional 500-case subset. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args);
  printGrid('panel', cases);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const grid = screenFanoutGrid(half);
    const resort = screenFanoutResort(half);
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
  const grid = screenFanoutGrid(cases);
  const halfGrids = [0, 1].map((remainder) => {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    return new Map(screenFanoutGrid(half).rows.map((row) => [row.label, row.reading]));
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
