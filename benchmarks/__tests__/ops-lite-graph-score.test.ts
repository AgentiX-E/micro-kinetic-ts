/**
 * Tests for the OpenRCA 2.0 process-layer graph readings (Node F1 / Edge F1).
 *
 * The RED readings pinned here are the ones a ranking-only engine can get wrong silently:
 *   - an empty ranking must predict the empty graph, never a stale or default node;
 *   - a call edge is reversed to callee -> caller, matching the verified propagation direction;
 *   - self loops and unplaceable components must drop out before both F1s are computed;
 *   - both-empty exact match is agreement, one-empty is a miss, and every defect is counted.
 */

import { describe, expect, it } from 'vitest';

import {
  exactMatchF1,
  formatGraphScore,
  graphEdgeKey,
  parseTraceEdges,
  predictCausalGraph,
  projectCausalGraph,
  projectComponent,
  scoreGraphCases,
  type GraphScoreCase,
  type RawGraphDocument,
} from '../src/ops-lite-graph-score.js';

function caseRow(over: Partial<GraphScoreCase> = {}): GraphScoreCase {
  return {
    datapack: 'batch-AAA',
    ranked: ['profile', 'frontend'],
    callEdges: [
      { caller: 'frontend', callee: 'profile' },
      { caller: 'search', callee: 'profile' },
    ],
    gt: {
      nodes: [
        { component: 'service|profile' },
        { component: 'span|frontend::profile.Get' },
        { component: 'span|search::profile.Get' },
      ],
      edges: [
        { source: 'service|profile', target: 'span|frontend::profile.Get' },
        { source: 'service|profile', target: 'span|search::profile.Get' },
      ],
      component_to_service: {
        'service|profile': 'profile',
        'span|frontend::profile.Get': 'frontend',
        'span|search::profile.Get': 'search',
      },
    },
    ...over,
  };
}

describe('projectComponent', () => {
  it('projects each PAVE component grammar and refuses unknown shapes', () => {
    const map = {
      'span|frontend::HTTP /hotels': 'frontend',
      'container|hotel-reserv-geo': 'geo',
      'span|empty-target': '',
    };
    expect(projectComponent('service|profile', map)).toBe('profile');
    expect(projectComponent('span|frontend::HTTP /hotels', map)).toBe('frontend');
    expect(projectComponent('span|search::search.Search/Nearby', map)).toBe('search');
    expect(projectComponent('span|bare', map)).toBe('bare');
    expect(projectComponent('container|hotel-reserv-geo', map)).toBe('geo');
    expect(projectComponent('container|unmapped', map)).toBe('');
    expect(projectComponent('span|empty-target', map)).toBe('empty-target');
    expect(projectComponent('span|', map)).toBe('');
    expect(projectComponent('node|host-1', map)).toBe('');
  });
});

describe('projectCausalGraph', () => {
  it('projects nodes and edges, drops malformed/self/unplaceable edges, dedupes and orders', () => {
    const graph = projectCausalGraph({
      nodes: [
        { component: 'service|profile' },
        { component: 'service|profile' },
        { component: 'unknown|x' },
        { component: 42 as unknown as string },
      ],
      edges: [
        { source: 'service|profile', target: 'span|frontend::A' },
        { source: 'service|profile', target: 'span|frontend::A' },
        { source: 'service|profile', target: 'service|profile' },
        { source: 'span|frontend::A', target: 'span|search::B' },
        { source: 'service|profile', target: 'container|missing' },
        { source: 1 as unknown as string, target: 'service|profile' },
        { source: 'service|profile', target: 2 as unknown as string },
        { source: 'service|isolated', target: 'service|isolated' },
      ],
      component_to_service: {
        'span|frontend::A': 'frontend',
        'span|search::B': 'search',
      },
    });
    expect(graph.nodes).toEqual(['frontend', 'profile', 'search']);
    expect(graph.edges).toEqual([
      { source: 'frontend', target: 'search' },
      { source: 'profile', target: 'frontend' },
    ]);
  });

  it('handles an empty document and missing maps', () => {
    expect(projectCausalGraph({})).toEqual({ nodes: [], edges: [] });
    expect(projectCausalGraph({ nodes: [{ component: 'service|a' }] })).toEqual({
      nodes: ['a'],
      edges: [],
    });
  });
});

describe('parseTraceEdges', () => {
  it('keeps only two-string, non-empty, non-self call edges', () => {
    expect(parseTraceEdges(undefined)).toEqual([]);
    expect(parseTraceEdges({ not: 'an array' })).toEqual([]);
    expect(
      parseTraceEdges([
        ['frontend', 'profile'],
        ['frontend'],
        'nope',
        [1, 'profile'],
        ['frontend', 2],
        ['', 'profile'],
        ['frontend', ''],
        ['profile', 'profile'],
        ['search', 'db'],
      ]),
    ).toEqual([
      { caller: 'frontend', callee: 'profile' },
      { caller: 'search', callee: 'db' },
    ]);
  });
});

