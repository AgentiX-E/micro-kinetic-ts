/**
 * @agentix-e/micro-kinetic-tree
 *
 * Collision Tree fault propagation pruning RCA engine.
 *
 * ## Overview
 *
 * This package applies Deng Yu's (2026 Fields Medal) kinetic theory
 * to AIOps microservice root cause analysis through the collision
 * tree model:
 *
 * ```
 * Service Call Graph → Fault Propagation Graph → Pruned Tree → Root Causes
 *                        (cycle detection)        (w(C) < ε)
 * ```
 *
 * ## Core Components
 *
 * | Module | Component | Deng Yu Mapping |
 * |--------|-----------|----------------|
 * | `graph/cycle-detector` | JohnsonCycleDetector | Closed-loop collision trajectory enumeration |
 * | `pruning/contribution` | CollisionContributionAnalyzer | Collision cross-section product w(C) |
 * | `pruning/pruner` | TreePruner | Cycle removal in rarefied gas limit |
 * | `rca/tree-rca` | TreeRCAEngine | Bottom-up kinetic energy accumulation |
 * | `rca/confidence` | ConfidenceEstimator | BBGKY truncation error bounds |
 * | `math/numpy-provider` | NumpyTsMatrixOps | Collision operator spectral analysis |
 * | `math/ubique-provider` | UbiqueLinearAlgebra | Boltzmann equation solver |
 *
 * ## Key Results
 *
 * - **Complexity**: NP-hard graph RCA → O(V+E) tree RCA
 * - **Guarantee**: Σw(C) ≤ K×ε when systemLoad < λ_critical
 * - **Accuracy**: Error bound ε_k = 1 - α^k for depth k
 *
 * @module @agentix-e/micro-kinetic-tree
 */

// Graph algorithms
export {
  JohnsonCycleDetector,
  buildAdjacencyList,
  cycleKey,
  tarjanSCC,
} from './graph/cycle-detector.js';
export type { JohnsonCycleOptions } from './graph/cycle-detector.js';

