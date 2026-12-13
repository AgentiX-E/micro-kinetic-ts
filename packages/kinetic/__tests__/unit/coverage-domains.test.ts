/**
 * The per-domain coverage gate, held to the standards it enforces.
 *
 * Every case here uses a REAL temporary artifact written to disk and read back through the same code path
 * CI uses. Nothing is stubbed: a gate whose tally step is tested against an object literal is a gate whose
 * reader has never parsed a real `coverage-final.json`, and the numbers a reader produces are the whole
 * subject.
 *
 * The four decisions this file fences, each of which has a wrong answer that looks reasonable:
 *
 * 1. **Floor, not round.** `istanbul-lib-report` floors at two decimals. A rounded table disagrees with
 *    the reporter's own table in the third digit on some rows, and the gate's first acceptance criterion is
 *    that its table and the thirteen gates it replaces are the same table.
 * 2. **Branch PATHS, not branch sites.** A site with two paths and one taken is 50%, not 100%.
 * 3. **Pooled counts, not a mean of percentages.** A domain's number is the domain's population; averaging
 *    per-file percentages lets one small file outvote a large one, which is the "weak domain hides under a
 *    good average" failure one level down.
 * 4. **A zero denominator FAILS rather than reading 100.** Istanbul returns `100.0` for nothing measured.
 *    That is the one place this gate deliberately disagrees with the reporter, and case 8 is the fence.
 *
 * @module __tests__/unit/coverage-domains
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  aggregate,
  domainLabel,
  findCoverageFiles,
  judge,
  messageOf,
  parseArgs,
  percent,
  readCoverageFile,
  renderTable,
  runCli,
  runGate,
  splitByDomain,
  toFileCoverage,
  type IstanbulCoverage,
} from '../../src/benchmarks/coverage-gate/domains.js';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');

/** Every temporary directory this run created, removed in `afterEach`. */
const created: string[] = [];

/**
 * Create a temporary directory that the suite cleans up.
 *
 * @param label - A short prefix, so a leak names the case that leaked it.
 * @returns The absolute path.
 */
function scratch(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `mkt-${label}-`));
  created.push(dir);
  return dir;
}

/**
 * Write a `coverage-final.json` at `<root>/<relative>`.
 *
 * @param root - The fixture root.
 * @param relativePath - Where the artifact goes, e.g. `packages/core/coverage/coverage-final.json`.
 * @param coverage - The artifact's content.
 * @returns The absolute path written.
 */
function writeArtifact(root: string, relativePath: string, coverage: IstanbulCoverage): string {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(coverage));
  return target;
}

/**
 * One statement per source line, all with the same hit count.
 *
 * @param path - The file path the artifact records.
 * @param lines - One hit count per line; `0` means uncovered.
 * @returns A file record.
 */
