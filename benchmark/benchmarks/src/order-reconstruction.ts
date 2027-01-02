/**
 * The order the TERMS produce — the control every "what did the pass do" reading needs.
 *
 * ## The claim this module replaces
 *
 * `pass-ledger.ts` priced the two relational passes by re-sorting a dump on `score` and calling that "the engine
 * without the passes". The claim was load-bearing: it is what made a `−23` on RCAEval quotable without a second
 * dispatch. It is also false, and the corpus says so without ambiguity: on `RE1`'s 375 cases the published order
 * differs from the score order on **31**, and the published head is sometimes **half a point** below the score
 * head (`re1ob_checkoutservice_loss_3`: `paymentservice` at −0.322 published first, `checkoutservice` at +0.208
 * published second). A pass cannot explain that: `RE1` carries no traces and no fault-free band, so neither pass
 * can act at all, and a re-sort that disagrees with a run whose passes are inert is a re-sort that is reading the
 * wrong function.
 *
 * It was reading `sort(score)`. The engine publishes `pin(margin(score))`:
 *
 * 1. **The emission term's jurisdiction** (`orderWithEmissionJurisdiction`) — every candidate the emission map
 *    could not measure carries a protective margin, a quarter of the term's largest measured contribution in
 *    the case; candidates are then ordered by score plus that margin, ties by id. An unmeasured node inside the
 *    margin keeps its lead even when a measured node outscores it, while a measured lead beyond the margin
 *    still takes the head.
 * 2. **The label prior's `tail` jurisdiction** (`pinHeadFirst`) — the head of the order the prior would have
 *    produced had it been SILENT is clamped to position 1, which is how `Top@1` invariance under the prior is a
 *    construction rather than a hope.
 *
 * Both are order transforms that leave every `score` untouched, so a dump is consistent with its own scores and
 * still not sorted by them. Rebuilding the two transforms from the dump's own triples — and the engine's own two
 * functions, imported rather than re-implemented — reproduces the published order on **1 470 of 1 470** recorded
 * RCAEval cases across both arms (375 + 270 + 90, anchored and boundary-free). The residual is zero, which is a
 * stronger statement than "explained": there is nothing left for a third mechanism to do.
 *
 * ## What follows for the ledger
 *
 * The reconstruction is the control the ledger always meant to use. With it, the passes' contribution on RCAEval
 * is **0 cases**, not `−23`: the published order equals the reconstruction in every case, so neither pass moved
 * anything, and the `−23` was the score order's disagreement with two jurisdictions the run had switched on.
 *
 * ## What this module refuses
 *
 * A dump whose `Σ weight × slope` does not reproduce its own `score` is refused, because the order this module
 * builds would then be about a number the artifact never published — and the alternative (using the printed
 * `score` as the sort key while the terms say something else) is a silent blend of two arithmetic. A dump without
 * terms is refused for the same reason at a coarser grain: without factors there is no prior contribution to
 * subtract and no emission presence to read, so the only order it can produce is the one this module exists to
 * correct. `pass-ledger.ts` falls back to that proxy and COUNTS the rows it fell back on, so a report over an
 * older dump says so on its face.
 *
 * @module benchmarks/order-reconstruction
 */

import type { ServiceId } from '../../src/core/index.js';
import {
  orderWithEmissionJurisdiction,
  pinHeadFirst,
  type EmissionJurisdictionRow,
} from '../../src/tree/index.js';

import type { TermDumpTriple } from './terms-dump.js';

/**
 * The largest `|Σ w·v − score|` a dump may carry and still be reconstructable.
 *
 * `1e-9` rather than exact equality because the artifact's score travelled through a JSON round trip and the sum
 * is rebuilt from the same doubles: any disagreement at this scale is a printing artefact, and any disagreement
 * above it is a different number. The recorded corpora answer **0** — the residual is not merely small, it is
 * absent — which is what makes this a fence rather than a tolerance.
 */
export const RECONSTRUCTION_TOLERANCE = 1e-9;

/** The term whose presence is sparse, and therefore a JURISDICTION rather than a magnitude. */
const EMISSION_TERM = 'emission';

/** The term whose silence defines the order the `tail` jurisdiction pins the head of. */
const PRIOR_TERM = 'labelPrior';

