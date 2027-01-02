/**
 * Host-boundary fence for the scoring core.
 *
 * The scoring path is a pure function of its inputs: graph, metric windows and options. It must not reach for
 * a provider adapter (LLM or embedding), a storage port, a CLI, a Node host module, or an ambient source of
 * time/randomness — not because those are bad, but because their presence makes the output depend on
 * something the deterministic contract did not fix. This module enforces that fence mechanically:
 *
 * 1. **Imports** — `src/tree`, `src/core`, `src/causal`, `src/kinetic/pipeline` and the two documented
 *    adaptation files (`scenarios.ts`, `input.ts`) may not import host modules, provider packages, `src/ai`,
 *    any storage adapter, `src/kinetic/classifiers` or `src/kinetic/cli`.
 * 2. **Ambient state** — directories that compute scores (`src/tree`, `src/core`, `src/causal`) may not call
 *    `Math.random`, `Date.now`, `new Date`, `performance.now` or read `process.env`. The one exemption is
 *    `src/core/utils/llm-validator.ts`, a transport retry-jitter helper that is never on the scoring path;
 *    it is named here rather than hidden behind a wildcard so a second exemption cannot appear silently.
 *
 * Comments and string literals are stripped lexically before scanning, so documentation that mentions an
 * ambient call is not a violation while a real call is. The report is deterministic: files and violations
 * are sorted, and no paths are absolute.
 *
 * One file in the scanned directories is an ADAPTER boundary rather than scoring code:
 * `src/causal/providers/static-topology.ts` reads topology YAML from disk. It is named in
 * {@link HOST_ADAPTER_FILES} with that reason, beside the ambient exemption, so the fence does not pretend a
 * file-reading provider is pure.
 *
 * @module scoring-contract/host-boundary
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';

import { compareCasePaths } from '../benchmarks/case-order.js';

/** Version of the host-boundary report shape. */
export const HOST_BOUNDARY_SCHEMA_VERSION = 'host-boundary-report/v1';

/** One rule violation in one file. */
export interface HostBoundaryViolation {
  readonly file: string;
  readonly rule: 'host-module' | 'provider-adapter' | 'ambient-nondeterminism';
  readonly detail: string;
}

/** The complete host-boundary report. */
export interface HostBoundaryReport {
  readonly schemaVersion: typeof HOST_BOUNDARY_SCHEMA_VERSION;
  readonly scannedFiles: number;
  readonly violations: readonly HostBoundaryViolation[];
}

/** Directory roots whose imports are fenced. */
const IMPORT_SCAN_DIRECTORIES: readonly string[] = [
  'src/tree',
  'src/core',
  'src/causal',
  'src/kinetic/pipeline',
];

/** Individual files whose imports are fenced (documented adaptation surface). */
const IMPORT_SCAN_FILES: readonly string[] = ['src/kinetic/scenarios.ts', 'src/kinetic/input.ts'];

/** Directory roots whose ambient calls are fenced. */
const AMBIENT_SCAN_DIRECTORIES: readonly string[] = ['src/tree', 'src/core', 'src/causal'];

/** The single file exempt from the ambient rule, and why. */
const AMBIENT_EXEMPT_FILES: ReadonlySet<string> = new Set(['src/core/utils/llm-validator.ts']);

/**
 * Files inside the scanned trees that are host ADAPTERS by design and therefore outside the fence:
 * `src/causal/providers/static-topology.ts` reads topology YAML files from disk (an `ITopologyProvider`
 * implementation), so its `fs`/`path` imports are the adapter's job rather than a scoring-path dependency.
 */
const HOST_ADAPTER_FILES: ReadonlySet<string> = new Set([
  'src/causal/providers/static-topology.ts',
]);

/** Node modules a scoring path must never import. */
const HOST_MODULES: ReadonlySet<string> = new Set([
  'assert',
  'child_process',
  'cluster',
  'crypto',
  'dgram',
  'dns',
  'fs',
  'fs/promises',
  'http',
  'http2',
  'https',
  'net',
  'os',
  'path',
  'stream',
  'tls',
  'url',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
]);

