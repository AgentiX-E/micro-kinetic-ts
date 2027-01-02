/**
 * The per-domain coverage gate: 95% on four dimensions, computed rather than trusted.
 *
 * ## Why this module exists
 *
 * The guarantee is currently thirteen `thresholds` blocks in thirteen `vitest.config.ts` files, each
 * enforced by the run that produced it. That works exactly as long as there are thirteen packages.
 * the DESIGN_2026-12-13-single-package benchmark note schedules a consolidation into one package with fourteen subpath
 * exports, and the strongest *technical* objection to that move was "one package can hide a weak domain
 * under a good global average". The objection is answered only if the per-domain numbers are computed and
 * enforced **after** the move as well — so this gate is written and proven before any file moves, and its
 * first acceptance test is that it reproduces today's thirteen verdicts from today's artifacts.
 *
 * ## Why it lives in `src/` rather than in `scripts/`
 *
 * Because a gate nobody measures is the defect it exists to prevent. `scripts/` is outside every
 * `vitest.config.ts` population, so a gate implemented there would be the one piece of repository
 * infrastructure exempt from the rule it enforces. Here it is inside `packages/kinetic`, measured by the
 * kinetic coverage run, and held to the same 95% on the same four dimensions. `scripts/coverage-domains.ts`
 * is a three-line entry point over {@link runCli}.
 *
 * ## What it computes, and from what
 *
 * `coverage-final.json` is istanbul-shaped: per file it carries `s` (statement hit counts), `f` (function
 * hit counts), `b` (per-branch-path hit counts) and a `statementMap` whose entries name the source line.
 * The four dimensions are therefore:
 *
 * - **statements** — `count(s > 0) / count(s)`;
 * - **branches** — `count(b[i][j] > 0) / sum(b[i].length)`, i.e. per PATH, which is what the reporter's
 *   `% Branch` column prints;
 * - **functions** — `count(f > 0) / count(f)`;
 * - **lines** — a line counts when any statement STARTING on it was hit.
 *
 * Aggregation sums counts, never averages percentages: a domain's number is that domain's own population,
 * so a large file cannot be outvoted by a small one.
 *
 * ## Two modes, because there are two repository shapes
 *
 * - `package` — one coverage artifact per package; each artifact is one domain. This is the shape the
 *   repository has now, and the mode whose output must match the thirteen gates it replaces.
 * - `domain` — one coverage artifact for the whole package; domains are `src/<segment>/**`, the shape
 *   the DESIGN_2026-12-13-single-package benchmark note specifies for Phase 3.
 *
 * ## What it refuses
 *
 * A domain whose artifact is missing, unreadable, empty, or holds no measurable file FAILS, and so does a
 * dimension with a zero denominator. That is not defensive coding: the CLI shipped untested for months
 * precisely because an unmeasured module raises no error anywhere — it only shrinks a numerator while some
 * other file's denominator keeps the average respectable. A gate that skipped what it could not find would
 * reproduce that failure with better formatting.
 *
 * @module benchmarks/coverage-gate/domains
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { compareCasePaths } from '../case-order.js';

/** The four dimensions, in the order every coverage report prints them. */
export const DIMENSIONS = ['statements', 'branches', 'functions', 'lines'] as const;

/** One of the four dimensions a domain is judged on. */
export type Dimension = (typeof DIMENSIONS)[number];

/** A covered-over-total pair. */
export interface Count {
  /** How many units were executed at least once. */
  readonly covered: number;
  /** How many units exist. */
  readonly total: number;
}

/** One measured file's four tallies. */
export interface FileCoverage {
  /** Absolute path the artifact recorded. */
  readonly path: string;
  /** Statement tally. */
  readonly statements: Count;
  /** Branch-path tally. */
  readonly branches: Count;
  /** Function tally. */
  readonly functions: Count;
  /** Line tally, derived from the statement map. */
  readonly lines: Count;
}