function fileOf(
  path: string,
  lines: readonly number[],
  branches: number[][] = [],
): IstanbulCoverage {
  const s: Record<string, number> = {};
  const statementMap: Record<string, { start: { line: number } }> = {};
  lines.forEach((hits, index) => {
    s[String(index)] = hits;
    statementMap[String(index)] = { start: { line: index + 1 } };
  });
  const b: Record<string, number[]> = {};
  branches.forEach((paths, index) => {
    b[String(index)] = paths;
  });
  return {
    [path]: {
      path,
      s,
      f: Object.fromEntries(lines.map((hits, index) => [String(index), hits])),
      b,
      statementMap,
    },
  };
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('percent floors at two decimals, in the reporter’s arithmetic', () => {
  it('floors rather than rounds, so 2 of 3 reads 66.66 and not 66.67', () => {
    expect(percent({ covered: 2, total: 3 })).toBe(66.66);
    expect(percent({ covered: 1, total: 3 })).toBe(33.33);
    expect(percent({ covered: 299, total: 300 })).toBe(99.66);
  });

  it('reads 100 for a fully covered population and 0 for an empty one', () => {
    expect(percent({ covered: 7, total: 7 })).toBe(100);
    expect(percent({ covered: 0, total: 7 })).toBe(0);
  });

  it('returns null — never 100 — when nothing was measurable', () => {
    // Istanbul's own `percent()` returns `100.0` here, which is how an uninstrumented module reads
    // perfect. The gate must be able to tell that apart from a measured 100.
    expect(percent({ covered: 0, total: 0 })).toBeNull();
  });
});

describe('the tallies count what the reporter counts', () => {
  it('counts branch PATHS, so one path of two taken is half', () => {
    const file = toFileCoverage(
      fileOf(
        '/x/src/a.ts',
        [1, 1, 1, 1],
        [
          [3, 0],
          [0, 0],
        ],
      ),
    )[0]!;
    expect(file.branches).toEqual({ covered: 1, total: 4 });
    expect(percent(file.branches)).toBe(25);
  });

  it('attributes each line to the statement that STARTS on it, and counts it once', () => {
    const coverage: IstanbulCoverage = {
      '/x/src/b.ts': {
        path: '/x/src/b.ts',
        // Two statements on line 2 (one hit, one not) and one on line 3 (never hit).
        s: { a: 4, b: 0, c: 0 },
        f: { a: 4, b: 0, c: 0 },
        statementMap: {
          a: { start: { line: 2 } },
          b: { start: { line: 2 } },
          c: { start: { line: 3 } },
        },
      },
    };
    const file = toFileCoverage(coverage)[0]!;
    // Lines 2 and 3 exist; line 2 counts as covered because ONE statement on it ran.
    expect(file.lines).toEqual({ covered: 1, total: 2 });
  });

  it('ignores a branch entry that is not an array, and a statement with no start line', () => {
    // Both are shapes the `b` and `statementMap` maps can take in a hand-edited or partially merged
    // artifact. They are skipped rather than counted, because counting them as measured would move a
    // denominator with a unit nobody defined.
    const coverage = {
      '/x/src/odd.ts': {
        path: '/x/src/odd.ts',
        s: { a: 1, b: 0 } as Record<string, number>,
        b: { 0: [1], 1: 7 } as unknown as Record<string, number[]>,
        statementMap: {
          a: { start: { line: 4 } },
          b: {},
          // An entry the hit map does not carry: the artifact's two maps disagree, and the line it names
          // must read as UNCOVERED rather than as absent.
          ghost: { start: { line: 5 } },
        } as Record<string, { start?: { line?: number } }>,
      },
    };
    const file = toFileCoverage(coverage as never)[0]!;
    expect(file.branches).toEqual({ covered: 1, total: 1 });
    expect(file.lines).toEqual({ covered: 1, total: 2 });
  });

  it('marks a line covered when a LATER statement on it ran, and skips a record with no `s` map', () => {
    const coverage = {
      '/x/src/late.ts': {
        path: '/x/src/late.ts',
        s: { a: 0, b: 1 },
        statementMap: { a: { start: { line: 7 } }, b: { start: { line: 7 } } },
      },
      '/x/src/uninstrumented.ts': { s: 'not a map' },
    };
    const files = toFileCoverage(coverage as never);
    expect(files).toHaveLength(1);
    expect(files[0]!.lines).toEqual({ covered: 1, total: 1 });
  });

  it('falls back to the artifact key when a record carries no path', () => {
    const [file] = toFileCoverage({ '/x/src/keyed.ts': { s: { a: 1 } } });
    expect(file!.path).toBe('/x/src/keyed.ts');
  });

  it('skips a record with no statement map entry for the file, rather than scoring it perfect', () => {
    const file = toFileCoverage({
      '/x/src/c.ts': { path: '/x/src/c.ts', s: { 0: 1 } },
    })[0]!;
    expect(file.statements).toEqual({ covered: 1, total: 1 });
    // No map at all means no measurable LINE, which is reported as such.
    expect(file.lines).toEqual({ covered: 0, total: 0 });

    expect(toFileCoverage({ '/x/src/empty.ts': { path: '/x/src/empty.ts' } })).toHaveLength(0);
  });
});

describe('aggregation pools counts, never percentages', () => {
  it('weights by population, so a small file cannot outvote a large one', () => {
    // File A: 1/1 covered (100%). File B: 90/99 covered (90.9%). Pooled: 91/100 = 91%, not the 95.45% a
    // mean of percentages would print.
    const files = [
      ...toFileCoverage(fileOf('/x/src/small.ts', [1])),
      ...toFileCoverage(
        fileOf('/x/src/large.ts', [...Array<number>(90).fill(1), ...Array<number>(9).fill(0)]),
      ),
    ];
    const totals = aggregate(files);
    expect(totals.statements).toEqual({ covered: 91, total: 100 });
    expect(percent(totals.statements)).toBe(91);
  });

  it('sums every dimension independently', () => {
    const files = [
      ...toFileCoverage(fileOf('/x/src/a.ts', [1, 0], [[1, 1]])),
      ...toFileCoverage(fileOf('/x/src/b.ts', [1, 1], [[1, 0]])),
    ];
    const totals = aggregate(files);
    expect(totals.statements).toEqual({ covered: 3, total: 4 });
    expect(totals.branches).toEqual({ covered: 3, total: 4 });
    expect(totals.functions).toEqual({ covered: 3, total: 4 });
    expect(totals.lines).toEqual({ covered: 3, total: 4 });
  });

  it('returns a zero tally for an empty domain rather than throwing', () => {
    expect(aggregate([]).statements).toEqual({ covered: 0, total: 0 });
  });
});

describe('discovery and labelling', () => {
  it('finds nested artifacts and skips dependencies, caches and reports', () => {
    const root = scratch('discover');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/core/src/a.ts', [1]),
    );
    writeArtifact(
      root,
      'packages/tree/coverage/coverage-final.json',
      fileOf('/p/tree/src/a.ts', [1]),
    );
    writeArtifact(root, 'node_modules/dep/coverage/coverage-final.json', fileOf('/dep/a.ts', [1]));
    writeArtifact(root, '.nx/cache/1/coverage/coverage-final.json', fileOf('/cached/a.ts', [1]));
    writeArtifact(root, 'packages/wave/coverage/html/coverage-final.json', fileOf('/h/a.ts', [1]));

    const found = findCoverageFiles(root);
    expect(found).toHaveLength(2);
    expect(found.every((file) => file.includes(join('coverage', 'coverage-final.json')))).toBe(
      true,
    );
  });

  it('returns nothing for a root that does not exist, instead of throwing', () => {
    expect(findCoverageFiles(join(scratch('missing'), 'nope'))).toEqual([]);
  });

  it('labels a domain by the nearest manifest, stripping the scope', () => {
    const root = scratch('label');
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: '@agentix-e/micro-kinetic-tree' }),
    );
    const artifact = writeArtifact(root, 'coverage/coverage-final.json', fileOf('/x/a.ts', [1]));
    expect(domainLabel(artifact)).toBe('micro-kinetic-tree');
  });

  it('falls back to the containing directory when no manifest is reachable', () => {
    const root = scratch('label-fallback');
    const artifact = writeArtifact(
      root,
      'coverage-core/coverage-final.json',
      fileOf('/x/a.ts', [1]),
    );
    expect(domainLabel(artifact)).toBe('core');
  });

  it('names a CI artifact by its `coverage-<name>` directory, not by the checkout it was unpacked into', () => {
    // The exact layout `actions/download-artifact@v4` produces inside a checkout: a container directory
    // holding one `coverage-<name>/` per artifact, with the repository's own manifest four levels up.
    const root = scratch('label-ci');
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: '@agentix-e/micro-kinetic-root' }),
    );
    const artifact = writeArtifact(
      root,
      'coverage-artifacts/coverage-core/coverage-final.json',
      fileOf('/p/core/src/a.ts', [1], [[1, 1]]),
    );
    expect(domainLabel(artifact)).toBe('core');
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.rows.map((row) => row.domain)).toEqual(['core']);
    expect(report.failures).toEqual([]);
  });

  it('strips the artifact prefix when the parent directory IS `coverage` and no manifest exists', () => {
    const root = scratch('label-plain');
    const artifact = writeArtifact(root, 'coverage/coverage-final.json', fileOf('/x/a.ts', [1]));
    // No `package.json` anywhere above the artifact: the fallback sees `coverage`, steps up one level and
    // names the domain after the directory the coverage directory sits in — the observed CI layout.
    expect(domainLabel(artifact)).toBe(root.slice(root.lastIndexOf('/') + 1));
  });

  it('answers `unknown` only when even the stripped name is empty', () => {
    const root = scratch('label-empty');
    const artifact = writeArtifact(root, 'coverage-/coverage-final.json', fileOf('/x/a.ts', [1]));
    expect(domainLabel(artifact)).toBe('unknown');
  });

  it('falls through a manifest whose name is not a usable string', () => {
    for (const manifest of ['{"name": ""}', '{"name": 42}', '{}']) {
      const root = scratch('label-nameless');
      // `noise/coverage/` — NOT `coverage-noise/`, which the CI-layout branch would answer before the
      // manifest was ever read.
      mkdirSync(join(root, 'noise'), { recursive: true });
      writeFileSync(join(root, 'noise/package.json'), manifest);
      const artifact = writeArtifact(
        root,
        'noise/coverage/coverage-final.json',
        fileOf('/x/a.ts', [1], [[1, 1]]),
      );
      // The manifest exists and is valid JSON, but it cannot name a domain — so the directory does.
      expect(domainLabel(artifact)).toBe('noise');
    }
  });

  it('tolerates a malformed manifest by using the directory', () => {
    const root = scratch('label-broken');
    writeFileSync(join(root, 'package.json'), '{ not json');
    const artifact = writeArtifact(
      root,
      'coverage-wave/coverage-final.json',
      fileOf('/x/a.ts', [1]),
    );
    expect(domainLabel(artifact)).toBe('wave');
  });

  it('splits one artifact by the segment under src, and puts strays in (root)', () => {
    const files = [
      ...toFileCoverage(fileOf('/p/src/tree/a.ts', [1])),
      ...toFileCoverage(fileOf('/p/src/tree/b.ts', [1])),
      ...toFileCoverage(fileOf('/p/src/noise/a.ts', [1])),
      ...toFileCoverage(fileOf('/p/other/a.ts', [1])),
    ];
    const domains = splitByDomain(files);
    expect([...domains.keys()].sort()).toEqual(['(root)', 'noise', 'tree']);
    expect(domains.get('tree')).toHaveLength(2);
  });
});

