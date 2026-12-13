/**
 * Scenario API — one call per task, for the common cases.
 *
 * The documented quick start asked a new user to build a DI container, register a module,
 * resolve a token, then run two engine calls before seeing an answer. Nothing about that
 * sequence is *wrong* (it is the extension point), but it is the wrong first impression.
 * These three functions are the short path:
 *
 * ```ts
 * import { analyze } from '@agentix-e/micro-kinetic';
 * const rootCauses = await analyze(graph, metrics, 3);
 * ```
 *
 * They are thin: each one assembles the same engines the container does, so the one-line
 * path and the dependency-injected path cannot drift apart — the tests assert that they
 * produce the same ranking on the same input.
 *
 * @module scenarios
 */

import {
  DI_TOKENS,
  type AlertRecord,
  type DenoiseResult,
  type IContainer,
  type ICuttingEngine,
  type IDenoiseEngine,
  type IRCAEngine,
  type MetricMap,
  type RootCauseResult,
  type ServiceCallGraph,
} from '@agentix-e/micro-kinetic-core';

import { createDefaultContainer } from './di/container.js';
import { graphFromAlerts } from './input.js';
import { createPipeline, type PipelineScenario } from './pipeline/pipeline-factory.js';
import { RCAPipeline, type RCAPipelineResult } from './pipeline/rca-pipeline.js';

/** Options for {@link analyze} and {@link analyzeDetailed}. */
export interface AnalyzeOptions {
  /** How many root causes to rank (default: 5). */
  readonly topK?: number;
  /**
   * Which pipeline preset to assemble (default: `full`).
   *
   * `acute` runs the tree stage alone, which is the fast path used in production triage;
   * the other presets add chronic detection, denoising, scaling and wave simulation.
   */
  readonly scenario?: PipelineScenario;
  /**
   * Observed alerts for the denoising stage. Omitted, they are derived from the metrics
   * (see `pipeline/alert-derivation`); the pipeline result states which alerts it used.
   */
  readonly alerts?: readonly AlertRecord[];
}

/** The engines a caller gets from {@link createKinetic}, already wired together. */
export interface Kinetic {
  /** The container the engines were resolved from, for resolving anything else. */
  readonly container: IContainer;
  /** Collision-tree RCA engine. */
  readonly rcaEngine: IRCAEngine;
  /** Adaptive cutting engine (chronic degradation). */
  readonly cuttingEngine: ICuttingEngine;
  /** Stosszahlansatz denoising engine. */
  readonly denoiseEngine: IDenoiseEngine;
}

/** Assemble the engines once and hand them back together with their container. */
export function createKinetic(): Kinetic {
  const container = createDefaultContainer();
  return {
    container,
    rcaEngine: container.resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE),
    cuttingEngine: container.resolve<ICuttingEngine>(DI_TOKENS.CUTTING_ENGINE),
    denoiseEngine: container.resolve<IDenoiseEngine>(DI_TOKENS.DENOISE_ENGINE),
  };
}

/**
 * Raised when the one-line API is handed an argument it cannot read.
 *
 * Named and exported because the caller's next move depends on it: `buildCallGraph` accepts the documented
 * JSON document and returns the engine's shape, so the message can point at the adapter rather than at the
 * field.
 */
export class AnalysisInputError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'AnalysisInputError';
  }
}

/** A short description of a value's runtime type, for an error message. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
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

/**
 * Refuse a graph the engines cannot index, at the call site that knows what was meant.
 *
 * This is not defensiveness: `ServiceCallGraph.nodes` is a `ReadonlyMap` because every stage reads it by id,
 * while a JSON document parsed from a file holds a plain object under the same key. Handing the document
 * straight to `analyze` produced `TypeError: Cannot read properties of undefined (reading 'size')` from inside
 * `TreePruner.buildFaultGraph` — four modules from the line the user wrote. The check costs one call and turns
 * that into a sentence naming the field.
 */
