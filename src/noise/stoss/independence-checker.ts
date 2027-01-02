/**
 * Independence Checker — pairwise statistical independence test for alert series.
 *
 * A pair of services is called independent when all three hold:
 * 1. the empirical decomposition error is below `maxDecompositionError`,
 * 2. the coupling-matrix entry is below `1 − sparsityThreshold`,
 * 3. the Hoeffding-D test does not report a significant dependence.
 *
 * The decomposition error is the binned estimate
 * `sup |P(a_i, a_j) − P(a_i)P(a_j)|`, which is the quantity the Stosszahlansatz describes;
 * the naming is design inspiration, not a proved bound — no `K/N` error estimate is computed.
 *
 * @module noise/stoss/independence-checker
 */

import type { AlertRecord, IndependenceResult } from '../../core/index.js';
import { DEFAULT_STOSS_PARAMS, invariant, invariantNonEmpty } from '../../core/index.js';
import { StatisticsProvider } from '../math/statistics-provider.js';

/**
 * Discretize a numeric series into bin indices.
 *
 * Extracted to module scope so the argument-stack boundary can be tested directly and cheaply.
 * Uses an indexed extrema scan, not `Math.min/Max(...data)`: spreading more than ~125k typed-array
 * entries into Math.min/Max overflows the V8 argument stack. An empty array yields a -Infinity min
 * and +Infinity max (matching Math.min/Math.max), so the range guard keeps the result well-formed.
 */
export function discretizeToBins(data: Float64Array, bins: number): Int32Array {
  let min = data.length > 0 ? data[0]! : Infinity;
  let max = data.length > 0 ? data[0]! : -Infinity;
  for (let i = 1; i < data.length; i++) {
    const value = data[i]!;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = max - min || 1;

  const result = new Int32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const idx = Math.min(bins - 1, Math.floor(((data[i]! - min) / range) * bins));
    result[i] = idx;
  }
  return result;
}

/**
 * Independence Checker — tests Stosszahlansatz independence.
 *
 * Implements IIndependenceChecker.testIndependence() using
 * statistical independence testing and decomposition error
 * computation.
 */
export class IndependenceChecker {
  private readonly stats: StatisticsProvider;

  /**
   * @param stats - Statistics provider
   */
  constructor(stats?: StatisticsProvider) {
    this.stats = stats ?? new StatisticsProvider();
  }

