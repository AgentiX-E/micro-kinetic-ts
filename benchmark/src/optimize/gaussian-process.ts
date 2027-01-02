/**
 * Gaussian Process surrogate model with RBF kernel and Cholesky inference.
 *
 * Mathematical formulation:
 *   Prior:  f ∼ GP(0, k(x, x'))
 *   Kernel: k(x, x') = σ² · exp(-||x - x'||² / (2ℓ²))
 *   Noise:  y = f(x) + ε,  ε ∼ N(0, σₙ²)
 *   Posterior (given observations X, y):
 *     μ(x*) = k*^T · (K + σₙ²I)^{-1} · y
 *     σ²(x*) = k** - k*^T · (K + σₙ²I)^{-1} · k*
 *
 * Cholesky decomposition: K + σₙ²I = L·L^T
 *   α = L^{-T} · L^{-1} · y
 *   μ* = k*^T · α
 *   v = L^{-1} · k*
 *   σ²* = k** - v^T · v
 *
 * Reference: Rasmussen & Williams (2006), Algorithm 2.1
 */

import type { ConfigSpace } from './config-space.js';
import { DEFAULT_CONFIG_SPACE } from './config-space.js';

// ── Types ──

export interface GPOptions {
  /** Signal variance (kernel amplitude σ²) */
  readonly signalVariance: number;
  /** Length-scale ℓ (one per dimension or scalar) */
  readonly lengthScale: number | readonly number[];
  /** Observation noise variance σₙ² */
  readonly noiseVariance: number;
  /** RBF kernel: exp(-r²/(2ℓ²)) */
  readonly kernelType: 'rbf';
}

export interface GPObservation {
  /** Configuration vector (unit-cube representation) */
  readonly x: Float64Array;
  /** Observed accuracy (reward) */
  readonly y: number;
}

export interface GPPrediction {
  /** Posterior mean */
  readonly mean: number;
  /** Posterior variance */
  readonly variance: number;
  /** Standard deviation */
  readonly std: number;
}

// ── Defaults ──

const DEFAULT_OPTIONS: GPOptions = {
  signalVariance: 0.5,
  lengthScale: 0.3,
  noiseVariance: 1e-4,
  kernelType: 'rbf',
};

// ── GP Implementation ──

export class GaussianProcess {
  private readonly dim: number;
  private readonly options: GPOptions;
  private readonly space: ConfigSpace;
  private X: Float64Array[] = [];
  private y: Float64Array = new Float64Array(0);
  private L: Float64Array | null = null;
  private alpha: Float64Array | null = null;

  constructor(dim: number, options?: Partial<GPOptions>, space?: ConfigSpace) {
    this.dim = dim;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.space = space ?? DEFAULT_CONFIG_SPACE;
  }

  /** Number of observations */
  get observationCount(): number {
    return this.X.length;
  }

  /** Observation inputs (snapshot accessor for persistence). */
  get observationXs(): readonly Float64Array[] {
    return this.X;
  }

  /** Observation targets (snapshot accessor for persistence). */
  get observationYs(): Float64Array {
    return this.y;
  }

  /** Kernel length-scale hyperparameter (scalar or per-dimension array). */
  get lengthScale(): number | readonly number[] {
    return this.options.lengthScale;
  }

  /** Kernel signal variance (amplitude σ²). */
  get signalVariance(): number {
    return this.options.signalVariance;
  }

  /** Observation noise variance σₙ². */
  get noiseVariance(): number {
    return this.options.noiseVariance;
  }

  /** Add a single observation and update posterior */
  addObservation(x: Float64Array, y: number): void {
    // Validate BEFORE mutating X/y. A non-finite target would make alpha = K^-1 y non-finite and
    // poison every predict() with NaN, with no error anywhere — the Cholesky retry guards matrix
    // definiteness but never value finiteness.
    if (!Number.isFinite(y)) {
      throw new Error('GaussianProcess: observation target must be finite');
    }
    if (x.length !== this.dim || !Array.from(x).every(Number.isFinite)) {
      throw new Error('GaussianProcess: observation input must be finite and match the dimension');
    }
    this.X.push(new Float64Array(x));
    const newY = new Float64Array(this.y.length + 1);
    newY.set(this.y, 0);
    newY[this.y.length] = y;
    this.y = newY;
    this.recomputeCholesky();
  }

  /** Add multiple observations at once */
  addObservations(xs: readonly Float64Array[], ys: readonly number[]): void {
    if (xs.length !== ys.length) {
      throw new Error('GaussianProcess: xs and ys must have the same length');
    }
    // Validate the whole batch before mutating so a bad observation cannot leave the model half-updated.
    for (let i = 0; i < xs.length; i++) {
      if (!Number.isFinite(ys[i]!)) {
        throw new Error('GaussianProcess: observation target must be finite');
      }
      if (xs[i]!.length !== this.dim || !Array.from(xs[i]!).every(Number.isFinite)) {
        throw new Error(
          'GaussianProcess: observation input must be finite and match the dimension',
        );
      }
    }
    for (let i = 0; i < xs.length; i++) {
      this.X.push(new Float64Array(xs[i]!));
    }
    const newY = new Float64Array(this.y.length + ys.length);
    newY.set(this.y, 0);
    for (let i = 0; i < ys.length; i++) newY[this.y.length + i] = ys[i]!;
    this.y = newY;
    this.recomputeCholesky();
  }

