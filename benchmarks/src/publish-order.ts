/**
 * The shape of what this repository publishes: which packages exist, in what order they must be
 * published, and whether the tarballs resolve under every TypeScript resolution mode a consumer can
 * choose.
 *
 * ## The three questions, and why they are one instrument
 *
 * The user-facing question is "can I install one package and call it". Three different things can
 * make the answer no, and each has a different failure mode:
 *
 * 1. **A package that is never published.** `scripts/publish.sh` carried a hand-written array of
 *    twelve names, and twelve was also the number of packages — true on the day it was written and
 *    true by coincidence afterwards. A thirteenth package would be built, tested and packed locally
 *    and never reach npm, and no test would notice, because nothing compared the array to the
 *    directory.
 * 2. **A published out of dependency order.** `npm publish` resolves `workspace:` specifiers at pack
 *    time, so publishing a dependent before its dependency publishes a tarball that names a version
 *    that does not exist yet. The array encoded that order by hand.
 * 3. **A tarball whose types do not resolve.** `exports`, `main`, `types` and the `.d.cts`/`.d.ts`
 *    pair are four files agreeing with each other by convention. `publint` reads the tarball's own
 *    manifest against npm's rules and `attw` type-checks a consumer under node10, node16-cjs,
 *    node16-esm and bundler resolution — the four modes a user can arrive in.
 *
 * The population for all three is **derived**, never listed: `packages/*` with `private` unset. That
 * is the same rule `coverage-domains` follows, for the same reason — a hand-maintained list of the
 * repository's own contents rots silently, and rots in the direction of under-reporting.
 *
 * ## What runs where
 *
 * The static checks (1 and 2) are pure functions over the workspace's own manifests and are asserted
 * by `packages/kinetic/__tests__/unit/package-shape.test.ts`, so a bad order fails the test suite
 * before it can be published. The tarball checks (3) need a build and two external tools, so they run
 * in CI (`--run`), in the one job that already builds with declarations emitted.
 *
 * @module scripts/package-shape
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** One package as its manifest describes it. */
export interface PackageManifest {
  /** Directory name under `packages/`, which is also the path segment in a repository URL. */
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** Names of other workspace packages this one depends on at install time. */
  readonly workspaceDependencies: readonly string[];
}

/** A reason the publish step would be wrong, phrased so a reader can act on it. */
export interface ShapeProblem {
  readonly kind:
    | 'unpublished-package'
    | 'unknown-package'
    | 'duplicate-entry'
    | 'out-of-order'
    | 'private-package-published';
  readonly message: string;
}

/**
 * Every publishable package in the workspace, in directory order.
 *
 * `private: true` is the only exclusion. A package that is private has no tarball to check and no
 * entry to place in the publish order, and listing it in `publish.sh` is itself a problem — which is
 * why {@link shapeProblems} reports that direction too.
 */
export function readPackages(root: string): readonly PackageManifest[] {
  const dir = join(root, 'packages');
  const out: PackageManifest[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const manifestPath = join(dir, entry, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name?: unknown;
      version?: unknown;
      private?: unknown;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    if (typeof raw.name !== 'string' || typeof raw.version !== 'string') continue;
    if (raw.private === true) continue;
    const dependencies = {
      ...raw.dependencies,
      ...raw.peerDependencies,
      ...raw.optionalDependencies,
    };
    out.push({
      dir: entry,
      name: raw.name,
      version: raw.version,
      workspaceDependencies: Object.entries(dependencies)
        .filter(([, spec]) => typeof spec === 'string' && spec.startsWith('workspace:'))
        .map(([name]) => name)
        .sort(),
    });
  }
  return out;
}

/**
 * The names inside `publish.sh`'s bash array, in the order the script publishes them.
 *
 * The parse is deliberately narrow: comments and blank lines are dropped, quotes and trailing
 * whitespace are stripped, and nothing else about bash is understood. A script that stopped having
 * a single `packages=(...)` array is reported by {@link shapeProblems} as a missing order rather
 * than being silently read as empty — an empty order publishes nothing and passes no comparison.
 */
export function readPublishOrder(source: string): readonly string[] {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => /^\s*packages\s*=\s*\(/.test(line));
  if (start === -1) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith(')')) break;
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    out.push(trimmed.replace(/^['"]|['"]$/g, ''));
  }
  return out;
}

/**
 * Everything wrong with publishing this order of this population.
 *
 * The order rule is the closure rule: a package may appear only after every workspace package it
 * depends on. It is checked transitively by walking the order once and remembering what has been
 * seen, because a direct-only check would accept `a → c → b` where `a` depends on `b`.
 */
export function shapeProblems(
  packages: readonly PackageManifest[],
  order: readonly string[],
): readonly ShapeProblem[] {
  const problems: ShapeProblem[] = [];
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));

  if (order.length === 0) {
    problems.push({
      kind: 'unpublished-package',
      message: 'publish.sh declares no packages array',
    });
    return problems;
  }

  const seen = new Set<string>();
  for (const name of order) {
    if (seen.has(name)) {
      problems.push({ kind: 'duplicate-entry', message: `${name} is published more than once` });
      continue;
    }
    const pkg = byName.get(name);
    if (pkg === undefined) {
      problems.push({
        kind: 'unknown-package',
        message: `${name} is in publish.sh but is not a publishable package under packages/`,
      });
      continue;
    }
    for (const dependency of pkg.workspaceDependencies) {
      if (!seen.has(dependency)) {
        problems.push({
          kind: 'out-of-order',
          message: `${name} is published before ${dependency}, which it depends on`,
        });
      }
    }
    seen.add(name);
  }

  for (const pkg of packages) {
    if (!seen.has(pkg.name)) {
      problems.push({
        kind: 'unpublished-package',
        message: `${pkg.name} (packages/${pkg.dir}) exists but publish.sh never publishes it`,
      });
    }
  }

  return problems;
}

/** One line per problem, or a single line saying there are none. */
export function formatProblems(problems: readonly ShapeProblem[]): string {
  if (problems.length === 0) return 'publish order: complete and dependency-ordered';
  return problems.map((problem) => `${problem.kind}: ${problem.message}`).join('\n');
}

/**
 * The publishable surface of the SINGLE package, read from the root manifest.
 *
 * The 13-package workspace was collapsed into one package with 14 subpath
 * exports. `readPackages` still reads a `packages/` tree because it is a
 * general manifest parser with its own fixture tests, but the repository now
 * has one tarball at its root, and that is what a release actually ships.
 */
export interface SinglePackageManifest {
  readonly name: string;
  readonly version: string;
  /** The `exports` keys — `'.'` plus one per domain. */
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

/** One external tool and its argv — never a shell string. */
export interface ToolCommand {
  readonly tool: string;
  readonly args: readonly string[];
}

/** The tarball checks, one command per package, as argv. */
export function tarballCommands(dir: string): readonly ToolCommand[] {
  return [
    { tool: 'publint', args: [dir, '--strict'] },
    { tool: 'attw', args: ['--pack', dir, '--profile', 'strict', '--format', 'table'] },
  ];
}
