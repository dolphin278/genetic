// Your own genome type: evolve the phrase "hello, world" one character per
// gene. The genome is a string[] (an object), so Representation.check can tell
// a copy from the original; a bare string cannot be told apart by identity.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Random from "genetic/Random";
import * as Representation from "genetic/Representation";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const TARGET = "hello, world";
const LENGTH = TARGET.length;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz ,";

function randomChar(rng: Random.Rng): string {
  return ALPHABET.charAt(Random.int(rng, ALPHABET.length));
}

function slot(reuse: string[] | undefined): string[] {
  if (reuse !== undefined) return reuse;
  const fresh: string[] = [];
  for (let i = 0; i < LENGTH; i++) fresh.push(" ");
  return fresh;
}

const phrase: Representation.Representation<string[]> = {
  create: (rng) => {
    const s = slot(undefined);
    for (let i = 0; i < LENGTH; i++) s[i] = randomChar(rng);
    return s;
  },
  clone: (src, reuse) => {
    const out = slot(reuse);
    for (let i = 0; i < LENGTH; i++) out[i] = src[i]!;
    return out;
  },
  // One-point crossover into a new child; a and b stay untouched.
  crossover: (a, b, rng, reuse) => {
    const child = slot(reuse);
    const cut = 1 + Random.int(rng, LENGTH - 1);
    for (let i = 0; i < LENGTH; i++) child[i] = i < cut ? a[i]! : b[i]!;
    return child;
  },
  // In place: the engine owns the child.
  mutate: (s, rng) => {
    s[Random.int(rng, LENGTH)] = randomChar(rng);
    return s;
  },
};

const equal = (x: string[], y: string[]): boolean => x.join("") === y.join("");
const verdict = Representation.check(phrase, equal, 7n);
console.log(
  verdict[0] ? "contract ok" : "broken: " + verdict[1].code + " in " + verdict[1].operator,
);

function matches(s: string[]): number {
  let n = 0;
  for (let i = 0; i < LENGTH; i++) if (s[i] === TARGET.charAt(i)) n++;
  return n;
}

const ga = GA.makeExn({
  representation: phrase,
  fitness: matches,
  sense: "maximize",
  populationSize: 200,
  seed: 12n,
});
// Progress.reporter() reports the run on stderr; stdout (the .out file) is unchanged.
const progress = Progress.reporter();
const fp = F.make();
const out = GA.run(ga, [Stop.target(LENGTH), Stop.generations(2_000)], {
  ...progress,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    if (step.improved) console.log(String(step.generation) + " " + step.bestEver.genome.join(""));
  },
});
console.log(
  out.stopReason + " at generation " + String(out.generation) + ": " + out.best.genome.join(""),
);

// For this repository's golden tests: a hash of the whole run, to the last bit.
for (const m of GA.population(ga)) for (const c of m.genome) F.addNumber(fp, c.charCodeAt(0));
console.log(F.line(fp));
