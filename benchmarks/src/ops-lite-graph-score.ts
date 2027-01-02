/**
 * Process-layer GRAPH readings for OpenRCA 2.0 (Node F1 / Edge F1).
 *
 * ## What is missing from the three rungs
 *
 * OpenRCA 2.0 (arXiv:2606.27154) scores an agent on two layers. The outcome layer (`ops-lite-score.ts`) reads the
 * ranked services, and the process layer has three rungs already measured here (`ops-lite-process-score.ts`,
 * `ops-lite-root-set-score.ts`, `ops-lite-molecule-score.ts`): root exact match, AnySvc and path reachability.
 * The paper's process layer ALSO scores the *predicted causal graph* against the PAVE-verified graph under exact
 * matching — `Node F1` and `Edge F1` — and reports Edge F1 trailing Node F1 for every backbone.
 *
 * ## Why a predicted graph has to be defined for a ranking-only engine
 *
 * The deterministic engine publishes a ranked service order and consumes the observed trace call graph; it does
 * not emit an agent-authored causal graph. This module therefore states, once, the reading that turns those two
 * published facts into a graph, so the number is a property of a declared contract rather than of a choice made
 * per case:
 *
 *   - **root** — the engine's rank-1 service (an empty ranking predicts the empty graph);
 *   - **edges** — every observed call edge incident to the root as the CALLEE, oriented callee -> caller.
 *     That orientation is the propagation direction a failed callee imposes on its callers, and it is the only
 *     orientation that agrees with the PAVE edges on this corpus (measured in `micro-kinetic-ts-docs/openrca-protocol.md`);
 *   - **nodes** — the root plus the endpoints of those edges.
 *
 * The ground-truth graph is the PAVE causal graph projected onto the same service vocabulary used by the other
 * OPS-Lite readers (component -> service through the case's own `component_to_service` map; self loops dropped).
 *
 * ## Scoring
 *
 * Per case, `Node F1` and `Edge F1` are the harmonic means of set precision and recall under exact matching;
 * the corpus reading is the macro mean over the joined cases. A case whose ground truth has no service edge and
 * whose prediction also has none counts as agreement (1) — both sides assert the same empty edge set — and the
 * count of such empty-gold-edge cases is reported beside the mean so the convention can be audited. Missing
 * graphs, empty rankings, missing roots and empty call edges are COUNTED, never dropped.
 *
 * This module is a reader of frozen artifacts: it never re-ranks, never calls a model, and costs ¥0.
 *
 * @module benchmarks/ops-lite-graph-score
 */

import { compareCasePaths } from '../../src/kinetic/benchmarks/case-order.js';

import { opsLitePopulation, type OpsLitePopulation } from './ops-lite-score.js';

/** One observed call edge in the direction the trace recorded it (caller -> callee). */
export interface CallEdge {
  readonly caller: string;
  readonly callee: string;
}

/** One directed edge of a service-level causal graph. */
export interface GraphEdge {
  readonly source: string;
  readonly target: string;
}

/** A service-level graph with deterministic node and edge order. */
export interface ServiceGraph {
  readonly nodes: readonly string[];
  readonly edges: readonly GraphEdge[];
}

/** The subset of a raw PAVE `causal_graph.json` this reader consumes. */
export interface RawGraphDocument {
  readonly nodes?: readonly { readonly component?: string }[];
  readonly edges?: readonly { readonly source?: string; readonly target?: string }[];
  readonly component_to_service?: Readonly<Record<string, string>>;
}

/** One case: the engine's ranked services, the case's trace edges, and the PAVE graph document. */
export interface GraphScoreCase {
  readonly datapack: string;
  readonly ranked: readonly string[];
  readonly callEdges: readonly CallEdge[];
  readonly gt: RawGraphDocument;
}

/** One system subset's graph readings. */
export interface OpsLiteGraphSubset {
  readonly population: OpsLitePopulation | 'other';
  readonly cases: number;
  readonly nodeF1: number;
  readonly edgeF1: number;
}

/** The corpus-level graph readings and the integrity counters behind them. */
export interface OpsLiteGraphScore {
  readonly cases: number;
  readonly nodeF1: number;
  readonly edgeF1: number;
  /** Cases whose PAVE graph projects to no service-level edges (both-empty convention: 1). */
  readonly emptyGoldEdges: number;
  /** Cases with an empty ranking (empty graph; counted as a miss, never dropped). */
  readonly emptyRanking: number;
  /** Cases whose PAVE graph projects to no node or edge at all (counted; scored as misses). */
  readonly emptyGoldGraphs: number;
  readonly subsets: readonly OpsLiteGraphSubset[];
}

