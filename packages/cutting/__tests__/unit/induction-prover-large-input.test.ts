/**
 * Regression tests for InductionProver.prove on large error sequences.
 *
 * prove() computed `Math.max(...errorSequence)` before its maxProofSteps guard. Spreading more
 * than ~125k numbers into Math.max overflows the V8 argument stack (RangeError), so an oversized
 * sequence produced a RangeError instead of the established ConvergenceTimeoutError contract
 * (a 1001-element sequence already throws ConvergenceTimeoutError because maxProofSteps=1000).
 * The max is used only as an initial bound; computing it with a loop preserves the contract at any
 * sequence length and keeps the test O(n).
 *
 * These tests call the real prover with real data (no mocks).
 *
 * @module cutting/__tests__/unit/induction-prover-large-input
 */
import { ConvergenceTimeoutError } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';
import { InductionProver } from '../../src/convergence/induction-prover.js';

describe('InductionProver.prove — large error sequence', () => {
  const prover = new InductionProver();

  it('throws ConvergenceTimeoutError (not RangeError) for 150k finite entries', () => {
    // 150k > V8's ~125k spread limit; the old spread throws RangeError here.
    const errors = Array.from({ length: 150_000 }, () => 0.001);
    expect(() => prover.prove(errors, 1.0)).toThrow(ConvergenceTimeoutError);
  });

  it('keeps the small-sequence timeout contract unchanged', () => {
    // Regression guard against the 1001-element contract already codified upstream.
    const errors = Array.from({ length: 1001 }, () => 0.001);
    expect(() => prover.prove(errors, 1.0)).toThrow(ConvergenceTimeoutError);
  });

  it('still proves convergence for a short converging sequence', () => {
    const result = prover.prove([0.5, 0.25, 0.1, 0.05], 1.0);
    expect(result).toBeDefined();
  });
});
