// Statistical tests (spec §7 S3–S4). Fresh seed per run, alpha = 1e-6, replay
// command in the test name. Mutant power checks are recorded in the T3 report:
// each test fails against its named mutant.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Random from "../../Random.ts";
import * as Selection from "../../Selection.ts";
import * as Kernel from "../../internal/SelectionKernel.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;
const Z = 4.753424308822899; // upper 1e-6 quantile of N(0, 1)

/** Upper alpha = 1e-6 critical value of chi-square with `df` degrees (Wilson–Hilferty). */
function chiSquareCritical(df: number): number {
  const a = 2 / (9 * df);
  return df * (1 - a + Z * Math.sqrt(a)) ** 3;
}

/** Pearson chi-square of `counts` against probabilities `p` (cells with p = 0 must be empty). */
function chiSquare(counts: Float64Array, p: readonly number[], total: number): number {
  let x = 0;
  for (let i = 0; i < counts.length; i++) {
    const e = p[i]! * total;
    if (e === 0) {
      assert.equal(counts[i], 0, `cell ${i} has probability 0 but ${counts[i]} picks; ${replay}`);
      continue;
    }
    x += (counts[i]! - e) ** 2 / e;
  }
  return x;
}

/** Counts how often each order position is picked. */
function positionCounts(
  s: Selection.Selection,
  score: Float64Array,
  violation: Float64Array,
  picks: number,
  lane: number,
): Float64Array {
  const n = score.length;
  const sc = Kernel.scratch(n);
  const ord = new Int32Array(n);
  Kernel.order(score, violation, n, ord, sc);
  const pos = new Int32Array(n);
  for (let r = 0; r < n; r++) pos[ord[r]!] = r;
  const out = new Int32Array(1000);
  const counts = new Float64Array(n);
  const rng = Random.stream(seed, 0, lane);
  for (let done = 0; done < picks; done += out.length) {
    Kernel.select(s, score, violation, ord, n, rng, out, out.length, sc);
    for (const row of out) counts[pos[row]!]! += 1;
  }
  return counts;
}

/**
 * For each order position, the [first, last] positions of its run of rows
 * tied in (violation, score): selection treats a tie as one group.
 */
function tieRuns(score: Float64Array, violation: Float64Array): [number, number][] {
  const n = score.length;
  const ord = new Int32Array(n);
  Kernel.order(score, violation, n, ord, Kernel.scratch(n));
  const same = (x: number, y: number): boolean =>
    violation[ord[x]!] === violation[ord[y]!] && score[ord[x]!] === score[ord[y]!];
  const runs: [number, number][] = [];
  let a = 0;
  while (a < n) {
    let b = a;
    while (b + 1 < n && same(a, b + 1)) b++;
    for (let r = a; r <= b; r++) runs.push([a, b]);
    a = b + 1;
  }
  return runs;
}

describe(`Selection statistics (${replay})`, () => {
  it("S3: tournament(k) picks a tied group with ((n-a)^k - (n-b-1)^k)/n^k, split evenly (catches last index excluded / ties favouring an index)", () => {
    const n = 10;
    const picks = 1_000_000;
    // ties everywhere: a group of tied rows [a..b] wins when every draw is at
    // position >= a and one is in the group; its first draw is uniform in it
    const score = Float64Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 1 : 2));
    const violation = new Float64Array(n);
    const runs = tieRuns(score, violation);
    for (const k of [1, 2, 3]) {
      const counts = positionCounts(Selection.tournament(k), score, violation, picks, k);
      const p: number[] = [];
      for (let r = 0; r < n; r++) {
        const [a, b] = runs[r]!;
        p.push(((n - a) ** k - (n - b - 1) ** k) / n ** k / (b - a + 1));
      }
      const x = chiSquare(counts, p, picks);
      assert.ok(
        x < chiSquareCritical(n - 1),
        `k=${k} chi2 ${x} >= ${chiSquareCritical(n - 1)}; ${replay}`,
      );
    }
  });

  it("S4: roulette frequencies follow the windowed weights (catches weights from raw fitness or a wrong window)", () => {
    // canonical scores incl. negative; row 5 invalid, row 6 infeasible -> weight 0
    const score = Float64Array.of(-3, 0, 4, 4, 10, Infinity, -50);
    const violation = Float64Array.of(0, 0, 0, 0, 0, 0, 1);
    const picks = 700_000;
    const counts = positionCounts(Selection.roulette(), score, violation, picks, 10);
    // valid rows 0..4: best -3, worst 10, delta 13/7; weight = (10 - s) + 13/7
    const n = score.length;
    const sc = Kernel.scratch(n);
    const ord = new Int32Array(n);
    Kernel.order(score, violation, n, ord, sc);
    const w: number[] = [];
    for (let r = 0; r < n; r++) {
      const row = ord[r]!;
      w.push(violation[row] === 0 && score[row]! < Infinity ? 10 - score[row]! + 13 / 7 : 0);
    }
    const total = w.reduce((a, b) => a + b, 0);
    const x = chiSquare(
      counts,
      w.map((v) => v / total),
      picks,
    );
    assert.ok(x < chiSquareCritical(4), `chi2 ${x} >= ${chiSquareCritical(4)}; ${replay}`);
  });

  it("S4: rank(s) frequencies follow the linear weights s - (2s-2)·r/(n-1), averaged over ties (catches reversed or row-indexed weights, ties favouring an index)", () => {
    const n = 8;
    const picks = 800_000;
    const score = Float64Array.of(5, -1, 3, 3, 9, 0, -7, 2);
    const violation = new Float64Array(n);
    const runs = tieRuns(score, violation);
    for (const s of [1.2, 2]) {
      const counts = positionCounts(Selection.rank(s), score, violation, picks, 20);
      const w: number[] = [];
      for (let r = 0; r < n; r++) {
        const [a, b] = runs[r]!;
        w.push(Math.max(0, s - ((2 * s - 2) * (a + b)) / 2 / (n - 1)));
      }
      const total = w.reduce((a, b) => a + b, 0);
      const x = chiSquare(
        counts,
        w.map((v) => v / total),
        picks,
      );
      const df = w.filter((v) => v > 0).length - 1;
      assert.ok(
        x < chiSquareCritical(df),
        `s=${s} chi2 ${x} >= ${chiSquareCritical(df)}; ${replay}`,
      );
    }
  });

  it("truncation(f) picks uniformly among the best ceil(f·n) (catches floor instead of ceil)", () => {
    const n = 10;
    const picks = 300_000;
    const score = Float64Array.from({ length: n }, (_, i) => n - i);
    const counts = positionCounts(
      Selection.truncation(0.25),
      score,
      new Float64Array(n),
      picks,
      30,
    );
    const p = Array.from({ length: n }, (_, r) => (r < 3 ? 1 / 3 : 0));
    const x = chiSquare(counts, p, picks);
    assert.ok(x < chiSquareCritical(2), `chi2 ${x}; ${replay}`);
  });
});
