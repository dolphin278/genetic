// CMA-ES: for numbers that interact, such as a curved valley or tilted,
// stretched axes. `genetic/CMAES` builds an ordinary GA engine, so the drivers,
// stops and reporters are the ones you already know. Every line printed here is
// the same on Node, Bun and scriptc for these seeds.
import * as Async from "genetic/Async";
import * as CMAES from "genetic/CMAES";
import * as GA from "genetic/GA";
import * as Problems from "genetic/Problems";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

// 1. The library drives. Rosenbrock's curved valley in 10 dimensions. It has a
// second local minimum (value near 4): some seeds, such as 1n, end there.
const es = CMAES.makeExn({
  ...RealVector.box(10, -5, 5),
  sense: "minimize",
  seed: 2n,
  fitness: Problems.rosenbrock,
});
const fp = F.make();
const valley = GA.run(es, [Stop.target(1e-8), Stop.evaluations(100_000)], {
  onStep: (step) => F.addStep(fp, es, step),
});
console.log("run", valley.stopReason, String(valley.evaluations), String(valley.best.fitness));
// For this repository's golden tests: a hash of the whole run, to the last bit.
F.addReals(fp, GA.population(es));
console.log(F.line(fp));

// 2. You drive (ask/tell). GA.converged says when there is nothing left to gain.
const manual = CMAES.makeManualExn({
  ...RealVector.box(3, -5, 5),
  sense: "minimize",
  seed: 1n,
});
let lowest = Infinity;
while (!GA.converged(manual)) {
  const batch = GA.ask(manual);
  const scores = GA.fitnessBuffer(manual);
  for (let i = 0; i < batch.length; i++) scores[i] = Problems.sphere(batch[i]!);
  const told = GA.tell(manual, scores);
  if (!told[0]) throw new Error(told[1].code);
  lowest = told[1].bestEver.fitness;
}
console.log("ask/tell converged after", String(GA.generation(manual)), "rounds at", String(lowest));

// 3. Slow, asynchronous scoring.
const remote = CMAES.makeAsyncExn({
  ...RealVector.box(5, -5, 5),
  sense: "minimize",
  seed: 1n,
  evaluate: Async.limit(async (x: Float64Array) => Problems.sphere(x), 8),
});
const slow = await GA.runAsync(remote, [Stop.target(1e-8), Stop.evaluations(100_000)]);
console.log("async", slow.stopReason, String(slow.evaluations), String(slow.best.fitness));

// 4. Many local minima. A search that settles in one ends with "converged";
// the library does not restart, so try again with twice the candidates.
let populationSize = 10;
for (let attempt = 1; attempt <= 6; attempt++) {
  const bumpy = CMAES.makeExn({
    ...RealVector.box(5, -5.12, 5.12),
    sense: "minimize",
    seed: BigInt(attempt),
    populationSize,
    fitness: Problems.rastrigin,
  });
  const out = GA.run(bumpy, [Stop.target(1e-8), Stop.evaluations(200_000)]);
  console.log(
    "rastrigin",
    String(populationSize),
    out.stopReason,
    String(out.evaluations),
    String(out.best.fitness),
  );
  if (out.stopReason === "target") break;
  populationSize *= 2;
}

// 5. A constraint: stay on the far side of x0 + x1 = 1. The best score is 0.5.
const fenced = CMAES.makeExn({
  ...RealVector.box(2, -5, 5),
  sense: "minimize",
  seed: 1n,
  fitness: Problems.sphere,
  violation: (x) => Math.max(0, 1 - x[0]! - x[1]!),
});
const edge = GA.run(fenced, [Stop.stagnation(50, 1e-9), Stop.evaluations(20_000)]);
console.log("constraint", edge.stopReason, String(edge.best.violation), String(edge.best.fitness));

// 6. One dimension, maximising, from a chosen start.
const peak = CMAES.makeExn({
  lower: [-10],
  upper: [10],
  start: [7.5],
  sigma: 0.1,
  sense: "maximize",
  seed: 1n,
  fitness: (x) => 3 - (x[0]! - 2) * (x[0]! - 2),
});
const top = GA.run(peak, [Stop.generations(1_000)]);
console.log("peak", top.stopReason, String(top.best.genome[0]), String(top.best.fitness));
