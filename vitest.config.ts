/**
 * Root test run. In the single-package layout every domain's suite lives under
 * `src/<domain>/__tests__/`; `benchmarks/` stays its own project (pinned root,
 * its own setup and coverage allow-list) and `integration-tests/` stays behind
 * the named `test:integration` command. This file IS the declaration of what
 * `pnpm test` runs; `test-population.test.ts` derives the same set from the tree
 * and asserts the two agree — so the domain list here is discovered, not authored.
 */
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = resolve(here, 'src');

/** One inline Vitest project per domain that carries a `__tests__` tree. */
const domains = readdirSync(src, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(resolve(src, entry.name, '__tests__')))
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((entry) => ({
    test: {
      name: `@agentix-e/micro-kinetic-${entry.name}`,
      root: here,
      globals: true,
      // storage-browser exercises the real BrowserStore against localStorage;
      // every other domain is pure Node. This replaces the per-package
      // vitest.config.ts that used to set jsdom for that one project.
      environment: entry.name === 'storage-browser' ? 'jsdom' : 'node',
      include: [`src/${entry.name}/__tests__/**/*.test.ts`],
      exclude: ['**/__fixtures__/**', '**/__tests__/integration/**'],
    },
  }));

export default defineConfig({
  test: {
    projects: [...domains, 'benchmarks/vitest.config.ts'] as never,
    // One coverage gate over the single package's source tree. The exclude list
    // mirrors the per-domain configs it replaces: barrels, pure type/interfaces
    // and declaration-only files carry no executable logic, and the synthetic
    // data generator / LLM provider adapters are exercised by workflows or need
    // live credentials. Everything left is measured at the repository's 95% bar.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        // Build/test configuration is not product source. It is discovered by
        // `src/**/*.ts` but has no behaviour to cover, and counting its 0%
        // drags a number that should describe the library.
        'src/**/*.config.ts',
        'src/**/index.ts',
        'src/**/types.ts',
        'src/**/types/**',
        'src/**/interfaces/**',
        'src/core/types/**',
        'src/core/interfaces/**',
        'src/core/storage/i-key-value-store.ts',
        'src/core/storage/abstract-store-test.ts',
        'src/kinetic/benchmarks/loaders/types.ts',
        'src/kinetic/benchmarks/synthetic/**',
        'src/kinetic/classifiers/llm-classifier.ts',
        'src/kinetic/signals/trace-provider.ts',
        'src/kinetic/signals/fusion-engine.ts',
        'src/ai/interfaces/**',
      ],
      thresholds: { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
});
