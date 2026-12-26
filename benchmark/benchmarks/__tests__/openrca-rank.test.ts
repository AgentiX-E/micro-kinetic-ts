import { describe, expect, it } from 'vitest';

import type { OpenRcaCase, OpenRcaSeries } from '../src/openrca-model.js';
import { scoreSustainedChanges } from '../src/openrca-onset.js';
import {
  detectComponentOnset,
  OPENRCA_ANOMALY_WEIGHTS,
  OPENRCA_MARKET_SERVICE_BALANCE,
  OPENRCA_MARKET_SERVICE_MIN_PEAK,
  OPENRCA_ONSET_PROFILES,
  promoteBalancedMarketService,
  rankOpenRcaComponents,
  selectOpenRcaFailures,
} from '../src/openrca-rank.js';

const MIN = 60_000;
/** Minute 47 of an hour, away from the clock-hour artifact band. */
const BASE = 3_600_000 * 1000 + 47 * MIN;
const SERIES_START = BASE - 10 * MIN;

function makeSeries(
  pulseStartIndex: number | null,
  pulseEndIndex = 0,
  label = 'container_cpu_usage_seconds',
): OpenRcaSeries {
  const values = Array.from({ length: 31 }, (_, index) =>
    pulseStartIndex !== null && index >= pulseStartIndex && index <= pulseEndIndex ? 30 : 10,
  );
  return {
    label,
    values,
    timestamps: values.map((_, index) => SERIES_START + index * MIN),
  };
}

function makeBurst(pulseStartIndex: number | null, pulseEndIndex = 0): OpenRcaSeries[] {
  return [
    'container_cpu_usage_seconds',
    'container_memory_usage_MB',
    'container_fs_reads./dev/vda',
    'container_fs_writes./dev/vda',
    'container_sockets',
  ].map((label) => makeSeries(pulseStartIndex, pulseEndIndex, label));
}

function makeCase(overrides: Partial<OpenRcaCase> = {}): OpenRcaCase {
  return {
    rowId: 0,
    taskIndex: 7,
    failureCount: 1,
    windowStartMs: BASE - 10 * MIN,
    windowEndMs: BASE + 20 * MIN,
    queryStartMs: BASE,
    queryEndMs: BASE + 12 * MIN,
    injectTimeMs: BASE,
    traceEdges: [],
    logs: [],
    entities: {
      A: [makeSeries(12, 15)],
      B: [makeSeries(null)],
    },
    ...overrides,
  };
}

describe('detectComponentOnset', () => {
  it('uses the sustained change peak when one exists', () => {
    const data = makeCase();
    expect(detectComponentOnset(data.entities['A']!, data.queryStartMs, data.queryEndMs)).toBe(
      BASE + MIN,
    );
  });

  it('falls back to the query midpoint when no series changes', () => {
    const data = makeCase();
    expect(detectComponentOnset(data.entities['B']!, data.queryStartMs, data.queryEndMs)).toBe(
      BASE + 6 * MIN,
    );
  });
});

describe('rankOpenRcaComponents', () => {
  it('lets anomaly evidence lead in Market and preserves entity ties', () => {
    const data = makeCase();
    const ordered = rankOpenRcaComponents('Market', data, [
      { serviceId: 'B' },
      { serviceId: 'B' },
      { serviceId: 'A' },
      { serviceId: 'Ghost' },
    ]);
    expect(ordered[0]).toBe('A');
    expect(ordered).toContain('Ghost');
    expect(OPENRCA_ANOMALY_WEIGHTS.Market).toBe(0.9);
    expect(OPENRCA_ANOMALY_WEIGHTS.Bank).toBe(0.8);
  });

  it('balances the engine prior in Bank when no anomaly evidence exists', () => {
    const data = makeCase({
      entities: {
        A: [makeSeries(null)],
        B: [makeSeries(null)],
      },
    });
    const ordered = rankOpenRcaComponents('Bank', data, [{ serviceId: 'B' }, { serviceId: 'A' }]);
    expect(ordered).toEqual(['B', 'A']);
  });

  it('falls back to sorted entity names when both signals are empty', () => {
    const data = makeCase({
      entities: {
        Z: [makeSeries(null)],
        M: [makeSeries(null)],
      },
    });
    expect(rankOpenRcaComponents('Telecom', data, [])).toEqual(['M', 'Z']);
  });

  it('orders equal anomaly peaks by name deterministically', () => {
    const data = makeCase({
      entities: {
        Z: [makeSeries(12, 15)],
        A: [makeSeries(12, 15)],
      },
    });
    expect(rankOpenRcaComponents('Market', data, [])).toEqual(['A', 'Z']);
    const three = makeCase({
      entities: {
        M: [makeSeries(12, 15)],
        Z: [makeSeries(12, 15)],
        A: [makeSeries(12, 15)],
      },
    });
    expect(rankOpenRcaComponents('Market', three, [])).toEqual(['A', 'M', 'Z']);
  });
});

