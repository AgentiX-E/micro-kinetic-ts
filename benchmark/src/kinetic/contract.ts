/**
 * Host-facing contract: pre-flight validation and the self-describing engine (issue #1).
 *
 * A host adapter needs two things before it can trust the one-line API: a way to ask
 * "is this input analysable?" without catching an exception, and a way to ask "what does
 * this build promise about its inputs and outputs?". This module answers both:
 *
 * - `validateCallGraph` / `validateMetricMap` return `{ ok, issues }` — the same structural
 *   checks the API enforces, plus the analysability check (at least one node, one edge,
 *   one service) that the pipeline reports as a structured degradation instead of throwing.
 * - `describe()` returns the package name and manifest version (so a host can tell a built,
 *   usable install from a missing one), the scenario presets, the fault categories, the
 *   scoring terms, and the documented meaning of `confidence` and the ranking order.
 *
 * The validation messages are the same sentences `analyzeDetailed` raises from
 * `AnalysisInputError`; they live here so the throwing path and the non-throwing path
 * cannot drift apart.
 *
 * @module kinetic/contract
 */

import type { FaultCategory, MetricMap, ServiceCallGraph } from '../core/index.js';
import { resolveCliVersion } from './cli/version.js';

/** Result of a pre-flight input validation. */
export interface InputValidation {
  /** True when the input is structurally valid AND analysable. */
  readonly ok: boolean;
  /** One sentence per problem found; empty when `ok` is true. */
  readonly issues: readonly string[];
}

/** Whether a value indexes like a `ReadonlyMap` — the two operations every stage performs. */
function isMapLike(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { get?: unknown }).get === 'function' &&
    typeof (value as { size?: unknown }).size === 'number'
  );
}

/** A short description of a value's runtime type, for an error message. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

/** The length of an indexable numeric sequence (plain array or typed array, not a DataView). */
function sequenceLength(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return (value as unknown as { length: number }).length;
  }
  return undefined;
}

/** Read one sample from an array or typed array by index. */
function sequenceAt(sequence: unknown, index: number): unknown {
  return (sequence as ArrayLike<unknown>)[index];
}

/** How a rejected sample is printed: its value for a number, its runtime type otherwise. */
function describeSample(value: unknown): string {
  return typeof value === 'number' ? String(value) : `a ${typeof value}`;
}

/**
 * Structural problems in one metric series, naming the exact element that is not a measurement.
 *
 * A metric series is two equally long, non-empty sequences of finite numbers. `NaN` and `±Infinity` are not
 * extreme measurements: they are the absence of a measurement, and a single one of them reaches every
 * arithmetic stage downstream. The engine used to accept one and answer a root-cause row with
 * `finalScore = NaN` — or, worse, silently drop the truth from the ranking — while reporting no degradation.
 * The boundary refuses them by name, exactly as {@link buildMetricMap} already does for JSON documents.
 *
 * @param serviceId - The map key the series sits under.
 * @param index - The index of the series inside the service's list.
 * @param raw - The candidate series value.
 * @returns Problem sentences; empty when the series is measurable.
 */
