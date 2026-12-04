// run, steps and ask/tell drive the same engine: for one seed they reach the
// same outcome, because the engine draws no randomness during evaluation.
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Problems from "genetic/Problems";
import * as Stop from "genetic/Stop";

const L = 64;
const until = [Stop.target(L), Stop.generations(500)];

function engine(): GA.Ga<Uint8Array> {
  return GA.makeExn({
    representation: BitString.makeExn({ length: L }),
    fitness: Problems.leadingOnes,
    sense: "maximize",
    populationSize: 60,
    seed: 2026n,
  });
}

function line(style: string, o: GA.Outcome<Uint8Array>): string {
  return (
    style +
    " " +
    o.stopReason +
    " generation " +
    String(o.generation) +
    " evaluations " +
    String(o.evaluations) +
    " best " +
    String(o.best.fitness) +
    " " +
    BitString.format(o.best.genome)
  );
}

// 1. run: the engine calls fitness.
const a = GA.run(engine(), until);

// 2. steps: your loop sees every generation.
const it = GA.steps(engine(), until);
let r = it.next();
while (r.done !== true) r = it.next();
const b = r.value;

// 3. ask/tell: you evaluate the batch and hand the numbers back.
const manual = engine();
let c: GA.Outcome<Uint8Array> | undefined;
while (c === undefined) {
  const batch = GA.ask(manual);
  const fit = GA.fitnessBuffer(manual);
  for (let i = 0; i < batch.length; i++) fit[i] = Problems.leadingOnes(batch[i]!);
  const told = GA.tell(manual, fit);
  if (!told[0]) throw new Error("tell failed: " + told[1]);
  const step = told[1];
  if (step.bestEver.fitness >= L) c = summary("target", step);
  else if (step.generation >= 500) c = summary("generations", step);
}

function summary(reason: "target" | "generations", s: GA.Step<Uint8Array>): GA.Outcome<Uint8Array> {
  return {
    best: s.bestEver,
    stopReason: reason,
    generation: s.generation,
    evaluations: s.evaluations,
    elapsedMs: s.elapsedMs,
    seed: GA.seed(manual),
  };
}

const lines = [line("run", a), line("steps", b), line("ask/tell", c)];
for (let i = 0; i < lines.length; i++) console.log(lines[i]!);
const tail = (s: string): string => s.slice(s.indexOf(" "));
console.log(
  tail(lines[0]!) === tail(lines[1]!) && tail(lines[0]!) === tail(lines[2]!)
    ? "equal"
    : "DIFFERENT",
);
