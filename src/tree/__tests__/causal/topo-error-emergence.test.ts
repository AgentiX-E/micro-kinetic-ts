/**
 * The topological deduction's ERROR-EMERGENCE guard, and the graph reading it consumes.
 *
 * ## The defect the guard addresses
 *
 * A caller whose own event-family channel emerged across the injection boundary — quiet before the fault,
 * active after it — carries direct evidence that it failed after the fault. The topological deduction
 * charges a caller by what its callees explain; an edge admitted on a response channel lets a callee whose
 * event channel never moved account for the caller's whole anomaly, and the caller is deleted from the pool.
 * On the RE1 golden panel that happens to `re1ss_orders_loss_4` and `re1ss_orders_loss_5`: `orders` emits
 * its first errors after injection while `payment`/`shipping` carry no error channel at all, and the
 * deduction zeros `orders`.
 *
 * ## What these tests pin
 *
 * 1. **Measurement precedes the guards.** A bursty error rate is usually dropped as `duty-cycled-idle`;
 *    the emergence reading is taken before that drop, so a dropped channel still reports its emergence.
 * 2. **Emergence is a strict boundary crossing.** It requires ≥ 1 sample on each side of `injectTimeMs`,
 *    `max(pre) ≤ 0` and `max(post) > 0`. An event channel active before the fault, an all-zero post window,
 *    a missing boundary, an empty side, and a non-event channel all decline.
 * 3. **Admission is a pair property.** An edge from an emerged caller to a non-emerged callee is withheld;
 *    every other combination behaves exactly as the shipped operator (absent map / empty set / emerged
 *    callee / non-emerged caller), on both closures and with the precedence rule still in force.
 *
 * @module __tests__/causal/topo-error-emergence
 */

import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  ServiceId,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import { buildTopologyFaultGraph } from '../../causal/topology-fault-graph.js';
import {
  deductExplainedAnomalies,
  TreePruner,
  type TopoDeductionInput,
  type TopoPrecedence,
} from '../../index.js';

// ── Fixtures ────────────────────────────────────────────────

const INJECT = 5000;

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

function series(label: string, values: number[], timestamps?: number[]): TimeSeries {
  const ts = timestamps ?? values.map((_, i) => i * 1000);
  return { label, timestamps: ts, values: new Float64Array(values), unit: 'ratio' };
}

function callGraphOf(ids: string[], edges: Array<[string, string]>): ServiceCallGraph {
  return {
    nodes: new Map<string, ServiceNode>(ids.map((id) => [id, node(id)])),
    edges: edges.map(([from, to]) => edge(from, to)),
    systemLoad: 0.3,
  };
}

/** Ten samples at 1 s spacing: `pre` covers t < 5000, `post` covers t ≥ 5000. */
function split(pre: number[], post: number[], label = 'error'): TimeSeries {
  return series(label, [...pre, ...post]);
}

const QUIET_PRE = [0, 0, 0, 0, 0];

function emerges(
  metrics: MetricMap,
  options: Parameters<typeof buildTopologyFaultGraph>[2] = {},
): Set<string> {
  const graph = buildTopologyFaultGraph(callGraphOf(['a'], []), metrics, {
    injectTimeMs: INJECT,
    ...options,
  });
  return new Set(graph.errorEmergence);
}

// ── Graph reading ──────────────────────────────────────────

