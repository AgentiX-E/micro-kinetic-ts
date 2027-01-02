/**
 * The FSE'26 pairwise cross-series dynamics screen.
 *
 * ## The question (`docs-repository:the pre-registration record)
 *
 * Every per-service scalar the recorded corpus holds has been measured: metrics, trace edges,
 * failed edges, latency, the logs-free prefix, the folded fingerprints and the raw log stream
 * (571). Never screened is a **relation between two services' time series**: the raw corpus stores
 * for every service a set of ~5-second sampled series, and a candidate's lead-lag relation to the
 * head — whether the candidate's anomaly rises earlier, correlates at a positive lag, peaks
 * earlier, or coincides — is a pairwise dynamic no recorded scalar encodes.
 *
 * This module prices that surface offline at ¥0.00: a fixed 48-bin post-injection signal per
 * service, the fixed pair features (onsets, peaks, ±6-bin lag correlations, lead excess), the 18
 * pre-registered literals and their 153 unordered two-literal conjunctions, scored with the shared
 * 565/566/571 row definitions and the 566/567/571 decision functions.
 *
 * @module benchmarks/pairwise-dynamics-screen
 */

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import type { RawSeries } from './causal-order-screen.js';
import type { ReadbackCase } from './claim-verifier-readback.js';
import type { DiscriminatorRow } from './conjunction-discriminator.js';

/** The width of one post-injection bin in milliseconds. */
export const GRID_STEP_MS = 5_000;

/** The number of post-injection bins: 48 × 5 s = 240 s. */
export const POST_BINS = 48;

/** The largest absolute lag, in bins, of the lag-correlation scan. */
export const LAG_BINS = 6;

/** The minimum number of defined pairs for a lag correlation to be read. */
export const MIN_LAG_PAIRS = 10;

/** The anomaly threshold on a bin's mean absolute baseline z-score. */
export const ANOMALY_Z = 4;

/** The number of consecutive bins above the threshold that defines an onset. */
export const ONSET_CONSECUTIVE = 2;

/** The minimum pre-injection samples a series needs to contribute. */
export const MIN_PRE_SAMPLES = 4;

/** The minimum post-injection samples a series needs to contribute. */
export const MIN_POST_SAMPLES = 2;

/** The MAD-to-sigma scale constant (identical to 567 and 571). */
export const MAD_SCALE = 1.4826;

/** The relative flat-baseline fallback fraction (identical to 567). */
export const FLAT_SCALE_FRACTION = 0.02;

/** One service's post-injection signal: 48 bins, each a mean absolute z or `null`. */
export interface ServiceSignal {
  readonly bins: readonly (number | null)[];
}

/** The earliest argmax of a signal. */
export interface SignalPeak {
  readonly bin: number;
  readonly value: number;
}

/** The pairwise features of one switch `head → x`. */
export interface PairFeatures {
  readonly onsetX: number | null;
  readonly onsetH: number | null;
  readonly peakBinX: number | null;
  readonly peakBinH: number | null;
  readonly peakValX: number | null;
  readonly peakValH: number | null;
  readonly bestLag: number | null;
  readonly bestCorr: number | null;
  readonly leadCorrMax: number | null;
  readonly trailCorrMax: number | null;
  readonly leadExcess: number | null;
}

/** One alternative candidate with its pairwise features against the head. */
export interface PreparedDynamicsAlternative {
  readonly candidate: CandidateFingerprint;
  readonly features: PairFeatures;
}

/** One joined case prepared for the pairwise-dynamics screen. */
export interface PreparedDynamicsCase {
  readonly datapack: string;
  readonly head: CandidateFingerprint;
  readonly headAccepted: boolean;
  readonly accepted: ReadonlySet<string>;
  readonly alternatives: readonly PreparedDynamicsAlternative[];
}

/** One literal of the pre-registered 18-literal grid. */
export type DynamicsLiteral =
  | { readonly kind: 'x-anomalous' }
  | { readonly kind: 'x-quiet' }
  | { readonly kind: 'x-leads-onset' }
  | { readonly kind: 'x-leads-onset-2' }
  | { readonly kind: 'x-lags-onset' }
  | { readonly kind: 'co-onset' }
  | { readonly kind: 'x-peak-earlier' }
  | { readonly kind: 'x-peak-earlier-2' }
  | { readonly kind: 'x-peak-later' }
  | { readonly kind: 'x-peak-higher' }
  | { readonly kind: 'x-lead-corr' }
  | { readonly kind: 'x-lead-corr-hi' }
  | { readonly kind: 'x-trail-corr' }
  | { readonly kind: 'x-lag-pos' }
  | { readonly kind: 'x-lag-pos-2' }
  | { readonly kind: 'lead-excess-pos' }
  | { readonly kind: 'lead-excess-hi' }
  | { readonly kind: 'corr-hi' };