function seriesStructureIssues(serviceId: string, index: number, raw: unknown): string[] {
  const where = `metrics.${serviceId}[${index}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return [`${where} must be an object with label, timestamps and values`];
  }
  const series = raw as Partial<{ label: unknown; timestamps: unknown; values: unknown }>;
  const issues: string[] = [];
  if (typeof series.label !== 'string' || series.label.trim() === '') {
    issues.push(`${where}.label must be a non-empty string`);
  }
  const timestamps = series.timestamps;
  const values = series.values;
  const timestampLength = sequenceLength(timestamps);
  const valueLength = sequenceLength(values);
  if (timestampLength === undefined) issues.push(`${where}.timestamps must be an array of numbers`);
  if (valueLength === undefined) issues.push(`${where}.values must be an array of numbers`);
  if (timestampLength === undefined || valueLength === undefined) return issues;
  if (timestampLength === 0) {
    issues.push(`${where} must carry at least one sample`);
    return issues;
  }
  if (timestampLength !== valueLength) {
    issues.push(
      `${where} has ${timestampLength} timestamps but ${valueLength} values; length must match`,
    );
    return issues;
  }
  for (const [name, sequence] of [
    ['timestamps', timestamps],
    ['values', values],
  ] as const) {
    for (let sample = 0; sample < timestampLength; sample++) {
      const entry = sequenceAt(sequence, sample);
      if (typeof entry !== 'number' || !Number.isFinite(entry)) {
        issues.push(
          `${where}.${name}[${sample}] must be a finite number, received ${describeSample(entry)}`,
        );
        break;
      }
    }
  }
  return issues;
}

/**
 * Structural problems in a candidate `ServiceCallGraph` — what `analyzeDetailed` refuses.
 *
 * Returns every problem found, in the order the throwing API checks them, so its first
 * element is the message it would have raised. An edge-less graph is NOT reported here:
 * that is a valid graph the pipeline cannot rank, and it is reported as a degradation.
 *
 * @param value - Candidate graph.
 * @returns Problem sentences; empty when the graph is structurally valid.
 */
export function callGraphStructureIssues(value: unknown): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [`graph must be a ServiceCallGraph, received ${describeValue(value)}`];
  }
  const candidate = value as Partial<ServiceCallGraph>;
  const issues: string[] = [];
  if (!isMapLike(candidate.nodes)) {
    issues.push(
      'graph.nodes must be a Map of service id → node; build it with buildCallGraph() from the documented JSON shape',
    );
  }
  if (!Array.isArray(candidate.edges)) {
    issues.push('graph.edges must be an array of call edges');
  }
  if (issues.length > 0) return issues;

  const nodes = candidate.nodes as ReadonlyMap<string, unknown>;
  candidate.edges!.forEach((edge, index) => {
    if (
      typeof edge !== 'object' ||
      edge === null ||
      typeof edge.from !== 'string' ||
      typeof edge.to !== 'string'
    ) {
      issues.push(`graph.edges[${index}] must be an object with from and to`);
      return;
    }
    for (const end of ['from', 'to'] as const) {
      if (!nodes.has(edge[end])) {
        issues.push(
          `graph.edges[${index}].${end} names '${edge[end]}', which is not in graph.nodes`,
        );
      }
    }
    for (const field of ['callRate', 'p99Latency', 'errorRate'] as const) {
      const measured = (edge as unknown as Record<string, unknown>)[field];
      if (measured !== undefined && (typeof measured !== 'number' || !Number.isFinite(measured))) {
        issues.push(
          `graph.edges[${index}].${field} must be a finite number, received ${describeSample(measured)}`,
        );
      }
    }
  });
  if (typeof candidate.systemLoad !== 'number' || !Number.isFinite(candidate.systemLoad)) {
    issues.push('graph.systemLoad must be a finite number in [0, 1]');
  }
  return issues;
}

/**
 * Structural problems in a candidate `MetricMap` — what `analyzeDetailed` refuses.
 *
 * @param value - Candidate metric map.
 * @returns Problem sentences; empty when the map is structurally valid.
 */
export function metricMapStructureIssues(value: unknown): string[] {
  if (!isMapLike(value)) {
    return [
      `metrics must be a Map of service id → series[]; build it with buildMetricMap() from the documented JSON shape, received ${describeValue(value)}`,
    ];
  }
  const issues: string[] = [];
  for (const [serviceId, seriesList] of (value as ReadonlyMap<string, unknown>).entries()) {
    if (typeof serviceId !== 'string' || serviceId.trim() === '') {
      issues.push('metrics keys must be non-empty service ids');
      continue;
    }
    if (!Array.isArray(seriesList)) {
      issues.push(`metrics.${serviceId} must be an array of series`);
      continue;
    }
    if (seriesList.length === 0) {
      issues.push(`metrics.${serviceId} declares no series`);
      continue;
    }
    seriesList.forEach((series, index) => {
      issues.push(...seriesStructureIssues(serviceId, index, series));
    });
  }
  return issues;
}

/**
 * Pre-flight validation for a host: can this graph be analysed?
 *
 * Reports structural problems AND the analysability conditions the pipeline rejects as a
 * structured degradation (empty node set, no edges). `{ ok: true }` means `analyzeDetailed`
 * will run the ranking rather than degrade.
 *
 * @param value - Candidate graph (unknown, because hosts commonly pass a parsed document).
 * @returns `{ ok, issues }`.
 */
export function validateCallGraph(value: unknown): InputValidation {
  const issues = callGraphStructureIssues(value);
  if (issues.length === 0) {
    const graph = value as ServiceCallGraph;
    if (graph.nodes.size === 0) {
      issues.push('graph.nodes is empty: the engine needs at least one node');
    } else if (graph.edges.length === 0) {
      issues.push('graph.edges is empty: the engine ranks propagation and needs at least one edge');
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Pre-flight validation for a host: can this metric map be analysed?
 *
 * @param value - Candidate metric map.
 * @returns `{ ok, issues }`.
 */
export function validateMetricMap(value: unknown): InputValidation {
  const issues = metricMapStructureIssues(value);
  if (issues.length === 0 && (value as MetricMap).size === 0) {
    issues.push('metrics is empty: at least one service time series is required');
  }
  return { ok: issues.length === 0, issues };
}

// ── Self-description ──────────────────────────────────────────────────────

/** One scenario preset and the stages it enables. */
export interface ScenarioDescription {
  readonly name: 'acute' | 'chronic' | 'alert-storm' | 'full';
  readonly stages: readonly string[];
  readonly useCase: string;
}

/** One fault category and what it stands for. */
export interface FaultTypeDescription {
  readonly category: FaultCategory;
  readonly meaning: string;
}

/** One named term of the scoring breakdown and what it measures. */
export interface ScoreTermDescription {
  readonly name: string;
  readonly meaning: string;
}

/** The complete, machine-readable promise of the analysis API. */
export interface EngineDescription {
  readonly name: string;
  readonly version: string;
  readonly example: string;
  readonly inputs: { readonly callGraph: string; readonly metrics: string };
  readonly outputs: { readonly analyzeDetailed: string; readonly rootCause: string };
  readonly confidence: string;
  readonly ordering: string;
  readonly topK: string;
  readonly scenarios: readonly ScenarioDescription[];
  readonly faultTypes: readonly FaultTypeDescription[];
  readonly scoreTerms: readonly ScoreTermDescription[];
}

const SCENARIOS: readonly ScenarioDescription[] = [
  {
    name: 'acute',
    stages: ['Collision Tree RCA'],
    useCase: 'Rapid incident triage; the fastest path, tree ranking only',
  },
  {
    name: 'chronic',
    stages: [
      'Collision Tree RCA',
      'Chronic Cutting (segmenting)',
      'Chronic Cutting (bounds)',
      'Convergence Proof',
    ],
    useCase: 'Slow degradation such as memory leaks and connection-pool exhaustion',
  },
  {
    name: 'alert-storm',
    stages: ['Collision Tree RCA', 'Stosszahlansatz Denoising'],
    useCase: 'High-volume alert floods; separates true alarms from coincidental noise',
  },
  {
    name: 'full',
    stages: [
      'Collision Tree RCA',
      'Chronic Cutting (segmenting)',
      'Chronic Cutting (bounds)',
      'Convergence Proof',
      'Stosszahlansatz Denoising',
      'BBGKY + Boltzmann-Grad Scaling',
      'Wave Cascade Simulation',
    ],
    useCase: 'Comprehensive postmortem; all five computational stages',
  },
];

const FAULT_TYPES: readonly FaultTypeDescription[] = [
  { category: 'CPU', meaning: 'Sustained CPU saturation or contention at a service' },
  { category: 'MEMORY', meaning: 'Memory footprint growth or memory-pressure fault' },
  { category: 'MEM', meaning: 'Alias category for memory faults' },
  { category: 'DISK', meaning: 'Disk I/O or disk-space fault' },
  { category: 'NETWORK_DELAY', meaning: 'Injected or observed added network latency' },
  { category: 'NETWORK_LOSS', meaning: 'Packet loss on a network path' },
  { category: 'SOCKET', meaning: 'Socket allocation or socket-pool exhaustion' },
  { category: 'DELAY', meaning: 'Generic latency delay fault' },
  { category: 'LOSS', meaning: 'Generic packet-loss fault' },
  { category: 'JVM_GC', meaning: 'JVM garbage-collection pressure' },
  { category: 'JVM_OOM', meaning: 'JVM out-of-memory fault' },
  { category: 'CONNECTION_POOL', meaning: 'Connection-pool exhaustion' },
  { category: 'MEMORY_LEAK', meaning: 'Gradual memory leak' },
  { category: 'DATA_SKEW', meaning: 'Inconsistent or skewed data between services or replicas' },
  { category: 'CODE_ERROR', meaning: 'Application code error or exception path' },
  { category: 'MISCONFIGURATION', meaning: 'Service or deployment misconfiguration' },
  { category: 'DNS_FAILURE', meaning: 'DNS resolution failure' },
  {
    category: 'UNKNOWN',
    meaning:
      'Unclassified category; the tree pruner reports this with a collision subType such as anomaly_propagation_cascade',
  },
];

const SCORE_TERMS: readonly ScoreTermDescription[] = [
  {
    name: 'selfAnomalyLog1p',
    meaning: "Base term: log1p of the candidate's own anomaly score",
  },
  {
    name: 'source',
    meaning: 'Source-likelihood prior: how likely the candidate is the origin rather than a relay',
  },
  {
    name: 'temporal',
    meaning: 'Temporal earliness: earlier onset after fault injection scores higher',
  },
  { name: 'collision', meaning: 'Boltzmann collision-energy aggregation over the pruned tree' },
  { name: 'topo', meaning: 'Topological deduction contribution from the call-graph structure' },
  { name: 'log', meaning: 'Log-signal evidence supporting the candidate' },
  {
    name: 'restart',
    meaning:
      'Restart evidence: a startup / restart signature in the log stream after the injection and none before it',
  },
  {
    name: 'logTransfer',
    meaning:
      'Signed log-share reallocation: moves a caller error-log credit to the callee whose latency explains it',
  },
  {
    name: 'rise',
    meaning:
      'Rise direction term over failed calls, gated so a self-caused collapse is not penalised',
  },
  {
    name: 'trace',
    meaning: 'Trace-activity vote, paid only to the anomaly leader when its gate admits it',
  },
  { name: 'prism', meaning: 'PRISM symmetry-based prior over channel evidence' },
  { name: 'failedEdge', meaning: 'Failed-edge direction term, admitted only past its gate' },
  { name: 'lat', meaning: 'Per-edge inbound latency-rise term' },
  {
    name: 'fanout',
    meaning:
      'Entry fan-out excess: the part of an entry inbound latency increment its outbound edges do not explain',
  },
  {
    name: 'ingressAbort',
    meaning:
      'Ingress-abort evidence: external caller errors with no server errors and a flat entry duration',
  },
  {
    name: 'filesystemRise',
    meaning:
      'Container filesystem write amplification: post/pre mean step of container.filesystem.usage across the injection instant',
  },
  {
    name: 'tau',
    meaning:
      'τ propagation support: own anomaly times caller anomaly attenuated by exp(-latency/τ)',
  },
  {
    name: 'pool',
    meaning: 'Pool penalty (subtracted): penalises an unsupported shared-pool reading',
  },
  { name: 'stability', meaning: 'Stability prior over the series behaviour' },
  {
    name: 'faultFree',
    meaning: 'Fault-free surprise prior from a corpus/profile baseline; absent without a profile',
  },
  {
    name: 'selfTime',
    meaning:
      "Self-time share: rewards a candidate whose own latency rise its callees don't explain",
  },
  {
    name: 'emission',
    meaning: 'Collision-source emission change delta-lambda (errors per request at the candidate)',
  },
  {
    name: 'victim',
    meaning: 'PRISM victim mask (subtracted): removes own evidence for an external-only anomaly',
  },
  { name: 'dualFamily', meaning: 'PRISM dual-family shape indicator (bounded 0/1 vote)' },
  { name: 'podState', meaning: 'Pod lifecycle corroboration share (restarts, readiness, phase)' },
  {
    name: 'latencyMagnitude',
    meaning: 'Own latency-90 level-rise magnitude (log, capped): ln(min(max(rise, 1), 100))',
  },
  {
    name: 'labelPrior',
    meaning:
      'Label prior over fault categories; its tail jurisdiction may reorder the tail, never the head',
  },
];

/**
 * Return the engine's self-description: identity, input/output contract, semantics and
 * the scenario/fault-type/score-term vocabularies.
 *
 * The version is read from the installed manifest at call time (never hardcoded), so it
 * cannot drift from the published package.
 *
 * @returns The machine-readable description.
 */
export function describe(): EngineDescription {
  return {
    name: '@agentix-e/micro-kinetic',
    version: resolveCliVersion(),
    example: [
      "import { analyze, buildCallGraph, buildMetricMap } from '@agentix-e/micro-kinetic';",
      'const graph = buildCallGraph({',
      "  nodes: [{ id: 'gw' }, { id: 'db' }],",
      "  edges: [{ from: 'gw', to: 'db', type: 'REST', callRate: 100, p99Latency: 10 }],",
      '  systemLoad: 0.6,',
      '});',
      'const metrics = buildMetricMap({',
      "  db: [{ label: 'cpu', timestamps: [0, 60000, 120000, 180000], values: [20, 45, 70, 95] }],",
      '});',
      'const rootCauses = await analyze(graph, metrics, 5);',
    ].join('\n'),
    inputs: {
      callGraph:
        "JSON for buildCallGraph(): { nodes, edges?, systemLoad? }. nodes: non-empty array (or object map id -> node) of { id, name?, namespace?, labels? }; name defaults to id, namespace to 'default'. edges: array (default []) of { from, to, type?, callRate?, p99Latency?, errorRate? }; type is one of REST, gRPC, MQ, CALLBACK, ASYNC (default REST); callRate/p99Latency/errorRate are finite, non-negative, default 0; every endpoint must name a declared node. systemLoad is a finite number in [0, 1], default 0.5. At least one node and one edge are required to rank; an edge-less graph returns a degraded result (see analyzeDetailed.degraded), not a throw.",
      metrics:
        'JSON for buildMetricMap(): object keyed by service id (at least one service), each a non-empty array of series { label, timestamps, values, unit? }. timestamps and values must be arrays of equal length (>= 1) of finite numbers — NaN and Infinity are rejected; series are sorted ascending by timestamp with values reordered alongside; unit is optional. Series lengths need not match across services or labels. A service missing from the map is tolerated as long as the map is non-empty — it simply has no series to score.',
    },
    outputs: {
      analyzeDetailed:
        'RCAPipelineResult: { rootCauses, chronicDetected, stages: StageResult[], totalDurationMs, denoiseResult?, denoiseInputAlerts?, scalingResult?, cascadeResult?, degraded?: { code, message } }. degraded is present only when a degenerate input (empty graph / no edges / no metrics) returned an empty ranking instead of throwing.',
      rootCause:
        'RootCauseResult: { serviceId, faultType: { category, subType, severity }, confidence, rank (1-based), finalScore?, terms?: ScoreTerm[], evidenceMetrics, propagationDepth, propagationErrorBound, viaTreeSearch, timestamp? }. finalScore is the log-space score computed by the formula; rank is the printed position after the ordering passes, and a supplied labelPrior or a firing relational pass can make the printed head differ from the highest finalScore. confidence is in [0, 1]; terms sum exactly to finalScore.',
    },
    confidence:
      'confidence = clamp01(score * (1 - propagationErrorBound) * depthPenalty), depthPenalty = depth > 0 ? 1 / (1 + ln(depth + 1)) : 1; always in [0, 1]. It folds the ranking score with propagation depth and the error bound for display. It is NOT calibrated across engines — rank by finalScore and treat confidence as a ranking-support signal only.',
    ordering:
      'finalScore is computed per candidate and terms sum exactly to it. The printed order starts from finalScore descending (ties by serviceId ascending) and is then refined by the default-on containmentOrder and failureContainment passes, the optional failedEdgeFirst partition (default false), a supplied labelPrior (default tail jurisdiction with a head pin), and calleeResourcePromotion (default off). A firing pass or a supplied label prior can put a lower-finalScore candidate ahead of a higher one. The ranking is a pure function of the graph, metrics and options: identical inputs produce identical ordering on repeated runs and across platforms.',
    topK: 'options.topK (default 5) is an upper bound on the returned rootCauses, not a quota: the engine returns at most topK candidates and may return fewer when fewer can be justified (a degraded result returns none).',
    scenarios: SCENARIOS,
    faultTypes: FAULT_TYPES,
    scoreTerms: SCORE_TERMS,
  };
}