describe('buildTopologyFaultGraph — errorEmergence reading', () => {
  it('records a node whose event channel crosses from all-zero to positive at the boundary', () => {
    const metrics: MetricMap = new Map([['a', [split(QUIET_PRE, [0, 8, 0, 0, 0])]]]);
    expect(emerges(metrics).has('a')).toBe(true);
  });

  it('records the emergence even when the duty-cycle guard drops the channel as duty-cycled-idle', () => {
    // Post window is 80 % near-zero → the channel is dropped by `duty-cycled-idle`, and the reading taken
    // before any guard still sees the boundary crossing.
    const metrics: MetricMap = new Map([['a', [split(QUIET_PRE, [8, 0, 0, 0, 0])]]]);
    const graph = buildTopologyFaultGraph(callGraphOf(['a'], []), metrics, {
      injectTimeMs: INJECT,
    });
    expect(graph.errorEmergence.has('a')).toBe(true);
    const diagnostics = graph.metricDiagnostics.get('a') ?? [];
    expect(diagnostics.find((d) => d.label === 'error')?.outcome).toBe('duty-cycled-idle');
  });

  it('declines when the event channel was already active before the boundary', () => {
    const metrics: MetricMap = new Map([['a', [split([1, 1, 1, 1, 1], [2, 2, 2, 2, 2])]]]);
    expect(emerges(metrics).has('a')).toBe(false);
  });

  it('declines when the post window never leaves zero', () => {
    const metrics: MetricMap = new Map([['a', [split(QUIET_PRE, [0, 0, 0, 0, 0])]]]);
    expect(emerges(metrics).has('a')).toBe(false);
  });

  it('declines when the boundary is unknown or zero', () => {
    const metrics: MetricMap = new Map([['a', [split(QUIET_PRE, [0, 8, 0, 0, 0])]]]);
    expect(
      new Set(buildTopologyFaultGraph(callGraphOf(['a'], []), metrics, {}).errorEmergence).has('a'),
    ).toBe(false);
    expect(
      new Set(
        buildTopologyFaultGraph(callGraphOf(['a'], []), metrics, { injectTimeMs: 0 })
          .errorEmergence,
      ).has('a'),
    ).toBe(false);
  });

  it('declines when one side of the boundary has no samples', () => {
    const late = new Map([['a', [split(QUIET_PRE, [8], 'error')]]]);
    // Boundary after every sample: no post side.
    expect(
      new Set(
        buildTopologyFaultGraph(callGraphOf(['a'], []), late, { injectTimeMs: 99_000 })
          .errorEmergence,
      ).has('a'),
    ).toBe(false);
    // Boundary before every sample: no pre side.
    const early = new Map([
      ['a', [series('error', [8, 8, 8, 8, 8], [6000, 7000, 8000, 9000, 10000])]],
    ]);
    expect(
      new Set(
        buildTopologyFaultGraph(callGraphOf(['a'], []), early, { injectTimeMs: INJECT })
          .errorEmergence,
      ).has('a'),
    ).toBe(false);
    // The same early series with one pre sample does emerge once both sides exist.
    const straddle = new Map([
      ['a', [series('error', [0, 8, 8, 8, 8], [4000, 6000, 7000, 8000, 9000])]],
    ]);
    expect(
      new Set(
        buildTopologyFaultGraph(callGraphOf(['a'], []), straddle, { injectTimeMs: INJECT })
          .errorEmergence,
      ).has('a'),
    ).toBe(true);
  });

  it('declines for a non-event channel that rises from zero (latency is not an event family)', () => {
    const metrics: MetricMap = new Map([['a', [split(QUIET_PRE, [0, 8, 0, 0, 0], 'latency-90')]]]);
    expect(emerges(metrics).has('a')).toBe(false);
  });

  it('measures any label the run admits into the event family, and only then', () => {
    const metrics: MetricMap = new Map([
      ['a', [split(QUIET_PRE, [0, 8, 0, 0, 0], 'custom.errors')]],
    ]);
    expect(emerges(metrics).has('a')).toBe(false);
    expect(emerges(metrics, { eventExtraLabels: ['custom.errors'] }).has('a')).toBe(true);
  });

  it('reads the shipped http.response.error_rate spelling as an event family member', () => {
    const metrics: MetricMap = new Map([
      ['a', [split(QUIET_PRE, [0, 0.4, 0, 0, 0], 'http.response.error_rate')]],
    ]);
    expect(emerges(metrics).has('a')).toBe(true);
  });

  it('is a sparse set: a node with no metrics or no event channel is simply absent', () => {
    const metrics: MetricMap = new Map([
      ['a', []],
      ['b', [split(QUIET_PRE, [0, 0, 0, 0, 0], 'latency-90')]],
    ]);
    const graph = buildTopologyFaultGraph(callGraphOf(['a', 'b'], [['a', 'b']]), metrics, {
      injectTimeMs: INJECT,
    });
    expect(graph.errorEmergence.has('a')).toBe(false);
    expect(graph.errorEmergence.has('b')).toBe(false);
    expect(graph.errorEmergence.size).toBe(0);
  });
});

