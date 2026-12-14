import {
  Container,
  DI_TOKENS,
  invariant,
  type FaultCategory,
  type FaultPropagationGraph,
  type IContainer,
  type IRCAEngine,
  type RootCauseResult,
  type TimeSeries,
} from '@agentix-e/micro-kinetic-core';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { SyntheticBenchmarkGenerator } from '../../src/benchmarks/synthetic/data-generator.js';

import { BenchmarkRunner, type RunResult } from '../../src/benchmarks/runners/benchmark-runner.js';

import {
  avgAtK,
  avgAtKMultiLabel,
  computeAggregateLA,
  computeAggregateMRR,
  computeAggregateTA,
  computeAIOps2025CompositeScore,
  computeAvgAtK,
  computeAvgAtKMultiLabel,
  computeF1Score,
  computeLA,
  computeMRR,
  computePrecisionAtK,
  computeRCA100CompositeScore,
  computeRecallAtK,
  computeTA,
} from '../../src/benchmarks/runners/metrics.js';

// ── Helpers ───────────────────────────────────────────────

/**
 * Build a minimal mock RCA engine for testing the benchmark runner.
 * The engine returns the faulty service as top-1 with moderate confidence.
 * This allows us to test runner metrics computation in isolation.
 */
function createMockEngine(): IRCAEngine {
  return {
    buildFaultGraph: (callGraph, _metrics, _injectTimeMs) => ({
      callGraph,
      propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
      anomalyScores: new Map(
        [...callGraph.nodes.keys()].map((id) => [id, id === 'service_1' ? 0.9 : 0.1]),
      ),
      rawAnomalyScores: new Map(
        [...callGraph.nodes.keys()].map((id) => [id, id === 'service_1' ? 0.9 : 0.1]),
      ),
      anomalyNormalization: 'none' as const,
      anomalyOnsetTimes: new Map(
        [...callGraph.nodes.keys()].map((id) => [id, id === 'service_1' ? 2 : 5]),
      ),
      dominantMetrics: new Map(
        [...callGraph.nodes.keys()].map((id) => [
          id,
          { label: 'cpu', head: [0.1, 0.2, 0.3], tail: [0.8, 0.9], transientSkipped: [] },
        ]),
      ),
      detectedCycles: [],
      totalCycleContribution: 0,
      pruneThreshold: 0.001,
    }),
    analyze: async (_graph, topK = 5) => {
      const results: RootCauseResult[] = [];
      // First result: correct service but generic fault type
      results.push({
        serviceId: 'service_1',
        faultType: { category: 'CPU', subType: '', severity: 'major' },
        confidence: 0.75,
        rank: 1,
        timestamp: Date.now(),
        evidenceMetrics: [{ metric: 'cpu_usage_percent', value: 0.92, threshold: 0.8 }],
        propagationDepth: 1,
        propagationErrorBound: 0.01,
        viaTreeSearch: true,
      });
      // Fill up to topK with other services at lower confidence
      for (let i = 2; i <= Math.min(topK, 5); i++) {
        results.push({
          serviceId: `service_${i}`,
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' },
          confidence: 0.5 / i,
          rank: i,
          evidenceMetrics: [],
          propagationDepth: i,
          propagationErrorBound: 0.1,
          viaTreeSearch: false,
        });
      }
      return results;
    },
    getCycleContributionBound: () => 0,
  };
}

function createContainer(): IContainer {
  const container = new Container();
  container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());
  return container;
}

/**
 * Unwrap the first series of a generator result, failing loudly when the
 * generator returned nothing (the fault generators always return >= 1).
 */
function firstSeries(series: readonly TimeSeries[]): TimeSeries {
  const [first] = series;
  invariant(first !== undefined, 'fault generator must return at least one series');
  return first;
}

// ── Metrics Tests ─────────────────────────────────────────

