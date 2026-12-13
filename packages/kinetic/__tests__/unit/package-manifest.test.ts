/**
 * Package-manifest invariants — the structural defects this review found, pinned so they
 * cannot come back.
 *
 * Each assertion below corresponds to a defect that was live in the repository:
 *
 * 1. Six packages listed the same library in `dependencies` AND `peerDependencies`. A peer
 *    entry tells the consumer to install it; a dependency entry already installs it. The
 *    duplicate is what made the README say "install numpy-ts yourself", so `pnpm add`
 *    alone did not produce a working install.
 * 2. `scripts/publish.sh` published 7 of the 12 publishable packages, so five of them
 *    (`ai`, `optimize`, `storage-browser`, `storage-fs`, `storage-remote`) could never
 *    reach npm — while `kinetic` depended on `ai` and `optimize` depended on `storage-fs`.
 * 3. `.changeset/config.json`'s linked group covered the same seven packages, leaving the
 *    other five to version independently.
 * 4. The CLI documented `aiops-kinetic` in the README while the manifest only exposed
 *    `micro-kinetic`.
 *
 * These read the repository's own files, which is the point: a manifest is not covered by
 * a unit test of its code, and a drifting manifest is invisible until a release.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

interface Manifest {
  readonly name: string;
  readonly private?: boolean;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly bin?: Record<string, string>;
}

/** Read every `packages/<name>/package.json`. */
function readManifests(): Manifest[] {
  const packagesDir = join(REPO_ROOT, 'packages');
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(packagesDir, entry.name, 'package.json'))
    .filter((manifestPath) => {
      try {
        readFileSync(manifestPath);
        return true;
      } catch {
        return false;
      }
    })
    .map((manifestPath) => JSON.parse(readFileSync(manifestPath, 'utf-8')) as Manifest)
    .sort((a, b) => a.name.localeCompare(b.name));
}

const MANIFESTS = readManifests();
const PUBLISHABLE = MANIFESTS.filter((manifest) => manifest.private !== true).map(
  (manifest) => manifest.name,
);

describe('package manifests', () => {
  it('finds the workspace packages', () => {
    expect(MANIFESTS.length).toBeGreaterThanOrEqual(13);
    expect(PUBLISHABLE).toContain('@agentix-e/micro-kinetic');
    expect(MANIFESTS.some((manifest) => manifest.private === true)).toBe(true);
  });

  it('never declares one library as both a dependency and a peer dependency', () => {
    const offenders = MANIFESTS.flatMap((manifest) => {
      const peers = Object.keys(manifest.peerDependencies ?? {});
      const deps = manifest.dependencies ?? {};
      return peers.filter((name) => name in deps).map((name) => `${manifest.name}: ${name}`);
    });

    expect(offenders).toEqual([]);
  });

  it('publishes every publishable package from scripts/publish.sh', () => {
    const script = readFileSync(join(REPO_ROOT, 'scripts', 'publish.sh'), 'utf-8');
    const listed = [...script.matchAll(/"(@agentix-e\/micro-kinetic[^"]*)"/g)].map(
      (match) => match[1]!,
    );

    expect(listed.filter((name) => !PUBLISHABLE.includes(name))).toEqual([]);
    expect(PUBLISHABLE.filter((name) => !listed.includes(name))).toEqual([]);
  });

  it('keeps one version group over exactly the publishable packages', () => {
    const config = JSON.parse(
      readFileSync(join(REPO_ROOT, '.changeset', 'config.json'), 'utf-8'),
    ) as { linked?: string[][]; fixed?: string[][] };
    const grouped = [...(config.fixed ?? []).flat(), ...(config.linked ?? []).flat()];

    expect(grouped.filter((name) => !PUBLISHABLE.includes(name))).toEqual([]);
    expect(PUBLISHABLE.filter((name) => !grouped.includes(name))).toEqual([]);
  });

  it('exposes the command name the README documents, alongside the canonical one', () => {
    const umbrella = MANIFESTS.find((manifest) => manifest.name === '@agentix-e/micro-kinetic');

    expect(Object.keys(umbrella?.bin ?? {})).toEqual(['micro-kinetic', 'aiops-kinetic']);
  });
});

