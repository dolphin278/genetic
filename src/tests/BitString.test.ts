import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../BitString.ts";
import * as Random from "../Random.ts";
import * as Representation from "../Representation.ts";
import type { ConfigError } from "../Result.ts";
import * as S from "./fixtures/ScriptedRng.ts";

const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const list = (g: Uint8Array): number[] => Array.from(g);

function equals(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function errorOf(c: BitString.BitStringConfig): ConfigError {
  const r = BitString.make(c);
  if (r[0]) throw new assert.AssertionError({ message: "expected Err" });
  return r[1];
}

/** Untyped config, as a JavaScript caller would pass it. */
function untyped(c: Record<string, unknown>): BitString.BitStringConfig {
  return c as unknown as BitString.BitStringConfig; // cast-ok: deliberately untyped input
}

describe("BitString operators draw exactly as spec §4.5 (ScriptedRng)", () => {
  it("create sets gene i to chance(0.5), one draw per gene (catches inverted or reordered draws)", () => {
    const rng = S.make([S.float(0.25), S.float(0.75), S.float(0.5), S.float(0)]);
    const g = BitString.makeExn({ length: 4 }).create(rng);
    assert.deepEqual(list(g), [1, 0, 0, 1]);
    assert.equal(S.used(rng), 4);
  });

  it("flip rate 0 changes nothing and rate 1 flips every gene, both without draws (B3: geometric-skip edge cases)", () => {
    const zero = BitString.makeExn({ length: 4, mutation: { kind: "flip", rate: 0 } });
    const one = BitString.makeExn({ length: 4, mutation: { kind: "flip", rate: 1 } });
    assert.deepEqual(list(zero.mutate(bytes(1, 0, 1, 1), S.make([]))), [1, 0, 1, 1]);
    assert.deepEqual(list(one.mutate(bytes(1, 0, 1, 1), S.make([]))), [0, 1, 0, 0]);
  });

  it("flip with a rate whose 1 - rate rounds to 1 behaves as rate 0 (catches NaN skips from log(1) = 0)", () => {
    const rep = BitString.makeExn({ length: 3, mutation: { kind: "flip", rate: 1e-17 } });
    assert.deepEqual(list(rep.mutate(bytes(0, 1, 0), S.make([]))), [0, 1, 0]);
  });

  it("flip skips floor(log(1-u)/log(1-rate)) genes before each flip (catches a skip off by one)", () => {
    // rate 0.5: skip = floor(-log2(1 - u)). u = 0.375 -> 0, 0.625 -> 1, 0.8125 -> 2.
    const rep = BitString.makeExn({ length: 4, mutation: { kind: "flip", rate: 0.5 } });
    const rng = S.make([S.float(0.375), S.float(0.625), S.float(0.8125)]);
    const g = bytes(0, 0, 0, 0);
    assert.equal(rep.mutate(g, rng), g, "flip works in place");
    assert.deepEqual(list(g), [1, 0, 1, 0]); // i = 0, then 0 + 1 + 1 = 2, then 2 + 1 + 2 = 5 >= 4
    assert.equal(S.used(rng), 3);
    const first = S.make([S.float(0.625), S.float(0.8125)]);
    assert.deepEqual(list(rep.mutate(bytes(0, 0, 0, 0), first)), [0, 1, 0, 0]); // first skip 1, then 1+1+2 = 4
  });

  it("default flip rate is 1/length (catches a default of 1 or 0.5)", () => {
    // L = 2, rate 0.5: same skip table as above.
    const rep = BitString.makeExn({ length: 2 });
    assert.deepEqual(
      list(rep.mutate(bytes(0, 0), S.make([S.float(0.625), S.float(0.375)]))),
      [0, 1],
    );
  });

  it("uniform takes a[i] when chance(bias) else b[i] (B5: bias inverted)", () => {
    const rep = BitString.makeExn({ length: 3, crossover: { kind: "uniform", bias: 0.5 } });
    const rng = S.make([S.float(0.25), S.float(0.5), S.float(0.75)]);
    assert.deepEqual(
      list(rep.crossover(bytes(1, 1, 1), bytes(0, 0, 0), rng, undefined)),
      [1, 0, 0],
    );
    const biased = BitString.makeExn({ length: 2, crossover: { kind: "uniform", bias: 0.8 } });
    const r2 = S.make([S.float(0.75), S.float(0.8125)]);
    assert.deepEqual(list(biased.crossover(bytes(1, 1), bytes(0, 0), r2, undefined)), [1, 0]);
  });

  it("one-point cuts at c = 1 + int(L-1): a[0,c) then b[c,L); L = 1 copies a without draws (catches c = 0 or L)", () => {
    const rep = BitString.makeExn({ length: 4, crossover: { kind: "one-point" } });
    const rng = S.make([S.int(1, 3)]);
    assert.deepEqual(
      list(rep.crossover(bytes(1, 1, 1, 1), bytes(0, 0, 0, 0), rng, undefined)),
      [1, 1, 0, 0],
    );
    const single = BitString.makeExn({ length: 1, crossover: { kind: "one-point" } });
    assert.deepEqual(list(single.crossover(bytes(1), bytes(0), S.make([]), undefined)), [1]);
  });

  it("two-point takes b on [min(p,q), max(p,q)) with p, q = int(L+1), so the last gene can come from b (catches a tail never from b)", () => {
    const rep = BitString.makeExn({ length: 4, crossover: { kind: "two-point" } });
    const a = bytes(1, 1, 1, 1);
    const b = bytes(0, 0, 0, 0);
    assert.deepEqual(
      list(rep.crossover(a, b, S.make([S.int(3, 5), S.int(1, 5)]), undefined)),
      [1, 0, 0, 1],
    );
    assert.deepEqual(
      list(rep.crossover(a, b, S.make([S.int(0, 5), S.int(4, 5)]), undefined)),
      [0, 0, 0, 0],
    );
    assert.deepEqual(
      list(rep.crossover(a, b, S.make([S.int(4, 5), S.int(4, 5)]), undefined)),
      [1, 1, 1, 1],
    );
  });
});

describe("BitString review regressions", () => {
  it("a string length or rate is invalid-type naming the type, not 'got 8' (catches JS callers misled by coercion)", () => {
    const e = errorOf(untyped({ length: "8" }));
    assert.deepEqual([e.code, e.path], ["invalid-type", "length"]);
    assert.match(e.message, /length must be a number, got string "8"/);
    const r = errorOf(untyped({ length: 8, mutation: { kind: "flip", rate: "0.1" } }));
    assert.deepEqual([r.code, r.path], ["invalid-type", "mutation.rate"]);
  });

  it("flip with an explicit rate clears set bits too (catches child[i] | 1 for ^ 1 on the geometric path)", () => {
    const rep = BitString.makeExn({ length: 4, mutation: { kind: "flip", rate: 0.5 } });
    const rng = S.make([S.float(0.375), S.float(0.625), S.float(0.8125)]);
    assert.deepEqual(list(rep.mutate(bytes(1, 1, 1, 1), rng)), [0, 1, 0, 1]);
  });

  it("one-point draws its cut from int(L - 1): 0 cuts at 1, 2 cuts at 3 (catches int(L) or int(L + 1) letting the cut reach L)", () => {
    const rep = BitString.makeExn({ length: 4, crossover: { kind: "one-point" } });
    const a = bytes(1, 1, 1, 1);
    const b = bytes(0, 0, 0, 0);
    // S.int words read differently under int(rng, 4) or int(rng, 2), so a wrong range fails here
    assert.deepEqual(list(rep.crossover(a, b, S.make([S.int(0, 3)]), undefined)), [1, 0, 0, 0]);
    assert.deepEqual(list(rep.crossover(a, b, S.make([S.int(2, 3)]), undefined)), [1, 1, 1, 0]);
  });

  it("defaults: uniform bias 0.5 and create chance 0.5, pinned at u = 0.4375 (catches a default of 0.4)", () => {
    const rep = BitString.makeExn({ length: 1 });
    assert.deepEqual(
      list(rep.crossover(bytes(1), bytes(0), S.make([S.float(0.4375)]), undefined)),
      [1],
    );
    assert.deepEqual(list(rep.create(S.make([S.float(0.4375)]))), [1]);
  });

  it("branch-free uniform equals chance(bias) ? a[i] : b[i] draw for draw (catches the floor(u - bias) mask disagreeing at any bias)", () => {
    const L = 257;
    for (const bias of [0, 0.25, 0.5, 0.999, 1]) {
      const rep = BitString.makeExn({ length: L, crossover: { kind: "uniform", bias } });
      const gen = Random.make(99n);
      const a = rep.create(gen);
      const b = rep.create(gen);
      const r1 = Random.stream(7n, 1, 0);
      const r2 = Random.stream(7n, 1, 0);
      const got = rep.crossover(a, b, r1, undefined);
      const want = Uint8Array.from(a, (ai, i) => (Random.chance(r2, bias) ? ai : b[i]!));
      assert.deepEqual(list(got), list(want), `bias ${bias}`);
      assert.equal(Random.float(r1), Random.float(r2), "same stream position");
    }
  });
});

describe("BitString reuse and ownership", () => {
  it("clone and crossover write into a distinct reuse of length L and return it (catches an ignored reuse)", () => {
    const rep = BitString.makeExn({ length: 3 });
    const reuse = bytes(0, 0, 0);
    const src = bytes(1, 0, 1);
    assert.equal(rep.clone(src, reuse), reuse);
    assert.deepEqual(list(reuse), [1, 0, 1]);
    const r2 = bytes(9, 9, 9);
    const rng = S.make([S.float(0), S.float(0), S.float(0)]);
    assert.equal(rep.crossover(src, bytes(0, 0, 0), rng, r2), r2);
    assert.deepEqual(list(r2), [1, 0, 1]);
  });

  it("clone/crossover allocate instead of writing into src, a parent or a wrong-length reuse (catches parent corruption via reuse)", () => {
    const rep = BitString.makeExn({ length: 2 });
    const a = bytes(1, 1);
    const b = bytes(0, 0);
    const c1 = rep.clone(a, a);
    assert.notEqual(c1, a);
    assert.notEqual(rep.clone(a, bytes(0)), a);
    assert.equal(rep.clone(a, bytes(0, 0, 0)).length, 2);
    for (const reuse of [a, b, bytes(0)]) {
      const out = rep.crossover(a, b, S.make([S.float(0.75), S.float(0.75)]), reuse);
      assert.ok(out !== a && out !== b && out.length === 2);
      assert.deepEqual(list(out), [0, 0]);
      assert.deepEqual(
        [list(a), list(b)],
        [
          [1, 1],
          [0, 0],
        ],
      );
    }
  });

  it("every operator kind passes Representation.check (K1: contract breach in a preset)", () => {
    const configs: BitString.BitStringConfig[] = [
      { length: 1 },
      { length: 17 },
      { length: 17, mutation: { kind: "flip", rate: 1 }, crossover: { kind: "one-point" } },
      { length: 1, crossover: { kind: "one-point" } },
      { length: 17, mutation: { kind: "flip", rate: 0.3 }, crossover: { kind: "two-point" } },
      { length: 5, crossover: { kind: "uniform", bias: 0.9 } },
    ];
    for (const c of configs) {
      assert.deepEqual(Representation.check(BitString.makeExn(c), equals, 3n, 50), [true, true]);
    }
  });
});

describe("BitString config validation", () => {
  it("rejects bad length, rate, bias and unknown kinds with code and path (catches unvalidated input reaching kernels)", () => {
    const cases: [BitString.BitStringConfig, string, string][] = [
      [{ length: 1.5 }, "not-integer", "length"],
      [{ length: Number.NaN }, "not-integer", "length"],
      [{ length: 0 }, "out-of-range", "length"],
      [{ length: 4, mutation: { kind: "flip", rate: Number.NaN } }, "not-finite", "mutation.rate"],
      [{ length: 4, mutation: { kind: "flip", rate: 1.5 } }, "out-of-range", "mutation.rate"],
      [{ length: 4, mutation: { kind: "flip", rate: -0.1 } }, "out-of-range", "mutation.rate"],
      [{ length: 4, crossover: { kind: "uniform", bias: 2 } }, "out-of-range", "crossover.bias"],
      [
        { length: 4, crossover: { kind: "uniform", bias: Infinity } },
        "not-finite",
        "crossover.bias",
      ],
      [{ length: 4, mutation: JSON.parse('{"kind":"swap"}') }, "invalid-choice", "mutation.kind"],
      [{ length: 4, crossover: JSON.parse('{"kind":"pmx"}') }, "invalid-choice", "crossover.kind"],
    ];
    for (const [c, code, path] of cases) {
      const e = errorOf(c);
      assert.deepEqual([e.code, e.path], [code, path], e.message);
    }
    assert.match(errorOf({ length: 1.5 }).message, /got 1\.5/);
    assert.match(
      errorOf({ length: 4, crossover: JSON.parse('{"kind":"pmx"}') }).message,
      /got pmx/,
    );
  });

  it("makeExn throws RangeError whose cause is the ConfigError (catches a lost cause)", () => {
    assert.throws(
      () => BitString.makeExn({ length: 0 }),
      (e: unknown) => e instanceof RangeError && (e.cause as ConfigError).path === "length",
    );
  });
});

describe("BitString helpers", () => {
  it("count sums the ones; format and parse round-trip (catches an off-by-one or reversed string)", () => {
    assert.equal(BitString.count(bytes(1, 0, 1, 1)), 3);
    assert.equal(BitString.format(bytes(0, 1, 1, 0)), "0110");
    const r = BitString.parse("0110");
    assert.equal(r[0], true);
    if (r[0]) assert.deepEqual(list(r[1]), [0, 1, 1, 0]);
    const rng = Random.stream(5n, 0, 0);
    const g = BitString.makeExn({ length: 33 }).create(rng);
    const back = BitString.parse(BitString.format(g));
    assert.ok(back[0] && equals(back[1], g));
  });

  it("parse rejects other characters at path [i] and the empty string (catches silent coercion of '2' or ' ')", () => {
    const bad = BitString.parse("01x1");
    assert.equal(bad[0], false);
    if (!bad[0]) assert.deepEqual([bad[1].code, bad[1].path], ["invalid-choice", "[2]"]);
    const empty = BitString.parse("");
    assert.equal(empty[0], false);
    if (!empty[0]) assert.equal(empty[1].code, "empty");
  });
});
