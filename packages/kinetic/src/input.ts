/**
 * CLI input adaptation: JSON documents → the runtime shapes the engines index.
 *
 * `JSON.parse` can only produce plain objects, arrays, numbers and strings, while the
 * analysis path indexes a `ServiceCallGraph` through `ReadonlyMap` (`.size`, `.get`) and
 * reads time-series values as `Float64Array` (bit-packed, `.subarray`-able). A cast alone
 * therefore does not adapt a document: `nodes.size` is `undefined` and `values[i]` is a
 * boxed `number`. This module performs the adaptation explicitly and refuses documents it
 * cannot adapt, so a malformed file names its own defect instead of failing several stages
 * later inside the tree builder.
 *
 * The accepted shapes are the ones the README documents — that document is the contract:
 *
 * ```json
 * { "nodes": { "id": { "id", "name", "namespace", "labels" } }, "edges": [...], "systemLoad": 0.6 }
 * { "serviceId": [ { "label", "timestamps": [...], "values": [...], "unit" } ] }
 * ```
 *
 * Every default below is a decision that is stated rather than implied:
 *
 * - `systemLoad` defaults to `0.5`, the value all five dataset loaders in this repository
 *   use when a dataset does not carry a load figure, so the CLI and the benchmarks agree.
 * - `name` defaults to the node id and `namespace` to `"default"`, because both are display
 *   fields that no ranking reads.
 * - A missing edge `type` defaults to `REST` (the documented quick-start edge shape).
 * - A missing `callRate`/`p99Latency`/`errorRate` defaults to `0`.
 * - An out-of-order series is sorted by timestamp with its values re-ordered alongside,
 *   matching what the RCAEval loader does with its own telemetry.
 *
 * Deliberately NOT defaulted: a node set, a service's series list, a series' length, and any
 * value that enters a ranking (a fabricated sample would be indistinguishable from measured
 * data). Those are rejected.
 *
 * @module input
 */

import type {
  AlertRecord,
  CallEdge,
  EdgeType,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '@agentix-e/micro-kinetic-core';

/** Raised when a CLI input document cannot be adapted into an engine input. */
export class KineticInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KineticInputError';
  }
}

/** The five transports a call edge may declare. */
const EDGE_TYPES: readonly EdgeType[] = ['REST', 'gRPC', 'MQ', 'CALLBACK', 'ASYNC'];

/** Default load used when a graph document omits `systemLoad`; matches every dataset loader. */
const DEFAULT_SYSTEM_LOAD = 0.5;

/** Whether a value is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read a required non-empty string field. */
function requireNonEmptyString(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new KineticInputError(`${where} must be a non-empty string`);
  }
  return value;
}

/** Read an optional finite number, falling back to `fallback` when the field is absent. */
function optionalNumber(value: unknown, where: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new KineticInputError(`${where} must be a finite number`);
  }
  return value;
}

/** Read an optional finite, non-negative number. */
function optionalNonNegative(value: unknown, where: string, fallback: number): number {
  const parsed = optionalNumber(value, where, fallback);
  if (parsed < 0) {
    throw new KineticInputError(`${where} must not be negative, received ${parsed}`);
  }
  return parsed;
}

/** Read an optional string-keyed label map. */
function optionalLabels(value: unknown, where: string): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new KineticInputError(`${where}.labels must be an object of string values`);
  }
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new KineticInputError(`${where}.labels.${key} must be a string`);
    }
    labels[key] = entry;
  }
  return labels;
}

/** Adapt one node entry (object-map value or array element) into a `ServiceNode`. */
function adaptNode(raw: unknown, fallbackId: string | undefined, where: string): ServiceNode {
  if (!isRecord(raw)) {
    throw new KineticInputError(`${where} must be an object`);
  }
  const id = requireNonEmptyString(raw['id'] ?? fallbackId, `${where}.id`);
  const name = raw['name'] === undefined ? id : requireNonEmptyString(raw['name'], `${where}.name`);
  const namespace =
    raw['namespace'] === undefined
      ? 'default'
      : requireNonEmptyString(raw['namespace'], `${where}.namespace`);

  return { id, name, namespace, labels: optionalLabels(raw['labels'], where) };
}

/** Collect node entries from either the object-map form or the array form. */
function collectNodes(raw: unknown): ServiceNode[] {
  if (isRecord(raw)) {
    const entries = Object.entries(raw);
    if (entries.length === 0) {
      throw new KineticInputError('graph.nodes must declare at least one service');
    }
    return entries.map(([id, node]) => adaptNode(node, id, `graph.nodes.${id}`));
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      throw new KineticInputError('graph.nodes must declare at least one service');
    }
    return raw.map((node, index) => adaptNode(node, undefined, `graph.nodes[${index}]`));
  }
  throw new KineticInputError('graph.nodes must be an object map or an array of nodes');
}

