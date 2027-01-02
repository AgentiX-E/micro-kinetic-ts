/**
 * The external held-out reading protocol.
 *
 * ## Why this module exists (`docs-repository:the pre-registration record)
 *
 * Every reading in this repository's programme so far was taken on the recorded RCAEval corpus or
 * on its FSE'26 re-scoring. The register's remaining gap is an **external held-out reading** — a
 * corpus this repository did not produce, scored by a convention fixed before the data is seen.
 * This module is that convention as code. It owns four gates and no data: nothing here downloads,
 * reads a file or calls a network endpoint.
 *
 * - **G1 — completeness (`validateExternalReading`).** A reading is a corpus identity, an engine
 *   identity, a config, a declared case count, the cases and a cost. Validity asks for every one
 *   of those and for the case set to be exactly the declared size with unique ids, a non-empty
 *   accepted set per case and a non-empty ranking per case. A problem names the field or case it
 *   comes from, and every problem is returned rather than the first.
 * - **G2 — scoring (`scoreExternalReading`).** Refuses an invalid reading, then scores each case
 *   through the same `hitRank` / `readCutoffs` this repository uses for its own populations:
 *   `AC@1`, `AC@5` and `Avg@5` (the mean of AC@1..AC@5 by definition), overall and per dataset.
 *   There is one cutoff definition in the repository and this module reuses it.
 * - **G3 — comparability (`compareExternalReadings` / `assertExternalReadingsComparable`).** Two
 *   readings are comparable only when their protocol version, corpus identity, config (through the
 *   574 `compareResultConfigs` guard, over every union key) and case-id multiset all agree. When
 *   they do, every case is classified by its `hitRank` move: `improved`, `regressed` or
 *   `unchanged`. The assertion throws naming every failed gate and every differing config field.
 * - **G4 — identity (`readingDigest`).** A sha256 over the reading's canonical JSON (object keys
 *   sorted, cases ordered by case id) so a reading can be pinned the way the engine digest pins
 *   the engine.
 *
 * @module benchmarks/external-reading
 */

import { createHash } from 'node:crypto';

import { hitRank, readCutoffs, type CutoffCase } from './cutoff-accuracy.js';
import { compareResultConfigs, type ConfigProvenance } from './result-config-guard.js';

/** The only protocol version this module recognises. */
export const EXTERNAL_PROTOCOL_VERSION = 1;

/** One externally scored case: the accepted answer(s) and the engine's ranked output. */
export interface ExternalCase {
  /** Stable identifier, unique within the reading. */
  readonly caseId: string;
  /** The dataset (cell) the case belongs to. */
  readonly dataset: string;
  /** The accepted root-cause answer(s). */
  readonly accepted: readonly string[];
  /** The engine's ranking of candidates, best first. */
  readonly ranked: readonly string[];
}

/** One external reading: provenance, config, cases and cost. */
export interface ExternalReading {
  /** Protocol version this reading was produced under. */
  readonly protocolVersion: number;
  /** External corpus identifier (for example `fse-072`). */
  readonly corpusId: string;
  /** Hex sha256 of the corpus manifest the reading was taken on. */
  readonly corpusDigest: string;
  /** Digest of the engine that produced the ranking. */
  readonly engineDigest: string;
  /** The engine's result configuration, compared field by field by the 574 guard. */
  readonly config: Readonly<Record<string, unknown>>;
  /** The number of cases the external corpus declares. */
  readonly expectedCases: number;
  /** The per-case results. */
  readonly cases: readonly ExternalCase[];
  /** Cost of producing the reading, in CNY. */
  readonly costYuan: number;
}

/** The outcome of G1. */
export interface ReadingValidation {
  /** True when no rule is violated. */
  readonly ok: boolean;
  /** Every rule violated, in check order. */
  readonly problems: readonly string[];
}

