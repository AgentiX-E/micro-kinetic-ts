/**
 * Host-boundary fence: lexical stripping, import classification, ambient-state rules and the checkout walk.
 *
 * @module __tests__/unit/scoring-contract-host-boundary
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { lexStrip, scanHostBoundary, scanSource } from '../../scoring-contract/host-boundary.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

describe('lexStrip', () => {
  const sample = [
    'const a = 1; // trailing Math.random()',
    '/* block Date.now()',
    '   still comment process.env */',
    "const s = 'it\\'s fine';",
    'const t = "double \\"quote\\"";',
    'const u = `tpl ${x} \\` tail`;',
    'const d = a / b;',
  ].join('\n');

  it('preserves length and line layout while blanking comments', () => {
    const stripped = lexStrip(sample, false);
    expect(stripped.length).toBe(sample.length);
    expect(stripped.split('\n').length).toBe(sample.split('\n').length);
    expect(stripped).not.toContain('trailing Math.random');
    expect(stripped).not.toContain('block Date.now');
    expect(stripped).not.toContain('still comment');
    expect(stripped).toContain("'it\\'s fine'");
    expect(stripped).toContain('const d = a / b;');
  });

  it('also blanks string and template contents when asked', () => {
    const masked = lexStrip(sample, true);
    expect(masked.length).toBe(sample.length);
    expect(masked).not.toContain('fine');
    expect(masked).not.toContain('double');
    expect(masked).not.toContain('tpl');
    expect(masked).toContain('const a = 1;');
    expect(masked).toContain('const d = a / b;');
  });

  it('terminates cleanly on unterminated comments, strings and templates at EOF', () => {
    for (const source of ["const x = 'open", 'const y = "open', 'const z = `open', '/* open']) {
      const stripped = lexStrip(source, true);
      expect(stripped.length).toBe(source.length);
    }
    // A backslash at end of input cannot consume a character that is not there.
    expect(lexStrip("'abc\\", true).length).toBe(5);
  });

  it('keeps a line comment from swallowing the newline that ends it', () => {
    expect(lexStrip('// gone\ncode', false)).toBe('       \ncode');
  });
});

describe('scanSource — imports', () => {
  const file = 'src/tree/sample.ts';

  it('allows relative imports of pure siblings, core and packages', () => {
    const clean = [
      "import { invariant } from '../../core/index.js';",
      "import type { X } from '../causal/topology-fault-graph.js';",
      "import { mean } from 'simple-statistics';",
      'export * from "../pruning/contribution.js";',
    ].join('\n');
    expect(scanSource(file, clean)).toEqual([]);
  });

  it('flags host modules in static, re-export and dynamic import forms', () => {
    const source = [
      "import { readFileSync } from 'node:fs';",
      "import { join } from 'path';",
      "import type { X } from 'http';",
      'export { y } from "child_process";',
      "const later = await import('axios');",
    ].join('\n');
    const violations = scanSource(file, source);
    expect(violations.map((violation) => violation.rule)).toEqual([
      'host-module',
      'host-module',
      'host-module',
      'host-module',
      'provider-adapter',
    ]);
    expect(violations.map((violation) => violation.detail)).toContain("imports 'node:fs'");
    expect(violations.map((violation) => violation.detail)).toContain("imports 'axios'");
  });

  it('flags provider packages, their subpaths and imports into provider source trees', () => {
    const source = [
      "import OpenAI from 'openai';",
      "import { z } from 'openai/resources';",
      "import Anthropic from '@anthropic-ai/sdk';",
      "import { a } from '../ai/index.js';",
      "import { b } from '../storage-fs/index.js';",
      "import { c } from '../storage-browser/index.js';",
      "import { d } from '../storage-remote/index.js';",
    ].join('\n');
    const violations = scanSource('src/tree/sample.ts', source);
    expect(violations.length).toBe(7);
    expect(violations.every((violation) => violation.rule === 'provider-adapter')).toBe(true);
    expect(violations.map((violation) => violation.detail)).toContain(
      "imports '../ai/index.js' (targets src/ai/index)",
    );
  });

  it('resolves relative imports to the exact forbidden directory and to classifier/cli adapters', () => {
    const fromKinetic = scanSource(
      'src/kinetic/pipeline/sample.ts',
      [
        "import { x } from '../classifiers/llm-classifier.js';",
        "import { c } from '../cli/commands.js';",
      ].join('\n'),
    );
    expect(fromKinetic.map((violation) => violation.detail)).toEqual([
      "imports '../classifiers/llm-classifier.js' (targets src/kinetic/classifiers/llm-classifier)",
      "imports '../cli/commands.js' (targets src/kinetic/cli/commands)",
    ]);

    const exact = scanSource('src/tree/deep/sample.ts', "import { x } from '../../ai';");
    expect(exact).toEqual([
      {
        file: 'src/tree/deep/sample.ts',
        rule: 'provider-adapter',
        detail: "imports '../../ai' (targets src/ai)",
      },
    ]);
  });

  it('ignores imports and ambient calls written in comments or string literals', () => {
    const source = [
      "// import fs from 'node:fs'; Math.random();",
      '/* Date.now() */',
      "const label = 'process.env and node:http in a string';",
      'const tpl = `performance.now()`;',
      "import { invariant } from '../core/index.js';",
    ].join('\n');
    expect(scanSource('src/tree/sample.ts', source)).toEqual([]);
  });
});

