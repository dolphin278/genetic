import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import { symmetric } from "../../internal/Eigen.ts";
import * as Random from "../../Random.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);

/** V·diag(d)·V^T reproduces `a` and V is orthonormal, to a tolerance relative to the largest entry. */
function decomposes(a: Float64Array, n: number): boolean {
  const v = a.slice();
  const d = new Float64Array(n);
  symmetric(v, d, new Float64Array(n), n);
  let big = 0;
  for (let i = 0; i < n * n; i++) big = Math.max(big, Math.abs(a[i]!));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let rebuilt = 0;
      let dot = 0;
      for (let k = 0; k < n; k++) {
        rebuilt += v[i * n + k]! * d[k]! * v[j * n + k]!;
        dot += v[k * n + i]! * v[k * n + j]!;
      }
      if (!(Math.abs(rebuilt - a[i * n + j]!) <= 1e-12 * n * big)) return false;
      if (!(Math.abs(dot - (i === j ? 1 : 0)) <= 1e-12 * n)) return false;
    }
  }
  return true;
}

const entryArb = Arb.oneOf(
  Arb.constant(0),
  Arb.constantFrom(1, -1, 2),
  Arb.float(-1e3, 1e3),
  Arb.float(-1e-9, 1e-9),
);

describe("Eigen properties", () => {
  it("E1: any symmetric matrix is rebuilt from orthonormal vectors (catches a wrong index in the reduction or the rotation)", () => {
    Prop.assert(
      Arb.tuple(Arb.integer(1, 8), Arb.array(entryArb, { minLength: 36, maxLength: 36 })),
      ([n, entries]) => {
        const a = new Float64Array(n * n);
        let next = 0;
        for (let i = 0; i < n; i++) {
          for (let j = i; j < n; j++) {
            a[i * n + j] = entries[next]!;
            a[j * n + i] = entries[next]!;
            next++;
          }
        }
        return decomposes(a, n);
      },
      { numRuns: runs },
    );
  });

  it("E2: repeated and near-zero eigenvalues, as a covariance has them (catches an early exit on a degenerate block)", () => {
    const valueArb = Arb.constantFrom(0, 1, 1, 1e-14, 1e6, 3);
    Prop.assert(
      Arb.tuple(seedArb, Arb.array(valueArb, { minLength: 1, maxLength: 8 })),
      ([seed, values]) => {
        const n = values.length;
        // Q·diag·Q^T with Q a product of random Householder reflections.
        const a = new Float64Array(n * n);
        for (let i = 0; i < n; i++) a[i * n + i] = values[i]!;
        const rng = Random.make(seed);
        const u = new Float64Array(n);
        const au = new Float64Array(n);
        for (let r = 0; r < 3; r++) {
          let norm = 0;
          for (let i = 0; i < n; i++) {
            u[i] = Random.gaussian(rng);
            norm += u[i]! * u[i]!;
          }
          if (norm === 0) continue;
          const b = 2 / norm;
          let uau = 0;
          for (let i = 0; i < n; i++) {
            let s = 0;
            for (let j = 0; j < n; j++) s += a[i * n + j]! * u[j]!;
            au[i] = s;
            uau += u[i]! * s;
          }
          for (let i = 0; i < n; i++) {
            for (let j = i; j < n; j++) {
              const x =
                a[i * n + j]! - b * (u[i]! * au[j]! + au[i]! * u[j]!) + b * b * uau * u[i]! * u[j]!;
              a[i * n + j] = x;
              a[j * n + i] = x;
            }
          }
        }
        return decomposes(a, n);
      },
      { numRuns: runs },
    );
  });
});
