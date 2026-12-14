/**
 * Convert one converted OpenRCA case into the engine's unified benchmark shape.
 *
 * The converter emits plain JSON per query; the engine consumes {@link BenchmarkCase}. This
 * module is the only place that translation happens, so a change to the graph/metric/log
 * mapping reaches every runner and test at once.
 *
 * @module benchmarks/openrca-case
 */

import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  TimeSeries,
} from '@agentix-e/micro-kinetic-core';

import type {
  BenchmarkCase,
  BenchmarkLogEntry,
} from '../../packages/kinetic/src/benchmarks/index.js';

import type { OpenRcaCase, OpenRcaLogEntry } from './openrca-model.js';

function toLogLevel(level: string): BenchmarkLogEntry['level'] {
  if (level === 'ERROR' || level === 'FATAL') return level;
  if (level === 'WARN') return 'WARN';
  if (level === 'DEBUG') return 'DEBUG';
  return 'INFO';
}

function toLogEntry(entry: OpenRcaLogEntry): BenchmarkLogEntry {
  return {
    timestamp: entry.timestamp,
    service: entry.service,
    level: toLogLevel(entry.level),
    message: entry.message,
  };
}

/**
 * Build the service call graph from the entities that carry metric series.
 *
 * Trace-only endpoints are dropped from the edge list: the engine ranks candidates by their
 * metric anomaly, so a node with no metric series cannot be ranked and an edge to it would
 * only add a zero-signal neighbour. This is the same both-endpoints filter the FSE'26 loader
 * applies to its trace edges.
 */
export function buildOpenRcaCallGraph(
  entities: OpenRcaCase['entities'],
  traceEdges: OpenRcaCase['traceEdges'],
): ServiceCallGraph {
  const names = Object.keys(entities).filter((name) => entities[name]!.length > 0);
  const present = new Set(names);
  const nodes = new Map(
    names.map((name) => [name, { id: name, name, namespace: 'default', labels: {} }] as const),
  );
  const edges: CallEdge[] = [];
  const seen = new Set<string>();
  for (const [from, to] of traceEdges) {
    if (!present.has(from) || !present.has(to) || from === to) continue;
    const key = `${from}\u0000${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      from,
      to,
      type: 'REST',
      callRate: 1,
      p99Latency: 0,
      errorRate: 0,
    });
  }
  return { nodes, edges, systemLoad: 0.5 };
}

/** Convert the entity metric map into the engine's {@link MetricMap}. */
export function buildOpenRcaMetrics(entities: OpenRcaCase['entities']): MetricMap {
  const map = new Map<string, readonly TimeSeries[]>();
  for (const [entity, seriesList] of Object.entries(entities)) {
    const series: TimeSeries[] = seriesList.map((entry) => ({
      label: entry.label,
      timestamps: entry.timestamps,
      values: new Float64Array(entry.values),
      unit: 'count',
    }));
    if (series.length > 0) map.set(entity, series);
  }
  return map;
}

/** Convert one converted OpenRCA case into the engine's unified benchmark case. */
export function toOpenRcaBenchCase(data: OpenRcaCase): BenchmarkCase {
  const logs = data.logs.map(toLogEntry);
  return {
    id: `openrca_${data.rowId}`,
    datasetName: 'openrca',
    callGraph: buildOpenRcaCallGraph(data.entities, data.traceEdges),
    metrics: buildOpenRcaMetrics(data.entities),
    injectTime: data.injectTimeMs,
    groundTruth: { serviceId: '', faultType: 'unknown' },
    logs: logs.length > 0 ? logs : undefined,
  };
}
