/**
 * RealVector — a bounded real vector genome (`Float64Array`) with Gaussian/polynomial mutation and SBX/blend/uniform crossover.
 *
 * When to use: continuous optimisation in a box (Rastrigin, Rosenbrock,
 * tuning d real parameters). `make({ lower, upper })` or `make(box(d, lo, hi))`
 * gives a `Representation<Float64Array>` the GA engine accepts as is.
 *
 * Internal design: `make` copies the bounds into `Float64Array`s, validates
 * every parameter once and picks one closure per operator kind. Every
 * operator leaves each gene in [lower, upper]: SBX and polynomial clamp,
 * Gaussian and blend apply the configured repair (`reflect` by default).
 * All powers and logs go through `internal/DetMath`, so a seed gives the
 * same vectors bit for bit on every runtime. `clone`/`crossover` write into
 * `reuse` when it is a distinct genome of dimension d.
 *
 * Design tradeoffs: per-gene rate (default 1/d) rather than a whole-vector
 * step; Gaussian sigma is relative to each dimension's span. Genes outside
 * the bounds (only possible from user-supplied initial genomes) are clamped
 * before SBX and polynomial read them; non-finite results repair to bounds.
 *
 * Prior art: Deb & Agrawal 1995 (SBX), Deb & Goyal 1996 (polynomial
 * mutation, pymoo bounded form), Eshelman & Schaffer 1993 (BLX-alpha).
 *
 * @example
 * ```ts
 * import * as RealVector from "genetic/RealVector";
 * import * as Random from "genetic/Random";
 * const rep = RealVector.makeExn(RealVector.box(3, -5.12, 5.12));
 * const rng = Random.stream(1n, 0, 0);
 * const x = rep.mutate(rep.crossover(rep.create(rng), rep.create(rng), rng, undefined), rng);
 * console.log(String(x[0]), String(x.length));
 * ```
 */

import { arrayLike, arrayType, numberType, show } from "./internal/Check.ts";
import { pow } from "./internal/DetMath.ts";
import { chance, float, gaussian as normal, type Rng } from "./Random.ts";
import type { Representation } from "./Representation.ts";
import { type ConfigError, configError, err, ok, orThrow, type Result } from "./Result.ts";

/**
 * `gaussian`: each gene with probability `rate` (default 1/d) moves by
 * `sigma · span · N(0, 1)` (sigma default 0.1, finite > 0), then repair.
 * `polynomial`: Deb-Goyal bounded polynomial mutation, distribution index
 * `eta` (default 20, finite >= 0), per-gene `rate` (default 1/d).
 */
export type RealMutation =
  | {
      readonly kind: "gaussian";
      readonly sigma?: number | undefined;
      readonly rate?: number | undefined;
    }
  | {
      readonly kind: "polynomial";
      readonly eta?: number | undefined;
      readonly rate?: number | undefined;
    };

/**
 * `sbx`: bounded simulated binary crossover, `eta` default 15 (finite >= 0).
 * `blend`: BLX-alpha, `alpha` default 0.5 (finite >= 0), then repair.
 * `uniform`: each gene from either parent with probability 1/2.
 */
export type RealCrossover =
  | { readonly kind: "sbx"; readonly eta?: number | undefined }
  | { readonly kind: "blend"; readonly alpha?: number | undefined }
  | { readonly kind: "uniform" };

/** How an out-of-bounds gene returns to [lower, upper]: mirror at the bound, or clamp to it. */
export type Repair = "reflect" | "clamp";

export interface RealVectorConfig {
  /** Same length as `upper` (the dimension d >= 1); finite; `lower[i] < upper[i]`. */
  readonly lower: readonly number[];
  /** Finite; `2 · (upper[i] - lower[i])` must be finite. */
  readonly upper: readonly number[];
  /** Default `{ kind: "polynomial" }`. */
  readonly mutation?: RealMutation | undefined;
  /** Default `{ kind: "sbx" }`. */
  readonly crossover?: RealCrossover | undefined;
  /** Default `"reflect"`. */
  readonly repair?: Repair | undefined;
}

type Mutate = (child: Float64Array, rng: Rng) => Float64Array;
type Cross = (
  a: Float64Array,
  b: Float64Array,
  rng: Rng,
  reuse: Float64Array | undefined,
) => Float64Array;
type Fix = (x: number, i: number) => number;

