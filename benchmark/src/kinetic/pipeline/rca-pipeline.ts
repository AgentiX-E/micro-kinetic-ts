/**
 * Full RCA Pipeline — orchestrates all 6 engines in sequence.
 *
 * This module implements the complete AIOps-Kinetic analysis pipeline,
 * routing data through all kinetic theory computation stages:
 *
 *   ServiceGraph + Metrics
 *        │
 *   ┌────▼─────────────────────────────────┐
 *   │  1. Tree RCA (collision tree pruning) │
 *   │     → Root cause candidates            │
 *   └────┬─────────────────────────────────┘
 *        │
 *   ┌────▼─────────────────────────────────┐
 *   │  2. Cutting Analysis (chronic check)  │
 *   │     → If chronic → convergence proof   │
 *   └────┬─────────────────────────────────┘
 *        │
 *   ┌────▼─────────────────────────────────┐
 *   │  3. Alert Denoising (Stosszahlansatz) │
 *   │     → True alarms vs coincidental      │
 *   └────┬─────────────────────────────────┘
 *        │
 *   ┌────▼─────────────────────────────────┐
 *   │  4. Scaling Analysis (BBGKY + BG)      │
 *   │     → Fault probability asymptotics     │
 *   └────┬─────────────────────────────────┘
 *        │
 *   ┌────▼─────────────────────────────────┐
 *   │  5. Wave Simulation (cascade prop.)    │
 *   │     → Alert propagation trajectories    │
 *   └────┬─────────────────────────────────┘
 *        │
 *   ┌────▼────┐
 *   │  Result  │
 *   └──────────┘
 *
 * === Deng Yu Kinetic Theory Flow ===
 *
 *   Collision Tree  →  Cutting Algorithm  →  Stosszahlansatz
 *        ↓                    ↓                     ↓
 *   Cycle Pruning    Convergent Segments    Alert Independence
 *
 *   BBGKY Hierarchy  →  Boltzmann-Grad  →  Wave Kinetics
 *        ↓                    ↓                  ↓
 *   k-Service Corr.    P_fault(N→∞)        Cascade Sim.
 *
 * @module pipeline/rca-pipeline
 */

import {
  DEFAULT_CUTTING_OPTIONS,
  DI_TOKENS,
  type AlertRecord,
  type BoltzmannGradResult,
  type CascadeResult,
  type DenoiseResult,
  type IContainer,
  type IConvergenceProver,
  type ICuttingEngine,
  type IDenoiseEngine,
  type IRCAEngine,
  type IScalingAnalyzer,
  type IWavePropagationModel,
  type MetricMap,
  type RootCauseResult,
  type ServiceCallGraph,
} from '../../core/index.js';

import { DEFAULTS } from '../di/defaults.js';
import { deriveAlertsFromAnomalies } from './alert-derivation.js';
import { classifyDegenerateInput, type PipelineDegradation } from './degradation.js';

// ── Pipeline Result Types ─────────────────────────────────

/** Individual stage result in the pipeline. */
export interface StageResult {
  /** Stage name for logging/diagnostics */
  readonly stage: string;
  /** Whether the stage completed successfully */
  readonly success: boolean;
  /**
   * Whether the stage was skipped because its input was empty.
   *
   * A skipped stage is not a failure and not a result: the denoiser rejects an empty alert
   * set (`alertHistory must not be empty`), so "no alerts" has to be reported as "nothing
   * was denoised" rather than as a successful denoise over zero alerts.
   */
  readonly skipped?: boolean;
  /** Execution time in milliseconds */
  readonly durationMs: number;
  /** Stage-specific result data */
  readonly data?: unknown;
  /** Error message if stage failed */
  readonly error?: string;
}

/** Complete RCA pipeline output. */
export interface RCAPipelineResult {
  /** Root cause analysis results (Stage 1) */
  readonly rootCauses: readonly RootCauseResult[];
  /** Whether chronic fault indicators were detected */
  readonly chronicDetected: boolean;
  /** Denoising result (if Stage 3 ran) */
  readonly denoiseResult?: DenoiseResult;
  /**
   * The exact alert set Stage 3 denoised (if it ran).
   *
   * Reported so the stage's input is auditable: an empty array says "nothing was
   * denoised", which is a different statement from "denoising found no coincidental
   * alerts" and must not be confused with it. When the caller supplies observed alerts
   * they are echoed here unchanged; otherwise they were derived from the metrics by
   * {@link deriveAlertsFromAnomalies} and carry an id prefixed `derived:`.
   */
  readonly denoiseInputAlerts?: readonly AlertRecord[];
  /** Scaling analysis result (if Stage 4 ran) */
  readonly scalingResult?: BoltzmannGradResult;
  /** Cascade simulation result (if Stage 5 ran) */
  readonly cascadeResult?: CascadeResult;
  /** Per-stage execution timeline */
  readonly stages: readonly StageResult[];
  /** Total execution time in milliseconds */
  readonly totalDurationMs: number;
  /**
   * Present ONLY when the pipeline returned without ranking because its input was degenerate
   * (empty node set, no edges, or an empty metric map) — the structured form of what used to
   * be a thrown `callGraph must have at least one edge` from inside the tree builder.
   * Absent on every normal analysis. See `pipeline/degradation.ts` for the reason codes.
   */
  readonly degraded?: PipelineDegradation;
}

