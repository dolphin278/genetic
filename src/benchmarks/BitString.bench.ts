// BitString micro benchmarks (spec §9 B1): create / clone(reuse) / each crossover
// with reuse / flip at default and high rate, L in {10, 100, 1000}.
// Run: npm run bench:node | bench:bun | verify:v8 (all.bench.ts).
import { bench, run } from "mitata";
import * as BitString from "../BitString.ts";
import * as Random from "../Random.ts";
import type { Representation } from "../Representation.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
let sink = 0;
const bodies: [string, () => unknown][] = [];

function add(L: number, label: string, rep: Representation<Uint8Array>): void {
  const a = rep.create(rng);
  const b = rep.create(rng);
  const out = rep.clone(a, undefined);
  const tag = `L=${L} ${label}`;
  bodies.push(
    [`BitString.create ${tag}`, () => rep.create(rng)],
    [`BitString.clone(reuse) ${tag}`, () => rep.clone(a, out)],
    [`BitString.crossover(reuse) ${tag}`, () => rep.crossover(a, b, rng, out)],
    [`BitString.mutate ${tag}`, () => rep.mutate(out, rng)],
  );
  // Warm-up: natural tier-up on the same call sites the bench uses.
  for (let i = 0; i < 20_000; i++) sink += rep.mutate(rep.crossover(a, b, rng, out), rng)[0]!;
  if (L === 100) {
    reportOptimizationStatus(rep.crossover, `BitString.crossover ${tag}`);
    reportOptimizationStatus(rep.mutate, `BitString.mutate ${tag}`);
  }
}

for (const L of [10, 100, 1000]) {
  add(L, "uniform+flip(1/L)", BitString.makeExn({ length: L }));
  add(
    L,
    "one-point+flip(0.1)",
    BitString.makeExn({
      length: L,
      mutation: { kind: "flip", rate: 0.1 },
      crossover: { kind: "one-point" },
    }),
  );
  add(
    L,
    "two-point+flip(1)",
    BitString.makeExn({
      length: L,
      mutation: { kind: "flip", rate: 1 },
      crossover: { kind: "two-point" },
    }),
  );
}

for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`BitString.bench smoke ok (${bodies.length} bodies, sink ${sink >= 0})`);
else await run();
