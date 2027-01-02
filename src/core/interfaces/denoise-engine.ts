/**
 * Denoise Engine interface — coupling-sparsity alert denoising.
 *
 * The engine builds an N×N mutual-information coupling matrix over the alert streams, assigns
 * each service pair an independence verdict from its decomposition error, coupling entry and
 * statistical test, and classifies alerts into true / coincidental / grouped.
 * The Stosszahlansatz naming is design inspiration; no K/N bound is computed.
 *
 * @module interfaces/denoise-engine
 */

import type {
  AlertGroup,
  AlertRecord,
  CouplingSparsityMatrix,
  DenoiseResult,
  IndependenceResult,
} from '../types/alerts.js';
import type { ServiceCallGraph } from '../types/graph.js';

/**
 * Denoise engine interface — the core of Stosszahlansatz-based denoising.
 */
export interface IDenoiseEngine {
  /**
   * Compute the coupling sparsity matrix from alert history
   * and service topology.
   *
   * S = 1 - ||C||₀ / N²
   * where C_{ij} = mutual information between alerts of service i and j
   */
  computeCouplingSparsity(
    alertHistory: readonly AlertRecord[],
    serviceGraph: ServiceCallGraph,
  ): CouplingSparsityMatrix;

  /**
   * Check whether an alert group's services are pairwise independent.
   *
   * A group is independent when every pair of distinct services it names passes the pairwise
   * test (decomposition error < 0.05, coupling < 0.3, Hoeffding-D not significant).
   */
  checkIndependence(alertGroup: AlertGroup, coupling: CouplingSparsityMatrix): IndependenceResult;

  /**
   * Denoise a set of alerts using coupling sparsity analysis.
   *
   * Classifies alerts into:
   * - True alarms: causally related to a common root cause
   * - Coincidental alarms: independent under Stosszahlansatz,
   *   can be safely suppressed
   * - Grouped alarms: clustered for correlation analysis
   */
  denoise(alerts: readonly AlertRecord[], coupling: CouplingSparsityMatrix): DenoiseResult;
}

/**
 * Independence checker interface — standalone statistical independence test.
 */
export interface IIndependenceChecker {
  /**
   * Test whether two alert time series are independent.
   *
   * @returns Independence result with decomposition error
   */
  testIndependence(
    alertsA: readonly AlertRecord[],
    alertsB: readonly AlertRecord[],
    couplingMatrix: Float64Array,
    serviceIndexA: number,
    serviceIndexB: number,
  ): IndependenceResult;
}
