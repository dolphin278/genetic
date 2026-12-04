// B2 engine overhead (spec §9): time per individual per generation for the GA
// loop, on two workloads:
//   - "tiny":   an 8-gene Float64Array representation whose operators do almost
//               nothing, fitness g[0]: what the engine itself costs (selection,
//               ordering, bookkeeping, one indirect call per operator);
//   - "onemax": BitString L=1000 with the default operators (uniform crossover,
//               flip 1/L) and OneMax fitness: what a user gets out of the box.
// Each config runs a warm-up batch, then a timed batch, both through ask/tell.
// Usage: <runtime> bench/e2e/overhead.ts [--smoke]
// Prints CSV rows: bench,config,seed,metric,value,unit
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Random from "genetic/Random";
import type { Representation } from "genetic/Representation";

const smoke = process.argv.includes("--smoke");

const D = 8;
const tiny: Representation<Float64Array> = {
  create: (r) => {
    const g = new Float64Array(D);
    for (let i = 0; i < D; i++) g[i] = Random.float(r);
    return g;
  },
  clone: (s, reuse) => {
    const o = reuse ?? new Float64Array(D);
    o.set(s);
    return o;
  },
  crossover: (a, b, _r, reuse) => {
    const o = reuse ?? new Float64Array(D);
    o.set(a);
    o[0] = b[0]!;
    return o;
  },
  mutate: (c, r) => {
    c[0] = Random.float(r);
    return c;
  },
};
const first = (g: Float64Array): number => g[0]!;

function drive<G>(ga: GA.Ga<G>, fitness: (g: G) => number, generations: number): number {
  let evaluations = 0;
  for (let g = 0; g < generations; g++) {
    const batch = GA.ask(ga);
    const f = GA.fitnessBuffer(ga);
    for (let i = 0; i < batch.length; i++) f[i] = fitness(batch[i]!);
    const r = GA.tell(ga, f);
    if (!r[0]) throw new Error("tell failed: " + r[1]);
    evaluations += batch.length;
  }
  return evaluations;
}

function measure<G>(
  name: string,
  ga: GA.Ga<G>,
  fitness: (g: G) => number,
  warm: number,
  timed: number,
): void {
  drive(ga, fitness, warm);
  const t0 = performance.now();
  const evaluations = drive(ga, fitness, timed);
  const ms = performance.now() - t0;
  console.log(
    "e2e-overhead," + name + ",1,ns_per_individual," + String((ms * 1e6) / evaluations) + ",ns",
  );
}

const sizes = smoke ? [20] : [100, 1000];
for (let s = 0; s < sizes.length; s++) {
  const n = sizes[s]!;
  for (const replacement of ["generational", "plus"] as const) {
    // About 200k (tiny) and 20k (onemax) timed evaluations per config.
    const tinyGens = smoke ? 3 : 200_000 / n;
    const oneGens = smoke ? 2 : 20_000 / n;
    measure(
      "tiny N=" + String(n) + " " + replacement,
      GA.makeExn({
        representation: tiny,
        sense: "maximize",
        populationSize: n,
        replacement,
        seed: 1n,
      }),
      first,
      smoke ? 1 : tinyGens / 4,
      tinyGens,
    );
    measure(
      "onemax L=1000 N=" + String(n) + " " + replacement,
      GA.makeExn({
        representation: BitString.makeExn({ length: 1000 }),
        sense: "maximize",
        populationSize: n,
        replacement,
        seed: 1n,
      }),
      BitString.count,
      smoke ? 1 : oneGens / 4,
      oneGens,
    );
  }
}
