import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Result from "../Result.ts";

describe("Result", () => {
  it("ok/err build tagged tuples (catches swapped tags)", () => {
    assert.deepEqual(Result.ok(3), [true, 3]);
    assert.deepEqual(Result.err("x"), [false, "x"]);
  });

  it("R1: orThrow throws RangeError whose cause is the ConfigError itself (catches lost cause / wrong error type)", () => {
    const e = Result.configError(
      "out-of-range",
      "populationSize",
      "populationSize must be an integer >= 2, got 1",
    );
    assert.deepEqual(e, {
      code: "out-of-range",
      path: "populationSize",
      message: "populationSize must be an integer >= 2, got 1",
    });
    const r: Result.Result<number, Result.ConfigError> = Result.err(e);
    assert.throws(
      () => Result.orThrow(r),
      (thrown: unknown) =>
        thrown instanceof RangeError && thrown.message === e.message && thrown.cause === e,
    );
  });

  it("orThrow returns the Ok value unchanged (catches unwrapping the wrong slot)", () => {
    const value = { a: 1 };
    assert.equal(Result.orThrow(Result.ok(value)), value);
  });
});
