import { describe, expect, it } from 'vitest';

import type { CandidateFingerprint, ChannelFingerprint } from '../../src/ai/agent/index.js';

import {
  candidateFeatures,
  type CandidateFeatures,
  type ReadbackCase,
} from '../src/claim-verifier-readback.js';
import {
  authorisesArm,
  clearsBar,
  conjunctionRow,
  COUNT_STEPS,
  DIFF_STEPS,
  DISCRIMINATOR_BAR,
  discriminatorScreen,
  discriminatorVerdict,
  EXCURSION_RATIOS,
  EXCURSION_THRESHOLDS,
  HEAD_ONSET_THRESHOLDS,
  HEAD_SCORE_HIGH,
  HEAD_SCORE_LOW,
  isSupported,
  literalGrid,
  literalHolds,
  literalLabel,
  MARGIN_HIGH_THRESHOLDS,
  MARGIN_LOW_THRESHOLDS,
  MIN_SUPPORT_ADMITTED,
  MIN_SUPPORT_REPAIRS,
  ONSET_EARLIER_DELTA,
  ONSET_THRESHOLDS,
  prepareDiscriminatorCases,
  SCORE_WITHIN,
  singleRow,
  type DiscriminatorRow,
  type LiteralSpec,
} from '../src/conjunction-discriminator.js';

/** A channel whose `post` lies outside `[0, 10]` by the given departure. */
function chan(post: number, onset?: number): ChannelFingerprint {
  return {
    label: `ch-${post}`,
    pre: 2,
    post,
    band: [0, 10],
    rate: 0,
    ...(onset === undefined ? {} : { onset }),
  };
}

/** An in-band channel. */
function inBand(onset?: number): ChannelFingerprint {
  return {
    label: 'in',
    pre: 2,
    post: 5,
    band: [0, 10],
    rate: 0,
    ...(onset === undefined ? {} : { onset }),
  };
}

/** A candidate with a score, rank and channels. */
function cand(
  service: string,
  score: number,
  channels: readonly ChannelFingerprint[],
  rank = 0,
): CandidateFingerprint {
  return { service, rank, score, channels };
}

/** Features with the given overrides. */
function features(over: Partial<CandidateFeatures> = {}): CandidateFeatures {
  return {
    outOfBandLabels: [],
    informativeLabels: [],
    nout: 0,
    ninf: 0,
    excursion: 0,
    onsetMin: null,
    ...over,
  };
}

/** A readback case from candidates (ranked mirrors candidate order). */
function rb(
  accepted: readonly string[],
  candidates: readonly CandidateFingerprint[],
): ReadbackCase {
  return {
    datapack: 'case',
    faultType: 'Cpu',
    accepted,
    ranked: candidates.map((candidate) => candidate.service),
    candidates,
  };
}

/** A synthetic row for the verdict tests. */
function row(over: Partial<DiscriminatorRow> = {}): DiscriminatorRow {
  return {
    first: 'a',
    second: 'b',
    label: 'a && b',
    admitted: 20,
    admittedHits: 18,
    admittedMisses: 2,
    ceiling: 19,
    repairs: 2,
    breaks: 1,
    breakEvenPrecision: 0.9,
    ceilingPrecision: 0.95,
    ceilingNet: 1,
    ...over,
  };
}

