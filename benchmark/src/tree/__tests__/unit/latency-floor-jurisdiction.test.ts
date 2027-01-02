import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LATENCY_FLOOR_JURISDICTION,
  LATENCY_FLOOR_JURISDICTIONS,
  LAT_RELATIVE_FLOOR_SHARE,
  isLatencyFloorJurisdiction,
  resolveLatencyFloor,
} from '../../pruning/latency-floor-jurisdiction.js';

describe('latency floor jurisdiction vocabulary', () => {
  it('accepts the two jurisdiction words and nothing else', () => {
    expect(isLatencyFloorJurisdiction('every-case')).toBe(true);
    expect(isLatencyFloorJurisdiction('unadjudicated')).toBe(true);
    for (const word of ['tail', 'everywhere', 'always', 'ALWAYS', '', 'unadjudicated ']) {
      expect(isLatencyFloorJurisdiction(word), word).toBe(false);
    }
  });

  it('does not admit inherited object keys', () => {
    expect(isLatencyFloorJurisdiction('toString')).toBe(false);
    expect(isLatencyFloorJurisdiction('constructor')).toBe(false);
    expect(isLatencyFloorJurisdiction('__proto__')).toBe(false);
  });

  it('keeps the engine default at every-case and exports the half-excess share', () => {
    // The engine default preserves the calibrated floor (the golden anchor's traces carry durations and
    // its runner does not forward this option); the FSE'26 runner declares `unadjudicated` itself.
    expect(DEFAULT_LATENCY_FLOOR_JURISDICTION).toBe('every-case');
    expect(Object.keys(LATENCY_FLOOR_JURISDICTIONS).sort()).toEqual([
      'every-case',
      'unadjudicated',
    ]);
    expect(LAT_RELATIVE_FLOOR_SHARE).toBe(0.5);
  });
});

describe('resolveLatencyFloor', () => {
  const CALIBRATED = 10.3;

  it('returns the calibrated floor under the every-case jurisdiction regardless of the case', () => {
    expect(
      resolveLatencyFloor({
        jurisdiction: 'every-case',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 2,
      }),
    ).toBe(CALIBRATED);
  });

  it('returns the calibrated floor when the case carries failed edges', () => {
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: true,
        championRise: 2,
      }),
    ).toBe(CALIBRATED);
  });

  it('returns the calibrated floor when the champion rise clears or meets it', () => {
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: CALIBRATED,
      }),
    ).toBe(CALIBRATED);
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 40,
      }),
    ).toBe(CALIBRATED);
  });

  it('lowers to half the champion excess when the case is unarbitrated', () => {
    // champion 3x → excess 2 → 1 + 0.5 × 2 = 2
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 3,
      }),
    ).toBe(2);
    // champion 1.2x → excess 0.2 → 1.1
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 1.2,
      }),
    ).toBeCloseTo(1.1, 12);
  });

  it('never goes below a floor of 1, even when the champion is at or under 1x', () => {
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 1,
      }),
    ).toBe(1);
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 0.5,
      }),
    ).toBe(1);
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: 0,
      }),
    ).toBe(1);
  });

  it('falls back to the calibrated floor when the champion is not finite', () => {
    expect(
      resolveLatencyFloor({
        jurisdiction: 'unadjudicated',
        calibrated: CALIBRATED,
        hasFailedEdges: false,
        championRise: Number.NaN,
      }),
    ).toBe(CALIBRATED);
  });
});
