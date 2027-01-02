import { describe, expect, it } from 'vitest';

import type { MetricMap, ServiceId, TimeSeries } from '../../../core/index.js';

import {
  ERROR_CONTAINMENT_RISE,
  applyErrorContainment,
  computeErrorRateRises,
  isErrorRateSeriesLabel,
} from '../../pruning/error-containment.js';

/** A metric series with the given label, timestamps, and values. */
function series(label: string, timestamps: number[], values: number[]): TimeSeries {
  return { label, timestamps, values: Float64Array.from(values), unit: 'count' };
}

/** Build a metric map from per-service series lists. */
function metricsOf(entries: Record<string, TimeSeries[]>): MetricMap {
  return new Map(Object.entries(entries).map(([id, list]) => [id as ServiceId, list]));
}

describe('isErrorRateSeriesLabel', () => {
  it('admits the FSE error_rate family and the bare RCAEval error label', () => {
    expect(isErrorRateSeriesLabel('http.response.error_rate')).toBe(true);
    expect(isErrorRateSeriesLabel('HTTP.RESPONSE.ERROR_RATE')).toBe(true);
    expect(isErrorRateSeriesLabel(' error ')).toBe(true);
    expect(isErrorRateSeriesLabel('error')).toBe(true);
  });

  it('refuses labels that are not error-rate series', () => {
    expect(isErrorRateSeriesLabel('http.server.request.duration')).toBe(false);
    expect(isErrorRateSeriesLabel('error_count_total')).toBe(false);
    expect(isErrorRateSeriesLabel('')).toBe(false);
  });
});

describe('computeErrorRateRises', () => {
  const inject = 100;

  it('returns an empty map when the injection boundary is not positive', () => {
    const metrics = metricsOf({ a: [series('http.response.error_rate', [0, 200], [0, 5])] });
    expect(computeErrorRateRises(metrics, 0).size).toBe(0);
    expect(computeErrorRateRises(metrics, -10).size).toBe(0);
  });

  it('measures post minus pre mean over the finite samples on each side', () => {
    const metrics = metricsOf({
      a: [series('http.response.error_rate', [0, 50, 100, 200], [0, 2, 10, 20])],
    });
    const rises = computeErrorRateRises(metrics, inject);
    // pre mean (0 + 2) / 2 = 1; post mean (10 + 20) / 2 = 15; rise = 14.
    expect(rises.get('a' as ServiceId)).toBeCloseTo(14, 10);
  });

  it('refuses a side with no finite sample and ignores non-finite values', () => {
    const metrics = metricsOf({
      preOnly: [series('http.response.error_rate', [0, 50, 100], [1, 2, Number.NaN])],
      postOnly: [series('http.response.error_rate', [100, 200], [3, 4])],
    });
    const rises = computeErrorRateRises(metrics, inject);
    expect(rises.has('preOnly' as ServiceId)).toBe(false);
    expect(rises.has('postOnly' as ServiceId)).toBe(false);
  });

  it('keeps a negative rise and takes the maximum over several error-rate series', () => {
    const metrics = metricsOf({
      negative: [series('http.response.error_rate', [0, 100], [9, 4])],
      multi: [
        series('http.response.error_rate', [0, 100], [1, 2]),
        series('error', [0, 100], [0, 3]),
        series('http.server.request.duration', [0, 100], [0, 1000]),
      ],
    });
    const rises = computeErrorRateRises(metrics, inject);
    expect(rises.get('negative' as ServiceId)).toBeCloseTo(-5, 10);
    // The duration series is not an error channel and cannot contribute; the max of 1 and 3 wins.
    expect(rises.get('multi' as ServiceId)).toBeCloseTo(3, 10);
  });

  it('skips services with no error-rate channel', () => {
    const metrics = metricsOf({
      plain: [series('http.server.request.duration', [0, 100], [1, 5])],
    });
    expect(computeErrorRateRises(metrics, inject).size).toBe(0);
  });
});

