/**
 * Guards on the coverage POPULATION and its BAR in the single-package layout.
 *
 * A coverage percentage is meaningless without the population it was computed over. The
 * single package declares one coverage block in the root vitest config: an `include`
 * allow-list naming the files measured, and four thresholds at the repository's bar.
 * The `coverage` script runs that config directly; it must not consult a cache (a cached
 * verdict belongs to another tree) and no workflow may append a flag after `--`.
 * @module __tests__/unit/coverage-population
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');
const BAR = 95;

const rootScripts = (): Record<string, string> => {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  return manifest.scripts ?? {};
};

async function rootCoverage(): Promise<{
  include: readonly string[] | undefined;
  thresholds: Record<string, number> | undefined;
}> {
  const module = (await import(pathToFileURL(resolve(repoRoot, 'vitest.config.ts')).href)) as {
    default?: {
      test?: { coverage?: { include?: readonly string[]; thresholds?: Record<string, number> } };
    };
  };
  const coverage = module.default?.test?.coverage;
  return { include: coverage?.include, thresholds: coverage?.thresholds };
}

describe('the coverage config states its population and its bar', () => {
  it('declares a non-empty include allow-list', async () => {
    const { include } = await rootCoverage();
    expect(include, 'coverage.include is missing').toBeDefined();
    expect((include ?? []).length).toBeGreaterThan(0);
  });

  it('declares all four thresholds at the repository bar', async () => {
    const { thresholds } = await rootCoverage();
    expect(thresholds, 'coverage.thresholds is missing').toBeDefined();
    for (const dimension of ['lines', 'functions', 'branches', 'statements']) {
      expect(thresholds?.[dimension], `${dimension} threshold`).toBeGreaterThanOrEqual(BAR);
    }
  });
});

describe('the coverage command runs the gate, not a cached or merged report', () => {
  it('runs vitest with --coverage directly', () => {
    expect(rootScripts()['coverage']).toBe('vitest run --coverage');
  });

  it('does not forward the flag through a pnpm --filter that could drop it', () => {
    // The old multi-package command used `--filter` and had to forward `--coverage`;
    // the single-package command runs vitest directly, so no forwarding layer exists.
    expect(rootScripts()['coverage']).not.toContain('--filter');
  });

  it('has NO workflow append the flag itself', () => {
    const dir = resolve(repoRoot, '.github/workflows');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.yml'))) {
      const text = readFileSync(resolve(dir, file), 'utf8');
      // A workflow may call `pnpm coverage`; it may not re-add `--coverage` to a test command.
      expect(/pnpm\s+(run\s+)?test[^\n]*--coverage/.test(text), file).toBe(false);
    }
  });
});