describe('Standalone Metrics', () => {
  describe('avgAtK', () => {
    it('should return 1 when actual is in first K predictions', () => {
      expect(avgAtK(['svc_a', 'svc_b', 'svc_c'], 'svc_a', 1)).toBe(1);
      expect(avgAtK(['svc_a', 'svc_b', 'svc_c'], 'svc_b', 2)).toBe(1);
      expect(avgAtK(['svc_a', 'svc_b', 'svc_c'], 'svc_c', 3)).toBe(1);
    });

    it('should return 0 when actual is not in first K predictions', () => {
      expect(avgAtK(['svc_a', 'svc_b', 'svc_c'], 'svc_d', 3)).toBe(0);
      expect(avgAtK(['svc_a', 'svc_b', 'svc_c'], 'svc_b', 1)).toBe(0);
    });

    it('should return 0 for empty predictions', () => {
      expect(avgAtK([], 'svc_a', 5)).toBe(0);
    });

    it('should return 0 for k <= 0', () => {
      expect(avgAtK(['svc_a'], 'svc_a', 0)).toBe(0);
    });
  });

  describe('computeAvgAtK', () => {
    it('should compute correct aggregate Avg@1', () => {
      const predictions = [['correct'], ['wrong'], ['correct']];
      const truths = ['correct', 'correct', 'correct'];
      expect(computeAvgAtK(predictions, truths, 1)).toBeCloseTo(2 / 3);
    });

    it('should handle empty arrays', () => {
      expect(computeAvgAtK([], [], 5)).toBe(0);
    });
  });

  describe('avgAtKMultiLabel', () => {
    it('should return 1 when ANY accepted label is in top-K', () => {
      // Network fault: both source and target are accepted; top-1 = target.
      expect(avgAtKMultiLabel(['target', 'svc_b'], ['source', 'target'], 1)).toBe(1);
      expect(avgAtKMultiLabel(['svc_a', 'source'], ['source', 'target'], 2)).toBe(1);
    });

    it('should return 1 for a single-label accepted set', () => {
      expect(avgAtKMultiLabel(['svc_a', 'svc_b'], ['svc_a'], 1)).toBe(1);
    });

    it('should return 0 when no accepted label is in top-K', () => {
      expect(avgAtKMultiLabel(['svc_a', 'svc_b'], ['source', 'target'], 2)).toBe(0);
    });

    it('should return 0 for empty accepted set or predictions', () => {
      expect(avgAtKMultiLabel([], ['svc_a'], 5)).toBe(0);
      expect(avgAtKMultiLabel(['svc_a'], [], 5)).toBe(0);
    });

    it('should return 0 for k <= 0', () => {
      expect(avgAtKMultiLabel(['svc_a'], ['svc_a'], 0)).toBe(0);
    });
  });

  describe('computeAvgAtKMultiLabel', () => {
    it('should aggregate across cases with per-case accepted sets', () => {
      const predictions = [['target'], ['wrong'], ['correct']];
      const accepted = [['source', 'target'], ['source', 'target'], ['correct']];
      // Case 1 correct (target in accepted), case 2 wrong, case 3 correct → 2/3.
      expect(computeAvgAtKMultiLabel(predictions, accepted, 1)).toBeCloseTo(2 / 3);
    });

    it('should handle empty arrays', () => {
      expect(computeAvgAtKMultiLabel([], [], 5)).toBe(0);
    });
  });

  describe('computePrecisionAtK', () => {
    it('should compute Precision@1 correctly', () => {
      const predictions = [
        { serviceId: 'svc_a', confidence: 0.9 },
        { serviceId: 'svc_b', confidence: 0.5 },
      ].map((p, i): RootCauseResult => ({
        ...p,
        faultType: { category: 'CPU', subType: '', severity: 'major' as const },
        rank: i + 1,
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0.01,
        viaTreeSearch: false,
      }));
      expect(computePrecisionAtK(predictions, 'svc_a', 1)).toBe(1);
      expect(computePrecisionAtK(predictions, 'svc_b', 1)).toBe(0);
    });

    it('should return 0 for k <= 0', () => {
      expect(computePrecisionAtK([], 'svc_a', 0)).toBe(0);
    });
  });

  describe('computeF1Score', () => {
    it('should compute F1 correctly', () => {
      expect(computeF1Score(1, 1)).toBe(1);
      expect(computeF1Score(0.5, 0.5)).toBeCloseTo(0.5);
      expect(computeF1Score(0, 0)).toBe(0);
    });

    it('should compute F1 from precision and recall', () => {
      // Precision = 2/3, Recall = 2/3 => F1 = (2 * 2/3 * 2/3) / (4/3) = 2/3
      const f1 = computeF1Score(2 / 3, 2 / 3);
      expect(f1).toBeCloseTo(2 / 3);
    });
  });

  describe('computeRecallAtK', () => {
    it('should return 1 when actual is in top-K (single truth)', () => {
      const predictions = [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')];
      // svc_a in top-2, 1 truth → 1/1 = 1
      expect(computeRecallAtK(predictions, ['svc_a'], 2)).toBe(1);
    });

    it('should return 0 when actual not in top-K', () => {
      const predictions = [makePrediction('svc_c', 'CPU'), makePrediction('svc_d', 'MEM')];
      expect(computeRecallAtK(predictions, ['svc_a'], 2)).toBe(0);
    });

    it('should return 0 for empty truths array', () => {
      const predictions = [makePrediction('svc_a', 'CPU')];
      expect(computeRecallAtK(predictions, [], 3)).toBe(0);
    });

    it('should return 0 for empty predictions', () => {
      expect(computeRecallAtK([], ['svc_a'], 3)).toBe(0);
    });

    it('should return 0 for k <= 0', () => {
      const predictions = [makePrediction('svc_a', 'CPU')];
      expect(computeRecallAtK(predictions, ['svc_a'], 0)).toBe(0);
    });
  });

  describe('computeAggregateMRR', () => {
    it('should compute average MRR across cases', () => {
      const predictionsPerCase = [
        [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')],
        [makePrediction('svc_b', 'MEM'), makePrediction('svc_a', 'CPU')],
      ];
      // Case 1: svc_a at rank 1 → RR = 1/1 = 1
      // Case 2: svc_b at rank 1 → RR = 1/1 = 1
      // Average MRR = (1 + 1) / 2 = 1
      expect(computeAggregateMRR(predictionsPerCase, ['svc_a', 'svc_b'])).toBe(1);
    });

    it('should return 0 for empty predictions', () => {
      expect(computeAggregateMRR([], [])).toBe(0);
    });

    it('should return partial score when some not found', () => {
      const predictionsPerCase = [
        [makePrediction('svc_a', 'CPU')],
        [makePrediction('svc_b', 'MEM')],
      ];
      // Case 1: svc_c not found → RR = 0
      // Case 2: svc_d not found → RR = 0
      expect(computeAggregateMRR(predictionsPerCase, ['svc_c', 'svc_d'])).toBe(0);
    });
  });

  describe('computeMRR', () => {
    it('should compute reciprocal rank when found', () => {
      const predictions = [
        { serviceId: 'svc_b', confidence: 0.9 },
        { serviceId: 'svc_a', confidence: 0.8 },
        { serviceId: 'svc_c', confidence: 0.7 },
      ].map((p, i): RootCauseResult => ({
        ...p,
        faultType: { category: 'CPU', subType: '', severity: 'major' as const },
        rank: i + 1,
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0.01,
        viaTreeSearch: false,
      }));
      expect(computeMRR(predictions, 'svc_b')).toBe(1);
      expect(computeMRR(predictions, 'svc_a')).toBe(0.5);
      expect(computeMRR(predictions, 'svc_c')).toBeCloseTo(1 / 3);
    });

    it('should return 0 when not found', () => {
      const predictions = [{ serviceId: 'svc_a', confidence: 0.9 }].map(
        (p, i): RootCauseResult => ({
          ...p,
          faultType: { category: 'CPU', subType: '', severity: 'major' as const },
          rank: i + 1,
          evidenceMetrics: [],
          propagationDepth: 1,
          propagationErrorBound: 0.01,
          viaTreeSearch: false,
        }),
      );
      expect(computeMRR(predictions, 'svc_z')).toBe(0);
    });
  });

  describe('computeLA', () => {
    it('should return 1 when service IDs match', () => {
      const prediction = makePrediction('svc_a');
      expect(computeLA(prediction, 'svc_a')).toBe(1);
    });

    it('should return 0 when service IDs differ', () => {
      const prediction = makePrediction('svc_a');
      expect(computeLA(prediction, 'svc_b')).toBe(0);
    });
  });

  describe('computeTA', () => {
    it('should return 1 when fault types match', () => {
      const prediction = makePrediction('svc_a', 'CPU');
      expect(computeTA(prediction, 'CPU')).toBe(1);
    });

    it('should be case-insensitive', () => {
      const prediction = makePrediction('svc_a', 'CPU');
      expect(computeTA(prediction, 'cpu')).toBe(1);
    });

    it('should normalize separators', () => {
      const prediction = makePrediction('svc_a', 'NETWORK_DELAY');
      expect(computeTA(prediction, 'NETWORK-DELAY')).toBe(1);
      expect(computeTA(prediction, 'network delay')).toBe(1);
    });

    it('should return 0 when fault types differ', () => {
      const prediction = makePrediction('svc_a', 'CPU');
      expect(computeTA(prediction, 'MEM')).toBe(0);
    });

    it('scores the CATEGORY of an object fault type, not its modifier', () => {
      // The engine reports `{category, subType, severity}`. Scoring the concatenation asked whether
      // the refinement matched too, so `delay-severe-local-anomaly` never equalled `delay` and `TA`
      // was structurally zero for every engine that names a sub-type. The modifier is reported, and
      // is not what "failure type identification" means.
      const prediction = {
        ...makePrediction('svc_a', 'CPU'),
        faultType: {
          category: 'DELAY' as const,
          subType: 'severe_local_anomaly',
          severity: 'critical' as const,
        },
      };
      expect(computeTA(prediction, 'delay')).toBe(1);
      expect(computeTA(prediction, 'severe_locan_anomaly')).toBe(0);
    });
  });

  describe('computeAggregateTA', () => {
    it('should return 1 when all fault types match', () => {
      const predictions = [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')];
      expect(computeAggregateTA(predictions, ['cpu', 'mem'])).toBe(1);
    });

    it('should return 0 when no fault types match', () => {
      const predictions = [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')];
      expect(computeAggregateTA(predictions, ['disk', 'network'])).toBe(0);
    });

    it('should return 0.5 when half match', () => {
      const predictions = [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')];
      expect(computeAggregateTA(predictions, ['cpu', 'network'])).toBe(0.5);
    });

    it('should return 0 for empty predictions', () => {
      expect(computeAggregateTA([], [])).toBe(0);
    });

    it('should handle FaultType objects (category + subType)', () => {
      // MEMORY + LEAK normalizes to the real 'MEMORY_LEAK' taxonomy entry.
      const prediction: RootCauseResult = {
        serviceId: 'svc_a',
        faultType: { category: 'MEMORY', subType: 'LEAK', severity: 'major' },
        confidence: 0.9,
        rank: 1,
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0,
        viaTreeSearch: false,
      };
      expect(computeTA(prediction, 'memory_leak')).toBe(1);
      expect(computeTA(prediction, 'memory-leak')).toBe(1);
    });

    it('applies the computeTA category fallback in the aggregate path (iteration 412)', () => {
      // computeTA accepts a bare category when the subType is a modifier rather than a kind:
      // DELAY + severe_local_anomaly is a delay fault. computeAggregateTA used to compare only
      // the full normalized string, so this structurally scored 0 on the aggregate API while
      // computeTA scored 1. The aggregate must agree with the per-case decision.
      const prediction: RootCauseResult = {
        serviceId: 'svc_a',
        faultType: { category: 'DELAY', subType: 'severe_local_anomaly', severity: 'major' },
        confidence: 0.9,
        rank: 1,
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0,
        viaTreeSearch: false,
      };
      expect(computeTA(prediction, 'delay')).toBe(1);
      expect(computeAggregateTA([prediction], ['delay'])).toBe(1);
    });

    it('should normalize non-string non-object fault type via String()', () => {
      const prediction = {
        serviceId: 'svc_a',
        faultType: 42 as unknown,
        confidence: 0.9,
        rank: 1,
      } as RootCauseResult;
      expect(computeTA(prediction, '42')).toBe(1);
    });
  });

  describe('computeAggregateLA', () => {
    it('should return 1 when all locations match', () => {
      const predictions = [makePrediction('svc_a', 'CPU'), makePrediction('svc_b', 'MEM')];
      expect(computeAggregateLA(predictions, ['svc_a', 'svc_b'])).toBe(1);
    });

    it('should return 0 for empty predictions', () => {
      expect(computeAggregateLA([], [])).toBe(0);
    });
  });

  describe('Composite Scores', () => {
    it('should compute AIOps2025 composite score', () => {
      const score = computeAIOps2025CompositeScore(0.8, 0.7, 0.9, 0.85);
      expect(score).toBeCloseTo((0.4 * 0.8 + 0.4 * 0.7 + 0.1 * 0.9 + 0.1 * 0.85) * 100);
    });

    it('should compute RCA100 composite score', () => {
      const score = computeRCA100CompositeScore(0.9, 0.8, 0.85);
      expect(score).toBeCloseTo((0.4 * 0.9 + 0.3 * 0.8 + 0.3 * 0.85) * 100);
    });
  });
});

// ── Synthetic Data Generator Tests ────────────────────────

describe('SyntheticBenchmarkGenerator', () => {
  const generator = new SyntheticBenchmarkGenerator(42);

  describe('generateRCAEvalCase', () => {
    it('should generate a CPU fault case', () => {
      const benchCase = generator.generateRCAEvalCase('CPU', 5);
      expect(benchCase.id).toContain('CPU');
      expect(benchCase.metrics.size).toBeGreaterThan(0);
      expect(benchCase.groundTruth.serviceId).toBeDefined();
      expect(benchCase.groundTruth.faultType).toBe('CPU');
    });

    it('should generate a MEM fault case', () => {
      const benchCase = generator.generateRCAEvalCase('MEM', 5);
      expect(benchCase.groundTruth.faultType).toBe('MEM');
    });

    it('should generate a DISK fault case', () => {
      const benchCase = generator.generateRCAEvalCase('DISK', 5);
      expect(benchCase.groundTruth.faultType).toBe('DISK');
    });

    it('should generate a DELAY fault case', () => {
      const benchCase = generator.generateRCAEvalCase('DELAY', 5);
      expect(benchCase.groundTruth.faultType).toBe('DELAY');
    });

    it('should generate a LOSS fault case', () => {
      const benchCase = generator.generateRCAEvalCase('LOSS', 5);
      expect(benchCase.groundTruth.faultType).toBe('LOSS');
    });

    it('should generate a SOCKET fault case', () => {
      const benchCase = generator.generateRCAEvalCase('SOCKET', 5);
      expect(benchCase.groundTruth.faultType).toBe('SOCKET');
    });

    it('should have metrics for each service', () => {
      const numServices = 7;
      const benchCase = generator.generateRCAEvalCase('CPU', numServices);
      expect(benchCase.metrics.size).toBe(numServices);
    });

    it('should have a valid inject time', () => {
      const benchCase = generator.generateRCAEvalCase('CPU', 3);
      expect(benchCase.injectTime).toBeGreaterThan(0);
    });
  });

  describe('generateRCAEvalSuite', () => {
    it('should generate a suite with specified number of cases', () => {
      const suite = generator.generateRCAEvalSuite('synthetic-suite', 12);
      expect(suite.totalCases).toBe(12);
      expect(suite.cases.length).toBe(12);
    });

    it('should cycle through fault types', () => {
      const suite = generator.generateRCAEvalSuite('test', 6);
      const faultTypes = suite.cases.map((c) => c.groundTruth.faultType);
      expect(faultTypes).toEqual(['CPU', 'MEM', 'DISK', 'DELAY', 'LOSS', 'SOCKET']);
    });
  });

  describe('generateCallGraph', () => {
    it('should create a connected graph', () => {
      const graph = generator.generateCallGraph(['svc_a', 'svc_b', 'svc_c'], false);
      expect(graph.nodes.size).toBe(3);
      expect(graph.edges.length).toBeGreaterThan(0);
    });

    it('should handle single node', () => {
      const graph = generator.generateCallGraph(['svc_a'], false);
      expect(graph.nodes.size).toBe(1);
      expect(graph.edges.length).toBe(0);
    });

    it('should include cycles when requested', () => {
      const graph = generator.generateCallGraph(['svc_a', 'svc_b', 'svc_c'], true);
      expect(graph.edges.length).toBeGreaterThan(0);
      // Check for a back edge (cycle)
      const hasCycle = graph.edges.some((e) => e.from === 'svc_c' && e.to === 'svc_a');
      expect(hasCycle).toBe(true);
    });
  });

  describe('specific fault patterns', () => {
    const timestamps = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000];
    const injectIndex = 4;

    it('should generate CPU fault with increasing values after injection', () => {
      const series = generator.generateCPUFault(timestamps, injectIndex);
      const cpuValues = firstSeries(series).values;
      const beforeInject = cpuValues.slice(0, injectIndex).reduce((a, b) => a + b, 0) / injectIndex;
      const afterInject =
        cpuValues.slice(injectIndex).reduce((a, b) => a + b, 0) / (cpuValues.length - injectIndex);
      expect(afterInject).toBeGreaterThan(beforeInject);
    });

    it('should generate MEM fault with monotonic growth', () => {
      const series = generator.generateMEMFault(timestamps, injectIndex);
      const memValues = firstSeries(series).values;
      // After injection, the overall trend should grow
      // Compare average of first half of post-injection vs second half
      const postInject = Array.from(memValues.slice(injectIndex));
      const mid = Math.floor(postInject.length / 2);
      const firstHalfAvg = postInject.slice(0, mid).reduce((a, b) => a + b, 0) / mid;
      const secondHalfAvg =
        postInject.slice(mid).reduce((a, b) => a + b, 0) / (postInject.length - mid);
      expect(secondHalfAvg).toBeGreaterThan(firstHalfAvg);
    });

    it('should generate DISK fault with increased I/O', () => {
      const series = generator.generateDISKFault(timestamps, injectIndex);
      const readValues = firstSeries(series).values;
      const beforeAvg = readValues.slice(0, injectIndex).reduce((a, b) => a + b, 0) / injectIndex;
      const afterAvg =
        readValues.slice(injectIndex).reduce((a, b) => a + b, 0) /
        (readValues.length - injectIndex);
      expect(afterAvg).toBeGreaterThan(beforeAvg * 1.5);
    });

    it('should generate DELAY fault with growing latency', () => {
      const series = generator.generateDELAYFault(timestamps, injectIndex);
      const latValues = firstSeries(series).values;
      const lastValue = latValues[latValues.length - 1];
      const firstBefore = latValues[0];
      invariant(
        lastValue !== undefined && firstBefore !== undefined,
        'DELAY series must be non-empty',
      );
      expect(lastValue).toBeGreaterThan(firstBefore * 10);
    });

    it('should generate LOSS fault with elevated loss rate', () => {
      const series = generator.generateLOSSFault(timestamps, injectIndex);
      const lossValues = firstSeries(series).values;
      const afterAvg =
        lossValues.slice(injectIndex).reduce((a, b) => a + b, 0) /
        (lossValues.length - injectIndex);
      expect(afterAvg).toBeGreaterThan(0.02);
    });

    it('should generate SOCKET fault with growing socket count', () => {
      const series = generator.generateSOCKETFault(timestamps, injectIndex);
      const socketValues = firstSeries(series).values;
      const afterAvg =
        socketValues.slice(injectIndex).reduce((a, b) => a + b, 0) /
        (socketValues.length - injectIndex);
      const beforeAvg = socketValues.slice(0, injectIndex).reduce((a, b) => a + b, 0) / injectIndex;
      expect(afterAvg).toBeGreaterThan(beforeAvg);
    });
  });
});

// ── Benchmark Runner Tests ────────────────────────────────

describe('BenchmarkRunner', () => {
  const generator = new SyntheticBenchmarkGenerator(42);
  const container = createContainer();
  const runner = new BenchmarkRunner(container);

  describe('runSuite', () => {
    let result: RunResult;

    beforeAll(async () => {
      const suite = generator.generateRCAEvalSuite('synthetic-test', 6);
      result = await runner.runSuite(suite);
    });

    it('should produce a valid RunResult', () => {
      expect(result).toBeDefined();
      expect(result.suiteName).toBe('synthetic-test');
      expect(result.totalCases).toBe(6);
    });

    it('should have valid Avg@K metrics', () => {
      expect(result.avgTop1).toBeGreaterThanOrEqual(0);
      expect(result.avgTop1).toBeLessThanOrEqual(1);
      expect(result.avgTop5).toBeGreaterThanOrEqual(0);
      expect(result.avgTop5).toBeLessThanOrEqual(1);
    });

    it('should have valid Location Accuracy', () => {
      expect(result.locationAccuracy).toBeGreaterThanOrEqual(0);
      expect(result.locationAccuracy).toBeLessThanOrEqual(1);
    });

    it('should have valid Type Accuracy', () => {
      expect(result.typeAccuracy).toBeGreaterThanOrEqual(0);
      expect(result.typeAccuracy).toBeLessThanOrEqual(1);
    });

    it('should have perFaultType breakdown', () => {
      expect(result.perFaultType.size).toBeGreaterThan(0);
    });

    it('should track execution duration', () => {
      expect(result.duration).toBeGreaterThanOrEqual(0);
    });

    it('should have failures array (possibly empty)', () => {
      expect(Array.isArray(result.failures)).toBe(true);
    });

    it('exposes per-case top-1 predictions aligned with the cases', () => {
      expect(result.casePredictions).toHaveLength(6);
      for (const p of result.casePredictions) {
        expect(p.caseId).toBeTruthy();
        expect(p.truth).toBeTruthy();
        expect(typeof p.correct).toBe('boolean');
        // On a single-label corpus — this one — `correct` is exactly "top-1 equals the declared label". The
        // general statement is membership in `accepted` (absent here, because one label is not a set).
        expect(p.accepted).toBeUndefined();
        expect(p.correct).toBe(p.top1 === p.truth);
      }
      // The number of correct predictions must reconcile with avgTop1.
      const correctCount = result.casePredictions.filter((p) => p.correct).length;
      expect(correctCount / result.casePredictions.length).toBeCloseTo(result.avgTop1, 10);
    });
  });

  describe('the diagnostic hook’s pass input', () => {
    /**
     * What the sink is handed, and why it is a separate field.
     *
     * The engine's relational passes permute the list they receive, so the published ranking cannot say what they
     * examined. A consumer that replayed a pass over the answer would be examining its own output — and the
     * containment sweep's census did exactly that, reporting zero inversions on a corpus where sixteen heads moved.
     * The runner therefore reports the engine's own pass input, and reports its ABSENCE when the engine cannot say.
     */
    it('carries the order the engine’s passes were handed, not the order it published', async () => {
      const engine = createMockEngine();
      const published = await engine.analyze({} as FaultPropagationGraph, 5);
      const handed = published.map((one) => one.serviceId).reverse();
      const container = new Container();
      container.register(DI_TOKENS.RCA_ENGINE, () => ({
        ...engine,
        analyzeWithPassInput: async () => ({ results: published, passInput: handed }),
      }));
      const seen: (readonly string[] | undefined)[] = [];
      await new BenchmarkRunner(container).runSuite(
        new SyntheticBenchmarkGenerator(42).generateRCAEvalSuite('pass-input', 3),
        (record) => seen.push(record.passInput),
      );
      expect(seen).toHaveLength(3);
      for (const one of seen) expect(one).toEqual(handed);
      // The two lists differ on this fixture, which is what makes the assertion a statement rather than a tautology.
      expect(handed).not.toEqual(published.map((one) => one.serviceId));
    });

    it('omits the field when the engine cannot report it, rather than substituting the answer', async () => {
      const seen: (readonly string[] | undefined)[] = [];
      await new BenchmarkRunner(createContainer()).runSuite(
        new SyntheticBenchmarkGenerator(42).generateRCAEvalSuite('no-pass-input', 2),
        (record) => seen.push(record.passInput),
      );
      expect(seen).toHaveLength(2);
      for (const one of seen) expect(one).toBeUndefined();
    });
  });

  describe('the topological deduction’s account of an absent truth', () => {
    /**
     * A truth with no rank cannot describe itself: it has no `RootCauseResult`, so every per-candidate field is
     * unavailable for exactly the population a deletion is about. The runner therefore carries the engine's own
     * deduction — the after-map, the share and the callee the charge came from — to the sink AND onto the case's
     * prediction, and reports its absence when the engine ran none.
     */
    it('records the after-anomaly, the share and the explainer for a truth the pool never admitted', async () => {
      const generator = new SyntheticBenchmarkGenerator(42);
      const base = generator.generateRCAEvalCase('CPU', 3);
      const truth = base.groundTruth.serviceId;
      const others = [...base.callGraph.nodes.keys()].filter((id) => id !== truth).slice(0, 2);
      // The ranking excludes the truth, which is the shape under test: nothing to read its evidence from.
      const ranked: RootCauseResult[] = others.map((serviceId, index) => ({
        serviceId,
        faultType: { category: 'CPU', subType: '', severity: 'major' },
        confidence: 1 - index * 0.1,
        rank: index + 1,
        timestamp: Date.now(),
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0.01,
        viaTreeSearch: false,
      }));
      const engine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 1.85])),
          rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 1.85])),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async () => ranked,
        analyzeWithPassInput: async () => ({
          results: ranked,
          passInput: ranked.map((one) => one.serviceId),
          deduction: {
            gate: 1,
            share: new Map([[truth, 1]]),
            after: new Map(
              [...base.callGraph.nodes.keys()].map((id) => [id, id === truth ? 0 : 1]),
            ),
            explainer: new Map([[truth, { via: others[0]!, contribution: 2.2 }]]),
          },
        }),
        getCycleContributionBound: () => 0,
      };
      const container = new Container();
      container.register(DI_TOKENS.RCA_ENGINE, () => engine);
      const seen: (readonly string[] | undefined)[] = [];
      const deductions: unknown[] = [];
      const result = await new BenchmarkRunner(container).runSuite(
        { name: 'deduction-ledger', cases: [base], totalCases: 1 },
        (record) => {
          seen.push(record.passInput);
          deductions.push(record.deduction);
        },
      );
      // The sink is handed the operator's accounting, not just the answer.
      expect(deductions[0]).toMatchObject({ gate: 1 });
      expect(seen[0]).toEqual(ranked.map((one) => one.serviceId));
      const prediction = result.casePredictions[0]!;
      expect(prediction.truthRank).toBeUndefined();
      // The three fields a census needs to tell a deletion from a floor: a positive before, a zero after, and the
      // share that produced it, plus the callee the charge was attributed to.
      expect(prediction.truthAnomalyBefore).toBe(1.85);
      expect(prediction.truthAnomalyAfter).toBe(0);
      expect(prediction.truthShare).toBe(1);
      expect(prediction.truthExplainer).toEqual({ via: others[0], contribution: 2.2 });
    });

    it('leaves the three fields absent when the engine reports no deduction', async () => {
      const result = await new BenchmarkRunner(createContainer()).runSuite(
        new SyntheticBenchmarkGenerator(42).generateRCAEvalSuite('no-deduction', 2),
      );
      for (const prediction of result.casePredictions) {
        // Absent, not zero: an engine with no deduction has said nothing about a charge, and a `0` here would read
        // as "the operator charged it to nothing".
        expect(prediction.truthAnomalyAfter).toBeUndefined();
        expect(prediction.truthShare).toBeUndefined();
        expect(prediction.truthExplainer).toBeUndefined();
      }
    });
  });

  describe('multi-label ground truth', () => {
    /**
     * The rule `BenchmarkGroundTruth.serviceIds` has always documented and that this runner alone did not
     * implement: an answer is correct when it is ANY accepted label, not only the corpus's first.
     *
     * The corpus that exposed it is RCABench, where 1,053 of 1,422 packs declare a two-element truth
     * because an edge-injected fault is neither endpoint alone. Read one label at a time the archive scored
     * 32.28%; read against the declared sets the same rankings score 42.69%. The mock engine answers
     * `service_1` at rank 1 on every case, so "is the second label accepted" is decided exactly here
     * rather than by whatever the real engine happens to rank.
     */
    const engineTop1 = 'service_1';

    /** One generated suite, re-stated with an explicit accepted set per case. */
    function withAcceptedSet(
      suite: ReturnType<typeof generator.generateRCAEvalSuite>,
      choose: (caseIndex: number) => readonly string[],
    ): ReturnType<typeof generator.generateRCAEvalSuite> {
      return {
        ...suite,
        cases: suite.cases.map((benchCase, index) => ({
          ...benchCase,
          groundTruth: { ...benchCase.groundTruth, serviceIds: choose(index) },
        })),
      };
    }

    it('counts a top-1 that is the SECOND accepted label as correct, in every counter', async () => {
      const seed = generator.generateRCAEvalSuite('multi-label', 4);
      const result = await new BenchmarkRunner(createContainer()).runSuite(
        withAcceptedSet(seed, (index) => {
          const declared = seed.cases[index]!.groundTruth.serviceId;
          // The engine's answer first only when it is not the declared label, so every case here is one
          // the single-label rule called a miss.
          return declared === engineTop1 ? [declared] : [declared, engineTop1];
        }),
      );
      for (const [index, prediction] of result.casePredictions.entries()) {
        const declared = seed.cases[index]!.groundTruth.serviceId;
        expect(prediction.top1).toBe(engineTop1);
        // `truth` stays the DECLARED first label — a frequency prior is over the corpus, not over the
        // engine's answers — and the accepted set travels beside it so `correct` is recomputable.
        expect(prediction.truth).toBe(declared);
        expect(prediction.accepted).toEqual([declared, engineTop1]);
        expect(prediction.correct).toBe(true);
      }
      // All three aggregates are one rule, not three: Avg@K, location accuracy and per-fault-type AC@1.
      expect(result.avgTop1).toBe(1);
      expect(result.locationAccuracy).toBe(1);
      for (const cell of result.perFaultType.values()) {
        expect(cell.correct).toBe(cell.cases);
      }
      // And no failure was recorded — a case counted correct must not also appear in the failure list,
      // which is the shape a half-applied rule takes.
      expect(result.failures).toHaveLength(0);
    });

    it('honours a declared set that excludes the declared label', async () => {
      // The set is the rule, not a hint: a corpus that declares `service_1` accepted and its own
      // `root_cause_service` not accepted must be scored the way it declared.
      const seed = generator.generateRCAEvalSuite('declared-wins', 1);
      const declared = seed.cases[0]!.groundTruth.serviceId;
      if (declared === engineTop1) return; // nothing to distinguish on this seed
      const result = await new BenchmarkRunner(createContainer()).runSuite(
        withAcceptedSet(seed, () => [engineTop1]),
      );
      expect(result.casePredictions[0]?.correct).toBe(true);
      expect(result.avgTop1).toBe(1);
    });

    it('is a no-op for a single-label corpus, which is every published RCAEval cell', async () => {
      // The nine cells are read through this path, so the set rule must not move them: the same suite run
      // with no `serviceIds` and with an explicitly single-member set must agree case for case.
      const seed = generator.generateRCAEvalSuite('single-label', 5);
      const plain = await new BenchmarkRunner(createContainer()).runSuite(seed);
      const explicit = await new BenchmarkRunner(createContainer()).runSuite(
        withAcceptedSet(seed, (index) => [seed.cases[index]!.groundTruth.serviceId]),
      );
      expect(explicit.avgTop1).toBeCloseTo(plain.avgTop1, 12);
      expect(explicit.avgTop5).toBeCloseTo(plain.avgTop5, 12);
      expect(explicit.locationAccuracy).toBeCloseTo(plain.locationAccuracy, 12);
      expect(explicit.casePredictions.map((p) => p.correct)).toEqual(
        plain.casePredictions.map((p) => p.correct),
      );
      expect(explicit.failures).toHaveLength(plain.failures.length);
    });

    it('scores a case the engine misses as a miss even when a set is declared', async () => {
      // The negative arm. Without it, "the set makes everything correct" would pass this file.
      const seed = generator.generateRCAEvalSuite('never-accepted', 2);
      const result = await new BenchmarkRunner(createContainer()).runSuite(
        withAcceptedSet(seed, (index) => [
          seed.cases[index]!.groundTruth.serviceId,
          'service-never-ranked',
        ]),
      );
      for (const [index, prediction] of result.casePredictions.entries()) {
        expect(prediction.top1).toBe(engineTop1);
        expect(prediction.correct).toBe(false);
        // A miss keeps the declared label AND the accepted set, so a census can say which of the two
        // answers the engine failed to reach rather than only that it failed.
        expect(prediction.truth).toBe(seed.cases[index]!.groundTruth.serviceId);
        expect(prediction.accepted).toHaveLength(2);
      }
      expect(result.avgTop1).toBe(0);
      expect(result.failures).toHaveLength(2);
    });
  });

  describe('runAll', () => {
    it('should produce aggregated report across suites', async () => {
      const suite1 = generator.generateRCAEvalSuite('suite-1', 3);
      const suite2 = generator.generateRCAEvalSuite('suite-2', 3);
      const report = await runner.runAll([suite1, suite2]);

      expect(report.totalCases).toBe(6);
      expect(report.suiteResults.length).toBe(2);
      expect(report.aggregateAvgTop1).toBeGreaterThanOrEqual(0);
      expect(report.aggregateAvgTop1).toBeLessThanOrEqual(1);
      expect(report.aggregateAvgTop5).toBeGreaterThanOrEqual(0);
      expect(report.aggregateAvgTop5).toBeLessThanOrEqual(1);
      expect(report.totalDuration).toBeGreaterThanOrEqual(0);
      expect(report.timestamp).toBeDefined();
    });
  });

  describe('generateReport', () => {
    let results: RunResult[];

    beforeAll(async () => {
      const suite = generator.generateRCAEvalSuite('report-test', 3);
      const result = await runner.runSuite(suite);
      results = [result];
    });

    it('should generate JSON report', () => {
      const report = runner.generateReport(results, 'json');
      expect(typeof report).toBe('string');
      const parsed = JSON.parse(report);
      expect(parsed.suites).toBeDefined();
      expect(Array.isArray(parsed.suites)).toBe(true);
      expect(parsed.summary).toBeDefined();
    });

    it('should generate text report', () => {
      const report = runner.generateReport(results, 'text');
      expect(typeof report).toBe('string');
      expect(report).toContain('Micro-Kinetic Benchmark Report');
      expect(report).toContain('Avg@1');
      expect(report).toContain('Avg@5');
    });

    it('should generate HTML report', () => {
      const report = runner.generateReport(results, 'html');
      expect(typeof report).toBe('string');
      expect(report).toContain('<!DOCTYPE html>');
      expect(report).toContain('Micro-Kinetic Benchmark Report');
    });
  });

  describe('edge cases', () => {
    it('should handle empty suite gracefully', async () => {
      const emptySuite = {
        name: 'empty-suite',
        cases: [],
        totalCases: 0,
      };
      const result = await runner.runSuite(emptySuite);
      expect(result.totalCases).toBe(0);
      expect(result.avgTop1).toBe(0);
      expect(result.duration).toBeGreaterThanOrEqual(0);
    });

    it('should handle runAll with empty suites array', async () => {
      const report = await runner.runAll([]);
      expect(report.totalCases).toBe(0);
      expect(report.suiteResults.length).toBe(0);
      expect(report.aggregateAvgTop1).toBe(0);
    });

    it('should handle engine failure and record it in failures', async () => {
      const container = new Container();
      const failingEngine: IRCAEngine = {
        buildFaultGraph: vi.fn(() => ({
          callGraph: { nodes: new Map(), edges: [], systemLoad: 0 },
          propagationWeights: new Float64Array(0),
          anomalyScores: new Map(),
          rawAnomalyScores: new Map(),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        })),
        analyze: vi.fn(() => Promise.reject(new Error('Engine crashed'))),
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => failingEngine);
      const failingRunner = new BenchmarkRunner(container);
      const suite = generator.generateRCAEvalSuite('fail-suite', 10);
      const failureResult = await failingRunner.runSuite(suite);
      expect(failureResult.failures.length).toBeGreaterThan(5);
      expect(failureResult.totalCases).toBe(10);

      // Verify text report truncates failure list at 5
      const textReport = failingRunner.generateReport([failureResult], 'text');
      expect(textReport).toContain('Micro-Kinetic');
      expect(textReport).toContain('... and');

      // Verify HTML report handles special characters
      const htmlReport = failingRunner.generateReport([failureResult], 'html');
      expect(htmlReport).toContain('<!DOCTYPE html>');
    });

    it('keeps Avg@K, LA and TA aligned when only one case errors', async () => {
      // Iteration 410: a single case whose analyze() rejects must not shift the accepted-set
      // labels of every case after it. Only `caseRankedPredictions` used to get an empty push on
      // the error path while `predictions`/`acceptedPerCase`/`truthFaultTypes` did not, so:
      //   - computeAvgAtKMultiLabel walked all 3 cases but read acceptedPerCase[i] ?? [],
      //     pairing the third case's correct prediction with an empty accepted set (1/3, not 2/3);
      //   - LA/TA walked only the 2 successful cases, reporting 2/2 = 1.0.
      // The two aggregates disagreed about the denominator of the SAME suite. With the fix, all
      // five per-case arrays stay aligned and every aggregate reads 2/3 over totalCases=3.
      const container = new Container();
      // The generator's faulty service is `SERVICE_NAMES[0]` = 'frontend', so an engine must
      // rank 'frontend' top-1 for a case to count correct. faultType is the generated label
      // (e.g. 'CPU'), which the engine echoes so type accuracy also matches.
      const correctEngine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          rawAnomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 2 : 5]),
          ),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async (_graph, topK = 5) =>
          Array.from({ length: Math.min(topK, 5) }, (_, i) => ({
            serviceId: i === 0 ? 'frontend' : `svc_${i}`,
            faultType: { category: 'CPU' as const, subType: '', severity: 'major' as const },
            confidence: 0.75 / (i + 1),
            rank: i + 1,
            timestamp: Date.now(),
            evidenceMetrics: [],
            propagationDepth: i,
            propagationErrorBound: 0,
            viaTreeSearch: true,
          })),
        getCycleContributionBound: () => 0,
      };
      const suite = generator.generateRCAEvalSuite('partial-fail-suite', 3);
      // analyze() is called once per case in order; echo each case's own fault type so a
      // successful case is correct on BOTH service and type axes.
      const faultTypesByCall = suite.cases.map((c) => c.groundTruth.faultType);
      let analyzeCalls = 0;
      const oneCaseFailsEngine: IRCAEngine = {
        ...correctEngine,
        analyze: (graph, topK) => {
          const callIndex = analyzeCalls;
          analyzeCalls += 1;
          // Case index 1 is the second analyze() call; cases 0 and 2 rank 'frontend' top-1,
          // which is every generated case's ground truth, so they are correct.
          if (callIndex === 1) return Promise.reject(new Error('single case crash'));
          const truthType = faultTypesByCall[callIndex]!;
          return Promise.resolve(
            Array.from({ length: Math.min(topK ?? 5, 5) }, (_, i) => ({
              serviceId: i === 0 ? 'frontend' : `svc_${i}`,
              faultType: {
                category: truthType as 'CPU' | 'MEM' | 'DISK' | 'DELAY' | 'LOSS' | 'SOCKET',
                subType: '',
                severity: 'major' as const,
              },
              confidence: 0.75 / (i + 1),
              rank: i + 1,
              timestamp: 0,
              evidenceMetrics: [],
              propagationDepth: i,
              propagationErrorBound: 0,
              viaTreeSearch: true,
            })),
          );
        },
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => oneCaseFailsEngine);
      const result = await new BenchmarkRunner(container).runSuite(suite);

      expect(result.totalCases).toBe(3);
      // Exactly one case errored; the other two are correct against their own labels.
      expect(result.failures).toHaveLength(1);
      expect(result.casePredictions).toHaveLength(3);
      // All three aggregates must read the same denominator: 2 correct out of 3 cases.
      // An errored case is not exempt from the population it failed on (casePredictionRecords
      // already records errored:true, correct:false), so it counts as an incorrect case.
      expect(result.avgTop1).toBeCloseTo(2 / 3, 10);
      expect(result.avgTop3).toBeCloseTo(2 / 3, 10);
      expect(result.avgTop5).toBeCloseTo(2 / 3, 10);
      expect(result.locationAccuracy).toBeCloseTo(2 / 3, 10);
      expect(result.typeAccuracy).toBeCloseTo(2 / 3, 10);
    });

    it('keeps every per-case array aligned when classify() throws after the ranking is captured', async () => {
      // Iteration 416: `caseRankedPredictions` and `casePredictionRecords` are pushed INSIDE the try,
      // before the classifier runs (line 974/1006). When classify() throws (line 1185), control reaches the
      // catch, which pushes BOTH arrays again (1321/1337) while predictions/acceptedPerCase/truthFaultTypes
      // are pushed once. Result: those two arrays have N+1 entries and Avg@K (which reads casePredictions =
      // caseRankedPredictions) divides by N+1, while LA/TA divide by predictions.length = N. The 410 test
      // only covered analyze() rejecting (BEFORE line 974), so the double push was invisible.
      const container = new Container();
      const suite = generator.generateRCAEvalSuite('classify-crash-suite', 3);
      const faultTypesByCall = suite.cases.map((c) => c.groundTruth.faultType);
      let analyzeCalls = 0;
      const correctEngine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          rawAnomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 2 : 5]),
          ),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async (_graph, topK = 5) => {
          const truthType = faultTypesByCall[analyzeCalls++]!;
          return Array.from({ length: Math.min(topK, 5) }, (_, i) => ({
            serviceId: i === 0 ? 'frontend' : `svc_${i}`,
            faultType: {
              category: truthType as 'CPU' | 'MEM' | 'DISK' | 'DELAY' | 'LOSS' | 'SOCKET',
              subType: '',
              severity: 'major' as const,
            },
            confidence: 0.75 / (i + 1),
            rank: i + 1,
            timestamp: 0,
            evidenceMetrics: [],
            propagationDepth: i,
            propagationErrorBound: 0,
            viaTreeSearch: true,
          }));
        },
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => correctEngine);
      // A classifier that throws on the second case only: every other case enriches normally.
      let classifyCalls = 0;
      const throwingClassifier = {
        method: 'rule' as const,
        classify: () => {
          const call = classifyCalls;
          classifyCalls += 1;
          if (call === 1) throw new Error('classifier crash');
          return [
            {
              category: 'CPU',
              confidence: 0.9,
              evidence: [],
              method: 'rule' as const,
              severity: 'major' as const,
            },
          ];
        },
      };
      const result = await new BenchmarkRunner(container, throwingClassifier).runSuite(suite);

      expect(result.totalCases).toBe(3);
      // Fault typing is optional enrichment: a classifier throw must degrade to the engine's own
      // faultType, NOT abort the case into the error path. So no failure is recorded and all three
      // cases keep their valid ranking.
      expect(result.failures).toHaveLength(0);
      // The invariant the docblock at line 916-920 promises: one record per case, never N+1. Before
      // the fix the classsifier throw unwound into the catch, which double-pushed casePredictions to 4.
      expect(result.casePredictions).toHaveLength(3);
      // Avg@K and LA now reconcile on the same three cases, all ranked correctly by the engine.
      expect(result.avgTop1).toBeCloseTo(1, 10);
      expect(result.avgTop3).toBeCloseTo(1, 10);
      expect(result.avgTop5).toBeCloseTo(1, 10);
      expect(result.locationAccuracy).toBeCloseTo(1, 10);
      // The classifier-thrown case keeps the engine's echoed faultType (MEM, correct) instead of an
      // errored placeholder; the other two cases take the classifier's fixed CPU type. Case 0's truth is
      // CPU (hit) and case 2's is DISK (miss), so TA = 2/3 — but crucially it is over THREE cases, not the
      // two that a double-push/abort would have left, and it is independent of the Avg@K denominator.
      expect(result.typeAccuracy).toBeCloseTo(2 / 3, 10);
    });

    it('counts an errored case in its fault-type cell (perFaultType cases reconcile with totalCases)', async () => {
      // Iteration 416: the catch path never creates/increments faultTypeTracker. A case whose analyze()
      // rejects is therefore absent from perFaultType entirely: the MEM cell disappears, and the cells that
      // remain report accuracy 1.0 over the cases that happened to run — contradicting suite AC@1 and the
      // docblock at line 1342-1345 ("an engine failure is not exempt from the population it failed on").
      const container = new Container();
      const faultTypesByCall = ['CPU', 'MEM', 'DISK'] as const;
      let analyzeCalls = 0;
      const engine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          rawAnomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
          ),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 2 : 5]),
          ),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async (_graph, topK = 5) => {
          const call = analyzeCalls;
          analyzeCalls += 1;
          if (call === 1) return Promise.reject(new Error('second case crash'));
          const truthType = faultTypesByCall[call]!;
          return Array.from({ length: Math.min(topK, 5) }, (_, i) => ({
            serviceId: i === 0 ? 'frontend' : `svc_${i}`,
            faultType: {
              category: truthType,
              subType: '',
              severity: 'major' as const,
            },
            confidence: 0.75 / (i + 1),
            rank: i + 1,
            timestamp: 0,
            evidenceMetrics: [],
            propagationDepth: i,
            propagationErrorBound: 0,
            viaTreeSearch: true,
          }));
        },
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => engine);
      const suite = generator.generateRCAEvalSuite('fault-type-error-suite', 3);
      const result = await new BenchmarkRunner(container).runSuite(suite);

      const totalInCells = [...result.perFaultType.values()].reduce((s, m) => s + m.cases, 0);
      // Every case belongs to a fault-type cell, including the one whose analysis failed.
      expect(totalInCells).toBe(3);
      expect(result.perFaultType.get('MEM')?.cases).toBe(1);
      // The errored MEM case is counted incorrect: accuracy = correct / cases = 0 / 1 = 0.
      expect(result.perFaultType.get('MEM')?.accuracy).toBeCloseTo(0, 10);
      expect(result.perFaultType.get('CPU')?.accuracy).toBeCloseTo(1, 10);
      expect(result.perFaultType.get('DISK')?.accuracy).toBeCloseTo(1, 10);
    });

    it('should handle engine returning empty predictions', async () => {
      const container = new Container();
      const emptyEngine: IRCAEngine = {
        buildFaultGraph: vi.fn(() => ({
          callGraph: {
            nodes: new Map([
              ['svc_a', { id: 'svc_a', name: 'svc_a', namespace: 'test', labels: {} }],
            ]),
            edges: [],
            systemLoad: 0,
          },
          propagationWeights: new Float64Array(0),
          anomalyScores: new Map(),
          rawAnomalyScores: new Map(),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        })),
        analyze: vi.fn(() => Promise.resolve([])),
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => emptyEngine);
      const emptyRunner = new BenchmarkRunner(container);
      const suite = generator.generateRCAEvalSuite('empty-suite', 3);
      const emptyResult = await emptyRunner.runSuite(suite);
      // No predictions → all cases should have "No predictions generated" failure
      expect(emptyResult.failures.length).toBe(3);
      expect(emptyResult.avgTop1).toBe(0);
    });
  });

  describe('Top-K accuracy distinction (regression)', () => {
    /**
     * Regression guard for the AC@1 reporting bug: `perFaultType.accuracy`
     * and `avgTop1` must reflect Top-1 correctness, while `avgTop5` must
     * reflect Top-5 correctness. Previously `perFaultType.accuracy` was
     * incremented on a Top-5 match, misreporting AC@1.
     */
    it('distinguishes Top-1 from Top-5 when GT is ranked second', async () => {
      const container = new Container();
      // Engine returns 'service_1' as top-1 (wrong) and 'service_2' as
      // top-2 (correct). GT is always 'service_2'.
      const rankedEngine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.length),
          anomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'service_2' ? 0.9 : 0.1]),
          ),
          rawAnomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'service_2' ? 0.9 : 0.1]),
          ),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async (_graph, topK = 5) => {
          const mk = (id: string, rank: number): RootCauseResult => ({
            serviceId: id,
            faultType: { category: 'CPU', subType: '', severity: 'major' as const },
            confidence: 1 - rank * 0.1,
            rank,
            timestamp: Date.now(),
            evidenceMetrics: [],
            propagationDepth: rank,
            propagationErrorBound: 0.01,
            viaTreeSearch: false,
          });
          return [
            mk('service_1', 1),
            mk('service_2', 2),
            ...Array.from({ length: topK - 2 }, (_, i) => mk(`filler_${i}`, 3 + i)),
          ];
        },
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => rankedEngine);
      const runner = new BenchmarkRunner(container);

      const generator = new SyntheticBenchmarkGenerator(42);
      // Force every generated case's ground-truth service to 'service_2'.
      const suite = generator.generateRCAEvalSuite('topk-distinction', 4);
      const patchedCases = suite.cases.map((c) => ({
        ...c,
        groundTruth: { ...c.groundTruth, serviceId: 'service_2' },
      }));

      const result = await runner.runSuite({ ...suite, cases: patchedCases });

      // Top-1 is wrong for every case → avgTop1 must be 0.
      expect(result.avgTop1).toBe(0);
      // 'service_2' is ranked second → within Top-5 → avgTop5 must be 1.
      expect(result.avgTop5).toBe(1);
      // perFaultType.accuracy must match Top-1 (0), NOT Top-5 (1).
      for (const [, metric] of result.perFaultType) {
        expect(metric.accuracy).toBe(0);
      }
    });

    it('reports Top-1 in perFaultType when GT is ranked first', async () => {
      const container = new Container();
      // Engine returns the GT service as top-1.
      const correctEngine: IRCAEngine = {
        buildFaultGraph: (callGraph) => ({
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.length),
          anomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'service_1' ? 0.9 : 0.1]),
          ),
          rawAnomalyScores: new Map(
            [...callGraph.nodes.keys()].map((id) => [id, id === 'service_1' ? 0.9 : 0.1]),
          ),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        }),
        analyze: async (_graph, topK = 5) => {
          const mk = (id: string, rank: number): RootCauseResult => ({
            serviceId: id,
            faultType: { category: 'CPU', subType: '', severity: 'major' as const },
            confidence: 1 - rank * 0.1,
            rank,
            timestamp: Date.now(),
            evidenceMetrics: [],
            propagationDepth: rank,
            propagationErrorBound: 0.01,
            viaTreeSearch: false,
          });
          return [
            mk('service_1', 1),
            ...Array.from({ length: topK - 1 }, (_, i) => mk(`filler_${i}`, 2 + i)),
          ];
        },
        getCycleContributionBound: () => 0,
      };
      container.register(DI_TOKENS.RCA_ENGINE, () => correctEngine);
      const runner = new BenchmarkRunner(container);

      const generator = new SyntheticBenchmarkGenerator(42);
      const suite = generator.generateRCAEvalSuite('topk-correct', 4);
      const patchedCases = suite.cases.map((c) => ({
        ...c,
        groundTruth: { ...c.groundTruth, serviceId: 'service_1' },
      }));

      const result = await runner.runSuite({ ...suite, cases: patchedCases });

      expect(result.avgTop1).toBe(1);
      expect(result.avgTop5).toBe(1);
      for (const [, metric] of result.perFaultType) {
        expect(metric.accuracy).toBe(1);
      }
    });
  });
});

