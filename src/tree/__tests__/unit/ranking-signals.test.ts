import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  FaultEdgeLatency,
  FaultFailedEdge,
  FaultLogEntry,
  MetricMap,
  ServiceId,
  TimeSeries,
} from '../../../core/index.js';
import {
  computeDeepestExceptions,
  computeDispersionResiduals,
  computeEdgeLatencyScores,
  computeFailedEdgeScores,
  computeFanoutExcessScores,
  computeFilesystemRiseScores,
  computeFleetSelfTimeResiduals,
  computeHttpEmitterDominance,
  computeHttpVictimSet,
  computeIngressAbortScores,
  computeLogCalleeTransferScores,
  computeLogEndpointScores,
  computeLogNoveltyScores,
  computeLogScores,
  computePoolMetricScores,
  computeRiseScores,
  computeSelfTimeDetail,
  computeSelfTimeScores,
  computeStabilityScores,
  computeTopoSourceScores,
  computeTraceActivityScores,
  DEFAULT_HTTP_DOMINANCE_THRESHOLD,
  DEFAULT_LAT_BASELINE_SHRINK_MS,
  DEFAULT_LATENCY_CREDIT_SHAPE,
  EMPTY_SELF_TIME_CENSUS,
  FANOUT_CHILD_DOMINANCE_RATIO,
  FILESYSTEM_RISE_METRIC,
  FILESYSTEM_RISE_SATURATION_RATIO,
  gatedRiseContribution,
  INGRESS_ABORT_DURATION_RATIO_CEILING,
  INGRESS_ABORT_ERROR_RISE,
  INGRESS_ABORT_PEAK_ERROR_RISE,
  INGRESS_ABORT_PEER_ERROR_CEILING,
  isLatencyCreditShape,
  isLogNormalisation,
  isLogSignalMode,
  LAT_CREDIT_CONVEX_EXPONENT,
  LAT_CREDIT_CONVEX_MIN_FLOOR,
  LATENCY_CREDIT_SHAPES,
  LOG_ENDPOINT_MIN_EMITTERS,
  LOG_ENDPOINT_SHARE,
  LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP,
  LOG_NORMALISATIONS,
  LOG_SATURATION_COUNT,
  LOG_SIGNAL_MODES,
  LOG_TRANSFER_CALLEE_LATENCY_FLOOR,
  LOG_TRANSFER_CALLER_LATENCY_FLOOR,
  maxInboundLatencyRise,
  mergeSelfTimeCensus,
  metricFamily,
  POOL_METRIC_PREFIX,
  rankNormalizeScores,
  traceFleetDrift,
  type SelfTimeCensus,
} from '../../index.js';

function makeEdge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 100, p99Latency: 50, errorRate: 0.01 };
}

function makeLog(
  service: string,
  level: string,
  timestamp = 0,
  isLogicException = true,
  deepestExceptionClass?: string,
  isHttpException = false,
): FaultLogEntry {
  return { service, level, timestamp, isLogicException, deepestExceptionClass, isHttpException };
}

describe('computeLogScores', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('counts only ERROR/FATAL logic-exception lines and max-normalises', () => {
    const logs = [
      makeLog('a', 'ERROR'),
      makeLog('a', 'ERROR'),
      makeLog('a', 'FATAL'),
      makeLog('b', 'ERROR'),
      makeLog('b', 'INFO'), // ignored
      makeLog('c', 'DEBUG'), // ignored
    ];
    const scores = computeLogScores(logs, nodes, 0);

    // a has 3 logic errors (max → 1), b has 1 (→ 1/3), c has 0 (→ 0).
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(1 / 3, 10);
    expect(scores.get('c')).toBe(0);
  });

  it('ignores log lines for services absent from the call graph', () => {
    const logs = [
      makeLog('a', 'ERROR'),
      makeLog('a', 'ERROR'),
      makeLog('ghost', 'ERROR'), // not in nodeIds — must be ignored
      makeLog('b', 'ERROR'),
    ];
    const scores = computeLogScores(logs, nodes, 0);

    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(0.5, 10);
  });

  it('filters out logic-exception lines emitted BEFORE the injection time', () => {
    const logs = [
      makeLog('a', 'ERROR', 100), // before injection — filtered
      makeLog('a', 'ERROR', 300), // after
      makeLog('b', 'ERROR', 200), // after
    ];
    const scores = computeLogScores(logs, nodes, 200);

    // Without the filter a would lead (2 vs 1). With it, a and b tie at 1.
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(1);
    expect(scores.get('c')).toBe(0);
  });

  it('scores a lone erroring service 1 against its silent peers', () => {
    // The code-level-fault signature: only the faulting service emits errors.
    const logs = [makeLog('a', 'ERROR'), makeLog('a', 'ERROR')];
    const scores = computeLogScores(logs, nodes, 0);

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
    expect(scores.get('c')).toBe(0);
  });

  it('returns an empty map for absent or empty logs', () => {
    expect(computeLogScores(undefined, nodes, 0).size).toBe(0);
    expect(computeLogScores([], nodes, 0).size).toBe(0);
  });

  it('returns an empty map when no ERROR/FATAL line survives filtering', () => {
    // Only INFO/DEBUG and pre-injection lines → no signal.
    const logs = [
      makeLog('a', 'INFO'),
      makeLog('b', 'ERROR', 100), // before injection
    ];
    expect(computeLogScores(logs, nodes, 200).size).toBe(0);
  });

  it('returns an empty map when errors are connectivity, not logic', () => {
    // A resource/network cascade (RE2) floods ERROR lines with CONNECTIVITY
    // exceptions (isLogicException=false). The signal must stay neutral so
    // max-count does not boost the symptom service instead of the source.
    const logs = [
      makeLog('a', 'ERROR', 0, false),
      makeLog('a', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
    ];
    expect(computeLogScores(logs, nodes, 0).size).toBe(0);
  });

  it('counts only logic exceptions, ignoring connectivity cascade noise', () => {
    // A code-level fault's SOURCE (a) floods logic exceptions while a SYMPTOM
    // (b) floods connectivity exceptions. Only a's logic errors count, so a
    // scores 1 and b (connectivity-only) is excluded entirely.
    const logs = [
      makeLog('a', 'ERROR', 0, true), // logic — source
      makeLog('a', 'ERROR', 0, true), // logic — source
      makeLog('b', 'ERROR', 0, false), // connectivity — symptom noise
      makeLog('b', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
    ];
    const scores = computeLogScores(logs, nodes, 0);

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
    expect(scores.get('c')).toBe(0);
  });
});

describe('computeLogScores — all mode', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('counts propagated (non-logic) errors that count mode ignores', () => {
    // FSE'26 HTTPResponseReplaceCode: the source floods HttpClientErrorException
    // (isLogicException=false) while the logic gate gives it 0. `all` must count
    // every ERROR/FATAL line regardless of the logic-exception flag.
    const logs = [
      makeLog('a', 'ERROR', 0, false),
      makeLog('a', 'ERROR', 0, false),
      makeLog('a', 'FATAL', 0, false),
      makeLog('b', 'ERROR', 0, false),
    ];
    const countScores = computeLogScores(logs, nodes, 0, 'count');
    const allScores = computeLogScores(logs, nodes, 0, 'all');

    // count mode: no logic exception → empty (neutral).
    expect(countScores.size).toBe(0);
    // all mode: a has 3 errors (max → 1), b has 1 (→ 1/3), c has 0 (→ 0).
    expect(allScores.get('a')).toBe(1);
    expect(allScores.get('b')).toBeCloseTo(1 / 3, 10);
    expect(allScores.get('c')).toBe(0);
  });

  it('max-normalises a source error flood against a smaller victim flood', () => {
    // The replace-code signature: source (a) storms errors 10–16× the victim
    // rate. `all` concentrates the score on the source.
    const logs = [
      ...Array.from({ length: 10 }, () => makeLog('a', 'ERROR', 0, false)),
      makeLog('b', 'ERROR', 0, false),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'all');

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(0.1, 10);
    expect(scores.get('c')).toBe(0);
  });

  it('still filters membership, injection time, and level', () => {
    const logs = [
      makeLog('a', 'ERROR', 300, false), // post-inject
      makeLog('a', 'ERROR', 100, false), // pre-inject — filtered
      makeLog('ghost', 'ERROR', 300, false), // not in nodes — filtered
      makeLog('b', 'INFO', 300, false), // non-error level — filtered
      makeLog('b', 'ERROR', 300, false),
    ];
    const scores = computeLogScores(logs, nodes, 200, 'all');

    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(1);
    expect(scores.get('c')).toBe(0);
  });

  it('returns an empty map when no ERROR/FATAL line survives filtering', () => {
    expect(computeLogScores(undefined, nodes, 0, 'all').size).toBe(0);
    expect(computeLogScores([], nodes, 0, 'all').size).toBe(0);
    expect(computeLogScores([makeLog('a', 'INFO', 0, false)], nodes, 0, 'all').size).toBe(0);
  });

  it('inverts the discriminator on a resource cascade (why all is opt-in)', () => {
    // A resource/network fault: the SYMPTOM (b) floods connectivity errors while
    // the source (a) is silent. `all` boosts b (the symptom) — the exact
    // regression the logic gate prevents. This is the reason `all` must be
    // ablated net-positive before shipping, not a bug to fix here.
    const logs = [
      makeLog('b', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'all');

    expect(scores.get('a')).toBe(0); // silent source is NOT boosted
    expect(scores.get('b')).toBe(1); // symptom wins (the known risk)
  });
});

describe('computeLogScores — logicHttp mode', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('counts framework HTTP exceptions that count mode ignores', () => {
    // FSE'26 delay/replace-code: the SOURCE (a) emits a framework HTTP exception
    // (isHttpException=true, isLogicException=false) that the logic gate drops.
    // `logicHttp` must count it, like `all`, without counting victim noise.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false), // victim business error — not HTTP
    ];
    const countScores = computeLogScores(logs, nodes, 0, 'count');
    const httpScores = computeLogScores(logs, nodes, 0, 'logicHttp');

    // count mode: no logic exception → empty (neutral).
    expect(countScores.size).toBe(0);
    // logicHttp: a has 2 framework-HTTP errors (max → 1), b has 0 (→ 0).
    expect(httpScores.get('a')).toBe(1);
    expect(httpScores.get('b')).toBe(0);
    expect(httpScores.get('c')).toBe(0);
  });

  it('counts logic exceptions AND framework HTTP exceptions together', () => {
    // A service emitting both a programming error and an HTTP failure must
    // accumulate both, since both are source signatures.
    const logs = [
      makeLog('a', 'ERROR', 0, true, 'NullPointerException', false),
      makeLog('a', 'ERROR', 0, false, 'HttpClientErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttp');

    expect(scores.get('a')).toBe(1); // 2 source-signature lines
    expect(scores.get('b')).toBeCloseTo(0.5, 10); // 1 line
  });

  it('excludes non-HTTP victim errors (business/AMQP) that all mode misfires on', () => {
    // The discriminating property vs `all`: a victim (b) flooding business/AMQP
    // text (no exception class, no HTTP flag) is NOT counted. This is what
    // prevents the delay/memory regression that `all` suffered.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
      makeLog('b', 'ERROR', 0, false),
    ];
    const httpScores = computeLogScores(logs, nodes, 0, 'logicHttp');
    const allScores = computeLogScores(logs, nodes, 0, 'all');

    expect(httpScores.get('a')).toBe(1); // source wins
    expect(httpScores.get('b')).toBe(0);
    // Contrast: `all` boosts the victim.
    expect(allScores.get('b')).toBe(1);
  });

  it('stays neutral (empty map) when no source-signature line survives', () => {
    // Only victim business/AMQP errors → logicHttp yields nothing (like count).
    const logs = [makeLog('b', 'ERROR', 0, false), makeLog('b', 'FATAL', 0, false)];
    expect(computeLogScores(logs, nodes, 0, 'logicHttp').size).toBe(0);
  });

  it('still filters membership, injection time, and level', () => {
    const logs = [
      makeLog('a', 'ERROR', 300, false, 'HttpServerErrorException', true), // post
      makeLog('a', 'ERROR', 100, false, 'HttpServerErrorException', true), // pre — filtered
      makeLog('ghost', 'ERROR', 300, false, 'HttpServerErrorException', true), // not in nodes
      makeLog('b', 'INFO', 300, false, 'HttpServerErrorException', true), // non-error level
      makeLog('b', 'ERROR', 300, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, nodes, 200, 'logicHttp');

    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(1);
  });
});

describe('computeHttpVictimSet', () => {
  it('flags a service whose callee is more anomalous than itself', () => {
    // `a → c`: a calls c. c (0.8) is more anomalous than a (0.5) → a is a victim.
    const victims = computeHttpVictimSet(
      [makeEdge('a', 'c')],
      new Map<ServiceId, number>([
        ['a', 0.5],
        ['c', 0.8],
      ]),
    );
    expect(victims.has('a')).toBe(true);
    expect(victims.has('c')).toBe(false);
  });

  it('does NOT flag a service whose callee is not more anomalous', () => {
    // `a → c`: c (0.2) is LESS anomalous than a (0.9) → a is the source.
    const victims = computeHttpVictimSet(
      [makeEdge('a', 'c')],
      new Map<ServiceId, number>([
        ['a', 0.9],
        ['c', 0.2],
      ]),
    );
    expect(victims.size).toBe(0);
  });

  it('treats a missing anomaly score as 0', () => {
    // `a → ghost`: ghost has no score → 0, never more anomalous than a.
    const victims = computeHttpVictimSet(
      [makeEdge('a', 'ghost')],
      new Map<ServiceId, number>([['a', 0.9]]),
    );
    expect(victims.size).toBe(0);
  });

  it('treats a missing caller (from) anomaly as 0 too', () => {
    // `ghost → a`: the caller has no score → 0, so the callee a (0.9) IS more
    // anomalous → the caller is a victim. Covers the `from ?? 0` fallback.
    const victims = computeHttpVictimSet(
      [makeEdge('ghost', 'a')],
      new Map<ServiceId, number>([['a', 0.9]]),
    );
    expect(victims.has('ghost')).toBe(true);
  });

  it('returns an empty set for no edges', () => {
    expect(computeHttpVictimSet([], new Map([['a', 0.5]]))).toEqual(new Set());
  });
});

describe('computeHttpEmitterDominance', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('returns a zeroed result for absent or empty logs', () => {
    const empty = { topEmitter: undefined, topCount: 0, totalCount: 0, dominance: 0 };
    expect(computeHttpEmitterDominance(undefined, nodes, 0)).toEqual(empty);
    expect(computeHttpEmitterDominance([], nodes, 0)).toEqual(empty);
  });

  it('measures a CONCENTRATED flood (single dominant emitter) at high dominance', () => {
    // FSE'26 replace-code: the source (a) floods the framework HTTP exception at
    // 10× the victim rate, so a owns most of the flood.
    const logs = [
      ...Array.from({ length: 10 }, () =>
        makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      ),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const d = computeHttpEmitterDominance(logs, nodes, 0);

    expect(d.topEmitter).toBe('a');
    expect(d.topCount).toBe(10);
    expect(d.totalCount).toBe(11);
    expect(d.dominance).toBeCloseTo(10 / 11, 10);
  });

  it('measures a SPREAD flood (cascade) at low dominance', () => {
    // FSE'26 memory/bandwidth/kill: many victims each report the same broken
    // callee, so no single emitter owns a large share.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('c', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const d = computeHttpEmitterDominance(logs, nodes, 0);

    expect(d.topCount).toBe(1);
    expect(d.totalCount).toBe(3);
    expect(d.dominance).toBeCloseTo(1 / 3, 10);
  });

  it('counts only in-graph, post-inject, ERROR/FATAL framework-HTTP lines', () => {
    const logs = [
      makeLog('a', 'ERROR', 300, false, 'HttpServerErrorException', true), // post, counted
      makeLog('a', 'ERROR', 100, false, 'HttpServerErrorException', true), // pre — filtered
      makeLog('ghost', 'ERROR', 300, false, 'HttpServerErrorException', true), // not in graph
      makeLog('b', 'INFO', 300, false, 'HttpServerErrorException', true), // non-error level
      makeLog('b', 'ERROR', 300, false, 'ConnectException', false), // not framework HTTP
      makeLog('c', 'ERROR', 300, true, 'NullPointerException', false), // logic, not HTTP
    ];
    const d = computeHttpEmitterDominance(logs, nodes, 200);

    expect(d.topEmitter).toBe('a');
    expect(d.topCount).toBe(1);
    expect(d.totalCount).toBe(1);
    expect(d.dominance).toBe(1);
  });

  it('breaks a count tie deterministically by first-seen order', () => {
    // Two emitters tie at 1 each; the first encountered wins the top spot.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const d = computeHttpEmitterDominance(logs, nodes, 0);

    expect(d.topCount).toBe(1);
    expect(d.totalCount).toBe(2);
    expect(d.dominance).toBeCloseTo(0.5, 10);
    expect(['a', 'b']).toContain(d.topEmitter);
  });

  it('returns zeroed dominance when no framework-HTTP line survives filtering', () => {
    const logs = [
      makeLog('a', 'ERROR', 0, true, 'NullPointerException', false), // logic, not HTTP
      makeLog('b', 'ERROR', 0, false), // business error, not HTTP
    ];
    const d = computeHttpEmitterDominance(logs, nodes, 0);

    expect(d.topEmitter).toBeUndefined();
    expect(d.totalCount).toBe(0);
    expect(d.dominance).toBe(0);
  });
});

