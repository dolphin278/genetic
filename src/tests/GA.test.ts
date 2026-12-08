import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as GA from "../GA.ts";
import * as Stop from "../Stop.ts";
import * as Selection from "../Selection.ts";
import * as Async from "../Async.ts";
import * as TinyRep from "./fixtures/TinyRep.ts";
import * as BitString from "../BitString.ts";
import * as Permutation from "../Permutation.ts";
import * as RealVector from "../RealVector.ts";
import * as Random from "../Random.ts";
import * as Kernel from "../internal/SelectionKernel.ts";
import { type ConfigError, orThrow, type Result } from "../Result.ts";
import type { Representation } from "../Representation.ts";

type G = Float64Array;

function config(over: Partial<GA.SyncConfig<G>> = {}): GA.SyncConfig<G> {
  const { rep } = TinyRep.make(3);
  return {
    representation: rep,
    sense: "maximize",
    populationSize: 10,
    fitness: TinyRep.sum,
    seed: 11n,
    clock: () => 0,
    ...over,
  };
}

/** `config(over)` without `fitness`: the base a manual or async engine starts from. */
function baseConfig(over: Partial<GA.SyncConfig<G>> = {}): GA.ManualConfig<G> {
  const { fitness: _fitness, ...base } = config(over);
  return base;
}

/** A manual (ask/tell) engine over `config(over)`. */
function manualGa(over: Partial<GA.SyncConfig<G>> = {}): GA.Ga<G, "manual"> {
  return GA.makeManualExn(baseConfig(over));
}

/** An async engine over `config(over)` scoring with TinyRep.sum through `Async.limit`. */
function asyncGa(
  over: Partial<GA.SyncConfig<G>> = {},
  evaluate: GA.BatchEvaluator<G> = Async.limit(async (g: G) => TinyRep.sum(g), 3),
): GA.Ga<G, "async"> {
  return GA.makeAsyncExn({ ...baseConfig(over), evaluate });
}

// Untyped JavaScript callers, simulated: the runtime checks behind the types.
function syncKind(g: GA.Ga<G>): GA.Ga<G, "sync"> {
  return g as GA.Ga<G, "sync">; // cast-ok: simulates an untyped caller
}
function asyncKind(g: GA.Ga<G>): GA.Ga<G, "async"> {
  return g as GA.Ga<G, "async">; // cast-ok: simulates an untyped caller
}
function untyped(c: Record<string, unknown>): GA.SyncConfig<G> {
  return c as unknown as GA.SyncConfig<G>; // cast-ok: simulates an untyped caller
}

function configError(over: Record<string, unknown>): ConfigError {
  // Untyped input on purpose: exercises the validation JS callers rely on.
  const r = GA.make({ ...config(), ...over } as GA.SyncConfig<G>); // cast-ok: deliberately invalid config
  assert.equal(
    r[0],
    false,
    JSON.stringify(over, (_, v) => (typeof v === "bigint" ? String(v) : v)),
  );
  if (r[0]) throw new Error("unreachable");
  return r[1];
}

/** A fingerprint of an outcome for equality across driving styles. */
function fingerprint(o: GA.Outcome<G>): string {
  return [
    o.stopReason,
    o.generation,
    o.evaluations,
    o.best.fitness,
    o.best.violation,
    [...o.best.genome].join(","),
  ].join("|");
}

describe("GA.make validation (G1)", () => {
  it("reports the first bad field with code and path (catches missing validation)", () => {
    const cases: readonly [Record<string, unknown>, string, string][] = [
      [{ representation: undefined }, "missing", "representation"],
      [{ sense: "max" }, "invalid-choice", "sense"],
      [{ populationSize: 1 }, "out-of-range", "populationSize"],
      [{ populationSize: 1.5 }, "not-integer", "populationSize"],
      [{ populationSize: NaN }, "not-finite", "populationSize"],
      [{ populationSize: 2 ** 30 }, "out-of-range", "populationSize"],
      [{ seed: -1n }, "out-of-range", "seed"],
      [{ elitism: 10 }, "out-of-range", "elitism"],
      [{ elitism: -1 }, "out-of-range", "elitism"],
      [{ elitism: 0.5 }, "not-integer", "elitism"],
      [{ elitism: 1, replacement: "plus" }, "invalid-choice", "elitism"],
      [{ crossoverRate: 1.1 }, "out-of-range", "crossoverRate"],
      [{ crossoverRate: NaN }, "not-finite", "crossoverRate"],
      [{ mutationRate: -0.1 }, "out-of-range", "mutationRate"],
      [{ selection: Selection.tournament(11) }, "out-of-range", "selection.size"],
      [{ selection: Selection.rank(3) }, "out-of-range", "selection.pressure"],
      [{ replacement: "comma" }, "invalid-choice", "replacement"],
      [{ nonFinite: "ignore" }, "invalid-choice", "nonFinite"],
      [
        { initial: Array.from({ length: 11 }, () => new Float64Array(3)) },
        "length-mismatch",
        "initial",
      ],
    ];
    for (const [over, code, path] of cases) {
      const e = configError(over);
      assert.equal(e.code, code, path);
      assert.equal(e.path, path);
      assert.ok(e.message.length > 0);
    }
    // field order: sense is checked before populationSize
    assert.equal(configError({ sense: "up", populationSize: 0 }).path, "sense");
  });

  it("makeExn throws RangeError with the ConfigError as cause (catches a lost cause)", () => {
    try {
      GA.makeExn({ ...config(), populationSize: 1 });
      assert.fail("no throw");
    } catch (e) {
      assert.ok(e instanceof RangeError);
      assert.equal((e.cause as ConfigError).path, "populationSize"); // cast-ok: test reads the documented cause
    }
  });

  it("defaults: entropy seed is reported, performance.now clock, elitism 1 (catches an unreported seed)", () => {
    const ga = GA.makeExn({
      representation: TinyRep.make(2).rep,
      sense: "minimize",
      populationSize: 4,
      fitness: TinyRep.sum,
    });
    const s = GA.seed(ga);
    assert.equal(typeof s, "bigint");
    const o = GA.run(ga, [Stop.generations(2)]);
    assert.equal(o.seed, s);
    assert.ok(o.elapsedMs >= 0);
  });

  it("initial genomes are cloned into generation 0 and the rest created (catches aliasing the caller's array)", () => {
    const seedG = Float64Array.of(100, 100, 100);
    const ga = GA.makeExn(config({ initial: [seedG] }));
    const batch = GA.ask(ga);
    assert.equal(batch.length, 10);
    assert.deepEqual([...batch[0]!], [100, 100, 100]);
    assert.notEqual(batch[0], seedG);
    GA.run(ga, [Stop.generations(3)]);
    assert.deepEqual([...seedG], [100, 100, 100]);
  });
});

