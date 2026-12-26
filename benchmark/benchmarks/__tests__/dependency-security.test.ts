/**
 * Dependency security guard — a resolved dev dependency must not sit inside a known critical CVE range.
 *
 * This is not a lint of package.json's declared range (which can legitimately be broad); it reads the
 * LOCKFILE's resolved version, which is what CI and a fresh `pnpm install --frozen-lockfile` actually
 * install. A guard on the declared range would miss a stale lockfile pinning a vulnerable resolution.
 *
 * The first entry is CVE-2026-140097 / GHSA-p4f5-76q4-ffq7 (Vite dev-server RCE, CVSS 9.1, CISA KEV).
 * It was reported on 2026-11-10 and entered the GitHub Advisory Database on 2026-12-16. Affected 7.x is
 * `>=7.0.0 <7.3.8`; our major line is 7, so the resolved vite must be at least 7.3.8. The advisory also
 * patches 6.4.6 / 8.1.7 / 8.2.5 / 8.3.7, but this repository declares ^7.x, so 7.3.8 is the relevant floor.
 *
 * @module benchmarks/__tests__/dependency-security.test
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

/** Minimum patched version on this repository's major line, per CVE-2026-140097. */
const VITE_FLOOR = [7, 3, 8] as const;

/** Parse `major.minor.patch` from a leading semver, ignoring any peer-dependency suffix. */
function parseSemver(value: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Lexicographic numeric compare of a parsed version against a floor; absent components are 0. */
function atLeast(version: readonly number[], floor: readonly number[]): boolean {
  for (let i = 0; i < floor.length; i += 1) {
    const left = version[i] ?? 0;
    const right = floor[i] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

/** The resolved vite version of the root importer, read from the lockfile (spaces, not `\s`). */
function resolvedViteVersion(lockfile: string): string | null {
  const match = /^ {6}vite:\n {8}specifier: [^\n]+\n {8}version: ([\d.]+)/m.exec(lockfile);
  return match ? match[1]! : null;
}

describe('dependency security guard', () => {
  const lockfile = readFileSync(resolve(ROOT, 'pnpm-lock.yaml'), 'utf8');

  it('resolves vite outside the CVE-2026-140097 vulnerable range', () => {
    const resolved = resolvedViteVersion(lockfile);
    expect(resolved, 'root importer must declare a resolved vite version').not.toBeNull();
    const version = parseSemver(resolved!);
    expect(version, `unparseable vite version ${resolved}`).not.toBeNull();
    expect(
      atLeast(version!, VITE_FLOOR),
      `resolved vite ${resolved} is vulnerable to CVE-2026-140097; require >=7.3.8`,
    ).toBe(true);
  });

  it('keeps the parse strict so the guard cannot pass on a malformed version', () => {
    expect(parseSemver('7.3.8(@types/node@22)(tsx@4)')).toEqual([7, 3, 8]);
    expect(parseSemver('not-a-version')).toBeNull();
    expect(atLeast([7, 3, 7], VITE_FLOOR)).toBe(false);
    expect(atLeast([7, 3, 8], VITE_FLOOR)).toBe(true);
    expect(atLeast([8, 0, 0], VITE_FLOOR)).toBe(true);
    expect(atLeast([7, 2, 99], VITE_FLOOR)).toBe(false);
  });
});
