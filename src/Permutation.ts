/**
 * Permutation — an ordering genome (`Int32Array` holding 0..n-1 once each) with four mutations and OX/PMX/CX crossover.
 *
 * When to use: sequencing and routing (TSP, scheduling, assignment), where a
 * genome is an order of n items. `make({ size })` gives a
 * `Representation<Int32Array>` the GA engine accepts as is. No fixed first
 * item: to start a route at a depot, rotate in `fitness` (`s =
 * g.indexOf(depot)`, visit `g[(s + k) % n]`) or evolve the other n - 1 stops
 * and add the depot at both ends. Tour length ignores rotation; arrival times
 * and deadlines do not.
 *
 * Internal design: `make` validates once, picks one closure per operator
 * kind and allocates its scratch (`used: Uint8Array(n)`, `pos:
 * Int32Array(n)`) once. Every operator maps permutations to permutations.
 * Draws come only from the `rng` argument, so a seed replays exactly.
 * `clone`/`crossover` write into `reuse` when it is a distinct genome of
 * size n.
 *
 * Design tradeoffs: the shared scratch makes an instance NOT reentrant: use
 * one instance per engine (and never from two async evaluations at once).
 * Crossover cut points are two independent `int(rng, n)` draws, ordered, so
 * i = j (a one-gene segment) has probability 1/n; mutation positions are
 * always distinct. CX makes no draws. `clone` throws on a source of the
 * wrong length and `validate` rejects non-permutations, so the crossovers
 * (which cycle forever on a non-permutation) only see valid genomes.
 *
 * Prior art: Davis 1985 (OX), Goldberg & Lingle 1985 (PMX), Oliver, Smith
 * & Holland 1987 (CX); inversion/swap/insert/scramble as in Eiben & Smith,
 * "Introduction to Evolutionary Computing", ch. 4.
 *
 * @example
 * ```ts
 * import * as Permutation from "genetic/Permutation";
 * import * as Random from "genetic/Random";
 * const rep = Permutation.makeExn({ size: 6, crossover: { kind: "pmx" } });
 * const rng = Random.stream(1n, 0, 0);
 * const child = rep.mutate(rep.crossover(rep.create(rng), rep.create(rng), rng, undefined), rng);
 * console.log(String(Permutation.isPermutation(child)), String(child[0]));
 * ```
 */

import { arrayLike, numberType, show } from "./internal/Check.ts";
import { int, type Rng, shuffle } from "./Random.ts";
import type { Representation } from "./Representation.ts";
import { type ConfigError, configError, err, ok, orThrow, type Result } from "./Result.ts";

/**
 * One move per call over two distinct positions i != j (i uniform, then j
 * uniform over the other n - 1): `inversion` reverses `[min..max]`; `swap`
 * exchanges positions i and j; `insert` moves the gene at i to position j;
 * `scramble` shuffles `[min..max]`. A move never leaves the genome
 * unchanged by picking i = j. Default `inversion`.
 */
export type PermMutation = { readonly kind: "inversion" | "swap" | "insert" | "scramble" };

/** Order (`ox`, Davis), partially mapped (`pmx`) or cycle (`cx`) crossover. Default `ox`. */
export type PermCrossover = { readonly kind: "ox" | "pmx" | "cx" };

export interface PermutationConfig {
  /** Number of items n, an integer in [2, 2^31 - 1]. */
  readonly size: number;
  /** Default `{ kind: "inversion" }`. */
  readonly mutation?: PermMutation | undefined;
  /** Default `{ kind: "ox" }`. */
  readonly crossover?: PermCrossover | undefined;
}

type Mutate = (child: Int32Array, rng: Rng) => Int32Array;
type Cross = (a: Int32Array, b: Int32Array, rng: Rng, reuse: Int32Array | undefined) => Int32Array;

/** Per-instance scratch, allocated once in `make`. */
interface Scratch {
  readonly n: number;
  /** OX: value already placed. CX: position already assigned. */
  readonly used: Uint8Array;
  /** PMX/CX: position of each value in parent a. */
  readonly pos: Int32Array;
}

const MAX_SIZE = 2147483647;

