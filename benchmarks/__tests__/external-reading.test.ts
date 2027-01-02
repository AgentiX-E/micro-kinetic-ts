/**
 * The external held-out reading protocol (576).
 *
 * Every rule asserted here is a gate a reading must pass before this programme treats an external
 * corpus as evidence: completeness and shape (G1), scoring against the repository's own cutoff
 * definitions (G2), comparability of two readings across protocol, corpus, config and case set
 * (G3), and content identity (G4). Fixed in `docs-repository:the pre-registration record before the
 * module existed.
 *
 * @module benchmarks/__tests__/external-reading.test
 */

import { describe, expect, it } from 'vitest';

import {
  EXTERNAL_PROTOCOL_VERSION,
  assertExternalReadingsComparable,
  compareExternalReadings,
  readingDigest,
  scoreExternalReading,
  validateExternalReading,
  type ExternalCase,
  type ExternalReading,
} from '../src/external-reading.js';

/** One case with sensible defaults, overridden per test. */
function caseOf(over: Partial<ExternalCase> = {}): ExternalCase {
  return {
    caseId: 'c1',
    dataset: 'OB',
    accepted: ['svc-a'],
    ranked: ['svc-a', 'svc-b'],
    ...over,
  };
}

/** One reading with sensible defaults, overridden per test. */
function readingOf(over: Partial<ExternalReading> = {}): ExternalReading {
  return {
    protocolVersion: EXTERNAL_PROTOCOL_VERSION,
    corpusId: 'fse-072',
    corpusDigest: 'a'.repeat(64),
    engineDigest: '95dee7f767b7',
    config: { weight: 1 },
    expectedCases: 1,
    cases: [caseOf()],
    costYuan: 0,
    ...over,
  };
}

describe('validateExternalReading (G1 completeness)', () => {
  it('accepts a well-formed reading, including an uppercase digest', () => {
    expect(validateExternalReading(readingOf())).toEqual({ ok: true, problems: [] });
    const upper = readingOf({ corpusDigest: 'A'.repeat(64) });
    expect(validateExternalReading(upper).ok).toBe(true);
  });

  it('refuses a wrong protocol version, naming the field and both values', () => {
    const verdict = validateExternalReading(readingOf({ protocolVersion: 2 }));
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain('protocolVersion must be 1, got 2');
  });

  it('refuses a corpusDigest that is not 64 hex characters', () => {
    const short = validateExternalReading(readingOf({ corpusDigest: 'abcd' }));
    expect(short.ok).toBe(false);
    expect(short.problems[0]).toContain('corpusDigest');
    const nonHex = validateExternalReading(readingOf({ corpusDigest: 'g'.repeat(64) }));
    expect(nonHex.ok).toBe(false);
  });

  it('refuses an empty engineDigest', () => {
    const verdict = validateExternalReading(readingOf({ engineDigest: '' }));
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain('engineDigest must be non-empty');
  });

  it('refuses a non-positive or fractional expectedCases', () => {
    for (const bad of [0, -1, 1.5]) {
      const verdict = validateExternalReading(readingOf({ expectedCases: bad }));
      expect(verdict.ok).toBe(false);
      expect(
        verdict.problems.some((one) => one.startsWith('expectedCases must be a positive integer')),
      ).toBe(true);
    }
  });

  it('refuses a case count that does not equal expectedCases', () => {
    const verdict = validateExternalReading(readingOf({ expectedCases: 2, cases: [caseOf()] }));
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain('cases length 1 does not equal expectedCases 2');
  });

  it('refuses a duplicated case id, naming it', () => {
    const verdict = validateExternalReading(
      readingOf({ expectedCases: 2, cases: [caseOf(), caseOf()] }),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain('duplicate caseId "c1"');
  });

  it('refuses a case with an empty accepted set or an empty ranking, naming the case', () => {
    const emptyAccepted = validateExternalReading(
      readingOf({ cases: [caseOf({ caseId: 'k1', accepted: [] })] }),
    );
    expect(emptyAccepted.ok).toBe(false);
    expect(emptyAccepted.problems).toContain('case "k1" has an empty accepted set');

    const emptyRanked = validateExternalReading(
      readingOf({ cases: [caseOf({ caseId: 'k2', ranked: [] })] }),
    );
    expect(emptyRanked.ok).toBe(false);
    expect(emptyRanked.problems).toContain('case "k2" has an empty ranking');
  });

  it('refuses a negative or non-finite cost', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const verdict = validateExternalReading(readingOf({ costYuan: bad }));
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.some((one) => one.startsWith('costYuan must be a finite'))).toBe(
        true,
      );
    }
  });

  it('collects every problem at once rather than stopping at the first', () => {
    const verdict = validateExternalReading(
      readingOf({ engineDigest: '', costYuan: -1, expectedCases: 3, cases: [caseOf(), caseOf()] }),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.length).toBeGreaterThanOrEqual(4);
  });
});

