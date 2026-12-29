import { describe, expect, it } from 'vitest';

import type { CallEdge } from '../../src/core/index.js';
import { termContribution, type TermTriple } from '../src/lat-carrier-census.js';
import {
  anomalyContextFromTerms,
  callEdgesOf,
  compareIds,
  FSE26_LOG_TRANSFER_WEIGHT,
  replayLogTransfer,
  termSlope,
  transferOrigins,
  type RawLogTransferCase,
  type TransferLogEntry,
} from '../src/log-transfer-carrier-census.js';

function edge(from: string, to: string): CallEdge {
  return { from, to, type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 };
}

function metricsOf(...nodes: string[]): Record<string, unknown> {
  const metrics: Record<string, unknown> = {};
  for (const node of nodes) metrics[node] = [];
  return metrics;
}

function rawCase(input: {
  nodes: readonly string[];
  logs?: readonly TransferLogEntry[];
  traceEdges?: readonly (readonly [string, string])[];
  traceEdgeLatency?: readonly (readonly [string, string, number, number])[];
  injectTimeMs?: number;
}): RawLogTransferCase {
  return {
    metrics: metricsOf(...input.nodes),
    injectTimeMs: input.injectTimeMs ?? 1000,
    ...(input.logs === undefined ? {} : { logs: input.logs }),
    ...(input.traceEdges === undefined ? {} : { traceEdges: input.traceEdges }),
    ...(input.traceEdgeLatency === undefined ? {} : { traceEdgeLatency: input.traceEdgeLatency }),
  };
}

function errorLog(service: string, message: string, timestamp = 2000): TransferLogEntry {
  return { timestamp, service, level: 'ERROR', message };
}

describe('compareIds', () => {
  it('orders by UTF-16 code unit, not locale', () => {
    expect(compareIds('a', 'b')).toBe(-1);
    expect(compareIds('b', 'a')).toBe(1);
    expect(compareIds('a', 'a')).toBe(0);
    // 'B' (66) sorts before 'a' (97) in code units; a locale collation would put them together.
    expect(compareIds('B', 'a')).toBe(-1);
  });
});

describe('termSlope', () => {
  it('sums the values of matching weighted triples and skips absent ones', () => {
    const terms: readonly TermTriple[] = [
      ['log', 1, 0.5],
      ['log', 1, 0.25],
      ['log', null, null],
      ['log', 1, null],
      ['log', null, 0.5],
      ['lat', 0.561495, 1],
    ];
    expect(termSlope(terms, 'log')).toBeCloseTo(0.75, 12);
    expect(termSlope(terms, 'lat')).toBe(1);
    expect(termSlope(terms, 'logTransfer')).toBe(0);
  });
});

describe('anomalyContextFromTerms', () => {
  it('reads anomaly as expm1 of the recorded selfAnomalyLog1p slope', () => {
    const context = anomalyContextFromTerms([
      { id: 'a', terms: [['selfAnomalyLog1p', 1, Math.log1p(2)]] },
      { id: 'b', terms: [['selfAnomalyLog1p', null, null]] },
    ]);
    expect(context.get('a')).toBeCloseTo(2, 12);
    expect(context.get('b')).toBe(0);
  });
});

describe('callEdgesOf', () => {
  it('layers the static Train Ticket topology under the trace edges and drops outside endpoints', () => {
    const raw = rawCase({
      nodes: ['ts-admin-travel-service', 'ts-travel2-service', 'svc-extra'],
      traceEdges: [
        ['ts-travel2-service', 'svc-extra'],
        ['svc-extra', 'outside'],
        ['ts-travel2-service', 'svc-extra'],
      ],
    });
    const pairs = callEdgesOf(raw).map((edge) => `${edge.from}->${edge.to}`);
    // Static dependency ts-admin-travel-service -> ts-travel2-service, then the deduplicated trace edge;
    // the endpoint outside the node set is dropped.
    expect(pairs).toEqual([
      'ts-admin-travel-service->ts-travel2-service',
      'ts-travel2-service->svc-extra',
    ]);
  });
});

