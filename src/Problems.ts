/**
 * Problems — standard benchmark fitness functions and instances with known optima.
 *
 * When to use: examples, tests, benchmarks and quick experiments. Bit-string
 * problems take a `BitString` genome, continuous ones a `RealVector` genome,
 * TSP a `Permutation` genome. Pass a function straight in as `fitness`, or
 * `knapsackExcess` as `violation`.
 *
 * Every scoring function takes the genome first and the instance (or
 * parameter) second: `knapsackValue(bits, k)`, `tourLength(perm, dist)`.
 *
 * Internal design: plain loops over typed arrays, no allocation per call
 * (except the instance builders and `knapsackOptimum`). Every transcendental
 * goes through `internal/DetMath` and every other operation is exact or
 * correctly rounded IEEE (`+ - * /`, `Math.sqrt`, `Math.round`), so a seeded
 * run gives the same bits on Node, Bun and scriptc native.
 *
 * Design tradeoffs: functions validate only what is cheap and would otherwise
 * give a silently wrong number (lengths, `k`); they do not check that a genome
 * holds 0/1 or a permutation. Senses differ: oneMax, leadingOnes, trap and
 * knapsackValue are maximised; sphere, rastrigin, rosenbrock, ackley and
 * tourLength are minimised.
 *
 * Prior art: OneMax/LeadingOnes/trap (Deb & Goldberg 1993); sphere,
 * Rastrigin, Rosenbrock, Ackley as in the COCO/BBOB and DEAP benchmark
 * sets; Pisinger's uncorrelated knapsack generator (2005); TSPLIB 95
 * berlin52 and its EUC_2D metric (Reinelt 1991).
 *
 * @example
 * ```ts
 * import * as Problems from "genetic/Problems";
 * const bits = new Uint8Array([1, 1, 0, 1]);
 * console.log(String(Problems.oneMax(bits)), String(Problems.leadingOnes(bits)));
 * const dist = Problems.distanceMatrix(Problems.berlin52);
 * const tour = new Int32Array(52).map((_, i) => i);
 * console.log(String(Problems.tourLength(tour, dist)));
 * ```
 */

import { cos, exp } from "./internal/DetMath.ts";
import * as Random from "./Random.ts";

const TWO_PI = 2 * Math.PI;

// ---------------------------------------------------------------------------
// Bit strings (maximise; optimum = length)
// ---------------------------------------------------------------------------

/** Number of 1s (genes are 0/1). Maximise; optimum = length. O(L), no allocation. */
export function oneMax(bits: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < bits.length; i++) s += bits[i]!;
  return s;
}

/** Length of the leading run of 1s. Maximise; optimum = length. O(L), no allocation. */
export function leadingOnes(bits: Uint8Array): number {
  let i = 0;
  while (i < bits.length && bits[i] === 1) i++;
  return i;
}

/**
 * Concatenated deceptive k-traps: each block of `k` bits with `u` ones scores
 * `k` if `u = k`, else `k - 1 - u` (so all-zeros is the deceptive attractor).
 * Maximise; optimum = length (all ones). Throws `RangeError` unless `k` is an
 * integer >= 1 dividing `bits.length`. O(L), no allocation.
 */
export function trap(bits: Uint8Array, k: number): number {
  if (!Number.isSafeInteger(k) || k < 1 || bits.length % k !== 0) {
    throw new RangeError(
      `Problems.trap: k must be an integer >= 1 dividing length ${bits.length}, got ${k}`,
    );
  }
  let s = 0;
  for (let start = 0; start < bits.length; start += k) {
    let u = 0;
    for (let i = start; i < start + k; i++) u += bits[i]!;
    s += u === k ? k : k - 1 - u;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Continuous (minimise; optimum 0)
// ---------------------------------------------------------------------------

/** Σ x_i². Minimise; optimum 0 at x = 0. O(d), no allocation. */
export function sphere(x: Float64Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i]! * x[i]!;
  return s;
}

/**
 * `10d + Σ (x_i² − 10 cos(2π x_i))`. Minimise; optimum 0 at x = 0. Usual box
 * [-5.12, 5.12]. O(d), no allocation.
 */
export function rastrigin(x: Float64Array): number {
  let s = 10 * x.length;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    s += v * v - 10 * cos(TWO_PI * v);
  }
  return s;
}

/**
 * `Σ_{i<d-1} 100 (x_{i+1} − x_i²)² + (1 − x_i)²`. Minimise; optimum 0 at
 * x = (1, …, 1); 0 for d <= 1. Usual box [-5, 10]. O(d), no allocation.
 */
export function rosenbrock(x: Float64Array): number {
  let s = 0;
  for (let i = 0; i + 1 < x.length; i++) {
    const a = x[i]!;
    const b = x[i + 1]! - a * a;
    const c = 1 - a;
    s += 100 * b * b + c * c;
  }
  return s;
}

