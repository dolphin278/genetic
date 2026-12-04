/**
 * BitString — a fixed-length 0/1 genome (`Uint8Array`) with flip mutation and three crossovers.
 *
 * When to use: binary decisions (OneMax, knapsack, feature selection), or any
 * problem you encode as L independent bits. `make({ length })` gives a
 * `Representation<Uint8Array>` the GA engine accepts as is.
 *
 * Internal design: one byte per gene (0 or 1). `make` validates the config
 * once and picks one closure per operator kind, so the hot loops never
 * switch on `kind`. Flip mutation uses geometric skips (`DetMath.log`), so a
 * mutation costs O(expected flips), not O(L). `clone` and `crossover` write
 * into `reuse` when it is a distinct genome of length L, so a steady-state
 * GA allocates no genomes.
 *
 * Design tradeoffs: bytes, not packed bits: simpler kernels, 8x the memory.
 * Two-point cut points range over 0..L, so every segment, including one
 * that ends at the last gene, can come from the second parent. A flip rate
 * so small that `1 - rate` rounds to 1 behaves as rate 0 (no draws).
 *
 * Prior art: Holland 1975 / Goldberg 1989 (one- and two-point crossover);
 * Syswerda 1989 (uniform); geometric-skip mutation as in DEAP/ParadisEO.
 *
 * @example
 * ```ts
 * import * as BitString from "genetic/BitString";
 * import * as Random from "genetic/Random";
 * const rep = BitString.makeExn({ length: 8, crossover: { kind: "two-point" } });
 * const rng = Random.stream(1n, 0, 0);
 * const child = rep.mutate(rep.crossover(rep.create(rng), rep.create(rng), rng, undefined), rng);
 * console.log(BitString.format(child), String(BitString.count(child)));
 * ```
 */

import { arrayLike, numberType, show } from "./internal/Check.ts";
import { log } from "./internal/DetMath.ts";
import { chance, float, int, type Rng } from "./Random.ts";
import type { Representation } from "./Representation.ts";
import { type ConfigError, configError, err, ok, orThrow, type Result } from "./Result.ts";

/** Per-gene flip with probability `rate` (default 1/length), in [0, 1]. */
export type BitMutation = { readonly kind: "flip"; readonly rate?: number | undefined };

/**
 * `uniform`: each gene from the first parent with probability `bias` (default
 * 0.5), in [0, 1]. `one-point`: a prefix of a, the rest of b. `two-point`: b
 * on one random segment, a elsewhere.
 */
export type BitCrossover =
  | { readonly kind: "uniform"; readonly bias?: number | undefined }
  | { readonly kind: "one-point" }
  | { readonly kind: "two-point" };

export interface BitStringConfig {
  /** Genome length, an integer >= 1. */
  readonly length: number;
  /** Default `{ kind: "flip" }` (rate 1/length). */
  readonly mutation?: BitMutation | undefined;
  /** Default `{ kind: "uniform" }` (bias 0.5). */
  readonly crossover?: BitCrossover | undefined;
}

type Mutate = (child: Uint8Array, rng: Rng) => Uint8Array;
type Cross = (a: Uint8Array, b: Uint8Array, rng: Rng, reuse: Uint8Array | undefined) => Uint8Array;

/** `reuse` when it is a distinct genome of length L (never a parent), else a fresh array. */
function target(
  L: number,
  reuse: Uint8Array | undefined,
  a: Uint8Array,
  b: Uint8Array,
): Uint8Array {
  return reuse !== undefined && reuse.length === L && reuse !== a && reuse !== b
    ? reuse
    : new Uint8Array(L);
}

function probability(p: number, path: string): ConfigError | undefined {
  const t = numberType(p, path);
  if (t !== undefined) return t;
  if (!Number.isFinite(p))
    return configError("not-finite", path, `${path} must be finite, got ${p}`);
  if (p < 0 || p > 1)
    return configError("out-of-range", path, `${path} must be in [0, 1], got ${p}`);
  return undefined;
}

function flip(L: number, rate: number): Mutate {
  if (rate === 1) {
    return (child) => {
      for (let i = 0; i < L; i++) child[i] = child[i]! ^ 1;
      return child;
    };
  }
  // c = 1 / log(1 - rate) < 0; floor(log(1 - u) * c) is a Geometric(rate) skip.
  const c = 1 / log(1 - rate);
  if (rate === 0 || !Number.isFinite(c)) return (child) => child;
  return (child, rng) => {
    let i = Math.floor(log(1 - float(rng)) * c);
    while (i < L) {
      child[i] = child[i]! ^ 1;
      i += 1 + Math.floor(log(1 - float(rng)) * c);
    }
    return child;
  };
}

function uniform(L: number, bias: number): Cross {
  return (a, b, rng, reuse) => {
    const out = target(L, reuse, a, b);
    // Branch-free `chance(rng, bias) ? a[i] : b[i]`: floor(u - bias) is -1
    // exactly when u < bias, else 0; same draw, without the unpredictable
    // branch. (No committed benchmark measures the gain.)
    for (let i = 0; i < L; i++) {
      const ai = a[i]!;
      const bi = b[i]!;
      out[i] = bi ^ ((ai ^ bi) & Math.floor(float(rng) - bias));
    }
    return out;
  };
}

