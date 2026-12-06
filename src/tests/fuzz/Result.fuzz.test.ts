import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Result from "../../Result.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const codes: readonly Result.ConfigErrorCode[] = [
  "not-integer",
  "out-of-range",
  "not-finite",
  "length-mismatch",
  "empty",
  "invalid-choice",
  "missing",
];

it("orThrow round-trips Ok values and throws RangeError(message, {cause}) for every ConfigError (catches a lost cause)", () => {
  const errArb = Arb.tuple(Arb.integer(0, codes.length - 1), Arb.string(), Arb.string());
  Prop.assert(
    Arb.tuple(Arb.integer(), errArb),
    ([v, [ci, path, message]]) => {
      if (Result.orThrow(Result.ok(v)) !== v) return false;
      const e = Result.configError(codes[ci]!, path, message);
      try {
        Result.orThrow(Result.err(e));
        return false;
      } catch (thrown) {
        return thrown instanceof RangeError && thrown.message === message && thrown.cause === e;
      }
    },
    { numRuns: fuzzRuns() },
  );
});