describe('computeLogScores — logicHttpJoint mode', () => {
  const nodes = new Set<ServiceId>(['src', 'vic', 'down']);

  it('counts a framework HTTP source whose callee is healthy', () => {
    // FSE'26 replace-code: src floods framework HTTP, its callee `down` is NOT
    // more anomalous → src is the source and its lines are counted.
    const logs = [
      makeLog('src', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('src', 'ERROR', 0, false, 'ResourceAccessException', true),
    ];
    const joint = {
      edges: [makeEdge('src', 'down')],
      anomalyScores: new Map<ServiceId, number>([
        ['src', 0.9],
        ['down', 0.2],
      ]),
    };
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpJoint', joint);
    expect(scores.get('src')).toBe(1);
    expect(scores.get('down')).toBe(0);
  });

  it('suppresses a framework HTTP victim whose callee is more anomalous', () => {
    // FSE'26 memory stress: vic emits framework HTTP because its callee `src`
    // (the silent source, anomaly 0.9) is broken. vic (0.4) is a victim → its
    // HTTP lines are NOT counted, so the signal stays neutral (empty map).
    const logs = [
      makeLog('vic', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('vic', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const joint = {
      edges: [makeEdge('vic', 'src')],
      anomalyScores: new Map<ServiceId, number>([
        ['vic', 0.4],
        ['src', 0.9],
      ]),
    };
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpJoint', joint);
    expect(scores.size).toBe(0);
  });

  it('still counts a victim logic exception (logic half is never gated)', () => {
    // A programming error is self-caused and must count even when the service
    // is topology-confirmed a victim of its callee's HTTP failure.
    const logs = [makeLog('vic', 'ERROR', 0, true, 'NullPointerException', false)];
    const joint = {
      edges: [makeEdge('vic', 'src')],
      anomalyScores: new Map<ServiceId, number>([
        ['vic', 0.4],
        ['src', 0.9],
      ]),
    };
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpJoint', joint);
    expect(scores.get('vic')).toBe(1);
  });

  it('degrades to logicHttp behaviour when no joint context is supplied', () => {
    // Without edges/anomaly scores, the victim set is empty, so framework HTTP
    // is counted exactly as `logicHttp` (opt-in safety: no silent suppression).
    const logs = [makeLog('vic', 'ERROR', 0, false, 'HttpServerErrorException', true)];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpJoint');
    expect(scores.get('vic')).toBe(1);
  });
});

describe('computeLogScores — logicHttpDominant mode', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('counts a CONCENTRATED framework-HTTP flood as a source signature', () => {
    // FSE'26 replace-code: one emitter (a) dominates the framework-HTTP flood
    // at 10× the victim rate → dominance ≥ threshold → framework HTTP counted,
    // so a scores 1.
    const logs = [
      ...Array.from({ length: 10 }, () =>
        makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      ),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpDominant');

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(0.1, 10);
    expect(scores.get('c')).toBe(0);
  });

  it('suppresses a SPREAD framework-HTTP flood (victim cascade)', () => {
    // FSE'26 memory/bandwidth/kill: no single emitter dominates → the flood is a
    // victim cascade → framework HTTP is suppressed entirely, so the signal is
    // empty (neutral), exactly like `count` on a resource cascade.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('c', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpDominant');

    expect(scores.size).toBe(0);
  });

  it('still counts logic exceptions regardless of concentration', () => {
    // A self-caused logic exception is always a source signature, even when the
    // framework-HTTP flood is spread (the logic half is never gated). Use four
    // nodes so the HTTP flood spreads across three emitters (dominance 1/3).
    const four = new Set<ServiceId>(['a', 'b', 'c', 'd']);
    const logs = [
      makeLog('a', 'ERROR', 0, true, 'NullPointerException', false),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('c', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('d', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, four, 0, 'logicHttpDominant');

    // Only the logic exception survives (the spread HTTP half is suppressed).
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
    expect(scores.get('c')).toBe(0);
    expect(scores.get('d')).toBe(0);
  });

  it('honours a custom dominance threshold', () => {
    // With a lowered threshold the spread flood (dominance 1/3) becomes
    // "concentrated", so framework HTTP is counted again.
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('c', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const low = computeLogScores(logs, nodes, 0, 'logicHttpDominant', undefined, 0.3);
    expect(low.size).toBeGreaterThan(0); // 1/3 ≥ 0.3 → counted

    // At the default threshold the same flood is spread → suppressed.
    const def = computeLogScores(logs, nodes, 0, 'logicHttpDominant');
    expect(def.size).toBe(0);
  });

  it('counts framework HTTP when dominance exactly meets the threshold', () => {
    // dominance = 2/3 ≥ 0.5 → concentrated. a (2 lines) dominates b (1 line).
    const logs = [
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('a', 'ERROR', 0, false, 'HttpServerErrorException', true),
      makeLog('b', 'ERROR', 0, false, 'HttpServerErrorException', true),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpDominant');

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(0.5, 10);
  });

  it('still filters membership, injection time, and level', () => {
    const logs = [
      makeLog('a', 'ERROR', 300, false, 'HttpServerErrorException', true), // post
      makeLog('a', 'ERROR', 100, false, 'HttpServerErrorException', true), // pre — filtered
      makeLog('ghost', 'ERROR', 300, false, 'HttpServerErrorException', true), // not in graph
      makeLog('b', 'INFO', 300, false, 'HttpServerErrorException', true), // non-error level
    ];
    const scores = computeLogScores(logs, nodes, 200, 'logicHttpDominant');

    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
  });

  it('exposes the default threshold as a named constant for ablation', () => {
    expect(DEFAULT_HTTP_DOMINANCE_THRESHOLD).toBe(0.5);
  });
});

describe('computeLogScores — logicHttpEndpoint mode (gated URL I/O-error direction)', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c', 'd']);
  const ioError = (
    service: string,
    host: string,
    timestamp = 0,
    level = 'ERROR',
  ): FaultLogEntry => ({
    service,
    level,
    timestamp,
    message: `I/O error on POST request for "http://${host}:8081/api/x": Connection reset; nested exception is java.net.SocketException: Connection reset`,
  });
  const joint = (anomaly: Record<string, number>) => ({
    edges: [] as CallEdge[],
    anomalyScores: new Map(Object.entries(anomaly)) as Map<ServiceId, number>,
  });

  it('credits a corroborated endpoint host rather than its emitters', () => {
    const scores = computeLogScores(
      [ioError('a', 'b'), ioError('c', 'b')],
      nodes,
      0,
      'logicHttpEndpoint',
    );
    expect(scores.get('b')).toBeCloseTo(LOG_ENDPOINT_SHARE, 10);
    expect(scores.get('a') ?? 0).toBe(0);
    expect(scores.get('c') ?? 0).toBe(0);
  });

  it('blocks a single-witness claim whose host is not clearly more anomalous', () => {
    // The 506 losses: the truth is the sole emitter and the named host is only ~0.05-0.17
    // more anomalous, below the single-witness gap.
    const logs: FaultLogEntry[] = [
      makeLog('a', 'ERROR', 0, true, 'NullPointerException', false),
      ioError('a', 'b'),
    ];
    const scores = computeLogScores(
      logs,
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.64, b: 0.69 }),
    );
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b') ?? 0).toBe(0);
  });

  it('credits a single-witness claim when the host dominates the emitter by the gap', () => {
    const scores = computeLogScores(
      [ioError('a', 'b')],
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.28, b: 0.69 }),
    );
    expect(scores.get('b')).toBeCloseTo(LOG_ENDPOINT_SHARE, 10);
  });

  it('measures the single-witness gap on the log1p anomaly scale the term uses', () => {
    // raw 0.65 -> log1p 0.501, host 1.0 -> log1p 0.693: gap 0.192 < 0.25 -> blocked, although
    // the raw gap 0.35 is larger than the constant.
    const blocked = computeLogScores(
      [ioError('a', 'b')],
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.65, b: 1.0 }),
    );
    expect(blocked.get('b') ?? 0).toBe(0);
    // raw 0.5 -> log1p 0.405, host 1.0 -> log1p 0.693: gap 0.288 >= 0.25 -> credited.
    const admitted = computeLogScores(
      [ioError('a', 'b')],
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.5, b: 1.0 }),
    );
    expect(admitted.get('b')).toBeCloseTo(LOG_ENDPOINT_SHARE, 10);
  });

  it('does not credit a single-witness claim without anomaly context', () => {
    const scores = computeLogScores([ioError('a', 'b')], nodes, 0, 'logicHttpEndpoint');
    expect(scores.get('b') ?? 0).toBe(0);
  });

  it('counts repeated lines from one emitter as one witness', () => {
    const scores = computeLogScores(
      [ioError('a', 'b'), ioError('a', 'b'), ioError('a', 'b')],
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.6, b: 0.6 }),
    );
    expect(scores.get('b') ?? 0).toBe(0);
  });

  it('keeps the logicHttp evidence and adds the endpoint share beside it', () => {
    const logs: FaultLogEntry[] = [
      makeLog('c', 'ERROR', 0, true, 'NullPointerException', false),
      ioError('a', 'b'),
      ioError('d', 'b'),
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpEndpoint');
    expect(scores.get('c')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(LOG_ENDPOINT_SHARE, 10);
    expect(scores.get('a') ?? 0).toBe(0);
  });

  it('max-normalises the endpoint stream before the gate, not after it', () => {
    // b is the loudest host (four lines, sole emitter) and is withdrawn; c is corroborated with two
    // lines. If the scale came after the gate, c would be promoted to 1.0; it must stay 1/2.
    const logs = [
      ioError('a', 'b'),
      ioError('a', 'b'),
      ioError('a', 'b'),
      ioError('a', 'b'),
      ioError('a', 'c'),
      ioError('d', 'c'),
    ];
    const scores = computeLogScores(
      logs,
      nodes,
      0,
      'logicHttpEndpoint',
      joint({ a: 0.6, b: 0.6, c: 0.6, d: 0.6 }),
    );
    expect(scores.get('b') ?? 0).toBe(0);
    expect(scores.get('c')).toBeCloseTo(LOG_ENDPOINT_SHARE / 2, 10);
  });

  it('filters pre-injection lines, unknown hosts, and non-error levels', () => {
    const logs: FaultLogEntry[] = [
      ioError('a', 'b', 50),
      ioError('a', 'ghost', 300),
      ioError('a', 'd', 300, 'INFO'),
    ];
    const scores = computeLogScores(
      logs,
      nodes,
      200,
      'logicHttpEndpoint',
      joint({ a: 0.1, b: 0.9, d: 0.9 }),
    );
    expect(scores.get('b')).toBeUndefined();
    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('d')).toBeUndefined();
  });

  it('ignores log lines without a parseable http URL', () => {
    const logs: FaultLogEntry[] = [
      {
        service: 'a',
        level: 'ERROR',
        timestamp: 0,
        message: 'I/O error on POST request for "not-a-url"',
      },
      { service: 'a', level: 'ERROR', timestamp: 0, isLogicException: true },
    ];
    const scores = computeLogScores(logs, nodes, 0, 'logicHttpEndpoint');
    // The logic-exception line still counts as `logicHttp`; the unparseable URL credits no host.
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b') ?? 0).toBe(0);
  });

  it('is distinct from logicHttp on the same endpoint-only input', () => {
    const logs = [ioError('a', 'b')];
    const ctx = joint({ a: 0.2, b: 0.6 });
    expect(computeLogScores(logs, nodes, 0, 'logicHttp').size).toBe(0);
    expect(computeLogScores(logs, nodes, 0, 'logicHttpEndpoint', ctx).get('b')).toBeCloseTo(
      LOG_ENDPOINT_SHARE,
      10,
    );
  });

  it('exposes the gate constants and applies the same gate through the standalone scorer', () => {
    expect(LOG_ENDPOINT_SHARE).toBe(0.5);
    expect(LOG_ENDPOINT_MIN_EMITTERS).toBe(2);
    expect(LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP).toBe(0.25);
    // Structured log entry: a single witness is blocked unless the host dominates by the gap.
    const log = { ...ioError('a', 'b'), level: 'ERROR' as const };
    const plain = computeLogEndpointScores([log], nodes, 0);
    expect(plain.size).toBe(0);
    const dominated = computeLogEndpointScores(
      [log],
      nodes,
      0,
      new Map<ServiceId, number>([
        ['a', 0.28],
        ['b', 0.69],
      ]),
    );
    expect(dominated.get('b')).toBeCloseTo(1, 10);
  });
});

describe('computeLogNoveltyScores', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  function noveltyLog(
    service: string,
    deepestClass: string,
    count: number,
    isLogicException = true,
  ): FaultLogEntry[] {
    return Array.from({ length: count }, () => ({
      service,
      level: 'ERROR',
      timestamp: 0,
      isLogicException,
      deepestExceptionClass: deepestClass,
    }));
  }

  it('a rare (df=1) root cause out-ranks a common (df=2) one at equal volume', () => {
    // 'a' emits a unique exception (NullPointerException, df=1); 'b' and 'c'
    // both emit IllegalArgumentException (df=2). In count mode all three tie at
    // 1; novelty mode weights the rare class higher.
    const logs = [
      ...noveltyLog('a', 'NullPointerException', 1),
      ...noveltyLog('b', 'IllegalArgumentException', 1),
      ...noveltyLog('c', 'IllegalArgumentException', 1),
    ];
    const scores = computeLogNoveltyScores(logs, nodes, 0);

    expect(scores.get('a')).toBeCloseTo(1, 10);
    expect(scores.get('b')).toBeLessThan(1);
    expect(scores.get('c')).toBeLessThan(1);
    // b and c share the same class → identical (lower) score.
    expect(scores.get('b')).toBeCloseTo(scores.get('c')!, 10);
  });

  it('the source (rare logic) beats symptoms sharing a non-logic wrapper', () => {
    // Source 'a' emits a rare logic exception; symptoms 'b'/'c' flood the
    // HttpServerErrorException wrapper (isLogicException=false). Only 'a'
    // passes the logic gate, so it scores 1 and the symptoms 0.
    const logs = [
      ...noveltyLog('a', 'IllegalArgumentException', 2, true),
      ...noveltyLog('b', 'HttpServerErrorException', 5, false),
      ...noveltyLog('c', 'HttpServerErrorException', 5, false),
    ];
    const scores = computeLogNoveltyScores(logs, nodes, 0);

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
    expect(scores.get('c')).toBe(0);
  });

  it('stays neutral on a pure connectivity cascade (RE2 safety)', () => {
    const logs = [
      ...noveltyLog('a', 'ConnectException', 3, false),
      ...noveltyLog('b', 'SocketTimeoutException', 3, false),
      {
        service: 'c',
        level: 'INFO',
        timestamp: 0,
        isLogicException: true,
        deepestExceptionClass: 'NullPointerException',
      }, // non-error level — skipped
    ];
    expect(computeLogNoveltyScores(logs, nodes, 0).size).toBe(0);
  });

  it('filters by membership and injection time like count mode', () => {
    const logs = [
      {
        service: 'a',
        level: 'ERROR',
        timestamp: 300,
        isLogicException: true,
        deepestExceptionClass: 'NullPointerException',
      }, // post-inject
      {
        service: 'ghost',
        level: 'ERROR',
        timestamp: 300,
        isLogicException: true,
        deepestExceptionClass: 'NullPointerException',
      }, // not in graph
      {
        service: 'b',
        level: 'ERROR',
        timestamp: 100,
        isLogicException: true,
        deepestExceptionClass: 'NullPointerException',
      }, // pre-inject
    ];
    const scores = computeLogNoveltyScores(logs, nodes, 200);

    expect(scores.get('ghost')).toBeUndefined();
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
  });

  it('falls back to a shared "Unknown" class when deepestExceptionClass is absent', () => {
    // Two services emit logic exceptions with no deepest class → both share
    // the "Unknown" class (df=2), so they tie at 1 after max-normalisation.
    const logs = [
      { service: 'a', level: 'ERROR', timestamp: 0, isLogicException: true },
      { service: 'b', level: 'ERROR', timestamp: 0, isLogicException: true },
    ];
    const scores = computeLogNoveltyScores(logs, nodes, 0);

    expect(scores.get('a')).toBeCloseTo(1, 10);
    expect(scores.get('b')).toBeCloseTo(1, 10);
    expect(scores.get('c')).toBe(0);
  });

  it('counts FATAL lines identically to ERROR lines', () => {
    const logs = [
      {
        service: 'a',
        level: 'FATAL',
        timestamp: 0,
        isLogicException: true,
        deepestExceptionClass: 'NullPointerException',
      },
    ];
    const scores = computeLogNoveltyScores(logs, nodes, 0);
    expect(scores.get('a')).toBe(1);
  });

  it('returns an empty map for absent or empty logs', () => {
    expect(computeLogNoveltyScores(undefined, nodes, 0).size).toBe(0);
    expect(computeLogNoveltyScores([], nodes, 0).size).toBe(0);
  });

  it('computeLogScores dispatches to novelty mode', () => {
    const logs = [
      ...noveltyLog('a', 'NullPointerException', 1),
      ...noveltyLog('b', 'IllegalArgumentException', 1),
      ...noveltyLog('c', 'IllegalArgumentException', 1),
    ];
    const viaDispatch = computeLogScores(logs, nodes, 0, 'novelty');
    const direct = computeLogNoveltyScores(logs, nodes, 0);

    expect(viaDispatch).toEqual(direct);
  });
});

