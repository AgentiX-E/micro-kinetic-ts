/**
 * The FSE'26 fault-propagation taxonomy (Type I / II / III) over the timeline of one case.
 *
 * ## Why this module exists (`docs-repository:the pre-registration record)
 *
 * A previous revision audits the 22 remaining FSE'26 misses for an implementation or design defect. Beside
 * the arithmetic audit, the pre-registration fixes a descriptive classification of each miss against
 * the fault-propagation taxonomy of Fang et al. (FSE 2026, arXiv:2510.04711): a service shows a
 * PRONOUNCED symptom when a fault-relevant channel in the fault window exceeds twice its mean in the
 * preceding normal window; **Type I** is pronounced symptoms only in the injected service, **Type II**
 * is no pronounced symptom in any service, and **Type III** is symptoms stronger outside the injected
 * service (symptom drift). The paper reports Type I 0.68 / Type II 0.18 / Type III 0.14 over its
 * public 737 cases (Type I + II = 0.86).
 *
 * The operationalisation is fixed here and nowhere else: the pre window is `[t0 - 240 s, t0)`, the
 * fault window is `[t0, t0 + 240 s)`, a channel is a metric series (mean over the window, both
 * windows need at least one sample) or the service's `ERROR`-level log count, and a channel is
 * pronounced when `post > 2 * pre` (a zero pre with a positive post is `+Inf`; zero to zero is 1).
 * The injected set is the case's whole accepted label set, which for an edge-shaped network fault is
 * both endpoints. The outcome is descriptive: it never feeds a score or authorises a gate.
 *
 * @module benchmarks/miss-taxonomy
 */

/** Half-width of each window around the injection, in milliseconds. */
export const SYMPTOM_WINDOW_MS = 240_000;

/** A channel is pronounced when its post-window value exceeds this multiple of its pre-window value. */
export const PRONOUNCED_RATIO = 2;

/**
 * Floor of the bounded classifier, as a fraction of the case's own scale (`docs-repository:the pre-registration record).
 *
 * The 573 ratio returns `+Infinity` for a zero pre-window mean with a positive post-window mean, so
 * a silent service with a tiny blip outscores every measured channel. The bounded ratio adds
 * `f * scale` to both sides, fixing the floor before any measurement (`f = 0.01`): a zero-baseline
 * channel then scores at most `1 + 1/f = 101`, and a rise that is small next to the case scale is
 * damped below the `> 2` threshold.
 */
export const BOUNDED_FLOOR_FRACTION = 0.01;

/**
 * Floor of the per-metric classifier, as a fraction of its own metric's case scale
 * (`docs-repository:the pre-registration record).
 *
 * The 574 floor used one case-wide scale drawn from the largest metric in the case, which drowned
 * every channel measured in smaller units. Here each metric name carries its own scale `S_m` (the
 * largest non-negative post-window mean over every measured series of that name in any service),
 * and the channel floor is `f * S_m` with the same `f = 0.01`. A series without a name shares the
 * empty-name group.
 */
export const PER_METRIC_FLOOR_FRACTION = 0.01;

/** One metric series reduced to what the classification reads: aligned timestamps and values. */
export interface MetricSeriesRow {
  readonly timestamps: readonly number[];
  readonly values: readonly number[];
  /** Metric name shared across services; unnamed series share the empty-name group. */
  readonly metric?: string;
}

/** The compact per-case input the classification reads. */
export interface SymptomCaseInput {
  readonly injectTimeMs: number;
  /** The case's accepted labels, in the corpus's order; the injected set for the taxonomy. */
  readonly accepted: readonly string[];
  readonly metrics: Readonly<Record<string, readonly MetricSeriesRow[]>>;
  /** Per-service timestamps of `ERROR`-level log entries (empty array when the service has none). */
  readonly errorLogTimesByService: Readonly<Record<string, readonly number[]>>;
}

/** One service's strongest symptom channel. */
export interface ServiceSymptom {
  readonly service: string;
  /** Maximum channel ratio; 1 when no channel is pronounced, `+Infinity` for a zero-to-positive channel. */
  readonly score: number;
  /** Channel name that produced the maximum (`metric`, `logs:error`, or `none`). */
  readonly bestChannel: string;
  readonly pronounced: boolean;
}

