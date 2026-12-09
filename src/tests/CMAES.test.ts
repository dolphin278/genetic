import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Async from "../Async.ts";
import * as CMAES from "../CMAES.ts";
import * as GA from "../GA.ts";
import * as Problems from "../Problems.ts";
import * as Progress from "../Progress.ts";
import * as RealVector from "../RealVector.ts";
import * as Stop from "../Stop.ts";
import type { ConfigError, Result } from "../Result.ts";

const box = (d: number): RealVector.RealVectorConfig => RealVector.box(d, -5, 5);

function manual(over: Partial<CMAES.ManualConfig> = {}): GA.Ga<Float64Array, "manual"> {
  return CMAES.makeManualExn({ ...box(2), sense: "minimize", seed: 5n, ...over });
}

function sync(over: Partial<CMAES.SyncConfig> = {}): GA.Ga<Float64Array, "sync"> {
  return CMAES.makeExn({
    ...box(2),
    sense: "minimize",
    seed: 5n,
    fitness: Problems.sphere,
    ...over,
  });
}

const flat = (): number => 1;

/** One ask → fitness → tell round on any engine. */
function drive(es: GA.Ga<Float64Array>, f: (x: Float64Array) => number): GA.Step<Float64Array> {
  const batch = GA.ask(es);
  const out = GA.fitnessBuffer(es);
  for (let i = 0; i < batch.length; i++) out[i] = f(batch[i]!);
  const told = GA.tell(es, out);
  assert.ok(told[0]);
  return told[1];
}

function untyped(c: Record<string, unknown>): CMAES.SyncConfig {
  return c as unknown as CMAES.SyncConfig; // cast-ok: simulates an untyped caller
}

function error(r: Result<unknown, ConfigError>): [string, string] {
  assert.equal(r[0], false);
  const e = r[1] as ConfigError; // cast-ok: asserted above that this is the error branch
  return [e.code, e.path];
}