describe('computeTopoSourceScores', () => {
  it('gives a LEAF exactly 1.0, whatever its own anomaly — the degree bias the discount inherits', () => {
    // This pins a KNOWN DEFECT rather than a desired property, and it is written down because the defect
    // is load-bearing: `topoSource(v) = 1 − max over callees of (w × a(c))`, so a node with NO callees
    // scores exactly 1 by arithmetic and can never be discounted, while any node that calls anything
    // loses up to the full discount. On a graph where most nodes are leaves the measure therefore reads
    // "is this node a leaf" as much as "is this node a source", and TrainTicket is such a graph: 79 edges
    // over 64 services (run `40176043723`'s own `[topo]` line), so being a hub costs a node the discount
    // while being a leaf never does. Measured consequence: the multiplicative discount moved RE1-SS by 0
    // and RE1-OB by +2 cases but moved RE1-TT from 94/125 to 35/125, with the losses concentrated on
    // `ts-order-service` — a hub — and the gains on `ts-auth-service` and `ts-route-service`.
    //
    // A future fix (normalise the explanation by degree, or compare it against the fleet's typical
    // explanation) has to CHANGE this assertion, on purpose, which is the point of pinning it.
    const edges = [makeEdge('hub', 'leaf')];
    const weights = new Float64Array([1]);
    const anomaly = new Map<ServiceId, number>([
      ['hub', 1],
      ['leaf', 0.9],
    ]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    // The leaf is fully anomalous itself, and still scores the maximum: nothing explains it.
    expect(scores.get('leaf')).toBe(1);
    // The hub is discounted for calling an anomalous node, even though it is the more anomalous of the two.
    expect(scores.get('hub')).toBeCloseTo(0.1, 10);
  });

  it('explains a CALLER by its CALLEE: a → b means a calls b, so b explains a', () => {
    // The direction is the whole content of this term, and it was the other way round for the whole
    // life of the term. `a → b` means a CALLS b: if b is slow, a waits, so a's anomaly is the
    // SYMPTOM and b's is the source. Explaining b by a — the old behaviour — penalises the source
    // and rewards its caller, which on RCAEval costs 24.8pp at weight 0.5 (measured; see the
    // function's docblock).
    const edges = [makeEdge('a', 'b')];
    const weights = new Float64Array([0.5]);
    const anomaly = new Map<ServiceId, number>([
      ['a', 0.8],
      ['b', 0.6],
    ]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    // b has no callee → nothing explains it → it is the source.
    expect(scores.get('b')).toBe(1);
    // a's callee b is anomalous: explanation = weight(a→b) × anomaly(b) = 0.5 × 0.6 = 0.3 → 0.7.
    expect(scores.get('a')).toBeCloseTo(0.7, 10);
  });

  it('takes the MAX callee explanation when a node calls several anomalous callees', () => {
    // c calls both a and b. The strongest explanation is the one that matters: a node is a symptom
    // if ANY of its callees accounts for it, and taking the maximum keeps a healthy second callee
    // from diluting the evidence.
    const edges = [makeEdge('c', 'a'), makeEdge('c', 'b')];
    const weights = new Float64Array([0.3, 0.9]);
    const anomaly = new Map<ServiceId, number>([
      ['a', 0.5],
      ['b', 0.5],
      ['c', 0.7],
    ]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    // explanation from a = 0.3×0.5 = 0.15, from b = 0.9×0.5 = 0.45 → max 0.45 → score 0.55.
    expect(scores.get('c')).toBeCloseTo(1 - 0.45, 10);
    // a and b are callees: nothing downstream of them is anomalous → both are sources.
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(1);
  });

  it('clamps the explanation to [0, 1] so a fully-explained caller scores 0', () => {
    const edges = [makeEdge('a', 'b')];
    const weights = new Float64Array([1.0]);
    const anomaly = new Map<ServiceId, number>([
      ['a', 1.0],
      ['b', 1.0],
    ]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    // a's only callee b is fully anomalous with a full-weight edge: a is completely explained.
    expect(scores.get('a')).toBe(0);
    // b has no callee.
    expect(scores.get('b')).toBe(1);
  });

  it('handles a node with no edges (isolated) as a source score of 1', () => {
    const scores = computeTopoSourceScores([], new Float64Array(0), new Map([['x', 0.9]]));
    expect(scores.get('x')).toBe(1);
  });

  it('treats an UNMEASURED callee as healthy, which is the opposite of what the rise terms do', () => {
    // The two conventions meet here and disagree on purpose. A rise term that finds no measurement refuses,
    // because "no evidence" must never be scored as "no rise". This term is a SUBTRACTION from a source score,
    // so the same absence read the same way would discount a caller for a callee nobody instrumented — the
    // penalty would fall on the service whose neighbourhood is least observed, which is the opposite of the
    // term's meaning. The callee's anomaly is therefore 0 when it was never scored, and the caller keeps its
    // full source score.
    const edges = [makeEdge('frontend', 'third-party')];
    const weights = new Float64Array([1.0]);
    const anomaly = new Map<ServiceId, number>([['frontend', 0.9]]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    expect(scores.get('frontend')).toBe(1);
    // And the unmeasured callee is not in the result at all: the population is the caller's, so a node with
    // no score cannot appear as a source merely because an edge mentions it.
    expect(scores.has('third-party' as ServiceId)).toBe(false);
  });

  it('falls back to weight 0 when propagationWeights is shorter than edges', () => {
    // A caller passing a weight array shorter than the edge list must not crash:
    // the missing weight defaults to 0, so the child is treated as unexplained.
    const edges = [makeEdge('a', 'b'), makeEdge('b', 'c')];
    const weights = new Float64Array([0.5]); // only one weight for two edges
    const anomaly = new Map<ServiceId, number>([
      ['a', 0.8],
      ['b', 0.6],
      ['c', 0.5],
    ]);

    const scores = computeTopoSourceScores(edges, weights, anomaly);

    // a calls b: explanation = 0.5 × anomaly(b) = 0.5 × 0.6 = 0.3 → 1 − 0.3 = 0.7.
    expect(scores.get('a')).toBeCloseTo(0.7, 10);
    // b calls c, and that edge carries no weight → explanation 0 → b stays a source.
    expect(scores.get('b')).toBe(1);
  });
});

describe('computeSelfTimeScores', () => {
  /** A step series: `pre` for the first half of the window, `post` for the second. */
  const step = (pre: number, post: number, n = 30): number[] => {
    const first = Math.floor(n / 2);
    return [...Array<number>(first).fill(pre), ...Array<number>(n - first).fill(post)];
  };
  const series = (label: string, values: readonly number[]): TimeSeries => ({
    label,
    timestamps: values.map((_, i) => i * 1000),
    values: Float64Array.from(values),
    unit: '',
  });
  const mapOf = (entries: Record<string, readonly TimeSeries[]>): MetricMap =>
    new Map(Object.entries(entries));

  it('credits a leaf with everything, and a caller with only what its callee cannot explain', () => {
    // The defining case. `caller` and `source` rise by the SAME ratio (5×), so on the raw anomaly
    // they are indistinguishable — which is the failure this term exists for. The difference is that
    // the source's rise is created at the source and the caller's is inherited from it.
    const metrics = mapOf({
      caller: [series('latency-90', step(5, 25))],
      source: [series('latency-90', step(10, 50))],
    });
    const scores = computeSelfTimeScores([makeEdge('caller', 'source')], metrics);

    // log₁₀(1 + 4) is the same for both, so the caller's inherited share is all of it.
    expect(scores.get('source')).toBe(1);
    expect(scores.get('caller')).toBe(0);
  });

  it('gives a LEAF a full share because nothing downstream can have created its delay', () => {
    // The same arithmetic that makes `topoSource`'s leaf 1.0 by accident — and here it is the
    // MEANING rather than an artefact: a service that calls nothing has no callee whose time its
    // own response time could contain. This assertion is deliberately NOT a carbon copy of
    // `computeTopoSourceScores`' "pins a known defect" test: if this ever changes, the term's
    // definition changed, not its degree bias.
    const metrics = mapOf({ leaf: [series('latency-50', step(2, 4))] });

    expect(computeSelfTimeScores([], metrics).get('leaf')).toBe(1);
  });

  it('leaves a caller UNDECIDED when a callee carries no latency channel', () => {
    // The guard that deletes a propagation-symptom latency channel deletes the SOURCE's channel too
    // (`micro-kinetic-ts-docs/transient-guard-window.md` records fourteen RE1 failure blocks where the truth's own
    // latency was discarded). Reading the absent level as 0 would make the caller's entire rise look
    // self-created — the term would vote for exactly the wrong service on exactly the cases it was
    // built for. Unknown is therefore ABSENT, and an absent entry contributes nothing.
    const metrics = mapOf({
      caller: [series('latency-90', step(5, 25))],
      source: [series('cpu', step(0.2, 0.9))],
    });
    const scores = computeSelfTimeScores([makeEdge('caller', 'source')], metrics);

    expect(scores.has('caller')).toBe(false);
    expect(scores.has('source')).toBe(false);
  });

  it('is scale-invariant: every latency channel multiplied by ten gives the same map', () => {
    // The four scale defects this repository has already paid for make this the first property any
    // new term is asked for. The share is a ratio of deviations, and a deviation is itself a ratio,
    // so the map must be bit-identical rather than merely close.
    const edges = [makeEdge('caller', 'source'), makeEdge('caller', 'sibling')];
    const base = mapOf({
      caller: [series('latency-90', step(5, 25))],
      source: [series('latency-90', step(10, 30))],
      sibling: [series('latency-90', step(1, 1.2))],
    });
    const scaled = mapOf({
      caller: [series('latency-90', step(50, 250))],
      source: [series('latency-90', step(100, 300))],
      sibling: [series('latency-90', step(10, 12))],
    });

    expect(computeSelfTimeScores(edges, scaled)).toEqual(computeSelfTimeScores(edges, base));
  });

  it('inherits from the LARGEST callee, not from their sum', () => {
    // A caller's response time contains the time of the callee it WAITED on longest, so the
    // statistic is a maximum. A sum would let a caller with many quiet callees inherit more than it
    // ever spent, and the share would go negative on cases that are plainly inherited.
    const edges = [makeEdge('caller', 'a'), makeEdge('caller', 'b')];
    const metrics = mapOf({
      caller: [series('latency-90', step(10, 30))], // ratio 2 → log₁₀3 = 0.4771
      a: [series('latency-90', step(10, 20))], // ratio 1 → log₁₀2 = 0.3010
      b: [series('latency-90', step(10, 11))], // ratio 0.1 → log₁₀1.1 = 0.0414
    });

    const scores = computeSelfTimeScores(edges, metrics);

    expect(scores.get('caller')).toBeCloseTo((Math.log10(3) - Math.log10(2)) / Math.log10(3), 12);
    // The callees are leaves and keep everything.
    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(1);
  });

  it('creates nothing when the channel FELL, and inherits nothing from a faller', () => {
    // A share measures CREATED disturbance. A service whose latency dropped created none, whatever
    // caused the drop; a caller of that service therefore has nothing to inherit and keeps its own.
    const edges = [makeEdge('caller', 'callee')];
    const metrics = mapOf({
      caller: [series('latency-90', step(10, 20))],
      callee: [series('latency-90', step(50, 5))],
    });

    const scores = computeSelfTimeScores(edges, metrics);

    expect(scores.get('callee')).toBe(0);
    expect(scores.get('caller')).toBe(1);
  });

  it('ignores every metric that is not a latency channel, however far it moved', () => {
    // `workload` and `cpu` are not transport: a service's own resource excursion is not a delay it
    // could have inherited or created for a caller. A cpu series rising 100× must not create a share.
    const metrics = mapOf({
      noisy: [series('cpu', step(0.1, 10)), series('workload', step(1, 100))],
    });

    expect(computeSelfTimeScores([], metrics).size).toBe(0);
  });

  it('takes the largest of a service MULTIPLE latency channels', () => {
    // A service carries latency-50/90/99; the disturbance is the largest one, matching the way the
    // anomaly score takes a maximum over metrics rather than a mean.
    const metrics = mapOf({
      v: [series('latency-50', step(10, 12)), series('latency-99', step(10, 40))],
    });

    // The p99 channel is the one that moved: log₁₀(1 + 3).
    const scores = computeSelfTimeScores([], metrics);
    expect(scores.get('v')).toBe(1);
  });

  it('refuses a channel with no positive pre-fault level', () => {
    // An idle percentile (0 → 14 s) has an undefined relative rise; crediting it is the exact
    // artifact `near-zero-rise-suppression-falsified.md` documents. `pre <= 0` therefore carries no
    // level at all, and a service whose only latency channel is like that is absent.
    const metrics = mapOf({ v: [series('latency-90', step(0, 14))] });

    expect(computeSelfTimeScores([], metrics).size).toBe(0);
  });

  it('creates nothing from a channel whose pre-fault level makes the ratio OVERFLOW', () => {
    // A positive but denormal baseline divides to `Infinity`. Left unguarded that value reaches the share,
    // and `Infinity / Infinity` is `NaN` — one channel's rounding would erase every candidate in the case
    // rather than scoring one of them. The honest reading is a measured zero: the relative rise of a
    // channel whose baseline is indistinguishable from 0 is not a measurement of anything.
    const metrics = mapOf({ v: [series('latency-90', step(Number.MIN_VALUE, 1))] });

    expect(computeSelfTimeScores([], metrics).get('v')).toBe(0);
  });

  it('refuses a series too short to carry two non-overlapping thirds', () => {
    // Five samples cannot be split into two thirds of two, so the estimator would average a window
    // with itself. The floor is a property of the estimator, not a tuned constant.
    const metrics = mapOf({ v: [series('latency-90', [1, 1, 1, 9, 9])] });

    expect(computeSelfTimeScores([], metrics).size).toBe(0);
  });

  it('is empty for a case with no metrics at all', () => {
    expect(computeSelfTimeScores([makeEdge('a', 'b')], new Map()).size).toBe(0);
  });
});

describe('computeSelfTimeDetail', () => {
  /** A step series: `pre` for the first half of the window, `post` for the second. */
  const step = (pre: number, post: number, n = 30): number[] => {
    const first = Math.floor(n / 2);
    return [...Array<number>(first).fill(pre), ...Array<number>(n - first).fill(post)];
  };
  const series = (label: string, values: readonly number[]): TimeSeries => ({
    label,
    timestamps: values.map((_, i) => i * 1000),
    values: Float64Array.from(values),
    unit: '',
  });
  const mapOf = (entries: Record<string, readonly TimeSeries[]>): MetricMap =>
    new Map(Object.entries(entries));

  it('counts the services it can see, and the ones it cannot', () => {
    // The three absences a ranking cannot tell apart, counted where they happen: no transport channel at all, a
    // channel the window refuses, and a service whose share is ABSENT because a callee has no level.
    const metrics = mapOf({
      caller: [series('latency-90', step(5, 25))],
      source: [series('latency-90', step(10, 50))],
      // Cpu only: this service carries no transport channel, so it is invisible to the term AND makes its caller
      // undecidable if anything calls it.
      resourceOnly: [series('cpu', step(0.2, 0.9))],
    });
    const edges = [makeEdge('caller', 'source'), makeEdge('caller', 'resourceOnly')];

    const { scores, census } = computeSelfTimeDetail(edges, metrics);

    expect(census.services).toBe(3);
    expect(census.withLatency).toBe(2);
    expect(census.withLevel).toBe(2);
    // The caller has one callee with no level, so its share is unknown rather than zero.
    expect(census.undecided).toBe(1);
    expect(census.scored).toBe(1);
    expect(scores.has('caller')).toBe(false);
    expect(scores.has('source')).toBe(true);
    expect(census.channelsRefusedShort).toBe(0);
    expect(census.channelsRefusedIdle).toBe(0);
  });

  it('separates a channel refused for the SAMPLE FLOOR from one refused for an IDLE baseline', () => {
    // Two different data gaps wearing the same absence, and the repair for each is different: a short window needs
    // more samples, an idle baseline needs a different statistic. A census that merged them would send a reader to
    // the wrong document.
    const metrics = mapOf({
      short: [series('latency-90', [1, 2, 3, 4, 5])],
      idle: [series('latency-90', step(0, 40))],
      fine: [series('latency-90', step(10, 30))],
    });

    const { census } = computeSelfTimeDetail([], metrics);

    expect(census.channelsRefusedShort).toBe(1);
    expect(census.channelsRefusedIdle).toBe(1);
    expect(census.withLatency).toBe(3);
    expect(census.withLevel).toBe(1);
  });

  it('counts a MEASURED zero apart from an absent one', () => {
    // A flat channel is a level of 0 and therefore a share of 0 — a measurement. An unchanneled service is absent.
    // The term contributes nothing in both directions, which is exactly why the census has to say which.
    const metrics = mapOf({
      flat: [series('latency-90', step(10, 10))],
      risen: [series('latency-90', step(10, 30))],
    });

    const { scores, census } = computeSelfTimeDetail([], metrics);

    expect(scores.get('flat')).toBe(0);
    expect(census.scored).toBe(2);
    expect(census.measuredZero).toBe(1);
  });

  it('agrees with computeSelfTimeScores on the same input, so the census cannot explain a map it did not build', () => {
    // The property the split exists for. A census computed by a second implementation would be free to describe a
    // score the engine never used — the defect this repository has paid for with two owners of one question.
    const metrics = mapOf({
      caller: [series('latency-90', step(5, 25))],
      source: [series('latency-90', step(10, 50))],
      sibling: [series('latency-90', step(2, 2.4))],
    });
    const edges = [makeEdge('caller', 'source'), makeEdge('caller', 'sibling')];

    expect(computeSelfTimeDetail(edges, metrics).scores).toEqual(
      computeSelfTimeScores(edges, metrics),
    );
  });

  it('is all zeroes for a case with no metrics, and for one with no transport channel', () => {
    expect(computeSelfTimeDetail([makeEdge('a', 'b')], new Map()).census).toEqual(
      EMPTY_SELF_TIME_CENSUS,
    );
    const cpuOnly = computeSelfTimeDetail(
      [makeEdge('a', 'b')],
      mapOf({ a: [series('cpu', step(1, 2))], b: [series('cpu', step(1, 2))] }),
    );
    expect(cpuOnly.scores.size).toBe(0);
    expect(cpuOnly.census.services).toBe(2);
    expect(cpuOnly.census.withLatency).toBe(0);
  });

  it('merges by addition, field by field, so a corpus total is the sum of its cases', () => {
    const one: SelfTimeCensus = {
      services: 3,
      withLatency: 2,
      withLevel: 2,
      undecided: 1,
      scored: 1,
      measuredZero: 0,
      channelsRefusedShort: 4,
      channelsRefusedIdle: 5,
    };
    const two: SelfTimeCensus = {
      services: 10,
      withLatency: 7,
      withLevel: 6,
      undecided: 2,
      scored: 4,
      measuredZero: 1,
      channelsRefusedShort: 0,
      channelsRefusedIdle: 3,
    };

    const merged = mergeSelfTimeCensus(one, two);

    expect(merged).toEqual({
      services: 13,
      withLatency: 9,
      withLevel: 8,
      undecided: 3,
      scored: 5,
      measuredZero: 1,
      channelsRefusedShort: 4,
      channelsRefusedIdle: 8,
    });
    expect(mergeSelfTimeCensus(EMPTY_SELF_TIME_CENSUS, one)).toEqual(one);
    expect(mergeSelfTimeCensus(one, EMPTY_SELF_TIME_CENSUS)).toEqual(one);
  });
});

describe('computeFleetSelfTimeResiduals', () => {
  /** Shares as {@link computeSelfTimeScores} returns them, from a plain record. */
  const sharesOf = (entries: Record<string, number>): Map<ServiceId, number> =>
    new Map(Object.entries(entries));

  it('removes the leaf bonus: a leaf that moved like its peers scores NOTHING', () => {
    // The refusal's mechanism, stated as an assertion. `micro-kinetic-ts-docs/self-time-share.md` §6 refused the absolute
    // share because `1.0` is what a leaf scores whenever it moved, so on a graph that is mostly leaves the
    // term pays the entire fleet the same maximum and its only effect is to push the hubs DOWN — which is
    // what took TrainTicket 98 → 47. Three leaves that all moved score zero here, and that is the repair
    // working rather than the term being broken: the fleet is uniform, so there is nothing to distinguish.
    const shares = sharesOf({ leafA: 1, leafB: 1, leafC: 1 });

    const residuals = computeFleetSelfTimeResiduals(shares, []);

    expect([...residuals.values()]).toEqual([0, 0, 0]);
  });

  it('rewards the leaf that moved while its peers did not, and pushes the others down', () => {
    // The same population as the test above with one leaf moving and two not. The absolute share cannot
    // say this — it reads 1.0 for the mover and 0.2 for the quiet pair and says nothing about whether 0.2
    // is unusual — while the fleet reading is a CONTRAST: +0.8 for the mover, −0.4 for each quiet leaf.
    const shares = sharesOf({ mover: 1, quietA: 0.2, quietB: 0.2 });

    const residuals = computeFleetSelfTimeResiduals(shares, []);

    expect(residuals.get('mover')).toBeCloseTo(0.8, 12);
    expect(residuals.get('quietA')).toBeCloseTo(-0.4, 12);
    expect(residuals.get('quietB')).toBeCloseTo(-0.4, 12);
  });

  it('excludes the node from its OWN reference, so the residual is not shrunk by the graph width', () => {
    // Leave-one-out is load-bearing rather than tidy. On a bin of three with shares 0.4 / 0.7 / 1.0 the
    // leave-one-out reference for the 0.4 node is median(0.7, 1.0) = 0.85 → −0.45, while a reference that
    // included the node itself would read median(0.4, 0.7, 1.0) = 0.7 → −0.30. The included form shrinks
    // every residual by a factor that varies with how many peers the graph happens to have, which is a
    // degree artefact reintroduced by the term that exists to remove one.
    const shares = sharesOf({ a: 0.4, b: 0.7, c: 1 });

    const residuals = computeFleetSelfTimeResiduals(shares, []);

    expect(residuals.get('a')).toBeCloseTo(-0.45, 12);
    expect(residuals.get('b')).toBeCloseTo(0, 12); // median(0.4, 1.0) = 0.7
    expect(residuals.get('c')).toBeCloseTo(0.45, 12); // median(0.4, 0.7) = 0.55
  });

  it('conditions on OUT-degree: a hub is read against hubs, not against the fleet median', () => {
    // The heart of the repair. Three leaves sit at 1.0 and two hubs at 0.1 and 0.3. Read against the whole
    // fleet's median (1.0) the loud hub would be −0.7 — the hub penalty again, wearing a different hat —
    // while read against the other hub it is +0.2, which is the statement the term is supposed to make:
    // this node created more transport than a node with the same call structure did.
    const shares = sharesOf({ leafA: 1, leafB: 1, leafC: 1, hubQuiet: 0.1, hubLoud: 0.3 });
    const edges = [
      makeEdge('hubQuiet', 'x1'),
      makeEdge('hubQuiet', 'x2'),
      makeEdge('hubLoud', 'y1'),
      makeEdge('hubLoud', 'y2'),
    ];

    const residuals = computeFleetSelfTimeResiduals(shares, edges);

    expect(residuals.get('hubLoud')).toBeCloseTo(0.2, 12);
    expect(residuals.get('hubQuiet')).toBeCloseTo(-0.2, 12);
    expect(residuals.get('leafA')).toBe(0);
  });

  it('is ABSENT for a node with no measured peer at its own out-degree', () => {
    // A fleet of one is not a reference. The term's contract already says unknown is not a measured zero
    // (that is why a caller with an undecidable callee is absent rather than maximally self-created), and
    // this is the same sentence applied to the reference: a node alone in its degree class has nothing to
    // be compared against, so it contributes nothing rather than contributing zero BY COINCIDENCE.
    const shares = sharesOf({ lonely: 1, hub: 0.4 });

    const residuals = computeFleetSelfTimeResiduals(shares, [
      makeEdge('hub', 'a'),
      makeEdge('hub', 'b'),
    ]);

    expect(residuals.has('lonely')).toBe(false);
    expect(residuals.has('hub')).toBe(false);
  });

  it('counts DISTINCT callees, not edges, so a duplicated call does not change the degree class', () => {
    // Two parallel edges to one callee are one branch of the fan-out. Counting them twice would put the
    // caller in a degree class its structure does not have — and then compare it against nodes it does not
    // resemble, which is the only way this statistic can be silently wrong rather than merely silent.
    const shares = sharesOf({ twice: 1, once: 1 });
    const edges = [
      makeEdge('twice', 'callee'),
      makeEdge('twice', 'callee'),
      makeEdge('once', 'callee'),
    ];

    const residuals = computeFleetSelfTimeResiduals(shares, edges);

    // Both are out-degree 1, so each is the other's reference and both shares are equal.
    expect(residuals.get('twice')).toBe(0);
    expect(residuals.get('once')).toBe(0);
  });

  it('does not count a self-edge as a callee relation', () => {
    const shares = sharesOf({ self: 1, other: 0.5 });

    const residuals = computeFleetSelfTimeResiduals(shares, [makeEdge('self', 'self')]);

    // Both are out-degree 0 and therefore peers: 1.0 against 0.5.
    expect(residuals.get('self')).toBeCloseTo(0.5, 12);
    expect(residuals.get('other')).toBeCloseTo(-0.5, 12);
  });

  it('counts an UNMEASURED callee toward the fan-out, because the fan-out is a fact about the service', () => {
    // The share map is sparse: a caller whose callee carries no latency channel is absent from it, and a
    // callee may be absent on its own account. Neither changes how many services the caller calls. If the
    // degree were counted over the MEASURED subgraph, a caller would move between degree classes depending
    // on which of its callees the guard deleted — the degree class would then be a property of the
    // instrumentation, which is exactly what a normalisation against call structure must not be.
    const shares = sharesOf({ caller: 1, peer: 0.2 });
    const edges = [makeEdge('caller', 'unmeasured'), makeEdge('peer', 'unmeasured')];

    const residuals = computeFleetSelfTimeResiduals(shares, edges);

    expect(residuals.get('caller')).toBeCloseTo(0.8, 12);
    expect(residuals.get('peer')).toBeCloseTo(-0.8, 12);
  });

  it('never reads an absent peer as zero, and never produces NaN', () => {
    // A node in the GRAPH but not in the shares is not a peer: it has no share to be a reference. Reading
    // it as 0 would drag every reference of its degree class toward zero and hand the pair a bonus the
    // data does not contain — the same absent-versus-zero defect this file already pays for twice.
    const shares = sharesOf({ a: 1, b: 0.4 });
    const edges = [makeEdge('absent', 'a')]; // `absent` is in no shares map at all

    const residuals = computeFleetSelfTimeResiduals(shares, edges);

    expect(residuals.get('a')).toBeCloseTo(0.6, 12);
    expect(residuals.get('b')).toBeCloseTo(-0.6, 12);
    expect([...residuals.values()].every((value) => Number.isFinite(value))).toBe(true);
  });

  it('is independent of the order the shares were inserted in', () => {
    // A residual is a function of a SET. An implementation that referenced the first peer, or that read the
    // map in insertion order, would pass every test above and reorder the ranking for callers that build
    // their maps in a different order — which the two runners do.
    const forward = sharesOf({ a: 1, b: 0.2, c: 0.6, d: 0.4 });
    const backward = new Map<string, number>([...forward].reverse());

    expect(computeFleetSelfTimeResiduals(backward, [])).toEqual(
      computeFleetSelfTimeResiduals(forward, []),
    );
  });

  it('is bounded by the shares it was given, so no single node can dominate the sum', () => {
    const shares = sharesOf({ a: 1, b: 0, c: 0.5, d: 0.5 });
    const values = [...computeFleetSelfTimeResiduals(shares, []).values()];

    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(-1);
  });

  it('is empty for an empty share map, and for a map with no measurable node', () => {
    expect(computeFleetSelfTimeResiduals(new Map(), []).size).toBe(0);
    expect(computeFleetSelfTimeResiduals(sharesOf({}), [makeEdge('a', 'b')]).size).toBe(0);
  });

  it('composes with the share, so a corpus scaled by ten gives the same residuals', () => {
    // The engine's composition is `share → residual`, and the residual therefore inherits the share's
    // scale-invariance rather than needing an argument of its own. Without this test the two functions could
    // each be scale-invariant and their composition not be — a defect that only appears where nobody looks.
    const series = (label: string, values: readonly number[]): TimeSeries => ({
      label,
      timestamps: values.map((_, i) => i * 1000),
      values: Float64Array.from(values),
      unit: '',
    });
    const step = (pre: number, post: number, n = 30): number[] => {
      const first = Math.floor(n / 2);
      return [...Array<number>(first).fill(pre), ...Array<number>(n - first).fill(post)];
    };
    const edges = [
      makeEdge('caller', 'source'),
      makeEdge('caller', 'leafA'),
      makeEdge('caller', 'leafB'),
    ];
    const compose = (scale: number): Map<ServiceId, number> => {
      const metrics: MetricMap = new Map([
        ['caller', [series('latency-90', step(5 * scale, 25 * scale))]],
        ['source', [series('latency-90', step(10 * scale, 50 * scale))]],
        ['leafA', [series('latency-90', step(2 * scale, 4 * scale))]],
        ['leafB', [series('latency-90', step(8 * scale, 4 * scale))]],
      ]);
      return computeFleetSelfTimeResiduals(computeSelfTimeScores(edges, metrics), edges);
    };

    const base = compose(1);
    // The three leaves are one degree class: two at 1.0 and one that FELL, so the class is not unanimous.
    expect(base.get('source')).toBeCloseTo(0.5, 12); // 1 − median(1, 0)
    expect(base.get('leafB')).toBeCloseTo(-1, 12); // 0 − median(1, 1)
    // `caller` is out-degree two and alone there, so the fleet cannot answer for it.
    expect(base.has('caller')).toBe(false);
    expect(compose(10)).toEqual(base);
  });
});

describe('computeRiseScores', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  function dm(head: number[], tail: number[]): { label: string; head: number[]; tail: number[] } {
    return { label: 'workload', head, tail };
  }

  it('scores a rise (tail > head) high and a collapse (tail < head) low', () => {
    const metrics = new Map([
      ['a', dm([0.4, 0.4, 0.4], [1.4, 1.4, 1.4])], // rise 0.4 -> 1.4
      ['b', dm([3.5, 3.6, 3.7], [0.05, 0.05, 0.05])], // collapse 3.6 -> 0.05
    ]);
    const scores = computeRiseScores(metrics, nodes);

    expect(scores.get('a')).toBeCloseTo(1.4 / (0.4 + 1.4), 10); // ~0.778
    expect(scores.get('b')).toBeCloseTo(0.05 / (3.6 + 0.05), 10); // ~0.0137
  });

  it('scores an unchanged metric 0.5 and a missing metric 0.5 (neutral)', () => {
    const metrics = new Map([['a', dm([1.0, 1.0], [1.0, 1.0])]]);
    const scores = computeRiseScores(metrics, nodes);

    expect(scores.get('a')).toBeCloseTo(0.5, 10);
    expect(scores.get('b')).toBe(0.5); // missing -> neutral
    expect(scores.get('c')).toBe(0.5);
  });

  it('returns an empty map for undefined metrics or empty nodeIds', () => {
    expect(computeRiseScores(undefined, nodes).size).toBe(0);
    expect(computeRiseScores(new Map(), new Set()).size).toBe(0);
  });

  it('treats a zero denominator (both means zero) as neutral 0.5', () => {
    const metrics = new Map([['a', dm([0, 0], [0, 0])]]);
    const scores = computeRiseScores(metrics, nodes);
    expect(scores.get('a')).toBe(0.5);
  });
});

describe('gatedRiseContribution', () => {
  it('always rewards a rise, regardless of the log gate', () => {
    expect(gatedRiseContribution(0.75, false)).toBeCloseTo(0.5, 10); // 2*(0.75-0.5)
    expect(gatedRiseContribution(0.75, true)).toBeCloseTo(0.5, 10);
    expect(gatedRiseContribution(1.0, true)).toBeCloseTo(1.0, 10);
  });

  it('penalises a silent collapse (no logic exception) but neutralises a logic-exception collapse', () => {
    expect(gatedRiseContribution(0.25, false)).toBeCloseTo(-0.5, 10); // 2*(0.25-0.5)
    expect(gatedRiseContribution(0.25, true)).toBe(0); // source crash -> neutral
    expect(gatedRiseContribution(0.0, false)).toBeCloseTo(-1.0, 10);
    expect(gatedRiseContribution(0.0, true)).toBe(0);
  });

  it('is neutral at direction 0.5', () => {
    expect(gatedRiseContribution(0.5, false)).toBe(0);
    expect(gatedRiseContribution(0.5, true)).toBe(0);
  });
});

describe('computeDeepestExceptions', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('returns the rarest deepest exception class per service', () => {
    const logs = [
      // 'a' emits only MalformedJwtException (df=1, rarest).
      makeLog('a', 'ERROR', 100, true, 'MalformedJwtException'),
      makeLog('a', 'ERROR', 101, true, 'MalformedJwtException'),
      // 'b' and 'c' both emit the ubiquitous HttpServerErrorException (df=2).
      makeLog('b', 'ERROR', 100, true, 'HttpServerErrorException'),
      makeLog('c', 'ERROR', 100, true, 'HttpServerErrorException'),
    ];
    const result = computeDeepestExceptions(logs, nodes, 0);

    expect(result.get('a')).toBe('MalformedJwtException');
    expect(result.get('b')).toBe('HttpServerErrorException');
    expect(result.get('c')).toBe('HttpServerErrorException');
  });

  it('ties on rarity by per-service count, then lexicographic order', () => {
    const logs = [
      makeLog('a', 'ERROR', 100, true, 'ZetaException'),
      makeLog('a', 'ERROR', 101, true, 'ZetaException'),
      makeLog('a', 'ERROR', 102, true, 'AlphaException'), // df=1, count=1 → loses
    ];
    const result = computeDeepestExceptions(logs, nodes, 0);
    expect(result.get('a')).toBe('ZetaException'); // df=1 for both, higher count wins
  });

  it('breaks a full tie (same df and count) lexicographically', () => {
    const logs = [
      makeLog('a', 'ERROR', 100, true, 'BetaException'),
      makeLog('a', 'ERROR', 101, true, 'AlphaException'), // same df=1, count=1
    ];
    const result = computeDeepestExceptions(logs, nodes, 0);
    expect(result.get('a')).toBe('AlphaException'); // lexicographically smaller
  });

  it('counts FATAL lines the same as ERROR lines', () => {
    const logs = [makeLog('a', 'FATAL', 100, true, 'NullPointerException')];
    const result = computeDeepestExceptions(logs, nodes, 0);
    expect(result.get('a')).toBe('NullPointerException');
  });

  it('ignores connectivity errors, non-node services, and pre-inject lines', () => {
    const logs = [
      makeLog('a', 'ERROR', 100, false, 'ConnectionException'), // not logic
      makeLog('a', 'ERROR', 50, true, 'NullPointerException'), // pre-inject
      makeLog('ghost', 'ERROR', 100, true, 'TypeError'), // not in graph
    ];
    const result = computeDeepestExceptions(logs, nodes, 75);
    expect(result.size).toBe(0);
  });

  it('falls back to "Unknown" for logic lines with no deepest class', () => {
    const logs = [makeLog('a', 'ERROR', 100, true, undefined)];
    const result = computeDeepestExceptions(logs, nodes, 0);
    expect(result.get('a')).toBe('Unknown');
  });

  it('returns an empty map for undefined logs or empty nodeIds', () => {
    expect(computeDeepestExceptions(undefined, nodes, 0).size).toBe(0);
    expect(computeDeepestExceptions([], new Set(), 0).size).toBe(0);
  });

  it('ignores non-ERROR/FATAL lines when computing deepest exceptions', () => {
    // Only ERROR/FATAL lines carry a fault signature; WARN/INFO lines must be
    // skipped rather than polluting the rarest-class selection.
    const logs = [
      makeLog('a', 'WARN', 100, true, 'NullPointerException'), // skipped
      makeLog('b', 'ERROR', 100, true, 'TypeError'),
    ];
    const result = computeDeepestExceptions(logs, nodes, 0);

    expect(result.size).toBe(1);
    expect(result.get('a')).toBeUndefined();
    expect(result.get('b')).toBe('TypeError');
  });
});

describe('computeTraceActivityScores', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  function countsOf(
    ...entries: Array<[string, { pre: number; post: number }]>
  ): Map<ServiceId, { pre: number; post: number }> {
    return new Map(entries);
  }

  /**
   * A case whose fleet COLLAPSED while the riser rose: `b` and `c` fall to a
   * tenth of their pre-injection counts, so the fleet's median ratio is 0.10 and
   * the riser's quotient is its growth × 10.
   *
   * The shape is not decoration. Every measured vote on the blocking cell has
   * this shape, and the six measured misses are exactly its complement (a flat
   * fleet plus a mildly rising service), so a fixture with a flat fleet and a
   * 1.15 riser would be a case the corpus does not contain and whose
   * classification the measurement cannot settle.
   */
  function collapsedFleet(
    riser: [string, { pre: number; post: number }],
  ): Map<ServiceId, { pre: number; post: number }> {
    return countsOf(riser, ['b', { pre: 1000, post: 100 }], ['c', { pre: 1000, post: 100 }]);
  }

  it('returns an empty map for undefined or empty counts', () => {
    expect(computeTraceActivityScores(undefined, nodes).size).toBe(0);
    expect(computeTraceActivityScores(new Map(), nodes).size).toBe(0);
  });

  it('returns {svc: 1} for exactly one qualifying candidate (pre>=500, post>=1, ratio>=1.15)', () => {
    // The fleet has to be in the fixture because the rule has a third test: the
    // candidate must out-rise the fleet's median by `minFleetShare`. Every
    // measured vote has the fleet collapsing around the riser (drift 0.05–0.11
    // under the fifteen hits), so that is the shape these fixtures carry —
    // `b` and `c` fall to a tenth of their pre-injection counts.
    const counts = collapsedFleet(['a', { pre: 500, post: 575 }]); // ratio 1.15
    const scores = computeTraceActivityScores(counts, nodes);

    expect(scores.get('a')).toBe(1);
    expect(scores.size).toBe(1);
  });

  it('returns an empty map when zero candidates qualify', () => {
    const counts = countsOf(
      ['a', { pre: 100, post: 100 }], // pre < 500
      ['b', { pre: 300, post: 100 }], // ratio < 1.15 and pre < 500
    );
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('returns an empty map when multiple candidates qualify', () => {
    const counts = countsOf(
      ['a', { pre: 500, post: 575 }], // ratio 1.15
      ['b', { pre: 1000, post: 1200 }], // ratio 1.2
    );
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('rejects a service with pre < minPreCount', () => {
    const counts = countsOf(['a', { pre: 499, post: 600 }]); // ratio > 1.15 but pre too low
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('rejects a service with post < minPostCount', () => {
    const counts = countsOf(['a', { pre: 500, post: 0 }]);
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('rejects a service with ratio < riseThreshold', () => {
    const counts = countsOf(['a', { pre: 500, post: 570 }]); // ratio 1.14 < 1.15
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('rejects a service with pre === 0 (division-by-zero guard)', () => {
    const counts = countsOf(['a', { pre: 0, post: 10 }]);
    expect(computeTraceActivityScores(counts, nodes).size).toBe(0);
  });

  it('rejects a zero-pre candidate even when minPreCount is lowered to 0', () => {
    // With minPreCount = 0, the `pre < minPreCount` filter no longer rejects a
    // pre === 0 service, so the explicit `pre <= 0` division-by-zero guard must
    // still drop it (post/pre would otherwise be Infinity).
    const counts = countsOf(['a', { pre: 0, post: 10 }]);
    const scores = computeTraceActivityScores(counts, nodes, { minPreCount: 0 });

    expect(scores.size).toBe(0);
  });

  it('rejects a service not in counts (not a member)', () => {
    const counts = countsOf(['a', { pre: 500, post: 575 }]);
    const scores = computeTraceActivityScores(counts, new Set<ServiceId>(['ghost']));
    expect(scores.size).toBe(0);
  });

  it('honours custom options overriding the defaults', () => {
    // Default riseThreshold 1.15 rejects ratio 1.0; a custom threshold accepts it.
    const counts = collapsedFleet(['a', { pre: 2, post: 2 }]); // ratio 1.0, pre < 500
    const scores = computeTraceActivityScores(counts, nodes, {
      minPreCount: 1,
      minPostCount: 1,
      riseThreshold: 1.0,
    });

    expect(scores.get('a')).toBe(1);
    expect(scores.size).toBe(1);
  });

  it('votes for the unique riser when NO service threw a logic exception (silent source)', () => {
    // A silent-source fault leaves no self-caused logic exception behind, so
    // the trace-activity signal is the ONLY lever and may vote for the unique
    // significant riser.
    const counts = collapsedFleet(['a', { pre: 500, post: 575 }]); // ratio 1.15
    const scores = computeTraceActivityScores(counts, nodes, undefined, new Set());

    expect(scores.get('a')).toBe(1);
    expect(scores.size).toBe(1);
  });

  it('suppresses the vote when ANY service threw a self-caused logic exception (case-level defer)', () => {
    // When ANY graph service emitted a self-caused logic exception, the case is
    // NOT silent — the always-on log signal already ranks that thrower. The
    // silent-source detector defers ENTIRELY, even when the thrower is a
    // different (collapsing) service than the unique riser.
    const counts = countsOf(
      ['a', { pre: 500, post: 575 }], // unique riser (post/pre = 1.15)
      ['b', { pre: 1000, post: 200 }], // collapsing (not a riser) but threw
    );
    const scores = computeTraceActivityScores(
      counts,
      nodes,
      undefined,
      new Set<ServiceId>(['b']), // a DIFFERENT service threw a self-caused logic exception
    );

    expect(scores.size).toBe(0);
  });

  it('suppresses the vote when the UNIQUE riser ITSELF threw a logic exception', () => {
    // A riser that threw a self-caused logic exception is not silent — the log
    // signal already ranks it — so the detector defers. The fleet collapses
    // here, so the vote would otherwise be cast and the thrower is the ONLY
    // reason it is withheld.
    const counts = collapsedFleet(['a', { pre: 500, post: 575 }]); // unique riser
    const scores = computeTraceActivityScores(
      counts,
      nodes,
      undefined,
      new Set<ServiceId>(['a']), // the riser itself threw
    );

    expect(scores.size).toBe(0);
  });

  it('keeps the uniqueness rule when two services qualify, thrower or not', () => {
    // Two qualifying risers carry no discriminative information, so the signal
    // stays neutral regardless of whether one of them threw.
    const counts = countsOf(
      ['a', { pre: 500, post: 575 }], // silent riser
      ['b', { pre: 1000, post: 1200 }], // throwing riser
    );
    const scores = computeTraceActivityScores(counts, nodes, undefined, new Set<ServiceId>(['b']));

    expect(scores.size).toBe(0); // two candidates → neutral
  });

  it('defaults the thrower set to empty (backward-compatible behaviour)', () => {
    // Callers that omit the thrower set keep the silent-source vote, so
    // existing behaviour is unchanged unless the caller opts into the gate.
    const counts = collapsedFleet(['a', { pre: 500, post: 575 }]);
    const scores = computeTraceActivityScores(counts, nodes);

    expect(scores.get('a')).toBe(1);
    expect(scores.size).toBe(1);
  });
});

describe('computeTraceActivityScores — the fleet contrast', () => {
  // The third test of one rule, not a second mechanism: "did it rise"
  // (absolute), "did anything else rise" (uniqueness), "did it rise MORE than
  // the fleet" (contrast). These two fixtures are the two populations the
  // corpus measures, and they differ ONLY in the fleet: the rise is 1.20 and
  // 1.15 respectively, which the absolute threshold cannot separate — 1.16
  // appears on both sides of the measured split.
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);

  it('withholds the vote on a mild rise in a FLAT fleet and casts it in a COLLAPSING one', () => {
    // Measured miss (OnlineBoutique `emailservice_f4_1`): the candidate grew
    // 1.20 while the fleet's median moved 1.04, so the quotient is 1.15 — the
    // rise is the ordinary spread of a busy fleet, and the vote cost the case.
    const flat = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 1200 }],
      ['b', { pre: 1000, post: 1040 }],
      ['c', { pre: 1000, post: 1040 }],
    ]);
    expect(computeTraceActivityScores(flat, nodes).size).toBe(0);

    // Measured hits (TrainTicket `ts-auth-service` f1–f4): the candidate grew
    // 1.16–1.22 while the fleet fell to 0.05–0.11 of its pre-injection count,
    // so the quotient is 10.6–38.2. Same rise, opposite verdict — because the
    // contrast, not the rise, is what separates the two.
    const collapsing = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 1200 }],
      ['b', { pre: 1000, post: 100 }],
      ['c', { pre: 1000, post: 100 }],
    ]);
    expect(computeTraceActivityScores(collapsing, nodes).get('a')).toBe(1);
  });

  it('is inclusive at the floor and exclusive just below it', () => {
    // growth 1.25 over a fleet at 0.25 is a quotient of exactly 5, and both
    // operands are exact in binary, so the boundary is not a rounding story.
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 800, post: 1000 }], // 1.25
      ['b', { pre: 1000, post: 250 }], // 0.25
      ['c', { pre: 1000, post: 250 }], // 0.25
    ]);
    expect(computeTraceActivityScores(counts, nodes, { minFleetShare: 5 }).get('a')).toBe(1);
    expect(computeTraceActivityScores(counts, nodes, { minFleetShare: 5.5 }).size).toBe(0);
  });

  it('takes `minFleetShare: 0` as the negative pole: the contrast test is off', () => {
    // The floor is the only option here that can be switched off, because 0 is
    // the identity of a "at least this many times" test and every quotient is
    // ≥ 0 by construction. The arm exists so a dispatch can measure the rule
    // without it — and so this file can show the flat-fleet vote the pre-floor
    // rule cast.
    const flat = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 1200 }],
      ['b', { pre: 1000, post: 1040 }],
      ['c', { pre: 1000, post: 1040 }],
    ]);
    expect(computeTraceActivityScores(flat, nodes, { minFleetShare: 0 }).get('a')).toBe(1);
  });

  it('averages its two middle members on an even fleet', () => {
    // A two-member fleet has one middle PAIR, and the convention has to be the
    // textbook one (the mean of the pair) rather than either neighbour: the
    // ratios are 1.25 and 0.75, so the median is 1.00 and the quotient 1.25.
    // Taking the lower member would make the quotient 1.67, which the 1.5 floor
    // would accept; taking the upper would make it 1.00, which the 1.2 floor
    // would refuse. Both floors are asserted so neither shortcut survives.
    const pair = new Set<ServiceId>(['a', 'b']);
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 800, post: 1000 }], // 1.25
      ['b', { pre: 1000, post: 750 }], // 0.75
    ]);
    expect(computeTraceActivityScores(counts, pair, { minFleetShare: 1.5 }).size).toBe(0);
    expect(computeTraceActivityScores(counts, pair, { minFleetShare: 1.2 }).get('a')).toBe(1);
  });

  it('excludes a member with no pre-injection baseline from the fleet', () => {
    // `post / 0` is not a level of anything: including it would put an Infinity
    // into the median and move every other member's baseline to it — here from
    // 0.25 (quotient 5, a vote) to 0.75 (quotient 1.67, withheld).
    const four = new Set<ServiceId>(['a', 'b', 'c', 'd']);
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 800, post: 1000 }], // 1.25
      ['b', { pre: 0, post: 9999 }], // no baseline: excluded from the fleet
      ['c', { pre: 1000, post: 250 }], // 0.25
      ['d', { pre: 1000, post: 250 }], // 0.25
    ]);
    expect(computeTraceActivityScores(counts, four).get('a')).toBe(1);
  });

  it('reads the fleet from the GRAPHED members only', () => {
    // A service the graph does not carry cannot be ranked, so it must not move
    // the baseline every ranked service is judged against. Here `z` is measured
    // but absent from the graph: counting it would move the median from 0.25 to
    // the middle PAIR of (0.25, 0.25, 1.25, 50) — 0.75 — and withhold the vote.
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 800, post: 1000 }], // 1.25
      ['b', { pre: 1000, post: 250 }], // 0.25
      ['c', { pre: 1000, post: 250 }], // 0.25
      ['z', { pre: 100, post: 5000 }], // 50, not a graph member
    ]);
    expect(computeTraceActivityScores(counts, nodes).get('a')).toBe(1);
  });

  it('cannot vote when the fleet is the candidate alone', () => {
    // A fleet of one is trivially at its own median, so the quotient is 1 and
    // the vote is withheld by the arithmetic rather than by a special case.
    // That is the right answer: a rise with no fleet around it is a claim about
    // a baseline that does not exist.
    const alone = new Set<ServiceId>(['a']);
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 500, post: 575 }],
    ]);
    expect(computeTraceActivityScores(counts, alone).size).toBe(0);
  });
});

