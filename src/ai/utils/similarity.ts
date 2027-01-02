/**
 * Cosine similarity between two numeric vectors.
 *
 * Assumes both vectors are L2-normalized (unit length).
 * Under this assumption, cosine similarity equals dot product.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns Cosine similarity in [0, 1] (clamped for float precision).
 */
export function cosineSimilarity(
  a: readonly number[] | Float32Array,
  b: readonly number[] | Float32Array,
): number {
  const len = Math.min(a.length, b.length);
  let dotProduct = 0;
  for (let i = 0; i < len; i++) {
    // Dense-array contract: both inputs are plain `number[]` or `Float32Array`,
    // so every index in `[0, len)` holds a defined value.
    dotProduct += a[i]! * b[i]!;
  }
  // Clamp to [0, 1] to handle float precision edge cases
  return Math.max(0, Math.min(1, dotProduct));
}

/**
 * Cosine distance = 1 - cosine similarity.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns Cosine distance in [0, 1].
 */
export function cosineDistance(
  a: readonly number[] | Float32Array,
  b: readonly number[] | Float32Array,
): number {
  return 1 - cosineSimilarity(a, b);
}

/**
 * Jaccard similarity between two sets represented as arrays.
 *
 * J(A, B) = |A ∩ B| / |A ∪ B|
 *
 * @param a - First set elements.
 * @param b - Second set elements.
 * @returns Jaccard similarity in [0, 1].
 */
export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  // Union is always ≥ 1 here: the early return above handles the both-empty
  // case, so at least one set is non-empty and `intersection ≤ min(sizeA, sizeB)`.
  return intersection / union;
}

/**
 * L2-normalize a vector in-place.
 *
 * After normalization, the vector has unit length:
 *   sqrt(Σ v[i]²) = 1
 *
 * Returns a new Float32Array (does not mutate input).
 *
 * @param vec - Input vector (a dense `number[]` or `Float32Array`).
 * @returns L2-normalized vector (new allocation).
 */
export function normalizeL2(vec: readonly number[] | Float32Array): Float32Array {
  const len = vec.length;
  // Two-pass scaled sum: find the largest absolute component first, then divide
  // by it before squaring. A naive `sumSquares += val*val` overflows to Infinity
  // for large-but-finite components (e.g. 1e200 => 1e400), making norm=Infinity
  // and every normalized component 0 -- a silent zero vector that zeroes all
  // downstream cosine similarity. A previous revision.
  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    // Dense-array contract: `vec` is a plain `number[]` or `Float32Array`.
    const val = vec[i]!;
    // A single non-finite component poisons the whole vector: `sumSquares` becomes Infinity,
    // `norm` becomes Infinity, and every `val / norm` is then NaN (or 0). `ApiEmbeddingProvider`
    // normalizes by default and its response parser checks only length/dimension, so such a
    // vector reached semantic alignment as a NaN confidence that no threshold could resolve.
    // Refuse the corrupt input at the boundary rather than emit a plausible-looking zero
    // vector. Every legitimate embedding is finite. A previous revision.
    if (!Number.isFinite(val)) {
      throw new Error(`normalizeL2: component ${i} is not finite (${String(val)})`);
    }
    const abs = Math.abs(val);
    if (abs > maxAbs) maxAbs = abs;
  }
  const result = new Float32Array(len);
  if (maxAbs === 0) {
    return result; // zero vector → return zeros
  }
  let scaledSumSquares = 0;
  for (let i = 0; i < len; i++) {
    const scaled = vec[i]! / maxAbs; // in [-1, 1], squares cannot overflow
    scaledSumSquares += scaled * scaled;
  }
  const scaledNorm = Math.sqrt(scaledSumSquares); // in [1, sqrt(len)]
  for (let i = 0; i < len; i++) {
    result[i] = vec[i]! / maxAbs / scaledNorm;
  }
  return result;
}
