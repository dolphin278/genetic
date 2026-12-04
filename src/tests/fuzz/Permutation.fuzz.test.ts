import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Permutation from "../../Permutation.ts";
import * as Random from "../../Random.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);
const mutArb = Arb.constantFrom<Permutation.PermMutation["kind"]>(
  "inversion",
  "swap",
  "insert",
  "scramble",
);
const crossArb = Arb.constantFrom<Permutation.PermCrossover["kind"]>("ox", "pmx", "cx");

describe("Permutation properties", () => {
  it("P1: every crossover and mutation outputs a permutation and leaves parents unchanged (catches a PMX mapping-cycle bug or an OX wrap error)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(2, 40), mutArb, crossArb, Arb.boolean()),
      ([s, size, m, x, withReuse]) => {
        const rep = Permutation.makeExn({ size, mutation: { kind: m }, crossover: { kind: x } });
        const rng = Random.make(s);
        const a = rep.create(rng);
        const b = rep.create(rng);
        if (!Permutation.isPermutation(a) || !Permutation.isPermutation(b)) return false;
        const ac = a.slice();
        const bc = b.slice();
        // Two children in a row: the second reuses scratch left by the first.
        for (let k = 0; k < 2; k++) {
          const c = rep.crossover(a, b, rng, withReuse ? new Int32Array(size) : undefined);
          if (!Permutation.isPermutation(c) || c === a || c === b) return false;
          if (!Permutation.isPermutation(rep.mutate(c, rng))) return false;
        }
        return a.every((v, i) => v === ac[i]) && b.every((v, i) => v === bc[i]);
      },
      { numRuns: runs },
    );
  });

  it("P2: cx child position k equals a[k] or b[k]; ox and pmx keep a.s cut segment in place (at least one gene) (catches cycle bookkeeping)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(2, 40), crossArb),
      ([s, size, x]) => {
        const rep = Permutation.makeExn({ size, crossover: { kind: x } });
        const rng = Random.make(s);
        const a = rep.create(rng);
        const b = rep.create(rng);
        const c = rep.crossover(a, b, rng, undefined);
        if (x === "cx") return c.every((v, k) => v === a[k] || v === b[k]);
        // At least one position (the segment) agrees with a.
        return c.some((v, k) => v === a[k]);
      },
      { numRuns: runs },
    );
  });
});
