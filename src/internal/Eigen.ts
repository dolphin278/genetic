/**
 * Eigen — eigenvalues and eigenvectors of a real symmetric matrix, the same bits on every runtime.
 *
 * When to use: `CMAES` factorises its covariance matrix with it. Any code on
 * a seeded trajectory that needs a symmetric eigendecomposition.
 *
 * Internal design: Householder tridiagonalisation followed by the implicit
 * QL iteration (JAMA `tred2`/`tql2`), in place on a row-major n×n
 * `Float64Array`. Only `+ - * /`, `Math.sqrt`, `Math.abs` and `Math.max`,
 * all exact or correctly rounded, and a local hypot, so no runtime's libm
 * enters the result.
 *
 * Design tradeoffs: works from about 1e-200 to 1e200 (entries whose squares
 * overflow included); eigenvalues are not sorted (the caller needs only the
 * extremes). At most 60 QL steps per eigenvalue, so a matrix holding NaN or
 * ±Infinity returns (with meaningless values) instead of looping. No blocking
 * or SIMD: O(n³) is fine for the n <= 1000 the caller allows.
 *
 * Prior art: JAMA `EigenvalueDecomposition` (public domain, NIST/MathWorks),
 * after the Algol `tred2`/`tql2` of Bowdler, Martin, Reinsch and Wilkinson.
 *
 * @example
 * ```ts
 * import { symmetric } from "./Eigen.ts";
 * const v = Float64Array.of(2, 1, 1, 2);
 * const values = new Float64Array(2);
 * symmetric(v, values, new Float64Array(2), 2);
 * console.log(values.join(","));
 * ```
 */

/** QL steps allowed per eigenvalue before giving up on a non-finite matrix. */
const MAX_STEPS = 60;
const EPS = 2.220446049250313e-16; // 2^-52

/** The smallest positive double. */
const TINY = 5e-324;

/** sqrt(a² + b²) without overflow, from correctly rounded operations only. */
function hypot(a: number, b: number): number {
  const x = Math.abs(a);
  const y = Math.abs(b);
  const big = Math.max(x, y);
  // TINY only replaces a zero divisor: hypot(0, 0) is 0, not 0/0.
  const r = Math.min(x, y) / Math.max(big, TINY);
  return big * Math.sqrt(1 + r * r);
}

/**
 * Decomposes the symmetric matrix in `v` (row-major, n×n, both triangles
 * filled). On return column j of `v` is a unit eigenvector for eigenvalue
 * `d[j]`; `e` is scratch of length n. Overwrites all three. O(n³), no
 * allocation.
 */
export function symmetric(v: Float64Array, d: Float64Array, e: Float64Array, n: number): void {
  tridiagonalise(v, d, e, n);
  diagonalise(v, d, e, n);
}

