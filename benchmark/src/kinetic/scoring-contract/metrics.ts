/**
 * Reduction of contract observations to the dimensions the threshold table judges.
 *
 * The mapping is deliberately explicit: each dimension is a count or a rate over the observed rows, so a
 * reader of the evidence can recompute every number in the threshold table from the document beside it.
 *
 * @module scoring-contract/metrics
 */

import type { ScoringObservations } from './evaluate.js';
import type { ScoringContract } from './schema.js';

/** The measured dimensions the shipped threshold table reads. */
export interface ObservationMetrics {
  readonly probeAcceptanceRate: number;
  readonly orderMatchRate: number;
  readonly scoresWithinRate: number;
  readonly scoreMaxAbsError: number;
  readonly invariantPassRate: number;
  readonly boundaryAcceptanceRate: number;
  readonly nonFiniteRows: number;
  readonly hostViolations: number;
  readonly hostScannedFiles: number;
  readonly byteIdentity: number;
}

/**
 * Compute every dimension of the threshold table from one observation pass.
 *
 * @param observations - The first pass's deterministic observations.
 * @param contract - The contract whose expected invariants bound the pass rate.
 * @param byteIdentity - 1 when the two passes were byte-identical, 0 otherwise.
 * @returns The measured value of every threshold dimension.
 */
export function measureObservations(
  observations: ScoringObservations,
  contract: ScoringContract,
  byteIdentity: number,
): ObservationMetrics {
  const totalProbes = observations.probes.length;
  const acceptedProbes = observations.probes.filter((probe) => probe.accepted).length;
  const orderedProbes = observations.probes.filter((probe) => probe.checks.order).length;
  const scoredProbes = observations.probes.filter((probe) => probe.checks.scores).length;
  let maxAbsError = 0;
  for (const probe of observations.probes) {
    if (probe.scoreMaxAbsError !== null)
      maxAbsError = Math.max(maxAbsError, probe.scoreMaxAbsError);
  }
  let requestedInvariants = 0;
  let passedInvariants = 0;
  contract.probes.forEach((probe, index) => {
    const observed = observations.probes[index]!;
    for (const invariant of probe.expected.invariants) {
      requestedInvariants += 1;
      if (observed.checks[invariant]) passedInvariants += 1;
    }
  });
  const acceptedBoundary = observations.boundary.filter((row) => row.accepted).length;
  const boundaryNonFinite = observations.boundary.reduce(
    (sum, row) => sum + row.observed.nonFiniteRows,
    0,
  );
  const probeNonFinite = observations.probes.reduce((sum, probe) => sum + probe.nonFiniteRows, 0);
  return {
    probeAcceptanceRate: acceptedProbes / totalProbes,
    orderMatchRate: orderedProbes / totalProbes,
    scoresWithinRate: scoredProbes / totalProbes,
    scoreMaxAbsError: maxAbsError,
    invariantPassRate: passedInvariants / requestedInvariants,
    boundaryAcceptanceRate: acceptedBoundary / observations.boundary.length,
    nonFiniteRows: probeNonFinite + boundaryNonFinite,
    hostViolations: observations.hostBoundary.violations.length,
    hostScannedFiles: observations.hostBoundary.scannedFiles,
    byteIdentity,
  };
}
