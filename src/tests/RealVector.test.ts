import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as RealVector from "../RealVector.ts";
import * as Representation from "../Representation.ts";
import type { ConfigError } from "../Result.ts";
import * as S from "./fixtures/ScriptedRng.ts";

const vec = (...v: number[]): Float64Array => Float64Array.from(v);
const list = (g: Float64Array): number[] => Array.from(g);
const unit = { lower: [0], upper: [1] };

function equals(a: Float64Array, b: Float64Array): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/** |a - b| <= 1e-12 (DetMath vs Math.* differ by <= 2 ulp; the oracles below use Math.*). */
function near(actual: number, expected: number, what: string): void {
  assert.ok(Math.abs(actual - expected) <= 1e-12, `${what}: ${actual} vs ${expected}`);
}

function errorOf(c: RealVector.RealVectorConfig): ConfigError {
  const r = RealVector.make(c);
  if (r[0]) throw new assert.AssertionError({ message: "expected Err" });
  return r[1];
}

/** Untyped config, as a JavaScript caller would pass it. */
function untyped(c: Record<string, unknown>): RealVector.RealVectorConfig {
  return c as unknown as RealVector.RealVectorConfig; // cast-ok: deliberately untyped input
}

/** Oracle: Deb's bounded SBX candidate for one side (written from the paper's formulas, with Math.pow). */
function sbxSide(beta: number, u: number, eta: number): number {
  const alpha = 2 - Math.pow(beta, -(eta + 1));
  return u <= 1 / alpha
    ? Math.pow(u * alpha, 1 / (eta + 1))
    : Math.pow(1 / (2 - u * alpha), 1 / (eta + 1));
}