function onePoint(L: number): Cross {
  return (a, b, rng, reuse) => {
    const out = target(L, reuse, a, b);
    if (L === 1) {
      out[0] = a[0]!;
      return out;
    }
    const c = 1 + int(rng, L - 1);
    for (let i = 0; i < c; i++) out[i] = a[i]!;
    for (let i = c; i < L; i++) out[i] = b[i]!;
    return out;
  };
}

function twoPoint(L: number): Cross {
  return (a, b, rng, reuse) => {
    const out = target(L, reuse, a, b);
    let p = int(rng, L + 1);
    let q = int(rng, L + 1);
    if (p > q) {
      const t = p;
      p = q;
      q = t;
    }
    for (let i = 0; i < p; i++) out[i] = a[i]!;
    for (let i = p; i < q; i++) out[i] = b[i]!;
    for (let i = q; i < L; i++) out[i] = a[i]!;
    return out;
  };
}

/**
 * A bit-string representation, or the first invalid field as a `ConfigError`
 * (paths `length`, `mutation.kind`, `mutation.rate`, `crossover.kind`,
 * `crossover.bias`). The instance owns no scratch; operators allocate only
 * when `reuse` is absent. `create` draws `chance(rng, 0.5)` per gene.
 */
export function make(c: BitStringConfig): Result<Representation<Uint8Array>, ConfigError> {
  const L = c.length;
  const lt = numberType(L, "length");
  if (lt !== undefined) return err(lt);
  if (!Number.isSafeInteger(L)) {
    return err(configError("not-integer", "length", `length must be an integer >= 1, got ${L}`));
  }
  if (L < 1) return err(configError("out-of-range", "length", `length must be >= 1, got ${L}`));

  const m = c.mutation ?? { kind: "flip" };
  let mutate: Mutate;
  switch (m.kind) {
    case "flip": {
      const rate = m.rate ?? 1 / L;
      const e = probability(rate, "mutation.rate");
      if (e !== undefined) return err(e);
      mutate = flip(L, rate);
      break;
    }
    default:
      return err(invalidKind("mutation.kind", m, '"flip"'));
  }

  const x = c.crossover ?? { kind: "uniform" };
  let crossover: Cross;
  switch (x.kind) {
    case "uniform": {
      const bias = x.bias ?? 0.5;
      const e = probability(bias, "crossover.bias");
      if (e !== undefined) return err(e);
      crossover = uniform(L, bias);
      break;
    }
    case "one-point":
      crossover = onePoint(L);
      break;
    case "two-point":
      crossover = twoPoint(L);
      break;
    default:
      return err(invalidKind("crossover.kind", x, '"uniform", "one-point", "two-point"'));
  }

  const rep: Representation<Uint8Array> = {
    create: (rng) => {
      const g = new Uint8Array(L);
      for (let i = 0; i < L; i++) g[i] = chance(rng, 0.5) ? 1 : 0;
      return g;
    },
    clone: (src, reuse) => {
      const out =
        reuse !== undefined && reuse.length === L && reuse !== src ? reuse : new Uint8Array(L);
      out.set(src);
      return out;
    },
    crossover,
    mutate,
    validate: (g) => {
      if (!arrayLike(g)) return `must be a Uint8Array or array of 0/1, got ${show(g)}`;
      if (g.length !== L) return `must have length ${L}, got ${g.length}`;
      for (let i = 0; i < L; i++) {
        const b = g[i]!;
        if (b !== 0 && b !== 1) return `gene ${i} must be 0 or 1, got ${b}`;
      }
      return undefined;
    },
  };
  return ok(rep);
}

/** A `kind` outside the union (reachable only from untyped callers). */
function invalidKind(path: string, value: { readonly kind: string }, allowed: string): ConfigError {
  return configError(
    "invalid-choice",
    path,
    `${path} must be one of ${allowed}, got ${value.kind}`,
  );
}

/** `make` that throws `RangeError(message, { cause: ConfigError })` on a bad config. */
export function makeExn(c: BitStringConfig): Representation<Uint8Array> {
  return orThrow(make(c));
}

/** Number of 1 genes (the sum of the bytes; genomes hold only 0 and 1). O(L), no allocation. */
export function count(bits: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < bits.length; i++) n += bits[i]!;
  return n;
}

/**
 * Parses `"0101"` into a genome. Any other character gives `invalid-choice`
 * at path `"[i]"`; the empty string gives `empty` at path `""`. O(n).
 */
export function parse(s: string): Result<Uint8Array, ConfigError> {
  if (s.length === 0) return err(configError("empty", "", "bit string must not be empty"));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 48) out[i] = 0;
    else if (ch === 49) out[i] = 1;
    else {
      return err(
        configError("invalid-choice", `[${i}]`, `[${i}] must be "0" or "1", got "${s.charAt(i)}"`),
      );
    }
  }
  return ok(out);
}

/** The genome as a string of `0`/`1` (any nonzero byte prints `1`). O(L). */
export function format(bits: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bits.length; i++) s += bits[i] === 0 ? "0" : "1";
  return s;
}
