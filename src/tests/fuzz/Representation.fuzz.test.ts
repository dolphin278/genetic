import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Random from "../../Random.ts";
import * as Representation from "../../Representation.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

type G = Uint8Array;
function equals(a: G, b: G): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function bits(n: number, corrupt: boolean): Representation.Representation<G> {
  return {
    create: (rng) => {
      const g = new Uint8Array(n);
      for (let i = 0; i < n; i++) g[i] = Random.chance(rng, 0.5) ? 1 : 0;
      return g;
    },
    clone: (src, reuse) => {
      const out = reuse ?? new Uint8Array(n);
      out.set(src);
      return out;
    },
    crossover: (a, b, rng, reuse) => {
      const out = reuse ?? new Uint8Array(n);
      for (let i = 0; i < n; i++) out[i] = Random.chance(rng, 0.5) ? a[i]! : b[i]!;
      if (corrupt) a[0] = 1 - a[0]!; // flips a parent bit every time
      return out;
    },
    mutate: (child, rng) => {
      const i = Random.int(rng, n);
      child[i] = 1 - child[i]!;
      return child;
    },
  };
}

it("check accepts a correct representation and always flags a parent-flipping crossover (catches a check blind to parent writes)", () => {
  const runs = Math.max(1, Math.floor(fuzzRuns() / 100));
  Prop.assert(
    Arb.tuple(Arb.bigint(0n, (1n << 64n) - 1n), Arb.integer(1, 32), Arb.integer(1, 5)),
    ([seed, n, trials]) => {
      const ok = Representation.check(bits(n, false), equals, seed, trials);
      const bad = Representation.check(bits(n, true), equals, seed, trials);
      return ok[0] && !bad[0] && bad[1].code === "parent-modified" && bad[1].trial === 0;
    },
    { numRuns: runs },
  );
});
