/**
 * The FSE'26 fault-propagation taxonomy (Type I / II / III) over the timeline of one case.
 *
 * ## Why this module exists (`docs-repository:PREREGISTRATION_573.md`)
 *
 * Iteration 573 audits the 22 remaining FSE'26 misses for an implementation or design defect. Beside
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

/** One metric series reduced to what the classification reads: aligned timestamps and values. */
export interface MetricSeriesRow {
  readonly timestamps: readonly number[];
  readonly values: readonly number[];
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
  /** Channel name that produced the maximum (`metric:<name>`, `logs:error`, or `none`). */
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
  let preCount = 0;
  let postCount = 0;
  const start = injectTimeMs - windowMs;
  const end = injectTimeMs + windowMs;
  for (const t of times) {
    if (t >= start && t < injectTimeMs) preCount += 1;
    else if (t >= injectTimeMs && t < end) postCount += 1;
  }
  if (preCount > 0) return postCount / preCount;
  return postCount > 0 ? Number.POSITIVE_INFINITY : 1;
}

/**
 * Classify one case against the FSE'26 fault-propagation taxonomy.
 *
 * @param input - The case's accepted labels, metrics and error-log timestamps.
 * @returns The class and the per-service symptom scores it was derived from.
 */
export function classifyTaxonomy(input: SymptomCaseInput): TaxonomyResult {
  const accepted = new Set(input.accepted);
  const serviceNames = new Set<string>(Object.keys(input.metrics));
  for (const service of Object.keys(input.errorLogTimesByService)) serviceNames.add(service);
  for (const service of input.accepted) serviceNames.add(service);

  const services: ServiceSymptom[] = [];
  for (const service of [...serviceNames].sort()) {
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
