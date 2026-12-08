# genetic

**genetic finds good answers to problems that have far too many possible
answers to check one by one.** You tell it how to score an answer. It starts
from random guesses and improves them round by round until the answer is good
enough.

<p align="center">
  <picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-delivery-dark.svg">
  <img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-delivery.svg" width="400" alt="Four maps of a delivery route through 39 addresses. Round 0: a tangle of crossing lines, 126 km. Round 50: 73.1 km. Round 200: 53.7 km. Final, round 1042: a clean loop, 43 km.">
  </picture>
</p>

A van has to visit 39 addresses and come back. There are about 10<sup>46</sup>
possible routes: a computer checking a billion a second would need billions of
billions of times the age of the universe to try them all. genetic started from
random routes (the best was 126 km) and found a 43 km loop after measuring
208,600 routes, in about a quarter of a second on a laptop.
[See how](./docs/examples.md#plan-a-delivery-round).

New to this? Plain-language [glossary](./docs/glossary.md) ·
[what to read next](./docs/learn.md) · upgrading from 0.3? Read
[MIGRATION.md](./MIGRATION.md).

## How it works

1. Make a crowd of random **candidate answers** (100 in the example below).
2. Give each one a **score**.
3. Keep the better ones. Make new answers by **mixing two good answers** and by
   making a **small random tweak**.
4. Repeat for many **rounds**. The best score climbs.

You need no formula for the best answer, only a way to score any answer. That
is the whole requirement, which is why the same few lines can plan a route,
write a rota or tune a controller. The search does not promise the very best
answer; it finds a good one fast and reports how it got there. If your
problem already has a direct method that gives the exact answer, such as
sorting a list or adding up a bill, use that instead.

This method is called a
[genetic algorithm](./docs/glossary.md#genetic-algorithm), because it borrows
from how living things evolve.

## Try it

You need Node.js 22.18 or later (it runs TypeScript files as they are), or
Bun. Install genetic into a new folder:

```sh
mkdir ga-demo && cd ga-demo
npm init -y
npm install genetic
```

genetic has no dependencies. The files below end in `.mts`, which lets them
use `import` in a folder `npm init` has just made.

Here is a toy problem whose answer you already know, so you can watch the
search find it: 100 on/off switches, and the score is how many are on. There
are 2<sup>100</sup> settings, about 1.3 × 10<sup>30</sup>; at a billion a
second, checking them all would take about 2,900 times the age of the
universe. Save this in the `ga-demo` folder as `quickstart.mts`:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }), // an answer: 100 on/off switches
  fitness: (bits) => BitString.count(bits), // its score: how many are on
  sense: "maximize", // a higher score is better
  populationSize: 100, // candidate answers per round
  seed: 42n, // same seed, same run
});
const out = GA.run(ga, [Stop.target(100), Stop.generations(1_000)], Progress.reporter());
console.log(out.stopReason, out.generation, out.best.fitness);
```

Run it with `node quickstart.mts` or `bun quickstart.mts`. The last line says
why it stopped (the target score was reached), in which round, and the best
score:

```text
target 45 100
```

Above it, in a terminal, `Progress.reporter()` shows the search as it runs.
"% of budget" is how far the run is towards its round limit (1,000 here);
your times will differ:

```console
start | seed 42 | 100 per round | maximize | stops at: best reaches 100, or round 1,000
round 0/1,000 | 0% of budget | 100 scored | best 63 (found this round) | 105,185 scored/s | 2ms, ~951ms left
stopped: target reached | round 45 | 4,555 scored | best 100 (found this round) | 437,858 scored/s | 12ms | seed 42
```

It scored 4,555 settings out of 1.3 × 10<sup>30</sup>. To solve your own
problem, change the two lines that say what an answer is and how to score it.
The report goes to the terminal's error stream (stderr), not to the normal
output (stdout), so `node quickstart.mts > result.txt` saves only your
program's own lines. When stderr itself goes to a file or another program,
the report switches to a machine-readable form, one record per line
([docs/progress.md](./docs/progress.md)).

What the names in the code mean, with their technical terms:

- `GA.makeExn(config)` builds the search ("Exn": it throws an exception on
  a bad setting; `GA.make` returns the error as a value instead).
- `representation`: what an answer looks like, here 100 switches stored as
  0s and 1s ([representation](./docs/glossary.md#representation),
  [bit string](./docs/glossary.md#bit-string)).
- `fitness`: the score ([fitness](./docs/glossary.md#fitness)).
  `sense: "maximize"` says a higher score is better
  ([sense](./docs/glossary.md#sense)).
- `populationSize`: how many candidate answers each round keeps
  ([population](./docs/glossary.md#population)). 100 is a fine start.
- `seed`: the same seed gives the same run on every machine. Leave it out and
  genetic picks one and reports it as `out.seed`
  ([seed](./docs/glossary.md#seed)).
- `[Stop.target(100), Stop.generations(1_000)]`: stop when the score reaches
  100 or after 1,000 rounds, whichever comes first
  ([stop condition](./docs/glossary.md#stop-condition),
  [generation](./docs/glossary.md#generation)). Keep a round limit next to a
  target: if the target is never reached, the limit ends the run.
- `out.best` is the best answer found: `out.best.fitness` is its score, and
  `out.best.genome` the answer itself, here 100 numbers, 0 or 1. Switches
  are numbered from 0: switch `i` is on when `out.best.genome[i] === 1`.
  `BitString.format(out.best.genome)` prints all of them as `0`s and `1`s.
- A rule an answer must never break goes in an optional `violation`
  function, added to the `GA.makeExn({ ... })` settings next to `fitness`:
  return 0 when the answer obeys every rule, and more the worse it breaks
  them. An answer with 0 always beats one above 0, whatever their scores
  ([constraint](./docs/glossary.md#constraint)). For example, to allow at
  most 60 switches on:

  ```ts
  violation: (bits) => Math.max(0, BitString.count(bits) - 60),
  ```

  With that rule a score of 100 is out of reach, so also change the target to
  `Stop.target(60)`; otherwise the run ends at the round limit, and the last
  line starts with `generations`.

  A run can end before it finds any answer that obeys every rule; then
  `out.best` still breaks one. Use the answer only when its violation is 0:

  ```ts
  if (out.best.violation === 0) console.log(BitString.format(out.best.genome));
  else console.log("no answer obeys every rule yet: raise the round limit or populationSize");
  ```

### Tune a few dials

Most real problems are numbers rather than switches: settings of a
simulator, a controller or a model, where you can score any setting but each
score takes time. This program tunes five dials, each between -10 and 10,
and never tries more than 2,000 settings. Save it as `tune.mts` next to
`quickstart.mts`:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

// A stand-in for your own program: five dials in, a quality number out,
// higher is better. Replace it with a call to your simulator or test rig.
function quality(dials: Float64Array): number {
  let miss = 0;
  for (let i = 0; i < dials.length; i++) {
    const off = dials[i]! - (i + 1); // secretly best at 1, 2, 3, 4, 5
    miss += off * off;
  }
  return -miss;
}

const ga = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(5, -10, 10)), // 5 dials, each from -10 to 10
  fitness: quality, // the score of one setting of the dials
  sense: "maximize", // higher quality is better
  populationSize: 40, // settings tried per round
  seed: 3n, // same seed, same run
});
const out = GA.run(ga, [Stop.evaluations(2_000)]); // try at most 2,000 settings
console.log("tried", out.evaluations, "settings");
console.log("best dials", [...out.best.genome].map((x) => x.toFixed(2)).join(" "));
console.log("quality", out.best.fitness.toFixed(4));
```