describe('literalGrid and literalLabel', () => {
  it('returns the 57 fixed literals in the pre-registered order', () => {
    const grid = literalGrid();
    expect(grid).toHaveLength(57);
    const labels = grid.map((literal) => literalLabel(literal));
    expect(labels.slice(0, 4)).toEqual(['nout>=2', 'nout>=4', 'nout>=6', 'nout>=8']);
    expect(labels.slice(4, 8)).toEqual(['ninf>=2', 'ninf>=4', 'ninf>=6', 'ninf>=8']);
    expect(labels.slice(8, 12)).toEqual(['exc>=10', 'exc>=50', 'exc>=100', 'exc>=200']);
    expect(labels.slice(12, 16)).toEqual([
      'onset<=250',
      'onset<=1000',
      'onset<=2000',
      'onset<=4000',
    ]);
    expect(labels.slice(16, 20)).toEqual([
      'ninf-diff>=1',
      'ninf-diff>=2',
      'ninf-diff>=3',
      'ninf-diff>=4',
    ]);
    expect(labels.slice(20, 24)).toEqual([
      'nout-diff>=1',
      'nout-diff>=2',
      'nout-diff>=3',
      'nout-diff>=4',
    ]);
    expect(labels.slice(24, 27)).toEqual(['exc>2x', 'exc>4x', 'exc>8x']);
    expect(labels.slice(27, 33)).toEqual([
      'onset-earlier',
      'onset-earlier-500',
      'onset-later',
      'score>=head',
      'score>=head-0.1',
      'score>=head-0.5',
    ]);
    expect(labels.slice(33, 37)).toEqual([
      'head-nout>=2',
      'head-nout>=4',
      'head-nout>=6',
      'head-nout>=8',
    ]);
    expect(labels.slice(37, 41)).toEqual([
      'head-ninf>=2',
      'head-ninf>=4',
      'head-ninf>=6',
      'head-ninf>=8',
    ]);
    expect(labels.slice(41, 45)).toEqual([
      'head-exc<=10',
      'head-exc<=50',
      'head-exc<=100',
      'head-exc<=200',
    ]);
    expect(labels.slice(45, 49)).toEqual([
      'head-onset>=500',
      'head-onset>=1000',
      'head-onset>=2000',
      'head-onset>=4000',
    ]);
    expect(labels.slice(49, 53)).toEqual([
      'margin<=0.05',
      'margin<=0.1',
      'margin<=0.25',
      'margin<=0.5',
    ]);
    expect(labels.slice(53, 55)).toEqual(['margin>=0.5', 'margin>=1']);
    expect(labels.slice(55, 57)).toEqual(['head-score<=1', 'head-score>=5']);
    expect(new Set(labels).size).toBe(57);
  });

  it('carries the pre-registered threshold constants', () => {
    expect(COUNT_STEPS).toEqual([2, 4, 6, 8]);
    expect(EXCURSION_THRESHOLDS).toEqual([10, 50, 100, 200]);
    expect(ONSET_THRESHOLDS).toEqual([250, 1000, 2000, 4000]);
    expect(HEAD_ONSET_THRESHOLDS).toEqual([500, 1000, 2000, 4000]);
    expect(DIFF_STEPS).toEqual([1, 2, 3, 4]);
    expect(EXCURSION_RATIOS).toEqual([2, 4, 8]);
    expect(MARGIN_LOW_THRESHOLDS).toEqual([0.05, 0.1, 0.25, 0.5]);
    expect(MARGIN_HIGH_THRESHOLDS).toEqual([0.5, 1]);
    expect(SCORE_WITHIN).toEqual([0.1, 0.5]);
    expect(ONSET_EARLIER_DELTA).toBe(500);
    expect(HEAD_SCORE_LOW).toBe(1);
    expect(HEAD_SCORE_HIGH).toBe(5);
    expect(DISCRIMINATOR_BAR).toBe(0.902439);
    expect(MIN_SUPPORT_ADMITTED).toBe(10);
    expect(MIN_SUPPORT_REPAIRS).toBe(3);
  });
});

