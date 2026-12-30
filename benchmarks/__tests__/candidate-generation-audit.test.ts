import { describe, expect, it } from 'vitest';

import type {
  RecordedCandidate,
  RecordedPerCase,
  RecordedTermsCase,
  TermTriple,
} from '../src/base-order-screen.js';
import {
  ATTRIBUTION_TERMS,
  attributionCount,
  caseKey,
  coverageOutServices,
  coverageSummary,
  decisiveHistogram,
  decisiveTerm,
  DEFAULT_WIDTHS,
  isAttributionTerm,
  measurementCensus,
  measurementState,
  missAuditRows,
  parseTermsAudit,
  selectorIntegrity,
  widthLadder,
  type MissAuditRow,
  type RawSupport,
} from '../src/candidate-generation-audit.js';
import type { DepthRow } from '../src/ranking-depth.js';

function candidate(
  id: string,
  score: number,
  terms: readonly TermTriple[] = [],
): RecordedCandidate {
  return { id, score, terms };
}

function perCase(over: Partial<RecordedPerCase> = {}): RecordedPerCase {
  return {
    datapack: 'dp',
    faultType: 'NetworkBandwidth',
    accepted: ['truth'],
    ranked: ['head', 'second', 'third', 'fourth', 'fifth'],
    truthRank: 2,
    ...over,
  };
}

function termsRow(
  datapack: string,
  faultType: string,
  accepted: readonly string[],
  candidates: readonly RecordedCandidate[],
): RecordedTermsCase {
  return { datapack, faultType, accepted, candidates };
}

function depthRow(over: Partial<DepthRow> = {}): DepthRow {
  return {
    datapack: 'dp',
    faultType: 'NetworkBandwidth',
    accepted: ['truth'],
    depth: 1,
    candidates: 49,
    top: [
      ['head', 1],
      ['truth', 2],
    ],
    ...over,
  };
}

function support(over: Partial<RawSupport> = {}): RawSupport {
  return {
    datapack: 'dp',
    faultType: 'NetworkBandwidth',
    service: 'truth',
    nseries: 10,
    rawMaxDep: 5,
    ...over,
  };
}

describe('decisiveTerm', () => {
  it('picks the term whose contribution difference most favours the head', () => {
    const head = candidate('head', 2, [
      ['selfAnomalyLog1p', 1, 1],
      ['lat', 0.5, 1],
      ['log', 1, 0],
    ]);
    const truth = candidate('truth', 1, [
      ['selfAnomalyLog1p', 1, 0.5],
      ['lat', 0.5, 0],
      ['log', 1, 0],
    ]);
    expect(decisiveTerm(head, truth)).toEqual({ term: 'lat', delta: 0.5 });
  });

  it('skips null weights and null values', () => {
    const head = candidate('head', 1, [
      ['lat', null, 9],
      ['log', 9, null],
      ['topo', 0, 5],
    ]);
    const truth = candidate('truth', 0, []);
    // lat and log are skipped; topo contributes 0 − 0 = 0.
    expect(decisiveTerm(head, truth)).toEqual({ term: 'topo', delta: 0 });
  });

  it('accumulates repeated term entries', () => {
    const head = candidate('head', 2, [
      ['lat', 0.5, 1],
      ['lat', 0.5, 1],
    ]);
    const truth = candidate('truth', 0, [['lat', 0.5, 2]]);
    expect(decisiveTerm(head, truth)).toEqual({ term: 'lat', delta: 0 });
  });

  it('breaks ties on delta by term name ascending', () => {
    const head = candidate('head', 2, [
      ['lat', 1, 1],
      ['fanout', 1, 1],
    ]);
    const truth = candidate('truth', 0, []);
    expect(decisiveTerm(head, truth)).toEqual({ term: 'fanout', delta: 1 });
  });

  it('reports a negative delta when every term favours the truth', () => {
    const head = candidate('head', 1, [['lat', 1, 1]]);
    const truth = candidate('truth', 2, [['lat', 1, 2]]);
    expect(decisiveTerm(head, truth)).toEqual({ term: 'lat', delta: -1 });
  });

  it('throws when neither candidate carries a contribution', () => {
    expect(() =>
      decisiveTerm(candidate('head', 0, [['lat', null, null]]), candidate('truth', 0, [])),
    ).toThrow('candidate-generation-audit: head and truth carry no term contributions');
  });
});

