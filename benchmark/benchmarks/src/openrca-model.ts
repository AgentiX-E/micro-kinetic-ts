/**
 * OpenRCA ICLR'25 prediction model: case schema, task fields, reason mapping and JSON shaping.
 *
 * OpenRCA ICLR'25 scores `(occurrence datetime, component, reason)` tuples across seven task
 * types. A prediction object must carry exactly the fields its task asks for, and the number
 * of objects must equal the corpus's criteria count; the scorer extracts each field with a
 * fixed regex and compares a permutation. This module owns every format rule that decides
 * whether a produced prediction can be parsed at all — one owner, shared by the runner and
 * its tests.
 *
 * @module benchmarks/openrca-model
 */

/** The four systems named by the OpenRCA ICLR'25 query files. */
export type OpenRcaSystem = 'Bank' | 'Market' | 'Telecom';

/** The systems accepted by the converter and runner. */
export const OPENRCA_SYSTEMS: readonly OpenRcaSystem[] = ['Bank', 'Market', 'Telecom'];

/** One normalised time series in a converted OpenRCA case. */
export interface OpenRcaSeries {
  readonly label: string;
  readonly timestamps: readonly number[];
  readonly values: readonly number[];
}

/** One retained log entry in a converted OpenRCA case. */
export interface OpenRcaLogEntry {
  readonly timestamp: number;
  readonly service: string;
  readonly level: string;
  readonly message: string;
}

/** One query's normalised telemetry case, as emitted by `scripts/openrca_convert.py`. */
export interface OpenRcaCase {
  readonly rowId: number;
  readonly taskIndex: number;
  readonly failureCount: number;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly queryStartMs: number;
  readonly queryEndMs: number;
  readonly injectTimeMs: number;
  readonly traceEdges: readonly (readonly [string, string])[];
  readonly logs: readonly OpenRcaLogEntry[];
  readonly entities: Readonly<Record<string, readonly OpenRcaSeries[]>>;
}

/** One predicted failure tuple, before task-specific projection. */
export interface OpenRcaFailure {
  readonly timeMs: number;
  readonly component: string;
  readonly reason: string;
}

/** Which of the three tuple fields a task requires. */
export interface OpenRcaTaskFields {
  readonly time: boolean;
  readonly component: boolean;
  readonly reason: boolean;
}

/** Field requirements by task index, from OpenRCA's task_specification.json. */
export const OPENRCA_TASK_FIELDS: Readonly<Record<number, OpenRcaTaskFields>> = {
  1: { time: true, component: false, reason: false },
  2: { time: false, component: false, reason: true },
  3: { time: false, component: true, reason: false },
  4: { time: true, component: false, reason: true },
  5: { time: true, component: true, reason: false },
  6: { time: false, component: true, reason: true },
  7: { time: true, component: true, reason: true },
};

/** The OpenRCA prediction object keys, in the order the archive emits them. */
export const FIELD_TIME = 'root cause occurrence datetime';
export const FIELD_COMPONENT = 'root cause component';
export const FIELD_REASON = 'root cause reason';

/** Raised when a converted case or task index violates the producer contract. */
export class OpenRcaCaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenRcaCaseError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseSeries(value: unknown, where: string): OpenRcaSeries {
  if (!isRecord(value)) throw new OpenRcaCaseError(`${where}: series is not an object`);
  const label = value['label'];
  const timestamps = value['timestamps'];
  const values = value['values'];
  if (typeof label !== 'string' || label.length === 0) {
    throw new OpenRcaCaseError(`${where}: series label is missing`);
  }
  if (!Array.isArray(timestamps) || !Array.isArray(values)) {
    throw new OpenRcaCaseError(`${where}: series lacks timestamps/values arrays`);
  }
  if (timestamps.length !== values.length) {
    throw new OpenRcaCaseError(`${where}: timestamps and values lengths differ`);
  }
  if (!timestamps.every(isFiniteNumber) || !values.every(isFiniteNumber)) {
    throw new OpenRcaCaseError(`${where}: series contains non-finite numbers`);
  }
  return { label, timestamps: timestamps as number[], values: values as number[] };
}

/**
 * Validate and narrow a parsed JSON document into an {@link OpenRcaCase}.
 *
 * The converter and runner are two programs; a silent coercion on either side would turn a
 * truncated case into an empty ranking that still produces a valid-looking CSV row. Every
 * field the runner reads is checked here by name.
 */
