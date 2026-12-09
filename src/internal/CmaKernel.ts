/**
 * CmaKernel — the CMA-ES sampling and update steps over one preallocated state record.
 *
 * When to use: only `genetic/CMAES` (and its tests) call it. It knows nothing
 * about configs, ranking or drivers: the GA engine evaluates and orders the
 * batch and hands the order back to `update`.
 *
 * Internal design: Hansen's tutorial (arXiv:1604.00772v2) equations 38-58
 * with active (negative) weights, in coordinates where the search box is
 * [0, 1]^n. The search runs on an unbounded internal coordinate u; the
 * candidate the caller sees is `fold(u)`, always inside the box, and `update`
 * uses the unfolded step. `fold` is pycma's `BoxConstraintsLinQuadTransformation`
 * with a margin of 0.05 of the box on each side: identity on [0.05, 0.95],
 * quadratic out to -0.05 and 1.05, mirrored and periodic beyond (C^1).
 * `sample` keeps each z and y = BDz, so C^(-1/2)·y is B·z with squared norm |z|².
 * C = B·D²·Bᵀ is refactorised every max(1, floor(1/(10n(c1+cmu)))) updates; a
 * covariance that lost positive definiteness gets pycma's repair (add the old
 * smallest eigenvalue to the diagonal, doubling on a retry). A candidate is
 * u = mean + sigma·T·S·y. S = diag(scale) takes C's diagonal when its
 * variances differ by more than 1e8 (pycma's coordinate-wise relief). T is
 * the identity until C's condition number reaches 1e12; then T takes C's
 * shape once and C becomes the identity (pycma's `alleviate_conditioning`).
 * The mean stays in u and moves by T·S·yw, so it never goes through T⁻¹.
 *
 * Design tradeoffs: `DetMath` log/exp and `Math.sqrt` only, for identical
 * trajectories. The log step-size change is capped at 1 per round. Once a
 * collapse test fires, `converged` stays true and `update` does nothing, so a
 * caller that keeps asking samples the final distribution and no value can
 * overflow. No restarts.
 *
 * Prior art: Hansen & Ostermeier 2001; Jastrebski & Arnold 2006 (active
 * CMA); pycma (termination thresholds, `sigma_vec` relief, box transform).
 *
 * @example
 * ```ts
 * import * as CmaKernel from "./CmaKernel.ts";
 * const es = CmaKernel.make([-1, -1], [1, 1], 6, 0.3, undefined);
 * console.log(es.converged, es.weights.length);
 * ```
 */

import { float, gaussian, type Rng } from "../Random.ts";
import { exp, log } from "./DetMath.ts";
import { symmetric } from "./Eigen.ts";

/** Converged when the largest standard deviation, as a fraction of the box, leaves this range. */
const MIN_STEP = 1e-12;
const MAX_STEP = 1e12;
/** Converged when the longest axis of C exceeds the shortest by this factor. */
const MAX_AXIS_RATIO = 1e7;
/** C's diagonal moves into `scale` when its largest entry exceeds its smallest by this factor. */
const MAX_VARIANCE_RATIO = 1e8;
/**
 * C moves into the linear transform `tf` when its longest axis exceeds its
 * shortest by this factor: condition number 1e12, pycma's
 * `_alleviate_conditioning_condition`. Well below `MAX_AXIS_RATIO`, so the
 * search has room left after the move.
 */
const LINEARISE_AXIS_RATIO = 1e6;
/**
 * Margin of the box transform, as a fraction of the box on each side. pycma
 * uses max(1, |bound|)/20 in the units of the variable, which is 0.05 for a
 * bound in [0, 1]; here the box is always [0, 1], so the margin is 0.05
 * whatever the bounds, and the search is the same in any units.
 */
const MARGIN = 0.05;
/** Floor for an eigenvalue of C: rounding can make a tiny one zero or negative. */
const MIN_EIGENVALUE = 1e-30;

