/**
 * Unit tests for the dependency-free vector similarity utilities.
 *
 * A previous revision: `normalizeL2` had no finiteness guard. A single non-finite component
 * poisoned the squared sum to Infinity, and every output component then became either
 * NaN (Infinity/Infinity) or 0. `ApiEmbeddingProvider` applies this normalizer by default
 * and its response parser checks only length/dimension, so a corrupt provider vector
 * reached semantic alignment as a NaN confidence. The honest behaviour is to refuse a
 * non-finite input rather than emit a plausible-looking zero vector.
 */
import { describe, expect, it } from 'vitest';

import { cosineSimilarity, normalizeL2 } from '../../utils/similarity.js';

describe('normalizeL2', () => {
  it('normalizes an ordinary finite vector to unit length', () => {
    const out = normalizeL2([3, 4]);
    // Float32Array storage limits precision to ~7 significant decimal digits.
    expect(out[0]).toBeCloseTo(0.6, 6);
    expect(out[1]).toBeCloseTo(0.8, 6);
  });

  it('returns zeros for the zero vector', () => {
    expect(Array.from(normalizeL2([0, 0]))).toEqual([0, 0]);
  });

  it('refuses a non-finite component instead of emitting NaN', () => {
    expect(() => normalizeL2([Number.POSITIVE_INFINITY, 1])).toThrow(/finite/i);
    expect(() => normalizeL2([1, Number.NaN])).toThrow(/finite/i);
  });
});

describe('cosineSimilarity', () => {
  it('scores two equal-length unit vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });
});
