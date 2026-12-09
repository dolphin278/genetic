// The expected numbers below were computed with numpy straight from equations
// 38-58 of arXiv:1604.00772v2 (C^(-1/2) formed explicitly), not from this code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as CmaKernel from "../internal/CmaKernel.ts";
import * as Random from "../Random.ts";
import * as ScriptedRng from "./fixtures/ScriptedRng.ts";

function near(actual: ArrayLike<number>, expected: readonly number[], label: string): void {
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i]!;
    assert.ok(
      Math.abs(actual[i]! - e) <= 1e-12 * Math.max(1, Math.abs(e)),
      `${label}[${i}]: ${actual[i]} vs ${e}`,
    );
  }
}

/** The two words for which `Random.gaussian` returns sign(u)·sqrt(-4 ln|u|): the polar method with v = 0. */
function gauss(u: number): bigint[] {
  return [ScriptedRng.float((u + 1) / 2), ScriptedRng.float(0.5)];
}

function words(rows: readonly (readonly [number, number])[]): bigint[] {
  return rows.flatMap(([a, b]) => [...gauss(a), ...gauss(b)]);
}

function batchOf(lambda: number, n: number): Float64Array[] {
  return Array.from({ length: lambda }, () => new Float64Array(n));
}

/** C's upper triangle for n = 2. */
function covariance(es: CmaKernel.Cma): number[] {
  return [es.C[0]!, es.C[1]!, es.C[3]!];
}

const CALM = [
  [0.75, -0.75],
  [-0.5, 0.875],
  [0.875, 0.875],
  [-0.875, 0.5],
  [0.5, 0.25],
  [-0.25, -0.5],
] as const;
const JUMP = [
  [0.125, 0.125],
  [0.875, -0.875],
  [0.25, 0.125],
  [-0.5, -0.5],
  [0.125, 0.25],
  [-0.875, 0.75],
] as const;

function engine(start: readonly number[] | undefined): CmaKernel.Cma {
  return CmaKernel.make([-1, 0], [1, 10], 6, 0.3, start);
}

const zeros = new Float64Array(6);
const distinct = Float64Array.of(1, 2, 3, 4, 5, 6);

describe("CmaKernel constants", () => {
  it("n=2, lambda=6: all six weights, with the negative sum 1 + 2 mueffNeg / (mueff + 2) as the active bound (catches mueffNeg in that denominator)", () => {
    const es = engine(undefined);
    near(
      es.weights,
      [
        0.6370425712412168, 0.28457025743803294, 0.07838717132075033, -0.28638378259655295,
        -0.7649580940851276, -1.1559817781589212,
      ],
      "w",
    );
    near(
      [-(es.weights[3]! + es.weights[4]! + es.weights[5]!)],
      [2.207323654840602],
      "negative sum",
    );
  });

  it("n=2, lambda=6: mueff, cc, cs, c1, cmu, damps, chiN (catches the 1/4 term missing from cmu)", () => {
    const es = engine(undefined);
    near(
      [es.mueff, es.cc, es.cs, es.c1, es.cmu, es.damps, es.chiN],
      [
        2.0286114646100617, 0.6245545390268264, 0.44620498737831715, 0.1548153998964136,
        0.08559277942666424, 1.4462049873783172, 1.254272742818995,
      ],
      "constants",
    );
    assert.deepEqual([es.mu, es.every, es.flatLimit], [3, 1, 20]);
  });
});

