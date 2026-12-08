import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Async from "../Async.ts";
import * as GA from "../GA.ts";
import * as NSGA2 from "../NSGA2.ts";
import * as Stop from "../Stop.ts";
import * as TinyRep from "./fixtures/TinyRep.ts";

type G = Float64Array;

/** Larger first gene is better for objective 0 and worse for objective 1: every genome trades off. */
const score = (g: G): readonly number[] => [g[0]!, (1 - g[0]!) * (1 + g[1]!)];

function base(over: Partial<NSGA2.ManualConfig<G>> = {}): NSGA2.ManualConfig<G> {
  return {
    representation: TinyRep.make(2).rep,
    sense: ["maximize", "maximize"],
    populationSize: 8,
    seed: 5n,
    clock: () => 0,
    ...over,
  };
}

function sync(over: Partial<NSGA2.SyncConfig<G>> = {}): NSGA2.Nsga2<G, "sync"> {
  return NSGA2.makeExn<G>({ ...base(), fitness: score, ...over });
}

function asynchronous(
  evaluate: NSGA2.BatchEvaluator<G>,
  over: Partial<NSGA2.ManualConfig<G>> = {},
): NSGA2.Nsga2<G, "async"> {
  return NSGA2.makeAsyncExn<G>({ ...base(over), evaluate });
}

const scoreAll: NSGA2.BatchEvaluator<G> = async (batch) => batch.map(score);

/** The front as comparable text. */
function text(front: readonly NSGA2.Point<G>[]): string {
  return front.map((p) => `${p.fitness.join("/")}@${p.violation} ${p.genome.join(",")}`).join("\n");
}

/** ask + tell once with `f`, asserting success. */
function drive(
  engine: NSGA2.Nsga2<G>,
  f: (g: G) => readonly number[] = score,
  violation?: readonly number[],
): NSGA2.Step {
  const r = NSGA2.tell(engine, NSGA2.ask(engine).map(f), violation);
  assert.ok(r[0], r[0] ? "" : r[1].code);
  return r[1];
}

/** The front of an uninterrupted sync run to `generations`. */
function expected(generations: number, over: Partial<NSGA2.SyncConfig<G>> = {}): string {
  return text(NSGA2.run(sync(over), [Stop.generations(generations)]).front);
}

const untyped = <T>(x: unknown): T => x as T; // cast-ok: what an untyped caller passes

describe("NSGA2 config", () => {
  const code = (config: Partial<NSGA2.SyncConfig<G>>): string => {
    const r = NSGA2.make<G>({ ...base(), fitness: score, ...config });
    return r[0] ? "ok" : `${r[1].code} ${r[1].path}`;
  };

  it("rejects a bad sense as a Result (catches allocating tables for one objective or a typo)", () => {
    assert.equal(code({ sense: untyped(undefined) }), "missing sense");
    assert.equal(code({ sense: untyped("maximize") }), "invalid-type sense");
    assert.equal(code({ sense: ["maximize"] }), "out-of-range sense");
    assert.equal(
      code({ sense: ["maximize", untyped<GA.Sense>("max")] }),
      "invalid-choice sense[1]",
    );
  });

  it("returns the GA's own errors, without throwing (catches buffers allocated before validation)", () => {
    assert.equal(code({ populationSize: 1 }), "out-of-range populationSize");
    assert.equal(code({ populationSize: -4 }), "out-of-range populationSize");
    assert.equal(code({ representation: untyped(undefined) }), "missing representation");
    assert.equal(code({ violation: untyped(3) }), "invalid-type violation");
    assert.equal(code({ fitness: untyped(undefined) }), "missing fitness");
    assert.equal(code({ fitness: untyped(3) }), "invalid-type fitness");
    assert.equal(code({ evaluate: untyped(3) }), "invalid-type evaluate");
    assert.equal(code({ evaluate: untyped(scoreAll) }), "invalid-choice evaluate");
  });

  it("makeAsync without evaluate names Async.limitMany (catches pointing at the scalar Async.limit)", () => {
    const r = NSGA2.makeAsync<G>({ ...base(), evaluate: untyped(undefined) });
    assert.ok(!r[0]);
    assert.deepEqual([r[1].code, r[1].path], ["missing", "evaluate"]);
    assert.match(r[1].message, /Async\.limitMany/);
    assert.throws(() => NSGA2.makeAsyncExn<G>({ ...base(), evaluate: untyped(undefined) }), {
      name: "RangeError",
    });
  });

  it("makeManual builds without fitness and rejects one (catches a silently ignored fitness)", () => {
    assert.ok(NSGA2.makeManual<G>(base())[0]);
    const r = NSGA2.makeManual<G>({ ...base(), fitness: untyped(score) });
    assert.equal(r[0] ? "ok" : r[1].path, "fitness");
    assert.throws(() => NSGA2.makeManualExn<G>(base({ populationSize: 0 })), RangeError);
    assert.throws(() => sync({ populationSize: 0 }), RangeError);
  });

  it("keeps its own copy of sense (catches the run or its report following the caller's list)", () => {
    const sense: GA.Sense[] = ["maximize", "maximize"];
    const engine = sync({ sense });
    sense[0] = "minimize";
    let reported: readonly GA.Sense[] = [];
    const out = NSGA2.run(engine, [Stop.generations(3)], {
      onStart: (s) => {
        reported = s.sense;
      },
    });
    assert.equal(text(out.front), expected(3));
    assert.deepEqual(reported, ["maximize", "maximize"]);
  });
});