describe('literalHolds', () => {
  const head = cand('head', 1, []);
  const alternative = cand('alt', 1, []);
  const hold = (
    spec: LiteralSpec,
    over: {
      xf?: Partial<CandidateFeatures>;
      hf?: Partial<CandidateFeatures>;
      margin?: number;
    } = {},
  ): boolean =>
    literalHolds(spec, head, features(over.hf), alternative, features(over.xf), over.margin ?? 0);

  it('evaluates the candidate count and excursion thresholds', () => {
    expect(hold({ kind: 'nout-ge', k: 2 }, { xf: { nout: 2 } })).toBe(true);
    expect(hold({ kind: 'nout-ge', k: 2 }, { xf: { nout: 1 } })).toBe(false);
    expect(hold({ kind: 'ninf-ge', k: 4 }, { xf: { ninf: 4 } })).toBe(true);
    expect(hold({ kind: 'ninf-ge', k: 4 }, { xf: { ninf: 3 } })).toBe(false);
    expect(hold({ kind: 'exc-ge', t: 10 }, { xf: { excursion: 10 } })).toBe(true);
    expect(hold({ kind: 'exc-ge', t: 10 }, { xf: { excursion: 9.99 } })).toBe(false);
  });

  it('treats a null onset as absent for onset<=t', () => {
    expect(hold({ kind: 'onset-le', t: 250 }, { xf: { onsetMin: 250 } })).toBe(true);
    expect(hold({ kind: 'onset-le', t: 250 }, { xf: { onsetMin: 251 } })).toBe(false);
    expect(hold({ kind: 'onset-le', t: 250 }, { xf: { onsetMin: null } })).toBe(false);
  });

  it('compares the candidate counts against the head', () => {
    expect(hold({ kind: 'ninf-diff-ge', d: 1 }, { xf: { ninf: 3 }, hf: { ninf: 2 } })).toBe(true);
    expect(hold({ kind: 'ninf-diff-ge', d: 1 }, { xf: { ninf: 2 }, hf: { ninf: 2 } })).toBe(false);
    expect(hold({ kind: 'nout-diff-ge', d: 2 }, { xf: { nout: 4 }, hf: { nout: 2 } })).toBe(true);
    expect(hold({ kind: 'nout-diff-ge', d: 2 }, { xf: { nout: 3 }, hf: { nout: 2 } })).toBe(false);
  });

  it('compares the excursion ratio against the head', () => {
    expect(
      hold({ kind: 'exc-ratio-gt', r: 2 }, { xf: { excursion: 5 }, hf: { excursion: 2 } }),
    ).toBe(true);
    expect(
      hold({ kind: 'exc-ratio-gt', r: 2 }, { xf: { excursion: 4 }, hf: { excursion: 2 } }),
    ).toBe(false);
    expect(
      hold({ kind: 'exc-ratio-gt', r: 2 }, { xf: { excursion: 0 }, hf: { excursion: 0 } }),
    ).toBe(false);
    expect(
      hold({ kind: 'exc-ratio-gt', r: 2 }, { xf: { excursion: 1 }, hf: { excursion: 0 } }),
    ).toBe(true);
  });

  it('orders onsets with null as +infinity', () => {
    expect(hold({ kind: 'onset-earlier' }, { xf: { onsetMin: 100 }, hf: { onsetMin: 200 } })).toBe(
      true,
    );
    expect(hold({ kind: 'onset-earlier' }, { xf: { onsetMin: 300 }, hf: { onsetMin: 200 } })).toBe(
      false,
    );
    expect(hold({ kind: 'onset-earlier' }, { xf: { onsetMin: null }, hf: { onsetMin: 100 } })).toBe(
      false,
    );
    expect(hold({ kind: 'onset-earlier' }, { xf: { onsetMin: 100 }, hf: { onsetMin: null } })).toBe(
      true,
    );
    expect(
      hold({ kind: 'onset-earlier' }, { xf: { onsetMin: null }, hf: { onsetMin: null } }),
    ).toBe(false);
  });

  it('requires finite onsets for the offset comparisons', () => {
    expect(
      hold({ kind: 'onset-earlier-500' }, { xf: { onsetMin: 100 }, hf: { onsetMin: 600 } }),
    ).toBe(true);
    expect(
      hold({ kind: 'onset-earlier-500' }, { xf: { onsetMin: 101 }, hf: { onsetMin: 600 } }),
    ).toBe(false);
    expect(
      hold({ kind: 'onset-earlier-500' }, { xf: { onsetMin: null }, hf: { onsetMin: 600 } }),
    ).toBe(false);
    expect(
      hold({ kind: 'onset-earlier-500' }, { xf: { onsetMin: 100 }, hf: { onsetMin: null } }),
    ).toBe(false);
    expect(hold({ kind: 'onset-later' }, { xf: { onsetMin: 200 }, hf: { onsetMin: 200 } })).toBe(
      true,
    );
    expect(hold({ kind: 'onset-later' }, { xf: { onsetMin: 199 }, hf: { onsetMin: 200 } })).toBe(
      false,
    );
    expect(hold({ kind: 'onset-later' }, { xf: { onsetMin: null }, hf: { onsetMin: 200 } })).toBe(
      false,
    );
    expect(hold({ kind: 'onset-later' }, { xf: { onsetMin: 200 }, hf: { onsetMin: null } })).toBe(
      false,
    );
  });

  it('compares the candidate score with the head score', () => {
    expect(hold({ kind: 'score-ge-head' })).toBe(true);
    expect(
      literalHolds(
        { kind: 'score-ge-head' },
        cand('head', 2, []),
        features(),
        cand('alt', 1, []),
        features(),
        0,
      ),
    ).toBe(false);
    expect(hold({ kind: 'score-within', delta: 0.1 })).toBe(true);
    expect(
      literalHolds(
        { kind: 'score-within', delta: 0.1 },
        cand('head', 1, []),
        features(),
        cand('alt', 0.89, []),
        features(),
        0,
      ),
    ).toBe(false);
  });

  it('evaluates the head-level thresholds', () => {
    expect(hold({ kind: 'head-nout-ge', k: 2 }, { hf: { nout: 2 } })).toBe(true);
    expect(hold({ kind: 'head-nout-ge', k: 2 }, { hf: { nout: 1 } })).toBe(false);
    expect(hold({ kind: 'head-ninf-ge', k: 4 }, { hf: { ninf: 4 } })).toBe(true);
    expect(hold({ kind: 'head-ninf-ge', k: 4 }, { hf: { ninf: 3 } })).toBe(false);
    expect(hold({ kind: 'head-exc-le', t: 10 }, { hf: { excursion: 10 } })).toBe(true);
    expect(hold({ kind: 'head-exc-le', t: 10 }, { hf: { excursion: 11 } })).toBe(false);
    expect(hold({ kind: 'head-onset-ge', t: 500 }, { hf: { onsetMin: 500 } })).toBe(true);
    expect(hold({ kind: 'head-onset-ge', t: 500 }, { hf: { onsetMin: 499 } })).toBe(false);
    expect(hold({ kind: 'head-onset-ge', t: 500 }, { hf: { onsetMin: null } })).toBe(false);
  });

  it('evaluates the margin and head-score literals', () => {
    expect(hold({ kind: 'margin-le', m: 0.05 }, { margin: 0.05 })).toBe(true);
    expect(hold({ kind: 'margin-le', m: 0.05 }, { margin: 0.06 })).toBe(false);
    expect(hold({ kind: 'margin-ge', m: 0.5 }, { margin: 0.5 })).toBe(true);
    expect(hold({ kind: 'margin-ge', m: 0.5 }, { margin: 0.49 })).toBe(false);
    const low = literalHolds(
      { kind: 'head-score-le', s: 1 },
      cand('head', 1, []),
      features(),
      alternative,
      features(),
      0,
    );
    expect(low).toBe(true);
    expect(
      literalHolds(
        { kind: 'head-score-le', s: 1 },
        cand('head', 1.1, []),
        features(),
        alternative,
        features(),
        0,
      ),
    ).toBe(false);
    expect(
      literalHolds(
        { kind: 'head-score-ge', s: 5 },
        cand('head', 5, []),
        features(),
        alternative,
        features(),
        0,
      ),
    ).toBe(true);
    expect(
      literalHolds(
        { kind: 'head-score-ge', s: 5 },
        cand('head', 4.9, []),
        features(),
        alternative,
        features(),
        0,
      ),
    ).toBe(false);
  });
});

