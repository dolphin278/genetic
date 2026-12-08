# Migrating from genetic 0.3.x to 1.0

1.0 is a rewrite. Only the package name stays the same: `Task`, the callbacks
and the events are gone, and no shim is provided (see the end of this file).
Most of a port is your existing operators with the callbacks removed.

Already on 1.0? Only [section 12](#12-from-10-to-11) applies.

Seeds and options from 0.3 will **not** reproduce 0.3 numbers. 0.3 used
`Math.random` and had selection bugs; 1.0 is seeded and fixes them.

## 1. Install and runtime

|               | 0.3.1                          | 1.0                                                                      |
| ------------- | ------------------------------ | ------------------------------------------------------------------------ |
| module format | CommonJS, `require("genetic")` | ES module, `import * as GA from "genetic/GA"` or `require("genetic/GA")` |
| entry point   | root `Task` export             | no root export; one subpath per module                                   |
| Node.js       | `engines: ^0.6.8`              | 22.12 or later; Bun 1.4.4 or later                                       |
| types         | none                           | `.d.ts` shipped (`.d.cts` for CommonJS)                                  |
| dependencies  | `async ~0.1`                   | none                                                                     |
| native build  | —                              | scriptc, `bun build --compile`                                           |

If your project is CommonJS, `require("genetic/GA")` works: Node.js 22.12 or
later and Bun load ES modules with `require`, and TypeScript reads the
CommonJS declarations (`.d.cts`) for it
([docs/runtimes.md](./docs/runtimes.md#commonjs)). `await import("genetic/GA")`
works too. `require("genetic")` does not: there is no root export.

## 2. Entry point

```js
// 0.3
const { Task } = require("genetic");
const t = new Task(options);
t.on("statistics", (stats) => console.log(stats));
t.run((stats) => console.log("results", stats));
```

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  // 0.3's { a, b, c } in [0, 1) as a 3-number vector; section 9 keeps your own genome type.
  representation: RealVector.makeExn(RealVector.box(3, 0, 1)),
  fitness: (x) => x[0]! * x[0]! + x[1]! + x[2]!,
  sense: "maximize",
  populationSize: 500,
});
const out = GA.run(ga, [Stop.generations(100)], {
  onStep: (step) => console.log(String(step.generation), String(step.best.fitness)),
});
console.log("results", String(out.best.fitness), String(out.seed));
```

`GA.run` is synchronous and returns the result. There is no callback and no
`setImmediate` between generations. For fitness that does I/O, build the
engine with `GA.makeAsync` and drive it with `GA.runAsync` (section 6).

## 3. Your five functions

Operators now **return** their result and receive a seeded `rng` to draw from.
They live in a `Representation` record; `fitness` lives in the config.

| 0.3                                      | 1.0                                                   | what changes                                                                        |
| ---------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `getRandomSolution(cb)` → `cb(solution)` | `create(rng)` returns the genome                      | draw from `rng` with `genetic/Random`, not `Math.random`                            |
| `fitness(solution, cb)` → `cb(number)`   | `fitness(genome)` returns a number                    | any sign is allowed; NaN or ±Infinity is an error by default. Async: `GA.makeAsync` |
| `mutate(solution, cb)` → `cb(mutated)`   | `mutate(child, rng)` returns the genome               | may change `child` in place and return it; the engine owns `child`                  |
| `crossover(p1, p2, cb)` → `cb(child)`    | `crossover(a, b, rng, reuse)` returns a **new** child | must not change or return `a` or `b`; may write into `reuse`                        |
| `stopCriteria()` with `this.generation`  | `until: Stop[]` argument to `run`                     | see section 4                                                                       |
| —                                        | `clone(src, reuse)` returns a copy                    | new and required: the engine copies elites and best-ever solutions                  |

If your genome is a list of bits, numbers in bounds or an ordering, you may not
need operators at all: `genetic/BitString`, `genetic/RealVector` and
`genetic/Permutation` provide them.

## 4. Stop conditions

`stopCriteria` ran with `this` bound to the `Task` and read its internals.
1.0 takes a list of conditions; the run stops when any one fires, and
`Outcome.stopReason` names it.

| 0.3 `stopCriteria` body                      | 1.0                                                   |
| -------------------------------------------- | ----------------------------------------------------- |
| `return this.generation == 100`              | `Stop.generations(100)`                               |
| `return this.statistics.maxScore >= 3`       | `Stop.target(3)`                                      |
| no progress for N generations (hand-written) | `Stop.stagnation(N)` or `Stop.stagnation(N, epsilon)` |
| wall-clock limit (hand-written)              | `Stop.time(ms)`                                       |
| fitness-call budget (hand-written)           | `Stop.evaluations(n)`                                 |
| any other condition                          | `onStep: (step) => (done(step) ? "stop" : undefined)` |

## 5. Options

| 0.3 option                                                  | 1.0 config field                   | change                                                                                                          |
| ----------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `popSize` (default 10)                                      | `populationSize`                   | **required**, integer >= 2                                                                                      |
| `mutateProbability` (unset = never)                         | `mutationRate`                     | default 1: every child goes through `mutate`, and your `mutate` decides how much to change                      |
| `crossoverProbability` (unset = never pick a second parent) | `crossoverRate`                    | default 0.9. It now gates crossover: otherwise the child is a clone of one parent. In 0.3, crossover always ran |
| `minimize: false` / `true`                                  | `sense: "maximize"` / `"minimize"` | **required**                                                                                                    |
| —                                                           | `seed`                             | new; a `bigint`. Default: drawn from `crypto`, reported in `Outcome.seed`                                       |
| —                                                           | `elitism`                          | new; default 1 (the best solution always survives). 0.3 had none                                                |
| —                                                           | `selection`                        | new; default `Selection.tournament(2)`. 0.3 used roulette                                                       |
| —                                                           | `violation`                        | new; constraint handling (feasible solutions rank first)                                                        |

An unset probability no longer switches an operator off silently.

## 6. Async fitness

0.3 fitness took a callback. In 1.0 `fitness` is synchronous, and fitness
that does I/O goes into `GA.makeAsync` as `evaluate`, driven by `GA.runAsync`:

<!-- @run -->

```ts
import * as Async from "genetic/Async";
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

// Stands in for your I/O. In real code pass `signal` on to fetch() or your client.
async function score(x: Float64Array, signal: AbortSignal): Promise<number> {
  await new Promise((resolve) => setTimeout(resolve, 1));
  signal.throwIfAborted();
  return x[0]! * x[0]! + x[1]! + x[2]!;
}

const ga = GA.makeAsyncExn({
  representation: RealVector.makeExn(RealVector.box(3, 0, 1)),
  evaluate: Async.limit(score, 8),
  sense: "maximize",
  populationSize: 50,
});
const out = await GA.runAsync(ga, [Stop.generations(20)]);
console.log(String(out.best.fitness));
```

## 7. Statistics

0.3 passed `{ minScore, maxScore, min, max, avg }` to the `run` callback and
the `statistics` event. 1.0 gives a `Step` after every generation and an
`Outcome` at the end. "Best" always follows `sense`, under either sense.

| 0.3 field                                 | 1.0                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `maxScore` (maximising)                   | `step.best.fitness` for this generation, `step.bestEver.fitness` for the whole run                                              |
| `minScore` (maximising)                   | `step.worst`                                                                                                                    |
| `avg`                                     | `step.mean` (over valid members); also `step.stdev`                                                                             |
| `max` (a JSON clone of the best solution) | `step.best.genome` (engine-owned: clone it to keep it) or `step.bestEver.genome`                                                |
| `min`                                     | `GA.population(ga)` is sorted best-first; take its last entry                                                                   |
| final stats in `run(cb)`                  | `GA.run` returns `Outcome`: `best` (fitness, violation, genome), `stopReason`, `generation`, `evaluations`, `elapsedMs`, `seed` |

`Outcome.best` is the best solution ever seen, including the last generation.
In 0.3 the final stats came from the generation before last, and the best
solution could be lost.

## 8. Events

`Task` was an `EventEmitter`, and every `Task` shared one listener table (two
tasks fired each other's handlers). 1.0 has no events. `GA.run` and `GA.runAsync` take hooks instead (`onStart`,
`onStep`, `onEnd`, `onError`); `Progress.reporter()` is a ready-made set that
prints a live report.

| 0.3 event (payload)                                         | 1.0                                                                                                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run start`                                                 | your code, before `GA.run`, or the `onStart(start)` hook of `GA.run`/`GA.runAsync`                                                                                                         |
| `init start`, `init end` (population)                       | `GA.make` creates the population; the first `Step` (generation 0) reports it evaluated                                                                                                     |
| `loop start`                                                | the first `Step`                                                                                                                                                                           |
| `iteration start` (generation), `iteration end`             | each `Step`: `onStep` in `run`, or each value from `GA.steps`; `step.generation`                                                                                                           |
| `calcFitness start`, `calcFitness end` (population)         | ask/tell: you evaluate between `GA.ask` and `GA.tell`                                                                                                                                      |
| `parent selection start`, `parent selection end` (parents)  | internal, not exposed                                                                                                                                                                      |
| `reproduction start`, `reproduction end` (children)         | `GA.ask` returns the new children                                                                                                                                                          |
| `find sum`, `find sum end` (sum)                            | dropped; roulette no longer sums raw fitness                                                                                                                                               |
| `statistics` (stats)                                        | `onStep(step)` or `GA.steps`                                                                                                                                                               |
| `child forming start`, `child forming end` (children)       | dropped; `GA.ask` returns the children                                                                                                                                                     |
| `crossover`, `mutate`                                       | dropped; wrap your operator to count calls                                                                                                                                                 |
| `child selection start`, `child selection end` (population) | `GA.population(ga)` after each step                                                                                                                                                        |
| `loop end`, `run finished` (stats)                          | `GA.run` returns the `Outcome`; the `onEnd(outcome)` hook sees it first                                                                                                                    |
| `error` (err)                                               | exceptions: an exception thrown by your function propagates unchanged out of `run`, after the `onError(error)` hook; a bad config is a `RangeError` from `makeExn` or an `Err` from `make` |
| `normalize start`, `normalize end`                          | never emitted by 0.3; nothing to port                                                                                                                                                      |

Reading `t.population`, `t.parents` or `t.children`: use `GA.population(ga)`
and the batch from `GA.ask(ga)`. `parents` is not exposed.

## 9. Solutions are yours

0.3 wrote a `score` field onto every solution and copied solutions with
`JSON.parse(JSON.stringify(...))`, so `Date`, `Map`, typed arrays, class
instances and `NaN` were mangled. 1.0 never reads or writes your genome: it
only calls your operators. Any type works, and `score` is no longer reserved.

Here is the 0.3 demo (`test/mytest.js`, maximise `a² + b + c` over
`[0, 1)³`) as a 1.0 representation. It runs as is:

<!-- @run -->

```ts
import * as Random from "genetic/Random";
import * as Representation from "genetic/Representation";

interface Abc {
  a: number;
  b: number;
  c: number;
}

const rep: Representation.Representation<Abc> = {
  create: (rng) => ({ a: Random.float(rng), b: Random.float(rng), c: Random.float(rng) }),
  clone: (src, reuse) => {
    const out = reuse ?? { a: 0, b: 0, c: 0 };
    out.a = src.a;
    out.b = src.b;
    out.c = src.c;
    return out;
  },
  // A new child: take each field from either parent with probability 1/2.
  crossover: (p1, p2, rng, reuse) => {
    const child = reuse ?? { a: 0, b: 0, c: 0 };
    child.a = Random.chance(rng, 0.5) ? p1.a : p2.a;
    child.b = Random.chance(rng, 0.5) ? p1.b : p2.b;
    child.c = Random.chance(rng, 0.5) ? p1.c : p2.c;
    return child;
  },
  // In place is fine: the engine owns `s`.
  mutate: (s, rng) => {
    if (Random.chance(rng, 0.3)) s.a = Random.float(rng);
    if (Random.chance(rng, 0.3)) s.b = Random.float(rng);
    if (Random.chance(rng, 0.3)) s.c = Random.float(rng);
    return s;
  },
};

const same = (x: Abc, y: Abc): boolean => x.a === y.a && x.b === y.b && x.c === y.c;
const verdict = Representation.check(rep, same, 1n);
if (!verdict[0]) throw new Error(`contract broken: ${verdict[1].code} in ${verdict[1].operator}`);
console.log("representation ok");
```

Run it with `fitness: (s) => s.a * s.a + s.b + s.c`, `sense: "maximize"` and
`populationSize: 500` as in section 2. The 0.3 demo also set
`mutateProbability: 0.1` and `crossoverProbability: 0.3`; their closest 1.0
values are `mutationRate: 0.1` and `crossoverRate: 0.3`, but the meaning of
the crossover rate changed (section 5), so start from the defaults.

The same problem with no custom code, using the real-vector preset:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(3, 0, 1)),
  fitness: (x) => x[0]! * x[0]! + x[1]! + x[2]!,
  sense: "maximize",
  populationSize: 500,
  seed: 1n,
});
console.log(String(GA.run(ga, [Stop.generations(1000)]).best.fitness));
```

`examples/legacy-0.3-port.ts` in the repository runs both.

## 10. Behaviour changes that change results

- **Minimising and negative fitness no longer crash.** 0.3 threw
  `TypeError: Cannot read property 'score' of undefined` from roulette
  selection ([#10](https://github.com/dolphin278/genetic/issues/10)).
  1.0 ranks a canonical score, so any finite fitness works under either sense
  (the snippet below).
- **Elitism 1 by default.** The best solution survives each generation.
- **Tournament selection by default** instead of roulette. Roulette is still
  available as `Selection.roulette()`, and is safe for any sign.
- **Crossover rate gates crossover** (section 5).
- **The result includes the last generation**, and `Outcome.best` is the best
  ever, not the best of the final population.
- **Seeded.** The same seed and config give the same run on Node, Bun and
  native builds. 0.3 numbers cannot be reproduced.
- **Errors are values or exceptions, not events.** A config mistake is caught
  by `make` before the run starts.

A run of the kind that crashed 0.3 (minimising, negative fitness):

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(2, -10, 10)),
  fitness: (x) => x[0]! - x[1]! - 100, // mostly negative
  sense: "minimize",
  populationSize: 50,
  seed: 10n,
});
console.log(GA.run(ga, [Stop.generations(200)]).stopReason); // "generations"
```

## 11. Why there is no compatibility shim

A `Task` wrapper over 1.0 would keep the 0.3 interface but not its behaviour:
different selection, elitism, crossover gating and final stats, so its numbers
would match neither version. It would also keep the parts that caused bugs
(shared listeners, `this`-bound stop criteria, JSON-cloned solutions), and the
callback style cannot be compiled by scriptc. Porting the five functions is
shorter than learning a shim's differences. If you need 0.3 unchanged, pin it:
`npm install genetic@0.3.1`.

## 12. From 1.0 to 1.1

Seeded `GA` runs compute the same results, and no function changed its
signature. One type is wider: `Stop.StopReason` gained `"converged"`, which only
a `genetic/CMAES` run ends with. A `switch` that lists every reason and ends in
a `never` check no longer compiles until you add that case:

```ts
import type { StopReason } from "genetic/Stop";

function reached(reason: StopReason): boolean {
  switch (reason) {
    case "target":
      return true;
    case "generations":
    case "evaluations":
    case "stagnation":
    case "time":
    case "hook":
    case "aborted":
    case "converged": // new in 1.1
      return false;
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}
console.log(String(reached("target")));
```
