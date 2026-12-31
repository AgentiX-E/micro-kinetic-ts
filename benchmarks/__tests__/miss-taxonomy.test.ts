import { describe, expect, it } from 'vitest';

import {
  BOUNDED_FLOOR_FRACTION,
  boundedChannelRatio,
  channelRatio,
  classifyTaxonomy,
  classifyTaxonomyBounded,
  classifyTaxonomyPerMetric,
  errorLogRatio,
  PER_METRIC_FLOOR_FRACTION,
  perMetricScales,
  PRONOUNCED_RATIO,
  seriesWindowMeans,
  SYMPTOM_WINDOW_MS,
  type MetricSeriesRow,
  type SymptomCaseInput,
} from '../src/miss-taxonomy.js';

const T0 = 1_000_000;

function series(pairs: readonly (readonly [number, number])[], metric?: string): MetricSeriesRow {
  const row = { timestamps: pairs.map(([t]) => t), values: pairs.map(([, v]) => v) };
  return metric === undefined ? row : { ...row, metric };
}

function input(
  partial: Partial<SymptomCaseInput> & { accepted: readonly string[] },
): SymptomCaseInput {
  return {
    injectTimeMs: T0,
    metrics: {},
    errorLogTimesByService: {},
    ...partial,
  };
}

describe('miss taxonomy constants', () => {
  it('pins the fixed window and ratio', () => {
    expect(SYMPTOM_WINDOW_MS).toBe(240_000);
    expect(PRONOUNCED_RATIO).toBe(2);
  });
});

