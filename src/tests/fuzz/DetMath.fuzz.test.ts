import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as DetMath from "../../internal/DetMath.ts";
import { fuzzRuns, ulpDistance } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const dv = new DataView(new ArrayBuffer(8));

/** A positive finite double from raw bits: uniform over exponents, subnormals included. */
const positiveDouble = Arb.map(
  Arb.tuple(Arb.integer(0, 0x7fef_ffff), Arb.integer(0, 0xffff_ffff)),
  ([hi, lo]) => {
    dv.setUint32(0, hi);
    dv.setUint32(4, lo);
    return dv.getFloat64(0);
  },
);
const specials = [
  0,
  -0,
  Infinity,
  -Infinity,
  NaN,
  5e-324,
  -5e-324,
  2.2250738585072014e-308,
  1.7976931348622157e308,
  1,
  -1,
];

describe("D1: DetMath within 2 ulp of Math.* on sampled domains (catches a wrong polynomial constant)", () => {
  it("log over every positive finite double, subnormals included", () => {
    Prop.assert(positiveDouble, (x) => ulpDistance(DetMath.log(x), Math.log(x)) <= 2, {
      numRuns: runs,
    });
  });

  it("exp over [-745.2, 709.8], including the subnormal results", () => {
    Prop.assert(Arb.float(-745.2, 709.8), (x) => ulpDistance(DetMath.exp(x), Math.exp(x)) <= 2, {
      numRuns: runs,
    });
  });

  it("cos over |x| <= 1e6 and over |x| <= 8", () => {
    Prop.assert(Arb.float(-1e6, 1e6), (x) => ulpDistance(DetMath.cos(x), Math.cos(x)) <= 2, {
      numRuns: runs,
    });
    Prop.assert(Arb.float(-8, 8), (x) => ulpDistance(DetMath.cos(x), Math.cos(x)) <= 2, {
      numRuns: runs,
    });
  });

  it("pow(x, y) within 8 ulp for |y·log x| <= 1, the SBX/polynomial exponent range", () => {
    const arb = Arb.filter(
      Arb.tuple(Arb.float(1e-3, 4), Arb.float(-1, 1)),
      ([x, y]) => Math.abs(y * Math.log(x)) <= 1,
    );
    Prop.assert(arb, ([x, y]) => ulpDistance(DetMath.pow(x, y), Math.pow(x, y)) <= 8, {
      numRuns: runs,
    });
  });

  it("special and extreme values: same NaN/±Infinity/0 class and within 2 ulp (0, -0, ±Infinity, NaN, subnormal, ±1)", () => {
    for (const x of specials) {
      assert.ok(ulpDistance(DetMath.log(x), Math.log(x)) <= 2, `log(${x})`);
      assert.ok(ulpDistance(DetMath.exp(x), Math.exp(x)) <= 2, `exp(${x})`);
      if (Math.abs(x) <= 1e6 || !Number.isFinite(x)) {
        assert.ok(ulpDistance(DetMath.cos(x), Math.cos(x)) <= 2, `cos(${x})`);
      }
    }
  });
});
