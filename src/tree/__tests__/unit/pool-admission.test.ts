/**
 * The candidate pool is a DECISION, and this is where it is measured as one.
 *
 * `performTreeRCA` has always admitted a node to the ranking only when its post-deduction self-anomaly is
 * positive, which makes "the pool" `{v : selfScore(v) > 0}` rather than the graph's node set. The two sets
 * coincide on almost every case, and they differ exactly where the topological deduction ran: a node whose
 * anomaly a callee accounts for in full reads 0 and is therefore **absent**, not last (see
 * `micro-kinetic-ts-docs/topo-discount-scope.md` §7.4). Twelve of the 94 misses in the published arm are a truth of that shape —
 * `truthInGraph: true`, `truthRank: null` — so the set the ranking covers is a live axis and not a detail.
 *
 * `poolAdmission` names it as one: `positive` is the shipped behaviour and every published number was measured
 * under it, `graph` admits every node the engine was handed. The tests below pin three properties that make the
 * arm readable when it is dispatched: the shipped value is bit-identical (nothing moves unless it is asked to),
 * the admitted node really appears, and it appears with a score of its own rather than at the top.
 */

import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  FaultLogEntry,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import {
  DEFAULT_POOL_ADMISSION,
  isPoolAdmission,
  POOL_ADMISSIONS,
  TreePruner,
} from '../../index.js';

function makeNode(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function makeEdge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

function makeCallGraph(nodeIds: string[], edgePairs: Array<[string, string]>): ServiceCallGraph {
  const nodes = new Map<string, ServiceNode>();
  for (const id of nodeIds) nodes.set(id, makeNode(id));
  return { nodes, edges: edgePairs.map(([f, t]) => makeEdge(f, t)), systemLoad: 0.3 };
}

function makeTimeSeries(label: string, values: number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, i) => i * 60000),
    values: new Float64Array(values),
    unit: 'count',
  };
}

function makeMetrics(nodeData: Record<string, number[]>): MetricMap {
  const map = new Map<string, readonly TimeSeries[]>();
  for (const [nodeId, vals] of Object.entries(nodeData))
    map.set(nodeId, [makeTimeSeries('cpu_usage', vals)]);
  return map;
}

/** Flat at 10 — the shape whose deviation is zero, i.e. the node the shipped pool drops. */
const SILENT = [10, 10, 10, 10, 10];

/** Flat, then a step at the injection: the shape every ranking is about. */
const MOVED = [10, 10, 10, 10, 90];

