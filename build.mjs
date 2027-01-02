/**
 * Single-package build: one public entry point, one tsup pass.
 *
 * `@agentix-e/micro-kinetic` exposes every capability through one import
 * (`import { analyze } from '@agentix-e/micro-kinetic'`). The internal domain
 * folders under `src/` stay as module boundaries for maintainers, but they are
 * not separate public entry points: a consumer never has to learn a subpath
 * map. Both module systems and both declaration flavours (`.d.ts` / `.d.cts`)
 * are emitted from the same source pass.
 *
 * After tsup, every `exports` condition in package.json is checked to point at
 * a file that exists, so a renamed entry or a missing declaration fails the
 * build rather than shipping a broken package to consumers.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const ROOT = dirname(fileURLToPath(import.meta.url));

await build({
  cwd: ROOT,
  entry: { index: 'src/kinetic/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  // Shim import.meta.url for the CJS build; version.ts reads it to locate the
  // manifest. Without this the CJS chunk keeps a literal import.meta and throws.
  shims: true,
  splitting: false,
  clean: true,
  sourcemap: true,
  treeshake: false,
  target: 'es2022',
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.js' };
  },
});

// Verify every exports condition resolves to an emitted file.
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
const missing = [];
let conditions = 0;
for (const [subpath, map] of Object.entries(manifest.exports ?? {})) {
  for (const [mode, cond] of Object.entries(map)) {
    for (const [key, target] of Object.entries(cond)) {
      conditions += 1;
      if (!existsSync(resolve(ROOT, target))) missing.push(`${subpath} ${mode}.${key} -> ${target}`);
    }
  }
}
if (missing.length > 0) {
  console.error(`[build] missing exports targets:\n${missing.join('\n')}`);
  process.exit(1);
}
console.log(`[build] OK · ${Object.keys(manifest.exports).length} entry / ${conditions} conditions resolved`);
