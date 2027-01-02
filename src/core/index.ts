/**
 * Core domain — zero-dependency contracts.
 *
 * Shared types, interfaces, DI tokens and invariants for the package.
 *
 * This package defines:
 * - Types: data structures for graphs, time series, faults, alerts, coupling, benchmarks
 * - Interfaces: engine contracts (RCA, Cutting, Denoise, Scaling, Wave) and math provider abstraction
 * - DI Tokens: Symbol-based dependency injection registry
 * - DI Container: minimal DI container for token registration and resolution
 * - Exceptions: typed error hierarchy for error classification
 * - Utilities: invariant assertions
 *
 * ## Design Principle
 * core NEVER imports any run-time dependency.
 * It defines WHAT the system can do, never HOW.
 * Real implementations live in the sibling domains (tree, cutting, noise, scaling, wave, kinetic).
 *
 * ## Domain map
 * The six theory-named modules are separate analysis surfaces inside this package; their naming
 * is design inspiration, and only the tree ranking stage feeds `rootCauses` by default:
 *
 * 1. Collision tree → cycle pruning + multi-signal scoring (`tree`)
 * 2. Cutting → chronic-degradation windowing (`cutting`)
 * 3. Stosszahlansatz → coupling-sparsity alert denoising (`noise`)
 * 4. BBGKY hierarchy → multi-service coupling truncation (`scaling`)
 * 5. Boltzmann-Grad limit → fleet scaling estimate (`scaling`)
 * 6. Wave kinetic equation → alert cascade simulation (`wave`)
 *
 * @packageDocumentation
 */

// ── Types ────────────────────────────────────────────────
export type * from './types/alerts.js';
export type * from './types/benchmark.js';
export type * from './types/coupling.js';
export type * from './types/faults.js';
export type * from './types/graph.js';
export type * from './types/label-prior.js';
export type * from './types/probability.js';
export type * from './types/ranking-weights.js';
export type * from './types/time-series.js';

// ── Interfaces ───────────────────────────────────────────
export type * from './interfaces/cutting-engine.js';
export type * from './interfaces/denoise-engine.js';
export type * from './interfaces/math-provider.js';
export type * from './interfaces/rca-engine.js';
export type * from './interfaces/scaling-engine.js';
export type * from './interfaces/wave-engine.js';

// ── DI ───────────────────────────────────────────────────
export { CircularDependencyError, Container, ContainerResolutionError } from './di/container.js';
export type { Factory, IContainer } from './di/container.js';
export type * from './di/registry.js';
export { DI_TOKENS } from './di/tokens.js';
export type { DIToken } from './di/tokens.js';

// ── Exceptions ───────────────────────────────────────────
export {
  KineticConfigError,
  KineticError,
  KineticPrecisionError,
  KineticTimeoutError,
  KineticValidationError,
} from './exceptions/base.js';
export {
  BenchmarkFormatError,
  BenchmarkLoadError,
  BenchmarkValidationError,
} from './exceptions/benchmark.js';
export {
  ConvergenceTimeoutError,
  InductionError,
  InvalidWindowError,
} from './exceptions/convergence.js';
export {
  DisconnectedGraphError,
  EmptyGraphError,
  GraphCycleError,
  PruningFailureError,
} from './exceptions/graph.js';

// ── Utilities ────────────────────────────────────────────
export {
  invariant,
  invariantFinite,
  invariantNonEmpty,
  invariantPositiveInt,
  invariantRange,
} from './utils/invariant.js';

// ── Fault Classifiers (Layer 1 & 2) ──────────────────────
export type * from './interfaces/fault-classifier.js';
export {
  DEFAULT_CLASSIFICATION_RULES,
  RegexFaultClassifier,
  bestHypothesisToFaultType,
  hypothesisToFaultType,
} from './utils/classifiers/regex-classifier.js';
export { StatisticalAnalyzer } from './utils/classifiers/statistical-analyzer.js';
export type { StatisticalAnalyzerConfig } from './utils/classifiers/statistical-analyzer.js';

// ── Anomaly Primitives (PRISM graph-free scoring) ─────────
export {
  DEFAULT_PRISM_POOLING,
  PRISM_POOLINGS,
  classifyMetricChannel,
  combinePrismScore,
  deviationZScore,
  isPrismPooling,
  signedDeviationZScore,
} from './anomaly/prism.js';
export type { MetricChannel, PrismPooling } from './anomaly/prism.js';

// ── Constants ────────────────────────────────────────────
export { DEFAULT_STOSS_PARAMS } from './types/alerts.js';
export { DEFAULT_BBGKY_OPTIONS } from './types/coupling.js';
export { DEFAULT_RCA_OPTIONS } from './types/faults.js';
export { DEFAULT_CUTTING_OPTIONS } from './types/time-series.js';

// ── LLM Utilities ────────────────────────────────────────
export {
  DEFAULT_LLM_RETRY_CONFIG,
  TOPOLOGY_JSON_SCHEMA,
  buildTopologyPrompt,
  calibrateLLMConfidence,
  computeRetryDelay,
  validateTopologyResponse,
} from './utils/llm-validator.js';
export type { LLMRetryConfig, TopologyValidationResult } from './utils/llm-validator.js';

// ── Topology Provider Interface ───────────────────────────
export type * from './interfaces/topology-provider.js';

// ── Timing / Causal Direction ─────────────────────────────
export { DEFAULT_CAUSAL_DIRECTION_CONFIG } from './interfaces/timing-provider.js';
export type {
  BatchCausalDirection,
  CausalDirection,
  CausalDirectionConfig,
  ConfidenceTier,
  ITimingProvider,
  ITimingProviderRegistry,
  ServiceTiming,
  TemporalContext,
  TimingProviderMeta,
} from './interfaces/timing-provider.js';

// ── Multi-Signal Fusion ───────────────────────────────────
export { DEFAULT_FUSION_WEIGHTS } from './interfaces/multi-signal-fusion.js';

export type {
  FusionMode,
  FusionWeights,
  ISignalProvider,
  LearningEntry,
  MultiSignalConfig,
  SignalAnalysisContext,
  SignalMetadata,
  SignalQuality,
  SignalResult,
  TraceSpan,
} from './interfaces/multi-signal-fusion.js';

// ── Storage ──
export type { IKeyValueStore } from './storage/i-key-value-store.js';
export { KeyNotFoundError, StoreConnectionError, StoreError } from './storage/store-errors.js';
