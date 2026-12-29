/**
 * Run the near-tie per-term statistic screen over a recorded terms dump.
 *
 * The dump is the benchmark measure's `terms.ndjson`: per case, the accepted answers and per candidate
 * the recorded score plus `[name, weight, slope]` triples. The screen reads the four carrier terms'
 * contributions and re-scores offline. Nothing here calls a model or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-term-near-tie-screen.ts --terms <terms.ndjson>
 *
 * @module benchmarks/run-term-near-tie-screen
 */

import { readFileSync } from 'node:fs';

import { hashId } from './agentic-sampling.js';
import type { NearTieReading } from './term-near-tie-screen.js';
import {
  NEAR_TIE_TERMS,
  nearTieArmLabel,
  screenNearTieGrid,
  screenResort,
  type NearTieTerm,
  type TermCandidate,
  type TermCase,
} from './term-near-tie-screen.js';

/** One recorded term triple. */
type TermTriple = readonly [string, number | null, number | null];

/** One candidate line of the measure's terms dump. */
interface TermsCandidate {
  readonly id: string;
  readonly score: number;
  readonly terms: readonly TermTriple[];
}

/** One line of the measure's terms dump, as much of it as the screen reads. */
interface TermsLine {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly TermsCandidate[];
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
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
  if (terms === '' || map.size !== 1) throw new Error('--terms is required and the only flag');
  return { terms };
}

/** Sum `weight × slope` per carrier term, ignoring null triples. */
function creditsOf(terms: readonly TermTriple[]): Record<NearTieTerm, number> {
  const credits: Record<NearTieTerm, number> = {
    lat: 0,
    selfAnomalyLog1p: 0,
    log: 0,
    dualFamily: 0,
  };
  for (const [name, weight, slope] of terms) {
    if (weight === null || slope === null) continue;
    if ((NEAR_TIE_TERMS as readonly string[]).includes(name)) {
      credits[name as NearTieTerm] += weight * slope;
    }
  }
  return credits;
}

/** Read the terms dump into screen cases, skipping blank lines. */
function readCases(path: string): TermCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line) as TermsLine;
      const candidates: TermCandidate[] = row.candidates.map((candidate) => ({
        service: candidate.id,
        score: candidate.score,
        credits: creditsOf(candidate.terms),
      }));
      return { datapack: row.datapack, accepted: row.accepted, candidates };
    });
}

/** Print one reading row. */
function printRow(label: string, reading: NearTieReading): void {
  const net = reading.gains - reading.losses;
  const cells = [
    label.padEnd(32),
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

/** Run the screen and print the baselines, the 40 rows and both halves. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args.terms);
  const grid = screenNearTieGrid(cases);
  process.stdout.write('label'.padEnd(32) + ' scrd reach  top1  top3  top5   gn  ls moved   net\n');
  printRow('published', grid.baseline);
  printRow('re-sort baseline', screenResort(cases));
  for (const row of grid.rows) printRow(row.label, row.reading);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const halfGrid = screenNearTieGrid(half);
    process.stdout.write(
      `\nhalf=${remainder} n=${half.length} baseline top1=${halfGrid.baseline.top1}\n`,
    );
    for (const row of halfGrid.rows) {
      const net = row.reading.gains - row.reading.losses;
      process.stdout.write(
        `${nearTieArmLabel(row.arm).padEnd(32)} top1=${row.reading.top1} net=${net >= 0 ? '+' : ''}${net}\n`,
      );
    }
  }
}

main();
