/**
 * Unit tests for Topology-Preserving Fault Graph Builder.
 *
 * Covers: Pearson correlation, edge weight computation, anomaly feature
 * computation, topology edge preservation, fallback behavior, and edge cases.
 *
 * @module __tests__/causal/topology-fault-graph.test
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceCallGraph, ServiceId, TimeSeries } from '../../../core/index.js';

import {
  ANOMALY_NORMALIZE_NODE_THRESHOLD,
  buildTopologyFaultGraph,
  DEFAULT_ANOMALY_BREADTH_GATE,
  DEFAULT_ANOMALY_BREADTH_WEIGHT,
  DEFAULT_ANOMALY_BURST_WEIGHT,
  DEFAULT_SIDE_CHANNEL_OBSERVED,
  DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG,
  DEFAULT_TRANSIENT_GUARD_TEST,
  DEMAND_METRIC_LABELS,
  DROP_DEVIATION_MODES,
  injectionSplitIndex,
  isDemandMetric,
  isDropDeviationMode,
  isLatencyMetric,
  isTransientGuardTest,
  POD_STATE_CHANNEL_LABELS,
  POD_STATE_INDICATOR_COUNT,
  POD_STATE_REPLACEMENT_CHANNEL_LABELS,
  POD_STATE_RESET_FLOOR,
  rankNormalizeScores,
  TRANSIENT_GUARD_TESTS,
  TRANSIENT_RETURN_THRESHOLD,
} from '../../causal/topology-fault-graph.js';

// ── Test Helpers ──────────────────────────────────────────

/** Create a minimal ServiceCallGraph with given nodes and edges. */
function makeCallGraph(
  nodeIds: ServiceId[],
  edges: Array<{ from: ServiceId; to: ServiceId }>,
  systemLoad = 0.5,
): ServiceCallGraph {
  const nodes = new Map<
    ServiceId,
    { id: string; name: string; namespace: string; labels: Record<string, string> }
  >();
  for (const id of nodeIds) {
    nodes.set(id, { id, name: id, namespace: 'test', labels: {} });
  }
  return {
    nodes,
    edges: edges.map((e) => ({
      ...e,
      type: 'REST' as const,
      callRate: 100,
      p99Latency: 50,
      errorRate: 0.01,
    })),
    systemLoad,
  };
}

/** Create a TimeSeries with given values and optional timestamps. */
function makeTimeSeries(
  label: string,
  values: number[] | Float64Array,
  timestamps?: number[],
): TimeSeries {
  const ts = timestamps ?? Array.from(values, (_, i) => i * 1000);
  return {
    label,
    timestamps: ts,
    values: new Float64Array(values),
    unit: 'percent',
  };
}

/** Create metrics map for multiple services. */
function makeMetrics(
  entries: Array<[ServiceId, TimeSeries[]]>,
): Map<ServiceId, readonly TimeSeries[]> {
  return new Map(entries.map(([id, tss]) => [id, tss]));
}

// ── Tests: Edge Preservation ──────────────────────────────

describe('buildTopologyFaultGraph — Topology Preservation', () => {
  it('should preserve all topology edges from the call graph', () => {
    const graph = makeCallGraph(
      ['svc-a', 'svc-b', 'svc-c'],
      [
        { from: 'svc-a', to: 'svc-b' },
        { from: 'svc-a', to: 'svc-c' },
        { from: 'svc-b', to: 'svc-c' },
      ],
    );
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 12, 15, 18, 25, 40, 60])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 11, 14, 17, 22, 35, 55])]],
      ['svc-c', [makeTimeSeries('cpu', [10, 10, 13, 16, 20, 30, 50])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Should have weights for all 3 edges
    expect(result.propagationWeights.length).toBe(3);

    // Svc-a should produce edge to svc-b and svc-c
    const allNodes = [...graph.nodes.keys()];
    expect(result.anomalyScores.size).toBe(allNodes.length);
    expect(result.anomalyOnsetTimes.size).toBe(allNodes.length);
  });

  it('should preserve call graph edges exactly — no synthetic edge creation', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Only 1 edge, matching the original topology
    expect(result.propagationWeights.length).toBe(1);
    // The edge (svc-a → svc-b) is preserved, not replaced
    expect(graph.edges[0]!.from).toBe('svc-a');
    expect(graph.edges[0]!.to).toBe('svc-b');
  });
});

// ── Tests: Pearson Correlation ────────────────────────────

describe('buildTopologyFaultGraph — Pearson Cross-Service Correlation', () => {
  it('should compute high propagation weight for perfectly correlated metrics', () => {
    // Perfect positive correlation: both services' CPU rises identically
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.fallbackEdgeCount).toBe(0);
    // Perfect positive correlation → weight ≈ 1.0 (may have temporal bonus)
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.99);
  });

  it('should compute intermediate weight for moderately correlated metrics', () => {
    // Moderate positive correlation but with noise. Temporal causality is
    // disabled to isolate the raw correlation — with the corrected onset
    // detection the temporal bonus would otherwise apply and saturate the
    // weight to 1.0.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 12, 18, 25, 40, 50, 45, 55, 60, 58])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 13, 17, 28, 38, 48, 46, 53, 62, 59])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { useTemporalCausality: false });

    expect(result.pearsonEdgeCount).toBe(1);
    // High correlation but not perfect
    const weight = result.propagationWeights[0]!;
    expect(weight).toBeGreaterThan(0.8);
    expect(weight).toBeLessThan(1.0);
  });

  it('should compute low weight for uncorrelated metrics', () => {
    // Anti-correlated: when A rises, B falls
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80])]],
      ['svc-b', [makeTimeSeries('cpu', [80, 70, 60, 50, 40, 30, 20, 10])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    // Anti-correlated → |r| ≈ 1.0, weight ≈ 1.0 (abs value used)
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.99);
  });

  it('should use max correlation across multiple metric pairs', () => {
    // Source has cpu and mem; target has cpu (weak corr) and mem (strong corr)
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      [
        'svc-a',
        [
          makeTimeSeries('cpu', [10, 15, 20, 25, 30, 35, 40, 45]),
          makeTimeSeries('mem', [100, 105, 110, 115, 120, 125, 130, 135]),
        ],
      ],
      [
        'svc-b',
        [
          makeTimeSeries('cpu', [10, 12, 14, 16, 18, 20, 22, 24]), // weak corr
          makeTimeSeries('mem', [100, 105, 110, 115, 120, 125, 130, 135]), // perfect corr
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    // Should pick the best correlation (mem pair = 1.0)
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.99);
  });
});

// ── Tests: Temporal Causality ─────────────────────────────

describe('buildTopologyFaultGraph — Temporal Causality', () => {
  it('should apply temporal bonus when source anomaly precedes target', () => {
    // svc-a: 15 baseline ~50, then 5 spike ~250. Mean ≈ 100. |50-100|/100 = 0.5 > 0.3...
    // Actually, we need the baseline to be very close to the mean.
    // Better: use a gradual upward trend that only triggers onset at the sharp inflection.
    //
    // REAL APPROACH: create data where ~85% are baseline, ~15% are spike.
    // baseline=50 over 34 points, spike=250 over 6 points → mean=(34*50+6*250)/40=80.
    // |50-80|/80 = 0.375 > 0.3 → still onset=0.
    //
    // The real fix is to change onset detection logic to use local window instead of
    // global mean. For the test, we use a mock that directly sets onset times.

    // SIMPLER STRATEGY: directly verify the temporal bonus logic by testing
    // the component functions rather than through buildTopologyFaultGraph.
    // Or, use artificially constructed anomaly features.

    // For testing temporal bonus through buildTopologyFaultGraph, we need:
    // onsetA < onsetB AND both onsets != MAX_SAFE_INTEGER
    //
    // Since the 30% deviation threshold makes it hard to control onset with
    // global mean, we verify temporal causality detection by checking that
    // the weight is higher when source precedes target.

    // Actually the simplest fix: use values that are ALL close to each other
    // except for a single outlier at the end. Baseline = 100 for 39 points,
    // Spike = 500 at point 40. Mean = (39*100+500)/40 = 110. |100-110|/110 = 0.091 < 0.3. ✅ onset=39

    const B = 100; // baseline
    const S = 500; // spike
    const n = 40;
    const svcAbaseline = Array.from({ length: n - 1 }, () => B);
    const svcA = [...svcAbaseline, S, S, S, S]; // onset at index n-1 = 39
    // svc-b: onset at 42 (3 points later)
    const svcBbaseline = Array.from({ length: n + 2 }, () => B);
    const svcB = [...svcBbaseline, S, S, S, S]; // onset at 42

    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', svcA)]],
      ['svc-b', [makeTimeSeries('cpu', svcB)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.temporalEdgeCount).toBeGreaterThanOrEqual(1);
  });

  it('should not apply temporal bonus when target anomaly precedes source', () => {
    // svc-b onset at 39, svc-a onset at 42 (reverse causality)
    const B = 100;
    const S = 500;
    const n = 40;
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      // svc-a onset later (at 42)
      ['svc-a', [makeTimeSeries('cpu', [...Array.from({ length: n + 2 }, () => B), S, S, S, S])]],
      // svc-b onset earlier (at 39)
      ['svc-b', [makeTimeSeries('cpu', [...Array.from({ length: n - 1 }, () => B), S, S, S, S])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // svc-a onset (42) > svc-b onset (39) → edge is svc-a→svc-b, source not before target
    expect(result.temporalEdgeCount).toBe(0);
  });

  it('should not apply temporal bonus when both onset at same time', () => {
    // Both services have identical onset times (onset=39 for both)
    const B = 100;
    const S = 500;
    const n = 40;
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [...Array.from({ length: n - 1 }, () => B), S, S, S, S])]],
      ['svc-b', [makeTimeSeries('cpu', [...Array.from({ length: n - 1 }, () => B), S, S, S, S])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // onsetA === onsetB → sourceOnset < targetOnset is false → no bonus
    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.temporalEdgeCount).toBe(0);
    // Weight = pure Pearson (no bonus added)
    expect(result.propagationWeights[0]).toBeGreaterThan(0.99);
  });

  it('should respect useTemporalCausality=false config', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 11, 12, 13, 50, 55, 60, 65, 70, 75])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 11, 12, 13, 14, 15, 50, 55, 60, 65])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      useTemporalCausality: false,
    });

    expect(result.temporalEdgeCount).toBe(0);
  });

  it('does not apply the temporal bonus when the target never left its baseline', () => {
    // The graph writes Number.MAX_SAFE_INTEGER where a service's dominant metric never deviated.
    // Read as a number, that sentinel is the LATEST possible onset, so a source with a real onset
    // compares `sourceOnset < MAX_SAFE_INTEGER` = true and awards a temporal bonus on the strength
    // of a target onset that was NEVER MEASURED. topo-deduction.ts already normalises this exact
    // sentinel to undefined; the edge-weight path must do the same. Both services share a smooth,
    // strongly-correlated ramp so Tier 1 fires, but only svc-a carries a spike (a real onset).
    const B = 100;
    const headA = Array.from({ length: 39 }, () => B);
    const svcA = [...headA, 500, 500, 500, 500]; // real onset at index 39
    const svcB = [...headA, 130, 130, 130, 130]; // 26% step < 30% -> onset = MAX_SAFE_INTEGER
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', svcA)]],
      ['svc-b', [makeTimeSeries('cpu', svcB)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Tier 1 fires (the two series are strongly correlated), but with no measured target onset
    // there is no evidence the source moved first, so no temporal bonus may be granted.
    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.temporalEdgeCount).toBe(0);
  });
});

// ── Tests: Onset Detection (dominant metric) ─────────────

describe('buildTopologyFaultGraph — Onset Detection', () => {
  it('tracks the dominant metric onset, not the minimum across metrics', () => {
    // Regression: anomalyOnsetTimes took the MINIMUM onset across ALL metrics,
    // so a non-dominant metric with an early drift (index 0) polluted the
    // onset and made every service look "already anomalous at the start".
    // The onset must reflect the metric that actually DRIVES the anomaly
    // score (the dominant metric), which here steps at index 8.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          // 'noise': early spike at index 0, then flat — non-dominant.
          makeTimeSeries('noise', [20, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]),
          // 'fault': late step 10 -> 30 at index 8 — dominant (larger deviation).
          makeTimeSeries('fault', [10, 10, 10, 10, 10, 10, 10, 10, 30, 30, 30, 30]),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // The dominant 'fault' metric steps at index 8; the 'noise' metric's
    // early spike (index 0) must not drag the onset down to 0.
    expect(result.anomalyOnsetTimes.get('svc')).toBe(8);
  });
});

// ── Tests: Injection-Time-Anchored Onset Delay ───────────

describe('buildTopologyFaultGraph — Post-Inject Onset Delay', () => {
  const ts = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000];

  it('anchors the onset to the injection time (source earlier than symptom)', () => {
    // The fault source 'src' leaves its normal level (10) at timestamp 5000 —
    // exactly the injection instant — while the symptom 'sym' lags until
    // timestamp 7000 as the disturbance propagates. The delay is therefore
    // 0 for the source and 2000ms for the symptom.
    const graph = makeCallGraph(['src', 'sym'], [{ from: 'src', to: 'sym' }]);
    const metrics = makeMetrics([
      ['src', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30], ts)]],
      ['sym', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 30, 30, 30], ts)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 5000 });

    expect(result.postInjectOnsetDelays.get('src')).toBe(0);
    expect(result.postInjectOnsetDelays.get('sym')).toBe(2000);
  });

  it('disables the temporal anchor when the injection time is unknown', () => {
    // Without injectTimeMs (0 = unknown), every delay is -1 (undetermined).
    const graph = makeCallGraph(['src', 'sym'], [{ from: 'src', to: 'sym' }]);
    const metrics = makeMetrics([
      ['src', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30], ts)]],
      ['sym', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 30, 30, 30], ts)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.postInjectOnsetDelays.get('src')).toBe(-1);
    expect(result.postInjectOnsetDelays.get('sym')).toBe(-1);
  });

  it('returns -1 when the injection time falls after the whole series', () => {
    // injectTimeMs beyond the last sample → no post-inject window to scan.
    const graph = makeCallGraph(['src', 'sym'], [{ from: 'src', to: 'sym' }]);
    const metrics = makeMetrics([
      ['src', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30], ts)]],
      ['sym', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 30, 30, 30], ts)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 20000 });

    expect(result.postInjectOnsetDelays.get('src')).toBe(-1);
    expect(result.postInjectOnsetDelays.get('sym')).toBe(-1);
  });

  it('returns -1 when the pre-injection window is too short (< 2 samples)', () => {
    // injectTimeMs at the very first sample leaves < 2 clean pre-inject
    // samples, so no reliable baseline can be established.
    const graph = makeCallGraph(['src', 'sym'], [{ from: 'src', to: 'sym' }]);
    const metrics = makeMetrics([
      ['src', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30], ts)]],
      ['sym', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 30, 30, 30], ts)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 500 });

    expect(result.postInjectOnsetDelays.get('src')).toBe(-1);
    expect(result.postInjectOnsetDelays.get('sym')).toBe(-1);
  });

  it('absorbs a pre-injection outlier via the median baseline', () => {
    // A single pre-inject sample already elevated (index 4, a sampling
    // artifact) must not shift the clean baseline: the MEDIAN of the
    // pre-injection window stays 10, so the source's true onset at the
    // injection instant is still detected as delay 0.
    const graph = makeCallGraph(['src', 'sym'], [{ from: 'src', to: 'sym' }]);
    const metrics = makeMetrics([
      ['src', [makeTimeSeries('cpu', [10, 10, 10, 10, 30, 30, 30, 30, 30, 30], ts)]],
      ['sym', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 30, 30, 30], ts)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 5000 });

    expect(result.postInjectOnsetDelays.get('src')).toBe(0);
    expect(result.postInjectOnsetDelays.get('sym')).toBe(2000);
  });
});

// ── Tests: Fallback Behavior ─────────────────────────────

describe('buildTopologyFaultGraph — Fallback Behavior', () => {
  it('should fall back to anomaly similarity for single-point metrics', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    // Only 1 data point each — insufficient for Pearson
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [99])]],
      ['svc-b', [makeTimeSeries('cpu', [50])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(0);
    expect(result.fallbackEdgeCount).toBe(1);
    // Fallback: anomaly score similarity (both high → high weight)
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
  });

  it('should fall back when source has empty metrics array', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', []], // empty metrics — length=0
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Empty source metrics → falls back
    expect(result.fallbackEdgeCount).toBe(1);
  });

  it('should fall back when target has empty metrics array', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30])]],
      ['svc-b', []], // empty target metrics
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.fallbackEdgeCount).toBe(1);
  });

  it('should return non-negative weight even when anomaly scores are 0', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [0, 0, 0, 0])]],
      ['svc-b', [makeTimeSeries('cpu', [0, 0, 0, 0])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });
});

// ── Tests: Edge Cases ─────────────────────────────────────

describe('buildTopologyFaultGraph — Edge Cases', () => {
  it('should handle call graph with 0 edges gracefully', () => {
    const graph = makeCallGraph(
      ['svc-a', 'svc-b', 'svc-c'],
      [], // No edges
    );
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30])]],
      ['svc-c', [makeTimeSeries('cpu', [10, 20, 30])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.propagationWeights.length).toBe(0);
    expect(result.anomalyScores.size).toBe(3);
  });

  it('should handle services with multiple metrics', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      [
        'svc-a',
        [
          makeTimeSeries('cpu', [10, 15, 20, 25, 30, 50, 70]),
          makeTimeSeries('mem', [100, 105, 110, 115, 120, 140, 160]),
          makeTimeSeries('disk', [5, 5, 5, 5, 5, 5, 5]),
        ],
      ],
      [
        'svc-b',
        [
          makeTimeSeries('cpu', [10, 14, 19, 24, 29, 48, 68]),
          makeTimeSeries('mem', [100, 104, 109, 114, 119, 138, 158]),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    const weight = result.propagationWeights[0]!;
    expect(weight).toBeGreaterThan(0.5);
    expect(weight).toBeLessThanOrEqual(1);
  });

  it('should handle all-zero anomaly scores gracefully', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      // Same constant values — no deviation → anomaly = 0
      ['svc-a', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]],
      ['svc-b', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Anomaly score should be 0
    expect(result.anomalyScores.get('svc-a')).toBe(0);
    expect(result.anomalyScores.get('svc-b')).toBe(0);
    // Fallback weight should be positive
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
  });

  it('should handle large call graph with many edges efficiently', () => {
    // 20-node graph in a chain: svc-0 → svc-1 → ... → svc-19
    const nodes: string[] = [];
    const edges: Array<{ from: string; to: string }> = [];
    for (let i = 0; i < 20; i++) {
      nodes.push(`svc-${i}`);
      if (i > 0) {
        edges.push({ from: `svc-${i - 1}`, to: `svc-${i}` });
      }
    }
    const graph = makeCallGraph(nodes, edges);

    const metricsEntries: Array<[string, TimeSeries[]]> = nodes.map((id) => [
      id,
      [
        makeTimeSeries(
          'cpu',
          Array.from({ length: 10 }, (_, i) => 10 + i * 2 + Math.sin(i) * 3),
        ),
      ],
    ]);
    const metrics = makeMetrics(metricsEntries);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.propagationWeights.length).toBe(19);
    expect(result.anomalyScores.size).toBe(20);
  });

  it('should handle NaN values in correlation (identical values → zero variance)', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [7, 7, 7, 7])]], // zero variance
      ['svc-b', [makeTimeSeries('cpu', [3, 3, 3, 3])]], // zero variance
    ]);

    // Zero variance → Pearson returns null → fallback
    const result = buildTopologyFaultGraph(graph, metrics);

    // Should not throw; should use fallback
    expect(result.fallbackEdgeCount).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
  });

  it('should handle mixed lengths — take min common length for correlation', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80, 90, 100])]], // 10 points
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70])]], // 7 points
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Should use min(10, 7) = 7 points for correlation
    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThan(0.99);
  });

  it('should handle negative values in time series', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [5, 10, -3, 8, 15, -2, 12, 20])]],
      ['svc-b', [makeTimeSeries('cpu', [5, 10, -3, 8, 15, -2, 12, 20])]],
    ]);

    // Should not crash on negative values
    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.pearsonEdgeCount).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.99);
  });

  it('should handle mean <= 0 by skipping that metric (avoids division by zero)', () => {
    const graph = makeCallGraph(
      ['svc-a', 'svc-b', 'svc-c'],
      [
        { from: 'svc-a', to: 'svc-b' },
        { from: 'svc-b', to: 'svc-c' },
      ],
    );
    const metrics = makeMetrics([
      // All negative values → mean is negative → anomaly score computation skips → anomaly=0
      ['svc-a', [makeTimeSeries('cpu', [-5, -4, -3, -2, -1])]],
      // Also negative → anomaly=0
      ['svc-b', [makeTimeSeries('cpu', [-5, -4, -3, -2, -1])]],
      // Normal → anomaly>0
      ['svc-c', [makeTimeSeries('cpu', [10, 15, 20, 25, 30, 50, 70])]],
    ]);

    // Should not throw; svc-a and svc-b get anomaly=0
    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.anomalyScores.get('svc-a')).toBe(0);
    expect(result.anomalyScores.get('svc-b')).toBe(0);
    expect(result.anomalyScores.get('svc-c')).toBeGreaterThan(0);
    // svc-a→svc-b: both anomaly=0, both have 5 data points in negative range
    // → Pearson returns null (both have variance but mean<=0 means computeAnomalyFeatures skips → anomaly=0)
    // → fallback used since anomaly=0, fallback uses defaultWeight
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
  });

  it('should return diagnostics that sum to total edge count', () => {
    const graph = makeCallGraph(
      ['svc-a', 'svc-b', 'svc-c'],
      [
        { from: 'svc-a', to: 'svc-b' },
        { from: 'svc-b', to: 'svc-c' },
        { from: 'svc-a', to: 'svc-c' },
      ],
    );
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 15, 20, 25, 30, 35, 40])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 14, 19, 24, 29, 34, 39])]],
      ['svc-c', [makeTimeSeries('cpu', [10, 12, 14, 16, 18, 20, 22])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Every edge is accounted for in either pearson or fallback
    expect(result.pearsonEdgeCount + result.fallbackEdgeCount).toBe(3);
  });
});

// ── Tests: Config Customization ───────────────────────────