// Causal (topology fault graph)
// `rankNormalizeScores` is public because it defines the contract of
// `HttpSourceJointContext.anomalyScores`: the joint gate compares callee against
// emitter, and that comparison is provably invariant under any strictly monotone
// rescale (rank or min-max). Consumers need to be able to verify that property
// rather than infer it — see the invariance suite in `ranking-signals.test.ts`.
export { rankNormalizeScores } from './causal/topology-fault-graph.js';
// The threshold is public for the same reason `rankNormalizeScores` is, one step earlier in the
// chain: it decides WHETHER a case's anomaly scores were rescaled at all, so a consumer holding a
// per-service vector and a node count can say which quantity it is looking at. Without it, a
// below-threshold vector reads as a rescaled one and the reader inherits the engine's ORDER while
// silently inventing its gaps — the defect `micro-kinetic-ts-docs/fse26-cv-screen.md` §"The cause, and the fix" records.
export { ANOMALY_NORMALIZE_NODE_THRESHOLD } from './causal/topology-fault-graph.js';
// The SHIPPED value of the axis that decides WHICH rescale a large topology gets. Exported so a consumer
// does not have to state it: until it existed, the golden and FSE'26 parsers each carried their own `true`
// while the engine's default was `false`, so three owners of one shipped value could drift — and a caller
// who passed no topology argument ran a configuration the published numbers were not measured under.
export { DEFAULT_RANK_NORMALIZATION } from './causal/topology-fault-graph.js';
// The three topology knobs that were bare literals in this package's defaults table AND in both parsers'
// option objects — eighteen declaration sites, zero names — plus the two whose workflow descriptions can
// only state their shipped value in WORDS. `micro-kinetic-ts-docs/ranking-default-owners.md` is the census that found them,
// and `packages/kinetic/__tests__/unit/ranking-default-owners.test.ts` is what keeps the list from growing
// back one instance at a time.
export {
  BASELINE_ANCHORS,
  DEFAULT_ANOMALY_BREADTH_GATE,
  DEFAULT_ANOMALY_BREADTH_WEIGHT,
  DEFAULT_ANOMALY_BURST_WEIGHT,
  DEFAULT_ANOMALY_CV_WEIGHT,
  DEFAULT_ANOMALY_TREND_WEIGHT,
  DEFAULT_BASELINE_ANCHOR,
  DEFAULT_CAP_TREND_BONUS_AT_DEVIATION,
  DEFAULT_COLLAPSE_DISCOUNT,
  DEFAULT_DROP_DEVIATION_MODE,
  DEFAULT_MAX_PRE_WINDOW_DRIFT,
  DEFAULT_METRIC_FLEET_BASELINE,
  DEFAULT_METRIC_RISE_CEILING,
  DEFAULT_POOL_ADMISSION,
  // The demand guard: an ENROLMENT, not an opt-in, and the only member of its family list is `workload`.
  // Exported with the classifier because a caller that wants to ask "is this metric fault evidence" must
  // ask the same function the guard asks, not a substring test of its own.
  DEFAULT_SIDE_CHANNEL_OBSERVED,
  DEFAULT_SUPPRESS_DEMAND_METRICS,
  DEFAULT_SUPPRESS_IDLE_TRANSIENTS,
  DEFAULT_SUPPRESS_NEAR_ZERO_BASELINE_RISE,
  DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY,
  DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG,
  DEFAULT_TOPO_DISCOUNT_SCOPE,
  DEFAULT_TRANSIENT_GUARD_TEST,
  DEMAND_METRIC_LABELS,
  DROP_DEVIATION_MODES,
  // The trimmed statistic's window width, exported for the reason the stationarity constants are: an arm
  // whose estimate depends on a number a reader cannot see is an arm that cannot be argued about.
  END_WINDOW_SAMPLES,
  // The stationarity guard's two constants and its ONE statistic, exported together because a census that
  // counts refusals must read the same number the engine refuses on — a re-derived drift is a second
  // definition of "stationary", which is the defect `micro-kinetic-ts-docs/baseline-anchor.md` §7b exists to prevent.
  MIN_STATIONARY_PRE_SAMPLES,
  POOL_ADMISSIONS,
  PRE_WINDOW_GUARDS,
  TOPO_DISCOUNT_SCOPES,
  // The level test's PRECONDITION, exported because a census now counts cases that can place an
  // injection boundary at all — and a census that retyped the four refusals would answer a slightly
  // different question than the estimator it claims to describe.
  injectionSplitIndex,
  isBaselineAnchor,
  isDemandMetric,
  isDropDeviationMode,
  // The transport family, exported on the same rule as the demand family: the term that credits a
  // latency rise and the classifier that calls a latency rise `DELAY` must ask one question.
  isLatencyMetric,
  isPoolAdmission,
  isResponseChannel,
  isTopoDiscountScope,
  judgePreWindowDrift,
  // The median, public for the reason `injectionSplitIndex` above is: a consumer that has to say "what did this
  // channel read BEFORE the injection, against the band somebody else measured" must split the series where the
  // ENGINE splits it and must summarise the segment with the same estimator the band's centre was built from. A
  // second definition of "the middle of these samples" would let a fingerprint disagree with the profile about a
  // number both of them claim to have read.
  medianOfRange,
  preWindowDrift,
  probePreInjectionWindow,
} from './causal/topology-fault-graph.js';
// The topology config is part of the public surface: `TreePruner` takes a
// `Partial<TopologyFaultGraphConfig>` as its second constructor argument, so a
// consumer that wants to name the object it builds — rather than infer it — needs
// the type. It is also the home of the scoring ablation switches, which a
// benchmark harness has to be able to describe.
export type {
  AnchorRefusal,
  BaselineAnchor,
  DropDeviationMode,
  MetricBreakdown,
  MetricDiagnostic,
  MetricDiagnosticOutcome,
  PoolAdmission,
  PreWindowGuard,
  PreWindowProbe,
  TopoDiscountScope,
  TopologyFaultGraphConfig,
} from './causal/topology-fault-graph.js';
// The topological deduction is public as a FUNCTION, not only as an option, because its space is an
// argument: a consumer that normalises the anomaly itself has to be able to deduct in deviation space
// and map the result back, and the two halves of that round trip are separable problems.
export {
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_EDGE_RISE,
  DEFAULT_TOPO_PRECEDENCE,
  TOPO_CLOSURES,
  TOPO_EDGE_RISE_AGAINST,
  TOPO_PRECEDENCES,
  applyAnomalyNormalization,
  deductExplainedAnomalies,
  formatTopoEdgeRise,
  isTopoClosure,
  isTopoEdgeRiseAgainst,
  isTopoPrecedence,
  parseTopoEdgeRise,
  type TopoClosure,
  type TopoDeductionInput,
  type TopoDeductionResult,
  type TopoEdgeRise,
  type TopoExplainer,
  type TopoPrecedence,
} from './causal/topo-deduction.js';
// `minMaxNormalizeScores` and `scoreRange` are public for the same reason `rankNormalizeScores` is:
// they define what space a score is in, and the graph's `anomalyNormalization` names which of them ran.
export { minMaxNormalizeScores, scoreRange } from './causal/topology-fault-graph.js';
export type { AnomalyNormalization } from './causal/topology-fault-graph.js';
// The per-channel level rises the deduction's `channel` precedence reads: public because a consumer that
// builds a `TopoDeductionInput` itself has to be able to hand over the same table the graph builder does.
export {
  DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
  channelLevelRise,
  computeChannelRises,
  type ChannelRiseTable,
} from './causal/channel-rises.js';
// The resource-channel corroboration the callee-promotion arm reads: public so a consumer constructing the
// table itself hands over the same statistic the graph builder does.
export {
  CALLEE_RESOURCE_PROMOTIONS,
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  DEFAULT_RESOURCE_RISE_FLOOR,
  DEFAULT_RESOURCE_Z_FLOOR,
  OTEL_RESOURCE_CHANNEL_NAMES,
  RESOURCE_CORROBORATION_CHANNELS,
  channelResourceRise,
  computeResourceCorroboration,
  isCalleeResourcePromotion,
  promoteCorroboratedCallee,
  resolveResourceChannel,
  type CalleeResourcePromotion,
  type ResourceCorroboration,
  type ResourceCorroborationTable,
} from './causal/resource-corroboration.js';
// The latency-magnitude term's own vocabulary and statistic — see the module for the channel, the cap and the
// measurement that decides whether a weight is ever enrolled.
export {
  DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  LATENCY_MAGNITUDE_CAP,
  LATENCY_MAGNITUDE_CHANNEL,
  computeLatencyMagnitudeScores,
} from './causal/latency-magnitude.js';
// The transient guard's vocabulary, exported as a union for the reason the other word-vocabularies are: a
// parser validating a hand-written pair of literals and a test probing values it can think of are two lists
// that drift, and this flag decides which samples of a series the guard is allowed to read.
export {
  TRANSIENT_GUARD_TESTS,
  isTransientGuardTest,
  type TransientGuardTest,
} from './causal/topology-fault-graph.js';