/** The subset of an istanbul file record this module reads. */
export interface IstanbulFileRecord {
  readonly path?: string;
  readonly s?: Record<string, number>;
  readonly f?: Record<string, number>;
  readonly b?: Record<string, number[]>;
  readonly statementMap?: Record<string, { start?: { line?: number } }>;
}

/** A parsed `coverage-final.json`: one record per measured file. */
export type IstanbulCoverage = Record<string, IstanbulFileRecord>;

/** One row of the verdict table; `null` means the dimension had nothing to measure. */
export interface DomainRow {
  readonly domain: string;
  readonly files: number;
  readonly statements: number | null;
  readonly branches: number | null;
  readonly functions: number | null;
  readonly lines: number | null;
}

/** How coverage artifacts are turned into domains. */
export type GateMode = 'package' | 'domain';

/** The gate's inputs. */
export interface GateOptions {
  /** Directory walked for `coverage-final.json` artifacts. */
  readonly root: string;
  /** `package` (one artifact per domain) or `domain` (split one artifact by `src/<segment>`). */
  readonly mode: GateMode;
  /** Minimum percentage required on every dimension. */
  readonly threshold: number;
}

/** A gate verdict: the table plus every reason it failed. */
export interface GateReport {
  /** One row per domain, ordered by name. */
  readonly rows: readonly DomainRow[];
  /** Human-readable failures; empty means the gate passed. */
  readonly failures: readonly string[];
}

/** What the CLI produced, so the entry point only has to print it. */
export interface CliResult {
  /** Process exit code: `0` when the gate passed. */
  readonly exitCode: number;
  /** Text for stdout. */
  readonly stdout: string;
  /** Text for stderr. */
  readonly stderr: string;
}

/**
 * The message of a caught value, whatever it is.
 *
 * A `catch` binding is `unknown`, and both call sites need one sentence from it: the CLI's argument refusal
 * and the gate's unreadable-artifact report. Written once here rather than twice inline, because the two
 * copies would drift and because the `instanceof` arm is otherwise unreachable from a test — a fixture that
 * throws an `Error` can never exercise the other side.
 *
 * @param error - Whatever was thrown.
 * @returns Its message, or the value stringified when it is not an `Error`.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Count how many of the supplied hit counts are non-zero.
 *
 * @param counts - Hit counts.
 * @returns The covered-over-total pair.
 */
function tally(counts: readonly number[]): Count {
  let covered = 0;
  for (const count of counts) if (count > 0) covered += 1;
  return { covered, total: counts.length };
}

/**
 * Count branch PATHS, not branch sites.
 *
 * Istanbul reports `b` as one array per site holding one count per path, and the reporter's percentage is
 * over paths: a two-way `if` with one side taken is 50%, not 100%. Summing the inner arrays is the
 * definition of the number, not an optimisation of it.
 *
 * @param branches - The `b` map.
 * @returns The covered-over-total pair.
 */
function branchTally(branches: Record<string, number[]>): Count {
  let covered = 0;
  let total = 0;
  for (const paths of Object.values(branches)) {
    if (!Array.isArray(paths)) continue;
    for (const count of paths) {
      total += 1;
      if (count > 0) covered += 1;
    }
  }
  return { covered, total };
}

/**
 * Count LINES from the statement map.
 *
 * A line is measurable when at least one statement begins on it, and covered when one of those statements
 * was executed. A statement spanning several lines is attributed to the line it starts on, which is the
 * convention a statement-instrumented artifact's `% Lines` column follows.
 *
 * @param statements - The `s` map.
 * @param statementMap - The `statementMap`.
 * @returns The covered-over-total pair.
 */
function lineTally(
  statements: Record<string, number>,
  statementMap: Record<string, { start?: { line?: number } }>,
): Count {
  const perLine = new Map<number, boolean>();
  for (const [id, location] of Object.entries(statementMap)) {
    const line = location.start?.line;
    if (typeof line !== 'number') continue;
    const hit = (statements[id] ?? 0) > 0;
    perLine.set(line, (perLine.get(line) ?? false) || hit);
  }
  let covered = 0;
  for (const hit of perLine.values()) if (hit) covered += 1;
  return { covered, total: perLine.size };
}

