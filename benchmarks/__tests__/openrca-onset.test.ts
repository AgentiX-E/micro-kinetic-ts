import { describe, expect, it } from 'vitest';

import type { OpenRcaSeries } from '../src/openrca-model.js';
import { detectOnsetFromSeries, fallbackQueryMidpointMs, median } from '../src/openrca-onset.js';

describe('median', () => {
  it('returns the middle element for odd samples', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middle elements for even samples', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('detectOnsetFromSeries', () => {
  const series = (timestamps: number[], values: number[], label = 'cpu'): OpenRcaSeries => ({
    label,
    timestamps,
    values,
  });

  it('returns the first post-start excursion from a stable baseline', () => {
    const start = 10_000_000;
    const result = detectOnsetFromSeries(
      [
        series(
          [
            start - 180_000,
            start - 120_000,
            start - 60_000,
            start,
            start + 60_000,
            start + 120_000,
          ],
          [1, 1.02, 0.98, 1.01, 9, 9.5],
        ),
      ],
      start,
      start + 120_000,
    );
    expect(result).toBe(start + 60_000);
  });

  it('picks the earliest onset across all series', () => {
    const start = 10_000_000;
    const result = detectOnsetFromSeries(
      [
        series([start - 120_000, start - 60_000, start, start + 60_000], [1, 1, 1, 10], 'a'),
        series([start - 120_000, start - 60_000, start, start + 60_000], [2, 2.1, 10, 10.2], 'b'),
      ],
      start,
      start + 60_000,
    );
    expect(result).toBe(start);
  });

  it('keeps the existing onset when a later series starts at the same timestamp', () => {
    const start = 10_000_000;
    const result = detectOnsetFromSeries(
      [
        series([start - 120_000, start - 60_000, start, start + 60_000], [1, 1, 1, 10], 'a'),
        series([start - 120_000, start - 60_000, start, start + 60_000], [2, 2, 2, 12], 'b'),
      ],
      start,
      start + 60_000,
    );
    expect(result).toBe(start + 60_000);
  });

  it('returns null when the baseline has fewer than two points', () => {
    const start = 10_000_000;
    expect(
      detectOnsetFromSeries(
        [series([start - 60_000, start, start + 60_000], [1, 5, 9])],
        start,
        start + 60_000,
      ),
    ).toBeNull();
  });

  it('returns null when no series crosses the threshold', () => {
    const start = 10_000_000;
    expect(
      detectOnsetFromSeries(
        [
          series(
            [start - 120_000, start - 60_000, start, start + 60_000],
            [1, 1.001, 1.0005, 1.0015],
          ),
        ],
        start,
        start + 60_000,
      ),
    ).toBeNull();
  });

  it('skips points outside the query window', () => {
    const start = 10_000_000;
    expect(
      detectOnsetFromSeries(
        [series([start - 120_000, start - 60_000, start - 1000, start + 180_000], [1, 1, 99, 99])],
        start,
        start + 120_000,
      ),
    ).toBeNull();
  });

  it('handles a zero-median constant baseline with a non-zero excursion', () => {
    const start = 10_000_000;
    expect(
      detectOnsetFromSeries(
        [series([start - 120_000, start - 60_000, start, start + 60_000], [0, 0, 0, 2])],
        start,
        start + 60_000,
      ),
    ).toBe(start + 60_000);
  });
});

describe('fallbackQueryMidpointMs', () => {
  it('rounds the midpoint down to a whole second', () => {
    expect(fallbackQueryMidpointMs(1_000_000, 1_030_000)).toBe(1_015_000);
    expect(fallbackQueryMidpointMs(1_000_500, 1_001_499)).toBe(1_000_000);
  });
});
