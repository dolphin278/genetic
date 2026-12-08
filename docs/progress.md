# Watching a run

A search that takes minutes should tell you it is alive, whether it is still
getting better, and when it will stop. `genetic/Progress` does that with one
argument:

```ts
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 200 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 60,
});
const out = GA.run(ga, [Stop.target(200), Stop.time(30_000)], Progress.reporter());
console.log(String(out.best.fitness));
```

The reporter writes to **stderr**, so your program's stdout stays clean. In a
terminal it prints lines for people; when stderr goes to a file or a pipe it
prints [JSON Lines](https://jsonlines.org/) for programs. That includes
`node run.ts 2>&1 | tail`: piping stderr anywhere switches to JSON. To keep
the human lines through a pipe, ask for them with
`Progress.reporter({ format: "text" })`. Without the third
argument nothing is reported and the run does no extra work (see Cost).

## What a line says

This run prints to stdout and drops the clock-based figures, so its output is
the same on every machine:

<!-- @run -->

```ts
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 200 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 60,
  seed: 5n,
});
const progress = Progress.reporter({
  format: "text",
  write: (line) => process.stdout.write(line), // default: stderr
  every: 25,
  timing: false, // drop clock-based figures so this output never changes
});
GA.run(ga, [Stop.target(200), Stop.generations(400), Stop.stagnation(100)], progress);
```

```text
start | seed 5 | 60 per round | maximize | stops at: best reaches 200, or round 400, or 100 rounds without gain
round 0/400 | 0% of budget | 60 scored | best 116 (found this round)
round 25/400 | 6% of budget | 1,535 scored | best 170 (found this round) | improved by 15 in last 10 rounds
round 50/400 | 12% of budget | 3,010 scored | best 191 (found in round 49, 1 round ago) | improved by 7 in last 10 rounds
stopped: target reached | round 74 | 4,426 scored | best 200 (found this round) | seed 5
```

The lines use everyday words; the API and the JSON records use the
[glossary](./glossary.md) terms:

| text line                          | JSON field                       | meaning                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `round 25/400`                     | `generation`                     | rounds of breeding done; `/400` when a `Stop.generations` limit exists                                                                                                                                                                                                                                  |
| `6% of budget`                     | `progress` (0..1)                | share used of the nearest round, scoring or time limit (`Stop.generations(n)` runs rounds 0 to n, n + 1 of them; from the second round on, a scoring limit counts to the last whole round within it, where the run stops; a budget that ends right after round 0 shows less than 100% on its last step) |
| `1,535 scored`                     | `evaluations`                    | candidates scored so far                                                                                                                                                                                                                                                                                |
| `best 176`                         | `best`, `violation`              | best ever found; `breaks rules by x` while no candidate is feasible                                                                                                                                                                                                                                     |
| `found in round 17, 8 rounds ago`  | `improvedAt`, `sinceImprovement` | when the best last improved: a growing gap means the search is stalling                                                                                                                                                                                                                                 |
| `improved by 16 in last 10 rounds` | `recentGain`                     | how much the best improved over the last 10 rounds (`no gain` = stalled; absent while infeasible)                                                                                                                                                                                                       |
| `8,200 scored/s`                   | `evalsPerSec`                    | scoring speed in this call                                                                                                                                                                                                                                                                              |
| `1.5s`                             | `elapsedMs`                      | engine clock since `GA.make`                                                                                                                                                                                                                                                                            |
| `~4.7s left`                       | `etaMs`                          | forecast from this call's pace through its budget                                                                                                                                                                                                                                                       |
| `stopped: target reached`          | `stopReason` (`end` record)      | which stop fired; the end line also repeats the seed, the replay handle                                                                                                                                                                                                                                 |
| `stopped: error (boom)`            | `error` (`error` record)         | the call threw after it started (a fitness error, an abort before the first round); the line shows the last round seen                                                                                                                                                                                  |

A JSON field is `null` when its figure is unknown, for example `etaMs` with
no round, scoring or time limit. `Stop.target` and `Stop.stagnation` cannot
be forecast, so they do not count toward `progress`. Each JSON record
starts with `"v":1` (the schema version) and a `type`. Under `GA.run` and
`GA.runAsync`, which call the hooks themselves, a call writes one `start` (seed,
sense, population size, the stop list), `step` records, then exactly one
terminal record. That is `end` when the call returns (its `stopReason` is one
of `Stop.StopReason`), or `error` when the call throws: `error` holds the
message and the counters are those of the last round seen (`null` before the
first). A start with no terminal record therefore means the process died.
With `GA.steps` your loop calls the hooks, so it writes only what you call
([below](#with-your-own-onstep-steps-or-runasync)). Numbers below 0.001 print to 4 significant digits in text
(`0.0003805`) and in full in JSON.

On a terminal, a step line that is wider than the window drops its least
useful parts, in this order: the budget percent (when `round n/N` already
shows it), the speed, the round where the best was found (the "N rounds ago"
stays), the recent gain, and the scored count. Round, best and time always
stay.

## Options

| option   | default                       | what it does                                                                                    |
| -------- | ----------------------------- | ----------------------------------------------------------------------------------------------- |
| `format` | `"auto"`                      | `"text"`, `"jsonl"`, or `"auto"`: text when writing to a terminal stderr, else JSON Lines       |
| `write`  | `process.stderr.write`        | receives whole lines ending in `"\n"`; under `"auto"` a custom writer gets JSON Lines           |
| `every`  | once per second               | report every N rounds instead; without timing and without `every`, only the start and end lines |
| `timing` | `true`                        | `false` drops elapsed time, speed and ETA, and makes the output independent of machine speed    |
| `until`  | the stop list of the run call | stops to forecast against when you call the hooks yourself (see below)                          |
| `width`  | the terminal's width          | fit text step lines in this many columns; no limit when not writing to a terminal stderr        |

The one-per-second throttle reads the engine clock, so a run with an
injected `Config.clock` is throttled, timed and forecast on that clock.
[`examples/progress.ts`](https://github.com/dolphin278/genetic/blob/master/examples/progress.ts) uses a simulated clock
(each score "takes" 5 ms) to show speed and ETA in a reproducible output.

## Determinism and golden files

The reporter never changes the search: it reads the engine's figures and
draws no random numbers. Its one side effect on the engine is a single extra
clock read when a run call starts, which matters only if your injected
`Config.clock` advances per read and you stop on `Stop.time`. To keep a
log byte-identical across runs and machines, either pass `timing: false`
with `every`, or keep the default stderr destination and compare stdout
only. That is how the examples keep their committed `.out` files.

## Several goals

A run over several goals (`genetic/NSGA2`,
[Several goals at once](./multi-objective.md)) has no single best score, so it
has its own reporter. `Progress.reporter` is for `GA` and `CMAES` runs and
`Progress.frontReporter` is for `NSGA2` runs; the wrong one is a type error, and
in plain JavaScript its `onStart` throws a `TypeError` that names the right one.
`frontReporter` takes the same options and writes to the same places:

<!-- @run -->

```ts
import * as NSGA2 from "genetic/NSGA2";
import * as Progress from "genetic/Progress";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const engine = NSGA2.makeExn({
  representation: RealVector.makeExn(RealVector.box(2, 0, 1)),
  sense: ["minimize", "minimize"],
  fitness: (x) => [x[0]!, 1 - x[0]! + x[1]!],
  populationSize: 40,
  seed: 5n,
});
const progress = Progress.frontReporter({
  format: "text",
  write: (line) => process.stdout.write(line),
  every: 25,
  timing: false,
});
NSGA2.run(engine, [Stop.generations(50)], progress);
```

```text
start | seed 5 | 40 per round | minimize, minimize | stops at: round 50
round 0/50 | 1% of budget | 40 scored | front 8 | ideal 0.015, 0.177
round 25/50 | 50% of budget | 1,040 scored | front 40 | ideal 0.000001957, 0.0000008432
round 50/50 | 100% of budget | 2,040 scored | front 39 | ideal 0.00000005523, 0.000000182
stopped: round limit reached | round 50 | 2,040 scored | front 39 | ideal 0.00000005523, 0.000000182 | seed 5
```

`front 8` is the number of trade-offs found so far. `ideal` lists, per goal,
the best value any of them has; the values usually come from different points,
so no genome need reach it. While no candidate obeys the rules the line says
`breaks rules by x`, and `front empty` when every score was invalid.

The JSON records have the same `v`, `type` and counter fields as above. The
`start` record has `senses`, a list with one entry per goal, in place of
`sense`. `step` and `end` records have `frontSize`, `ideal` (a list) and
`violation` in place of `best`, `improvedAt`, `sinceImprovement` and
`recentGain`: "improvement" is not defined for a set of trade-offs.

## With your own `onStep`, `steps` or `runAsync`

The reporter is a `GA.RunHooks` object with all four hooks (`onStart`,
`onStep`, `onEnd`, `onError`). `GA.hooks` combines it with your own:

```ts
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 64 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 40,
  seed: 1n,
});
const progress = Progress.reporter();
GA.run(
  ga,
  [Stop.generations(300)],
  GA.hooks(progress, {
    onStep: (step) => (step.bestEver.fitness >= 64 ? "stop" : undefined), // your own stop rule
  }),
);
```

`GA.run` and `GA.runAsync` take the same hooks next to `signal`:
`{ ...Progress.reporter(), signal }`. With `GA.steps` there is no hooks
argument; call the reporter yourself and pass the stops so it can forecast.
For the same records as `GA.run` (a `start`, then `step` records, then `end`
or `error`), call all three hooks yourself, as here; a loop that calls only
`onStep` and `onEnd` writes no `start` record:

```ts
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 64 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 40,
  seed: 1n,
});
const until = [Stop.target(64), Stop.generations(300)];
const progress = Progress.reporter({ until });
// What GA.run would pass to onStart for this fresh engine.
progress.onStart({
  until,
  seed: GA.seed(ga),
  sense: "maximize",
  populationSize: 40,
  generation: 0,
  evaluations: 0,
  elapsedMs: 0,
});
try {
  const it = GA.steps(ga, until);
  let r = it.next();
  while (!r.done) {
    progress.onStep(r.value);
    r = it.next();
  }
  progress.onEnd(r.value);
} catch (e) {
  progress.onError(e);
  throw e;
}
```

## When stderr goes away

Progress output is best-effort and never takes your program down with it. If
the reader of stderr closes early (`node app.ts 2>&1 | head`), the default
writer stops writing after the first `EPIPE` error instead of letting it end
the process, so the run finishes and your code after it still runs.

## Cost

Without a reporter the engine does no extra work. With one, a round that
prints nothing costs a few comparisons and no allocation; a printed line
allocates its string. `src/benchmarks/Progress.bench.ts` measures 50
generations of N = 100 with no hooks, a quiet reporter, and a JSON line every
round: 1.876 ms, 1.882 ms and 1.897 ms per call (Node 26.14, Apple M1 Pro,
mitata averages, 2026-12-04; `node src/benchmarks/Progress.bench.ts`), all
inside the run-to-run spread.
