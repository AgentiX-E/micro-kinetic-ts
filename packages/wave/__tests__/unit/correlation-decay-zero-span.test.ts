import { describe, expect, it } from 'vitest';

import { CorrelationDecay } from '../../src/correlation-decay.js';

// `fitDecay` falls back to `generateDefaultDecay` when the regression is degenerate. The fallback
// derived its time constant from `timePoints[n-1]/3`; when every time point is zero (a zero-span
// window — all events stamped at t=0, or an uninitialised clock) that constant is 0 and
// `Math.exp(-0/0)` is NaN, so all fitted correlations are NaN while the caller sees no error. The
// sibling contract — asserted by the existing "flat correlation" test — is that a degenerate fit
// still yields a positive, finite decay constant and finite fitted values.

describe('CorrelationDecay.fitDecay zero-span window', () => {
  it('returns finite fitted values and a positive decay constant for all-zero time points', () => {
    const timePoints = new Float64Array([0, 0, 0, 0]);
    const values = new Float64Array([1, 0.8, 0.6, 0.4]);
    const result = new CorrelationDecay().fitDecay(timePoints, values);

    for (const v of result.correlationValues) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(result.decayConstant).toBeGreaterThan(0);
    expect(Number.isFinite(result.decayConstant)).toBe(true);
  });

  it('keeps the zero-span fallback finite when correlation is also all zero', () => {
    const timePoints = new Float64Array([0, 0, 0, 0]);
    const values = new Float64Array([0, 0, 0, 0]);
    const result = new CorrelationDecay().fitDecay(timePoints, values);

    for (const v of result.correlationValues) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(result.fitQuality).toBe(0);
    expect(result.decayConstant).toBeGreaterThan(0);
  });

  it('preserves the normal non-zero-span fallback time constant', () => {
    // Regression guard: the fix must not change the existing degenerate fallback on a normal span.
    const timePoints = new Float64Array([0, 1000, 2000, 3000]);
    const values = new Float64Array([0, 0, 0, 0]);
    const result = new CorrelationDecay().fitDecay(timePoints, values);
    // maxT=3000, defaultTau=1000 — unchanged by the zero-span guard.
    expect(result.decayConstant).toBeCloseTo(1000, 9);
    expect(result.correlationValues[3]).toBeCloseTo(Math.exp(-3), 9);
  });
});