describe("NSGA2 front", () => {
  it("is empty before the first tell, then holds clones sorted by objective 0 best first, in the user's sense (catches canonical signs leaking)", () => {
    for (const sense of ["maximize", "minimize"] as const) {
      const engine = sync({ sense: [sense, sense], populationSize: 20 });
      assert.deepEqual(NSGA2.front(engine), []);
      const front = NSGA2.run(engine, [Stop.generations(2)]).front;
      assert.ok(front.length > 1);
      for (let i = 0; i < front.length; i++) {
        const p = front[i]!;
        assert.deepEqual(p.fitness, score(p.genome));
        if (i === 0) continue;
        const gap = p.fitness[0]! - front[i - 1]!.fitness[0]!;
        assert.ok(sense === "maximize" ? gap < 0 : gap > 0, `order at ${i} for ${sense}`);
      }
      front[0]!.genome.fill(99);
      assert.notEqual(NSGA2.front(engine)[0]!.genome[0], 99, "caller owns the genome");
    }
  });

  it("lists each fitness vector once, ordering ties on objective 0 by objective 1 (catches duplicates or a one-key sort)", () => {
    const engine = NSGA2.makeManualExn<G>(base({ sense: ["minimize", "minimize", "minimize"] }));
    const vectors = [
      [0, 2, 1],
      [0, 1, 2],
      [0, 1, 2],
      [1, 0, 3],
      [0, 2, 1],
      [9, 9, 9],
      [0, 2, 1],
      [1, 0, 3],
    ];
    NSGA2.ask(engine);
    assert.ok(NSGA2.tell(engine, vectors)[0]);
    assert.deepEqual(
      NSGA2.front(engine).map((p) => p.fitness),
      [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 3],
      ],
    );
  });

  it("copies values as they arrive, so fitness may reuse one output array (catches keeping the caller's array)", () => {
    const out = [0, 0];
    const reusing = (g: G): readonly number[] => {
      const v = score(g);
      out[0] = v[0]!;
      out[1] = v[1]!;
      return out;
    };
    assert.equal(
      text(NSGA2.run(sync({ fitness: reusing }), [Stop.generations(6)]).front),
      expected(6),
    );
  });

  it("holds only feasible points once any exists, else the least violating (catches ignoring violation in dominance)", () => {
    const some = sync({ violation: (g) => (g[0]! > 0.5 ? g[0]! - 0.5 : 0), populationSize: 30 });
    const front = NSGA2.run(some, [Stop.generations(2)]).front;
    assert.ok(front.length > 0 && front.every((p) => p.violation === 0 && p.genome[0]! <= 0.5));
    const none = NSGA2.run(sync({ violation: (g) => 1 + g[0]! }), [Stop.generations(2)]);
    assert.ok(none.front.length === 1, "one least violation, one genome");
    assert.equal(none.violation, none.front[0]!.violation);
    assert.ok(none.violation > 0);
  });

  it("ranks an invalid genome behind every valid one, even a feasible one behind an infeasible (catches an empty front full of NaN)", () => {
    const engine = sync({
      nonFinite: "worst",
      violation: (g) => (g[0]! < 0.5 ? 0 : 1),
      fitness: (g) => (g[0]! < 0.5 ? [NaN, 1] : score(g)),
      populationSize: 20,
    });
    const out = NSGA2.run(engine, [Stop.generations(30)]);
    assert.ok(out.front.length > 0);
    assert.ok(out.front.every((p) => p.violation === 1 && p.fitness.every(Number.isFinite)));
    assert.equal(out.violation, 1);
  });

  it("is empty with NaN ideal and violation when every genome is invalid (catches reporting violation 0 or Infinity as an ideal)", () => {
    const engine = NSGA2.makeManualExn<G>(base({ nonFinite: "worst" }));
    const step = drive(engine, () => [1, Infinity]);
    assert.deepEqual([step.frontSize, step.ideal, step.violation], [0, [NaN, NaN], NaN]);
    assert.deepEqual(NSGA2.front(engine), []);
    // The first valid genomes take over.
    assert.ok(drive(engine).frontSize > 0);
    // The Outcome of a driven run says the same as a Step.
    const out = NSGA2.run(sync({ nonFinite: "worst", fitness: () => [1, Infinity] }), [
      Stop.generations(1),
    ]);
    assert.deepEqual([out.front, out.ideal, out.violation], [[], [NaN, NaN], NaN]);
  });

  it("Step reports the front's size, per-objective extremes and counters (catches an ideal taken from one point)", () => {
    for (const sense of ["maximize", "minimize"] as const) {
      const engine = NSGA2.makeManualExn<G>(base({ sense: [sense, sense], populationSize: 16 }));
      const step = drive(engine);
      const front = NSGA2.front(engine);
      assert.equal(step.frontSize, front.length);
      const pick = sense === "maximize" ? Math.max : Math.min;
      assert.deepEqual(step.ideal, [
        pick(...front.map((p) => p.fitness[0]!)),
        pick(...front.map((p) => p.fitness[1]!)),
      ]);
      assert.deepEqual([step.generation, step.evaluations, step.elapsedMs], [0, 16, 0]);
      assert.equal(drive(engine).generation, 1);
      assert.equal(NSGA2.generation(engine), 1);
      assert.equal(NSGA2.seed(engine), 5n);
    }
  });
});

