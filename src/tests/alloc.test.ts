// A1 allocation gate (spec §7, §4.4). The engine owns a dead genome for every
// child it breeds, so with a representation that honours `reuse` the steady
// state allocates no genomes. Allocations it does make by design:
//   - one `clone(best, undefined)` per bestEver improvement (a private copy the
//     caller may keep; never recycled), and one per `outcome` (not reached here:
//     the gate drives ask/tell).
// So the gate asserts: clone/crossover results that are not their `reuse`
// argument (new genomes, from either side) == improvements, and typed arrays
// created by any means (constructor, slice, map, from, ...) == improvements,
// which catches a transient copy that never escapes as a genome.
// The heap half needs a forced full collection: `node --expose-gc` (CI `alloc`
// job) or Bun's `Bun.gc(true)`; without one it is skipped with a message,
// never silently passed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as BitString from "../BitString.ts";
import * as GA from "../GA.ts";
import * as Permutation from "../Permutation.ts";
import * as Problems from "../Problems.ts";
import * as RealVector from "../RealVector.ts";
import type { Representation } from "../Representation.ts";

interface Count {
  /** clone/crossover calls that returned something other than their `reuse` (a new genome). */
  fresh: number;
  /** mutate calls that returned a genome other than the child it was given. */
  replaced: number;
}

function counted<G>(rep: Representation<G>, c: Count): Representation<G> {
  return {
    create: rep.create,
    clone: (src, reuse) => {
      const out = rep.clone(src, reuse);
      if (out !== reuse) c.fresh++;
      return out;
    },
    crossover: (a, b, rng, reuse) => {
      const out = rep.crossover(a, b, rng, reuse);
      if (out !== reuse) c.fresh++;
      return out;
    },
    mutate: (child, rng) => {
      const out = rep.mutate(child, rng);
      if (out !== child) c.replaced++;
      return out;
    },
  };
}

/**
 * Counts typed arrays created while `body` runs: `new X(...)` through every
 * global typed-array constructor, and the %TypedArray% methods that return a
 * fresh copy. `src.slice()` allocates through the species constructor, which
 * the global swap cannot see, hence the prototype wrappers. `subarray` is a
 * view, not a copy, so it is not counted.
 */
function countTypedArrays(body: (count: () => number) => void): void {
  let n = 0;
  const g = globalThis as unknown as Record<string, unknown>; // cast-ok: swapping globals in a test
  const names = [
    "Int8Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "Float32Array",
    "Float64Array",
    "BigInt64Array",
    "BigUint64Array",
  ];
  const savedCtors = names.map((k) => g[k]);
  // %TypedArray%: the shared parent of every typed-array constructor.
  const TA = Object.getPrototypeOf(Uint8Array) as Record<string, unknown>; // cast-ok: intrinsic
  const proto = TA["prototype"] as Record<string, unknown>; // cast-ok: intrinsic
  const methods = ["slice", "map", "filter", "toSorted", "toReversed", "with"].filter(
    (m) => typeof proto[m] === "function",
  );
  const savedMethods = methods.map((m) => proto[m]);
  const statics = ["from", "of"];
  const savedStatics = statics.map((m) => TA[m]);
  const wrap = (f: unknown): unknown =>
    function (this: unknown, ...args: unknown[]): unknown {
      n++;
      return Reflect.apply(f as (...a: unknown[]) => unknown, this, args); // cast-ok: saved intrinsic
    };
  try {
    for (const k of names) {
      g[k] = new Proxy(g[k] as new (...a: unknown[]) => object, {
        construct: (target, args, newTarget) => {
          n++;
          return Reflect.construct(target, args, newTarget);
        },
      });
    }
    methods.forEach((m, i) => (proto[m] = wrap(savedMethods[i])));
    statics.forEach((m, i) => (TA[m] = wrap(savedStatics[i])));
    body(() => n);
  } finally {
    names.forEach((k, i) => (g[k] = savedCtors[i]));
    methods.forEach((m, i) => (proto[m] = savedMethods[i]));
    statics.forEach((m, i) => (TA[m] = savedStatics[i]));
  }
}

interface Case<G> {
  readonly name: string;
  readonly rep: Representation<G>;
  readonly fitness: (g: G) => number;
}

const dist = Problems.distanceMatrix(Problems.berlin52);

function cases(): readonly Case<unknown>[] {
  const bits: Case<Uint8Array> = {
    name: "BitString uniform+flip",
    rep: BitString.makeExn({ length: 64 }),
    fitness: Problems.oneMax,
  };
  const bits2: Case<Uint8Array> = {
    name: "BitString two-point",
    rep: BitString.makeExn({
      length: 64,
      crossover: { kind: "two-point" },
      mutation: { kind: "flip", rate: 0.05 },
    }),
    fitness: Problems.leadingOnes,
  };
  const reals: Case<Float64Array> = {
    name: "RealVector sbx+polynomial",
    rep: RealVector.makeExn(RealVector.box(8, -5.12, 5.12)),
    fitness: Problems.rastrigin,
  };
  const reals2: Case<Float64Array> = {
    name: "RealVector blend+gaussian",
    rep: RealVector.makeExn({
      ...RealVector.box(8, -1, 1),
      crossover: { kind: "blend" },
      mutation: { kind: "gaussian" },
    }),
    fitness: Problems.sphere,
  };
  const perm: Case<Int32Array> = {
    name: "Permutation ox+inversion",
    rep: Permutation.makeExn({ size: 52 }),
    fitness: (t) => Problems.tourLength(t, dist),
  };
  const perm2: Case<Int32Array> = {
    name: "Permutation pmx+scramble",
    rep: Permutation.makeExn({
      size: 52,
      crossover: { kind: "pmx" },
      mutation: { kind: "scramble" },
    }),
    fitness: (t) => Problems.tourLength(t, dist),
  };
  // Each case is used with one engine at a time; G is erased only to list them together.
  return [bits, bits2, reals, reals2, perm, perm2] as unknown as readonly Case<unknown>[]; // cast-ok: heterogeneous test table
}

