/**
 * Result — the tuple success/failure type every genetic `make` returns.
 *
 * When to use: check a configuration without exceptions (`make` returns
 * `Result<X, ConfigError>`), or unwrap one with `orThrow` (what every `makeExn`
 * does). Programmer errors elsewhere still throw `RangeError`/`TypeError`.
 *
 * Internal design: `Ok<T>` is `readonly [true, T]` and `Err<E>` is
 * `readonly [false, E]`; callers branch on `r[0]` and read `r[1]`. One tuple
 * shape for every T and E keeps call sites monomorphic.
 *
 * Design tradeoffs: the type is declared here rather than imported so genetic
 * has zero runtime dependencies. It is structural, so it is assignable to and
 * from `@dolphin278/vjuga/Result` without either package importing the other.
 * `ConfigError` is one record for every module (code + path + message) instead
 * of a per-module string union, so a UI can point at the bad field.
 *
 * Prior art: Rust `Result`, `@dolphin278/vjuga/Result`.
 *
 * @example
 * ```ts
 * import * as Result from "genetic/Result";
 * const r: Result.Result<number, Result.ConfigError> = Result.ok(3);
 * if (r[0]) console.log(r[1] + 1);
 * console.log(Result.orThrow(r));
 * ```
 */

export type Ok<T> = readonly [true, T];
export type Err<E> = readonly [false, E];
export type Result<T, E> = Ok<T> | Err<E>;

/** Wraps a success value. Allocates one 2-element array. */
export function ok<T>(value: T): Ok<T> {
  return [true, value];
}

/** Wraps a failure payload. Allocates one 2-element array. */
export function err<E>(error: E): Err<E> {
  return [false, error];
}

/** Why a configuration value was rejected. */
export type ConfigErrorCode =
  | "not-integer"
  | "out-of-range"
  | "not-finite"
  | "length-mismatch"
  | "empty"
  | "invalid-choice"
  | "missing"
  /** The field has the wrong JavaScript type (e.g. `"10"` for a number, `42` for `42n`). */
  | "invalid-type"
  /** A genome in `initial` failed `Representation.validate` (the message says why). */
  | "invalid-genome";

/** A rejected configuration field: machine code, field path, human message naming the bad value. */
export interface ConfigError {
  readonly code: ConfigErrorCode;
  /** Field path such as `"populationSize"`, `"upper[3]"`, `"selection.size"`. */
  readonly path: string;
  /** Names the bad value: `"populationSize must be an integer >= 2, got 1.5"`. */
  readonly message: string;
}

/** Builds a `ConfigError` record (single construction site keeps one shape). */
export function configError(code: ConfigErrorCode, path: string, message: string): ConfigError {
  return { code, path, message };
}

/**
 * Returns the Ok value, or throws `RangeError(error.message, { cause: error })`.
 * Every `makeExn` is `make` followed by `orThrow`. O(1), no allocation on Ok.
 */
export function orThrow<T>(r: Result<T, ConfigError>): T {
  if (r[0]) return r[1];
  throw new RangeError(r[1].message, { cause: r[1] });
}
