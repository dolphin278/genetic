// Statistical tests (spec §7 P3). Fresh seed per run, alpha = 1e-6 per assertion,
// replay command in the suite name. Mutant power checks: scripts/smoke/README.md (T2 rows).
// MDE: each test is a goodness-of-fit chi-square over N = 300k draws; "w99" is
// the Cohen's w (sqrt(sum (p1 - p0)^2 / p0)) detected with power 0.99 at
// alpha = 1e-6 (normal approximation to the noncentral chi-square). One outcome
// whose probability p0 moves by a relative r alone gives w ~ r·sqrt(p0).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Permutation from "../../Permutation.ts";
import * as Random from "../../Random.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;
const Z = 4.753424308822899;

function chiSquareCritical(df: number): number {
  const a = 2 / (9 * df);
  return df * (1 - a + Z * Math.sqrt(a)) ** 3;
}

/** Base-n code of a permutation, as an index into a count array of size n^n. */
function code(p: Int32Array): number {
  let c = 0;
  for (let i = 0; i < p.length; i++) c = c * p.length + p[i]!;
  return c;
}

/** All permutations of 0..n-1. */
function allPerms(n: number): Int32Array[] {
  if (n === 0) return [new Int32Array(0)];
  const out: Int32Array[] = [];
  for (const q of allPerms(n - 1)) {
    for (let at = 0; at <= q.length; at++) {
      const p = new Int32Array(n);
      for (let k = 0, j = 0; k < n; k++) p[k] = k === at ? n - 1 : q[j++]!;
      out.push(p);
    }
  }
  return out;
}

/**
 * Exact outcome law of a mutation applied to the identity: the n(n-1)
 * ordered draws (i, j) with j != i are equally likely; `outcomes(i, j)` lists
 * the equally likely results for that draw.
 */
function exact(n: number, outcomes: (i: number, j: number) => Int32Array[]): Map<number, number> {
  const law = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const os = outcomes(i, j);
      for (const o of os) {
        law.set(code(o), (law.get(code(o)) ?? 0) + 1 / (n * (n - 1) * os.length));
      }
    }
  }
  return law;
}

function checkLaw(
  kind: Permutation.PermMutation["kind"],
  n: number,
  law: Map<number, number>,
  lane: number,
): void {
  const draws = 300_000;
  const rep = Permutation.makeExn({ size: n, mutation: { kind } });
  const rng = Random.stream(seed, 0, lane);
  const p = new Int32Array(n);
  const counts = new Map<number, number>();
  for (let t = 0; t < draws; t++) {
    for (let k = 0; k < n; k++) p[k] = k;
    const c = code(rep.mutate(p, rng));
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let x = 0;
  for (const [c, prob] of law) x += ((counts.get(c) ?? 0) - draws * prob) ** 2 / (draws * prob);
  for (const c of counts.keys()) assert.ok(law.has(c), `impossible outcome ${c}; ${replay}`);
  assert.ok(x < chiSquareCritical(law.size - 1), `${kind} chi2 ${x} df ${law.size - 1}; ${replay}`);
}

describe(`Permutation statistics (${replay})`, () => {
  it("P3: inversion outcomes follow uniform ordered cut pairs (i, j), j != i, reversing [min..max] (catches a cut never at the ends or i = j drawn)", () => {
    const n = 6;
    const law = exact(n, (i, j) => {
      const lo = Math.min(i, j);
      const hi = Math.max(i, j);
      const p = new Int32Array(n);
      for (let k = 0; k < n; k++) p[k] = k >= lo && k <= hi ? lo + hi - k : k;
      return [p];
    });
    // df 14, w99 0.017: one of the 15 outcomes off by ~7% relative.
    checkLaw("inversion", n, law, 30);
  });

  it("P3: scramble outcomes are uniform over arrangements of [min..max] for uniform cut pairs j != i (catches a cut never at the ends or a biased inner shuffle)", () => {
    const n = 4;
    const law = exact(n, (i, j) => {
      const lo = Math.min(i, j);
      const hi = Math.max(i, j);
      return allPerms(hi - lo + 1).map((s) => {
        const p = new Int32Array(n);
        for (let k = 0; k < n; k++) p[k] = k >= lo && k <= hi ? lo + s[k - lo]! : k;
        return p;
      });
    });
    // df 23, w99 0.018: one of the 24 outcomes off by ~9% relative.
    checkLaw("scramble", n, law, 31);
  });

  it("P3: swap outcomes exchange positions i and j for uniform ordered pairs j != i (catches the first draw skipping the last gene)", () => {
    const n = 5;
    const law = exact(n, (i, j) => {
      const p = new Int32Array(n);
      for (let k = 0; k < n; k++) p[k] = k === i ? j : k === j ? i : k;
      return [p];
    });
    // df 9, w99 0.016: one of the 10 outcomes off by ~5% relative (the mutant moves 4 of them by 1/4).
    checkLaw("swap", n, law, 32);
  });

  it("P3: insert outcomes move the gene at i to position j for uniform ordered pairs j != i (catches the first draw skipping the last gene)", () => {
    const n = 5;
    const law = exact(n, (i, j) => {
      const p = new Int32Array(n);
      const rest: number[] = [];
      for (let k = 0; k < n; k++) if (k !== i) rest.push(k);
      rest.splice(j, 0, i);
      for (let k = 0; k < n; k++) p[k] = rest[k]!;
      return [p];
    });
    // df 15, w99 0.017: one of the 16 outcomes off by ~7% relative.
    checkLaw("insert", n, law, 33);
  });
});