/** A 64-character hex digest. */
const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * G1 — the completeness gate: every field present, the case set exactly the declared size, unique
 * case ids, a non-empty accepted set and a non-empty ranking per case, and a finite non-negative
 * cost. All violations are reported.
 *
 * @param reading - The reading to validate.
 * @returns Whether it is valid and the list of problems.
 */
export function validateExternalReading(reading: ExternalReading): ReadingValidation {
  const problems: string[] = [];
  if (reading.protocolVersion !== EXTERNAL_PROTOCOL_VERSION) {
    problems.push(
      `protocolVersion must be ${EXTERNAL_PROTOCOL_VERSION}, got ${String(reading.protocolVersion)}`,
    );
  }
  if (!HEX64.test(reading.corpusDigest)) {
    problems.push(
      `corpusDigest must be 64 hex characters, got ${JSON.stringify(reading.corpusDigest)}`,
    );
  }
  if (reading.engineDigest.length === 0) problems.push('engineDigest must be non-empty');
  if (!Number.isInteger(reading.expectedCases) || reading.expectedCases < 1) {
    problems.push(`expectedCases must be a positive integer, got ${String(reading.expectedCases)}`);
  }
  if (reading.cases.length !== reading.expectedCases) {
    problems.push(
      `cases length ${reading.cases.length} does not equal expectedCases ${reading.expectedCases}`,
    );
  }
  const seen = new Set<string>();
  for (const one of reading.cases) {
    if (seen.has(one.caseId)) problems.push(`duplicate caseId ${JSON.stringify(one.caseId)}`);
    seen.add(one.caseId);
    if (one.accepted.length === 0) {
      problems.push(`case ${JSON.stringify(one.caseId)} has an empty accepted set`);
    }
    if (one.ranked.length === 0) {
      problems.push(`case ${JSON.stringify(one.caseId)} has an empty ranking`);
    }
  }
  if (!Number.isFinite(reading.costYuan) || reading.costYuan < 0) {
    problems.push(`costYuan must be a finite non-negative number, got ${String(reading.costYuan)}`);
  }
  return { ok: problems.length === 0, problems };
}

/** One population's reading under the cutoff definitions. */
export interface ExternalScoreRow {
  /** Number of cases the row averages over. */
  readonly cases: number;
  /** Cases whose accepted answer is absent from the ranking. */
  readonly absent: number;
  /** Mean of `AC@1`. */
  readonly acAt1: number;
  /** Mean of `AC@5`. */
  readonly acAt5: number;
  /** Mean of `Avg@5`, the mean of AC@1..AC@5 per case. */
  readonly avgAt5: number;
}

/** The G2 reading, overall and per dataset (sorted by dataset). */
export interface ExternalScore {
  readonly overall: ExternalScoreRow;
  readonly byDataset: readonly (ExternalScoreRow & { readonly dataset: string })[];
}

/** Reduce one external case to the single integer the cutoff definitions read. */
function cutoffCaseOf(one: ExternalCase): CutoffCase {
  return {
    caseId: one.caseId,
    cell: one.dataset,
    hitRank: hitRank(one.ranked, one.accepted),
    pool: one.ranked.length,
  };
}

/** Score one population through `readCutoffs` at k = 1 and k = 5. */
function scoreRow(cases: readonly CutoffCase[]): ExternalScoreRow {
  const at1 = readCutoffs(cases, 1);
  const at5 = readCutoffs(cases, 5);
  return {
    cases: cases.length,
    absent: at5.absent,
    acAt1: at1.ac[0]!,
    acAt5: at5.ac[4]!,
    avgAt5: at5.avg,
  };
}

/**
 * G2 — the scoring gate. Refuses an invalid reading, then reads AC@1, AC@5 and Avg@5 overall and
 * per dataset through the repository's cutoff definitions.
 *
 * @param reading - The reading to score.
 * @returns Overall and per-dataset rows.
 * @throws Error naming every G1 problem when the reading is invalid.
 */