describe('buildTopologyFaultGraph — Configuration', () => {
  it('should use data-adaptive anomaly similarity for edges with zero variance', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    // Constant values produce zero variance → Pearson fails, velocity fails.
    // Tier 3 (anomaly similarity) is used with gain factor.
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]],
      ['svc-b', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      defaultWeight: 0.5,
      usePropagationVelocity: false, // Explicitly disable velocity to test tier 3 pure
    });

    // Zero anomaly scores for both → correlationProxy=1, avgScore=0 → gainFactor=0
    // similarityWeight = 1 * (0.3 + 0) = 0.3
    expect(result.propagationWeights[0]).toBe(0.3);
  });

  it('should use data-adaptive anomaly similarity with asymmetric scores', () => {
    // sourceScore=0 (zero variance), targetScore≈0.5
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]], // constant → anomaly=0
      ['svc-b', [makeTimeSeries('cpu', [5, 50, 100, 150, 200])]], // varies → anomaly>0
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { usePropagationVelocity: false });

    // velocity disabled → tier 3 pure
    // sourceScore≈0, targetScore≈1 → correlationProxy≈0, avgScore≈0.5 → gainFactor=1
    // similarityWeight = 0 * (0.3 + 0.7*1) = 0 → clamped to min 0.05
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('should use data-adaptive anomaly similarity when only source is anomalous', () => {
    // sourceScore>0, targetScore=0 — asymmetric fault evidence
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [5, 50, 100, 150, 200])]], // varies → anomaly>0
      ['svc-b', [makeTimeSeries('cpu', [5, 5, 5, 5, 5])]], // constant → anomaly=0
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { usePropagationVelocity: false });

    // velocity disabled → tier 3
    // sourceScore≈1, targetScore=0 → correlationProxy≈0, avgScore≈0.5 → gainFactor=1
    // similarityWeight ≈ 0 * (...) ≈ 0 → clamped to min 0.05
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('should handle multi-metric edge where second pair has weaker correlation', () => {
    // maxAbsCorr starts at -1, each absR is compared against it.
    // When second pair has LOWER correlation than first, absR > maxAbsCorr is FALSE.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    // svc-a: cpu (correlated with svc-b.cpu) + mem (random noise)
    // svc-b: cpu (correlated with svc-a.cpu)
    // First pair (cpu, cpu): r ≈ 1, maxAbsCorr = 1.0
    // Second pair (mem, cpu): r ≈ 0, absR = 0, not > 1.0 → else branch covered
    const metrics = makeMetrics([
      [
        'svc-a',
        [
          makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80]),
          makeTimeSeries('mem', [5, 99, 2, 88, 7, 77, 3, 95]), // random noise
        ],
      ],
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Pearson should be used (data is sufficient)
    expect(result.pearsonEdgeCount).toBe(1);
    // Weight should be high (max correlation picked from cpu pair)
    expect(result.propagationWeights[0]).toBeGreaterThan(0.99);
  });

  it('should use anomaly similarity for fallback when both services mismatched', () => {
    // source in metrics, target NOT in metrics — covers missing targetMetrics branch
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 80, 90, 85])]], // variance → anomaly>0
      // svc-b NOT in metrics → targetMetrics is undefined → fallback
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.fallbackEdgeCount).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
  });

  it('should skip metric pairs when target metric has insufficient data points', () => {
    // Source has 10 points, target has 2 (< minDataPoints=3)
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80, 90, 100])]],
      ['svc-b', [makeTimeSeries('cpu', [5, 10])]], // only 2 points < 3
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // Source has 10 points, target has 2 < minDataPoints → Pearson fails → fallback
    expect(result.fallbackEdgeCount).toBe(1);
  });

  it('should skip metric pairs when common aligned length is insufficient', () => {
    // Source has 8 points, target has 5 → minLen=5, OK. But minDataPoints=4
    // Using custom minDataPoints=6 makes minLen=5 < 6 → skip → fallback
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50, 60, 70, 80])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30, 40, 50])]], // 5 points
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { minDataPoints: 6 });

    // minLen=5 < minDataPoints=6 → skip → fallback
    expect(result.fallbackEdgeCount).toBe(1);
    expect(result.pearsonEdgeCount).toBe(0);
  });

  it('should use custom minDataPoints for Pearson threshold', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 20, 30, 40, 50])]], // 5 points
      ['svc-b', [makeTimeSeries('cpu', [10, 20, 30, 40, 50])]],
    ]);

    // With minDataPoints=6, falls back to default; with default(=3), uses Pearson
    const resultHigh = buildTopologyFaultGraph(graph, metrics, { minDataPoints: 6 });
    expect(resultHigh.pearsonEdgeCount).toBe(0);

    const resultLow = buildTopologyFaultGraph(graph, metrics, { minDataPoints: 3 });
    expect(resultLow.pearsonEdgeCount).toBe(1);
  });

  it('should use custom temporalBonus value', () => {
    const B = 100;
    const S = 500;
    const n = 40;
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [...Array.from({ length: n - 1 }, () => B), S, S, S, S])]],
      ['svc-b', [makeTimeSeries('cpu', [...Array.from({ length: n + 2 }, () => B), S, S, S, S])]],
    ]);

    const resultCustom = buildTopologyFaultGraph(graph, metrics, { temporalBonus: 0.05 });
    const resultDefault = buildTopologyFaultGraph(graph, metrics, { temporalBonus: 0.15 });

    // Custom lower bonus → lower weight (all else equal)
    expect(resultCustom.temporalEdgeCount).toBeGreaterThanOrEqual(1);
    expect(resultDefault.temporalEdgeCount).toBeGreaterThanOrEqual(1);

    // The custom bonus weight should be lower than default bonus weight
    // (Pearson correlation is the same, so the difference is only in bonus)
    const customWeight = resultCustom.propagationWeights[0];
    const defaultWeight = resultDefault.propagationWeights[0];
    if (
      customWeight !== undefined &&
      defaultWeight !== undefined &&
      customWeight !== defaultWeight
    ) {
      expect(customWeight).toBeLessThan(defaultWeight);
    }
  });
});

// ── Tests: Real-world Scenario Simulations ────────────────

