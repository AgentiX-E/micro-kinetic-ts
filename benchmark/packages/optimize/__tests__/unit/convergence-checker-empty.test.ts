/**
 * Regression tests for ConvergenceChecker.checkConvergence with empty predictions.
 *
 * An empty predictions array produced `avgMean = 0 / 0 = NaN`, which was appended to meanHistory.
 * From then on `Math.abs(avgMean - prevMean)` was NaN for every subsequent call, so meanStable was
 * permanently false and convergence detection silently stopped working for the rest of the run.
 * An empty test-point set carries no information and must be rejected before any state mutation.
 *
 * These tests call the real checker with real GPPrediction values (no mocks).
 *
 * @module optimize/__tests__/unit/convergence-checker-empty
 */
import { describe, expect, it } from 'vitest';
import { ConvergenceChecker } from '../../src/convergence-checker.js';
import type { GPPrediction } from '../../src/gaussian-process.js';

function pred(mean: number, variance: number): GPPrediction {
  return { mean, variance, std: Math.sqrt(variance) };
}

describe('ConvergenceChecker.checkConvergence — empty predictions', () => {
  it('throws on an empty prediction set instead of poisoning mean history', () => {
    const checker = new ConvergenceChecker();
    expect(() => checker.checkConvergence([], 0.7, 1)).toThrow(/empty/i);
  });

  it('leaves state untouched when the empty input is rejected', () => {
    const checker = new ConvergenceChecker();
    expect(() => checker.checkConvergence([], 0.7, 1)).toThrow();
    const state = checker.currentState;
    expect(state.meanHistory).toHaveLength(0);
    expect(state.varianceHistory).toHaveLength(0);
    expect(state.consecutiveConverged).toBe(0);
  });

  it('keeps convergence detection working after a rejected empty call', () => {
    const checker = new ConvergenceChecker({ epsilonVariance: 0.005, patience: 1 });
    expect(() => checker.checkConvergence([], 0.7, 1)).toThrow();
    const r1 = checker.checkConvergence([pred(0.5, 0.001)], 0.7, 2);
    const r2 = checker.checkConvergence([pred(0.5, 0.001)], 0.7, 3);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(checker.currentState.meanHistory.every(Number.isFinite)).toBe(true);
  });
});
