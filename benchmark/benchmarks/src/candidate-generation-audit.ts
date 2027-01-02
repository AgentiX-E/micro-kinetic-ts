/**
 * The candidate-generation audit over the FSE'26 panel.
 *
 * Four decision-layer screens over the recorded five candidates are closed (the earlier record–the earlier record) and the
 * remaining misses split by whether the accepted service is among those five: 16 are, 6 are not
 * (the accepted service ranks 6, 8, 9, 11, 13, 16 or 23 in the 49-service pool). This module is
 * the instrument for the second half: it reads the artifacts the engine and the screens already
 * wrote and reports, without fitting anything,
 *
 *   - the **decisive term** of every miss — the term whose contribution difference
 *     `c_head(t) − c_truth(t)` is largest — so every miss is attributed to the formula's own units
 *     (`lat`, `fanout`, `logTransfer`, …) rather than to a narrative;
 *   - the **coverage** of every miss: whether an accepted service is in the published five
 *     (`recorded`) or outside it (`outside`);
 *   - the **width ladder** `k → hits` over the pool order, i.e. what a wider candidate window would
 *     recover at each width (a presentation question, solved here for the whole pool);
 *   - the **selector integrity**: absent truths, whether the published five is the pool-order
 *     prefix, and the pool-size distribution;
 *   - the **measurement state** of each coverage-out accepted service from its raw series
 *     (`unmeasured` / `unprofiled` / `measured`), re-using the 567 feature definition by import.
 *
 * The module is pure and deterministic: it changes no weight, gate, pool or order, and every
 * function is a direct reading of the artifacts it is handed.
 *
 * @module benchmarks/candidate-generation-audit
 */

import type { RecordedCandidate, RecordedPerCase, RecordedTermsCase } from './base-order-screen.js';
import type { DepthRow } from './ranking-depth.js';

/** Widths of the candidate-recall ladder reported by default (includes the 5-wide published window). */
export const DEFAULT_WIDTHS: readonly number[] = [1, 2, 3, 4, 5, 6, 8, 9, 11, 16, 23];

/**
 * The attribution-credit terms: terms that award a candidate for evidence about other nodes
 * (latency rise its callers saw, fan-out, log transfer, failed edge, dual family, pool penalty,
 * logic-exception log). A miss whose decisive term is one of these is lost to a credit, not to
 * its own anomaly.
 */
export const ATTRIBUTION_TERMS: readonly string[] = [
  'lat',
  'fanout',
  'logTransfer',
  'log',
  'dualFamily',
  'failedEdge',
  'pool',
];

/** The key a case is joined on across the artifacts. */
export function caseKey(datapack: string, faultType: string): string {
  return `${datapack}\u0000${faultType}`;
}

/** One term's contribution gap between head and truth, in the term's own units. */
export interface DecisiveTerm {
  /** The term name. */
  readonly term: string;
  /** `c_head(term) − c_truth(term)`; positive when the term favours the head. */
  readonly delta: number;
}

/** One miss, attributed to the term that most favours the head over the truth. */
export interface MissAuditRow {
  readonly datapack: string;
  readonly faultType: string;
  /** 1-based rank of the best accepted service in the pool order (`0` when absent). */
  readonly truthRank: number;
  /** Whether an accepted service is among the published five. */
  readonly coverage: 'recorded' | 'outside';
  /** The published head (`ranked[0]`). */
  readonly head: string;
  /** The highest-scoring accepted candidate (the witness). */
  readonly truth: string;
  readonly headScore: number;
  readonly truthScore: number;
  /** `headScore − truthScore`, the margin the head won by. */
  readonly gap: number;
  readonly decisive: DecisiveTerm;
}

/** A term histogram entry. */
export interface TermCount {
  readonly term: string;
  readonly count: number;
}

/** Coverage split of the misses. */
export interface CoverageSummary {
  readonly total: number;
  readonly recorded: number;
  readonly outside: number;
}

/** One rung of the width ladder. */
export interface LadderRung {
  readonly k: number;
  readonly hits: number;
  readonly population: number;
}

/** Integrity readings of the selector that produced the published five. */
export interface SelectorIntegrity {
  readonly cases: number;
  /** Cases whose best accepted service is absent from the pool (`truthRank < 1`). */
  readonly truthAbsent: number;
  /** Cases whose published five equals the first five ids of the pool order. */
  readonly rankedMatchesPrefix: number;
  /** Pool width and how many cases carry it, ascending by width. */
  readonly poolSizes: readonly { readonly pool: number; readonly count: number }[];
}