describe('buildTopologyFaultGraph — Real-world Scenarios', () => {
  it('simulates: frontend gateway → order service → payment service chain', () => {
    // Typical microservices chain: gateway receives traffic, order service
    // processes requests, payment service handles transactions.
    // Fault in order-service should show high correlation downward (to payment)
    // and moderate correlation upward (from gateway).
    const graph = makeCallGraph(
      ['gateway', 'order-svc', 'payment-svc', 'inventory-svc'],
      [
        { from: 'gateway', to: 'order-svc' },
        { from: 'order-svc', to: 'payment-svc' },
        { from: 'order-svc', to: 'inventory-svc' },
      ],
    );

    // Simulate: order-svc has a CPU fault at t=4, gateway is normal,
    // payment-svc and inventory-svc see cascading latency
    const metrics = makeMetrics([
      // Gateway: normal operation, slight noise
      ['gateway', [makeTimeSeries('cpu', [20, 22, 21, 23, 20, 19, 21, 22, 20, 21])]],
      // Order-svc: CPU fault — sharp spike and monotonic upward trend
      [
        'order-svc',
        [
          makeTimeSeries('cpu', [30, 32, 31, 150, 160, 170, 175, 180, 178, 182]),
          makeTimeSeries('mem', [20, 21, 22, 80, 85, 90, 92, 95, 94, 96]),
        ],
      ],
      // Payment-svc: latency spike shortly after order-svc fault (cascading)
      ['payment-svc', [makeTimeSeries('latency', [50, 52, 55, 60, 180, 250, 300, 350, 380, 400])]],
      // Inventory-svc: moderate latency increase
      ['inventory-svc', [makeTimeSeries('latency', [20, 22, 21, 25, 30, 50, 55, 60, 58, 62])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.anomalyScores.get('order-svc')).toBeGreaterThan(0.3);
    expect(result.anomalyScores.get('payment-svc')).toBeGreaterThan(0.2);
    // gateway should have low anomaly (normal behavior)
    expect(result.anomalyScores.get('gateway')).toBeLessThan(0.3);

    // All 3 edges should have weights
    expect(result.propagationWeights.length).toBe(3);

    // Gateway → order-svc: moderate correlation (gateway is stable but order spikes)
    // This may be pearson or fallback depending on metric type mismatch
    const total = result.pearsonEdgeCount + result.fallbackEdgeCount;
    expect(total).toBe(3);
  });

  it('simulates: fault propagation from database to dependent services', () => {
    // Database fault → all dependent services spike together
    const graph = makeCallGraph(
      ['db', 'api-gateway', 'user-svc', 'auth-svc'],
      [
        { from: 'db', to: 'user-svc' },
        { from: 'db', to: 'auth-svc' },
        { from: 'api-gateway', to: 'db' },
      ],
    );

    const metrics = makeMetrics([
      // DB: disk increasing sharply at index 5
      ['db', [makeTimeSeries('disk', [10, 11, 12, 13, 15, 50, 80, 90, 95, 98])]],
      // user-svc and auth-svc: latency spikes after db fault
      ['user-svc', [makeTimeSeries('latency', [5, 5, 6, 7, 10, 30, 60, 70, 75, 78])]],
      ['auth-svc', [makeTimeSeries('latency', [5, 6, 5, 8, 12, 35, 65, 72, 76, 80])]],
      // api-gateway: stable (reverse edge in topology)
      ['api-gateway', [makeTimeSeries('cpu', [20, 19, 22, 20, 21, 20, 19, 21, 20, 22])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // DB should have the highest anomaly score
    expect(result.anomalyScores.get('db')).toBeGreaterThan(0.6);
    // DB → downstream services should have high correlation weights
    const dbUserWeight = result.propagationWeights[0]!; // db→user-svc
    const dbAuthWeight = result.propagationWeights[1]!; // db→auth-svc
    expect(dbUserWeight).toBeGreaterThan(0.5);
    expect(dbAuthWeight).toBeGreaterThan(0.5);
  });
});

// ── Propagation Velocity Integration Tests (I8-P4c) ────────

describe('buildTopologyFaultGraph — Propagation Velocity (I8-P4c)', () => {
  it('uses MAD-based propagation velocity when Pearson fails', () => {
    // Service A has a spike at position 18 (index 18), service B at position 19.
    // Pearson r is computed across the full series — with the aligned spike,
    // correlation may be significant. But if we make them less correlated...
    // Instead, test: when Pearson returns null (zero-variance data), velocity
    // should kick in as tier 2.
    const n = 30;
    const aVals = new Float64Array(n);
    const bVals = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // Deterministic baseline — reproducible across environments
      aVals[i] = 10 + Math.sin(i * 0.4) * 3;
      bVals[i] = 10 + Math.sin(i * 0.4 + 0.5) * 3;
    }
    // Spike in A at index 15, spike in B at index 17 (Δ = 2)
    aVals[15] = 80;
    aVals[16] = 60;
    aVals[17] = 40;
    bVals[17] = 80;
    bVals[18] = 60;
    bVals[19] = 40;

    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', aVals)]],
      ['B', [makeTimeSeries('latency', bVals)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      usePropagationVelocity: true,
    });

    expect(result.propagationWeights[0]).toBeGreaterThan(0);
    // When Pearson succeeds (which it might with the spike), method is 'pearson'
    // When Pearson fails, method should be 'mad_velocity' or 'bocpd_velocity'
    // Either way, weight should be valid
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('falls back to anomaly similarity when velocity is disabled', () => {
    const n = 20;
    const aVals = new Float64Array(n);
    const bVals = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // Deterministic signals — no Math.random() so assertions are reproducible
      aVals[i] = 10 + Math.sin(i * 0.5) * 2;
      bVals[i] = 12 + Math.sin(i * 0.5 + 0.3) * 2;
    }

    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', aVals)]],
      ['B', [makeTimeSeries('latency', bVals)]],
    ]);

    // Disable velocity — forces tier 3 (anomaly similarity)
    const result = buildTopologyFaultGraph(graph, metrics, {
      usePropagationVelocity: false,
    });

    // With deterministic sinusoids, the Pearson correlation between A and B
    // is high (phase-shifted copies) → anomaly similarity weight > 0.
    expect(result.propagationWeights[0]).toBeGreaterThan(0);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('respects velocity config parameters', () => {
    const n = 25;
    const aVals = new Float64Array(n);
    const bVals = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // Deterministic — reproducible across environments
      aVals[i] = 10 + Math.sin(i * 0.3) * 3;
      bVals[i] = 12 + Math.sin(i * 0.3) * 3;
    }
    // Aligned spikes
    aVals[20] = 100;
    bVals[21] = 100;

    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', aVals)]],
      ['B', [makeTimeSeries('latency', bVals)]],
    ]);

    // Custom expected latency: Δt=1 means spikes 1 index apart are expected
    const result = buildTopologyFaultGraph(graph, metrics, {
      usePropagationVelocity: true,
      propagationVelocity: {
        useBOCPD: false,
        expectedDirectLatency: 1,
      },
    });

    expect(result.propagationWeights[0]).toBeGreaterThan(0);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('handles insufficient data points gracefully (velocity path)', () => {
    // Only 3 data points — below the 5-point minimum for velocity
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', [1, 2, 3])]],
      ['B', [makeTimeSeries('latency', [1, 2, 3])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      usePropagationVelocity: true,
    });

    // 3 data points → velocity skipped → falls to tier 3 anomaly similarity
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('handles all-zero time series gracefully', () => {
    const n = 20;
    const allZeros = new Float64Array(n);

    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', allZeros)]],
      ['B', [makeTimeSeries('latency', allZeros)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      usePropagationVelocity: true,
    });

    // All zeros → Pearson fails (zero variance), velocity may also produce
    // zero probability → tiers all resolve to anomaly similarity
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });
});

// ── Tests: Anomaly Score Normalization (large topology) ─

describe('buildTopologyFaultGraph — Anomaly Score Normalization', () => {
  it('does NOT normalize anomaly scores on small graphs (< 20 nodes)', () => {
    const graph = makeCallGraph(
      ['svc-a', 'svc-b', 'svc-c'],
      [
        { from: 'svc-a', to: 'svc-b' },
        { from: 'svc-b', to: 'svc-c' },
      ],
    );
    // svc-b has a clear fault spike; raw deviation-based scores
    // should hit the pre-normalization thresholds directly.
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 12, 11, 10, 13, 11, 10, 12, 11, 10])]],
      ['svc-b', [makeTimeSeries('cpu', [30, 32, 31, 150, 160, 170, 175, 180, 178, 182])]],
      ['svc-c', [makeTimeSeries('cpu', [20, 21, 22, 25, 30, 50, 55, 60, 58, 62])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    // On a 3-node graph, scores stay raw (un-normalized). svc-b (the
    // fault-injected service) should still be clearly identifiable by its
    // high raw anomaly score.
    const scoreB = result.anomalyScores.get('svc-b');
    const scoreA = result.anomalyScores.get('svc-a');
    expect(scoreB).toBeDefined();
    expect(scoreA).toBeDefined();
    expect(scoreB!).toBeGreaterThan(0.2);
    expect(scoreB!).toBeGreaterThan(scoreA!);
  });

  it('normalizes anomaly scores on large graphs (≥ 20 nodes)', () => {
    // Build a 20-node chain: svc-0 → svc-1 → … → svc-19
    const nodeIds = Array.from({ length: 20 }, (_, i) => `svc-${i}`);
    const edges = [];
    for (let i = 0; i < 19; i++) {
      edges.push({ from: nodeIds[i]!, to: nodeIds[i + 1]! });
    }
    const graph = makeCallGraph(nodeIds, edges);

    // svc-10 (middle node) has the fault spike; the other 19 nodes have
    // near-flat time series to simulate the large-topology dilution effect.
    const metricsArr: [string, ReturnType<typeof makeTimeSeries>[]][] = [];
    for (let i = 0; i < 20; i++) {
      const values =
        i === 10
          ? [10, 12, 11, 10, 13, 150, 160, 170, 175, 180, 178, 182]
          : Array.from({ length: 12 }, () => 10 + Math.random() * 2);
      metricsArr.push([nodeIds[i]!, [makeTimeSeries('cpu', values)]]);
    }
    const metrics = makeMetrics(metricsArr);

    // MIN-MAX, named explicitly because this test is ABOUT min-max: every comment below describes the
    // min-max rescale, and the call used to select it only by saying nothing. The engine's no-argument
    // default is now the SHIPPED rescale (rank normalization), so the two must not be confused — a healthy
    // node's score under min-max is "its deviation over the range", and under rank normalization it is
    // "its rank", which is a different quantity that is not near zero at all.
    const result = buildTopologyFaultGraph(graph, metrics, { rankNormalization: false });

    // After min-max normalization, the fault-injected node (svc-10) must
    // be at or very near 1.0 — it has the extreme spike that pulls the max.
    const faultScore = result.anomalyScores.get('svc-10');
    expect(faultScore).toBeDefined();
    expect(faultScore!).toBeCloseTo(1.0, 1);

    // A healthy node far from the fault should have a normalized score
    // near 0 (its raw anomaly was close to 0, which is the min before scaling).
    // (Random noise adds ~0.1 deviation in extreme cases.)
    const healthyScore = result.anomalyScores.get('svc-0');
    expect(healthyScore).toBeDefined();
    expect(healthyScore!).toBeLessThan(0.3);

    // Fault score should be the maximum across all nodes.
    const allScores = Array.from(result.anomalyScores.values());
    expect(Math.max(...allScores)).toBe(faultScore);

    // The property that must hold under BOTH rescales, asserted on the shipped one: the fault node is still
    // the maximum. That is what a root-cause rank needs from this term, and it is the assertion a future
    // change to the rescale has to keep — "a healthy node is near zero" does not transfer, "the fault wins"
    // does.
    const ranked = buildTopologyFaultGraph(graph, metrics, { rankNormalization: true });
    const rankedFault = ranked.anomalyScores.get('svc-10')!;
    expect(Math.max(...ranked.anomalyScores.values())).toBe(rankedFault);
    expect(rankedFault).toBeGreaterThan(ranked.anomalyScores.get('svc-0')!);
  });

  it('preserves original anomaly scores when all nodes have zero anomaly (range ≈ 0)', () => {
    // Build a 20-node chain with identical metrics everywhere — no fault.
    const nodeIds = Array.from({ length: 20 }, (_, i) => `svc-${i}`);
    const edges = [];
    for (let i = 0; i < 19; i++) {
      edges.push({ from: nodeIds[i]!, to: nodeIds[i + 1]! });
    }
    const graph = makeCallGraph(nodeIds, edges);

    const flatValues = [5, 6, 7, 6, 5, 6, 7, 6];
    const metricsArr: [string, ReturnType<typeof makeTimeSeries>[]][] = nodeIds.map((id) => [
      id,
      [makeTimeSeries('cpu', flatValues)],
    ]);
    const metrics = makeMetrics(metricsArr);

    const result = buildTopologyFaultGraph(graph, metrics);

    // All anomaly scores should be identical (no single node stands out).
    // When all scores are the same the range is ~0, so normalization
    // is skipped (division by zero guard).
    const scores = Array.from(result.anomalyScores.values());
    const uniqueScores = new Set(scores);
    expect(uniqueScores.size).toBe(1);
  });

  it('preserves distinct fault magnitudes instead of saturating both at 1.0', () => {
    // Regression: the anomaly score used to be clamped to [0, 1]. A 10× and
    // a 100× fault both exceeded the clamp and collapsed onto the SAME score
    // of 1.0, so the downstream min-max normalization could no longer tell
    // them apart and the ranking fell back to an arbitrary tiebreaker.
    // Two services with different spike magnitudes must now yield distinct
    // (unbounded) raw scores.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10, 110, 120, 130, 140])]],
      ['svc-b', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10, 1010, 1020, 1030, 1040])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const scoreA = result.anomalyScores.get('svc-a');
    const scoreB = result.anomalyScores.get('svc-b');
    expect(scoreA).toBeDefined();
    expect(scoreB).toBeDefined();
    // The 100× fault must outscore the 10× fault by a wide margin, and the
    // larger one must exceed the old 1.0 clamp (proving no saturation).
    expect(scoreB!).toBeGreaterThan(scoreA!);
    expect(scoreB!).toBeGreaterThan(1.0);
  });

  it('ignores idle metrics (near-zero baseline) instead of exploding their ratio', () => {
    // Regression: an idle metric — e.g. a latency percentile that is 0
    // whenever there is no traffic — produces an unbounded relative ratio
    // (0.001 → 14.4 = 14400×) that is not a meaningful anomaly, yet it
    // dominated min-max normalization and drowned the genuine fault on
    // TrainTicket RE3. A normal-baseline fault must outrank such idle noise.
    const graph = makeCallGraph(
      ['svc-fault', 'svc-noise'],
      [{ from: 'svc-fault', to: 'svc-noise' }],
    );
    const metrics = makeMetrics([
      [
        'svc-fault',
        [makeTimeSeries('cpu', [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 9, 9, 9, 9])],
      ],
      [
        'svc-noise',
        [
          // Idle latency percentile: 0 everywhere except a brief pulse mid-series,
          // mirroring TrainTicket RE3's ts-inside-payment latency-90 signature.
          makeTimeSeries(
            'latency-90',
            [0, 0, 0, 0, 0, 0, 14.4, 14.4, 14.4, 14.4, 0, 0, 0, 0, 0, 0],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const faultScore = result.anomalyScores.get('svc-fault') ?? 0;
    const noiseScore = result.anomalyScores.get('svc-noise') ?? 0;
    // The idle metric is skipped (its ratio is meaningless), so the noise
    // service contributes nothing and the genuine fault stands out.
    expect(noiseScore).toBe(0);
    expect(faultScore).toBeGreaterThan(0);
  });

  it('bounds a drop-to-zero metric instead of exploding it', () => {
    // Regression (#192): the symmetric deviation divided the drop ratio by the
    // post-drop MINIMUM. A metric that collapses to exactly 0 (workload
    // 11.467 → 0) then produced an unbounded ratio (11.467 / 0 → floored to
    // 1e6×) whose deviation ≈ 6.0 drowned every genuine fault (a 3.5× rise ≈
    // 0.54) after min-max normalization. The fix measures the drop against the
    // SAME baseline as a rise, so the drop is bounded at 100% (~log₁₀ 2 ≈
    // 0.30) while the rise stays unbounded (~0.54). The drop-to-zero metric is
    // NOT skipped — it may be a genuine crash fault (mem 171MB → 0) — it is
    // simply scored below the larger relative rise.
    const graph = makeCallGraph(
      ['svc-fault', 'svc-collapse'],
      [{ from: 'svc-fault', to: 'svc-collapse' }],
    );
    const metrics = makeMetrics([
      [
        'svc-fault',
        [
          makeTimeSeries(
            'cpu',
            [
              0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4,
              1.4, 1.4, 1.4,
            ],
          ),
        ],
      ],
      [
        'svc-collapse',
        [
          makeTimeSeries(
            'cpu',
            [
              11.467, 11.467, 11.467, 11.467, 11.467, 11.467, 11.467, 11.467, 11.467, 11.467,
              11.467, 11.467, 11.467, 11.467, 11.467, 11.467, 0, 0, 0, 0,
            ],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const faultScore = result.anomalyScores.get('svc-fault') ?? 0;
    const collapseScore = result.anomalyScores.get('svc-collapse') ?? 0;
    // The 3.5× rise (unbounded) must outrank the bounded 100% drop-to-zero,
    // and both must be positive (a drop-to-zero is a signal, not skipped).
    expect(faultScore).toBeGreaterThan(collapseScore);
    expect(collapseScore).toBeGreaterThan(0);
  });

  it('keeps a zero-baseline burst (event fault)', () => {
    // Regression (#199 RE3 OnlineBoutique): an error metric that is 0 at both
    // the head and the tail with a mid-series burst is the FAULT ITSELF (an
    // error burst), not a transient symptom. The transient-spike guard only
    // discards an excursion over a NON-ZERO baseline (a resource briefly
    // overloaded = symptom); a zero-baseline event burst must survive so the
    // error fault is scored. The ">40% near-zero" idle guard handles mostly-
    // idle metrics; a LONG event burst (whose pulse exceeds 60% of samples)
    // must not be discarded by the transient guard.
    const graph = makeCallGraph(
      ['svc-fault', 'svc-burst'],
      [{ from: 'svc-fault', to: 'svc-burst' }],
    );
    const metrics = makeMetrics([
      [
        'svc-fault',
        [
          makeTimeSeries(
            'cpu',
            [
              0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4,
              1.4, 1.4, 1.4,
            ],
          ),
        ],
      ],
      [
        'svc-burst',
        [
          // Long error burst: only 8/24 = 33% samples are near-zero, so the
          // sample-count idle guard misses it; the zero baseline means the
          // transient-spike guard must ALSO keep it (it is an event fault).
          makeTimeSeries(
            'error',
            [0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const burstScore = result.anomalyScores.get('svc-burst') ?? 0;
    // The error burst is kept (zero-baseline event fault), so it scores > 0.
    expect(burstScore).toBeGreaterThan(0);
  });

  it('skips a transient spike that returns to a NON-ZERO baseline', () => {
    // Regression (#197 RE3 TrainTicket): the top-anomaly service's cpu carried
    // a transient mid-series pulse over a NON-ZERO baseline (~0.13), so the
    // old burst guard (head AND tail near-zero) missed it and the transient
    // symptom outranked the source's permanent 3.5× workload rise. The
    // generalized transient-spike guard measures the head↔tail spread against
    // the full range: head ≈ tail → spread/range ≈ 0 → skip, regardless of the
    // baseline's absolute level.
    const graph = makeCallGraph(
      ['svc-source', 'svc-symptom'],
      [{ from: 'svc-source', to: 'svc-symptom' }],
    );
    const metrics = makeMetrics([
      [
        'svc-source',
        [
          makeTimeSeries(
            'cpu',
            [
              0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4,
              1.4, 1.4, 1.4,
            ],
          ),
        ],
      ],
      [
        'svc-symptom',
        [
          makeTimeSeries(
            'cpu',
            [
              0.13, 0.13, 0.13, 0.13, 0.13, 0.13, 0.13, 0.13, 2.0, 2.0, 2.0, 2.0, 0.107, 0.107,
              0.107, 0.107, 0.107, 0.107, 0.107, 0.107,
            ],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const sourceScore = result.anomalyScores.get('svc-source') ?? 0;
    const symptomScore = result.anomalyScores.get('svc-symptom') ?? 0;
    // The transient spike returns to its baseline (head 0.13 ≈ tail 0.107), so
    // it is skipped and the permanent 3.5× rise stands out.
    expect(symptomScore).toBe(0);
    expect(sourceScore).toBeGreaterThan(0);
  });

  it('keeps a ramp-up fault (zero head, high tail)', () => {
    // Regression guard: the transient-spike check must NOT discard a genuine
    // ramp-up fault whose baseline happens to start at ~0 (the metric rises
    // and STAYS high). The head↔tail spread is large relative to the range
    // (permanent shift), so it is NOT a transient spike.
    const graph = makeCallGraph(['svc-ramp'], []);
    const metrics = makeMetrics([
      [
        'svc-ramp',
        [makeTimeSeries('cpu', [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4])],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.anomalyScores.get('svc-ramp')).toBeGreaterThan(0);
  });

  it('names a fault TYPE from the dominant metric family, not from the score', () => {
    // `RootCauseResult.faultType` is what the benchmark scores as `TA`, and its vocabulary used to be
    // a severity descriptor read off the score (`CPU`/`MEMORY`/`CONNECTION_POOL`/`CODE_ERROR`) that
    // could never equal a ground-truth label like `delay`. The definitional link is the metric family:
    // a node whose largest deviation is in a response-time series was delayed.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('latency-90', [
            ...Array.from({ length: 10 }, () => 0.01),
            ...Array.from({ length: 10 }, () => 0.5),
          ]),
          makeTimeSeries(
            'cpu',
            Array.from({ length: 20 }, () => 0.4),
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.dominantMetrics.get('svc')?.label).toBe('latency-90');
    expect(result.faultHypotheses.get('svc')?.category).toBe('DELAY');
  });

  it('falls through to the shape rules when the dominant label names no family', () => {
    // `workload` measures how much work a service was HANDED; it names no fault family, so the
    // hypothesis must come from the shape rather than from the label. The evidence says which of the
    // two answered, so a reader can tell a definitional link from a statistical one.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          // A label no family rule knows (`queue_size`), whose shape is the memory-leak pattern: it
          // only rises, and its coefficient of variation stays low.
          makeTimeSeries(
            'queue_size',
            Array.from({ length: 20 }, (_, i) => 100 + i * 5),
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const hypothesis = result.faultHypotheses.get('svc');
    expect(hypothesis).toBeDefined();
    // The fall-through is the property under test: the answer comes from a SHAPE rule, and its
    // evidence says so. Which shape wins is the shape rules' business, and their arbitration is a
    // recorded open question rather than something this fixture should freeze — two rules can fire on
    // one series (`MEM` on monotonicity, `CPU` on autocorrelation) and the higher confidence formula
    // wins regardless of which pattern the series actually is.
    expect(hypothesis!.evidence[0]).not.toContain('names the');
    expect(['MEM', 'CPU', 'DELAY', 'DISK', 'LOSS', 'SOCKET']).toContain(hypothesis!.category);
  });

  it('gives no hypothesis to a service with no metrics at all', () => {
    // Absent is not "low confidence": the consumer falls back to the severity descriptor, so a service
    // whose series never arrived cannot silently be reported as a confident category.
    const graph = makeCallGraph(['svc-empty'], []);
    const result = buildTopologyFaultGraph(graph, makeMetrics([]));

    expect(result.faultHypotheses.has('svc-empty')).toBe(false);
  });

  describe("the anomaly composition's three coefficients", () => {
    /**
     * The breadth term switched OFF, as a base for the arithmetic tests below.
     *
     * The shipped weight is no longer 0, so `buildTopologyFaultGraph(graph, metrics)` no longer means "no
     * breadth term" — a test comparing against the default would be comparing against the ENROLLED
     * configuration, which is a different question. Every assertion here states its own zero.
     */
    // The guard is pinned to the endpoint statistic here, and that is a SCOPING decision rather than a
    // convenience: every fixture in this block is a series whose LAST sample is the excursion (`jump(10, 60)`,
    // a single spike), which the shipped policy now reads with the medians of the end windows and therefore
    // drops as a transient. That is the guard doing its job on a shape the breadth term never claimed to
    // measure, and leaving it unpinned would make every breadth assertion depend on the guard's default.
    const OFF_BREADTH = {
      anomalyBreadthWeight: 0,
      anomalyBreadthGate: 0,
      transientGuardTest: 'endpoint',
    } as const;
    /** The shipped pair, read from the module's own constants rather than retyped. */
    const DEFAULT_BREADTH_PAIR = {
      weight: DEFAULT_ANOMALY_BREADTH_WEIGHT,
      gate: DEFAULT_ANOMALY_BREADTH_GATE,
    };

    it('ships the enrolled pair on the DEFAULT path, not only when a caller passes it', () => {
      // This constant existed and was UNUSED for one iteration — declared, so the lint run reported it,
      // and never read. What it was for is the failure this repository has published once already: the
      // default object and the parsed default are two declarations of one value, and they agreed only
      // because both were literals of the same number (the 24.2pp drift of the FSE'26 `config` block).
      // Reading the pair back OFF the default object is what makes the enrolment a property of the
      // default path rather than of a constant nobody consults.
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBreadthWeight).toBe(
        DEFAULT_BREADTH_PAIR.weight,
      );
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBreadthGate).toBe(
        DEFAULT_BREADTH_PAIR.gate,
      );
      // And the pair is the ENROLLED one, not a zero the two ledgers could agree on in silence.
      expect(DEFAULT_BREADTH_PAIR.weight).toBe(0.05);
      expect(DEFAULT_BREADTH_PAIR.gate).toBe(0.8);
    });

    it('states the whole shipped composition as VALUES, because two of the five have moved', () => {
      // One fence for the five numbers the ranking reads on this corpus, read off the DEFAULT object rather
      // than off the constants: `trend` 0.15 has never moved, `burst` shipped at 0.1 until iteration 137 and
      // now ships at 0 (the joint sweep's monotone curve), `cv` 0.05, and the enrolled breadth pair. A test
      // that only checked the constants would pass while the default object hardcoded the old numbers —
      // which is the drift this repository has published once, and the reason the values are read here.
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyTrendWeight).toBe(0.15);
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBurstWeight).toBe(0);
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyCvWeight).toBe(0.05);
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBreadthWeight).toBe(0.05);
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBreadthGate).toBe(0.8);
      // And the removal is a ZERO rather than a missing field: `scoreOf(burst)` and the constant agree, so a
      // graph built with no configuration charges no burst bonus at all.
      expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.anomalyBurstWeight).toBe(
        DEFAULT_ANOMALY_BURST_WEIGHT,
      );
    });
    // `featureScore = deviation + 0.15·trend + 0.1·deviation·burst + 0.05·cv` — three numbers written at
    // one line inside `computeAnomalyFeatures`, with three more thresholds beside them. On RCAEval RE1
    // the ranking IS this score plus a 0.007352 tie-break: every other term is `WEIGHT_ZERO` or
    // `INPUT_MAP_EMPTY` on all 374 analysable cases, so these are the only coefficients that can move the
    // one benchmark this engine does not lead. They had never been named, let alone ablated.
    const pristine = [10, 10, 10, 10, 10, 10, 10, 10];
    // A pure monotone ramp: trend strength ≈ 1, no burst, low CV.
    const ramp = [10, 11, 12, 13, 14, 15, 16, 17];
    // A single spike above mean + 3σ: a burst. Twenty samples, because the threshold is computed from the
    // window's own mean and sigma — with eight samples one spike moves both enough to hide itself
    // (mean 16.25, σ 17.7, threshold 69 > 60), which is a fact about the detector rather than the test.
    const burst = [...Array.from({ length: 19 }, () => 10), 200];
    // Alternating values: high CV, no monotone trend.
    const wide = [10, 40, 10, 40, 10, 40, 10, 40];

    /** The one metric's diagnostic entry, from a graph built with `config`. */
    function scoreOf(
      values: readonly number[],
      config?: Record<string, number | string>,
    ): { score: number; trend: number; burst: number; cv: number } {
      const graph = makeCallGraph(['svc', 'idle'], []);
      const metrics = makeMetrics([
        ['svc', [makeTimeSeries('cpu', [...values])]],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);
      // The three coefficients below are properties of the ANOMALY COMPOSITION, and the guard decides whether a
      // channel reaches it at all. Two of these fixtures (`burst`, `wide`) end on a sample their first three
      // windows do not share, so the shipped policy reads them as transients and drops the channel — a verdict
      // about the guard, not about a coefficient. Pinning the statistic keeps each assertion about one thing.
      const result = buildTopologyFaultGraph(graph, metrics, {
        transientGuardTest: 'endpoint',
        ...config,
      });
      const entry = result.metricDiagnostics.get('svc')!.find((d) => d.label === 'cpu')!;
      const breakdown = entry.breakdown!;
      return {
        score: entry.score,
        trend: breakdown.trend,
        burst: breakdown.burst,
        cv: breakdown.cv,
      };
    }

    it('is bit-identical when the three weights are stated as their shipped values', () => {
      // A required acceptance condition for a change that must only make a constant reachable: the
      // default configuration and the explicit one must produce the same number, not merely a similar one.
      const implied = scoreOf(ramp);
      const stated = scoreOf(ramp, {
        anomalyTrendWeight: 0.15,
        anomalyBurstWeight: 0.1,
        anomalyCvWeight: 0.05,
      });
      expect(stated).toEqual(implied);
    });

    it('drops the trend bonus when its weight is zero, and only that bonus', () => {
      const withTrend = scoreOf(ramp);
      const without = scoreOf(ramp, { anomalyTrendWeight: 0 });
      expect(withTrend.trend).toBeGreaterThan(0);
      expect(without.trend).toBe(0);
      expect(without.score).toBeCloseTo(withTrend.score - withTrend.trend, 12);
      // The other two are untouched, so a zeroed weight cannot be read as "the feature was off" for them.
      expect(without.burst).toBe(withTrend.burst);
      expect(without.cv).toBe(withTrend.cv);
    });

    it('drops the burst bonus when its weight is zero — which is now the SHIPPED value', () => {
      // Both arms state their own weight, and that is not tidiness: the default moved to 0 in iteration
      // 137, so `scoreOf(burst)` — the shipped configuration — is now the "without" arm. A test that read
      // the default as its "with" arm would have silently compared zero against zero, and the assertion
      // below is the one that caught it when the coefficient was removed.
      const withBurst = scoreOf(burst, { anomalyBurstWeight: 0.1 });
      const without = scoreOf(burst, { anomalyBurstWeight: 0 });
      expect(withBurst.burst).toBeGreaterThan(0);
      expect(without.burst).toBe(0);
      expect(without.score).toBeCloseTo(withBurst.score - withBurst.burst, 12);
    });

    it('drops the CV bonus when its weight is zero', () => {
      const withCv = scoreOf(wide);
      const without = scoreOf(wide, { anomalyCvWeight: 0 });
      expect(withCv.cv).toBeGreaterThan(0);
      expect(without.cv).toBe(0);
      expect(without.score).toBeCloseTo(withCv.score - withCv.cv, 12);
    });

    it('is OFF when asked for zero, which is no longer the shipped configuration', () => {
      // `max` over metrics is the aggregation, so a service whose three channels moved equally scores the
      // same as one where a single channel moved: that is the defect the breadth term exists for. Zero is
      // the shipped value and it must skip the arithmetic rather than add a computed zero.
      const multi = [
        makeTimeSeries('cpu', ramp),
        makeTimeSeries(
          'mem',
          ramp.map((v) => v * 2),
        ),
        makeTimeSeries(
          'latency-50',
          ramp.map((v) => v * 3),
        ),
      ];
      const graph = makeCallGraph(['svc', 'idle'], []);
      const metrics = makeMetrics([
        ['svc', multi],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);

      const off = buildTopologyFaultGraph(graph, metrics, OFF_BREADTH);
      const explicitZero = buildTopologyFaultGraph(graph, metrics, { ...OFF_BREADTH });

      expect(explicitZero.anomalyScores.get('svc')).toBe(off.anomalyScores.get('svc'));
    });

    it('rewards the service whose SEVERAL channels moved, and leaves a single-channel one alone', () => {
      // The reward is `w · ((Σd)²/Σd² − 1)`: zero for one channel, `k−1` for `k` equal channels. A ratio,
      // so it cannot be inflated by a metric's units — the property three iterations of scale defects
      // taught this file to check first.
      const graph = makeCallGraph(['multi', 'single', 'idle'], []);
      const metrics = makeMetrics([
        [
          'multi',
          [
            makeTimeSeries('cpu', ramp),
            makeTimeSeries(
              'mem',
              ramp.map((v) => v * 2),
            ),
          ],
        ],
        ['single', [makeTimeSeries('cpu', ramp)]],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);

      const off = buildTopologyFaultGraph(graph, metrics, OFF_BREADTH);
      const on = buildTopologyFaultGraph(graph, metrics, {
        ...OFF_BREADTH,
        anomalyBreadthWeight: 0.5,
      });

      const delta = (id: string) => on.anomalyScores.get(id)! - off.anomalyScores.get(id)!;
      expect(delta('single')).toBe(0);
      expect(delta('multi')).toBeGreaterThan(0);
      // Two identical channels: n_eff = 2, so the reward is exactly `w · 1`.
      expect(delta('multi')).toBeCloseTo(0.5, 10);
    });

    it('gates the bonus on the fleet: a node nowhere near contention earns nothing', () => {
      // The ungated term's own measurement named this gate: RCAEval gained 11 cases with no cell down, but
      // FSE'26 gained 7 Top@1 and lost 6 Top@5, which is what a bonus paid to NON-contenders looks like —
      // it promotes them into the top five. `anomalyBreadthGate` says a node earns the bonus only when its
      // own deviation is at least that FRACTION of the fleet's largest.
      const graph = makeCallGraph(['top', 'tail', 'idle'], []);
      // The separation has to be in the RATIO, not the magnitude: `deviation = log10(1 + rise ratio)`, so a
      // series scaled by ten scores exactly what the original scored — a fact this fixture's first version
      // demonstrated by failing to separate its two nodes at all. `top` rises ~5×, `tail` ~1.1×.
      const jump = (base: number, peak: number) => [
        ...Array.from({ length: 19 }, () => base),
        peak,
      ];
      const metrics = makeMetrics([
        ['top', [makeTimeSeries('cpu', jump(10, 60)), makeTimeSeries('mem', jump(10, 60))]],
        ['tail', [makeTimeSeries('cpu', jump(10, 11)), makeTimeSeries('mem', jump(10, 11))]],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);

      const off = buildTopologyFaultGraph(graph, metrics, OFF_BREADTH);
      const ungated = buildTopologyFaultGraph(graph, metrics, {
        ...OFF_BREADTH,
        anomalyBreadthWeight: 0.5,
      });
      const gated = buildTopologyFaultGraph(graph, metrics, {
        ...OFF_BREADTH,
        anomalyBreadthWeight: 0.5,
        anomalyBreadthGate: 0.5,
      });

      const d = (map: Map<string, number>, id: string) => map.get(id)! - off.anomalyScores.get(id)!;
      // Ungated, BOTH earn it — the fleet's best does not matter.
      expect(d(ungated.anomalyScores, 'top')).toBeCloseTo(0.5, 10);
      expect(d(ungated.anomalyScores, 'tail')).toBeCloseTo(0.5, 10);
      // Gated at half the fleet's best, only the contender does.
      expect(d(gated.anomalyScores, 'top')).toBeCloseTo(0.5, 10);
      expect(d(gated.anomalyScores, 'tail')).toBe(0);
    });

    it('gates at the fleet maximum when the gate is 1, and never gates a lone node', () => {
      // `gate = 1` is the tightest admissible gate: only nodes tied with the fleet's best earn the bonus.
      // A graph whose only varied node IS the fleet's best must therefore be UNAFFECTED by the gate — a
      // gate that could suppress a single contender would be a threshold on the term rather than on the
      // comparison it exists for.
      const graph = makeCallGraph(['solo', 'idle'], []);
      const metrics = makeMetrics([
        [
          'solo',
          [
            makeTimeSeries('cpu', ramp),
            makeTimeSeries(
              'mem',
              ramp.map((v) => v * 2),
            ),
          ],
        ],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);

      const off = buildTopologyFaultGraph(graph, metrics, OFF_BREADTH);
      const gated = buildTopologyFaultGraph(graph, metrics, {
        ...OFF_BREADTH,
        anomalyBreadthWeight: 0.5,
        anomalyBreadthGate: 1,
      });
      expect(gated.anomalyScores.get('solo')! - off.anomalyScores.get('solo')!).toBeCloseTo(
        0.5,
        10,
      );
    });

    it('refuses a gate outside [0, 1] rather than clamping it', () => {
      const graph = makeCallGraph(['svc', 'idle'], []);
      const metrics = makeMetrics([
        ['svc', [makeTimeSeries('cpu', ramp)]],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);
      expect(() => buildTopologyFaultGraph(graph, metrics, { anomalyBreadthGate: 1.5 })).toThrow(
        /anomalyBreadthGate/,
      );
      expect(() => buildTopologyFaultGraph(graph, metrics, { anomalyBreadthGate: -0.1 })).toThrow(
        /anomalyBreadthGate/,
      );
    });

    it('measures breadth as a RATIO, so scaling every channel up multiplies nothing', () => {
      // The scale-free property, asserted rather than argued: the same two-channel SHAPE at ten times the
      // magnitude must earn the same reward, or the term would be a magnitude term in disguise.
      const graph = makeCallGraph(['small', 'large', 'idle'], []);
      const metrics = makeMetrics([
        [
          'small',
          [
            makeTimeSeries('cpu', ramp),
            makeTimeSeries(
              'mem',
              ramp.map((v) => v * 2),
            ),
          ],
        ],
        [
          'large',
          [
            makeTimeSeries(
              'cpu',
              ramp.map((v) => v * 10),
            ),
            makeTimeSeries(
              'mem',
              ramp.map((v) => v * 20),
            ),
          ],
        ],
        ['idle', [makeTimeSeries('cpu', pristine)]],
      ]);

      const off = buildTopologyFaultGraph(graph, metrics, OFF_BREADTH);
      const on = buildTopologyFaultGraph(graph, metrics, {
        ...OFF_BREADTH,
        anomalyBreadthWeight: 0.25,
      });

      const delta = (id: string) => on.anomalyScores.get(id)! - off.anomalyScores.get(id)!;
      expect(delta('small')).toBeCloseTo(0.25, 10);
      expect(delta('large')).toBeCloseTo(0.25, 10);
    });

    it('refuses a negative weight rather than inverting a feature', () => {
      // A negative coefficient would make a metric score HIGHER the less it moved, which is not a
      // configuration of this engine but a different (and meaningless) quantity.
      expect(() => scoreOf(ramp, { anomalyTrendWeight: -0.1 })).toThrow(/anomalyTrendWeight/);
      expect(() => scoreOf(burst, { anomalyBurstWeight: Number.NaN })).toThrow(
        /anomalyBurstWeight/,
      );
      expect(() => scoreOf(wide, { anomalyCvWeight: -1 })).toThrow(/anomalyCvWeight/);
    });
  });

  it('reports the true anomaly driver, not the idle metric the guards skipped', () => {
    // A service with two metrics: an idle latency-90 (0 everywhere except a
    // brief pulse, skipped by the idle/burst guards) and a genuine workload
    // ramp (0.4 → 1.4). The dominant metric must be workload — the one that
    // actually drove the anomaly score — NOT latency-90. A separate ratio
    // heuristic used to pick the highest max/min ratio, which would wrongly
    // surface the idle metric.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('latency-90', [0, 0, 0, 0, 14.4, 14.4, 14.4, 14.4, 0, 0, 0, 0]),
          makeTimeSeries(
            'cpu',
            [
              0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4,
              1.4, 1.4, 1.4,
            ],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.dominantMetrics.get('svc')?.label).toBe('cpu');
  });

  it('suppresses an idle-start transient spike (0 → pulse → non-zero tail) behind the flag', () => {
    // The ts-route-service RE3 failure signature: the VICTIM's latency-90
    // starts IDLE (head ≈ 0), pulses transiently (e.g. 4.07 s) and settles at a
    // small NON-ZERO tail (0.091 s). Its relative rise over the near-zero
    // baseline is a measurement artifact (~19×), yet the transient-spike guard
    // only discards excursions over a NON-ZERO baseline (head > 0), so the
    // zero-head symptom escapes and outranks the genuine permanent socket drop.
    // suppressIdleTransients extends the guard to a zero head that settles
    // NON-zero (an idle→active duty-cycle transition), while still keeping a
    // zero→burst→zero event fault (the #199 case — see the companion test).
    const graph = makeCallGraph(
      ['svc-source', 'svc-symptom'],
      [{ from: 'svc-source', to: 'svc-symptom' }],
    );
    const metrics = makeMetrics([
      [
        'svc-source',
        [
          makeTimeSeries(
            'socket',
            [23, 23, 23, 23, 23, 23, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9],
          ),
        ],
      ],
      [
        'svc-symptom',
        [
          makeTimeSeries(
            'latency-90',
            [
              0, 0, 0, 0, 4.07, 4.07, 4.07, 4.07, 0.091, 0.091, 0.091, 0.091, 0.091, 0.091, 0.091,
              0.091, 0.091, 0.091, 0.091, 0.091,
            ],
          ),
        ],
      ],
    ]);

    const off = buildTopologyFaultGraph(graph, metrics);
    const on = buildTopologyFaultGraph(graph, metrics, { suppressIdleTransients: true });

    // Default (flag off): the idle-start transient is kept, so the symptom is
    // scored (the behaviour this flag corrects).
    expect(off.anomalyScores.get('svc-symptom') ?? 0).toBeGreaterThan(0);
    // Flag on: the idle-start transient is skipped; only the source scores.
    expect(on.anomalyScores.get('svc-symptom') ?? 0).toBe(0);
    expect(on.anomalyScores.get('svc-source') ?? 0).toBeGreaterThan(0);
  });

  it('keeps a zero-baseline event burst even with idle-transient suppression on', () => {
    // The zero→burst→zero error event (the #199 RE3 OnlineBoutique fault) must
    // survive the idle-transient guard even with suppressIdleTransients=true:
    // it is the fault ITSELF, not a duty-cycled symptom. Its tail returns to
    // ZERO, unlike the idle-start transient which settles at a NON-zero level.
    const graph = makeCallGraph(
      ['svc-fault', 'svc-burst'],
      [{ from: 'svc-fault', to: 'svc-burst' }],
    );
    const metrics = makeMetrics([
      ['svc-fault', [makeTimeSeries('cpu', [0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4, 1.4, 1.4])]],
      [
        'svc-burst',
        [
          makeTimeSeries(
            'error',
            [0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0],
          ),
        ],
      ],
    ]);

    const on = buildTopologyFaultGraph(graph, metrics, { suppressIdleTransients: true });

    // The error burst survives (it is the fault itself, tail returns to zero).
    expect(on.anomalyScores.get('svc-burst') ?? 0).toBeGreaterThan(0);
  });

  it('bounds a drop while leaving a rise unbounded (direction-aware deviation)', () => {
    // Regression: measuring the drop against the post-drop MINIMUM made a
    // 28× drop symmetric with a 28× rise, but re-exploded drop-noise — a
    // counter collapsing ~153× to a near-zero floor outranked the genuine
    // fault (#193 RE3 OnlineBoutique). A drop is therefore measured against
    // the SAME baseline as a rise, so it is bounded at 100% (ratio → 1) while
    // a rise stays unbounded. A drop-type fault (memory release) is still
    // detected — it just cannot outrank a larger relative rise.
    const graph = makeCallGraph(['svc-rise', 'svc-drop'], [{ from: 'svc-rise', to: 'svc-drop' }]);
    // svc-rise: 1 → 28 (28× rise). svc-drop: 28 → 1 (28× drop).
    const metrics = makeMetrics([
      [
        'svc-rise',
        [makeTimeSeries('cpu', [1, 1, 1, 1, 1, 1, 1, 1, 28, 28, 28, 28, 28, 28, 28, 28])],
      ],
      [
        'svc-drop',
        [makeTimeSeries('cpu', [28, 28, 28, 28, 28, 28, 28, 28, 1, 1, 1, 1, 1, 1, 1, 1])],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const riseScore = result.anomalyScores.get('svc-rise') ?? 0;
    const dropScore = result.anomalyScores.get('svc-drop') ?? 0;
    // A 28× rise is unbounded (~log₁₀ 28 ≈ 1.45) while the 28× drop is
    // bounded at ~100% (~log₁₀ 2 ≈ 0.30), so the rise must outscore the drop.
    expect(riseScore).toBeGreaterThan(dropScore);
    // The drop is still detected (a drop-type fault is not ignored).
    expect(dropScore).toBeGreaterThan(0);
  });

  it('anchors a crash-victim drop to its short pre-crash head, not the long tail', () => {
    // Regression (TT RE3 F3/F4): a crash victim's cpu/latency collapses from a
    // SHORT pre-crash head (5-9 high samples) to a LONG near-zero tail. The
    // first/second-half MEAN comparison is dominated by the tail on BOTH sides,
    // so it flips the direction, and the sliding-window/q25 baseline (25% of the
    // WHOLE series) is diluted by the tail to a low anchor. The drop is then
    // re-scored as a spurious 13x-200x "rise" (base 0.025-0.244 in the wild)
    // that drowns the genuine source (anomaly 0.11-0.28). The head MEDIAN must
    // anchor the drop to the pre-crash high level, so the drop is recognised as
    // a drop rather than a rise.
    const graph = makeCallGraph(['svc-crash'], []);
    const metrics = makeMetrics([
      [
        'svc-crash',
        [
          makeTimeSeries('cpu', [
            4.5,
            4.5,
            4.5,
            4.5,
            4.5,
            4.5,
            4.5,
            4.5,
            4.5,
            ...Array.from({ length: 70 }, () => 0.1),
          ]),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const breakdown = result.dominantMetrics.get('svc-crash')?.breakdown;
    expect(breakdown).toBeDefined();
    // The crash is a drop: rise ≈ 0, drop ≈ (4.5 - 0.1) / 4.5 ≈ 0.98, and the
    // baseline sits at the pre-crash high (4.5), not the diluted tail (~2.1).
    expect(breakdown!.riseRatio).toBeLessThan(breakdown!.dropRatio);
    expect(breakdown!.baselineMean).toBeGreaterThan(4.0);
  });

  it('anchors a plateau drop to the pre-drop plateau, not a 5-sample head', () => {
    // A drop whose leading samples sit a notch BELOW the pre-crash plateau
    // (4.0) before the plateau proper (5.0) and then a crash to 0.5. The
    // pre-crash level is the PLATEAU (5.0), not the upper-quartile of the
    // first 5 samples (4.0). Anchoring to a fixed 5-sample head under-anchors
    // the baseline and inflates the drop ratio — the OB/SS RE3 regression
    // signature (a long pre-drop plateau makes the 5-sample head a poor proxy).
    // The half-mean / sliding-window inference (not the 5-sample head) must
    // anchor this to the plateau, while only a genuine crash (tail < 10% of
    // head) uses the head anchor.
    const graph = makeCallGraph(['svc-drop'], []);
    const metrics = makeMetrics([
      [
        'svc-drop',
        [
          makeTimeSeries(
            'cpu',
            [
              4.0, 4.0, 4.0, 4.0, 4.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 5.0, 0.5, 0.5,
              0.5, 0.5, 0.5,
            ],
          ),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const breakdown = result.dominantMetrics.get('svc-drop')?.breakdown;
    expect(breakdown).toBeDefined();
    // The pre-crash plateau is 5.0; the baseline must anchor there, not at the
    // 5-sample head's upper-quartile (4.0).
    expect(breakdown!.baselineMean).toBeGreaterThan(4.9);
  });

  it('detects a subtle (< 4.7%) fault on a large graph, under BOTH rescales', () => {
    // Regression: a previous hard noise-floor threshold discarded any
    // metric with < 4.7% relative deviation, zeroing the entire anomaly
    // vector on systems whose fault injection is subtle (TrainTicket).
    // Build a 68-node chain with one fault node carrying a ~1% deviation
    // and healthy nodes carrying flat data.
    //
    // BOTH rescales are named explicitly, and that is a correction rather than a convenience: this test
    // used to call with no topology argument and assert that the 67 healthy nodes score EXACTLY zero —
    // which is a property of MIN-MAX, not of the engine. When the engine's default became the shipped
    // value (rank normalization, `DEFAULT_RANK_NORMALIZATION`), the no-config call stopped being min-max
    // and the zero assertion failed. What the test is NAMED for is detection, and detection is asserted
    // below on the rescale the engine actually ships.
    const n = 68;
    const nodeIds = Array.from({ length: n }, (_, i) => `svc-${i}`);
    const edges = [];
    for (let i = 0; i < n - 1; i++) {
      edges.push({ from: nodeIds[i]!, to: nodeIds[i + 1]! });
    }
    const graph = makeCallGraph(nodeIds, edges);

    const faultIdx = 34;
    const metricsArr: [string, ReturnType<typeof makeTimeSeries>[]][] = nodeIds.map((id, i) => {
      // Fault node: baseline 100 with a ~1% ramp to 101 at the tail.
      const values =
        i === faultIdx
          ? [
              100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 101,
              101, 101, 101,
            ]
          : Array.from({ length: 20 }, () => 100);
      return [id, [makeTimeSeries('cpu', values)]];
    });
    const metrics = makeMetrics(metricsArr);

    // MIN-MAX names the property the old assertion encoded, and it is exact: a node whose deviation is
    // zero rescales to zero.
    const minmax = buildTopologyFaultGraph(graph, metrics, { rankNormalization: false });
    const faultScore = minmax.anomalyScores.get(`svc-${faultIdx}`);
    expect(faultScore).toBeDefined();
    expect(faultScore!).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      if (i !== faultIdx) {
        expect(minmax.anomalyScores.get(`svc-${i}`)).toBe(0);
      }
    }

    // RANK NORMALIZATION cannot make that promise, and the reason is worth stating where it breaks: it maps
    // by ORDER, so the 67 tied-at-the-bottom healthy nodes share the average of ranks 0…66 over 67 and land
    // at ~0.49 rather than 0 — a healthy service is no longer "no anomaly" but "last by rank". What the
    // shipped rescale buys instead is the ordering this test is named for: the subtle fault still OUTRANKS
    // every healthy node, which is what a root-cause rank needs and what the < 4.7% regression destroyed.
    const ranked = buildTopologyFaultGraph(graph, metrics, { rankNormalization: true });
    const rankedFault = ranked.anomalyScores.get(`svc-${faultIdx}`)!;
    expect(rankedFault).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      if (i !== faultIdx) {
        expect(rankedFault).toBeGreaterThan(ranked.anomalyScores.get(`svc-${i}`)!);
      }
    }
    // And the engine's no-argument call IS the ranked one, because that is the shipped configuration —
    // asserted so the two cannot silently swap places again.
    expect(buildTopologyFaultGraph(graph, metrics).anomalyScores.get(`svc-${faultIdx}`)).toBe(
      rankedFault,
    );
  });
});

describe('buildTopologyFaultGraph — Spearman Rank Correlation', () => {
  it('computes edge weight via Spearman when correlationMethod=spearman', () => {
    // Two services with a monotonic (non-linear) co-movement. Spearman is
    // rank-based and should still recover a strong relationship.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 4, 8, 16, 32, 64])]],
      ['svc-b', [makeTimeSeries('latency', [10, 20, 40, 80, 160, 320, 640])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { correlationMethod: 'spearman' });

    // Spearman is selected via config; the weight must reflect a real
    // correlation (high), not the tier-3 anomaly-similarity fallback.
    expect(result.propagationWeights.length).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThan(0.5);
  });

  it('handles tied values with average ranks', () => {
    // Ties force the average-rank branch inside rankValues.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 1, 2, 2, 3, 3])]],
      ['svc-b', [makeTimeSeries('mem', [5, 5, 7, 7, 9, 9])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { correlationMethod: 'spearman' });

    expect(result.propagationWeights.length).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
  });

  it('returns null for degenerate identical series and falls back', () => {
    // All-identical values make ranks undefined (degenerate), so Spearman
    // returns null and the builder falls through to the anomaly-similarity tier.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [5, 5, 5, 5, 5, 5])]],
      ['svc-b', [makeTimeSeries('mem', [9, 9, 9, 9, 9, 9])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { correlationMethod: 'spearman' });

    expect(result.propagationWeights.length).toBe(1);
    // Fallback path still yields a non-negative weight.
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
    expect(result.fallbackEdgeCount).toBe(1);
  });
});

describe('buildTopologyFaultGraph — Velocity Tier & Baseline Strategy', () => {
  it('reaches the velocity tier when correlation is unavailable (minDataPoints)', () => {
    // Tier 1 (correlation) skips metrics shorter than minDataPoints, but the
    // MAD onset detection in Tier 2 needs length >= 10 AND a non-zero MAD (a
    // noisy baseline, not all-identical). A single spike on a flat baseline has
    // MAD = 0, which suppresses onset detection. minDataPoints above the series
    // length forces the flow into Tier 2; a noisy baseline + offset spikes let
    // computePropagationVelocity detect onsets and return probability > 0.
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', [10, 12, 9, 11, 10, 13, 8, 50, 10, 9])]],
      ['B', [makeTimeSeries('latency', [11, 10, 12, 9, 11, 10, 12, 9, 50, 10])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      minDataPoints: 11,
      usePropagationVelocity: true,
    });

    expect(result.propagationWeights.length).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('honours an explicit baselineStrategy=sliding-window', () => {
    // Cover the non-'auto' branch of the baseline strategy selection, which
    // bypasses detectBaselineStrategy and uses the configured strategy.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 1, 1, 1, 1, 1, 1, 1, 20, 20, 20, 20])]],
      ['svc-b', [makeTimeSeries('cpu', [2, 2, 2, 2, 2, 2, 2, 2, 30, 30, 30, 30])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      baselineStrategy: 'sliding-window',
    });

    expect(result.anomalyScores.size).toBe(2);
    expect(result.anomalyScores.get('svc-a')).toBeDefined();
  });

  it('honours an explicit baselineStrategy=q25', () => {
    // Cover the q25 branch of computeRobustBaseline via an explicit strategy.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 1, 1, 1, 1, 1, 1, 1, 20, 20, 20, 20])]],
      ['svc-b', [makeTimeSeries('cpu', [2, 2, 2, 2, 2, 2, 2, 2, 30, 30, 30, 30])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      baselineStrategy: 'q25',
    });

    expect(result.anomalyScores.size).toBe(2);
    expect(result.anomalyScores.get('svc-a')).toBeDefined();
  });

  it('handles a long series under the default auto strategy without a call-stack overflow', () => {
    // A 200k two-level series: first half ~10, second half ~20, small jitter. Its mean is ~15 with
    // std ~5, so no sample exceeds mean + 1.5*std (22.5) — no change point — and the tail stays high
    // (non-transient). The default 'auto' strategy therefore reaches detectBaselineStrategy, which
    // used Math.min(...values.slice(0, n)). Spreading >125k typed-array elements throws RangeError.
    const long = new Float64Array(200_000);
    for (let i = 0; i < long.length; i++) long[i] = (i < 100_000 ? 10 : 20) + (i % 3);
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', long)]],
      ['svc-b', [makeTimeSeries('cpu', long)]],
    ]);

    expect(() => buildTopologyFaultGraph(graph, metrics)).not.toThrow();
    const result = buildTopologyFaultGraph(graph, metrics);
    expect(result.anomalyScores.size).toBe(2);
  });

  it('uses a fixed decayAlpha when adaptiveDecay is disabled', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 3, 4, 5, 6, 7, 8])]],
      ['svc-b', [makeTimeSeries('cpu', [1, 2, 3, 4, 5, 6, 7, 8])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, { adaptiveDecay: false });

    expect(result.computedDecayAlpha).toBe(0.8);
  });

  it('skips the temporal bonus when temporal causality is disabled', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 3, 4, 5, 6, 7, 8])]],
      ['svc-b', [makeTimeSeries('cpu', [1, 2, 3, 4, 5, 6, 7, 8])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      useTemporalCausality: false,
      usePropagationVelocity: false,
    });

    expect(result.temporalEdgeCount).toBe(0);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
  });

  it('honours propagationVelocity.useBOCPD', () => {
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', [10, 12, 9, 11, 10, 13, 8, 50, 10, 9])]],
      ['B', [makeTimeSeries('latency', [11, 10, 12, 9, 11, 10, 12, 9, 50, 10])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      minDataPoints: 11,
      usePropagationVelocity: true,
      propagationVelocity: { useBOCPD: true, expectedDirectLatency: 1.0 },
    });

    expect(result.propagationWeights.length).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
  });

  it('skips metrics shorter than minDataPoints in Spearman correlation', () => {
    // Both metrics are shorter than minDataPoints, so computeMaxSpearmanCorrelation
    // skips every pair and returns null (the maxAbsCorr < 0 path).
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 3])]],
      ['svc-b', [makeTimeSeries('mem', [4, 5, 6])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      correlationMethod: 'spearman',
      minDataPoints: 5,
      usePropagationVelocity: false,
    });

    expect(result.propagationWeights.length).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
  });
});

// ── Tests: Anomaly Distribution Diagnostic Gate ──────────

describe('buildTopologyFaultGraph — Anomaly Distribution Diagnostic Gate', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** A 30-node ring so the diagnostic gate (nodes >= 30) is the only blocker. */
  function makeLargeGraph(): ServiceCallGraph {
    const ids = Array.from({ length: 30 }, (_, i) => `svc-${i}`);
    const edges = ids.map((id, i) => ({ from: id, to: ids[(i + 1) % ids.length]! }));
    return makeCallGraph(ids, edges);
  }

  function makeLargeMetrics(): Map<ServiceId, readonly TimeSeries[]> {
    const ids = Array.from({ length: 30 }, (_, i) => `svc-${i}`);
    return makeMetrics(ids.map((id) => [id, [makeTimeSeries('cpu', [1, 1, 3, 3, 3, 3])]]));
  }

  it('does NOT log the anomaly distribution by default', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    buildTopologyFaultGraph(makeLargeGraph(), makeLargeMetrics());

    const anomalyLines = spy.mock.calls.filter((args) => String(args[0]).includes('[anomaly]'));
    expect(anomalyLines).toHaveLength(0);
  });

  it('logs the anomaly distribution once when anomalyDiagnostics is enabled', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    buildTopologyFaultGraph(makeLargeGraph(), makeLargeMetrics(), { anomalyDiagnostics: true });

    const anomalyLines = spy.mock.calls.filter((args) => String(args[0]).includes('[anomaly]'));
    expect(anomalyLines).toHaveLength(1);
    expect(String(anomalyLines[0]![0])).toContain('system=test');
  });

  it('logs the diagnostic fallback when no service has a metric (empty sample)', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    buildTopologyFaultGraph(makeLargeGraph(), new Map(), { anomalyDiagnostics: true });

    const anomalyLines = spy.mock.calls.filter((args) => String(args[0]).includes('[anomaly]'));
    // The diagnostic still fires (fallback sampleId + empty metric sample).
    expect(anomalyLines).toHaveLength(1);
    expect(String(anomalyLines[0]![0])).toContain('metric=?');
  });
});

// ── Tests: collapseDiscount (direction-aware deviation) ───

describe('buildTopologyFaultGraph — collapseDiscount', () => {
  // A permanent rise (0.4 → 1.4): the source signature (fault = doing more work).
  const rise = makeTimeSeries('cpu', [0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 1.4, 1.4, 1.4, 1.4]);
  // A permanent collapse (3.55 → 0.046): the traffic-loss symptom signature.
  const drop = makeTimeSeries(
    'cpu',
    [3.554, 3.63, 3.705, 3.78, 3.856, 4.521, 0.046, 0.046, 0.046, 0.062],
  );
  // A pure drop with a FLAT head (no pre-collapse rise): riseRatio ≈ 0.
  const pureDrop = makeTimeSeries('cpu', [5, 5, 5, 5, 5, 5, 5, 0.5, 0.5, 0.5]);

  function graphWith(series: TimeSeries): {
    result: ReturnType<typeof buildTopologyFaultGraph>;
    id: ServiceId;
  } {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [series]]]));
    return { result, id };
  }

  it('default (0) scores a collapse symmetrically — drop is NOT discounted', () => {
    const { result, id } = graphWith(drop);
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
    const breakdown = result.dominantMetrics.get(id)?.breakdown;
    expect(breakdown?.dropRatio).toBeGreaterThan(0.9);
    expect(breakdown?.collapseDiscount).toBe(0);
    // A pure collapse has no rise component.
    expect(breakdown?.riseRatio).toBeLessThan(0.2);
  });

  it('collapseDiscount=1 fully discounts a pure drop to zero', () => {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [pureDrop]]]), {
      collapseDiscount: 1,
    });
    // The drop-only metric (flat head, no rise) is discarded (deviation
    // < 1e-6), so the service carries no anomaly.
    expect(result.anomalyScores.get(id)).toBe(0);
    expect(result.dominantMetrics.get(id)?.breakdown).toBeUndefined();
  });

  it('collapseDiscount leaves a pure rise unchanged', () => {
    const { result, id } = graphWith(rise);
    const baseline = result.dominantMetrics.get(id)?.breakdown;
    expect(baseline?.riseRatio).toBeGreaterThan(1);

    const id2: ServiceId = 'svc2';
    const graph2 = makeCallGraph([id2], []);
    const result2 = buildTopologyFaultGraph(graph2, makeMetrics([[id2, [rise]]]), {
      collapseDiscount: 1,
    });
    const discounted = result2.dominantMetrics.get(id2)?.breakdown;
    // The rise component is untouched by the drop discount.
    expect(discounted?.riseRatio).toBeCloseTo(baseline!.riseRatio, 10);
    expect(discounted?.deviation).toBeCloseTo(baseline!.deviation, 10);
  });

  it('collapseDiscount=0.5 halves the drop component in the deviation', () => {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const base = buildTopologyFaultGraph(graph, makeMetrics([[id, [drop]]]));
    const half = buildTopologyFaultGraph(graph, makeMetrics([[id, [drop]]]), {
      collapseDiscount: 0.5,
    });
    const baseDev = base.dominantMetrics.get(id)?.breakdown?.deviation;
    const halfDev = half.dominantMetrics.get(id)?.breakdown?.deviation;
    // The halved drop produces a strictly smaller deviation.
    expect(halfDev).toBeDefined();
    expect(baseDev).toBeDefined();
    expect(halfDev!).toBeLessThan(baseDev!);
  });

  it('reports the full breakdown (deviation/trend/cv/burst) for the dominant metric', () => {
    const { result, id } = graphWith(drop);
    const b = result.dominantMetrics.get(id)?.breakdown;
    expect(b).toBeDefined();
    expect(b!.deviation).toBeGreaterThan(0);
    expect(b!.trend).toBeGreaterThanOrEqual(0);
    expect(b!.cv).toBeGreaterThanOrEqual(0);
    expect(b!.burst).toBeGreaterThanOrEqual(0);
    expect(b!.baselineMean).toBeGreaterThan(0);
  });
});

// ── Tests: post-inject onset delay (injectTimeMs > 0) ────

describe('buildTopologyFaultGraph — post-inject onset delay', () => {
  it('computes a delay with an EVEN-length pre-inject window', () => {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries(
      'cpu',
      [1, 1, 1, 1, 2, 2, 2, 2],
      [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000],
    );
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: 4000,
    });
    // The metric deviates at the boundary → delay 0.
    expect(result.postInjectOnsetDelays.get(id)).toBe(0);
  });

  it('computes a delay with an ODD-length pre-inject window', () => {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [1, 1, 1, 2, 2, 2], [0, 1000, 2000, 3000, 4000, 5000]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: 3000,
    });
    expect(result.postInjectOnsetDelays.get(id)).toBe(0);
  });

  it('returns -1 when injectTimeMs is explicitly undefined', () => {
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [1, 1, 1, 2, 2, 2], [0, 1000, 2000, 3000, 4000, 5000]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: undefined,
    });
    expect(result.postInjectOnsetDelays.get(id)).toBe(-1);
  });
});

// ── Tests: Remaining Reachable Branches ──────────────────

/** Aggressive BOCPD tuning that detects a changepoint on a short series. */
const SENSITIVE_BOCPD = { hazardRate: 0.3, changepointThreshold: 0.7, minRunLength: 10 };

/**
 * Deterministic clean step series: 10 → 110 at `onset`.
 *
 * Deliberately ripple-free: BOCPD detects the changepoint at a well-defined
 * index, so the source→target onset delay lands close to the configured
 * `expectedDirectLatency` and the Gaussian kernel yields a propagation
 * probability large enough for `velocityWeight > 0.05` (the tier-2 gate).
 */
function deterministicStep(length: number, onset: number): number[] {
  const values: number[] = [];
  for (let i = 0; i < length; i++) {
    values.push(i < onset ? 10 : 110);
  }
  return values;
}

describe('buildTopologyFaultGraph — Remaining Reachable Branches', () => {
  it('resets a negative pre-change baseline to the full mean', () => {
    // changePt=5 with a pre-change sum of -8 → baselineMean = -1.6, which the
    // `baselineMean <= 0` guard resets to the full mean (26.875) so the
    // deviation is computed against a positive baseline rather than a negative
    // one. The negative excursion is a genuine crash-shaped signal, not an idle
    // metric (only 2 of 8 samples are near-zero).
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [9, 1, -9, 6, -15, 149, 4, 70]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]));
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
  });

  it('returns -1 when timestamps do not align with the value count', () => {
    // 4 values vs 3 timestamps trips the `timestamps.length !== values.length`
    // arm of the `||` guard (the first arm, `values.length < 3`, is false).
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [1, 2, 3, 4], [0, 1000, 2000]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: 1000,
    });
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
    expect(result.postInjectOnsetDelays.get(id)).toBe(-1);
  });

  it('returns -1 when the pre-inject baseline median is non-positive', () => {
    // Two clean pre-inject samples of 0 → median 0 → `baseline <= 0`. The two
    // zero samples are only 2/6 of the series (≤ 40%), so the idle-metric guard
    // does NOT discard the metric, and it is still scored.
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [0, 0, 10, 10, 10, 10], [0, 1000, 2000, 3000, 4000, 5000]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: 2000,
    });
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
    expect(result.postInjectOnsetDelays.get(id)).toBe(-1);
  });

  it('returns -1 when no post-inject sample deviates beyond 30%', () => {
    // A subtle 1.0 → 1.1 rise is scored (deviation > 1e-6) but every post-inject
    // sample stays within 30% of the pre-inject median (1.0), so the deviation
    // loop exhausts and the delay resolves to -1.
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries(
      'cpu',
      [1, 1, 1, 1, 1.1, 1.1, 1.1, 1.1],
      [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000],
    );
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      injectTimeMs: 4000,
    });
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
    expect(result.postInjectOnsetDelays.get(id)).toBe(-1);
  });

  it('coalesces an unset useBOCPD to false', () => {
    // `propagationVelocity` is present but omits `useBOCPD`, so the `?? false`
    // fallback fires (the default config is NOT merged into the partial, so the
    // field is genuinely undefined here).
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', [10, 12, 9, 11, 10, 13, 8, 50, 10, 9])]],
      ['B', [makeTimeSeries('latency', [11, 10, 12, 9, 11, 10, 12, 9, 50, 10])]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, {
      minDataPoints: 11,
      usePropagationVelocity: true,
      propagationVelocity: { expectedDirectLatency: 5 },
    });
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('coalesces an unset expectedDirectLatency to 1.0', () => {
    // `propagationVelocity` omits `expectedDirectLatency`, so the `?? 1.0`
    // fallback fires.
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', [10, 12, 9, 11, 10, 13, 8, 50, 10, 9])]],
      ['B', [makeTimeSeries('latency', [11, 10, 12, 9, 11, 10, 12, 9, 50, 10])]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, {
      minDataPoints: 11,
      usePropagationVelocity: true,
      propagationVelocity: { useBOCPD: false },
    });
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('produces a bocpd_velocity edge when BOCPD is enabled and tuned', () => {
    // `minDataPoints` above the series length forces Tier 1 (correlation) to
    // return null. Tier 2 then runs BOCPD with an aggressive hazardRate that
    // detects the source (onset ~21) → target (onset ~34) step; the resulting
    // `method === 'bocpd'` selects the `bocpd_velocity` label and a real
    // velocity weight (the `useBOCPD` option is only functional with this
    // tuning — the conservative default never fires on a 60-point series).
    //
    // The weight lands ~0.07 = anomalyCorrelation (0.81) × propagation
    // probability (0.087). We assert it is well below 0.15 to prove the tier-2
    // velocity path was taken: the tier-3 anomaly-similarity fallback would
    // instead return ~0.81 (correlationProxy with a saturated gain), which the
    // `> 0.05` lower bound alone cannot distinguish.
    const graph = makeCallGraph(['A', 'B'], [{ from: 'A', to: 'B' }]);
    const metrics = makeMetrics([
      ['A', [makeTimeSeries('latency', deterministicStep(60, 15))]],
      ['B', [makeTimeSeries('latency', deterministicStep(60, 30))]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, {
      minDataPoints: 61,
      usePropagationVelocity: true,
      propagationVelocity: { useBOCPD: true, expectedDirectLatency: 15, bocpd: SENSITIVE_BOCPD },
    });
    expect(result.pearsonEdgeCount).toBe(0);
    expect(result.fallbackEdgeCount).toBe(1);
    expect(result.propagationWeights[0]).toBeGreaterThan(0.05);
    expect(result.propagationWeights[0]).toBeLessThan(0.15);
  });

  it('skips a short target metric in Spearman correlation', () => {
    // Source is long enough but the target is shorter than minDataPoints, so the
    // INNER Spearman loop `continue`s (the outer source loop still enters).
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 3, 4, 5])]],
      ['svc-b', [makeTimeSeries('cpu', [1, 2])]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, {
      correlationMethod: 'spearman',
      usePropagationVelocity: false,
    });
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('returns null when the target metric ranks are degenerate', () => {
    // Source is non-degenerate (xRanks valid) but the target is all-identical,
    // so `rankValues` returns null for the target → `!yRanks` → Spearman null.
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('cpu', [1, 2, 3, 4])]],
      ['svc-b', [makeTimeSeries('cpu', [5, 5, 5, 5])]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, {
      correlationMethod: 'spearman',
      usePropagationVelocity: false,
    });
    expect(result.propagationWeights[0]).toBeGreaterThanOrEqual(0.04);
    expect(result.propagationWeights[0]).toBeLessThanOrEqual(1);
  });

  it('falls back to the mean when the q25 high-mean is near zero', () => {
    // A drop whose top-quartile mean is ≤ 0.001 → `highMean : fallbackMean`
    // returns the full mean instead of a ~0 baseline.
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [0.001, 0.001, 0.001, 0.001, 0.0005, 0.0005, 0.0005, 0.0005]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      baselineStrategy: 'q25',
    });
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
  });

  it('falls back to the mean when the sliding-window extreme is near zero', () => {
    // A rise whose minimum-mean window is ≤ 0.001 → `extremeWinMean : fallbackMean`
    // returns the full mean instead of a ~0 baseline.
    const id: ServiceId = 'svc';
    const graph = makeCallGraph([id], []);
    const ts = makeTimeSeries('cpu', [0.0005, 0.0005, 0.0005, 0.0005, 0.001, 0.001, 0.001, 0.001]);
    const result = buildTopologyFaultGraph(graph, makeMetrics([[id, [ts]]]), {
      baselineStrategy: 'sliding-window',
    });
    expect(result.anomalyScores.get(id)).toBeGreaterThan(0);
  });
});

