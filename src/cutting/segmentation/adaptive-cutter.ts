/**
 * AdaptiveWindowCutter — window segmentation for chronic fault analysis.
 *
 * Splits a time series into `maxWindows` uniform windows over its span, then optionally refines:
 * a window is halved when its local error bound differs from the previous window's by more than
 * an internal relative threshold and the window is longer than twice `minWindowDurationMs`.
 *
 * Each window carries a fitted degradation rate and a local bound
 * `ε_j = r_j × δ_j² / 2` (duration in hours); the bounds feed `proveConvergence`.
 *
 * @module segmentation/adaptive-cutter
 */

import * as np from 'numpy-ts';

import type {
  ChronicFaultIndicator,
  ConvergenceResult,
  CuttingOptions,
  CuttingWindow,
  IContainer,
  ICuttingEngine,
  LocalErrorBound,
  TimeSeries,
} from '../../core/index.js';
import {
  DEFAULT_CUTTING_OPTIONS,
  InvalidWindowError,
  invariant,
  invariantFinite,
  invariantNonEmpty,
  invariantPositiveInt,
} from '../../core/index.js';

import { InductionProver } from '../convergence/induction-prover.js';
import { LocalErrorEstimator } from '../convergence/local-estimator.js';

/** Default variance threshold for adaptive refinement. */
const DEFAULT_VARIANCE_THRESHOLD = 0.25;

/** Minimum valid window duration (10 seconds). */
const MIN_WINDOW_MS = 10_000;

/**
 * Adaptive window cutter with per-window error bounds and optional refinement.
 */
export class AdaptiveWindowCutter implements ICuttingEngine {
  private readonly varianceThreshold: number;
  private readonly localEstimator: LocalErrorEstimator;
  private readonly inductionProver: InductionProver;

  constructor(_container?: IContainer) {
    this.varianceThreshold = DEFAULT_VARIANCE_THRESHOLD;
    this.localEstimator = new LocalErrorEstimator();
    this.inductionProver = new InductionProver();
  }

  /**
   * Segment a time series into cutting windows.
   *
   * @param ts - The full time series covering [0, T]
   * @param options - Cutting parameters (maxWindows, minDuration, etc.)
   * @returns Optimized sequence of CuttingWindow instances
   */
  segment(ts: TimeSeries, options?: CuttingOptions): CuttingWindow[] {
    const opts = options ?? DEFAULT_CUTTING_OPTIONS;
    this.validateInputs(ts, opts);

    const T = this.computeDuration(ts);
    const N = opts.maxWindows;
    const minDur = Math.max(opts.minWindowDurationMs, MIN_WINDOW_MS);

    // Phase 1: Initial uniform windows δ = T/N
    let windows = this.createUniformWindows(ts, N, T);

    if (!opts.adaptive) {
      return windows;
    }

    // Phase 2: Adaptive refinement
    windows = this.refineAdaptively(ts, windows, minDur);

    return windows;
  }

  /**
   * Estimate local error bounds for each cutting window.
   *
   * Each returned entry carries the window's own `localErrorBound`
   * (`C × r_j × δ_j² / 2`) and its fault indicators.
   *
   * @param windows - Pre-computed cutting windows
   * @param metric - Metric name for indicator generation
   * @returns LocalErrorBound for each window
   */
  estimateLocalBounds(windows: readonly CuttingWindow[], metric: string): LocalErrorBound[] {
    invariant(windows.length > 0, 'Windows array must not be empty');

    return windows.map((window, idx) => {
      const indicators = this.detectFaultIndicators(window, metric);
      return {
        windowIndex: idx,
        startTime: window.startTime,
        endTime: window.endTime,
        degradationRate: window.degradationRate,
        errorBound: window.localErrorBound,
        indicators,
      };
    });
  }

  /**
   * Check convergence over the window bounds by delegating to `InductionProver.prove`.
   *
   * @param localBounds - Sequence of local error bounds
   * @param globalTolerance - Global error tolerance ε_global
   * @returns ConvergenceResult with proof steps
   */
  proveConvergence(
    localBounds: readonly LocalErrorBound[],
    globalTolerance: number,
  ): ConvergenceResult {
    invariant(localBounds.length > 0, 'Local bounds array must not be empty');
    invariantFinite(globalTolerance, 'globalTolerance');
    invariant(globalTolerance > 0, 'Global tolerance must be positive');

    const errorSequence = localBounds.map((b) => b.errorBound);
    return this.inductionProver.prove(errorSequence, globalTolerance);
  }

