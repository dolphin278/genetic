/**
 * DetMath — `log`, `exp`, `pow`, `cos` that return the same bits on every runtime.
 *
 * When to use: any transcendental on the library's trajectory (Gaussian
 * draws, geometric skips, SBX/polynomial exponents, benchmark problems).
 * `Math.log/exp/pow/cos` may differ by an ulp between V8, JavaScriptCore and
 * the libm a scriptc binary links, which forks a seeded run.
 *
 * Internal design: fdlibm algorithms re-expressed with `+ - * / %`,
 * `Math.floor` and `Math.abs` only. Exponent extraction and `2^k` scaling
 * multiply by exact powers of two (2^±64 jumps, then a 2^±63 table), so no
 * typed-array aliasing is needed. `normK` is module scratch for `normalize`.
 *
 * Design tradeoffs: ~2–4x slower than `Math.*`. Accuracy target ≤ 2 ulp
 * against `Math.*` on normal inputs (`cos` for |x| ≤ 1e6: a 3-part
 * Cody–Waite π/2 reduction, no Payne–Hanek, so beyond ~1e9 `cos` is
 * deterministic but inaccurate). `pow` is `exp(y·log x)`; its error grows with
 * |y·log x|, which is fine for the small exponents SBX/polynomial use.
 *
 * Prior art: fdlibm 5.3 e_log.c, e_exp.c, e_rem_pio2.c (Sun, 1993); FreeBSD
 * msun k_cos.c, k_sin.c (fdlibm kernels as revised by Bruce D. Evans).
 *
 * @example
 * ```ts
 * import * as DetMath from "./DetMath.ts";
 * const y = DetMath.log(2) + DetMath.exp(1) + DetMath.cos(3) + DetMath.pow(2, 0.5);
 * ```
 */

// ---------------------------------------------------------------------------
// Exact power-of-two helpers
// ---------------------------------------------------------------------------

const TWO64 = 18446744073709551616; // 2^64
const TWO_M64 = 5.421010862427522e-20; // 2^-64
const TWO_M1000 = 9.332636185032189e-302; // 2^-1000 (fdlibm twom1000)

/** POW2[k + 63] = 2^k for -63 <= k <= 63; every entry exact (repeated doubling). */
const POW2 = new Float64Array(127);
POW2[63] = 1;
for (let i = 64; i < 127; i++) POW2[i] = POW2[i - 1]! * 2;
for (let i = 62; i >= 0; i--) POW2[i] = POW2[i + 1]! * 0.5;

/** y·2^k, exact whenever the result is a normal double (each step multiplies by a power of two). */
function scale(y: number, k: number): number {
  while (k > 63) {
    y *= TWO64;
    k -= 64;
  }
  while (k < -63) {
    y *= TWO_M64;
    k += 64;
  }
  return y * POW2[k + 63]!;
}

// Exponent written by `normalize`. Module scratch instead of returning a
// [m, k] pair: the pair would allocate on every log call.
let normK = 0;

/** For finite x > 0: returns m in [1, 2) and sets normK so that x = m·2^normK. Exact. */
function normalize(x: number): number {
  let k = 0;
  while (x >= TWO64) {
    x *= TWO_M64;
    k += 64;
  }
  while (x < 1) {
    x *= TWO64; // exact even for subnormals: it only shifts the significand
    k -= 64;
  }
  // x in [1, 2^64): binary search the remaining exponent.
  if (x >= 4294967296) {
    x *= 2.3283064365386963e-10;
    k += 32;
  }
  if (x >= 65536) {
    x *= 0.0000152587890625;
    k += 16;
  }
  if (x >= 256) {
    x *= 0.00390625;
    k += 8;
  }
  if (x >= 16) {
    x *= 0.0625;
    k += 4;
  }
  if (x >= 4) {
    x *= 0.25;
    k += 2;
  }
  if (x >= 2) {
    x *= 0.5;
    k += 1;
  }
  normK = k;
  return x;
}

// ---------------------------------------------------------------------------
// log (fdlibm e_log.c)
// ---------------------------------------------------------------------------

const LN2_HI = 6.9314718036912381649e-1; // 0x3fe62e42 fee00000
const LN2_LO = 1.90821492927058770002e-10; // 0x3dea39ef 35793c76
const LG1 = 6.66666666666673513e-1;
const LG2 = 3.999999999940941908e-1;
const LG3 = 2.857142874366239149e-1;
const LG4 = 2.222219843214978396e-1;
const LG5 = 1.818357216161805012e-1;
const LG6 = 1.531383769920937332e-1;
const LG7 = 1.479819860511658591e-1;

