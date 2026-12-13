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