describe('replayLogTransfer', () => {
  const transferCase = rawCase({
    nodes: ['svc-a', 'svc-b', 'svc-c'],
    logs: [errorLog('svc-c', 'java.lang.IllegalArgumentException: boom')],
    traceEdges: [
      ['svc-c', 'svc-b'],
      ['svc-a', 'svc-b'],
    ],
    traceEdgeLatency: [
      ['svc-a', 'svc-b', 10, 300],
      ['svc-a', 'svc-c', 10, 200],
    ],
  });

  it('replays the log share, the latency share and the transfer from raw inputs', () => {
    const replay = replayLogTransfer(transferCase, new Map());
    expect(replay.logScores.get('svc-c')).toBe(1);
    expect(replay.logScores.get('svc-a') ?? 0).toBe(0);
    expect(replay.latencyScores.get('svc-b')).toBe(1);
    expect(replay.latencyScores.get('svc-c')).toBeGreaterThan(0.1);
    expect(replay.transfer.get('svc-c')).toBe(-1);
    expect(replay.transfer.get('svc-b')).toBe(1);
  });

  it('agrees with the engine on the transfer slopes and with the recorded contribution shape', () => {
    const replay = replayLogTransfer(transferCase, new Map());
    const origins = transferOrigins(
      replay.logScores,
      replay.latencyScores,
      callEdgesOf(transferCase),
      new Set(Object.keys(transferCase.metrics)),
    );
    expect(origins).toEqual([
      {
        caller: 'svc-c',
        callee: 'svc-b',
        amount: 1,
        callerLogShare: 1,
        callerLatencyShare: replay.latencyScores.get('svc-c'),
        calleeLatencyShare: 1,
      },
    ]);
    // The engine's weighted transfer equals the recorded term triple shape [name, weight, slope].
    const recordedTerm: readonly TermTriple[] = [
      ['logTransfer', FSE26_LOG_TRANSFER_WEIGHT, replay.transfer.get('svc-b')!],
    ];
    expect(termContribution(recordedTerm, 'logTransfer')).toBeCloseTo(
      replay.transfer.get('svc-b')! * FSE26_LOG_TRANSFER_WEIGHT,
      12,
    );
  });

  it('returns empty maps when the case carries no logs and no edges', () => {
    const replay = replayLogTransfer(
      rawCase({ nodes: ['svc-a', 'svc-b'], injectTimeMs: 0 }),
      new Map(),
    );
    expect(replay.logScores.size).toBe(0);
    expect(replay.latencyScores.size).toBe(0);
    expect(replay.transfer.size).toBe(0);
  });

  it('ignores error logs emitted before the injection instant', () => {
    const raw = rawCase({
      nodes: ['svc-a', 'svc-b'],
      logs: [errorLog('svc-a', 'java.lang.IllegalArgumentException: old', 500)],
      traceEdges: [['svc-a', 'svc-b']],
      traceEdgeLatency: [['svc-a', 'svc-b', 10, 300]],
      injectTimeMs: 1000,
    });
    const replay = replayLogTransfer(raw, new Map());
    expect(replay.logScores.size).toBe(0);
    expect(replay.transfer.size).toBe(0);
  });

  it('reads the anomaly context through the endpoint single-witness gate', () => {
    const raw = rawCase({
      nodes: ['svc-a', 'svc-b'],
      logs: [
        errorLog(
          'svc-a',
          'I/O error on GET request for "http://svc-b/api": ResourceAccessException: read timed out',
        ),
      ],
      traceEdges: [['svc-a', 'svc-b']],
    });
    const withoutContext = replayLogTransfer(raw, new Map());
    expect(withoutContext.logScores.get('svc-a')).toBe(1);
    expect(withoutContext.logScores.get('svc-b') ?? 0).toBe(0);

    const withContext = replayLogTransfer(raw, new Map([['svc-b', Math.expm1(1)]]));
    expect(withContext.logScores.get('svc-a')).toBe(1);
    expect(withContext.logScores.get('svc-b')).toBe(0.5);
  });
});

function origins(
  logScores: ReadonlyMap<string, number>,
  latencyScores: ReadonlyMap<string, number>,
  edges: readonly CallEdge[],
  nodeIds: readonly string[],
  callerFloor?: number,
  calleeFloor?: number,
): ReturnType<typeof transferOrigins> {
  const set = new Set(nodeIds);
  return callerFloor === undefined
    ? transferOrigins(logScores, latencyScores, edges, set)
    : transferOrigins(logScores, latencyScores, edges, set, callerFloor, calleeFloor);
}

