// The README first screen: 100 on/off switches, the score counts the ones that
// are on (OneMax), stop when all are on. The live report goes to stderr.
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }), // an answer: 100 on/off switches
  fitness: (bits) => BitString.count(bits), // its score: how many are on
  sense: "maximize", // a higher score is better
  populationSize: 100, // candidate answers per round
  seed: 42n, // same seed, same run
});
const out = GA.run(ga, [Stop.target(100), Stop.generations(1_000)], Progress.reporter());
console.log(out.stopReason, out.generation, out.best.fitness);