describe('prepareDiscriminatorCases', () => {
  it('computes features, margin, head flag, accepted set and alternatives once', () => {
    const headC = cand('head', 3, [chan(200)], 0);
    const altC = cand('alt', 1, [inBand()], 1);
    const prepared = prepareDiscriminatorCases([rb(['alt'], [headC, altC])]);
    expect(prepared).toHaveLength(1);
    const one = prepared[0]!;
    expect(one.head.service).toBe('head');
    expect(one.margin).toBeCloseTo(2, 12);
    expect(one.headAccepted).toBe(false);
    expect(one.accepted.has('alt')).toBe(true);
    expect(one.alternatives).toHaveLength(1);
    expect(one.alternatives[0]!.candidate.service).toBe('alt');
    expect(one.headFeatures.nout).toBe(1);
    expect(one.alternatives[0]!.features.nout).toBe(0);
  });
});

describe('singleRow and conjunctionRow', () => {
  const out1 = chan(200); // nout 1, excursion 19
  const out1b = chan(210); // nout 1, excursion 20
  const inC = inBand();

  it('scores a single literal over admitted hits, misses, repairs and breaks', () => {
    const cases = [
      // admitted hit, not landed -> break
      rb(['head'], [cand('head', 3, [out1], 0), cand('alt', 1, [out1b], 1)]),
      // admitted miss, landed -> repair and ceiling
      rb(['alt'], [cand('head', 3, [inC], 0), cand('alt', 1, [out1], 1)]),
      // not admitted
      rb(['head'], [cand('head', 3, [out1], 0), cand('alt', 1, [inC], 1)]),
    ];
    const rowValue = singleRow(cases, { kind: 'nout-ge', k: 1 });
    expect(rowValue.first).toBe('nout>=1');
    expect(rowValue.second).toBe('nout>=1');
    expect(rowValue.label).toBe('nout>=1');
    expect(rowValue.admitted).toBe(2);
    expect(rowValue.admittedHits).toBe(1);
    expect(rowValue.admittedMisses).toBe(1);
    expect(rowValue.ceiling).toBe(1);
    expect(rowValue.repairs).toBe(1);
    expect(rowValue.breaks).toBe(1);
    expect(rowValue.breakEvenPrecision).toBe(0.5);
    expect(rowValue.ceilingPrecision).toBe(0.5);
    expect(rowValue.ceilingNet).toBe(0);
  });

  it('returns null precisions for a literal that admits nothing', () => {
    const rowValue = singleRow(
      [rb(['head'], [cand('head', 3, [inC], 0), cand('alt', 1, [inC], 1)])],
      { kind: 'nout-ge', k: 1 },
    );
    expect(rowValue.admitted).toBe(0);
    expect(rowValue.breakEvenPrecision).toBeNull();
    expect(rowValue.ceilingPrecision).toBeNull();
    expect(rowValue.ceilingNet).toBe(0);
  });

  it('scores a conjunction over hits, misses, ceiling, repairs and breaks', () => {
    const cases = [
      // admitted hit, alternative accepted -> ceiling but not a repair
      rb(['head', 'alt'], [cand('head', 3, [inC], 0), cand('alt', 1, [out1], 1)]),
      // admitted hit, not landed -> break
      rb(['head'], [cand('head', 3, [inC], 0), cand('alt', 1, [out1], 1)]),
      // admitted miss, landed -> repair and ceiling
      rb(['alt'], [cand('head', 3, [inC], 0), cand('alt', 1, [out1], 1)]),
      // admitted miss, not landed -> no ceiling
      rb(['other'], [cand('head', 3, [inC], 0), cand('alt', 1, [out1], 1)]),
      // not admitted
      rb(['head'], [cand('head', 3, [inC], 0), cand('alt', 1, [inC], 1)]),
    ];
    const rowValue = conjunctionRow(cases, { kind: 'nout-ge', k: 1 }, { kind: 'exc-ge', t: 10 });
    expect(rowValue.label).toBe('nout>=1 && exc>=10');
    expect(rowValue.admitted).toBe(4);
    expect(rowValue.admittedHits).toBe(2);
    expect(rowValue.admittedMisses).toBe(2);
    expect(rowValue.ceiling).toBe(2);
    expect(rowValue.repairs).toBe(1);
    expect(rowValue.breaks).toBe(1);
    expect(rowValue.breakEvenPrecision).toBe(0.5);
    expect(rowValue.ceilingPrecision).toBe(0.5);
    expect(rowValue.ceilingNet).toBe(0);
  });
});

