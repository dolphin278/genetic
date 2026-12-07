// Statistical tests (spec §7 R5–R9). Each draws a fresh seed, uses alpha = 1e-6
// per assertion, and prints the replay command on failure. Mutant power checks
// are recorded in scripts/smoke/README.md (each test fails against its named mutant).
// MDE: "w99" is the Cohen's w (sqrt(sum (p1 - p0)^2 / p0)) a chi-square detects
// with power 0.99 at alpha = 1e-6 (normal approximation to the noncentral
// chi-square); one bin of probability p0 moved by a relative r alone gives
// w ~ r·sqrt(p0). A z test detects a shift of (Z2 + 2.33)·sigma/sqrt(N).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Random from "../../Random.ts";
import { chiSquareBounds, chiSquareCritical } from "./chiSquare.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;
const Z2 = 4.89163847569859; // two-sided 1e-6 bound on |z|: the upper 5e-7 quantile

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
  // float, top and low 6 bits: df 63, w99 0.011 (one bin ~9% off); a mantissa short by one bit or
  // more empties half the low bins or worse. int: df 9, w99 0.009 (one value ~3% off). Plain
  // modulo over a 32-bit word is biased by ~1e-9 at n = 10, far below that: R5b catches it.
  it("R5: float over 64 bins by its top and its low mantissa bits, and int(r, 10) over 10 bins, pass chi-square at 1e-6 (catches a truncated mantissa / modulo bias over a narrow word)", () => {
    const n = 1_000_000;
    const rng = Random.stream(seed, 0, 5);
    const fb = new Float64Array(64);
    const lb = new Float64Array(64);
    const ib = new Float64Array(10);
    for (let i = 0; i < n; i++) {
      const f = Random.float(rng);
      fb[Math.floor(f * 64)]! += 1;
      lb[(f * 2 ** 53) % 64]! += 1; // f·2^53 is an exact integer
      ib[Random.int(rng, 10)]! += 1;
    }
    const xf = chiSquare(fb, n / 64);
    const xl = chiSquare(lb, n / 64);
    const xi = chiSquare(ib, n / 10);
    assert.ok(
      xf < chiSquareCritical(63),
      `float chi2 ${xf} >= ${chiSquareCritical(63)}; ${replay}`,
    );
    assert.ok(xl < chiSquareCritical(63), `float low bits chi2 ${xl}; ${replay}`);
    assert.ok(xi < chiSquareCritical(9), `int chi2 ${xi} >= ${chiSquareCritical(9)}; ${replay}`);
  });

  // df 2, w99 0.015: one third ~2.6% off (plain modulo is 33% off).
  it("R5b: int(r, 3·2^30) is uniform over its three thirds (catches plain modulo, which over-weights the first third by 1/3)", () => {
    const n = 300_000;
    const rng = Random.stream(seed, 0, 6);
    const third = 2 ** 30;
    const b = new Float64Array(3);
    for (let i = 0; i < n; i++) b[Math.floor(Random.int(rng, 3 * third) / third)]! += 1;
    const x = chiSquare(b, n / 3);
    assert.ok(x < chiSquareCritical(2), `chi2 ${x}; ${replay}`);
  });

  // KS: sup |F - Phi| >= 0.0085 is detected (dCrit at N = 100k); mean and variance: shifts of 0.023 and 0.033.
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
    assert.ok(Math.abs(mean) < Z2 / Math.sqrt(n), `mean ${mean}; ${replay}`);
    // n·variance = sum (z - mean)^2 is chi-square(n - 1): two-sided, 5e-7 per tail.
    const [vlo, vhi] = chiSquareBounds(n - 1);
    assert.ok(vlo < n * variance && n * variance < vhi, `variance ${variance}; ${replay}`);
  });

  // df 23, w99 0.020: one permutation ~10% off.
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

  // Each half: 256 cells, df 255, N = 1M pairs, w99 0.014 (e.g. P(next = prev) off by ~23% relative).
  it("R8: consecutive draws are independent: int(r, 16) pairs, and a float followed by int(r, 2^32), over 16×16 cells (catches a draw that re-reads the previous output's low word)", () => {
    const pairs = 1_000_000;
    const rng = Random.stream(seed, 0, 9);
    const ii = new Float64Array(256);
    for (let t = 0; t < pairs; t++) ii[Random.int(rng, 16) * 16 + Random.int(rng, 16)]! += 1;
    const x1 = chiSquare(ii, pairs / 256);
    assert.ok(x1 < chiSquareCritical(255), `int pair chi2 ${x1}; ${replay}`);
    // float keeps the top 21 bits of its output's low word; bits 17..20 of
    // its 53-bit mantissa are bits 28..31 of that word, the bits an int(r, 2^32)
    // that re-read the low word would return on top.
    const fi = new Float64Array(256);
    for (let t = 0; t < pairs; t++) {
      const m = Math.floor(Random.float(rng) * 2 ** 53) % 2 ** 21;
      const a = Math.floor(m / 2 ** 17);
      const b = Math.floor(Random.int(rng, 2 ** 32) / 2 ** 28);
      fi[a * 16 + b]! += 1;
    }
    const x2 = chiSquare(fi, pairs / 256);
    assert.ok(x2 < chiSquareCritical(255), `float-int pair chi2 ${x2}; ${replay}`);
  });

  // N = 2M per p: detects |P(true) - p| >= (Z2 + 2.33)·sqrt(p(1-p)/N), i.e. 0.0026 at p = 0.5 and
  // 0.0015 at p = 0.9; a relative +1% bias (0.005, 0.009) is 3.8 and 12 times that.
  it("R9: chance(r, p) is true with probability p for p = 0.5 and 0.9 (catches a +1% bias)", () => {
    const n = 2_000_000;
    const rng = Random.stream(seed, 0, 10);
    for (const p of [0.5, 0.9]) {
      let hits = 0;
      for (let t = 0; t < n; t++) if (Random.chance(rng, p)) hits++;
      const z = (hits - n * p) / Math.sqrt(n * p * (1 - p));
      // Two p values: each assertion at two-sided 1e-6.
      assert.ok(Math.abs(z) < Z2, `p=${p}: z ${z}; ${replay}`);
    }
  });
});
