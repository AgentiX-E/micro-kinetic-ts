import { describe, expect, it } from 'vitest';
import { discretizeToBins } from '../../../src/stoss/independence-checker.js';

/**
 * Boundary regression for the STOSS decomposition-error discretizer.
 *
 * `discretizeToBins` used `Math.min(...data)` / `Math.max(...data)`. Spreading a
 * `Float64Array` with more than ~125k entries into Math.min/Max overflows the V8
 * argument stack (RangeError). The function is reached from the public
 * `IndependenceChecker.testIndependence()`, which `Denoiser.denoise()` calls in
 * production; a single high-frequency window can hold that many alerts.
 *
 * Testing the extracted pure function keeps the boundary check O(n) and free of
 * the unrelated O(n²) Hoeffding-D statistic, which would otherwise dominate a
 * 130k-element case. No mocks: a real typed array drives the real function.
 */
describe('discretizeToBins large-input boundary', () => {
  it('does not overflow the argument stack on >125k values and bins correctly', () => {
    const n = 130_000;
    const data = new Float64Array(n);
    for (let i = 0; i < n; i++) data[i] = (i % 1000) / 1000;
    const bins = 16;

    let binned!: Int32Array;
    expect(() => {
      binned = discretizeToBins(data, bins);
    }).not.toThrow();

    expect(binned).toBeInstanceOf(Int32Array);
    expect(binned.length).toBe(n);
    // Every index lands in [0, bins-1]; the array is a true discretizer, not a stub.
    let sawZero = false;
    let sawTop = false;
    for (let i = 0; i < n; i++) {
      const b = binned[i]!;
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(bins);
      if (b === 0) sawZero = true;
      if (b === bins - 1) sawTop = true;
    }
    expect(sawZero).toBe(true);
    expect(sawTop).toBe(true);
  });

  it('keeps Math.min/Math.max empty-array semantics via the range guard', () => {
    const empty = discretizeToBins(new Float64Array(0), 4);
    expect(empty.length).toBe(0);
  });
});
