import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Selection from "../Selection.ts";
import * as Kernel from "../internal/SelectionKernel.ts";
import * as Random from "../Random.ts";
import * as ScriptedRng from "./fixtures/ScriptedRng.ts";

const MAX_FLOAT = 1 - 2 ** -53;

function ordered(score: readonly number[], violation?: readonly number[]): Int32Array {
  const n = score.length;
  const out = new Int32Array(n);
  Kernel.order(
    Float64Array.from(score),
    violation === undefined ? new Float64Array(n) : Float64Array.from(violation),
    n,
    out,
    Kernel.scratch(n),
  );
  return out;
}

function pick(
  s: Selection.Selection,
  score: readonly number[],
  words: readonly bigint[],
  count: number,
  violation?: readonly number[],
): number[] {
  const n = score.length;
  const sc = Float64Array.from(score);
  const v = violation === undefined ? new Float64Array(n) : Float64Array.from(violation);
  const ord = new Int32Array(n);
  const scr = Kernel.scratch(n);
  Kernel.order(sc, v, n, ord, scr);
  const out = new Int32Array(count);
  const rng = ScriptedRng.make(words);
  Kernel.select(s, sc, v, ord, n, rng, out, count, scr);
  assert.equal(ScriptedRng.used(rng), words.length, "every scripted draw consumed");
  return [...out];
}

describe("Selection constructors and validate", () => {
  it("constructors fill documented defaults (catches a wrong default size or pressure)", () => {
    assert.deepEqual(Selection.tournament(), { kind: "tournament", size: 2 });
    assert.deepEqual(Selection.tournament(5), { kind: "tournament", size: 5 });
    assert.deepEqual(Selection.truncation(0.3), { kind: "truncation", fraction: 0.3 });
    assert.deepEqual(Selection.rank(), { kind: "rank", pressure: 1.5 });
    assert.deepEqual(Selection.rank(2), { kind: "rank", pressure: 2 });
    assert.deepEqual(Selection.roulette(), { kind: "roulette" });
  });

  it("validate accepts in-range values and reports code + path for each bad field (catches unvalidated selection reaching kernels)", () => {
    const okCases: readonly Selection.Selection[] = [
      Selection.tournament(1),
      Selection.tournament(10),
      Selection.truncation(1),
      Selection.truncation(1e-9),
      Selection.rank(1),
      Selection.rank(2),
      Selection.roulette(),
    ];
    for (const s of okCases) assert.deepEqual(Kernel.validate(s, 10), [true, s]);
    const bad: readonly [Selection.Selection, string, string][] = [
      [Selection.tournament(NaN), "not-finite", "selection.size"],
      [Selection.tournament(1.5), "not-integer", "selection.size"],
      [Selection.tournament(0), "out-of-range", "selection.size"],
      [Selection.tournament(11), "out-of-range", "selection.size"],
      [Selection.truncation(Infinity), "not-finite", "selection.fraction"],
      [Selection.truncation(0), "out-of-range", "selection.fraction"],
      [Selection.truncation(1.01), "out-of-range", "selection.fraction"],
      [Selection.rank(NaN), "not-finite", "selection.pressure"],
      [Selection.rank(0.99), "out-of-range", "selection.pressure"],
      [Selection.rank(2.01), "out-of-range", "selection.pressure"],
    ];
    for (const [s, code, path] of bad) {
      const r = Kernel.validate(s, 10);
      assert.equal(r[0], false, JSON.stringify(s));
      if (!r[0]) {
        assert.equal(r[1].code, code);
        assert.equal(r[1].path, path);
        assert.match(r[1].message, /got/);
      }
    }
  });

  it("validate rejects an unknown kind from untyped callers with invalid-choice (catches a switch without default)", () => {
    // @ts-expect-error deliberately outside the union
    const r = Kernel.validate({ kind: "sus" }, 10);
    assert.equal(r[0], false);
    if (!r[0]) {
      assert.equal(r[1].code, "invalid-choice");
      assert.equal(r[1].path, "selection.kind");
      assert.match(r[1].message, /got sus/);
    }
  });

  it("scratch rejects a capacity that is not an integer >= 1 (catches zero-length buffers)", () => {
    assert.throws(() => Kernel.scratch(0), RangeError);
    assert.throws(() => Kernel.scratch(1.5), RangeError);
  });
});