  /** Predict posterior at test point x* */
  predict(xStar: Float64Array): GPPrediction {
    // addObservation validates its inputs, but predict() previously did not. A non-finite or
    // wrong-dimension x* made computeKernel() read `x2[i] === undefined` past the vector end,
    // propagating NaN into mean/variance/std; acquireUCB() then ranked candidates by NaN.
    // Validate at the boundary so a malformed query fails loud instead of silently poisoning the
    // posterior. This is the same finite/dimension contract addObservation enforces.
    if (xStar.length !== this.dim || !Array.from(xStar).every(Number.isFinite)) {
      throw new Error('GaussianProcess: prediction input must be finite and match the dimension');
    }
    if (this.X.length === 0) {
      return {
        mean: 0.6, // Optimistic prior for RCA accuracy
        variance: this.options.signalVariance + this.options.noiseVariance,
        std: Math.sqrt(this.options.signalVariance + this.options.noiseVariance),
      };
    }

    const kStar = this.computeKStar(xStar);
    const kStarStar = this.computeKernel(xStar, xStar);

    // μ* = k*^T · α
    let mean = 0;
    for (let i = 0; i < kStar.length; i++) {
      mean += kStar[i]! * this.alpha![i]!;
    }

    // v = L^{-1} · k*
    const v = this.solveL(kStar);
    let ktV = 0;
    for (let i = 0; i < v.length; i++) ktV += v[i]! * v[i]!;

    const variance = Math.max(1e-12, kStarStar - ktV);

    return {
      mean,
      variance,
      std: Math.sqrt(variance),
    };
  }

  /** UCB acquisition: argmax [μ(x) + β · σ(x)] */
  acquireUCB(
    candidates: readonly Float64Array[],
    beta = 2.0,
  ): { readonly index: number; readonly value: number; readonly point: Float64Array } {
    if (candidates.length === 0) throw new Error('No candidates provided');

    let bestIdx = 0;
    let bestValue = -Infinity;
    let bestPoint = candidates[0]!;

    for (let i = 0; i < candidates.length; i++) {
      const pred = this.predict(candidates[i]!);
      const ucb = pred.mean + beta * pred.std;
      if (ucb > bestValue) {
        bestValue = ucb;
        bestIdx = i;
        bestPoint = candidates[i]!;
      }
    }

    return { index: bestIdx, value: bestValue, point: bestPoint };
  }

  /** Maximum posterior mean across all observations */
  get bestObservation(): { readonly mean: number; readonly idx: number } {
    if (this.X.length === 0) return { mean: 0, idx: -1 };
    let bestMean = -Infinity;
    let bestIdx = 0;
    for (let i = 0; i < this.X.length; i++) {
      const pred = this.predict(this.X[i]!);
      if (pred.mean > bestMean) {
        bestMean = pred.mean;
        bestIdx = i;
      }
    }
    return { mean: bestMean, idx: bestIdx };
  }

  /** Log marginal likelihood for hyperparameter optimization */
  logMarginalLikelihood(): number {
    if (this.X.length === 0) return 0;
    const n = this.X.length;
    const logDet = 2 * this.logDiagL();
    const ytAlpha = this.dotProduct(this.y, this.alpha!);
    return -0.5 * (ytAlpha + logDet + n * Math.log(2 * Math.PI));
  }

  /** Compute kernel vector between all training points and x* */
  private computeKStar(xStar: Float64Array): Float64Array {
    const result = new Float64Array(this.X.length);
    for (let i = 0; i < this.X.length; i++) {
      result[i] = this.computeKernel(this.X[i]!, xStar);
    }
    return result;
  }

  /** RBF kernel: σ² · exp(-||x - x'||² / (2ℓ²)) */
  private computeKernel(x1: Float64Array, x2: Float64Array): number {
    const sig = this.options.signalVariance;
    const scales = this.options.lengthScale;
    const scaleArr = typeof scales === 'number' ? new Float64Array(this.dim).fill(scales) : scales;

    let sqDist = 0;
    for (let i = 0; i < this.dim; i++) {
      // `scaleArr` is already normalized to an array above, so the scalar
      // branch is unreachable here — index it directly.
      const diff = (x1[i]! - x2[i]!) / scaleArr[i]!;
      sqDist += diff * diff;
    }

    return sig * Math.exp(-0.5 * sqDist);
  }

