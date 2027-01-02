import { describe, expect, it } from 'vitest';

import {
  buildPredictionJson,
  csvCell,
  formatOpenRcaCsvRow,
  formatOpenRcaDatetime,
  isMarketNode,
  isMarketPod,
  mapOpenRcaReason,
  OPENRCA_SYSTEMS,
  OPENRCA_TASK_FIELDS,
  OpenRcaCaseError,
  parseOpenRcaCase,
  taskFields,
  type OpenRcaCase,
  type OpenRcaFailure,
} from '../src/openrca-model.js';

const SAMPLE: OpenRcaCase = {
  rowId: 3,
  taskIndex: 7,
  failureCount: 1,
  windowStartMs: 1614838500000,
  windowEndMs: 1614841200000,
  queryStartMs: 1614839400000,
  queryEndMs: 1614841200000,
  injectTimeMs: 1614839400000,
  traceEdges: [['A', 'B']],
  logs: [{ timestamp: 1614839400000, service: 'A', level: 'ERROR', message: 'boom' }],
  entities: {
    A: [{ label: 'cpu', timestamps: [1, 2], values: [1, 2] }],
  },
};

function cloneSample(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(SAMPLE)) as Record<string, unknown>;
}

describe('OpenRCA model constants', () => {
  it('lists the four systems as three system names', () => {
    expect(OPENRCA_SYSTEMS).toEqual(['Bank', 'Market', 'Telecom']);
  });

  it('maps every task index to its exact field set', () => {
    expect(taskFields(1)).toEqual({ time: true, component: false, reason: false });
    expect(taskFields(2)).toEqual({ time: false, component: false, reason: true });
    expect(taskFields(3)).toEqual({ time: false, component: true, reason: false });
    expect(taskFields(4)).toEqual({ time: true, component: false, reason: true });
    expect(taskFields(5)).toEqual({ time: true, component: true, reason: false });
    expect(taskFields(6)).toEqual({ time: false, component: true, reason: true });
    expect(taskFields(7)).toEqual({ time: true, component: true, reason: true });
    expect(Object.keys(OPENRCA_TASK_FIELDS)).toHaveLength(7);
  });

  it('refuses an unknown task index', () => {
    expect(() => taskFields(8)).toThrow(OpenRcaCaseError);
  });
});