describe("CMAES config", () => {
  const good = { ...box(2), sense: "minimize", fitness: flat };

  it("rejects each bad field with its code and path (catches a field that is not validated)", () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ lower: undefined }, "invalid-type", "lower"],
      [{ lower: [], upper: [] }, "empty", "lower"],
      [{ upper: [5] }, "length-mismatch", "upper"],
      [{ upper: [5, -5] }, "out-of-range", "upper[1]"],
      [box(1001) as unknown as Record<string, unknown>, "out-of-range", "lower"], // cast-ok: spread as a record
      [{ populationSize: "10" }, "invalid-type", "populationSize"],
      [{ populationSize: NaN }, "not-finite", "populationSize"],
      [{ populationSize: 4.5 }, "not-integer", "populationSize"],
      [{ populationSize: 3 }, "out-of-range", "populationSize"],
      [{ populationSize: 100_001 }, "out-of-range", "populationSize"],
      [{ sigma: "0.3" }, "invalid-type", "sigma"],
      [{ sigma: Infinity }, "not-finite", "sigma"],
      [{ sigma: 0 }, "out-of-range", "sigma"],
      [{ sigma: 1.5 }, "out-of-range", "sigma"],
      [{ start: 3 }, "invalid-type", "start"],
      [{ start: [0] }, "length-mismatch", "start"],
      [{ start: [0, "1"] }, "invalid-type", "start[1]"],
      [{ start: [true, 0] }, "invalid-type", "start[0]"],
      [{ start: [NaN, 0] }, "not-finite", "start[0]"],
      [{ start: [-6, 0] }, "out-of-range", "start[0]"],
      [{ start: [0, 5.5] }, "out-of-range", "start[1]"],
      [{ sense: "min" }, "invalid-choice", "sense"],
      [{ fitness: undefined }, "missing", "fitness"],
      [{ evaluate: flat }, "invalid-choice", "evaluate"],
      [{ violation: 1 }, "invalid-type", "violation"],
      [{ seed: 1 }, "invalid-type", "seed"],
      [{ nonFinite: "ignore" }, "invalid-choice", "nonFinite"],
      [{ clock: 1 }, "invalid-type", "clock"],
    ];
    for (const [over, code, path] of cases) {
      assert.deepEqual(error(CMAES.make(untyped({ ...good, ...over }))), [code, path], path);
    }
  });

  it("accepts the limits: d = 1000, populationSize 4, sigma 1, start on the bounds (catches an off-by-one in a range)", () => {
    assert.ok(CMAES.make({ ...box(1000), sense: "minimize", fitness: flat })[0]);
    assert.ok(
      CMAES.make({
        ...box(2),
        sense: "minimize",
        fitness: flat,
        populationSize: 4,
        sigma: 1,
        start: [-5, 5],
      })[0],
    );
  });

  it("reports bounds before populationSize before sigma before start (catches a reordered check)", () => {
    const bad = { upper: [5], populationSize: 1, sigma: 2, start: [9, 9] };
    assert.deepEqual(error(CMAES.make(untyped({ ...good, ...bad }))), ["length-mismatch", "upper"]);
    const rest = { populationSize: 1, sigma: 2, start: [9, 9] };
    assert.deepEqual(error(CMAES.make(untyped({ ...good, ...rest })))[1], "populationSize");
    assert.deepEqual(error(CMAES.make(untyped({ ...good, sigma: 2, start: [9, 9] })))[1], "sigma");
  });

  it("makeAsync and makeManual check their own evaluation fields (catches a kind not passed through)", () => {
    const base = { ...box(2), sense: "minimize" as const };
    assert.deepEqual(error(CMAES.makeAsync(untyped(base) as unknown as CMAES.AsyncConfig)), [
      "missing",
      "evaluate",
    ]); // cast-ok: simulates an untyped caller
    assert.deepEqual(
      error(CMAES.makeManual(untyped({ ...base, fitness: flat }) as unknown as CMAES.ManualConfig)),
      ["invalid-choice", "fitness"],
    ); // cast-ok: simulates an untyped caller
  });

  it("the Exn constructors throw RangeError with the ConfigError as cause (catches a swallowed error)", () => {
    for (const make of [
      () => CMAES.makeExn({ ...box(2), sense: "minimize", fitness: flat, sigma: 2 }),
      () =>
        CMAES.makeAsyncExn({ ...box(2), sense: "minimize", evaluate: async () => {}, sigma: 2 }),
      () => CMAES.makeManualExn({ ...box(2), sense: "minimize", sigma: 2 }),
    ]) {
      assert.throws(make, (e: unknown) => e instanceof RangeError && /sigma/.test(e.message));
    }
  });

  it("defaults populationSize to 4 + floor(3 ln d) (catches a different default)", () => {
    for (const [d, lambda] of [
      [1, 4],
      [2, 6],
      [10, 10],
      [100, 17],
    ] as const) {
      assert.equal(GA.ask(CMAES.makeManualExn({ ...box(d), sense: "minimize" })).length, lambda);
    }
  });
});

