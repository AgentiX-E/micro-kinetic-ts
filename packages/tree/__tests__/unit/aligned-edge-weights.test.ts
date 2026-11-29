/**
 * Regression fence for the propagation-weight misalignment defect.
 *
 * `propagationWeights` is indexed by the FULL call-graph edge order. `pruneCycles`
 * removes edges and hands the survivors to `performTreeRCA`, which used to read
 * `propagationWeights[i]` by the SURVIVOR's position — so after a prune, edge i
 * carried a DIFFERENT edge's weight. That poisoned `childContrib` → `node.score`
 * → `confidence` / `severity` / `rca_score` evidence (the ranking itself uses
 * `finalScore` from ranking signals and was never affected).
 *
 * These tests pin the alignment BEFORE the fix exists, so the defect cannot be
 * reintroduced by a future refactor of the prune path.
 */
import type { CallEdge } from '@agentix-e/micro-kinetic-core';
import { alignedEdgeWeights } from '@agentix-e/micro-kinetic-tree';
import { describe, expect, it } from 'vitest';

function edge(from: string, to: string): CallEdge {
  return {
    from,
    to,
    type: 'REST',
    callRate: 100,
    p99Latency: 50,
    errorRate: 0.01,
  };
}

describe('alignedEdgeWeights', () => {
  it('returns the weights unchanged when no edge is pruned', () => {
    const edges = [edge('A', 'B'), edge('B', 'C'), edge('C', 'D')];
    const weights = new Float64Array([0.9, 0.5, 0.3]);
    const aligned = alignedEdgeWeights(edges, weights, new Set());
    expect(Array.from(aligned)).toEqual([0.9, 0.5, 0.3]);
  });

  it('keeps the weight of each survivor when the FIRST edge is pruned', () => {
    // The defect: old code read propagationWeights[0] (=0.9) for survivor B→C,
    // whose true weight is 0.5. Correct alignment returns [0.5, 0.3].
    const edges = [edge('A', 'B'), edge('B', 'C'), edge('C', 'D')];
    const weights = new Float64Array([0.9, 0.5, 0.3]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['A→B']));
    expect(Array.from(aligned)).toEqual([0.5, 0.3]);
  });

  it('keeps the weight of each survivor when a MIDDLE edge is pruned', () => {
    const edges = [edge('A', 'B'), edge('B', 'C'), edge('C', 'D')];
    const weights = new Float64Array([0.9, 0.5, 0.3]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['B→C']));
    expect(Array.from(aligned)).toEqual([0.9, 0.3]);
  });

  it('keeps the weight of each survivor when the LAST edge is pruned', () => {
    const edges = [edge('A', 'B'), edge('B', 'C'), edge('C', 'D')];
    const weights = new Float64Array([0.9, 0.5, 0.3]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['C→D']));
    expect(Array.from(aligned)).toEqual([0.9, 0.5]);
  });

  it('returns an empty array when every edge is pruned', () => {
    const edges = [edge('A', 'B'), edge('B', 'C')];
    const weights = new Float64Array([0.9, 0.5]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['A→B', 'B→C']));
    expect(aligned.length).toBe(0);
  });

  it('drops duplicate-key edges together, matching pruneCycles key-based filtering', () => {
    // pruneCycles filters by `${from}→${to}` key; duplicate edges share the key
    // and are removed together. Alignment must use the same rule, not identity.
    const edges = [edge('A', 'B'), edge('A', 'B'), edge('B', 'C')];
    const weights = new Float64Array([0.9, 0.7, 0.5]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['A→B']));
    expect(Array.from(aligned)).toEqual([0.5]);
  });

  it('ignores prune keys that match no edge', () => {
    const edges = [edge('A', 'B'), edge('B', 'C')];
    const weights = new Float64Array([0.9, 0.5]);
    const aligned = alignedEdgeWeights(edges, weights, new Set(['Z→Y']));
    expect(Array.from(aligned)).toEqual([0.9, 0.5]);
  });

  it('throws when the weight count does not match the edge count', () => {
    const edges = [edge('A', 'B'), edge('B', 'C')];
    const weights = new Float64Array([0.9]);
    expect(() => alignedEdgeWeights(edges, weights, new Set())).toThrow();
  });

  it('throws on an empty edge set', () => {
    expect(() => alignedEdgeWeights([], new Float64Array(0), new Set())).toThrow();
  });

  it('returns a fresh array, not a view that aliases the source weights', () => {
    const edges = [edge('A', 'B'), edge('B', 'C')];
    const weights = new Float64Array([0.9, 0.5]);
    const aligned = alignedEdgeWeights(edges, weights, new Set());
    aligned[0] = 0.1;
    expect(weights[0]).toBe(0.9);
  });
});
