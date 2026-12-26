/**
 * Single-package build: one tsup pass with one entry per subpath export.
 *
 * `splitting: true` is essential — without it, each entry bundles its own copy of
 * shared classes, so `import { Container } from '@agentix-e/micro-kinetic'` and
 * `import { Container } from '@agentix-e/micro-kinetic/core'` would be different
 * constructors and every `instanceof` / DI token check would break. With sharing
 * on, the entries reference the same chunk and class identity is preserved in
 * both ESM and CJS. Both formats and both declaration flavours (.d.ts / .d.cts)
 * are emitted from the same source pass.
 *
 * After tsup, every `exports` condition in package.json is checked to point at a
 * file that exists, so a renamed entry or a missing declaration fails the build
 * rather than shipping a broken subpath to consumers.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DOMAINS = [
  'core', 'tree', 'cutting', 'noise', 'scaling', 'wave', 'ai', 'causal',
  'optimize', 'storage-browser', 'storage-fs', 'storage-remote', 'kinetic',
];

const entry = { index: 'src/kinetic/index.ts' };
for (const domain of DOMAINS) entry[`${domain}/index`] = `src/${domain}/index.ts`;

await build({
  cwd: ROOT,
  entry,
  format: ['esm', 'cjs'],
  dts: true,
  // Shim import.meta.url for the CJS build; version.ts reads it to locate the
  // manifest. Without this the CJS chunk keeps a literal import.meta and throws.
  shims: true,
  splitting: true,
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
console.log(`[build] OK · ${Object.keys(manifest.exports).length} subpaths / ${conditions} conditions resolved`);
