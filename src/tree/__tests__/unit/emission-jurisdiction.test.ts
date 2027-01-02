/**
 * The emission term's jurisdiction, measured two ways: on the order it produces, and on the engine.
 *
 * The unit half pins the ORDER with fixtures small enough that every position can be argued for: the margin is a
 * quarter of the term's largest measured contribution, it protects an unmeasured leader inside it, and a measured
 * lead beyond it still takes the head. The engine half runs the corpus shape in miniature and asserts the same two
 * properties through `TreePruner`.
 *
 * @module __tests__/unit/emission-jurisdiction
 */

import { describe, expect, it } from 'vitest';
import type { CallEdge, MetricMap, ServiceNode, TimeSeries } from '../../../core/index.js';
import {
  DEFAULT_EMISSION_WEIGHT,
  EMISSION_JURISDICTION_MARGIN_FRACTION,
  orderWithEmissionJurisdiction,
  TreePruner,
  type EmissionJurisdictionRow,
} from '../../index.js';

const row = (
  serviceId: string,
  score: number,
  baseScore: number,
  measured: boolean,
): EmissionJurisdictionRow => ({ serviceId, score, baseScore, measured });

const ids = (rows: readonly EmissionJurisdictionRow[]): string[] => rows.map((r) => r.serviceId);