export function scoreExternalReading(reading: ExternalReading): ExternalScore {
  const validation = validateExternalReading(reading);
  if (!validation.ok) {
    throw new Error(`invalid external reading: ${validation.problems.join('; ')}`);
  }
  const cutoffCases = reading.cases.map(cutoffCaseOf);
  const datasets = [...new Set(reading.cases.map((one) => one.dataset))].sort();
  const byDataset = datasets.map((dataset) => ({
    dataset,
    ...scoreRow(cutoffCases.filter((one) => one.cell === dataset)),
  }));
  return { overall: scoreRow(cutoffCases), byDataset };
}

/** How the cases of a replay moved relative to the recorded reading. */
export interface ExternalMoves {
  readonly improved: number;
  readonly regressed: number;
  readonly unchanged: number;
}

/** One case whose `ranked` width differs between two readings. */
export interface ExternalWidthDifference {
  readonly caseId: string;
  readonly recorded: number;
  readonly fresh: number;
}

/** The outcome of G3. */
export interface ExternalComparison {
  /** Both readings declare the same protocol version. */
  readonly protocolMatch: boolean;
  /** Both readings name the same corpus id and digest. */
  readonly corpusMatch: boolean;
  /** The 574 config comparison over the union of both config objects. */
  readonly config: ConfigProvenance;
  /** The case-id multisets are equal. */
  readonly caseSetMatch: boolean;
  /**
   * Every case's `ranked` list has the same width on both sides.
   *
   * A shorter list is a truncated window, not a claim that the answer is unreachable: the same
   * five-wide verdict file against the full order reads seven cases `null -> r` and would be
   * counted as improvements when no rank moved. Widths must agree before a move means anything.
   */
  readonly widthMatch: boolean;
  /** The cases whose widths differ, in recorded order; empty when `widthMatch` is true. */
  readonly widthDifferences: readonly ExternalWidthDifference[];
  /** Per-case `hitRank` moves; `null` when the case sets or the widths differ. */
  readonly moves: ExternalMoves | null;
  /** True only when all five comparability gates hold. */
  readonly admissible: boolean;
}

/** The accepted answer's first 1-based position in the ranking, or `null` when absent. */
function rankOf(one: ExternalCase): number | null {
  return hitRank(one.ranked, one.accepted);
}

/** Classify one case's move by its rank on both sides. */
function moveKind(
  recorded: number | null,
  fresh: number | null,
): 'improved' | 'regressed' | 'unchanged' {
  if (recorded === fresh) return 'unchanged';
  if (recorded === null) return 'improved';
  if (fresh === null) return 'regressed';
  return fresh < recorded ? 'improved' : 'regressed';
}

/**
 * G3 — the comparability gate. Compares protocol, corpus, config (574 guard), case-id multiset and
 * per-case ranking width; when the case sets and widths agree, classifies every case's `hitRank`
 * move.
 *
 * @param recorded - The recorded reading.
 * @param fresh - The fresh replay.
 * @returns The five gates, the config provenance and the move counts.
 */
export function compareExternalReadings(
  recorded: ExternalReading,
  fresh: ExternalReading,
): ExternalComparison {
  const protocolMatch = recorded.protocolVersion === fresh.protocolVersion;
  const corpusMatch =
    recorded.corpusId === fresh.corpusId && recorded.corpusDigest === fresh.corpusDigest;
  const config = compareResultConfigs(recorded.config, fresh.config);
  const recordedIds = recorded.cases.map((one) => one.caseId).sort();
  const freshIds = fresh.cases.map((one) => one.caseId).sort();
  const caseSetMatch =
    recordedIds.length === freshIds.length &&
    recordedIds.every((id, index) => id === freshIds[index]);
  const freshById = new Map(fresh.cases.map((one) => [one.caseId, one]));
  const widthDifferences: ExternalWidthDifference[] = [];
  let widthMatch = false;
  if (caseSetMatch) {
    widthMatch = true;
    for (const one of recorded.cases) {
      const width = freshById.get(one.caseId)!.ranked.length;
      if (one.ranked.length !== width) {
        widthMatch = false;
        widthDifferences.push({ caseId: one.caseId, recorded: one.ranked.length, fresh: width });
      }
    }
  }
  let moves: ExternalMoves | null = null;
  if (caseSetMatch && widthMatch) {
    let improved = 0;
    let regressed = 0;
    let unchanged = 0;
    for (const one of recorded.cases) {
      const kind = moveKind(rankOf(one), rankOf(freshById.get(one.caseId)!));
      if (kind === 'improved') improved += 1;
      else if (kind === 'regressed') regressed += 1;
      else unchanged += 1;
    }
    moves = { improved, regressed, unchanged };
  }
  const admissible = protocolMatch && corpusMatch && config.match && caseSetMatch && widthMatch;
  return {
    protocolMatch,
    corpusMatch,
    config,
    caseSetMatch,
    widthMatch,
    widthDifferences,
    moves,
    admissible,
  };
}

