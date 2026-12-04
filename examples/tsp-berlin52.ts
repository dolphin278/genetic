// Travelling salesman on TSPLIB berlin52 (optimum 7542): permutations with
// OX crossover, inversion mutation and (mu+mu) replacement; distances use
// TSPLIB EUC_2D rounding. Closes 0.3 issue #8 (a TSP example).
import * as GA from "genetic/GA";
import * as Permutation from "genetic/Permutation";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const tsp = Problems.berlin52;
const dist = Problems.distanceMatrix(tsp);

const ga = GA.makeExn({
  representation: Permutation.makeExn({
    size: tsp.n,
    crossover: { kind: "ox" },
    mutation: { kind: "inversion" },
  }),
  fitness: (tour) => Problems.tourLength(tour, dist),
  sense: "minimize",
  populationSize: 100,
  // (mu+mu): parents compete with offspring. On berlin52 this reaches a ~5%
  // median gap at 200k evaluations, against ~20% for generational replacement.
  replacement: "plus",
  seed: 52n,
});

// Progress.reporter() reports the run on stderr; stdout (the .out file) is unchanged.
const fp = F.make();
const out = GA.run(
  ga,
  [Stop.target(tsp.optimum), Stop.evaluations(200_000)],
  GA.hooks(Progress.reporter(), F.hooks(fp, ga)),
);
const gap = Math.round(((out.best.fitness - tsp.optimum) / tsp.optimum) * 10_000) / 100;
console.log("stop " + out.stopReason + " at generation " + String(out.generation));
console.log(
  "best length " +
    String(out.best.fitness) +
    " optimum " +
    String(tsp.optimum) +
    " gap " +
    String(gap) +
    "%",
);
console.log("valid tour " + String(Permutation.isPermutation(out.best.genome)));

// For this repository's golden tests: a hash of the whole run, to the last bit.
F.addInts(fp, GA.population(ga));
console.log(F.line(fp));
