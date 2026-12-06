// Selection micro benchmarks (spec §9 B1): order and each select kind at
// n ∈ {100, 1000}, 2n picks per call (one generation's parents).
// Run: npm run bench:node | bench:bun | verify:v8.
import { bench, run } from "mitata";
import * as Random from "../Random.ts";
import * as Selection from "../Selection.ts";
import * as Kernel from "../internal/SelectionKernel.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
const kinds: readonly Selection.Selection[] = [
  Selection.tournament(2),
  Selection.truncation(0.5),
  Selection.rank(1.5),
  Selection.roulette(),
];
const bodies: [string, () => void][] = [];
for (const n of [100, 1000]) {
  const score = new Float64Array(n);
  const violation = new Float64Array(n);
  for (let i = 0; i < n; i++) score[i] = Random.float(rng) * 200 - 100;
  const order = new Int32Array(n);
  const out = new Int32Array(2 * n);
  const sc = Kernel.scratch(n);
  Kernel.order(score, violation, n, order, sc);
  bodies.push([`order n=${n}`, () => Kernel.order(score, violation, n, order, sc)]);
  for (const s of kinds) {
    bodies.push([
      `select ${s.kind} n=${n} (2n picks)`,
      () => Kernel.select(s, score, violation, order, n, rng, out, 2 * n, sc),
    ]);
  }
}
// Warm-up so the tier report reflects steady state.
for (let i = 0; i < 2000; i++) for (const [, fn] of bodies) fn();
reportOptimizationStatus(Kernel.order, "Kernel.order");
reportOptimizationStatus(Kernel.select, "Kernel.select");
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`Selection.bench smoke ok (${bodies.length} bodies)`);
else await run();
