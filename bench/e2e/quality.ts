// B3 quality (spec §9): solution quality at fixed budgets over 15 fixed seeds.
// Seeded and built on DetMath, so every runtime must print the same values; the
// driver checks that, and also records how long each runtime took.
//   - OneMax L=1000: evaluations to reach the optimum (cap 400k);
//   - Rastrigin d=10 and d=30: best at 100k evaluations;
//   - berlin52: % gap to 7542 at 200k evaluations ((mu+mu), as in the example);
//   - knapsack n=100 (instance seed = run seed): % of the DP optimum at 50k.
// Usage: <runtime> bench/e2e/quality.ts [--smoke]
// Prints CSV rows: bench,config,seed,metric,value,unit
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Permutation from "genetic/Permutation";
import * as Problems from "genetic/Problems";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const smoke = process.argv.includes("--smoke");
const seeds = smoke ? 1 : 15;
const scale = smoke ? 0.01 : 1;
const dist = Problems.distanceMatrix(Problems.berlin52);

function row(config: string, seed: number, metric: string, value: number, unit: string): void {
  console.log(
    "e2e-quality," + config + "," + String(seed) + "," + metric + "," + String(value) + "," + unit,
  );
}

const t0 = performance.now();
for (let s = 1; s <= seeds; s++) {
  const seed = BigInt(s);
  const one = GA.run(
    GA.makeExn({
      representation: BitString.makeExn({ length: 1000 }),
      fitness: BitString.count,
      sense: "maximize",
      populationSize: 100,
      seed,
    }),
    [Stop.target(1000), Stop.evaluations(400_000 * scale)],
  );
  row(
    "onemax L=1000",
    s,
    one.stopReason === "target" ? "evaluations_to_optimum" : "best_at_cap",
    one.stopReason === "target" ? one.evaluations : one.best.fitness,
    one.stopReason === "target" ? "count" : "ones",
  );

  for (let k = 0; k < 2; k++) {
    const d = k === 0 ? 10 : 30;
    const r = GA.run(
      GA.makeExn({
        representation: RealVector.makeExn(RealVector.box(d, -5.12, 5.12)),
        fitness: Problems.rastrigin,
        sense: "minimize",
        populationSize: 100,
        seed,
      }),
      [Stop.evaluations(100_000 * scale)],
    );
    row("rastrigin d=" + String(d), s, "best_at_100k", r.best.fitness, "value");
  }

  const tsp = GA.run(
    GA.makeExn({
      representation: Permutation.makeExn({ size: 52 }),
      fitness: (t) => Problems.tourLength(t, dist, 52),
      sense: "minimize",
      populationSize: 100,
      replacement: "plus",
      seed,
    }),
    [Stop.target(7542), Stop.evaluations(200_000 * scale)],
  );
  row("berlin52", s, "gap_at_200k", (100 * (tsp.best.fitness - 7542)) / 7542, "percent");

  const k = Problems.knapsackInstance(seed, 100);
  const opt = Problems.knapsackOptimum(k);
  const ks = GA.run(
    GA.makeExn({
      representation: BitString.makeExn({ length: 100 }),
      fitness: (b) => Problems.knapsackValue(k, b),
      violation: (b) => Problems.knapsackExcess(k, b),
      sense: "maximize",
      populationSize: 100,
      seed,
    }),
    [Stop.target(opt), Stop.evaluations(50_000 * scale)],
  );
  row(
    "knapsack n=100",
    s,
    "percent_of_optimum_at_50k",
    ks.best.violation === 0 ? (100 * ks.best.fitness) / opt : 0,
    "percent",
  );
}
console.error("quality wall ms " + String(performance.now() - t0));
