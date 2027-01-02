/**
 * Noise domain — coupling-sparsity alert denoising.
 *
 * Classifies a batch of alerts as true, coincidental or grouped using an empirical coupling
 * matrix and pairwise independence tests. The Stosszahlansatz naming reflects the design
 * inspiration (molecular chaos → loosely coupled alerts factorize); the code itself computes
 * mutual information, a binned decomposition error and a Hoeffding-D test — it proves no bound.
 *
 * ## Components
 * - **CouplingSparsityAnalyzer**: Builds the N×N coupling matrix
 *   from mutual information between alert time series
 * - **IndependenceChecker**: Tests pairwise independence
 *   using decomposition error and Hoeffding's D
 * - **StossDenoiser**: Classifies alerts as true, coincidental,
 *   or grouped alarms based on coupling sparsity
 * - **DecimalProvider**: Arbitrary precision math for MI computation
 * - **StatisticsProvider**: Statistical operations via simple-statistics
 *
 * @packageDocumentation
 */

// ── Math Providers ────────────────────────────────────────
export { DecimalProvider } from './math/decimal-provider.js';
export { StatisticsProvider, computeHoeffdingD } from './math/statistics-provider.js';

// ── Stosszahlansatz Components ────────────────────────────
export { CouplingSparsityAnalyzer } from './stoss/coupling-analyzer.js';
export { StossDenoiser } from './stoss/denoiser.js';
export { IndependenceChecker } from './stoss/independence-checker.js';

// ── DI ───────────────────────────────────────────────────
export { registerNoiseFactories } from './di/factories.js';
