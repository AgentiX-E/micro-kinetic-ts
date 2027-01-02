import { describe, expect, it } from 'vitest';

import type { RawLatCase } from '../src/lat-carrier-census.js';
import {
  CALLER_RISE_RATIOS,
  FSE26_BASELINE_SHRINK_MS,
  MAGNITUDE_POST_MS,
  OWN_SHARE_TAUS,
  RESIDUAL_RATIOS,
  computeLatGateEntries,
  latGateArms,
  latGateLabel,
  latGateOrder,
  screenLatCredit,
  screenLatCreditGrid,
  screenLatResort,
  type LatGateArm,
  type LatGateEntry,
  type LatScreenCandidate,
  type LatScreenCase,
} from '../src/lat-credit-screen.js';

/** A credited candidate with overridable fields. */
function candidate(
  service: string,
  score: number,
  latCredit = 0,
  selfShare = 1,
): LatScreenCandidate {
  return { service, score, latCredit, selfShare };
}

/** A gate entry with overridable fields. */
function entry(id: string, overrides: Partial<LatGateEntry> = {}): LatGateEntry {
  return { id, shrunkIn: 10, shrunkOut: 0, postMs: 500, callerShrunkIn: 0, ...overrides };
}

function screenCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly LatScreenCandidate[],
  entries: readonly LatGateEntry[] = [],
): LatScreenCase {
  return { datapack, accepted, candidates, entries };
}

const OWN: LatGateArm = { family: 'ownShare', tau: 0.9 };
const RESIDUAL: LatGateArm = { family: 'residual', ratio: 1 };
const MAGNITUDE: LatGateArm = { family: 'magnitude', postMs: 300 };
const CALLER: LatGateArm = { family: 'callerRise', ratio: 1 };

