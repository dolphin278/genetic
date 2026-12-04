import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Random from "../../Random.ts";
import * as RealVector from "../../RealVector.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);
const mutArb = Arb.oneOf<RealVector.RealMutation>(
  Arb.map(Arb.tuple(Arb.float(1e-6, 10), Arb.float(0, 1)), ([sigma, rate]) => ({
    kind: "gaussian",
    sigma,
    rate,
  })),
  Arb.map(Arb.tuple(Arb.float(0, 100), Arb.float(0, 1)), ([eta, rate]) => ({
    kind: "polynomial",
    eta,
    rate,
  })),
);
const crossArb = Arb.oneOf<RealVector.RealCrossover>(
  Arb.map(Arb.float(0, 100), (eta) => ({ kind: "sbx", eta })),
  Arb.map(Arb.float(0, 5), (alpha) => ({ kind: "blend", alpha })),
  Arb.constant({ kind: "uniform" }),
);
const repairArb = Arb.constantFrom<RealVector.Repair>("reflect", "clamp");
/** One dimension's bounds: lower in [-1e6, 1e6], span in [1e-9, 1e6]. */
const boundArb = Arb.map(
  Arb.tuple(Arb.float(-1e6, 1e6), Arb.float(1e-9, 1e6)),
  ([lo, span]) => [lo, lo + span] as const,
);

function within(x: Float64Array, lo: readonly number[], hi: readonly number[]): boolean {
  for (let i = 0; i < x.length; i++) if (!(x[i]! >= lo[i]! && x[i]! <= hi[i]!)) return false;
  return true;
}

describe("RealVector properties", () => {
  it("V1: every crossover x mutation x repair keeps genes in [lower, upper] and leaves parents unchanged (catches repair skipped on one path)", () => {
    Prop.assert(
      Arb.tuple(
        seedArb,
        Arb.array(boundArb, { minLength: 1, maxLength: 6 }),
        mutArb,
        crossArb,
        repairArb,
      ),
      ([s, bounds, mutation, crossover, repair]) => {
        const lower = bounds.map((b) => b[0]);
        const upper = bounds.map((b) => b[1]);
        const r = RealVector.make({ lower, upper, mutation, crossover, repair });
        if (!r[0]) return lower.some((l, i) => !(l < upper[i]!)); // float rounding can collapse a tiny span
        const rep = r[1];
        const rng = Random.make(s);
        const a = rep.create(rng);
        const b = rep.create(rng);
        if (!within(a, lower, upper) || !within(b, lower, upper)) return false;
        const ac = a.slice();
        const bc = b.slice();
        const c = rep.crossover(a, b, rng, undefined);
        const parentsKept = a.every((v, i) => v === ac[i]) && b.every((v, i) => v === bc[i]);
        if (!parentsKept || !within(c, lower, upper)) return false;
        return within(rep.mutate(c, rng), lower, upper);
      },
      { numRuns: runs },
    );
  });

  it("V2: reflect is the identity inside bounds and maps lo-e to lo+e and hi+e to hi-e (catches a sign error in reflect)", () => {
    // blend(x, x) has distance 0, so the child is exactly repair(x) (one float draw).
    Prop.assert(
      Arb.tuple(seedArb, boundArb, Arb.float(0, 1), Arb.float(0, 0.999)),
      ([s, [lo, hi], inside, frac]) => {
        const r = RealVector.make({ lower: [lo], upper: [hi], crossover: { kind: "blend" } });
        if (!r[0]) return true;
        const rep = r[1];
        const rng = Random.make(s);
        const span = hi - lo;
        const tol = 8 * Number.EPSILON * Math.max(Math.abs(lo), Math.abs(hi), 2 * span);
        const repair = (x: number): number =>
          rep.crossover(Float64Array.of(x), Float64Array.of(x), rng, undefined)[0]!;
        const x = Math.min(hi, lo + inside * span);
        const e = frac * span;
        return (
          repair(x) === x &&
          repair(repair(x)) === x &&
          Math.abs(repair(lo - e) - (lo + e)) <= tol &&
          Math.abs(repair(hi + e) - (hi - e)) <= tol
        );
      },
      { numRuns: runs },
    );
  });

  it("clone(src, reuse) returns reuse equal to src (B2 for RealVector: ignored reuse)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 20)),
      ([s, d]) => {
        const rep = RealVector.makeExn(RealVector.box(d, -1, 1));
        const rng = Random.make(s);
        const src = rep.create(rng);
        const reuse = rep.create(rng);
        return rep.clone(src, reuse) === reuse && reuse.every((v, i) => v === src[i]);
      },
      { numRuns: runs },
    );
  });
});
