// Statistical tests. Fresh seed per run, false-failure probability below
// alpha = 1e-6, replay command in the suite name. Mutant power checks:
// scripts/smoke/README.md.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as NSGA2 from "../../NSGA2.ts";
import * as Random from "../../Random.ts";
import * as RealVector from "../../RealVector.ts";
import * as Stop from "../../Stop.ts";

const seed =
  process.env["GENETIC_SEED"] === undefined
    ? Random.entropySeed()
    : BigInt(process.env["GENETIC_SEED"]);
const replay = `GENETIC_SEED=${seed} npm run test:stat`;

const D = 10;

/** ZDT1 (Zitzler, Deb, Thiele 2000): the true front is f2 = 1 - sqrt(f1) for f1 in [0, 1]. */
function zdt1(x: Float64Array): number[] {
  let s = 0;
  for (let i = 1; i < D; i++) s += x[i]!;
  const g = 1 + (9 * s) / (D - 1);
  return [x[0]!, g * (1 - Math.sqrt(x[0]! / g))];
}

/** Whether one run's front reaches both ends of [0, 1] without a large hole. */
function spreads(runSeed: bigint): boolean {
  const engine = NSGA2.makeExn({
    representation: RealVector.makeExn(RealVector.box(D, 0, 1)),
    sense: ["minimize", "minimize"],
    fitness: zdt1,
    populationSize: 40,
    seed: runSeed,
  });
  const front = NSGA2.run(engine, [Stop.generations(150)]).front;
  let gap = 0;
  for (let i = 1; i < front.length; i++) {
    gap = Math.max(gap, front[i]!.fitness[0]! - front[i - 1]!.fitness[0]!);
  }
  return front[0]!.fitness[0]! < 0.01 && front.at(-1)!.fitness[0]! > 0.92 && gap < 0.2;
}

describe(`NSGA2 statistics (${replay})`, () => {
  // One run fails with probability about 1e-4 (2 of 20 000 measured), so 3 of
  // 5 failing is about 1e-11. Without crowding a run passes about 3 % of the time.
  it("N5: the front spreads over all of ZDT1 in at least 3 of 5 runs (catches survival without crowding distance)", () => {
    let good = 0;
    for (let k = 0n; k < 5n; k++) if (spreads(seed + k)) good++;
    assert.ok(good >= 3, `${good} of 5 runs spread`);
  });
});
