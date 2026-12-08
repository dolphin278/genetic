# Async fitness

When scoring a candidate means I/O (an HTTP call, a database query, a
simulation in a subprocess), build the engine with `GA.makeAsync` and drive it
with `GA.runAsync`. The engine itself stays
synchronous; only evaluation is awaited.

## `makeAsync` with `Async.limit`

This calls a scoring service of yours at `sim.example`, so CI type-checks it
but cannot run it. [`examples/async-fitness.ts`](https://github.com/dolphin278/genetic/blob/master/examples/async-fitness.ts)
is the runnable version.

```ts
import * as Async from "genetic/Async";
import * as GA from "genetic/GA";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";

async function score(x: Float64Array, signal: AbortSignal): Promise<number> {
  const res = await fetch("https://sim.example/score", {
    method: "POST",
    body: JSON.stringify(Array.from(x)),
    signal,
  });
  const body: unknown = await res.json();
  if (typeof body !== "number") throw new TypeError("score: expected a number");
  return body;
}

const ga = GA.makeAsyncExn({
  representation: RealVector.makeExn(RealVector.box(4, 0, 1)),
  evaluate: Async.limit(score, 8),
  sense: "minimize",
  populationSize: 40,
  seed: 3n,
});
const controller = new AbortController();
const out = await GA.runAsync(ga, [Stop.evaluations(2_000)], {
  signal: controller.signal,
  onStep: (step) => console.log(String(step.generation), String(step.best.fitness)),
});
console.log(out.stopReason, String(out.best.fitness), String(out.seed));
```

- `Async.limit(fitness, concurrency)` turns a per-genome function
  `(genome, signal) => Promise<number>` into the batch evaluator `makeAsync`
  takes as `evaluate`, with at most `concurrency` calls in flight. Results land by index,
  so the order in which calls finish does not matter.
- `concurrency` must be an integer ≥ 1; otherwise `limit` throws `RangeError`
  immediately.
- The config has `evaluate` instead of `fitness`. `GA.make` with no
  `fitness`, or `GA.makeAsync` with a `fitness`, is a compile error, and
  `GA.run` on an async engine is a compile error too.
- For the same seed, `runAsync` reaches the same outcome as `GA.run` with the
  equivalent synchronous fitness. The engine draws no random numbers during
  evaluation.

### Several goals: `Async.limitMany`

For `genetic/NSGA2` the function resolves to one number per goal, and
`Async.limitMany(fitness, concurrency)` turns it into the evaluator
`NSGA2.makeAsync` takes. Concurrency, cancellation and errors work as with
`Async.limit`. Each result is copied as it arrives, so your function may
reuse one array. A hand-written `NSGA2.BatchEvaluator<G>` returns the lists
instead of writing into `out`: `(batch, signal) => Promise<number[][]>`
([Several goals at once](./multi-objective.md#slow-or-remote-scoring)).

## Your own batch evaluator

`evaluate` accepts any `BatchEvaluator<G>`:
`(batch, out, signal) => Promise<void>`. Write the fitness of `batch[i]` into
`out[i]` and resolve. Use this to send a whole generation in one request (same
imagined service):

```ts
import type { BatchEvaluator } from "genetic/GA";

const remote: BatchEvaluator<Float64Array> = async (batch, out, signal) => {
  const res = await fetch("https://sim.example/batch", {
    method: "POST",
    body: JSON.stringify(batch.map((x) => Array.from(x))),
    signal,
  });
  const scores: unknown = await res.json();
  if (!Array.isArray(scores) || scores.length !== batch.length)
    throw new TypeError("bad batch reply");
  for (let i = 0; i < batch.length; i++) out[i] = Number(scores[i]);
};
```

Violation (constraints) is not passed through the async path in 1.0: set
`violation` in the config, where it runs synchronously.

## Cancellation and errors

| event                                                    | result                                                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `options.signal` aborts before generation 0 is evaluated | `runAsync` rejects with `signal.reason` (there is nothing to return)                                                    |
| `options.signal` aborts later                            | resolves with `stopReason: "aborted"` and the best so far; the interrupted generation is not counted                    |
| one fitness call rejects                                 | the `signal` passed to the other calls of that generation aborts, and `runAsync` rejects with the same error, unchanged |
| fitness resolves NaN or ±Infinity                        | `RangeError`, as in `run`, unless `nonFinite: "worst"`                                                                  |

Pass the `signal` you receive on to `fetch` or your own work, so aborted calls
actually stop.

### Stop with Ctrl-C and keep the best so far

Wire the abort signal to `SIGINT` and catch the one case that has no answer
yet: an abort before generation 0 was scored rejects instead of resolving.
Here a timer stands in for the Ctrl-C:

<!-- @run -->

```ts
import * as Async from "genetic/Async";
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Stop from "genetic/Stop";

let calls = 0;
async function score(bits: Uint8Array, signal: AbortSignal): Promise<number> {
  calls++;
  await new Promise((resolve) => setTimeout(resolve, 2)); // a slow service
  signal.throwIfAborted();
  return BitString.count(bits);
}

const ga = GA.makeAsyncExn({
  representation: BitString.makeExn({ length: 64 }),
  evaluate: Async.limit(score, 8),
  sense: "maximize",
  populationSize: 40,
  seed: 9n,
});
const controller = new AbortController();
const onSigint = (): void => controller.abort(new Error("interrupted"));
process.once("SIGINT", onSigint); // Ctrl-C ends the search with the best so far
const timer = setTimeout(() => controller.abort(new Error("time is up")), 100);
try {
  const out = await GA.runAsync(ga, [Stop.generations(100_000)], { signal: controller.signal });
  console.log(out.stopReason, String(out.best.fitness), String(out.evaluations), String(calls));
} catch (e) {
  // Aborted before generation 0 was scored: there is no best answer to report.
  if (controller.signal.aborted) console.log("stopped before the first round finished");
  else throw e;
} finally {
  clearTimeout(timer);
  process.off("SIGINT", onSigint);
}
```

`calls` is usually larger than `out.evaluations`. `evaluations` counts the
scores the engine accepted, and the generation an abort interrupts is
dropped whole. Its calls that had already started ran (and were told to stop
through their `signal`); `Async.limit` starts no new ones after the abort.
So your scorer can see up to one generation (`populationSize` calls) more
than `out.evaluations`: if each call costs money, count calls in the scorer.

## Ask/tell for remote or queued evaluation

When evaluation happens in another process or on another machine, and
possibly hours later, build the engine with `GA.makeManual` (no `fitness`, no
`evaluate`) and drive it yourself:

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";

// Stands in for your queue: send the jobs, wait for every score.
async function submitAndWait(jobs: readonly string[]): Promise<number[]> {
  await new Promise((resolve) => setTimeout(resolve, 1));
  return jobs.map((bits) => bits.split("1").length - 1);
}

const ga = GA.makeManualExn({
  representation: BitString.makeExn({ length: 32 }),
  sense: "maximize",
  populationSize: 20,
  seed: 5n,
});
for (let g = 0; g < 50; g++) {
  const batch = GA.ask(ga);
  const jobs = batch.map((bits) => BitString.format(bits)); // copy out: batch genomes are engine-owned
  const scores = await submitAndWait(jobs);
  const fit = GA.fitnessBuffer(ga);
  for (let i = 0; i < batch.length; i++) fit[i] = scores[i]!;
  const r = GA.tell(ga, fit);
  if (!r[0]) throw new Error(`${r[1].code} at ${String(r[1].index)}`);
}
console.log(String(GA.population(ga)[0]!.fitness));
```

`ask` is idempotent until `tell`, so a retry after a crash in your queue code
gets the same batch. The engine cannot be saved to disk in 1.0; keep the
process alive for the run.