// ── Deduction guard ────────────────────────────────────────

function deductionInput(
  anomalies: Record<string, number>,
  edges: readonly CallEdge[],
  membership?: readonly ServiceId[],
): TopoDeductionInput {
  const ids = new Set([...Object.keys(anomalies), ...edges.flatMap((e) => [e.from, e.to])]);
  return {
    anomalies: new Map(Object.entries(anomalies)) as Map<ServiceId, number>,
    edges,
    propagationWeights: new Float64Array(edges.length).fill(1),
    dominantMetrics: new Map([...ids].map((id) => [id, { label: 'latency_p99' }])),
    ...(membership === undefined ? {} : { errorEmergence: new Set(membership) }),
  };
}

const deduct = (
  input: TopoDeductionInput,
  options: {
    rho?: number;
    gate?: number;
    closure?: 'max' | 'sum';
    precedence?: TopoPrecedence;
    scope?: 'all' | 'external' | 'caller';
  } = {},
) =>
  deductExplainedAnomalies(
    input,
    options.rho ?? 1,
    options.scope ?? 'external',
    options.gate ?? 0,
    options.closure ?? 'max',
    options.precedence ?? 'off',
    null,
  );

describe('deductExplainedAnomalies — error-emergence guard', () => {
  const oneEdge = [edge('a', 'b')];

  it('is shipped-exact when the map is absent: the callee explains the caller away', () => {
    const result = deduct(deductionInput({ a: 2, b: 4 }, oneEdge));
    expect(result.discounted.get('a')).toBe(0);
    expect(result.share.get('a')).toBe(1);
  });

  it('is shipped-exact when the set is empty', () => {
    const result = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, []));
    expect(result.discounted.get('a')).toBe(0);
    expect(result.share.get('a')).toBe(1);
  });

  it('withholds the charge when the caller emerged and the callee did not', () => {
    const result = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['a']));
    expect(result.discounted.get('a')).toBe(2);
    expect(result.share.get('a')).toBe(0);
    expect(result.explainer.has('a')).toBe(false);
  });

  it('keeps the charge when the callee emerged too, on the same evidence channel', () => {
    const result = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['a', 'b']));
    expect(result.discounted.get('a')).toBe(0);
    expect(result.share.get('a')).toBe(1);
    expect(result.explainer.get('a')?.via).toBe('b');
  });

  it('keeps the charge when the callee emerged and the caller did not (guard protects only emitters)', () => {
    const result = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['b']));
    expect(result.discounted.get('a')).toBe(0);
    expect(result.share.get('a')).toBe(1);
  });

  it('ignores callees that are not in the map instead of zeroing the explanation', () => {
    // b emerged and c did not; a emerged. Only b may explain a, under both closures.
    const edges = [edge('a', 'b'), edge('a', 'c')];
    const input = (closure: 'max' | 'sum') => {
      const base = deductionInput({ a: 3, b: 2, c: 5 }, edges, ['a', 'b']);
      return deduct(base, { closure });
    };
    // max: only b's weight 1 × anomaly 2 is admitted → capped 2 → charge 2 → a keeps 1.
    const max = input('max');
    expect(max.discounted.get('a')).toBe(1);
    expect(max.share.get('a')).toBeCloseTo(2 / 3);
    expect(max.explainer.get('a')).toEqual({ via: 'b', contribution: 2 });
    // sum: the non-emerged c is excluded from the sum too, so the sum is also 2.
    const sum = input('sum');
    expect(sum.discounted.get('a')).toBe(1);
    expect(sum.share.get('a')).toBeCloseTo(2 / 3);
  });

  it('does not let the guard bypass the onset precedence rule (both questions must admit the edge)', () => {
    const lateCallee: TopoDeductionInput = {
      ...deductionInput({ a: 2, b: 4 }, oneEdge, ['a', 'b']),
      onsets: new Map<ServiceId, number>([
        ['a', 5],
        ['b', 9],
      ]),
    };
    const withheld = deduct(lateCallee, { precedence: 'onset' });
    expect(withheld.discounted.get('a')).toBe(2);
    expect(withheld.share.get('a')).toBe(0);

    const earlyCallee: TopoDeductionInput = {
      ...deductionInput({ a: 2, b: 4 }, oneEdge, ['a', 'b']),
      onsets: new Map<ServiceId, number>([
        ['a', 9],
        ['b', 3],
      ]),
    };
    const charged = deduct(earlyCallee, { precedence: 'onset' });
    expect(charged.discounted.get('a')).toBe(0);
    expect(charged.share.get('a')).toBe(1);
  });

  it('the guard is independent of the precedence switch: off still withholds an emerged caller', () => {
    const input = deductionInput({ a: 2, b: 4 }, oneEdge, ['a']);
    expect(deduct(input, { precedence: 'off' }).discounted.get('a')).toBe(2);
    expect(deduct(input, { precedence: 'onset' }).discounted.get('a')).toBe(2);
  });

  it('reads the gate from the ADMITTED explanation, not the withheld one', () => {
    // a emerged, b did not; without the guard the explanation is 4/2 = 200 % and gate 1 would charge a
    // to zero. With the guard there is no admitted explanation, so the share is 0 and the gate refuses.
    const input = deductionInput({ a: 2, b: 4 }, oneEdge, ['a']);
    const result = deduct(input, { gate: 1 });
    expect(result.discounted.get('a')).toBe(2);
    expect(result.share.get('a')).toBe(0);

    // When the callee also emerged the gate reads the full share 1 and charges.
    const paired = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['a', 'b']), { gate: 1 });
    expect(paired.discounted.get('a')).toBe(0);
    expect(paired.share.get('a')).toBe(1);
  });

  it('leaves every non-emerged caller bit-identical to the unguarded run', () => {
    const anomalies = { a: 3, b: 2, c: 7 };
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')];
    const bare = deduct(deductionInput(anomalies, edges));
    const guarded = deduct(deductionInput(anomalies, edges, ['a', 'b', 'c']));
    for (const id of ['a', 'b', 'c']) {
      expect(guarded.discounted.get(id)).toBe(bare.discounted.get(id));
      expect(guarded.share.get(id)).toBe(bare.share.get(id));
    }
  });

  it('applies under the all and caller scopes as well as external', () => {
    for (const scope of ['all', 'caller', 'external'] as const) {
      const blocked = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['a']), { scope });
      expect(blocked.discounted.get('a'), scope).toBe(2);
      const allowed = deduct(deductionInput({ a: 2, b: 4 }, oneEdge, ['a', 'b']), { scope });
      expect(allowed.discounted.get('a'), scope).toBe(0);
    }
  });
});

