/**
 * Run the two-literal conjunction discriminator screen over the recorded FSE'26 fingerprints dump
 * and per-case artifact.
 *
 * Offline only: parses the fingerprints, joins the per-case answers, scores the 57-literal grid and
 * all 1 596 conjunctions, prints the single-literal diagnostics, the top conjunctions, the
 * supported rows and the pre-registered verdict. No model, no embedding, no network.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-conjunction-discriminator.ts \
 *     --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-conjunction-discriminator
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { compareCasePaths } from '../../src/kinetic/benchmarks/case-order.js';

import { parsePerCaseRecords } from './base-order-screen.js';
import {
  coverageBound,
  joinReadbackCases,
  parseFingerprintRecords,
  REFERENCE_ACCURACY,
} from './claim-verifier-readback.js';
import {
  DISCRIMINATOR_BAR,
  discriminatorScreen,
  discriminatorVerdict,
  isSupported,
  literalGrid,
  literalLabel,
  MIN_SUPPORT_ADMITTED,
  MIN_SUPPORT_REPAIRS,
  singleRow,
  type DiscriminatorRow,
} from './conjunction-discriminator.js';

/** The flags this runner accepts. */
interface Args {
  readonly fingerprints: string;
  readonly perCase: string;
  readonly out: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const allowed = new Set(['fingerprints', 'per-case', 'out']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  const fingerprints = map.get('fingerprints') ?? '';
  const perCase = map.get('per-case') ?? '';
  const out = map.get('out') ?? '';
  if (fingerprints === '' || perCase === '') {
    throw new Error('--fingerprints and --per-case are required');
  }
  return { fingerprints, perCase, out };
}

/** Format a nullable precision for the table. */
function precisionCell(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(6);
}

/** One row's table line. */
function formatRow(row: DiscriminatorRow): string {
  return [
    row.label.padEnd(44),
    String(row.admitted).padStart(5),
    String(row.ceiling).padStart(6),
    String(row.repairs).padStart(5),
    String(row.breaks).padStart(6),
    precisionCell(row.breakEvenPrecision).padStart(10),
    precisionCell(row.ceilingPrecision).padStart(10),
    String(row.ceilingNet).padStart(6),
  ].join(' ');
}

/** Top rows by ceiling precision, ties by repairs then label. */
function topByCeiling(
  rows: readonly DiscriminatorRow[],
  count: number,
): readonly DiscriminatorRow[] {
  return [...rows]
    .filter((row) => row.ceilingPrecision !== null)
    .sort(
      (a, b) =>
        b.ceilingPrecision! - a.ceilingPrecision! ||
        b.repairs - a.repairs ||
        compareCasePaths(a.label, b.label),
    )
    .slice(0, count);
}

/** Run the screen and print the diagnostics and the verdict. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const fingerprints = parseFingerprintRecords(readFileSync(args.fingerprints, 'utf8'));
  const perCases = parsePerCaseRecords(readFileSync(args.perCase, 'utf8'));
  const cases = joinReadbackCases(fingerprints, perCases);
  if (cases.length === 0) throw new Error('conjunction screen: no cases in the dumps');

  let candidateCount = 0;
  let channelCount = 0;
  for (const one of cases) {
    candidateCount += one.candidates.length;
    for (const candidate of one.candidates) channelCount += candidate.channels.length;
  }
  const bound = coverageBound(cases);
  console.log(`panel cases=${cases.length} candidates=${candidateCount} channels=${channelCount}`);
  console.log(
    `coverage misses=${bound.misses} missesInCandidates=${bound.missesInCandidates} of ${bound.cases}`,
  );

  const literals = literalGrid();
  const singles = literals.map((literal) => singleRow(cases, literal));
  const rows = discriminatorScreen(cases, literals);
  const expectedPairs = (literals.length * (literals.length - 1)) / 2;
  if (rows.length !== expectedPairs) {
    throw new Error(`conjunction screen: ${rows.length} rows for ${expectedPairs} conjunctions`);
  }
  console.log(`literals=${literals.length} conjunctions=${rows.length}`);

  console.log('');
  console.log('Single literals (diagnostics only) — top by ceiling precision');
  console.log(
    `${'literal'.padEnd(44)} admitted ceiling repairs breaks   break-even    ceil-prec    net`,
  );
  for (const row of topByCeiling(singles, 10)) console.log(formatRow(row));

  console.log('');
  console.log('Conjunctions — top by ceiling precision');
  console.log(
    `${'conjunction'.padEnd(44)} admitted ceiling repairs breaks   break-even    ceil-prec    net`,
  );
  for (const row of topByCeiling(rows, 15)) console.log(formatRow(row));

  const supported = rows.filter((row) => isSupported(row));
  console.log('');
  console.log(
    `Supported conjunctions (admitted>=${MIN_SUPPORT_ADMITTED}, repairs>=${MIN_SUPPORT_REPAIRS}): ${supported.length}`,
  );
  for (const row of topByCeiling(supported, 10)) console.log(formatRow(row));

  let maxRepairsRow: DiscriminatorRow | null = null;
  for (const row of rows) {
    if (maxRepairsRow === null || row.repairs > maxRepairsRow.repairs) maxRepairsRow = row;
  }
  console.log('');
  console.log(`max repairs conjunction: ${maxRepairsRow === null ? 'none' : maxRepairsRow.label}`);
  if (maxRepairsRow !== null) console.log(formatRow(maxRepairsRow));

  const verdict = discriminatorVerdict(rows);
  console.log('');
  console.log(
    `best ceiling precision: ${precisionCell(verdict.bestCeilingPrecision)} (${verdict.bestCeilingConjunction ?? 'none'})`,
  );
  console.log(
    `best supported ceiling precision: ${precisionCell(verdict.bestSupportedCeilingPrecision)} (${verdict.bestSupportedConjunction ?? 'none'})`,
  );
  console.log(`max repairs: ${verdict.maxRepairs}`);
  console.log(
    `clearing ${DISCRIMINATOR_BAR}: ${verdict.clearing.length === 0 ? 'none' : `${verdict.clearing.length} rows: ${verdict.clearing.join(', ')}`}`,
  );
  console.log(
    `supported clearing: ${verdict.supportedClearing.length === 0 ? 'none' : verdict.supportedClearing.join(', ')}`,
  );
  console.log(
    `authorising at ${REFERENCE_ACCURACY}: ${verdict.authorising.length === 0 ? 'none' : verdict.authorising.join(', ')}`,
  );
  console.log(
    `conjunction discriminator axis: ${verdict.refused ? 'REFUSED (kill rule)' : 'ADMITTED'}`,
  );

  if (args.out !== '') {
    writeFileSync(
      args.out,
      `${JSON.stringify(
        {
          panel: {
            cases: cases.length,
            candidates: candidateCount,
            channels: channelCount,
            coverage: bound,
          },
          literals: literals.map((literal) => literalLabel(literal)),
          singles,
          conjunctions: rows,
          verdict,
        },
        null,
        2,
      )}\n`,
    );
  }
}

main();
