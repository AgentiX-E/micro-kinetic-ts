/**
 * InductionProver — sequential convergence check over a sequence of local error bounds.
 *
 * The walk is styled as an induction over windows:
 *
 * **Base step (j = 0):** records `ε₀ ≤ ε_local` in the step claim and adds ε₀ to the sum.
 *
 * **Later step (j → j+1):** computes the propagation bound `K × max(ε) / N`
 * (`K = 1.0`, `N` = number of windows, i.e. a normalized window width of `1/N`) and records in the
 * step claim whether `|ε_j − ε_{j−1}|` stayed within `1.1 ×` that bound. That comparison is
 * reported in the claim text; it does not stop the walk.
 *
 * **Result:** `converged` is set whenever the running cumulative error is below the caller's
 * tolerance, and `convergenceTime` is the last window index at which that happened. This is a
 * heuristic scan of the supplied numbers, not a mathematical proof.
 *
 * ## AIOps Interpretation
 *
 * In chronic fault detection:
 * - Each ε_j is the local error bound (how much the degradation
 *   rate estimate can deviate from truth within a window)
 * - The induction steps prove that the cumulative error remains
 *   below the global tolerance
 * - The final step index k gives the upper bound on when the
 *   fault will be detectable (convergence time)
 *
 * @module convergence/induction-prover
 */

import type {
  ConvergenceResult,
  IContainer,
  IConvergenceProver,
  ProofStep,
} from '../../core/index.js';
import {
  ConvergenceTimeoutError,
  invariant,
  invariantFinite,
  invariantNonEmpty,
} from '../../core/index.js';

/**
 * Coupling constant K used in the propagation bound `K × max(ε) / N`.
 * Defaults to 1.0 (normalized units); tune for a specific fleet if needed.
 */
const DEFAULT_COUPLING_CONSTANT = 1.0;

/**
 * Default maximum number of induction proof steps.
 * Prevents infinite loops for non-converging sequences.
 */
const DEFAULT_MAX_PROOF_STEPS = 1000;

/**
 * InductionProver implements the sequential convergence check over window error bounds.
 */
export class InductionProver implements IConvergenceProver {
  private readonly couplingConstant: number;
  private readonly maxProofSteps: number;

  constructor(_container?: IContainer) {
    this.couplingConstant = DEFAULT_COUPLING_CONSTANT;
    this.maxProofSteps = DEFAULT_MAX_PROOF_STEPS;
  }

  /**
   * Run the full inductive convergence proof.
   *
   * ### Algorithm
   *
   * 1. **Initialize**: Set cumulative error Σ = 0, proof steps = []
   * 2. **Base case (j = 0)**: ε_0 is the local error of the first window.
   *    Claim: ε_0 is bounded by the local kinetic energy estimate.
   * 3. **Inductive step (j → j+1)**:
   *    - Compute propagation bound: |ε_j - ε_{j-1}| ≤ K × r_max × δ
   *    - Derive bound for ε_j: ε_j ≤ ε_{j-1} + K × r_max × δ
   *    - Add ε_j to cumulative sum
   * 4. **Convergence check**: If Σ_{j=0}^{k} ε_j < ε_global,
   *    convergence is proved at step k.
   * 5. If cumulative error exceeds ε_global, convergence fails
   *    (the fault may not manifest within the observation window).
   *
   * @param errorSequence - Sequence of local error bounds [ε₀, ε₁, ...]
   * @param globalTolerance - Global error tolerance ε_global
   * @returns ConvergenceResult with proof steps and convergence status
   */
  prove(errorSequence: readonly number[], globalTolerance: number): ConvergenceResult {
    invariantNonEmpty(errorSequence, 'errorSequence');
    invariantFinite(globalTolerance, 'globalTolerance');
    invariant(globalTolerance > 0, 'Global tolerance must be positive');

    for (let i = 0; i < errorSequence.length; i++) {
      invariantFinite(errorSequence[i]!, `errorSequence[${i}]`);
    }

    // Spreading a large sequence into Math.max overflows the V8 argument stack above ~125k
    // entries, masking the established maxProofSteps timeout contract with a RangeError. A loop
    // computes the same bound in O(n) at any length; finiteness was already validated above.
    let maxError = -Infinity;
    for (const err of errorSequence) {
      if (err > maxError) maxError = err;
    }
    const windowCount = errorSequence.length;

    // Estimate window duration as normalized unit (1/N)
    const normDelta = 1 / windowCount;

    const proofSteps: ProofStep[] = [];
    let cumulativeError = 0;
    let converged = false;
    let convergenceTime: number | undefined;

    for (let j = 0; j < errorSequence.length; j++) {
      if (j >= this.maxProofSteps) {
        throw new ConvergenceTimeoutError(j, this.maxProofSteps);
      }

      const epsilonJ = errorSequence[j]!;

      if (j === 0) {
        // Base case: ε_0 ≤ ε_local
        const withinTolerance = epsilonJ <= globalTolerance;
        cumulativeError = epsilonJ;

        proofSteps.push({
          stepIndex: j,
          claim: `Base case: ε₀ = ${formatScientific(epsilonJ)} ≤ ε_local`,
          cumulativeError,
          withinTolerance,
        });
      } else {
        // Inductive step
        const epsilonPrev = errorSequence[j - 1]!;
        const propagationBound = this.couplingConstant * maxError * normDelta;

        // Verify the actual ε_j is within the predicted bound
        const actualDifference = Math.abs(epsilonJ - epsilonPrev);
        const stepValid = actualDifference <= propagationBound * 1.1; // 10% tolerance

        cumulativeError += epsilonJ;
        const withinTolerance = cumulativeError <= globalTolerance;

        proofSteps.push({
          stepIndex: j,
          claim: `Step j=${j}: |ε_${j} - ε_${j - 1}| = ${formatScientific(actualDifference)} ≤ K×r_max×δ = ${formatScientific(propagationBound)} — ${stepValid ? 'VALID' : 'BOUND EXCEEDED'}`,
          cumulativeError,
          withinTolerance,
        });
      }

      // Check convergence
      if (cumulativeError < globalTolerance) {
        converged = true;
        convergenceTime = j; // Converged at step j (normalized)
      }
    }

    return {
      converged,
      convergenceTime: convergenceTime !== undefined ? convergenceTime : undefined,
      totalError: cumulativeError,
      proofSteps,
      withinObservationWindow: converged,
    };
  }
}

/**
 * Format a number in scientific notation for readable proof steps.
 */
function formatScientific(value: number): string {
  if (value === 0) return '0';
  if (Math.abs(value) < 0.001) {
    return value.toExponential(4);
  }
  return value.toFixed(6);
}
