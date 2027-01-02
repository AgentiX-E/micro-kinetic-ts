/**
 * The error containment order: a caller may not outrank its callee when both ends report errors on a call
 * that failed with a KNOWN request shape.
 *
 * ## The defect this measures
 *
 * A downstream fault that makes a callee fail propagates UP the call graph: the callee answers with errors, and
 * its caller answers with errors while calling it. On the FSE'26 panel the additive terms cannot separate the
 * pair — both carry the same log, dual-family and anomaly evidence — so the callee lands one position below its
 * caller on several residuals (`ts4-ts-route-plan-service-exception-ztg25x`,
 * `ts5-ts-order-service-exception-wtdxfx`, `ts5-ts-security-service-exception-kprxw5`, among others). The
 * existing latency containment order does not fire on these cases because the fault moves the error channel
 * rather than a latency excursion.
 *
 * ## The conjunction
 *
 * For an adjacent pair `(caller, callee)` in the published order whose OWN interface carried a net failed-call
 * rise:
 *
 * 1. the interface recorded NO novel request shapes on that edge (`novel == 0`) — a caller emitting shapes its
 *    interface had never carried is corrupting requests (HTTPRequestReplaceMethod), and there the CALLER is
 *    the origin; the novel-shape direction term already names it;
 * 2. both ends' `http.response.error_rate` post-injection mean rises over its pre-injection mean by at least
 *    {@link ERROR_CONTAINMENT_RISE} percentage points.
 *
 * The callee is then the origin of the failure and is lifted above the caller.
 *
 * ## Why the gate on novel shapes is load-bearing
 *
 * Screened against the 513 ship order over all 1 422 FSE'26 cases, the rule without the novel gate read
 * `+6 / −15` (every loss an HTTPRequestReplaceMethod / ReplacePath case); with it, the same rule reads
 * **+6 / −0**. The failed-edge shape channel is the one measurement that separates a corrupted caller from a
 * failing callee, and this module reads it rather than re-deriving it.
 *
 * ## What this pass does NOT do
 *
 * It does not rank; it reorders ADJACENT pairs only, one forward sweep with no backtracking, exactly like the
 * latency containment order. A candidate without an error channel is left where the fusion put it: an
 * unmeasured end is not a measured zero. A run without failing-edge records returns the ranking unchanged.
 *
 * @module pruning/error-containment
 */

import type { MetricMap, ServiceId, TimeSeries } from '../../core/index.js';

import { failureEdgeKey } from './failure-containment.js';

/**
 * The smallest percentage-point rise in BOTH ends' error rate that admits an inversion.
 *
 * Half a point is one extra failed request in two hundred — the same resolvability bar the ingress-abort gate
 * uses for one side of the same channel (`INGRESS_ABORT_ERROR_RISE`), reused rather than re-tuned. The
 * offline screen over the FSE'26 panel read the same `+6 / −0` at 0.5, 1.0 and 2.0 points, so the floor is not
 * a tuned boundary.
 */
export const ERROR_CONTAINMENT_RISE = 0.5;

/** One failing interface as this pass reads it (the shape channel included). */
export interface ErrorContainmentEdge {
  readonly rise: number;
  readonly novel: number;
}

/** What {@link applyErrorContainment} needs. */
export interface ErrorContainmentInput<T> {
  /** The ranked candidates, best first, exactly as the previous passes left them. */
  readonly ranking: readonly T[];
  /** The failing interfaces, keyed by {@link failureEdgeKey}. */
  readonly failingEdges: ReadonlyMap<string, ErrorContainmentEdge>;
  /** Per-service error-rate rise, in percentage points, from {@link computeErrorRateRises}. */
  readonly errorRises: ReadonlyMap<ServiceId, number>;
  /** Override for {@link ERROR_CONTAINMENT_RISE}; absent means the shipped constant. */
  readonly riseFloor?: number | undefined;
}

