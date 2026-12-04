import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Async from "../Async.ts";
import * as GA from "../GA.ts";
import * as Stop from "../Stop.ts";
import * as TinyRep from "./fixtures/TinyRep.ts";

type G = Float64Array;

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function config(): GA.ManualConfig<G> {
  return {
    representation: TinyRep.make(3).rep,
    sense: "maximize",
    populationSize: 6,
    seed: 5n,
    clock: () => 0,
  };
}

/** An async engine over `config()` (plus `over`) scoring with `evaluate`. */
function mk(
  evaluate: GA.BatchEvaluator<G>,
  over: Partial<GA.ManualConfig<G>> = {},
): GA.Ga<G, "async"> {
  return GA.makeAsyncExn({ ...config(), ...over, evaluate });
}

const nanEval: GA.BatchEvaluator<G> = async (_b, out) => {
  out.fill(NaN);
};

const sumEval: GA.BatchEvaluator<G> = async (batch, out) => {
  for (let i = 0; i < batch.length; i++) out[i] = TinyRep.sum(batch[i]!);
};

describe("Async.limit (G13)", () => {
  it("never runs more than `concurrency` at once and writes results by index (catches unbounded fan-out / completion-order writes)", async () => {
    for (const concurrency of [1, 3, 20]) {
      let inFlight = 0;
      let peak = 0;
      const evaluate = Async.limit(async (g: number, _signal: AbortSignal) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        // later items finish first
        await new Promise((r) => setTimeout(r, (10 - g) % 4));
        inFlight--;
        return g * 10;
      }, concurrency);
      const batch = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
      const out = new Float64Array(10);
      await evaluate(batch, out, new AbortController().signal);
      assert.deepEqual(
        [...out],
        batch.map((g) => g * 10),
      );
      assert.equal(peak, Math.min(concurrency, batch.length));
    }
    await Async.limit(async () => 1, 2)([], new Float64Array(0), new AbortController().signal);
  });

  it("the first rejection aborts the siblings' signal, rejects unchanged, and late results are not written (catches orphaned work)", async () => {
    const boom = new Error("first");
    const signals: AbortSignal[] = [];
    const out = new Float64Array(4).fill(-1);
    const evaluate = Async.limit(async (g: number, signal: AbortSignal) => {
      signals.push(signal);
      if (g === 1) {
        await tick();
        throw boom;
      }
      if (g === 3) throw new Error("second");
      await tick();
      await tick();
      return g;
    }, 2);
    await assert.rejects(
      evaluate([0, 1, 2, 3], out, new AbortController().signal),
      (e: unknown) => e === boom,
    );
    assert.equal(signals.length, 2, "no launch after the failure");
    for (const s of signals) assert.equal(s.aborted, true);
    await tick();
    await tick();
    await tick();
    assert.deepEqual([...out], [-1, -1, -1, -1]);
  });

  it("an outer abort stops new launches and reaches in-flight calls (catches a signal that is not forwarded)", async () => {
    const ctrl = new AbortController();
    const seen: AbortSignal[] = [];
    const evaluate = Async.limit(async (g: number, signal: AbortSignal) => {
      seen.push(signal);
      if (g === 0) ctrl.abort(new Error("stop"));
      await tick();
      return g;
    }, 1);
    const out = new Float64Array(3);
    await evaluate([0, 1, 2], out, ctrl.signal);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.aborted, true);
    // already-aborted signal: nothing runs
    const none = Async.limit(async () => assert.fail("ran"), 2);
    await none([1], new Float64Array(1), ctrl.signal);
  });

  it("throws RangeError at call time unless concurrency is an integer >= 1 (catches a zero-worker hang)", () => {
    for (const c of [0, -1, 1.5, NaN])
      assert.throws(() => Async.limit(async () => 1, c), RangeError);
  });
});

