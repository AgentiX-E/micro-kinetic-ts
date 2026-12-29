import { describe, expect, it } from 'vitest';

import {
  carrierTerm,
  FSE26_LAT_REPLAY_CONFIG,
  FSE26_LAT_WEIGHT,
  graphRelation,
  latEdgeProfiles,
  replayLatScores,
  termContribution,
  type RawLatCase,
  type TermTriple,
} from '../src/lat-carrier-census.js';

function rawCase(
  edges: readonly (readonly [string, string, number, number])[] | undefined,
  nodes: readonly string[] = ['a', 'b', 'c', 'd'],
  failed = false,
): RawLatCase {
  const metrics: Record<string, unknown> = {};
  for (const node of nodes) metrics[node] = {};
  return {
    metrics,
    ...(edges === undefined ? {} : { traceEdgeLatency: edges }),
    ...(failed ? { failedTraceEdges: [{}] } : {}),
  };
}

describe('replayLatScores', () => {
  it('ignores edges outside the node set, self-calls and non-positive baselines', () => {
    const replay = replayLatScores(
      rawCase([
        ['a', 'a', 1, 100],
        ['a', 'x', 1, 100],
        ['x', 'b', 1, 100],
        ['a', 'b', 0, 100],
        ['a', 'b', 1, 100],
      ]),
    );
    expect(replay.championRise).toBe(100);
    expect([...replay.scores]).toEqual([['b', 1]]);
  });

  it('credits the single admitted callee at share 1 under the calibrated floor', () => {
    const replay = replayLatScores(rawCase([['a', 'b', 1, 100]]));
    expect(replay.floor).toBe(10.3);
    expect(replay.championRise).toBe(100);
    expect([...replay.scores]).toEqual([['b', 1]]);
  });

  it('lowers the floor to the relative bar on an unadjudicated case below the floor', () => {
    // Champion raw rise 5 -> relative floor 1 + 0.5 * 4 = 3; callee c (raw 2) is masked.
    const replay = replayLatScores(
      rawCase([
        ['a', 'b', 10, 50],
        ['a', 'c', 10, 20],
      ]),
    );
    expect(replay.floor).toBe(3);
    expect(replay.championRise).toBe(5);
    expect([...replay.scores.keys()]).toEqual(['b']);
    expect(replay.scores.get('b')).toBe(1);
  });

  it('keeps a callee whose rise is at or below 1 at share 0', () => {
    const replay = replayLatScores(
      rawCase([
        ['a', 'b', 10, 50],
        ['a', 'c', 10, 8],
      ]),
    );
    expect(replay.scores.get('b')).toBe(1);
    expect(replay.scores.get('c')).toBe(0);
    expect(replay.scores.size).toBe(2);
  });

  it('uses the calibrated floor when the case carries failed edges', () => {
    const replay = replayLatScores(
      rawCase(
        [
          ['a', 'b', 10, 50],
          ['a', 'c', 10, 8],
        ],
        ['a', 'b', 'c'],
        true,
      ),
    );
    expect(replay.floor).toBe(10.3);
    // b's raw rise 5 is masked by the calibrated floor; c's 0.8 survives at 0, so max is 0.
    expect(replay.scores.size).toBe(0);
  });

  it('returns an empty map when the case carries no edges at all', () => {
    const replay = replayLatScores(rawCase(undefined));
    expect(replay.floor).toBe(1);
    expect(replay.championRise).toBe(0);
    expect(replay.scores.size).toBe(0);
  });

  it('applies the convex exponent at floor >= 2 and linear credit below it', () => {
    const edges = [
      ['a', 'b', 1, 4],
      ['a', 'c', 1, 2],
    ] as const;
    // every-case floor 1.5 < 2 -> linear shape even though the configured shape is convex.
    const linear = replayLatScores(rawCase(edges), {
      ...FSE26_LAT_REPLAY_CONFIG,
      calibratedFloor: 1.5,
      jurisdiction: 'every-case',
      baselineShrinkMs: 0,
    });
    expect(linear.floor).toBe(1.5);
    expect(linear.scores.get('b')).toBe(1);
    expect(linear.scores.get('c')).toBeCloseTo(Math.log1p(1) / Math.log1p(3), 12);

    const convex = replayLatScores(rawCase(edges), {
      ...FSE26_LAT_REPLAY_CONFIG,
      calibratedFloor: 2,
      jurisdiction: 'every-case',
      baselineShrinkMs: 0,
    });
    expect(convex.floor).toBe(2);
    expect(convex.scores.get('c')).toBeCloseTo(Math.pow(Math.log1p(1) / Math.log1p(3), 1.5), 12);
  });

  it('honours the linear shape when the configuration asks for it', () => {
    const replay = replayLatScores(rawCase([['a', 'b', 1, 100]]), {
      ...FSE26_LAT_REPLAY_CONFIG,
      shape: 'linear',
    });
    expect(replay.scores.get('b')).toBe(1);
    expect(FSE26_LAT_WEIGHT).toBe(0.561495);
  });
});

