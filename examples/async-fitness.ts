// Async fitness: each evaluation waits on a timer (a stand-in for an HTTP or
// database call), at most 8 run at once, and an AbortController stops the run
// after 5 generations. Results land by index, so timer order does not matter.
import * as Async from "genetic/Async";
import * as GA from "genetic/GA";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

// `_signal` is aborted when a sibling fails or the run is cancelled; a real
// client passes it to fetch(). Async.limit starts no new calls after an abort.
function score(x: Float64Array, _signal: AbortSignal): Promise<number> {
  // Deterministic latency 0..4 ms from the genome, so calls finish out of order.
  const delay = Math.floor((x[0]! + 1) * 2.5) % 5;
  return new Promise<number>((resolve) => {
    setTimeout(() => resolve(Problems.sphere(x)), delay);
  });
}

// makeAsync: the engine scores each batch with `evaluate`, here at most 8 calls at once.
const ga = GA.makeAsyncExn({
  representation: RealVector.makeExn(RealVector.box(4, -1, 1)),
  evaluate: Async.limit(score, 8),
  sense: "minimize",
  populationSize: 24,
  seed: 3n,
});

const controller = new AbortController();
// Progress.reporter() reports the run on stderr; stdout (the .out file) is unchanged.
const progress = Progress.reporter();
const fp = F.make();
// GA.hooks combines the reporter with our own onStep; the signal goes next to them.
const out = await GA.runAsync(ga, [Stop.generations(1_000)], {
  ...GA.hooks(progress, {
    onStep: (step) => {
      F.addStep(fp, ga, step);
      console.log(
        "generation " +
          String(step.generation) +
          " evaluations " +
          String(step.evaluations) +
          " best " +
          String(step.bestEver.fitness),
      );
      if (step.generation === 5) controller.abort();
    },
  }),
  signal: controller.signal,
});
console.log(
  "stop " +
    out.stopReason +
    " generation " +
    String(out.generation) +
    " evaluations " +
    String(out.evaluations),
);
console.log("best " + String(out.best.fitness));

// For this repository's golden tests: a hash of the whole run, to the last bit.
F.addReals(fp, GA.population(ga));
console.log(F.line(fp));