describe("GA ask/tell phase machine (G2)", () => {
  it("ask is idempotent until tell, tell without ask or with a wrong length is Err (catches extra draws / phase bugs)", () => {
    const ga = GA.makeExn(config());
    const b1 = GA.ask(ga);
    const b2 = GA.ask(ga);
    assert.equal(b1, b2);
    assert.equal(GA.fitnessBuffer(ga).length, 10);
    assert.deepEqual(GA.tell(ga, new Float64Array(9)), [
      false,
      { code: "length-mismatch", index: -1, value: 9 },
    ]);
    assert.deepEqual(GA.tell(ga, new Float64Array(10), new Float64Array(3)), [
      false,
      { code: "length-mismatch", index: -1, value: 3 },
    ]);
    assert.deepEqual(GA.population(ga), []);
    const buf = GA.fitnessBuffer(ga);
    for (let i = 0; i < b1.length; i++) buf[i] = TinyRep.sum(b1[i]!);
    const r = GA.tell(ga, buf);
    assert.equal(r[0], true);
    assert.deepEqual(GA.tell(ga, buf), [false, { code: "no-pending-batch", index: -1, value: 0 }]);
    assert.equal(GA.generation(ga), 0);
    // elitism 1: later batches hold N - 1 children
    assert.equal(GA.fitnessBuffer(ga).length, 9);
    const c1 = GA.ask(ga);
    const c2 = GA.ask(ga);
    assert.equal(c1, c2);
    assert.equal(c1.length, 9);
    const f = GA.fitnessBuffer(ga);
    for (let i = 0; i < c1.length; i++) f[i] = TinyRep.sum(c1[i]!);
    const s = GA.tell(ga, f);
    assert.ok(s[0]);
    if (s[0]) {
      assert.equal(s[1].generation, 1);
      assert.equal(s[1].evaluations, 19);
    }
    assert.equal(GA.generation(ga), 1);
  });

  it("a repeated ask makes no extra draws: the trajectory equals a run that asked once (catches breeding twice)", () => {
    const a = GA.makeExn(config());
    const b = GA.makeExn(config());
    for (let g = 0; g < 5; g++) {
      for (const ga of [a, b]) {
        const batch = GA.ask(ga);
        if (ga === a) GA.ask(ga);
        const f = GA.fitnessBuffer(ga);
        for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
        GA.tell(ga, f);
      }
    }
    assert.deepEqual(
      GA.population(a).map((m) => m.fitness),
      GA.population(b).map((m) => m.fitness),
    );
  });

  it("violation: Err invalid-violation for negative/NaN/Infinity; feasibility first in population (catches unvalidated violation)", () => {
    const ga = GA.makeExn(config({ populationSize: 4 }));
    GA.ask(ga);
    const f = Float64Array.of(1, 2, 3, 4);
    for (const bad of [-1, NaN, Infinity]) {
      assert.deepEqual(GA.tell(ga, f, Float64Array.of(0, bad, 0, 0)), [
        false,
        { code: "invalid-violation", index: 1, value: bad },
      ]);
    }
    const r = GA.tell(ga, f, Float64Array.of(0, 0, 2, 1));
    assert.ok(r[0]);
    if (r[0]) {
      assert.equal(r[1].best.fitness, 2);
      assert.equal(r[1].feasible, 2);
      assert.equal(r[1].worst, 1);
    }
    assert.deepEqual(
      GA.population(ga).map((m) => [m.fitness, m.violation]),
      [
        [2, 0],
        [1, 0],
        [4, 1],
        [3, 2],
      ],
    );
  });
});

describe("GA non-finite fitness (G3)", () => {
  it('"error": tell Err non-finite, run throws RangeError with cause {code, generation, index, value} (catches NaN poisoning)', () => {
    const ga = GA.makeExn(config({ populationSize: 3 }));
    GA.ask(ga);
    assert.deepEqual(GA.tell(ga, Float64Array.of(1, NaN, 2)), [
      false,
      { code: "non-finite", index: 1, value: NaN },
    ]);
    assert.deepEqual(GA.tell(ga, Float64Array.of(1, -Infinity, 2)), [
      false,
      { code: "non-finite", index: 1, value: -Infinity },
    ]);
    let calls = 0;
    const bad = GA.makeExn(config({ fitness: () => (++calls === 15 ? NaN : 1) }));
    try {
      GA.run(bad, [Stop.generations(5)]);
      assert.fail("no throw");
    } catch (e) {
      assert.ok(e instanceof RangeError);
      assert.match(e.message, /fitness returned NaN for batch index 4 at generation 1/);
      assert.deepEqual(e.cause, { code: "non-finite", generation: 1, index: 4, value: NaN });
    }
    const badV = GA.makeExn(config({ violation: () => -2 }));
    assert.throws(
      () => GA.run(badV, [Stop.generations(1)]),
      (e: unknown) => {
        assert.ok(e instanceof RangeError);
        assert.match(e.message, /violation returned -2 for batch index 0 at generation 0/);
        return true;
      },
    );
  });

  it('"worst": non-finite members are counted invalid and never best unless all are invalid (catches NaN as best)', () => {
    for (const sense of ["maximize", "minimize"] as const) {
      const ga = GA.makeExn(config({ populationSize: 4, sense, nonFinite: "worst" }));
      GA.ask(ga);
      const r = GA.tell(ga, Float64Array.of(NaN, Infinity, -Infinity, 5));
      assert.ok(r[0]);
      if (r[0]) {
        assert.equal(r[1].invalid, 3);
        assert.equal(r[1].best.fitness, 5);
        assert.equal(r[1].mean, 5);
        assert.equal(r[1].stdev, 0);
      }
    }
    const all = GA.makeExn(config({ populationSize: 2, nonFinite: "worst" }));
    GA.ask(all);
    const r = GA.tell(all, Float64Array.of(NaN, NaN));
    assert.ok(r[0]);
    if (r[0]) {
      assert.ok(Number.isNaN(r[1].bestEver.fitness));
      assert.ok(Number.isNaN(r[1].mean) && Number.isNaN(r[1].stdev) && Number.isNaN(r[1].worst));
      assert.equal(r[1].invalid, 2);
    }
    // a later valid member replaces an invalid best-ever
    const b = GA.ask(all);
    const s = GA.tell(
      all,
      Float64Array.from(b, () => -1),
    );
    assert.ok(s[0] && s[1].improved && s[1].bestEver.fitness === -1);
  });
});

describe("GA sign safety and monotonicity (G4, G6, G7)", () => {
  it("G4: minimise all-negative and maximise mixed-sign fitness complete under every selection, bestEver monotone (catches OL #1 roulette crash)", () => {
    const selections = [
      Selection.tournament(3),
      Selection.truncation(0.5),
      Selection.rank(2),
      Selection.roulette(),
    ];
    for (const selection of selections) {
      for (const [sense, f] of [
        ["minimize", (g: G) => -1000 - TinyRep.sum(g)],
        ["maximize", (g: G) => TinyRep.sum(g) - 1.5],
      ] as const) {
        const ga = GA.makeExn(config({ sense, fitness: f, selection, populationSize: 12 }));
        let prev: number | undefined;
        for (const step of GA.steps(ga, [Stop.generations(30)])) {
          const v = step.bestEver.fitness;
          if (prev !== undefined) assert.ok(sense === "minimize" ? v <= prev : v >= prev);
          prev = v;
        }
      }
    }
  });

  it("G6: Outcome.best reflects the last evaluated generation and later steps do not mutate it (catches stale final stats / aliasing)", () => {
    const ga = GA.makeExn(config());
    let last: GA.Step<G> | undefined;
    const o = GA.run(ga, [Stop.generations(20)], { onStep: (s) => void (last = s) });
    assert.ok(last !== undefined);
    assert.equal(o.best.fitness, last.bestEver.fitness);
    assert.equal(o.generation, 20);
    assert.notEqual(o.best.genome, last.bestEver.genome);
    const copy = [...o.best.genome];
    GA.run(ga, [Stop.generations(40)]);
    assert.deepEqual([...o.best.genome], copy);
  });

  it("G7: Step.bestEver.genome is byte-unchanged after 50 further generations (catches bestEver passed as reuse)", () => {
    for (const replacement of ["generational", "plus"] as const) {
      const ga = GA.makeExn(config({ replacement }));
      const first = GA.steps(ga, [Stop.generations(1)]).next();
      assert.equal(first.done, false);
      if (first.done) return;
      const kept = first.value.bestEver.genome;
      const copy = [...kept];
      GA.run(ga, [Stop.generations(51)]);
      assert.deepEqual([...kept], copy);
    }
  });

  it("population is best-first and elitism keeps the population best from getting worse (catches elite off-by-one)", () => {
    for (const over of [{ elitism: 3 }, { replacement: "plus" as const }]) {
      const ga = GA.makeExn(config(over));
      let prevBest = -Infinity;
      for (const step of GA.steps(ga, [Stop.generations(25)])) {
        assert.ok(step.best.fitness >= prevBest);
        prevBest = step.best.fitness;
        const pop = GA.population(ga);
        assert.equal(pop.length, 10);
        assert.equal(pop[0]!.fitness, step.best.fitness);
        for (let i = 1; i < pop.length; i++) assert.ok(pop[i - 1]!.fitness >= pop[i]!.fitness);
      }
    }
  });
});

