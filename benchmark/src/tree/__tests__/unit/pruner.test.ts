import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  MetricMap,
  RankingWeights,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import {
  ANOMALY_NORMALIZE_NODE_THRESHOLD,
  classifyTermZero,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_FANOUT_LATENCY_WEIGHT,
  DEFAULT_FILESYSTEM_RISE_WEIGHT,
  DEFAULT_INGRESS_ABORT_WEIGHT,
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_LOG_TRANSFER_WEIGHT,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POD_STATE_WEIGHT,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_PRISM_POOLING,
  DEFAULT_SELF_ANOMALY_WEIGHT,
  DEFAULT_SELF_TIME_SCOPE,
  DEFAULT_STABILITY_SCOPE,
  DEFAULT_STABILITY_WEIGHT,
  DEFAULT_TEMPORAL_WEIGHT,
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_DISCOUNT,
  DEFAULT_TOPO_DISCOUNT_GATE,
  DEFAULT_TREE_PRUNER_OPTIONS,
  isPrismPooling,
  isSelfTimeScope,
  isStabilityScope,
  LAT_CREDIT_CONVEX_EXPONENT,
  LOG_SATURATION_COUNT,
  ONSET_SHAPES,
  POOL_METRIC_PREFIX,
  PRISM_POOLINGS,
  sumScoreTerms,
  toRankingWeights,
  TreePruner,
} from '../../index.js';

function makeNode(id: string): ServiceNode {
  return {
    id,
    name: id,
    namespace: 'default',
    labels: {},
  };
}

function makeEdge(from: string, to: string): CallEdge {
  return {
    from,
    to,
    type: 'REST',
    callRate: 100,
    p99Latency: 50,
    errorRate: 0.01,
  };
}

function makeCallGraph(
  nodeIds: string[],
  edgePairs: [string, string][],
  systemLoad = 0.3,
): ServiceCallGraph {
  const nodes = new Map<string, ServiceNode>();
  for (const id of nodeIds) {
    nodes.set(id, makeNode(id));
  }
  const edges = edgePairs.map(([f, t]) => makeEdge(f, t));
  return { nodes, edges, systemLoad };
}

function makeTimeSeries(label: string, values: number[]): TimeSeries {
  const timestamps = values.map((_, i) => i * 60000);
  return { label, timestamps, values: new Float64Array(values), unit: 'count' };
}

function makeMetrics(nodeData: Record<string, number[]>): MetricMap {
  const map = new Map<string, readonly TimeSeries[]>();
  for (const [nodeId, vals] of Object.entries(nodeData)) {
    map.set(nodeId, [makeTimeSeries('cpu_usage', vals)]);
  }
  return map;
}