describe('lat-credit-screen', () => {
  describe('arms and labels', () => {
    it('enumerates the four families in order with the pre-registered counts', () => {
      const arms = latGateArms();
      expect(arms).toHaveLength(12);
      expect(arms.filter((arm) => arm.family === 'ownShare')).toHaveLength(OWN_SHARE_TAUS.length);
      expect(arms.filter((arm) => arm.family === 'residual')).toHaveLength(RESIDUAL_RATIOS.length);
      expect(arms.filter((arm) => arm.family === 'magnitude')).toHaveLength(
        MAGNITUDE_POST_MS.length,
      );
      expect(arms.filter((arm) => arm.family === 'callerRise')).toHaveLength(
        CALLER_RISE_RATIOS.length,
      );
      expect(arms[0]).toEqual({ family: 'ownShare', tau: 0.5 });
      expect(arms[arms.length - 1]).toEqual({ family: 'callerRise', ratio: 1.5 });
    });

    it('labels every family with its threshold', () => {
      expect(latGateLabel({ family: 'ownShare', tau: 0.5 })).toBe('ownShare:0.5');
      expect(latGateLabel({ family: 'residual', ratio: 1.5 })).toBe('residual:1.5');
      expect(latGateLabel({ family: 'magnitude', postMs: 100 })).toBe('magnitude:100');
      expect(latGateLabel({ family: 'callerRise', ratio: 2 })).toBe('callerRise:2');
    });
  });

  describe('computeLatGateEntries', () => {
    it('returns empty for a case with no admitted edges', () => {
      const raw: RawLatCase = { metrics: { a: 1 }, traceEdgeLatency: [] };
      expect(computeLatGateEntries(raw)).toEqual([]);
    });

    it('returns empty when traceEdgeLatency is absent', () => {
      const raw: RawLatCase = { metrics: { a: 1 } };
      expect(computeLatGateEntries(raw)).toEqual([]);
    });

    it('replays the inbound, outbound and caller statistics under the 3 ms shrink', () => {
      const raw: RawLatCase = {
        metrics: { s: 1, c: 1, d: 1 },
        traceEdgeLatency: [
          ['s', 'c', 10, 30],
          ['c', 'd', 10, 20],
          ['s', 'd', 10, 15],
        ],
      };
      const entries = computeLatGateEntries(raw);
      expect(entries).toHaveLength(2);
      expect(entries[0]!.id).toBe('c');
      expect(entries[0]!.shrunkIn).toBeCloseTo(33 / 13, 12);
      expect(entries[0]!.shrunkOut).toBeCloseTo(23 / 13, 12);
      expect(entries[0]!.postMs).toBe(30);
      expect(entries[0]!.callerShrunkIn).toBe(0);
      expect(entries[1]!.id).toBe('d');
      expect(entries[1]!.shrunkIn).toBeCloseTo(23 / 13, 12);
      expect(entries[1]!.shrunkOut).toBe(0);
      expect(entries[1]!.postMs).toBe(20);
      expect(entries[1]!.callerShrunkIn).toBeCloseTo(33 / 13, 12);
    });

    it('honours a zero baseline shrink', () => {
      const raw: RawLatCase = {
        metrics: { s: 1, c: 1 },
        traceEdgeLatency: [['s', 'c', 10, 40]],
      };
      const entries = computeLatGateEntries(raw, 0);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.shrunkIn).toBe(4);
      expect(entries[0]!.shrunkOut).toBe(0);
      expect(FSE26_BASELINE_SHRINK_MS).toBe(3);
    });

    it('skips an unadmitted edge while keeping the admitted ones', () => {
      const raw: RawLatCase = {
        metrics: { s: 1, c: 1 },
        traceEdgeLatency: [
          ['s', 's', 10, 100],
          ['s', 'unknown', 10, 100],
          ['s', 'c', 0, 100],
          ['s', 'c', 10, 40],
        ],
      };
      const entries = computeLatGateEntries(raw);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.id).toBe('c');
      expect(entries[0]!.shrunkIn).toBeCloseTo(43 / 13, 12);
      expect(entries[0]!.postMs).toBe(40);
    });
  });

  describe('latGateOrder', () => {
    it('returns the published order when no gate fires', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5), candidate('b', 1, 0.5)],
        [entry('a', { shrunkIn: 20, shrunkOut: 0, postMs: 1000 }), entry('b')],
      );
      expect(latGateOrder(one, OWN)).toEqual(['a', 'b']);
    });

    it('subtracts the lat credit of a fired candidate and re-sorts by score', () => {
      const one = screenCase(
        'case-a',
        ['b'],
        [candidate('a', 2, 0.6, 0.4), candidate('b', 1.5, 0.6, 1)],
        [],
      );
      expect(latGateOrder(one, OWN)).toEqual(['b', 'a']);
    });

    it('orders a score tie by service id ascending', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('b', 1.5, 0.5, 0.4), candidate('a', 2, 0.5, 0.4)],
        [],
      );
      // Both candidates fire; both end at 1.5, and the id order puts `a` first.
      expect(latGateOrder(one, OWN)).toEqual(['a', 'b']);
    });

    it('orders two fired candidates with equal scores by id when the larger id is first', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 0.4), candidate('b', 2, 0.5, 0.4)],
        [],
      );
      expect(latGateOrder(one, OWN)).toEqual(['a', 'b']);
    });

    it('keeps the comparing result zero for two identical entries', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 0.4), candidate('a', 2, 0.5, 0.4)],
        [],
      );
      expect(latGateOrder(one, OWN)).toEqual(['a', 'a']);
    });

    it('does not fire on a candidate that carries no lat credit', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0, 0), candidate('b', 1, 0, 0)],
        [entry('a', { shrunkIn: 1, postMs: 1 })],
      );
      expect(latGateOrder(one, RESIDUAL)).toEqual(['a', 'b']);
      expect(latGateOrder(one, MAGNITUDE)).toEqual(['a', 'b']);
      expect(latGateOrder(one, CALLER)).toEqual(['a', 'b']);
    });

    it('does not fire when the credited candidate has no entry', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1, 0.5, 1)],
        [],
      );
      expect(latGateOrder(one, RESIDUAL)).toEqual(['a', 'b']);
      expect(latGateOrder(one, MAGNITUDE)).toEqual(['a', 'b']);
      expect(latGateOrder(one, CALLER)).toEqual(['a', 'b']);
    });

    it('fires the residual gate when the inbound rise is forwarded (outbound max floor at 1)', () => {
      const below = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { shrunkIn: 1.1, shrunkOut: 1.2 })],
      );
      expect(latGateOrder(below, { family: 'residual', ratio: 1 })).toEqual(['b', 'a']);
      const floored = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { shrunkIn: 1, shrunkOut: 0 })],
      );
      // shrunkIn 1 <= 1 × max(0, 1): fires.
      expect(latGateOrder(floored, { family: 'residual', ratio: 1 })).toEqual(['b', 'a']);
      const kept = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.4, 0, 1)],
        [entry('a', { shrunkIn: 1.01, shrunkOut: 0 })],
      );
      expect(latGateOrder(kept, { family: 'residual', ratio: 1 })).toEqual(['a', 'b']);
    });

    it('fires the magnitude gate only below the post-mean threshold', () => {
      const fired = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { postMs: 299 })],
      );
      expect(latGateOrder(fired, MAGNITUDE)).toEqual(['b', 'a']);
      const kept = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { postMs: 300 })],
      );
      expect(latGateOrder(kept, MAGNITUDE)).toEqual(['a', 'b']);
    });

    it('fires the caller-rise gate when the caller is at least as slow as the candidate', () => {
      const fired = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { shrunkIn: 5, callerShrunkIn: 5 })],
      );
      expect(latGateOrder(fired, CALLER)).toEqual(['b', 'a']);
      const kept = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { shrunkIn: 5, callerShrunkIn: 4.9 })],
      );
      expect(latGateOrder(kept, CALLER)).toEqual(['a', 'b']);
    });

    it('fires the own-share gate below tau only', () => {
      const fired = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 0.5), candidate('b', 1.6, 0, 1)],
        [],
      );
      expect(latGateOrder(fired, OWN)).toEqual(['b', 'a']);
      const kept = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 0.9), candidate('b', 1.6, 0, 1)],
        [],
      );
      expect(latGateOrder(kept, OWN)).toEqual(['a', 'b']);
    });
  });

  describe('screenLatCredit', () => {
    it('skips a case with no candidates', () => {
      const reading = screenLatCredit([screenCase('empty', ['a'], [])], OWN);
      expect(reading).toEqual({
        cases: 1,
        scored: 0,
        reach: 0,
        top1: 0,
        top3: 0,
        top5: 0,
        gains: 0,
        losses: 0,
        moved: 0,
      });
    });

    it('reads the published order when no arm is given', () => {
      const one = screenCase(
        'case-a',
        ['b'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1, 0, 1), candidate('c', 0.5, 0, 1)],
        [],
      );
      const reading = screenLatCredit([one], undefined);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(1);
      expect(reading.top5).toBe(1);
      expect(reading.reach).toBe(0);
    });

    it('counts a gain, a top-three hit and a move', () => {
      const gain = screenCase(
        'case-a',
        ['b'],
        [candidate('a', 2, 0.8, 0.4), candidate('b', 1.6, 0, 1)],
        [],
      );
      const reading = screenLatCredit([gain], OWN);
      expect(reading.top1).toBe(1);
      expect(reading.top3).toBe(1);
      expect(reading.top5).toBe(1);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(0);
      expect(reading.moved).toBe(1);
      expect(reading.reach).toBe(1);
    });

    it('counts a loss when the gate removes a correct head', () => {
      const loss = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.8, 0.4), candidate('b', 1.6, 0, 1)],
        [],
      );
      const reading = screenLatCredit([loss], OWN);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(1);
      expect(reading.top5).toBe(1);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(1);
      expect(reading.moved).toBe(1);
    });

    it('records a miss beyond the top five without a move', () => {
      const far = screenCase(
        'case-a',
        ['z'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.5, 0, 1), candidate('c', 1, 0, 1)],
        [],
      );
      const reading = screenLatCredit([far], OWN);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(0);
      expect(reading.top5).toBe(0);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(0);
      expect(reading.moved).toBe(0);
    });

    it('reports reach through a fired entry-backed gate', () => {
      const one = screenCase(
        'case-a',
        ['b'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1.6, 0, 1)],
        [entry('a', { shrunkIn: 1, shrunkOut: 0 })],
      );
      const reading = screenLatCredit([one], RESIDUAL);
      expect(reading.reach).toBe(1);
      expect(reading.top1).toBe(1);
      expect(reading.gains).toBe(1);
      expect(reading.moved).toBe(1);
    });

    it('leaves an unchallenged case untouched with zero reach', () => {
      const quiet = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1, 0, 1)],
        [],
      );
      const reading = screenLatCredit([quiet], OWN);
      expect(reading.top1).toBe(1);
      expect(reading.top3).toBe(1);
      expect(reading.top5).toBe(1);
      expect(reading.reach).toBe(0);
      expect(reading.moved).toBe(0);
      expect(reading.gains).toBe(0);
      expect(reading.losses).toBe(0);
    });
  });

  describe('screenLatResort', () => {
    it('skips a case with no candidates and counts an empty population', () => {
      const reading = screenLatResort([screenCase('empty', ['a'], [])]);
      expect(reading.scored).toBe(0);
      expect(reading.top1).toBe(0);
    });

    it('counts gains and losses against the published order', () => {
      const gain = screenCase(
        'case-a',
        ['b'],
        [candidate('a', 1.5, 0.5), candidate('b', 2, 0)],
        [],
      );
      const loss = screenCase(
        'case-b',
        ['a'],
        [candidate('a', 1.5, 0.5), candidate('b', 2, 0)],
        [],
      );
      const reading = screenLatResort([gain, loss]);
      expect(reading.scored).toBe(2);
      expect(reading.top1).toBe(1);
      expect(reading.gains).toBe(1);
      expect(reading.losses).toBe(1);
      expect(reading.moved).toBe(2);
      expect(reading.reach).toBe(0);
    });

    it('leaves an already sorted case unmoved and misses beyond the top five', () => {
      const one = screenCase(
        'case-a',
        ['z'],
        [candidate('a', 2, 0, 1), candidate('b', 1, 0, 1)],
        [],
      );
      const reading = screenLatResort([one]);
      expect(reading.top1).toBe(0);
      expect(reading.top3).toBe(0);
      expect(reading.top5).toBe(0);
      expect(reading.moved).toBe(0);
    });

    it('orders equal scores by service id', () => {
      const tie = screenCase(
        'case-a',
        ['a'],
        [candidate('b', 1, 0, 1), candidate('a', 1, 0, 1)],
        [],
      );
      const reading = screenLatResort([tie]);
      expect(reading.top1).toBe(1);
      expect(reading.moved).toBe(1);
    });
  });

  describe('screenLatCreditGrid', () => {
    it('reports the published baseline and one row per arm', () => {
      const one = screenCase(
        'case-a',
        ['a'],
        [candidate('a', 2, 0.5, 1), candidate('b', 1, 0, 1)],
        [],
      );
      const grid = screenLatCreditGrid([one]);
      expect(grid.baseline.top1).toBe(1);
      expect(grid.rows).toHaveLength(12);
      expect(grid.rows.map((row) => row.label)).toEqual([
        'ownShare:0.5',
        'ownShare:0.8',
        'ownShare:0.9',
        'ownShare:1',
        'residual:1',
        'residual:1.5',
        'residual:2',
        'magnitude:100',
        'magnitude:300',
        'magnitude:1000',
        'callerRise:1',
        'callerRise:1.5',
      ]);
    });
  });
});
