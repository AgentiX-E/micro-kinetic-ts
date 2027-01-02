/**
 * The published surface as one package: one scope, one entry, one bin.
 *
 * These checks run over the root manifest before a release. The manifest is not
 * covered by unit tests of library code, and a drifting manifest is invisible
 * until `npm publish` fails (or worse, publishes something a consumer cannot
 * resolve).
 *
 * @module benchmarks/__tests__/publish-order
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  CLI_BIN,
  PACKAGE_SCOPE,
  PUBLIC_ENTRY,
  formatProblems,
  readSinglePackage,
  shapeProblems,
  tarballCommands,
  type SinglePackageManifest,
} from '../src/publish-order.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** A clean single-package manifest, stated in the smallest number of fields the checks need. */
function manifest(overrides: Partial<SinglePackageManifest> = {}): SinglePackageManifest {
  return {
    name: '@agentix-e/micro-kinetic',
    version: '0.2.0',
    subpaths: [PUBLIC_ENTRY],
    conditions: { [PUBLIC_ENTRY]: ['import', 'require'] },
    bins: [CLI_BIN],
    binTargets: ['./bin/cli.js'],
    workspaceDependencies: [],
    ...overrides,
  };
}

describe('readSinglePackage', () => {
  it('reads the published fields from a manifest and defaults the rest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'single-package-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.3' }));
    expect(readSinglePackage(dir)).toEqual({
      name: 'x',
      version: '1.2.3',
      subpaths: [],
      conditions: {},
      bins: [],
      binTargets: [],
      workspaceDependencies: [],
    });
  });

  it('collects conditions per subpath and workspace specifiers across all three dependency kinds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'single-package-'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: '@agentix-e/demo',
        version: '1.2.3',
        exports: { '.': { import: {}, require: {} } },
        bin: { 'micro-kinetic': './bin/cli.js' },
        dependencies: { '@agentix-e/dep': 'workspace:^', 'left-pad': '^1.0.0' },
        peerDependencies: { '@agentix-e/peer': 'workspace:*' },
        optionalDependencies: { '@agentix-e/optional': 'workspace:*' },
      }),
    );
    const read = readSinglePackage(dir);
    expect(read.subpaths).toEqual(['.']);
    expect(read.conditions).toEqual({ '.': ['import', 'require'] });
    expect(read.bins).toEqual(['micro-kinetic']);
    expect(read.binTargets).toEqual(['./bin/cli.js']);
    expect(read.workspaceDependencies).toEqual([
      '@agentix-e/dep',
      '@agentix-e/optional',
      '@agentix-e/peer',
    ]);
  });
});

