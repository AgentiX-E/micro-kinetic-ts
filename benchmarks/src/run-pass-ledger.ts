/**
 * Print what the two relational passes are worth on a recorded population.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-pass-ledger.ts <terms-dump.ndjson>…
 *
 * Takes any dump of the ONE format `benchmarks/src/terms-dump.ts` writes, so the same instrument prices the
 * passes on FSE'26 and on RCAEval — which is the point: the two corpora disagree in sign, and a ledger that
 * could only read one of them could not say so.
 *
 * @module benchmarks/run-pass-ledger
 */

import { readFileSync } from 'node:fs';

import {
  buildPassLedger,
  corpusCellOf,
  formatPassLedger,
  type PassLedgerInput,
} from './pass-ledger.js';

/**
 * Read a dump, refusing a line that is not JSON.
 *
 * A dump is an artifact, and a truncated one is the failure mode a long upload has — silently skipping the
 * unparseable tail would report a ledger over a population that is smaller than the run's, with nothing on the
 * report to say so.
 *
 * @param path - The artifact.
 * @returns Its rows.
 */
function readDump(path: string): PassLedgerInput[] {
  const rows: PassLedgerInput[] = [];
  for (const [index, line] of readFileSync(path, 'utf8').split('\n').entries()) {
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line) as PassLedgerInput);
    } catch (error) {
      throw new Error(`${path}:${index + 1}: not a JSON line (${(error as Error).message})`);
    }
  }
  return rows;
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error('usage: run-pass-ledger.ts <terms-dump.ndjson>…');
    process.exitCode = 2;
    return;
  }

  for (const path of paths) {
    const rows = readDump(path);
    console.log(`== ${path}  (${rows.length} cases)`);
    console.log(formatPassLedger(buildPassLedger(rows, corpusCellOf)));
    console.log('');
  }
}

main();
