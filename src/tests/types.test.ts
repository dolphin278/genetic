// Y1 (spec §7): compile-time checks of the public types. Every assertion here
// is checked by tsc, tsc-rs and `bun check` on tsconfig.test.json; a public
// type drifting to `any` or losing inference fails the typecheck job. Each
// `@ts-expect-error` line must stay an error: if it starts compiling, tsc
// reports the unused directive. The runtime test only proves the file loads.
import { it } from "node:test";
import assert from "node:assert/strict";
import * as Async from "../Async.ts";
import * as BitString from "../BitString.ts";
import * as GA from "../GA.ts";
import * as NSGA2 from "../NSGA2.ts";
import * as Progress from "../Progress.ts";
import * as Random from "../Random.ts";
import * as RealVector from "../RealVector.ts";
import * as Selection from "../Selection.ts";
import * as Stop from "../Stop.ts";
import type { Representation } from "../Representation.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function expectType<T extends true>(value: T): T {
  return value;
}
/** 0 when T is `any`, 1 otherwise. */
type IsAny<T> = 0 extends 1 & T ? true : false;

function wrongFitness(b: Uint8Array): number {
  return b.length;
}

/** Wrapped in a never-called function: types only, no runtime work. */
export function compileOnly(): void {
  const bits = BitString.makeExn({ length: 8 });
  const reals = RealVector.makeExn(RealVector.box(3, -1, 1));

  // fitness parameter inferred from the representation
  GA.makeExn({
    representation: bits,
    sense: "maximize",
    populationSize: 10,
    fitness: (g) => {
      expectType<Equal<typeof g, Uint8Array>>(true);
      return BitString.count(g);
    },
  });
  const ga = GA.makeExn({
    representation: reals,
    sense: "minimize",
    populationSize: 10,
    fitness: (x) => x[0]!,
  });
  expectType<Equal<typeof ga, GA.Ga<Float64Array, "sync">>>(true);
  expectType<Equal<ReturnType<typeof GA.ask<Float64Array>>, readonly Float64Array[]>>(true);
  const out = GA.run(ga, [Stop.generations(1)]);
  expectType<Equal<typeof out.best.genome, Float64Array>>(true);
  expectType<IsAny<typeof out.best.genome> extends false ? true : false>(true);
  expectType<Equal<typeof out.stopReason, Stop.StopReason>>(true);
  const r = GA.tell(ga, new Float64Array(1));
  if (r[0]) expectType<Equal<(typeof r)[1], GA.Step<Float64Array>>>(true);
  else expectType<Equal<(typeof r)[1], GA.TellError>>(true);
  const made = GA.makeManual({ representation: bits, sense: "maximize", populationSize: 2 });
  if (made[0]) expectType<Equal<(typeof made)[1], GA.Ga<Uint8Array, "manual">>>(true);
  if (!made[0])
    expectType<Equal<(typeof made)[1]["code"], import("../Result.ts").ConfigErrorCode>>(true);
  for (const step of GA.steps(ga, [Stop.generations(1)]))
    expectType<Equal<typeof step.best.genome, Float64Array>>(true);
  const ev = Async.limit(async (g: Uint8Array) => BitString.count(g), 4);
  expectType<Equal<typeof ev, GA.BatchEvaluator<Uint8Array>>>(true);

  // Item 1: one constructor per evaluation style; the kind is in the handle type.
  // The async evaluator's genome type is inferred from the representation: no annotation.
  const aga = GA.makeAsyncExn({
    representation: bits,
    sense: "maximize",
    populationSize: 10,
    evaluate: Async.limit(async (g) => {
      expectType<Equal<typeof g, Uint8Array>>(true);
      return BitString.count(g);
    }, 4),
  });
  expectType<Equal<typeof aga, GA.Ga<Uint8Array, "async">>>(true);
  const mga = GA.makeManualExn({ representation: bits, sense: "maximize", populationSize: 10 });
  expectType<Equal<typeof mga, GA.Ga<Uint8Array, "manual">>>(true);
  const sga = GA.makeExn({
    representation: bits,
    sense: "maximize",
    populationSize: 10,
    fitness: BitString.count,
  });
  const asyncOut = GA.runAsync(aga, [Stop.generations(1)]);
  expectType<Equal<typeof asyncOut, Promise<GA.Outcome<Uint8Array>>>>(true);
  // ask/tell/fitnessBuffer and the inspectors take every kind.
  GA.ask(aga);
  GA.ask(mga);
  GA.ask(sga);
  GA.tell(mga, GA.fitnessBuffer(mga));
  GA.population(aga);
  GA.seed(mga);
  GA.generation(sga);
  // @ts-expect-error run takes only a sync engine: an async one fails to compile
  GA.run(aga, [Stop.generations(1)]);
  // @ts-expect-error run takes only a sync engine: a manual one fails to compile
  GA.run(mga, [Stop.generations(1)]);
  // @ts-expect-error steps takes only a sync engine
  GA.steps(aga, [Stop.generations(1)]);
  // @ts-expect-error steps takes only a sync engine
  GA.steps(mga, [Stop.generations(1)]);
  // @ts-expect-error runAsync takes only an async engine
  void GA.runAsync(sga, [Stop.generations(1)]);
  // @ts-expect-error runAsync takes only an async engine
  void GA.runAsync(mga, [Stop.generations(1)]);
  // @ts-expect-error make requires fitness: a config without it fails at the constructor line
  GA.make({ representation: bits, sense: "maximize", populationSize: 10 });
  const bitsBase = { representation: bits, sense: "maximize", populationSize: 10 } as const;
  // @ts-expect-error a misspelled fitness fails at the constructor line too
  GA.makeExn({ ...bitsBase, fitnes: BitString.count });
  const syncConfig = {
    representation: bits,
    sense: "maximize",
    populationSize: 10,
    fitness: BitString.count,
  } as const;
  // @ts-expect-error a sync config passed to makeAsync fails to compile
  GA.makeAsync(syncConfig);
  // @ts-expect-error makeAsync requires evaluate
  GA.makeAsyncExn({ representation: bits, sense: "maximize", populationSize: 10 });
  // @ts-expect-error makeManual takes neither fitness nor evaluate
  GA.makeManual(syncConfig);
  // @ts-expect-error make takes no async evaluator
  GA.make({ ...syncConfig, evaluate: ev });

  // Item 1: one RunOptions for both drivers; item 5: onStep returns void | "stop".
  const ctrl = new AbortController();
  GA.run(sga, [Stop.generations(1)], {
    signal: ctrl.signal,
    onStep: (s) => {
      expectType<Equal<typeof s.best.genome, Uint8Array>>(true);
      return s.generation > 3 ? "stop" : undefined;
    },
  });
  void GA.runAsync(aga, [Stop.generations(1)], { signal: ctrl.signal, onStep: () => "stop" });
  // @ts-expect-error onStep returning a boolean (genetic 0.x style `false`) is a type error
  GA.run(sga, [Stop.generations(1)], { onStep: (s) => s.generation < 3 });
  // Item 11: GA.hooks combines hook sets; the genome type flows in from the run call.
  GA.run(
    sga,
    [Stop.generations(1)],
    GA.hooks(Progress.reporter(), {
      onStep: (s) => {
        expectType<Equal<typeof s.bestEver.genome, Uint8Array>>(true);
      },
    }),
  );
  // Item 2: TellError is a record.
  const told = GA.tell(mga, new Float64Array(10));
  if (!told[0]) expectType<Equal<(typeof told)[1]["code"], GA.TellErrorCode>>(true);
  // Item 3: Rng is opaque.
  const rng = Random.make(1n);
  // @ts-expect-error no internal state words on the public Rng
  void rng.s0h;
  // @ts-expect-error no test-only script field on the public Rng
  void rng.script;

  // @ts-expect-error sense is required
  GA.makeExn({ representation: bits, fitness: BitString.count, populationSize: 10 });
  GA.makeExn({
    representation: bits,
    fitness: BitString.count,
    // @ts-expect-error minimize is genetic 0.3's flag: the error lands on this property, not on representation
    minimize: true,
    populationSize: 10,
  });
  // @ts-expect-error sense must be "maximize" | "minimize"
  GA.makeExn({ representation: bits, fitness: BitString.count, sense: "max", populationSize: 10 });
  const realBase = { representation: reals, sense: "maximize", populationSize: 10 } as const;
  // @ts-expect-error a BitString fitness cannot score a RealVector genome
  GA.makeExn({ ...realBase, fitness: wrongFitness });
  // @ts-expect-error Stop list entries are Stop records, not numbers
  GA.run(ga, [100]);
  // @ts-expect-error Stop.generations takes a number
  Stop.generations("10");
  // @ts-expect-error a stop kind outside the union
  GA.run(ga, [{ kind: "forever" }]);
  // @ts-expect-error selection kinds are a closed union
  const sus: Selection.Selection = { kind: "sus" };
  void sus;
  // @ts-expect-error an engine of one genome type cannot take another genome's evaluator
  GA.makeAsyncExn({ representation: reals, sense: "maximize", populationSize: 10, evaluate: ev });
  // @ts-expect-error the handle is opaque: no internal fields
  void ga.pop;
  const bitBase = { representation: bits, sense: "maximize", populationSize: 10 } as const;
  // @ts-expect-error replacement is a closed union
  GA.makeExn({ ...bitBase, fitness: BitString.count, replacement: "comma" });
  expectType<Equal<Selection.Selection["kind"], "tournament" | "truncation" | "rank" | "roulette">>(
    true,
  );
  // A custom representation over a non-typed-array genome type-checks.
  const strings: Representation<string> = {
    create: () => "a",
    clone: (s) => s.slice(),
    crossover: (a, b) => a + b,
    mutate: (c) => c,
  };
  GA.makeExn({
    representation: strings,
    sense: "maximize",
    populationSize: 2,
    fitness: (s) => {
      expectType<Equal<typeof s, string>>(true);
      return s.length;
    },
  });
}

