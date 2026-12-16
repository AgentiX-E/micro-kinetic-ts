/**
 * Guard on the population of a ROOT-LEVEL `vitest` run — i.e. of `pnpm test`.
 *
 * In the single-package layout every domain's suite lives under `src/<domain>/__tests__/`,
 * declared as an inline Vitest project by the root config; `benchmarks/` is a separate
 * project file and `integration-tests/` is excluded behind the named `test:integration`
 * command. The root command carries NO coverage threshold, so its population is a
 * claim in its own right. The rules here are structural and their population is DERIVED:
 *
 * - every domain that carries a `__tests__` tree is an inline project of the root run;
 * - `benchmarks/` is declared by path and exists;
 * - `integration-tests/` is absent from the root run and covered by a NAMED command;
 * - the deprecated `vitest.workspace.ts` form is gone.
 *
 * A domain whose tests are silently dropped fails here rather than passing thousands
 * of tests green — the defect this fence was written for.
 * @module __tests__/unit/test-population
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');

/** Domain directories under src/ that carry a __tests__ tree, derived from the tree. */
function testDomains(): string[] {
  const src = resolve(repoRoot, 'src');
  return readdirSync(src, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(resolve(src, e.name, '__tests__')))
    .map((e) => e.name)
    .sort();
}

/** The root config's inline project names and declared project-file paths. */
async function declaredByRoot(): Promise<{ names: string[]; files: string[] }> {
  const module = (await import(pathToFileURL(resolve(repoRoot, 'vitest.config.ts')).href)) as {
    default?: { test?: { projects?: readonly unknown[] } };
  };
  const projects = module.default?.test?.projects ?? [];
  const names: string[] = [];
  const files: string[] = [];
  for (const one of projects) {
    if (typeof one === 'string') files.push(one.replace(/^\.\//, ''));
    else if (one && typeof one === 'object' && 'test' in one) {
      const t = (one as { test?: { name?: string } }).test;
      if (t?.name) names.push(t.name);
    }
  }
  return { names: names.sort(), files: files.sort() };
}

function scripts(): Record<string, string> {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  return manifest.scripts ?? {};
}

describe('a root-level vitest run states its population, and its exclusions have names', () => {
  it('declares one inline project per test-bearing domain, derived from src/', async () => {
    const { names } = await declaredByRoot();
    const expected = testDomains()
      .map((d) => `@agentix-e/micro-kinetic-${d}`)
      .sort();
    expect(names).toEqual(expected);
    expect(names.length).toBeGreaterThanOrEqual(10);
  });

  it('declares the benchmarks project file and it exists with an include', async () => {
    const { files } = await declaredByRoot();
    expect(files).toContain('benchmarks/vitest.config.ts');
    const module = (await import(
      pathToFileURL(resolve(repoRoot, 'benchmarks/vitest.config.ts')).href
    )) as { default?: { test?: { include?: readonly string[] } } };
    expect((module.default?.test?.include ?? []).length).toBeGreaterThan(0);
  });

  it('keeps integration-tests out of the root run under a NAMED command', async () => {
    const { files, names } = await declaredByRoot();
    expect(files.some((f) => f.startsWith('integration-tests/'))).toBe(false);
    expect(names.some((n) => n.includes('integration'))).toBe(false);
    expect(scripts()['test:integration']).toContain('--config integration-tests/vitest.config.ts');
    expect(scripts()['test:all']).toContain('pnpm test:integration');
  });

  it('has removed the DEPRECATED workspace file rather than amending it', () => {
    for (const deprecated of [
      'vitest.workspace.ts',
      'vitest.workspace.js',
      'vitest.workspace.mts',
    ]) {
      expect(existsSync(resolve(repoRoot, deprecated)), deprecated).toBe(false);
    }
    expect(existsSync(resolve(repoRoot, 'vitest.config.ts'))).toBe(true);
  });

  it('keeps every declared project reachable from a package.json script', () => {
    const every = scripts();
    expect(every['test']).toContain('vitest');
    expect(every['test:all']).toContain('pnpm test');
  });
});
