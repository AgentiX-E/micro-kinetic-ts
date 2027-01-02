/**
 * Sustained change-point onset detection for OpenRCA telemetry.
 *
 * A converted case carries minute-averaged series with a pre-query roll-in. OpenRCA faults
 * are injected as rectangular pulses: a component's metrics step away from their recent
 * level, stay displaced for several minutes, and recover. The detector therefore scores each
 * query bucket by comparing the robust median of the next `postWindow` samples against the
 * robust median of the previous `preWindow` samples, normalised by both the pre-window MAD
 * and a relative floor (5% of the level). Requiring a simultaneous relative jump (>20%) keeps
 * monotonic counters and tiny jitter from registering, while summing one capped contribution
 * per anomalous series lets a multi-metric fault outrank a single noisy spike.
 *
 * Market telemetry resets at every clock hour (metric counters restart and warm-up bursts
 * appear in the first minutes). Candidates inside the first five minutes after a clock hour
 * are therefore suppressed by default, which removes clock-aligned artifacts without
 * obstructing real onsets.
 *
 * @module benchmarks/openrca-onset
 */

import type { OpenRcaSeries, OpenRcaSystem } from './openrca-model.js';

/** Default rolling window sizes (buckets). */
export const ONSET_PRE_WINDOW = 5;
export const ONSET_POST_WINDOW = 4;
export const ONSET_Z_THRESHOLD = 8;
export const ONSET_MIN_RELATIVE_CHANGE = 0.2;
export const ONSET_RELATIVE_FLOOR = 0.05;
export const ONSET_CONTRIBUTION_CAP = 50;
export const ONSET_HOUR_ARTIFACT_MINUTES = 5;
export const ONSET_MIN_SEPARATION_MS = 5 * 60_000;
export const ONSET_ADAPTIVE_PRE_MINUTES = 5;
export const ONSET_ADAPTIVE_POST_MINUTES = 4;
export const ONSET_SPIKE_WEIGHT = 0;

/** Tunable scoring parameters for the sustained change-point detector. */
export interface OnsetOptions {
  readonly preWindow?: number;
  readonly postWindow?: number;
  readonly zThreshold?: number;
  readonly minRelativeChange?: number;
  readonly relativeFloor?: number;
  readonly contributionCap?: number;
  readonly hourArtifactMinutes?: number;
  /** Scale the rolling windows to each series' sampling cadence. */
  readonly adaptiveWindows?: boolean;
  /**
   * Fraction of the measured step that every sample in the post window must clear
   * in the step's direction. Zero disables the check.
   */
  readonly minPostConsistency?: number;
  /**
   * Weight of impulse evidence blended into every entity's change score. An impulse is
   * the largest single-sample departure inside the post window, attributed to the bucket
   * where it peaks; a short rectangular fault whose plateau is too narrow for the
   * post-window median moves only this channel. Zero disables the blend.
   */
  readonly spikeWeight?: number;
  /**
   * Optional series-label gate for anomaly scoring. Labels for which the predicate
   * returns false contribute nothing; `summarizeSeriesTotals` leaves the gate unset so
   * reason evidence still sees every metric family.
   */
  readonly includeLabel?: (label: string) => boolean;
}

/** Sustained-change detector options matched to each system's telemetry profile. */
export const OPENRCA_ONSET_PROFILES: Readonly<
  Record<
    OpenRcaSystem,
    Readonly<Required<Pick<OnsetOptions, 'adaptiveWindows' | 'minPostConsistency' | 'spikeWeight'>>>
  >
> = {
  Bank: { adaptiveWindows: true, minPostConsistency: 0.1, spikeWeight: 0.5 },
  Market: { adaptiveWindows: false, minPostConsistency: 0, spikeWeight: 0.2 },
  Telecom: { adaptiveWindows: true, minPostConsistency: 0.1, spikeWeight: 0 },
};

/** One entity's anomaly score per candidate query bucket. */
export interface EntityAnomaly {
  readonly entity: string;
  readonly peak: number;
  readonly peakTimeMs: number | null;
  readonly scores: ReadonlyMap<number, number>;
}

