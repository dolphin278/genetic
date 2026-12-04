// B4 equal-work comparison (spec §9): OneMax, L = 1000, population 100, an
// evaluation budget of 50 000 (about 500 generations). Every library gets the
// same user-side operators where its API allows: uniform crossover with rate
// 0.9, per-bit flip at rate 1/L by geometric skipping, tournament-2 selection.
// A counting fitness wrapper reports the evaluations each library actually
// made; the driver checks they match the budget, so ms per 10^6 evaluations
// compares equal work. Library-imposed differences (selection scheme, cloning)
// are listed in docs/benchmarks.md.
//
// Usage: node bench/compare/onemax.ts <library> <seed> [--smoke]
//   library: genetic-v1 | genetic-0.3.1 | genetic-js | geneticalgorithm | ga-island
// Prints CSV rows: bench,config,seed,metric,value,unit
import * as BitString from "../../src/BitString.ts";
import * as GA from "../../src/GA.ts";
import * as Selection from "../../src/Selection.ts";
import * as Stop from "../../src/Stop.ts";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const L = 1000;
const N = 100;
const smoke = process.argv.includes("--smoke");
const BUDGET = smoke ? 1_000 : 50_000;
const RATE = 1 / L;

let evaluations = 0;
let counting = true;

function onesOf(bits: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < L; i++) n += bits[i]!;
  return n;
}

/** The counting wrapper every library calls. */
function fitness(bits: ArrayLike<number>): number {
  if (counting) evaluations++;
  return onesOf(bits);
}

// User-side operators for the libraries that take plain arrays (Math.random:
// those libraries are unseeded). Same algorithms as genetic's presets.
const LOG_KEEP = Math.log(1 - RATE);
function flipInPlace(g: number[]): number[] {
  let i = Math.floor(Math.log(1 - Math.random()) / LOG_KEEP);
  while (i < L) {
    g[i] = 1 - g[i]!;
    i += 1 + Math.floor(Math.log(1 - Math.random()) / LOG_KEEP);
  }
  return g;
}
function uniformInto(a: number[], b: number[], out: number[]): number[] {
  for (let i = 0; i < L; i++) out[i] = Math.random() < 0.5 ? a[i]! : b[i]!;
  return out;
}
function randomBits(): number[] {
  // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
  const g = new Array<number>(L);
  for (let i = 0; i < L; i++) g[i] = Math.random() < 0.5 ? 1 : 0;
  return g;
}

interface Result {
  readonly best: number;
}

function runV1(seed: number): Result {
  const ga = GA.makeExn({
    representation: BitString.makeExn({
      length: L,
      crossover: { kind: "uniform" },
      mutation: { kind: "flip", rate: RATE },
    }),
    fitness,
    sense: "maximize",
    populationSize: N,
    selection: Selection.tournament(2),
    crossoverRate: 0.9,
    elitism: 0, // every generation evaluates N children, like the others
    seed: BigInt(seed),
  });
  return { best: GA.run(ga, [Stop.evaluations(BUDGET)]).best.fitness };
}

interface GeneticJs {
  create(): {
    optimize: unknown;
    select1: unknown;
    select2: unknown;
    seed: () => number[];
    fitness: (g: number[]) => number;
    mutate: (g: number[]) => number[];
    crossover: (a: number[], b: number[]) => number[][];
    notification: (pop: number[][], gen: number, stats: { maximum: number }, done: boolean) => void;
    evolve(config: Record<string, unknown>): void;
  };
  Optimize: { Maximize: unknown };
  Select1: { Tournament2: unknown };
  Select2: { Tournament2: unknown };
}

function runGeneticJs(): Result {
  const Genetic = require("genetic-js") as GeneticJs;
  const g = Genetic.create();
  g.optimize = Genetic.Optimize.Maximize;
  g.select1 = Genetic.Select1.Tournament2;
  g.select2 = Genetic.Select2.Tournament2;
  // genetic-js re-creates these functions from their source text (eval), so
  // they cannot close over module bindings: they reach the shared helpers
  // through globalThis.
  const h = globalThis as unknown as Record<string, unknown>;
  h["__bench"] = { fitness, randomBits, flipInPlace, uniformInto, L };
  g.seed = function () {
    return (globalThis as unknown as { __bench: { randomBits(): number[] } }).__bench.randomBits();
  };
  g.fitness = function (e) {
    return (globalThis as unknown as { __bench: { fitness(b: number[]): number } }).__bench.fitness(
      e,
    );
  };
  g.mutate = function (e) {
    return (
      globalThis as unknown as { __bench: { flipInPlace(b: number[]): number[] } }
    ).__bench.flipInPlace(e);
  };
  g.crossover = function (a, b) {
    const x = (
      globalThis as unknown as {
        __bench: { uniformInto(a: number[], b: number[], o: number[]): number[]; L: number };
      }
    ).__bench;
    return [
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      x.uniformInto(a, b, new Array<number>(x.L)),
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      x.uniformInto(b, a, new Array<number>(x.L)),
    ];
  };
  let best = 0;
  g.notification = function (_pop, _gen, stats, done) {
    if (done) best = stats.maximum;
  };
  g.evolve({
    size: N,
    crossover: 0.9,
    mutation: 1, // per child; the operator flips each bit at rate 1/L
    iterations: BUDGET / N, // each iteration evaluates the whole population
    fittestAlwaysSurvives: true,
    webWorkers: false,
    skip: BUDGET, // notify at generation 0 and at the end only: per-generation notifications JSON-serialise the population
  });
  return { best };
}

