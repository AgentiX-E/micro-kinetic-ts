/**
 * Tests for the tau-channel ablation switch on TreeRCAEngine and the ranking delta helper.
 *
 * The switch is a real production control: with tau decay on (shipped) latency attenuates child
 * contributions; with it off the engine ranks on topology/weights alone. A case is constructed where
 * the two disagree on Top-1 so the switch is proven to reach the ranking, not merely parse.
 */
import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  FaultType,
  PrunedTree,
  RootCauseResult,
  ServiceId,
  TreeNodeScore,
} from '../../../core/index.js';
import { TreeRCAEngine } from '../../index.js';
import { rankDelta } from '../../rca/tau-ablation.js';

function makeEdge(from: string, to: string, p99Latency: number): CallEdge {
  return {
    from,
    to,
    type: 'REST',
    callRate: 100,
    p99Latency,
    errorRate: 0.01,
  };
}

function node(id: string, anomaly: number): TreeNodeScore {
  return {
    nodeId: id,
    anomalyScore: anomaly,
    childPropagationScore: 0,
    totalScore: anomaly,
    depth: 0,
  };
}

/**
 * R is the parent of A (short link) and B (long link); C is an isolated competitor.
 * With tau on, R's two children attenuate unequally and R scores 0.6156 < C 0.63 -> C wins.
 * With tau off, both children pass at full weight and R scores 0.664 > C -> R wins.
 */
function latencySensitiveTree(): {
  tree: PrunedTree;
  scores: ReadonlyMap<ServiceId, number>;
  weights: Float64Array;
  edges: readonly CallEdge[];
} {
  const edges = [makeEdge('R', 'A', 10), makeEdge('R', 'B', 900)];
  const nodes = new Map<string, TreeNodeScore>([
    ['R', node('R', 0.5)],
    ['A', node('A', 0.21)],
    ['B', node('B', 0.2)],
    ['C', node('C', 0.63)],
  ]);
  return {
    tree: {
      nodes,
      edges,
      rootCauseScores: new Map(),
      prunedEdges: [],
      cyclesPruned: 0,
      contributionRemoved: 0,
    },
    scores: new Map([
      ['R', 0.5],
      ['A', 0.21],
      ['B', 0.2],
      ['C', 0.63],
    ]),
    weights: Float64Array.from([1, 1]),
    edges,
  };
}

function result(serviceId: string, rank: number): RootCauseResult {
  const faultType: FaultType = {
    category: 'UNKNOWN',
    subType: 'test',
    severity: 'warning',
  };
  return {
    serviceId,
    faultType,
    confidence: 1 - rank / 100,
    rank,
    evidenceMetrics: [],
    propagationDepth: 0,
    propagationErrorBound: 0,
    viaTreeSearch: true,
  };
}

describe('TreeRCAEngine useTauDecay switch', () => {
  it('ships tau decay ON by default and produces the recorded ranking', () => {
    const { tree, scores, weights, edges } = latencySensitiveTree();
    const engine = new TreeRCAEngine();
    const ranked = engine.analyze(tree, scores, weights, edges, 4);
    expect(ranked[0]!.serviceId).toBe('C');
  });

  it('ranks on topology and weights alone when tau decay is off', () => {
    const { tree, scores, weights, edges } = latencySensitiveTree();
    const engine = new TreeRCAEngine({ useTauDecay: false });
    const ranked = engine.analyze(tree, scores, weights, edges, 4);
    expect(ranked[0]!.serviceId).toBe('R');
  });

  it('accepts an explicit useTauDecay: true (identical to default)', () => {
    const { tree, scores, weights, edges } = latencySensitiveTree();
    const on = new TreeRCAEngine({ useTauDecay: true }).analyze(tree, scores, weights, edges, 4);
    const def = new TreeRCAEngine().analyze(tree, scores, weights, edges, 4);
    expect(on.map((r) => r.serviceId)).toEqual(def.map((r) => r.serviceId));
  });

  it('strips an explicit undefined useTauDecay back to the default', () => {
    const { tree, scores, weights, edges } = latencySensitiveTree();
    const engine = new TreeRCAEngine({ useTauDecay: undefined });
    expect(engine.analyze(tree, scores, weights, edges, 4)[0]!.serviceId).toBe('C');
  });

  it('leaves a fully synchronous tree unchanged by the switch', () => {
    const edges = [makeEdge('R', 'A', 0), makeEdge('R', 'B', 0)];
    const nodes = new Map<string, TreeNodeScore>([
      ['R', node('R', 0.5)],
      ['A', node('A', 0.21)],
      ['B', node('B', 0.2)],
    ]);
    const tree: PrunedTree = {
      nodes,
      edges,
      rootCauseScores: new Map(),
      prunedEdges: [],
      cyclesPruned: 0,
      contributionRemoved: 0,
    };
    const scores = new Map([
      ['R', 0.5],
      ['A', 0.21],
      ['B', 0.2],
    ]);
    const weights = Float64Array.from([1, 1]);
    const on = new TreeRCAEngine().analyze(tree, scores, weights, edges, 3);
    const off = new TreeRCAEngine({ useTauDecay: false }).analyze(tree, scores, weights, edges, 3);
    expect(off.map((r) => r.serviceId)).toEqual(on.map((r) => r.serviceId));
  });
});

describe('rankDelta', () => {
  it('reports undefined Top-1 for empty rankings and no change', () => {
    const d = rankDelta([], []);
    expect(d.top1With).toBeUndefined();
    expect(d.top1Without).toBeUndefined();
    expect(d.top1Changed).toBe(false);
    expect(d.changedPositions).toBe(0);
    expect(d.enteredTopK).toEqual([]);
    expect(d.leftTopK).toEqual([]);
  });

  it('reports no change for identical rankings', () => {
    const withTau = [result('R', 1), result('C', 2)];
    const d = rankDelta(
      withTau,
      withTau.map((r) => ({ ...r })),
    );
    expect(d.top1Changed).toBe(false);
    expect(d.changedPositions).toBe(0);
    expect(d.enteredTopK).toEqual([]);
    expect(d.leftTopK).toEqual([]);
  });

  it('detects a Top-1 reversal and the members that entered/left the top K', () => {
    const withTau = [result('C', 1), result('R', 2), result('A', 3)];
    const withoutTau = [result('R', 1), result('C', 2), result('B', 3)];
    const d = rankDelta(withTau, withoutTau);
    expect(d.top1With).toBe('C');
    expect(d.top1Without).toBe('R');
    expect(d.top1Changed).toBe(true);
    expect(d.changedPositions).toBe(3);
    expect(d.enteredTopK).toEqual(['A']);
    expect(d.leftTopK).toEqual(['B']);
  });

  it('counts a position that differs only because one side is shorter', () => {
    const shortWith = rankDelta([result('R', 1)], [result('R', 1), result('C', 2)]);
    expect(shortWith.changedPositions).toBe(1);
    expect(shortWith.top1Changed).toBe(false);

    const shortWithout = rankDelta([result('R', 1), result('C', 2)], [result('R', 1)]);
    expect(shortWithout.changedPositions).toBe(1);
    expect(shortWithout.top1Changed).toBe(false);
  });

  it('compares services by position, not by the rank field', () => {
    // Same services in the same order but with stale rank labels: no positional change.
    const d = rankDelta([result('R', 1), result('C', 2)], [result('R', 9), result('C', 8)]);
    expect(d.changedPositions).toBe(0);
    expect(d.enteredTopK).toEqual([]);
    expect(d.leftTopK).toEqual([]);
  });
});