/**
 * Project one PAVE component id onto the service vocabulary.
 *
 * Mirrors the other OPS-Lite readers exactly (service| profile, span| map or prefix, container| map only) so
 * every reader joins on the same ids.
 */
export function projectComponent(component: string, map: Readonly<Record<string, string>>): string {
  if (component.startsWith('service|')) return component.slice('service|'.length);
  if (component.startsWith('span|')) {
    const mapped = map[component];
    if (mapped !== undefined && mapped.length > 0) return mapped;
    const rest = component.slice('span|'.length);
    const sep = rest.indexOf('::');
    return sep >= 0 ? rest.slice(0, sep) : rest;
  }
  if (component.startsWith('container|')) {
    const mapped = map[component];
    return mapped !== undefined && mapped.length > 0 ? mapped : '';
  }
  return '';
}

/** Deterministic canonical ordering for nodes and edges. */
function orderNodes(nodes: Iterable<string>): string[] {
  return [...new Set(nodes)].filter((node) => node.length > 0).sort(compareCasePaths);
}

/** Stable edge key; tabs cannot appear in service ids and keep the key readable in diagnostics. */
export function graphEdgeKey(edge: GraphEdge): string {
  return `${edge.source}\t${edge.target}`;
}

function orderEdges(edges: Iterable<GraphEdge>): GraphEdge[] {
  const seen = new Map<string, GraphEdge>();
  // Callers filter malformed and self edges; this pass only dedupes and orders what survives.
  for (const edge of edges) {
    const key = graphEdgeKey(edge);
    if (!seen.has(key)) seen.set(key, edge);
  }
  return [...seen.values()].sort(
    (a, b) => compareCasePaths(a.source, b.source) || compareCasePaths(a.target, b.target),
  );
}

/**
 * Project a raw PAVE causal graph onto its service-level nodes and edges.
 *
 * Component-level edges inside one service collapse to self loops and are dropped; an edge whose endpoint cannot
 * be placed is dropped rather than guessed. Node ids from `nodes` that are not endpoints are kept, because a root
 * or alarm can be isolated in the projected graph.
 */
export function projectCausalGraph(document: RawGraphDocument): ServiceGraph {
  const map = document.component_to_service ?? {};
  const nodes: string[] = [];
  for (const record of document.nodes ?? []) {
    if (typeof record.component !== 'string') continue;
    const service = projectComponent(record.component, map);
    if (service.length > 0) nodes.push(service);
  }
  const edges: GraphEdge[] = [];
  for (const record of document.edges ?? []) {
    if (typeof record.source !== 'string' || typeof record.target !== 'string') continue;
    const source = projectComponent(record.source, map);
    const target = projectComponent(record.target, map);
    if (source.length === 0 || target.length === 0 || source === target) continue;
    edges.push({ source, target });
    nodes.push(source, target);
  }
  return { nodes: orderNodes(nodes), edges: orderEdges(edges) };
}

/**
 * Parse a case's raw `traceEdges` array into validated call edges.
 *
 * A malformed entry (not a two-string tuple, empty id or self call) is skipped rather than crashing the run; the
 * observation of how many were kept is visible in the predicted graph size. Callers that need stricter input
 * validate before calling.
 */
export function parseTraceEdges(raw: unknown): CallEdge[] {
  if (!Array.isArray(raw)) return [];
  const out: CallEdge[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const caller: unknown = entry[0];
    const callee: unknown = entry[1];
    if (typeof caller !== 'string' || typeof callee !== 'string') continue;
    if (caller.length === 0 || callee.length === 0 || caller === callee) continue;
    out.push({ caller, callee });
  }
  return out;
}

/**
 * Build the deterministic predicted causal graph from the published ranking and the case's call edges.
 *
 * Root = rank-1 service. Every call edge whose CALLEE is the root becomes a propagation edge root -> caller
 * (callee -> caller). An empty ranking predicts the empty graph; a root with no callers is one isolated node.
 */
