/**
 * GA — a seeded ask/tell genetic algorithm over any genome type, with run, steps and runAsync drivers.
 *
 * When to use: optimise anything you can wrap in a `Representation<G>`. Call
 * `run` for a sync fitness, iterate `steps` to watch progress, `ask`/`tell`
 * when you evaluate elsewhere, or `runAsync` for async fitness.
 *
 * Internal design: one state record. Rows live in `pop`/`next` (`G[]`; plus
 * replacement keeps 2N rows in `pop`) with parallel `score` (canonical, lower
 * is better, invalid = +Infinity), `viol` and `raw` `Float64Array`s; `order`,
 * `parents` and a `Selection.Scratch` are allocated once. Generation g breeds
 * from `Random.stream(seed, g, 1)` and generation 0 from `stream(seed, 0, 0)`,
 * so the state holds no RNG cursor. `next` starts as clones, so breeding
 * always passes a dead genome as `reuse`: zero genome allocations per
 * generation when the representation honours `reuse`.
 *
 * Design tradeoffs: `ask` batches and `Step.best` genomes are engine-owned and
 * recycled two generations later; `Step.bestEver`/`Outcome.best` are private
 * clones. Sync throws propagate unchanged and leave the engine resumable.
 * Plain string fields behind an opaque handle (scriptc keeps symbol-keyed
 * records in its dynamic tier).
 *
 * Prior art: Holland 1975; Goldberg 1989; Deb 2000; pycma/Nevergrad ask/tell.
 *
 * @example
 * ```ts
 * import * as GA from "genetic/GA";
 * import * as Stop from "genetic/Stop";
 * import type { Representation } from "genetic/Representation";
 * import * as Random from "genetic/Random";
 * const rep: Representation<Float64Array> = {
 *   create: (r) => Float64Array.of(Random.float(r)),
 *   clone: (s, reuse) => { const o = reuse ?? new Float64Array(1); o[0] = s[0]!; return o; },
 *   crossover: (a, b, r, reuse) => { const o = reuse ?? new Float64Array(1); o[0] = Random.chance(r, 0.5) ? a[0]! : b[0]!; return o; },
 *   mutate: (c, r) => { c[0] = Random.float(r); return c; },
 * };
 * const ga = GA.makeExn({ representation: rep, fitness: (x) => x[0]!, sense: "maximize", populationSize: 20, seed: 1n });
 * console.log(GA.run(ga, [Stop.generations(10)]).stopReason);
 * ```
 */

import { chance, entropySeed, stream } from "./Random.ts";
import type { Representation } from "./Representation.ts";
import { configError, type ConfigError, err, ok, orThrow, type Result } from "./Result.ts";
import * as Sel from "./Selection.ts";
import type { Scratch, Selection } from "./Selection.ts";
import type { Stop, StopReason } from "./Stop.ts";
import { numberType, show } from "./internal/Check.ts";
import { unreachable } from "./internal/Unreachable.ts";

/** Whether larger or smaller fitness is better. */
export type Sense = "maximize" | "minimize";

/** Engine configuration; `make` validates every field. */
export interface Config<G> {
  /** The genome operators. */
  readonly representation: Representation<G>;
  /** Required: no default, so a minimiser never silently maximises. */
  readonly sense: Sense;
  /**
   * Not an option: genetic 0.3's flag. Declared so `minimize: true` is
   * reported here (with `sense` missing) instead of as an unrelated
   * `Representation<unknown>` error. Use `sense: "minimize"`.
   */
  readonly minimize?: undefined;
  /** Not an option either: use `sense: "maximize"` (see `minimize`). */
  readonly maximize?: undefined;
  /** Integer >= 2. */
  readonly populationSize: number;
  /** Required by `run`/`steps`; ask/tell and `runAsync` users may omit it. */
  readonly fitness?: ((genome: G) => number) | undefined;
  /** Constraint violation, finite and >= 0, 0 = feasible. Default: every genome feasible. */
  readonly violation?: ((genome: G) => number) | undefined;
  /** Default `Random.entropySeed()`; always reported in `Outcome.seed`. */
  readonly seed?: bigint | undefined;
  /** Elites copied unchanged; generational only; integer 0..populationSize-1; default 1. */
  readonly elitism?: number | undefined;
  /** P(child = crossover(a, b)), else child = clone(a); [0, 1]; default 0.9. */
  readonly crossoverRate?: number | undefined;
  /** P(child passes through mutate); [0, 1]; default 1. */
  readonly mutationRate?: number | undefined;
  /** Default `tournament(2)`. */
  readonly selection?: Selection | undefined;
  /** `generational` (default) or `plus`: (mu+mu) truncation over parents and offspring. */
  readonly replacement?: "generational" | "plus" | undefined;
  /** `error` (default): a NaN/±Infinity fitness is an error; `worst`: counted as invalid. */
  readonly nonFinite?: "error" | "worst" | undefined;
  /** Genomes cloned into generation 0 (the rest are created); length <= populationSize. */
  readonly initial?: readonly G[] | undefined;
  /** Milliseconds; default `performance.now`. */
  readonly clock?: (() => number) | undefined;
}

declare const kGa: unique symbol;
/** Opaque engine handle; G is phantom. */
export interface Ga<G> {
  readonly [kGa]: G;
}