// Pruning
export {
  CollisionContributionAnalyzer,
  alignedEdgeWeights,
  buildEdgeWeightMap,
} from './pruning/contribution.js';
export type { DecayParams, EdgeWeightMap } from './pruning/contribution.js';

export {
  EMISSION_JURISDICTION_MARGIN_FRACTION,
  orderWithEmissionJurisdiction,
} from './pruning/emission-jurisdiction.js';
export type { EmissionJurisdictionRow } from './pruning/emission-jurisdiction.js';

export { orderFailedEdgeFirst, partitionFirst } from './pruning/failed-edge-order.js';
export type { FailedEdgeFirstScope } from './pruning/pruner.js';

export {
  CONTAINMENT_DECISIONS,
  CONTAINMENT_SCALES,
  DEFAULT_CONTAINMENT_SCALE,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_MIN_CALLEE_EXCURSION,
  DEFAULT_MIN_CALLEE_RELATIVE_GAIN,
  DEFAULT_SOURCE_SCREEN,
  SOURCE_SCREENS,
  applyContainmentOrder,
  bandWidthsOf,
  departuresOf,
  inspectContainmentOrder,
  isContainmentDecision,
  isContainmentScale,
  isLatencyChannel,
  isSourceScreen,
  latencyExcursions,
  latencyMeasurements,
} from './pruning/containment-order.js';
export type {
  ContainmentDecision,
  ContainmentEdge,
  ContainmentOrderInput,
  ContainmentPrior,
  ContainmentScale,
  ContainmentSweep,
  ContainmentVerdict,
  LatencyExcursionInput,
  LatencyMeasurement,
  SourceScreen,
} from './pruning/containment-order.js';