/** The taxonomy outcome for one case. */
export interface TaxonomyResult {
  readonly type: 'I' | 'II' | 'III';
  readonly services: readonly ServiceSymptom[];
  readonly pronouncedInside: readonly string[];
  readonly pronouncedOutside: readonly string[];
  readonly insideMax: number;
  readonly outsideMax: number;
}

/**
 * Ratio of a post-window mean to its pre-window mean.
 *
 * @param pre - Mean over the pre window.
 * @param post - Mean over the post window.
 * @returns `post / pre` when `pre > 0`; `+Infinity` when `pre <= 0` and `post > 0`; otherwise 1.
 */
export function channelRatio(pre: number, post: number): number {
  if (pre > 0) return post / pre;
  return post > 0 ? Number.POSITIVE_INFINITY : 1;
}

/**
 * Bounded ratio of a post-window value to its pre-window value.
 *
 * Both sides are clamped at zero and shifted by `floor`; a non-positive floor yields 1. With a
 * positive floor the result is finite: `(post + floor) / (pre + floor)` never exceeds
 * `(max post + floor) / floor`, so a zero-baseline channel cannot outscore a measured one by an
 * unbounded factor.
 *
 * @param pre - Pre-window mean (or count).
 * @param post - Post-window mean (or count).
 * @param floor - The additive floor, already scaled for this case.
 * @returns The bounded ratio, or 1 when the floor is non-positive.
 */
export function boundedChannelRatio(pre: number, post: number, floor: number): number {
  if (floor <= 0) return 1;
  return (Math.max(0, post) + floor) / (Math.max(0, pre) + floor);
}

/**
 * Window means of one metric series, or `null` when either window has no sample.
 *
 * The two arrays must be aligned; a length mismatch is refused rather than silently zipped short,
 * because a truncated channel would read as a quiet one.
 *
 * @param series - Timestamps and values of one series.
 * @param injectTimeMs - The injection instant.
 * @param windowMs - Half-width of each window.
 * @returns The pre and post means, or `null` when the series cannot be measured on both sides.
 * @throws Error when timestamps and values differ in length.
 */
export function seriesWindowMeans(
  series: MetricSeriesRow,
  injectTimeMs: number,
  windowMs: number = SYMPTOM_WINDOW_MS,
): { readonly pre: number; readonly post: number } | null {
  if (series.timestamps.length !== series.values.length) {
    throw new Error(
      `metric series has ${series.timestamps.length} timestamps and ${series.values.length} values`,
    );
  }
  let preSum = 0;
  let preCount = 0;
  let postSum = 0;
  let postCount = 0;
  const start = injectTimeMs - windowMs;
  const end = injectTimeMs + windowMs;
  for (let i = 0; i < series.timestamps.length; i += 1) {
    const t = series.timestamps[i]!;
    const v = series.values[i]!;
    if (t >= start && t < injectTimeMs) {
      preSum += v;
      preCount += 1;
    } else if (t >= injectTimeMs && t < end) {
      postSum += v;
      postCount += 1;
    }
  }
  if (preCount === 0 || postCount === 0) return null;
  return { pre: preSum / preCount, post: postSum / postCount };
}

/** Error-log counts of one service in the pre and post windows. */
function errorWindowCounts(
  times: readonly number[],
  injectTimeMs: number,
  windowMs: number = SYMPTOM_WINDOW_MS,
): { readonly pre: number; readonly post: number } {
  let pre = 0;
  let post = 0;
  const start = injectTimeMs - windowMs;
  const end = injectTimeMs + windowMs;
  for (const t of times) {
    if (t >= start && t < injectTimeMs) pre += 1;
    else if (t >= injectTimeMs && t < end) post += 1;
  }
  return { pre, post };
}

/**
 * Ratio of a service's `ERROR`-log count in the post window to its count in the pre window.
 *
 * @param times - Timestamps of the service's `ERROR` entries.
 * @param injectTimeMs - The injection instant.
 * @param windowMs - Half-width of each window.
 * @returns `postCount / preCount` when `preCount > 0`; `+Infinity` when `postCount > 0`; otherwise 1.
 */
export function errorLogRatio(
  times: readonly number[],
  injectTimeMs: number,
  windowMs: number = SYMPTOM_WINDOW_MS,
): number {
  const { pre, post } = errorWindowCounts(times, injectTimeMs, windowMs);
  if (pre > 0) return post / pre;
  return post > 0 ? Number.POSITIVE_INFINITY : 1;
}