describe("NSGA2 styles", () => {
  it("run, runAsync with any completion order, and ask/tell give one front (catches order-dependent copies)", async () => {
    const want = expected(5);
    const shuffled = Async.limitMany(async (g: G) => {
      await new Promise((resolve) => setTimeout(resolve, g[0]! < 0.5 ? 2 : 0));
      return score(g);
    }, 5);
    const out = await NSGA2.runAsync(asynchronous(shuffled), [Stop.generations(5)]);
    assert.equal(text(out.front), want);
    const manual = NSGA2.makeManualExn<G>(base());
    for (let g = 0; g <= 5; g++) drive(manual);
    assert.equal(text(NSGA2.front(manual)), want);
  });

  it("tell takes explicit violations over config.violation (catches dropping the argument)", () => {
    const engine = NSGA2.makeManualExn<G>(base({ violation: () => 5 }));
    assert.equal(drive(engine).violation, 5);
    const step = drive(
      engine,
      score,
      NSGA2.ask(engine).map(() => 0),
    );
    assert.equal(step.violation, 0);
  });

  it("resumes: two calls equal one, and a satisfied stop returns at once (catches state reset between calls)", () => {
    const engine = sync();
    NSGA2.run(engine, [Stop.generations(3)]);
    assert.equal(text(NSGA2.run(engine, [Stop.generations(6)]).front), expected(6));
    let steps = 0;
    const again = NSGA2.run(engine, [Stop.generations(2)], { onStep: () => void steps++ });
    assert.deepEqual([again.stopReason, again.generation, steps], ["generations", 6, 0]);
  });

  it("an evaluations budget ends at or under n whole rounds (catches counting genomes times objectives)", () => {
    const out = NSGA2.run(sync(), [Stop.evaluations(30)]);
    assert.deepEqual([out.stopReason, out.evaluations], ["evaluations", 24]);
  });

  it("a time budget uses the engine clock (catches a stop list not passed on)", () => {
    let now = 0;
    const out = NSGA2.run(sync({ clock: () => now++ }), [Stop.time(4)]);
    assert.equal(out.stopReason, "time");
  });
});