describe("CmaKernel box transform", () => {
  // Expected values from pycma 4.6.0: BoundTransform([0, 1]).transform / .inverse.
  const FOLDED: readonly (readonly [number, number])[] = [
    [-3.7, 0.7000000000000002],
    [-0.6, 0.4999999999999999],
    [-0.3, 0.2],
    [-0.06, 0.0004999999999999995],
    [-0.05, 0],
    [-0.02, 0.0045000000000000005],
    [0, 0.012500000000000002],
    [0.02, 0.0245],
    [0.05, 0.05],
    [0.5, 0.5],
    [0.95, 0.95],
    [0.98, 0.9754999999999999],
    [1, 0.9874999999999999],
    [1.02, 0.9954999999999999],
    [1.05, 1],
    [1.07, 0.998],
    [1.3, 0.7999999999999999],
    [1.59, 0.51],
    [1.61, 0.49],
    [2, 0.1000000000000002],
    [5.7, 0.8000000000000002],
  ];

  it("matches pycma's BoxConstraintsLinQuadTransformation at the knees, the quadratic parts, the mirror and the shift (catches an identity transform, a wrong margin, a missing period shift)", () => {
    for (const [u, y] of FOLDED) near([CmaKernel.fold(u)], [y], `fold(${u})`);
    // Far out the shift loses digits in pycma's floor-based form; the value is the same to 1e-9.
    assert.ok(Math.abs(CmaKernel.fold(-1e6) - 0.8999999999301508) < 1e-9);
    assert.ok(Math.abs(CmaKernel.fold(123456.789) - 0.5110000000073343) < 1e-9);
  });

  it("is the identity on [0.05, 0.95] and C^1 at the knees (catches a margin on the wrong side or a kink)", () => {
    for (const u of [0.05, 0.3, 0.5, 0.7, 0.95]) assert.equal(CmaKernel.fold(u), u);
    const h = 1e-7;
    for (const knee of [0.05, 0.95]) {
      const slope = (CmaKernel.fold(knee + h) - CmaKernel.fold(knee - h)) / (2 * h);
      assert.ok(Math.abs(slope - 1) < 1e-6, `slope ${slope} at ${knee}`);
    }
    // The slope vanishes at the bounds: a minimum on a bound is a smooth one.
    assert.ok(Math.abs(CmaKernel.fold(-0.05 + h) - CmaKernel.fold(-0.05)) < 1e-13);
  });

  it("maps NaN and infinities to NaN, which `sample` sends to the lower bound (catches a transform that returns a number for a non-finite input)", () => {
    for (const u of [NaN, Infinity, -Infinity]) assert.ok(Number.isNaN(CmaKernel.fold(u)));
  });

  it("unfold inverts fold on the box and matches pycma's inverse (catches a start that is not inverted, a wrong margin in the inverse)", () => {
    const INVERSE: readonly (readonly [number, number])[] = [
      [0, -0.05],
      [0.0001, -0.04552786404500042],
      [0.0125, 0],
      [0.03, 0.027459666924148335],
      [0.05, 0.05],
      [0.5, 0.5],
      [0.95, 0.95],
      [0.97, 1 + 0.05 - 2 * Math.sqrt(0.05 * 0.03)],
      [1, 1.05],
    ];
    for (const [y, u] of INVERSE) near([CmaKernel.unfold(y)], [u], `unfold(${y})`);
    for (let i = 0; i <= 1000; i++) {
      const y = i / 1000;
      assert.ok(Math.abs(CmaKernel.fold(CmaKernel.unfold(y)) - y) < 1e-12, `y = ${y}`);
    }
  });
});

