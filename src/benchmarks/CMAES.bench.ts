// CMA-ES micro benchmarks: one ask -> tell round at d in {10, 40, 100} and the
// eigendecomposition it runs every few rounds.
// Run: npm run bench:node | bench:bun | verify:v8 (all.bench.ts).
//
// The scores are random, not a real objective: a search that converges stops
// updating, and a benchmark of it would measure sampling alone. A rare
// converged engine is replaced.
import { bench, run } from "mitata";
import * as CMAES from "../CMAES.ts";
import * as GA from "../GA.ts";
import * as CmaKernel from "../internal/CmaKernel.ts";
import { symmetric } from "../internal/Eigen.ts";
import * as Random from "../Random.ts";
import * as RealVector from "../RealVector.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
let sink = 0;
const bodies: [string, () => unknown][] = [];

function round(d: number): () => void {
  const make = (): GA.Ga<Float64Array, "manual"> =>
    CMAES.makeManualExn({ ...RealVector.box(d, -5, 5), sense: "minimize", seed: 1n });
  let es = make();
  return () => {
    GA.ask(es);
    const scores = GA.fitnessBuffer(es);
    for (let i = 0; i < scores.length; i++) scores[i] = Random.float(rng);
    const told = GA.tell(es, scores);
    if (told[0]) sink += told[1].generation;
    if (GA.converged(es)) es = make();
  };
}

function eigen(n: number): () => void {
  // A symmetric positive definite matrix with distinct eigenvalues.
  const a = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      const x = Random.float(rng) - 0.5;
      a[i * n + j] = x;
      a[j * n + i] = x;
    }
    a[i * n + i] = n;
  }
  const v = new Float64Array(n * n);
  const values = new Float64Array(n);
  const scratch = new Float64Array(n);
  return () => {
    v.set(a);
    symmetric(v, values, scratch, n);
    sink += values[0]!;
  };
}

for (const d of [10, 40, 100]) {
  const body = round(d);
  const decomposition = eigen(d);
  for (let i = 0; i < 2_000; i++) body();
  for (let i = 0; i < 200; i++) decomposition();
  bodies.push([`CMAES ask+tell d=${d} (default population)`, body]);
  bodies.push([`Eigen.symmetric d=${d}`, decomposition]);
}
reportOptimizationStatus(CmaKernel.sample, "CmaKernel.sample");
reportOptimizationStatus(CmaKernel.update, "CmaKernel.update");
reportOptimizationStatus(symmetric, "Eigen.symmetric");

if (smoke) {
  for (const [, body] of bodies) body();
  console.log(`smoke: ran ${bodies.length} bodies (${sink > 0})`);
} else {
  for (const [name, body] of bodies) bench(name, body);
  await run();
}
