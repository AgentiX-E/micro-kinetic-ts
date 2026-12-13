/**
 * Alert derivation — the denoising stage's input, computed from the metrics instead of
 * being an empty list that made every denoise run "succeed" on nothing.
 *
 * The expectations below are derived from the MAD definition itself (band = median ±
 * scaled MAD × multiplier, multiplier 5 in the sparse path for fewer than 10 samples and
 * 3 with the 1.4826 scaling for 10 or more), not from recorded output: the fixture values
 * are chosen so the arithmetic is checkable by hand.
 */

import type { MetricMap, TimeSeries } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';

import {
  DERIVED_ALERT_ID_PREFIX,
  deriveAlertsFromAnomalies,
} from '../../../src/pipeline/alert-derivation.js';

/** Build a series whose timestamps are 1000 ms apart, so index and time stay aligned. */
function series(label: string, values: number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, index) => index * 1000),
    values: Float64Array.from(values),
    unit: 'ratio',
  };
}

/** Wrap series into a single-service metric map. */
function mapOf(entries: Record<string, TimeSeries[]>): MetricMap {
  return new Map(Object.entries(entries));
}

describe('deriveAlertsFromAnomalies', () => {
  it('reports the earliest sample that leaves the band, with measured value and bound', () => {
    // 5 samples → sparse path: band = median 3 ± (MAD 1 × 1.4826 × 5 = 7.413) → (−4.413, 10.413).
    // Only the last sample (50) crosses it; ratio 47 / 7.413 = 6.3 ≥ 3 → critical.
    const alerts = deriveAlertsFromAnomalies(mapOf({ 'svc-a': [series('cpu', [1, 2, 3, 4, 50])] }));

    expect(alerts).toHaveLength(1);
    const alert = alerts[0]!;
    expect(alert.serviceId).toBe('svc-a');
    expect(alert.metric).toBe('cpu');
    expect(alert.value).toBe(50);
    expect(alert.timestamp).toBe(4000);
    expect(alert.severity).toBe('critical');
    expect(alert.threshold).toBeCloseTo(3 + 1.4826 * 5, 6);
    expect(alert.id.startsWith(`${DERIVED_ALERT_ID_PREFIX}:svc-a:cpu`)).toBe(true);
  });

  it('reports a crossing just past the band as a warning, not a critical', () => {
    // Same band as above (10.413); 11 crosses it with ratio 8 / 7.413 = 1.08 < 3 → warning.
    const alerts = deriveAlertsFromAnomalies(mapOf({ 'svc-a': [series('cpu', [1, 2, 3, 4, 11])] }));

    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.severity).toBe('warning');
  });

  it('reports nothing for a constant series, whose band has zero width', () => {
    expect(deriveAlertsFromAnomalies(mapOf({ 'svc-a': [series('cpu', [5, 5, 5, 5, 5])] }))).toEqual(
      [],
    );
  });

  it('reports nothing when every sample stays inside the band', () => {
    // 12 samples → non-sparse path. Median 10, MAD 1, band = 10 ± 4.448; max deviation is 1.
    const values = [10, 11, 9, 10, 11, 9, 10, 10, 9, 11, 10, 11];
    expect(deriveAlertsFromAnomalies(mapOf({ 'svc-a': [series('cpu', values)] }))).toEqual([]);
  });

  it('emits one alert per abnormal series, in map order, and skips quiet ones', () => {
    const metrics = mapOf({
      'svc-a': [series('cpu', [1, 2, 3, 4, 50]), series('mem', [1, 2, 3, 4, 5])],
      'svc-b': [series('cpu', [1, 2, 3, 4, 60])],
    });

    const alerts = deriveAlertsFromAnomalies(metrics);

    expect(alerts.map((alert) => `${alert.serviceId}/${alert.metric}`)).toEqual([
      'svc-a/cpu',
      'svc-b/cpu',
    ]);
  });

  it('returns an empty set for an empty metric map instead of inventing an alert', () => {
    expect(deriveAlertsFromAnomalies(new Map())).toEqual([]);
  });
});
