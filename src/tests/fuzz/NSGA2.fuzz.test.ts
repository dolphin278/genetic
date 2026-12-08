import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Async from "../../Async.ts";
import * as BitString from "../../BitString.ts";
import * as GA from "../../GA.ts";
import * as NSGA2 from "../../NSGA2.ts";
import * as Random from "../../Random.ts";
import * as Stop from "../../Stop.ts";
import { rank, workspace } from "../../internal/Pareto.ts";
import * as TinyRep from "../fixtures/TinyRep.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

type G = Float64Array;

/** A row for ranking: canonical objectives (lower is better) and violation. */
interface Row {
  readonly values: readonly number[];
  readonly violation: number;
}

/** Naive constrained domination. */
function dominates(a: Row, b: Row): boolean {
  if (a.violation !== b.violation) return a.violation < b.violation;
  return a.values.every((x, j) => x <= b.values[j]!) && a.values.some((x, j) => x < b.values[j]!);
}

/** Naive NSGA-II ranking: fronts by repeated filtering, then crowding, then dense positions. */
function naive(rows: readonly Row[]): { front: number[]; position: number[] } {
  const n = rows.length;
  const front = Array.from({ length: n }, () => -1);
  const crowd = Array.from({ length: n }, () => 0);
  let left = rows.map((_, i) => i);
  for (let f = 0; left.length > 0; f++) {
    const members = left.filter((i) => !left.some((j) => dominates(rows[j]!, rows[i]!)));
    left = left.filter((i) => !members.includes(i));
    for (const i of members) front[i] = f;
    if (rows[members[0]!]!.violation === Infinity) continue;
    for (let j = 0; j < rows[0]!.values.length; j++) {
      const at = (i: number): number => rows[i]!.values[j]!;
      const sorted = members.toSorted((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : a - b));
      const first = sorted[0]!;
      const last = sorted.at(-1)!;
      crowd[first] = Infinity;
      crowd[last] = Infinity;
      const span = at(last) / 2 - at(first) / 2;
      if (!(span > 0)) continue;
      for (let k = 1; k < sorted.length - 1; k++) {
        const i = sorted[k]!;
        crowd[i] = crowd[i]! + (at(sorted[k + 1]!) / 2 - at(sorted[k - 1]!) / 2) / span;
      }
    }
  }
  const position = front.map(
    (f, i) => front.filter((g, k) => g < f || (g === f && crowd[k]! > crowd[i]!)).length,
  );
  return { front, position };
}

const value = Arb.oneOf(
  Arb.constantFrom(0, -0, 1, 2, 3, -1, 1.7e308, -1.7e308, Number.MIN_VALUE, -Number.MIN_VALUE),
  Arb.float(-10, 10),
);

const rowsArb: Arb.Arbitrary<Row[]> = Arb.gen((pick) => {
  const m = pick(Arb.integer(2, 4));
  const n = pick(Arb.integer(1, 40));
  const rows: Row[] = [];
  for (let i = 0; i < n; i++) {
    // One row in eight is invalid; violations are mostly 0 with ties among the rest.
    if (pick(Arb.integer(0, 7)) === 0) {
      rows.push({ values: Array.from({ length: m }, () => Infinity), violation: Infinity });
    } else {
      rows.push({
        values: pick(Arb.array(value, { minLength: m, maxLength: m })),
        violation: pick(Arb.constantFrom(0, 0, 0, 0, 1, 2.5)),
      });
    }
  }
  return rows;
});

it("N1: ranking equals a naive non-dominated sort with crowding, with ties, violations, invalid rows and huge values (catches peeling or crowding bugs)", () => {
  const ws = workspace(40); // shared across cases: also catches stale buffers
  Prop.assert(
    rowsArb,
    (rows) => {
      const n = rows.length;
      const m = rows[0]!.values.length;
      const front = new Float64Array(n);
      const score = new Float64Array(n);
      rank(
        ws,
        Float64Array.from(rows.flatMap((r) => r.values)),
        m,
        Float64Array.from(rows, (r) => r.violation),
        n,
        front,
        score,
      );
      const want = naive(rows);
      return want.front.every((f, i) => front[i] === f && score[i] === want.position[i]);
    },
    { numRuns: fuzzRuns() },
  );
});

interface Case {
  readonly m: number;
  readonly size: number;
  readonly maximize: readonly boolean[];
  readonly crossoverRate: number;
  readonly mutationRate: number;
  readonly seed: bigint;
  /** 0: smooth; 1: coarse steps (ties and duplicates); 2: some NaN under "worst"; 3: with violation. */
  readonly landscape: number;
  readonly generations: number;
}

