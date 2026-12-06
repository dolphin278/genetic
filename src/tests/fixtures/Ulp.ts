/**
 * Ulp — distance in units in the last place between two doubles, for DetMath accuracy tests.
 *
 * When to use: `ulpDistance(DetMath.log(x), Math.log(x)) <= 2`.
 *
 * Internal design: maps each double to a monotone signed integer via a
 * Float64Array/BigInt64Array alias (negative doubles reflected), then
 * subtracts. NaN vs NaN is 0; NaN vs a number is Infinity.
 *
 * Design tradeoffs: bigint keeps the full 64-bit ordering exact.
 *
 * Prior art: Bruce Dawson, "Comparing Floating Point Numbers" (2012).
 *
 * @example
 * ```ts
 * import { ulpDistance } from "./Ulp.ts";
 * ulpDistance(1, 1 + Number.EPSILON); // 1
 * ```
 */

const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);

function ordered(x: number): bigint {
  f64[0] = x;
  const v = i64[0]!;
  return v < 0n ? -0x8000_0000_0000_0000n - v : v;
}

/** |order(a) - order(b)|; +0 and -0 are 0 apart. */
export function ulpDistance(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b) ? 0 : Infinity;
  const d = ordered(a) - ordered(b);
  return Number(d < 0n ? -d : d);
}

/** Property-test run count: GENETIC_FUZZ_RUNS (nightly 1_000_000) or 10_000 on PRs. */
export function fuzzRuns(): number {
  const raw = process.env["GENETIC_FUZZ_RUNS"];
  const n = raw === undefined ? 10_000 : Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : 10_000;
}
