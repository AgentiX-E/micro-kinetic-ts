/**
 * The resource-corroboration statistic and the callee-promotion order transform.
 *
 * @module __tests__/causal/resource-corroboration
 */

import { describe, expect, it } from 'vitest';
import type { MetricMap, ServiceId, TimeSeries } from '../../../core/index.js';
import {
  CALLEE_RESOURCE_PROMOTIONS,
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  DEFAULT_RESOURCE_RISE_FLOOR,
  DEFAULT_RESOURCE_Z_FLOOR,
  OTEL_RESOURCE_CHANNEL_NAMES,
  RESOURCE_CORROBORATION_CHANNELS,
  channelResourceRise,
  computeResourceCorroboration,
  isCalleeResourcePromotion,
  promoteCorroboratedCallee,
  resolveResourceChannel,
} from '../../causal/resource-corroboration.js';

const INJECT = 180_000;

/** A series whose samples sit on fixed one-minute ticks around the boundary. */
function series(label: string, values: readonly number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, index) => index * 60_000),
    values: Float64Array.from(values),
    unit: 'count',
  };
}

/** Five pre samples and three post samples — the minimum both sides need. */
function at(
  label: string,
  pre: readonly [number, number, number],
  post: readonly number[],
): TimeSeries {
  return series(label, [...pre, ...post]);
}

describe('channelResourceRise', () => {
  it('computes the median rise and the pre-side population z', () => {
    const reading = channelResourceRise(at('mem', [9, 10, 11], [13, 13, 13]), INJECT);
    expect(reading).toBeDefined();
    expect(reading!.rise).toBeCloseTo(1.3, 10);
    // pre sd = sqrt(2/3) = 0.8165, (13 - 10) / 0.8165 = 3.674
    expect(reading!.z).toBeCloseTo(3 / Math.sqrt(2 / 3), 10);
  });

  it('takes the median post value, not the mean', () => {
    const reading = channelResourceRise(at('cpu', [9, 10, 11], [11, 13, 100]), INJECT);
    expect(reading!.rise).toBeCloseTo(1.3, 10);
    expect(reading!.z).toBeCloseTo(3 / Math.sqrt(2 / 3), 10);
  });

  it('refuses an unplaceable boundary', () => {
    const s = at('mem', [9, 10, 11], [13, 13, 13]);
    expect(channelResourceRise(s, 0)).toBeUndefined();
    expect(channelResourceRise(s, Number.NaN)).toBeUndefined();
    expect(channelResourceRise(s, Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('refuses a side with fewer than the minimum samples', () => {
    const shortPre = series('mem', [10, 13, 13, 13]);
    expect(channelResourceRise(shortPre, INJECT)).toBeUndefined();
    const shortPost = series('mem', [9, 10, 11, 13, 13]);
    expect(channelResourceRise(shortPost, INJECT)).toBeUndefined();
  });

  it('refuses a non-positive baseline or a zero baseline spread', () => {
    expect(channelResourceRise(at('mem', [0, 0, 0], [1, 1, 1]), INJECT)).toBeUndefined();
    expect(channelResourceRise(at('mem', [10, 10, 10], [13, 13, 13]), INJECT)).toBeUndefined();
  });

  it('skips non-finite samples before counting either side', () => {
    const s = series('mem', [9, 10, 11, Number.NaN, Number.POSITIVE_INFINITY, 13, 13, 13]);
    const reading = channelResourceRise(s, INJECT);
    expect(reading).toBeDefined();
    expect(reading!.rise).toBeCloseTo(1.3, 10);
  });

  it('honours an explicit sample floor', () => {
    const s = series('mem', [9, 10, 11, 13, 13, 13]);
    expect(channelResourceRise(s, INJECT, 4)).toBeUndefined();
    expect(channelResourceRise(s, INJECT, 3)).toBeDefined();
  });

  it('averages the two central samples of an even pre side', () => {
    // Four pre samples: median of [9, 10, 11, 12] is 10.5, so the rise is 13 / 10.5.
    const s = series('mem', [9, 10, 11, 12, 13, 13, 13]);
    const reading = channelResourceRise(s, 240_000);
    expect(reading).toBeDefined();
    expect(reading!.rise).toBeCloseTo(13 / 10.5, 10);
  });

  it('refuses a ratio or a z that overflows to infinity', () => {
    // rise = 1e308 / 1e-10 overflows before the deviation is even read.
    expect(
      channelResourceRise(series('mem', [1e-10, 1e-10, 1e-10, 1e308, 1e308, 1e308]), INJECT),
    ).toBeUndefined();
    // rise = 1e308 stays finite, but the one-ulp pre spread sends z past the double range.
    const eps = Number.EPSILON;
    expect(
      channelResourceRise(series('mem', [1, 1 + eps, 1, 1e308, 1e308, 1e308]), INJECT),
    ).toBeUndefined();
  });
});

describe('computeResourceCorroboration', () => {
  it('reads resource channels only — a loud latency channel is ignored', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      ['svc', [at('latency-90', [9.9, 10, 10.1], [100, 100, 100])]],
    ]);
    expect(computeResourceCorroboration(metrics, INJECT).size).toBe(0);
  });

  it('includes the channel list and the shipped floors', () => {
    expect(RESOURCE_CORROBORATION_CHANNELS).toEqual(['cpu', 'mem', 'diskio', 'socket']);
    expect(DEFAULT_RESOURCE_RISE_FLOOR).toBe(1.2);
    expect(DEFAULT_RESOURCE_Z_FLOOR).toBe(20);
  });

  it('skips a resource channel whose boundary cannot be placed', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      // cpu has no post sample at all, so its reading is absent and mem decides.
      ['svc', [series('cpu', [10, 10, 10]), at('mem', [9.9, 10, 10.1], [13, 13, 13])]],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.get('svc')!.channel).toBe('mem');
  });

  it('keeps a service that clears both floors and drops one that clears only one', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      // rise 1.3, z ~ 36.7: clears both
      ['strong', [at('mem', [9.9, 10, 10.1], [13, 13, 13])]],
      // rise 1.3, z ~ 3.67: fails the z floor
      ['noisy', [at('mem', [9, 10, 11], [13, 13, 13])]],
      // rise 1.1, z ~ 1.22: fails the rise floor
      ['flat', [at('mem', [9, 10, 11], [11, 11, 11])]],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect([...table.keys()]).toEqual(['strong']);
    expect(table.get('strong')!.channel).toBe('mem');
  });

  it('keeps the qualifying channel with the largest z', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      [
        'svc',
        [
          at('cpu', [9.9, 10, 10.1], [12, 12, 12]), // z ~ 24.5
          at('mem', [9.95, 10, 10.05], [13, 13, 13]), // z ~ 73.5
        ],
      ],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.get('svc')!.channel).toBe('mem');
  });

  it('keeps the earlier qualifying channel when a later one is weaker', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      [
        'svc',
        [
          at('mem', [9.95, 10, 10.05], [13, 13, 13]), // z ~ 73.5, taken first
          at('cpu', [9.9, 10, 10.1], [12, 12, 12]), // z ~ 24.5, qualifying but not larger
        ],
      ],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.get('svc')!.channel).toBe('mem');
  });

  it('keeps the first reading of a repeated label', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      [
        'svc',
        [
          at('cpu', [9.95, 10, 10.05], [12, 12, 12]), // first: rise 1.2, z ~ 24.5
          at('cpu', [9.95, 10, 10.05], [20, 20, 20]), // second would dominate if it were read
        ],
      ],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.get('svc')!.rise).toBeCloseTo(1.2, 10);
  });

  it('honours explicit floors', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      ['svc', [at('mem', [9, 10, 11], [13, 13, 13])]],
    ]);
    expect(computeResourceCorroboration(metrics, INJECT, 1.2, 20).size).toBe(0);
    expect(computeResourceCorroboration(metrics, INJECT, 1.2, 3).size).toBe(1);
  });

  it('returns an empty table for an unplaceable boundary', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      ['svc', [at('mem', [9.9, 10, 10.1], [13, 13, 13])]],
    ]);
    expect(computeResourceCorroboration(metrics, 0).size).toBe(0);
  });
});