describe('channelRatio', () => {
  it('divides when the pre mean is positive', () => {
    expect(channelRatio(2, 5)).toBe(2.5);
    expect(channelRatio(4, 2)).toBe(0.5);
  });

  it('returns +Infinity for a zero pre with a positive post', () => {
    expect(channelRatio(0, 0.1)).toBe(Number.POSITIVE_INFINITY);
    expect(channelRatio(0, Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });

  it('returns 1 for zero to zero and non-positive pre with non-positive post', () => {
    expect(channelRatio(0, 0)).toBe(1);
    expect(channelRatio(-1, 0)).toBe(1);
    expect(channelRatio(-1, -3)).toBe(1);
    expect(channelRatio(-1, 2)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('seriesWindowMeans', () => {
  it('averages samples in [t0-window, t0) and [t0, t0+window) and ignores the outer edges', () => {
    const s = series([
      [T0 - SYMPTOM_WINDOW_MS - 1, 100], // outside (before)
      [T0 - SYMPTOM_WINDOW_MS, 1], // pre, inclusive start
      [T0 - 1, 3], // pre
      [T0, 10], // post, inclusive start
      [T0 + SYMPTOM_WINDOW_MS - 1, 20], // post
      [T0 + SYMPTOM_WINDOW_MS, 200], // outside (exclusive end)
    ]);
    expect(seriesWindowMeans(s, T0)).toEqual({ pre: 2, post: 15 });
  });

  it('honours a custom window width', () => {
    const s = series([
      [T0 - 10_000, 2],
      [T0 + 1_000, 4],
      [T0 + 20_000, 99],
    ]);
    expect(seriesWindowMeans(s, T0, 10_000)).toEqual({ pre: 2, post: 4 });
  });

  it('returns null when either window has no sample', () => {
    expect(seriesWindowMeans(series([[T0 - 1, 1]]), T0)).toBeNull();
    expect(seriesWindowMeans(series([[T0 + 1, 1]]), T0)).toBeNull();
    expect(seriesWindowMeans(series([]), T0)).toBeNull();
  });

  it('refuses misaligned arrays rather than reading a truncated channel', () => {
    expect(() => seriesWindowMeans({ timestamps: [T0 - 1, T0], values: [1] }, T0)).toThrow(
      /timestamps and 1 values/,
    );
  });
});

describe('errorLogRatio', () => {
  it('ratios the counts inside the two windows and ignores entries outside', () => {
    const times = [
      T0 - SYMPTOM_WINDOW_MS - 5,
      T0 - 500,
      T0 - 100,
      T0,
      T0 + 10,
      T0 + 20,
      T0 + SYMPTOM_WINDOW_MS,
    ];
    expect(errorLogRatio(times, T0)).toBe(1.5);
  });

  it('returns +Infinity for a zero pre with a positive post', () => {
    expect(errorLogRatio([T0 + 1], T0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('returns 1 when neither window has an error', () => {
    expect(errorLogRatio([], T0)).toBe(1);
    expect(errorLogRatio([T0 + SYMPTOM_WINDOW_MS], T0)).toBe(1);
  });

  it('returns 0 when the pre has errors and the post has none', () => {
    expect(errorLogRatio([T0 - 1], T0)).toBe(0);
  });
});

describe('classifyTaxonomy', () => {
  it('classifies all-quiet cases as Type II with default service scores', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 5],
              [T0 + 10, 9],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 5],
              [T0 + 10, 5],
            ]),
          ],
        },
      }),
    );
    expect(result.type).toBe('II');
    expect(result.insideMax).toBe(1.8);
    expect(result.outsideMax).toBe(1);
    expect(result.pronouncedInside).toEqual([]);
    expect(result.pronouncedOutside).toEqual([]);
    expect(result.services.map((s) => s.service)).toEqual(['svc-a', 'svc-b']);
    expect(result.services[0]).toEqual({
      service: 'svc-a',
      score: 1.8,
      bestChannel: 'metric',
      pronounced: false,
    });
    expect(result.services[1]!.bestChannel).toBe('none');
  });

  it('classifies a pronounced symptom only inside the accepted set as Type I', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a', 'svc-b'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 2],
              [T0 + 10, 2],
            ]),
          ],
          'svc-c': [
            series([
              [T0 - 10, 4],
              [T0 + 10, 8],
            ]),
          ],
        },
      }),
    );
    expect(result.type).toBe('I');
    expect(result.pronouncedInside).toEqual(['svc-a']);
    expect(result.pronouncedOutside).toEqual([]);
    expect(result.insideMax).toBe(5);
    expect(result.outsideMax).toBe(2);
  });

  it('classifies stronger symptoms outside the accepted set as Type III', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 3],
            ]),
          ],
          'svc-c': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
        },
      }),
    );
    expect(result.type).toBe('III');
    expect(result.pronouncedInside).toEqual(['svc-a']);
    expect(result.pronouncedOutside).toEqual(['svc-c']);
    expect(result.insideMax).toBe(3);
    expect(result.outsideMax).toBe(5);
  });

  it('classifies an outside-only pronounced symptom as Type III', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        errorLogTimesByService: { 'svc-a': [], 'svc-c': [T0 + 1] },
      }),
    );
    expect(result.type).toBe('III');
    expect(result.pronouncedInside).toEqual([]);
    expect(result.pronouncedOutside).toEqual(['svc-c']);
    expect(result.insideMax).toBe(1);
    expect(result.outsideMax).toBe(Number.POSITIVE_INFINITY);
  });

  it('classifies equally strong inside and outside symptoms as Type I', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
          'svc-c': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
        },
      }),
    );
    expect(result.type).toBe('I');
    expect(result.pronouncedInside).toEqual(['svc-a']);
    expect(result.pronouncedOutside).toEqual(['svc-c']);
    expect(result.insideMax).toBe(5);
    expect(result.outsideMax).toBe(5);
  });

  it('prefers the metric channel over logs and skips unmeasurable series', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([[T0 - 10, 1]]), // no post sample: skipped
            series([
              [T0 - 10, 1],
              [T0 + 10, 4],
            ]), // ratio 4
          ],
        },
        errorLogTimesByService: { 'svc-a': [T0 + 1, T0 + 2] }, // +Infinity > 4
      }),
    );
    expect(result.services[0]).toEqual({
      service: 'svc-a',
      score: Number.POSITIVE_INFINITY,
      bestChannel: 'logs:error',
      pronounced: true,
    });
    expect(result.type).toBe('I');
  });

  it('keeps the metric channel when its ratio is the strict maximum', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 4],
            ]),
          ],
        },
        errorLogTimesByService: { 'svc-a': [T0 - 5, T0 + 1] }, // ratio 1
      }),
    );
    expect(result.services[0]!.bestChannel).toBe('metric');
    expect(result.services[0]!.score).toBe(4);
  });

  it('keeps the metric channel on a tie because the comparison is strict', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 3],
            ]),
          ],
        },
        errorLogTimesByService: { 'svc-a': [T0 - 5, T0 + 5, T0 + 6] }, // 2, below 3
      }),
    );
    expect(result.services[0]!.bestChannel).toBe('metric');
    expect(result.services[0]!.score).toBe(3);

    const tie = classifyTaxonomy(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 2],
            ]),
          ],
        },
        errorLogTimesByService: { 'svc-a': [T0 - 5, T0 + 5, T0 + 6] }, // ratio 2 ties metric 2
      }),
    );
    expect(tie.services[0]!.bestChannel).toBe('metric');
    expect(tie.services[0]!.score).toBe(2);
  });

  it('includes services present only in the accepted list or only in the log map', () => {
    const result = classifyTaxonomy(
      input({
        accepted: ['svc-a', 'svc-z'],
        errorLogTimesByService: { 'svc-logs': [] },
      }),
    );
    expect(result.services.map((s) => s.service)).toEqual(['svc-a', 'svc-logs', 'svc-z']);
    expect(result.services.every((s) => s.bestChannel === 'none' && s.score === 1)).toBe(true);
    expect(result.type).toBe('II');
  });

  it('handles an empty accepted set as all-outside', () => {
    const result = classifyTaxonomy(
      input({
        accepted: [],
        metrics: {
          'svc-c': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
        },
      }),
    );
    expect(result.type).toBe('III');
    expect(result.insideMax).toBe(1);
    expect(result.outsideMax).toBe(5);
  });
});