/** Validated, copied bounds shared by every closure of one instance. */
interface Bounds {
  readonly d: number;
  readonly lo: Float64Array;
  readonly hi: Float64Array;
  readonly span: Float64Array;
}

function clampTo(x: number, lo: number, hi: number): number {
  // NaN compares false both ways; send it to lo so a gene is never NaN.
  if (x >= lo) return x <= hi ? x : hi;
  return lo;
}

function clampFix(b: Bounds): Fix {
  const { lo, hi } = b;
  return (x, i) => clampTo(x, lo[i]!, hi[i]!);
}

/** Mirror at the bounds with period 2·span (`%` is exact in IEEE), then clamp the rounding residue. */
function reflectFix(b: Bounds): Fix {
  const { lo, hi, span } = b;
  return (x, i) => {
    const l = lo[i]!;
    const h = hi[i]!;
    if (x >= l && x <= h) return x;
    if (!Number.isFinite(x)) return clampTo(x, l, h);
    const p = 2 * span[i]!;
    let t = (x - l) % p;
    if (t < 0) t += p;
    return clampTo(t <= span[i]! ? l + t : l + p - t, l, h);
  };
}

function target(
  d: number,
  reuse: Float64Array | undefined,
  a: Float64Array,
  b: Float64Array,
): Float64Array {
  return reuse !== undefined && reuse.length === d && reuse !== a && reuse !== b
    ? reuse
    : new Float64Array(d);
}

function gaussianMutation(b: Bounds, sigma: number, rate: number, fix: Fix): Mutate {
  const { d, span } = b;
  return (x, rng) => {
    for (let i = 0; i < d; i++) {
      if (chance(rng, rate)) x[i] = x[i]! + sigma * span[i]! * normal(rng);
    }
    for (let i = 0; i < d; i++) x[i] = fix(x[i]!, i);
    return x;
  };
}

/** Deb-Goyal bounded polynomial mutation (pymoo `PM`). */
function polynomialMutation(b: Bounds, eta: number, rate: number): Mutate {
  const { d, lo, hi, span } = b;
  const mp = 1 / (eta + 1);
  return (x, rng) => {
    for (let i = 0; i < d; i++) {
      if (!chance(rng, rate)) continue;
      const l = lo[i]!;
      const h = hi[i]!;
      const s = span[i]!;
      const xi = clampTo(x[i]!, l, h);
      const u = float(rng);
      let dq: number;
      if (u < 0.5) {
        const val = 2 * u + (1 - 2 * u) * pow(1 - (xi - l) / s, eta + 1);
        dq = pow(val, mp) - 1;
      } else {
        const val = 2 * (1 - u) + 2 * (u - 0.5) * pow(1 - (h - xi) / s, eta + 1);
        dq = 1 - pow(val, mp);
      }
      x[i] = clampTo(xi + dq * s, l, h);
    }
    return x;
  };
}

/** Bounded SBX as in Deb's NSGA-II C code (`realcross`), one child, same `u` for both candidates. */
function sbx(b: Bounds, eta: number): Cross {
  const { d, lo, hi } = b;
  const e1 = eta + 1;
  const inv = 1 / e1;
  return (pa, pb, rng, reuse) => {
    const out = target(d, reuse, pa, pb);
    for (let i = 0; i < d; i++) {
      const ai = pa[i]!;
      const bi = pb[i]!;
      if (!(chance(rng, 0.5) && Math.abs(ai - bi) > 1e-14)) {
        out[i] = ai;
        continue;
      }
      const l = lo[i]!;
      const h = hi[i]!;
      const y1 = clampTo(Math.min(ai, bi), l, h);
      const y2 = clampTo(Math.max(ai, bi), l, h);
      const u = float(rng);
      const dy = y2 - y1;
      let c1 = y1;
      let c2 = y2;
      // Both parents clamped to the same bound: nothing to spread.
      if (dy > 0) {
        // Midpoint and half-spread apart: y1 + y2 overflows near ±1.8e308. Halving is
        // exact, so for every other input this equals Deb's 0.5·(y1 + y2 ∓ β·dy) bit for bit.
        const mid = 0.5 * y1 + 0.5 * y2;
        const half = 0.5 * dy;
        c1 = mid - betaQ(1 + (2 * (y1 - l)) / dy, u, e1, inv) * half;
        c2 = mid + betaQ(1 + (2 * (h - y2)) / dy, u, e1, inv) * half;
      }
      c1 = clampTo(c1, l, h);
      c2 = clampTo(c2, l, h);
      out[i] = chance(rng, 0.5) ? c1 : c2;
    }
    return out;
  };
}

