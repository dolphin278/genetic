/**
 * ScriptedRng — an `Rng` that replays a fixed list of 64-bit outputs, for hand-computed operator tests.
 *
 * When to use: pin the exact draws an operator makes. `make([float(0.25),
 * int(3)])` returns an Rng whose first `Random.float` is 0.25 and whose
 * next `Random.int(rng, n)` is 3 for any n > 3. Drawing past the end throws
 * `RangeError`, so `used(rng)` plus that throw pin the draw count too.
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
 * const rng = ScriptedRng.make([ScriptedRng.float(0.5), ScriptedRng.int(2)]);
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

/** The output word for which `Random.int(rng, n)` returns `v` for every n > v (high word = v, never rejected). */
export function int(v: number): bigint {
  if (!Number.isInteger(v) || v < 0 || v >= 2 ** 32)
    throw new RangeError(`ScriptedRng.int: ${v} is not a uint32`);
  return BigInt(v) << 32n;
}

/** Outputs consumed so far. */
export function used(rng: Rng): number {
  return scriptedUsed(rng);
}
