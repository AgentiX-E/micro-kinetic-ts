/**
 * Run the FSE'26 raw-log evidence screen over the recorded panel: the pre-registered 19-literal
 * grid and its 171 two-literal conjunctions over each service's raw log stream.
 *
 * Offline only: parses the fingerprints and per-case dumps, streams one raw `case.json` at a time
 * (the prefix supplies `injectTimeMs`; the tail supplies the `logs` array), prints the diagnostics
 * and the pre-registered verdict. No model, no embedding, no network.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-log-evidence-screen.ts \
 *     --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> \
 *     --data-dir <rcabench/json> [--out <json>]
 *
 * @module benchmarks/run-log-evidence-screen
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { compareCasePaths } from '../../src/kinetic/benchmarks/case-order.js';

import { parsePerCaseRecords } from './base-order-screen.js';
import { parseRawCase, truncateBeforeLogs } from './causal-order-screen.js';
import {
  coverageBound,
  joinReadbackCases,
  parseFingerprintRecords,
  REFERENCE_ACCURACY,
} from './claim-verifier-readback.js';
import {
  DISCRIMINATOR_BAR,
  discriminatorVerdict,
  isSupported,
  MIN_SUPPORT_ADMITTED,
  MIN_SUPPORT_REPAIRS,
  type DiscriminatorRow,
} from './conjunction-discriminator.js';
import {
  logLiteralGrid,
  logLiteralLabel,
  logScreen,
  parseLogsText,
  prepareLogCases,
  singleRow,
  summariseCaseLogs,
  type CaseLogFeatures,
} from './log-evidence-screen.js';

/** The flags this runner accepts. */
interface Args {
  readonly fingerprints: string;
  readonly perCase: string;
  readonly dataDir: string;
  readonly out: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index] as string;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const allowed = new Set(['fingerprints', 'per-case', 'data-dir', 'out']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  const fingerprints = map.get('fingerprints') ?? '';
  const perCase = map.get('per-case') ?? '';
  const dataDir = map.get('data-dir') ?? '';
  const out = map.get('out') ?? '';
  if (fingerprints === '' || perCase === '' || dataDir === '') {
    throw new Error('--fingerprints, --per-case and --data-dir are required');
  }
  return { fingerprints, perCase, dataDir, out };
}

/** Format a nullable precision for the table. */
function precisionCell(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(6);
}

/** One row's table line. */
function formatRow(row: DiscriminatorRow): string {
  return [
    row.label.padEnd(46),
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
        (b.ceilingPrecision as number) - (a.ceilingPrecision as number) ||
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
  if (cases.length === 0) throw new Error('log screen: no cases in the dumps');

  // Stream one raw case at a time: the whole corpus is ~40 GB of JSON and nothing downstream needs
  // a case's log entries once its per-service features are computed.
  const featuresByDatapack = new Map<string, CaseLogFeatures>();
  for (let index = 0; index < cases.length; index += 1) {
    const one = cases[index] as (typeof cases)[number];
    const text = readFileSync(join(args.dataDir, one.datapack, 'case.json'), 'utf8');
    const injectTimeMs = parseRawCase(truncateBeforeLogs(text)).injectTimeMs;
    const entries = parseLogsText(text);
    const services = one.candidates.map((candidate) => candidate.service);
    featuresByDatapack.set(one.datapack, summariseCaseLogs(entries, services, injectTimeMs));
    if ((index + 1) % 100 === 0 || index + 1 === cases.length) {
      console.log(`progress ${index + 1}/${cases.length}`);
    }
  }
  const prepared = prepareLogCases(cases, featuresByDatapack);

  let candidateCount = 0;
  for (const one of cases) candidateCount += one.candidates.length;
  const bound = coverageBound(cases);
  console.log(`panel cases=${cases.length} candidates=${candidateCount}`);
  console.log(
    `coverage misses=${bound.misses} missesInCandidates=${bound.missesInCandidates} of ${bound.cases}`,
  );

  const headWithLogs = prepared.filter((one) => one.headFeatures.hasLogs).length;
  const headWithErrors = prepared.filter((one) => one.headFeatures.errPost > 0).length;
  const anyAltWithErrors = prepared.filter((one) =>
    one.alternatives.some((alternative) => alternative.features.errPost > 0),
  ).length;
  console.log(
    `raw log presence: headWithLogs=${headWithLogs} headWithErrors=${headWithErrors} anyAltWithErrors=${anyAltWithErrors} cases`,
  );

  const literals = logLiteralGrid();
  const singles = literals.map((literal) => singleRow(prepared, literal));
  const rows = logScreen(prepared, literals);
  const expectedPairs = (literals.length * (literals.length - 1)) / 2;
  if (rows.length !== expectedPairs) {
    throw new Error(`log screen: ${rows.length} rows for ${expectedPairs} conjunctions`);
  }
  console.log(`literals=${literals.length} conjunctions=${rows.length}`);

  console.log('');
  console.log('Single literals (diagnostics only) — top by ceiling precision');
  console.log(
    `${'literal'.padEnd(46)} admitted ceiling repairs breaks   break-even    ceil-prec    net`,
  );
  for (const row of topByCeiling(singles, 12)) console.log(formatRow(row));

  console.log('');
  console.log('Conjunctions — top by ceiling precision');
  console.log(
    `${'conjunction'.padEnd(46)} admitted ceiling repairs breaks   break-even    ceil-prec    net`,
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
  console.log(`raw-log evidence axis: ${verdict.refused ? 'REFUSED (kill rule)' : 'ADMITTED'}`);

  if (args.out !== '') {
    writeFileSync(
      args.out,
      `${JSON.stringify(
        {
          panel: {
            cases: cases.length,
            candidates: candidateCount,
            coverage: bound,
            headWithLogs,
            headWithErrors,
            anyAltWithErrors,
          },
          literals: literals.map((literal) => logLiteralLabel(literal)),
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