describe("CmaKernel.sample", () => {
  // The expected x are pycma's BoundTransform([0, 1]) applied to mean + sigma * y, then scaled to the box.
  it("without start draws the mean (one float per coordinate) and then two Gaussians per candidate in candidate order (catches a changed draw order)", () => {
    const es = engine(undefined);
    const rng = ScriptedRng.make([
      ScriptedRng.float(0.25),
      ScriptedRng.float(0.875),
      ...words(CALM),
    ]);
    const batch = batchOf(6, 2);
    CmaKernel.sample(es, batch, rng);
    assert.equal(ScriptedRng.used(rng), 2 + 6 * 2 * 2);
    near(es.mean, [0.25, 0.875], "mean");
    near(
      batch.flatMap((x) => Array.from(x)),
      [
        0.143632025563182, 5.53183987218409, -0.7009344666107628, 9.902089419040943,
        -0.06149663013916018, 9.902089419040943, -0.9347970961342383, 7.254672333053814,
        0.4990655333892371, 5.185539864907152, -0.2871079729814303, 3.754672333053814,
      ],
      "x",
    );
  });

  it("with start scales it into the box and draws no float for the mean (catches a start in the wrong coordinates)", () => {
    const es = engine([-0.5, 8.75]);
    const rng = ScriptedRng.make(words(CALM));
    CmaKernel.sample(es, batchOf(6, 2), rng);
    assert.equal(ScriptedRng.used(rng), 24);
    assert.deepEqual(Array.from(es.mean), [0.25, 0.875]);
  });

  it("a start on a bound is the first candidate exactly, so the mean is the inverse of it (catches a start copied into the internal coordinate without the inverse)", () => {
    const es = CmaKernel.make([-1, 0], [1, 10], 4, 0.3, [-1, 10]);
    es.sigma = 0;
    const batch = batchOf(4, 2);
    CmaKernel.sample(es, batch, Random.stream(1n, 0, 0));
    near(es.mean, [-0.05, 1.05], "mean");
    for (const x of batch) assert.deepEqual(Array.from(x), [-1, 10]);
    // A start at 1.25% of the box is where the quadratic part meets the bound: internal 0.
    const near0 = CmaKernel.make([0], [8], 4, 0.3, [0.1]);
    CmaKernel.sample(near0, batchOf(4, 1), Random.stream(1n, 0, 0));
    near(near0.mean, [0], "mean");
  });

  it("a start is the first candidate to the last bit inside the middle 90% and within 4 ulps of the span in the margins (catches a start mapped with the wrong margin or a lossy inverse)", () => {
    for (const s of [-0.9, 0, 0.5, 4.5, 9.4, 0.01, 0.03, 9.7, 9.99]) {
      const es = CmaKernel.make([0], [10], 4, 0.3, [s]);
      es.sigma = 0;
      const batch = batchOf(4, 1);
      CmaKernel.sample(es, batch, Random.stream(1n, 0, 0));
      const x = batch[0]![0]!;
      if (s >= 0.5 && s <= 9.5) assert.equal(x, s, `start ${s}`);
      else if (s >= 0)
        assert.ok(Math.abs(x - s) <= 4 * 10 * Number.EPSILON, `start ${s} gave ${x}`);
    }
  });

  it("a random mean is drawn in the box and inverted, so the first candidate sits where the float said (catches the draw used as an internal coordinate)", () => {
    const es = CmaKernel.make([0], [1], 4, 0.3, undefined);
    es.sigma = 0;
    const batch = batchOf(4, 1);
    CmaKernel.sample(es, batch, ScriptedRng.make([ScriptedRng.float(0.015625), ...words(CALM)]));
    near(es.mean, [-0.05 + 2 * Math.sqrt(0.05 * 0.015625)], "mean");
    near([batch[0]![0]!], [0.015625], "x");
  });

  it("a candidate far outside the box is folded in while the mean update keeps the unfolded step (catches an update that follows the folded candidate)", () => {
    const es = engine([0, 5]);
    const batch = batchOf(6, 2);
    CmaKernel.sample(es, batch, ScriptedRng.make(words(JUMP)));
    for (const x of batch) assert.ok(x[0]! >= -1 && x[0]! <= 1 && x[1]! >= 0 && x[1]! <= 10);
    CmaKernel.update(es, Int32Array.of(0, 2, 4, 1, 3, 5), zeros, distinct);
    near(es.mean, [1.320034878479392, 1.3527705914848762], "mean");
  });

  it("keeps a candidate at the upper bound inside it when l + (h - l) rounds above h (catches a missing clamp)", () => {
    // -0.1 + (0.3 - -0.1) is 0.30000000000000004.
    const es = CmaKernel.make([-0.1], [0.3], 4, 0.3, [0.3]);
    es.sigma = 0;
    const batch = batchOf(4, 1);
    CmaKernel.sample(es, batch, Random.stream(1n, 0, 0));
    for (const x of batch) assert.equal(x[0], 0.3);
  });

  it("never emits NaN: a non-finite step goes to the lower bound (catches a NaN gene after overflow)", () => {
    const es = engine([0, 5]);
    es.sigma = Infinity;
    const batch = batchOf(6, 2);
    CmaKernel.sample(es, batch, Random.stream(1n, 0, 0));
    for (const x of batch) assert.deepEqual(Array.from(x), [-1, 0]);
  });
});

