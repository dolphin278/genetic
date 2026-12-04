// Make it yours: seat 40 wedding guests at 5 tables of 8, so that couples sit
// together and relatives who don't get along sit apart. There are about
// 6.4 x 10^23 ways to split the guests into tables; at a billion a second,
// checking them all would take two million years.
//
// Run it from the repository folder: `node examples/seating.ts` (Node 22.18+)
// or `bun examples/seating.ts`. The plan goes to the normal output (stdout);
// the live progress report goes to the error stream (stderr), so it shows in
// a terminal but stays out of `> plan.txt`. With stderr sent to a file
// (`2> progress.jsonl`), the report is one JSON record per line; its fields
// are explained in
// https://github.com/dolphin278/genetic/blob/master/docs/progress.md
//
// To solve your own problem, copy this file and change the three numbered
// parts: what an answer is, how to score it, and when to stop. Delete the
// lines that use `F` (a fingerprint of the run for this repository's tests).
import * as GA from "genetic/GA";
import * as Permutation from "genetic/Permutation";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const GUESTS = 40;
const SEATS = 8; // per table
type Pair = readonly [number, number];
/** Pairs who must share a table: guests 0-29 are 15 couples, 0 and 1, 2 and 3, ... */
const together: readonly Pair[] = Array.from({ length: 15 }, (_, i): Pair => [2 * i, 2 * i + 1]);
/** Pairs who must not share a table. */
// prettier-ignore
const apart: readonly Pair[] = [
  [0, 2], [0, 30], [1, 31], [4, 6], [4, 32], [8, 10], [12, 33], [14, 34],
  [16, 18], [20, 35], [22, 24], [26, 36], [30, 31], [32, 33], [37, 38], [38, 39],
];

/** The table (0-4) of every guest, when `order` is read 8 seats at a time. */
function tables(order: Int32Array): Int32Array {
  const table = new Int32Array(GUESTS);
  for (let seat = 0; seat < GUESTS; seat++) table[order[seat]!] = Math.floor(seat / SEATS);
  return table;
}

// 2. How to score an answer: the number of wishes it breaks. Lower is better.
function broken(order: Int32Array): number {
  const table = tables(order);
  let n = 0;
  for (const [a, b] of together) if (table[a] !== table[b]) n++;
  for (const [a, b] of apart) if (table[a] === table[b]) n++;
  return n;
}

const ga = GA.makeExn({
  // 1. What an answer is: an order of the 40 guests; the first 8 sit at table 1, and so on.
  // Here a seat matters, not who comes next, so the small random tweak swaps two guests
  // and two plans are mixed seat by seat (cycle crossover keeps each guest in a seat it
  // had in one of the two plans).
  representation: Permutation.makeExn({
    size: GUESTS,
    mutation: { kind: "swap" },
    crossover: { kind: "cx" },
  }),
  fitness: broken,
  sense: "minimize",
  populationSize: 100,
  seed: 1n,
});
// 3. When to stop: no wish broken, or after 1,000 rounds.
const fp = F.make();
const out = GA.run(
  ga,
  [Stop.target(0), Stop.generations(1_000)],
  GA.hooks(Progress.reporter(), F.hooks(fp, ga)),
);

console.log(
  "wishes broken: " + String(out.best.fitness) + ", after round " + String(out.generation),
);
const table = tables(out.best.genome);
for (let t = 0; t < GUESTS / SEATS; t++) {
  const at: number[] = [];
  for (let g = 0; g < GUESTS; g++) if (table[g] === t) at.push(g);
  console.log("table " + String(t + 1) + ": guests " + at.join(", "));
}
F.addInts(fp, GA.population(ga));
console.log(F.line(fp));