export {
  DEFAULT_FAILURE_ATTRIBUTION,
  DEFAULT_FAILURE_CONTAINMENT_SCOPE,
  FAILURE_CONTAINMENT_SCOPES,
  applyFailureContainment,
  failureEdgeKey,
  failureFlows,
  isFailureAttribution,
  isFailureContainmentScope,
  novelOriginSubjects,
  unexplainedFailures,
} from './pruning/failure-containment.js';
export type {
  FailedEdgeRise,
  FailingEdge,
  FailureAttribution,
  FailureContainmentInput,
  FailureContainmentScope,
  FailureFlow,
} from './pruning/failure-containment.js';

export {
  ERROR_CONTAINMENT_RISE,
  applyErrorContainment,
  computeErrorRateRises,
  isErrorRateSeriesLabel,
  type ErrorContainmentEdge,
  type ErrorContainmentInput,
} from './pruning/error-containment.js';

export {
  DEFAULT_COLLISION_WEIGHT,
  DEFAULT_CONTAINMENT_MARGIN,
  DEFAULT_CONTAINMENT_ORDER,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_WEIGHT,
  DEFAULT_EMISSION_WEIGHT,
  DEFAULT_ERROR_CONTAINMENT,
  DEFAULT_FAILED_EDGE_FIRST,
  DEFAULT_FAILED_EDGE_FIRST_SCOPE,
  DEFAULT_FAILED_EDGE_GATE_MODE,
  DEFAULT_FAILED_EDGE_GATE_SHARE,
  DEFAULT_FAILED_EDGE_MARGIN_SHARE,
  DEFAULT_FAILED_EDGE_WEIGHT,
  DEFAULT_FAILURE_CONTAINMENT,
  DEFAULT_FANOUT_LATENCY_WEIGHT,
  DEFAULT_FAULT_FREE_WEIGHT,
  DEFAULT_FILESYSTEM_RISE_WEIGHT,
  DEFAULT_INGRESS_ABORT_WEIGHT,
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_LOG_NORMALISATION,
  DEFAULT_LOG_SIGNAL_MODE,
  DEFAULT_LOG_TRANSFER_WEIGHT,
  DEFAULT_LOG_WEIGHT,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POD_STATE_WEIGHT,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_PRISM_WEIGHT,
  DEFAULT_RESTART_WEIGHT,
  DEFAULT_RISE_WEIGHT,
  DEFAULT_SELF_ANOMALY_WEIGHT,
  DEFAULT_SELF_TIME_SCOPE,
  DEFAULT_SELF_TIME_WEIGHT,
  DEFAULT_STABILITY_SCOPE,
  DEFAULT_STABILITY_WEIGHT,
  DEFAULT_TAU_WEIGHT,
  DEFAULT_TEMPORAL_WEIGHT,
  DEFAULT_TOPO_DISCOUNT,
  DEFAULT_TOPO_DISCOUNT_GATE,
  DEFAULT_TOPO_WEIGHT,
  DEFAULT_TRACE_SKIPS_LEADER,
  DEFAULT_TRACE_WEIGHT,
  DEFAULT_TREE_PRUNER_OPTIONS,
  DEFAULT_VICTIM_WEIGHT,
  FAILED_EDGE_FIRST_SCOPES,
  FAILED_EDGE_GATE_MODES,
  FAILED_EDGE_RANK_ONE_LAT_RISE_FLOOR,
  FAILED_EDGE_RANK_ONE_LAT_RISE_PLATEAU,
  ONSET_SHAPES,
  SELF_TIME_SCOPES,
  STABILITY_SCOPES,
  TreePruner,
  admitsFailedEdgeTerm,
  classifyTermZero,
  computeOnsetSlopes,
  computeTemporalEarliness,
  failedEdgeBoundary,
  isFailedEdgeFirstScope,
  isFailedEdgeGateMode,
  isOnsetShape,
  isSelfTimeScope,
  isStabilityScope,
  namesDurationChannel,
  sumScoreTerms,
  toRankingWeights,
} from './pruning/pruner.js';
export type {
  FailedEdgeBoundary,
  FailedEdgeGate,
  FailedEdgeGateMode,
  FusionAnalysis,
  OnsetShape,
  SelfTimeScope,
  StabilityScope,
  TreePrunerOptions,
} from './pruning/pruner.js';
// The evidence report is a property of the CALL CHANNEL rather than of the engine, so its owner is the core
// interface the channel's counts are declared beside; re-exported here because the gate that reads it lives in
// this package and a consumer holding a gate should not need a second import path to name its subject.
export type { FailedEdgeEvidence } from '../core/index.js';
// The label prior's shape is the graph's input — a corpus artifact, declared beside the graph in core — and it is
// re-exported here for the same reason `FailedEdgeEvidence` is: a caller of this package should not need a second
// import path to name a field this package's options read.
export type { LabelPriorProfile } from '../core/index.js';
export type {
  FailedEdgeCredit,
  FailedEdgeLedger,
  FailedEdgeMutualRule,
  FailedEdgeOverrideRule,
} from './pruning/ranking-signals.js';