interface ResolvedOptions {
  readonly preWindow: number;
  readonly postWindow: number;
  readonly zThreshold: number;
  readonly minRelativeChange: number;
  readonly relativeFloor: number;
  readonly contributionCap: number;
  readonly hourArtifactMinutes: number;
  readonly adaptiveWindows: boolean;
  readonly minPostConsistency: number;
  readonly spikeWeight: number;
  readonly includeLabel: (label: string) => boolean;
}

function resolveOptions(options: OnsetOptions): ResolvedOptions {
  return {
    preWindow: options.preWindow ?? ONSET_PRE_WINDOW,
    postWindow: options.postWindow ?? ONSET_POST_WINDOW,
    zThreshold: options.zThreshold ?? ONSET_Z_THRESHOLD,
    minRelativeChange: options.minRelativeChange ?? ONSET_MIN_RELATIVE_CHANGE,
    relativeFloor: options.relativeFloor ?? ONSET_RELATIVE_FLOOR,
    contributionCap: options.contributionCap ?? ONSET_CONTRIBUTION_CAP,
    hourArtifactMinutes: options.hourArtifactMinutes ?? ONSET_HOUR_ARTIFACT_MINUTES,
    adaptiveWindows: options.adaptiveWindows ?? false,
    minPostConsistency: options.minPostConsistency ?? 0,
    spikeWeight: options.spikeWeight ?? ONSET_SPIKE_WEIGHT,
    includeLabel: options.includeLabel ?? (() => true),
  };
}

/** Median positive spacing between consecutive timestamps, defaulting to one minute. */
function seriesSpacingMs(timestamps: readonly number[]): number {
  const diffs: number[] = [];
  for (let index = 1; index < timestamps.length; index += 1) {
    const diff = timestamps[index]! - timestamps[index - 1]!;
    if (diff > 0) diffs.push(diff);
  }
  return diffs.length === 0 ? 60_000 : median(diffs);
}

/** Sample counts matching the rolling wall-clock windows at a series' cadence. */
function windowSizesFor(
  timestamps: readonly number[],
  resolved: ResolvedOptions,
): { readonly preWindow: number; readonly postWindow: number } {
  if (!resolved.adaptiveWindows) {
    return { preWindow: resolved.preWindow, postWindow: resolved.postWindow };
  }
  const spacing = seriesSpacingMs(timestamps);
  return {
    preWindow: Math.max(2, Math.round((ONSET_ADAPTIVE_PRE_MINUTES * 60_000) / spacing)),
    postWindow: Math.max(1, Math.round((ONSET_ADAPTIVE_POST_MINUTES * 60_000) / spacing)),
  };
}

/** Median of a non-empty numeric sample. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Median absolute deviation scaled to a robust standard deviation. */
function robustDeviation(values: readonly number[], center: number): number {
  return median(values.map((value) => Math.abs(value - center))) * 1.4826;
}

/** Whether a bucket sits inside the clock-hour reset band that carries Market artifacts. */
function isHourArtifact(timestamp: number, minutes: number): boolean {
  if (minutes <= 0) return false;
  const minuteOfHour = Math.floor((((timestamp % 3_600_000) + 3_600_000) % 3_600_000) / 60_000);
  return minuteOfHour < minutes;
}

/**
 * Visit every sustained-change contribution inside a case's query range.
 *
 * Each series contributes `min(1, log1p(z) / log1p(cap))` at a bucket only when both the
 * robust z-score and the relative change clear their thresholds. Buckets without enough
 * surrounding samples are skipped rather than imputed.
 */
function forEachSustainedContribution(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  resolved: ResolvedOptions,
  visit: (label: string, timestamp: number, contribution: number) => void,
): void {
  const capLog = Math.log1p(Math.max(2, resolved.contributionCap));
  for (const series of seriesList) {
    if (!resolved.includeLabel(series.label)) continue;
    const { label, timestamps, values } = series;
    const { preWindow, postWindow } = windowSizesFor(timestamps, resolved);
    for (let index = preWindow; index + postWindow <= timestamps.length; index += 1) {
      const timestamp = timestamps[index]!;
      if (timestamp < startMs || timestamp > endMs) continue;
      if (isHourArtifact(timestamp, resolved.hourArtifactMinutes)) continue;
      const pre = values.slice(index - preWindow, index);
      const post = values.slice(index, index + postWindow);
      const preMedian = median(pre);
      const postMedian = median(post);
      const delta = postMedian - preMedian;
      const magnitude = Math.max(Math.abs(preMedian), Math.abs(postMedian));
      const scale = Math.max(
        robustDeviation(pre, preMedian),
        resolved.relativeFloor * magnitude,
        1e-12,
      );
      const z = Math.abs(delta) / scale;
      if (!(z > resolved.zThreshold)) continue;
      const relative = Math.abs(delta) / Math.max(Math.abs(preMedian), 1e-9);
      if (!(relative > resolved.minRelativeChange)) continue;
      if (resolved.minPostConsistency > 0) {
        const direction = delta >= 0 ? 1 : -1;
        const required = resolved.minPostConsistency * Math.abs(delta);
        if (!post.every((value) => direction * (value - preMedian) >= required)) continue;
      }
      visit(label, timestamp, Math.min(1, Math.log1p(z) / capLog));
    }
  }
}