describe('orderWithEmissionJurisdiction', () => {
  it('orders by the term when every candidate is measured', () => {
    // The promoted case, in miniature: `carts` emits 0.339 per request against `front-end`'s 0.096, so the term
    // lifts it above a node that wins on its own anomaly alone. With both nodes measurable the term decides.
    const ordered = orderWithEmissionJurisdiction([
      row('front-end', 2.026, 2.026, true),
      row('carts', 2.6, 1.157, true),
    ]);
    expect(ids(ordered)).toEqual(['carts', 'front-end']);
  });

  it('leaves the base order alone when no candidate is measured', () => {
    // An inert term must cost nothing: the map is empty, so every `score` equals its `baseScore` and the answer
    // is the score ranking.
    const ordered = orderWithEmissionJurisdiction([
      row('b', 1.5, 1.5, false),
      row('a', 2.0, 2.0, false),
      row('c', 0.9, 0.9, false),
    ]);
    expect(ids(ordered)).toEqual(['a', 'b', 'c']);
  });

  it('protects an unmeasured leader while the measured lead is inside the margin', () => {
    // `front-end` is measured and carries 0.5 of emission; the margin is a quarter of that, 0.125. `cartservice`
    // is unmeasured at 2.4, so its key is 2.525 against `front-end`'s 2.5: the lead is inside the margin and the
    // absence is not overturned.
    const ordered = orderWithEmissionJurisdiction([
      row('cartservice', 2.4, 2.4, false),
      row('front-end', 2.5, 2.0, true),
    ]);
    expect(ids(ordered)).toEqual(['cartservice', 'front-end']);
  });

  it('lets a measured node pass an unmeasured leader once its lead clears the margin', () => {
    // Same pair, one hundredth lower on the unmeasured side: its key is 2.475 against 2.5, so the measured
    // lead clears the margin and the term decides. The boundary is a property of scores, not of which rule won.
    const ordered = orderWithEmissionJurisdiction([
      row('cartservice', 2.35, 2.35, false),
      row('front-end', 2.5, 2.0, true),
    ]);
    expect(ids(ordered)).toEqual(['front-end', 'cartservice']);
  });

  it('reads the margin from the LARGEST measured contribution, not from the nearest rival', () => {
    // `m2` awarded 4.0, so the margin is 1.0 (a quarter of it) even though `m1` awarded only 1.0. The unmeasured
    // `u` at 5.0 gets key 6.0: it stays above `m1` at 5.5. A rule that priced the margin from `m1` would read
    // 0.25 and let `m1` overtake `u`; the term's own largest stake is the scale.
    const ordered = orderWithEmissionJurisdiction([
      row('u', 5.0, 5.0, false),
      row('m1', 5.5, 4.5, true),
      row('m2', 5.0, 1.0, true),
    ]);
    expect(ids(ordered)).toEqual(['u', 'm1', 'm2']);
  });

  it('degenerates to the score order when the measured contribution is zero', () => {
    // A measured ZERO is still membership, but it awards nothing: the largest contribution is 0, the margin is
    // 0, and every row is ordered by score exactly as if the map were empty.
    const ordered = orderWithEmissionJurisdiction([
      row('b', 1.0, 1.0, true),
      row('a', 2.0, 2.0, false),
      row('c', 0.5, 0.5, true),
    ]);
    expect(ids(ordered)).toEqual(['a', 'b', 'c']);
  });

  it('breaks a key tie by service id, including at the exact margin boundary', () => {
    // `b` is measured and awarded 4.0 (margin 1.0), so its key is 3.0; `a` is unmeasured at 2.0 with the same
    // key 3.0. The comparator's second key decides: `a` first regardless of the order the array arrives in.
    const rows = [row('b', 3.0, -1.0, true), row('a', 2.0, 2.0, false)];
    expect(ids(orderWithEmissionJurisdiction(rows))).toEqual(['a', 'b']);
    expect(ids(orderWithEmissionJurisdiction([...rows].reverse()))).toEqual(['a', 'b']);
  });

  it('is independent of the caller’s array order', () => {
    // The same candidates handed over in a different array order must produce the same answer, because a slice's
    // iteration order is not a ranking.
    const rows = [
      row('D', 9.0, 2.0, true),
      row('C', 3.0, 3.0, false),
      row('B', 4.0, 4.0, true),
      row('A', 5.0, 5.0, false),
    ];
    expect(ids(orderWithEmissionJurisdiction(rows))).toEqual(
      ids(orderWithEmissionJurisdiction([...rows].reverse())),
    );
  });

  it('is a permutation: same members, same length', () => {
    const rows = [
      row('a', 3.0, 1.0, true),
      row('b', 1.0, 3.0, true),
      row('c', 2.0, 2.0, false),
      row('d', 4.0, 0.5, false),
    ];
    const ordered = orderWithEmissionJurisdiction(rows);
    expect(ordered).toHaveLength(rows.length);
    expect(new Set(ids(ordered))).toEqual(new Set(ids(rows)));
  });

  it('keeps duplicate ids distinct and returns the empty input untouched', () => {
    // A comparator on `(key, id)` has three outcomes; the third (`equal ids`) is reachable when two rows name the
    // same node, and the sort must not lose one of them.
    const duplicate = orderWithEmissionJurisdiction([
      row('same', 1.0, 1.0, false),
      row('same', 1.0, 1.0, false),
    ]);
    expect(ids(duplicate)).toEqual(['same', 'same']);
    expect(orderWithEmissionJurisdiction([])).toEqual([]);
  });

  it('ships the margin at the midpoint of its measured flat window', () => {
    expect(EMISSION_JURISDICTION_MARGIN_FRACTION).toBe(0.25);
  });
});

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

function ts(label: string, values: readonly number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, i) => i * 60_000),
    values: Float64Array.from(values),
    unit: 'count',
  };
}

/**
 * A step AT the injection: samples `0..at−1` hold `pre`, samples `at..11` hold `post`.
 *
 * The boundary is index 3 because the fixtures inject at 180000 with 60000 between samples, and the emission
 * term's post window is `[inject, inject + span)` — a step anywhere else lands in the wrong window and the
 * fixture would measure nothing (which is how the first draft of these tests failed).
 */
function step(pre: number, post: number, at = 3, n = 12): number[] {
  return [...Array<number>(at).fill(pre), ...Array<number>(n - at).fill(post)];
}

const INJECT = 180_000;

/**
 * `front-end` calls `carts`. Both carry a `cpu` step so both are candidates (an all-flat node is not in the pool
 * at all); `carts` carries the larger cpu rise, which is what the engine sees. Emission is added per test.
 */
