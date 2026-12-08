import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as GA from "../GA.ts";
import * as NSGA2 from "../NSGA2.ts";
import * as Progress from "../Progress.ts";
import * as RealVector from "../RealVector.ts";
import * as Stop from "../Stop.ts";
import * as TinyRep from "./fixtures/TinyRep.ts";

type G = Float64Array;

/** A clock that advances `stepMs` per call, so time fields are exact. */
function ticking(stepMs: number): () => number {
  let t = 0;
  return () => {
    const now = t;
    t += stepMs;
    return now;
  };
}

function engine(over: Partial<GA.SyncConfig<G>> = {}): GA.Ga<G, "sync"> {
  return GA.makeExn<G>({
    representation: TinyRep.make(3).rep,
    sense: "maximize",
    populationSize: 10,
    fitness: TinyRep.sum,
    seed: 11n,
    clock: () => 0,
    ...over,
  });
}

/** An async engine with the same settings as `engine`, scoring with `evaluate`. */
function asyncEngine(evaluate: GA.BatchEvaluator<G>): GA.Ga<G, "async"> {
  return GA.makeAsyncExn<G>({
    representation: TinyRep.make(3).rep,
    sense: "maximize",
    populationSize: 10,
    evaluate,
    seed: 11n,
    clock: () => 0,
  });
}

/** A reporter whose output is collected into `lines` (one entry per write). */
function captured(options: Progress.Options = {}): { p: Progress.Reporter; lines: string[] } {
  const lines: string[] = [];
  const p = Progress.reporter({ write: (s) => void lines.push(s), ...options });
  return { p, lines };
}

function json(line: string): Record<string, unknown> {
  const v: unknown = JSON.parse(line);
  assert.ok(typeof v === "object" && v !== null);
  return v as Record<string, unknown>; // cast-ok: test helper, checked object
}

const bogusStop = { kind: "bogus" } as unknown as Stop.Stop; // cast-ok: exercises the unreachable default

describe("GA hooks onStart/onEnd", () => {
  it("run calls onStart once before any step and onEnd once with the returned Outcome (catches a missing or duplicated end report)", () => {
    const events: string[] = [];
    let ended: GA.Outcome<G> | undefined;
    const until = [Stop.generations(3)];
    const out = GA.run(engine(), until, {
      onStart: (s) => {
        events.push(`start ${s.generation} ${s.evaluations} ${s.sense} ${s.populationSize}`);
        assert.equal(s.until, until);
        assert.equal(s.seed, 11n);
      },
      onStep: (s) => void events.push(`step ${s.generation}`),
      onEnd: (o) => {
        events.push(`end ${o.stopReason}`);
        ended = o;
      },
    });
    assert.deepEqual(events, [
      "start 0 0 maximize 10",
      "step 0",
      "step 1",
      "step 2",
      "step 3",
      "end generations",
    ]);
    assert.equal(ended, out);
  });

  it("onEnd sees the hook stop and a resumed run's onStart sees the prior counters (catches resetting state on resume)", () => {
    const ga = engine({ sense: "minimize" });
    const reasons: string[] = [];
    GA.run(ga, [Stop.generations(100)], {
      onStep: (s) => (s.generation < 2 ? undefined : "stop"),
      onEnd: (o) => void reasons.push(o.stopReason),
    });
    let start: GA.RunStart | undefined;
    GA.run(ga, [Stop.generations(4)], {
      onStart: (s) => {
        start = s;
      },
    });
    assert.deepEqual(reasons, ["hook"]);
    assert.equal(start?.generation, 2);
    assert.equal(start?.evaluations, 10 + 2 * 9);
    assert.equal(start?.sense, "minimize");
  });

  it("runAsync calls onStart/onEnd, including for a hook stop and an abort (catches an async path that skips the end report)", async () => {
    const evaluate: GA.BatchEvaluator<G> = async (batch, out) => {
      for (let i = 0; i < batch.length; i++) out[i] = TinyRep.sum(batch[i]!);
    };
    const seen: string[] = [];
    const hooks = {
      onStart: (): void => void seen.push("start"),
      onEnd: (o: GA.Outcome<G>): void => void seen.push(o.stopReason),
    };
    await GA.runAsync(asyncEngine(evaluate), [Stop.generations(2)], hooks);
    await GA.runAsync(asyncEngine(evaluate), [Stop.generations(9)], {
      ...hooks,
      onStep: () => "stop",
    });
    const ctrl = new AbortController();
    await GA.runAsync(asyncEngine(evaluate), [Stop.generations(50)], {
      ...hooks,
      signal: ctrl.signal,
      onStep: (s) => {
        if (s.generation === 1) ctrl.abort();
      },
    });
    // Abort while the evaluator is pending: the catch path.
    const ctrl2 = new AbortController();
    let calls = 0;
    const slow: GA.BatchEvaluator<G> = async (batch, out, signal) => {
      calls++;
      if (calls === 2) {
        ctrl2.abort();
        throw signal.reason;
      }
      await evaluate(batch, out, signal);
    };
    await GA.runAsync(asyncEngine(slow), [Stop.generations(50)], {
      ...hooks,
      signal: ctrl2.signal,
    });
    // Abort while the evaluator runs, evaluator resolves anyway: the post-evaluate check.
    const ctrl4 = new AbortController();
    let calls4 = 0;
    const ignoring: GA.BatchEvaluator<G> = async (batch, out, signal) => {
      calls4++;
      if (calls4 === 3) ctrl4.abort();
      await evaluate(batch, out, signal);
    };
    await GA.runAsync(asyncEngine(ignoring), [Stop.generations(50)], {
      ...hooks,
      signal: ctrl4.signal,
    });
    // Aborted before any tell: rejects, so no onEnd.
    const ctrl3 = new AbortController();
    ctrl3.abort(new Error("early"));
    await assert.rejects(
      GA.runAsync(asyncEngine(evaluate), [Stop.generations(5)], { ...hooks, signal: ctrl3.signal }),
      /early/,
    );
    assert.deepEqual(seen, [
      "start",
      "generations",
      "start",
      "hook",
      "start",
      "aborted",
      "start",
      "aborted",
      "start",
      "aborted",
      "start",
    ]);
  });

  it("a Reporter is accepted as RunHooks of any genome type (catches an API that needs a cast)", () => {
    const { p, lines } = captured({ format: "jsonl", timing: false });
    const out = GA.run(engine(), [Stop.generations(1)], p);
    assert.equal(out.stopReason, "generations");
    assert.equal(lines.length, 2); // start + end; no throttle without timing or every
  });
});

