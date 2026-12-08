import { it } from "node:test";
import * as Arb from "@dolphin278/vjuga/Arbitrary";
import * as Prop from "@dolphin278/vjuga/Property";
import * as Async from "../../Async.ts";
import * as GA from "../../GA.ts";
import * as Random from "../../Random.ts";
import * as Selection from "../../Selection.ts";
import * as Stop from "../../Stop.ts";
import * as ReferenceGA from "../fixtures/ReferenceGA.ts";
import * as TinyRep from "../fixtures/TinyRep.ts";
import { fuzzRuns } from "../fixtures/Ulp.ts";

type G = Float64Array;

interface Case {
  readonly d: number;
  readonly size: number;
  readonly maximize: boolean;
  readonly selection: Selection.Selection;
  readonly plus: boolean;
  readonly elitism: number;
  readonly crossoverRate: number;
  readonly mutationRate: number;
  readonly seed: bigint;
  /** 0: plain sum; 1: some NaN under "worst"; 2: with violation; 3: negative, flat plateaus. */
  readonly landscape: number;
  readonly generations: number;
}

const rate = Arb.oneOf(Arb.constantFrom(0, 1, 0.5), Arb.float(0, 1));
const caseArb: Arb.Arbitrary<Case> = Arb.gen((pick) => {
  const size = pick(Arb.integer(2, 14));
  const kind = pick(Arb.integer(0, 3));
  const selection =
    kind === 0
      ? Selection.tournament(pick(Arb.integer(1, size)))
      : kind === 1
        ? Selection.truncation(pick(Arb.float(0.01, 1)))
        : kind === 2
          ? Selection.rank(pick(Arb.float(1, 2)))
          : Selection.roulette();
  const plus = pick(Arb.boolean());
  return {
    d: pick(Arb.integer(1, 4)),
    size,
    maximize: pick(Arb.boolean()),
    selection,
    plus,
    elitism: plus ? 0 : pick(Arb.integer(0, size - 1)),
    crossoverRate: pick(rate),
    mutationRate: pick(rate),
    seed: pick(Arb.bigint(0n, 2n ** 64n - 1n)),
    landscape: pick(Arb.integer(0, 3)),
    generations: pick(Arb.integer(0, 8)),
  };
});

function fitnessOf(c: Case): (g: G) => number {
  switch (c.landscape) {
    case 1:
      return (g) => (g[0]! < 0.2 ? NaN : TinyRep.sum(g));
    case 3:
      return (g) => -Math.floor(TinyRep.sum(g) * 4);
    default:
      return TinyRep.sum;
  }
}

function violationOf(c: Case): ((g: G) => number) | undefined {
  return c.landscape === 2 ? (g) => (g[0]! > 0.6 ? 0 : 0.6 - g[0]!) : undefined;
}

function configOf(c: Case, rep: GA.Config<G>["representation"]): GA.SyncConfig<G> {
  return {
    representation: rep,
    sense: c.maximize ? "maximize" : "minimize",
    populationSize: c.size,
    fitness: fitnessOf(c),
    violation: violationOf(c),
    seed: c.seed,
    selection: c.selection,
    replacement: c.plus ? "plus" : "generational",
    ...(c.plus ? {} : { elitism: c.elitism }),
    crossoverRate: c.crossoverRate,
    mutationRate: c.mutationRate,
    nonFinite: "worst",
    clock: () => 0,
  };
}

function sameNumber(a: number, b: number): boolean {
  return Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
}

function close(a: number, b: number): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
  return Math.abs(a - b) <= 1e-9 * (1 + Math.abs(a) + Math.abs(b));
}

function better(c: Case, a: GA.Scored<G>, b: GA.Scored<G>): boolean {
  // a strictly better than b in the canonical order (invalid = worst)
  if (a.violation !== b.violation) return a.violation < b.violation;
  const sa = Number.isFinite(a.fitness) ? (c.maximize ? -a.fitness : a.fitness) : Infinity;
  const sb = Number.isFinite(b.fitness) ? (c.maximize ? -b.fitness : b.fitness) : Infinity;
  return sa < sb;
}

const runs = Math.max(1, Math.floor(fuzzRuns() / 20));