/** Everything one search holds; every array is allocated by `make`. */
export interface Cma {
  readonly n: number;
  readonly lambda: number;
  readonly mu: number;
  /** λ recombination weights, best first: the first μ sum to 1, the rest are <= 0. */
  readonly weights: Float64Array;
  readonly weightSum: number;
  readonly mueff: number;
  readonly cs: number;
  readonly damps: number;
  readonly cc: number;
  readonly c1: number;
  readonly cmu: number;
  /** E|N(0, I)|. */
  readonly chiN: number;
  /** Updates between eigendecompositions. */
  readonly every: number;
  /** Rounds in a row in which the whole batch may tie before the search is converged. */
  readonly flatLimit: number;
  readonly sigma0: number;
  readonly start: Float64Array | undefined;
  readonly lo: Float64Array;
  readonly hi: Float64Array;
  /** Mean, in internal coordinates u (may leave [0, 1]; `fold` maps it into the box). */
  readonly mean: Float64Array;
  /** Covariance in units of `scale`; only the upper triangle is kept. */
  readonly C: Float64Array;
  /** Per-coordinate factor S: all 1 until the conditioning relief moves C's diagonal into it. */
  readonly scale: Float64Array;
  /**
   * Row-major linear map T: the internal coordinate of a candidate is
   * u = mean + sigma·T·S·y, which `fold` maps into the box. Identity (and unread) until `tilted`.
   */
  readonly tf: Float64Array;
  /** Largest standard deviation of a coordinate of u at the last factorisation, per unit sigma; only read once `tilted`. */
  widest: number;
  /** Whether `tf` has taken C's tilted conditioning; happens once, as in pycma. */
  tilted: boolean;
  /** Eigenvectors of C in columns, and the square roots of its eigenvalues. */
  readonly B: Float64Array;
  readonly D: Float64Array;
  readonly pc: Float64Array;
  readonly ps: Float64Array;
  /** The last batch: z ~ N(0, I) and y = B·D·z (before `scale`), one row per candidate. */
  readonly Z: Float64Array;
  readonly Y: Float64Array;
  /** Scratch of length n. */
  readonly t: Float64Array;
  readonly yw: Float64Array;
  readonly zw: Float64Array;
  /** S·y of one candidate, or of the weighted mean step; scratch of length n. */
  readonly g: Float64Array;
  sigma: number;
  /** (1 - cs)^(2·updates), for the step-size path's start-up correction. */
  decay: number;
  updates: number;
  flat: number;
  started: boolean;
  converged: boolean;
}

/**
 * A fresh search over the box [lower, upper] (validated by the caller) with
 * `lambda >= 4` candidates per round and initial step `sigma` as a fraction
 * of the box. Without `start` the first `sample` draws the mean. Allocates
 * O(n² + λn) doubles once.
 */