export {
  DEFAULT_FAILED_EDGE_CREDIT,
  DEFAULT_FAILED_EDGE_MIN_RECORDS,
  DEFAULT_FAILED_EDGE_MODE,
  DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
  DEFAULT_HTTP_DOMINANCE_THRESHOLD,
  DEFAULT_LATENCY_CREDIT_SHAPE,
  DEFAULT_LAT_BASELINE_SHRINK_MS,
  DEFAULT_TRACE_ACTIVITY_OPTIONS,
  EMISSION_MIN_RISE,
  EMPTY_DISPERSION_CENSUS,
  EMPTY_SELF_TIME_CENSUS,
  FAILED_EDGE_CREDITS,
  FAILED_EDGE_MUTUAL_RULES,
  FAILED_EDGE_OVERRIDE_RULES,
  FANOUT_CHILD_DOMINANCE_RATIO,
  FILESYSTEM_RISE_METRIC,
  FILESYSTEM_RISE_SATURATION_RATIO,
  INGRESS_ABORT_DURATION_RATIO_CEILING,
  INGRESS_ABORT_ERROR_RISE,
  INGRESS_ABORT_PEAK_ERROR_RISE,
  INGRESS_ABORT_PEER_ERROR_CEILING,
  LATENCY_CREDIT_SHAPES,
  LAT_CREDIT_CONVEX_EXPONENT,
  LAT_CREDIT_CONVEX_MIN_FLOOR,
  LOG_ENDPOINT_MIN_EMITTERS,
  LOG_ENDPOINT_SHARE,
  LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP,
  LOG_NORMALISATIONS,
  LOG_SATURATION_COUNT,
  LOG_SIGNAL_MODES,
  LOG_TRANSFER_CALLEE_LATENCY_FLOOR,
  LOG_TRANSFER_CALLER_LATENCY_FLOOR,
  POOL_METRIC_PREFIX,
  computeDeepestExceptions,
  computeDispersionResiduals,
  computeEdgeLatencyByCallee,
  computeEdgeLatencyRises,
  computeEdgeLatencyScores,
  computeEmissionScores,
  computeFailedEdgeLedger,
  computeFailedEdgeScores,
  computeFanoutExcessScores,
  computeFilesystemRiseScores,
  computeFleetSelfTimeResiduals,
  computeHttpEmitterDominance,
  computeHttpVictimSet,
  computeIngressAbortScores,
  computeLogCalleeTransferScores,
  computeLogEndpointScores,
  computeLogNoveltyScores,
  computeLogScores,
  computePoolMetricScores,
  computeRiseScores,
  computeSelfTimeDetail,
  computeSelfTimeScores,
  computeStabilityScores,
  computeTopoSourceScores,
  computeTraceActivityScores,
  gatedRiseContribution,
  httpEndpointHost,
  isFailedEdgeCredit,
  isFailedEdgeMutualRule,
  isFailedEdgeOverrideRule,
  isLatencyCreditShape,
  isLogNormalisation,
  isLogSignalMode,
  // Level 1 of the log gate, exported because the census that attributes an EMPTY log tier has to read the same
  // rule the scorer does: "retained but not admitted" is a mechanism, and a census spelling its own version of
  // the admission test would be free to disagree with the map it is trying to explain.
  logLineAdmittedByMode,
  maxInboundLatencyRise,
  maxInboundRise,
  mergeSelfTimeCensus,
  metricFamily,
  // The trace vote's fleet baseline, exported because the `[trace-z]` instrument in `packages/kinetic` reports the
  // SAME quantity: a vote that read one median while the artifact beside it printed another would be two answers
  // to one question, and the census that explains a wrong vote would be explaining a number the rule never saw.
  traceFleetDrift,
} from './pruning/ranking-signals.js';
export type {
  DispersionBinning,
  DispersionCensus,
  FailedEdgeMode,
  HttpEmitterDominance,
  HttpSourceJointContext,
  InboundLatency,
  LatencyCreditShape,
  LogCalleeTransferInput,
  LogNormalisation,
  LogSignalMode,
  SelfTimeCensus,
  SelfTimeDetail,
  TraceActivityOptions,
} from './pruning/ranking-signals.js';

