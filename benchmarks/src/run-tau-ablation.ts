/**
 * τ-channel ablation runner — does the Deng-Yu source+propagation decay move the ranking?
 *
 * Runs the REAL `TreeRCAEngine` twice over the same tree — once with `useTauDecay: true` (shipped),
 * once with `false` — and compares the two rankings with `rankDelta`. Two populations are measured
 * and never conflated:
 *   - a REAL latency scale (tens to hundreds of ms, the scale τ=1000 was designed for), where the
 *     switch is expected to be live;
 *   - a NORMALISED scale (p99Latency=1, as the benchmark topology builders emit), where exp(-1/1000)
 *     ≈ 0.999 and the term is effectively inert.
 * The report refuses to credit the benchmark with any accuracy the switch did not actually produce.
 *
 * This module performs no IO at import time; `buildTauCases` is pure and testable, and `main` is the
 * only side-effecting entry point.
 *
 * @module benchmarks/run-tau-ablation
 */

import type {
  CallEdge,
  PrunedTree,
  RootCauseResult,
  ServiceId,
  TreeNodeScore,
} from '../../src/core/index.js';
import { TreeRCAEngine, rankDelta } from '../../src/tree/index.js';
import {
  aggregateTauAblation,
  formatTauAblationReport,
  type TauCaseRow,
} from './tau-ablation-report.js';

/** A fixed, reproducible case: parent R, children A (short link) and B (long link), competitor C. */
interface TauCase {
  readonly name: string;
  readonly latencyA: number;
  readonly latencyB: number;
}

/** The populations: a real-ms scale where τ is designed to act, and the benchmark's normalised scale. */
export const DEFAULT_TAU_CASES: readonly TauCase[] = [
  { name: 'link-900ms', latencyA: 10, latencyB: 900 },
  { name: 'link-200ms', latencyA: 10, latencyB: 200 },
  { name: 'link-1ms-normalised', latencyA: 1, latencyB: 1 },
];

function edge(from: string, to: string, p99Latency: number): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency, errorRate: 0.01 };
}

function scoredNode(id: string, anomaly: number): TreeNodeScore {
  return {
    nodeId: id,
    anomalyScore: anomaly,
    childPropagationScore: 0,
    totalScore: anomaly,
    depth: 0,
  };
}

/**
 * Run one case through both engine configurations and return its row. Pure over its inputs.
 *
 * The tree's own anomalyScores come from the graph builder; the engine only re-weights propagation.
 * Keeping the same scores/weights/edges for both arms is what makes the comparison a τ ablation
 * rather than two different runs.
 */
export function runOneTauCase(kase: TauCase): TauCaseRow {
  const edges = [edge('R', 'A', kase.latencyA), edge('R', 'B', kase.latencyB)];
  const nodes = new Map<ServiceId, TreeNodeScore>([
    ['R', scoredNode('R', 0.5)],
    ['A', scoredNode('A', 0.21)],
    ['B', scoredNode('B', 0.2)],
    ['C', scoredNode('C', 0.63)],
  ]);
  const tree: PrunedTree = {
    nodes,
    edges,
    rootCauseScores: new Map(),
    prunedEdges: [],
    cyclesPruned: 0,
    contributionRemoved: 0,
  };
  const scores: ReadonlyMap<ServiceId, number> = new Map([
    ['R', 0.5],
    ['A', 0.21],
    ['B', 0.2],
    ['C', 0.63],
  ]);
  const weights = Float64Array.from([1, 1]);

  const withTau: RootCauseResult[] = new TreeRCAEngine().analyze(tree, scores, weights, edges, 4);
  const withoutTau: RootCauseResult[] = new TreeRCAEngine({ useTauDecay: false }).analyze(
    tree,
    scores,
    weights,
    edges,
    4,
  );
  const delta = rankDelta(withTau, withoutTau);
  return {
    name: kase.name,
    top1Changed: delta.top1Changed,
    changedPositions: delta.changedPositions,
    latencyScale: Math.max(kase.latencyA, kase.latencyB),
  };
}

/** Build the aggregated report from the default (or supplied) case population. */
export function buildTauAblationReport(cases: readonly TauCase[] = DEFAULT_TAU_CASES): string {
  const rows = cases.map(runOneTauCase);
  return formatTauAblationReport(aggregateTauAblation(rows));
}

/** CLI entry point. */
export function main(): void {
  process.stdout.write(`${buildTauAblationReport()}\n`);
}

main();
