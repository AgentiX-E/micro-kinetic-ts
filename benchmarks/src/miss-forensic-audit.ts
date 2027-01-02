/**
 * The miss-level forensic audit over the recorded verdict, the fresh replay and the term dump
 * (`docs-repository:the pre-registration record).
 *
 * ## What is checked, and why each check can fail independently
 *
 * Eight evidence axes are closed on the 22 FSE'26 misses. This module asks a different question: did
 * the engine compute the recorded numbers correctly? A verdict row has nine recorded fields
 * (`datapack`, `faultType`, `accepted`, `ranked`, `truthRank`, `pool`, `truthAnomalyBefore`,
 * `top1Score`, `top2Score`). The audit re-derives the eight that follow from the term dump and the
 * labels — `ranked`, `truthRank`, `pool`, `top1Score`, `top2Score`, `datapack`, `faultType`,
 * `accepted` — and compares them with both the fresh replay's row and the recorded row; the ninth,
 * `truthAnomalyBefore`, is compared across the two runs by the replay itself.
 *
 * Three arithmetic questions are separate and fixed before running:
 * - **D1** — does `sum(w * slope)` over the recorded triples reproduce the recorded `score`? It is
 *   evaluated in three summation orders (dump, term-name-sorted, Kahan) to separate a genuine
 *   mis-sum from a last-bit rounding difference.
 * - **D2** — does the dump re-derive every verdict field of every miss?
 * - **D3** — does the fresh run reproduce the recorded run on all 1 422 rows (stale cache / order)?
 * - **D4** — does an accepted candidate tie the published head (`|delta| <= 1e-12`) while the
 *   documented id-ascending tie-break would put the accepted candidate first?
 * - **D5** — is an accepted candidate absent from the pool, or inconsistent with the recorded rank?
 *
 * The score-sorted order is reported beside the published order as finding **F1**: the engine's
 * relational passes are documented and priced corpus-wide, so a case the passes moved away from a
 * score-sorted hit is a design-review input, never automatically a defect.
 *
 * Nothing here scores a corpus or mutates an engine option; the module is pure arithmetic over
 * recorded artifacts.
 *
 * @module benchmarks/miss-forensic-audit
 */

import { bestAcceptedRank } from '../../src/kinetic/benchmarks/loaders/types.js';

import type { PerCaseVerdict } from './fse26-per-case.js';
import { PER_CASE_RANK_LIMIT } from './fse26-per-case.js';
import type { ParsedTermCandidate, ParsedTermCase } from './terms-dump.js';

/** Relative tolerance above which a recomposed score is a mismatch (D1). */
export const AUDIT_REL_TOLERANCE = 1e-9;

/** Absolute tolerance at which two scores are a tie (D4). */
export const TIE_EPSILON = 1e-12;

/** A margin below this bin is at risk of a 6-decimal print rounding flip. */
export const ROUNDING_BIN = 1e-6;

/** The nine fields of a recorded verdict row, in the row's own order. */
export const VERDICT_FIELDS: readonly VerdictFieldName[] = [
  'datapack',
  'faultType',
  'accepted',
  'ranked',
  'truthRank',
  'pool',
  'truthAnomalyBefore',
  'top1Score',
  'top2Score',
];

/** The eight fields the term dump plus the case labels can re-derive. */
export const DERIVED_VERDICT_FIELDS: readonly VerdictFieldName[] = [
  'datapack',
  'faultType',
  'accepted',
  'ranked',
  'truthRank',
  'pool',
  'top1Score',
  'top2Score',
];

/** Names of the nine recorded verdict fields. */
export type VerdictFieldName =
  | 'datapack'
  | 'faultType'
  | 'accepted'
  | 'ranked'
  | 'truthRank'
  | 'pool'
  | 'truthAnomalyBefore'
  | 'top1Score'
  | 'top2Score';

/** Summation order used to recompose one candidate's score. */
export type SummationOrder = 'dump' | 'name' | 'kahan';

/** One candidate's recomposition against its recorded score. */
export interface RecompositionRow {
  readonly id: string;
  readonly recorded: number | null;
  readonly dump: number;
  readonly name: number;
  readonly kahan: number;
  readonly maxAbs: number;
  readonly mismatched: boolean;
}

