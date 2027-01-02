import { describe, expect, it } from 'vitest';

import type { PerCaseVerdict } from '../src/fse26-per-case.js';
import {
  AUDIT_REL_TOLERANCE,
  auditCaseArithmetic,
  auditMisses,
  compareIds,
  compareReplay,
  compareVerdicts,
  DERIVED_VERDICT_FIELDS,
  findMissRows,
  kahanSum,
  recomposeScore,
  recomputeVerdict,
  ROUNDING_BIN,
  scoreSortedIds,
  termContribution,
  TIE_EPSILON,
  VERDICT_FIELDS,
} from '../src/miss-forensic-audit.js';
import type { ParsedTermCandidate, ParsedTermCase, TermDumpTriple } from '../src/terms-dump.js';

function cand(
  id: string,
  score: number | null,
  terms: TermDumpTriple[] = [['base', 1, score ?? 0]],
): ParsedTermCandidate {
  return { id, score, terms };
}

function dumpCase(
  datapack: string,
  accepted: readonly string[],
  candidates: ParsedTermCandidate[],
  faultType = 'NetworkBandwidth',
): ParsedTermCase {
  return { datapack, faultType, accepted, candidates };
}

function verdictOf(one: ParsedTermCase, anomaly: number | null = 0.25): PerCaseVerdict {
  const r = recomputeVerdict(one);
  return {
    datapack: r.datapack,
    faultType: r.faultType,
    accepted: r.accepted,
    ranked: r.ranked,
    truthRank: r.truthRank,
    pool: r.pool,
    truthAnomalyBefore: anomaly,
    top1Score: r.top1Score ?? undefined,
    top2Score: r.top2Score ?? undefined,
  };
}

function row(
  datapack: string,
  accepted: readonly string[],
  ranked: readonly string[],
  extra: Partial<PerCaseVerdict> = {},
): PerCaseVerdict {
  return {
    datapack,
    faultType: 'NetworkBandwidth',
    accepted,
    ranked,
    truthRank: 2,
    pool: 3,
    truthAnomalyBefore: 0.5,
    top1Score: 3,
    top2Score: 2,
    ...extra,
  };
}

describe('audit constants', () => {
  it('pins the tolerances and field sets', () => {
    expect(AUDIT_REL_TOLERANCE).toBe(1e-9);
    expect(TIE_EPSILON).toBe(1e-12);
    expect(ROUNDING_BIN).toBe(1e-6);
    expect(VERDICT_FIELDS).toEqual([
      'datapack',
      'faultType',
      'accepted',
      'ranked',
      'truthRank',
      'pool',
      'truthAnomalyBefore',
      'top1Score',
      'top2Score',
    ]);
    expect(DERIVED_VERDICT_FIELDS).toEqual([
      'datapack',
      'faultType',
      'accepted',
      'ranked',
      'truthRank',
      'pool',
      'top1Score',
      'top2Score',
    ]);
  });
});

