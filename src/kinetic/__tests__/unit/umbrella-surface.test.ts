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

import * as ai from '../../../ai/index.js';
import * as causal from '../../../causal/index.js';
import * as core from '../../../core/index.js';
import * as cutting from '../../../cutting/index.js';
import * as noise from '../../../noise/index.js';
import * as optimize from '../../../optimize/index.js';
import * as scaling from '../../../scaling/index.js';
import * as storageBrowser from '../../../storage-browser/index.js';
import * as storageFs from '../../../storage-fs/index.js';
import * as storageRemote from '../../../storage-remote/index.js';
import * as tree from '../../../tree/index.js';
import * as wave from '../../../wave/index.js';
import * as umbrella from '../../index.js';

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
  readonly exports?: Record<string, unknown>;
}

function readRootManifest(): Manifest {
  return JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as Manifest;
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

  it('exports a subpath for exactly the domains whose surface it publishes', () => {
    const manifest = readRootManifest();
    // Every product domain is reachable through its own subpath, so a user who
    // installs the one package can import each namespace without a second name.
    // `'.'` is the umbrella entry (kinetic); the symmetric check catches both a
    // domain with no subpath and a subpath no product domain backs.
    const subpaths = Object.keys(manifest.exports ?? {})
      .filter((key) => key !== '.' && key !== './kinetic' && key !== './causal')
      .map((key) => key.replace(/^\.\//, ''))
      .sort();
    expect(subpaths).toEqual(Object.keys(PRODUCT_PACKAGES).sort());
  });

  it('keeps the measurement-only causal module out of the umbrella entry', () => {
    // `causal` is published at its own `./causal` subpath — the measurement
    // harness (`StaticTopologyProvider`) imports it — but NONE of its symbols
    // are re-exported by the umbrella `'.'` entry. That is the single-package
    // equivalent of "private package, absent from the umbrella's dependencies":
    // a user importing the top-level name cannot pull the causal provider in
    // by accident, while the harness keeps its explicit path.
    const manifest = readRootManifest();
    expect(Object.keys(manifest.exports ?? {})).toContain('./causal');

    const causalOnly = Object.keys(causal).filter(
      (key) => !Object.values(PRODUCT_PACKAGES).some((ns) => key in ns),
    );
    // Non-vacuity: causal really does own symbols the product does not, and
    // none of them leaked into the umbrella namespace.
    expect(causalOnly.length).toBeGreaterThan(0);
    const leaked = causalOnly.filter((key) => UMBRELLA_KEYS.has(key));
    expect(leaked).toEqual([]);
  });
});
