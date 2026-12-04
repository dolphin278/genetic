/**
 * DetMathHash — 64-bit FNV-1a hash of DetMath outputs over 10^5 seeded inputs (test D2, probe P4).
 *
 * When to use: `src/tests/DetMath.test.ts` and
 * `scripts/smoke/probes/p4-detmath-hash.ts` both call `detMathHash`; the
 * committed `p4-detmath-hash.out` is the expected value on every target, so
 * an FMA contraction or a libm call leaking into DetMath changes it.
 *
 * Internal design: 64-bit FNV-1a over a byte stream: each double as its 8
 * bytes, least significant first on every host (read through a
 * Float64Array/Uint32Array alias), the 64-bit state held as two uint32
 * halves. Byte by byte, not word by word: XORing whole 32-bit words into a
 * 32-bit state let a sign flip toggle only the state's top bit, so any even
 * number of sign flips cancelled.
 *
 * Design tradeoffs: one 64-bit hash over 8·10^5 values; a mismatch says
 * "something differs", the D1 fuzz test says where.
 *
 * Prior art: FNV-1a (Fowler, Noll, Vo; IETF draft-eastlake-fnv); the same
 * hash as `examples/visual/fingerprint.ts`.
 *
 * @example
 * ```ts
 * import { detMathHash } from "./DetMathHash.ts";
 * console.log(detMathHash(100_000));
 * ```
 */

import * as DetMath from "../../internal/DetMath.ts";
import * as Random from "../../Random.ts";

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** Index in `u32` of the double's low 32 bits: 0 on a little-endian host. */
const LOW = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 0 : 1;
/** The 64-bit FNV prime is 2^40 + 0x1b3. */
const PRIME_LOW = 0x1b3;

/** A 64-bit FNV-1a state as two unsigned 32-bit halves. */
interface Fnv64 {
  hi: number;
  lo: number;
}

/** One FNV-1a step: XOR a byte in, multiply by the prime modulo 2^64. */
function addByte(h: Fnv64, byte: number): void {
  const lo = (h.lo ^ byte) >>> 0;
  // (hi·2^32 + lo)(2^40 + 0x1b3) mod 2^64 = lo·0x1b3 + 2^32·(hi·0x1b3 + lo·2^8).
  const product = lo * PRIME_LOW; // below 2^41: exact in a double
  const low = product >>> 0;
  h.hi = (Math.imul(h.hi, PRIME_LOW) + (lo << 8) + (product - low) / 4_294_967_296) >>> 0;
  h.lo = low;
}

/** Adds the 32 bits of `w`, least significant byte first. */
function addWord(h: Fnv64, w: number): void {
  addByte(h, w & 0xff);
  addByte(h, (w >>> 8) & 0xff);
  addByte(h, (w >>> 16) & 0xff);
  addByte(h, w >>> 24);
}

/** Adds the 8 bytes of `x`, least significant first. */
function mix(h: Fnv64, x: number): void {
  f64[0] = x;
  const lo = u32[LOW]!;
  const hi = u32[1 - LOW]!;
  addWord(h, lo);
  addWord(h, hi);
}

/** Eight hex digits of `w`. */
function hex8(w: number): string {
  let hex = w.toString(16);
  while (hex.length < 8) hex = "0" + hex;
  return hex;
}

/** Hex 64-bit FNV-1a hash of log/exp/cos/pow/gaussian (normal and subnormal ranges) over `n` inputs drawn from `Random.stream(20261204n, 0, 0)`, then fixed branch-boundary inputs. */
export function detMathHash(n: number): string {
  const h: Fnv64 = { hi: 0xcbf2_9ce4, lo: 0x8422_2325 }; // offset basis 0xcbf29ce484222325
  const rng = Random.stream(20261204n, 0, 0);
  for (let i = 0; i < n; i++) {
    const u = Random.float(rng);
    const xs = [
      DetMath.log(u * 1e6 + 1e-300),
      DetMath.exp((u - 0.5) * 1400),
      DetMath.cos((u - 0.5) * 2e6),
      DetMath.cos((u - 0.5) * 8),
      DetMath.pow(u + 1e-9, 1 / 16),
      DetMath.exp(-708 - u * 37), // subnormal results: one rounding, not two
      DetMath.log(u * 1e-308 + 5e-324), // subnormal inputs
      Random.gaussian(rng),
    ];
    for (let k = 0; k < xs.length; k++) mix(h, xs[k]!);
  }
  // Branch boundaries the random inputs rarely hit: exp's k = 63 scaling and
  // the cos `%` reduction from 2^30 on (2^30 + 1 reduces below pi/4).
  for (const x of [709.1759294271469, 709.5, 709.78]) mix(h, DetMath.exp(x));
  for (const x of [1073741823, 1073741824, 1073741825, 1e15 + 0.5]) mix(h, DetMath.cos(x));
  return hex8(h.hi) + hex8(h.lo);
}