/** Aggregate per-service scores into the I / II / III outcome (shared by both classifiers). */
function classifyFromServices(
  services: readonly ServiceSymptom[],
  accepted: ReadonlySet<string>,
): TaxonomyResult {
  const pronouncedInside: string[] = [];
  const pronouncedOutside: string[] = [];
  let insideMax = 1;
  let outsideMax = 1;
  for (const one of services) {
    if (accepted.has(one.service)) {
      if (one.score > insideMax) insideMax = one.score;
      if (one.pronounced) pronouncedInside.push(one.service);
    } else {
      if (one.score > outsideMax) outsideMax = one.score;
      if (one.pronounced) pronouncedOutside.push(one.service);
    }
  }

  let type: 'I' | 'II' | 'III';
  if (pronouncedInside.length === 0 && pronouncedOutside.length === 0) type = 'II';
  else if (pronouncedOutside.length > 0 && outsideMax > insideMax) type = 'III';
  else type = 'I';

  return { type, services, pronouncedInside, pronouncedOutside, insideMax, outsideMax };
}

/** Every service the classification considers: metrics, error logs and the accepted labels. */
function serviceUniverse(input: SymptomCaseInput): string[] {
  const names = new Set<string>(Object.keys(input.metrics));
  for (const service of Object.keys(input.errorLogTimesByService)) names.add(service);
  for (const service of input.accepted) names.add(service);
  return [...names].sort();
}

/**
 * Classify one case against the FSE'26 fault-propagation taxonomy (unbounded ratios, a previous revision).
 *
 * @param input - The case's accepted labels, metrics and error-log timestamps.
 * @returns The class and the per-service symptom scores it was derived from.
 */
export function classifyTaxonomy(input: SymptomCaseInput): TaxonomyResult {
  const accepted = new Set(input.accepted);
  const services: ServiceSymptom[] = [];
  for (const service of serviceUniverse(input)) {
    let best = 1;
    let bestChannel = 'none';
    for (const series of input.metrics[service] ?? []) {
      const means = seriesWindowMeans(series, input.injectTimeMs);
      if (means === null) continue;
      const ratio = channelRatio(means.pre, means.post);
      if (ratio > best) {
        best = ratio;
        bestChannel = 'metric';
      }
    }
    const logRatio = errorLogRatio(input.errorLogTimesByService[service] ?? [], input.injectTimeMs);
    if (logRatio > best) {
      best = logRatio;
      bestChannel = 'logs:error';
    }
    services.push({ service, score: best, bestChannel, pronounced: best > PRONOUNCED_RATIO });
  }
  return classifyFromServices(services, accepted);
}

/**
 * Classify one case with the bounded (floored) channel ratio of a previous revision.
 *
 * Both scales are case-wide constants computed before any score: metric scale `S` is the largest
 * non-negative post-window mean over every measured series, log scale `C` is the largest
 * pre/post window count over every service. Each metric channel adds `floorFraction * S` to both
 * sides; each error-log channel adds `floorFraction * C`. Windows, injected set, channel set and
 * the `> 2` pronounced threshold are unchanged from `classifyTaxonomy`.
 *
 * @param input - The case's accepted labels, metrics and error-log timestamps.
 * @param floorFraction - Floor as a fraction of the case scale (default `BOUNDED_FLOOR_FRACTION`).
 * @returns The class and the bounded per-service symptom scores.
 */