function betaQ(beta: number, u: number, e1: number, inv: number): number {
  const alpha = 2 - pow(beta, -e1);
  const ua = u * alpha;
  return u <= 1 / alpha ? pow(ua, inv) : pow(1 / (2 - ua), inv);
}

function blend(b: Bounds, alpha: number, fix: Fix): Cross {
  const { d } = b;
  return (pa, pb, rng, reuse) => {
    const out = target(d, reuse, pa, pb);
    for (let i = 0; i < d; i++) {
      const ai = pa[i]!;
      const bi = pb[i]!;
      const dist = Math.abs(ai - bi);
      out[i] = fix(Math.min(ai, bi) - alpha * dist + float(rng) * (dist + 2 * alpha * dist), i);
    }
    return out;
  };
}

function uniform(b: Bounds): Cross {
  const { d } = b;
  return (pa, pb, rng, reuse) => {
    const out = target(d, reuse, pa, pb);
    for (let i = 0; i < d; i++) out[i] = chance(rng, 0.5) ? pa[i]! : pb[i]!;
    return out;
  };
}

function bounds(c: RealVectorConfig): Result<Bounds, ConfigError> {
  const shapeErr = arrayType(c.lower, "lower") ?? arrayType(c.upper, "upper");
  if (shapeErr !== undefined) return err(shapeErr);
  const d = c.lower.length;
  if (d === 0)
    return err(configError("empty", "lower", "lower must have at least 1 element, got 0"));
  if (c.upper.length !== d) {
    return err(
      configError(
        "length-mismatch",
        "upper",
        `upper must have length ${d} (the length of lower), got ${c.upper.length}`,
      ),
    );
  }
  const lo = new Float64Array(d);
  const hi = new Float64Array(d);
  const span = new Float64Array(d);
  for (let i = 0; i < d; i++) {
    const l = c.lower[i]!;
    const h = c.upper[i]!;
    const tErr = numberType(l, `lower[${i}]`) ?? numberType(h, `upper[${i}]`);
    if (tErr !== undefined) return err(tErr);
    if (!Number.isFinite(l)) {
      return err(configError("not-finite", `lower[${i}]`, `lower[${i}] must be finite, got ${l}`));
    }
    if (!Number.isFinite(h)) {
      return err(configError("not-finite", `upper[${i}]`, `upper[${i}] must be finite, got ${h}`));
    }
    if (!(l < h) || !Number.isFinite(2 * (h - l))) {
      return err(
        configError(
          "out-of-range",
          `upper[${i}]`,
          `upper[${i}] must exceed lower[${i}] = ${l} by a finite span, got ${h}`,
        ),
      );
    }
    lo[i] = l;
    hi[i] = h;
    span[i] = h - l;
  }
  return ok({ d, lo, hi, span });
}

function inUnit(p: number, path: string): ConfigError | undefined {
  const t = numberType(p, path);
  if (t !== undefined) return t;
  if (!Number.isFinite(p))
    return configError("not-finite", path, `${path} must be finite, got ${p}`);
  if (p < 0 || p > 1)
    return configError("out-of-range", path, `${path} must be in [0, 1], got ${p}`);
  return undefined;
}

/** A finite value >= 0 (or > 0 when `strict`). */
function nonNegative(v: number, path: string, strict: boolean): ConfigError | undefined {
  const t = numberType(v, path);
  if (t !== undefined) return t;
  if (!Number.isFinite(v))
    return configError("not-finite", path, `${path} must be finite, got ${v}`);
  if (strict ? v <= 0 : v < 0) {
    return configError("out-of-range", path, `${path} must be ${strict ? ">" : ">="} 0, got ${v}`);
  }
  return undefined;
}

function invalidKind(path: string, value: { readonly kind: string }, allowed: string): ConfigError {
  return configError(
    "invalid-choice",
    path,
    `${path} must be one of ${allowed}, got ${value.kind}`,
  );
}

/**
 * A real-vector representation, or the first invalid field as a
 * `ConfigError` (in order: `lower`, `upper`, `lower[i]`/`upper[i]`,
 * `repair`, `mutation.*`, `crossover.*`). Copies the bounds; allocates
 * three `Float64Array(d)` once. `create` draws `lower + float·span` per gene.
 */
