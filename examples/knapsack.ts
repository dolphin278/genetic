// 0/1 knapsack with 100 items: the capacity limit is a `violation`, so any
// feasible solution ranks above every infeasible one (Deb's rules).
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const k = Problems.knapsackInstance(1n, 100);
const optimum = Problems.knapsackOptimum(k);

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => Problems.knapsackValue(bits, k),
  violation: (bits) => Problems.knapsackExcess(bits, k),
  sense: "maximize",
  populationSize: 100,
  seed: 11n,
});

let firstFeasible = -1;
// Progress.reporter() reports the run on stderr; stdout (the .out file) is unchanged.
const progress = Progress.reporter();
const fp = F.make();
const out = GA.run(ga, [Stop.target(optimum), Stop.evaluations(50_000)], {
  ...progress,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    if (firstFeasible < 0 && step.feasible > 0) firstFeasible = step.generation;
  },
});
const last = GA.population(ga);
let feasible = 0;
for (let i = 0; i < last.length; i++) if (last[i]!.violation === 0) feasible++;
const percent = Math.round((out.best.fitness / optimum) * 10_000) / 100;
console.log("capacity " + String(k.capacity) + " optimum " + String(optimum));
console.log("first feasible member at generation " + String(firstFeasible));
console.log("final population feasible " + String(feasible) + "/" + String(last.length));
console.log(
  "best value " +
    String(out.best.fitness) +
    " excess " +
    String(out.best.violation) +
    " = " +
    String(percent) +
    "% of optimum",
);
console.log("stop " + out.stopReason + " after " + String(out.evaluations) + " evaluations");

// For this repository's golden tests: a hash of the whole run, to the last bit.
F.addBits(fp, last);
console.log(F.line(fp));