describe('selectOpenRcaFailures', () => {
  it('uses the global onset and reports the residual Bank reason without a signature', () => {
    const data = makeCase();
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'A', faultType: { category: 'CPU' } },
      { serviceId: 'A', faultType: { category: 'MEMORY' } },
      { serviceId: 'B', faultType: { category: 'DISK' } },
    ]);
    expect(failures).toEqual([
      { timeMs: BASE + 2 * MIN, component: 'A', reason: 'high disk I/O read usage' },
    ]);
  });

  it('falls back to the midpoint when no entity changes', () => {
    const data = makeCase({
      entities: { A: [makeSeries(null)] },
    });
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'A', faultType: { category: 'CPU' } },
    ]);
    expect(failures[0]!.timeMs).toBe(BASE + 6 * MIN);
  });

  it('pairs two failures with their own onset peaks', () => {
    const data = makeCase({
      failureCount: 2,
      entities: {
        A: [makeSeries(12, 15)],
        B: [makeSeries(17, 20)],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'B', faultType: { category: 'MEMORY' } },
      { serviceId: 'A', faultType: { category: 'CPU' } },
    ]);
    expect(failures).toEqual([
      { timeMs: BASE + 2 * MIN, component: 'A', reason: 'high disk I/O read usage' },
      { timeMs: BASE + 7 * MIN, component: 'B', reason: 'high disk I/O read usage' },
    ]);
  });

  it('assigns the fallback time to a second failure without its own peak', () => {
    const data = makeCase({
      failureCount: 2,
      entities: {
        A: [makeSeries(12, 15)],
        B: [makeSeries(null)],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [{ serviceId: 'A' }, { serviceId: 'B' }]);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);
    expect(failures[0]!.timeMs).toBe(BASE + 2 * MIN);
    expect(failures[1]!.timeMs).toBe(BASE + 7 * MIN);
  });

  it('uses the midpoint when a second failure has neither own nor global onset', () => {
    const at = BASE + 2 * MIN;
    const data = makeCase({
      failureCount: 2,
      queryStartMs: at,
      queryEndMs: at + 1000,
      entities: {
        A: [makeSeries(12, 15)],
        B: [makeSeries(null)],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [{ serviceId: 'A' }, { serviceId: 'B' }]);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);
    expect(failures.map((failure) => failure.timeMs)).toEqual([at, at]);
  });

  it('sorts equal-time failures by component name', () => {
    const data = makeCase({
      failureCount: 2,
      entities: {
        B: [makeSeries(12, 15)],
        A: [makeSeries(12, 15)],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [{ serviceId: 'B' }, { serviceId: 'A' }]);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);
  });

  it('falls back to sorted entity names when ranking is empty', () => {
    const data = makeCase({ failureCount: 2 });
    const failures = selectOpenRcaFailures('Market', data, []);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);
    expect(failures.every((failure) => failure.reason === 'container CPU load')).toBe(true);
  });

  it('repeats the only candidate and uses unknown when entities are empty', () => {
    const one = makeCase({
      failureCount: 2,
      entities: { A: makeCase().entities['A']! },
    });
    const repeated = selectOpenRcaFailures('Telecom', one, []);
    expect(repeated.map((failure) => failure.component)).toEqual(['A', 'A']);

    const empty = makeCase({ entities: {} });
    const unknown = selectOpenRcaFailures('Telecom', empty, []);
    expect(unknown[0]).toEqual({
      timeMs: BASE + 6 * MIN,
      component: 'unknown',
      reason: 'CPU fault',
    });
  });

  it('treats a missing fault category as UNKNOWN', () => {
    const data = makeCase();
    expect(selectOpenRcaFailures('Bank', data, [{ serviceId: 'A' }])[0]!.reason).toBe(
      'high disk I/O read usage',
    );
    expect(
      selectOpenRcaFailures('Bank', data, [{ serviceId: 'A', faultType: {} }])[0]!.reason,
    ).toBe('high disk I/O read usage');
  });

  it('uses the fallback onset for a ranked component with no series', () => {
    const data = makeCase({
      entities: {
        A: [makeSeries(null)],
        B: [makeSeries(null)],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'Missing', faultType: { category: 'DISK' } },
    ]);
    expect(failures[0]).toEqual({
      timeMs: BASE + 6 * MIN,
      component: 'Missing',
      reason: 'high disk I/O read usage',
    });
  });
});