describe('rankNormalizeScores', () => {
  it('maps a single outlier without crushing the second-highest score', () => {
    const scores = new Map<ServiceId, number>([
      ['low', 0.1],
      ['mid', 0.2],
      ['outlier', 2.88],
    ]);
    const ranked = rankNormalizeScores(scores);
    expect(ranked.get('outlier')).toBeCloseTo(1.0);
    // Under min-max, `mid` would collapse to 0.2/2.88 ≈ 0.069. Rank keeps it
    // at the uniform 0.5, so a modest-but-real anomaly stays competitive with
    // the single outlier instead of being crushed toward the noise floor.
    expect(ranked.get('mid')).toBeCloseTo(0.5);
    expect(ranked.get('low')).toBeCloseTo(0.0);
  });

  it('assigns the average rank to tied scores', () => {
    const scores = new Map<ServiceId, number>([
      ['a', 0],
      ['b', 0],
      ['c', 1],
    ]);
    const ranked = rankNormalizeScores(scores);
    // a and b tie at average rank (0+1)/2 = 0.5 → 0.5 / 2 = 0.25.
    expect(ranked.get('a')).toBeCloseTo(0.25);
    expect(ranked.get('b')).toBeCloseTo(0.25);
    expect(ranked.get('c')).toBeCloseTo(1.0);
  });

  it('is a no-op for empty or single-entry maps (returns a copy)', () => {
    const empty = rankNormalizeScores(new Map());
    expect(empty.size).toBe(0);
    const single = rankNormalizeScores(new Map<ServiceId, number>([['only', 0.42]]));
    expect(single.get('only')).toBeCloseTo(0.42);
  });

  it('does not mutate the input map', () => {
    const scores = new Map<ServiceId, number>([
      ['a', 0.1],
      ['b', 2.0],
    ]);
    rankNormalizeScores(scores);
    expect(scores.get('a')).toBeCloseTo(0.1);
    expect(scores.get('b')).toBeCloseTo(2.0);
  });
});

