import { describe, expect, it } from 'vitest';

import {
  capArmLabel,
  capArms,
  capAttribution,
  rankWithCap,
  screenCap,
  screenCapGrid,
  trimmedCredit,
  type CapArm,
  type CapCandidate,
  type CapCase,
} from '../src/attribution-cap-screen.js';

function candidate(
  service: string,
  score: number,
  selfAnomaly: number,
  fanout = 0,
  logTransfer = 0,
): CapCandidate {
  return { service, score, selfAnomaly, fanout, logTransfer };
}

function oneCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly CapCandidate[],
): CapCase {
  return { datapack, accepted, candidates };
}

const FANOUT_CAP_1: CapArm = { scope: 'fanout', multiplier: 1 };
const FANOUT_CAP_2: CapArm = { scope: 'fanout', multiplier: 2 };
const BOTH_CAP_1: CapArm = { scope: 'both', multiplier: 1 };

describe('attribution-cap-screen', () => {
  it('reads positive attribution per scope and clamps negatives to zero', () => {
    const entry = candidate('entry', 1, 0.5, 1.5, 2);
    expect(capAttribution(entry, 'fanout')).toBe(1.5);
    expect(capAttribution(entry, 'both')).toBe(3.5);
    const negative = candidate('negative', 1, 0.5, -1, 2);
    expect(capAttribution(negative, 'fanout')).toBe(0);
    expect(capAttribution(negative, 'both')).toBe(2);
    expect(capAttribution(candidate('none', 1, 0), 'both')).toBe(0);
  });

  it('trims only the credit above k times own evidence and never goes negative', () => {
    const entry = candidate('entry', 8.5, 0.4, 1);
    expect(trimmedCredit(entry, { scope: 'fanout', multiplier: 0 })).toBeCloseTo(1);
    expect(trimmedCredit(entry, FANOUT_CAP_1)).toBeCloseTo(0.6);
    expect(trimmedCredit(entry, FANOUT_CAP_2)).toBeCloseTo(0.2);
    expect(trimmedCredit(entry, { scope: 'fanout', multiplier: 3 })).toBe(0);
    const noOwn = candidate('no-own', 1, 0, 1);
    expect(trimmedCredit(noOwn, FANOUT_CAP_1)).toBeCloseTo(1);
    const negativeOwn = candidate('negative-own', 1, -1, 0, 2);
    expect(trimmedCredit(negativeOwn, BOTH_CAP_1)).toBeCloseTo(2);
    const both = candidate('both', 8.5, 0.4, 1, 2);
    expect(trimmedCredit(both, BOTH_CAP_1)).toBeCloseTo(2.6);
  });

  it('re-ranks by score descending, id ascending and leaves ties honest', () => {
    const tie = [candidate('b', 5, 1), candidate('a', 5, 1)];
    expect(rankWithCap(tie, undefined)).toEqual(['a', 'b']);
    expect(rankWithCap([candidate('a', 1, 1), candidate('a', 1, 1)], undefined)).toEqual([
      'a',
      'a',
    ]);
    const zero = [candidate('x', 3, 0), candidate('y', 2, 0)];
    expect(rankWithCap(zero, FANOUT_CAP_1)).toEqual(['x', 'y']);
  });

  it('flips a non-leader entry as the cap tightens and keeps a leader', () => {
    const cases = [candidate('entry', 8.5, 0.4, 1), candidate('truth', 8, 0.8)];
    expect(rankWithCap(cases, undefined)).toEqual(['entry', 'truth']);
    expect(rankWithCap(cases, FANOUT_CAP_2)).toEqual(['entry', 'truth']);
    expect(rankWithCap(cases, FANOUT_CAP_1)).toEqual(['truth', 'entry']);
    expect(rankWithCap(cases, { scope: 'fanout', multiplier: 0 })).toEqual(['truth', 'entry']);
    const leader = [candidate('entry', 8.5, 0.8, 1), candidate('truth', 8, 0.8)];
    expect(rankWithCap(leader, FANOUT_CAP_1)).toEqual(['entry', 'truth']);
  });

  it('scores a mixed population with gains, losses, moves and reach', () => {
    const cases: CapCase[] = [
      oneCase('fix', ['truth'], [candidate('entry', 8.5, 0.4, 1), candidate('truth', 8, 0.8)]),
      oneCase('break', ['entry'], [candidate('entry', 8.5, 0.4, 1), candidate('other', 8, 0.8)]),
      oneCase('keep', ['entry'], [candidate('entry', 10, 1, 1), candidate('other', 5, 0.5)]),
      oneCase('noattr', ['a'], [candidate('a', 1, 1), candidate('b', 0.5, 0.5)]),
      oneCase('empty', ['a'], []),
    ];
    expect(screenCap(cases, undefined)).toEqual({
      cases: 5,
      scored: 4,
      reach: 0,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 0,
      losses: 0,
      moved: 0,
    });
    expect(screenCap(cases, FANOUT_CAP_1)).toEqual({
      cases: 5,
      scored: 4,
      reach: 2,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 1,
      losses: 1,
      moved: 2,
    });
  });

  it('separates the fanout scope from the both scope on a logTransfer relay', () => {
    const cases = [
      oneCase('relay', ['truth'], [candidate('relay', 8.5, 0.4, 0, 1), candidate('truth', 8, 0.8)]),
    ];
    expect(screenCap(cases, FANOUT_CAP_1).top1).toBe(0);
    expect(screenCap(cases, BOTH_CAP_1).top1).toBe(1);
  });

  it('labels arms and builds the default ten-arm grid', () => {
    expect(capArmLabel(FANOUT_CAP_1)).toBe('fanout:cap:1');
    expect(capArmLabel(BOTH_CAP_1)).toBe('both:cap:1');
    expect(capArmLabel({ scope: 'both', multiplier: 0 })).toBe('both:cap:0');
    const arms = capArms();
    expect(arms).toHaveLength(10);
    expect(arms.map(capArmLabel)).toEqual([
      'fanout:cap:0',
      'fanout:cap:1',
      'fanout:cap:2',
      'fanout:cap:3',
      'fanout:cap:4',
      'both:cap:0',
      'both:cap:1',
      'both:cap:2',
      'both:cap:3',
      'both:cap:4',
    ]);
    expect(capArms(['both'], [0, 2])).toEqual([
      { scope: 'both', multiplier: 0 },
      { scope: 'both', multiplier: 2 },
    ]);
  });

  it('runs the grid with the baseline and every arm row', () => {
    const cases = [
      oneCase('one', ['truth'], [candidate('entry', 8.5, 0.4, 1), candidate('truth', 8, 0.8)]),
    ];
    const grid = screenCapGrid(cases);
    expect(grid.baseline.top1).toBe(0);
    expect(grid.rows).toHaveLength(10);
    expect(grid.rows[0]!.label).toBe('fanout:cap:0');
    expect(grid.rows[0]!.reading.top1).toBe(1);
    expect(grid.rows.find((row) => row.label === 'fanout:cap:1')!.reading.top1).toBe(1);
    expect(grid.rows.find((row) => row.label === 'fanout:cap:2')!.reading.top1).toBe(0);
  });
});
