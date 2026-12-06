/**
 * Check — the "wrong JavaScript type" guard every `make` runs before range checks.
 *
 * When to use: first check of a numeric, bigint or function config field, so
 * an untyped caller passing `"10"` or `42` (for `42n`) gets an `invalid-type`
 * ConfigError naming the field and the received type instead of a misleading
 * "got 10" or a raw `TypeError` deep inside the engine.
 *
 * Internal design: `typeof` tests plus `show`, which prints a value with its
 * type (`string "10"`, `number 42`). Typed callers never reach the error branch.
 *
 * Design tradeoffs: returns `ConfigError | undefined` like the other per-field
 * checks so `make` keeps its first-error-wins shape and allocates nothing on
 * the valid path.
 *
 * Prior art: `@dolphin278/vjuga/Schema` type errors.
 *
 * @example
 * ```ts
 * import { numberType } from "./Check.ts";
 * console.log(numberType(3, "length") === undefined);
 * ```
 */

import { configError, type ConfigError } from "../Result.ts";

/** A value with its type for an error message: `string "10"`, `number 42`, `bigint 42n`. */
export function show(value: unknown): string {
  switch (typeof value) {
    case "string":
      return `string ${JSON.stringify(value)}`;
    case "number":
      return `number ${String(value)}`;
    case "bigint":
      return `bigint ${String(value)}n`;
    case "boolean":
      return `boolean ${String(value)}`;
    case "undefined":
      return "undefined";
    case "function":
      return "a function";
    case "symbol":
      return "a symbol";
    default:
      return value === null ? "null" : Array.isArray(value) ? "an array" : "an object";
  }
}

/** `invalid-type` unless `value` is a number (NaN and ±Infinity pass: range checks report them). */
export function numberType(value: number, path: string): ConfigError | undefined {
  const v: unknown = value;
  if (typeof v === "number") return undefined;
  return configError("invalid-type", path, `${path} must be a number, got ${show(v)}`);
}

/**
 * Whether `value` is an array or a typed array (`ArrayBuffer.isView`; a
 * DataView passes too and then fails the caller's length check).
 * Representations check a JavaScript genome or bounds container with it
 * before reading `length`, so `null` or a number gets a ConfigError instead
 * of a `TypeError`. No `in` test: scriptc cannot compile one on an array.
 */
export function arrayLike(value: unknown): boolean {
  return Array.isArray(value) || ArrayBuffer.isView(value);
}

/** `invalid-type` unless `value` is array-like (see `arrayLike`). */
export function arrayType(value: unknown, path: string): ConfigError | undefined {
  if (arrayLike(value)) return undefined;
  return configError(
    "invalid-type",
    path,
    `${path} must be an array of numbers, got ${show(value)}`,
  );
}