describe('discriminatorScreen', () => {
  const cases = [
    rb(['head'], [cand('head', 3, [chan(200)], 0), cand('alt', 1, [inBand()], 1)]),
    rb(['alt'], [cand('head', 3, [inBand()], 0), cand('alt', 1, [chan(200)], 1)]),
  ];

  it('enumerates every unordered pair of the default 57-literal grid', () => {
    const rows = discriminatorScreen(cases);
    expect(rows).toHaveLength((57 * 56) / 2);
    expect(rows[0]!.label).toBe('nout>=2 && nout>=4');
    expect(rows[rows.length - 1]!.label).toBe('head-score<=1 && head-score>=5');
  });

  it('accepts a literal subset and returns no rows for fewer than two literals', () => {
    const literals: readonly LiteralSpec[] = [
      { kind: 'nout-ge', k: 1 },
      { kind: 'exc-ge', t: 10 },
      { kind: 'margin-le', m: 1 },
    ];
    const rows = discriminatorScreen(cases, literals);
    expect(rows.map((rowValue) => rowValue.label)).toEqual([
      'nout>=1 && exc>=10',
      'nout>=1 && margin<=1',
      'exc>=10 && margin<=1',
    ]);
    expect(discriminatorScreen(cases, [literals[0]!])).toEqual([]);
    expect(discriminatorScreen(cases, [])).toEqual([]);
  });

  it('computes candidate features through the shared product helper', () => {
    const single = cand('head', 3, [chan(200)], 0);
    expect(candidateFeatures(single).nout).toBe(1);
  });
});