/**
 * Visit every impulse contribution inside a case's query range.
 *
 * A bucket enters this channel when the largest single-sample deviation inside its post
 * window clears the robust z-score and relative-change thresholds. The contribution is
 * attributed to the bucket where the deviation peaks rather than to the window's leading
 * edge, so an isolated spike concentrates at its own timestamp instead of smearing across
 * the whole post window. Impulses ignore the post-consistency check: a one-sample pulse
 * cannot satisfy it by construction.
 */
function forEachSpikeContribution(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  resolved: ResolvedOptions,
  visit: (label: string, timestamp: number, contribution: number) => void,
): void {
  const capLog = Math.log1p(Math.max(2, resolved.contributionCap));
  for (const series of seriesList) {
    if (!resolved.includeLabel(series.label)) continue;
    const { label, timestamps, values } = series;
    const { preWindow, postWindow } = windowSizesFor(timestamps, resolved);
    for (let index = preWindow; index + postWindow <= timestamps.length; index += 1) {
      const timestamp = timestamps[index]!;
      if (timestamp < startMs || timestamp > endMs) continue;
      if (isHourArtifact(timestamp, resolved.hourArtifactMinutes)) continue;
      const pre = values.slice(index - preWindow, index);
      const preMedian = median(pre);
      let peakDeviation = 0;
      let peakIndex = index;
      let peakDelta = 0;
      for (let offset = 0; offset < postWindow; offset += 1) {
        const value = values[index + offset]!;
        const deviation = Math.abs(value - preMedian);
        if (deviation > peakDeviation) {
          peakDeviation = deviation;
          peakIndex = index + offset;
          peakDelta = value - preMedian;
        }
      }
      const magnitude = Math.max(Math.abs(preMedian), Math.abs(preMedian + peakDelta));
      const scale = Math.max(
        robustDeviation(pre, preMedian),
        resolved.relativeFloor * magnitude,
        1e-12,
      );
      const z = peakDeviation / scale;
      if (!(z > resolved.zThreshold)) continue;
      const relative = peakDeviation / Math.max(Math.abs(preMedian), 1e-9);
      if (!(relative > resolved.minRelativeChange)) continue;
      const peakTimestamp = timestamps[peakIndex]!;
      if (peakTimestamp < startMs || peakTimestamp > endMs) continue;
      visit(label, peakTimestamp, Math.min(1, Math.log1p(z) / capLog));
    }
  }
}

/**
 * Change evidence per bucket: sustained step score plus `spikeWeight` times impulse score.
 *
 * Ranking and onset selection consume this blend so a sharp short fault and a level shift
 * both register. Value is zero-weight by default, which reproduces the sustained-only map.
 */
export function scoreChangeEvidence(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  options: OnsetOptions = {},
): Map<number, number> {
  const resolved = resolveOptions(options);
  const scores = scoreSustainedChanges(seriesList, startMs, endMs, options);
  if (!(resolved.spikeWeight > 0)) return scores;
  forEachSpikeContribution(
    seriesList,
    startMs,
    endMs,
    resolved,
    (_label, timestamp, contribution) => {
      scores.set(timestamp, (scores.get(timestamp) ?? 0) + resolved.spikeWeight * contribution);
    },
  );
  return scores;
}

/**
 * Sum the capped per-series contributions at every bucket in `[startMs, endMs]`.
 */