function reason(until: readonly Stop.Stop[], over: Partial<GA.SyncConfig<G>> = {}): GA.Outcome<G> {
  return GA.run(GA.makeExn(config(over)), until);
}

describe("GA stops and hooks (G10)", () => {
  it("each Stop kind fires alone with the right stopReason (catches stop wiring)", () => {
    const g = reason([Stop.generations(3)]);
    assert.equal(g.stopReason, "generations");
    assert.equal(g.generation, 3);
    assert.equal(reason([Stop.generations(0)]).generation, 0);
    const e = reason([Stop.evaluations(25)]);
    assert.equal(e.stopReason, "evaluations");
    assert.equal(e.evaluations, 19); // 10 + 9; a third round (+9 = 28) would pass 25
    const t = reason([Stop.target(2.5), Stop.generations(500)]);
    assert.equal(t.stopReason, "target");
    assert.ok(t.best.fitness >= 2.5);
    const tm = reason([Stop.target(0.2), Stop.generations(500)], { sense: "minimize" });
    assert.equal(tm.stopReason, "target");
    assert.ok(tm.best.fitness <= 0.2);
    let now = 0;
    const clock = (): number => (now += 10);
    const time = reason([Stop.time(100), Stop.generations(1000)], { clock });
    assert.equal(time.stopReason, "time");
    assert.ok(time.elapsedMs >= 100);
  });

  it("target ignores an infeasible best-ever (catches feasibility skipped in target)", () => {
    const o = reason([Stop.target(-1e9), Stop.generations(5)], { violation: () => 1 });
    assert.equal(o.stopReason, "generations");
  });

  it("stagnation fires after n generations without improvement > epsilon, and resets on improvement (catches a counter never reset)", () => {
    // constant fitness: never improves after generation 0
    const flat = reason([Stop.stagnation(4), Stop.generations(100)], { fitness: () => 1 });
    assert.equal(flat.stopReason, "stagnation");
    assert.equal(flat.generation, 4);
    // a huge epsilon makes every improvement too small
    const eps = reason([Stop.stagnation(3, 1e9), Stop.generations(100)]);
    assert.equal(eps.stopReason, "stagnation");
    assert.equal(eps.generation, 3);
    // strictly improving fitness (by generation) never stagnates
    let calls = 0;
    const rising = reason([Stop.stagnation(2), Stop.generations(10)], { fitness: () => ++calls });
    assert.equal(rising.stopReason, "generations");
    // an improvement after a plateau restarts the count: flat at 1, 2, improve at 3, flat 4..6
    let g = 0;
    const late = GA.makeExn(config({ fitness: () => (g >= 3 ? 2 : 1) }));
    const lo = GA.run(late, [Stop.stagnation(3), Stop.generations(20)], {
      onStep: (s) => void (g = s.generation + 1),
    });
    assert.equal(lo.stopReason, "stagnation");
    assert.equal(lo.generation, 6);
    // becoming feasible counts as improvement
    let gen = 0;
    const feas = GA.makeExn(
      config({ fitness: () => 1, violation: () => (gen >= 3 ? 0 : 3 - gen) }),
    );
    const o = GA.run(feas, [Stop.stagnation(2), Stop.generations(10)], {
      onStep: (s) => void (gen = s.generation + 1),
    });
    assert.equal(o.stopReason, "stagnation");
    assert.equal(o.generation, 5);
  });

  it("the first firing stop in list order names the reason; hook 'stop' -> 'hook'; empty until -> RangeError; wrong engine kind -> TypeError", async () => {
    assert.equal(reason([Stop.generations(0), Stop.evaluations(1)]).stopReason, "generations");
    assert.equal(reason([Stop.evaluations(1), Stop.generations(0)]).stopReason, "evaluations");
    const ga = GA.makeExn(config());
    const o = GA.run(ga, [Stop.generations(50)], {
      onStep: (s) => (s.generation < 2 ? undefined : "stop"),
    });
    assert.equal(o.stopReason, "hook");
    assert.equal(o.generation, 2);
    assert.equal(GA.run(ga, [Stop.generations(3)], {}).generation, 3);
    assert.throws(() => GA.run(ga, []), RangeError);
    assert.throws(() => GA.steps(ga, []), RangeError);
    // @ts-expect-error deliberately outside the Stop union
    assert.throws(() => GA.run(ga, [{ kind: "forever" }]), /until\[0\] kind must be/);
    // Untyped JavaScript callers: the drivers check the engine kind at run time.
    const man = manualGa();
    assert.throws(
      () => GA.run(syncKind(man), [Stop.generations(1)]),
      /got a manual engine: use ask\/tell/,
    );
    assert.throws(() => GA.steps(syncKind(man), [Stop.generations(1)]), TypeError);
    assert.throws(() => GA.run(syncKind(asyncGa()), [Stop.generations(1)]), /use runAsync/);
    await assert.rejects(GA.runAsync(asyncKind(ga), [Stop.generations(1)]), /use run or steps/);
  });

  it("every Stop is validated when a run starts, hand-built ones included (catches NaN/negative stops running forever)", async () => {
    const ga = GA.makeExn(config());
    const bad: readonly Stop.Stop[] = [
      { kind: "time", ms: NaN },
      { kind: "time", ms: -1 },
      { kind: "generations", n: NaN },
      { kind: "generations", n: -1 },
      { kind: "evaluations", n: 0 },
      { kind: "target", fitness: NaN },
      { kind: "stagnation", generations: 0, epsilon: 0 },
      { kind: "stagnation", generations: 2, epsilon: -1 },
    ];
    for (const s of bad) {
      assert.throws(() => GA.run(ga, [Stop.generations(1), s]), /GA\.run: until\[1\]/, s.kind);
      assert.throws(() => GA.steps(ga, [s]), RangeError, s.kind);
      await assert.rejects(GA.runAsync(asyncGa(), [s]), RangeError, s.kind);
    }
    // @ts-expect-error deliberately not a Stop record
    assert.throws(() => GA.run(ga, [null]), /must be a Stop record/);
    assert.equal(GA.generation(ga), 0);
  });
});

describe("GA error recovery (G11)", () => {
  it("an operator throw propagates unchanged and the next ask continues identically to a clean run (catches half-updated state)", () => {
    for (const replacement of ["generational", "plus"] as const) {
      const clean = TinyRep.make(3);
      const faulty = TinyRep.make(3);
      const mk = (rep: GA.Config<G>["representation"]): GA.Ga<G, "sync"> =>
        GA.makeExn({ ...config({ replacement }), representation: rep });
      const a = mk(clean.rep);
      const b = mk(faulty.rep);
      const o1 = GA.run(a, [Stop.generations(5)]);
      GA.run(b, [Stop.generations(2)]);
      faulty.counters.throwAfter = 7; // inside the next breeding pass
      assert.throws(
        () => GA.run(b, [Stop.generations(5)]),
        (e: unknown) => e === TinyRep.boom,
      );
      const o2 = GA.run(b, [Stop.generations(5)]);
      assert.equal(fingerprint(o2), fingerprint(o1));
    }
  });

  it("a fitness throw propagates unchanged and a resumed run re-evaluates the same batch (catches a lost batch)", () => {
    const err = new Error("fitness down");
    let fail = false;
    const fit = (g: G): number => {
      if (fail) throw err;
      return TinyRep.sum(g);
    };
    const a = GA.makeExn(config({ fitness: fit }));
    const b = GA.makeExn(config());
    GA.run(a, [Stop.generations(2)]);
    fail = true;
    assert.throws(
      () => GA.run(a, [Stop.generations(4)]),
      (e: unknown) => e === err,
    );
    fail = false;
    assert.equal(
      fingerprint(GA.run(a, [Stop.generations(4)])),
      fingerprint(GA.run(b, [Stop.generations(4)])),
    );
  });
});

