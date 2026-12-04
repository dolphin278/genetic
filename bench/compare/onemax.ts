// B4 comparison at equal fitness calls (spec §9): OneMax, L = 1000,
// population 100, a budget of 50 000 fitness evaluations. Equal fitness calls
// are not equal work: the libraries breed different numbers of children per
// evaluation (ga-island and geneticalgorithm evaluate both members of each
// pairwise contest, so they breed about one child per 2-4 evaluations). So
// each run counts its operator calls and the children it bred, and the report
// gives time per 10^6 evaluations and per 10^6 children side by side.
//
// One scoring function serves every library. It counts each call, keeps the
// best score seen, and throws BudgetSpent on the call after the budget, so no
// library scores a genome beyond it and "best" means the same thing for all:
// the best genome scored within the budget (not a library's own final report,
// which for some is the last population's best). The run fails unless exactly
// BUDGET genomes were scored.
//
// Operators: genetic v1 uses its own BitString presets (branch-free uniform
// crossover, geometric-skip flip at 1/L, seeded streams) with crossover rate
// 0.9 and tournament-2. The other libraries take user-side operators: the
// same algorithms written here on plain arrays with Math.random.
//
// Children bred, per library (initial populations excluded):
//   genetic-v1        mutate calls (every child is mutated once; elitism 0);
//   genetic-v1-bare   the same run without the counting wrappers (their cost);
//   genetic-0.3.1     crossover calls (every child goes through crossover);
//   genetic-js        mutate calls (mutation 1: every child is mutated once;
//                     elitism off, as in genetic-v1, so both breed N children
//                     per generation after the first);
//   geneticalgorithm  mutate + crossover calls (one child each);
//   ga-island         mutate + crossover calls (one child each);
//   random-search     no breeding: 50 000 random genomes, the floor any GA
//                     must beat at this budget.
//
// Usage: node bench/compare/onemax.ts <library> <seed> [--smoke]
// Prints CSV rows: bench,config,seed,metric,value,unit
import * as BitString from "../../src/BitString.ts";
import * as GA from "../../src/GA.ts";
import type { Representation } from "../../src/Representation.ts";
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
let best = Number.NEGATIVE_INFINITY;
let crossovers = 0;
let mutations = 0;
let children = 0;

function onesOf(bits: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < L; i++) n += bits[i]!;
  return n;
}

/** Thrown by `fitness` when a library asks for a score beyond the budget. */
class BudgetSpent extends Error {}

/** The scoring function every library calls: counts, scores, tracks the best within the budget. */
function fitness(bits: ArrayLike<number>): number {
  if (evaluations === BUDGET) throw new BudgetSpent("evaluation budget spent");
  evaluations++;
  const f = onesOf(bits);
  if (f > best) best = f;
  return f;
}

/** Runs a library's generation step until the budget is spent, mid-generation if need be. */
function untilBudget(step: () => void): void {
  try {
    while (evaluations < BUDGET) step();
  } catch (e) {
    if (!(e instanceof BudgetSpent)) throw e;
  }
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

function runV1(seed: number, counted: boolean): void {
  const preset = BitString.makeExn({
    length: L,
    crossover: { kind: "uniform" },
    mutation: { kind: "flip", rate: RATE },
  });
  const representation: Representation<Uint8Array> = counted
    ? {
        ...preset,
        crossover: (a, b, rng, reuse) => {
          crossovers++;
          return preset.crossover(a, b, rng, reuse);
        },
        mutate: (c, rng) => {
          mutations++;
          children++;
          return preset.mutate(c, rng);
        },
      }
    : preset;
  const ga = GA.makeExn({
    representation,
    fitness,
    sense: "maximize",
    populationSize: N,
    selection: Selection.tournament(2),
    crossoverRate: 0.9,
    elitism: 0, // every generation evaluates N children, like the others
    seed: BigInt(seed),
  });
  GA.run(ga, [Stop.evaluations(BUDGET)]);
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
    evolve(config: Record<string, unknown>): void;
  };
  Optimize: { Maximize: unknown };
  Select1: { Tournament2: unknown };
  Select2: { Tournament2: unknown };
}

function runGeneticJs(): void {
  const Genetic = require("genetic-js") as GeneticJs;
  const g = Genetic.create();
  g.optimize = Genetic.Optimize.Maximize;
  g.select1 = Genetic.Select1.Tournament2;
  g.select2 = Genetic.Select2.Tournament2;
  // genetic-js re-creates these functions from their source text (eval), so
  // they cannot close over module bindings: they reach the shared helpers
  // through globalThis.
  const h = globalThis as unknown as Record<string, unknown>;
  h["__bench"] = {
    fitness,
    randomBits,
    flipInPlace: (g: number[]): number[] => {
      mutations++;
      children++;
      return flipInPlace(g);
    },
    uniformInto,
    crossed: (): void => {
      crossovers++;
    },
    L,
  };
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
        __bench: {
          uniformInto(a: number[], b: number[], o: number[]): number[];
          crossed(): void;
          L: number;
        };
      }
    ).__bench;
    x.crossed();
    return [
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      x.uniformInto(a, b, new Array<number>(x.L)),
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      x.uniformInto(b, a, new Array<number>(x.L)),
    ];
  };
  g.evolve({
    size: N,
    crossover: 0.9,
    mutation: 1, // per child; the operator flips each bit at rate 1/L
    iterations: BUDGET / N, // each iteration evaluates the whole population
    // Elitism off, as in genetic-v1 (elitism 0): the copied elite is not a
    // bred child, so with it on genetic-js breeds 49 401 children instead of
    // 49 900 from the same 50 000 evaluations.
    fittestAlwaysSurvives: false,
    webWorkers: false,
    skip: BUDGET, // no per-generation notifications: they JSON-serialise the population
  });
}

