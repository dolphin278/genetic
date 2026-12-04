// The README first screen: OneMax on 100 bits, stop at the optimum.
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits), // OneMax; `bits` is a Uint8Array
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const out = GA.run(ga, [Stop.target(100), Stop.generations(1_000)]);
console.log(out.stopReason, out.generation, out.best.fitness);