describe('missAuditRows', () => {
  it('skips hits and reports misses in file order with coverage', () => {
    const rows = missAuditRows(
      [
        perCase({
          datapack: 'hit',
          faultType: 'F',
          accepted: ['head'],
          ranked: ['head', 'a', 'b', 'c', 'd'],
        }),
        perCase({
          datapack: 'in',
          faultType: 'F',
          accepted: ['truth'],
          ranked: ['head', 'truth', 'b', 'c', 'd'],
        }),
        perCase({
          datapack: 'out',
          faultType: 'F',
          accepted: ['truth'],
          ranked: ['head', 'a', 'b', 'c', 'd'],
          truthRank: 9,
        }),
      ],
      [
        termsRow(
          'hit',
          'F',
          ['head'],
          [candidate('head', 2, [['selfAnomalyLog1p', 1, 1]]), candidate('truth', 1, [])],
        ),
        termsRow(
          'in',
          'F',
          ['truth'],
          [
            candidate('head', 2, [['lat', 1, 1]]),
            candidate('truth', 1, [['selfAnomalyLog1p', 1, 1]]),
          ],
        ),
        termsRow(
          'out',
          'F',
          ['truth'],
          [candidate('head', 2, [['lat', 1, 1]]), candidate('truth', 0.5, [])],
        ),
      ],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      datapack: 'in',
      coverage: 'recorded',
      head: 'head',
      truth: 'truth',
      headScore: 2,
      truthScore: 1,
      gap: 1,
      truthRank: 2,
    });
    expect(rows[0]!.decisive).toEqual({ term: 'lat', delta: 1 });
    expect(rows[1]).toMatchObject({ datapack: 'out', coverage: 'outside', truthRank: 9 });
  });

  it('breaks a tie between accepted candidates by id ascending', () => {
    const rows = missAuditRows(
      [perCase({ accepted: ['b', 'a'], ranked: ['head', 'x', 'y', 'z', 'w'] })],
      [
        termsRow(
          'dp',
          'NetworkBandwidth',
          ['b', 'a'],
          [
            candidate('head', 2, [['lat', 1, 1]]),
            candidate('b', 1, [['selfAnomalyLog1p', 1, 1]]),
            candidate('a', 1, [['selfAnomalyLog1p', 1, 2]]),
          ],
        ),
      ],
    );
    expect(rows[0]!.truth).toBe('a');
    expect(rows[0]!.truthScore).toBe(1);
  });

  it('replaces the witness on a strictly higher score and keeps the smaller id on equality', () => {
    const rows = missAuditRows(
      [perCase({ accepted: ['b', 'a', 'c', 'd'], ranked: ['head', 'x', 'y', 'z', 'w'] })],
      [
        termsRow(
          'dp',
          'NetworkBandwidth',
          ['b', 'a', 'c', 'd'],
          [
            candidate('head', 9, [['lat', 1, 1]]),
            candidate('b', 1, [['selfAnomalyLog1p', 1, 1]]),
            candidate('a', 1, [['selfAnomalyLog1p', 1, 2]]),
            candidate('c', 2, [['selfAnomalyLog1p', 1, 3]]),
            candidate('d', 2, []),
          ],
        ),
      ],
    );
    // b set the witness, a replaced it on the equal-score id tie, c then won on score, d did not replace c.
    expect(rows[0]!.truth).toBe('c');
    expect(rows[0]!.truthScore).toBe(2);
  });

  it('throws when a miss has no terms row', () => {
    expect(() => missAuditRows([perCase()], [])).toThrow(
      'candidate-generation-audit: no terms row for dp / NetworkBandwidth',
    );
  });

  it('throws when the head id is missing from the terms row', () => {
    expect(() =>
      missAuditRows(
        [perCase()],
        [termsRow('dp', 'NetworkBandwidth', ['truth'], [candidate('truth', 1, [['lat', 1, 1]])])],
      ),
    ).toThrow('candidate-generation-audit: head head missing from terms for dp');
  });

  it('throws when no accepted candidate was scored', () => {
    expect(() =>
      missAuditRows(
        [perCase()],
        [termsRow('dp', 'NetworkBandwidth', ['truth'], [candidate('head', 2, [['lat', 1, 1]])])],
      ),
    ).toThrow('candidate-generation-audit: no accepted candidate scored for dp / NetworkBandwidth');
  });
});

