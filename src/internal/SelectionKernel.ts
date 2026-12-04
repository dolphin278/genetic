/**
 * SelectionKernel — validation and the allocation-free order/select kernels behind `genetic/Selection`.
 *
 * When to use: only from the GA engine (and tests/benchmarks). The public
 * `Selection` module holds the scheme records; this module applies them.
 *
 * Internal design: kernels never see raw fitness, only `score` (lower is
 * better, invalid = +Infinity), `violation` (0 = feasible) and the total
 * order `(violation asc, score asc, index asc)` (or index desc with
 * `lateFirst`) that `order` builds with a bottom-up merge sort
 * (insertion-sorted runs of 16). `Scratch` holds the preallocated
 * `tmp`/`prefix` buffers, so nothing allocates. Rank and roulette
 * binary-search a prefix sum built once per call.
 *
 * Design tradeoffs: ties in (violation, score) carry no preference between
 * members: tournament compares (violation, score) only, so its first
 * uniform draw wins a tie, and rank gives each tied group the average weight
 * of its positions. The index tie-break in `order` only makes the order
 * total; plus replacement asks for `lateFirst` so an offspring equal to a
 * parent survives (otherwise a plateau freezes the population). `Scratch`
 * uses plain string fields behind an opaque type (scriptc keeps
 * symbol-keyed records in its dynamic tier).
 *
 * Prior art: Goldberg & Deb 1991; Baker 1985 (linear ranking); Deb 2000
 * (feasibility-first); Grefenstette 1986 (windowing).
 *
 * @example
 * ```ts
 * import { order, scratch, select } from "./SelectionKernel.ts";
 * import { tournament } from "../Selection.ts";
 * import { stream } from "../Random.ts";
 * const score = new Float64Array([3, -1, 2]);
 * const violation = new Float64Array(3);
 * const sc = scratch(3);
 * const ranked = new Int32Array(3);
 * order(score, violation, 3, ranked, sc);
 * const out = new Int32Array(4);
 * select(tournament(2), score, violation, ranked, 3, stream(1n, 0, 0), out, 4, sc);
 * ```
 */

import { float, int, type Rng } from "../Random.ts";
import { configError, type ConfigError, err, ok, type Result } from "../Result.ts";
import type { Selection } from "../Selection.ts";
import { numberType } from "./Check.ts";
import { unreachable } from "./Unreachable.ts";

/**
 * Checks `s` against a population of `populationSize`. Errors carry paths
 * `selection.size`, `selection.fraction`, `selection.pressure`, `selection.kind`.
 */
export function validate(s: Selection, populationSize: number): Result<Selection, ConfigError> {
  switch (s.kind) {
    case "tournament": {
      const k = s.size;
      const kt = numberType(k, "selection.size");
      if (kt !== undefined) return err(kt);
      if (!Number.isFinite(k))
        return err(
          configError("not-finite", "selection.size", `selection.size must be finite, got ${k}`),
        );
      if (!Number.isInteger(k))
        return err(
          configError(
            "not-integer",
            "selection.size",
            `selection.size must be an integer, got ${k}`,
          ),
        );
      if (k < 1 || k > populationSize) {
        return err(
          configError(
            "out-of-range",
            "selection.size",
            `selection.size must be in 1..${populationSize}, got ${k}`,
          ),
        );
      }
      return ok(s);
    }
    case "truncation": {
      const f = s.fraction;
      const ft = numberType(f, "selection.fraction");
      if (ft !== undefined) return err(ft);
      if (!Number.isFinite(f)) {
        return err(
          configError(
            "not-finite",
            "selection.fraction",
            `selection.fraction must be finite, got ${f}`,
          ),
        );
      }
      if (!(f > 0 && f <= 1)) {
        return err(
          configError(
            "out-of-range",
            "selection.fraction",
            `selection.fraction must be in (0, 1], got ${f}`,
          ),
        );
      }
      return ok(s);
    }
    case "rank": {
      const p = s.pressure;
      const pt = numberType(p, "selection.pressure");
      if (pt !== undefined) return err(pt);
      if (!Number.isFinite(p)) {
        return err(
          configError(
            "not-finite",
            "selection.pressure",
            `selection.pressure must be finite, got ${p}`,
          ),
        );
      }
      if (!(p >= 1 && p <= 2)) {
        return err(
          configError(
            "out-of-range",
            "selection.pressure",
            `selection.pressure must be in [1, 2], got ${p}`,
          ),
        );
      }
      return ok(s);
    }
    case "roulette":
      return ok(s);
    default:
      return err(invalidKind(s));
  }
}

/** The error for a `kind` outside the union (reachable only from untyped callers). */
function invalidKind(s: never): ConfigError {
  const bad: { readonly kind: unknown } = s;
  return configError(
    "invalid-choice",
    "selection.kind",
    `selection.kind must be "tournament", "truncation", "rank" or "roulette", got ${String(bad.kind)}`,
  );
}

declare const kScratch: unique symbol;
/** Opaque preallocated buffers for `order` and `select`; build one with `scratch`. */
export interface Scratch {
  readonly [kScratch]: true;
}

