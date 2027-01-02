/**
 * Where the per-edge latency term's calibrated floor APPLIES.
 *
 * `latMinRise` (`10.3`) is a calibrated mask: it deletes rises between 1 and the
 * floor so a weak rival cannot outvote a source, and it was solved as a pair with
 * `latWeight` (`micro-kinetic-ts-docs/fse26-latency-shape-verdict.md`). That calibration assumes the
 * case carries the other direction channel — the failed-edge ledger — or at least a
 * rise that clears the floor.
 *
 * A case with **no failed trace edges and no rise above the floor** carries neither:
 * the floor masks the whole channel, and the case has no direction signal at all.
 * There the floor is not a precision knob, it is silence. The two jurisdictions:
 *
 * - `'every-case'` — the floor applies everywhere, exactly as before this module
 *   existed. Kept reachable as the ablation of the jurisdiction itself.
 * - `'unadjudicated'` — when a case has no failed trace edges AND its strongest
 *   inbound latency rise is BELOW the calibrated floor, the floor is replaced by a
 *   relative bar at half the champion's EXCESS rise
 *   (`1 + share × (championRise − 1)`). The champion is always admitted; a rise
 *   below half the champion's excess is still treated as the uncalibrated noise the
 *   floor existed to mask. When a case has a rise at or above the floor, or when it
 *   has failed edges to arbitrate direction, the calibrated floor applies unchanged.
 *
 * The relative bar is a MASK on the rise, not a reshaping of the score: the surviving
 * maximum is still the case maximum, the divisor does not move, and no slope is
 * raised or compressed. It only decides which rises enter the normalisation.
 *
 * @module tree/pruning/latency-floor-jurisdiction
 */

/**
 * Which cases the calibrated latency floor governs.
 *
 * - `'every-case'` — the floor applies to every case (pre-jurisdiction behaviour).
 * - `'unadjudicated'` — a case without failed trace edges whose champion rise is below
 *   the floor is read against half the champion's excess instead.
 */
export type LatencyFloorJurisdiction = 'every-case' | 'unadjudicated';

/**
 * The jurisdiction vocabulary, spelled once so a parser, an artifact field and a
 * report line cannot disagree about which words the engine accepts.
 */
export const LATENCY_FLOOR_JURISDICTIONS: Readonly<Record<LatencyFloorJurisdiction, true>> = {
  'every-case': true,
  unadjudicated: true,
};

/**
 * Whether a string names a jurisdiction the engine accepts.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link LATENCY_FLOOR_JURISDICTIONS}.
 */
export function isLatencyFloorJurisdiction(value: string): value is LatencyFloorJurisdiction {
  return Object.hasOwn(LATENCY_FLOOR_JURISDICTIONS, value);
}

/**
 * The ENGINE default jurisdiction: the calibrated floor applies to every case.
 *
 * The FSE'26 runner declares `'unadjudicated'` as its measured configuration
 * (see `DEFAULT_FSE26_LAT_FLOOR_JURISDICTION` in `fse26-cli.ts`); the engine
 * default stays `'every-case'` because the golden nine-cell anchor is scored
 * through a runner that does not forward this option and its edgeLatency is
 * NOT empty (the traces carry durations), so a changed engine default moved
 * four cells by -2/-3/-2/+4. The engine default is therefore the calibrated
 * floor that every pre-505 measurement used.
 */
export const DEFAULT_LATENCY_FLOOR_JURISDICTION: LatencyFloorJurisdiction = 'every-case';

/**
 * Share of the champion's excess rise a callee must hold to stay admitted when the
 * floor has been lowered for an unadjudicated case.
 *
 * The relative bar is `1 + share × (championRise − 1)`: at `0.5` a challenger whose
 * excess rise is at least half the champion's is kept (it is plausibly the same
 * event), while weaker rises — the noise the calibrated floor masked — stay out.
 */
export const LAT_RELATIVE_FLOOR_SHARE = 0.5;

/**
 * Resolve the rise floor the per-edge latency term reads for one case.
 *
 * @param input.jurisdiction - The jurisdiction in force.
 * @param input.calibrated - The configured calibrated floor (`latMinRise`).
 * @param input.hasFailedEdges - Whether the case carries any failed trace edge.
 * @param input.championRise - The largest eligible inbound latency rise, or `0` when
 *   no edge is eligible. Must be finite.
 * @returns The rise floor, always ≥ 1.
 */
export function resolveLatencyFloor(input: {
  readonly jurisdiction: LatencyFloorJurisdiction;
  readonly calibrated: number;
  readonly hasFailedEdges: boolean;
  readonly championRise: number;
}): number {
  const { jurisdiction, calibrated, hasFailedEdges, championRise } = input;
  if (jurisdiction !== 'unadjudicated') return calibrated;
  if (hasFailedEdges) return calibrated;
  if (!Number.isFinite(championRise)) return calibrated;
  if (championRise >= calibrated) return calibrated;
  // Below the floor the channel has no champion the calibration recognises; the
  // relative bar keeps what shares the champion's event and drops the rest.
  return Math.max(1, 1 + LAT_RELATIVE_FLOOR_SHARE * (championRise - 1));
}
