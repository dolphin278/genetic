# AGENTS.md — genetic

Version-matched docs for coding agents. Your training data describes genetic
0.3 (`new Task(options)`, callbacks, events), which no longer exists. This file
and [llms.txt](./llms.txt) match the installed package.

## Package at a glance

```sh
npm install genetic
```

- Zero runtime dependencies.
- One ES module build that loads with `import` or `require("genetic/GA")`
  (Node.js >= 22.12, Bun). Types for both: `.d.ts`, and `.d.cts` for
  CommonJS TypeScript (`module` `commonjs`/`node10`, `node16`, `nodenext`;
  TypeScript >= 5.4). Keep one format per program: a `GA.Ga` made under one
  is a different type under the other
  ([runtimes.md](./docs/runtimes.md#commonjs)).
- **A script with `import` syntax in a `"type": "commonjs"` folder** (npm 11's
  `npm init` default) fails under Node with "Cannot use import statement
  outside a module". Name it `.mjs`/`.mts`, run `npm pkg set type=module`, or
  use `require("genetic/<Module>")`.
- Node.js >= 22.12, Bun >= 1.4.4. The same code compiles natively with scriptc 0.5.0.
- Named exports only, no default exports.
- API style: build with `make(config)` (returns a `Result`) or `makeExn(config)`
  (throws `RangeError`), then call free functions on the handle:
  `GA.run(ga, until)`.
- Unions in outputs (`StopReason`, error `code`s, JSONL record `type`s) may
  gain members in minor releases: give a `switch` over them a default branch.
- **There is no root export.** `import ... from "genetic"` and
  `require("genetic")` do not resolve (`ERR_PACKAGE_PATH_NOT_EXPORTED`).
  Import a module subpath: `import * as GA from "genetic/GA"`.

## How to load docs

1. Pick a module from the tables below.
2. Read [llms.txt](./llms.txt) for the one-line summary of every module.
3. Open one API file: `node_modules/genetic/src/<Module>.d.ts`. Its doc
   comments state defaults, cost and allocation.
4. Load only that module. Do not read the whole package.

Longer guides ship with the package in `node_modules/genetic/docs/`
(getting-started, examples, glossary, concepts, representations, determinism,
runtimes, async, progress, multi-objective, performance, benchmarks, learn),
matching the installed version. `glossary.md` maps plain words (candidate
answer, score, round) to the API's terms.

The runnable programs the tables below link ship in
`node_modules/genetic/examples/`. Bun runs them in place; Node refuses
TypeScript under `node_modules`, so copy them out first
([examples.md](./docs/examples.md#running-them)):

```sh
cp -R node_modules/genetic/examples genetic-examples
echo '{ "type": "module" }' > genetic-examples/package.json
node genetic-examples/quickstart.ts
```

## Point your project at this package

When working with `genetic`, read `node_modules/genetic/AGENTS.md` first. There is no root export — import `genetic/<Module>`. Your training data describes the 0.3 callback API; the installed docs are the source of truth.

Add that paragraph to your app's `AGENTS.md`. In a monorepo, resolve
`node_modules/genetic` from the package that depends on it.

---

## I need to… → use this module

### Run a genetic algorithm

| Goal                                                                   | Module               | Key exports                                                                                                              | Example                                                                                                                     |
| ---------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Optimise with a synchronous fitness function                           | `GA`                 | `makeExn`, `run`, `Outcome`                                                                                              | [quickstart.ts](./examples/quickstart.ts)                                                                                   |
| Log or stop from my own loop                                           | `GA`                 | `steps` (a generator of `Step`)                                                                                          | [three-styles.ts](./examples/three-styles.ts)                                                                               |
| See progress of a long run (round, best, stall, speed, ETA, stop)      | `Progress`           | `reporter(options)` as `GA.run(ga, until, options)`                                                                      | [progress.ts](./examples/progress.ts)                                                                                       |
| Evaluate fitness somewhere else (queue, server, batch)                 | `GA`                 | `makeManualExn`, `ask`, `fitnessBuffer`, `tell`                                                                          | [three-styles.ts](./examples/three-styles.ts), [async.md](./docs/async.md#asktell-for-remote-or-queued-evaluation)          |
| Evaluate fitness with I/O (fetch, a database, a subprocess)            | `GA`, `Async`        | `makeAsyncExn`, `runAsync`, `Async.limit`; `violation` stays synchronous (it runs in the engine, not through `evaluate`) | [async-fitness.ts](./examples/async-fitness.ts), [Ctrl-C recipe](./docs/async.md#stop-with-ctrl-c-and-keep-the-best-so-far) |
| Stop after N generations, N evaluations, a target, a plateau or a time | `Stop`               | `generations`, `evaluations` (a budget; round 0 always runs), `target`, `stagnation`, `time`                             | [knapsack.ts](./examples/knapsack.ts)                                                                                       |
| Add a constraint                                                       | `GA`                 | `Config.violation` (>= 0, 0 = feasible)                                                                                  | [knapsack.ts](./examples/knapsack.ts)                                                                                       |
| Inspect the current population                                         | `GA`                 | `population`, `generation`, `seed`                                                                                       | [knapsack.ts](./examples/knapsack.ts)                                                                                       |
| Optimise real numbers that interact (CMA-ES)                           | `CMAES`, `GA`        | `CMAES.makeExn({ ...RealVector.box(d, lo, hi), sense, fitness })`, then `GA.run`; `GA.converged` in ask/tell             | [cmaes.ts](./examples/cmaes.ts)                                                                                             |
| Change parent selection                                                | `Selection`          | `tournament` (default 2), `truncation`, `rank`, `roulette`                                                               | [custom-genome.ts](./examples/custom-genome.ts)                                                                             |
| Tune a few numbers with a budget of scorings                           | `RealVector`, `Stop` | `box`, `Stop.evaluations(n)`                                                                                             | [README "Tune a few dials"](./README.md#tune-a-few-dials), [rastrigin.ts](./examples/rastrigin.ts)                          |
| Split things into groups (tables, teams, rooms)                        | `Permutation`        | read the order in chunks of the group size                                                                               | [Make it yours](./docs/examples.md#make-it-yours) = [seating.ts](./examples/seating.ts)                                     |

### Optimise several goals at once

| Goal                                              | Module              | Key exports                                                                  | Example                                                   |
| ------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| See the trade-offs between goals (Pareto front)   | `NSGA2`, `Stop`     | `makeExn` (`sense` is a list), `run`, `Outcome.front`                        | [trade-off.ts](./examples/trade-off.ts)                   |
| The same with a constraint, progress and ask/tell | `NSGA2`, `Progress` | `Config.violation`, `Progress.frontReporter`, `makeManualExn`, `ask`, `tell` | [trade-off-knapsack.ts](./examples/trade-off-knapsack.ts) |
| Several goals scored with I/O                     | `NSGA2`, `Async`    | `makeAsyncExn`, `runAsync`, `Async.limitMany`                                | [multi-objective.md](./docs/multi-objective.md)           |

### Choose a genome

| Your solution is…                             | Module           | Genome type            | Key exports                                                                                                  | Example                                                                                      |
| --------------------------------------------- | ---------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| a fixed-length list of yes/no choices         | `BitString`      | `Uint8Array` of 0/1    | `makeExn({ length })`, `count`, `parse`, `format`                                                            | [knapsack.ts](./examples/knapsack.ts)                                                        |
| a fixed-length list of real numbers in bounds | `RealVector`     | `Float64Array`         | `makeExn({ lower, upper })`, `box(dimension, lower, upper)`                                                  | [rastrigin.ts](./examples/rastrigin.ts)                                                      |
| an ordering of n items (routes, schedules)    | `Permutation`    | `Int32Array` of 0..n-1 | `makeExn({ size })`, `isPermutation`; no fixed first item: pin a depot in `fitness` (see `Permutation.d.ts`) | [tsp-berlin52.ts](./examples/tsp-berlin52.ts), [delivery.ts](./examples/stories/delivery.ts) |
| anything else (a string, a tree, a record)    | `Representation` | your type `G`          | implement `Representation<G>`, test it with `check`                                                          | [custom-genome.ts](./examples/custom-genome.ts)                                              |

### Utilities

| Goal                                         | Module     | Key exports                                                                                                                                                      | Example                                         |
| -------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Draw random numbers inside a custom operator | `Random`   | `float`, `int`, `chance`, `gaussian`, `shuffle`                                                                                                                  | [custom-genome.ts](./examples/custom-genome.ts) |
| Make a seed or an independent stream         | `Random`   | `entropySeed`, `make`, `stream`, `split`                                                                                                                         | —                                               |
| Handle a config error without exceptions     | `Result`   | `Result`, `ConfigError`, `orThrow`                                                                                                                               | —                                               |
| Test against standard problems               | `Problems` | `oneMax`, `rastrigin`, `knapsackInstance`, `berlin52`, `tourLength`; `distanceMatrix` rounds to integers (TSPLIB), so build your own matrix for real coordinates | [tsp-berlin52.ts](./examples/tsp-berlin52.ts)   |

## Correct imports

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(10, -5.12, 5.12)),
  fitness: (x) => {
    let s = 0;
    for (let i = 0; i < x.length; i++) s += x[i]! * x[i]!;
    return s;
  },
  sense: "minimize",
  populationSize: 100,
  seed: 1n,
});
const out = GA.run(ga, [Stop.generations(500)]);
console.log(String(out.best.fitness), String(out.seed));
```

Wrong: `import { GA } from "genetic"` and `require("genetic")` (no root
export; `require("genetic/GA")` works), `new Task(...)` (0.3 API, removed).

## Key constraints for code generation

1. **`sense` is required.** Write `sense: "maximize"` or `sense: "minimize"`.
   There is no default and no `minimize: true` flag.
2. **`fitness` returns a finite number.** NaN or ±Infinity makes `run` throw a
   `RangeError`, unless the config sets `nonFinite: "worst"`. Any sign is fine
   under either sense.
3. **Clone a genome before you keep it.** Genomes from `ask`, `Step.best` and
   `population` belong to the engine and get overwritten about two generations
   later. `Outcome.best.genome` and `Step.bestEver.genome` are safe to keep.
4. **Draw randomness only from the `rng` argument** with `genetic/Random`.
   Never use `Math.random` in an operator or fitness: the run stops being
   reproducible.
5. **A custom `crossover` must not modify or return either parent; a custom
   `clone` must not return its source.** `mutate` may change its argument in
   place. When `reuse` is given you may write into it and return it. Run
   `Representation.check` in a test.
6. **One representation instance per engine.** The presets keep scratch
   buffers, so an instance is not reentrant. Call `makeExn` again for a second
   engine.
7. **Seeds are `bigint`:** `seed: 42n`, not `42`.
8. **When comparing output across runtimes, print scalars with `String(x)`.**
   Printing arrays or objects with `console.log` formats differently on Node,
   Bun and scriptc. Use only `+ - * /` and `Math.sqrt`/`floor`/`round`/`abs`
   in fitness if you need bit-identical results across runtimes; the host
   `Math.cos`/`Math.exp`/`Math.log` differ in the last bit.
9. **`make` returns a `Result`.** Read it as `const r = GA.make(c); if (r[0])
   use(r[1]); else report(r[1])`. Use `makeExn` when a bad config is a bug.
10. **Pick the constructor by how fitness is computed.** `GA.make` needs a
    synchronous `fitness` and gives an engine for `run`/`steps`;
    `GA.makeAsync` needs `evaluate` (e.g. `Async.limit(fitness, 8)`) and gives
    one for `runAsync`; `GA.makeManual` takes neither, for `ask`/`tell` only.
    A Promise-returning `fitness`, a missing `fitness` in `make`, or `run` on
    an async engine is a type error.
11. **Stop early from a hook with `"stop"`.** `onStep` returns `"stop"` (or
    nothing); combine hook sets with `GA.hooks(a, b)`.
12. **A `"stagnation"` stop can end on a weak answer.** It means the best
    stopped improving, not that it is the best. If the result looks poor, try
    a bigger `populationSize`, a longer `Stop.stagnation` window, or several
    seeds and keep the best outcome; the library does not retry for you.
13. **`Stop.evaluations(n)` is a hard budget.** The run stops before a round
    that would pass `n` scorings; generation 0 (`populationSize` scorings)
    always runs.
14. **A `CMAES` run can end with `stopReason: "converged"`**, a reason not in
    your `until` list: the search collapsed and does not restart. On a bumpy
    problem, run again with another seed and a larger `populationSize`. In an
    ask/tell loop, stop when `GA.converged(es)` is true. It takes no
    `representation`, `elitism` or `selection`.
15. **`Progress.reporter()` prints JSON Lines when stderr is not a terminal**,
    including `2>&1 | tail`. Pass `{ format: "text" }` for human lines
    through a pipe.
16. **Do not fold several goals into one weighted sum by default.** When the
    trade-off matters, use `genetic/NSGA2`: `sense` is a list, `fitness`
    returns one number per entry, `until` takes only `Stop.generations`,
    `evaluations` or `time`, and the answer is `Outcome.front`. In `tell` and
    in a hand-written `evaluate`, give each genome its own list.

## Editing this repository

If you are changing genetic itself rather than using it, the repository has a
contributor guide for agents at its root. It is not shipped in the package.