describe("CmaKernel.update", () => {
  it("one round with h_sigma = 1: mean, step size, both paths and C (catches a wrong rank-one, rank-mu or active term)", () => {
    const es = engine([-0.5, 8.75]);
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(words(CALM)));
    CmaKernel.update(es, Int32Array.of(2, 0, 3, 5, 1, 4), zeros, distinct);
    near(es.mean, [0.4640654033329785, 0.9622503520753247], "mean");
    near([es.sigma], [0.27589931756373903], "sigma");
    near(es.ps, [0.846230624706149, 0.3449129041542732], "ps");
    near(es.pc, [0.9419579985875278, 0.3839301715144017], "pc");
    near(covariance(es), [0.9381807140552033, -0.01928482133826026, 0.8776791035361268], "C");
  });

  it("one round with h_sigma = 0 leaves pc alone and keeps the decay correction (catches h_sigma ignored)", () => {
    const es = engine([0, 5]);
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(words(JUMP)));
    CmaKernel.update(es, Int32Array.of(0, 2, 4, 1, 3, 5), zeros, distinct);
    near(es.mean, [1.320034878479392, 1.3527705914848762], "mean");
    near([es.sigma], [0.6962432966403105], "sigma");
    near(es.ps, [3.241713124549258, 3.371121998825601], "ps");
    assert.deepEqual(Array.from(es.pc), [0, 0]);
    near(covariance(es), [1.5732031235151025, 0.7156398825080474, 1.5497127033310183], "C");
  });

  it("grows the step size by at most a factor e per round (catches an uncapped exponent)", () => {
    const es = engine([0, 5]);
    const far = Array.from({ length: 6 }, () => [1 / 1024, 1 / 1024] as const);
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(words(far)));
    CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), zeros, distinct);
    near([es.sigma], [0.3 * Math.E], "sigma");
  });

  it("a zero step with a negative weight contributes nothing instead of 0/0 (catches NaN in C)", () => {
    const es = engine([0, 5]);
    // u = 0, v = 0.5: the polar method returns 0.
    const zero = [ScriptedRng.float(0.5), ScriptedRng.float(0.75)];
    const draws = Array.from({ length: 12 }, () => zero).flat();
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(draws));
    CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), zeros, distinct);
    assert.ok(es.C.every((x) => Number.isFinite(x)));
  });

  it("refactorises C only every floor(1/(10 n (c1+cmu))) rounds (catches an O(n^3) decomposition every round)", () => {
    const n = 100;
    const es = CmaKernel.make(
      Array.from({ length: n }, () => 0),
      Array.from({ length: n }, () => 1),
      4,
      0.3,
      undefined,
    );
    assert.equal(es.every, 3);
    const batch = batchOf(4, n);
    const rng = Random.stream(2n, 0, 0);
    const order = Int32Array.of(0, 1, 2, 3);
    const changed: boolean[] = [];
    for (let round = 0; round < 6; round++) {
      const before = es.D.join();
      CmaKernel.sample(es, batch, rng);
      CmaKernel.update(es, order, zeros, distinct);
      changed.push(es.D.join() !== before);
    }
    assert.deepEqual(changed, [false, false, true, false, false, true]);
  });
});

/** One sample + update with the identity order and the given ranking keys. */
function step(es: CmaKernel.Cma, score = distinct, viol = zeros): void {
  CmaKernel.sample(es, batchOf(es.lambda, es.n), Random.stream(3n, es.updates, 1));
  CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), viol, score);
}