/** One candidate, as the dump spells it. `terms` is optional so a caller over an older dump still type-checks. */
export interface OrderCandidate {
  readonly id: string;
  /** The `finalScore` the run ordered by, or `null` when the producer did not populate one. */
  readonly score: number | null;
  readonly terms?: readonly TermDumpTriple[] | undefined;
}

/** Why a dump could not be reconstructed. Each names the ABSENT input rather than a symptom. */
export type OrderRefusal = 'no-terms' | 'no-score' | 'sum-disagrees';

/** A reconstruction, and the two facts a reader needs to trust it again on the next dump. */
export interface OrderReconstruction {
  /** The published order this module rebuilds: `pin(stratify(score))`, best first. */
  readonly order: readonly string[];
  /** The head the SCORES alone produce — the proxy the ledger used to call the passes-off engine. */
  readonly scoreHead: string | undefined;
  /**
   * Whether the two heads differ.
   *
   * This is the footprint of the two jurisdictions, and on a run whose passes are inert it is also the number of
   * cases a score-sorted reading would misread as the passes' doing.
   */
  readonly jurisdictionMoves: boolean;
  /** `max |Σ w·v − score|` over the candidates, so the arithmetic the fence judged travels with the answer. */
  readonly residual: number;
}

/** A reconstruction, or the reason there is none. */
export type ReconstructionResult =
  | { readonly ok: true; readonly value: OrderReconstruction }
  | { readonly ok: false; readonly reason: OrderRefusal; readonly detail: string };

/** One candidate's arithmetic, read from its triples. */
interface CandidateArithmetic {
  readonly id: string;
  readonly score: number;
  /** `Σ w·v` over every triple that carried both factors. */
  readonly total: number;
  /** The sum WITHOUT the prior — the `baseTotal` the `tail` jurisdiction's silent order is built from. */
  readonly baseTotal: number;
  /** The emission term's own contribution, or `undefined` when the case could not measure this node. */
  readonly emission: number | undefined;
  /** Whether the emission map carried this node at all — the distinction the margin jurisdiction reads. */
  readonly measured: boolean;
}

/**
 * Read one candidate's terms.
 *
 * A triple that carried neither factor is an ABSENCE (see `terms-dump.ts` for why `null` rather than `0`), so it joins
 * no sum. A name may appear more than once — some families build one term per contributing edge — and the sums
 * add rather than overwrite, which is what the score itself does.
 *
 * @param id - The candidate.
 * @param score - The score the run published for it.
 * @param terms - Its triples.
 * @returns The four sums the two jurisdictions read.
 */
function arithmeticOf(
  id: string,
  score: number,
  terms: readonly TermDumpTriple[],
): CandidateArithmetic {
  let total = 0;
  let baseTotal = 0;
  let emission = 0;
  let measured = false;
  for (const [name, weight, slope] of terms) {
    if (name === EMISSION_TERM) {
      // Presence, not magnitude: `buildTerm` omits both factors when the source did not carry the id, so a
      // triple with a numeric weight IS the map's membership — including when the share is a measured zero.
      if (weight !== null && slope !== null) measured = true;
    }
    if (weight === null || slope === null) continue;
    const contribution = weight * slope;
    total += contribution;
    if (name === EMISSION_TERM) emission += contribution;
    if (name === PRIOR_TERM) continue;
    baseTotal += contribution;
  }
  return {
    id,
    score,
    total,
    baseTotal,
    emission: measured ? emission : undefined,
    measured,
  };
}

/** The rows one jurisdiction pass reads, at a given score. */
function rowsAt(
  arithmetic: readonly CandidateArithmetic[],
  scoreOf: (row: CandidateArithmetic) => number,
): EmissionJurisdictionRow[] {
  return arithmetic.map((row) => {
    const score = scoreOf(row);
    return {
      serviceId: row.id as ServiceId,
      score,
      // The engine subtracts the term's recorded contribution from the score it is re-ordering (`baseScore:
      // score - contribution`), so the reconstruction subtracts the same quantity rather than re-deriving the
      // base from the triples a second way. One arithmetic, one answer.
      baseScore: score - (row.emission ?? 0),
      measured: row.measured,
    };
  });
}

/**
 * The head of the score order — the reading this module exists to replace.
 *
 * Stated here so the two can be compared WITHOUT a second sort implementation drifting from the engine's: the
 * comparator is the engine's own (`score` descending, id ascending).
 *
 * @param arithmetic - The candidates.
 * @returns The head, or `undefined` for an empty case.
 */