describe('scanSource — ambient state', () => {
  it('flags every ambient source in the scoring core with its line', () => {
    const source = [
      'const a = Math.random();',
      'const b = Date.now();',
      'const c = new Date();',
      'const d = performance.now();',
      'const e = process.env.HOME;',
    ].join('\n');
    const violations = scanSource('src/tree/sample.ts', source);
    expect(violations.map((violation) => violation.rule)).toEqual([
      'ambient-nondeterminism',
      'ambient-nondeterminism',
      'ambient-nondeterminism',
      'ambient-nondeterminism',
      'ambient-nondeterminism',
    ]);
    expect(violations.map((violation) => violation.detail)).toEqual([
      'uses Date.now at line 2',
      'uses Math.random at line 1',
      'uses new Date at line 3',
      'uses performance.now at line 4',
      'uses process.env at line 5',
    ]);
  });

  it('collapses repeated matches on the same line into one finding', () => {
    const violations = scanSource('src/tree/sample.ts', 'const a = Date.now() + Date.now();');
    expect(violations.map((violation) => violation.detail)).toEqual(['uses Date.now at line 1']);
  });

  it('exempts the transport retry helper and ignores non-core directories for ambient state', () => {
    expect(scanSource('src/core/utils/llm-validator.ts', 'const jitter = Math.random();')).toEqual(
      [],
    );
    expect(scanSource('src/kinetic/pipeline/sample.ts', 'const t = Date.now();')).toEqual([]);
    expect(scanSource('src/kinetic/scenarios.ts', 'const t = Date.now();')).toEqual([]);
    expect(scanSource('src/causal/sample.ts', 'const t = performance.now();')).toHaveLength(1);
  });
});

describe('scanHostBoundary', () => {
  it('scans the real checkout with zero violations', () => {
    const report = scanHostBoundary(ROOT);
    expect(report.schemaVersion).toBe('host-boundary-report/v1');
    expect(report.violations).toEqual([]);
    expect(report.scannedFiles).toBeGreaterThan(70);
  }, 30_000);

  it('reports zero scanned files for a directory without src, so the gate fails closed', () => {
    const report = scanHostBoundary('/nonexistent/repository-root');
    expect(report.scannedFiles).toBe(0);
    expect(report.violations).toEqual([]);
  });

  it('walks only source files, skips tests/declarations/adapters, and sorts violations', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-boundary-'));
    try {
      const write = (relative: string, content: string): void => {
        const absolute = join(root, relative);
        mkdirSync(join(absolute, '..'), { recursive: true });
        writeFileSync(absolute, content, 'utf8');
      };
      write(
        'src/tree/ok.ts',
        "import { invariant } from '../core/index.js';\nconst x = invariant;\n",
      );
      write('src/tree/bad.ts', "import fs from 'fs';\nconst t = Date.now();\n");
      write('src/tree/__tests__/ignored.test.ts', "import fs from 'node:fs';\n");
      write('src/tree/types.d.ts', "import fs from 'node:fs';\n");
      write('src/tree/readme.txt', 'not source');
      write('src/core/ok.ts', 'export const one = 1;\n');
      write('src/causal/providers/static-topology.ts', "import fs from 'fs';\n");
      write('src/kinetic/scenarios.ts', "import os from 'node:os';\n");
      write('src/kinetic/pipeline/clean.ts', 'export const two = 2;\n');
      write('src/kinetic/pipeline/__tests__/nested.test.ts', "import fs from 'node:fs';\n");
      const report = scanHostBoundary(root);
      expect(report.scannedFiles).toBe(5);
      expect(report.violations.map((violation) => [violation.file, violation.rule])).toEqual([
        ['src/kinetic/scenarios.ts', 'host-module'],
        ['src/tree/bad.ts', 'ambient-nondeterminism'],
        ['src/tree/bad.ts', 'host-module'],
      ]);
      expect(report.violations[0]!.detail).toBe("imports 'node:os'");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
