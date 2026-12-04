// C1 convergence (spec §7): operators that run but do not optimise pass every
// unit test; these thresholds catch them. Nightly only (minutes of CPU): set
// GENETIC_CONVERGENCE=1, as .github/workflows/nightly.yml does. Seeds 1..15 are
// fixed, so a failure replays exactly; GENETIC_CONVERGENCE_REPORT=1 prints the
// per-seed values used to set the Rastrigin baseline below.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../BitString.ts";
import * as GA from "../GA.ts";
import * as Permutation from "../Permutation.ts";
import * as Problems from "../Problems.ts";
import * as RealVector from "../RealVector.ts";
import * as Stop from "../Stop.ts";

const enabled = process.env["GENETIC_CONVERGENCE"] === "1";
const report = process.env["GENETIC_CONVERGENCE_REPORT"] === "1";
const skip = enabled ? false : "nightly: set GENETIC_CONVERGENCE=1";
const SEEDS = 15;

/**
 * Median best Rastrigin (d = 10, 100k evaluations) of the first 15-seed run,
 * 2026-12-04 (node v26; per-seed values printed by GENETIC_CONVERGENCE_REPORT=1):
 * 0.011167455329214704. The gate allows 1.5x. Seeded, so the same commit
 * reproduces it exactly; a trajectory change (CHANGELOG) re-measures it.
 */
const RASTRIGIN_BASELINE_MEDIAN = 0.011167455329214704;

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function log(name: string, xs: readonly number[]): void {
  if (report) console.log(`${name}: ${xs.join(" ")} | median ${median(xs.slice())}`);
}

describe("C1 convergence (15 fixed seeds)", { skip }, () => {
  it("OneMax L=100 reaches the optimum in >= 14/15 seeds within 30k evaluations (catches a mutation or crossover that does not optimise)", () => {
    const evals: number[] = [];
    let hits = 0;
    for (let s = 1; s <= SEEDS; s++) {
      const ga = GA.makeExn({
        representation: BitString.makeExn({ length: 100 }),
        fitness: Problems.oneMax,
        sense: "maximize",
        populationSize: 100,
        seed: BigInt(s),
      });
      const o = GA.run(ga, [Stop.target(100), Stop.evaluations(30_000)]);
      if (o.best.fitness === 100 && o.evaluations <= 30_000) hits++;
      evals.push(o.evaluations);
    }
    log("onemax evaluations", evals);
    assert.ok(hits >= 14, `${hits}/15 seeds reached 100`);
  });

  it("knapsack n=100: median >= 98% of the DP optimum at 50k evaluations (catches violation ranking that ignores feasibility)", () => {
    const pct: number[] = [];
    for (let s = 1; s <= SEEDS; s++) {
      const k = Problems.knapsackInstance(BigInt(s), 100);
      const opt = Problems.knapsackOptimum(k);
      const ga = GA.makeExn({
        representation: BitString.makeExn({ length: 100 }),
        fitness: (b) => Problems.knapsackValue(k, b),
        violation: (b) => Problems.knapsackExcess(k, b),
        sense: "maximize",
        populationSize: 100,
        seed: BigInt(s),
      });
      const o = GA.run(ga, [Stop.target(opt), Stop.evaluations(50_000)]);
      assert.equal(o.best.violation, 0, `seed ${s}: best is infeasible`);
      pct.push((100 * o.best.fitness) / opt);
    }
    log("knapsack % of optimum", pct);
    assert.ok(median(pct) >= 98, `median ${median(pct)}%`);
  });

  it("berlin52: median gap to 7542 <= 10% at 200k evaluations (catches an OX/inversion that scrambles tours)", () => {
    const tsp = Problems.berlin52;
    const dist = Problems.distanceMatrix(tsp);
    const gap: number[] = [];
    for (let s = 1; s <= SEEDS; s++) {
      const ga = GA.makeExn({
        representation: Permutation.makeExn({ size: tsp.n }),
        fitness: (t) => Problems.tourLength(t, dist, tsp.n),
        sense: "minimize",
        populationSize: 100,
        replacement: "plus",
        seed: BigInt(s),
      });
      const o = GA.run(ga, [Stop.target(tsp.optimum), Stop.evaluations(200_000)]);
      gap.push((100 * (o.best.fitness - tsp.optimum)) / tsp.optimum);
    }
    log("berlin52 % gap", gap);
    assert.ok(median(gap) <= 10, `median gap ${median(gap)}%`);
  });

  it("Rastrigin d=10: median best at 100k evaluations <= 1.5x the committed baseline (catches SBX/polynomial regressions)", () => {
    const best: number[] = [];
    for (let s = 1; s <= SEEDS; s++) {
      const ga = GA.makeExn({
        representation: RealVector.makeExn(RealVector.box(10, -5.12, 5.12)),
        fitness: Problems.rastrigin,
        sense: "minimize",
        populationSize: 100,
        seed: BigInt(s),
      });
      best.push(GA.run(ga, [Stop.evaluations(100_000)]).best.fitness);
    }
    log("rastrigin best", best);
    assert.ok(
      median(best) <= 1.5 * RASTRIGIN_BASELINE_MEDIAN,
      `median ${median(best)} > 1.5 x ${RASTRIGIN_BASELINE_MEDIAN}`,
    );
  });
});
