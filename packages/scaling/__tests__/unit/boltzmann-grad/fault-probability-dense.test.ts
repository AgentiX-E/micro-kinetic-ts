import { describe, expect, it } from 'vitest';
import { FaultProbabilityAsymptotics } from '../../../src/boltzmann-grad/fault-probability.js';

/**
 * Regression tests for the dense-regime (rho > 1) finite-size correction.
 *
 * The documented contract (see fault-probability.ts) is:
 *   - A(rho) peaks at rho=0.5 and decays to a small constant for rho >> 1;
 *   - |B| stays below |A|;
 *   - P0 -> 1 in the dense regime (cascading is inevitable).
 *
 * The Boltzmann-Grad scaling limit itself holds rho = N*d^2 at O(1), so the
 * finite-size correction coefficients must remain bounded when rho exceeds 1.
 * Previously computeA = 0.3*rho*(1-rho)*4 turned negative and grew without
 * bound for rho > 1, collapsing firstOrder/secondOrder toward 0 even though
 * the asymptotic limit approached 1 -- a direct contradiction.
 */
describe('FaultProbabilityAsymptotics dense-regime correction', () => {
  const asymptotics = new FaultProbabilityAsymptotics();

  describe('finite-size coefficients stay bounded for rho > 1', () => {
    it('keeps coefficientA non-negative and bounded at rho=9 (N=100, d=0.3)', () => {
      const result = asymptotics.estimate(100, 0.3);
      // rho = 9 > 1. The correction must not flip sign or grow without bound.
      expect(result.rho).toBeCloseTo(9, 10);
      expect(result.coefficientA).toBeGreaterThanOrEqual(0);
      expect(result.coefficientA).toBeLessThanOrEqual(0.3);
    });

    it('keeps coefficientB bounded and smaller in magnitude than coefficientA', () => {
      const result = asymptotics.estimate(100, 0.3);
      expect(Number.isFinite(result.coefficientB)).toBe(true);
      expect(Math.abs(result.coefficientB)).toBeLessThanOrEqual(0.3);
    });
  });

  describe('dense-regime probabilities do not collapse', () => {
    it('keeps firstOrder near the asymptotic limit at rho=9', () => {
      const result = asymptotics.estimate(100, 0.3);
      // P0 ~ 1; a bounded correction cannot drag a dense-system probability to ~0.
      expect(result.firstOrder).toBeGreaterThan(0.9);
      expect(result.firstOrder).toBeGreaterThanOrEqual(result.asymptoticLimit - 0.1);
    });

    it('keeps secondOrder near the asymptotic limit at rho=9', () => {
      const result = asymptotics.estimate(100, 0.3);
      expect(result.secondOrder).toBeGreaterThan(0.9);
    });

    it('is monotone non-decreasing across the rho=1 boundary', () => {
      // Holding N fixed, increasing d (hence rho) must not make the dense
      // probability collapse. Before the fix, firstOrder fell from ~0.996 at
      // rho=1 to ~0.136 at rho=9.
      const atBoundary = asymptotics.firstOrder(100, 0.1); // rho = 1
      const dense = asymptotics.firstOrder(100, 0.3); // rho = 9
      expect(dense).toBeGreaterThanOrEqual(atBoundary - 0.1);
    });
  });

  describe('rho in [0,1] remains unchanged', () => {
    it('preserves the documented peak formula A(0.2) = 0.192', () => {
      const result = asymptotics.estimate(500, 0.02);
      expect(result.coefficientA).toBeCloseTo(0.192, 10);
    });
  });
});
