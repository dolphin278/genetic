// GA engine micro benchmarks (spec §9 B1/B2 shape): one generation (ask +
// fitness + tell) with a trivial fitness, so the number is engine overhead
// per generation. TinyRep d=8; N ∈ {100, 1000}; generational and plus.
// Divide by N for ns per individual. Run: npm run bench:node | bench:bun.
import { bench, run } from "mitata";
import * as GA from "../GA.ts";
import * as Stop from "../Stop.ts";
import * as TinyRep from "../tests/fixtures/TinyRep.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const first = (g: Float64Array): number => g[0]!;
const bodies: [string, () => void][] = [];
for (const n of [100, 1000]) {
  for (const replacement of ["generational", "plus"] as const) {
    const ga = GA.makeExn({
      representation: TinyRep.make(8).rep,
      sense: "maximize",
      populationSize: n,
      fitness: first,
      replacement,
      seed: 1n,
    });
    GA.run(ga, [Stop.generations(3)]);
    const one = [Stop.generations(0)];
    bodies.push([`GA generation ${replacement} N=${n}`, () => void GA.run(ga, one)]);
  }
}
for (let i = 0; i < 50; i++) for (const [, fn] of bodies) fn();
reportOptimizationStatus(GA.tell, "GA.tell");
reportOptimizationStatus(GA.ask, "GA.ask");
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`GA.bench smoke ok (${bodies.length} bodies)`);
else await run();
