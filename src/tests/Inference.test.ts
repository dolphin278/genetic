// Compile-time regressions from the Codex API review: GA.hooks inference and
// the narrow Stop/Selection constructor types. tsc checks every line on
// tsconfig.test.json; an `@ts-expect-error` that starts compiling fails it.
import { it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../BitString.ts";
import * as GA from "../GA.ts";
import * as Progress from "../Progress.ts";
import * as Selection from "../Selection.ts";
import * as Stop from "../Stop.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function expectType<T extends true>(value: T): T {
  return value;
}

/** Types only: never called. */
export function compileOnly(): void {
  const ga = GA.makeExn({
    representation: BitString.makeExn({ length: 8 }),
    fitness: BitString.count,
    sense: "maximize",
    populationSize: 10,
  });
  const until = [Stop.generations(1)];
  const typed: GA.RunHooks<Uint8Array> = {
    onStep: (s) => (s.best.genome.length ? "stop" : undefined),
  };
  // Standalone: the genome comes from the typed set, not the reporter's unknown (catches NoInfer blocking it).
  const combined = GA.hooks(Progress.reporter(), typed);
  expectType<Equal<typeof combined, GA.RunHooks<Uint8Array>>>(true);
  // Standalone typed + inline: the inline hook sees the typed set's genome.
  GA.hooks(typed, {
    onStep: (s) => {
      expectType<Equal<typeof s.bestEver.genome, Uint8Array>>(true);
    },
  });
  // Inside run: inline hooks still get the engine's genome, not the reporter's unknown.
  GA.run(
    ga,
    until,
    GA.hooks(Progress.reporter(), {
      onStep: (s) => {
        expectType<Equal<typeof s.bestEver.genome, Uint8Array>>(true);
      },
    }),
  );
  GA.run(ga, until, combined);
  const strings: GA.RunHooks<string> = {};
  // @ts-expect-error hook sets for different genomes do not combine into this run
  GA.run(ga, until, GA.hooks(typed, strings));

  // Constructors return their own variant (catches the widened union hiding fields).
  const n: number = Stop.generations(3).n;
  const eps: number = Stop.stagnation(3).epsilon;
  const size: number = Selection.tournament().size;
  const pressure: number = Selection.rank().pressure;
  expectType<Equal<ReturnType<typeof Stop.time>, Stop.StopOf<"time">>>(true);
  expectType<Equal<ReturnType<typeof Selection.roulette>, Selection.SelectionOf<"roulette">>>(true);
  // Still a Stop: a list mixes them.
  const list: readonly Stop.Stop[] = [Stop.generations(1), Stop.target(2)];
  void [n, eps, size, pressure, list];
}

it("Inference: GA.hooks and constructor types compile (types are checked by tsc)", () => {
  assert.equal(typeof compileOnly, "function");
});