/**
 * Assert that two readings are comparable, throwing on the first failed gate set.
 *
 * @param recorded - The recorded reading.
 * @param fresh - The fresh replay.
 * @returns The comparison when admissible.
 * @throws Error naming every failed gate and every differing config field.
 */
export function assertExternalReadingsComparable(
  recorded: ExternalReading,
  fresh: ExternalReading,
): ExternalComparison {
  const comparison = compareExternalReadings(recorded, fresh);
  if (comparison.admissible) return comparison;
  const failed: string[] = [];
  if (!comparison.protocolMatch) {
    failed.push(
      `protocol recorded=${String(recorded.protocolVersion)} fresh=${String(fresh.protocolVersion)}`,
    );
  }
  if (!comparison.corpusMatch) {
    failed.push(
      `corpus recorded=${recorded.corpusId}@${recorded.corpusDigest} fresh=${fresh.corpusId}@${fresh.corpusDigest}`,
    );
  }
  if (!comparison.config.match) {
    const fields = comparison.config.differing
      .map(
        (one) =>
          `${one.field} recorded=${JSON.stringify(one.recorded)} fresh=${JSON.stringify(one.fresh)}`,
      )
      .join('; ');
    failed.push(`config ${fields}`);
  }
  if (!comparison.caseSetMatch) {
    failed.push(`caseSet recorded=${recorded.cases.length} fresh=${fresh.cases.length}`);
  }
  if (comparison.caseSetMatch && !comparison.widthMatch) {
    const shown = comparison.widthDifferences
      .slice(0, 3)
      .map((one) => `${one.caseId} recorded=${String(one.recorded)} fresh=${String(one.fresh)}`)
      .join('; ');
    failed.push(`width ${shown}`);
  }
  throw new Error(`External readings are not comparable: ${failed.join('; ')}`);
}

/**
 * Canonical JSON: object keys sorted recursively, array order kept, primitives via `JSON.stringify`.
 *
 * @param value - Any JSON-shaped value.
 * @returns The canonical text.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((one) => canonicalJson(one)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return `${JSON.stringify(value)}`;
}

/**
 * G4 — the reading identity: sha256 over the canonical JSON of the reading (config keys sorted,
 * corpus digest lowercased, cases ordered by case id).
 *
 * @param reading - The reading to pin.
 * @returns 64-character lowercase hex sha256.
 */
export function readingDigest(reading: ExternalReading): string {
  const canonical = canonicalJson({
    protocolVersion: reading.protocolVersion,
    corpusId: reading.corpusId,
    corpusDigest: reading.corpusDigest.toLowerCase(),
    engineDigest: reading.engineDigest,
    config: reading.config,
    expectedCases: reading.expectedCases,
    costYuan: reading.costYuan,
    cases: [...reading.cases]
      .sort((left, right) => (left.caseId < right.caseId ? -1 : left.caseId > right.caseId ? 1 : 0))
      .map((one) => ({
        caseId: one.caseId,
        dataset: one.dataset,
        accepted: [...one.accepted],
        ranked: [...one.ranked],
      })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}
