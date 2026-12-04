/**
 * TinyRep — a minimal `Representation<Float64Array>` for engine tests, with allocation and call counters.
 *
 * When to use: GA/Selection tests that need a genome without depending on the
 * presets. `make(d)` returns the representation plus a `Counters` record the
 * operators update, so a test can assert zero genome allocations (every
 * clone/crossover got a `reuse`), count calls, or make one call throw.
 *
 * Internal design: create draws d floats; clone copies into `reuse` when
 * given; crossover is uniform (one chance(0.5) per gene); mutate draws
 * `int(d)` then one float and overwrites that gene. Every allocation of a
 * genome increments `counters.allocations`.
 *
 * Design tradeoffs: deliberately tiny and readable; `ReferenceGA` reuses the
 * same operators, so a differential test isolates the engine.
 *
 * Prior art: the house fixture pattern (vjuga `src/tests/fixtures`).
 *
 * @example
 * ```ts
 * import * as TinyRep from "./TinyRep.ts";
 * const { rep, counters } = TinyRep.make(3);
 * ```
 */

import * as Random from "../../Random.ts";
import type { Representation } from "../../Representation.ts";

export interface Counters {
  /** Genomes allocated by create, or by clone/crossover called without `reuse`. */
  allocations: number;
  creates: number;
  clones: number;
  crossovers: number;
  mutates: number;
  /** When > 0, counts down per operator call; the call that brings it to 0 throws `boom`. */
  throwAfter: number;
}

export const boom = new Error("TinyRep: scheduled failure");

function tick(c: Counters): void {
  if (c.throwAfter > 0) {
    c.throwAfter -= 1;
    if (c.throwAfter === 0) throw boom;
  }
}

/** A d-gene float representation and its counters. */
export function make(d: number): {
  readonly rep: Representation<Float64Array>;
  readonly counters: Counters;
} {
  const counters: Counters = {
    allocations: 0,
    creates: 0,
    clones: 0,
    crossovers: 0,
    mutates: 0,
    throwAfter: 0,
  };
  const fresh = (): Float64Array => {
    counters.allocations++;
    return new Float64Array(d);
  };
  const rep: Representation<Float64Array> = {
    create: (rng) => {
      tick(counters);
      counters.creates++;
      const g = fresh();
      for (let i = 0; i < d; i++) g[i] = Random.float(rng);
      return g;
    },
    clone: (src, reuse) => {
      tick(counters);
      counters.clones++;
      const out = reuse ?? fresh();
      out.set(src);
      return out;
    },
    crossover: (a, b, rng, reuse) => {
      tick(counters);
      counters.crossovers++;
      const out = reuse ?? fresh();
      for (let i = 0; i < d; i++) out[i] = Random.chance(rng, 0.5) ? a[i]! : b[i]!;
      return out;
    },
    mutate: (child, rng) => {
      tick(counters);
      counters.mutates++;
      const i = Random.int(rng, d);
      child[i] = Random.float(rng);
      return child;
    },
  };
  return { rep, counters };
}

/** Byte equality of two genomes. */
export function equals(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** Sum of genes: a simple fitness. */
export function sum(g: Float64Array): number {
  let s = 0;
  for (let i = 0; i < g.length; i++) s += g[i]!;
  return s;
}