describe("NSGA2.tell errors", () => {
  it("reports the GA's codes with genome indexes and leaves the engine usable (catches component indexes or lengths)", () => {
    const engine = NSGA2.makeManualExn<G>(base());
    const code = (lists: readonly (readonly number[])[], violation?: number[]) => {
      const r = NSGA2.tell(engine, lists, violation);
      return r[0] ? "ok" : [r[1].code, r[1].index, r[1].value];
    };
    const good = (): (readonly number[])[] => NSGA2.ask(engine).map(score);
    assert.deepEqual(code([]), ["no-pending-batch", -1, 0]);
    const lists = good();
    assert.deepEqual(code(lists.slice(1)), ["length-mismatch", -1, 7]);
    assert.deepEqual(code(lists, [0]), ["length-mismatch", -1, 1]);
    assert.deepEqual(code(lists.with(3, [1, NaN])), ["non-finite", 3, NaN]);
    assert.deepEqual(code(lists.with(2, [-Infinity, 0])), ["non-finite", 2, -Infinity]);
    assert.deepEqual(code(lists, [0, -1, 0, 0, 0, 0, 0, 0]), ["invalid-violation", 1, -1]);
    assert.equal(code(lists), "ok");
    assert.equal(text(NSGA2.front(engine)), expected(0));
  });

  it("throws RangeError for a list of the wrong length (catches reading past a short list as 0)", () => {
    const engine = NSGA2.makeManualExn<G>(base());
    const lists = NSGA2.ask(engine).map(score);
    assert.throws(() => NSGA2.tell(engine, lists.with(1, [1])), /must return 2 numbers, got 1/);
    assert.throws(() => NSGA2.tell(engine, lists.with(1, [1, 2, 3])), /got 3/);
    assert.throws(() => NSGA2.tell(engine, lists.with(1, untyped(undefined))), /got undefined/);
    assert.throws(() => NSGA2.run(sync({ fitness: () => [1] }), [Stop.generations(1)]), RangeError);
  });

  it("run throws the GA's non-finite RangeError with the genome's index (catches an error naming the handle)", () => {
    let calls = 0;
    const engine = sync({ fitness: (g) => (calls++ === 3 ? [g[0]!, NaN] : score(g)) });
    assert.throws(
      () => NSGA2.run(engine, [Stop.generations(1)]),
      (e: unknown) => {
        assert.ok(e instanceof RangeError);
        assert.deepEqual(e.cause, { code: "non-finite", generation: 0, index: 3, value: NaN });
        return true;
      },
    );
  });
});

