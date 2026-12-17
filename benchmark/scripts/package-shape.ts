/**
 * The runner for the published surface: read the one root manifest, print the
 * verdict, and — on a flag — hand the tarball to `publint` and `attw`.
 *
 * The 13-package workspace was collapsed into a single package with 14 subpath
 * exports. There is no publish order to check any more: one tarball, one
 * `npm publish`. What remains checkable is the shape of that tarball — a public
 * name, all 14 subpaths, both bin names, no `workspace:` specifier left for npm
 * to rewrite — and that the resolver tools can read it under every TypeScript
 * mode a consumer can arrive in.
 *
 * The questions live in `benchmarks/src/publish-order.ts`, where a test can
 * import them; this file is the entry point, executed by `pnpm check:publish`.
 *
 * Usage:
 *   pnpm check:publish              # static: manifest completeness, no build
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
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatProblems,
  readPublishOrder,
  readSinglePackage,
  shapeProblems,
  tarballCommands,
  type PackageManifest,
  type ShapeProblem,
} from '../benchmarks/src/publish-order.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const manifest = readSinglePackage(ROOT);

/**
 * The single package as the order checker expects it: one entry, no workspace
 * edges. `shapeProblems` is still the authority on "complete and in order" —
 * a one-element order with no dependencies is trivially both, and reusing it
 * keeps the exit semantics identical to the multi-package days.
 */
const packages: readonly PackageManifest[] = [
  {
    dir: '.',
    name: manifest.name,
    version: manifest.version,
    workspaceDependencies: manifest.workspaceDependencies,
  },
];

/** Read the single package name from publish.sh, so the script and manifest cannot drift. */
function publishedName(): string[] {
  return [
    ...readPublishOrder(readFileSync(join(ROOT, 'scripts', 'publish.sh'), 'utf8')),
  ];
}

// A hand-written publish script that names nothing, names a second package, or
// names one that is not the manifest is a release defect. `shapeProblems`
// checks the first and third; this equality checks all three directions.
const problems: ShapeProblem[] = [...shapeProblems(packages, publishedName())];
if (manifest.subpaths.length !== 14) {
  problems.push({
    kind: 'unpublished-package',
    message: `manifest publishes ${manifest.subpaths.length} subpaths, expected 14`,
  });
}

process.stdout.write(
  `1 publishable package · ${manifest.subpaths.length} subpaths\n${formatProblems(problems)}\n`,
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
