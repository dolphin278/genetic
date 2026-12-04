# Getting started

Your first hour with genetic: one problem solved three ways, and how to read
what the engine reports. Concepts behind the words used here are in
[concepts.md](./concepts.md).

## The problem

OneMax: find the bit string of length 100 with the most ones. The answer is
obvious (all ones), which makes it a good first test: you can see the engine
get there.

```sh
npm pkg set type=module   # in a fresh `npm init -y` project: genetic is ESM only
npm install genetic
```

## 1. `run`: one call

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const out = GA.run(ga, [Stop.target(100), Stop.generations(1_000)], {
  onStep: (step) => {
    if (step.generation % 10 === 0) console.log(String(step.generation), String(step.best.fitness));
  },
});
console.log(out.stopReason, String(out.generation), String(out.best.fitness));
```

```text
0 64
10 80
20 91
30 97
target 36 100
```

- `representation` says what a solution is and how to create, copy, combine
  and mutate one. Here: 100 bits, the default bit-flip mutation (each bit with
  probability 1/100) and uniform crossover.
- `fitness` scores a solution. `sense: "maximize"` says higher is better.
- `until` is a list of stop conditions; the run ends when any fires. Here: the
  target 100 is reached, or 1 000 generations pass.
- `onStep` is called after every generation. Return `false` from it to stop
  early (`stopReason` is then `"hook"`).

## 2. `steps`: your own loop

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const it = GA.steps(ga, [Stop.target(100), Stop.generations(1_000)]);
let r = it.next();
while (!r.done) {
  const step = r.value;
  if (step.improved)
    console.log("new best", String(step.bestEver.fitness), "at", String(step.generation));
  r = it.next();
}
console.log(r.value.stopReason); // the generator's return value is the Outcome
```

It prints each improvement (`new best 64 at 0`, `new best 65 at 2`, …) and
ends with `new best 100 at 36` and `target`: generation 36, as in section 1.

`for (const step of GA.steps(ga, until))` also works; use `next()` as above
when you want the final `Outcome`.

## 3. ask/tell: you evaluate

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  sense: "maximize", // no `fitness`: you supply the values
  populationSize: 100,
  seed: 42n,
});
for (let g = 0; g < 1_000; g++) {
  const batch = GA.ask(ga); // genomes to evaluate
  const fit = GA.fitnessBuffer(ga); // same length as batch
  for (let i = 0; i < batch.length; i++) fit[i] = BitString.count(batch[i]!);
  const r = GA.tell(ga, fit);
  if (!r[0]) throw new Error(r[1]); // "length-mismatch", "non-finite", ...
  if (r[1].bestEver.fitness === 100) {
    console.log("optimum at generation", String(r[1].generation));
    break;
  }
}
```

```text
optimum at generation 36
```

The first `ask` returns the whole initial population; later ones return only
the new children (`populationSize - elitism` of them, or `populationSize`
with `replacement: "plus"`). `ask` is idempotent until you
`tell`. Stop conditions do not apply here: you decide when to stop.

With the same seed the three styles reach the same outcome, because the
engine draws no random numbers while fitness is evaluated.

## Reading a `Step`

| field                    | meaning                                                                   |
| ------------------------ | ------------------------------------------------------------------------- |
| `generation`             | 0 after the initial population is evaluated, then 1, 2, …                 |
| `evaluations`            | fitness values told so far                                                |
| `elapsedMs`              | time since `make`, by the config `clock`                                  |
| `best`                   | best member of the current population; its genome is **engine-owned**     |
| `bestEver`               | best seen in the whole run; its genome is a private copy, safe to keep    |
| `improved`               | `bestEver` changed in this step                                           |
| `mean`, `stdev`, `worst` | over valid members (feasible, finite fitness), in your sense; NaN if none |
| `feasible`               | members with `violation` 0                                                |
| `invalid`                | members with non-finite fitness (only with `nonFinite: "worst"`)          |

"Best" follows `sense`: the largest fitness when maximising, the smallest when
minimising. A feasible member always beats an infeasible one.

## Reading an `Outcome`

`run`, the return value of `steps` and `runAsync` give an `Outcome`:
`best` (`genome`, `fitness`, `violation`; the genome is yours), `stopReason`
(`"generations"`, `"evaluations"`, `"target"`, `"stagnation"`, `"time"`,
`"hook"` or `"aborted"`), `generation`, `evaluations`, `elapsedMs` and `seed`.

Store `seed` with your result. Running the same config with that seed
reproduces the run exactly ([determinism.md](./determinism.md)).

## When something is wrong

- A bad config: `makeExn` throws `RangeError` with a message naming the field
  and the value, and `cause` holding a `ConfigError` (`code`, `path`,
  `message`). `GA.make` returns it as `[false, error]` instead.
- Fitness returned NaN or ±Infinity: `run` throws `RangeError` naming the
  generation and batch index. Set `nonFinite: "worst"` to rank such members
  last instead.
- Your fitness or operator threw: the error reaches you unchanged, and the
  engine is left as it was before that generation.

Next: choose a genome type in [representations.md](./representations.md).