describe('bounded-ratio taxonomy (574)', () => {
  it('pins the pre-registered floor fraction at 0.01', () => {
    expect(BOUNDED_FLOOR_FRACTION).toBe(0.01);
  });

  it('smooths a ratio by the floor on both sides and clamps negative means to zero', () => {
    expect(boundedChannelRatio(2, 5, 1)).toBeCloseTo(2, 12);
    expect(boundedChannelRatio(1, 3, 0.5)).toBeCloseTo(7 / 3, 12);
    expect(boundedChannelRatio(-5, 10, 0.1)).toBeCloseTo(101, 12);
    expect(boundedChannelRatio(5, -2, 1)).toBeCloseTo(1 / 6, 12);
    expect(boundedChannelRatio(0, 0, 0.1)).toBe(1);
  });

  it('returns 1 when the floor is non-positive', () => {
    expect(boundedChannelRatio(0, 10, 0)).toBe(1);
    expect(boundedChannelRatio(5, 10, -1)).toBe(1);
  });

  it('bounds a zero-baseline rise to the scale by 1 + 1/f = 101', () => {
    const ratio = boundedChannelRatio(0, 1e9, 0.01 * 1e9);
    expect(ratio).toBeCloseTo(101, 9);
    expect(Number.isFinite(ratio)).toBe(true);
  });

  it('calls a silent-service small blip unpronounced where the unbounded ratio says +Infinity', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series([
            [T0 - 10, 100],
            [T0 + 10, 1000],
          ]),
        ],
        'svc-out': [
          series([
            [T0 - 10, 0],
            [T0 + 10, 5],
          ]),
        ],
      },
    });
    const unbounded = classifyTaxonomy(raw);
    expect(unbounded.type).toBe('III');
    expect(unbounded.outsideMax).toBe(Number.POSITIVE_INFINITY);

    const bounded = classifyTaxonomyBounded(raw);
    expect(bounded.type).toBe('I');
    expect(bounded.outsideMax).toBeCloseTo(1.5, 12);
    expect(bounded.insideMax).toBeCloseTo(1010 / 110, 12);
    expect(bounded.pronouncedOutside).toEqual([]);
    expect(bounded.pronouncedInside).toEqual(['svc-a']);
    expect(bounded.services.every((s) => Number.isFinite(s.score))).toBe(true);
  });

  it('keeps a zero-baseline rise pronounced when it reaches the case scale', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 100],
              [T0 + 10, 100],
            ]),
          ],
          'svc-out': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1000],
            ]),
          ],
        },
      }),
    );
    expect(bounded.type).toBe('III');
    expect(bounded.outsideMax).toBeCloseTo(101, 12);
    expect(bounded.pronouncedOutside).toEqual(['svc-out']);
  });

  it('smooths a silent service-log burst by the case log scale', () => {
    const base = {
      accepted: ['svc-a'],
      errorLogTimesByService: {
        'svc-a': Array.from({ length: 100 }, (_, i) => (i < 50 ? T0 - 1000 + i : T0 + 1000 + i)),
      },
    };
    const one = classifyTaxonomyBounded(
      input({
        ...base,
        errorLogTimesByService: { ...base.errorLogTimesByService, 'svc-out': [T0 + 5] },
      }),
    );
    // Scale C = 50, floor = 0.5: (1 + 0.5) / (0 + 0.5) = 3 > 2 -> pronounced.
    expect(one.pronouncedOutside).toEqual(['svc-out']);
    expect(one.outsideMax).toBeCloseTo(3, 12);

    const many = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        errorLogTimesByService: {
          'svc-a': Array.from({ length: 400 }, (_, i) => (i < 200 ? T0 - 1000 + i : T0 + 1000 + i)),
          'svc-out': Array.from({ length: 1 }, () => T0 + 5),
        },
      }),
    );
    // Scale C = 200, floor = 2: (1 + 2) / (0 + 2) = 1.5 -> not pronounced.
    expect(many.pronouncedOutside).toEqual([]);
    expect(many.outsideMax).toBeCloseTo(1.5, 12);
  });

  it('leaves the pronounced threshold strictly above 2 at the exact boundary', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 100],
              [T0 + 10, 100],
            ]),
          ],
        },
        errorLogTimesByService: {
          'svc-a': Array.from({ length: 200 }, (_, i) => (i < 100 ? T0 - 1000 + i : T0 + 1000 + i)),
          'svc-out': [T0 + 5],
        },
      }),
    );
    const out = bounded.services.find((s) => s.service === 'svc-out')!;
    expect(out.score).toBeCloseTo(2, 12);
    expect(out.bestChannel).toBe('logs:error');
    expect(out.pronounced).toBe(false);
  });

  it('is invariant to a common rescaling of every metric value', () => {
    const make = (factor: number): SymptomCaseInput =>
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 4 * factor],
              [T0 + 20, 9 * factor],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 0],
              [T0 + 20, 2 * factor],
            ]),
          ],
        },
      });
    const one = classifyTaxonomyBounded(make(1));
    const ten = classifyTaxonomyBounded(make(10));
    expect(ten.type).toBe(one.type);
    expect(ten.insideMax).toBeCloseTo(one.insideMax, 12);
    expect(ten.outsideMax).toBeCloseTo(one.outsideMax, 12);
    expect(ten.pronouncedOutside).toEqual(one.pronouncedOutside);
  });

  it('lets the floor fraction govern whether a small silent-service rise is pronounced', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series([
            [T0 - 10, 1],
            [T0 + 10, 1],
          ]),
        ],
        'svc-out': [
          series([
            [T0 - 10, 0],
            [T0 + 10, 0.2],
          ]),
        ],
      },
    });
    expect(classifyTaxonomyBounded(raw, 0.01).type).toBe('III'); // (0.2 + 0.01) / 0.01 = 21
    const wide = classifyTaxonomyBounded(raw, 0.5); // (0.2 + 0.5) / 0.5 = 1.4, nothing pronounced
    expect(wide.type).toBe('II');
    expect(wide.outsideMax).toBeCloseTo(1.4, 12);
    expect(wide.pronouncedOutside).toEqual([]);
  });

  it('defaults the floor fraction to the pinned constant', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series([
            [T0 - 10, 1],
            [T0 + 10, 5],
          ]),
        ],
      },
    });
    expect(classifyTaxonomyBounded(raw)).toEqual(classifyTaxonomyBounded(raw, 0.01));
  });

  it('skips series that cannot be measured on both sides from both scale and score', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 2],
              [T0 + 10, 8],
            ]),
          ],
          'svc-out': [
            series([[T0 + 10, 999]]), // post-only: no pre sample
            series([[T0 - 10, 999]]), // pre-only: no post sample
          ],
        },
      }),
    );
    expect(bounded.type).toBe('I');
    expect(bounded.outsideMax).toBe(1);
    expect(bounded.services.find((s) => s.service === 'svc-out')!.bestChannel).toBe('none');
  });

  it('covers the +Infinity metric channel under the bounded classifier as 101 at most', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 1],
            ]),
          ],
          'svc-out': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1],
            ]),
          ],
        },
      }),
    );
    expect(bounded.type).toBe('III');
    const out = bounded.services.find((s) => s.service === 'svc-out')!;
    expect(out.score).toBeCloseTo(101, 12);
    expect(out.bestChannel).toBe('metric');
    expect(out.pronounced).toBe(true);
    expect(Math.max(...bounded.services.map((s) => s.score))).toBeLessThanOrEqual(101);
  });

  it('applies the same all-silent Type II and equal-strength Type I rules', () => {
    const silent = classifyTaxonomyBounded(input({ accepted: ['svc-a', 'svc-b'] }));
    expect(silent.type).toBe('II');
    expect(silent.services.every((s) => s.score === 1 && s.bestChannel === 'none')).toBe(true);

    const tied = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 10],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 10],
            ]),
          ],
        },
      }),
    );
    expect(tied.insideMax).toBeCloseTo(tied.outsideMax, 12);
    expect(tied.type).toBe('I');
  });

  it('handles an empty accepted set as all-outside under the bounded classifier', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: [],
        metrics: {
          'svc-c': [
            series([
              [T0 - 10, 1],
              [T0 + 10, 5],
            ]),
          ],
        },
      }),
    );
    expect(bounded.type).toBe('III');
    expect(bounded.insideMax).toBe(1);
    expect(bounded.outsideMax).toBeCloseTo(5.05 / 1.05, 12);
  });

  it('keeps the none channel label when every bounded channel ratio equals 1', () => {
    const bounded = classifyTaxonomyBounded(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 5],
              [T0 + 10, 5],
            ]),
          ],
        },
        errorLogTimesByService: { 'svc-a': [T0 - 5, T0 + 5] },
      }),
    );
    const svc = bounded.services[0]!;
    expect(svc.score).toBe(1);
    expect(svc.bestChannel).toBe('none');
  });
});