/**
 * Turn parsed istanbul data into per-file tallies.
 *
 * A record with no `s` map is not a measured file (istanbul writes such entries for files that were loaded
 * but never instrumented), so it is skipped rather than counted as a perfect file.
 *
 * @param coverage - Parsed artifact.
 * @returns One entry per measured file.
 */
export function toFileCoverage(coverage: IstanbulCoverage): FileCoverage[] {
  const entries: FileCoverage[] = [];
  for (const [key, record] of Object.entries(coverage)) {
    const statements = record?.s;
    if (!statements || typeof statements !== 'object') continue;
    entries.push({
      path: record.path ?? key,
      statements: tally(Object.values(statements)),
      branches: branchTally(record.b ?? {}),
      functions: tally(Object.values(record.f ?? {})),
      lines: lineTally(statements, record.statementMap ?? {}),
    });
  }
  return entries;
}

/**
 * Read and tally one artifact.
 *
 * @param file - Path to `coverage-final.json`.
 * @returns One entry per measured file.
 * @throws Error when the file is unreadable or is not JSON — the caller reports it as a failure rather than
 *   treating an unreadable artifact as an empty one, because the two demand different repairs.
 */
export function readCoverageFile(file: string): FileCoverage[] {
  return toFileCoverage(JSON.parse(readFileSync(file, 'utf8')) as IstanbulCoverage);
}

/**
 * Sum per-file tallies into one domain's tallies.
 *
 * @param files - Entries from {@link readCoverageFile}.
 * @returns One tally per dimension.
 */
export function aggregate(files: readonly FileCoverage[]): Record<Dimension, Count> {
  const out: Record<Dimension, Count> = {
    statements: { covered: 0, total: 0 },
    branches: { covered: 0, total: 0 },
    functions: { covered: 0, total: 0 },
    lines: { covered: 0, total: 0 },
  };
  for (const file of files) {
    for (const dimension of DIMENSIONS) {
      out[dimension] = {
        covered: out[dimension].covered + file[dimension].covered,
        total: out[dimension].total + file[dimension].total,
      };
    }
  }
  return out;
}

/**
 * The percentage a tally represents, in the reporter's own arithmetic.
 *
 * Two decisions are encoded here, and both are visible in the output:
 *
 * - **FLOOR at two decimals, not round.** `istanbul-lib-report`'s `percent()` computes
 *   `Math.floor((1000 * 100 * covered) / total / 10) / 100`. Rounding would make this table disagree with
 *   the reporter's own table in the third digit on a handful of rows, and an acceptance test that says
 *   "reproduces the thirteen gates exactly" cannot afford a digit that differs for a reason nobody can
 *   name.
 * - **`null` for a zero denominator, NOT `100`.** Istanbul returns `100.0` when nothing was measurable, so
 *   a module whose only branch was never instrumented reads perfect. That is the shape of the failure this
 *   gate exists for, so the tally is reported as unmeasurable and the domain fails.
 *
 * @param count - The tally.
 * @returns Percentage in `[0, 100]`, or `null` when nothing was measurable.
 */
export function percent(count: Count): number | null {
  if (count.total === 0) return null;
  return Math.floor((1000 * 100 * count.covered) / count.total / 10) / 100;
}

/**
 * Find every `coverage-final.json` under a root.
 *
 * Skips dependency, cache, build and report directories: a stale artifact inside `.nx/cache` would be
 * merged into today's verdict, which is precisely how a green gate can describe a tree nobody ran.
 *
 * @param root - Directory to walk.
 * @returns Absolute paths, sorted for a stable table.
 */
