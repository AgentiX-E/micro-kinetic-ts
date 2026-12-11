/**
 * Boundary integrity for DegradationCurveAnalyzer, exercised WITHOUT mocks.
 *
 * A linear fit whose time axis and value axis disagree in length used to return a result full of
 * NaN (parameters, predicted, rmse), which selectBestModel could then score as a valid fit. Such a
 * mismatch cannot come from a single well-formed TimeSeries, but fitLinear is a public method that
 * accepts two independent arrays, so the guard belongs at its boundary.
 *
 * @module __tests__/unit/degradation-curve-boundary.test
 */

import { describe, expect, it } from 'vitest';

import { DegradationCurveAnalyzer } from '@agentix-e/micro-kinetic-cutting';

describe('DegradationCurveAnalyzer — boundary integrity', () => {
  const analyzer = new DegradationCurveAnalyzer();

  it('returns null when the time and value axes disagree in length', () => {
    // t has 2 points, y has 0: polyfit yields NaN coefficients, predicted is [NaN, NaN],
    // and rmse is 0/0 = NaN — a result that looks like a fit but cannot be thresholded.
    expect(analyzer.fitLinear([0, 1], [])).toBeNull();
  });

  it('returns null when the value axis is longer than the time axis', () => {
    expect(analyzer.fitLinear([0, 1], [10, 8, 6])).toBeNull();
  });

  it('still fits a well-formed series', () => {
    const fit = analyzer.fitLinear([0, 1, 2, 3, 4], [10, 12, 14, 16, 18]);
    expect(fit).not.toBeNull();
    expect(fit!.rSquared).toBeGreaterThan(0.9);
  });
});
