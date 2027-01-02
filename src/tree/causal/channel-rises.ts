/**
 * Per-channel level rises — the post-injection median over the pre-injection median, for every metric a
 * service reports.
 *
 * ## Why this lives beside the deduction rather than inside it
 *
 * The topological deduction compares two nodes (a caller and a callee) through `anomaly`, and a node's
 * anomaly is a MAXIMUM over its channels. The two maxima a charge compares therefore need not be the same
 * channel, nor even the same order statistic — `micro-kinetic-ts-docs/closed-axes-register.md` §415 measured that on all six
 * of the corpus's charged truths the caller rose on one channel and the callee on another. A guard that asks
 * "did the callee rise on the channel the caller rose on" needs the rises themselves, per service and per
 * label, and that is a property of the CASE's telemetry rather than of the operator's arithmetic.
 *
 * The statistic is deliberately the LEVEL rise and not the engine's `riseRatio` (which is measured against
 * the whole-file baseline and the maximum): a level is a median on each side of the injection boundary, the
 * same quantity `micro-kinetic-ts-docs/pool-absence-ledger.md` §11 used to name the tail-versus-body defect, so the guard
 * and the ledger read the same number from the same series.
 *
 * ## The refusals are part of the definition
 *
 * - An unplaceable boundary (`injectTimeMs` not a positive finite number) is an ABSENCE: no ratio can be
 *   taken across a boundary that does not exist, and the table is then empty.
 * - A side with fewer than {@link DEFAULT_CHANNEL_RISE_MIN_SAMPLES} finite samples is an ABSENCE of that
 *   channel, not a rise of zero.
 * - A non-positive pre-injection median cannot be divided into a ratio: the rise would be `Infinity`, which
 *   no threshold could ever clear, so the channel is omitted.
 * - A channel repeated by a service keeps its FIRST reading, so a duplicated label cannot make the table
 *   depend on the order the loader happened to emit.
 *
 * @module tree/causal/channel-rises
 */

import type { MetricMap, ServiceId, TimeSeries } from '../../core/index.js';

/**
 * Per-service, per-channel level rises: `serviceId → metric label → post median / pre median`.
 *
 * A missing service or a missing channel is an absence rather than a rise of zero; see the module header.
 */
export type ChannelRiseTable = ReadonlyMap<ServiceId, ReadonlyMap<string, number>>;

/**
 * Fewest finite samples on EACH side of the injection boundary before a channel's rise is measured.
 *
 * Three, the same floor `measureChannelRises` uses for the loss census
 * (`benchmarks/src/loss-census.ts`), so the ledger and this table refuse the same short series.
 */
export const DEFAULT_CHANNEL_RISE_MIN_SAMPLES = 3;

/** Median of a non-empty list of finite numbers. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * One series' level rise across the injection boundary.
 *
 * @param series - The channel's timestamps and values (aligned, as `TimeSeries` guarantees).
 * @param injectTimeMs - The case's injection anchor; samples strictly before it are the pre side.
 * @param minSamples - The fewest finite samples either side needs before the ratio is defined.
 * @returns The post-over-pre median ratio, or `undefined` where the channel cannot be read: a boundary that
 *   is not a positive finite number, too few finite samples on a side, a non-positive baseline median, or a
 *   ratio that is not finite.
 */
export function channelLevelRise(
  series: Pick<TimeSeries, 'timestamps' | 'values'>,
  injectTimeMs: number,
  minSamples: number = DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
): number | undefined {
  if (!Number.isFinite(injectTimeMs) || injectTimeMs <= 0) return undefined;
  const n = Math.min(series.timestamps.length, series.values.length);
  const pre: number[] = [];
  const post: number[] = [];
  for (let i = 0; i < n; i++) {
    const value = series.values[i]!;
    if (!Number.isFinite(value)) continue;
    (series.timestamps[i]! < injectTimeMs ? pre : post).push(value);
  }
  if (pre.length < minSamples || post.length < minSamples) return undefined;
  const before = median(pre);
  if (!(before > 0)) return undefined;
  const rise = median(post) / before;
  return Number.isFinite(rise) ? rise : undefined;
}

/**
 * The level-rise table for every service and channel in a case.
 *
 * @param metrics - The case's telemetry, keyed by service id.
 * @param injectTimeMs - The case's injection anchor.
 * @param minSamples - The fewest finite samples either side needs before a ratio is defined.
 * @returns `serviceId → label → rise` for every channel that could be measured. An empty map when the
 *   boundary cannot be placed, or when no channel of any service qualified.
 */
export function computeChannelRises(
  metrics: MetricMap,
  injectTimeMs: number,
  minSamples: number = DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
): ChannelRiseTable {
  const table = new Map<ServiceId, ReadonlyMap<string, number>>();
  if (!Number.isFinite(injectTimeMs) || injectTimeMs <= 0) return table;
  for (const [serviceId, series] of metrics) {
    const rises = new Map<string, number>();
    for (const channel of series) {
      // First writer wins, so a corpus that repeats a label cannot make the map depend on the second copy.
      if (rises.has(channel.label)) continue;
      const rise = channelLevelRise(channel, injectTimeMs, minSamples);
      if (rise === undefined) continue;
      rises.set(channel.label, rise);
    }
    if (rises.size > 0) table.set(serviceId, rises);
  }
  return table;
}