type Phenotype = number[];
interface GeneticAlgorithm {
  evolve(): unknown;
  best(): Phenotype;
}

function runGeneticAlgorithm(): Result {
  const make = require("geneticalgorithm") as (o: Record<string, unknown>) => GeneticAlgorithm;
  const ga = make({
    mutationFunction: flipInPlace,
    crossoverFunction: (a: Phenotype, b: Phenotype) => [
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      uniformInto(a, b, new Array<number>(L)),
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      uniformInto(b, a, new Array<number>(L)),
    ],
    fitnessFunction: fitness,
    population: [randomBits()],
    populationSize: N,
  });
  while (evaluations < BUDGET) ga.evolve();
  counting = false;
  return { best: onesOf(ga.best()) };
}

interface GaIslandModule {
  GaIsland: new (o: Record<string, unknown>) => {
    evolve(): void;
    options: { population: Phenotype[] };
  };
}

function runGaIsland(): Result {
  const { GaIsland } = require("ga-island") as GaIslandModule;
  const ga = new GaIsland({
    populationSize: N,
    randomIndividual: () => randomBits(),
    mutationRate: 0.1, // ga-island: P(mutate) else crossover, per child
    mutate: (input: Phenotype, output: Phenotype) => {
      for (let i = 0; i < L; i++) output[i] = input[i]!;
      flipInPlace(output);
    },
    crossover: (a: Phenotype, b: Phenotype, child: Phenotype) => {
      uniformInto(a, b, child);
      flipInPlace(child);
    },
    fitness,
  });
  while (evaluations < BUDGET) ga.evolve();
  counting = false;
  let best = 0;
  for (const p of ga.options.population) best = Math.max(best, onesOf(p));
  return { best };
}

interface Task {
  run(cb: (stats: { maxScore: number }) => void): void;
  on(event: "error", cb: (e: unknown) => void): void;
}

function runGenetic031(): Promise<Result> {
  const { Task } = require("genetic") as {
    Task: new (o: Record<string, unknown>) => Task & { generation: number };
  };
  return new Promise((resolve, reject) => {
    const t: Task & { generation: number } = new Task({
      getRandomSolution: (cb: (s: Phenotype) => void) => cb(randomBits()),
      popSize: N,
      stopCriteria: function (this: { generation: number }) {
        return this.generation === BUDGET / N;
      },
      fitness: (s: Phenotype, cb: (f: number) => void) => cb(fitness(s)),
      minimize: false,
      mutateProbability: 1,
      mutate: (s: Phenotype, cb: (s: Phenotype) => void) => cb(flipInPlace(s)),
      crossoverProbability: 0.9,
      crossover: (a: Phenotype, b: Phenotype, cb: (s: Phenotype) => void) =>
        // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
        cb(uniformInto(a, b, new Array<number>(L))),
    });
    t.on("error", reject);
    t.run((stats) => resolve({ best: stats.maxScore }));
  });
}

const lib = process.argv[2] ?? "";
const seed = Number(process.argv[3] ?? "1");
const t0 = performance.now();
let r: Result;
switch (lib) {
  case "genetic-v1":
    r = runV1(seed);
    break;
  case "genetic-0.3.1":
    r = await runGenetic031();
    break;
  case "genetic-js":
    r = runGeneticJs();
    break;
  case "geneticalgorithm":
    r = runGeneticAlgorithm();
    break;
  case "ga-island":
    r = runGaIsland();
    break;
  default:
    console.error(
      "usage: onemax.ts <genetic-v1|genetic-0.3.1|genetic-js|geneticalgorithm|ga-island> <seed> [--smoke]",
    );
    process.exit(2);
}
const ms = performance.now() - t0;
const rss = process.resourceUsage().maxRSS / 1024; // KiB -> MiB
const row = (metric: string, value: number, unit: string): void =>
  console.log(`compare-onemax,${lib},${seed},${metric},${value},${unit}`);
row("wall", ms, "ms");
row("evaluations", evaluations, "count");
row("ms_per_1e6_evals", (ms / evaluations) * 1e6, "ms");
row("best", r.best, "ones");
row("peak_rss", rss, "MiB");
