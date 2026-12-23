/**
 * Degenerate-input boundary matrix and threshold table for the scoring contract.
 *
 * @module __tests__/unit/scoring-contract-boundary
 */

import { describe, expect, it } from 'vitest';

import {
  boundaryRowMatches,
  captureBoundaryOutcome,
  runBoundaryMatrix,
  type BoundaryExpectation,
  type BoundaryObserved,
} from '../../scoring-contract/boundary.js';
import {
  buildThresholds,
  compareThreshold,
  shippedThresholdRules,
} from '../../scoring-contract/thresholds.js';

function observed(overrides: Partial<BoundaryObserved> = {}): BoundaryObserved {
  return {
    throws: false,
    errorName: null,
    errorCode: null,
    message: null,
    degraded: null,
    rankedRows: 0,
    nonFiniteRows: 0,
    ...overrides,
  };
}

describe('runBoundaryMatrix', () => {
  it('accepts every degenerate-input row and owns unique ids', async () => {
    const rows = await runBoundaryMatrix();
    expect(rows.length).toBe(14);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows.filter((row) => !row.accepted)).toEqual([]);
    expect(rows.find((row) => row.id === 'metric-nan-value')?.observed.errorCode).toBe(
      'ANALYSIS_INPUT_ERROR',
    );
    expect(rows.find((row) => row.id === 'zero-variance-series')?.observed.nonFiniteRows).toBe(0);
    expect(
      rows.find((row) => row.id === 'valid-baseline-finite')?.observed.rankedRows,
    ).toBeGreaterThan(0);
  });
});

describe('boundaryRowMatches', () => {
  const throwing: BoundaryExpectation = {
    throws: true,
    errorName: 'AnalysisInputError',
    errorCode: 'ANALYSIS_INPUT_ERROR',
    messageIncludes: 'must be finite',
  };
  const thrown = observed({
    throws: true,
    errorName: 'AnalysisInputError',
    errorCode: 'ANALYSIS_INPUT_ERROR',
    message: 'value must be finite',
  });

  it('matches a throw on name, code and message; refuses every mismatch', () => {
    expect(boundaryRowMatches(throwing, thrown)).toBe(true);
    expect(boundaryRowMatches(throwing, { ...thrown, throws: false })).toBe(false);
    expect(boundaryRowMatches(throwing, { ...thrown, errorName: 'TypeError' })).toBe(false);
    expect(boundaryRowMatches(throwing, { ...thrown, errorCode: null })).toBe(false);
    expect(boundaryRowMatches(throwing, { ...thrown, message: 'other text' })).toBe(false);
    expect(boundaryRowMatches(throwing, { ...thrown, message: null })).toBe(false);
    expect(boundaryRowMatches({ throws: true }, thrown)).toBe(true);
  });

  it('matches a non-throwing outcome on degradation, finiteness and minimum rows', () => {
    const ok: BoundaryExpectation = {
      throws: false,
      degraded: 'no-edges',
      minRankedRows: 1,
    };
    const clean = observed({ degraded: 'no-edges', rankedRows: 2 });
    expect(boundaryRowMatches(ok, clean)).toBe(true);
    expect(boundaryRowMatches(ok, { ...clean, degraded: 'no-metrics' })).toBe(false);
    expect(boundaryRowMatches(ok, { ...clean, nonFiniteRows: 1 })).toBe(false);
    expect(boundaryRowMatches(ok, { ...clean, rankedRows: 0 })).toBe(false);
    expect(boundaryRowMatches({ throws: false, degraded: null }, observed())).toBe(true);
    expect(boundaryRowMatches({ throws: false }, observed({ degraded: 'no-metrics' }))).toBe(true);
  });
});