describe("RealVector operators draw exactly as spec §4.5 (ScriptedRng)", () => {
  it("create draws lower + float·span per gene in order (catches swapped bounds)", () => {
    const rep = RealVector.makeExn(RealVector.box(2, -1, 3));
    const rng = S.make([S.float(0.25), S.float(0.5)]);
    assert.deepEqual(list(rep.create(rng)), [0, 1]);
    assert.equal(S.used(rng), 2);
  });

  it("gaussian adds sigma·span·N(0,1) to a gene picked by chance(rate) (catches sigma not scaled by span)", () => {
    const rep = RealVector.makeExn({
      lower: [0],
      upper: [10],
      mutation: { kind: "gaussian", sigma: 0.1, rate: 1 },
    });
    // chance(1); polar: u = 2·0.75-1 = 0.5, v = 0, s = 0.25 -> z = 0.5·sqrt(-2 ln 0.25 / 0.25).
    const rng = S.make([S.float(0), S.float(0.75), S.float(0.5)]);
    const x = rep.mutate(vec(5), rng);
    near(x[0]!, 5 + 0.1 * 10 * 0.5 * Math.sqrt((-2 * Math.log(0.25)) / 0.25), "x");
    assert.equal(S.used(rng), 3);
  });

  it("gaussian rate 0 leaves genes and draws one chance per gene; default sigma 0.1, rate 1/d (catches extra draws)", () => {
    const off = RealVector.makeExn({
      lower: [0, 0],
      upper: [1, 1],
      mutation: { kind: "gaussian", rate: 0 },
    });
    const rng = S.make([S.float(0), S.float(0)]);
    assert.deepEqual(list(off.mutate(vec(0.5, 0.25), rng)), [0.5, 0.25]);
    assert.equal(S.used(rng), 2);
    const def = RealVector.makeExn({ ...unit, mutation: { kind: "gaussian" } });
    const x = def.mutate(vec(0.5), S.make([S.float(0), S.float(0.75), S.float(0.5)]));
    near(x[0]!, 0.5 + 0.1 * 0.5 * Math.sqrt((-2 * Math.log(0.25)) / 0.25), "default sigma");
  });

  it("a non-finite gaussian step repairs to the nearer bound (catches NaN or Infinity genes)", () => {
    const rep = RealVector.makeExn({
      lower: [0],
      upper: [10],
      mutation: { kind: "gaussian", sigma: 1e308, rate: 1 },
    });
    assert.deepEqual(
      list(rep.mutate(vec(5), S.make([S.float(0), S.float(0.75), S.float(0.5)]))),
      [10],
    );
    assert.deepEqual(
      list(rep.mutate(vec(5), S.make([S.float(0), S.float(0.25), S.float(0.5)]))),
      [0],
    );
  });

  it("polynomial follows the Deb-Goyal branches for u < 0.5 and u >= 0.5 (V3: swapped branches)", () => {
    const rep = RealVector.makeExn({ ...unit, mutation: { kind: "polynomial", eta: 1, rate: 1 } });
    // x = 0.3, d1 = 0.3, d2 = 0.7, mp = 1/2.
    const lowU = rep.mutate(vec(0.3), S.make([S.float(0), S.float(0.25)]));
    near(lowU[0]!, 0.3 + (Math.sqrt(0.5 + 0.5 * Math.pow(0.7, 2)) - 1), "u = 0.25");
    const highU = rep.mutate(vec(0.3), S.make([S.float(0), S.float(0.75)]));
    near(highU[0]!, 0.3 + (1 - Math.sqrt(0.5 + 0.5 * Math.pow(0.3, 2))), "u = 0.75");
    // u = 0 at the upper bound: val = 0, dq = -1, x lands exactly on lower.
    assert.deepEqual(list(rep.mutate(vec(1), S.make([S.float(0), S.float(0)]))), [0]);
  });

  it("polynomial uses eta 20, rate 1/d by default and skips genes whose chance fails (catches a wrong default eta)", () => {
    const rep = RealVector.makeExn({ lower: [0, 0], upper: [1, 1] });
    // rate 1/2: gene 0 chance(0.25 < 0.5) mutates with u = 0.25, gene 1 chance(0.75) does not.
    const rng = S.make([S.float(0.25), S.float(0.25), S.float(0.75)]);
    const x = rep.mutate(vec(0.5, 0.5), rng);
    near(x[0]!, 0.5 + (Math.pow(0.5 + 0.5 * Math.pow(0.5, 21), 1 / 21) - 1), "gene 0");
    assert.equal(x[1], 0.5);
    assert.equal(S.used(rng), 3);
  });

  it("polynomial clamps an out-of-bounds or NaN gene before use (catches NaN from pow of a negative base)", () => {
    const rep = RealVector.makeExn({ ...unit, mutation: { kind: "polynomial", rate: 1 } });
    const x = rep.mutate(vec(Number.NaN), S.make([S.float(0), S.float(0.75)]));
    assert.ok(x[0]! >= 0 && x[0]! <= 1, String(x[0]));
    const y = rep.mutate(vec(7), S.make([S.float(0), S.float(0.75)]));
    assert.equal(y[0], 1);
  });

  it("sbx: chance, u, then chance picks c1 or c2, per Deb's bounded formulas (V3: wrong exponent 1/(eta+1))", () => {
    const rep = RealVector.makeExn({ ...unit, crossover: { kind: "sbx", eta: 1 } });
    const a = vec(0.2);
    const b = vec(0.6);
    for (const u of [0.25, 0.75]) {
      const c1 = 0.5 * (0.8 - sbxSide(1 + (2 * 0.2) / 0.4, u, 1) * 0.4);
      const c2 = 0.5 * (0.8 + sbxSide(1 + (2 * 0.4) / 0.4, u, 1) * 0.4);
      const r1 = S.make([S.float(0), S.float(u), S.float(0)]);
      near(rep.crossover(a, b, r1, undefined)[0]!, c1, `c1 u=${u}`);
      assert.equal(S.used(r1), 3);
      const r2 = S.make([S.float(0), S.float(u), S.float(0.5)]);
      near(rep.crossover(b, a, r2, undefined)[0]!, c2, `c2 u=${u}`);
    }
  });

  it("sbx copies a[i] after one draw when chance fails or parents are within 1e-14; default eta 15 (catches an extra draw)", () => {
    const rep = RealVector.makeExn(unit);
    const skip = S.make([S.float(0.5)]);
    assert.deepEqual(list(rep.crossover(vec(0.2), vec(0.6), skip, undefined)), [0.2]);
    assert.equal(S.used(skip), 1);
    const same = S.make([S.float(0)]);
    assert.deepEqual(list(rep.crossover(vec(0.4), vec(0.4 + 1e-15), same, undefined)), [0.4]);
    const u = 0.25;
    const r = S.make([S.float(0), S.float(u), S.float(0)]);
    near(
      rep.crossover(vec(0.2), vec(0.6), r, undefined)[0]!,
      0.5 * (0.8 - sbxSide(2, u, 15) * 0.4),
      "eta 15",
    );
  });

  it("sbx with both parents clamped onto one bound returns that bound after three draws (catches 0/0 spread)", () => {
    const rep = RealVector.makeExn(unit);
    const rng = S.make([S.float(0), S.float(0.25), S.float(0)]);
    assert.deepEqual(list(rep.crossover(vec(2), vec(3), rng, undefined)), [1]);
    assert.equal(S.used(rng), 3);
  });

  it("blend draws min - alpha·d + float·(d + 2·alpha·d), then reflect mirrors and clamp clips (V2: sign error in reflect)", () => {
    const reflect = RealVector.makeExn({
      lower: [0],
      upper: [10],
      crossover: { kind: "blend", alpha: 1 },
    });
    const clamp = RealVector.makeExn({
      lower: [0],
      upper: [10],
      crossover: { kind: "blend", alpha: 1 },
      repair: "clamp",
    });
    // a = 9, b = 10: child = 8 + 3u. u = 0.875 -> 10.625 -> reflect 9.375 / clamp 10.
    assert.deepEqual(
      list(reflect.crossover(vec(9), vec(10), S.make([S.float(0.875)]), undefined)),
      [9.375],
    );
    assert.deepEqual(
      list(clamp.crossover(vec(9), vec(10), S.make([S.float(0.875)]), undefined)),
      [10],
    );
    // a = 0, b = 1: child = -1 + 3u. u = 0 -> -1 -> reflect 1 / clamp 0.
    assert.deepEqual(list(reflect.crossover(vec(0), vec(1), S.make([S.float(0)]), undefined)), [1]);
    assert.deepEqual(list(clamp.crossover(vec(1), vec(0), S.make([S.float(0)]), undefined)), [0]);
    // Default alpha 0.5: a = 2, b = 4 -> 1 + 4u; u = 0.5 -> 3.
    const def = RealVector.makeExn({ lower: [0], upper: [10], crossover: { kind: "blend" } });
    assert.deepEqual(list(def.crossover(vec(2), vec(4), S.make([S.float(0.5)]), undefined)), [3]);
  });

  it("reflect folds overshoots of several spans with period 2·span (catches a single mirror)", () => {
    const rep = RealVector.makeExn({ ...unit, crossover: { kind: "blend", alpha: 10 } });
    // a = 0, b = 1: child = -10 + 21u. u = 0 -> -10 -> 0; u = 0.9375 -> 9.6875 -> 0.3125.
    assert.deepEqual(list(rep.crossover(vec(0), vec(1), S.make([S.float(0)]), undefined)), [0]);
    assert.deepEqual(
      list(rep.crossover(vec(0), vec(1), S.make([S.float(0.9375)]), undefined)),
      [0.3125],
    );
  });

  it("uniform takes a[i] on chance(0.5), else b[i] (catches inverted choice)", () => {
    const rep = RealVector.makeExn({
      lower: [0, 0],
      upper: [1, 1],
      crossover: { kind: "uniform" },
    });
    const rng = S.make([S.float(0.25), S.float(0.75)]);
    assert.deepEqual(list(rep.crossover(vec(0.1, 0.2), vec(0.3, 0.4), rng, undefined)), [0.1, 0.4]);
  });
});

