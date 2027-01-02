/**
 * Run the claim-verifier readback over the recorded FSE'26 fingerprints dump and per-case artifact.
 *
 * Offline only: parses the fingerprints, joins the per-case answers, runs the truthful claim lattice
 * through the product's `verifyClaim` (Part A), scores the 20 pre-registered content claim families
 * (Part B) and prints the pre-registered verdict. No model, no embedding, no network.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-claim-verifier-readback.ts \
 *     --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-claim-verifier-readback
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { CLAIM_REJECTIONS } from '../../src/ai/agent/index.js';

import { parsePerCaseRecords } from './base-order-screen.js';
import {
  claimFamilies,
  coverageBound,
  joinReadbackCases,
  latticeCensus,
  MIN_BREAK_EVEN_564,
  parseFingerprintRecords,
  readbackScreen,
  readbackVerdict,
  REFERENCE_ACCURACY,
  type FamilyRow,
} from './claim-verifier-readback.js';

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

/** One family's table line. */
function formatRow(row: FamilyRow): string {
  return [
    row.label.padEnd(20),
    String(row.admitted).padStart(6),
    String(row.admittedHits).padStart(6),
    String(row.admittedMisses).padStart(6),
    String(row.ceiling).padStart(6),
    String(row.repairs).padStart(6),
    String(row.breaks).padStart(6),
    precisionCell(row.breakEvenPrecision).padStart(10),
    precisionCell(row.ceilingPrecision).padStart(10),
    String(row.ceilingNet).padStart(6),
  ].join(' ');
}

/** Run the readback and print both parts plus the verdict. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const fingerprints = parseFingerprintRecords(readFileSync(args.fingerprints, 'utf8'));
  const perCases = parsePerCaseRecords(readFileSync(args.perCase, 'utf8'));
  const cases = joinReadbackCases(fingerprints, perCases);
  if (cases.length === 0) throw new Error('claim readback: no cases in the dumps');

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

  const census = latticeCensus(cases);
  console.log('');
  console.log('Part A — truthful claim lattice through verifyClaim');
  console.log(`claims=${census.claims} admitted=${census.admitted} refused=${census.refused}`);
  for (const reason of CLAIM_REJECTIONS) {
    console.log(`  ${reason.padEnd(34)} ${census.byReason[reason]}`);
  }
  console.log(
    `switch cases with an admitted claim by slot: ${census.switchCasesBySlot.join(' / ')}`,
  );
  console.log(`verify-only cases: ${census.verifyCases}`);

  const families = claimFamilies();
  const rows = readbackScreen(cases, families);
  const verifyRow = rows[0]!;
  if (verifyRow.admitted !== census.verifyCases) {
    throw new Error(
      `claim readback: verify-only family admits ${verifyRow.admitted} cases but the lattice admits ${census.verifyCases}`,
    );
  }
  console.log('');
  console.log('Part B — 20 content claim families');
  console.log(
    `${'family'.padEnd(20)} admitted   hits misses ceiling repairs breaks   break-even    ceil-prec   net`,
  );
  for (const row of rows) console.log(formatRow(row));

  const verdict = readbackVerdict(rows);
  console.log('');
  console.log(
    `best ceiling precision: ${precisionCell(verdict.bestCeilingPrecision)} (${verdict.bestCeilingFamily ?? 'none'})`,
  );
  console.log(`max repairs: ${verdict.maxRepairs}`);
  console.log(
    `reachable at ${REFERENCE_ACCURACY}: ${verdict.reachable.length === 0 ? 'none' : verdict.reachable.join(', ')}`,
  );
  console.log(
    `clearing ${MIN_BREAK_EVEN_564}: ${verdict.clearingBar.length === 0 ? 'none' : verdict.clearingBar.join(', ')}`,
  );
  console.log(
    `claim-verifier gate family: ${verdict.refused ? 'REFUSED (kill rule)' : 'ADMITTED'}`,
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
          lattice: census,
          families: rows,
          verdict,
        },
        null,
        2,
      )}\n`,
    );
  }
}

main();
