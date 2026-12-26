import { describe, expect, it } from 'vitest';

import {
  buildOpenRcaCallGraph,
  buildOpenRcaMetrics,
  toOpenRcaBenchCase,
} from '../src/openrca-case.js';
import type { OpenRcaCase, OpenRcaLogEntry } from '../src/openrca-model.js';

function makeCase(logs: OpenRcaLogEntry[] = []): OpenRcaCase {
  return {
    rowId: 1,
    taskIndex: 7,
    failureCount: 1,
    windowStartMs: 1,
    windowEndMs: 100,
    queryStartMs: 10,
    queryEndMs: 90,
    injectTimeMs: 10,
    traceEdges: [
      ['A', 'B'],
      ['A', 'B'],
      ['A', 'A'],
      ['A', 'Z'],
      ['Z', 'A'],
    ],
    logs,
    entities: {
      A: [{ label: 'cpu', timestamps: [10, 20], values: [1, 2] }],
      B: [{ label: 'cpu', timestamps: [10, 20], values: [2, 3] }],
      Empty: [],
    },
  };
}

describe('buildOpenRcaCallGraph', () => {
  it('keeps only present non-self unique edges', () => {
    const graph = buildOpenRcaCallGraph(makeCase().entities, makeCase().traceEdges);
    expect([...graph.nodes.keys()]).toEqual(['A', 'B']);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({ from: 'A', to: 'B', type: 'REST' });
    expect(graph.systemLoad).toBe(0.5);
  });

  it('returns an empty graph when there are no entities', () => {
    const graph = buildOpenRcaCallGraph({}, [['A', 'B']]);
    expect(graph.nodes.size).toBe(0);
    expect(graph.edges).toEqual([]);
  });
});

describe('buildOpenRcaMetrics', () => {
  it('converts entity series into Float64Array time series', () => {
    const metrics = buildOpenRcaMetrics(makeCase().entities);
    expect([...metrics.keys()]).toEqual(['A', 'B']);
    const series = metrics.get('A')![0]!;
    expect(series.label).toBe('cpu');
    expect(series.timestamps).toEqual([10, 20]);
    expect(Array.from(series.values)).toEqual([1, 2]);
    expect(series.unit).toBe('count');
  });
});

describe('toOpenRcaBenchCase', () => {
  it('maps logs and omits the logs field when empty', () => {
    const withLogs = toOpenRcaBenchCase(
      makeCase([{ timestamp: 10, service: 'A', level: 'ERROR', message: 'boom' }]),
    );
    expect(withLogs.id).toBe('openrca_1');
    expect(withLogs.datasetName).toBe('openrca');
    expect(withLogs.injectTime).toBe(10);
    expect(withLogs.groundTruth).toEqual({ serviceId: '', faultType: 'unknown' });
    expect(withLogs.logs).toEqual([
      { timestamp: 10, service: 'A', level: 'ERROR', message: 'boom' },
    ]);

    const without = toOpenRcaBenchCase(makeCase());
    expect(without.logs).toBeUndefined();
  });

  it('maps every log level into the shared vocabulary', () => {
    const bench = toOpenRcaBenchCase(
      makeCase([
        { timestamp: 1, service: 'A', level: 'FATAL', message: 'f' },
        { timestamp: 2, service: 'A', level: 'WARN', message: 'w' },
        { timestamp: 3, service: 'A', level: 'DEBUG', message: 'd' },
        { timestamp: 4, service: 'A', level: 'INFO', message: 'i' },
        { timestamp: 5, service: 'A', level: 'other', message: 'o' },
      ]),
    );
    expect(bench.logs?.map((entry) => entry.level)).toEqual([
      'FATAL',
      'WARN',
      'DEBUG',
      'INFO',
      'INFO',
    ]);
  });
});