/** The raw-series support of one accepted service (567 feature definition re-used by import). */
export interface RawSupport {
  readonly datapack: string;
  readonly faultType: string;
  readonly service: string;
  readonly nseries: number;
  readonly rawMaxDep: number | null;
}

/** The measurement state of one accepted service. */
export type MeasurementState = 'measured' | 'unprofiled' | 'unmeasured';

/** A service entry that the coverage-out set requires raw support for. */
export interface CoverageOutService {
  readonly datapack: string;
  readonly faultType: string;
  readonly service: string;
}

/** A candidate's term contribution map: `weight × value`, skipping null pairs. */
function contributionMap(candidate: RecordedCandidate): Map<string, number> {
  const map = new Map<string, number>();
  for (const [name, weight, value] of candidate.terms) {
    if (weight === null || value === null) continue;
    map.set(name, (map.get(name) ?? 0) + weight * value);
  }
  return map;
}

/**
 * The term that most favours the head over the truth.
 *
 * Ties on `delta` break by term name ascending, so the reading is deterministic and independent
 * of the candidate's term order.
 *
 * @param head - The published head candidate.
 * @param truth - The highest-scoring accepted candidate.
 * @returns `{ term, delta }`; `delta > 0` whenever the head outscores the truth on some term.
 * @throws Error when neither candidate carries a non-null term contribution.
 */
export function decisiveTerm(head: RecordedCandidate, truth: RecordedCandidate): DecisiveTerm {
  const headMap = contributionMap(head);
  const truthMap = contributionMap(truth);
  const names = new Set<string>([...headMap.keys(), ...truthMap.keys()]);
  let best: DecisiveTerm | undefined;
  for (const name of names) {
    const delta = (headMap.get(name) ?? 0) - (truthMap.get(name) ?? 0);
    if (best === undefined || delta > best.delta || (delta === best.delta && name < best.term)) {
      best = { term: name, delta };
    }
  }
  if (best === undefined) {
    throw new Error(
      `candidate-generation-audit: ${head.id} and ${truth.id} carry no term contributions`,
    );
  }
  return best;
}

/** Whether an accepted service is among the published five. */
function isCovered(record: RecordedPerCase): boolean {
  return record.accepted.some((service) => record.ranked.includes(service));
}

/** Whether the published head is an accepted service. */
function isHit(record: RecordedPerCase): boolean {
  const head = record.ranked[0];
  return head !== undefined && record.accepted.includes(head);
}

/** The highest-scoring accepted candidate; ties break by id ascending (same rule as `witnessOf`). */
function witnessCandidate(
  termsRow: RecordedTermsCase,
  accepted: readonly string[],
): RecordedCandidate | undefined {
  let witness: RecordedCandidate | undefined;
  for (const candidate of termsRow.candidates) {
    if (!accepted.includes(candidate.id)) continue;
    if (
      witness === undefined ||
      candidate.score > witness.score ||
      (candidate.score === witness.score && candidate.id < witness.id)
    ) {
      witness = candidate;
    }
  }
  return witness;
}

/** Index the terms dump by case key. */
function indexTerms(rows: readonly RecordedTermsCase[]): Map<string, RecordedTermsCase> {
  const map = new Map<string, RecordedTermsCase>();
  for (const row of rows) map.set(caseKey(row.datapack, row.faultType), row);
  return map;
}

/** Index the depth dump by case key. */
function indexDepth(rows: readonly DepthRow[]): Map<string, DepthRow> {
  const map = new Map<string, DepthRow>();
  for (const row of rows) map.set(caseKey(row.datapack, row.faultType), row);
  return map;
}

/**
 * Attribute every miss to its decisive term.
 *
 * A miss is a case whose published head is not accepted. For each, the head is the candidate whose id
 * is `ranked[0]`, the truth is the highest-scoring accepted candidate, and the decisive term is
 * {@link decisiveTerm} of the pair. Coverage is read from `accepted ∩ ranked`: `recorded` when the
 * two sets meet, `outside` otherwise.
 *
 * @param perCase - The per-case artifact rows.
 * @param termsRows - The terms dump rows.
 * @returns One row per miss, in `perCase` order.
 * @throws Error when a miss has no terms row, no head candidate, or no scored accepted candidate.
 */
