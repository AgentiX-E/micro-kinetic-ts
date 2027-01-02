/**
 * The shape of what this repository publishes: one package under the
 * `@agentix-e` scope, one entry point, one CLI bin.
 *
 * The user-facing question is "can I install one package and call it". Three
 * things can make the answer no, and each is checked here rather than at a
 * release:
 *
 * 1. **An entry point a consumer has to learn.** One package, one import:
 *    `@agentix-e/micro-kinetic`. The manifest publishes exactly one `exports`
 *    key (`'.'`) and no extra subpaths.
 * 2. **A bin or dependency that cannot resolve outside the workspace.** The
 *    package ships exactly one bin (`micro-kinetic`), and no `workspace:`
 *    specifier survives into the root manifest for `npm publish` to rewrite.
 * 3. **A tarball whose types do not resolve.** `publint` reads the tarball's
 *    own manifest against npm's rules and `attw` type-checks a consumer under
 *    node10, node16-cjs, node16-esm and bundler resolution — the four modes a
 *    user can arrive in.
 *
 * The static checks (1 and 2) are pure functions over the root manifest and are
 * asserted by `benchmarks/__tests__/publish-order.test.ts`. The tarball checks
 * (3) need a build and two external tools, so they run in CI (`--run`).
 *
 * @module benchmarks/publish-order
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The scope every published package must live under. */
export const PACKAGE_SCOPE = '@agentix-e/';

/** The single CLI name the package ships. */
export const CLI_BIN = 'micro-kinetic';

/** The single public entry key the package publishes. */
export const PUBLIC_ENTRY = '.';

/** A reason the published surface would be wrong, phrased so a reader can act on it. */
export interface ShapeProblem {
  readonly kind:
    | 'wrong-scope'
    | 'missing-version'
    | 'missing-entry'
    | 'unexpected-entry'
    | 'missing-condition'
    | 'unexpected-bin'
    | 'workspace-dependency';
  readonly message: string;
}

/**
 * The publishable surface of the single package, read from the root manifest.
 */
export interface SinglePackageManifest {
  readonly name: string;
  readonly version: string;
  /** The `exports` keys — `'.'` for a single public entry. */
  readonly subpaths: readonly string[];
  /** The condition keys under each subpath, e.g. `['import', 'require']`. */
  readonly conditions: Readonly<Record<string, readonly string[]>>;
  readonly bins: readonly string[];
  readonly binTargets: readonly string[];
  /** Dependency names still carrying a `workspace:` specifier (must be empty). */
  readonly workspaceDependencies: readonly string[];
}

/**
 * Read the one publishable package at `root`.
 *
 * A `workspace:` specifier that survives into the root manifest is a release
 * defect: `npm publish` cannot resolve it outside the workspace, so it is
 * surfaced here rather than left for the registry to reject.
 */
export function readSinglePackage(root: string): SinglePackageManifest {
  const raw = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name?: unknown;
    version?: unknown;
    exports?: Record<string, unknown>;
    bin?: Record<string, string>;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const exportsMap = raw.exports ?? {};
  const conditions: Record<string, string[]> = {};
  for (const [subpath, map] of Object.entries(exportsMap)) {
    conditions[subpath] = Object.keys(map as Record<string, unknown>);
  }
  const deps = {
    ...raw.dependencies,
    ...raw.peerDependencies,
    ...raw.optionalDependencies,
  };
  const workspaceDependencies = Object.entries(deps)
    .filter(([, spec]) => typeof spec === 'string' && spec.startsWith('workspace:'))
    .map(([name]) => name)
    .sort();
  return {
    name: String(raw.name ?? ''),
    version: String(raw.version ?? ''),
    subpaths: Object.keys(exportsMap),
    conditions,
    bins: Object.keys(raw.bin ?? {}),
    binTargets: Object.values(raw.bin ?? {}),
    workspaceDependencies,
  };
}

/** Whether a version carries the ordinary `MAJOR.MINOR.PATCH` shape. */
function isReleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * Everything wrong with publishing this manifest as a single package.
 *
 * @param manifest - The root manifest, as {@link readSinglePackage} reads it.
 * @returns One entry per defect, in a stable order; empty when the surface is
 *   one scoped package with one entry, one bin and no workspace specifier.
 */
export function shapeProblems(manifest: SinglePackageManifest): readonly ShapeProblem[] {
  const problems: ShapeProblem[] = [];

  if (!manifest.name.startsWith(PACKAGE_SCOPE) || manifest.name.length === PACKAGE_SCOPE.length) {
    problems.push({
      kind: 'wrong-scope',
      message: `package name ${JSON.stringify(manifest.name)} is not under the ${PACKAGE_SCOPE} scope`,
    });
  }

  if (!isReleaseVersion(manifest.version)) {
    problems.push({
      kind: 'missing-version',
      message: `version ${JSON.stringify(manifest.version)} is not a MAJOR.MINOR.PATCH release version`,
    });
  }

  if (!manifest.subpaths.includes(PUBLIC_ENTRY)) {
    problems.push({
      kind: 'missing-entry',
      message: `exports does not publish the root entry ${JSON.stringify(PUBLIC_ENTRY)}`,
    });
  }
  for (const subpath of manifest.subpaths) {
    if (subpath === PUBLIC_ENTRY) continue;
    problems.push({
      kind: 'unexpected-entry',
      message: `exports publishes ${JSON.stringify(subpath)}; the package exposes only ${JSON.stringify(PUBLIC_ENTRY)}`,
    });
  }

  const rootConditions = manifest.conditions[PUBLIC_ENTRY] ?? [];
  for (const mode of ['import', 'require'] as const) {
    if (!rootConditions.includes(mode)) {
      problems.push({
        kind: 'missing-condition',
        message: `exports["."] has no ${JSON.stringify(mode)} condition`,
      });
    }
  }

  if (manifest.bins.length !== 1 || manifest.bins[0] !== CLI_BIN) {
    problems.push({
      kind: 'unexpected-bin',
      message: `bin names ${JSON.stringify(manifest.bins)}; expected exactly [${JSON.stringify(CLI_BIN)}]`,
    });
  }

  for (const dependency of manifest.workspaceDependencies) {
    problems.push({
      kind: 'workspace-dependency',
      message: `${dependency} is declared with a workspace: specifier, which npm publish cannot resolve`,
    });
  }

  return problems;
}

/** One line per problem, or a single line saying there are none. */
export function formatProblems(problems: readonly ShapeProblem[]): string {
  if (problems.length === 0) return 'published surface: one scoped package, one entry, one bin';
  return problems.map((problem) => `${problem.kind}: ${problem.message}`).join('\n');
}

/** One external tool and its argv — never a shell string. */
export interface ToolCommand {
  readonly tool: string;
  readonly args: readonly string[];
}

/** The tarball checks, as argv. */
export function tarballCommands(dir: string): readonly ToolCommand[] {
  return [
    { tool: 'publint', args: [dir, '--strict'] },
    { tool: 'attw', args: ['--pack', dir, '--profile', 'strict', '--format', 'table'] },
  ];
}