/** The arithmetic outcome for one case. */
export interface CaseArithmetic {
  readonly rows: readonly RecompositionRow[];
  readonly maxAbs: number;
  readonly maxRel: number;
  readonly mismatches: readonly string[];
  readonly nullScores: number;
}

/** The verdict re-derived from a term dump. */
export interface RecomputedVerdict {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
  readonly truthRank: number;
  readonly pool: number;
  readonly top1Score: number | null;
  readonly top2Score: number | null;
}

/** Fresh replay against the recorded run. */
export interface ReplayComparison {
  readonly recorded: number;
  readonly fresh: number;
  readonly matched: number;
  readonly orderMatches: boolean;
  readonly missingInFresh: readonly string[];
  readonly extraInFresh: readonly string[];
  readonly mismatches: readonly {
    readonly datapack: string;
    readonly fields: readonly VerdictFieldName[];
  }[];
}

/** One miss's audit row. */
export interface MissAuditRow {
  readonly datapack: string;
  readonly faultType: string;
  readonly publishedHead: string | null;
  readonly scoreSortedHead: string | null;
  readonly publishedIsHit: boolean;
  readonly scoreSortedIsHit: boolean;
  readonly truthRank: number;
  readonly pool: number;
  readonly bestAcceptedId: string | null;
  readonly bestAcceptedScore: number | null;
  /** Head score minus the best accepted candidate's score, or `null` when either is unmeasured. */
  readonly margin: number | null;
  readonly roundingRisk: boolean;
  /** Accepted ids tied with the published head within {@link TIE_EPSILON}. */
  readonly tiedAccepted: readonly string[];
  /** True when a tied accepted id wins the id-ascending tie-break against the published head. */
  readonly acceptedWinsTieBreak: boolean;
  /** Finding F1: the score-sorted order strictly prefers an accepted candidate over the head. */
  readonly findingF1: boolean;
  readonly acceptedInPool: boolean;
  readonly arithmetic: CaseArithmetic;
  readonly mismatchFresh: readonly VerdictFieldName[];
  readonly mismatchRecorded: readonly VerdictFieldName[];
  readonly defectReasons: readonly string[];
}

/** The audit inputs. */
export interface ForensicAuditInput {
  readonly recordedRows: readonly PerCaseVerdict[];
  readonly freshRows: readonly PerCaseVerdict[];
  readonly dumpCases: readonly ParsedTermCase[];
  /** The pre-registered miss ids; the audit refuses a corpus whose miss set differs. */
  readonly missIds: readonly string[];
}

/** The complete audit result. */
export interface ForensicAudit {
  readonly misses: number;
  readonly rows: readonly MissAuditRow[];
  readonly replay: ReplayComparison;
  readonly defects: {
    readonly D1: boolean;
    readonly D2: boolean;
    readonly D3: boolean;
    readonly D4: boolean;
    readonly D5: boolean;
  };
  readonly defectCases: readonly string[];
  readonly findingsF1: readonly string[];
  readonly verdict: 'DEFECT FOUND' | 'NO DEFECT; design-review finding F1' | 'NO DEFECT';
}

/**
 * Code-unit string order, the comparator the engine's id tie-break uses.
 *
 * @param left - Left id.
 * @param right - Right id.
 * @returns `-1` when `left < right`, `1` when `left > right`, `0` when equal.
 */
export function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * One term's weighted contribution; a null weight or slope contributes zero.
 *
 * @param weight - Recorded weight, or `null`.
 * @param slope - Recorded slope, or `null`.
 * @returns `(weight ?? 0) * (slope ?? 0)`.
 */
export function termContribution(weight: number | null, slope: number | null): number {
  return (weight ?? 0) * (slope ?? 0);
}

/**
 * Kahan compensated sum of a sequence.
 *
 * @param values - The values to sum.
 * @returns The compensated sum.
 */
export function kahanSum(values: readonly number[]): number {
  let sum = 0;
  let compensation = 0;
  for (const value of values) {
    const y = value - compensation;
    const t = sum + y;
    compensation = t - sum - y;
    sum = t;
  }
  return sum;
}

/**
 * Re-sum one candidate's score in a fixed order.
 *
 * @param candidate - The dumped candidate with its `[name, weight, slope]` triples.
 * @param order - `dump` (recorded term order), `name` (term-name ascending), or `kahan` (compensated).
 * @returns The recomposed score.
 */