export function missAuditRows(
  perCase: readonly RecordedPerCase[],
  termsRows: readonly RecordedTermsCase[],
): readonly MissAuditRow[] {
  const terms = indexTerms(termsRows);
  const rows: MissAuditRow[] = [];
  for (const record of perCase) {
    if (isHit(record)) continue;
    const key = caseKey(record.datapack, record.faultType);
    const termsRow = terms.get(key);
    if (termsRow === undefined) {
      throw new Error(
        `candidate-generation-audit: no terms row for ${record.datapack} / ${record.faultType}`,
      );
    }
    const headId = record.ranked[0]!;
    const head = termsRow.candidates.find((candidate) => candidate.id === headId);
    if (head === undefined) {
      throw new Error(
        `candidate-generation-audit: head ${headId} missing from terms for ${record.datapack}`,
      );
    }
    const truth = witnessCandidate(termsRow, record.accepted);
    if (truth === undefined) {
      throw new Error(
        `candidate-generation-audit: no accepted candidate scored for ${record.datapack} / ${record.faultType}`,
      );
    }
    rows.push({
      datapack: record.datapack,
      faultType: record.faultType,
      truthRank: record.truthRank,
      coverage: isCovered(record) ? 'recorded' : 'outside',
      head: head.id,
      truth: truth.id,
      headScore: head.score,
      truthScore: truth.score,
      gap: head.score - truth.score,
      decisive: decisiveTerm(head, truth),
    });
  }
  return rows;
}

/**
 * The decisive-term histogram over a set of miss rows.
 *
 * @param rows - Miss audit rows.
 * @returns `{term, count}` sorted by count descending, then term ascending.
 */
export function decisiveHistogram(rows: readonly MissAuditRow[]): readonly TermCount[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.decisive.term, (counts.get(row.decisive.term) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : 1));
}

/** The coverage split of the miss rows. */
export function coverageSummary(rows: readonly MissAuditRow[]): CoverageSummary {
  const recorded = rows.filter((row) => row.coverage === 'recorded').length;
  return { total: rows.length, recorded, outside: rows.length - recorded };
}

/** Whether a term is an attribution credit (see {@link ATTRIBUTION_TERMS}). */
export function isAttributionTerm(term: string): boolean {
  return ATTRIBUTION_TERMS.includes(term);
}

/**
 * How many rows have an attribution credit as their decisive term.
 *
 * @param rows - Miss audit rows.
 * @returns The count of rows whose decisive term is in {@link ATTRIBUTION_TERMS}.
 */
export function attributionCount(rows: readonly MissAuditRow[]): number {
  return rows.filter((row) => isAttributionTerm(row.decisive.term)).length;
}

/**
 * The width ladder over the pool orders: hits at each `k`.
 *
 * A case is a hit at width `k` when its first accepted candidate is within the first `k` entries of
 * the pool order (`depth < k`, `depth` zero-based), so the ladder is the selector-level recall of
 * a `k`-wide window. Absent truths (`depth === null`) hit at no rung.
 *
 * @param depthRows - The depth dump rows (full pool order per case).
 * @param widths - Rungs, in the order reported.
 * @returns `{k, hits, population}` per rung.
 */
export function widthLadder(
  depthRows: readonly DepthRow[],
  widths: readonly number[] = DEFAULT_WIDTHS,
): readonly LadderRung[] {
  return widths.map((k) => {
    let hits = 0;
    for (const row of depthRows) {
      if (row.depth !== null && row.depth < k) hits += 1;
    }
    return { k, hits, population: depthRows.length };
  });
}

/**
 * Integrity readings of the selector over the panel.
 *
 * @param perCase - The per-case artifact rows.
 * @param depthRows - The depth dump rows.
 * @returns Truth-absent count, whether `ranked` equals the pool-order prefix five, and the pool
 *   size histogram.
 * @throws Error when a per-case row has no matching depth row.
 */
export function selectorIntegrity(
  perCase: readonly RecordedPerCase[],
  depthRows: readonly DepthRow[],
): SelectorIntegrity {
  const depth = indexDepth(depthRows);
  let truthAbsent = 0;
  let rankedMatchesPrefix = 0;
  for (const record of perCase) {
    if (record.truthRank < 1) truthAbsent += 1;
    const row = depth.get(caseKey(record.datapack, record.faultType));
    if (row === undefined) {
      throw new Error(
        `candidate-generation-audit: no depth row for ${record.datapack} / ${record.faultType}`,
      );
    }
    const prefix = row.top.slice(0, 5).map(([id]) => id);
    if (
      prefix.length === record.ranked.length &&
      prefix.every((id, index) => id === record.ranked[index])
    ) {
      rankedMatchesPrefix += 1;
    }
  }
  const sizes = new Map<number, number>();
  for (const row of depthRows) sizes.set(row.candidates, (sizes.get(row.candidates) ?? 0) + 1);
  const poolSizes = [...sizes.entries()]
    .map(([pool, count]) => ({ pool, count }))
    .sort((a, b) => a.pool - b.pool);
  return { cases: perCase.length, truthAbsent, rankedMatchesPrefix, poolSizes };
}

