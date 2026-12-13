import { defineConfig } from 'vitest/config';

/**
 * The consumer suite: packs the real tarballs and uses them the way a user does.
 *
 * It is a separate config on purpose. The default config's `include` matches `*.test.ts`, and this suite
 * needs `dist/` (it fails loudly without it), so folding it into the per-package test run would either make
 * every package's `test` script depend on a build or turn the packaging gate into a skip. The `pack-consumer`
 * CI job builds first and then runs exactly this file.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['__tests__/consumer/**/*.consumer.ts'],
    // Packing twelve tarballs, unpacking them, and compiling two TypeScript consumers is real work on a real
    // filesystem — not a slow unit test to be hidden behind a timeout.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