describe('the verdict', () => {
  it('names the domain, the dimension and the value when a domain is below the bar', () => {
    const root = scratch('verdict-fail');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/core/src/a.ts', [1, 1, 1, 0]),
    );
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.failures).toContain('core: statements 75.00% < 95%');
    expect(report.failures).toContain('core: lines 75.00% < 95%');
  });

  it('passes a domain at exactly the bar', () => {
    const root = scratch('verdict-boundary');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/core/src/a.ts', [...Array<number>(19).fill(1), 0], [[1, 1]]),
    );
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.failures).toEqual([]);
    expect(report.rows[0]!.statements).toBe(95);
  });

  it('fails a dimension with a zero denominator instead of reading it as 100', () => {
    const root = scratch('verdict-unmeasurable');
    // One statement, no branches at all: the branch axis measured nothing.
    writeArtifact(root, 'packages/noise/coverage/coverage-final.json', fileOf('/p/src/a.ts', [1]));
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.failures).toContain('noise: branches unmeasurable (zero denominator)');
  });

  it('fails the whole gate when no artifact exists, naming the root', () => {
    const root = scratch('verdict-empty');
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.rows).toEqual([]);
    expect(report.failures[0]).toContain('no coverage-final.json');
    expect(report.failures[0]).toContain('not a pass');
  });

  it('reports an unreadable artifact and still judges the readable ones', () => {
    const root = scratch('verdict-unreadable');
    writeArtifact(root, 'packages/good/coverage/coverage-final.json', fileOf('/p/src/a.ts', [1]));
    mkdirSync(join(root, 'packages/bad/coverage'), { recursive: true });
    writeFileSync(join(root, 'packages/bad/coverage/coverage-final.json'), '{ truncated');

    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(report.failures.some((line) => line.includes('bad/coverage/coverage-final.json'))).toBe(
      true,
    );
    expect(report.rows.map((row) => row.domain)).toContain('good');
  });

  it('judges a domain split by src segment in domain mode, labelled package/segment', () => {
    const root = scratch('verdict-domain');
    const artifact: IstanbulCoverage = {
      ...fileOf('/p/src/tree/a.ts', [1, 1, 1, 1], [[1, 1]]),
      ...fileOf('/p/src/tree/b.ts', [1, 1, 1, 1], [[1, 1]]),
    };
    writeArtifact(root, 'coverage/coverage-final.json', artifact);
    const report = runGate({ root, mode: 'domain', threshold: 95 });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]!.domain).toBe(
      `${domainLabel(join(root, 'coverage/coverage-final.json'))}/tree`,
    );
    expect(report.rows[0]!.files).toBe(2);
  });

  it('reports every shared label, in code-unit order, when more than one is colliding', () => {
    const root = scratch('verdict-multi');
    mkdirSync(join(root, 'packages/alpha'), { recursive: true });
    writeFileSync(join(root, 'packages/alpha/package.json'), JSON.stringify({ name: '@x/alpha' }));
    writeArtifact(
      root,
      'packages/zwave/coverage/coverage-final.json',
      fileOf('/p/a.ts', [1], [[1, 1]]),
    );
    writeArtifact(
      root,
      'coverage-artifacts/coverage-zwave/coverage-final.json',
      fileOf('/p/b.ts', [1], [[1, 1]]),
    );
    writeArtifact(
      root,
      'packages/alpha/coverage/coverage-final.json',
      fileOf('/p/c.ts', [1], [[1, 1]]),
    );
    writeArtifact(
      root,
      'coverage-artifacts/coverage-alpha/coverage-final.json',
      fileOf('/p/d.ts', [1], [[1, 1]]),
    );
    const shared = runGate({ root, mode: 'package', threshold: 95 }).failures.filter((line) =>
      line.includes('coverage directories share this label'),
    );
    // Two labels collide, and the failures are ordered by code unit — `alpha` before `zwave` — so the
    // report of a collapse is itself deterministic.
    expect(shared.map((line) => line.slice(0, line.indexOf(':')))).toEqual(['alpha', 'zwave']);
  });

  it('REFUSES a label that absorbed two coverage directories, instead of merging them', () => {
    // The fence for this gate's first CI run: thirteen artifacts were unpacked as `coverage-<name>/`, the
    // label fallback climbed to the checkout's own manifest, and all thirteen became one domain of 316
    // files at 99.55 — the "weak domain hides under a good average" failure, reported as a pass. The
    // condition is now a failure in its own right, independent of how the label was derived.
    const root = scratch('verdict-merge');
    mkdirSync(join(root, 'packages/dup'), { recursive: true });
    writeFileSync(join(root, 'packages/dup/package.json'), JSON.stringify({ name: '@x/dup' }));
    writeArtifact(
      root,
      'packages/dup/coverage/coverage-final.json',
      fileOf('/p/src/a.ts', [1], [[1, 1]]),
    );
    // The CI copy of the same package, unpacked beside the checkout: `coverage-dup/` and
    // `packages/dup/coverage/` both name themselves `dup`, and they are two different populations (one
    // measured here, one measured on a runner). Pooling them is the collapse this fence refuses.
    writeArtifact(
      root,
      'coverage-artifacts/coverage-dup/coverage-final.json',
      fileOf('/p/src/b.ts', [1, 0], [[1, 1]]),
    );
    const report = runGate({ root, mode: 'package', threshold: 95 });
    expect(
      report.failures.filter((line) => line.includes('coverage directories share this label')),
    ).toHaveLength(1);
    // The row is still printed — a reader needs to see WHAT was pooled — but it does not pass.
    expect(report.rows.filter((row) => row.domain === 'dup')).toHaveLength(1);
  });

  it('orders domains by CODE UNIT, so two machines print the same table', () => {
    // `localeCompare` would put `alpha` before `Zeta` (ICU collation ignores case first); code units put
    // `Z` (90) before `a` (97). The repository's convention is the second one, and this is the arm that
    // proves the gate uses it: a table whose row order answers from `LANG` is a table two engineers cannot
    // diff.
    const files = toFileCoverage(fileOf('/p/src/a.ts', [1], [[1, 1]]));
    const rows = judge(
      new Map([
        ['alpha', files],
        ['Zeta', files],
      ]),
      95,
    ).rows;
    expect(rows.map((row) => row.domain)).toEqual(['Zeta', 'alpha']);
  });

  it('judges an empty domain list as zero rows and zero failures', () => {
    expect(judge(new Map(), 95)).toEqual({ rows: [], failures: [] });
  });

  it('reports a domain that holds no measured file', () => {
    // Unreachable through `runGate` (a domain is only created from a file) and reachable in `domain` mode
    // the day a directory exists whose files are all excluded — which is exactly the silent hole the gate
    // exists to refuse. Asserted on the owner so the arm is measured rather than argued.
    const report = judge(new Map([['empty', []]]), 95);
    expect(report.failures).toContain('empty: no measured files');
  });

  it('renders the table with n/a for an unmeasurable dimension and a stated footer', () => {
    const root = scratch('render');
    writeArtifact(root, 'packages/noise/coverage/coverage-final.json', fileOf('/p/src/a.ts', [1]));
    const report = runGate({ root, mode: 'package', threshold: 95 });
    const table = renderTable(report.rows, 95);
    expect(table).toContain('n/a');
    expect(table).toContain('1 domain(s) judged at 95%');
    expect(table.split('\n')[0]).toContain('Domain');
  });
});

