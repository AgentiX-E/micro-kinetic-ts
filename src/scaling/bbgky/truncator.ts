/**
 * Hierarchy Truncator — truncation order and error estimate for the correlation hierarchy.
 *
 * Determines where to truncate the hierarchy from consecutive energy ratios:
 * the first order k with `E_k / E_{k-1} < eta` is the truncation point (orders 1..k-1 kept).
 * The returned error is a geometric-series tail estimate scaled by system size and factorial;
 * it is a heuristic estimate, not a proved bound.
 *
 * @module scaling/bbgky/truncator
 */

import type { BBGKYHierarchy } from '../../core/index.js';
import { invariant, invariantRange } from '../../core/index.js';

/**
 * Hierarchy Truncator.
 *
 * Implements IHierarchyTruncator to find the optimal truncation
 * order and estimate the resulting error.
 */
export class HierarchyTruncator {
  /**
   * Find the optimal truncation order from energy ratios.
   *
   * **Strategy:**
   * 1. Iterate through energy ratios E_k/E_{k-1} for k = 2, 3, ...
   * 2. The first ratio that falls below η indicates the truncation point
   * 3. Truncate to order (k-1), i.e., keep orders 1, 2, ..., k-1
   *
   * **Why the ratio test:** when an order's energy has dropped below eta times the previous
   * one, the higher orders are treated as negligible for the downstream summary; no
   * decay bound is assumed.
   *
   * @param energies - Array of correlation energies E_1, E_2, ..., E_k
   * @param eta - Truncation threshold (default 0.01)
   * @returns Optimal truncation order (first insignificant k)
   */
  public findTruncationOrder(energies: readonly number[], eta: number = 0.01): number {
    invariant(energies.length >= 1, 'Must have at least E_1');
    invariantRange(eta, 0, 1, 'eta');

    if (energies.length === 1) {
      return 1; // Only single-service, truncate at 1
    }

    for (let k = 1; k < energies.length; k++) {
      const prev = energies[k - 1]!;
      const curr = energies[k]!;

      // Avoid division by zero
      if (prev <= 0) return k;

      const ratio = curr / prev;
      if (ratio < eta) {
        return k; // k is the first insignificant order (1-based)
      }
    }

    // All ratios ≥ η: no truncation
    return energies.length;
  }

  /**
   * Estimate the truncation error from dropping orders ≥ k at truncationOrder.
   *
   * **Error Estimation:**
   *   TruncationError = E_k / E_{k-1} + (E_k / E_{k-1})²/2 + ...
   *
   * This uses a geometric series bound for the tail of the
   * energy contributions from dropped orders.
   *
   * **Estimate:**
   *   `error = r / (1 − r)`, scaled by `min(1, 100 / (systemSize · (k−1)!))`.
   *
   * @param hierarchy - The BBGKY hierarchy
   * @param truncationOrder - The chosen truncation point k
   * @returns Estimated truncation error
   */
  public estimateTruncationError(hierarchy: BBGKYHierarchy, truncationOrder: number): number {
    invariant(truncationOrder > 0, `truncationOrder must be positive, got ${truncationOrder}`);

    if (truncationOrder >= hierarchy.states.length) {
      return 0; // No orders dropped
    }

    // Get the energy ratio at the truncation point
    const ratioIdx = truncationOrder - 1; // 0-based for the dropped order
    const ratio = hierarchy.energyRatios[ratioIdx] ?? 0;

    // Geometric series tail bound: error ≤ r / (1 - r)
    if (ratio >= 1) return ratio;
    if (ratio <= 0) return 0;

    const error = ratio / (1 - ratio + 1e-12);

    // Scale the geometric tail by the system-size factor
    const systemFactor = 1 / hierarchy.systemSize;
    const factorialFactor = 1 / factorial(truncationOrder - 1);

    return error * Math.min(1, systemFactor * factorialFactor * 100);
  }
}

/**
 * Compute factorial of n.
 *
 * @param n - Non-negative integer
 * @returns n!
 */
function factorial(n: number): number {
  if (n <= 1) return 1;
  let result = 1;
  for (let i = 2; i <= n; i++) {
    result *= i;
  }
  return result;
}
