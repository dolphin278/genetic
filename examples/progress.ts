// Watching a long search instead of staring at a silent terminal.
//
// The problem: 100 parcels, one van. Each parcel has a value and a weight;
// pick the parcels worth the most that still fit under the van's weight
// limit. There are 2^100 (about 10^30) ways to choose, so trying them all is
// out of the question; the search below tries about 10^4.
//
// Pretend each score is expensive (a call into a 5 ms simulation). The
// engine reads time from `clock`, so a simulated clock makes the speed and
// "time left" figures below the same on every run and every machine. In
// your own code leave `clock` out and call `Progress.reporter()` with no
// options: lines go to stderr, as text in a terminal and JSON Lines when
// redirected to a file.
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const parcels = Problems.knapsackInstance(1n, 100);
const SCORE_MS = 5;
let simulatedMs = 0;
// For this repository's golden tests: a hash of both runs, to the last bit.
const fp = F.make();

function search(options: Progress.Options): GA.Outcome<Uint8Array> {
  simulatedMs = 0;
  const ga = GA.makeExn({
    representation: BitString.makeExn({ length: 100 }), // 1 = load the parcel
    fitness: (bits) => {
      simulatedMs += SCORE_MS;
      return Problems.knapsackValue(bits, parcels);
    },
    violation: (bits) => Problems.knapsackExcess(bits, parcels), // kg over the limit
    sense: "maximize",
    populationSize: 100,
    clock: () => simulatedMs,
    seed: 11n,
  });
  // Stop at whichever comes first: 1 minute, 300 rounds, or 60 rounds without a better load.
  const until = [Stop.time(60_000), Stop.generations(300), Stop.stagnation(60)];
  const out = GA.run(ga, until, GA.hooks(Progress.reporter(options), F.hooks(fp, ga)));
  F.addBits(fp, GA.population(ga));
  return out;
}

const write = (line: string): void => {
  process.stdout.write(line);
};

console.log("== for people: a line every 40 rounds ==");
const out = search({ format: "text", write, every: 40 });

console.log("");
console.log("== for programs: JSON Lines of the same run, every 120 rounds ==");
search({ format: "jsonl", write, every: 120 });

console.log("");
console.log(
  "loaded value " +
    String(out.best.fitness) +
    " of a possible " +
    String(Problems.knapsackOptimum(parcels)) +
    ", " +
    String(out.best.violation) +
    " kg over the limit",
);
console.log(F.line(fp));