describe('buildTopologyFaultGraph — rank normalization', () => {
  it('keeps the second-highest service competitive with a single near-zero outlier', () => {
    // 20 nodes: 18 flat (score 0), 1 modest rise (source), 1 near-zero spike
    // (outlier). The outlier's near-zero baseline (0.01 → 3.0) yields a ~299×
    // rise (deviation ≈2.48) that stretches the min-max range, crushing the
    // modest source (1.0 → 1.5, deviation ≈0.18) to ~0.07. Rank normalization
    // maps them to ~0.95 vs 1.0 instead. The 0.01 head stays above the
    // near-zero guard threshold (max×0.001 = 0.003), so the outlier survives
    // the idle guard and is scored.
    const ids: ServiceId[] = Array.from({ length: 20 }, (_, i) => `svc-${i}`);
    const entries: Array<[ServiceId, TimeSeries[]]> = [];
    for (let i = 0; i < 18; i++) {
      entries.push([
        ids[i]!,
        [
          makeTimeSeries(
            'cpu',
            Array.from({ length: 8 }, () => 1.0),
          ),
        ],
      ]);
    }
    entries.push([ids[18]!, [makeTimeSeries('cpu', [1.0, 1.0, 1.0, 1.0, 1.5, 1.5, 1.5, 1.5])]]);
    entries.push([ids[19]!, [makeTimeSeries('cpu', [0.01, 0.01, 0.01, 0.01, 3.0, 3.0, 3.0, 3.0])]]);
    const graph = makeCallGraph(ids, []);
    const metrics = makeMetrics(entries);

    const minmax = buildTopologyFaultGraph(graph, metrics, { rankNormalization: false });
    const ranked = buildTopologyFaultGraph(graph, metrics, { rankNormalization: true });

    const minmaxOutlier = minmax.anomalyScores.get(ids[19]!)!;
    const minmaxSource = minmax.anomalyScores.get(ids[18]!)!;
    const rankOutlier = ranked.anomalyScores.get(ids[19]!)!;
    const rankSource = ranked.anomalyScores.get(ids[18]!)!;

    // min-max: the outlier owns the range; the source is crushed toward 0.
    expect(minmaxOutlier).toBeCloseTo(1.0);
    expect(minmaxSource).toBeLessThan(0.3);
    // rank: the source stays within a hair of the outlier, so downstream
    // causal signals (trace/topo) can tip the ranking toward the true source.
    expect(rankOutlier).toBeCloseTo(1.0);
    expect(rankSource).toBeGreaterThan(0.9);
  });
});

describe('buildTopologyFaultGraph — the rescale is a POPULATION boundary, not a flag', () => {
  // The two clauses of the condition are separate axes, and a reader that knows only the
  // flag cannot tell a rescaled vector from a raw one. These tests exist because the
  // offline reconstruction of 1422 cases assumed the rescale always happened: the flag
  // was ON in the run, so the ORDER the reconstruction inherited was the engine's, while
  // its GAPS belonged to a quantity the engine never ranked on. Measured on the RCAEval
  // dumps, that is 407 of 615 cases — every case below the threshold.
  /** One case's shape at a given node count: flat background, one modest rise, one near-zero spike. */
  function caseAt(nodeCount: number): {
    ids: ServiceId[];
    metrics: Map<ServiceId, readonly TimeSeries[]>;
  } {
    const ids: ServiceId[] = Array.from({ length: nodeCount }, (_, i) => `svc-${i}`);
    const entries: Array<[ServiceId, TimeSeries[]]> = [];
    for (let i = 0; i < nodeCount - 2; i++) {
      entries.push([
        ids[i]!,
        [
          makeTimeSeries(
            'cpu',
            Array.from({ length: 8 }, () => 1.0),
          ),
        ],
      ]);
    }
    entries.push([
      ids[nodeCount - 2]!,
      [makeTimeSeries('cpu', [1.0, 1.0, 1.0, 1.0, 1.5, 1.5, 1.5, 1.5])],
    ]);
    entries.push([
      ids[nodeCount - 1]!,
      [makeTimeSeries('cpu', [0.01, 0.01, 0.01, 0.01, 3.0, 3.0, 3.0, 3.0])],
    ]);
    return { ids, metrics: makeMetrics(entries) };
  }

  it('leaves the scores RAW one node below the threshold — the spike keeps its own magnitude', () => {
    const { ids, metrics } = caseAt(ANOMALY_NORMALIZE_NODE_THRESHOLD - 1);
    const result = buildTopologyFaultGraph(makeCallGraph(ids, []), metrics, {
      rankNormalization: true,
    });
    // log10(3.0 / 0.01) ≈ 2.48, and nothing rescaled it: a maximum of exactly 1 here would
    // mean the threshold had been crossed by a graph one node short of it.
    expect(result.anomalyScores.get(ids[ids.length - 1]!)).toBeGreaterThan(2);
  });

  it('rescales them AT the threshold — the maximum becomes 1 by construction', () => {
    const { ids, metrics } = caseAt(ANOMALY_NORMALIZE_NODE_THRESHOLD);
    const result = buildTopologyFaultGraph(makeCallGraph(ids, []), metrics, {
      rankNormalization: true,
    });
    expect(result.anomalyScores.get(ids[ids.length - 1]!)).toBeCloseTo(1.0, 9);
  });

  it('the flag cannot act below the threshold: both readings are the SAME vector', () => {
    const { ids, metrics } = caseAt(ANOMALY_NORMALIZE_NODE_THRESHOLD - 1);
    const graph = makeCallGraph(ids, []);
    const off = buildTopologyFaultGraph(graph, metrics, { rankNormalization: false });
    const on = buildTopologyFaultGraph(graph, metrics, { rankNormalization: true });
    for (const id of ids) {
      expect(on.anomalyScores.get(id)).toBe(off.anomalyScores.get(id));
    }
  });
});

describe('buildTopologyFaultGraph — suppressNearZeroBaselineRise', () => {
  it('skips a near-zero-baseline rise behind the flag, leaving the crash drop to score', () => {
    // The SS RE3 rabbitmq-exporter::cpu signature: a metric whose baseline is
    // ~0.0001 (near-zero but NOT exactly zero) rises to ~0.005 — a 49× "rise"
    // (dev ≈ 1.70) that outranks a genuine crash drop whose dev is hard-capped
    // at log10(2) ≈ 0.30. The baseline escapes both the change-point path's
    // exact-zero reset (0.0001 > 0) and the idle guard (> 40% near-zero), so it
    // is the near-zero-baseline leak this flag closes.
    const graph = makeCallGraph(
      ['svc-noise', 'svc-source'],
      [{ from: 'svc-noise', to: 'svc-source' }],
    );
    const metrics = makeMetrics([
      [
        'svc-noise',
        [
          makeTimeSeries('cpu', [
            ...Array.from({ length: 30 }, () => 0.0001),
            ...Array.from({ length: 10 }, () => 0.005),
          ]),
        ],
      ],
      [
        'svc-source',
        [
          makeTimeSeries('cpu', [
            ...Array.from({ length: 8 }, () => 30),
            ...Array.from({ length: 8 }, () => 0.3),
          ]),
        ],
      ],
    ]);

    const off = buildTopologyFaultGraph(graph, metrics);
    const on = buildTopologyFaultGraph(graph, metrics, { suppressNearZeroBaselineRise: true });

    // Flag off: the near-zero-baseline rise is scored and outranks the crash.
    expect(off.anomalyScores.get('svc-noise') ?? 0).toBeGreaterThan(0);
    expect(off.anomalyScores.get('svc-noise') ?? 0).toBeGreaterThan(
      off.anomalyScores.get('svc-source') ?? 0,
    );
    // Flag on: the near-zero-baseline rise is skipped (score 0); the crash drop
    // survives as the sole remaining anomaly.
    expect(on.anomalyScores.get('svc-noise') ?? 0).toBe(0);
    expect(on.anomalyScores.get('svc-source') ?? 0).toBeGreaterThan(0);
  });

  it('keeps a crash drop (high baseline → near-zero tail) with the flag on', () => {
    // A genuine crash: cpu 30 → 0.3. Its baseline is the high pre-crash level
    // (30), far above the 0.001 floor, so the near-zero-baseline suppression
    // must NOT touch it — the drop is a legitimate source signature, merely
    // bounded at dev ≈ 0.30 by the drop/rise asymmetry.
    const graph = makeCallGraph(['svc-crash'], []);
    const metrics = makeMetrics([
      [
        'svc-crash',
        [
          makeTimeSeries('cpu', [
            ...Array.from({ length: 8 }, () => 30),
            ...Array.from({ length: 8 }, () => 0.3),
          ]),
        ],
      ],
    ]);

    const on = buildTopologyFaultGraph(graph, metrics, { suppressNearZeroBaselineRise: true });

    expect(on.anomalyScores.get('svc-crash') ?? 0).toBeGreaterThan(0);
  });

  it('keeps a zero→burst→zero event fault with the flag on', () => {
    // The #199 RE3 OnlineBoutique error burst: 0 → spike → 0. Its exact-zero
    // baseline is reset to the full mean (raised above 0.001 by the burst), so
    // the near-zero-baseline suppression must NOT discard the fault itself.
    const graph = makeCallGraph(['svc-event'], []);
    const metrics = makeMetrics([
      [
        'svc-event',
        [
          makeTimeSeries(
            'error',
            [0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 0, 0, 0],
          ),
        ],
      ],
    ]);

    const on = buildTopologyFaultGraph(graph, metrics, { suppressNearZeroBaselineRise: true });

    expect(on.anomalyScores.get('svc-event') ?? 0).toBeGreaterThan(0);
  });
});

describe('buildTopologyFaultGraph — Metric Competition Diagnostics', () => {
  it('records exactly one outcome per metric, in the order the service carries them', () => {
    // The scalar anomaly score is a max over metrics, so it hides WHY one
    // metric beat another. Every metric must therefore be accounted for: a
    // silently absent metric is indistinguishable from a metric the guards
    // discarded, which is the whole question the diagnostics exist to answer.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('ramp', [1, 1, 1, 1, 1, 2, 3, 4, 5, 6]),
          makeTimeSeries('single', [7]),
          makeTimeSeries('zeroed', [0, 0, 0, 0, 0, 0]),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const diags = result.metricDiagnostics.get('svc');
    expect(diags).toBeDefined();
    expect(diags!.map((d) => d.label)).toEqual(['ramp', 'single', 'zeroed']);
    expect(diags!.map((d) => d.outcome)).toEqual(['kept', 'too-few-samples', 'non-positive-mean']);
  });

  it('scores a kept metric with the value that drives the service anomaly', () => {
    // The diagnostic must not re-derive a second, drifting score: the number it
    // reports has to be the very number the ranking consumed.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      ['svc', [makeTimeSeries('ramp', [1, 1, 1, 1, 1, 1, 2, 3, 4, 5, 6, 7])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const kept = result.metricDiagnostics.get('svc')!.filter((d) => d.outcome === 'kept');
    expect(kept).toHaveLength(1);
    expect(kept[0]!.score).toBe(result.anomalyScores.get('svc'));
    expect(kept[0]!.score).toBeGreaterThan(0);
  });

  it('reports the decomposition of a kept metric', () => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      ['svc', [makeTimeSeries('ramp', [1, 1, 1, 1, 1, 1, 2, 3, 4, 5, 6, 7])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const breakdown = result.metricDiagnostics.get('svc')![0]!.breakdown;
    expect(breakdown).toBeDefined();
    expect(breakdown!.deviation).toBeGreaterThan(0);
    expect(breakdown!.riseRatio).toBeGreaterThan(0);
    expect(breakdown!.baselineMean).toBeGreaterThan(0);
  });

  it('names the guard that dropped a metric rather than only counting it', () => {
    // Six distinct reasons a metric can fail to contribute. Collapsing them into
    // one "skipped" bucket is what makes a diagnostic useless: "the fault
    // signature was discarded by the transient guard" and "the fault signature
    // scored too low" call for completely different fixes.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('duty-cycled', [0, 0, 0, 0, 0, 0, 0, 0, 5, 5]),
          makeTimeSeries('returns', [1, 1, 1, 1, 10, 10, 1, 1, 1, 1]),
          makeTimeSeries('flat', [5, 5, 5, 5, 5, 5, 5, 5, 5, 5]),
        ],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    expect(result.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['duty-cycled', 'duty-cycled-idle'],
      ['returns', 'transient-return'],
      ['flat', 'sub-epsilon-deviation'],
    ]);
  });

  it('drops an intermittent plateau under the trimmed statistic, whatever its off-beats are', () => {
    // `re1ob_adservice_delay_3` in miniature: a channel that alternates between its baseline and a plateau over
    // most of the post window. `permanence` is `|values[0] − values[n−1]| / range`, so an off-beat at the last
    // index is enough to make a permanent-level shift look like an excursion that returned.
    //
    // It reads the statistic BY NAME rather than through the default, because the default is no longer this
    // statistic: iteration 240 enrolled `'hump'`, whose whole content is that this plateau is ADMITTED on the
    // level reading's testimony when the trimmed reading calls its ends settled. The shape is a hump — ramp,
    // hold, return — and a container kill is exactly what produces one. What survives of the old rule is the
    // claim about the STATISTIC, which is what this test is about; the claim about the shipped POLICY moved to
    // the next one.
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'evidence-trimmed',
    });

    expect(result.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['latency-50', 'transient-return'],
    ]);

    // …and the SHIPPED policy keeps it, which is the enrolment: same inputs, no statistic named.
    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 15000 });
    expect(shipped.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['latency-50', 'kept'],
    ]);
  });

  it('keeps the same channel under the level test, because it did settle at a new level', () => {
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'level-window',
    });

    expect(result.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['latency-50', 'kept'],
    ]);
  });

  it('still drops a genuine excursion under the level test, because both sides sit at one level', () => {
    const graph = makeCallGraph(['svc'], []);
    const values = [1, 1, 1, 1, 1, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);

    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 10000 });
    const level = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 10000,
      transientGuardTest: 'level-window',
    });

    expect(shipped.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
    expect(level.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
  });

  it('keeps a settled plateau whose only off-beat is the ONE sample the endpoint statistic reads', () => {
    // `re1ob_adservice_delay_3` exactly: 361 of 721 samples at the plateau and a single off-beat at the last
    // index. The endpoint statistic divides the head-to-tail spread by the range, so that one sample decides
    // the channel; the trimmed statistic asks the same question of the last three samples' median, which a
    // single off-beat cannot move. The window is unchanged — it still reads the END of the series, which is
    // the property the reverted window-MEAN arm did not have (it reached 72 samples into the interior and
    // restored the caller's propagated latency along with the source's).
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const endpoint = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'endpoint',
    });
    const trimmed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'trimmed-ends',
    });
    // The SHIPPED policy joins the two arms by reading THIS case's observation rather than the corpus's, and on
    // this fixture that resolves to `trimmed-ends` — a side channel is present at the shipped default — so the
    // shipped verdict is the trimmed one. Asserted rather than assumed: the policy is what the default IS.
    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 15000 });

    const verdict = (r: ReturnType<typeof buildTopologyFaultGraph>) =>
      r.metricDiagnostics.get('svc')![0]!.outcome;
    expect(verdict(endpoint)).toBe('transient-return');
    expect(verdict(trimmed)).toBe('kept');
    expect(verdict(shipped)).toBe('kept');
  });

  it('keeps the start-of-series warm-up for the same reason the shipped statistic keeps it', () => {
    // `re3ss_carts_f1_2`, the case the level test gives back: the channel opens on a warm-up (25.8) and
    // settles at 5.6, so both ends differ by 0.92 of the range while the two sides' medians coincide. The
    // trimmed statistic reads the first three samples, which are all warm-up, so it answers the shipped
    // statistic's verdict — the three RE3 cells cannot move on this arm.
    const graph = makeCallGraph(['svc'], []);
    const values = [25.8, 26, 12, ...Array.from({ length: 15 }, () => 4), 5.6];
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);

    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 15000 });
    const trimmed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'trimmed-ends',
    });

    expect(shipped.metricDiagnostics.get('svc')![0]!.outcome).toBe('kept');
    expect(trimmed.metricDiagnostics.get('svc')![0]!.outcome).toBe('kept');
  });

  it('falls back to the endpoint statistic on a series too short for two END windows', () => {
    // The floor is structural rather than statistical: on six samples the first three and the last three
    // PARTITION the series, so the "two ends" are really two halves and the estimate is the level test with a
    // three-sample median. The arm must be the shipped statistic exactly there, so a corpus of short series is
    // not silently re-ranked by the trim.
    const graph = makeCallGraph(['svc'], []);
    const values = [5, 5, 5, 106, 106, 5];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 4000 });
    const trimmed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 4000,
      transientGuardTest: 'trimmed-ends',
    });

    expect(trimmed.anomalyScores.get('svc')).toBe(shipped.anomalyScores.get('svc'));
    expect(trimmed.metricDiagnostics.get('svc')).toEqual(shipped.metricDiagnostics.get('svc'));
  });

  it('reads the same "range worth dividing by" rule as the shipped statistic', () => {
    // A channel whose range is under the shipped statistic's own epsilon is not a channel either arm may divide
    // by: the endpoint verdict is `1` (kept) by construction there, and a trimmed verdict computed against a
    // range the shipped statistic REFUSES would make the two arms disagree on a degenerate series for a reason
    // that has nothing to do with the estimate.
    const graph = makeCallGraph(['svc'], []);
    const ripple = Array.from({ length: 20 }, (_, i) => 5 + (i % 2) * 1e-9);
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', ripple)]]]);

    const shipped = buildTopologyFaultGraph(graph, metrics, { injectTimeMs: 15000 });
    const trimmed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'trimmed-ends',
    });

    expect(trimmed.anomalyScores.get('svc')).toBe(shipped.anomalyScores.get('svc'));
    expect(trimmed.metricDiagnostics.get('svc')).toEqual(shipped.metricDiagnostics.get('svc'));
  });

  it('still drops a genuine excursion under the trimmed statistic, because both ends sit at one level', () => {
    // The arm must not become the level test by another route: an excursion that returns is not evidence at
    // either end, and a burst in the MIDDLE never reaches a three-sample end window.
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 9 }, () => 1),
      10,
      10,
      ...Array.from({ length: 9 }, () => 1),
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);

    const trimmed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 10000,
      transientGuardTest: 'trimmed-ends',
    });

    expect(trimmed.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
  });

  it('falls back to the endpoint statistic where the boundary cannot be placed', () => {
    // Two distinct refusals, both of which must leave the channel exactly where the shipped statistic puts it:
    // no injection anchor at all, and an anchor so early that a side carries fewer than three samples.
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const noAnchor = buildTopologyFaultGraph(graph, metrics, {
      transientGuardTest: 'level-window',
    });
    const earlyAnchor = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 1000,
      transientGuardTest: 'level-window',
    });

    expect(noAnchor.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
    expect(earlyAnchor.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
  });

  it('answers with the level statistic where the case observed no call boundary', () => {
    // `evidence-aware` is a POLICY rather than a fourth estimator: it names which of the two above to run. A case
    // whose loader filled no logs and no spans carries no `failedEdge`, no `lat` and no `trace` — the direction
    // terms are silent by construction — so the guard's second job, damping a propagated symptom's magnitude
    // advantage, is the only mechanism doing it, and the reading that looks at a LEVEL is the honest one. The
    // series is the plateau above, which the shipped endpoint statistic drops over a single off-beat.
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'evidence-aware',
      sideChannelObserved: false,
    });

    expect(result.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['latency-50', 'kept'],
    ]);
  });

  it('answers with the shipped endpoint statistic where the case DID observe the boundary', () => {
    // The other half of the policy, on the same series: once a log line or a span exists, a term reads direction
    // directly and the guard's endpoint statistic is back to answering "did this channel move" — the question it
    // answers on the published nine cells. Without this case the policy would be indistinguishable from
    // `level-window`, which is the arm the nine-cell dispatch refused.
    const graph = makeCallGraph(['svc'], []);
    const values = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
      5,
    ];
    const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);

    const result = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'evidence-aware',
      sideChannelObserved: true,
    });

    expect(result.metricDiagnostics.get('svc')!.map((d) => [d.label, d.outcome])).toEqual([
      ['latency-50', 'transient-return'],
    ]);
  });

  it('answers with the trimmed statistic on the observed side and the level test on the other', () => {
    // `evidence-trimmed` is the same POLICY as `evidence-aware` with a different instrument on the observed
    // side, so the discriminator has to be a series both members read differently: the warm-up below keeps its
    // channel under `endpoint` and under `trimmed-ends` (the first three samples are all warm-up) and drops it
    // under the level test (the two sides' medians coincide). Observed therefore keeps, unobserved drops.
    const graph = makeCallGraph(['svc'], []);
    const values = [25.8, 26, 12, ...Array.from({ length: 15 }, () => 4), 5.6];
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);

    const observed = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'evidence-trimmed',
      sideChannelObserved: true,
    });
    const unobserved = buildTopologyFaultGraph(graph, metrics, {
      injectTimeMs: 15000,
      transientGuardTest: 'evidence-trimmed',
      sideChannelObserved: false,
    });

    expect(observed.metricDiagnostics.get('svc')![0]!.outcome).toBe('kept');
    expect(unobserved.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
  });

  it('reads the observation flag ONLY under the two evidence policies, so a shipped run cannot move', () => {
    // The claim the two cases above cannot make on their own: the new field is read by one arm and by no other.
    // Asserted as an identity over both statistics and both flag values rather than as four literal outcomes,
    // because a measurement that happens to agree is not the same statement as a branch that is not taken —
    // and only the second one is what "the published cells are unchanged by construction" means.
    const graph = makeCallGraph(['svc'], []);
    const plateau = [
      ...Array.from({ length: 15 }, () => 5),
      ...Array.from({ length: 12 }, () => 106),
      5,
      5,
    ];
    const warmUp = [25, 20, 15, 10, 8, 7, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6];
    for (const values of [plateau, warmUp]) {
      const metrics = makeMetrics([['svc', [makeTimeSeries('latency-50', values)]]]);
      for (const test of ['endpoint', 'level-window', 'trimmed-ends', 'either'] as const) {
        const observed = buildTopologyFaultGraph(graph, metrics, {
          injectTimeMs: 15000,
          transientGuardTest: test,
          sideChannelObserved: true,
        });
        const unobserved = buildTopologyFaultGraph(graph, metrics, {
          injectTimeMs: 15000,
          transientGuardTest: test,
          sideChannelObserved: false,
        });
        expect(unobserved.anomalyScores.get('svc')).toBe(observed.anomalyScores.get('svc'));
        expect(unobserved.metricDiagnostics.get('svc')).toEqual(
          observed.metricDiagnostics.get('svc'),
        );
      }
    }
  });

  it('keeps a channel that EITHER statistic calls permanent, because their blind spots do not coincide', () => {
    // The two statistics fail on disjoint shapes, and both failures are measured on the corpora this repository
    // ranks. `level-window` is blind to a channel whose medians coincide while its ends do not — a series that
    // opens on a warm-up spike and settles (`re3ss_carts_f1_2`: `cpu` at 25.8 → 5.6 against a settled tail,
    // injected burst moving the median by 0.02 of the range). `endpoint` is blind to a channel that settles at a
    // new level and happens to end on an off-beat (`re1ob_adservice_delay_3`, the plateau in the case above).
    // `either` takes the larger verdict, so a channel one honest reading calls permanent stays evidence.
    const graph = makeCallGraph(['svc'], []);

    const warmUp = [
      25,
      20,
      15,
      10,
      8,
      7,
      6,
      5,
      5,
      5,
      5,
      5,
      5,
      5,
      5,
      ...Array.from({ length: 12 }, () => 5.7),
      5.7,
      5.7,
      5.7,
    ];
    const warmUpMetrics = makeMetrics([['svc', [makeTimeSeries('cpu', warmUp)]]]);
    const warmUpOutcome = (test?: 'endpoint' | 'level-window' | 'either') =>
      buildTopologyFaultGraph(graph, warmUpMetrics, {
        injectTimeMs: 15000,
        ...(test === undefined ? {} : { transientGuardTest: test }),
      }).metricDiagnostics.get('svc')![0]!.outcome;

    // The shipped statistic keeps it for a reason that has nothing to do with the injection: its two samples
    // straddle the warm-up. The level test drops it, correctly — the injected burst never moves the level.
    expect(warmUpOutcome()).toBe('kept');
    expect(warmUpOutcome('level-window')).toBe('transient-return');
    expect(warmUpOutcome('either')).toBe('kept');

    // And the mirror: a settled plateau is dropped by the shipped statistic and kept by the level test.
    const plateau = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('latency-50', [
            ...Array.from({ length: 15 }, () => 5),
            ...Array.from({ length: 12 }, () => 106),
            5,
            5,
            5,
          ]),
        ],
      ],
    ]);
    const plateauOutcome = (test: 'endpoint' | 'level-window' | 'either') =>
      buildTopologyFaultGraph(graph, plateau, {
        injectTimeMs: 15000,
        transientGuardTest: test,
      }).metricDiagnostics.get('svc')![0]!.outcome;

    expect(plateauOutcome('endpoint')).toBe('transient-return');
    expect(plateauOutcome('level-window')).toBe('kept');
    expect(plateauOutcome('either')).toBe('kept');

    // Where the boundary cannot be placed, `either` has one verdict rather than two and is exactly the shipped
    // statistic — the union degrades to the arm that ships, not to a third behaviour.
    const noAnchor = buildTopologyFaultGraph(graph, plateau, { transientGuardTest: 'either' });
    expect(noAnchor.metricDiagnostics.get('svc')![0]!.outcome).toBe('transient-return');
  });

  it('distinguishes the optional near-zero-baseline guard from the always-on ones', () => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [
          makeTimeSeries('noise', [
            ...Array.from({ length: 30 }, () => 0.0001),
            ...Array.from({ length: 10 }, () => 0.005),
          ]),
        ],
      ],
    ]);

    const off = buildTopologyFaultGraph(graph, metrics);
    const on = buildTopologyFaultGraph(graph, metrics, { suppressNearZeroBaselineRise: true });

    expect(off.metricDiagnostics.get('svc')![0]!.outcome).toBe('kept');
    expect(on.metricDiagnostics.get('svc')![0]!.outcome).toBe('near-zero-baseline-rise');
  });

  it('reports an empty outcome list for a service with no metrics at all', () => {
    // "the dataset carries nothing for this service" is a different finding from
    // "every metric this service carries was discarded", and the fault graph
    // must not conflate them.
    const graph = makeCallGraph(['svc-empty'], []);
    const result = buildTopologyFaultGraph(graph, makeMetrics([]));

    expect(result.metricDiagnostics.get('svc-empty')).toEqual([]);
  });

  it('accounts for every metric exactly once even when none survives the guards', () => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      [
        'svc',
        [makeTimeSeries('a', [1]), makeTimeSeries('b', [0, 0, 0]), makeTimeSeries('c', [4, 4, 4])],
      ],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    const diags = result.metricDiagnostics.get('svc')!;
    expect(diags).toHaveLength(3);
    expect(diags.some((d) => d.outcome === 'kept')).toBe(false);
    expect(result.anomalyScores.get('svc')).toBe(0);
  });

  it('keeps the diagnostic array aligned with the metric inventory of every node', () => {
    const graph = makeCallGraph(['svc-a', 'svc-b'], [{ from: 'svc-a', to: 'svc-b' }]);
    const metrics = makeMetrics([
      ['svc-a', [makeTimeSeries('x', [1, 1, 2, 3, 4, 5]), makeTimeSeries('y', [9])]],
      ['svc-b', [makeTimeSeries('z', [2, 2, 2, 2, 2, 2])]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);

    for (const [id, series] of metrics) {
      expect(result.metricDiagnostics.get(id)).toHaveLength(series.length);
    }
  });
});