/** Provider SDKs a scoring path must never import. */
const PROVIDER_PACKAGES: readonly string[] = [
  'openai',
  'anthropic',
  '@anthropic-ai/sdk',
  '@google/genai',
  '@zhipuai/sdk',
  'undici',
  'axios',
];

/** Repository source trees a scoring module must never import. */
const FORBIDDEN_TARGETS: readonly string[] = [
  'src/ai/',
  'src/storage-browser/',
  'src/storage-fs/',
  'src/storage-remote/',
  'src/kinetic/classifiers/',
  'src/kinetic/cli/',
];

/** Import forms that name a module. */
const IMPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/** Ambient calls that make a score depend on more than its inputs. */
const AMBIENT_PATTERNS: readonly { readonly name: string; readonly pattern: string }[] = [
  { name: 'Math.random', pattern: '\\bMath\\s*\\.\\s*random\\s*\\(' },
  { name: 'Date.now', pattern: '\\bDate\\s*\\.\\s*now\\s*\\(' },
  { name: 'new Date', pattern: '\\bnew\\s+Date\\s*\\(' },
  { name: 'performance.now', pattern: '\\bperformance\\s*\\.\\s*now\\s*\\(' },
  { name: 'process.env', pattern: '\\bprocess\\s*\\.\\s*env\\b' },
];

/**
 * Blank comments and (optionally) string contents while preserving offsets and newlines.
 *
 * @param source - TypeScript source text.
 * @param blankStrings - When true, string and template literal contents become spaces as well.
 * @returns Text of the same length and line layout, safe for lexical scans.
 */
export function lexStrip(source: string, blankStrings: boolean): string {
  const out: string[] = [];
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
  const emit = (ch: string, mask: boolean): void => {
    out.push(mask && ch !== '\n' ? ' ' : ch);
  };
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    const next = source[index + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        out.push(' ', ' ');
        state = 'line';
        index += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        out.push(' ', ' ');
        state = 'block';
        index += 1;
        continue;
      }
      if (ch === "'") {
        state = 'single';
        emit(ch, blankStrings);
        continue;
      }
      if (ch === '"') {
        state = 'double';
        emit(ch, blankStrings);
        continue;
      }
      if (ch === '`') {
        state = 'template';
        emit(ch, blankStrings);
        continue;
      }
      out.push(ch);
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        out.push('\n');
        state = 'code';
      } else {
        out.push(' ');
      }
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        out.push(' ', ' ');
        state = 'code';
        index += 1;
        continue;
      }
      out.push(ch === '\n' ? '\n' : ' ');
      continue;
    }
    const closing = state === 'single' ? "'" : state === 'double' ? '"' : '`';
    if (ch === '\\') {
      emit(ch, blankStrings);
      if (next !== undefined) {
        emit(next, blankStrings);
        index += 1;
      }
      continue;
    }
    if (ch === closing) {
      state = 'code';
      emit(ch, blankStrings);
      continue;
    }
    emit(ch, blankStrings);
  }
  return out.join('');
}

/** Whether `file` (a repo-relative POSIX path) is inside an ambient-scanned directory. */
function isAmbientScanned(file: string): boolean {
  return AMBIENT_SCAN_DIRECTORIES.some((directory) => file.startsWith(`${directory}/`));
}

