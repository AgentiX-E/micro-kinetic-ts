/**
 * Run the channel-name screen over a recorded terms dump and a rise table.
 *
 * The terms dump is the benchmark measure's `terms.ndjson` (per case: accepted answers, candidate ids and their
 * recorded fusion scores). The rise table is the per-case, per-family, per-service post/pre median ratio over
 * the injection boundary, built from the corpus's raw case JSON (the same statistic `channelLevelRise` measures
 * in the engine). Nothing here calls a model or the engine: it is a re-scoring of an artifact, at zero cost.
 *
 * @module benchmarks/run-channel-name-screen
 */

import { readFileSync } from 'node:fs';

import {
  SCREEN_FAMILIES,
  SCREEN_WEIGHTS,
  screenFamily,
  screenGrid,
  type RisesTable,
  type ScreenArmReading,
  type ScreenCase,
} from './channel-name-screen.js';

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly rises: string;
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
  const rises = map.get('rises') ?? '';
  if (terms === '' || rises === '') throw new Error('--terms and --rises are both required');
  return { terms, rises };
}

/** One line of the measure's terms dump, as much of it as the screen reads. */
interface TermsLine {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly { readonly id: string; readonly score: number }[];
}

/** Read the terms dump into screen cases, skipping blank lines. */
function readCases(path: string): ScreenCase[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const row = JSON.parse(line) as TermsLine;
      return {
        datapack: row.datapack,
        accepted: row.accepted,
        candidates: row.candidates.map((candidate) => ({
          service: candidate.id,
          score: candidate.score,
        })),
      };
    });
}

/** Print one row of the screen's table. */
function printRow(label: string, weight: number, reading: ScreenArmReading): void {
  const cells = [
    label.padEnd(46),
    weight.toFixed(2),
    String(reading.measured).padStart(5),
    String(reading.top1).padStart(5),
    String(reading.top3).padStart(5),
    String(reading.top5).padStart(5),
    `${reading.gains >= 0 ? '+' : ''}${reading.gains}`.padStart(4),
    `-${reading.losses}`.padStart(4),
    String(reading.moved).padStart(5),
  ];
  console.log(cells.join('  '));
}

const args = parseArgs(process.argv.slice(2));
const cases = readCases(args.terms);
const rises = JSON.parse(readFileSync(args.rises, 'utf8')) as RisesTable;
const { baseline, rows } = screenGrid(cases, rises, SCREEN_FAMILIES, SCREEN_WEIGHTS);

console.log(
  'Channel-name screen — the latency-magnitude statistic read from each published duration family',
);
console.log(
  `cases=${cases.length} families=${SCREEN_FAMILIES.length} weights=${SCREEN_WEIGHTS.join(',')}`,
);
console.log('family'.padEnd(46) + '  w     meas  top1  top3  top5  gain loss moved');
printRow('baseline (weight 0)', 0, baseline);
for (const row of rows) printRow(row.family, row.weight, row.reading);

for (const family of SCREEN_FAMILIES) {
  const reach = screenFamily(cases, rises, family, 0.2);
  if (reach.measured === 0) {
    console.log(`no measurable rise for ${family}: the arm is inert at every weight`);
  }
}
