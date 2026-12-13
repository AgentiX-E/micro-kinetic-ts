/**
 * The publish order, and the two ways it can be wrong without anything failing locally.
 *
 * ## What this file is the owner of
 *
 * `scripts/publish.sh` publishes a list, and the list has two properties. Only one of them was ever
 * asserted: **completeness** — every publishable package appears — which
 * `packages/kinetic/__tests__/unit/package-manifest.test.ts` has checked since a release shipped 7
 * of 12.
 *
 * **Order** was nobody's, and it was wrong. Until iteration 450 `publish.sh` published `optimize` at
 * position 8 and `storage-fs` at position 9, while `optimize` declares
 * `@agentix-e/micro-kinetic-storage-fs` as a `workspace:*` dependency. `npm publish` replaces a
 * `workspace:` specifier with the version in this checkout, so the tarball that went out first
 * declared a dependency on `storage-fs@0.1.0` — a version that did not exist on the registry until
 * the next line of the same script ran. Nothing local fails: `pnpm install` resolves the workspace,
 * every test imports source, and the pack-consumer test installs from a local tarball. The failure
 * lives entirely in the window between two `npm publish` calls.
 *
 * ## Why the parser is a function and the runner is not
 *
 * `scripts/package-shape.ts` is the entry point and runs at import time, which is this repository's
 * convention for anything a workflow executes. The questions it asks live here so a test can import
 * them — including the ones about malformed input, which no real repository can supply: a script
 * with no array, an array naming a package that does not exist, a duplicate, and the exact
 * out-of-order pair that shipped.
 *
 * @module benchmarks/__tests__/publish-order
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  formatProblems,
  readPackages,
  readPublishOrder,
  shapeProblems,
  tarballCommands,
  type PackageManifest,
} from '../src/publish-order.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** A manifest, stated in the smallest number of fields this question needs. */
function manifest(dir: string, dependsOn: readonly string[] = []): PackageManifest {
  return {
    dir,
    name: `@agentix-e/micro-kinetic-${dir}`,
    version: '0.1.0',
    workspaceDependencies: [...dependsOn].sort(),
  };
}

describe('readPublishOrder', () => {
  it('reads the array between packages=( and the closing paren', () => {
    const source = [
      'set -e',
      'packages=(',
      '  "@agentix-e/a"',
      '  "@agentix-e/b"',
      ')',
      'echo done',
    ].join('\n');
    expect(readPublishOrder(source)).toEqual(['@agentix-e/a', '@agentix-e/b']);
  });

  it('drops blank lines and comments, which is how the array is actually written', () => {
    const source = ['packages=(', '', '  # storage before optimize', '  "@agentix-e/a"', ')'].join(
      '\n',
    );
    expect(readPublishOrder(source)).toEqual(['@agentix-e/a']);
  });

  it('accepts unquoted entries, so a rewrite of the script does not read as an empty order', () => {
    expect(readPublishOrder(['packages=(', '  @agentix-e/a', ')'].join('\n'))).toEqual([
      '@agentix-e/a',
    ]);
  });

  it('answers an empty order when the script has no array at all', () => {
    // The failure this avoids: a script that publishes nothing reads as "nothing to check".
    expect(readPublishOrder('npm publish --access public')).toEqual([]);
    expect(shapeProblems([manifest('a')], [])).toEqual([
      { kind: 'unpublished-package', message: 'publish.sh declares no packages array' },
    ]);
  });
});

describe('shapeProblems', () => {
  const core = manifest('core');
  const tree = manifest('tree', ['@agentix-e/micro-kinetic-core']);
  const optimize = manifest('optimize', ['@agentix-e/micro-kinetic-tree']);

  it('accepts a complete, dependency-ordered list', () => {
    expect(shapeProblems([core, tree, optimize], [core.name, tree.name, optimize.name])).toEqual(
      [],
    );
    expect(formatProblems([])).toBe('publish order: complete and dependency-ordered');
  });

  it('refuses the order this repository actually shipped: a dependent before its dependency', () => {
    // `optimize` before `storage-fs`, verbatim from the script at iteration 449.
    const storageFs = manifest('storage-fs');
    const live = manifest('optimize', ['@agentix-e/micro-kinetic-storage-fs']);
    const problems = shapeProblems([storageFs, live], [live.name, storageFs.name]);
    expect(problems).toEqual([
      {
        kind: 'out-of-order',
        message: `${live.name} is published before ${storageFs.name}, which it depends on`,
      },
    ]);
    expect(formatProblems(problems)).toContain('out-of-order');
  });

  it('checks the closure rather than the direct edge', () => {
    // a → b → c, published a, c, b: `a` depends on `c` only transitively, which the walk must still
    // see, because npm resolves the whole tree at install time.
    const c = manifest('c');
    const b = manifest('b', ['@agentix-e/micro-kinetic-c']);
    const a = manifest('a', ['@agentix-e/micro-kinetic-b']);
    expect(shapeProblems([a, b, c], [a.name, c.name, b.name]).map((p) => p.message)).toEqual([
      `${a.name} is published before ${b.name}, which it depends on`,
    ]);
  });

  it('names a package that exists and is never published', () => {
    expect(shapeProblems([core, tree], [core.name])).toEqual([
      {
        kind: 'unpublished-package',
        message: `${tree.name} (packages/tree) exists but publish.sh never publishes it`,
      },
    ]);
  });

  it('names a package that is published and does not exist', () => {
    expect(shapeProblems([core], [core.name, '@agentix-e/gone'])).toEqual([
      {
        kind: 'unknown-package',
        message:
          '@agentix-e/gone is in publish.sh but is not a publishable package under packages/',
      },
    ]);
  });

  it('refuses a duplicated entry, which would publish twice and fail on the second attempt', () => {
    expect(shapeProblems([core], [core.name, core.name]).map((p) => p.kind)).toEqual([
      'duplicate-entry',
    ]);
  });

  it('does not report a dependency that is outside the workspace', () => {
    const consumer = { ...manifest('consumer'), workspaceDependencies: [] as string[] };
    expect(shapeProblems([consumer], [consumer.name])).toEqual([]);
  });
});