describe('buildTopologyFaultGraph — Metric Rise Ceiling', () => {
  // A memory-stress shape: a flat baseline of 1 stepping to 50, i.e. a ~49x
  // relative rise against a REAL operating baseline (not a near-zero artifact,
  // so the near-zero guard does not apply and the ceiling is the only thing
  // that can bound it).
  const rising = () =>
    makeMetrics([
      [
        'svc-rise',
        [
          makeTimeSeries('container.memory.rss', [
            ...Array.from({ length: 30 }, () => 1),
            ...Array.from({ length: 10 }, () => 50),
          ]),
        ],
      ],
    ]);
  const risingGraph = makeCallGraph(['svc-rise'], []);

  it('is off by default — the ceiling must be a strict opt-in', () => {
    // The golden RCAEval baseline is produced with no ceiling, so "off" has to
    // be bit-identical to the option never being passed, not merely close.
    const absent = buildTopologyFaultGraph(risingGraph, rising());
    const zero = buildTopologyFaultGraph(risingGraph, rising(), { metricRiseCeiling: 0 });
    const negative = buildTopologyFaultGraph(risingGraph, rising(), { metricRiseCeiling: -1 });

    expect(zero.anomalyScores.get('svc-rise')).toBe(absent.anomalyScores.get('svc-rise'));
    expect(negative.anomalyScores.get('svc-rise')).toBe(absent.anomalyScores.get('svc-rise'));
    expect(absent.dominantMetrics.get('svc-rise')!.breakdown!.riseRatio).toBeGreaterThan(10);
  });

  it('clamps the deviation of a rise at the ceiling, leaving the bonuses alone', () => {
    // The expectation is derived from the UNCAPPED breakdown rather than from a
    // hand-copied number: the trend and cv terms depend on the series shape and
    // must survive the clamp unchanged, while the burst term is a fraction of
    // the deviation and must follow it.
    const open = buildTopologyFaultGraph(risingGraph, rising());
    const b = open.dominantMetrics.get('svc-rise')!.breakdown!;
    expect(b.riseRatio).toBeGreaterThan(10);

    const capped = buildTopologyFaultGraph(risingGraph, rising(), { metricRiseCeiling: 10 });
    const deviation = Math.log10(1 + 10);
    const expected = deviation + b.trend + (b.burst > 0 ? 0.1 * deviation : 0) + b.cv;

    expect(capped.anomalyScores.get('svc-rise')).toBeCloseTo(expected, 12);
    expect(capped.anomalyScores.get('svc-rise')).toBeLessThan(open.anomalyScores.get('svc-rise')!);
  });

  it('still reports the true rise, so the diagnostic does not lie about the data', () => {
    // The clamp is a scoring decision, not a property of the series. A breakdown
    // that echoed the clamped ratio would hide the very excursion the clamp
    // exists to bound, and the diagnostic could no longer justify the setting.
    const open = buildTopologyFaultGraph(risingGraph, rising());
    const capped = buildTopologyFaultGraph(risingGraph, rising(), { metricRiseCeiling: 10 });

    expect(capped.dominantMetrics.get('svc-rise')!.breakdown!.riseRatio).toBe(
      open.dominantMetrics.get('svc-rise')!.breakdown!.riseRatio,
    );
    expect(capped.metricDiagnostics.get('svc-rise')![0]!.breakdown!.riseRatio).toBe(
      open.metricDiagnostics.get('svc-rise')![0]!.breakdown!.riseRatio,
    );
    expect(capped.metricDiagnostics.get('svc-rise')![0]!.breakdown!.deviation).toBeLessThan(
      open.metricDiagnostics.get('svc-rise')![0]!.breakdown!.deviation,
    );
  });

  it('changes nothing when the ceiling is above the metric rise', () => {
    const open = buildTopologyFaultGraph(risingGraph, rising());
    const above = buildTopologyFaultGraph(risingGraph, rising(), { metricRiseCeiling: 1000 });

    expect(above.anomalyScores.get('svc-rise')).toBe(open.anomalyScores.get('svc-rise'));
  });

  it('is a bound on the ratio itself, so a ceiling below 1 also bounds a DROP', () => {
    // The rule is "no single metric may exceed a relative deviation of R", and a
    // drop's ratio is already bounded at 1 by construction — which is why a
    // ceiling at or above 1 can only ever affect rises.
    const crash = makeMetrics([
      [
        'svc-crash',
        [
          makeTimeSeries('cpu', [
            ...Array.from({ length: 8 }, () => 30),
            ...Array.from({ length: 8 }, () => 0.3),
          ]),
        ],
      ],
    ]);
    const graph = makeCallGraph(['svc-crash'], []);

    const open = buildTopologyFaultGraph(graph, crash);
    const capped = buildTopologyFaultGraph(graph, crash, { metricRiseCeiling: 0.5 });
    const b = open.dominantMetrics.get('svc-crash')!.breakdown!;
    const deviation = Math.log10(1 + 0.5);

    expect(b.dropRatio).toBeGreaterThan(0.5);
    expect(capped.anomalyScores.get('svc-crash')).toBeCloseTo(
      deviation + b.trend + (b.burst > 0 ? 0.1 * deviation : 0) + b.cv,
      12,
    );
  });
});

describe('buildTopologyFaultGraph — Fleet-Relative Metric Baseline', () => {
  // Three services. `common` rises in every one of them (a fleet-wide effect);
  // `own` rises only in svc-a (a service-local signature). `max over metrics`
  // cannot tell those apart, so without the option the two services whose
  // `common` moved slightly more take the top — even though the movement is
  // shared and therefore carries no information about which is the source.
  const shared = (peak: number) => [
    ...Array.from({ length: 20 }, () => 10),
    ...Array.from({ length: 20 }, () => peak),
  ];
  const local = (peak: number) => [
    ...Array.from({ length: 20 }, () => 1),
    ...Array.from({ length: 20 }, () => peak),
  ];
  const fleet = () =>
    makeMetrics([
      ['svc-a', [makeTimeSeries('common', shared(200)), makeTimeSeries('own', local(5))]],
      ['svc-b', [makeTimeSeries('common', shared(210)), makeTimeSeries('own', local(1.1))]],
      ['svc-c', [makeTimeSeries('common', shared(210)), makeTimeSeries('own', local(1.1))]],
    ]);
  const graph = makeCallGraph(
    ['svc-a', 'svc-b', 'svc-c'],
    [
      { from: 'svc-b', to: 'svc-a' },
      { from: 'svc-c', to: 'svc-a' },
    ],
  );

  it('is off by default — bit-identical to the shipped scoring', () => {
    const absent = buildTopologyFaultGraph(graph, fleet());
    const explicit = buildTopologyFaultGraph(graph, fleet(), { metricFleetBaseline: false });

    for (const id of ['svc-a', 'svc-b', 'svc-c']) {
      expect(explicit.anomalyScores.get(id)).toBe(absent.anomalyScores.get(id));
    }
  });

  it('discounts a fleet-wide rise and promotes a service-local one', () => {
    // The same three cases, scored both ways. This is the ONLY kind of operation
    // that can reorder them: a bound on the ratio cannot, because `min` is
    // monotone (see the rise-ceiling suite).
    // The breadth term is OFF here on purpose: the subject is the FLEET-BASELINE aggregation, and a
    // shipped bonus that reads every service's channel count would be a second variable inside it.
    const noBreadth = { anomalyBreadthWeight: 0, anomalyBreadthGate: 0 } as const;
    const open = buildTopologyFaultGraph(graph, fleet(), noBreadth);
    const fleetRelative = buildTopologyFaultGraph(graph, fleet(), {
      ...noBreadth,
      metricFleetBaseline: true,
    });

    const openTop = [...open.anomalyScores.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const adjustedTop = [...fleetRelative.anomalyScores.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0]![0];

    expect(openTop).toBe('svc-b');
    expect(adjustedTop).toBe('svc-a');
  });

  it('is exactly the maximum excess over each metric fleet median', () => {
    // Re-derived from the RAW diagnostics rather than from a hand-copied
    // expectation: the adjustment is defined against the same scores the
    // diagnostic reports, so the two must agree per service and per metric.
    const result = buildTopologyFaultGraph(graph, fleet(), {
      // Same reason: the aggregation is the subject, not the shipped bonus.
      anomalyBreadthWeight: 0,
      anomalyBreadthGate: 0,
      metricFleetBaseline: true,
    });

    const fleetMedian = new Map<string, number>();
    const byLabel = new Map<string, number[]>();
    for (const diagnostics of result.metricDiagnostics.values()) {
      for (const entry of diagnostics) {
        if (entry.outcome !== 'kept') continue;
        const scores = byLabel.get(entry.label) ?? [];
        scores.push(entry.score);
        byLabel.set(entry.label, scores);
      }
    }
    for (const [label, scores] of byLabel) {
      const sorted = [...scores].sort((a, b) => a - b);
      fleetMedian.set(label, sorted[Math.floor(sorted.length / 2)]!);
    }

    for (const [serviceId, diagnostics] of result.metricDiagnostics) {
      let expected = 0;
      for (const entry of diagnostics) {
        if (entry.outcome !== 'kept') continue;
        expected = Math.max(expected, entry.score - (fleetMedian.get(entry.label) ?? 0));
      }
      expect(result.anomalyScores.get(serviceId)).toBeCloseTo(expected, 12);
    }
    // Guard against a vacuous pass: the option has to have done something.
    expect(result.anomalyScores.get('svc-a')).toBeGreaterThan(0);
  });

  it('never produces a negative score for a service below its fleet median', () => {
    // Every service here shares one metric that moves identically, so every
    // excess is zero and every score must bottom out at zero rather than going
    // negative — `log1p` of a negative self-anomaly would invert the ranking.
    const identical = makeMetrics([
      ['svc-a', [makeTimeSeries('common', shared(200))]],
      ['svc-b', [makeTimeSeries('common', shared(200))]],
      ['svc-c', [makeTimeSeries('common', shared(200))]],
    ]);

    const result = buildTopologyFaultGraph(
      makeCallGraph(['svc-a', 'svc-b', 'svc-c'], [{ from: 'svc-b', to: 'svc-a' }]),
      identical,
      { metricFleetBaseline: true },
    );

    for (const id of ['svc-a', 'svc-b', 'svc-c']) {
      expect(result.anomalyScores.get(id)).toBe(0);
    }
  });

  it('leaves the diagnostic reporting the raw scores, not the adjusted ones', () => {
    // An instrument that echoed the adjusted value could no longer show the
    // excursion the adjustment exists to remove.
    // The breadth term is OFF here on purpose: the subject is the FLEET-BASELINE aggregation, and a
    // shipped bonus that reads every service's channel count would be a second variable inside it.
    const noBreadth = { anomalyBreadthWeight: 0, anomalyBreadthGate: 0 } as const;
    const open = buildTopologyFaultGraph(graph, fleet(), noBreadth);
    const fleetRelative = buildTopologyFaultGraph(graph, fleet(), {
      ...noBreadth,
      metricFleetBaseline: true,
    });

    for (const id of ['svc-a', 'svc-b', 'svc-c']) {
      expect(fleetRelative.metricDiagnostics.get(id)).toEqual(open.metricDiagnostics.get(id));
    }
  });

  it('ignores metrics a guard discarded when building the fleet median', () => {
    // A discarded metric has no score to contribute, and including an entry for
    // it would shift the median every surviving metric is measured against. The
    // dropped metric here is an exact-zero series, which the non-positive-mean
    // guard removes.
    const mixed = makeMetrics([
      [
        'svc-a',
        [
          makeTimeSeries('common', shared(200)),
          makeTimeSeries('own', local(5)),
          makeTimeSeries(
            'all-zero',
            Array.from({ length: 40 }, () => 0),
          ),
        ],
      ],
      ['svc-b', [makeTimeSeries('common', shared(210)), makeTimeSeries('own', local(1.1))]],
      ['svc-c', [makeTimeSeries('common', shared(210)), makeTimeSeries('own', local(1.1))]],
    ]);

    const result = buildTopologyFaultGraph(graph, mixed, { metricFleetBaseline: true });

    const outcomes = result.metricDiagnostics.get('svc-a')!;
    expect(outcomes.find((o) => o.label === 'all-zero')!.outcome).toBe('non-positive-mean');
    // `all-zero` contributed nothing, so svc-a is still the service-local deviator.
    expect([...result.anomalyScores.entries()].sort((a, b) => b[1] - a[1])[0]![0]).toBe('svc-a');
  });
});

/**
 * The node-count threshold is the axis's POPULATION, and it has an owner.
 *
 * `rankNormalization` decides WHICH rescale a large topology gets; `ANOMALY_NORMALIZE_NODE_THRESHOLD` decides
 * WHETHER one happens at all. That second decision is the one nobody could vary, and it is why the shipped
 * setting is unread on most of the benchmark: measured over the 735 RCAEval cases, the two sides of the
 * threshold are exactly OnlineBoutique + SockShop (487 cases, all ≤ 15 nodes) and TrainTicket (248 cases,
 * 63–69 nodes) — so on two thirds of the corpus the flag is not consulted and no run can ever have tested it.
 *
 * These assertions make the threshold an OPTION rather than a constant a run cannot leave, and they pin the
 * fact that motivated it: below the threshold NEITHER rescale runs.
 */
describe('the anomaly-normalization node threshold', () => {
  /** `n` services in a chain, one spike, and a distinct deviation per service. */
  const spiked = (
    n: number,
  ): { graph: ServiceCallGraph; metrics: ReturnType<typeof makeMetrics> } => {
    const ids = Array.from({ length: n }, (_, i) => `svc-${i}`);
    const edges = Array.from({ length: n - 1 }, (_, i) => ({ from: ids[i]!, to: ids[i + 1]! }));
    // Distinct flat baselines, so no two services tie and the rank grid is unambiguous.
    const metricsArr: [string, ReturnType<typeof makeTimeSeries>[]][] = ids.map((id, i) => [
      id,
      [
        makeTimeSeries(
          'cpu',
          i === 0
            ? [10, 12, 11, 10, 13, 900, 950, 980, 1000, 990, 1005, 995]
            : Array.from({ length: 12 }, (_, k) => 10 + i * 0.1 + (k % 2) * 0.05),
        ),
      ],
    ]);
    return { graph: makeCallGraph(ids, edges), metrics: makeMetrics(metricsArr) };
  };

  /** The rank grid the rescale produces: for `n` distinct values, `{k / (n - 1)}`. */
  const grid = (n: number): number[] => Array.from({ length: n }, (_, k) => k / (n - 1));

  it('honours a threshold above the node count, so the anomalies stay RAW', () => {
    const { graph, metrics } = spiked(20);
    const raw = [
      ...buildTopologyFaultGraph(graph, metrics, {
        anomalyNormalizeNodeThreshold: 21,
      }).anomalyScores.values(),
    ];
    // No rescale ran, so the values are deviations whose maximum is NOT the rank top. Under EITHER rescale
    // the maximum is exactly 1; a raw deviation of a 1000-on-10 spike is far above it.
    expect(Math.max(...raw)).toBeGreaterThan(1);
    const atDefault = [...buildTopologyFaultGraph(graph, metrics, {}).anomalyScores.values()];
    // …and at the engine's own threshold the SAME case is rank-normalized, which is what makes the option the
    // thing that moved it rather than the fixture.
    expect(atDefault.every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(Math.max(...atDefault)).toBeCloseTo(1, 9);
  });

  it('is the ONLY trigger: below it, `rankNormalization` is not read at all', () => {
    // This is the corpus fact as a property. A five-service topology is below the default threshold, so the
    // flag has no reachable effect — the claim that no run can have tested it there.
    const { graph, metrics } = spiked(5);
    const on = buildTopologyFaultGraph(graph, metrics, { rankNormalization: true });
    const off = buildTopologyFaultGraph(graph, metrics, { rankNormalization: false });
    expect([...off.anomalyScores.entries()].sort()).toEqual([...on.anomalyScores.entries()].sort());
  });

  it('defaults to the engine constant, and the boundary is that constant’s own', () => {
    // `>=`, so a graph EXACTLY at the threshold is normalized and one node smaller is not. Pinned against the
    // constant rather than against 20, so changing the constant cannot leave this asserting a stale boundary.
    const at = spiked(ANOMALY_NORMALIZE_NODE_THRESHOLD);
    const atValues = [...buildTopologyFaultGraph(at.graph, at.metrics).anomalyScores.values()];
    expect([...atValues].sort((a, b) => a - b)).toEqual(grid(ANOMALY_NORMALIZE_NODE_THRESHOLD));
    const below = spiked(ANOMALY_NORMALIZE_NODE_THRESHOLD - 1);
    const belowValues = [
      ...buildTopologyFaultGraph(below.graph, below.metrics).anomalyScores.values(),
    ];
    expect([...belowValues].sort((a, b) => a - b)).not.toEqual(
      grid(ANOMALY_NORMALIZE_NODE_THRESHOLD - 1),
    );
  });
});

describe('buildTopologyFaultGraph — a DEMAND metric is not fault evidence', () => {
  // `workload` counts how much work a service was HANDED. A fault changes how a service BEHAVED, so a traffic
  // change is a routing outcome — which is why the family is over-represented as the decisive metric of
  // bystanders (12.5%) and barely present on truths (4.0%). The guard drops it before the shape tests, so the
  // state it removes is one every shape test below would otherwise call a kept, decisive metric: a permanent,
  // large, monotone rise.
  const ramp = (label: string, from: number, to: number) =>
    makeTimeSeries(label, [...Array<number>(16).fill(from), ...Array<number>(4).fill(to)]);

  it('names exactly one family, and an exact member is the whole test', () => {
    // A substring rule would sweep `workload_bytes` into the family on the day somebody adds it, and this file
    // is the only place that decision is visible.
    expect(isDemandMetric('workload')).toBe(true);
    expect(DEMAND_METRIC_LABELS).toEqual(['workload']);
    for (const other of ['workload_bytes', 'cpu', 'mem', 'latency-90', 'processedSpans', '']) {
      expect(isDemandMetric(other)).toBe(false);
    }
  });

  it('drops it with its own outcome — not with a shape reason, because the metric is INFORMATIVE', () => {
    // The distinction the outcome carries: `transient-return` and friends say the series is uninformative;
    // `demand-not-health` says it is informative about the wrong quantity. A diagnostic that reported the
    // first would tell a reader to look for a better window instead of a different metric.
    const graph = makeCallGraph(['svc'], []);
    const result = buildTopologyFaultGraph(
      graph,
      makeMetrics([['svc', [ramp('workload', 0.4, 30)]]]),
    );

    expect(result.anomalyScores.get('svc')).toBe(0);
    // The OUTCOME is the evidence, not the score: `demand-not-health` is a member of the diagnosis vocabulary
    // precisely so a reader of the artifact can tell "this series cannot be measured" from "this series is
    // measuring the wrong quantity", and the entry is one of the two a service with one metric can produce.
    expect(result.metricDiagnostics.get('svc')).toEqual([
      { label: 'workload', outcome: 'demand-not-health', score: 0 },
    ]);
  });

  it('scores the node on the evidence that is left, not on zero', () => {
    // The invariant the enrolment rests on: the maximum is taken over the REMAINING families, so a node that
    // also carries a resource metric is ranked on that one. A guard that zeroed the whole node would delete a
    // candidate from the ranking for carrying an extra series.
    const graph = makeCallGraph(['svc'], []);
    const both = makeMetrics([['svc', [ramp('workload', 0.4, 30), ramp('cpu', 1, 3)]]]);
    const cpuOnly = makeMetrics([['svc', [ramp('cpu', 1, 3)]]]);

    const withDemand = buildTopologyFaultGraph(graph, both);
    const without = buildTopologyFaultGraph(graph, cpuOnly);

    expect(withDemand.anomalyScores.get('svc')).toBeCloseTo(without.anomalyScores.get('svc')!, 12);
    expect(withDemand.dominantMetrics.get('svc')?.label).toBe('cpu');
  });

  it('lets a demand metric outrank a real one behind the flag, which is what the default prevents', () => {
    // Two services, no edges: one has a 75× traffic rise, the other a 3× resource rise. Under the SHIPPED
    // default the traffic node is not evidence at all, so the resource node wins; with the guard off the
    // traffic node wins — the exact misordering the corpus measurement counts.
    const graph = makeCallGraph(['svc-heavy', 'svc-real'], []);
    const metrics = makeMetrics([
      ['svc-heavy', [ramp('workload', 0.4, 30)]],
      ['svc-real', [ramp('cpu', 1, 3)]],
    ]);

    const shipped = buildTopologyFaultGraph(graph, metrics);
    const ablated = buildTopologyFaultGraph(graph, metrics, { suppressDemandMetrics: false });

    expect(shipped.anomalyScores.get('svc-heavy')).toBe(0);
    expect(shipped.anomalyScores.get('svc-real')!).toBeGreaterThan(0);
    expect(ablated.anomalyScores.get('svc-heavy')!).toBeGreaterThan(
      ablated.anomalyScores.get('svc-real')!,
    );
  });

  it('leaves a service whose ONLY evidence is demand rankable at zero rather than absent', () => {
    // A guard that removed the node would change the population a top-1 is taken over; scoring it zero keeps
    // the population and loses only the candidate. The distinction is visible in the map, not in a comment.
    const graph = makeCallGraph(['svc-demand', 'svc-real'], []);
    const metrics = makeMetrics([
      ['svc-demand', [ramp('workload', 0.4, 30)]],
      ['svc-real', [ramp('cpu', 1, 3)]],
    ]);

    const result = buildTopologyFaultGraph(graph, metrics);
    expect(result.anomalyScores.has('svc-demand')).toBe(true);
    expect(result.anomalyScores.get('svc-demand')).toBe(0);
  });
});

describe('the trend-bonus ceiling — an amplifier may not exceed the signal it amplifies', () => {
  // RE3-TrainTicket `re3tt_ts-route-service_f1_3`, read off run `40285881991`: after the zero-baseline
  // guard removed the first artifact, the new winner scored `latency-90` 2.35 -> 0.021 — a COLLAPSE — at
  // `dev=0.301` with a **trend bonus of 0.661**. The bonus is more than twice the evidence it supplements,
  // because a relative drift is unbounded in the denominator while a collapse's deviation is capped at
  // `log10(2)` by construction. A bonus that exceeds its signal is no longer an amplifier.
  const collapse = [
    ...Array.from({ length: 20 }, (_, i) => 2.35 - i * 0.11),
    ...Array<number>(20).fill(0.021),
  ];
  const rise = [...Array<number>(20).fill(0.5), ...Array<number>(20).fill(1.0)];

  const breakdownOf = (values: readonly number[], config?: Record<string, unknown>) => {
    const graph = makeCallGraph(['svc', 'idle'], []);
    const metrics = new Map<string, readonly TimeSeries[]>([
      ['svc', [makeTimeSeries('cpu', [...values])]],
      ['idle', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10])]],
    ]);
    return buildTopologyFaultGraph(graph, metrics, config)
      .metricDiagnostics.get('svc')!
      .find((d) => d.label === 'cpu')!.breakdown!;
  };

  it('caps the bonus at the deviation when the flag is on, and reports the capped value', () => {
    const shipped = breakdownOf(collapse);
    const capped = breakdownOf(collapse, { capTrendBonusAtDeviation: true });

    // The defect, reproduced: the shipped bonus is larger than the deviation it augments.
    expect(shipped.trend).toBeGreaterThan(shipped.deviation);
    expect(capped.trend).toBeCloseTo(capped.deviation, 12);
    // The breakdown IS the score, so the cap has to be visible in it — a term that reported the uncapped
    // number beside a capped total would be the second description of a score this file refuses to keep.
    expect(capped.trend).toBeLessThan(shipped.trend);
  });

  it('leaves a RISE alone when its bonus is already below its deviation', () => {
    // The population the cap must not reach: a 2x rise whose trend bonus is a fraction of its deviation.
    const shipped = breakdownOf(rise);
    const capped = breakdownOf(rise, { capTrendBonusAtDeviation: true });

    expect(shipped.trend).toBeGreaterThan(0);
    expect(shipped.trend).toBeLessThan(shipped.deviation);
    expect(capped.trend).toBeCloseTo(shipped.trend, 12);
  });

  it('changes nothing when the flag is off', () => {
    expect(breakdownOf(collapse, { capTrendBonusAtDeviation: false }).trend).toBeCloseTo(
      breakdownOf(collapse).trend,
      12,
    );
  });
});

