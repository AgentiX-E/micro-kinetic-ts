/**
 * The relaxed-rank base-anomaly screen's arithmetic: tallies, fault-type cells, per-case identity against the
 * closing artifact, flips and the pre-registered gates (H2 / H3).
 *
 * @module __tests__/base-anomaly-screen
 */

import { describe, expect, it } from 'vitest';

import {
  CLEAR_BAR,
  PUBLISHED_IDENTITY,
  SCREEN_CASES,
  faultCells,
  identityMismatches,
  isHitAt,
  screenBaseAnomaly,
  tallyTop,
} from '../src/base-anomaly-screen.js';
import type { RecordedPerCase } from '../src/base-order-screen.js';

const FILLER = ['a', 'b', 'c', 'd', 'e'] as const;

function row(
  datapack: string,
  faultType: string,
  accepted: readonly string[],
  ranked: readonly string[],
  truthRank = 1,
): RecordedPerCase {
  return { datapack, faultType, accepted, ranked, truthRank };
}

/** A ranked list of five fillers, with the truth placed at `hitRank` (or absent when `hitRank` is out of range). */
function rankedAt(hitRank: number): readonly string[] {
  if (hitRank < 0 || hitRank >= 5) return [...FILLER];
  return FILLER.map((service, index) => (index === hitRank ? 'svc' : service));
}

/** The 1 422-case panel with the requested Top@1 / Top@3 / Top@5 profile. */
function panel(
  hitRankAt: (index: number) => number,
  faultTypeAt: (index: number) => string = (index) => (index % 2 === 0 ? 'Alpha' : 'Beta'),
): RecordedPerCase[] {
  return Array.from({ length: SCREEN_CASES }, (_, index) =>
    row(
      `case-${String(index).padStart(4, '0')}`,
      faultTypeAt(index),
      ['svc'],
      rankedAt(hitRankAt(index)),
    ),
  );
}

/** The published profile: 1 400 / 1 409 / 1 416. */
function identityRankAt(index: number): number {
  if (index < 1400) return 0;
  if (index < 1409) return 1;
  if (index < 1416) return 3;
  return 9;
}

const IDENTITY = panel(identityRankAt);

describe('the constants', () => {
  it('states the pre-registered numbers', () => {
    expect(PUBLISHED_IDENTITY).toEqual({ top1: 1400, top3: 1409, top5: 1416 });
    expect(CLEAR_BAR).toEqual({ top1: 1401, top3: 1409, top5: 1416 });
    expect(SCREEN_CASES).toBe(1422);
  });
});

describe('isHitAt and tallyTop', () => {
  it('counts a hit only when the truth is inside the prefix', () => {
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(0)), 1)).toBe(true);
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(1)), 1)).toBe(false);
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(1)), 3)).toBe(true);
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(2)), 3)).toBe(true);
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(2)), 5)).toBe(true);
    expect(isHitAt(row('x', 'T', ['svc'], rankedAt(5)), 5)).toBe(false);
    expect(isHitAt(row('x', 'T', ['svc'], []), 5)).toBe(false);
    // A second accepted label counts as a hit too (network faults carry both endpoints).
    expect(isHitAt(row('x', 'T', ['other', 'svc'], rankedAt(0)), 1)).toBe(true);
  });

  it('tallies Top@1, Top@3 and Top@5 over a list', () => {
    const rows = [
      row('a', 'T', ['svc'], rankedAt(0)),
      row('b', 'T', ['svc'], rankedAt(1)),
      row('c', 'T', ['svc'], rankedAt(2)),
      row('d', 'T', ['svc'], rankedAt(9)),
      row('e', 'T', ['svc'], []),
    ];
    expect(tallyTop(rows)).toEqual({ top1: 1, top3: 3, top5: 3 });
  });
});

describe('faultCells', () => {
  it('keeps the fault types in first-seen order with totals and Top@1 counts', () => {
    const cells = faultCells([
      row('a', 'Beta', ['svc'], rankedAt(0)),
      row('b', 'Alpha', ['svc'], rankedAt(1)),
      row('c', 'Beta', ['svc'], rankedAt(9)),
    ]);
    expect(cells).toEqual([
      { faultType: 'Beta', total: 2, top1: 1 },
      { faultType: 'Alpha', total: 1, top1: 0 },
    ]);
  });
});

