/**
 * CLI input adaptation — RED tests first.
 *
 * `loadJsonFile<T>` used to return the parsed JSON with a TypeScript cast, so a
 * `ServiceCallGraph` read from disk was a plain object whose `nodes` was an object
 * literal while every consumer calls `.size` / `.get()` on it, and whose metric
 * `values` was a `number[]` while every consumer expects `Float64Array`. The README
 * documents this JSON shape and tells the user to run `analyze graph.json metrics.json`,
 * so the shape is a contract, not an accident: these tests pin the contract.
 *
 * No mocks: every input below is a real JSON document parsed by `JSON.parse`, which is
 * exactly what the CLI does with a file on disk.
 */

import { describe, expect, it } from 'vitest';

import {
  KineticInputError,
  buildAlerts,
  buildCallGraph,
  buildMetricMap,
  graphFromAlerts,
} from '../../src/input.js';

/** Parse a JSON literal the way the CLI does, so the tests cannot rely on live JS values. */
function fromJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

const README_GRAPH = `{
  "nodes": {
    "gw":    { "id": "gw",    "name": "api-gateway", "namespace": "prod" },
    "svc-a": { "id": "svc-a", "name": "orders",      "namespace": "prod" },
    "svc-b": { "id": "svc-b", "name": "payments",    "namespace": "prod" },
    "db":    { "id": "db",    "name": "postgres",    "namespace": "prod" }
  },
  "edges": [
    { "from": "gw",    "to": "svc-a", "type": "REST", "callRate": 100, "p99Latency": 10, "errorRate": 0 },
    { "from": "gw",    "to": "svc-b", "type": "REST", "callRate": 80,  "p99Latency": 15, "errorRate": 0 },
    { "from": "svc-a", "to": "db",    "type": "gRPC", "callRate": 200, "p99Latency": 5,  "errorRate": 0.01 },
    { "from": "svc-b", "to": "db",    "type": "gRPC", "callRate": 150, "p99Latency": 3,  "errorRate": 0.02 }
  ],
  "systemLoad": 0.6
}`;

const README_METRICS = `{
  "db": [
    { "label": "cpu", "timestamps": [0, 60000, 120000, 180000, 240000, 300000],
      "values": [20, 45, 65, 82, 93, 97], "unit": "%" }
  ]
}`;

