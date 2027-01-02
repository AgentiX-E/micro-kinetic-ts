/**
 * Pair two recorded arms and print the four-way split per cell.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-arm-diff.ts <control-dir> <treated-dir>
 *
 * Each directory holds the `rcaeval-terms-*.ndjson` dumps of one arm — the artifacts a benchmark run uploads — so
 * the comparison is made on the run's own record and costs no new dispatch.
 *
 * @module benchmarks/run-arm-diff
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { diffArms, formatArmDiff } from './arm-diff.js';
import { corpusCellOf, type PassLedgerInput } from './pass-ledger.js';

/**
 * Read every term dump in a directory, refusing a line that is not JSON.
 *
 * Same refusal as `run-pass-ledger.ts` and for the same reason: a truncated dump is the failure mode of a long
 * upload, and a silently skipped tail would diff a population smaller than the run's.
 *
 * @param directory - Where the arm's dumps were unpacked.
 * @returns Its rows, in file-name order so the pairing does not depend on the filesystem.
 */
function readArm(directory: string): PassLedgerInput[] {
  const names = readdirSync(directory)
    .filter((name) => name.startsWith('rcaeval-terms-') && name.endsWith('.ndjson'))
    .sort();
  if (names.length === 0) {
    throw new Error(`run-arm-diff: ${directory} holds no rcaeval-terms-*.ndjson`);
  }

  const rows: PassLedgerInput[] = [];
  for (const name of names) {
    const path = join(directory, name);
    for (const [index, line] of readFileSync(path, 'utf8').split('\n').entries()) {
      if (line.trim() === '') continue;
      try {
        rows.push(JSON.parse(line) as PassLedgerInput);
      } catch (error) {
        throw new Error(`${path}:${index + 1}: not a JSON line (${(error as Error).message})`);
      }
    }
  }
  return rows;
}

function main(): void {
  const [controlDir, treatedDir] = process.argv.slice(2);
  if (controlDir === undefined || treatedDir === undefined) {
    console.error('usage: run-arm-diff.ts <control-dir> <treated-dir>');
    process.exitCode = 2;
    return;
  }

  const control = readArm(controlDir);
  const treated = readArm(treatedDir);
  console.log(`== control ${controlDir} (${control.length} cases)`);
  console.log(`== treated ${treatedDir} (${treated.length} cases)`);
  console.log(formatArmDiff(diffArms(control, treated, corpusCellOf)));
}

main();