describe('identityMismatches', () => {
  const base = [row('a', 'T', ['svc'], rankedAt(0)), row('b', 'T', ['svc'], rankedAt(1))];

  it('is empty when the two populations agree case for case', () => {
    expect(
      identityMismatches(
        base,
        base.map((entry) => ({ ...entry })),
      ),
    ).toEqual([]);
  });

  it('names the case whose published order moved', () => {
    const closed = base.map((entry) => ({ ...entry }));
    closed[1] = row('b', 'T', ['svc'], rankedAt(0));
    expect(identityMismatches(base, closed)).toEqual(['b']);
  });

  it('names the case whose accepted labels moved', () => {
    const closed = base.map((entry) => ({ ...entry }));
    closed[0] = row('a', 'T', ['other'], rankedAt(0));
    expect(identityMismatches(base, closed)).toEqual(['a']);
  });

  it('treats a fault-type change as the row being absent from both sides', () => {
    const closed = base.map((entry) => ({ ...entry }));
    closed[0] = row('a', 'OtherType', ['svc'], rankedAt(0));
    expect(identityMismatches(base, closed)).toEqual([
      'a: absent from the closing artifact',
      'a: absent from the identity arm',
    ]);
  });

  it('reports a case present on one side only', () => {
    expect(identityMismatches([base[0]!, base[1]!], [base[0]!])).toEqual([
      'b: absent from the closing artifact',
    ]);
    expect(identityMismatches([base[0]!], [base[0]!, base[1]!])).toEqual([
      'b: absent from the identity arm',
    ]);
  });
});

