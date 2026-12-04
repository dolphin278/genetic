import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as GA from "../GA.ts";
import * as Stop from "../Stop.ts";
import * as Selection from "../Selection.ts";
import * as Async from "../Async.ts";
import * as TinyRep from "./fixtures/TinyRep.ts";
import type { ConfigError } from "../Result.ts";

type G = Float64Array;

function config(over: Partial<GA.Config<G>> = {}): GA.Config<G> {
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

function configError(over: Record<string, unknown>): ConfigError {
  // Untyped input on purpose: exercises the validation JS callers rely on.
  const r = GA.make({ ...config(), ...over } as GA.Config<G>); // cast-ok: deliberately invalid config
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
      [{ elitism: 0, replacement: "plus" }, "invalid-choice", "elitism"],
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
    assert.deepEqual(GA.tell(ga, new Float64Array(9)), [false, "length-mismatch"]);
    assert.deepEqual(GA.tell(ga, new Float64Array(10), new Float64Array(3)), [
      false,
      "length-mismatch",
    ]);
    assert.deepEqual(GA.population(ga), []);
    const buf = GA.fitnessBuffer(ga);
    for (let i = 0; i < b1.length; i++) buf[i] = TinyRep.sum(b1[i]!);
    const r = GA.tell(ga, buf);
    assert.equal(r[0], true);
    assert.deepEqual(GA.tell(ga, buf), [false, "no-pending-batch"]);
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
      assert.deepEqual(GA.tell(ga, f, Float64Array.of(0, bad, 0, 0)), [false, "invalid-violation"]);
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
    assert.deepEqual(GA.tell(ga, Float64Array.of(1, NaN, 2)), [false, "non-finite"]);
    assert.deepEqual(GA.tell(ga, Float64Array.of(1, -Infinity, 2)), [false, "non-finite"]);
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

function reason(until: readonly Stop.Stop[], over: Partial<GA.Config<G>> = {}): GA.Outcome<G> {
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
    assert.equal(e.evaluations, 28); // 10 + 9 + 9: overshoots by < one batch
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

  it("the first firing stop in list order names the reason; hook false -> 'hook'; empty until -> RangeError; no fitness -> TypeError", () => {
    assert.equal(reason([Stop.generations(0), Stop.evaluations(1)]).stopReason, "generations");
    assert.equal(reason([Stop.evaluations(1), Stop.generations(0)]).stopReason, "evaluations");
    const ga = GA.makeExn(config());
    const o = GA.run(ga, [Stop.generations(50)], { onStep: (s) => s.generation < 2 });
    assert.equal(o.stopReason, "hook");
    assert.equal(o.generation, 2);
    assert.equal(GA.run(ga, [Stop.generations(3)], {}).generation, 3);
    assert.throws(() => GA.run(ga, []), RangeError);
    assert.throws(() => GA.steps(ga, []), RangeError);
    // @ts-expect-error deliberately outside the Stop union
    assert.throws(() => GA.run(ga, [{ kind: "forever" }]), TypeError);
    const noFit = GA.makeExn({ ...config(), fitness: undefined });
    assert.throws(() => GA.run(noFit, [Stop.generations(1)]), TypeError);
    assert.throws(() => GA.steps(noFit, [Stop.generations(1)]), TypeError);
  });
});

describe("GA error recovery (G11)", () => {
  it("an operator throw propagates unchanged and the next ask continues identically to a clean run (catches half-updated state)", () => {
    for (const replacement of ["generational", "plus"] as const) {
      const clean = TinyRep.make(3);
      const faulty = TinyRep.make(3);
      const mk = (rep: GA.Config<G>["representation"]): GA.Ga<G> =>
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
    const manual = GA.makeExn(config());
    let gen = -1;
    while (gen < 15) {
      const batch = GA.ask(manual);
      const f = GA.fitnessBuffer(manual);
      for (let i = 0; i < batch.length; i++) f[i] = TinyRep.sum(batch[i]!);
      const s = GA.tell(manual, f);
      assert.ok(s[0]);
      if (s[0]) gen = s[1].generation;
    }
    const viaAsync = await GA.runAsync(
      GA.makeExn(config()),
      Async.limit(async (g: G) => TinyRep.sum(g), 3),
      until,
    );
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
    const ga = GA.makeExn(config({ fitness: undefined }));
    assert.equal(GA.fitnessBuffer(ga).length, 10);
    assert.deepEqual(GA.tell(ga, new Float64Array(10)), [false, "no-pending-batch"]);
    GA.ask(ga);
    assert.equal(GA.tell(ga, new Float64Array(10))[0], true);
  });

  it("tell scans index 0 and the last index for non-finite fitness and bad violation (catches a scan starting at 1 or stopping early)", () => {
    for (const at of [0, 2]) {
      const ga = GA.makeExn(config({ populationSize: 3, fitness: undefined }));
      GA.ask(ga);
      const f = Float64Array.of(1, 2, 3);
      f[at] = NaN;
      assert.deepEqual(GA.tell(ga, f), [false, "non-finite"], `fitness at ${at}`);
      const v = new Float64Array(3);
      v[at] = -1;
      assert.deepEqual(GA.tell(ga, Float64Array.of(1, 2, 3), v), [false, "invalid-violation"]);
    }
  });

  it("Stop boundaries fire at equality: evaluations == n, elapsedMs == ms, maximize target == best (catches > for >=)", () => {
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
  });

  it("Outcome.elapsedMs is clock() - start from the injected clock (catches a wrong sign)", () => {
    let now = 1000;
    const o = reason([Stop.generations(2)], { clock: () => (now += 1) });
    // make 1001; 3 tells 1002..1004; outcome 1005
    assert.equal(o.elapsedMs, 4);
  });

  it("runAsync stops with 'hook' when onStep returns false (catches the async hook ignored)", async () => {
    const o = await GA.runAsync(
      GA.makeExn(config({ fitness: undefined })),
      async (_b, out) => void out.fill(1),
      [Stop.generations(5)],
      { onStep: () => false },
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