describe("NSGA2 atomicity", () => {
  it("a clock or clone that throws in tell leaves the front unchanged and the retry equal (catches ranking before commit)", () => {
    for (const culprit of ["clock", "clone"] as const) {
      let armed = false;
      const boom = new Error(culprit);
      const trip = (): void => {
        if (!armed) return;
        armed = false;
        throw boom;
      };
      const { rep } = TinyRep.make(2);
      const engine = NSGA2.makeManualExn<G>(
        base({
          // Violation decreasing by generation makes every tell a new inner best, which clones.
          representation: {
            ...rep,
            clone: (src, reuse) => {
              if (culprit === "clone") trip();
              return rep.clone(src, reuse);
            },
          },
          clock: () => {
            if (culprit === "clock") trip();
            return 0;
          },
        }),
      );
      const reference = NSGA2.makeManualExn<G>(base());
      const falling = (g: number): number[] => Array.from({ length: 8 }, () => 10 - g);
      for (let g = 0; g < 5; g++) {
        const batch = NSGA2.ask(engine);
        NSGA2.ask(reference);
        const lists = batch.map(score);
        const before = text(NSGA2.front(engine));
        armed = true;
        assert.throws(() => NSGA2.tell(engine, lists, falling(g)), boom);
        assert.equal(text(NSGA2.front(engine)), before, `${culprit} at ${g}`);
        assert.ok(NSGA2.tell(engine, lists, falling(g))[0]);
        drive(reference, score, falling(g));
        assert.equal(text(NSGA2.front(engine)), text(NSGA2.front(reference)));
      }
    }
  });

  it("a run whose fitness threw mid-batch resumes with the right values (catches a stale slot cursor)", () => {
    let calls = 0;
    const boom = new Error("flaky");
    const engine = sync({
      fitness: (g) => {
        if (++calls === 13) throw boom;
        return score(g);
      },
    });
    assert.throws(() => NSGA2.run(engine, [Stop.generations(5)]), boom);
    assert.equal(text(NSGA2.run(engine, [Stop.generations(5)]).front), expected(5));
  });
});

describe("NSGA2 run checks", () => {
  it("rejects an empty, invalid or single-best stop list (catches a silent target stop that never fires)", () => {
    const run = (until: unknown) => () => NSGA2.run(sync(), untyped(until));
    assert.throws(run([]), { name: "RangeError", message: /at least one Stop/ });
    assert.throws(run([Stop.target(1)]), { name: "RangeError", message: /until\[0\] target/ });
    assert.throws(run([Stop.generations(1), Stop.stagnation(3)]), {
      message: /until\[1\] stagnation/,
    });
    assert.throws(run([{ kind: "generations", n: -1 }]), {
      message: /NSGA2\.run: until\[0\] n must/,
    });
  });

  it("rejects the wrong kind of engine with a TypeError (catches the GA's message leaking)", async () => {
    const until = [Stop.generations(1)];
    assert.throws(() => NSGA2.run(untyped<NSGA2.Nsga2<G, "sync">>(asynchronous(scoreAll)), until), {
      name: "TypeError",
      message: /NSGA2\.run: needs a sync engine, got a async engine: use runAsync/,
    });
    await assert.rejects(NSGA2.runAsync(untyped<NSGA2.Nsga2<G, "async">>(sync()), until), {
      name: "TypeError",
      message: /got a sync engine: use run$/,
    });
    const manual = NSGA2.makeManualExn<G>(base());
    assert.throws(() => NSGA2.run(untyped<NSGA2.Nsga2<G, "sync">>(manual), until), /use ask\/tell/);
  });

  it("is busy for a second run and for tell while running, and free again in onEnd (catches two drivers on one engine)", () => {
    const engine = sync();
    const seen: unknown[] = [];
    const until = [Stop.generations(1)];
    NSGA2.run(engine, until, {
      onStep: (s) => {
        if (s.generation > 0) return;
        const told = NSGA2.tell(engine, []);
        seen.push(told[0] ? "ok" : told[1].code);
        assert.throws(() => NSGA2.run(engine, until), {
          name: "RangeError",
          cause: { code: "busy" },
        });
        seen.push("refused");
      },
      onEnd: () => seen.push(NSGA2.run(engine, [Stop.generations(2)]).generation),
    });
    assert.deepEqual(seen, ["busy", "refused", 2]);
  });
});