/**
 * What a consumer receives.
 *
 * The tests above keep the WORKSPACE coherent. These keep the PUBLISHED ARTIFACT honest, which is a
 * different question: npm resolves `files` to decide what a tarball contains, `engines` to decide whether to
 * warn at install time, and `exports` to decide whether a TypeScript consumer sees types or `any`. Every one
 * of those was wrong somewhere in this repository, and none of it is visible from a green test run:
 *
 * 1. `optimize` declared no `files` at all, so `pnpm pack` shipped its `coverage/` HTML report — 71 entries
 *    of internal instrumentation in a package a user installs.
 * 2. No package declared `engines`, while the root (which is `private` and therefore never installed by
 *    anyone) declared `>=22.19.0`. So the floor that makes `undici@8` usable — the one whose absence showed
 *    up as two suites that "could not start a worker" — was invisible to the only people it affects.
 * 3. Only `ai` declared `sideEffects: false`, so eleven packages told every bundler that importing any
 *    symbol might perform I/O.
 * 4. Twelve of thirteen packages had no `repository`, so their npm pages had no source link.
 */

interface PublishableManifest extends Manifest {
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

function readPublishable(): PublishableManifest[] {
  const packagesDir = join(REPO_ROOT, 'packages');
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(packagesDir, entry.name, 'package.json'))
    .filter((manifestPath) => {
      try {
        readFileSync(manifestPath);
        return true;
      } catch {
        return false;
      }
    })
    .map((manifestPath) => JSON.parse(readFileSync(manifestPath, 'utf-8')) as PublishableManifest)
    .filter((manifest) => manifest.private !== true)
    .sort((a, b) => a.name.localeCompare(b.name));
}

const ROOT_MANIFEST = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as {
  engines?: { node?: string };
};

describe('published manifests', () => {
  const publishable = readPublishable();

  it('finds every publishable package, and only publishable ones', () => {
    expect(publishable.length).toBe(12);
    expect(publishable.map((manifest) => manifest.name)).not.toContain(
      '@agentix-e/micro-kinetic-causal',
    );
  });

  it('ships `dist` and nothing a consumer did not ask for', () => {
    for (const manifest of publishable) {
      expect(manifest.files, `${manifest.name} declares no files`).toBeDefined();
      const unexpected = (manifest.files ?? []).filter(
        (entry) => !['dist', 'dist/', 'bin', 'bin/', 'README.md'].includes(entry),
      );
      // `coverage/` in a tarball is the failure this pins; `src/` is the next most common one.
      expect(unexpected, `${manifest.name} publishes ${unexpected.join(', ')}`).toEqual([]);
    }
  });

  it('declares the runtime floor the code actually needs', () => {
    const floor = ROOT_MANIFEST.engines?.node;

    expect(floor).toBe('>=22.19.0');
    for (const manifest of publishable) {
      // The root is `private`, so its `engines` reaches no consumer. A published package's does.
      expect(manifest.engines?.node, `${manifest.name} declares no node floor`).toBe(floor);
    }
  });

  it('tells bundlers that importing a symbol has no side effect', () => {
    for (const manifest of publishable) {
      expect(manifest.sideEffects, `${manifest.name} declares no sideEffects`).toBe(false);
    }
  });

  it('carries the metadata a package page needs', () => {
    for (const manifest of publishable) {
      expect(manifest.description, `${manifest.name} has no description`).toBeTruthy();
      expect(manifest.license, `${manifest.name} has no license`).toBe('MIT');
      expect(manifest.repository, `${manifest.name} has no repository`).toBeTruthy();
      expect(manifest.type, `${manifest.name} is not an ES module package`).toBe('module');
    }
  });

  it('resolves types per module system, and points each at its own declaration file', () => {
    for (const manifest of publishable) {
      const exports = manifest.exports ?? {};
      expect(Object.keys(exports).length, `${manifest.name} exports nothing`).toBeGreaterThan(0);

      for (const [subpath, conditions] of Object.entries(exports)) {
        const map = conditions as Record<string, { types?: string; default?: string }>;
        const where = `${manifest.name}${subpath.slice(1)}`;

        for (const mode of ['import', 'require'] as const) {
          expect(map[mode], `${where} has no "${mode}" condition`).toBeDefined();
          // Within a condition, `types` must come first: a resolver reads top to bottom, and a `types`
          // after `default` is a declaration file no consumer ever sees.
          expect(
            Object.keys(map[mode]!),
            `${where} puts types after another ${mode} condition`,
          ).toEqual(['types', 'default']);
          // A `.d.ts` beside a `type: module` manifest is an ES module declaration; a CommonJS consumer
          // resolving it is refused with TS1479 ("cannot be imported with require"). The `.d.cts` is what
          // makes the `require` half of the package typed, and tsup has always emitted it.
          const expected = mode === 'import' ? '.d.ts' : '.d.cts';
          expect(
            map[mode]!.types!.endsWith(expected),
            `${where} ${mode} types is not ${expected}`,
          ).toBe(true);
        }

        if (subpath === '.') {
          expect(map.import!.default).toBe(manifest.module);
          expect(map.require!.default).toBe(manifest.main);
          expect(map.import!.types).toBe(manifest.types);
        }
      }
    }
  });
});