`node tune.mts` prints:

```text
tried 1990 settings
best dials 1.00 1.94 2.97 3.99 4.93
quality -0.0099
```

`Stop.evaluations(2_000)` is a budget: the run stops before a round that
would take it past 2,000 scored settings, so it ends at 1,990 here (40 in
the first round, then 39 new ones per round, since the best setting so far
is kept without scoring it again). Put your own program in place of
`quality`, keep the dials' ranges realistic, and give the run as many
settings as you can afford. If the result changes a lot from one seed to
another, raise `populationSize` or the budget.

Next: [getting started](./docs/getting-started.md) walks through the
switches program and what it reports.

## What can I solve with this?

Each of these is a runnable program in [`examples/stories/`](https://github.com/dolphin278/genetic/blob/master/examples/stories)
that starts from an everyday problem, counts the possible answers, prints the
search and the result, and ends with problems of the same shape. Add
`--html page.html` to get an interactive page that works offline. Details and
how to run them: [the examples gallery](./docs/examples.md).

### [Plan a delivery round](./docs/examples.md#plan-a-delivery-round)

39 addresses, a 47-digit number of routes. The route shrinks from 126 km to
43 km (the picture at the top). _Also:_ home-visit rounds, warehouse
picking, drill and laser paths.
[`delivery.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/delivery.ts)

### [Pack the car](./docs/examples.md#pack-the-car)

60 things, 400 litres, 1.2 × 10<sup>18</sup> ways to choose. genetic finds the
best possible load, and the program proves it is the best. _Also:_ spending a
fixed budget, filling a release, loading a truck.
[`packing.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/packing.ts)

### [Write a week of shifts](./docs/examples.md#write-a-week-of-shifts)

8 cafe staff, 21 shifts, rules that must hold and wishes that should.
2.5 × 10<sup>30</sup> rotas; every must-rule holds by round 16, and later every
wish is met too. _Also:_ nurse rotas, school timetables, room bookings. For
your own rota, the simplest start is a yes/no per (person, shift) as a
`BitString`, with the must-rules in `violation`. Use the rota only when
`out.best.violation === 0`: above 0, a must-rule still breaks, so raise the
round limit or the population size and run again.
[`shifts.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/shifts.ts)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-shifts-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-shifts.svg" width="400" alt="A week's rota of a cafe as a 7-by-3 grid of names, and a chart of broken must-rules falling from 11 to 0 by round 16.">
</picture>

### [Paint a picture with 50 circles](./docs/examples.md#paint-a-picture-with-50-circles)

Where should 50 see-through circles go to look like a smiley? A 291-digit
number of stacks; 68.8% alike at the start, 95.9% after 3,000 rounds. _Also:_
tiny vector icons, matching a design or a lighting plan.
[`picture-from-shapes.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/picture-from-shapes.ts)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-picture-from-shapes-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-picture-from-shapes.svg" width="408" alt="A grey smiley, then the best stack of 50 see-through circles at rounds 0, 100, 1,000 and 3,000: random blobs turn into the smiley.">
</picture>

### [Balance a pole on a cart](./docs/examples.md#balance-a-pole-on-a-cart)

A 25-dial controller learns from a score alone, no physics formula:
3.8 × 10<sup>57</sup> settings, score 3.9 to 78.2 out of 80 in 100 rounds.
_Also:_ thermostats, game bots, robots in a simulator.
[`balance-a-pole.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/balance-a-pole.ts)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-balance-a-pole-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-balance-a-pole.svg" width="416" alt="A cart on a track with a pole on a hinge; the best score per round climbing from 3.9 to 78.2 out of 80; and the pole's lean over 20 seconds: the first brain's pole falls within a third of a second, the final brain's stays near upright and recovers from a gust at 10 seconds.">
</picture>

### [Read a wobbling scale early](./docs/examples.md#read-a-wobbling-scale-early)

From 3 seconds of noisy readings, find the 5 numbers of the needle's swing:
it predicts 72.1 kg against a true 72.4 (the plain average says 71). _Also:_
growth curves, sensor calibration, fitting any model you can score.
[`guess-the-formula.ts`](https://github.com/dolphin278/genetic/blob/master/examples/stories/guess-the-formula.ts)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-guess-the-formula-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-guess-the-formula.svg" width="400" alt="Noisy scale readings over 3 seconds with three junk points low down, the fitted curve through them, and its dashed forecast settling at 72.1 kg.">
</picture>

### Your own problem

[Make it yours](./docs/examples.md#make-it-yours) is a short program,
seating 40 wedding guests at 5 tables of 8, with the three parts to change
marked: what an answer is, how to score it, and when to stop.
[`seating.ts`](https://github.com/dolphin278/genetic/blob/master/examples/seating.ts)

Each story uses one fixed seed, so it prints the same thing every time; other
seeds give other results, and the gallery gives the range over 10 seeds.

---

# Reference

The rest of this page is for programmers and uses the technical terms; each is
defined in the [glossary](./docs/glossary.md).

## Requirements

One ES module build that loads with `import` or `require`
(`require("genetic/GA")`: Node.js 22.12 or later and Bun load ES modules
with `require`). TypeScript types included (TypeScript 5.4 or later), zero
runtime dependencies. Node.js 22.12 or later (22.18 or later to run `.ts`
files directly), or Bun 1.4.4 or later.

`import` syntax in a file Node treats as CommonJS fails with "Cannot use
import statement outside a module". npm 11's `npm init` writes
`"type": "commonjs"`, so in a new folder either name the file `.mjs`/`.mts`,
run `npm pkg set type=module`, or load genetic with `require`.

TypeScript in a `"type": "commonjs"` project gets CommonJS declarations
(`.d.cts`) under `"module"` `commonjs` (`moduleResolution` `node10`),
`node16` or `nodenext`; an ES module project gets the ES ones under
`node16`, `nodenext` or `bundler`. Keep one format per program for genetic's
types: a GA handle created in a `.cts` file and passed to an `.mts` file is
a different type to the compiler ([docs/runtimes.md](./docs/runtimes.md#commonjs)).
Either way you need `@types/node` or the `dom` lib, which declare the
`AbortSignal` type the API uses.

Unions in outputs (`StopReason`, error `code`s, JSON Lines record types) may
gain members in minor releases; give a `switch` over them a default branch.

> **Upgrading from 0.3.x?** 1.0 is a new library under the old name: no
> `Task`, no callbacks, no events. Read [MIGRATION.md](./MIGRATION.md).

`sense` and `populationSize` are required: genetic never guesses whether
bigger is better or how many solutions to keep. A larger population explores
more per generation and costs more per generation.

## Four ways to drive it

`GA.make` (config with `fitness`) builds an engine for `run` and `steps`;
`GA.makeAsync` (config with `evaluate`) one for `runAsync`; `GA.makeManual`
(neither) one you drive only with ask/tell, which also works on the other two.
A wrong pairing, or a `make` config without `fitness`, is a compile error.
`run`, `steps` and ask/tell give the same outcome for the same seed
([`examples/three-styles.ts`](https://github.com/dolphin278/genetic/blob/master/examples/three-styles.ts) checks this).

| style    | call                                                 | use it when                                         |
| -------- | ---------------------------------------------------- | --------------------------------------------------- |
| run      | `GA.run(ga, until, { onStep })`                      | fitness is a plain synchronous function             |
| steps    | `for (const step of GA.steps(ga, until))`            | you want to log, plot or stop from your own loop    |
| ask/tell | `GA.ask(ga)`, fill `GA.fitnessBuffer(ga)`, `GA.tell` | fitness runs elsewhere (a queue, a server)          |
| async    | `GA.runAsync(ga, until, { signal })`                 | fitness does I/O ([docs/async.md](./docs/async.md)) |

`Progress.reporter()` plugs into `run` and `runAsync` as the options argument,
or as `{ ...Progress.reporter(), signal }`; `GA.hooks(a, b)` combines it with
your own hooks
([docs/progress.md](./docs/progress.md)).

## Runtimes

Every example has a committed `.out` file, and CI compares each target's
output with it byte for byte. The status below comes from
[`scripts/smoke/README.md`](https://github.com/dolphin278/genetic/blob/master/scripts/smoke/README.md).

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
the same, but it runs about 15x slower than on Node
([docs/runtimes.md](./docs/runtimes.md#scriptc) has the numbers).

## Examples

The story examples above are in [docs/examples.md](./docs/examples.md). These
show one feature each:

| file                                                                                                        | shows                                                                 |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [`quickstart.ts`](https://github.com/dolphin278/genetic/blob/master/examples/quickstart.ts)                 | the program above                                                     |
| [`progress.ts`](https://github.com/dolphin278/genetic/blob/master/examples/progress.ts)                     | the progress report for people and as JSON Lines, with a fake clock   |
| [`three-styles.ts`](https://github.com/dolphin278/genetic/blob/master/examples/three-styles.ts)             | run, steps and ask/tell reach one outcome                             |
| [`rastrigin.ts`](https://github.com/dolphin278/genetic/blob/master/examples/rastrigin.ts)                   | real vectors: SBX crossover, polynomial mutation, `RealVector.box`    |
| [`cmaes.ts`](https://github.com/dolphin278/genetic/blob/master/examples/cmaes.ts)                           | CMA-ES: a curved valley, ask/tell until converged, async, retries     |
| [`tsp-berlin52.ts`](https://github.com/dolphin278/genetic/blob/master/examples/tsp-berlin52.ts)             | travelling salesman on TSPLIB berlin52, gap to the optimum 7542       |
| [`knapsack.ts`](https://github.com/dolphin278/genetic/blob/master/examples/knapsack.ts)                     | a capacity limit as `violation`; feasible solutions rank first        |
| [`custom-genome.ts`](https://github.com/dolphin278/genetic/blob/master/examples/custom-genome.ts)           | your own genome type (an array of characters), `Representation.check` |
| [`async-fitness.ts`](https://github.com/dolphin278/genetic/blob/master/examples/async-fitness.ts)           | `runAsync`, 8 evaluations in flight, stopped by an `AbortSignal`      |
| [`trade-off.ts`](https://github.com/dolphin278/genetic/blob/master/examples/trade-off.ts)                   | two goals at once: the best trade-offs of a tin can                   |
| [`trade-off-knapsack.ts`](https://github.com/dolphin278/genetic/blob/master/examples/trade-off-knapsack.ts) | two goals with a weight limit, progress, all three styles             |
| [`legacy-0.3-port.ts`](https://github.com/dolphin278/genetic/blob/master/examples/legacy-0.3-port.ts)       | the 0.3 demo ported; the input that crashed 0.3 now finishes          |

## What's inside

Import a module subpath. There is no root export.

| module                   | what it gives you                                                 |
| ------------------------ | ----------------------------------------------------------------- |
| `genetic/GA`             | the engine: `make`, `makeAsync`, `makeManual`, `run`, `runAsync`  |
| `genetic/CMAES`          | CMA-ES for real vectors in a box, run by the same drivers         |
| `genetic/NSGA2`          | several goals at once: the set of best trade-offs (NSGA-II)       |
| `genetic/Progress`       | a live report: round, best so far, stall, speed, ETA, stop reason |
| `genetic/BitString`      | `Uint8Array` genomes: bit flip; uniform, one- and two-point       |
| `genetic/RealVector`     | `Float64Array` genomes in a box: SBX, blend, Gaussian, polynomial |
| `genetic/Permutation`    | `Int32Array` orderings: OX, PMX, CX; inversion, swap, insert      |
| `genetic/Representation` | the interface for your own genome type, and a contract checker    |
| `genetic/Selection`      | tournament (default), truncation, linear rank, roulette           |
| `genetic/Stop`           | generations, evaluations, target, stagnation, time                |
| `genetic/Async`          | `limit`, `limitMany`: async fitness with bounded concurrency      |
| `genetic/Problems`       | test problems: OneMax, Rastrigin, knapsack, berlin52 and more     |
| `genetic/Random`         | the seeded random streams every operator draws from               |
| `genetic/Result`         | `[true, value]` or `[false, error]` results, and `ConfigError`    |

Guides: [getting started](./docs/getting-started.md),
[examples](./docs/examples.md), [glossary](./docs/glossary.md),
[concepts](./docs/concepts.md),
[representations](./docs/representations.md),
[progress](./docs/progress.md), [several goals](./docs/multi-objective.md),
[determinism](./docs/determinism.md),
[runtimes](./docs/runtimes.md), [async](./docs/async.md),
[performance](./docs/performance.md), [benchmarks](./docs/benchmarks.md),
[learn more](./docs/learn.md).

## Benchmarks

<!-- bench:begin: generated by bench/report.ts; do not edit by hand -->

From one run of `bench/driver.ts` on `apple-m1-pro` (2026-12-07, `dd7bfa3`), medians of 10 rounds. Each change is the median per-round paired change with a ≥95% interval; [docs/benchmarks.md](./docs/benchmarks.md) has every table, the A/A thresholds and the command to rerun it.

- **Engine cost** (selection, bookkeeping, operator calls, no real fitness): 0.206–0.345 µs per population member per generation across runtimes and configs (scriptc-pkg aside). Bun against Node on `tiny N=100 generational`: −0.9% [−1.8%, +0.2%] inconclusive.
- **OneMax, 1000 bits, default operators** (N=100, generational): 10.28 µs per member per generation on Node, 5.64 µs on Bun (−45.1% [−45.3%, −44.9%]), 14.59 µs as a scriptc native binary built from genetic's TypeScript sources. A scriptc binary built against the installed npm package takes 155.9 µs, 15.2× Node's median (paired change +1416.4% [+1414.9%, +1419.4%]): use Node or Bun for a program that imports the package.
- **Startup** (load, one generation, print): Node 150.4 ms, Bun 19.76 ms, scriptc 6.28 ms.
- **Against other npm GA libraries** at 50,000 fitness calls of OneMax (1000 bits); equal fitness calls are not equal work. genetic breeds 0.998 children per evaluation and reaches 1000 in every round (the optimum is 1000). `ga-island` breeds 0.271 per evaluation: −60.4% [−60.7%, −59.9%] time per evaluation against genetic, but +46.2% [+44.9%, +48.0%] per child bred; it ends at 943–964. `geneticalgorithm` (0.281 per evaluation): −20.9% [−21.2%, −20.2%] per evaluation, +182.1% [+180.2%, +183.2%] per child; ends at 852–891. `genetic-js`: +238.6% [+237.4%, +239.9%] per child. `genetic@0.3.1` (+188.3% [+187.8%, +190.3%] per child) ends at 567–587, against 566–573 for 50,000 random genomes. It does evolve, weakly: its selection is proportional to the raw score, and every OneMax genome scores about 500, so the best is barely likelier to breed than the worst; with no elitism, good genomes are also lost. Offset the score towards 0 (e.g. ones − 450) and it climbs. Every "ends at" is the best genome scored within the 50,000 calls.

<!-- bench:end -->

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
- **Not a black box.** `Progress.reporter()` shows a long run's round, best so
  far, when it last improved, speed and time left, and why it stopped.

## License

[Apache-2.0](./LICENSE)