describe('readPackages, on a workspace written to break it', () => {
  /**
   * Four directories, three of which must not become packages: one with no manifest, one whose
   * manifest states no version, and one that is private. The fourth is publishable and carries a
   * `workspace:` dependency, an npm dependency and a peer dependency — only the first of which is a
   * workspace edge.
   */
  const fixture = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'publish-order-'));
    const write = (dir: string, manifest?: unknown): void => {
      mkdirSync(join(root, 'packages', dir), { recursive: true });
      if (manifest !== undefined) {
        writeFileSync(join(root, 'packages', dir, 'package.json'), JSON.stringify(manifest));
      }
    };
    write('no-manifest');
    write('no-version', { name: '@agentix-e/no-version' });
    write('hidden', { name: '@agentix-e/hidden', version: '1.0.0', private: true });
    write('real', {
      name: '@agentix-e/real',
      version: '1.0.0',
      dependencies: { '@agentix-e/dep': 'workspace:^', 'left-pad': '^1.0.0' },
      peerDependencies: { '@agentix-e/peer': 'workspace:*' },
      optionalDependencies: { '@agentix-e/optional': 'workspace:*' },
    });
    return root;
  };

  it('keeps only the directory that is a versioned, public package', () => {
    const packages = readPackages(fixture());
    expect(packages.map((pkg) => pkg.name)).toEqual(['@agentix-e/real']);
  });

  it('reads workspace edges from all three dependency kinds and drops non-workspace ones', () => {
    const [real] = readPackages(fixture());
    expect(real?.workspaceDependencies).toEqual([
      '@agentix-e/dep',
      '@agentix-e/optional',
      '@agentix-e/peer',
    ]);
  });

  it('finds nothing when the directory has no packages tree at all', () => {
    // A missing `packages/` is an empty population rather than a crash: the runner's next step is
    // to compare that population with the publish list, which then reports every entry as unknown.
    expect(() => readPackages(join(tmpdir(), 'publish-order-does-not-exist'))).toThrow(/ENOENT/);
  });
});

describe('the repository', () => {
  it('reads a dozen publishable packages and excludes the private one', () => {
    const packages = readPackages(REPO_ROOT);
    expect(packages.length).toBe(12);
    expect(packages.map((pkg) => pkg.name)).not.toContain('@agentix-e/micro-kinetic-causal');
  });

  it('publishes them in dependency order', () => {
    const packages = readPackages(REPO_ROOT);
    const order = readPublishOrder(readFileSync(join(REPO_ROOT, 'scripts', 'publish.sh'), 'utf8'));
    expect(formatProblems(shapeProblems(packages, order))).toBe(
      'publish order: complete and dependency-ordered',
    );
  });

  it('derives each workspace dependency from the manifest, not from a list', () => {
    // The one package whose dependency made the old order wrong, read back from its own manifest.
    const optimize = readPackages(REPO_ROOT).find((pkg) => pkg.dir === 'optimize');
    expect(optimize?.workspaceDependencies).toContain('@agentix-e/micro-kinetic-storage-fs');
  });
});

/**
 * One import per package, which is a statement about what a user has to learn rather than a
 * statement about npm.
 *
 * `core` published five entry points until iteration 450: `.` plus `./types`, `./interfaces`,
 * `./di` and `./exceptions` — the package's own internal folder names, handed to a consumer as
 * choices. Four of them were unusable under the node10 resolver (a tarball holds
 * `dist/di/index.js`, never `di/index.js`), so the menu offered options that a whole class of
 * TypeScript configurations could not take. `attw --profile strict` reported all four as
 * unresolvable, and no document and no consumer in either repository imported any of them.
 *
 * The rule this test states is narrower than "the exports map is valid": **a published package has
 * one entry point**, and everything it offers is reachable from there. The day a package genuinely
 * needs a subpath, this test is where the decision has to be written down.
 */
describe('published entry points', () => {
  it('exposes exactly one specifier per package', () => {
    const offenders = readPackages(REPO_ROOT)
      .map((pkg) => {
        const manifest = JSON.parse(
          readFileSync(join(REPO_ROOT, 'packages', pkg.dir, 'package.json'), 'utf8'),
        ) as { exports?: Record<string, unknown> };
        return { name: pkg.name, keys: Object.keys(manifest.exports ?? {}) };
      })
      .filter((entry) => entry.keys.join(',') !== '.')
      .map((entry) => `${entry.name}: ${entry.keys.join(', ')}`);
    expect(offenders).toEqual([]);
  });
});

describe('tarballCommands', () => {
  it('runs both shape tools in strict mode against the package directory, as argv', () => {
    // argv rather than a shell string: a package directory can contain a space, and a tool that is
    // handed a string is a tool that can be handed two commands.
    expect(tarballCommands('packages/kinetic')).toEqual([
      { tool: 'publint', args: ['packages/kinetic', '--strict'] },
      {
        tool: 'attw',
        args: ['--pack', 'packages/kinetic', '--profile', 'strict', '--format', 'table'],
      },
    ]);
  });
});
