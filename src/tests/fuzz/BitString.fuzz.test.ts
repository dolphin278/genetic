import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as BitString from "../../BitString.ts";
import * as Random from "../../Random.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);
const crossArb = Arb.oneOf<BitString.BitCrossover>(
  Arb.map(Arb.float(0, 1), (bias) => ({ kind: "uniform", bias })),
  Arb.constant({ kind: "one-point" }),
  Arb.constant({ kind: "two-point" }),
);
const rateArb = Arb.oneOf(Arb.float(0, 1), Arb.constantFrom(0, 1, 1e-17, 1 - 1e-16));

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe("BitString properties", () => {
  it("B1: every crossover leaves parents byte-equal, child has length L and child[i] in {a[i], b[i]} (catches a write to a parent or an index offset)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 70), crossArb, Arb.boolean()),
      ([s, L, crossover, withReuse]) => {
        const rep = BitString.makeExn({ length: L, crossover });
        const rng = Random.make(s);
        const a = rep.create(rng);
        const b = rep.create(rng);
        const ac = a.slice();
        const bc = b.slice();
        const c = rep.crossover(a, b, rng, withReuse ? new Uint8Array(L) : undefined);
        if (!same(a, ac) || !same(b, bc) || c.length !== L || c === a || c === b) return false;
        for (let i = 0; i < L; i++) if (c[i] !== a[i] && c[i] !== b[i]) return false;
        return true;
      },
      { numRuns: runs },
    );
  });

  it("flip keeps length and 0/1 genes for any rate in [0, 1] (catches an index past the end or a non-binary gene)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 70), rateArb),
      ([s, L, rate]) => {
        const rep = BitString.makeExn({ length: L, mutation: { kind: "flip", rate } });
        const rng = Random.make(s);
        const g = rep.create(rng);
        const out = rep.mutate(g, rng);
        if (out.length !== L) return false;
        for (let i = 0; i < L; i++) if (out[i] !== 0 && out[i] !== 1) return false;
        return true;
      },
      { numRuns: runs },
    );
  });

  it("B2: clone(src, reuse) returns reuse equal to src; clone(src, undefined) returns a new equal array (catches an ignored reuse)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 70)),
      ([s, L]) => {
        const rep = BitString.makeExn({ length: L });
        const rng = Random.make(s);
        const src = rep.create(rng);
        const reuse = rep.create(rng);
        const fresh = rep.clone(src, undefined);
        return (
          rep.clone(src, reuse) === reuse && same(reuse, src) && fresh !== src && same(fresh, src)
        );
      },
      { numRuns: runs },
    );
  });

  it("format/parse round-trips every genome (catches a reversed or truncated string)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 70)),
      ([s, L]) => {
        const g = BitString.makeExn({ length: L }).create(Random.make(s));
        const r = BitString.parse(BitString.format(g));
        return (
          r[0] && same(r[1], g) && BitString.count(g) === BitString.format(g).split("1").length - 1
        );
      },
      { numRuns: runs },
    );
  });
});
