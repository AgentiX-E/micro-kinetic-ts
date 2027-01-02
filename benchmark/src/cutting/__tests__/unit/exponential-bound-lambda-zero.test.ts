/**
 * A previous revision: `computeExponentialErrorBound` divided by lambda^2 with no guard on
 * lambda === 0, so x=lambda*delta=0 entered the Taylor branch, taylor=0, and returned
 * 0/0 = NaN. The analytic limit of r*(exp(lambda*delta)-lambda*delta-1)/lambda^2 as
 * lambda -> 0 is r*delta^2/2 — exactly the linear bound. NaN poisoned the convergence
 * error sequence with no error. Mock-free: direct pure-function calls.
 */

import { describe, expect, it } from 'vitest';
import {
  computeExponentialErrorBound,
  computeLinearErrorBound,
} from '../../convergence/local-estimator.js';

describe('computeExponentialErrorBound - lambda=0 limit', () => {
  it('equals the linear bound at lambda=0 (analytic limit)', () => {
    expect(computeExponentialErrorBound(2, 3, 0)).toBeCloseTo(computeLinearErrorBound(2, 3));
    expect(computeExponentialErrorBound(2, 3, 0)).toBeCloseTo(9);
  });

  it('is continuous: lambda=0 matches a vanishing lambda', () => {
    const atZero = computeExponentialErrorBound(2, 3, 0);
    const nearZero = computeExponentialErrorBound(2, 3, 1e-6);
    expect(atZero).toBeCloseTo(nearZero, 4);
  });

  it('honors the scale parameter at lambda=0', () => {
    expect(computeExponentialErrorBound(2, 3, 0, 0.5)).toBeCloseTo(
      computeLinearErrorBound(2, 3, 0.5),
    );
  });

  it('preserves existing positive-lambda behavior (no regression)', () => {
    expect(computeExponentialErrorBound(2, 1, 0.5)).toBeGreaterThan(0);
    expect(computeExponentialErrorBound(2, 0.001, 0.5)).toBeGreaterThan(0);
    expect(Number.isFinite(computeExponentialErrorBound(1, 10, 0.5))).toBe(true);
  });
});
