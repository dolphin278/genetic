import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Random from "../Random.ts";
import * as Representation from "../Representation.ts";

type G = Float64Array;
const N = 3;
const MARK = 42; // a crossover child carries MARK in slot 0, so a broken op can target it

function equals(a: G, b: G): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A correct representation; each test overrides one function to break one rule. */
function good(): Representation.Representation<G> {
  return {
    create: (rng) => {
      const g = new Float64Array(N);
      for (let i = 0; i < N; i++) g[i] = Random.float(rng);
      return g;
    },
    clone: (src, reuse) => {
      const out = reuse ?? new Float64Array(N);
      out.set(src);
      return out;
    },
    crossover: (a, b, rng, reuse) => {
      const out = reuse ?? new Float64Array(N);
      for (let i = 0; i < N; i++) out[i] = Random.chance(rng, 0.5) ? a[i]! : b[i]!;
      out[0] = MARK;
      return out;
    },
    mutate: (child, rng) => {
      child[Random.int(rng, N)] = Random.float(rng);
      return child;
    },
  };
}

function failureOf(rep: Representation.Representation<G>): Representation.CheckFailure {
  const r = Representation.check(rep, equals, 7n, 5);
  assert.equal(r[0], false, "check must fail");
  if (r[0]) throw new Error("unreachable");
  return r[1];
}

describe("Representation.check", () => {
  it("passes a correct representation and runs `trials` trials, default 100 (catches a check that skips trials)", () => {
    let creates = 0;
    const rep = good();
    const counted = { ...rep, create: (rng: Random.Rng) => (creates++, rep.create(rng)) };
    assert.deepEqual(Representation.check(counted, equals, 1n), [true, true]);
    assert.equal(creates, 200);
    assert.deepEqual(Representation.check(counted, equals, 1n, 3), [true, true]);
    assert.equal(creates, 206);
  });

  it("trial t draws from Random.stream(seed, t, 0) (catches a check that is not reproducible from the reported trial)", () => {
    const seen: number[] = [];
    const rep = {
      ...good(),
      create: (rng: Random.Rng) => (seen.push(Random.float(rng)), good().create(rng)),
    };
    Representation.check(rep, equals, 9n, 2);
    const r1 = Random.stream(9n, 1, 0);
    const first = Random.float(r1);
    assert.equal(seen[2], first);
  });

  it("R9: reports `threw` with the operator and the cause (catches a check that never fails)", () => {
    const boom = new Error("boom");
    const cases: readonly [
      Partial<Representation.Representation<G>>,
      Representation.CheckFailure["operator"],
    ][] = [
      [
        {
          create: () => {
            throw boom;
          },
        },
        "create",
      ],
      [
        {
          clone: () => {
            throw boom;
          },
        },
        "clone",
      ],
      [
        {
          crossover: () => {
            throw boom;
          },
        },
        "crossover",
      ],
      [
        {
          mutate: () => {
            throw boom;
          },
        },
        "mutate",
      ],
    ];
    for (const [patch, operator] of cases) {
      const f = failureOf({ ...good(), ...patch });
      assert.deepEqual(f, { code: "threw", operator, trial: 0, cause: boom });
    }
  });

  it("R9: reports `returned-input` for clone returning src and crossover returning a parent, on both paths", () => {
    const rep = good();
    const cases: readonly [
      Partial<Representation.Representation<G>>,
      Representation.CheckFailure["operator"],
    ][] = [
      [{ clone: (src) => src }, "clone"],
      [{ clone: (src, reuse) => (src[0] === MARK ? src : rep.clone(src, reuse)) }, "clone"], // only for the child
      [{ clone: (src, reuse) => (reuse !== undefined ? src : rep.clone(src, reuse)) }, "clone"], // only with reuse
      [{ crossover: (a) => a }, "crossover"],
      [{ crossover: (_a, b) => b }, "crossover"],
      // only on the no-reuse path (catches c === a && c === b)
      [
        {
          crossover: (a, b, rng, reuse) =>
            reuse === undefined ? a : rep.crossover(a, b, rng, reuse),
        },
        "crossover",
      ],
      [
        {
          crossover: (a, b, rng, reuse) =>
            reuse === undefined ? b : rep.crossover(a, b, rng, reuse),
        },
        "crossover",
      ],
      [
        {
          crossover: (a, b, rng, reuse) =>
            reuse !== undefined ? b : rep.crossover(a, b, rng, reuse),
        },
        "crossover",
      ],
      [
        {
          crossover: (a, b, rng, reuse) =>
            reuse !== undefined ? a : rep.crossover(a, b, rng, reuse),
        },
        "crossover",
      ],
    ];
    for (const [patch, operator] of cases) {
      assert.deepEqual(failureOf({ ...rep, ...patch }), {
        code: "returned-input",
        operator,
        trial: 0,
      });
    }
  });

  it("R9: reports `parent-modified` when crossover writes a parent, with or without reuse", () => {
    const rep = good();
    const writesA: Partial<Representation.Representation<G>> = {
      crossover: (a, b, rng, reuse) => {
        a[1] = -1;
        return rep.crossover(a, b, rng, reuse);
      },
    };
    const writesBWithReuse: Partial<Representation.Representation<G>> = {
      crossover: (a, b, rng, reuse) => {
        if (reuse !== undefined) b[2] = -1;
        return rep.crossover(a, b, rng, reuse);
      },
    };
    for (const patch of [writesA, writesBWithReuse]) {
      assert.deepEqual(failureOf({ ...rep, ...patch }), {
        code: "parent-modified",
        operator: "crossover",
        trial: 0,
      });
    }
  });

  it("R9: reports `clone-unequal` for a bad copy, a bad child copy and a bad reuse copy", () => {
    const rep = good();
    const zero = (): G => new Float64Array(N);
    const cases: readonly Partial<Representation.Representation<G>>[] = [
      { clone: () => zero() },
      { clone: (src, reuse) => (src[0] === MARK ? zero() : rep.clone(src, reuse)) },
      { clone: (src, reuse) => (reuse !== undefined ? reuse : rep.clone(src, reuse)) },
    ];
    for (const patch of cases) {
      assert.deepEqual(failureOf({ ...rep, ...patch }), {
        code: "clone-unequal",
        operator: "clone",
        trial: 0,
      });
    }
  });

  it("rejects a non-integer or < 1 trial count and a negative seed (catches a check that silently runs 0 trials)", () => {
    for (const t of [0, -1, 1.5, NaN])
      assert.throws(() => Representation.check(good(), equals, 1n, t), RangeError);
    assert.throws(() => Representation.check(good(), equals, -1n), RangeError);
  });
});
