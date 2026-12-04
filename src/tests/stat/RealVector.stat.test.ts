// Statistical tests (spec §7 V3). Fresh seed per run, alpha = 1e-6, replay
// command in the suite name. Mutant power checks: scripts/smoke/README.md (T2 rows).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Random from "../../Random.ts";
import * as RealVector from "../../RealVector.ts";
import { chiSquareBounds } from "./chiSquare.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;

/** Kolmogorov–Smirnov D of sorted samples against `cdf`, and its alpha = 1e-6 critical value. */
function ks(xs: Float64Array, cdf: (x: number) => number): [number, number] {
  xs.sort();
  const n = xs.length;
  let d = 0;
  for (let i = 0; i < n; i++) {
    const f = cdf(xs[i]!);
    d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f));
  }
  return [d, Math.sqrt(-Math.log(1e-6 / 2) / (2 * n))];
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 erf, |error| < 1.5e-7, far below KS resolution at n = 1e5). */
function phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf =
    1 -
    t *
      (0.254829592 +
        t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) *
      Math.exp(-z * z);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * CDF of the unbounded SBX/polynomial spread q with distribution index eta:
 * q = (2u)^(1/(eta+1)) for u <= 1/2 and (1/(2-2u))^(1/(eta+1)) above (Deb & Agrawal 1995).
 */
function spreadCdf(q: number, eta: number): number {
  return q <= 1 ? q ** (eta + 1) / 2 : 1 - 1 / (2 * q ** (eta + 1));
}

describe(`RealVector statistics (${replay})`, () => {
  for (const eta of [2, 15]) {
    it(`V3: SBX eta ${eta} spread factor matches Deb-Agrawal's density far from the bounds (KS) (catches a wrong exponent 1/(eta+1))`, () => {
      const n = 100_000;
      // Parents 0.5 +- 5e-4 in [0, 1]: beta >= 1000, so the bounded alpha differs from 2 by < 1e-9.
      const rep = RealVector.makeExn({ lower: [0], upper: [1], crossover: { kind: "sbx", eta } });
      const rng = Random.stream(seed, 0, 10 + eta);
      const a = Float64Array.of(0.4995);
      const b = Float64Array.of(0.5005);
      const out = new Float64Array(1);
      const qs = new Float64Array(n);
      let k = 0;
      while (k < n) {
        const c = rep.crossover(a, b, rng, out)[0]!;
        if (c === a[0]) continue; // gene not crossed (first chance failed)
        qs[k++] = Math.abs(c - 0.5) / 5e-4;
      }
      const [d, crit] = ks(qs, (q) => spreadCdf(q, eta));
      assert.ok(d < crit, `KS D ${d} >= ${crit}; ${replay}`);
    });
  }

  it("V3: polynomial mutation step delta matches the Deb-Goyal density at x = 0.25 of the range (KS) (catches swapped branches)", () => {
    const n = 100_000;
    const eta = 20;
    // x = 0.25 of [0, 1]: the bounded terms are (0.75)^21 and (0.25)^21; delta stays inside (-0.25, 0.75) so no clamp.
    const rep = RealVector.makeExn({
      lower: [0],
      upper: [1],
      mutation: { kind: "polynomial", eta, rate: 1 },
    });
    const rng = Random.stream(seed, 0, 20);
    const x = new Float64Array(1);
    const ds = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      x[0] = 0.25;
      ds[i] = rep.mutate(x, rng)[0]! - 0.25;
    }
    // Bounded CDF (pymoo PM): for u < 1/2, delta = (2u + (1-2u)·0.75^21)^(1/21) - 1, invert for u.
    const lo = 0.75 ** (eta + 1);
    const hi = 0.25 ** (eta + 1);
    const cdf = (dq: number): number => {
      if (dq < 0) {
        const val = (1 + dq) ** (eta + 1); // = 2u + (1-2u)·lo
        return Math.min(0.5, Math.max(0, (val - lo) / (2 * (1 - lo))));
      }
      const val = (1 - dq) ** (eta + 1); // = 2(1-u) + 2(u-1/2)·hi
      return Math.max(0.5, Math.min(1, 1 - (val - hi) / (2 * (1 - hi))));
    };
    const [d, crit] = ks(ds, cdf);
    assert.ok(d < crit, `KS D ${d} >= ${crit}; ${replay}`);
  });

  it("V3: gaussian step is N(0, sigma·span) (KS + variance) (catches sigma not scaled by span)", () => {
    const n = 100_000;
    const rep = RealVector.makeExn({
      lower: [0],
      upper: [100],
      mutation: { kind: "gaussian", sigma: 0.01, rate: 1 },
    });
    const rng = Random.stream(seed, 0, 21);
    const x = new Float64Array(1);
    const zs = new Float64Array(n);
    let sq = 0;
    for (let i = 0; i < n; i++) {
      x[0] = 50;
      const z = rep.mutate(x, rng)[0]! - 50; // sd 0.01·100 = 1
      zs[i] = z;
      sq += z * z;
    }
    const [d, crit] = ks(zs, phi);
    assert.ok(d < crit, `KS D ${d} >= ${crit}; ${replay}`);
    // sum z^2 of n standard normals is chi-square(n): two-sided, 5e-7 per tail.
    const [lo, hi] = chiSquareBounds(n);
    assert.ok(lo < sq && sq < hi, `variance ${sq / n}; ${replay}`);
  });
});
