/**
 * Selection — parent selection over canonical lower-is-better scores, safe for any fitness sign.
 *
 * When to use: pass a `Selection` as `GA.Config.selection` (default
 * `tournament(2)`). `GA.make` validates it against the population size.
 *
 * Internal design: plain records discriminated by `kind`. The kernels that
 * apply them live in `internal/SelectionKernel` and never see raw fitness,
 * only canonical scores (lower is better, invalid = +Infinity) and
 * violations, so every scheme is safe for any fitness sign. Members equal
 * in (violation, score) are treated alike: a tournament keeps its first
 * draw, rank gives tied members the average of their ranks' weights.
 *
 * Design tradeoffs: roulette uses windowed weights `(worstValid - score) + δ`
 * recomputed every call, so negative, mixed-sign or minimised fitness cannot
 * crash or bias it (genetic 0.3 issue #10); invalid and infeasible members get
 * weight 0, and with no valid member it falls back to rank(2). Tournament
 * samples with replacement.
 *
 * Prior art: Goldberg & Deb 1991 (selection schemes); Baker 1985 (linear
 * ranking); Deb 2000 (feasibility-first comparison); Grefenstette 1986
 * (windowing).
 *
 * @example
 * ```ts
 * import * as Selection from "genetic/Selection";
 * const schemes: Selection.Selection[] = [Selection.tournament(3), Selection.rank(1.8), Selection.roulette()];
 * console.log(schemes.map((s) => s.kind).join(","));
 * ```
 */

/** A parent-selection scheme. Build one with the constructors below; `GA.make` validates it. */
export type Selection =
  /** Best of `size` uniform draws with replacement; integer 1..populationSize. */
  | { readonly kind: "tournament"; readonly size: number }
  /** Uniform over the best ceil(fraction·n) members (a product within 4 ulps of an integer counts as that integer); fraction in (0, 1]. */
  | { readonly kind: "truncation"; readonly fraction: number }
  /** Linear ranking: weight `pressure` for the best down to `2 - pressure` for the worst; [1, 2]. */
  | { readonly kind: "rank"; readonly pressure: number }
  /** Windowed fitness-proportional over valid members (feasible, finite). */
  | { readonly kind: "roulette" };

/** The `Selection` variant whose `kind` is `K`: what each constructor returns. */
export type SelectionOf<K extends Selection["kind"]> = Extract<Selection, { readonly kind: K }>;

/** Tournament of `size` (default 2). Not validated here: `GA.make` checks it. */
export function tournament(size?: number | undefined): SelectionOf<"tournament"> {
  return { kind: "tournament", size: size ?? 2 };
}

/** Truncation selection over the best `fraction` of the population. Not validated here. */
export function truncation(fraction: number): SelectionOf<"truncation"> {
  return { kind: "truncation", fraction };
}

/** Linear ranking with selection pressure `pressure` (default 1.5). Not validated here. */
export function rank(pressure?: number | undefined): SelectionOf<"rank"> {
  return { kind: "rank", pressure: pressure ?? 1.5 };
}

/** Windowed roulette wheel. */
export function roulette(): SelectionOf<"roulette"> {
  return { kind: "roulette" };
}