export function findCoverageFiles(root: string): string[] {
  const skip = new Set(['node_modules', '.git', '.nx', 'dist', 'html']);
  // The traversal's OWNER canonicalises its output, which is the repository's convention for every
  // `readdirSync` site (`benchmarks/__tests__/case-traversal-census.test.ts` asserts it): a directory read
  // returns whatever order the filesystem chose, and a verdict table whose ROW ORDER depends on the machine
  // is a table two engineers cannot diff. Sorting here rather than at the caller is what makes the walk a
  // unit of its own — and the comparator is the repository's canonical one, not `localeCompare`, which
  // answers from ICU and `LANG`.
  const walk = (dir: string): string[] => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const found: string[] = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue;
        found.push(...walk(full));
      } else if (entry.name === 'coverage-final.json') {
        found.push(full);
      }
    }
    return found.sort(compareCasePaths);
  };
  return walk(resolve(root));
}

/**
 * The name a coverage artifact's domain is printed under.
 *
 * The nearest `package.json` wins, because a package's name is a fact the repository states once and the
 * directory it sits in is a fact that survives a rename. When no manifest is reachable — a CI artifact
 * unpacked as `coverage-core/` — the containing directory is used with the artifact prefix stripped, so
 * `packages/<name>/coverage/` and `coverage-<name>/` both print `<name>`.
 *
 * @param coverageFile - Path to the artifact.
 * @returns The domain label.
 */
