// Rastrigin in 10 dimensions on [-5.12, 5.12]: real vectors with the default
// SBX crossover and polynomial mutation, logged every 50 generations.
import * as GA from "genetic/GA";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const ga = GA.makeExn({
  representation: RealVector.makeExn({
    ...RealVector.box(10, -5.12, 5.12),
    crossover: { kind: "sbx", eta: 15 },
    mutation: { kind: "polynomial", eta: 20 },
  }),
  fitness: Problems.rastrigin,
  sense: "minimize",
  populationSize: 100,
  seed: 7n,
});

// Progress.reporter() reports the run on stderr; stdout (the .out file) is unchanged.
const progress = Progress.reporter();
const fp = F.make();
const out = GA.run(ga, [Stop.generations(500)], {
  ...progress,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    if (step.generation % 50 === 0) {
      console.log(
        "generation " + String(step.generation) + " best " + String(step.bestEver.fitness),
      );
    }
  },
});
console.log(
  "stop " +
    out.stopReason +
    " after " +
    String(out.evaluations) +
    " evaluations, best " +
    String(out.best.fitness),
);

// For this repository's golden tests: a hash of the whole run, to the last bit.
F.addReals(fp, GA.population(ga));
console.log(F.line(fp));
