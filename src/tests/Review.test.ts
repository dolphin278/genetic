// Regressions for the cross-family (Codex) review of v1-rewrite at 406466e.
// Each test names the defect it catches; each failed before its fix.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../BitString.ts";
import * as GA from "../GA.ts";
import * as Permutation from "../Permutation.ts";
import * as Problems from "../Problems.ts";
import * as Random from "../Random.ts";
import * as RealVector from "../RealVector.ts";
import * as Stop from "../Stop.ts";
import * as Kernel from "../internal/SelectionKernel.ts";
import { check, type Representation } from "../Representation.ts";

const bit1 = BitString.makeExn({ length: 1 });
/** A one-gene genome whose mutation adds 1, so each generation's genomes differ from the last. */
const counting: Representation<Uint8Array> = {
  ...bit1,
  mutate: (g) => {
    g[0] = g[0]! + 1;
    return g;
  },
};
const base = { representation: bit1, populationSize: 2, sense: "minimize", seed: 1n } as const;

/** The cause code of a thrown or rejected value. */
function causeCode(e: unknown): unknown {
  if (!(e instanceof Error)) return undefined;
  const cause: unknown = e.cause;
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

describe("drivers own the engine exclusively", () => {
  it("a second runAsync, a steps round and a public tell are refused while runAsync awaits (catches scores committed to the next generation)", async () => {
    const releases: (() => void)[] = [];
    const ga = GA.makeAsyncExn({
      ...base,
      representation: counting,
      initial: [Uint8Array.of(0), Uint8Array.of(0)],
      elitism: 0,
      crossoverRate: 0,
      evaluate: async (batch, out) => {
        const scores = batch.map((g) => g[0]!);
        await new Promise<void>((resolve) => releases.push(resolve));
        out.set(scores);
      },
    });
    const first = GA.runAsync(ga, [Stop.generations(2)]);
    await assert.rejects(GA.runAsync(ga, [Stop.generations(1)]), (e) => causeCode(e) === "busy");
    const told = GA.tell(ga, Float64Array.of(9, 9));
    assert.deepEqual(told, [false, { code: "busy", index: -1, value: 0 }]);
    while (releases.length < 3) {
      const release = releases[releases.length - 1];
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (release !== undefined && releases[releases.length - 1] === release) release();
    }
    releases[2]!();
    const out = await first;
    assert.equal(out.generation, 2);
    for (const row of GA.population(ga)) assert.equal(row.fitness, row.genome[0]);
    // Released on completion: the engine runs again.
    assert.equal((await GA.runAsync(ga, [Stop.generations(2)])).generation, 2);
  });

  it("run called from its own onStep throws busy, and the engine is free afterwards (catches a lock never released on throw)", () => {
    const ga = GA.makeExn({ ...base, fitness: (g) => g[0]! });
    assert.throws(
      () =>
        GA.run(ga, [Stop.generations(3)], {
          onStep: () => {
            GA.run(ga, [Stop.generations(5)]);
          },
        }),
      (e) => causeCode(e) === "busy",
    );
    assert.equal(GA.run(ga, [Stop.generations(2)]).generation, 2);
  });

  it("a steps round started inside a run hook throws busy; between yields other drivers may advance the engine (catches steps holding the engine while suspended)", () => {
    const ga = GA.makeExn({ ...base, fitness: (g) => g[0]! });
    const it2 = GA.steps(ga, [Stop.generations(4)]);
    assert.equal(it2.next().done, false);
    assert.equal(GA.run(ga, [Stop.generations(1)]).generation, 1);
    assert.throws(
      () => GA.run(ga, [Stop.generations(3)], { onStep: () => void it2.next() }),
      (e) => causeCode(e) === "busy",
    );
  });
});

describe("tell is atomic when user code throws", () => {
  function engine(failing: { clone: boolean; clock: boolean }): GA.Ga<Uint8Array, "manual"> {
    return GA.makeManualExn({
      ...base,
      elitism: 0,
      clock: () => {
        if (failing.clock) throw new Error("clock");
        return 0;
      },
      representation: {
        ...bit1,
        clone: (g, reuse) => {
          if (failing.clone) throw new Error("clone");
          return bit1.clone(g, reuse);
        },
      },
    });
  }

  for (const which of ["clone", "clock"] as const) {
    it(`a throwing ${which} while telling leaves counters, population and the pending batch unchanged (catches a batch committed before the best-ever is copied)`, () => {
      const failing = { clone: false, clock: false };
      const ga = engine(failing);
      GA.ask(ga);
      const first = GA.tell(ga, Float64Array.of(5, 5));
      assert.ok(first[0]);
      GA.ask(ga);
      const before = GA.population(ga).map((r) => [r.fitness, r.genome[0]]);
      failing[which] = true;
      assert.throws(() => GA.tell(ga, Float64Array.of(1, 2)), new RegExp(which));
      assert.equal(GA.generation(ga), 0);
      assert.deepEqual(
        GA.population(ga).map((r) => [r.fitness, r.genome[0]]),
        before,
      );
      failing[which] = false;
      const retry = GA.tell(ga, Float64Array.of(1, 2));
      assert.ok(retry[0]);
      assert.equal(retry[1].generation, 1);
      assert.equal(retry[1].evaluations, 4);
      assert.equal(retry[1].bestEver.fitness, 1);
    });
  }

  it("a clone that throws once at generation 0 loses nothing: a retried run reports the initial optimum (catches the probe's 'generation 1 evaluations 4 best 1')", () => {
    let failClone = false;
    const ga = GA.makeExn({
      ...base,
      representation: {
        ...bit1,
        clone: (g, reuse) => {
          if (failClone && reuse === undefined) {
            failClone = false;
            throw new Error("clone");
          }
          return bit1.clone(g, reuse);
        },
      },
      initial: [Uint8Array.of(0), Uint8Array.of(0)],
      elitism: 0,
      mutationRate: 1,
      fitness: (g) => g[0]!,
    });
    failClone = true;
    assert.throws(() => GA.run(ga, [Stop.generations(0)]), /clone/);
    const out = GA.run(ga, [Stop.generations(0)]);
    assert.deepEqual([out.generation, out.evaluations, out.best.fitness], [0, 2, 0]);
  });
});

describe("abort during breeding", () => {
  it("an abort raised by an operator while breeding stops before the evaluator runs (catches a live signal handed to the evaluator)", async () => {
    const controller = new AbortController();
    let calls = 0;
    const ga = GA.makeAsyncExn({
      ...base,
      representation: {
        ...bit1,
        mutate: (g) => {
          controller.abort();
          return g;
        },
      },
      evaluate: async (_batch, out) => {
        calls++;
        out.fill(1);
      },
    });
    const out = await GA.runAsync(ga, [Stop.generations(1)], { signal: controller.signal });
    assert.deepEqual([calls, out.stopReason, out.generation], [1, "aborted", 0]);
  });

  it("an evaluator started after the outer signal aborted receives an aborted signal (catches link subscribing to an already-aborted signal)", async () => {
    const controller = new AbortController();
    // Hides the abort from the engine's own listener, so only `link` can pass it on.
    controller.signal.addEventListener("abort", (e) => e.stopImmediatePropagation());
    const seen: boolean[] = [];
    const ga = GA.makeAsyncExn({
      ...base,
      representation: {
        ...bit1,
        mutate: (g) => {
          controller.abort();
          return g;
        },
      },
      evaluate: async (_batch, out, signal) => {
        seen.push(signal.aborted);
        out.fill(1);
      },
    });
    await GA.runAsync(ga, [Stop.generations(1)], { signal: controller.signal });
    assert.deepEqual(seen, [false, true]);
  });
});

describe("stop bookkeeping", () => {
  it("stagnation resets on a gain just above epsilon (catches ref - epsilon rounding onto the new score)", () => {
    let i = 0;
    const eps = 3 * 2 ** -55;
    const ga = GA.makeExn({ ...base, fitness: () => (++i <= 2 ? 1 : 1 - 2 ** -53) });
    const out = GA.run(ga, [Stop.stagnation(1, eps), Stop.generations(3)]);
    assert.ok(1 - out.best.fitness > eps);
    assert.deepEqual([out.stopReason, out.generation], ["stagnation", 2]);
  });

  it("clearing the caller's stop list in onStart does not disable its stops (catches a tracker aliasing the caller's array)", () => {
    const until = [Stop.generations(0)];
    const ga = GA.makeExn({ ...base, fitness: (g) => g[0]! });
    const out = GA.run(ga, until, {
      onStart: () => {
        until.length = 0;
      },
      onStep: (s) => (s.generation === 3 ? "stop" : undefined),
    });
    assert.deepEqual([out.stopReason, out.generation], ["generations", 0]);
  });
});

describe("Step statistics and stored fitness", () => {
  function stdev(scores: readonly number[]): number {
    const ga = GA.makeManualExn(base);
    GA.ask(ga);
    const r = GA.tell(ga, Float64Array.from(scores));
    assert.ok(r[0]);
    return r[1].stdev;
  }

  it("population stdev ignores row order and survives tiny magnitudes (catches Welford rounding the mean and squaring underflow)", () => {
    assert.equal(stdev([1e16, 1e16 + 2]), 1);
    assert.equal(stdev([1e16 + 2, 1e16]), 1);
    assert.equal(stdev([-1e-200, 1e-200]), 1e-200);
    assert.equal(stdev([1e-200, -1e-200]), 1e-200);
    assert.equal(stdev([3, 3]), 0);
  });

  it("nonFinite worst stores every NaN as the standard NaN (catches runtime-dependent NaN payload bits)", () => {
    const ga = GA.makeManualExn({ ...base, nonFinite: "worst" });
    GA.ask(ga);
    const f = GA.fitnessBuffer(ga);
    const words = new Uint32Array(f.buffer);
    for (let i = 0; i < f.length; i++) {
      words[2 * i] = 42;
      words[2 * i + 1] = 0x7ff80000;
    }
    const r = GA.tell(ga, f);
    assert.ok(r[0]);
    const bits = (x: number): readonly number[] =>
      Array.from(new Uint32Array(Float64Array.of(x).buffer));
    assert.deepEqual(bits(r[1].best.fitness), bits(NaN));
    assert.deepEqual(bits(r[1].bestEver.fitness), bits(NaN));
    for (const row of GA.population(ga)) assert.deepEqual(bits(row.fitness), bits(NaN));
  });
});

describe("best-ever isolation", () => {
  it("an onStep hook mutating step.bestEver.genome cannot change the engine's winner or the Outcome (catches the snapshot aliasing the stored best)", () => {
    const ga = GA.makeExn({
      ...base,
      sense: "maximize",
      initial: [Uint8Array.of(1)],
      fitness: Problems.oneMax,
    });
    const out = GA.run(ga, [Stop.generations(2)], {
      onStep: (s) => {
        s.bestEver.genome.fill(0);
      },
    });
    assert.equal(out.best.fitness, 1);
    assert.equal(Problems.oneMax(out.best.genome), 1);
  });

  it("steps: mutating a yielded bestEver leaves the returned Outcome intact", () => {
    const ga = GA.makeExn({
      ...base,
      sense: "maximize",
      initial: [Uint8Array.of(1)],
      fitness: Problems.oneMax,
    });
    const it2 = GA.steps(ga, [Stop.generations(1)]);
    let r = it2.next();
    while (r.done !== true) {
      r.value.bestEver.genome.fill(0);
      r = it2.next();
    }
    assert.deepEqual([r.value.best.fitness, Problems.oneMax(r.value.best.genome)], [1, 1]);
  });
});

describe("JavaScript input validation", () => {
  // Genomes from untyped callers: the static type is a lie on purpose.
  const loose = <T>(x: unknown): T => x as T; // cast-ok: untyped JavaScript input under test

  it("a fractional permutation gene is rejected instead of truncated (catches [0, 0.5] becoming [0, 0] and hanging CX)", () => {
    assert.equal(Permutation.isPermutation(loose<Int32Array>([0, 0.5])), false);
    const r = GA.makeManual({
      ...base,
      representation: Permutation.makeExn({ size: 2, crossover: { kind: "cx" } }),
      initial: [loose<Int32Array>([0, 0.5])],
    });
    assert.equal(r[0], false);
    if (!r[0]) assert.deepEqual([r[1].code, r[1].path], ["invalid-genome", "initial[0]"]);
  });

  it("bit and real genes must be numbers in range: 0.5, NaN, true and '1' are rejected (catches coercion on clone)", () => {
    const bits = BitString.makeExn({ length: 1 });
    for (const gene of [0.5, NaN, true, "1"]) {
      assert.match(String(bits.validate?.(loose<Uint8Array>([gene]))), /gene 0 must be 0 or 1/);
    }
    const reals = RealVector.makeExn(RealVector.box(1, 0, 2));
    for (const gene of [true, "1"]) {
      assert.match(
        String(reals.validate?.(loose<Float64Array>([gene]))),
        /gene 0 must be a number/,
      );
    }
  });

  for (const [name, rep] of [
    ["BitString", BitString.makeExn({ length: 1 })],
    ["RealVector", RealVector.makeExn(RealVector.box(1, 0, 1))],
    ["Permutation", Permutation.makeExn({ size: 2 })],
  ] as const) {
    it(`${name}: a null initial genome is a ConfigError at initial[0], not a TypeError (catches validate reading null.length)`, () => {
      const r = GA.makeManual({
        ...base,
        representation: loose<Representation<unknown>>(rep),
        initial: [null],
      });
      assert.equal(r[0], false);
      if (!r[0]) assert.deepEqual([r[1].code, r[1].path], ["invalid-genome", "initial[0]"]);
    });
  }

  it("an undefined initial entry (a JavaScript hole) is created, not validated (keeps that branch covered deterministically)", () => {
    const ga = GA.makeManualExn({
      ...base,
      initial: loose<Uint8Array[]>([undefined, Uint8Array.of(1)]),
    });
    const batch = GA.ask(ga);
    assert.deepEqual(
      batch.map((g) => g.length),
      [1, 1],
    );
    assert.equal(batch[1]![0], 1);
  });

  it("RealVector bounds that are not arrays are a ConfigError naming the field (catches a TypeError on a missing lower)", () => {
    for (const [config, path] of [
      [{ upper: [1] }, "lower"],
      [{ lower: [0] }, "upper"],
      [{ lower: null, upper: [1] }, "lower"],
      [{ lower: [0], upper: 1 }, "upper"],
    ] as const) {
      const r = RealVector.make(loose<RealVector.RealVectorConfig>(config));
      assert.equal(r[0], false);
      if (!r[0]) assert.deepEqual([r[1].code, r[1].path], ["invalid-type", path]);
    }
  });

  it("knapsack scoring rejects weights and values of different lengths (catches a phantom feasible item)", () => {
    const bag: Problems.Knapsack = {
      values: Float64Array.of(3, 7),
      weights: Float64Array.of(5),
      capacity: 0,
    };
    const bits = Uint8Array.of(1, 1);
    assert.throws(() => Problems.knapsackValue(bits, bag), /2 values but 1 weights/);
    assert.throws(() => Problems.knapsackExcess(bits, bag), /2 values but 1 weights/);
  });
});

describe("numeric robustness", () => {
  function bestPicks(scale: number): number {
    const out = new Int32Array(10_000);
    const score = Float64Array.of(0, scale);
    Kernel.select(
      { kind: "roulette" },
      score,
      new Float64Array(2),
      Int32Array.of(0, 1),
      2,
      Random.make(1n),
      out,
      out.length,
      Kernel.scratch(2),
    );
    return out.filter((x) => x === 0).length;
  }

  it("roulette keeps its proportions at subnormal score ranges (catches a window underflowing to the tie weight)", () => {
    assert.equal(bestPicks(Number.MIN_VALUE), bestPicks(1));
    assert.equal(bestPicks(4 * Number.MIN_VALUE), bestPicks(1));
  });

  it("SBX with bounds near 1.8e308 gives the scaled child of the unit problem (catches y1 + y2 overflowing to the bound)", () => {
    function child(scale: number): number {
      const rep = RealVector.makeExn(RealVector.box(1, scale, 1.4 * scale));
      return (
        rep.crossover(
          Float64Array.of(1.1 * scale),
          Float64Array.of(1.2 * scale),
          Random.make(2n),
          undefined,
        )[0]! / scale
      );
    }
    const unit = child(1);
    assert.ok(unit < 1.4);
    assert.ok(Math.abs(child(1e308) - unit) < 1e-12);
  });
});

it("Representation.check accepts value genomes: a string clone equal to its source is not a returned input (catches === aliasing applied to primitives)", () => {
  const strings: Representation<string> = {
    create: (rng) => (Random.chance(rng, 0.5) ? "ab" : "ba"),
    clone: (s) => s.slice(),
    crossover: (a, b) => a + b,
    mutate: (s) => s,
  };
  assert.deepEqual(
    check(strings, (a, b) => a === b, 1n, 5),
    [true, true],
  );
  const objects: Representation<{ readonly v: number }> = {
    create: () => ({ v: 1 }),
    clone: (s) => s,
    crossover: () => ({ v: 2 }),
    mutate: (s) => s,
  };
  const r = check(objects, (a, b) => a.v === b.v, 1n, 1);
  assert.deepEqual(r, [false, { code: "returned-input", operator: "clone", trial: 0 }]);
});