describe('shapeProblems', () => {
  it('accepts the clean single-package surface', () => {
    expect(shapeProblems(manifest())).toEqual([]);
    expect(formatProblems([])).toBe('published surface: one scoped package, one entry, one bin');
  });

  it('requires the @agentix-e scope, including a non-empty package name', () => {
    expect(shapeProblems(manifest({ name: '@other/micro-kinetic' })).map((p) => p.kind)).toEqual([
      'wrong-scope',
    ]);
    expect(shapeProblems(manifest({ name: PACKAGE_SCOPE })).map((p) => p.kind)).toEqual([
      'wrong-scope',
    ]);
  });

  it('requires an ordinary MAJOR.MINOR.PATCH release version', () => {
    expect(shapeProblems(manifest({ version: '' })).map((p) => p.kind)).toEqual([
      'missing-version',
    ]);
    expect(shapeProblems(manifest({ version: 'v0.2.0' })).map((p) => p.kind)).toEqual([
      'missing-version',
    ]);
  });

  it('requires the root entry and refuses any extra subpath', () => {
    expect(shapeProblems(manifest({ subpaths: [] })).map((p) => p.kind)).toEqual(['missing-entry']);
    const extra = shapeProblems(
      manifest({ subpaths: ['.', './tree'], conditions: { '.': ['import', 'require'] } }),
    );
    expect(extra.map((p) => p.kind)).toEqual(['unexpected-entry']);
    expect(extra[0]?.message).toContain('./tree');
  });

  it('requires both import and require conditions on the root entry', () => {
    const onlyImport = shapeProblems(manifest({ conditions: { '.': ['import'] } }));
    expect(onlyImport.map((p) => p.kind)).toEqual(['missing-condition']);
    expect(onlyImport[0]?.message).toContain('require');
    const none = shapeProblems(manifest({ conditions: {} }));
    expect(none.map((p) => p.kind)).toEqual(['missing-condition', 'missing-condition']);
  });

  it('requires exactly one bin, named micro-kinetic', () => {
    expect(shapeProblems(manifest({ bins: [] })).map((p) => p.kind)).toEqual(['unexpected-bin']);
    expect(
      shapeProblems(manifest({ bins: ['micro-kinetic', 'aiops-kinetic'] })).map((p) => p.kind),
    ).toEqual(['unexpected-bin']);
    expect(shapeProblems(manifest({ bins: ['other'] })).map((p) => p.kind)).toEqual([
      'unexpected-bin',
    ]);
  });

  it('names every workspace specifier that npm publish could not resolve', () => {
    const problems = shapeProblems(manifest({ workspaceDependencies: ['@agentix-e/a'] }));
    expect(problems.map((p) => p.kind)).toEqual(['workspace-dependency']);
    expect(problems[0]?.message).toContain('@agentix-e/a');
  });

  it('formats every problem on its own line', () => {
    const text = formatProblems(shapeProblems(manifest({ version: 'bad' })));
    expect(text).toContain('missing-version:');
  });
});

describe('the repository publishes one scoped package with one entry', () => {
  const published = readSinglePackage(REPO_ROOT);

  it('names the package under @agentix-e and passes every shape check', () => {
    expect(published.name).toBe('@agentix-e/micro-kinetic');
    expect(published.name.startsWith(PACKAGE_SCOPE)).toBe(true);
    expect(shapeProblems(published)).toEqual([]);
  });

  it('exposes only the root entry', () => {
    expect(published.subpaths).toEqual(['.']);
    expect(published.conditions['.']).toEqual(['import', 'require']);
  });

  it('offers one bin name at one target', () => {
    expect(published.bins).toEqual(['micro-kinetic']);
    expect(new Set(published.binTargets).size).toBe(1);
  });

  it('leaves no workspace dependency to resolve at publish time', () => {
    expect(published.workspaceDependencies).toEqual([]);
  });

  it('points every condition at a dist file with the right extension', () => {
    // Existence is checked by the build's own self-check (and must not be
    // asserted here: `test` runs before `build` in verify). What the manifest
    // always owes is the shape — a target under dist/ whose extension matches
    // its module system and declaration flavour.
    const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      exports?: Record<string, Record<string, Record<string, string>>>;
    };
    const bad: string[] = [];
    for (const [subpath, map] of Object.entries(raw.exports ?? {})) {
      for (const [mode, cond] of Object.entries(map)) {
        for (const [key, target] of Object.entries(cond)) {
          const extension =
            mode === 'import'
              ? key === 'types'
                ? '.d.ts'
                : '.js'
              : key === 'types'
                ? '.d.cts'
                : '.cjs';
          if (!target.startsWith('./dist/') || !target.endsWith(extension)) {
            bad.push(`${subpath} ${mode}.${key} -> ${target} (expected *${extension})`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('tarballCommands', () => {
  it('runs both shape tools in strict mode against the package directory, as argv', () => {
    // argv rather than a shell string: a package directory can contain a space, and a tool that is
    // handed a string is a tool that can be handed two commands.
    expect(tarballCommands('.')).toEqual([
      { tool: 'publint', args: ['.', '--strict'] },
      { tool: 'attw', args: ['--pack', '.', '--profile', 'strict', '--format', 'table'] },
    ]);
  });
});
