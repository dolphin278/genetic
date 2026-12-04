/**
 * RandomReference — slow bigint oracles for SplitMix64, xoshiro256** and `Random.stream`.
 *
 * When to use: tests compare the int32-halves implementation in
 * `internal/RngCore` and `Random` against these line-by-line transcriptions
 * of Vigna's reference C code (splitmix64.c, xoshiro256starstar.c).
 *
 * Internal design: every value is a bigint masked to 64 bits after each
 * operation; a state is a mutable 4-element bigint array.
 *
 * Design tradeoffs: clarity over speed (bigint allocates per operation).
 *
 * Prior art: https://prng.di.unimi.it/ reference implementations.
 *
 * @example
 * ```ts
 * import * as Ref from "./RandomReference.ts";
 * const s = Ref.seedXoshiro(42n);
 * const out = Ref.xoshiroNext(s);
 * ```
 */

const M = 0xffff_ffff_ffff_ffffn;

/** SplitMix64 finaliser (Stafford variant 13). */
export function mix64(z: bigint): bigint {
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & M;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & M;
  return z ^ (z >> 31n);
}

/** splitmix64.c: x += golden; return mix64(x). `state` is a 1-element holder. */
export function splitmixNext(state: bigint[]): bigint {
  state[0] = (state[0]! + 0x9e37_79b9_7f4a_7c15n) & M;
  return mix64(state[0]!);
}

function rotl(x: bigint, k: bigint): bigint {
  return ((x << k) | (x >> (64n - k))) & M;
}

/** xoshiro256starstar.c next(): returns the output and updates `s` in place. */
export function xoshiroNext(s: bigint[]): bigint {
  const result = (rotl((s[1]! * 5n) & M, 7n) * 9n) & M;
  const t = (s[1]! << 17n) & M;
  s[2] = s[2]! ^ s[0]!;
  s[3] = s[3]! ^ s[1]!;
  s[1] = s[1]! ^ s[2]!;
  s[0] = s[0]! ^ s[3]!;
  s[2] = s[2]! ^ t;
  s[3] = rotl(s[3]!, 45n);
  return result;
}

/** xoshiro256** state seeded with four SplitMix64 outputs from `seed` (mod 2^64). */
export function seedXoshiro(seed: bigint): bigint[] {
  const st = [seed & M];
  return [splitmixNext(st), splitmixNext(st), splitmixNext(st), splitmixNext(st)];
}

/** The 64-bit seed `Random.stream(seed, generation, lane)` feeds to `Random.make` (spec §4.1). */
export function streamSeed(seed: bigint, generation: number, lane: number): bigint {
  return mix64(
    (mix64(seed & M) +
      BigInt(generation) * 0xd1b5_4a32_d192_ed03n +
      BigInt(lane) * 0x8cb9_2ba7_2f3d_8dd7n +
      0x9e37_79b9_7f4a_7c15n) &
      M,
  );
}