describe('transferOrigins', () => {
  it('picks the outbound neighbour with the strictly largest share and breaks ties to the smaller id', () => {
    // a's callees arrive as [c, b]; b and c both sit at 0.9, so the tie resolves to b (smaller id).
    expect(
      origins(
        new Map([['a', 1]]),
        new Map([
          ['a', 1],
          ['b', 0.9],
          ['c', 0.9],
        ]),
        [edge('a', 'c'), edge('a', 'b')],
        ['a', 'b', 'c'],
      ),
    ).toEqual([
      {
        caller: 'a',
        callee: 'b',
        amount: 1,
        callerLogShare: 1,
        callerLatencyShare: 1,
        calleeLatencyShare: 0.9,
      },
    ]);

    // Reversed arrival order: the tie keeps the earlier, smaller id b without switching.
    expect(
      origins(
        new Map([['a', 1]]),
        new Map([
          ['a', 1],
          ['b', 0.9],
          ['c', 0.9],
        ]),
        [edge('a', 'b'), edge('a', 'c')],
        ['a', 'b', 'c'],
      ).map((origin) => origin.callee),
    ).toEqual(['b']);

    // A strictly larger share replaces the current best.
    expect(
      origins(
        new Map([['a', 1]]),
        new Map([
          ['a', 0.5],
          ['b', 0.6],
          ['c', 0.95],
        ]),
        [edge('a', 'b'), edge('a', 'c')],
        ['a', 'b', 'c'],
      ),
    ).toEqual([
      {
        caller: 'a',
        callee: 'c',
        amount: 1,
        callerLogShare: 1,
        callerLatencyShare: 0.5,
        calleeLatencyShare: 0.95,
      },
    ]);
  });

  it('orders the origins by caller id', () => {
    const result = origins(
      new Map([
        ['b', 1],
        ['a', 1],
      ]),
      new Map([
        ['a', 1],
        ['b', 1],
        ['c', 1],
      ]),
      [edge('b', 'c'), edge('a', 'c')],
      ['a', 'b', 'c'],
    );
    expect(result.map((origin) => origin.caller)).toEqual(['a', 'b']);
  });

  it('ignores self-edges, outside endpoints, non-positive logs, non-rankable callers and callers without outbound edges', () => {
    const result = origins(
      new Map([
        ['a', 1],
        ['b', 1],
        ['c', 1],
        ['d', 0],
        ['y', -2],
        ['x', 1],
      ]),
      new Map([
        ['a', 0.5],
        ['b', 0.95],
        ['c', 0.5],
        ['d', 0.5],
        ['y', 0.5],
        ['x', 1],
      ]),
      [edge('a', 'a'), edge('a', 'z'), edge('x', 'b'), edge('c', 'b'), edge('c', 'missing')],
      ['a', 'b', 'c', 'd', 'y'],
    );
    // Only c reaches a rankable callee (b) with a sufficient share; a and b have no kept outbound edge,
    // d and y have non-positive log shares, x is outside the rankable set.
    expect(result.map((origin) => origin.caller)).toEqual(['c']);
  });

  it('treats missing latency shares as zero', () => {
    const result = origins(
      new Map([
        ['a', 1],
        ['b', 1],
      ]),
      new Map([['b', 1]]),
      [edge('a', 'b'), edge('b', 'c')],
      ['a', 'b', 'c'],
    );
    // a's own latency share is missing -> 0, below the caller floor; b's callee c has no share.
    expect(result).toEqual([]);
  });

  it('uses the absent share of a candidate callee against a present best share', () => {
    const result = origins(
      new Map([['a', 1]]),
      new Map([
        ['a', 1],
        ['b', 0.5],
      ]),
      [edge('a', 'b'), edge('a', 'c')],
      ['a', 'b', 'c'],
    );
    expect(result).toEqual([]);
  });

  it('applies the configured caller and callee floors', () => {
    const edges: readonly CallEdge[] = [edge('a', 'b'), edge('b', 'c')];
    const logScores = new Map([
      ['a', 1],
      ['b', 1],
    ]);
    const latencyScores = new Map([
      ['a', 0.5],
      ['b', 0.8],
      ['c', 0.5],
    ]);
    expect(origins(logScores, latencyScores, edges, ['a', 'b', 'c'])).toEqual([]);
    expect(origins(logScores, latencyScores, edges, ['a', 'b', 'c'], 0.5, 0.8)).toEqual([
      {
        caller: 'a',
        callee: 'b',
        amount: 1,
        callerLogShare: 1,
        callerLatencyShare: 0.5,
        calleeLatencyShare: 0.8,
      },
    ]);
  });
});