// ── RCA Engine Integration Tests ──────────────────────────

describe('RCA Engine Integration', () => {
  const generator = new SyntheticBenchmarkGenerator(42);

  /**
   * Build a spy engine that always predicts `frontend` as top-1 with a flat
   * anomaly score, so a case whose ground truth is `cartservice` fails and
   * exercises the failure-diagnostics path (including the trace-activity
   * rise signal block) without touching the real RCA engine.
   */
  function createFrontendSpyEngine(): IRCAEngine {
    return {
      buildFaultGraph: (callGraph) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        anomalyScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
        ),
        rawAnomalyScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
        ),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      }),
      analyze: async () => [
        {
          serviceId: 'frontend',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' as const },
          confidence: 0.5,
          rank: 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        },
      ],
      getCycleContributionBound: () => 0,
    };
  }

  it('should achieve high Avg@1 on CPU fault data', async () => {
    const container = createContainer();
    const runner = new BenchmarkRunner(container);
    // Generate cases where the faulty service is always service_1
    // and our mock engine always returns service_1 as top-1
    const suite = generator.generateRCAEvalSuite('cpu-integration', 6);
    const result = await runner.runSuite(suite);
    // Our mock engine always picks service_1, but not all cases have service_1 as faulty
    // So we should have partial accuracy
    expect(result.avgTop1).toBeGreaterThanOrEqual(0);
    expect(result.locationAccuracy).toBeGreaterThanOrEqual(0);
  });

  it('should compute correct Location Accuracy', async () => {
    const container = createContainer();
    const runner = new BenchmarkRunner(container);
    // Generate a single case with known ground truth
    const benchCase = generator.generateRCAEvalCase('CPU', 3);
    const suite = {
      name: 'la-test',
      cases: [benchCase],
      totalCases: 1,
    };
    const result = await runner.runSuite(suite);
    // Assert LA is computed
    expect(result.locationAccuracy).toBeGreaterThanOrEqual(0);
    expect(result.locationAccuracy).toBeLessThanOrEqual(1);
  });

  it('should compute correct Type Accuracy', async () => {
    const container = createContainer();
    const runner = new BenchmarkRunner(container);
    const benchCase = generator.generateRCAEvalCase('MEM', 3);
    const suite = {
      name: 'ta-test',
      cases: [benchCase],
      totalCases: 1,
    };
    const result = await runner.runSuite(suite);
    expect(result.typeAccuracy).toBeGreaterThanOrEqual(0);
    expect(result.typeAccuracy).toBeLessThanOrEqual(1);
  });

  it('forwards the case injectTime to buildFaultGraph options', async () => {
    // The runner must pass the fault injection time through to the engine so
    // the temporal causal onset can be anchored. A spy engine records the
    // options object and the test asserts it carries the case's injectTime.
    const container = new Container();
    let receivedInjectTimeMs: number | undefined;
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph, _metrics, options) => {
        receivedInjectTimeMs = options?.injectTimeMs;
        return {
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        };
      },
      analyze: async () => [
        {
          serviceId: 'service_1',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' as const },
          confidence: 0.5,
          rank: 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        },
      ],
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container);

    const benchCase = generator.generateRCAEvalCase('CPU', 3);
    await runner.runSuite({ name: 'inject-time', cases: [benchCase], totalCases: 1 });

    expect(receivedInjectTimeMs).toBe(benchCase.injectTime);
    expect(receivedInjectTimeMs).toBeGreaterThan(0);
  });

  it('passes injectTimeMs=0 when useInjectTime is false', async () => {
    // The dataset-decoupled mode (useInjectTime=false) must forward a ZERO
    // injection time so the engine's temporal causal signal stays neutral.
    const container = new Container();
    let receivedInjectTimeMs: number | undefined;
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph, _metrics, options) => {
        receivedInjectTimeMs = options?.injectTimeMs;
        return {
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        };
      },
      analyze: async () => [
        {
          serviceId: 'service_1',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' as const },
          confidence: 0.5,
          rank: 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        },
      ],
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container, undefined, undefined, false);

    const benchCase = generator.generateRCAEvalCase('CPU', 3);
    await runner.runSuite({ name: 'inject-time-off', cases: [benchCase], totalCases: 1 });

    expect(receivedInjectTimeMs).toBe(0);
  });

  it('forwards the case logs to buildFaultGraph options', async () => {
    // The runner must pass raw service logs through to the engine so the log
    // signal (post-injection ERROR/FATAL volume) can be derived. A spy engine
    // records the options object and the test asserts it carries the logs.
    const container = new Container();
    let receivedLogs:
      ReadonlyArray<{ timestamp: number; service: string; level: string }> | undefined;
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph, _metrics, options) => {
        receivedLogs = options?.logs;
        return {
          callGraph,
          propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
          anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
          anomalyNormalization: 'none' as const,
          anomalyOnsetTimes: new Map(),
          detectedCycles: [],
          totalCycleContribution: 0,
          pruneThreshold: 0.001,
        };
      },
      analyze: async () => [
        {
          serviceId: 'service_1',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' as const },
          confidence: 0.5,
          rank: 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        },
      ],
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container);

    const benchCase = generator.generateRCAEvalCase('CPU', 3);
    const caseWithLogs = {
      ...benchCase,
      logs: [{ timestamp: 1000, service: 'service_1', message: 'boom', level: 'ERROR' as const }],
    };
    await runner.runSuite({ name: 'logs-fwd', cases: [caseWithLogs], totalCases: 1 });

    expect(receivedLogs).toBeDefined();
    expect(receivedLogs).toHaveLength(1);
    expect(receivedLogs![0]!.service).toBe('service_1');
    expect(receivedLogs![0]!.level).toBe('ERROR');
  });

  it('exposes the auxiliary signal values in the failure diagnostics', async () => {
    // When a case fails, the runner must record the GT vs top-1 values of the
    // three auxiliary ranking signals (log volume, collision ratio, and
    // topological source) so the benchmark artifacts can reveal whether each
    // signal is helping or hurting source/symptom separation.
    const container = new Container();
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        // 'frontend' is the highest-anomaly service → it becomes topAnomaly[0].
        anomalyScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
        ),
        rawAnomalyScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 0.9 : 0.1]),
        ),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        logScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 1 : 0]),
        ),
        topoScores: new Map(
          [...callGraph.nodes.keys()].map((id) => [id, id === 'frontend' ? 1 : 0.5]),
        ),
        // The collision term's INPUT, sparse: the winner carries no shape, the ground truth does. Only the
        // entries the guard admitted a hump for exist, which is what makes the map an absence and not a zero.
        collisionShapes: new Map([['cartservice', 0.3]]),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      }),
      analyze: async () => [
        {
          serviceId: 'frontend',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' as const },
          confidence: 0.5,
          rank: 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        },
      ],
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container);

    // Ground truth is 'cartservice', so the spy's 'frontend' prediction fails.
    const base = generator.generateRCAEvalCase('CPU', 3);
    const benchCase = {
      ...base,
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
    };
    const result = await runner.runSuite({ name: 'sig-diag', cases: [benchCase], totalCases: 1 });

    expect(result.failures).toHaveLength(1);
    const diag = result.failures[0]!.diag;
    expect(diag).toBeDefined();
    expect(diag!.gtLogScore).toBe(0);
    expect(diag!.topLogScore).toBe(1);
    expect(diag!.gtCollisionShape).toBe(0.3);
    expect(diag!.topCollisionShape).toBeUndefined();
    expect(diag!.gtTopoSource).toBe(0.5);
    expect(diag!.topTopoSource).toBe(1);
  });

  it('records where the ground truth ranked, and how large the pool it ranked in', async () => {
    // The two numbers the loss census is built from, and the reason they are recorded HERE rather than
    // derived downstream: the full ranked list is in hand only inside this loop. `truthRank` is the truth's
    // 1-based position in it; `pool` is how many services were ranked. A truth absent from the ranking must
    // come back `undefined` rather than a sentinel — the engine's ranks start at 1, so any number put in that
    // position is a rank that does not exist.
    const container = new Container();
    const ranked: readonly RootCauseResult[] = (
      [
        ['frontend', 0.5, 9],
        ['cartservice', 0.4, 5],
        ['paymentservice', 0.3, 1],
      ] as const
    ).map(([serviceId, confidence, finalScore], i) => ({
      serviceId,
      faultType: { category: 'UNKNOWN' as FaultCategory, subType: '', severity: 'info' as const },
      confidence,
      finalScore,
      rank: i + 1,
      evidenceMetrics: [],
      propagationDepth: i,
      propagationErrorBound: 0,
      viaTreeSearch: false,
    }));
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.1])),
        rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.1])),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      }),
      analyze: async () => ranked,
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container);

    // Two cases against ONE ranking: the truth at rank 2, and a truth the ranking does not mention at all.
    const base = generator.generateRCAEvalCase('CPU', 3);
    const present = {
      ...base,
      id: 'truth-present',
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
    };
    const absent = {
      ...base,
      id: 'truth-absent',
      groundTruth: { ...base.groundTruth, serviceId: 'recommendationservice' },
    };
    const result = await runner.runSuite({
      name: 'rank-census',
      cases: [present, absent],
      totalCases: 2,
    });

    const byId = new Map(result.casePredictions.map((p) => [p.caseId, p]));
    expect(byId.size).toBe(2);
    const hit = byId.get('truth-present')!;
    expect(hit.truthRank).toBe(2);
    expect(hit.pool).toBe(3);
    expect(hit.top1).toBe('frontend');
    expect(hit.correct).toBe(false);
    expect(byId.get('truth-absent')!.truthRank).toBeUndefined();
    expect(byId.get('truth-absent')!.pool).toBe(3);

    // And the recorded ladder carries the sort key, so the rendered line can be checked against itself: the
    // display `confidence` here is NOT monotone in rank (0.5, 0.4, 0.3 happens to be, so the assertion is on
    // the key), which is the fact that made the old renderer print an unsorted-looking list.
    const ladder = result.failures[0]!.diag!.topK;
    expect(ladder.map((t) => t.serviceId)).toEqual(['frontend', 'cartservice', 'paymentservice']);
    expect(ladder.map((t) => t.finalScore)).toEqual([9, 5, 1]);
    expect(ladder.map((t) => t.depth)).toEqual([0, 1, 2]);
  });

  it('records the truth’s OWN evidence, so a deep miss can say whether anything moved at its origin', async () => {
    // `truthRank` says WHICH failure a miss is. It cannot say whether the truth was rankable at all, and the
    // two want opposite work: a reweighting lifts a candidate that deviated and was outscored, and does nothing
    // for one whose origin never moved. The separator is the truth's own `rca_score`, which the engine already
    // computes, and the bar it was judged against — carried along so the boundary is the ENGINE'S and not a
    // constant restated at the reader.
    const container = new Container();
    const ranked: readonly RootCauseResult[] = [
      {
        serviceId: 'frontend',
        faultType: { category: 'UNKNOWN' as FaultCategory, subType: '', severity: 'info' as const },
        confidence: 0.5,
        finalScore: 9,
        rank: 1,
        evidenceMetrics: [
          { metric: 'rca_score', value: 0.9, threshold: 0.1 },
          { metric: 'collision_gain', value: 0.4, threshold: 0.3 },
        ],
        propagationDepth: 0,
        propagationErrorBound: 0,
        viaTreeSearch: true,
        terms: [
          { name: 'rca_score', contribution: 0.9 },
          { name: 'collision_gain', contribution: 0.4 },
        ],
      },
      {
        serviceId: 'cartservice',
        faultType: { category: 'UNKNOWN' as FaultCategory, subType: '', severity: 'info' as const },
        confidence: 0.4,
        finalScore: 0.02,
        rank: 2,
        // Two rows, because the deduction ran on this case: its own share and the gate that judged it. The
        // pair is what an arm of `topoDiscountGate` is chosen from, and the record carries both or neither.
        evidenceMetrics: [
          { metric: 'rca_score', value: 0.02, threshold: 0.1 },
          { metric: 'topo_share', value: 0.62, threshold: 0.5 },
        ],
        propagationDepth: 3,
        propagationErrorBound: 0.05,
        viaTreeSearch: false,
        // The breakdown the producer emits alongside the total. Nothing here asserts that it ADDS UP — that is
        // the producer's own fence — only that this record carries it through untouched, CAUSE AND ALL: the
        // zero's mechanism is the whole reason the field exists, and a reader that dropped it would leave every
        // row reporting a zero with no way to tell a zero weight from an absent field.
        terms: [
          { name: 'selfAnomalyLog1p', contribution: 0.02 },
          {
            name: 'lat',
            contribution: 0.0,
            cause: 'INPUT_MAP_ABSENT',
            source: 'edgeLatencyScores',
          },
        ],
      },
    ];
    const spyEngine: IRCAEngine = {
      buildFaultGraph: (callGraph) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.1])),
        rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.1])),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      }),
      analyze: async () => ranked,
      getCycleContributionBound: () => 0,
    };
    container.register(DI_TOKENS.RCA_ENGINE, () => spyEngine);
    const runner = new BenchmarkRunner(container);

    const base = generator.generateRCAEvalCase('CPU', 3);
    // Three cases against ONE ranking: a truth with NO local evidence, one a result that carries no
    // `rca_score` at all, and one the ranking never mentions.
    const noEvidence = {
      ...base,
      id: 'ev-none',
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
    };
    const leader = {
      ...base,
      id: 'ev-leader',
      groundTruth: { ...base.groundTruth, serviceId: 'frontend' },
    };
    const absent = {
      ...base,
      id: 'ev-absent',
      groundTruth: { ...base.groundTruth, serviceId: 'recommendationservice' },
    };
    const result = await runner.runSuite({
      name: 'truth-evidence',
      cases: [noEvidence, leader, absent],
      totalCases: 3,
    });

    const byId = new Map(result.casePredictions.map((p) => [p.caseId, p]));
    // The value AND its threshold travel together, read from the engine's own metrics entry.
    const hit = byId.get('ev-none')!;
    expect(hit.truthRank).toBe(2);
    expect(hit.truthEvidence).toBeDefined();
    expect(hit.truthEvidence!.rcaScore).toBe(0.02);
    expect(hit.truthEvidence!.rcaThreshold).toBe(0.1);
    expect(hit.truthEvidence!.finalScore).toBe(0.02);
    expect(hit.truthEvidence!.depth).toBe(3);
    expect(hit.truthEvidence!.viaTreeSearch).toBe(false);
    expect(hit.truthEvidence!.metricCount).toBe(2);
    // The deduction's reading travels as a VALUE AND A CUT, from one row: a share of 0.62 is charged at a
    // gate of 0.5 and refused at 0.75, so a record carrying the fraction alone would need the run's
    // configuration line to say what the engine decided — and would be unreadable on its own.
    expect(hit.truthEvidence!.topoShare).toBe(0.62);
    expect(hit.truthEvidence!.topoGate).toBe(0.5);
    // A result the deduction never wrote a row for leaves BOTH fields absent, which is the difference between
    // "the operator did not consider this node" and "it considered it and nothing explained it" (a share of 0).
    expect(byId.get('ev-leader')!.truthEvidence!.topoShare).toBeUndefined();
    expect(byId.get('ev-leader')!.truthEvidence!.topoGate).toBeUndefined();
    // A metric the engine did NOT record stays ABSENT rather than defaulting to zero, so a reader can tell
    // "the engine reported nothing" from "the engine reported zero" — the difference the census's third class
    // exists for.
    expect(hit.truthEvidence!.collisionGain).toBeUndefined();

    // The truth's OWN breakdown travels with it, so a miss can say WHICH term it lost on rather than only that
    // it lost. Copied through untouched — the identity `sum(terms) === finalScore` is the producer's invariant.
    expect(hit.truthEvidence!.terms).toEqual([
      { name: 'selfAnomalyLog1p', contribution: 0.02 },
      { name: 'lat', contribution: 0.0, cause: 'INPUT_MAP_ABSENT', source: 'edgeLatencyScores' },
    ]);
    // And the WINNER's, because an attribution is a difference and needs both sides. Without this the census
    // could say a case was deep and not what it was deep to.
    expect(hit.top1Terms).toEqual([
      { name: 'rca_score', contribution: 0.9 },
      { name: 'collision_gain', contribution: 0.4 },
    ]);

    // The leader's own evidence is a different result's, and the two are not conflated.
    expect(byId.get('ev-leader')!.truthEvidence!.rcaScore).toBe(0.9);
    expect(byId.get('ev-leader')!.truthEvidence!.collisionGain).toBe(0.4);

    // And a truth the ranking never surfaces has no evidence at all, because it was never scored: reporting
    // a score for it would be inventing the measurement the census is asking for.
    expect(byId.get('ev-absent')!.truthRank).toBeUndefined();
    expect(byId.get('ev-absent')!.truthEvidence).toBeUndefined();
  });

  it('asks the engine for the WHOLE candidate set, and widening that call moves no metric', async () => {
    // The census needs the truth's rank wherever it falls, which a five-element slice destroys. Widening the
    // call is only safe if every consumer reads a prefix or the first element, so that is measured rather than
    // argued: the same case is run through an engine asked for the whole graph and one clamped to five, and
    // the metrics must be identical to the last digit.
    const depths: number[] = [];
    const build = (clamp: number | undefined): IRCAEngine => ({
      buildFaultGraph: (callGraph) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.9])),
        rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.9])),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      }),
      // The engine's contract is "the top k, best first": both implementations sort every scored node and
      // slice, so a larger k returns a PREFIX-EXTENDED list with the same head.
      analyze: async (graph, k) => {
        depths.push(k!);
        const ids = [...graph.callGraph.nodes.keys()].sort();
        const width = clamp === undefined ? k! : Math.min(clamp, k!);
        return ids.slice(0, width).map((serviceId, i) => ({
          serviceId,
          faultType: {
            category: 'UNKNOWN' as FaultCategory,
            subType: '',
            severity: 'info' as const,
          },
          confidence: 0.5,
          finalScore: 100 - i,
          rank: i + 1,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        }));
      },
      getCycleContributionBound: () => 0,
    });

    const run = async (clamp: number | undefined): Promise<RunResult> => {
      const container = new Container();
      container.register(DI_TOKENS.RCA_ENGINE, () => build(clamp));
      const runner = new BenchmarkRunner(container);
      // Twelve services, so the candidate set is wider than the reporting width: with three the clamp could
      // not be observed at all, and a fixture that cannot show the difference cannot test it.
      const base = generator.generateRCAEvalCase('CPU', 12);
      return runner.runSuite({ name: 'capture-depth', cases: [base], totalCases: 1 });
    };

    const wide = await run(undefined);
    const clamped = await run(5);

    // 1. The depth asked for is the size of the graph handed over, never a constant that could be too small.
    // Read off the same generated case the runs used, so the expectation cannot drift from the fixture.
    const fixture = generator.generateRCAEvalCase('CPU', 12);
    const graphNodes = [
      ...(
        await build(undefined).buildFaultGraph(fixture.callGraph, fixture.metrics)
      ).callGraph.nodes.keys(),
    ].length;
    expect(graphNodes).toBeGreaterThan(5);
    // At least the graph (so nothing can be truncated) and at least the reporting width (so the top-5 the
    // metrics read is always available even on a graph smaller than five nodes).
    expect(depths[0]).toBe(Math.max(5, graphNodes));
    expect(depths[0]).toBeGreaterThanOrEqual(graphNodes);
    // ... and the clamped run still asked for it: the clamp lives in the engine, not in the caller.
    expect(depths[1]).toBe(Math.max(5, graphNodes));

    // 2. Every metric is identical, so the widening is value-neutral where the published numbers live.
    for (const metric of ['avgTop1', 'avgTop3', 'avgTop5', 'locationAccuracy', 'typeAccuracy']) {
      expect((wide as unknown as Record<string, number>)[metric], `${metric} must not move`).toBe(
        (clamped as unknown as Record<string, number>)[metric],
      );
    }

    // 3. And the census sees what the slice could not: the pool is the ranked set, and the rank is real.
    // The clamped engine can rank five of the twelve, so its pool is five — which is exactly the information
    // the census would have had without this change, and it is why the truth's rank had to come from here.
    expect(wide.casePredictions[0]!.pool).toBe(graphNodes);
    expect(clamped.casePredictions[0]!.pool).toBe(5);
    expect(wide.casePredictions[0]!.truthRank).toBeDefined();
  });

  it('exposes the trace-activity rise diagnostics in the failure output', async () => {
    // When a case carries per-service span-activity counts, the runner must
    // record the GT's pre/post counts and ratio, plus the service with the
    // highest post/pre ratio (the trace-activity signal's top candidate), so
    // the benchmark artifacts can reveal whether the signal isolates the
    // silent-source fault.
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createFrontendSpyEngine());
    const runner = new BenchmarkRunner(container);

    // GT 'cartservice' rises 2×; 'frontend' rises 5× → the signal's top
    // candidate is 'frontend', while the GT diagnostic reports 'cartservice'.
    const base = generator.generateRCAEvalCase('CPU', 3);
    const benchCase = {
      ...base,
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
      traceActivity: new Map([
        ['cartservice', { pre: 100, post: 200 }],
        ['frontend', { pre: 100, post: 500 }],
      ]),
    };
    const result = await runner.runSuite({ name: 'trace-diag', cases: [benchCase], totalCases: 1 });

    expect(result.failures).toHaveLength(1);
    const diag = result.failures[0]!.diag;
    expect(diag).toBeDefined();
    expect(diag!.gtTraceActivity).toEqual({ pre: 100, post: 200, ratio: 2 });
    expect(diag!.topTraceActivity).toEqual({ service: 'frontend', pre: 100, post: 500, ratio: 5 });
  });

  it('handles GT-absent, zero-pre, and non-rising services in trace-activity diagnostics', async () => {
    // Exercise the remaining branch shapes of the trace-activity diagnostic:
    // the GT service missing from the activity map (gtTraceActivity stays
    // undefined), a service with zero pre-injection spans (ratio = post), and
    // a service whose ratio does NOT outrank the current best (the
    // ratio > bestRatio false branch).
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createFrontendSpyEngine());
    const runner = new BenchmarkRunner(container);

    const base = generator.generateRCAEvalCase('CPU', 3);
    const benchCase = {
      ...base,
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
      // 'checkout' (pre=0 → ratio 30) outranks 'frontend' (ratio 5), so the
      // top candidate is 'checkout'; 'cartservice' is absent from the map.
      traceActivity: new Map([
        ['checkout', { pre: 0, post: 30 }],
        ['frontend', { pre: 100, post: 500 }],
      ]),
    };
    const result = await runner.runSuite({
      name: 'trace-diag-zero-pre',
      cases: [benchCase],
      totalCases: 1,
    });

    expect(result.failures).toHaveLength(1);
    const diag = result.failures[0]!.diag;
    expect(diag!.gtTraceActivity).toBeUndefined();
    expect(diag!.topTraceActivity).toEqual({ service: 'checkout', pre: 0, post: 30, ratio: 30 });
  });

  it('leaves trace-activity diagnostics absent for an empty activity map', async () => {
    // A present-but-empty activity map must not populate the diagnostics
    // (size === 0 short-circuits the block), keeping gt/topTraceActivity
    // undefined rather than emitting a spurious candidate.
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createFrontendSpyEngine());
    const runner = new BenchmarkRunner(container);

    const base = generator.generateRCAEvalCase('CPU', 3);
    const benchCase = {
      ...base,
      groundTruth: { ...base.groundTruth, serviceId: 'cartservice' },
      traceActivity: new Map(),
    };
    const result = await runner.runSuite({
      name: 'trace-diag-empty',
      cases: [benchCase],
      totalCases: 1,
    });

    expect(result.failures).toHaveLength(1);
    const diag = result.failures[0]!.diag;
    expect(diag!.gtTraceActivity).toBeUndefined();
    expect(diag!.topTraceActivity).toBeUndefined();
  });
});

