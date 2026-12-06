// RealVector micro benchmarks (spec §9 B1): create / clone(reuse) / each crossover
// with reuse / each mutation, d in {10, 100, 1000}.
// Run: npm run bench:node | bench:bun | verify:v8 (all.bench.ts).
import { bench, run } from "mitata";
import * as Random from "../Random.ts";
import * as RealVector from "../RealVector.ts";
import type { Representation } from "../Representation.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
let sink = 0;
const bodies: [string, () => unknown][] = [];

function add(d: number, label: string, rep: Representation<Float64Array>): void {
  const a = rep.create(rng);
  const b = rep.create(rng);
  const out = rep.clone(a, undefined);
  const tag = `d=${d} ${label}`;
  bodies.push(
    [`RealVector.create ${tag}`, () => rep.create(rng)],
    [`RealVector.clone(reuse) ${tag}`, () => rep.clone(a, out)],
    [`RealVector.crossover(reuse) ${tag}`, () => rep.crossover(a, b, rng, out)],
    [`RealVector.mutate ${tag}`, () => rep.mutate(out, rng)],
  );
  for (let i = 0; i < 5_000; i++) sink += rep.mutate(rep.crossover(a, b, rng, out), rng)[0]!;
  if (d === 100) {
    reportOptimizationStatus(rep.crossover, `RealVector.crossover ${tag}`);
    reportOptimizationStatus(rep.mutate, `RealVector.mutate ${tag}`);
  }
}

for (const d of [10, 100, 1000]) {
  const box = RealVector.box(d, -5.12, 5.12);
  add(d, "sbx+polynomial", RealVector.makeExn(box));
  add(
    d,
    "blend+gaussian(rate 1)",
    RealVector.makeExn({
      ...box,
      mutation: { kind: "gaussian", rate: 1 },
      crossover: { kind: "blend" },
    }),
  );
  add(
    d,
    "uniform+polynomial(rate 1)",
    RealVector.makeExn({
      ...box,
      mutation: { kind: "polynomial", rate: 1 },
      crossover: { kind: "uniform" },
    }),
  );
}

for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke)
  console.log(`RealVector.bench smoke ok (${bodies.length} bodies, sink ${Number.isFinite(sink)})`);
else await run();