export function make(
  lower: readonly number[],
  upper: readonly number[],
  lambda: number,
  sigma: number,
  start: readonly number[] | undefined,
): Cma {
  const n = lower.length;
  const mu = Math.floor(lambda / 2);
  // Eq. 49: the raw weights, positive for the better half.
  const w = new Float64Array(lambda);
  const half = log((lambda + 1) / 2);
  for (let i = 0; i < lambda; i++) w[i] = half - log(i + 1);
  let positive = 0;
  let positive2 = 0;
  let negative = 0;
  let negative2 = 0;
  for (let i = 0; i < lambda; i++) {
    const x = w[i]!;
    if (i < mu) {
      positive += x;
      positive2 += x * x;
    } else {
      negative -= x;
      negative2 += x * x;
    }
  }
  const mueff = (positive * positive) / positive2;
  const mueffNegative = (negative * negative) / negative2;
  const cc = (4 + mueff / n) / (n + 4 + (2 * mueff) / n);
  const cs = (mueff + 2) / (n + mueff + 5);
  const c1 = 2 / ((n + 1.3) * (n + 1.3) + mueff);
  const cmu = Math.min(1 - c1, (2 * (0.25 + mueff + 1 / mueff - 2)) / ((n + 2) * (n + 2) + mueff));
  const damps = 1 + 2 * Math.max(0, Math.sqrt((mueff - 1) / (n + 1)) - 1) + cs;
  // Eq. 50-53: the size of the negative weights (the denominator of the second bound is mueff).
  const scale = Math.min(
    1 + c1 / cmu,
    1 + (2 * mueffNegative) / (mueff + 2),
    (1 - c1 - cmu) / (n * cmu),
  );
  let weightSum = 0;
  for (let i = 0; i < lambda; i++) {
    w[i] = i < mu ? w[i]! / positive : (scale * w[i]!) / negative;
    weightSum += w[i]!;
  }
  const es: Cma = {
    n,
    lambda,
    mu,
    weights: w,
    weightSum,
    mueff,
    cs,
    damps,
    cc,
    c1,
    cmu,
    chiN: Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n)),
    every: Math.max(1, Math.floor(1 / (10 * n * (c1 + cmu)))),
    flatLimit: 10 + Math.ceil((30 * n) / lambda),
    sigma0: sigma,
    start: start === undefined ? undefined : Float64Array.from(start),
    lo: Float64Array.from(lower),
    hi: Float64Array.from(upper),
    mean: new Float64Array(n),
    C: identity(n),
    scale: new Float64Array(n).fill(1),
    tf: identity(n),
    widest: 1,
    tilted: false,
    B: identity(n),
    D: new Float64Array(n).fill(1),
    pc: new Float64Array(n),
    ps: new Float64Array(n),
    Z: new Float64Array(lambda * n),
    Y: new Float64Array(lambda * n),
    t: new Float64Array(n),
    yw: new Float64Array(n),
    zw: new Float64Array(n),
    g: new Float64Array(n),
    sigma,
    decay: 1,
    updates: 0,
    flat: 0,
    started: false,
    converged: false,
  };
  return es;
}

function identity(n: number): Float64Array {
  const m = new Float64Array(n * n);
  for (let i = 0; i < n; i++) m[i * n + i] = 1;
  return m;
}

/**
 * The box transform of one coordinate: any real u (NaN and ±Infinity give NaN)
 * to [0, 1]. Pycma's `BoxConstraintsLinQuadTransformation` for bounds [0, 1]
 * and margin `MARGIN`: shift by the period 2(1 + 2·MARGIN) into the invertible
 * domain, mirror at -MARGIN and 1 + MARGIN, then the quadratic pieces.
 * O(1), no allocation.
 */
export function fold(u: number): number {
  const a = MARGIN;
  const far = a + a + 0.5;
  if (u < -far || u > 1 + far) {
    // `%` is exact in IEEE; this is u - r·floor((u - s) / r) without the division error.
    const s = -far;
    const r = 2 * (1 + a + a);
    let t = (u - s) % r;
    if (t < 0) t += r;
    u = s + t;
  }
  if (u > 1 + a) u -= 2 * (u - 1 - a);
  if (u < -a) u += 2 * (-a - u);
  if (u < a) return ((u + a) * (u + a)) / (4 * a);
  if (u <= 1 - a) return u;
  return 1 - ((u - 1 - a) * (u - 1 - a)) / (4 * a);
}

/** The inverse of `fold` on [0, 1], into [-MARGIN, 1 + MARGIN]: `fold(unfold(y)) = y`. */
export function unfold(y: number): number {
  const a = MARGIN;
  if (y < a) return -a + 2 * Math.sqrt(a * y);
  if (y <= 1 - a) return y;
  return 1 + a - 2 * Math.sqrt(a * (1 - y));
}