function scoreHeadOf(arithmetic: readonly CandidateArithmetic[]): string | undefined {
  let head: CandidateArithmetic | undefined;
  for (const row of arithmetic) {
    if (head === undefined || row.score > head.score) head = row;
    else if (row.score === head.score && row.id < head.id) head = row;
  }
  return head?.id;
}

/**
 * Rebuild the order the terms produce, with the engine's own two order transforms.
 *
 * @param candidates - The case's candidates, in the order the run published them.
 * @returns The reconstruction, or the absent input that made one impossible.
 */
export function reconstructOrder(candidates: readonly OrderCandidate[]): ReconstructionResult {
  const arithmetic: CandidateArithmetic[] = [];
  let residual = 0;
  for (const candidate of candidates) {
    if (candidate.terms === undefined) {
      return {
        ok: false,
        reason: 'no-terms',
        detail: `${candidate.id} carries no terms, so neither jurisdiction can be rebuilt`,
      };
    }
    if (candidate.score === null) {
      return {
        ok: false,
        reason: 'no-score',
        detail: `${candidate.id} carries no score, so there is no key to order by`,
      };
    }
    const row = arithmeticOf(candidate.id, candidate.score, candidate.terms);
    residual = Math.max(residual, Math.abs(row.total - row.score));
    arithmetic.push(row);
  }
  if (residual > RECONSTRUCTION_TOLERANCE) {
    return {
      ok: false,
      reason: 'sum-disagrees',
      detail: `Σ weight × slope differs from the published score by ${residual}`,
    };
  }

  const live = orderWithEmissionJurisdiction(rowsAt(arithmetic, (row) => row.score));
  // The quiet order reads the total WITHOUT the prior, through the SAME jurisdiction — the term is silenced, not
  // the pipeline. Building it with a plain sort would compare the pin against a different function.
  const silent = orderWithEmissionJurisdiction(rowsAt(arithmetic, (row) => row.baseTotal));
  const head = silent[0];
  const order =
    head === undefined ? [] : pinHeadFirst(live, head.serviceId).map((row) => row.serviceId);
  const scoreHead = scoreHeadOf(arithmetic);
  return {
    ok: true,
    value: {
      order,
      scoreHead,
      jurisdictionMoves: scoreHead !== order[0],
      residual,
    },
  };
}

/** What a reconstruction says about one recorded case. */
export type CaseVerdict =
  /** The published order is the terms' order: neither pass moved this case. */
  | 'terms-explain'
  /** The published order differs: the passes moved it, and the reconstruction is the control it moved from. */
  | 'pass-moved'
  /** The dump could not be reconstructed, so this case cannot be judged. */
  | 'refused';

/** One case's verdict, with the detail a report needs to print. */
export interface CaseReading {
  readonly verdict: CaseVerdict;
  /** The first position at which the published order and the reconstruction disagree, or `-1`. */
  readonly firstDifference: number;
  /** The order the terms produce, so a report can print the candidate the published order did not name. */
  readonly reconstructed: readonly string[];
  /** The refusal, when there is one. */
  readonly refusal: string | undefined;
  /** Whether the score order and the reconstruction disagree at the head. */
  readonly jurisdictionMoves: boolean;
}

/**
 * Judge one recorded case against its own terms.
 *
 * @param published - The order the run published.
 * @param candidates - The case's candidates.
 * @returns The verdict, and where the two orders first part company.
 */
export function readCase(
  published: readonly string[],
  candidates: readonly OrderCandidate[],
): CaseReading {
  const reconstruction = reconstructOrder(candidates);
  if (!reconstruction.ok) {
    return {
      verdict: 'refused',
      firstDifference: -1,
      reconstructed: [],
      refusal: `${reconstruction.reason}: ${reconstruction.detail}`,
      jurisdictionMoves: false,
    };
  }
  const { order, jurisdictionMoves } = reconstruction.value;
  let firstDifference = -1;
  const width = Math.max(published.length, order.length);
  for (let index = 0; index < width; index += 1) {
    if (published[index] !== order[index]) {
      firstDifference = index;
      break;
    }
  }
  return {
    verdict: firstDifference === -1 ? 'terms-explain' : 'pass-moved',
    firstDifference,
    reconstructed: order,
    refusal: undefined,
    jurisdictionMoves,
  };
}
