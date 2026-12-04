// Permutation micro benchmarks (spec §9 B1): create / clone(reuse) / each
// crossover with reuse / each mutation, n in {10, 100, 1000}.
// Run: npm run bench:node | bench:bun | verify:v8 (all.bench.ts).
import { bench, run } from "mitata";
import * as Permutation from "../Permutation.ts";
import * as Random from "../Random.ts";
import type { Representation } from "../Representation.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
let sink = 0;
const bodies: [string, () => unknown][] = [];

function add(n: number, label: string, rep: Representation<Int32Array>): void {
  const a = rep.create(rng);
  const b = rep.create(rng);
  const out = rep.clone(a, undefined);
  const tag = `n=${n} ${label}`;
  bodies.push(
    [`Permutation.crossover(reuse) ${tag}`, () => rep.crossover(a, b, rng, out)],
    [`Permutation.mutate ${tag}`, () => rep.mutate(out, rng)],
  );
  for (let i = 0; i < 5_000; i++) sink += rep.mutate(rep.crossover(a, b, rng, out), rng)[0]!;
  if (n === 100) {
    reportOptimizationStatus(rep.crossover, `Permutation.crossover ${tag}`);
    reportOptimizationStatus(rep.mutate, `Permutation.mutate ${tag}`);
  }
}

for (const n of [10, 100, 1000]) {
  const base = Permutation.makeExn({ size: n });
  const a = base.create(rng);
  const out = base.clone(a, undefined);
  bodies.push(
    [`Permutation.create n=${n}`, () => base.create(rng)],
    [`Permutation.clone(reuse) n=${n}`, () => base.clone(a, out)],
  );
  add(n, "ox+inversion", base);
  add(
    n,
    "pmx+swap",
    Permutation.makeExn({ size: n, mutation: { kind: "swap" }, crossover: { kind: "pmx" } }),
  );
  add(
    n,
    "cx+insert",
    Permutation.makeExn({ size: n, mutation: { kind: "insert" }, crossover: { kind: "cx" } }),
  );
  add(n, "ox+scramble", Permutation.makeExn({ size: n, mutation: { kind: "scramble" } }));
}

for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`Permutation.bench smoke ok (${bodies.length} bodies, sink ${sink >= 0})`);
else await run();
