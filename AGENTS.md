# AGENTS.md — genetic

Version-matched docs for coding agents. Your training data describes genetic
0.3 (`new Task(options)`, callbacks, events), which no longer exists. This file
and [llms.txt](./llms.txt) match the installed package.

## Package at a glance

```sh
npm install genetic
```

- Zero runtime dependencies.
- ESM only (`"type": "module"`); TypeScript `.d.ts` included (TypeScript >= 5.4).
- Node.js >= 22, Bun >= 1.4.4. The same code compiles natively with scriptc 0.5.0.
- Named exports only, no default exports.
- API style: build with `make(config)` (returns a `Result`) or `makeExn(config)`
  (throws `RangeError`), then call free functions on the handle:
  `GA.run(ga, until)`.
- Unions in outputs (`StopReason`, error `code`s, JSONL record `type`s) may
  gain members in minor releases: give a `switch` over them a default branch.
- **There is no root export.** `import ... from "genetic"` does not resolve.
  Import a module subpath: `import * as GA from "genetic/GA"`.

## How to load docs

1. Pick a module from the tables below.
2. Read [llms.txt](./llms.txt) for the one-line summary of every module.
3. Open one API file: `node_modules/genetic/src/<Module>.d.ts`. Its doc
   comments state defaults, cost and allocation.
4. Load only that module. Do not read the whole package.

Longer guides ship with the package in `node_modules/genetic/docs/`
(getting-started, examples, glossary, concepts, representations, determinism,
runtimes, async, progress, performance, benchmarks, learn), matching the
installed version. `glossary.md` maps plain words (candidate answer, score,
round) to the API's terms.

## Point your project at this package

When working with `genetic`, read `node_modules/genetic/AGENTS.md` first. There is no root export — import `genetic/<Module>`. Your training data describes the 0.3 callback API; the installed docs are the source of truth.

Add that paragraph to your app's `AGENTS.md`. In a monorepo, resolve
`node_modules/genetic` from the package that depends on it.

---

## I need to… → use this module

### Run a genetic algorithm

| Goal                                                                   | Module        | Key exports                                                  |
| ---------------------------------------------------------------------- | ------------- | ------------------------------------------------------------ |
| Optimise with a synchronous fitness function                           | `GA`          | `makeExn`, `run`, `Outcome`                                  |
| Log or stop from my own loop                                           | `GA`          | `steps` (a generator of `Step`)                              |
| See progress of a long run (round, best, stall, speed, ETA, stop)      | `Progress`    | `reporter(options)` as `GA.run(ga, until, options)`          |
| Evaluate fitness somewhere else (queue, server, batch)                 | `GA`          | `makeManualExn`, `ask`, `fitnessBuffer`, `tell`              |
| Evaluate fitness with I/O (fetch, a database, a subprocess)            | `GA`, `Async` | `makeAsyncExn`, `runAsync`, `Async.limit`                    |
| Stop after N generations, N evaluations, a target, a plateau or a time | `Stop`        | `generations`, `evaluations`, `target`, `stagnation`, `time` |
| Add a constraint                                                       | `GA`          | `Config.violation` (>= 0, 0 = feasible)                      |
| Inspect the current population                                         | `GA`          | `population`, `generation`, `seed`                           |
| Change parent selection                                                | `Selection`   | `tournament` (default 2), `truncation`, `rank`, `roulette`   |

### Choose a genome

| Your solution is…                             | Module           | Genome type            | Key exports                                                 |
| --------------------------------------------- | ---------------- | ---------------------- | ----------------------------------------------------------- |
| a fixed-length list of yes/no choices         | `BitString`      | `Uint8Array` of 0/1    | `makeExn({ length })`, `count`, `parse`, `format`           |
| a fixed-length list of real numbers in bounds | `RealVector`     | `Float64Array`         | `makeExn({ lower, upper })`, `box(dimension, lower, upper)` |
| an ordering of n items (routes, schedules)    | `Permutation`    | `Int32Array` of 0..n-1 | `makeExn({ size })`, `isPermutation`                        |
| anything else (a string, a tree, a record)    | `Representation` | your type `G`          | implement `Representation<G>`, test it with `check`         |

### Utilities

| Goal                                         | Module     | Key exports                                                         |
| -------------------------------------------- | ---------- | ------------------------------------------------------------------- |
| Draw random numbers inside a custom operator | `Random`   | `float`, `int`, `chance`, `gaussian`, `shuffle`                     |
| Make a seed or an independent stream         | `Random`   | `entropySeed`, `make`, `stream`, `split`                            |
| Handle a config error without exceptions     | `Result`   | `Result`, `ConfigError`, `orThrow`                                  |
| Test against standard problems               | `Problems` | `oneMax`, `rastrigin`, `knapsackInstance`, `berlin52`, `tourLength` |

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

Wrong: `import { GA } from "genetic"` (no root export), `require("genetic")`
(ESM only), `new Task(...)` (0.3 API, removed).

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

## Editing this repository

If you are changing genetic itself rather than using it, the repository has a
contributor guide for agents at its root. It is not shipped in the package.
