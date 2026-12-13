/**
 * The runner for the published surface: read the workspace, print the verdict, and — on a flag —
 * hand every tarball to `publint` and `attw`.
 *
 * The questions live in `benchmarks/src/publish-order.ts`, where a test can import them; this file is
 * the entry point, and like every other `run-*`-shaped entry point in this repository it is a
 * straight line from `process.argv` to the functions and is executed, never imported.
 *
 * Usage:
 *   pnpm check:publish              # static: completeness and dependency order, no build needed
 *   pnpm check:publish --run        # plus publint --strict and attw --profile strict per package
 *
 * Exit codes: `0` when the published surface is complete and every tarball resolves, `1` when the
 * order is wrong (with the reason on stdout), and whatever the first failing tool returns when a
 * tarball is mis-shaped — a non-zero from `publint` or `attw` must not be absorbed into a green
 * summary, because the tool's own words are the evidence.
 *
 * @module scripts/package-shape
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatProblems,
  readPackages,
  readPublishOrder,
  shapeProblems,
  tarballCommands,
  type PackageManifest,
} from '../benchmarks/src/publish-order.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Run `publint` and `attw` over every publishable package.
 *
 * Both tools are read off `node_modules/.bin` rather than through a package manager, because a
 * runner that re-resolves the tool can silently use a different one; and both are invoked with
 * `stdio: 'inherit'` so the CI log holds the tool's own words rather than this script's summary of
 * them.
 */
function runTarballChecks(packages: readonly PackageManifest[]): void {
  const binDir = join(ROOT, 'node_modules', '.bin');
  for (const pkg of packages) {
    for (const command of tarballCommands(join(ROOT, 'packages', pkg.dir))) {
      const bin = join(binDir, command.tool);
      if (!existsSync(bin)) {
        throw new Error(`${command.tool} is not installed; run pnpm install --frozen-lockfile`);
      }
      process.stdout.write(`\n=== ${command.tool} ${pkg.name}\n`);
      execFileSync(bin, [...command.args], { stdio: 'inherit' });
    }
  }
}

const packages = readPackages(ROOT);
const order = readPublishOrder(readFileSync(join(ROOT, 'scripts', 'publish.sh'), 'utf8'));
const problems = shapeProblems(packages, order);

process.stdout.write(`${packages.length} publishable packages\n${formatProblems(problems)}\n`);

if (problems.length > 0) {
  process.exitCode = 1;
} else if (process.argv.includes('--run')) {
  runTarballChecks(packages);
  process.stdout.write('\ntarball shape: publint --strict and attw --profile strict passed\n');
}