describe('predictCausalGraph', () => {
  it('orients call edges incident to the rank-1 root as callee -> caller', () => {
    const graph = predictCausalGraph(
      ['profile', 'frontend', 'search'],
      [
        { caller: 'frontend', callee: 'profile' },
        { caller: 'search', callee: 'profile' },
        { caller: 'profile', callee: 'db' },
      ],
    );
    expect(graph.nodes).toEqual(['frontend', 'profile', 'search']);
    expect(graph.edges).toEqual([
      { source: 'profile', target: 'frontend' },
      { source: 'profile', target: 'search' },
    ]);
  });

  it('returns the empty graph for an empty ranking and an isolated node without callers', () => {
    expect(predictCausalGraph([], [{ caller: 'a', callee: 'b' }])).toEqual({
      nodes: [],
      edges: [],
    });
    expect(predictCausalGraph([''], [])).toEqual({ nodes: [], edges: [] });
    expect(predictCausalGraph(['root'], [])).toEqual({ nodes: ['root'], edges: [] });
  });

  it('skips malformed call edges and dedupes repeated callers', () => {
    const graph = predictCausalGraph(
      ['root'],
      [
        { caller: '', callee: 'root' },
        { caller: 'root', callee: '' },
        { caller: 'root', callee: 'root' },
        { caller: 'caller', callee: 'root' },
        { caller: 'caller', callee: 'root' },
      ],
    );
    expect(graph.nodes).toEqual(['caller', 'root']);
    expect(graph.edges).toEqual([{ source: 'root', target: 'caller' }]);
  });
});

describe('exactMatchF1', () => {
  it('scores exact matches with both-empty agreement and one-empty miss', () => {
    expect(exactMatchF1([], [])).toBe(1);
    expect(exactMatchF1([], ['a'])).toBe(0);
    expect(exactMatchF1(['a'], [])).toBe(0);
    expect(exactMatchF1(['a', 'b'], ['c', 'd'])).toBe(0);
    expect(exactMatchF1(['a'], ['a'])).toBe(1);
    expect(exactMatchF1(['a', 'b'], ['b'])).toBeCloseTo(0.6666667, 6);
    expect(exactMatchF1(['a'], ['a', 'b'])).toBeCloseTo(0.6666667, 6);
    expect(graphEdgeKey({ source: 'a', target: 'b' })).toBe('a\tb');
  });
});

describe('scoreGraphCases', () => {
  it('scores per population, counts defects, and skips graphs with no placeable root', () => {
    const score = scoreGraphCases([
      caseRow(),
      caseRow({
        datapack: 'hs0-1',
        ranked: [],
        callEdges: [],
      }),
      caseRow({
        datapack: 'ts0-1',
        gt: {
          nodes: [{ component: 'service|a' }],
          edges: [{ source: 'service|a', target: 'service|a' }],
        },
      }),
      caseRow({
        datapack: 'otel-1',
        ranked: ['profile'],
        callEdges: [],
        gt: {
          nodes: [{ component: 'service|profile' }],
          edges: [{ source: 'service|profile', target: 'span|frontend::A' }],
          component_to_service: { 'span|frontend::A': 'frontend' },
        },
      }),
      caseRow({
        datapack: 'other-1',
        gt: { nodes: [{ component: 'node|x' }] },
      }),
    ]);
    expect(score.cases).toBe(5);
    expect(score.emptyGoldGraphs).toBe(1);
    expect(score.emptyGoldEdges).toBe(1);
    expect(score.emptyRanking).toBe(1);
    expect(score.nodeF1).toBeCloseTo((1 + 0 + 0 + 2 / 3 + 0) / 5, 6);
    expect(score.edgeF1).toBeCloseTo((1 + 0 + 0 + 0 + 0) / 5, 6);
    expect(score.subsets).toEqual([
      { population: 'batch', cases: 1, nodeF1: 1, edgeF1: 1 },
      { population: 'hs', cases: 1, nodeF1: 0, edgeF1: 0 },
      { population: 'ts', cases: 1, nodeF1: 0, edgeF1: 0 },
      { population: 'otel', cases: 1, nodeF1: 2 / 3, edgeF1: 0 },
      { population: 'other', cases: 1, nodeF1: 0, edgeF1: 0 },
    ]);
  });

  it('returns zero means for an empty population and renders the table', () => {
    const score = scoreGraphCases([]);
    expect(score).toEqual({
      cases: 0,
      nodeF1: 0,
      edgeF1: 0,
      emptyGoldEdges: 0,
      emptyGoldGraphs: 0,
      emptyRanking: 0,
      subsets: [],
    });
    const text = formatGraphScore(scoreGraphCases([caseRow()]));
    expect(text).toContain('OPS-Lite process graph: 1 cases');
    expect(text).toContain('Node F1 100.0%  Edge F1 100.0%');
    expect(text).toContain('empty-gold-edge cases 0  empty-gold-graph cases 0  empty ranking 0');
    expect(text).toContain('batch   1  Node F1 100.0%  Edge F1 100.0%');
  });

  it('counts graph documents whose nodes are all unplaceable as empty gold graphs', () => {
    const score = scoreGraphCases([
      caseRow({ gt: { nodes: [{ component: 'unknown|x' }] } satisfies RawGraphDocument }),
    ]);
    expect(score.cases).toBe(1);
    expect(score.emptyGoldGraphs).toBe(1);
    expect(score.nodeF1).toBe(0);
    expect(score.edgeF1).toBe(0);
  });
});