/** Classify one import specifier, returning the violation it carries or undefined when it is allowed. */
function classifySpecifier(file: string, specifier: string): HostBoundaryViolation | undefined {
  if (specifier.startsWith('node:') || HOST_MODULES.has(specifier)) {
    return { file, rule: 'host-module', detail: `imports '${specifier}'` };
  }
  if (PROVIDER_PACKAGES.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`))) {
    return { file, rule: 'provider-adapter', detail: `imports '${specifier}'` };
  }
  if (specifier.startsWith('.')) {
    const target = posix
      .normalize(posix.join(posix.dirname(file), specifier))
      .replace(/\.(?:[cm]?js|ts)$/, '');
    for (const forbidden of FORBIDDEN_TARGETS) {
      const bare = forbidden.replace(/\/$/, '');
      if (target === bare || target.startsWith(forbidden)) {
        return {
          file,
          rule: 'provider-adapter',
          detail: `imports '${specifier}' (targets ${target})`,
        };
      }
    }
  }
  return undefined;
}

/**
 * Scan one source file's imports and ambient calls.
 *
 * @param file - Repo-relative POSIX path (used in the violation records and to decide which rules apply).
 * @param source - File text.
 * @returns Violations found in this file, in deterministic order.
 */
export function scanSource(file: string, source: string): HostBoundaryViolation[] {
  const violations: HostBoundaryViolation[] = [];
  const commentFree = lexStrip(source, false);
  for (const pattern of IMPORT_PATTERNS) {
    const regex = new RegExp(pattern.source, 'g');
    for (const match of commentFree.matchAll(regex)) {
      const classification = classifySpecifier(file, match[1]!);
      if (classification !== undefined) violations.push(classification);
    }
  }
  if (isAmbientScanned(file) && !AMBIENT_EXEMPT_FILES.has(file)) {
    const masked = lexStrip(source, true);
    for (const rule of AMBIENT_PATTERNS) {
      const regex = new RegExp(rule.pattern, 'g');
      for (const match of masked.matchAll(regex)) {
        const line = masked.slice(0, match.index).split('\n').length;
        violations.push({
          file,
          rule: 'ambient-nondeterminism',
          detail: `uses ${rule.name} at line ${line}`,
        });
      }
    }
  }
  const unique = new Map<string, HostBoundaryViolation>();
  for (const violation of violations) {
    unique.set(`${violation.rule}|${violation.detail}`, violation);
  }
  return [...unique.values()].sort(
    (left, right) => left.rule.localeCompare(right.rule) || left.detail.localeCompare(right.detail),
  );
}

/** Walk `relativeRoot` under `root`, collecting fenced TypeScript files as POSIX paths. */
function collectFiles(root: string, relativeRoot: string, found: string[]): void {
  const absolute = resolve(root, relativeRoot);
  if (!existsSync(absolute)) return;
  const stats = statSync(absolute);
  if (stats.isFile()) {
    if (relativeRoot.endsWith('.ts') && !relativeRoot.endsWith('.d.ts')) found.push(relativeRoot);
    return;
  }
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const child = `${relativeRoot}/${entry.name}`;
    if (entry.isDirectory()) {
      collectFiles(root, child, found);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      found.push(child.split(sep).join('/'));
    }
  }
}

/**
 * Walk the repository checkout and report every host-boundary violation in the scoring core.
 *
 * @param root - Repository root (the directory that contains `src/`).
 * @returns Sorted violation list plus the number of files actually scanned. A root without `src/` scans zero
 *   files, which the threshold table treats as a failed gate rather than a pass.
 */
export function scanHostBoundary(root: string): HostBoundaryReport {
  const files: string[] = [];
  for (const directory of IMPORT_SCAN_DIRECTORIES) collectFiles(root, directory, files);
  for (const file of IMPORT_SCAN_FILES) collectFiles(root, file, files);
  const uniqueFiles = [...new Set(files)]
    .filter((file) => !HOST_ADAPTER_FILES.has(file))
    .sort(compareCasePaths);
  const violations: HostBoundaryViolation[] = [];
  for (const file of uniqueFiles) {
    const source = readFileSync(resolve(root, file), 'utf8');
    violations.push(...scanSource(file, source));
  }
  return {
    schemaVersion: HOST_BOUNDARY_SCHEMA_VERSION,
    scannedFiles: uniqueFiles.length,
    violations: violations.sort(
      (left, right) =>
        compareCasePaths(left.file, right.file) ||
        compareCasePaths(left.rule, right.rule) ||
        compareCasePaths(left.detail, right.detail),
    ),
  };
}