  // ── Private helpers ────────────────────────────────────

  private validateInputs(ts: TimeSeries, opts: CuttingOptions): void {
    invariantNonEmpty(ts.timestamps, 'TimeSeries.timestamps');
    invariantPositiveInt(opts.maxWindows, 'maxWindows');
    invariant(ts.timestamps.length >= 2, 'Time series must have at least 2 data points');
    invariant(
      ts.timestamps.length === ts.values.length,
      'Timestamps and values must have same length',
    );
    invariant(
      opts.maxWindows <= ts.timestamps.length - 1,
      `maxWindows (${opts.maxWindows}) must not exceed data points - 1 (${ts.timestamps.length - 1})`,
    );
  }

  private computeDuration(ts: TimeSeries): number {
    const first = ts.timestamps[0];
    const last = ts.timestamps[ts.timestamps.length - 1];
    if (first === undefined || last === undefined) {
      throw new InvalidWindowError('Time series has no valid timestamps');
    }
    return last - first;
  }

  /**
   * Create N uniform cutting windows covering time span T.
   */
  private createUniformWindows(ts: TimeSeries, N: number, T: number): CuttingWindow[] {
    const delta = T / N;
    const windows: CuttingWindow[] = [];

    for (let j = 0; j < N; j++) {
      const startTime = ts.timestamps[0]! + j * delta;
      const endTime =
        j === N - 1
          ? ts.timestamps[ts.timestamps.length - 1]!
          : ts.timestamps[0]! + (j + 1) * delta;

      const slice = this.extractSlice(ts, startTime, endTime);

      // Linear regression: degradation rate r_j = Δmetric / Δtime
      const degradationRate = this.computeDegradationRate(slice);

      // Kinetic energy bound: ε_j = r_j × δ_j² / 2
      const durationMs = endTime - startTime;
      const durationHours = durationMs / 3_600_000;
      const localErrorBound = computeKineticEnergyBound(degradationRate, durationHours);

      windows.push({
        index: j,
        startTime,
        endTime,
        duration: durationMs,
        slice,
        degradationRate,
        localErrorBound,
      });
    }

    return windows;
  }

  /**
   * Adaptive refinement: when a window's local error bound differs from the
   * previous window's by more than the internal relative threshold, halve it and
   * re-estimate both halves (subject to the minimum duration).
   */
  private refineAdaptively(
    ts: TimeSeries,
    initialWindows: readonly CuttingWindow[],
    minDuration: number,
  ): CuttingWindow[] {
    const refined: CuttingWindow[] = [];

    for (let j = 0; j < initialWindows.length; j++) {
      const win = initialWindows[j]!;
      const prev = j > 0 ? initialWindows[j - 1] : undefined;

      // Check variance from previous window's error bound
      const needsRefinement =
        prev !== undefined &&
        win.localErrorBound > 0 &&
        prev.localErrorBound > 0 &&
        Math.abs(win.localErrorBound - prev.localErrorBound) /
          Math.max(win.localErrorBound, prev.localErrorBound) >
          this.varianceThreshold;

      if (!needsRefinement || win.duration <= 2 * minDuration) {
        refined.push(win);
        continue;
      }

      // Halve the window and create two sub-windows
      const midTime = win.startTime + win.duration / 2;
      const subWindow1 = this.createSubWindow(ts, j * 2, win.startTime, midTime, win);
      const subWindow2 = this.createSubWindow(ts, j * 2 + 1, midTime, win.endTime, win);

      refined.push(subWindow1, subWindow2);
    }

    return refined;
  }

  /**
   * Create a sub-window with re-estimated degradation rate.
   */
  private createSubWindow(
    ts: TimeSeries,
    index: number,
    startTime: number,
    endTime: number,
    _parent: CuttingWindow,
  ): CuttingWindow {
    const slice = this.extractSlice(ts, startTime, endTime);
    const degradationRate = this.computeDegradationRate(slice);
    const durationMs = endTime - startTime;
    const durationHours = durationMs / 3_600_000;
    const localErrorBound = computeKineticEnergyBound(degradationRate, durationHours);

    return {
      index,
      startTime,
      endTime,
      duration: durationMs,
      slice,
      degradationRate,
      localErrorBound,
    };
  }

