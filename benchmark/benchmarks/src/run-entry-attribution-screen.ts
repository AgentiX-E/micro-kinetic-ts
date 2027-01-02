/**
 * Run the entry-attribution screen over a recorded terms dump.
 *
 * The dump is the benchmark measure's `terms.ndjson`: per case, the accepted answers and per candidate the
 * recorded score plus `[name, weight, slope]` triples. The screen reads only the `selfAnomalyLog1p`, `fanout`
 * and `logTransfer` triples and re-scores offline. Nothing here calls a model or the engine.
 *
 * @module benchmarks/run-entry-attribution-screen
 */

import { readFileSync } from 'node:fs';

import { hashId } from './agentic-sampling.js';
import {
  armLabel,
  screenAttributionGrid,
  type AttributionArmReading,
  type AttributionCandidate,
  type AttributionCase,
} from './entry-attribution-screen.js';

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

/** Read the flags, refusing an unknown one rather than ignoring it. */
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

/** Sum `weight × slope` for one named term, ignoring null triples. */
function termContribution(terms: readonly TermTriple[], name: string): number {
  let total = 0;
  for (const [termName, weight, slope] of terms) {
    if (termName !== name || weight === null || slope === null) continue;
    total += weight * slope;
  }
  return total;
}

/** Read the terms dump into screen cases, skipping blank lines. */
function readCases(path: string): AttributionCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line) as TermsLine;
      const candidates: AttributionCandidate[] = row.candidates.map((candidate) => ({
        service: candidate.id,
        score: candidate.score,
        selfAnomaly: termContribution(candidate.terms, 'selfAnomalyLog1p'),
        fanout: termContribution(candidate.terms, 'fanout'),
        logTransfer: termContribution(candidate.terms, 'logTransfer'),
      }));
      return { datapack: row.datapack, accepted: row.accepted, candidates };
    });
}

/** Print one reading row. */
function printRow(label: string, reading: AttributionArmReading): void {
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
  ];
  process.stdout.write(cells.join(' ').trimEnd() + '\n');
}

/** Run the screen and print the table, the published-order baseline and the in/out halves. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args.terms);
  const grid = screenAttributionGrid(cases);
  process.stdout.write('label'.padEnd(24) + ' scrd reach  top1  top3  top5   gn  ls  moved\n');
  printRow('baseline', grid.baseline);
  for (const row of grid.rows) printRow(row.label, row.reading);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const halfBase = screenAttributionGrid(half).baseline;
    process.stdout.write(`\nhalf=${remainder} n=${half.length} baseline top1=${halfBase.top1}\n`);
    const halfGrid = screenAttributionGrid(half);
    for (const row of halfGrid.rows) {
      const net = row.reading.gains - row.reading.losses;
      const baseNet = halfGrid.baseline.gains - halfGrid.baseline.losses;
      process.stdout.write(
        `${armLabel(row.arm).padEnd(24)} top1=${row.reading.top1} net=${net >= 0 ? '+' : ''}${net - baseNet}\n`,
      );
    }
  }
}

main();