describe('decision predicates', () => {
  it('clears the bar on repairs and ceiling precision only', () => {
    expect(clearsBar(row({ repairs: 0, ceilingPrecision: 1 }))).toBe(false);
    expect(clearsBar(row({ repairs: 1, ceilingPrecision: null }))).toBe(false);
    expect(clearsBar(row({ repairs: 1, ceilingPrecision: 0.9 }))).toBe(false);
    expect(clearsBar(row({ repairs: 1, ceilingPrecision: 0.902439 }))).toBe(true);
    expect(clearsBar(row({ repairs: 1, ceilingPrecision: 0.5 }), 0.5)).toBe(true);
    expect(clearsBar(row({ repairs: 1, ceilingPrecision: 0.49 }), 0.5)).toBe(false);
  });

  it('requires admitted >= 10 and repairs >= 3 for support', () => {
    expect(isSupported(row({ admitted: 9, repairs: 3 }))).toBe(false);
    expect(isSupported(row({ admitted: 10, repairs: 2 }))).toBe(false);
    expect(isSupported(row({ admitted: 10, repairs: 3 }))).toBe(true);
    expect(isSupported(row({ admitted: 10, repairs: 3, breakEvenPrecision: null }))).toBe(true);
  });

  it('authorises only on clearing, supported and reachable rows', () => {
    const good = row({
      admitted: 10,
      repairs: 3,
      ceilingPrecision: 0.95,
      breakEvenPrecision: 0.9,
    });
    expect(authorisesArm(good)).toBe(true);
    expect(authorisesArm(good, 0.96)).toBe(false);
    expect(authorisesArm(good, 0.9, 0.8)).toBe(false);
    expect(authorisesArm(row({ ...good, admitted: 9 }))).toBe(false);
    expect(authorisesArm(row({ ...good, repairs: 0 }))).toBe(false);
    expect(authorisesArm(row({ ...good, breakEvenPrecision: null }))).toBe(false);
    expect(authorisesArm(row({ ...good, ceilingPrecision: 0.5 }))).toBe(false);
  });
});