function graphMetrics(extra: Record<string, readonly TimeSeries[]>): MetricMap {
  const map = new Map<string, readonly TimeSeries[]>();
  // `front-end` carries the LARGER cpu step, so it wins the base ranking — measured: 0.843 against 0.442. That
  // is the shape the corpus arm lost: the truth is ahead before the term speaks, and the term is what moves it.
  map.set('front-end', [ts('cpu', step(1, 12.0)), ...(extra['front-end'] ?? [])]);
  map.set('carts', [ts('cpu', step(1, 1.2)), ...(extra['carts'] ?? [])]);
  return map;
}

const callGraph = {
  nodes: new Map<string, ServiceNode>([
    ['front-end', node('front-end')],
    ['carts', node('carts')],
  ]),
  edges: [edge('front-end', 'carts')],
  systemLoad: 0.3,
};

/** `carts` emits 0.34 errors per request after the injection and none before — a source, per `Δλ`. */
const cartsEmits = {
  carts: [ts('error', step(0, 340)), ts('workload', step(1000, 1000))],
};

/** `front-end` emits 0.09 per request — a tenth of `carts`' rate, and measurable. */
const frontEndEmits = {
  'front-end': [ts('error', step(0, 216)), ts('workload', step(2400, 2400))],
};

describe('TreePruner under the emission term', () => {
  it('promotes the measured emitter when every candidate is measured', () => {
    // Both nodes carry both channels, so the term has jurisdiction over both and `carts` — the larger Δλ — takes
    // rank 1 even though `front-end` wins the base anomaly. The weight is large enough that the term dominates,
    // which is the point: the case is decided by the instrument, exactly as `re3ss_carts_f1_1` was.
    const pruner = new TreePruner({ emissionWeight: 50 });
    const graph = pruner.buildFaultGraph(
      callGraph,
      graphMetrics({ ...cartsEmits, ...frontEndEmits }),
      {
        injectTimeMs: INJECT,
      },
    );
    const results = pruner.analyze(graph, 2);
    expect(results[0]!.serviceId).toBe('carts');
  });

  it('does not overturn a leader the map cannot measure while the lead is inside the margin', () => {
    // The only difference from the test above: `front-end` has no `error` channel, which is `cartservice`'s
    // situation in `re3ob_cartservice_f1_1`. At the shipped weight the term's largest award is `carts`'s 0.5, so
    // the margin is 0.125; `front-end` (`0.843` base + `0.125` = `0.968`) still leads `carts` (`0.442` base +
    // `0.5` = `0.942`) and the ranking is left alone.
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(callGraph, graphMetrics(cartsEmits), {
      injectTimeMs: INJECT,
    });
    const results = pruner.analyze(graph, 2);
    expect(results[0]!.serviceId).toBe('front-end');
    // And the term is still READ, so the ranking is not protected by the weight being ignored: `carts` carries a
    // non-zero emission contribution while `front-end`'s is an absence.
    const carts = results.find((r) => r.serviceId === 'carts')!;
    const frontEnd = results.find((r) => r.serviceId === 'front-end')!;
    expect(carts.terms?.find((t) => t.name === 'emission')?.contribution).toBeGreaterThan(0);
    expect(frontEnd.terms?.find((t) => t.name === 'emission')?.cause).toBe('INPUT_ENTRY_ABSENT');
  });

  it('lets a measured emitter take the head when its stake clears the unmeasured leader’s margin', () => {
    // The other side of the boundary, on the same graph: at a large weight (`50`) `carts` is awarded 50 while
    // the margin is a quarter of that (`12.5`), so `front-end`'s `0.843 + 12.5 = 13.343` no longer holds back
    // `carts`'s `0.442 + 50`. The margin is proportional to the term's own stake, not a fixed veto.
    const pruner = new TreePruner({ emissionWeight: 50 });
    const graph = pruner.buildFaultGraph(callGraph, graphMetrics(cartsEmits), {
      injectTimeMs: INJECT,
    });
    const results = pruner.analyze(graph, 2);
    expect(results[0]!.serviceId).toBe('carts');
  });

  it('breaks a tie between equal scores by service id, on the shipped configuration', () => {
    // The comparator the jurisdiction path shares with the plain one has two keys, and the second only fires on an
    // exact tie. Two independent nodes with the SAME series score identically by construction, so this is the one
    // fixture that can reach the tie-break: without it the engine's order would be the array order, and a ranking
    // that depends on which map entry a caller happened to insert first is not reproducible.
    // A shared, FLAT child gives both candidates the same topology as well as the same series, so nothing
    // distinguishes them and the tie is exact; `quiet` itself never enters the pool.
    const tie = {
      nodes: new Map<string, ServiceNode>([
        ['zeta', node('zeta')],
        ['mike', node('mike')],
        ['alpha', node('alpha')],
        ['quiet', node('quiet')],
      ]),
      edges: [edge('alpha', 'quiet'), edge('mike', 'quiet'), edge('zeta', 'quiet')],
      systemLoad: 0.3,
    };
    const same: MetricMap = new Map([
      ['zeta', [ts('cpu', step(1, 3))]],
      ['mike', [ts('cpu', step(1, 3))]],
      ['alpha', [ts('cpu', step(1, 3))]],
      ['quiet', [ts('cpu', step(1, 1))]],
    ]);
    // Both comparators are exercised: the shipped one runs the jurisdiction's own ordering, and `w = 0` runs the
    // plain score sort — a tie that only one of them breaks by id would be a tie the other breaks by insertion.
    for (const pruner of [new TreePruner(), new TreePruner({ emissionWeight: 0 })]) {
      const graph = pruner.buildFaultGraph(tie, same, { injectTimeMs: INJECT });
      expect(pruner.analyze(graph, 3).map((r) => r.serviceId)).toEqual(['alpha', 'mike', 'zeta']);
    }
  });

  it('reaches the engine at the shipped default, and does not exist at zero', () => {
    // The ternary a previous revision moved: the DEFAULT now carries the term. What a fixture can check about that is
    // that the default is FORWARDED rather than merely declared — a weight with three owners is the defect
    // the rank-normalization-default-audit benchmark note records — so the shipped run is compared to the explicit arm and to
    // the `w = 0` control, on the same case.
    expect(DEFAULT_EMISSION_WEIGHT).toBe(0.5);
    const shipped = new TreePruner();
    const shippedGraph = shipped.buildFaultGraph(
      callGraph,
      graphMetrics({ ...cartsEmits, ...frontEndEmits }),
      { injectTimeMs: INJECT },
    );
    const shippedResults = shipped.analyze(shippedGraph, 2);
    expect(shippedGraph.emissionScores?.size).toBe(2);
    // The contribution is the weight times the share, at the shipped configuration: `carts` carries the case's
    // largest `Δλ`, so its share is 1 and the contribution is the weight itself.
    const cartsEmission = shippedResults
      .find((r) => r.serviceId === 'carts')!
      .terms!.find((t) => t.name === 'emission')!;
    expect(cartsEmission.contribution).toBeCloseTo(0.5, 12);
    // `front-end` emits a tenth as much per request, so the term reads 27% of the weight on it — the term is
    // doing arithmetic on a population, not switching a flag.
    expect(
      shippedResults
        .find((r) => r.serviceId === 'front-end')!
        .terms!.find((t) => t.name === 'emission')!.contribution,
    ).toBeCloseTo((0.5 * (216 / 2400)) / (340 / 1000), 9);

    const explicit = new TreePruner({ emissionWeight: 0.5 });
    const explicitGraph = explicit.buildFaultGraph(
      callGraph,
      graphMetrics({ ...cartsEmits, ...frontEndEmits }),
      { injectTimeMs: INJECT },
    );
    expect(explicit.analyze(explicitGraph, 2).map((r) => [r.serviceId, r.finalScore])).toEqual(
      shippedResults.map((r) => [r.serviceId, r.finalScore]),
    );

    const off = new TreePruner({ emissionWeight: 0 });
    const offGraph = off.buildFaultGraph(
      callGraph,
      graphMetrics({ ...cartsEmits, ...frontEndEmits }),
      {
        injectTimeMs: INJECT,
      },
    );
    expect(offGraph.emissionScores).toBeUndefined();
    expect(
      off
        .analyze(offGraph, 2)
        .find((r) => r.serviceId === 'carts')!
        .terms?.find((t) => t.name === 'emission')?.cause,
    ).toBe('WEIGHT_ZERO');
  });
});
