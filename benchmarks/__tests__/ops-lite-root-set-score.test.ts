/**
 * Tests for the GT-faithful root-SET scores.
 *
 * OpenRCA 2.0 (arXiv:2606.27154) defines Exact Match over a predicted root-cause SET, not a single Top-1
 * answer. A previous revision's `rootExactMatch` is a single-answer reading (it credits only a one-root case whose
 * Top-1 is that root). This module keeps the readings DISTINCT so a headline number is never mislabelled:
 *   - `rootSetExactMatch(row, k)`  — strict set equality of top-k against the whole root set;
 *   - `rootSetCoverage(row, k)`    — recall-family: is the whole root set contained in top-k?
 *   - `oracleRootSetExactMatch`    — upper bound, chooses k=|roots| using ground truth (NOT a fair score).
 *
 * The RED tests pin that a two-root hybrid with both roots in the top-2 is NOT a single-answer EM, IS a strict
 * set EM at k=2, and IS covered@2 — a distinction the 394 scorer does not expose.
 */

import { describe, expect, it } from 'vitest';

import { rootExactMatch, type ProcessGroundTruth } from '../src/ops-lite-process-score.js';
import {
  formatRootSetScore,
  oracleRootSetExactMatch,
  rootSetCoverage,
  rootSetExactMatch,
  scoreRootSets,
  type RootSetCase,
} from '../src/ops-lite-root-set-score.js';

/** A case with a tunable root set and ranking; gt overrides may be partial (merged onto the fixture). */
type RootSetOverride = Omit<Partial<RootSetCase>, 'gt'> & {
  readonly gt?: Partial<ProcessGroundTruth>;
};

function cse(over: RootSetOverride = {}): RootSetCase {
  const baseGt = {
    rootComponents: ['service|profile'],
    componentToService: { 'service|profile': 'profile', 'service|geo': 'geo' },
    edges: [],
  };
  const { gt: _gtOverride, ...rest } = over;
  return {
    datapack: 'batch-AAA',
    ranked: ['profile', 'frontend', 'db'],
    ...rest,
    gt: over.gt ? { ...baseGt, ...over.gt } : baseGt,
  };
}

function twoRoot(): RootSetCase {
  return cse({
    ranked: ['geo', 'profile', 'frontend'],
    gt: {
      rootComponents: ['service|profile', 'service|geo'],
      componentToService: { 'service|profile': 'profile', 'service|geo': 'geo' },
      edges: [],
    },
  });
}

describe('RED: the distinction a previous revision could not express', () => {
  it('a two-root hybrid with both roots in top-2 is not a single-answer EM', () => {
    // Formalises WHY 394 reports 45.9%: its single-answer reader cannot credit a two-root case.
    expect(rootExactMatch(twoRoot())).toBe(false);
  });

  it('the same case IS a strict set EM at k=2 and IS covered@2', () => {
    expect(rootSetExactMatch(twoRoot(), 2)).toBe(true);
    expect(rootSetCoverage(twoRoot(), 2)).toBe(true);
    expect(rootSetCoverage(twoRoot(), 1)).toBe(false);
  });
});

describe('rootSetExactMatch (strict set equality of top-k)', () => {
  it('is true for a single root ranked first at k=1', () => {
    expect(rootSetExactMatch(cse(), 1)).toBe(true);
  });

  it('is false at k=2 for a single root: top-2 has an extra claim', () => {
    // Strict set equality: {profile, frontend} != {profile}.
    expect(rootSetExactMatch(cse(), 2)).toBe(false);
  });

  it('is false when k is smaller than the root set', () => {
    expect(rootSetExactMatch(twoRoot(), 1)).toBe(false);
  });

  it('is false when a top-k claim is not a root', () => {
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['profile', 'db'],
          gt: { rootComponents: ['service|profile', 'service|geo'] },
        }),
        2,
      ),
    ).toBe(false);
  });

  it('is false with no roots, no ranking, or k=0', () => {
    expect(rootSetExactMatch(cse({ gt: { rootComponents: [] } }), 1)).toBe(false);
    expect(rootSetExactMatch(cse({ ranked: [] }), 1)).toBe(false);
    expect(rootSetExactMatch(cse(), 0)).toBe(false);
  });

  it('projects span| roots through the component map before set comparison', () => {
    // A span root must resolve to its service so the set matches the ranked service `profile`.
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['profile'],
          gt: {
            rootComponents: ['span|profile::db'],
            componentToService: { 'span|profile::db': 'profile' },
            edges: [],
          },
        }),
        1,
      ),
    ).toBe(true);
  });

  it('falls back to the span prefix when the map has no entry', () => {
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['geo'],
          gt: { rootComponents: ['span|geo::Nearby'], componentToService: {}, edges: [] },
        }),
        1,
      ),
    ).toBe(true);
  });

  it('refuses an unparseable root component rather than guessing a service', () => {
    // A component in neither grammar returns empty, so it is dropped from the root set (a counted miss).
    const score = scoreRootSets([
      cse({
        ranked: ['nonsense'],
        gt: { rootComponents: ['nonsense'], componentToService: {}, edges: [] },
      }),
    ]);
    expect(score.missingRoots).toBe(1);
    expect(score.coverageAt1).toBe(0);
  });

  it('reads a span| root with no :: separator as its whole remainder', () => {
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['bare'],
          gt: { rootComponents: ['span|bare'], componentToService: {}, edges: [] },
        }),
        1,
      ),
    ).toBe(true);
  });

  it('resolves a container| root through the map and refuses an unmapped one', () => {
    const mapped = cse({
      ranked: ['geo'],
      gt: {
        rootComponents: ['container|hotel-reserv-geo'],
        componentToService: { 'container|hotel-reserv-geo': 'geo' },
        edges: [],
      },
    });
    expect(rootSetExactMatch(mapped, 1)).toBe(true);
    const unmapped = cse({
      ranked: ['hotel-reserv-geo'],
      gt: { rootComponents: ['container|hotel-reserv-geo'], componentToService: {}, edges: [] },
    });
    expect(rootSetExactMatch(unmapped, 1)).toBe(false); // unplaceable root -> roots empty -> miss
    // An explicit empty-string map entry is also unplaceable (the mapped.length>0 false branch).
    const emptyMapEntry = cse({
      ranked: ['hotel-reserv-geo'],
      gt: {
        rootComponents: ['container|hotel-reserv-geo'],
        componentToService: { 'container|hotel-reserv-geo': '' },
        edges: [],
      },
    });
    expect(rootSetExactMatch(emptyMapEntry, 1)).toBe(false);
  });

  it('uses the explicit span map value over the :: prefix when they differ', () => {
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['mapped-service'],
          gt: {
            rootComponents: ['span|other::prefix'],
            componentToService: { 'span|other::prefix': 'mapped-service' },
            edges: [],
          },
        }),
        1,
      ),
    ).toBe(true);
  });

  it('counts distinct services, so a duplicated ranking claim cannot fill a second root', () => {
    // ranked ['profile','profile'] has a set size of 1, so it cannot equal a two-root set.
    expect(
      rootSetExactMatch(
        cse({
          ranked: ['profile', 'profile'],
          gt: { rootComponents: ['service|profile', 'service|geo'] },
        }),
        2,
      ),
    ).toBe(false);
  });
});

