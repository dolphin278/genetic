// The 0.3 demo (test/mytest.js) ported to 1.0: maximise a*a + b + c over
// {a, b, c} in [0, 1). Then the input shape of 0.3 issue #10 (minimise a
// fitness that is negative everywhere, roulette selection), which crashed 0.3.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Random from "genetic/Random";
import * as RealVector from "genetic/RealVector";
import * as Representation from "genetic/Representation";
import * as Selection from "genetic/Selection";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

interface Abc {
  a: number;
  b: number;
  c: number;
}

// 0.3's getRandomSolution / crossover / mutate, now returning values.
const rep: Representation.Representation<Abc> = {
  create: (rng) => ({ a: Random.float(rng), b: Random.float(rng), c: Random.float(rng) }),
  clone: (src, reuse) => {
    const out = reuse ?? { a: 0, b: 0, c: 0 };
    out.a = src.a;
    out.b = src.b;
    out.c = src.c;
    return out;
  },
  crossover: (p1, p2, rng, reuse) => {
    const child = reuse ?? { a: 0, b: 0, c: 0 };
    child.a = Random.chance(rng, 0.5) ? p1.a : p2.a;
    child.b = Random.chance(rng, 0.5) ? p1.b : p2.b;
    child.c = Random.chance(rng, 0.5) ? p1.c : p2.c;
    return child;
  },
  mutate: (s, rng) => {
    if (Random.chance(rng, 0.3)) s.a = Random.float(rng);
    if (Random.chance(rng, 0.3)) s.b = Random.float(rng);
    if (Random.chance(rng, 0.3)) s.c = Random.float(rng);
    return s;
  },
};
const same = (x: Abc, y: Abc): boolean => x.a === y.a && x.b === y.b && x.c === y.c;
const verdict = Representation.check(rep, same, 1n);
console.log(verdict[0] ? "representation ok" : "contract broken: " + verdict[1].code);

// F (fingerprint) hashes all three runs to the last bit for this repository's golden tests.
const fp = F.make();
function addAbc(population: readonly GA.Scored<Abc>[]): void {
  for (const m of population) {
    F.addNumber(fp, m.genome.a);
    F.addNumber(fp, m.genome.b);
    F.addNumber(fp, m.genome.c);
  }
}

const portGa = GA.makeExn({
  representation: rep,
  fitness: (s) => s.a * s.a + s.b + s.c,
  sense: "maximize",
  populationSize: 500,
  seed: 1n,
});
// 0.3's start/end events are onStart/onEnd; Progress.reporter() reports them on stderr.
const port = GA.run(
  portGa,
  [Stop.generations(1_000)],
  GA.hooks(Progress.reporter(), F.hooks(fp, portGa)),
);
addAbc(GA.population(portGa));
console.log(
  "0.3 demo: best " +
    String(port.best.fitness) +
    " after " +
    String(port.generation) +
    " generations",
);

// Same problem, no custom code: the real-vector preset.
const realGa = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(3, 0, 1)),
  fitness: (x) => x[0]! * x[0]! + x[1]! + x[2]!,
  sense: "maximize",
  populationSize: 500,
  seed: 1n,
});
const real = GA.run(
  realGa,
  [Stop.generations(1_000)],
  GA.hooks(Progress.reporter(), F.hooks(fp, realGa)),
);
F.addReals(fp, GA.population(realGa));
console.log("RealVector preset: best " + String(real.best.fitness));

// Issue #10 shape: minimise, fitness negative everywhere, roulette selection.
const issue10Ga = GA.makeExn({
  representation: rep,
  fitness: (s) => -1 - s.a - s.b - s.c,
  sense: "minimize",
  selection: Selection.roulette(),
  populationSize: 50,
  seed: 10n,
});
const issue10 = GA.run(
  issue10Ga,
  [Stop.generations(200)],
  GA.hooks(Progress.reporter(), F.hooks(fp, issue10Ga)),
);
addAbc(GA.population(issue10Ga));
console.log(
  "issue #10 input: " +
    issue10.stopReason +
    " " +
    String(issue10.generation) +
    " best " +
    String(issue10.best.fitness),
);
console.log(F.line(fp));