describe('discriminatorVerdict', () => {
  it('returns nulls and refuses with no rows', () => {
    const verdict = discriminatorVerdict([]);
    expect(verdict.bestCeilingPrecision).toBeNull();
    expect(verdict.bestCeilingConjunction).toBeNull();
    expect(verdict.bestSupportedCeilingPrecision).toBeNull();
    expect(verdict.bestSupportedConjunction).toBeNull();
    expect(verdict.maxRepairs).toBe(0);
    expect(verdict.clearing).toEqual([]);
    expect(verdict.supportedClearing).toEqual([]);
    expect(verdict.authorising).toEqual([]);
    expect(verdict.refused).toBe(true);
  });

  it('tracks the best overall, the best supported and the clearing lists', () => {
    const unsupported = row({
      label: 'tiny && hit',
      admitted: 2,
      repairs: 1,
      breaks: 1,
      ceilingPrecision: 0.5,
      breakEvenPrecision: 0.5,
    });
    const supportedLow = row({
      label: 'low && support',
      admitted: 16,
      repairs: 3,
      breaks: 13,
      ceilingPrecision: 0.1875,
      breakEvenPrecision: 0.8125,
    });
    const supportedGood = row({
      label: 'good && support',
      admitted: 12,
      repairs: 3,
      breaks: 1,
      ceilingPrecision: 0.75,
      breakEvenPrecision: 0.8,
    });
    const noPrecision = row({
      label: 'null && precision',
      admitted: 10,
      repairs: 3,
      ceilingPrecision: null,
      breakEvenPrecision: null,
    });
    const verdict = discriminatorVerdict([unsupported, supportedLow, supportedGood, noPrecision]);
    expect(verdict.bestCeilingPrecision).toBe(0.75);
    expect(verdict.bestCeilingConjunction).toBe('good && support');
    expect(verdict.bestSupportedCeilingPrecision).toBe(0.75);
    expect(verdict.bestSupportedConjunction).toBe('good && support');
    expect(verdict.maxRepairs).toBe(3);
    expect(verdict.clearing).toEqual([]);
    expect(verdict.supportedClearing).toEqual([]);
    expect(verdict.authorising).toEqual([]);
    expect(verdict.refused).toBe(true);
  });

  it('keeps the first row on a ceiling-precision tie and authorises a qualifying row', () => {
    const first = row({
      label: 'first && tie',
      admitted: 12,
      repairs: 3,
      breaks: 2,
      ceilingPrecision: 0.95,
      breakEvenPrecision: 0.8,
    });
    const second = row({
      label: 'second && tie',
      admitted: 12,
      repairs: 3,
      breaks: 2,
      ceilingPrecision: 0.95,
      breakEvenPrecision: 0.8,
    });
    const verdict = discriminatorVerdict([first, second]);
    expect(verdict.bestCeilingConjunction).toBe('first && tie');
    expect(verdict.bestSupportedConjunction).toBe('first && tie');
    expect(verdict.clearing).toEqual(['first && tie', 'second && tie']);
    expect(verdict.supportedClearing).toEqual(['first && tie', 'second && tie']);
    expect(verdict.authorising).toEqual(['first && tie', 'second && tie']);
    expect(verdict.refused).toBe(false);
  });

  it('keeps a non-supported row out of the supported best while counting it overall', () => {
    const tiny = row({
      label: 'tiny && high',
      admitted: 2,
      repairs: 1,
      breaks: 1,
      ceilingPrecision: 0.5,
      breakEvenPrecision: 0.5,
    });
    const supported = row({
      label: 'supported && lower',
      admitted: 40,
      repairs: 5,
      breaks: 30,
      ceilingPrecision: 0.25,
      breakEvenPrecision: 0.75,
    });
    const verdict = discriminatorVerdict([tiny, supported]);
    expect(verdict.bestCeilingPrecision).toBe(0.5);
    expect(verdict.bestCeilingConjunction).toBe('tiny && high');
    expect(verdict.bestSupportedCeilingPrecision).toBe(0.25);
    expect(verdict.bestSupportedConjunction).toBe('supported && lower');
    expect(verdict.refused).toBe(true);
  });

  it('supports custom bar and reference thresholds', () => {
    const modest = row({
      label: 'modest',
      admitted: 10,
      repairs: 3,
      breaks: 2,
      ceilingPrecision: 0.5,
      breakEvenPrecision: 0.95,
    });
    expect(discriminatorVerdict([modest], 0.5, 0.95).refused).toBe(false);
    expect(discriminatorVerdict([modest], 0.6, 0.95).refused).toBe(true);
    expect(discriminatorVerdict([modest], 0.5, 0.9).refused).toBe(true);
  });
});