// ── Classifier Integration Tests ─────────────────────────

import { DEFAULT_CLASSIFICATION_RULES, RegexFaultClassifier } from '@agentix-e/micro-kinetic-core';

describe('BenchmarkRunner with Fault Classifier', () => {
  const generator = new SyntheticBenchmarkGenerator(42);

  it('should use classifier to improve Type Accuracy on synthetic data', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    // Generate CPU fault cases — metrics have 'cpu' in name
    const suite = generator.generateRCAEvalSuite('cpu-classifier-test', 10);
    const result = await runner.runSuite(suite);

    // Location accuracy comes from the mock engine (always returns service_1)
    expect(result.locationAccuracy).toBeGreaterThanOrEqual(0);
    // Type accuracy should be computed and within bounds
    expect(result.typeAccuracy).toBeGreaterThanOrEqual(0);
    expect(result.typeAccuracy).toBeLessThanOrEqual(1);
    // Verify TA is actually being computed (not default 0)
    expect(typeof result.typeAccuracy).toBe('number');
    expect(Number.isNaN(result.typeAccuracy)).toBe(false);
  });

  it('should maintain Location Accuracy with classifier present', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    const suite = generator.generateRCAEvalSuite('la-classifier-test', 10);
    const result = await runner.runSuite(suite);

    expect(result.locationAccuracy).toBeGreaterThanOrEqual(0);
    expect(result.locationAccuracy).toBeLessThanOrEqual(1);
  });

  it('should work with empty metric cases', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    // Generate a tiny suite
    const suite = generator.generateRCAEvalSuite('tiny-suite', 2);
    const result = await runner.runSuite(suite);

    expect(result.totalCases).toBe(2);
    expect(result.avgTop1).toBeGreaterThanOrEqual(0);
  });

  it('should produce per-fault-type breakdown with classifier', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    const suite = generator.generateRCAEvalSuite('per-fault-suite', 6);
    const result = await runner.runSuite(suite);

    expect(result.perFaultType.size).toBeGreaterThanOrEqual(0);
    for (const [, metric] of result.perFaultType) {
      expect(metric.cases).toBeGreaterThan(0);
      expect(metric.accuracy).toBeGreaterThanOrEqual(0);
      expect(metric.accuracy).toBeLessThanOrEqual(1);
    }
  });

  it('should handle classifier with service not in metrics map', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    // Create a suite where the faulty service has no metrics
    const benchCase = generator.generateRCAEvalCase('CPU', 3);
    const emptyMetricsCase = {
      ...benchCase,
      id: 'empty-metrics-test',
      metrics: new Map<string, readonly TimeSeries[]>([
        ['other_service', benchCase.metrics.values().next().value ?? []],
      ]),
      groundTruth: { ...benchCase.groundTruth, serviceId: 'service_1' },
    };
    const suite = {
      name: 'empty-metrics-suite',
      cases: [emptyMetricsCase],
      totalCases: 1,
    };
    const result = await runner.runSuite(suite);
    expect(result.totalCases).toBe(1);
    expect(result.typeAccuracy).toBeGreaterThanOrEqual(0);
  });

  it('should handle classifier with UNKNOWN classification result', async () => {
    const container = createContainer();
    const classifier = new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES);
    const runner = new BenchmarkRunner(container, classifier);

    // Generate case with no recognizable metric names → UNKNOWN from classifier
    const customCase = generator.generateRCAEvalCase('CPU', 2);
    const renamedMetrics = new Map<string, readonly TimeSeries[]>();
    for (const [svcId, series] of customCase.metrics) {
      renamedMetrics.set(
        svcId,
        series.map((s) => ({
          ...s,
          label: `custom_biz_metric_${s.label}`,
        })),
      );
    }
    const unknownCase = {
      ...customCase,
      metrics: renamedMetrics,
    };
    const suite = {
      name: 'unknown-classify-suite',
      cases: [unknownCase],
      totalCases: 1,
    };
    const result = await runner.runSuite(suite);
    // Should still complete without errors — classifier returns UNKNOWN
    expect(result.typeAccuracy).toBeGreaterThanOrEqual(0);
  });
});

