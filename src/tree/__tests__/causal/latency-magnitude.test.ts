/**
 * The latency-magnitude term — the candidate's own `latency-90` level rise, read as a magnitude.
 *
 * ## What the tests pin
 *
 * The statistic is the logarithm of the `latency-90` post-over-pre median ratio, capped so one unbounded
 * series cannot swamp the fusion sum. Every refusal below is part of the definition rather than a defensive
 * branch: an unplaceable boundary, a missing channel, a thin side and a non-positive baseline are ABSENCES
 * (the service is absent from the map and contributes zero on the sparse-map rule) — an absence must stay
 * absent rather than being reported as a measured zero.
 */

import { describe, expect, it } from 'vitest';

import type { MetricMap, TimeSeries } from '../../../core/index.js';
import {
  computeLatencyMagnitudeScores,
  DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  LATENCY_MAGNITUDE_CAP,
  LATENCY_MAGNITUDE_CHANNEL,
} from '../../causal/latency-magnitude.js';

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

/** A `latency-90` series at the boundary with the given constant medians. */
function latency90(pre: number, post: number): TimeSeries {
  const values = [...Array<number>(4).fill(pre), ...Array<number>(4).fill(post)];
  return at(LATENCY_MAGNITUDE_CHANNEL, stamps(4, 4), values);
}

describe('computeLatencyMagnitudeScores — the vocabulary and the shipped weight', () => {
  it('names the channel the term reads and the cap it clamps to', () => {
    expect(LATENCY_MAGNITUDE_CHANNEL).toBe('latency-90');
    expect(LATENCY_MAGNITUDE_CAP).toBe(100);
  });

  it('ships at the enrolled weight 0.2 (a previous revision: 719/735 = 97.82 %)', () => {
    expect(DEFAULT_LATENCY_MAGNITUDE_WEIGHT).toBe(0.2);
  });
});

describe('computeLatencyMagnitudeScores — one service across the injection boundary', () => {
  it('reads the logarithm of the post-over-pre median ratio', () => {
    const scores = computeLatencyMagnitudeScores(new Map([['A', [latency90(1, 5)]]]), T0);
    expect(scores.get('A')).toBeCloseTo(Math.log(5), 12);
  });

  it('uses the MEDIAN on each side, so one spike cannot drive the magnitude', () => {
    // pre [1, 1, 1, 1000] → 1; post [2, 2, 2, 10_000] → 2.
    const series = at(LATENCY_MAGNITUDE_CHANNEL, stamps(4, 4), [1, 1, 1, 1000, 2, 2, 2, 10_000]);
    const scores = computeLatencyMagnitudeScores(new Map([['A', [series]]]), T0);
    expect(scores.get('A')).toBeCloseTo(Math.log(2), 12);
  });

  it('maps a measured collapse to exactly zero', () => {
    // A fall is not evidence of a source, and a negative magnitude would let a quiet node be pushed down by
    // a term whose claim is about rises.
    const scores = computeLatencyMagnitudeScores(new Map([['A', [latency90(10, 2)]]]), T0);
    expect(scores.get('A')).toBe(0);
    const flat = computeLatencyMagnitudeScores(new Map([['A', [latency90(3, 3)]]]), T0);
    expect(flat.get('A')).toBe(0);
  });

  it('clamps the rise at the cap before taking the logarithm', () => {
    const capped = computeLatencyMagnitudeScores(new Map([['A', [latency90(1, 500)]]]), T0);
    expect(capped.get('A')).toBeCloseTo(Math.log(LATENCY_MAGNITUDE_CAP), 12);
    // Exactly at the cap is the same value as past it.
    const atCap = computeLatencyMagnitudeScores(new Map([['A', [latency90(1, 100)]]]), T0);
    expect(atCap.get('A')).toBeCloseTo(Math.log(LATENCY_MAGNITUDE_CAP), 12);
  });

  it('honours an explicit cap, so a caller can tighten or release the clamp', () => {
    const scores = computeLatencyMagnitudeScores(new Map([['A', [latency90(1, 500)]]]), T0, 3, 10);
    expect(scores.get('A')).toBeCloseTo(Math.log(10), 12);
  });

  it('honours an explicit sample floor', () => {
    const twoEach = at(LATENCY_MAGNITUDE_CHANNEL, stamps(2, 2), [1, 1, 4, 4]);
    const metrics: MetricMap = new Map([['A', [twoEach]]]);
    // Two samples a side is below the default floor of three: an ABSENCE, not a magnitude of zero.
    expect(computeLatencyMagnitudeScores(metrics, T0).has('A')).toBe(false);
    expect(computeLatencyMagnitudeScores(metrics, T0, 2).get('A')).toBeCloseTo(Math.log(4), 12);
  });

  it('refuses a service with no latency-90 channel at all', () => {
    const other = at('cpu', stamps(4, 4), [1, 1, 1, 1, 9, 9, 9, 9]);
    const metrics: MetricMap = new Map([['A', [other]]]);
    expect(computeLatencyMagnitudeScores(metrics, T0).size).toBe(0);
  });

  it('refuses a channel whose boundary cannot be measured', () => {
    // Thin pre side, non-positive baseline: both are absences.
    const thin = at(LATENCY_MAGNITUDE_CHANNEL, stamps(2, 4), [1, 1, 2, 2, 2, 2]);
    expect(computeLatencyMagnitudeScores(new Map([['A', [thin]]]), T0).size).toBe(0);
    const zeroBaseline = latency90(0, 5);
    expect(computeLatencyMagnitudeScores(new Map([['A', [zeroBaseline]]]), T0).size).toBe(0);
  });

  it('skips non-finite samples rather than letting one NaN poison the median', () => {
    const series = at(LATENCY_MAGNITUDE_CHANNEL, stamps(4, 4), [
      1,
      1,
      1,
      Number.NaN,
      5,
      5,
      5,
      Number.POSITIVE_INFINITY,
    ]);
    // The finite samples leave pre [1,1,1] and post [5,5,5]: rise 5.
    const scores = computeLatencyMagnitudeScores(new Map([['A', [series]]]), T0);
    expect(scores.get('A')).toBeCloseTo(Math.log(5), 12);
  });

  it('takes the FIRST matching label when a corpus repeats the channel', () => {
    const first = latency90(1, 4);
    const second = latency90(1, 50);
    const scores = computeLatencyMagnitudeScores(new Map([['A', [first, second]]]), T0);
    expect(scores.get('A')).toBeCloseTo(Math.log(4), 12);
  });

  it('reads one service, leaving the others alone', () => {
    const metrics: MetricMap = new Map([
      ['A', [latency90(1, 5)]],
      ['B', [latency90(2, 10)]],
      ['C', [at('cpu', stamps(4, 4), [1, 1, 1, 1, 2, 2, 2, 2])]],
    ]);
    const scores = computeLatencyMagnitudeScores(metrics, T0);
    expect([...scores.keys()].sort()).toEqual(['A', 'B']);
    expect(scores.get('A')).toBeCloseTo(Math.log(5), 12);
    expect(scores.get('B')).toBeCloseTo(Math.log(5), 12);
  });
});

describe('computeLatencyMagnitudeScores — an unplaceable boundary is an absence', () => {
  for (const boundary of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
    it(`returns an empty map for injectTimeMs=${String(boundary)}`, () => {
      const metrics: MetricMap = new Map([['A', [latency90(1, 5)]]]);
      expect(computeLatencyMagnitudeScores(metrics, boundary).size).toBe(0);
    });
  }

  it('returns an empty map for empty telemetry', () => {
    expect(computeLatencyMagnitudeScores(new Map(), T0).size).toBe(0);
  });
});
