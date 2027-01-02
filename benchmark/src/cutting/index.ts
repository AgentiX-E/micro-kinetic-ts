/**
 * Cutting domain — window segmentation for chronic fault analysis.
 *
 * ## What it computes
 *
 * A long monitoring window is split into short observation segments:
 *
 *   - **Window** → a segment of `[t_first, t_last]` with its own slice of the series
 *   - **Local error bound ε_j** → fitted per window from its degradation rate and duration
 *   - **Convergence check** → walks the cumulative bound against a caller tolerance
 *
 * These are heuristic numerical constructions inspired by kinetic-theory notation, not proofs:
 * the "induction" is a sequential loop over the bound sequence, and `converged` reports whether a
 * prefix of the cumulative sum fell below the tolerance.
 *
 * ## Modules
 *
 * - **Segmentation** — AdaptiveWindowCutter, FixedWindowCutter
 * - **Convergence** — LocalErrorEstimator, InductionProver
 * - **Chronic** — MemoryLeakDetector, ConnectionPoolDetector,
 *   DegradationCurveAnalyzer, PatternClassifier
 *
 * ## Usage
 *
 * ```typescript
 * import { AdaptiveWindowCutter } from '@agentix-e/micro-kinetic';
 *
 * const cutter = new AdaptiveWindowCutter();
 * const windows = cutter.segment(myTimeSeries, { maxWindows: 50, minWindowDurationMs: 60_000, adaptive: true });
 * const bounds = cutter.estimateLocalBounds(windows, 'mem_rss');
 * const proof = cutter.proveConvergence(bounds, 0.01);
 * ```
 *
 * @packageDocumentation
 */

// ── Segmentation engines ─────────────────────────────────
export { AdaptiveWindowCutter, computeKineticEnergyBound } from './segmentation/adaptive-cutter.js';
export { FixedWindowCutter } from './segmentation/fixed-cutter.js';

// ── Convergence analysis ─────────────────────────────────
export {
  DEFAULT_ERROR_ESTIMATOR_CONFIG,
  DegradationType,
  LocalErrorEstimator,
  computeExponentialErrorBound,
  computeLinearErrorBound,
  computeLogarithmicErrorBound,
  computePowerLawErrorBound,
} from './convergence/local-estimator.js';
export type { ErrorEstimatorConfig } from './convergence/local-estimator.js';

export { InductionProver } from './convergence/induction-prover.js';

// ── Chronic fault detectors ──────────────────────────────
export { MemoryLeakDetector } from './chronic/memory-leak.js';
export type { MemoryLeakDetectionOptions, MemoryLeakResult } from './chronic/memory-leak.js';

export { ConnectionPoolDetector } from './chronic/connection-pool.js';
export type {
  ConnectionPoolDetectionOptions,
  ConnectionPoolResult,
} from './chronic/connection-pool.js';

export { CurveModel, DegradationCurveAnalyzer } from './chronic/degradation-curve.js';
export type {
  CurveAnalysisOptions,
  CurveFitResult,
  DegradationAnalysisResult,
} from './chronic/degradation-curve.js';

export { ChronicPattern, PatternClassifier } from './chronic/pattern-classifier.js';
export type {
  PatternClassificationOptions,
  PatternClassificationResult,
} from './chronic/pattern-classifier.js';

// ── DI Factory registrations ─────────────────────────────
export { registerCuttingFactories, type CuttingFactoryContext } from './di/factories.js';