describe("RealVector review regressions (offset bounds, far excursions, defaults)", () => {
  const off = { lower: [10], upper: [14] }; // l = 10, span 4: catches s, l or h dropped from a formula

  it("polynomial on [10, 14] at x = 11 matches the Deb-Goyal oracle on both branches (catches (h - xi)·s or dq / s)", () => {
    const rep = RealVector.makeExn({ ...off, mutation: { kind: "polynomial", eta: 1, rate: 1 } });
    for (const u of [0.25, 0.75]) {
      const val =
        u < 0.5
          ? 2 * u + (1 - 2 * u) * Math.pow(1 - (11 - 10) / 4, 2)
          : 2 * (1 - u) + 2 * (u - 0.5) * Math.pow(1 - (14 - 11) / 4, 2);
      const dq = u < 0.5 ? Math.sqrt(val) - 1 : 1 - Math.sqrt(val);
      near(rep.mutate(vec(11), S.make([S.float(0), S.float(u)]))[0]!, 11 + dq * 4, `u = ${u}`);
    }
  });

  it("sbx on [10, 14] with parents 11, 13 matches Deb's bounded oracle (catches bounds read as the unit box)", () => {
    const rep = RealVector.makeExn({ ...off, crossover: { kind: "sbx", eta: 1 } });
    for (const u of [0.25, 0.75]) {
      const c1 = 0.5 * (24 - sbxSide(1 + (2 * (11 - 10)) / 2, u, 1) * 2);
      const c2 = 0.5 * (24 + sbxSide(1 + (2 * (14 - 13)) / 2, u, 1) * 2);
      const pick1 = S.make([S.float(0), S.float(u), S.float(0)]);
      near(rep.crossover(vec(11), vec(13), pick1, undefined)[0]!, c1, `c1 u=${u}`);
      const pick2 = S.make([S.float(0), S.float(u), S.float(0.5)]);
      near(rep.crossover(vec(11), vec(13), pick2, undefined)[0]!, c2, `c2 u=${u}`);
    }
  });

  it("reflect on [10, 14] folds excursions beyond one span: 19.5 -> 11.5, 3.25 -> 11.25, 17 -> 11 (catches l - t or a t < 1 test)", () => {
    // blend alpha 2, parents 10 and 14: child = 2 + 20u before repair
    const rep = RealVector.makeExn({ ...off, crossover: { kind: "blend", alpha: 2 } });
    for (const [u, want] of [
      [0.875, 11.5], // 19.5 = h + 5.5: mirror at h to 8.5, at l to 11.5
      [0.0625, 11.25], // 3.25 = l - 6.75: mirror at l to 16.75, at h to 11.25
      [0.75, 11], // 17 = h + 3 -> 11
      [0.8125, 10.25], // 18.25 = l + 2 span + 0.25: (x - l) % 2span = 0.25 -> 10.25
    ] as const) {
      const got = rep.crossover(vec(10), vec(14), S.make([S.float(u)]), undefined)[0]!;
      near(got, want, `u = ${u}`);
    }
  });

  it("blend uses alpha 0.5 by default and accepts alpha 0 (catches a default of 0.4 or alpha > 0 required)", () => {
    const rep = RealVector.makeExn({ lower: [0], upper: [100], crossover: { kind: "blend" } });
    // parents 40, 50: child = 40 - 0.5·10 + u·20 -> u = 0 gives 35
    assert.deepEqual(list(rep.crossover(vec(40), vec(50), S.make([S.float(0)]), undefined)), [35]);
    assert.equal(RealVector.make({ ...unit, crossover: { kind: "blend", alpha: 0 } })[0], true);
  });

  it("bounds with 2·span just finite are accepted and just overflowing are rejected (catches 3·span in the check)", () => {
    assert.equal(RealVector.make({ lower: [-7e307], upper: [0] })[0], true);
    assert.equal(errorOf({ lower: [-1e308], upper: [0] }).path, "upper[0]");
  });

  it("string bounds or parameters are invalid-type (catches 'got 1' for \"1\")", () => {
    const e = errorOf(untyped({ lower: [0], upper: ["1"] }));
    assert.deepEqual([e.code, e.path], ["invalid-type", "upper[0]"]);
    const m = errorOf(untyped({ ...unit, mutation: { kind: "gaussian", sigma: "0.1" } }));
    assert.deepEqual([m.code, m.path], ["invalid-type", "mutation.sigma"]);
    const r = errorOf(untyped({ ...unit, mutation: { kind: "gaussian", rate: "0.1" } }));
    assert.deepEqual([r.code, r.path], ["invalid-type", "mutation.rate"]);
  });

  it("uniform crossover takes a at u = 0.4375 (catches a probability of 0.4 instead of 0.5)", () => {
    const rep = RealVector.makeExn({ ...unit, crossover: { kind: "uniform" } });
    assert.deepEqual(
      list(rep.crossover(vec(0.1), vec(0.3), S.make([S.float(0.4375)]), undefined)),
      [0.1],
    );
  });
});

