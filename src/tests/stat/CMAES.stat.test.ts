// Statistical test of covariance adaptation. Fresh seed per run, replay command
// in the suite name. Mutant power check (seeds 1000.., limit 70000): with the
// rank-mu update removed the fewest evaluations over 200 seeds were 62400
// (ellipsoid) and 37400 (cigar; 5 of 200 runs finished under 50000). The intact
// update's most over 600 seeds were 48500 and 42800 and none of 1200 runs went
// above 50000, so a median of five above the limit needs three runs in a tail
// that was not seen (about 1e-7 if its probability were 0.3%), while the
// mutant's median of five passes about once in 3000 tests. The intact runs
// are slower and more spread than with a mirrored box (most 27500 and 26300
// over 3000 seeds): the smooth box transform squeezes the far samples of an
// initial step of 3 in a box of width 10, as pycma's does (about 23700 median
// on the cigar there).
//
// C-S2 (condition 1e14, tilted by 0.6 rad, d = 2, 20000 evaluations, seeds
// 5000..5599): the linear relief solved 437 of 600 runs to 1e-8 (median 852
// evaluations); without it 20 of 600 (stopReason "converged" short of the
// target). With 40 runs and a limit of 12 solved, an intact search falls short
// with probability about 3e-9 (p = 0.73) and the mutant reaches it with about
// 4e-9 (p = 0.033). pycma solves 141 of 153 on the benchmark's rotated problem.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as CMAES from "../../CMAES.ts";
import * as GA from "../../GA.ts";
import * as Random from "../../Random.ts";
import * as Stop from "../../Stop.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;

const D = 10;
const LIMIT = 50_000;
const TILTED_RUNS = 40;
const TILTED_NEEDED = 12;
const TILTED_BUDGET = 20_000;

/** A random orthogonal matrix (Gram-Schmidt over Gaussians). */
function rotation(rng: Random.Rng): number[][] {
  const rows: number[][] = [];
  while (rows.length < D) {
    const v = Array.from({ length: D }, () => Random.gaussian(rng));
    for (const u of rows) {
      const dot = v.reduce((s, x, i) => s + x * u[i]!, 0);
      for (let i = 0; i < D; i++) v[i] = v[i]! - dot * u[i]!;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    rows.push(v.map((x) => x / norm));
  }
  return rows;
}

/** Evaluations to reach 1e-8 on sum w_i (R(x - 1))_i^2 with a random rotation R; Infinity if never. */
function evaluations(weights: readonly number[], run: bigint): number {
  const r = rotation(Random.stream(run, 0, 3));
  const es = CMAES.makeExn({
    lower: Array.from({ length: D }, () => -5),
    upper: Array.from({ length: D }, () => 5),
    sense: "minimize",
    populationSize: 100,
    seed: run,
    fitness: (x) => {
      let sum = 0;
      for (let i = 0; i < D; i++) {
        let y = 0;
        for (let j = 0; j < D; j++) y += r[i]![j]! * (x[j]! - 1);
        sum += weights[i]! * y * y;
      }
      return sum;
    },
  });
  const out = GA.run(es, [Stop.target(1e-8), Stop.evaluations(LIMIT)]);
  return out.stopReason === "target" ? out.evaluations : Infinity;
}

describe(`CMAES statistics (${replay})`, () => {
  const cases = [
    ["rotated ellipsoid", Array.from({ length: D }, (_, i) => 10 ** ((6 * i) / (D - 1)))],
    ["rotated cigar", Array.from({ length: D }, (_, i) => (i === 0 ? 1 : 1e6))],
  ] as const;
  for (const [name, weights] of cases) {
    it(`C-S1: ${name}, condition 1e6: median evaluations to 1e-8 within ${LIMIT} (catches a missing rank-mu update)`, () => {
      const runs = Array.from({ length: 5 }, (_, k) => evaluations(weights, seed + BigInt(k)));
      runs.sort((a, b) => a - b);
      assert.ok(runs[2]! <= LIMIT, `${replay}: evaluations ${runs.join(", ")}`);
    });
  }
  it(`C-S2: ellipsoid of condition 1e14 tilted against the variables, d = 2: at least ${TILTED_NEEDED} of ${TILTED_RUNS} runs reach 1e-8 within ${TILTED_BUDGET} evaluations (catches a missing linear relief of the covariance)`, () => {
    const c = Math.cos(0.6);
    const s = Math.sin(0.6);
    let solved = 0;
    for (let k = 0; k < TILTED_RUNS; k++) {
      const es = CMAES.makeExn({
        lower: [-5, -5],
        upper: [5, 5],
        sense: "minimize",
        seed: seed + BigInt(k),
        fitness: (x) => {
          const a = c * (x[0]! - 1.5) + s * (x[1]! + 2);
          const b = -s * (x[0]! - 1.5) + c * (x[1]! + 2);
          return a * a + 1e14 * b * b;
        },
      });
      const out = GA.run(es, [Stop.target(1e-8), Stop.evaluations(TILTED_BUDGET)]);
      if (out.stopReason === "target") solved++;
    }
    assert.ok(solved >= TILTED_NEEDED, `${replay}: ${solved} of ${TILTED_RUNS} runs solved`);
  });
});
