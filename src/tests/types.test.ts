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
  expectType<Equal<typeof ga, GA.Ga<Float64Array>>>(true);
  expectType<Equal<ReturnType<typeof GA.ask<Float64Array>>, readonly Float64Array[]>>(true);
  const out = GA.run(ga, [Stop.generations(1)]);
  expectType<Equal<typeof out.best.genome, Float64Array>>(true);
  expectType<IsAny<typeof out.best.genome> extends false ? true : false>(true);
  expectType<Equal<typeof out.stopReason, Stop.StopReason>>(true);
  const r = GA.tell(ga, new Float64Array(1));
  if (r[0]) expectType<Equal<(typeof r)[1], GA.Step<Float64Array>>>(true);
  else expectType<Equal<(typeof r)[1], GA.TellError>>(true);
  const made = GA.make({ representation: bits, sense: "maximize", populationSize: 2 });
  if (!made[0])
    expectType<Equal<(typeof made)[1]["code"], import("../Result.ts").ConfigErrorCode>>(true);
  for (const step of GA.steps(ga, [Stop.generations(1)]))
    expectType<Equal<typeof step.best.genome, Float64Array>>(true);
  const ev = Async.limit(async (g: Uint8Array) => BitString.count(g), 4);
  expectType<Equal<typeof ev, GA.BatchEvaluator<Uint8Array>>>(true);

  // @ts-expect-error sense is required
  GA.makeExn({ representation: bits, populationSize: 10 });
  GA.makeExn({
    representation: bits,
    fitness: BitString.count,
    // @ts-expect-error minimize is genetic 0.3's flag: the error lands on this property, not on representation
    minimize: true,
    populationSize: 10,
  });
  // @ts-expect-error sense must be "maximize" | "minimize"
  GA.makeExn({ representation: bits, sense: "max", populationSize: 10 });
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
  // @ts-expect-error an engine of one genome type cannot be driven with another's evaluator
  void GA.runAsync(ga, ev, [Stop.generations(1)]);
  // @ts-expect-error the handle is opaque: no internal fields
  void ga.pop;
  const bitBase = { representation: bits, sense: "maximize", populationSize: 10 } as const;
  // @ts-expect-error replacement is a closed union
  GA.makeExn({ ...bitBase, replacement: "comma" });
  const sel: Selection.Selection = Selection.tournament(3);
  expectType<Equal<typeof sel.kind, "tournament" | "truncation" | "rank" | "roulette">>(true);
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

it("Y1: public types infer the genome and reject misuse at compile time (catches public types drifting to any)", () => {
  assert.equal(typeof compileOnly, "function");
});