describe('parseOpenRcaCase', () => {
  it('accepts a well-formed case', () => {
    expect(parseOpenRcaCase(cloneSample())).toEqual(SAMPLE);
  });

  it('refuses a non-object case', () => {
    expect(() => parseOpenRcaCase(null)).toThrow(/not an object/);
    expect(() => parseOpenRcaCase([])).toThrow(/not an object/);
  });

  it('refuses missing numeric fields by name', () => {
    const raw = cloneSample();
    delete raw['windowEndMs'];
    expect(() => parseOpenRcaCase(raw)).toThrow(/windowEndMs must be a number/);
  });

  it('refuses bad scalar fields', () => {
    const negative = cloneSample();
    negative['rowId'] = -1;
    expect(() => parseOpenRcaCase(negative)).toThrow(/rowId must be >= 0/);

    const fraction = cloneSample();
    fraction['rowId'] = 1.5;
    expect(() => parseOpenRcaCase(fraction)).toThrow(/rowId must be >= 0/);

    const task = cloneSample();
    task['taskIndex'] = 99;
    expect(() => parseOpenRcaCase(task)).toThrow(/unknown taskIndex/);

    const failures = cloneSample();
    failures['failureCount'] = 0;
    expect(() => parseOpenRcaCase(failures)).toThrow(/failureCount must be a positive integer/);

    const range = cloneSample();
    range['queryEndMs'] = range['queryStartMs'];
    expect(() => parseOpenRcaCase(range)).toThrow(/queryEndMs must exceed/);
  });

  it('refuses malformed edges', () => {
    const notArray = cloneSample();
    notArray['traceEdges'] = 'x';
    expect(() => parseOpenRcaCase(notArray)).toThrow(/traceEdges must be an array/);

    const short = cloneSample();
    short['traceEdges'] = [['A']];
    expect(() => parseOpenRcaCase(short)).toThrow(/traceEdges entries/);

    const badType = cloneSample();
    badType['traceEdges'] = [[1, 'B']];
    expect(() => parseOpenRcaCase(badType)).toThrow(/traceEdges entries/);
  });

  it('refuses malformed logs', () => {
    const notArray = cloneSample();
    notArray['logs'] = {};
    expect(() => parseOpenRcaCase(notArray)).toThrow(/logs must be an array/);

    const missing = cloneSample();
    missing['logs'] = [{ timestamp: 1, service: 'A', level: 'ERROR' }];
    expect(() => parseOpenRcaCase(missing)).toThrow(/log entry lacks/);
  });

  it('refuses malformed entities and series', () => {
    const notObject = cloneSample();
    notObject['entities'] = [];
    expect(() => parseOpenRcaCase(notObject)).toThrow(/entities must be an object/);

    const notList = cloneSample();
    notList['entities'] = { A: 'x' };
    expect(() => parseOpenRcaCase(notList)).toThrow(/series list is not an array/);

    const seriesNotObject = cloneSample();
    seriesNotObject['entities'] = { A: [1] };
    expect(() => parseOpenRcaCase(seriesNotObject)).toThrow(/series is not an object/);

    const noLabel = cloneSample();
    noLabel['entities'] = { A: [{ label: '', timestamps: [1], values: [1] }] };
    expect(() => parseOpenRcaCase(noLabel)).toThrow(/label is missing/);

    const noArrays = cloneSample();
    noArrays['entities'] = { A: [{ label: 'cpu' }] };
    expect(() => parseOpenRcaCase(noArrays)).toThrow(/lacks timestamps/);

    const mismatch = cloneSample();
    mismatch['entities'] = { A: [{ label: 'cpu', timestamps: [1], values: [1, 2] }] };
    expect(() => parseOpenRcaCase(mismatch)).toThrow(/lengths differ/);

    const nonFinite = cloneSample();
    nonFinite['entities'] = { A: [{ label: 'cpu', timestamps: [1], values: ['x'] }] };
    expect(() => parseOpenRcaCase(nonFinite)).toThrow(/non-finite/);
  });
});

describe('prediction shaping', () => {
  const failure: OpenRcaFailure = {
    timeMs: 1614839400000,
    component: 'Tomcat01',
    reason: 'high CPU usage',
  };

  it('formats epoch milliseconds as UTC+8 wall-clock text', () => {
    expect(formatOpenRcaDatetime(1614839400000)).toBe('2021-03-04 14:30:00');
  });

  it('emits exactly the fields each task asks for', () => {
    const keysByTask: Record<number, string[]> = {
      1: ['root cause occurrence datetime'],
      2: ['root cause reason'],
      3: ['root cause component'],
      4: ['root cause occurrence datetime', 'root cause reason'],
      5: ['root cause occurrence datetime', 'root cause component'],
      6: ['root cause component', 'root cause reason'],
      7: ['root cause occurrence datetime', 'root cause component', 'root cause reason'],
    };
    for (const [task, expected] of Object.entries(keysByTask)) {
      const parsed = JSON.parse(buildPredictionJson(Number(task), [failure])) as Record<
        string,
        Record<string, string>
      >;
      expect(Object.keys(parsed)).toEqual(['1']);
      expect(Object.keys(parsed['1']!)).toEqual(expected);
    }
  });

  it('numbers multiple failures in order and preserves escaping', () => {
    const parsed = JSON.parse(
      buildPredictionJson(7, [failure, { ...failure, component: 'Mysql' }]),
    ) as Record<string, Record<string, string>>;
    expect(Object.keys(parsed)).toEqual(['1', '2']);
    expect(parsed['2']!['root cause component']).toBe('Mysql');
    expect(parsed['1']!['root cause occurrence datetime']).toBe('2021-03-04 14:30:00');
  });

  it('refuses an empty failure list', () => {
    expect(() => buildPredictionJson(7, [])).toThrow(/at least one failure/);
  });
});