const rate = Arb.oneOf(Arb.constantFrom(0, 1, 0.5), Arb.float(0, 1));
const caseArb: Arb.Arbitrary<Case> = Arb.gen((pick) => {
  const m = pick(Arb.integer(2, 4));
  return {
    m,
    size: pick(Arb.integer(2, 16)),
    maximize: pick(Arb.array(Arb.boolean(), { minLength: m, maxLength: m })),
    crossoverRate: pick(rate),
    mutationRate: pick(rate),
    seed: pick(Arb.bigint(0n, 2n ** 64n - 1n)),
    landscape: pick(Arb.integer(0, 3)),
    generations: pick(Arb.integer(0, 8)),
  };
});

const GENES = 3;

function fitnessOf(c: Case): (g: G) => number[] {
  return (g) => {
    const out: number[] = [];
    for (let j = 0; j < c.m; j++) {
      let x = g[j % GENES]! - 0.5 * g[(j + 1) % GENES]!;
      if (c.landscape === 1) x = Math.floor(x * 3);
      out.push(c.landscape === 2 && g[0]! < 0.3 && j === c.m - 1 ? NaN : x);
    }
    return out;
  };
}

function violationOf(c: Case): ((g: G) => number) | undefined {
  return c.landscape === 3 || c.landscape === 2
    ? (g) => (g[1]! > 0.6 ? 0 : Math.floor((0.6 - g[1]!) * 4))
    : undefined;
}

interface Member {
  readonly genome: G;
  readonly row: Row;
  readonly fitness: readonly number[];
  readonly position: number;
  readonly front: number;
  /** Row in the ranked union: breaks ties between equal vectors. */
  readonly slot: number;
}

/** A plain NSGA-II over the same operators and streams: every batch and every front. */
function reference(c: Case): { batches: G[][]; fronts: string[] } {
  const { rep } = TinyRep.make(GENES);
  const fitness = fitnessOf(c);
  const violation = violationOf(c);
  const evaluate = (genome: G): Omit<Member, "position" | "front" | "slot"> => {
    const raw = fitness(genome);
    const valid = raw.every(Number.isFinite);
    return {
      genome,
      fitness: raw,
      row: {
        values: raw.map((x, j) => (!valid ? Infinity : c.maximize[j] ? -x : x)),
        violation: valid ? (violation?.(genome) ?? 0) : Infinity,
      },
    };
  };
  const ranked = (union: readonly Omit<Member, "position" | "front" | "slot">[]): Member[] => {
    const r = naive(union.map((u) => u.row));
    return union.map((u, i) => ({ ...u, position: r.position[i]!, front: r.front[i]!, slot: i }));
  };
  const describe = (population: readonly Member[]): string => {
    const valid = population.filter((p) => p.front === 0 && p.row.violation < Infinity);
    const lex = (a: Member, b: Member): number => {
      for (let j = 0; j < c.m; j++) {
        const x = a.row.values[j]!;
        const y = b.row.values[j]!;
        if (x !== y) return x < y ? -1 : 1;
      }
      return 0;
    };
    const sorted = valid.toSorted((a, b) => lex(a, b) || a.slot - b.slot);
    return sorted
      .filter((p, i) => i === 0 || lex(sorted[i - 1]!, p) !== 0)
      .map((p) => `${p.fitness.join("/")}@${p.row.violation} ${p.genome.join(",")}`)
      .join("\n");
  };
  const first = Random.stream(c.seed, 0, 0);
  const initial: G[] = [];
  for (let i = 0; i < c.size; i++) initial.push(rep.create(first));
  const batches = [initial];
  let population = ranked(initial.map(evaluate));
  const fronts = [describe(population)];
  for (let g = 1; g <= c.generations; g++) {
    const rng = Random.stream(c.seed, g, 1);
    const wins = (a: Member, b: Member): boolean =>
      a.row.violation < b.row.violation ||
      (a.row.violation === b.row.violation && a.position < b.position);
    const parents: Member[] = [];
    for (let p = 0; p < 2 * c.size; p++) {
      const one = population[Random.int(rng, c.size)]!;
      const two = population[Random.int(rng, c.size)]!;
      parents.push(wins(two, one) ? two : one);
    }
    const children: G[] = [];
    for (let k = 0; k < c.size; k++) {
      const a = parents[2 * k]!.genome;
      const b = parents[2 * k + 1]!.genome;
      let child = Random.chance(rng, c.crossoverRate)
        ? rep.crossover(a, b, rng, undefined)
        : rep.clone(a, undefined);
      if (Random.chance(rng, c.mutationRate)) child = rep.mutate(child, rng);
      children.push(child);
    }
    batches.push(children);
    const union = ranked([...population, ...children.map(evaluate)]);
    population = union
      .toSorted(
        (a, b) =>
          (a.row.violation < b.row.violation ? -1 : a.row.violation > b.row.violation ? 1 : 0) ||
          a.position - b.position ||
          b.slot - a.slot,
      )
      .slice(0, c.size);
    fronts.push(describe(population));
  }
  return { batches, fronts };
}

