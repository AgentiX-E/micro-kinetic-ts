/**
 * Scenario API — the one-line path a new user is promised by the README.
 *
 * The contract under test is twofold: the short path must return the same ranking as the
 * dependency-injected path on the same input (otherwise the shortcut is a second, divergent
 * implementation), and it must be honest about how many alerts the denoising stage used.
 */

import type { AlertRecord, MetricMap, ServiceCallGraph } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';

import { createDefaultContainer } from '../../src/di/container.js';
import { RCAPipeline } from '../../src/pipeline/rca-pipeline.js';
import { analyze, analyzeDetailed, createKinetic, denoise } from '../../src/scenarios.js';

/** The README's four-service topology. */
function readmeGraph(): ServiceCallGraph {
  const node = (id: string, name: string) => ({ id, name, namespace: 'prod', labels: {} });
  return {
    nodes: new Map([
      ['gw', node('gw', 'api-gateway')],
      ['svc-a', node('svc-a', 'orders')],
      ['svc-b', node('svc-b', 'payments')],
      ['db', node('db', 'postgres')],
    ]),
    edges: [
      { from: 'gw', to: 'svc-a', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0 },
      { from: 'gw', to: 'svc-b', type: 'REST', callRate: 80, p99Latency: 15, errorRate: 0 },
      { from: 'svc-a', to: 'db', type: 'gRPC', callRate: 200, p99Latency: 5, errorRate: 0.01 },
      { from: 'svc-b', to: 'db', type: 'gRPC', callRate: 150, p99Latency: 3, errorRate: 0.02 },
    ],
    systemLoad: 0.6,
  };
}

/** The README's metric fixture: db CPU rising 20 → 97. */
function readmeMetrics(): MetricMap {
  return new Map([
    [
      'db',
      [
        {
          label: 'cpu',
          timestamps: [0, 60_000, 120_000, 180_000, 240_000, 300_000],
          values: Float64Array.from([20, 45, 65, 82, 93, 97]),
          unit: '%',
        },
      ],
    ],
  ]);
}

const ALERTS: readonly AlertRecord[] = [
  {
    id: 'a1',
    serviceId: 'svc-a',
    severity: 'warning',
    timestamp: 60_000,
    metric: 'latency',
    value: 900,
    threshold: 500,
    message: 'latency high',
  },
  {
    id: 'a2',
    serviceId: 'svc-b',
    severity: 'critical',
    timestamp: 61_000,
    metric: 'cpu',
    value: 99,
    threshold: 90,
    message: 'cpu saturated',
  },
];

describe('analyze', () => {
  it('ranks the database first on the documented fixture', async () => {
    const rootCauses = await analyze(readmeGraph(), readmeMetrics(), 3);

    // The engine reports the candidates it can justify; the width is an upper bound, not a quota.
    expect(rootCauses.length).toBeGreaterThan(0);
    expect(rootCauses.length).toBeLessThanOrEqual(3);
    expect(rootCauses[0]?.serviceId).toBe('db');
  });

  it('treats a numeric third argument as the ranking width', async () => {
    expect(await analyze(readmeGraph(), readmeMetrics(), 1)).toHaveLength(1);
  });

  it('defaults to five root causes when no option is given', async () => {
    const rootCauses = await analyze(readmeGraph(), readmeMetrics());

    expect(rootCauses.length).toBeGreaterThan(0);
    expect(rootCauses.length).toBeLessThanOrEqual(5);
  });

  it('returns exactly what the container-assembled pipeline returns', async () => {
    const viaScenario = await analyze(readmeGraph(), readmeMetrics(), 3);

    const container = createDefaultContainer();
    const pipeline = new RCAPipeline(container, { topK: 3, enableWave: false });
    const viaContainer = await pipeline.execute(readmeGraph(), readmeMetrics());

    expect(viaScenario.map((cause) => cause.serviceId)).toEqual(
      viaContainer.rootCauses.map((cause) => cause.serviceId),
    );
  });

  it('honours the acute scenario, which runs the tree stage alone', async () => {
    const result = await analyzeDetailed(readmeGraph(), readmeMetrics(), {
      scenario: 'acute',
      topK: 2,
    });

    const stageNames = result.stages.map((stage) => stage.stage);
    expect(stageNames).toEqual(['Collision Tree RCA']);
  });

  it('passes observed alerts through to the denoising stage', async () => {
    const result = await analyzeDetailed(readmeGraph(), readmeMetrics(), {
      scenario: 'full',
      alerts: ALERTS,
    });

    expect(result.denoiseInputAlerts).toEqual(ALERTS);
    expect(result.denoiseResult).toBeDefined();
  });
});

