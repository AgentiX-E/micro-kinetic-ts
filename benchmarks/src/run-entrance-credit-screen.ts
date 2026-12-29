/**
 * Run the entrance-credit feature screen over a recorded terms dump and a features file.
 *
 * The dump is the benchmark measure's `terms.ndjson`; the features file is a JSON object mapping a datapack
 * id to that case's feature record (`outToIn`, `otherOutToIn`, `serverRatio`), computed from the corpus's
 * own telemetry. Nothing here calls a model or the engine.
 *
 * @module benchmarks/run-entrance-credit-screen
 */

import { readFileSync } from 'node:fs';

import { hashId } from './agentic-sampling.js';
import {
  entranceArmLabel,
  screenEntranceGrid,
  screenPublished,
  type EntranceCandidate,
  type EntranceCase,
  type EntranceFeature,
  type EntranceReading,
} from './entrance-credit-screen.js';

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

type FeatureMap = Record<string, Partial<Record<EntranceFeature, number>>>;

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly features: string;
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
  const features = map.get('features') ?? '';
  if (terms === '' || features === '' || map.size !== 2) {
    throw new Error('--terms and --features are required and the only flags');
  }
  return { terms, features };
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

/** Read the terms dump and the features file into screen cases, skipping blank lines. */
function readCases(termsPath: string, featuresPath: string): EntranceCase[] {
  const features = JSON.parse(readFileSync(featuresPath, 'utf8')) as FeatureMap;
  return readFileSync(termsPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line) as TermsLine;
      const candidates: EntranceCandidate[] = row.candidates.map((candidate) => ({
        service: candidate.id,
        score: candidate.score,
        fanout: termContribution(candidate.terms, 'fanout'),
        lat: termContribution(candidate.terms, 'lat'),
      }));
      const record = features[row.datapack] ?? {};
      return { datapack: row.datapack, accepted: row.accepted, candidates, features: record };
    });
}

/** Print one reading row. */
function printRow(label: string, reading: EntranceReading): void {
  const cells = [
    label.padEnd(30),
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

/** Run the screen and print the published reading, the re-sort baseline, the rows and the halves. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args.terms, args.features);
  const grid = screenEntranceGrid(cases);
  process.stdout.write('label'.padEnd(30) + ' scrd reach  top1  top3  top5   gn  ls  moved\n');
  printRow('published', screenPublished(cases));
  printRow('re-sort baseline', grid.baseline);
  for (const row of grid.rows) printRow(row.label, row.reading);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const halfGrid = screenEntranceGrid(half);
    process.stdout.write(
      `\nhalf=${remainder} n=${half.length} baseline top1=${halfGrid.baseline.top1}\n`,
    );
    for (const row of halfGrid.rows) {
      const net = row.reading.gains - row.reading.losses;
      process.stdout.write(
        `${entranceArmLabel(row.arm).padEnd(30)} top1=${row.reading.top1} net=${net >= 0 ? '+' : ''}${net}\n`,
      );
    }
  }
}

main();
