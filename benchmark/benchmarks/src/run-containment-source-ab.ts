/**
 * Entry point for the containment pass's source-screen A/B — see `benchmarks/src/containment-source-ab.ts`.
 *
 * Wiring only, on the rule every `run-*.ts` in this directory follows: the library carries everything a test can
 * call, and this file is only what a process needs. The SPAWN comes from `bandAbEffects` rather than from a second
 * copy of it, because that boundary is where the band instrument lost two dispatches and a boundary with no test
 * is where a dispatch becomes the first reader.
 *
 * `pnpm exec tsx benchmarks/src/run-containment-source-ab.ts [suite] [--containment-source-screen callee]` — `re1`
 * when the suite is absent.
 *
 * @module benchmarks/run-containment-source-ab
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bandAbEffects } from './band-ab.js';
import { formatSourceAbReport, runSourceAb, sourceAbArms } from './containment-source-ab.js';

const here = dirname(fileURLToPath(import.meta.url));
const [suite = 're1', ...rest] = process.argv.slice(2);

// The treatment is STATED by the caller and checked against the arms this module builds. The redundancy is
// deliberate, for the reason `run-band-ab.ts` records: the dispatch-surface census reads the workflow's TEXT to
// decide which flags are reachable, so a treatment that exists only inside a TypeScript array is a treatment no
// census can see.
if (rest.length > 0) {
  if (rest.length !== 2 || rest[0] !== '--containment-source-screen' || rest[1] !== 'callee') {
    throw new Error(
      `run-containment-source-ab: the only treatment this instrument measures is ` +
        `--containment-source-screen callee, got '${rest.join(' ')}'`,
    );
  }
}

const report = runSourceAb({
  arms: sourceAbArms(suite),
  ...bandAbEffects(join(here, 'run-rcaeval.ts')),
});

console.log('');
console.log('═'.repeat(78));
console.log(`Containment pass — source screen A/B (suite ${suite})`);
console.log('═'.repeat(78));
console.log(formatSourceAbReport(report));
