/**
 * Scaling Analyzer interface — correlation hierarchy and fleet scaling estimate.
 *
 * 1. Hierarchy: order-k states f_k with squared norms E_k, truncated at the first k where
 *    E_k / E_{k-1} < η (orders 1..k-1 kept).
 *
 * 2. Fleet scaling: service count N and fault impact radius d give the impact density Nd²,
 *    a regime class (`dilute` < 0.1, `transition` 0.1–0.5, `dense` > 0.5) and a parametric
 *    fault-probability estimate P₀ + A/N + B/N².
 *
 * @module interfaces/scaling-engine
 */

import type {
  BBGKYHierarchy,
  BBGKYOptions,
  BoltzmannGradResult,
  MicroserviceState,
} from '../types/coupling.js';
import type { ServiceCallGraph } from '../types/graph.js';

/**
 * Scaling analyzer interface.
 */
export interface IScalingAnalyzer {
  /**
   * Build the BBGKY hierarchy from microservice states.
   *
   * f₁: single-service fault distribution
   * f₂: pairwise fault correlation
   * ...
   * f_k: k-service joint fault correlation
   *
   * `serviceGraph` is the coupling structure the hierarchy is built over: the
   * system size N is `serviceGraph.nodes.size`, and pairwise correlation is
   * weighted by the edges between services. It is required, not optional —
   * every implementation reads `serviceGraph.nodes.size` before doing any
   * work, so a caller that omits it fails rather than silently degrades.
   */
  computeBBGKYHierarchy(
    states: readonly MicroserviceState[],
    serviceGraph: ServiceCallGraph,
    options?: BBGKYOptions,
  ): BBGKYHierarchy;

  /**
   * Determine the optimal truncation order.
   *
   * Computes energy ratios E_k/E_{k-1} for k = 2, 3, ...
   * and truncates when the ratio drops below η.
   *
   * @returns The optimal truncation order k* (first insignificant order)
   */
  truncateHierarchy(hierarchy: BBGKYHierarchy, eta?: number): number;

  /**
   * Estimate fault probability under Boltzmann-Grad scaling.
   *
   * P_fault(N) = P₀ + A/N + B/N² + O(1/N³)
   *
   * @param N - Number of services
   * @param impactRadius - Fault impact radius d
   * @returns Boltzmann-Grad analysis result
   */
  estimateFaultProbability(N: number, impactRadius: number): BoltzmannGradResult;
}

/**
 * Hierarchy truncator interface — standalone truncation strategy.
 */
export interface IHierarchyTruncator {
  /**
   * Find the optimal truncation order.
   *
   * Strategy:
   * 1. Compute correlation energy E_k for each order k
   * 2. Compute energy ratio E_k/E_{k-1}
   * 3. First k where ratio < η → truncate to k-1
   */
  findTruncationOrder(energies: readonly number[], eta: number): number;

  /**
   * Estimate the truncation error from dropping order k and above.
   */
  estimateTruncationError(hierarchy: BBGKYHierarchy, truncationOrder: number): number;
}
