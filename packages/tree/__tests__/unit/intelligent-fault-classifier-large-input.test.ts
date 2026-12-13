import type { TimeSeries } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';
import { IntelligentFaultClassifier } from '../../src/rca/intelligent-fault-classifier.js';

/**
 * Boundary regression for the metric-signature tier of the intelligent fault
 * classifier. `matchMetricRequirement` used `Math.max(...vals)` and `hasSpike`
 * used `Math.max(...values)`; spreading a >~125k-point array into Math.max
 * overflows the V8 argument stack. A production-grade long metric series (e.g.
 * a week of 1-second CPU samples) reaches that size, and `classify()` is a
 * public scoring-path method, so the RangeError aborts classification.
 */
function longSeries(): TimeSeries {
  const n = 130_000;
  const values = new Float64Array(n);
  const timestamps = Array.from<number>({ length: n });
  for (let i = 0; i < n; i++) {
    values[i] = 0.5 + (i % 100) / 1000;
    timestamps[i] = i * 1000;
  }
  return { label: 'cpu_usage', timestamps, values, unit: 'ratio' };
}

describe('IntelligentFaultClassifier large-input boundary', () => {
  it('classifies a >125k-point metric series without an argument-stack RangeError', async () => {
    const classifier = new IntelligentFaultClassifier();
    const series = [longSeries()];

    // No providers injected: Tier 1 (signature) handles the series and must
    // not crash. Before the fix, matchMetricRequirement's Math.max(...vals)
    // threw RangeError for the 130k-point cpu series.
    const result = await classifier.classify(series, 0.9, 0, 0);

    expect(result).toBeDefined();
    expect(typeof result.category).toBe('string');
    expect(result.category.length).toBeGreaterThan(0);
    expect(Number.isFinite(result.confidence)).toBe(true);
  });
});