export function domainLabel(coverageFile: string): string {
  const coverageDir = resolve(coverageFile, '..');
  const parentName = coverageDir.slice(coverageDir.lastIndexOf(sep) + 1);

  // The CI layout is checked FIRST, and that ordering is the whole repair. An artifact unpacked as
  // `coverage-<name>/coverage-final.json` sits inside a container directory which sits inside the
  // CHECKOUT — so a manifest walk that ran first would climb out of the artifact tree, find the
  // repository's own `package.json`, and name all thirteen packages `micro-kinetic-root`. That happened
  // on the first CI run of this gate: thirteen artifacts reported as ONE domain of 316 files at
  // 99.55 / 98.46 / 99.47 / 99.68, i.e. the "one package hides a weak domain under a good average"
  // failure the gate exists to prevent, wearing a green check.
  if (parentName.startsWith('coverage-')) {
    const stripped = parentName.slice('coverage-'.length);
    if (stripped.length > 0) return stripped;
  }

  // The checkout layout: `packages/<name>/coverage/coverage-final.json`, named from the manifest one level
  // above the coverage directory. One level, not a walk: the walk this replaces needed a depth bound, and
  // both of its guards (`depth < 3`, `parent === dir`) were arms no fixture could reach — uncovered
  // branches in the file that enforces branch coverage. A layout that is wrong here falls through to the
  // directory fallback, which is the same answer the walk would have produced one step later.
  const manifest = join(resolve(coverageDir, '..'), 'package.json');
  if (existsSync(manifest)) {
    try {
      const name: unknown = JSON.parse(readFileSync(manifest, 'utf8')).name;
      if (typeof name === 'string' && name.length > 0) return name.replace(/^@[^/]+\//, '');
    } catch {
      // A malformed manifest is not a label; fall through to the directory name.
    }
  }

  // No manifest: derive the label from the artifact's own directory. `coverage/` is the only shape left,
  // and the directory above it is the package's.
  const base =
    parentName === 'coverage'
      ? resolve(coverageDir, '..').slice(resolve(coverageDir, '..').lastIndexOf(sep) + 1)
      : parentName;
  const stripped = base.replace(/^coverage-/, '');
  return stripped.length > 0 ? stripped : 'unknown';
}

/**
 * Split one artifact into `src/<segment>/**` domains.
 *
 * @param files - Entries from {@link readCoverageFile}.
 * @returns Domain name to its files. Files outside any `src/` directory land in `(root)`.
 */
export function splitByDomain(files: readonly FileCoverage[]): Map<string, FileCoverage[]> {
  const domains = new Map<string, FileCoverage[]>();
  for (const file of files) {
    const segments = file.path.split(sep);
    const srcIndex = segments.lastIndexOf('src');
    const nested = srcIndex >= 0 ? segments[srcIndex + 1] : undefined;
    const segment = nested && nested.length > 0 ? nested : '(root)';
    const bucket = domains.get(segment);
    if (bucket) bucket.push(file);
    else domains.set(segment, [file]);
  }
  return domains;
}

/**
 * Judge every domain against the threshold.
 *
 * @param domains - Domain name to its files.
 * @param threshold - Minimum percentage on every dimension.
 * @returns The verdict rows and every failure, both in domain-name order.
 */
export function judge(domains: Map<string, FileCoverage[]>, threshold: number): GateReport {
  const rows: DomainRow[] = [];
  const failures: string[] = [];
  for (const [domain, files] of [...domains.entries()].sort(([a], [b]) => compareCasePaths(a, b))) {
    const totals = aggregate(files);
    const row = {
      domain,
      files: files.length,
      statements: percent(totals.statements),
      branches: percent(totals.branches),
      functions: percent(totals.functions),
      lines: percent(totals.lines),
    };
    rows.push(row);
    if (files.length === 0) failures.push(`${domain}: no measured files`);
    for (const dimension of DIMENSIONS) {
      const value = row[dimension];
      if (value === null) {
        failures.push(`${domain}: ${dimension} unmeasurable (zero denominator)`);
      } else if (value < threshold) {
        failures.push(`${domain}: ${dimension} ${value.toFixed(2)}% < ${threshold}%`);
      }
    }
  }
  return { rows, failures };
}

/**
 * Render the verdict table.
 *
 * @param rows - Rows from {@link judge}.
 * @param threshold - The threshold, named in the footer so a reader never has to look it up.
 * @returns The table, one domain per line.
 */
export function renderTable(rows: readonly DomainRow[], threshold: number): string {
  const header =
    'Domain'.padEnd(28) +
    'Stmts'.padStart(9) +
    'Branch'.padStart(9) +
    'Funcs'.padStart(9) +
    'Lines'.padStart(9) +
    'Files'.padStart(8);
  const lines = [header, '-'.repeat(header.length)];
  for (const row of rows) {
    lines.push(
      row.domain.padEnd(28) +
        formatCell(row.statements) +
        formatCell(row.branches) +
        formatCell(row.functions) +
        formatCell(row.lines) +
        String(row.files).padStart(8),
    );
  }
  lines.push('-'.repeat(header.length));
  lines.push(
    `${rows.length} domain(s) judged at ${threshold}% on statements, branches, functions and lines.`,
  );
  return lines.join('\n');
}

/**
 * One percentage cell, with the unmeasurable case stated rather than rounded.
 *
 * @param value - The percentage.
 * @returns A fixed-width cell.
 */
function formatCell(value: number | null): string {
  return (value === null ? 'n/a' : value.toFixed(2)).padStart(9);
}

/**
 * Parse `argv` into options.
 *
 * @param argv - Arguments after the script name.
 * @returns The options.
 * @throws Error on an unknown argument or a threshold outside `(0, 100]`. Both are refusals rather than
 *   defaults: a mistyped flag must not silently run the gate at 95 when 99 was asked for.
 */
export function parseArgs(argv: readonly string[]): GateOptions & { json: boolean; help: boolean } {
  const options = {
    root: '.',
    mode: 'package' as GateMode,
    threshold: 95,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    // `i < argv.length` is the loop invariant, so the read is total. Written as an assertion rather than
    // `?? ''` because that fallback would be an arm no input can reach — an uncovered branch in the file
    // that enforces branch coverage.
    const arg = argv[i] as string;
    if (arg === '--root') options.root = argv[++i] ?? options.root;
    else if (arg === '--mode') {
      const mode = argv[++i];
      if (mode !== 'package' && mode !== 'domain') {
        throw new Error(`--mode must be 'package' or 'domain', received '${String(mode)}'`);
      }
      options.mode = mode;
    } else if (arg === '--threshold') options.threshold = Number(argv[++i]);
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(options.threshold) || options.threshold <= 0 || options.threshold > 100) {
    throw new Error(`--threshold must be a percentage in (0, 100], received ${options.threshold}`);
  }
  return options;
}

/**
 * Run the gate over a root.
 *
 * @param options - Root, mode and threshold.
 * @returns The verdict.
 */
export function runGate(options: GateOptions): GateReport {
  const artifacts = findCoverageFiles(options.root);
  if (artifacts.length === 0) {
    return {
      rows: [],
      failures: [
        `no coverage-final.json under ${resolve(options.root)} — run the coverage target first. ` +
          'A gate over an empty population is not a pass.',
      ],
    };
  }
  const domains = new Map<string, FileCoverage[]>();
  const failures: string[] = [];
  // Which coverage DIRECTORIES each label absorbed. Two directories under one label means the label is not
  // a function of the artifact's location, and a merge is exactly how thirteen domains became one on this
  // gate's first CI run — so the condition is a FAILURE rather than a remark, checked independently of how
  // the label was derived.
  const sources = new Map<string, Set<string>>();
  for (const artifact of artifacts) {
    let files: FileCoverage[];
    try {
      files = readCoverageFile(artifact);
    } catch (error) {
      failures.push(`${artifact}: ${messageOf(error)}`);
      continue;
    }
    const buckets =
      options.mode === 'domain'
        ? [...splitByDomain(files)].map(
            ([segment, segmentFiles]) =>
              [`${domainLabel(artifact)}/${segment}`, segmentFiles] as const,
          )
        : [[domainLabel(artifact), files] as const];
    for (const [label, bucket] of buckets) {
      const existing = domains.get(label);
      domains.set(label, existing ? [...existing, ...bucket] : [...bucket]);
      const dirs = sources.get(label) ?? new Set<string>();
      dirs.add(resolve(artifact, '..'));
      sources.set(label, dirs);
    }
  }
  const verdict = judge(domains, options.threshold);
  for (const [label, dirs] of [...sources.entries()].sort(([a], [b]) => compareCasePaths(a, b))) {
    if (dirs.size > 1) {
      failures.push(
        `${label}: ${dirs.size} coverage directories share this label (${[...dirs]
          .sort(compareCasePaths)
          .join(
            ', ',
          )}) — a domain must be one artifact's population, or a weak domain hides under another`,
      );
    }
  }
  return { rows: verdict.rows, failures: [...failures, ...verdict.failures] };
}

/**
 * The whole CLI, as a value: exit code plus the two streams.
 *
 * Returning the streams rather than printing them is what makes every branch of this file testable
 * without a console spy — the repository's tests do not mock, and a `console.log` assertion is a mock with
 * extra steps.
 *
 * @param argv - Arguments after the script name.
 * @returns Exit code and text for both streams.
 */
export function runCli(argv: readonly string[]): CliResult {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    return { exitCode: 1, stdout: '', stderr: messageOf(error) };
  }
  if (options.help) {
    return {
      exitCode: 0,
      stdout:
        'usage: tsx scripts/coverage-domains.ts [--root <dir>] [--mode package|domain] ' +
        '[--threshold <pct>] [--json]',
      stderr: '',
    };
  }
  const report = runGate(options);
  if (options.json) {
    return {
      exitCode: report.failures.length === 0 ? 0 : 1,
      stdout: JSON.stringify(
        {
          threshold: options.threshold,
          mode: options.mode,
          rows: report.rows,
          failures: report.failures,
        },
        null,
        2,
      ),
      stderr: '',
    };
  }
  const table = report.rows.length > 0 ? `${renderTable(report.rows, options.threshold)}\n` : '';
  const stderr =
    report.failures.length > 0
      ? `\nCOVERAGE GATE FAILED:\n${report.failures.map((line) => `  - ${line}`).join('\n')}\n`
      : '';
  return { exitCode: report.failures.length === 0 ? 0 : 1, stdout: table, stderr };
}