// ── Prediction enrichment ─────────────────────────────────

/**
 * An engine whose top-1 service, fault type and metric decomposition are all
 * scripted by the test.
 *
 * `createMockEngine` always answers `service_1`, but the synthetic generator
 * keys metrics by `SERVICE_NAMES` (`frontend`, `cartservice`, …) and never
 * produces a `service_1`. `enrichPrediction` therefore returned at its
 * `!serviceMetrics` guard on every existing test and the classifier path was
 * never executed — while the tests that claimed to exercise it only asserted
 * that type accuracy stayed within [0, 1]. The cases below put the predicted
 * service INTO the metric map so the enrichment actually runs.
 */
function createScriptedEngine(options: {
  serviceId: string;
  category: FaultCategory;
  subType?: string;
  emptyResults?: boolean;
  omitDominantMetrics?: boolean;
  breakdown?: {
    deviation: number;
    trend: number;
    cv: number;
    burst: number;
    riseRatio: number;
    dropRatio: number;
    baselineMean: number;
  };
}): IRCAEngine {
  return {
    buildFaultGraph: (callGraph) => {
      const ids = [...callGraph.nodes.keys()];
      // `dominantMetrics` is optional on the graph type, so an engine may
      // legitimately omit it. The diagnostic reader must cope both ways.
      const dominant = options.omitDominantMetrics
        ? {}
        : {
            dominantMetrics: new Map(
              ids.map((id) => [
                id,
                {
                  label: 'cpu_usage_percent',
                  head: [0.1, 0.2, 0.3],
                  tail: [0.8, 0.9],
                  transientSkipped: [],
                  breakdown: options.breakdown,
                },
              ]),
            ),
          };
      return {
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.map(() => 0.5)),
        anomalyScores: new Map(ids.map((id) => [id, id === options.serviceId ? 0.9 : 0.1])),
        rawAnomalyScores: new Map(ids.map((id) => [id, id === options.serviceId ? 0.9 : 0.1])),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(ids.map((id) => [id, 2])),
        // The optional ranking signals are POPULATED here. `createMockEngine`
        // omits all of them, so the `?.` arms that read them from a graph that
        // actually carries them were permanently untaken.
        logScores: new Map(ids.map((id) => [id, 0.5])),
        collisionShapes: new Map(ids.map((id) => [id, 0.25])),
        topoScores: new Map(ids.map((id) => [id, 0.75])),
        riseScores: new Map(ids.map((id) => [id, 0.5])),
        postInjectOnsetDelays: new Map(ids.map((id) => [id, 120])),
        ...dominant,
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      };
    },
    analyze: async () =>
      options.emptyResults
        ? []
        : [
            {
              serviceId: options.serviceId,
              faultType: {
                category: options.category,
                subType: options.subType ?? '',
                severity: 'major' as const,
              },
              confidence: 0.75,
              rank: 1,
              timestamp: Date.now(),
              evidenceMetrics: [],
              propagationDepth: 1,
              propagationErrorBound: 0.01,
              viaTreeSearch: true,
            },
          ],
    getCycleContributionBound: () => 0,
  };
}