describe('scoreExternalReading (G2 scoring against the cutoff definitions)', () => {
  /** Ranks 1, 2, absent and 5 across two datasets. */
  const fixture = readingOf({
    expectedCases: 4,
    cases: [
      caseOf({ caseId: 'r1', dataset: 'OB', accepted: ['svc-a'], ranked: ['svc-a', 'svc-b'] }),
      caseOf({ caseId: 'r2', dataset: 'OB', accepted: ['svc-b'], ranked: ['svc-a', 'svc-b'] }),
      caseOf({ caseId: 'r3', dataset: 'TT', accepted: ['svc-c'], ranked: ['svc-a', 'svc-b'] }),
      caseOf({
        caseId: 'r4',
        dataset: 'TT',
        accepted: ['svc-d'],
        ranked: ['a', 'b', 'c', 'd', 'svc-d'],
      }),
    ],
  });

  it('reads AC@1, AC@5 and Avg@5 exactly on a hand fixture', () => {
    const score = scoreExternalReading(fixture);
    expect(score.overall).toEqual({
      cases: 4,
      absent: 1,
      acAt1: 0.25,
      acAt5: 0.75,
      avgAt5: 0.5,
    });
  });

  it('keeps the definitional sandwich AC@5 >= Avg@5 >= AC@1', () => {
    const score = scoreExternalReading(fixture).overall;
    expect(score.acAt5).toBeGreaterThanOrEqual(score.avgAt5);
    expect(score.avgAt5).toBeGreaterThanOrEqual(score.acAt1);
  });

  it('splits by dataset, sorted by name, with counts that sum to the overall count', () => {
    const score = scoreExternalReading(fixture);
    expect(score.byDataset).toEqual([
      { dataset: 'OB', cases: 2, absent: 0, acAt1: 0.5, acAt5: 1, avgAt5: 0.9 },
      { dataset: 'TT', cases: 2, absent: 1, acAt1: 0, acAt5: 0.5, avgAt5: 0.1 },
    ]);
    expect(score.byDataset.reduce((sum, row) => sum + row.cases, 0)).toBe(score.overall.cases);
  });

  it('scores a multi-label case by its best accepted rank', () => {
    const score = scoreExternalReading(
      readingOf({
        cases: [
          caseOf({
            caseId: 'm1',
            accepted: ['svc-b', 'svc-c'],
            ranked: ['svc-a', 'svc-b', 'svc-c'],
          }),
        ],
      }),
    );
    // First accepted position is 2: AC@1 = 0, AC@5 = 1, Avg@5 = 4/5.
    expect(score.overall).toEqual({ cases: 1, absent: 0, acAt1: 0, acAt5: 1, avgAt5: 0.8 });
  });

  it('refuses an invalid reading and names the problems', () => {
    expect(() => scoreExternalReading(readingOf({ engineDigest: '' }))).toThrow(
      /invalid external reading: engineDigest must be non-empty/,
    );
  });
});