describe('latEdgeProfiles', () => {
  it('returns an empty map without edges', () => {
    expect(latEdgeProfiles(rawCase(undefined)).size).toBe(0);
  });

  it('skips edges with an unknown endpoint, a self-call, or a non-positive or non-finite baseline', () => {
    const profiles = latEdgeProfiles(
      rawCase([
        ['x', 'b', 1, 100],
        ['a', 'x', 1, 100],
        ['a', 'a', 1, 100],
        ['a', 'b', 0, 100],
        ['a', 'c', Number.NaN, 100],
        ['a', 'c', 1, Number.POSITIVE_INFINITY],
        ['a', 'd', 10, 100],
      ]),
    );
    expect([...profiles.keys()]).toEqual(['d']);
    expect(profiles.get('d')).toEqual({
      callee: 'd',
      caller: 'a',
      preMeanMs: 10,
      postMeanMs: 100,
      rawRise: 10,
      shrunkRise: 103 / 13,
    });
  });

  it('keeps the largest raw rise and the largest shrunk rise, which can come from different edges', () => {
    const profiles = latEdgeProfiles(
      rawCase([
        ['a', 'd', 1, 10], // raw 10, shrunk 13 / 4 = 3.25
        ['b', 'd', 1000, 9000], // raw 9, shrunk 9003 / 1003
      ]),
    );
    const profile = profiles.get('d')!;
    expect(profile.caller).toBe('b');
    expect(profile.rawRise).toBe(10);
    expect(profile.shrunkRise).toBeCloseTo(9003 / 1003, 12);
  });

  it('keeps the first edge when two edges tie on the shrunk rise', () => {
    const profiles = latEdgeProfiles(
      rawCase([
        ['a', 'd', 10, 100],
        ['b', 'd', 10, 100],
      ]),
    );
    expect(profiles.get('d')!.caller).toBe('a');
  });

  it('takes the baseline shrink as an argument', () => {
    const profiles = latEdgeProfiles(rawCase([['a', 'd', 10, 100]]), 0);
    expect(profiles.get('d')!.shrunkRise).toBe(10);
  });
});

describe('graphRelation', () => {
  const edges = [
    ['a', 'b'],
    ['b', 'c'],
    ['x', 'y'],
    ['y', 'x'],
  ] as const;

  it('reports self, ancestor, descendant and unrelated', () => {
    expect(graphRelation(edges, 'a', 'a')).toBe('self');
    expect(graphRelation(edges, 'a', 'c')).toBe('ancestor');
    expect(graphRelation(edges, 'c', 'a')).toBe('descendant');
    expect(graphRelation(edges, 'a', 'x')).toBe('unrelated');
  });

  it('terminates on cycles and handles isolated nodes without outgoing edges', () => {
    expect(graphRelation(edges, 'x', 'y')).toBe('ancestor');
    expect(graphRelation(edges, 'b', 'c')).toBe('ancestor');
    expect(graphRelation([['a', 'b']], 'b', 'a')).toBe('descendant');
    expect(graphRelation([['a', 'b']], 'b', 'c')).toBe('unrelated');
    expect(
      graphRelation(
        [
          ['a', 'b'],
          ['a', 'c'],
        ],
        'a',
        'c',
      ),
    ).toBe('ancestor');
    expect(graphRelation([], 'a', 'b')).toBe('unrelated');
  });
});

describe('termContribution and carrierTerm', () => {
  it('sums weighted values and skips null rows and other terms', () => {
    const terms: TermTriple[] = [
      ['lat', 0.5, 1],
      ['lat', 0.5, 0.5],
      ['lat', null, 1],
      ['lat', 1, null],
      ['fanout', 1, 1],
    ];
    expect(termContribution(terms, 'lat')).toBeCloseTo(0.75, 12);
    expect(termContribution(terms, 'missing')).toBe(0);
  });

  it('picks the term with the largest head-minus-truth contribution', () => {
    const head: TermTriple[] = [
      ['fanout', 1, 0.1],
      ['lat', 0.5, 1],
      ['log', 1, 0.5],
    ];
    const truth: TermTriple[] = [
      ['fanout', 1, 0.9],
      ['lat', null, null],
      ['log', 1, 0.4],
    ];
    expect(carrierTerm(head, truth)).toBe('lat');
  });

  it('keeps the first term on a tie and returns undefined when no term is weighted', () => {
    const head: TermTriple[] = [
      ['a', 1, 1],
      ['b', 1, 1],
    ];
    expect(carrierTerm(head, [])).toBe('a');
    expect(carrierTerm([['a', null, null]], [])).toBeUndefined();
    expect(carrierTerm([], [])).toBeUndefined();
  });
});
