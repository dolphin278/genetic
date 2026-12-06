import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Permutation from "../Permutation.ts";
import * as Representation from "../Representation.ts";
import type { ConfigError } from "../Result.ts";
import * as S from "./fixtures/ScriptedRng.ts";

const perm = (...v: number[]): Int32Array => Int32Array.from(v);
const list = (g: Int32Array): number[] => Array.from(g);
const ident = (n: number): Int32Array => perm(...Array.from({ length: n }, (_, i) => i));

function equals(a: Int32Array, b: Int32Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function errorOf(c: Permutation.PermutationConfig): ConfigError {
  const r = Permutation.make(c);
  if (r[0]) throw new assert.AssertionError({ message: "expected Err" });
  return r[1];
}

const A8 = ident(8);
const B8 = perm(3, 7, 5, 1, 6, 0, 2, 4);

describe("Permutation operators draw exactly as spec §4.5 (ScriptedRng)", () => {
  it("create shuffles the identity with Random.shuffle (catches a non-identity start)", () => {
    // n = 3: i = 2 swaps with int(3) = 0 -> [2,1,0]; i = 1 swaps with int(2) = 0 -> [1,2,0].
    const rng = S.make([S.int(0, 3), S.int(0, 2)]);
    assert.deepEqual(list(Permutation.makeExn({ size: 3 }).create(rng)), [1, 2, 0]);
    assert.equal(S.used(rng), 2);
  });

  it("inversion reverses [min(i,j)..max(i,j)] inclusive, in place (catches an exclusive end)", () => {
    const rep = Permutation.makeExn({ size: 5 });
    const p = ident(5);
    assert.equal(rep.mutate(p, S.make([S.int(3, 5), S.int(1, 4)])), p);
    assert.deepEqual(list(p), [0, 3, 2, 1, 4]);
  });

  it("swap exchanges positions i and j (catches swapping values instead of positions)", () => {
    const rep = Permutation.makeExn({ size: 5, mutation: { kind: "swap" } });
    assert.deepEqual(
      // j = int(n - 1) = 2, shifted past i = 0 -> 3
      list(rep.mutate(perm(4, 3, 2, 1, 0), S.make([S.int(0, 5), S.int(2, 4)]))),
      [1, 3, 2, 4, 0],
    );
  });

  it("insert moves the gene at i to position j, shifting the rest, in both directions (catches a one-way shift)", () => {
    const rep = Permutation.makeExn({ size: 5, mutation: { kind: "insert" } });
    // The second draw is int(n - 1), shifted past i: (1, 2) -> j = 3; (3, 0) -> j = 0.
    assert.deepEqual(
      list(rep.mutate(ident(5), S.make([S.int(1, 5), S.int(2, 4)]))),
      [0, 2, 3, 1, 4],
    );
    assert.deepEqual(
      list(rep.mutate(ident(5), S.make([S.int(3, 5), S.int(0, 4)]))),
      [3, 0, 1, 2, 4],
    );
    // A second draw equal to i moves to i + 1: never a no-op move.
    assert.deepEqual(
      list(rep.mutate(ident(5), S.make([S.int(2, 5), S.int(2, 4)]))),
      [0, 1, 3, 2, 4],
    );
  });

  it("scramble runs Fisher-Yates on [i..j] with int(k+1), k = j-i down to 1 (P3: a cut never at the ends)", () => {
    const rep = Permutation.makeExn({ size: 5, mutation: { kind: "scramble" } });
    // i = 1, j = 3; k = 2 swaps p[3] with p[1 + 0]; k = 1 swaps p[2] with p[1 + 1].
    const rng = S.make([S.int(3, 5), S.int(1, 4), S.int(0, 3), S.int(1, 2)]);
    assert.deepEqual(list(rep.mutate(ident(5), rng)), [0, 3, 2, 1, 4]);
    assert.equal(S.used(rng), 4);
    // Whole range: i = 0, j = 4.
    const full = S.make([
      S.int(0, 5),
      S.int(3, 4),
      S.int(0, 5),
      S.int(0, 4),
      S.int(0, 3),
      S.int(0, 2),
    ]);
    assert.deepEqual(list(rep.mutate(ident(5), full)), [1, 2, 3, 4, 0]);
  });

  it("every mutation picks j != i from int(n - 1), so no move is a no-op, even at n = 2 (catches i = j wasting a mutation)", () => {
    for (const kind of ["inversion", "swap", "insert", "scramble"] as const) {
      const rep = Permutation.makeExn({ size: 2, mutation: { kind } });
      for (const i of [0, 1]) {
        const words = [S.int(i, 2), S.int(0, 1), S.int(0, 2)];
        const rng = S.make(words);
        const p = rep.mutate(ident(2), rng);
        // scramble's own Fisher-Yates draw int(2) = 0 swaps the 2-gene segment
        assert.deepEqual(list(p), [1, 0], `${kind} i=${i}`);
        assert.equal(S.used(rng), kind === "scramble" ? 3 : 2, `${kind}: draw count`);
      }
    }
  });

  it("ox keeps a[i..j] and fills from j+1 in b's order from j+1, wrapping (P1: OX wrap error)", () => {
    const rep = Permutation.makeExn({ size: 8 });
    // Cut 2..4 (draws 4, 2). b from position 5: 0, (2), (4), (3), 7, 5, 1, 6 -> positions 5,6,7,0,1.
    const rng = S.make([S.int(4, 8), S.int(2, 8)]);
    assert.deepEqual(list(rep.crossover(A8, B8, rng, undefined)), [1, 6, 2, 3, 4, 0, 7, 5]);
    assert.equal(S.used(rng), 2);
    // Segment ending at n-1 wraps the fill to position 0.
    assert.deepEqual(
      list(rep.crossover(A8, B8, S.make([S.int(6, 8), S.int(7, 8)]), undefined)),
      [3, 5, 1, 0, 2, 4, 6, 7],
    );
    // Full segment copies a.
    assert.deepEqual(
      list(rep.crossover(A8, B8, S.make([S.int(0, 8), S.int(7, 8)]), undefined)),
      list(A8),
    );
  });

  it("pmx keeps a[i..j] and follows the a->b mapping for b's genes outside it (P1: PMX mapping-cycle bug)", () => {
    const rep = Permutation.makeExn({ size: 8, crossover: { kind: "pmx" } });
    // Segment 2..4 = [2,3,4]. k=0: 3 -> b[3] = 1. k=6: 2 -> b[2] = 5. k=7: 4 -> b[4] = 6.
    const rng = S.make([S.int(2, 8), S.int(4, 8)]);
    assert.deepEqual(list(rep.crossover(A8, B8, rng, undefined)), [1, 7, 2, 3, 4, 0, 5, 6]);
    // A chain longer than one step: a = [0,1,2], b = [1,2,0], segment 0..1 -> k=2: 0 -> b[0]=1 -> b[1]=2.
    const r3 = Permutation.makeExn({ size: 3, crossover: { kind: "pmx" } });
    assert.deepEqual(
      list(r3.crossover(ident(3), perm(1, 2, 0), S.make([S.int(0, 3), S.int(1, 3)]), undefined)),
      [0, 1, 2],
    );
  });

  it("cx: cycles from position 0, the 1st and 3rd from a, the 2nd from b, no draws (P2: cycle bookkeeping)", () => {
    const rep = Permutation.makeExn({ size: 8, crossover: { kind: "cx" } });
    const b = perm(1, 2, 0, 4, 3, 6, 7, 5);
    assert.deepEqual(list(rep.crossover(A8, b, S.make([]), undefined)), [0, 1, 2, 4, 3, 5, 6, 7]);
  });
});

describe("Permutation reuse and ownership", () => {
  it("clone/crossover write into a distinct reuse of size n, else allocate (catches parent corruption via reuse)", () => {
    const rep = Permutation.makeExn({ size: 8 });
    const reuse = new Int32Array(8);
    assert.equal(rep.clone(A8, reuse), reuse);
    assert.deepEqual(list(reuse), list(A8));
    assert.notEqual(rep.clone(A8, A8), A8);
    assert.equal(rep.clone(A8, new Int32Array(3)).length, 8);
    const r2 = new Int32Array(8);
    assert.equal(rep.crossover(A8, B8, S.make([S.int(4, 8), S.int(2, 8)]), r2), r2);
    const a = ident(8);
    const b = perm(3, 7, 5, 1, 6, 0, 2, 4);
    for (const bad of [a, b, new Int32Array(2)]) {
      const out = rep.crossover(a, b, S.make([S.int(4, 8), S.int(2, 8)]), bad);
      assert.ok(out !== a && out !== b);
      assert.deepEqual(
        [list(out), list(a), list(b)],
        [[1, 6, 2, 3, 4, 0, 7, 5], list(A8), list(B8)],
      );
    }
  });

  it("every mutation x crossover passes Representation.check (K1: contract breach in a preset)", () => {
    for (const mutation of ["inversion", "swap", "insert", "scramble"] as const) {
      for (const crossover of ["ox", "pmx", "cx"] as const) {
        for (const size of [2, 9]) {
          const rep = Permutation.makeExn({
            size,
            mutation: { kind: mutation },
            crossover: { kind: crossover },
          });
          assert.deepEqual(
            Representation.check(rep, equals, 3n, 30),
            [true, true],
            `${mutation}/${crossover}/${size}`,
          );
        }
      }
    }
  });
});

describe("Permutation config and helpers", () => {
  it("rejects bad size and unknown kinds with code and path (catches unvalidated input reaching kernels)", () => {
    const cases: [Permutation.PermutationConfig, string, string][] = [
      [{ size: 2.5 }, "not-integer", "size"],
      [{ size: 1 }, "out-of-range", "size"],
      [{ size: 2 ** 31 }, "out-of-range", "size"],
      [{ size: 4, mutation: JSON.parse('{"kind":"flip"}') }, "invalid-choice", "mutation.kind"],
      [{ size: 4, crossover: JSON.parse('{"kind":"sbx"}') }, "invalid-choice", "crossover.kind"],
    ];
    for (const [c, code, path] of cases) {
      const e = errorOf(c);
      assert.deepEqual([e.code, e.path], [code, path], e.message);
    }
    assert.throws(
      () => Permutation.makeExn({ size: 0 }),
      (e: unknown) => e instanceof RangeError && (e.cause as ConfigError).path === "size",
    );
  });

  it("a string size is invalid-type (catches 'got 5' for \"5\")", () => {
    const r = Permutation.make({ size: "5" } as unknown as Permutation.PermutationConfig); // cast-ok: untyped input on purpose
    assert.ok(!r[0] && r[1].code === "invalid-type" && r[1].path === "size");
  });

  it("isPermutation accepts 0..n-1 once each and rejects duplicates and out-of-range values (catches a check that only sums)", () => {
    assert.equal(Permutation.isPermutation(perm(2, 0, 1)), true);
    assert.equal(Permutation.isPermutation(perm()), true);
    assert.equal(Permutation.isPermutation(perm(0, 0, 3)), false); // sums to 3 like 0,1,2
    assert.equal(Permutation.isPermutation(perm(0, 1, 3)), false);
    // in range, only the duplicate makes these invalid (catches seen[v] never set)
    assert.equal(Permutation.isPermutation(perm(1, 1, 0)), false);
    assert.equal(Permutation.isPermutation(perm(0, 2, 2)), false);
    assert.equal(Permutation.isPermutation(perm(-1, 1, 2)), false);
  });
});
