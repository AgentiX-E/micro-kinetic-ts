/**
 * Scaling domain — BBGKY hierarchy truncation and Boltzmann-Grad fleet scaling.
 *
 * Provides two analysis surfaces used by the optional `full` pipeline stage:
 * - BBGKY hierarchy for multi-service fault correlation
 * - Boltzmann-Grad limit for N → ∞ fault probability asymptotics
 *
 * ## Formulae implemented
 *
 * 1. **BBGKY truncation**
 *    The hierarchy holds per-order states with their squared norms `E_k`; the truncation order
 *    is the first index where `E_k / E_{k-1} < eta` (default eta `0.01`). This is a numerical
 *    heuristic, not a proved bound.
 *
 * 2. **Boltzmann-Grad limit**
 *    With `Nd²` computed from the arguments:
 *    `P_fault(N) = P₀ + A/N + B/N²` plus the `Nd²` regime classification (`dilute` < 0.1,
 *    `transition` 0.1–0.5, `dense` > 0.5) and an informational `inBoltzmannGradRegime` flag
 *    (`0.05 ≤ Nd² ≤ 2.0`).
 *
 * ## Components
 * - **HierarchyBuilder**: Builds k-service correlation tensors
 * - **HierarchyTruncator**: Finds the truncation order by energy ratio
 * - **BoltzmannGradAnalyzer**: Full scaling analysis engine
 * - **FaultProbabilityAsymptotics**: P_fault(N) asymptotic estimates
 *
 * @packageDocumentation
 */

// ── BBGKY Components ──────────────────────────────────────
export { HierarchyBuilder } from './bbgky/hierarchy-builder.js';
export { HierarchyTruncator } from './bbgky/truncator.js';

// ── Boltzmann-Grad Components ─────────────────────────────
export { FaultProbabilityAsymptotics } from './boltzmann-grad/fault-probability.js';
export type { FaultProbabilityEstimate } from './boltzmann-grad/fault-probability.js';
export { BoltzmannGradAnalyzer } from './boltzmann-grad/scaling-analyzer.js';

// ── DI ───────────────────────────────────────────────────
export { registerScalingFactories } from './di/factories.js';