  /** Recompute Cholesky factor L and α = L^{-T}L^{-1}y */
  private recomputeCholesky(): void {
    const n = this.X.length;
    if (n === 0) {
      this.L = null;
      this.alpha = null;
      return;
    }

    // Build kernel matrix K + σₙ²I
    const kn = n * n;
    const K = new Float64Array(kn);
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        let kij = this.computeKernel(this.X[i]!, this.X[j]!);
        if (i === j) kij += this.options.noiseVariance;
        K[i * n + j] = kij;
        K[j * n + i] = kij; // Symmetric
      }
    }

    // A non-finite kernel entry (e.g. lengthScale=0 gives (x-x)/0 = NaN on the diagonal) makes
    // Cholesky's `diag <= 0` test false for NaN, so `sqrt(NaN)` is stored as if it succeeded and
    // every downstream solve returns NaN. Reject it here rather than at predict().
    for (let i = 0; i < kn; i++) {
      if (!Number.isFinite(K[i]!)) {
        throw new Error('GaussianProcess: kernel matrix contains non-finite values');
      }
    }

    // Cholesky decomposition K = L·L^T (in-place, lower triangular). A failed decomposition must
    // never be consumed: half the factor is left uninitialised and alpha/variance become garbage.
    // Retry with growing jitter and refuse to proceed if no factor can be obtained.
    this.L = new Float64Array(kn);
    let jitter = 0;
    let success = false;
    for (let attempt = 0; attempt < 8 && !success; attempt++) {
      if (attempt > 0) jitter = attempt === 1 ? 1e-6 : jitter * 10;
      this.L.set(K);
      if (jitter > 0) {
        for (let i = 0; i < n; i++) this.L[i * n + i]! += jitter;
      }
      success = this.choleskyInPlace(this.L, n);
    }
    if (!success) {
      throw new Error('GaussianProcess: Cholesky decomposition failed after jitter retries');
    }

    // Solve α = L^{-T} · (L^{-1} · y) = K^{-1} · y. Both triangular solves are
    // required: solveL gives L^{-1} y, solveLT then applies L^{-T}. Dropping the
    // backward solve feeds the wrong vector into the posterior mean and the
    // marginal likelihood (a previous revision regression).
    this.alpha = this.solveLT(this.solveL(this.y));
  }

  /** Cholesky decomposition (lower triangular, in-place) */
  private choleskyInPlace(A: Float64Array, n: number): boolean {
    for (let j = 0; j < n; j++) {
      let s = 0;
      for (let k = 0; k < j; k++) {
        s += A[j * n + k]! * A[j * n + k]!;
      }
      const diag = A[j * n + j]! - s;
      if (diag <= 0) return false;
      A[j * n + j] = Math.sqrt(diag);

      for (let i = j + 1; i < n; i++) {
        let sij = 0;
        for (let k = 0; k < j; k++) {
          sij += A[i * n + k]! * A[j * n + k]!;
        }
        A[i * n + j] = (A[i * n + j]! - sij) / A[j * n + j]!;
      }
    }
    return true;
  }

  /**
   * Solve L · x = b by forward substitution — returns L^{-1} · b only.
   *
   * The variance path uses this directly: v = L^{-1} k*, and v^T v = k*^T K^{-1} k*.
   * The posterior mean needs the ADDITIONAL L^{-T} solve in {@link solveLT}; this
   * method deliberately does not do it (its old comment claimed it did, which is
   * the wording that hid the iteration-411 bug).
   */
  private solveL(b: Float64Array): Float64Array {
    const n = this.X.length;
    const L = this.L!;
    const result = new Float64Array(n);

    // Forward: L · x = b
    for (let i = 0; i < n; i++) {
      let sum = b[i]!;
      for (let j = 0; j < i; j++) {
        sum -= L[i * n + j]! * result[j]!;
      }
      result[i] = sum / L[i * n + i]!;
    }

    return result;
  }

  /**
   * Solve L^T · x = b by backward substitution — returns L^{-T} · b.
   *
   * L is lower triangular, so L^T is upper triangular. Row i of L^T is column i
   * of L: (L^T)[i,j] = L[j,i], and the diagonal is L[i,i]. Composed with
   * {@link solveL}, this gives alpha = L^{-T} L^{-1} y = K^{-1} y, as the module
   * header specifies.
   */
  private solveLT(b: Float64Array): Float64Array {
    const n = this.X.length;
    const L = this.L!;
    const result = new Float64Array(n);

    // Backward: L^T · x = b
    for (let i = n - 1; i >= 0; i--) {
      let sum = b[i]!;
      for (let j = i + 1; j < n; j++) {
        sum -= L[j * n + i]! * result[j]!;
      }
      result[i] = sum / L[i * n + i]!;
    }

    return result;
  }

  /** Log-diagonal of L for marginal likelihood computation */
  private logDiagL(): number {
    const L = this.L!;
    const n = this.X.length;
    let sumLog = 0;
    for (let i = 0; i < n; i++) {
      sumLog += Math.log(L[i * n + i]!);
    }
    return sumLog;
  }

  /** Dot product of two vectors */
  private dotProduct(a: Float64Array, b: Float64Array): number {
    let sum = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) sum += a[i]! * b[i]!;
    return sum;
  }
}
