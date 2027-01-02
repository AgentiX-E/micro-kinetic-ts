/**
 * Ground-truth-faithful root-SET scores for the OPS-Lite causal-process artifact.
 *
 * ## Why a second scorer exists
 *
 * OpenRCA 2.0 (arXiv:2606.27154) defines its headline outcome metric over a *set*: "Exact Match (EM) requires
 * the predicted set to match ground truth exactly", scored on `(service, fault_kind)` pairs, with AnySvc the
 * service-only relaxation. A previous revision's `ops-lite-process-score.ts` credits a single answer instead — its
 * `rootExactMatch` fires only for a one-root case whose Top-1 is that root — and labels the result "Root EM".
 * That is a *single-answer* score, not the paper's *set* score; on 455 scorable cases the two differ (45.9 % vs
 * 59.1 % for a GT-peeking oracle), so the labels must be kept distinct.
 *
 * This module emits the three readings a careful reader needs, and nothing more:
 *   - `rootSetExactMatch(row, k)` — strict set equality of the top-k service claims against the whole root set;
 *   - `rootSetCoverage(row, k)` — recall-family: is the whole root set contained in the top-k?
 *   - `oracleRootSetExactMatch(row)` — chooses k=|roots| USING ground truth, an upper bound, explicitly NOT fair.
 *
 * It is a SECOND READER of a frozen artifact: it never re-ranks, never calls a model, and is scored at ¥0. Every
 * defective row (no roots, no ranking, k=0) is COUNTED as a miss, never dropped, so a defect lowers the average.
 *
 * @module benchmarks/ops-lite-root-set-score
 */

/** A PAVE component projected onto the service ids the ranking speaks in. */
import type { ProcessGroundTruth } from './ops-lite-process-score.js';

/** One case: the engine's ranked services beside the case's PAVE ground truth. */
export interface RootSetCase {
  readonly datapack: string;
  readonly ranked: readonly string[];
  readonly gt: ProcessGroundTruth;
}

/** Project a PAVE component id onto a service id (mirrors the 394 scorer's grammar). */
function toService(component: string, map: Readonly<Record<string, string>>): string {
  if (component.startsWith('service|')) return component.slice('service|'.length);
  if (component.startsWith('span|')) {
    const mapped = map[component];
    if (mapped !== undefined && mapped.length > 0) return mapped;
    const rest = component.slice('span|'.length);
    const sep = rest.indexOf('::');
    return sep >= 0 ? rest.slice(0, sep) : rest;
  }
  if (component.startsWith('container|')) {
    const mapped = map[component];
    return mapped !== undefined && mapped.length > 0 ? mapped : '';
  }
  return '';
}

/** The distinct root-cause SERVICE ids of a case. */
function rootSet(gt: ProcessGroundTruth): Set<string> {
  const roots = new Set<string>();
  for (const component of gt.rootComponents) {
    const service = toService(component, gt.componentToService);
    if (service.length > 0) roots.add(service);
  }
  return roots;
}

/**
 * Strict set EM at a fixed k: the distinct top-k ranked services must equal the whole root set.
 *
 * A duplicated ranking claim cannot fill a second root (Set de-duplicates). With no roots, no ranking, or k=0
 * the reading is false and the caller counts the defect.
 */
export function rootSetExactMatch(row: RootSetCase, k: number): boolean {
  const roots = rootSet(row.gt);
  if (roots.size === 0 || k <= 0) return false;
  const predicted = new Set(row.ranked.slice(0, k));
  if (predicted.size !== roots.size) return false;
  for (const service of roots) if (!predicted.has(service)) return false;
  return true;
}

/**
 * Recall-family coverage: the whole root set is contained in the top-k. Extra claims are ALLOWED, so this is
 * deliberately NOT an exact match — it answers "can the engine surface every root within its first k guesses?".
 */
export function rootSetCoverage(row: RootSetCase, k: number): boolean {
  const roots = rootSet(row.gt);
  if (roots.size === 0 || k <= 0) return false;
  const predicted = new Set(row.ranked.slice(0, k));
  for (const service of roots) if (!predicted.has(service)) return false;
  return true;
}

/**
 * Upper bound: choose k=|roots| using ground truth, then require strict set equality.
 *
 * This is NOT a fair score — a deployed engine does not know how many roots a case has. It is published only to
 * bound how much of the single-answer gap is attributable to the ranking cut versus to wrong root identification.
 */
export function oracleRootSetExactMatch(row: RootSetCase): boolean {
  const roots = rootSet(row.gt);
  if (roots.size === 0) return false;
  return rootSetExactMatch(row, roots.size);
}

/** Aggregate every reading over a population, counting defective rows instead of dropping them. */
export interface RootSetScore {
  readonly cases: number;
  readonly coverageAt1: number;
  readonly coverageAt2: number;
  readonly coverageAt3: number;
  /** Strict set EM at fixed k=1 — comparable to the paper only for one-root cases. */
  readonly strictSetEMAt1: number;
  /** GT-peeking upper bound — NOT a fair score. */
  readonly oracleStrictSetEM: number;
  readonly emptyRanking: number;
  readonly missingRoots: number;
}

/** Aggregate every reading over a population (defective rows counted, never dropped). */
export function scoreRootSets(rows: readonly RootSetCase[]): RootSetScore {
  const count = rows.length;
  if (count === 0) {
    return {
      cases: 0,
      coverageAt1: 0,
      coverageAt2: 0,
      coverageAt3: 0,
      strictSetEMAt1: 0,
      oracleStrictSetEM: 0,
      emptyRanking: 0,
      missingRoots: 0,
    };
  }
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let em1 = 0;
  let oracle = 0;
  let emptyRanking = 0;
  let missingRoots = 0;
  for (const row of rows) {
    if (row.ranked.length === 0) emptyRanking += 1;
    if (rootSet(row.gt).size === 0) missingRoots += 1;
    if (rootSetCoverage(row, 1)) c1 += 1;
    if (rootSetCoverage(row, 2)) c2 += 1;
    if (rootSetCoverage(row, 3)) c3 += 1;
    if (rootSetExactMatch(row, 1)) em1 += 1;
    if (oracleRootSetExactMatch(row)) oracle += 1;
  }
  return {
    cases: count,
    coverageAt1: c1 / count,
    coverageAt2: c2 / count,
    coverageAt3: c3 / count,
    strictSetEMAt1: em1 / count,
    oracleStrictSetEM: oracle / count,
    emptyRanking,
    missingRoots,
  };
}

/** A fixed-width percentage for the console table. */
function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render the readings with their semantics spelled out, so no number is ever mislabelled. */
export function formatRootSetScore(score: RootSetScore): string {
  return [
    `OPS-Lite root-set re-score: ${score.cases} cases`,
    `  coverage@1 (recall-family) ${pct(score.coverageAt1)}`,
    `  coverage@2 (recall-family) ${pct(score.coverageAt2)}`,
    `  coverage@3 (recall-family) ${pct(score.coverageAt3)}`,
    `  strict set EM @k=1        ${pct(score.strictSetEMAt1)}`,
    `  oracle strict set EM      ${pct(score.oracleStrictSetEM)}  [NOT fair: k=|roots| uses ground truth]`,
    `  empty ranking ${score.emptyRanking}  missing roots ${score.missingRoots}`,
    `  coverage is recall-family (top-k contains the whole root set); oracle is an upper bound, NOT fair`,
  ].join('\n');
}
