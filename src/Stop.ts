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
 * The drivers validate every entry of `until` again when a run starts, so a
 * hand-built record obeys the same rules as a constructed one.
 *
 * Design tradeoffs: constructors (and drivers) throw `RangeError` instead of
 * returning a Result because their arguments are literals in user code (a
 * programmer error), and a silent bad stop is an infinite run. No custom
 * predicates in v1: `onStep` returning `"stop"` covers them.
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

import { stopProblem } from "./internal/StopCheck.ts";

/** One stop condition. A list of them means "stop when any fires". */
export type Stop =
  /** Fires when generation >= n. */
  | { readonly kind: "generations"; readonly n: number }
  /**
   * A scoring budget (generation 0 always runs, even past it): fires when the next round's scoring
   * would take evaluations past n. Generation 0 (N scorings) always runs, so
   * n < populationSize ends after generation 0 with N evaluations.
   */
  | { readonly kind: "evaluations"; readonly n: number }
  /** Fires when the feasible best-ever reaches `fitness`: >= when maximizing, <= when minimizing. */
  | { readonly kind: "target"; readonly fitness: number }
  /** Fires after `generations` generations without the best-ever improving by more than `epsilon`. */
  | { readonly kind: "stagnation"; readonly generations: number; readonly epsilon: number }
  /** Fires when clock() - start >= ms, by the engine's injected clock. */
  | { readonly kind: "time"; readonly ms: number };

/**
 * Why a run ended: a Stop kind, an `onStep` hook returning `"stop"`, an abort
 * signal, or `"converged"`: the search collapsed and can make no further
 * progress (`CMAES` engines only; no Stop in `until` asks for it).
 */
export type StopReason = Stop["kind"] | "hook" | "aborted" | "converged";

/** The `Stop` variant whose `kind` is `K`: what each constructor returns. */
export type StopOf<K extends Stop["kind"]> = Extract<Stop, { readonly kind: K }>;

/** The record `s`, or `RangeError("Stop.<kind>: <problem>")`. */
function checked<S extends Stop>(s: S): S {
  const problem = stopProblem(s);
  if (problem !== undefined) throw new RangeError(`Stop.${s.kind}: ${problem}`);
  return s;
}

/** Stop when generation >= n. Throws `RangeError` unless n is an integer >= 0. */
export function generations(n: number): StopOf<"generations"> {
  return checked({ kind: "generations", n });
}

/**
 * Stop before the round whose scoring would take evaluations past n, so a
 * run ends with evaluations <= n (and as close as whole rounds allow: each
 * round after generation 0 scores N - elitism genomes, or N under `plus`).
 * Generation 0 always runs: with n < populationSize the run ends after it,
 * at N evaluations. Throws `RangeError` unless n is an integer >= 1.
 */
export function evaluations(n: number): StopOf<"evaluations"> {
  return checked({ kind: "evaluations", n });
}

/** Stop when the feasible best-ever fitness reaches `fitness`. Throws `RangeError` unless finite. */
export function target(fitness: number): StopOf<"target"> {
  return checked({ kind: "target", fitness });
}

/**
 * Stop after `generations` generations in which the best-ever did not improve
 * by more than `epsilon` (default 0). Throws `RangeError` unless generations
 * is an integer >= 1 and epsilon is finite and >= 0.
 */
export function stagnation(
  generations: number,
  epsilon?: number | undefined,
): StopOf<"stagnation"> {
  return checked({ kind: "stagnation", generations, epsilon: epsilon ?? 0 });
}

/** Stop when the engine clock has advanced by >= ms since `make`. Throws `RangeError` unless finite and > 0. */
export function time(ms: number): StopOf<"time"> {
  return checked({ kind: "time", ms });
}
