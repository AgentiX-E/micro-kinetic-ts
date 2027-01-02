/**
 * The umbrella's public surface — measured against the domains it is built from.
 *
 * The product claim behind a single package is that a user installs ONE name and reaches the whole
 * engine. That claim is invisible to every other test in this repository: each domain is tested through
 * its own `src`, and the umbrella's `export *` lines are trusted rather than counted. So a domain can
 * be imported internally — and still be absent from the namespace the user actually receives.
 *
 * Two invariants, both counted rather than asserted by inspection:
 *
 * 1. **Completeness** — every runtime export of every domain is a property of the umbrella.
 * 2. **Unambiguity** — no name is exported by two domains without an explicit decision here. An
 *    ambiguous name inside `export *` is DROPPED silently by the ESM spec, so the failure mode is a symbol
 *    that vanishes from the product the day a sibling starts exporting the same word.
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

/** Every domain a user is meant to reach through the single entry, keyed by its directory name. */
const PRODUCT_PACKAGES: Readonly<Record<string, Record<string, unknown>>> = {
  core,
  ai,
  tree,
  cutting,
  noise,
  scaling,
  wave,
  causal,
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

  it('publishes exactly one root entry and no subpaths', () => {
    const manifest = readRootManifest();
    // One package, one import: every domain is reachable through `@agentix-e/micro-kinetic`
    // itself, so there is no subpath map to learn or keep in sync with the source tree.
    expect(Object.keys(manifest.exports ?? {})).toEqual(['.']);
  });

  it('exposes the causal direction providers through the same root entry', () => {
    const causalKeys = Object.keys(causal);
    // Non-vacuity: causal really does own symbols, and they are all reachable from
    // the one public entry rather than from a separate subpath.
    expect(causalKeys.length).toBeGreaterThan(0);
    for (const key of causalKeys) expect(UMBRELLA_KEYS.has(key)).toBe(true);
  });
});
