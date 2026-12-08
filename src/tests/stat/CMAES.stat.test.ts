// Statistical test of covariance adaptation. Fresh seed per run, replay command
// in the suite name. Mutant power check: with the rank-mu update removed the
// fewest evaluations over 200 seeds were 58400 (ellipsoid) and 37800 (cigar),
// above the limit; the intact update's most over 3000 seeds were 27500 and
// 26300, so a median of five runs above the limit has probability < 1e-9.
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
const LIMIT = 30_000;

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
});
