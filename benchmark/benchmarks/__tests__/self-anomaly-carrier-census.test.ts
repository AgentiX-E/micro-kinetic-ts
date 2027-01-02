import { describe, expect, it } from 'vitest';

import type { ScoreTerm } from '../../src/core/index.js';
import type { FSE26MetricSeries, FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { TreePruner } from '../../src/tree/index.js';
import type { TermTriple } from '../src/lat-carrier-census.js';
import {
  compareSelfReplay,
  createFse26Pruner,
  profileSelfCarrier,
  recordedSelfSlope,
  replaySelfAnomalySlopes,
  SELF_ANOMALY_TERM,
  selfAnomalyOrder,
  selfAnomalyRank,
  selfSlopeOfResult,
  type SelfCensusCandidate,
} from '../src/self-anomaly-carrier-census.js';

function candidate(service: string, score: number, selfSlope: number): SelfCensusCandidate {
  return { service, score, selfSlope };
}

function durationSeries(values: readonly number[]): readonly FSE26MetricSeries[] {
  return [
    {
      metric: 'http.server.request.duration.max',
      start: 0,
      step: 1000,
      values,
    },
  ];
}

function rawCase(serviceA: readonly number[]): FSE26RawCase {
  const flat = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  return {
    datapack: 'tiny-1',
    faultType: 'NetworkBandwidth',
    groundTruthServices: ['a'],
    injectTimeMs: 6000,
    metrics: { a: durationSeries(serviceA), b: durationSeries(flat), c: durationSeries(flat) },
    traceEdges: [
      ['b', 'a'],
      ['c', 'a'],
    ],
  };
}

describe('recordedSelfSlope', () => {
  it('sums the values of weighted selfAnomalyLog1p triples and skips absent ones', () => {
    const terms: readonly TermTriple[] = [
      ['selfAnomalyLog1p', 1, 0.25],
      ['selfAnomalyLog1p', 1, 0.5],
      ['selfAnomalyLog1p', null, null],
      ['selfAnomalyLog1p', 1, null],
      ['selfAnomalyLog1p', null, 0.5],
      ['labelPrior', 0.1, -3],
    ];
    expect(recordedSelfSlope(terms)).toBeCloseTo(0.75, 12);
    expect(recordedSelfSlope([])).toBe(0);
  });
});

describe('createFse26Pruner', () => {
  it('returns a pruner at the FSE 26 defaults', () => {
    expect(createFse26Pruner()).toBeInstanceOf(TreePruner);
  });
});

describe('selfSlopeOfResult', () => {
  it('returns the slope of the selfAnomalyLog1p term', () => {
    const result = {
      serviceId: 'a',
      terms: [
        { name: 'labelPrior', contribution: -0.3, weight: 0.1, slope: -3 },
        { name: SELF_ANOMALY_TERM, contribution: 0.5, weight: 1, slope: 0.5 },
      ] as readonly ScoreTerm[],
    };
    expect(selfSlopeOfResult(result)).toBe(0.5);
  });

  it('refuses a result whose terms are absent', () => {
    expect(() => selfSlopeOfResult({ serviceId: 'a' })).toThrow(
      /a carries no selfAnomalyLog1p slope/,
    );
  });

  it('refuses a result whose selfAnomalyLog1p term carries no slope', () => {
    const result = {
      serviceId: 'b',
      terms: [{ name: SELF_ANOMALY_TERM, contribution: 0 }] as readonly ScoreTerm[],
    };
    expect(() => selfSlopeOfResult(result)).toThrow(/b carries no selfAnomalyLog1p slope/);
  });

  it('refuses a result whose terms carry no selfAnomalyLog1p entry', () => {
    const result = {
      serviceId: 'c',
      terms: [{ name: 'labelPrior', contribution: 0 }] as readonly ScoreTerm[],
    };
    expect(() => selfSlopeOfResult(result)).toThrow(/c carries no selfAnomalyLog1p slope/);
  });
});

describe('replaySelfAnomalySlopes', () => {
  it('replays a spiking service with a positive slope and leaves flat services unscored', () => {
    const replayed = replaySelfAnomalySlopes(rawCase([1, 1, 1, 1, 1, 1, 10, 10, 10, 10, 10, 10]));
    expect([...replayed.keys()]).toEqual(['a']);
    expect(replayed.get('a')!).toBeGreaterThan(0);
    expect(replayed.has('b')).toBe(false);
  });

  it('reads the term the engine actually emitted for the replayed case', () => {
    const replayed = replaySelfAnomalySlopes(
      rawCase([1, 1, 1, 1, 1, 1, 10, 10, 10, 10, 10, 10]),
      createFse26Pruner(),
    );
    // The slope is log1p(anomaly): expm1 of the slope is the anomaly the graph scored.
    const anomaly = Math.expm1(replayed.get('a')!);
    expect(anomaly).toBeGreaterThan(0);
    expect(anomaly).toBeLessThan(10);
  });

  it('returns an empty map when no service is admitted to the pool', () => {
    expect(replaySelfAnomalySlopes(rawCase([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])).size).toBe(0);
  });
});

describe('compareSelfReplay', () => {
  it('reports every compared service and no mismatch when the maps agree', () => {
    const check = compareSelfReplay(new Map([['a', 0.5]]), new Map([['a', 0.5]]));
    expect(check).toEqual({ checked: 1, mismatches: [] });
  });

  it('accepts a difference inside the tolerance and refuses one outside it', () => {
    const inside = compareSelfReplay(new Map([['a', 0.5]]), new Map([['a', 0.5 + 5e-7]]));
    expect(inside.mismatches).toEqual([]);
    const outside = compareSelfReplay(new Map([['a', 0.5]]), new Map([['a', 0.5 + 2e-6]]));
    expect(outside.mismatches).toEqual([{ service: 'a', recorded: 0.5, replayed: 0.5 + 2e-6 }]);
  });

  it('honours an explicit tolerance', () => {
    const check = compareSelfReplay(new Map([['a', 0.5]]), new Map([['a', 0.51]]), 0.02);
    expect(check.mismatches).toEqual([]);
    const strict = compareSelfReplay(new Map([['a', 0.5]]), new Map([['a', 0.51]]), 0.001);
    expect(strict.mismatches).toHaveLength(1);
  });

  it('reports a service missing from either side with a null', () => {
    const check = compareSelfReplay(
      new Map([['only-recorded', 0.4]]),
      new Map([['only-replayed', 0.2]]),
    );
    expect(check.checked).toBe(2);
    expect(check.mismatches).toEqual([
      { service: 'only-recorded', recorded: 0.4, replayed: null },
      { service: 'only-replayed', recorded: null, replayed: 0.2 },
    ]);
  });

  it('orders the mismatch list by service id code unit', () => {
    const check = compareSelfReplay(
      new Map([
        ['b', 0],
        ['a', 0],
        ['B', 0],
      ]),
      new Map([
        ['b', 1],
        ['a', 1],
        ['B', 1],
      ]),
    );
    expect(check.mismatches.map((row) => row.service)).toEqual(['B', 'a', 'b']);
  });
});

describe('selfAnomalyOrder', () => {
  it('orders by slope descending and breaks ties by service id', () => {
    const candidates = [
      candidate('b', 0, 0.5),
      candidate('a', 0, 0.7),
      candidate('c', 0, 0.5),
      candidate('a2', 0, 0.5),
    ];
    expect(selfAnomalyOrder(candidates)).toEqual(['a', 'a2', 'b', 'c']);
  });

  it('does not mutate the input array', () => {
    const candidates = [candidate('b', 0, 0.1), candidate('a', 0, 0.2)];
    const before = [...candidates];
    selfAnomalyOrder(candidates);
    expect(candidates).toEqual(before);
  });

  it('returns an empty order for an empty candidate list', () => {
    expect(selfAnomalyOrder([])).toEqual([]);
  });
});

describe('selfAnomalyRank', () => {
  it('returns the 1-based rank in the order and 0 when absent', () => {
    const order = ['a', 'b', 'c'];
    expect(selfAnomalyRank(order, 'a')).toBe(1);
    expect(selfAnomalyRank(order, 'c')).toBe(3);
    expect(selfAnomalyRank(order, 'missing')).toBe(0);
  });
});

describe('profileSelfCarrier', () => {
  const candidates = [
    candidate('head', 0.35, 0.693),
    candidate('witness', 0.21, 0.539),
    candidate('other', 0.47, 0.662),
  ];

  it('reports the margin, the self gap and the margin left after removing it', () => {
    const profile = profileSelfCarrier({
      datapack: 'case-1',
      head: 'head',
      witness: 'witness',
      candidates,
      truthRank: 8,
    });
    expect(profile).toBeDefined();
    const row = profile!;
    expect(row.datapack).toBe('case-1');
    expect(row.head).toBe('head');
    expect(row.witness).toBe('witness');
    expect(row.headScore).toBe(0.35);
    expect(row.witnessScore).toBe(0.21);
    expect(row.margin).toBeCloseTo(0.14, 12);
    expect(row.headSelf).toBe(0.693);
    expect(row.witnessSelf).toBe(0.539);
    expect(row.selfGap).toBeCloseTo(0.154, 12);
    expect(row.marginWithoutSelf).toBeCloseTo(0.14 - 0.154, 12);
    expect(row.headAnomaly).toBeCloseTo(Math.expm1(0.693), 12);
    expect(row.witnessAnomaly).toBeCloseTo(Math.expm1(0.539), 12);
    expect(row.headSelfRank).toBe(1);
    expect(row.witnessSelfRank).toBe(3);
    expect(row.pool).toBe(3);
    expect(row.truthRank).toBe(8);
  });

  it('keeps a null truth rank when the artifact records none', () => {
    const profile = profileSelfCarrier({
      datapack: 'case-2',
      head: 'head',
      witness: 'witness',
      candidates,
      truthRank: null,
    });
    expect(profile!.truthRank).toBeNull();
  });

  it('returns undefined when the head is not among the candidates', () => {
    expect(
      profileSelfCarrier({
        datapack: 'case-3',
        head: 'absent',
        witness: 'witness',
        candidates,
        truthRank: null,
      }),
    ).toBeUndefined();
  });

  it('returns undefined when the witness is not among the candidates', () => {
    expect(
      profileSelfCarrier({
        datapack: 'case-4',
        head: 'head',
        witness: 'absent',
        candidates,
        truthRank: null,
      }),
    ).toBeUndefined();
  });

  it('handles an empty candidate list', () => {
    expect(
      profileSelfCarrier({
        datapack: 'case-5',
        head: 'head',
        witness: 'witness',
        candidates: [],
        truthRank: null,
      }),
    ).toBeUndefined();
  });

  it('breaks a self-slope tie by service id when ranking', () => {
    const tied = [candidate('b', 1, 0.5), candidate('a', 1, 0.5)];
    const profile = profileSelfCarrier({
      datapack: 'case-6',
      head: 'b',
      witness: 'a',
      candidates: tied,
      truthRank: 1,
    });
    expect(profile!.headSelfRank).toBe(2);
    expect(profile!.witnessSelfRank).toBe(1);
  });
});
