/**
 * Engine-level tests for the τ propagation-support scoring term in `TreePruner`.
 *
 * These pin the two contractual properties the route requires before any weight is shipped:
 *
 * 1. At the default `tauWeight = 0` the term is present in every breakdown as a zero-weight row
 *    and the ranking is bit-identical to a pruner that never mentions τ — the shipped path does not
 *    move by construction.
 * 2. At a non-zero weight the term is computed from the graph the engine actually ranks and its
 *    contribution is included in `finalScore` exactly once (terms sum to the score), with a smaller
 *    τ attenuating a fixed latency more strongly than a larger one.
 *
 * Plus the constructor guard: an unusable τ is refused rather than turning decay into NaN.
 */

import { describe, expect, it } from 'vitest';

import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import { sumScoreTerms, TreePruner } from '../../index.js';

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function edge(from: string, to: string, p99Latency = 50): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency, errorRate: 0.01 };
}

function series(label: string, values: number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, index) => index * 60_000),
    values: new Float64Array(values),
    unit: 'count',
  };
}

function graph(): ServiceCallGraph {
  return {
    nodes: new Map([
      ['a', node('a')],
      ['b', node('b')],
    ]),
    edges: [edge('a', 'b', 100)],
    systemLoad: 0.3,
  };
}

function metrics(): MetricMap {
  const cpu = [10, 10, 10, 80, 90, 95];
  return new Map([
    ['a', [series('cpu', cpu)]],
    ['b', [series('cpu', cpu)]],
  ]);
}

describe('τ propagation-support term in TreePruner', () => {
  it('keeps the shipped ranking bit-identical at tauWeight 0 and reports the row as WEIGHT_ZERO', () => {
    const withoutOption = new TreePruner({ logWeight: 0, failedEdgeWeight: 0, latWeight: 0 });
    const withTauZero = new TreePruner({
      logWeight: 0,
      failedEdgeWeight: 0,
      latWeight: 0,
      tauWeight: 0,
    });
    const base = withoutOption.analyze(withoutOption.buildFaultGraph(graph(), metrics()), 2);
    const zero = withTauZero.analyze(withTauZero.buildFaultGraph(graph(), metrics()), 2);
    expect(zero.map((result) => [result.serviceId, result.finalScore])).toEqual(
      base.map((result) => [result.serviceId, result.finalScore]),
    );
    for (const result of zero) {
      const tau = result.terms?.find((term) => term.name === 'tau');
      expect(tau).toBeDefined();
      expect(tau?.contribution).toBe(0);
      expect(tau?.cause).toBe('WEIGHT_ZERO');
      expect(result.finalScore).toBe(sumScoreTerms(result.terms ?? []));
    }
  });

  it('omits the tau map from the graph at weight 0 and builds it when the weight is non-zero', () => {
    const off = new TreePruner({ tauWeight: 0 });
    const on = new TreePruner({ tauWeight: 1 });
    expect(off.buildFaultGraph(graph(), metrics()).tauScores).toBeUndefined();
    const built = on.buildFaultGraph(graph(), metrics()).tauScores;
    expect(built).toBeDefined();
    expect(built?.get('b')).toBeCloseTo(1, 12);
    expect(built?.get('a')).toBe(0);
  });

  it('adds the τ support exactly once to finalScore and preserves the terms identity', () => {
    const pruner = new TreePruner({
      logWeight: 0,
      failedEdgeWeight: 0,
      latWeight: 0,
      tauWeight: 1,
    });
    const graphWithTau = pruner.buildFaultGraph(graph(), metrics());
    const results = pruner.analyze(graphWithTau, 2);
    for (const result of results) {
      expect(result.finalScore).toBe(sumScoreTerms(result.terms ?? []));
    }
    const callee = results.find((result) => result.serviceId === 'b');
    expect(callee).toBeDefined();
    const tauTerm = callee?.terms?.find((term) => term.name === 'tau');
    expect(tauTerm?.contribution).toBeGreaterThan(0);
    expect(tauTerm?.weight).toBe(1);
    expect(tauTerm?.slope).toBeCloseTo(1, 12);
  });

  it('attenuates the same edge more strongly at a smaller τ', () => {
    const build = (tauMs: number) => {
      const pruner = new TreePruner({
        logWeight: 0,
        failedEdgeWeight: 0,
        latWeight: 0,
        tauWeight: 1,
        tauMs,
      });
      // Two callees: `c` sits behind a zero-latency edge and normalises the case maximum, so `b`'s
      // score is the pure exp(-100/τ) ratio and is comparable across τ values.
      const nodes = new Map([
        ['a', node('a')],
        ['b', node('b')],
        ['c', node('c')],
      ]);
      const cpu = [10, 10, 10, 80, 90, 95];
      const twoWayMetrics: MetricMap = new Map([
        ['a', [series('cpu', cpu)]],
        ['b', [series('cpu', cpu)]],
        ['c', [series('cpu', cpu)]],
      ]);
      const twoWayGraph: ServiceCallGraph = {
        nodes,
        edges: [edge('a', 'b', 100), edge('a', 'c', 0)],
        systemLoad: 0.3,
      };
      const results = pruner.analyze(pruner.buildFaultGraph(twoWayGraph, twoWayMetrics), 3);
      const callee = results.find((result) => result.serviceId === 'b');
      return callee?.terms?.find((term) => term.name === 'tau')?.contribution ?? 0;
    };
    const small = build(10);
    const large = build(100_000);
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(0);
    expect(small).toBeLessThan(large);
  });

  it('validates tauMs at construction', () => {
    for (const tauMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new TreePruner({ tauMs })).toThrow('tauMs must be a positive finite number');
    }
    expect(() => new TreePruner({ tauMs: 1000 })).not.toThrow();
  });
});
