/**
 * The channel-name screen: the magnitude formula, the ranking order, and the arm's counts.
 *
 * @module benchmarks/__tests__/channel-name-screen
 */

import { describe, expect, it } from 'vitest';

import {
  SCREEN_FAMILIES,
  SCREEN_MAGNITUDE_CAP,
  SCREEN_WEIGHTS,
  rankWithMagnitude,
  screenFamily,
  screenGrid,
  screenMagnitude,
  type RisesTable,
  type ScreenCase,
} from '../src/channel-name-screen.js';

/** A case with a declared accepted set and candidate scores. */
function screenCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly (readonly [string, number])[],
): ScreenCase {
  return {
    datapack,
    accepted,
    candidates: candidates.map(([service, score]) => ({ service, score })),
  };
}

describe('screenMagnitude', () => {
  it('is zero at or below a ratio of one, and for a non-finite ratio', () => {
    expect(screenMagnitude(0)).toBe(0);
    expect(screenMagnitude(0.4)).toBe(0);
    expect(screenMagnitude(1)).toBe(0);
    expect(screenMagnitude(Number.NaN)).toBe(0);
    expect(screenMagnitude(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('is the natural log of the ratio up to the cap, and the capped log above it', () => {
    expect(screenMagnitude(2)).toBeCloseTo(Math.log(2), 12);
    expect(screenMagnitude(SCREEN_MAGNITUDE_CAP)).toBeCloseTo(Math.log(100), 12);
    expect(screenMagnitude(500)).toBeCloseTo(Math.log(100), 12);
  });
});

describe('rankWithMagnitude', () => {
  it('orders by score descending and breaks a tie by service id ascending', () => {
    const candidates = [
      { service: 'b', score: 1 },
      { service: 'a', score: 1 },
      { service: 'c', score: 2 },
    ];
    expect(rankWithMagnitude(candidates, undefined, 0)).toEqual(['c', 'a', 'b']);
    // The same comparator handed two identical ids returns the tie, not a direction.
    expect(
      rankWithMagnitude(
        [
          { service: 'a', score: 1 },
          { service: 'a', score: 1 },
        ],
        undefined,
        0,
      ),
    ).toEqual(['a', 'a']);
  });

  it('adds the weighted magnitude and lets the larger rise overtake the larger score', () => {
    const candidates = [
      { service: 'head', score: 2 },
      { service: 'truth', score: 1 },
    ];
    // With weight 0 the baseline order stands.
    expect(rankWithMagnitude(candidates, { truth: 50 }, 0)).toEqual(['head', 'truth']);
    // At weight 0.2 the truth's log(50) still falls short of the one-point margin; at 0.3 it overtakes it.
    expect(rankWithMagnitude(candidates, { truth: 50 }, 0.2)).toEqual(['head', 'truth']);
    expect(rankWithMagnitude(candidates, { truth: 50 }, 0.3)).toEqual(['truth', 'head']);
    // A rise of 1 or less pays nothing.
    expect(rankWithMagnitude(candidates, { truth: 0.5 }, 0.2)).toEqual(['head', 'truth']);
    // A service absent from the map pays nothing either.
    expect(rankWithMagnitude(candidates, { other: 50 }, 0.2)).toEqual(['head', 'truth']);
  });
});

describe('screenFamily', () => {
  it('counts top-k, gains, losses, moves and reach over a mixed population', () => {
    const cases: ScreenCase[] = [
      // The term fixes this miss: truth has a 50x rise, head does not move.
      screenCase(
        'fixed',
        ['truth'],
        [
          ['head', 1.5],
          ['truth', 1],
        ],
      ),
      // The term breaks this hit: the truth's rise overtakes an accepted head.
      screenCase(
        'broken',
        ['head'],
        [
          ['head', 2],
          ['truth', 1.5],
        ],
      ),
      // Unmoved: neither side has a measurable rise.
      screenCase(
        'flat',
        ['head'],
        [
          ['head', 2],
          ['truth', 1],
        ],
      ),
      // No candidates at all: skipped by every count.
      screenCase('empty', ['truth'], []),
    ];
    const rises: RisesTable = {
      fixed: { p90: { truth: 50 } },
      broken: { p90: { truth: 50 } },
      flat: {},
    };
    const reading = screenFamily(cases, rises, 'p90', 0.2);
    expect(reading).toEqual({
      cases: 4,
      scored: 3,
      measured: 2,
      top1: 2,
      top3: 3,
      top5: 3,
      gains: 1,
      losses: 1,
      moved: 2,
    });
  });

  it('reports a family with no measurable rise on any candidate as unmeasured and unmoved', () => {
    const cases: ScreenCase[] = [
      screenCase(
        'one',
        ['truth'],
        [
          ['head', 2],
          ['truth', 1],
        ],
      ),
    ];
    const rises: RisesTable = { one: { other: { truth: 50 } } };
    const reading = screenFamily(cases, rises, 'p90', 0.2);
    expect(reading.measured).toBe(0);
    expect(reading.moved).toBe(0);
    expect(reading.gains).toBe(0);
    expect(reading.losses).toBe(0);
    expect(reading.top1).toBe(0);
    expect(reading.top3).toBe(1);
    expect(reading.top5).toBe(1);
  });

  it('recounts top@3 and top@5 when a case has fewer than three candidates', () => {
    const cases: ScreenCase[] = [
      screenCase(
        'short',
        ['truth'],
        [
          ['head', 2],
          ['truth', 1],
        ],
      ),
    ];
    const reading = screenFamily(cases, {}, 'p90', 0);
    expect(reading.top1).toBe(0);
    expect(reading.top3).toBe(1);
    expect(reading.top5).toBe(1);
  });
});

describe('screenGrid', () => {
  it('runs the baseline plus every family at every weight, in family-major order', () => {
    const cases: ScreenCase[] = [
      screenCase(
        'one',
        ['truth'],
        [
          ['head', 2],
          ['truth', 1],
        ],
      ),
    ];
    const rises: RisesTable = { one: { p90: { truth: 50 } } };
    const grid = screenGrid(cases, rises, ['p90', 'p99'], [0.1, 0.3]);
    expect(grid.rows).toHaveLength(4);
    expect(grid.rows.map((row) => [row.family, row.weight])).toEqual([
      ['p90', 0.1],
      ['p90', 0.3],
      ['p99', 0.1],
      ['p99', 0.3],
    ]);
    // The baseline is the weight-0 ranking: no term can move it.
    expect(grid.baseline.moved).toBe(0);
    expect(grid.baseline.top1).toBe(0);
    expect(grid.rows[0]!.reading.top1).toBe(0);
    expect(grid.rows[1]!.reading.top1).toBe(1);
    expect(grid.rows[1]!.reading.gains).toBe(1);
    expect(grid.rows[2]!.reading.measured).toBe(0);
  });

  it('defaults to the declared families and weights and tolerates an empty family list', () => {
    const grid = screenGrid([], {});
    expect(grid.rows).toHaveLength(SCREEN_FAMILIES.length * SCREEN_WEIGHTS.length);
    expect(grid.rows[0]!.family).toBe(SCREEN_FAMILIES[0]);
    expect(grid.rows[0]!.weight).toBe(SCREEN_WEIGHTS[0]);
    expect(grid.baseline.cases).toBe(0);
    const empty = screenGrid([], {}, []);
    expect(empty.rows).toEqual([]);
    expect(empty.baseline.top1).toBe(0);
  });
});