describe('TreePruner', () => {
  describe('constructor', () => {
    it('creates with default options', () => {
      const pruner = new TreePruner();
      expect(pruner.pruneEpsilon).toBe(0.001);
    });

    it('accepts custom pruneEpsilon', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.1 });
      expect(pruner.pruneEpsilon).toBe(0.1);
    });

    it('rejects invalid pruneEpsilon', () => {
      expect(() => new TreePruner({ pruneEpsilon: -0.1 })).toThrow();
      expect(() => new TreePruner({ pruneEpsilon: 1.5 })).toThrow();
    });

    it('rejects invalid criticalLoadThreshold', () => {
      expect(() => new TreePruner({ criticalLoadThreshold: -0.1 })).toThrow();
    });

    it('rejects invalid defaultTopK', () => {
      expect(() => new TreePruner({ defaultTopK: -1 })).toThrow();
    });
  });

  describe('buildFaultGraph', () => {
    it('builds graph with nodes and edges', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 10, 10, 10, 10],
        B: [10, 10, 10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.callGraph.edges.length).toBe(1); // MST preserves single-edge graphs
      expect(graph.callGraph.nodes.size).toBe(2);
      expect(graph.propagationWeights.length).toBe(1);
      expect(graph.anomalyScores.has('A')).toBe(true);
      expect(graph.anomalyScores.has('B')).toBe(true);
      expect(graph.pruneThreshold).toBeGreaterThan(0);
    });

    it('builds graph with high-anomaly scores producing high weights', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      // High anomaly values for both → high propagation weight via Pearson correlation
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 100],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const aScore = graph.anomalyScores.get('A') ?? 0;
      const bScore = graph.anomalyScores.get('B') ?? 0;
      expect(aScore).toBeGreaterThan(0.7);
      expect(bScore).toBeGreaterThan(0.7);
      // Pearson r=1.0 for identical metrics → weight ≥ 0.99
      expect(graph.propagationWeights[0]).toBeGreaterThanOrEqual(0.99);
    });

    it('detects cycles in cyclic graphs', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 10, 10],
        B: [10, 10, 10],
        C: [10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.detectedCycles.length).toBeGreaterThan(0);
      expect(graph.totalCycleContribution).toBeGreaterThanOrEqual(0);
    });

    it('has no cycles in DAG', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 10, 10],
        B: [10, 10, 10],
        C: [10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.detectedCycles.length).toBe(0);
      expect(graph.totalCycleContribution).toBe(0);
    });

    it('throws on empty call graph nodes', () => {
      const pruner = new TreePruner();
      const callGraph: ServiceCallGraph = {
        nodes: new Map(),
        edges: [],
        systemLoad: 0.3,
      };
      expect(() => pruner.buildFaultGraph(callGraph, new Map())).toThrow();
    });

    it('throws on call graph with no edges', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A'], []);
      const metrics = makeMetrics({ A: [10, 10] });
      expect(() => pruner.buildFaultGraph(callGraph, metrics)).toThrow();
    });

    it('throws on empty metrics', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      expect(() => pruner.buildFaultGraph(callGraph, new Map())).toThrow();
    });

    it('uses 2-hop decay when configured', () => {
      const pruner = new TreePruner({ useTwoHopDecay: true });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 100],
        C: [10, 11, 12, 10, 100],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Chronological tree eliminates cycles. The build succeeds.
      expect(graph.callGraph.edges.length).toBeGreaterThan(0);
    });
  });

  describe('analyze', () => {
    it('analyzes DAG and returns ranked results', () => {
      const pruner = new TreePruner({ defaultTopK: 5 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C', 'D'],
        [
          ['A', 'B'],
          ['A', 'C'],
          ['B', 'D'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
        C: [10, 10, 10, 10, 10],
        D: [10, 10, 10, 10, 80],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);
      expect(results.length).toBeLessThanOrEqual(3);
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) {
        expect(r.serviceId).toBeTruthy();
        expect(r.confidence).toBeGreaterThanOrEqual(0);
        expect(r.confidence).toBeLessThanOrEqual(1);
        expect(r.rank).toBeGreaterThanOrEqual(1);
      }
    });

    it("reports the graph's fault-TYPE hypothesis, keeping the descriptor's severity", () => {
      // Two questions, two answers, one object: the descriptor says how SEVERE the node is and
      // whether it is local or cascaded (`subType`), and the hypothesis says WHICH KIND of fault its
      // dominant metric names (`category`). Only the category is replaced — the benchmark scores that
      // as `TA`, and the descriptor's own vocabulary could never match a ground-truth label.
      const pruner = new TreePruner({ defaultTopK: 3 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 10, 10, 10, 10],
      });

      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);

      expect(graph.faultHypotheses?.get('A')?.category).toBe('CPU');
      expect(results[0]!.serviceId).toBe('A');
      expect(results[0]!.faultType.category).toBe('CPU');
      expect(results[0]!.faultType.subType).toContain('anomaly');
    });

    it('falls back to the severity descriptor when the graph carries no hypotheses', () => {
      // A graph built by another engine, or by an older one, has no hypotheses — and the fallback has
      // to be the descriptor rather than a default category, because a default would be a claim about
      // a series the engine never saw.
      const pruner = new TreePruner({ defaultTopK: 3 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 10, 10, 10, 10],
      });

      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze({ ...graph, faultHypotheses: undefined }, 3);

      // The descriptor's whole vocabulary, `UNKNOWN` included: the fallback's job is to answer with
      // what the ranking knows, not to invent a category the series never supported.
      expect(['CPU', 'MEMORY', 'CONNECTION_POOL', 'CODE_ERROR', 'UNKNOWN']).toContain(
        results[0]!.faultType.category,
      );
    });

    it('preserves topology edges and detects cycles for pruning', () => {
      const pruner = new TreePruner({ pruneEpsilon: 1.0, useTwoHopDecay: true });
      const callGraph = makeCallGraph(
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 100],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Topology-preserving: all original edges are kept.
      // pruneEpsilon=1.0 means no cycle is significant → pruneCycles handles them.
      expect(graph.callGraph.edges.length).toBe(2);
      expect(() => pruner.analyze(graph)).not.toThrow();
    });

    it('uses default topK when not provided', () => {
      const pruner = new TreePruner({ defaultTopK: 2 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph);
      expect(results.length).toBeLessThanOrEqual(2);
    });
  });

  describe('getCycleContributionBound', () => {
    it('computes bound below critical load', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.01, criticalLoadThreshold: 0.7 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']], 0.3);
      const metrics = makeMetrics({ A: [10, 10, 10], B: [10, 10, 10] });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const bound = pruner.getCycleContributionBound(graph);
      // bound = (0.3/0.7) * 0.01 * (1 + 0.3) ≈ 0.00557
      expect(bound).toBeGreaterThan(0);
      expect(bound).toBeLessThan(0.1);
    });

    it('computes bound above critical load', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.01, criticalLoadThreshold: 0.5 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']], 0.8);
      const metrics = makeMetrics({ A: [10, 10, 10], B: [10, 10, 10] });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const bound = pruner.getCycleContributionBound(graph);
      // above critical: load * eps * 2 = 0.8 * 0.01 * 2 = 0.016
      expect(bound).toBeGreaterThan(0);
    });

    it('returns 0 for zero-load graph', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']], 0);
      const metrics = makeMetrics({ A: [10, 10, 10], B: [10, 10, 10] });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const bound = pruner.getCycleContributionBound(graph);
      expect(bound).toBe(0);
    });
  });

  describe('pruneEpsilon getter', () => {
    it('returns configured epsilon', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.05 });
      expect(pruner.pruneEpsilon).toBeCloseTo(0.05);
    });
  });

  describe('analyze with default topK', () => {
    it('uses defaultTopK when topK is not provided', () => {
      const pruner = new TreePruner({ defaultTopK: 1 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph);
      expect(results.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('findEdgeWeight edge cases (internal)', () => {
    it('returns 0 for edges not in the original edge list', () => {
      const pruner = new TreePruner({ defaultTopK: 2 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
        C: [10, 11, 12, 10, 30],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 2);
      expect(results.length).toBeGreaterThan(0);
    });
  });

  describe('pruneCycles with provided cycles', () => {
    it('analyzes graph with non-significant cycles', () => {
      const pruner = new TreePruner({ pruneEpsilon: 1.0 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 100],
        C: [10, 11, 12, 10, 100],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);
      expect(results.length).toBeGreaterThan(0);
    });

    it('analyzes graph with significant cycles instead of throwing', () => {
      // Regression: analyze used to throw GraphCycleError when a cycle's
      // contribution exceeded pruneEpsilon, which returned "no prediction"
      // for dense real-world topologies (TrainTicket: 68 nodes, 267 edges).
      // Default pruneEpsilon (0.001) with a strong 3-node cycle makes the
      // cycle significant; analyze must now prune it and return results.
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 100],
        C: [10, 11, 12, 10, 100],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // The cycle A→B→C→A should be classified significant.
      expect(graph.detectedCycles.some((c) => c.significant)).toBe(true);
      // analyze prunes it and returns ranked results instead of throwing.
      const results = pruner.analyze(graph, 3);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.serviceId)).toBe(true);
    });

    it('handles a dangling edge (endpoint not in nodes) without crashing', () => {
      // Regression: the semantic topology enhancer could emit edges whose
      // endpoint is a YAML alias absent from the case's service set. Those
      // dangling edges crashed performTreeRCA ("Cannot read properties of
      // undefined (reading 'every')"). The engine must skip dangling parents
      // instead of throwing.
      const pruner = new TreePruner();
      // 'X' is an edge endpoint that is NOT a node.
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['X', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
        C: [10, 11, 12, 10, 30],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.serviceId)).toBe(true);
    });
  });

  describe('buildFaultGraph with partial metrics', () => {
    it('handles services not present in metrics map (undefined metrics)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = new Map<string, readonly TimeSeries[]>();
      metrics.set('A', [makeTimeSeries('cpu', [10, 11, 12, 10, 100])]);
      // B not in metrics
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.anomalyScores.get('B')).toBe(0);
      expect(graph.anomalyScores.get('A')).toBeGreaterThan(0);
    });

    it('handles service with empty metrics array', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = new Map<string, readonly TimeSeries[]>();
      metrics.set('A', [makeTimeSeries('cpu', [10, 11, 12, 10, 100])]);
      metrics.set('B', []);
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.anomalyScores.get('B')).toBe(0);
    });

    it('handles time series with empty values', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = new Map<string, readonly TimeSeries[]>();
      metrics.set('A', [makeTimeSeries('cpu', [10, 11, 12, 10, 100])]);
      metrics.set('B', [makeTimeSeries('cpu', [])]);
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.anomalyScores.get('B')).toBe(0);
    });

    it('handles metrics with all negative values (mean <= 0)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = new Map<string, readonly TimeSeries[]>();
      metrics.set('A', [makeTimeSeries('cpu', [10, 11, 12, 10, 100])]);
      metrics.set('B', [makeTimeSeries('cpu', [-10, -10, -10])]);
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.anomalyScores.get('B')).toBe(0);
    });
  });

  describe('buildFaultGraph with correlation weight branches', () => {
    it('computes medium correlation weight (scores >= 0.5)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 60],
        B: [10, 11, 12, 10, 60],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.propagationWeights[0]).toBeGreaterThanOrEqual(0.4);
    });

    it('computes low score correlation weight (one score >= 0.3)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 10, 10, 10, 35],
        B: [10, 10, 10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // A has a mild spike but B is completely flat — weak propagation evidence.
      // With data-adaptive anomaly similarity, the edge weight is low but non-zero.
      // The velocity tier (MAD-based) may activate since A has 5 data points.
      expect(graph.propagationWeights[0]).toBeGreaterThan(0);
    });

    it('computes default low correlation weight (both low scores)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 10, 10, 10, 10],
        B: [10, 10, 10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Identical values → zero variance → Pearson=null → fallback default=0.3
      expect(graph.propagationWeights[0]).toBe(0.3);
    });
  });

  describe('three-level tree propagation', () => {
    it('propagates scores through a 3-level branching tree', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.1, defaultTopK: 5 });
      // Tree: Root → Mid1, Root → Mid2, Mid1 → Leaf
      const callGraph = makeCallGraph(
        ['Root', 'Mid1', 'Mid2', 'Leaf'],
        [
          ['Root', 'Mid1'],
          ['Root', 'Mid2'],
          ['Mid1', 'Leaf'],
        ],
      );
      const metrics = makeMetrics({
        Root: [10, 11, 12, 10, 100],
        Mid1: [10, 11, 12, 10, 60],
        Mid2: [10, 10, 10, 10, 40],
        Leaf: [10, 10, 10, 10, 80],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 4);
      expect(results.length).toBeGreaterThan(0);
      expect(results.length).toBeLessThanOrEqual(4);
      // Root should accumulate scores from both mid-level nodes
      const rootResult = results.find((r) => r.serviceId === 'Root');
      expect(rootResult).toBeDefined();
    });
  });

  describe('DAG with multi-parent node', () => {
    it('handles a DAG where a node has two parents', () => {
      const pruner = new TreePruner({ pruneEpsilon: 0.1, defaultTopK: 5 });
      // Diamond DAG: Top → Left, Top → Right, Left → Bottom, Right → Bottom
      const callGraph = makeCallGraph(
        ['Top', 'Left', 'Right', 'Bottom'],
        [
          ['Top', 'Left'],
          ['Top', 'Right'],
          ['Left', 'Bottom'],
          ['Right', 'Bottom'],
        ],
      );
      const metrics = makeMetrics({
        Top: [10, 11, 12, 10, 100],
        Left: [10, 11, 12, 10, 60],
        Right: [10, 11, 12, 10, 50],
        Bottom: [10, 11, 12, 10, 30],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 4);
      expect(results.length).toBeGreaterThan(0);
    });
  });

  describe('self-anomaly ranking (no depth weighting)', () => {
    it('ranks the highest-deviation service first even when it is a leaf', () => {
      // sourceWeight: 0 isolates pure self-anomaly ranking (the source signal
      // is covered separately in the source-likelihood describe block).
      const pruner = new TreePruner({ sourceWeight: 0 });
      // Linear chain: A → B → C → D. The fault spike lives at the LEAF (D),
      // which has the largest raw deviation. Self-anomaly ranking must place
      // D first — the old depth-weighted totalScore made a healthy upstream
      // node accumulate its children's anomaly and outrank the leaf fault.
      // The values are chosen so D's deviation is UNEQUIVOCALLY the largest;
      // A's mild drift stays far below it so the (monotonicity-based) trend
      // bonus cannot flip the order.
      const callGraph = makeCallGraph(
        ['A', 'B', 'C', 'D'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'D'],
        ],
      );
      const metrics = makeMetrics({
        A: [2, 3, 4, 5, 6], // upstream: mild gradual increase
        B: [1, 2, 3, 4, 8], // symptom: moderate spike
        C: [1, 2, 3, 4, 10], // deeper symptom: larger spike
        D: [1, 2, 3, 4, 15], // leaf symptom: largest spike
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 4);

      expect(results.length).toBeGreaterThan(0);
      // D has the largest self deviation, so it ranks first.
      expect(results[0]!.serviceId).toBe('D');
    });

    it('ties on identical anomaly scores deterministically by service id (not depth)', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['Root', 'Mid', 'Leaf'],
        [
          ['Root', 'Mid'],
          ['Mid', 'Leaf'],
        ],
      );
      // Identical metrics → identical anomaly scores → a genuine tie. Depth
      // must NOT break the tie: RCAEval injects faults at arbitrary services
      // (including leaves), so a deep node is not inherently a more likely
      // root cause. The tie is settled by deterministic service-id order.
      const metrics = makeMetrics({
        Root: [5, 10, 15, 20, 25],
        Mid: [5, 10, 15, 20, 25],
        Leaf: [5, 10, 15, 20, 25],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);

      const ids = results.map((r) => r.serviceId);
      // Deterministic lexicographic order; Root is NOT forced first.
      expect(ids).toEqual(['Leaf', 'Mid', 'Root']);
    });
    it('should not let fan-out services outrank true root cause (fan-out dilution)', () => {
      const pruner = new TreePruner();
      // Star topology: Parent → 5 children. Fault is in Child3.
      // Child3 must rank first despite Parent accumulating from all children.
      const callGraph = makeCallGraph(
        ['Parent', 'Child1', 'Child2', 'Child3', 'Child4', 'Child5'],
        [
          ['Parent', 'Child1'],
          ['Parent', 'Child2'],
          ['Parent', 'Child3'],
          ['Parent', 'Child4'],
          ['Parent', 'Child5'],
        ],
      );
      // Child3 has clear anomaly spike, others are flat (no anomaly)
      const metrics = makeMetrics({
        Parent: [5, 5, 5, 5, 6], // tiny anomaly — cascaded
        Child1: [5, 5, 5, 5, 5], // flat — no anomaly
        Child2: [5, 5, 5, 5, 5], // flat — no anomaly
        Child3: [5, 6, 9, 14, 18], // sharp spike — root cause
        Child4: [5, 5, 5, 5, 5], // flat — no anomaly
        Child5: [5, 5, 5, 5, 5], // flat — no anomaly
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 3);

      // Child3 must be first — it's the only service with real anomaly
      expect(results[0]!.serviceId).toBe('Child3');
    });
  });

  describe('self-anomaly primary ranking', () => {
    it('ranks the faulted child above its healthy parent', () => {
      // Regression: the previous depth-weighted totalScore let a healthy
      // parent accumulate its faulted child's anomaly via childContrib and
      // outrank the actual root cause. The fault injection point (Child)
      // has the highest SELF anomaly and must rank first.
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['Parent', 'Child'], [['Parent', 'Child']]);
      const metrics = makeMetrics({
        Parent: [10, 10, 10, 10, 10], // healthy — flat
        Child: [10, 12, 15, 20, 40], // fault — sharp spike
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 2);
      expect(results[0]!.serviceId).toBe('Child');
    });
  });

  describe('collision energy aggregation (I8-P3)', () => {
    it('includes collisionEnergy in buildFaultGraph output', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100], // spike anomaly
        B: [10, 10, 10, 10, 15], // mild deviation
        C: [5, 5, 5, 5, 5], // flat
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.collisionEnergy).toBeDefined();
      if (graph.collisionEnergy) {
        expect(graph.collisionEnergy.has('A')).toBe(true);
        expect(graph.collisionEnergy.has('B')).toBe(true);
        expect(graph.collisionEnergy.has('C')).toBe(true);

        const a = graph.collisionEnergy.get('A')!;
        const b = graph.collisionEnergy.get('B')!;
        const c = graph.collisionEnergy.get('C')!;

        expect(a.totalEnergy).toBeGreaterThanOrEqual(0);
        expect(a.totalEnergy).toBeLessThanOrEqual(1);
        expect(a.collisionType).toBe('chain'); // A has no incoming edges
        expect(a.collisionGain).toBe(0); // No parents → no collision

        expect(b.collisionType).toBe('chain');
        expect(b.collisionGain).toBeGreaterThanOrEqual(0); // May have collision from A

        expect(c.collisionType).toBe('chain');
      }
    });

    it('classifies bottleneck in star topology', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['Src1', 'Src2', 'Src3', 'Src4', 'Hub'],
        [
          ['Src1', 'Hub'],
          ['Src2', 'Hub'],
          ['Src3', 'Hub'],
          ['Src4', 'Hub'],
        ],
      );
      const metrics = makeMetrics({
        Src1: [100, 100, 100, 100, 100],
        Src2: [100, 100, 100, 100, 100],
        Src3: [100, 100, 100, 100, 100],
        Src4: [100, 100, 100, 100, 100],
        Hub: [100, 95, 90, 85, 10], // dropping anomaly
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.collisionEnergy).toBeDefined();
      if (graph.collisionEnergy) {
        const hub = graph.collisionEnergy.get('Hub')!;
        // Hub has 4 incoming edges, 0 outgoing → bottleneck
        expect(hub.collisionType).toBe('bottleneck');
        expect(hub.collisionGain).toBeGreaterThanOrEqual(0);
      }
    });

    it('classifies cycle membership collision type', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'A'],
        ], // bidirectional = cycle
      );
      const metrics = makeMetrics({
        A: [10, 10, 10, 10, 100],
        B: [10, 10, 10, 10, 50],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      expect(graph.collisionEnergy).toBeDefined();
      if (graph.collisionEnergy) {
        expect(graph.collisionEnergy.get('A')!.collisionType).toBe('cycle');
        expect(graph.collisionEnergy.get('B')!.collisionType).toBe('cycle');
      }
    });

    it('uses collision energy in analyze results', () => {
      const pruner = new TreePruner({ maxCycles: 100 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C', 'D'],
        [
          ['A', 'B'],
          ['A', 'C'],
          ['B', 'D'],
          ['C', 'D'],
        ],
      );
      const metrics = makeMetrics({
        A: [1, 2, 3, 4, 100], // spike at end → high anomaly
        B: [1, 2, 3, 4, 5], // flat
        C: [1, 2, 3, 4, 5], // flat
        D: [1, 2, 3, 4, 50], // mild spike from A
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const results = pruner.analyze(graph, 4);
      expect(results.length).toBeGreaterThan(0);
      // The highest ranked result should be A (highest original anomaly)
      expect(results[0]!.serviceId).toBe('A');
      if (graph.collisionEnergy) {
        const aCollision = graph.collisionEnergy.get('A')!;
        // A has 2 outgoing edges → fan-in type in the reverse direction
        expect(aCollision.collisionType).toBeDefined();
      }
    });

    it('collision results accept optional propagationWeights', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['X', 'Y'], [['X', 'Y']]);
      const metrics = makeMetrics({
        X: [1, 2, 3, 4, 100],
        Y: [1, 2, 3, 4, 5],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Verify propagation weights feed into collision aggregation
      expect(graph.propagationWeights.length).toBe(1);
      expect(graph.propagationWeights[0]).toBeGreaterThanOrEqual(0);
      expect(graph.propagationWeights[0]).toBeLessThanOrEqual(1);
      // Should have collisionEnergy for both nodes
      expect(graph.collisionEnergy?.size).toBe(2);
    });

    it('buildFaultGraph with collision disabled', () => {
      const pruner = new TreePruner({ enableCollisionAggregation: false });
      const callGraph = makeCallGraph(['X', 'Y'], [['X', 'Y']]);
      const metrics = makeMetrics({
        X: [1, 2, 3, 4, 100],
        Y: [1, 2, 3, 4, 5],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Collision disabled: each node gets raw anomaly score, 'chain' type, 0 gain
      expect(graph.collisionEnergy?.size).toBe(2);
      for (const [, energy] of graph.collisionEnergy!) {
        expect(energy.collisionType).toBe('chain');
        expect(energy.collisionGain).toBe(0);
        expect(energy.totalEnergy).toBeGreaterThanOrEqual(0);
      }
    });

    it('buildFaultGraph with two-hop decay', () => {
      const pruner = new TreePruner({ useTwoHopDecay: true });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [1, 2, 3, 4, 100],
        B: [1, 2, 3, 4, 5],
        C: [1, 2, 3, 4, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      // Should compute two-hop cycle contributions
      expect(graph.detectedCycles.length).toBeGreaterThanOrEqual(0);
    });

    it('analyzes a graph without collision energy (undefined fallbacks)', () => {
      // Exercise the defensive ?? fallbacks in performTreeRCA when collision
      // energy is absent — the graph is built then stripped of its collision
      // map before analysis, so every `collisionEnergy?.get` and `?? 'chain'`
      // / `?? 0` path is taken.
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [1, 2, 3, 4, 100],
        B: [1, 2, 3, 4, 5],
        C: [1, 2, 3, 4, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const stripped = { ...graph, collisionEnergy: undefined };
      const results = pruner.analyze(stripped, 3);

      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.serviceId).toBeDefined();
    });
  });

  describe('source-likelihood ranking (onset ordering, opt-in)', () => {
    it('ranks the earliest-onset source above later-onset symptoms when enabled', () => {
      // A chain A → B → C where the fault is injected at A (step change at
      // index 3), and B/C change later (index 5 / index 7) with slightly
      // HIGHER anomaly. Cause precedes effect,
      // so with sourceWeight > 0 the source-likelihood prior must rank A first
      // despite its lower self-anomaly — this is the dataset-agnostic
      // source/symptom signal, opt-in (default is 0 / disabled).
      const pruner = new TreePruner({ sourceWeight: 1.0 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
        B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
        C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      const results = pruner.analyze(graph, 3);

      expect(results[0]!.serviceId).toBe('A');
    });

    it('disables the source signal by default (pure self-anomaly ranking)', () => {
      // The default sourceWeight is 0: the highest self-anomaly service (B,
      // the symptom) ranks first, NOT the source A. This is the shipped
      // behaviour — the onset signal regressed the benchmark at weight 1.0
      // (#193), so it is opt-in until the onset detector is validated.
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ],
      );
      const metrics = makeMetrics({
        A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
        B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
        C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      const results = pruner.analyze(graph, 3);

      // With the default sourceWeight 0, B (highest anomaly) ranks first.
      expect(results[0]!.serviceId).toBe('B');
    });
  });

  describe('temporal earliness ranking (injection-time anchored)', () => {
    // Shared metric values: A (source) steps at index 3, B at index 5, C at
    // index 7 — the same values used by the source-likelihood block, so the
    // pure self-anomaly ordering (B > C > A) is already established there.
    // The pruner test helper stamps timestamps at i*60000 ms, so injectTimeMs
    // 180000 sits on the index-3 boundary.
    const metrics = makeMetrics({
      A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
      C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
    });
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );

    it('ranks the earliest-onset source above a higher-anomaly symptom when enabled', () => {
      // With the injection time known AND a non-zero temporalWeight, A's disturbance
      // precedes B's and C's, so the temporal prior must lift A above B (whose anomaly
      // is larger). This is the causal source/symptom separation the index-based onset
      // could not provide — and the weight is stated explicitly, because the SHIPPED
      // default is small by design and would not carry A past a 0.5 anomaly gap.
      const pruner = new TreePruner({ temporalWeight: 0.5 });
      const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: 180000 });

      // Onset delays: A=0ms, B=120000ms, C=240000ms (relative to injection).
      expect(graph.postInjectOnsetDelays?.get('A')).toBe(0);
      expect(graph.postInjectOnsetDelays?.get('B')).toBe(120000);
      expect(graph.postInjectOnsetDelays?.get('C')).toBe(240000);
      expect(graph.injectTimeMs).toBe(180000);

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('A');
    });

    it('leaves the ranking on pure self-anomaly when the injection time is unknown', () => {
      // No injectTimeMs → the temporal signal is neutral for every service
      // and the highest self-anomaly service (B) still ranks first.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      expect(graph.injectTimeMs).toBe(0);
      for (const id of ['A', 'B', 'C']) {
        expect(graph.postInjectOnsetDelays?.get(id)).toBe(-1);
      }

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('B');
    });

    it('produces no temporal effect when all onsets tie', () => {
      // All three services step at the SAME index (5), so every onset delay
      // equals the same value. The min-max span is zero → every service is
      // neutral and the ranking falls back to pure self-anomaly (B first).
      const tied = makeMetrics({
        A: [1, 1, 1, 1, 1, 3.0, 3.0, 3.0, 3.0, 3.0, 3.0, 3.0],
        B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
        C: [1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2],
      });
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, tied, { injectTimeMs: 180000 });

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('B');
    });

    it('produces no temporal effect when the graph carries no onset delays', () => {
      // A graph stripped of its postInjectOnsetDelays map (e.g. produced by a
      // different engine) has no temporal evidence: every service is neutral
      // and the highest self-anomaly service (B) still ranks first.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: 180000 });
      const stripped = { ...graph, postInjectOnsetDelays: undefined };

      const results = pruner.analyze(stripped, 3);
      expect(results[0]!.serviceId).toBe('B');
    });

    it('produces no temporal effect when only one service has a defined onset', () => {
      // A single defined onset (A steps; B and C stay flat) cannot establish
      // a before/after ordering, so the temporal prior contributes nothing.
      const single = makeMetrics({
        A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
        B: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        C: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      });
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, single, { injectTimeMs: 180000 });

      const results = pruner.analyze(graph, 3);
      // Only A has a non-zero anomaly → A is the sole candidate.
      expect(results[0]!.serviceId).toBe('A');
    });
  });

  describe('ranking fusion weights (serializable structure)', () => {
    it('packs the flat option fields into a RankingWeights object', () => {
      const pruner = new TreePruner({
        sourceWeight: 0.1,
        temporalWeight: 0.2,
        collisionWeight: 0.3,
        topoWeight: 0.4,
        logWeight: 0.5,
      });

      // toRankingWeights reads the DEFAULT_TREE_PRUNER_OPTIONS merge result.
      // We assert via a fresh pruner's defaults instead — the helper is pure
      // over an options object, so construct one directly.
      const weights = toRankingWeights({
        selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
        sourceWeight: 0.1,
        temporalWeight: 0.2,
        collisionWeight: 0.3,
        topoWeight: 0.4,
        logWeight: 0.5,
        restartWeight: 0.45,
        riseWeight: 0.6,
        traceWeight: 0.7,
        prismWeight: 0.8,
        failedEdgeWeight: 0.9,
        latWeight: 0.95,
        poolMetricPenaltyWeight: 0.0679,
        stabilityWeight: 0,
        selfTimeWeight: 0.9,
        emissionWeight: 0,
        victimWeight: 0.9,
        dualFamilyWeight: 0.7,
        podStateWeight: 0.6,
        latencyMagnitudeWeight: 0,

        tauWeight: 0.95,
        faultFreeWeight: 0,
      });

      expect(weights).toEqual({
        selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
        sourceWeight: 0.1,
        temporalWeight: 0.2,
        collisionWeight: 0.3,
        topoWeight: 0.4,
        logWeight: 0.5,
        restartWeight: 0.45,
        riseWeight: 0.6,
        traceWeight: 0.7,
        prismWeight: 0.8,
        failedEdgeWeight: 0.9,
        latWeight: 0.95,
        poolMetricPenaltyWeight: 0.0679,
        stabilityWeight: 0,
        selfTimeWeight: 0.9,
        emissionWeight: 0,
        victimWeight: 0.9,
        dualFamilyWeight: 0.7,
        podStateWeight: 0.6,
        latencyMagnitudeWeight: 0,
        tauWeight: 0.95,
        faultFreeWeight: 0,
      });

      // Sanity: the pruner accepts the same fields through its constructor.
      expect(pruner.pruneEpsilon).toBeGreaterThan(0);
    });

    it('defaults the causal priors to 0 (log signal enabled but neutral without logs)', () => {
      // The shipped default enables ONLY the log signal (logWeight 1.0,
      // proven net-positive by #220). The other causal priors — source,
      // temporal, collision, topological — default to 0 (opt-in) so ablation
      // can measure each in isolation. This case carries no logs, so the log
      // signal is neutral and the ranking is pure self-anomaly.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(
        makeCallGraph(['A', 'B'], [['A', 'B']]),
        makeMetrics({ A: [1, 1, 3, 3], B: [1, 1, 3.5, 3.5] }),
      );
      const results = pruner.analyze(graph, 2);
      // B (higher self-anomaly) ranks first with no logs and the causal
      // priors disabled.
      expect(results[0]!.serviceId).toBe('B');
    });
  });

  describe('log signal ranking', () => {
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    // B has the highest self-anomaly, then C, then A (established elsewhere).
    const metrics = makeMetrics({
      A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
      C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
    });
    // Logic-exception flags are set so the log signal counts A as the source
    // (connectivity exceptions would be treated as a cascade and excluded —
    // see computeLogScores).
    const logs = [
      { timestamp: 0, service: 'A', level: 'ERROR', isLogicException: true },
      { timestamp: 0, service: 'A', level: 'ERROR', isLogicException: true },
      { timestamp: 0, service: 'A', level: 'ERROR', isLogicException: true },
    ];

    it('stores max-normalised log scores on the graph', () => {
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, { logs });

      expect(graph.logScores?.get('A')).toBe(1);
      expect(graph.logScores?.get('B')).toBe(0);
      expect(graph.logScores?.get('C')).toBe(0);
    });

    it('lifts the erroring service to rank first when enabled', () => {
      // A is the only service throwing ERROR logs, so a non-zero logWeight
      // must overcome B's modest self-anomaly lead and rank A first.
      const pruner = new TreePruner({ logWeight: 3.0 });
      const graph = pruner.buildFaultGraph(callGraph, metrics, { logs });

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('A');
    });

    it('stores the SCALE the option names, and `max` is untouched by it', () => {
      // The option reaches the term: the same three-line flood lands at `1` under the shipped scale and at
      // `1 − e^(−3/25)` under the absolute one. Read off the GRAPH rather than off the ranking, because the
      // ranking is what the measurement decides and this is only the wiring.
      const maxed = new TreePruner().buildFaultGraph(callGraph, metrics, { logs });
      const saturated = new TreePruner({ logNormalisation: 'saturating' }).buildFaultGraph(
        callGraph,
        metrics,
        { logs },
      );

      expect(maxed.logScores?.get('A')).toBe(1);
      expect(saturated.logScores?.get('A')).toBeCloseTo(
        1 - Math.exp(-3 / LOG_SATURATION_COUNT),
        12,
      );
      // …and the silent peers are zero on both, so the arm cannot invent evidence.
      for (const id of ['B', 'C']) {
        expect(maxed.logScores?.get(id), id).toBe(0);
        expect(saturated.logScores?.get(id), id).toBe(0);
      }
    });

    it('prices a one-line flood at a full weight under `max` and at a fraction under `saturating`', () => {
      // The behaviour the arm exists for, read off the score BREAKDOWN rather than off a rank, because the
      // rank also depends on how far apart this fixture's anomalies happen to sit. A's entire log evidence is
      // ONE line: `max` divides by that line, so the term contributes its whole weight; `saturating` pays
      // `0.039 × 3`. The difference between the two contributions is the mechanism, and nothing else in the
      // score moves between the arms.
      const oneLine = [logs[0]!];
      const logTerm = (options: ConstructorParameters<typeof TreePruner>[0]): number => {
        const pruner = new TreePruner({ ...options, logWeight: 3 });
        const result = pruner.analyze(
          pruner.buildFaultGraph(callGraph, metrics, { logs: oneLine }),
          3,
        );
        const row = result.find((r) => r.serviceId === 'A')!;
        return row.terms!.find((t) => t.name === 'log')!.contribution;
      };

      expect(logTerm({})).toBeCloseTo(3, 10);
      expect(logTerm({ logNormalisation: 'saturating' })).toBeCloseTo(
        3 * (1 - Math.exp(-1 / LOG_SATURATION_COUNT)),
        10,
      );
    });

    it('is enabled by default (logWeight 1.0 lifts the erroring source)', () => {
      // logWeight defaults to 1.0 (proven net-positive by #220), so A — the
      // only service throwing logic-exception logs — is lifted above B's
      // higher self-anomaly even with the default TreePruner options.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, { logs });

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('A');
    });
  });

  describe('topological deduction (response channels only)', () => {
    // `a → b` means a CALLS b, so `a` is the caller of an anomalous callee: its own anomaly is the
    // symptom's. `a`'s self-anomaly is the larger of the two, which is exactly the situation the deduction
    // exists for — magnitude favours the symptom.
    const callGraph = makeCallGraph(
      ['a', 'b', 'c'],
      [
        ['a', 'b'],
        ['b', 'c'],
      ],
    );
    const withLabel = (label: string, nodeData: Record<string, number[]>): MetricMap => {
      const map = new Map<string, readonly TimeSeries[]>();
      for (const [nodeId, vals] of Object.entries(nodeData)) {
        map.set(nodeId, [makeTimeSeries(label, vals)]);
      }
      return map;
    };
    // A RESPONSE channel: a caller's latency contains its callee's, so `b` explains `a`.
    const responseMetrics = withLabel('latency_ms', {
      a: [1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3],
      b: [1, 1, 1, 1, 1, 1, 2.8, 2.8, 2.8, 2.8, 2.8, 2.8],
      c: [1, 1, 1, 1, 1, 1, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2],
    });
    // An INTERNAL channel: `cpu_usage` is a property of a machine and is NOT transmitted across a call
    // boundary, so no callee can explain it.
    const internalMetrics = withLabel('cpu_usage', {
      a: [1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3],
      b: [1, 1, 1, 1, 1, 1, 2.8, 2.8, 2.8, 2.8, 2.8, 2.8],
      c: [1, 1, 1, 1, 1, 1, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2],
    });

    it('ships the deduction ON, at the boundary gate, and the two axes are separable on one fixture', () => {
      // A previous revision enrolled the pair. The default is compared against the configuration it claims to be,
      // score for score, because a default that only equals itself is a constant with a comment.
      expect(DEFAULT_TOPO_DISCOUNT).toBe(1);
      expect(DEFAULT_TOPO_DISCOUNT_GATE).toBe(1);

      const shipped = new TreePruner();
      const named = new TreePruner({ topoDiscount: 1, topoDiscountGate: 1 });
      const ungated = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = shipped.buildFaultGraph(callGraph, responseMetrics);

      const a = shipped.analyze(graph, 3);
      expect(a.map((r) => r.serviceId)).toEqual(named.analyze(graph, 3).map((r) => r.serviceId));
      expect(a.map((r) => r.finalScore)).toEqual(named.analyze(graph, 3).map((r) => r.finalScore));

      // …and this fixture is where the two axes are NOT the same operator: `a` carries 3.0 against a callee
      // at 2.8, a share of 14/15, so the boundary refuses to charge it and the ungated arm charges it. That
      // is the whole content of the gate — the enrolled default is the one that leaves a 93 %-explained node
      // alone — and it is why the enrolment needs a fixture that can tell them apart rather than a fixture
      // that cannot.
      expect(a.find((r) => r.serviceId === 'a')!.finalScore!).toBeGreaterThan(
        ungated.analyze(graph, 3).find((r) => r.serviceId === 'a')!.finalScore!,
      );
    });

    it('aggregates the explanation by SUM only when asked, and the fan-out is where it matters', () => {
      // The shape the topo-share benchmark note found in the rank-2 band: a node that calls everything and is
      // called by nothing. `hub` calls `x` and `y` on a response channel and its own reading is the aggregate
      // of both, so a maximum over its callees explains about one of them and a sum explains the whole.
      const fanGraph = makeCallGraph(
        ['hub', 'x', 'y'],
        [
          ['hub', 'x'],
          ['hub', 'y'],
        ],
      );
      const fanMetrics = withLabel('latency_ms', {
        hub: [1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3],
        x: [1, 1, 1, 1, 1, 1, 2.8, 2.8, 2.8, 2.8, 2.8, 2.8],
        y: [1, 1, 1, 1, 1, 1, 2.6, 2.6, 2.6, 2.6, 2.6, 2.6],
      });
      const maxed = new TreePruner({ topoDiscount: 1, topoDiscountGate: 1, topoClosure: 'max' });
      const summed = new TreePruner({ topoDiscount: 1, topoDiscountGate: 1, topoClosure: 'sum' });
      const graph = maxed.buildFaultGraph(fanGraph, fanMetrics);

      const byMax = maxed.analyze(graph, 3);
      const bySum = summed.analyze(graph, 3);
      // Under the maximum, `hub` is only PARTLY explained, so the boundary gate refuses it and magnitude
      // keeps it first — the defect. Under the sum it is entirely explained, so it leaves the pool.
      expect(byMax[0]!.serviceId).toBe('hub');
      expect(bySum.map((r) => r.serviceId)).not.toContain('hub');
      // …and the difference is the closure rather than the configuration: both arms state the same weight,
      // scope and gate, the shipped default is the maximum, and the SHIPPED pruner reproduces the `max` arm
      // score for score — a default compared against itself would be a constant with a comment.
      expect(DEFAULT_TOPO_CLOSURE).toBe('max');
      const shipped = new TreePruner().analyze(graph, 3);
      expect(shipped.map((r) => r.serviceId)).toEqual(byMax.map((r) => r.serviceId));
      expect(shipped.map((r) => r.finalScore)).toEqual(byMax.map((r) => r.finalScore));
    });

    it('refuses a closure it does not have, at construction rather than at the first deduction', () => {
      // A misspelt closure on a run at weight 0 would never reach the operator, so the operator's own check
      // is not enough: the constructor has to reject it, or the run reports an arm nobody executes.
      expect(() => new TreePruner({ topoClosure: 'mean' as never })).toThrow(/topoClosure/);
    });

    it('deducts an explained caller through its RESPONSE channel and leaves the callee alone', () => {
      // `b` calls `c`, which is far less anomalous, so almost nothing explains `b` and it keeps its
      // anomaly; `a` is explained by `b` and loses rank 1 at a full deduction.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const deducted = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = shipped.buildFaultGraph(callGraph, responseMetrics);

      const before = shipped.analyze(graph, 3);
      const after = deducted.analyze(graph, 3);

      const aDrop =
        before.find((r) => r.serviceId === 'a')!.finalScore! -
        after.find((r) => r.serviceId === 'a')!.finalScore!;
      const bDrop =
        before.find((r) => r.serviceId === 'b')!.finalScore! -
        after.find((r) => r.serviceId === 'b')!.finalScore!;

      expect(before[0]!.serviceId).toBe('a');
      expect(after[0]!.serviceId).not.toBe('a');
      // `b` calls `c`, so a sliver of ITS anomaly is explained too — the deduction is proportional to what a
      // callee accounts for, not a flat step — but the caller whose callee carries most of its response
      // loses several times more.
      expect(aDrop).toBeGreaterThan(bDrop * 3);
      expect(aDrop).toBeGreaterThan(0);
    });

    it('leaves an INTERNAL-channel caller untouched under the shipped external scope', () => {
      // The defect this scope exists for: a `cpu` anomaly is the component's own machine, so the fact that
      // its callee is busy cannot explain it. Deducting it is what cost RE3/SockShop two cases per weight
      // on the previous form.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const deducted = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = shipped.buildFaultGraph(callGraph, internalMetrics);

      const before = shipped.analyze(graph, 3);
      const after = deducted.analyze(graph, 3);

      expect(before[0]!.serviceId).toBe('a');
      expect(after[0]!.serviceId).toBe('a');
      expect(after.map((r) => r.finalScore)).toEqual(before.map((r) => r.finalScore));
    });

    it('deducts an internal-channel caller under the ALL scope, the ablation arm', () => {
      // `all` is the previous behaviour kept reachable so the scope's own contribution can be measured
      // rather than asserted: on the same fixture it is the arm that moves the ranking.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const deducted = new TreePruner({
        topoDiscount: 1,
        topoDiscountGate: 0,
        topoDiscountScope: 'all',
      });
      const graph = shipped.buildFaultGraph(callGraph, internalMetrics);

      const before = shipped.analyze(graph, 3);
      const after = deducted.analyze(graph, 3);

      expect(before[0]!.serviceId).toBe('a');
      expect(after[0]!.serviceId).not.toBe('a');
    });

    it('does not deduct a node whose dominant channel is unknown', () => {
      // A node the graph carries with no metrics at all has no dominant label, so there is no channel to
      // decide about. The honest answer is "no deduction", not "explain it with everything" — the latter
      // would let an unmeasured node be erased by a neighbour's anomaly.
      const withoutMetrics = new Map(responseMetrics);
      withoutMetrics.delete('c');
      const pruner = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });

      const results = pruner.analyze(pruner.buildFaultGraph(callGraph, withoutMetrics), 3);

      // `c` carries no telemetry, so it ranks last and is pruned from the top-3 — what matters is that the
      // walk still visits it (it is a graph member) and that the deduction still happens for `a`.
      expect(results.length).toBeGreaterThan(0);
      expect(results.find((r) => r.serviceId === 'a')!.finalScore!).toBeLessThan(
        new TreePruner({ topoDiscount: 0 })
          .analyze(
            new TreePruner({ topoDiscount: 0 }).buildFaultGraph(callGraph, responseMetrics),
            3,
          )
          .find((r) => r.serviceId === 'a')!.finalScore!,
      );
    });

    it('reaches exactly zero for a fully explained node, never a negative score', () => {
      // The clamp, asserted where it is observable: at ρ = 1 a node whose anomaly is entirely accounted for
      // by its callee must flat-line at the same score a node with NO anomaly has, not go below it.
      const pruner = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = pruner.buildFaultGraph(callGraph, responseMetrics);
      const results = pruner.analyze(graph, 3);
      const explained = results.find((r) => r.serviceId === 'a')!;

      expect(explained.finalScore!).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(explained.finalScore!)).toBe(true);
    });

    it('reports the share the gate read, so a case can be explained without re-running the arm', () => {
      // The instrument a previous revision owed and this iteration built: the deduction's own reading of how much
      // of a candidate its callees accounted for, on the candidate's evidence row rather than in a place a
      // reader has to reconstruct. Without it the only way to know whether a gate charged a case is to run
      // the grid and watch the cell move, which cannot distinguish "the gate refused it" from "something
      // else moved" and cannot be read at all on a case the deduction removed from the ranking.
      const pruner = new TreePruner({ topoDiscount: 1 });
      const graph = pruner.buildFaultGraph(callGraph, responseMetrics);
      const row = pruner
        .analyze(graph, 3)
        .find((r) => r.serviceId === 'a')!
        .evidenceMetrics.find((m) => m.metric === 'topo_share')!;

      expect(row).toBeDefined();
      // A caller whose callee carries most of its rise is explained by most of it — the exact fraction is
      // the operator's business and `topo-deduction-share.test.ts` pins it arithmetically; what this test
      // exists for is that the number travels, is a fraction, and is the gate's own threshold.
      expect(row.value).toBeGreaterThan(0);
      expect(row.value).toBeLessThanOrEqual(1);
      expect(row.threshold).toBe(DEFAULT_TOPO_DISCOUNT_GATE);
    });

    it('carries no share row when the deduction never ran, because nothing was measured', () => {
      // The shipped weight is the arm the published nine cells were read on, and a row reporting a zero
      // share there would describe a measurement no run made — the distinction `INPUT_MAP_ABSENT` exists to
      // preserve for optional sources, applied to an optional INSTRUMENT.
      const pruner = new TreePruner({ topoDiscount: 0 });
      const graph = pruner.buildFaultGraph(callGraph, responseMetrics);
      for (const result of pruner.analyze(graph, 3)) {
        expect(result.evidenceMetrics.some((m) => m.metric === 'topo_share')).toBe(false);
      }
    });

    it('records the gate beside the share, and a refused node keeps its score but not its silence', () => {
      // A share is a reading and the gate is a verdict, so the two travel together: 0.62 is charged at a
      // gate of 0.5 and refused at 0.75, and a row carrying only the value would be legible only next to the
      // run's configuration line. The refused node below is the assertion that a refusal is still REPORTED:
      // its score is the undeducted one and its share is on record, which is what lets a reader see that the
      // threshold — rather than the corpus — is what spared it.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const gated = new TreePruner({ topoDiscount: 1, topoDiscountGate: 1 });
      const graph = shipped.buildFaultGraph(callGraph, responseMetrics);
      const before = shipped.analyze(graph, 3);
      const after = gated.analyze(graph, 3);

      const row = after
        .find((r) => r.serviceId === 'a')!
        .evidenceMetrics.find((m) => m.metric === 'topo_share')!;
      expect(row.threshold).toBe(1);
      // A gate at the boundary charges only a node that is WHOLLY explained, and `a` is not: its callee
      // accounts for a fraction. So it keeps the shipped score while its share stays on record.
      expect(row.value).toBeLessThan(1);
      expect(after.find((r) => r.serviceId === 'a')!.finalScore!).toBe(
        before.find((r) => r.serviceId === 'a')!.finalScore!,
      );
      // …and the ungated arm on the same graph does charge it, so the equality above is the gate's doing.
      expect(
        new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 })
          .analyze(graph, 3)
          .find((r) => r.serviceId === 'a')!.finalScore!,
      ).toBeLessThan(before.find((r) => r.serviceId === 'a')!.finalScore!);
    });

    it('omits the share row for a node the scope never looked at', () => {
      // `cpu` is the component's own machine, so under `external` scope the operator never considers `a`:
      // no share exists for it and no row is written. This is the difference between "the scope excludes
      // this node" and "its callees explained nothing", which is the whole reason the absence is an absence
      // rather than a zero.
      const pruner = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = pruner.buildFaultGraph(callGraph, internalMetrics);
      const results = pruner.analyze(graph, 3);
      expect(
        results
          .find((r) => r.serviceId === 'a')!
          .evidenceMetrics.some((m) => m.metric === 'topo_share'),
      ).toBe(false);
      // The `all` scope admits it, so the row appears — the absence above belongs to the configuration.
      const allScope = new TreePruner({
        topoDiscount: 1,
        topoDiscountGate: 0,
        topoDiscountScope: 'all',
      });
      expect(
        allScope
          .analyze(allScope.buildFaultGraph(callGraph, internalMetrics), 3)
          .find((r) => r.serviceId === 'a')!
          .evidenceMetrics.some((m) => m.metric === 'topo_share'),
      ).toBe(true);
    });

    it('skips a callee whose edge carries no propagation weight', () => {
      // The other half of the `explained` loop: an edge with a zero weight contributes nothing, so a callee
      // that is anomalous but UNCORRELATED with its caller does not explain it. `a`'s series alternates while
      // `b`'s steps once, so the Pearson correlation the builder measures is not positive and the edge
      // carries no weight.
      // Zeroed EXPLICITLY rather than hoped for: the builder's own fallback weights are non-zero for any pair
      // of series, so the state is constructed where it is being measured.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const graph = shipped.buildFaultGraph(callGraph, responseMetrics);
      const weightless = {
        ...graph,
        propagationWeights: new Float64Array(graph.propagationWeights.length),
      };

      const before = shipped.analyze(graph, 3);
      const after = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 }).analyze(weightless, 3);

      // Nothing on any edge can be charged, so the ranking is unchanged.
      expect(after.map((r) => r.serviceId)).toEqual(before.map((r) => r.serviceId));
      expect(after.map((r) => r.finalScore)).toEqual(before.map((r) => r.finalScore));
    });

    it('charges a caller only when the edge has a weight AND the callee has a positive anomaly', () => {
      // The guard reads two quantities, and the states below are the ways a graph is legitimately
      // incomplete rather than ways this code can fail:
      //
      //   1. an edge index PAST the end of the weight vector — refused upstream, so the deduction never
      //      sees it and does not need a default for it;
      //   2. a callee with NO anomaly entry at all — no telemetry, so nothing to transmit;
      //   3. a callee present with an anomaly of exactly ZERO — a healthy node, which explains nothing
      //      while its own upstream still explains IT.
      //
      // The third is the interesting one: a healthy callee is still an edge endpoint, and the guard has to
      // read its anomaly rather than assume that every endpoint carries one.
      const shipped = new TreePruner({ topoDiscount: 0 });
      const deducted = new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 });
      const graph = shipped.buildFaultGraph(callGraph, responseMetrics);
      const before = shipped.analyze(graph, 3);
      const scoreOf = (
        results: readonly { readonly serviceId: string; readonly finalScore?: number }[],
        id: string,
      ) => results.find((r) => r.serviceId === id)?.finalScore;

      // (1) The weight vector is validated for ALIGNMENT before this method runs, which is why it indexes
      // without a default: a graph assembled against a shorter measurement is refused loudly, so the
      // "missing weight" state cannot reach the deduction at all. Asserted here because the deduction's
      // own code now DEPENDS on that fence existing.
      const shortWeights = { ...graph, propagationWeights: new Float64Array(0) };
      expect(() => deducted.analyze(shortWeights, 3)).toThrow(/must match edges length/);

      // (2) `b` is carried as an edge endpoint but has no anomaly of its own. Both maps lose it together,
      // because a graph's two anomaly maps describe the SAME services: `rawAnomalyScores` is what
      // `anomalyScores` was before step 1b rescaled it, so a node cannot be missing from one and present
      // in the other. (The builder guarantees it; a fixture that broke it would be measuring a graph the
      // engine cannot produce.)
      const noCallee = {
        ...graph,
        anomalyScores: new Map([...graph.anomalyScores].filter(([id]) => id !== 'b')),
        rawAnomalyScores: new Map([...graph.rawAnomalyScores].filter(([id]) => id !== 'b')),
      };
      const withoutCallee = deducted.analyze(noCallee, 3);
      expect(scoreOf(withoutCallee, 'a')).toBe(scoreOf(before, 'a'));
      for (const result of withoutCallee) {
        expect(Number.isFinite(result.finalScore!), `${result.serviceId} is not finite`).toBe(true);
      }

      // (3) `b` is present and healthy, so `a` — whose only callee is `b` — cannot be charged at all,
      // even at a full deduction. `b` itself leaves the candidate list rather than ranking low: a score of
      // zero is not an anomaly, so there is nothing left to deduct and nothing to report.
      const zeroCallee = {
        ...graph,
        anomalyScores: new Map(
          [...graph.anomalyScores].map(([id, value]) => [id, id === 'b' ? 0 : value] as const),
        ),
        rawAnomalyScores: new Map(
          [...graph.rawAnomalyScores].map(([id, value]) => [id, id === 'b' ? 0 : value] as const),
        ),
      };
      const withZeroCallee = deducted.analyze(zeroCallee, 3);
      expect(scoreOf(withZeroCallee, 'a')).toBe(scoreOf(before, 'a'));
      expect(scoreOf(withZeroCallee, 'b')).toBeUndefined();
    });

    it('rejects a discount outside [0, 1] rather than clamping it', () => {
      // A fraction outside the unit interval is a different QUANTITY, not a different setting: `2` would
      // invert the node's anomaly's sign. Failing here is the point; a silent fallback would answer a
      // question nobody asked.
      const pruner = new TreePruner({ topoDiscount: 2 });
      const graph = pruner.buildFaultGraph(callGraph, responseMetrics);
      expect(() => pruner.analyze(graph, 3)).toThrow(/topoDiscount/);
    });

    it('runs the deduction in DEVIATION space, so its cost does not scale with the fleet', () => {
      // The end-to-end half of `topo-deduction-space.test.ts`, asserted on what @1/@3/@5 read. A
      // 24-service fleet trips `ANOMALY_NORMALIZE_NODE_THRESHOLD` (20), so `anomalyScores` there is a RANK
      // with steps of 1/23 while a 19-service fleet's is a deviation. A previous revision's call site subtracted
      // a rank-scaled quantity from the first one, so the deduction overtook `rho·w·(n−1)` services
      // instead of the one the physics names — the mechanism behind RE1:TrainTicket's −5.6 pp.
      const fleet = (n: number) => {
        const ids = Array.from({ length: n }, (_, i) => `s${i}`);
        const nodes = new Map(ids.map((id) => [id, makeNode(id)]));
        // `from` CALLS `to`, so the chain runs s1 → s0: every service calls its PREDECESSOR, which puts
        // the biggest anomaly at the DEEPEST node. That is the case the deduction exists for — a victim
        // (s1) whose own anomaly is inherited from the callee it calls (s0).
        const edges = ids.slice(1).map((id, i) => makeEdge(id, ids[i]!));
        const metrics = new Map<string, readonly TimeSeries[]>();
        ids.forEach((id, i) => {
          // One source, one victim that inherits from it, and a floor clustered within 2% of itself —
          // the shape a measured fleet has, and the shape whose rank image is dense.
          const tail = i === 0 ? 3 : i === 1 ? 2.4 : 1.1 + 0.001 * i;
          metrics.set(id, [
            makeTimeSeries('latency_p99', [1, 1, 1, 1, 1, 1, tail, tail, tail, tail, tail, tail]),
          ]);
        });
        return { callGraph: { nodes, edges, systemLoad: 0.3 } as ServiceCallGraph, metrics };
      };
      const selfTerm = (
        results: readonly {
          readonly serviceId: string;
          readonly terms?: readonly { name: string; contribution: number }[];
        }[],
        id: string,
      ): number =>
        results.find((r) => r.serviceId === id)!.terms!.find((t) => t.name === 'selfAnomalyLog1p')!
          .contribution;
      const positionOf = (results: readonly { readonly serviceId: string }[], id: string): number =>
        results.findIndex((r) => r.serviceId === id);

      for (const n of [19, 24]) {
        const { callGraph: fleetCallGraph, metrics: fleetMetrics } = fleet(n);
        const shipped = new TreePruner({ topoDiscount: 0 });
        const graph = shipped.buildFaultGraph(fleetCallGraph, fleetMetrics);
        const before = shipped.analyze(graph, n);
        const half = new TreePruner({ topoDiscount: 0.5 }).analyze(graph, n);

        // (a) The victim is a contender to begin with — top three, which is where @1/@3 can see it —
        // and half of an explanation does not move it at either fleet size: the floor is far below it,
        // so the deduction changes a quantity without changing an order. Its ABSOLUTE position is not
        // asserted because the two spaces order the fleet differently for reasons of their own; what the
        // deduction may not do is change it.
        const beforePosition = positionOf(before, 's1');
        expect(beforePosition, `n=${n}`).toBeGreaterThanOrEqual(0);
        expect(beforePosition, `n=${n}`).toBeLessThanOrEqual(2);
        expect(positionOf(half, 's1'), `n=${n}`).toBe(beforePosition);
        // (b) In RANK space the value IS the position, so the term the ranking reads must be identical —
        // and this is the assertion the old call site failed, because it deducted 0.5 of a whole rank
        // step from a number whose steps are 1/23.
        if (n >= ANOMALY_NORMALIZE_NODE_THRESHOLD) {
          expect(graph.anomalyNormalization).toBe('rank');
          expect(selfTerm(half, 's1'), `n=${n}`).toBeCloseTo(selfTerm(before, 's1'), 12);
        }
        // (c) …and the operator is LIVE here, which the full deduction shows: at rho = 1 the inherited
        // anomaly is gone, so the victim either falls or leaves the candidate list entirely (a service
        // with no anomaly left has nothing to report).
        const fullPosition = positionOf(
          new TreePruner({ topoDiscount: 1, topoDiscountGate: 0 }).analyze(graph, n),
          's1',
        );
        expect(
          fullPosition === -1 || fullPosition > beforePosition,
          `n=${n}: victim at ${fullPosition}, was ${beforePosition}`,
        ).toBe(true);
      }
    });
  });

  describe('topological source signal ranking (opt-in)', () => {
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    const metrics = makeMetrics({
      A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
      C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
    });

    it('stores topological-source scores with the deepest CALLEE highest', () => {
      // The convention, now written down because it is the whole content of this signal: `A → B`
      // means A CALLS B, so a fault at B makes A wait and A's anomaly is the symptom. The chain
      // A → B → C therefore leaves C unexplained — it has no callee — while A and B are explained by
      // the node downstream of them.
      //
      // The test used to assert the opposite (`A` scores 1 because it has no PARENT) for the whole
      // life of the term, which is the direction that costs 24.8 pp at weight 0.5 on RCAEval.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      expect(graph.topoScores?.get('C')).toBe(1);
      expect(graph.topoScores?.get('A')).toBeLessThan(1);
      expect(graph.topoScores?.get('B')).toBeLessThan(1);
    });

    it('lifts the unexplained callee to rank first when enabled', () => {
      const pruner = new TreePruner({ topoWeight: 5.0 });
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('C');
    });

    it('is disabled by default (pure self-anomaly ranking)', () => {
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      const results = pruner.analyze(graph, 3);
      expect(results[0]!.serviceId).toBe('B');
    });
  });

  describe('trace-activity signal silent-source gate', () => {
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    const metrics = makeMetrics({
      A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
      C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
    });
    // A is the UNIQUE significant span-count riser (pre 500, post 600 → 1.2×), and the fleet COLLAPSES around it
    // (B and C fall to a tenth of their pre-injection counts): the rule's third test reads the candidate against
    // the fleet's median move, so the fixture has to carry the fleet it is judged against.
    const traceActivity = new Map<string, { pre: number; post: number }>([
      ['A', { pre: 500, post: 600 }],
      ['B', { pre: 1000, post: 100 }],
      ['C', { pre: 1000, post: 100 }],
    ]);

    it('emits a vote for the unique riser when the case is silent (no logic exception)', () => {
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, { traceActivity });

      expect(graph.traceActivityScores?.get('A')).toBe(1);
      expect(graph.traceActivityScores?.size).toBe(1);
    });

    it('suppresses the vote when a DIFFERENT service throws a self-caused logic exception', () => {
      // When ANY service emitted a self-caused logic exception, the case is not
      // silent — the always-on log signal already ranks that thrower. The
      // case-level gate defers entirely, even when the thrower is a different
      // (collapsing) service than the unique riser.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, {
        traceActivity,
        logs: [{ timestamp: 0, service: 'B', level: 'ERROR', isLogicException: true }],
      });

      expect(graph.traceActivityScores?.size).toBe(0);
    });

    it('votes the silent riser when a wrapper throws a PROPAGATED parse failure', () => {
      // TrainTicket RE3 f2: the source is silent while a downstream wrapper
      // throws an empty-value parse failure (e.g. `IllegalArgumentException:
      // Invalid UUID string: `). The loader flags that as `isLogicException:
      // false` (a PROPAGATED symptom, not self-caused), so it is EXCLUDED from
      // the thrower set — the silent-source riser must still receive the vote.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, {
        traceActivity,
        logs: [{ timestamp: 0, service: 'B', level: 'ERROR', isLogicException: false }],
      });

      expect(graph.traceActivityScores?.get('A')).toBe(1);
      expect(graph.traceActivityScores?.size).toBe(1);
    });

    it('suppresses the vote when the RISER ITSELF throws a logic exception', () => {
      // A service that threw a self-caused logic exception is not silent: the
      // log signal already ranks it, so the trace-activity signal must defer
      // rather than double-reward it.
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics, {
        traceActivity,
        logs: [{ timestamp: 0, service: 'A', level: 'ERROR', isLogicException: true }],
      });

      expect(graph.traceActivityScores?.size).toBe(0);
    });
  });

  describe('the trace vote and the anomaly LEADER (traceSkipsLeader)', () => {
    // A previous revision measured the term's decisions on the blocking cell: on TrainTicket RE3 the vote is cast in 20
    // of 30 cases, is right in 15 (75.0%), and in ALL FIVE wrong votes it became the top-1 — exactly the five
    // cases the term-gap census charges `trace=+1.000` for. A removal arm then reads the pin as worth ten cases
    // over the suite, so the term stays and the question becomes WHICH votes to keep.
    //
    // The rule this block opens is the one the term's own docstring states as its reason to exist: the fault
    // left `ts-auth-service` with ONE deterministic signature — a rise in span count — because its metrics moved
    // mildly. A candidate that is ALREADY the cell's largest anomaly needs no corroboration, and a vote landing
    // on it is more often traffic re-routed toward a loud victim than a silent source. `traceSkipsLeader` is that
    // precondition, on the candidate rather than on the case.
    const callGraph = makeCallGraph(['LOUD', 'QUIET', 'OTHER'], [['OTHER', 'LOUD']]);
    // LOUD rises ~3× and keeps it; QUIET rises ~1.2×; OTHER is flat.
    const metrics = makeMetrics({
      LOUD: [1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2],
      QUIET: [1, 1, 1, 1, 1, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2],
      OTHER: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    });
    const voteFor = (service: string) => {
      // The fleet COLLAPSES around the voted service. A lone measurement has no fleet to be contrasted with — the
      // median of one member is that member, so the quotient is 1 — and the rule requires the candidate to
      // out-rise the fleet's median move, so a single-entry map casts no vote at all.
      const entries: Array<[string, { pre: number; post: number }]> = [
        [service, { pre: 500, post: 600 }],
      ];
      for (const other of ['LOUD', 'QUIET', 'OTHER']) {
        if (other !== service) entries.push([other, { pre: 1000, post: 100 }]);
      }
      return new Map<string, { pre: number; post: number }>(entries);
    };

    const traceOf = (service: string, vote: Record<string, unknown>) =>
      new TreePruner({ traceWeight: 1, ...vote }).buildFaultGraph(callGraph, metrics, {
        traceActivity: voteFor(service),
      }).traceActivityScores;

    it('pays the vote to the loud candidate when the mask is off — the shipped behaviour', () => {
      expect(traceOf('LOUD', {})?.get('LOUD')).toBe(1);
    });

    it('withholds the vote from the anomaly LEADER, and says which gate withheld it', () => {
      // The mask is a MASK and not a weight: the term is zeroed by a named gate, so the breakdown reports
      // `MASKED` with `mask: 'traceSkipsLeader'` rather than an unexplained zero.
      const pruner = new TreePruner({ traceWeight: 1, traceSkipsLeader: true });
      const graph = pruner.buildFaultGraph(callGraph, metrics, { traceActivity: voteFor('LOUD') });

      expect(graph.traceActivityScores?.get('LOUD')).toBe(1);
      const terms = pruner.analyze(graph, 3).find((r) => r.serviceId === 'LOUD')!.terms!;
      const trace = terms.find((t) => t.name === 'trace')!;
      expect(trace.contribution).toBe(0);
      expect(trace.cause).toBe('MASKED');
      expect(trace.mask).toBe('traceSkipsLeader');
    });

    it('KEEPS the vote for a candidate that is not the leader — the silent source is the point', () => {
      // The mask must not touch the case the term exists for: QUIET's only signature IS the span rise.
      const pruner = new TreePruner({ traceWeight: 1, traceSkipsLeader: true });
      const graph = pruner.buildFaultGraph(callGraph, metrics, { traceActivity: voteFor('QUIET') });

      const terms = pruner.analyze(graph, 3).find((r) => r.serviceId === 'QUIET')!.terms!;
      expect(terms.find((t) => t.name === 'trace')!.contribution).toBe(1);
    });

    it('changes nothing at weight 0, the shipped weight on every suite but RE3', () => {
      const withMask = new TreePruner({ traceSkipsLeader: true }).buildFaultGraph(
        callGraph,
        metrics,
        {
          traceActivity: voteFor('LOUD'),
        },
      );
      const without = new TreePruner().buildFaultGraph(callGraph, metrics, {
        traceActivity: voteFor('LOUD'),
      });

      expect([...(withMask.traceActivityScores ?? [])]).toEqual([
        ...(without.traceActivityScores ?? []),
      ]);
    });
  });

  describe('collision-energy signal ranking (opt-in)', () => {
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    const metrics = makeMetrics({
      A: [1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      B: [1, 1, 1, 1, 1, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5],
      C: [1, 1, 1, 1, 1, 1, 1, 3.2, 3.2, 3.2, 3.2, 3.2],
    });

    it('stores ratioContrib with the source at 0 and symptoms positive', () => {
      const pruner = new TreePruner();
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      // A has no upstream parent → no inherited energy → ratioContrib 0.
      expect(graph.collisionEnergy?.get('A')?.ratioContrib).toBe(0);
      // B and C inherit energy from an anomalous parent → ratioContrib > 0.
      expect(graph.collisionEnergy?.get('B')?.ratioContrib).toBeGreaterThan(0);
    });

    it('spends nothing on inherited energy, because the term is keyed on the hump SHAPE now', () => {
      // The term used to be `−collisionWeight × ratioContrib` and this fixture is the case it was built for: `A`
      // is the source and `B`/`C` inherit its energy. A previous revision re-keyed the term (docs/transient-guard-
      // evidence.md the earlier record), so a weight of TEN buys nothing here — no channel of this case is a hump, and the
      // ranking is the one the rest of the formula produces.
      const heavy = new TreePruner({ collisionWeight: 10.0 }).analyze(
        new TreePruner({ collisionWeight: 10.0 }).buildFaultGraph(callGraph, metrics),
        3,
      );
      const off = new TreePruner({ collisionWeight: 0 }).analyze(
        new TreePruner({ collisionWeight: 0 }).buildFaultGraph(callGraph, metrics),
        3,
      );
      expect(heavy.map((r) => r.serviceId)).toEqual(off.map((r) => r.serviceId));
      // …while the aggregation still REPORTS what it always reported: ratioContrib is a property of Q(f,f),
      // and no longer an entry the ranking spends.
      const graph = new TreePruner({ collisionWeight: 10.0 }).buildFaultGraph(callGraph, metrics);
      expect(graph.collisionShapes).toBeDefined();
      expect(graph.collisionShapes?.size).toBe(0);
      expect(graph.collisionEnergy?.get('A')?.ratioContrib).toBe(0);
      expect(graph.collisionEnergy?.get('B')?.ratioContrib).toBeGreaterThan(0);
    });

    it('records ratioContrib 0 when collision aggregation is disabled', () => {
      const pruner = new TreePruner({ enableCollisionAggregation: false });
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      expect(graph.collisionEnergy?.get('A')?.ratioContrib).toBe(0);
      expect(graph.collisionEnergy?.get('B')?.ratioContrib).toBe(0);
    });
  });

  describe('injectTimeMs handling', () => {
    it('forwards an explicit injectTimeMs onto the built graph', () => {
      const pruner = new TreePruner();
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({ A: [10, 10, 10], B: [10, 10, 10] });

      const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: 1_000_000 });

      expect(graph.injectTimeMs).toBe(1_000_000);
    });

    it('resolves injectTimeMs from the topology config when the per-call option omits it', () => {
      // The injection time resolves as options.injectTimeMs ?? topologyConfig
      // .injectTimeMs ?? 0. A non-null topology config is the second fallback;
      // the per-call options are omitted here so the config is consulted.
      const pruner = new TreePruner(undefined, { injectTimeMs: 2_000_000 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({ A: [10, 10, 10], B: [10, 10, 10] });

      const graph = pruner.buildFaultGraph(callGraph, metrics);

      expect(graph.injectTimeMs).toBe(2_000_000);
    });

    it('analyzes a graph whose injectTimeMs is undefined (temporal signal disabled)', () => {
      // `injectTimeMs` is optional on the graph type, so analyze must tolerate a
      // graph built externally that omits it (undefined ⇒ "unknown" ⇒ neutral).
      const pruner = new TreePruner({ defaultTopK: 3 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const noInject = { ...graph, injectTimeMs: undefined };

      const results = pruner.analyze(noInject, 3);

      expect(results.length).toBeGreaterThan(0);
    });

    it('analyzes a graph with all optional ranking signals absent', () => {
      // topoScores / riseScores / logScores / traceActivityScores are optional
      // graph fields; analyze must rank purely on self-anomaly when they are
      // all stripped (each signal's lookup falls back to neutral).
      const pruner = new TreePruner({ defaultTopK: 3 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const stripped = {
        ...graph,
        topoScores: undefined,
        riseScores: undefined,
        logScores: undefined,
        traceActivityScores: undefined,
      };

      const results = pruner.analyze(stripped, 3);

      expect(results.length).toBeGreaterThan(0);
      expect(results[0]!.serviceId).toBe('A');
    });
  });

  describe('topology edge cases', () => {
    it('falls back to fewest-children leaves when pruning leaves no true leaf', () => {
      // A ring with no detected cycles survives pruning intact (no weakest edge
      // is broken), leaving every node with out-degree ≥ 1 — i.e. no true leaf.
      // performTreeRCA must fall back to the fewest-children heuristic rather
      // than starting the bottom-up pass from an empty leaf set.
      const pruner = new TreePruner({ defaultTopK: 3 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
          ['C', 'A'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
        C: [10, 10, 10, 10, 30],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);
      const noCycles = { ...graph, detectedCycles: [] };

      const results = pruner.analyze(noCycles, 3);

      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.serviceId)).toBe(true);
    });

    it('scores an isolated node (no edges) with a neutral source prior', () => {
      // A service present in the call graph and metrics but connected by no
      // edge has zero causal neighbours; its source-likelihood prior must be
      // neutral (0) rather than dividing by zero.
      const pruner = new TreePruner({ defaultTopK: 5 });
      const callGraph = makeCallGraph(['A', 'B', 'C'], [['A', 'B']]);
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 50],
        C: [10, 10, 10, 10, 10],
      });
      const graph = pruner.buildFaultGraph(callGraph, metrics);

      const results = pruner.analyze(graph, 5);

      expect(results.length).toBeGreaterThan(0);
      expect(results.every((r) => r.serviceId)).toBe(true);
    });

    it('classifies a 3-parent convergence node as a bottleneck', () => {
      // A node with inDegree ≥ 3 and outDegree/inDegree ≤ 0.5 is a bottleneck
      // (many inputs, few outputs). The collision aggregator must label it as
      // such, and analyze must elevate its severity from the raw self-anomaly
      // band (D's own metric barely deviates → 'minor') to 'major', because a
      // convergence point has systemic impact even when its own metric is quiet.
      const pruner = new TreePruner({ defaultTopK: 5 });
      const callGraph = makeCallGraph(
        ['A', 'B', 'C', 'D', 'E'],
        [
          ['A', 'D'],
          ['B', 'D'],
          ['C', 'D'],
          ['D', 'E'],
        ],
      );
      const metrics = makeMetrics({
        A: [10, 11, 12, 10, 100],
        B: [10, 11, 12, 10, 90],
        C: [10, 11, 12, 10, 80],
        D: [10, 10, 10, 10, 12],
        E: [10, 10, 10, 10, 40],
      });

      const graph = pruner.buildFaultGraph(callGraph, metrics);

      expect(graph.collisionEnergy?.get('D')?.collisionType).toBe('bottleneck');

      const results = pruner.analyze(graph, 5);
      const dResult = results.find((r) => r.serviceId === 'D');
      expect(dResult).toBeDefined();
      expect(dResult!.faultType.severity).toBe('major');
    });
  });

  describe('rank-normalized self-anomaly base term', () => {
    it('gives the top-anomaly service a strictly positive finalScore under rank normalization', () => {
      // TrainTicket-style topologies (≥20 nodes) rank-normalize anomaly scores
      // to [0,1]; the top service maps to exactly 1.0. `Math.log(1.0) === 0`
      // used to collapse the base term so the strongest signal contributed
      // nothing and the ranking fell back to secondary signals or a
      // service-id tiebreak (the "0-score zombie" bothWrong failure). The base
      // term must stay strictly positive for the top anomaly so the magnitude
      // winner keeps a real advantage over its neighbours.
      const ids = Array.from({ length: 20 }, (_, i) => `svc-${i}`);
      const nodeData: Record<string, number[]> = {};
      for (let i = 0; i < 19; i++) {
        nodeData[ids[i]!] = [1, 1, 1, 1, 1, 1, 1, 1];
      }
      nodeData[ids[19]!] = [1, 1, 1, 1, 5, 5, 5, 5];

      const pruner = new TreePruner(undefined, { rankNormalization: true });
      const graph = pruner.buildFaultGraph(
        makeCallGraph(ids, [['svc-0', 'svc-1']]),
        makeMetrics(nodeData),
      );
      const results = pruner.analyze(graph, 20);

      const top = results[0]!;
      expect(top.serviceId).toBe('svc-19');
      expect(top.finalScore).toBeDefined();
      expect(top.finalScore!).toBeGreaterThan(0);
    });
  });
});