describe('OpenRCA Bank semantic signatures', () => {
  function windowSeries(label: string, values: readonly number[]): OpenRcaSeries {
    return {
      label,
      values: [...values],
      timestamps: values.map((_, index) => SERIES_START + index * MIN),
    };
  }

  function stepValues(low: number, high: number, length = 31): number[] {
    return Array.from({ length }, (_, index) => (index >= 15 && index <= 25 ? high : low));
  }

  it('overrides the component and reason with a Bank disk-space signature', () => {
    const data = makeCase({
      entities: {
        A: makeBurst(12, 15),
        Z: [windowSeries('FSUsedSpace', stepValues(10, 500))],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, []);
    expect(failures[0]!.component).toBe('Z');
    expect(failures[0]!.reason).toBe('high disk space usage');
  });

  it('uses Bank signature onset times for CPU and packet-loss slots', () => {
    const idle = Array.from({ length: 31 }, (_, index) => (index === 16 ? 10 : 40));
    const cpu = makeCase({
      entities: {
        A: makeBurst(12, 15),
        cpu: [windowSeries('CPUidleutil', idle)],
      },
    });
    const cpuFailures = selectOpenRcaFailures('Bank', cpu, []);
    expect(cpuFailures[0]).toMatchObject({
      component: 'cpu',
      reason: 'high CPU usage',
      timeMs: BASE + 6 * MIN,
    });

    const fin = Array.from({ length: 31 }, (_, index) => (index === 12 || index === 13 ? 50 : 0));
    const packetLoss = makeCase({
      entities: {
        A: makeBurst(12, 15),
        net: [windowSeries('TCP-FIN-WAIT', fin)],
      },
    });
    const packetFailures = selectOpenRcaFailures('Bank', packetLoss, []);
    expect(packetFailures[0]).toMatchObject({
      component: 'net',
      reason: 'network packet loss',
      timeMs: BASE + 2 * MIN,
    });
  });

  it('assigns distinct Bank signatures across failure slots and fills trailing slots from the residual', () => {
    const two = makeCase({
      failureCount: 2,
      entities: {
        A: makeBurst(12, 15),
        disk: [windowSeries('FSUsedSpace', stepValues(10, 500))],
        cpu: [
          windowSeries(
            'CPUidleutil',
            [
              40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 10, 40, 40, 40, 40, 40, 40, 40, 40,
              40, 40, 40, 40, 40, 40, 40, 40, 40, 40,
            ],
          ),
        ],
      },
    });
    const failures = selectOpenRcaFailures('Bank', two, []);
    expect(failures).toHaveLength(2);
    expect(failures.map((failure) => failure.reason).sort()).toEqual([
      'high CPU usage',
      'high disk space usage',
    ]);
    expect(failures.map((failure) => failure.component).sort()).toEqual(['cpu', 'disk']);

    const single = makeCase({
      failureCount: 2,
      entities: {
        disk: [windowSeries('FSUsedSpace', stepValues(10, 500))],
      },
    });
    const complemented = selectOpenRcaFailures('Bank', single, []);
    expect(complemented).toHaveLength(2);
    expect(complemented.map((failure) => failure.reason).sort()).toEqual([
      'high disk I/O read usage',
      'high disk space usage',
    ]);
    expect(complemented.every((failure) => failure.component === 'disk')).toBe(true);
  });

  it('uses Bank JVM CPULoad signatures and fills trailing slots from the residual signal', () => {
    const cpuValues = Array.from({ length: 31 }, (_, index) =>
      index >= 14 && index <= 17 ? 50 : 0.2,
    );
    const cpu = makeCase({
      entities: {
        A: makeBurst(12, 15),
        jvm: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', cpuValues)],
      },
    });
    const cpuFailures = selectOpenRcaFailures('Bank', cpu, []);
    expect(cpuFailures[0]).toMatchObject({
      component: 'jvm',
      reason: 'high JVM CPU load',
      timeMs: BASE + 4 * MIN,
    });

    const oomValues = Array.from({ length: 31 }, (_, index) =>
      index >= 14 && index <= 17 ? 25 : 0.2,
    );
    const oom = makeCase({
      failureCount: 2,
      entities: {
        jvm: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', oomValues)],
        disk: [
          windowSeries('dskread', stepValues(10, 500)),
          windowSeries('dskwrite', stepValues(10, 500)),
        ],
      },
    });
    const oomFailures = selectOpenRcaFailures('Bank', oom, []);
    expect(oomFailures).toHaveLength(2);
    expect(oomFailures.map((failure) => failure.reason).sort()).toEqual([
      'JVM Out of Memory (OOM) Heap',
      'high disk I/O read usage',
    ]);
    expect(oomFailures[0]).toMatchObject({
      component: 'jvm',
      reason: 'JVM Out of Memory (OOM) Heap',
      timeMs: BASE + 4 * MIN,
    });
  });

  it('keeps the ranked component when a Bank residual signal names no entity', () => {
    const data = makeCase({
      entities: {
        A: [makeSeries(null, 0, 'OSLinux-NET_Network')],
        Z: [windowSeries('OSLinux-NET_Network', stepValues(10, 500))],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, []);
    expect(failures[0]!.reason).toBe('network latency');
    expect(failures[0]!.component).toBe('Z');
  });
});

describe('OpenRCA onset profiles', () => {
  it('matches the detector settings to each system telemetry profile', () => {
    expect(OPENRCA_ONSET_PROFILES.Bank).toEqual({
      adaptiveWindows: true,
      minPostConsistency: 0.1,
      spikeWeight: 0.5,
    });
    expect(OPENRCA_ONSET_PROFILES.Market).toEqual({
      adaptiveWindows: false,
      minPostConsistency: 0,
      spikeWeight: 0.2,
    });
    expect(OPENRCA_ONSET_PROFILES.Telecom).toEqual({
      adaptiveWindows: true,
      minPostConsistency: 0.1,
      spikeWeight: 0,
    });
  });

  it('applies the profile consistency to Bank losses and not to Market', () => {
    const series = [makeSeries(12, 15)];
    const bankScores = scoreSustainedChanges(
      series,
      BASE,
      BASE + 12 * MIN,
      OPENRCA_ONSET_PROFILES.Bank,
    );
    const marketScores = scoreSustainedChanges(
      series,
      BASE,
      BASE + 12 * MIN,
      OPENRCA_ONSET_PROFILES.Market,
    );
    expect(bankScores.has(BASE + MIN)).toBe(false);
    expect(marketScores.has(BASE + MIN)).toBe(true);
    // Both profiles blend impulse evidence, which pins the blended onset to the step start.
    const data = makeCase();
    expect(selectOpenRcaFailures('Bank', data, [{ serviceId: 'A' }])[0]!.timeMs).toBe(
      BASE + 2 * MIN,
    );
    expect(selectOpenRcaFailures('Market', data, [{ serviceId: 'A' }])[0]!.timeMs).toBe(
      BASE + 2 * MIN,
    );
  });
});

describe('promoteBalancedMarketService', () => {
  const peaks = new Map<string, number>();
  peaks.set('svc-0', 10);
  peaks.set('svc-1', 9);
  peaks.set('svc-2', 8);
  const entities = ['svc', 'svc-0', 'svc-1', 'svc-2', 'other-0'];

  it('leaves empty, non-replica, and missing-base leads untouched', () => {
    expect(promoteBalancedMarketService([], entities, peaks)).toEqual([]);
    expect(promoteBalancedMarketService(['node-1', 'svc-0'], entities, peaks)).toEqual([
      'node-1',
      'svc-0',
    ]);
    expect(promoteBalancedMarketService(['ghost-0', 'svc-0'], entities, peaks)).toEqual([
      'ghost-0',
      'svc-0',
    ]);
  });

  it('requires at least two replicas and a minimum peak', () => {
    const lone = new Map<string, number>([['lone-0', 10]]);
    expect(
      promoteBalancedMarketService(['lone-0', 'svc-0'], ['lone', 'lone-0', 'svc-0'], lone),
    ).toEqual(['lone-0', 'svc-0']);
    const low = new Map<string, number>([
      ['svc-0', 2],
      ['svc-1', 2],
      ['svc-2', 2],
    ]);
    expect(promoteBalancedMarketService(['svc-0', 'svc-1'], entities, low)).toEqual([
      'svc-0',
      'svc-1',
    ]);
    expect(OPENRCA_MARKET_SERVICE_MIN_PEAK).toBe(3);
  });

  it('keeps the replica when sibling anomalies are unbalanced or missing', () => {
    const skewed = new Map<string, number>([
      ['svc-0', 10],
      ['svc-1', 2],
      ['svc-2', 9],
    ]);
    expect(promoteBalancedMarketService(['svc-0', 'svc-1'], entities, skewed)).toEqual([
      'svc-0',
      'svc-1',
    ]);
    const partial = new Map<string, number>([
      ['svc-0', 10],
      ['svc-1', 9],
    ]);
    expect(promoteBalancedMarketService(['svc-0', 'svc-1'], entities, partial)).toEqual([
      'svc-0',
      'svc-1',
    ]);
    const absent = new Map<string, number>([
      ['svc-0', 10],
      ['svc-1', 9],
      ['svc-2', 0],
    ]);
    expect(promoteBalancedMarketService(['svc-0', 'svc-1'], entities, absent)).toEqual([
      'svc-0',
      'svc-1',
    ]);
    expect(OPENRCA_MARKET_SERVICE_BALANCE).toBe(0.4);
  });

  it('promotes the base service when replicas are balanced and drops duplicates', () => {
    expect(promoteBalancedMarketService(['svc-0', 'other-0', 'svc'], entities, peaks)).toEqual([
      'svc',
      'svc-0',
      'other-0',
    ]);
  });

  it('collapses balanced Market replicas inside selectOpenRcaFailures', () => {
    const data = makeCase({
      entities: {
        svc: [makeSeries(null)],
        'svc-0': makeBurst(12, 15),
        'svc-1': makeBurst(12, 15),
        'svc-2': makeBurst(12, 15),
      },
    });
    const failures = selectOpenRcaFailures('Market', data, []);
    expect(failures[0]!.component).toBe('svc');
  });
});

describe('OpenRCA Telecom semantic signatures', () => {
  function plateauSeries(values: readonly number[], label = 'container_cpu_used'): OpenRcaSeries {
    return {
      label,
      values: [...values],
      timestamps: values.map((_, index) => SERIES_START + index * MIN),
    };
  }

  function binarySeries(
    label: string,
    pivotIndex: number,
    before: number,
    after: number,
  ): OpenRcaSeries {
    const values = Array.from({ length: 31 }, (_, index) => (index < pivotIndex ? before : after));
    return {
      label,
      values,
      timestamps: values.map((_, index) => SERIES_START + index * MIN),
    };
  }

  it('replaces the time, component, and reason for a database shutdown signal', () => {
    const data = makeCase({
      entities: {
        A: makeBurst(12, 15),
        db_001: [binarySeries('On_Off_State', 15, 1, 0)],
      },
    });
    const failures = selectOpenRcaFailures('Telecom', data, []);
    expect(failures).toEqual([{ timeMs: BASE + 5 * MIN, component: 'db_001', reason: 'db close' }]);
  });

  it('keeps the global onset for a CPU plateau signal', () => {
    const values = Array.from({ length: 31 }, (_, index) => (index < 15 ? 10 : 40));
    const data = makeCase({
      entities: {
        A: makeBurst(12, 15),
        docker_001: [plateauSeries(values)],
      },
    });
    const failures = selectOpenRcaFailures('Telecom', data, []);
    expect(failures[0]!.component).toBe('docker_001');
    expect(failures[0]!.reason).toBe('CPU fault');
    expect(failures[0]!.timeMs).not.toBe(BASE + 5 * MIN);
  });

  it('applies the signal only to the first failure slot', () => {
    const data = makeCase({
      failureCount: 2,
      entities: {
        A: makeBurst(12, 15),
        B: makeBurst(null),
        db_001: [binarySeries('On_Off_State', 15, 1, 0)],
      },
    });
    const failures = selectOpenRcaFailures('Telecom', data, []);
    expect(failures).toHaveLength(2);
    expect(failures.filter((failure) => failure.reason === 'db close')).toHaveLength(1);
  });

  it('ignores Telecom signatures on other systems', () => {
    const data = makeCase({
      entities: {
        A: makeBurst(12, 15),
        db_001: [binarySeries('On_Off_State', 15, 1, 0)],
      },
    });
    const failures = selectOpenRcaFailures('Market', data, []);
    expect(failures[0]!.reason).not.toBe('db close');
  });
});
