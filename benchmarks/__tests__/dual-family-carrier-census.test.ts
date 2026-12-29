import { describe, expect, it } from 'vitest';

import type { ScoreTerm } from '../../src/core/index.js';
import type { FSE26MetricSeries, FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { TreePruner } from '../../src/tree/index.js';
import {
  compareDualReplay,
  DUAL_FAMILY_TERM,
  dualFamilyContributionOfResult,
  fleetMaxima,
  gateShareOf,
  membershipMismatches,
  profileDualCarrier,
  recordedDualFamilyContribution,
  replayDualFamily,
  type DualCensusCandidate,
  type DualExtremes,
} from '../src/dual-family-carrier-census.js';
import type { TermTriple } from '../src/lat-carrier-census.js';

function series(metric: string, values: readonly number[]): FSE26MetricSeries {
  return { metric, start: 0, step: 1000, values };
}

const FLAT = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const SPIKE = [1, 1, 1, 1, 1, 1, 10, 10, 10, 10, 10, 10];
const MILD = [1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2];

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

/** a: strong internal, mild external; b: strong both. At gate 0.25 only b is a member. */
function twoMemberCase(): FSE26RawCase {
  return {
    datapack: 'tiny-2',
    faultType: 'NetworkBandwidth',
    groundTruthServices: ['b'],
    injectTimeMs: 6000,
    metrics: {
      a: [series('container.cpu.usage', SPIKE), series('http.server.request.duration.max', MILD)],
      b: [series('container.cpu.usage', SPIKE), series('http.server.request.duration.max', SPIKE)],
    },
    traceEdges: [
      ['a', 'b'],
      ['b', 'a'],
    ],
  };
}

describe('recordedDualFamilyContribution', () => {
  it('sums the weighted dualFamily triples and skips absent ones', () => {
    const terms: readonly TermTriple[] = [
      [DUAL_FAMILY_TERM, 0.25, 1],
      [DUAL_FAMILY_TERM, 0.25, 0],
      [DUAL_FAMILY_TERM, null, null],
      [DUAL_FAMILY_TERM, 0.25, null],
      [DUAL_FAMILY_TERM, null, 1],
      ['selfAnomalyLog1p', 1, 0.4],
    ];
    expect(recordedDualFamilyContribution(terms)).toBeCloseTo(0.25, 12);
    expect(recordedDualFamilyContribution([])).toBe(0);
  });
});

describe('dualFamilyContributionOfResult', () => {
  it('returns the contribution of the dualFamily term', () => {
    const result = {
      serviceId: 'a',
      terms: [
        { name: 'selfAnomalyLog1p', contribution: 0.3, weight: 1, slope: 0.3 },
        { name: DUAL_FAMILY_TERM, contribution: 0.25, weight: 0.25, slope: 1 },
      ] as readonly ScoreTerm[],
    };
    expect(dualFamilyContributionOfResult(result)).toBe(0.25);
  });

  it('refuses a result whose terms are absent', () => {
    expect(() => dualFamilyContributionOfResult({ serviceId: 'a' })).toThrow(
      /a carries no dualFamily contribution/,
    );
  });

  it('refuses a result whose dualFamily term carries no numeric contribution', () => {
    const result = {
      serviceId: 'b',
      terms: [{ name: DUAL_FAMILY_TERM, cause: 'WEIGHT_ZERO' } as unknown as ScoreTerm],
    };
    expect(() => dualFamilyContributionOfResult(result)).toThrow(
      /b carries no dualFamily contribution/,
    );
  });

  it('refuses a result whose terms carry no dualFamily entry', () => {
    const result = {
      serviceId: 'c',
      terms: [{ name: 'selfAnomalyLog1p', contribution: 0.3 }] as readonly ScoreTerm[],
    };
    expect(() => dualFamilyContributionOfResult(result)).toThrow(
      /c carries no dualFamily contribution/,
    );
  });
});

describe('fleetMaxima', () => {
  it('returns the largest internal and external extremes, independently', () => {
    const extremes = new Map<string, DualExtremes>([
      ['a', { internal: 3, external: 10, internalRise: 2, hasInternal: true }],
      ['b', { internal: 9, external: 2, internalRise: 9, hasInternal: true }],
    ]);
    expect(fleetMaxima(extremes)).toEqual({ internal: 9, external: 10 });
  });

  it('returns zeros for an empty map', () => {
    expect(fleetMaxima(new Map())).toEqual({ internal: 0, external: 0 });
  });
});

describe('replayDualFamily', () => {
  it('replays the contribution, the membership and the extremes of a synthetic case', () => {
    const replay = replayDualFamily(rawCase());
    expect([...replay.contributions.keys()]).toEqual(['a', 'b']);
    expect(replay.contributions.get('a')).toBeCloseTo(0.25, 12);
    expect(replay.contributions.get('b')).toBe(0);
    expect([...replay.membership]).toEqual(['a']);
    expect([...replay.independent]).toEqual(['a']);
    expect(replay.maxInternal).toBeCloseTo(9, 6);
    expect(replay.maxExternal).toBeCloseTo(9, 6);
    expect(replay.extremes.get('a')).toMatchObject({ hasInternal: true });
    expect(replay.extremes.get('a')!.internal).toBeCloseTo(9, 6);
    expect(replay.extremes.get('a')!.external).toBeCloseTo(9, 6);
    expect(replay.extremes.get('a')!.internalRise).toBeCloseTo(9, 6);
    expect(replay.extremes.get('b')).toMatchObject({ hasInternal: false });
    expect(replay.extremes.get('b')!.external).toBeCloseTo(9, 6);
    expect(replay.extremes.get('c')).toMatchObject({ hasInternal: true });
    expect(replay.extremes.get('c')!.internal).toBe(0);
  });

  it('keeps the weaker member out at the shipped gate and reports its external extreme', () => {
    const shipped = replayDualFamily(twoMemberCase());
    expect([...shipped.membership]).toEqual(['b']);
    expect(shipped.extremes.get('a')!.external).toBeCloseTo(1, 6);
    expect(shipped.extremes.get('a')!.internal).toBeCloseTo(9, 6);
  });

  it('shows a graph gate that admits the weaker member against the independent shipped-gate reading', () => {
    const lax = replayDualFamily(twoMemberCase(), new TreePruner({ dualFamilyGate: 0.1 }));
    expect([...lax.membership].sort()).toEqual(['a', 'b']);
    expect([...lax.independent]).toEqual(['b']);
    expect(membershipMismatches(lax.membership, lax.independent)).toEqual(['a']);
  });

  it('handles a pruner without the membership set (weight zero) and keeps the independent reading', () => {
    const replay = replayDualFamily(rawCase(), new TreePruner({ dualFamilyWeight: 0 }));
    expect([...replay.membership]).toEqual([]);
    expect([...replay.independent]).toEqual(['a']);
    expect(replay.contributions.get('a')).toBe(0);
    expect(replay.contributions.get('b')).toBe(0);
  });
});

describe('compareDualReplay', () => {
  it('reports every compared service and no mismatch when the maps agree', () => {
    const check = compareDualReplay(new Map([['a', 0.25]]), new Map([['a', 0.25]]));
    expect(check).toEqual({ checked: 1, mismatches: [] });
  });

  it('accepts a difference inside the tolerance and refuses one outside it', () => {
    const inside = compareDualReplay(new Map([['a', 0.25]]), new Map([['a', 0.25 + 5e-7]]));
    expect(inside.mismatches).toEqual([]);
    const outside = compareDualReplay(new Map([['a', 0.25]]), new Map([['a', 0.25 + 2e-6]]));
    expect(outside.mismatches).toEqual([{ service: 'a', recorded: 0.25, replayed: 0.25 + 2e-6 }]);
  });

  it('honours an explicit tolerance', () => {
    const check = compareDualReplay(new Map([['a', 0.25]]), new Map([['a', 0.26]]), 0.02);
    expect(check.mismatches).toEqual([]);
    const strict = compareDualReplay(new Map([['a', 0.25]]), new Map([['a', 0.26]]), 0.001);
    expect(strict.mismatches).toHaveLength(1);
  });

  it('reports a service missing from either side with a null', () => {
    const check = compareDualReplay(
      new Map([['only-recorded', 0.25]]),
      new Map([['only-replayed', 0]]),
    );
    expect(check.checked).toBe(2);
    expect(check.mismatches).toEqual([
      { service: 'only-recorded', recorded: 0.25, replayed: null },
      { service: 'only-replayed', recorded: null, replayed: 0 },
    ]);
  });

  it('orders the mismatch list by service id code unit', () => {
    const check = compareDualReplay(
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

describe('membershipMismatches', () => {
  it('returns the sorted symmetric difference', () => {
    const left = new Set(['c', 'b']);
    const right = new Set(['a', 'c']);
    expect(membershipMismatches(left, right)).toEqual(['a', 'b']);
  });

  it('returns nothing for equal sets', () => {
    expect(membershipMismatches(new Set(['a']), new Set(['a']))).toEqual([]);
  });
});

describe('gateShareOf', () => {
  const base: DualExtremes = { internal: 6, external: 4, internalRise: 3, hasInternal: true };

  it('returns the smallest of the three shares', () => {
    expect(gateShareOf(base, 12, 8)).toBeCloseTo(0.5, 12);
  });

  it('lets the rise share be the binding one', () => {
    expect(gateShareOf({ ...base, internalRise: 1 }, 12, 8)).toBeCloseTo(1 / 6, 12);
  });

  it('clamps a negative rise share to zero', () => {
    expect(gateShareOf({ ...base, internalRise: -1 }, 12, 8)).toBe(0);
  });

  it('returns zero for absent extremes, no internal channel, or zero extremes', () => {
    expect(gateShareOf(null, 12, 8)).toBe(0);
    expect(gateShareOf(undefined, 12, 8)).toBe(0);
    expect(gateShareOf({ ...base, hasInternal: false }, 12, 8)).toBe(0);
    expect(gateShareOf({ ...base, internal: 0 }, 12, 8)).toBe(0);
    expect(gateShareOf({ ...base, external: 0 }, 12, 8)).toBe(0);
    expect(gateShareOf(base, 0, 8)).toBe(0);
    expect(gateShareOf(base, 12, 0)).toBe(0);
  });
});

describe('profileDualCarrier', () => {
  const head: DualCensusCandidate = { service: 'h', score: 1.0, dualFamily: 0.25 };
  const witness: DualCensusCandidate = { service: 'w', score: 0.75, dualFamily: 0 };
  const third: DualCensusCandidate = { service: 'x', score: 0.5, dualFamily: 0.25 };
  const extremes = new Map<string, DualExtremes>([
    ['h', { internal: 9, external: 9, internalRise: 9, hasInternal: true }],
    ['w', { internal: 3, external: 2, internalRise: 1, hasInternal: true }],
  ]);

  it('profiles a member head against a non-member witness', () => {
    const profile = profileDualCarrier({
      datapack: 'dp-1',
      head: 'h',
      witness: 'w',
      candidates: [head, witness],
      truthRank: 5,
      gate: 0.25,
      maxInternal: 9,
      maxExternal: 9,
      extremes,
    });
    expect(profile).toBeDefined();
    const p = profile!;
    expect(p.datapack).toBe('dp-1');
    expect(p.margin).toBeCloseTo(0.25, 12);
    expect(p.headDual).toBe(0.25);
    expect(p.witnessDual).toBe(0);
    expect(p.dualGap).toBeCloseTo(0.25, 12);
    expect(p.marginWithoutDual).toBeCloseTo(0, 12);
    expect(p.headMember).toBe(true);
    expect(p.witnessMember).toBe(false);
    expect(p.members).toBe(1);
    expect(p.pool).toBe(2);
    expect(p.truthRank).toBe(5);
    expect(p.gate).toBe(0.25);
    expect(p.thresholdInternal).toBeCloseTo(2.25, 12);
    expect(p.thresholdExternal).toBeCloseTo(2.25, 12);
    expect(p.headGateShare).toBeCloseTo(1, 12);
    expect(p.witnessGateShare).toBeCloseTo(2 / 9, 12);
    expect(p.witnessAdmissibleAlone).toBe(false);
    expect(p.headExtremes).toEqual(extremes.get('h'));
    expect(p.witnessExtremes).toEqual(extremes.get('w'));
  });

  it('counts every member and reports a witness that is admissible alone', () => {
    const profile = profileDualCarrier({
      datapack: 'dp-2',
      head: 'h',
      witness: 'w',
      candidates: [head, witness, third],
      truthRank: null,
      gate: 0.25,
      maxInternal: 10,
      maxExternal: 10,
      extremes: new Map<string, DualExtremes>([
        ['h', { internal: 1, external: 1, internalRise: 1, hasInternal: true }],
        ['w', { internal: 5, external: 5, internalRise: 5, hasInternal: true }],
      ]),
    })!;
    expect(profile.members).toBe(2);
    expect(profile.witnessMember).toBe(false);
    expect(profile.witnessAdmissibleAlone).toBe(true);
    expect(profile.truthRank).toBeNull();
  });

  it('reports null extremes and zero shares when the replay has none', () => {
    const profile = profileDualCarrier({
      datapack: 'dp-3',
      head: 'h',
      witness: 'w',
      candidates: [head, witness],
      truthRank: null,
      gate: 0.25,
      maxInternal: 9,
      maxExternal: 9,
      extremes: new Map(),
    })!;
    expect(profile.headExtremes).toBeNull();
    expect(profile.witnessExtremes).toBeNull();
    expect(profile.headGateShare).toBe(0);
    expect(profile.witnessGateShare).toBe(0);
    expect(profile.witnessAdmissibleAlone).toBe(false);
  });

  it('returns undefined when the head or the witness is not among the candidates', () => {
    const baseInput = {
      datapack: 'dp-4',
      witness: 'w',
      candidates: [head, witness],
      truthRank: null,
      gate: 0.25,
      maxInternal: 9,
      maxExternal: 9,
      extremes,
    };
    expect(profileDualCarrier({ ...baseInput, head: 'missing' })).toBeUndefined();
    expect(profileDualCarrier({ ...baseInput, head: 'h', witness: 'missing' })).toBeUndefined();
  });
});