describe('reason mapping', () => {
  it('maps every Bank category to its vocabulary', () => {
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'CPU')).toBe('high CPU usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'MEMORY')).toBe('high memory usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'MEM')).toBe('high memory usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'MEMORY_LEAK')).toBe('high memory usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'CONNECTION_POOL')).toBe('high memory usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'NETWORK_DELAY')).toBe('network latency');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'DELAY')).toBe('network latency');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'SOCKET')).toBe('network latency');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'NETWORK_LOSS')).toBe('network packet loss');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'LOSS')).toBe('network packet loss');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'DISK')).toBe('high disk I/O read usage');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'JVM_GC')).toBe('high JVM CPU load');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'JVM_OOM')).toBe('JVM Out of Memory (OOM) Heap');
    expect(mapOpenRcaReason('Bank', 'Tomcat01', 'UNKNOWN')).toBe('high CPU usage');
  });

  it('maps every Telecom category to its vocabulary', () => {
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'CPU')).toBe('CPU fault');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'NETWORK_DELAY')).toBe('network delay');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'DELAY')).toBe('network delay');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'NETWORK_LOSS')).toBe('network loss');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'LOSS')).toBe('network loss');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'SOCKET')).toBe('network loss');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'DNS_FAILURE')).toBe('network loss');
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'CONNECTION_POOL')).toBe(
      'db connection limit',
    );
    expect(mapOpenRcaReason('Telecom', 'docker_001', 'UNKNOWN')).toBe('CPU fault');
  });

  it('maps every Market category for node and container components', () => {
    expect(isMarketNode('node-1')).toBe(true);
    expect(isMarketNode('adservice-0')).toBe(false);
    expect(isMarketPod('adservice-0')).toBe(true);
    expect(isMarketPod('adservice')).toBe(false);

    expect(mapOpenRcaReason('Market', 'node-1', 'CPU')).toBe('node CPU spike');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'CPU')).toBe('container CPU load');
    expect(mapOpenRcaReason('Market', 'node-1', 'MEMORY')).toBe('node memory consumption');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'MEM')).toBe('container memory load');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'MEMORY_LEAK')).toBe('container memory load');
    expect(mapOpenRcaReason('Market', 'adservice', 'CONNECTION_POOL')).toBe(
      'container memory load',
    );
    expect(mapOpenRcaReason('Market', 'node-1', 'NETWORK_DELAY')).toBe('container network latency');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'DELAY')).toBe('container network latency');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'SOCKET')).toBe('container network latency');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'DNS_FAILURE')).toBe(
      'container network latency',
    );
    expect(mapOpenRcaReason('Market', 'node-1', 'NETWORK_LOSS')).toBe('container packet loss');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'LOSS')).toBe('container packet loss');
    expect(mapOpenRcaReason('Market', 'node-1', 'DISK')).toBe('node disk read I/O consumption');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'DISK')).toBe('container read I/O load');
    expect(mapOpenRcaReason('Market', 'node-1', 'JVM_GC')).toBe('node CPU load');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'JVM_OOM')).toBe('container CPU load');
    expect(mapOpenRcaReason('Market', 'node-1', 'UNKNOWN')).toBe('node CPU load');
    expect(mapOpenRcaReason('Market', 'adservice-0', 'UNKNOWN')).toBe('container CPU load');
  });
});

describe('CSV rendering', () => {
  it('quotes cells and doubles embedded quotes', () => {
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('renders the evaluator row contract', () => {
    expect(formatOpenRcaCsvRow(2, 4, '{"1":{}}')).toBe('2,4,"{""1"":{}}"');
  });
});