describe('the resource-channel name vocabulary', () => {
  it('maps every short channel name to itself', () => {
    for (const channel of RESOURCE_CORROBORATION_CHANNELS) {
      expect(resolveResourceChannel(channel)).toBe(channel);
    }
  });

  it('maps OTel level names to their channel', () => {
    expect(resolveResourceChannel('container.cpu.usage')).toBe('cpu');
    expect(resolveResourceChannel('k8s.pod.cpu_limit_utilization')).toBe('cpu');
    expect(resolveResourceChannel('jvm.cpu.recent_utilization')).toBe('cpu');
    expect(resolveResourceChannel('container.memory.usage')).toBe('mem');
    expect(resolveResourceChannel('jvm.memory.used')).toBe('mem');
    expect(resolveResourceChannel('k8s.pod.memory_limit_utilization')).toBe('mem');
    expect(resolveResourceChannel('container.filesystem.usage')).toBe('diskio');
    expect(resolveResourceChannel('k8s.pod.filesystem.usage')).toBe('diskio');
    expect(resolveResourceChannel('db.client.connections.usage')).toBe('socket');
  });

  it('refuses node-wide gauges, cumulative counters and lookalike names', () => {
    // Node-wide gauges are moved by a co-tenant; counters measure the clock; lookalikes are not in the map.
    expect(resolveResourceChannel('jvm.system.cpu.utilization')).toBeUndefined();
    expect(resolveResourceChannel('k8s.pod.cpu.node.utilization')).toBeUndefined();
    expect(resolveResourceChannel('k8s.pod.memory.node.utilization')).toBeUndefined();
    expect(resolveResourceChannel('k8s.pod.network.io')).toBeUndefined();
    expect(resolveResourceChannel('k8s.pod.network.errors')).toBeUndefined();
    expect(resolveResourceChannel('hubble_drop_total')).toBeUndefined();
    expect(resolveResourceChannel('hubble_tcp_flags_total')).toBeUndefined();
    expect(resolveResourceChannel('container.cpu.time')).toBeUndefined();
    expect(resolveResourceChannel('container.memory.available')).toBeUndefined();
    expect(resolveResourceChannel('cpu.usage')).toBeUndefined();
    expect(resolveResourceChannel('')).toBeUndefined();
  });

  it('names only the four channels and only level gauges in the OTel map', () => {
    expect(new Set(Object.values(OTEL_RESOURCE_CHANNEL_NAMES))).toEqual(
      new Set(RESOURCE_CORROBORATION_CHANNELS),
    );
    for (const name of Object.keys(OTEL_RESOURCE_CHANNEL_NAMES)) {
      expect(name.endsWith('.time')).toBe(false);
    }
  });

  it('reads an OTel-named series and reports the short channel in the table', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      ['svc', [at('container.memory.usage', [9.9, 10, 10.1], [13, 13, 13])]],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.size).toBe(1);
    expect(table.get('svc')!.channel).toBe('mem');
  });

  it('treats a short name and an OTel name of one channel as the same channel (first reading wins)', () => {
    const metrics: MetricMap = new Map<ServiceId, readonly TimeSeries[]>([
      [
        'svc',
        [
          at('container.cpu.usage', [9.95, 10, 10.05], [12, 12, 12]), // first: rise 1.2, z ~ 24.5
          at('cpu', [9.95, 10, 10.05], [20, 20, 20]), // same channel; would dominate if it were read
        ],
      ],
    ]);
    const table = computeResourceCorroboration(metrics, INJECT);
    expect(table.get('svc')!.rise).toBeCloseTo(1.2, 10);
  });
});