describe("CmaKernel convergence", () => {
  it("a step below 1e-12 of the box converges (catches the lower step test missing)", () => {
    const es = engine(undefined);
    es.sigma = 1e-14;
    step(es);
    assert.equal(es.converged, true);
  });

  it("a step above 1e12 of the box converges (catches a diverging search that never ends)", () => {
    const es = engine(undefined);
    es.sigma = 1e14;
    step(es);
    assert.equal(es.converged, true);
  });

  it("an axis ratio above 1e7 along a tilted axis converges once the linear relief is spent, one below does not (catches a degenerate C going unnoticed)", () => {
    for (const [variance, expected] of [
      [1e16, true],
      [1e12, false],
    ] as const) {
      const es = engine(undefined);
      // Variance `variance` along (1, 1) and 1 across it: equal diagonal, so no relief applies.
      es.C[0] = (variance + 1) / 2;
      es.C[1] = (variance - 1) / 2;
      es.C[3] = (variance + 1) / 2;
      es.tilted = true;
      step(es);
      assert.equal(es.converged, expected, String(variance));
    }
  });

  it("an axis ratio above 1e7 is relieved, not converged, while the linear relief is unspent (catches a collapse test that fires before the relief can act)", () => {
    const es = engine(undefined);
    tilt(es, 1e16);
    step(es);
    assert.equal(es.tilted, true);
    assert.equal(es.converged, false);
  });

  it("measures the step in box units, through scale (catches a relieved search judged by sigma and C alone)", () => {
    for (const [sigma, scale, expected] of [
      [1e-13, 100, false],
      [0.3, 1e-14, true],
    ] as const) {
      const es = engine(undefined);
      es.sigma = sigma;
      es.scale.fill(scale);
      step(es);
      assert.equal(es.converged, expected, String(scale));
    }
  });

  it("converges after exactly 10 + ceil(30 n / lambda) tied batches in a row, and a mixed batch restarts the count (catches an off-by-one or a counter never reset)", () => {
    const tied = new Float64Array(6);
    const es = engine(undefined);
    for (let i = 0; i < 19; i++) step(es, tied);
    assert.equal(es.converged, false);
    step(es, distinct);
    for (let i = 0; i < 19; i++) step(es, tied);
    assert.equal(es.converged, false);
    step(es, tied);
    assert.equal(es.converged, true);
  });

  it("equal fitness with unequal violation is not a tie (catches a constrained search ending on a flat objective)", () => {
    const es = engine(undefined);
    for (let i = 0; i < 40; i++) step(es, new Float64Array(6), distinct);
    assert.equal(es.converged, false);
  });

  it("stays converged and changes nothing in later updates (catches a flag that flaps or a drifting final distribution)", () => {
    const es = engine(undefined);
    es.sigma = 1e-14;
    step(es);
    const frozen = [es.sigma, es.mean.join(), es.C.join(), es.updates];
    step(es);
    assert.equal(es.converged, true);
    assert.deepEqual([es.sigma, es.mean.join(), es.C.join(), es.updates], frozen);
  });
});

/** Words that make every Gaussian of a 6 x 2 batch exactly 0 (the polar method with u = 0, v = 0.5). */
function stillDraws(): bigint[] {
  const zero = [ScriptedRng.float(0.5), ScriptedRng.float(0.75)];
  return Array.from({ length: 12 }, () => zero).flat();
}

describe("CmaKernel conditioning relief", () => {
  it("moves a badly spread diagonal into scale and leaves S C S, the path and B D^2 B^T consistent (catches a relief that changes the distribution)", () => {
    const es = engine([0, 5]);
    es.C.set([1, 3e4, 0, 1e10]);
    es.pc.set([0.5, 2e4]);
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(stillDraws()));
    CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), zeros, distinct);
    // A batch of zero steps only decays C and pc and adds the rank-one term.
    const keep = 1 - es.c1 - es.cmu * es.weightSum;
    const p0 = (1 - es.cc) * 0.5;
    const p1 = (1 - es.cc) * 2e4;
    const full = [
      keep * 1 + es.c1 * p0 * p0,
      keep * 3e4 + es.c1 * p0 * p1,
      keep * 1e10 + es.c1 * p1 * p1,
    ];
    const [s0, s1] = [es.scale[0]!, es.scale[1]!];
    near([s0, s1], [Math.sqrt(full[0]!), Math.sqrt(full[2]!)], "scale");
    near(covariance(es), [1, full[1]! / (s0 * s1), 1], "C");
    near([es.pc[0]! * s0, es.pc[1]! * s1], [p0, p1], "pc");
    const { B, D } = es;
    const rebuilt = (i: number, j: number): number =>
      B[i * 2]! * D[0]! * D[0]! * B[j * 2]! + B[i * 2 + 1]! * D[1]! * D[1]! * B[j * 2 + 1]!;
    near([rebuilt(0, 0), rebuilt(0, 1), rebuilt(1, 1)], covariance(es), "BD2B");
  });

  it("leaves a diagonal spread below 1e8 where it is (catches relief that fires on every round)", () => {
    const es = engine([0, 5]);
    es.C[3] = 1e7;
    step(es);
    assert.deepEqual(Array.from(es.scale), [1, 1]);
  });

  it("scales each coordinate of the candidates and of the mean step (catches scale left out of sample or update)", () => {
    const run = (scale: readonly number[]): number[] => {
      const es = engine([0, 5]);
      es.sigma = 0.01;
      es.scale.set(scale);
      const batch = batchOf(6, 2);
      CmaKernel.sample(es, batch, ScriptedRng.make(words(CALM)));
      // The offset of the first candidate from the start, then of the new mean.
      const offsets = [batch[0]![0]! / 2, (batch[0]![1]! - 5) / 10];
      CmaKernel.update(es, Int32Array.of(2, 0, 3, 5, 1, 4), zeros, distinct);
      return [...offsets, es.mean[0]! - 0.5, es.mean[1]! - 0.5];
    };
    const plain = run([1, 1]);
    near(
      run([2, 0.25]),
      [plain[0]! * 2, plain[1]! * 0.25, plain[2]! * 2, plain[3]! * 0.25],
      "offsets",
    );
  });
});

