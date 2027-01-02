/**
 * Entry point for the containment pass's band A/B — see `benchmarks/src/band-ab.ts`.
 *
 * Ten lines of wiring, on the rule every `run-*.ts` in this directory follows: the library carries everything a
 * test can call, and this file is only what a process needs. The SPAWN is in the library too (`bandAbEffects`),
 * because the first two dispatches of this instrument failed inside the ten lines that used to live here — a
 * transcript read from a file the runner never writes, and then a `write` effect this file did not pass — and a
 * wiring defect that only reproduces in CI is a defect with no test between it and the artifact.
 *
 * `pnpm exec tsx benchmarks/src/run-band-ab.ts [suite] [--fault-free-band corpus]` — `re1` when the suite is absent.
 *
 * @module benchmarks/run-band-ab
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bandAbArms, bandAbEffects, formatBandAbReport, runBandAb } from './band-ab.js';

const here = dirname(fileURLToPath(import.meta.url));
const [suite = 're1', ...rest] = process.argv.slice(2);

// The treatment is STATED by the caller and checked against the arm this module builds. The redundancy is
// deliberate: the dispatch-surface census reads the workflow's TEXT to decide which flags are reachable, so a
// treatment that exists only inside a TypeScript array is a treatment no census can see — and an argument here
// that disagreed with the arm would be a dispatch asking for one experiment while running another.
if (rest.length > 0) {
  if (rest.length !== 2 || rest[0] !== '--fault-free-band' || rest[1] !== 'corpus') {
    throw new Error(
      `run-band-ab: the only treatment this instrument measures is --fault-free-band corpus, got '${rest.join(' ')}'`,
    );
  }
}

const report = runBandAb({
  arms: bandAbArms(suite),
  ...bandAbEffects(join(here, 'run-rcaeval.ts')),
});

console.log('');
console.log('═'.repeat(78));
console.log(`Containment pass — fault-free band A/B (suite ${suite})`);
console.log('═'.repeat(78));
console.log(formatBandAbReport(report));