/** Internal layout behind `Scratch`. */
interface Buffers {
  readonly capacity: number;
  readonly tmp: Int32Array;
  readonly prefix: Float64Array;
}

function buffers(sc: Scratch): Buffers {
  return sc as unknown as Buffers; // cast-ok: Scratch is the opaque view of Buffers (single construction site below)
}

/** Buffers for populations of up to `capacity` rows. Throws `RangeError` unless capacity is an integer >= 1. Allocates 2 arrays. */
export function scratch(capacity: number): Scratch {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new RangeError(`Selection.scratch: capacity must be an integer >= 1, got ${capacity}`);
  }
  const b: Buffers = {
    capacity,
    tmp: new Int32Array(capacity),
    prefix: new Float64Array(capacity),
  };
  return b as unknown as Scratch; // cast-ok: the single construction site of the opaque Scratch
}

function checkN(n: number, b: Buffers, fn: string): void {
  if (!(Number.isSafeInteger(n) && n >= 1 && n <= b.capacity)) {
    throw new RangeError(`Selection.${fn}: n must be an integer in 1..${b.capacity}, got ${n}`);
  }
}

const RUN = 16;

/**
 * Writes into `out[0..n)` the rows 0..n-1 best-first by (violation asc,
 * score asc, index asc), a total order; with `lateFirst`, equal rows come
 * index desc instead (plus survival: offspring rows follow parent rows, so
 * an offspring wins a tie). Merge sort, O(n log n), no allocation.
 * Throws `RangeError` unless 1 <= n <= the scratch capacity.
 */
export function order(
  score: Float64Array,
  violation: Float64Array,
  n: number,
  out: Int32Array,
  sc: Scratch,
  lateFirst?: boolean | undefined,
): void {
  const b = buffers(sc);
  checkN(n, b, "order");
  const late = lateFirst === true;
  // Insertion-sort runs of RUN rows straight into `out`.
  for (let lo = 0; lo < n; lo += RUN) {
    const hi = lo + RUN < n ? lo + RUN : n;
    for (let i = lo; i < hi; i++) {
      let j = i;
      while (j > lo && before(i, out[j - 1]!, score, violation, late)) {
        out[j] = out[j - 1]!;
        j--;
      }
      out[j] = i;
    }
  }
  // Bottom-up merges, ping-ponging between out and tmp.
  let src = out;
  let dst = b.tmp;
  for (let width = RUN; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = lo + width < n ? lo + width : n;
      const hi = lo + 2 * width < n ? lo + 2 * width : n;
      let i = lo;
      let j = mid;
      let k = lo;
      while (i < mid && j < hi) {
        const x = src[i]!;
        const y = src[j]!;
        if (before(y, x, score, violation, late)) {
          dst[k++] = y;
          j++;
        } else {
          dst[k++] = x;
          i++;
        }
      }
      while (i < mid) dst[k++] = src[i++]!;
      while (j < hi) dst[k++] = src[j++]!;
    }
    const t = src;
    src = dst;
    dst = t;
  }
  if (src !== out) out.set(src.subarray(0, n));
}

/** True when row x strictly precedes row y in the total order. */
function before(
  x: number,
  y: number,
  score: Float64Array,
  violation: Float64Array,
  late: boolean,
): boolean {
  const vx = violation[x]!;
  const vy = violation[y]!;
  if (vx !== vy) return vx < vy;
  const sx = score[x]!;
  const sy = score[y]!;
  if (sx !== sy) return sx < sy;
  return late ? x > y : x < y;
}

/**
 * Writes `count` selected row indices into `out[0..count)`. `score` is
 * canonical (lower is better, invalid = +Infinity); `ranked` must be the
 * output of `order` for the same rows. Draws only from `rng`: tournament
 * `size` ints per pick, truncation one int, rank and roulette one float.
 * O(n + count·cost) time, no allocation. Throws `RangeError` unless
 * 1 <= n <= the scratch capacity.
 */
export function select(
  s: Selection,
  score: Float64Array,
  violation: Float64Array,
  ranked: Int32Array,
  n: number,
  rng: Rng,
  out: Int32Array,
  count: number,
  sc: Scratch,
): void {
  const b = buffers(sc);
  checkN(n, b, "select");
  switch (s.kind) {
    case "tournament": {
      // (violation, score) only: on a tie the earlier draw stays, so no row index is favoured.
      const k = s.size;
      for (let p = 0; p < count; p++) {
        let best = int(rng, n);
        let bv = violation[best]!;
        let bs = score[best]!;
        for (let t = 1; t < k; t++) {
          const c = int(rng, n);
          const cv = violation[c]!;
          const cs = score[c]!;
          if (cv < bv || (cv === bv && cs < bs)) {
            best = c;
            bv = cv;
            bs = cs;
          }
        }
        out[p] = best;
      }
      return;
    }
    case "truncation": {
      const m0 = truncationSize(s.fraction, n);
      const m = m0 < 1 ? 1 : m0 > n ? n : m0;
      for (let p = 0; p < count; p++) out[p] = ranked[int(rng, m)]!;
      return;
    }
    case "rank": {
      const last = rankPrefix(s.pressure, n, b.prefix, score, violation, ranked);
      pickByPosition(b.prefix, last, ranked, rng, out, count);
      return;
    }
    case "roulette": {
      const last = roulettePrefix(score, violation, n, b.prefix);
      if (last < 0) {
        const last2 = rankPrefix(2, n, b.prefix, score, violation, ranked);
        pickByPosition(b.prefix, last2, ranked, rng, out, count);
      } else {
        const prefix = b.prefix;
        const total = prefix[n - 1]!;
        for (let p = 0; p < count; p++) out[p] = search(prefix, last, float(rng) * total);
      }
      return;
    }
    default:
      unreachable(s);
  }
}

