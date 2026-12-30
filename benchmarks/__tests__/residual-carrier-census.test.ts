import { describe, expect, it } from 'vitest';

import type { LabelPriorProfile, ScoreTerm } from '../../src/core/index.js';
import type { FSE26MetricSeries, FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import type { TermTriple } from '../src/lat-carrier-census.js';
import {
  compareNumberMaps,
  compareResidualReplay,
  FAILED_EDGE_TERM,
  highestScoringAccepted,
  LABEL_PRIOR_TERM,
  labelPriorSlopeOfResult,
  LOG_TERM,
  profileResidualCarrier,
  rankCandidates,
  replayResidualTerms,
  RESIDUAL_TERMS,
  residualContributionsOfResult,
  type ResidualCandidate,
  type ResidualProfileInput,
  type ResidualTerm,
} from '../src/residual-carrier-census.js';

function series(metric: string, values: readonly number[]): FSE26MetricSeries {
  return { metric, start: 0, step: 1000, values };
}

const FLAT = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const SPIKE = [1, 1, 1, 1, 1, 1, 10, 10, 10, 10, 10, 10];

function rawCase(): FSE26RawCase {
  return {
    datapack: 'tiny-1',
    faultType: 'NetworkBandwidth',
    groundTruthServices: ['a'],
    injectTimeMs: 6000,
    metrics: {
      a: [series('container.cpu.usage', SPIKE), series('http.server.request.duration.max', SPIKE)],
      b: [series('http.server.request.duration.max', SPIKE)],
      c: [series('container.cpu.usage', FLAT), series('http.server.request.duration.max', FLAT)],
    },
    traceEdges: [
      ['b', 'a'],
      ['c', 'a'],
    ],
  };
}

const PRIOR: LabelPriorProfile = {
  counts: new Map([
    ['a', 3],
    ['b', 1],
  ]),
  labelled: 5,
};

function candidate(
  service: string,
  score: number,
  terms: readonly TermTriple[],
): ResidualCandidate {
  return { service, score, terms };
}

function profileInput(overrides: Partial<ResidualProfileInput> = {}): ResidualProfileInput {
  return {
    datapack: 'case-1',
    faultType: 'NetworkCorrupt',
    carrier: LOG_TERM,
    head: 'head',
    witness: 'witness',
    truthRank: 3,
    pool: 3,
    candidates: [
      candidate('head', 1.5, [
        [LOG_TERM, 1, 0.5],
        ['selfAnomalyLog1p', 1, 0.3],
      ]),
      candidate('witness', 1.1, [
        [LOG_TERM, 1, 0],
        ['selfAnomalyLog1p', 1, 0.2],
      ]),
      candidate('other', 0.2, []),
    ],
    evidence: {
      logScores: new Map([
        ['head', 0.5],
        ['witness', 0],
      ]),
      failedEdgeScores: new Map([['head', 1]]),
      labelPrior: PRIOR,
    },
    ...overrides,
  };
}

describe('residualContributionsOfResult', () => {
  it('extracts the three term contributions', () => {
    const result = {
      serviceId: 'a',
      terms: [
        { name: 'selfAnomalyLog1p', contribution: 0.3 },
        { name: LOG_TERM, contribution: 0.5 },
        { name: FAILED_EDGE_TERM, contribution: 0 },
        { name: LABEL_PRIOR_TERM, contribution: -0.2 },
      ] as readonly ScoreTerm[],
    };
    expect(residualContributionsOfResult(result)).toEqual({
      log: 0.5,
      failedEdge: 0,
      labelPrior: -0.2,
    });
  });

  it('refuses a result whose terms are absent', () => {
    expect(() => residualContributionsOfResult({ serviceId: 'a' })).toThrow(
      /a carries no log contribution/,
    );
  });

  it('refuses a result whose term carries no numeric contribution', () => {
    const result = {
      serviceId: 'b',
      terms: [{ name: LOG_TERM, cause: 'WEIGHT_ZERO' } as unknown as ScoreTerm],
    };
    expect(() => residualContributionsOfResult(result)).toThrow(/b carries no log contribution/);
  });

  it('refuses a result whose terms omit a residual term', () => {
    const result = {
      serviceId: 'c',
      terms: [
        { name: LOG_TERM, contribution: 1 },
        { name: FAILED_EDGE_TERM, contribution: 0 },
      ] as readonly ScoreTerm[],
    };
    expect(() => residualContributionsOfResult(result)).toThrow(
      /c carries no labelPrior contribution/,
    );
  });
});

describe('labelPriorSlopeOfResult', () => {
  it('returns the numeric slope of the labelPrior term', () => {
    const result = {
      serviceId: 'a',
      terms: [{ name: LABEL_PRIOR_TERM, contribution: -0.2, slope: -2 }] as readonly ScoreTerm[],
    };
    expect(labelPriorSlopeOfResult(result)).toBe(-2);
  });

  it('refuses a result whose terms are absent', () => {
    expect(() => labelPriorSlopeOfResult({ serviceId: 'a' })).toThrow(
      /a carries no labelPrior slope/,
    );
  });

  it('refuses a result whose labelPrior term has no numeric slope', () => {
    const result = {
      serviceId: 'b',
      terms: [
        { name: LABEL_PRIOR_TERM, contribution: 0, cause: 'MAP_EMPTY' },
      ] as unknown as readonly ScoreTerm[],
    };
    expect(() => labelPriorSlopeOfResult(result)).toThrow(/b carries no labelPrior slope/);
  });

  it('refuses a result whose terms omit labelPrior', () => {
    const result = {
      serviceId: 'c',
      terms: [{ name: LOG_TERM, contribution: 1 }] as readonly ScoreTerm[],
    };
    expect(() => labelPriorSlopeOfResult(result)).toThrow(/c carries no labelPrior slope/);
  });
});

describe('compareNumberMaps', () => {
  it('reports every compared service and no mismatch when the maps agree', () => {
    expect(compareNumberMaps(new Map([['a', 0.25]]), new Map([['a', 0.25]]))).toEqual({
      checked: 1,
      mismatches: [],
    });
  });

  it('accepts a difference inside the tolerance and refuses one outside it', () => {
    const inside = compareNumberMaps(new Map([['a', 0.25]]), new Map([['a', 0.25 + 5e-7]]));
    expect(inside.mismatches).toEqual([]);
    const outside = compareNumberMaps(new Map([['a', 0.25]]), new Map([['a', 0.25 + 2e-6]]));
    expect(outside.mismatches).toEqual([{ service: 'a', recorded: 0.25, replayed: 0.25 + 2e-6 }]);
  });

  it('honours an explicit tolerance', () => {
    expect(
      compareNumberMaps(new Map([['a', 0.25]]), new Map([['a', 0.26]]), 0.02).mismatches,
    ).toEqual([]);
    expect(
      compareNumberMaps(new Map([['a', 0.25]]), new Map([['a', 0.26]]), 0.001).mismatches,
    ).toHaveLength(1);
  });

  it('reports a service missing from either side with a null and sorts the walk', () => {
    const check = compareNumberMaps(
      new Map([
        ['z', 1],
        ['only-left', 0.25],
        ['b', 1],
      ]),
      new Map([
        ['only-right', 0],
        ['b', 1],
        ['z', 1],
      ]),
    );
    expect(check.checked).toBe(4);
    expect(check.mismatches).toEqual([
      { service: 'only-left', recorded: 0.25, replayed: null },
      { service: 'only-right', recorded: null, replayed: 0 },
    ]);
  });
});

describe('compareResidualReplay', () => {
  function maps(log: ReadonlyMap<string, number>, failedEdge: ReadonlyMap<string, number>) {
    return {
      log,
      failedEdge,
      labelPrior: new Map<string, number>(),
    } satisfies Record<ResidualTerm, ReadonlyMap<string, number>>;
  }

  it('sums the checked rows over the three terms and tags each mismatch with its term', () => {
    const same = maps(new Map([['a', 1]]), new Map([['a', 0]]));
    expect(compareResidualReplay(same, same)).toEqual({ checked: 2, mismatches: [] });

    const recorded = maps(
      new Map([
        ['a', 1],
        ['b', 0],
      ]),
      new Map([['a', 0]]),
    );
    const replayed = maps(
      new Map([
        ['a', 0.5],
        ['c', 0],
      ]),
      new Map([['a', 0]]),
    );
    const check = compareResidualReplay(recorded, replayed);
    expect(check.checked).toBe(4);
    expect(check.mismatches).toHaveLength(3);
    expect(check.mismatches.every((mismatch) => mismatch.term === LOG_TERM)).toBe(true);
  });

  it('passes an explicit tolerance through to every term', () => {
    const recorded = maps(new Map([['a', 1]]), new Map([['a', 1]]));
    const replayed = maps(new Map([['a', 1.01]]), new Map([['a', 1.01]]));
    expect(compareResidualReplay(recorded, replayed, 0.05).mismatches).toEqual([]);
    expect(compareResidualReplay(recorded, replayed, 0.001).mismatches).toHaveLength(2);
  });
});

describe('replayResidualTerms', () => {
  it('replays all three terms without a prior and reports empty maps', () => {
    const replay = replayResidualTerms(rawCase());
    expect([...replay.contributions.log.keys()]).toEqual(['a', 'b']);
    expect([...replay.contributions.failedEdge.keys()]).toEqual(['a', 'b']);
    expect([...replay.contributions.labelPrior.keys()]).toEqual(['a', 'b']);
    expect(replay.contributions.log.get('a')).toBe(0);
    expect(replay.contributions.labelPrior.get('a')).toBe(0);
    expect(replay.logScores?.size ?? 0).toBe(0);
    expect(replay.failedEdgeScores?.size ?? 0).toBe(0);
    expect(replay.labelPrior).toBeUndefined();
    expect(replay.labelPriorValues).toBeUndefined();
    expect(replay.labelPriorSlopes.size).toBe(0);
  });

  it('attaches the prior profile and reproduces its log-probabilities as slopes', () => {
    const replay = replayResidualTerms(rawCase(), PRIOR);
    expect(replay.labelPrior).toEqual(PRIOR);
    expect(replay.labelPriorValues).toBeDefined();
    expect(replay.labelPriorSlopes.size).toBe(2);
    for (const [service, value] of replay.labelPriorValues!) {
      expect(replay.labelPriorSlopes.get(service)).toBeCloseTo(value, 12);
      expect(replay.contributions.labelPrior.get(service)).toBeCloseTo(0.1 * value, 12);
    }
    expect(replay.contributions.labelPrior.get('a')).toBeLessThan(0);
  });

  it('treats a zero-incident profile as no prior at all', () => {
    const empty: LabelPriorProfile = { counts: new Map(), labelled: 0 };
    const replay = replayResidualTerms(rawCase(), empty);
    expect(replay.labelPrior).toEqual(empty);
    expect(replay.labelPriorValues).toBeUndefined();
    expect(replay.labelPriorSlopes.size).toBe(0);
  });
});

describe('rankCandidates', () => {
  const candidates = [
    candidate('b', 1, [
      [LOG_TERM, 1, 0],
      [FAILED_EDGE_TERM, 3, 1],
    ]),
    candidate('a', 2, [
      [LOG_TERM, 1, 1],
      [FAILED_EDGE_TERM, 0, 0],
    ]),
    candidate('c', 1, [
      [LOG_TERM, 1, 0],
      [FAILED_EDGE_TERM, 0, 0],
    ]),
  ];

  it('ranks by recorded score with code-unit tie breaking', () => {
    expect(rankCandidates(candidates)).toEqual(['a', 'b', 'c']);
  });

  it('subtracts the chosen term and breaks the new tie by service id', () => {
    expect(rankCandidates(candidates, FAILED_EDGE_TERM)).toEqual(['a', 'c', 'b']);
    expect(rankCandidates(candidates, LOG_TERM)).toEqual(['a', 'b', 'c']);
  });

  it('rankCandidates of an empty case is empty', () => {
    expect(rankCandidates([])).toEqual([]);
  });
});

describe('highestScoringAccepted', () => {
  it('returns the accepted candidate with the highest score', () => {
    const candidates = [candidate('a', 1, []), candidate('b', 3, []), candidate('c', 2, [])];
    expect(highestScoringAccepted(candidates, ['a', 'b'])?.service).toBe('b');
  });

  it('ignores non-accepted candidates', () => {
    const candidates = [candidate('a', 1, []), candidate('z', 9, [])];
    expect(highestScoringAccepted(candidates, ['a'])?.service).toBe('a');
  });

  it('breaks a tie by code-unit order regardless of candidate order', () => {
    expect(
      highestScoringAccepted([candidate('b', 1, []), candidate('a', 1, [])], ['a', 'b'])?.service,
    ).toBe('a');
    expect(
      highestScoringAccepted([candidate('a', 1, []), candidate('b', 1, [])], ['a', 'b'])?.service,
    ).toBe('a');
  });

  it('returns undefined when no accepted candidate is in the candidate set', () => {
    expect(highestScoringAccepted([candidate('a', 1, [])], ['x'])).toBeUndefined();
    expect(highestScoringAccepted([], ['a'])).toBeUndefined();
  });
});

describe('profileResidualCarrier', () => {
  it('profiles a log carrier row with its recorded arithmetic and map entries', () => {
    const profile = profileResidualCarrier(profileInput());
    expect(profile.carrier).toBe(LOG_TERM);
    expect(profile.head).toBe('head');
    expect(profile.witness).toBe('witness');
    expect(profile.headScore).toBe(1.5);
    expect(profile.witnessScore).toBe(1.1);
    expect(profile.margin).toBeCloseTo(0.4, 12);
    expect(profile.headContribution).toBeCloseTo(0.5, 12);
    expect(profile.witnessContribution).toBe(0);
    expect(profile.carrierGap).toBeCloseTo(0.5, 12);
    expect(profile.marginWithoutCarrier).toBeCloseTo(-0.1, 12);
    expect(profile.headWeight).toBe(1);
    expect(profile.headValue).toBe(0.5);
    expect(profile.witnessWeight).toBe(1);
    expect(profile.witnessValue).toBe(0);
    expect(profile.truthRank).toBe(3);
    expect(profile.pool).toBe(3);
    expect(profile.detail).toEqual({
      kind: 'log',
      logMapSize: 2,
      headLogScore: 0.5,
      witnessLogScore: 0,
    });
  });

  it('reports absent log entries as null and covers an absent map', () => {
    const empty = profileResidualCarrier(
      profileInput({
        evidence: { logScores: new Map(), failedEdgeScores: undefined, labelPrior: undefined },
      }),
    );
    expect(empty.detail).toEqual({
      kind: 'log',
      logMapSize: 0,
      headLogScore: null,
      witnessLogScore: null,
    });
    const absent = profileResidualCarrier(
      profileInput({
        evidence: { logScores: undefined, failedEdgeScores: undefined, labelPrior: undefined },
      }),
    );
    expect(absent.detail).toEqual({
      kind: 'log',
      logMapSize: null,
      headLogScore: null,
      witnessLogScore: null,
    });
  });

  it('profiles a failedEdge carrier row with weight, value and the failed-edge map', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: FAILED_EDGE_TERM,
        candidates: [
          candidate('head', 4, [[FAILED_EDGE_TERM, 3, 1]]),
          candidate('witness', 1.5, [[FAILED_EDGE_TERM, null, null]]),
        ],
        evidence: {
          logScores: undefined,
          failedEdgeScores: new Map([
            ['head', 1],
            ['other', 0.25],
          ]),
          labelPrior: undefined,
        },
      }),
    );
    expect(profile.margin).toBeCloseTo(2.5, 12);
    expect(profile.headContribution).toBe(3);
    expect(profile.witnessContribution).toBe(0);
    expect(profile.carrierGap).toBe(3);
    expect(profile.marginWithoutCarrier).toBeCloseTo(-0.5, 12);
    expect(profile.headWeight).toBe(3);
    expect(profile.headValue).toBe(1);
    expect(profile.witnessWeight).toBeNull();
    expect(profile.witnessValue).toBeNull();
    expect(profile.detail).toEqual({
      kind: 'failedEdge',
      failedEdgeMapSize: 2,
      headFailedEdgeScore: 1,
      witnessFailedEdgeScore: null,
    });
  });

  it('reports a failedEdge carrier without a map as null detail', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: FAILED_EDGE_TERM,
        evidence: { logScores: undefined, failedEdgeScores: undefined, labelPrior: undefined },
      }),
    );
    expect(profile.detail).toEqual({
      kind: 'failedEdge',
      failedEdgeMapSize: null,
      headFailedEdgeScore: null,
      witnessFailedEdgeScore: null,
    });
  });

  it('profiles a labelPrior carrier row with history counts and log-probabilities', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: LABEL_PRIOR_TERM,
        candidates: [
          candidate('head', 0.5, [[LABEL_PRIOR_TERM, 0.1, -3.4]]),
          candidate('witness', 0.4, [[LABEL_PRIOR_TERM, 0.1, -4.2]]),
        ],
        evidence: {
          logScores: undefined,
          failedEdgeScores: undefined,
          labelPrior: {
            counts: new Map([['head', 45]]),
            labelled: 1421,
          },
        },
      }),
    );
    expect(profile.carrierGap).toBeCloseTo(0.08, 12);
    expect(profile.marginWithoutCarrier).toBeCloseTo(0.02, 12);
    expect(profile.headWeight).toBe(0.1);
    expect(profile.headValue).toBe(-3.4);
    expect(profile.witnessValue).toBe(-4.2);
    expect(profile.detail).toEqual({
      kind: 'labelPrior',
      labelled: 1421,
      vocabulary: 1,
      headCount: 45,
      witnessCount: 0,
      headLogP: -3.4,
      witnessLogP: -4.2,
    });
  });

  it('reads both history counts when both services are in the history', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: LABEL_PRIOR_TERM,
        candidates: [
          candidate('head', 0.5, [[LABEL_PRIOR_TERM, 0.1, -3.4]]),
          candidate('witness', 0.4, [[LABEL_PRIOR_TERM, 0.1, -4.2]]),
        ],
        evidence: {
          logScores: undefined,
          failedEdgeScores: undefined,
          labelPrior: {
            counts: new Map([
              ['head', 45],
              ['witness', 21],
            ]),
            labelled: 1421,
          },
        },
      }),
    );
    expect(profile.detail).toMatchObject({ headCount: 45, witnessCount: 21, vocabulary: 2 });
  });

  it('reads a zero head count when the history never saw the head', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: LABEL_PRIOR_TERM,
        candidates: [
          candidate('head', 0.5, [[LABEL_PRIOR_TERM, 0.1, -4.0]]),
          candidate('witness', 0.4, [[LABEL_PRIOR_TERM, 0.1, -4.2]]),
        ],
        evidence: {
          logScores: undefined,
          failedEdgeScores: undefined,
          labelPrior: {
            counts: new Map([['witness', 21]]),
            labelled: 1421,
          },
        },
      }),
    );
    expect(profile.detail).toMatchObject({ headCount: 0, witnessCount: 21, vocabulary: 1 });
  });

  it('uses null weight and value when no non-null triple exists', () => {
    const profile = profileResidualCarrier(
      profileInput({
        carrier: LOG_TERM,
        candidates: [
          candidate('head', 1, [
            ['selfAnomalyLog1p', 1, 0.2],
            [LOG_TERM, null, null],
          ]),
          candidate('witness', 1, [[LOG_TERM, 1, null]]),
        ],
      }),
    );
    expect(profile.headWeight).toBeNull();
    expect(profile.headValue).toBeNull();
    expect(profile.witnessWeight).toBeNull();
    expect(profile.witnessValue).toBeNull();
    expect(profile.headContribution).toBe(0);
    expect(profile.witnessContribution).toBe(0);
  });

  it('refuses a head or witness that is not a candidate', () => {
    expect(() => profileResidualCarrier(profileInput({ head: 'ghost' }))).toThrow(
      /case-1: head ghost is not a candidate/,
    );
    expect(() => profileResidualCarrier(profileInput({ witness: 'ghost' }))).toThrow(
      /case-1: witness ghost is not a candidate/,
    );
  });

  it('refuses a labelPrior carrier row without a prior profile', () => {
    expect(() =>
      profileResidualCarrier(
        profileInput({
          carrier: LABEL_PRIOR_TERM,
          evidence: { logScores: undefined, failedEdgeScores: undefined, labelPrior: undefined },
        }),
      ),
    ).toThrow(/case-1: no label-prior profile/);
  });

  it('refuses an unknown carrier term from a runtime artifact', () => {
    expect(() =>
      profileResidualCarrier(profileInput({ carrier: 'mystery' as unknown as ResidualTerm })),
    ).toThrow(/unknown carrier term: mystery/);
  });

  it('exposes the fixed triple of residual terms', () => {
    expect([...RESIDUAL_TERMS]).toEqual(['log', 'failedEdge', 'labelPrior']);
  });
});
