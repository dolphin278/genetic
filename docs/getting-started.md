# Getting started

Your first hour with genetic: solve a small problem, watch the search work,
read what it reports, and meet the three ways to drive it. The page starts in
plain words; each technical term appears after the idea it names, linked to
the [glossary](./glossary.md).

## The idea in one minute

genetic searches for a good answer when there are too many possible answers to
check one by one. It needs two things from you: what a **candidate answer**
looks like, and how to **score** one. Then it repeats one round over and over:

1. Score every candidate answer it holds.
2. Pick the better ones to be parents.
3. Make new answers by **mixing two good answers** and making a **small random
   tweak**.
4. The new answers replace the old ones (by default the single best answer is
   kept as it is), and the next **round** begins.

Over many rounds the best score climbs. The technical names, which the API
uses: a candidate answer is a [genome](./glossary.md#genome), the score is its
[fitness](./glossary.md#fitness), the answers held at once are the
[population](./glossary.md#population), picking parents is
[selection](./glossary.md#selection), mixing is
[crossover](./glossary.md#crossover), the tweak is
[mutation](./glossary.md#mutation), keeping the best is
[elitism](./glossary.md#elitism), and a round is a
[generation](./glossary.md#generation). The whole method is a
[genetic algorithm](./glossary.md#genetic-algorithm).

## The problem

100 on/off switches; the score is how many are on. You know the best answer
(all on), which makes it a good first test: you can watch the search get
there. It still has 2<sup>100</sup>, about 1.3 × 10<sup>30</sup>, possible
settings, far too many to try. (In the literature this toy problem is called
[OneMax](./glossary.md#benchmark-problem).)

**Set up a folder.** 1.0 is not on npm yet: today `npm install genetic`
installs 0.3.1, an older library whose API is different. Until 1.0 ships,
follow the [README's "Try it"](../README.md#try-it): it builds 1.0 from the
`v1-rewrite` branch and installs it into a new `ga-demo` folder. Once 1.0 is
on npm, an empty folder needs one line:

```sh
npm init -y && npm pkg set type=module && npm install genetic
```

(`type=module` lets the `.ts` files in this folder use `import`; without it
Node reads them as CommonJS and stops with "Cannot use import statement
outside a module". Naming a file `.mts` works too, and so does `require`:
[runtimes.md](./runtimes.md#commonjs).)

**Run a snippet.** Save each program below in that folder as `run.ts` and run
it with `node run.ts` (Node.js 22.18 or later runs TypeScript files as they
are) or `bun run.ts`. A `!` after a value, as in `batch[i]!`, is TypeScript
for "this is never undefined", so keep the `.ts` ending.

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

It prints the round and the best score every 10 rounds, then why it stopped,
the last round and the best score:

```text
0 63
10 79
20 91
30 98
40 99
target 45 100
```

- `GA.makeExn(config)` builds the search. "Exn" means it throws an
  exception on a bad setting; `GA.make` returns the error as a value instead
  (see [When something is wrong](#when-something-is-wrong)).
- `representation` says what an answer is and how to make, copy, mix and
  tweak one ([representation](./glossary.md#representation)). Here: 100
  switches stored as 0s and 1s (a [bit string](./glossary.md#bit-string)).
  The tweak flips each switch with a chance of 1 in 100, and mixing takes each
  switch from one parent or the other at random.
- `fitness` scores an answer. `sense: "maximize"` says higher is better
  ([sense](./glossary.md#sense)).
- `populationSize` is how many answers are held each round. It and `sense`
  are required; genetic does not guess them. 100 is a fine start; more
  explores more per round and costs more per round.
- `seed` makes the run repeatable: the same seed gives the same run on every
  machine ([seed](./glossary.md#seed)).
- The list in the second argument says when to stop (the docs call it
  `until`); the run ends when any item fires. Here: the score 100 is
  reached, or round 1,000 is done (round 0 scores the random start, so that
  is 1,000 rounds of breeding)
  ([stop condition](./glossary.md#stop-condition)).
- `onStep` is called after every round. Return `"stop"` from it to stop early
  (`stopReason` is then `"hook"`).
- `out.best` is the best answer: `out.best.fitness` its score and
  `out.best.genome` the answer, a `Uint8Array` of 0s and 1s. Switches are
  numbered from 0: switch `i` is on when `out.best.genome[i] === 1`.

### A rule that must hold

Add a `violation` function next to `fitness` for rules an answer must never
break. It returns 0 when the answer obeys them, and more the worse it breaks
them; an answer with 0 always ranks above one that breaks a rule
([constraint](./glossary.md#constraint)). At most 60 switches on:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits),
  violation: (bits) => Math.max(0, BitString.count(bits) - 60), // 0 = rule holds
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const out = GA.run(ga, [Stop.target(60), Stop.generations(1_000)]);
const on: number[] = [];
for (let i = 0; i < 100; i++) if (out.best.genome[i] === 1) on.push(i);
console.log(String(out.best.fitness), String(out.best.violation), String(on.length));
```

It prints the best score, its violation and how many switches are on:

```text
60 0 60
```

`Stop.target` fires only on an answer whose `violation` is 0, so this stops
at a best score of 60 with the rule kept.

## Watch it run

For a search that takes minutes, pass `Progress.reporter()` as the third
argument instead. It reports the round, how many answers were scored, the
best score and when it last improved, the gain over the last 10 rounds, the
speed and the time left, and at the end why the search stopped. This version
prints every 10 rounds to the normal output (stdout) and leaves out the
clock, so its output is the same every time. "% of budget" is how far the
run is towards its round limit:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 100 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 100,
  seed: 42n,
});
const progress = Progress.reporter({
  format: "text",
  write: (line) => process.stdout.write(line), // default: stderr
  every: 10,
  timing: false, // leave out the clock
});
GA.run(ga, [Stop.target(100), Stop.generations(1_000)], progress);
```

```text
start | seed 42 | 100 per round | maximize | stops at: best reaches 100, or round 1,000
round 0/1,000 | 0% of budget | 100 scored | best 63 (found this round)
round 10/1,000 | 1% of budget | 1,090 scored | best 79 (found in round 9, 1 round ago) | improved by 16 in last 10 rounds
round 20/1,000 | 2% of budget | 2,080 scored | best 91 (found in round 19, 1 round ago) | improved by 12 in last 10 rounds
round 30/1,000 | 3% of budget | 3,070 scored | best 98 (found this round) | improved by 7 in last 10 rounds
round 40/1,000 | 4% of budget | 4,060 scored | best 99 (found in round 33, 7 rounds ago) | improved by 1 in last 10 rounds
stopped: target reached | round 45 | 4,555 scored | best 100 (found this round) | seed 42
```

To use the reporter and your own `onStep` together, combine them:
`GA.run(ga, until, GA.hooks(Progress.reporter(), { onStep: (step) => { ... } }))`.

With no options, `Progress.reporter()` writes to the error stream (stderr),
which a terminal shows but `node run.ts > out.txt` does not capture, at most
once a second, and adds the speed and the time left. When stderr goes to a
file or another program instead of a terminal, it writes one JSON record per
line (JSON Lines) for programs to read. [progress.md](./progress.md)
explains every field.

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

It prints each improvement (`new best 63 at 0`, `new best 65 at 2`, …) and
ends with `new best 100 at 45` and `target`: round 45, as in section 1.

`for (const step of GA.steps(ga, [Stop.target(100), Stop.generations(1_000)]))`
also works; use `next()` as above when you want the final `Outcome`.

## 3. ask/tell: you score the answers

`GA.makeManual` builds an engine with no `fitness`; you score each batch
yourself.

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";

const ga = GA.makeManualExn({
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
  if (!r[0]) throw new Error(r[1].code); // "length-mismatch", "non-finite", ...
  if (r[1].bestEver.fitness === 100) {
    console.log("optimum at generation", String(r[1].generation));
    break;
  }
}
```

```text
optimum at generation 45
```

Use this when the scoring happens somewhere else: a job queue, another
process, a person rating answers. The first `ask` hands you every candidate
answer; later ones hand you only the answers made new in that round. Calling
`ask` twice before `tell` gives you the same batch again. `GA.makeManualExn`
is `GA.makeManual` that throws on a bad setting, as `GA.makeExn` does for
`GA.make`. Stop conditions do
not apply here: you decide when to stop ([ask/tell](./glossary.md#asktell);
how many new answers a round makes is under
[elitism](./glossary.md#elitism)).

With the same seed the three styles reach the same outcome, because the
engine draws no random numbers while answers are scored.

## Reading a `Step`

From here on the page uses the API's terms.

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
minimising. A feasible member always beats an infeasible one
([feasible](./glossary.md#feasible)).

## Reading an `Outcome`

`run`, the return value of `steps` and `runAsync` give an `Outcome`:
`best` (`genome`, `fitness`, `violation`; the genome is yours), `stopReason`
(`"generations"`, `"evaluations"`, `"target"`, `"stagnation"`, `"time"`,
`"hook"` or `"aborted"`), `generation`, `evaluations`, `elapsedMs` and `seed`.

Store `seed` with your result. Running the same config and fitness with that
seed, on the same genetic version, reproduces the run exactly ([determinism.md](./determinism.md)).

## When something is wrong

- No `fitness` in a `GA.make` config (or a misspelled one) is a compile
  error on the `make` line; `GA.run` on an engine from `makeAsync` or
  `makeManual` is a compile error too.
- A bad config: `makeExn` throws `RangeError` with a message naming the field
  and the value, and `cause` holding a `ConfigError` (`code`, `path`,
  `message`). `GA.make` returns it as `[false, error]` instead, and
  `[true, ga]` when the config is valid.
- Fitness returned NaN or ±Infinity: `run` throws `RangeError` naming the
  generation and batch index. Set `nonFinite: "worst"` to rank such members
  last instead.
- Your fitness or operator threw: the error reaches you unchanged, and the
  engine is left as it was before that generation.
- The run ended on `"stagnation"` with an answer that looks weak. Stagnation
  means the best stopped improving, not that it is the best there is: the
  crowd can settle around a good-but-not-best answer. Try a bigger
  `populationSize`, a longer stagnation window (`Stop.stagnation(200)`
  instead of `50`), or several seeds (`seed: 1n`, `2n`, ...) keeping the best
  outcome. genetic does not retry for you.

Next: see what else the same recipe solves in the
[examples gallery](./examples.md), or choose how to write down your own
answers in [representations.md](./representations.md). The model behind the
words is in [concepts.md](./concepts.md).