/** Configuration for the RCA pipeline. */
export interface RCAPipelineConfig {
  /** Prune epsilon for collision tree */
  readonly pruneEpsilon: number;
  /** Critical load threshold */
  readonly criticalLoadThreshold: number;
  /** Top-K root causes to return */
  readonly topK: number;
  /** Maximum propagation depth */
  readonly maxPropagationDepth: number;
  /** Whether chronic fault detection is enabled */
  readonly enableChronic: boolean;
  /** Whether alert denoising is enabled */
  readonly enableDenoising: boolean;
  /** Whether scaling analysis is enabled */
  readonly enableScaling: boolean;
  /** Whether wave simulation is enabled */
  readonly enableWave: boolean;
}

/** Default pipeline configuration. */
export const DEFAULT_PIPELINE_CONFIG: RCAPipelineConfig = {
  pruneEpsilon: DEFAULTS.PRUNE_EPSILON,
  criticalLoadThreshold: DEFAULTS.CRITICAL_LOAD_THRESHOLD,
  topK: DEFAULTS.DEFAULT_TOP_K,
  maxPropagationDepth: DEFAULTS.MAX_PROPAGATION_DEPTH,
  enableChronic: true,
  enableDenoising: true,
  enableScaling: true,
  enableWave: true,
};

// ── Pipeline Implementation ───────────────────────────────

/**
 * Full RCA Pipeline — orchestrates all analysis stages.
 *
 * Associates the DI token RCA_PIPELINE in the container.
 */
export class RCAPipeline {
  private readonly container: IContainer;
  private readonly config: RCAPipelineConfig;

  constructor(container: IContainer, config?: Partial<RCAPipelineConfig>) {
    this.container = container;
    this.config = { ...DEFAULT_PIPELINE_CONFIG, ...config };
  }

  /**
   * Execute the complete RCA pipeline.
   *
   * @param callGraph - Service call graph describing topology
   * @param metrics - Time-series metrics per service
   * @param alerts - Observed alerts, when the caller has a monitoring feed. Omitted, the
   *   denoising stage derives its input from the metrics (see {@link deriveAlertsFromAnomalies})
   *   instead of denoising an empty set.
   * @returns Complete pipeline result with all stage outputs
   */
  async execute(
    callGraph: ServiceCallGraph,
    metrics: MetricMap,
    alerts?: readonly AlertRecord[],
  ): Promise<RCAPipelineResult> {
    const startTime = Date.now();
    const stages: StageResult[] = [];

    // ── Degenerate input ─────────────────────────────────
    // A structurally valid input the engine cannot rank (no nodes, no edges, no metrics)
    // returns a documented degraded result instead of throwing from inside the tree
    // builder. The stage is recorded as skipped — nothing ran — with the reason in `data`.
    const degradation = classifyDegenerateInput(callGraph, metrics);
    if (degradation !== undefined) {
      stages.push({
        stage: 'Collision Tree RCA',
        success: true,
        skipped: true,
        durationMs: 0,
        data: { reason: degradation.message },
      });
      return {
        rootCauses: [],
        chronicDetected: false,
        stages,
        totalDurationMs: Date.now() - startTime,
        degraded: degradation,
      };
    }

    // ── Stage 1: Tree RCA ────────────────────────────────
    const rcaEngine = this.container.resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE);
    const faultGraph = rcaEngine.buildFaultGraph(callGraph, metrics);
    const topK = this.config.topK;

    const rootCauses = await this.runStage(
      'Collision Tree RCA',
      async () => rcaEngine.analyze(faultGraph, topK),
      stages,
    );

