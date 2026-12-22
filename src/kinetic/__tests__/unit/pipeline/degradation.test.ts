/**
 * Degenerate-graph handling (issue #1).
 *
 * A structurally valid graph the engine cannot rank — a single node with no edges, an empty
 * node set, an empty metric map — used to throw from inside `TreePruner.buildFaultGraph`
 * (`callGraph must have at least one edge`) four modules below the caller. The one-line API
 * now returns a structured, documented degraded result instead: an empty ranking plus a
 * `degraded` reason, and a skipped stage rather than a stack trace.
 */

import { describe, expect, it } from 'vitest';
import type {
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../../core/index.js';

import { classifyDegenerateInput } from '../../../pipeline/degradation.js';
import { analyze, analyzeDetailed } from '../../../scenarios.js';

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function series(label: string, values: number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, i) => i * 1000),
    values: Float64Array.from(values),
    unit: '',
  };
}

const singleNodeGraph: ServiceCallGraph = {
  nodes: new Map([['svc-a', node('svc-a')]]),
  edges: [],
  systemLoad: 0.5,
};

const singleNodeMetrics: MetricMap = new Map([['svc-a', [series('latency', [10, 10, 10])]]]);

const analysableGraph: ServiceCallGraph = {
  nodes: new Map([
    ['gw', node('gw')],
    ['db', node('db')],
  ]),
  edges: [{ from: 'gw', to: 'db', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0.01 }],
  systemLoad: 0.5,
};

const analysableMetrics: MetricMap = new Map([
  ['db', [series('cpu', [20, 45, 65, 82, 93, 97])]],
  ['gw', [series('cpu', [20, 20, 21, 20, 20, 21])]],
]);

describe('classifyDegenerateInput', () => {
  it('returns undefined for an analysable input', () => {
    expect(classifyDegenerateInput(analysableGraph, singleNodeMetrics)).toBeUndefined();
  });

  it('classifies an empty node set', () => {
    const emptyGraph: ServiceCallGraph = { nodes: new Map(), edges: [], systemLoad: 0.5 };
    const degradation = classifyDegenerateInput(emptyGraph, singleNodeMetrics);
    expect(degradation?.code).toBe('empty-graph');
    expect(degradation?.message).toContain('no nodes');
  });

  it('classifies a graph with no edges', () => {
    const degradation = classifyDegenerateInput(singleNodeGraph, singleNodeMetrics);
    expect(degradation?.code).toBe('no-edges');
    expect(degradation?.message).toContain('no edges');
  });

  it('classifies an empty metric map', () => {
    const degradation = classifyDegenerateInput(analysableGraph, new Map());
    expect(degradation?.code).toBe('no-metrics');
    expect(degradation?.message).toContain('metrics is empty');
  });
});

describe('analyzeDetailed on a degenerate input', () => {
  it('returns a structured degraded result instead of throwing', async () => {
    const result = await analyzeDetailed(singleNodeGraph, singleNodeMetrics, {
      scenario: 'acute',
      topK: 5,
    });

    expect(result.rootCauses).toEqual([]);
    expect(result.degraded?.code).toBe('no-edges');
    expect(result.degraded?.message).toContain('no edges');
    expect(result.stages).toHaveLength(1);
    expect(result.stages[0]?.stage).toBe('Collision Tree RCA');
    expect(result.stages[0]?.skipped).toBe(true);
    expect(result.stages[0]?.success).toBe(true);
  });

  it('leaves the short API returning an empty ranking rather than throwing', async () => {
    await expect(analyze(singleNodeGraph, singleNodeMetrics)).resolves.toEqual([]);
  });

  it('leaves an analysable input un-degraded', async () => {
    const result = await analyzeDetailed(analysableGraph, analysableMetrics, {
      scenario: 'acute',
      topK: 5,
    });

    expect(result.degraded).toBeUndefined();
    expect(result.rootCauses.length).toBeGreaterThan(0);
  });
});
