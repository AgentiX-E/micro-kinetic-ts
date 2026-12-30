/**
 * The base anomaly SHAPE's own contract: the vocabulary, the relaxed-rank formula's analytic properties, the
 * recorded-value form and the pruner's option wiring.
 *
 * @module __tests__/unit/base-anomaly-shape
 */

import { describe, expect, it } from 'vitest';

import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import {
  DEFAULT_SELF_ANOMALY_SHAPE,
  DEFAULT_TREE_PRUNER_OPTIONS,
  RELAXED_RANK_ONSET,
  RELAXED_RANK_SLOPE,
  SELF_ANOMALY_SHAPES,
  TreePruner,
  isSelfAnomalyShape,
  relaxedBaseAnomaly,
  selfAnomalyTermValue,
} from '../../index.js';

const PEAK_SHARE = (Math.sqrt(17) - 1) / 4;

describe('the self-anomaly shape vocabulary', () => {
  it('names both shapes and ships the published one', () => {
    expect(SELF_ANOMALY_SHAPES).toEqual({ log1p: true, 'relaxed-rank': true });
    expect(DEFAULT_SELF_ANOMALY_SHAPE).toBe('log1p');
    expect(DEFAULT_TREE_PRUNER_OPTIONS.selfAnomalyShape).toBe(DEFAULT_SELF_ANOMALY_SHAPE);
    expect(RELAXED_RANK_ONSET).toBe(0.5);
    expect(RELAXED_RANK_SLOPE).toBe(1);
  });

  it('accepts only the declared words', () => {
    expect(isSelfAnomalyShape('log1p')).toBe(true);
    expect(isSelfAnomalyShape('relaxed-rank')).toBe(true);
    expect(isSelfAnomalyShape('relaxed')).toBe(false);
    expect(isSelfAnomalyShape('')).toBe(false);
    expect(isSelfAnomalyShape('toString')).toBe(false);
  });
});

describe('relaxedBaseAnomaly', () => {
  it('is log1p at and below the seam', () => {
    for (const share of [0, 0.1, 0.25, 0.4, 0.5]) {
      expect(relaxedBaseAnomaly(share)).toBe(Math.log1p(share));
    }
    expect(relaxedBaseAnomaly(0)).toBe(0);
    expect(relaxedBaseAnomaly(0.5)).toBeCloseTo(Math.log(1.5), 15);
  });

  it('subtracts the squared excess above the seam', () => {
    for (const share of [0.55, 0.7, PEAK_SHARE, 0.9, 1]) {
      const expected = Math.log1p(share) - (share - 0.5) ** 2;
      expect(relaxedBaseAnomaly(share)).toBeCloseTo(expected, 15);
    }
    expect(relaxedBaseAnomaly(1)).toBeCloseTo(Math.LN2 - 0.25, 15);
  });

  it('is continuous with a matching one-sided slope at the seam', () => {
    const h = 1e-7;
    const left = (relaxedBaseAnomaly(0.5) - relaxedBaseAnomaly(0.5 - h)) / h;
    const right = (relaxedBaseAnomaly(0.5 + h) - relaxedBaseAnomaly(0.5)) / h;
    expect(left).toBeCloseTo(2 / 3, 6);
    expect(right).toBeCloseTo(2 / 3, 6);
    expect(Math.abs(left - right)).toBeLessThan(1e-6);
  });

  it('peaks at the analytic stationary share and returns toward the seam value at one', () => {
    const peak = relaxedBaseAnomaly(PEAK_SHARE);
    expect(peak).toBeCloseTo(0.498214062183569, 12);
    expect(relaxedBaseAnomaly(PEAK_SHARE - 1e-5)).toBeLessThan(peak);
    expect(relaxedBaseAnomaly(PEAK_SHARE + 1e-5)).toBeLessThan(peak);
    // Non-monotone: the top share is worth LESS than the interior peak and less than a share just under it.
    expect(relaxedBaseAnomaly(1)).toBeLessThan(peak);
    expect(relaxedBaseAnomaly(1)).toBeLessThan(relaxedBaseAnomaly(0.75));
    expect(peak).toBeGreaterThan(relaxedBaseAnomaly(0.5));
  });

  it('clamps a share outside the rank domain instead of leaving the domain', () => {
    expect(relaxedBaseAnomaly(-0.5)).toBe(0);
    expect(relaxedBaseAnomaly(2)).toBe(relaxedBaseAnomaly(1));
  });

  it('agrees with the recorded-value form g(expm1(v)) over the recorded range', () => {
    for (const value of [0, Math.log1p(0.25), Math.log1p(0.5), Math.log1p(0.75), Math.LN2]) {
      const share = Math.min(1, Math.expm1(value));
      const recorded = value - Math.max(0, Math.expm1(value) - 0.5) ** 2;
      expect(relaxedBaseAnomaly(share)).toBeCloseTo(recorded, 14);
    }
    // The recorded top value log 2 clamps to one: expm1(log 2) can land one ulp above one.
    expect(relaxedBaseAnomaly(Math.min(1, Math.expm1(Math.LN2)))).toBeCloseTo(Math.LN2 - 0.25, 15);
  });
});

