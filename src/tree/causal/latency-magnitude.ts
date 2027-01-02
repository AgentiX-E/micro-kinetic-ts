/**
 * The latency-magnitude term: a candidate's own `latency-90` level rise, read as a magnitude rather than a share.
 *
 * ## Why a magnitude is missing from the fusion
 *
 * Every ratio term in the ranking answers "how far did this node move against its own baseline" or "how much
 * of the case does it own". None of them answers "how big was the response its callers actually waited on".
 * `selfAnomalyLog1p` compresses the node's anomaly through a case-wide normalisation (rank or share), so a
 * node whose tail latency multiplied by sixty and a node whose tail latency rose by half can land on nearly
 * the same value once the case's largest anomaly is factored out. The `rise` term is a direction gate (a rise
 * against a collapse), not an amplitude. On the golden 735 the missing amplitude is visible in the delay and
 * loss blocks: the truth's `latency-90` post/pre median ratio exceeds the reported head's in 15 of the 22
 * misses that remain after the corroborated-callee arm, while the falsified attribution `temporalWeight`
 * ("earliest onset is the source") stays at zero.
 *
 * ## The statistic
 *
 * `magnitude(v) = ln(min(max(rise90(v), 1), LATENCY_MAGNITUDE_CAP))` where `rise90(v)` is the `latency-90`
 * channel's post-injection median over its pre-injection median — the same level-rise statistic the
 * topological deduction's channel precedence reads (`channelLevelRise`), measured on the same boundary and
 * with the same sample floor. The logarithm keeps a 500x rise from swamping the rest of the sum; the cap
 * keeps a single unbounded series from doing the same.
 *
 * A service whose `latency-90` cannot be measured across the boundary is ABSENT from the map rather than
 * present at zero, on the rule every sparse term map follows: an unmeasured node contributes nothing and the
 * term can only reward a node the case can measure. A measured collapse (`rise90 <= 1`) contributes exactly
 * zero — a fall is not evidence of a source, and a negative magnitude would let a quiet node be pushed down
 * by a term whose claim is about rises.
 *
 * ## Admission status
 *
 * Enrolled at {@link DEFAULT_LATENCY_MAGNITUDE_WEIGHT} = 0.2 (a previous revision). The reading is 719/735 = 97.82 %
 * against the 711 anchor (+9 gains, −1 loss, no cell down, RE3 90/90, exact McNemar two-sided p = 0.0215); the
 * weight was first found in-sample in a previous revision and re-validated on a pre-registered held-out half in 545
 * (held-in re-selection 0.2, held-out 3 gains / 1 loss). The in-sample discovery is disclosed in
 * The latency-magnitude benchmark note, which owns the measurement. Its input is a plain metric channel
 * (`latency-90`) the golden corpus carries; the term is inert on corpora whose labels are not that channel.
 *
 * @module tree/causal/latency-magnitude
 */

import type { MetricMap, ServiceId } from '../../core/index.js';
import { channelLevelRise, DEFAULT_CHANNEL_RISE_MIN_SAMPLES } from './channel-rises.js';

/** The channel the term reads: the tail latency callers experience at the candidate's boundary. */
export const LATENCY_MAGNITUDE_CHANNEL = 'latency-90';

/** Ceiling the log magnitude is clamped to, so one unbounded series cannot swamp the fusion sum. */
export const LATENCY_MAGNITUDE_CAP = 100;

/**
 * The shipped weight of the latency-magnitude term — **0.2**, the arm enrolled in a previous revision.
 *
 * Measured on the golden nine cells: 719/735 = 97.82 % against the 711 anchor, +9 gains and −1 loss, no cell
 * down, RE3 90/90 (exact McNemar two-sided p = 0.0215). 0 remains reachable as the ablation.
 *
 * Kept beside the module rather than only in `pruner.ts` because the term's own docblock is where its
 * measurement is recorded, and a reader following the term to its number should not have to cross files.
 */
export const DEFAULT_LATENCY_MAGNITUDE_WEIGHT = 0.2;

/**
 * Per-service `ln(min(max(rise, 1), cap))` of the `latency-90` level rise.
 *
 * @param metrics - The case's telemetry, keyed by service id.
 * @param injectTimeMs - The case's injection anchor; samples strictly before it are the pre side.
 * @param minSamples - The fewest finite samples either side needs before the ratio is defined.
 * @param cap - Ceiling applied to the rise before the logarithm.
 * @returns `serviceId → magnitude` for every service whose `latency-90` channel could be measured. A service
 *   without a measurable channel, or whose rise is not a finite positive ratio, is absent from the map.
 */
export function computeLatencyMagnitudeScores(
  metrics: MetricMap,
  injectTimeMs: number,
  minSamples: number = DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
  cap: number = LATENCY_MAGNITUDE_CAP,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!Number.isFinite(injectTimeMs) || injectTimeMs <= 0) return scores;
  for (const [serviceId, series] of metrics) {
    // First matching label wins, the same rule `computeChannelRises` follows: a corpus that repeats the
    // channel cannot make the value depend on the order the loader happened to emit.
    const channel = series.find((entry) => entry.label === LATENCY_MAGNITUDE_CHANNEL);
    if (channel === undefined) continue;
    const rise = channelLevelRise(channel, injectTimeMs, minSamples);
    if (rise === undefined) continue;
    scores.set(serviceId, rise <= 1 ? 0 : Math.log(Math.min(rise, cap)));
  }
  return scores;
}
