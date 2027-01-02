/**
 * Print what a recorded dump says about its own order: how many cases the terms explain, how many a pass moved,
 * and how many the two jurisdictions moved under a score sort.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-order-reconciliation.ts <terms-dump.ndjson>…
 *
 * ## Why this is a separate instrument from the pass ledger
 *
 * The ledger answers "what are the passes worth" and needs a control: the engine with the passes off. This prints
 * the control itself, per case, and the two numbers that decide whether the ledger can be read at all — a case the
 * terms do not explain is a case a pass moved, and a case whose score order differs from the reconstruction is a
 * case the two jurisdictions own. A dump where the second is non-zero and the first is zero is a dump whose
 * passes were inert, and reporting its ledger as a pass contribution would be reporting a jurisdiction's
 * footprint as a pass's.
 *
 * @module benchmarks/run-order-reconciliation
 */

import { readFileSync } from 'node:fs';

import { readCase, type OrderCandidate } from './order-reconstruction.js';
import { parseTermsDump } from './terms-dump.js';

/** One arm's counts. */
interface ArmReading {
  readonly cases: number;
  readonly explained: number;
  readonly moved: number;
  readonly refused: number;
  readonly jurisdictions: number;
}

/** A case whose published order and reconstruction disagree, with the position they part at. */
interface Divergence {
  readonly datapack: string;
  readonly position: number;
  readonly published: string;
  readonly reconstructed: string;
}

/**
 * Read one arm.
 *
 * @param path - The dump.
 * @param examples - How many divergences to keep for the report.
 * @returns The counts and the examples.
 */
function readArm(path: string, examples: number): { reading: ArmReading; sample: Divergence[] } {
  let explained = 0;
  let moved = 0;
  let refused = 0;
  let jurisdictions = 0;
  const sample: Divergence[] = [];
  let cases = 0;
  for (const entry of parseTermsDump(readFileSync(path, 'utf8'))) {
    cases += 1;
    const published = entry.candidates.map((candidate) => candidate.id);
    const candidates: OrderCandidate[] = entry.candidates.map((candidate) => ({
      id: candidate.id,
      score: candidate.score,
      terms: candidate.terms,
    }));
    const reading = readCase(published, candidates);
    if (reading.verdict === 'refused') refused += 1;
    else if (reading.verdict === 'terms-explain') explained += 1;
    else {
      moved += 1;
      if (sample.length < examples) {
        sample.push({
          datapack: entry.datapack,
          position: reading.firstDifference,
          published: published[reading.firstDifference] ?? '—',
          reconstructed: reading.reconstructed[reading.firstDifference] ?? '—',
        });
      }
    }
    if (reading.jurisdictionMoves) jurisdictions += 1;
  }
  return { reading: { cases, explained, moved, refused, jurisdictions }, sample };
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error('usage: run-order-reconciliation.ts <terms-dump.ndjson>…');
    process.exitCode = 2;
    return;
  }
  for (const path of paths) {
    const { reading, sample } = readArm(path, 5);
    console.log(
      `== ${path}  (${reading.cases} cases)  terms-explain ${reading.explained}` +
        `  pass-moved ${reading.moved}  refused ${reading.refused}` +
        `  jurisdictions ${reading.jurisdictions}`,
    );
    for (const divergence of sample) {
      console.log(
        `   ${divergence.datapack}  position ${divergence.position}` +
          `  published=${divergence.published}  terms=${divergence.reconstructed}`,
      );
    }
    console.log('');
  }
}

main();