/** Adapt one edge, validating that both endpoints are declared services. */
function adaptEdge(raw: unknown, index: number, nodes: ReadonlyMap<string, ServiceNode>): CallEdge {
  const where = `graph.edges[${index}]`;
  if (!isRecord(raw)) {
    throw new KineticInputError(`${where} must be an object`);
  }
  const from = requireNonEmptyString(raw['from'], `${where}.from`);
  const to = requireNonEmptyString(raw['to'], `${where}.to`);
  for (const endpoint of [from, to]) {
    if (!nodes.has(endpoint)) {
      throw new KineticInputError(
        `${where} references service "${endpoint}", which graph.nodes does not declare`,
      );
    }
  }

  const rawType = raw['type'] ?? 'REST';
  const type = EDGE_TYPES.find((candidate) => candidate === rawType);
  if (type === undefined) {
    throw new KineticInputError(
      `${where}.type must be one of ${EDGE_TYPES.join(', ')}, received ${JSON.stringify(rawType)}`,
    );
  }

  return {
    from,
    to,
    type,
    callRate: optionalNonNegative(raw['callRate'], `${where}.callRate`, 0),
    p99Latency: optionalNonNegative(raw['p99Latency'], `${where}.p99Latency`, 0),
    errorRate: optionalNonNegative(raw['errorRate'], `${where}.errorRate`, 0),
  };
}

/**
 * Adapt a parsed JSON document into a {@link ServiceCallGraph}.
 *
 * @param raw - Value returned by `JSON.parse`.
 * @returns A graph whose `nodes` is a `Map` keyed by service id.
 * @throws {KineticInputError} When the document is not an adaptable graph.
 */
export function buildCallGraph(raw: unknown): ServiceCallGraph {
  if (!isRecord(raw)) {
    throw new KineticInputError('graph document must be a JSON object');
  }
  if (raw['nodes'] === undefined) {
    throw new KineticInputError('graph document must declare "nodes"');
  }

  const nodeList = collectNodes(raw['nodes']);
  const nodes = new Map<string, ServiceNode>();
  for (const node of nodeList) {
    if (nodes.has(node.id)) {
      throw new KineticInputError(`graph.nodes declares service "${node.id}" more than once`);
    }
    nodes.set(node.id, node);
  }

  const rawEdges = raw['edges'] ?? [];
  if (!Array.isArray(rawEdges)) {
    throw new KineticInputError('graph.edges must be an array');
  }
  const edges = rawEdges.map((edge, index) => adaptEdge(edge, index, nodes));

  const systemLoad = optionalNumber(raw['systemLoad'], 'graph.systemLoad', DEFAULT_SYSTEM_LOAD);
  if (systemLoad < 0 || systemLoad > 1) {
    throw new KineticInputError(`graph.systemLoad must be within [0, 1], received ${systemLoad}`);
  }

  return { nodes, edges, systemLoad };
}

/** Read a JSON number array (or a typed array, for programmatic callers) as finite numbers. */
function readNumericArray(value: unknown, where: string): readonly number[] {
  const isTyped = value instanceof Float64Array;
  if (!Array.isArray(value) && !isTyped) {
    throw new KineticInputError(`${where} must be an array of numbers`);
  }
  const numbers = [...(value as readonly unknown[])];
  for (let index = 0; index < numbers.length; index++) {
    const entry = numbers[index];
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw new KineticInputError(`${where}[${index}] must be a finite number`);
    }
  }
  return numbers as readonly number[];
}

/** Adapt one series, sorting by timestamp and re-ordering values alongside. */
function adaptSeries(raw: unknown, where: string): TimeSeries {
  if (!isRecord(raw)) {
    throw new KineticInputError(`${where} must be an object`);
  }
  const label = requireNonEmptyString(raw['label'], `${where}.label`);
  if (raw['timestamps'] === undefined || raw['values'] === undefined) {
    throw new KineticInputError(`${where} must declare "timestamps" and "values"`);
  }
  const timestamps = readNumericArray(raw['timestamps'], `${where}.timestamps`);
  const values = readNumericArray(raw['values'], `${where}.values`);

  if (timestamps.length === 0) {
    throw new KineticInputError(`${where} must carry at least one sample`);
  }
  if (timestamps.length !== values.length) {
    throw new KineticInputError(
      `${where} has ${timestamps.length} timestamps but ${values.length} values; length must match`,
    );
  }

  const order = timestamps
    .map((timestamp, index) => ({ timestamp, value: values[index]!, index }))
    .sort((a, b) => a.timestamp - b.timestamp || a.index - b.index);

  return {
    label,
    timestamps: order.map((entry) => entry.timestamp),
    values: Float64Array.from(order.map((entry) => entry.value)),
    unit: raw['unit'] === undefined ? '' : requireNonEmptyString(raw['unit'], `${where}.unit`),
  };
}