    // ── Stage 2: Chronic Fault Detection ─────────────────
    let chronicDetected = false;
    if (this.config.enableChronic) {
      const cuttingEngine = this.container.resolve<ICuttingEngine>(DI_TOKENS.CUTTING_ENGINE);

      // Check if any metrics show chronic degradation patterns
      for (const [, serviceMetrics] of metrics) {
        for (const ts of serviceMetrics) {
          if (ts.values.length < 2) continue;

          const windows = await this.runStage(
            'Chronic Cutting (segmenting)',
            () =>
              cuttingEngine.segment(ts, {
                ...DEFAULT_CUTTING_OPTIONS,
                // `maxWindows` is a request, not a property of the data: asking for 100 windows
                // over 6 samples asks for windows shorter than one sampling interval, which the
                // cutter rejects — rightly, since the request is meaningless. Clamping here
                // (the layer that knows the actual series length) requests at most one window
                // per interval instead of failing the stage on every short series.
                maxWindows: Math.min(DEFAULT_CUTTING_OPTIONS.maxWindows, ts.timestamps.length - 1),
              }),
            stages,
          );

          if (windows.length > 1) {
            const bounds = await this.runStage(
              'Chronic Cutting (bounds)',
              () => cuttingEngine.estimateLocalBounds(windows, ts.label),
              stages,
            );

            const prover = this.container.resolve<IConvergenceProver>(DI_TOKENS.CONVERGENCE_PROVER);
            const convergence = await this.runStage(
              'Convergence Proof',
              () =>
                prover.prove(
                  bounds.map((b) => b.errorBound),
                  this.config.pruneEpsilon,
                ),
              stages,
            );

            if (!convergence.converged) {
              chronicDetected = true;
            }
          }
        }
        if (chronicDetected) break;
      }
    }

    // ── Stage 3: Alert Denoising ─────────────────────────
    let denoiseResult: DenoiseResult | undefined;
    let denoiseInputAlerts: readonly AlertRecord[] | undefined;
    if (this.config.enableDenoising) {
      const denoiseEngine = this.container.resolve<IDenoiseEngine>(DI_TOKENS.DENOISE_ENGINE);
      // Observed alerts when the caller has them; otherwise the set derived from the metrics.
      // Never an empty list standing in for a missing feed: the denoiser's own contract is
      // `alertHistory must not be empty`, so an empty set is reported as a skipped stage.
      const inputAlerts = alerts ?? deriveAlertsFromAnomalies(metrics);
      denoiseInputAlerts = inputAlerts;
      if (inputAlerts.length === 0) {
        stages.push({
          stage: 'Stosszahlansatz Denoising',
          success: true,
          skipped: true,
          durationMs: 0,
          data: { reason: 'no alerts to denoise', inputAlerts: 0 },
        });
      } else {
        denoiseResult = await this.runStage(
          'Stosszahlansatz Denoising',
          async () => {
            const coupling = denoiseEngine.computeCouplingSparsity(inputAlerts, callGraph);
            return denoiseEngine.denoise(inputAlerts, coupling);
          },
          stages,
        );
      }
    }

    // ── Stage 4: Scaling Analysis ────────────────────────
    let scalingResult: BoltzmannGradResult | undefined;
    if (this.config.enableScaling) {
      const scalingAnalyzer = this.container.resolve<IScalingAnalyzer>(DI_TOKENS.SCALING_ANALYZER);

      scalingResult = await this.runStage(
        'BBGKY + Boltzmann-Grad Scaling',
        () => {
          return scalingAnalyzer.estimateFaultProbability(
            callGraph.nodes.size,
            0.1, // default impact radius
          );
        },
        stages,
      );
    }

    // ── Stage 5: Wave Simulation ─────────────────────────
    let cascadeResult: CascadeResult | undefined;
    if (this.config.enableWave && rootCauses.length > 0) {
      const waveModel = this.container.resolve<IWavePropagationModel>(
        DI_TOKENS.WAVE_PROPAGATION_MODEL,
      );

      const topCause = rootCauses[0];
      if (topCause) {
        cascadeResult = await this.runStage(
          'Wave Cascade Simulation',
          async () =>
            waveModel.simulateCascade(topCause.serviceId, callGraph, {
              couplingStrength: 0.5,
              propagationSpeed: 1.0,
              decayTimeConstant: DEFAULTS.WAVE_DECAY_TIME_CONSTANT,
              cascadeThreshold: DEFAULTS.WAVE_CASCADE_THRESHOLD,
              timeHorizon: DEFAULTS.WAVE_DECAY_TIME_CONSTANT * 5,
            }),
          stages,
        );
      }
    }

    const totalDurationMs = Date.now() - startTime;

    return {
      rootCauses,
      chronicDetected,
      denoiseResult,
      denoiseInputAlerts,
      scalingResult,
      cascadeResult,
      stages,
      totalDurationMs,
    };
  }

  // ── Helpers ─────────────────────────────────────────────

  /**
   * Run a pipeline stage, timing its execution.
   */
  private async runStage<T>(
    stage: string,
    fn: () => T | Promise<T>,
    stages: StageResult[],
  ): Promise<T> {
    const start = Date.now();
    try {
      const result = await fn();
      stages.push({
        stage,
        success: true,
        durationMs: Date.now() - start,
        data: result,
      });
      return result;
    } catch (err) {
      stages.push({
        stage,
        success: false,
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
}

/**
 * Factory function to create the RCA Pipeline DI registration.
 *
 * Registers RCAPipeline as a singleton under DI_TOKENS.RCA_PIPELINE.
 *
 * @param container - DI container to register into
 */
export function registerRCAPipeline(container: IContainer): void {
  container.register(DI_TOKENS.RCA_PIPELINE, (c) => new RCAPipeline(c));
}