/** The initial mean: the inverse transform of `start` as a fraction of the box, else of one `float` draw per coordinate. */
function place(es: Cma, rng: Rng): void {
  const { n, mean, lo, hi, start } = es;
  for (let i = 0; i < n; i++) {
    const y = start === undefined ? float(rng) : (start[i]! - lo[i]!) / (hi[i]! - lo[i]!);
    // `start` is inside the box, but the division can round just outside [0, 1].
    mean[i] = unfold(Math.min(1, Math.max(0, y)));
  }
}

/**
 * Writes `lambda` candidates into `batch` (each a `Float64Array(n)`), in the
 * caller's coordinates and inside the box (the transform of the sample). Draws: on the first call without
 * `start`, n floats for the mean; then n Gaussians per candidate, candidate by
 * candidate. O(λn²), no allocation.
 */
export function sample(es: Cma, batch: readonly Float64Array[], rng: Rng): void {
  if (!es.started) {
    es.started = true;
    place(es, rng);
  }
  const { n, lambda, mean, B, D, Z, Y, t, g, lo, hi, scale, tf, tilted } = es;
  const sigma = es.sigma;
  for (let k = 0; k < lambda; k++) {
    const row = k * n;
    for (let j = 0; j < n; j++) {
      const z = gaussian(rng);
      Z[row + j] = z;
      t[j] = D[j]! * z;
    }
    for (let i = 0; i < n; i++) {
      let y = 0;
      for (let j = 0; j < n; j++) y += B[i * n + j]! * t[j]!;
      Y[row + i] = y;
      g[i] = scale[i]! * y;
    }
    const x = batch[k]!;
    for (let i = 0; i < n; i++) {
      let step = g[i]!;
      if (tilted) {
        step = 0;
        for (let j = 0; j < n; j++) step += tf[i * n + j]! * g[j]!;
      }
      const u = fold(mean[i]! + sigma * step);
      const v = lo[i]! + (hi[i]! - lo[i]!) * u;
      // The rounding of l + (h - l)·u may step outside; NaN goes to l, so a gene is never NaN.
      x[i] = v >= lo[i]! ? (v <= hi[i]! ? v : hi[i]!) : lo[i]!;
    }
  }
}

/**
 * Moves the distribution toward the candidates of the last `sample`.
 * `order[r]` is the row of the r-th best; `viol` and `score` are the engine's
 * ranking keys, read only to see whether the whole batch ties. Does nothing
 * once converged. O(λn²) plus O(n³) every `every` calls, no allocation.
 */
