/**
 * Entry point for the per-domain coverage gate.
 *
 * Three statements and no logic: every branch, message and exit code lives in
 * {@link runCli} in `packages/kinetic/src/benchmarks/coverage-gate/domains.ts`, which is inside the measured
 * tree and held to the same 95% gate it enforces. A gate implemented here would be the one piece of
 * repository infrastructure exempt from the rule it exists for.
 *
 * Usage:
 *   pnpm coverage:domains                       # every packages/<name>/coverage/ artifact
 *   pnpm coverage:domains --root coverage-ci    # CI artifacts unpacked as coverage-<name>/
 *   pnpm coverage:domains --mode domain         # Phase 3: split one artifact by src/<segment>
 *   pnpm coverage:domains --threshold 99 --json
 *
 * @module scripts/coverage-domains
 */

import { runCli } from '../packages/kinetic/src/benchmarks/coverage-gate/domains.js';

const { exitCode, stdout, stderr } = runCli(process.argv.slice(2));
if (stdout.length > 0) console.log(stdout);
if (stderr.length > 0) console.error(stderr);
process.exitCode = exitCode;
