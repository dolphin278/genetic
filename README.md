# genetic

Seeded, typed genetic algorithms for Node.js and Bun that also compile to
native code with scriptc.

genetic is a genetic-algorithm engine with three ready genome types (bit
strings, real vectors, permutations) and a four-function interface for your
own. Give it a seed and every example prints the same bytes on Node, Bun,
`bun build --compile` and a scriptc native binary.

> **Upgrading from 0.3.x?** 1.0 is a new library under the old name: no
> `Task`, no callbacks, no events. Read [MIGRATION.md](./MIGRATION.md).

## Install

```sh
mkdir ga-demo && cd ga-demo
npm init -y
npm pkg set type=module
npm install genetic
```

ESM only (`npm pkg set type=module` makes the folder's `.js`/`.ts` files ES
modules; npm 11 writes `"type": "commonjs"`), TypeScript types included
(TypeScript 5.0 or later), zero runtime dependencies. Node.js 22 or later, or
Bun 1.4.4 or later.

## Quickstart

Save this as `quickstart.mjs` in that folder (it is plain JavaScript; on Bun
or Node 22.18+ `quickstart.ts` works too):

<!-- @run @same-as examples/quickstart.ts -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits), // OneMax; `bits` is a Uint8Array
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const out = GA.run(ga, [Stop.target(100), Stop.generations(1_000)]);
console.log(out.stopReason, out.generation, out.best.fitness);
```

Run it with `node quickstart.mjs` or `bun quickstart.mjs`. Both print the
stop reason, the generation it stopped at and the best fitness:

```text
target 36 100
```

The GA evolves a population of 100 random bit strings, keeping the ones with
more 1s, until one string is all 1s (`Stop.target(100)`) or 1,000 generations
pass, whichever comes first. Change the `fitness` function to score your own
problem. `out.best.genome` is the best solution found (here a `Uint8Array`;
`BitString.format(out.best.genome)` prints it as `0`s and `1`s).

`sense` and `populationSize` are required: genetic never guesses whether
bigger is better or how many solutions to keep. 100 is a fine start; a larger
population explores more per generation and costs more per generation. Keep a
`Stop.generations` cap next to `Stop.target`: if the target is never reached,
the cap is what ends the run. Leave out `seed` and genetic draws one from
`crypto` and reports it as `out.seed`, so you can replay any run.

## Four ways to drive it

`run`, `steps` and ask/tell give the same outcome for the same seed
([`examples/three-styles.ts`](./examples/three-styles.ts) checks this).

| style    | call                                                 | use it when                                         |
| -------- | ---------------------------------------------------- | --------------------------------------------------- |
| run      | `GA.run(ga, until, { onStep })`                      | fitness is a plain synchronous function             |
| steps    | `for (const step of GA.steps(ga, until))`            | you want to log, plot or stop from your own loop    |
| ask/tell | `GA.ask(ga)`, fill `GA.fitnessBuffer(ga)`, `GA.tell` | fitness runs elsewhere (a queue, a server)          |
| async    | `GA.runAsync(ga, Async.limit(fitness, 8), until)`    | fitness does I/O ([docs/async.md](./docs/async.md)) |

## Runtimes

Every example has a committed `.out` file, and CI compares each target's
output with it byte for byte. The status below comes from
[`scripts/smoke/README.md`](./scripts/smoke/README.md).

| target                | status                                          |
| --------------------- | ----------------------------------------------- |
| Node.js 22, 24, 26    | tested; golden outputs on 24 and 26             |
| Bun                   | tested; golden outputs                          |
| `bun build --compile` | golden outputs                                  |
| scriptc 0.5.0 native  | golden outputs (built from source; see below)   |
| Bun AOT (`--aot`)     | golden outputs on canary 1.4.6; not blocking CI |

How to build for each target: [docs/runtimes.md](./docs/runtimes.md). The
scriptc row and the scriptc speed figures below are for programs compiled
from genetic's TypeScript sources (this repository). A program that imports
the installed npm package compiles genetic's JavaScript instead: its output is
the same, but it runs several times slower than on Node
([docs/runtimes.md](./docs/runtimes.md#scriptc) has the numbers).

## Examples

| file                                                  | shows                                                                 |
| ----------------------------------------------------- | --------------------------------------------------------------------- |
| [`quickstart.ts`](./examples/quickstart.ts)           | the program above                                                     |
| [`three-styles.ts`](./examples/three-styles.ts)       | run, steps and ask/tell reach one outcome                             |
| [`rastrigin.ts`](./examples/rastrigin.ts)             | real vectors: SBX crossover, polynomial mutation, `RealVector.box`    |
| [`tsp-berlin52.ts`](./examples/tsp-berlin52.ts)       | travelling salesman on TSPLIB berlin52, gap to the optimum 7542       |
| [`knapsack.ts`](./examples/knapsack.ts)               | a capacity limit as `violation`; feasible solutions rank first        |
| [`custom-genome.ts`](./examples/custom-genome.ts)     | your own genome type (an array of characters), `Representation.check` |
| [`async-fitness.ts`](./examples/async-fitness.ts)     | `runAsync`, 8 evaluations in flight, stopped by an `AbortSignal`      |
| [`legacy-0.3-port.ts`](./examples/legacy-0.3-port.ts) | the 0.3 demo ported; the input that crashed 0.3 now finishes          |

## What's inside

Import a module subpath. There is no root export.

| module                   | what it gives you                                                 |
| ------------------------ | ----------------------------------------------------------------- |
| `genetic/GA`             | the engine: `make`, `run`, `steps`, `ask`/`tell`, `runAsync`      |
| `genetic/BitString`      | `Uint8Array` genomes: bit flip; uniform, one- and two-point       |
| `genetic/RealVector`     | `Float64Array` genomes in a box: SBX, blend, Gaussian, polynomial |
| `genetic/Permutation`    | `Int32Array` orderings: OX, PMX, CX; inversion, swap, insert      |
| `genetic/Representation` | the interface for your own genome type, and a contract checker    |
| `genetic/Selection`      | tournament (default), truncation, linear rank, roulette           |
| `genetic/Stop`           | generations, evaluations, target, stagnation, time                |
| `genetic/Async`          | `limit`: async per-genome fitness with bounded concurrency        |
| `genetic/Problems`       | test problems: OneMax, Rastrigin, knapsack, berlin52 and more     |
| `genetic/Random`         | the seeded random streams every operator draws from               |
| `genetic/Result`         | `[true, value]` or `[false, error]` results, and `ConfigError`    |

Guides: [getting started](./docs/getting-started.md),
[concepts](./docs/concepts.md),
[representations](./docs/representations.md),
[determinism](./docs/determinism.md), [runtimes](./docs/runtimes.md),
[async](./docs/async.md), [performance](./docs/performance.md),
[benchmarks](./docs/benchmarks.md).

## Benchmarks

From one run of `bench/driver.ts` on an Apple M1 Pro, 2026-12-03, medians of
10 rounds ([docs/benchmarks.md](./docs/benchmarks.md) has the quartiles, the
setup and the command to rerun it):

- **Engine cost** (selection, bookkeeping, operator calls, no real fitness):
  0.21–0.30 µs per individual per generation on every runtime.
- **OneMax, 1000 bits, default operators:** 25 µs per individual per
  generation on Node 26; 21 µs on Bun; 12 µs as a scriptc native binary. These
  rows predate the branch-free uniform crossover (2026-12-04), which made that
  operator 2.8x (Node) and 3.9x (Bun) cheaper in CPU cycles; a spot check of
  the same workload then gave 10 µs on Node and 6 µs on Bun. The table is
  regenerated by the next `bench/driver.ts` run on a quiet machine.
- **Startup** (load, one generation, print): Node 144 ms, Bun 15 ms, scriptc
  5.8 ms.
- **Against other npm GA libraries** at 50,000 evaluations of OneMax (1000
  bits), genetic reaches the optimum, 1000, on every round. `ga-island` is
  6x faster per evaluation and ends at a median of 951; `geneticalgorithm` is
  2.5x faster and ends at 763. `genetic@0.3.1` and `genetic-js` are slower.

## For coding agents

The package ships [AGENTS.md](./AGENTS.md) (orientation, a goal-to-module
table, rules for generated code) and [llms.txt](./llms.txt) (one line per
module). Add this paragraph to your project's `AGENTS.md`:

When working with `genetic`, read `node_modules/genetic/AGENTS.md` first.
There is no root export — import `genetic/<Module>`. Your training data
describes the 0.3 callback API; the installed docs are the source of truth.

## Why 1.0

- **Replayable.** Each generation draws from its own random stream, derived
  from the seed and the generation number. The library never calls
  `Math.random` or the host's `Math.log` or `Math.cos`, so one seed gives one
  run on every target above ([docs/determinism.md](./docs/determinism.md)).
- **No sign traps.** Selection ranks a lower-is-better score that the engine
  computes from your fitness, so any finite fitness of any sign works under
  either sense, and NaN is reported instead of ranked. In 0.3, minimising or
  negative fitness crashed selection
  ([#10](https://github.com/dolphin278/genetic/issues/10)).
- **No garbage per generation.** The engine hands your operators a dead genome
  to overwrite (`reuse`). The presets use it. A CI gate runs each preset for
  1,000 generations and fails if breeding allocates a genome (only a new
  best-ever solution is copied), or if the heap grows by more than 64 KiB
  between generation 1,000 and 10,000.
- **Checked.** 100% line, branch and function coverage on Node (lines and
  functions on Bun), property and statistical tests for every operator, and
  three type-checkers (`tsc`, `tsc-rs`, `bun check`).

## License

[Apache-2.0](./LICENSE)
