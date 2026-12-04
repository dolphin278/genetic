// Progress overhead: one run call of 50 GA generations (TinyRep d=8, N=100,
// trivial fitness) with no hooks, with a quiet reporter (start and end lines
// only, counters per round) and with a JSON line every round into a no-op
// writer. The first two should match within the A/A spread; the third
// prices 50 lines. Divide by 50 for per-generation cost.
// Run: npm run bench:node | bench:bun (or node src/benchmarks/Progress.bench.ts).
import { bench, run } from "mitata";
import * as GA from "../GA.ts";
import * as Progress from "../Progress.ts";
import * as Stop from "../Stop.ts";
import * as TinyRep from "../tests/fixtures/TinyRep.ts";
import { smoke } from "./_v8.ts";

const first = (g: Float64Array): number => g[0]!;
const sink = (s: string): void => {
  if (s.length === 0) throw new Error("empty line");
};
const variants: [string, GA.RunHooks<Float64Array> | undefined][] = [
  ["no hooks", undefined],
  ["quiet reporter", Progress.reporter({ format: "jsonl", every: 1e9, write: sink })],
  ["line every round", Progress.reporter({ format: "jsonl", every: 1, write: sink })],
];
const bodies: [string, () => void][] = [];
for (const [name, hooks] of variants) {
  const ga = GA.makeExn({
    representation: TinyRep.make(8).rep,
    sense: "maximize",
    populationSize: 100,
    fitness: first,
    seed: 1n,
  });
  let gen = 0;
  bodies.push([
    `GA 50 generations N=100, ${name}`,
    () => {
      gen += 50;
      GA.run(ga, [Stop.generations(gen)], hooks);
    },
  ]);
}
for (let i = 0; i < 50; i++) for (const [, fn] of bodies) fn();
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`Progress.bench smoke ok (${bodies.length} bodies)`);
else await run();
