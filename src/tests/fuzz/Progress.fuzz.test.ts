import { it } from "node:test";
import assert from "node:assert/strict";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as GA from "../../GA.ts";
import * as Progress from "../../Progress.ts";
import * as Stop from "../../Stop.ts";
import * as TinyRep from "../fixtures/TinyRep.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

type G = Float64Array;

interface Case {
  readonly seed: bigint;
  readonly maximize: boolean;
  readonly size: number;
  readonly every: number;
  readonly stops: readonly Stop.Stop[];
  readonly tickMs: number;
  readonly constrained: boolean;
}

const stopArb = Arb.oneOf<Stop.Stop>(
  Arb.map(Arb.integer(0, 15), (n) => Stop.generations(n)),
  Arb.map(Arb.integer(1, 150), (n) => Stop.evaluations(n)),
  Arb.map(Arb.float(-3, 3), (f) => Stop.target(f)),
  Arb.map(Arb.integer(1, 6), (n) => Stop.stagnation(n)),
  Arb.map(Arb.integer(1, 5_000), (ms) => Stop.time(ms)),
);

const caseArb = Arb.map(
  Arb.tuple(
    Arb.bigint(0n, 1000n),
    Arb.boolean(),
    Arb.integer(2, 8),
    Arb.integer(0, 4),
    Arb.array(stopArb, { minLength: 0, maxLength: 3 }),
    Arb.constantFrom(0, 0.001, 7, 250, 1e6),
    Arb.boolean(),
  ),
  ([seed, maximize, size, every, stops, tickMs, constrained]): Case => ({
    seed,
    maximize,
    size,
    every,
    // Always bounded: a 20-round cap keeps each case short.
    stops: [...stops, Stop.generations(20)],
    tickMs,
    constrained,
  }),
);

/** Runs the case; returns the reporter output and the Outcome. */
function runCase(c: Case, format: "text" | "jsonl", timing: boolean, tickMs: number) {
  let t = 0;
  const lines: string[] = [];
  const ga = GA.makeExn<G>({
    representation: TinyRep.make(3).rep,
    sense: c.maximize ? "maximize" : "minimize",
    populationSize: c.size,
    fitness: TinyRep.sum,
    violation: c.constrained ? (g) => (g[0]! > 0.5 ? g[0]! - 0.5 : 0) : undefined,
    seed: c.seed,
    clock: () => (t += tickMs),
  });
  const out = GA.run(
    ga,
    c.stops,
    Progress.reporter({
      format,
      timing,
      every: c.every === 0 ? undefined : c.every,
      write: (s) => void lines.push(s),
    }),
  );
  return { lines, out };
}

function record(line: string): Record<string, unknown> {
  const v: unknown = JSON.parse(line);
  if (typeof v !== "object" || v === null) throw new Error(`not an object: ${line}`);
  return v as Record<string, unknown>; // cast-ok: JSON object checked above
}

it("JSON Lines: start first, end last, every line parses and agrees with the Outcome (catches a malformed or contradictory record)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const { lines, out } = runCase(c, "jsonl", true, c.tickMs);
      const recs = lines.map(record);
      assert.equal(recs[0]!["type"], "start");
      const end = recs.at(-1)!;
      assert.equal(end["type"], "end");
      assert.equal(recs.filter((r) => r["type"] !== "step").length, 2);
      assert.equal(end["stopReason"], out.stopReason);
      assert.equal(end["generation"], out.generation);
      assert.equal(end["evaluations"], out.evaluations);
      assert.equal(end["best"], Number.isFinite(out.best.fitness) ? out.best.fitness : null);
      let lastProgress = -1;
      for (const r of recs) {
        if (r["improvedAt"] !== undefined && r["improvedAt"] !== null) {
          const at = Number(r["improvedAt"]);
          assert.ok(at <= Number(r["generation"]));
          assert.equal(r["sinceImprovement"], Number(r["generation"]) - at);
        }
        if (r["type"] !== "step") continue;
        const p = r["progress"];
        if (p !== null) {
          assert.ok(typeof p === "number" && p >= 0 && p <= 1, `progress ${String(p)}`);
          assert.ok(p >= lastProgress, "progress went backwards");
          lastProgress = p;
        }
        const eta = r["etaMs"];
        assert.ok(eta === null || (typeof eta === "number" && eta >= 0));
      }
      return true;
    },
    { numRuns: Math.max(1, Math.floor(fuzzRuns() / 10)) },
  );
});

it("timing false: output bytes do not depend on the clock, in both formats (catches goldens broken by machine speed)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      // Time stops make the trajectory clock-dependent; drop them for this property.
      const stops = c.stops.filter((s) => s.kind !== "time");
      const d = { ...c, stops };
      for (const format of ["text", "jsonl"] as const) {
        const a = runCase(d, format, false, c.tickMs).lines.join("");
        const b = runCase(d, format, false, c.tickMs * 3 + 1).lines.join("");
        assert.equal(a, b);
        assert.doesNotMatch(a, /NaN|undefined|Infinity/);
        assert.ok(a.endsWith("\n"));
      }
      return true;
    },
    { numRuns: Math.max(1, Math.floor(fuzzRuns() / 10)) },
  );
});
