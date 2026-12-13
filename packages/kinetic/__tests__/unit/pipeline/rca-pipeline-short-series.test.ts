/**
 * Pipeline defects found in the CLI/product review, pinned with the REAL container.
 *
 * Every test here runs the production engines — `createDefaultContainer()` wires the tree
 * RCA engine, the adaptive cutter, the induction prover, the denoiser, the scaling
 * analyser and the wave model from their own packages. Nothing is mocked, so a regression
 * in any of those engines shows up here rather than being masked by a stub.
 *
 * The two defects:
 *
 * 1. `Chronic Cutting` requested the default 100 windows regardless of series length. Any
 *    series shorter than 101 samples — the README's own quick-start example has 6 — was
 *    rejected by the cutter, so the stage reported failure on data that is perfectly
 *    analysable.
 * 2. `Stosszahlansatz Denoising` denoised a hardcoded empty array, so it always "succeeded"
 *    with nothing to show. A caller could not distinguish that from a denoiser that found
 *    nothing coincidental.
 */

import type { AlertRecord, MetricMap, ServiceCallGraph } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';

import { createDefaultContainer } from '../../../src/di/container.js';
import { RCAPipeline } from '../../../src/pipeline/rca-pipeline.js';

const TIMES = [0, 60_000, 120_000, 180_000, 240_000, 300_000];

/** The README's four-service topology: gateway → two services → one database. */
function readmeGraph(): ServiceCallGraph {
  const node = (id: string, name: string) => ({ id, name, namespace: 'prod', labels: {} });
  return {
    nodes: new Map([
      ['gw', node('gw', 'api-gateway')],
      ['svc-a', node('svc-a', 'orders')],
      ['svc-b', node('svc-b', 'payments')],
      ['db', node('db', 'postgres')],
    ]),
    edges: [
      { from: 'gw', to: 'svc-a', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0 },
      { from: 'gw', to: 'svc-b', type: 'REST', callRate: 80, p99Latency: 15, errorRate: 0 },
      { from: 'svc-a', to: 'db', type: 'gRPC', callRate: 200, p99Latency: 5, errorRate: 0.01 },
      { from: 'svc-b', to: 'db', type: 'gRPC', callRate: 150, p99Latency: 3, errorRate: 0.02 },
    ],
    systemLoad: 0.6,
  };
}

/** The README's own metric fixture: six samples, db CPU rising 20 → 97. */
function readmeMetrics(): MetricMap {
  return new Map([
    [
      'db',
      [
        {
          label: 'cpu',
          timestamps: TIMES,
          values: Float64Array.from([20, 45, 65, 82, 93, 97]),
          unit: '%',
        },
      ],
    ],
  ]);
}

/** Twelve samples so the MAD band is estimated on the non-sparse path. */
function longMetrics(): MetricMap {
  const values = [10, 11, 9, 10, 11, 9, 10, 10, 9, 11, 10, 95];
  return new Map([
    [
      'db',
      [
        {
          label: 'cpu',
          timestamps: values.map((_, index) => index * 60_000),
          values: Float64Array.from(values),
          unit: '%',
        },
      ],
    ],
  ]);
}

const OBSERVED: readonly AlertRecord[] = [
  {
    id: 'obs-1',
    serviceId: 'svc-a',
    severity: 'warning',
    timestamp: 60_000,
    metric: 'latency',
    value: 900,
    threshold: 500,
    message: 'latency high',
  },
  {
    id: 'obs-2',
    serviceId: 'svc-b',
    severity: 'critical',
    timestamp: 60_000,
    metric: 'cpu',
    value: 99,
    threshold: 90,
    message: 'cpu saturated',
  },
];

describe('RCAPipeline on a series shorter than the default window budget', () => {
  it('completes every stage instead of failing the chronic stage', async () => {
    const pipeline = new RCAPipeline(createDefaultContainer());

    const result = await pipeline.execute(readmeGraph(), readmeMetrics());

    for (const stage of result.stages) {
      expect(stage.success, `stage "${stage.stage}" failed: ${stage.error}`).toBe(true);
    }
    const segmentation = result.stages.find(
      (stage) => stage.stage === 'Chronic Cutting (segmenting)',
    );
    expect(segmentation).toBeDefined();
    expect(segmentation?.error).toBeUndefined();
  });

  it('does not leak a maxWindows violation into the stage timeline', async () => {
    const pipeline = new RCAPipeline(createDefaultContainer());

    const result = await pipeline.execute(readmeGraph(), readmeMetrics());

    const errors = result.stages.map((stage) => stage.error ?? '').join(' ');
    expect(errors).not.toMatch(/maxWindows/);
  });
});

describe('RCAPipeline denoising input', () => {
  it('derives alerts from the metrics when the caller supplies none', async () => {
    const pipeline = new RCAPipeline(createDefaultContainer());

    const result = await pipeline.execute(readmeGraph(), longMetrics());

    expect(result.denoiseInputAlerts).toBeDefined();
    expect(result.denoiseInputAlerts).toHaveLength(1);
    const [derived] = result.denoiseInputAlerts ?? [];
    expect(derived?.id.startsWith('derived:')).toBe(true);
    expect(derived?.serviceId).toBe('db');
    expect(derived?.value).toBe(95);
    expect(result.denoiseResult).toBeDefined();
  });

  it('denoises the supplied observed alerts, and echoes exactly them', async () => {
    const pipeline = new RCAPipeline(createDefaultContainer());

    const result = await pipeline.execute(readmeGraph(), longMetrics(), OBSERVED);

    expect(result.denoiseInputAlerts).toEqual(OBSERVED);
    expect(result.denoiseResult).toBeDefined();
  });

  it('reports an empty derived set as a skipped stage, because the denoiser rejects empty input', async () => {
    const pipeline = new RCAPipeline(createDefaultContainer());
    const quiet: MetricMap = new Map([
      [
        'db',
        [
          {
            label: 'cpu',
            timestamps: TIMES,
            values: Float64Array.from([50, 50, 50, 50, 50, 50]),
            unit: '%',
          },
        ],
      ],
    ]);

    const result = await pipeline.execute(readmeGraph(), quiet);

    expect(result.denoiseInputAlerts).toEqual([]);
    // No result, because nothing was denoised: `denoiseResult === undefined` here means
    // "skipped", which the stage entry states explicitly.
    expect(result.denoiseResult).toBeUndefined();
    const stage = result.stages.find((entry) => entry.stage === 'Stosszahlansatz Denoising');
    expect(stage?.skipped).toBe(true);
    expect(stage?.success).toBe(true);
  });
});