describe("CMAES engine", () => {
  it("every round scores populationSize candidates, all inside the bounds (catches elitism shrinking the batch)", () => {
    const es = CMAES.makeManualExn({
      lower: [-1, 100],
      upper: [0, 101],
      sense: "minimize",
      sigma: 1,
      seed: 1n,
    });
    for (let g = 0; g < 20; g++) {
      const batch = GA.ask(es);
      assert.equal(batch.length, 6);
      for (const x of batch) assert.ok(x[0]! >= -1 && x[0]! <= 0 && x[1]! >= 100 && x[1]! <= 101);
      assert.equal(drive(es, Problems.sphere).evaluations, 6 * (g + 1));
    }
  });

  it("ask is repeatable until tell (catches a resample on a second ask)", () => {
    const es = manual();
    drive(es, Problems.sphere);
    const first = GA.ask(es).map((x) => x.join());
    assert.deepEqual(
      GA.ask(es).map((x) => x.join()),
      first,
    );
  });

  it("the same seed replays the same candidates and another seed does not (catches an unseeded draw)", () => {
    const trace = (seed: bigint): string => {
      const es = manual({ seed });
      let out = "";
      for (let g = 0; g < 5; g++) {
        out += GA.ask(es)
          .map((x) => x.join())
          .join(";");
        drive(es, Problems.sphere);
      }
      return out;
    };
    assert.equal(trace(1n), trace(1n));
    assert.notEqual(trace(1n), trace(2n));
  });

  it("maximising -f follows the same candidates as minimising f (catches ranking that ignores sense)", () => {
    const a = manual({ sense: "minimize" });
    const b = manual({ sense: "maximize" });
    for (let g = 0; g < 30; g++) {
      assert.deepEqual(
        GA.ask(b).map((x) => x.join()),
        GA.ask(a).map((x) => x.join()),
      );
      drive(a, Problems.sphere);
      drive(b, (x) => -Problems.sphere(x));
    }
  });

  it("solves 5-D Rosenbrock, a curved valley, to 1e-8 (catches an update that does not learn the covariance)", () => {
    const es = sync({ ...box(5), fitness: Problems.rosenbrock });
    const out = GA.run(es, [Stop.target(1e-8), Stop.evaluations(20_000)]);
    assert.equal(out.stopReason, "target");
  });

  it("the docstring and guide example (10-D Rosenbrock, seed 2n) reaches the target while seed 1n ends converged (catches the example seed that ends in the local minimum)", () => {
    const run = (seed: bigint): Stop.StopReason =>
      GA.run(
        CMAES.makeExn({
          ...RealVector.box(10, -5, 5),
          sense: "minimize",
          seed,
          fitness: Problems.rosenbrock,
        }),
        [Stop.target(1e-8), Stop.evaluations(100_000)],
      ).stopReason;
    assert.equal(run(2n), "target");
    assert.equal(run(1n), "converged");
  });

  it("solves a separable ellipsoid of condition 1e14 (catches a badly scaled search ending as converged while it still improves)", () => {
    const d = 10;
    const ellipsoid = (x: Float64Array): number => {
      let sum = 0;
      for (let i = 0; i < d; i++) sum += 10 ** ((14 * i) / (d - 1)) * (x[i]! - 1) ** 2;
      return sum;
    };
    for (let seed = 1n; seed <= 5n; seed++) {
      const es = sync({
        ...box(d),
        start: Array.from({ length: d }, () => 0),
        seed,
        fitness: ellipsoid,
      });
      const out = GA.run(es, [Stop.target(1e-10), Stop.evaluations(40_000)]);
      assert.equal(out.stopReason, "target", `seed ${seed}: ${out.best.fitness}`);
    }
  });

  it("follows a violation to the constrained optimum (catches violation not reaching the ranking)", () => {
    const es = sync({ violation: (x) => Math.max(0, 1 - x[0]! - x[1]!) });
    const out = GA.run(es, [Stop.generations(300)]);
    assert.equal(out.best.violation, 0);
    assert.ok(Math.abs(out.best.fitness - 0.5) < 1e-3, String(out.best.fitness));
  });

  it("nonFinite worst ranks NaN last and nonFinite error rejects it (catches nonFinite not passed through)", () => {
    const half = (x: Float64Array): number => (x[0]! < 0 ? NaN : Problems.sphere(x));
    const out = GA.run(sync({ nonFinite: "worst", fitness: half }), [Stop.generations(40)]);
    assert.ok(out.best.fitness < 1e-2, String(out.best.fitness));
    assert.throws(() => GA.run(sync({ fitness: () => NaN }), [Stop.generations(1)]), /non-finite/);
  });

  it("a clock that throws inside tell leaves the distribution untouched, so the retry matches (catches an update before the commit)", () => {
    let fail = false;
    const clock = (): number => {
      if (fail) {
        fail = false;
        throw new Error("clock");
      }
      return 0;
    };
    const a = manual({ clock });
    const b = manual({ clock: () => 0 });
    drive(a, Problems.sphere);
    drive(b, Problems.sphere);
    GA.ask(a);
    fail = true;
    assert.throws(() => drive(a, Problems.sphere), /clock/);
    for (let g = 0; g < 3; g++) {
      drive(a, Problems.sphere);
      drive(b, Problems.sphere);
      assert.deepEqual(
        GA.ask(a).map((x) => x.join()),
        GA.ask(b).map((x) => x.join()),
      );
    }
  });

  it("start places the first round around it (catches start ignored)", () => {
    const es = manual({ start: [4, -3], sigma: 0.001 });
    for (const x of GA.ask(es)) assert.ok(Math.abs(x[0]! - 4) < 0.05 && Math.abs(x[1]! + 3) < 0.05);
  });

  it("runAsync with Async.limit reaches the same result as run (catches an async-only difference)", async () => {
    const until = [Stop.target(1e-6), Stop.evaluations(5_000)];
    const a = GA.run(sync(), until);
    const es = CMAES.makeAsyncExn({
      ...box(2),
      sense: "minimize",
      seed: 5n,
      evaluate: Async.limit(async (x: Float64Array) => Problems.sphere(x), 3),
    });
    const b = await GA.runAsync(es, until);
    assert.deepEqual(
      [b.stopReason, b.evaluations, b.best.fitness],
      [a.stopReason, a.evaluations, a.best.fitness],
    );
  });
});