describe('traceFleetDrift', () => {
  // The estimator itself, tested at its own level rather than through the vote:
  // `packages/kinetic`'s `[trace-z]` instrument reports this same number, so a
  // convention that changed here would move a published artifact and the vote
  // that reads it at once, and the census explaining a wrong vote would be
  // explaining a baseline the rule never saw.
  const nodeIds = new Set<ServiceId>(['a', 'b', 'c']);

  it('takes the middle member of an odd fleet', () => {
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 100 }], // 0.10
      ['b', { pre: 1000, post: 200 }], // 0.20
      ['c', { pre: 1000, post: 5000 }], // 5.00
    ]);
    expect(traceFleetDrift(counts, nodeIds)).toBeCloseTo(0.2, 12);
  });

  it('averages the two middle members of an even fleet', () => {
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 0 }], // 0.00
      ['b', { pre: 1000, post: 800 }], // 0.80
      ['c', { pre: 1000, post: 1000 }], // 1.00
      ['d', { pre: 1000, post: 3000 }], // 3.00
    ]);
    const four = new Set<ServiceId>(['a', 'b', 'c', 'd']);
    // (0.8 + 1.0) / 2, not either neighbour.
    expect(traceFleetDrift(counts, four)).toBeCloseTo(0.9, 12);
  });

  it('is one vote per SERVICE: a large service cannot carry the median', () => {
    // The volume ratio (`Σpost / Σpre`) would be 0.55 here — `a` alone holds
    // 10 000 of the fleet's 11 000 pre-injection spans — while the median of
    // the two per-service ratios is 1.00. The fault is usually the large
    // service, so a span-weighted estimator would let it define its own
    // baseline.
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 10000, post: 1000 }], // 0.10, and 91% of the volume
      ['b', { pre: 500, post: 400 }], // 0.80
      ['c', { pre: 500, post: 600 }], // 1.20
    ]);
    expect(traceFleetDrift(counts, nodeIds)).toBeCloseTo(0.8, 12);
  });

  it('is `NaN` when nothing can be measured', () => {
    // `NaN` rather than 0: "no rate" and "no change" are different findings, and
    // a caller that treated the first as the second would divide by zero.
    expect(Number.isNaN(traceFleetDrift(undefined, nodeIds))).toBe(true);
    expect(Number.isNaN(traceFleetDrift(new Map(), nodeIds))).toBe(true);
    // Every member has no baseline, or no member is in the graph at all.
    const baseless = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 0, post: 10 }],
    ]);
    expect(Number.isNaN(traceFleetDrift(baseless, nodeIds))).toBe(true);
    expect(Number.isNaN(traceFleetDrift(baseless, new Set<ServiceId>()))).toBe(true);
  });

  it('ignores a member the graph does not carry, even when it has a baseline', () => {
    const counts = new Map<ServiceId, { pre: number; post: number }>([
      ['a', { pre: 1000, post: 100 }], // 0.10
      ['b', { pre: 1000, post: 200 }], // 0.20
      ['c', { pre: 1000, post: 5000 }], // 5.00
      ['z', { pre: 1000, post: 9000 }], // 9.00, not a graph member
    ]);
    expect(traceFleetDrift(counts, nodeIds)).toBeCloseTo(0.2, 12);
  });
});

describe('computeLogScores — a suppression must never manufacture signal', () => {
  // The max-normalisation denominator must be the case-wide SOURCE-SIGNATURE max,
  // computed before the mode's suppression is applied. If it is taken from the
  // post-suppression counts instead, deleting the top emitter shrinks the
  // denominator and PROMOTES a mid-tier emitter to 1.0 — so a decision that is
  // supposed to remove one service's evidence instead hands its rank to another.
  //
  // This is a live correctness requirement, not a hypothetical: the two gating
  // modes exist to *subtract* a direction-symmetric signature, and a subtractive
  // gate that can also add signal is unfalsifiable as a ranking signal.
  const nodes = new Set<ServiceId>(['src', 'mid', 'down']);

  const flood = (service: string, n: number): FaultLogEntry[] =>
    Array.from({ length: n }, () =>
      makeLog(service, 'ERROR', 0, false, 'HttpServerErrorException', true),
    );

  // `src` owns the flood (300 lines) but its callee `down` outranks it, so the
  // joint gate suppresses `src`. `mid` emits a token volume and has no callee.
  const logs = (): FaultLogEntry[] => [...flood('src', 300), ...flood('mid', 3)];
  const joint = {
    edges: [makeEdge('src', 'down')],
    anomalyScores: new Map<ServiceId, number>([
      ['src', 0.4],
      ['down', 0.9],
    ]),
  };

  it('scales the surviving counts against the suppressed flood, not against themselves', () => {
    const scores = computeLogScores(logs(), nodes, 0, 'logicHttpJoint', joint);

    expect(scores.get('src')).toBe(0); // suppressed: its direction is victim
    expect(scores.get('mid')).toBeCloseTo(3 / 300); // 0.01, and NOT 1.0
  });

  it('never scores a service above what the ungated mode gives it', () => {
    const gated = computeLogScores(logs(), nodes, 0, 'logicHttpJoint', joint);
    const ungated = computeLogScores(logs(), nodes, 0, 'logicHttp');

    expect(ungated.get('src')).toBe(1);
    expect(ungated.get('mid')).toBeCloseTo(3 / 300);
    for (const id of nodes) {
      expect(gated.get(id) ?? 0).toBeLessThanOrEqual(ungated.get(id) ?? 0);
    }
  });

  it('never promotes a lone logic emitter above the flood it was selected out of', () => {
    // A spread framework-HTTP flood (dominance 5/12 = 0.42 < 0.5) is read as a
    // victim cascade, so EVERY framework-HTTP line is dropped, leaving one logic
    // line. That survivor must still be scaled against the flood.
    const spread = new Set<ServiceId>(['a', 'b', 'c', 'd']);
    const rows = [
      ...flood('a', 5),
      ...flood('b', 4),
      ...flood('c', 3),
      makeLog('d', 'ERROR', 0, true, 'NullPointerException', false),
    ];
    const scores = computeLogScores(rows, spread, 0, 'logicHttpDominant');

    expect(scores.get('d')).toBeCloseTo(1 / 5); // 0.2, and NOT 1.0
    expect(scores.get('a')).toBe(0);
    expect(scores.get('b')).toBe(0);
    expect(scores.get('c')).toBe(0);
  });

  it('leaves the non-suppressing modes unchanged (the two-level split is inert)', () => {
    // `count` does not admit framework-HTTP at all, so the fixture yields no
    // signal; `logicHttp` and `all` admit it and perform no suppression, so for
    // them the numerator and the denominator come from the same map.
    expect(computeLogScores(logs(), nodes, 0, 'count').size).toBe(0);

    const http = computeLogScores(logs(), nodes, 0, 'logicHttp');
    expect(http.get('src')).toBe(1);
    expect(http.get('mid')).toBeCloseTo(3 / 300);
    expect(http.get('down')).toBe(0);

    const all = computeLogScores(logs(), nodes, 0, 'all');
    expect(all.get('src')).toBe(1);
    expect(all.get('mid')).toBeCloseTo(3 / 300);
  });
});