describe('rootSetCoverage (recall-family: whole root set in top-k)', () => {
  it('is true when all roots are in top-k even with extra claims', () => {
    expect(rootSetCoverage(cse(), 2)).toBe(true); // {profile} subset of {profile, frontend}
    expect(rootSetCoverage(twoRoot(), 3)).toBe(true);
  });

  it('is false when any root is missing from top-k', () => {
    expect(rootSetCoverage(cse({ ranked: ['frontend', 'db'] }), 2)).toBe(false);
    expect(rootSetCoverage(twoRoot(), 1)).toBe(false);
  });

  it('is false with no roots, no ranking, or k=0 (counted, not vacuous)', () => {
    expect(rootSetCoverage(cse({ gt: { rootComponents: [] } }), 1)).toBe(false);
    expect(rootSetCoverage(cse({ ranked: [] }), 1)).toBe(false);
    expect(rootSetCoverage(cse(), 0)).toBe(false);
  });
});

describe('oracleRootSetExactMatch (GT-peeking upper bound)', () => {
  it('chooses k=|roots| and credits a two-root case whose top-2 is the root set', () => {
    expect(oracleRootSetExactMatch(twoRoot())).toBe(true);
  });

  it('is false when the top-|roots| is not the root set', () => {
    expect(
      oracleRootSetExactMatch(
        cse({
          ranked: ['db', 'profile'],
          gt: { rootComponents: ['service|profile', 'service|geo'] },
        }),
      ),
    ).toBe(false);
  });

  it('reduces to the single-answer reading for one-root cases', () => {
    expect(oracleRootSetExactMatch(cse())).toBe(true);
    expect(oracleRootSetExactMatch(cse({ ranked: ['db', 'profile'] }))).toBe(false);
  });

  it('is false with no roots (no oracle k to choose)', () => {
    expect(oracleRootSetExactMatch(cse({ gt: { rootComponents: [] } }))).toBe(false);
  });
});

describe('scoreRootSets (aggregate over a population)', () => {
  it('computes coverage@1/@2/@3, strict set EM at k=1, and the oracle bound', () => {
    const score = scoreRootSets([cse(), twoRoot()]);
    expect(score.cases).toBe(2);
    // single-root: covered@1/2/3, strictEM@1, oracle hit
    // two-root: covered@2/3, strictEM@1 false, oracle hit
    expect(score.coverageAt1).toBeCloseTo(1 / 2);
    expect(score.coverageAt2).toBeCloseTo(2 / 2);
    expect(score.coverageAt3).toBeCloseTo(2 / 2);
    expect(score.strictSetEMAt1).toBeCloseTo(1 / 2);
    expect(score.oracleStrictSetEM).toBeCloseTo(2 / 2);
    expect(score.missingRoots).toBe(0);
  });

  it('counts defective cases instead of dropping them', () => {
    const score = scoreRootSets([
      cse({ ranked: [], gt: { rootComponents: [] } }), // no roots, no ranking
      cse(),
    ]);
    expect(score.cases).toBe(2);
    expect(score.missingRoots).toBe(1);
    expect(score.emptyRanking).toBe(1);
    expect(score.coverageAt1).toBeCloseTo(1 / 2);
  });

  it('returns all zeros on an empty population', () => {
    const score = scoreRootSets([]);
    expect(score.cases).toBe(0);
    expect(score.coverageAt2).toBe(0);
    expect(score.oracleStrictSetEM).toBe(0);
  });
});

describe('report formatting', () => {
  it('labels the oracle bound as NOT fair and coverage as recall-family', () => {
    const text = formatRootSetScore(scoreRootSets([cse()]));
    expect(text).toContain('coverage@1');
    expect(text).toContain('coverage@2');
    expect(text).toContain('coverage@3');
    expect(text).toContain('strict set EM');
    expect(text).toContain('oracle');
    expect(text.toLowerCase()).toContain('not fair');
    expect(text.toLowerCase()).toContain('recall');
  });
});
