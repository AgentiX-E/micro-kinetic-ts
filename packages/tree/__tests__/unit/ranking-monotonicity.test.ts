/**
 * The engine's own contract: the published order is the order of its published scores.
 *
 * ## What made this file necessary
 *
 * `docs/pass-ledger.md` splits a published cell into "the terms" and "the passes" by re-sorting a run's dump on its
 * own `score` field, and calls the difference the passes' contribution. That baseline assumes the engine's answer is
 * the arg-max of its scores BEFORE either pass runs. Reading `RE1` — a suite with **no traces at all** and **no
 * fault-free band**, so neither pass can act — 31 of its 375 cases publish an order its printed scores do not
 * explain, by margins up to 0.53 (`re1ob_checkoutservice_loss_3`: `paymentservice` at −0.322 published above
 * `checkoutservice` at +0.208).
 *
 * Two explanations are possible and this file separates them: either the engine reorders below the passes (a defect
 * in what the ranking key is), or it does not, and the reordering happens between `analyze` and the artifact.
 *
 * ## Why fixtures can answer it
 *
 * The contract is local: `analyze` sorts one list by one number and then applies two permutations, each of which has
 * an explicit guard. A fixture that switches both guards off and measures monotonicity tests the sort itself — and a
 * sort that is not monotone on four nodes is not going to become monotone on sixty-four. What this file CANNOT prove
 * is that the real corpus hits some other reordering path; that is the second half of the pre-registration, and it is
 * stated as such rather than papered over.
 *
 * @module __tests__/unit/ranking-monotonicity
 */

import type {
  CallEdge,
  MetricMap,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '@agentix-e/micro-kinetic-core';
import { TreePruner } from '@agentix-e/micro-kinetic-tree';
import { describe, expect, it } from 'vitest';

const INJECT = 300_000;

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

/** Five samples before the injection, three after — the shortest window the pruner's profile will read. */
function step(before: number, after: number): TimeSeries {
  const values = [before, before, before, before, before, after, after, after];
  return {
    label: 'cpu',
    timestamps: values.map((_, index) => index * 60_000),
    values: new Float64Array(values),
    unit: 'ratio',
  };
}

/**
 * `frontend → cart → payment`, plus a second child of `frontend`.
 *
 * The shape matters: one caller with two callees is the arrangement a relational pass would reorder, which is
 * exactly why it is used here with both passes OFF — a monotone list under those options cannot be the passes'
 * doing.
 */
function callGraph(): ServiceCallGraph {
  return {
    nodes: new Map<string, ServiceNode>(
      ['frontend', 'cart', 'payment', 'catalogue'].map((id) => [id, node(id)]),
    ),
    edges: [edge('frontend', 'cart'), edge('cart', 'payment'), edge('frontend', 'catalogue')],
    systemLoad: 0.3,
  };
}

/** `payment` rises hardest, so the answer has an expected head as well as an expected shape. */
function metrics(): MetricMap {
  return new Map<string, readonly TimeSeries[]>([
    ['frontend', [step(0.2, 0.5)]],
    ['cart', [step(0.3, 0.9)]],
    ['payment', [step(0.1, 6)]],
    ['catalogue', [step(0.2, 0.22)]],
  ]);
}

describe('analyze publishes its scores in order', () => {
  it('is monotone with both relational passes switched off', () => {
    // The contract under test. `containmentOrder` and `failureContainment` are the only two things that may permute
    // the list, and this run has neither — so a non-monotone return here is a reordering below them.
    const pruner = new TreePruner({ containmentOrder: false, failureContainment: false });
    const graph = pruner.buildFaultGraph(callGraph(), metrics(), { injectTimeMs: INJECT });
    const rows = pruner.analyze(graph, 4);
    const scores = rows.map((row) => row.finalScore);
    expect(scores.length).toBeGreaterThan(1);
    for (let i = 1; i < scores.length; i++) {
      expect(
        scores[i - 1]!,
        `position ${i} scores ${scores[i]!} above position ${i - 1} at ${scores[i - 1]!}; the engine sorted by something else`,
      ).toBeGreaterThanOrEqual(scores[i]!);
    }
  });

  it('is monotone at the shipped defaults too, where the passes are on but have no input', () => {
    // The RE1 shape: both switches default ON, no fault-free profile (so no excursions) and no failed-call rows (so
    // no flows). Both passes must return the list they were handed, which makes this a second reading of the same
    // contract rather than a second contract.
    const pruner = new TreePruner();
    const graph = pruner.buildFaultGraph(callGraph(), metrics(), { injectTimeMs: INJECT });
    expect(graph.containmentExcursions).toBeUndefined();
    expect(graph.failureFlows).toBeUndefined();
    const scores = pruner.analyze(graph, 4).map((row) => row.finalScore);
    for (let i = 1; i < scores.length; i++)
      expect(scores[i - 1]!).toBeGreaterThanOrEqual(scores[i]!);
  });

  it('names the answer this fixture expects, so a reordering cannot pass as a tie', () => {
    // Non-vacuity: a list of equal scores is monotone for the wrong reason. `payment` rises by a factor of sixty and
    // must be first, and the four scores must be distinct.
    const pruner = new TreePruner({ containmentOrder: false, failureContainment: false });
    const graph = pruner.buildFaultGraph(callGraph(), metrics(), { injectTimeMs: INJECT });
    const rows = pruner.analyze(graph, 4);
    expect(rows[0]!.serviceId).toBe('payment');
    expect(new Set(rows.map((row) => row.finalScore)).size).toBe(rows.length);
  });
});