/**
 * Natural logarithm (fdlibm e_log algorithm). `log(x < 0) = NaN`,
 * `log(±0) = -Infinity`, `log(Infinity) = Infinity`, `log(NaN) = NaN`.
 * O(1), no allocation.
 */
export function log(x: number): number {
  if (x !== x || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return x;
  let m = normalize(x);
  let k = normK;
  // hx = the top 20 significand bits of m, the masked high word fdlibm branches on.
  const hx = Math.floor((m - 1) * 1048576);
  // fdlibm: i = (hx + 0x95f64) & 0x100000 picks m >= sqrt(2) (approx), which is halved.
  if (hx >= 0x6a09c) {
    m *= 0.5;
    k += 1;
  }
  const f = m - 1;
  const dk = k;
  if (((2 + hx) & 0xfffff) < 3) {
    // -2^-20 <= f < 2^-20
    if (f === 0) {
      if (k === 0) return 0;
      return dk * LN2_HI + dk * LN2_LO;
    }
    const r = f * f * (0.5 - 0.3333333333333333 * f);
    if (k === 0) return f - r;
    return dk * LN2_HI - (r - dk * LN2_LO - f);
  }
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const r = t2 + t1;
  // fdlibm: i = hx - 0x6147a; j = 0x6b851 - hx; (i | j) > 0
  if (hx - 0x6147a > 0 && 0x6b851 - hx > 0) {
    const hfsq = 0.5 * f * f;
    if (k === 0) return f - (hfsq - s * (hfsq + r));
    return dk * LN2_HI - (hfsq - (s * (hfsq + r) + dk * LN2_LO) - f);
  }
  if (k === 0) return f - s * (f - r);
  return dk * LN2_HI - (s * (f - r) - dk * LN2_LO - f);
}

// ---------------------------------------------------------------------------
// exp (fdlibm e_exp.c)
// ---------------------------------------------------------------------------

const O_THRESHOLD = 7.09782712893383973096e2;
const U_THRESHOLD = -7.4513321910194110842e2;
const INV_LN2 = 1.442695040888963387;
const P1 = 1.66666666666666019037e-1;
const P2 = -2.77777777770155933842e-3;
const P3 = 6.61375632143793436117e-5;
const P4 = -1.6533902205465251539e-6;
const P5 = 4.13813679705723846039e-8;
// fdlibm compares the high word of |x|; these are the smallest doubles with
// the named high word (low word 0), so `hx >= H` becomes `|x| >= value`.
const HW_40862E42 = 709.7822265625;
const HW_3FD62E43 = 0.3465735912322998;
const HW_3FF0A2B2 = 1.0397205352783203;
const HW_3E300000 = 3.725290298461914e-9;

/**
 * e^x (fdlibm e_exp algorithm). Overflows to Infinity above 709.782712893384,
 * underflows to 0 below -745.1332191019411. O(1), no allocation.
 */
export function exp(x: number): number {
  if (x !== x) return x;
  const ax = Math.abs(x);
  const neg = x < 0;
  if (ax >= HW_40862E42) {
    if (ax === Infinity) return neg ? 0 : x;
    if (x > O_THRESHOLD) return Infinity;
    if (x < U_THRESHOLD) return 0;
  }
  let hi = 0;
  let lo = 0;
  let k = 0;
  if (ax >= HW_3FD62E43) {
    // |x| > 0.5 ln2
    if (ax < HW_3FF0A2B2) {
      // |x| < 1.5 ln2
      hi = neg ? x + LN2_HI : x - LN2_HI;
      lo = neg ? -LN2_LO : LN2_LO;
      k = neg ? -1 : 1;
    } else {
      const v = INV_LN2 * x + (neg ? -0.5 : 0.5);
      k = v >= 0 ? Math.floor(v) : -Math.floor(-v); // C (int) truncation
      hi = x - k * LN2_HI;
      lo = k * LN2_LO;
    }
    x = hi - lo;
  } else if (ax < HW_3E300000) {
    return 1 + x; // |x| < 2^-28
  }
  const t = x * x;
  const c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  if (k === 0) return 1 - ((x * c) / (c - 2) - x);
  const y = 1 - (lo - (x * c) / (2 - c) - hi);
  if (k >= -1021) return scale(y, k);
  // Subnormal result: scale to y·2^(k+1000) (still normal, exact), then one
  // rounding multiply by 2^-1000, as fdlibm does; stepping would round twice.
  return scale(y, k + 1000) * TWO_M1000;
}

/**
 * x^y as `exp(y · log(x))`, for x > 0. Other x follow from that formula
 * (x < 0 gives NaN, x = 0 gives 0 for y > 0). Error grows with |y·log x|
 * (the product's rounding error is multiplied by it): accurate to a few ulp
 * for |y·log x| < 1, 8 ulp at `pow(2, 100)` (|y·log x| ≈ 69), deterministic
 * everywhere. Not covered by the 2-ulp bound of `log`, `exp` and `cos`.
 */
export function pow(x: number, y: number): number {
  return exp(y * log(x));
}

// ---------------------------------------------------------------------------
// cos (fdlibm s_cos.c + e_rem_pio2.c medium path + msun kernels)
// ---------------------------------------------------------------------------

const INV_PIO2 = 6.36619772367581382433e-1;
const PIO2_1 = 1.57079632673412561417; // first 33 bits of pi/2
const PIO2_2 = 6.0771005063039659766e-11; // second 33 bits
const PIO2_2T = 2.02226624879595063154e-21; // pi/2 - (PIO2_1 + PIO2_2)
const PIO2_3 = 2.0222662487111664558e-21; // third 33 bits
const PIO2_3T = 8.47842766036889956997e-32; // pi/2 - (PIO2_1 + PIO2_2 + PIO2_3)
const TWO30 = 1073741824; // 2^30
const TWO_PI = 6.283185307179586; // nearest double to 2·pi
const HW_3FE921FC = 0.7853984832763672; // |x| below this: no reduction (fdlibm ix <= 0x3fe921fb)

const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.0875723212981748279e-9;
const C6 = -1.13596475577881948265e-11;

const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

/** cos(x + y) for |x + y| <= pi/4, y the tail of x (msun k_cos.c). */
function kernelCos(x: number, y: number): number {
  const z = x * x;
  let w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  w = 1 - hz;
  return w + (1 - w - hz + (z * r - x * y));
}

/** sin(x + y) for |x + y| <= pi/4, y the tail of x (msun k_sin.c, iy = 1). */
function kernelSin(x: number, y: number): number {
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  return x - (z * (0.5 * y - v * r) - y - v * S1);
}

/**
 * Cosine. Bit-identical across runtimes; within 2 ulp of `Math.cos` for
 * |x| <= 1e6. Up to 2^30 the same 3-part reduction loses accuracy slowly;
 * from 2^30 on, |x| is first reduced by the exact IEEE remainder `%` against
 * the double nearest 2·pi, so the result is deterministic and finite but no
 * longer close to the true cosine. `cos(±Infinity) = cos(NaN) = NaN`.
 * O(1), no allocation.
 */
export function cos(x: number): number {
  let t = Math.abs(x); // cos is even
  if (t !== t || t === Infinity) return NaN;
  // `%` is exact in IEEE 754 (fmod), so this is deterministic; it keeps n
  // small enough that n·PIO2_k below stays finite and the kernels see |y| <= pi/4.
  if (t >= TWO30) t %= TWO_PI;
  // t, not x: after the `%` reduction x itself may still be huge.
  if (t < HW_3FE921FC) return kernelCos(t, 0);
  // Cody–Waite reduction t = n·pi/2 + (y0 + y1), three 33-bit pieces of
  // pi/2 (fdlibm e_rem_pio2.c 1st/2nd/3rd iterations, always all three).
  const n = Math.floor(t * INV_PIO2 + 0.5);
  // Round 1 (fdlibm keeps r - n·PIO2_1T when no cancellation is detected);
  // rounds 2 and 3 refine it, so PIO2_1T itself is never needed here.
  let r = t - n * PIO2_1;
  let u = r;
  let w = n * PIO2_2;
  r = u - w;
  w = n * PIO2_2T - (u - r - w);
  u = r;
  w = n * PIO2_3;
  r = u - w;
  w = n * PIO2_3T - (u - r - w);
  const y0 = r - w;
  const y1 = r - y0 - w;
  switch (n - Math.floor(n * 0.25) * 4) {
    case 0:
      return kernelCos(y0, y1);
    case 1:
      return -kernelSin(y0, y1);
    case 2:
      return -kernelCos(y0, y1);
    default:
      return kernelSin(y0, y1);
  }
}