/** Whether a metric label names an error-rate series this pass reads. */
export function isErrorRateSeriesLabel(label: string): boolean {
  const lower = label.trim().toLowerCase();
  return lower.includes('error_rate') || lower === 'error';
}

/**
 * Mean of a series' finite samples strictly before the injection and at or after it.
 *
 * The split is the same `t < injectTimeMs` boundary the emission and ingress-abort gates use. A side with no
 * finite sample is an ABSENCE (`undefined`), never a zero, so the gate refuses rather than reads silence as
 * a measurement.
 */
function meanBeforeAfter(
  series: TimeSeries,
  injectTimeMs: number,
): { readonly pre: number; readonly post: number } | undefined {
  const n = Math.min(series.timestamps.length, series.values.length);
  let preSum = 0;
  let preCount = 0;
  let postSum = 0;
  let postCount = 0;
  for (let i = 0; i < n; i++) {
    const value = series.values[i]!;
    if (!Number.isFinite(value)) continue;
    if (series.timestamps[i]! < injectTimeMs) {
      preSum += value;
      preCount++;
    } else {
      postSum += value;
      postCount++;
    }
  }
  if (preCount === 0 || postCount === 0) return undefined;
  return { pre: preSum / preCount, post: postSum / postCount };
}

/**
 * The largest post-minus-pre mean rise of any error-rate series each service carries.
 *
 * A service with no error-rate channel is ABSENT from the map; a channel whose two windows are both
 * measurable contributes its rise even when negative (the caller compares against a positive floor).
 *
 * @param metrics - The case's metric map.
 * @param injectTimeMs - The injection boundary; no positive split means no readings.
 * @returns Per-service error-rate rise in percentage points.
 */
export function computeErrorRateRises(
  metrics: MetricMap,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const rises = new Map<ServiceId, number>();
  if (!(injectTimeMs > 0)) return rises;
  for (const [service, seriesList] of metrics) {
    let maxRise: number | undefined;
    for (const series of seriesList) {
      if (!isErrorRateSeriesLabel(series.label)) continue;
      const means = meanBeforeAfter(series, injectTimeMs);
      if (means === undefined) continue;
      const rise = means.post - means.pre;
      if (!Number.isFinite(rise)) continue;
      if (maxRise === undefined || rise > maxRise) maxRise = rise;
    }
    if (maxRise !== undefined) rises.set(service, maxRise);
  }
  return rises;
}

/**
 * Invert adjacent caller/callee pairs whose error evidence points at the callee.
 *
 * One forward sweep over adjacent positions, no backtracking — the same shape as the latency containment
 * order. A pair moves when the upper candidate calls the lower one on an edge that is in `failingEdges`, the
 * edge carries no novel request shape, and both ends rose by at least the floor. The upper candidate is
 * therefore the caller; the swap puts the callee above it.
 *
 * @param input - The ranking, the failing interfaces, and the per-service error-rate rises.
 * @returns The same candidates in the same order, with qualified adjacent pairs inverted.
 */
export function applyErrorContainment<T extends { readonly service: ServiceId }>(
  input: ErrorContainmentInput<T>,
): T[] {
  const order = [...input.ranking];
  const floor = input.riseFloor ?? ERROR_CONTAINMENT_RISE;
  for (let i = 0; i + 1 < order.length; i++) {
    const upper = order[i]!;
    const lower = order[i + 1]!;
    const edge = input.failingEdges.get(failureEdgeKey(upper.service, lower.service));
    if (edge === undefined || edge.rise <= 0 || edge.novel !== 0) continue;
    const upperRise = input.errorRises.get(upper.service);
    const lowerRise = input.errorRises.get(lower.service);
    if (upperRise === undefined || lowerRise === undefined) continue;
    if (upperRise < floor || lowerRise < floor) continue;
    order[i] = lower;
    order[i + 1] = upper;
  }
  return order;
}