describe('applyErrorContainment', () => {
  const inject = 100;
  const edgeKey = (caller: string, callee: string): string => `${caller}\u0000${callee}`;

  it('swaps an adjacent caller/callee pair when both error rates rose and the edge has no novel shapes', () => {
    const ranking = [{ service: 'caller' as ServiceId }, { service: 'callee' as ServiceId }];
    const failingEdges = new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 0 }]]);
    const errorRises = new Map<ServiceId, number>([
      ['caller' as ServiceId, 3],
      ['callee' as ServiceId, 2],
    ]);
    const ordered = applyErrorContainment({ ranking, failingEdges, errorRises });
    expect(ordered.map((entry) => entry.service)).toEqual(['callee', 'caller']);
  });

  it('refuses an edge that carried any novel request shape', () => {
    const ranking = [{ service: 'caller' as ServiceId }, { service: 'callee' as ServiceId }];
    const failingEdges = new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 1 }]]);
    const errorRises = new Map<ServiceId, number>([
      ['caller' as ServiceId, 3],
      ['callee' as ServiceId, 2],
    ]);
    const ordered = applyErrorContainment({ ranking, failingEdges, errorRises });
    expect(ordered.map((entry) => entry.service)).toEqual(['caller', 'callee']);
  });

  it('refuses a non-positive edge rise and an edge missing from the record', () => {
    const ranking = [{ service: 'caller' as ServiceId }, { service: 'callee' as ServiceId }];
    const errorRises = new Map<ServiceId, number>([
      ['caller' as ServiceId, 3],
      ['callee' as ServiceId, 2],
    ]);
    const zeroRise = new Map([[edgeKey('caller', 'callee'), { rise: 0, novel: 0 }]]);
    expect(
      applyErrorContainment({ ranking, failingEdges: zeroRise, errorRises }).map((e) => e.service),
    ).toEqual(['caller', 'callee']);
    expect(
      applyErrorContainment({ ranking, failingEdges: new Map(), errorRises }).map((e) => e.service),
    ).toEqual(['caller', 'callee']);
  });

  it('refuses when either end is unmeasured or below the floor', () => {
    const ranking = [{ service: 'caller' as ServiceId }, { service: 'callee' as ServiceId }];
    const failingEdges = new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 0 }]]);
    const callerLow = new Map<ServiceId, number>([
      ['caller' as ServiceId, ERROR_CONTAINMENT_RISE - 0.01],
      ['callee' as ServiceId, 2],
    ]);
    const calleeLow = new Map<ServiceId, number>([
      ['caller' as ServiceId, 2],
      ['callee' as ServiceId, ERROR_CONTAINMENT_RISE - 0.01],
    ]);
    const missing = new Map<ServiceId, number>([['caller' as ServiceId, 2]]);
    for (const errorRises of [callerLow, calleeLow, missing]) {
      expect(
        applyErrorContainment({ ranking, failingEdges, errorRises }).map((e) => e.service),
      ).toEqual(['caller', 'callee']);
    }
  });

  it('admits a rise exactly at the floor and honours an explicit override', () => {
    const ranking = [{ service: 'caller' as ServiceId }, { service: 'callee' as ServiceId }];
    const failingEdges = new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 0 }]]);
    const errorRises = new Map<ServiceId, number>([
      ['caller' as ServiceId, ERROR_CONTAINMENT_RISE],
      ['callee' as ServiceId, ERROR_CONTAINMENT_RISE],
    ]);
    expect(
      applyErrorContainment({ ranking, failingEdges, errorRises }).map((e) => e.service),
    ).toEqual(['callee', 'caller']);
    expect(
      applyErrorContainment({ ranking, failingEdges, errorRises, riseFloor: 1 }).map(
        (e) => e.service,
      ),
    ).toEqual(['caller', 'callee']);
  });

  it('leaves the order alone when the only edge runs from lower to upper, or is non-adjacent', () => {
    const reversedRanking = [
      { service: 'callee' as ServiceId },
      { service: 'caller' as ServiceId },
    ];
    const reversedEdges = new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 0 }]]);
    const errorRises = new Map<ServiceId, number>([
      ['caller' as ServiceId, 3],
      ['callee' as ServiceId, 2],
    ]);
    expect(
      applyErrorContainment({
        ranking: reversedRanking,
        failingEdges: reversedEdges,
        errorRises,
      }).map((e) => e.service),
    ).toEqual(['callee', 'caller']);

    const wideRanking = [
      { service: 'caller' as ServiceId },
      { service: 'middle' as ServiceId },
      { service: 'callee' as ServiceId },
    ];
    expect(
      applyErrorContainment({
        ranking: wideRanking,
        failingEdges: new Map([[edgeKey('caller', 'callee'), { rise: 5, novel: 0 }]]),
        errorRises,
      }).map((e) => e.service),
    ).toEqual(['caller', 'middle', 'callee']);
  });

  it('does not revisit a swapped pair: one forward sweep only', () => {
    const ranking = [
      { service: 'a' as ServiceId },
      { service: 'b' as ServiceId },
      { service: 'c' as ServiceId },
    ];
    const failingEdges = new Map([
      [edgeKey('a', 'b'), { rise: 1, novel: 0 }],
      [edgeKey('b', 'c'), { rise: 1, novel: 0 }],
    ]);
    const errorRises = new Map<ServiceId, number>([
      ['a' as ServiceId, 2],
      ['b' as ServiceId, 2],
      ['c' as ServiceId, 2],
    ]);
    // a/b swap to [b, a, c]; index 1 then compares a/c, for which no edge exists; b is not re-compared
    // against a's new position, so a single sweep moves each pair at most once.
    const ordered = applyErrorContainment({ ranking, failingEdges, errorRises });
    expect(ordered.map((e) => e.service)).toEqual(['b', 'a', 'c']);
    expect(inject).toBe(100);
  });
});