describe("NSGA2 refused tell", () => {
  it("a tell from inside a sync fitness is busy and leaves the batch's values alone (catches copying before refusing)", () => {
    let calls = 0;
    const codes: string[] = [];
    const engine: NSGA2.Nsga2<G, "sync"> = sync({
      fitness: (g) => {
        if (++calls === 6) {
          const told = NSGA2.tell(
            engine,
            Array.from({ length: 8 }, () => [123, 456]),
          );
          codes.push(told[0] ? "ok" : told[1].code);
        }
        return score(g);
      },
    });
    assert.equal(text(NSGA2.run(engine, [Stop.generations(2)]).front), expected(2));
    assert.deepEqual(codes, ["busy"]);
  });
});

describe("NSGA2 hooks", () => {
  it("onStart gets the user's sense and counters, onStep every round, onEnd the returned object (catches inner GA records reaching the caller)", () => {
    const log: string[] = [];
    let started: NSGA2.RunStart | undefined;
    let ended: NSGA2.Outcome<G> | undefined;
    const until = [Stop.generations(2)];
    const out = NSGA2.run(sync({ sense: ["maximize", "minimize"] }), until, {
      onStart: (s) => {
        started = s;
        log.push("start");
      },
      onStep: (s) => void log.push(`step ${s.generation}`),
      onEnd: (o) => {
        ended = o;
        log.push("end");
      },
      onError: () => log.push("error"),
    });
    assert.deepEqual(log, ["start", "step 0", "step 1", "step 2", "end"]);
    assert.deepEqual(started, {
      until,
      seed: 5n,
      sense: ["maximize", "minimize"],
      populationSize: 8,
      generation: 0,
      evaluations: 0,
      elapsedMs: 0,
    });
    assert.equal(ended, out);
    assert.deepEqual(
      [out.stopReason, out.generation, out.evaluations, out.seed, out.frontSize],
      ["generations", 2, 24, 5n, out.front.length],
    );
    assert.equal(out.ideal.length, 2);
  });

  it("stops with reason hook when onStep returns stop, through hooks too (catches a lost return value)", () => {
    const calls: string[] = [];
    const combined = NSGA2.hooks<G>(
      {
        onStart: () => calls.push("a start"),
        onStep: (s) => (s.generation === 1 ? "stop" : undefined),
        onEnd: () => calls.push("a end"),
        onError: () => calls.push("a error"),
      },
      {},
      {
        onStart: () => calls.push("b start"),
        onStep: () => void calls.push("b step"),
        onEnd: () => calls.push("b end"),
        onError: () => calls.push("b error"),
      },
    );
    const out = NSGA2.run(sync(), [Stop.generations(9)], combined);
    assert.deepEqual([out.stopReason, out.generation], ["hook", 1]);
    assert.deepEqual(calls, ["a start", "b start", "b step", "b step", "a end", "b end"]);
    calls.length = 0;
    assert.throws(() => NSGA2.run(sync({ fitness: () => [] }), [Stop.generations(1)], combined));
    assert.deepEqual(calls, ["a start", "b start", "a error", "b error"]);
    const empty = NSGA2.hooks<G>({}, {});
    assert.equal(NSGA2.run(sync(), [Stop.generations(1)], empty).stopReason, "generations");
    assert.throws(() => NSGA2.run(sync({ fitness: () => [] }), [Stop.generations(1)], empty));
  });

  it("a clone that throws while the final front is built calls onError once, not onEnd (catches a reporter left mid-line)", async () => {
    const boom = new Error("clone");
    for (const hooked of [true, false]) {
      let armed = false;
      const { rep } = TinyRep.make(2);
      const representation = {
        ...rep,
        clone: (src: G, reuse: G | undefined): G => {
          // The inner run clones its best first; the front's clones follow.
          if (armed && reuse === undefined && --left === 0) throw boom;
          return rep.clone(src, reuse);
        },
      };
      let left = 2;
      let armAt = 1;
      const log: unknown[] = [];
      const options: NSGA2.RunOptions<G> = {
        onStep: (s) => {
          if (s.generation === armAt) armed = true;
        },
        onEnd: () => log.push("end"),
        onError: hooked ? (e) => log.push(e) : undefined,
      };
      const engine = sync({ representation });
      assert.throws(() => NSGA2.run(engine, [Stop.generations(1)], options), boom);
      assert.deepEqual(log, hooked ? [boom] : []);
      armed = false;
      assert.equal(NSGA2.run(engine, [Stop.generations(2)]).generation, 2, "not left busy");
      const later = asynchronous(scoreAll, { representation });
      armAt = 0;
      left = 2;
      log.length = 0;
      await assert.rejects(NSGA2.runAsync(later, [Stop.generations(0)], options), boom);
      assert.deepEqual(log, hooked ? [boom] : []);
    }
  });

  it("a throw from onEnd propagates without onError (catches reporting one run twice)", () => {
    const boom = new Error("end");
    const log: unknown[] = [];
    const engine = sync();
    assert.throws(
      () =>
        NSGA2.run(engine, [Stop.generations(1)], {
          onEnd: () => {
            throw boom;
          },
          onError: (e) => log.push(e),
        }),
      boom,
    );
    assert.deepEqual(log, []);
    assert.equal(NSGA2.run(engine, [Stop.generations(2)]).generation, 2);
  });
});