/** The covariance after one batch of zero steps from `pc = 0`: only the decay, `keep · C`. */
function decayed(es: CmaKernel.Cma): number {
  return 1 - es.c1 - es.cmu * es.weightSum;
}

function stillStep(es: CmaKernel.Cma): void {
  CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(stillDraws()));
  CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), zeros, distinct);
}

/** Variance `variance` along (1, 1) and 1 across it: equal diagonal, so no coordinate relief applies. */
function tilt(es: CmaKernel.Cma, variance: number): void {
  es.C[0] = (variance + 1) / 2;
  es.C[1] = (variance - 1) / 2;
  es.C[3] = (variance + 1) / 2;
}

describe("CmaKernel linear relief", () => {
  it("moves C into tf at condition 1e12 and not below (catches a threshold off by orders of magnitude, or no relief)", () => {
    for (const [variance, expected] of [
      [1e13, true],
      [1e11, false],
    ] as const) {
      const es = engine([0, 5]);
      tilt(es, variance);
      stillStep(es);
      assert.equal(es.tilted, expected, String(variance));
    }
  });

  it("leaves tf with tf·tfᵀ equal to the sampled covariance and C, B, D, scale the identity (catches a relief that changes the distribution)", () => {
    const es = engine([0, 5]);
    tilt(es, 1e13);
    const keep = decayed(es);
    const before = [es.C[0]!, es.C[1]!, es.C[3]!].map((v) => keep * v);
    stillStep(es);
    assert.equal(es.tilted, true);
    const { tf } = es;
    near(
      [
        tf[0]! * tf[0]! + tf[1]! * tf[1]!,
        tf[0]! * tf[2]! + tf[1]! * tf[3]!,
        tf[2]! * tf[2]! + tf[3]! * tf[3]!,
      ],
      before,
      "tf tfT",
    );
    assert.deepEqual(Array.from(es.C), [1, 0, 0, 1]);
    assert.deepEqual(Array.from(es.B), [1, 0, 0, 1]);
    assert.deepEqual(Array.from(es.D), [1, 1]);
    assert.deepEqual(Array.from(es.scale), [1, 1]);
  });

  it("carries the old scale into tf and leaves the mean where it was (catches scale dropped, or the mean pushed through the inverse)", () => {
    const es = engine([0, 5]);
    tilt(es, 1e13);
    es.scale.set([1, 3]);
    const keep = decayed(es);
    const c = [es.C[0]!, es.C[1]!, es.C[3]!].map((v) => keep * v);
    CmaKernel.sample(es, batchOf(6, 2), ScriptedRng.make(stillDraws()));
    es.mean.set([0.25, 0.75]);
    CmaKernel.update(es, Int32Array.of(0, 1, 2, 3, 4, 5), zeros, distinct);
    assert.equal(es.tilted, true);
    assert.deepEqual(Array.from(es.mean), [0.25, 0.75]);
    const { tf } = es;
    // tf·tfᵀ = S·C·S with S = diag(1, 3).
    near(
      [
        tf[0]! * tf[0]! + tf[1]! * tf[1]!,
        tf[0]! * tf[2]! + tf[1]! * tf[3]!,
        tf[2]! * tf[2]! + tf[3]! * tf[3]!,
      ],
      [c[0]!, 3 * c[1]!, 9 * c[2]!],
      "tf tfT",
    );
  });

  it("maps the rank-one path through the inverse root, so tf·pc is the old path (catches pc left alone, or scaled by D instead of 1/D)", () => {
    const es = engine([0, 5]);
    tilt(es, 1e13);
    es.pc.set([0.5, 0.25]);
    stillStep(es);
    const keepPath = 1 - es.cc;
    const { tf, pc } = es;
    // tf has condition 3e6, so the product is only good to about 1e-9.
    for (const [i, expected] of [keepPath * 0.5, keepPath * 0.25].entries()) {
      const got = tf[i * 2]! * pc[0]! + tf[i * 2 + 1]! * pc[1]!;
      assert.ok(Math.abs(got - expected) < 1e-9, `tf pc[${i}]: ${got} vs ${expected}`);
    }
  });

  it("happens once: a later ill-conditioned C stays in C (catches the relief repeating and compounding rounding)", () => {
    const es = engine([0, 5]);
    tilt(es, 1e13);
    stillStep(es);
    const tf = Array.from(es.tf);
    tilt(es, 1e13);
    stillStep(es);
    assert.deepEqual(Array.from(es.tf), tf);
    assert.ok(es.D[1]! / es.D[0]! > 1e6 || es.D[0]! / es.D[1]! > 1e6);
  });

  it("applies tf to the offset of every candidate and of the mean step, not its transpose (catches tf skipped in sample or update, or transposed)", () => {
    const run = (tf: readonly number[]): number[] => {
      const es = engine([0, 5]);
      es.sigma = 0.01;
      es.tilted = true;
      es.tf.set(tf);
      const batch = batchOf(6, 2);
      CmaKernel.sample(es, batch, ScriptedRng.make(words(CALM)));
      const offsets = [batch[0]![0]! / 2, (batch[0]![1]! - 5) / 10];
      CmaKernel.update(es, Int32Array.of(2, 0, 3, 5, 1, 4), zeros, distinct);
      return [...offsets, es.mean[0]! - 0.5, es.mean[1]! - 0.5];
    };
    const plain = run([1, 0, 0, 1]);
    const skewed = run([2, 1, 0, 0.25]);
    near(
      skewed,
      [2 * plain[0]! + plain[1]!, 0.25 * plain[1]!, 2 * plain[2]! + plain[3]!, 0.25 * plain[3]!],
      "offsets",
    );
  });

  it("measures the step through tf and scale, per coordinate of u (catches the collapse test ignoring tf, or scale inside tf)", () => {
    const es = engine([0, 5]);
    es.tilted = true;
    es.tf.set([3, 4, 0, 1]);
    es.scale.set([1, 2]);
    stillStep(es);
    // Row 0 of tf·S·C·S·tfᵀ with C = keep·I: keep·(3² + (4·2)²).
    near([es.widest ** 2], [decayed(es) * (9 + 64)], "widest");
  });

  it("a search whose tf shrinks every coordinate below 1e-12 of the box converges (catches the step measured before tf)", () => {
    const es = engine([0, 5]);
    es.tilted = true;
    es.tf.set([1e-14, 0, 0, 1e-14]);
    stillStep(es);
    assert.equal(es.converged, true);
  });
});

describe("CmaKernel positive definiteness", () => {
  it("repairs a covariance with a negative eigenvalue by adding the old smallest eigenvalue, doubling per retry (catches a floor at 1e-30 that makes axis ratios of 1e15, or a repair that does not double)", () => {
    const es = engine([0, 5]);
    // Eigenvalues 6 and -4 (along (1, 1) and (1, -1)); D starts at 1, so the amounts are 1, 2, 4.
    es.C.set([1, 5, 0, 1]);
    stillStep(es);
    const keep = decayed(es);
    // Each retry adds to the diagonal; -4·keep + 1 + 2 + 4 > 0 is the first sum that does.
    near([es.C[0]!, es.C[1]!, es.C[3]!], [keep + 7, 5 * keep, keep + 7], "C");
    assert.ok(es.D[0]! > 0.1 && es.D[1]! > 0.1, Array.from(es.D).join());
    near([es.D[0]! ** 2 + es.D[1]! ** 2], [2 * (keep + 7)], "trace");
  });
});
