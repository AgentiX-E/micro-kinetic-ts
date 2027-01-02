/**
 * Deterministic scoring evaluation contract — public barrel.
 *
 * @module scoring-contract
 */

export {
  boundaryRowMatches,
  captureBoundaryOutcome,
  runBoundaryMatrix,
  type BoundaryExpectation,
  type BoundaryObservation,
  type BoundaryObserved,
} from './boundary.js';
export { runScoringContractCli, type CliOutput } from './cli.js';
export { canonicalJson, sha256Hex } from './digest.js';
export {
  EVIDENCE_SCORE_DECIMALS,
  SCORING_EVIDENCE_SCHEMA_VERSION,
  SCORING_OBSERVATIONS_SCHEMA_VERSION,
  buildEvidence,
  collectObservations,
  type DeterminismEvidence,
  type EvidenceRankedRow,
  type ProbeChecks,
  type ProbeObservation,
  type RankedMeasurement,
  type ScoringEvidence,
  type ScoringObservations,
} from './evaluate.js';
export {
  HOST_BOUNDARY_SCHEMA_VERSION,
  scanHostBoundary,
  scanSource,
  type HostBoundaryReport,
  type HostBoundaryViolation,
} from './host-boundary.js';
export { measureObservations, type ObservationMetrics } from './metrics.js';
export {
  SCORING_CONTRACT_SCHEMA_VERSION,
  SCORING_INVARIANTS,
  SCORING_SCENARIOS,
  ScoringContractError,
  parseScoringContract,
  type ScoringContract,
  type ScoringInvariant,
  type ScoringProbe,
  type ScoringProbeExpected,
  type ScoringScenario,
} from './schema.js';
export {
  buildThresholds,
  compareThreshold,
  shippedThresholdRules,
  type ThresholdComparator,
  type ThresholdResult,
  type ThresholdRule,
} from './thresholds.js';
export { verifyScoringContract, type ScoringContractVerdict } from './verify.js';