describe('TreePruner — failed-edge-direction signal', () => {
  // A caller that is failing against a callee: the two services are the two
  // roles the signal has to tell apart, and the direction is the whole point.
  const CALLER = 'ts-ui-dashboard';
  const CALLEE = 'ts-order-service';
  const GATEWAY = 'ts-gateway';
  const failedTraceEdges = [{ caller: CALLER, callee: CALLEE, failed: 10, baseline: 0 }];
  // The gate's second half needs an INBOUND rise on the rank-1 service, and the
  // dashboard is the root of the fixture's topology — so a third service calls
  // it. 400 / 1 = 400, inside the measured plateau ([240, 360] is where the
  // corpus's criterion holds; the constant is its midpoint, 300).
  const inboundLatency = [{ caller: GATEWAY, callee: CALLER, preMeanMs: 1, postMeanMs: 400 }];

  const makeCase = (
    /**
     * The rank-1 service's dominant metric. The gate reads it, so a fixture that
     * leaves it a resource series is a fixture of a case the term is REFUSED on —
     * which is the second half of this block rather than a variation of the first.
     */
    rankOneMetricLabel = 'http.server.request.duration',
  ): [ServiceCallGraph, MetricMap] => [
    makeCallGraph(
      [GATEWAY, CALLER, CALLEE],
      [
        [GATEWAY, CALLER],
        [CALLER, CALLEE],
      ],
    ),
    new Map<string, readonly TimeSeries[]>([
      // Both of these deviate after injection, so both are rankable candidates
      // and the ONLY thing that can separate their scores is the new term.
      [GATEWAY, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2])]],
      [CALLER, [makeTimeSeries(rankOneMetricLabel, [1, 1, 1, 1, 4, 4, 4, 4])]],
      [CALLEE, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 3, 3, 3, 3])]],
    ]),
  ];

  const scores = (
    pruner: TreePruner,
    options?: {
      failedTraceEdges: typeof failedTraceEdges;
      edgeLatency?: typeof inboundLatency;
    },
    rankOneMetricLabel?: string,
  ) => {
    const [callGraph, metrics] = makeCase(rankOneMetricLabel);
    const graph = pruner.buildFaultGraph(callGraph, metrics, options);
    const results = pruner.analyze(graph);
    return {
      graph,
      results,
      byService: new Map(results.map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  it('charges the CALLEE, not the emitter, in the graph it builds', () => {
    const pruner = new TreePruner();
    const { graph } = scores(pruner, { failedTraceEdges });

    expect(graph.failedEdgeScores?.get(CALLEE)).toBe(1);
    expect(graph.failedEdgeScores?.has(CALLER)).toBe(false);
  });

  it('is neutral at the default weight: the term charges nothing, whatever the flow does with the rows', () => {
    // This is the property that lets the field ship in the cache before the
    // signal is trusted: at weight 0 the presence of failed edges must be
    // unobservable THROUGH THE TERM, exactly like an absent field. The flow is
    // switched off for the score comparison because it reads the same rows for a
    // different reason — a previous revision turned it on by default — and a fixture
    // that left it on would attribute the flow's promotion to the term.
    const pruner = new TreePruner({ failureContainment: false });
    const without = scores(pruner);
    const withField = scores(pruner, { failedTraceEdges });

    expect(without.graph.failedEdgeScores?.size ?? 0).toBe(0);
    expect([...withField.byService.keys()]).toEqual([...without.byService.keys()]);
    for (const [serviceId, score] of withField.byService) {
      expect(score).toBeCloseTo(without.byService.get(serviceId)!, 12);
    }
    // …and the term is named and zero on every candidate in that same run, which is
    // what "charged nothing" means on the artifact rather than in the arithmetic.
    for (const result of withField.results) {
      expect(result.terms?.find((entry) => entry.name === 'failedEdge')?.contribution ?? 0).toBe(0);
    }
    // The shipped default differs in ORDER and in nothing else: the flow moves the
    // callee it is about, the scores do not move by a bit. Asserting both halves keeps
    // a future rescoring inside the flow from hiding behind the reordering.
    const shipped = scores(new TreePruner(), { failedTraceEdges });
    expect([...shipped.byService.keys()]).not.toEqual([...without.byService.keys()]);
    for (const [serviceId, score] of shipped.byService) {
      expect(score).toBeCloseTo(without.byService.get(serviceId)!, 12);
    }
  });

  it('raises the callee score by exactly the weight and leaves the caller alone', () => {
    // The term is `weight × score` with score in [0, 1], so with weight 1 and a
    // single charged callee the delta is exactly 1 — and the caller's own score
    // must not move, or the signal would be a re-weighting rather than a new
    // axis.
    //
    // The case is the one the term is ADMITTED on: its rank-1 carries a duration
    // dominant metric and an inbound rise of 400. Both halves are the fixture's,
    // and the two tests below are what make them load-bearing rather than
    // decoration.
    // The term-OFF pole, stated rather than inherited: the shipped default became 3 in a previous revision, so
    // `new TreePruner()` is no longer "without this term".
    const base = new TreePruner({ failedEdgeWeight: 0 });
    const enabled = new TreePruner({ failedEdgeWeight: 1 });
    const before = scores(base, { failedTraceEdges, edgeLatency: inboundLatency }).byService;
    const after = scores(enabled, { failedTraceEdges, edgeLatency: inboundLatency }).byService;

    expect(after.get(CALLEE)! - before.get(CALLEE)!).toBeCloseTo(1, 10);
    expect(after.get(CALLER)!).toBeCloseTo(before.get(CALLER)!, 12);
  });

  it('refuses the term on a rank-1 whose dominant metric is a RESOURCE series, whatever the rise', () => {
    // The oracle mutation, at the engine's own boundary: the same failures, the
    // same topology and a rise of 400 — an observably enormous one — and the term
    // must contribute NOTHING, because the only thing that changed is the name of
    // the metric that won the rank-1's anomaly. A gate that admitted this would
    // be reading the injected fault CLASS rather than an observable, which is the
    // defect that kept the term out of the engine for six iterations.
    // The term-OFF pole, stated rather than inherited: the shipped default became 3 in a previous revision, so
    // `new TreePruner()` is no longer "without this term".
    const base = new TreePruner({ failedEdgeWeight: 0 });
    const enabled = new TreePruner({ failedEdgeWeight: 1 });
    const before = scores(
      base,
      { failedTraceEdges, edgeLatency: inboundLatency },
      'cpu_usage',
    ).byService;
    const after = scores(
      enabled,
      { failedTraceEdges, edgeLatency: inboundLatency },
      'cpu_usage',
    ).byService;

    expect(after.get(CALLEE)!).toBeCloseTo(before.get(CALLEE)!, 12);
    expect(after.get(CALLER)!).toBeCloseTo(before.get(CALLER)!, 12);
  });

  it('refuses the term on a duration-dominant rank-1 whose rise is below the floor', () => {
    // The other half, isolated: the name admits and the MAGNITUDE does not. 40 is
    // below the plateau's lower bound (240) as well as below the constant (300),
    // so the case is refused at every point a reader could plausibly reconstruct
    // the rule from — the harmful types' median rise is 9.0, an order of magnitude
    // under even the smallest floor the corpus admits.
    // The term-OFF pole, stated rather than inherited: the shipped default became 3 in a previous revision, so
    // `new TreePruner()` is no longer "without this term".
    const base = new TreePruner({ failedEdgeWeight: 0 });
    const enabled = new TreePruner({ failedEdgeWeight: 1 });
    const slow = [{ caller: GATEWAY, callee: CALLER, preMeanMs: 10, postMeanMs: 400 }];
    const before = scores(base, { failedTraceEdges, edgeLatency: slow }).byService;
    const after = scores(enabled, { failedTraceEdges, edgeLatency: slow }).byService;

    expect(after.get(CALLEE)!).toBeCloseTo(before.get(CALLEE)!, 12);
  });

  it('reads the RANK-1 rise, not the term target’s — the subject is the engine’s own answer', () => {
    // A case where the two roles differ: the rank-1 (the dashboard) is slow by 400
    // and the term's own target (the order service) has NO inbound measurement at
    // all. Admitting on the target's rise would make the gate unobservable here;
    // admitting on the rank-1's is what the benchmark measured, and it is the only
    // subject that exists before the term is applied.
    // The term-OFF pole, stated rather than inherited: the shipped default became 3 in a previous revision, so
    // `new TreePruner()` is no longer "without this term".
    const base = new TreePruner({ failedEdgeWeight: 0 });
    const enabled = new TreePruner({ failedEdgeWeight: 1 });
    const before = scores(base, { failedTraceEdges, edgeLatency: inboundLatency });
    const after = scores(enabled, { failedTraceEdges, edgeLatency: inboundLatency });

    expect(after.graph.edgeLatencyByCallee?.get(CALLEE)).toBeUndefined();
    expect(after.byService.get(CALLEE)! - before.byService.get(CALLEE)!).toBeCloseTo(1, 10);
  });

  it('carries the weight into the shared RankingWeights contract', () => {
    // `toRankingWeights` is the serializable contract the offline optimizer
    // tunes against, so a signal missing from it is invisible to tuning — and
    // an omission there is silent, because the engine's own option keeps working.
    const weights = toRankingWeights({
      selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
      restartWeight: 0,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
      failedEdgeWeight: 0.5,
      latWeight: 0.25,
      poolMetricPenaltyWeight: 0,
      stabilityWeight: 0,
      selfTimeWeight: 0.9,
      emissionWeight: 0,
      victimWeight: 0.9,
      dualFamilyWeight: 0.7,
      podStateWeight: 0.6,
      latencyMagnitudeWeight: 0,

      tauWeight: 0,
      faultFreeWeight: 0,
    });

    expect(weights.failedEdgeWeight).toBe(0.5);
    expect(weights.latWeight).toBe(0.25);
  });

  it('keeps the weight OPTIONAL in the shared contract, so stored weight vectors still load', () => {
    // `TreePrunerOptions` requires the field (a caller must state it), but the
    // serializable `RankingWeights` keeps it optional: the optimizer persists
    // weight vectors, and a vector saved before this signal existed must still
    // be a valid input rather than a type error or a fabricated 0.
    const legacy: RankingWeights = {
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
    };

    expect(legacy.failedEdgeWeight).toBeUndefined();
    // Same contract for the latency weight: a vector stored before the term
    // existed must still load, and must NOT read as a fabricated 0.
    expect(legacy.latWeight).toBeUndefined();
  });

  it('keeps the latency weight optional in the shared contract too', () => {
    const legacy: RankingWeights = {
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
    };

    expect(legacy.latWeight).toBeUndefined();
  });
});

describe('TreePruner — ingress-abort evidence', () => {
  // gw -> entry -> leaf, with the entry the sole callee of the call-graph source. The caller's
  // `http.response.error_rate` rises while every server stays quiet and the entry's own
  // `http.server.request.duration` is flat — the registered conjunction in one fixture.
  const CALLER = 'ts-ui-dashboard';
  const ENTRY = 'ts-route-service';
  const LEAF = 'ts-travel-service';
  const callGraph = makeCallGraph(
    [CALLER, ENTRY, LEAF],
    [
      [CALLER, ENTRY],
      [ENTRY, LEAF],
    ],
  );
  const injectTimeMs = 240_000;
  const metrics: MetricMap = new Map([
    [CALLER, [makeTimeSeries('http.response.error_rate', [0, 0, 0, 0, 5, 5, 5, 5])]],
    [
      ENTRY,
      [
        makeTimeSeries('http.response.error_rate', [0, 0, 0, 0, 0, 0, 0, 0]),
        makeTimeSeries('http.server.request.duration', [10, 10, 10, 10, 10, 10, 10, 10]),
        makeTimeSeries('cpu_usage', [1, 1, 1, 1, 3, 3, 3, 3]),
      ],
    ],
    [
      LEAF,
      [
        makeTimeSeries('http.response.error_rate', [0, 0, 0, 0, 0, 0, 0, 0]),
        makeTimeSeries('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2]),
      ],
    ],
  ]);

  const run = (ingressAbortWeight: number) => {
    const pruner = new TreePruner({ ingressAbortWeight });
    const built = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs });
    return {
      built,
      byService: new Map(pruner.analyze(built).map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  it('credits the unique entry as an additive term at the option weight', () => {
    const off = run(0);
    const on = run(1);

    expect(off.built.ingressAbortScores).toBeUndefined();
    expect(on.built.ingressAbortScores?.get(ENTRY)).toBe(1);
    expect(on.built.ingressAbortScores?.has(CALLER)).toBe(false);
    expect(on.byService.get(ENTRY)! - off.byService.get(ENTRY)!).toBeCloseTo(1, 10);
    expect(on.byService.get(LEAF)!).toBeCloseTo(off.byService.get(LEAF)!, 12);
  });

  it('ships the ingress-abort term switched off in the engine default', () => {
    expect(DEFAULT_INGRESS_ABORT_WEIGHT).toBe(0);
    const pruner = new TreePruner();
    const built = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs });

    expect(built.ingressAbortScores).toBeUndefined();
  });
});

describe('TreePruner — container filesystem-rise term', () => {
  // The corpus signature in miniature: the FAULTED container's `container.filesystem.usage` steps from
  // 0.5 MB to 3.1 MB at the injection instant while its neighbours stay flat; the other signals are equal.
  const ROOT = 'ts-dashboard';
  const FAULTED = 'ts-travel-service';
  const QUIET = 'ts-order-service';
  const graph = makeCallGraph(
    [ROOT, FAULTED, QUIET],
    [
      [ROOT, FAULTED],
      [ROOT, QUIET],
    ],
  );
  const injectTimeMs = 240_000;
  const usage = (values: number[]): TimeSeries => ({
    label: 'container.filesystem.usage',
    timestamps: values.map((_, i) => i * 60000),
    values: Float64Array.from(values),
    unit: 'bytes',
  });
  const metrics: MetricMap = new Map([
    [ROOT, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 1, 1, 1, 1])]],
    [
      FAULTED,
      [
        makeTimeSeries('cpu_usage', [1, 1, 1, 1, 3, 3, 3, 3]),
        usage([0.5, 0.5, 0.5, 0.5, 3.1, 3.1, 3.1, 3.1]),
      ],
    ],
    [
      QUIET,
      [
        makeTimeSeries('cpu_usage', [1, 1, 1, 1, 3, 3, 3, 3]),
        usage([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]),
      ],
    ],
  ]);

  const run = (filesystemRiseWeight: number) => {
    const pruner = new TreePruner({ filesystemRiseWeight });
    const built = pruner.buildFaultGraph(graph, metrics, { injectTimeMs });
    const results = pruner.analyze(built);
    return {
      built,
      byService: new Map(results.map((r) => [r.serviceId, r.finalScore!])),
      terms: new Map(results.map((r) => [r.serviceId, r.terms!])),
    };
  };

  it('adds the saturated share at the option weight and leaves flat containers untouched', () => {
    const off = run(0);
    const on = run(3);

    expect(off.built.filesystemRiseScores).toBeUndefined();
    expect(on.built.filesystemRiseScores?.get(FAULTED)).toBe(1);
    expect(on.built.filesystemRiseScores?.get(QUIET)).toBe(0);
    expect(on.built.filesystemRiseScores?.get(ROOT)).toBe(0);
    expect(on.byService.get(FAULTED)! - off.byService.get(FAULTED)!).toBeCloseTo(3, 10);
    expect(on.byService.get(QUIET)!).toBeCloseTo(off.byService.get(QUIET)!, 12);

    const share = (serviceId: string) =>
      on.terms.get(serviceId)!.find((t) => t.name === 'filesystemRise')!.contribution;
    expect(share(FAULTED)).toBeCloseTo(3, 10);
    expect(share(QUIET)).toBe(0);
  });

  it('lifts the faulted container from rank 2 to rank 1 at the shipped FSE26 weight', () => {
    // Without the term the QUIET container wins on a tie-break; the faulted container's 3-point share
    // makes the ranking unambiguous.
    const on = run(3);
    const results = new TreePruner({ filesystemRiseWeight: 3 }).analyze(on.built);
    expect(results[0]?.serviceId).toBe(FAULTED);
  });

  it('ships the filesystem-rise term switched off in the engine default', () => {
    expect(DEFAULT_FILESYSTEM_RISE_WEIGHT).toBe(0);
    const pruner = new TreePruner();
    const built = pruner.buildFaultGraph(graph, metrics, { injectTimeMs });

    expect(built.filesystemRiseScores).toBeUndefined();
  });
});