describe('per-metric bounded taxonomy (575)', () => {
  it('pins the pre-registered floor fraction at 0.01', () => {
    expect(PER_METRIC_FLOOR_FRACTION).toBe(0.01);
  });

  it('computes one scale per metric name across services, clamping negatives and skipping unmeasured series', () => {
    const scales = perMetricScales(
      input({
        accepted: [],
        metrics: {
          s1: [
            series(
              [
                [T0 - 10, 5],
                [T0 + 10, 2],
              ],
              'm1',
            ),
            series(
              [
                [T0 - 10, -4],
                [T0 + 10, -1],
              ],
              'm2',
            ),
            series([[T0 + 10, 99]], 'm3'), // post-only: unmeasurable, contributes nothing
          ],
          s2: [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 7],
              ],
              'm1',
            ),
            series([
              [T0 - 10, 0],
              [T0 + 10, 3],
            ]), // unnamed series share the '' group
          ],
          s3: [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 1],
              ],
              'm1',
            ),
          ],
        },
      }),
    );
    expect(scales.get('m1')).toBe(7);
    expect(scales.get('m2')).toBe(0);
    expect(scales.has('m3')).toBe(false);
    expect(scales.get('')).toBe(3);
  });

  it('separates metric units: a small-scale channel is pronounced where the case-wide floor damped it', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series(
            [
              [T0 - 10, 1000],
              [T0 + 10, 2000],
            ],
            'cpu',
          ),
        ],
        'svc-b': [
          series(
            [
              [T0 - 10, 1000],
              [T0 + 10, 1000],
            ],
            'cpu',
          ),
        ],
        'svc-out': [
          series(
            [
              [T0 - 10, 0],
              [T0 + 10, 5],
            ],
            'latency',
          ),
        ],
      },
    });
    const globalBounded = classifyTaxonomyBounded(raw);
    // Case scale 2000, floor 20: cpu (2020/1020 = 1.98) and latency (25/20 = 1.25) are both quiet.
    expect(globalBounded.type).toBe('II');
    expect(globalBounded.pronouncedOutside).toEqual([]);

    const perMetric = classifyTaxonomyPerMetric(raw);
    // cpu scale 2000, floor 20; latency scale 5, floor 0.05: latency (5.05/0.05) reaches the bound.
    expect(perMetric.type).toBe('III');
    expect(perMetric.pronouncedOutside).toEqual(['svc-out']);
    expect(perMetric.pronouncedInside).toEqual([]);
    expect(perMetric.outsideMax).toBeCloseTo(101, 12);
    expect(perMetric.insideMax).toBeCloseTo(2020 / 1020, 12);
  });

  it('is monotone in the floor: every per-metric service score is at least the case-wide bounded score', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series(
            [
              [T0 - 10, 100],
              [T0 + 10, 300],
            ],
            'cpu',
          ),
          series(
            [
              [T0 - 10, 4],
              [T0 + 10, 9],
            ],
            'latency',
          ),
        ],
        'svc-b': [
          series(
            [
              [T0 - 10, 0],
              [T0 + 10, 2],
            ],
            'latency',
          ),
          series(
            [
              [T0 - 10, 800],
              [T0 + 10, 1600],
            ],
            'cpu',
          ),
        ],
      },
      errorLogTimesByService: { 'svc-b': [T0 - 5, T0 + 5, T0 + 6] },
    });
    const globalBounded = classifyTaxonomyBounded(raw);
    const perMetric = classifyTaxonomyPerMetric(raw);
    for (const boundedSvc of globalBounded.services) {
      const metricSvc = perMetric.services.find((s) => s.service === boundedSvc.service)!;
      expect(metricSvc.score).toBeGreaterThanOrEqual(boundedSvc.score);
      if (boundedSvc.pronounced) expect(metricSvc.pronounced).toBe(true);
    }
  });

  it('groups unnamed series under one shared scale', () => {
    const base = {
      accepted: ['svc-a'],
    };
    const pair = classifyTaxonomyPerMetric(
      input({
        ...base,
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1],
            ]),
          ],
        },
      }),
    );
    // Shared '' scale 1, floor 0.01: (1.01)/(0.01) = 101 on both services, so the two maxima tie
    // and the split stays Type I.
    expect(pair.type).toBe('I');
    const a = pair.services.find((s) => s.service === 'svc-a')!;
    expect(a.score).toBeCloseTo(101, 12);
    expect(a.pronounced).toBe(true);

    const withGiant = classifyTaxonomyPerMetric(
      input({
        ...base,
        metrics: {
          'svc-a': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1],
            ]),
          ],
          'svc-b': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 1],
            ]),
          ],
          'svc-c': [
            series([
              [T0 - 10, 0],
              [T0 + 10, 100],
            ]),
          ],
        },
      }),
    );
    // '' scale 100, floor 1: svc-a and svc-b tie exactly at 2 (not pronounced), svc-c reaches 101.
    const a2 = withGiant.services.find((s) => s.service === 'svc-a')!;
    expect(a2.score).toBeCloseTo(2, 12);
    expect(a2.pronounced).toBe(false);
    expect(withGiant.type).toBe('III');
    expect(withGiant.outsideMax).toBeCloseTo(101, 12);
    expect(withGiant.pronouncedOutside).toEqual(['svc-c']);
  });

  it('bounds every score by 101 and keeps it finite on zero baselines', () => {
    const perMetric = classifyTaxonomyPerMetric(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series(
              [
                [T0 - 10, 0],
                [T0 + 10, 1],
              ],
              'm',
            ),
          ],
          'svc-b': [
            series(
              [
                [T0 - 10, 0],
                [T0 + 10, 1e9],
              ],
              'm',
            ),
          ],
        },
      }),
    );
    for (const svc of perMetric.services) {
      expect(Number.isFinite(svc.score)).toBe(true);
      expect(svc.score).toBeLessThanOrEqual(101);
    }
    expect(perMetric.outsideMax).toBeCloseTo(101, 9);
  });

  it('keeps the 574 error-log scale', () => {
    const raw = input({
      accepted: ['svc-a'],
      errorLogTimesByService: {
        'svc-a': Array.from({ length: 100 }, (_, i) => (i < 50 ? T0 - 1000 + i : T0 + 1000 + i)),
        'svc-out': [T0 + 5],
      },
    });
    const perMetric = classifyTaxonomyPerMetric(raw);
    const globalBounded = classifyTaxonomyBounded(raw);
    expect(perMetric.type).toBe('III');
    expect(perMetric.outsideMax).toBeCloseTo(3, 12);
    expect(perMetric.outsideMax).toBeCloseTo(globalBounded.outsideMax, 12);
    expect(perMetric.pronouncedOutside).toEqual(['svc-out']);
  });

  it('returns 1 and the none channel when every channel has a zero scale', () => {
    const perMetric = classifyTaxonomyPerMetric(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series(
              [
                [T0 - 10, 0],
                [T0 + 10, 0],
              ],
              'm',
            ),
          ],
          'svc-b': [
            series(
              [
                [T0 - 10, 5],
                [T0 + 10, 5],
              ],
              'm',
            ),
          ],
        },
      }),
    );
    expect(perMetric.type).toBe('II');
    expect(perMetric.services.every((s) => s.score === 1 && s.bestChannel === 'none')).toBe(true);
  });

  it('skips unmeasured series in the score loop as well', () => {
    const perMetric = classifyTaxonomyPerMetric(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 1],
              ],
              'm',
            ),
          ],
          'svc-out': [series([[T0 + 10, 99]], 'm')],
        },
      }),
    );
    const out = perMetric.services.find((s) => s.service === 'svc-out')!;
    expect(out.score).toBe(1);
    expect(out.bestChannel).toBe('none');
    expect(perMetric.type).toBe('II');
  });

  it('applies the equal-strength Type I and empty-accepted Type III rules', () => {
    const tied = classifyTaxonomyPerMetric(
      input({
        accepted: ['svc-a'],
        metrics: {
          'svc-a': [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 10],
              ],
              'm',
            ),
          ],
          'svc-b': [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 10],
              ],
              'm',
            ),
          ],
        },
      }),
    );
    expect(tied.insideMax).toBeCloseTo(tied.outsideMax, 12);
    expect(tied.type).toBe('I');

    const allOutside = classifyTaxonomyPerMetric(
      input({
        accepted: [],
        metrics: {
          'svc-c': [
            series(
              [
                [T0 - 10, 1],
                [T0 + 10, 5],
              ],
              'm',
            ),
          ],
        },
      }),
    );
    expect(allOutside.type).toBe('III');
    expect(allOutside.insideMax).toBe(1);
    expect(allOutside.outsideMax).toBeCloseTo(5.05 / 1.05, 12);
  });

  it('defaults the floor fraction to PER_METRIC_FLOOR_FRACTION', () => {
    const raw = input({
      accepted: ['svc-a'],
      metrics: {
        'svc-a': [
          series(
            [
              [T0 - 10, 4],
              [T0 + 10, 9],
            ],
            'm',
          ),
        ],
      },
    });
    expect(classifyTaxonomyPerMetric(raw)).toEqual(
      classifyTaxonomyPerMetric(raw, PER_METRIC_FLOOR_FRACTION),
    );
  });
});