  /**
   * Test whether two alert time series are independent.
   *
   * **Procedure:**
   * 1. Normalize alert values to intensity in [0, 1] (`value / threshold`, clamped)
   * 2. Compute the empirical decomposition error over binned marginals and joint histogram
   * 3. Read the coupling strength from the supplied matrix
   * 4. Run the Hoeffding-D independence test
   * 5. Apply the three thresholds below; all three must hold for independence
   *
   * @param alertsA - Alert records from service A
   * @param alertsB - Alert records from service B
   * @param couplingMatrix - Flattened N×N coupling matrix (row-major)
   * @param serviceIndexA - Row index of service A in the coupling matrix
   * @param serviceIndexB - Column index of service B in the coupling matrix
   * @returns Independence verdict with decomposition error and confidence
   */
  public testIndependence(
    alertsA: readonly AlertRecord[],
    alertsB: readonly AlertRecord[],
    couplingMatrix: Float64Array,
    serviceIndexA: number,
    serviceIndexB: number,
  ): IndependenceResult {
    invariantNonEmpty(alertsA, 'alertsA');
    invariantNonEmpty(alertsB, 'alertsB');
    invariant(serviceIndexA >= 0, 'serviceIndexA must be non-negative');
    invariant(serviceIndexB >= 0, 'serviceIndexB must be non-negative');

    const maxDecompositionError = DEFAULT_STOSS_PARAMS.maxDecompositionError;
    const sparsityThreshold = DEFAULT_STOSS_PARAMS.sparsityThreshold;
    const minConfidence = DEFAULT_STOSS_PARAMS.minConfidenceLevel;

    // Step 1: Extract alert values as time series
    const valuesA = new Float64Array(alertsA.map((a) => this.alertValue(a)));
    const valuesB = new Float64Array(alertsB.map((a) => this.alertValue(a)));

    // Step 2: Align lengths for paired analysis
    const minLen = Math.min(valuesA.length, valuesB.length);
    const alignedA = valuesA.slice(0, minLen);
    const alignedB = valuesB.slice(0, minLen);

    // Step 3: Compute coupling strength from the coupling matrix
    // `serviceIndexA * round(sqrt(len)) + serviceIndexB` is always in-bounds:
    // the matrix is a flattened N×N array (len = N²), both indices are < N
    // (row/column indices), and round(sqrt(N²)) = N exactly, so the `?? 0`
    // fallback was unreachable.
    const couplingStrength = Math.abs(
      couplingMatrix[serviceIndexA * Math.round(Math.sqrt(couplingMatrix.length)) + serviceIndexB]!,
    );

    // Step 4: Compute decomposition error
    // ε = sup|P(A,B) - P(A)P(B)| via empirical discretization
    const decompositionError = this.computeDecompositionError(alignedA, alignedB);

    // Step 5: Perform statistical independence test
    const test = this.stats.independenceTest(alignedA, alignedB);

    // Step 6: Determine independence
    // Alerts are independent if:
    // - Decomposition error < ε_max
    // - Coupling strength is low enough
    // - Statistical test confirms independence
    const isIndependent =
      decompositionError < maxDecompositionError &&
      couplingStrength < 1 - sparsityThreshold &&
      test.significant === false; // fail to reject independence = likely independent

    // Confidence level: complement of decomposition error, capped
    const confidenceLevel = Math.min(
      1,
      Math.max(minConfidence, 1 - decompositionError / maxDecompositionError),
    );

    return {
      isIndependent,
      decompositionError,
      sparsityThreshold,
      confidenceLevel,
    };
  }

  /**
   * Compute the Stosszahlansatz decomposition error.
   *
   * ε = sup_{a,b} |P(a,b) - P(a)P(b)|
   *
   * The values are discretized into bins and the empirical
   * joint and marginal distributions are computed to estimate
   * the supremum of the decomposition error.
   *
   * @param a - Alert intensity values for service A
   * @param b - Alert intensity values for service B
   * @returns Maximum decomposition error
   */
  private computeDecompositionError(a: Float64Array, b: Float64Array): number {
    const n = a.length;
    if (n < 2) return 0;

    const bins = Math.max(4, Math.floor(Math.sqrt(n)));
    const aBins = discretizeToBins(a, bins);
    const bBins = discretizeToBins(b, bins);

    // Compute marginal and joint histograms
    const histA = Array.from({ length: bins }, () => 0);
    const histB = Array.from({ length: bins }, () => 0);
    const histJoint: number[][] = Array.from({ length: bins }, () =>
      Array.from({ length: bins }, () => 0),
    );

    for (let i = 0; i < n; i++) {
      const ba = aBins[i]!;
      const bb = bBins[i]!;
      histA[ba] = histA[ba]! + 1;
      histB[bb] = histB[bb]! + 1;
      histJoint[ba]![bb] = histJoint[ba]![bb]! + 1;
    }

    // Compute probabilities
    const pA = histA.map((c) => c / n);
    const pB = histB.map((c) => c / n);

    // Find sup|P(A,B) - P(A)P(B)|
    let maxError = 0;
    for (let i = 0; i < bins; i++) {
      for (let j = 0; j < bins; j++) {
        const pJoint = histJoint[i]![j]! / n;
        const pProduct = pA[i]! * pB[j]!;
        const error = Math.abs(pJoint - pProduct);
        if (error > maxError) {
          maxError = error;
        }
      }
    }

    return maxError;
  }

  /**
   * Convert alert to normalized intensity value.
   *
   * The intensity is based on the ratio of actual metric value
   * to threshold, clamped to [0, 1].
   *
   * @param alert - An alert record
   * @returns Normalized intensity in [0, 1]
   */
  private alertValue(alert: AlertRecord): number {
    if (alert.threshold <= 0) return 0;
    const ratio = alert.value / alert.threshold;
    return Math.min(1, Math.max(0, ratio));
  }
}