describe('TreePruner — log callee-transfer term', () => {
  // The direction the error lines do not spell out: the CALLER emits the error line, but the path's
  // latency evidence sits on its callee's inbound edge, so the credit moves from reporter to callee.
  const ROOT = 'ts-root';
  const CALLER = 'ts-caller';
  const CALLEE = 'ts-callee';
  const graph = makeCallGraph(
    [ROOT, CALLER, CALLEE],
    [
      [ROOT, CALLER],
      [CALLER, CALLEE],
    ],
  );
  const metrics: MetricMap = new Map([
    [ROOT, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 5, 5, 5, 5])]],
    [CALLER, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 5, 5, 5, 5])]],
    [CALLEE, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 5, 5, 5, 5])]],
  ]);
  const logs = [{ timestamp: 0, service: CALLER, level: 'ERROR', isLogicException: true }];
  // CALLER's inbound edge clears the latency floor (rise 12) and keeps a share above 0.1; the edge into
  // CALLEE rises 40x and takes the case maximum, so CALLEE is the callee the log credit is routed to.
  const edgeLatency = [
    { caller: ROOT, callee: CALLER, preMeanMs: 10, postMeanMs: 120 },
    { caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 400 },
  ];

  const run = (logTransferWeight: number) => {
    const pruner = new TreePruner({ logTransferWeight });
    const built = pruner.buildFaultGraph(graph, metrics, { logs, edgeLatency });
    return {
      built,
      byService: new Map(pruner.analyze(built).map((r) => [r.serviceId, r.finalScore!])),
      terms: new Map(pruner.analyze(built).map((r) => [r.serviceId, r.terms!])),
    };
  };

  it('moves the caller log credit to the latency-max callee at the option weight', () => {
    const off = run(0);
    const on = run(0.75);

    expect(off.built.logTransferScores).toBeUndefined();
    expect(on.built.logScores?.get(CALLER)).toBe(1);
    expect(on.built.logTransferScores?.get(CALLER)).toBeCloseTo(-1, 12);
    expect(on.built.logTransferScores?.get(CALLEE)).toBeCloseTo(1, 12);
    expect(on.built.logTransferScores?.has(ROOT)).toBe(false);

    expect(on.byService.get(CALLEE)! - off.byService.get(CALLEE)!).toBeCloseTo(0.75, 10);
    expect(on.byService.get(CALLER)! - off.byService.get(CALLER)!).toBeCloseTo(-0.75, 10);
    expect(on.byService.get(ROOT)!).toBeCloseTo(off.byService.get(ROOT)!, 12);

    const transfer = (serviceId: string) =>
      on.terms.get(serviceId)!.find((t) => t.name === 'logTransfer')!.contribution;
    expect(transfer(CALLEE)).toBeCloseTo(0.75, 10);
    expect(transfer(CALLER)).toBeCloseTo(-0.75, 10);
    expect(transfer(ROOT)).toBe(0);
  });

  it('ships the log callee-transfer term switched off in the engine default', () => {
    expect(DEFAULT_LOG_TRANSFER_WEIGHT).toBe(0);
    const pruner = new TreePruner();
    const built = pruner.buildFaultGraph(graph, metrics, { logs, edgeLatency });

    expect(built.logTransferScores).toBeUndefined();
  });

  it('does not let the transfer flip the failed-edge gate admission', () => {
    // The gate's subject is the PRE-transfer champion. UP failed calls into CALLER, so failedEdgeWeight pays
    // CALLER; the transfer moves credit from CALLER to CALLEE and can make CALLEE the baseline head. CALLEE's
    // channel is duration-shaped and its inbound rise clears the absolute floor, so judging the gate on the
    // post-transfer head would admit the direction term and hand CALLER its weight-3 bonus — the exact shape of
    // `ts3-ts-order-other-service-loss-5ldf2c` (rank 1 -> 4 on FSE'26). The gate reads the no-transfer baseline:
    // its champion is CALLER, whose dominant metric is NOT duration-shaped, so it stays refused and CALLEE keeps
    // the head the transfer gave it.
    const UP = 'ts-up';
    const upstreamMetrics: MetricMap = new Map([
      [UP, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1])]],
      [CALLER, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 1, 5, 5, 5, 5, 5])]],
      [CALLEE, [makeTimeSeries('http.server.request.duration', [1, 1, 1, 1, 1, 4, 4, 4, 4, 4])]],
    ]);
    const upstreamGraph = makeCallGraph(
      [UP, CALLER, CALLEE],
      [
        [UP, CALLER],
        [CALLER, CALLEE],
      ],
    );
    const upstreamLatency = [
      { caller: UP, callee: CALLER, preMeanMs: 10, postMeanMs: 120 },
      { caller: CALLER, callee: CALLEE, preMeanMs: 1, postMeanMs: 400 },
    ];
    const upstreamLogs = [
      { timestamp: 0, service: CALLER, level: 'ERROR', isLogicException: true },
    ];
    const arm = (logTransferWeight: number) => {
      const pruner = new TreePruner({
        logTransferWeight,
        failedEdgeGateMode: 'absolute',
        containmentOrder: false,
        failureContainment: false,
        errorContainment: false,
      });
      const built = pruner.buildFaultGraph(upstreamGraph, upstreamMetrics, {
        logs: upstreamLogs,
        edgeLatency: upstreamLatency,
        failedTraceEdges: [{ caller: UP, callee: CALLER, failed: 100, baseline: 0 }],
      });
      return { built, results: pruner.analyze(built, 3) };
    };

    const off = arm(0);
    const on = arm(0.75);
    expect(off.results[0]!.serviceId).toBe(CALLER);
    expect(on.results[0]!.serviceId).toBe(CALLEE);
    // Refused branch: CALLER's failed-edge term carries weight 0, not the 3 the admitted branch would apply.
    const callerFailedEdge = on.results
      .find((result) => result.serviceId === CALLER)!
      .terms!.find((term) => term.name === 'failedEdge')!;
    expect(callerFailedEdge.weight).toBe(0);
    expect(
      on.results[0]!.terms!.find((term) => term.name === 'logTransfer')!.contribution,
    ).toBeCloseTo(0.75, 10);
  });
});

describe('TreePruner — per-edge latency-rise signal', () => {
  // The same two roles the failed-edge signal has to tell apart, but the
  // evidence is a DURATION rather than a failure count: the caller waited longer
  // on the callee. The direction is credited the same way — to the callee.
  const CALLER = 'ts-ui-dashboard';
  const CALLEE = 'ts-order-service';
  const edgeLatency = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 400 }];

  // Both services deviate after injection, so both are rankable candidates and
  // the ONLY thing that can separate their scores is the new term.
  const makeCase = (): [ServiceCallGraph, MetricMap] => [
    makeCallGraph([CALLER, CALLEE], [[CALLER, CALLEE]]),
    makeMetrics({
      [CALLER]: [1, 1, 1, 1, 4, 4, 4, 4],
      [CALLEE]: [1, 1, 1, 1, 3, 3, 3, 3],
    }),
  ];

  const scores = (pruner: TreePruner, options?: { edgeLatency: typeof edgeLatency }) => {
    const [callGraph, metrics] = makeCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics, options);
    return {
      graph,
      byService: new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  it('credits the CALLEE whose inbound latency rose, in the graph it builds', () => {
    // The caller recorded the duration, so the callee is the service that got
    // slower — the inverse of crediting whoever observed the slowness.
    const { graph } = scores(new TreePruner(), { edgeLatency });

    expect(graph.edgeLatencyScores?.get(CALLEE)).toBe(1);
    expect(graph.edgeLatencyScores?.has(CALLER)).toBe(false);
  });

  it('adds the entry fan-out excess as its own term at the option weight', () => {
    // gw -> entry -> leaf: gw is the call-graph source, so `entry` is the only node the term may
    // credit. Its inbound increment is 100 ms; its outbound edge to `leaf` carries 30 ms of it, so
    // `entry` keeps 70 ms and is the case maximum, 1. The weight 1 arm raises `entry` by exactly 1
    // and leaves the leaf's own score unchanged — the term is a new axis, not a re-weighting.
    const GW = 'ts-ui-dashboard';
    const ENTRY = 'ts-route-service';
    const LEAF = 'ts-travel-service';
    const graph = makeCallGraph(
      [GW, ENTRY, LEAF],
      [
        [GW, ENTRY],
        [ENTRY, LEAF],
      ],
    );
    const metrics = makeMetrics({
      [GW]: [1, 1, 1, 1, 4, 4, 4, 4],
      [ENTRY]: [1, 1, 1, 1, 5, 5, 5, 5],
      [LEAF]: [1, 1, 1, 1, 3, 3, 3, 3],
    });
    const latency = [
      { caller: GW, callee: ENTRY, preMeanMs: 10, postMeanMs: 110 },
      { caller: ENTRY, callee: LEAF, preMeanMs: 10, postMeanMs: 40 },
    ];
    const run = (fanoutLatencyWeight: number) => {
      const pruner = new TreePruner({ fanoutLatencyWeight });
      const built = pruner.buildFaultGraph(graph, metrics, { edgeLatency: latency });
      return {
        built,
        byService: new Map(pruner.analyze(built).map((r) => [r.serviceId, r.finalScore!])),
      };
    };

    const off = run(0);
    const on = run(1);

    expect(off.built.fanoutLatencyScores).toBeUndefined();
    expect(on.built.fanoutLatencyScores?.get(ENTRY)).toBe(1);
    expect(on.built.fanoutLatencyScores?.has(LEAF)).toBe(false);
    expect(on.byService.get(ENTRY)! - off.byService.get(ENTRY)!).toBeCloseTo(1, 10);
    expect(on.byService.get(LEAF)!).toBeCloseTo(off.byService.get(LEAF)!, 12);
  });

  it('stays silent on a case that carries failed edges, where the failure names the callee', () => {
    // The gate: a failed edge is direct evidence about the callee, and the entry's increment is its
    // propagated symptom. The same fixture that credits the entry without failed edges builds no
    // fan-out map once the case carries one.
    const GW = 'ts-ui-dashboard';
    const ENTRY = 'ts-route-service';
    const LEAF = 'ts-travel-service';
    const graph = makeCallGraph(
      [GW, ENTRY, LEAF],
      [
        [GW, ENTRY],
        [ENTRY, LEAF],
      ],
    );
    const metrics = makeMetrics({
      [GW]: [1, 1, 1, 1, 4, 4, 4, 4],
      [ENTRY]: [1, 1, 1, 1, 5, 5, 5, 5],
      [LEAF]: [1, 1, 1, 1, 3, 3, 3, 3],
    });
    const latency = [
      { caller: GW, callee: ENTRY, preMeanMs: 10, postMeanMs: 110 },
      { caller: ENTRY, callee: LEAF, preMeanMs: 10, postMeanMs: 40 },
    ];
    const pruner = new TreePruner({ fanoutLatencyWeight: 1 });
    const open = pruner.buildFaultGraph(graph, metrics, { edgeLatency: latency });
    const gated = pruner.buildFaultGraph(graph, metrics, {
      edgeLatency: latency,
      failedTraceEdges: [{ caller: ENTRY, callee: LEAF, failed: 3, baseline: 0 }],
    });

    expect(open.fanoutLatencyScores?.get(ENTRY)).toBe(1);
    expect(gated.fanoutLatencyScores).toBeUndefined();
  });

  it('credits nothing when one outbound child dominates the inbound increment', () => {
    // Same topology as the credit fixture, but the child edge rises 990 ms against an inbound 100 ms.
    // The shock entered below the entry: the dominance test drops it and the case carries no shares.
    const GW = 'ts-ui-dashboard';
    const ENTRY = 'ts-route-service';
    const LEAF = 'ts-travel-service';
    const graph = makeCallGraph(
      [GW, ENTRY, LEAF],
      [
        [GW, ENTRY],
        [ENTRY, LEAF],
      ],
    );
    const metrics = makeMetrics({
      [GW]: [1, 1, 1, 1, 4, 4, 4, 4],
      [ENTRY]: [1, 1, 1, 1, 5, 5, 5, 5],
      [LEAF]: [1, 1, 1, 1, 3, 3, 3, 3],
    });
    const latency = [
      { caller: GW, callee: ENTRY, preMeanMs: 10, postMeanMs: 110 },
      { caller: ENTRY, callee: LEAF, preMeanMs: 10, postMeanMs: 1000 },
    ];
    const pruner = new TreePruner({ fanoutLatencyWeight: 1 });
    const built = pruner.buildFaultGraph(graph, metrics, { edgeLatency: latency });

    expect(built.fanoutLatencyScores?.get(ENTRY)).toBeUndefined();
    expect(built.fanoutLatencyScores?.size ?? 0).toBe(0);
  });

  it('ships the fan-out term switched off in the engine default', () => {
    expect(DEFAULT_FANOUT_LATENCY_WEIGHT).toBe(0);
    const { graph } = scores(new TreePruner(), { edgeLatency });

    expect(graph.fanoutLatencyScores).toBeUndefined();
  });

  it('is neutral at weight 0: carrying the field changes no score', () => {
    // Weight 0 is the ABLATION (673 of 1422 on FSE'26), and it is the configuration
    // the converter shipped the field under before the signal was trusted: at weight
    // 0 the presence of latency records must be unobservable, exactly like an absent
    // field. The baseline is stated EXPLICITLY rather than inherited from the
    // constructor, because the shipped default is no longer 0 — a test that relied on
    // the default would silently stop testing this property the moment it changed.
    const pruner = new TreePruner({ latWeight: 0 });
    const without = scores(pruner);
    const withField = scores(pruner, { edgeLatency });

    expect(without.graph.edgeLatencyScores?.size ?? 0).toBe(0);
    expect([...withField.byService.keys()]).toEqual([...without.byService.keys()]);
    for (const [serviceId, score] of withField.byService) {
      expect(score).toBeCloseTo(without.byService.get(serviceId)!, 12);
    }
  });

  it('raises the callee score by exactly the weight and leaves the caller alone', () => {
    // The term is `weight × score` with score in [0, 1], so with weight 1 and a
    // single credited callee the delta is exactly 1 — and the caller's own score
    // must not move, or the term would be a re-weighting rather than a new axis.
    const before = scores(new TreePruner({ latWeight: 0 }), { edgeLatency }).byService;
    const after = scores(new TreePruner({ latWeight: 1 }), { edgeLatency }).byService;

    expect(after.get(CALLEE)! - before.get(CALLEE)!).toBeCloseTo(1, 10);
    expect(after.get(CALLER)!).toBeCloseTo(before.get(CALLER)!, 12);
  });

  it('applies the SHIPPED weight by default, and it is the exported one', () => {
    // The constructor's default is the published configuration, so it has to be the
    // measured, criterion-passing point rather than the ablation. Asserted against
    // the exported constant so the value has exactly one owner: a literal here would
    // be a second copy that could agree with itself while disagreeing with the CLI.
    const shipped = scores(new TreePruner(), { edgeLatency }).byService;
    const ablation = scores(new TreePruner({ latWeight: 0 }), { edgeLatency }).byService;

    expect(DEFAULT_LAT_WEIGHT).toBeGreaterThan(0);
    expect(shipped.get(CALLEE)! - ablation.get(CALLEE)!).toBeCloseTo(DEFAULT_LAT_WEIGHT, 12);
    expect(shipped.get(CALLER)!).toBeCloseTo(ablation.get(CALLER)!, 12);
  });

  it('applies the SHIPPED floor to every case under the every-case jurisdiction', () => {
    // The shipped configuration is the PAIR, and the floor is the half a reader is
    // least likely to expect: a default of 1 would credit a 2x rise just as the
    // previous release did, while the weight's default is now 18x larger. Under the
    // every-case jurisdiction a fixture whose rise is below the shipped floor must
    // score as if the term were off, and one above it must still be credited.
    expect(DEFAULT_LAT_MIN_RISE).toBeGreaterThan(1);
    const thin = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 20 }]; // 2x
    const thick = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 400 }]; // 40x
    const everyCase = { latFloorJurisdiction: 'every-case' as const };

    const off = scores(new TreePruner({ latWeight: 0, ...everyCase })).byService;
    const thinShipped = scores(new TreePruner(everyCase), { edgeLatency: thin }).byService;
    const thickShipped = scores(new TreePruner(everyCase), { edgeLatency: thick }).byService;

    expect(thinShipped.get(CALLEE)!).toBeCloseTo(off.get(CALLEE)!, 12);
    expect(thickShipped.get(CALLEE)! - off.get(CALLEE)!).toBeCloseTo(DEFAULT_LAT_WEIGHT, 12);
  });

  it('forwards the credit shape to the term, gated by the effective floor', () => {
    // Two callees under one caller: the champion's share is 1, the partial candidate's is
    // `log1p(4)/log1p(99)`. Convex contracts the partial under a floor of 2 (the gate), and
    // stays the identity at a floor of 1 where the gate refuses.
    const OTHER = 'ts-payment-service';
    const callGraph = makeCallGraph(
      [CALLER, CALLEE, OTHER],
      [
        [CALLER, CALLEE],
        [CALLER, OTHER],
      ],
    );
    const metrics = makeMetrics({
      [CALLER]: [1, 1, 1, 1, 4, 4, 4, 4],
      [CALLEE]: [1, 1, 1, 1, 3, 3, 3, 3],
      [OTHER]: [1, 1, 1, 1, 3, 3, 3, 3],
    });
    const latency = [
      { caller: CALLER, callee: CALLEE, preMeanMs: 1, postMeanMs: 100 },
      { caller: CALLER, callee: OTHER, preMeanMs: 1, postMeanMs: 5 },
    ];
    const build = (shape: 'linear' | 'convex', latMinRise: number) =>
      new TreePruner({
        latCreditShape: shape,
        latMinRise,
        latFloorJurisdiction: 'every-case',
      }).buildFaultGraph(callGraph, metrics, { edgeLatency: latency }).edgeLatencyScores!;
    const share = Math.log1p(4) / Math.log1p(99);

    expect(build('linear', 2).get(OTHER)).toBeCloseTo(share, 12);
    expect(build('convex', 2).get(OTHER)).toBeCloseTo(
      Math.pow(share, LAT_CREDIT_CONVEX_EXPONENT),
      12,
    );
    expect(build('convex', 2).get(CALLEE)).toBe(1);
    expect(build('convex', 1).get(OTHER)).toBeCloseTo(share, 12);
  });

  it('forwards the baseline shrink to the term, discounting the small-baseline callee', () => {
    // Same two callees as the shape test: rises 100x and 5x on 1 ms baselines. With a 3 ms
    // pseudocount the champion is credited (103/4) - 1 = 24.75 and the partial candidate
    // (8/4) - 1 = 1, so its share is log1p(1)/log1p(24.75) instead of log1p(4)/log1p(99).
    const OTHER = 'ts-payment-service';
    const callGraph = makeCallGraph(
      [CALLER, CALLEE, OTHER],
      [
        [CALLER, CALLEE],
        [CALLER, OTHER],
      ],
    );
    const metrics = makeMetrics({
      [CALLER]: [1, 1, 1, 1, 4, 4, 4, 4],
      [CALLEE]: [1, 1, 1, 1, 3, 3, 3, 3],
      [OTHER]: [1, 1, 1, 1, 3, 3, 3, 3],
    });
    const latency = [
      { caller: CALLER, callee: CALLEE, preMeanMs: 1, postMeanMs: 100 },
      { caller: CALLER, callee: OTHER, preMeanMs: 1, postMeanMs: 5 },
    ];
    const build = (latBaselineShrinkMs: number) =>
      new TreePruner({
        latBaselineShrinkMs,
        latCreditShape: 'linear',
        latMinRise: 1,
        latFloorJurisdiction: 'every-case',
      }).buildFaultGraph(callGraph, metrics, { edgeLatency: latency }).edgeLatencyScores!;

    const off = build(0);
    const shrunk = build(3);

    expect(off.get(OTHER)).toBeCloseTo(Math.log1p(4) / Math.log1p(99), 12);
    expect(shrunk.get(OTHER)).toBeCloseTo(Math.log1p(1) / Math.log1p(24.75), 12);
    expect(shrunk.get(OTHER)!).toBeLessThan(off.get(OTHER)!);
    expect(shrunk.get(CALLEE)).toBe(1);
  });

  it('masks the callee once the floor is above its rise, so the term is inert', () => {
    // The fixture's edge rises 10 -> 400, i.e. 40x. A floor of 100 removes that
    // callee from the signal entirely, so the term contributes nothing even at weight
    // 1 — which is the whole point of a floor: it is a precision knob on WHICH
    // evidence counts, independent of how much the surviving evidence counts for.
    // Pinned to `every-case`: under the shipped jurisdiction a floor ABOVE the case's
    // champion lowers to a relative bar and admits the champion, so the absolute
    // masking property this test is about is the `every-case` arm's.
    const everyCase = {
      latWeight: 1,
      latMinRise: 100,
      latFloorJurisdiction: 'every-case' as const,
    };
    const masked = scores(new TreePruner(everyCase), { edgeLatency }).byService;
    const noTerm = scores(new TreePruner({ latWeight: 0 }), { edgeLatency }).byService;

    expect(masked.get(CALLEE)!).toBeCloseTo(noTerm.get(CALLEE)!, 12);
    // And the graph itself carries no score for the callee, rather than a zeroed row.
    const { graph } = scores(
      new TreePruner({ latMinRise: 100, latFloorJurisdiction: 'every-case' }),
      { edgeLatency },
    );
    expect(graph.edgeLatencyScores?.size ?? 0).toBe(0);
  });

  it('admits a sub-floor rise when the case has no failed edges and no rise clears the floor', () => {
    // The shipped jurisdiction (`unadjudicated`): a 2x rise is below the calibrated
    // floor, so the floor would silence the whole channel on a case that carries no
    // failed-edge arbitration. The relative bar is half the champion's excess
    // (1 + 0.5 × 1 = 1.5), which admits the champion at its full slope.
    const thin = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 20 }]; // 2x
    const off = scores(new TreePruner({ latWeight: 0 })).byService;

    const admitted = scores(
      new TreePruner({ latWeight: 1, latFloorJurisdiction: 'unadjudicated' }),
      {
        edgeLatency: thin,
      },
    );

    expect(admitted.graph.edgeLatencyScores?.get(CALLEE)).toBe(1);
    expect(admitted.byService.get(CALLEE)! - off.get(CALLEE)!).toBeCloseTo(1, 10);
  });

  it('keeps a weak rival masked below half the champion excess under the jurisdiction', () => {
    // Three candidates: the champion rises 2x, a weak rival 1.4x and a weaker 1.1x.
    // Champion excess is 1, half is 0.5, so the relative bar is 1.5: only the
    // champion survives, and the weak rival stays absent from the score map rather
    // than present with a zero.
    const CALLER1 = 'ts-travel-service';
    const WEAK = 'ts-seat-service';
    const WEAKER = 'ts-consign-service';
    const [callGraph, metrics] = ((): [ServiceCallGraph, MetricMap] => [
      makeCallGraph(
        [CALLER, CALLER1, CALLEE, WEAK, WEAKER],
        [
          [CALLER, CALLEE],
          [CALLER1, WEAK],
          [CALLER1, WEAKER],
        ],
      ),
      makeMetrics({
        [CALLER]: [1, 1, 1, 1, 4, 4, 4, 4],
        [CALLER1]: [1, 1, 1, 1, 4, 4, 4, 4],
        [CALLEE]: [1, 1, 1, 1, 3, 3, 3, 3],
        [WEAK]: [1, 1, 1, 1, 3, 3, 3, 3],
        [WEAKER]: [1, 1, 1, 1, 3, 3, 3, 3],
      }),
    ])();
    const rises = [
      { caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 20 }, // 2x
      { caller: CALLER1, callee: WEAK, preMeanMs: 10, postMeanMs: 14 }, // 1.4x < 1.5
      { caller: CALLER1, callee: WEAKER, preMeanMs: 10, postMeanMs: 11 }, // 1.1x < 1.5
    ];
    const pruner = new TreePruner({ latWeight: 1, latFloorJurisdiction: 'unadjudicated' });
    const graph = pruner.buildFaultGraph(callGraph, metrics, { edgeLatency: rises });

    expect(graph.edgeLatencyScores?.get(CALLEE)).toBe(1);
    expect(graph.edgeLatencyScores?.has(WEAK)).toBe(false);
    expect(graph.edgeLatencyScores?.has(WEAKER)).toBe(false);
  });

  it('restores the calibrated floor when the case carries failed trace edges', () => {
    // A failed edge is the direction channel's arbitration: the calibrated floor
    // applies unchanged, so the same 2x rise it would mask is still masked.
    const thin = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 20 }]; // 2x
    const failedTraceEdges = [{ caller: CALLER, callee: CALLEE, failed: 3, baseline: 0 }];
    const pruner = new TreePruner({ latWeight: 1, latFloorJurisdiction: 'unadjudicated' });
    const [callGraph, metrics] = makeCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics, {
      edgeLatency: thin,
      failedTraceEdges,
    });

    expect(graph.edgeLatencyScores?.size ?? 0).toBe(0);
  });

  it('leaves a rise above the calibrated floor untouched by the jurisdiction', () => {
    // The jurisdiction only lowers the floor on cases the calibration cannot see:
    // with a 40x champion (above 10.3) the calibrated floor applies as always, so
    // both jurisdictions produce the same graph score.
    const thick = [{ caller: CALLER, callee: CALLEE, preMeanMs: 10, postMeanMs: 400 }];
    const unadjudicated = scores(new TreePruner({ latFloorJurisdiction: 'unadjudicated' }), {
      edgeLatency: thick,
    }).graph;
    const everyCase = scores(new TreePruner({ latFloorJurisdiction: 'every-case' }), {
      edgeLatency: thick,
    }).graph;

    expect(unadjudicated.edgeLatencyScores?.get(CALLEE)).toBe(1);
    expect(everyCase.edgeLatencyScores?.get(CALLEE)).toBe(1);
  });

  it('is independent of the failed-edge weight it mirrors', () => {
    // The two terms gate separate signals: a run can carry the latency term with
    // the failed-edge signal off, which is the configuration this axis is
    // measured in. If they shared a gate, that run would be impossible.
    const withLatOnly = scores(new TreePruner({ latWeight: 1 }), { edgeLatency }).byService;
    const base = scores(new TreePruner({ latWeight: 0 })).byService;

    expect(withLatOnly.get(CALLEE)! - base.get(CALLEE)!).toBeCloseTo(1, 10);
  });
});

