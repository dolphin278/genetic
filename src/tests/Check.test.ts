import { it } from "node:test";
import assert from "node:assert/strict";
import { numberType, show } from "../internal/Check.ts";

it("show names every JavaScript type with its value (catches a type printed as its coerced value)", () => {
  const cases: readonly [unknown, string][] = [
    ["10", 'string "10"'],
    [10, "number 10"],
    [10n, "bigint 10n"],
    [true, "boolean true"],
    [undefined, "undefined"],
    [() => 1, "a function"],
    [Symbol("s"), "a symbol"],
    [null, "null"],
    [[1], "an array"],
    [{}, "an object"],
  ];
  for (const [value, want] of cases) assert.equal(show(value), want);
});

it("numberType passes every number, NaN included, and rejects other types with invalid-type (catches NaN reported as a type error)", () => {
  for (const n of [0, -1.5, NaN, Infinity]) assert.equal(numberType(n, "x"), undefined);
  const e = numberType("3" as unknown as number, "x"); // cast-ok: untyped input on purpose
  assert.deepEqual(e, {
    code: "invalid-type",
    path: "x",
    message: 'x must be a number, got string "3"',
  });
});