/**
 * The coverage-out service list: every accepted service of a case no accepted service of which
 * reached the published five.
 *
 * @param perCase - The per-case artifact rows.
 * @returns `{datapack, faultType, service}` entries in file order; empty for a covered case.
 */
export function coverageOutServices(
  perCase: readonly RecordedPerCase[],
): readonly CoverageOutService[] {
  const entries: CoverageOutService[] = [];
  for (const record of perCase) {
    if (isHit(record) || isCovered(record)) continue;
    for (const service of record.accepted) {
      entries.push({ datapack: record.datapack, faultType: record.faultType, service });
    }
  }
  return entries;
}

/**
 * The measurement state of one accepted service from its raw-series support.
 *
 * - `unmeasured`: `nseries = 0` or `rawMaxDep = null` (no series with a usable pre/post window);
 * - `unprofiled`: `rawMaxDep < 1` (measurable, but never leaves one scale);
 * - `measured`: otherwise.
 *
 * @param support - The service's raw support.
 * @returns The state.
 */
export function measurementState(support: RawSupport): MeasurementState {
  if (support.nseries <= 0 || support.rawMaxDep === null) return 'unmeasured';
  return support.rawMaxDep < 1 ? 'unprofiled' : 'measured';
}

/**
 * Count measurement states over a set of raw-support rows.
 *
 * @param rows - Raw-support rows.
 * @returns `{state, count}` for the three states in fixed order `measured`, `unprofiled`, `unmeasured`.
 */
export function measurementCensus(
  rows: readonly RawSupport[],
): readonly { readonly state: MeasurementState; readonly count: number }[] {
  const states: MeasurementState[] = ['measured', 'unprofiled', 'unmeasured'];
  const counts = new Map<MeasurementState, number>(states.map((state) => [state, 0]));
  for (const row of rows) {
    const state = measurementState(row);
    counts.set(state, counts.get(state)! + 1);
  }
  return states.map((state) => ({ state, count: counts.get(state)! }));
}

/** Require a plain object. */
function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Require a string. */
function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} must be a string`);
  return value;
}

/** Require a finite number. */
function requireNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what} must be a finite number`);
  }
  return value;
}

/** Require an array of strings. */
function requireStringArray(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${what} must be an array of strings`);
  }
  return value as readonly string[];
}

/**
 * Parse one `[name, weight | null, value | null]` triple.
 *
 * The term vocabulary is not whitelisted: the dump's term set evolves (iterations 539 and 545 added
 * `restart` and `latencyMagnitude` after the 563 dump's 25 names), and this audit reads whatever
 * the dump carries.
 */
function parseAuditTriple(
  raw: unknown,
  what: string,
): readonly [string, number | null, number | null] {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error(`${what} must be a [name, weight, value] triple`);
  }
  const name = requireString(raw[0], `${what} name`);
  const weight = raw[1] === null ? null : requireNumber(raw[1], `${what} weight`);
  const value = raw[2] === null ? null : requireNumber(raw[2], `${what} value`);
  return [name, weight, value];
}

/** Parse one recorded candidate of the terms dump. */
function parseAuditCandidate(raw: unknown, what: string): RecordedCandidate {
  const row = requireRecord(raw, what);
  const id = requireString(row.id, `${what} id`);
  const score = requireNumber(row.score, `${what} score`);
  if (!Array.isArray(row.terms)) throw new Error(`${what} terms must be an array`);
  const terms = row.terms.map((item, index) => parseAuditTriple(item, `${what} term ${index}`));
  return { id, score, terms };
}

/**
 * Parse the terms JSONL dump with no term-name whitelist.
 *
 * @param text - The terms dump text.
 * @returns One row per non-empty line.
 * @throws Error on malformed JSON, a missing field, or a non-finite score/weight/value.
 */
export function parseTermsAudit(text: string): readonly RecordedTermsCase[] {
  const rows: RecordedTermsCase[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (line === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`terms line ${index + 1}: invalid JSON`);
    }
    const row = requireRecord(parsed, `terms line ${index + 1}`);
    const datapack = requireString(row.datapack, 'datapack');
    const faultType = requireString(row.faultType, 'faultType');
    const accepted = requireStringArray(row.accepted, 'accepted');
    if (!Array.isArray(row.candidates)) throw new Error('candidates must be an array');
    const candidates = row.candidates.map((item, candidateIndex) =>
      parseAuditCandidate(item, `${datapack} candidate ${candidateIndex}`),
    );
    rows.push({ datapack, faultType, accepted, candidates });
  }
  return rows;
}