describe('histograms and coverage', () => {
  const rows = missAuditRows(
    [
      perCase({
        datapack: 'a',
        faultType: 'F',
        accepted: ['t'],
        ranked: ['h', 't', 'y', 'z', 'w'],
      }),
      perCase({
        datapack: 'b',
        faultType: 'F',
        accepted: ['t'],
        ranked: ['h', 'x', 'y', 'z', 'w'],
        truthRank: 6,
      }),
      perCase({
        datapack: 'c',
        faultType: 'F',
        accepted: ['t'],
        ranked: ['h', 'x', 'y', 'z', 'w'],
        truthRank: 7,
      }),
      perCase({
        datapack: 'd',
        faultType: 'F',
        accepted: ['t'],
        ranked: ['h', 'x', 'y', 'z', 'w'],
        truthRank: 8,
      }),
    ],
    [
      termsRow('a', 'F', ['t'], [candidate('h', 2, [['lat', 1, 1]]), candidate('t', 1, [])]),
      termsRow('b', 'F', ['t'], [candidate('h', 2, [['lat', 1, 1]]), candidate('t', 1, [])]),
      termsRow(
        'c',
        'F',
        ['t'],
        [candidate('h', 2, [['selfAnomalyLog1p', 1, 1]]), candidate('t', 1, [])],
      ),
      termsRow(
        'd',
        'F',
        ['t'],
        [candidate('h', 2, [['selfAnomalyLog1p', 1, 1]]), candidate('t', 1, [])],
      ),
    ],
  );

  it('decisive histogram sorts by count descending then term ascending', () => {
    expect(decisiveHistogram(rows)).toEqual([
      { term: 'lat', count: 2 },
      { term: 'selfAnomalyLog1p', count: 2 },
    ]);
  });

  it('breaks an equal-count histogram tie in both insertion orders', () => {
    const make = (term: string): MissAuditRow => ({
      datapack: 'd',
      faultType: 'F',
      truthRank: 2,
      coverage: 'outside',
      head: 'h',
      truth: 't',
      headScore: 2,
      truthScore: 1,
      gap: 1,
      decisive: { term, delta: 1 },
    });
    expect(decisiveHistogram([make('selfAnomalyLog1p'), make('lat')])).toEqual([
      { term: 'lat', count: 1 },
      { term: 'selfAnomalyLog1p', count: 1 },
    ]);
  });

  it('coverage summary splits recorded and outside', () => {
    expect(coverageSummary(rows)).toEqual({ total: 4, recorded: 1, outside: 3 });
    expect(coverageSummary([])).toEqual({ total: 0, recorded: 0, outside: 0 });
  });

  it('attribution classification counts credit terms', () => {
    expect(ATTRIBUTION_TERMS).toContain('lat');
    expect(isAttributionTerm('fanout')).toBe(true);
    expect(isAttributionTerm('selfAnomalyLog1p')).toBe(false);
    expect(attributionCount(rows)).toBe(2);
  });
});

describe('widthLadder', () => {
  it('counts hits with depth < k and excludes absent rows', () => {
    const rows: DepthRow[] = [
      depthRow({ datapack: 'a', depth: 0 }),
      depthRow({ datapack: 'b', depth: 1 }),
      depthRow({ datapack: 'c', depth: 2 }),
      depthRow({ datapack: 'd', depth: null }),
    ];
    expect(widthLadder(rows, [1, 2, 3])).toEqual([
      { k: 1, hits: 1, population: 4 },
      { k: 2, hits: 2, population: 4 },
      { k: 3, hits: 3, population: 4 },
    ]);
  });

  it('defaults to the declared widths and handles an empty population', () => {
    const ladder = widthLadder([]);
    expect(ladder.map((rung) => rung.k)).toEqual([...DEFAULT_WIDTHS]);
    expect(ladder.every((rung) => rung.hits === 0 && rung.population === 0)).toBe(true);
  });
});