describe('term arithmetic', () => {
  it('treats a null weight or slope as zero', () => {
    expect(termContribution(2, 3)).toBe(6);
    expect(termContribution(null, 3)).toBe(0);
    expect(termContribution(2, null)).toBe(0);
    expect(termContribution(null, null)).toBe(0);
  });

  it('sums with Kahan compensation', () => {
    expect(kahanSum([1e16, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1e16])).toBe(10);
    expect(kahanSum([0.1, 0.2, 0.3])).toBe(0.6);
    expect(kahanSum([1, 2, 3])).toBe(6);
    expect(kahanSum([])).toBe(0);
  });

  it('re-sums in dump, name and Kahan order and keeps the orders distinct', () => {
    const c = cand('a', 1, [
      ['z', 1, 1e16],
      ['a', 1, -1e16],
      ['m', 1, 1],
      ['n', null, 5],
    ]);
    expect(recomposeScore(c, 'dump')).toBe(1);
    expect(recomposeScore(c, 'name')).toBe(0);
    expect(recomposeScore(c, 'kahan')).toBe(1);
    const duplicateNames = cand('b', 3, [
      ['x', 1, 1],
      ['x', 1, 2],
    ]);
    expect(recomposeScore(duplicateNames, 'name')).toBe(3);
  });

  it('compares ids by code unit', () => {
    expect(compareIds('a', 'b')).toBe(-1);
    expect(compareIds('b', 'a')).toBe(1);
    expect(compareIds('a', 'a')).toBe(0);
  });

  it('audits a case: clean candidates, a mismatched candidate and a null score', () => {
    const one = dumpCase(
      'd1',
      ['truth'],
      [
        cand('head', 8, [['x', 1, 8]]),
        cand('wrong', 100, [['x', 1, 8]]),
        cand('truth', null, [['x', 1, 1]]),
      ],
    );
    const result = auditCaseArithmetic(one);
    expect(result.mismatches).toEqual(['wrong']);
    expect(result.nullScores).toBe(1);
    expect(result.maxAbs).toBe(92);
    expect(result.maxRel).toBe(0.92);
    expect(result.rows).toEqual([
      {
        id: 'head',
        recorded: 8,
        dump: 8,
        name: 8,
        kahan: 8,
        maxAbs: 0,
        mismatched: false,
      },
      {
        id: 'wrong',
        recorded: 100,
        dump: 8,
        name: 8,
        kahan: 8,
        maxAbs: 92,
        mismatched: true,
      },
      {
        id: 'truth',
        recorded: null,
        dump: 1,
        name: 1,
        kahan: 1,
        maxAbs: 0,
        mismatched: false,
      },
    ]);
  });
});

describe('scoreSortedIds', () => {
  it('orders by score descending and breaks ties by ascending id', () => {
    const sorted = scoreSortedIds([
      cand('b', 5),
      cand('a', 2),
      cand('c', 5),
      cand('z', null),
      cand('m', 5),
    ]);
    expect(sorted).toEqual(['b', 'c', 'm', 'a', 'z']);
  });

  it('returns 0 for equal scores and equal ids', () => {
    const sorted = scoreSortedIds([cand('same', 2), cand('same', 2)]);
    expect(sorted).toEqual(['same', 'same']);
  });

  it('treats two null scores as a tie ordered by id', () => {
    const sorted = scoreSortedIds([cand('b', null), cand('a', null)]);
    expect(sorted).toEqual(['a', 'b']);
  });
});

describe('recomputeVerdict', () => {
  it('re-derives ranked, truthRank, pool and the two scores', () => {
    const one = dumpCase(
      'd1',
      ['truth'],
      [cand('h', 10), cand('x', 9), cand('truth', 8), cand('y', 7), cand('z', 6), cand('tail', 5)],
    );
    expect(recomputeVerdict(one)).toEqual({
      datapack: 'd1',
      faultType: 'NetworkBandwidth',
      accepted: ['truth'],
      ranked: ['h', 'x', 'truth', 'y', 'z'],
      truthRank: 3,
      pool: 6,
      top1Score: 10,
      top2Score: 9,
    });
  });

  it('handles an empty case and a single-candidate case', () => {
    const empty = dumpCase('d0', ['truth'], []);
    expect(recomputeVerdict(empty)).toEqual({
      datapack: 'd0',
      faultType: 'NetworkBandwidth',
      accepted: ['truth'],
      ranked: [],
      truthRank: 0,
      pool: 0,
      top1Score: null,
      top2Score: null,
    });
    const single = dumpCase('d1', ['truth'], [cand('h', null)]);
    expect(recomputeVerdict(single)).toEqual({
      datapack: 'd1',
      faultType: 'NetworkBandwidth',
      accepted: ['truth'],
      ranked: ['h'],
      truthRank: 0,
      pool: 1,
      top1Score: null,
      top2Score: null,
    });
  });
});