function text(front: readonly NSGA2.Point<G>[]): string {
  return front.map((p) => `${p.fitness.join("/")}@${p.violation} ${p.genome.join(",")}`).join("\n");
}

const runs = Math.max(1, Math.floor(fuzzRuns() / 20));

it("N2: every batch and front equals a naive NSGA-II on random configs (catches handle, survival, staging or draw-order bugs)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const want = reference(c);
      const engine = NSGA2.makeManualExn<G>({
        representation: TinyRep.make(GENES).rep,
        sense: c.maximize.map((x): GA.Sense => (x ? "maximize" : "minimize")),
        populationSize: c.size,
        violation: violationOf(c),
        crossoverRate: c.crossoverRate,
        mutationRate: c.mutationRate,
        seed: c.seed,
        nonFinite: "worst",
      });
      const fitness = fitnessOf(c);
      for (let g = 0; g <= c.generations; g++) {
        const batch = NSGA2.ask(engine);
        if (!batch.every((x, i) => TinyRep.equals(x, want.batches[g]![i]!))) return false;
        const told = NSGA2.tell(engine, batch.map(fitness));
        if (!told[0]) return false;
        const front = NSGA2.front(engine);
        if (text(front) !== want.fronts[g] || told[1].frontSize !== front.length) return false;
      }
      return true;
    },
    { numRuns: runs },
  );
});

it("N3: with every genome of a small space in generation 0, the front is the brute-force Pareto set (catches a dominated or missing point)", () => {
  const BITS = 5;
  const SPACE = 1 << BITS;
  const all: Uint8Array[] = [];
  for (let x = 0; x < SPACE; x++) {
    all.push(Uint8Array.from({ length: BITS }, (_, i) => (x >> i) & 1));
  }
  const index = (g: Uint8Array): number => g.reduce((s, bit, i) => s + (bit << i), 0);
  const table = Arb.array(Arb.array(Arb.integer(0, 4), { minLength: 3, maxLength: 3 }), {
    minLength: SPACE,
    maxLength: SPACE,
  });
  Prop.assert(
    table,
    (values) => {
      const engine = NSGA2.makeExn({
        representation: BitString.makeExn({ length: BITS }),
        sense: ["minimize", "minimize", "minimize"],
        fitness: (g) => values[index(g)]!,
        populationSize: SPACE,
        initial: all,
        seed: 1n,
      });
      const out = NSGA2.run(engine, [Stop.generations(0)]);
      const rows = values.map((v): Row => ({ values: v, violation: 0 }));
      const want = new Set(
        rows.filter((r) => !rows.some((o) => dominates(o, r))).map((r) => r.values.join()),
      );
      const got = out.front.map((p) => p.fitness.join());
      return (
        got.length === want.size &&
        new Set(got).size === got.length &&
        got.every((v) => want.has(v))
      );
    },
    { numRuns: runs },
  );
});

it("N4: run and runAsync under limitMany reach one front for any concurrency (catches completion order leaking in)", async () => {
  await Prop.assertAsync(
    Arb.tuple(caseArb, Arb.integer(1, 8)),
    async ([c, concurrency]) => {
      const config = {
        representation: TinyRep.make(GENES).rep,
        sense: c.maximize.map((x): GA.Sense => (x ? "maximize" : "minimize")),
        populationSize: c.size,
        violation: violationOf(c),
        seed: c.seed,
        nonFinite: "worst",
      } as const;
      const fitness = fitnessOf(c);
      const until = [Stop.generations(c.generations)];
      const sync = NSGA2.run(NSGA2.makeExn({ ...config, fitness }), until);
      const evaluate = Async.limitMany(async (g: G) => {
        // Uneven numbers of microtasks reorder completions.
        for (let i = 0; i < g[0]! * 4; i++) await Promise.resolve();
        return fitness(g);
      }, concurrency);
      const later = await NSGA2.runAsync(
        NSGA2.makeAsyncExn({
          ...config,
          representation: TinyRep.make(GENES).rep,
          evaluate,
        }),
        until,
      );
      return text(sync.front) === text(later.front) && sync.evaluations === later.evaluations;
    },
    { numRuns: runs },
  );
});