/** NSGA2 and its helpers: types only. */
export function compileOnlyMany(): void {
  const bits = BitString.makeExn({ length: 8 });
  const many = {
    representation: bits,
    sense: ["maximize", "minimize"],
    populationSize: 10,
  } as const;
  const engine = NSGA2.makeExn({
    representation: bits,
    sense: ["maximize", "minimize"], // an inline literal needs no `as const`
    populationSize: 10,
    fitness: (g) => {
      expectType<Equal<typeof g, Uint8Array>>(true);
      return [BitString.count(g), g.length];
    },
  });
  expectType<Equal<typeof engine, NSGA2.Nsga2<Uint8Array, "sync">>>(true);
  const out = NSGA2.run(engine, [Stop.generations(1), Stop.evaluations(1), Stop.time(1)]);
  expectType<Equal<(typeof out.front)[number]["genome"], Uint8Array>>(true);
  expectType<Equal<typeof out.stopReason, Stop.StopReason>>(true);
  // @ts-expect-error several objectives have no single best to reach
  NSGA2.run(engine, [Stop.target(1)]);
  // @ts-expect-error or to stagnate
  NSGA2.run(engine, [Stop.stagnation(5)]);
  // @ts-expect-error fitness returns one number per objective
  NSGA2.makeExn({ ...many, fitness: BitString.count });
  // @ts-expect-error the scalar Async.limit does not score several objectives
  NSGA2.makeAsyncExn({ ...many, evaluate: Async.limit(async (g: Uint8Array) => g.length, 2) });
  NSGA2.makeAsyncExn({ ...many, evaluate: Async.limitMany(async (g: Uint8Array) => [g[0]!], 2) });
  // @ts-expect-error NSGA-II fixes selection
  NSGA2.makeExn({ ...many, fitness: (g: Uint8Array) => [g[0]!, 1], selection: undefined });
  // @ts-expect-error a manual engine cannot be run
  NSGA2.run(NSGA2.makeManualExn(many), [Stop.generations(1)]);
  // @ts-expect-error a GA is not an NSGA2 engine
  NSGA2.front(GA.makeManualExn({ representation: bits, sense: "maximize", populationSize: 2 }));
  // The reporter fits every genome type and does not pin the one `hooks` infers.
  NSGA2.run(
    engine,
    [Stop.generations(1)],
    NSGA2.hooks(Progress.frontReporter(), {
      onEnd: (o) => expectType<Equal<(typeof o.front)[number]["genome"], Uint8Array>>(true),
    }),
  );
  const told = NSGA2.tell(engine, [[1, 2]]);
  if (told[0]) expectType<Equal<(typeof told)[1], NSGA2.Step>>(true);
  else expectType<Equal<(typeof told)[1], GA.TellError>>(true);
}

it("Y1: public types infer the genome and reject misuse at compile time (catches public types drifting to any)", () => {
  assert.equal(typeof compileOnly, "function");
  assert.equal(typeof compileOnlyMany, "function");
});
