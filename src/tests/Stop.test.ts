import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Stop from "../Stop.ts";

describe("Stop", () => {
  it("constructors build the documented records (catches a wrong kind or field)", () => {
    assert.deepEqual(Stop.generations(0), { kind: "generations", n: 0 });
    assert.deepEqual(Stop.evaluations(1), { kind: "evaluations", n: 1 });
    assert.deepEqual(Stop.target(-2.5), { kind: "target", fitness: -2.5 });
    assert.deepEqual(Stop.stagnation(3), { kind: "stagnation", generations: 3, epsilon: 0 });
    assert.deepEqual(Stop.stagnation(3, 1e-9), {
      kind: "stagnation",
      generations: 3,
      epsilon: 1e-9,
    });
    assert.deepEqual(Stop.stagnation(3, undefined), {
      kind: "stagnation",
      generations: 3,
      epsilon: 0,
    });
    assert.deepEqual(Stop.time(0.5), { kind: "time", ms: 0.5 });
  });

  it("R8: every constructor throws RangeError on NaN, negative and fractional input (catches silent infinite runs)", () => {
    const bad: readonly (() => unknown)[] = [
      () => Stop.generations(NaN),
      () => Stop.generations(-1),
      () => Stop.generations(1.5),
      () => Stop.generations(Infinity),
      () => Stop.evaluations(0),
      () => Stop.evaluations(NaN),
      () => Stop.evaluations(2.5),
      () => Stop.target(NaN),
      () => Stop.target(Infinity),
      () => Stop.target(-Infinity),
      () => Stop.stagnation(0),
      () => Stop.stagnation(1.5),
      () => Stop.stagnation(NaN),
      () => Stop.stagnation(5, -1),
      () => Stop.stagnation(5, NaN),
      () => Stop.stagnation(5, Infinity),
      () => Stop.time(0),
      () => Stop.time(-3),
      () => Stop.time(NaN),
      () => Stop.time(Infinity),
    ];
    for (const f of bad) assert.throws(f, RangeError);
  });

  it("error messages name the bad value (catches unhelpful messages)", () => {
    assert.throws(() => Stop.generations(-7), { message: /-7/ });
    assert.throws(() => Stop.stagnation(4, -0.5), { message: /-0\.5/ });
  });
});
