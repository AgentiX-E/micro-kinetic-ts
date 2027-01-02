/**
 * The per-channel level rise — the statistic the deduction's `channel` precedence reads.
 *
 * ## What the tests pin
 *
 * The table is the ONLY reading of "how much did this service rise on this channel" the guard compares.
 * Every refusal below is part of the definition rather than a defensive branch: an unplaceable boundary, a
 * thin side, and a non-positive baseline are ABSENCES, and an absence has to stay absent so the guard keeps
 * the shipped charge instead of treating "not measured" as "measured zero".
 */

import { describe, expect, it } from 'vitest';

import type { MetricMap, TimeSeries } from '../../../core/index.js';
import {
  DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
  channelLevelRise,
  computeChannelRises,
  type ChannelRiseTable,
} from '../../causal/channel-rises.js';

/** The injection boundary every fixture shares; samples at or above it are the post side. */
const T0 = 1_000;

/**
 * A series with explicit timestamps and values.
 *
 * @param label - The channel label.
 * @param timestamps - The sample timestamps, aligned with `values`.
 * @param values - The sample values.
 */
function at(label: string, timestamps: readonly number[], values: readonly number[]): TimeSeries {
  return { label, timestamps, values: Float64Array.from(values), unit: '' };
}

/** Timestamps for `preCount` samples before the boundary and `postCount` at or after it. */
function stamps(preCount: number, postCount: number): number[] {
  const out: number[] = [];
  for (let i = preCount; i > 0; i--) out.push(T0 - i);
  for (let i = 0; i < postCount; i++) out.push(T0 + i);
  return out;
}

describe('channelLevelRise — one series across the injection boundary', () => {
  it('reads the post median over the pre median on the samples each side of the boundary', () => {
    // pre [1, 1, 1, 1], post [2, 2, 2, 2] → 2.
    expect(channelLevelRise(at('latency_p99', stamps(4, 4), [1, 1, 1, 1, 2, 2, 2, 2]), T0)).toBe(2);
  });

  it('uses the MEDIAN on each side, so one spike cannot drive the ratio', () => {
    // pre [1, 1, 1, 1000] → 1; post [2, 2, 2, 10_000] → 2.
    expect(
      channelLevelRise(at('latency_p99', stamps(4, 4), [1, 1, 1, 1000, 2, 2, 2, 10_000]), T0),
    ).toBe(2);
  });

  it('treats a sample AT the anchor as post-injection, matching the graph builder', () => {
    // Five pre samples and the anchor itself: `timestamps[i] < injectTimeMs` is false at the last index.
    const ts = at('cpu', [T0 - 5, T0 - 4, T0 - 3, T0 - 2, T0 - 1, T0], [1, 1, 1, 1, 1, 4]);
    // The post side has a single sample, below the default floor.
    expect(channelLevelRise(ts, T0)).toBeUndefined();
    // With a floor of one the single post sample is the post median: 4.
    expect(channelLevelRise(ts, T0, 1)).toBe(4);
  });

  it('refuses a side thinner than the sample floor instead of reading a rise off it', () => {
    // Two pre samples, four post: below the default three.
    const ts = at('cpu', stamps(2, 4), [1, 1, 2, 2, 2, 2]);
    expect(DEFAULT_CHANNEL_RISE_MIN_SAMPLES).toBe(3);
    expect(channelLevelRise(ts, T0)).toBeUndefined();
    expect(channelLevelRise(ts, T0, 2)).toBe(2);
  });

  it('refuses a non-positive baseline median, because the ratio would not be a finite number', () => {
    expect(channelLevelRise(at('cpu', stamps(3, 3), [0, 0, 0, 2, 2, 2]), T0)).toBeUndefined();
    expect(channelLevelRise(at('cpu', stamps(3, 3), [-1, -1, -1, 2, 2, 2]), T0)).toBeUndefined();
  });

  it('skips non-finite samples rather than letting one NaN poison the median', () => {
    const withNaN = at(
      'cpu',
      [T0 - 4, T0 - 3, T0 - 2, T0 - 1, T0, T0 + 1, T0 + 2, T0 + 3],
      [1, Number.NaN, 1, 1, 2, 2, Number.POSITIVE_INFINITY, 2],
    );
    expect(channelLevelRise(withNaN, T0)).toBe(2);
  });

  it('refuses a ratio that overflows to infinity', () => {
    // Ratio 1e300 / 1e-300 = Infinity.
    const huge = at('cpu', stamps(3, 3), [1e-300, 1e-300, 1e-300, 1e300, 1e300, 1e300]);
    expect(channelLevelRise(huge, T0)).toBeUndefined();
  });

  it('refuses an anchor that is not a positive finite number', () => {
    const ts = at('cpu', stamps(3, 3), [1, 1, 1, 2, 2, 2]);
    expect(channelLevelRise(ts, 0)).toBeUndefined();
    expect(channelLevelRise(ts, -5)).toBeUndefined();
    expect(channelLevelRise(ts, Number.NaN)).toBeUndefined();
    expect(channelLevelRise(ts, Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe('computeChannelRises — the per-service table', () => {
  it('maps every measurable service and channel and drops the channels that could not be measured', () => {
    const metrics: MetricMap = new Map([
      [
        'a',
        [
          at('latency_p99', stamps(3, 3), [1, 1, 1, 4, 4, 4]),
          // Two pre samples, four post: below the default floor, so this channel is refused while
          // `latency_p99` of the same service survives.
          at('cpu', stamps(2, 4), [1, 1, 2, 2, 2, 2]),
        ],
      ],
      // A service with no measurable channel at all is absent from the table, not an empty entry.
      ['b', [at('cpu', [T0, T0 + 1, T0 + 2], [1, 2, 3])]],
      ['c', [at('mem', stamps(3, 3), [2, 2, 2, 6, 6, 6])]],
    ]);
    const table: ChannelRiseTable = computeChannelRises(metrics, T0);
    expect([...table.keys()].sort()).toEqual(['a', 'c']);
    expect(table.get('a')?.get('latency_p99')).toBe(4);
    expect(table.get('a')?.has('cpu')).toBe(false);
    expect(table.get('c')?.get('mem')).toBe(3);
  });

  it('keeps the FIRST reading of a duplicated label, so the table cannot depend on emission order', () => {
    const metrics: MetricMap = new Map([
      [
        'a',
        [at('cpu', stamps(3, 3), [1, 1, 1, 4, 4, 4]), at('cpu', stamps(3, 3), [1, 1, 1, 9, 9, 9])],
      ],
    ]);
    expect(computeChannelRises(metrics, T0).get('a')?.get('cpu')).toBe(4);
  });

  it('is empty when the boundary cannot be placed, whatever the telemetry says', () => {
    const metrics: MetricMap = new Map([['a', [at('cpu', stamps(3, 3), [1, 1, 1, 4, 4, 4])]]]);
    expect(computeChannelRises(metrics, 0).size).toBe(0);
    expect(computeChannelRises(metrics, Number.NaN).size).toBe(0);
    expect(computeChannelRises(metrics, -1).size).toBe(0);
  });

  it('honours an explicit sample floor', () => {
    const metrics: MetricMap = new Map([['a', [at('cpu', stamps(2, 2), [1, 1, 4, 4])]]]);
    expect(computeChannelRises(metrics, T0).size).toBe(0);
    expect(computeChannelRises(metrics, T0, 2).get('a')?.get('cpu')).toBe(4);
  });
});
