import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as P from "../Problems.ts";

const bits = (s: string): Uint8Array => Uint8Array.from(s, (c) => (c === "1" ? 1 : 0));
const vec = (...xs: number[]): Float64Array => Float64Array.from(xs);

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

// TSPLIB berlin52.opt.tour, 1-based city numbers.
const BERLIN52_OPT_TOUR = [
  1, 49, 32, 45, 19, 41, 8, 9, 10, 43, 33, 51, 11, 52, 14, 13, 47, 26, 27, 28, 12, 25, 4, 6, 15, 5,
  24, 48, 38, 37, 40, 39, 36, 35, 34, 44, 46, 16, 29, 50, 20, 23, 30, 2, 7, 42, 21, 17, 3, 18, 31,
  22,
];
const optTour = (): Int32Array => Int32Array.from(BERLIN52_OPT_TOUR, (c) => c - 1);

describe("Problems", () => {
  describe("Q1: bit-string problems at known values (catches a formula typo)", () => {
    it("oneMax counts ones", () => {
      assert.equal(P.oneMax(bits("")), 0);
      assert.equal(P.oneMax(bits("1011")), 3);
      assert.equal(P.oneMax(bits("1".repeat(100))), 100);
    });

    it("leadingOnes stops at the first zero (catches counting all ones)", () => {
      assert.equal(P.leadingOnes(bits("")), 0);
      assert.equal(P.leadingOnes(bits("0111")), 0);
      assert.equal(P.leadingOnes(bits("1101")), 2);
      assert.equal(P.leadingOnes(bits("1111")), 4);
    });

    it("trap scores each block k if all ones else k-1-u (catches a non-deceptive trap)", () => {
      // blocks of 3: 111 -> 3, 000 -> 2, 100 -> 1, 110 -> 0
      assert.equal(P.trap(bits("111000100110"), 3), 6);
      assert.equal(P.trap(bits("111111111111"), 3), 12);
      assert.equal(P.trap(bits("000000000000"), 3), 8);
      assert.equal(P.trap(bits("10"), 1), 1);
      assert.equal(P.trap(bits(""), 4), 0);
    });

    it("trap throws RangeError unless k is an integer >= 1 dividing the length", () => {
      for (const k of [0, -3, 5, 1.5, NaN, Infinity]) {
        assert.throws(() => P.trap(bits("111000100110"), k), RangeError);
      }
      assert.throws(
        () => P.trap(bits("1110"), 3),
        /k must be an integer >= 1 dividing length 4, got 3/,
      );
    });
  });

  describe("Q1: continuous problems at known values (catches a formula typo)", () => {
    it("sphere", () => {
      assert.equal(P.sphere(vec()), 0);
      assert.equal(P.sphere(new Float64Array(7)), 0);
      assert.equal(P.sphere(vec(1, -2, 3)), 14);
    });

    it("rastrigin is 0 at the origin and exact at half-integers (catches a missing 10d or 2π)", () => {
      assert.equal(P.rastrigin(new Float64Array(10)), 0);
      assert.equal(P.rastrigin(vec(1)), 1);
      assert.equal(P.rastrigin(vec(0.5)), 20.25);
      assert.equal(P.rastrigin(vec(0.5, 1, 0)), 21.25);
    });

    it("rastrigin matches the Math.cos formula to 1e-9 at awkward points (catches a wrong period)", () => {
      const x = vec(0.3, -1.7, 4.25, -5.12, 2.0001);
      let expected = 10 * x.length;
      for (const v of x) expected += v * v - 10 * Math.cos(2 * Math.PI * v); // determinism-ok: test oracle
      assert.ok(Math.abs(P.rastrigin(x) - expected) < 1e-9);
    });

    it("rosenbrock pairs x_{i+1} with x_i² (catches swapped indices)", () => {
      assert.equal(P.rosenbrock(vec()), 0);
      assert.equal(P.rosenbrock(vec(7)), 0);
      assert.equal(P.rosenbrock(vec(1, 1, 1, 1)), 0);
      assert.equal(P.rosenbrock(vec(0, 0)), 1);
      assert.equal(P.rosenbrock(vec(-1, 1)), 4);
      assert.equal(P.rosenbrock(vec(1, 2)), 100); // swapped indices would give 900
      assert.equal(P.rosenbrock(vec(1, 2, 4)), 101); // pairs (1,2) -> 100, (2,4) -> 1;
    });

    it("ackley ≈ 0 at the origin and 3.6253849384403627 at (1, 1)", () => {
      const z = P.ackley(new Float64Array(10));
      assert.ok(z >= 0 && z <= 1e-15, `ackley(0) = ${z}`);
      assert.equal(P.ackley(vec(1, 1)), 3.6253849384403627);
      const x = vec(0.3, -2.5, 17.1);
      let sq = 0;
      let cs = 0;
      for (const v of x) {
        sq += v * v;
        cs += Math.cos(2 * Math.PI * v); // determinism-ok: test oracle
      }
      const expected = -20 * Math.exp(-0.2 * Math.sqrt(sq / 3)) - Math.exp(cs / 3) + 20 + Math.E; // determinism-ok: test oracle
      assert.ok(Math.abs(P.ackley(x) - expected) < 1e-12);
    });

    it("ackley throws RangeError on an empty vector (catches 0/0 NaN fitness)", () => {
      assert.throws(() => P.ackley(vec()), RangeError);
    });
  });

  describe("Q2: berlin52 (catches wrong TSPLIB rounding or coordinates)", () => {
    const dist = P.distanceMatrix(P.berlin52);

    it("the published optimal tour has length 7542 = berlin52.optimum", () => {
      assert.equal(P.berlin52.n, 52);
      assert.equal(P.berlin52.optimum, 7542);
      assert.equal(P.tourLength(optTour(), dist, 52), 7542);
    });

    it("positive control: the unrounded Euclidean length is not 7542", () => {
      const t = optTour();
      const { x, y } = P.berlin52;
      let raw = 0;
      for (let i = 0; i < 52; i++) {
        const a = t[i]!;
        const b = t[(i + 1) % 52]!;
        raw += Math.sqrt((x[a]! - x[b]!) ** 2 + (y[a]! - y[b]!) ** 2); // determinism-ok: test oracle
      }
      assert.ok(Math.abs(raw - 7542) > 1, `raw = ${raw}`);
    });

    it("the identity tour has length 22205 (pins the coordinate table)", () => {
      assert.equal(
        P.tourLength(
          Int32Array.from({ length: 52 }, (_, i) => i),
          dist,
          52,
        ),
        22205,
      );
    });

    it("the matrix is symmetric, integer-valued, zero on the diagonal", () => {
      assert.equal(dist.length, 52 * 52);
      assert.equal(dist[1], 666); // round(√(540² + 390²)) = round(666.11)
      for (let i = 0; i < 52; i++) {
        assert.equal(dist[i * 52 + i], 0);
        for (let j = 0; j < 52; j++) {
          const v = dist[i * 52 + j]!;
          assert.equal(v, dist[j * 52 + i]);
          assert.equal(v, Math.round(v));
        }
      }
    });

    it("tour length is invariant under rotation and reversal (catches a missing closing edge)", () => {
      const t = optTour();
      const rotated = Int32Array.from(t, (_, i) => t[(i + 17) % 52]!);
      const reversed = t.toReversed();
      assert.equal(P.tourLength(rotated, dist, 52), 7542);
      assert.equal(P.tourLength(reversed, dist, 52), 7542);
      assert.equal(P.tourLength(Int32Array.of(0), new Float64Array(1), 1), 0);
    });

    it("distanceMatrix and tourLength throw RangeError on inconsistent sizes", () => {
      const bad: readonly P.Tsp[] = [
        { n: 0, x: vec(), y: vec(), optimum: 0 },
        { n: 2.5, x: vec(1, 2), y: vec(1, 2), optimum: 0 },
        { n: 2, x: vec(1), y: vec(1, 2), optimum: 0 },
        { n: 2, x: vec(1, 2), y: vec(1, 2, 3), optimum: 0 },
      ];
      for (const t of bad) assert.throws(() => P.distanceMatrix(t), RangeError);
      // n = 1 is the smallest instance (catches n <= 1 rejected)
      assert.deepEqual([...P.distanceMatrix({ n: 1, x: vec(0), y: vec(0), optimum: 0 })], [0]);
      assert.throws(() => P.tourLength(new Int32Array(51), dist, 52), RangeError);
      assert.throws(() => P.tourLength(optTour(), dist.subarray(1), 52), RangeError);
      assert.throws(() => P.tourLength(new Int32Array(0), new Float64Array(0), 0), RangeError);
    });
  });

  describe("knapsack", () => {
    it("knapsackInstance is pinned for seed 1 (catches a changed draw order across runtimes)", () => {
      const k = P.knapsackInstance(1n, 5);
      assert.deepEqual(Array.from(k.values), [286, 207, 499, 880, 563]);
      assert.deepEqual(Array.from(k.weights), [263, 548, 203, 733, 821]);
      assert.equal(k.capacity, 1284);
    });

    it("knapsackInstance draws integers in 1..1000 and capacity = floor(Σw / 2)", () => {
      for (const seed of [0n, 7n, 2n ** 64n - 1n]) {
        const k = P.knapsackInstance(seed, 500);
        let sum = 0;
        let sawLow = false;
        let sawHigh = false;
        for (let i = 0; i < 500; i++) {
          for (const v of [k.values[i]!, k.weights[i]!]) {
            assert.ok(Number.isInteger(v) && v >= 1 && v <= 1000, `out of range: ${v}`);
            if (v <= 10) sawLow = true;
            if (v >= 990) sawHigh = true;
          }
          sum += k.weights[i]!;
        }
        assert.ok(sawLow && sawHigh, "range ends never drawn");
        assert.equal(k.capacity, Math.floor(sum / 2));
        assert.deepEqual(P.knapsackInstance(seed, 500), k);
      }
      assert.notDeepEqual(P.knapsackInstance(1n, 20).values, P.knapsackInstance(2n, 20).values);
    });

    it("knapsackInstance throws RangeError on a bad n or negative seed", () => {
      for (const n of [0, -1, 2.5, NaN]) assert.throws(() => P.knapsackInstance(1n, n), RangeError);
      assert.throws(() => P.knapsackInstance(-1n, 3), RangeError);
    });

    const k: P.Knapsack = { values: vec(10, 20, 30), weights: vec(5, 4, 3), capacity: 8 };

    it("knapsackValue sums selected values; knapsackExcess is max(0, weight - capacity)", () => {
      assert.equal(P.knapsackValue(k, bits("000")), 0);
      assert.equal(P.knapsackValue(k, bits("101")), 40);
      assert.equal(P.knapsackValue(k, bits("111")), 60);
      assert.equal(P.knapsackExcess(k, bits("000")), 0);
      assert.equal(P.knapsackExcess(k, bits("101")), 0); // weight 8 = capacity: feasible
      assert.equal(P.knapsackExcess(k, bits("110")), 1);
      assert.equal(P.knapsackExcess(k, bits("111")), 4);
    });

    it("knapsackValue/Excess throw RangeError on a length mismatch", () => {
      assert.throws(
        () => P.knapsackValue(k, bits("10")),
        /bits length 2 differs from item count 3/,
      );
      assert.throws(() => P.knapsackExcess(k, bits("1010")), RangeError);
    });

    it("Q3: knapsackOptimum equals brute force for n <= 16 (catches a DP off-by-one or unbounded reuse)", () => {
      assert.equal(P.knapsackOptimum(k), 50); // items 1+2 (weight 7); 0+2 is weight 8 value 40
      for (let n = 1; n <= 16; n++) {
        for (const seed of [BigInt(n), BigInt(100 + n)]) {
          const inst = P.knapsackInstance(seed, n);
          assert.equal(P.knapsackOptimum(inst), bruteForce(inst), `seed ${seed}, n ${n}`);
        }
      }
      // Unbounded reuse would take item 0 twice (value 20) here.
      assert.equal(P.knapsackOptimum({ values: vec(10), weights: vec(2), capacity: 4 }), 10);
      assert.equal(P.knapsackOptimum({ values: vec(5, 1), weights: vec(0, 3), capacity: 0 }), 5);
      assert.equal(P.knapsackOptimum({ values: vec(), weights: vec(), capacity: 9 }), 0);
    });

    it("knapsackOptimum throws RangeError on invalid instances", () => {
      const bad: readonly P.Knapsack[] = [
        { values: vec(1, 2), weights: vec(1), capacity: 3 },
        { values: vec(1), weights: vec(1), capacity: -1 },
        { values: vec(1), weights: vec(1), capacity: 2.5 },
        { values: vec(1), weights: vec(1.5), capacity: 3 },
        { values: vec(1), weights: vec(-1), capacity: 3 },
        { values: vec(NaN), weights: vec(1), capacity: 3 },
        { values: vec(Infinity), weights: vec(1), capacity: 3 },
      ];
      for (const b of bad) assert.throws(() => P.knapsackOptimum(b), RangeError);
    });
  });
});
