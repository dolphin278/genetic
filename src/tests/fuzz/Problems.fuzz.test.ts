import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as P from "../../Problems.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

// Brute force is 2^n·n per case; cap the runs so the nightly 1M stays minutes, not hours.
const runs = Math.min(fuzzRuns(), 20_000);

/** Exhaustive 0/1 knapsack: max value over all 2^n subsets within capacity. */
function bruteForce(k: P.Knapsack): number {
  const n = k.values.length;
  let best = 0;
  for (let mask = 0; mask < 1 << n; mask++) {
    let w = 0;
    let v = 0;
    for (let i = 0; i < n; i++) {
      if ((mask >> i) & 1) {
        w += k.weights[i]!;
        v += k.values[i]!;
      }
    }
    if (w <= k.capacity && v > best) best = v;
  }
  return best;
}

const item = Arb.tuple(Arb.integer(0, 1000), Arb.integer(0, 60));
const instance = Arb.map(
  Arb.tuple(Arb.array(item, { minLength: 0, maxLength: 16 }), Arb.integer(0, 400)),
  ([items, capacity]): P.Knapsack => ({
    values: Float64Array.from(items, ([v]) => v),
    weights: Float64Array.from(items, ([, w]) => w),
    capacity,
  }),
);

describe("Q3 (fuzz): knapsackOptimum equals brute force for n <= 16 (catches a DP off-by-one or unbounded reuse)", () => {
  it("random instances with zero weights and tight capacities", () => {
    Prop.assert(instance, (k) => P.knapsackOptimum(k) === bruteForce(k), { numRuns: runs });
  });

  it("generated Pisinger instances", () => {
    const arb = Arb.tuple(Arb.bigint(0n, 2n ** 64n - 1n), Arb.integer(1, 16));
    Prop.assert(
      arb,
      ([seed, n]) => {
        const k = P.knapsackInstance(seed, n);
        return P.knapsackOptimum(k) === bruteForce(k);
      },
      { numRuns: Math.min(runs, 2_000) },
    );
  });
});
