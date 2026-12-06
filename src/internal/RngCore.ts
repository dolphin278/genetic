/**
 * RngCore — xoshiro256** state and step over int32 halves, seeded by SplitMix64.
 *
 * When to use: only through `genetic/Random` (public draws) and the test
 * fixture `ScriptedRng` (replays fixed outputs). Not exported by the package.
 *
 * Internal design (fields of `RngState`, all int32):
 *   s0h..s3l: the four 64-bit xoshiro256** words s0..s3 as hi/lo halves.
 *   script: -1 for a real generator; for a scripted one, the index into the
 *     module registry `scripts` of the 64-bit outputs to replay as [hi, lo]
 *     uint32 pairs, with the replay cursor kept in s0l (a scripted state
 *     never runs the xoshiro update).
 *   `outLo` is module scratch: `step` returns the high 32 bits and leaves the
 *     low 32 bits here, so a draw allocates nothing.
 *
 * Design tradeoffs: xoshiro256** over PCG-XSH-RR 32 after the
 * `scripts/smoke/probes/rng-choice.ts` probe (2026-12-04): its update is
 * shifts, xors and two multiply-by-small-constant steps, where PCG needs a
 * full 64×64 multiply from 16-bit limbs and two steps per 53-bit float. State
 * is int32 (`| 0`), not uint32: values above 2^31 made every field a heap
 * double (35 ns/float on Node 26 vs 6 ns). Plain string keys, not the house
 * `unique symbol` keys: scriptc 0.5.0 puts every symbol-keyed record access
 * in its dynamic tier (`dyn.class.computed`), measured 953 ns per draw native
 * vs 12 ns (probe `rng-speed.ts`). `script` is a number, not the array, so
 * every field stays int32. The script branch costs one predictable field
 * test per draw and buys hand-computed operator tests (spec §4.5); scripted
 * states are test-only, so a registry that never shrinks is acceptable.
 *
 * Prior art: Blackman & Vigna, "Scrambled linear pseudorandom number
 * generators" (2018), xoshiro256starstar.c and splitmix64.c.
 *
 * @example
 * ```ts
 * import { seeded, step } from "./RngCore.ts";
 * const s = seeded(0, 42);
 * const hi = step(s) >>> 0;
 * ```
 */

import type { Rng } from "../Random.ts";

/** Mutable generator state behind the opaque `Random.Rng`; never leaves this module. */
interface RngState {
  s0h: number;
  s0l: number;
  s1h: number;
  s1l: number;
  s2h: number;
  s2l: number;
  s3h: number;
  s3l: number;
  script: number;
}

/** Replay lists of scripted states, indexed by their `script` field. */
const scripts: Uint32Array[] = [];

/** 2^-32, exact: turns a product below 2^35 into its carry word with `| 0`. */
const INV_TWO32 = 2.3283064365386963e-10;

// Low 32 bits of the last output, as int32. Module scratch instead of a
// returned [hi, lo] pair, which would allocate on every draw; every caller
// reads it right after `step`, so there is no reentrancy.
let outLo = 0;

/** Low 32 bits (int32) of the output of the last `step` on any state. */
export function lastLo(): number {
  return outLo;
}

/** The internal view of an `Rng` (every Rng comes from `create`). */
function view(r: Rng): RngState {
  return r as unknown as RngState; // cast-ok: Rng is the opaque view of RngState (single construction site: create)
}

/** The single construction site: one hidden class for every state. */
function create(
  s0h: number,
  s0l: number,
  s1h: number,
  s1l: number,
  s2h: number,
  s2l: number,
  s3h: number,
  s3l: number,
  script: number,
): Rng {
  const s: RngState = {
    s0h,
    s0l,
    s1h,
    s1l,
    s2h,
    s2l,
    s3h,
    s3l,
    script,
  };
  // Write every mutable field a second time so V8 tracks them as mutable
  // from the first construction (house pattern, vjuga PRNG.create); a field
  // assumed constant deoptimizes every compiled draw on its first update.
  s.s0h = s0h;
  s.s0l = s0l;
  s.s1h = s1h;
  s.s1l = s1l;
  s.s2h = s2h;
  s.s2l = s2l;
  s.s3h = s3h;
  s.s3l = s3l;
  s.script = script;
  return s as unknown as Rng; // cast-ok: the single construction site of the opaque Rng
}

// ---------------------------------------------------------------------------
// SplitMix64 over uint32 halves (seeding only)
// ---------------------------------------------------------------------------

let mulHi = 0;
let mulLo = 0;

