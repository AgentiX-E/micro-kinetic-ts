/**
 * Wave domain — alert cascade simulation and correlation decay.
 *
 * A discretised cascade model whose update rule follows the shape of the wave kinetic equation:
 * - Linear transport across the graph Laplacian (the propagating part)
 * - Optional triad term on mutually coupled triples
 * - Exponential dissipation
 * - Monte Carlo ensemble simulation for spread estimates
 * - Correlation decay curve from the graph spectral gap
 * - Threshold estimates for cascade initiation / propagation / extinction
 *
 * The wave-kinetic naming marks the design inspiration; the implementation is the explicit
 * discrete update in `cascade-model.ts` and is not a solver of the continuous equation.
 *
 * ## Components
 * - **WaveCascadeModel**: discrete cascade simulation
 * - **PropagationSimulator**: Monte Carlo ensemble simulator
 * - **CorrelationDecay**: exponential decay curve estimation
 * - **ThresholdEstimator**: generation/propagation/extinction thresholds
 *
 * @packageDocumentation
 */

// ── Cascade Components ────────────────────────────────────
export { WaveCascadeModel } from './cascade/cascade-model.js';
export { PropagationSimulator } from './cascade/propagation-simulator.js';
export { ThresholdEstimator } from './cascade/threshold-estimator.js';
export type { WaveThresholds } from './cascade/threshold-estimator.js';

// ── Correlation Decay ─────────────────────────────────────
export { CorrelationDecay } from './correlation-decay.js';

// ── DI ───────────────────────────────────────────────────
export { registerWaveFactories } from './di/factories.js';
