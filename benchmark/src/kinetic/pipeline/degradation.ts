/**
 * Degenerate-input classification for the RCA pipeline.
 *
 * A structurally valid graph the pipeline cannot rank — an empty node set, a graph with no
 * edges, an empty metric map — used to throw from inside `TreePruner.buildFaultGraph`
 * (`callGraph must have at least one edge`) four modules below the caller (issue #1).
 * Instead of forcing every host to wrap the call in try/catch and translate an exception
 * into a degradation code, the pipeline classifies the input up front and returns a
 * structured degraded result: an empty ranking plus the reason.
 *
 * Classification is pure: it reads only sizes and shapes and never mutates its input.
 *
 * @module kinetic/pipeline/degradation
 */

import type { MetricMap, ServiceCallGraph } from '../../core/index.js';

/** Why the pipeline cannot rank an otherwise structurally valid input. */
export type DegradationCode = 'empty-graph' | 'no-edges' | 'no-metrics';

/** A documented, structured reason an analysis returned no ranking. */
export interface PipelineDegradation {
  /** Machine-readable reason code. */
  readonly code: DegradationCode;
  /** Human-readable explanation. */
  readonly message: string;
}

/**
 * Classify a degenerate input, or return `undefined` when the pipeline can run.
 *
 * The three checks mirror the invariants `TreePruner.buildFaultGraph` enforces, in the same
 * order, so a graph that would have thrown there is reported here as data instead.
 *
 * @param callGraph - Call graph to inspect.
 * @param metrics - Metric map to inspect.
 * @returns The degradation reason, or `undefined` when the input is analysable.
 */
export function classifyDegenerateInput(
  callGraph: ServiceCallGraph,
  metrics: MetricMap,
): PipelineDegradation | undefined {
  if (callGraph.nodes.size === 0) {
    return { code: 'empty-graph', message: 'callGraph has no nodes; nothing can be ranked' };
  }
  if (callGraph.edges.length === 0) {
    return {
      code: 'no-edges',
      message:
        'callGraph has no edges; the engine ranks propagation, so an edge-less graph has no propagation structure to rank',
    };
  }
  if (metrics.size === 0) {
    return {
      code: 'no-metrics',
      message: 'metrics is empty; at least one service time series is required to score anomalies',
    };
  }
  return undefined;
}