export function scoreSustainedChanges(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  options: OnsetOptions = {},
): Map<number, number> {
  const resolved = resolveOptions(options);
  const scores = new Map<number, number>();
  forEachSustainedContribution(
    seriesList,
    startMs,
    endMs,
    resolved,
    (_label, timestamp, contribution) => {
      scores.set(timestamp, (scores.get(timestamp) ?? 0) + contribution);
    },
  );
  return scores;
}

/**
 * Total capped contribution of every anomalous series over `[startMs, endMs]`.
 *
 * Used by the fault-reason classifier: a series' total is how much sustained anomaly
 * evidence its metric carries inside the query window, grouped by metric family.
 */
export function summarizeSeriesTotals(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  options: OnsetOptions = {},
): Map<string, number> {
  const resolved = resolveOptions(options);
  const totals = new Map<string, number>();
  forEachSustainedContribution(
    seriesList,
    startMs,
    endMs,
    resolved,
    (label, _timestamp, contribution) => {
      totals.set(label, (totals.get(label) ?? 0) + contribution);
    },
  );
  return totals;
}

/** Summarise one entity's change scores into peak evidence. */
export function summarizeEntityAnomaly(
  entity: string,
  scores: ReadonlyMap<number, number>,
): EntityAnomaly {
  let peak = 0;
  let peakTimeMs: number | null = null;
  const ordered = [...scores.entries()].sort((left, right) => left[0] - right[0]);
  for (const [timestamp, score] of ordered) {
    if (score > peak) {
      peak = score;
      peakTimeMs = timestamp;
    }
  }
  return { entity, peak, peakTimeMs, scores };
}

/** Score every entity in a converted case's entity map. */
export function scoreEntityAnomalies(
  entities: Readonly<Record<string, readonly OpenRcaSeries[]>>,
  startMs: number,
  endMs: number,
  options: OnsetOptions = {},
): EntityAnomaly[] {
  return Object.entries(entities).map(([entity, seriesList]) =>
    summarizeEntityAnomaly(entity, scoreChangeEvidence(seriesList, startMs, endMs, options)),
  );
}

/**
 * Peak change timestamp of one component's own series, or `null` when no series shows a
 * sustained change (`startMs`/`endMs` bounds the candidate query window).
 */
export function detectOnsetFromSeries(
  seriesList: readonly OpenRcaSeries[],
  startMs: number,
  endMs: number,
  options: OnsetOptions = {},
): number | null {
  const scores = scoreChangeEvidence(seriesList, startMs, endMs, options);
  return summarizeEntityAnomaly('', scores).peakTimeMs;
}

/**
 * Global onset times across all entities.
 *
 * Each candidate bucket is scored by the strongest entity at that bucket. Peaks are picked
 * greedily by score and must sit at least `separationMs` away from every already picked
 * peak, which keeps the two halves of one pulse from filling two failure slots. If the
 * separation constraint leaves fewer peaks than requested, the remaining positive buckets
 * fill the slots in score order. Returned timestamps are ascending.
 */
export function selectGlobalOnsetTimes(
  anomalies: readonly EntityAnomaly[],
  count: number,
  separationMs = ONSET_MIN_SEPARATION_MS,
): number[] {
  if (count <= 0) return [];
  const global = new Map<number, number>();
  for (const anomaly of anomalies) {
    if (anomaly.peak <= 0) continue;
    for (const [timestamp, score] of anomaly.scores) {
      if (score <= 0) continue;
      const current = global.get(timestamp) ?? 0;
      if (score > current) global.set(timestamp, score);
    }
  }
  const ranked = [...global.entries()].sort(
    (left, right) => right[1] - left[1] || left[0] - right[0],
  );
  const picked: number[] = [];
  const used = new Set<number>();
  for (const [timestamp] of ranked) {
    if (picked.length >= count) break;
    if (picked.some((other) => Math.abs(other - timestamp) < separationMs)) continue;
    picked.push(timestamp);
    used.add(timestamp);
  }
  for (const [timestamp] of ranked) {
    if (picked.length >= count) break;
    if (used.has(timestamp)) continue;
    picked.push(timestamp);
    used.add(timestamp);
  }
  return picked.sort((left, right) => left - right);
}

/** Midpoint of the declared query range rounded down to a whole second. */
export function fallbackQueryMidpointMs(startMs: number, endMs: number): number {
  return Math.floor((startMs + endMs) / 2 / 1000) * 1000;
}