/** Low 64 bits of a·b into mulHi/mulLo (uint32). 16-bit limbs keep every partial product exact. */
function mul64(aHi: number, aLo: number, bHi: number, bLo: number): void {
  const a0 = aLo & 0xffff;
  const a1 = aLo >>> 16;
  const b0 = bLo & 0xffff;
  const b1 = bLo >>> 16;
  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  mulLo = (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0;
  mulHi =
    (a1 * b1 +
      (p01 >>> 16) +
      (p10 >>> 16) +
      (mid >>> 16) +
      Math.imul(aHi, bLo) +
      Math.imul(aLo, bHi)) >>>
    0;
}

let smHi = 0;
let smLo = 0;

/** One SplitMix64 output from state (smHi, smLo); advances it; result in mulHi/mulLo. */
function splitmixNext(): void {
  const lo = smLo + 0x7f4a_7c15;
  smHi = (smHi + 0x9e37_79b9 + (lo >= 0x1_0000_0000 ? 1 : 0)) >>> 0;
  smLo = lo >>> 0;
  let hi = smHi;
  let l = smLo;
  // z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
  mul64((hi ^ (hi >>> 30)) >>> 0, (l ^ ((l >>> 30) | (hi << 2))) >>> 0, 0xbf58_476d, 0x1ce4_e5b9);
  hi = mulHi;
  l = mulLo;
  // z = (z ^ (z >> 27)) * 0x94d049bb133111eb
  mul64((hi ^ (hi >>> 27)) >>> 0, (l ^ ((l >>> 27) | (hi << 5))) >>> 0, 0x94d0_49bb, 0x1331_11eb);
  hi = mulHi;
  l = mulLo;
  // z ^ (z >> 31)
  mulLo = (l ^ ((l >>> 31) | (hi << 1))) >>> 0;
  mulHi = (hi ^ (hi >>> 31)) >>> 0;
}

/**
 * A xoshiro256** state seeded from the 64-bit value hi·2^32 + lo (uint32
 * halves): s0..s3 are the first four SplitMix64 outputs from that seed, as
 * Vigna recommends. SplitMix64 is a bijection of a counter, so at most one of
 * the four words is zero and the all-zero state is unreachable.
 */
export function seeded(hi: number, lo: number): Rng {
  smHi = hi >>> 0;
  smLo = lo >>> 0;
  splitmixNext();
  const s0h = mulHi | 0;
  const s0l = mulLo | 0;
  splitmixNext();
  const s1h = mulHi | 0;
  const s1l = mulLo | 0;
  splitmixNext();
  const s2h = mulHi | 0;
  const s2l = mulLo | 0;
  splitmixNext();
  return create(s0h, s0l, s1h, s1l, s2h, s2l, mulHi | 0, mulLo | 0, -1);
}

/** A raw xoshiro256** state (for reference-vector tests: state [1,2,3,4] etc.). */
export function fromWords(
  s0h: number,
  s0l: number,
  s1h: number,
  s1l: number,
  s2h: number,
  s2l: number,
  s3h: number,
  s3l: number,
): Rng {
  return create(s0h | 0, s0l | 0, s1h | 0, s1l | 0, s2h | 0, s2l | 0, s3h | 0, s3l | 0, -1);
}

/**
 * A state that replays `words` (uint32 pairs [hi0, lo0, hi1, lo1, ...]) as
 * its 64-bit outputs, then throws `RangeError` on the next draw. Copies `words`.
 */
export function scripted(words: Uint32Array): Rng {
  if (words.length % 2 !== 0)
    throw new RangeError(`scripted: words must hold hi/lo pairs, got length ${words.length}`);
  scripts.push(words.slice());
  return create(0, 0, 0, 0, 0, 0, 0, 0, scripts.length - 1);
}

/** Number of scripted outputs consumed so far (0 for a real generator). */
export function scriptedUsed(r: Rng): number {
  const s = view(r);
  return s.script < 0 ? 0 : s.s0l / 2;
}

/**
 * Advances the state by one xoshiro256** step. Returns the high 32 bits of
 * the 64-bit output (int32); the low 32 bits are left for `lastLo()`.
 */
export function step(r: Rng): number {
  const s = view(r);
  const script = s.script;
  if (script >= 0) return replay(s, scripts[script]!);
  const s1h = s.s1h;
  const s1l = s.s1l;
  // result = rotl(s1 * 5, 7) * 9. Each 64-bit multiply by a small constant:
  // the low half product is < 2^35 (exact in a double), its carry is the
  // product times 2^-32 truncated; the high half wraps through Math.imul.
  const m5 = (s1l >>> 0) * 5;
  const lo5 = m5 | 0;
  const hi5 = (Math.imul(s1h, 5) + ((m5 * INV_TWO32) | 0)) | 0;
  const rh = (hi5 << 7) | (lo5 >>> 25);
  const rl = (lo5 << 7) | (hi5 >>> 25);
  const m9 = (rl >>> 0) * 9;
  outLo = m9 | 0;
  const outHi = (Math.imul(rh, 9) + ((m9 * INV_TWO32) | 0)) | 0;
  // t = s1 << 17; s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3; s2 ^= t; s3 = rotl(s3, 45)
  const th = (s1h << 17) | (s1l >>> 15);
  const tl = s1l << 17;
  const s0h = s.s0h;
  const s0l = s.s0l;
  const s2h = s.s2h ^ s0h;
  const s2l = s.s2l ^ s0l;
  const s3h = s.s3h ^ s1h;
  const s3l = s.s3l ^ s1l;
  s.s1h = s1h ^ s2h;
  s.s1l = s1l ^ s2l;
  s.s0h = s0h ^ s3h;
  s.s0l = s0l ^ s3l;
  s.s2h = s2h ^ th;
  s.s2l = s2l ^ tl;
  // rotl by 45 = swap the halves, then rotl by 13
  s.s3h = (s3l << 13) | (s3h >>> 19);
  s.s3l = (s3h << 13) | (s3l >>> 19);
  return outHi;
}

/** Scripted step: next [hi, lo] pair, cursor in s0l. Kept out of `step` so the common path stays small. */
function replay(s: RngState, script: Uint32Array): number {
  const at = s.s0l;
  if (at >= script.length) {
    throw new RangeError(`scripted Rng exhausted: all ${script.length / 2} outputs already drawn`);
  }
  s.s0l = at + 2;
  outLo = script[at + 1]! | 0;
  return script[at]! | 0;
}