export {
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_PRISM_POOLING,
  DUAL_FAMILY_GATE_MODES,
  PRISM_POOLINGS,
  computeChannelExtremes,
  computeChannelSymmetry,
  computeDualFamilyServices,
  computePrismScores,
  isDualFamilyGateMode,
  isPrismPooling,
  type DualFamilyGateMode,
} from './pruning/prism-signal.js';
export type { PrismPooling } from './pruning/prism-signal.js';

// The fault-free frequency profile (EOB). Built from a CORPUS rather than a case: one window per case,
// counted per (service, channel). See `pruning/fault-free-profile.ts` for why the windows come from
// other cases and why the paper's 10-minute windowing is not reproduced here.
export {
  DEFAULT_FAULT_FREE_MIN_SAMPLES,
  DEFAULT_FAULT_FREE_MIN_WINDOWS,
  DEFAULT_FAULT_FREE_SIGMA,
  FAULT_FREE_SELECTIONS,
  buildFaultFreeProfile,
  computeFaultFreeScores,
  isFaultFreeSelection,
} from './pruning/fault-free-profile.js';
export type {
  FaultFreeChannel,
  FaultFreeObservation,
  FaultFreeProfile,
  FaultFreeProfileOptions,
  FaultFreeSelection,
} from './pruning/fault-free-profile.js';

// The observation priced in the units the profile counts: a candidate's own post-injection window measured
// against the rate its channels fire at when nothing is wrong. See `pruning/fault-free-surprise.ts`.
export {
  DEFAULT_SURPRISE_SCOPE,
  SURPRISE_SCOPES,
  channelSurprise,
  isSurpriseScope,
  smoothedFiringRate,
} from './pruning/fault-free-surprise.js';
export type { ChannelSurpriseInput, SurpriseScope } from './pruning/fault-free-surprise.js';

