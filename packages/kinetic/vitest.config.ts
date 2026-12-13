import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vitest/config';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@agentix-e/micro-kinetic': resolve(__dirname, 'src/index.ts'),
      '@agentix-e/micro-kinetic-core': resolve(__dirname, '../core/src/index.ts'),
      '@agentix-e/micro-kinetic-ai': resolve(__dirname, '../ai/src/index.ts'),
      '@agentix-e/micro-kinetic-tree': resolve(__dirname, '../tree/src/index.ts'),
      '@agentix-e/micro-kinetic-cutting': resolve(__dirname, '../cutting/src/index.ts'),
      '@agentix-e/micro-kinetic-noise': resolve(__dirname, '../noise/src/index.ts'),
      '@agentix-e/micro-kinetic-scaling': resolve(__dirname, '../scaling/src/index.ts'),
      '@agentix-e/micro-kinetic-wave': resolve(__dirname, '../wave/src/index.ts'),
      '@agentix-e/micro-kinetic-optimize': resolve(__dirname, '../optimize/src/index.ts'),
      '@agentix-e/micro-kinetic-storage-fs': resolve(__dirname, '../storage-fs/src/index.ts'),
      '@agentix-e/micro-kinetic-storage-browser': resolve(
        __dirname,
        '../storage-browser/src/index.ts',
      ),
      '@agentix-e/micro-kinetic-storage-remote': resolve(
        __dirname,
        '../storage-remote/src/index.ts',
      ),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['__tests__/**/*.test.ts', '__tests__/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/index.ts',
        'src/**/index.ts',
        // Type-only module: every export is an `interface`/`type` declaration, so
        // it emits no runtime code and can never contribute a covered statement.
        // This is the only exclusion in `src/benchmarks/loaders/`: the dataset
        // loaders (fse26, rcaeval, aiops2025, rca100) are all measured — each one
        // reads a case directory, so each is testable from synthetic fixtures.
        'src/benchmarks/loaders/types.ts',
        'src/benchmarks/synthetic/**',
        // LLM classifier — requires DEEPSEEK_API_KEY, prompt builder tested via integration
        'src/classifiers/llm-classifier.ts',
        // Signal collectors — tested via RCAEval pipeline, not unit tests
        'src/signals/trace-provider.ts',
        'src/signals/fusion-engine.ts',
      ],
      // Kinetic is an umbrella/integration package — covers DI wiring, CLI, pipeline,
      // benchmark runner, and metrics. Every loader is measured; see the exclusion
      // list above for the two modules that are not, and why.
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
});