describe('buildCallGraph', () => {
  it('turns the documented JSON object map into a Map keyed by service id', () => {
    const graph = buildCallGraph(fromJson(README_GRAPH));

    expect(graph.nodes).toBeInstanceOf(Map);
    expect(graph.nodes.size).toBe(4);
    expect(graph.nodes.get('db')?.name).toBe('postgres');
    expect(graph.edges).toHaveLength(4);
    expect(graph.systemLoad).toBe(0.6);
  });

  it('accepts a node array and keys it by each node id', () => {
    const graph = buildCallGraph(
      fromJson(`{ "nodes": [{ "id": "a", "name": "alpha" }, { "id": "b" }], "edges": [] }`),
    );

    expect([...graph.nodes.keys()]).toEqual(['a', 'b']);
    expect(graph.nodes.get('a')?.namespace).toBe('default');
    expect(graph.nodes.get('b')?.labels).toEqual({});
  });

  it('defaults systemLoad to 0.5, the value every dataset loader uses', () => {
    const graph = buildCallGraph(fromJson(`{ "nodes": { "a": {} }, "edges": [] }`));

    expect(graph.systemLoad).toBe(0.5);
    expect(graph.nodes.get('a')).toEqual({ id: 'a', name: 'a', namespace: 'default', labels: {} });
  });

  it('rejects an edge whose endpoint is not a declared node, naming the offender', () => {
    expect(() =>
      buildCallGraph(
        fromJson(`{ "nodes": { "a": {} }, "edges": [{ "from": "a", "to": "ghost" }] }`),
      ),
    ).toThrow(/ghost/);
  });

  it('rejects an unknown edge type rather than silently defaulting it', () => {
    expect(() =>
      buildCallGraph(
        fromJson(
          `{ "nodes": { "a": {}, "b": {} }, "edges": [{ "from": "a", "to": "b", "type": "SMOKE" }] }`,
        ),
      ),
    ).toThrow(KineticInputError);
  });

  it('rejects a negative or non-finite edge measurement', () => {
    expect(() =>
      buildCallGraph(
        fromJson(
          `{ "nodes": { "a": {}, "b": {} }, "edges": [{ "from": "a", "to": "b", "callRate": -1 }] }`,
        ),
      ),
    ).toThrow(/callRate/);
  });

  it('rejects an empty node set, because an empty graph cannot localise a fault', () => {
    expect(() => buildCallGraph(fromJson(`{ "nodes": {}, "edges": [] }`))).toThrow(
      KineticInputError,
    );
  });

  it('rejects a document that is not a graph at all, rather than reading undefined fields', () => {
    expect(() => buildCallGraph(fromJson(`[]`))).toThrow(KineticInputError);
    expect(() => buildCallGraph(fromJson(`null`))).toThrow(KineticInputError);
    expect(() => buildCallGraph(fromJson(`{ "edges": [] }`))).toThrow(KineticInputError);
  });

  it('rejects a repeated node id in array form, which would silently drop one node', () => {
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": [{ "id": "a" }, { "id": "a" }], "edges": [] }`)),
    ).toThrow(/more than once/);
  });

  it('rejects node entries whose labels are not a string map', () => {
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": { "a": { "labels": { "tier": 1 } } }, "edges": [] }`)),
    ).toThrow(/labels\.tier must be a string/);
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": { "a": { "labels": [] } }, "edges": [] }`)),
    ).toThrow(/labels must be an object/);
  });

  it('rejects a node that is not an object, and an empty node array', () => {
    expect(() => buildCallGraph(fromJson(`{ "nodes": { "a": 1 }, "edges": [] }`))).toThrow(
      /must be an object/,
    );
    expect(() => buildCallGraph(fromJson(`{ "nodes": [], "edges": [] }`))).toThrow(
      /at least one service/,
    );
  });

  it('rejects a node with a blank name, and edges that are not an array', () => {
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": { "a": { "name": "" } }, "edges": [] }`)),
    ).toThrow(/name must be a non-empty string/);
    expect(() => buildCallGraph(fromJson(`{ "nodes": { "a": {} }, "edges": {} }`))).toThrow(
      /edges must be an array/,
    );
  });

  it('treats a document with no edges key as a graph with no edges', () => {
    // `edges` is optional in the documented shape: a single-service incident is a legitimate graph, and the
    // adapter says so rather than rejecting a document that simply omits the key.
    const graph = buildCallGraph(fromJson(`{ "nodes": { "a": {} } }`));

    expect(graph.edges).toEqual([]);
    expect(graph.nodes.size).toBe(1);
  });

  it('rejects a systemLoad outside [0, 1] and a systemLoad that is not a number', () => {
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": { "a": {} }, "edges": [], "systemLoad": 2 }`)),
    ).toThrow(/within \[0, 1\]/);
    expect(() =>
      buildCallGraph(fromJson(`{ "nodes": { "a": {} }, "edges": [], "systemLoad": "high" }`)),
    ).toThrow(/finite number/);
  });

  it('keeps a well-formed label map, since routing and ownership live there', () => {
    const graph = buildCallGraph(
      fromJson(
        `{ "nodes": { "a": { "labels": { "tier": "edge", "team": "sre" } } }, "edges": [] }`,
      ),
    );

    expect(graph.nodes.get('a')?.labels).toEqual({ tier: 'edge', team: 'sre' });
  });

  it('rejects nodes declared as something other than a map or an array', () => {
    expect(() => buildCallGraph(fromJson(`{ "nodes": "a", "edges": [] }`))).toThrow(
      /object map or an array of nodes/,
    );
  });

  it('rejects an edge entry that is not an object', () => {
    expect(() => buildCallGraph(fromJson(`{ "nodes": { "a": {} }, "edges": ["a->a"] }`))).toThrow(
      /must be an object/,
    );
  });
});

