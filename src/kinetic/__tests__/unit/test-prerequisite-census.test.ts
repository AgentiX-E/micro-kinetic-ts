/**
 * Every repository path the test suites resolve is a declared, existing
 * prerequisite.
 *
 * A suite that reads a file by a hard-coded repository path fails with a bare
 * `ENOENT` when that file moves or is deleted — a failure that looks like a
 * broken environment rather than a missing prerequisite. This census derives
 * the population from the suites' own sources, so a new prerequisite cannot
 * arrive without being counted, and asserts every one of them exists.
 *
 * @module __tests__/unit/test-prerequisite-census
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');

/**
 * Every `.ts` under any project's `__tests__` tree, plus the integration project's own sources.
 *
 * Discovered rather than listed, for the reason `vitest.config.ts` discovers its projects: a list of suites
 * is a copy that goes stale, and the population here has to include a suite added tomorrow.
 *
 * @returns Repository-relative paths, sorted.
 */
function suiteSources(): string[] {
  const found: string[] = [];
  const srcDir = resolve(repoRoot, 'src');
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const tests = resolve(srcDir, entry.name, '__tests__');
    if (existsSync(tests)) collect(tests, `src/${entry.name}/__tests__`, found);
  }
  const benchmarks = resolve(repoRoot, 'benchmarks/__tests__');
  if (existsSync(benchmarks)) collect(benchmarks, 'benchmarks/__tests__', found);
  const integration = resolve(repoRoot, 'integration-tests/src');
  if (existsSync(integration)) collect(integration, 'integration-tests/src', found);
  return found.filter((f) => !f.endsWith(SELF)).sort();
}

/** Append every `.ts` under `dir` to `out`, as a repository-relative path. */
function collect(dir: string, prefix: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) collect(resolve(dir, entry.name), child, out);
    else if (entry.name.endsWith('.ts')) out.push(child);
  }
}

/** This census's own file, excluded from its population: see `suiteSources`. */
const SELF = 'test-prerequisite-census.test.ts';

const suites = suiteSources();

/**
 * Every `resolve(repoRoot, '<path>')` literal in a suite source.
 *
 * Textual because that is what the dependency IS: a suite computes its root from its own
 * location and hands it to `resolve`; the literal is the whole declaration. The literal must be
 * PATH-SHAPED so the pattern written out in this docblock is not itself read as a prerequisite.
 *
 * @param source - A suite's TypeScript source.
 * @returns The distinct literals, in source order.
 */
function repoPathLiterals(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/resolve\(\s*repoRoot\s*,\s*'([A-Za-z0-9._/-]+)'/g)) {
    if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

describe('every repository path a suite resolves is a declared, existing prerequisite', () => {
  it('derives the population from the suites, and finds it non-trivial', () => {
    expect(suites.length).toBeGreaterThan(100);
    const paths = suites.flatMap((s) =>
      repoPathLiterals(readFileSync(resolve(repoRoot, s), 'utf8')),
    );
    expect(paths.length).toBeGreaterThanOrEqual(3);
    expect(paths).toContain('package.json');
    expect(paths).toContain('.github/workflows');
  });

  it('finds every one of them present', () => {
    const missing: string[] = [];
    for (const suite of suites) {
      for (const path of repoPathLiterals(readFileSync(resolve(repoRoot, suite), 'utf8'))) {
        if (!existsSync(resolve(repoRoot, path))) missing.push(`${path}  <-  ${suite}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