describe('TreePruner — DB-connection-pool dominance penalty', () => {
  // Two candidates that differ ONLY in which series won their anomaly maximum: the
  // one whose pool series dominates is the service the term is about, and the other
  // exists so "no other service moves" is a measurement rather than a claim.
  const POOL = 'ts-consign-service';
  const OTHER = 'ts-order-service';

  /** The pool service carries both series and the pool one wins; the other has cpu only. */
  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        POOL,
        [
          makeTimeSeries('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2]),
          // A far larger post-injection level, so this series wins the maximum.
          makeTimeSeries(`${POOL_METRIC_PREFIX}use_time.max`, [1, 1, 1, 1, 900, 900, 900, 900]),
        ],
      ],
      [OTHER, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 4, 4, 4, 4])]],
    ]);
    return [makeCallGraph([POOL, OTHER], [[OTHER, POOL]]), metrics];
  };

  const scores = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics);
    return {
      graph,
      byService: new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  it('marks the pool-dominant service in the graph it builds, and only that one', () => {
    const { graph } = scores(new TreePruner());

    expect(graph.poolMetricScores?.get(POOL)).toBe(1);
    expect(graph.poolMetricScores?.get(OTHER)).toBe(0);
  });

  it('applies the SHIPPED weight by default, and it is the exported measured one', () => {
    // The constructor's default is the published configuration, so it has to be the
    // measured, criterion-passing point rather than the ablation — and it is asserted
    // against the exported constant so the number has one owner. A literal here would
    // be a second copy that could agree with itself while disagreeing with the CLI.
    const shipped = scores(new TreePruner()).byService;
    const off = scores(new TreePruner({ poolMetricPenaltyWeight: 0 })).byService;

    expect(DEFAULT_POOL_METRIC_PENALTY_WEIGHT).toBeGreaterThan(0);
    expect(off.get(POOL)! - shipped.get(POOL)!).toBeCloseTo(DEFAULT_POOL_METRIC_PENALTY_WEIGHT, 10);
    expect(shipped.get(OTHER)!).toBeCloseTo(off.get(OTHER)!, 12);
  });

  it('LOWERS the pool-dominant service by exactly the weight and moves nobody else', () => {
    // A new axis, not a re-weighting: the credited service loses exactly the weight
    // and every other candidate's score is untouched. The weight is stated
    // explicitly rather than inherited, so this keeps testing the property after the
    // default is flipped.
    const weight = 0.25;
    const before = scores(new TreePruner({ poolMetricPenaltyWeight: 0 })).byService;
    const after = scores(new TreePruner({ poolMetricPenaltyWeight: weight })).byService;

    expect(before.get(POOL)! - after.get(POOL)!).toBeCloseTo(weight, 10);
    expect(after.get(OTHER)!).toBeCloseTo(before.get(OTHER)!, 12);
  });

  it('treats a graph with NO dominance recorded as unpenalised', () => {
    // A `FaultPropagationGraph` may legally omit the map (it is optional on the shared
    // contract), and the term must then be exactly 0 rather than subtract from every
    // service: "not recorded" is not "not pool-dominant" applied backwards.
    const [callGraph, metrics] = makeCase();
    const pruner = new TreePruner({ poolMetricPenaltyWeight: 0.25 });
    const graph = pruner.buildFaultGraph(callGraph, metrics);
    const withoutField = { ...graph, poolMetricScores: undefined };
    const penalised = new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!]));
    const plain = new Map(pruner.analyze(withoutField).map((r) => [r.serviceId, r.finalScore!]));

    expect(plain.get(POOL)! - penalised.get(POOL)!).toBeCloseTo(0.25, 10);
  });

  it('carries the weight into the serializable weight vector', () => {
    // Every weight is stated explicitly: the vector is the optimizer's contract, so a
    // test that spread the engine's private options would stop compiling (and had
    // already stopped saying anything about which values it checked).
    const weights: RankingWeights = toRankingWeights({
      selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
      restartWeight: 0,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
      failedEdgeWeight: 0,
      latWeight: 0,
      poolMetricPenaltyWeight: 0.0679,
      stabilityWeight: 0,
      selfTimeWeight: 0.9,
      emissionWeight: 0,
      victimWeight: 0.9,
      dualFamilyWeight: 0.7,
      podStateWeight: 0.6,
      latencyMagnitudeWeight: 0,

      tauWeight: 0,
      faultFreeWeight: 0,
    });

    expect(weights.poolMetricPenaltyWeight).toBe(0.0679);
  });

  it('reads a legacy weight vector without the key as OFF, never as a fabricated 0', () => {
    // A stored vector written before this term existed must keep meaning "off" — and
    // the field has to stay optional on the shared contract for that to be sayable.
    const legacy: RankingWeights = {
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
    };
    const weights = toRankingWeights({
      selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
      sourceWeight: 0,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: legacy.logWeight,
      restartWeight: 0,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
      failedEdgeWeight: 0,
      latWeight: 0,
      poolMetricPenaltyWeight: 0,
      stabilityWeight: 0,
      selfTimeWeight: 0.9,
      emissionWeight: 0,
      victimWeight: 0.9,
      dualFamilyWeight: 0.7,
      podStateWeight: 0.6,
      latencyMagnitudeWeight: 0,

      tauWeight: 0,
      faultFreeWeight: 0,
    });

    // The CONTRACT keeps the field optional, so a vector stored before this term
    // existed simply does not carry it — and reading it yields `undefined`, never a
    // fabricated 0 that would claim the term was measured and disabled.
    expect(legacy.poolMetricPenaltyWeight).toBeUndefined();
    // What the PRODUCER emits is a different statement: `toRankingWeights` takes the
    // option as required, so it always writes the number.
    expect(weights.poolMetricPenaltyWeight).toBe(0);
  });

  describe('temporal prior — the shape decides what the term says, the weight how much', () => {
    /**
     * Three services in one call chain, their dominant metric crossing at successive
     * samples after the injection: A first, then B, then C — and deliberately UNEVENLY
     * spaced, with C three samples behind B.
     *
     * The spacing is the fixture's point, not a detail. Two services that cross one
     * sample apart and a third that crosses much later is what separates the two shapes:
     * an evenly spaced field makes min-max-in-the-delay and linear-in-the-rank the same
     * function, and a test built on one would report "the shapes agree" as if that were
     * a property of the shapes rather than of the fixture.
     *
     * The `injectTimeMs` anchor is what makes any of this measurable, and it is passed
     * through the graph options rather than declared in the fixture — the engine reads
     * it once and reuses it for the onset anchor, the log window and the graph.
     */
    const ANCHOR = 120000;
    const callGraph = makeCallGraph(
      ['A', 'B', 'C'],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    const metrics = makeMetrics({
      A: [10, 10, 10, 50, 50, 50, 50, 50],
      B: [10, 10, 10, 10, 50, 50, 50, 50],
      C: [10, 10, 10, 10, 10, 10, 10, 50],
    });
    /** Every candidate's ranking score, by service. */
    const scores = (options: ConstructorParameters<typeof TreePruner>[0]): Map<string, number> => {
      const pruner = new TreePruner(options);
      const graph = pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: ANCHOR });
      return new Map(
        pruner
          .analyze(graph, 3)
          .flatMap((result) =>
            result.finalScore === undefined ? [] : [[result.serviceId, result.finalScore] as const],
          ),
      );
    };

    /**
     * The baseline is stated EXPLICITLY rather than inherited from the constructor.
     *
     * The shipped weight is no longer 0, so a test that used `new TreePruner()` as its
     * "term off" arm would silently stop testing anything the moment the default moved
     * — the arms would differ by a shape and both would carry the term. `OFF` is the
     * ablation as a number, not as an omission.
     */
    const OFF = { temporalWeight: 0 } as const;

    it('is inert at weight 0 whatever the shape says', () => {
      // The property that let the shape be enrolled, screened and dispatched BEFORE a
      // weight was chosen: the term is multiplied by the weight, so at 0 the shape's
      // own opinion cannot reach a score. Asserted against a pruner that never mentions
      // either field, so this cannot pass by comparing two spellings of one default.
      const baseline = scores(OFF);
      for (const onsetShape of ONSET_SHAPES) {
        expect([...scores({ temporalWeight: 0, onsetShape })].sort()).toEqual([...baseline].sort());
      }
    });

    it('ships the term OFF, which is the recorded point after the golden rejected it', () => {
      // The pair SHIPPED once — at `0.036552` with `earliest-only` — and was reverted: it
      // gained 4 cases of 1422 on FSE'26 with zero regressed fault types and moved six of
      // the nine RCAEval golden cells, two of them by ~41pp (the fse26-onset-verdict benchmark note).
      // So the default is the ablation, and that is a MEASUREMENT rather than an absence.
      expect(DEFAULT_TEMPORAL_WEIGHT).toBe(0);
      expect([...scores(undefined)]).toEqual([...scores(OFF)]);
      expect([
        ...scores({ temporalWeight: DEFAULT_TEMPORAL_WEIGHT, onsetShape: DEFAULT_ONSET_SHAPE }),
      ]).toEqual([...scores(OFF)]);
      // The candidate is MEASURABLE, not erased: at its recorded weight the first mover
      // gains exactly that weight, which is the arithmetic the FSE'26 +4 was a consequence
      // of. A test that only asserted "0 is 0" would leave the rejection unverifiable.
      const candidate = scores({ temporalWeight: 0.036552, onsetShape: 'earliest-only' });
      expect(candidate.get('A')! - scores(OFF).get('A')!).toBeCloseTo(0.036552, 12);
      // And at the shipped weight the ranking is pure self-anomaly again, which is what the
      // golden suite requires.
      expect(scores(undefined).get('B')!).toBeGreaterThan(scores(undefined).get('A')!);
    });

    it('credits the first mover, and ONLY the first mover, by exactly the weight', () => {
      // Every shape maps a case to slopes, and the score is `base + w × slope`. The
      // assertion is therefore arithmetic: A is the first mover, so it gains exactly the
      // weight; B and C are not the boundary set, so they do not move at all. A term
      // that moved anybody else would be a reweighting, not this axis.
      const baseline = scores(OFF);
      const credited = scores({ temporalWeight: 1, onsetShape: 'earliest-only' });

      expect(credited.get('A')! - baseline.get('A')!).toBeCloseTo(1, 12);
      expect(credited.get('B')!).toBeCloseTo(baseline.get('B')!, 12);
      expect(credited.get('C')!).toBeCloseTo(baseline.get('C')!, 12);
    });

    it('is not symmetric under reversal, which is what makes the direction testable', () => {
      // The premise is that cause precedes effect. If crediting whoever moved LAST
      // helped as much, the signal would be a proxy for "extreme onset" rather than for
      // order — so the reversed shape must credit the OTHER end, and the screen's
      // control arm is only meaningful because this holds.
      const baseline = scores(OFF);
      const reversed = scores({ temporalWeight: 1, onsetShape: 'latest-only' });

      expect(reversed.get('C')! - baseline.get('C')!).toBeCloseTo(-1, 12);
      expect(reversed.get('A')!).toBeCloseTo(baseline.get('A')!, 12);
    });

    it('reads the RANK in the order shape, so a far outlier cannot flatten the credit', () => {
      // The delays are 60000 / 120000 / 300000 ms, so the engine's original shape —
      // min-max in the DELAY — gives B an earliness of 0.75 and therefore a slope of
      // 0.5, while C sits alone at the far end. The rank shape spaces the same three
      // services evenly. Both are reported by the screen, and they are different
      // statements about the case, which is why the screen sweeps the menu.
      const baseline = scores(OFF);
      const engine = scores({ temporalWeight: 1, onsetShape: 'earliness' });
      const byRank = scores({ temporalWeight: 1, onsetShape: 'order' });

      expect(engine.get('A')! - baseline.get('A')!).toBeCloseTo(1, 12);
      expect(engine.get('B')! - baseline.get('B')!).toBeCloseTo(0.5, 12);
      expect(engine.get('C')! - baseline.get('C')!).toBeCloseTo(-1, 12);
      expect(byRank.get('A')! - baseline.get('A')!).toBeCloseTo(1, 12);
      expect(byRank.get('B')! - baseline.get('B')!).toBeCloseTo(0, 12);
      expect(byRank.get('C')! - baseline.get('C')!).toBeCloseTo(-1, 12);
    });
  });
});

describe('TreePruner — decisive-stability prior', () => {
  // Two candidates that differ ONLY in the dispersion of their dominant series: the steadier one is
  // the service the term is about, and the other exists so "no other service moves" is a
  // measurement rather than a claim. The series are deliberately UNEVEN in spread — a fixture with
  // two equally noisy series would make the rank term trivially equal to any magnitude term.
  const STABLE = 'ts-consign-service';
  const NOISY = 'ts-order-service';

  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      // Both series RISE after the injection (so both are candidates at all) and differ only in how
      // evenly: cv ≈ 0.33, below the 0.5 threshold the bonus is gated at, so this bonus is exactly 0.
      [STABLE, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2])]],
      // cv ≈ 1.33, above it, so its bonus is `min(cv, 1.5) × 0.05` and the term ranks it last.
      [NOISY, [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 7, 11, 7, 11])]],
    ]);
    return [makeCallGraph([STABLE, NOISY], [[NOISY, STABLE]]), metrics];
  };

  const scores = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics);
    return {
      graph,
      byService: new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  /** The same graph with the term's own field removed, so "inert" is against its ABSENCE. */
  const withoutField = (): ReadonlyMap<string, number> => {
    const [callGraph, metrics] = makeCase();
    const graph = new TreePruner().buildFaultGraph(callGraph, metrics);
    return new Map(
      new TreePruner()
        .analyze({ ...graph, stabilityScores: undefined })
        .map((r) => [r.serviceId, r.finalScore!]),
    );
  };

  it('carries the RANK of the decisive dispersion bonus in the graph it builds', () => {
    // Credit is attributed to the right service: the one whose dominant metric is the steadier.
    const { graph } = scores(new TreePruner());

    expect(graph.stabilityScores?.get(STABLE)).toBe(1);
    expect(graph.stabilityScores?.get(NOISY)).toBe(0);
  });

  it('ships the measured point, and the constructor default IS that point', () => {
    // Read from the exported constant: the number has one owner and a literal here would be a
    // second copy. Asserted rather than merely used, because the whole class of tests that used
    // `new TreePruner()` as their "term off" arm silently stops testing anything the day the
    // default flips — this is the assertion that says which side of that day we are on.
    expect(DEFAULT_STABILITY_WEIGHT).toBe(0.007352);
    const shipped = scores(new TreePruner()).byService;
    const ablated = scores(new TreePruner({ stabilityWeight: 0 })).byService;

    // So `new TreePruner()` is the SHIPPED arm now, not the ablation: a test that inherited the
    // constructor default as its "term off" would silently have both arms carrying the term.
    expect(shipped.get(STABLE)!).not.toBeCloseTo(ablated.get(STABLE)!, 12);
    expect(shipped.get(STABLE)! - ablated.get(STABLE)!).toBeCloseTo(DEFAULT_STABILITY_WEIGHT, 10);
    expect(shipped.get(NOISY)!).toBeCloseTo(ablated.get(NOISY)!, 12);
  });

  it('is inert at weight 0 even with the field present, against a pruner that never mentions it', () => {
    // Against the graph WITHOUT the map, not against another spelling of the same default: the
    // second would pass while both spellings drifted together.
    const zero = scores(new TreePruner({ stabilityWeight: 0 })).byService;
    const absent = withoutField();

    expect(zero.get(STABLE)!).toBeCloseTo(absent.get(STABLE)!, 12);
    expect(zero.get(NOISY)!).toBeCloseTo(absent.get(NOISY)!, 12);
  });

  it('RAISES the steadier service by exactly the weight and moves nobody else', () => {
    // A new axis, not a re-weighting. The weight is stated explicitly rather than inherited, so
    // this keeps testing the property after the default is flipped.
    const weight = 0.25;
    const before = scores(new TreePruner({ stabilityWeight: 0 })).byService;
    const after = scores(new TreePruner({ stabilityWeight: weight })).byService;

    expect(after.get(STABLE)! - before.get(STABLE)!).toBeCloseTo(weight, 10);
    expect(after.get(NOISY)!).toBeCloseTo(before.get(NOISY)!, 12);
  });
});

describe('TreePruner — the PRISM pooling axis', () => {
  // The option exists to make PRISM's SECOND combination function reachable from the engine.
  // `combinePrismScore` implemented both poolings and the standalone evaluator dispatched them
  // (`run-prism.ts --pooling conjunctive`), but the engine's single call site omitted the argument
  // — so `conjunctive`, the only pooling that resolves the code-level block in the controlled
  // head-to-head, could not be selected by any engine configuration, any ablation row or any
  // dispatch. These assertions are the reach, and they are exact rather than directional.
  const BOTH = 'ts-order-service';
  const EXT_ONLY = 'ts-ui-dashboard';

  // Eight points at one-minute spacing, injected halfway: the first four are the clean baseline and
  // the last four the post-fault window, which is the split `deviationZScore` needs.
  const INJECT_MS = 4 * 60000;

  /**
   * One candidate anomalous in BOTH channels and one in the EXTERNAL channel alone.
   *
   * The asymmetry PRISM is built on, and the fixture is chosen so the two poolings cannot agree:
   * with a constant baseline the z-score falls back to the relative change, so `BOTH` reads
   * S^I = S^E = 3 and `EXT_ONLY` reads S^I = 0, S^E = 4. Additive gives 6 − log1p(6) against
   * 4 − log1p(4) — the external-only symptom is still a candidate. Conjunctive gates it to
   * min(0, 4) = 0, so it is not.
   */
  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        BOTH,
        [
          makeTimeSeries('cpu_usage', [1, 1, 1, 1, 4, 4, 4, 4]),
          makeTimeSeries('latency', [1, 1, 1, 1, 4, 4, 4, 4]),
        ],
      ],
      [
        EXT_ONLY,
        [
          makeTimeSeries('cpu_usage', [1, 1, 1, 1, 1, 1, 1, 1]),
          makeTimeSeries('latency', [1, 1, 1, 1, 5, 5, 5, 5]),
        ],
      ],
    ]);
    return [makeCallGraph([BOTH, EXT_ONLY], [[EXT_ONLY, BOTH]]), metrics];
  };

  const build = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    return pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT_MS });
  };

  const scores = (pruner: TreePruner): Map<string, number> => {
    const graph = build(pruner);
    return new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!]));
  };

  it('ships the additive pooling, and the option default IS that value', () => {
    // Read from the owner constant rather than restated: the value is quoted by the engine's option
    // surface and by the reported configuration line, and a literal here would be a second copy.
    expect(isPrismPooling(DEFAULT_PRISM_POOLING)).toBe(true);
    expect(DEFAULT_PRISM_POOLING).toBe('additive');
    // And the map the engine builds without naming a pooling is the map the constant names.
    expect([...build(new TreePruner()).prismScores!]).toEqual([
      ...build(new TreePruner({ prismPooling: DEFAULT_PRISM_POOLING })).prismScores!,
    ]);
  });

  it('FORWARDS the option to the primitive, which is the defect this axis repairs', () => {
    // The reach assertion, and the one that fails on the pre-repair engine: the call site omitted
    // the argument, so `prismWeight` carried a score built ADDITIVELY whatever the pruner was
    // configured with, and both maps below were identical.
    const additive = build(new TreePruner({ prismPooling: 'additive' })).prismScores!;
    const conjunctive = build(new TreePruner({ prismPooling: 'conjunctive' })).prismScores!;

    // The both-channel service is the maximum under either pooling, so it pins the normalisation.
    expect(additive.get(BOTH)).toBe(1);
    expect(conjunctive.get(BOTH)).toBe(1);
    // The external-only symptom: a candidate additively, and gated to zero conjunctively. The exact
    // zero is the asymmetry stated as a hard prior, and it is why the two maps cannot be equal.
    expect(additive.get(EXT_ONLY)).toBeGreaterThan(0);
    expect(conjunctive.get(EXT_ONLY)).toBe(0);
    expect(conjunctive.get(EXT_ONLY)).not.toBe(additive.get(EXT_ONLY));
  });

  it('moves the cited candidate by exactly the weight when the pooling flips', () => {
    // A behavioural reading of the same reach, base-independent: `finalScore` carries an
    // unweighted `log1p(selfAnomaly)` term, so the delta is measured rather than the absolute
    // value. Weight 1 makes the delta the difference of the two normalised PRISM scores.
    const weight = 1;
    const before = scores(new TreePruner({ prismWeight: weight, prismPooling: 'additive' }));
    const after = scores(new TreePruner({ prismWeight: weight, prismPooling: 'conjunctive' }));
    const prismAdditive = build(new TreePruner({ prismPooling: 'additive' })).prismScores!;
    const prismConjunctive = build(new TreePruner({ prismPooling: 'conjunctive' })).prismScores!;

    expect(after.get(EXT_ONLY)! - before.get(EXT_ONLY)!).toBeCloseTo(
      weight * (prismConjunctive.get(EXT_ONLY)! - prismAdditive.get(EXT_ONLY)!),
      10,
    );
    expect(after.get(BOTH)! - before.get(BOTH)!).toBeCloseTo(0, 10);
    // And the moved one really moved down by the whole of its score, so the assertion is not a
    // tautology over two equal numbers.
    expect(Math.abs(after.get(EXT_ONLY)! - before.get(EXT_ONLY)!)).toBeGreaterThan(0.1);
  });

  it('is inert while the signal is off, which is why it cannot move a published number', () => {
    // `prismWeight` ships at 0, so the pooling is inert at the shipped configuration — the property
    // that makes enrolling this axis a change to the option surface rather than to any measurement.
    // The shipped side is read from the DEFAULT map the engine builds without naming a pooling.
    expect([...build(new TreePruner()).prismScores!].length).toBeGreaterThan(0);
    const additive = scores(new TreePruner({ prismPooling: 'additive' }));
    const conjunctive = scores(new TreePruner({ prismPooling: 'conjunctive' }));
    const shipped = scores(new TreePruner());
    expect([...conjunctive.entries()]).toEqual([...additive.entries()]);
    expect([...shipped.entries()]).toEqual([...additive.entries()]);
  });

  it('states the pooling on the vocabulary the union owns, not a second spelling', () => {
    // The option's own type is the union, and the vocabulary it is read against is the core census
    // — so a runner cannot describe a pooling the primitive does not implement. The reach is
    // exercised above; this asserts the NAME, because `--onset-shape` and `--log-signal-mode` both
    // once parsed against hand-written pairs that were subsets of the engine's union.
    expect(Object.keys(PRISM_POOLINGS).sort()).toEqual(['additive', 'conjunctive']);
    for (const member of Object.keys(PRISM_POOLINGS) as (keyof typeof PRISM_POOLINGS)[]) {
      expect(isPrismPooling(member)).toBe(true);
      // Building with each member is accepted rather than falling back, which is what "the union
      // is the accepted set" means for an option with no runtime guard of its own.
      expect(() => build(new TreePruner({ prismPooling: member }))).not.toThrow();
    }
  });
});