export function classifyTaxonomyBounded(
  input: SymptomCaseInput,
  floorFraction: number = BOUNDED_FLOOR_FRACTION,
): TaxonomyResult {
  const accepted = new Set(input.accepted);
  let metricScale = 0;
  for (const seriesList of Object.values(input.metrics)) {
    for (const series of seriesList) {
      const means = seriesWindowMeans(series, input.injectTimeMs);
      if (means === null) continue;
      metricScale = Math.max(metricScale, Math.max(0, means.post));
    }
  }
  let logScale = 0;
  for (const times of Object.values(input.errorLogTimesByService)) {
    const counts = errorWindowCounts(times, input.injectTimeMs);
    logScale = Math.max(logScale, counts.pre, counts.post);
  }
  const metricFloor = floorFraction * metricScale;
  const logFloor = floorFraction * logScale;

  const services: ServiceSymptom[] = [];
  for (const service of serviceUniverse(input)) {
    let best = 1;
    let bestChannel = 'none';
    for (const series of input.metrics[service] ?? []) {
      const means = seriesWindowMeans(series, input.injectTimeMs);
      if (means === null) continue;
      const ratio = boundedChannelRatio(means.pre, means.post, metricFloor);
      if (ratio > best) {
        best = ratio;
        bestChannel = 'metric';
      }
    }
    const counts = errorWindowCounts(
      input.errorLogTimesByService[service] ?? [],
      input.injectTimeMs,
    );
    const logRatio = boundedChannelRatio(counts.pre, counts.post, logFloor);
    if (logRatio > best) {
      best = logRatio;
      bestChannel = 'logs:error';
    }
    services.push({ service, score: best, bestChannel, pronounced: best > PRONOUNCED_RATIO });
  }
  return classifyFromServices(services, accepted);
}

/** Name shared by series that carry no metric name. */
function metricKeyOf(series: MetricSeriesRow): string {
  return series.metric ?? '';
}

/**
 * Per-metric case scales: for each metric name, the largest non-negative post-window mean over
 * every measured series of that name in any service.
 *
 * @param input - The case's accepted labels, metrics and error-log timestamps.
 * @returns A map from metric name to its scale; names with no measured series are absent.
 */
export function perMetricScales(input: SymptomCaseInput): Map<string, number> {
  const scales = new Map<string, number>();
  for (const seriesList of Object.values(input.metrics)) {
    for (const series of seriesList) {
      const means = seriesWindowMeans(series, input.injectTimeMs);
      if (means === null) continue;
      const key = metricKeyOf(series);
      const value = Math.max(0, means.post);
      const known = scales.get(key);
      if (known === undefined || value > known) scales.set(key, value);
    }
  }
  return scales;
}

/**
 * Classify one case with the per-metric bounded ratio of a previous revision.
 *
 * Each metric channel `(service, metric name m)` is scored with the 574 bounded ratio using its own
 * metric's floor `floorFraction * S_m`; the error-log channel keeps the 573-scale floor of 574.
 * Windows, injected set, channel set, the `> 2` pronounced threshold and the I / II / III rule are
 * unchanged. Every score is finite and at most `1 + 1/floorFraction`, and every per-service score is
 * at least what the 574 case-wide floor produced for the same service.
 *
 * @param input - The case's accepted labels, metrics and error-log timestamps.
 * @param floorFraction - Floor as a fraction of the metric's own scale (default `PER_METRIC_FLOOR_FRACTION`).
 * @returns The class and the per-metric per-service symptom scores.
 */
export function classifyTaxonomyPerMetric(
  input: SymptomCaseInput,
  floorFraction: number = PER_METRIC_FLOOR_FRACTION,
): TaxonomyResult {
  const accepted = new Set(input.accepted);
  const scales = perMetricScales(input);
  let logScale = 0;
  for (const times of Object.values(input.errorLogTimesByService)) {
    const counts = errorWindowCounts(times, input.injectTimeMs);
    logScale = Math.max(logScale, counts.pre, counts.post);
  }
  const logFloor = floorFraction * logScale;

  const services: ServiceSymptom[] = [];
  for (const service of serviceUniverse(input)) {
    let best = 1;
    let bestChannel = 'none';
    for (const series of input.metrics[service] ?? []) {
      const means = seriesWindowMeans(series, input.injectTimeMs);
      if (means === null) continue;
      // Every measured series seeded its metric's scale in perMetricScales.
      const floor = floorFraction * scales.get(metricKeyOf(series))!;
      const ratio = boundedChannelRatio(means.pre, means.post, floor);
      if (ratio > best) {
        best = ratio;
        bestChannel = 'metric';
      }
    }
    const counts = errorWindowCounts(
      input.errorLogTimesByService[service] ?? [],
      input.injectTimeMs,
    );
    const logRatio = boundedChannelRatio(counts.pre, counts.post, logFloor);
    if (logRatio > best) {
      best = logRatio;
      bestChannel = 'logs:error';
    }
    services.push({ service, score: best, bestChannel, pronounced: best > PRONOUNCED_RATIO });
  }
  return classifyFromServices(services, accepted);
}
