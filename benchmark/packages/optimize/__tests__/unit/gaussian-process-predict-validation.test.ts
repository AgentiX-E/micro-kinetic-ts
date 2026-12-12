/**
 * Regression tests for GaussianProcess.predict input validation.
 *
 * addObservation/addObservations validate that inputs are finite and dimension-correct, but
 * predict() skipped that guard. A non-finite or wrong-dimension x* reached computeKernel(), where
 * `x2[i]` was undefined beyond the vector length; the resulting NaN propagated into mean,
 * variance and std, and acquireUCB() then ranked candidates by NaN. The posterior must instead
 * reject malformed prediction inputs at the boundary, matching addObservation's contract.
 *
 * These tests call the real GP with real data (no mocks).
 *
 * @module optimize/__tests__/unit/gaussian-process-predict-validation
 */
import { describe, expect, it } from 'vitest';
import { GaussianProcess } from '../../src/gaussian-process.js';

function fitted1D(): GaussianProcess {
  const gp = new GaussianProcess(1);
  gp.addObservation(new Float64Array([0.5]), 0.8);
  return gp;
}

describe('GaussianProcess.predict — malformed input', () => {
  it('throws when the prediction input contains NaN', () => {
    const gp = fitted1D();
    expect(() => gp.predict(Float64Array.of(NaN))).toThrow(/finite/);
  });

  it('throws when the prediction input contains Infinity', () => {
    const gp = fitted1D();
    expect(() => gp.predict(Float64Array.of(Infinity))).toThrow(/finite/);
  });

  it('throws when the prediction input has the wrong dimension', () => {
    const gp = fitted1D();
    expect(() => gp.predict(new Float64Array([0.5, 0.5]))).toThrow(/dimension/);
  });

  it('still returns a finite posterior for a valid prediction', () => {
    const gp = fitted1D();
    const pred = gp.predict(Float64Array.of(0.7));
    expect(Number.isFinite(pred.mean)).toBe(true);
    expect(Number.isFinite(pred.variance)).toBe(true);
    expect(Number.isFinite(pred.std)).toBe(true);
  });
});