export function parseOpenRcaCase(raw: unknown): OpenRcaCase {
  if (!isRecord(raw)) throw new OpenRcaCaseError('case is not an object');
  const rowId = raw['rowId'];
  const taskIndex = raw['taskIndex'];
  const failureCount = raw['failureCount'];
  const windowStartMs = raw['windowStartMs'];
  const windowEndMs = raw['windowEndMs'];
  const queryStartMs = raw['queryStartMs'];
  const queryEndMs = raw['queryEndMs'];
  const injectTimeMs = raw['injectTimeMs'];
  for (const [name, value] of [
    ['rowId', rowId],
    ['taskIndex', taskIndex],
    ['failureCount', failureCount],
    ['windowStartMs', windowStartMs],
    ['windowEndMs', windowEndMs],
    ['queryStartMs', queryStartMs],
    ['queryEndMs', queryEndMs],
    ['injectTimeMs', injectTimeMs],
  ] as const) {
    if (!isFiniteNumber(value)) throw new OpenRcaCaseError(`${name} must be a number`);
  }
  const rowIdValue = rowId as number;
  const taskIndexValue = taskIndex as number;
  const failureCountValue = failureCount as number;
  const windowStartValue = windowStartMs as number;
  const windowEndValue = windowEndMs as number;
  const queryStartValue = queryStartMs as number;
  const queryEndValue = queryEndMs as number;
  const injectTimeValue = injectTimeMs as number;
  if (!Number.isInteger(rowIdValue) || rowIdValue < 0) {
    throw new OpenRcaCaseError('rowId must be >= 0');
  }
  if (!Number.isInteger(taskIndexValue) || !(taskIndexValue in OPENRCA_TASK_FIELDS)) {
    throw new OpenRcaCaseError(`unknown taskIndex ${String(taskIndexValue)}`);
  }
  if (!Number.isInteger(failureCountValue) || failureCountValue < 1) {
    throw new OpenRcaCaseError('failureCount must be a positive integer');
  }
  if (!(queryEndValue > queryStartValue)) {
    throw new OpenRcaCaseError('queryEndMs must exceed queryStartMs');
  }
  const rawEdges = raw['traceEdges'];
  if (!Array.isArray(rawEdges)) throw new OpenRcaCaseError('traceEdges must be an array');
  const traceEdges: [string, string][] = [];
  for (const edge of rawEdges) {
    if (
      !Array.isArray(edge) ||
      edge.length !== 2 ||
      typeof edge[0] !== 'string' ||
      typeof edge[1] !== 'string'
    ) {
      throw new OpenRcaCaseError('traceEdges entries must be [string, string]');
    }
    traceEdges.push([edge[0], edge[1]]);
  }
  const rawLogs = raw['logs'];
  if (!Array.isArray(rawLogs)) throw new OpenRcaCaseError('logs must be an array');
  const logs: OpenRcaLogEntry[] = [];
  for (const entry of rawLogs) {
    if (
      !isRecord(entry) ||
      !isFiniteNumber(entry['timestamp']) ||
      typeof entry['service'] !== 'string' ||
      typeof entry['level'] !== 'string' ||
      typeof entry['message'] !== 'string'
    ) {
      throw new OpenRcaCaseError('log entry lacks timestamp/service/level/message');
    }
    logs.push({
      timestamp: entry['timestamp'],
      service: entry['service'],
      level: entry['level'],
      message: entry['message'],
    });
  }
  const rawEntities = raw['entities'];
  if (!isRecord(rawEntities)) throw new OpenRcaCaseError('entities must be an object');
  const entities: Record<string, readonly OpenRcaSeries[]> = {};
  for (const [entity, seriesList] of Object.entries(rawEntities)) {
    if (!Array.isArray(seriesList)) {
      throw new OpenRcaCaseError(`entity ${entity}: series list is not an array`);
    }
    entities[entity] = seriesList.map((series, index) =>
      parseSeries(series, `entity ${entity}[${index}]`),
    );
  }
  return {
    rowId: rowIdValue,
    taskIndex: taskIndexValue,
    failureCount: failureCountValue,
    windowStartMs: windowStartValue,
    windowEndMs: windowEndValue,
    queryStartMs: queryStartValue,
    queryEndMs: queryEndValue,
    injectTimeMs: injectTimeValue,
    traceEdges,
    logs,
    entities,
  };
}

/**
 * Format Unix milliseconds as OpenRCA's local datetime string.
 *
 * The corpus and official scorer use UTC+8 wall-clock strings without an offset
 * (`%Y-%m-%d %H:%M:%S`); `toISOString` would shift every prediction by eight
 * hours and miss the 60-second tolerance on every case.
 */
