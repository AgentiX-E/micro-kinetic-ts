/**
 * The scoring contract's explicit threshold table.
 *
 * Every dimension is a named measurement with a comparator and a bound, and every result carries its own
 * `accepted` boolean. A gate that only printed numbers would leave the pass/fail rule in whoever reads the
 * log; this table is the rule. It lives in code — not in the contract JSON — so a probe document cannot
 * relax the gate that judges it.
 *
 * @module scoring-contract/thresholds
 */

import type { ObservationMetrics } from './metrics.js';

/** A bound's direction. */
export type ThresholdComparator = '>=' | '<=' | '==';

/** One evaluated row of the threshold table. */
export interface ThresholdResult {
  readonly dimension: string;
  readonly comparator: ThresholdComparator;
  readonly threshold: number;
  readonly actual: number;
  readonly accepted: boolean;
}

/** Apply one comparator. */
export function compareThreshold(
  actual: number,
  comparator: ThresholdComparator,
  threshold: number,
): boolean {
  if (comparator === '>=') return actual >= threshold;
  if (comparator === '<=') return actual <= threshold;
  return actual === threshold;
}

/** One row of the shipped table, before the actual value is known. */
export interface ThresholdRule {
  readonly dimension: string;
  readonly comparator: ThresholdComparator;
  readonly threshold: number;
}

/**
 * The shipped threshold table, as a function of the contract's score tolerance.
 *
 * @param tolerance - The contract's `tolerance.scoreAbs`, which is the bound a score error must satisfy.
 * @returns Every dimension the gate checks, in a fixed order.
 */
export function shippedThresholdRules(tolerance: number): readonly ThresholdRule[] {
  return [
    { dimension: 'probe.acceptanceRate', comparator: '>=', threshold: 1 },
    { dimension: 'probe.orderMatchRate', comparator: '>=', threshold: 1 },
    { dimension: 'probe.scoresWithinRate', comparator: '>=', threshold: 1 },
    { dimension: 'probe.scoreMaxAbsError', comparator: '<=', threshold: tolerance },
    { dimension: 'probe.invariantPassRate', comparator: '>=', threshold: 1 },
    { dimension: 'boundary.acceptanceRate', comparator: '>=', threshold: 1 },
    { dimension: 'guard.nonFiniteRows', comparator: '<=', threshold: 0 },
    { dimension: 'hostBoundary.violations', comparator: '<=', threshold: 0 },
    { dimension: 'hostBoundary.scannedFiles', comparator: '>=', threshold: 1 },
    { dimension: 'determinism.byteIdentity', comparator: '==', threshold: 1 },
  ];
}

/**
 * Evaluate the shipped table against measured values.
 *
 * @param metrics - The measured dimensions plus the determinism verdict.
 * @param tolerance - The contract's `tolerance.scoreAbs`.
 * @returns One row per dimension with its `accepted` boolean.
 */
export function buildThresholds(
  metrics: ObservationMetrics,
  tolerance: number,
): readonly ThresholdResult[] {
  const actual: Readonly<Record<string, number>> = {
    'probe.acceptanceRate': metrics.probeAcceptanceRate,
    'probe.orderMatchRate': metrics.orderMatchRate,
    'probe.scoresWithinRate': metrics.scoresWithinRate,
    'probe.scoreMaxAbsError': metrics.scoreMaxAbsError,
    'probe.invariantPassRate': metrics.invariantPassRate,
    'boundary.acceptanceRate': metrics.boundaryAcceptanceRate,
    'guard.nonFiniteRows': metrics.nonFiniteRows,
    'hostBoundary.violations': metrics.hostViolations,
    'hostBoundary.scannedFiles': metrics.hostScannedFiles,
    'determinism.byteIdentity': metrics.byteIdentity,
  };
  return shippedThresholdRules(tolerance).map((rule) => {
    const measured = actual[rule.dimension] ?? 0;
    return {
      ...rule,
      actual: measured,
      accepted: compareThreshold(measured, rule.comparator, rule.threshold),
    };
  });
}