export function make(c: RealVectorConfig): Result<Representation<Float64Array>, ConfigError> {
  const br = bounds(c);
  if (!br[0]) return br;
  const b = br[1];
  const { d, lo, hi, span } = b;

  const repair = c.repair ?? "reflect";
  let fix: Fix;
  switch (repair) {
    case "reflect":
      fix = reflectFix(b);
      break;
    case "clamp":
      fix = clampFix(b);
      break;
    default:
      return err(
        configError(
          "invalid-choice",
          "repair",
          `repair must be one of "reflect", "clamp", got ${String(repair)}`,
        ),
      );
  }

  const m = c.mutation ?? { kind: "polynomial" };
  let mutate: Mutate;
  switch (m.kind) {
    case "gaussian": {
      const sigma = m.sigma ?? 0.1;
      const rate = m.rate ?? 1 / d;
      const e = nonNegative(sigma, "mutation.sigma", true) ?? inUnit(rate, "mutation.rate");
      if (e !== undefined) return err(e);
      mutate = gaussianMutation(b, sigma, rate, fix);
      break;
    }
    case "polynomial": {
      const eta = m.eta ?? 20;
      const rate = m.rate ?? 1 / d;
      const e = nonNegative(eta, "mutation.eta", false) ?? inUnit(rate, "mutation.rate");
      if (e !== undefined) return err(e);
      mutate = polynomialMutation(b, eta, rate);
      break;
    }
    default:
      return err(invalidKind("mutation.kind", m, '"gaussian", "polynomial"'));
  }

  const x = c.crossover ?? { kind: "sbx" };
  let crossover: Cross;
  switch (x.kind) {
    case "sbx": {
      const eta = x.eta ?? 15;
      const e = nonNegative(eta, "crossover.eta", false);
      if (e !== undefined) return err(e);
      crossover = sbx(b, eta);
      break;
    }
    case "blend": {
      const alpha = x.alpha ?? 0.5;
      const e = nonNegative(alpha, "crossover.alpha", false);
      if (e !== undefined) return err(e);
      crossover = blend(b, alpha, fix);
      break;
    }
    case "uniform":
      crossover = uniform(b);
      break;
    default:
      return err(invalidKind("crossover.kind", x, '"sbx", "blend", "uniform"'));
  }

  const rep: Representation<Float64Array> = {
    create: (rng) => {
      const g = new Float64Array(d);
      for (let i = 0; i < d; i++) g[i] = lo[i]! + float(rng) * span[i]!;
      return g;
    },
    clone: (src, reuse) => {
      const out =
        reuse !== undefined && reuse.length === d && reuse !== src ? reuse : new Float64Array(d);
      out.set(src);
      return out;
    },
    crossover,
    mutate,
    validate: (g) => {
      if (!arrayLike(g)) return `must be a Float64Array or number array, got ${show(g)}`;
      if (g.length !== d) return `must have length ${d}, got ${g.length}`;
      for (let i = 0; i < d; i++) {
        const gene = g[i]!;
        // A JavaScript `true` or "0.5" would pass the range test and be coerced on clone.
        if (typeof gene !== "number") return `gene ${i} must be a number, got ${show(gene)}`;
        if (!(gene >= lo[i]! && gene <= hi[i]!)) {
          return `gene ${i} must be in [${lo[i]!}, ${hi[i]!}], got ${gene}`;
        }
      }
      return undefined;
    },
  };
  return ok(rep);
}

/** `make` that throws `RangeError(message, { cause: ConfigError })` on a bad config. */
export function makeExn(c: RealVectorConfig): Representation<Float64Array> {
  return orThrow(make(c));
}

/**
 * Config with `lower`/`upper` repeated `dimension` times; validation happens
 * in `make`. A dimension that is not a positive safe integer gives empty
 * bounds, which `make` rejects with code `empty`. Allocates two arrays.
 */
export function box(dimension: number, lower: number, upper: number): RealVectorConfig {
  const n = Number.isSafeInteger(dimension) && dimension > 0 ? dimension : 0;
  const lo: number[] = [];
  const hi: number[] = [];
  for (let i = 0; i < n; i++) {
    lo.push(lower);
    hi.push(upper);
  }
  return { lower: lo, upper: hi };
}
