/**
 * Stop — stop conditions for a GA run, as plain data.
 *
 * When to use: build the `until` list passed to `GA.run`, `GA.steps` or
 * `GA.runAsync`. The list means "any of them": the engine checks them in
 * list order after each generation and the first that fires names the
 * `stopReason`.
 *
 * Internal design: `Stop` is a union of records discriminated by `kind`;
 * the constructors validate their argument and allocate one record. The
 * engine owns the checking logic (exhaustive `switch` on `kind`), so a Stop
 * holds no closures and stays printable, comparable and scriptc-friendly.
 *
 * Design tradeoffs: constructors throw `RangeError` instead of returning a
 * Result because their arguments are literals in user code (a programmer
 * error), and a silent bad stop is an infinite run. No custom predicates in
 * v1: `onStep` returning `false` covers them.
 *
 * Prior art: DEAP `ngen`, pymoo termination criteria, jenetics `limit`.
 *
 * @example
 * ```ts
 * import * as Stop from "genetic/Stop";
 * const until = [Stop.target(100), Stop.generations(1_000), Stop.stagnation(50, 1e-9)];
 * console.log(until.map((s) => s.kind).join(","));
 * ```
 */

/** One stop condition. A list of them means "stop when any fires". */
export type Stop =
  /** Fires when generation >= n. */
  | { readonly kind: "generations"; readonly n: number }
  /** Fires when evaluations >= n (may overshoot by less than one batch). */
  | { readonly kind: "evaluations"; readonly n: number }
  /** Fires when the feasible best-ever reaches `fitness`: >= when maximizing, <= when minimizing. */
  | { readonly kind: "target"; readonly fitness: number }
  /** Fires after `generations` generations without the best-ever improving by more than `epsilon`. */
  | { readonly kind: "stagnation"; readonly generations: number; readonly epsilon: number }
  /** Fires when clock() - start >= ms, by the engine's injected clock. */
  | { readonly kind: "time"; readonly ms: number };

/** Why a run ended: a Stop kind, an `onStep` hook returning false, or an abort signal. */
export type StopReason = Stop["kind"] | "hook" | "aborted";

/** Stop when generation >= n. Throws `RangeError` unless n is an integer >= 0. */
export function generations(n: number): Stop {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`Stop.generations: n must be an integer >= 0, got ${n}`);
  }
  return { kind: "generations", n };
}

/** Stop when evaluations >= n. Throws `RangeError` unless n is an integer >= 1. */
export function evaluations(n: number): Stop {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`Stop.evaluations: n must be an integer >= 1, got ${n}`);
  }
  return { kind: "evaluations", n };
}

/** Stop when the feasible best-ever fitness reaches `fitness`. Throws `RangeError` unless finite. */
export function target(fitness: number): Stop {
  if (!Number.isFinite(fitness)) {
    throw new RangeError(`Stop.target: fitness must be finite, got ${fitness}`);
  }
  return { kind: "target", fitness };
}

/**
 * Stop after `generations` generations in which the best-ever did not improve
 * by more than `epsilon` (default 0). Throws `RangeError` unless generations
 * is an integer >= 1 and epsilon is finite and >= 0.
 */
export function stagnation(generations: number, epsilon?: number | undefined): Stop {
  if (!Number.isSafeInteger(generations) || generations < 1) {
    throw new RangeError(
      `Stop.stagnation: generations must be an integer >= 1, got ${generations}`,
    );
  }
  const eps = epsilon ?? 0;
  if (!Number.isFinite(eps) || eps < 0) {
    throw new RangeError(`Stop.stagnation: epsilon must be finite and >= 0, got ${eps}`);
  }
  return { kind: "stagnation", generations, epsilon: eps };
}

/** Stop when the engine clock has advanced by >= ms since `make`. Throws `RangeError` unless finite and > 0. */
export function time(ms: number): Stop {
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new RangeError(`Stop.time: ms must be finite and > 0, got ${ms}`);
  }
  return { kind: "time", ms };
}
