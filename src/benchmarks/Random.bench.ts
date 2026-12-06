// Random micro benchmarks (spec §9 B1): float / int / gaussian / chance /
// shuffle / stream / split. Run: npm run bench:node | bench:bun | verify:v8.
import { bench, run } from "mitata";
import * as Random from "../Random.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
const perm = new Int32Array(100);
for (let i = 0; i < perm.length; i++) perm[i] = i;
let sink = 0;

// Warm-up: every op, including int's rejection path (n = 3·2^30 rejects 1/4 of draws).
for (let i = 0; i < 100_000; i++) {
  sink +=
    Random.float(rng) + Random.int(rng, 1000) + Random.int(rng, 3 * 2 ** 30) + Random.gaussian(rng);
  if (Random.chance(rng, 0.5)) sink += 1;
  if (i % 100 === 0) Random.shuffle(rng, perm);
}
reportOptimizationStatus(Random.float, "Random.float");
reportOptimizationStatus(Random.int, "Random.int");
reportOptimizationStatus(Random.gaussian, "Random.gaussian");

const bodies: readonly [string, () => unknown][] = [
  ["Random.float", () => Random.float(rng)],
  ["Random.int(1000)", () => Random.int(rng, 1000)],
  ["Random.int(3*2^30) (25% rejection)", () => Random.int(rng, 3 * 2 ** 30)],
  ["Random.chance(0.5)", () => Random.chance(rng, 0.5)],
  ["Random.gaussian", () => Random.gaussian(rng)],
  ["Random.shuffle(100)", () => Random.shuffle(rng, perm)],
  ["Random.stream (bigint derivation)", () => Random.stream(7n, (sink++ & 1023) >>> 0, 1)],
  ["Random.split", () => Random.split(rng)],
];
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`Random.bench smoke ok (${bodies.length} bodies, sink ${sink > 0})`);
else await run();