describe("CMAES convergence", () => {
  const long = [Stop.generations(10_000)];

  it("run ends with stopReason converged after the 20th flat round (catches the drivers ignoring convergence)", () => {
    const es = sync({ fitness: flat });
    const out = GA.run(es, long);
    assert.deepEqual([out.stopReason, out.generation, out.evaluations], ["converged", 19, 120]);
    assert.equal(GA.converged(es), true);
  });

  it("steps returns converged after yielding the last step (catches the generator running on)", () => {
    const stepper = GA.steps(sync({ fitness: flat }), long);
    let yielded = 0;
    let r = stepper.next();
    while (!r.done) {
      yielded++;
      r = stepper.next();
    }
    assert.deepEqual([yielded, r.value.stopReason], [20, "converged"]);
  });

  it("runAsync ends with converged too (catches the async loop missing the check)", async () => {
    const es = CMAES.makeAsyncExn({
      ...box(2),
      sense: "minimize",
      seed: 5n,
      evaluate: Async.limit(async () => 1, 4),
    });
    const out = await GA.runAsync(es, long);
    assert.deepEqual([out.stopReason, out.generation], ["converged", 19]);
  });

  it("an ask/tell caller sees GA.converged turn true after the same tell, and can keep asking (catches no way to observe it)", () => {
    const es = manual();
    for (let g = 0; g < 19; g++) {
      drive(es, flat);
      assert.equal(GA.converged(es), false, String(g));
    }
    drive(es, flat);
    assert.equal(GA.converged(es), true);
    for (let g = 0; g < 50; g++) {
      for (const x of GA.ask(es)) assert.ok(x.every((v) => v >= -5 && v <= 5));
      drive(es, Problems.sphere);
      assert.equal(GA.converged(es), true);
    }
  });

  it("a Stop that fires on the same step wins over converged, and a hook stop wins over both (catches converged taking priority)", () => {
    assert.equal(GA.run(sync({ fitness: flat }), [Stop.generations(19)]).stopReason, "generations");
    assert.equal(GA.run(sync({ fitness: flat }), [Stop.stagnation(19)]).stopReason, "stagnation");
    const out = GA.run(sync({ fitness: flat }), long, {
      onStep: (s) => (s.generation === 19 ? "stop" : undefined),
    });
    assert.equal(out.stopReason, "hook");
  });

  it("a converged engine run again returns at once without breeding (catches a resumed run sampling a dead search)", () => {
    const es = sync({ fitness: flat });
    GA.run(es, long);
    const again = GA.run(es, long);
    assert.deepEqual(
      [again.stopReason, again.generation, again.evaluations],
      ["converged", 19, 120],
    );
    assert.equal(GA.steps(es, long).next().done, true);
  });

  it("a listed Stop already met on a converged engine names the reason (catches converged hiding a reached budget)", () => {
    const es = sync({ fitness: flat });
    GA.run(es, long);
    assert.equal(GA.run(es, [Stop.generations(5)]).stopReason, "generations");
  });

  it("a search driven to the end of double precision converges instead of running on (catches the step-size floor missing)", () => {
    const es = sync();
    const out = GA.run(es, long);
    assert.equal(out.stopReason, "converged");
    assert.ok(out.best.fitness < 1e-18, String(out.best.fitness));
  });

  it("a plain GA engine is never converged (catches the flag leaking to every engine)", () => {
    const ga = GA.makeExn({
      representation: RealVector.makeExn(box(2)),
      sense: "minimize",
      populationSize: 6,
      seed: 1n,
      fitness: flat,
    });
    assert.equal(GA.run(ga, [Stop.generations(100)]).stopReason, "generations");
    assert.equal(GA.converged(ga), false);
  });

  it("Progress reports the reason in text and JSON (catches a reason without a message)", () => {
    for (const [format, expected] of [
      ["text", /^stopped: search converged \| round 19 /],
      ["jsonl", /^\{"v":1,"type":"end","stopReason":"converged",/],
    ] as const) {
      const lines: string[] = [];
      const reporter = Progress.reporter({ format, timing: false, write: (s) => lines.push(s) });
      GA.run(sync({ fitness: flat }), long, reporter);
      assert.match(lines[lines.length - 1]!, expected);
    }
  });
});
