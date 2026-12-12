/**
 * Regression tests for ConfidenceEstimator depthPenaltyCoeff validation.
 *
 * The constructor validated `alpha` but not `depthPenaltyCoeff`. The depth penalty is
 * `1 / (1 + c * ln(depth + 1))`, which is a penalty (<= 1) only for c >= 0. A negative coefficient
 * turns it into an amplifier: c = -0.5 at depth 2 gives depthPenalty ~= 2.22, inflating confidence
 * to the clamp ceiling and destroying the monotonicity the BBGKY decay bound represents. The
 * coefficient must be validated as non-negative at construction.
 *
 * These tests call the real estimator with real inputs (no mocks).
 *
 * @module tree/__tests__/unit/confidence-depth-penalty
 */
import { ConfidenceEstimator } from '@agentix-e/micro-kinetic-tree';
import { describe, expect, it } from 'vitest';

describe('ConfidenceEstimator — depthPenaltyCoeff validation', () => {
  it('rejects a negative depth penalty coefficient', () => {
    expect(() => new ConfidenceEstimator({ depthPenaltyCoeff: -0.5 })).toThrow(/depthPenaltyCoeff/);
  });

  it('accepts zero (no penalty) and positive coefficients', () => {
    expect(() => new ConfidenceEstimator({ depthPenaltyCoeff: 0 })).not.toThrow();
    expect(() => new ConfidenceEstimator({ depthPenaltyCoeff: 2 })).not.toThrow();
  });

  it('keeps depth penalty <= 1 for valid coefficients at depth 2', () => {
    const estimator = new ConfidenceEstimator({ alpha: 0.8, depthPenaltyCoeff: 1 });
    const confidence = estimator.computeConfidence(0.9, 0.2, 2);
    // base = 0.9 * (1 - 0.2) = 0.72; penalty = 1 / (1 + ln(3)) ~= 0.4765.
    expect(confidence).toBeCloseTo(0.72 / (1 + Math.log(3)), 10);
    expect(confidence).toBeLessThanOrEqual(0.9);
  });
});