describe('captureBoundaryOutcome', () => {
  it('captures a coded Error thrown synchronously', async () => {
    const outcome = await captureBoundaryOutcome(() => {
      const error = new Error('bad input') as Error & { errorCode?: string };
      error.name = 'KineticValidationError';
      error.errorCode = 'VALIDATION_ERROR';
      throw error;
    });
    expect(outcome).toEqual({
      throws: true,
      errorName: 'KineticValidationError',
      errorCode: 'VALIDATION_ERROR',
      message: 'bad input',
      degraded: null,
      rankedRows: 0,
      nonFiniteRows: 0,
    });
  });

  it('captures a thrown non-Error value and an uncoded Error', async () => {
    const raw = await captureBoundaryOutcome(() => {
      throw 'plain failure';
    });
    expect(raw.errorName).toBe('NonErrorThrow');
    expect(raw.errorCode).toBeNull();
    expect(raw.message).toBe('plain failure');

    const uncoded = await captureBoundaryOutcome(() => {
      throw new Error('no code');
    });
    expect(uncoded.errorCode).toBeNull();
  });

  it('records an undefined resolution and counts non-finite rows of an analysis result', async () => {
    const nothing = await captureBoundaryOutcome(() => undefined);
    expect(nothing.throws).toBe(false);
    expect(nothing.degraded).toBeNull();
    expect(nothing.rankedRows).toBe(0);

    const measured = await captureBoundaryOutcome(() => ({
      degraded: { code: 'no-metrics' },
      rootCauses: [
        { finalScore: 0.5, confidence: 0.5 },
        { finalScore: Number.NaN, confidence: 1 },
        { finalScore: 0.1, confidence: Number.POSITIVE_INFINITY },
      ],
    }));
    expect(measured.degraded).toBe('no-metrics');
    expect(measured.rankedRows).toBe(3);
    expect(measured.nonFiniteRows).toBe(2);
  });
});

describe('threshold table', () => {
  const metrics = {
    probeAcceptanceRate: 1,
    orderMatchRate: 1,
    scoresWithinRate: 1,
    scoreMaxAbsError: 0,
    invariantPassRate: 1,
    boundaryAcceptanceRate: 1,
    nonFiniteRows: 0,
    hostViolations: 0,
    hostScannedFiles: 80,
    byteIdentity: 1,
  };

  it('applies each comparator in both directions', () => {
    expect(compareThreshold(1, '>=', 1)).toBe(true);
    expect(compareThreshold(0.9, '>=', 1)).toBe(false);
    expect(compareThreshold(0, '<=', 0)).toBe(true);
    expect(compareThreshold(1, '<=', 0)).toBe(false);
    expect(compareThreshold(1, '==', 1)).toBe(true);
    expect(compareThreshold(0, '==', 1)).toBe(false);
  });

  it('lists every dimension once and adopts the contract tolerance for score error', () => {
    const rules = shippedThresholdRules(1e-9);
    expect(rules.map((rule) => rule.dimension)).toEqual([
      'probe.acceptanceRate',
      'probe.orderMatchRate',
      'probe.scoresWithinRate',
      'probe.scoreMaxAbsError',
      'probe.invariantPassRate',
      'boundary.acceptanceRate',
      'guard.nonFiniteRows',
      'hostBoundary.violations',
      'hostBoundary.scannedFiles',
      'determinism.byteIdentity',
    ]);
    expect(rules.find((rule) => rule.dimension === 'probe.scoreMaxAbsError')?.threshold).toBe(1e-9);
  });

  it('marks every row accepted for clean measurements and fails only the broken dimension', () => {
    const clean = buildThresholds(metrics, 1e-9);
    expect(clean.every((row) => row.accepted)).toBe(true);
    expect(clean.find((row) => row.dimension === 'hostBoundary.scannedFiles')?.actual).toBe(80);

    const broken = buildThresholds(
      { ...metrics, nonFiniteRows: 2, byteIdentity: 0, hostViolations: 1, hostScannedFiles: 0 },
      1e-9,
    );
    const failing = broken.filter((row) => !row.accepted).map((row) => row.dimension);
    expect(failing).toEqual([
      'guard.nonFiniteRows',
      'hostBoundary.violations',
      'hostBoundary.scannedFiles',
      'determinism.byteIdentity',
    ]);
  });
});