/**
 * Adapt a parsed JSON document into a {@link MetricMap}.
 *
 * @param raw - Value returned by `JSON.parse`.
 * @returns A map from service id to its time series, values as `Float64Array`.
 * @throws {KineticInputError} When the document is not an adaptable metric map.
 */
export function buildMetricMap(raw: unknown): MetricMap {
  if (!isRecord(raw)) {
    throw new KineticInputError('metrics document must be a JSON object keyed by service id');
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    throw new KineticInputError('metrics document must declare at least one service');
  }

  const metrics = new Map<string, readonly TimeSeries[]>();
  for (const [serviceId, series] of entries) {
    requireNonEmptyString(serviceId, 'metrics service id');
    if (!Array.isArray(series)) {
      throw new KineticInputError(`metrics.${serviceId} must be an array of series`);
    }
    if (series.length === 0) {
      throw new KineticInputError(`metrics.${serviceId} declares no series`);
    }
    metrics.set(
      serviceId,
      series.map((entry, index) => adaptSeries(entry, `metrics.${serviceId}[${index}]`)),
    );
  }
  return metrics;
}

/**
 * Build a service graph from an alert set, for the `denoise` command.
 *
 * Denoising needs the topology that couples alerting services. An alert file carries the
 * services (each alert names one) but never the edges, so the graph built here has nodes
 * and no edges — which is the honest input: coupling is then computed from alert timing
 * alone instead of from invented topology. `systemLoad` is `0` because an alert set says
 * nothing about load.
 *
 * @param alerts - Alerts read from the command's input document.
 * @returns A graph whose nodes are the distinct alerting services.
 */
export function graphFromAlerts(alerts: readonly AlertRecord[]): ServiceCallGraph {
  const nodes = new Map<string, ServiceNode>();
  for (const alert of alerts) {
    if (nodes.has(alert.serviceId)) continue;
    nodes.set(alert.serviceId, {
      id: alert.serviceId,
      name: alert.serviceId,
      namespace: 'default',
      labels: {},
    });
  }
  return { nodes, edges: [], systemLoad: 0 };
}

/** The three severity levels an alert may declare. */
const ALERT_SEVERITIES: readonly AlertRecord['severity'][] = ['critical', 'warning', 'info'];

/**
 * Adapt a parsed JSON document into an alert list.
 *
 * The list must not be empty: the denoiser's own contract is `alertHistory must not be
 * empty`, so an empty document is reported here as an input defect rather than surfacing
 * from the coupling analyser as if the engine had failed.
 *
 * @param raw - Value returned by `JSON.parse`.
 * @returns The validated alerts, in document order.
 * @throws {KineticInputError} When the document is not an adaptable alert list.
 */
export function buildAlerts(raw: unknown): AlertRecord[] {
  if (!Array.isArray(raw)) {
    throw new KineticInputError('alerts document must be a JSON array of alert records');
  }
  if (raw.length === 0) {
    throw new KineticInputError(
      'alerts document contains no alerts; denoising requires at least one alert record',
    );
  }

  return raw.map((entry, index) => {
    const where = `alerts[${index}]`;
    if (!isRecord(entry)) {
      throw new KineticInputError(`${where} must be an object`);
    }
    const severity = ALERT_SEVERITIES.find((candidate) => candidate === entry['severity']);
    if (severity === undefined) {
      throw new KineticInputError(
        `${where}.severity must be one of ${ALERT_SEVERITIES.join(', ')}, received ${JSON.stringify(entry['severity'])}`,
      );
    }
    return {
      id: requireNonEmptyString(entry['id'], `${where}.id`),
      serviceId: requireNonEmptyString(entry['serviceId'], `${where}.serviceId`),
      severity,
      timestamp: optionalNumber(entry['timestamp'], `${where}.timestamp`, 0),
      metric: requireNonEmptyString(entry['metric'], `${where}.metric`),
      value: optionalNumber(entry['value'], `${where}.value`, 0),
      threshold: optionalNumber(entry['threshold'], `${where}.threshold`, 0),
      message:
        entry['message'] === undefined
          ? ''
          : requireNonEmptyString(entry['message'], `${where}.message`),
    };
  });
}