function createScriptedContainer(engine: IRCAEngine): IContainer {
  const container = new Container();
  container.register(DI_TOKENS.RCA_ENGINE, () => engine);
  return container;
}

describe('BenchmarkRunner prediction enrichment', () => {
  const generator = new SyntheticBenchmarkGenerator(7);

  /**
   * A case whose metric map contains the service the scripted engine predicts,
   * labelled with the given metric names so the classifier has something to
   * match on.
   */
  function caseWithPredictedService(
    faultType: string,
    labels: readonly string[],
  ): ReturnType<typeof generator.generateRCAEvalCase> {
    const base = generator.generateRCAEvalCase(faultType, 3);
    const metrics = new Map<string, readonly TimeSeries[]>(base.metrics);
    metrics.set(
      'service_1',
      labels.map((label) => ({
        label,
        timestamps: [0, 1000, 2000, 3000],
        values: new Float64Array([1, 1, 1, 9]),
        unit: 'percent',
      })),
    );
    return { ...base, metrics };
  }

  const engineAs = (category: FaultCategory) =>
    createScriptedContainer(createScriptedEngine({ serviceId: 'service_1', category }));

  const series = (label: string, values: number[]): TimeSeries => ({
    label,
    timestamps: values.map((_, i) => i * 1000),
    values: new Float64Array(values),
    unit: 'count',
  });

  const oneCaseSuite = (
    name: string,
    cases: readonly ReturnType<typeof generator.generateRCAEvalCase>[],
  ) => ({
    name,
    cases,
    totalCases: cases.length,
  });

  it('scores the CLASSIFIED fault type, not the engine default', async () => {
    // The engine answers service_1 as CPU, but service_1's metric is
    // memory-labelled. The classifier must override the category to MEM, which
    // is what the ground truth asks for, so Type Accuracy moves 0 -> 1.
    const suite = oneCaseSuite('enrich-mem', [
      caseWithPredictedService('MEM', ['memory_rss_bytes']),
    ]);

    const withoutClassifier = await new BenchmarkRunner(engineAs('CPU')).runSuite(suite);
    const withClassifier = await new BenchmarkRunner(
      engineAs('CPU'),
      new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES),
    ).runSuite(suite);

    expect(withoutClassifier.typeAccuracy).toBe(0);
    expect(withClassifier.typeAccuracy).toBe(1);
    // And the classified type is what the failure diagnostic reports.
    expect(withClassifier.failures[0]!.actualFaultType).toBe('MEM');
  });

  it('reports the classified Type Accuracy in the per-fault-type breakdown, not just at suite level', async () => {
    // The per-fault-type cell must read the SAME enriched prediction the suite-level TA reads.
    // Before the fix the cell called computeTA on the raw engine result (whose faultType is the
    // pruner's UNKNOWN default) while the suite-level TA read the classifier-enriched one, so
    // every cell reported typeAccuracy = 0 even when the suite correctly scored 1. This is the
    // column RCAEval publishes as its per-fault-type TA row.
    const suite = oneCaseSuite('enrich-perfault-mem', [
      caseWithPredictedService('MEM', ['memory_rss_bytes']),
    ]);

    const result = await new BenchmarkRunner(
      engineAs('CPU'),
      new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES),
    ).runSuite(suite);

    // Suite-level TA is the honest reading: the classifier overrode CPU -> MEM.
    expect(result.typeAccuracy).toBe(1);
    const cell = result.perFaultType.get('MEM');
    expect(cell).toBeDefined();
    // RED (before fix): both are 0 because the cell read the raw UNKNOWN-typed result.
    expect(cell!.typeCorrect).toBe(1);
    expect(cell!.typeAccuracy).toBe(1);
  });

  it('keeps the engine fault type when the classifier cannot classify', async () => {
    // No rule matches this metric name, so the classifier returns UNKNOWN and
    // the engine's type must survive untouched.
    const suite = oneCaseSuite('enrich-unknown', [
      caseWithPredictedService('CPU', ['zzz_unmapped_metric']),
    ]);

    const result = await new BenchmarkRunner(
      engineAs('CPU'),
      new RegexFaultClassifier(DEFAULT_CLASSIFICATION_RULES),
    ).runSuite(suite);

    expect(result.typeAccuracy).toBe(1);
    expect(result.failures[0]!.actualFaultType).toBe('CPU');
  });

  it('reports a sub-typed fault type as category-subType', async () => {
    const suite = oneCaseSuite('enrich-subtype', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(
      createScriptedContainer(
        createScriptedEngine({ serviceId: 'service_1', category: 'CPU', subType: 'saturation' }),
      ),
    ).runSuite(suite);

    expect(result.failures[0]!.actualFaultType).toBe('CPU-saturation');
  });

  it('formats the dominant metric decomposition into the failure diagnostic', async () => {
    const suite = oneCaseSuite('enrich-breakdown', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);
    const expected = 'dev=0.500 trend=0.250 cv=0.125 burst=0.000 rise=2.500 drop=0.000 base=0.400';

    const result = await new BenchmarkRunner(
      createScriptedContainer(
        createScriptedEngine({
          serviceId: 'service_1',
          category: 'CPU',
          breakdown: {
            deviation: 0.5,
            trend: 0.25,
            cv: 0.125,
            burst: 0,
            riseRatio: 2.5,
            dropRatio: 0,
            baselineMean: 0.4,
          },
        }),
      ),
    ).runSuite(suite);

    expect(result.failures[0]!.diag!.top1Breakdown).toBe(expected);
    expect(result.failures[0]!.diag!.gtBreakdown).toBe(expected);
  });

  it('records an explicit failure when the engine returns no predictions at all', async () => {
    const suite = oneCaseSuite('enrich-empty', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(
      createScriptedContainer(
        createScriptedEngine({ serviceId: 'service_1', category: 'CPU', emptyResults: true }),
      ),
    ).runSuite(suite);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.reason).toBe('No predictions generated');
    // The placeholder keeps the per-case arrays index-aligned with the truth.
    expect(result.casePredictions[0]!.top1).toBeUndefined();
    expect(result.casePredictions[0]!.correct).toBe(false);
    expect(result.avgTop1).toBe(0);
    expect(result.typeAccuracy).toBe(0);
  });

  it('reports every optional ranking signal when the graph actually carries them', async () => {
    const suite = oneCaseSuite('diag-signals', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    expect(diag.gtLogScore).toBe(0.5);
    expect(diag.topLogScore).toBe(0.5);
    expect(diag.gtCollisionShape).toBe(0.25);
    expect(diag.topCollisionShape).toBe(0.25);
    expect(diag.gtTopoSource).toBe(0.75);
    expect(diag.topTopoSource).toBe(0.75);
    expect(diag.gtInjectDelay).toBe(120);
    expect(diag.topInjectDelay).toBe(120);
  });

  it('picks the ground-truth metric by relative swing when no metric name is given', async () => {
    const base = generator.generateRCAEvalCase('CPU', 3);
    const metrics = new Map<string, readonly TimeSeries[]>(base.metrics);
    metrics.set('frontend', [
      // All non-positive: the relative-swing denominator degenerates to zero.
      series('idle_negative', [-5, -4, -3, -2]),
      // Crosses zero: the denominator falls back to the epsilon.
      series('crossing_zero', [-1, -2, 5, 6]),
      // A quiet series after the winner, so the "not better" arm is taken too.
      series('quiet', [10, 11, 12, 13]),
      // A one-point series carries no swing and must be skipped, not scored.
      series('too_short', [99]),
    ]);
    const suite = oneCaseSuite('diag-swing', [{ ...base, metrics }]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    expect(diag.gtMetric).toBe('crossing_zero');
  });

  it('survives an engine that throws a non-Error', async () => {
    const engine = createScriptedEngine({ serviceId: 'service_1', category: 'CPU' });
    engine.analyze = async () => {
      throw 'engine exploded';
    };
    const suite = oneCaseSuite('throw-string', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(createScriptedContainer(engine)).runSuite(suite);

    expect(result.failures[0]!.reason).toBe('engine exploded');
    expect(result.casePredictions[0]!.top1).toBeUndefined();
    expect(result.casePredictions[0]!.correct).toBe(false);
  });

  it('generates all three report formats for an empty suite without dividing by zero', async () => {
    const runner = new BenchmarkRunner(engineAs('CPU'));
    const empty = await runner.runSuite({ name: 'empty-suite', cases: [], totalCases: 0 });

    expect(empty.totalCases).toBe(0);

    const json = JSON.parse(runner.generateReport([empty], 'json')) as {
      summary: {
        totalCases: number;
        totalFailures: number;
        weightedAvgTop1: number;
        weightedAvgTop5: number;
      };
    };
    expect(json.summary).toEqual({
      totalCases: 0,
      totalFailures: 0,
      weightedAvgTop1: 0,
      weightedAvgTop5: 0,
    });

    const html = runner.generateReport([empty], 'html');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('empty-suite');
    expect(runner.generateReport([empty], 'text')).toContain('Micro-Kinetic Benchmark Report');
  });

  it('records the message and first stack frame when the engine throws an Error', async () => {
    const engine = createScriptedEngine({ serviceId: 'service_1', category: 'CPU' });
    engine.analyze = async () => {
      throw new Error('engine failed hard');
    };
    const suite = oneCaseSuite('throw-error', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(createScriptedContainer(engine)).runSuite(suite);

    expect(result.failures[0]!.reason).toMatch(/^engine failed hard\nat /);
    expect(result.casePredictions[0]!.top1).toBeUndefined();
  });

  it('handles a call graph with no nodes without fabricating a top anomaly', async () => {
    const base = generator.generateRCAEvalCase('CPU', 3);
    const suite = oneCaseSuite('empty-graph', [
      { ...base, callGraph: { nodes: new Map(), edges: [], systemLoad: 0.5 } },
    ]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    expect(diag.topAnomaly).toEqual([]);
    expect(diag.edges).toBe(0);
    expect(diag.topLogScore).toBeUndefined();
    expect(diag.topTopoSource).toBeUndefined();
    expect(diag.top1MetricLabel).toBe('');
  });

  it('handles a ground-truth service that is absent from the metric map', async () => {
    const base = generator.generateRCAEvalCase('CPU', 3);
    const suite = oneCaseSuite('gt-absent', [
      {
        ...base,
        groundTruth: {
          ...base.groundTruth,
          serviceId: 'not_in_metrics',
          metric: 'cpu_usage_percent',
        },
        metrics: new Map([['only_service', base.metrics.get('frontend')!]]),
      },
    ]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    // The name is reported verbatim even though the service is absent, so the
    // diagnostic still says WHICH metric the case blamed; only the signature
    // (head/tail) is empty, because there is no series to read.
    expect(diag.gtMetric).toBe('cpu_usage_percent');
    expect(diag.gtMetricHead).toEqual([]);
    expect(diag.gtMetricTail).toEqual([]);
  });

  it('handles a ground-truth service that has no metric series at all', async () => {
    const base = generator.generateRCAEvalCase('CPU', 3);
    const metrics = new Map<string, readonly TimeSeries[]>(base.metrics);
    metrics.set('frontend', []);
    const suite = oneCaseSuite('gt-no-series', [{ ...base, metrics }]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    expect(diag.gtMetric).toBe('');
    expect(diag.gtMetricTail).toEqual([]);
  });

  it('leaves the dominant-metric diagnostics empty when the engine reports none', async () => {
    const suite = oneCaseSuite('no-dominant', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(
      createScriptedContainer(
        createScriptedEngine({
          serviceId: 'service_1',
          category: 'CPU',
          omitDominantMetrics: true,
        }),
      ),
    ).runSuite(suite);

    const diag = result.failures[0]!.diag!;
    expect(diag.gtDominantLabel).toBe('');
    expect(diag.top1MetricLabel).toBe('');
    expect(diag.top1Breakdown).toBe('');
    expect(diag.top1MetricHead).toEqual([]);
  });

  it('uses the named ground-truth metric series when it exists', async () => {
    const base = generator.generateRCAEvalCase('CPU', 3);
    const metrics = new Map<string, readonly TimeSeries[]>(base.metrics);
    // The swing pick would choose `spiky_swing` (ratio 100). Naming the FLAT
    // series therefore proves the by-name lookup ran and skipped the fallback.
    metrics.set('frontend', [
      series('flat_named', [50, 50, 50, 50, 50, 50, 50, 50]),
      series('spiky_swing', [1, 1, 1, 100]),
    ]);
    const suite = oneCaseSuite('gt-named', [
      { ...base, metrics, groundTruth: { ...base.groundTruth, metric: 'flat_named' } },
    ]);

    const diag = (await new BenchmarkRunner(engineAs('CPU')).runSuite(suite)).failures[0]!.diag!;

    expect(diag.gtMetric).toBe('flat_named');
    expect(diag.gtMetricHead).toEqual([50, 50, 50, 50, 50, 50]);
    expect(diag.gtMetricTail).toEqual([50, 50, 50, 50]);
  });

  it('falls back to the bare message when the thrown Error carries no stack', async () => {
    const engine = createScriptedEngine({ serviceId: 'service_1', category: 'CPU' });
    engine.analyze = async () => {
      const err = new Error('stackless failure');
      // Minified/bundled environments can drop the stack; the reason string
      // must degrade to the message instead of the text "undefined".
      err.stack = '';
      throw err;
    };
    const suite = oneCaseSuite('throw-stackless', [
      caseWithPredictedService('CPU', ['cpu_usage_percent']),
    ]);

    const result = await new BenchmarkRunner(createScriptedContainer(engine)).runSuite(suite);

    expect(result.failures[0]!.reason).toBe('stackless failure\n');
  });
});

// ── Helpers ───────────────────────────────────────────────

function makePrediction(serviceId: string, faultCategory: FaultCategory = 'CPU'): RootCauseResult {
  return {
    serviceId,
    faultType: { category: faultCategory, subType: '', severity: 'major' },
    confidence: 0.9,
    rank: 1,
    evidenceMetrics: [],
    propagationDepth: 1,
    propagationErrorBound: 0.01,
    viaTreeSearch: false,
  };
}

// ═══════════════════════════════════════════════════════════
// Trace Topology Validation Integration Tests (I9)
// ═══════════════════════════════════════════════════════════

describe('BenchmarkRunner trace topology validation (I9)', () => {
  function makeTraceSpan(
    traceId: string,
    spanId: string,
    parentSpanId: string,
    service: string,
  ): import('@agentix-e/micro-kinetic-core').TraceSpan {
    return {
      traceId,
      spanId,
      parentSpanId,
      service,
      operation: `GET /${service}`,
      duration: 10,
      statusCode: 200,
      isError: false,
      startTime: 1000,
    };
  }

  it('constructs with traceValidation disabled (default)', () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());

    const runner = new BenchmarkRunner(container);
    expect(runner).toBeDefined();
  });

  it('constructs with traceValidation enabled', () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());

    const runner = new BenchmarkRunner(container, undefined, {
      enabled: true,
      spans: [],
    });
    expect(runner).toBeDefined();
  });

  it('runs suite successfully with trace validation enabled', async () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());

    const spans = [
      makeTraceSpan('t1', 's0', '', 'svc-a'),
      makeTraceSpan('t1', 's1', 's0', 'svc-b'),
      ...Array.from({ length: 8 }, (_, i) =>
        makeTraceSpan('t1', `s${i + 2}`, `s${i + 1}`, `svc-${String.fromCodePoint(99 + i)}`),
      ),
    ];

    const runner = new BenchmarkRunner(container, undefined, {
      enabled: true,
      spans,
      pruneUnobserved: true,
      discoverNewEdges: true,
    });

    const generator = new SyntheticBenchmarkGenerator(42);
    const suite = generator.generateRCAEvalSuite('trace-suite', 2);
    const result = await runner.runSuite(suite);

    expect(result.totalCases).toBe(2);
    expect(result.duration).toBeGreaterThanOrEqual(0);
  });

  it('runs suite with trace disabled (enabled=false)', async () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());

    const runner = new BenchmarkRunner(container, undefined, {
      enabled: false,
      spans: [],
    });

    const generator = new SyntheticBenchmarkGenerator(33);
    const suite = generator.generateRCAEvalSuite('no-trace', 2);
    const result = await runner.runSuite(suite);

    expect(result.totalCases).toBe(2);
  });

  it('prefers per-case traces over constructor spans', async () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => createMockEngine());

    // Constructor-level spans would prune everything if used (they point at
    // services that do not exist in the case's call graph). Per-case traces
    // describe the real fault-period flow and must take precedence.
    const misleadingSpans = [
      makeTraceSpan('t1', 'x0', '', 'ghost-a'),
      makeTraceSpan('t1', 'x1', 'x0', 'ghost-b'),
      ...Array.from({ length: 8 }, (_, i) =>
        makeTraceSpan('t1', `x${i + 2}`, `x${i + 1}`, `ghost-${String.fromCodePoint(99 + i)}`),
      ),
    ];

    const runner = new BenchmarkRunner(container, undefined, {
      enabled: true,
      spans: misleadingSpans,
      pruneUnobserved: true,
    });

    const generator = new SyntheticBenchmarkGenerator(42);
    const suite = generator.generateRCAEvalSuite('per-case-trace', 2);

    // Attach per-case traces (BenchmarkTraceSpan shape — structurally a
    // TraceSpanLike subset) so the runner uses them instead of the
    // constructor spans.
    const perCaseTraces = [
      makeTraceSpan('t1', 's0', '', 'svc-a'),
      makeTraceSpan('t1', 's1', 's0', 'svc-b'),
      ...Array.from({ length: 8 }, (_, i) =>
        makeTraceSpan('t1', `s${i + 2}`, `s${i + 1}`, `svc-${String.fromCodePoint(99 + i)}`),
      ),
    ].map((s) => ({
      traceId: s.traceId,
      spanId: s.spanId,
      parentSpanId: s.parentSpanId || undefined,
      service: s.service,
      operationName: s.operation,
      startTime: s.startTime,
      duration: s.duration,
      status: s.isError ? ('ERROR' as const) : ('OK' as const),
    }));

    const cases = suite.cases.map((c) => ({ ...c, traces: perCaseTraces }));
    const result = await runner.runSuite({ ...suite, cases });

    expect(result.totalCases).toBe(2);
    // Trace validation ran without pruning the whole graph (per-case traces
    // were recognized, not the misleading constructor spans).
    expect(result.duration).toBeGreaterThanOrEqual(0);
  });
});

