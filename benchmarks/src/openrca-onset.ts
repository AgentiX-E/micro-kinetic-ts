/**
 * Onset timestamp detection for OpenRCA component series.
 *
 * A converted case carries minute-averaged metric series with a pre-query baseline. The
 * onset is the first point inside the query window that departs from the baseline median by
 * more than three robust standard deviations (1.4826 × MAD). When the baseline is constant
 * the MAD is zero, so the scale falls back to 1% of the median magnitude to keep a
 * non-informative denominator from classifying every value as an anomaly.
 *
 * @module benchmarks/openrca-onset
 */

import type { OpenRcaSeries } from './openrca-model.js';

/** Median of a non-empty numeric sample. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * First timestamp in `[startMs, endMs]` where any series crosses the robust threshold,
 * or `null` when no series has a usable backbaseline or excursions.
 */
export function detectOnsetFromSeries(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
): number | null {
  let earliest: number | null = null;
  for (const series of seriesList) {
    const baseline: number[] = [];
    for (let i = 0; i < series.timestamps.length; i += 1) {
      if (series.timestamps[i]! < startMs) baseline.push(series.values[i]!);
    }
    if (baseline.length < 2) continue;
    const center = median(baseline);
    const deviation = median(baseline.map((value) => Math.abs(value - center))) * 1.4826;
    const scale = deviation > 0 ? deviation : Math.max(1e-9, Math.abs(center) * 0.01);
    for (let i = 0; i < series.timestamps.length; i += 1) {
      const timestamp = series.timestamps[i]!;
      if (timestamp < startMs || timestamp > endMs) continue;
      if (Math.abs(series.values[i]! - center) > 3 * scale) {
        if (earliest === null || timestamp < earliest) earliest = timestamp;
        break;
      }
    }
  }
  return earliest;
}

/** Midpoint of the declared query range rounded down to a whole second. */
export function fallbackQueryMidpointMs(startMs: number, endMs: number): number {
  return Math.floor((startMs + endMs) / 2 / 1000) * 1000;
}