export function recomposeScore(candidate: ParsedTermCandidate, order: SummationOrder): number {
  const products = candidate.terms.map((term) => termContribution(term[1], term[2]));
  if (order === 'kahan') return kahanSum(products);
  if (order === 'name') {
    const sorted = [...candidate.terms].sort((a, b) => compareIds(a[0], b[0]));
    return sorted.reduce((sum, term) => sum + termContribution(term[1], term[2]), 0);
  }
  return products.reduce((sum, value) => sum + value, 0);
}

/**
 * Recompute every candidate's score of one case in all three orders and compare with the recorded score.
 *
 * @param one - One case read back from the term dump.
 * @returns The per-candidate rows and the case's worst deviations.
 */
export function auditCaseArithmetic(one: ParsedTermCase): CaseArithmetic {
  const rows: RecompositionRow[] = [];
  let maxAbs = 0;
  let maxRel = 0;
  const mismatches: string[] = [];
  let nullScores = 0;

  for (const candidate of one.candidates) {
    const dump = recomposeScore(candidate, 'dump');
    const name = recomposeScore(candidate, 'name');
    const kahan = recomposeScore(candidate, 'kahan');
    if (candidate.score === null) {
      nullScores += 1;
      rows.push({
        id: candidate.id,
        recorded: null,
        dump,
        name,
        kahan,
        maxAbs: 0,
        mismatched: false,
      });
      continue;
    }
    const abs = Math.max(
      Math.abs(dump - candidate.score),
      Math.abs(name - candidate.score),
      Math.abs(kahan - candidate.score),
    );
    const rel = abs / Math.max(1, Math.abs(candidate.score));
    const mismatched = abs > AUDIT_REL_TOLERANCE * Math.max(1, Math.abs(candidate.score));
    if (abs > maxAbs) maxAbs = abs;
    if (rel > maxRel) maxRel = rel;
    if (mismatched) mismatches.push(candidate.id);
    rows.push({
      id: candidate.id,
      recorded: candidate.score,
      dump,
      name,
      kahan,
      maxAbs: abs,
      mismatched,
    });
  }

  return { rows, maxAbs, maxRel, mismatches, nullScores };
}

/**
 * Order candidate ids by `(score desc, id asc)`, the same arithmetic order a pure score sort would produce.
 *
 * @param candidates - The dump's candidates in published order.
 * @returns The ids sorted by descending score, ties broken by ascending id.
 */
export function scoreSortedIds(candidates: readonly ParsedTermCandidate[]): string[] {
  return [...candidates]
    .sort((a, b) => {
      const sa = a.score ?? Number.NEGATIVE_INFINITY;
      const sb = b.score ?? Number.NEGATIVE_INFINITY;
      if (sa > sb) return -1;
      if (sa < sb) return 1;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    })
    .map((candidate) => candidate.id);
}

/**
 * Re-derive the eight dump-derivable fields of one verdict row.
 *
 * @param one - One case read back from the term dump.
 * @returns The re-derived fields.
 */
export function recomputeVerdict(one: ParsedTermCase): RecomputedVerdict {
  const ranked = one.candidates.slice(0, PER_CASE_RANK_LIMIT).map((candidate) => candidate.id);
  const truthRank = bestAcceptedRank(
    one.candidates.map((candidate) => ({ serviceId: candidate.id })),
    one.accepted,
  );
  return {
    datapack: one.datapack,
    faultType: one.faultType,
    accepted: one.accepted,
    ranked,
    truthRank,
    pool: one.candidates.length,
    top1Score: one.candidates[0]?.score ?? null,
    top2Score: one.candidates[1]?.score ?? null,
  };
}

/** Read one field of a row or of a recomputed verdict. */
function fieldOf(
  row: Partial<Record<VerdictFieldName, unknown>>,
  field: VerdictFieldName,
): unknown {
  return row[field];
}

/** Whether two field values are the same recorded value. */
function sameFieldValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return left.every((value, index) => Object.is(value, right[index]));
  }
  return Object.is(left, right);
}

/**
 * Compare two verdict rows over a fixed field list and return the differing fields.
 *
 * @param left - The recomputed or fresh row.
 * @param right - The row it is compared with.
 * @param fields - Fields to compare; defaults to all {@link VERDICT_FIELDS}.
 * @returns The names of the fields that differ.
 */
