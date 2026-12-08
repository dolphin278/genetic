import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { symmetric } from "../internal/Eigen.ts";

/** Eigenvalues and eigenvectors (columns) of the row-major symmetric `a`. */
function decompose(
  a: readonly number[],
  n: number,
): { values: Float64Array; vectors: Float64Array } {
  const vectors = Float64Array.from(a);
  const values = new Float64Array(n);
  symmetric(vectors, values, new Float64Array(n), n);
  return { values, vectors };
}

/** Largest entry of |V diag(values) V^T - a| and of |V^T V - I|. */
function errors(a: readonly number[], n: number): [number, number] {
  const { values, vectors: v } = decompose(a, n);
  let rebuild = 0;
  let orthogonal = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let x = 0;
      let y = 0;
      for (let k = 0; k < n; k++) {
        x += v[i * n + k]! * values[k]! * v[j * n + k]!;
        y += v[k * n + i]! * v[k * n + j]!;
      }
      rebuild = Math.max(rebuild, Math.abs(x - a[i * n + j]!));
      orthogonal = Math.max(orthogonal, Math.abs(y - (i === j ? 1 : 0)));
    }
  }
  return [rebuild, orthogonal];
}

function sorted(values: Float64Array): number[] {
  return Array.from(values).sort((a, b) => a - b);
}

function close(actual: number[], expected: number[], tolerance: number): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i]! - expected[i]!) <= tolerance, `${actual} vs ${expected}`);
  }
}

describe("Eigen.symmetric", () => {
  it("returns the eigenvalues 1, 3 of [[2,1],[1,2]] with orthonormal columns (catches vectors returned as rows)", () => {
    const { values, vectors } = decompose([2, 1, 1, 2], 2);
    close(sorted(values), [1, 3], 1e-15);
    for (let j = 0; j < 2; j++) {
      // A·v = lambda·v, column j.
      const x = vectors[j]!;
      const y = vectors[2 + j]!;
      assert.ok(Math.abs(2 * x + y - values[j]! * x) < 1e-15);
      assert.ok(Math.abs(x + 2 * y - values[j]! * y) < 1e-15);
    }
  });

  it("handles a 1x1 matrix (catches an index below zero in the reduction)", () => {
    const { values, vectors } = decompose([7], 1);
    assert.deepEqual([values[0], vectors[0]], [7, 1]);
  });

  it("matches the closed form 2 - 2cos(k pi / (n+1)) of the second-difference matrix (catches a wrong shift in QL)", () => {
    const n = 8;
    const a: number[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) a.push(i === j ? 2 : Math.abs(i - j) === 1 ? -1 : 0);
    }
    const expected = Array.from(
      { length: n },
      (_, k) => 2 - 2 * Math.cos(((k + 1) * Math.PI) / (n + 1)),
    );
    close(sorted(decompose(a, n).values), expected, 1e-13);
    const [rebuild, orthogonal] = errors(a, n);
    assert.ok(rebuild < 1e-13 && orthogonal < 1e-13, `${rebuild} ${orthogonal}`);
  });

  it("handles zero rows and repeated eigenvalues (catches a division by a zero Householder scale)", () => {
    for (const a of [
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [2, 0, 0, 0, 0, 0, 0, 0, 5],
      [1, 1, 1, 1, 1, 1, 1, 1, 1],
    ]) {
      const [rebuild, orthogonal] = errors(a, 3);
      assert.ok(rebuild < 1e-14 && orthogonal < 1e-14, `${a}: ${rebuild} ${orthogonal}`);
    }
  });

  it("works at entries near 1e200 and 1e-200 (catches a product of two entries overflowing or underflowing)", () => {
    for (const scale of [1e200, 1e-200]) {
      const a = [2, 1, 0, 1, 2, 1, 0, 1, 2].map((x) => x * scale);
      const expected = [2 - Math.SQRT2, 2, 2 + Math.SQRT2];
      close(
        sorted(decompose(a, 3).values).map((x) => x / scale),
        expected,
        1e-14,
      );
    }
  });

  it("returns for a matrix holding NaN or Infinity (catches an unbounded QL loop)", () => {
    for (const bad of [NaN, Infinity]) {
      const { values } = decompose([1, bad, 0, bad, 1, 2, 0, 2, 1], 3);
      assert.equal(values.length, 3);
    }
  });
});