/** A genome with its fitness (user sense) and violation. */
export interface Scored<G> {
  readonly genome: G;
  /** As returned by `fitness`; NaN/±Infinity only if it was invalid under `nonFinite: "worst"`. */
  readonly fitness: number;
  readonly violation: number;
}

/** What one `tell` produced. */
export interface Step<G> {
  /** 0 = initial population evaluated; n = n breeding generations done. */
  readonly generation: number;
  /** Cumulative fitness values told. */
  readonly evaluations: number;
  /** By the injected clock, since `make`. */
  readonly elapsedMs: number;
  /** Best of the current population; the genome is ENGINE-OWNED and recycled two generations later. */
  readonly best: Scored<G>;
  /** Best ever (feasibility first); the genome is a private clone never written again. */
  readonly bestEver: Scored<G>;
  /** `bestEver` changed in this step. */
  readonly improved: boolean;
  /** Over valid (feasible, finite) members, user sense; NaN if none. Population stdev. */
  readonly mean: number;
  readonly stdev: number;
  readonly worst: number;
  /** Members with violation 0. */
  readonly feasible: number;
  /** Members with non-finite fitness (only under `nonFinite: "worst"`). */
  readonly invalid: number;
}

/** How a `run`/`steps`/`runAsync` call ended. */
export interface Outcome<G> {
  /** The final best-ever, genome cloned for the caller. */
  readonly best: Scored<G>;
  readonly stopReason: StopReason;
  readonly generation: number;
  readonly evaluations: number;
  readonly elapsedMs: number;
  /** Replay handle: the same config with this seed reproduces the run. */
  readonly seed: bigint;
}

/** What a `run`/`runAsync` call starts from, passed to `RunHooks.onStart`. */
export interface RunStart {
  /** The stop list of this call. */
  readonly until: readonly Stop[];
  readonly seed: bigint;
  readonly sense: Sense;
  readonly populationSize: number;
  /** Engine counters before this call (non-zero when resuming an engine). */
  readonly generation: number;
  readonly evaluations: number;
  readonly elapsedMs: number;
}

/**
 * Observers of one `run`/`runAsync` call. `onStart` runs once before the
 * first evaluation; `onStep` after every tell (returning `false` stops the
 * run with reason `"hook"`); then exactly one of `onEnd`, with the Outcome
 * the call returns, or `onError`, with the value the call is about to throw
 * (a fitness or evaluator error, a hook's own throw, an abort before the
 * first tell). A throw inside `onEnd` propagates without `onError`.
 * `genetic/Progress` implements all four.
 */