describe("GA.runAsync (G12)", () => {
  it("abort before the first tell rejects with signal.reason (catches an Outcome with no best)", async () => {
    const reason = new Error("cancelled");
    const ctrl = new AbortController();
    ctrl.abort(reason);
    await assert.rejects(
      GA.runAsync(mk(sumEval), [Stop.generations(3)], { signal: ctrl.signal }),
      (e: unknown) => e === reason,
    );
    const mid = new AbortController();
    const evaluate: GA.BatchEvaluator<G> = async (_b, _o, signal) => {
      mid.abort(reason);
      assert.equal(signal.aborted, true, "per-generation signal is linked");
    };
    await assert.rejects(
      GA.runAsync(mk(evaluate), [Stop.generations(3)], { signal: mid.signal }),
      (e: unknown) => e === reason,
    );
  });

  it("abort later resolves 'aborted' with no extra evaluations, whether the evaluator resolves or rejects (catches telling a partial batch)", async () => {
    for (const rejectOnAbort of [false, true]) {
      const ctrl = new AbortController();
      let calls = 0;
      const evaluate: GA.BatchEvaluator<G> = async (batch, out, signal) => {
        calls++;
        if (calls === 3) {
          ctrl.abort();
          if (rejectOnAbort) throw signal.reason;
        }
        for (let i = 0; i < batch.length; i++) out[i] = TinyRep.sum(batch[i]!);
      };
      const o = await GA.runAsync(mk(evaluate), [Stop.generations(10)], {
        signal: ctrl.signal,
      });
      assert.equal(o.stopReason, "aborted");
      assert.equal(o.generation, 1);
      assert.equal(o.evaluations, 6 + 5);
    }
    // aborted between generations (by the hook): checked before the next ask
    const ctrl = new AbortController();
    const o = await GA.runAsync(mk(sumEval), [Stop.generations(10)], {
      signal: ctrl.signal,
      onStep: (s) => {
        if (s.generation === 2) ctrl.abort();
      },
    });
    assert.equal(o.stopReason, "aborted");
    assert.equal(o.generation, 2);
  });

  it("an evaluator rejection aborts its generation signal and rejects unchanged; the engine resumes (catches a swallowed error)", async () => {
    const boom = new Error("remote down");
    let seen: AbortSignal | undefined;
    const failing: GA.BatchEvaluator<G> = async (_b, _o, signal) => {
      seen = signal;
      throw boom;
    };
    let current = sumEval;
    const ga = mk((b, o, signal) => current(b, o, signal));
    await GA.runAsync(ga, [Stop.generations(1)]);
    current = failing;
    await assert.rejects(GA.runAsync(ga, [Stop.generations(3)]), (e: unknown) => e === boom);
    assert.equal(seen?.aborted, true);
    current = sumEval;
    const resumed = await GA.runAsync(ga, [Stop.generations(3)]);
    const clean = await GA.runAsync(mk(sumEval), [Stop.generations(3)]);
    assert.equal(resumed.best.fitness, clean.best.fitness);
    assert.equal(resumed.evaluations, clean.evaluations);
  });

  it("hooks, stops, violation and errors behave as in run (catches driver drift)", async () => {
    const hook = await GA.runAsync(mk(sumEval), [Stop.generations(9)], {
      onStep: (s) => (s.generation < 1 ? undefined : "stop"),
    });
    assert.equal(hook.stopReason, "hook");
    const ev = await GA.runAsync(mk(sumEval), [Stop.evaluations(12)], {});
    assert.equal(ev.stopReason, "evaluations");
    const withViol = await GA.runAsync(mk(sumEval, { violation: () => 0.5 }), [
      Stop.generations(2),
    ]);
    assert.equal(withViol.best.violation, 0.5);
    await assert.rejects(GA.runAsync(mk(sumEval), []), RangeError);
    await assert.rejects(GA.runAsync(mk(nanEval), [Stop.generations(2)]), RangeError);
  });
});