describe("RealVector reuse and ownership", () => {
  it("clone/crossover write into a distinct reuse of dimension d, else allocate (catches an ignored reuse or a parent overwrite)", () => {
    const rep = RealVector.makeExn({
      lower: [0, 0],
      upper: [1, 1],
      crossover: { kind: "uniform" },
    });
    const src = vec(0.1, 0.2);
    const reuse = vec(0, 0);
    assert.equal(rep.clone(src, reuse), reuse);
    assert.deepEqual(list(reuse), [0.1, 0.2]);
    assert.notEqual(rep.clone(src, src), src);
    assert.equal(rep.clone(src, vec(0)).length, 2);
    const b = vec(0.3, 0.4);
    const r2 = vec(9, 9);
    assert.equal(rep.crossover(src, b, S.make([S.float(0), S.float(0)]), r2), r2);
    for (const bad of [src, b, vec(1)]) {
      const out = rep.crossover(src, b, S.make([S.float(0.75), S.float(0.75)]), bad);
      assert.ok(out !== src && out !== b);
      assert.deepEqual(
        [list(out), list(src), list(b)],
        [
          [0.3, 0.4],
          [0.1, 0.2],
          [0.3, 0.4],
        ],
      );
    }
  });

  it("every operator kind passes Representation.check (K1: contract breach in a preset)", () => {
    const base = { lower: [-5, 0, 100], upper: [5, 1e-3, 200] };
    const configs: RealVector.RealVectorConfig[] = [
      base,
      { ...base, mutation: { kind: "gaussian", sigma: 2, rate: 1 }, crossover: { kind: "blend" } },
      {
        ...base,
        mutation: { kind: "gaussian" },
        crossover: { kind: "blend", alpha: 3 },
        repair: "clamp",
      },
      {
        ...base,
        mutation: { kind: "polynomial", eta: 0, rate: 1 },
        crossover: { kind: "sbx", eta: 0 },
      },
      { ...base, crossover: { kind: "uniform" } },
    ];
    for (const c of configs) {
      assert.deepEqual(Representation.check(RealVector.makeExn(c), equals, 3n, 50), [true, true]);
    }
  });
});

