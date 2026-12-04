/**
 * Unreachable — exhaustiveness guard for `switch` over a closed union.
 *
 * When to use: `default: return unreachable(x)` after every case of a
 * `kind` union, so adding a variant without handling it is a type error.
 *
 * Internal design: one function typed `(never) => never`; at run time it
 * throws `TypeError` naming the value, which only happens when untyped
 * callers pass a value outside the union.
 *
 * Design tradeoffs: a local copy of `@dolphin278/vjuga/FunctionUtils`
 * `unreachable` so genetic keeps zero runtime dependencies.
 *
 * Prior art: TypeScript handbook exhaustiveness checking.
 *
 * @example
 * ```ts
 * import { unreachable } from "./Unreachable.ts";
 * type K = { readonly kind: "a" };
 * function f(k: K): number { switch (k.kind) { case "a": return 1; default: return unreachable(k.kind); } }
 * ```
 */

/** Throws `TypeError` naming `value`; the `never` parameter makes a missing case a compile error. */
export function unreachable(value: never): never {
  throw new TypeError(`unreachable: unexpected value ${String(value)}`);
}