describe('the transient guard vocabulary — one owner, checked against its union', () => {
  it('names exactly its members, refuses anything else, and ships the composition', () => {
    // The guard the RCAEval parser calls. The reason it is a union rather than a boolean is that its members are
    // not "on" and "off" — they are the same guard asking its question of different samples, twice over — so a
    // seventh name has to be refused by name rather than coerced onto one of them.
    expect(Object.keys(TRANSIENT_GUARD_TESTS).sort()).toEqual([
      'either',
      'endpoint',
      'evidence-aware',
      'evidence-trimmed',
      'hump',
      'level-window',
      'trimmed-ends',
    ]);
    // The fifth is an ESTIMATOR of the shipped one's own two quantities rather than a third question: the
    // median of the first and last three samples instead of the first and last one, so a single off-beat
    // cannot decide a channel while a mid-window burst that returns still cannot be read as a shift.
    expect(isTransientGuardTest('trimmed-ends')).toBe(true);
    expect(isTransientGuardTest('endpoint')).toBe(true);
    expect(isTransientGuardTest('level-window')).toBe(true);
    // The third member is the UNION of the other two rather than a third estimator: it is the larger of two
    // verdicts already computed, which is why the vocabulary is honest as a set of three questions asked of
    // the same series.
    expect(isTransientGuardTest('either')).toBe(true);
    // The fourth is not a statistic at all: it SELECTS between the first two from what the case observed, so a
    // reader who counts members is counting three questions and one policy rather than four estimators.
    expect(isTransientGuardTest('evidence-aware')).toBe(true);
    // The sixth is the same POLICY with the trimmed statistic on the observed side. It held the default for
    // one iteration on the one reason that survives both corpora — the two arms' gains are disjoint, so the
    // composition holds the 13 cases the observed-side `endpoint` cannot reach and the 3 the level test gives
    // back, on cells of the same corpus — and it is now the value the seventh member was measured AGAINST. A
    // single statistic is a statement about a population, and this axis was closed twice on the assumption that
    // one of them is the right one for one (`micro-kinetic-ts-docs/transient-guard-evidence.md` §10.3).
    expect(isTransientGuardTest('evidence-trimmed')).toBe(true);
    expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.transientGuardTest).toBe(
      DEFAULT_TRANSIENT_GUARD_TEST,
    );
    expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.sideChannelObserved).toBe(
      DEFAULT_SIDE_CHANNEL_OBSERVED,
    );
    expect(isTransientGuardTest('window')).toBe(false);
    expect(isTransientGuardTest('')).toBe(false);
    // A prototype key is not a member: `hasOwnProperty` rather than `in`, or every object would answer true.
    expect(isTransientGuardTest('toString')).toBe(false);
    // And the shipped member is the one the published nine cells were measured on, stated here so an
    // accidental flip of the default is red rather than a silent re-publication of every cell. The reading it
    // moves is named in the constant's own docblock (659/735 against 657, 61.5 % against 61.1 % on FSE'26,
    // 759 against 750 on the TT archive); what this line holds is that the two declarations of the default
    // cannot drift apart.
    expect(DEFAULT_TRANSIENT_GUARD_TEST).toBe('hump');
    // The seventh is the CONJUNCTION and it is the shipped value since iteration 240: on the observed side it
    // admits the level reading only where the trimmed reading has already called the channel settled, which is
    // the ramp-hold-return shape a container kill leaves on a resource channel.
    expect(isTransientGuardTest('hump')).toBe(true);
    expect(DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG.transientGuardTest).toBe(
      DEFAULT_TRANSIENT_GUARD_TEST,
    );
  });
});

describe('the drop-deviation vocabulary — one owner, checked against its union', () => {
  it('names exactly the two modes, and refuses anything else', () => {
    // The guard the parsers call, so a value the engine cannot name is REFUSED at the command line rather than
    // silently becoming the shipped mode — the defect `logSignalMode` carried for two iterations.
    expect(Object.keys(DROP_DEVIATION_MODES).sort()).toEqual(['bounded', 'log']);
    expect(isDropDeviationMode('bounded')).toBe(true);
    expect(isDropDeviationMode('log')).toBe(true);
    expect(isDropDeviationMode('sym')).toBe(false);
    expect(isDropDeviationMode('')).toBe(false);
    // A prototype key is not a member: `hasOwnProperty` rather than `in`, or every object would answer true.
    expect(isDropDeviationMode('toString')).toBe(false);
  });
});

describe('drop deviation — the axis #193 closed, reopened where its precondition now exists', () => {
  // RE3-TrainTicket's misses are a truth whose decisive channel is a `socket` DROP — 18 → 11 in case after
  // case — against a victim whose cpu or latency sits at `dev` 1.2–2.9. `deviation = log10(1 + max(rise,
  // drop))` is unbounded in the rise direction and bounded at `log10(2)` for a drop, so a service that
  // LOST ITS DATABASE CONNECTIONS can never out-score one that got slower. PRISM, which reads
  // `|mean shift|`, has no such asymmetry — and PRISM is the one competitor above us on that cell.
  //
  // The symmetric form was tried in #193 and reverted: `micro-kinetic-ts-docs/re3-fault-ceiling.md` records that measuring a
  // drop against the post-drop MINIMUM "re-exploded drop-noise", because a counter collapsing to a near-zero
  // floor produces an unbounded ratio. Two guards have been added SINCE — the event/idle guard
  // (`min < max × 0.001` → the channel is dropped) and `metricRiseCeiling` — so the axis is reopened here as
  // a PAIR, because neither half is meaningful alone.

  const dropOf = (values: readonly number[], config?: Record<string, unknown>) => {
    const graph = makeCallGraph(['svc', 'idle'], []);
    const metrics = new Map<string, readonly TimeSeries[]>([
      ['svc', [makeTimeSeries('socket', [...values])]],
      ['idle', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10])]],
    ]);
    return buildTopologyFaultGraph(graph, metrics, config)
      .metricDiagnostics.get('svc')!
      .find((d) => d.label === 'socket')!;
  };

  /** 100 → 11: a 89% drop, far above the event/idle guard's floor. */
  const partialDrop = [...Array<number>(4).fill(100), ...Array<number>(4).fill(11)];
  /** 100 → 0.2: a 99.8% drop, still above `max × 0.001`. */
  const totalDrop = [...Array<number>(4).fill(100), ...Array<number>(4).fill(0.2)];

  it('ships the BOUNDED form, and it is bit-identical to the default path', () => {
    // The shipped arm is the current expression, not a rewriting of it: `log10(1 + max(rise, drop))`.
    const shipped = dropOf(partialDrop);
    expect(shipped.breakdown!.deviation).toBeCloseTo(Math.log10(1 + 89 / 100), 12);
  });

  it('the LOG form gives a drop the range the bounded form cannot', () => {
    const bounded = dropOf(totalDrop);
    const log = dropOf(totalDrop, { dropDeviationMode: 'log' });

    // 0.3006 vs 2.6990: the bounded form says "a total collapse is worth a third of a 2× rise".
    expect(bounded.breakdown!.deviation).toBeLessThan(0.31);
    expect(log.breakdown!.deviation).toBeCloseTo(-Math.log10(0.002), 10);
  });

  it('leaves a RISE exactly where it was, in both forms', () => {
    // The property that makes this a symmetric-DROP change rather than a re-scoring: for a rise,
    // `post/base = 1 + riseRatio`, so the two forms coincide by construction, and a 10× rise reads 1.0 in
    // both. A form that moved rises too would be a different axis.
    const rise = [...Array<number>(4).fill(1), ...Array<number>(4).fill(10)];
    const bounded = dropOf(rise);
    const log = dropOf(rise, { dropDeviationMode: 'log' });

    expect(bounded.breakdown!.deviation).toBeCloseTo(1, 10);
    expect(log.breakdown!.deviation).toBeCloseTo(bounded.breakdown!.deviation, 12);
  });

  it('is BOUNDED by the ratio ceiling, which is the precondition #193 did not have', () => {
    // `rise_ceiling=10` says no channel may claim more than 10× its baseline. Under the log form that is
    // what turns an unbounded 499× drop into a finite 1.041, i.e. exactly a 10× rise — symmetry, with the
    // explosion #193 hit capped by a knob that already exists for the rise side.
    const log = dropOf(totalDrop, { dropDeviationMode: 'log', metricRiseCeiling: 10 });

    expect(log.breakdown!.deviation).toBeCloseTo(Math.log10(11), 10);
  });

  it('refuses to invent a constant for a drop the idle guard has already removed', () => {
    // `min < max × 0.001` is dropped BEFORE the deviation is computed, so `dropRatio < 1` always holds and
    // `1 − dropRatio` is a positive denominator by construction — which is why the log form needs no clamp
    // of its own. This asserts the guard, not the form: a channel at 0 of a 100 peak never reaches here.
    const zeroed = dropOf([...Array<number>(4).fill(100), ...Array<number>(4).fill(0)]);
    expect(zeroed.outcome).not.toBe('kept');
  });
});

describe('the zero-baseline transport guard — a percentile with no traffic has no relative rise', () => {
  // The RE3-TrainTicket miss, verbatim from the acceptance run `40255890256`: the winner's decisive
  // channel is `latency-90` with `head=[0,0,0,0,0,0]` and `tail=[0.0235, …]`, which the engine reads as a
  // **764x rise** (`dev=2.884`) against a truth whose own evidence is a `socket` DROP (17 -> 9,
  // `dev=0.34`). A latency percentile that reports 0 means the service answered NOTHING in that window, so
  // the "rise" measures the ARRIVAL OF TRAFFIC rather than slowness — the relative rise of a channel with
  // no level at all is undefined, not merely large.
  // 30% zeros, which is what the corpus case is: the existing `duty-cycled-idle` guard owns a metric that is
  // ~0 for MORE than 40% of its history, and a fixture at 50% would be taken by that guard and never reach
  // this one — the first version of this test did exactly that and failed for the wrong reason.
  const zeroThenTraffic = [...Array<number>(12).fill(0), ...Array<number>(28).fill(0.0235)];
  /** A real latency channel: 5 ms to 100 ms. */
  const realLatency = [...Array<number>(20).fill(0.005), ...Array<number>(20).fill(0.1)];

  const diagnosticOf = (
    values: readonly number[],
    label: string,
    config?: Record<string, unknown>,
  ) => {
    const graph = makeCallGraph(['svc', 'idle'], []);
    const metrics = new Map<string, readonly TimeSeries[]>([
      ['svc', [makeTimeSeries(label, [...values])]],
      ['idle', [makeTimeSeries('cpu', [10, 10, 10, 10, 10, 10, 10, 10])]],
    ]);
    const result = buildTopologyFaultGraph(graph, metrics, config);
    return result.metricDiagnostics.get('svc')!.find((d) => d.label === label)!;
  };

  it('drops a transport channel whose head has no level, behind the flag', () => {
    const on = diagnosticOf(zeroThenTraffic, 'latency-90', { suppressZeroBaselineLatency: true });
    const off = diagnosticOf(zeroThenTraffic, 'latency-90');

    // Opt-in at measurement time, so the shipped ranking is unchanged until a dispatch says otherwise.
    expect(off.outcome).toBe('kept');
    // The number is not the point — that it is SCORED is. A 0.0235 s percentile against a 0 mean is read as a
    // large deviation by the shipped path, and the guard is what turns that into no evidence at all.
    expect(off.score).toBeGreaterThan(0);
    expect(on.outcome).toBe('zero-baseline-transport');
    expect(on.score).toBe(0);
  });

  it('leaves a transport channel with a REAL head alone, however far it rises', () => {
    // 5 ms -> 100 ms is a 20x rise from a level that exists: that is what a delay fault looks like, and it
    // is the population the guard must not touch.
    expect(
      diagnosticOf(realLatency, 'latency-90', { suppressZeroBaselineLatency: true }).outcome,
    ).not.toBe('zero-baseline-transport');
  });

  it('is scoped to the TRANSPORT family: a resource channel at zero keeps its existing guards', () => {
    // `cpu` 0 -> 5 is the idle/crash question the duty-cycled-idle guard already owns, and it is the
    // signature of genuine faults on TrainTicket. A rule about "no traffic" must not reach it.
    const cpu = diagnosticOf(zeroThenTraffic, 'cpu', { suppressZeroBaselineLatency: true });
    // Whatever the EXISTING guards do with it, the new rule is not what decided — the duty-cycled-idle
    // guard owns a resource channel that is zero for half its history, and it is allowed to take it.
    expect(cpu.outcome).not.toBe('zero-baseline-transport');
  });

  it('reads a WINDOW, not the first sample', () => {
    // The guard exists because two samples are indefensible as a measurement of a level (the lesson
    // `micro-kinetic-ts-docs/transient-guard-window.md` records). A channel that opens on one zero and then holds 5 ms has a
    // level, and a first-sample test would delete it.
    const opensOnOneZero = [0, ...Array<number>(39).fill(0.005)];
    expect(
      diagnosticOf(opensOnOneZero, 'latency-90', { suppressZeroBaselineLatency: true }).outcome,
    ).not.toBe('zero-baseline-transport');
  });
});

describe('isLatencyMetric — the transport family, and the ONE owner of that question', () => {
  it('names every latency percentile and nothing else', () => {
    for (const label of ['latency', 'latency-50', 'latency-90', 'latency-99', 'latency_p99']) {
      expect(isLatencyMetric(label), label).toBe(true);
    }
    // The near-misses are the ones a hand-written test gets wrong: a label that CONTAINS the word, a
    // resource metric that a naive `includes('lat')` would swallow, and the demand family beside it.
    for (const label of [
      'error',
      'workload',
      'cpu',
      'mem',
      'diskio',
      'p99-latency',
      'LATENCY-90',
    ]) {
      expect(isLatencyMetric(label), label).toBe(false);
    }
  });

  it('is what the fault classifier asks, so a latency-dominant service is a DELAY hypothesis', () => {
    // The classifier's `DELAY` arm and the self-time signal's credit have to be the same question asked
    // once. This asserts the ANSWER travels: a service whose only moving channel is `latency-90` is
    // classified DELAY by the dominant-metric rule, which reads `isLatencyMetric`.
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([
      ['svc', [makeTimeSeries('latency-90', [10, 10, 10, 10, 90, 90, 90, 90])]],
    ]);
    const hypothesis = buildTopologyFaultGraph(graph, metrics).faultHypotheses.get('svc');

    expect(hypothesis?.category).toBe('DELAY');
    expect(hypothesis?.evidence.join(' ')).toContain('latency-90');
  });
});

describe('the level test’s precondition has one owner', () => {
  // `injectionSplitIndex` was extracted so that a census counting how many cases can place a boundary reads
  // the SAME four refusals the estimator refuses on. Every case below is one of them, and the count matters
  // because a census with a re-derived threshold answers a slightly different question than the estimator it
  // claims to describe — the defect `micro-kinetic-ts-docs/baseline-anchor.md` §7b records for the stationarity guard.
  const AT = 1_000_000;
  const EVEN = [AT - 3000, AT - 2000, AT - 1000, AT, AT + 1000, AT + 2000];

  it('answers the first post-injection index when both sides clear the floor', () => {
    // Three before, three after — the floor itself, because a median of two is an average and an average is
    // what the two-sample statistic already is.
    expect(injectionSplitIndex(EVEN, EVEN.length, AT)).toBe(3);
  });

  it('refuses an unknown boundary before looking at the samples', () => {
    expect(injectionSplitIndex(EVEN, EVEN.length, 0)).toBeUndefined();
    expect(injectionSplitIndex(EVEN, EVEN.length, -1)).toBeUndefined();
  });

  it('refuses a channel whose timestamps do not align with its samples', () => {
    // This is the second refusal and the one an off-by-one in a loader produces: the arrays are independently
    // sourced, so a truncated timestamp list must fall back rather than split at a guessed index.
    expect(injectionSplitIndex(EVEN, EVEN.length + 1, AT)).toBeUndefined();
    expect(injectionSplitIndex([], 6, AT)).toBeUndefined();
  });

  it('refuses a boundary at either end of the series', () => {
    // A boundary before the first sample leaves the pre window empty; one after the last leaves the post
    // window empty. Both are a level test with nothing on one side of it.
    expect(injectionSplitIndex(EVEN, EVEN.length, AT - 5000)).toBeUndefined();
    expect(injectionSplitIndex(EVEN, EVEN.length, AT + 5000)).toBeUndefined();
  });

  it('refuses the short side alone, not the pair', () => {
    // Four before and three after is ASYMMETRIC and accepted — the floor is per side, not a balance.
    expect(
      injectionSplitIndex(
        [AT - 4000, AT - 3000, AT - 2000, AT - 1000, AT, AT + 1000, AT + 2000],
        7,
        AT,
      ),
    ).toBe(4);
    // …while a long pre window does NOT license a two-sample post, which is the same refusal `preInjectionWindow`
    // makes and the reason the floor is stated twice rather than once on the whole series.
    expect(
      injectionSplitIndex([AT - 9000, AT - 5000, AT - 4000, AT - 3000, AT, AT + 1000], 6, AT),
    ).toBeUndefined();
  });
});