describe('the score breakdown — the total IS its terms', () => {
  /**
   * A graph with several terms live at once, so the identity below is asserted on a breakdown that is really
   * a sum rather than on a single-term array that any implementation would satisfy.
   */
  const ranked = () => {
    const pruner = new TreePruner({
      defaultTopK: 4,
      temporalWeight: DEFAULT_TEMPORAL_WEIGHT,
      logWeight: 0.4,
      topoWeight: 0.2,
      collisionWeight: 0.3,
      stabilityWeight: DEFAULT_STABILITY_WEIGHT,
      latWeight: DEFAULT_LAT_WEIGHT,
      latMinRise: DEFAULT_LAT_MIN_RISE,
      poolMetricPenaltyWeight: DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
      prismPooling: DEFAULT_PRISM_POOLING,
    });
    const callGraph = makeCallGraph(
      ['A', 'B', 'C', 'D'],
      [
        ['A', 'B'],
        ['B', 'C'],
        ['A', 'D'],
      ],
    );
    const metrics = makeMetrics({
      A: [10, 11, 10, 100, 140],
      B: [10, 11, 12, 60, 70],
      C: [10, 10, 11, 40, 42],
      D: [10, 10, 10, 10, 11],
    });
    return pruner.analyze(pruner.buildFaultGraph(callGraph, metrics), 4);
  };

  it('sums to `finalScore` EXACTLY, to the last bit, on every result', () => {
    // `toBe` and not `toBeCloseTo`: the terms and the total come from one assembly, so any difference at all
    // is the two drifting apart rather than a rounding artefact — and a breakdown that adds up approximately
    // is a description of a different score. This is the invariant the field exists to carry.
    const results = ranked();
    expect(results.length).toBeGreaterThan(1);
    for (const r of results) {
      expect(r.finalScore, `${r.serviceId} must carry a score`).toBeDefined();
      expect(r.terms, `${r.serviceId} must carry its terms`).toBeDefined();
      expect(sumScoreTerms(r.terms!), `${r.serviceId}: terms must sum to finalScore`).toBe(
        r.finalScore,
      );
    }
  });

  it('breaks the score into MORE than one live term, so the identity is not trivially satisfied', () => {
    // Non-vacuity, and it is the failure mode a single-term array would hide: an implementation that emitted
    // only the base term would pass the identity above on every graph, for the wrong reason.
    const nonZero = new Set<string>();
    for (const r of ranked()) {
      for (const t of r.terms!) if (t.contribution !== 0) nonZero.add(t.name);
    }
    expect(nonZero.size).toBeGreaterThan(2);
    expect([...nonZero]).toContain('selfAnomalyLog1p');
  });

  it('names every term, and carries NEGATIVE contributions where the formula subtracts', () => {
    // A breakdown that reported magnitudes would sum to something else, so a negative contribution is evidence
    // the sign convention travelled with the term rather than being re-applied by a reader.
    //
    // The example used to be `collision`, whose share of a node's energy was a PENALTY; a previous revision re-keyed
    // that term on the hump shape and it now CREDITS, so the convention is asserted on the families that still
    // subtract: the pool-dominance penalty (here) and PRISM's victim mask. A fixture that kept pointing at
    // `collision` would have gone on passing for the opposite reason.
    const results = ranked();
    const names = results[0]!.terms!.map((t) => t.name);
    for (const n of names) expect(typeof n).toBe('string');
    expect(new Set(names).size).toBe(names.length);
    const pruner = new TreePruner({
      defaultTopK: 2,
      poolMetricPenaltyWeight: DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
    });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['POOL', 'OTHER'], [['OTHER', 'POOL']]),
      new Map<string, readonly TimeSeries[]>([
        [
          'POOL',
          [
            makeTimeSeries('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2]),
            makeTimeSeries(`${POOL_METRIC_PREFIX}use_time.max`, [1, 1, 1, 1, 900, 900, 900, 900]),
          ],
        ],
        ['OTHER', [makeTimeSeries('cpu_usage', [1, 1, 1, 1, 4, 4, 4, 4])]],
      ]),
    );
    const pool = pruner
      .analyze(graph, 2)
      .find((r) => r.serviceId === 'POOL')!
      .terms!.find((t) => t.name === 'pool')!;
    expect(pool.contribution).toBeLessThan(0);
    expect(pool.contribution).toBeCloseTo(-DEFAULT_POOL_METRIC_PENALTY_WEIGHT * 1, 12);
  });

  it('emits the breakdown on EVERY result, not only the winner', () => {
    // The attribution a benchmark needs compares the truth's terms with the WINNER's, and the winner is by
    // definition not the miss — so a breakdown carried only on the top-1 would make the comparison impossible
    // on exactly the cases it exists for.
    const results = ranked();
    expect(results.every((r) => r.terms !== undefined && r.terms.length > 0)).toBe(true);
  });

  it('names the term set EXACTLY, so a term added to the formula cannot go missing from the breakdown', () => {
    // The identity above is satisfied by any array whose sum is the total, including one that silently DROPPED
    // a term from both sides — and that is the failure the identity alone cannot see. So the population is
    // enumerated: these are the terms `finalScore(v)` is made of, in the formula's order, and a term added to
    // the ranking weights without a line here fails this test rather than entering the total unaccounted for.
    // The list is deliberately not counted in prose: it was called "the five" once, then "the ten", then "the
    // sixteen", and each of those sentences was wrong within two iterations.
    expect(ranked()[0]!.terms!.map((t) => t.name)).toEqual([
      'selfAnomalyLog1p',
      'source',
      'temporal',
      'collision',
      'topo',
      'log',
      'restart',
      'logTransfer',
      'rise',
      'trace',
      'prism',
      'failedEdge',
      'lat',
      'fanout',
      'ingressAbort',
      'filesystemRise',
      'pool',
      'stability',
      'faultFree',
      'selfTime',
      'emission',
      'victim',
      'dualFamily',
      'podState',
      'tau',
      // A previous revision: the latency-magnitude term, appended last in `performTreeRCA` after the tau term.
      'latencyMagnitude',
      // A previous revision: appended rather than inserted, because the term is appended in `performTreeRCA` — it is
      // built from a SECOND cache (`gatedCache`) that wraps the first, so the prior is the last row of every
      // breakdown. It appears at the shipped weight of 0 on the rule every zero-weight term here follows: an
      // absent row would make `classifyTermZero` report an ENTRY absence for a term the formula holds.
      'labelPrior',
    ]);
  });
});

describe('classifyTermZero — the six mechanisms, and the order they are tested in', () => {
  it('names a zero WEIGHT first, because it is the only cause that licenses no inference', () => {
    // The order is the design rather than a preference: a zero weight forces the zero on its own, so reporting
    // an absence instead would send a reader to the graph for a fact that lives in the configuration — and
    // reporting an ENTRY absence for a source that is not there at all would send them to a map that does not
    // exist. Every combination collapses to WEIGHT_ZERO, including the three source states.
    expect(classifyTermZero(0, 'PRESENT', false)).toBe('WEIGHT_ZERO');
    expect(classifyTermZero(0, 'MAP_ABSENT', false)).toBe('WEIGHT_ZERO');
    expect(classifyTermZero(0, 'MAP_EMPTY', false)).toBe('WEIGHT_ZERO');
    expect(classifyTermZero(0, 'ENTRY_ABSENT', false)).toBe('WEIGHT_ZERO');
    expect(classifyTermZero(0, 'PRESENT', true)).toBe('WEIGHT_ZERO');
  });

  it('separates the three levels an absence can happen at', () => {
    // "The producer never ran" against "the producer ran and emitted nothing" against "the producer emitted a
    // tier and this candidate is not in it". Same field, three different pieces of work, and a record that
    // merged any two of them could not be split later without another run — which is why the EMPTY tier is
    // reported as its own cause rather than as an entry absence: an entry absence asserts the map carries
    // OTHER candidates, and an empty map carries none.
    expect(classifyTermZero(0.5, 'MAP_ABSENT', false)).toBe('INPUT_MAP_ABSENT');
    expect(classifyTermZero(0.5, 'MAP_EMPTY', false)).toBe('INPUT_MAP_EMPTY');
    expect(classifyTermZero(0.5, 'ENTRY_ABSENT', false)).toBe('INPUT_ENTRY_ABSENT');
  });

  it('names a gate separately, because a masked zero had a non-zero value behind it', () => {
    // `MASKED` is not `VALUE_ZERO` with a different label: the input was present and non-zero and the formula
    // declined it, which is a fact about the formula rather than about the evidence.
    expect(classifyTermZero(0.5, 'PRESENT', true)).toBe('MASKED');
    expect(classifyTermZero(0.5, 'PRESENT', false)).toBe('VALUE_ZERO');
  });
});

describe('the cause a zero term carries — and the ones it cannot carry', () => {
  /** A four-node chain with several weight families live, so more than one cause kind appears. */
  const build = (over: Partial<ConstructorParameters<typeof TreePruner>[0]> = {}) => {
    const pruner = new TreePruner({
      defaultTopK: 4,
      logWeight: 0.4,
      topoWeight: 0.2,
      ...over,
    });
    const callGraph = makeCallGraph(
      ['A', 'B', 'C', 'D'],
      [
        ['A', 'B'],
        ['B', 'C'],
        ['A', 'D'],
      ],
    );
    const metrics = makeMetrics({
      A: [10, 11, 10, 100, 140],
      B: [10, 11, 12, 60, 70],
      C: [10, 10, 11, 40, 42],
      D: [10, 10, 10, 10, 11],
    });
    return pruner.analyze(pruner.buildFaultGraph(callGraph, metrics), 4);
  };
  const term = (name: string, results = build()) =>
    results[0]!.terms!.find((t) => t.name === name)!;

  it('carries a cause if and only if the contribution is zero, on every term of every result', () => {
    // The partition, asserted rather than assumed: a cause on a live term would invite a reader to treat a term
    // that decided something as a term that did not, and a zero WITHOUT one is precisely the case this whole
    // field exists to eliminate.
    const results = build();
    let zeros = 0;
    for (const r of results) {
      for (const t of r.terms!) {
        if (t.contribution === 0) {
          expect(t.cause, `${t.name} is zero and must say why`).toBeDefined();
          zeros += 1;
        } else {
          expect(
            t.cause,
            `${t.name} contributed ${t.contribution} and must not claim a cause`,
          ).toBeUndefined();
          expect(t.source).toBeUndefined();
          expect(t.mask).toBeUndefined();
        }
      }
    }
    // Non-vacuity: a graph where nothing is zero would satisfy the loop by never entering either branch.
    expect(zeros).toBeGreaterThan(0);
  });

  it('reports WEIGHT_ZERO for a term whose configured weight is 0, whatever the graph holds', () => {
    // `topoWeight` is 0 here and the graph DOES carry `topoScores` (the builder computes them), so the zero is
    // a configuration fact and is reported as one even though an absence would have been a plausible story.
    const t = term('topo', build({ topoWeight: 0 }));
    expect(t.contribution).toBe(0);
    expect(t.cause).toBe('WEIGHT_ZERO');
    // And it names no source: the field a reader would go and look at is not the reason.
    expect(t.source).toBeUndefined();
  });

  it('records the two FACTORS of every measured term, so one run can answer a question about the weight', () => {
    // A contribution is the product of a weight and a value, and `weight === 0` and `value === 0` produce the same
    // product — which is why fourteen terms that ship switched off had never been comparable: the breakdown
    // reported all of them as `WEIGHT_ZERO` with no number beside them, and "this term would have added 0.4 here"
    // was invisible in every artifact. The factors are recorded now, and the invariant that makes them usable is
    // that the product RECONSTRUCTS the contribution exactly — a counterfactual `score + Δw × slope` is only exact
    // if the slope it multiplies is the one the score was built from.
    const results = build({ topoWeight: 0 });
    let dormantWithFactors = 0;
    let live = 0;
    for (const r of results) {
      for (const t of r.terms!) {
        if (t.weight === undefined) {
          // No measurement, so no factors: an absent entry, an empty tier and a missing map are claims about the
          // input, and a slope of 0 would be the different claim that the input was read and was zero.
          expect(t.slope, `${t.name} has no weight and must have no slope`).toBeUndefined();
          continue;
        }
        expect(t.slope, `${t.name} has a weight and must carry its slope`).toBeDefined();
        expect(t.contribution, `${t.name}: weight × slope must reconstruct the contribution`).toBe(
          t.weight * t.slope!,
        );
        if (t.weight === 0) dormantWithFactors += 1;
        else live += 1;
      }
    }
    // Non-vacuity in both directions: a graph where every term were live, or where none carried a factor, would
    // satisfy the loop without ever testing the pair.
    expect(dormantWithFactors).toBeGreaterThan(0);
    expect(live).toBeGreaterThan(0);
  });

  it('records no factors for a dormant term whose source the graph does not carry', () => {
    // The READINESS question, which the cause cannot answer while the weight is zero: `classifyTermZero` reports
    // `WEIGHT_ZERO` before it looks at the input — correctly, because the weight forces the zero on its own — so a
    // term that has no input at all and one that has a measurement are the same record unless the factors
    // distinguish them. They do: a measured input carries a slope and an unmeasured one carries nothing.
    const pruner = new TreePruner({ defaultTopK: 4, topoWeight: 0 });
    const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
    const graph = pruner.buildFaultGraph(
      callGraph,
      makeMetrics({ A: [1, 1, 9, 9], B: [1, 1, 2, 2] }),
    );
    const stripped = { ...graph, topoScores: undefined };
    const absent = pruner.analyze(stripped, 2)[0]!.terms!.find((x) => x.name === 'topo')!;
    expect(absent.cause).toBe('WEIGHT_ZERO');
    expect(absent.slope).toBeUndefined();
    // …and the SAME term on a graph that carries the map records the value it read, even though the weight makes
    // its contribution zero either way.
    const present = pruner.analyze(graph, 2)[0]!.terms!.find((x) => x.name === 'topo')!;
    expect(present.cause).toBe('WEIGHT_ZERO');
    expect(present.weight).toBe(0);
    expect(typeof present.slope).toBe('number');
  });

  it('reports the LEVEL of the absence, and names the field', () => {
    // With a non-zero weight and no injected map, the term reads `topoScores` and the whole map is missing —
    // which is `INPUT_MAP_ABSENT`, not an entry absence and not a zero weight.
    const graph = (() => {
      const pruner = new TreePruner({ defaultTopK: 4, traceWeight: 1 });
      const callGraph = makeCallGraph(['A', 'B'], [['A', 'B']]);
      return pruner.buildFaultGraph(callGraph, makeMetrics({ A: [1, 1, 9, 9], B: [1, 1, 2, 2] }));
    })();
    const pruner = new TreePruner({ defaultTopK: 4, traceWeight: 1 });
    // `traceActivityScores` is removed rather than emptied: an absent map, an EMPTY one and a non-empty one
    // that simply does not carry this candidate are the same thing to the LOOKUP and three different things to
    // the record, which is the distinction this test is about.
    const stripped: typeof graph = { ...graph, traceActivityScores: undefined };
    const t = pruner.analyze(stripped, 2)[0]!.terms!.find((x) => x.name === 'trace')!;
    expect(t.contribution).toBe(0);
    expect(t.cause).toBe('INPUT_MAP_ABSENT');
    expect(t.source).toBe('traceActivityScores');
    // An EMPTY map is a producer that RAN and had nothing, which is a fact about the whole tier rather than
    // about this candidate. Filing it as an entry absence would assert that the map carries other candidates —
    // a statement an empty map contradicts, and one that sends the reader to the per-candidate measurement
    // when the missing thing is the tier itself.
    const emptied: typeof graph = { ...graph, traceActivityScores: new Map() };
    const e = pruner.analyze(emptied, 2)[0]!.terms!.find((x) => x.name === 'trace')!;
    expect(e.cause).toBe('INPUT_MAP_EMPTY');
    expect(e.source).toBe('traceActivityScores');
    // And a NON-EMPTY map that does not carry this candidate is the only thing `INPUT_ENTRY_ABSENT` means: the
    // tier was emitted, it carries other services, and this one is absent from it. Without this arm the new
    // member would have replaced the old one instead of joining it.
    const partial: typeof graph = { ...graph, traceActivityScores: new Map([['B', 1]]) };
    const a = pruner.analyze(partial, 2).find((r) => r.serviceId === 'A')!;
    const p = a.terms!.find((x) => x.name === 'trace')!;
    expect(p.contribution).toBe(0);
    expect(p.cause).toBe('INPUT_ENTRY_ABSENT');
    expect(p.source).toBe('traceActivityScores');
  });

  it('reports a MASKED zero when the gate declined a value that was not zero', () => {
    // `rise` is the only term gated INSIDE the score: a collapse is penalised only when the service emitted no
    // logic exception. Injected directly because the gate is a property of the formula's composition rather
    // than of the graph builder, and this test is about the RECORD the composition produces.
    const pruner = new TreePruner({ defaultTopK: 3, riseWeight: 0.6, logWeight: 0.4 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      // Both nodes deviate, so A is a SCORED candidate: a flat series would leave it out of the ranking
      // entirely and the test would be asking about a term on a result that does not exist.
      makeMetrics({ A: [10, 10, 10, 10, 20], B: [10, 10, 10, 10, 12] }),
    );
    const injected: typeof graph = {
      ...graph,
      // A direction BELOW the neutral 0.5 is a collapse; the log signal fires on the same service, which is
      // exactly the condition the gate turns on.
      riseScores: new Map([
        ['A', 0.2],
        ['B', 0.9],
      ]),
      logScores: new Map([
        ['A', 5],
        ['B', 0],
      ]),
      // A is a self-caused logic thrower, so its collapse is the source's own crash and the gate masks it.
      deepestExceptions: new Map([['A', 'LogicException']]),
    };
    const t = pruner
      .analyze(injected, 2)
      .find((r) => r.serviceId === 'A')!
      .terms!.find((x) => x.name === 'rise')!;
    expect(t.contribution).toBe(0);
    expect(t.cause).toBe('MASKED');
    expect(t.mask).toBe('logicExceptionGate');
    // The value behind the mask was NOT zero: `2 × (0.2 − 0.5) = −0.6`. A record that called this `VALUE_ZERO`
    // would be describing evidence that never existed.
    expect(2 * (0.2 - 0.5)).not.toBe(0);
  });

  it('penalises a collapse whose logScore came from a non-logic row (silent symptom)', () => {
    // A previous revision bug 1: the rise gate's `hasLogicException` must come from the deepest-exception
    // set (self-caused logic rows only), NOT from `logScore > 0`. In `all`/`logicHttpLog` modes a
    // propagated HTTP row is admitted into logScores, so a symptom with no logic exception of its
    // own would otherwise have its collapse penalty neutralised — the exact opposite of the gate's
    // contract ("collapse is penalised only when the service has NO logic exception"). Here A has
    // logScore 5 but an EMPTY deepest-exception map, so its collapse MUST be penalised (negative
    // contribution, not MASKED).
    const pruner = new TreePruner({ defaultTopK: 3, riseWeight: 0.6, logWeight: 0 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({ A: [10, 10, 10, 10, 20], B: [10, 10, 10, 10, 12] }),
    );
    const injected: typeof graph = {
      ...graph,
      riseScores: new Map([
        ['A', 0.2],
        ['B', 0.9],
      ]),
      logScores: new Map([
        ['A', 5],
        ['B', 0],
      ]),
      // No self-caused logic exception: the logScore above came from a propagated HTTP row.
      deepestExceptions: new Map(),
    };
    const t = pruner
      .analyze(injected, 2)
      .find((r) => r.serviceId === 'A')!
      .terms!.find((x) => x.name === 'rise')!;
    expect(t.cause).not.toBe('MASKED');
    expect(t.contribution).toBeLessThan(0);
  });

  it('reports VALUE_ZERO for a source that is present and carries a genuine zero', () => {
    const pruner = new TreePruner({ defaultTopK: 3, prismWeight: 0.5 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({ A: [1, 1, 9, 9], B: [1, 1, 2, 2] }),
    );
    const injected: typeof graph = {
      ...graph,
      prismScores: new Map([
        ['A', 0],
        ['B', 0.7],
      ]),
    };
    const results = pruner.analyze(injected, 2);
    const a = results.find((r) => r.serviceId === 'A')!.terms!.find((x) => x.name === 'prism')!;
    expect(a.contribution).toBe(0);
    expect(a.cause).toBe('VALUE_ZERO');
    expect(a.source).toBeUndefined();
    // The other side of the same map is live, which is what makes this a value and not a field absence.
    const b = results.find((r) => r.serviceId === 'B')!.terms!.find((x) => x.name === 'prism')!;
    expect(b.contribution).toBe(0.5 * 0.7);
    expect(b.cause).toBeUndefined();
  });

  it('never reports an absence on the base term, so its zero can only be a real one', () => {
    // `selfAnomalyLog1p` has no configurable weight and its source carries every scored node, so two of the
    // five causes are unreachable by construction — asserted so that a later edit making one of them reachable
    // fails here rather than silently filing a base-term zero under a configuration or a graph fact.
    const pruner = new TreePruner({ defaultTopK: 3 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({
        A: [0, 0, 0, 0, 0],
        B: [1, 1, 9, 9, 9],
      }),
    );
    const base = pruner
      .analyze(graph, 3)
      .map((r) => r.terms!.find((t) => t.name === 'selfAnomalyLog1p')!);
    expect(base.length).toBeGreaterThan(0);
    for (const t of base) {
      expect(t.cause === 'INPUT_MAP_ABSENT' || t.cause === 'INPUT_ENTRY_ABSENT').toBe(false);
      expect(t.cause === 'WEIGHT_ZERO').toBe(false);
    }
  });
});

describe('the gated term — a decline, a neutral direction and a missing map are three answers', () => {
  /** A two-node graph whose `rise` and `log` sources are injected, so the gate's inputs are exact. */
  const withRise = (
    rise: ReadonlyMap<string, number> | undefined,
    logs: ReadonlyMap<string, number>,
  ) => {
    const pruner = new TreePruner({ defaultTopK: 2, riseWeight: 0.5, logWeight: 0.4 });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({ A: [10, 10, 10, 10, 20], B: [10, 10, 10, 10, 12] }),
    );
    // The gate reads the deepest-exception set, not logScore>0: services whose injected logScore
    // is positive stand for self-caused logic throwers, so mirror them into that set. A service with
    // logScore 0 emits no logic exception and is left out.
    const logicThrowers = new Map(
      [...logs].filter(([, score]) => score > 0).map(([service]) => [service, 'LogicException']),
    );
    return pruner
      .analyze({ ...graph, riseScores: rise, logScores: logs, deepestExceptions: logicThrowers }, 2)
      .find((r) => r.serviceId === 'A')!
      .terms!.find((t) => t.name === 'rise')!;
  };

  it('separates a DECLINED value from a NEUTRAL one, which the gate alone cannot do', () => {
    // Both contribute zero and only one of them is the gate's doing. The directions differ — a collapse the
    // gate declined against the exactly-neutral 0.5 — and reporting the second as `MASKED` would describe a
    // value the engine never had.
    const declined = withRise(new Map([['A', 0.2]]), new Map([['A', 5]]));
    expect(declined).toMatchObject({
      contribution: 0,
      cause: 'MASKED',
      mask: 'logicExceptionGate',
    });
    const neutral = withRise(new Map([['A', 0.5]]), new Map([['A', 5]]));
    expect(neutral.contribution).toBe(0);
    expect(neutral.cause).toBe('VALUE_ZERO');
    expect(neutral.mask).toBeUndefined();
  });

  it('reports a missing MAP even though the formula substitutes a neutral direction for it', () => {
    // The substitution keeps the RANKING identical to a case with no rise field, and it must not keep the
    // RECORD identical: "the field is absent" and "the field is present and neutral" are different facts about
    // the case, and only the first one is about the data tier.
    const absent = withRise(undefined, new Map([['A', 5]]));
    expect(absent.contribution).toBe(0);
    expect(absent.cause).toBe('INPUT_MAP_ABSENT');
    expect(absent.source).toBe('riseScores');
  });

  it('leaves a RISE live, with no cause at all', () => {
    const risen = withRise(new Map([['A', 0.9]]), new Map([['A', 0]]));
    expect(risen.contribution).toBe(0.5 * 2 * (0.9 - 0.5));
    expect(risen.cause).toBeUndefined();
  });
});

describe('TreePruner — self-time prior', () => {
  // Every pruner below states the OTHER axis explicitly at 0, because this block measures one term against
  // a fixed background: a previous revision enrolled the topological deduction, and a test whose background moved
  // under it would still be green while asserting a different comparison than the one it was written for.
  // The failure this term exists for, in its smallest form: a CALLEE breaks and a CALLER's own response
  // time rises with it, because a caller's latency CONTAINS its callees'. The two services carry the
  // same channel and differ only in how much of the rise is theirs — the callee created all of it, the
  // caller created none, and a maximum-over-metrics anomaly cannot tell those apart.
  const CALLER = 'ts-food-service';
  const SOURCE = 'ts-consign-service';

  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      // 10 → 30 ms: 3×, entirely inherited from the callee below.
      [CALLER, [makeTimeSeries('latency-90', [10, 10, 10, 10, 30, 30, 30, 30])]],
      // 10 → 50 ms: 5×, and it has no callee at all — nothing downstream can have created it.
      [SOURCE, [makeTimeSeries('latency-90', [10, 10, 10, 10, 50, 50, 50, 50])]],
    ]);
    return [makeCallGraph([CALLER, SOURCE], [[CALLER, SOURCE]]), metrics];
  };

  const scores = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics);
    return {
      graph,
      byService: new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!])),
    };
  };

  /**
   * A case with POPULATED degree classes, which is what the fleet scope needs in order to be readable at all.
   *
   * Two callers with one callee each and two leaves, so every node has exactly one structural peer. The shares
   * come out `{SOURCE: 1, QUIET: 0, CALLER: 0, PEER_CALLER: 1}`: the caller whose rise is entirely inherited
   * scores the same as the service that never moved, and a maximum-over-metrics anomaly cannot tell them apart.
   */
  const QUIET = 'ts-route-service';
  const PEER_CALLER = 'ts-price-service';
  const fleetCase = (): { callGraph: ServiceCallGraph; metrics: MetricMap } => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      [CALLER, [makeTimeSeries('latency-90', [10, 10, 10, 10, 30, 30, 30, 30])]],
      [SOURCE, [makeTimeSeries('latency-90', [10, 10, 10, 10, 50, 50, 50, 50])]],
      // Flat: a level of zero, which is a MEASURED zero and therefore share 0 rather than an absence.
      [QUIET, [makeTimeSeries('latency-90', [10, 10, 10, 10, 10, 10, 10, 10])]],
      [PEER_CALLER, [makeTimeSeries('latency-90', [10, 10, 10, 10, 40, 40, 40, 40])]],
    ]);
    const callGraph = makeCallGraph(
      [CALLER, SOURCE, QUIET, PEER_CALLER],
      [
        [CALLER, SOURCE],
        [PEER_CALLER, QUIET],
      ],
    );
    return { callGraph, metrics };
  };

  /** The same graph with the term's own field removed, so "inert" is measured against its ABSENCE. */
  const withoutField = (): ReadonlyMap<string, number> => {
    const [callGraph, metrics] = makeCase();
    const graph = new TreePruner({ topoDiscount: 0 }).buildFaultGraph(callGraph, metrics);
    return new Map(
      new TreePruner({ topoDiscount: 0 })
        .analyze({ ...graph, selfTimeScores: undefined })
        .map((r) => [r.serviceId, r.finalScore!]),
    );
  };

  it('carries the SHARE in the graph it builds: all of it at the leaf, none of it at the caller', () => {
    const { graph } = scores(new TreePruner({ topoDiscount: 0, selfTimeWeight: 1 }));

    expect(graph.selfTimeScores?.get(SOURCE)).toBe(1);
    // The caller's rise is smaller than its callee's, so nothing it has is self-created.
    expect(graph.selfTimeScores?.get(CALLER)).toBe(0);
  });

  it('builds NO map at weight 0 — the shipped path does not pay for a term it does not use', () => {
    // Not merely "the term contributes 0": at the shipped weight the map is never constructed, which is
    // what makes the shipped ranking bit-identical by construction rather than by arithmetic.
    const { graph } = scores(new TreePruner({ topoDiscount: 0, selfTimeWeight: 0 }));

    expect(graph.selfTimeScores).toBeUndefined();
  });

  it('is inert at weight 0 against a pruner that never mentions it', () => {
    const zero = scores(new TreePruner({ topoDiscount: 0, selfTimeWeight: 0 })).byService;
    const absent = withoutField();

    expect(zero.get(SOURCE)!).toBeCloseTo(absent.get(SOURCE)!, 12);
    expect(zero.get(CALLER)!).toBeCloseTo(absent.get(CALLER)!, 12);
  });

  it('RAISES the service whose transport rise it created by exactly the weight, and nobody else', () => {
    // A new axis rather than a re-weighting, and stated at an explicit weight so the property survives any
    // future enrolment of a shipped default.
    const weight = 0.3;
    const before = scores(new TreePruner({ topoDiscount: 0, selfTimeWeight: 0 })).byService;
    const after = scores(new TreePruner({ topoDiscount: 0, selfTimeWeight: weight })).byService;

    expect(after.get(SOURCE)! - before.get(SOURCE)!).toBeCloseTo(weight, 10);
    expect(after.get(CALLER)!).toBeCloseTo(before.get(CALLER)!, 12);
  });

  it('names the term in the breakdown, with the weight already applied', () => {
    // The attribution a benchmark reads: the contribution is `weight × share`, so a reader of a dump can
    // reconstruct the total without knowing the term's shape.
    const weight = 0.4;
    const [callGraph, metrics] = makeCase();
    const pruner = new TreePruner({ topoDiscount: 0, selfTimeWeight: weight });
    const results = pruner.analyze(pruner.buildFaultGraph(callGraph, metrics));
    const source = results.find((r) => r.serviceId === SOURCE)!;
    const term = source.terms!.find((t) => t.name === 'selfTime')!;

    expect(term.contribution).toBeCloseTo(weight, 10);
    expect(term.cause).toBeUndefined();
    expect(term.source).toBeUndefined();
  });

  it('is ABSENT on the two-service fixture, because neither service has a peer of its own degree', () => {
    // The scope's third property, at the level a benchmark reads it: `CALLER` has one callee and `SOURCE` has
    // none, so each is alone in its degree class and the fleet has nothing to compare either against. The term
    // therefore contributes nothing — which is what keeps the scope harmless on small graphs instead of making
    // it a hub penalty with a new name.
    const { graph } = scores(
      new TreePruner({ topoDiscount: 0, selfTimeWeight: 1, selfTimeScope: 'fleet' }),
    );

    expect(graph.selfTimeScores?.size).toBe(0);
  });

  it('carries the FLEET RESIDUAL where the graph HAS degree classes, and the caller goes NEGATIVE', () => {
    // Two callers with one callee each and two leaves: the degree classes are populations, so the statistic can
    // be read. The absolute arm hands the caller 0 — the same number a service that never moved receives, which
    // is why an unsigned share cannot demote it. The fleet arm hands it −1: it moved, and its structural peer
    // moved further while creating all of its own rise.
    const pruner = new TreePruner({
      topoDiscount: 0,
      selfTimeWeight: 1,
      selfTimeScope: 'fleet',
    });
    const { callGraph, metrics } = fleetCase();
    const graph = pruner.buildFaultGraph(callGraph, metrics);

    expect(graph.selfTimeScores?.get(SOURCE)).toBeCloseTo(1, 12);
    expect(graph.selfTimeScores?.get(QUIET)).toBeCloseTo(-1, 12);
    expect(graph.selfTimeScores?.get(CALLER)).toBeCloseTo(-1, 12);
    expect(graph.selfTimeScores?.get(PEER_CALLER)).toBeCloseTo(1, 12);
  });

  it('PUSHES the caller down under the fleet scope, and only under it', () => {
    // A signed term is a different mechanism from an unsigned one rather than a rescaled one:
    // The self-time-share benchmark note refused the absolute arm because on a graph that is mostly leaves it pays
    // every leaf its whole rise and therefore only ever pushes HUBS down. Here the direction is available for
    // the caller too, which is the service the term exists to demote.
    const weight = 0.3;
    const scoreOf = (options: ConstructorParameters<typeof TreePruner>[0]) => {
      const pruner = new TreePruner(options);
      const { callGraph, metrics } = fleetCase();
      return new Map(
        pruner
          .analyze(pruner.buildFaultGraph(callGraph, metrics))
          .map((r) => [r.serviceId, r.finalScore!]),
      );
    };

    const before = scoreOf({ topoDiscount: 0, selfTimeWeight: 0 });
    const absolute = scoreOf({ topoDiscount: 0, selfTimeWeight: weight });
    const fleet = scoreOf({ topoDiscount: 0, selfTimeWeight: weight, selfTimeScope: 'fleet' });

    expect(fleet.get(CALLER)! - before.get(CALLER)!).toBeCloseTo(-weight, 10);
    // The absolute share cannot reach below zero, so the caller it cannot distinguish is unmoved by it.
    expect(absolute.get(CALLER)!).toBeCloseTo(before.get(CALLER)!, 12);
    // The source's residual equals its share on this fixture, so both arms agree about it.
    expect(fleet.get(SOURCE)!).toBeCloseTo(absolute.get(SOURCE)!, 12);
  });

  it('builds no map at weight 0 under either scope', () => {
    const { graph } = scores(
      new TreePruner({ topoDiscount: 0, selfTimeWeight: 0, selfTimeScope: 'fleet' }),
    );

    expect(graph.selfTimeScores).toBeUndefined();
  });

  it('names both self-time scopes and refuses everything else', () => {
    // The vocabulary is read by a parser that REFUSES an unknown word rather than defaulting, so the negative
    // half is the half that matters: a typo must not become the shipped arm. `fleet_unbinned` belongs to the
    // stability statistic, not to this one, and must be refused here rather than silently accepted.
    expect(isSelfTimeScope('absolute')).toBe(true);
    expect(isSelfTimeScope('fleet')).toBe(true);
    for (const value of [
      '',
      'ABSOLUTE',
      'Fleet',
      'fleet_unbinned',
      'rank',
      'toString',
      '__proto__',
    ]) {
      expect(isSelfTimeScope(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('defaults to the ABSOLUTE scope, which is the arm every published number ran', () => {
    // The scope is optional and absent means `absolute`, so the two readers of the default — this object and the
    // engine's own fallback — must agree; an absent value that meant `fleet` would change the shipped meaning of
    // a weight the moment somebody set one.
    expect(DEFAULT_SELF_TIME_SCOPE).toBe('absolute');
    expect(DEFAULT_TREE_PRUNER_OPTIONS.selfTimeScope).toBe(DEFAULT_SELF_TIME_SCOPE);
  });
});

describe('TreePruner — the decisive-stability statistic', () => {
  // The rank cannot express a separation: one step is `1/(n−1)`, so the sweep in
  // the progress log.4 needs a multiplier near 350 to close a median 0.53 gap and loses the
  // corpus by ×160. These tests pin the WIRING rather than the statistic — the statistic has its own unit
  // tests in `ranking-signals.test.ts`, where a `cv` can be stated instead of coaxed out of a time series.
  const STEADY = 'ts-a-service';
  const MID = 'ts-b-service';
  const NOISY = 'ts-c-service';

  /** Three services on ONE channel, so the family bucket holds all three and the residual is defined. */
  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      [STEADY, [makeTimeSeries('latency-90', [10, 10, 10, 10, 20, 20, 20, 20])]],
      [MID, [makeTimeSeries('latency-90', [10, 10, 10, 10, 20, 25, 18, 21])]],
      [NOISY, [makeTimeSeries('latency-90', [10, 10, 10, 10, 20, 60, 5, 35])]],
    ]);
    // One edge, because the engine refuses an edgeless graph: the terms under test read the metric
    // composition, and the topology only has to exist for the pruner to accept the case.
    return [
      makeCallGraph(
        [STEADY, MID, NOISY],
        [
          [STEADY, MID],
          [MID, NOISY],
        ],
      ),
      metrics,
    ];
  };

  const finalScores = (options: Record<string, unknown>): Map<string, number> => {
    const [callGraph, metrics] = makeCase();
    const pruner = new TreePruner({ topoDiscount: 0, ...options });
    const graph = pruner.buildFaultGraph(callGraph, metrics);
    return new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!]));
  };

  it('defaults to the RANK, which is the statistic the shipped weight was solved on', () => {
    // A new statistic invalidates the criterion intersection `DEFAULT_STABILITY_WEIGHT` came from rather than
    // inheriting it, so the default is a word and every published number stays on the reading it was taken with.
    expect(DEFAULT_STABILITY_SCOPE).toBe('rank');
    expect(DEFAULT_TREE_PRUNER_OPTIONS.stabilityScope).toBe(DEFAULT_STABILITY_SCOPE);
  });

  it('reads a DIFFERENT statistic under `fleet`, so the branch is reachable at all', () => {
    // The assertion is inequality rather than a direction: the point is that the scope changes what the weight
    // multiplies. A test that also asserted the sign here would be testing the statistic through a time series,
    // which is the fixture-building exercise the unit tests already do exactly.
    const rank = finalScores({ stabilityWeight: 0.1, stabilityScope: 'rank' });
    const fleet = finalScores({ stabilityWeight: 0.1, stabilityScope: 'fleet' });

    expect(fleet.get(NOISY)).not.toBeCloseTo(rank.get(NOISY)!, 12);
  });

  it('is inert at weight 0 under every scope, which is what keeps the published numbers fixed', () => {
    const rank = finalScores({ stabilityWeight: 0, stabilityScope: 'rank' });
    const fleet = finalScores({ stabilityWeight: 0, stabilityScope: 'fleet' });
    const unbinned = finalScores({ stabilityWeight: 0, stabilityScope: 'fleet_unbinned' });

    for (const id of [STEADY, MID, NOISY]) {
      expect(fleet.get(id)!).toBeCloseTo(rank.get(id)!, 12);
      expect(unbinned.get(id)!).toBeCloseTo(rank.get(id)!, 12);
    }
  });

  it('names all three members and refuses everything else', () => {
    for (const value of ['rank', 'fleet', 'fleet_unbinned']) {
      expect(isStabilityScope(value), value).toBe(true);
    }
    // A scope typo must not fall back to the shipped reading: the scope decides what the weight multiplies, so a
    // fallback would publish the refused statistic under the repair's name.
    for (const value of ['', 'RANK', 'fleet-unbinned', 'absolute', 'family', 'toString']) {
      expect(isStabilityScope(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe('TreePruner — the internal/external symmetry mask', () => {
  // PRISM's axiom (arXiv:2601.21359) as a MASK rather than a score. A fault propagates through
  // observable interfaces and does not penetrate a component's internal state, so a component with an
  // external anomaly and NO internal one is downstream of something. The measurement that fixes the form
  // is a previous revision's six-arm sweep: PRISM's own conjunctive score, ADDED at a weight that can reorder
  // everything, takes RE3-TrainTicket from 15 to 24 of 30 cases and costs RE1 37 — it trades one
  // population for another. A bounded multiplier on a candidate's own evidence cannot do that.
  const SOURCE = 'ts-consign-service';
  const VICTIM = 'ts-food-service';

  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      // Both channels move: 3σ internal, 1σ external → symmetry 0.5.
      [
        SOURCE,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 40, 40, 40, 40]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 20, 20, 20, 20]),
        ],
      ],
      // External only: cpu flat, latency 5σ → symmetry 0. This is the victim signature, and its latency
      // rise is deliberately the LARGEST in the case, because a victim's anomaly is amplified by
      // propagation — the fact that makes the maximum-anomaly heuristic fail.
      [
        VICTIM,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 60, 60, 60, 60]),
        ],
      ],
    ]);
    return [makeCallGraph([SOURCE, VICTIM], [[VICTIM, SOURCE]]), metrics];
  };

  const INJECT = 4 * 60000;

  const build = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    return pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT });
  };

  const scores = (pruner: TreePruner): Map<string, number> => {
    const graph = build(pruner);
    return new Map(pruner.analyze(graph).map((r) => [r.serviceId, r.finalScore!]));
  };

  it('carries the symmetry in the graph it builds: none at the victim, half at the source', () => {
    const graph = build(new TreePruner({ victimWeight: 1, dualFamilyWeight: 0 }));

    expect(graph.channelSymmetry?.get(VICTIM)).toBe(0);
    expect(graph.channelSymmetry?.get(SOURCE)).toBeCloseTo(0.5, 12);
  });

  it('builds NO map at weight 0 — the shipped path does not pay for a term it does not use', () => {
    expect(
      build(new TreePruner({ victimWeight: 0, dualFamilyWeight: 0 })).channelSymmetry,
    ).toBeUndefined();
  });

  it('is inert at weight 0 against a pruner that never mentions it', () => {
    const zero = scores(new TreePruner({ victimWeight: 0, dualFamilyWeight: 0 }));
    // BOTH arms state the dual-family weight: that term is ENROLLED, and an arm that inherited it would differ
    // from the other for a reason this test is not about.
    const graph = build(new TreePruner({ dualFamilyWeight: 0 }));
    const absent = new Map(
      new TreePruner({ dualFamilyWeight: 0 })
        .analyze({ ...graph, channelSymmetry: undefined })
        .map((r) => [r.serviceId, r.finalScore!]),
    );

    expect(zero.get(VICTIM)!).toBeCloseTo(absent.get(VICTIM)!, 12);
    expect(zero.get(SOURCE)!).toBeCloseTo(absent.get(SOURCE)!, 12);
  });

  it('charges the discount as a SHARE of the candidate own evidence, and nothing else', () => {
    // `−victimWeight × (1 − symmetry) × log1p(selfAnomaly)`, so the term at weight 1 removes exactly the
    // base term of a component that failed the axiom, and exactly half of it from one that is balanced.
    const weight = 0.4;
    const graph = build(new TreePruner({ victimWeight: weight, dualFamilyWeight: 0 }));
    const pruner = new TreePruner({ victimWeight: weight, dualFamilyWeight: 0 });
    const results = new Map(pruner.analyze(graph).map((r) => [r.serviceId, r]));

    const baseOf = (id: string) => Math.log1p(graph.anomalyScores.get(id)!);
    const victimTerm = results.get(VICTIM)!.terms!.find((t) => t.name === 'victim')!;
    const sourceTerm = results.get(SOURCE)!.terms!.find((t) => t.name === 'victim')!;

    expect(victimTerm.contribution).toBeCloseTo(-weight * baseOf(VICTIM), 10);
    expect(sourceTerm.contribution).toBeCloseTo(-weight * 0.5 * baseOf(SOURCE), 10);
    // A discount is a penalty: it can never pay.
    expect(victimTerm.contribution).toBeLessThan(0);
    expect(sourceTerm.contribution).toBeLessThan(0);
  });

  it('hands the case to the component that passed the axiom', () => {
    // The whole point. At weight 0 the victim ranks first because its propagated rise is the largest
    // anomaly in the case; at weight 1 its own-evidence term is cancelled while the source keeps half of
    // its own, and the ranking flips — which is the sentence "an external-only component is downstream of
    // something" expressed as a decision.
    const before = scores(new TreePruner({ victimWeight: 0, dualFamilyWeight: 0 }));
    const after = scores(new TreePruner({ victimWeight: 1, dualFamilyWeight: 0 }));

    expect(before.get(VICTIM)!).toBeGreaterThan(before.get(SOURCE)!);
    expect(after.get(SOURCE)!).toBeGreaterThan(after.get(VICTIM)!);
  });

  it('leaves a case where EVERY candidate is external-only alone', () => {
    // The neutrality that a score would not have. A pure delay fault moves latency everywhere and no
    // internal channel anywhere: every candidate fails the axiom, every one is discounted, and the ORDER
    // is unchanged — which is why this form is expected to be nearly free on RE1 while an added score is
    // not (the sweep measured −37 cases there).
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        SOURCE,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 20, 20, 20, 20]),
        ],
      ],
      [
        VICTIM,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 60, 60, 60, 60]),
        ],
      ],
    ]);
    const callGraph = makeCallGraph([SOURCE, VICTIM], [[VICTIM, SOURCE]]);
    const rankOf = (weight: number) => {
      const pruner = new TreePruner({ victimWeight: weight, dualFamilyWeight: 0 });
      const r = pruner.analyze(
        pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT }),
      );
      return r.map((x) => x.serviceId);
    };

    expect(rankOf(0.2)).toEqual(rankOf(0));
  });
});

