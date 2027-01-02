/**
 * A previous revision — regression tests for rollingStats with windowSize = 1.
 *
 * `windowSize = 1` is fully legal (invariantPositiveInt allows 1 and the data-length
 * guard passes), but simple-statistics' sampleVariance throws on a single-element
 * window. The provider must instead return variance/stddev = 0, matching the
 * repository's existing `count < 2 -> variance 0` convention (RollingStats and
 * StatisticalAnalyzer.extractFeatures). Mock-free: real StatisticsProvider.
 */

import { describe, expect, it } from 'vitest';
import { StatisticsProvider } from '../../../math/statistics-provider.js';

describe('StatisticsProvider.rollingStats - windowSize 1 boundary', () => {
  const stats = new StatisticsProvider();

  it('does not throw and reports zero variance/stddev for windowSize=1', () => {
    const result = stats.rollingStats(new Float64Array([1, 2, 3]), 1);

    expect(result.windowSize).toBe(1);
    expect(Array.from(result.mean)).toEqual([1, 2, 3]);
    expect(Array.from(result.variance)).toEqual([0, 0, 0]);
    expect(Array.from(result.stddev)).toEqual([0, 0, 0]);
  });

  it('keeps every output finite for windowSize=1 on a longer series', () => {
    const result = stats.rollingStats(new Float64Array([5, 5, 5, 5, 5]), 1);

    expect(result.mean.length).toBe(5);
    for (let i = 0; i < result.variance.length; i++) {
      expect(Number.isFinite(result.mean[i]!)).toBe(true);
      expect(result.variance[i]!).toBe(0);
      expect(Number.isFinite(result.stddev[i]!)).toBe(true);
    }
  });

  it('preserves the existing windowSize=3 behavior (no regression)', () => {
    const result = stats.rollingStats(new Float64Array([1, 2, 3, 4]), 3);
    expect(Array.from(result.mean)).toEqual([2, 3]);
    expect(result.variance[0]!).toBeCloseTo(1); // sample variance of [1,2,3]
    expect(result.variance[1]!).toBeCloseTo(1); // sample variance of [2,3,4]
  });
});
