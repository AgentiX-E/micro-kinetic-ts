/**
 * The deduction's channel precedence — whether a call boundary can carry a rise the callee never made.
 *
 * ## The defect this measures
 *
 * The deduction charges a caller what its callees "explain", and a node's anomaly is a MAXIMUM over its
 * channels. `micro-kinetic-ts-docs/closed-axes-register.md` §415 measured that on all six of the corpus's charged truths the
 * caller's maximum and the callee's maximum sat on DIFFERENT channels — one service's tail against another's
 * body — and named the repair: a charge may stand only if the callee rose on the channel where the caller
 * rose.
 *
 * ## The three distinctions the tests hold apart
 *
 * 1. **Absence is not a mismatch.** A missing table, a service the table has no entry for, a channel only
 *    one side reports, and a caller that rose on no shared channel are all ABSENCES, and each of them
 *    keeps the shipped charge.
 * 2. **The comparison is the caller's LOUDEST SHARED channel.** "Where the caller rose" is not one of its
 *    channels chosen elsewhere: it is the largest level rise among the channels BOTH sides report.
 * 3. **The guard can only give anomaly back.** Every withheld edge removes one term from the fold, so
 *    `discounted` under `channel` is never BELOW `discounted` under `off` on any node, for any graph.
 */

import { describe, expect, it } from 'vitest';

import type { CallEdge, ServiceId } from '../../../core/index.js';
import {
  deductExplainedAnomalies,
  isTopoPrecedence,
  type TopoDeductionInput,
} from '../../index.js';

/** An edge with the only three fields the deduction reads, filled to the type. */
function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 };
}

/**
 * An input whose nodes are all on a response channel, so `external` scope admits every one of them.
 *
 * @param anomalies - Pre-deduction anomalies, in deviation space.
 * @param edges - The call edges to explain through.
 * @param rises - Per-service, per-channel level rises; omitted to test the absent-table path.
 * @param onsets - Per-node onset indices; omitted leaves every onset unmeasured.
 * @param weight - The propagation weight on every edge.
 */
function inputOf(
  anomalies: Record<string, number>,
  edges: readonly CallEdge[],
  rises?: Record<string, Record<string, number>>,
  onsets?: Record<string, number>,
  weight = 1,
): TopoDeductionInput {
  const nodeIds = new Set([...Object.keys(anomalies), ...edges.flatMap((e) => [e.from, e.to])]);
  return {
    anomalies: new Map(Object.entries(anomalies)) as Map<ServiceId, number>,
    edges,
    propagationWeights: new Float64Array(edges.length).fill(weight),
    dominantMetrics: new Map([...nodeIds].map((id) => [id, { label: 'latency_p99' }])),
    ...(rises === undefined
      ? {}
      : {
          channelRises: new Map(
            Object.entries(rises).map(([id, channels]) => [id, new Map(Object.entries(channels))]),
          ) as Map<ServiceId, ReadonlyMap<string, number>>,
        }),
    ...(onsets === undefined
      ? {}
      : { onsets: new Map(Object.entries(onsets)) as Map<ServiceId, number> }),
  };
}

const deduct = (
  input: TopoDeductionInput,
  precedence: 'off' | 'onset' | 'channel',
  options: { rho?: number; gate?: number; closure?: 'max' | 'sum' } = {},
) =>
  deductExplainedAnomalies(
    input,
    options.rho ?? 1,
    'external',
    options.gate ?? 0,
    options.closure ?? 'max',
    precedence,
    null,
  );