export interface RunHooks<G> {
  readonly onStart?: ((start: RunStart) => void) | undefined;
  readonly onStep?: ((step: Step<G>) => boolean | void) | undefined;
  readonly onEnd?: ((outcome: Outcome<G>) => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** `runAsync` options: hooks plus an abort signal. */
export interface AsyncOptions<G> extends RunHooks<G> {
  readonly signal?: AbortSignal | undefined;
}

/** Write fitness of batch[i] into out[i]. Violation is not supported here: use `Config.violation`. */
export type BatchEvaluator<G> = (
  batch: readonly G[],
  out: Float64Array,
  signal: AbortSignal,
) => Promise<void>;

/** Why `tell` rejected its input; the engine state is unchanged. */
export type TellError = "no-pending-batch" | "length-mismatch" | "non-finite" | "invalid-violation";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const AWAIT_TELL = 0;
const READY = 1;
/** After `make`: generation 0 is built but no `ask` has returned it yet. */
const FRESH = 2;

/** Internal layout behind `Ga<G>`. */
interface State<G> {
  readonly rep: Representation<G>;
  readonly maximize: boolean;
  readonly size: number;
  readonly fitness: ((genome: G) => number) | undefined;
  readonly violation: ((genome: G) => number) | undefined;
  readonly seed: bigint;
  readonly elitism: number;
  readonly lambda: number;
  readonly crossoverRate: number;
  readonly mutationRate: number;
  readonly selection: Selection;
  readonly plus: boolean;
  readonly worstOnNonFinite: boolean;
  readonly clock: () => number;
  readonly start: number;
  /** Current rows (generational: N; plus: 2N, rows N..2N offspring or dead). */
  pop: G[];
  /** Generational: next generation's rows; plus: reorder temp (2N). */
  next: G[];
  score: Float64Array;
  viol: Float64Array;
  raw: Float64Array;
  nscore: Float64Array;
  nviol: Float64Array;
  nraw: Float64Array;
  /** Best-first rows of the current population, valid whenever bestEver is defined. */
  readonly order: Int32Array;
  readonly parents: Int32Array;
  readonly scratch: Scratch;
  readonly batch0: G[];
  readonly fit0: Float64Array;
  readonly vio0: Float64Array;
  readonly batchL: G[];
  readonly fitL: Float64Array;
  readonly vioL: Float64Array;
  phase: number;
  /** The pending (or last) batch came from breeding. */
  bred: boolean;
  gen: number;
  evals: number;
  bestEver: Scored<G> | undefined;
  bestScore: number;
  errCode: TellError;
  errIndex: number;
  errValue: number;
}

function handle<G>(st: State<G>): Ga<G> {
  return st as unknown as Ga<G>; // cast-ok: Ga<G> is the opaque view of State<G> (single construction site)
}

function stateOf<G>(ga: Ga<G>): State<G> {
  return ga as unknown as State<G>; // cast-ok: every Ga<G> comes from `handle`
}

function scored<G>(genome: G, fitness: number, violation: number): Scored<G> {
  return { genome, fitness, violation };
}

// ---------------------------------------------------------------------------
// make
// ---------------------------------------------------------------------------

/** First problem with a rate in [0, 1] at `path`, or undefined. */
function checkRate(value: number, path: string): ConfigError | undefined {
  const t = numberType(value, path);
  if (t !== undefined) return t;
  if (!Number.isFinite(value))
    return configError("not-finite", path, `${path} must be finite, got ${value}`);
  if (value < 0 || value > 1)
    return configError("out-of-range", path, `${path} must be in [0, 1], got ${value}`);
  return undefined;
}

/** First problem with an integer in [lo, hi] at `path`, or undefined. */
function checkInt(value: number, lo: number, hi: number, path: string): ConfigError | undefined {
  const t = numberType(value, path);
  if (t !== undefined) return t;
  if (!Number.isFinite(value))
    return configError("not-finite", path, `${path} must be finite, got ${value}`);
  if (!Number.isInteger(value))
    return configError("not-integer", path, `${path} must be an integer, got ${value}`);
  if (value < lo || value > hi) {
    return configError("out-of-range", path, `${path} must be in ${lo}..${hi}, got ${value}`);
  }
  return undefined;
}

/** `invalid-type` unless `f` is undefined or a function. */
function checkFunction(f: unknown, path: string): ConfigError | undefined {
  if (f === undefined || typeof f === "function") return undefined;
  return configError("invalid-type", path, `${path} must be a function, got ${show(f)}`);
}

/** `invalid-type` unless `rep` has the four operator functions (catches passing a `make` Result tuple). */
function checkRepresentation<G>(rep: Representation<G>): ConfigError | undefined {
  const r: unknown = rep;
  if (typeof r !== "object" || r === null) return badRepresentation("create", r);
  // Each read is typed as a function; `unknown` lets the typeof test run for untyped callers.
  const create: unknown = rep.create;
  if (typeof create !== "function") return badRepresentation("create", r);
  const clone: unknown = rep.clone;
  if (typeof clone !== "function") return badRepresentation("clone", r);
  const crossover: unknown = rep.crossover;
  if (typeof crossover !== "function") return badRepresentation("crossover", r);
  const mutate: unknown = rep.mutate;
  if (typeof mutate !== "function") return badRepresentation("mutate", r);
  return undefined;
}

function badRepresentation(op: string, rep: unknown): ConfigError {
  const hint = Array.isArray(rep)
    ? " (did you pass a make Result? use makeExn, or check r[0] and pass r[1])"
    : "";
  return configError(
    "invalid-type",
    "representation",
    `representation must have function ${op}, got ${show(rep)}${hint}`,
  );
}

/** Largest population: 2N rows must index an Int32Array. */
const MAX_SIZE = 536_870_912; // 2^29

/**
 * Validates `config` field by field (the first error wins, in declaration
 * order), then creates and clones generation 0 from `Random.stream(seed, 0, 0)`.
 * The first `ask` returns that population. Allocates O(N) genomes and buffers.
 * Throws whatever `create`/`clone` throws.
 */
export function make<G>(config: Config<G>): Result<Ga<G>, ConfigError> {
  const rep = config.representation;
  if (rep === undefined)
    return err(configError("missing", "representation", "representation is required"));
  const repErr = checkRepresentation(rep);
  if (repErr !== undefined) return err(repErr);
  const sense = config.sense;
  if (sense !== "maximize" && sense !== "minimize") {
    return err(
      configError(
        "invalid-choice",
        "sense",
        `sense must be "maximize" or "minimize", got ${String(sense)}${
          config.minimize !== undefined || config.maximize !== undefined
            ? " (minimize/maximize are genetic 0.3 flags: set sense instead)"
            : ""
        }`,
      ),
    );
  }
  const n = config.populationSize;
  const nErr = checkInt(n, 2, MAX_SIZE, "populationSize");
  if (nErr !== undefined) return err(nErr);
  const fnErr =
    checkFunction(config.fitness, "fitness") ?? checkFunction(config.violation, "violation");
  if (fnErr !== undefined) return err(fnErr);
  const seedIn = config.seed;
  const seedType: unknown = seedIn;
  if (seedType !== undefined && typeof seedType !== "bigint") {
    return err(
      configError(
        "invalid-type",
        "seed",
        `seed must be a bigint such as 42n, got ${show(seedType)}`,
      ),
    );
  }
  if (seedIn !== undefined && seedIn < 0n) {
    return err(configError("out-of-range", "seed", `seed must be >= 0, got ${seedIn}`));
  }
  const elitismIn = config.elitism;
  if (elitismIn !== undefined) {
    const e = checkInt(elitismIn, 0, n - 1, "elitism");
    if (e !== undefined) return err(e);
    if (config.replacement === "plus") {
      return err(
        configError(
          "invalid-choice",
          "elitism",
          `elitism applies to generational replacement only; plus keeps the best of parents and offspring (got elitism ${elitismIn})`,
        ),
      );
    }
  }
  const cr = config.crossoverRate ?? 0.9;
  const crErr = checkRate(cr, "crossoverRate");
  if (crErr !== undefined) return err(crErr);
  const mr = config.mutationRate ?? 1;
  const mrErr = checkRate(mr, "mutationRate");
  if (mrErr !== undefined) return err(mrErr);
  const sel = Sel.validate(config.selection ?? Sel.tournament(2), n);
  if (!sel[0]) return sel;
  const replacement = config.replacement ?? "generational";
  if (replacement !== "generational" && replacement !== "plus") {
    return err(
      configError(
        "invalid-choice",
        "replacement",
        `replacement must be "generational" or "plus", got ${String(replacement)}`,
      ),
    );
  }
  const nonFinite = config.nonFinite ?? "error";
  if (nonFinite !== "error" && nonFinite !== "worst") {
    return err(
      configError(
        "invalid-choice",
        "nonFinite",
        `nonFinite must be "error" or "worst", got ${String(nonFinite)}`,
      ),
    );
  }
  const initial = config.initial ?? [];
  if (initial.length > n) {
    return err(
      configError(
        "length-mismatch",
        "initial",
        `initial must hold at most populationSize (${n}) genomes, got ${initial.length}`,
      ),
    );
  }
  const clockErr = checkFunction(config.clock, "clock");
  if (clockErr !== undefined) return err(clockErr);
  const plus = replacement === "plus";
  const seedValue = seedIn ?? entropySeed();
  const clock = config.clock ?? defaultClock;
  const rows = plus ? 2 * n : n;
  const elitism = plus ? 0 : (elitismIn ?? 1);
  const lambda = n - elitism;

  const r = stream(seedValue, 0, 0);
  const pop: G[] = [];
  for (let i = 0; i < n; i++) {
    const g = initial[i];
    pop.push(i < initial.length && g !== undefined ? rep.clone(g, undefined) : rep.create(r));
  }
  const batch0 = pop.slice();
  // Dead genomes for breeding to write into (plus: rows N..2N; generational: next).
  const spare: G[] = [];
  for (let i = 0; i < n; i++) spare.push(rep.clone(pop[i]!, undefined));
  if (plus) for (let i = 0; i < n; i++) pop.push(spare[i]!);
  // plus: `next` is the reorder temp, fully overwritten by every survival step.
  const next: G[] = plus ? pop.slice() : spare;
  const batchL: G[] = plus ? spare.slice() : spare.slice(0, lambda);

  const st: State<G> = {
    rep,
    maximize: sense === "maximize",
    size: n,
    fitness: config.fitness,
    violation: config.violation,
    seed: seedValue,
    elitism,
    lambda,
    crossoverRate: cr,
    mutationRate: mr,
    selection: sel[1],
    plus,
    worstOnNonFinite: nonFinite === "worst",
    clock,
    start: clock(),
    pop,
    next,
    score: new Float64Array(rows),
    viol: new Float64Array(rows),
    raw: new Float64Array(rows),
    nscore: new Float64Array(rows),
    nviol: new Float64Array(rows),
    nraw: new Float64Array(rows),
    order: new Int32Array(rows),
    parents: new Int32Array(2 * lambda),
    scratch: Sel.scratch(rows),
    batch0,
    fit0: new Float64Array(n),
    vio0: new Float64Array(n),
    batchL,
    fitL: new Float64Array(lambda),
    vioL: new Float64Array(lambda),
    phase: FRESH,
    bred: false,
    gen: 0,
    evals: 0,
    bestEver: undefined,
    bestScore: Infinity,
    errCode: "no-pending-batch",
    errIndex: -1,
    errValue: 0,
  };
  // Double-write the mutable fields so V8 tracks them as mutable from the
  // first construction (house pattern, RngCore.create).
  st.pop = pop;
  st.next = next;
  st.phase = FRESH;
  st.bred = false;
  st.gen = 0;
  st.evals = 0;
  st.bestEver = undefined;
  st.bestScore = Infinity;
  return ok(handle(st));
}

function defaultClock(): number {
  return performance.now();
}

/** `make` + `Result.orThrow`: throws `RangeError(message, { cause: ConfigError })`. */
export function makeExn<G>(config: Config<G>): Ga<G> {
  return orThrow(make(config));
}

// ---------------------------------------------------------------------------
// ask / tell
// ---------------------------------------------------------------------------

/**
 * The batch to evaluate. Idempotent until `tell` (no draws, same array); the
 * first call returns generation 0. Otherwise breeds generation g + 1 from
 * `Random.stream(seed, g + 1, 1)`: elites cloned, `2λ` parents selected, then
 * per child one crossover-or-clone draw and one mutate draw. The returned
 * array and its genomes are engine-owned and reused across generations.
 * A sync throw from an operator propagates unchanged and a retried `ask`
 * breeds identically. O(N log N + operator cost), no genome allocation when
 * the representation honours `reuse`.
 */
export function ask<G>(ga: Ga<G>): readonly G[] {
  return askState(stateOf(ga));
}

function askState<G>(st: State<G>): G[] {
  if (st.phase === AWAIT_TELL) return st.bred ? st.batchL : st.batch0;
  if (st.phase === FRESH) {
    st.phase = AWAIT_TELL;
    return st.batch0;
  }
  breed(st);
  st.phase = AWAIT_TELL;
  st.bred = true;
  return st.batchL;
}

function breed<G>(st: State<G>): void {
  const rep = st.rep;
  const n = st.size;
  const e = st.elitism;
  const lambda = st.lambda;
  const pop = st.pop;
  const next = st.next;
  const order = st.order;
  const parents = st.parents;
  const r = stream(st.seed, st.gen + 1, 1);
  if (!st.plus) {
    const score = st.score;
    const viol = st.viol;
    const raw = st.raw;
    const nscore = st.nscore;
    const nviol = st.nviol;
    const nraw = st.nraw;
    for (let i = 0; i < e; i++) {
      const o = order[i]!;
      next[i] = rep.clone(pop[o]!, next[i]);
      nscore[i] = score[o]!;
      nviol[i] = viol[o]!;
      nraw[i] = raw[o]!;
    }
  }
  Sel.select(st.selection, st.score, st.viol, order, n, r, parents, 2 * lambda, st.scratch);
  const target = st.plus ? pop : next;
  const offset = st.plus ? n : e;
  const batch = st.batchL;
  const cr = st.crossoverRate;
  const mr = st.mutationRate;
  for (let k = 0; k < lambda; k++) {
    const a = pop[parents[2 * k]!]!;
    const b = pop[parents[2 * k + 1]!]!;
    const slot = offset + k;
    const reuse = target[slot];
    let child = chance(r, cr) ? rep.crossover(a, b, r, reuse) : rep.clone(a, reuse);
    if (chance(r, mr)) child = rep.mutate(child, r);
    target[slot] = child;
    batch[k] = child;
  }
}

/** The reusable buffer for the current batch's fitness; length = current batch length. */
export function fitnessBuffer<G>(ga: Ga<G>): Float64Array {
  const st = stateOf(ga);
  return st.phase !== READY && !st.bred ? st.fit0 : st.fitL;
}

/**
 * Reports fitness (and optional violation) for the batch `ask` returned, in
 * batch order. Without `violation`, `config.violation` (if set) is applied
 * to the batch, else every member is feasible. Err leaves the state unchanged: `no-pending-batch` (no ask
 * since `make` or the last tell), `length-mismatch`, `non-finite` (NaN/±Infinity under
 * `nonFinite: "error"`), `invalid-violation` (not finite and >= 0).
 * O(N log N); allocates the Step and, when the best improves, one clone.
 */
export function tell<G>(
  ga: Ga<G>,
  fitness: Float64Array,
  violation?: Float64Array | undefined,
): Result<Step<G>, TellError> {
  const st = stateOf(ga);
  const v =
    violation === undefined && st.phase === AWAIT_TELL
      ? violations(st, st.bred ? st.batchL : st.batch0)
      : violation;
  const step = tellState(st, fitness, v);
  return step === undefined ? err(st.errCode) : ok(step);
}

/** tell; on failure returns undefined with errCode/errIndex/errValue set. */
function tellState<G>(
  st: State<G>,
  f: Float64Array,
  v: Float64Array | undefined,
): Step<G> | undefined {
  if (st.phase !== AWAIT_TELL) return fail(st, "no-pending-batch", -1, 0);
  const len = st.bred ? st.lambda : st.size;
  if (f.length !== len) return fail(st, "length-mismatch", -1, f.length);
  if (v !== undefined && v.length !== len) return fail(st, "length-mismatch", -1, v.length);
  if (!st.worstOnNonFinite) {
    for (let i = 0; i < len; i++) {
      const x = f[i]!;
      if (!Number.isFinite(x)) return fail(st, "non-finite", i, x);
    }
  }
  if (v !== undefined) {
    for (let i = 0; i < len; i++) {
      const x = v[i]!;
      if (!(x >= 0 && x < Infinity)) return fail(st, "invalid-violation", i, x);
    }
  }
  const n = st.size;
  const maximize = st.maximize;
  // Rows the batch occupies.
  const plus = st.plus;
  const offset = !st.bred ? 0 : plus ? n : st.elitism;
  const score = !st.bred || plus ? st.score : st.nscore;
  const viol = !st.bred || plus ? st.viol : st.nviol;
  const raw = !st.bred || plus ? st.raw : st.nraw;
  for (let i = 0; i < len; i++) {
    const x = f[i]!;
    const row = offset + i;
    raw[row] = x;
    score[row] = Number.isFinite(x) ? (maximize ? -x : x) : Infinity;
    viol[row] = v === undefined ? 0 : v[i]!;
  }
  if (st.bred) {
    if (plus) survive(st);
    else swapGenerations(st);
    st.gen += 1;
  }
  st.evals += len;
  Sel.order(st.score, st.viol, n, st.order, st.scratch);
  st.phase = READY;
  return summarize(st);
}

function fail<G>(st: State<G>, code: TellError, index: number, value: number): undefined {
  st.errCode = code;
  st.errIndex = index;
  st.errValue = value;
  return undefined;
}

function swapGenerations<G>(st: State<G>): void {
  const p = st.pop;
  st.pop = st.next;
  st.next = p;
  const s = st.score;
  st.score = st.nscore;
  st.nscore = s;
  const v = st.viol;
  st.viol = st.nviol;
  st.nviol = v;
  const w = st.raw;
  st.raw = st.nraw;
  st.nraw = w;
}

/** (mu+mu): order all 2N rows, keep the best N in rows 0..N (best-first), losers in N..2N. */
function survive<G>(st: State<G>): void {
  const rows = 2 * st.size;
  const order = st.order;
  Sel.order(st.score, st.viol, rows, order, st.scratch);
  const pop = st.pop;
  const next = st.next;
  const score = st.score;
  const viol = st.viol;
  const raw = st.raw;
  const nscore = st.nscore;
  const nviol = st.nviol;
  const nraw = st.nraw;
  for (let r = 0; r < rows; r++) {
    const o = order[r]!;
    next[r] = pop[o]!;
    nscore[r] = score[o]!;
    nviol[r] = viol[o]!;
    nraw[r] = raw[o]!;
  }
  swapGenerations(st);
}

/** Updates bestEver and builds the Step for the current population (order already computed). */
function summarize<G>(st: State<G>): Step<G> {
  const n = st.size;
  const pop = st.pop;
  const score = st.score;
  const viol = st.viol;
  const raw = st.raw;
  const b = st.order[0]!;
  const bv = viol[b]!;
  const bs = score[b]!;
  const prev = st.bestEver;
  let bestEver: Scored<G>;
  let improved = false;
  if (prev === undefined || bv < prev.violation || (bv === prev.violation && bs < st.bestScore)) {
    bestEver = scored(st.rep.clone(pop[b]!, undefined), raw[b]!, bv);
    st.bestEver = bestEver;
    st.bestScore = bs;
    improved = true;
  } else {
    bestEver = prev;
  }
  let count = 0;
  let worst = NaN;
  let feasible = 0;
  let invalid = 0;
  const maximize = st.maximize;
  for (let i = 0; i < n; i++) {
    const x = raw[i]!;
    const feas = viol[i] === 0;
    const finite = Number.isFinite(x);
    if (feas) feasible++;
    if (!finite) invalid++;
    if (feas && finite) {
      count++;
      if (count === 1 || (maximize ? x < worst : x > worst)) worst = x;
    }
  }
  let mean = NaN;
  let stdev = NaN;
  if (count > 0) {
    welford(raw, viol, n, 1);
    // Finite values near ±1.8e308 overflow the differences; rerun on values
    // scaled by an exact power of two (results identical when nothing overflows).
    if (!(Number.isFinite(moments[0]!) && Number.isFinite(moments[1]!))) {
      welford(raw, viol, n, SCALE_DOWN);
    }
    mean = moments[0]!;
    stdev = moments[1]!;
  }
  return {
    generation: st.gen,
    evaluations: st.evals,
    elapsedMs: st.clock() - st.start,
    best: scored(pop[b]!, raw[b]!, bv),
    bestEver,
    improved,
    mean,
    stdev,
    worst,
    feasible,
    invalid,
  };
}

/** 2^-600: values <= 2^1024 shrink to <= 2^424, so squared differences summed over 2^30 rows stay finite. */
const SCALE_DOWN = 2.409919865102884e-181; // exactly 2^-600
const SCALE_UP = 4.149515568880993e180; // exactly 2^600
/** [mean, population stdev] written by `welford` (module scratch, no allocation per step). */
const moments = new Float64Array(2);

/** Welford over valid rows of x·scale; writes the unscaled mean and stdev into `moments`. */
function welford(raw: Float64Array, viol: Float64Array, n: number, scale: number): void {
  let count = 0;
  let mean = 0;
  let m2 = 0;
  for (let i = 0; i < n; i++) {
    const x = raw[i]! * scale;
    if (viol[i] === 0 && Number.isFinite(x)) {
      count++;
      const d = x - mean;
      mean += d / count;
      m2 += d * (x - mean);
    }
  }
  const up = scale === 1 ? 1 : SCALE_UP;
  moments[0] = mean * up;
  moments[1] = Math.sqrt(m2 / count) * up;
}

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------

/** Per-run stop bookkeeping: one stagnation counter and reference per Stop. */
interface Tracker {
  readonly until: readonly Stop[];
  readonly count: Float64Array;
  readonly refScore: Float64Array;
  readonly refViol: Float64Array;
  primed: boolean;
}

function tracker(until: readonly Stop[], fn: string): Tracker {
  if (until.length === 0) {
    throw new RangeError(`GA.${fn}: until must list at least one Stop (an empty list never stops)`);
  }
  const t: Tracker = {
    until,
    count: new Float64Array(until.length),
    refScore: new Float64Array(until.length),
    refViol: new Float64Array(until.length),
    primed: false,
  };
  t.primed = false;
  return t;
}

/** The first Stop in list order that fires after `step`, or undefined. */
function fired<G>(st: State<G>, t: Tracker, step: Step<G>): StopReason | undefined {
  const until = t.until;
  const best = step.bestEver;
  const bs = st.bestScore;
  const first = !t.primed;
  t.primed = true;
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    switch (s.kind) {
      case "generations":
        if (step.generation >= s.n) return s.kind;
        break;
      case "evaluations":
        if (step.evaluations >= s.n) return s.kind;
        break;
      case "target":
        // bs < Infinity: an invalid best-ever (all members so far non-finite
        // under nonFinite "worst") never satisfies a target.
        if (
          best.violation === 0 &&
          bs < Infinity &&
          (st.maximize ? best.fitness >= s.fitness : best.fitness <= s.fitness)
        ) {
          return s.kind;
        }
        break;
      case "stagnation": {
        const rv = t.refViol[i]!;
        if (
          first ||
          best.violation < rv ||
          (best.violation === rv && bs < t.refScore[i]! - s.epsilon)
        ) {
          t.refViol[i] = best.violation;
          t.refScore[i] = bs;
          t.count[i] = 0;
        } else {
          t.count[i] = t.count[i]! + 1;
          if (t.count[i]! >= s.generations) return s.kind;
        }
        break;
      }
      case "time":
        if (step.elapsedMs >= s.ms) return s.kind;
        break;
      default:
        unreachable(s);
    }
  }
  return undefined;
}

function runStart<G>(st: State<G>, until: readonly Stop[]): RunStart {
  return {
    until,
    seed: st.seed,
    sense: st.maximize ? "maximize" : "minimize",
    populationSize: st.size,
    generation: st.gen,
    evaluations: st.evals,
    elapsedMs: st.clock() - st.start,
  };
}

function outcome<G>(st: State<G>, best: Scored<G>, reason: StopReason): Outcome<G> {
  return {
    best: scored(st.rep.clone(best.genome, undefined), best.fitness, best.violation),
    stopReason: reason,
    generation: st.gen,
    evaluations: st.evals,
    elapsedMs: st.clock() - st.start,
    seed: st.seed,
  };
}

function needFitness<G>(st: State<G>, fn: string): (genome: G) => number {
  const f = st.fitness;
  if (f === undefined)
    throw new TypeError(
      `GA.${fn}: config.fitness is required (use ask/tell or runAsync without it)`,
    );
  return f;
}

/** Fills the violation buffer for `batch` when the config has a violation function. */
function violations<G>(st: State<G>, batch: G[]): Float64Array | undefined {
  const vf = st.violation;
  if (vf === undefined) return undefined;
  const v = st.bred ? st.vioL : st.vio0;
  for (let i = 0; i < batch.length; i++) v[i] = vf(batch[i]!);
  return v;
}

/** tellState or the RangeError the drivers throw. */
function tellOrThrow<G>(st: State<G>, f: Float64Array, v: Float64Array | undefined): Step<G> {
  const gen = st.bred ? st.gen + 1 : 0;
  const step = tellState(st, f, v);
  if (step !== undefined) return step;
  const code = st.errCode;
  const index = st.errIndex;
  const value = st.errValue;
  const what =
    code === "non-finite" ? "fitness" : code === "invalid-violation" ? "violation" : "tell";
  throw new RangeError(
    `${what} returned ${value} for batch index ${index} at generation ${gen} (${code})`,
    { cause: { code, generation: gen, index, value } },
  );
}

/** One ask → evaluate → tell round with the sync fitness. */
function round<G>(st: State<G>, fitness: (genome: G) => number): Step<G> {
  const batch = askState(st);
  const buf = st.bred ? st.fitL : st.fit0;
  for (let i = 0; i < batch.length; i++) buf[i] = fitness(batch[i]!);
  return tellOrThrow(st, buf, violations(st, batch));
}

/**
 * Runs ask → fitness → tell until a Stop in `until` fires (checked in list
 * order after each tell) or `onStep` returns false (reason `"hook"`).
 * Throws `RangeError` for an empty `until`, `TypeError` without
 * `config.fitness`, `RangeError` (cause `{ code, generation, index, value }`)
 * for a non-finite fitness or bad violation; user throws propagate
 * unchanged (after `hooks.onError`) and the engine can be resumed.
 * `hooks.onStart` and one of `onEnd`/`onError` run once each (see
 * `RunHooks`); no hooks costs nothing per generation.
 */
export function run<G>(
  ga: Ga<G>,
  until: readonly Stop[],
  hooks?: RunHooks<G> | undefined,
): Outcome<G> {
  const st = stateOf(ga);
  const t = tracker(until, "run");
  const fitness = needFitness(st, "run");
  const onStart = hooks === undefined ? undefined : hooks.onStart;
  const onStep = hooks === undefined ? undefined : hooks.onStep;
  const onEnd = hooks === undefined ? undefined : hooks.onEnd;
  const onError = hooks === undefined ? undefined : hooks.onError;
  if (onStart !== undefined) onStart(runStart(st, until));
  // The loop stays inline: a helper's untyped parameters would put it in scriptc's dynamic
  // tier when a program compiles the installed .js (scripts/smoke/consumer.sh).
  let out: Outcome<G>;
  try {
    for (;;) {
      const step = round(st, fitness);
      if (onStep !== undefined && stops(onStep(step))) {
        out = outcome(st, step.bestEver, "hook");
        break;
      }
      const reason = fired(st, t, step);
      if (reason !== undefined) {
        out = outcome(st, step.bestEver, reason);
        break;
      }
    }
  } catch (e) {
    if (onError !== undefined) onError(e);
    throw e;
  }
  if (onEnd !== undefined) onEnd(out);
  return out;
}

/**
 * An `onStep` result that stops the run: `false` exactly, not other falsy
 * values. `typeof` + `!`, not `=== false`: scriptc cannot compare an untyped
 * value, which is what this is in a program compiling the installed .js.
 */
function stops(r: boolean | void): boolean {
  return typeof r === "boolean" && !r;
}

/** `run` as a generator: yields each Step, returns the Outcome. Validates `until` and fitness at call time. */
export function steps<G>(ga: Ga<G>, until: readonly Stop[]): Generator<Step<G>, Outcome<G>, void> {
  const st = stateOf(ga);
  const t = tracker(until, "steps");
  const fitness = needFitness(st, "steps");
  return stepping(st, t, fitness);
}

function* stepping<G>(
  st: State<G>,
  t: Tracker,
  fitness: (genome: G) => number,
): Generator<Step<G>, Outcome<G>, void> {
  for (;;) {
    const step = round(st, fitness);
    yield step;
    const reason = fired(st, t, step);
    if (reason !== undefined) return outcome(st, step.bestEver, reason);
  }
}

/**
 * `run` with an async batch evaluator. Each generation gets a fresh
 * AbortController linked to `options.signal`; the evaluator's rejection
 * aborts it and rejects unchanged. On abort: before the first tell, rejects
 * with `signal.reason`; afterwards resolves `stopReason: "aborted"` without
 * telling the interrupted batch. Draws no randomness during evaluation, so
 * completion order cannot change the trajectory.
 */
export async function runAsync<G>(
  ga: Ga<G>,
  evaluate: BatchEvaluator<G>,
  until: readonly Stop[],
  options?: AsyncOptions<G> | undefined,
): Promise<Outcome<G>> {
  const st = stateOf(ga);
  const t = tracker(until, "runAsync");
  const signal = options === undefined ? undefined : options.signal;
  const onStart = options === undefined ? undefined : options.onStart;
  const onStep = options === undefined ? undefined : options.onStep;
  const onEnd = options === undefined ? undefined : options.onEnd;
  const onError = options === undefined ? undefined : options.onError;
  // The loop reads a typed flag, not `signal.aborted` (see signalOf below).
  const seen: AbortSeen = { aborted: false, reason: undefined };
  const unwatch = watch(signal, seen);
  let out: Outcome<G>;
  try {
    if (onStart !== undefined) onStart(runStart(st, until));
    try {
      // Inline for the same reason as in `run`.
      for (;;) {
        if (seen.aborted) {
          out = aborted(st, seen);
          break;
        }
        const batch = askState(st);
        const buf = st.bred ? st.fitL : st.fit0;
        const ctrl = new AbortController();
        const unlink = link(signal, ctrl);
        try {
          await evaluate(batch, buf, signalOf(ctrl));
        } catch (e) {
          cancel(ctrl); // no-op when already aborted
          if (!seen.aborted) throw e; // an abort falls through to the check below
        } finally {
          unlink();
        }
        if (seen.aborted) {
          out = aborted(st, seen);
          break;
        }
        const step = tellOrThrow(st, buf, violations(st, batch));
        if (onStep !== undefined && stops(onStep(step))) {
          out = outcome(st, step.bestEver, "hook");
          break;
        }
        const reason = fired(st, t, step);
        if (reason !== undefined) {
          out = outcome(st, step.bestEver, reason);
          break;
        }
      }
    } catch (e) {
      if (onError !== undefined) onError(e);
      throw e;
    }
  } finally {
    unwatch();
  }
  if (onEnd !== undefined) onEnd(out);
  return out;
}

// signalOf/cancel keep AbortController member access out of the runAsync loop:
// scriptc compiles those accesses in its dynamic tier and flags a hot loop that
// contains them (SC6101, `scriptc coverage --fail-on dynamic`).
function signalOf(ctrl: AbortController): AbortSignal {
  return ctrl.signal;
}

function cancel(ctrl: AbortController): void {
  ctrl.abort();
}

interface AbortSeen {
  aborted: boolean;
  /** `signal.reason`, copied once when the abort is seen. */
  reason: unknown;
}

/** Records in `seen` that `signal` aborted (now or later); returns the function that removes the listener. */
function watch(signal: AbortSignal | undefined, seen: AbortSeen): () => void {
  if (signal === undefined) return noop;
  const mark = (): void => {
    seen.aborted = true;
    seen.reason = signal.reason;
  };
  if (signal.aborted) {
    mark();
    return noop;
  }
  signal.addEventListener("abort", mark);
  return () => signal.removeEventListener("abort", mark);
}

function noop(): void {}

/** Forwards an abort of `outer` to `inner`; returns the function that removes the link. */
function link(outer: AbortSignal | undefined, inner: AbortController): () => void {
  if (outer === undefined) return noop;
  const forward = (): void => {
    const reason: unknown = outer.reason;
    inner.abort(reason);
  };
  outer.addEventListener("abort", forward);
  return () => outer.removeEventListener("abort", forward);
}

function aborted<G>(st: State<G>, seen: AbortSeen): Outcome<G> {
  const best = st.bestEver;
  if (best === undefined) throw seen.reason;
  return outcome(st, best, "aborted");
}

// ---------------------------------------------------------------------------
// Inspection
// ---------------------------------------------------------------------------

/**
 * The current population best-first (empty before the first tell). Genomes
 * are engine-owned. Allocates N records.
 */
export function population<G>(ga: Ga<G>): readonly Scored<G>[] {
  const st = stateOf(ga);
  const out: Scored<G>[] = [];
  if (st.bestEver === undefined) return out;
  for (let r = 0; r < st.size; r++) {
    const o = st.order[r]!;
    out.push(scored(st.pop[o]!, st.raw[o]!, st.viol[o]!));
  }
  return out;
}

/** The seed this engine draws from (the replay handle). */
export function seed<G>(ga: Ga<G>): bigint {
  return stateOf(ga).seed;
}

/** Breeding generations told so far (0 after the initial population). */
export function generation<G>(ga: Ga<G>): number {
  return stateOf(ga).gen;
}
