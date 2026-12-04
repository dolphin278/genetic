// B5 startup: import the engine, build one GA, run one generation, print one
// line. The driver times the whole process, so this measures load + first use.
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 16 }),
  fitness: BitString.count,
  sense: "maximize",
  populationSize: 10,
  seed: 1n,
});
console.log(
  "e2e-startup,first-generation,1,best," +
    String(GA.run(ga, [Stop.generations(1)]).best.fitness) +
    ",ones",
);