export function update(es: Cma, order: Int32Array, viol: Float64Array, score: Float64Array): void {
  if (es.converged) return;
  const { n, lambda, mu, weights, B, pc, ps, Y, Z, C, yw, zw, g, mean, cs, cc, c1, cmu, mueff } =
    es;
  const scale = es.scale;
  const sigma = es.sigma;
  yw.fill(0);
  zw.fill(0);
  for (let r = 0; r < mu; r++) {
    const row = order[r]! * n;
    const w = weights[r]!;
    for (let i = 0; i < n; i++) {
      yw[i] = yw[i]! + w * Y[row + i]!;
      zw[i] = zw[i]! + w * Z[row + i]!;
    }
  }
  // The mean moves in u, by T·S·yw: it never goes through T⁻¹, so it keeps its precision.
  for (let i = 0; i < n; i++) g[i] = scale[i]! * yw[i]!;
  for (let i = 0; i < n; i++) {
    let step = g[i]!;
    if (es.tilted) {
      step = 0;
      for (let j = 0; j < n; j++) step += es.tf[i * n + j]! * g[j]!;
    }
    mean[i] = mean[i]! + sigma * step;
  }
  // Eq. 43, with C^(-1/2)·yw = B·zw.
  const a = Math.sqrt(cs * (2 - cs) * mueff);
  let ps2 = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let j = 0; j < n; j++) v += B[i * n + j]! * zw[j]!;
    const p = (1 - cs) * ps[i]! + a * v;
    ps[i] = p;
    ps2 += p * p;
  }
  es.decay *= (1 - cs) * (1 - cs);
  es.updates += 1;
  // h_sigma stalls the rank-one path while the step size is still growing fast.
  const hs = Math.sqrt(ps2 / (1 - es.decay)) / es.chiN < 1.4 + 2 / (n + 1) ? 1 : 0;
  const b = hs * Math.sqrt(cc * (2 - cc) * mueff);
  for (let i = 0; i < n; i++) pc[i] = (1 - cc) * pc[i]! + b * yw[i]!;
  // Eq. 47: decay and rank-one, then rank-mu over all λ candidates.
  const keep = 1 + c1 * (1 - hs) * cc * (2 - cc) - c1 - cmu * es.weightSum;
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) C[i * n + j] = keep * C[i * n + j]! + c1 * pc[i]! * pc[j]!;
  }
  for (let r = 0; r < lambda; r++) {
    const row = order[r]! * n;
    let w = weights[r]!;
    if (w < 0) {
      // Eq. 46: a negative step is rescaled to length n in Mahalanobis norm, |z|².
      let q = 0;
      for (let j = 0; j < n; j++) q += Z[row + j]! * Z[row + j]!;
      w = q > 0 ? (w * n) / q : 0;
    }
    for (let i = 0; i < n; i++) {
      const wy = cmu * w * Y[row + i]!;
      for (let j = i; j < n; j++) C[i * n + j] = C[i * n + j]! + wy * Y[row + j]!;
    }
  }
  es.sigma = sigma * exp(Math.min(1, (cs / es.damps) * (Math.sqrt(ps2) / es.chiN - 1)));
  if (es.updates % es.every === 0) factorise(es);
  const first = order[0]!;
  const last = order[lambda - 1]!;
  es.flat = viol[first] === viol[last] && score[first] === score[last] ? es.flat + 1 : 0;
  es.converged = collapsed(es);
}

/**
 * Rewrites S·C·S without changing it: once C's diagonal is badly spread, C
 * becomes its correlation matrix, the spread moves into S, and the rank-one
 * path follows into the new units. The step-size path is left as pycma leaves it.
 */
function relieve(es: Cma): void {
  const { n, C, scale, pc, t } = es;
  let min = C[0]!;
  let max = C[0]!;
  for (let i = 1; i < n; i++) {
    min = Math.min(min, C[i * n + i]!);
    max = Math.max(max, C[i * n + i]!);
  }
  if (!(max > MAX_VARIANCE_RATIO * min)) return;
  for (let i = 0; i < n; i++) {
    const f = Math.sqrt(Math.max(C[i * n + i]!, MIN_EIGENVALUE));
    t[i] = f;
    scale[i] = scale[i]! * f;
    pc[i] = pc[i]! / f;
  }
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) C[i * n + j] = C[i * n + j]! / (t[i]! * t[j]!);
  }
}

/**
 * Relieves C's diagonal if needed, then recomputes B and D from C, then moves a
 * tilted conditioning into `tf` once (see `linearise`).
 */
function factorise(es: Cma): void {
  const { n, C, B, D, t } = es;
  relieve(es);
  // pycma's repair of a covariance that lost positive definiteness: add the old
  // smallest eigenvalue to the diagonal, twice as much on each retry. The loop
  // ends at the latest when the amount reaches infinity: the next
  // decomposition is NaN, and NaN is not <= 0.
  let repair = Infinity;
  for (let i = 0; i < n; i++) repair = Math.min(repair, D[i]! * D[i]!);
  let min = Infinity;
  let max = 0;
  for (;;) {
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        B[i * n + j] = C[i * n + j]!;
        B[j * n + i] = C[i * n + j]!;
      }
    }
    symmetric(B, D, t, n);
    let lowest = Infinity;
    for (let i = 0; i < n; i++) lowest = Math.min(lowest, D[i]!);
    if (!(lowest <= 0)) break;
    for (let i = 0; i < n; i++) C[i * n + i] = C[i * n + i]! + repair;
    repair *= 2;
  }
  for (let i = 0; i < n; i++) {
    D[i] = Math.sqrt(Math.max(D[i]!, MIN_EIGENVALUE));
    min = Math.min(min, D[i]!);
    max = Math.max(max, D[i]!);
  }
  if (!es.tilted && max >= LINEARISE_AXIS_RATIO * min) linearise(es);
  if (es.tilted) es.widest = coordinateSpread(es);
}