/** The median of a non-empty array. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  }
  return sorted[mid] as number;
}

/** Fold one raw series into the bin sums and counts (567's survival and baseline rules). */
function accumulateSeries(
  series: RawSeries,
  injectTimeMs: number,
  sums: number[],
  counts: number[],
): void {
  const pre: number[] = [];
  const post: { readonly t: number; readonly v: number }[] = [];
  const postEnd = injectTimeMs + POST_BINS * GRID_STEP_MS;
  for (let index = 0; index < series.timestamps.length; index += 1) {
    const t = series.timestamps[index] as number;
    const v = series.values[index] as number;
    if (t < injectTimeMs) pre.push(v);
    else if (t < postEnd) post.push({ t, v });
  }
  if (pre.length < MIN_PRE_SAMPLES || post.length < MIN_POST_SAMPLES) return;
  const mu = median(pre);
  const mad = median(pre.map((v) => Math.abs(v - mu)));
  let scale = MAD_SCALE * mad;
  if (scale <= 0) {
    const mean = pre.reduce((sum, v) => sum + v, 0) / pre.length;
    scale = Math.sqrt(pre.reduce((sum, v) => sum + (v - mean) ** 2, 0) / pre.length);
    if (scale <= 0) scale = Math.max(FLAT_SCALE_FRACTION * Math.abs(mu), 1e-9);
  }
  for (const entry of post) {
    const bin = Math.floor((entry.t - injectTimeMs) / GRID_STEP_MS) as number;
    sums[bin] = (sums[bin] as number) + Math.abs(entry.v - mu) / scale;
    counts[bin] = (counts[bin] as number) + 1;
  }
}

/**
 * Build one service's 48-bin signal from its raw series.
 *
 * @param seriesList - The service's raw series (timestamps already resolved by the parser).
 * @param injectTimeMs - The case's injection timestamp.
 * @returns The signal: per-bin mean absolute baseline z, or `null` where no sample fell.
 */
export function serviceSignal(
  seriesList: readonly RawSeries[],
  injectTimeMs: number,
): ServiceSignal {
  const sums = new Array<number>(POST_BINS).fill(0);
  const counts = new Array<number>(POST_BINS).fill(0);
  for (const series of seriesList) accumulateSeries(series, injectTimeMs, sums, counts);
  const bins: (number | null)[] = [];
  for (let k = 0; k < POST_BINS; k += 1) {
    const count = counts[k] as number;
    bins.push(count > 0 ? (sums[k] as number) / count : null);
  }
  return { bins };
}

/** Build every service's signal for one parsed case. */
export function summariseCaseSignals(
  metrics: Readonly<Record<string, readonly RawSeries[]>>,
  injectTimeMs: number,
): ReadonlyMap<string, ServiceSignal> {
  const signals = new Map<string, ServiceSignal>();
  for (const [service, seriesList] of Object.entries(metrics)) {
    signals.set(service, serviceSignal(seriesList, injectTimeMs));
  }
  return signals;
}

/** The first bin of two consecutive bins at or above the anomaly threshold, or `null`. */
export function onsetOf(signal: ServiceSignal): number | null {
  for (let k = 0; k <= POST_BINS - ONSET_CONSECUTIVE; k += 1) {
    const a = signal.bins[k] as number | null;
    const b = signal.bins[k + 1] as number | null;
    if (a !== null && b !== null && a >= ANOMALY_Z && b >= ANOMALY_Z) return k;
  }
  return null;
}

/** The earliest bin attaining a signal's maximum, or `null` when no bin is defined. */
function peakOf(signal: ServiceSignal): SignalPeak | null {
  let bestBin: number | null = null;
  let bestVal: number | null = null;
  for (let k = 0; k < POST_BINS; k += 1) {
    const v = signal.bins[k] as number | null;
    if (v === null) continue;
    if (bestVal === null || v > bestVal) {
      bestBin = k;
      bestVal = v;
    }
  }
  return bestVal === null ? null : { bin: bestBin as number, value: bestVal };
}

/** Pearson correlation of `(x[k], h[k + lag])` over defined overlapping bins, or `null`. */
function corrAt(x: ServiceSignal, h: ServiceSignal, lag: number): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let k = 0; k < POST_BINS; k += 1) {
    const j = k + lag;
    if (j < 0 || j >= POST_BINS) continue;
    const a = x.bins[k] as number | null;
    const b = h.bins[j] as number | null;
    if (a === null || b === null) continue;
    xs.push(a);
    ys.push(b);
  }
  const n = xs.length;
  if (n < MIN_LAG_PAIRS) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i += 1) {
    mx += xs[i] as number;
    my += ys[i] as number;
  }
  mx /= n;
  my /= n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx <= 0 || vy <= 0) return null;
  return cov / Math.sqrt(vx * vy);
}

