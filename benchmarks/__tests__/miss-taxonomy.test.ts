import { describe, expect, it } from 'vitest';

import {
  channelRatio,
  classifyTaxonomy,
  errorLogRatio,
  PRONOUNCED_RATIO,
  seriesWindowMeans,
  SYMPTOM_WINDOW_MS,
  type MetricSeriesRow,
  type SymptomCaseInput,
} from '../src/miss-taxonomy.js';

const T0 = 1_000_000;

function series(pairs: readonly (readonly [number, number])[]): MetricSeriesRow {
  return { timestamps: pairs.map(([t]) => t), values: pairs.map(([, v]) => v) };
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