describe('buildMetricMap', () => {
  it('turns JSON number arrays into Float64Arrays keyed by service id', () => {
    const metrics = buildMetricMap(fromJson(README_METRICS));

    expect(metrics).toBeInstanceOf(Map);
    const series = metrics.get('db')?.[0];
    expect(series?.label).toBe('cpu');
    expect(series?.values).toBeInstanceOf(Float64Array);
    expect([...(series?.values ?? [])]).toEqual([20, 45, 65, 82, 93, 97]);
    expect(series?.timestamps).toEqual([0, 60000, 120000, 180000, 240000, 300000]);
    expect(series?.unit).toBe('%');
  });

  it('sorts an out-of-order series and keeps each timestamp with its own value', () => {
    const metrics = buildMetricMap(
      fromJson(`{ "a": [{ "label": "cpu", "timestamps": [2000, 0, 1000], "values": [3, 1, 2] }] }`),
    );

    const series = metrics.get('a')?.[0];
    expect(series?.timestamps).toEqual([0, 1000, 2000]);
    expect([...(series?.values ?? [])]).toEqual([1, 2, 3]);
  });

  it('breaks a timestamp tie by position, so a repeated instant keeps its own value', () => {
    // Two samples can share an instant (a scrape that ran twice inside one interval). A comparator that fell
    // through on equality would leave their order to the engine's sort stability; the index tiebreak makes it
    // the document's order, which is the only order the file states.
    const metrics = buildMetricMap(
      fromJson(`{ "a": [{ "label": "cpu", "timestamps": [1000, 1000, 0], "values": [7, 9, 1] }] }`),
    );

    expect([...(metrics.get('a')?.[0]?.values ?? [])]).toEqual([1, 7, 9]);
  });

  it('rejects a series whose timestamps and values disagree in length', () => {
    expect(() =>
      buildMetricMap(
        fromJson(`{ "a": [{ "label": "cpu", "timestamps": [0, 1], "values": [1] }] }`),
      ),
    ).toThrow(/length/i);
  });

  it('rejects an empty series and an empty service map', () => {
    expect(() => buildMetricMap(fromJson(`{ "a": [] }`))).toThrow(KineticInputError);
    expect(() => buildMetricMap(fromJson(`{}`))).toThrow(KineticInputError);
  });

  it('rejects a non-numeric value instead of writing NaN into the analysis', () => {
    expect(() =>
      buildMetricMap(fromJson(`{ "a": [{ "label": "cpu", "timestamps": [0], "values": ["1"] }] }`)),
    ).toThrow(/values/);
  });

  it('rejects a series that is not an object, and one with no samples', () => {
    expect(() => buildMetricMap(fromJson(`{ "a": [1] }`))).toThrow(/must be an object/);
    expect(() =>
      buildMetricMap(fromJson(`{ "a": [{ "label": "cpu", "timestamps": [], "values": [] }] }`)),
    ).toThrow(/at least one sample/);
  });

  it('rejects a series missing its label or its two required arrays', () => {
    expect(() =>
      buildMetricMap(fromJson(`{ "a": [{ "timestamps": [0], "values": [1] }] }`)),
    ).toThrow(/label/);
    expect(() => buildMetricMap(fromJson(`{ "a": [{ "label": "cpu", "values": [1] }] }`))).toThrow(
      /timestamps/,
    );
  });

  it('rejects a values field that is neither an array nor a Float64Array', () => {
    expect(() =>
      buildMetricMap(fromJson(`{ "a": [{ "label": "cpu", "timestamps": [0], "values": "1" }] }`)),
    ).toThrow(/must be an array of numbers/);
  });

  it('rejects a metrics document that is an array, which carries no service keys', () => {
    expect(() => buildMetricMap(fromJson(`[]`))).toThrow(/must be a JSON object/);
  });

  it('rejects a service entry that is not an array of series', () => {
    expect(() => buildMetricMap(fromJson(`{ "a": { "label": "cpu" } }`))).toThrow(
      /must be an array of series/,
    );
  });

  it('rejects a timestamp that is not a finite number', () => {
    expect(() =>
      buildMetricMap(fromJson(`{ "a": [{ "label": "cpu", "timestamps": ["0"], "values": [1] }] }`)),
    ).toThrow(/timestamps\[0\]/);
  });
});

describe('graphFromAlerts', () => {
  const alert = (id: string, serviceId: string) => ({
    id,
    serviceId,
    severity: 'warning' as const,
    timestamp: 1000,
    metric: 'cpu',
    value: 95,
    threshold: 90,
    message: 'cpu high',
  });

  it('builds one node per distinct alerting service and no edges', () => {
    const graph = graphFromAlerts([
      alert('a1', 'svc-a'),
      alert('a2', 'svc-b'),
      alert('a3', 'svc-a'),
    ]);

    expect([...graph.nodes.keys()]).toEqual(['svc-a', 'svc-b']);
    expect(graph.edges).toEqual([]);
    expect(graph.nodes.get('svc-a')?.name).toBe('svc-a');
  });

  it('carries no load, because an alert set says nothing about system load', () => {
    expect(graphFromAlerts([alert('a1', 'svc-a')]).systemLoad).toBe(0);
  });
});

describe('buildAlerts', () => {
  const ONE_ALERT = `[{ "id": "a1", "serviceId": "svc-a", "severity": "warning",
    "timestamp": 1000, "metric": "cpu", "value": 95, "threshold": 90, "message": "cpu high" }]`;

  it('adapts alert records in document order', () => {
    const alerts = buildAlerts(fromJson(ONE_ALERT));

    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      id: 'a1',
      serviceId: 'svc-a',
      severity: 'warning',
      value: 95,
    });
  });

  it('rejects an empty alert list, which the denoiser cannot accept', () => {
    expect(() => buildAlerts(fromJson(`[]`))).toThrow(/contains no alerts/);
  });

  it('rejects an unknown severity instead of coercing it', () => {
    expect(() =>
      buildAlerts(
        fromJson(`[{ "id": "a1", "serviceId": "s", "severity": "fatal", "metric": "cpu" }]`),
      ),
    ).toThrow(/severity must be one of/);
  });

  it('rejects an entry that is not an object, and a document that is not a list', () => {
    expect(() => buildAlerts(fromJson(`["a1"]`))).toThrow(KineticInputError);
    expect(() => buildAlerts(fromJson(`{ "id": "a1" }`))).toThrow(KineticInputError);
  });

  it('defaults the optional numeric fields to zero rather than to NaN', () => {
    const [alert] = buildAlerts(
      fromJson(`[{ "id": "a1", "serviceId": "s", "severity": "info", "metric": "cpu" }]`),
    );

    expect(alert).toMatchObject({ timestamp: 0, value: 0, threshold: 0, message: '' });
  });
});
