import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compare, rank, workspace } from "../internal/Pareto.ts";

/** Ranks `rows` (objectives, lower is better) with violations; returns fronts and positions. */
function ranked(
  rows: readonly (readonly number[])[],
  violation: readonly number[] = [],
  ws = workspace(rows.length),
): { front: number[]; score: number[] } {
  const m = rows[0]!.length;
  const viol = new Float64Array(rows.length);
  viol.set(violation);
  const front = new Float64Array(rows.length);
  const score = new Float64Array(rows.length);
  rank(ws, Float64Array.from(rows.flat()), m, viol, rows.length, front, score);
  return { front: [...front], score: [...score] };
}

describe("Pareto.compare", () => {
  const obj = Float64Array.of(1, 1, 1, 2, 2, 1, 1, 1);
  const none = new Float64Array(4);

  it("a row dominates when no worse anywhere and better somewhere (catches `all strictly better` dominance)", () => {
    assert.equal(compare(obj, 2, none, 0, 1), -1);
    assert.equal(compare(obj, 2, none, 1, 0), 1);
    assert.equal(compare(obj, 2, none, 1, 2), 0, "each better in one objective");
    assert.equal(compare(obj, 2, none, 0, 3), 0, "equal vectors");
  });

  it("a lower violation dominates whatever the objectives (catches violation checked after the objectives)", () => {
    const viol = Float64Array.of(2, 1, 0, 0);
    assert.equal(compare(obj, 2, viol, 0, 1), 1);
    assert.equal(compare(obj, 2, viol, 1, 0), -1);
  });
});

describe("Pareto.rank", () => {
  it("peels fronts and orders each by crowding distance, equal rows sharing a position (hand-computed; catches a wrong gap, span or tie rule)", () => {
    // Front 0: (0,10) (1,6) (2,5) (6,1) (10,0). Span 10 in both objectives.
    // (1,6): (2-0)/10 + (10-5)/10 = 0.7; (2,5): (6-1)/10 + (6-1)/10 = 1.0;
    // (6,1): (10-2)/10 + (5-0)/10 = 1.3. Front 1: (11,11) alone. Front 2: (12,12).
    const r = ranked([
      [1, 6],
      [12, 12],
      [6, 1],
      [0, 10],
      [11, 11],
      [2, 5],
      [10, 0],
    ]);
    assert.deepEqual(r.front, [0, 2, 0, 0, 1, 0, 0]);
    assert.deepEqual(r.score, [4, 6, 2, 0, 5, 3, 0]);
  });

  it("a flat objective adds nothing to interior rows (catches dividing by a zero span)", () => {
    const r = ranked([
      [5, 5],
      [5, 5],
      [5, 5],
      [5, 5],
    ]);
    assert.deepEqual(r.front, [0, 0, 0, 0]);
    assert.deepEqual(r.score, [0, 2, 2, 0]);
  });

  it("spans near the largest double stay finite (catches max - min overflowing to Infinity)", () => {
    const big = 1.7e308;
    const r = ranked([
      [-big, big],
      [-big / 2, big / 2],
      [big / 4, -big / 4],
      [big, -big],
    ]);
    // Interior rows: (big/4 + big) / 2big per objective for row 1, (big + big/2) / 2big for row 2.
    assert.deepEqual(r.score, [0, 3, 2, 0]);
  });

  it("invalid rows (violation Infinity) tie in the last front (catches crowding ordering failed evaluations)", () => {
    const bad = [Infinity, Infinity];
    const r = ranked([bad, [3, 3], bad, bad], [Infinity, 7, Infinity, Infinity]);
    assert.deepEqual(r.front, [1, 0, 1, 1]);
    assert.deepEqual(r.score, [1, 0, 1, 1]);
  });

  it("a reused workspace starts clean (catches crowding or counts carried between calls)", () => {
    const rows = [
      [1, 6],
      [2, 5],
      [6, 1],
      [0, 10],
      [10, 0],
    ];
    const ws = workspace(rows.length);
    ranked(rows, [], ws);
    const other = rows.toReversed();
    assert.deepEqual(ranked(other, [], ws), ranked(other));
  });
});