it("G9: the GA step trace equals ReferenceGA on random configs (catches indexing / recycling bugs in the optimised loop)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const rep = TinyRep.make(c.d).rep;
      const ref = ReferenceGA.run(
        {
          rep,
          maximize: c.maximize,
          size: c.size,
          fitness: fitnessOf(c),
          violation: violationOf(c),
          seed: c.seed,
          elitism: c.elitism,
          crossoverRate: c.crossoverRate,
          mutationRate: c.mutationRate,
          selection: c.selection,
          plus: c.plus,
        },
        c.generations,
      );
      const ga = GA.makeExn(configOf(c, rep));
      let g = 0;
      for (const step of GA.steps(ga, [Stop.generations(c.generations)])) {
        const r = ref[g++]!;
        const pop = GA.population(ga);
        const ok =
          step.generation === r.generation &&
          step.evaluations === r.evaluations &&
          step.improved === r.improved &&
          step.feasible === r.feasible &&
          step.invalid === r.invalid &&
          sameNumber(step.best.fitness, r.best.raw) &&
          step.best.violation === r.best.viol &&
          TinyRep.equals(step.best.genome, r.best.genome) &&
          sameNumber(step.bestEver.fitness, r.bestEver.raw) &&
          TinyRep.equals(step.bestEver.genome, r.bestEver.genome) &&
          sameNumber(step.worst, r.worst) &&
          close(step.mean, r.mean) &&
          close(step.stdev, r.stdev) &&
          pop.length === r.population.length &&
          pop.every(
            (m, i) =>
              TinyRep.equals(m.genome, r.population[i]!.genome) &&
              sameNumber(m.fitness, r.population[i]!.raw) &&
              m.violation === r.population[i]!.viol,
          );
        if (!ok) return false;
      }
      return g === c.generations + 1;
    },
    { numRuns: runs },
  );
});

it("G5: bestEver never gets worse; with elitism >= 1 or plus the population best never gets worse (catches elite off-by-one)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const ga = GA.makeExn(configOf(c, TinyRep.make(c.d).rep));
      let prevEver: GA.Scored<G> | undefined;
      let prevBest: GA.Scored<G> | undefined;
      const keeps = c.plus || c.elitism >= 1;
      for (const step of GA.steps(ga, [Stop.generations(c.generations + 4)])) {
        if (prevEver !== undefined && better(c, prevEver, step.bestEver)) return false;
        if (keeps && prevBest !== undefined && better(c, prevBest, step.best)) return false;
        prevEver = step.bestEver;
        prevBest = { ...step.best, genome: Float64Array.from(step.best.genome) };
      }
      return true;
    },
    { numRuns: runs },
  );
});

/** Outcome fields every driving style must agree on, stop reason first. */
function fingerprint(o: GA.Outcome<G>): string {
  return [o.stopReason, body(o.generation, o.evaluations, o.best)].join("|");
}

function body(generation: number, evaluations: number, best: GA.Scored<G>): string {
  return [generation, evaluations, best.fitness, best.violation, ...best.genome].join("|");
}

