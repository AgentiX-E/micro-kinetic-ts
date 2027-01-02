/**
 * @agentix-e/micro-kinetic — Umbrella Package
 *
 * Aggregation package for the AIOps-Kinetic framework.
 * Provides:
 * - Global DI container assembly (createDefaultContainer)
 * - Full RCA pipeline (RCAPipeline)
 * - Scenario-based pipeline factory
 * - CLI tools (analyze, benchmark, denoise)
 *
 * === Deng Yu Kinetic Theory Mapping ===
 *
 * This umbrella package assembles the complete kinetic theory
 * pipeline from Deng Yu's Fields Medal-winning work (2026):
 *
 *   Collision Tree  →  Cutting Algorithm  →  Stosszahlansatz
 *        ↓                    ↓                     ↓
 *   Cycle Pruning    Convergent Segments    Alert Independence
 *
 *   BBGKY Hierarchy  →  Boltzmann-Grad  →  Wave Kinetics
 *        ↓                    ↓                  ↓
 *   k-Service Corr.    P_fault(N→∞)        Cascade Sim.
 *
 * @packageDocumentation
 */

// ── Re-export from sub-packages ───────────────────────────

// Core (types, interfaces, DI, exceptions, utils)
export * from '../core/index.js';

// Tree (collision tree pruning RCA)
export * from '../tree/index.js';

// Cutting (chronic fault detection)
export * from '../cutting/index.js';

// Noise (Stosszahlansatz denoising)
export * from '../noise/index.js';

// Scaling (BBGKY hierarchy + Boltzmann-Grad limit)
export * from '../scaling/index.js';

// Wave (cascade propagation + correlation decay)
export * from '../wave/index.js';

// AI (provider-agnostic chat transport, embeddings, LLM routing)
export * from '../ai/index.js';

// Optimize (auto-tune: coordinate descent, Gaussian process, evolutionary search)
export * from '../optimize/index.js';

// Causal (direction-fusion providers and orchestrators)
export * from '../causal/index.js';

// Storage (persistence ports: filesystem, browser, remote)
export * from '../storage-browser/index.js';
export * from '../storage-fs/index.js';
export * from '../storage-remote/index.js';

// ── Fault Classifiers ─────────────────────────────────────

export { LLMFaultClassifier } from './classifiers/llm-classifier.js';
export type { LLMClassifierConfig } from './classifiers/llm-classifier.js';
export { PyramidFaultClassifier } from './classifiers/pyramid-classifier.js';
export type { PyramidClassifierConfig } from './classifiers/pyramid-classifier.js';

// ── DI Container ──────────────────────────────────────────

export { createDefaultContainer } from './di/container.js';

// ── Signals ──────────────────────────────────────────────

export { MultiSignalFusionEngine } from './signals/fusion-engine.js';

export { TraceSignalProvider } from './signals/trace-provider.js';

export { LogSignalProvider } from './signals/log-provider.js';
export type { LogEntry, LogTemplate } from './signals/log-provider.js';

export { augmentTopologyWithTraces } from './signals/trace-topology.js';
export type { TraceTopologyConfig } from './signals/trace-topology.js';

// ── Trace Topology ────────────────────────────────────────

export { canValidateWithTraces, validateTopologyWithTraces } from './signals/trace-validator.js';
export type { TraceValidationConfig, TraceValidationResult } from './signals/trace-validator.js';

// ── Defaults ──────────────────────────────────────────────

export { DEFAULTS } from './di/defaults.js';

// ── Pipeline ──────────────────────────────────────────────

export {
  DEFAULT_PIPELINE_CONFIG,
  RCAPipeline,
  registerRCAPipeline,
} from './pipeline/rca-pipeline.js';
export type { RCAPipelineConfig, RCAPipelineResult, StageResult } from './pipeline/rca-pipeline.js';

// ── Pipeline Factory ──────────────────────────────────────

export {
  createAcutePipeline,
  createAlertStormPipeline,
  createChronicPipeline,
  createFullPipeline,
  createPipeline,
} from './pipeline/pipeline-factory.js';
export type { PipelineFactoryResult, PipelineScenario } from './pipeline/pipeline-factory.js';

// ── CLI ───────────────────────────────────────────────────

export { createProgram, runCli } from './cli/index.js';

// ── Scenario API (one call per task) ──────────────────────

export {
  AnalysisInputError,
  analyze,
  analyzeDetailed,
  createKinetic,
  denoise,
} from './scenarios.js';
export type { AnalyzeOptions, Kinetic } from './scenarios.js';

// ── Host contract (pre-flight validation + self-description) ─

export { describe, validateCallGraph, validateMetricMap } from './contract.js';
export type {
  EngineDescription,
  FaultTypeDescription,
  InputValidation,
  ScenarioDescription,
  ScoreTermDescription,
} from './contract.js';
export type { DegradationCode, PipelineDegradation } from './pipeline/degradation.js';

// ── Deterministic scoring contract (issue #2) ────────────

export {
  SCORING_CONTRACT_SCHEMA_VERSION,
  SCORING_EVIDENCE_SCHEMA_VERSION,
  ScoringContractError,
  parseScoringContract,
  verifyScoringContract,
} from './scoring-contract/index.js';
export type {
  ScoringContract,
  ScoringContractVerdict,
  ScoringEvidence,
  ScoringInvariant,
  ScoringProbe,
  ScoringScenario,
  ThresholdResult,
} from './scoring-contract/index.js';

// ── Input adaptation (JSON documents → engine inputs) ─────

export {
  KineticInputError,
  buildAlerts,
  buildCallGraph,
  buildMetricMap,
  graphFromAlerts,
} from './input.js';

// ── Pipeline internals with observable provenance ─────────

export { DERIVED_ALERT_ID_PREFIX, deriveAlertsFromAnomalies } from './pipeline/alert-derivation.js';

// ── Formatters ────────────────────────────────────────────

export { formatJson } from './cli/formatters/json.js';
export {
  formatBenchmarkTable,
  formatDenoiseTable,
  formatRCATable,
} from './cli/formatters/table.js';

// ── Benchmarks ─────────────────────────────────────────

export {
  AIOps2025Loader,
  // Runner
  BenchmarkRunner,
  RCA100Loader,
  // Loaders
  RCAEvalLoader,
  // Synthetic Data
  SyntheticBenchmarkGenerator,
  // Metrics
  avgAtK,
  computeAIOps2025CompositeScore,
  computeAggregateLA,
  computeAggregateMRR,
  computeAggregateTA,
  computeAvgAtK,
  computeF1Score,
  computeLA,
  computeMRR,
  computePrecisionAtK,
  computeRCA100CompositeScore,
  computeRecallAtK,
  computeTA,
} from './benchmarks/index.js';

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
  CompleteBenchmarkReport,
  FailedCase,
  FaultTypeMetric,
  RCA100Case,
  RCA100GroundTruthLayers,
  RCA100Suite,
  RCAEvalCase,
  RCAEvalSuite,
  RunResult,
} from './benchmarks/index.js';