describe('selfAnomalyTermValue', () => {
  it('returns log1p for the shipped shape and the relaxed formula for the proposal', () => {
    for (const share of [0, 0.3, 0.5, 0.8, 1]) {
      expect(selfAnomalyTermValue('log1p', share)).toBe(Math.log1p(share));
      expect(selfAnomalyTermValue('relaxed-rank', share)).toBe(relaxedBaseAnomaly(share));
    }
  });
});

describe('the pruner option wiring', () => {
  const ids = ['A', 'B', 'C', 'D', 'E'];
  const makeNode = (id: string): ServiceNode => ({
    id,
    name: id,
    namespace: 'default',
    labels: {},
  });
  const makeEdge = (from: string, to: string): CallEdge => ({
    from,
    to,
    type: 'REST',
    callRate: 100,
    p99Latency: 50,
    errorRate: 0.01,
  });
  const makeSeries = (label: string, values: number[]): TimeSeries => ({
    label,
    timestamps: values.map((_, index) => index * 60_000),
    values: new Float64Array(values),
    unit: 'count',
  });
  const callGraph: ServiceCallGraph = {
    nodes: new Map(ids.map((id) => [id, makeNode(id)])),
    edges: ids.slice(0, -1).map((id, index) => makeEdge(id, ids[index + 1]!)),
    systemLoad: 0.3,
  };
  const post: Readonly<Record<string, number>> = { A: 10, B: 20, C: 30, D: 40, E: 50 };
  const metrics: MetricMap = new Map(
    ids.map((id) => [id, [makeSeries('cpu_usage', [10, 10, 10, post[id]!, post[id]!, post[id]!])]]),
  );
  // Only the base term prices the ranking: every prior and both relational passes are off, so the order is a
  // pure function of the base anomaly shape.
  const ISOLATED = {
    selfAnomalyWeight: 1,
    sourceWeight: 0,
    temporalWeight: 0,
    collisionWeight: 0,
    topoWeight: 0,
    topoDiscount: 0,
    logWeight: 0,
    restartWeight: 0,
    riseWeight: 0,
    traceWeight: 0,
    prismWeight: 0,
    failedEdgeWeight: 0,
    latWeight: 0,
    stabilityWeight: 0,
    poolMetricPenaltyWeight: 0,
    dualFamilyWeight: 0,
    podStateWeight: 0,
    logTransferWeight: 0,
    filesystemRiseWeight: 0,
    fanoutLatencyWeight: 0,
    ingressAbortWeight: 0,
    latencyMagnitudeWeight: 0,
    victimWeight: 0,
    emissionWeight: 0,
    tauWeight: 0,
    labelPriorWeight: 0,
    faultFreeWeight: 0,
    containmentOrder: false,
    errorContainment: false,
    failureContainment: false,
  } as const;

  const order = (shape?: 'log1p' | 'relaxed-rank'): string[] => {
    const pruner = new TreePruner(
      shape === undefined ? ISOLATED : { ...ISOLATED, selfAnomalyShape: shape },
      { rankNormalization: true, anomalyNormalizeNodeThreshold: 1 },
    );
    const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: 180_000 });
    return pruner.analyze(graph, 5).map((result) => result.serviceId);
  };

  it('rejects a shape outside the vocabulary at construction', () => {
    expect(() => new TreePruner({ selfAnomalyShape: 'bogus' as unknown as 'log1p' })).toThrow(
      /selfAnomalyShape must be one of log1p, relaxed-rank/,
    );
  });

  it('leaves the omitted field and the shipped word bit-identical', () => {
    expect(order()).toEqual(order('log1p'));
    expect(order()).toEqual(['E', 'D', 'C', 'B']);
  });

  it('relaxes the top share so the 0.75 share outranks 1.0 under the proposal', () => {
    expect(order('relaxed-rank')).toEqual(['D', 'E', 'C', 'B']);
  });

  it('prices the base term at the relaxed value without touching the weight', () => {
    const pruner = new TreePruner(
      { ...ISOLATED, selfAnomalyShape: 'relaxed-rank' },
      { rankNormalization: true, anomalyNormalizeNodeThreshold: 1 },
    );
    const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: 180_000 });
    const results = pruner.analyze(graph, 5);
    expect(results[0]!.serviceId).toBe('D');
    const term = results[0]!.terms?.find((entry) => entry.name === 'selfAnomalyLog1p');
    expect(term?.weight).toBe(1);
    expect(term?.contribution).toBeCloseTo(relaxedBaseAnomaly(0.75), 15);
  });
});
