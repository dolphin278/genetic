import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Random from "../Random.ts";
import * as DetMath from "../internal/DetMath.ts";
import { fromWords, lastLo, scripted, seeded, step } from "../internal/RngCore.ts";
import * as Ref from "./fixtures/RandomReference.ts";
import * as ScriptedRng from "./fixtures/ScriptedRng.ts";

/** The next full 64-bit output of a state, through the production step. */
function next64(rng: Random.Rng): bigint {
  const hi = step(rng) >>> 0;
  return (BigInt(hi) << 32n) | BigInt(lastLo() >>> 0);
}

function outputs(rng: Random.Rng, n: number): bigint[] {
  const out: bigint[] = [];
  for (let i = 0; i < n; i++) out.push(next64(rng));
  return out;
}

const seed = Random.entropySeed();
const replay = `(replay: seed ${seed}n from Random.entropySeed)`;

describe("Random reference vectors", () => {
  it("xoshiro256** from state [1,2,3,4] matches the rand_xoshiro published vector (catches a wrong rotation or multiplier)", () => {
    const s = fromWords(0, 1, 0, 2, 0, 3, 0, 4);
    assert.deepEqual(outputs(s, 10), [
      11520n,
      0n,
      1509978240n,
      1215971899390074240n,
      1216172134540287360n,
      607988272756665600n,
      16172922978634559625n,
      8476171486693032832n,
      10595114339597558777n,
      2904607092377533576n,
    ]);
  });

  it("the bigint SplitMix64 oracle matches the published vector for seed 1234567 (catches a broken oracle)", () => {
    const st = [1234567n];
    const got = [1, 2, 3, 4, 5].map(() => Ref.splitmixNext(st));
    assert.deepEqual(got, [
      6457827717110365317n,
      3203168211198807973n,
      9817491932198370423n,
      4593380528125082431n,
      16408922859458223821n,
    ]);
  });

  it("make(seed) equals the oracle seeded by four SplitMix64 outputs, at the 64-bit edges (catches a carry bug in the int32 halves)", () => {
    for (const s of [
      0n,
      1n,
      1234567n,
      0x7fff_ffffn,
      0x8000_0000n,
      0xffff_ffffn,
      1n << 63n,
      (1n << 64n) - 1n,
      // low word + 0x7f4a7c15 == 2^32 exactly on the first / second SplitMix step
      // (catches lo > 2^32 for lo >= 2^32 in the carry)
      0x80b5_83ebn,
      (5n << 32n) | 0x80b5_83ebn,
      0x016b_07d6n,
      seed,
    ]) {
      const ref = Ref.seedXoshiro(s);
      const want = [1, 2, 3, 4, 5, 6, 7, 8].map(() => Ref.xoshiroNext(ref));
      assert.deepEqual(outputs(Random.make(s), 8), want, `seed ${s}`);
    }
  });

  it("same-seed streams print the same floats on every runtime (cross-runtime golden, same values as examples/hello.out)", () => {
    const rng = Random.stream(42n, 0, 0);
    const got = [Random.float(rng), Random.float(rng), Random.float(rng), Random.float(rng)];
    assert.deepEqual(
      got,
      [0.03145097685236775, 0.2900202359089631, 0.9543291006500325, 0.8397927448634569],
    );
    assert.equal(Random.int(rng, 6), 4);
    assert.equal(Random.int(rng, 4294967296), 1682700677);
    assert.equal(Random.gaussian(rng), 1.5469578221571405);
  });
});

