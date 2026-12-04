// Statistical tests (spec §7 R5–R7). Each draws a fresh seed, uses alpha = 1e-6,
// and prints the replay command on failure. Mutant power checks are recorded
// in scripts/smoke/README.md (each test fails against its named mutant).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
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

function chiSquare(counts: Float64Array, expected: number): number {
  let x = 0;
  for (let i = 0; i < counts.length; i++) x += (counts[i]! - expected) ** 2 / expected;
  return x;
}

/** Standard normal CDF via erfc (W. J. Cody rational approximation, |error| < 1.2e-7 suffices at n = 1e5). */
function phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const erfc =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? 1 - erfc / 2 : erfc / 2;
}

describe(`Random statistics (${replay})`, () => {
  it("R5: float over 64 bins and int(r, 10) over 10 bins pass chi-square at 1e-6 (catches modulo bias / truncated mantissa)", () => {
    const n = 1_000_000;
    const rng = Random.stream(seed, 0, 5);
    const fb = new Float64Array(64);
    const ib = new Float64Array(10);
    for (let i = 0; i < n; i++) {
      fb[Math.floor(Random.float(rng) * 64)]! += 1;
      ib[Random.int(rng, 10)]! += 1;
    }
    const xf = chiSquare(fb, n / 64);
    const xi = chiSquare(ib, n / 10);
    assert.ok(
      xf < chiSquareCritical(63),
      `float chi2 ${xf} >= ${chiSquareCritical(63)}; ${replay}`,
    );
    assert.ok(xi < chiSquareCritical(9), `int chi2 ${xi} >= ${chiSquareCritical(9)}; ${replay}`);
  });

  it("R5b: int(r, 3·2^30) is uniform over its three thirds (catches plain modulo, which over-weights the first third by 1/3)", () => {
    const n = 300_000;
    const rng = Random.stream(seed, 0, 6);
    const third = 2 ** 30;
    const b = new Float64Array(3);
    for (let i = 0; i < n; i++) b[Math.floor(Random.int(rng, 3 * third) / third)]! += 1;
    const x = chiSquare(b, n / 3);
    assert.ok(x < chiSquareCritical(2), `chi2 ${x}; ${replay}`);
  });

  it("R6: gaussian passes Kolmogorov–Smirnov against Phi and has mean 0, variance 1 (catches a missing sqrt or factor 2)", () => {
    const n = 100_000;
    const rng = Random.stream(seed, 0, 7);
    const xs = new Float64Array(n);
    let sum = 0;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const z = Random.gaussian(rng);
      xs[i] = z;
      sum += z;
      sq += z * z;
    }
    xs.sort();
    let d = 0;
    for (let i = 0; i < n; i++) {
      const f = phi(xs[i]!);
      d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f));
    }
    const dCrit = Math.sqrt(-Math.log(1e-6 / 2) / (2 * n));
    assert.ok(d < dCrit, `KS D ${d} >= ${dCrit}; ${replay}`);
    const mean = sum / n;
    const variance = sq / n - mean * mean;
    assert.ok(Math.abs(mean) < Z / Math.sqrt(n), `mean ${mean}; ${replay}`);
    // Var of the sample variance of N(0,1) is 2/n.
    assert.ok(Math.abs(variance - 1) < Z * Math.sqrt(2 / n), `variance ${variance}; ${replay}`);
  });

  it("R7: shuffle of 4 elements hits all 24 permutations uniformly (catches j drawn from [0, n) instead of [0, i])", () => {
    const n = 240_000;
    const rng = Random.stream(seed, 0, 8);
    const counts = new Float64Array(256);
    const a = new Int32Array(4);
    for (let t = 0; t < n; t++) {
      a[0] = 0;
      a[1] = 1;
      a[2] = 2;
      a[3] = 3;
      Random.shuffle(rng, a);
      counts[a[0]! * 64 + a[1]! * 16 + a[2]! * 4 + a[3]!]! += 1;
    }
    const perms = new Float64Array(24);
    let k = 0;
    for (let code = 0; code < 256; code++) {
      if (counts[code]! > 0) {
        assert.ok(k < 24, `more than 24 distinct outcomes; ${replay}`);
        perms[k++] = counts[code]!;
      }
    }
    assert.equal(k, 24, `only ${k} of 24 permutations seen; ${replay}`);
    const x = chiSquare(perms, n / 24);
    assert.ok(x < chiSquareCritical(23), `chi2 ${x}; ${replay}`);
  });
});