describe('selectorIntegrity', () => {
  const fullTop: readonly (readonly [string, number | null])[] = [
    ['head', 5],
    ['second', 4],
    ['third', 3],
    ['fourth', 2],
    ['fifth', 1],
    ['truth', 0],
  ];

  it('reports prefix agreement, absent truths and sorted pool sizes', () => {
    const perCases = [
      perCase({ datapack: 'a', truthRank: 1 }),
      perCase({ datapack: 'b', truthRank: 0 }),
      perCase({ datapack: 'c', truthRank: 2 }),
    ];
    const depths = [
      depthRow({ datapack: 'a', candidates: 50, top: fullTop }),
      depthRow({ datapack: 'b', candidates: 49, top: fullTop }),
      depthRow({
        datapack: 'c',
        candidates: 49,
        accepted: ['truth'],
        depth: 5,
        top: [
          ['head', 5],
          ['other', 4],
          ['third', 3],
          ['fourth', 2],
          ['fifth', 1],
        ],
      }),
    ];
    expect(selectorIntegrity(perCases, depths)).toEqual({
      cases: 3,
      truthAbsent: 1,
      rankedMatchesPrefix: 2,
      poolSizes: [
        { pool: 49, count: 2 },
        { pool: 50, count: 1 },
      ],
    });
  });

  it('does not count a shorter prefix as a match', () => {
    const perCases = [perCase({ datapack: 'a' })];
    const depths = [depthRow({ datapack: 'a', top: [['head', 1]] })];
    expect(selectorIntegrity(perCases, depths).rankedMatchesPrefix).toBe(0);
  });

  it('throws when a per-case row has no depth row', () => {
    expect(() => selectorIntegrity([perCase({ datapack: 'missing' })], [])).toThrow(
      'candidate-generation-audit: no depth row for missing / NetworkBandwidth',
    );
  });
});

describe('coverageOutServices', () => {
  it('lists every accepted service of coverage-out cases only', () => {
    const entries = coverageOutServices([
      perCase({ datapack: 'hit', accepted: ['head'], ranked: ['head', 'a', 'b', 'c', 'd'] }),
      perCase({
        datapack: 'covered',
        accepted: ['truth'],
        ranked: ['head', 'truth', 'b', 'c', 'd'],
      }),
      perCase({
        datapack: 'out',
        accepted: ['truth', 'second'],
        ranked: ['head', 'a', 'b', 'c', 'd'],
        truthRank: 9,
      }),
    ]);
    expect(entries).toEqual([
      { datapack: 'out', faultType: 'NetworkBandwidth', service: 'truth' },
      { datapack: 'out', faultType: 'NetworkBandwidth', service: 'second' },
    ]);
  });
});

describe('measurement state and census', () => {
  it('classifies measured, unprofiled and unmeasured services', () => {
    expect(measurementState(support({ rawMaxDep: 5 }))).toBe('measured');
    expect(measurementState(support({ rawMaxDep: 0.99 }))).toBe('unprofiled');
    expect(measurementState(support({ rawMaxDep: 0 }))).toBe('unprofiled');
    expect(measurementState(support({ rawMaxDep: null }))).toBe('unmeasured');
    expect(measurementState(support({ nseries: 0, rawMaxDep: 9 }))).toBe('unmeasured');
  });

  it('census reports the three states in fixed order', () => {
    const census = measurementCensus([
      support({ service: 'a', rawMaxDep: 3 }),
      support({ service: 'b', rawMaxDep: 0.5 }),
      support({ service: 'c', nseries: 0 }),
      support({ service: 'd', rawMaxDep: 1 }),
    ]);
    expect(census).toEqual([
      { state: 'measured', count: 2 },
      { state: 'unprofiled', count: 1 },
      { state: 'unmeasured', count: 1 },
    ]);
    expect(measurementCensus([])).toEqual([
      { state: 'measured', count: 0 },
      { state: 'unprofiled', count: 0 },
      { state: 'unmeasured', count: 0 },
    ]);
  });
});