describe('TreePruner — the dual-family presence bonus', () => {
  // The audit the re3-quiet-truth benchmark note puts a number on the blocking cell's defect: the truth sits at
  // MEDIAN RANK 33 of 68, i.e. the engine calls it an average component, while the same engine puts the same
  // corpus's truth at rank 2 and rank 9 on the other two suites. Every MAGNITUDE lever failed there; the one
  // thing that reaches the truth is a SHAPE test — PRISM's `min(Sⁱ,Sᵉ)`, 23 of 30 — and every attempt to
  // import that shape as a SCORE failed too, because it brought its own z-scale into a tuned ranking.
  //
  // So the shape is imported as PRESENCE: a bounded 0/1 indicator that a component carries a moving channel
  // in BOTH families, added at a small weight. It cannot explode, it cannot re-weight by an unbounded ratio,
  // and it says exactly what the shape test says — this component is anomalous where a source is anomalous.
  const DUAL = 'ts-consign-service';
  const EXTERNAL_ONLY = 'ts-food-service';

  const makeCase = (): [ServiceCallGraph, MetricMap] => {
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        DUAL,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 40, 40, 40, 40]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 30, 30, 30, 30]),
        ],
      ],
      [
        EXTERNAL_ONLY,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 60, 60, 60, 60]),
        ],
      ],
    ]);
    return [makeCallGraph([DUAL, EXTERNAL_ONLY], [[EXTERNAL_ONLY, DUAL]]), metrics];
  };

  const INJECT = 4 * 60000;

  const build = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeCase();
    return pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT });
  };

  it('marks the component with a moving channel in BOTH families, and only that one', () => {
    const graph = build(new TreePruner({ dualFamilyWeight: 1 }));

    expect(graph.dualFamilyServices?.has(DUAL)).toBe(true);
    expect(graph.dualFamilyServices?.has(EXTERNAL_ONLY)).toBe(false);
  });

  it('builds NO set at weight 0 — the shipped path does not pay for a term it does not use', () => {
    expect(build(new TreePruner({ dualFamilyWeight: 0 })).dualFamilyServices).toBeUndefined();
  });

  it('adds exactly the weight to the dual-family component and nothing to the other', () => {
    // Bounded by construction: the value is 0 or 1, so the term can never claim more than its weight — the
    // property every imported SCORE this month lacked.
    const weight = 0.25;
    const before = new Map(
      new TreePruner({ dualFamilyWeight: 0 })
        .analyze(build(new TreePruner({ dualFamilyWeight: 0 })))
        .map((r) => [r.serviceId, r.finalScore!]),
    );
    const pruner = new TreePruner({ dualFamilyWeight: weight });
    const after = new Map(pruner.analyze(build(pruner)).map((r) => [r.serviceId, r.finalScore!]));

    expect(after.get(DUAL)! - before.get(DUAL)!).toBeCloseTo(weight, 10);
    expect(after.get(EXTERNAL_ONLY)!).toBeCloseTo(before.get(EXTERNAL_ONLY)!, 12);
  });

  it('names the term in the breakdown with its weight already applied', () => {
    const weight = 0.3;
    const pruner = new TreePruner({ dualFamilyWeight: weight });
    const results = pruner.analyze(build(pruner));
    const dual = results
      .find((r) => r.serviceId === DUAL)!
      .terms!.find((t) => t.name === 'dualFamily')!;

    expect(dual.contribution).toBeCloseTo(weight, 10);
    // A present, non-zero term reports no CAUSE: `source` and `cause` exist to explain a zero, and a term that
    // was paid has nothing to explain. The assertion is the convention's, taken from the self-time term beside it.
    expect(dual.cause).toBeUndefined();
    expect(dual.source).toBeUndefined();
  });

  it('is inert at weight 0 against a pruner that never mentions it', () => {
    const zero = new TreePruner({ dualFamilyWeight: 0 });
    const zeroScores = new Map(zero.analyze(build(zero)).map((r) => [r.serviceId, r.finalScore!]));
    const graph = build(new TreePruner());
    const absent = new Map(
      new TreePruner()
        .analyze({ ...graph, dualFamilyServices: undefined })
        .map((r) => [r.serviceId, r.finalScore!]),
    );

    expect(zeroScores.get(DUAL)!).toBeCloseTo(absent.get(DUAL)!, 12);
    expect(zeroScores.get(EXTERNAL_ONLY)!).toBeCloseTo(absent.get(EXTERNAL_ONLY)!, 12);
  });

  // ── The gate: the membership's POPULATION ────────────────
  //
  // A membership is a CONSTANT, so it can only re-order a cell in which the family is a strict subset of the
  // fleet. On RE3-SockShop (14 candidates) it is one (15 → 18); on RE3-TrainTicket (68 candidates) and on
  // FSE'26 it is not, and the bonus is near-uniform. `dualFamilyGate` makes the family selective at any fleet
  // size: a component is a member only when its weaker channel reaches a share of the fleet's strongest dual
  // signal — the same fleet-relative construction `anomalyBreadthGate` uses, and the identity at gate 0.
  const STRONG_DUAL = 'ts-strong-dual';
  const WEAK_DUAL = 'ts-weak-dual';

  const makeGatedCase = (): [ServiceCallGraph, MetricMap] => {
    // Constant baselines of 10 → `scale = |mean|`, so PRISM's z-score is the relative change: 10 → 40 reads 3
    // and 10 → 15 reads 0.5. Fleet maximum of min(Sⁱ,Sᵉ) is therefore 3.
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        STRONG_DUAL,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 40, 40, 40, 40]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 40, 40, 40, 40]),
        ],
      ],
      [
        WEAK_DUAL,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 15, 15, 15, 15]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 15, 15, 15, 15]),
        ],
      ],
    ]);
    return [makeCallGraph([STRONG_DUAL, WEAK_DUAL], [[WEAK_DUAL, STRONG_DUAL]]), metrics];
  };

  const gatedGraph = (pruner: TreePruner) => {
    const [callGraph, metrics] = makeGatedCase();
    return pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT });
  };

  it('holds only the components within a factor of the fleet maximum, boundary inclusive', () => {
    // `min`, stated: this test is about the GATE's own scale, and the shipped mode is `channel` now.
    const familyOf = (gate: number) =>
      gatedGraph(
        new TreePruner({ dualFamilyWeight: 0.25, dualFamilyGate: gate, dualFamilyGateMode: 'min' }),
      ).dualFamilyServices;

    expect([...(familyOf(0) ?? [])].sort()).toEqual([STRONG_DUAL, WEAK_DUAL].sort());
    // min(Sⁱ,Sᵉ) is {3, 0.5}, so the threshold is 3 × gate: 0.1 keeps both (0.5 ≥ 0.3), and from 0.25 on
    // (0.75 > 0.5) only the strong component is a member.
    expect([...(familyOf(0.1) ?? [])].sort()).toEqual([STRONG_DUAL, WEAK_DUAL].sort());
    expect([...(familyOf(0.25) ?? [])].sort()).toEqual([STRONG_DUAL]);
    expect([...(familyOf(1) ?? [])].sort()).toEqual([STRONG_DUAL]);
  });

  it('ships the ENROLLED pair (gate 0.25, the default mode) — read from the constants, not from literals', () => {
    // The gate is the enrolment of a previous revision; the mode's default became `channel-rise` in a previous revision.
    // A pruner that named neither option must be the same run as one that named both shipped values; a
    // literal here would be a second owner of a published configuration.
    const implicit = gatedGraph(new TreePruner({ dualFamilyWeight: 0.25 }));
    const explicit = gatedGraph(
      new TreePruner({
        dualFamilyWeight: 0.25,
        dualFamilyGate: DEFAULT_DUAL_FAMILY_GATE,
        dualFamilyGateMode: DEFAULT_DUAL_FAMILY_GATE_MODE,
      }),
    );

    expect([...(implicit.dualFamilyServices ?? [])].sort()).toEqual(
      [...(explicit.dualFamilyServices ?? [])].sort(),
    );
    // And the 144 predicate is still reachable, which is what an ablation states: gate 0 in `min` mode is
    // `min > 0`, i.e. every component whose two families both moved.
    const original = gatedGraph(
      new TreePruner({ dualFamilyWeight: 0.25, dualFamilyGate: 0, dualFamilyGateMode: 'min' }),
    );
    expect([...(original.dualFamilyServices ?? [])].sort()).toEqual(
      [STRONG_DUAL, WEAK_DUAL].sort(),
    );
  });

  it('wires the gate MODE: on a SPLIT fleet the two modes hold different families', () => {
    // `min` bars each component against the fleet's best JOINT candidate; `channel` against each family's own
    // champion. The fixture is chosen so the two maxima live in DIFFERENT components — one service with a 10σ
    // `cpu` shift, another with a 10σ `latency` shift — which is exactly the fleet shape that collapses
    // `max min` toward the balanced middle. Constant baselines make `scale = |mean|`, so `z` is the relative
    // change: 10 → 110 reads 10, 10 → 11 reads 0.1, 10 → 40 reads 3.
    const SPLIT_INT = 'ts-split-internal';
    const SPLIT_EXT = 'ts-split-external';
    const BALANCED = 'ts-balanced';
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        SPLIT_INT,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 110, 110, 110, 110]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 11, 11, 11, 11]),
        ],
      ],
      [
        SPLIT_EXT,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 11, 11, 11, 11]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 110, 110, 110, 110]),
        ],
      ],
      [
        BALANCED,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 40, 40, 40, 40]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 40, 40, 40, 40]),
        ],
      ],
    ]);
    const callGraph = makeCallGraph([SPLIT_INT, SPLIT_EXT, BALANCED], [[BALANCED, SPLIT_INT]]);
    const family = (mode: 'min' | 'channel', gate: number) => {
      const pruner = new TreePruner({
        dualFamilyWeight: 0.25,
        dualFamilyGate: gate,
        dualFamilyGateMode: mode,
      });
      return [
        ...(pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT })
          .dualFamilyServices ?? []),
      ].sort();
    };

    // Identity at 0 in BOTH modes: the mode cannot move a shipped cell on its own.
    expect(family('channel', 0)).toEqual([BALANCED, SPLIT_EXT, SPLIT_INT].sort());
    expect(family('min', 0)).toEqual(family('channel', 0));
    // At 0.5 the `min` bar is 0.5 × 3 = 1.5 (the balanced component's own min), and the channel bars are 5 and
    // 5 — the two champions' values — which admit NOTHING. A mode the pruner never forwarded would leave these
    // two identical, so this IS the wiring assertion.
    expect(family('min', 0.5)).toEqual([BALANCED]);
    expect(family('channel', 0.5)).toEqual([]);
  });

  it('ships `channel-rise` and forwards it: a collapsing internal family does not stay a member', () => {
    // A previous revision: the default mode reads the internal family as a RISE only. `ts-faller`'s cpu collapses
    // 10 → 2 (−0.8σ) while its latency rises 10 → 40 (+3); `ts-riser`'s cpu rises 10 → 30 (+2) with the
    // same external rise. Under the `channel` ablation both are members; under the shipped default the
    // faller is not, and its own internal rise is zero.
    const FALLER = 'ts-faller';
    const RISER = 'ts-riser';
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        FALLER,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 2, 2, 2, 2]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 40, 40, 40, 40]),
        ],
      ],
      [
        RISER,
        [
          makeTimeSeries('cpu', [10, 10, 10, 10, 30, 30, 30, 30]),
          makeTimeSeries('latency-90', [10, 10, 10, 10, 40, 40, 40, 40]),
        ],
      ],
    ]);
    const callGraph = makeCallGraph([FALLER, RISER], [[RISER, FALLER]]);
    const familyOf = (mode?: 'channel' | 'channel-rise') => {
      const pruner = new TreePruner(
        mode === undefined
          ? { dualFamilyWeight: 0.25 }
          : { dualFamilyWeight: 0.25, dualFamilyGateMode: mode },
      );
      return [
        ...(pruner.buildFaultGraph(callGraph, metrics, { injectTimeMs: INJECT })
          .dualFamilyServices ?? []),
      ].sort();
    };

    expect(DEFAULT_DUAL_FAMILY_GATE_MODE).toBe('channel-rise');
    expect(familyOf()).toEqual([RISER]);
    expect(familyOf('channel-rise')).toEqual([RISER]);
    expect(familyOf('channel')).toEqual([FALLER, RISER].sort());
  });

  it('pays the bonus only to the gated member — the ordering a constant membership cannot produce', () => {
    // The measurement this test states as an identity: a constant bonus paid to EVERY member leaves their
    // pair gap untouched (both sides move by the same weight), while a gated bonus moves one side only, and
    // the gap widens by exactly the weight. That is the difference between a term that cannot re-order a
    // cell and one that can.
    const weight = 0.4;
    const build4 = (gate: number) => {
      const pruner = new TreePruner({
        dualFamilyWeight: weight,
        dualFamilyGate: gate,
        dualFamilyGateMode: 'min',
      });
      return new Map(pruner.analyze(gatedGraph(pruner)).map((r) => [r.serviceId, r.finalScore!]));
    };
    const control = (() => {
      const pruner = new TreePruner({
        dualFamilyWeight: 0,
        dualFamilyGate: 0,
        dualFamilyGateMode: 'min',
      });
      return new Map(pruner.analyze(gatedGraph(pruner)).map((r) => [r.serviceId, r.finalScore!]));
    })();

    const ungated = build4(0);
    const gap = (s: Map<string, number>) => s.get(STRONG_DUAL)! - s.get(WEAK_DUAL)!;

    expect(gap(ungated) - gap(control)).toBeCloseTo(0, 12);
    expect(gap(build4(0.5)) - gap(control)).toBeCloseTo(weight, 10);
  });
});