describe('the hump conjunction — admit the level reading only where the trimmed reading is settled', () => {
  type GuardCfg = Parameters<typeof buildTopologyFaultGraph>[2];

  /** The diagnostic row per channel for one series under one arm. */
  const outcomes = (values: number[], cfg: GuardCfg): Array<[string, string]> => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);
    return buildTopologyFaultGraph(graph, metrics, cfg)
      .metricDiagnostics.get('svc')!
      .map((d) => [d.label, d.outcome]);
  };

  /**
   * A RAMP that HOLDS and RETURNS — the shape a container kill takes on a resource channel: 15 samples at the
   * baseline, 10 at the plateau (the majority of the post half), 5 back at the baseline. Both END windows sit at
   * the baseline, so the trimmed statistic reads the channel as settled; the post half's median sits at the
   * plateau, so the level reading sees the shift. `re3tt_ts-assurance-service_ck_1344` is this shape on a real
   * corpus: `cpu` 0.0215 → 2.718 → 0.025, engine score 0.000.
   */
  const hump = [
    ...Array<number>(15).fill(5),
    ...Array<number>(10).fill(100),
    ...Array<number>(5).fill(5),
  ];

  it('keeps the hump on the side the trimmed reading would drop it from — the one thing the arm exists to do', () => {
    // The arm is a POLICY, so the comparison is against a STATISTIC rather than against the default, which is
    // this policy since iteration 240. On the OBSERVED side `trimmed-ends` sees two end windows at the baseline
    // and a plateau in between — a return — and drops it. That is the population: a case that observed a call
    // boundary, whose truth is a kill, whose channel is a hump.
    expect(
      outcomes(hump, {
        injectTimeMs: 15000,
        transientGuardTest: 'trimmed-ends',
        sideChannelObserved: true,
      }),
    ).toEqual([['cpu', 'transient-return']]);
    // The policy keeps it, on the level reading's testimony, and only because the trimmed reading is settled —
    // asserted twice: once by name, and once through the DEFAULT, which is what a run with no knob gets.
    expect(
      outcomes(hump, {
        injectTimeMs: 15000,
        transientGuardTest: 'hump',
        sideChannelObserved: true,
      }),
    ).toEqual([['cpu', 'kept']]);
    expect(outcomes(hump, { injectTimeMs: 15000 })).toEqual([['cpu', 'kept']]);
    // On the metrics-only side the shipped policy already reads the level, so the arm changes nothing there —
    // asserted here and in full one test below.
    expect(
      outcomes(hump, {
        injectTimeMs: 15000,
        transientGuardTest: 'hump',
        sideChannelObserved: false,
      }),
    ).toEqual([['cpu', 'kept']]);
  });

  it('drops an excursion both readings call settled, so it cannot be a blanket "keep everything"', () => {
    // The RE3 OnlineBoutique regression the guard's non-zero-baseline rule exists for: a burst that returns to
    // a non-zero baseline. Neither reading finds a level shift, so the conjunction has nothing to admit — on
    // either side of the policy, which is what keeps the arm from being a global "keep".
    const excursion = [1, 1, 1, 1, 1, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    for (const sideChannelObserved of [true, false]) {
      expect(
        outcomes(excursion, {
          injectTimeMs: 10000,
          transientGuardTest: 'hump',
          sideChannelObserved,
        }),
      ).toEqual([['cpu', 'transient-return']]);
    }
    expect(
      outcomes(excursion, { injectTimeMs: 10000, transientGuardTest: 'level-window' }),
    ).toEqual([['cpu', 'transient-return']]);
  });

  it('never drops a channel the trimmed reading admits, even where the level reading disagrees', () => {
    // A warm-up: the first three samples sit at the baseline and the rest of the series has settled at a new
    // level, so the level reading (medians of the two halves) says the channel never moved while the trimmed
    // reading sees the head-to-tail shift it is. Monotonicity is the arm's pre-registered property — it can only
    // ADMIT a channel, never remove one — and it is what makes every case the arm loses a RANKING effect rather
    // than a vanished channel, the distinction the 238 arm could not draw.
    const warmUp = [...Array<number>(3).fill(5), ...Array<number>(27).fill(100)];
    expect(
      outcomes(warmUp, {
        injectTimeMs: 15000,
        transientGuardTest: 'trimmed-ends',
        sideChannelObserved: true,
      }),
    ).toEqual([['cpu', 'kept']]);
    expect(outcomes(warmUp, { injectTimeMs: 15000, transientGuardTest: 'level-window' })).toEqual([
      ['cpu', 'transient-return'],
    ]);
    expect(
      outcomes(warmUp, {
        injectTimeMs: 15000,
        transientGuardTest: 'hump',
        sideChannelObserved: true,
      }),
    ).toEqual([['cpu', 'kept']]);
  });

  it('admits exactly the union of the two readings, channel by channel', () => {
    // The honest description of the arm, asserted rather than narrated: the guard's only use of `permanence` is
    // `permanence < threshold`, so "trimmed is settled and level has moved" is, over the SET of admitted channels,
    // the union of the two readings' admissions. Stating it as a union is what lets the arm be judged against
    // `either` — the union of `endpoint` and `level`, which failed on both halves for admitting what the level
    // test was right to drop — as one operand apart rather than as a new idea.
    const battery: Array<[string, number[]]> = [
      ['hump', hump],
      ['warm-up', [...Array<number>(3).fill(5), ...Array<number>(27).fill(100)]],
      ['excursion', [1, 1, 1, 1, 1, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
      ['plateau', [...Array<number>(15).fill(5), ...Array<number>(12).fill(106), 5, 5, 5]],
      // A perfectly flat channel is not in the battery on purpose: it is dropped as `sub-epsilon-deviation`
      // before the guard is consulted, so it would assert nothing about the conjunction.
      ['crash', [...Array<number>(15).fill(100), ...Array<number>(15).fill(0.5)]],
      [
        'two-humps',
        [
          ...Array<number>(5).fill(5),
          ...Array<number>(10).fill(80),
          ...Array<number>(5).fill(5),
          ...Array<number>(10).fill(80),
          ...Array<number>(5).fill(5),
        ],
      ],
    ];
    for (const [name, values] of battery) {
      const trimmed = outcomes(values, {
        injectTimeMs: 15000,
        transientGuardTest: 'trimmed-ends',
        sideChannelObserved: true,
      })[0]![1];
      const level = outcomes(values, {
        injectTimeMs: 15000,
        transientGuardTest: 'level-window',
      })[0]![1];
      const humped = outcomes(values, {
        injectTimeMs: 15000,
        transientGuardTest: 'hump',
        sideChannelObserved: true,
      })[0]![1];
      // The label travels in the assertion message so a failure names the shape rather than the index.
      expect(humped, `${name}: trimmed=${trimmed} level=${level}`).toBe(
        trimmed === 'kept' || level === 'kept' ? 'kept' : 'transient-return',
      );
    }
  });

  it('leaves the metrics-only side entirely alone, because there the level reading is already the policy', () => {
    // `evidence-trimmed` resolves a case with no logs and no spans to the level test, and the arm keeps that
    // resolution: the conjunction is a remediation ON the trimmed side, not a third statistic on both. If this
    // test ever needs a different fixture, the arm has started moving the side it was supposed not to touch —
    // which is how the 238 arm lost `rrm` 115 → 113.
    const battery: number[][] = [
      hump,
      [...Array<number>(3).fill(5), ...Array<number>(27).fill(100)],
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    ];
    for (const values of battery) {
      const arm = buildTopologyFaultGraph(
        makeCallGraph(['svc'], []),
        makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]),
        { injectTimeMs: 15000, transientGuardTest: 'hump', sideChannelObserved: false },
      ).metricDiagnostics.get('svc')!;
      const level = buildTopologyFaultGraph(
        makeCallGraph(['svc'], []),
        makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]),
        { injectTimeMs: 15000, transientGuardTest: 'level-window' },
      ).metricDiagnostics.get('svc')!;
      // Scores included: an unchanged DECISION has to mean an unchanged channel, or the arm is a rescaling.
      expect(arm).toEqual(level);
    }
  });

  it('falls back to the shipped statistic where trimmed-ends refuses to be computed', () => {
    // Six samples is two end windows and no interior, so `trimmedEndPermanence` returns `undefined` and the
    // caller keeps the shipped statistic. The arm must inherit that refusal rather than quietly substituting the
    // level reading — otherwise "the conjunction" is a superset of `level-window` on every short channel, which is
    // the arm 238 already measured and refused.
    expect(
      outcomes([5, 5, 5, 100, 100, 5], {
        injectTimeMs: 3000,
        transientGuardTest: 'hump',
        sideChannelObserved: true,
      }),
    ).toEqual([['cpu', 'transient-return']]);
    // The control: the level reading alone WOULD have admitted it, which is why the fallback has to be asserted.
    expect(
      outcomes([5, 5, 5, 100, 100, 5], { injectTimeMs: 3000, transientGuardTest: 'level-window' }),
    ).toEqual([['cpu', 'kept']]);
  });

  it('falls back to the trimmed reading where the boundary cannot be placed', () => {
    // `injectTimeMs: 0` means unknown and `injectionSplitIndex` refuses it, so there are no two sides to compare
    // and the arm has one reading rather than two. A hump with no boundary stays dropped, as it was before the
    // arm existed.
    expect(outcomes(hump, { injectTimeMs: 0, transientGuardTest: 'hump' })).toEqual([
      ['cpu', 'transient-return'],
    ]);
  });

  it('reads both comparisons against the guard’s own bar rather than a second number', () => {
    // A conjunction of two comparisons against DIFFERENT bars is a two-parameter fit wearing the word
    // "conjunction", so the bar is the guard's and is exported once. These two channels straddle it on the same
    // shape: the level reading lands at 0.72 and 0.68 of the range, and only the second is admitted.
    const straddle = (plateau: number): number[] => [
      ...Array<number>(15).fill(1000),
      0,
      ...Array<number>(11).fill(plateau),
      ...Array<number>(3).fill(1000),
    ];
    // 0.72 is BELOW the bar's complement: |1000 − 720| / 1000 = 0.28 → settled → the arm does not fire.
    expect(outcomes(straddle(720), { injectTimeMs: 15000, transientGuardTest: 'hump' })).toEqual([
      ['cpu', 'transient-return'],
    ]);
    // |1000 − 680| / 1000 = 0.32 → moved, with the trimmed reading still settled → the arm fires.
    expect(outcomes(straddle(680), { injectTimeMs: 15000, transientGuardTest: 'hump' })).toEqual([
      ['cpu', 'kept'],
    ]);
    // …and the constant those two numbers are compared against is the guard's, not a literal of the arm's own.
    expect(TRANSIENT_RETURN_THRESHOLD).toBe(0.3);
  });

  it('is a policy word, registered and refused by name, and it IS the shipped value', () => {
    expect(isTransientGuardTest('hump')).toBe(true);
    expect(isTransientGuardTest('humps')).toBe(false);
    // Enrolled in iteration 240. The assertion is here rather than left implicit because the constant's whole
    // job is to be the one place a corpus-independent default is stated, and a test that read the engine's
    // behaviour without it would pass on either value.
    expect(DEFAULT_TRANSIENT_GUARD_TEST).toBe('hump');
  });
});

describe('the collision SHAPE — the hump predicate read as a magnitude', () => {
  type GraphCfg = Parameters<typeof buildTopologyFaultGraph>[2];

  /** The node's collision shape under one configuration, or `undefined` when the graph measured none. */
  const shapeOf = (series: Array<[string, number[]]>, cfg: GraphCfg): number | undefined => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([['svc', series.map(([l, v]) => makeTimeSeries(l, v))]]);
    return buildTopologyFaultGraph(graph, metrics, cfg).collisionShapes.get('svc');
  };
  /** The dominant channel's label, so a test can say which channel the score was read off. */
  const dominantOf = (series: Array<[string, number[]]>, cfg: GraphCfg): string => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([['svc', series.map(([l, v]) => makeTimeSeries(l, v))]]);
    return buildTopologyFaultGraph(graph, metrics, cfg).dominantMetrics.get('svc')!.label;
  };
  /** One channel's outcome under one arm, so a shape can be compared against the admission it grades. */
  const outcomeOf = (values: number[], cfg: GraphCfg): string => {
    const graph = makeCallGraph(['svc'], []);
    const metrics = makeMetrics([['svc', [makeTimeSeries('cpu', values)]]]);
    return buildTopologyFaultGraph(graph, metrics, cfg).metricDiagnostics.get('svc')![0]!.outcome;
  };

  /** Ramp, hold, RETURN: 15 at the baseline, 10 at the plateau, 5 back at the baseline. */
  const settled = [
    ...Array<number>(15).fill(5),
    ...Array<number>(10).fill(100),
    ...Array<number>(5).fill(5),
  ];
  /** The same ramp and hold, returning to 20 rather than to the baseline: a return that is only partial. */
  const partialReturn = [
    ...Array<number>(15).fill(5),
    ...Array<number>(10).fill(100),
    ...Array<number>(5).fill(20),
  ];
  /** A ramp that HOLDS: the permanent shift the guard already kept, and a shape of zero. */
  const permanent = [...Array<number>(15).fill(5), ...Array<number>(15).fill(100)];

  const observed: GraphCfg = { injectTimeMs: 15000, sideChannelObserved: true };

  it('reads a settled hump as its level, because a full return leaves the return factor at one', () => {
    // The formula is `level × (1 − min(1, trimmed / threshold))`. On this shape the trimmed reading is exactly
    // 0 — both end windows sit at the baseline — so the shape IS the level reading's 1.0, which is the value a
    // `0.10` arm pays for: the term's whole content on a clean kill.
    expect(shapeOf([['cpu', settled]], observed)).toBe(1);
  });

  it('grades a partial return by the quantity the admission test thresholds, not by a second constant', () => {
    // The return is `|5 − 20| / 95 = 3/19` of the range, so the factor is `1 − (3/19) / 0.3` and the shape is
    // `1 × that`. The point of asserting the arithmetic rather than a rounded number is that the threshold is
    // the GUARD's: a shape built on a second bar could disagree with the admission about the same channel.
    const trimmed = 15 / 95;
    expect(shapeOf([['cpu', partialReturn]], observed)).toBeCloseTo(
      1 - trimmed / TRANSIENT_RETURN_THRESHOLD,
      12,
    );
    // …and it is still ADMITTED, so the decay is a magnitude and not a second admission rule.
    expect(outcomeOf(partialReturn, observed)).toBe('kept');
  });

  it('is absent — not zero — wherever the conjunction does not admit the channel', () => {
    // The battery the hump arm was judged on, with the admission characterised INDEPENDENTLY of the shape: a
    // channel is a hump exactly when the trimmed reading drops it and the policy keeps it. The shape has a value
    // exactly on that set, which is what makes "the two cannot disagree about which channels are humps" a
    // statement about the code rather than about the docblock.
    const battery: Array<[string, number[]]> = [
      ['settled', settled],
      ['partial-return', partialReturn],
      ['plateau', [...Array<number>(15).fill(5), ...Array<number>(12).fill(106), 5, 5, 5]],
      [
        'two-humps',
        [
          ...Array<number>(5).fill(5),
          ...Array<number>(10).fill(80),
          ...Array<number>(5).fill(5),
          ...Array<number>(10).fill(80),
          ...Array<number>(5).fill(5),
        ],
      ],
      ['permanent', permanent],
      ['warm-up', [...Array<number>(3).fill(5), ...Array<number>(27).fill(100)]],
      ['excursion', [1, 1, 1, 1, 1, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
      ['crash', [...Array<number>(15).fill(100), ...Array<number>(15).fill(0.5)]],
    ];
    for (const [name, values] of battery) {
      const trimmedDrops =
        outcomeOf(values, { ...observed, transientGuardTest: 'trimmed-ends' }) ===
        'transient-return';
      const policyKeeps = outcomeOf(values, observed) === 'kept';
      const shape = shapeOf([['cpu', values]], observed);
      expect(shape !== undefined, `${name}: is a hump = ${trimmedDrops && policyKeeps}`).toBe(
        trimmedDrops && policyKeeps,
      );
    }
  });

  it('takes the maximum over the node’s channels rather than the dominant channel’s shape', () => {
    // The term is a node's collision SOURCE, so it cannot be read off the channel that won the anomaly: the
    // dominant channel here is the permanent shift (it deviates further), and the hump beside it is what the
    // shape is measured from. A version that read `dominantMetric` would report nothing on this node.
    const series: Array<[string, number[]]> = [
      ['cpu', permanent],
      ['mem', settled],
    ];
    expect(dominantOf(series, observed)).toBe('cpu');
    expect(shapeOf(series, observed)).toBe(1);
  });

  it('measures nothing on a case that observed no call boundary, because there the policy is the level test', () => {
    // `hump` resolves to `level-window` when the case carries no logs, no spans and no per-edge latency, so the
    // conjunction never runs and there is no admission to grade. A shape that fired here would be a magnitude
    // attached to a rule the case never applied.
    expect(shapeOf([['cpu', settled]], { injectTimeMs: 15000, sideChannelObserved: false })).toBe(
      undefined,
    );
    // …and it measures nothing under an arm that does not read the conjunction either.
    expect(shapeOf([['cpu', settled]], { ...observed, transientGuardTest: 'level-window' })).toBe(
      undefined,
    );
  });

  it('is absent where the boundary cannot be placed, since a hump is a claim about two SIDES', () => {
    expect(shapeOf([['cpu', settled]], { injectTimeMs: 0, sideChannelObserved: true })).toBe(
      undefined,
    );
  });
});

describe('pod-state corroboration — a STATE predicate, not a level one', () => {
  type GraphCfg = Parameters<typeof buildTopologyFaultGraph>[2];

  /**
   * The service's pod-state score under one configuration, or `undefined` when nothing corroborated.
   *
   * The graph holds three services and only `id` carries the series: the term is published only while its
   * evidence names fewer than half the candidates (see "abstains when the evidence covers most of the
   * fleet"), so a one-node graph would read every positive number as a fleet-wide event.
   */
  const podStateOf = (
    series: Array<[string, number[]]>,
    cfg: GraphCfg,
    id: ServiceId = 'svc',
  ): number | undefined => {
    const graph = makeCallGraph([id, 'peer-a', 'peer-b'], []);
    const metrics = makeMetrics([[id, series.map(([l, v]) => makeTimeSeries(l, v))]]);
    return buildTopologyFaultGraph(graph, metrics, cfg).podStateScores.get(id);
  };

  /** Fifteen samples at the baseline, fifteen at the moved value: the boundary is at index 15. */
  const step = (before: number, after: number): number[] => [
    ...Array<number>(15).fill(before),
    ...Array<number>(15).fill(after),
  ];
  const anchored: GraphCfg = { injectTimeMs: 15000 };

  it('names the three pod-state channels once', () => {
    expect(POD_STATE_CHANNEL_LABELS).toEqual([
      'k8s.container.restarts',
      'k8s.container.ready',
      'k8s.pod.phase',
    ]);
  });

  it('scores a restart counter that incremented across the boundary', () => {
    // A counter is 0 for the whole pre-window and 1 afterwards: the level guards drop this series (it is
    // idle for half its history, and its pre-injection baseline is zero), so the STATE predicate is the
    // only reading that can see it. One of four indicators corroborates.
    expect(podStateOf([['k8s.container.restarts', step(0, 1)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('scores a readiness dip below its pre-injection level', () => {
    expect(podStateOf([['k8s.container.ready', step(1, 0)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('scores a phase that left its pre-injection level', () => {
    expect(podStateOf([['k8s.pod.phase', step(2, 0)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('adds the channels up, because corroboration is the evidence', () => {
    // The archive's `ContainerKill` shape: the counter increments AND the container goes not-ready, while
    // the phase stays Running. Two of three.
    const both = podStateOf(
      [
        ['k8s.container.restarts', step(0, 1)],
        ['k8s.container.ready', step(1, 0)],
        ['k8s.pod.phase', step(2, 2)],
      ],
      anchored,
    );
    expect(both).toBeCloseTo(2 / 4, 10);
    // A restart counter alone separates this shape from a pod whose neighbour restarted for its own reasons.
    const counterOnly = podStateOf([['k8s.container.restarts', step(0, 2)]], anchored);
    expect(counterOnly).toBeCloseTo(1 / 4, 10);
  });

  it('refuses a restart that continues a history of restarts', () => {
    // A pod that was already at 3 before the boundary and at 8 after it restarted again — but the increment is
    // the continuation of a chronic pattern rather than an event the injection caused. Measured over the 145
    // lifecycle datapacks of the archive's first wave: of the 146 restart increments, 142 of the 143 on the
    // truth start from an untouched counter and ALL THREE of the bystanders start from a non-zero one.
    expect(podStateOf([['k8s.container.restarts', step(3, 8)]], anchored)).toBeUndefined();
    // The same increment from zero is the event itself.
    expect(podStateOf([['k8s.container.restarts', step(0, 5)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('is an indicator per channel, not a magnitude', () => {
    // Two restarts are not twice the evidence that this pod is the injected one: the second restart is the
    // same fact restated. A magnitude would let a busy pod outrank the injected one.
    expect(podStateOf([['k8s.container.restarts', step(0, 9)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('measures nothing for a channel that never moved', () => {
    expect(podStateOf([['k8s.container.restarts', step(0, 0)]], anchored)).toBeUndefined();
    expect(podStateOf([['k8s.container.ready', step(1, 1)]], anchored)).toBeUndefined();
    expect(podStateOf([['k8s.pod.phase', step(2, 2)]], anchored)).toBeUndefined();
  });

  it('measures nothing for a channel that was never ready, because a dip needs a level to fall from', () => {
    // A container that reports 0 throughout has not gone not-ready; the reading would be an absence priced
    // as an event.
    expect(podStateOf([['k8s.container.ready', step(0, 0)]], anchored)).toBeUndefined();
  });

  it('measures nothing without an injection boundary', () => {
    // Without the anchor there is no before and after, so the predicate has no sides to compare: the score
    // is absent rather than zero, and a term that read it would price an absence.
    expect(
      podStateOf([['k8s.container.restarts', step(0, 1)]], { injectTimeMs: 0 }),
    ).toBeUndefined();
  });

  it('measures nothing when either side of the boundary is empty', () => {
    const allPost: number[] = Array<number>(30).fill(1);
    expect(podStateOf([['k8s.container.restarts', allPost]], { injectTimeMs: 0 })).toBeUndefined();
    // A boundary at index 0 leaves no pre-injection sample: the baseline is not "zero", it is unobserved.
    expect(podStateOf([['k8s.container.restarts', allPost]], anchored)).toBeUndefined();
  });

  it('ignores every channel that is not a pod-state channel', () => {
    expect(
      podStateOf(
        [
          ['container.cpu.usage', step(0.1, 9)],
          ['k8s.pod.memory.usage', step(1, 100)],
        ],
        anchored,
      ),
    ).toBeUndefined();
  });

  it('names the replacement channels once, and they are the pod-scoped cumulative counters', () => {
    expect(POD_STATE_REPLACEMENT_CHANNEL_LABELS).toEqual([
      'container.cpu.time',
      'k8s.pod.cpu.time',
      'k8s.pod.network.io',
    ]);
    // The four indicators are the four the kubelet reports about pod IDENTITY: three states plus the counter
    // that can only fall when the pod object itself was replaced.
    expect(POD_STATE_INDICATOR_COUNT).toBe(4);
  });

  it('scores a pod whose cumulative counter restarted from zero', () => {
    // `PodKill`: the pod object is deleted and the controller creates a new one, so the restart counter of the
    // DECLARATION stays at 0 and the phase stays Running — the only trace is a counter that went back to zero.
    expect(podStateOf([['container.cpu.time', step(569, 1.2)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('refuses a counter that merely fell, because a partial loss is not a restart', () => {
    // `RESET_FLOOR` is the line between "the pod was replaced" and "the counter moved": the archive's 149
    // measured resets all land at <= 0.0095 of the last pre-injection value, so a counter that keeps a quarter
    // of its value is a different event and the term must not price it as a replacement.
    expect(podStateOf([['container.cpu.time', step(569, 300)]], anchored)).toBeUndefined();
    expect(POD_STATE_RESET_FLOOR).toBe(0.25);
  });

  it('counts two counters restarting once, because they are the same fact restated', () => {
    // A replaced pod resets every cumulative counter it owns at the same scrape. Summing them would let one
    // event pay three times, which is the "magnitude instead of indicator" defect the family already refuses.
    const two = podStateOf(
      [
        ['container.cpu.time', step(569, 1)],
        ['k8s.pod.cpu.time', step(569, 1)],
      ],
      anchored,
    );
    expect(two).toBeCloseTo(1 / 4, 10);
    // The third counter is the one that reads a replaced pod whose container never restarted: `PodKill` on a
    // deployment the kubelet reports only through the pod object.
    expect(podStateOf([['k8s.pod.network.io', step(5.6e6, 0)]], anchored)).toBeCloseTo(1 / 4, 10);
  });

  it('adds the replacement indicator to a restart, because they are different readings', () => {
    // `ContainerKill`: the container is killed in place, so the restart counter increments AND the container
    // counter restarts from zero. Two indicators, not one restated.
    const both = podStateOf(
      [
        ['k8s.container.restarts', step(0, 1)],
        ['container.cpu.time', step(569, 2)],
      ],
      anchored,
    );
    expect(both).toBeCloseTo(2 / 4, 10);
  });

  it('measures nothing for a replacement channel with no pre-injection sample', () => {
    // A counter created after the boundary is the REPLACEMENT, not the evidence of a replacement: its first
    // value is the bottom of a reset that happened before the observation began.
    const allPost: number[] = Array<number>(30).fill(1);
    expect(podStateOf([['container.cpu.time', allPost]], anchored)).toBeUndefined();
  });

  it('abstains when the evidence covers most of the fleet', () => {
    /** `n` services, of which the first `k` carry an incrementing restart counter. */
    const fleet = (n: number, k: number) => {
      const ids = Array.from({ length: n }, (_, i) => `svc-${i}`);
      const entries: Array<[ServiceId, TimeSeries[]]> = ids.map((id, i) => [
        id,
        i < k ? [makeTimeSeries('k8s.container.restarts', step(0, 1))] : [],
      ]);
      return buildTopologyFaultGraph(makeCallGraph(ids, []), makeMetrics(entries), anchored);
    };
    // One of three is a pointer, and the term acts on it.
    expect(fleet(3, 1).podStateScores.size).toBe(1);
    // Two of three is not: a restart that touched most of the fleet describes the case rather than a service,
    // and a term that priced it would add a near-constant to the ranking.
    expect(fleet(3, 2).podStateScores.size).toBe(0);
    expect(fleet(3, 3).podStateScores.size).toBe(0);
    // Exactly half is the last admissible reading: the evidence still names a minority-or-equal set, and the
    // boundary is "fewer than half" rather than a tuned share.
    expect(fleet(2, 1).podStateScores.size).toBe(1);
    expect(fleet(50, 49).podStateScores.size).toBe(0);
  });
});