  /**
   * Extract a time series slice covering [startTime, endTime].
   */
  private extractSlice(ts: TimeSeries, startTime: number, endTime: number): TimeSeries {
    const timestamps: number[] = [];
    const values: number[] = [];

    for (let i = 0; i < ts.timestamps.length; i++) {
      const t = ts.timestamps[i]!;
      if (t >= startTime && t <= endTime) {
        timestamps.push(t);
        values.push(ts.values[i]!);
      }
    }

    if (timestamps.length === 0) {
      // Edge case: extremely narrow window — include nearest point
      const middle = (startTime + endTime) / 2;
      let nearestIdx = 0;
      let nearestDist = Math.abs(ts.timestamps[0]! - middle);

      for (let i = 1; i < ts.timestamps.length; i++) {
        const dist = Math.abs(ts.timestamps[i]! - middle);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestIdx = i;
        }
      }

      timestamps.push(ts.timestamps[nearestIdx]!);
      values.push(ts.values[nearestIdx]!);
    }

    return {
      label: ts.label,
      timestamps,
      values: new Float64Array(values),
      unit: ts.unit,
    };
  }

  /**
   * Compute degradation rate via linear regression.
   *
   * r_j = Δmetric / Δtime — the slope of the linear fit over the window.
   */
  private computeDegradationRate(slice: TimeSeries): number {
    const n = slice.timestamps.length;
    if (n < 2) {
      return 0;
    }

    // Use numpy-ts polyfit for linear regression (degree 1)
    const tArr = np.array(slice.timestamps.map((t) => (t - slice.timestamps[0]!) / 3_600_000));
    const vArr = np.array([...slice.values]);

    const coeffs = np.polyfit(tArr, vArr, 1);
    // coeffs[0] is the slope (linear coefficient); a degree-1 fit always
    // returns two coefficients, so index 0 is always present.
    const slope = (coeffs.tolist() as number[])[0]!;

    return Math.abs(slope);
  }

  /**
   * Detect chronic fault indicators within a window.
   */
  private detectFaultIndicators(window: CuttingWindow, metric: string): ChronicFaultIndicator[] {
    const indicators: ChronicFaultIndicator[] = [];
    const rate = window.degradationRate;

    if (rate > 0) {
      const values = [...window.slice.values];
      const temporalCorrelation = computeTemporalCorrelation(
        window.slice.timestamps.map((t) => t - window.slice.timestamps[0]!),
        values,
      );

      const isMonotonic = checkMonotonicIncreasing(values);

      indicators.push({
        metric,
        degradationRate: rate,
        temporalCorrelation,
        isMonotonic,
      });
    }

    return indicators;
  }
}

/**
 * Compute the local error bound.
 *
 * ε_j = C × r_j × δ_j² / 2
 *
 * where:
 *   - r_j  = degradation rate (absolute slope)
 *   - δ_j  = window duration in hours
 *   - C    = scaling constant default 1.0
 *
 * @param degradationRate - Rate magnitude |r_j|
 * @param durationHours - Window duration in hours
 * @param scale - Optional scaling constant (default 1.0)
 * @returns Local error bound ε_j
 */
export function computeKineticEnergyBound(
  degradationRate: number,
  durationHours: number,
  scale = 1.0,
): number {
  invariantFinite(degradationRate, 'degradationRate');
  invariantFinite(durationHours, 'durationHours');
  invariant(degradationRate >= 0, 'Degradation rate must be non-negative');

  // ε_j = C × r_j × δ_j² / 2
  return (scale * degradationRate * durationHours * durationHours) / 2;
}

/**
 * Compute the Pearson correlation coefficient between timestamps and values.
 */
function computeTemporalCorrelation(
  timestamps: readonly number[],
  values: readonly number[],
): number {
  const n = timestamps.length;
  if (n < 2) return 0;

  const tMean = timestamps.reduce((a, b) => a + b, 0) / n;
  const vMean = values.reduce((a, b) => a + b, 0) / n;

  let cov = 0;
  let tVar = 0;
  let vVar = 0;

  for (let i = 0; i < n; i++) {
    const tDiff = timestamps[i]! - tMean;
    const vDiff = values[i]! - vMean;
    cov += tDiff * vDiff;
    tVar += tDiff * tDiff;
    vVar += vDiff * vDiff;
  }

  if (tVar === 0 || vVar === 0) return 0;
  return Math.min(1, Math.max(0, Math.abs(cov / Math.sqrt(tVar * vVar))));
}

/**
 * Check if a value sequence is monotonically non-decreasing.
 */
function checkMonotonicIncreasing(values: readonly number[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (values[i]! < values[i - 1]!) {
      return false;
    }
  }
  return values.length > 1;
}