describe("GA driving styles and allocation", () => {
  it("run, steps, ask/tell and runAsync give the same Outcome for the same seed (catches driver-specific draws)", async () => {
    const until = [Stop.generations(15)];
    const viaRun = GA.run(GA.makeExn(config()), until);
    const iter = GA.steps(GA.makeExn(config()), until);
    let r = iter.next();
    while (r.done !== true) r = iter.next();
    const viaSteps = r.value;
    const manual = manualGa();
    let gen = -1;
    while (gen < 15) {
      const batch = GA.ask(manual);
      const f = GA.fitnessBuffer(manual);
      for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
      const s = GA.tell(manual, f);
      assert.ok(s[0]);
      if (s[0]) gen = s[1].generation;
    }
    const viaAsync = await GA.runAsync(asyncGa(), until);
    assert.equal(fingerprint(viaSteps), fingerprint(viaRun));
    assert.equal(fingerprint(viaAsync), fingerprint(viaRun));
    assert.deepEqual(GA.population(manual)[0]!.fitness, viaRun.best.fitness);
  });

  it("steady state allocates one genome per improvement only, for generational and plus (catches ignored reuse)", () => {
    for (const replacement of ["generational", "plus"] as const) {
      const { rep, counters } = TinyRep.make(4);
      const ga = GA.makeExn({ ...config({ replacement }), representation: rep });
      GA.run(ga, [Stop.generations(2)]);
      const before = counters.allocations;
      let improvements = 0;
      GA.run(ga, [Stop.generations(200)], { onStep: (s) => void (s.improved && improvements++) });
      // outcome clones bestEver once
      assert.equal(counters.allocations - before, improvements + 1, replacement);
    }
  });

  it("tell without a violation array applies config.violation (catches constraints silently dropped for ask/tell users)", () => {
    const ga = GA.makeExn(config({ populationSize: 3, violation: (g) => g[0]! }));
    const batch = GA.ask(ga);
    const r = GA.tell(ga, Float64Array.of(1, 2, 3));
    assert.ok(r[0]);
    const pop = GA.population(ga);
    assert.deepEqual(pop.map((m) => m.violation).toSorted(), batch.map((g) => g[0]!).toSorted());
    assert.equal(r[0] && r[1].feasible, 0);
  });

  it("violation function is evaluated per batch member by run (catches violation dropped in the driver)", () => {
    const o = GA.run(GA.makeExn(config({ violation: (g) => (g[0]! > 0.5 ? 0 : 1) })), [
      Stop.generations(10),
    ]);
    assert.equal(o.best.violation, 0);
  });

  it("plus with no variation keeps the initial best and never loses it (catches survivors chosen from offspring only)", () => {
    const ga = GA.makeExn(config({ replacement: "plus", crossoverRate: 0, mutationRate: 0 }));
    const g0 = GA.steps(ga, [Stop.generations(1)]).next();
    assert.ok(g0.done === false);
    const o = GA.run(ga, [Stop.generations(10)]);
    if (g0.done === false) assert.equal(o.best.fitness, g0.value.best.fitness);
    assert.equal(o.generation, 10);
    assert.equal(o.evaluations, 10 + 10 * 10);
  });
});