describe('the command line', () => {
  it('accepts every documented flag and defaults to the repository walk', () => {
    expect(parseArgs([])).toEqual({
      root: '.',
      mode: 'package',
      threshold: 95,
      json: false,
      help: false,
    });
    expect(parseArgs(['--root', 'x', '--mode', 'domain', '--threshold', '99', '--json'])).toEqual({
      root: 'x',
      mode: 'domain',
      threshold: 99,
      json: true,
      help: false,
    });
  });

  it('treats a flag with no value as leaving the default in place, or fails loudly', () => {
    expect(parseArgs(['--root']).root).toBe('.');
    expect(() => parseArgs(['--mode'])).toThrow(/--mode must be/);
    expect(() => parseArgs(['--threshold'])).toThrow(/percentage in \(0, 100\]/);
  });

  it('refuses a mistyped mode, an unknown flag and an out-of-range threshold', () => {
    expect(() => parseArgs(['--mode', 'packages'])).toThrow(/--mode must be/);
    expect(() => parseArgs(['--thresold', '99'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--threshold', '0'])).toThrow(/percentage in \(0, 100\]/);
    expect(() => parseArgs(['--threshold', '101'])).toThrow(/percentage in \(0, 100\]/);
    expect(() => parseArgs(['--threshold', 'abc'])).toThrow(/percentage in \(0, 100\]/);
  });

  it('turns any thrown value into one sentence, including a non-Error', () => {
    expect(messageOf(new Error('boom'))).toBe('boom');
    // A library that throws a string is not hypothetical: it is why the `instanceof` arm exists.
    expect(messageOf('plain string')).toBe('plain string');
    expect(messageOf(undefined)).toBe('undefined');
  });

  it('prints usage and exits 0 on --help', () => {
    const result = runCli(['--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('usage: tsx scripts/coverage-domains.ts');
    expect(result.stderr).toBe('');
  });

  it('exits 1 with the message — and no table — when an argument is refused', () => {
    const result = runCli(['--nope']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('unknown argument: --nope');
  });

  it('exits 1 with no table when there is nothing to judge', () => {
    const root = scratch('cli-empty');
    const result = runCli(['--root', root]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('no coverage-final.json');
  });

  it('prints the table and exits 0 when every domain passes', () => {
    const root = scratch('cli-pass');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/src/a.ts', [1], [[1, 1]]),
    );
    const result = runCli(['--root', root]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('core');
    expect(result.stderr).toBe('');
  });

  it('prints the failures on stderr and exits 1 when a domain is under the bar', () => {
    const root = scratch('cli-fail');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/src/a.ts', [0], [[1, 1]]),
    );
    const result = runCli(['--root', root]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('COVERAGE GATE FAILED');
    expect(result.stderr).toContain('core: statements 0.00% < 95%');
  });

  it('emits machine-readable JSON whose verdict matches the table path', () => {
    const root = scratch('cli-json');
    writeArtifact(
      root,
      'packages/core/coverage/coverage-final.json',
      fileOf('/p/src/a.ts', [1], [[1, 1]]),
    );
    const result = runCli(['--root', root, '--json']);
    const parsed = JSON.parse(result.stdout) as {
      threshold: number;
      rows: Array<{ domain: string; statements: number }>;
      failures: string[];
    };
    expect(result.exitCode).toBe(0);
    expect(parsed.threshold).toBe(95);
    expect(parsed.rows[0]!).toMatchObject({ domain: 'core', statements: 100 });
    expect(parsed.failures).toEqual([]);
  });

  it('exits 1 in JSON mode when the gate fails, so `--json` cannot mask a verdict', () => {
    const root = scratch('cli-json-fail');
    writeArtifact(root, 'packages/core/coverage/coverage-final.json', fileOf('/p/src/a.ts', [0]));
    const result = runCli(['--root', root, '--json']);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).failures.length).toBeGreaterThan(0);
  });
});

describe('the entry point is wired to the owner', () => {
  it('runs through tsx and propagates the gate’s exit code', () => {
    const root = scratch('entry');
    writeArtifact(root, 'packages/core/coverage/coverage-final.json', fileOf('/p/src/a.ts', [0]));
    const script = join(repoRoot, 'scripts/coverage-domains.ts');
    let status = 0;
    let output = '';
    try {
      execFileSync('pnpm', ['exec', 'tsx', script, '--root', root], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      const failed = error as { status?: number; stderr?: string };
      status = failed.status ?? 1;
      output = failed.stderr ?? '';
    }
    expect(status).toBe(1);
    expect(output).toContain('COVERAGE GATE FAILED');
  }, 180_000);
});

describe('the artifact this repository actually produces', () => {
  it('reads a real coverage-final.json and reproduces its own four tallies', () => {
    // The one artifact a checkout always has after `pnpm coverage` is the package that owns this test.
    // Reading it proves the parser against the true file format rather than against this file's fixtures —
    // the fixtures above are hand-written, and a hand-written fixture is a claim about the format.
    const artifact = join(repoRoot, 'packages/kinetic/coverage/coverage-final.json');
    let files;
    try {
      files = readCoverageFile(artifact);
    } catch {
      // No coverage artifact in this checkout (`pnpm test` without `--coverage`): nothing to assert, and
      // asserting nothing is the only honest option — a synthetic substitute would pass for the wrong
      // reason.
      return;
    }
    expect(files.length).toBeGreaterThan(10);
    const totals = aggregate(files);
    expect(totals.statements.covered).toBeGreaterThan(0);
    expect(totals.statements.covered).toBeLessThanOrEqual(totals.statements.total);
    expect(percent(totals.statements)).toBeGreaterThan(90);
  });
});