it("G8: run ≡ steps ≡ ask/tell ≡ runAsync (random concurrency, shuffled resolution, random hook-stop generation) for the same seed (catches completion-order dependence and a hook-stop Outcome.best that is not bestEver)", async () => {
  await Prop.assertAsync(
    Arb.tuple(caseArb, Arb.integer(1, 16), Arb.bigint(0n, 2n ** 32n), Arb.integer(0, 9)),
    async ([c, concurrency, jitterSeed, hookAt]) => {
      const rep = TinyRep.make(c.d).rep;
      const until = [Stop.generations(c.generations)];
      // hookAt <= generations: onStep stops the run there (reason "hook"); otherwise no hook.
      const hook = hookAt <= c.generations;
      const stopGen = hook ? hookAt : c.generations;
      const options: GA.RunOptions<G> = hook
        ? { onStep: (s) => (s.generation === hookAt ? "stop" : undefined) }
        : {};
      const viaRun = fingerprint(GA.run(GA.makeExn(configOf(c, rep)), until, options));
      const it2 = GA.steps(GA.makeExn(configOf(c, rep)), [Stop.generations(stopGen)]);
      let r = it2.next();
      while (r.done !== true) r = it2.next();
      const viaSteps = body(r.value.generation, r.value.evaluations, r.value.best);
      const { fitness: _f, ...manualConfig } = configOf(c, rep);
      const manual = GA.makeManualExn(manualConfig);
      const fit = fitnessOf(c);
      const vf = violationOf(c);
      let last: GA.Step<G> | undefined;
      while (last === undefined || last.generation < stopGen) {
        const batch = GA.ask(manual);
        const f = GA.fitnessBuffer(manual);
        const v = new Float64Array(batch.length);
        for (let i = 0; i < batch.length; i++) {
          f[i] = fit(batch[i]!);
          v[i] = vf === undefined ? 0 : vf(batch[i]!);
        }
        const s = GA.tell(manual, f, v);
        if (!s[0]) return false;
        last = s[1];
      }
      let jitter = Number(jitterSeed % 7919n);
      const delay = (): number => (jitter = (jitter * 31 + 7) % 7919) % 3;
      const viaAsync = fingerprint(
        await GA.runAsync(
          GA.makeAsyncExn({
            ...manualConfig,
            evaluate: Async.limit(
              (g: G) => new Promise<number>((res) => setTimeout(() => res(fit(g)), delay())),
              concurrency,
            ),
          }),
          until,
          options,
        ),
      );
      const expected = body(last.generation, last.evaluations, last.bestEver);
      const reason = hook ? "hook" : "generations";
      return viaRun === `${reason}|${expected}` && viaAsync === viaRun && viaSteps === expected;
    },
    { numRuns: Math.max(1, Math.floor(runs / 10)) },
  );
});

/** `population` as comparable text, genomes included. */
function members(ga: GA.Ga<G>): string {
  return GA.population(ga)
    .map((m) => [m.fitness, m.violation, ...m.genome].join(","))
    .join(";");
}

it("seam: a rerank that restates the engine's score and an update that only reads keep the plain trajectory (catches a seam that perturbs order, survival or draws)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const rep = TinyRep.make(c.d).rep;
      const plain = GA.makeExn(configOf(c, rep));
      const made = GA.withStrategy<G, "sync">(configOf(c, rep), "sync", {
        rerank: (raw, _viol, score, rows) => {
          for (let r = 0; r < rows; r++) {
            const x = raw[r]!;
            score[r] = Number.isFinite(x) ? (c.maximize ? -x : x) : Infinity;
          }
        },
        update: () => {},
      });
      if (!made[0]) return false;
      const until = [Stop.generations(c.generations)];
      const a = GA.steps(plain, until);
      const b = GA.steps(made[1], until);
      for (;;) {
        const x = a.next();
        const y = b.next();
        if (members(plain) !== members(made[1])) return false;
        if (x.done === true || y.done === true) return x.done === y.done;
      }
    },
    { numRuns: runs },
  );
});

it("seam: under any elitism and replacement, sample never rewrites a live genome and update runs once per tell over N or 2N rows (catches sampling into a parent row or leaving an elite row unfilled)", () => {
  Prop.assert(
    caseArb,
    (c) => {
      const { fitness: _f, ...manual } = configOf(c, TinyRep.make(c.d).rep);
      const rows: number[] = [];
      const made = GA.withStrategy<G, "manual">(manual, "manual", {
        sample: (batch, rng) => {
          for (const g of batch) for (let i = 0; i < g.length; i++) g[i] = Random.float(rng);
        },
        update: (_order, _raw, _viol, _score, n) => void rows.push(n),
      });
      if (!made[0]) return false;
      const ga = made[1];
      const fit = fitnessOf(c);
      const vf = violationOf(c);
      for (let g = 0; g <= c.generations; g++) {
        const before = members(ga);
        const batch = GA.ask(ga);
        if (members(ga) !== before) return false;
        const f = GA.fitnessBuffer(ga);
        for (let i = 0; i < batch.length; i++) f[i] = fit(batch[i]!);
        if (!GA.tell(ga, f)[0]) return false;
        for (const m of GA.population(ga)) {
          if (!sameNumber(m.fitness, fit(m.genome))) return false;
          if (m.violation !== (vf === undefined ? 0 : vf(m.genome))) return false;
        }
        if (rows.length !== g + 1) return false;
        if (rows[g] !== (g > 0 && c.plus ? 2 * c.size : c.size)) return false;
      }
      return true;
    },
    { numRuns: runs },
  );
});