describe("GA review regressions", () => {
  it("target never fires on an invalid (non-finite) best-ever under nonFinite worst (catches target checked on fitness alone)", () => {
    const up = GA.makeExn(config({ fitness: () => Infinity, nonFinite: "worst" }));
    assert.equal(GA.run(up, [Stop.target(100), Stop.generations(3)]).stopReason, "generations");
    const down = GA.makeExn(
      config({ fitness: () => -Infinity, sense: "minimize", nonFinite: "worst" }),
    );
    assert.equal(GA.run(down, [Stop.target(0), Stop.generations(3)]).stopReason, "generations");
  });

  it("Step.mean/stdev stay finite for finite fitness near ±1.8e308 (catches Welford difference overflow)", () => {
    const vals = [1e308, -1e308, 1e308, -1e308];
    let i = 0;
    const ga = GA.makeExn(config({ populationSize: 4, fitness: () => vals[i++ % 4]! }));
    const s = GA.steps(ga, [Stop.generations(0)]).next();
    assert.ok(s.done === false);
    if (s.done === false) {
      assert.equal(s.value.mean, 0);
      assert.equal(s.value.stdev, 1e308);
    }
  });

  it("tell before the first ask is Err no-pending-batch (catches recording fitness for an unseen batch)", () => {
    const ga = manualGa();
    assert.equal(GA.fitnessBuffer(ga).length, 10);
    assert.deepEqual(GA.tell(ga, new Float64Array(10)), [
      false,
      { code: "no-pending-batch", index: -1, value: 0 },
    ]);
    GA.ask(ga);
    assert.deepEqual(GA.tell(ga, new Float64Array(9)), [
      false,
      { code: "length-mismatch", index: -1, value: 9 },
    ]);
    GA.ask(ga);
    assert.equal(GA.tell(ga, new Float64Array(10))[0], true);
  });

  it("tell scans index 0 and the last index for non-finite fitness and bad violation (catches a scan starting at 1 or stopping early)", () => {
    for (const at of [0, 2]) {
      const ga = manualGa({ populationSize: 3 });
      GA.ask(ga);
      const f = Float64Array.of(1, 2, 3);
      f[at] = NaN;
      assert.deepEqual(
        GA.tell(ga, f),
        [false, { code: "non-finite", index: at, value: NaN }],
        `fitness at ${at}`,
      );
      const v = new Float64Array(3);
      v[at] = -1;
      assert.deepEqual(GA.tell(ga, Float64Array.of(1, 2, 3), v), [
        false,
        { code: "invalid-violation", index: at, value: -1 },
      ]);
    }
  });

  it("Stop.evaluations is a budget never exceeded, tight to whole rounds, in run, steps, runAsync, resumed and manual-advanced runs, both replacements (catches overshoot by one round)", async () => {
    // The scorings an engine spent are counted by the fitness itself, so the
    // check covers the engine's own counter and the calls it really made.
    const shapes: { over: Partial<GA.SyncConfig<G>>; lambda: number }[] = [
      { over: {}, lambda: 9 }, // generational, elitism 1
      { over: { elitism: 0 }, lambda: 10 },
      { over: { elitism: 4 }, lambda: 6 },
      { over: { replacement: "plus" }, lambda: 10 },
    ];
    for (const { over, lambda } of shapes) {
      for (const n of [1, 9, 10, 11, 19, 25, 50, 57, 100]) {
        const expected = n <= 10 ? 10 : 10 + Math.floor((n - 10) / lambda) * lambda;
        const label = `${JSON.stringify(over)} n=${n}`;
        let calls = 0;
        const counting = (g: G): number => (calls++, TinyRep.sum(g));
        const o = GA.run(GA.makeExn(config({ ...over, fitness: counting })), [Stop.evaluations(n)]);
        assert.equal(o.stopReason, "evaluations", label);
        assert.equal(o.evaluations, expected, label);
        assert.equal(calls, expected, label);
        const it2 = GA.steps(GA.makeExn(config(over)), [Stop.evaluations(n)]);
        let r = it2.next();
        while (r.done !== true) r = it2.next();
        assert.equal(r.value.evaluations, expected, `steps ${label}`);
        const a = await GA.runAsync(asyncGa(over), [Stop.evaluations(n)]);
        assert.equal(a.evaluations, expected, `runAsync ${label}`);
        // Resumed: a first run spends part of the budget, a second run the rest.
        const ga = GA.makeExn(config(over));
        GA.run(ga, [Stop.generations(1)]);
        const resumed = GA.run(ga, [Stop.evaluations(n)]);
        const spent = 10 + lambda;
        const resumedExpected = spent + Math.max(0, Math.floor((n - spent) / lambda)) * lambda;
        assert.equal(resumed.evaluations, resumedExpected, `resumed ${label}`);
        assert.ok(resumed.evaluations <= Math.max(n, spent), `resumed ${label}`);
      }
    }
    // A sync engine advanced by hand with ask/tell, then handed to run.
    const ga = GA.makeExn(config());
    const batch = GA.ask(ga);
    const f = GA.fitnessBuffer(ga);
    for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
    assert.equal(GA.tell(ga, f)[0], true);
    assert.equal(GA.run(ga, [Stop.evaluations(27)]).evaluations, 19);
  });

  it("Stop boundaries fire at equality: evaluations == n, elapsedMs == ms, maximize and minimize target == best (catches > for >=, < for <=)", () => {
    const e = reason([Stop.evaluations(19), Stop.generations(50)]); // 10 + 9
    assert.equal(e.stopReason, "evaluations");
    assert.equal(e.evaluations, 19);
    assert.equal(e.generation, 1);
    let now = 0;
    const t = reason([Stop.time(30), Stop.generations(50)], { clock: () => (now += 10) });
    // make reads 10; tells read 20, 30, 40 -> elapsed 10, 20, 30: fires at generation 2
    assert.equal(t.stopReason, "time");
    assert.equal(t.generation, 2);
    const tg = reason([Stop.target(5), Stop.generations(3)], { fitness: () => 5 });
    assert.equal(tg.stopReason, "target");
    assert.equal(tg.generation, 0);
    const tmin = reason([Stop.target(5), Stop.generations(3)], {
      sense: "minimize",
      fitness: () => 5,
    });
    assert.equal(tmin.stopReason, "target");
    assert.equal(tmin.generation, 0);
  });

  it("Outcome.elapsedMs is clock() - start from the injected clock (catches a wrong sign)", () => {
    let now = 1000;
    const o = reason([Stop.generations(2)], { clock: () => (now += 1) });
    // make 1001; 3 tells 1002..1004; outcome 1005
    assert.equal(o.elapsedMs, 4);
  });

  it("runAsync stops with 'hook' when onStep returns 'stop' (catches the async hook ignored)", async () => {
    const o = await GA.runAsync(
      asyncGa({}, async (_b, out) => void out.fill(1)),
      [Stop.generations(5)],
      { onStep: () => "stop" },
    );
    assert.equal(o.stopReason, "hook");
    assert.equal(o.generation, 0);
  });

  it("make returns invalid-type for wrong JavaScript types instead of throwing (catches raw TypeErrors for JS callers)", () => {
    const { rep } = TinyRep.make(3);
    const cases: readonly [Record<string, unknown>, string, RegExp][] = [
      [{ seed: 42 }, "seed", /seed must be a bigint such as 42n, got number 42/],
      [{ seed: "42" }, "seed", /got string "42"/],
      [{ representation: [true, rep] }, "representation", /did you pass a make Result/],
      [{ representation: { ...rep, mutate: 1 } }, "representation", /function mutate/],
      [{ representation: { ...rep, create: 1 } }, "representation", /function create/],
      [{ representation: { ...rep, clone: 1 } }, "representation", /function clone/],
      [{ representation: { ...rep, crossover: 1 } }, "representation", /function crossover/],
      [{ representation: "rep" }, "representation", /function create, got string "rep"$/],
      [{ representation: null }, "representation", /got null/],
      [{ fitness: 5 }, "fitness", /fitness must be a function, got number 5/],
      [{ violation: "no" }, "violation", /violation must be a function/],
      [{ clock: 0 }, "clock", /clock must be a function/],
      [
        { populationSize: "10" },
        "populationSize",
        /populationSize must be a number, got string "10"/,
      ],
      [{ crossoverRate: "0.5" }, "crossoverRate", /got string "0.5"/],
      [
        { selection: Selection.tournament("2" as unknown as number) },
        "selection.size",
        /got string/,
      ], // cast-ok: untyped input on purpose
      [
        { selection: Selection.rank("1.5" as unknown as number) },
        "selection.pressure",
        /got string/,
      ], // cast-ok: untyped input on purpose
      [
        { selection: Selection.truncation("0.5" as unknown as number) },
        "selection.fraction",
        /got string/,
      ], // cast-ok: untyped input on purpose
    ];
    const legacy = configError({ sense: undefined, minimize: true });
    assert.equal(legacy.path, "sense");
    assert.match(legacy.message, /genetic 0.3 flags: set sense instead/);
    for (const [over, path, msg] of cases) {
      const e = configError(over);
      assert.equal(e.code, "invalid-type", path);
      assert.equal(e.path, path);
      assert.match(e.message, msg);
    }
  });
});

