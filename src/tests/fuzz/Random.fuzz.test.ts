import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Random from "../../Random.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);

describe("Random properties", () => {
  it("int(r, n) lies in [0, n) for every n in [1, 2^32] (catches an off-by-one or overflow near 2^32)", () => {
    const nArb = Arb.oneOf(
      Arb.integer(1, 64),
      Arb.integer(1, 2 ** 31),
      Arb.integer(2 ** 31, 2 ** 32),
    );
    Prop.assert(
      Arb.tuple(seedArb, nArb),
      ([s, n]) => {
        const rng = Random.make(s);
        for (let i = 0; i < 8; i++) {
          const v = Random.int(rng, n);
          if (!(Number.isInteger(v) && v >= 0 && v < n)) return false;
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("float lies in [0, 1) and gaussian is finite (catches dividing by 2^53 - 1 or log(0))", () => {
    Prop.assert(
      seedArb,
      (s) => {
        const rng = Random.make(s);
        for (let i = 0; i < 8; i++) {
          const u = Random.float(rng);
          if (!(u >= 0 && u < 1)) return false;
          if (!Number.isFinite(Random.gaussian(rng))) return false;
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("shuffle yields a permutation (catches a lost or duplicated element)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(0, 40)),
      ([s, n]) => {
        const a = new Int32Array(n);
        for (let i = 0; i < n; i++) a[i] = i;
        Random.shuffle(Random.make(s), a);
        const seen = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          const v = a[i]!;
          if (v < 0 || v >= n || seen[v] === 1) return false;
          seen[v] = 1;
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("stream is a pure function of (seed, generation, lane) (catches hidden global state)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(0, 1e9), Arb.integer(0, 64)),
      ([s, g, l]) => {
        const a = Random.stream(s, g, l);
        Random.float(Random.stream(s ^ 1n, g, l)); // interleave another stream
        const b = Random.stream(s, g, l);
        for (let i = 0; i < 4; i++) if (Random.float(a) !== Random.float(b)) return false;
        return true;
      },
      { numRuns: runs },
    );
  });
});