export function formatOpenRcaDatetime(ms: number): string {
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  const second = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

/** The required field flags for a task index, refusing an unknown one. */
export function taskFields(taskIndex: number): OpenRcaTaskFields {
  const fields = OPENRCA_TASK_FIELDS[taskIndex];
  if (fields === undefined) throw new OpenRcaCaseError(`unknown taskIndex ${taskIndex}`);
  return fields;
}

/**
 * Build the JSON prediction string for one query.
 *
 * Only the task's required fields are emitted. The official scorer extracts each field with a
 * regex over the object and counts prediction objects against the query's criteria, so an
 * extra key is not credit — it is a shape the scorer was never promised.
 */
export function buildPredictionJson(
  taskIndex: number,
  failures: readonly OpenRcaFailure[],
): string {
  const fields = taskFields(taskIndex);
  if (failures.length === 0) {
    throw new OpenRcaCaseError('at least one failure prediction is required');
  }
  const record: Record<string, Record<string, string>> = {};
  failures.forEach((failure, index) => {
    const entry: Record<string, string> = {};
    if (fields.time) entry[FIELD_TIME] = formatOpenRcaDatetime(failure.timeMs);
    if (fields.component) entry[FIELD_COMPONENT] = failure.component;
    if (fields.reason) entry[FIELD_REASON] = failure.reason;
    record[String(index + 1)] = entry;
  });
  return JSON.stringify(record, null, 4);
}

/** Whether an entity name is a node-level component in the Market system. */
export function isMarketNode(component: string): boolean {
  return /^node-\d+$/.test(component);
}

/** Whether an entity name is a pod-level component in the Market system. */
export function isMarketPod(component: string): boolean {
  return /^[a-z][a-z0-9]*-\d+$/.test(component);
}

function bankReason(category: string): string {
  switch (category) {
    case 'CPU':
      return 'high CPU usage';
    case 'MEMORY':
    case 'MEM':
    case 'MEMORY_LEAK':
    case 'CONNECTION_POOL':
      return 'high memory usage';
    case 'NETWORK_DELAY':
    case 'DELAY':
    case 'SOCKET':
      return 'network latency';
    case 'NETWORK_LOSS':
    case 'LOSS':
      return 'network packet loss';
    case 'DISK':
      return 'high disk I/O read usage';
    case 'JVM_GC':
      return 'high JVM CPU load';
    case 'JVM_OOM':
      return 'JVM Out of Memory (OOM) Heap';
    default:
      return 'high CPU usage';
  }
}

function telecomReason(category: string): string {
  switch (category) {
    case 'NETWORK_DELAY':
    case 'DELAY':
      return 'network delay';
    case 'NETWORK_LOSS':
    case 'LOSS':
    case 'SOCKET':
    case 'DNS_FAILURE':
      return 'network loss';
    case 'CONNECTION_POOL':
      return 'db connection limit';
    default:
      return 'CPU fault';
  }
}

function marketReason(component: string, category: string): string {
  const node = isMarketNode(component);
  switch (category) {
    case 'CPU':
      return node ? 'node CPU spike' : 'container CPU load';
    case 'MEMORY':
    case 'MEM':
    case 'MEMORY_LEAK':
    case 'CONNECTION_POOL':
      return node ? 'node memory consumption' : 'container memory load';
    case 'NETWORK_DELAY':
    case 'DELAY':
    case 'SOCKET':
    case 'DNS_FAILURE':
      return 'container network latency';
    case 'NETWORK_LOSS':
    case 'LOSS':
      return 'container packet loss';
    case 'DISK':
      return node ? 'node disk read I/O consumption' : 'container read I/O load';
    case 'JVM_GC':
    case 'JVM_OOM':
      return node ? 'node CPU load' : 'container CPU load';
    default:
      return node ? 'node CPU load' : 'container CPU load';
  }
}

/**
 * Map the engine's fault category and the predicted component onto a corpus reason string.
 *
 * Each system has its own closed reason vocabulary in the query prompts; a reason outside
 * that set is unreachable by the scorer's exact-string match, so this mapping is total and
 * always returns a member of the system's vocabulary.
 */
export function mapOpenRcaReason(
  system: OpenRcaSystem,
  component: string,
  category: string,
): string {
  const normalized = category.toUpperCase();
  if (system === 'Bank') return bankReason(normalized);
  if (system === 'Telecom') return telecomReason(normalized);
  return marketReason(component, normalized);
}

/** Escape one CSV cell per RFC 4180 by always quoting and doubling inner quotes. */
export function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/** Render one prediction row in the evaluator's `(row_id, prediction)` contract. */
export function formatOpenRcaCsvRow(
  rowId: number,
  taskIndex: number,
  predictionJson: string,
): string {
  return `${rowId},${taskIndex},${csvCell(predictionJson)}`;
}
