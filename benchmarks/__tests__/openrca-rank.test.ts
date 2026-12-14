import { describe, expect, it } from 'vitest';

import type { OpenRcaCase } from '../src/openrca-model.js';
import { detectComponentOnset, selectOpenRcaFailures } from '../src/openrca-rank.js';

function makeCase(overrides: Partial<OpenRcaCase> = {}): OpenRcaCase {
  return {
    rowId: 0,
    taskIndex: 7,
    failureCount: 1,
    windowStartMs: 0,
    windowEndMs: 600_000,
    queryStartMs: 100_000,
    queryEndMs: 400_000,
    injectTimeMs: 100_000,
    traceEdges: [],
    logs: [],
    entities: {
      A: [
        {
          label: 'cpu',
          timestamps: [10_000, 40_000, 100_000, 160_000, 220_000],
          values: [1, 1, 1, 8, 9],
        },
      ],
      B: [
        {
          label: 'cpu',
          timestamps: [10_000, 40_000, 100_000, 160_000, 220_000],
          values: [2, 2, 2, 2, 2],
        },
      ],
    },
    ...overrides,
  };
}

describe('detectComponentOnset', () => {
  it('uses the detected onset when one exists', () => {
    const data = makeCase();
    expect(detectComponentOnset(data.entities['A']!, data.queryStartMs, data.queryEndMs)).toBe(
      160_000,
    );
  });

  it('falls back to the query midpoint when no series deviates', () => {
    const data = makeCase();
    expect(detectComponentOnset(data.entities['B']!, data.queryStartMs, data.queryEndMs)).toBe(
      250_000,
    );
  });
});

describe('selectOpenRcaFailures', () => {
  it('uses ranking order and maps fault categories', () => {
    const data = makeCase();
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'A', faultType: { category: 'CPU' } },
      { serviceId: 'A', faultType: { category: 'MEMORY' } },
      { serviceId: 'B', faultType: { category: 'DISK' } },
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toEqual({
      timeMs: 160_000,
      component: 'A',
      reason: 'high CPU usage',
    });
  });

  it('produces two failures sorted by onset then component', () => {
    const data = makeCase({ failureCount: 2 });
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'A', faultType: { category: 'CPU' } },
      { serviceId: 'B', faultType: { category: 'MEMORY' } },
    ]);
    expect(failures).toEqual([
      { timeMs: 160_000, component: 'A', reason: 'high CPU usage' },
      { timeMs: 250_000, component: 'B', reason: 'high memory usage' },
    ]);
  });

  it('sorts equal-time failures by component name in both directions', () => {
    const data = makeCase({
      failureCount: 2,
      entities: {
        B: [{ label: 'cpu', timestamps: [10_000, 40_000, 100_000, 160_000], values: [1, 1, 1, 9] }],
        A: [{ label: 'cpu', timestamps: [10_000, 40_000, 100_000, 160_000], values: [1, 1, 1, 9] }],
      },
    });
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'B', faultType: { category: 'CPU' } },
      { serviceId: 'A', faultType: { category: 'CPU' } },
    ]);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);

    const reverse = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'A', faultType: { category: 'CPU' } },
      { serviceId: 'B', faultType: { category: 'CPU' } },
    ]);
    expect(reverse.map((failure) => failure.component)).toEqual(['A', 'B']);
  });

  it('falls back to sorted entity names when ranking is empty', () => {
    const data = makeCase({ failureCount: 2 });
    const failures = selectOpenRcaFailures('Market', data, []);
    expect(failures.map((failure) => failure.component)).toEqual(['A', 'B']);
    expect(failures.every((failure) => failure.reason === 'container CPU load')).toBe(true);
  });

  it('repeats the only candidate and uses unknown when entities are empty', () => {
    const one = makeCase({ failureCount: 2, entities: { A: makeCase().entities['A']! } });
    const repeated = selectOpenRcaFailures('Telecom', one, []);
    expect(repeated.map((failure) => failure.component)).toEqual(['A', 'A']);

    const empty = makeCase({ entities: {} });
    const unknown = selectOpenRcaFailures('Telecom', empty, []);
    expect(unknown[0]).toEqual({
      timeMs: 250_000,
      component: 'unknown',
      reason: 'CPU fault',
    });
  });

  it('treats a missing fault category as UNKNOWN', () => {
    const data = makeCase();
    const noCategory = selectOpenRcaFailures('Bank', data, [{ serviceId: 'A' }]);
    expect(noCategory[0]!.reason).toBe('high CPU usage');
    const noFaultType = selectOpenRcaFailures('Bank', data, [{ serviceId: 'A', faultType: {} }]);
    expect(noFaultType[0]!.reason).toBe('high CPU usage');
  });

  it('uses the fallback onset for a ranked component with no series', () => {
    const data = makeCase();
    const failures = selectOpenRcaFailures('Bank', data, [
      { serviceId: 'Missing', faultType: { category: 'DISK' } },
    ]);
    expect(failures[0]).toEqual({
      timeMs: 250_000,
      component: 'Missing',
      reason: 'high disk I/O read usage',
    });
  });
});