describe('compareVerdicts', () => {
  it('reports no difference for equal rows and compares NaN and -0 with Object.is', () => {
    const a = row('d1', ['t'], ['h', 't'], { truthAnomalyBefore: Number.NaN });
    const b = row('d1', ['t'], ['h', 't'], { truthAnomalyBefore: Number.NaN });
    expect(compareVerdicts(a, b)).toEqual([]);
    const zero = row('d1', ['t'], ['h', 't'], { truthAnomalyBefore: 0 });
    const negZero = row('d1', ['t'], ['h', 't'], { truthAnomalyBefore: -0 });
    expect(compareVerdicts(zero, negZero)).toEqual(['truthAnomalyBefore']);
  });

  it('reports scalar, array-length and array-element differences over a field subset', () => {
    const left = row('d1', ['t'], ['h', 't']);
    const right = row('d1', ['t', 'u'], ['h'], { top1Score: 4 });
    expect(compareVerdicts(left, right)).toEqual(['accepted', 'ranked', 'top1Score']);
    expect(compareVerdicts(left, right, ['top1Score', 'pool'])).toEqual(['top1Score']);
    const element = row('d1', ['t'], ['h', 'x']);
    expect(compareVerdicts(left, element, ['ranked'])).toEqual(['ranked']);
    const sameLength = row('d1', ['u'], ['u']);
    expect(compareVerdicts(left, sameLength, ['accepted'])).toEqual(['accepted']);
  });
});

describe('compareReplay', () => {
  it('matches identical rows in the same order', () => {
    const a = row('d1', ['t'], ['h', 't']);
    const b = row('d2', ['t'], ['h', 't']);
    const result = compareReplay([a, b], [a, b]);
    expect(result).toEqual({
      recorded: 2,
      fresh: 2,
      matched: 2,
      orderMatches: true,
      missingInFresh: [],
      extraInFresh: [],
      mismatches: [],
    });
  });

  it('reports missing, extra, mismatched and reordered rows', () => {
    const a = row('d1', ['t'], ['h', 't']);
    const b = row('d2', ['t'], ['h', 't']);
    const bChanged = row('d2', ['t'], ['h', 't'], { truthAnomalyBefore: 0.9 });
    const extra = row('d3', ['t'], ['h', 't']);
    const result = compareReplay([a, b], [bChanged, extra]);
    expect(result.matched).toBe(0);
    expect(result.orderMatches).toBe(false);
    expect(result.missingInFresh).toEqual(['d1']);
    expect(result.extraInFresh).toEqual(['d3']);
    expect(result.mismatches).toEqual([{ datapack: 'd2', fields: ['truthAnomalyBefore'] }]);
  });

  it('reports a same-order replay with a count difference as not order-matching', () => {
    const a = row('d1', ['t'], ['h', 't']);
    const result = compareReplay([a], [a, row('d2', ['t'], ['h', 't'])]);
    expect(result.orderMatches).toBe(false);
    expect(result.extraInFresh).toEqual(['d2']);
  });
});

describe('findMissRows', () => {
  it('selects rows whose head is not accepted, including empty rankings', () => {
    const hit = row('hit', ['t'], ['t', 'h']);
    const miss = row('miss', ['t'], ['h', 't']);
    const empty = row('empty', ['t'], []);
    expect(findMissRows([hit, miss, empty]).map((r) => r.datapack)).toEqual(['miss', 'empty']);
  });
});