describe('compareExternalReadings (G3 comparability)', () => {
  /** Six cases whose ranks move in every possible direction between the two readings. */
  const recordedCases: ExternalCase[] = [
    caseOf({ caseId: 'a', accepted: ['x'], ranked: ['a1', 'a2', 'x', 'a4', 'a5'] }),
    caseOf({ caseId: 'b', accepted: ['x'], ranked: ['b1', 'b2'] }),
    caseOf({ caseId: 'c', accepted: ['x'], ranked: ['x', 'c2'] }),
    caseOf({ caseId: 'd', accepted: ['x'], ranked: ['x', 'd2'] }),
    caseOf({ caseId: 'e', accepted: ['x'], ranked: ['e1', 'e2'] }),
    caseOf({ caseId: 'f', accepted: ['x'], ranked: ['f1', 'x'] }),
  ];

  function pair(freshCases: ExternalCase[], freshOver: Partial<ExternalReading> = {}) {
    const recorded = readingOf({ expectedCases: 6, cases: recordedCases });
    const fresh = readingOf({ expectedCases: 6, cases: freshCases, ...freshOver });
    return { recorded, fresh };
  }

  // Every case's ranked list has the same WIDTH on both sides: G3 compares like with like, and a
  // width mismatch is a truncation difference, not a rank move (see the width test below).
  const moved: ExternalCase[] = [
    caseOf({ caseId: 'a', accepted: ['x'], ranked: ['a1', 'x', 'a3', 'a4', 'a5'] }),
    caseOf({ caseId: 'b', accepted: ['x'], ranked: ['b1', 'x'] }),
    caseOf({ caseId: 'c', accepted: ['x'], ranked: ['c1', 'x'] }),
    caseOf({ caseId: 'd', accepted: ['x'], ranked: ['x', 'd2'] }),
    caseOf({ caseId: 'e', accepted: ['x'], ranked: ['e1', 'e2'] }),
    caseOf({ caseId: 'f', accepted: ['x'], ranked: ['f1', 'f2'] }),
  ];

  it('admits two identical readings with zero moves and a matching config', () => {
    const { recorded, fresh } = pair(recordedCases);
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.protocolMatch).toBe(true);
    expect(comparison.corpusMatch).toBe(true);
    expect(comparison.widthMatch).toBe(true);
    expect(comparison.caseSetMatch).toBe(true);
    expect(comparison.config.match).toBe(true);
    expect(comparison.moves).toEqual({ improved: 0, regressed: 0, unchanged: 6 });
    expect(comparison.admissible).toBe(true);
    expect(assertExternalReadingsComparable(recorded, fresh)).toEqual(comparison);
  });

  it('classifies every case as improved, regressed or unchanged', () => {
    const { recorded, fresh } = pair(moved);
    // a: 3 -> 2 improved; b: absent -> 2 improved; c: 1 -> 2 regressed;
    // d: 1 -> 1 unchanged; e: absent -> absent unchanged; f: 2 -> absent regressed.
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.widthMatch).toBe(true);
    expect(comparison.moves).toEqual({ improved: 2, regressed: 2, unchanged: 2 });
  });

  it('refuses a width mismatch and withholds the moves', () => {
    // The 577-versus-579 shape: the left side stops at five while the right side carries the full
    // order, so an accepted answer outside the window reads absent -> rank and would be counted
    // as an improvement no rank movement produced.
    const wide: ExternalCase[] = [
      caseOf({ caseId: 'a', accepted: ['x'], ranked: ['a1', 'a2', 'x', 'a4', 'a5', 'a6', 'a7'] }),
      caseOf({ caseId: 'b', accepted: ['x'], ranked: ['b1', 'b2', 'b3', 'x'] }),
      caseOf({ caseId: 'c', accepted: ['x'], ranked: ['c1', 'x', 'c3'] }),
      caseOf({ caseId: 'd', accepted: ['x'], ranked: ['x', 'd2', 'd3'] }),
      caseOf({ caseId: 'e', accepted: ['x'], ranked: ['e1', 'e2', 'e3', 'x'] }),
      caseOf({ caseId: 'f', accepted: ['x'], ranked: ['f1', 'f2', 'f3', 'f4', 'f5'] }),
    ];
    const { recorded, fresh } = pair(wide);
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.widthMatch).toBe(false);
    expect(comparison.moves).toBeNull();
    expect(comparison.admissible).toBe(false);
    expect(() => assertExternalReadingsComparable(recorded, fresh)).toThrow(
      /width a recorded=5 fresh=7; b recorded=2 fresh=4/,
    );
  });

  it('refuses a one-field config difference and names the field with both values', () => {
    const { recorded, fresh } = pair(moved, { config: { weight: 2 } });
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.config.match).toBe(false);
    expect(comparison.config.differing).toEqual([{ field: 'weight', recorded: 1, fresh: 2 }]);
    expect(comparison.admissible).toBe(false);
    expect(() => assertExternalReadingsComparable(recorded, fresh)).toThrow(
      /weight recorded=1 fresh=2/,
    );
  });

  it('refuses a protocol mismatch', () => {
    const { recorded, fresh } = pair(moved, { protocolVersion: 2 });
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.protocolMatch).toBe(false);
    expect(comparison.admissible).toBe(false);
    expect(() => assertExternalReadingsComparable(recorded, fresh)).toThrow(
      /protocol recorded=1 fresh=2/,
    );
  });

  it('refuses a corpus mismatch on either id or digest', () => {
    const byDigest = pair(moved, { corpusDigest: 'b'.repeat(64) });
    expect(compareExternalReadings(byDigest.recorded, byDigest.fresh).corpusMatch).toBe(false);
    const byId = pair(moved, { corpusId: 'rcatlas' });
    const comparison = compareExternalReadings(byId.recorded, byId.fresh);
    expect(comparison.corpusMatch).toBe(false);
    expect(comparison.admissible).toBe(false);
    expect(() => assertExternalReadingsComparable(byId.recorded, byId.fresh)).toThrow(/corpus/);
  });

  it('refuses a changed case set and withholds the move counts', () => {
    const changed = moved.map((one) => (one.caseId === 'a' ? { ...one, caseId: 'z' } : one));
    const { recorded, fresh } = pair(changed);
    const comparison = compareExternalReadings(recorded, fresh);
    expect(comparison.caseSetMatch).toBe(false);
    expect(comparison.widthMatch).toBe(false);
    expect(comparison.moves).toBeNull();
    expect(comparison.admissible).toBe(false);
    expect(() => assertExternalReadingsComparable(recorded, fresh)).toThrow(/caseSet/);
  });

  it('names every failed gate in one refusal', () => {
    const { recorded, fresh } = pair(moved, {
      protocolVersion: 2,
      config: { weight: 2 },
      corpusDigest: 'b'.repeat(64),
    });
    const message = (() => {
      try {
        assertExternalReadingsComparable(recorded, fresh);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(message).toContain('protocol');
    expect(message).toContain('corpus');
    expect(message).toContain('weight recorded=1 fresh=2');
  });
});

describe('readingDigest (G4 identity)', () => {
  it('is 64 lowercase hex and deterministic for equal content', () => {
    const one = readingDigest(readingOf());
    const two = readingDigest(readingOf());
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(two).toBe(one);
  });

  it('ignores config key insertion order, nested object order and null values', () => {
    const left = readingDigest(readingOf({ config: { a: { y: 1, x: 2 }, b: [1, 2], z: null } }));
    const right = readingDigest(readingOf({ config: { z: null, b: [1, 2], a: { x: 2, y: 1 } } }));
    expect(right).toBe(left);
  });

  it('is independent of the order the cases arrive in, but not of ranking order', () => {
    const two = readingOf({
      expectedCases: 2,
      cases: [
        caseOf({ caseId: 'k1', ranked: ['a', 'b'] }),
        caseOf({ caseId: 'k2', ranked: ['a', 'b'] }),
      ],
    });
    const reversed = readingOf({ expectedCases: 2, cases: [two.cases[1]!, two.cases[0]!] });
    expect(readingDigest(reversed)).toBe(readingDigest(two));
    const reranked = readingOf({
      expectedCases: 2,
      cases: [
        caseOf({ caseId: 'k1', ranked: ['b', 'a'] }),
        caseOf({ caseId: 'k2', ranked: ['a', 'b'] }),
      ],
    });
    expect(readingDigest(reranked)).not.toBe(readingDigest(two));
    // Equal case ids exercise the sort's zero branch; duplicates are invalid input but the digest
    // stays a pure function of content.
    const duplicated = readingOf({
      expectedCases: 2,
      cases: [caseOf({ caseId: 'dup' }), caseOf({ caseId: 'dup' })],
    });
    expect(readingDigest(duplicated)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when the accepted set, the cost or a numeric config value changes', () => {
    const base = readingDigest(readingOf());
    expect(readingDigest(readingOf({ cases: [caseOf({ accepted: ['svc-b'] })] }))).not.toBe(base);
    expect(readingDigest(readingOf({ costYuan: 1 }))).not.toBe(base);
    expect(readingDigest(readingOf({ config: { weight: 2 } }))).not.toBe(base);
  });
});