function target(
  n: number,
  reuse: Int32Array | undefined,
  a: Int32Array,
  b: Int32Array,
): Int32Array {
  return reuse !== undefined && reuse.length === n && reuse !== a && reuse !== b
    ? reuse
    : new Int32Array(n);
}

/** A second position, uniform over the n - 1 positions other than `i`. One draw. */
function other(rng: Rng, n: number, i: number): number {
  const j = int(rng, n - 1);
  return j >= i ? j + 1 : j;
}

function inversion(n: number): Mutate {
  return (p, rng) => {
    let i = int(rng, n);
    let j = other(rng, n, i);
    if (i > j) {
      const t = i;
      i = j;
      j = t;
    }
    while (i < j) {
      const t = p[i]!;
      p[i] = p[j]!;
      p[j] = t;
      i++;
      j--;
    }
    return p;
  };
}

function swap(n: number): Mutate {
  return (p, rng) => {
    const i = int(rng, n);
    const j = other(rng, n, i);
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
    return p;
  };
}

function insert(n: number): Mutate {
  return (p, rng) => {
    const i = int(rng, n);
    const j = other(rng, n, i);
    const v = p[i]!;
    if (i < j) for (let k = i; k < j; k++) p[k] = p[k + 1]!;
    else for (let k = i; k > j; k--) p[k] = p[k - 1]!;
    p[j] = v;
    return p;
  };
}

function scramble(n: number): Mutate {
  return (p, rng) => {
    let i = int(rng, n);
    let j = other(rng, n, i);
    if (i > j) {
      const t = i;
      i = j;
      j = t;
    }
    // Fisher-Yates on p[i..j]: k = j-i down to 1, swap p[i+k] with p[i+int(k+1)].
    for (let k = j - i; k > 0; k--) {
      const r = i + int(rng, k + 1);
      const t = p[i + k]!;
      p[i + k] = p[r]!;
      p[r] = t;
    }
    return p;
  };
}

/** Davis order crossover: a's segment [i..j] in place, the rest in b's order from j+1, wrapping. */
function ox(s: Scratch): Cross {
  const { n, used } = s;
  return (a, b, rng, reuse) => {
    const out = target(n, reuse, a, b);
    let i = int(rng, n);
    let j = int(rng, n);
    if (i > j) {
      const t = i;
      i = j;
      j = t;
    }
    used.fill(0);
    for (let k = i; k <= j; k++) {
      const v = a[k]!;
      out[k] = v;
      used[v] = 1;
    }
    let w = j + 1 === n ? 0 : j + 1;
    let r = w;
    for (let m = j - i + 1; m < n; m++) {
      let v = b[r]!;
      while (used[v] === 1) {
        r = r + 1 === n ? 0 : r + 1;
        v = b[r]!;
      }
      r = r + 1 === n ? 0 : r + 1;
      out[w] = v;
      w = w + 1 === n ? 0 : w + 1;
    }
    return out;
  };
}

/** Partially mapped crossover: a's segment [i..j]; outside it b's gene, followed through the a→b mapping. */
function pmx(s: Scratch): Cross {
  const { n, pos } = s;
  return (a, b, rng, reuse) => {
    const out = target(n, reuse, a, b);
    let i = int(rng, n);
    let j = int(rng, n);
    if (i > j) {
      const t = i;
      i = j;
      j = t;
    }
    for (let k = 0; k < n; k++) pos[a[k]!] = k;
    for (let k = i; k <= j; k++) out[k] = a[k]!;
    for (let k = 0; k < n; k++) {
      if (k >= i && k <= j) continue;
      let v = b[k]!;
      let p = pos[v]!;
      while (p >= i && p <= j) {
        v = b[p]!;
        p = pos[v]!;
      }
      out[k] = v;
    }
    return out;
  };
}

/** Cycle crossover: cycles numbered from position 0; the 1st, 3rd, ... take a's genes, the others b's. No draws. */
function cx(s: Scratch): Cross {
  const { n, used, pos } = s;
  return (a, b, _rng, reuse) => {
    const out = target(n, reuse, a, b);
    for (let k = 0; k < n; k++) pos[a[k]!] = k;
    used.fill(0);
    let fromA = true;
    for (let start = 0; start < n; start++) {
      if (used[start] === 1) continue;
      let k = start;
      do {
        used[k] = 1;
        out[k] = fromA ? a[k]! : b[k]!;
        k = pos[b[k]!]!;
      } while (k !== start);
      fromA = !fromA;
    }
    return out;
  };
}

