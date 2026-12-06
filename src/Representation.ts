/**
 * Representation — the four functions the engine may apply to a genome, and a contract checker.
 *
 * When to use: implement `Representation<G>` to evolve your own genome type
 * (a string, a tree, a record); the presets `genetic/BitString`,
 * `genetic/RealVector` and `genetic/Permutation` return one. Run `check` in
 * your tests before handing a custom representation to `GA.make`.
 *
 * Internal design: a record of four function fields (create, clone,
 * crossover, mutate) plus an optional `validate` for user-supplied genomes. The engine treats G as opaque and never reads it, so
 * one generic engine serves every genome type and compiles under scriptc.
 * `clone` and `crossover` receive `reuse`, a dead genome the engine owns,
 * which lets a representation recycle memory (zero steady-state allocation).
 *
 * Design tradeoffs: function fields in a non-union record, not a class or a
 * union arm, because scriptc lowers those (spec §6). `check` is a seeded
 * randomized contract test, not a proof: it catches parent mutation,
 * returning an input and unequal clones on the inputs it draws.
 *
 * Prior art: DEAP toolbox registration, jenetics `Codec`, pagmo problem UDP.
 *
 * @example
 * ```ts
 * import * as Representation from "genetic/Representation";
 * import * as Random from "genetic/Random";
 * const rep: Representation.Representation<number[]> = {
 *   create: (rng) => [Random.float(rng)],
 *   clone: (src) => src.slice(),
 *   crossover: (a, b, rng) => [Random.chance(rng, 0.5) ? a[0]! : b[0]!],
 *   mutate: (child, rng) => { child[0] = Random.float(rng); return child; },
 * };
 * const r = Representation.check(rep, (a, b) => a[0] === b[0], 1n);
 * console.log(String(r[0]));
 * ```
 */

import { type Rng, stream } from "./Random.ts";
import { err, ok, type Result } from "./Result.ts";

/** Everything the engine may do with a genome. The engine never reads G. */
export interface Representation<G> {
  /** A fresh random genome, drawing only from `rng`. */
  readonly create: (rng: Rng) => G;
  /**
   * A copy of `src`. MAY write into `reuse` (a dead genome from this
   * representation) and return it. MUST NOT return `src` itself.
   */
  readonly clone: (src: G, reuse: G | undefined) => G;
  /**
   * One child of `a` and `b`. MUST NOT modify `a` or `b`, and MUST NOT return
   * `a` or `b`. MAY write into `reuse` and return it.
   */
  readonly crossover: (a: G, b: G, rng: Rng, reuse: G | undefined) => G;
  /** Mutates the engine-owned `child`. May work in place and return it, or return a new genome. */
  readonly mutate: (child: G, rng: Rng) => G;
  /**
   * Optional: why `g` is not a genome of this representation (wrong length,
   * out of bounds, not a permutation), or undefined when it is. `GA.make`
   * runs it on every `Config.initial` genome and reports the first failure
   * as a ConfigError at `initial[i]`, so the operators only ever see valid
   * genomes. The presets implement it.
   */
  readonly validate?: ((g: G) => string | undefined) | undefined;
}

/** The first contract breach `check` found. */
export interface CheckFailure {
  /**
   * `threw`: an operator (or `equals`, attributed to the operator just run)
   * threw; `parent-modified`: crossover changed a parent; `returned-input`:
   * clone returned its source or crossover returned a parent;
   * `clone-unequal`: a clone is not `equals` to its source.
   */
  readonly code: "threw" | "parent-modified" | "returned-input" | "clone-unequal";
  readonly operator: "create" | "clone" | "crossover" | "mutate";
  /** Trial index; the trial draws from `Random.stream(seed, trial, 0)`. */
  readonly trial: number;
  /** The thrown value, only for code `threw`. */
  readonly cause?: unknown;
}

type Operator = CheckFailure["operator"];

function failure(code: CheckFailure["code"], operator: Operator, trial: number): CheckFailure {
  return { code, operator, trial };
}

/**
 * Whether `x` is the very object `y`: only reference values (objects and
 * functions) can alias. A value genome (a string, number, bigint) equal to
 * its source is a correct copy, not a returned input.
 */
function aliases<G>(x: G, y: G): boolean {
  const v: unknown = x;
  return x === y && ((typeof v === "object" && v !== null) || typeof v === "function");
}

/** One trial; returns the failure or undefined. `at.op` tracks the operator for `threw`. */
function trialOnce<G>(
  rep: Representation<G>,
  equals: (a: G, b: G) => boolean,
  rng: Rng,
  t: number,
  at: { op: Operator },
): CheckFailure | undefined {
  at.op = "create";
  const a = rep.create(rng);
  const b = rep.create(rng);
  at.op = "clone";
  const ac = rep.clone(a, undefined);
  const bc = rep.clone(b, undefined);
  if (aliases(ac, a) || aliases(bc, b)) return failure("returned-input", "clone", t);
  if (!equals(ac, a) || !equals(bc, b)) return failure("clone-unequal", "clone", t);
  at.op = "crossover";
  const c = rep.crossover(a, b, rng, undefined);
  if (!equals(a, ac) || !equals(b, bc)) return failure("parent-modified", "crossover", t);
  if (aliases(c, a) || aliases(c, b)) return failure("returned-input", "crossover", t);
  at.op = "clone";
  const d = rep.clone(c, undefined);
  if (aliases(d, c)) return failure("returned-input", "clone", t);
  if (!equals(d, c)) return failure("clone-unequal", "clone", t);
  const e = rep.clone(a, d);
  if (aliases(e, a)) return failure("returned-input", "clone", t);
  if (!equals(e, a)) return failure("clone-unequal", "clone", t);
  at.op = "crossover";
  const f = rep.crossover(a, b, rng, e);
  if (!equals(a, ac) || !equals(b, bc)) return failure("parent-modified", "crossover", t);
  if (aliases(f, a) || aliases(f, b)) return failure("returned-input", "crossover", t);
  at.op = "mutate";
  rep.mutate(f, rng);
  return undefined;
}

/**
 * Runs each operator on `trials` random inputs (default 100) and checks the
 * contract documented on `Representation`. Trial t draws from
 * `Random.stream(seed, t, 0)`: create a, b; clone both; crossover without
 * reuse; clone the child; clone a into that clone (reuse path); crossover
 * into it (reuse path); mutate. Returns `Ok(true)` or the first failure.
 * Throws `RangeError` unless trials is an integer >= 1 or if seed < 0.
 */
export function check<G>(
  rep: Representation<G>,
  equals: (a: G, b: G) => boolean,
  seed: bigint,
  trials?: number | undefined,
): Result<true, CheckFailure> {
  const n = trials ?? 100;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`Representation.check: trials must be an integer >= 1, got ${n}`);
  }
  const at: { op: Operator } = { op: "create" };
  for (let t = 0; t < n; t++) {
    const rng = stream(seed, t, 0);
    try {
      const f = trialOnce(rep, equals, rng, t, at);
      if (f !== undefined) return err(f);
    } catch (cause) {
      return err({ code: "threw", operator: at.op, trial: t, cause });
    }
  }
  return ok<true>(true);
}
