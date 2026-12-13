/**
 * Regression tests for LogSignalProvider.analyze on large log arrays.
 *
 * scoreServicesWithLogs computed its time range with `Math.max(...logs.map(t))` /
 * `Math.min(...logs.map(t))`. Spreading more than ~125k timestamps into Math.max
 * overflows the V8 argument stack (`RangeError: Maximum call stack size exceeded`),
 * so a public signal-provider method crashed on a realistic high-volume log stream.
 * The timestamps are already scanned once to build per-service stats, so the extrema
 * must be derived from that same pass (or an indexed scan) with no spread.
 *
 * These tests call the real provider with real log data (no mocks).
 *
 * @module kinetic/__tests__/unit/log-provider-large-input
 */
import type { SignalAnalysisContext } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../../src/signals/log-provider.js';
import { LogSignalProvider } from '../../src/signals/log-provider.js';

function largeErrorLogs(count: number): LogEntry[] {
  const logs: LogEntry[] = Array.from<LogEntry>({ length: count });
  for (let i = 0; i < count; i++) {
    logs[i] = {
      timestamp: i + 1,
      service: `svc-${i % 8}`,
      message: 'Connection timeout to DB',
      level: 'ERROR',
    };
  }
  return logs;
}

describe('LogSignalProvider.analyze — large log input', () => {
  const provider = new LogSignalProvider();

  it('does not throw a stack overflow on 130k ERROR logs', async () => {
    // 130k > V8's ~125k spread limit; the old spread implementation throws RangeError.
    const ctx: SignalAnalysisContext = { traceSpans: largeErrorLogs(130_000) } as never;
    const result = await provider.analyze(ctx);
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const c of result.candidates) {
      expect(Number.isFinite(c.confidence)).toBe(true);
      expect(c.confidence).toBeGreaterThanOrEqual(0);
      expect(c.confidence).toBeLessThanOrEqual(1);
    }
  });

  it('keeps small-input scoring unchanged after the linear-scan fix', async () => {
    // Regression guard against a behavior change in the time-range computation.
    // The shipped scorer's recency bonus favors the later-onset service, so checkout
    // ranks above adservice here; the exact scores must survive the extrema refactor.
    const logs: LogEntry[] = [
      { timestamp: 1000, service: 'adservice', message: 'timeout', level: 'ERROR' },
      { timestamp: 5000, service: 'checkout', message: 'downstream failed', level: 'ERROR' },
    ];
    const ctx: SignalAnalysisContext = { traceSpans: logs } as never;
    const result = await provider.analyze(ctx);
    expect(result.candidates.map((c) => c.serviceId)).toEqual(['checkout', 'adservice']);
    expect(result.candidates[0]!.confidence).toBeCloseTo(0.0375, 10);
    expect(result.candidates[1]!.confidence).toBeCloseTo(0.025, 10);
  });
});
