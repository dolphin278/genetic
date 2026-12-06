import { it } from "node:test";
import assert from "node:assert/strict";
import { unreachable } from "../internal/Unreachable.ts";

it("unreachable throws TypeError naming the value (catches a silent fall-through)", () => {
  assert.throws(() => unreachable("ghost" as never), { name: "TypeError", message: /ghost/ });
});