type Phenotype = number[];
interface GeneticAlgorithm {
  evolve(): unknown;
}

function runGeneticAlgorithm(): void {
  const make = require("geneticalgorithm") as (o: Record<string, unknown>) => GeneticAlgorithm;
  const ga = make({
    mutationFunction: (g: Phenotype) => {
      mutations++;
      children++;
      return flipInPlace(g);
    },
    // geneticalgorithm reads only element 0 of the returned array, so the
    // adapter breeds just that child.
    crossoverFunction: (a: Phenotype, b: Phenotype) => {
      crossovers++;
      children++;
      // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
      return [uniformInto(a, b, new Array<number>(L))];
    },
    fitnessFunction: fitness,
    // A full random population, like the others (given one genome it fills
    // the rest with mutants of it).
    population: Array.from({ length: N }, randomBits),
    populationSize: N,
  });
  untilBudget(() => ga.evolve());
}

interface GaIslandModule {
  GaIsland: new (o: Record<string, unknown>) => { evolve(): void };
}

function runGaIsland(): void {
  const { GaIsland } = require("ga-island") as GaIslandModule;
  const ga = new GaIsland({
    populationSize: N,
    randomIndividual: () => randomBits(),
    mutationRate: 0.1, // ga-island: P(mutate) else crossover, per child
    mutate: (input: Phenotype, output: Phenotype) => {
      mutations++;
      children++;
      for (let i = 0; i < L; i++) output[i] = input[i]!;
      flipInPlace(output);
    },
    crossover: (a: Phenotype, b: Phenotype, child: Phenotype) => {
      crossovers++;
      children++;
      uniformInto(a, b, child);
      flipInPlace(child);
    },
    fitness,
  });
  untilBudget(() => ga.evolve());
}

interface Task {
  run(cb: () => void): void;
  on(event: "error", cb: (e: unknown) => void): void;
}

function runGenetic031(): Promise<void> {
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
      mutate: (s: Phenotype, cb: (s: Phenotype) => void) => {
        mutations++;
        cb(flipInPlace(s));
      },
      crossoverProbability: 0.9,
      // 0.3.1 calls crossover for every child; without a crossover draw the
      // second parent is the first.
      crossover: (a: Phenotype, b: Phenotype, cb: (s: Phenotype) => void) => {
        crossovers++;
        children++;
        // oxlint-disable-next-line unicorn/no-new-array -- a preallocated genome, as users of these libraries write it
        cb(uniformInto(a, b, new Array<number>(L)));
      },
    });
    t.on("error", reject);
    t.run(() => resolve());
  });
}

function runRandomSearch(): void {
  while (evaluations < BUDGET) fitness(randomBits());
}

const lib = process.argv[2] ?? "";
const seed = Number(process.argv[3] ?? "1");
const t0 = performance.now();
switch (lib) {
  case "genetic-v1":
    runV1(seed, true);
    break;
  case "genetic-v1-bare":
    runV1(seed, false);
    break;
  case "random-search":
    runRandomSearch();
    break;
  case "genetic-0.3.1":
    await runGenetic031();
    break;
  case "genetic-js":
    runGeneticJs();
    break;
  case "geneticalgorithm":
    runGeneticAlgorithm();
    break;
  case "ga-island":
    runGaIsland();
    break;
  default:
    console.error(
      "usage: onemax.ts <genetic-v1|genetic-v1-bare|genetic-0.3.1|genetic-js|geneticalgorithm|ga-island|random-search> <seed> [--smoke]",
    );
    process.exit(2);
}
const ms = performance.now() - t0;
if (evaluations !== BUDGET)
  throw new Error(`${lib}: scored ${evaluations} genomes, budget ${BUDGET}`);
const rss = process.resourceUsage().maxRSS / 1024; // KiB -> MiB
const row = (metric: string, value: number, unit: string): void =>
  console.log(`compare-onemax,${lib},${seed},${metric},${value},${unit}`);
row("wall", ms, "ms");
row("evaluations", evaluations, "count");
row("ms_per_1e6_evals", (ms / evaluations) * 1e6, "ms");
if (lib !== "genetic-v1-bare") {
  row("crossover_calls", crossovers, "count");
  row("mutate_calls", mutations, "count");
  row("children", children, "count");
  if (children > 0) row("ms_per_1e6_children", (ms / children) * 1e6, "ms");
}
row("best", best, "ones");
row("peak_rss", rss, "MiB");
