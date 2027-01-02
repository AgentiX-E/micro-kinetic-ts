/**
 * The runner for the published surface: read the one root manifest, print the
 * verdict, and — on a flag — hand the tarball to `publint` and `attw`.
 *
 * `@agentix-e/micro-kinetic` is one package with one public entry (`'.'`) and
 * one CLI bin (`micro-kinetic`). What is checkable here is the shape of that
 * tarball — a name under the `@agentix-e` scope, exactly the root entry, no
 * extra subpaths, no extra bins, no `workspace:` specifier left for npm to
 * rewrite — and that the resolver tools can read it under every TypeScript mode
 * a consumer can arrive in.
 *
 * The questions live in `benchmarks/src/publish-order.ts`, where a test can
 * import them; this file is the entry point, executed by `pnpm check:publish`.
 *
 * Usage:
 *   pnpm check:publish              # static: manifest shape, no build
 *   pnpm check:publish --run        # plus publint --strict and attw --profile strict
 *
 * Exit codes: `0` when the published surface is complete and the tarball
 * resolves, `1` when a problem is found, and whatever the first failing tool
 * returns when the tarball is mis-shaped — a non-zero from `publint` or `attw`
 * must not be absorbed into a green summary.
 *
 * @module scripts/package-shape
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatProblems,
  readSinglePackage,
  shapeProblems,
  tarballCommands,
} from '../benchmarks/src/publish-order.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = readSinglePackage(ROOT);
const problems = shapeProblems(manifest);

process.stdout.write(
  `1 publishable package · ${manifest.subpaths.length} entry · ${manifest.bins.length} bin\n` +
    `${formatProblems(problems)}\n`,
);

function runTarballChecks(): void {
  const binDir = join(ROOT, 'node_modules', '.bin');
  for (const command of tarballCommands('.')) {
    const bin = join(binDir, command.tool);
    if (!existsSync(bin)) {
      throw new Error(`${command.tool} is not installed; run pnpm install --frozen-lockfile`);
    }
    process.stdout.write(`\n=== ${command.tool} ${manifest.name}\n`);
    execFileSync(bin, [...command.args], { stdio: 'inherit', cwd: ROOT });
  }
}

if (problems.length > 0) {
  process.exitCode = 1;
} else if (process.argv.includes('--run')) {
  runTarballChecks();
  process.stdout.write('\ntarball shape: publint --strict and attw --profile strict passed\n');
}
