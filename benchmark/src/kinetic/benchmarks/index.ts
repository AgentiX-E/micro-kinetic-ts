/**
 * Benchmarks — barrel export.
 *
 * Provides loaders for RCAEval, AIOps2025, and RCA100 benchmark datasets,
 * a synthetic data generator for testing, and the benchmark runner framework.
 *
 * @module benchmarks
 */

// ── The order convention ──────────────────────────────────

// One convention for every sequence a run's POPULATION or a rendered artifact's STABILITY depends on.
// `localeCompare` answers from ICU and the active locale, so an order built with it is a property of the
// machine — and the case that made this a module is `rcaeval-loader.ts`, which sorted a SUITE's case
// directories with `localeCompare` and its edge list with `<`, in one file, with the reason for `<` written
// beside it. See `case-order.ts`.
export { compareCasePaths, inCaseOrder } from './case-order.js';

// ── Loaders ───────────────────────────────────────────────

export { AIOps2025Loader } from './loaders/aiops2025-loader.js';
export {
  FSE26Loader,
  buildFSE26CallGraph,
  buildFSE26StaticEdges,
  dropFSE26MetricNames,
  expandMetricTimestamps,
  resolveFSE26GroundTruth,
  toFSE26LogEntry,
  toFSE26MetricMap,
  traceEdgesToCallEdges,
} from './loaders/fse26-loader.js';
export type { FSE26MetricSeries, FSE26RawCase } from './loaders/fse26-loader.js';
export { RCA100Loader } from './loaders/rca100-loader.js';
export {
  RCAEVAL_MIN_FULL_WINDOW_SECONDS,
  RCAEvalLoader,
  classifyLogLevel,
  countDirectionalInputs,
  countFailedTraceEdges,
  countTraceActivityByService,
  extractDeepestExceptionClass,
  extractExceptionNames,
  extractSpringBootLevel,
  hasThrownExceptionMatch,
  isLogicExceptionMessage,
  isPropagatedExceptionMessage,
  isStackTraceMessage,
  metricTimeSpan,
  resolveInjectionAnchor,
} from './loaders/rcaeval-loader.js';
export type {
  DirectionalInputs,
  InjectionAnchor,
  InjectionAnchorProvenance,
} from './loaders/rcaeval-loader.js';

export type {
  AIOps2025Case,
  AIOps2025LabelScores,
  AIOps2025Suite,
  BenchmarkAlert,
  BenchmarkCase,
  BenchmarkEvent,
  BenchmarkGroundTruth,
  BenchmarkLogEntry,
  BenchmarkSuite,
  BenchmarkTraceSpan,
  RCA100Case,
  RCA100GroundTruthLayers,
  RCA100Suite,
  RCAEvalCase,
  RCAEvalSuite,
  acceptedTruthServiceIds,
  bestAcceptedRank,
} from './loaders/types.js';

// ── SOTA Leaderboard ──────────────────────────────────────

export {
  SOTA_LEADERBOARD_VERSION,
  VALIDATION_CODES,
  createSotaLeaderboard,
  entriesByCohort,
  isOursMeasured,
  isPublished,
  marginTo,
  requireComparable,
  validateLeaderboard,
} from './leaderboard/sota-leaderboard.js';

export type {
  Cohort,
  CostReading,
  EntryMargin,
  LeaderboardEntry,
  LeaderboardTable,
  OursMeasuredProvenance,
  Paradigm,
  Provenance,
  PublishedProvenance,
  ValidationCode,
  ValidationIssue,
  ValidationReport,
  ValidationSeverity,
} from './leaderboard/sota-leaderboard.js';

export {
  classifyMetricChannel,
  combinePrismScore,
  computePrismRanking,
  deviationZScore,
  prismTop1,
} from './leaderboard/prism.js';

export type { MetricChannel, PrismPooling, PrismServiceScore } from './leaderboard/prism.js';

export { computeFusionCeiling, computeFusionCeilingByCell } from './leaderboard/fusion-ceiling.js';

export type { FusionCasePrediction, FusionCeiling } from './leaderboard/fusion-ceiling.js';

export { DEFAULT_PRISM_POOLING, analyzePrismSweep, axisPoint } from './leaderboard/prism-sweep.js';

export type {
  AxisPoint,
  PrismSweepAnalysis,
  SweepCell,
  SweepReading,
} from './leaderboard/prism-sweep.js';

export {
  caseWeightedMean,
  meanOverFaultTypes,
  rollupSuiteAccuracy,
} from './runners/suite-accuracy.js';

export type { AccuracyCell, AccuracyRollup } from './runners/suite-accuracy.js';

export {
  RESOURCE_FAULT_TYPES,
  analyzeRoutingProbe,
  engineMargin,
  prismMargin,
  regressionCellKey,
} from './leaderboard/routing-probe.js';

export type {
  RoutingDecision,
  RoutingProbeAnalysis,
  RoutingProbeRecord,
  RuleResult,
} from './leaderboard/routing-probe.js';

// ── FSE'26 diagnostic formatter and its builder ───────────

export {
  MAX_FIELD_DECIMALS,
  ONSET_FIELD_HALF_QUANTUM,
  SERVICE_FIELD_DECIMALS,
  formatFSE26Diagnostic,
} from './fse26-diagnose.js';
export type { FSE26DiagnosticInput, FSE26DiagnosticService } from './fse26-diagnose.js';
export { buildFSE26Diagnostic } from './fse26-diagnostic-builder.js';
export type { DiagnosticCaseInput } from './fse26-diagnostic-builder.js';

// ── Synthetic Data Generator ──────────────────────────────

export { SyntheticBenchmarkGenerator } from './synthetic/data-generator.js';

// ── Evaluation Metrics ────────────────────────────────────

export {
  avgAtK,
  avgAtKMultiLabel,
  computeAIOps2025CompositeScore,
  computeAggregateLA,
  computeAggregateMRR,
  computeAggregateTA,
  computeAvgAtK,
  computeAvgAtKMultiLabel,
  computeF1Score,
  computeLA,
  computeMRR,
  computePrecisionAtK,
  computeRCA100CompositeScore,
  computeRecallAtK,
  computeTA,
} from './runners/metrics.js';

// ── Benchmark Runner ──────────────────────────────────────

export { BenchmarkRunner, mergeRunResults } from './runners/benchmark-runner.js';

// The single owner of the case -> engine-options mapping. Exported so the
// FSE'26 runner (which builds its fault graph inline) cannot drift from
// BenchmarkRunner and silently drop a case-level input.
export { toFaultGraphOptions } from './runners/fault-graph-options.js';

export type {
  CasePrediction,
  CompleteBenchmarkReport,
  FailedCase,
  FaultTypeMetric,
  RunResult,
} from './runners/benchmark-runner.js';