function invalidKind(path: string, value: { readonly kind: string }, allowed: string): ConfigError {
  return configError(
    "invalid-choice",
    path,
    `${path} must be one of ${allowed}, got ${value.kind}`,
  );
}

/**
 * A permutation representation, or the first invalid field as a
 * `ConfigError` (paths `size`, `mutation.kind`, `crossover.kind`).
 * Allocates the instance's scratch (n bytes + 4n bytes) once; the instance
 * is not reentrant. `create` is the identity shuffled by `Random.shuffle`.
 */
export function make(c: PermutationConfig): Result<Representation<Int32Array>, ConfigError> {
  const n = c.size;
  const nt = numberType(n, "size");
  if (nt !== undefined) return err(nt);
  if (!Number.isSafeInteger(n)) {
    return err(configError("not-integer", "size", `size must be an integer >= 2, got ${n}`));
  }
  if (n < 2 || n > MAX_SIZE) {
    return err(configError("out-of-range", "size", `size must be in [2, 2^31 - 1], got ${n}`));
  }

  const m = c.mutation ?? { kind: "inversion" };
  let mutate: Mutate;
  switch (m.kind) {
    case "inversion":
      mutate = inversion(n);
      break;
    case "swap":
      mutate = swap(n);
      break;
    case "insert":
      mutate = insert(n);
      break;
    case "scramble":
      mutate = scramble(n);
      break;
    default:
      return err(invalidKind("mutation.kind", m, '"inversion", "swap", "insert", "scramble"'));
  }

  const x = c.crossover ?? { kind: "ox" };
  let crossover: Cross;
  switch (x.kind) {
    case "ox":
      crossover = ox({ n, used: new Uint8Array(n), pos: new Int32Array(0) });
      break;
    case "pmx":
      crossover = pmx({ n, used: new Uint8Array(0), pos: new Int32Array(n) });
      break;
    case "cx":
      crossover = cx({ n, used: new Uint8Array(n), pos: new Int32Array(n) });
      break;
    default:
      return err(invalidKind("crossover.kind", x, '"ox", "pmx", "cx"'));
  }

  const rep: Representation<Int32Array> = {
    create: (rng) => {
      const p = new Int32Array(n);
      for (let i = 0; i < n; i++) p[i] = i;
      shuffle(rng, p);
      return p;
    },
    clone: (src, reuse) => {
      // A short source would leave a zero-padded non-permutation that sends
      // OX/PMX/CX into an endless cycle; `validate` keeps such genomes out.
      if (src.length !== n) {
        throw new RangeError(`Permutation.clone: source must have length ${n}, got ${src.length}`);
      }
      const out =
        reuse !== undefined && reuse.length === n && reuse !== src ? reuse : new Int32Array(n);
      out.set(src);
      return out;
    },
    crossover,
    mutate,
    validate: (g) => {
      if (!arrayLike(g)) return `must be an Int32Array or integer array, got ${show(g)}`;
      if (g.length !== n) return `must have length ${n}, got ${g.length}`;
      return isPermutation(g) ? undefined : `must hold each of 0..${n - 1} exactly once`;
    },
  };
  return ok(rep);
}

/** `make` that throws `RangeError(message, { cause: ConfigError })` on a bad config. */
export function makeExn(c: PermutationConfig): Representation<Int32Array> {
  return orThrow(make(c));
}

/**
 * True when `p` holds each of 0..p.length-1 exactly once. Every element must
 * be an integer: from JavaScript, `[0, 0.5]` is not a permutation (an
 * Int32Array would truncate it to `[0, 0]`). O(n); allocates `Uint8Array(n)`.
 */
export function isPermutation(p: Int32Array): boolean {
  const n = p.length;
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = p[i]!;
    if (!Number.isInteger(v) || v < 0 || v >= n || seen[v] === 1) return false;
    seen[v] = 1;
  }
  return true;
}
