/**
 * Boundary integrity for ConnectionPoolDetector, exercised WITHOUT mocks.
 *
 * Two seams the monotonic-dec detection cases never instantiate: an empty capacity sample, and a
 * non-finite metric value. Both currently leak ±Infinity / NaN into a result the chronic-degradation
 * pipeline treats as a finite ratio.
 *
 * @module __tests__/unit/connection-pool-boundary.test
 */

import { describe, expect, it } from 'vitest';

import { ConnectionPoolDetector } from '@agentix-e/micro-kinetic-cutting';

describe('ConnectionPoolDetector — boundary integrity', () => {
  const detector = new ConnectionPoolDetector();

  it('returns a finite capacity for an empty sample instead of -Infinity', () => {
    // Math.max(...[]) is -Infinity, so Math.ceil(-Infinity * 1.1) is -Infinity. A caller with no
    // observed connections would divide by -Infinity and print a nonsense utilization ratio.
    const cap = detector.estimatePoolCapacity([]);
    expect(Number.isFinite(cap)).toBe(true);
    expect(cap).toBe(0);
  });

  it('rejects a non-finite sample instead of emitting NaN capacity', () => {
    // A NaN cell in a connection metric survives validateInputs (which checks only presence/length),
    // then Math.max(NaN, ...) makes poolCapacity NaN and the utilization ratio NaN.
    expect(() => detector.estimatePoolCapacity([100, Number.NaN, 80])).toThrow(/finite/i);
  });

  it('rejects non-finite values in a time series before they poison the fit', () => {
    const ts = {
      label: 'pool',
      timestamps: [0, 3_600_000, 7_200_000, 10_800_000],
      values: new Float64Array([100, Number.NaN, 80, 70]),
      unit: 'connections',
    };
    expect(() => detector.detect(ts)).toThrow(/finite/i);
  });
});