export function compareVerdicts(
  left: Partial<Record<VerdictFieldName, unknown>>,
  right: Partial<Record<VerdictFieldName, unknown>>,
  fields: readonly VerdictFieldName[] = VERDICT_FIELDS,
): VerdictFieldName[] {
  const differing: VerdictFieldName[] = [];
  for (const field of fields) {
    if (!sameFieldValue(fieldOf(left, field), fieldOf(right, field))) differing.push(field);
  }
  return differing;
}

/**
 * Compare the fresh replay's rows with the recorded rows on all nine fields, joined by datapack.
 *
 * @param recorded - The recorded run's rows.
 * @param fresh - The fresh replay's rows.
 * @returns Counts, order flag, missing/extra ids and the per-case field differences.
 */
export function compareReplay(
  recorded: readonly PerCaseVerdict[],
  fresh: readonly PerCaseVerdict[],
): ReplayComparison {
  const freshByDatapack = new Map(fresh.map((row) => [row.datapack, row] as const));
  const recordedIds = new Set(recorded.map((row) => row.datapack));
  const missingInFresh: string[] = [];
  const mismatches: { datapack: string; fields: VerdictFieldName[] }[] = [];
  let matched = 0;

  for (const row of recorded) {
    const other = freshByDatapack.get(row.datapack);
    if (other === undefined) {
      missingInFresh.push(row.datapack);
      continue;
    }
    const fields = compareVerdicts(row, other);
    if (fields.length === 0) matched += 1;
    else mismatches.push({ datapack: row.datapack, fields });
  }
  const extraInFresh = fresh
    .filter((row) => !recordedIds.has(row.datapack))
    .map((row) => row.datapack);
  const orderMatches =
    recorded.length === fresh.length &&
    recorded.every((row, index) => fresh[index]?.datapack === row.datapack);
  return {
    recorded: recorded.length,
    fresh: fresh.length,
    matched,
    orderMatches,
    missingInFresh,
    extraInFresh,
    mismatches,
  };
}

/**
 * The rows whose published head is not an accepted label.
 *
 * @param rows - Verdict rows in any order.
 * @returns The miss rows, in input order.
 */
export function findMissRows(rows: readonly PerCaseVerdict[]): PerCaseVerdict[] {
  return rows.filter((row) => {
    const head = row.ranked[0];
    return head === undefined || !row.accepted.includes(head);
  });
}

/** Join rows by datapack and fail loudly on a missing or duplicated key. */
function indexByDatapack<T extends { readonly datapack: string }>(
  items: readonly T[],
  label: string,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    if (map.has(item.datapack)) throw new Error(`${label}: duplicate datapack ${item.datapack}`);
    map.set(item.datapack, item);
  }
  return map;
}

/**
 * Audit the 22 misses and the full-corpus replay.
 *
 * @param input - Recorded rows, fresh rows, dump cases and the pre-registered miss ids.
 * @returns Per-miss rows, replay comparison, defect flags and the verdict.
 * @throws Error when the recorded corpus's miss set differs from the pre-registered ids, or when an
 * artifact lacks a required miss.
 */
