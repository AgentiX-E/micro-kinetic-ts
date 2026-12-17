/**
 * Package-manifest invariants for the SINGLE publishable package.
 *
 * The 13-package workspace was collapsed into one package with 14 subpath exports
 * (`.` plus one per domain). The defects this fence pins did not disappear — they
 * moved from "which of 13 manifests is wrong" to "is the one manifest, and every
 * one of its export conditions, honest". Each assertion corresponds to a defect
 * that was live in the repository:
 *
 * 1. A dependency listed in BOTH `dependencies` and `peerDependencies` tells the
 *    consumer to install it twice; the single package must not do that.
 * 2. The old publish script published 7 of 12 packages, so five could never reach
 *    npm. Now there is exactly one tarball; `files` must ship only dist/bin/README.
 * 3. A package's `engines` floor is the only one a consumer ever sees; the floor
 *    the code needs must be on the published package.
 * 4. The CLI documents `aiops-kinetic` alongside `micro-kinetic`; both bin names
 *    must exist and resolve to one entry.
 * 5. A resolver reads `exports` conditions top-down, so `types` must precede
 *    `default`, and ESM/CJS must each point at their own declaration flavour.
 *
 * These read the repository's own manifest — a manifest is not covered by a unit
 * test of its code, and a drifting manifest is invisible until a release.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

interface Manifest {
  readonly name: string;
  readonly private?: boolean;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly bin?: Record<string, string>;
  readonly version?: string;
  readonly type?: string;
  readonly description?: string;
  readonly license?: string;
  readonly repository?: unknown;
  readonly engines?: { readonly node?: string };
  readonly sideEffects?: boolean;
  readonly files?: readonly string[];
  readonly main?: string;
  readonly module?: string;
  readonly types?: string;
  readonly exports?: Record<string, unknown>;
}

const PACKAGE = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as Manifest;

/** The 14 subpaths the single package publishes. */
const SUBPATHS = [
  '.',
  './core',
  './tree',
  './cutting',
  './noise',
  './scaling',
  './wave',
  './ai',
  './causal',
  './optimize',
  './storage-browser',
  './storage-fs',
  './storage-remote',
  './kinetic',
];

describe('the single publishable package', () => {
  it('is the umbrella name and is public', () => {
    expect(PACKAGE.name).toBe('@agentix-e/micro-kinetic');
    expect(PACKAGE.private).not.toBe(true);
  });

  it('never declares one library as both a dependency and a peer dependency', () => {
    const peers = Object.keys(PACKAGE.peerDependencies ?? {});
    const deps = { ...PACKAGE.dependencies, ...PACKAGE.optionalDependencies };
    expect(peers.filter((name) => name in deps)).toEqual([]);
  });

  it('ships exactly the 14 subpath exports, no more and no less', () => {
    expect(Object.keys(PACKAGE.exports ?? {}).sort()).toEqual([...SUBPATHS].sort());
  });

  it('exposes both documented bin names at one entry', () => {
    expect(Object.keys(PACKAGE.bin ?? {}).sort()).toEqual(['aiops-kinetic', 'micro-kinetic']);
    expect(new Set(Object.values(PACKAGE.bin ?? {})).size).toBe(1);
  });
});

describe('the published manifest', () => {
  it('ships dist, bin and README and nothing a consumer did not ask for', () => {
    expect(PACKAGE.files).toBeDefined();
    const unexpected = (PACKAGE.files ?? []).filter(
      (entry) => !['dist', 'dist/', 'bin', 'bin/', 'README.md'].includes(entry),
    );
    // coverage/ and src/ in a tarball are the failures this pins.
    expect(unexpected).toEqual([]);
  });

  it('declares the runtime floor the code actually needs', () => {
    expect(PACKAGE.engines?.node).toBe('>=22.19.0');
  });

  it('tells bundlers that importing a symbol has no side effect', () => {
    expect(PACKAGE.sideEffects).toBe(false);
  });

  it('carries the metadata a package page needs', () => {
    expect(PACKAGE.description).toBeTruthy();
    expect(PACKAGE.license).toBe('MIT');
    expect(PACKAGE.repository).toBeTruthy();
    expect(PACKAGE.type).toBe('module');
  });

  it('resolves types per module system, with types first in every condition', () => {
    for (const subpath of SUBPATHS) {
      const map = (PACKAGE.exports ?? {})[subpath] as
        Record<string, { types?: string; default?: string }> | undefined;
      expect(map, subpath).toBeDefined();
      for (const mode of ['import', 'require'] as const) {
        expect(map?.[mode], `${subpath} has no "${mode}" condition`).toBeDefined();
        expect(Object.keys(map?.[mode] ?? {}), `${subpath} ${mode} order`).toEqual([
          'types',
          'default',
        ]);
        const expected = mode === 'import' ? '.d.ts' : '.d.cts';
        expect(map?.[mode]?.types?.endsWith(expected), `${subpath} ${mode} types`).toBe(true);
      }
    }

    const root = (PACKAGE.exports ?? {})['.'] as Record<
      string,
      { types?: string; default?: string }
    >;
    expect(root.import?.default).toBe(PACKAGE.module);
    expect(root.require?.default).toBe(PACKAGE.main);
    expect(root.import?.types).toBe(PACKAGE.types);
  });
});
