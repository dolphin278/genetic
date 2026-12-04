// Statistical tests (spec §7 B4, B5). Fresh seed per run, alpha = 1e-6 per
// assertion (a loop of k per-item tests splits it k ways), replay command in
// the suite name. Mutant power checks: scripts/smoke/README.md (T2 rows).
// MDE: "w99" is the Cohen's w detected with power 0.99 at alpha = 1e-6 by
// a chi-square (normal approximation to the noncentral chi-square); for a z
// test it is the shift in units of sigma/sqrt(N) (Z2 + 2.33).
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
/** Two-sided |z| bound for alpha = 1e-6 split over 6 genes: the upper 1e-6/12 quantile of N(0, 1). */
const Z2_6 = 5.233126417873693;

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

/**
 * Chi-square of observed counts vs probabilities and its degrees of freedom.
 * Bins pool left to right until expected >= 5; a trailing remainder with
 * expected < 5 joins the last full bin (pooling right to left), so every
 * pooled bin has expected >= 5.
 */
function pooledChiSquare(
  counts: Float64Array,
  probs: Float64Array,
  total: number,
): [statistic: number, df: number, minExpected: number] {
  const os: number[] = [];
  const es: number[] = [];
  let o = 0;
  let e = 0;
  for (let k = 0; k < counts.length; k++) {
    o += counts[k]!;
    e += probs[k]! * total;
    if (e >= 5) {
      os.push(o);
      es.push(e);
      o = 0;
      e = 0;
    }
  }
  if (e > 0 || o > 0) {
    if (es.length === 0) {
      os.push(o);
      es.push(e);
    } else {
      os[os.length - 1]! += o;
      es[es.length - 1]! += e;
    }
  }
  let x = 0;
  for (let i = 0; i < os.length; i++) x += (os[i]! - es[i]!) ** 2 / es[i]!;
  return [x, os.length - 1, Math.min(...es)];
}

describe(`BitString statistics (${replay})`, () => {
  it("pooledChiSquare: every pooled bin, the trailing one included, expects >= 5 (catches a left-to-right-only pool leaving a tiny last bin)", () => {
    for (const [L, p, total] of [
      [50, 0.5, 100_000],
      [50, 0.02, 100_000],
      [40, 0.3, 50_000],
    ] as const) {
      const probs = binomialPmf(L, p);
      const [, df, minExpected] = pooledChiSquare(new Float64Array(L + 1), probs, total);
      assert.ok(minExpected >= 5, `L=${L} p=${p}: min expected ${minExpected}`);
      assert.ok(df >= 1);
    }
  });

  for (const rate of [0.02, 0.1, 0.5]) {
    // Count: pooled df <= 20 at N = 100k, w99 ~ 0.031. Position: df 50, noncentrality 119 for
    // power 0.99, i.e. one position's flip rate off by sqrt(119·rate·(1 - rate)/N): 24% relative
    // at rate 0.02, 3.4% at 0.5.
    it(`B4: flip rate ${rate}: flips per child ~ Binomial(L, rate) and each position flips ~ Binomial(N, rate) (catches a skip off by one or gene 0 never flipped)`, () => {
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
      // Positions flip independently, so each count is Binomial(n, rate): the sum of
      // squared z-scores (variance n·rate·(1 - rate), not the multinomial n·rate)
      // is chi-square with L degrees of freedom at every rate.
      let xp = 0;
      for (let i = 0; i < L; i++) xp += (perPos[i]! - n * rate) ** 2 / (n * rate * (1 - rate));
      assert.ok(xp < chiSquareCritical(L), `position chi2 ${xp} df ${L}; ${replay}`);
    });
  }

  // Pooled df ~ 15 at N = 50k, w99 ~ 0.042.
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

  // Per gene: |shift| >= (Z2_6 + 2.33)·sqrt(p(1-p)/N) ~ 0.0017 absolute at N = 200k detected with power 0.99.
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
      assert.ok(Math.abs(z) < Z2_6, `gene ${i}: z ${z}; ${replay}`);
    }
  });
});