// The LABEL prior — the deployment's own incident history as a score term, and the margin gate that decides when
// a ranking has room for it. The only input to the ranking that is true before the case is read, and the only term
// admitted per ranking rather than per configuration. See `pruning/label-prior.ts`.
export {
  DEFAULT_LABEL_PRIOR_HEAD_PIN,
  DEFAULT_LABEL_PRIOR_JURISDICTION,
  DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  DEFAULT_LABEL_PRIOR_WEIGHT,
  HEAD_PIN_CORROBORATION_TERMS,
  HEAD_PIN_UNSEEN_RELEASE_WINDOW,
  LABEL_PRIOR_HEAD_PINS,
  LABEL_PRIOR_JURISDICTIONS,
  computeLabelPriorValues,
  corroboratesHeadPin,
  isLabelPriorHeadPin,
  isLabelPriorJurisdiction,
  isUnseenHead,
  pinHeadFirst,
  topTwoGap,
} from './pruning/label-prior.js';
export type { LabelPriorHeadPin, LabelPriorJurisdiction } from './pruning/label-prior.js';

// Restart evidence: the lifecycle channel of the log stream — a service that emitted a startup / restart
// signature at or after the injection time and none before it. See `pruning/restart-evidence.ts`.
export { computeRestartScores, isRestartMarkerMessage } from './pruning/restart-evidence.js';

// The per-edge latency floor's JURISDICTION — where the calibrated mask (`latMinRise`) applies, and the
// relative bar that stands in where a case carries neither failed edges nor a rise that clears it.
export {
  DEFAULT_LATENCY_FLOOR_JURISDICTION,
  LATENCY_FLOOR_JURISDICTIONS,
  LAT_RELATIVE_FLOOR_SHARE,
  isLatencyFloorJurisdiction,
  resolveLatencyFloor,
} from './pruning/latency-floor-jurisdiction.js';
export type { LatencyFloorJurisdiction } from './pruning/latency-floor-jurisdiction.js';

// The base anomaly's SHAPE: which function of the candidate's rank-normalised own anomaly the base term
// pays (`log1p` shipped, `relaxed-rank` the iteration 569 pre-registered proposal).
export {
  DEFAULT_SELF_ANOMALY_SHAPE,
  RELAXED_RANK_ONSET,
  RELAXED_RANK_SLOPE,
  SELF_ANOMALY_SHAPES,
  isSelfAnomalyShape,
  relaxedBaseAnomaly,
  selfAnomalyTermValue,
} from './pruning/base-anomaly-shape.js';
export type { SelfAnomalyShape } from './pruning/base-anomaly-shape.js';

// RCA
export { rankDelta } from './rca/tau-ablation.js';
export type { RankingDelta } from './rca/tau-ablation.js';
export { TreeRCAEngine } from './rca/tree-rca.js';
export type { TreeRCAOptions } from './rca/tree-rca.js';

export { ConfidenceEstimator, boundToConfidence, estimateErrorBound } from './rca/confidence.js';
export type { ConfidenceOptions } from './rca/confidence.js';

// Math providers
export { NumpyTsMatrixOps } from './math/numpy-provider.js';
export { UbiqueLinearAlgebra } from './math/ubique-provider.js';

// DI factories
export {
  createConfidenceEstimator,
  createNumpyTsMatrixOps,
  createTreePruner,
  createTreeRCAEngine,
  createUbiqueLinearAlgebra,
  registerTreeModule,
} from './di/factories.js';

// Evidence audit
// The three failure families of arXiv:2608.21310 as deterministic predicates over this engine's own record.
// Exported because the instrument is only worth building if the benchmark can quote its rates.
export { auditEvidence } from './audit/evidence-audit.js';
export type {
  AuditCandidate,
  EvidenceAudit,
  EvidenceAuditFinding,
  EvidenceAuditInput,
  EvidenceFailureFamily,
} from './audit/evidence-audit.js';