describe("NSGA2.runAsync", () => {
  it("an abort before the first tell rejects with the reason; later it resolves with the committed front (catches telling a cut-short batch)", async () => {
    const reason = new Error("enough");
    const early = new AbortController();
    early.abort(reason);
    await assert.rejects(
      NSGA2.runAsync(asynchronous(scoreAll), [Stop.generations(3)], { signal: early.signal }),
      reason,
    );
    const late = new AbortController();
    let calls = 0;
    // limitMany leaves the unstarted genomes' lists empty when aborted.
    const evaluate = Async.limitMany(async (g: G) => {
      if (++calls === 11) late.abort(reason);
      return score(g);
    }, 1);
    const out = await NSGA2.runAsync(asynchronous(evaluate), [Stop.generations(5)], {
      signal: late.signal,
    });
    assert.deepEqual([out.stopReason, out.generation], ["aborted", 0]);
    assert.equal(text(out.front), expected(0));
  });

  it("a rejection or a short batch rejects and leaves the engine usable (catches an engine stuck busy)", async () => {
    const boom = new Error("remote");
    let fail: "no" | "reject" | "short" = "reject";
    const engine = asynchronous(async (batch) => {
      if (fail === "reject") throw boom;
      return fail === "short" ? batch.slice(1).map(score) : batch.map(score);
    });
    await assert.rejects(NSGA2.runAsync(engine, [Stop.generations(2)]), boom);
    fail = "short";
    await assert.rejects(NSGA2.runAsync(engine, [Stop.generations(2)]), /got 7 for 8/);
    fail = "no";
    const out = await NSGA2.runAsync(engine, [Stop.generations(2)]);
    assert.equal(text(out.front), expected(2));
  });

  it("refuses tell and a second runAsync while a batch is in flight (catches two drivers on one engine)", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = asynchronous(async (batch) => {
      await gate;
      return batch.map(score);
    });
    const running = NSGA2.runAsync(engine, [Stop.generations(2)]);
    const lists = NSGA2.ask(engine).map(() => [123, 456]);
    const told = NSGA2.tell(engine, lists);
    assert.equal(told[0] ? "ok" : told[1].code, "busy");
    await assert.rejects(NSGA2.runAsync(engine, [Stop.generations(2)]), {
      cause: { code: "busy" },
    });
    release();
    assert.equal(text((await running).front), expected(2));
  });
});

describe("NSGA2 on the GA seam", () => {
  it("draws what GA.makeManual with plus and tournament(2) draws (catches a different breeding or stream)", () => {
    // With nothing to prefer, both engines must breed identical batches.
    const nsga = NSGA2.makeManualExn<G>(base());
    const ga = GA.makeManualExn<G>({
      representation: TinyRep.make(2).rep,
      sense: "minimize",
      populationSize: 8,
      replacement: "plus",
      seed: 5n,
    });
    assert.deepEqual(NSGA2.ask(nsga), GA.ask(ga));
  });
});
