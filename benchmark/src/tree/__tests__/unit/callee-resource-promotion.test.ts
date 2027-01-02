/**
 * The callee-promotion arm end to end on a two-service fixture.
 *
 * @module __tests__/unit/callee-resource-promotion
 */

import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import { TreePruner } from '../../index.js';

const INJECT = 300_000;

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

function series(label: string, values: readonly number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, index) => index * 60_000),
    values: Float64Array.from(values),
    unit: 'count',
  };
}

function callGraph(): ServiceCallGraph {
  return {
    nodes: new Map<string, ServiceNode>([
      ['caller', node('caller')],
      ['callee', node('callee')],
    ]),
    edges: [edge('caller', 'callee')],
    systemLoad: 0.3,
  };
}

/**
 * `caller` rises loudly on a response channel and flat on every resource channel; `callee` keeps a quiet
 * response channel and carries a sharp, low-noise `mem` rise (rise 1.3, z ≈ 37).
 */
function metrics(): MetricMap {
  return new Map<string, readonly TimeSeries[]>([
    [
      'caller',
      [
        series('latency-90', [0.001, 0.001, 0.001, 0.001, 0.001, 0.05, 0.05, 0.05]),
        series('mem', [9.9, 10, 10.1, 9.9, 10, 10.1, 10, 10]),
      ],
    ],
    ['callee', [series('mem', [9.9, 10, 10.1, 9.9, 10, 13, 13, 13])]],
  ]);
}

describe('calleeResourcePromotion', () => {
  it('leaves the loud caller first at the shipped off', () => {
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(callGraph(), metrics(), { injectTimeMs: INJECT });
    expect(graph.resourceCorroboration).toBeUndefined();
    expect(pruner.analyze(graph, 2)[0]!.serviceId).toBe('caller');
  });

  it('promotes the corroborated callee ahead of the uncorroborated caller when on', () => {
    const pruner = new TreePruner({ calleeResourcePromotion: 'on' });
    const graph = pruner.buildFaultGraph(callGraph(), metrics(), { injectTimeMs: INJECT });
    expect(graph.resourceCorroboration?.has('callee')).toBe(true);
    expect(graph.resourceCorroboration?.has('caller')).toBe(false);
    const rows = pruner.analyze(graph, 2);
    expect(rows[0]!.serviceId).toBe('callee');
    expect(rows[1]!.serviceId).toBe('caller');
  });

  it('leaves a corroborated head alone when on', () => {
    const pruner = new TreePruner({ calleeResourcePromotion: 'on' });
    const doubled: MetricMap = new Map<string, readonly TimeSeries[]>([
      ['caller', [series('mem', [9.9, 10, 10.1, 9.9, 10, 20, 20, 20])]],
      ['callee', [series('mem', [9.9, 10, 10.1, 9.9, 10, 13, 13, 13])]],
    ]);
    const graph = pruner.buildFaultGraph(callGraph(), doubled, { injectTimeMs: INJECT });
    expect(graph.resourceCorroboration?.has('caller')).toBe(true);
    expect(pruner.analyze(graph, 2)[0]!.serviceId).toBe('caller');
  });
});
