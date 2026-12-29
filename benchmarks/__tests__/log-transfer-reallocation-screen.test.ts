import { describe, expect, it } from 'vitest';

import {
  measuredEdgeKey,
  reallocatedSlopes,
  reallocationArmLabel,
  reallocationArms,
  reallocationOrder,
  screenReallocation,
  screenReallocationGrid,
  screenReallocationResort,
  type ReallocationArm,
  type ReallocationCandidate,
  type ReallocationCase,
  type ReallocationOrigin,
} from '../src/log-transfer-reallocation-screen.js';

/** A candidate with overridable fields. */
function candidate(
  service: string,
  base: number,
  overrides: Partial<ReallocationCandidate> = {},
): ReallocationCandidate {
  return { service, score: base, base, logShare: 0, selfSlope: 0, latShare: 0, ...overrides };
}

/** One transfer origin. */
function origin(caller: string, callee: string, amount: number): ReallocationOrigin {
  return { caller, callee, amount };
}

/** A screen case with overridable fields. */
function makeCase(overrides: Partial<ReallocationCase> = {}): ReallocationCase {
  return {
    datapack: 'case-a',
    accepted: ['a'],
    candidates: [candidate('a', 2), candidate('b', 1)],
    origins: [],
    outbound: new Map(),
    measured: new Map(),
    ...overrides,
  };
}

const CAP_MAX: ReallocationArm = { family: 'multiplicity', mode: 'capMax' };
const SPLIT: ReallocationArm = { family: 'multiplicity', mode: 'split' };
const DESCENT_BASE: ReallocationArm = { family: 'descent', by: 'base' };
const DESCENT_SELF: ReallocationArm = { family: 'descent', by: 'self' };
const DESCENT_LAT: ReallocationArm = { family: 'descent', by: 'lat' };
const EDGE_MEASURED: ReallocationArm = { family: 'measuredEdge', mode: 'measured' };
const EDGE_RISEN: ReallocationArm = { family: 'measuredEdge', mode: 'risen' };
const ARGMAX: ReallocationArm = { family: 'measuredArgmax' };