describe("Kernel.order", () => {
  it("sorts by violation, then score, then index (catches violation ignored / unstable ties)", () => {
    assert.deepEqual([...ordered([3, -1, 2, Infinity])], [1, 2, 0, 3]);
    assert.deepEqual([...ordered([5, 5, 0, 5], [0, 0, 1, 0])], [0, 1, 3, 2]);
    assert.deepEqual([...ordered([-0, 0, -0])], [0, 1, 2]);
    assert.deepEqual([...ordered([Infinity, Infinity, 1], [2, 2, 3])], [0, 1, 2]);
  });

  it("merges runs past 16 rows, with odd and even pass counts (catches a lost copy-back after the last merge)", () => {
    for (const n of [17, 33, 64, 100]) {
      const score: number[] = [];
      for (let i = 0; i < n; i++) score.push((i * 37) % 11);
      const expected = score.map((_, i) => i).toSorted((a, b) => score[a]! - score[b]! || a - b);
      assert.deepEqual([...ordered(score)], expected, `n=${n}`);
    }
  });

  it("throws RangeError when n exceeds the scratch capacity or is < 1 (catches out-of-bounds scratch writes)", () => {
    const s = new Float64Array(4);
    assert.throws(() => Kernel.order(s, s, 4, new Int32Array(4), Kernel.scratch(3)), RangeError);
    assert.throws(() => Kernel.order(s, s, 0, new Int32Array(4), Kernel.scratch(3)), RangeError);
    const rng = Random.stream(1n, 0, 0);
    assert.throws(
      () =>
        Kernel.select(
          Selection.roulette(),
          s,
          s,
          new Int32Array(4),
          4,
          rng,
          new Int32Array(1),
          1,
          Kernel.scratch(2),
        ),
      RangeError,
    );
  });
});

