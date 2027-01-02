import { describe, expect, it } from 'vitest';

import {
  armActs,
  gateOrder,
  nearTieArmLabel,
  nearTieArms,
  nearTieOrder,
  screenNearTie,
  screenNearTieGrid,
  screenResort,
  tieBreakOrder,
  type NearTieArm,
  type NearTieTerm,
  type TermCandidate,
  type TermCase,
} from '../src/term-near-tie-screen.js';

function credit(overrides: Partial<Record<NearTieTerm, number>> = {}): Record<NearTieTerm, number> {
  return { lat: 0, selfAnomalyLog1p: 0, log: 0, dualFamily: 0, ...overrides };
}

function cand(
  service: string,
  score: number,
  credits: Partial<Record<NearTieTerm, number>> = {},
): TermCandidate {
  return { service, score, credits: credit(credits) };
}

function oneCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly TermCandidate[],
): TermCase {
  return { datapack, accepted, candidates };
}

const TIE_LAT_03: NearTieArm = { family: 'tiebreak', term: 'lat', epsilon: 0.03 };
const GATE_LAT_05_ZERO: NearTieArm = {
  family: 'gate',
  term: 'lat',
  threshold: 0.5,
  scope: 'zero',
};

describe('term-near-tie-screen', () => {
  describe('tieBreakOrder', () => {
    it('returns an empty order for an empty case', () => {
      expect(tieBreakOrder([], 'lat', 0.03)).toEqual([]);
    });

    it('keeps the recorded order when the head already carries the highest credit', () => {
      const candidates = [cand('head', 10, { lat: 0.6 }), cand('second', 9.99, { lat: 0.4 })];
      expect(tieBreakOrder(candidates, 'lat', 0.03)).toEqual(['head', 'second']);
    });

    it('ignores an outside-neighbourhood candidate even with a larger credit', () => {
      const candidates = [cand('head', 10, { lat: 0.1 }), cand('outsider', 9.8, { lat: 99 })];
      expect(tieBreakOrder(candidates, 'lat', 0.1)).toEqual(['head', 'outsider']);
    });

    it('names the highest-credit candidate inside the neighbourhood and keeps the rest', () => {
      const candidates = [
        cand('head', 10, { lat: 0.1 }),
        cand('mid', 9.5, { lat: 0.2 }),
        cand('winner', 9.9, { lat: 0.4 }),
        cand('tail', 1, { lat: 5 }),
      ];
      expect(tieBreakOrder(candidates, 'lat', 0.2)).toEqual(['winner', 'head', 'mid', 'tail']);
    });

    it('treats a candidate exactly on the epsilon boundary as inside', () => {
      const candidates = [cand('head', 10, { lat: 0.1 }), cand('edge', 9.9, { lat: 0.2 })];
      expect(tieBreakOrder(candidates, 'lat', 0.1)).toEqual(['edge', 'head']);
    });

    it('keeps the recorded (earlier) candidate on a credit tie', () => {
      const candidates = [
        cand('head', 10, { lat: 0.2 }),
        cand('first-tie', 9.95, { lat: 0.5 }),
        cand('second-tie', 9.9, { lat: 0.5 }),
      ];
      expect(tieBreakOrder(candidates, 'lat', 0.1)).toEqual(['first-tie', 'head', 'second-tie']);
    });

    it('reads each term from its own credit slot', () => {
      const candidates = [
        cand('head', 10, { lat: 0.5, log: 0.1 }),
        cand('other', 9.99, { lat: 0.1, log: 0.9 }),
      ];
      expect(tieBreakOrder(candidates, 'lat', 0.03)).toEqual(['head', 'other']);
      expect(tieBreakOrder(candidates, 'log', 0.03)).toEqual(['other', 'head']);
    });
  });

  describe('gateOrder', () => {
    it('returns an empty order for an empty case and a single candidate unchanged', () => {
      expect(gateOrder([], 'lat', 0, 'zero')).toEqual([]);
      expect(gateOrder([cand('only', 5, { lat: 0.5 })], 'lat', 0.5, 'zero')).toEqual(['only']);
    });

    it('keeps the published order when the margin exceeds the threshold', () => {
      const candidates = [cand('head', 8, { lat: 0.9 }), cand('second', 10, { lat: 0.1 })];
      expect(gateOrder(candidates, 'lat', 0.5, 'zero')).toEqual(['head', 'second']);
    });

    it('removes the head credit under zero scope and re-sorts, scanning past the second', () => {
      const candidates = [
        cand('head', 10, { lat: 0.7 }),
        cand('second', 9.8, { lat: 0.1 }),
        cand('third', 9.6, { lat: 0.6 }),
      ];
      // margin = 0.7 - 0.6 = 0.1 <= 0.1; zero scope debits the whole 0.7 -> head 9.3.
      expect(gateOrder(candidates, 'lat', 0.1, 'zero')).toEqual(['second', 'third', 'head']);
    });

    it('removes only the margin under cap scope', () => {
      const stays = [cand('head', 10, { lat: 0.7 }), cand('second', 9.85, { lat: 0.6 })];
      // margin = 0.1 <= 0.1; cap debits 0.1 -> head 9.9, still above second 9.85.
      expect(gateOrder(stays, 'lat', 0.1, 'cap')).toEqual(['head', 'second']);
      const flips = [cand('head', 10, { lat: 0.7 }), cand('second', 9.95, { lat: 0.6 })];
      // same debit -> head 9.9 falls below second 9.95.
      expect(gateOrder(flips, 'lat', 0.1, 'cap')).toEqual(['second', 'head']);
      const close = [cand('head', 10, { lat: 0.7 }), cand('second', 9.95, { lat: 0.65 })];
      // margin = 0.05; cap debits 0.05 -> head 9.95 ties second, id ascending names 'head' first.
      expect(gateOrder(close, 'lat', 0.1, 'cap')).toEqual(['head', 'second']);
    });

    it('applies no debit when the computed reduction is not positive', () => {
      const negativeHead = [cand('head', 10, { lat: -0.2 }), cand('second', 9, { lat: 0 })];
      expect(gateOrder(negativeHead, 'lat', 0, 'zero')).toEqual(['head', 'second']);
      const negativeMargin = [cand('head', 10, { lat: 0.2 }), cand('second', 9, { lat: 0.5 })];
      expect(gateOrder(negativeMargin, 'lat', 0, 'cap')).toEqual(['head', 'second']);
    });

    it('breaks equal-score ties by service id ascending and treats duplicate ids as equal', () => {
      const tie = [cand('z', 10, { lat: 0.3 }), cand('m', 9.7, { lat: 0 })];
      // zero scope: z -> 9.7, ties m; 'm' < 'z' so 'm' leads.
      expect(gateOrder(tie, 'lat', 0.5, 'zero')).toEqual(['m', 'z']);
      const duplicate = [cand('dup', 10, { lat: 0.3 }), cand('dup', 9.7, { lat: 0 })];
      expect(gateOrder(duplicate, 'lat', 0.5, 'zero')).toEqual(['dup', 'dup']);
    });
  });

  describe('armActs and nearTieOrder', () => {
    it('never acts on an empty case', () => {
      const empty = oneCase('empty', ['a'], []);
      expect(armActs(empty, TIE_LAT_03)).toBe(false);
      expect(armActs(empty, GATE_LAT_05_ZERO)).toBe(false);
      expect(nearTieOrder(empty, TIE_LAT_03)).toEqual([]);
      expect(nearTieOrder(empty, GATE_LAT_05_ZERO)).toEqual([]);
    });

    it('reports whether a tie-break names another head', () => {
      const keep = oneCase(
        'keep',
        ['head'],
        [cand('head', 10, { lat: 0.5 }), cand('b', 9.99, { lat: 0 })],
      );
      const move = oneCase(
        'move',
        ['b'],
        [cand('head', 10, { lat: 0.1 }), cand('b', 9.99, { lat: 0.5 })],
      );
      expect(armActs(keep, TIE_LAT_03)).toBe(false);
      expect(armActs(move, TIE_LAT_03)).toBe(true);
      expect(nearTieOrder(keep, TIE_LAT_03)).toEqual(['head', 'b']);
      expect(nearTieOrder(move, TIE_LAT_03)).toEqual(['b', 'head']);
    });

    it('reports whether a gate applies a debit', () => {
      const quiet = oneCase(
        'quiet',
        ['head'],
        [cand('head', 10, { lat: 0.9 }), cand('b', 9, { lat: 0 })],
      );
      const loud = oneCase(
        'loud',
        ['b'],
        [cand('head', 10, { lat: 0.4 }), cand('b', 9.8, { lat: 0 })],
      );
      expect(armActs(quiet, GATE_LAT_05_ZERO)).toBe(false);
      expect(armActs(loud, GATE_LAT_05_ZERO)).toBe(true);
      expect(nearTieOrder(quiet, GATE_LAT_05_ZERO)).toEqual(['head', 'b']);
      expect(nearTieOrder(loud, GATE_LAT_05_ZERO)).toEqual(['b', 'head']);
    });
  });

  describe('screenNearTie', () => {
    const cases = [
      oneCase('fix', ['t'], [cand('h', 10, { lat: 0.4 }), cand('t', 9.7, { lat: 0 })]),
      oneCase('break', ['h'], [cand('h', 10, { lat: 0.4 }), cand('s', 9.8, { lat: 0 })]),
      oneCase('noact', ['h'], [cand('h', 10, { lat: 0.9 }), cand('x', 5, { lat: 0 })]),
      oneCase(
        'top5only',
        ['t'],
        [
          cand('h', 10, { lat: 0.9 }),
          cand('x', 9, { lat: 0 }),
          cand('y', 8, { lat: 0 }),
          cand('t', 7, { lat: 0 }),
          cand('z', 6, { lat: 0 }),
        ],
      ),
      oneCase('empty', ['a'], []),
    ];

    it('reads the published order when no arm is given', () => {
      expect(screenNearTie(cases, undefined)).toEqual({
        cases: 5,
        scored: 4,
        reach: 0,
        top1: 2,
        top3: 3,
        top5: 4,
        gains: 0,
        losses: 0,
        moved: 0,
      });
    });

    it('counts reach, gains, losses and moves against the published order', () => {
      expect(screenNearTie(cases, GATE_LAT_05_ZERO)).toEqual({
        cases: 5,
        scored: 4,
        reach: 2,
        top1: 2,
        top3: 3,
        top5: 4,
        gains: 1,
        losses: 1,
        moved: 2,
      });
    });

    it('does not count Top@5 when the accepted answer lies outside the first five', () => {
      const deep = [
        oneCase(
          'deep',
          ['deep'],
          [
            cand('head', 10, { lat: 0.4 }),
            cand('b', 9),
            cand('c', 8),
            cand('d', 7),
            cand('e', 6),
            cand('deep', 1),
          ],
        ),
      ];
      expect(screenNearTie(deep, TIE_LAT_03)).toEqual({
        cases: 1,
        scored: 1,
        reach: 0,
        top1: 0,
        top3: 0,
        top5: 0,
        gains: 0,
        losses: 0,
        moved: 0,
      });
      expect(screenResort(deep)).toEqual({
        cases: 1,
        scored: 1,
        reach: 0,
        top1: 0,
        top3: 0,
        top5: 0,
        gains: 0,
        losses: 0,
        moved: 0,
      });
    });

    it('counts a move without a gain or loss when the head changes and stays wrong', () => {
      const moved = [
        oneCase(
          'm',
          ['truth'],
          [
            cand('head', 10, { lat: 0.4 }),
            cand('other', 9.9, { lat: 0 }),
            cand('truth', 1, { lat: 0 }),
          ],
        ),
      ];
      expect(screenNearTie(moved, GATE_LAT_05_ZERO)).toEqual({
        cases: 1,
        scored: 1,
        reach: 1,
        top1: 0,
        top3: 1,
        top5: 1,
        gains: 0,
        losses: 0,
        moved: 1,
      });
    });
  });

  describe('screenResort', () => {
    it('reads the weight-0 re-sort and its gains, losses and moves against the published order', () => {
      const cases = [
        oneCase('gain', ['truth'], [cand('h', 8), cand('truth', 9)]),
        oneCase('loss', ['h'], [cand('h', 8), cand('x', 9)]),
        oneCase('same', ['h'], [cand('h', 9), cand('x', 8)]),
        oneCase('tie', ['a'], [cand('b', 5), cand('a', 5)]),
        oneCase('empty', ['a'], []),
      ];
      expect(screenResort(cases)).toEqual({
        cases: 5,
        scored: 4,
        reach: 0,
        top1: 3,
        top3: 4,
        top5: 4,
        gains: 2,
        losses: 1,
        moved: 3,
      });
    });
  });

  describe('labels and grid', () => {
    it('labels both arm families', () => {
      expect(nearTieArmLabel(TIE_LAT_03)).toBe('tiebreak:lat:0.03');
      expect(nearTieArmLabel(GATE_LAT_05_ZERO)).toBe('gate:lat:0.5:zero');
      expect(
        nearTieArmLabel({ family: 'gate', term: 'dualFamily', threshold: 0, scope: 'cap' }),
      ).toBe('gate:dualFamily:0:cap');
    });

    it('builds the 40-arm grid in a fixed order with unique labels', () => {
      const arms = nearTieArms();
      expect(arms).toHaveLength(40);
      expect(nearTieArmLabel(arms[0]!)).toBe('tiebreak:lat:0.03');
      expect(nearTieArmLabel(arms[15]!)).toBe('tiebreak:dualFamily:0.15');
      expect(nearTieArmLabel(arms[16]!)).toBe('gate:lat:0:zero');
      expect(nearTieArmLabel(arms[39]!)).toBe('gate:dualFamily:0.1:cap');
      expect(new Set(arms.map(nearTieArmLabel)).size).toBe(40);
    });

    it('runs the grid with the published baseline and one row per arm', () => {
      const cases = [
        oneCase('flip', ['t'], [cand('h', 10, { lat: 0.05 }), cand('t', 9.97, { lat: 0 })]),
      ];
      const grid = screenNearTieGrid(cases);
      expect(grid.baseline.top1).toBe(0);
      expect(grid.rows).toHaveLength(40);
      expect(grid.rows[0]!.label).toBe('tiebreak:lat:0.03');
      const gateZero = grid.rows.find((row) => row.label === 'gate:lat:0.1:zero')!;
      expect(gateZero.reading.top1).toBe(1);
      expect(gateZero.reading.gains).toBe(1);
      const gateCap = grid.rows.find((row) => row.label === 'gate:lat:0.1:cap')!;
      expect(gateCap.reading.top1).toBe(1);
      const belowThreshold = grid.rows.find((row) => row.label === 'gate:lat:0:zero')!;
      expect(belowThreshold.reading.top1).toBe(0);
    });
  });
});
