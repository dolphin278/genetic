// run, steps and ask/tell drive the same engine: for one seed they reach the
// same outcome, because the engine draws no randomness during evaluation.
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const L = 64;
const until = [Stop.target(L), Stop.generations(500)];

// One representation per engine (presets keep scratch buffers), so build the settings per call.
function settings() {
  return {
    representation: BitString.makeExn({ length: L }),
    sense: "maximize",
    populationSize: 60,
    seed: 2026n,
  } as const;
}

function engine(): GA.Ga<Uint8Array, "sync"> {
  return GA.makeExn({ ...settings(), fitness: Problems.leadingOnes });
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

// Each style reports its run on stderr with Progress (stdout, the .out file, is unchanged).
// 1. run: the engine calls fitness; the reporter is its hooks argument.
// F (fingerprint) hashes each run to the last bit for this repository's golden tests.
const fp = F.make();
const ea = engine();
const a = GA.run(ea, until, GA.hooks(Progress.reporter(), F.hooks(fp, ea)));
F.addBits(fp, GA.population(ea));

// 2. steps: your loop sees every generation.
// No hooks argument here: feed the reporter yourself, with the stops so it can forecast.
const pb = Progress.reporter({ until });
const eb = engine();
const it = GA.steps(eb, until);
let r = it.next();
while (r.done !== true) {
  pb.onStep(r.value);
  F.addStep(fp, eb, r.value);
  r = it.next();
}
const b = r.value;
pb.onEnd(b);
F.addBits(fp, GA.population(eb));

// 3. ask/tell: you evaluate the batch and hand the numbers back (a manual engine has no fitness).
const manual = GA.makeManualExn(settings());
const pc = Progress.reporter({ until });
let c: GA.Outcome<Uint8Array> | undefined;
while (c === undefined) {
  const batch = GA.ask(manual);
  const fit = GA.fitnessBuffer(manual);
  for (let i = 0; i < batch.length; i++) fit[i] = Problems.leadingOnes(batch[i]!);
  const told = GA.tell(manual, fit);
  if (!told[0]) throw new Error("tell failed: " + told[1].code);
  const step = told[1];
  pc.onStep(step);
  F.addStep(fp, manual, step);
  if (step.bestEver.fitness >= L) c = summary("target", step);
  else if (step.generation >= 500) c = summary("generations", step);
}
pc.onEnd(c);
F.addBits(fp, GA.population(manual));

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
console.log(F.line(fp));
