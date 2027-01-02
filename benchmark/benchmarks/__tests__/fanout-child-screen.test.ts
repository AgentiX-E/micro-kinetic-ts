import { describe, expect, it } from 'vitest';

import {
  childGateArms,
  childGateFires,
  childGateLabel,
  computeFanoutChildCensus,
  fanoutGateOrder,
  screenFanoutChild,
  screenFanoutGrid,
  screenFanoutResort,
  type ChildGateArm,
  type FanoutEntryStat,
  type FanoutScreenCase,
  type RawFanoutCase,
} from '../src/fanout-child-screen.js';

/** A credited entry with the basic fixture's numbers, overridable per test. */
function entry(overrides: Partial<FanoutEntryStat> = {}): FanoutEntryStat {
  return {
    id: 'e',
    share: 1,
    deltaIn: 10,
    deltaOut: 6.5,
    excess: 3.5,
    maxOut: 12,
    ratio: 1.2,
    nPos2: 2,
    childMaxExcess: 12,
    children: [],
    ...overrides,
  };
}

function candidate(
  service: string,
  score: number,
  fanoutCredit = 0,
): { service: string; score: number; fanoutCredit: number } {
  return { service, score, fanoutCredit };
}

function screenCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly { service: string; score: number; fanoutCredit: number }[],
  entries: readonly FanoutEntryStat[] = [],
): FanoutScreenCase {
  return { datapack, accepted, candidates, entries };
}

const CHILD_GATE: ChildGateArm = { family: 'childExcess', tau: 0.5 };
const RATIO_GATE: ChildGateArm = { family: 'ratioSparse', ratio: 2, sparse: 1 };

