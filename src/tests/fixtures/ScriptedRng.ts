/**
 * ScriptedRng — an `Rng` that replays a fixed list of 64-bit outputs, for hand-computed operator tests.
 *
 * When to use: pin the exact draws an operator makes. `make([float(0.25),
 * int(3, 5)])` returns an Rng whose first `Random.float` is 0.25 and whose
 * next `Random.int(rng, 5)` is 3. The `int` word encodes the range too: the
 * same word under `int(rng, 4)` or `int(rng, 6)` gives a value other than 3
 * (or is rejected), so a test pins the range an operator draws from, not
 * just the value. `hi(v)` is the raw high word, for tests of `Random.int`
 * itself. Drawing past the end throws `RangeError`, so `used(rng)` plus that
 * throw pin the draw count too.
 *
 * Internal design: wraps `internal/RngCore.scripted`, which stores the words
 * as [hi, lo] uint32 pairs and replays them through the real `Random`
 * functions, so the test exercises production code paths.
 *
 * Design tradeoffs: words are bigints for readability in tests; the helpers
 * reject values that no output word can produce.
 *
 * Prior art: QuickCheck `Gen` replay, Hypothesis `ConjectureData` buffers.
 *
 * @example
 * ```ts
 * import * as ScriptedRng from "./ScriptedRng.ts";
 * const rng = ScriptedRng.make([ScriptedRng.float(0.5), ScriptedRng.int(2, 3)]);
 * ```
 */

import { scripted, scriptedUsed } from "../../internal/RngCore.ts";
import type { Rng } from "../../Random.ts";

const MASK64 = 0xffff_ffff_ffff_ffffn;

/** An Rng whose successive 64-bit outputs are `words` (each taken mod 2^64). */
export function make(words: readonly bigint[]): Rng {
  const pairs = new Uint32Array(words.length * 2);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]! & MASK64;
    pairs[2 * i] = Number(w >> 32n);
    pairs[2 * i + 1] = Number(w & 0xffff_ffffn);
  }
  return scripted(pairs);
}

/** The output word for which `Random.float` returns exactly `x`; x must be k/2^53 with 0 <= k < 2^53. */
export function float(x: number): bigint {
  const k = x * 2 ** 53;
  if (!Number.isInteger(k) || k < 0 || k >= 2 ** 53)
    throw new RangeError(`ScriptedRng.float: ${x} is not k/2^53 in [0, 1)`);
  return BigInt(k) << 11n;
}

/** The raw output word with high 32 bits `v` and low bits 0: `Random.int(rng, n)` returns `v mod n` when not rejected. */
export function hi(v: number): bigint {
  if (!Number.isInteger(v) || v < 0 || v >= 2 ** 32)
    throw new RangeError(`ScriptedRng.hi: ${v} is not a uint32`);
  return BigInt(v) << 32n;
}

const TWO32 = 2 ** 32;

/** What `Random.int(rng, m)` makes of high word `x` in one draw: the value, or -1 when x is rejected. */
function intOf(x: number, m: number): number {
  return x < Math.floor(TWO32 / m) * m ? x % m : -1;
}

/**
 * The output word for which `Random.int(rng, n)` returns `v` in one draw,
 * chosen so `Random.int(rng, n - 1)` and `Random.int(rng, n + 1)` do not
 * return `v` (they give another value or reject). The high word is
 * `n·k + v` for the largest k that keeps it below the rejection limit
 * `floor(2^32 / n)·n` and separates the neighbours. The one unavoidable
 * collision, n = 2 and v = 0 (int(rng, 1) is always 0), is allowed.
 */
export function int(v: number, n: number): bigint {
  if (!Number.isInteger(n) || n < 1 || n > TWO32)
    throw new RangeError(`ScriptedRng.int: n ${n} is not an integer in [1, 2^32]`);
  if (!Number.isInteger(v) || v < 0 || v >= n)
    throw new RangeError(`ScriptedRng.int: ${v} is not in [0, ${n})`);
  const top = Math.floor(TWO32 / n) - 1;
  for (let k = top; k >= 0 && k > top - 64; k--) {
    const x = n * k + v;
    const below = n - 1 < 1 || (n - 1 === 1 && v === 0) || intOf(x, n - 1) !== v;
    const above = n + 1 > TWO32 || intOf(x, n + 1) !== v;
    if (below && above) return BigInt(x) << 32n;
  }
  // Only reachable when n is so large that k has fewer than 64 values to try.
  return BigInt(n * top + v) << 32n;
}

/** Outputs consumed so far. */
export function used(rng: Rng): number {
  return scriptedUsed(rng);
}