/**
 * `−20 exp(−0.2 √(Σx_i²/d)) − exp(Σcos(2π x_i)/d) + 20 + e`. Minimise;
 * optimum 0 at x = 0 (≈ 4.4e-16 in floating point). Usual box
 * [-32.768, 32.768]. Throws `RangeError` for d = 0. O(d), no allocation.
 */
export function ackley(x: Float64Array): number {
  const d = x.length;
  if (d === 0) throw new RangeError("Problems.ackley: dimension must be >= 1, got 0");
  let sq = 0;
  let cs = 0;
  for (let i = 0; i < d; i++) {
    const v = x[i]!;
    sq += v * v;
    cs += cos(TWO_PI * v);
  }
  return -20 * exp(-0.2 * Math.sqrt(sq / d)) - exp(cs / d) + 20 + Math.E;
}

// ---------------------------------------------------------------------------
// 0/1 knapsack (maximise value subject to weight <= capacity)
// ---------------------------------------------------------------------------

/** A 0/1 knapsack instance. `weights` and `capacity` are non-negative integers; `values` are finite. */
export interface Knapsack {
  readonly values: Float64Array;
  readonly weights: Float64Array;
  readonly capacity: number;
}

/**
 * Pisinger "uncorrelated" instance: for each item i in order, `values[i]` then
 * `weights[i]` are `1 + Random.int(rng, 1000)` from `Random.make(seed)`;
 * `capacity = floor(Σ weights / 2)`. The same seed gives the same instance on
 * every runtime. Throws `RangeError` unless n is an integer >= 1 (or, from
 * `Random.make`, the seed is negative). O(n); allocates two arrays.
 */
export function knapsackInstance(seed: bigint, n: number): Knapsack {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`Problems.knapsackInstance: n must be an integer >= 1, got ${n}`);
  }
  const rng = Random.make(seed);
  const values = new Float64Array(n);
  const weights = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    values[i] = 1 + Random.int(rng, 1000);
    weights[i] = 1 + Random.int(rng, 1000);
    total += weights[i]!;
  }
  return { values, weights, capacity: Math.floor(total / 2) };
}

function checkBits(fn: string, bits: Uint8Array, k: Knapsack): void {
  if (k.weights.length !== k.values.length) {
    throw new RangeError(
      `Problems.${fn}: ${k.values.length} values but ${k.weights.length} weights`,
    );
  }
  if (bits.length !== k.values.length) {
    throw new RangeError(
      `Problems.${fn}: bits length ${bits.length} differs from item count ${k.values.length}`,
    );
  }
}

/**
 * Total value of the selected items, ignoring capacity (pair it with
 * `knapsackExcess` as the violation). Maximise. Throws `RangeError` when
 * `bits.length` differs from the item count or `weights` and `values`
 * differ in length. O(n), no allocation.
 */
export function knapsackValue(bits: Uint8Array, k: Knapsack): number {
  checkBits("knapsackValue", bits, k);
  const v = k.values;
  let s = 0;
  for (let i = 0; i < bits.length; i++) if (bits[i] === 1) s += v[i]!;
  return s;
}

/**
 * `max(0, Σ selected weights − capacity)`: 0 exactly when feasible, so it can
 * be passed as `violation`. Throws `RangeError` when `bits.length` differs from
 * the item count or `weights` and `values` differ in length. O(n), no allocation.
 */
export function knapsackExcess(bits: Uint8Array, k: Knapsack): number {
  checkBits("knapsackExcess", bits, k);
  const w = k.weights;
  let s = 0;
  for (let i = 0; i < bits.length; i++) if (bits[i] === 1) s += w[i]!;
  return s > k.capacity ? s - k.capacity : 0;
}

/**
 * The exact optimum value by the 1-D dynamic program over capacity. Throws
 * `RangeError` unless values and weights have the same length, every weight
 * and the capacity are non-negative safe integers and every value is finite.
 * O(n · capacity) time; allocates one `Float64Array(capacity + 1)`.
 */
export function knapsackOptimum(k: Knapsack): number {
  const { values, weights, capacity } = k;
  const n = values.length;
  if (weights.length !== n) {
    throw new RangeError(`Problems.knapsackOptimum: ${n} values but ${weights.length} weights`);
  }
  if (!Number.isSafeInteger(capacity) || capacity < 0) {
    throw new RangeError(
      `Problems.knapsackOptimum: capacity must be an integer >= 0, got ${capacity}`,
    );
  }
  for (let i = 0; i < n; i++) {
    const w = weights[i]!;
    if (!Number.isSafeInteger(w) || w < 0) {
      throw new RangeError(
        `Problems.knapsackOptimum: weights[${i}] must be an integer >= 0, got ${w}`,
      );
    }
    if (!Number.isFinite(values[i]!)) {
      throw new RangeError(
        `Problems.knapsackOptimum: values[${i}] must be finite, got ${values[i]!}`,
      );
    }
  }
  // best[c] = best value using the items seen so far with total weight <= c.
  const best = new Float64Array(capacity + 1);
  for (let i = 0; i < n; i++) {
    const w = weights[i]!;
    const v = values[i]!;
    for (let c = capacity; c >= w; c--) {
      const take = best[c - w]! + v;
      if (take > best[c]!) best[c] = take;
    }
  }
  return best[capacity]!;
}