describe('computeHttpVictimSet — invariant under monotone rescaling', () => {
  // `micro-kinetic-ts-docs/fse26-logicHttpJoint-falsified.md` attributes the mode's -19.4 pp to
  // `rankNormalization`: "the relative callee comparison operates on
  // RANK-NORMALISED scores (rank positions, not anomaly magnitudes), so a
  // cascade that raises every service's latency puts the source's own callees
  // above it and wrongly suppresses the source".
  //
  // That attribution is impossible. Both rescales the builder ships — min-max
  // and average-rank — are strictly monotone in the raw score (equal inputs map
  // to equal outputs; ordered inputs keep their order), and
  // `computeHttpVictimSet` evaluates nothing but `callee > self`. A strictly
  // monotone transform cannot change any strict inequality, so it cannot change
  // the victim set. These tests are the proof, kept in the suite so the same
  // mis-attribution is not made a second time.
  const chain = (n: number): { ids: string[]; edges: CallEdge[] } => {
    const ids = Array.from({ length: n }, (_, i) => 'svc' + String(i).padStart(2, '0'));
    const edges = ids.slice(0, -1).map((from, i) => makeEdge(from, ids[i + 1]!));
    return { ids, edges };
  };

  const minmax = (m: ReadonlyMap<ServiceId, number>): Map<ServiceId, number> => {
    const values = [...m.values()];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    return new Map([...m].map(([k, v]) => [k, hi - lo > 1e-10 ? (v - lo) / (hi - lo) : v]));
  };

  const same = (a: Set<ServiceId>, b: Set<ServiceId>): boolean =>
    a.size === b.size && [...a].every((x) => b.has(x));

  it('returns identical victims on the replace-code shape (the emitter holds the max)', () => {
    const { ids, edges } = chain(50);
    // Magnitude decays downstream, so the head emitter is the top-anomaly
    // service and no callee outranks it: nothing is a victim.
    const raw = new Map(ids.map((id, i) => [id, 1 - i / (ids.length - 1)]));

    expect(computeHttpVictimSet(edges, raw).size).toBe(0);
    expect(
      same(computeHttpVictimSet(edges, raw), computeHttpVictimSet(edges, rankNormalizeScores(raw))),
    ).toBe(true);
    expect(same(computeHttpVictimSet(edges, raw), computeHttpVictimSet(edges, minmax(raw)))).toBe(
      true,
    );
  });

  it('returns identical victims on the source-silent shape (the callee holds the max)', () => {
    const { ids, edges } = chain(50);
    // The silent source is the last link; every upstream emitter has a
    // more-anomalous callee, so the whole upstream chain is a victim set.
    const raw = new Map(ids.map((id, i) => [id, i / (ids.length - 1)]));

    expect(computeHttpVictimSet(edges, raw).size).toBe(ids.length - 1);
    expect(
      same(computeHttpVictimSet(edges, raw), computeHttpVictimSet(edges, rankNormalizeScores(raw))),
    ).toBe(true);
    expect(same(computeHttpVictimSet(edges, raw), computeHttpVictimSet(edges, minmax(raw)))).toBe(
      true,
    );
  });

  it('agrees with the raw victim set across 2000 randomised orderings', () => {
    const { ids, edges } = chain(50);
    let seed = 123456789;
    const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

    let mismatches = 0;
    for (let t = 0; t < 2000; t++) {
      // Signed values stress the rank implementation's sort and tie handling.
      const raw = new Map(ids.map((id) => [id, next() * 10 - 5]));
      if (
        !same(
          computeHttpVictimSet(edges, raw),
          computeHttpVictimSet(edges, rankNormalizeScores(raw)),
        )
      ) {
        mismatches++;
      }
    }

    expect(mismatches).toBe(0);
  });
});

describe('computeFailedEdgeScores', () => {
  const edge = (
    caller: string,
    callee: string,
    failed: number,
    baseline: number,
  ): FaultFailedEdge => ({ caller, callee, failed, baseline });

  it('credits the CALLEE of the failed calls, never the caller', () => {
    // The entire point of the signal: the log signal credits the service that
    // EMITS the error, which is the caller. This one credits the service the
    // error was emitted ABOUT. If it credited the caller it would be a weaker
    // copy of the log signal and would add no direction.
    const scores = computeFailedEdgeScores(
      [edge('ts-ui-dashboard', 'ts-order-service', 5, 0)],
      new Set(['ts-ui-dashboard', 'ts-order-service']),
    );

    expect(scores.get('ts-order-service')).toBe(1);
    expect(scores.has('ts-ui-dashboard')).toBe(false);
  });

  it('sums the fan-in across callers and max-normalises the field', () => {
    // A genuine fan-out: the same callee reached by two callers, plus a second
    // callee with LESS evidence, so the normalisation is observable rather than
    // trivially 1 for everything. A single-edge fixture cannot see this.
    // c's evidence is the SUM over its callers (2 + 6 = 8), not either edge.
    const scores = computeFailedEdgeScores(
      [edge('a', 'c', 2, 0), edge('b', 'c', 6, 0), edge('a', 'd', 2, 0)],
      new Set(['a', 'b', 'c', 'd']),
    );

    expect(scores.get('c')).toBe(1);
    expect(scores.get('d')).toBeCloseTo(2 / 8, 10);
    expect(scores.size).toBe(2);
  });

  it('subtracts each edge pre-injection baseline', () => {
    // `baseline` is measured over the PRE-injection window on the SAME edge. An
    // edge that was already failing is a deployment property, so only the rise
    // over its own baseline is evidence of this fault.
    const scores = computeFailedEdgeScores(
      [edge('a', 'b', 9, 8), edge('a', 'c', 3, 0)],
      new Set(['a', 'b', 'c']),
    );

    // b's net is 1 against c's 3, so b is one third of the max.
    expect(scores.get('c')).toBe(1);
    expect(scores.get('b')).toBeCloseTo(1 / 3, 10);
  });

  it('clamps a negative net at zero instead of penalising the callee', () => {
    // A permanently-broken edge that got BETTER after injection must not hand
    // its callee a negative score — that would penalise a service for a fault
    // it did not cause, and the weight is defined as a non-negative reward.
    const scores = computeFailedEdgeScores(
      [edge('a', 'b', 1, 5), edge('a', 'c', 2, 0)],
      new Set(['a', 'b', 'c']),
    );

    expect(scores.get('c')).toBe(1);
    expect(scores.has('b')).toBe(false);
  });

  it('ignores an edge whose callee is not a rankable node', () => {
    // Trace-derived edges can name a service with no metric series (the load
    // generator, a data-plane pod). The engine can only score nodes, so such an
    // edge must not enter the denominator either.
    const scores = computeFailedEdgeScores(
      [edge('a', 'loadgenerator', 100, 0), edge('a', 'c', 4, 0)],
      new Set(['a', 'c']),
    );

    expect(scores.get('c')).toBe(1);
    expect(scores.size).toBe(1);
  });

  it('ignores an edge whose CALLER is not a rankable node, in both modes', () => {
    // The callee-side guard alone is not enough. A service with no metric
    // series — typically the load generator — would otherwise pour its whole
    // synthetic failure volume into the callee's sum while contributing no
    // caller to the `mean` divisor, which is exactly the traffic distortion
    // `mean` exists to remove. The call-graph builder already drops edges
    // unless BOTH endpoints are present; the signal uses the same invariant.
    const edges = [edge('loadgenerator', 'b', 500, 0), edge('a', 'b', 10, 0)];
    const nodes = new Set(['a', 'b']);

    for (const mode of ['sum', 'mean'] as const) {
      const scores = computeFailedEdgeScores(edges, nodes, mode);
      // b's only usable evidence is a's 10 failures, not 510.
      expect(scores.get('b')).toBe(1);
      expect(scores.size).toBe(1);
    }
  });

  it('drops self-edges, which carry no direction', () => {
    const scores = computeFailedEdgeScores([edge('a', 'a', 5, 0)], new Set(['a']));
    expect(scores.size).toBe(0);
  });

  it('is empty for absent or empty input', () => {
    expect(computeFailedEdgeScores(undefined, new Set(['a'])).size).toBe(0);
    expect(computeFailedEdgeScores([], new Set(['a'])).size).toBe(0);
  });

  it('is empty rather than NaN when every net is zero', () => {
    // The degenerate case the max-normalisation divides by: if the max were 0
    // the naive division would emit NaN for every service, and a NaN score
    // silently poisons the whole sort comparator.
    const scores = computeFailedEdgeScores(
      [edge('a', 'b', 2, 2), edge('a', 'c', 0, 0)],
      new Set(['a', 'b', 'c']),
    );

    expect(scores.size).toBe(0);
  });

  it('is empty when the graph has no nodes', () => {
    expect(computeFailedEdgeScores([edge('a', 'b', 5, 0)], new Set()).size).toBe(0);
  });

  it('drops an edge whose counts are not finite numbers', () => {
    // A `null`/`undefined` count read out of a JSON tuple would make
    // `failed - baseline` NaN, and NaN propagates through the max into EVERY
    // score — poisoning the whole sort comparator rather than failing loudly.
    // Dropping the edge keeps the damage local to the edge that is malformed.
    const scores = computeFailedEdgeScores(
      [
        { caller: 'a', callee: 'b', failed: Number.NaN, baseline: 0 },
        { caller: 'a', callee: 'c', failed: 4, baseline: 0 },
      ],
      new Set(['a', 'b', 'c']),
    );

    expect(scores.get('c')).toBe(1);
    expect(scores.has('b')).toBe(false);
  });

  it('normalises so the top-scoring callee is exactly 1', () => {
    // Pinned as a contract: the term is `weight × score` with score in [0, 1],
    // which is what makes the weight comparable to the other signals.
    const scores = computeFailedEdgeScores(
      [edge('a', 'b', 37, 4), edge('a', 'c', 12, 0)],
      new Set(['a', 'b', 'c']),
    );

    expect(scores.get('b')).toBe(1);
    for (const value of scores.values()) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  describe('mean mode', () => {
    it('removes the fan-in amplification that lets a busy SYMPTOM out-score the source', () => {
      // THE failure mode `mean` exists to test. `t` receives calls from three
      // callers and `s` from one; on the raw SUM the busier service wins even
      // though the source's calls failed harder per caller. The cache averages
      // ~211 net failures per edge, so traffic volume, not fault severity,
      // dominates a sum.
      const edges = [
        edge('c1', 't', 40, 0),
        edge('c2', 't', 40, 0),
        edge('c3', 't', 40, 0),
        edge('c1', 's', 100, 0),
      ];
      const nodes = new Set(['c1', 'c2', 'c3', 't', 's']);

      // sum: t = 120 beats s = 100.
      const sum = computeFailedEdgeScores(edges, nodes, 'sum');
      expect(sum.get('t')).toBe(1);
      expect(sum.get('s')).toBeCloseTo(100 / 120, 10);

      // mean: t = 40 per caller, s = 100 per caller — the source now leads.
      const mean = computeFailedEdgeScores(edges, nodes, 'mean');
      expect(mean.get('s')).toBe(1);
      expect(mean.get('t')).toBeCloseTo(0.4, 10);
    });

    it('divides by DISTINCT callers, so one caller failing twice counts once', () => {
      // Two edges from the same caller must not inflate the divisor — the
      // divisor is the number of callers that saw failures, not the number of
      // records. (Duplicated caller/callee records would otherwise quietly
      // halve a service's score.)
      const scores = computeFailedEdgeScores(
        [edge('a', 'b', 50, 0), edge('a', 'b', 50, 0), edge('a', 'c', 30, 0)],
        new Set(['a', 'b', 'c']),
        'mean',
      );

      // b = 100 / 1 caller, c = 30 / 1 caller.
      expect(scores.get('b')).toBe(1);
      expect(scores.get('c')).toBeCloseTo(0.3, 10);
    });

    it('counts neither a self-edge nor an out-of-graph caller in the divisor', () => {
      // A self-call is not a caller: it says the service's own calls failed.
      // Equally, a caller with no rankable node never reaches the signal, so it
      // must not shrink the divisor either.
      const scores = computeFailedEdgeScores(
        [
          edge('b', 'b', 10, 0),
          edge('loadgenerator', 'b', 10, 0),
          edge('a', 'b', 100, 0),
          edge('a', 'c', 40, 0),
        ],
        new Set(['a', 'b', 'c']),
        'mean',
      );

      // b = 100 / 1 caller = 100; c = 40 / 1 = 40.
      expect(scores.get('b')).toBe(1);
      expect(scores.get('c')).toBeCloseTo(0.4, 10);
    });

    it('agrees with sum when every callee has exactly one failing caller', () => {
      // The two modes must be indistinguishable on a fan-in-free input, so a
      // difference in a run can only come from fan-in and not from an
      // independent change in behaviour.
      const edges = [edge('a', 'b', 30, 5), edge('c', 'd', 10, 0)];
      const nodes = new Set(['a', 'b', 'c', 'd']);

      const sum = computeFailedEdgeScores(edges, nodes, 'sum');
      const mean = computeFailedEdgeScores(edges, nodes, 'mean');
      expect(mean).toEqual(sum);
    });

    it('credits NOTHING to a callee with a single record once a floor is set', () => {
      // The measured defect this floor exists for: max-normalisation turns ONE
      // record into the full weight, so a single failed call outranks a source
      // whose own anomaly is maximal. All five FSE'26 regressions this signal
      // caused had a winner with exactly one contributing record.
      const edges = [edge('a', 'b', 100, 0), edge('c', 'd', 3, 0), edge('e', 'd', 3, 0)];
      const nodes = new Set(['a', 'b', 'c', 'd', 'e']);

      const unguarded = computeFailedEdgeScores(edges, nodes, 'sum', 1);
      expect(unguarded.has('b')).toBe(true);
      expect(unguarded.has('d')).toBe(true);

      const guarded = computeFailedEdgeScores(edges, nodes, 'sum', 2);
      expect(guarded.has('b')).toBe(false);
      expect(guarded.get('d')).toBe(1);
    });

    it('removes a guarded callee from the normalisation denominator too', () => {
      // Otherwise the services that survive are rescaled against evidence the
      // signal refused to use, so the floor would change every other score.
      const edges = [edge('a', 'b', 1000, 0), edge('c', 'd', 2, 0), edge('e', 'd', 2, 0)];
      const nodes = new Set(['a', 'b', 'c', 'd', 'e']);

      const scores = computeFailedEdgeScores(edges, nodes, 'sum', 2);
      expect(scores.has('b')).toBe(false);
      // d is the maximum among what remains, so it is 1 — not 4/1000.
      expect(scores.get('d')).toBe(1);
    });

    it('credits nothing at all when every callee is below the floor', () => {
      const scores = computeFailedEdgeScores([edge('a', 'b', 9, 0)], new Set(['a', 'b']), 'sum', 3);
      expect(scores.size).toBe(0);
    });

    it('leaves the shipped behaviour unchanged at the default floor of 1', () => {
      const edges = [edge('a', 'b', 100, 0), edge('c', 'd', 3, 0)];
      const nodes = new Set(['a', 'b', 'c', 'd']);
      expect(computeFailedEdgeScores(edges, nodes)).toEqual(
        computeFailedEdgeScores(edges, nodes, 'sum', 1),
      );
      // One record is still enough at the default.
      expect(computeFailedEdgeScores([edge('a', 'b', 1, 0)], new Set(['a', 'b'])).get('b')).toBe(1);
    });

    it('defaults to sum, the mode the published ablation measured', () => {
      const edges = [edge('c1', 't', 40, 0), edge('c2', 't', 40, 0), edge('c1', 's', 100, 0)];
      const nodes = new Set(['c1', 'c2', 't', 's']);

      expect(computeFailedEdgeScores(edges, nodes)).toEqual(
        computeFailedEdgeScores(edges, nodes, 'sum'),
      );
    });
  });
});

describe('computeEdgeLatencyScores', () => {
  /** One per-edge latency record, in millisecond means either side of the injection. */
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });

  it('credits the callee with the LARGEST inbound rise, not the mean over callers', () => {
    // One caller going from 1 ms to 100 ms is the signal. A mean over the three
    // callers would give 34x and bury it behind the two that did not move.
    const scores = computeEdgeLatencyScores(
      [lat('a', 'target', 10, 10), lat('b', 'target', 10, 10), lat('c', 'target', 1, 100)],
      new Set(['a', 'b', 'c', 'target']),
    );

    expect(scores.get('target')).toBe(1);
  });

  it('normalises to the largest rise in the case, so the top callee is 1', () => {
    const scores = computeEdgeLatencyScores(
      [lat('a', 'small', 10, 20), lat('b', 'big', 10, 1000)],
      new Set(['a', 'b', 'small', 'big']),
    );

    expect(scores.get('big')).toBe(1);
    expect(scores.get('small')!).toBeGreaterThan(0);
    expect(scores.get('small')!).toBeLessThan(1);
  });

  it('compresses the rise, so a 10x larger edge is nowhere near 10x the score', () => {
    // The measured range spans 0.3 to 2048, so the scale matters. These two rises
    // are 8x and 80x — a LINEAR scale would report the second as exactly 10x the
    // first, which is how one pathological caller comes to own every case. The
    // fixture avoids powers of ten on purpose: `log1p(9)` and `log1p(99)` are
    // `ln(10)` and `ln(100)`, whose ratio is exactly 2, and a coincidental
    // equality would pin arithmetic rather than the property under test.
    const scores = computeEdgeLatencyScores(
      [lat('a', 'small', 2, 16), lat('b', 'large', 2, 160)],
      new Set(['a', 'b', 'small', 'large']),
    );
    const ratio = scores.get('large')! / scores.get('small')!;

    expect(ratio).toBeGreaterThan(1);
    expect(ratio).toBeLessThan(3);
  });

  it('ignores an edge with an endpoint outside the graph', () => {
    // Same rule as the failed-edge signal, for the same reason: an unrankable
    // service cannot be credited, so letting its edge set the case maximum would
    // rescale every in-graph score against evidence no candidate can act on.
    const scores = computeEdgeLatencyScores(
      [lat('a', 'inside', 10, 20), lat('ghost', 'outside', 1, 1000)],
      new Set(['a', 'inside']),
    );

    expect(scores.get('inside')).toBe(1);
    expect(scores.has('outside')).toBe(false);
  });

  it('ignores self-calls', () => {
    expect(computeEdgeLatencyScores([lat('a', 'a', 1, 1000)], new Set(['a'])).size).toBe(0);
  });

  it('ignores a non-finite or non-positive measurement rather than propagating it', () => {
    // `pre <= 0` divides to Infinity and `NaN` poisons the division that
    // normalises the case, so both are dropped before they can reach a score.
    const scores = computeEdgeLatencyScores(
      [
        lat('a', 'zeroPre', 0, 5),
        lat('b', 'negativePre', -1, 5),
        lat('c', 'nanPost', 1, Number.NaN),
        lat('d', 'infPre', Number.POSITIVE_INFINITY, 5),
        lat('e', 'good', 1, 2),
      ],
      new Set(['a', 'b', 'c', 'd', 'e', 'zeroPre', 'negativePre', 'nanPost', 'infPre', 'good']),
    );

    expect([...scores.keys()]).toEqual(['good']);
  });

  it('returns an EMPTY map when every measurable edge got FASTER', () => {
    // There is no rise to normalise against. Crediting nobody is the correct
    // reading; dividing by a zero maximum would put NaN into every final score
    // in the case instead.
    const scores = computeEdgeLatencyScores(
      [lat('a', 'fast', 100, 10), lat('b', 'faster', 100, 1)],
      new Set(['a', 'b', 'fast', 'faster']),
    );

    expect(scores.size).toBe(0);
  });

  it('returns an empty map for absent or empty input, never zeroed rows', () => {
    // A callee with no measurement must be ABSENT from the map: present-with-0
    // would read as a measured flat latency, which is the one value that means
    // no evidence.
    expect(computeEdgeLatencyScores(undefined, new Set(['a'])).size).toBe(0);
    expect(computeEdgeLatencyScores([], new Set(['a'])).size).toBe(0);
  });

  it('is inert at a weight of zero, whatever the measurements say', () => {
    // Weight 0 is the ABLATION, not the shipped default — the shipped value is
    // `DEFAULT_LAT_WEIGHT`. The property tested here is the gating: the term is
    // additive and multiplied by `latWeight`, so a case carrying latency evidence
    // scores exactly as it did before the field existed when the weight is 0 —
    // `x + 0 * y === x`. That is what let the converter ship the field before the
    // signal was trusted.
    const scores = computeEdgeLatencyScores([lat('a', 'b', 1, 1000)], new Set(['a', 'b']));
    const weight = 0;

    expect(0.5 + weight * (scores.get('b') ?? 0)).toBe(0.5);
  });
});

