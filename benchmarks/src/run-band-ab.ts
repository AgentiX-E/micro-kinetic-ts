/**
 * Entry point for the containment pass's band A/B — see `benchmarks/src/band-ab.ts`.
 *
 * Three lines, on the rule every `run-*.ts` in this directory follows: the library carries everything a
 * test can call, and this file is only the wiring a process needs. The wiring here is a SPAWN rather than a
 * call, because each arm is a full benchmark run in its own process — the runner's console output is the
 * artifact that carries the configuration line, and two runs in one process could not produce two of them.
 *
 * `pnpm exec tsx benchmarks/src/run-band-ab.ts [suite]` — `re1` when the argument is absent.
 *
 * @module benchmarks/run-band-ab
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bandAbArms, formatBandAbReport, runBandAb } from './band-ab.js';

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
  run: (arm) => {
    const result = spawnSync('pnpm', ['exec', 'tsx', join(here, 'run-rcaeval.ts'), ...arm.args], {
      stdio: 'inherit',
      env: process.env,
    });
    // A failed arm is refused rather than compared: a half-measured pair would still produce a table, and
    // the table would be read as the difference between the two arms when it is the difference between a
    // run and a crash.
    if (result.status !== 0) {
      throw new Error(`band-ab: the ${arm.name} arm exited ${result.status ?? 'on a signal'}`);
    }
  },
  read: (path: string) => readFileSync(path, 'utf8'),
});

console.log('');
console.log('═'.repeat(78));
console.log(`Containment pass — fault-free band A/B (suite ${suite})`);
console.log('═'.repeat(78));
console.log(formatBandAbReport(report));