/**
 * Compute the pairwise features of one switch `head → x`.
 *
 * @param head - The head's signal.
 * @param x - The candidate's signal.
 * @returns Onsets, peaks, best lag and its correlation, lead/trail maxima and lead excess.
 */
export function pairFeatures(head: ServiceSignal, x: ServiceSignal): PairFeatures {
  const peakH = peakOf(head);
  const peakX = peakOf(x);
  let bestLag: number | null = null;
  let bestCorr: number | null = null;
  let leadCorrMax: number | null = null;
  let trailCorrMax: number | null = null;
  for (let lag = -LAG_BINS; lag <= LAG_BINS; lag += 1) {
    const corr = corrAt(x, head, lag);
    if (corr === null) continue;
    if (bestCorr === null || corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
    if (lag > 0 && (leadCorrMax === null || corr > leadCorrMax)) leadCorrMax = corr;
    if (lag < 0 && (trailCorrMax === null || corr > trailCorrMax)) trailCorrMax = corr;
  }
  const leadExcess =
    leadCorrMax !== null && trailCorrMax !== null ? leadCorrMax - trailCorrMax : null;
  return {
    onsetX: onsetOf(x),
    onsetH: onsetOf(head),
    peakBinX: peakX === null ? null : peakX.bin,
    peakBinH: peakH === null ? null : peakH.bin,
    peakValX: peakX === null ? null : peakX.value,
    peakValH: peakH === null ? null : peakH.value,
    bestLag,
    bestCorr,
    leadCorrMax,
    trailCorrMax,
    leadExcess,
  };
}

/** Pair every joined case with the signals of its head and alternatives. */
export function prepareDynamicsCases(
  cases: readonly ReadbackCase[],
  signalsByDatapack: ReadonlyMap<string, ReadonlyMap<string, ServiceSignal>>,
): readonly PreparedDynamicsCase[] {
  return cases.map((one) => {
    const signals = signalsByDatapack.get(one.datapack);
    if (signals === undefined) {
      throw new Error(`dynamics screen: missing signals for ${one.datapack}`);
    }
    const head = one.candidates[0] as CandidateFingerprint;
    const headSignal = signals.get(head.service);
    if (headSignal === undefined) {
      throw new Error(`dynamics screen: missing signal for head ${head.service}`);
    }
    const accepted = new Set(one.accepted);
    const alternatives = one.candidates.slice(1).map((candidate) => {
      const altSignal = signals.get(candidate.service);
      if (altSignal === undefined) {
        throw new Error(`dynamics screen: missing signal for candidate ${candidate.service}`);
      }
      return { candidate, features: pairFeatures(headSignal, altSignal) };
    });
    return {
      datapack: one.datapack,
      head,
      headAccepted: accepted.has(head.service),
      accepted,
      alternatives,
    };
  });
}

/** The fixed 18-literal grid in the pre-registered order. */
export function dynamicsLiteralGrid(): readonly DynamicsLiteral[] {
  return [
    { kind: 'x-anomalous' },
    { kind: 'x-quiet' },
    { kind: 'x-leads-onset' },
    { kind: 'x-leads-onset-2' },
    { kind: 'x-lags-onset' },
    { kind: 'co-onset' },
    { kind: 'x-peak-earlier' },
    { kind: 'x-peak-earlier-2' },
    { kind: 'x-peak-later' },
    { kind: 'x-peak-higher' },
    { kind: 'x-lead-corr' },
    { kind: 'x-lead-corr-hi' },
    { kind: 'x-trail-corr' },
    { kind: 'x-lag-pos' },
    { kind: 'x-lag-pos-2' },
    { kind: 'lead-excess-pos' },
    { kind: 'lead-excess-hi' },
    { kind: 'corr-hi' },
  ];
}

/** The pre-registered label of one literal. */
export function dynamicsLiteralLabel(spec: DynamicsLiteral): string {
  return spec.kind;
}

/**
 * Evaluate one literal on a switch's pair features.
 *
 * @param spec - The literal.
 * @param pair - The switch's pairwise features.
 * @returns Whether the literal holds.
 */
export function literalHolds(spec: DynamicsLiteral, pair: PairFeatures): boolean {
  switch (spec.kind) {
    case 'x-anomalous':
      return pair.onsetX !== null;
    case 'x-quiet':
      return pair.onsetX === null;
    case 'x-leads-onset':
      return pair.onsetX !== null && pair.onsetH !== null && pair.onsetX < pair.onsetH;
    case 'x-leads-onset-2':
      return pair.onsetX !== null && pair.onsetH !== null && pair.onsetX <= pair.onsetH - 2;
    case 'x-lags-onset':
      return pair.onsetX !== null && pair.onsetH !== null && pair.onsetX > pair.onsetH;
    case 'co-onset':
      return (
        pair.onsetX !== null && pair.onsetH !== null && Math.abs(pair.onsetX - pair.onsetH) <= 1
      );
    case 'x-peak-earlier':
      return pair.peakBinX !== null && pair.peakBinH !== null && pair.peakBinX < pair.peakBinH;
    case 'x-peak-earlier-2':
      return pair.peakBinX !== null && pair.peakBinH !== null && pair.peakBinX <= pair.peakBinH - 2;
    case 'x-peak-later':
      return pair.peakBinX !== null && pair.peakBinH !== null && pair.peakBinX > pair.peakBinH;
    case 'x-peak-higher':
      return pair.peakValX !== null && pair.peakValH !== null && pair.peakValX > pair.peakValH;
    case 'x-lead-corr':
      return pair.leadCorrMax !== null && pair.leadCorrMax >= 0.5;
    case 'x-lead-corr-hi':
      return pair.leadCorrMax !== null && pair.leadCorrMax >= 0.8;
    case 'x-trail-corr':
      return pair.trailCorrMax !== null && pair.trailCorrMax >= 0.5;
    case 'x-lag-pos':
      return pair.bestLag !== null && pair.bestLag >= 1;
    case 'x-lag-pos-2':
      return pair.bestLag !== null && pair.bestLag >= 2;
    case 'lead-excess-pos':
      return pair.leadExcess !== null && pair.leadExcess >= 0.2;
    case 'lead-excess-hi':
      return pair.leadExcess !== null && pair.leadExcess >= 0.5;
    case 'corr-hi':
      return pair.bestCorr !== null && pair.bestCorr >= 0.6;
  }
}

function rowFor(
  prepared: readonly PreparedDynamicsCase[],
  label: string,
  holds: (alternative: PreparedDynamicsAlternative) => boolean,
): DiscriminatorRow {
  let admitted = 0;
  let admittedHits = 0;
  let ceiling = 0;
  let repairs = 0;
  let breaks = 0;
  for (const one of prepared) {
    let fired = false;
    let landed = false;
    for (const alternative of one.alternatives) {
      if (!holds(alternative)) continue;
      fired = true;
      if (one.accepted.has(alternative.candidate.service)) landed = true;
    }
    if (!fired) continue;
    admitted += 1;
    if (one.headAccepted) admittedHits += 1;
    if (landed) ceiling += 1;
    if (!one.headAccepted && landed) repairs += 1;
    if (one.headAccepted && !landed) breaks += 1;
  }
  return {
    first: label,
    second: label,
    label,
    admitted,
    admittedHits,
    admittedMisses: admitted - admittedHits,
    ceiling,
    repairs,
    breaks,
    breakEvenPrecision: admitted === 0 ? null : admittedHits / admitted,
    ceilingPrecision: admitted === 0 ? null : ceiling / admitted,
    ceilingNet: repairs - breaks,
  };
}

/** Evaluate one literal as a diagnostic row. */
export function singleRow(
  prepared: readonly PreparedDynamicsCase[],
  spec: DynamicsLiteral,
): DiscriminatorRow {
  const label = dynamicsLiteralLabel(spec);
  return rowFor(prepared, label, (alternative) => literalHolds(spec, alternative.features));
}

/** Evaluate one conjunction `first && second` over the prepared panel. */
export function conjunctionRow(
  prepared: readonly PreparedDynamicsCase[],
  first: DynamicsLiteral,
  second: DynamicsLiteral,
): DiscriminatorRow {
  const firstLabel = dynamicsLiteralLabel(first);
  const secondLabel = dynamicsLiteralLabel(second);
  return rowFor(prepared, `${firstLabel} && ${secondLabel}`, (alternative) => {
    return literalHolds(first, alternative.features) && literalHolds(second, alternative.features);
  });
}

/**
 * Screen the panel with every unordered pair of distinct literals, in grid order.
 *
 * @param prepared - Prepared dynamics cases.
 * @param literals - Literal grid; defaults to the 18 pre-registered literals.
 * @returns One row per conjunction (`n × (n − 1) / 2`).
 */
export function dynamicsScreen(
  prepared: readonly PreparedDynamicsCase[],
  literals: readonly DynamicsLiteral[] = dynamicsLiteralGrid(),
): readonly DiscriminatorRow[] {
  const labels = literals.map((literal) => dynamicsLiteralLabel(literal));
  const rows: DiscriminatorRow[] = [];
  for (let first = 0; first < literals.length; first += 1) {
    for (let second = first + 1; second < literals.length; second += 1) {
      rows.push(
        rowFor(prepared, `${labels[first] as string} && ${labels[second] as string}`, (alt) => {
          return (
            literalHolds(literals[first] as DynamicsLiteral, alt.features) &&
            literalHolds(literals[second] as DynamicsLiteral, alt.features)
          );
        }),
      );
    }
  }
  return rows;
}