describe('computeEdgeLatencyScores — the rise floor', () => {
  /**
   * The floor is the generalisation of the shipped shape rather than an addition to
   * it: the shipped term credits any rise above 1, and the floor asks a rise to clear
   * a threshold first. Its boundary is therefore today's behaviour, which is what
   * makes it usable as an ablation — every comparison starts from the shipped term
   * instead of from an approximation of it.
   */
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });
  // Every caller AND callee has to be in the graph: an edge with an endpoint outside
  // it is ignored outright, so a set that covers only the callers would make every
  // assertion below vacuous — which is what the first draft of this fixture did.
  const ids = new Set(['a', 'b', 'big', 'small', 'flat', 'c']);
  const three = () => [
    lat('a', 'big', 1, 100), // rise 100
    lat('a', 'small', 1, 5), // rise 5
    lat('a', 'flat', 1, 0.5), // rise 0.5 — not a rise at all
  ];

  it('is identical to the shipped shape at a floor of 1', () => {
    expect([...computeEdgeLatencyScores(three(), ids, 1)]).toEqual([
      ...computeEdgeLatencyScores(three(), ids),
    ]);
  });

  it('drops a rise below the floor, so the callee reads as UNMEASURED', () => {
    // ABSENT, not zero. A zeroed row would claim a measured flat latency, and it
    // would keep the callee rankable by this term — which is the single thing the
    // floor exists to stop.
    const scores = computeEdgeLatencyScores(three(), ids, 10);

    expect(scores.has('small')).toBe(false);
    expect(scores.get('big')).toBe(1);
  });

  it('keeps a rise at or below 1, which is not evidence of a rise', () => {
    // The engine's rule is that such a callee is present with magnitude 0, not
    // absent. Redefining that here would make floors disagree with the engine on
    // cases that have nothing to do with floors.
    const scores = computeEdgeLatencyScores(three(), ids, 10);

    expect(scores.has('flat')).toBe(true);
    expect(scores.get('flat')).toBe(0);
  });

  it('cannot renormalise: the divisor is the case maximum either way', () => {
    // A floor removes rises BELOW a threshold, so the surviving maximum is always the
    // case maximum. The floor is therefore a pure MASK — it deletes votes and never
    // reweights them — which is why it can never remove a spurious competitor without
    // also removing that service as a creditee.
    expect(computeEdgeLatencyScores(three(), ids, 10).get('big')).toBe(
      computeEdgeLatencyScores(three(), ids).get('big'),
    );
  });

  it('applies to the callee MAX, not to each edge', () => {
    // The signal credits the largest rise over a callee's inbound edges, so the floor
    // has to be applied AFTER that maximum. Applying it per edge would drop the 5x
    // edge and keep the 20x one — a different signal, and one that would let a
    // callee's own noisy edge decide whether it is rankable at all.
    const scores = computeEdgeLatencyScores([lat('a', 'c', 1, 5), lat('b', 'c', 1, 20)], ids, 10);

    expect(scores.get('c')).toBe(1);
  });

  it('returns an empty map when the floor is above every rise', () => {
    const scores = computeEdgeLatencyScores(three(), ids, 101);

    expect(scores.size).toBe(0);
  });
});

describe('computeEdgeLatencyScores — the convex credit shape', () => {
  const ids = new Set(['a', 'big', 'small', 'flat']);
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });
  // rise 100 is the champion (log1p 99), rise 5 is a partial candidate (log1p 4).
  const edges = () => [lat('a', 'big', 1, 100), lat('a', 'small', 1, 5), lat('a', 'flat', 1, 0.5)];
  const shareOfSmall = Math.log1p(4) / Math.log1p(99);

  it('ships linear, and names the shape vocabulary exhaustively', () => {
    expect(DEFAULT_LATENCY_CREDIT_SHAPE).toBe('linear');
    expect(Object.keys(LATENCY_CREDIT_SHAPES).sort()).toEqual(['convex', 'linear']);
    expect(isLatencyCreditShape('linear')).toBe(true);
    expect(isLatencyCreditShape('convex')).toBe(true);
    expect(isLatencyCreditShape('quadratic')).toBe(false);
    expect(isLatencyCreditShape('toString')).toBe(false);
  });

  it('is the identity at every floor when the shape is linear', () => {
    for (const floor of [1, 2, 10]) {
      expect([...computeEdgeLatencyScores(edges(), ids, floor, 'linear')]).toEqual([
        ...computeEdgeLatencyScores(edges(), ids, floor),
      ]);
    }
  });

  it('keeps the champion at 1 and contracts partial credit to the power', () => {
    const scores = computeEdgeLatencyScores(edges(), ids, 2, 'convex');

    expect(scores.get('big')).toBe(1);
    expect(scores.get('small')).toBeCloseTo(Math.pow(shareOfSmall, LAT_CREDIT_CONVEX_EXPONENT), 12);
    // The contraction is real: the partial share is strictly below its linear reading.
    expect(scores.get('small')!).toBeLessThan(shareOfSmall);
  });

  it('keeps a flat callee at zero rather than manufacturing evidence', () => {
    const scores = computeEdgeLatencyScores(edges(), ids, 2, 'convex');

    expect(scores.get('flat')).toBe(0);
  });

  it('acts at exactly the gate floor and stays linear one tick below it', () => {
    const atGate = computeEdgeLatencyScores(edges(), ids, LAT_CREDIT_CONVEX_MIN_FLOOR, 'convex');
    const below = computeEdgeLatencyScores(
      edges(),
      ids,
      LAT_CREDIT_CONVEX_MIN_FLOOR - 0.001,
      'convex',
    );

    expect(atGate.get('small')).toBeCloseTo(Math.pow(shareOfSmall, LAT_CREDIT_CONVEX_EXPONENT), 12);
    expect(below.get('small')).toBeCloseTo(shareOfSmall, 12);
  });

  it('returns an empty map for an unmeasured case under either shape', () => {
    expect(computeEdgeLatencyScores([], ids, 2, 'convex').size).toBe(0);
    expect(computeEdgeLatencyScores(undefined, ids, 2, 'convex').size).toBe(0);
  });
});

describe('computeEdgeLatencyScores — the baseline shrink', () => {
  const ids = new Set(['a', 'small', 'large', 'flat']);
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });
  // Two callees with the SAME raw rise (10x): one 1.5 ms baseline, one 100 ms baseline. With a 3 ms
  // pseudocount the small-baseline edge is credited (15+3)/(1.5+3) = 4x and the large one
  // (1000+3)/(100+3) = 9.74x, so the large-baseline candidate becomes the champion.
  const edges = () => [lat('a', 'small', 1.5, 15), lat('a', 'large', 100, 1000)];

  it('ships OFF at 0 and is the identity when off', () => {
    expect(DEFAULT_LAT_BASELINE_SHRINK_MS).toBe(0);
    expect([...computeEdgeLatencyScores(edges(), ids, 1, 'linear', 0)]).toEqual([
      ...computeEdgeLatencyScores(edges(), ids, 1, 'linear'),
    ]);
  });

  it('discounts the small-baseline ratio and keeps the champion at 1', () => {
    const raw = computeEdgeLatencyScores(edges(), ids, 1);
    const shrunk = computeEdgeLatencyScores(edges(), ids, 1, 'linear', 3);

    // Both raw rises are 10x, so without the shrink both sit at the champion share.
    expect(raw.get('small')).toBe(1);
    expect(raw.get('large')).toBe(1);
    const largeMag = Math.log1p((1000 + 3) / (100 + 3) - 1);
    const smallMag = Math.log1p((15 + 3) / (1.5 + 3) - 1);
    expect(shrunk.get('large')).toBe(1);
    expect(shrunk.get('small')).toBeCloseTo(smallMag / largeMag, 12);
    expect(shrunk.get('small')!).toBeLessThan(1);
  });

  it('reads the FLOOR from the raw rise, so the shrink cannot drop an admitted edge', () => {
    // Raw rise 20 on a 1 ms baseline: the shrunk rise is only 5.75, below a 10.3 floor. Admitted
    // because the floor judged the raw rise; the credit itself is the shrunk one.
    const shrunk = computeEdgeLatencyScores([lat('a', 'small', 1, 20)], ids, 10.3, 'linear', 3);
    expect(shrunk.get('small')).toBe(1);
    // And a raw rise BELOW the floor is still masked: the shrink never widens the population.
    const masked = computeEdgeLatencyScores([lat('a', 'small', 1, 5)], ids, 10.3, 'linear', 3);
    expect(masked.size).toBe(0);
  });

  it('returns an empty map for absent or empty input under a shrink', () => {
    expect(computeEdgeLatencyScores(undefined, ids, 1, 'linear', 3).size).toBe(0);
    expect(computeEdgeLatencyScores([], ids, 1, 'linear', 3).size).toBe(0);
  });
});

describe('maxInboundLatencyRise', () => {
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });
  const nodes = new Set(['a', 'b', 'c', 'target']);

  it('returns 0 when there are no edges', () => {
    expect(maxInboundLatencyRise(undefined, nodes)).toBe(0);
    expect(maxInboundLatencyRise([], nodes)).toBe(0);
  });

  it('returns the largest rise over admitted edges', () => {
    expect(
      maxInboundLatencyRise(
        [lat('a', 'target', 10, 20), lat('b', 'target', 10, 500), lat('c', 'c', 10, 100)],
        nodes,
      ),
    ).toBe(50);
  });

  it('ignores edges the term will not read: outside nodes, self-calls, bad baselines', () => {
    const edges: FaultEdgeLatency[] = [
      lat('outside', 'target', 10, 900), // caller outside the graph
      lat('a', 'outside', 10, 800), // callee outside the graph
      lat('a', 'a', 10, 700), // self-call
      lat('a', 'target', 0, 600), // non-positive baseline
      lat('a', 'target', Number.NaN, 500), // non-finite baseline
      lat('a', 'target', 10, Number.POSITIVE_INFINITY), // non-finite post
      lat('b', 'target', 10, 20), // the only admitted edge: 2x
    ];
    expect(maxInboundLatencyRise(edges, nodes)).toBe(2);
  });

  it('returns 0 when no edge is admitted', () => {
    expect(maxInboundLatencyRise([lat('a', 'a', 10, 100)], nodes)).toBe(0);
  });
});

describe('computePoolMetricScores', () => {
  const ids = new Set<ServiceId>(['pool-svc', 'cpu-svc', 'silent']);

  const dominant = (
    entries: Record<string, string>,
  ): ReadonlyMap<ServiceId, { label: string; head: number[]; tail: number[] }> =>
    new Map(Object.entries(entries).map(([id, label]) => [id, { label, head: [1], tail: [2] }]));

  it('credits a service whose anomaly maximum is a pool series, and nobody else', () => {
    // The indicator is 1/0, not a magnitude: the term is a fixed subtraction, so a
    // service with a huge pool anomaly and one with a tiny one are treated alike.
    const scores = computePoolMetricScores(
      dominant({
        'pool-svc': `${POOL_METRIC_PREFIX}use_time.max`,
        'cpu-svc': 'container.cpu.usage',
        silent: 'jvm.system.cpu.load_1m',
      }),
      ids,
    );

    expect(scores.get('pool-svc')).toBe(1);
    expect(scores.get('cpu-svc')).toBe(0);
    expect(scores.get('silent')).toBe(0);
  });

  it('is 0 — never 1 — for a service whose dominant metric was not measured', () => {
    // Absence must not become the penalised state: subtracting from a service the
    // engine never scored is a fabricated finding, and it would grow with the
    // weight. Only a MEASURED dominance is punished.
    const scores = computePoolMetricScores(dominant({ 'cpu-svc': 'container.cpu.usage' }), ids);

    expect(scores.get('pool-svc')).toBe(0);
    expect(scores.get('silent')).toBe(0);
  });

  it('returns an empty map when the case carries no dominance at all', () => {
    expect(computePoolMetricScores(undefined, ids).size).toBe(0);
    expect(computePoolMetricScores(new Map(), new Set<ServiceId>()).size).toBe(0);
  });

  it('matches every series of the family, and only whole segments of it', () => {
    // The family has several series (`use_time`, `wait_time`, `timeouts`) and the
    // census that sized this term counted them as ONE population; a classifier keyed
    // on the full name would see three much smaller ones. The separator is what keeps
    // the match a family rather than a prefix coincidence.
    const scores = computePoolMetricScores(
      dominant({
        'pool-svc': `${POOL_METRIC_PREFIX}wait_time.max`,
        'cpu-svc': `${POOL_METRIC_PREFIX.replace(/\.$/, '')}Total`,
      }),
      new Set<ServiceId>(['pool-svc', 'cpu-svc']),
    );

    expect(scores.get('pool-svc')).toBe(1);
    expect(scores.get('cpu-svc')).toBe(0);
    expect(POOL_METRIC_PREFIX.endsWith('.')).toBe(true);
  });
});

describe('computeStabilityScores', () => {
  const ids = new Set<ServiceId>(['stable', 'mid', 'noisy', 'silent']);

  /** The dominant metric's record, reduced to the one field this signal reads. */
  const dominant = (
    entries: Record<string, number | undefined>,
  ): ReadonlyMap<ServiceId, { breakdown?: { cv: number } }> =>
    new Map(
      Object.entries(entries).map(([id, cv]) => [
        id,
        cv === undefined ? {} : { breakdown: { cv } },
      ]),
    );

  it('credits the LOWEST dispersion bonus in the case, and ranks the rest', () => {
    // Rank-normalised like `rankNormalizeScores`, over the decisive metric's `cv` bonus and
    // ASCENDING: the separator's own direction is that the true source is the steadier service.
    const scores = computeStabilityScores(dominant({ stable: 0.02, mid: 0.05, noisy: 0.075 }), ids);

    expect(scores.get('stable')).toBe(1);
    expect(scores.get('mid')).toBeCloseTo(0.5, 12);
    expect(scores.get('noisy')).toBe(0);
  });

  it('omits a service whose dominant metric carries no composition — never a zero', () => {
    // `undefined` is not a measured `cv` of zero, and the distinction is the whole point: the
    // bonus IS zero for 20% of services whose raw cv is at or below 0.5, so a service the engine
    // could not decompose must not be ranked as though it had been measured as maximally stable.
    const scores = computeStabilityScores(dominant({ stable: 0.02, mid: 0.05 }), ids);

    expect(scores.has('silent')).toBe(false);
    expect(scores.get('stable')).toBe(1);
  });

  it('is inert with a single measured service — one bonus is not a comparison', () => {
    expect(computeStabilityScores(dominant({ stable: 0.02 }), ids).size).toBe(0);
  });

  it('averages the ranks of equal bonuses rather than ordering equals', () => {
    // Two services the statistic cannot tell apart must not be separated by whichever one a sort
    // left first — the same rule `rankNormalizeScores` applies to tied anomaly scores.
    const scores = computeStabilityScores(
      dominant({ a: 0.02, b: 0.02, c: 0.05 }),
      new Set<ServiceId>(['a', 'b', 'c']),
    );

    expect(scores.get('a')).toBeCloseTo(0.75, 12);
    expect(scores.get('b')).toBeCloseTo(0.75, 12);
    expect(scores.get('c')).toBe(0);
  });

  it('returns an empty map when nothing was measured', () => {
    expect(computeStabilityScores(undefined, ids).size).toBe(0);
    expect(computeStabilityScores(new Map(), ids).size).toBe(0);
    expect(computeStabilityScores(dominant({ silent: undefined }), ids).size).toBe(0);
  });
});

describe('computeDispersionResiduals', () => {
  /** The dominant metric's record with the two fields this signal reads. */
  const labelled = (
    entries: Record<string, { label: string; cv?: number }>,
  ): ReadonlyMap<ServiceId, { label: string; dispersionCv?: number }> =>
    new Map(
      Object.entries(entries).map(([id, e]) => [
        id,
        e.cv === undefined ? { label: e.label } : { label: e.label, dispersionCv: e.cv },
      ]),
    );

  const idsOf = (entries: Record<string, unknown>): Set<ServiceId> =>
    new Set<ServiceId>(Object.keys(entries));

  it('reads a family from the label’s first two segments, and the whole name below that', () => {
    // The corpus carries 50 services against 85–87 distinct labels, so an exact-label reference is
    // one member wide on average and the term would be absent by construction. Two segments is the
    // coarsest key that still keeps `k8s.pod.memory.rss` away from `k8s.deployment.desired`.
    expect(metricFamily('k8s.pod.memory.rss')).toBe('k8s.pod');
    expect(metricFamily('jvm.memory.committed')).toBe('jvm.memory');
    expect(metricFamily('container.cpu.usage')).toBe('container.cpu');
    expect(metricFamily('db.client.connections.usage')).toBe('db.client');
    expect(metricFamily('processedLogs')).toBe('processedLogs');
    expect(metricFamily('queueSize')).toBe('queueSize');
    expect(metricFamily('a.b')).toBe('a.b');
    expect(metricFamily('')).toBe('');
  });

  it('is SIGNED: steady relative to the peers is positive, dispersed is negative, typical is zero', () => {
    // Peers exclude the node itself, so the reference for `low` is the median of {0.02, 0.03} = 0.025
    // and its MAD is 0.005. Had the node been left in its own reference the answer would be 1, and the
    // assertion at 3 is what distinguishes the two designs.
    const { scores } = computeDispersionResiduals(
      labelled({
        low: { label: 'container.cpu.usage', cv: 0.01 },
        mid: { label: 'container.cpu.usage', cv: 0.02 },
        high: { label: 'container.cpu.usage', cv: 0.03 },
      }),
      idsOf({ low: 1, mid: 1, high: 1 }),
      'family',
    );

    expect(scores.get('low')).toBeCloseTo(3, 12);
    expect(scores.get('mid')).toBeCloseTo(0, 12);
    expect(scores.get('high')).toBeCloseTo(-3, 12);
  });

  it('never compares across families, so a node alone in its family is ABSENT rather than flattered', () => {
    // Three noisy `container.cpu` nodes and one steady `jvm.memory` node. Unbinned, the steady node
    // would read as the most stable thing in the case; binned, its family has no second member and
    // the statistic says nothing about it — which is the correct answer, not a zero.
    const dominant = labelled({
      a: { label: 'container.cpu.usage', cv: 0.4 },
      b: { label: 'container.cpu.usage', cv: 0.5 },
      c: { label: 'container.cpu.usage', cv: 0.6 },
      quiet: { label: 'jvm.memory.committed', cv: 0.001 },
    });
    const ids = idsOf({ a: 1, b: 1, c: 1, quiet: 1 });

    const binned = computeDispersionResiduals(dominant, ids, 'family');
    expect(binned.scores.has('quiet')).toBe(false);
    expect(binned.scores.get('a')).toBeGreaterThan(0);
    expect(binned.scores.get('c')).toBeLessThan(0);
    expect(binned.census.singletonFamilies).toBe(1);
    expect(binned.census.absent).toBe(1);

    const unbinned = computeDispersionResiduals(dominant, ids, 'none');
    expect(unbinned.scores.get('quiet')!).toBeGreaterThan(0);
    expect(unbinned.census.absent).toBe(0);
  });

  it('never standardises against a single peer — one comparison is not a scale', () => {
    const { scores, census } = computeDispersionResiduals(
      labelled({
        a: { label: 'k8s.pod.memory.rss', cv: 0.1 },
        b: { label: 'k8s.pod.memory.rss', cv: 0.2 },
      }),
      idsOf({ a: 1, b: 1 }),
      'family',
    );

    expect(scores.size).toBe(0);
    expect(census.peerShort).toBe(2);
    expect(census.absent).toBe(2);
  });

  it('is ABSENT when the peers carry no spread at all, because the divisor does not exist', () => {
    // Three identical dispersions: the median equals every peer, so MAD is exactly 0. A residual here
    // would be an infinity dressed as a number, and a 0 would claim the node is typical of a group
    // whose typicality is undefined.
    const { scores, census } = computeDispersionResiduals(
      labelled({
        a: { label: 'jvm.cpu.load', cv: 0.25 },
        b: { label: 'jvm.cpu.load', cv: 0.25 },
        c: { label: 'jvm.cpu.load', cv: 0.25 },
      }),
      idsOf({ a: 1, b: 1, c: 1 }),
      'family',
    );

    expect(scores.size).toBe(0);
    expect(census.zeroMad).toBe(3);
  });

  it('omits a service whose dominant metric carries no composition — never a zero', () => {
    const { scores, census } = computeDispersionResiduals(
      labelled({
        a: { label: 'container.cpu.usage', cv: 0.01 },
        b: { label: 'container.cpu.usage', cv: 0.02 },
        c: { label: 'container.cpu.usage', cv: 0.03 },
        silent: { label: 'container.cpu.usage' },
      }),
      idsOf({ a: 1, b: 1, c: 1, silent: 1 }),
      'family',
    );

    expect(scores.has('silent')).toBe(false);
    expect(census.measured).toBe(3);
    expect(census.scored).toBe(3);
  });

  it('counts every absence under exactly one heading', () => {
    // The census explains the statistic, so it cannot be able to disagree with it: a node either
    // scores or is absent for one of the two named reasons.
    const { scores, census } = computeDispersionResiduals(
      labelled({
        scored1: { label: 'container.cpu.usage', cv: 0.01 },
        scored2: { label: 'container.cpu.usage', cv: 0.02 },
        scored3: { label: 'container.cpu.usage', cv: 0.04 },
        alone: { label: 'http.server.requests', cv: 0.9 },
        flat1: { label: 'jvm.class.loaded', cv: 0.3 },
        flat2: { label: 'jvm.class.loaded', cv: 0.3 },
        flat3: { label: 'jvm.class.loaded', cv: 0.3 },
      }),
      idsOf({ scored1: 1, scored2: 1, scored3: 1, alone: 1, flat1: 1, flat2: 1, flat3: 1 }),
      'family',
    );

    expect(scores.size).toBe(3);
    expect(census.services).toBe(7);
    expect(census.measured).toBe(7);
    expect(census.families).toBe(3);
    expect(census.singletonFamilies).toBe(1);
    expect(census.scored).toBe(3);
    expect(census.absent).toBe(census.measured - census.scored);
    expect(census.absent).toBe(census.zeroMad + census.peerShort);
  });

  it('returns an empty map and a zeroed census when nothing was measured', () => {
    for (const dominant of [undefined, new Map()] as const) {
      const { scores, census } = computeDispersionResiduals(
        dominant,
        idsOf({ a: 1, b: 1 }),
        'family',
      );
      expect(scores.size).toBe(0);
      expect(census.services).toBe(2);
      expect(census.measured).toBe(0);
    }
  });

  it('has no residual for a node outside the candidate set', () => {
    const { scores } = computeDispersionResiduals(
      labelled({
        a: { label: 'container.cpu.usage', cv: 0.01 },
        b: { label: 'container.cpu.usage', cv: 0.02 },
        c: { label: 'container.cpu.usage', cv: 0.03 },
        outsider: { label: 'container.cpu.usage', cv: 0.5 },
      }),
      idsOf({ a: 1, b: 1, c: 1 }),
      'family',
    );

    expect(scores.has('outsider')).toBe(false);
    expect(scores.size).toBe(3);
  });

  it('never lets a node be its own reference, which a two-member family would hide', () => {
    // `leave-one-out` is invisible with an ODD peer count but changes every answer with an even one:
    // with three nodes the two designs differ only by a factor, and this pins the factor.
    const { scores } = computeDispersionResiduals(
      labelled({
        a: { label: 'jvm.buffer.count', cv: 0.0 },
        b: { label: 'jvm.buffer.count', cv: 0.1 },
        c: { label: 'jvm.buffer.count', cv: 0.2 },
      }),
      idsOf({ a: 1, b: 1, c: 1 }),
      'family',
    );

    // peers(a) = {0.1, 0.2}: median 0.15, MAD 0.05, residual (0.15 − 0.0) / 0.05 = 3.
    expect(scores.get('a')).toBeCloseTo(3, 12);
    expect(scores.get('b')).toBeCloseTo(0, 12);
    expect(scores.get('c')).toBeCloseTo(-3, 12);
  });
});

