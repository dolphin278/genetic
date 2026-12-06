// DetMath vs Math.* micro benchmarks (spec §9 B1), inputs varied per call.
import { bench, run } from "mitata";
import * as DetMath from "../internal/DetMath.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const xs = new Float64Array(4096);
for (let i = 0; i < xs.length; i++) xs[i] = 0.001 + (i * 7.3) / xs.length;
let k = 0;
const nextX = (): number => xs[k++ & 4095]!;

for (let i = 0; i < 100_000; i++) {
  const x = nextX();
  DetMath.log(x);
  DetMath.exp(x - 3);
  DetMath.cos(x * 100);
  DetMath.pow(x, 0.25);
}
reportOptimizationStatus(DetMath.log, "DetMath.log");
reportOptimizationStatus(DetMath.exp, "DetMath.exp");
reportOptimizationStatus(DetMath.cos, "DetMath.cos");

const bodies: readonly [string, () => unknown][] = [
  ["DetMath.log", () => DetMath.log(nextX())],
  ["Math.log", () => Math.log(nextX())],
  ["DetMath.exp", () => DetMath.exp(nextX() - 3)],
  ["Math.exp", () => Math.exp(nextX() - 3)],
  ["DetMath.cos", () => DetMath.cos(nextX() * 100)],
  ["Math.cos", () => Math.cos(nextX() * 100)],
  ["DetMath.pow", () => DetMath.pow(nextX(), 0.25)],
  ["Math.pow", () => Math.pow(nextX(), 0.25)],
];
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`DetMath.bench smoke ok (${bodies.length} bodies)`);
else await run();