describe("RealVector config validation", () => {
  it("V4: rejects bad bounds and parameters with code and path (catches unvalidated input reaching kernels)", () => {
    const cases: [RealVector.RealVectorConfig, string, string][] = [
      [{ lower: [], upper: [] }, "empty", "lower"],
      [{ lower: [0, 0], upper: [1] }, "length-mismatch", "upper"],
      [{ lower: [0, Number.NaN], upper: [1, 1] }, "not-finite", "lower[1]"],
      [{ lower: [0], upper: [Infinity] }, "not-finite", "upper[0]"],
      [{ lower: [0, 1], upper: [1, 1] }, "out-of-range", "upper[1]"],
      [{ lower: [2], upper: [1] }, "out-of-range", "upper[0]"],
      [{ lower: [-1e308], upper: [1e308] }, "out-of-range", "upper[0]"],
      [{ ...unit, repair: JSON.parse('"wrap"') }, "invalid-choice", "repair"],
      [{ ...unit, mutation: { kind: "gaussian", sigma: 0 } }, "out-of-range", "mutation.sigma"],
      [
        { ...unit, mutation: { kind: "gaussian", sigma: Infinity } },
        "not-finite",
        "mutation.sigma",
      ],
      [{ ...unit, mutation: { kind: "gaussian", rate: 2 } }, "out-of-range", "mutation.rate"],
      [{ ...unit, mutation: { kind: "polynomial", eta: -1 } }, "out-of-range", "mutation.eta"],
      [
        { ...unit, mutation: { kind: "polynomial", rate: Number.NaN } },
        "not-finite",
        "mutation.rate",
      ],
      [{ ...unit, crossover: { kind: "sbx", eta: Number.NaN } }, "not-finite", "crossover.eta"],
      [{ ...unit, crossover: { kind: "blend", alpha: -0.5 } }, "out-of-range", "crossover.alpha"],
      [{ ...unit, mutation: JSON.parse('{"kind":"flip"}') }, "invalid-choice", "mutation.kind"],
      [{ ...unit, crossover: JSON.parse('{"kind":"ox"}') }, "invalid-choice", "crossover.kind"],
    ];
    for (const [c, code, path] of cases) {
      const e = errorOf(c);
      assert.deepEqual([e.code, e.path], [code, path], e.message);
    }
    assert.match(errorOf({ ...unit, crossover: JSON.parse('{"kind":"ox"}') }).message, /got ox/);
  });

  it("makeExn throws RangeError with the ConfigError as cause (catches a lost cause)", () => {
    assert.throws(
      () => RealVector.makeExn({ lower: [], upper: [] }),
      (e: unknown) => e instanceof RangeError && (e.cause as ConfigError).code === "empty",
    );
  });

  it("box repeats the bounds, and an invalid dimension yields empty bounds that make rejects (catches box throwing or rounding 1.5 up)", () => {
    assert.deepEqual(RealVector.box(3, -1, 2), { lower: [-1, -1, -1], upper: [2, 2, 2] });
    for (const d of [0, -1, 1.5, Number.NaN]) {
      assert.deepEqual(RealVector.box(d, 0, 1), { lower: [], upper: [] });
      assert.equal(errorOf(RealVector.box(d, 0, 1)).code, "empty");
    }
  });
});
