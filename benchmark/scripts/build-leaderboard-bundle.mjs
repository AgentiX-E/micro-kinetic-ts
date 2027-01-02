/**
 * Build the standalone engine bundle the RCABench submission image runs.
 *
 * One file, Node built-ins only: the leaderboard controller mounts a container
 * with `--network none` and no repository checkout, so the runner must carry
 * every module it imports. `benchmarks/src/run-fse26.ts` is the same entry point
 * the FSE'26 workflow executes with `tsx`; bundling it changes only how it is
 * loaded, never its defaults or its arguments.
 *
 * Output: `dist-leaderboard/run-fse26.mjs` (gitignored; built by `pnpm
 * build:leaderboard`, the Dockerfile build stage and the CI build job).
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const OUT_DIR = join(ROOT, 'dist-leaderboard');

mkdirSync(OUT_DIR, { recursive: true });

await build({
  cwd: resolve(ROOT),
  entry: { 'run-fse26': 'benchmarks/src/run-fse26.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: OUT_DIR,
  outExtension: () => ({ js: '.mjs' }),
  bundle: true,
  // Inline every dependency (numpy-ts, ubique, decimal.js, simple-statistics and
  // the repository's own modules): the runtime image has no node_modules.
  noExternal: [/.*/],
  splitting: false,
  sourcemap: false,
  dts: false,
  minify: false,
  treeshake: false,
  clean: true,
});

// Guard the property the `--network none` submission container depends on:
// every import in the bundle is a Node built-in. A dependency left external
// would resolve at build time here and fail to resolve inside the image.
const bundle = readFileSync(join(OUT_DIR, 'run-fse26.mjs'), 'utf-8');
const specifiers = new Set();
// Statement-anchored: prose inside error messages can contain `from "..."`,
// and only a real top-level import statement can resolve a module at runtime.
for (const match of bundle.matchAll(
  /^(?:import\b[^\n]*?\bfrom|import)\s*["']([^"']+)["']/gm,
)) {
  specifiers.add(match[1]);
}
for (const specifier of specifiers) {
  if (specifier.startsWith('node:')) continue;
  if (builtinModules.includes(specifier)) continue;
  console.error(`[leaderboard-bundle] external import: ${specifier}`);
  process.exit(1);
}
console.log(
  `[leaderboard-bundle] OK · dist-leaderboard/run-fse26.mjs · ` +
    `${(bundle.length / 1024).toFixed(1)} KB · ${specifiers.size} built-in imports`,
);
