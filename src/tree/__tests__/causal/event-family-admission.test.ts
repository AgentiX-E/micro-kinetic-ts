/**
 * The event family has more than one consumer, and one of them is NOT the response-channel family.
 *
 * `EVENT_METRIC_LABELS` decides which channels the idle guard measures over the post-injection window. It is
 * read through {@link isEventMetric}, and it now names BOTH producers' spellings of the error rate — RCAEval's
 * `error` and FSE'26's `http.response.error_rate`.
 *
 * The topological deduction reads a different question: may a callee's movement be an explanation its caller
 * inherits, and may the caller's own reading be explained away. That operator was calibrated on RCAEval's
 * `error` channel, and its gate (`topoDiscountGate = 1`, `share = 1`) charges a caller in full when its callee
 * explains it in full. On FSE'26 the admitted spelling saturates at `1.0` on both sides of an injected call, so
 * a tie at the ceiling satisfies `e >= a` and the operator deletes the truth: four cases, three fault types
 * down, Top@1 1207 → 1202. The response-channel predicate therefore stays the calibrated family (`error`), and
 * the admission to the window family does not enrol the new spelling into the deduction.
 *
 * `micro-kinetic-ts-docs/topo-discount-scope.md` §9.6 carries the two arms; this file pins both halves of the distinction.
 *
 * @module __tests__/causal/event-family-admission
 */

import { describe, expect, it } from 'vitest';
import type { CallEdge } from '../../../core/index.js';

import { deductExplainedAnomalies } from '../../causal/topo-deduction.js';
import {
  EVENT_METRIC_LABELS,
  isEventMetric,
  isResponseChannel,
  RESPONSE_CHANNEL_EVENT_LABELS,
} from '../../causal/topology-fault-graph.js';

/** The FSE'26 spelling of the same quantity the RCAEval converter calls `error`. */
const FSE26_ERROR = 'http.response.error_rate';

describe('the response-channel family is its own calibrated set', () => {
  it('keeps the shipped literal set intact for the labels the discount was written against', () => {
    // `error` is RCAEval's spelling and the channel the deduction was measured on; `delay`, `loss`, `socket`
    // and the latency percentiles were response channels before this change and stay response channels after it.
    for (const label of ['error', 'delay', 'loss', 'socket', 'latency-90']) {
      expect(isResponseChannel(label)).toBe(true);
    }
    // And a channel no call boundary transmits is still refused, on both sides of the predicate.
    for (const label of ['container.cpu.usage', 'k8s.pod.memory.usage', 'jvm.gc.duration.max']) {
      expect(isResponseChannel(label)).toBe(false);
    }
  });

  it('does NOT enrol the FSE26 spelling just because the window family admits it', () => {
    // The measured separation: the spelling is an event channel for the idle guard's window and NOT a
    // response channel for the topological deduction. See micro-kinetic-ts-docs/topo-discount-scope.md §9.6.
    expect(isEventMetric(FSE26_ERROR)).toBe(true);
    expect(isResponseChannel(FSE26_ERROR)).toBe(false);
    expect(RESPONSE_CHANNEL_EVENT_LABELS).toEqual(['error']);
  });

  it('refuses the FSE26 duration spelling, and that refusal is MEASURED rather than inherited', () => {
    // `http.server.request.duration.max` and `hubble_http_request_duration_p50_seconds` are the FSE'26 names
    // for the quantity RCAEval calls `latency-90`; widening the predicate to them loses two cases on the
    // eight-datapack arm recorded in `micro-kinetic-ts-docs/topo-discount-scope.md` §8.
    expect(isResponseChannel('http.server.request.duration.max')).toBe(false);
    expect(isResponseChannel('hubble_http_request_duration_p50_seconds')).toBe(false);
  });

  it('admits a second spelling when a caller explicitly hands it a family that contains one', () => {
    // The predicate still accepts an explicit family for an arm; the shipped default is the calibrated set.
    const admitted = new Set([...EVENT_METRIC_LABELS]);
    expect(isResponseChannel(FSE26_ERROR, admitted)).toBe(true);
    expect(isResponseChannel('container.cpu.usage', admitted)).toBe(false);
  });
});

describe('the topological discount acts on the calibrated channel, not on every event channel', () => {
  /** A caller with anomaly 1 calling a callee with anomaly 1 on one edge of weight 1. */
  const scenario = (callerLabel: string, calleeLabel: string) => {
    const edges: CallEdge[] = [
      {
        from: 'ts-seat-service',
        to: 'ts-config-service',
        type: 'REST',
        callRate: 60,
        p99Latency: 40,
        errorRate: 0,
      },
    ];
    return deductExplainedAnomalies(
      {
        anomalies: new Map([
          ['ts-seat-service', 1],
          ['ts-config-service', 1],
        ]),
        edges,
        propagationWeights: Float64Array.from([1]),
        dominantMetrics: new Map([
          ['ts-seat-service', { label: callerLabel }],
          ['ts-config-service', { label: calleeLabel }],
        ]),
      },
      1, // rho
      'external',
      1, // gate: charge only when the callee explains it in full
      'max',
      'off',
      // No edge reading: this fixture is about the CHANNEL family, and a threshold here would admit a
      // second reason for the same charge.
      null,
    );
  };

  it('does NOT charge a caller whose dominant channel is the FSE26 error spelling', () => {
    // With the spelling enrolled this fixture charges the caller (discounted 0, share 1). Left out of the
    // response-channel family, the caller keeps its anomaly; that is the 15-gained/0-lost reading.
    const result = scenario(FSE26_ERROR, FSE26_ERROR);
    expect(result.discounted.get('ts-seat-service')).toBe(1);
    expect(result.share.get('ts-seat-service')).toBeUndefined();
  });

  it('still charges the same caller when its dominant channel is RCAEval `error`', () => {
    // The calibrated behavior the nine golden cells were measured on must be untouched.
    const result = scenario('error', 'latency-99');
    expect(result.discounted.get('ts-seat-service')).toBe(0);
    expect(result.discounted.get('ts-config-service')).toBe(1);
    expect(result.share.get('ts-seat-service')).toBe(1);
  });
});
