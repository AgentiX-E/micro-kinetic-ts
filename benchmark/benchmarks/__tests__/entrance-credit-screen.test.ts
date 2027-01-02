import { describe, expect, it } from 'vitest';

import {
  ENTRANCE_SCOPES,
  entranceArmLabel,
  entranceArms,
  entranceDebit,
  gateFires,
  rankWithEntranceGate,
  screenEntrance,
  screenEntranceGrid,
  screenPublished,
  type EntranceArm,
  type EntranceCandidate,
  type EntranceCase,
} from '../src/entrance-credit-screen.js';

function candidate(service: string, score: number, fanout = 0, lat = 0): EntranceCandidate {
  return { service, score, fanout, lat };
}

function oneCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly EntranceCandidate[],
  features: EntranceCase['features'] = {},
): EntranceCase {
  return { datapack, accepted, candidates, features };
}

const ABOVE_1_FANOUT: EntranceArm = {
  feature: 'outToIn',
  direction: 'above',
  threshold: 1,
  scope: 'fanout',
};
const ABOVE_1_ENTRANCE: EntranceArm = {
  feature: 'outToIn',
  direction: 'above',
  threshold: 1,
  scope: 'entrance',
};

describe('entrance-credit-screen', () => {
  it('fires only when the feature is defined and crosses the threshold', () => {
    expect(gateFires({}, ABOVE_1_FANOUT)).toBe(false);
    expect(gateFires({ outToIn: Number.NaN }, ABOVE_1_FANOUT)).toBe(false);
    expect(gateFires({ outToIn: Number.POSITIVE_INFINITY }, ABOVE_1_FANOUT)).toBe(false);
    expect(gateFires({ outToIn: 0.99 }, ABOVE_1_FANOUT)).toBe(false);
    expect(gateFires({ outToIn: 1 }, ABOVE_1_FANOUT)).toBe(true);
    expect(gateFires({ outToIn: 1.01 }, ABOVE_1_FANOUT)).toBe(true);
    expect(
      gateFires({ outToIn: 0.5 }, { ...ABOVE_1_FANOUT, direction: 'below', threshold: 0.5 }),
    ).toBe(true);
    expect(gateFires({ otherOutToIn: 9 }, ABOVE_1_FANOUT)).toBe(false);
  });

  it('debits fanout alone or fanout plus positive lat, and nothing without fanout', () => {
    const entry = candidate('entry', 8, 1, 0.5);
    expect(entranceDebit(entry, 'fanout')).toBe(1);
    expect(entranceDebit(entry, 'entrance')).toBeCloseTo(1.5);
    expect(entranceDebit(candidate('none', 8, 0, 0.5), 'entrance')).toBe(0);
    expect(entranceDebit(candidate('negative', 8, -1, 2), 'entrance')).toBe(0);
    expect(entranceDebit(candidate('neg-lat', 8, 1, -2), 'entrance')).toBe(1);
  });

  it('re-ranks by score descending, id ascending and flips only when the gate fires', () => {
    const cases = [candidate('entry', 8.5, 1, 0), candidate('truth', 8, 0, 0)];
    expect(rankWithEntranceGate(cases, { outToIn: 1 }, ABOVE_1_FANOUT)).toEqual(['truth', 'entry']);
    expect(rankWithEntranceGate(cases, { outToIn: 0.5 }, ABOVE_1_FANOUT)).toEqual([
      'entry',
      'truth',
    ]);
    expect(rankWithEntranceGate(cases, {}, ABOVE_1_FANOUT)).toEqual(['entry', 'truth']);
    expect(rankWithEntranceGate(cases, { outToIn: 5 }, undefined)).toEqual(['entry', 'truth']);
    const tie = [candidate('b', 5), candidate('a', 5)];
    expect(rankWithEntranceGate(tie, {}, ABOVE_1_FANOUT)).toEqual(['a', 'b']);
  });

  it('scores a mixed population with gains, losses, moves and reach', () => {
    const cases: EntranceCase[] = [
      oneCase('flip', ['truth'], [candidate('entry', 8.5, 1), candidate('truth', 8)], {
        outToIn: 1.5,
      }),
      oneCase('keep', ['entry'], [candidate('entry', 8.5, 1), candidate('other', 7)], {
        outToIn: 0.2,
      }),
      oneCase('noentr', ['a'], [candidate('a', 1), candidate('b', 0.5)], { outToIn: 5 }),
      oneCase('nofeat', ['x'], [candidate('entry', 5, 1, 0.5), candidate('x', 4)], {}),
      oneCase('empty', ['a'], []),
    ];
    const baseline = screenEntrance(cases, undefined);
    expect(baseline).toEqual({
      cases: 5,
      scored: 4,
      reach: 0,
      top1: 2,
      top3: 4,
      top5: 4,
      gains: 0,
      losses: 0,
      moved: 0,
    });
    const armed = screenEntrance(cases, ABOVE_1_FANOUT);
    expect(armed).toEqual({
      cases: 5,
      scored: 4,
      reach: 1,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 1,
      losses: 0,
      moved: 1,
    });
  });

  it('separates the fanout scope from the entrance scope', () => {
    const cases = [
      oneCase('scope', ['z'], [candidate('entry', 10, 1, 0.5), candidate('z', 8.7)], {
        outToIn: 2,
      }),
    ];
    expect(screenEntrance(cases, ABOVE_1_FANOUT).top1).toBe(0);
    expect(screenEntrance(cases, ABOVE_1_ENTRANCE).top1).toBe(1);
  });

  it('reads the recorded order as the published order', () => {
    const cases = [
      oneCase('recorded', ['b'], [candidate('b', 1), candidate('a', 5)]),
      oneCase('empty', ['a'], []),
    ];
    const published = screenPublished(cases);
    expect(published).toEqual({
      cases: 2,
      scored: 1,
      reach: 0,
      top1: 1,
      top3: 1,
      top5: 1,
      gains: 0,
      losses: 0,
      moved: 0,
    });
    expect(screenEntrance(cases, undefined).top1).toBe(0);
  });

  it('labels arms and builds the 24-arm grid in a fixed order', () => {
    expect(entranceArmLabel(ABOVE_1_FANOUT)).toBe('outToIn:above:1:fanout');
    expect(entranceArmLabel(ABOVE_1_ENTRANCE)).toBe('outToIn:above:1:entrance');
    expect(ENTRANCE_SCOPES).toEqual(['fanout', 'entrance']);
    const arms = entranceArms();
    expect(arms).toHaveLength(24);
    expect(arms.map(entranceArmLabel)).toEqual([
      'outToIn:above:0.5:fanout',
      'outToIn:above:0.5:entrance',
      'outToIn:above:1:fanout',
      'outToIn:above:1:entrance',
      'outToIn:above:2:fanout',
      'outToIn:above:2:entrance',
      'outToIn:above:4:fanout',
      'outToIn:above:4:entrance',
      'otherOutToIn:above:0.05:fanout',
      'otherOutToIn:above:0.05:entrance',
      'otherOutToIn:above:0.1:fanout',
      'otherOutToIn:above:0.1:entrance',
      'otherOutToIn:above:0.2:fanout',
      'otherOutToIn:above:0.2:entrance',
      'otherOutToIn:above:0.5:fanout',
      'otherOutToIn:above:0.5:entrance',
      'serverRatio:above:3:fanout',
      'serverRatio:above:3:entrance',
      'serverRatio:above:6:fanout',
      'serverRatio:above:6:entrance',
      'serverRatio:above:10:fanout',
      'serverRatio:above:10:entrance',
      'serverRatio:below:2:fanout',
      'serverRatio:below:2:entrance',
    ]);
  });

  it('runs the grid with the baseline and every arm row', () => {
    const cases = [
      oneCase('flip', ['truth'], [candidate('entry', 8.5, 1), candidate('truth', 8)], {
        outToIn: 1.5,
      }),
    ];
    const grid = screenEntranceGrid(cases);
    expect(grid.baseline.top1).toBe(0);
    expect(grid.rows).toHaveLength(24);
    expect(grid.rows[0]!.label).toBe('outToIn:above:0.5:fanout');
    expect(grid.rows[0]!.reading.top1).toBe(1);
    expect(grid.rows.find((row) => row.label === 'outToIn:above:2:fanout')!.reading.top1).toBe(0);
  });
});
