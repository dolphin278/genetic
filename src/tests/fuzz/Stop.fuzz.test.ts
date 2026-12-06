import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Stop from "../../Stop.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

function accepts(f: () => Stop.Stop): boolean {
  try {
    f();
    return true;
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return false;
  }
}

const num = Arb.oneOf(
  Arb.integer(-5, 5),
  Arb.float(-1e3, 1e3),
  Arb.constantFrom(NaN, Infinity, -Infinity, 0, -0, 2 ** 53, 0.5),
);

it("each Stop constructor accepts exactly its documented domain (catches a too-loose or too-strict check)", () => {
  Prop.assert(
    Arb.tuple(num, num),
    ([x, y]) =>
      accepts(() => Stop.generations(x)) === (Number.isSafeInteger(x) && x >= 0) &&
      accepts(() => Stop.evaluations(x)) === (Number.isSafeInteger(x) && x >= 1) &&
      accepts(() => Stop.target(x)) === Number.isFinite(x) &&
      accepts(() => Stop.time(x)) === (Number.isFinite(x) && x > 0) &&
      accepts(() => Stop.stagnation(x, y)) ===
        (Number.isSafeInteger(x) && x >= 1 && Number.isFinite(y) && y >= 0),
    { numRuns: fuzzRuns() },
  );
});
