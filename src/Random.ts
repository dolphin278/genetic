/**
 * Random — seeded, splittable random streams that give identical draws on every runtime.
 *
 * When to use: every random choice a genome operator or selection makes. Draw
 * only from the `Rng` you are handed, never `Math.random`, so a seed replays
 * the same run on Node, Bun, `bun --compile`, scriptc native and Bun AOT.
 *
 * Internal design: an `Rng` is a xoshiro256** state (eight int32 fields under
 * private symbols, `internal/RngCore`), seeded by SplitMix64. `stream(seed,
 * generation, lane)` derives a separate state per (generation, lane) from
 * a bigint hash, so the engine never stores an RNG cursor. bigint appears
 * only in `make`, `stream` and `entropySeed`, never per draw.
 *
 * Design tradeoffs: xoshiro256** (period 2^256 - 1, 64-bit output) beat
 * PCG-XSH-RR 32 in the scriptc/Node/Bun probe; `int` uses rejection on the
 * high 32 bits, so it is exactly unbiased and consumes one or more outputs;
 * every `float`/`int`/`chance` consumes at least one output, even `int(r, 1)`.
 * `gaussian` uses `DetMath.log`, not `Math.log`, so normals match bit for bit.
 * Zero dependencies: this replaces `@dolphin278/vjuga/PRNG`.
 *
 * Prior art: Blackman & Vigna 2018 (xoshiro256**, SplitMix64); Marsaglia &
 * Bray 1964 (polar method); Fisher–Yates / Durstenfeld shuffle.
 *
 * @example
 * ```ts
 * import * as Random from "genetic/Random";
 * const rng = Random.stream(42n, 0, 0);
 * const u = Random.float(rng);       // [0, 1)
 * const k = Random.int(rng, 6);      // 0..5
 * const z = Random.gaussian(rng);    // N(0, 1)
 * console.log(String(u), String(k), String(z));
 * ```
 */

import { lastLo, seeded, step } from "./internal/RngCore.ts";
import { log } from "./internal/DetMath.ts";

declare const kRng: unique symbol;
/**
 * A seeded random stream: an opaque handle with no readable state. Obtain
 * one from `make`, `stream` or `split`; never construct by hand.
 */
export interface Rng {
  readonly [kRng]: true;
}

const MASK64 = 0xffff_ffff_ffff_ffffn;
const TWO32 = 4294967296;

/** Upper/lower uint32 halves of a non-negative bigint, taken mod 2^64. */
function fromBigInt(seed: bigint): Rng {
  const v = seed & MASK64;
  return seeded(Number(v >> 32n), Number(v & 0xffff_ffffn));
}

/**
 * A generator seeded with `seed` mod 2^64. Throws `RangeError` for a negative
 * seed. Two calls with the same seed give the same draws. Allocates one state.
 */
export function make(seed: bigint): Rng {
  if (seed < 0n) throw new RangeError(`Random.make: seed must be >= 0, got ${seed}`);
  return fromBigInt(seed);
}

/** SplitMix64 finaliser on a bigint, masked to 64 bits after each multiply. */
function mix64(z: bigint): bigint {
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return z ^ (z >> 31n);
}

/** Odd constant added before the outer mix, so `stream(0n, 0, 0)` differs from `make(0n)` (the 64-bit golden ratio). */
const STREAM_OFFSET = 0x9e37_79b9_7f4a_7c15n;

/**
 * The stream for (seed, generation, lane):
 * `make(mix64((mix64(seed mod 2^64) + generation·0xD1B54A32D192ED03 +
 * lane·0x8CB92BA72F3D8DD7 + 0x9E3779B97F4A7C15) mod 2^64))`. The added odd
 * constant keeps every stream apart from `make(s)` for small seeds (without
 * it `stream(0n, 0, 0)` would equal `make(0n)`). Coordinates with lane 0 or
 * 1 never share a stream; others can: `stream(s, 1318876985, 189896883)`
 * equals `stream(s, 0, 0)` for every s (the weighted sum is 0 mod 2^64). Throws `RangeError` for a negative
 * seed, or a generation or lane that is not a non-negative safe integer.
 * O(1) bigint work per call; allocates one state.
 */
