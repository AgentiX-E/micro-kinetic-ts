/**
 * The two `pnpm typecheck` legs cover DIFFERENT file trees, and a claim about which one sees what is a
 * claim about what two configs RESOLVE TO. In the single-package layout:
 *
 *   - `tsconfig.json` (the build config) compiles `src/**` sources, excluding `__tests__`;
 *   - `tsconfig.workspace.json` compiles the `__tests__` trees, root configs, scripts/,
 *     benchmarks/ and integration-tests/, with `noEmit`.
 *
 * Neither parses globs by hand: `ts.parseJsonConfigFileContent` is the function tsc itself uses, so
 * every assertion is about the compiler's own file list. A config change moves a list and this fails.
 *
 * The property that matters most is the last block: EVERY `.ts` file in the tree is in at least one
 * leg's list. A file no compiler reaches is a file whose type errors are invisible — measured before
 * this fence existed, five workflow-run scripts were read by no compiler at all.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const BUILD_CONFIG = 'tsconfig.json';
const WORKSPACE_CONFIG = 'tsconfig.workspace.json';

/** Files a config compiles, as the compiler resolves them — extends, globs, excludes. */
function compiledFiles(configRelative: string): readonly string[] {
  const absolute = path.join(REPO, configRelative);
  const read = ts.readConfigFile(absolute, (file) => readFileSync(file, 'utf-8'));
  if (read.error !== undefined) {
    throw new Error(
      `${configRelative}: ${ts.flattenDiagnosticMessageText(read.error.messageText, ' ')}`,
    );
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(absolute));
  if (parsed.errors.length > 0) {
    throw new Error(
      `${configRelative}: ${ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, ' ')}`,
    );
  }
  return parsed.fileNames.map((file) => path.relative(REPO, file).split(path.sep).join('/'));
}

const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.nx',
  'artifacts',
  '__fixtures__',
  '.dist-cjs',
]);

/** Every .ts/.tsx file in the tree, repository-relative with forward slashes. */
function everyTypeScriptFile(dir = REPO, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const full = path.join(dir, entry);
    const stats = statSync(full, { throwIfNoEntry: false });
    if (stats === undefined) continue;
    if (stats.isDirectory()) everyTypeScriptFile(full, found);
    else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      found.push(path.relative(REPO, full).split(path.sep).join('/'));
    }
  }
  return found;
}

describe('the two typecheck legs cover different trees, and neither covers both', () => {
  it('derives both legs from the typecheck script, rather than assuming filenames', () => {
    const root = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    };
    expect(root.scripts['typecheck']).toContain(`tsc -p ${BUILD_CONFIG} --noEmit`);
    expect(root.scripts['typecheck']).toContain(`tsc -p ${WORKSPACE_CONFIG}`);
  });

  it('the WORKSPACE leg compiles the test trees but NOT the built source entry', () => {
    const files = compiledFiles(WORKSPACE_CONFIG);
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain('src/kinetic/__tests__/unit/typecheck-population.test.ts');
    expect(files).toContain('benchmarks/src/run-fse26.ts');
    expect(files).not.toContain('src/kinetic/index.ts');
  });

  it('the BUILD leg compiles the source entry but NOT the test suites', () => {
    const files = compiledFiles(BUILD_CONFIG);
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain('src/kinetic/index.ts');
    expect(files).toContain('src/core/index.ts');
    expect(files.some((f) => f.includes('__tests__'))).toBe(false);
  });

  it('the two lists are neither equal nor nested, which is why BOTH legs run', () => {
    const workspace = compiledFiles(WORKSPACE_CONFIG);
    const build = compiledFiles(BUILD_CONFIG);
    const workspaceOnly = workspace.filter((f) => !build.includes(f));
    const buildOnly = build.filter((f) => !workspace.includes(f));
    expect(workspaceOnly.length).toBeGreaterThan(0);
    expect(buildOnly.length).toBeGreaterThan(0);
    expect(workspaceOnly).toContain('src/kinetic/__tests__/unit/typecheck-population.test.ts');
    expect(buildOnly).toContain('src/kinetic/index.ts');
  });
});

describe('no TypeScript file in this repository is read by no compiler', () => {
  it('unions the two legs and finds every file in the tree inside it', () => {
    const covered = new Set<string>();
    for (const config of [BUILD_CONFIG, WORKSPACE_CONFIG]) {
      for (const file of compiledFiles(config)) covered.add(file);
    }
    const all = everyTypeScriptFile();
    const uncovered = all.filter((file) => !covered.has(file));
    expect(uncovered, `no compiler reads: ${uncovered.join(', ')}`).toEqual([]);
    expect(all.length).toBeGreaterThanOrEqual(370);
    expect(covered.size).toBeGreaterThanOrEqual(370);
  });

  it('names the trees the walk reaches, so its population is not one directory', () => {
    const all = everyTypeScriptFile();
    for (const file of [
      'vitest.config.ts',
      'scripts/run-prism.ts',
      'src/kinetic/index.ts',
      'src/kinetic/__tests__/unit/typecheck-population.test.ts',
      'benchmarks/src/run-fse26.ts',
      'benchmarks/__tests__/fse26-capability-census.test.ts',
      'integration-tests/src/pipeline.spec.ts',
    ]) {
      expect(all, file).toContain(file);
    }
  });

  it('reads every workflow-run script, which the workspace leg exists for', () => {
    const scripts = everyTypeScriptFile().filter((f) => f.startsWith('scripts/'));
    expect(scripts.length).toBeGreaterThanOrEqual(5);
    const workspace = compiledFiles(WORKSPACE_CONFIG);
    for (const script of scripts) expect(workspace, script).toContain(script);
    expect(workspace).toContain('vitest.config.ts');
  });
});
