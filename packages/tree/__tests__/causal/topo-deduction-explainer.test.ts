/**
 * The deduction's EXPLAINER — which callee the charge was attributed to.
 *
 * A share of 1 says a node was charged in full and says nothing about by whom. On the population this operator
 * is now measured on, that difference is the whole question: `re2ob_checkoutservice_delay_1` loses its truth to
 * a charge from a DOWNSTREAM service whose deviation reads 2.23 against the truth's 1.85, and the same rule also
 * demotes thirteen callers of a truth whose callee is genuinely the larger. One of those is the operator working
 * and the other is the operator comparing two deviations that were each measured in their own series'
 * dispersion — and `share` cannot tell them apart, because both read 1.
 *
 * The identity can. These tests pin the four properties that make it usable:
 *
 * 1. **It is the ARGMAX of the contribution, under both closures.** Under `sum` the largest term is not
 *    recoverable from the total, so a consumer that wanted the identity would have to re-walk the edges — a
 *    second answer to a question the fold has already answered.
 * 2. **A node nothing explained has NO entry**, not an entry with contribution 0. The absence is the statement;
 *    a zero would read as a measured "somebody explained nothing", which is not a thing.
 * 3. **The explainer is named even when the gate REFUSED the charge.** The gate decides whether to charge; it
 *    does not decide whether the operator looked, and a report that dropped the explainer when the gate said no
 *    would make a refused charge indistinguishable from a node with no callee at all.
 * 4. **The same predicates decide it as decide the charge.** A callee the scope excludes, or one whose onset
 *    cannot carry the movement, explains nothing — so it cannot be named as the explanation.
 */

import { describe, expect, it } from 'vitest';

import type { CallEdge, ServiceId } from '@agentix-e/micro-kinetic-core';
import {
  deductExplainedAnomalies,
  type TopoClosure,
  type TopoDeductionInput,
  type TopoDiscountScope,
} from '../../src/index.js';

/** An edge with the only three fields the deduction reads, filled to the type. */
function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 };
}

/** An input whose every node carries the same dominant channel, so `external` scope admits all of them. */
function inputOf(
  anomalies: Record<string, number>,
  edges: readonly CallEdge[],
  weights: readonly number[],
  labels: Record<string, string> = {},
  onsets?: Record<string, number>,
): TopoDeductionInput {
  const nodeIds = new Set([...Object.keys(anomalies), ...edges.flatMap((e) => [e.from, e.to])]);
  return {
    anomalies: new Map(Object.entries(anomalies)) as Map<ServiceId, number>,
    edges,
    propagationWeights: new Float64Array(weights),
    dominantMetrics: new Map(
      [...nodeIds].map((id) => [id, { label: labels[id] ?? 'latency_p99' }]),
    ),
    ...(onsets === undefined
      ? {}
      : { onsets: new Map(Object.entries(onsets)) as Map<ServiceId, number> }),
  };
}

const deduct = (
  input: TopoDeductionInput,
  rho = 1,
  scope: TopoDiscountScope = 'external',
  gate = 0,
  closure: TopoClosure = 'max',
) => deductExplainedAnomalies(input, rho, scope, gate, closure, 'off', null);

