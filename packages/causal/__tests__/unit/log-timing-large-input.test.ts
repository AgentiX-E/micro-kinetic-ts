/**
 * Regression tests for LogTimingProvider.estimateConfidence on large anomaly-point arrays.
 *
 * estimateConfidence computed its temporal range with `Math.max(...timestamps)` /
 * `Math.min(...timestamps)`. Spreading more than ~125k arguments into Math.max overflows the
 * V8 argument stack (`RangeError: Maximum call stack size exceeded`), so a public API method
 * crashed on a legitimate large log dataset. The range must instead be computed with a linear
 * scan, which has no argument-count limit.
 *
 * These tests call the real provider with real data (no mocks).
 *
 * @module causal/__tests__/unit/log-timing-large-input
 */
import type { TemporalContext } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';
import { LogTimingProvider } from '../../src/providers/log-timing.js';
import type { LogAnomalyPoint } from '../../src/types/index.js';

function contextWithPoints(count: number): TemporalContext {
  const points: LogAnomalyPoint[] = Array.from<LogAnomalyPoint>({ length: count });
  for (let i = 0; i < count; i++) {
    points[i] = {
      service: `svc-${i}`,
      firstAnomalyMs: i + 1,
      lastNormalMs: 0,
      templateId: `t-${i}`,
      anomalyCount: 1,
      normalCount: 0,
    };
  }
  return {
    injectionTime: null,
    timings: new Map(),
    metadata: { logAnomalyPoints: points },
  };
}

describe('LogTimingProvider.estimateConfidence — large input', () => {
  const provider = new LogTimingProvider();

  it('returns a finite confidence in [0,1] for 130k anomaly points without a stack overflow', async () => {
    // 130k > V8's ~125k spread limit. The old spread implementation throws RangeError here.
    const confidence = await provider.estimateConfidence(contextWithPoints(130_000));
    expect(Number.isFinite(confidence)).toBe(true);
    expect(confidence).toBeGreaterThanOrEqual(0);
    expect(confidence).toBeLessThanOrEqual(1);
  });

  it('keeps the small-array confidence value unchanged after the linear-scan fix', async () => {
    // Regression guard: three points at 1/2/3ms span range=2, so spreadConfidence = (2/1000)*0.8.
    // countWeight = tanh(0.3), so confidence = min(0.9, 0.3*tanh(0.3) + 0.7*(2/1000)*0.8).
    const confidence = await provider.estimateConfidence(contextWithPoints(3));
    const range = 2;
    const expected = Math.min(0.9, 0.3 * Math.tanh(0.3) + 0.7 * (range / 1000) * 0.8);
    expect(confidence).toBeCloseTo(expected, 10);
  });
});