function assertCallGraph(value: unknown): asserts value is ServiceCallGraph {
  // `Array.isArray` is part of the check, not an afterthought: an array is `typeof 'object'` and would
  // otherwise fall through to the `nodes` message, which describes a field the caller never wrote.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AnalysisInputError(
      `graph must be a ServiceCallGraph, received ${describeValue(value)}`,
    );
  }
  const candidate = value as Partial<ServiceCallGraph>;
  if (!isMapLike(candidate.nodes)) {
    throw new AnalysisInputError(
      'graph.nodes must be a Map of service id → node; build it with buildCallGraph() from the documented JSON shape',
    );
  }
  if (!Array.isArray(candidate.edges)) {
    throw new AnalysisInputError('graph.edges must be an array of call edges');
  }
  const nodes = candidate.nodes as ReadonlyMap<string, unknown>;
  candidate.edges.forEach((edge, index) => {
    if (
      typeof edge !== 'object' ||
      edge === null ||
      typeof edge.from !== 'string' ||
      typeof edge.to !== 'string'
    ) {
      throw new AnalysisInputError(`graph.edges[${index}] must be an object with from and to`);
    }
    // A dangling endpoint is the one shape no stage can absorb: the pruner walks the edge into a node that is
    // not in the map. Naming the service here is the difference between a sentence and a stack frame.
    for (const end of ['from', 'to'] as const) {
      if (!nodes.has(edge[end])) {
        throw new AnalysisInputError(
          `graph.edges[${index}].${end} names '${edge[end]}', which is not in graph.nodes`,
        );
      }
    }
  });
  if (typeof candidate.systemLoad !== 'number' || !Number.isFinite(candidate.systemLoad)) {
    throw new AnalysisInputError('graph.systemLoad must be a finite number in [0, 1]');
  }
}

/** Refuse a metric map the engines cannot index, naming the field. */
function assertMetricMap(value: unknown): asserts value is MetricMap {
  if (!isMapLike(value)) {
    throw new AnalysisInputError(
      `metrics must be a Map of service id → series[]; build it with buildMetricMap() from the documented JSON shape, received ${describeValue(value)}`,
    );
  }
}

/** Run the pipeline and return everything it produced. */
export async function analyzeDetailed(
  graph: ServiceCallGraph,
  metrics: MetricMap,
  options: AnalyzeOptions = {},
): Promise<RCAPipelineResult> {
  assertCallGraph(graph);
  assertMetricMap(metrics);
  const { topK = 5, scenario = 'full', alerts } = options;
  const container = createDefaultContainer();
  const { config } = createPipeline(container, scenario);
  const pipeline = new RCAPipeline(container, { ...config, topK });
  return pipeline.execute(graph, metrics, alerts);
}

/**
 * Rank the root causes of a fault.
 *
 * @param graph - Service call graph.
 * @param metrics - Time series per service.
 * @param topKOrOptions - Ranking width, or the full option set.
 * @returns Root causes, best first.
 */
export async function analyze(
  graph: ServiceCallGraph,
  metrics: MetricMap,
  topKOrOptions: number | AnalyzeOptions = {},
): Promise<readonly RootCauseResult[]> {
  const options: AnalyzeOptions =
    typeof topKOrOptions === 'number' ? { topK: topKOrOptions } : topKOrOptions;
  const result = await analyzeDetailed(graph, metrics, options);
  return result.rootCauses;
}

/**
 * Denoise an alert set.
 *
 * @param alerts - Observed alerts; at least one is required, because the denoiser's
 *   coupling matrix is defined over a non-empty alert history.
 * @returns The denoising result.
 */
export function denoise(alerts: readonly AlertRecord[]): DenoiseResult {
  if (alerts.length === 0) {
    throw new Error('denoise requires at least one alert: an empty history has no coupling');
  }
  const { denoiseEngine } = createKinetic();
  // The coupling analyser requires a non-empty topology, so the graph is the set of services
  // the alerts themselves name — the only topology an alert set actually carries.
  const coupling = denoiseEngine.computeCouplingSparsity(alerts, graphFromAlerts(alerts));
  return denoiseEngine.denoise(alerts, coupling);
}
