// Statistical tests (spec §7 B4, B5). Fresh seed per run, alpha = 1e-6, replay
// command in the suite name. Mutant power checks: scripts/smoke/README.md (T2 rows).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../../BitString.ts";
import * as Random from "../../Random.ts";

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

/** Binomial(n, p) pmf for k = 0..n, by the recurrence (no factorials). */
function binomialPmf(n: number, p: number): Float64Array {
  const out = new Float64Array(n + 1);
  out[0] = (1 - p) ** n;
  for (let k = 1; k <= n; k++) out[k] = (out[k - 1]! * (n - k + 1) * p) / (k * (1 - p));
  return out;
}

/** Chi-square of observed counts vs probabilities, pooling bins with expected < 5 into their neighbour. */
function pooledChiSquare(
  counts: Float64Array,
  probs: Float64Array,
  total: number,
): [number, number] {
  let x = 0;
  let bins = 0;
  let o = 0;
  let e = 0;
  for (let k = 0; k < counts.length; k++) {
    o += counts[k]!;
    e += probs[k]! * total;
    if (e >= 5 || k === counts.length - 1) {
      x += (o - e) ** 2 / e;
      bins++;
      o = 0;
      e = 0;
    }
  }
  return [x, bins - 1];
}

describe(`BitString statistics (${replay})`, () => {
  for (const rate of [0.02, 0.1, 0.5]) {
    it(`B4: flip rate ${rate}: flips per child ~ Binomial(L, rate) and every position flips equally often (catches a skip off by one or gene 0 never flipped)`, () => {
      const L = 50;
      const n = 100_000;
      const rep = BitString.makeExn({ length: L, mutation: { kind: "flip", rate } });
      const rng = Random.stream(seed, 0, 1);
      const g = new Uint8Array(L);
      const perCount = new Float64Array(L + 1);
      const perPos = new Float64Array(L);
      for (let t = 0; t < n; t++) {
        g.fill(0);
        rep.mutate(g, rng);
        let c = 0;
        for (let i = 0; i < L; i++) {
          c += g[i]!;
          perPos[i]! += g[i]!;
        }
        perCount[c]! += 1;
      }
      const [x, df] = pooledChiSquare(perCount, binomialPmf(L, rate), n);
      assert.ok(x < chiSquareCritical(df), `count chi2 ${x} df ${df}; ${replay}`);
      let total = 0;
      for (let i = 0; i < L; i++) total += perPos[i]!;
      let xp = 0;
      for (let i = 0; i < L; i++) xp += (perPos[i]! - total / L) ** 2 / (total / L);
      assert.ok(xp < chiSquareCritical(L - 1), `position chi2 ${xp}; ${replay}`);
    });
  }

  it("B5: uniform crossover share from a ~ Binomial(L, bias) (catches bias inverted)", () => {
    const L = 40;
    const n = 50_000;
    const bias = 0.3;
    const rep = BitString.makeExn({ length: L, crossover: { kind: "uniform", bias } });
    const rng = Random.stream(seed, 0, 2);
    const a = new Uint8Array(L).fill(1);
    const b = new Uint8Array(L);
    const out = new Uint8Array(L);
    const counts = new Float64Array(L + 1);
    for (let t = 0; t < n; t++) counts[BitString.count(rep.crossover(a, b, rng, out))]! += 1;
    const [x, df] = pooledChiSquare(counts, binomialPmf(L, bias), n);
    assert.ok(x < chiSquareCritical(df), `chi2 ${x} df ${df}; ${replay}`);
  });

  it("two-point: each gene comes from b with probability P(p <= i < q) over p, q = int(L+1) (catches a tail never taken from b)", () => {
    const L = 6;
    const n = 200_000;
    const rep = BitString.makeExn({ length: L, crossover: { kind: "two-point" } });
    const rng = Random.stream(seed, 0, 3);
    const a = new Uint8Array(L).fill(1);
    const b = new Uint8Array(L);
    const out = new Uint8Array(L);
    const fromB = new Float64Array(L);
    for (let t = 0; t < n; t++) {
      rep.crossover(a, b, rng, out);
      for (let i = 0; i < L; i++) fromB[i]! += 1 - out[i]!;
    }
    for (let i = 0; i < L; i++) {
      // Ordered pairs (p, q) in [0, L]^2 with min <= i < max: 2·(i+1)·(L-i) of (L+1)^2.
      const p = (2 * (i + 1) * (L - i)) / (L + 1) ** 2;
      const z = (fromB[i]! - n * p) / Math.sqrt(n * p * (1 - p));
      assert.ok(Math.abs(z) < Z, `gene ${i}: z ${z}; ${replay}`);
    }
  });
});