describe('screenBaseAnomaly', () => {
  it('refuses a proposal that changes nothing on a reproduced identity arm', () => {
    const reading = screenBaseAnomaly(IDENTITY, IDENTITY, IDENTITY);
    expect(reading.cases).toBe(SCREEN_CASES);
    expect(reading.identity).toEqual({ top1: 1400, top3: 1409, top5: 1416 });
    expect(reading.proposal).toEqual({ top1: 1400, top3: 1409, top5: 1416 });
    expect(reading.cells).toEqual([
      { faultType: 'Alpha', total: 711, identityTop1: 700, proposalTop1: 700, delta: 0 },
      { faultType: 'Beta', total: 711, identityTop1: 700, proposalTop1: 700, delta: 0 },
    ]);
    expect(reading.gains).toEqual([]);
    expect(reading.losses).toEqual([]);
    expect(reading.identityMismatches).toEqual([]);
    expect(reading.hypotheses).toEqual({
      H2IdentityTotals: true,
      H2IdentityCaseExact: true,
      H3Top1: false,
      H3NoCellLoss: true,
      H3Top3: true,
      H3Top5: true,
      clears: false,
    });
  });

  it('clears one gained case when every pre-registered clause holds', () => {
    const proposal = panel((index) => (index === 1416 ? 0 : identityRankAt(index)));
    const reading = screenBaseAnomaly(IDENTITY, proposal, IDENTITY);
    expect(reading.proposal).toEqual({ top1: 1401, top3: 1410, top5: 1417 });
    expect(reading.gains).toEqual([
      {
        datapack: 'case-1416',
        faultType: 'Alpha',
        accepted: ['svc'],
        identityHead: 'a',
        proposalHead: 'svc',
      },
    ]);
    expect(reading.losses).toEqual([]);
    expect(reading.hypotheses).toEqual({
      H2IdentityTotals: true,
      H2IdentityCaseExact: true,
      H3Top1: true,
      H3NoCellLoss: true,
      H3Top3: true,
      H3Top5: true,
      clears: true,
    });
  });

  it('refuses a gain that costs another fault-type cell', () => {
    // Two gains in Alpha (indices 1416 and 1418 are even) and one lost Beta head (index 1399 is odd):
    // Top@1 still rises to 1 401, but Beta's cell drops by one.
    const proposal = panel((index) => {
      if (index === 1416 || index === 1418) return 0;
      if (index === 1399) return 9;
      return identityRankAt(index);
    });
    const reading = screenBaseAnomaly(IDENTITY, proposal, IDENTITY);
    expect(reading.proposal.top1).toBe(1401);
    expect(reading.cells).toEqual([
      { faultType: 'Alpha', total: 711, identityTop1: 700, proposalTop1: 702, delta: 2 },
      { faultType: 'Beta', total: 711, identityTop1: 700, proposalTop1: 699, delta: -1 },
    ]);
    expect(reading.gains.map((flip) => flip.datapack)).toEqual(['case-1416', 'case-1418']);
    expect(reading.losses.map((flip) => flip.datapack)).toEqual(['case-1399']);
    expect(reading.hypotheses.H3Top1).toBe(true);
    expect(reading.hypotheses.H3NoCellLoss).toBe(false);
    expect(reading.hypotheses.clears).toBe(false);
  });

  it('refuses a proposal that gains Top@1 but loses Top@3', () => {
    // One gained head at 1416 and two rank-1 hits pushed to rank 3: Top@3 = 1409 + 1 - 2 = 1408.
    const proposal = panel((index) => {
      if (index === 1416) return 0;
      if (index === 1400 || index === 1401) return 3;
      return identityRankAt(index);
    });
    const reading = screenBaseAnomaly(IDENTITY, proposal, IDENTITY);
    expect(reading.proposal).toEqual({ top1: 1401, top3: 1408, top5: 1417 });
    expect(reading.hypotheses).toEqual({
      H2IdentityTotals: true,
      H2IdentityCaseExact: true,
      H3Top1: true,
      H3NoCellLoss: true,
      H3Top3: false,
      H3Top5: true,
      clears: false,
    });
  });

  it('refuses a proposal that gains Top@1 but loses Top@5', () => {
    // One gained head at 1416 and two rank-2 hits pushed outside five: Top@5 = 1416 + 1 - 2 = 1415.
    const proposal = panel((index) => {
      if (index === 1416) return 0;
      if (index === 1414 || index === 1415) return 9;
      return identityRankAt(index);
    });
    const reading = screenBaseAnomaly(IDENTITY, proposal, IDENTITY);
    expect(reading.proposal).toEqual({ top1: 1401, top3: 1410, top5: 1415 });
    expect(reading.hypotheses.H3Top1).toBe(true);
    expect(reading.hypotheses.H3NoCellLoss).toBe(true);
    expect(reading.hypotheses.H3Top3).toBe(true);
    expect(reading.hypotheses.H3Top5).toBe(false);
    expect(reading.hypotheses.clears).toBe(false);
  });

  it('refuses a non-identity replay on the counts', () => {
    // Identity arm loses one head against the published profile: H2 fails on the totals.
    const brokenIdentity = panel((index) => (index === 0 ? 9 : identityRankAt(index)));
    const reading = screenBaseAnomaly(brokenIdentity, brokenIdentity, IDENTITY);
    expect(reading.identity.top1).toBe(1399);
    expect(reading.hypotheses.H2IdentityTotals).toBe(false);
    expect(reading.hypotheses.H2IdentityCaseExact).toBe(false);
    expect(reading.hypotheses.clears).toBe(false);
  });

  it('refuses an identity arm that matches the counts but not the closing artifact case for case', () => {
    const closed = IDENTITY.map((entry) => ({ ...entry }));
    closed[3] = row('case-0003', 'Beta', ['svc'], rankedAt(1));
    const reading = screenBaseAnomaly(
      IDENTITY,
      panel((index) => (index === 1416 ? 0 : identityRankAt(index))),
      closed,
    );
    expect(reading.hypotheses.H2IdentityTotals).toBe(true);
    expect(reading.hypotheses.H2IdentityCaseExact).toBe(false);
    expect(reading.identityMismatches).toEqual(['case-0003']);
    expect(reading.hypotheses.clears).toBe(false);
  });

  it('refuses an identity arm whose population is not the 1 422-case panel', () => {
    const closed = IDENTITY.slice(0, 1420);
    const reading = screenBaseAnomaly(closed, closed, closed);
    expect(reading.cases).toBe(1420);
    expect(reading.identity).toEqual({ top1: 1400, top3: 1409, top5: 1416 });
    expect(reading.hypotheses.H2IdentityTotals).toBe(false);
    expect(reading.hypotheses.H2IdentityCaseExact).toBe(true);
    expect(reading.hypotheses.clears).toBe(false);
  });

  it('records a flip whose head is absent from a five-wide row as null', () => {
    const before = [row('tiny', 'T', ['svc'], [])];
    const after = [row('tiny', 'T', ['svc'], ['svc'])];
    const gained = screenBaseAnomaly(before, after, before);
    expect(gained.gains).toEqual([
      {
        datapack: 'tiny',
        faultType: 'T',
        accepted: ['svc'],
        identityHead: null,
        proposalHead: 'svc',
      },
    ]);
    const lost = screenBaseAnomaly(after, before, after);
    expect(lost.losses).toEqual([
      {
        datapack: 'tiny',
        faultType: 'T',
        accepted: ['svc'],
        identityHead: 'svc',
        proposalHead: null,
      },
    ]);
  });

  it('refuses two arms that are not the same population in the same order', () => {
    expect(() => screenBaseAnomaly(IDENTITY.slice(0, 2), IDENTITY.slice(0, 1), IDENTITY)).toThrow(
      /arms carry different case counts \(2 vs 1\)/,
    );
    const shifted = IDENTITY.slice(0, 2).map((entry, index) =>
      index === 1 ? { ...entry, datapack: 'other' } : entry,
    );
    expect(() => screenBaseAnomaly(IDENTITY.slice(0, 2), shifted, IDENTITY)).toThrow(
      /arms disagree on the case at index 1 \(case-0001 vs other\)/,
    );
  });
});