describe('the channel a charge must share with its caller', () => {
  // `front-end` (a) carries 2 and `carts` (b) carries 4: at `rho = 1` the ungated operator charges `a` its
  // whole anomaly and deletes it.
  const fanIn = (rises?: Record<string, Record<string, number>>) =>
    inputOf({ a: 2, b: 4 }, [edge('a', 'b')], rises);

  it('is a reachable precedence value', () => {
    expect(isTopoPrecedence('channel')).toBe(true);
  });

  it('charges the caller at `off`, whatever the channel rises say', () => {
    // The callee did NOT rise where the caller did, and `off` reads no rise at all.
    const off = deduct(fanIn({ a: { latency_p99: 10 }, b: { latency_p99: 1 } }), 'off');
    expect(off.discounted.get('a')).toBe(0);
    const bare = deduct(fanIn(), 'off');
    expect(bare.discounted.get('a')).toBe(off.discounted.get('a'));
  });

  it('withholds the charge when the callee rose LESS than the caller on the caller’s loudest shared channel', () => {
    const result = deduct(fanIn({ a: { latency_p99: 10 }, b: { latency_p99: 5 } }), 'channel');
    expect(result.discounted.get('a')).toBe(2);
    // The share the gate reads is the explanation the operator USED, not the one it could have built.
    expect(result.share.get('a')).toBe(0);
    // A refused edge records no explainer: the account of the charge must not name a callee it refused.
    expect(result.explainer.has('a')).toBe(false);
  });

  it('keeps the charge when the callee rose just as much as the caller', () => {
    const result = deduct(fanIn({ a: { latency_p99: 10 }, b: { latency_p99: 10 } }), 'channel');
    expect(result.discounted.get('a')).toBe(0);
    expect(result.share.get('a')).toBe(1);
    expect(result.explainer.get('a')?.via).toBe('b');
  });

  it('keeps the charge when the callee rose more than the caller', () => {
    const result = deduct(fanIn({ a: { latency_p99: 10 }, b: { latency_p99: 12 } }), 'channel');
    expect(result.discounted.get('a')).toBe(0);
  });

  it('compares on the caller’s loudest channel BOTH sides report, not on a channel only one reports', () => {
    // `cpu` is the caller's loudest (50) but the callee reports no cpu: the shared channel is latency_p99,
    // where the callee rose more (3 ≥ 2), so the charge stands.
    const input = fanIn({ a: { cpu: 50, latency_p99: 2 }, b: { latency_p99: 3 } });
    expect(deduct(input, 'channel').discounted.get('a')).toBe(0);
  });

  it('abstains when the caller rose on no shared channel at all', () => {
    // The caller's only channel the callee does not report: nothing to compare.
    const noShared = fanIn({ a: { cpu: 50 }, b: { latency_p99: 3 } });
    expect(deduct(noShared, 'channel').discounted.get('a')).toBe(0);
    // A shared channel whose rise is at most 1 is not a rise: the guard has no evidence of one.
    const flat = fanIn({ a: { latency_p99: 1 }, b: { latency_p99: 0.5 } });
    expect(deduct(flat, 'channel').discounted.get('a')).toBe(0);
  });

  it('abstains on an absent table or an absent service, keeping the shipped charge', () => {
    // No table at all.
    expect(deduct(fanIn(), 'channel').discounted.get('a')).toBe(0);
    // The caller has no entry.
    expect(deduct(fanIn({ b: { latency_p99: 1 } }), 'channel').discounted.get('a')).toBe(0);
    // The callee has no entry.
    expect(deduct(fanIn({ a: { latency_p99: 10 } }), 'channel').discounted.get('a')).toBe(0);
  });

  it('does not read onsets, and onset does not read channel rises', () => {
    // A callee whose onset is strictly LATER would be withheld by `onset`; `channel` still looks only at
    // the rises, which are consistent here, so the charge stands.
    const input = inputOf(
      { a: 2, b: 4 },
      [edge('a', 'b')],
      { a: { latency_p99: 2 }, b: { latency_p99: 3 } },
      { a: 3, b: 9 },
    );
    expect(deduct(input, 'channel').discounted.get('a')).toBe(0);
    expect(deduct(input, 'onset').discounted.get('a')).toBe(2);
  });

  it('withholds only the edge that fails, so a second consistent callee can still explain the caller', () => {
    // Two callees: `b` did not rise where `a` did, `c` did. The fold still reads `c`: a = 2, c = 4 → full.
    const input = inputOf({ a: 2, b: 4, c: 4 }, [edge('a', 'b'), edge('a', 'c')], {
      a: { latency_p99: 10 },
      b: { latency_p99: 1 },
      c: { latency_p99: 12 },
    });
    const result = deduct(input, 'channel');
    expect(result.discounted.get('a')).toBe(0);
    expect(result.explainer.get('a')?.via).toBe('c');
  });

  it('compares on the caller’s LOUDEST shared channel, whatever order the table lists the channels in', () => {
    // `latency_p99` (10) is listed first and is the loudest shared channel; the weaker `cpu` (2) is below
    // it and its callee reading (1) is below the caller's, which must not matter because it is not the
    // channel being compared. The callee matches the loudest channel exactly, so the charge stands.
    const loudestFirst = fanIn({
      a: { latency_p99: 10, cpu: 2 },
      b: { latency_p99: 10, cpu: 1 },
    });
    expect(deduct(loudestFirst, 'channel').discounted.get('a')).toBe(0);
    // Written the other way round the pick is the same channel by the same arithmetic.
    const weakestFirst = fanIn({
      a: { cpu: 2, latency_p99: 10 },
      b: { cpu: 1, latency_p99: 10 },
    });
    expect(deduct(weakestFirst, 'channel').discounted.get('a')).toBe(0);
  });

  it('can only give anomaly back: discounted(channel) ≥ discounted(off) on every node of a sweep', () => {
    // Exhaustive over a small space: a two-node edge with caller nexus {0.5, 2, 10} and callee {0.2, 1, 5},
    // so the guard withholds, keeps, and abstains across the sweep.
    const peaks = [0.5, 2, 10];
    const callees = [0.2, 1, 5];
    let cases = 0;
    for (const peak of peaks) {
      for (const callee of callees) {
        const input = inputOf({ a: 2, b: 4 }, [edge('a', 'b')], {
          a: { latency_p99: peak },
          b: { latency_p99: callee },
        });
        const shipped = deduct(input, 'off').discounted;
        const guarded = deduct(input, 'channel').discounted;
        for (const [node, value] of guarded)
          expect(value).toBeGreaterThanOrEqual(shipped.get(node)!);
        cases += 1;
      }
    }
    expect(cases).toBe(peaks.length * callees.length);
  });
});
