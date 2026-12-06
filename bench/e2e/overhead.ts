// B2 engine overhead (spec §9): time per population member per generation for
// the GA loop, on two workloads:
//   - "tiny":   an 8-gene Float64Array representation whose operators do almost
//               nothing, fitness g[0]: what the engine itself costs (selection,
//               ordering, bookkeeping, one indirect call per operator);
//   - "onemax": BitString L=1000 with the default operators (uniform crossover,
//               flip 1/L) and OneMax fitness: what a user gets out of the box.
// Each config warms up, then runs a timed batch, both through ask/tell.
//
// Denominator: generations x populationSize (every member is sorted, selected
// from and replaced each generation). Generational replacement keeps one elite
// and evaluates N-1 children; plus evaluates N. The `evaluations` row records
// the count actually evaluated in the timed batch.
//
// Warm-up: tiering settles after about 1,250 generations on node and 2,250 on
// bun for tiny N=100 (chunk time series, 2026-12-04). The warm-up runs in
// chunks of 1/20 of the timed batch, at least `minWarm` generations (10x the
// earlier fixed count), and stops when the median of the last 5 chunks is
// within 2% of the median of the 5 before it, or at 4x the minimum. The rows
// `warmup_generations` and `warmup_plateau` (1 = detected, 0 = cap reached)
// record what happened.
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

function medianOf(xs: readonly number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Warms up in chunks until the chunk time plateaus; returns [generations, plateau]. */
function warmUp<G>(
  ga: GA.Ga<G>,
  fitness: (g: G) => number,
  minWarm: number,
  chunk: number,
): readonly [number, boolean] {
  const times: number[] = [];
  let gens = 0;
  while (gens < 4 * minWarm) {
    const t0 = performance.now();
    drive(ga, fitness, chunk);
    times.push(performance.now() - t0);
    gens += chunk;
    if (smoke) return [gens, false];
    if (gens >= minWarm && times.length >= 10) {
      const last = medianOf(times.slice(-5));
      const prev = medianOf(times.slice(-10, -5));
      if (Math.abs(last - prev) <= 0.02 * prev) return [gens, true];
    }
  }
  return [gens, false];
}

function row(name: string, metric: string, value: number, unit: string): void {
  console.log("e2e-overhead," + name + ",1," + metric + "," + String(value) + "," + unit);
}

function measure<G>(
  name: string,
  ga: GA.Ga<G>,
  n: number,
  fitness: (g: G) => number,
  minWarm: number,
  timed: number,
): void {
  // The first ask returns the initial population: take it out of both phases.
  drive(ga, fitness, 1);
  const [warm, plateau] = warmUp(ga, fitness, minWarm, Math.max(1, timed / 20));
  const t0 = performance.now();
  const evaluations = drive(ga, fitness, timed);
  const ms = performance.now() - t0;
  row(name, "ns_per_member_generation", (ms * 1e6) / (timed * n), "ns");
  row(name, "evaluations", evaluations, "count");
  row(name, "generations", timed, "count");
  row(name, "warmup_generations", warm, "count");
  row(name, "warmup_plateau", plateau ? 1 : 0, "bool");
}

const sizes = smoke ? [20] : [100, 1000];
for (let s = 0; s < sizes.length; s++) {
  const n = sizes[s]!;
  for (const replacement of ["generational", "plus"] as const) {
    // About 200k (tiny) and 20k (onemax) timed member-generations per config.
    const tinyGens = smoke ? 3 : 200_000 / n;
    const oneGens = smoke ? 2 : 20_000 / n;
    measure(
      "tiny N=" + String(n) + " " + replacement,
      GA.makeManualExn({
        representation: tiny,
        sense: "maximize",
        populationSize: n,
        replacement,
        seed: 1n,
      }),
      n,
      first,
      smoke ? 1 : (10 * tinyGens) / 4,
      tinyGens,
    );
    measure(
      "onemax L=1000 N=" + String(n) + " " + replacement,
      GA.makeManualExn({
        representation: BitString.makeExn({ length: 1000 }),
        sense: "maximize",
        populationSize: n,
        replacement,
        seed: 1n,
      }),
      n,
      BitString.count,
      smoke ? 1 : (10 * oneGens) / 4,
      oneGens,
    );
  }
}