describe('createKinetic', () => {
  it('resolves the three engines and the container they came from', () => {
    const kinetic = createKinetic();

    expect(typeof kinetic.rcaEngine.buildFaultGraph).toBe('function');
    expect(typeof kinetic.rcaEngine.analyze).toBe('function');
    expect(typeof kinetic.cuttingEngine.segment).toBe('function');
    expect(typeof kinetic.denoiseEngine.denoise).toBe('function');
    // The container comes back live, so a caller can resolve anything these three did not cover.
    expect(typeof kinetic.container.resolve).toBe('function');
  });
});

describe('denoise', () => {
  it('denoises a real alert set', () => {
    const result = denoise(ALERTS);

    expect(result.sparsityScore).toBeGreaterThanOrEqual(0);
    expect(result.sparsityScore).toBeLessThanOrEqual(1);
  });

  it('refuses an empty alert set, which has no coupling to compute', () => {
    expect(() => denoise([])).toThrow(/at least one alert/);
  });
});

describe('analyze refuses an input it cannot read, and says which field', () => {
  /**
   * The one-line API is the first thing a new user calls, and until this test it answered a wrong shape with
   * an error from four modules away: `TypeError: Cannot read properties of undefined (reading 'size')` raised
   * inside `TreePruner.buildFaultGraph`. The call site is the only place that knows what the caller *meant*,
   * so it is the only place that can name the defect — `buildCallGraph` (the documented JSON shape) exists
   * precisely because the engine's own `nodes` is a `ReadonlyMap`, which is not what a JSON document holds.
   */
  const graph = readmeGraph();
  const metrics = readmeMetrics();

  it('names `graph.nodes` when a plain object is passed where a Map is required', async () => {
    const document = { nodes: { gw: { id: 'gw' } }, edges: [], systemLoad: 0.5 };

    await expect(analyze(document as never, metrics)).rejects.toThrow(
      /graph\.nodes must be a Map of service id → node/,
    );
  });

  it('refuses a graph that is not an object at all, naming what arrived', async () => {
    await expect(analyze(null as never, metrics)).rejects.toThrow(
      /graph must be a ServiceCallGraph, received null/,
    );
    await expect(analyze([] as never, metrics)).rejects.toThrow(
      /graph must be a ServiceCallGraph, received an array/,
    );
    await expect(analyze('graph' as never, metrics)).rejects.toThrow(/received a string/);
  });

  it('names `graph.edges` when it is not an array', async () => {
    const broken = {
      nodes: graph.nodes,
      edges: 'gw->db',
      systemLoad: 0.5,
    } as unknown as ServiceCallGraph;

    await expect(analyze(broken, metrics)).rejects.toThrow(
      /graph\.edges must be an array of call edges/,
    );
  });

  it('names `metrics` when it is not a Map', async () => {
    await expect(analyze(graph, { db: [] } as never)).rejects.toThrow(/metrics must be a Map/);
  });

  it('names an edge that is not an edge, by index', async () => {
    const broken = { ...graph, edges: ['gw->db'] } as unknown as ServiceCallGraph;

    await expect(analyze(broken, metrics)).rejects.toThrow(
      /graph\.edges\[0\] must be an object with/,
    );
  });

  it('names an edge whose endpoint is not in the node set', async () => {
    // A dangling edge is the one shape the engines cannot absorb: the pruner walks it to a node that is not
    // there. Refusing it here names the service; letting it through names a stack frame.
    const broken = {
      ...graph,
      edges: [
        { from: 'gw', to: 'replica-db', type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 },
      ],
    } as unknown as ServiceCallGraph;

    await expect(analyze(broken, metrics)).rejects.toThrow(
      /graph\.edges\[0\]\.to names 'replica-db'/,
    );
  });

  it('names `systemLoad` when it is missing rather than reading it as zero', async () => {
    const { systemLoad: _omitted, ...rest } = graph;

    await expect(analyze(rest as never, metrics)).rejects.toThrow(
      /graph\.systemLoad must be a finite number/,
    );
  });

  it('accepts the documented input, unchanged', async () => {
    const causes = await analyze(graph, metrics, 1);

    expect(causes.length).toBe(1);
    expect(causes[0]!.serviceId).toBe('db');
  });
});