// ── Pruner wiring ──────────────────────────────────────────

describe('TreePruner.buildFaultGraph — the reading reaches the graph', () => {
  it('carries errorEmergence from the topology builder through the returned graph', () => {
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(
      callGraphOf(['a', 'b'], [['a', 'b']]),
      new Map<string, readonly TimeSeries[]>([
        ['a', [split(QUIET_PRE, [0, 8, 0, 0, 0])]],
        ['b', [split(QUIET_PRE, [0, 0, 0, 0, 0], 'latency-50')]],
      ]),
      { injectTimeMs: INJECT },
    );
    expect(graph.errorEmergence?.has('a')).toBe(true);
    expect(graph.errorEmergence?.has('b')).toBe(false);
  });

  it('the operator runs the guard on the built graph without losing a ranked caller', () => {
    // `a` calls `b`; both carry a latency anomaly and only `a` emits errors after injection. Running the
    // shipped pruner with topoDiscount = 1 must still rank both nodes and must not zero `a` out of the pool.
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(
      callGraphOf(['a', 'b'], [['a', 'b']]),
      new Map<string, readonly TimeSeries[]>([
        [
          'a',
          [
            series('latency-90', [10, 10, 10, 10, 10, 400, 400, 400, 400, 400]),
            split(QUIET_PRE, [0, 8, 0, 0, 0]),
          ],
        ],
        ['b', [series('latency-90', [10, 10, 10, 10, 10, 400, 400, 400, 400, 400])]],
      ]),
      { injectTimeMs: INJECT },
    );
    const results = pruner.analyze(graph, 5);
    expect(results.map((r) => r.serviceId)).toContain('a');
    expect(results.map((r) => r.serviceId)).toContain('b');
  });
});
