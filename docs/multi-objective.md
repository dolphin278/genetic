# Several goals at once

Some problems have two goals that pull apart: a part should be light and
strong, a route short and cheap. No single answer wins both. `genetic/NSGA2`
returns the whole set of best trade-offs, the
[Pareto front](./glossary.md#multi-objective-optimization), and you pick from
it.

You write the same things as for `genetic/GA`, with two differences: `sense`
is a list with one entry per goal, and `fitness` returns one number per entry,
in the same order.

<!-- @run -->

```ts
import * as BitString from "genetic/BitString";
import * as NSGA2 from "genetic/NSGA2";
import * as Stop from "genetic/Stop";

// Four jobs you may take on. Each pays something and costs some days.
const pay = [90, 60, 40, 10];
const days = [8, 5, 2, 1];

const engine = NSGA2.makeExn({
  representation: BitString.makeExn({ length: pay.length }),
  sense: ["maximize", "minimize"], // more pay, fewer days
  fitness: (taken) => {
    let money = 0;
    let time = 0;
    for (let i = 0; i < pay.length; i++) {
      if (taken[i] === 1) {
        money += pay[i]!;
        time += days[i]!;
      }
    }
    return [money, time];
  },
  populationSize: 32,
  seed: 1n,
});
const out = NSGA2.run(engine, [Stop.generations(40)]);

for (const p of out.front) {
  console.log(`pay ${p.fitness[0]}, days ${p.fitness[1]}`);
}
```

```text
pay 200, days 16
pay 190, days 15
pay 160, days 14
pay 150, days 13
pay 140, days 11
pay 130, days 10
pay 110, days 8
pay 100, days 7
pay 70, days 6
pay 60, days 5
pay 50, days 3
pay 40, days 2
pay 10, days 1
pay 0, days 0
```

Every line is a plan no other plan beats on both counts: to earn more than one
of them you have to spend more days.

## The result

`NSGA2.run` returns `front` plus the counters of the run (`stopReason`,
`generation`, `evaluations`, `elapsedMs`, `seed`). `NSGA2.front(engine)`
reads the same list at any time.

- One point per distinct fitness vector: two genomes with the same values show
  up once.
- Sorted by the first goal, best first, then by the second, and so on.
- Each point holds `genome` (your own copy), `fitness` (as your function
  returned it) and `violation`.
- At most `populationSize` points. Ask for a larger population to see the
  curve in more detail.

`Step` (what `onStep` receives) carries no genomes. It has `frontSize`,
`violation` and `ideal`: for each goal, the best value that any point of the
front has. The values of `ideal` usually come from different points, so no
genome need reach it. It is a quick sign of how far the ends of the front have
moved, and it is not an answer.

## Rules a genome must obey

`violation` works as in the GA: 0 means the genome obeys the rules, a larger
number means it breaks them by more. A genome that obeys always beats one that
does not, and of two that break the rules the one that breaks them less wins.

While nothing obeys the rules, the front holds the least-violating genomes and
each point has `violation > 0`. Check it before you use a point.

With `nonFinite: "worst"`, a genome with any NaN or infinite value ranks
behind every other and never appears in the front, so the front can be empty;
`ideal` and `violation` are then NaN. The default (`"error"`) stops the run
instead.

## When it stops

`until` takes `Stop.generations`, `Stop.evaluations` and `Stop.time`.
`Stop.target` and `Stop.stagnation` follow a single best value, which several
goals do not have, so they are a type error and a `RangeError`. For a rule of
your own, return `"stop"` from `onStep`:

```ts
import * as NSGA2 from "genetic/NSGA2";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const engine = NSGA2.makeExn({
  representation: RealVector.makeExn(RealVector.box(2, 0, 1)),
  sense: ["minimize", "minimize"],
  fitness: (x) => [x[0]!, 1 - x[0]! + x[1]!],
  populationSize: 60,
});
NSGA2.run(engine, [Stop.generations(500)], {
  // Stop once both ends of the front are good enough.
  onStep: (step) => (step.ideal[0]! < 0.01 && step.ideal[1]! < 0.01 ? "stop" : undefined),
});
```

## Slow or remote scoring

The three styles of the GA exist here too.

| style          | make it with       | you provide                                    | drive it with    |
| -------------- | ------------------ | ---------------------------------------------- | ---------------- |
| plain function | `NSGA2.make`       | `fitness: (genome) => number[]`                | `NSGA2.run`      |
| async batches  | `NSGA2.makeAsync`  | `evaluate`, e.g. `Async.limitMany(fitness, 8)` | `NSGA2.runAsync` |
| your own loop  | `NSGA2.makeManual` | nothing                                        | `ask` and `tell` |

All three give the same front for the same seed.

```ts
import * as Async from "genetic/Async";
import * as NSGA2 from "genetic/NSGA2";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

const score = async (x: Float64Array, signal: AbortSignal): Promise<number[]> => {
  const res = await fetch("https://sim.example/score", {
    method: "POST",
    body: JSON.stringify(Array.from(x)),
    signal,
  });
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new TypeError("bad reply");
  return body.map(Number);
};

const engine = NSGA2.makeAsyncExn({
  representation: RealVector.makeExn(RealVector.box(4, 0, 1)),
  sense: ["minimize", "minimize"],
  evaluate: Async.limitMany(score, 8), // 8 requests in flight
  populationSize: 40,
});
const out = await NSGA2.runAsync(engine, [Stop.evaluations(2_000)]);
console.log(out.front.length);
```

With `ask` and `tell`, report one list per genome:

```ts
import * as NSGA2 from "genetic/NSGA2";
import * as RealVector from "genetic/RealVector";

const engine = NSGA2.makeManualExn({
  representation: RealVector.makeExn(RealVector.box(2, 0, 1)),
  sense: ["minimize", "minimize"],
  populationSize: 20,
});
for (let round = 0; round < 50; round++) {
  const batch = NSGA2.ask(engine);
  const scores = batch.map((x) => [x[0]!, 1 - x[0]! + x[1]!]);
  const told = NSGA2.tell(engine, scores);
  if (!told[0]) throw new Error(told[1].code);
}
console.log(NSGA2.front(engine).length);
```

A `fitness` function may fill one array and return it every time: the engine
copies the values at once. A batch is different. The lists given to `tell`, or
returned by your own `evaluate`, are read after all of them exist, so each
genome needs its own list; one shared array would give every genome the last
values, and nothing can detect that. `Async.limitMany` copies each result for
you.

## Watching a run

`Progress.frontReporter()` prints the round, the front size and `ideal`
([progress.md](./progress.md#several-goals)). `NSGA2.hooks` combines it with
your own hooks.

## Cost

Ranking one generation compares every pair of the 2N candidates on all M
goals: O(M N²). With two goals a generation takes about 0.4 ms at N = 100 (0.36-0.81)
and about 47 ms at N = 1000 (46-47) (Node 26.14, Apple M1 Pro, idle machine,
2026-12-09, median and range of the runs in
`node src/benchmarks/NSGA2.bench.ts`). When your scoring function
costs more than that, the ranking does not matter.

## What differs from the paper

This is NSGA-II ([Deb et al. 2002](https://doi.org/10.1109/4235.996017)):
parents and children compete together, candidates are ranked by front and then
by [crowding distance](./glossary.md#crowding-distance), and parents are
picked by tournaments of two. The differences:

- Tournament contestants are drawn with replacement, and each pair of parents
  gives one child.
- Two genomes that break the rules by the same positive amount are compared by
  their goals.
- The returned front lists each fitness vector once.
- The default crossover and mutation are those of your representation, with
  `crossoverRate` 0.9 and `mutationRate` 1.

Two or three goals work well. As the number of goals grows, almost every
candidate becomes a trade-off against every other, and the ranking stops
guiding the search; that is a property of the method.

## Examples

- [`examples/trade-off.ts`](https://github.com/dolphin278/genetic/blob/master/examples/trade-off.ts):
  a tin can that holds a lot and uses little metal.
- [`examples/trade-off-knapsack.ts`](https://github.com/dolphin278/genetic/blob/master/examples/trade-off-knapsack.ts):
  parcels with a weight limit, progress reporting and all three styles.
