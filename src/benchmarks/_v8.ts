/**
 * _v8 — V8 optimization-status helpers for benchmarks (active only under `node --allow-natives-syntax`).
 *
 * When to use: after a bench file's warm-up, `reportOptimizationStatus(fn,
 * "Module.fn")` prints whether V8 reached its top tier (TurboFan) or Maglev.
 * Without the flag it prints a "not active" line instead of failing.
 *
 * Internal design: `%GetOptimizationStatus` is reachable only through
 * `eval` because TypeScript forbids the `%` prefix; the bit masks follow
 * V8's `OptimizationStatus` enum (Node 24–26).
 *
 * Design tradeoffs: benchmark-only code; never imported by the library.
 *
 * Prior art: `@dolphin278/vjuga` src/benchmarks/_v8.ts.
 *
 * @example
 * ```ts
 * import { reportOptimizationStatus } from "./_v8.ts";
 * reportOptimizationStatus(Math.max, "Math.max");
 * ```
 */

/** Calls a function value; typed loosely because natives inspect any function. */
export type AnyFunction = (...args: never[]) => unknown;

/** `%GetOptimizationStatus(fn)`, or -1 when natives syntax is not enabled. */
export function getOptimizationStatus(fn: AnyFunction): number {
  void fn; // referenced inside the eval string
  try {
    // oxlint-disable-next-line no-eval
    return eval("%GetOptimizationStatus(fn)") as number; // cast-ok: natives return a number
  } catch {
    return -1;
  }
}

export const NEVER_OPTIMIZED = 2;
export const IS_OPTIMIZED = 16; // TurboFan / Turboshaft
export const IS_MAGLEV = 32;

/** Prints `[v8] label: optimized=… maglev=… neverOptimized=…`. */
export function reportOptimizationStatus(fn: AnyFunction, label: string): void {
  const s = getOptimizationStatus(fn);
  if (s === -1) {
    console.log(`[v8] ${label}: --allow-natives-syntax not active`);
    return;
  }
  console.log(
    `[v8] ${label}: status=${s} optimized=${(s & IS_OPTIMIZED) !== 0} maglev=${(s & IS_MAGLEV) !== 0} neverOptimized=${(s & NEVER_OPTIMIZED) !== 0}`,
  );
}

/** True when the process was started with `--smoke` (bench-smoke CI: run each body once, no timing). */
export const smoke: boolean = process.argv.includes("--smoke");