describe('the callee the charge came from', () => {
  it('names the callee with the largest weight × anomaly, and the contribution it supplied', () => {
    // Two callees of `a`, deliberately ordered so the FIRST is not the largest: `b` supplies 0.9 × 2 = 1.8 and
    // `c` supplies 0.5 × 4 = 2.0. A maximum over the two is `c`, and its contribution is `c`'s own term rather
    // than the caller's anomaly the charge is capped at.
    const input = inputOf({ a: 5, b: 2, c: 4 }, [edge('a', 'b'), edge('a', 'c')], [0.9, 0.5]);
    const result = deduct(input);
    expect(result.explainer.get('a')).toEqual({ via: 'c', contribution: 2 });
    // …and the charge is the capped minimum, so the two numbers are different quantities: `contribution` is what
    // the callee supplied, `discounted` is what the caller kept.
    expect(result.discounted.get('a')).toBeCloseTo(3, 12);
  });

  it('reports the largest single term under `sum`, not the total the charge is computed from', () => {
    // The same two edges under the fan-out closure: the total is 3.8 and the charge is capped at `a`'s 5, so a
    // record carrying only the total could not name a contributor at all. The largest term is still 2, from `c`.
    const input = inputOf({ a: 5, b: 2, c: 4 }, [edge('a', 'b'), edge('a', 'c')], [0.9, 0.5]);
    const summed = deduct(input, 1, 'external', 0, 'sum');
    expect(summed.explainer.get('a')).toEqual({ via: 'c', contribution: 2 });
    // The two closures differ on the charge, which is what makes the explainer's constancy a statement rather
    // than a coincidence: 5 − 3.8 = 1.2 under `sum` against 5 − 2 = 3 under `max`.
    expect(summed.discounted.get('a')).toBeCloseTo(1.2, 12);
  });

  it('keeps the earlier edge when two callees supply the same contribution', () => {
    // A tie is broken by the call graph's own edge order rather than by whichever entry a Map happened to visit
    // last, so two engines given the same graph name the same explainer. The fixture makes `b` first and equal.
    const input = inputOf({ a: 4, b: 2, c: 2 }, [edge('a', 'b'), edge('a', 'c')], [1, 1]);
    expect(deduct(input).explainer.get('a')).toEqual({ via: 'b', contribution: 2 });
  });

  it('has no entry for a node nothing explained, rather than a contribution of zero', () => {
    // `b` calls `c`, whose anomaly is 0: a callee can be an edge endpoint and carry nothing, and the answer is
    // that nothing explained `b` — not that something explained it by nothing.
    const input = inputOf({ b: 3, c: 0 }, [edge('b', 'c')], [1]);
    const result = deduct(input);
    expect(result.explainer.has('b')).toBe(false);
    expect(result.share.get('b')).toBe(0);
    expect(result.discounted.get('b')).toBe(3);
  });

  it('names the explainer even when the gate refuses the charge it would have made', () => {
    // A share of 0.4 at a gate of 0.5: the gate decides NOT to charge, and the operator still looked, found a
    // callee and computed a share. Dropping the explainer here would make a refused charge indistinguishable
    // from a node whose callees are silent, which is the distinction the gate's own record exists to keep.
    const input = inputOf({ a: 5, b: 2 }, [edge('a', 'b')], [1]);
    const refused = deduct(input, 1, 'external', 0.5);
    expect(refused.share.get('a')).toBeCloseTo(0.4, 12);
    expect(refused.discounted.get('a')).toBe(5);
    expect(refused.explainer.get('a')).toEqual({ via: 'b', contribution: 2 });
  });

  it('does not name a callee the channel scope refuses to let explain', () => {
    // `b`'s dominant channel is `cpu`, which a call boundary does not transmit: under `external` it may not
    // explain, so it may not be reported as the explanation either. The same input under `all` names it, which
    // is what makes this an assertion about the predicate rather than about the fixture.
    const cpuCallee = inputOf({ a: 5, b: 4 }, [edge('a', 'b')], [1], { b: 'cpu' });
    expect(deduct(cpuCallee).explainer.has('a')).toBe(false);
    expect(deduct(cpuCallee, 1, 'all').explainer.get('a')).toEqual({ via: 'b', contribution: 4 });
  });

  it('does not name a callee whose onset cannot carry the movement', () => {
    // The precedence guard withholds an edge from the explanation when the callee moved strictly LATER than its
    // caller, so a callee excluded by it cannot be the named explanation. `b` moves at 200 against `a`'s 100.
    const input = inputOf({ a: 5, b: 4 }, [edge('a', 'b')], [1], {}, { a: 100, b: 200 });
    const withheld = deductExplainedAnomalies(input, 1, 'all', 0, 'max', 'onset', null);
    expect(withheld.explainer.has('a')).toBe(false);
    expect(withheld.discounted.get('a')).toBe(5);
    // …and the same input without the guard charges and names, so the absence above is the guard's and not the
    // fixture's.
    const unguarded = deduct(input, 1, 'all', 0, 'max');
    expect(unguarded.explainer.get('a')).toEqual({ via: 'b', contribution: 4 });
  });
});