/** Drives `generations` ask/tell rounds; returns allocations net of bestEver clones after warm-up. */
function drive<G>(
  k: Case<G>,
  replacement: "generational" | "plus",
  generations: number,
): {
  readonly net: number;
  readonly typed: number;
  readonly replaced: number;
  readonly improvements: number;
} {
  const c: Count = { fresh: 0, replaced: 0 };
  const ga = GA.makeManualExn({
    representation: counted(k.rep, c),
    sense: "minimize",
    populationSize: 40,
    replacement,
    seed: 5n,
  });
  let improvements = 0;
  let startFresh = 0;
  let startTyped = 0;
  let endTyped = 0;
  countTypedArrays((typed) => {
    for (let g = 0; g <= generations; g++) {
      if (g === 2) {
        startFresh = c.fresh;
        startTyped = typed();
        c.replaced = 0;
        improvements = 0;
      }
      const batch = GA.ask(ga);
      const f = GA.fitnessBuffer(ga);
      for (let i = 0; i < batch.length; i++) f[i] = k.fitness(batch[i]!);
      const r = GA.tell(ga, f);
      if (!r[0]) throw new Error("tell: " + r[1]);
      if (g >= 2 && r[1].improved) improvements++;
    }
    endTyped = typed();
  });
  return {
    net: c.fresh - startFresh - improvements,
    typed: endTyped - startTyped - improvements,
    replaced: c.replaced,
    improvements,
  };
}

describe("A1 allocation gate", () => {
  for (const k of cases()) {
    for (const replacement of ["generational", "plus"] as const) {
      it(`${k.name}, ${replacement}: 1k generations allocate no genome or typed array beyond bestEver clones (catches per-generation genome allocation and transient copies)`, () => {
        const r = drive(k, replacement, 1_000);
        assert.equal(r.net, 0, `undefined-reuse calls beyond ${r.improvements} improvements`);
        assert.equal(r.typed, 0, `typed arrays created beyond ${r.improvements} improvements`);
        assert.equal(r.replaced, 0, "mutate returned a new genome");
      });
    }
  }

  it("positive control: a representation whose clone ignores reuse fails the gate (catches a gate that cannot fail)", () => {
    const base = BitString.makeExn({ length: 16 });
    const leaky: Case<Uint8Array> = {
      name: "leaky",
      rep: { ...base, clone: (src) => base.clone(src, undefined) },
      fitness: Problems.oneMax,
    };
    assert.ok(drive(leaky, "generational", 20).net > 0);
  });

  it("positive control: a clone that copies through a transient slice() fails the gate (catches a counter blind to garbage that never escapes)", () => {
    const base = BitString.makeExn({ length: 16 });
    const sliced: Case<Uint8Array> = {
      name: "sliced",
      rep: { ...base, clone: (src, reuse) => base.clone(src.slice(), reuse) },
      fitness: Problems.oneMax,
    };
    const r = drive(sliced, "generational", 20);
    assert.equal(
      r.net,
      0,
      "the reuse contract still holds: only the typed-array count can see this",
    );
    assert.ok(r.typed > 0);
  });
});

/** Bun's synchronous full collection, `Bun.gc(true)`; undefined off Bun. */
function bunGc(): (() => void) | undefined {
  // `Bun` is not in the Node typings; Reflect.get reads it untyped, narrowed below.
  const bun: unknown = Reflect.get(globalThis, "Bun");
  if (typeof bun !== "object" || bun === null || !("gc" in bun)) return undefined;
  const fullGc = bun.gc;
  if (typeof fullGc !== "function") return undefined;
  return () => {
    fullGc.call(bun, true);
  };
}

const gc: (() => void) | undefined = typeof globalThis.gc === "function" ? globalThis.gc : bunGc();

function heapAfterGc(collect: () => void): number {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
}

describe("A1 heap gate", () => {
  for (const k of cases()) {
    it(
      `${k.name}: heap after 10k generations is within 64 KiB of the heap after 1k (catches retention leaks)`,
      { skip: gc === undefined ? "needs node --expose-gc or Bun (CI alloc job)" : false },
      () => {
        const collect = gc!;
        const ga = GA.makeManualExn({
          representation: k.rep,
          sense: "minimize",
          populationSize: 40,
          seed: 9n,
        });
        let at1k = 0;
        for (let g = 0; g <= 10_000; g++) {
          const batch = GA.ask(ga);
          const f = GA.fitnessBuffer(ga);
          for (let i = 0; i < batch.length; i++) f[i] = k.fitness(batch[i]!);
          const r = GA.tell(ga, f);
          if (!r[0]) throw new Error("tell: " + r[1]);
          if (g === 1_000) at1k = heapAfterGc(collect);
        }
        const growth = heapAfterGc(collect) - at1k;
        assert.ok(growth <= 64 * 1024, `heap grew ${growth} bytes between generation 1k and 10k`);
      },
    );
  }
});