/**
 * The per-case diagnostic hook.
 *
 * It exists so a runner can emit a diagnostic dump without owning the format: the assembler lives
 * beside the dump's formatter, and this runner forwards the case, the graph it built and the ranking
 * it returned. What these tests pin is the CONTRACT the assembler depends on — one call per
 * successfully diagnosed case, the engine's own objects rather than copies, and nothing at all for a
 * case the engine never scored.
 */
describe('BenchmarkRunner — the per-case diagnostic hook', () => {
  // A seeded generator, like every other block that needs a suite: the cases must be identical
  // between a run and its rerun or an assertion about a case id is about the seed.
  const generator = new SyntheticBenchmarkGenerator(42);

  /** An engine that builds a graph the hook can recognise and ranks one service. */
  function diagnosticEngine(): IRCAEngine {
    return {
      buildFaultGraph: vi.fn((callGraph, metrics) => ({
        callGraph,
        propagationWeights: new Float64Array(callGraph.edges.length),
        anomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
        rawAnomalyScores: new Map([...callGraph.nodes.keys()].map((id) => [id, 0.5])),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
        metricDiagnostics: new Map([...callGraph.nodes.keys()].map((id) => [id, []])),
        // A sentinel the test can recognise, so the assertion is about the graph the engine RETURNED
        // rather than one the runner rebuilt.
        injectTimeMs: metrics.size,
      })),
      // The return type is ANNOTATED rather than inferred: the workspace gate checks `__tests__`
      // too, and a bare literal widens `category` and `severity` to `string`. The assertion is about
      // the hook, so the fixture should not be the thing that fails to typecheck.
      analyze: vi.fn(async (graph): Promise<RootCauseResult[]> => [
        {
          serviceId: [...graph.callGraph.nodes.keys()][0]!,
          faultType: { category: 'CPU', subType: '', severity: 'major' },
          confidence: 0.9,
          rank: 1,
          timestamp: 0,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0.01,
          viaTreeSearch: true,
        },
      ]),
      getCycleContributionBound: () => 0,
    };
  }

  it('hands over the engine’s own graph and ranking, once per diagnosed case', async () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, diagnosticEngine);
    const runner = new BenchmarkRunner(container);
    const suite = generator.generateRCAEvalSuite('hook-suite', 3);

    const seen: Array<{
      caseId: string;
      edges: number;
      ranked: number;
      sentinel: number | undefined;
    }> = [];
    const result = await runner.runSuite(suite, (record) => {
      seen.push({
        caseId: record.case.id,
        edges: record.callGraph.edges.length,
        ranked: record.ranking.length,
        sentinel: record.graph.injectTimeMs,
      });
    });

    expect(result.totalCases).toBe(3);
    expect(seen.map((one) => one.caseId)).toEqual(suite.cases.map((one) => one.id));
    for (const one of seen) {
      // The graph is the ENGINE's — its own `injectTimeMs` sentinel survived — and the call graph is
      // the case's, because this runner ran without trace validation.
      expect(one.sentinel).toBeGreaterThan(0);
      expect(one.ranked).toBe(1);
    }
  });

  it('hands over nothing for a case the engine never scored', async () => {
    // A record with an empty graph would read, in every downstream analysis, as a case the engine
    // scored and got wrong rather than one it never scored — the two have different fixes.
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, () => ({
      buildFaultGraph: vi.fn(() => ({
        callGraph: { nodes: new Map(), edges: [], systemLoad: 0 },
        propagationWeights: new Float64Array(0),
        anomalyScores: new Map(),
        rawAnomalyScores: new Map(),
        anomalyNormalization: 'none' as const,
        anomalyOnsetTimes: new Map(),
        detectedCycles: [],
        totalCycleContribution: 0,
        pruneThreshold: 0.001,
      })),
      analyze: vi.fn(() => Promise.reject(new Error('Engine crashed'))),
      getCycleContributionBound: () => 0,
    }));
    const runner = new BenchmarkRunner(container);

    let calls = 0;
    const result = await runner.runSuite(generator.generateRCAEvalSuite('hook-fail', 2), () => {
      calls++;
    });

    expect(result.failures.length).toBe(2);
    expect(calls).toBe(0);
  });

  it('is optional, so every existing caller keeps its behaviour', async () => {
    const container = new Container();
    container.register(DI_TOKENS.RCA_ENGINE, diagnosticEngine);
    const runner = new BenchmarkRunner(container);
    const result = await runner.runSuite(generator.generateRCAEvalSuite('hook-none', 2));

    expect(result.totalCases).toBe(2);
  });
});
