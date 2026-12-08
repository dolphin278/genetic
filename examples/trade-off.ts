// Two goals that pull apart: a tin can should hold as much as possible and use
// as little metal as possible. No single can wins both, so instead of one
// answer you get the whole trade-off and pick from it.
import * as NSGA2 from "genetic/NSGA2";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

// A can is two numbers: its radius and its height, each from 1 to 10 cm.
const engine = NSGA2.makeExn({
  representation: RealVector.makeExn(RealVector.box(2, 1, 10)),
  sense: ["maximize", "minimize"], // one entry per goal
  fitness: (can) => {
    const r = can[0]!;
    const h = can[1]!;
    return [Math.PI * r * r * h, 2 * Math.PI * r * (r + h)]; // same order as sense
  },
  populationSize: 40,
  seed: 1n,
});
const out = NSGA2.run(engine, [Stop.generations(100)]);

// The front is sorted by the first goal, best first: the biggest can leads.
console.log(out.stopReason + ", " + String(out.front.length) + " trade-offs");
for (let i = 0; i < out.front.length; i += 6) {
  const p = out.front[i]!;
  console.log(
    "holds " +
      String(Math.round(p.fitness[0]!)) +
      " cm3, uses " +
      String(Math.round(p.fitness[1]!)) +
      " cm2: radius " +
      String(Math.round(p.genome[0]! * 10) / 10) +
      ", height " +
      String(Math.round(p.genome[1]! * 10) / 10),
  );
}

// For this repository's golden tests: a hash of the whole front, to the last bit.
const fp = F.make();
for (let i = 0; i < out.front.length; i++) {
  const p = out.front[i]!;
  F.addNumber(fp, p.genome[0]!);
  F.addNumber(fp, p.genome[1]!);
  F.addNumber(fp, p.fitness[0]!);
  F.addNumber(fp, p.fitness[1]!);
}
fp.rounds = out.generation + 1;
console.log(F.line(fp));
