import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Random from "../../Random.ts";
import * as Selection from "../../Selection.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

// Canonical scores are never NaN and never -Infinity (invalid = +Infinity).
const scoreArb = Arb.oneOf(
  Arb.constantFrom(0, -0, 1, -1, 2.5, Infinity, 1e308, -1e308, Number.MIN_VALUE),
  Arb.float(-1e6, 1e6),
);
const violationArb = Arb.oneOf(Arb.constantFrom(0, 0, 0, 1, 2.5), Arb.float(0, 10));
const rowsArb = Arb.chain(Arb.integer(1, 70), (n) =>
  Arb.tuple(
    Arb.array(scoreArb, { minLength: n, maxLength: n }),
    Arb.array(violationArb, { minLength: n, maxLength: n }),
  ),
);
const selectionArb: Arb.Arbitrary<(n: number) => Selection.Selection> = Arb.oneOf(
  Arb.map(
    Arb.float(0, 1),
    (u) => (n: number) => Selection.tournament(1 + Math.floor(u * n) - (u === 1 ? 1 : 0)),
  ),
  Arb.map(Arb.float(1e-9, 1), (f) => () => Selection.truncation(f)),
  Arb.map(Arb.float(1, 2), (p) => () => Selection.rank(p)),
  Arb.constant(() => Selection.roulette()),
);

it("S1: order equals a naive comparator sort on (violation, score, index) (catches merge-sort bugs; violation ignored)", () => {
  Prop.assert(
    rowsArb,
    ([scores, viols]) => {
      const n = scores.length;
      const out = new Int32Array(n);
      Selection.order(
        Float64Array.from(scores),
        Float64Array.from(viols),
        n,
        out,
        Selection.scratch(n),
      );
      const naive = scores
        .map((_, i) => i)
        .toSorted(
          (a, b) =>
            viols[a]! - viols[b]! ||
            (scores[a]! < scores[b]! ? -1 : scores[a]! > scores[b]! ? 1 : a - b),
        );
      for (let i = 0; i < n; i++) if (out[i] !== naive[i]) return false;
      return true;
    },
    { numRuns: fuzzRuns() },
  );
});

it("S2: select returns indices in [0, n) for every kind and any scores, incl. negative, ±0, +Infinity, all-invalid (catches OL #1 index past the end)", () => {
  Prop.assert(
    Arb.tuple(rowsArb, selectionArb, Arb.bigint(0n, 2n ** 64n - 1n), Arb.integer(1, 40)),
    ([[scores, viols], mk, seed, count]) => {
      const n = scores.length;
      const s = mk(n);
      if (!Selection.validate(s, n)[0]) return false;
      const sc = Float64Array.from(scores);
      const v = Float64Array.from(viols);
      const scr = Selection.scratch(n);
      const ord = new Int32Array(n);
      Selection.order(sc, v, n, ord, scr);
      const out = new Int32Array(count).fill(-1);
      Selection.select(s, sc, v, ord, n, Random.stream(seed, 0, 0), out, count, scr);
      for (const row of out) if (!(row >= 0 && row < n)) return false;
      // roulette never picks a zero-weight (invalid or infeasible) row while a valid one exists
      if (s.kind === "roulette") {
        let anyValid = false;
        for (let i = 0; i < n; i++) if (v[i] === 0 && sc[i]! < Infinity) anyValid = true;
        if (anyValid)
          for (const row of out) if (!(v[row] === 0 && sc[row]! < Infinity)) return false;
      }
      return true;
    },
    { numRuns: fuzzRuns() },
  );
});