describe('fanout-child-screen', () => {
  describe('computeFanoutChildCensus', () => {
    it('returns empty when no edge is admitted', () => {
      const raw: RawFanoutCase = {
        metrics: { a: 1 },
        traceEdges: [],
        traceEdgeLatency: [],
      };
      expect(computeFanoutChildCensus(raw)).toEqual([]);
    });

    it('replays the entry excess, ratio, sparse tail and child excesses', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1, c1: 1, c2: 1 },
        traceEdges: [
          ['s', 'e'],
          ['e', 'c1'],
          ['e', 'c2'],
        ],
        traceEdgeLatency: [
          ['s', 'e', 10, 20],
          ['e', 'c1', 100, 101],
          ['e', 'c2', 100, 112],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census).toHaveLength(1);
      expect(census[0]).toEqual({
        id: 'e',
        share: 1,
        deltaIn: 10,
        deltaOut: 6.5,
        excess: 3.5,
        maxOut: 12,
        ratio: 1.2,
        nPos2: 2,
        childMaxExcess: 12,
        children: [
          { id: 'c1', edgeDelta: 1, excess: 1 },
          { id: 'c2', edgeDelta: 12, excess: 12 },
        ],
      });
    });

    it('drops an entry whose largest outbound edge exceeds eight times its inbound increment', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1, c: 1 },
        traceEdges: [
          ['s', 'e'],
          ['e', 'c'],
        ],
        traceEdgeLatency: [
          ['s', 'e', 10, 20],
          ['e', 'c', 100, 200],
        ],
      };
      expect(computeFanoutChildCensus(raw)).toEqual([]);
    });

    it('drops an entry whose excess is not positive', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1, c1: 1, c2: 1 },
        traceEdges: [
          ['s', 'e'],
          ['e', 'c1'],
          ['e', 'c2'],
        ],
        traceEdgeLatency: [
          ['s', 'e', 10, 20],
          ['e', 'c1', 100, 120],
          ['e', 'c2', 100, 125],
        ],
      };
      expect(computeFanoutChildCensus(raw)).toEqual([]);
    });

    it('credits an entry with no outbound edges at its whole inbound increment', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1 },
        traceEdges: [['s', 'e']],
        traceEdgeLatency: [['s', 'e', 10, 20]],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census).toEqual([
        {
          id: 'e',
          share: 1,
          deltaIn: 10,
          deltaOut: 0,
          excess: 10,
          maxOut: 0,
          ratio: 0,
          nPos2: 0,
          childMaxExcess: 0,
          children: [],
        },
      ]);
    });

    it('skips a callee whose inbound edges come from no call-graph source', () => {
      const raw: RawFanoutCase = {
        metrics: { a: 1, b: 1, c: 1 },
        traceEdges: [
          ['a', 'b'],
          ['b', 'c'],
        ],
        traceEdgeLatency: [
          ['a', 'b', 10, 20],
          ['b', 'c', 10, 12],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census.map((one) => one.id)).toEqual(['b']);
    });

    it('ignores self-calls, unknown endpoints and non-positive or non-finite baselines', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1, c: 1 },
        traceEdges: [
          ['s', 's'],
          ['s', 'ghost'],
          ['s', 'e'],
        ],
        traceEdgeLatency: [
          ['s', 's', 10, 20],
          ['s', 'ghost', 10, 20],
          ['s', 'e', 0, 20],
          ['s', 'e', Number.NaN, 20],
          ['s', 'e', 10, 20],
          ['e', 'c', 100, 106],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census).toHaveLength(1);
      expect(census[0]!.deltaIn).toBe(10);
    });

    it('normalises shares by the case maximum across several entries', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e1: 1, e2: 1, c1: 1, c2: 1 },
        traceEdges: [
          ['s', 'e1'],
          ['s', 'e2'],
          ['e1', 'c1'],
          ['e2', 'c2'],
        ],
        traceEdgeLatency: [
          ['s', 'e1', 10, 30],
          ['s', 'e2', 10, 20],
          ['e1', 'c1', 50, 50],
          ['e2', 'c2', 50, 51],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census.map((one) => [one.id, one.share])).toEqual([
        ['e1', 1],
        ['e2', 0.45],
      ]);
      // e2: deltaIn 10, out delta 1 -> excess 9; 0.1*9 = 0.9 <= 1 -> nPos2 1.
      expect(census[1]!.nPos2).toBe(1);
    });

    it('keeps every admitted inbound edge of one callee and takes their largest increment', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, t: 1, e: 1 },
        traceEdges: [
          ['s', 'e'],
          ['t', 'e'],
        ],
        traceEdgeLatency: [
          ['s', 'e', 10, 20],
          ['t', 'e', 10, 25],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census).toHaveLength(1);
      expect(census[0]!.deltaIn).toBe(15);
      expect(census[0]!.excess).toBe(15);
    });

    it('reads a child own excess through the child outbound edges', () => {
      const raw: RawFanoutCase = {
        metrics: { s: 1, e: 1, c: 1, d: 1 },
        traceEdges: [
          ['s', 'e'],
          ['e', 'c'],
          ['c', 'd'],
        ],
        traceEdgeLatency: [
          ['s', 'e', 10, 30],
          ['e', 'c', 50, 60],
          ['c', 'd', 100, 130],
        ],
      };
      const census = computeFanoutChildCensus(raw);
      expect(census[0]!.excess).toBe(10);
      expect(census[0]!.children).toEqual([{ id: 'c', edgeDelta: 10, excess: -20 }]);
      expect(census[0]!.childMaxExcess).toBe(-20);
      expect(census[0]!.nPos2).toBe(1);
    });
  });

  describe('childGateArms', () => {
    it('returns the five child-excess arms then the twelve ratio-sparse arms', () => {
      const arms = childGateArms();
      expect(arms).toHaveLength(17);
      expect(childGateLabel(arms[0]!)).toBe('childExcess:0.5');
      expect(childGateLabel(arms[4]!)).toBe('childExcess:2');
      expect(childGateLabel(arms[5]!)).toBe('ratioSparse:2:1');
      expect(childGateLabel(arms[16]!)).toBe('ratioSparse:5:3');
    });
  });

  describe('childGateFires', () => {
    it('refuses an entry with no positive excess', () => {
      expect(childGateFires(entry({ excess: 0, childMaxExcess: 5 }), CHILD_GATE)).toBe(false);
    });

    it('fires on a child excess share at or above the threshold', () => {
      expect(childGateFires(entry({ excess: 10, childMaxExcess: 6 }), CHILD_GATE)).toBe(true);
      expect(childGateFires(entry({ excess: 10, childMaxExcess: 4 }), CHILD_GATE)).toBe(false);
    });

    it('fires when the ratio reaches R and the sparse tail is at most k', () => {
      expect(childGateFires(entry({ ratio: 2, nPos2: 1 }), RATIO_GATE)).toBe(true);
      expect(childGateFires(entry({ ratio: 1.9, nPos2: 1 }), RATIO_GATE)).toBe(false);
      expect(childGateFires(entry({ ratio: 3, nPos2: 2 }), RATIO_GATE)).toBe(false);
    });
  });

  describe('fanoutGateOrder', () => {
    it('keeps the published order when the case carries no entries', () => {
      const one = screenCase('c', ['a'], [candidate('a', 1), candidate('b', 0.5)]);
      expect(fanoutGateOrder(one, CHILD_GATE)).toEqual(['a', 'b']);
    });

    it('keeps the published order when no entry fires', () => {
      const one = screenCase(
        'c',
        ['a'],
        [candidate('a', 1), candidate('b', 0.5)],
        [entry({ childMaxExcess: 0 })],
      );
      expect(fanoutGateOrder(one, CHILD_GATE)).toEqual(['a', 'b']);
    });

    it('subtracts the fired entry credit and re-sorts by score then service id', () => {
      const fired = entry({ id: 'head', childMaxExcess: 3.5 });
      const one = screenCase(
        'c',
        ['truth'],
        [candidate('head', 2, 1), candidate('truth', 1.5), candidate('tail', 0.5)],
        [fired],
      );
      // head becomes 1.0: truth 1.5 first, head 1.0 second, tail 0.5 last.
      expect(fanoutGateOrder(one, CHILD_GATE)).toEqual(['truth', 'head', 'tail']);
    });

    it('breaks a rescored tie by service id ascending', () => {
      const fired = entry({ id: 'e', childMaxExcess: 3.5 });
      const one = screenCase('c', ['e'], [candidate('e', 2, 1), candidate('a', 1)], [fired]);
      // Both at 1.0: id ascending names 'a' first.
      expect(fanoutGateOrder(one, CHILD_GATE)).toEqual(['a', 'e']);
    });

    it('never adds to a candidate score when the credit is negative', () => {
      const fired = entry({ id: 'e', childMaxExcess: 3.5 });
      const one = screenCase('c', ['t'], [candidate('e', 2, -1), candidate('t', 1.5)], [fired]);
      // e stays at 2, ahead of t 1.5; the gate still re-sorts the case.
      expect(fanoutGateOrder(one, CHILD_GATE)).toEqual(['e', 't']);
    });
  });

  describe('screenFanoutChild', () => {
    it('skips cases with no candidates and reads the published order when arm is undefined', () => {
      const empty = screenCase('empty', [], []);
      const one = screenCase('c', ['a'], [candidate('a', 1), candidate('b', 2)]);
      const reading = screenFanoutChild([empty, one], undefined);
      expect(reading.cases).toBe(2);
      expect(reading.scored).toBe(1);
      expect(reading.top1).toBe(1);
      expect(reading.reach).toBe(0);
      expect(reading.moved).toBe(0);
    });

    it('counts a gain when the fired entry falls below the truth', () => {
      const one = screenCase(
        'c',
        ['t'],
        [candidate('e', 2, 1), candidate('t', 1.5)],
        [entry({ id: 'e', childMaxExcess: 3.5 })],
      );
      const reading = screenFanoutChild([one], CHILD_GATE);
      expect(reading.reach).toBe(1);
      expect(reading.top1).toBe(1);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(0);
      expect(reading.moved).toBe(1);
    });

    it('counts a loss when the credited head was the accepted answer', () => {
      const one = screenCase(
        'c',
        ['h'],
        [candidate('h', 2, 1), candidate('x', 1.5)],
        [entry({ id: 'h', childMaxExcess: 3.5 })],
      );
      const reading = screenFanoutChild([one], CHILD_GATE);
      expect(reading.top1).toBe(0);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(1);
      expect(reading.moved).toBe(1);
    });

    it('counts no cut when the accepted answer is not in the candidate list', () => {
      const one = screenCase('c', ['ghost'], [candidate('a', 1), candidate('b', 0.5)]);
      const reading = screenFanoutChild([one], undefined);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(0);
      expect(reading.top5).toBe(0);
    });

    it('counts a move with no gain or loss when the new head is also wrong', () => {
      const one = screenCase(
        'c',
        ['t'],
        [candidate('e', 2, 1), candidate('x', 1.8), candidate('t', 0.1)],
        [entry({ id: 'e', childMaxExcess: 3.5 })],
      );
      const reading = screenFanoutChild([one], CHILD_GATE);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(0);
      expect(reading.moved).toBe(1);
      expect(reading.top3).toBe(1);
    });
  });

  describe('screenFanoutResort', () => {
    it('reads the weight-0 re-sort, skipping empty cases', () => {
      const empty = screenCase('empty', [], []);
      const gain = screenCase('gain', ['a'], [candidate('b', 1), candidate('a', 2)]);
      const loss = screenCase('loss', ['z'], [candidate('z', 1), candidate('a', 2)]);
      const tie = screenCase('tie', ['b'], [candidate('b', 1), candidate('a', 1)]);
      const miss = screenCase('miss', ['ghost'], [candidate('b', 1), candidate('a', 2)]);
      const dup = screenCase('dup', ['a'], [candidate('a', 1), candidate('a', 1)]);
      const reading = screenFanoutResort([empty, gain, loss, tie, miss, dup]);
      expect(reading.scored).toBe(5);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(2);
      expect(reading.moved).toBe(4);
      expect(reading.top1).toBe(2);
      expect(reading.top3).toBe(4);
      expect(reading.reach).toBe(0);
    });
  });

  describe('screenFanoutGrid', () => {
    it('returns the published baseline and one row per arm', () => {
      const one = screenCase(
        'c',
        ['t'],
        [candidate('e', 2, 1), candidate('t', 1.5)],
        [entry({ id: 'e', excess: 10, childMaxExcess: 5, ratio: 2, nPos2: 1 })],
      );
      const grid = screenFanoutGrid([one]);
      expect(grid.baseline.top1).toBe(0);
      expect(grid.rows).toHaveLength(17);
      expect(grid.rows[0]!.label).toBe('childExcess:0.5');
      expect(grid.rows[0]!.reading.top1).toBe(1);
      expect(grid.rows[0]!.reading.gains).toBe(1);
      const ratioRow = grid.rows.find((row) => row.label === 'ratioSparse:2:1')!;
      expect(ratioRow.reading.top1).toBe(1);
      const strict = grid.rows.find((row) => row.label === 'childExcess:2')!;
      expect(strict.reading.top1).toBe(0);
    });
  });
});