export function stream(seed: bigint, generation: number, lane: number): Rng {
  if (seed < 0n) throw new RangeError(`Random.stream: seed must be >= 0, got ${seed}`);
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new RangeError(
      `Random.stream: generation must be a non-negative integer, got ${generation}`,
    );
  }
  if (!Number.isSafeInteger(lane) || lane < 0) {
    throw new RangeError(`Random.stream: lane must be a non-negative integer, got ${lane}`);
  }
  const base = mix64(seed & MASK64);
  const mixed =
    (base +
      BigInt(generation) * 0xd1b5_4a32_d192_ed03n +
      BigInt(lane) * 0x8cb9_2ba7_2f3d_8dd7n +
      STREAM_OFFSET) &
    MASK64;
  return fromBigInt(mix64(mixed));
}

/**
 * A fresh 64-bit seed from `crypto.getRandomValues`. The only nondeterministic
 * function in genetic; report the seed so the run can be replayed.
 */
export function entropySeed(): bigint {
  // Two 32-bit words: scriptc has no BigUint64Array lowering (SC2020).
  const buf = new Uint32Array(2);
  crypto.getRandomValues(buf);
  return (BigInt(buf[0]!) << 32n) | BigInt(buf[1]!);
}

/**
 * An independent child stream: consumes one output of `rng` and seeds a new
 * xoshiro256** state from it through SplitMix64. Allocates one state.
 */
export function split(rng: Rng): Rng {
  const hi = step(rng);
  return seeded(hi >>> 0, lastLo() >>> 0);
}

/** Uniform in [0, 1) with 53 random bits (the top 53 bits of one output). O(1), no allocation. */
export function float(rng: Rng): number {
  const hi = step(rng) >>> 0;
  return (hi * 0x20_0000 + (lastLo() >>> 11)) / 0x20_0000_0000_0000;
}

/**
 * Uniform integer in [0, n), exactly unbiased: rejection sampling on the high
 * 32 bits of each output (rejects with probability (2^32 mod n) / 2^32 < n/2^32).
 * Throws `RangeError` unless n is an integer with 1 <= n <= 2^32.
 * O(1) expected, no allocation.
 */
export function int(rng: Rng, n: number): number {
  if (!(n >= 1 && n <= TWO32 && Math.floor(n) === n)) {
    throw new RangeError(`Random.int: n must be an integer in [1, 2^32], got ${n}`);
  }
  // floor(2^32 / n) and floor(x / n) are exact here (quotient error < 1/n).
  const limit = Math.floor(TWO32 / n) * n;
  for (;;) {
    const x = step(rng) >>> 0;
    if (x < limit) return x - Math.floor(x / n) * n;
  }
}

/** `float(rng) < p`: true with probability p for p in [0, 1]. Consumes one output. */
export function chance(rng: Rng, p: number): boolean {
  return float(rng) < p;
}

/**
 * Standard normal N(0, 1) by the Marsaglia polar method with `DetMath.log`;
 * the second normal of each accepted pair is discarded, so the draw count
 * per call depends only on the rejection loop. O(1) expected, no allocation.
 */
export function gaussian(rng: Rng): number {
  for (;;) {
    const u = 2 * float(rng) - 1;
    const v = 2 * float(rng) - 1;
    const s = u * u + v * v;
    if (s > 0 && s < 1) return u * Math.sqrt((-2 * log(s)) / s);
  }
}

/** Fisher–Yates in place: for i = n-1 down to 1, swap a[i] with a[int(rng, i + 1)]. O(n), no allocation. */
export function shuffle(rng: Rng, a: Int32Array): void {
  for (let i = a.length - 1; i > 0; i--) {
    const j = int(rng, i + 1);
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
}
