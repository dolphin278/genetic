// Packing with two goals and a rule: take parcels worth as much as possible,
// weighing as little as possible, and never more than the van carries (the
// rule is a `violation`). The same search runs three ways (run, runAsync,
// ask/tell) and reaches the same trade-offs, with progress lines on the way.
import * as Async from "genetic/Async";
import * as BitString from "genetic/BitString";
import * as NSGA2 from "genetic/NSGA2";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as F from "./visual/fingerprint.ts";

const parcels = Problems.knapsackInstance(1n, 60);

function weight(bits: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < bits.length; i++) total += bits[i]! * parcels.weights[i]!;
  return total;
}

function score(bits: Uint8Array): readonly number[] {
  return [Problems.knapsackValue(bits, parcels), weight(bits)];
}

// One representation per engine (presets keep scratch buffers), so build the settings per call.
function settings() {
  return {
    representation: BitString.makeExn({ length: 60 }), // 1 = load the parcel
    sense: ["maximize", "minimize"],
    violation: (bits: Uint8Array): number => Problems.knapsackExcess(bits, parcels),
    populationSize: 60,
    seed: 11n,
    clock: (): number => 0,
  } as const;
}

const write = (line: string): void => {
  process.stdout.write(line);
};
const until = [Stop.generations(120)];

console.log("== run, with a line every 40 rounds ==");
const a = NSGA2.run(
  NSGA2.makeExn({ ...settings(), fitness: score }),
  until,
  Progress.frontReporter({ format: "text", write, every: 40, timing: false }),
);

console.log("== runAsync, 8 scores at a time, as JSON Lines ==");
const b = await NSGA2.runAsync(
  NSGA2.makeAsyncExn({
    ...settings(),
    evaluate: Async.limitMany(async (bits: Uint8Array) => score(bits), 8),
  }),
  until,
  Progress.frontReporter({ format: "jsonl", write, every: 60, timing: false }),
);

console.log("== ask/tell, you drive ==");
const manual = NSGA2.makeManualExn(settings());
for (let round = 0; round <= 120; round++) {
  const batch = NSGA2.ask(manual);
  const lists: (readonly number[])[] = [];
  for (let i = 0; i < batch.length; i++) lists.push(score(batch[i]!));
  const told = NSGA2.tell(manual, lists);
  if (!told[0]) throw new Error("tell failed: " + told[1].code);
}
const c = NSGA2.front(manual);

function describe(front: readonly NSGA2.Point<Uint8Array>[]): string {
  let s = "";
  for (let i = 0; i < front.length; i++) {
    const p = front[i]!;
    s +=
      String(p.fitness[0]) +
      "/" +
      String(p.fitness[1]) +
      "/" +
      String(p.violation) +
      " " +
      BitString.format(p.genome) +
      "\n";
  }
  return s;
}

console.log(String(a.front.length) + " trade-offs; capacity " + String(parcels.capacity));
for (let i = 0; i < a.front.length; i += 10) {
  const p = a.front[i]!;
  console.log("value " + String(p.fitness[0]) + " weight " + String(p.fitness[1]));
}
console.log(
  describe(a.front) === describe(b.front) && describe(a.front) === describe(c)
    ? "all three styles agree"
    : "DIFFERENT",
);

// For this repository's golden tests: a hash of the front, to the last bit.
const fp = F.make();
for (let i = 0; i < a.front.length; i++) {
  const p = a.front[i]!;
  F.addNumber(fp, p.fitness[0]!);
  F.addNumber(fp, p.fitness[1]!);
  for (let j = 0; j < p.genome.length; j++) F.addNumber(fp, p.genome[j]!);
}
fp.rounds = a.generation + 1;
console.log(F.line(fp));
