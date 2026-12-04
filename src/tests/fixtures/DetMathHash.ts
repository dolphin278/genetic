/**
 * DetMathHash — FNV-1a hash of DetMath outputs over 10^5 seeded inputs (test D2, probe P4).
 *
 * When to use: `src/tests/DetMath.test.ts` and
 * `scripts/smoke/probes/p4-detmath-hash.ts` both call `detMathHash`; the
 * committed `p4-detmath-hash.out` is the expected value on every target, so
 * an FMA contraction or a libm call leaking into DetMath changes it.
 *
 * Internal design: hashes the two uint32 words of each double through a
 * Float64Array/Uint32Array alias, 32-bit FNV-1a with `Math.imul`.
 *
 * Design tradeoffs: one 32-bit hash over 8·10^5 values; a mismatch says
 * "something differs", the D1 fuzz test says where.
 *
 * Prior art: FNV-1a (Fowler, Noll, Vo).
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

/** One FNV-1a step over the two uint32 words of `x`. */
function mix(h: number, x: number): number {
  f64[0] = x;
  const h1 = Math.imul(h ^ u32[0]!, 0x0100_0193);
  return Math.imul(h1 ^ u32[1]!, 0x0100_0193);
}

/** Hex FNV-1a hash of log/exp/cos/pow/gaussian (normal and subnormal ranges) over `n` inputs drawn from `Random.stream(20261204n, 0, 0)`, then fixed branch-boundary inputs. */
export function detMathHash(n: number): string {
  let h = 0x811c_9dc5;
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
    for (let k = 0; k < xs.length; k++) h = mix(h, xs[k]!);
  }
  // Branch boundaries the random inputs rarely hit: exp's k = 63 scaling and
  // the cos `%` reduction from 2^30 on (2^30 + 1 reduces below pi/4).
  for (const x of [709.1759294271469, 709.5, 709.78]) h = mix(h, DetMath.exp(x));
  for (const x of [1073741823, 1073741824, 1073741825, 1e15 + 0.5]) h = mix(h, DetMath.cos(x));
  return (h >>> 0).toString(16);
}