describe('the log-signal vocabulary has one owner, and it is the union', () => {
  // A mode is a claim about WHICH lines are evidence, and the union is where the claim is
  // stated. Before this guard lived beside it, the vocabulary was written twice by hand —
  // once per runner — and the two copies disagreed: the FSE'26 parser accepted all six
  // members while the RCAEval one accepted two and silently mapped the other four onto
  // `count`. `run-rcaeval.ts` then wrote the two-member subset a THIRD time, in its own
  // DI signature, so a widening in one place would not have compiled in the others.
  //
  // The guard is therefore asserted here against the union it guards, not against a copy
  // of the list: `LOG_SIGNAL_MODES` is typed `Record<LogSignalMode, true>`, so adding a
  // member to the union is a COMPILE error until the record names it, and the count below
  // makes the same addition a TEST failure until the list is extended deliberately.
  it('accepts every member of the union, and the record is exhaustive over it', () => {
    const members = Object.keys(LOG_SIGNAL_MODES).sort();
    expect(members).toEqual([
      'all',
      'count',
      'logicHttp',
      'logicHttpDominant',
      'logicHttpEndpoint',
      'logicHttpJoint',
      'novelty',
    ]);
    // One member, one spelling: the guard is case-sensitive, so `LOGICHTTP` is NOT a mode
    // and a caller that passes it gets the published default rather than a silent match.
    for (const mode of members) {
      expect(isLogSignalMode(mode), mode).toBe(true);
      expect(isLogSignalMode(mode.toUpperCase()), mode).toBe(false);
    }
  });

  it('refuses everything that is not a member, including the shape of one', () => {
    // Non-vacuity: the guard must reject far more than it accepts, and the near-misses are
    // the ones a hand-written `||` chain gets wrong — a prefix, a suffix, and the empty
    // string that a missing value leaves behind.
    for (const value of ['', 'logi', 'logicHttpJointt', 'all ', 'COUNT', 'counts']) {
      expect(isLogSignalMode(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('does not inherit from Object.prototype', () => {
    // `hasOwnProperty.call` rather than `in`: a `Record` is an object, so `'constructor'`
    // and `'toString'` are reachable through the prototype chain and `in` would accept
    // them. This is the one arm where the guard's implementation, not its vocabulary, is
    // the thing under test — and `toString` is a token a dispatch could really send.
    expect(isLogSignalMode('toString')).toBe(false);
    expect(isLogSignalMode('constructor')).toBe(false);
    expect(isLogSignalMode('__proto__')).toBe(false);
  });
});

describe('the log signal’s SCALE — `max`, `saturating` and `share`', () => {
  const nodes = new Set<ServiceId>(['a', 'b', 'c']);
  const flood = (service: string, count: number): FaultLogEntry[] =>
    Array.from({ length: count }, () => makeLog(service, 'ERROR'));

  it('gives the same one-line flood a full vote under `max` and a fraction under `saturating`', () => {
    // The defect, stated as an arithmetic fact rather than an adjective. A case where the loudest service
    // emitted ONE line is a case whose log evidence is a single observation — and `max` divides by that same
    // one line, so it pays the term's entire weight for it. `saturating` reads the volume on an absolute
    // scale instead: one line is `1 − e^(−1/25)` of the weight, which is under four percent.
    const logs = flood('a', 1);
    const maxed = computeLogScores(logs, nodes, 0);
    const saturated = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, 'saturating');

    expect(maxed.get('a')).toBe(1);
    expect(saturated.get('a')).toBeCloseTo(1 - Math.exp(-1 / LOG_SATURATION_COUNT), 12);
    expect(saturated.get('a')!).toBeLessThan(0.05);
  });

  it('keeps the ORDER the two arms imply, on a case with a real flood', () => {
    // The arm is a SCALE and not a second statistic: it may not reorder the candidates, because a change that
    // reordered them would be a different term wearing the scale's name.
    const logs = [...flood('a', 400), ...flood('b', 30), ...flood('c', 3)];
    const maxed = computeLogScores(logs, nodes, 0);
    const saturated = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, 'saturating');

    expect(maxed.get('a')).toBe(1);
    expect(maxed.get('b')).toBeCloseTo(30 / 400, 12);
    expect(saturated.get('a')!).toBeGreaterThan(saturated.get('b')!);
    expect(saturated.get('b')!).toBeGreaterThan(saturated.get('c')!);
    // …and the large flood still keeps almost all of the weight: 400 lines is `1 − e^(−16) ≈ 1`.
    expect(saturated.get('a')!).toBeGreaterThan(0.999999);
  });

  it('is independent of the case’s champion, which is the whole difference', () => {
    // The same service, the same evidence, two cases: one where nobody else floods, one where a neighbour
    // floods ten times as much. `max` pays it differently in the two — the scale is the CASE's — while
    // `saturating` pays it identically, because the scale is the volume's.
    const quiet = flood('a', 6);
    const loud = [...flood('a', 6), ...flood('b', 600)];
    const quietMax = computeLogScores(quiet, nodes, 0);
    const loudMax = computeLogScores(loud, nodes, 0);
    const quietSat = computeLogScores(quiet, nodes, 0, 'count', undefined, undefined, 'saturating');
    const loudSat = computeLogScores(loud, nodes, 0, 'count', undefined, undefined, 'saturating');

    expect(quietMax.get('a')).toBe(1);
    expect(loudMax.get('a')).toBeCloseTo(6 / 600, 12);
    expect(quietSat.get('a')).toBeCloseTo(loudSat.get('a')!, 12);
  });

  it('reads the half-saturation count as half the weight, by construction', () => {
    const saturated = computeLogScores(
      flood('a', LOG_SATURATION_COUNT),
      nodes,
      0,
      'count',
      undefined,
      undefined,
      'saturating',
    );
    expect(saturated.get('a')).toBeCloseTo(1 - Math.exp(-1), 12);
  });

  it('scores a silent service zero on both arms, and never a negative', () => {
    const logs = flood('a', 2);
    for (const scale of ['max', 'saturating', 'share'] as const) {
      const scores = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, scale);
      expect(scores.get('b'), scale).toBe(0);
      expect(scores.get('c'), scale).toBe(0);
    }
  });

  it('makes `share` exactly `max` times the case’s concentration, which is why it is an arm and not a term', () => {
    // The identity the third member is defined by, asserted rather than asserted-about: dividing by the
    // case TOTAL instead of the case MAX is a UNIFORM scale, so it cannot reorder the candidates and it cannot
    // change any ratio between them. Every score is the `max` score times `topCount / totalCount`.
    const logs = [...flood('a', 10), ...flood('b', 6), ...flood('c', 4)];
    const maxed = computeLogScores(logs, nodes, 0);
    const shared = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, 'share');

    const concentration = 10 / 20;
    for (const node of ['a', 'b', 'c'] as const) {
      expect(shared.get(node)).toBeCloseTo((maxed.get(node) ?? 0) * concentration, 12);
    }
    // …which also means the top emitter no longer claims a full weight on a diffuse flood: it claims the
    // share it owns. 10 of 20 lines is half the flood, so it pays half the term's weight.
    expect(shared.get('a')).toBeCloseTo(0.5, 12);
  });

  it('pays a one-line flood in full under `share`, the exact complement of `saturating`', () => {
    // The two departures from `max` are not two guesses at one number: they disagree about WHICH cases may
    // keep the term's full weight. `saturating` keeps it for the loud and withdraws it from the quiet;
    // `share` keeps it for the pinpoint and withdraws it from the diffuse. A case whose whole fleet-wide
    // evidence is one line emitted by one service is a perfect distribution, so `share` pays it `1.0`.
    const logs = flood('a', 1);
    const shared = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, 'share');
    const saturated = computeLogScores(logs, nodes, 0, 'count', undefined, undefined, 'saturating');

    expect(shared.get('a')).toBe(1);
    expect(saturated.get('a')!).toBeLessThan(0.05);
  });

  it('scales a diffuse flood down without inverting it, and its denominator ignores the direction gate', () => {
    // Two properties, both load-bearing. First, `share` is strictly increasing in the count, so it is a scale
    // and cannot reorder. Second, its denominator is the LEVEL-1 flood, not the post-gate counts: withdrawing
    // the top emitter's lines must lower its score and leave every survivor's denominator untouched, so a
    // suppressing mode can only ever subtract. A denominator that shrank with the gate would hand the case's
    // remaining weight to whoever the gate did not touch.
    const logs = [
      ...flood('a', 30),
      ...flood('b', 9),
      ...flood('c', 1),
      ...Array.from({ length: 30 }, () => makeLog('a', 'ERROR', 0, false, undefined, true)),
    ];
    const shared = computeLogScores(logs, nodes, 0, 'logicHttp', undefined, undefined, 'share');
    expect(shared.get('a')!).toBeGreaterThan(shared.get('b')!);
    expect(shared.get('b')!).toBeGreaterThan(shared.get('c')!);
    // 70 lines admitted, 30 of them a's self-caused ones and 30 more its framework-HTTP half.
    expect(shared.get('a')).toBeCloseTo(60 / 70, 12);

    const suppressed = computeLogScores(
      logs,
      nodes,
      0,
      'logicHttpJoint',
      { edges: [makeEdge('a', 'b')], anomalyScores: new Map([['b', 5]]) },
      undefined,
      'share',
    );
    // a's framework-HTTP half is withdrawn, so its numerator falls — and the denominator stays 70.
    expect(suppressed.get('a')).toBeCloseTo(30 / 70, 12);
    expect(suppressed.get('b')).toBeCloseTo(9 / 70, 12);
  });

  it('lets a suppressing mode only LOWER a saturated score', () => {
    // `logicHttpJoint` withdraws the framework-HTTP half for an emitter whose callee is MORE anomalous. The
    // withdrawal is subtractive, so under either scale it may only remove weight — the property that stopped a
    // gate from manufacturing signal is a property of the gate, not of the normalisation.
    const logs = [
      ...flood('a', 20),
      ...Array.from({ length: 20 }, () => makeLog('a', 'ERROR', 0, false, undefined, true)),
    ];
    // `logicHttp` admits both halves — 40 lines — and pays them without any direction gate.
    const admitted = computeLogScores(
      logs,
      nodes,
      0,
      'logicHttp',
      undefined,
      undefined,
      'saturating',
    );
    const suppressed = computeLogScores(
      logs,
      nodes,
      0,
      'logicHttpJoint',
      { edges: [makeEdge('a', 'b')], anomalyScores: new Map([['b', 5]]) },
      undefined,
      'saturating',
    );

    expect(suppressed.get('a')!).toBeLessThan(admitted.get('a')!);
    // The withdrawal is exactly the framework-HTTP half: what survives is the 20 self-caused lines.
    expect(suppressed.get('a')).toBeCloseTo(1 - Math.exp(-20 / LOG_SATURATION_COUNT), 12);
  });

  it('names all three members and refuses everything else', () => {
    expect(Object.keys(LOG_NORMALISATIONS).sort()).toEqual(['max', 'saturating', 'share']);
    expect(isLogNormalisation('max')).toBe(true);
    expect(isLogNormalisation('saturating')).toBe(true);
    expect(isLogNormalisation('share')).toBe(true);
    for (const value of ['', 'MAX', 'saturate', 'linear', 'Share', 'toString', '__proto__']) {
      expect(isLogNormalisation(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe('computeFanoutExcessScores', () => {
  const lat = (caller: string, callee: string, pre: number, post: number): FaultEdgeLatency => ({
    caller,
    callee,
    preMeanMs: pre,
    postMeanMs: post,
  });

  /** The call graph a fixture's latency edges describe, when the fixture is its own call graph. */
  const callsOf = (edges: readonly FaultEdgeLatency[]): CallEdge[] =>
    edges.map((edge) => makeEdge(edge.caller, edge.callee));

  it('credits an entry with the part of its inbound increment its children do not explain', () => {
    // a -> e -> {c1, c2, c3}: the entry's inbound edge gains 120 ms; the children's outbound
    // increments are 10, 30 and 100 ms. The median (30) is what a mixture carries, so the
    // entry keeps 120 - 30 = 90 ms of its own and lands at the case maximum, 1.
    const edges = [
      lat('a', 'e', 10, 130),
      lat('e', 'c1', 10, 20),
      lat('e', 'c2', 10, 40),
      lat('e', 'c3', 10, 110),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2', 'c3']),
      callsOf(edges),
    );

    expect(scores.get('e')).toBe(1);
    // The children are not entries: their callers all have an inbound edge of their own.
    expect(scores.has('c1')).toBe(false);
    expect(scores.has('c2')).toBe(false);
    expect(scores.has('c3')).toBe(false);
  });

  it('uses the MEDIAN outbound increment, not the maximum', () => {
    // The children gain 10, 20 and 100 ms against an inbound gain of 50 ms. The maximum
    // equals the inbound increment, so a max estimator would explain the entry completely;
    // the median is 20, and the entry keeps the 30 ms its typical call does not carry.
    const edges = [
      lat('a', 'e', 10, 60),
      lat('e', 'c1', 10, 20),
      lat('e', 'c2', 10, 30),
      lat('e', 'c3', 10, 110),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2', 'c3']),
      callsOf(edges),
    );

    expect(scores.get('e')).toBe(1);
  });

  it('floors each outbound increment at zero before taking the median', () => {
    // A faster child (-20 ms) must not cancel a slower one in the median of two.
    const edges = [lat('a', 'e', 10, 110), lat('e', 'c1', 10, 30), lat('e', 'c2', 30, 10)];
    const entries = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2']),
      callsOf(edges),
    );
    // deltas are [20, 0] -> median 10; excess 100 - 10 = 90 > 0 -> present.
    expect(entries.get('e')).toBe(1);
  });

  it('treats a node without outbound edges as explaining nothing', () => {
    const edges = [lat('a', 'leaf', 10, 110)];
    const scores = computeFanoutExcessScores(edges, new Set(['a', 'leaf']), callsOf(edges));

    expect(scores.get('leaf')).toBe(1);
  });

  it('excludes a node whose callers are not sources', () => {
    // a -> mid -> b: only `mid` has an inbound edge from a source; `b`'s caller is `mid`,
    // which itself has an inbound edge, so `b` is downstream and carries no entry evidence.
    const edges = [lat('a', 'mid', 10, 110), lat('mid', 'b', 10, 10)];
    const scores = computeFanoutExcessScores(edges, new Set(['a', 'mid', 'b']), callsOf(edges));

    expect(scores.get('mid')).toBe(1);
    expect(scores.has('b')).toBe(false);
  });

  it('returns an empty map when every increment is explained', () => {
    // Inbound +100, outbound median 200 -> nothing left over.
    const edges = [lat('a', 'e', 10, 110), lat('e', 'c1', 10, 210), lat('e', 'c2', 10, 210)];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2']),
      callsOf(edges),
    );

    expect(scores.size).toBe(0);
  });

  it('normalises by the case maximum across credited nodes', () => {
    const edges = [
      lat('a', 'big', 10, 210),
      lat('b', 'small', 10, 60),
      lat('big', 'x', 10, 10),
      lat('small', 'y', 10, 10),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'b', 'big', 'small', 'x', 'y']),
      callsOf(edges),
    );

    expect(scores.get('big')).toBe(1);
    expect(scores.get('small')).toBeCloseTo(50 / 200, 12);
  });

  it('credits nothing when the entry got faster across the injection', () => {
    // post < pre: the delta is negative and the floor at zero must swallow it rather than
    // letting a negative increment subtract from a sibling's excess.
    const edges = [lat('a', 'e', 100, 40), lat('e', 'c1', 100, 120)];
    const scores = computeFanoutExcessScores(edges, new Set(['a', 'e', 'c1']), callsOf(edges));

    expect(scores.size).toBe(0);
  });

  it('drops an entry whose largest outbound child rises more than eight times its inbound increment', () => {
    // A delay that starts below the entry: its own inbound call gains 100 ms, one child edge gains
    // 900 ms. The median over three children would let the 900 ms child sit in the tail and still
    // credit the entry 90 ms; the dominance test refuses the entry because the shock is below it.
    const edges = [
      lat('a', 'e', 10, 110),
      lat('e', 'c1', 10, 20),
      lat('e', 'c2', 10, 20),
      lat('e', 'c3', 10, 910),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2', 'c3']),
      callsOf(edges),
    );

    expect(FANOUT_CHILD_DOMINANCE_RATIO).toBe(8);
    expect(scores.size).toBe(0);
  });

  it('keeps an entry whose largest child rises exactly at the dominance bound', () => {
    // Δ_in = 100 ms, the largest child edge rises 800 ms — the bound itself is admissible (the test
    // is strictly greater). The median over the three children is 10 ms, so the entry keeps 90 ms.
    const edges = [
      lat('a', 'e', 10, 110),
      lat('e', 'c1', 10, 20),
      lat('e', 'c2', 10, 20),
      lat('e', 'c3', 10, 810),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2', 'c3']),
      callsOf(edges),
    );

    expect(scores.get('e')).toBe(1);
  });

  it('renormalises over the entries that survive the dominance test', () => {
    // `big` is dominated (its child rises 20x) and leaves; `small` keeps its excess and becomes
    // the case maximum. A gate that removed the node after normalising would leave `small` at 50/200.
    const edges = [
      lat('s1', 'big', 10, 110),
      lat('s2', 'small', 10, 60),
      lat('big', 'x', 10, 2010),
      lat('small', 'y', 10, 10),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['s1', 's2', 'big', 'small', 'x', 'y']),
      callsOf(edges),
    );

    expect(scores.has('big')).toBe(false);
    expect(scores.get('small')).toBe(1);
  });

  it('floors a falling child at zero before the dominance test', () => {
    // The own increment is 100 ms and one child got dramatically FASTER (-2 000 ms). A raw delta
    // would read -2 000 and the absolute value would dominate; floored at zero it explains nothing
    // and the median is 10 ms, so the entry stays credited at 90 ms.
    const edges = [
      lat('a', 'e', 10, 110),
      lat('e', 'c1', 2010, 10),
      lat('e', 'c2', 10, 20),
      lat('e', 'c3', 10, 20),
    ];
    const scores = computeFanoutExcessScores(
      edges,
      new Set(['a', 'e', 'c1', 'c2', 'c3']),
      callsOf(edges),
    );

    expect(scores.get('e')).toBe(1);
  });

  it('reads the caller relation from the call graph, not the latency roster', () => {
    // src -> dash -> mid -> leaf, but the roster measured only dash -> mid and mid -> leaf. A source
    // set built from the roster alone would call `dash` a source (no measured inbound) and credit
    // `mid` as an entry, 1.0; the call graph says mid is downstream and the term must be silent.
    const latency = [lat('dash', 'mid', 10, 110), lat('mid', 'leaf', 10, 20)];
    const callGraph: CallEdge[] = [
      makeEdge('src', 'dash'),
      makeEdge('dash', 'mid'),
      makeEdge('mid', 'leaf'),
    ];
    const scores = computeFanoutExcessScores(
      latency,
      new Set(['src', 'dash', 'mid', 'leaf']),
      callGraph,
    );

    expect(scores.size).toBe(0);
  });

  it('credits an entry a call-graph source calls', () => {
    // Same shape with the source edge measured on the roster: src -> dash is the entry's inbound edge.
    const latency = [lat('src', 'dash', 10, 110), lat('dash', 'mid', 10, 30)];
    const callGraph: CallEdge[] = [makeEdge('src', 'dash'), makeEdge('dash', 'mid')];
    const scores = computeFanoutExcessScores(latency, new Set(['src', 'dash', 'mid']), callGraph);

    expect(scores.get('dash')).toBe(1);
    expect(scores.size).toBe(1);
  });

  it('ignores call edges whose endpoints are not both rankable', () => {
    // `ext` is not a candidate: its edge into `x` is outside the graph and must not make `x` a non-source.
    const latency = [lat('a', 'e', 10, 110), lat('e', 'c', 10, 30)];
    const callGraph: CallEdge[] = [makeEdge('ext', 'e'), makeEdge('a', 'e'), makeEdge('e', 'c')];
    const scores = computeFanoutExcessScores(latency, new Set(['a', 'e', 'c']), callGraph);

    expect(scores.get('e')).toBe(1);
  });

  it('returns an empty map for missing edges and ignores inadmissible ones', () => {
    const nodes = new Set(['a', 'b']);
    const noCall: CallEdge[] = [];

    expect(computeFanoutExcessScores(undefined, nodes, noCall).size).toBe(0);
    expect(computeFanoutExcessScores([], nodes, noCall).size).toBe(0);
    // self-call, unknown endpoint, non-positive baseline, non-finite value
    const scores = computeFanoutExcessScores(
      [
        lat('a', 'a', 1, 1000),
        lat('a', 'outside', 1, 1000),
        lat('b', 'a', 0, 1000),
        lat('b', 'a', Number.NaN, 1000),
      ],
      nodes,
      noCall,
    );
    expect(scores.size).toBe(0);
  });
});

describe('computeIngressAbortScores', () => {
  const INJECT = 1_000;

  /** A series with the given pre-injection and post-injection samples. */
  const series = (label: string, pre: readonly number[], post: readonly number[]): TimeSeries => {
    const values = [...pre, ...post];
    return {
      label,
      timestamps: values.map((_, i) => (i < pre.length ? 200 : 1_200)),
      values: Float64Array.from(values),
      unit: '',
    };
  };

  const mapOf = (entries: Record<string, readonly TimeSeries[]>): MetricMap =>
    new Map(Object.entries(entries));

  const nodes = new Set(['caller', 'entry', 'leaf']);
  const edges = [makeEdge('caller', 'entry'), makeEdge('entry', 'leaf')];

  /** The quiet, flat baseline: caller errors rise, every server quiet, entry duration flat. */
  const baseline = (): MetricMap =>
    mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('http.server.request.duration', [10, 10], [10.5, 10.5]),
      ],
    });

  it('credits the sole entry of a quiet, flat caller-error case', () => {
    const scores = computeIngressAbortScores(baseline(), edges, nodes, INJECT);

    expect(scores.size).toBe(1);
    expect(scores.get('entry')).toBe(1);
  });

  it('admits the exact thresholds and fails just beyond each of them', () => {
    // rise == 0.5, peer ceiling == 1.0, duration ratio == 1.1: all three bounds are inclusive.
    const atBounds = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.5, 0.5])],
      entry: [
        series('http.response.error_rate', [1, 1], [1, 1]),
        series('http.server.request.duration', [10, 10], [11, 11]),
      ],
    });
    expect(computeIngressAbortScores(atBounds, edges, nodes, INJECT).get('entry')).toBe(1);

    const belowRise = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.4, 0.4])],
      entry: [series('http.server.request.duration', [10, 10], [10, 10])],
    });
    expect(computeIngressAbortScores(belowRise, edges, nodes, INJECT).size).toBe(0);

    const peerAbove = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [1, 1], [1.01, 1.01]),
        series('http.server.request.duration', [10, 10], [10, 10]),
      ],
    });
    expect(computeIngressAbortScores(peerAbove, edges, nodes, INJECT).size).toBe(0);

    const slowEntry = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('http.server.request.duration', [10, 10], [11.01, 11.01]),
      ],
    });
    expect(computeIngressAbortScores(slowEntry, edges, nodes, INJECT).size).toBe(0);
  });

  it('holds the constants at the pre-registered values', () => {
    expect(INGRESS_ABORT_ERROR_RISE).toBe(0.5);
    expect(INGRESS_ABORT_PEAK_ERROR_RISE).toBe(0.5);
    expect(INGRESS_ABORT_PEER_ERROR_CEILING).toBe(1.0);
    expect(INGRESS_ABORT_DURATION_RATIO_CEILING).toBe(1.1);
  });

  it('admits a boundary burst whose post-window peak clears the bar while its mean does not', () => {
    // The abort burst can land on the injection boundary and decay within one sample: mean(post) = 0.09,
    // far below the 0.5 point mean-rise bar, while the first post sample reads 0.9 -- a real burst that the
    // window mean dilutes. The peak clause admits it through the same 0.5 point bar.
    const boundaryBurst = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.9, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        series(
          'http.server.request.duration',
          [10, 10],
          [10.5, 10.5, 10.5, 10.5, 10.5, 10.5, 10.5, 10.5, 10.5, 10.5],
        ),
      ],
    });
    expect(computeIngressAbortScores(boundaryBurst, edges, nodes, INJECT).get('entry')).toBe(1);

    // Peak exactly at the bar is admitted (the threshold is inclusive, as the mean bar is).
    const exactPeak = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.5, 0, 0, 0])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0]),
        series('http.server.request.duration', [10, 10], [10, 10, 10, 10]),
      ],
    });
    expect(computeIngressAbortScores(exactPeak, edges, nodes, INJECT).get('entry')).toBe(1);

    // Just below the peak bar stays refused even though the shape is a burst.
    const belowPeak = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.49, 0, 0, 0])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0]),
        series('http.server.request.duration', [10, 10], [10, 10, 10, 10]),
      ],
    });
    expect(computeIngressAbortScores(belowPeak, edges, nodes, INJECT).size).toBe(0);
  });

  it('keeps the peer ceiling and the duration ceiling over a peak-admitted source', () => {
    const peerAbnormal = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.9, 0, 0, 0])],
      entry: [
        series('http.response.error_rate', [0, 0], [1.5, 1.5, 1.5, 1.5]),
        series('http.server.request.duration', [10, 10], [10, 10, 10, 10]),
      ],
    });
    expect(computeIngressAbortScores(peerAbnormal, edges, nodes, INJECT).size).toBe(0);

    const slowEntry = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [0.9, 0, 0, 0])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0]),
        series('http.server.request.duration', [10, 10], [12, 12, 12, 12]),
      ],
    });
    expect(computeIngressAbortScores(slowEntry, edges, nodes, INJECT).size).toBe(0);
  });

  it('reads the post-window peak only from finite samples', () => {
    const nonFinitePeak = mapOf({
      caller: [
        {
          ...series('http.response.error_rate', [0, 0], [0.9, 0.1, 0.1, 0.1]),
          values: Float64Array.from([0, 0, Number.NaN, 0.1, 0.1, 0.1]),
        },
      ],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0]),
        series('http.server.request.duration', [10, 10], [10, 10, 10, 10]),
      ],
    });
    expect(computeIngressAbortScores(nonFinitePeak, edges, nodes, INJECT).size).toBe(0);

    const finiteSecondSample = mapOf({
      caller: [
        {
          ...series('http.response.error_rate', [0, 0], [0.1, 0.8, 0.1, 0.1]),
          values: Float64Array.from([0, 0, Number.NaN, 0.8, 0.1, 0.1]),
        },
      ],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0, 0, 0]),
        series('http.server.request.duration', [10, 10], [10, 10, 10, 10]),
      ],
    });
    expect(computeIngressAbortScores(finiteSecondSample, edges, nodes, INJECT).get('entry')).toBe(
      1,
    );
  });

  it('refuses a source that fans out to more than one callee', () => {
    const fanOut = [
      makeEdge('caller', 'entry'),
      makeEdge('caller', 'other'),
      makeEdge('entry', 'leaf'),
    ];
    const evaluation = new Set(['caller', 'entry', 'other', 'leaf']);

    expect(computeIngressAbortScores(baseline(), fanOut, evaluation, INJECT).size).toBe(0);
  });

  it('accepts a source that calls the same callee over multiple edge types', () => {
    // Two edges, one callee: the UNIQUE callee constraint is about the set, not the edge count.
    const duplicateEdges: CallEdge[] = [
      { ...makeEdge('caller', 'entry'), type: 'REST' },
      { ...makeEdge('caller', 'entry'), type: 'gRPC' },
      makeEdge('entry', 'leaf'),
    ];

    expect(computeIngressAbortScores(baseline(), duplicateEdges, nodes, INJECT).get('entry')).toBe(
      1,
    );
  });

  it('does not treat a service with admitted inbound edges as a source', () => {
    // `upstream` has no outbound edge so it is a source that calls nothing; `caller` is now called.
    const withParent = [makeEdge('upstream', 'caller'), ...edges];
    const evaluation = new Set(['upstream', 'caller', 'entry', 'leaf']);

    expect(computeIngressAbortScores(baseline(), withParent, evaluation, INJECT).size).toBe(0);
  });

  it('requires a measured error channel at a peer rather than assuming a zero', () => {
    // No peer carries an error-rate series at all: the gate is unmeasured, not satisfied.
    const onlyDurationPeers = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [series('http.server.request.duration', [10, 10], [10, 10])],
    });
    expect(computeIngressAbortScores(onlyDurationPeers, edges, nodes, INJECT).size).toBe(0);

    // A peer series with no post sample is an absence, not a measured quiet zero.
    const emptyPostPeer = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], []),
        series('http.server.request.duration', [10, 10], [10, 10]),
      ],
    });
    expect(computeIngressAbortScores(emptyPostPeer, edges, nodes, INJECT).size).toBe(0);

    // A peer whose only sample value is non-finite contributes nothing either.
    const nonFinitePeer = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        {
          ...series('http.response.error_rate', [0, 0], [0, 0]),
          values: Float64Array.from([Number.NaN, Number.NaN, Number.NaN, Number.NaN]),
        },
        series('http.server.request.duration', [10, 10], [10, 10]),
      ],
    });
    expect(computeIngressAbortScores(nonFinitePeer, edges, nodes, INJECT).size).toBe(0);
  });

  it('requires a positive pre-injection duration on the callee', () => {
    const zeroBaseline = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('http.server.request.duration', [0, 0], [0, 0]),
      ],
    });
    expect(computeIngressAbortScores(zeroBaseline, edges, nodes, INJECT).size).toBe(0);

    const missingEntry = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      leaf: [series('http.response.error_rate', [0, 0], [0, 0])],
    });
    expect(computeIngressAbortScores(missingEntry, edges, nodes, INJECT).size).toBe(0);

    const noDuration = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [series('http.response.error_rate', [0, 0], [0, 0])],
    });
    expect(computeIngressAbortScores(noDuration, edges, nodes, INJECT).size).toBe(0);
  });

  it('only reads exact server-duration labels and any case-insensitive error-rate label', () => {
    const upperCase = mapOf({
      caller: [series('HTTP.Response.Error_Rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('  HTTP.Server.Request.Duration  ', [10, 10], [10, 10]),
      ],
    });
    expect(computeIngressAbortScores(upperCase, edges, nodes, INJECT).get('entry')).toBe(1);

    // A p99 sibling is not the mean request duration channel the abort test reads.
    const p99Only = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('http.server.request.duration.p99', [10, 10], [10, 10]),
      ],
    });
    expect(computeIngressAbortScores(p99Only, edges, nodes, INJECT).size).toBe(0);
  });

  it('ignores self edges and endpoints outside the rankable set', () => {
    const noisy = [
      makeEdge('caller', 'caller'),
      makeEdge('caller', 'outside'),
      makeEdge('outside', 'entry'),
      makeEdge('caller', 'entry'),
      makeEdge('entry', 'leaf'),
    ];

    expect(computeIngressAbortScores(baseline(), noisy, nodes, INJECT).get('entry')).toBe(1);

    // An edge whose target is outside the graph is dropped before sourcing, not used as a callee.
    const onlyOutside = [makeEdge('caller', 'outside'), makeEdge('entry', 'leaf')];
    expect(
      computeIngressAbortScores(baseline(), onlyOutside, new Set(['caller', 'entry']), INJECT).size,
    ).toBe(0);
  });

  it('treats a rankable service with no metrics or edges as a silent source', () => {
    const evaluation = new Set(['caller', 'entry', 'leaf', 'silent']);
    const scores = computeIngressAbortScores(baseline(), edges, evaluation, INJECT);

    expect(scores.size).toBe(1);
    expect(scores.get('entry')).toBe(1);
  });

  it('lets a second rising source veto both claims through the peer-quiet gate', () => {
    // The peer-quiet ceiling is over EVERY other service, other sources included: two callers aborting
    // at once is outside the registered conjunction and stays unclaimed rather than guessing.
    const evaluation = new Set(['caller', 'entry', 'leaf', 'second']);
    const twoAborts = mapOf({
      caller: [series('http.response.error_rate', [0, 0], [5, 5])],
      entry: [
        series('http.response.error_rate', [0, 0], [0, 0]),
        series('http.server.request.duration', [10, 10], [10, 10]),
      ],
      second: [
        series('http.response.error_rate', [0, 0], [5, 5]),
        series('http.server.request.duration', [10, 10], [10, 10]),
      ],
    });
    const twoSources = [
      makeEdge('caller', 'entry'),
      makeEdge('entry', 'leaf'),
      makeEdge('second', 'leaf'),
    ];

    expect(computeIngressAbortScores(twoAborts, twoSources, evaluation, INJECT).size).toBe(0);
  });

  it('returns an empty map without an injectable window, metrics, or edges', () => {
    expect(computeIngressAbortScores(baseline(), edges, nodes, 0).size).toBe(0);
    expect(computeIngressAbortScores(baseline(), edges, nodes, -1).size).toBe(0);
    expect(computeIngressAbortScores(new Map(), edges, nodes, INJECT).size).toBe(0);
    expect(computeIngressAbortScores(baseline(), [], nodes, INJECT).size).toBe(0);
  });
});