describe("Progress.reporter options", () => {
  it("rejects a bad format, every or write (catches a silent typo that reports nothing)", () => {
    const bad = (o: unknown): Progress.Options => o as Progress.Options; // cast-ok: untyped JS input
    assert.throws(() => Progress.reporter(bad({ format: "json" })), RangeError);
    assert.throws(() => Progress.reporter({ every: 0 }), RangeError);
    assert.throws(() => Progress.reporter({ every: 1.5 }), RangeError);
    assert.throws(() => Progress.reporter({ every: NaN }), { message: /NaN/ });
    assert.throws(() => Progress.reporter(bad({ write: "stderr" })), TypeError);
    assert.doesNotThrow(() => Progress.reporter());
    assert.doesNotThrow(() => Progress.reporter({ every: 1, format: "text" }));
  });

  it("auto picks text only for stderr on a terminal, and the default writer is stderr (catches JSON in a terminal or text in a log file)", () => {
    const stderr = process.stderr;
    const realWrite = stderr.write;
    const hadTty = Object.getOwnPropertyDescriptor(stderr, "isTTY");
    const got: string[] = [];
    // Capture stderr: the default writer must call process.stderr.write.
    stderr.write = ((chunk: string): boolean => {
      got.push(chunk);
      return true;
    }) as typeof stderr.write; // cast-ok: test double for an overloaded method
    try {
      Object.defineProperty(stderr, "isTTY", { value: true, configurable: true });
      GA.run(engine(), [Stop.generations(0)], Progress.reporter({ timing: false }));
      Object.defineProperty(stderr, "isTTY", { value: false, configurable: true });
      GA.run(engine(), [Stop.generations(0)], Progress.reporter({ timing: false }));
    } finally {
      stderr.write = realWrite;
      if (hadTty === undefined) Reflect.deleteProperty(stderr, "isTTY");
      else Object.defineProperty(stderr, "isTTY", hadTty);
    }
    assert.equal(got.length, 4);
    assert.match(got[0]!, /^start \| seed 11/);
    assert.match(got[1]!, /^stopped: round limit reached/);
    assert.match(got[2]!, /^\{"v":1,"type":"start"/);
    assert.match(got[3]!, /^\{"v":1,"type":"end"/);
    // A custom writer under auto gets JSON Lines even on a terminal.
    const { p, lines } = captured({ timing: false });
    GA.run(engine(), [Stop.generations(0)], p);
    assert.match(lines[0]!, /^\{/);
  });
});

describe("Progress throttle", () => {
  it("every N reports rounds 0, N, 2N and the end (catches an off-by-one cadence)", () => {
    const { p, lines } = captured({ format: "jsonl", every: 3, timing: false });
    GA.run(engine(), [Stop.generations(7)], p);
    const kinds = lines.map((l) => {
      const o = json(l);
      return o["type"] === "step" ? `step ${String(o["generation"])}` : String(o["type"]);
    });
    assert.deepEqual(kinds, ["start", "step 0", "step 3", "step 6", "end"]);
  });

  it("by default reports the first step, then at most once per engine-clock second (catches a flood of lines or none)", () => {
    // Clock reads: make 0, onStart 100 ms, step g at (g + 2) * 100 ms: a line at 200 ms,
    // then at the first step >= 1 s later (round 10), round 20 and round 30.
    const { p, lines } = captured({ format: "jsonl" });
    GA.run(engine({ clock: ticking(100) }), [Stop.generations(30)], p);
    const gens = lines
      .map((l) => json(l))
      .filter((o) => o["type"] === "step")
      .map((o) => o["generation"]);
    assert.deepEqual(gens, [0, 10, 20, 30]);
  });

  it("timing false prints no time fields and the same bytes for any clock (catches golden output that depends on speed)", () => {
    const run = (clock: () => number): string => {
      const { p, lines } = captured({ format: "text", every: 2, timing: false });
      GA.run(engine({ clock }), [Stop.generations(6), Stop.time(1e9)], p);
      const { p: q, lines: jl } = captured({ format: "jsonl", every: 2, timing: false });
      GA.run(engine({ clock }), [Stop.generations(6), Stop.time(1e9)], q);
      return lines.join("") + jl.join("");
    };
    const a = run(ticking(1));
    assert.equal(a, run(ticking(1234.5)));
    assert.doesNotMatch(a, /elapsedMs|evalsPerSec|etaMs|scored\/s|left/);
  });
});

describe("Progress figures", () => {
  it("text lines show round budget, percent, scored, best with its round, gain, speed, elapsed and ETA (catches a wrong figure)", () => {
    // Clock reads: make 0, onStart 500 ms, step g at (g + 2) * 500 ms, outcome 21.5 s.
    const { p, lines } = captured({ format: "text", every: 10 });
    GA.run(engine({ clock: ticking(500) }), [Stop.generations(40)], p);
    assert.equal(lines[0], "start | seed 11 | 10 per round | maximize | stops at: round 40\n");
    assert.match(
      lines[1]!,
      /^round 0\/40 \| 2% of budget \| 10 scored \| best [0-9.]+ \(found this round\) \| 20 scored\/s \| 1\.0s, ~20\.0s left\n$/,
    );
    // Round 0 is 1 of the 41 rounds of Stop.generations(40): 0.5 s for 1/41, so 20 s left.
    // Round 20: 21 of 41 rounds done (51%), 10 + 20*9 = 190 scored, elapsed 11 s; this call has
    // run 10.5 s for 21/41 of the budget, so 10 s left and 190 / 10.5 s = 18 scored/s.
    assert.match(
      lines[3]!,
      /^round 20\/40 \| 51% of budget \| 190 scored \| best [0-9.]+ \(found [a-z0-9 ,]+\) \| (improved by [0-9.]+|no gain) in last 10 rounds \| 18 scored\/s \| 11\.0s, ~10\.0s left\n$/,
    );
    assert.match(
      lines.at(-1)!,
      /^stopped: round limit reached \| round 40 \| 370 scored \| best .* \| 18 scored\/s \| 21\.5s \| seed 11\n$/,
    );
  });

  it("JSON Lines carry exact counters, null for unknown figures and an end record with the stop reason (catches unparsable or lossy records)", () => {
    const { p, lines } = captured({ format: "jsonl", every: 1 });
    const out = GA.run(
      engine({ clock: ticking(10) }),
      [Stop.evaluations(200), Stop.target(1e9)],
      p,
    );
    const recs = lines.map(json);
    assert.equal(recs[0]!["type"], "start");
    assert.deepEqual(recs[0]!["until"], [
      { kind: "evaluations", n: 200 },
      { kind: "target", fitness: 1e9 },
    ]);
    const first = recs[1]!;
    assert.equal(first["recentGain"], null); // fewer than 10 rounds seen
    // onStart read 10 ms, step 0 read 20 ms: 5% of 200 scorings in 10 ms -> 190 ms left.
    assert.equal(first["etaMs"], 190);
    assert.equal(first["evalsPerSec"], 1000);
    assert.equal(first["progress"], 0.05);
    const eleventh = recs[11]!; // the 11th step: a 10-round window exists
    assert.equal(eleventh["generation"], 10);
    assert.equal(typeof eleventh["recentGain"], "number");
    // recentGain is the best-ever change over exactly the last 10 rounds.
    const steps = recs.filter((o) => o["type"] === "step");
    for (let g = 10; g < steps.length; g++) {
      const now = Number(steps[g]!["best"]);
      const then = Number(steps[g - 10]!["best"]);
      assert.equal(steps[g]!["recentGain"], Math.abs(now - then), `round ${g}`);
    }
    assert.ok(steps.some((o, g) => g >= 10 && Number(o["recentGain"]) > 0)); // a non-trivial window
    const end = recs.at(-1)!;
    assert.equal(end["type"], "end");
    assert.equal(end["stopReason"], out.stopReason);
    assert.equal(end["evaluations"], out.evaluations);
    assert.equal(end["best"], out.best.fitness);
    assert.equal(end["seed"], "11");
    assert.equal(end["sinceImprovement"], Number(end["generation"]) - Number(end["improvedAt"]));
    // Terminal rate from the test clock: onStart read 10 ms with 0 scorings,
    // the outcome reads 240 ms after 199 scorings -> 199 / 0.23 s.
    assert.equal(out.evaluations, 199); // 10 + 21 * 9: a 22nd round would pass 200
    assert.equal(end["elapsedMs"], 240);
    assert.equal(end["evalsPerSec"], (199 * 1000) / (240 - 10));
    // The last step is the end of the budget: 100%, nothing left to forecast.
    const last = steps.at(-1)!;
    assert.equal(last["evaluations"], 199);
    assert.equal(last["progress"], 1);
    assert.equal(last["etaMs"], 0);
  });

  it("a scoring budget forecasts to the last whole round within it, also for a resumed call (catches an ETA that never reaches 100%)", () => {
    const { p, lines } = captured({ format: "jsonl", every: 1 });
    // Resumed after round 2 with 28 scorings; rounds of 9 reach 55 of 60.
    p.onStart({
      until: [Stop.evaluations(60)],
      seed: 1n,
      sense: "maximize",
      populationSize: 10,
      generation: 2,
      evaluations: 28,
      elapsedMs: 0,
    });
    const at = (generation: number, evaluations: number, elapsedMs: number): void =>
      p.onStep({ ...fakeStep(generation, 1), evaluations, elapsedMs });
    at(3, 37, 100);
    at(4, 46, 200);
    at(5, 46, 250); // a repeated count (no new round size) changes nothing
    at(6, 55, 300);
    const recs = lines.slice(1).map(json);
    // 9 of the 27 reachable scorings took 100 ms -> 200 ms left (not 255 from 60).
    assert.equal(recs[0]!["progress"], 37 / 55);
    assert.equal(recs[0]!["etaMs"], 200);
    assert.equal(recs[1]!["etaMs"], 100);
    assert.equal(recs[3]!["progress"], 1);
    assert.equal(recs[3]!["etaMs"], 0);
    // A budget below the population: generation 0 still runs, 10 of 5 caps at 100%.
    const small = captured({ format: "jsonl", every: 1, until: [Stop.evaluations(5)] });
    small.p.onStep(fakeStep(0, 1));
    assert.equal(json(small.lines[0]!)["progress"], 1);
  });

  it("budget fraction takes the nearest of rounds, scorings and time and caps at 100% (catches ETA from the wrong budget)", () => {
    const { p, lines } = captured({ format: "jsonl", every: 1 });
    // time 2 s at 1 s per step-read: time is the nearest budget.
    GA.run(
      engine({ clock: ticking(1000) }),
      [Stop.generations(1000), Stop.evaluations(1e6), Stop.stagnation(5), Stop.time(2000)],
      p,
    );
    const steps = lines.map(json).filter((o) => o["type"] === "step");
    assert.equal(steps[0]!["progress"], 1); // 2000/2000 at the first step
    const { p: q, lines: zero } = captured({ format: "jsonl", every: 1 });
    GA.run(engine(), [Stop.generations(0)], q);
    assert.equal(json(zero[1]!)["progress"], 1);
    const { p: r, lines: none } = captured({ format: "jsonl", every: 1 });
    GA.run(engine(), [Stop.stagnation(1)], r);
    assert.equal(json(none[1]!)["progress"], null);
  });

  it("an infeasible best says by how much and has no gain figure (catches comparing fitness across feasibility)", () => {
    const { p, lines } = captured({ format: "text", every: 12, timing: false });
    GA.run(engine({ violation: () => 2.5 }), [Stop.generations(12)], p);
    assert.match(lines[1]!, /best [0-9.]+ \(breaks rules by 2\.5\) \(found this round\)/);
    assert.doesNotMatch(lines.join(""), /in last 10 rounds/);
  });

  it("one round ago is singular and a reporter without onStart reports no find round (catches garbled text)", () => {
    // 19 of the 28 scorings the run can reach: a third round would pass 30.
    const p = captured({ format: "text", every: 1, timing: false, until: [Stop.evaluations(30)] });
    const ga = engine({ fitness: () => 1 }); // never improves after round 0
    const iter = GA.steps(ga, [Stop.generations(2)]);
    for (let r = iter.next(); !r.done; r = iter.next()) p.p.onStep(r.value);
    assert.match(
      p.lines[1]!,
      /^round 1 \| 67% of budget \| 19 scored \| best 1 \(found in round 0, 1 round ago\)\n$/,
    );
    // A fresh reporter fed a resumed engine's step never saw the improvement.
    const q = captured({ format: "jsonl", timing: false, every: 1 });
    GA.run(ga, [Stop.generations(3)], { onStep: q.p.onStep });
    assert.equal(json(q.lines[0]!)["improvedAt"], null);
    const t = captured({ format: "text", timing: false, every: 1 });
    const one = { genome: 0, fitness: 1, violation: 0 };
    t.p.onStep({
      generation: 3,
      evaluations: 3,
      elapsedMs: 0,
      best: one,
      bestEver: one,
      improved: false,
      mean: 1,
      stdev: 0,
      worst: 1,
      feasible: 1,
      invalid: 0,
    });
    assert.equal(t.lines[0], "round 3 | 3 scored | best 1\n");
  });

  it("resuming prints the resume round and measures speed and ETA from this call only (catches ETA skewed by an earlier call)", () => {
    const ga = engine({ clock: ticking(1000) });
    GA.run(ga, [Stop.generations(5)]);
    const { p, lines } = captured({ format: "text", every: 1 });
    GA.run(ga, [Stop.generations(10)], p);
    assert.match(lines[0]!, /resuming at round 5 \| stops at: round 10\n$/);
    // The first call read make 0 s, steps 1-6 s, outcome 7 s; onStart reads 8 s, step 6 reads 9 s:
    // 9 scored in 1 s, and 6/11 -> 7/11 rounds of the budget in 1 s -> 4 s left. The find round predates this call.
    assert.match(
      lines[1]!,
      /^round 6\/10 \| 63% of budget \| .* \| 9 scored\/s \| 9\.0s, ~4\.0s left\n$/,
    );
  });

  it("formats durations, large counts and extreme fitness values (catches 1e+21 split by separators and 0 for tiny scores)", () => {
    const { p, lines } = captured({ format: "text" });
    const start = (ms: number): GA.RunStart => ({
      until: [
        Stop.time(ms),
        Stop.evaluations(5),
        Stop.target(1e-7),
        Stop.stagnation(1234),
        Stop.target(-2.5e20),
      ],
      seed: 1n,
      sense: "minimize",
      populationSize: 1_234_567,
      generation: 0,
      evaluations: 0,
      elapsedMs: 0,
    });
    for (const ms of [999.4, 59_940, 61_000, 3_599_600, 7_380_000]) p.onStart(start(ms));
    assert.deepEqual(
      lines.map((l) => l.split(" | stops at: ")[1]!.split(",")[0]),
      ["999ms", "59.9s", "1m01s", "1h00m", "2h03m"],
    );
    assert.match(lines[0]!, /1,234,567 per round \| minimize/);
    assert.match(
      lines[0]!,
      /5 scored, or best reaches 0\.0000001, or 1,234 rounds without gain, or best reaches -250000000000000000000\n$/,
    );
    // A near-zero elapsed time gives a speed above 1e21: printed without separators.
    const q = captured({ format: "text", every: 1 });
    let t = 0;
    GA.run(engine({ clock: () => (t += 1e-25) }), [Stop.generations(0)], q.p);
    assert.match(q.lines.join(""), /e\+\d+ scored\/s/);
  });

  it("describes every stop reason and every stop kind in JSON (catches a missing case)", () => {
    const { p, lines } = captured({ format: "text", timing: false });
    const base = GA.run(engine(), [Stop.generations(0)]);
    for (const r of [
      "generations",
      "evaluations",
      "target",
      "stagnation",
      "time",
      "hook",
      "aborted",
    ] as const) {
      p.onEnd({ ...base, stopReason: r });
    }
    assert.deepEqual(
      lines.map((l) => l.split(" | ")[0]),
      [
        "stopped: round limit reached",
        "stopped: scoring budget used up",
        "stopped: target reached",
        "stopped: best stopped improving",
        "stopped: time limit reached",
        "stopped: onStep asked to stop",
        "stopped: aborted",
      ],
    );
    const j = captured({ format: "jsonl" });
    j.p.onStart({
      until: [
        Stop.generations(1),
        Stop.evaluations(2),
        Stop.target(3),
        Stop.stagnation(4, 0.5),
        Stop.time(6),
      ],
      seed: 9n,
      sense: "maximize",
      populationSize: 2,
      generation: 0,
      evaluations: 0,
      elapsedMs: 0,
    });
    assert.deepEqual(json(j.lines[0]!)["until"], [
      { kind: "generations", n: 1 },
      { kind: "evaluations", n: 2 },
      { kind: "target", fitness: 3 },
      { kind: "stagnation", generations: 4, epsilon: 0.5 },
      { kind: "time", ms: 6 },
    ]);
  });

  it("an unknown stop kind or reason throws instead of printing garbage (catches a non-exhaustive switch)", () => {
    const start: GA.RunStart = {
      until: [bogusStop],
      seed: 1n,
      sense: "maximize",
      populationSize: 2,
      generation: 0,
      evaluations: 0,
      elapsedMs: 0,
    };
    assert.throws(() => captured({ format: "text" }).p.onStart(start), TypeError);
    assert.throws(() => captured({ format: "jsonl", timing: false }).p.onStart(start), TypeError);
    // A bogus stop given as an option reaches the budget computation of a step line.
    const steps = GA.steps(engine(), [Stop.generations(0)]);
    const first = steps.next();
    assert.ok(!first.done);
    assert.throws(
      () => captured({ format: "jsonl", until: [bogusStop] }).p.onStep(first.value),
      TypeError,
    );
    const base = GA.run(engine(), [Stop.generations(0)]);
    const bogusReason = "bogus" as unknown as GA.Outcome<G>["stopReason"]; // cast-ok: unreachable default
    assert.throws(
      () => captured({ format: "text" }).p.onEnd({ ...base, stopReason: bogusReason }),
      TypeError,
    );
  });
});

/** A Step with only the fields the reporter reads set to meaningful values. */
function fakeStep(generation: number, fitness: number, improved = true): GA.Step<unknown> {
  const s = { genome: 0, fitness, violation: 0 };
  return {
    generation,
    evaluations: (generation + 1) * 10,
    elapsedMs: 0,
    best: s,
    bestEver: s,
    improved,
    mean: fitness,
    stdev: 0,
    worst: fitness,
    feasible: 1,
    invalid: 0,
  };
}

describe("Progress review fixes", () => {
  it("ETA equals the real time left from round 0 on, counting round 0 as one of n + 1 rounds (catches the gen/n off-by-one that doubled the first ETA)", () => {
    // Clock reads: make 0, onStart 1 s, step g at (g + 2) s; the last round (10) ends at 12 s.
    const { p, lines } = captured({ format: "jsonl", every: 1 });
    GA.run(engine({ clock: ticking(1000) }), [Stop.generations(10)], p);
    const steps = lines.map(json).filter((o) => o["type"] === "step");
    assert.equal(steps.length, 11);
    for (const s of steps) {
      const g = Number(s["generation"]);
      assert.equal(s["etaMs"], (10 - g) * 1000, `round ${g}`);
      assert.equal(s["progress"], (g + 1) / 11, `round ${g}`);
    }
  });

  it("prints gains and scores below 0.001 to 4 significant digits, never 19 (catches String(x) noise in text lines)", () => {
    const { p, lines } = captured({ format: "text", every: 1, timing: false });
    for (let g = 0; g < 10; g++) p.onStep(fakeStep(g, 0, g === 0));
    p.onStep(fakeStep(10, 0.0003805064176622963));
    assert.match(
      lines.at(-1)!,
      /best 0\.0003805 \(found this round\) \| improved by 0\.0003805 in last 10 rounds\n$/,
    );
    const q = captured({ format: "text", every: 1, timing: false });
    q.p.onStep(fakeStep(0, -0.000099996));
    q.p.onStep(fakeStep(1, 2.5e-13));
    q.p.onStep(fakeStep(2, 0));
    assert.match(q.lines[0]!, /best -0\.0001 /);
    assert.match(q.lines[1]!, /best 2\.5e-13 /);
    assert.match(q.lines[2]!, /best 0 /);
    // JSON keeps full precision.
    const j = captured({ format: "jsonl", every: 1, timing: false });
    j.p.onStep(fakeStep(0, 0.0003805064176622963));
    assert.equal(json(j.lines[0]!)["best"], 0.0003805064176622963);
  });

  it("says 'improved by' for both senses and 'no gain' for zero, never a '+' next to a falling error (catches a sign that reads as getting worse)", () => {
    const { p, lines } = captured({ format: "text", every: 12, timing: false });
    GA.run(engine({ sense: "minimize" }), [Stop.generations(12)], p);
    assert.match(lines[2]!, /\| improved by [0-9.]+ in last 10 rounds/);
    assert.doesNotMatch(lines.join(""), /\| \+/);
    const q = captured({ format: "text", every: 1, timing: false });
    for (let g = 0; g < 11; g++) q.p.onStep(fakeStep(g, 5, g === 0));
    assert.match(q.lines.at(-1)!, /\| no gain in last 10 rounds\n$/);
  });

  it("width trims step lines to fit, dropping the least useful parts first (catches 200-column lines wrapping on an 80-column terminal)", () => {
    const { p, lines } = captured({ format: "text", every: 10, width: 80 });
    GA.run(engine({ clock: ticking(500) }), [Stop.generations(40), Stop.evaluations(1e6)], p);
    const steps = lines.filter((l) => l.startsWith("round"));
    assert.equal(steps.length, 5);
    for (const l of steps) {
      assert.ok(l.length - 1 <= 80, `${String(l.length - 1)}: ${l}`);
      assert.match(l, /^round \d+\/40 \| .*best [0-9.]+/);
      assert.match(l, /left\n$|1\.0s\n$/); // time left survives the trim
    }
    // The end line drops speed, find round and scored count, but keeps the reason, best and seed.
    assert.match(
      lines.at(-1)!,
      /^stopped: round limit reached \| round 40 \| best [0-9.]+ \(\d+ rounds ago\) \| 21\.5s \| seed 11\n$/,
    );
    // A width too small for even the core keeps the core rather than printing nothing.
    const q = captured({ format: "text", every: 1, timing: false, width: 10 });
    q.p.onStep(fakeStep(0, 1));
    assert.equal(q.lines[0], "round 0 | best 1 (found this round)\n");
    assert.throws(() => Progress.reporter({ width: 0 }), RangeError);
    assert.throws(() => Progress.reporter({ width: 2.5 }), RangeError);
  });

  it("a call that throws after onStart ends with an error record, in text and JSON (catches a start with no end that looks like a run still going)", async () => {
    let n = 0;
    const boom = engine({
      fitness: (g) => {
        if (++n > 25) throw new Error("boom");
        return TinyRep.sum(g);
      },
    });
    const { p, lines } = captured({ format: "text", every: 1, timing: false });
    assert.throws(() => GA.run(boom, [Stop.generations(10)], p), /boom/);
    assert.match(
      lines.at(-1)!,
      /^stopped: error \(boom\) \| round 1 \| 19 scored \| best [0-9.]+ .*\| seed 11\n$/,
    );
    const ctrl = new AbortController();
    ctrl.abort(new Error("early"));
    const evaluate: GA.BatchEvaluator<G> = async () => {};
    const j = captured({ format: "jsonl" });
    await assert.rejects(
      GA.runAsync(asyncEngine(evaluate), [Stop.generations(5)], { ...j.p, signal: ctrl.signal }),
      /early/,
    );
    const end = json(j.lines.at(-1)!);
    assert.deepEqual(
      [end["v"], end["type"], end["stopReason"], end["error"], end["generation"], end["best"]],
      [1, "error", undefined, "early", null, null],
    );
    assert.equal(typeof end["elapsedMs"], "number");
    const t = captured({ format: "text", timing: false });
    t.p.onError("plain string");
    assert.equal(t.lines[0], "stopped: error (plain string) before the first round\n");
  });

  it("error records after steps, without onStart, and trims without a round budget keep their figures (catches lost counters in the error report)", () => {
    // JSON after steps: last round's counters; no onStart: seed null; timing: elapsed of that round.
    const j = captured({ format: "jsonl", every: 1 });
    j.p.onStep({ ...fakeStep(4, 1e-12), elapsedMs: 250 });
    j.p.onError(new Error("late"));
    const end = json(j.lines.at(-1)!);
    assert.deepEqual(
      [
        end["error"],
        end["generation"],
        end["evaluations"],
        end["best"],
        end["seed"],
        end["elapsedMs"],
      ],
      ["late", 4, 50, 1e-12, null, 250],
    );
    assert.match(j.lines[0]!, /"best":1e-12/);
    const t = captured({ format: "text", every: 1 });
    t.p.onStep({ ...fakeStep(2, 1e-12), elapsedMs: 1500 });
    assert.match(t.lines[0]!, /best 1e-12 /);
    t.p.onError(new Error("late"));
    assert.equal(
      t.lines[1],
      "stopped: error (late) | round 2 | 30 scored | best 1e-12 (found this round) | 1.5s\n",
    );
    // Only a scoring budget: the percent outlives the speed and gain when trimmed.
    const w = captured({ format: "text", every: 10, width: 90 });
    GA.run(engine({ clock: ticking(500) }), [Stop.evaluations(500)], w.p);
    const step = w.lines.find((l) => l.startsWith("round 10 "))!;
    assert.match(step, /^round 10 \| \d+% of budget \| .*best/);
    assert.doesNotMatch(step, /scored\/s/);
  });

  it("GA calls onError once with the thrown value and rethrows it, but not for a throw inside onEnd (catches a double end report)", async () => {
    const seen: unknown[] = [];
    const err = new Error("fit");
    const throwing = engine({
      fitness: () => {
        throw err;
      },
    });
    assert.throws(() =>
      GA.run(throwing, [Stop.generations(3)], { onError: (e) => void seen.push(e) }),
    );
    const endErr = new Error("in onEnd");
    assert.throws(
      () =>
        GA.run(engine(), [Stop.generations(1)], {
          onEnd: () => {
            throw endErr;
          },
          onError: (e) => void seen.push(e),
        }),
      /in onEnd/,
    );
    const bad: GA.BatchEvaluator<G> = async () => {
      throw err;
    };
    await assert.rejects(
      GA.runAsync(asyncEngine(bad), [Stop.generations(3)], { onError: (e) => void seen.push(e) }),
    );
    await assert.rejects(
      GA.runAsync(
        asyncEngine(async () => {}),
        [Stop.generations(1)],
        {
          onEnd: () => {
            throw endErr;
          },
          onError: (e) => void seen.push(e),
        },
      ),
      /in onEnd/,
    );
    assert.deepEqual(seen, [err, err]);
  });

  it("the default writer stops quietly after stderr errors (EPIPE) instead of crashing the host program (catches an unhandled 'error' event)", () => {
    const stderr = process.stderr;
    const realWrite = stderr.write;
    const hadTty = Object.getOwnPropertyDescriptor(stderr, "isTTY");
    const got: string[] = [];
    stderr.write = ((chunk: string): boolean => {
      got.push(chunk);
      return true;
    }) as typeof stderr.write; // cast-ok: test double for an overloaded method
    try {
      Object.defineProperty(stderr, "isTTY", { value: true, configurable: true });
      Object.defineProperty(stderr, "columns", { value: 45, configurable: true });
      GA.run(engine(), [Stop.generations(2)], Progress.reporter({ timing: false, every: 1 }));
      // TTY width applies to step lines by default.
      for (const l of got.filter((x) => x.startsWith("round"))) assert.ok(l.length - 1 <= 45, l);
      const before = got.length;
      assert.ok(before > 0);
      // Without a listener this emit throws, as an EPIPE does in a real pipe.
      const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
      stderr.emit("error", epipe);
      GA.run(engine(), [Stop.generations(2)], Progress.reporter({ timing: false, every: 1 }));
      assert.equal(got.length, before);
    } finally {
      stderr.write = realWrite;
      Reflect.deleteProperty(stderr, "columns");
      if (hadTty === undefined) Reflect.deleteProperty(stderr, "isTTY");
      else Object.defineProperty(stderr, "isTTY", hadTty);
    }
  });
});

describe("Progress.frontReporter", () => {
  const start: NSGA2.RunStart = {
    until: [Stop.generations(10), Stop.evaluations(1_000), Stop.time(60_000)],
    seed: 9n,
    sense: ["maximize", "minimize"],
    populationSize: 100,
    generation: 0,
    evaluations: 0,
    elapsedMs: 0,
  };
  const step = (generation: number, over: Partial<NSGA2.Step> = {}): NSGA2.Step => ({
    generation,
    evaluations: 100 * (generation + 1),
    elapsedMs: 1000 * (generation + 1),
    frontSize: 12,
    ideal: [3.25, 0.5],
    violation: 0,
    ...over,
  });
  const end: NSGA2.OutcomeSummary = {
    stopReason: "evaluations",
    generation: 9,
    evaluations: 1000,
    elapsedMs: 10_000,
    seed: 9n,
    frontSize: 1200,
    ideal: [4, 0.25],
    violation: 0,
  };

  function report(options: Progress.Options): {
    p: Progress.FrontReporter;
    lines: string[];
  } {
    const lines: string[] = [];
    const p = Progress.frontReporter({ write: (s) => void lines.push(s), ...options });
    return { p, lines };
  }

  it("text lines show the front's size, ideal, speed and ETA (catches a GA-shaped line or a wrong budget)", () => {
    const { p, lines } = report({ format: "text", every: 1 });
    p.onStart(start);
    p.onStep(step(0));
    p.onStep(step(1, { violation: 2.5, frontSize: 1 }));
    p.onStep(step(2, { frontSize: 0, ideal: [NaN, NaN], violation: NaN }));
    p.onEnd(end);
    assert.deepEqual(lines, [
      "start | seed 9 | 100 per round | maximize, minimize | stops at: round 10, or 1,000 scored, or 1m00s\n",
      "round 0/10 | 10% of budget | 100 scored | front 12 | ideal 3.25, 0.5 | 100 scored/s | 1.0s, ~9.0s left\n",
      "round 1/10 | 20% of budget | 200 scored | front 1 (breaks rules by 2.5) | ideal 3.25, 0.5 | 100 scored/s | 2.0s, ~8.0s left\n",
      "round 2/10 | 30% of budget | 300 scored | front empty | 100 scored/s | 3.0s, ~7.0s left\n",
      "stopped: scoring budget used up | round 9 | 1,000 scored | front 1,200 | ideal 4, 0.25 | 100 scored/s | 10.0s | seed 9\n",
    ]);
  });

  it("timing: false gives byte-stable lines with no time fields, and says it is resuming (catches a clock leaking into a golden log)", () => {
    const { p, lines } = report({ format: "text", every: 1, timing: false });
    p.onStart({ ...start, until: [Stop.evaluations(1_000)], generation: 3, evaluations: 400 });
    p.onStep(step(4));
    p.onEnd(end);
    assert.deepEqual(lines, [
      "start | seed 9 | 100 per round | maximize, minimize | resuming at round 3 | stops at: 1,000 scored\n",
      "round 4 | 50% of budget | 500 scored | front 12 | ideal 3.25, 0.5\n",
      "stopped: scoring budget used up | round 9 | 1,000 scored | front 1,200 | ideal 4, 0.25 | seed 9\n",
    ]);
  });

  it("JSON Lines use frontSize, ideal and senses and never a GA key with another shape (catches a consumer parsing best as a number)", () => {
    const { p, lines } = report({ format: "jsonl", every: 1 });
    p.onStart(start);
    p.onStep(step(0));
    p.onEnd(end);
    assert.deepEqual(lines, [
      '{"v":1,"type":"start","seed":"9","senses":["maximize","minimize"],"populationSize":100,"generation":0,"evaluations":0,"until":[{"kind":"generations","n":10},{"kind":"evaluations","n":1000},{"kind":"time","ms":60000}],"elapsedMs":0}\n',
      '{"v":1,"type":"step","generation":0,"evaluations":100,"frontSize":12,"ideal":[3.25,0.5],"violation":0,"progress":0.1,"elapsedMs":1000,"evalsPerSec":100,"etaMs":9000}\n',
      '{"v":1,"type":"end","stopReason":"evaluations","generation":9,"evaluations":1000,"frontSize":1200,"ideal":[4,0.25],"violation":0,"seed":"9","elapsedMs":10000,"evalsPerSec":100}\n',
    ]);
    const quiet = report({ format: "jsonl", every: 1, timing: false });
    quiet.p.onStart({ ...start, until: [Stop.generations(10)] });
    quiet.p.onStep(step(0, { ideal: [NaN, NaN], violation: NaN, frontSize: 0 }));
    quiet.p.onEnd(end);
    assert.equal(
      quiet.lines[1],
      `{"v":1,"type":"step","generation":0,"evaluations":100,"frontSize":0,"ideal":[null,null],"violation":null,"progress":${1 / 11}}\n`,
    );
    assert.ok(quiet.lines.every((l) => !l.includes("Ms") && !l.includes('"best"')));
  });

  it("reports an error before and after the first step with what it last saw (catches a crash with no terminal record)", () => {
    for (const format of ["text", "jsonl"] as const) {
      const { p, lines } = report({ format });
      p.onError("early");
      p.onStart(start);
      p.onError(new Error("start failed"));
      p.onStep(step(2, { violation: 4 }));
      p.onError(new Error("late"));
      const quiet = report({ format, timing: false });
      quiet.p.onStep(step(0));
      quiet.p.onError(new Error("no start"));
      const got = [lines[0], lines[2], lines.at(-1), quiet.lines.at(-1)];
      assert.deepEqual(
        got,
        format === "text"
          ? [
              "stopped: error (early) before the first round | 0ms\n",
              "stopped: error (start failed) before the first round | 0ms | seed 9\n",
              "stopped: error (late) | round 2 | 300 scored | front 12 (breaks rules by 4) | ideal 3.25, 0.5 | 3.0s | seed 9\n",
              "stopped: error (no start) | round 0 | 100 scored | front 12 | ideal 3.25, 0.5\n",
            ]
          : [
              '{"v":1,"type":"error","error":"early","generation":null,"evaluations":null,"frontSize":null,"ideal":null,"violation":null,"seed":null,"elapsedMs":0}\n',
              '{"v":1,"type":"error","error":"start failed","generation":null,"evaluations":null,"frontSize":null,"ideal":null,"violation":null,"seed":"9","elapsedMs":0}\n',
              '{"v":1,"type":"error","error":"late","generation":2,"evaluations":300,"frontSize":12,"ideal":[3.25,0.5],"violation":4,"seed":"9","elapsedMs":3000}\n',
              '{"v":1,"type":"error","error":"no start","generation":0,"evaluations":100,"frontSize":12,"ideal":[3.25,0.5],"violation":0,"seed":null}\n',
            ],
      );
    }
  });

  it("a narrow terminal drops parts, keeping round, front and time (catches a wrapped line)", () => {
    const wide = (width: number, rounds: boolean): string[] => {
      const { p, lines } = report({ format: "text", every: 1, width });
      p.onStart(rounds ? start : { ...start, until: [Stop.evaluations(1_000)] });
      p.onStep(step(0));
      p.onEnd(end);
      return lines.slice(1);
    };
    assert.equal(wide(1, true)[0], "round 0/10 | front 12 | 1.0s, ~9.0s left\n");
    assert.equal(
      wide(1, true)[1],
      "stopped: scoring budget used up | round 9 | front 1,200 | 10.0s | seed 9\n",
    );
    assert.equal(wide(1, false)[0], "round 0 | front 12 | 1.0s, ~9.0s left\n");
    assert.equal(
      wide(90, true)[0],
      "round 0/10 | 100 scored | front 12 | ideal 3.25, 0.5 | 100 scored/s | 1.0s, ~9.0s left\n",
    );
    assert.equal(
      wide(70, false)[0],
      "round 0 | 10% of budget | 100 scored | front 12 | 1.0s, ~9.0s left\n",
    );
  });

  it("throttles to one line per engine second by default and shows nothing per step without timing (catches a line per round)", () => {
    const timed = report({ format: "text" });
    timed.p.onStart(start);
    for (let g = 0; g < 4; g++) timed.p.onStep(step(g, { elapsedMs: 400 * g }));
    assert.equal(timed.lines.length, 3, "start, step 0 and the step a second later");
    const quiet = report({ format: "text", timing: false });
    quiet.p.onStart(start);
    quiet.p.onStep(step(0));
    assert.equal(quiet.lines.length, 1);
  });

  it("rejects bad options naming itself (catches an error that blames reporter)", () => {
    assert.throws(() => Progress.frontReporter({ every: 0 }), /Progress\.frontReporter: every/);
  });

  it("is assignable to NSGA2 hooks and reports a real run (catches a hook signature drift)", () => {
    const { p, lines } = report({ format: "jsonl", timing: false });
    const front = NSGA2.makeExn<G>({
      representation: TinyRep.make(2).rep,
      sense: ["maximize", "minimize"],
      fitness: (g) => [g[0]!, g[1]!],
      populationSize: 4,
      seed: 1n,
    });
    NSGA2.run(front, [Stop.generations(2)], p);
    assert.deepEqual(
      lines.map((l) => json(l)["type"]),
      ["start", "end"],
    );
  });
});

describe("Progress with the other engine's reporter", () => {
  const quiet = { format: "text", write: (): void => {} } as const;
  const rep = RealVector.makeExn(RealVector.box(2, 0, 1));

  it("reporter on NSGA2.run throws a TypeError naming frontReporter (catches the failure surfacing as a missing property)", () => {
    const engine = NSGA2.makeExn({
      representation: rep,
      sense: ["minimize", "minimize"],
      fitness: (x) => [x[0]!, x[1]!],
      populationSize: 8,
      seed: 1n,
    });
    const wrong = Progress.reporter(quiet) as unknown as Progress.FrontReporter; // cast-ok: simulates an untyped caller
    assert.throws(() => NSGA2.run(engine, [Stop.generations(1)], wrong), {
      name: "TypeError",
      message: /use Progress\.frontReporter/,
    });
  });

  it("frontReporter on GA.run throws a TypeError naming reporter (catches the sense string printed letter by letter)", () => {
    const ga = GA.makeExn({
      representation: rep,
      sense: "minimize",
      fitness: (x) => x[0]!,
      populationSize: 8,
      seed: 1n,
    });
    const lines: string[] = [];
    const wrong = Progress.frontReporter({
      format: "text",
      write: (s) => lines.push(s),
    }) as unknown as Progress.Reporter; // cast-ok: simulates an untyped caller
    assert.throws(() => GA.run(ga, [Stop.generations(1)], wrong), {
      name: "TypeError",
      message: /use Progress\.reporter/,
    });
    assert.ok(lines.every((line) => !line.startsWith("start")));
  });
});
