/**
 * StopCheck — the one rule set for a valid `Stop`, shared by its constructors and the drivers.
 *
 * When to use: `Stop.*` constructors call it on the record they build, and
 * `GA.run`/`steps`/`runAsync` call it on every entry of `until` when a run
 * starts, so a hand-built `{ kind: "time", ms: NaN }` is rejected as early as
 * `Stop.time(NaN)` is.
 *
 * Internal design: one `switch` on `kind` returning the problem as text
 * (`"ms must be finite and > 0, got NaN"`) or undefined; callers prefix it
 * with their own name and throw `RangeError`.
 *
 * Design tradeoffs: reads the record as `unknown` fields, so untyped callers
 * (a missing field, a string number, an unknown kind) get a message instead
 * of a silent infinite run.
 *
 * Prior art: `Selection.validate`.
 *
 * @example
 * ```ts
 * import { stopProblem } from "./StopCheck.ts";
 * console.log(stopProblem({ kind: "time", ms: 5 }) === undefined);
 * ```
 */

import type { Stop } from "../Stop.ts";
import { show } from "./Check.ts";

function isInt(x: unknown, min: number): boolean {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= min;
}

function isFinite(x: unknown): boolean {
  return typeof x === "number" && Number.isFinite(x);
}

/** Why `s` is not a valid Stop, or undefined when it is. O(1), allocates only the message. */
export function stopProblem(s: Stop): string | undefined {
  const r: unknown = s;
  if (typeof r !== "object" || r === null) return `must be a Stop record, got ${show(r)}`;
  switch (s.kind) {
    case "generations":
      return isInt(s.n, 0) ? undefined : `n must be an integer >= 0, got ${show(s.n)}`;
    case "evaluations":
      return isInt(s.n, 1) ? undefined : `n must be an integer >= 1, got ${show(s.n)}`;
    case "target":
      return isFinite(s.fitness) ? undefined : `fitness must be finite, got ${show(s.fitness)}`;
    case "stagnation":
      if (!isInt(s.generations, 1))
        return `generations must be an integer >= 1, got ${show(s.generations)}`;
      return isFinite(s.epsilon) && s.epsilon >= 0
        ? undefined
        : `epsilon must be finite and >= 0, got ${show(s.epsilon)}`;
    case "time":
      return isFinite(s.ms) && s.ms > 0
        ? undefined
        : `ms must be finite and > 0, got ${show(s.ms)}`;
    default:
      return badKind(s);
  }
}

/** A `kind` outside the union (reachable only from untyped callers). */
function badKind(s: never): string {
  const bad: { readonly kind: unknown } = s;
  return `kind must be "generations", "evaluations", "target", "stagnation" or "time", got ${show(bad.kind)}`;
}