describe("GA 1.0 API and engine review", () => {
  it("each constructor rejects the other styles' evaluation fields for untyped callers (catches a silent manual engine)", () => {
    const base = baseConfig();
    const ev = Async.limit(async (g: G) => TinyRep.sum(g), 2);
    const cases: readonly [Result<unknown, ConfigError>, string, string][] = [
      [GA.make(untyped({ ...base })), "missing", "fitness"],
      [GA.make(untyped({ ...base, fitnes: TinyRep.sum })), "missing", "fitness"],
      [GA.make(untyped({ ...config(), evaluate: ev })), "invalid-choice", "evaluate"],
      [GA.makeAsync(untyped({ ...base }) as never), "missing", "evaluate"],
      [GA.makeAsync(untyped({ ...config(), evaluate: ev }) as never), "invalid-choice", "fitness"],
      [GA.makeAsync(untyped({ ...base, evaluate: 3 }) as never), "invalid-type", "evaluate"],
      [GA.makeManual(untyped({ ...config() }) as never), "invalid-choice", "fitness"],
      [GA.makeManual(untyped({ ...base, evaluate: ev }) as never), "invalid-choice", "evaluate"],
      [
        GA.make({ ...config(), representation: { ...TinyRep.make(3).rep, validate: 1 as never } }),
        "invalid-type",
        "representation.validate",
      ],
    ];
    for (const [r, code, path] of cases) {
      assert.equal(r[0], false, path);
      if (!r[0]) {
        const e = r[1];
        assert.equal(e.code, code, path);
        assert.equal(e.path, path);
      }
    }
    assert.throws(() => GA.makeAsyncExn(untyped({ ...base }) as never), RangeError);
    assert.throws(() => GA.makeManualExn(untyped({ ...config() }) as never), RangeError);
  });

  it("plus accepts elitism 0 and rejects only elitism > 0 (catches a rejected no-op)", () => {
    assert.equal(GA.make(config({ replacement: "plus", elitism: 0 }))[0], true);
    assert.equal(configError({ replacement: "plus", elitism: 2 }).path, "elitism");
  });

  it("the seed is stored and reported mod 2^64, and replays like the reduced seed (catches an unreduced replay handle)", () => {
    const big = GA.makeExn(config({ seed: (1n << 64n) + 5n }));
    assert.equal(GA.seed(big), 5n);
    const o = GA.run(big, [Stop.generations(3)]);
    assert.equal(o.seed, 5n);
    assert.equal(
      fingerprint(o),
      fingerprint(GA.run(GA.makeExn(config({ seed: 5n })), [Stop.generations(3)])),
    );
  });

  it("plus replacement with constant fitness still changes the population: offspring win ties (catches a frozen plateau)", () => {
    const ga = GA.makeExn(config({ replacement: "plus", fitness: () => 1 }));
    const g0 = GA.steps(ga, [Stop.generations(0)]).next();
    assert.ok(g0.done === false);
    const before = GA.population(ga).map((m) => [...m.genome].join(","));
    const offspring = new Set<G>();
    GA.run(ga, [Stop.generations(1)], {
      onStart: () => {
        for (const g of GA.ask(ga)) offspring.add(g);
      },
    });
    const after = GA.population(ga);
    assert.ok(
      after.every((m) => offspring.has(m.genome)),
      "every survivor is an offspring",
    );
    assert.notDeepEqual(
      after.map((m) => [...m.genome].join(",")),
      before,
    );
  });

  it("a resumed run whose generations/evaluations/target stop already holds returns without breeding (catches one extra generation)", async () => {
    const ga = GA.makeExn(config());
    const first = GA.run(ga, [Stop.generations(4)]);
    const events: string[] = [];
    const again = GA.run(ga, [Stop.generations(4)], {
      onStart: () => void events.push("start"),
      onStep: () => void events.push("step"),
      onEnd: (o) => void events.push(`end ${o.stopReason}`),
    });
    assert.deepEqual(events, ["start", "end generations"]);
    assert.equal(again.generation, 4);
    assert.equal(again.evaluations, first.evaluations);
    assert.equal(GA.run(ga, [Stop.evaluations(first.evaluations)]).evaluations, first.evaluations);
    assert.equal(GA.run(ga, [Stop.target(first.best.fitness)]).generation, 4);
    // not yet met: stagnation and time never short-circuit, generations then continues
    assert.equal(GA.run(ga, [Stop.stagnation(1), Stop.generations(5)]).generation, 5);
    const it2 = GA.steps(ga, [Stop.generations(5)]);
    const r = it2.next();
    assert.equal(r.done, true);
    assert.equal(r.value.generation, 5);
    const aga = asyncGa();
    await GA.runAsync(aga, [Stop.generations(3)]);
    const ar = await GA.runAsync(aga, [Stop.generations(2)]);
    assert.equal(ar.stopReason, "generations");
    assert.equal(ar.generation, 3);
  });

  it("an onStart throw goes to onError, then propagates, in run and runAsync (catches the documented hook contract)", async () => {
    const boom = new Error("start failed");
    const seen: unknown[] = [];
    const hooks: GA.RunHooks<G> = {
      onStart: () => {
        throw boom;
      },
      onError: (e) => void seen.push(e),
    };
    assert.throws(
      () => GA.run(GA.makeExn(config()), [Stop.generations(1)], hooks),
      (e) => e === boom,
    );
    await assert.rejects(GA.runAsync(asyncGa(), [Stop.generations(1)], hooks), (e) => e === boom);
    assert.deepEqual(seen, [boom, boom]);
  });

  it("run honours an abort signal between generations; before the first tell it throws the reason (catches a sync run ignoring signal)", () => {
    const ctrl = new AbortController();
    const o = GA.run(GA.makeExn(config()), [Stop.generations(50)], {
      signal: ctrl.signal,
      onStep: (s) => {
        if (s.generation === 2) ctrl.abort();
      },
    });
    assert.equal(o.stopReason, "aborted");
    assert.equal(o.generation, 2);
    const early = new AbortController();
    const reasonErr = new Error("cancelled");
    early.abort(reasonErr);
    const seen: unknown[] = [];
    assert.throws(
      () =>
        GA.run(GA.makeExn(config()), [Stop.generations(5)], {
          signal: early.signal,
          onError: (e) => void seen.push(e),
        }),
      (e) => e === reasonErr,
    );
    assert.deepEqual(seen, [reasonErr]);
  });

  it("GA.hooks calls every set in order and stops when any onStep returns 'stop' (catches a dropped hook set)", () => {
    const log: string[] = [];
    const a: GA.RunHooks<G> = {
      onStart: () => void log.push("a start"),
      onStep: (s) => void log.push(`a ${s.generation}`),
      onEnd: () => void log.push("a end"),
      onError: () => void log.push("a error"),
    };
    const b: GA.RunHooks<G> = {
      onStep: (s) => {
        log.push(`b ${s.generation}`);
        return s.generation === 1 ? "stop" : undefined;
      },
      onEnd: (o) => void log.push(`b end ${o.stopReason}`),
    };
    const o = GA.run(GA.makeExn(config()), [Stop.generations(9)], GA.hooks(a, b, {}));
    assert.equal(o.stopReason, "hook");
    assert.deepEqual(log, ["a start", "a 0", "b 0", "a 1", "b 1", "a end", "b end hook"]);
    log.length = 0;
    const boom = new Error("x");
    assert.throws(() =>
      GA.run(
        GA.makeExn(
          config({
            fitness: () => {
              throw boom;
            },
          }),
        ),
        [Stop.generations(1)],
        GA.hooks(b, a),
      ),
    );
    assert.deepEqual(log, ["a start", "a error"]);
    const none = GA.hooks<G>();
    assert.equal(GA.run(GA.makeExn(config()), [Stop.generations(1)], none).generation, 1);
  });

  it("make validates initial genomes with Representation.validate, reporting initial[i] (catches the OX/PMX/CX endless loop on a non-permutation)", () => {
    const run1 = <X>(rep: Representation<X>, initial: readonly X[]): ConfigError | undefined => {
      const r = GA.make({
        representation: rep,
        sense: "minimize",
        populationSize: 4,
        fitness: () => 0,
        seed: 1n,
        initial,
      });
      return r[0] ? undefined : r[1];
    };
    for (const kind of ["ox", "pmx", "cx"] as const) {
      const perm = Permutation.makeExn({ size: 4, crossover: { kind } });
      const dup = run1(perm, [Int32Array.of(0, 1, 2, 3), Int32Array.of(0, 0, 2, 3)]);
      assert.equal(dup?.code, "invalid-genome");
      assert.equal(dup?.path, "initial[1]");
      assert.match(dup?.message ?? "", /^initial\[1\]: must hold each of 0\.\.3 exactly once/);
      assert.match(run1(perm, [Int32Array.of(0, 1, 2)])?.message ?? "", /length 4, got 3/);
      // a valid seed population runs: the crossovers terminate
      const ok = GA.makeExn({
        representation: perm,
        sense: "minimize",
        populationSize: 4,
        fitness: (p) => p[0]!,
        seed: 1n,
        initial: [Int32Array.of(3, 2, 1, 0)],
      });
      assert.equal(GA.run(ok, [Stop.generations(3)]).generation, 3);
    }
    const bits = BitString.makeExn({ length: 3 });
    assert.equal(run1(bits, [Uint8Array.of(1, 0)])?.path, "initial[0]");
    assert.match(run1(bits, [Uint8Array.of(1, 2, 0)])?.message ?? "", /gene 1 must be 0 or 1/);
    assert.equal(run1(bits, [Uint8Array.of(1, 0, 1)]), undefined);
    const reals = RealVector.makeExn(RealVector.box(2, -1, 1));
    assert.match(run1(reals, [Float64Array.of(0)])?.message ?? "", /length 2, got 1/);
    assert.match(
      run1(reals, [Float64Array.of(0, 1.5)])?.message ?? "",
      /gene 1 must be in \[-1, 1\]/,
    );
    assert.match(run1(reals, [Float64Array.of(NaN, 0)])?.message ?? "", /gene 0/);
    assert.equal(run1(reals, [Float64Array.of(-1, 1)]), undefined);
  });

  it("Permutation clone throws on a short source instead of zero-padding it (catches a silent non-permutation)", () => {
    const perm = Permutation.makeExn({ size: 4 });
    assert.throws(() => perm.clone(Int32Array.of(1, 0), undefined), /length 4, got 2/);
    assert.throws(() => perm.clone(Int32Array.of(1, 0), new Int32Array(4)), RangeError);
  });
});

