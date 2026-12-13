/**
 * The umbrella's public surface — measured against the packages it is built from.
 *
 * The product claim behind a single umbrella package is that a user installs ONE name and reaches the whole
 * engine. That claim is invisible to every other test in this repository: each package is tested through its
 * own `src`, and the umbrella's `export *` lines are trusted rather than counted. So a package can be
 * declared as a dependency, bundled into the published tarball, imported internally — and still be absent
 * from the namespace the user actually receives. That is what had happened: `ai` was a declared dependency
 * whose 57 runtime exports were reachable only by installing a second package name, and `optimize`/the three
 * storage packages were not dependencies at all.
 *
 * Two invariants, both counted rather than asserted by inspection:
 *
 * 1. **Completeness** — every runtime export of every product package is a property of the umbrella.
 * 2. **Unambiguity** — no name is exported by two product packages without an explicit decision here. An
 *    ambiguous name inside `export *` is DROPPED silently by the ESM spec, so the failure mode is a symbol
 *    that vanishes from the product the day a sibling starts exporting the same word.
 *
 * `causal` is deliberately outside both: it is `private`, exists for the measurement harness
 * (`benchmarks/src/rcaeval-topology.ts` uses its `StaticTopologyProvider`), and must not reach users.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as ai from '../../../ai/src/index.js';
import * as core from '../../../core/src/index.js';
import * as cutting from '../../../cutting/src/index.js';
import * as noise from '../../../noise/src/index.js';
import * as optimize from '../../../optimize/src/index.js';
import * as scaling from '../../../scaling/src/index.js';
import * as storageBrowser from '../../../storage-browser/src/index.js';
import * as storageFs from '../../../storage-fs/src/index.js';
import * as storageRemote from '../../../storage-remote/src/index.js';
import * as tree from '../../../tree/src/index.js';
import * as wave from '../../../wave/src/index.js';
import * as umbrella from '../../src/index.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every package a user is meant to reach through the umbrella, keyed by its directory name. */
const PRODUCT_PACKAGES: Readonly<Record<string, Record<string, unknown>>> = {
  core,
  ai,
  tree,
  cutting,
  noise,
  scaling,
  wave,
  optimize,
  'storage-fs': storageFs,
  'storage-browser': storageBrowser,
  'storage-remote': storageRemote,
};

const UMBRELLA_KEYS = new Set(Object.keys(umbrella));

/**
 * Names that two product packages both export, mapped to the SINGLE package the umbrella honours.
 *
 * Empty is the correct state: a shared name is either a coincidence that should be renamed at its source, or
 * a deliberate alias declared here with a comment. The two entries that stood before this iteration were a
 * genuine shape collision — `DEFAULT_RETRY_CONFIG` was an `LLMRetryConfig` in `core` and an
 * `EmbeddingRetryConfig` in `ai` — and neither was honoured by name; both were renamed to say which retry
 * they configure.
 */
const RESOLVED_DUPLICATES: Readonly<Record<string, string>> = {};

interface Manifest {
  readonly name: string;
  readonly private?: boolean;
  readonly dependencies?: Record<string, string>;
}

function readManifest(directory: string): Manifest {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages', directory, 'package.json'), 'utf-8'),
  ) as Manifest;
}

describe('the umbrella surface', () => {
  it('re-exports every runtime symbol of every product package', () => {
    const missing = Object.entries(PRODUCT_PACKAGES).flatMap(([directory, namespace]) =>
      Object.keys(namespace)
        .filter((key) => !UMBRELLA_KEYS.has(key))
        .map((key) => `${directory}.${key}`),
    );

    // A name that is missing here is a capability the user cannot reach with the package they installed.
    expect(missing).toEqual([]);
  });

  it('honours every name that two product packages both export, explicitly', () => {
    const owners = new Map<string, string[]>();
    for (const [directory, namespace] of Object.entries(PRODUCT_PACKAGES)) {
      for (const key of Object.keys(namespace)) {
        owners.set(key, [...(owners.get(key) ?? []), directory]);
      }
    }

    // A name two packages export as THE SAME BINDING (`tree` re-exporting `core`'s PRISM poolings) is not a
    // collision: the ESM specification resolves it to one binding, and so would the user. Only two DIFFERENT
    // values wearing one name are ambiguous — and an ambiguous name inside `export *` is dropped.
    const duplicated = [...owners.entries()].filter(([key, directories]) => {
      const values = directories.map((directory) => PRODUCT_PACKAGES[directory]![key]);
      return values.some((value) => value !== values[0]);
    });
    const undeclared = duplicated
      .filter(([key]) => !(key in RESOLVED_DUPLICATES))
      .map(([key, directories]) => `${key}: ${directories.join(' + ')}`);

    // An ambiguous `export *` name is dropped by the specification, not reported by the bundler.
    expect(undeclared).toEqual([]);

    for (const [key, directory] of Object.entries(RESOLVED_DUPLICATES)) {
      const owner = owners.get(key) ?? [];
      expect(owner, `${key} is declared as ${directory}'s but is not shared`).toContain(directory);
      // The honoured value must be that package's, not a sibling's with a compatible-looking shape.
      expect(umbrella[key as keyof typeof umbrella]).toBe(PRODUCT_PACKAGES[directory]![key]);
    }
  });

  it('declares exactly the packages whose surface it publishes', () => {
    const manifest = readManifest('kinetic');
    const declared = Object.keys(manifest.dependencies ?? {})
      .filter((name) => name.startsWith('@agentix-e/micro-kinetic'))
      .map((name) =>
        name.replace('@agentix-e/micro-kinetic-', '').replace('@agentix-e/micro-kinetic', ''),
      )
      .sort();

    // Symmetric on purpose: a declared-but-unexported package is a tarball the user pays for and cannot
    // use; an exported-but-undeclared one is an import that resolves in the monorepo and 404s on npm.
    expect(declared).toEqual(Object.keys(PRODUCT_PACKAGES).sort());
  });

  it('keeps the measurement-only causal module out of the product', () => {
    const causal = readManifest('causal');
    const umbrella = readManifest('kinetic');

    expect(causal.private).toBe(true);
    expect(Object.keys(umbrella.dependencies ?? {})).not.toContain(causal.name);
  });
});