describe("Random.make / stream / entropySeed / split", () => {
  it("make reduces the seed mod 2^64 and rejects negative seeds (catches an unmasked seed)", () => {
    assert.deepEqual(outputs(Random.make((1n << 64n) + 5n), 3), outputs(Random.make(5n), 3));
    assert.throws(() => Random.make(-1n), { name: "RangeError", message: /-1/ });
  });

  it("R2: stream(seed, g, lane) equals the bigint mix64 derivation for 1k random triples (catches a wrong constant or missing mask)", () => {
    const pick = Random.make(seed);
    for (let i = 0; i < 1000; i++) {
      const s = next64(pick);
      const g = Random.int(pick, 1_000_000);
      const lane = Random.int(pick, 8);
      const ref = Ref.seedXoshiro(Ref.streamSeed(s, g, lane));
      const want = [Ref.xoshiroNext(ref), Ref.xoshiroNext(ref)];
      assert.deepEqual(
        outputs(Random.stream(s, g, lane), 2),
        want,
        `${replay} triple (${s}, ${g}, ${lane})`,
      );
    }
  });

  it("R3: streams for neighbouring generations and lanes differ in each of the first 4 draws (catches overlapping streams)", () => {
    const pick = Random.make(seed ^ 0x5555n);
    for (let i = 0; i < 1000; i++) {
      const s = next64(pick);
      const g = Random.int(pick, 1_000_000);
      const lane = Random.int(pick, 8);
      const base = outputs(Random.stream(s, g, lane), 4);
      const nextGen = outputs(Random.stream(s, g + 1, lane), 4);
      const nextLane = outputs(Random.stream(s, g, lane + 1), 4);
      for (let k = 0; k < 4; k++) {
        assert.notEqual(base[k], nextGen[k], `${replay} g+1 at draw ${k}`);
        assert.notEqual(base[k], nextLane[k], `${replay} lane+1 at draw ${k}`);
      }
    }
  });

  it("stream(0n, 0, 0) is not make(0n), nor stream(s, 0, 0) make(s) for small s (catches the missing odd offset before the outer mix)", () => {
    for (let s = 0n; s < 64n; s++) {
      assert.notDeepEqual(outputs(Random.stream(s, 0, 0), 2), outputs(Random.make(s), 2), `${s}`);
    }
  });

  it("stream rejects a negative seed, fractional/negative/unsafe generation or lane (catches a NaN-seeded stream)", () => {
    assert.throws(() => Random.stream(-1n, 0, 0), RangeError);
    for (const bad of [-1, 1.5, NaN, Infinity, 2 ** 53]) {
      assert.throws(() => Random.stream(1n, bad, 0), { name: "RangeError", message: /generation/ });
      assert.throws(() => Random.stream(1n, 0, bad), { name: "RangeError", message: /lane/ });
    }
  });

  it("entropySeed returns distinct values in [0, 2^64) (catches a constant or truncated seed)", () => {
    const a = Random.entropySeed();
    const b = Random.entropySeed();
    assert.ok(a >= 0n && a < 1n << 64n && b >= 0n && b < 1n << 64n);
    assert.notEqual(a, b);
    // 64 bits of entropy: P(all 64 draws < 2^32 or all halves equal) ~ 2^-64
    // (catches a 32-bit seed: << 32n replaced or one word used twice)
    let high = false;
    let halvesDiffer = false;
    for (let i = 0; i < 64; i++) {
      const s = Random.entropySeed();
      if (s >= 1n << 32n) high = true;
      if (s >> 32n !== (s & 0xffff_ffffn)) halvesDiffer = true;
    }
    assert.ok(high && halvesDiffer, `high ${high} halvesDiffer ${halvesDiffer}`);
  });

  it("split consumes one output and seeds the child from it via SplitMix64 (catches parent and child sharing a stream)", () => {
    const parent = Random.make(seed);
    const mirror = Random.make(seed);
    const child = Random.split(parent);
    const word = next64(mirror);
    const ref = Ref.seedXoshiro(word);
    assert.deepEqual(outputs(child, 3), [
      Ref.xoshiroNext(ref),
      Ref.xoshiroNext(ref),
      Ref.xoshiroNext(ref),
    ]);
    assert.deepEqual(outputs(parent, 2), outputs(mirror, 2));
  });

  it("seeded() takes uint32 halves (catches sign confusion for halves >= 2^31)", () => {
    const ref = Ref.seedXoshiro(0xdead_beef_8000_0001n);
    assert.equal(next64(seeded(0xdead_beef, 0x8000_0001)), Ref.xoshiroNext(ref));
  });
});