describe('pool admission: the set the ranking covers is a named decision', () => {
  it('ships `log-evidence`, so a bare engine runs the admission the nine cells were measured under', () => {
    expect(DEFAULT_POOL_ADMISSION).toBe('log-evidence');
    expect(POOL_ADMISSIONS[DEFAULT_POOL_ADMISSION]).toBe(true);
  });

  it('recognises exactly the reachable admissions', () => {
    expect(isPoolAdmission('positive')).toBe(true);
    expect(isPoolAdmission('graph')).toBe(true);
    expect(isPoolAdmission('log-evidence')).toBe(true);
    expect(isPoolAdmission('all')).toBe(false);
    expect(isPoolAdmission('')).toBe(false);
  });

  it('drops the silent node under the shipped admission', async () => {
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
    );
    const results = await pruner.analyze(graph, 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((r) => r.serviceId === 'edge')).toBe(false);
  });

  it('admits the same node when the pool is the graph, and ranks it by its own score', async () => {
    const pruner = new TreePruner({ poolAdmission: 'graph' });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
    );
    const results = await pruner.analyze(graph, 10);
    const admitted = results.find((r) => r.serviceId === 'edge');
    expect(admitted).toBeDefined();
    // Last rather than first: admission is not a promotion, and a node with no deviation of its own cannot
    // outrank one with a step in it unless a prior carries it — which is the question the arm exists to ask,
    // not a property of admission itself.
    expect(results.indexOf(admitted!)).toBe(results.length - 1);
    expect(admitted!.finalScore).toBe(0);
  });

  it('changes nothing on a case whose every node deviated', async () => {
    const metrics = makeMetrics({ 'svc-a': MOVED, 'svc-b': MOVED });
    const callGraph = makeCallGraph(['svc-a', 'svc-b'], [['svc-a', 'svc-b']]);
    const shipped = await new TreePruner().analyze(
      new TreePruner().buildFaultGraph(callGraph, metrics),
      10,
    );
    const wide = await new TreePruner({ poolAdmission: 'graph' }).analyze(
      new TreePruner({ poolAdmission: 'graph' }).buildFaultGraph(callGraph, metrics),
      10,
    );
    expect(wide.map((r) => r.serviceId)).toEqual(shipped.map((r) => r.serviceId));
    expect(wide.map((r) => r.finalScore)).toEqual(shipped.map((r) => r.finalScore));
  });

  // ── log-evidence: the shipped filter plus any node that carries POSITIVE LOG EVIDENCE ────────────────
  // The pool test reads only the metric self-anomaly, so a node whose anomaly a callee explains in full
  // reads 0 and is dropped even when the log channel — the highest-weighted prior — names it. The arm
  // admits that node and leaves every other admission test as shipped.

  const LOG_ON_EDGE = [{ timestamp: 0, service: 'edge', level: 'ERROR', isLogicException: true }];

  function starGraph(): ReturnType<TreePruner['buildFaultGraph']> {
    return new TreePruner().buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
    );
  }

  it('admits a zero-self-score node that carries positive log evidence', () => {
    const pruner = new TreePruner({ poolAdmission: 'log-evidence' });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
      { logs: LOG_ON_EDGE },
    );
    const results = pruner.analyze(graph, 10);
    const admitted = results.find((r) => r.serviceId === 'edge');
    expect(admitted).toBeDefined();
    // The admission is not itself a promotion: the node enters on the evidence the shipped pool threw
    // away, and its score is the log term's own (weight 1.0, the one-line maximum) — not a bonus.
    expect(admitted!.finalScore).toBeGreaterThan(0);
  });

  it('leaves the `positive` arm exactly as it was when the logs name the dropped node', () => {
    const pruner = new TreePruner({ poolAdmission: 'positive' });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
      { logs: LOG_ON_EDGE },
    );
    const results = pruner.analyze(graph, 10);
    expect(results.some((r) => r.serviceId === 'edge')).toBe(false);
  });

  it('is the identity on a case with no logs (logScores absent)', async () => {
    const callGraph = makeCallGraph(['edge', 'svc-b'], [['edge', 'svc-b']]);
    const metrics = makeMetrics({ edge: MOVED, 'svc-b': MOVED });
    const shipped = new TreePruner().analyze(
      new TreePruner().buildFaultGraph(callGraph, metrics),
      10,
    );
    const arm = new TreePruner({ poolAdmission: 'log-evidence' });
    const widened = arm.analyze(arm.buildFaultGraph(callGraph, metrics), 10);
    expect(widened.map((r) => r.serviceId)).toEqual(shipped.map((r) => r.serviceId));
    expect(widened.map((r) => r.finalScore)).toEqual(shipped.map((r) => r.finalScore));
  });

  it('is the identity when the log map is present but carries no positive evidence for any node', async () => {
    const callGraph = makeCallGraph(['edge', 'svc-b'], [['edge', 'svc-b']]);
    const metrics = makeMetrics({ edge: MOVED, 'svc-b': MOVED });
    const shipped = new TreePruner().analyze(
      new TreePruner().buildFaultGraph(callGraph, metrics, { logs: [] }),
      10,
    );
    const arm = new TreePruner({ poolAdmission: 'log-evidence' });
    const widened = arm.analyze(arm.buildFaultGraph(callGraph, metrics, { logs: [] }), 10);
    expect(widened.map((r) => r.serviceId)).toEqual(shipped.map((r) => r.serviceId));
  });

  it('never admits more than `graph` and never fewer than `positive`', () => {
    const callGraph = makeCallGraph(
      ['edge', 'svc-b', 'svc-c', 'quiet'],
      [
        ['edge', 'svc-b'],
        ['edge', 'svc-c'],
      ],
    );
    const metrics = makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED, quiet: SILENT });
    const ids = (admission: 'positive' | 'graph' | 'log-evidence'): string[] => {
      const p = new TreePruner({ poolAdmission: admission });
      return p
        .analyze(p.buildFaultGraph(callGraph, metrics, { logs: LOG_ON_EDGE }), 10)
        .map((r) => r.serviceId);
    };
    const shipped = new Set(ids('positive'));
    const arm = new Set(ids('log-evidence'));
    const graph = new Set(ids('graph'));
    for (const id of shipped) expect(arm.has(id)).toBe(true);
    for (const id of arm) expect(graph.has(id)).toBe(true);
    expect(arm.size).toBeGreaterThan(shipped.size);
    expect(arm.size).toBeLessThan(graph.size);
  });

  it('keeps the deduction’s deletions out of the ranking it was already out of', async () => {
    // The deduction charges a caller its callee's explanation; at `rho = 1`, `gate = 1` a fully explained node
    // reads 0 and the shipped pool drops it. Under `graph` it is admitted — with score 0 — which is the whole
    // difference between "deleted" and "ranked last", stated in the engine's own arithmetic.
    const pruner = new TreePruner({ poolAdmission: 'graph', topoDiscount: 1, topoDiscountGate: 1 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['caller', 'callee'], [['caller', 'callee']]),
      makeMetrics({ caller: SILENT, callee: MOVED }),
    );
    const results = await pruner.analyze(graph, 10);
    expect(results.some((r) => r.serviceId === 'caller')).toBe(true);
  });
});

describe('pool admission: the restart clause of `log-evidence`', () => {
  // The same clause over the log stream's lifecycle evidence: a service that logged a startup / restart
  // signature after the injection and none before it is admitted even when the metric channel assigns it a
  // zero self-anomaly, and neither `positive` nor a log-less case is moved.
  const INJECT = 180_000;
  const BOOT: readonly FaultLogEntry[] = [
    {
      timestamp: INJECT + 20_000,
      service: 'edge',
      level: 'INFO',
      message: 'Starting gRPC server on port 7000...',
    },
  ];

  function starWithLogs(
    admission: 'positive' | 'log-evidence',
    logs: readonly FaultLogEntry[],
    injectTimeMs: number,
  ): string[] {
    const pruner = new TreePruner({ poolAdmission: admission });
    const callGraph = makeCallGraph(
      ['edge', 'svc-b', 'svc-c'],
      [
        ['edge', 'svc-b'],
        ['edge', 'svc-c'],
      ],
    );
    const metrics = makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED });
    return pruner
      .analyze(pruner.buildFaultGraph(callGraph, metrics, { logs, injectTimeMs }), 10)
      .map((r) => r.serviceId);
  }

  it('admits a zero-self-score node that carries restart evidence, and `positive` leaves it out', () => {
    expect(starWithLogs('positive', BOOT, INJECT)).not.toContain('edge');
    expect(starWithLogs('log-evidence', BOOT, INJECT)).toContain('edge');
  });

  it('is the identity when the case carries no anchor to place the marker against', () => {
    expect(starWithLogs('log-evidence', BOOT, 0)).toEqual(starWithLogs('positive', BOOT, 0));
  });
});