/** A one-gene representation whose gene is the genome's id; records every crossover and clone by id. */
function recordingRep(): {
  readonly rep: Representation<Float64Array>;
  readonly crossed: [number, number][];
  readonly cloned: number[];
} {
  let next = 0;
  const crossed: [number, number][] = [];
  const cloned: number[] = [];
  const rep: Representation<Float64Array> = {
    create: () => Float64Array.of(next++),
    clone: (src, reuse) => {
      cloned.push(src[0]!);
      const out = reuse ?? new Float64Array(1);
      out[0] = src[0]!;
      return out;
    },
    crossover: (a, b, _rng, reuse) => {
      crossed.push([a[0]!, b[0]!]);
      const out = reuse ?? new Float64Array(1);
      out[0] = 1000 + crossed.length;
      return out;
    },
    mutate: (g) => g,
  };
  return { rep, crossed, cloned };
}

describe("GA breeding wiring and hook-stop outcome", () => {
  // Generation 0 rows hold ids 0..n-1 with distinct fitness, so the parents the
  // engine must pair are Kernel.select over those rows on stream(seed, 1, 1).
  function expectedParents(n: number, fitness: Float64Array, seed: bigint): Int32Array {
    const viol = new Float64Array(n);
    const ord = new Int32Array(n);
    const sc = Kernel.scratch(n);
    Kernel.order(fitness, viol, n, ord, sc);
    const parents = new Int32Array(2 * n);
    const r = Random.stream(seed, 1, 1);
    Kernel.select(Selection.tournament(2), fitness, viol, ord, n, r, parents, 2 * n, sc);
    return parents;
  }

  function breedOnce(crossoverRate: number): {
    readonly parents: Int32Array;
    readonly crossed: [number, number][];
    readonly cloned: number[];
  } {
    const n = 12;
    const seed = 77n;
    const { rep, crossed, cloned } = recordingRep();
    const ga = GA.makeManualExn<Float64Array>({
      representation: rep,
      sense: "minimize",
      populationSize: n,
      seed,
      elitism: 0,
      crossoverRate,
      mutationRate: 0,
      selection: Selection.tournament(2),
      clock: () => 0,
    });
    const batch = GA.ask(ga);
    const f = GA.fitnessBuffer(ga);
    for (let i = 0; i < n; i++) f[i] = (batch[i]![0]! * 7) % n; // a permutation of 0..n-1
    assert.ok(GA.tell(ga, f)[0]);
    const fitByRow = Float64Array.from(f);
    crossed.length = 0;
    cloned.length = 0;
    GA.ask(ga);
    return { parents: expectedParents(n, fitByRow, seed), crossed, cloned };
  }

  it("crossover receives (pop[parents[2k]], pop[parents[2k+1]]) in order (catches crossover(b, a) and selfing)", () => {
    const { parents, crossed } = breedOnce(1);
    assert.equal(crossed.length, parents.length / 2);
    assert.deepEqual(
      crossed,
      Array.from({ length: crossed.length }, (_, k) => [parents[2 * k]!, parents[2 * k + 1]!]),
    );
    // positive control on the fixture: the selected pairs are not all selfed or symmetric
    assert.ok(crossed.some(([a, b]) => a !== b));
  });

  it("without crossover the child clones the first parent (catches cloning parent b)", () => {
    const { parents, cloned, crossed } = breedOnce(0);
    assert.equal(crossed.length, 0);
    assert.deepEqual(
      cloned,
      Array.from({ length: parents.length / 2 }, (_, k) => parents[2 * k]!),
    );
    assert.ok(
      cloned.some((id, k) => id !== parents[2 * k + 1]!),
      "first and second parents differ somewhere",
    );
  });

  // Elitism 0 lets the population best fall below the best-ever, so an Outcome
  // built from Step.best instead of Step.bestEver differs.
  const hookConfig = (): GA.SyncConfig<G> => config({ elitism: 0, seed: 5n, populationSize: 6 });
  const snapshot = (s: GA.Scored<G>): [number, number, number[]] => [
    s.fitness,
    s.violation,
    [...s.genome],
  ];
  const vacuityCheck = (last: GA.Step<G>): void =>
    assert.notEqual(last.best.fitness, last.bestEver.fitness, "best fell below bestEver at gen 30");

  it("run: a hook stop at generation 30 returns the last step's bestEver, not its population best (catches Outcome.best = best)", () => {
    let last: [number, number, number[]] | undefined;
    let lastStep: GA.Step<G> | undefined;
    const out = GA.run(GA.makeExn(hookConfig()), [Stop.generations(1000)], {
      onStep: (s) => {
        last = snapshot(s.bestEver);
        lastStep = s;
        return s.generation === 30 ? "stop" : undefined;
      },
    });
    assert.equal(out.stopReason, "hook");
    assert.equal(out.generation, 30);
    assert.ok(lastStep !== undefined);
    vacuityCheck(lastStep);
    assert.deepEqual(snapshot(out.best), last);
  });

  it("steps: a stop at generation 30 returns the last step's bestEver (catches Outcome.best = best)", () => {
    const it2 = GA.steps(GA.makeExn(hookConfig()), [Stop.generations(30)]);
    let r = it2.next();
    let last: [number, number, number[]] | undefined;
    let lastStep: GA.Step<G> | undefined;
    while (r.done !== true) {
      last = snapshot(r.value.bestEver);
      lastStep = r.value;
      r = it2.next();
    }
    assert.equal(r.value.generation, 30);
    assert.ok(lastStep !== undefined);
    vacuityCheck(lastStep);
    assert.deepEqual(snapshot(r.value.best), last);
  });

  it("runAsync: a hook stop at generation 30 returns the last step's bestEver (catches Outcome.best = best)", async () => {
    let last: [number, number, number[]] | undefined;
    let lastStep: GA.Step<G> | undefined;
    const out = await GA.runAsync(
      asyncGa({ elitism: 0, seed: 5n, populationSize: 6 }),
      [Stop.generations(1000)],
      {
        onStep: (s) => {
          last = snapshot(s.bestEver);
          lastStep = s;
          return s.generation === 30 ? "stop" : undefined;
        },
      },
    );
    assert.equal(out.stopReason, "hook");
    assert.ok(lastStep !== undefined);
    vacuityCheck(lastStep);
    assert.deepEqual(snapshot(out.best), last);
  });
});