describe('promoteCorroboratedCallee', () => {
  type Row = { readonly serviceId: string };
  const rows: Row[] = [{ serviceId: 'head' }, { serviceId: 'other' }, { serviceId: 'callee' }];
  const table = new Map([
    ['head', null as never],
    ['callee', null as never],
  ]);
  const onlyCallee = (id: string): readonly string[] => (id === 'head' ? ['callee'] : []);

  it('leaves an empty order or an empty table alone', () => {
    expect(promoteCorroboratedCallee([], onlyCallee, table)).toEqual([]);
    expect(promoteCorroboratedCallee(rows, onlyCallee, new Map())).toEqual(rows);
  });

  it('leaves a corroborated head alone', () => {
    expect(promoteCorroboratedCallee(rows, onlyCallee, table)).toEqual(rows);
  });

  it('promotes the corroborated callee of an uncorroborated head and keeps the rest in order', () => {
    const uncorroborated = new Map([['callee', null as never]]);
    const promoted = promoteCorroboratedCallee(rows, onlyCallee, uncorroborated);
    expect(promoted.map((row) => row.serviceId)).toEqual(['callee', 'head', 'other']);
  });

  it('skips a higher-ranked corroborated candidate that is not a callee', () => {
    const order = [{ serviceId: 'head' }, { serviceId: 'other' }, { serviceId: 'callee' }];
    const table = new Map([
      ['other', null as never],
      ['callee', null as never],
    ]);
    const promoted = promoteCorroboratedCallee(order, onlyCallee, table);
    expect(promoted.map((row) => row.serviceId)).toEqual(['callee', 'head', 'other']);
  });

  it('leaves the order alone when no corroborated callee is scored', () => {
    const order = [{ serviceId: 'head' }, { serviceId: 'other' }];
    const table = new Map([['callee', null as never]]);
    expect(promoteCorroboratedCallee(order, onlyCallee, table)).toEqual(order);
  });

  it('does not mutate its input', () => {
    const order = [{ serviceId: 'head' }, { serviceId: 'callee' }];
    const before = order.map((row) => row.serviceId);
    const table = new Map([['callee', null as never]]);
    promoteCorroboratedCallee(order, onlyCallee, table);
    expect(order.map((row) => row.serviceId)).toEqual(before);
  });
});

describe('the CalleeResourcePromotion vocabulary', () => {
  it('admits exactly its two words and ships off', () => {
    expect(CALLEE_RESOURCE_PROMOTIONS).toEqual({ off: true, on: true });
    expect(isCalleeResourcePromotion('off')).toBe(true);
    expect(isCalleeResourcePromotion('on')).toBe(true);
    expect(isCalleeResourcePromotion('ON')).toBe(false);
    expect(isCalleeResourcePromotion('')).toBe(false);
    expect(DEFAULT_CALLEE_RESOURCE_PROMOTION).toBe('off');
  });
});
