/**
 * UbiqueLinearAlgebra — ILinearAlgebra implementation backed by ubique.
 *
 * Linear algebra operations offered by the provider contract:
 * LU decomposition, matrix inverse, determinant and linear-system solve.
 * Ubique compiles Rust's nalgebra to WebAssembly.
 *
 * @module math/ubique-provider
 */

import * as ubique from 'ubique';
import {
  type ILinearAlgebra,
  type LUResult,
  invariant,
  invariantPositiveInt,
} from '../../core/index.js';

/**
 * Ubique uses `number[][]` for matrices (JS arrays) and `number[]` for vectors.
 */

/**
 * Convert a Flattened Float64Array (column-major) to a number[][] matrix
 * in row-major format expected by ubique.
 *
 * @param data - Flattened column-major Float64Array
 * @param n - Matrix dimension (square: n×n)
 * @returns Row-major number[][] matrix
 * @internal
 */
function flatToMatrix(data: Float64Array, n: number): number[][] {
  const matrix: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row: number[] = [];
    for (let j = 0; j < n; j++) {
      // Column-major: element (i, j) is at position j*n + i
      // But wait, ubique uses row-major: element (i, j) is at position i*n + j
      row.push(data[j * n + i]!);
    }
    matrix.push(row);
  }
  return matrix;
}

/**
 * Convert a number[][] matrix to a flattened Float64Array in column-major order.
 *
 * @param matrix - Row-major number[][] matrix
 * @param n - Matrix dimension
 * @returns Flattened column-major Float64Array
 * @internal
 */
function matrixToFlat(matrix: number[][], n: number): Float64Array {
  const result = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const row = matrix[i]!;
    for (let j = 0; j < n; j++) {
      // Column-major: element (i, j) → position j*n + i
      result[j * n + i] = row[j]!;
    }
  }
  return result;
}

/**
 * Convert a number[] vector to Float64Array.
 *
 * @internal
 */
function vecToFlat(vec: number[]): Float64Array {
  return new Float64Array(vec);
}

/**
 * Extract the pivot array from ubique's lu output.
 * ubique.lu() returns { LU, L, U, P, S } where P is number[].
 *
 * @internal
 */
function extractPivotIndices(pivotArray: number[]): Int32Array {
  return new Int32Array(pivotArray);
}

/**
 * UbiqueLinearAlgebra — implements ILinearAlgebra using ubique.
 *
 * Provides LU decomposition, linear system solver, matrix inverse,
 * and determinant computation powered by Rust/WASM via nalgebra.
 *
 * @example
 * ```typescript
 * const alg = new UbiqueLinearAlgebra();
 * const x = alg.solve(A, b, 3);
 * const detA = alg.det(A, 3);
 * ```
 */
export class UbiqueLinearAlgebra implements ILinearAlgebra {
  /**
   * Solve linear system Ax = b.
   *
   * Uses LU factorization with row pivoting via ubique's linsolve.
   *
   * **Invariant:** A must be square (n×n), non-singular.
   *
   * @param A - Flattened n×n matrix (column-major)
   * @param b - Right-hand side vector, length n
   * @param n - System dimension
   * @returns Solution vector x, length n
   */
  solve(A: Float64Array, b: Float64Array, n: number): Float64Array {
    invariantPositiveInt(n, 'n');
    invariant(A.length === n * n, `A length ${A.length} must equal n*n = ${n * n}`);
    invariant(b.length === n, `b length ${b.length} must equal n = ${n}`);

    const AMatrix = flatToMatrix(A, n);
    const bArray = Array.from(b);

    const solution = ubique.linsolve(AMatrix, bArray);

    if (Array.isArray(solution[0])) {
      // Matrix result, extract first column
      const firstCol: number[] = (solution as number[][]).map((row) => row[0]!);
      return vecToFlat(firstCol);
    }
    return vecToFlat(solution as number[]);
  }

  /**
   * LU decomposition with partial pivoting.
   *
   *   PA = LU
   *
   * where L is unit lower triangular, U is upper triangular,
   * and P is a permutation matrix.
   *
   * Uses ubique's `lu` function with Doolittle algorithm.
   *
   * @param matrix - Flattened n×n matrix (column-major)
   * @param n - Matrix dimension
   * @returns LU decomposition { l, u, p }
   */
  lu(matrix: Float64Array, n: number): LUResult {
    invariantPositiveInt(n, 'n');
    invariant(matrix.length === n * n, `matrix length ${matrix.length} must equal n*n = ${n * n}`);

    const ubMatrix = flatToMatrix(matrix, n);
    const result = ubique.lu(ubMatrix);

    // ubique returns row-major matrices L, U
    // We convert back to column-major
    return {
      l: matrixToFlat(result.L, n),
      u: matrixToFlat(result.U, n),
      p: extractPivotIndices(result.P),
    };
  }

  /**
   * Matrix inverse.
   *
   * Computes A⁻¹ using ubique's `inv`.
   *
   * **Invariant:** A must be square and non-singular.
   *
   * @param matrix - Flattened n×n matrix (column-major)
   * @param n - Matrix dimension
   * @returns Flattened n×n inverse matrix (column-major)
   */
  inverse(matrix: Float64Array, n: number): Float64Array {
    invariantPositiveInt(n, 'n');
    invariant(matrix.length === n * n, `matrix length ${matrix.length} must equal n*n = ${n * n}`);

    const ubMatrix = flatToMatrix(matrix, n);
    const invMatrix = ubique.inv(ubMatrix);
    return matrixToFlat(invMatrix, n);
  }

  /**
   * Matrix determinant.
   *
   * Computes det(A) using ubique's `det` (LU-based).
   *
   * **Invariant:** A must be square.
   *
   * @param matrix - Flattened n×n matrix (column-major)
   * @param n - Matrix dimension
   * @returns Determinant value
   */
  det(matrix: Float64Array, n: number): number {
    invariantPositiveInt(n, 'n');
    invariant(matrix.length === n * n, `matrix length ${matrix.length} must equal n*n = ${n * n}`);

    const ubMatrix = flatToMatrix(matrix, n);
    return ubique.det(ubMatrix);
  }
}