describe("Random draws", () => {
  it("float returns the top 53 bits of the output (catches using the low word or dividing by 2^64)", () => {
    assert.equal(Random.float(ScriptedRng.make([ScriptedRng.float(0.25)])), 0.25);
    assert.equal(Random.float(ScriptedRng.make([(1n << 64n) - 1n])), 1 - 2 ** -53);
    assert.equal(Random.float(ScriptedRng.make([0x7ffn])), 0);
  });

  it("chance is float < p (catches <= or an inverted comparison)", () => {
    assert.equal(Random.chance(ScriptedRng.make([ScriptedRng.float(0.25)]), 0.25), false);
    assert.equal(Random.chance(ScriptedRng.make([ScriptedRng.float(0.25 - 2 ** -53)]), 0.25), true);
    assert.equal(Random.chance(ScriptedRng.make([ScriptedRng.float(0)]), 0), false);
  });

  it("R4: int(r, n) never returns n and reaches 0 and n-1 for n = 1, 2, 2^32 (catches off-by-one at the range ends)", () => {
    const one = ScriptedRng.make([ScriptedRng.hi(0), ScriptedRng.hi(4294967295)]);
    assert.equal(Random.int(one, 1), 0);
    assert.equal(Random.int(one, 1), 0);
    assert.equal(ScriptedRng.used(one), 2, "int(r, 1) still consumes one output");
    const two = ScriptedRng.make([
      ScriptedRng.hi(0),
      ScriptedRng.hi(1),
      ScriptedRng.hi(4294967295),
    ]);
    assert.deepEqual([Random.int(two, 2), Random.int(two, 2), Random.int(two, 2)], [0, 1, 1]);
    const top = ScriptedRng.make([ScriptedRng.hi(0), ScriptedRng.hi(4294967295)]);
    assert.deepEqual([Random.int(top, 2 ** 32), Random.int(top, 2 ** 32)], [0, 4294967295]);
    const rng = Random.make(seed);
    for (let i = 0; i < 10_000; i++) {
      const n = 1 + Random.int(rng, 1000);
      const v = Random.int(rng, n);
      assert.ok(Number.isInteger(v) && v >= 0 && v < n, `${replay} int(r, ${n}) = ${v}`);
    }
  });

  it("int rejects the biased top slice and redraws (catches plain modulo, i.e. modulo bias)", () => {
    // n = 3: 2^32 mod 3 = 1, so the single top value 2^32 - 1 must be rejected.
    const r = ScriptedRng.make([ScriptedRng.hi(4294967295), ScriptedRng.hi(5)]);
    assert.equal(Random.int(r, 3), 2);
    assert.equal(ScriptedRng.used(r), 2);
    const keep = ScriptedRng.make([ScriptedRng.hi(4294967294)]);
    assert.equal(Random.int(keep, 3), 4294967294 % 3);
  });

  it("int throws RangeError for n outside integer [1, 2^32] (catches silent NaN indices)", () => {
    const rng = Random.make(1n);
    for (const n of [0, -1, 1.5, NaN, Infinity, 2 ** 32 + 1])
      assert.throws(() => Random.int(rng, n), RangeError);
  });

  it("gaussian is Marsaglia polar with DetMath.log, rejecting s = 0 and s >= 1 (catches a missing sqrt or factor 2)", () => {
    const rng = ScriptedRng.make([
      ScriptedRng.float(0.5), // u = 0
      ScriptedRng.float(0.5), // v = 0 -> s = 0, rejected
      ScriptedRng.float(0.9375), // u = 0.875
      ScriptedRng.float(0.9375), // v = 0.875 -> s = 1.53, rejected
      ScriptedRng.float(0.75), // u = 0.5
      ScriptedRng.float(0.375), // v = -0.25 -> s = 0.3125
    ]);
    const s = 0.3125;
    assert.equal(Random.gaussian(rng), 0.5 * Math.sqrt((-2 * DetMath.log(s)) / s));
    assert.equal(ScriptedRng.used(rng), 6);
  });

  it("shuffle is Fisher–Yates from the top with j = int(r, i + 1) (catches drawing j from [0, n))", () => {
    const a = new Int32Array([0, 1, 2, 3]);
    const rng = ScriptedRng.make([ScriptedRng.hi(0), ScriptedRng.hi(0), ScriptedRng.hi(0)]);
    Random.shuffle(rng, a);
    assert.deepEqual([...a], [1, 2, 3, 0]);
    assert.equal(ScriptedRng.used(rng), 3);
    const b = new Int32Array([0, 1, 2, 3]);
    const r2 = ScriptedRng.make([ScriptedRng.hi(3), ScriptedRng.hi(2), ScriptedRng.hi(1)]);
    Random.shuffle(r2, b);
    assert.deepEqual([...b], [0, 1, 2, 3], "j = i is a no-op swap");
    const empty = ScriptedRng.make([]);
    Random.shuffle(empty, new Int32Array(0));
    Random.shuffle(empty, new Int32Array(1));
    assert.equal(ScriptedRng.used(empty), 0);
  });
});

describe("scripted states", () => {
  it("throw RangeError when drawn past the end, and reject odd word lists (catches an unnoticed extra draw)", () => {
    const r = ScriptedRng.make([1n]);
    Random.float(r);
    assert.throws(() => Random.float(r), { name: "RangeError", message: /exhausted/ });
    assert.equal(ScriptedRng.used(Random.make(1n)), 0);
    assert.throws(() => scripted(new Uint32Array(3)), { name: "RangeError", message: /pairs/ });
  });

  it("fixture helpers reject words no output can produce (catches a scripted value that silently differs)", () => {
    assert.throws(() => ScriptedRng.float(0.3), RangeError);
    assert.throws(() => ScriptedRng.float(1), RangeError);
    assert.throws(() => ScriptedRng.hi(-1), RangeError);
    assert.throws(() => ScriptedRng.hi(2 ** 32), RangeError);
    assert.throws(() => ScriptedRng.int(5, 5), RangeError);
    assert.throws(() => ScriptedRng.int(0, 0), RangeError);
    assert.throws(() => ScriptedRng.int(0, 2 ** 32 + 1), RangeError);
  });

  it("int(v, n) words give v under int(r, n) and something else under int(r, n ± 1) (catches a fixture blind to the range, which let int(n) -> int(n - 1) survive)", () => {
    for (let n = 2; n <= 40; n++) {
      for (let v = 0; v < n; v++) {
        const w = ScriptedRng.int(v, n);
        assert.equal(Random.int(ScriptedRng.make([w]), n), v, `int(${v}, ${n})`);
        const other = (m: number): number => {
          const r = ScriptedRng.make([w]);
          try {
            return Random.int(r, m);
          } catch {
            return -1; // rejected, then the script ran out
          }
        };
        if (!(n === 2 && v === 0)) assert.notEqual(other(n - 1), v, `int(${v}, ${n}) under n - 1`);
        assert.notEqual(other(n + 1), v, `int(${v}, ${n}) under n + 1`);
      }
    }
  });
});
