/**
 * The emission term's JURISDICTION — the candidates the term could not measure keep a protective MARGIN.
 *
 * ## The defect this module addresses
 *
 * `computeEmissionScores` returns a SPARSE map: a service is present only when it carries both channels, both
 * series are aligned, both windows have traffic, and its per-request error rate ROSE. Absence therefore means
 * "this case cannot answer for this node" — no channel, no denominator, no rise — and the module's own record
 * spells out that a case whose best `Δλ` is below the floor yields an EMPTY map rather than a map of zeros.
 *
 * The term, however, is additive: `score += w × share(v)`, and a lookup that misses yields the neutral `0`. So
 * an absent node was scored as if it had been MEASURED AT ZERO, and a share of zero loses to every node the term
 * could measure. That is precisely the defect this repository refuses everywhere else — a rejected span is
 * absent, not a zero; a refused channel is absent, not a low score.
 *
 * ## The rule: a protective margin, not a hard veto and not a penalty
 *
 * An absent node is not measured at zero; it is treated as UNKNOWN below a measured node's lead by a single
 * margin. The margin is read from the term's OWN stake in the case — the largest contribution it awarded any
 * candidate — so it carries no unit of its own and scales with the weight:
 *
 * ```
 * C     = max over measured rows of (score − baseScore)          // the term's largest award here
 * M     = EMISSION_JURISDICTION_MARGIN_FRACTION × C             // the protective margin
 * key(v) = score(v) + (measured(v) ? 0 : M)                     // unmeasured rows get M
 * ```
 *
 * Order by `key` descending, ties broken by `serviceId` ascending (the comparator every ranking in this package
 * uses). A measured candidate overtakes an unmeasured one only when its score exceeds the unmeasured score by
 * more than the margin; an unmeasured leader inside the margin is protected, and two candidates on the same side
 * of the measured/unmeasured boundary compare on their scores exactly as before.
 *
 * Two consequences are worth stating because they are what the corpus measured:
 *
 * - When the map is empty, when every node is measured, or when the term awarded nothing (`C = 0`), `M = 0` and
 *   the rule degenerates to the ordinary score order. An inert term costs nothing.
 * - The margin scales with `emissionWeight` and with the case's own largest share, so it is invariant to the
 *   number of candidates and to the units the score happens to be expressed in. It is NOT a constant deducted
 *   from every unmeasured node; it is the measured stratum's own loudest contribution, held back from overturning
 *   an absence without a clear lead beyond it.
 *
 * ## What this replaces, and why
 *
 * The previous rule was a HARD stratified jurisdiction: the base order (scores without the emission term) gave
 * the measured stratum its slots, and measured nodes could only permute inside them. It protected every
 * unmeasured leader no matter how large a measured candidate's lead, and it forfeited four cases whose truth IS
 * the case's largest emitter (`micro-kinetic-ts-docs/emission-jurisdiction.md` §5). A hard veto cannot distinguish a measured
 * node's huge lead from a tiny one. On the 735-case strict battery the hard rule reads 695; the margin rule reads
 * 697 with the same Top@3/Top@5 and no cell down — it recovers the two `orders_f4_2` / `orders_f4_3` cases the
 * hard rule forfeited while still protecting every case the hard rule won.
 *
 * The full measurement, the flat margin window and the alternatives that were refused live in
 * `micro-kinetic-ts-docs/emission-jurisdiction.md`.
 *
 * @module pruning/emission-jurisdiction
 */

import type { ServiceId } from '../../core/index.js';

/**
 * Fraction of the emission term's largest measured contribution granted to an UNMEASURED candidate as a
 * protective margin.
 *
 * Shipped at **0.25**, the midpoint of the flat window `[0.05, 0.45]` on the strict 735-case battery (every value
 * in that window reads `697 / 715 / 728`; below `0.05` the two recovered cases are not cleared and above `0.45`
 * a protected case is lost). Measured 2026-12-27 on the strict semantic battery and the Cloud-OpsBench six arms;
 * the derivation, the grid and the rejected alternatives are in `micro-kinetic-ts-docs/emission-jurisdiction.md`.
 */
export const EMISSION_JURISDICTION_MARGIN_FRACTION = 0.25;

/**
 * One candidate, as the ranking sees it at the moment the emission term is applied.
 *
 * `score` includes the term's contribution and `baseScore` does not, so `score − baseScore` is the term's
 * contribution — the quantity `marginOf` reads without needing the term's internal representation.
 */
export interface EmissionJurisdictionRow {
  /** The candidate's service id. */
  readonly serviceId: ServiceId;
  /** The final score, WITH the emission term's contribution. */
  readonly score: number;
  /** The final score, WITHOUT it. */
  readonly baseScore: number;
  /** Whether the case's emission map carried this candidate at all. */
  readonly measured: boolean;
}

/**
 * The protective margin for one case: a fixed fraction of the largest contribution the term awarded a MEASURED
 * candidate. Returns `0` when the map is empty, nobody is measured, or every measured contribution is
 * non-positive — the degenerate cases where the rule must collapse to the plain score order.
 *
 * @param rows - Every candidate being ordered.
 * @returns The margin added to unmeasured candidates' ordering keys.
 */
function marginOf(rows: readonly EmissionJurisdictionRow[]): number {
  let largest = 0;
  for (const row of rows) {
    if (!row.measured) continue;
    const contribution = row.score - row.baseScore;
    if (contribution > largest) largest = contribution;
  }
  return EMISSION_JURISDICTION_MARGIN_FRACTION * largest;
}

/**
 * Order the candidates under the emission term's margin jurisdiction.
 *
 * @param rows - Every scored candidate; the array is not mutated.
 * @returns A permutation of `rows`: unmeasured candidates carry the protective margin, then score descending,
 *   then `serviceId` ascending.
 */
export function orderWithEmissionJurisdiction<T extends EmissionJurisdictionRow>(
  rows: readonly T[],
): T[] {
  if (rows.length === 0) return [];
  const margin = marginOf(rows);
  const keyOf = (row: EmissionJurisdictionRow): number => row.score + (row.measured ? 0 : margin);
  return [...rows].sort((a, b) => {
    const d = keyOf(b) - keyOf(a);
    if (d !== 0) return d;
    return a.serviceId < b.serviceId ? -1 : a.serviceId > b.serviceId ? 1 : 0;
  });
}