describe("GA.withStrategy (the internal seam)", () => {
  type Replacement = "generational" | "plus";
  const replacements: readonly Replacement[] = ["generational", "plus"];

  function seamed(strategy: GA.Strategy<G>, over: Partial<GA.SyncConfig<G>> = {}) {
    return orThrow(GA.withStrategy<G, "sync">(config(over), "sync", strategy));
  }

  /** Writes a fresh uniform draw into every gene, recording the first of each batch. */
  function uniform(firsts: number[]): NonNullable<GA.Strategy<G>["sample"]> {
    return (batch, rng) => {
      for (let k = 0; k < batch.length; k++) {
        const g = batch[k]!;
        for (let i = 0; i < g.length; i++) g[i] = Random.float(rng);
      }
      firsts.push(batch[0]![0]!);
    };
  }

  function trace(ga: GA.Ga<G, "sync">): string {
    const out: string[] = [];
    for (const step of GA.steps(ga, [Stop.generations(6)])) {
      out.push(`${step.best.fitness} ${step.bestEver.fitness} ${step.mean} ${step.worst}`);
    }
    return out.join("\n");
  }

  it("an empty strategy runs the plain GA trajectory (catches the seam changing draws or order)", () => {
    for (const replacement of replacements) {
      const plain = trace(GA.makeExn(config({ replacement })));
      assert.equal(trace(seamed({}, { replacement })), plain, replacement);
    }
  });

  it("applies the kind's config checks and never calls the strategy on a bad config (catches a seam that skips validation)", () => {
    const strategy: GA.Strategy<G> = {
      sample: () => assert.fail("sample called"),
      rerank: () => assert.fail("rerank called"),
      update: () => assert.fail("update called"),
    };
    const size = GA.withStrategy<G, "sync">(config({ populationSize: 1 }), "sync", strategy);
    assert.equal(size[0] ? "ok" : size[1].path, "populationSize");
    const kind = GA.withStrategy<G, "manual">(config(), "manual", strategy);
    assert.equal(kind[0] ? "ok" : kind[1].path, "fitness");
  });

  it("sample draws generation 0 from stream(seed,0,0) and generation g from stream(seed,g,1) (catches reusing create's cursor or a wrong stream)", () => {
    const firsts: number[] = [];
    const ga = seamed({ sample: uniform(firsts) });
    GA.run(ga, [Stop.generations(2)]);
    assert.deepEqual(firsts, [
      Random.float(Random.stream(11n, 0, 0)),
      Random.float(Random.stream(11n, 1, 1)),
      Random.float(Random.stream(11n, 2, 1)),
    ]);
  });

  it("sample replaces breeding, gets N dead rows and leaves no elites (catches overwriting a parent, or an elite row that is never filled)", () => {
    const variants: readonly Partial<GA.SyncConfig<G>>[] = [
      {},
      { elitism: 3 },
      { replacement: "plus" },
    ];
    for (const over of variants) {
      const { rep, counters } = TinyRep.make(3);
      const live = new Set<G>();
      const lengths: number[] = [];
      const draw = uniform([]);
      const ga = orThrow(
        GA.withStrategy<G, "manual">(baseConfig({ ...over, representation: rep }), "manual", {
          sample: (batch, rng) => {
            for (const g of batch) assert.ok(!live.has(g), "a live genome was handed to sample");
            lengths.push(batch.length);
            draw(batch, rng);
          },
        }),
      );
      for (let round = 0; round < 4; round++) {
        const batch = GA.ask(ga);
        assert.equal(GA.ask(ga), batch);
        // The current population (elites and parents included) must survive breeding untouched.
        const values = GA.population(ga).map((m) => TinyRep.sum(m.genome));
        assert.deepEqual(
          values,
          GA.population(ga).map((m) => m.fitness),
        );
        const f = GA.fitnessBuffer(ga);
        for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
        assert.ok(GA.tell(ga, f)[0]);
        live.clear();
        for (const m of GA.population(ga)) {
          assert.equal(TinyRep.sum(m.genome), m.fitness);
          live.add(m.genome);
        }
      }
      assert.deepEqual(lengths, [10, 10, 10, 10]);
      assert.equal(counters.crossovers + counters.mutates, 0);
    }
  });

  it("a throwing sample is retried with the same stream (catches advancing the engine before sample returns)", () => {
    const firsts: number[] = [];
    const draw = uniform(firsts);
    let calls = 0;
    const ga = seamed({
      sample: (batch, rng) => {
        draw(batch, rng);
        if (++calls === 2) throw TinyRep.boom;
      },
    });
    assert.throws(() => GA.run(ga, [Stop.generations(1)]), TinyRep.boom);
    GA.run(ga, [Stop.generations(1)]);
    assert.equal(firsts.length, 3);
    assert.equal(firsts[2], firsts[1]);
    assert.equal(GA.generation(ga), 1);
  });

  it("rerank's score and violation decide order and survival over 2N rows under plus (catches ranking after ordering, or over N rows)", () => {
    for (const replacement of replacements) {
      const seen: number[] = [];
      // Invert the objective, and push rows with a large first gene behind the rest.
      const ga = seamed(
        {
          rerank: (raw, viol, score, rows) => {
            seen.push(rows);
            for (let r = 0; r < rows; r++) {
              score[r] = raw[r]!;
              viol[r] = raw[r]! > 2 ? 1 : 0;
            }
          },
        },
        { replacement },
      );
      GA.run(ga, [Stop.generations(5)]);
      const members = GA.population(ga);
      for (let i = 1; i < members.length; i++) {
        const a = members[i - 1]!;
        const b = members[i]!;
        assert.ok(
          a.violation < b.violation || (a.violation === b.violation && a.fitness <= b.fitness),
        );
        assert.equal(b.violation, b.fitness > 2 ? 1 : 0);
      }
      assert.deepEqual(seen, [10, ...Array(5).fill(replacement === "plus" ? 20 : 10)]);
    }
  });

  it("a rejected tell calls neither rerank nor update (catches ranking unvalidated values)", () => {
    let calls = 0;
    const ga = orThrow(
      GA.withStrategy<G, "manual">(baseConfig(), "manual", {
        rerank: () => void calls++,
        update: () => void calls++,
      }),
    );
    GA.ask(ga);
    const f = GA.fitnessBuffer(ga).fill(0);
    f[3] = NaN;
    assert.equal(GA.tell(ga, f)[0], false);
    assert.equal(GA.tell(ga, new Float64Array(3))[0], false);
    assert.equal(calls, 0);
  });

  it("update runs only for a committed tell, after rerank (catches updating before the clock or clone can throw)", () => {
    for (const failing of ["clock", "clone"] as const) {
      const { rep, counters } = TinyRep.make(3);
      let boomClock = false;
      const log: string[] = [];
      const ga = orThrow(
        GA.withStrategy<G, "manual">(
          baseConfig({
            representation: rep,
            clock: () => {
              if (boomClock) throw TinyRep.boom;
              return 0;
            },
          }),
          "manual",
          { rerank: () => void log.push("rerank"), update: () => void log.push("update") },
        ),
      );
      GA.ask(ga);
      const f = GA.fitnessBuffer(ga).fill(1);
      if (failing === "clock") boomClock = true;
      else counters.throwAfter = 1;
      assert.throws(() => GA.tell(ga, f), TinyRep.boom);
      assert.deepEqual(log, ["rerank"], failing);
      boomClock = false;
      assert.ok(GA.tell(ga, f)[0]);
      assert.deepEqual(log, ["rerank", "rerank", "update"], failing);
    }
  });

  it("update sees the rows best-first before they move, and its raw writes move with them (catches calling it after survival or the swap)", () => {
    for (const replacement of replacements) {
      const rowCounts: number[] = [];
      // Tag each row's raw value with the first gene of the genome it belongs to.
      const genomeOfRow = new Map<number, number>();
      let batch: readonly G[] = [];
      let bred = false;
      const ga = orThrow(
        GA.withStrategy<G, "manual">(baseConfig({ replacement, elitism: 0 }), "manual", {
          update: (order, raw, viol, score, rows) => {
            rowCounts.push(rows);
            for (let i = 1; i < rows; i++) {
              const a = order[i - 1]!;
              const b = order[i]!;
              assert.ok(viol[a]! <= viol[b]! && score[a]! <= score[b]!);
            }
            const offset = bred && replacement === "plus" ? 10 : 0;
            for (let r = 0; r < offset; r++) genomeOfRow.set(r, raw[r]!);
            for (let r = offset; r < rows; r++) genomeOfRow.set(r, batch[r - offset]![0]!);
            for (let r = 0; r < rows; r++) raw[r] = genomeOfRow.get(r)!;
          },
        }),
      );
      for (let round = 0; round < 4; round++) {
        bred = round > 0;
        batch = GA.ask(ga);
        const f = GA.fitnessBuffer(ga);
        for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
        assert.ok(GA.tell(ga, f)[0]);
        for (const m of GA.population(ga)) assert.equal(m.fitness, m.genome[0], replacement);
      }
      const bredRows = replacement === "plus" ? 20 : 10;
      assert.deepEqual(rowCounts, [10, bredRows, bredRows, bredRows]);
    }
  });

  it("an async engine takes a strategy too (catches the seam wired to the sync kind only)", async () => {
    let updates = 0;
    const ga = orThrow(
      GA.withStrategy<G, "async">(
        { ...baseConfig(), evaluate: Async.limit(async (g: G) => TinyRep.sum(g), 3) },
        "async",
        { update: () => void updates++ },
      ),
    );
    await GA.runAsync(ga, [Stop.generations(3)]);
    assert.equal(updates, 4);
  });
});
