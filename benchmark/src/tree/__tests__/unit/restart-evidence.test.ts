/**
 * Restart evidence — the lifecycle channel of the log stream.
 *
 * `computeRestartScores` flags a service whose restart CLOSEST to the fault-injection time is a post one: a
 * marker at or after the injection, nearer to it than the nearest marker before it (`min_post < min_pre`, the
 * pre distance unbounded when no marker precedes the injection). The tests below pin the operator's properties:
 * the signature vocabulary across the stacks the engine supports and its refusal of request-level lines; the
 * distance comparison that makes the share a CHANGE-POINT rather than a property of the service; the anchor
 * requirement; and the ranking wiring — one binary term paid at its weight, a switchable weight, and the
 * `log-evidence` pool clause.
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
  computeRestartScores,
  DEFAULT_RESTART_WEIGHT,
  isRestartMarkerMessage,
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

const INJECT = 180_000;

function marker(service: string, timestamp: number, message: string): FaultLogEntry {
  return { timestamp, service, level: 'INFO', message };
}

const GRPC_BOOT = 'Starting gRPC server on port 7000...';

describe('isRestartMarkerMessage: the startup vocabulary', () => {
  it('recognises the boot banners of every stack the engine classifies', () => {
    const positives = [
      'Starting gRPC server on port 7000...',
      'CurrencyService gRPC server started on port 7000',
      'server started',
      'Starting AdService v1.0 on host-1',
      'works.weave.socks.cart.CartApplication   : Started CartApplication in 140.399 seconds',
      'Tomcat started on port(s): 12340 (http) with context path',
      'Starting service [Tomcat]',
      'Listening at: http://0.0.0.0:8080 (1)',
      'Booting worker with pid: 7',
      'Now listening on: http://[::]:7070',
      'Application started. Press Ctrl+C to shut down.',
      'Ad Service started, listening on 9555',
      'starting the email service in dummy mode.',
    ];
    for (const message of positives) expect(isRestartMarkerMessage(message), message).toBe(true);
  });

  it('ignores an empty string and request-level lines that merely contain a plausible word', () => {
    const negatives = [
      '',
      'Started processing request in 12 ms',
      'request started',
      'Request starting HTTP/1.1',
      'Started 2 requests in 1 second',
      'starting a transaction',
      'Startup probe succeeded',
      'LISTENING',
      'service configuration loaded',
      '(node:1) DeprecationWarning: use of deprecated API',
      'GET /cart HTTP/1.1 200 OK',
    ];
    for (const message of negatives) expect(isRestartMarkerMessage(message), message).toBe(false);
  });
});

describe('computeRestartScores: the change-point operator', () => {
  const nodes = new Set(['a', 'b']);

  it('scores a post-injection marker 1, and leaves every unflagged service out', () => {
    const scores = computeRestartScores(
      [marker('a', INJECT + 20_000, GRPC_BOOT), marker('b', INJECT + 1, 'ordinary info line')],
      nodes,
      INJECT,
    );
    expect(scores.get('a')).toBe(1);
    expect(scores.has('b')).toBe(false);
    expect(scores.size).toBe(1);
  });

  it('does not flag a service whose only marker is BEFORE the injection', () => {
    const scores = computeRestartScores([marker('a', INJECT - 1, GRPC_BOOT)], nodes, INJECT);
    expect(scores.size).toBe(0);
  });

  it('treats a marker exactly AT the injection instant as post-injection', () => {
    const at = computeRestartScores([marker('a', INJECT, GRPC_BOOT)], nodes, INJECT);
    expect(at.get('a')).toBe(1);
  });

  it('abstains when the pre marker is NEARER to the injection than the post marker', () => {
    const scores = computeRestartScores(
      [marker('a', INJECT - 5_000, GRPC_BOOT), marker('a', INJECT + 20_000, GRPC_BOOT)],
      nodes,
      INJECT,
    );
    expect(scores.size).toBe(0);
  });

  it('flags a service whose nearest restart is the post one even when a baseline restart exists', () => {
    // The shape the two residual RE3 cases carry: a restart at the top of the baseline window, another
    // one minute after the injection.
    const scores = computeRestartScores(
      [marker('a', INJECT - 653_000, GRPC_BOOT), marker('a', INJECT + 71_000, GRPC_BOOT)],
      nodes,
      INJECT,
    );
    expect(scores.get('a')).toBe(1);
  });

  it('compares the NEAREST marker on each side, not the first or last seen', () => {
    // The pre side's nearest marker is the later of two; a distance read off the FIRST pre marker would
    // call this a post win.
    const nearPre = computeRestartScores(
      [
        marker('a', INJECT - 90_000, GRPC_BOOT),
        marker('a', INJECT - 10_000, GRPC_BOOT),
        marker('a', INJECT + 20_000, GRPC_BOOT),
      ],
      nodes,
      INJECT,
    );
    expect(nearPre.size).toBe(0);
    // And the post side's nearest marker is the earlier of two.
    const nearPost = computeRestartScores(
      [
        marker('a', INJECT - 20_000, GRPC_BOOT),
        marker('a', INJECT + 5_000, GRPC_BOOT),
        marker('a', INJECT + 90_000, GRPC_BOOT),
      ],
      nodes,
      INJECT,
    );
    expect(nearPost.get('a')).toBe(1);
    // And a farther pre marker arriving later does not replace the nearer one already seen.
    const farLaterPre = computeRestartScores(
      [
        marker('a', INJECT - 10_000, GRPC_BOOT),
        marker('a', INJECT - 90_000, GRPC_BOOT),
        marker('a', INJECT + 20_000, GRPC_BOOT),
      ],
      nodes,
      INJECT,
    );
    expect(farLaterPre.size).toBe(0);
  });

  it('abstains on a tie: a marker exactly as far before as after is not evidence for the post side', () => {
    const scores = computeRestartScores(
      [marker('a', INJECT - 5_000, GRPC_BOOT), marker('a', INJECT + 5_000, GRPC_BOOT)],
      nodes,
      INJECT,
    );
    expect(scores.size).toBe(0);
  });

  it('ignores log rows that carry no message, no member of the graph, or no marker', () => {
    const scores = computeRestartScores(
      [
        { timestamp: INJECT + 1_000, service: 'a', level: 'INFO' },
        marker('outsider', INJECT + 1_000, GRPC_BOOT),
        { timestamp: INJECT + 2_000, service: 'a', level: 'ERROR', message: 'something failed' },
      ],
      nodes,
      INJECT,
    );
    expect(scores.size).toBe(0);
  });

  it('is empty without a corpus, without nodes, and without an anchor', () => {
    expect(computeRestartScores(undefined, nodes, INJECT).size).toBe(0);
    expect(computeRestartScores([], nodes, INJECT).size).toBe(0);
    expect(computeRestartScores([marker('a', 1, GRPC_BOOT)], new Set(), INJECT).size).toBe(0);
    expect(computeRestartScores([marker('a', 1, GRPC_BOOT)], nodes, 0).size).toBe(0);
    expect(computeRestartScores([marker('a', 1, GRPC_BOOT)], nodes, -1).size).toBe(0);
  });

  it('keeps services independent: one flag does not lift another', () => {
    const scores = computeRestartScores(
      [
        marker('a', INJECT + 20_000, GRPC_BOOT),
        marker('b', INJECT - 20_000, GRPC_BOOT),
        marker('b', INJECT + 20_000, 'ordinary info line'),
      ],
      nodes,
      INJECT,
    );
    expect([...scores.keys()]).toEqual(['a']);
  });
});

describe('the restart term in the ranking', () => {
  function starPruner(options: ConstructorParameters<typeof TreePruner>[0] = {}): TreePruner {
    return new TreePruner(options);
  }

  function build(
    pruner: TreePruner,
    logs: readonly FaultLogEntry[],
  ): ReturnType<TreePruner['buildFaultGraph']> {
    return pruner.buildFaultGraph(
      makeCallGraph(
        ['edge', 'svc-b', 'svc-c'],
        [
          ['edge', 'svc-b'],
          ['edge', 'svc-c'],
        ],
      ),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED, 'svc-c': MOVED }),
      { logs, injectTimeMs: INJECT },
    );
  }

  const RESTART_ON_EDGE = [marker('edge', INJECT + 20_000, GRPC_BOOT)];

  it('ships weight 1.0 and exposes the graph map the term is paid from', () => {
    expect(DEFAULT_RESTART_WEIGHT).toBe(1.0);
    const graph = build(starPruner(), RESTART_ON_EDGE);
    expect(graph.restartScores?.get('edge')).toBe(1);
  });

  it('is the identity without an anchor, and empty without logs', () => {
    const unanchored = new TreePruner().buildFaultGraph(
      makeCallGraph(['edge', 'svc-b'], [['edge', 'svc-b']]),
      makeMetrics({ edge: SILENT, 'svc-b': MOVED }),
      { logs: RESTART_ON_EDGE },
    );
    expect(unanchored.restartScores?.size ?? 0).toBe(0);
    const logless = build(starPruner(), []);
    expect(logless.restartScores?.size ?? 0).toBe(0);
  });

  it('pays the flagged service exactly the weight, as a named term', () => {
    const pruner = starPruner({ poolAdmission: 'log-evidence' });
    const graph = build(pruner, RESTART_ON_EDGE);
    const result = pruner.analyze(graph, 10).find((r) => r.serviceId === 'edge');
    expect(result).toBeDefined();
    const term = result!.terms!.find((t) => t.name === 'restart');
    expect(term?.contribution).toBe(DEFAULT_RESTART_WEIGHT);
    // The downstream caller (svc-c) was scored higher on its own anomaly and is not flagged.
    const caller = pruner.analyze(graph, 10).find((r) => r.serviceId === 'svc-c');
    expect(caller!.terms!.find((t) => t.name === 'restart')?.contribution ?? 0).toBe(0);
  });

  it('records the term after `log` in the breakdown', () => {
    const pruner = starPruner({ poolAdmission: 'log-evidence' });
    const names = pruner.analyze(build(pruner, RESTART_ON_EDGE), 10)[0]!.terms!.map((t) => t.name);
    expect(names.indexOf('restart')).toBe(names.indexOf('log') + 1);
  });

  it('is switchable: weight 0 zeroes the contribution but keeps the log-evidence admission', () => {
    const pruner = starPruner({ poolAdmission: 'log-evidence', restartWeight: 0 });
    const result = pruner
      .analyze(build(pruner, RESTART_ON_EDGE), 10)
      .find((r) => r.serviceId === 'edge');
    expect(result).toBeDefined();
    expect(result!.terms!.find((t) => t.name === 'restart')?.contribution).toBe(0);
  });

  it('is not paid to a service whose nearer restart precedes the injection', () => {
    const repeated = [
      marker('edge', INJECT - 1_000, GRPC_BOOT),
      marker('edge', INJECT + 20_000, GRPC_BOOT),
    ];
    const pruner = starPruner({ poolAdmission: 'log-evidence' });
    const graph = build(pruner, repeated);
    expect(graph.restartScores?.size ?? 0).toBe(0);
    expect(pruner.analyze(graph, 10).some((r) => r.serviceId === 'edge')).toBe(false);
  });

  it('is paid when the post restart is the nearer one despite a baseline restart', () => {
    const baseline = [
      marker('edge', INJECT - 653_000, GRPC_BOOT),
      marker('edge', INJECT + 71_000, GRPC_BOOT),
    ];
    const pruner = starPruner({ poolAdmission: 'log-evidence' });
    const graph = build(pruner, baseline);
    expect(graph.restartScores?.get('edge')).toBe(1);
    const result = pruner.analyze(graph, 10).find((r) => r.serviceId === 'edge');
    expect(result?.terms?.find((t) => t.name === 'restart')?.contribution).toBe(
      DEFAULT_RESTART_WEIGHT,
    );
  });
});