describe('caseKey', () => {
  it('separates datapack and fault type with a delimiter no id contains', () => {
    expect(caseKey('a', 'b')).toBe('a\u0000b');
    expect(caseKey('a', 'b')).not.toBe(caseKey('ab', ''));
  });
});

describe('parseTermsAudit', () => {
  const valid = JSON.stringify({
    datapack: 'dp',
    faultType: 'F',
    accepted: ['a'],
    candidates: [
      {
        id: 'a',
        score: 1,
        terms: [
          ['restart', 1, 1],
          ['latencyMagnitude', null, 2],
          ['lat', 0.5, null],
        ],
      },
    ],
  });

  it('accepts unknown term names and null weights or values', () => {
    const rows = parseTermsAudit(`${valid}\n\n`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      datapack: 'dp',
      faultType: 'F',
      accepted: ['a'],
      candidates: [
        {
          id: 'a',
          score: 1,
          terms: [
            ['restart', 1, 1],
            ['latencyMagnitude', null, 2],
            ['lat', 0.5, null],
          ],
        },
      ],
    });
  });

  it('refuses invalid JSON and a non-object line', () => {
    expect(() => parseTermsAudit('{oops')).toThrow('terms line 1: invalid JSON');
    expect(() => parseTermsAudit('0')).toThrow('terms line 1 must be an object');
    expect(() => parseTermsAudit('  \n[1]')).toThrow('terms line 2 must be an object');
  });

  it('refuses missing or malformed top-level fields', () => {
    const base = JSON.parse(valid) as Record<string, unknown>;
    expect(() => parseTermsAudit(JSON.stringify({ ...base, datapack: 1 }))).toThrow(
      'datapack must be a string',
    );
    expect(() => parseTermsAudit(JSON.stringify({ ...base, faultType: 1 }))).toThrow(
      'faultType must be a string',
    );
    expect(() => parseTermsAudit(JSON.stringify({ ...base, accepted: 'a' }))).toThrow(
      'accepted must be an array of strings',
    );
    expect(() => parseTermsAudit(JSON.stringify({ ...base, accepted: [1] }))).toThrow(
      'accepted must be an array of strings',
    );
    expect(() => parseTermsAudit(JSON.stringify({ ...base, candidates: 'x' }))).toThrow(
      'candidates must be an array',
    );
  });

  it('refuses malformed candidates', () => {
    const wrap = (candidate: unknown): string =>
      JSON.stringify({ datapack: 'dp', faultType: 'F', accepted: ['a'], candidates: [candidate] });
    expect(() => parseTermsAudit(wrap(1))).toThrow('dp candidate 0 must be an object');
    expect(() => parseTermsAudit(wrap({ id: 1, score: 1, terms: [] }))).toThrow(
      'dp candidate 0 id must be a string',
    );
    expect(() => parseTermsAudit(wrap({ id: 'a', score: null, terms: [] }))).toThrow(
      'dp candidate 0 score must be a finite number',
    );
    expect(() => parseTermsAudit(wrap({ id: 'a', score: 1, terms: 'x' }))).toThrow(
      'dp candidate 0 terms must be an array',
    );
  });

  it('refuses malformed term triples', () => {
    const wrap = (terms: unknown): string =>
      JSON.stringify({
        datapack: 'dp',
        faultType: 'F',
        accepted: ['a'],
        candidates: [{ id: 'a', score: 1, terms }],
      });
    expect(() => parseTermsAudit(wrap([['lat', 1]]))).toThrow(
      'dp candidate 0 term 0 must be a [name, weight, value] triple',
    );
    expect(() => parseTermsAudit(wrap([[1, 1, 1]]))).toThrow(
      'dp candidate 0 term 0 name must be a string',
    );
    expect(() => parseTermsAudit(wrap([['lat', 'x', 1]]))).toThrow(
      'dp candidate 0 term 0 weight must be a finite number',
    );
    expect(() => parseTermsAudit(wrap([['lat', 1, 'x']]))).toThrow(
      'dp candidate 0 term 0 value must be a finite number',
    );
  });
});
