/**
 * Tests for the τ propagation-support scoring term.
 *
 * The term is the scoring-path form of Deng Yu's source-plus-propagation shape:
 *
 *   tauRaw(v) = anomaly(v) × Σ_{u→v} anomaly(u) × w(u→v) × exp(-latency(u→v) / τ)
 *
 * A candidate is supported when its own deviation is high AND the callers that depend on it are
 * anomalous, attenuated by the call's collision time. These tests pin the observables (measured
 * latency overriding static p99, repeated records keeping the slowest, non-finite records falling
 * back), the normalisation (max = 1 over the candidate set, zero entries present), and the
 * failure modes (invalid τ refuses rather than emitting NaN into every score).
 */

import { describe, expect, it } from 'vitest';

import type { CallEdge, FaultEdgeLatency, ServiceId } from '../../../core/index.js';
import { computeTauPropagationScores } from '../../pruning/tau-propagation.js';

function edge(from: string, to: string, p99Latency = 50): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency, errorRate: 0.01 };
}

function latency(
  caller: string,
  callee: string,
  preMeanMs: number,
  postMeanMs: number,
): FaultEdgeLatency {
  return { caller, callee, preMeanMs, postMeanMs };
}

describe('computeTauPropagationScores', () => {
  it('returns an empty map when the graph has no edges', () => {
    const scores = computeTauPropagationScores(
      [],
      [],
      new Map<ServiceId, number>([
        ['a', 1],
        ['b', 1],
      ]),
      undefined,
      1000,
    );
    expect(scores.size).toBe(0);
  });

  it('refuses a τ that is not a positive finite number', () => {
    const anomalies = new Map<ServiceId, number>([['a', 1]]);
    for (const tauMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => computeTauPropagationScores([], [], anomalies, undefined, tauMs)).toThrow(
        RangeError,
      );
    }
    expect(() => computeTauPropagationScores([], [], anomalies, undefined, 1000)).not.toThrow();
  });

  it('scores a candidate on its own anomaly times its caller anomaly and normalises to [0, 1]', () => {
    const edges = [edge('a', 'b'), edge('a', 'c')];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
      ['c', 0.5],
    ]);
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, undefined, 1000);
    // Both edges share the same decay and weight, so the ratio is exactly the anomaly ratio.
    expect(scores.get('b')).toBeCloseTo(1, 12);
    expect(scores.get('c')).toBeCloseTo(0.5, 12);
    // A caller with no inbound edges is present with the measured zero rather than absent.
    expect(scores.get('a')).toBe(0);
  });

  it('attenuates a slower propagation path by exp(-latency / τ)', () => {
    const edges = [edge('a', 'b', 10), edge('a', 'c', 1000)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
      ['c', 1],
    ]);
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, undefined, 1000);
    expect(scores.get('b')).toBeCloseTo(1, 12);
    expect(scores.get('c')).toBeCloseTo(Math.exp(-1000 / 1000) / Math.exp(-10 / 1000), 12);
  });

  it('uses measured post-injection latency over the static p99 when a record exists', () => {
    const edges = [edge('a', 'b', 50), edge('a', 'c', 50)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
      ['c', 1],
    ]);
    const measured = [latency('a', 'b', 10, 10), latency('a', 'c', 10, 900)];
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, measured, 1000);
    expect(scores.get('b')).toBeCloseTo(1, 12);
    expect(scores.get('c')).toBeCloseTo(Math.exp(-900 / 1000) / Math.exp(-10 / 1000), 12);
  });

  it('keeps the largest measured delay when one pair carries repeated records', () => {
    const edges = [edge('a', 'b', 50), edge('a', 'c', 50)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
      ['c', 1],
    ]);
    const measured = [
      latency('a', 'b', 10, 10),
      latency('a', 'b', 10, 900),
      // A later, faster record must not overwrite the slower one: the maximum is kept.
      latency('a', 'b', 10, 10),
      latency('a', 'c', 10, 10),
    ];
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, measured, 1000);
    // b carries the slowest record (900 ms), so c wins the normalisation.
    expect(scores.get('c')).toBeCloseTo(1, 12);
    expect(scores.get('b')).toBeCloseTo(Math.exp(-900 / 1000) / Math.exp(-10 / 1000), 12);
  });

  it('ignores non-finite measured records and falls back to the static p99', () => {
    const edges = [edge('a', 'b', 100)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
    ]);
    const measured = [latency('a', 'b', 10, Number.NaN)];
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, measured, 1000);
    expect(scores.get('b')).toBeCloseTo(1, 12);
  });

  it('treats an unusable static latency as zero delay rather than poisoning every score', () => {
    const edges = [edge('a', 'b', Number.NaN)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
    ]);
    const scores = computeTauPropagationScores(edges, [1], anomalies, undefined, 1000);
    expect(scores.get('b')).toBeCloseTo(1, 12);
  });

  it('skips edges whose endpoints are not scored, whose weight is unusable, or whose weight is missing', () => {
    const edges = [edge('a', 'b'), edge('x', 'b'), edge('a', 'c'), edge('a', 'd')];
    const anomalies = new Map<ServiceId, number>([
      ['a', 1],
      ['b', 1],
      ['c', 1],
      ['d', 1],
    ]);
    // weights: b gets NaN (skipped), c gets 0 (skipped), d gets a missing weight (skipped).
    const scores = computeTauPropagationScores(
      edges,
      [Number.NaN, 1, 0],
      anomalies,
      undefined,
      1000,
    );
    expect(scores.size).toBe(0);
  });

  it('returns an empty map when every candidate has zero anomaly', () => {
    const edges = [edge('a', 'b')];
    const anomalies = new Map<ServiceId, number>([
      ['a', 0],
      ['b', 0],
    ]);
    expect(computeTauPropagationScores(edges, [1], anomalies, undefined, 1000).size).toBe(0);
  });

  it('accumulates over multiple callers of one candidate', () => {
    const edges = [edge('a', 'c', 0), edge('b', 'c', 0)];
    const anomalies = new Map<ServiceId, number>([
      ['a', 0.6],
      ['b', 0.4],
      ['c', 1],
    ]);
    const scores = computeTauPropagationScores(edges, [1, 1], anomalies, undefined, 1000);
    // One candidate, so max-normalised to 1 regardless of the summed magnitude.
    expect(scores.get('c')).toBeCloseTo(1, 12);
  });
});