describe('computeFilesystemRiseScores', () => {
  const INJECT = 1_000;

  /** A `container.filesystem.usage` series with the given pre- and post-injection samples. */
  const usage = (
    pre: readonly number[],
    post: readonly number[],
    label = 'container.filesystem.usage',
  ): TimeSeries => {
    const values = [...pre, ...post];
    return {
      label,
      timestamps: values.map((_, i) => (i < pre.length ? 200 : 1_200)),
      values: Float64Array.from(values),
      unit: 'bytes',
    };
  };

  const mapOf = (entries: Record<string, readonly TimeSeries[]>): MetricMap =>
    new Map(Object.entries(entries));

  const nodes = new Set(['faulted', 'quiet', 'further']);

  it('exports the metric label and the saturation ratio it normalises by', () => {
    expect(FILESYSTEM_RISE_METRIC).toBe('container.filesystem.usage');
    expect(FILESYSTEM_RISE_SATURATION_RATIO).toBe(5);
  });

  it('scores a step at the injection instant on the faulted container alone', () => {
    // The corpus signature: 0.5 MB flat across the pre window, 3.1 MB flat after the injection instant.
    const scores = computeFilesystemRiseScores(
      mapOf({
        faulted: [usage([0.5, 0.5, 0.5, 0.5], [3.1, 3.1, 3.1, 3.1])],
        quiet: [usage([0.5, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5])],
      }),
      nodes,
      INJECT,
    );

    expect(scores.get('faulted')).toBe(1);
    expect(scores.get('quiet')).toBe(0);
    expect(scores.get('further')).toBe(0);
  });

  it('normalises by log1p of the rise below the saturation ratio and clamps at the ratio', () => {
    const atSat = computeFilesystemRiseScores(
      mapOf({ faulted: [usage([1, 1], [5, 5])] }),
      nodes,
      INJECT,
    );
    expect(atSat.get('faulted')).toBe(1);

    const beyondSat = computeFilesystemRiseScores(
      mapOf({ faulted: [usage([1, 1], [50, 50])] }),
      nodes,
      INJECT,
    );
    expect(beyondSat.get('faulted')).toBe(1);

    const atCeiling = computeFilesystemRiseScores(
      mapOf({ faulted: [usage([1, 1], [1.5, 1.5])] }),
      nodes,
      INJECT,
    );
    expect(atCeiling.get('faulted')).toBeCloseTo(Math.log1p(0.5) / Math.log1p(4), 12);
  });

  it('credits nothing for a fall, a flat series, or a zero baseline', () => {
    const scores = computeFilesystemRiseScores(
      mapOf({
        faulted: [usage([2, 2], [1, 1])],
        quiet: [usage([1, 1], [1, 1])],
        further: [usage([0, 0], [3, 3])],
      }),
      nodes,
      INJECT,
    );
    expect(scores.get('faulted')).toBe(0);
    expect(scores.get('quiet')).toBe(0);
    expect(scores.get('further')).toBe(0);
  });

  it('takes a sample at the injection instant as post-injection', () => {
    const boundary: TimeSeries = {
      label: 'container.filesystem.usage',
      timestamps: [500, 1_000, 1_500],
      values: Float64Array.from([1, 3, 3]),
      unit: 'bytes',
    };
    const scores = computeFilesystemRiseScores(mapOf({ faulted: [boundary] }), nodes, INJECT);
    // pre = 1, post = mean(3, 3) = 3: a rise to 3x, not the 9 / 1.5 a boundary sample counted pre would give.
    expect(scores.get('faulted')).toBeCloseTo(Math.log1p(2) / Math.log1p(4), 12);
  });

  it('reads only the container label and takes the largest share across a node series', () => {
    const scores = computeFilesystemRiseScores(
      mapOf({
        faulted: [
          usage([1, 1], [6, 6], 'k8s.pod.filesystem.usage'),
          usage([1, 1], [1, 1]),
          usage([1, 1], [2, 2]),
        ],
      }),
      nodes,
      INJECT,
    );
    expect(scores.get('faulted')).toBeCloseTo(Math.log1p(1) / Math.log1p(4), 12);
  });

  it('ignores non-finite samples and a series with no finite side', () => {
    const withNaN: TimeSeries = {
      label: 'container.filesystem.usage',
      timestamps: [200, 300, 1_200, 1_300],
      values: Float64Array.from([1, 1, Number.NaN, 5]),
      unit: 'bytes',
    };
    const scores = computeFilesystemRiseScores(mapOf({ faulted: [withNaN] }), nodes, INJECT);
    expect(scores.get('faulted')).toBeCloseTo(Math.log1p(4) / Math.log1p(4), 12);

    const noPost: TimeSeries = {
      label: 'container.filesystem.usage',
      timestamps: [200, 300],
      values: Float64Array.from([1, 1]),
      unit: 'bytes',
    };
    const empty = computeFilesystemRiseScores(mapOf({ faulted: [noPost] }), nodes, INJECT);
    expect(empty.get('faulted')).toBe(0);
  });

  it('refuses a post mean or ratio that overflows to a non-finite level', () => {
    const overflowPost = mapOf({
      faulted: [usage([1, 1], [Number.MAX_VALUE, Number.MAX_VALUE])],
    });
    expect(computeFilesystemRiseScores(overflowPost, nodes, INJECT).get('faulted')).toBe(0);

    const overflowRatio = mapOf({ faulted: [usage([1e-320, 1e-320], [1e308, 1e308])] });
    expect(computeFilesystemRiseScores(overflowRatio, nodes, INJECT).get('faulted')).toBe(0);
  });

  it('returns an empty map without an injectable window or metrics', () => {
    const metrics = mapOf({ faulted: [usage([1, 1], [6, 6])] });
    expect(computeFilesystemRiseScores(metrics, nodes, 0).size).toBe(0);
    expect(computeFilesystemRiseScores(metrics, nodes, -1).size).toBe(0);
    expect(computeFilesystemRiseScores(new Map(), nodes, INJECT).size).toBe(0);
    expect(computeFilesystemRiseScores(metrics, new Set(), INJECT).size).toBe(0);
  });
});

describe('computeLogCalleeTransferScores', () => {
  const nodes = new Set(['caller', 'callee', 'other']);
  const edges = [makeEdge('caller', 'callee')];
  const shares = (entries: Record<string, number>): Map<ServiceId, number> =>
    new Map(Object.entries(entries));

  const input = (
    logScores: Record<string, number>,
    latencyScores: Record<string, number>,
    overrides: {
      edges?: CallEdge[];
      nodeIds?: Set<string>;
      calleeFloor?: number;
      callerFloor?: number;
    } = {},
  ) => ({
    logScores: shares(logScores),
    latencyScores: shares(latencyScores),
    edges: overrides.edges ?? edges,
    nodeIds: overrides.nodeIds ?? nodes,
    ...(overrides.calleeFloor === undefined ? {} : { calleeFloor: overrides.calleeFloor }),
    ...(overrides.callerFloor === undefined ? {} : { callerFloor: overrides.callerFloor }),
  });

  it('exports the floors it gates on', () => {
    expect(LOG_TRANSFER_CALLEE_LATENCY_FLOOR).toBe(0.9);
    expect(LOG_TRANSFER_CALLER_LATENCY_FLOOR).toBe(0.1);
  });

  it('moves a reporting caller log-share to the callee that carries the latency maximum', () => {
    const delta = computeLogCalleeTransferScores(
      input({ caller: 0.8 }, { caller: 0.6, callee: 1 }),
    );
    expect(delta.get('caller')).toBeCloseTo(-0.8, 12);
    expect(delta.get('callee')).toBeCloseTo(0.8, 12);
    expect(delta.has('other')).toBe(false);
  });

  it('admits the exact floors and refuses one step below either of them', () => {
    const atFloors = computeLogCalleeTransferScores(
      input({ caller: 0.8 }, { caller: 0.1, callee: 0.9 }),
    );
    expect(atFloors.get('callee')).toBeCloseTo(0.8, 12);

    const callerLow = computeLogCalleeTransferScores(
      input({ caller: 0.8 }, { caller: 0.099, callee: 1 }),
    );
    expect(callerLow.size).toBe(0);

    const calleeLow = computeLogCalleeTransferScores(
      input({ caller: 0.8 }, { caller: 0.6, callee: 0.899 }),
    );
    expect(calleeLow.size).toBe(0);
  });

  it('picks the largest-latency callee and breaks a tie by the smaller service id', () => {
    const three = new Set(['caller', 'a', 'b']);
    const fan = [makeEdge('caller', 'a'), makeEdge('caller', 'b')];
    const sharper = computeLogCalleeTransferScores(
      input(
        { caller: 1 },
        { caller: 0.6, a: 0.95, b: 0.5 },
        { edges: fan, nodeIds: new Set(['caller', 'a', 'b']) },
      ),
    );
    expect(three.size).toBe(3);
    expect(sharper.get('a')).toBeCloseTo(1, 12);
    expect(sharper.has('b')).toBe(false);

    const tie = computeLogCalleeTransferScores(
      input(
        { caller: 1 },
        { caller: 0.6, a: 1, b: 1 },
        { edges: fan, nodeIds: new Set(['caller', 'a', 'b']) },
      ),
    );
    expect(tie.get('a')).toBeCloseTo(1, 12);
    expect(tie.has('b')).toBe(false);
  });

  it('accumulates several callers onto one callee', () => {
    const two = new Set(['x', 'y', 'callee']);
    const delta = computeLogCalleeTransferScores(
      input(
        { x: 0.5, y: 0.4 },
        { x: 0.5, y: 0.5, callee: 1 },
        {
          edges: [makeEdge('x', 'callee'), makeEdge('y', 'callee')],
          nodeIds: new Set(['x', 'y', 'callee']),
        },
      ),
    );
    expect(delta.get('x')).toBeCloseTo(-0.5, 12);
    expect(delta.get('y')).toBeCloseTo(-0.4, 12);
    expect(delta.get('callee')).toBeCloseTo(0.9, 12);
  });

  it('ignores self-edges, edges to nodes outside the rankable set, and empty inputs', () => {
    const selfLoop = computeLogCalleeTransferScores(
      input({ caller: 1 }, { caller: 1 }, { edges: [makeEdge('caller', 'caller')] }),
    );
    expect(selfLoop.size).toBe(0);

    const outside = computeLogCalleeTransferScores(
      input({ caller: 1 }, { caller: 1, ghost: 1 }, { edges: [makeEdge('caller', 'ghost')] }),
    );
    expect(outside.size).toBe(0);

    const zeroLog = computeLogCalleeTransferScores(input({ caller: 0 }, { caller: 1, callee: 1 }));
    expect(zeroLog.size).toBe(0);

    const unknownEmitter = computeLogCalleeTransferScores(
      input({ ghost: 1 }, { ghost: 1, callee: 1 }, { edges: [makeEdge('ghost', 'callee')] }),
    );
    expect(unknownEmitter.size).toBe(0);

    expect(
      computeLogCalleeTransferScores({
        logScores: new Map(),
        latencyScores: new Map([['callee', 1]]),
        edges,
        nodeIds: nodes,
      }).size,
    ).toBe(0);
    expect(
      computeLogCalleeTransferScores({
        logScores: new Map([['caller', 1]]),
        latencyScores: new Map(),
        edges,
        nodeIds: nodes,
      }).size,
    ).toBe(0);
    expect(
      computeLogCalleeTransferScores({
        logScores: new Map([['caller', 1]]),
        latencyScores: new Map([['callee', 1]]),
        edges: [],
        nodeIds: nodes,
      }).size,
    ).toBe(0);
  });

  it('honours explicit floors', () => {
    const relaxed = computeLogCalleeTransferScores(
      input({ caller: 0.8 }, { caller: 0.05, callee: 0.5 }, { callerFloor: 0, calleeFloor: 0.5 }),
    );
    expect(relaxed.get('callee')).toBeCloseTo(0.8, 12);
  });
});