describe('log-transfer-reallocation-screen', () => {
  describe('arms and labels', () => {
    it('enumerates the eight pre-registered arms in family order', () => {
      const arms = reallocationArms();
      expect(arms).toHaveLength(8);
      expect(arms.slice(0, 2).map((arm) => arm.family)).toEqual(['multiplicity', 'multiplicity']);
      expect(arms.slice(2, 5).map((arm) => arm.family)).toEqual(['descent', 'descent', 'descent']);
      expect(arms.slice(5, 7).map((arm) => arm.family)).toEqual(['measuredEdge', 'measuredEdge']);
      expect(arms[7]!.family).toBe('measuredArgmax');
      expect(arms[0]).toEqual({ family: 'multiplicity', mode: 'capMax' });
      expect(arms[7]).toEqual({ family: 'measuredArgmax' });
    });

    it('labels every arm', () => {
      expect(reallocationArms().map(reallocationArmLabel)).toEqual([
        'capMax',
        'split',
        'descent:base',
        'descent:self',
        'descent:lat',
        'measuredEdge:measured',
        'measuredEdge:risen',
        'measuredArgmax',
      ]);
    });

    it('formats the measured-edge key', () => {
      expect(measuredEdgeKey('a', 'b')).toBe('a->b');
    });
  });

  describe('reallocatedSlopes', () => {
    it('returns undefined for every arm when the case carries no origin', () => {
      const one = makeCase();
      for (const arm of reallocationArms()) expect(reallocatedSlopes(one, arm)).toBeUndefined();
    });

    it('does not fire the multiplicity arms on single-report receivers', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0)],
        origins: [origin('a', 'b', 1)],
      });
      expect(reallocatedSlopes(one, CAP_MAX)).toBeUndefined();
      expect(reallocatedSlopes(one, SPLIT)).toBeUndefined();
    });

    it('caps or splits a receiver hit by two reports', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0)],
        origins: [origin('a', 'c', 1), origin('b', 'c', 0.5)],
      });
      expect(reallocatedSlopes(one, CAP_MAX)).toEqual(
        new Map([
          ['a', -1],
          ['b', -0.5],
          ['c', 1],
        ]),
      );
      expect(reallocatedSlopes(one, SPLIT)).toEqual(
        new Map([
          ['a', -1],
          ['b', -0.5],
          ['c', 0.75],
        ]),
      );
    });

    it('subtracts a receiver’s own outflow from its bounded inflow', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0), candidate('d', 0)],
        origins: [origin('a', 'c', 1), origin('b', 'c', 0.25), origin('c', 'd', 0.5)],
      });
      expect(reallocatedSlopes(one, CAP_MAX)).toEqual(
        new Map([
          ['a', -1],
          ['b', -0.25],
          ['c', 0.5],
          ['d', 0.5],
        ]),
      );
      expect(reallocatedSlopes(one, SPLIT)).toEqual(
        new Map([
          ['a', -1],
          ['b', -0.25],
          ['c', 0.125],
          ['d', 0.5],
        ]),
      );
    });

    it('does not move a receiver that carries its own log share', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1, { logShare: 0.5 }), candidate('c', 0)],
        origins: [origin('a', 'b', 1)],
        outbound: new Map([['b', ['c']]]),
      });
      expect(reallocatedSlopes(one, DESCENT_BASE)).toBeUndefined();
      expect(reallocatedSlopes(one, DESCENT_SELF)).toBeUndefined();
      expect(reallocatedSlopes(one, DESCENT_LAT)).toBeUndefined();
    });

    it('does not fire descent when a relay has no outbound heir', () => {
      const one = makeCase({
        candidates: [candidate('c', 2, { latShare: 1 }), candidate('w', 1, { latShare: 1 })],
        origins: [origin('c', 'w', 1)],
        outbound: new Map([['w', ['missing', 'w']]]),
      });
      expect(reallocatedSlopes(one, DESCENT_BASE)).toBeUndefined();
    });

    it('does not fire descent when the relay has no outbound entry at all', () => {
      const one = makeCase({
        candidates: [candidate('c', 2), candidate('w', 1)],
        origins: [origin('c', 'w', 1)],
        outbound: new Map(),
      });
      expect(reallocatedSlopes(one, DESCENT_BASE)).toBeUndefined();
    });

    it('descends a relay’s credit by base score, self slope or latency share', () => {
      const candidates = [
        candidate('r', 0, { latShare: 0.5 }),
        candidate('x', 0.6, { latShare: 0.4 }),
        candidate('y', 0.9, { latShare: 0.1 }),
        candidate('z', 0.9, { latShare: 0.8 }),
      ];
      const relay = makeCase({
        candidates,
        origins: [origin('p', 'r', 1)],
        outbound: new Map([['r', ['r', 'ghost', 'x', 'y', 'z']]]),
      });
      // base ties y/z at 0.9 -> smaller id y; self ties all at 0 -> smaller id x; lat picks z.
      expect(reallocatedSlopes(relay, DESCENT_BASE)).toEqual(
        new Map([
          ['p', -1],
          ['y', 1],
        ]),
      );
      expect(reallocatedSlopes(relay, DESCENT_SELF)).toEqual(
        new Map([
          ['p', -1],
          ['x', 1],
        ]),
      );
      expect(reallocatedSlopes(relay, DESCENT_LAT)).toEqual(
        new Map([
          ['p', -1],
          ['z', 1],
        ]),
      );
    });

    it('breaks an outbound tie to the smaller service id in either order', () => {
      const forward = makeCase({
        candidates: [candidate('a', 1), candidate('b', 1), candidate('r', 0)],
        origins: [origin('p', 'r', 1)],
        outbound: new Map([['r', ['b', 'a']]]),
      });
      const backward = makeCase({
        candidates: [candidate('a', 1), candidate('b', 1), candidate('r', 0)],
        origins: [origin('p', 'r', 1)],
        outbound: new Map([['r', ['a', 'b']]]),
      });
      expect(reallocatedSlopes(forward, DESCENT_BASE)?.get('a')).toBe(1);
      expect(reallocatedSlopes(backward, DESCENT_BASE)?.get('a')).toBe(1);
    });

    it('does not descend a relay whose receiver is absent from the candidates', () => {
      const one = makeCase({
        candidates: [candidate('a', 2)],
        origins: [origin('a', 'ghost', 1)],
        outbound: new Map([['ghost', ['a']]]),
      });
      expect(reallocatedSlopes(one, DESCENT_BASE)).toBeUndefined();
    });

    it('accumulates two origins moved onto the same heir', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('r', 0), candidate('h', 0)],
        origins: [origin('a', 'r', 1), origin('b', 'r', 0.5)],
        outbound: new Map([['r', ['h']]]),
      });
      expect(reallocatedSlopes(one, DESCENT_BASE)).toEqual(
        new Map([
          ['a', -1],
          ['b', -0.5],
          ['h', 1.5],
        ]),
      );
    });

    it('keeps an origin whose pair has a measured row when the mode is measured', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1)],
        origins: [origin('a', 'b', 1)],
        measured: new Map([['a->b', 0.5]]),
      });
      expect(reallocatedSlopes(one, EDGE_MEASURED)).toBeUndefined();
    });

    it('cancels an origin with no measured row, and the caller keeps its log credit', () => {
      const one = makeCase({
        candidates: [candidate('a', 1), candidate('b', 1.5)],
        origins: [origin('a', 'b', 1)],
        measured: new Map(),
      });
      expect(reallocatedSlopes(one, EDGE_MEASURED)).toEqual(new Map());
      expect(reallocationOrder(one, EDGE_MEASURED)).toEqual(['b', 'a']);
    });

    it('requires a risen row only in the risen mode', () => {
      const flat = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1)],
        origins: [origin('a', 'b', 1)],
        measured: new Map([['a->b', 0.9]]),
      });
      const risen = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1)],
        origins: [origin('a', 'b', 1)],
        measured: new Map([['a->b', 1.5]]),
      });
      expect(reallocatedSlopes(flat, EDGE_MEASURED)).toBeUndefined();
      expect(reallocatedSlopes(flat, EDGE_RISEN)).toEqual(new Map());
      expect(reallocatedSlopes(risen, EDGE_RISEN)).toBeUndefined();
    });

    it('keeps only the witnessed origins when one of two is cancelled', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0)],
        origins: [origin('a', 'b', 1), origin('c', 'b', 0.25)],
        measured: new Map([['a->b', 2]]),
      });
      expect(reallocatedSlopes(one, EDGE_RISEN)).toEqual(
        new Map([
          ['a', -1],
          ['b', 1],
        ]),
      );
    });

    it('re-targets an origin to the caller’s strongest risen outbound callee', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0), candidate('d', 0)],
        origins: [origin('a', 'd', 1)],
        outbound: new Map([['a', ['a', 'ghost', 'b', 'c', 'd']]]),
        measured: new Map([
          ['a->b', 0.5],
          ['a->c', 3],
          ['a->d', 2],
        ]),
      });
      expect(reallocatedSlopes(one, ARGMAX)).toEqual(
        new Map([
          ['a', -1],
          ['c', 1],
        ]),
      );
    });

    it('breaks a risen-outbound tie to the smaller id in either order', () => {
      const forward = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0), candidate('x', 0)],
        origins: [origin('a', 'x', 1)],
        outbound: new Map([['a', ['c', 'b']]]),
        measured: new Map([
          ['a->c', 2],
          ['a->b', 2],
        ]),
      });
      const backward = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0), candidate('x', 0)],
        origins: [origin('a', 'x', 1)],
        outbound: new Map([['a', ['b', 'c']]]),
        measured: new Map([
          ['a->c', 2],
          ['a->b', 2],
        ]),
      });
      expect(reallocatedSlopes(forward, ARGMAX)?.get('b')).toBe(1);
      expect(reallocatedSlopes(backward, ARGMAX)?.get('b')).toBe(1);
    });

    it('does not fire argmax when the caller has no outbound entry at all', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1)],
        origins: [origin('a', 'b', 1)],
        measured: new Map([['a->b', 2]]),
        outbound: new Map(),
      });
      expect(reallocatedSlopes(one, ARGMAX)).toBeUndefined();
    });

    it('keeps the original target when the caller has no risen outbound callee', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1)],
        origins: [origin('a', 'b', 1)],
        outbound: new Map([['a', ['b']]]),
        measured: new Map([['a->b', 0.5]]),
      });
      expect(reallocatedSlopes(one, ARGMAX)).toBeUndefined();
    });

    it('does not fire when the strongest risen callee is the original target', () => {
      const one = makeCase({
        candidates: [candidate('a', 2), candidate('b', 1), candidate('c', 0)],
        origins: [origin('a', 'b', 1)],
        outbound: new Map([['a', ['b', 'c']]]),
        measured: new Map([
          ['a->b', 4],
          ['a->c', 2],
        ]),
      });
      expect(reallocatedSlopes(one, ARGMAX)).toBeUndefined();
    });
  });

  describe('reallocationOrder', () => {
    it('keeps the published order when the arm does not fire', () => {
      const one = makeCase({
        candidates: [candidate('a', 1), candidate('b', 2)],
        origins: [origin('a', 'b', 1)],
        measured: new Map([['a->b', 2]]),
      });
      expect(reallocationOrder(one, EDGE_RISEN)).toEqual(['a', 'b']);
    });

    it('sorts by armed score descending and service id ascending', () => {
      const one = makeCase({
        candidates: [candidate('a', 1), candidate('b', 1.5)],
        origins: [origin('a', 'b', 1)],
        measured: new Map(),
      });
      // base stays: a = 1 + 0, b = 1.5 -> unchanged
      expect(reallocationOrder(one, EDGE_MEASURED)).toEqual(['b', 'a']);
      const tie = makeCase({
        candidates: [candidate('b', 1.5), candidate('a', 1.5)],
        origins: [origin('a', 'b', 1)],
        measured: new Map(),
      });
      expect(reallocationOrder(tie, EDGE_MEASURED)).toEqual(['a', 'b']);
    });

    it('applies the transfer weight to the armed slopes', () => {
      const one = makeCase({
        candidates: [candidate('a', 1), candidate('b', 0.5)],
        origins: [origin('a', 'b', 1)],
      });
      // a single-report receiver does not fire: the published order stands
      expect(reallocationOrder(one, CAP_MAX)).toEqual(['a', 'b']);
      // with two origins the receiver is capped: c = 0 + 0.75 * 1 = 0.75, a = 1 - 0.75 = 0.25,
      // b = 0.5 - 0.75 * 0.5 = 0.125
      const capped = makeCase({
        candidates: [candidate('a', 1), candidate('b', 0.5), candidate('c', 0)],
        origins: [origin('a', 'c', 1), origin('b', 'c', 0.5)],
      });
      expect(reallocationOrder(capped, CAP_MAX)).toEqual(['c', 'a', 'b']);
    });
  });

  describe('screenReallocation', () => {
    it('skips empty cases and counts the published baseline', () => {
      const empty = makeCase({ datapack: 'empty', candidates: [] });
      const one = makeCase({ accepted: ['b'] });
      const reading = screenReallocation([empty, one], undefined);
      expect(reading).toEqual({
        cases: 2,
        scored: 1,
        reach: 0,
        top1: 0,
        top3: 1,
        top5: 1,
        gains: 0,
        losses: 0,
        moved: 0,
      });
    });

    it('counts gains, losses, reach and moved against the published order', () => {
      // recorded: caller c = 2 - 0.75 = 1.25, receiver w = 1 + 0.75 = 1.75 -> published [w, c]
      const flipCase = (datapack: string, accepted: readonly string[]): ReallocationCase =>
        makeCase({
          datapack,
          accepted,
          candidates: [candidate('w', 1), candidate('c', 2)],
          origins: [origin('c', 'w', 1)],
        });
      // cancelling the origin hands the weight back to the caller: armed scores c = 2, w = 1
      const gainCase = flipCase('gain', ['c']);
      const lossCase = flipCase('loss', ['w']);
      // does not fire
      const quietCase = makeCase({
        datapack: 'quiet',
        accepted: ['t'],
        candidates: [candidate('t', 3), candidate('x', 2)],
      });
      const reading = screenReallocation([gainCase, lossCase, quietCase], EDGE_MEASURED);
      expect(reading.scored).toBe(3);
      expect(reading.reach).toBe(2);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(1);
      expect(reading.top1).toBe(2);
      expect(reading.top3).toBe(3);
      expect(reading.top5).toBe(3);
      expect(reading.moved).toBe(2);
    });

    it('does not count a hit beyond top five', () => {
      const candidates = [
        candidate('x1', 9),
        candidate('x2', 8),
        candidate('x3', 7),
        candidate('x4', 6),
        candidate('x5', 5),
        candidate('a', 4),
      ];
      const one = makeCase({ candidates, accepted: ['a'] });
      const reading = screenReallocation([one], undefined);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(0);
      expect(reading.top5).toBe(0);
    });
  });

  describe('screenReallocationResort', () => {
    it('re-sorts by the recorded score, not the transfer-free base', () => {
      // base would lift a (2 > 1.5) but the recorded score keeps w on top (1.5 + 0.75 = 2.25)
      const one = makeCase({
        accepted: ['w'],
        candidates: [candidate('w', 1.5, { score: 2.25 }), candidate('a', 2, { score: 1.25 })],
      });
      const reading = screenReallocationResort([one]);
      expect(reading.top1).toBe(1);
      expect(reading.moved).toBe(0);
    });

    it('re-sorts by the recorded score and counts gains, losses and moved', () => {
      // published head b (base 1) is wrong; the base sort lifts a (2) to the head
      const gain = makeCase({
        datapack: 'gain',
        accepted: ['a'],
        candidates: [candidate('b', 1), candidate('a', 2)],
      });
      // published head a (2) is right; the base sort lifts b (3) and loses the hit
      const loss = makeCase({
        datapack: 'loss',
        accepted: ['a'],
        candidates: [candidate('a', 2), candidate('b', 3)],
      });
      const reading = screenReallocationResort([gain, loss]);
      expect(reading.scored).toBe(2);
      expect(reading.reach).toBe(0);
      expect(reading.top1).toBe(1);
      expect(reading.top3).toBe(2);
      expect(reading.top5).toBe(2);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(1);
      expect(reading.moved).toBe(2);
    });

    it('counts a hit beyond top three or beyond top five without moving the head', () => {
      const candidates = [
        candidate('x1', 9),
        candidate('x2', 8),
        candidate('x3', 7),
        candidate('x4', 6),
        candidate('x5', 5),
        candidate('a', 4),
      ];
      const middle = makeCase({
        datapack: 'middle',
        accepted: ['x4'],
        candidates,
      });
      const far = makeCase({
        datapack: 'far',
        accepted: ['a'],
        candidates: [...candidates].sort((left, right) => right.base - left.base),
      });
      const reading = screenReallocationResort([middle, far]);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(0);
      expect(reading.top5).toBe(1);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(0);
      expect(reading.moved).toBe(0);
    });

    it('keeps a head that the base sort leaves in place without counting a move', () => {
      const sorted = makeCase({
        accepted: ['a'],
        candidates: [candidate('a', 2), candidate('b', 1)],
      });
      const reading = screenReallocationResort([sorted]);
      expect(reading.top1).toBe(1);
      expect(reading.moved).toBe(0);
    });

    it('breaks a base tie to the smaller id and skips empty cases', () => {
      const tie = makeCase({
        accepted: ['a'],
        candidates: [candidate('b', 1), candidate('a', 1)],
      });
      const empty = makeCase({ datapack: 'empty', candidates: [] });
      const reading = screenReallocationResort([tie, empty]);
      expect(reading.cases).toBe(2);
      expect(reading.scored).toBe(1);
      expect(reading.top1).toBe(1);
      expect(reading.moved).toBe(1);
    });
  });

  describe('screenReallocationGrid', () => {
    it('reports the published baseline and one row per arm', () => {
      const one = makeCase({ accepted: ['a'] });
      const grid = screenReallocationGrid([one]);
      expect(grid.baseline.top1).toBe(1);
      expect(grid.rows).toHaveLength(8);
      expect(grid.rows.map((row) => row.label)).toEqual(
        reallocationArms().map(reallocationArmLabel),
      );
    });
  });
});
