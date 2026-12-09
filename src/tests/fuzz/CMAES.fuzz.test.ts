import { describe, it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as CMAES from "../../CMAES.ts";
import * as GA from "../../GA.ts";
import * as CmaKernel from "../../internal/CmaKernel.ts";
import * as Random from "../../Random.ts";
import * as Stop from "../../Stop.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

const runs = fuzzRuns();
const seedArb = Arb.bigint(0n, (1n << 64n) - 1n);
const rounds = Arb.integer(1, 30);
const sigmaArb = Arb.oneOf(Arb.constantFrom(1, 0.3, 1e-9), Arb.float(1e-6, 1));

/** One dimension's bounds, from tiny spans at huge offsets to spans near the largest double. */
const boundArb = Arb.oneOf(
  Arb.map(Arb.tuple(Arb.float(-1e6, 1e6), Arb.float(1e-9, 1e6)), ([l, s]) => [l, l + s] as const),
  Arb.constantFrom(
    [-4e307, 4e307] as const,
    [1e300, 1.0000000000000002e300] as const,
    [0, 5e-324] as const,
    [1, 1.0000000000000002] as const,
    [-0.1, 0.3] as const,
  ),
);
const boundsArb = Arb.array(boundArb, { minLength: 1, maxLength: 4 });

/** What a round is told: unrelated values, a plateau, all equal, or non-finite. */
const kindArb = Arb.constantFrom("random", "plateau", "flat", "nan", "infinite");

function values(kind: string, out: Float64Array, rng: Random.Rng): void {
  for (let i = 0; i < out.length; i++) {
    out[i] =
      kind === "random"
        ? Random.gaussian(rng)
        : kind === "plateau"
          ? Random.int(rng, 3)
          : kind === "flat"
            ? 7
            : kind === "nan"
              ? NaN
              : -Infinity;
  }
}

/** Dense ranks: the smallest strictly increasing stand-in for `xs`, ties kept. */
function ranks(xs: Float64Array): Float64Array {
  const sorted = Array.from(new Set(xs)).sort((a, b) => a - b);
  return xs.map((x) => sorted.indexOf(x));
}

function tell(es: GA.Ga<Float64Array>, f: Float64Array): boolean {
  return GA.tell(es, f)[0];
}

describe("CMAES properties", () => {
  it("C1: whatever the box and the fitness, every candidate is inside the bounds and converged never turns back (catches an unclamped mirror or a revived search)", () => {
    Prop.assert(
      Arb.tuple(
        seedArb,
        boundsArb,
        sigmaArb,
        Arb.integer(4, 9),
        Arb.array(kindArb, { minLength: 1, maxLength: 40 }),
      ),
      ([seed, bounds, sigma, populationSize, kinds]) => {
        const lower = bounds.map((b) => b[0]);
        const upper = bounds.map((b) => b[1]);
        const made = CMAES.makeManual({
          lower,
          upper,
          sense: "minimize",
          sigma,
          populationSize,
          seed,
          nonFinite: "worst",
        });
        if (!made[0]) return lower.some((l, i) => !(l < upper[i]!)); // rounding can collapse a span
        const es = made[1];
        const rng = Random.make(seed);
        let done = false;
        for (const kind of kinds) {
          const batch = GA.ask(es);
          if (batch.length !== populationSize) return false;
          for (const x of batch) {
            for (let i = 0; i < x.length; i++) {
              if (!(x[i]! >= lower[i]! && x[i]! <= upper[i]!)) return false;
            }
          }
          const f = GA.fitnessBuffer(es);
          values(kind, f, rng);
          if (!tell(es, f)) return false;
          if (done && !GA.converged(es)) return false;
          done = GA.converged(es);
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("C2: telling ranks instead of values gives the same candidates (catches an update that reads fitness values)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(1, 4), rounds, Arb.constantFrom("random", "plateau", "flat")),
      ([seed, d, n, kind]) => {
        const config = {
          lower: Array.from({ length: d }, () => -2),
          upper: Array.from({ length: d }, () => 3),
          sense: "minimize" as const,
          seed,
        };
        const a = CMAES.makeManualExn(config);
        const b = CMAES.makeManualExn(config);
        const rng = Random.make(seed);
        for (let g = 0; g < n; g++) {
          const x = GA.ask(a);
          const y = GA.ask(b);
          if (!x.every((row, k) => row.every((v, i) => Object.is(v, y[k]![i])))) return false;
          const f = GA.fitnessBuffer(a);
          values(kind, f, rng);
          GA.fitnessBuffer(b).set(ranks(f));
          if (!tell(a, f) || !tell(b, GA.fitnessBuffer(b))) return false;
          if (GA.converged(a) !== GA.converged(b)) return false;
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("C3: scaling the box by a power of two scales every candidate exactly, and shifting it shifts them (catches a search that depends on the units of the variables)", () => {
    Prop.assert(
      Arb.tuple(
        seedArb,
        Arb.integer(1, 4),
        rounds,
        Arb.integer(-20, 20),
        Arb.integer(-1000, 1000),
        Arb.boolean(),
      ),
      ([seed, d, n, exponent, shift, withStart]) => {
        const scale = 2 ** exponent;
        const make = (a: number, b: number): GA.Ga<Float64Array, "manual"> =>
          CMAES.makeManualExn({
            lower: Array.from({ length: d }, () => -4 * a + b),
            upper: Array.from({ length: d }, () => 4 * a + b),
            start: withStart ? Array.from({ length: d }, () => a + b) : undefined,
            sense: "minimize",
            seed,
          });
        const base = make(1, 0);
        const scaled = make(scale, 0);
        const shifted = make(1, shift);
        const rng = Random.make(seed);
        for (let g = 0; g < n; g++) {
          const x = GA.ask(base);
          const y = GA.ask(scaled);
          const z = GA.ask(shifted);
          for (let k = 0; k < x.length; k++) {
            for (let i = 0; i < d; i++) {
              if (y[k]![i] !== x[k]![i]! * scale) return false;
              if (!(Math.abs(z[k]![i]! - shift - x[k]![i]!) <= 1e-12)) return false;
            }
          }
          const f = GA.fitnessBuffer(base);
          values("random", f, rng);
          GA.fitnessBuffer(scaled).set(f);
          GA.fitnessBuffer(shifted).set(f);
          if (!tell(base, f)) return false;
          tell(scaled, GA.fitnessBuffer(scaled));
          tell(shifted, GA.fitnessBuffer(shifted));
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("C4: run ends with converged exactly when the engine converged and no listed stop holds (catches a driver that overrides or ignores a stop)", () => {
    Prop.assert(
      Arb.tuple(seedArb, Arb.integer(0, 40), Arb.integer(1, 40), Arb.integer(1, 3)),
      ([seed, generations, split, levels]) => {
        // A staircase: ties often, so runs converge at many different rounds.
        const es = CMAES.makeExn({
          lower: [-1],
          upper: [1],
          sense: "minimize",
          seed,
          fitness: (x) => Math.floor(x[0]! * (levels - 1)),
        });
        GA.run(es, [Stop.generations(split)]);
        const out = GA.run(es, [Stop.generations(generations)]);
        const budget = out.generation >= generations;
        return out.stopReason === (budget ? "generations" : "converged")
          ? budget || GA.converged(es)
          : false;
      },
      { numRuns: runs },
    );
  });

  it("C5: whatever the spread of C's diagonal, an update that moves nothing keeps S C S and S pc (catches a relief that changes the distribution)", () => {
    Prop.assert(
      Arb.tuple(
        Arb.array(Arb.tuple(Arb.integer(-12, 12), Arb.float(-1, 1)), {
          minLength: 2,
          maxLength: 4,
        }),
        Arb.float(0, 0.3),
      ),
      ([axes, rho]) => {
        const n = axes.length;
        const es = CmaKernel.make(
          axes.map(() => 0),
          axes.map(() => 1),
          4,
          0.3,
          axes.map(() => 0.5),
        );
        const sd = axes.map(([e]) => 10 ** e);
        for (let i = 0; i < n; i++) {
          es.pc[i] = sd[i]! * axes[i]![1];
          for (let j = i; j < n; j++) es.C[i * n + j] = (i === j ? 1 : rho) * sd[i]! * sd[j]!;
        }
        // No sample: Y and Z are zero, so C only decays and gains the rank-one term.
        es.started = true;
        const keep = 1 - es.c1 - es.cmu * es.weightSum;
        const path = es.pc.map((p) => (1 - es.cc) * p);
        const before = es.C.slice();
        // Run the round on which the decomposition is due.
        es.updates = es.every - 1;
        CmaKernel.update(
          es,
          Int32Array.of(0, 1, 2, 3),
          new Float64Array(4),
          Float64Array.of(1, 2, 3, 4),
        );
        for (let i = 0; i < n; i++) {
          if (!(Math.abs(es.pc[i]! * es.scale[i]! - path[i]!) <= 1e-12 * sd[i]!)) return false;
          for (let j = i; j < n; j++) {
            const expected = keep * before[i * n + j]! + es.c1 * path[i]! * path[j]!;
            const actual = es.C[i * n + j]! * es.scale[i]! * es.scale[j]!;
            if (!(Math.abs(actual - expected) <= 1e-12 * sd[i]! * sd[j]!)) return false;
          }
        }
        return true;
      },
      { numRuns: runs },
    );
  });

  it("C6: the box transform keeps any real inside [0, 1], never moves faster than its input, repeats with its period, and unfold inverts it (catches a kink, an overshoot past a bound, a wrong period or an inverse off by the margin)", () => {
    const wide = Arb.oneOf(Arb.float(-4, 4), Arb.float(-1e6, 1e6), Arb.float(-1e12, 1e12));
    Prop.assert(
      Arb.tuple(wide, Arb.float(-1e-3, 1e-3), Arb.float(0, 1)),
      ([u, h, y]) => {
        const f = CmaKernel.fold(u);
        if (!(f >= 0 && f <= 1)) return false;
        // The slope is at most 1 (the identity is the steepest piece), for the step the sum really made.
        const g = CmaKernel.fold(u + h);
        if (!(Math.abs(g - f) <= Math.abs(u + h - u) + 1e-12)) return false;
        // Period 2 (1 + 2 * 0.05), checked where the shift keeps more than 1e-9 of precision.
        if (Math.abs(u) <= 1e3 && !(Math.abs(CmaKernel.fold(u + 2.2) - f) <= 1e-9)) return false;
        return Math.abs(CmaKernel.fold(CmaKernel.unfold(y)) - y) <= 1e-12;
      },
      { numRuns: runs },
    );
  });
});