describe("Kernel.select (hand-computed draws)", () => {
  it("select throws TypeError on a kind outside the union (catches a silent no-op that leaves stale parents)", () => {
    const sc = Kernel.scratch(2);
    const z = new Float64Array(2);
    // @ts-expect-error deliberately outside the union
    const sus: Selection.Selection = { kind: "sus" };
    const rng = Random.stream(1n, 0, 0);
    assert.throws(
      () => Kernel.select(sus, z, z, Int32Array.of(0, 1), 2, rng, new Int32Array(1), 1, sc),
      TypeError,
    );
  });

  // score [3, -1, 2, Inf] -> order [1, 2, 0, 3]; pos = [2, 0, 1, 3]
  const score = [3, -1, 2, Infinity];

  it("tournament keeps the draw with the smaller order position (catches comparing raw scores or keeping the last draw)", () => {
    const words = [0, 3, 3, 1, 2, 2].map((v) => ScriptedRng.int(v, 4));
    assert.deepEqual(pick(Selection.tournament(2), score, words, 3), [0, 1, 2]);
    assert.deepEqual(pick(Selection.tournament(1), score, [ScriptedRng.int(3, 4)], 1), [3]);
  });

  it("tournament breaks a (violation, score) tie by keeping the first draw, whatever the row index (catches the 19:1 low-row bias)", () => {
    // rows 1 and 3 tie; first draw 3, then 1: the earlier draw (3) stays
    const tied = [5, 2, 7, 2];
    assert.deepEqual(
      pick(
        Selection.tournament(2),
        tied,
        [3, 1].map((v) => ScriptedRng.int(v, 4)),
        1,
      ),
      [3],
    );
    assert.deepEqual(
      pick(
        Selection.tournament(2),
        tied,
        [1, 3].map((v) => ScriptedRng.int(v, 4)),
        1,
      ),
      [1],
    );
    // equal score, lower violation still wins
    assert.deepEqual(
      pick(
        Selection.tournament(2),
        tied,
        [3, 1].map((v) => ScriptedRng.int(v, 4)),
        1,
        [0, 0, 0, 1],
      ),
      [1],
    );
    // all tied: each row wins about 1/n of 4,000 picks
    const n = 4;
    const flat = new Float64Array(n);
    const ord = new Int32Array(n);
    const scr = Kernel.scratch(n);
    Kernel.order(flat, flat, n, ord, scr);
    const out = new Int32Array(4000);
    Kernel.select(
      Selection.tournament(2),
      flat,
      flat,
      ord,
      n,
      Random.stream(9n, 0, 0),
      out,
      4000,
      scr,
    );
    const hits = [0, 0, 0, 0];
    for (const r of out) hits[r]! += 1;
    for (const h of hits) assert.ok(h > 850 && h < 1150, `hits ${hits.join(",")}`);
  });

  it("rank gives tied rows the average weight of their positions (catches ties ranked by row index)", () => {
    // scores [1, 1, 2, 2], rank(2): position weights 2, 4/3, 2/3, 0 -> tied pairs 5/3, 5/3, 1/3, 1/3 (total 4)
    // u = 0.4375·4 = 1.75 lands in row 1 (old weights put it in row 0)
    assert.deepEqual(pick(Selection.rank(2), [1, 1, 2, 2], [ScriptedRng.float(0.4375)], 1), [1]);
    // u = 0.9375·4 = 3.75 lands in the last row, whose own position weight is 0
    assert.deepEqual(pick(Selection.rank(2), [1, 1, 2, 2], [ScriptedRng.float(0.9375)], 1), [3]);
  });

  it("order with lateFirst puts later rows first on a tie (catches plus survival preferring parents on a plateau)", () => {
    const n = 40; // past one insertion run, so the merge honours it too
    const flat = new Float64Array(n);
    const ord = new Int32Array(n);
    Kernel.order(flat, flat, n, ord, Kernel.scratch(n), true);
    assert.deepEqual(
      [...ord],
      Array.from({ length: n }, (_, i) => n - 1 - i),
    );
    const sc = Float64Array.of(1, 0, 1, 0);
    const ord4 = new Int32Array(4);
    Kernel.order(sc, new Float64Array(4), 4, ord4, Kernel.scratch(4), true);
    assert.deepEqual([...ord4], [3, 1, 2, 0]);
  });

  it("truncation draws uniformly among the best ceil(f·n) (catches m = floor, which excludes the boundary member)", () => {
    // ceil(0.3 * 4) = 2: int(r, 2) = 1 -> order[1] = 2
    assert.deepEqual(pick(Selection.truncation(0.3), score, [ScriptedRng.int(1, 2)], 1), [2]);
    assert.deepEqual(pick(Selection.truncation(1), score, [ScriptedRng.int(3, 4)], 1), [3]);
  });

  it("rank maps u = float·total to a position by prefix sum (catches weights indexed by row instead of position)", () => {
    // weights 1.5, 7/6, 5/6, 0.5 (total 4): u = 2 -> position 1 -> row 2; u = 0 -> row 1; u ~ 4 -> row 3
    const words = [0.5, 0, MAX_FLOAT].map(ScriptedRng.float);
    assert.deepEqual(pick(Selection.rank(1.5), score, words, 3), [2, 1, 3]);
    assert.deepEqual(pick(Selection.rank(), [7], [ScriptedRng.float(0.75)], 1), [0]);
  });

  it("rank(2) never picks the zero-weight worst even when u rounds up to the total (catches clamping to n-1)", () => {
    assert.deepEqual(pick(Selection.rank(2), score, [ScriptedRng.float(MAX_FLOAT)], 1), [0]);
  });

  it("roulette uses windowed weights (worstValid - score) + δ with invalid rows at 0 (catches summing raw fitness)", () => {
    // valid rows 0..2: worst 3, best -1, δ = 1 -> weights 1, 5, 2, 0 (total 8)
    const words = [0, 0.125, 0.75, MAX_FLOAT].map(ScriptedRng.float);
    assert.deepEqual(pick(Selection.roulette(), score, words, 4), [0, 1, 2, 2]);
  });

  it("roulette gives equal weights when all valid scores tie, and skips infeasible rows (catches δ = 0 -> total 0)", () => {
    const words = [0, 0.5, MAX_FLOAT].map(ScriptedRng.float);
    assert.deepEqual(pick(Selection.roulette(), [4, 4, 4], words, 3, [0, 1, 0]), [0, 2, 2]);
  });

  it("roulette with no valid member falls back to rank(2) over the order (catches NaN weights / index past the end)", () => {
    // all infeasible: order by violation [2, 0, 1, 3]; rank(2) weights 2, 4/3, 2/3, 0
    const words = [0, MAX_FLOAT].map(ScriptedRng.float);
    assert.deepEqual(pick(Selection.roulette(), [1, 2, 3, 4], words, 2, [2, 3, 1, 9]), [2, 1]);
  });

  it("truncation(0.07) on n = 100 and truncation(0.28) on n = 25 use exactly 7 rows (catches ceil of 7.000000000000001 = 8)", () => {
    for (const [f, n] of [
      [0.07, 100],
      [0.28, 25],
    ] as const) {
      const scores = Float64Array.from({ length: n }, (_, i) => i);
      const v = new Float64Array(n);
      const scr = Kernel.scratch(n);
      const ord = new Int32Array(n);
      Kernel.order(scores, v, n, ord, scr);
      const out = new Int32Array(20_000);
      Kernel.select(
        Selection.truncation(f),
        scores,
        v,
        ord,
        n,
        Random.stream(1n, 0, 0),
        out,
        out.length,
        scr,
      );
      assert.equal(Math.max(...out), 6, `f ${f} n ${n}`);
    }
  });

  it("roulette with a finite scores range wider than 1.8e308 keeps the windowed proportions (catches Infinity weights picking the last row)", () => {
    // half range 1e308; weights (worst - s)/range + 1/3 = 4/3, 1/3, 5/6 (total 2.5)
    // prefix 4/3, 5/3, 5/2; u·total: 0 -> row 0; 1.375 -> row 1; 1.875 -> row 2
    const words = [0, 0.55, 0.75].map(ScriptedRng.float);
    assert.deepEqual(pick(Selection.roulette(), [-1e308, 1e308, 0], words, 3), [0, 1, 2]);
  });

  it("roulette with no valid member selects exactly as rank(2) for the same draws (catches a different fallback pressure)", () => {
    const n = 12;
    const scores = new Float64Array(n).fill(Infinity);
    const v = Float64Array.from({ length: n }, (_, i) => (i * 7) % 5);
    const ord = new Int32Array(n);
    const scr = Kernel.scratch(n);
    Kernel.order(scores, v, n, ord, scr);
    const a = new Int32Array(500);
    const b = new Int32Array(500);
    Kernel.select(Selection.roulette(), scores, v, ord, n, Random.stream(5n, 0, 0), a, 500, scr);
    Kernel.select(Selection.rank(2), scores, v, ord, n, Random.stream(5n, 0, 0), b, 500, scr);
    assert.deepEqual([...a], [...b]);
  });

  it("S5: tournament(n) favours the max-fitness row when maximizing and the min-fitness row when minimizing (catches sense inversion)", () => {
    // Spec §4.3 samples with replacement, so tournament(n) misses the best with
    // probability (1 - 1/n)^n ~ 0.34; the best still wins every tournament it enters.
    const n = 8;
    const fitness = [5, -3, 9, 0, 8, -7, 2, 1];
    for (const maximize of [true, false]) {
      const canonical = Float64Array.from(fitness, (f) => (maximize ? -f : f));
      const v = new Float64Array(n);
      const ord = new Int32Array(n);
      const scr = Kernel.scratch(n);
      Kernel.order(canonical, v, n, ord, scr);
      assert.equal(ord[0], maximize ? 2 : 5);
      const out = new Int32Array(200);
      Kernel.select(
        Selection.tournament(n),
        canonical,
        v,
        ord,
        n,
        Random.stream(3n, 0, 0),
        out,
        200,
        scr,
      );
      let wins = 0;
      for (const row of out) if (row === ord[0]) wins++;
      assert.ok(wins > 100, `best won ${wins}/200`);
      assert.ok(!out.includes(ord[n - 1]!), "the worst never wins");
    }
  });
});
