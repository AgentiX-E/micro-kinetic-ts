/**
 * The runtime floor the repository declares, held to the runtime that is running the suite.
 *
 * ## Why a test and not a README line
 *
 * `package.json` says `engines.node: >=22.19.0`, and pnpm prints that as a WARNING and then installs
 * anyway. What follows is not a warning. `undici@8`'s decompress interceptor calls
 * `zlib.createZstdDecompress(...).bind(zlib)` at MODULE LOAD, and that function first exists in Node 22.15.
 * On 22.13 the require throws `TypeError: Cannot read properties of undefined (reading 'bind')`, and
 * because the require happens inside a vitest fork, the failure surfaces as
 *
 *     [vitest-pool]: Failed to start forks worker for test files .../browser-store.test.ts
 *
 * with **zero tests run** and an `Errors 1` line that a reader has to decode. Measured on 2026-12-13 in the
 * development sandbox: Node 22.13.1 → that error; Node 22.20.0 → 22/22 tests pass in 20 ms. The same suite
 * had been read as "flaky under load" for two runs before the stack was read to the bottom.
 *
 * A floor that only a warning states is a floor nobody can act on, and the cost of getting this wrong is a
 * misdiagnosis that sends an engineer hunting for a race condition in code that never ran. So the floor is
 * asserted here, where it fails with one sentence that names the version, the requirement and the cause.
 *
 * ## Why the comparison is written out rather than imported
 *
 * A semver dependency for one comparison in a test would be a dependency the product does not need, and
 * `semver.satisfies` would then have to be trusted about a range this file writes. The range the
 * repository declares is one lower bound (`>=X.Y.Z`); parsing exactly that form and refusing anything else
 * is both smaller and stricter — a change to the manifest's shape fails here rather than being silently
 * mis-parsed.
 *
 * @module __tests__/unit/runtime-floor
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');

/**
 * Split a dotted version into its three numeric parts.
 *
 * @param version - A version such as `22.20.0`, optionally prefixed with `v`.
 * @returns The three parts, in order.
 * @throws Error when the string is not a three-part numeric version.
 */
function parts(version: string): [number, number, number] {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) throw new Error(`not a three-part numeric version: '${version}'`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Whether `running` is at or above `floor`.
 *
 * @param running - The version in use.
 * @param floor - The minimum acceptable version.
 * @returns True when `running >= floor`.
 */
function atLeast(running: string, floor: string): boolean {
  const [a, b] = [parts(running), parts(floor)];
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

describe('the declared Node floor', () => {
  it('is a single lower bound, so this file can parse it', () => {
    const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      engines?: { node?: string };
    };
    const range = manifest.engines?.node;
    expect(range, 'package.json must declare engines.node').toBeTruthy();
    // Exactly the form this file implements. A range with an upper bound, a caret or a disjunction is a
    // different declaration and must be read by something that understands it, not by a regex here.
    expect(range).toMatch(/^>=\d+\.\d+\.\d+$/);
  });

  it('is satisfied by the runtime running this suite', () => {
    const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      engines: { node: string };
    };
    const floor = manifest.engines.node.slice(2);
    const running = process.versions.node;
    expect(
      atLeast(running, floor),
      `this suite is running on Node ${running}, but the repository declares >=${floor}. Below that floor ` +
        'undici@8 cannot load (`zlib.createZstdDecompress` is undefined before 22.15), so a vitest fork ' +
        'dies with "Failed to start forks worker" and reports zero tests. Install a supported Node before ' +
        'reading a red suite as a code failure.',
    ).toBe(true);
  });

  it('compares versions numerically, not lexically', () => {
    // The regression this guards: `'22.9.0' > '22.19.0'` is TRUE as a string comparison, so a stringly
    // written floor would accept the very version this file exists to refuse.
    expect(atLeast('22.9.0', '22.19.0')).toBe(false);
    expect(atLeast('22.19.0', '22.19.0')).toBe(true);
    expect(atLeast('22.19.1', '22.19.0')).toBe(true);
    expect(atLeast('23.0.0', '22.19.0')).toBe(true);
    expect(atLeast('21.99.99', '22.19.0')).toBe(false);
    expect(() => parts('22.19')).toThrow(/not a three-part numeric version/);
  });
});