describe('auditMisses', () => {
  it('returns NO DEFECT for a clean miss and NO DEFECT with F1 for a score-sorted hit', () => {
    const cleanDump = dumpCase('clean', ['truth'], [cand('head', 5), cand('truth', 3)]);
    const cleanRow = verdictOf(cleanDump);
    const clean = auditMisses({
      recordedRows: [cleanRow],
      freshRows: [cleanRow],
      dumpCases: [cleanDump],
      missIds: ['clean'],
    });
    expect(clean.verdict).toBe('NO DEFECT');
    expect(clean.defects).toEqual({ D1: false, D2: false, D3: false, D4: false, D5: false });
    expect(clean.rows[0]).toMatchObject({
      publishedHead: 'head',
      scoreSortedHead: 'head',
      publishedIsHit: false,
      scoreSortedIsHit: false,
      truthRank: 2,
      pool: 2,
      bestAcceptedId: 'truth',
      bestAcceptedScore: 3,
      margin: 2,
      roundingRisk: false,
      tiedAccepted: [],
      acceptedWinsTieBreak: false,
      findingF1: false,
      acceptedInPool: true,
      defectReasons: [],
    });

    const f1Dump = dumpCase('f1', ['truth'], [cand('head', 3), cand('truth', 5)]);
    const f1Row = verdictOf(f1Dump);
    const f1 = auditMisses({
      recordedRows: [f1Row],
      freshRows: [f1Row],
      dumpCases: [f1Dump],
      missIds: ['f1'],
    });
    expect(f1.verdict).toBe('NO DEFECT; design-review finding F1');
    expect(f1.findingsF1).toEqual(['f1']);
    expect(f1.rows[0]!.margin).toBe(-2);
    expect(f1.rows[0]!.findingF1).toBe(true);
  });

  it('does not call a tie with a larger accepted id a defect', () => {
    const tieDump = dumpCase('tie', ['zzz'], [cand('aaa', 5), cand('zzz', 5)]);
    const tieRow = verdictOf(tieDump);
    const result = auditMisses({
      recordedRows: [tieRow],
      freshRows: [tieRow],
      dumpCases: [tieDump],
      missIds: ['tie'],
    });
    expect(result.verdict).toBe('NO DEFECT');
    expect(result.rows[0]!.tiedAccepted).toEqual(['zzz']);
    expect(result.rows[0]!.acceptedWinsTieBreak).toBe(false);
    expect(result.rows[0]!.roundingRisk).toBe(true);
  });

  it('flags D1, D2, D3, D4 and D5 across a defective panel', () => {
    // D1 arithmetic: the recorded head score does not equal the sum of its recorded terms.
    const arithDump = dumpCase(
      'd1',
      ['truth'],
      [cand('head', 10, [['x', 1, 8]]), cand('truth', 2)],
    );
    const arithRow = verdictOf(arithDump);

    // D2 field: fresh differs on top2Score and recorded differs on ranked.
    const fieldDump = dumpCase(
      'd2',
      ['truth'],
      [cand('head', 5), cand('truth', 3), cand('other', 2)],
    );
    const fieldRecorded = { ...verdictOf(fieldDump), ranked: ['head', 'other'], truthRank: 3 };
    const fieldFresh = { ...verdictOf(fieldDump), top2Score: 99 };

    // D4 tie: an accepted id smaller than the head wins the id-ascending tie-break at margin 0.
    const tieDump = dumpCase(
      'd4',
      ['aaa'],
      [cand('zzz', 5), cand('aaa', 5), cand('nullscore', null, [])],
    );
    const tieRow = verdictOf(tieDump);

    // D5 pool: the accepted candidate is absent from the pool.
    const poolDump = dumpCase('d5', ['truth'], [cand('head', 5), cand('other', 4)]);
    const poolRow = verdictOf(poolDump);

    // D3 replay: fresh differs from recorded on truthAnomalyBefore for the clean miss.
    const cleanDump = dumpCase('d3', ['truth'], [cand('head', 5), cand('truth', 3)]);
    const cleanRow = verdictOf(cleanDump, 0.25);
    const cleanFresh = verdictOf(cleanDump, 0.26);

    const result = auditMisses({
      recordedRows: [arithRow, fieldRecorded, tieRow, poolRow, cleanRow],
      freshRows: [arithRow, fieldFresh, tieRow, poolRow, cleanFresh],
      dumpCases: [arithDump, fieldDump, tieDump, poolDump, cleanDump],
      missIds: ['d1', 'd2', 'd4', 'd5', 'd3'],
    });

    expect(result.defects).toEqual({ D1: true, D2: true, D3: true, D4: true, D5: true });
    expect(result.verdict).toBe('DEFECT FOUND');
    expect(result.defectCases).toEqual(['d1', 'd2', 'd4', 'd5']);
    expect(result.findingsF1).toEqual([]);
    const byId = new Map(result.rows.map((r) => [r.datapack, r]));
    expect(byId.get('d1')!.defectReasons).toEqual(['D1']);
    expect(byId.get('d2')!.defectReasons).toEqual(['D2']);
    expect(byId.get('d2')!.mismatchFresh).toEqual(['top2Score']);
    expect(byId.get('d2')!.mismatchRecorded).toEqual(['ranked', 'truthRank']);
    expect(byId.get('d4')!.defectReasons).toEqual(['D4']);
    expect(byId.get('d4')!.tiedAccepted).toEqual(['aaa']);
    expect(byId.get('d4')!.acceptedWinsTieBreak).toBe(true);
    expect(byId.get('d5')!.defectReasons).toEqual(['D5']);
    expect(byId.get('d5')!.acceptedInPool).toBe(false);
    expect(byId.get('d5')!.bestAcceptedId).toBeNull();
    expect(result.replay.mismatches).toEqual([
      { datapack: 'd2', fields: ['ranked', 'truthRank', 'top2Score'] },
      { datapack: 'd3', fields: ['truthAnomalyBefore'] },
    ]);
  });

  it('keeps a row built with a null-score accepted candidate as a non-tie', () => {
    const one = dumpCase(
      'nullable',
      ['aaa', 'nullscore'],
      [cand('zzz', 5), cand('aaa', 5), cand('nullscore', null, [])],
    );
    const only = verdictOf(one);
    const result = auditMisses({
      recordedRows: [only],
      freshRows: [only],
      dumpCases: [one],
      missIds: ['nullable'],
    });
    expect(result.rows[0]!.tiedAccepted).toEqual(['aaa']);
    expect(result.rows[0]!.acceptedWinsTieBreak).toBe(true);
  });

  it('handles a miss whose dump has no candidates', () => {
    const emptyDump = dumpCase('empty', ['truth'], []);
    const recorded = row('empty', ['truth'], ['head', 'truth'], { truthRank: 2, pool: 2 });
    const result = auditMisses({
      recordedRows: [recorded],
      freshRows: [recorded],
      dumpCases: [emptyDump],
      missIds: ['empty'],
    });
    expect(result.defects.D2).toBe(true);
    expect(result.defects.D5).toBe(true);
    expect(result.defects.D4).toBe(false);
    const missRow = result.rows[0]!;
    expect(missRow.publishedHead).toBeNull();
    expect(missRow.scoreSortedHead).toBeNull();
    expect(missRow.margin).toBeNull();
    expect(missRow.roundingRisk).toBe(false);
    expect(missRow.tiedAccepted).toEqual([]);
    expect(missRow.acceptedWinsTieBreak).toBe(false);
    expect(missRow.findingF1).toBe(false);
    expect(missRow.mismatchFresh).toEqual([
      'ranked',
      'truthRank',
      'pool',
      'top1Score',
      'top2Score',
    ]);
    expect(result.verdict).toBe('DEFECT FOUND');
  });

  it('refuses a corpus whose miss set differs, a lacking fresh row, a lacking dump case and duplicates', () => {
    const one = dumpCase('d1', ['truth'], [cand('head', 5), cand('truth', 3)]);
    const only = verdictOf(one);
    expect(() =>
      auditMisses({
        recordedRows: [only],
        freshRows: [only],
        dumpCases: [one],
        missIds: [],
      }),
    ).toThrow(/miss set differs/);
    expect(() =>
      auditMisses({
        recordedRows: [only],
        freshRows: [],
        dumpCases: [one],
        missIds: ['d1'],
      }),
    ).toThrow(/fresh rows lack miss d1/);
    expect(() =>
      auditMisses({
        recordedRows: [only],
        freshRows: [only],
        dumpCases: [],
        missIds: ['d1'],
      }),
    ).toThrow(/term dump lacks miss d1/);
    expect(() =>
      auditMisses({
        recordedRows: [only],
        freshRows: [only, only],
        dumpCases: [one],
        missIds: ['d1'],
      }),
    ).toThrow(/fresh rows: duplicate datapack d1/);
    expect(() =>
      auditMisses({
        recordedRows: [only],
        freshRows: [only],
        dumpCases: [one, one],
        missIds: ['d1'],
      }),
    ).toThrow(/term dump: duplicate datapack d1/);
  });
});
