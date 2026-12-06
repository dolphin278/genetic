import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as DetMath from "../internal/DetMath.ts";
import { detMathHash } from "./fixtures/DetMathHash.ts";
import { ulpDistance } from "./fixtures/Ulp.ts";

function near(got: number, want: number, ulps: number, label: string): void {
  const d = ulpDistance(got, want);
  assert.ok(d <= ulps, `${label}: got ${got}, Math gives ${want} (${d} ulp)`);
}

describe("DetMath.log", () => {
  it("special values follow IEEE (catches a NaN or sign slip at the edges)", () => {
    assert.ok(Number.isNaN(DetMath.log(NaN)));
    assert.ok(Number.isNaN(DetMath.log(-1)));
    assert.ok(Number.isNaN(DetMath.log(-Infinity)));
    assert.equal(DetMath.log(0), -Infinity);
    assert.equal(DetMath.log(-0), -Infinity);
    assert.equal(DetMath.log(Infinity), Infinity);
    assert.equal(DetMath.log(1), 0);
  });

  it("each fdlibm branch stays within 1 ulp of Math.log (catches a wrong branch condition or constant)", () => {
    const cases: readonly [number, string][] = [
      [2, "f = 0, k != 0"],
      [1024, "f = 0, k = 10"],
      [1 + 2 ** -30, "|f| < 2^-20, k = 0"],
      [2 * (1 + 2 ** -30), "|f| < 2^-20, k != 0"],
      [1 - 2 ** -22, "hx = 0xfffff halved, f < 0 tiny, k = 0"],
      [2 - 2 ** -21, "hx = 0xfffff halved, f < 0 tiny, k = 1"],
      [1.39, "0x6147a < hx < 0x6a09c, k = 0"],
      [2.78, "0x6147a < hx < 0x6a09c, k = 1"],
      [1.42, "hx >= 0x6a09c halved into the 0x6147a..0x6b851 window"],
      [1.1, "small hx, k = 0"],
      [3.3, "small hx, k = 1"],
      [0.75, "m >= sqrt2 halved to k = 0"],
      [1e300, "normalize: x >= 2^64 loop"],
      [1e-300, "normalize: x < 1 loop"],
      [5e-324, "smallest subnormal"],
      [2.2250738585072014e-308, "smallest normal"],
      [1.7976931348622157e308, "largest double"],
      [12345.678, "all binary steps"],
    ];
    for (const [x, label] of cases) near(DetMath.log(x), Math.log(x), 1, label);
  });
});

describe("DetMath.exp", () => {
  it("special values, thresholds and overflow/underflow (catches a wrong threshold constant)", () => {
    assert.ok(Number.isNaN(DetMath.exp(NaN)));
    assert.equal(DetMath.exp(Infinity), Infinity);
    assert.equal(DetMath.exp(-Infinity), 0);
    assert.equal(DetMath.exp(709.79), Infinity);
    assert.equal(DetMath.exp(-745.14), 0);
    assert.equal(DetMath.exp(0), 1);
    assert.equal(DetMath.exp(-745.13), 5e-324);
    // k = 63 scaling boundary (catches k >= 63 overflowing a finite result)
    assert.equal(DetMath.exp(709.1759294271469), 9.799250253205e307);
    assert.equal(DetMath.exp(709.5), 1.3549863193146328e308);
  });

  it("each fdlibm branch stays within 1 ulp of Math.exp (catches a wrong reduction or scaling)", () => {
    const cases: readonly [number, string][] = [
      [709.782712893384, "just below overflow, k = 1024"],
      [709.7825, "|x| >= 709.78 but finite"],
      [-709.7825, "negative |x| >= 709.78, normal result"],
      [0.5, "0.5 ln2 < |x| < 1.5 ln2, positive"],
      [-0.5, "0.5 ln2 < |x| < 1.5 ln2, negative"],
      [3.7, "|x| >= 1.5 ln2, positive (floor)"],
      [-3.7, "|x| >= 1.5 ln2, negative (truncation toward zero)"],
      [1e-10, "|x| < 2^-28"],
      [-1e-10, "|x| < 2^-28, negative"],
      [0.2, "k = 0 polynomial"],
      [-0.2, "k = 0 polynomial, negative"],
      [100, "scale: k > 63"],
      [-100, "scale: k < -63"],
      [-708.5, "k = -1022: subnormal path"],
      [-740, "deep subnormal"],
      [1, "e"],
    ];
    for (const [x, label] of cases) near(DetMath.exp(x), Math.exp(x), 1, label);
  });
});

describe("DetMath.cos and pow", () => {
  it("cos special values and every quadrant (catches a swapped kernel or sign)", () => {
    assert.ok(Number.isNaN(DetMath.cos(NaN)));
    assert.ok(Number.isNaN(DetMath.cos(Infinity)));
    assert.ok(Number.isNaN(DetMath.cos(-Infinity)));
    assert.equal(DetMath.cos(0), 1);
    assert.equal(DetMath.cos(-0), 1);
    const cases: readonly [number, string][] = [
      [0.5, "no reduction"],
      [-0.7, "no reduction, negative"],
      [1, "n = 1"],
      [3, "n = 2"],
      [4.7, "n = 3"],
      [6.2, "n = 4 -> quadrant 0"],
      [-4.7, "negative argument"],
      [123456.789, "medium"],
      [999999.5, "|x| near 1e6"],
    ];
    for (const [x, label] of cases) near(DetMath.cos(x), Math.cos(x), 2, label);
  });

  it("cos beyond 2^30 is deterministic, finite and bounded (catches NaN from an unreduced huge argument)", () => {
    for (const x of [2 ** 30, 1e15, 1e300, -1e300, 1.7976931348622157e308]) {
      const y = DetMath.cos(x);
      assert.ok(Number.isFinite(y) && y >= -1 && y <= 1, `cos(${x}) = ${y}`);
      assert.equal(DetMath.cos(x), y);
    }
    // a `%`-reduced argument below pi/4 must reach the kernel reduced (catches
    // kernelCos(x) on the unreduced x: cos(2^30 + 1) was -3.1e115)
    for (let i = 0; i < 2000; i++) {
      const x = 2 ** 30 + i * 0.37;
      const y = DetMath.cos(x);
      assert.ok(y >= -1 && y <= 1, `cos(${x}) = ${y}`);
    }
    // the 2^30 boundary takes the `%` path (catches t > 2^30); values pinned
    assert.equal(DetMath.cos(2 ** 30), 0.7867071487801878);
    assert.equal(DetMath.cos(2 ** 30 - 1), -0.09440264298836658);
  });

  it("pow is exp(y·log x) (catches swapped arguments)", () => {
    assert.equal(DetMath.pow(2, 10), DetMath.exp(10 * DetMath.log(2)));
    near(DetMath.pow(2, 0.5), Math.SQRT2, 2, "sqrt 2");
    assert.equal(DetMath.pow(1, 123), 1);
    assert.ok(Number.isNaN(DetMath.pow(-2, 0.5)));
  });
});

it("D2: DetMath hash over 10^5 seeded inputs equals the committed probe golden (catches FMA contraction or runtime libm leaking in)", async () => {
  const golden = await readFile(
    new URL("../../scripts/smoke/probes/p4-detmath-hash.out", import.meta.url),
    "utf8",
  );
  assert.equal(`P4 detmath-hash ${detMathHash(100_000)}\n`, golden);
});
