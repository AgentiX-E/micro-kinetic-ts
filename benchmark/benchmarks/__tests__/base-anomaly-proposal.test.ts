import { describe, expect, it } from 'vitest';

import {
  RELAXED_RANK_ONSET,
  RELAXED_RANK_SLOPE,
  relaxedBaseAnomaly,
} from '../../src/tree/index.js';
import {
  RELAXATION_ONSET,
  RELAXATION_SLOPE,
  RELAXED_RANK_VERSION,
  relaxedRankAnomaly,
  relaxedRankPeak,
  relaxedSelfTerm,
} from '../src/base-anomaly-proposal.js';

describe('the relaxed-rank base-anomaly proposal', () => {
  it('pins the pre-registered constants', () => {
    expect(RELAXATION_ONSET).toBe(0.5);
    expect(RELAXATION_SLOPE).toBe(1);
    expect(RELAXED_RANK_VERSION).toBe('relaxed-rank-v1');
  });

  it('is the identity log1p below and at the seam', () => {
    for (const share of [0, 0.1, 0.25, 0.4, 0.5]) {
      expect(relaxedRankAnomaly(share)).toBeCloseTo(Math.log1p(share), 12);
    }
  });

  it('subtracts the squared excess above the seam', () => {
    for (const share of [0.6, 0.7, 0.75, 0.9, 0.99]) {
      const excess = share - RELAXATION_ONSET;
      expect(relaxedRankAnomaly(share)).toBeCloseTo(
        Math.log1p(share) - RELAXATION_SLOPE * excess * excess,
        12,
      );
    }
    expect(relaxedRankAnomaly(1)).toBeCloseTo(Math.log(2) - 0.25, 12);
  });

  it('is C1 at the seam with derivative 2/3 from both sides', () => {
    const h = 1e-7;
    const left = (relaxedRankAnomaly(0.5) - relaxedRankAnomaly(0.5 - h)) / h;
    const right = (relaxedRankAnomaly(0.5 + h) - relaxedRankAnomaly(0.5)) / h;
    expect(left).toBeCloseTo(2 / 3, 5);
    expect(right).toBeCloseTo(2 / 3, 5);
  });

  it('peaks strictly inside the domain and falls below the peak at the top', () => {
    const peak = relaxedRankPeak();
    expect(peak.share).toBeGreaterThan(0.5);
    expect(peak.share).toBeLessThan(1);
    expect(peak.value).toBeGreaterThan(relaxedRankAnomaly(0.5));
    expect(peak.value).toBeGreaterThan(relaxedRankAnomaly(1));
    expect(relaxedRankAnomaly(peak.share - 1e-4)).toBeLessThan(peak.value);
    expect(relaxedRankAnomaly(peak.share + 1e-4)).toBeLessThan(peak.value);
    expect(peak.share).toBeCloseTo((Math.sqrt(17) - 1) / 4, 12);
    expect(peak.value).toBeCloseTo(0.498214062183569, 9);
    expect(peak.value).toBe(relaxedRankAnomaly(peak.share));
  });

  it('maps a recorded log1p self value through expm1', () => {
    for (const share of [0, 0.25, 0.75, 1]) {
      expect(relaxedSelfTerm(Math.log1p(share))).toBeCloseTo(relaxedRankAnomaly(share), 12);
    }
    expect(relaxedSelfTerm(0)).toBe(0);
    expect(relaxedSelfTerm(Math.log(2))).toBeCloseTo(relaxedRankAnomaly(1), 12);
  });

  it('rejects shares that are not a finite number in [0, 1]', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => relaxedRankAnomaly(bad)).toThrow('relaxed-rank share must be a finite number');
    }
    expect(() => relaxedRankAnomaly(-0.001)).toThrow('relaxed-rank share must lie in [0, 1]');
    expect(() => relaxedRankAnomaly(1.001)).toThrow('relaxed-rank share must lie in [0, 1]');
  });

  it('rejects recorded self terms that are not a finite value in [0, log 2]', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => relaxedSelfTerm(bad)).toThrow(
        'relaxed-rank recorded self term must be a finite number',
      );
    }
    expect(() => relaxedSelfTerm(-0.001)).toThrow(
      'relaxed-rank recorded self term must lie in [0, log 2]',
    );
    expect(() => relaxedSelfTerm(Math.log(2) + 1e-6)).toThrow(
      'relaxed-rank recorded self term must lie in [0, log 2]',
    );
  });
});

describe('parity with the engine shape (the screen instrument)', () => {
  it('pins the same seam and slope on both sides', () => {
    expect(RELAXED_RANK_ONSET).toBe(RELAXATION_ONSET);
    expect(RELAXED_RANK_SLOPE).toBe(RELAXATION_SLOPE);
  });

  it('agrees on the rank-share domain and on the recorded top value', () => {
    for (let index = 0; index <= 200; index++) {
      const share = index / 200;
      expect(relaxedBaseAnomaly(share)).toBeCloseTo(relaxedRankAnomaly(share), 14);
    }
    expect(relaxedBaseAnomaly(Math.min(1, Math.expm1(Math.log(2))))).toBeCloseTo(
      relaxedSelfTerm(Math.log(2)),
      14,
    );
  });
});
