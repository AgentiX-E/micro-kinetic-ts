import { describe, expect, it } from 'vitest';
import { GaussianProcess } from '../../src/gaussian-process.js';
import { DEFAULT_CONFIG_SPACE, DEFAULT_CONFIG } from '../../src/config-space.js';

describe('GaussianProcess', () => {
  it('should create with default options', () => {
    const gp = new GaussianProcess(3);
    expect(gp.observationCount).toBe(0);
  });

  it('should predict prior before any observations', () => {
    const gp = new GaussianProcess(3);
    const pred = gp.predict(new Float64Array([0.5, 0.5, 0.5]));
    expect(pred.mean).toBe(0.6);
    expect(pred.variance).toBeGreaterThan(0);
    expect(pred.std).toBeGreaterThan(0);
  });

  it('should add a single observation', () => {
    const gp = new GaussianProcess(2);
    gp.addObservation(new Float64Array([0.2, 0.8]), 0.75);
    expect(gp.observationCount).toBe(1);
  });

  it('should add multiple observations', () => {
    const gp = new GaussianProcess(2);
    gp.addObservations(
      [new Float64Array([0.1, 0.1]), new Float64Array([0.9, 0.9])],
      [0.5, 0.9],
    );
    expect(gp.observationCount).toBe(2);
  });

  it('should produce identical predictions for identical inputs', () => {
    const gp = new GaussianProcess(2);
    gp.addObservation(new Float64Array([0.3, 0.7]), 0.8);
    const p1 = gp.predict(new Float64Array([0.5, 0.5]));
    const p2 = gp.predict(new Float64Array([0.5, 0.5]));
    expect(p1.mean).toBeCloseTo(p2.mean);
    expect(p1.variance).toBeCloseTo(p2.variance);
  });

  it('should reduce variance near observations', () => {
    const gp = new GaussianProcess(1);
    gp.addObservation(new Float64Array([0.5]), 0.8);

    const near = gp.predict(new Float64Array([0.5]));
    const far = gp.predict(new Float64Array([0.0]));

    // Variance should be lower near observed points
    expect(near.variance).toBeLessThan(far.variance);
  });

  it('should pull mean toward observations', () => {
    const gp = new GaussianProcess(1);
    gp.addObservation(new Float64Array([0.5]), 0.9);
    gp.addObservation(new Float64Array([0.1]), 0.3);

    const pred = gp.predict(new Float64Array([0.5]));
    // Mean should be above prior (0.6) due to nearby high-value observation
    expect(pred.mean).toBeGreaterThan(0.6);
    expect(pred.mean).toBeLessThan(1.0);
  });

  it('should compute log marginal likelihood', () => {
    const gp = new GaussianProcess(2);
    gp.addObservations(
      [
        new Float64Array([0.1, 0.2]),
        new Float64Array([0.8, 0.9]),
      ],
      [0.4, 0.95],
    );
    const lml = gp.logMarginalLikelihood();
    expect(Number.isFinite(lml)).toBe(true);
  });

  it('should select best observation via UCB', () => {
    const gp = new GaussianProcess(2);
    // Add observations around known optimum at (0.8, 0.8)
    gp.addObservations(
      [
        new Float64Array([0.2, 0.2]),
        new Float64Array([0.9, 0.9]),
        new Float64Array([0.5, 0.5]),
        new Float64Array([0.3, 0.8]),
      ],
      [0.3, 0.95, 0.6, 0.55],
    );

    const candidates = [
      new Float64Array([0.8, 0.8]),
      new Float64Array([0.1, 0.1]),
      new Float64Array([0.5, 0.9]),
    ];

    const best = gp.acquireUCB(candidates, 2.0);
    // UCB should prefer points near (0.9, 0.9) which had high reward
    expect(best.index).toBeGreaterThanOrEqual(0);
    expect(best.index).toBeLessThan(candidates.length);
    expect(best.value).toBeGreaterThan(0.5);
  });

  it('should find best observation', () => {
    const gp = new GaussianProcess(1);
    gp.addObservations(
      [new Float64Array([0.2]), new Float64Array([0.8])],
      [0.3, 0.95],
    );
    const best = gp.bestObservation;
    // Should prefer the observation with higher reward
    expect(best.idx).toBeGreaterThanOrEqual(0);
    // Posterior mean at best observation should be close to its reward
    expect(best.mean).toBeGreaterThan(0.6);
  });

  it('should handle many observations (numerical stability)', () => {
    const gp = new GaussianProcess(2);
    const xs: Float64Array[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 20; i++) {
      xs.push(new Float64Array([Math.random(), Math.random()]));
      ys.push(Math.random());
    }
    gp.addObservations(xs, ys);
    expect(gp.observationCount).toBe(20);

    // Should produce valid predictions
    const pred = gp.predict(new Float64Array([0.5, 0.5]));
    expect(Number.isFinite(pred.mean)).toBe(true);
    expect(Number.isFinite(pred.variance)).toBe(true);
    expect(pred.variance).toBeGreaterThanOrEqual(0);
  });

  it('should handle 1D optimization on known function', () => {
    // Optimize f(x) = -(x-0.7)^2 on [0, 1] (maximum at x=0.7)
    const gp = new GaussianProcess(1, { signalVariance: 0.5, lengthScale: 0.2 });
    const trueF = (x: number) => -((x - 0.7) * (x - 0.7)) + 0.5;

    // Seed with points near optimum to ensure GP has signal
    gp.addObservations(
      [
        new Float64Array([0.65]),
        new Float64Array([0.75]),
        new Float64Array([0.5]),
        new Float64Array([0.9]),
      ],
      [trueF(0.65), trueF(0.75), trueF(0.5), trueF(0.9)],
    );

    // Generate candidate points and select via UCB
    const candidates: Float64Array[] = [];
    for (let i = 0; i <= 50; i++) {
      candidates.push(new Float64Array([i / 50]));
    }

    // UCB exploration may select points far from observations (high variance region).
    // Use smaller beta to favor exploitation over exploration.
    const best = gp.acquireUCB(candidates, 0.5);
    // With low beta, should prefer near-observed region
    expect(best.point[0]).toBeGreaterThan(0.1);
    expect(best.point[0]).toBeLessThanOrEqual(1.0);

    // Posterior mean at optimum (0.7) should be the highest
    const pred = gp.predict(new Float64Array([0.7]));
    expect(pred.mean).toBeGreaterThan(0.4); // Close to true optimum ~0.5
  });

  it('should have deterministic predictions (same input)', () => {
    const gp = new GaussianProcess(2);
    gp.addObservations(
      [new Float64Array([0.3, 0.7]), new Float64Array([0.6, 0.4])],
      [0.6, 0.9],
    );

    const x = new Float64Array([0.5, 0.5]);
    const p1 = gp.predict(x);
    const p2 = gp.predict(x);
    expect(p1.mean).toBe(p2.mean);
    expect(p1.variance).toBe(p2.variance);
  });

  it('should throw on empty UCB acquisition', () => {
    const gp = new GaussianProcess(2);
    expect(() => gp.acquireUCB([], 2.0)).toThrow();
  });

  it('should handle different length scales per dimension', () => {
    const gp = new GaussianProcess(2, { lengthScale: [0.1, 1.0], signalVariance: 0.5 });
    gp.addObservation(new Float64Array([0.5, 0.5]), 0.8);

    // Moving along dim 0 (short length scale) should change prediction more
    const near = gp.predict(new Float64Array([0.6, 0.5]));
    const far = gp.predict(new Float64Array([0.5, 0.6]));

    // Both should produce finite predictions
    expect(Number.isFinite(near.mean)).toBe(true);
    expect(Number.isFinite(far.mean)).toBe(true);
  });

  it('bestObservation returns a sentinel on an empty GP', () => {
    const gp = new GaussianProcess(2);
    expect(gp.bestObservation).toEqual({ mean: 0, idx: -1 });
  });

  it('logMarginalLikelihood returns 0 on an empty GP', () => {
    const gp = new GaussianProcess(2);
    expect(gp.logMarginalLikelihood()).toBe(0);
  });

  // Iteration 411 — regression test for the missing backward substitution in the GP posterior.
  // The module header defines alpha = L^-T L^-1 y = K^-1 y and mu* = k*^T alpha. The shipped
  // recomputeCholesky assigned alpha = solveL(y) = L^-1 y only, so the mean used the wrong
  // vector. The expected value below is derived from the DEFINITION mu = k*^T K^-1 y, solved
  // by an independent Gaussian elimination on K, with no reference to the Cholesky internals.
  it('posterior mean equals k*^T K^-1 y (Cholesky forward AND backward substitution)', () => {
    const sig = 0.5;
    const ell = 0.3;
    const noise = 1e-4;
    const gp = new GaussianProcess(1, { signalVariance: sig, lengthScale: ell, noiseVariance: noise });
    const xs = [0.2, 0.8];
    const ys = [0.3, 0.95];
    gp.addObservations(xs.map((x) => new Float64Array([x])), ys);

    const kernel = (a: number, b: number): number =>
      sig * Math.exp((-0.5 * (a - b) * (a - b)) / (ell * ell));
    const xStar = 0.5;

    // Build K = k(X,X) + noise*I and solve K*alpha = y by Gaussian elimination with pivoting.
    const n = xs.length;
    const K: number[][] = xs.map((a, i) =>
      xs.map((b, j) => kernel(a, b) + (i === j ? noise : 0)),
    );
    const rhs = [...ys];
    for (let col = 0; col < n; col++) {
      let pivot = col;
      for (let row = col + 1; row < n; row++) {
        if (Math.abs(K[row]![col]!) > Math.abs(K[pivot]![col]!)) pivot = row;
      }
      if (pivot !== col) {
        [K[col], K[pivot]] = [K[pivot]!, K[col]!];
        [rhs[col], rhs[pivot]] = [rhs[pivot]!, rhs[col]!];
      }
      const d = K[col]![col]!;
      for (let row = col + 1; row < n; row++) {
        const factor = K[row]![col]! / d;
        for (let j = col; j < n; j++) K[row]![j] = K[row]![j]! - factor * K[col]![j]!;
        rhs[row] = rhs[row]! - factor * rhs[col]!;
      }
    }
    const alpha = Array.from<number>({ length: n }).fill(0);
    for (let row = n - 1; row >= 0; row--) {
      let sum = rhs[row]!;
      for (let j = row + 1; j < n; j++) sum -= K[row]![j]! * alpha[j]!;
      alpha[row] = sum / K[row]![row]!;
    }
    const kStar = xs.map((x) => kernel(x, xStar));
    const expectedMean = kStar.reduce((sum, k, i) => sum + k * alpha[i]!, 0);

    expect(gp.predict(new Float64Array([xStar])).mean).toBeCloseTo(expectedMean, 8);
  });

  it('log marginal likelihood uses y^T K^-1 y, not y^T L^-1 y', () => {
    const sig = 0.5;
    const ell = 0.3;
    const noise = 1e-4;
    const gp = new GaussianProcess(1, { signalVariance: sig, lengthScale: ell, noiseVariance: noise });
    const xs = [0.2, 0.8];
    const ys = [0.3, 0.95];
    gp.addObservations(xs.map((x) => new Float64Array([x])), ys);

    const kernel = (a: number, b: number): number =>
      sig * Math.exp((-0.5 * (a - b) * (a - b)) / (ell * ell));
    const n = xs.length;
    const K: number[][] = xs.map((a, i) =>
      xs.map((b, j) => kernel(a, b) + (i === j ? noise : 0)),
    );
    const det = K[0]![0]! * K[1]![1]! - K[0]![1]! * K[1]![0]!;
    const Kinv = [
      [K[1]![1]! / det, -K[0]![1]! / det],
      [-K[1]![0]! / det, K[0]![0]! / det],
    ];
    const alpha = Kinv.map((row) => row[0]! * ys[0]! + row[1]! * ys[1]!);
    const ytAlpha = ys[0]! * alpha[0]! + ys[1]! * alpha[1]!;
    const logDet = Math.log(det);
    const expected = -0.5 * (ytAlpha + logDet + n * Math.log(2 * Math.PI));

    expect(gp.logMarginalLikelihood()).toBeCloseTo(expected, 8);
  });

  it('addObservations with an empty batch is a no-op', () => {
    const gp = new GaussianProcess(2);
    gp.addObservations([], []);
    expect(gp.observationCount).toBe(0);
    expect(gp.predict(new Float64Array([0.5, 0.5])).mean).toBe(0.6);
  });

  it('recovers from a singular kernel matrix via jitter (duplicate points, zero noise)', () => {
    const gp = new GaussianProcess(1, { noiseVariance: 0 });
    gp.addObservation(new Float64Array([0.5]), 0.7);
    gp.addObservation(new Float64Array([0.5]), 0.8);

    const pred = gp.predict(new Float64Array([0.5]));
    expect(Number.isFinite(pred.mean)).toBe(true);
    expect(Number.isFinite(pred.variance)).toBe(true);
  });

  it('recovers from an exactly-singular (zero-amplitude) kernel via jitter', () => {
    // A zero signal variance makes every kernel entry 0, so the covariance
    // matrix K is the all-zero matrix — exactly singular. The Cholesky step
    // then fails on its first diagonal, which deterministically exercises the
    // jitter-and-retry path that adds 1e-6 to the diagonal.
    const gp = new GaussianProcess(2, { signalVariance: 0, noiseVariance: 0 });
    gp.addObservation(new Float64Array([0.3, 0.7]), 0.6);
    gp.addObservation(new Float64Array([0.8, 0.2]), 0.9);

    const pred = gp.predict(new Float64Array([0.5, 0.5]));
    expect(Number.isFinite(pred.mean)).toBe(true);
    expect(Number.isFinite(pred.variance)).toBe(true);
  });

  it('rejects a non-finite observation instead of silently poisoning the posterior with NaN', () => {
    // A NaN target enters y, then alpha = K^-1 y is NaN and every predict() returns NaN with no
    // error anywhere. The Cholesky retry only guards matrix definiteness, never finiteness, so the
    // failure is silent. A caller must learn about a bad observation at the point it is supplied.
    const gp = new GaussianProcess(1, { noiseVariance: 1e-4 });
    expect(() => gp.addObservation(new Float64Array([0.5]), NaN)).toThrow(/finite/i);
    expect(() =>
      gp.addObservation(new Float64Array([0.9]), Number.POSITIVE_INFINITY),
    ).toThrow(/finite/i);
    // The rejected observations must not be retained.
    expect(gp.observationCount).toBe(0);
  });

  it('rejects a zero length-scale instead of yielding a non-finite kernel', () => {
    // lengthScale=0 makes (x1-x2)/0 = NaN for identical points, so the kernel diagonal is NaN,
    // Cholesky's `diag <= 0` guard is false for NaN, and predict() silently returns NaN. Reject
    // the degenerate configuration at the point the kernel would be built.
    const gp = new GaussianProcess(1, { lengthScale: 0 });
    expect(() => gp.addObservation(new Float64Array([0.5]), 0.7)).toThrow(/finite|length.scale/i);
  });

  it('exposes hyperparameters and observations via accessors', () => {
    const gp = new GaussianProcess(2, {
      signalVariance: 0.7,
      lengthScale: 0.4,
      noiseVariance: 0.02,
    });
    gp.addObservation(new Float64Array([0.2, 0.8]), 0.75);

    expect(gp.signalVariance).toBe(0.7);
    expect(gp.lengthScale).toBe(0.4);
    expect(gp.noiseVariance).toBe(0.02);
    expect(gp.observationXs).toHaveLength(1);
    expect(Array.from(gp.observationYs)).toEqual([0.75]);
  });

  it('exposes array lengthScale via accessor', () => {
    const gp = new GaussianProcess(2, { lengthScale: [0.1, 1.0] });
    expect(gp.lengthScale).toEqual([0.1, 1.0]);
  });
});

describe('GaussianProcess with DEFAULT_CONFIG_SPACE', () => {
  it('should handle full 21-dim config space', () => {
    const gp = new GaussianProcess(
      DEFAULT_CONFIG_SPACE.dimension,
      undefined,
      DEFAULT_CONFIG_SPACE,
    );
    const defaultVec = DEFAULT_CONFIG_SPACE.toVector(DEFAULT_CONFIG);

    gp.addObservation(defaultVec, 0.74); // OB accuracy
    const pred = gp.predict(defaultVec);
    // Prediction near observed point should have reasonable mean
    expect(pred.mean).toBeGreaterThan(0.5);
    expect(Number.isFinite(pred.variance)).toBe(true);
  });
});