// ---------------------------------------------------------------------------
// Travelling salesman (minimise tour length)
// ---------------------------------------------------------------------------

/** A symmetric Euclidean TSP instance: city i at (x[i], y[i]); `optimum` is the best known tour length. */
export interface Tsp {
  readonly n: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly optimum: number;
}

// TSPLIB 95 berlin52 NODE_COORD_SECTION (52 locations in Berlin, Groetschel),
// as (x, y) pairs in city order 1..52.
const BERLIN52_XY: readonly number[] = [
  565, 575, 25, 185, 345, 750, 945, 685, 845, 655, 880, 660, 25, 230, 525, 1000, 580, 1175, 650,
  1130, 1605, 620, 1220, 580, 1465, 200, 1530, 5, 845, 680, 725, 370, 145, 665, 415, 635, 510, 875,
  560, 365, 300, 465, 520, 585, 480, 415, 835, 625, 975, 580, 1215, 245, 1320, 315, 1250, 400, 660,
  180, 410, 250, 420, 555, 575, 665, 1150, 1160, 700, 580, 685, 595, 685, 610, 770, 610, 795, 645,
  720, 635, 760, 650, 475, 960, 95, 260, 875, 920, 700, 500, 555, 815, 830, 485, 1170, 65, 830, 610,
  605, 625, 595, 360, 1340, 725, 1740, 245,
];

function berlin52Instance(): Tsp {
  const n = 52;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = BERLIN52_XY[2 * i]!;
    y[i] = BERLIN52_XY[2 * i + 1]!;
  }
  return { n, x, y, optimum: 7542 };
}

/**
 * TSPLIB berlin52: 52 cities, EUC_2D metric, proven optimum 7542. Use
 * `distanceMatrix` with it. Shared module data: do not write into its arrays.
 */
export const berlin52: Tsp = berlin52Instance();

/**
 * TSPLIB EUC_2D distances: `d[i·n + j] = Math.round(√((x_i−x_j)² + (y_i−y_j)²))`,
 * n×n row-major, symmetric, zero diagonal. Every distance is rounded to the
 * nearest integer (the TSPLIB rule, which berlin52's optimum 7542 assumes), so
 * points a fraction apart get 0 or 1: for your own coordinates, build the
 * matrix without rounding and pass it to `tourLength`, which takes any matrix:
 * `d[i * n + j] = Math.sqrt(dx * dx + dy * dy)` for every i, j into a
 * `new Float64Array(n * n)`. Throws `RangeError` unless `n` is an integer >= 1
 * and `x`, `y` both have length n. O(n²); allocates the matrix.
 */
export function distanceMatrix(t: Tsp): Float64Array {
  const { n, x, y } = t;
  if (!Number.isSafeInteger(n) || n < 1 || x.length !== n || y.length !== n) {
    throw new RangeError(
      `Problems.distanceMatrix: need integer n >= 1 with x, y of length n; got n=${n}, x.length=${x.length}, y.length=${y.length}`,
    );
  }
  const d = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = x[i]! - x[j]!;
      const dy = y[i]! - y[j]!;
      const v = Math.round(Math.sqrt(dx * dx + dy * dy));
      d[i * n + j] = v;
      d[j * n + i] = v;
    }
  }
  return d;
}

/**
 * Length of the closed tour `perm[0] → … → perm[n−1] → perm[0]` over the
 * row-major n×n matrix `dist`, where n = `perm.length`. Minimise. Throws
 * `RangeError` unless n >= 1 and `dist.length = n²`; does not check that
 * `perm` is a permutation (an out-of-range city gives NaN). O(n), no
 * allocation.
 */
export function tourLength(perm: Int32Array, dist: Float64Array): number {
  const n = perm.length;
  if (n < 1 || dist.length !== n * n) {
    throw new RangeError(
      `Problems.tourLength: need perm.length = n >= 1 and dist.length = n²; got perm.length=${n}, dist.length=${dist.length}`,
    );
  }
  let s = dist[perm[n - 1]! * n + perm[0]!]!;
  for (let i = 0; i + 1 < n; i++) s += dist[perm[i]! * n + perm[i + 1]!]!;
  return s;
}