/**
 * The base term's weight is a DECLARED quantity, and this is the file that prices it.
 *
 * `selfAnomalyLog1p` was the one term whose weight was written into the formula as a literal `1`. That made it
 * the only term in the sum that no ablation could state — including at 0 — so the single largest contribution to
 * every score was also the one quantity whose marginal value the campaign had never measured. The four
 * assertions below are what a weight has to satisfy before a dispatch may sweep it: a default that is
 * bit-identical to the literal, a linear response, a zero that reports ITSELF as the cause, and a projection the
 * optimizer can persist.
 */
describe('the base term’s weight — the one quantity the formula used to write itself', () => {
  /**
   * A two-node fleet where BOTH nodes are scored: `A` calls `B`, `B` rises hard, and `A` rises a little, so
   * neither is pruned out and the two base terms differ.
   */
  const arm = (options: ConstructorParameters<typeof TreePruner>[0] = {}) => {
    const pruner = new TreePruner({ defaultTopK: 4, ...options });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({ A: [1, 1, 1, 1, 1.4], B: [1, 1, 1, 4, 4] }),
    );
    const results = pruner.analyze(graph, 4);
    const termOf = (id: string) =>
      results.find((r) => r.serviceId === id)!.terms!.find((t) => t.name === 'selfAnomalyLog1p')!;
    return {
      graph,
      results,
      anomaly: new Map(results.map((r) => [r.serviceId, graph.anomalyScores.get(r.serviceId)!])),
      finalScore: new Map(results.map((r) => [r.serviceId, r.finalScore!])),
      termOf,
    };
  };

  it('ships at one, so a caller that names nothing gets the score the literal produced', () => {
    // The constant is the STATEMENT of the default; the equalities below are what make naming it in the formula
    // safe, because a default is only bit-identical if the multiply is by exactly the literal it replaced.
    expect(DEFAULT_SELF_ANOMALY_WEIGHT).toBe(1);
    const implicit = arm();
    const explicit = arm({ selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT });
    expect(implicit.results.length).toBeGreaterThanOrEqual(2);
    for (const { serviceId } of implicit.results) {
      expect(explicit.termOf(serviceId).contribution).toBe(implicit.termOf(serviceId).contribution);
      expect(explicit.finalScore.get(serviceId)).toBe(implicit.finalScore.get(serviceId));
      expect(implicit.termOf(serviceId).contribution).toBe(
        Math.log1p(implicit.anomaly.get(serviceId)!),
      );
    }
  });

  it('responds LINEARLY in the weight, and to the weight alone', () => {
    // Linear response is what makes a sweep readable as a price rather than as a re-parameterisation: at weight
    // w the contribution is w·log1p(a) for every candidate, so a cell that moves between two arms moved because
    // the base term's share changed and for no other reason.
    const one = arm();
    for (const w of [0.5, 2, 3.25]) {
      const other = arm({ selfAnomalyWeight: w });
      for (const { serviceId } of one.results) {
        expect(other.termOf(serviceId).contribution).toBeCloseTo(
          w * Math.log1p(other.anomaly.get(serviceId)!),
          12,
        );
        // The delta on the SCORE is exactly the delta on the term: nothing else in the sum reads the weight.
        expect(other.finalScore.get(serviceId)! - one.finalScore.get(serviceId)!).toBeCloseTo(
          other.termOf(serviceId).contribution - one.termOf(serviceId).contribution,
          12,
        );
      }
    }
  });

  it('reports WEIGHT_ZERO at zero — the one cause the term could not previously produce', () => {
    // `classifyTermZero` answers the SHARPEST cause first, and a zero weight forces the zero on its own and
    // licenses no inference about the corpus. The regression this guards is the mirror of the one the
    // neighbouring test guards: filing a deliberate ablation as a graph fact would send a reader to a map that
    // is present and correct.
    const off = arm({ selfAnomalyWeight: 0 });
    const shipped = arm();
    expect(off.results.length).toBeGreaterThanOrEqual(2);
    for (const { serviceId } of off.results) {
      const t = off.termOf(serviceId);
      expect(t.contribution).toBe(0);
      expect(t.cause).toBe('WEIGHT_ZERO');
      expect(t.source).toBeUndefined();
    }
    // And the arm is not the shipped one: a sweep whose 0 arm equalled its 1 arm would price nothing.
    const b = off.results[0]!.serviceId;
    expect(off.finalScore.get(b)).not.toBe(shipped.finalScore.get(b));
  });

  it('is carried by `toRankingWeights`, so the L2 search can persist it', () => {
    // The offline optimizer round-trips through this function. A field the formula reads but this projection
    // drops is a weight the search cannot move and a reader cannot see — the defect
    // the rank-normalization-default-audit benchmark note records for a value with three owners.
    const weights = toRankingWeights({
      selfAnomalyWeight: 0.75,
      sourceWeight: 1,
      temporalWeight: 0,
      collisionWeight: 0,
      topoWeight: 0,
      logWeight: 1,
      restartWeight: 0,
      riseWeight: 0,
      traceWeight: 0,
      prismWeight: 0,
      failedEdgeWeight: 3,
      latWeight: 0.56,
      poolMetricPenaltyWeight: 0.07,
      stabilityWeight: 0.007,
      selfTimeWeight: 0,
      emissionWeight: 0,
      victimWeight: 0,
      dualFamilyWeight: 0.25,
      podStateWeight: 0.5,
      latencyMagnitudeWeight: 0,

      tauWeight: 0,
      faultFreeWeight: 0,
    });
    expect(weights.selfAnomalyWeight).toBe(0.75);
    expect(weights.emissionWeight).toBe(0);
  });
});

describe('the collision term is keyed on the hump SHAPE rather than on inherited energy', () => {
  /**
   * A ramp that HOLDS and RETURNS — 15 samples at the baseline, 10 at the plateau, 5 back at the baseline — and
   * the permanent shift the guard already kept. The first is the shape a container kill leaves on a resource
   * channel; the second is not a hump and must measure nothing.
   */
  const settled = [
    ...Array<number>(15).fill(5),
    ...Array<number>(10).fill(100),
    ...Array<number>(5).fill(5),
  ];
  const permanent = [...Array<number>(15).fill(5), ...Array<number>(15).fill(100)];

  /** Build and rank a two-node fleet (`A` → `B`), with `B` carrying the hump. */
  const run = (
    options: Partial<ConstructorParameters<typeof TreePruner>[0]> = {},
    boundaryObserved = true,
  ) => {
    const pruner = new TreePruner({ defaultTopK: 2, ...options });
    const graph = pruner.buildFaultGraph(
      makeCallGraph(['A', 'B'], [['A', 'B']]),
      makeMetrics({ A: permanent, B: settled }),
      {
        injectTimeMs: 15 * 60000,
        // The side channel decides whether the case's guard reads the CONJUNCTION at all: a case with no logs,
        // no spans and no per-edge latency resolves to the level test, where no hump is ever admitted.
        ...(boundaryObserved ? { traceActivity: new Map([['A', { pre: 10, post: 10 }]]) } : {}),
      },
    );
    const results = pruner.analyze(graph, 2);
    return {
      graph,
      results,
      termOf: (id: string) =>
        results.find((r) => r.serviceId === id)!.terms!.find((t) => t.name === 'collision')!,
      scoreOf: (id: string) => results.find((r) => r.serviceId === id)!.finalScore!,
    };
  };

  it('pays the knot exactly `weight × shape`, and the shape is the one the graph measured', () => {
    const arm = run({ collisionWeight: 0.25 });
    expect(arm.graph.collisionShapes?.get('B')).toBe(1);
    const term = arm.termOf('B');
    expect(term.contribution).toBeCloseTo(0.25 * 1, 12);
    // The term's SOURCE is named on the zero it explains rather than on the contribution it makes: a live term
    // carries no cause at all (see "carries a cause if and only if the contribution is zero").
    expect(arm.termOf('A').source).toBe('collisionShapes');
    // The score delta is the term's own contribution: nothing else in the sum reads the weight, so an arm's
    // price is the term and cannot be an artefact of a second read.
    const off = run({ collisionWeight: 0 });
    expect(arm.scoreOf('B') - off.scoreOf('B')).toBeCloseTo(term.contribution, 12);
  });

  it('reports the absent shape as an absent ENTRY, not as a measured zero', () => {
    // `A` shifts permanently: the channel is kept and its shape is 0, which is "no hump", and the map carries no
    // entries for it. The distinction the cause field exists for — a producer that looked and found nothing
    // against a producer that never ran — is the same one this term inherits.
    const arm = run({ collisionWeight: 0.25 });
    expect(arm.graph.collisionShapes?.has('A')).toBe(false);
    const term = arm.termOf('A');
    expect(term.contribution).toBe(0);
    expect(term.cause).toBe('INPUT_ENTRY_ABSENT');
  });

  it('measures NOTHING on a case with no observed call boundary, so the term cannot outrun its own admission', () => {
    // The fence the re-keying is written under: the shape is defined only where the conjunction admitted a
    // channel, and on the metrics-only side the conjunction never runs. A term that fired there would be a
    // magnitude attached to a rule the case did not apply.
    const arm = run({ collisionWeight: 0.25 }, false);
    // The map EXISTS and holds nothing — the guard ran and admitted no hump — which is the `MAP_EMPTY` tier
    // rather than the per-candidate absence. The distinction is the one the cause field was introduced for.
    expect(arm.graph.collisionShapes).toBeDefined();
    expect(arm.graph.collisionShapes?.size).toBe(0);
    expect(arm.termOf('B').contribution).toBe(0);
    expect(arm.termOf('B').cause).toBe('INPUT_MAP_EMPTY');
  });

  it('is inert at the shipped weight, and says so with the sharpest cause', () => {
    const shipped = run();
    for (const { serviceId } of shipped.results) {
      const term = shipped.termOf(serviceId);
      expect(term.contribution).toBe(0);
      expect(term.cause).toBe('WEIGHT_ZERO');
    }
  });
});

describe('the pod-state term — the lifecycle evidence a level statistic cannot read', () => {
  /**
   * `A` → `B`, where `A` carries the larger anomaly on an ordinary resource channel and `B` is the pod that was
   * actually killed: its restart counter is 0 for the whole pre-injection window and 1 afterwards, which every
   * level guard refuses (idle for half its history, zero baseline, two agreeing ends).
   */
  const run = (options: Partial<ConstructorParameters<typeof TreePruner>[0]> = {}) => {
    const pruner = new TreePruner({ defaultTopK: 2, ...options });
    const metrics: Map<string, readonly TimeSeries[]> = new Map([
      [
        'A',
        [makeTimeSeries('cpu_usage', [...Array<number>(15).fill(1), ...Array<number>(15).fill(5)])],
      ],
      [
        'B',
        [
          makeTimeSeries('cpu_usage', [...Array<number>(15).fill(1), ...Array<number>(15).fill(2)]),
          makeTimeSeries('k8s.container.restarts', [
            ...Array<number>(15).fill(0),
            ...Array<number>(15).fill(1),
          ]),
        ],
      ],
    ]);
    const graph = pruner.buildFaultGraph(makeCallGraph(['A', 'B'], [['A', 'B']]), metrics, {
      injectTimeMs: 15000,
    });
    const results = pruner.analyze(graph, 2);
    return {
      graph,
      results,
      termOf: (id: string) =>
        results.find((r) => r.serviceId === id)!.terms!.find((t) => t.name === 'podState')!,
      scoreOf: (id: string) => results.find((r) => r.serviceId === id)!.finalScore!,
    };
  };

  it('measures the killed pod and not its neighbour', () => {
    expect(run().graph.podStateScores?.get('B')).toBeCloseTo(1 / 4, 12);
    expect(run().graph.podStateScores?.has('A')).toBe(false);
  });

  it('pays `weight × corroboration` and can lift the killed pod over a larger anomaly', () => {
    const off = run({ podStateWeight: 0 });
    const on = run({ podStateWeight: 2 });
    // The control: with the term off the kill is invisible and the louder neighbour wins.
    expect(off.results[0]!.serviceId).toBe('A');
    expect(off.termOf('B').contribution).toBe(0);
    expect(off.termOf('B').cause).toBe('WEIGHT_ZERO');
    // The arm: one of four indicators corroborated, and `2 × 1/4` is enough to move the rank past a neighbour
    // whose anomaly is `2.5×` larger. The weight is the price of a SHARE, so the replacement indicator joining
    // the family halved what a unit buys — which is why the constant is measured rather than kept at 1.
    expect(on.termOf('B').contribution).toBeCloseTo(2 * (1 / 4), 12);
    expect(on.results[0]!.serviceId).toBe('B');
    // The price is the term's own contribution: nothing else in the sum reads this weight.
    expect(on.scoreOf('B') - off.scoreOf('B')).toBeCloseTo(2 * (1 / 4), 12);
  });

  it('reports an uncorroborated candidate as an absent ENTRY rather than a measured zero', () => {
    const on = run({ podStateWeight: 1 });
    const term = on.termOf('A');
    expect(term.contribution).toBe(0);
    expect(term.cause).toBe('INPUT_ENTRY_ABSENT');
    expect(term.source).toBe('podStateScores');
  });

  it('is inert at 0 — the ablation arm the sweep starts from — and says so with the sharpest cause', () => {
    // The term ships ON, so the inert arm is an EXPLICIT zero rather than the default, and the default itself
    // is asserted separately below so the two cannot drift apart in silence.
    const off = run({ podStateWeight: 0 });
    for (const { serviceId } of off.results) {
      const term = off.termOf(serviceId);
      expect(term.contribution).toBe(0);
      expect(term.cause).toBe('WEIGHT_ZERO');
      expect(term.source).toBeUndefined();
    }
  });

  it('ships at the weight its sweep read as decisive, and the default is that weight', () => {
    // The pod-state-term benchmark note reads 31.7% at 0, 99.3% at 4 and 100.0% at 8 and 16 on the 145
    // lifecycle datapacks of the archive's second wave: 4 is the smallest weight at which the term decides, so
    // the constant is asserted by VALUE. A change here without a matching sweep is a change to a measured number.
    expect(DEFAULT_POD_STATE_WEIGHT).toBe(8);
    const shipped = run();
    // One of four indicators corroborated on B, so the term pays `weight × 1/4`.
    expect(shipped.termOf('B').contribution).toBeCloseTo(DEFAULT_POD_STATE_WEIGHT / 4, 12);
    expect(shipped.results[0]!.serviceId).toBe('B');
  });

  it('carries a cause if and only if its contribution is zero, like every other term', () => {
    const on = run({ podStateWeight: 1 });
    const b = on.termOf('B');
    expect(b.contribution).not.toBe(0);
    // A LIVE term carries neither field: both exist to explain a zero, and reporting either beside a
    // contribution would invite a reader to treat a term that decided something as one that did not.
    expect(b.cause).toBeUndefined();
    expect(b.source).toBeUndefined();
  });

  it('cannot re-order a corpus that publishes no pod-lifecycle channel — the golden half, as a fence', () => {
    // The RCAEval corpora carry CPU, memory, delay and error series and no k8s lifecycle channel at all, so the
    // map is EMPTY there and the term contributes nothing to anyone. Asserted as a fence rather than assumed
    // because a weight large enough to decide one benchmark and able to re-order ANOTHER is the shape of defect
    // this campaign keeps finding — and 8 is not a small weight.
    const metrics: Map<string, readonly TimeSeries[]> = new Map([
      [
        'A',
        [makeTimeSeries('cpu_usage', [...Array<number>(15).fill(1), ...Array<number>(15).fill(5)])],
      ],
      [
        'B',
        [makeTimeSeries('cpu_usage', [...Array<number>(15).fill(1), ...Array<number>(15).fill(2)])],
      ],
    ]);
    const arm = (podStateWeight: number) => {
      const pruner = new TreePruner({ defaultTopK: 2, podStateWeight });
      const graph = pruner.buildFaultGraph(makeCallGraph(['A', 'B'], [['A', 'B']]), metrics, {
        injectTimeMs: 15000,
      });
      return { graph, results: pruner.analyze(graph, 2) };
    };
    const off = arm(0);
    const on = arm(DEFAULT_POD_STATE_WEIGHT);
    // The map EXISTS and holds nothing: the reading ran and no channel corroborated, which is `MAP_EMPTY` rather
    // than the per-candidate absence — the same distinction the collision term's own test makes.
    expect(on.graph.podStateScores?.size).toBe(0);
    for (const result of on.results) {
      const term = result.terms!.find((t) => t.name === 'podState')!;
      expect(term.contribution).toBe(0);
      expect(term.cause).toBe('INPUT_MAP_EMPTY');
    }
    expect(on.results.map((r) => r.serviceId)).toEqual(off.results.map((r) => r.serviceId));
    expect(on.results.map((r) => r.finalScore)).toEqual(off.results.map((r) => r.finalScore));
  });

  it('adds up: the breakdown still sums to `finalScore` with the term in the sum', () => {
    const on = run({ podStateWeight: 1 });
    for (const result of on.results) {
      const sum = result.terms!.reduce((acc, t) => acc + t.contribution, 0);
      expect(sum).toBeCloseTo(result.finalScore!, 10);
    }
  });
});

describe('analyzeWithFusion', () => {
  /**
   * Five services in a line, plus the head's own call to the tail, and one failed interface from the head to the
   * tail. The fusion ranks `a` first (it is the largest anomaly) and `e` last; the flow pass at `global-measured`
   * lifts `e` to just above its caller, i.e. to the head. That is the shape of every one of the five breaks in run
   * `45968593004`, and it is a movement no five-wide window can contain.
   */
  function liftedCase(
    options: {
      readonly failureContainment?: boolean;
      readonly containmentOrder?: boolean;
    } = {},
  ): {
    readonly pruner: TreePruner;
    readonly graph: ReturnType<TreePruner['buildFaultGraph']>;
  } {
    const callGraph = makeCallGraph(
      ['a', 'b', 'c', 'd', 'e'],
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'e'],
        ['a', 'e'],
      ],
    );
    const metrics = makeMetrics({
      a: [10, 10, 10, 10, 10, 90, 90, 90, 90, 90],
      b: [10, 10, 10, 10, 10, 12, 12, 12, 12, 12],
      c: [10, 10, 10, 10, 10, 11, 11, 11, 11, 11],
      d: [10, 10, 10, 10, 10, 10.5, 10.5, 10.5, 10.5, 10.5],
      e: [10, 10, 10, 10, 10, 10.2, 10.2, 10.2, 10.2, 10.2],
    });
    // Read at the absolute gate bar: the fixture's single failed interface enters from a source, so the
    // shipped union gate (`either`) admits the direction term and the pre-pass order starts at `e`, which is
    // the contrast this fixture was built to show (`passInput[0]` is `a`, the pass publishes `e`).
    const pruner = new TreePruner({
      containmentOrder: options.containmentOrder ?? false,
      failureContainment: options.failureContainment ?? true,
      failureContainmentScope: 'global-measured',
      failedEdgeGateMode: 'absolute',
    });
    const graph = pruner.buildFaultGraph(callGraph, metrics, {
      injectTimeMs: 300_000,
      failedTraceEdges: [{ caller: 'a', callee: 'e', failed: 100, baseline: 0 }],
    });
    return { pruner, graph };
  }

  it('is the implementation and `analyze` is its projection', () => {
    // Not "equals in this fixture": the two are one computation by construction, and a refactor that made
    // `analyze` a second call would show up here as a difference on any case the passes move.
    const { pruner, graph } = liftedCase();
    expect(pruner.analyzeWithFusion(graph, 5).results).toEqual(pruner.analyze(graph, 5));
  });

  it('answers the engine interface’s pass-input question with the same analysis, not a second one', () => {
    // `analyzeWithPassInput` is the IRCAEngine member; `analyzeWithFusion` is this engine's own name for it. A
    // second implementation would be a second computation, and the two would differ exactly on the cases the passes
    // move — which is the class of defect the fusion method was extracted to remove.
    const { pruner, graph } = liftedCase();
    const fusion = pruner.analyzeWithFusion(graph, 5);
    const reported = pruner.analyzeWithPassInput(graph, 5);
    expect(reported.results).toEqual(fusion.results);
    expect(reported.passInput).toEqual(fusion.passInput);
  });

  it('reports the order the passes were given, which is not the order they published', () => {
    const { pruner, graph } = liftedCase();
    const { results, passInput } = pruner.analyzeWithFusion(graph, 5);
    expect(passInput[0]).toBe('a');
    expect(results[0]!.serviceId).toBe('e');
    // The same five candidates in both, which is the invariant a window violates: a pass can only permute.
    expect(new Set(passInput)).toEqual(new Set(results.map((result) => result.serviceId)));
    expect(passInput).toHaveLength(5);
  });

  it('reports the same order when the flow pass is off, so the report is the passes and nothing else', () => {
    const { pruner, graph } = liftedCase({ failureContainment: false });
    const { results, passInput } = pruner.analyzeWithFusion(graph, 5);
    expect(passInput).toEqual(results.map((result) => result.serviceId));
    expect(passInput[0]).toBe('a');
  });

  it('truncates the report at the width it was asked for, exactly as it truncates the answer', () => {
    // A report wider than the answer would let a consumer record an order the passes never saw — and a report
    // NARROWER is the defect itself, so both directions are held here.
    const { pruner, graph } = liftedCase();
    const wide = pruner.analyzeWithFusion(graph, 5);
    const narrow = pruner.analyzeWithFusion(graph, 2);
    expect(narrow.passInput).toHaveLength(2);
    expect(narrow.results).toHaveLength(2);
    expect(wide.passInput).toHaveLength(5);
    // A prefix of one total order, so the two-wide report is a subset of the five-wide one and the narrow answer's
    // head is whatever the passes could lift WITHIN two candidates — not the `e` the wide call publishes.
    for (const service of narrow.passInput) expect(wide.passInput).toContain(service);
    expect(narrow.results[0]!.serviceId).toBe('a');
  });
});

describe('TreePruner — error containment order', () => {
  function errorCase(novel: number): {
    readonly pruner: TreePruner;
    readonly graph: ReturnType<TreePruner['buildFaultGraph']>;
  } {
    const callGraph = makeCallGraph(['caller', 'callee'], [['caller', 'callee']]);
    const series = (label: string, values: number[]): TimeSeries => ({
      ...makeTimeSeries(label, values),
      timestamps: values.map((_, i) => i * 60_000),
    });
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        'caller',
        [
          series('cpu_usage', [10, 10, 10, 10, 10, 90, 90, 90, 90, 90]),
          series('http.response.error_rate', [0, 0, 0, 0, 0, 5, 5, 5, 5, 5]),
        ],
      ],
      [
        'callee',
        [
          series('cpu_usage', [10, 10, 10, 10, 10, 11, 11, 11, 11, 11]),
          series('http.response.error_rate', [0, 0, 0, 0, 0, 3, 3, 3, 3, 3]),
        ],
      ],
    ]);
    const pruner = new TreePruner({
      containmentOrder: false,
      failureContainment: false,
      errorContainment: true,
      failedEdgeWeight: 0,
    });
    const graph = pruner.buildFaultGraph(callGraph, metrics, {
      injectTimeMs: 300_000,
      failedTraceEdges: [{ caller: 'caller', callee: 'callee', failed: 50, baseline: 0, novel }],
    });
    return { pruner, graph };
  }

  it('lifts the callee above its caller when both error rates rose on a known-shape failed edge', () => {
    const { pruner, graph } = errorCase(0);
    expect(graph.errorRateRises?.get('caller')).toBeCloseTo(5, 10);
    expect(graph.errorRateRises?.get('callee')).toBeCloseTo(3, 10);
    const results = pruner.analyze(graph, 2);
    expect(results[0]!.serviceId).toBe('callee');
    expect(results.map((result) => result.rank)).toEqual([1, 2]);
  });

  it('leaves the caller above when the edge carried a novel request shape', () => {
    const { pruner, graph } = errorCase(2);
    const results = pruner.analyze(graph, 2);
    expect(results[0]!.serviceId).toBe('caller');
  });

  it('does not measure error rises or move the order when the switch is off', () => {
    const callGraph = makeCallGraph(['caller', 'callee'], [['caller', 'callee']]);
    const series = (label: string, values: number[]): TimeSeries => ({
      ...makeTimeSeries(label, values),
      timestamps: values.map((_, i) => i * 60_000),
    });
    const metrics = new Map<string, readonly TimeSeries[]>([
      [
        'caller',
        [
          series('cpu_usage', [10, 10, 10, 10, 10, 90, 90, 90, 90, 90]),
          series('http.response.error_rate', [0, 0, 0, 0, 0, 5, 5, 5, 5, 5]),
        ],
      ],
      [
        'callee',
        [
          series('cpu_usage', [10, 10, 10, 10, 10, 11, 11, 11, 11, 11]),
          series('http.response.error_rate', [0, 0, 0, 0, 0, 3, 3, 3, 3, 3]),
        ],
      ],
    ]);
    const pruner = new TreePruner({
      containmentOrder: false,
      failureContainment: false,
      failedEdgeWeight: 0,
    });
    const graph = pruner.buildFaultGraph(callGraph, metrics, {
      injectTimeMs: 300_000,
      failedTraceEdges: [{ caller: 'caller', callee: 'callee', failed: 50, baseline: 0, novel: 0 }],
    });
    expect(graph.errorRateRises).toBeUndefined();
    expect(pruner.analyze(graph, 2)[0]!.serviceId).toBe('caller');
  });
});