/**
 * ceil(fraction·n), with a product within a few ulps of an integer snapped to
 * it: 0.07·100 is 7.000000000000001 in floating point and must select 7 rows.
 */
function truncationSize(fraction: number, n: number): number {
  const x = fraction * n;
  const r = Math.round(x);
  return Math.abs(x - r) <= 4 * Number.EPSILON * x ? r : Math.ceil(x);
}

/**
 * Linear-ranking prefix sums over positions; returns the last position with
 * positive weight. Position r weighs `pressure - slope·r`; a run of
 * positions a..b whose rows tie in (violation, score) each weigh the run's
 * average, `pressure - slope·(a + b)/2`, so a tie favours no row index.
 */
function rankPrefix(
  pressure: number,
  n: number,
  prefix: Float64Array,
  score: Float64Array,
  violation: Float64Array,
  ranked: Int32Array,
): number {
  if (n === 1) {
    prefix[0] = 1;
    return 0;
  }
  let total = 0;
  let last = 0;
  const slope = (2 * pressure - 2) / (n - 1);
  let a = 0;
  while (a < n) {
    const ra = ranked[a]!;
    const v = violation[ra]!;
    const sc = score[ra]!;
    let b = a;
    while (b + 1 < n && violation[ranked[b + 1]!] === v && score[ranked[b + 1]!] === sc) b++;
    const w = pressure - (slope * (a + b)) / 2;
    for (let r = a; r <= b; r++) {
      if (w > 0) {
        total += w;
        last = r;
      }
      prefix[r] = total;
    }
    a = b + 1;
  }
  return last;
}

/**
 * Windowed roulette prefix sums over rows: w_i = (worstValid - score_i) + δ
 * for valid rows, 0 otherwise, with δ = range/n (1 when every valid score
 * ties). Returns the last row with positive weight, or -1 when no row is
 * valid. When δ would be subnormal (a range below ~2.2e-308·n, where it
 * underflows and the proportions collapse) or the weights overflow (a range
 * near 1.8e308), the same proportions are computed divided by the range,
 * (worst - s)/range + 1/n, each in [1/n, 1 + 1/n].
 */
function roulettePrefix(
  score: Float64Array,
  violation: Float64Array,
  n: number,
  prefix: Float64Array,
): number {
  let bestValid = Infinity;
  let worstValid = -Infinity;
  for (let i = 0; i < n; i++) {
    const s = score[i]!;
    if (violation[i] === 0 && s < Infinity) {
      if (s < bestValid) bestValid = s;
      if (s > worstValid) worstValid = s;
    }
  }
  if (worstValid === -Infinity) return -1;
  const range = worstValid - bestValid;
  const window = range / n;
  let total = 0;
  let last = -1;
  if (range === 0 || window >= MIN_NORMAL) {
    const delta = range === 0 ? 1 : window;
    for (let i = 0; i < n; i++) {
      const s = score[i]!;
      if (violation[i] === 0 && s < Infinity) {
        total += worstValid - s + delta;
        last = i;
      }
      prefix[i] = total;
    }
    if (total < Infinity) return last;
  }
  // Halving both sides keeps a range above ~1.8e308 finite; halving would
  // round a subnormal range, so only the overflowing case uses it.
  const wide = range === Infinity;
  const top = wide ? 0.5 * worstValid : worstValid;
  const span = wide ? top - 0.5 * bestValid : range;
  const unit = 1 / n;
  total = 0;
  for (let i = 0; i < n; i++) {
    const s = score[i]!;
    if (violation[i] === 0 && s < Infinity) {
      total += (top - (wide ? 0.5 * s : s)) / span + unit;
      last = i;
    }
    prefix[i] = total;
  }
  return last;
}

/** 2^-1022, the smallest normal double: a window below it has lost precision. */
const MIN_NORMAL = 2.2250738585072014e-308;

/** Picks positions from a prefix over positions and maps them through `order`. */
function pickByPosition(
  prefix: Float64Array,
  last: number,
  ranked: Int32Array,
  rng: Rng,
  out: Int32Array,
  count: number,
): void {
  const total = prefix[last]!;
  for (let p = 0; p < count; p++) out[p] = ranked[search(prefix, last, float(rng) * total)]!;
}

/** First index in prefix[0..last] whose value is > u; `last` when none is (u rounded up to the total). */
function search(prefix: Float64Array, last: number, u: number): number {
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefix[mid]! > u) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