/**
 * pycma's `alleviate_conditioning`, done once: T = S·B·D·Bᵀ takes the shape of
 * the sampled covariance S·C·S (C = B·D²·Bᵀ), and C, B, D and S become the
 * identity, so the distribution of u is unchanged. The rank-one path follows
 * into the new coordinate, pc ← B·D⁻¹·Bᵀ·pc; the step-size path is already in
 * C^(-1/2) units and stays; the mean is in u and stays. A later `relieve`
 * still moves a spread of the new C's diagonal into `scale`, but C is never
 * moved into T twice. O(n³), once.
 */
function linearise(es: Cma): void {
  const { n, C, B, D, scale, pc, tf } = es;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let v = 0;
      for (let k = 0; k < n; k++) v += B[i * n + k]! * D[k]! * B[j * n + k]!;
      tf[i * n + j] = scale[i]! * v;
    }
  }
  inverseShape(es, pc, pc);
  es.tilted = true;
  C.fill(0);
  B.fill(0);
  for (let i = 0; i < n; i++) {
    C[i * n + i] = 1;
    B[i * n + i] = 1;
    D[i] = 1;
    scale[i] = 1;
  }
}

/** `out` = B·D⁻¹·Bᵀ·`v`, the inverse of C^(1/2) applied to `v`; `out` may be `v`. Scratch: `t`. */
function inverseShape(es: Cma, v: Float64Array, out: Float64Array): void {
  const { n, B, D, t } = es;
  for (let k = 0; k < n; k++) {
    let a = 0;
    for (let i = 0; i < n; i++) a += B[i * n + k]! * v[i]!;
    t[k] = a / D[k]!;
  }
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (let k = 0; k < n; k++) a += B[i * n + k]! * t[k]!;
    out[i] = a;
  }
}

/**
 * The largest standard deviation of one coordinate of u per unit sigma, once
 * `tf` is in use: var(u_i) = Σ_k D_k² (Σ_j T_ij·S_j·B_jk)². O(n³).
 */
function coordinateSpread(es: Cma): number {
  const { n, B, D, scale, tf, t } = es;
  let widest = 0;
  for (let i = 0; i < n; i++) {
    t.fill(0);
    for (let j = 0; j < n; j++) {
      const a = tf[i * n + j]! * scale[j]!;
      for (let k = 0; k < n; k++) t[k] = t[k]! + a * B[j * n + k]!;
    }
    let variance = 0;
    for (let k = 0; k < n; k++) variance += D[k]! * D[k]! * t[k]! * t[k]!;
    widest = Math.max(widest, Math.sqrt(variance));
  }
  return widest;
}

/** Whether the search can make no more progress (NaN anywhere in D, C, S or sigma counts). */
function collapsed(es: Cma): boolean {
  const { n, C, D, scale } = es;
  let min = D[0]!;
  let max = D[0]!;
  let widest = 0;
  for (let i = 0; i < n; i++) {
    min = Math.min(min, D[i]!);
    max = Math.max(max, D[i]!);
    widest = Math.max(widest, scale[i]! * Math.sqrt(C[i * n + i]!));
  }
  // The largest standard deviation of one coordinate, as a fraction of the box.
  const step = es.sigma * (es.tilted ? es.widest : widest);
  return (
    !(step >= MIN_STEP && step < MAX_STEP) ||
    !(max <= MAX_AXIS_RATIO * min) ||
    es.flat >= es.flatLimit
  );
}