export function predictCausalGraph(
  ranked: readonly string[],
  callEdges: readonly CallEdge[],
): ServiceGraph {
  const root = ranked[0];
  if (root === undefined || root.length === 0) return { nodes: [], edges: [] };
  const edges: GraphEdge[] = [];
  const nodes: string[] = [root];
  for (const edge of callEdges) {
    if (edge.caller.length === 0 || edge.callee.length === 0 || edge.caller === edge.callee)
      continue;
    if (edge.callee !== root) continue;
    edges.push({ source: root, target: edge.caller });
    nodes.push(edge.caller);
  }
  return { nodes: orderNodes(nodes), edges: orderEdges(edges) };
}

/**
 * Exact-match F1 between two sets represented as arrays of canonical keys.
 *
 * Both empty is agreement (1): the two sides assert the same absence. One empty is 0.
 */
export function exactMatchF1(predicted: readonly string[], gold: readonly string[]): number {
  if (predicted.length === 0 && gold.length === 0) return 1;
  if (predicted.length === 0 || gold.length === 0) return 0;
  const pred = new Set(predicted);
  const truth = new Set(gold);
  let hits = 0;
  for (const key of pred) if (truth.has(key)) hits += 1;
  if (hits === 0) return 0;
  const precision = hits / pred.size;
  const recall = hits / truth.size;
  return (2 * precision * recall) / (precision + recall);
}

function nodeKeys(graph: ServiceGraph): string[] {
  return [...graph.nodes];
}

function edgeKeys(graph: ServiceGraph): string[] {
  return graph.edges.map(graphEdgeKey);
}

/** Mean of a non-empty list; zero for an empty list (no cases is no measured score). */
function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** One case's paired readings, computed once so the corpus and subset means share the same arithmetic. */
interface ScoredGraphCase {
  readonly population: OpsLitePopulation | 'other';
  readonly nodeF1: number;
  readonly edgeF1: number;
}

/**
 * Score every joined case, returning corpus and per-population macro Node F1 / Edge F1.
 */
export function scoreGraphCases(cases: readonly GraphScoreCase[]): OpsLiteGraphScore {
  const scored: ScoredGraphCase[] = [];
  let emptyGoldEdges = 0;
  let emptyGoldGraphs = 0;
  let emptyRanking = 0;
  for (const row of cases) {
    const gold = projectCausalGraph(row.gt);
    if (gold.nodes.length === 0) emptyGoldGraphs += 1;
    else if (gold.edges.length === 0) emptyGoldEdges += 1;
    if (row.ranked.length === 0) emptyRanking += 1;
    const predicted = predictCausalGraph(row.ranked, row.callEdges);
    scored.push({
      population: opsLitePopulation(row.datapack),
      nodeF1: exactMatchF1(nodeKeys(predicted), nodeKeys(gold)),
      edgeF1: exactMatchF1(edgeKeys(predicted), edgeKeys(gold)),
    });
  }
  const order: readonly (OpsLitePopulation | 'other')[] = ['batch', 'hs', 'ts', 'otel', 'other'];
  const subsets: OpsLiteGraphSubset[] = [];
  for (const population of order) {
    const group = scored.filter((entry) => entry.population === population);
    if (group.length === 0) continue;
    subsets.push({
      population,
      cases: group.length,
      nodeF1: mean(group.map((entry) => entry.nodeF1)),
      edgeF1: mean(group.map((entry) => entry.edgeF1)),
    });
  }
  return {
    cases: scored.length,
    nodeF1: mean(scored.map((entry) => entry.nodeF1)),
    edgeF1: mean(scored.map((entry) => entry.edgeF1)),
    emptyGoldEdges,
    emptyGoldGraphs,
    emptyRanking,
    subsets,
  };
}

/** Percent with one decimal, matching the OPS-Lite measurement format. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render the graph readings for the console, in the same shape as the other OPS-Lite readers. */
export function formatGraphScore(score: OpsLiteGraphScore): string {
  const lines = [
    `OPS-Lite process graph: ${score.cases} cases`,
    `  Node F1 ${percent(score.nodeF1)}  Edge F1 ${percent(score.edgeF1)}`,
    `  empty-gold-edge cases ${score.emptyGoldEdges}  empty-gold-graph cases ${score.emptyGoldGraphs}  empty ranking ${score.emptyRanking}`,
  ];
  for (const subset of score.subsets) {
    lines.push(
      `  ${subset.population.padEnd(5)} ${String(subset.cases).padStart(3)}  Node F1 ${percent(subset.nodeF1)}  Edge F1 ${percent(subset.edgeF1)}`,
    );
  }
  return lines.join('\n');
}
