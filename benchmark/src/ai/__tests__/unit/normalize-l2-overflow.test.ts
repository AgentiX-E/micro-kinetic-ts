/**
 * A previous revision: `normalizeL2` guards each component with Number.isFinite, but the squared
 * accumulator `sumSquares += val*val` can still overflow to Infinity for large-but-finite
 * components (e.g. 1e200). Then norm=Infinity and every val/norm is 0, emitting a zero
 * vector that silently zeroes downstream cosine similarity. The correct unit vector is
 * obtained by scaling by the max absolute component before summing squares. Mock-free.
 */

import { describe, expect, it } from 'vitest';
import { normalizeL2 } from '../../utils/similarity.js';

describe('normalizeL2 - large finite components', () => {
  it('normalizes large finite components without collapsing to zero', () => {
    const out = normalizeL2([1e200, 1e200]);
    expect(Array.from(out)[0]).toBeCloseTo(Math.SQRT1_2);
    expect(Array.from(out)[1]).toBeCloseTo(Math.SQRT1_2);
  });

  it('preserves direction when components differ in magnitude', () => {
    const out = normalizeL2([3e200, 4e200]);
    expect(Array.from(out)[0]).toBeCloseTo(0.6);
    expect(Array.from(out)[1]).toBeCloseTo(0.8);
  });

  it('every output component is finite for large finite input', () => {
    const out = normalizeL2([1e150, -2e150, 3e150]);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
  });

  it('rejects non-finite components (a previous revision contract intact)', () => {
    expect(() => normalizeL2([Number.POSITIVE_INFINITY, 1])).toThrow(/finite/i);
    expect(() => normalizeL2([1, Number.NaN])).toThrow(/finite/i);
  });

  it('preserves ordinary and zero-vector behavior (no regression)', () => {
    expect(Array.from(normalizeL2([3, 4]))).toEqual([0.6000000238418579, 0.800000011920929]);
    expect(Array.from(normalizeL2([0, 0]))).toEqual([0, 0]);
  });
});