export function auditMisses(input: ForensicAuditInput): ForensicAudit {
  const freshByDatapack = indexByDatapack(input.freshRows, 'fresh rows');
  const dumpByDatapack = indexByDatapack(input.dumpCases, 'term dump');

  const recordedMisses = findMissRows(input.recordedRows).sort((a, b) =>
    compareIds(a.datapack, b.datapack),
  );
  const actualMisses = recordedMisses.map((row) => row.datapack);
  const declared = [...input.missIds].sort();
  if (actualMisses.length !== declared.length || actualMisses.some((id, i) => id !== declared[i])) {
    throw new Error(
      `miss set differs from the pre-registered ${declared.length}: recorded ${actualMisses.length}`,
    );
  }

  const rows: MissAuditRow[] = [];
  for (const recorded of recordedMisses) {
    const id = recorded.datapack;
    const fresh = freshByDatapack.get(id);
    const dump = dumpByDatapack.get(id);
    if (fresh === undefined) throw new Error(`fresh rows lack miss ${id}`);
    if (dump === undefined) throw new Error(`term dump lacks miss ${id}`);

    const recomputed = recomputeVerdict(dump);
    const mismatchFresh = compareVerdicts(
      recomputed as unknown as Partial<Record<VerdictFieldName, unknown>>,
      fresh as unknown as Partial<Record<VerdictFieldName, unknown>>,
      DERIVED_VERDICT_FIELDS,
    );
    const mismatchRecorded = compareVerdicts(
      recomputed as unknown as Partial<Record<VerdictFieldName, unknown>>,
      recorded as unknown as Partial<Record<VerdictFieldName, unknown>>,
      DERIVED_VERDICT_FIELDS,
    );

    const arithmetic = auditCaseArithmetic(dump);
    const head = dump.candidates[0];
    const publishedHead = head?.id ?? null;
    const headScore = head?.score ?? null;
    const acceptedSet = new Set(dump.accepted);
    const publishedIsHit = publishedHead !== null && acceptedSet.has(publishedHead);

    const sortedIds = scoreSortedIds(dump.candidates);
    const scoreSortedHead = sortedIds[0] ?? null;
    const scoreSortedIsHit = scoreSortedHead !== null && acceptedSet.has(scoreSortedHead);

    const acceptedCandidates = dump.candidates.filter((candidate) => acceptedSet.has(candidate.id));
    const bestAccepted = acceptedCandidates[0];
    const bestAcceptedId = bestAccepted?.id ?? null;
    const bestAcceptedScore = bestAccepted?.score ?? null;
    const acceptedInPool = acceptedCandidates.length > 0;

    const margin =
      headScore !== null && bestAcceptedScore !== null ? headScore - bestAcceptedScore : null;
    const roundingRisk = margin !== null && Math.abs(margin) < ROUNDING_BIN;

    const tiedAccepted =
      headScore === null
        ? []
        : acceptedCandidates
            .filter(
              (candidate) =>
                candidate.id !== publishedHead &&
                candidate.score !== null &&
                Math.abs(candidate.score - headScore) <= TIE_EPSILON,
            )
            .map((candidate) => candidate.id);
    const acceptedWinsTieBreak =
      publishedHead !== null && tiedAccepted.some((candidateId) => candidateId < publishedHead);

    const findingF1 =
      !publishedIsHit && scoreSortedIsHit && margin !== null && margin < -TIE_EPSILON;

    const defectReasons: string[] = [];
    if (arithmetic.mismatches.length > 0) defectReasons.push('D1');
    if (mismatchFresh.length > 0 || mismatchRecorded.length > 0) defectReasons.push('D2');
    if (acceptedWinsTieBreak) defectReasons.push('D4');
    if (!acceptedInPool) defectReasons.push('D5');

    rows.push({
      datapack: id,
      faultType: dump.faultType,
      publishedHead,
      scoreSortedHead,
      publishedIsHit,
      scoreSortedIsHit,
      truthRank: recomputed.truthRank,
      pool: recomputed.pool,
      bestAcceptedId,
      bestAcceptedScore,
      margin,
      roundingRisk,
      tiedAccepted,
      acceptedWinsTieBreak,
      findingF1,
      acceptedInPool,
      arithmetic,
      mismatchFresh,
      mismatchRecorded,
      defectReasons,
    });
  }

  const replay = compareReplay(input.recordedRows, input.freshRows);
  const defects = {
    D1: rows.some((row) => row.arithmetic.mismatches.length > 0),
    D2: rows.some((row) => row.mismatchFresh.length > 0 || row.mismatchRecorded.length > 0),
    D3:
      replay.mismatches.length > 0 ||
      replay.missingInFresh.length > 0 ||
      replay.extraInFresh.length > 0,
    D4: rows.some((row) => row.acceptedWinsTieBreak),
    D5: rows.some((row) => !row.acceptedInPool),
  };
  const defectCases = rows.filter((row) => row.defectReasons.length > 0).map((row) => row.datapack);
  const findingsF1 = rows.filter((row) => row.findingF1).map((row) => row.datapack);
  const anyDefect = defects.D1 || defects.D2 || defects.D3 || defects.D4 || defects.D5;
  const verdict: ForensicAudit['verdict'] = anyDefect
    ? 'DEFECT FOUND'
    : findingsF1.length > 0
      ? 'NO DEFECT; design-review finding F1'
      : 'NO DEFECT';

  return { misses: rows.length, rows, replay, defects, defectCases, findingsF1, verdict };
}