/** Householder reduction to tridiagonal form (diagonal in `d`, off-diagonal in `e`). */
function tridiagonalise(v: Float64Array, d: Float64Array, e: Float64Array, n: number): void {
  for (let j = 0; j < n; j++) d[j] = v[(n - 1) * n + j]!;
  for (let i = n - 1; i > 0; i--) {
    let scale = 0;
    let h = 0;
    for (let k = 0; k < i; k++) scale += Math.abs(d[k]!);
    if (scale === 0) {
      e[i] = d[i - 1]!;
      for (let j = 0; j < i; j++) {
        d[j] = v[(i - 1) * n + j]!;
        v[i * n + j] = 0;
        v[j * n + i] = 0;
      }
    } else {
      for (let k = 0; k < i; k++) {
        d[k] = d[k]! / scale;
        h += d[k]! * d[k]!;
      }
      let f = d[i - 1]!;
      let g = Math.sqrt(h);
      if (f > 0) g = -g;
      e[i] = scale * g;
      h -= f * g;
      d[i - 1] = f - g;
      for (let j = 0; j < i; j++) e[j] = 0;
      for (let j = 0; j < i; j++) {
        f = d[j]!;
        v[j * n + i] = f;
        g = e[j]! + v[j * n + j]! * f;
        for (let k = j + 1; k <= i - 1; k++) {
          g += v[k * n + j]! * d[k]!;
          e[k] = e[k]! + v[k * n + j]! * f;
        }
        e[j] = g;
      }
      f = 0;
      for (let j = 0; j < i; j++) {
        e[j] = e[j]! / h;
        f += e[j]! * d[j]!;
      }
      const hh = f / (h + h);
      for (let j = 0; j < i; j++) e[j] = e[j]! - hh * d[j]!;
      for (let j = 0; j < i; j++) {
        f = d[j]!;
        g = e[j]!;
        for (let k = j; k <= i - 1; k++) v[k * n + j] = v[k * n + j]! - (f * e[k]! + g * d[k]!);
        d[j] = v[(i - 1) * n + j]!;
        v[i * n + j] = 0;
      }
    }
    d[i] = h;
  }
  // Accumulate the transformations into v.
  for (let i = 0; i < n - 1; i++) {
    v[(n - 1) * n + i] = v[i * n + i]!;
    v[i * n + i] = 1;
    const h = d[i + 1]!;
    if (h !== 0) {
      for (let k = 0; k <= i; k++) d[k] = v[k * n + i + 1]! / h;
      for (let j = 0; j <= i; j++) {
        let g = 0;
        for (let k = 0; k <= i; k++) g += v[k * n + i + 1]! * v[k * n + j]!;
        for (let k = 0; k <= i; k++) v[k * n + j] = v[k * n + j]! - g * d[k]!;
      }
    }
    for (let k = 0; k <= i; k++) v[k * n + i + 1] = 0;
  }
  for (let j = 0; j < n; j++) {
    d[j] = v[(n - 1) * n + j]!;
    v[(n - 1) * n + j] = 0;
  }
  v[(n - 1) * n + n - 1] = 1;
}

/** Implicit QL with shifts on the tridiagonal matrix, rotating the vectors in `v`. */
function diagonalise(v: Float64Array, d: Float64Array, e: Float64Array, n: number): void {
  for (let i = 1; i < n; i++) e[i - 1] = e[i]!;
  e[n - 1] = 0;
  let f = 0;
  let tst1 = 0;
  for (let l = 0; l < n; l++) {
    tst1 = Math.max(tst1, Math.abs(d[l]!) + Math.abs(e[l]!));
    let m = l;
    while (m < n - 1 && Math.abs(e[m]!) > EPS * tst1) m++;
    if (m > l) {
      let steps = 0;
      do {
        steps++;
        let g = d[l]!;
        let p = (d[l + 1]! - g) / (2 * e[l]!);
        let r = hypot(p, 1);
        if (p < 0) r = -r;
        d[l] = e[l]! / (p + r);
        d[l + 1] = e[l]! * (p + r);
        const dl1 = d[l + 1]!;
        let h = g - d[l]!;
        for (let i = l + 2; i < n; i++) d[i] = d[i]! - h;
        f += h;
        p = d[m]!;
        let c = 1;
        let c2 = 1;
        let c3 = 1;
        let s = 0;
        let s2 = 0;
        const el1 = e[l + 1]!;
        for (let i = m - 1; i >= l; i--) {
          c3 = c2;
          c2 = c;
          s2 = s;
          g = c * e[i]!;
          h = c * p;
          r = hypot(p, e[i]!);
          e[i + 1] = s * r;
          s = e[i]! / r;
          c = p / r;
          p = c * d[i]! - s * g;
          d[i + 1] = h + s * (c * g + s * d[i]!);
          for (let k = 0; k < n; k++) {
            h = v[k * n + i + 1]!;
            v[k * n + i + 1] = s * v[k * n + i]! + c * h;
            v[k * n + i] = c * v[k * n + i]! - s * h;
          }
        }
        // Divided before the last product: JAMA's el1·e[l] overflows past 1e154.
        p = ((-s * s2 * c3 * el1) / dl1) * e[l]!;
        e[l] = s * p;
        d[l] = c * p;
      } while (Math.abs(e[l]!) > EPS * tst1 && steps < MAX_STEPS);
    }
    d[l] = d[l]! + f;
    e[l] = 0;
  }
}
