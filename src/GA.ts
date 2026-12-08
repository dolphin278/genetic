/**
 * GA — a seeded ask/tell genetic algorithm over any genome type, with run, steps and runAsync drivers.
 *
 * When to use: optimise anything you can wrap in a `Representation<G>`.
 * `make` (config with `fitness`) builds a sync engine for `run`/`steps`;
 * `makeAsync` (config with `evaluate`, e.g. `Async.limit`) an async engine
 * for `runAsync`; `makeManual` (neither) an engine you drive with
 * `ask`/`tell` (which work on every kind).
 *
 * Internal design: one state record. Rows live in `pop`/`next` (`G[]`; plus
 * replacement keeps 2N rows in `pop`) with parallel `score` (canonical, lower
 * is better, invalid = +Infinity), `viol` and `raw` `Float64Array`s; `order`,
 * `parents` and a selection `Scratch` are allocated once. Generation g breeds
 * from `Random.stream(seed, g, 1)` and generation 0 from `stream(seed, 0, 0)`,
 * so the state holds no RNG cursor. `next` starts as clones, so breeding
 * always passes a dead genome as `reuse`: zero genome allocations per
 * generation when the representation honours `reuse`.
 *
 * Design tradeoffs: `ask` batches and `Step.best` genomes are engine-owned and
 * recycled two generations later; `Step.bestEver`/`Outcome.best` are private
 * clones. Sync throws propagate unchanged and leave the engine resumable.
 * One constructor per kind, so a missing or misspelled `fitness` fails at
 * the `make` line; the kind is a phantom type parameter of `Ga`, so the
 * wrong driver is a compile error. Plain string fields behind an opaque
 * handle (scriptc keeps symbol-keyed records in its dynamic tier). Other
 * algorithms in this package reuse the engine through one unpublished
 * constructor rather than a second ask/tell loop.
 *
 * Prior art: Holland 1975; Goldberg 1989; Deb 2000; pycma/Nevergrad ask/tell.
 *
 * @example
 * ```ts
 * import * as GA from "genetic/GA";
 * import * as Stop from "genetic/Stop";
 * import * as BitString from "genetic/BitString";
 * const rep = BitString.makeExn({ length: 32 });
 * const ga = GA.makeExn({ representation: rep, fitness: BitString.count, sense: "maximize", populationSize: 20, seed: 1n });
 * console.log(GA.run(ga, [Stop.generations(10)]).stopReason);
 * ```
 */

import { chance, entropySeed, type Rng, stream } from "./Random.ts";
import type { Representation } from "./Representation.ts";
import { configError, type ConfigError, err, ok, orThrow, type Result } from "./Result.ts";
import { tournament, type Selection } from "./Selection.ts";
import * as Sel from "./internal/SelectionKernel.ts";
import type { Scratch } from "./internal/SelectionKernel.ts";
import type { Stop, StopReason } from "./Stop.ts";
import { numberType, show } from "./internal/Check.ts";
import { stopProblem } from "./internal/StopCheck.ts";

/** Whether larger or smaller fitness is better. */
export type Sense = "maximize" | "minimize";

/**
 * Fields every engine shares; the constructors validate every field. Each
 * constructor's config adds how fitness is evaluated: `fitness` (`make`),
 * `evaluate` (`makeAsync`) or neither (`makeManual`).
 */
export interface BaseConfig<G> {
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
  /** Constraint violation, finite and >= 0, 0 = feasible. Default: every genome feasible. */
  readonly violation?: ((genome: G) => number) | undefined;
  /** Default `Random.entropySeed()`; always reported in `Outcome.seed`. */
  readonly seed?: bigint | undefined;
  /** Elites copied unchanged; integer 0..populationSize-1; default 1 (generational), 0 (plus: only 0 is accepted). */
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
  /**
   * Genomes cloned into generation 0 (the rest are created); length <=
   * populationSize. Each must pass `representation.validate` when the
   * representation has one (error path `initial[i]`).
   */
  readonly initial?: readonly G[] | undefined;
  /** Milliseconds; default `performance.now`. */
  readonly clock?: (() => number) | undefined;
}

/** `make`'s config, an engine for `run`/`steps`: the engine calls `fitness` once per genome. */
export interface SyncConfig<G> extends BaseConfig<G> {
  /** A finite number per genome (see `nonFinite`). Async fitness belongs in `evaluate`. */
  readonly fitness: (genome: G) => number;
  readonly evaluate?: undefined;
}

/** `makeAsync`'s config, an engine for `runAsync`: `evaluate` scores each batch, e.g. `Async.limit(fitness, 8)`. */
export interface AsyncConfig<G> extends BaseConfig<G> {
  readonly evaluate: BatchEvaluator<G>;
  readonly fitness?: undefined;
}

/** `makeManual`'s config, an engine you drive yourself with `ask`/`tell`: neither `fitness` nor `evaluate`. */
export interface ManualConfig<G> extends BaseConfig<G> {
  readonly fitness?: undefined;
  readonly evaluate?: undefined;
}

/** Any engine configuration, one variant per constructor. */
export type Config<G> = SyncConfig<G> | AsyncConfig<G> | ManualConfig<G>;

/** How an engine evaluates: `sync` (`run`, `steps`), `async` (`runAsync`) or `manual` (`ask`/`tell` only). */
export type Kind = "sync" | "async" | "manual";

declare const kGa: unique symbol;
declare const kKind: unique symbol;
/**
 * Opaque engine handle; G and K are phantom. `run`/`steps` take only a
 * `"sync"` engine and `runAsync` only an `"async"` one; `ask`, `tell`,
 * `fitnessBuffer` and the inspectors take any.
 */
export interface Ga<G, K extends Kind = Kind> {
  readonly [kGa]: G;
  readonly [kKind]: K;
}

/** A fitness (user sense) and violation, without the genome. */
export interface Score {
  /** As returned by `fitness`; NaN/±Infinity only if it was invalid under `nonFinite: "worst"`. */
  readonly fitness: number;
  readonly violation: number;
}

/** A genome with its fitness (user sense) and violation. */
export interface Scored<G> extends Score {
  readonly genome: G;
}

/**
 * A `Step` without genomes: what an observer that fits every genome type
 * reads (`Progress.reporter`). Its hooks then leave the genome type of
 * `GA.hooks` to the other sets or to the run call.
 */
export interface StepSummary {
  /** 0 = initial population evaluated; n = n breeding generations done. */
  readonly generation: number;
  /** Cumulative fitness values told. */
  readonly evaluations: number;
  /** By the injected clock, since `make`. */
  readonly elapsedMs: number;
  /** Best of the current population. */
  readonly best: Score;
  /** Best ever (feasibility first). */
  readonly bestEver: Score;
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

/** What one `tell` produced. */
export interface Step<G> extends StepSummary {
  /** Best of the current population; the genome is ENGINE-OWNED and recycled two generations later. */
  readonly best: Scored<G>;
  /**
   * Best ever (feasibility first); the genome is the caller's clone, never
   * written by the engine. The engine keeps its own copy, so mutating this
   * one changes only what later steps report as `bestEver`, never the run.
   */
  readonly bestEver: Scored<G>;
}

/** An `Outcome` without the genome (see `StepSummary`). */
export interface OutcomeSummary {
  /** The final best-ever. */
  readonly best: Score;
  readonly stopReason: StopReason;
  readonly generation: number;
  readonly evaluations: number;
  readonly elapsedMs: number;
  /** Replay handle: the same config with this seed reproduces the run. */
  readonly seed: bigint;
}

/** How a `run`/`steps`/`runAsync` call ended. */
export interface Outcome<G> extends OutcomeSummary {
  /** The final best-ever, genome cloned for the caller. */
  readonly best: Scored<G>;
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
 * first evaluation; `onStep` after every tell (returning `"stop"` stops the
 * run with reason `"hook"`; any other return value is ignored); then exactly
 * one of `onEnd`, with the Outcome the call returns, or `onError`, with the
 * value the call is about to throw (a fitness or evaluator error, a hook's
 * own throw including `onStart`'s, an abort before the first tell). A throw
 * inside `onEnd` propagates without `onError`. `genetic/Progress`
 * implements all four; `hooks` combines several sets.
 */
export interface RunHooks<G> {
  readonly onStart?: ((start: RunStart) => void) | undefined;
  readonly onStep?: ((step: Step<G>) => void | "stop") | undefined;
  readonly onEnd?: ((outcome: Outcome<G>) => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * `run`/`runAsync` options: hooks plus an abort signal. `run` checks the
 * signal between generations, `runAsync` also during evaluation.
 */
export interface RunOptions<G> extends RunHooks<G> {
  readonly signal?: AbortSignal | undefined;
}

/** Write fitness of batch[i] into out[i]. Violation is not supported here: use `Config.violation`. */
export type BatchEvaluator<G> = (
  batch: readonly G[],
  out: Float64Array,
  signal: AbortSignal,
) => Promise<void>;

/** Why `tell` rejected its input. */
export type TellErrorCode =
  | "busy"
  | "no-pending-batch"
  | "length-mismatch"
  | "non-finite"
  | "invalid-violation";

/** Why `tell` rejected its input; the engine state is unchanged. */
export interface TellError {
  readonly code: TellErrorCode;
  /** Batch index of the bad value; -1 for `busy`, `no-pending-batch` and `length-mismatch`. */
  readonly index: number;
  /** The bad value; the received length for `length-mismatch`; 0 for `busy` and `no-pending-batch`. */
  readonly value: number;
}

// ---------------------------------------------------------------------------
// Strategy: the one seam other algorithms build on
// ---------------------------------------------------------------------------

/**
 * @internal What an algorithm in this package replaces or observes in the
 * engine. Every function is optional (absent: plain GA behaviour) and none may
 * call user code. `raw`, `score` and `viol` are the engine's per-row buffers
 * (`score` canonical, lower is better); `rows` of them are in use: N, or 2N
 * for an offspring tell under plus replacement (parents in 0..N).
 */
export interface Strategy<G> {
  /**
   * Replaces generation 0 and all of selection, crossover and mutation: write
   * each genome of `batch` in place. The genomes are dead rows (never a
   * parent), holding stale values, and the engine keeps no elites whatever
   * `elitism` says, so every batch has N genomes. `rng` is `stream(seed, 0, 0)` for
   * generation 0, over whatever `create` or `initial` produced, and
   * `stream(seed, g, 1)` for generation g. A throw makes the next `ask` call
   * it again with the same stream.
   */
  readonly sample?: ((batch: readonly G[], rng: Rng) => void) | undefined;
  /**
   * Runs in `tell` after the incoming values are stored and before the rows
   * are ordered; what it writes to `score` and `viol` decides order, best,
   * survival and the next selection. The tell can still fail (clock, `clone`),
   * and the retry calls it again, so it must be repeatable and must keep its
   * own state staged until `update`.
   */
  readonly rerank?:
    | ((raw: Float64Array, viol: Float64Array, score: Float64Array, rows: number) => void)
    | undefined;
  /**
   * Runs once per successful tell, in the commit section: it must not throw.
   * `order[0..rows)` is best-first (do not write it); the buffers are still
   * indexed as `rerank` saw them, before survival or the generation swap
   * moves the rows. Writes to `raw` move with their rows.
   */
  readonly update?:
    | ((
        order: Int32Array,
        raw: Float64Array,
        viol: Float64Array,
        score: Float64Array,
        rows: number,
      ) => void)
    | undefined;
  /**
   * Whether the algorithm can make no further progress. The drivers read it
   * after every tell, once no Stop in `until` has fired, and end the run with
   * stopReason `"converged"`; `converged(ga)` reports it to ask/tell callers.
   * It must stay true once it is true and must not throw.
   */
  readonly converged?: (() => boolean) | undefined;
}

/**
 * @internal A config that does not say which kind it is: `withStrategy`'s
 * `kind` argument does, and the same runtime checks apply.
 */
export interface AnyConfig<G> extends BaseConfig<G> {
  readonly fitness?: ((genome: G) => number) | undefined;
  readonly evaluate?: BatchEvaluator<G> | undefined;
}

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
  readonly kind: Kind;
  readonly maximize: boolean;
  readonly size: number;
  readonly fitness: ((genome: G) => number) | undefined;
  readonly evaluate: BatchEvaluator<G> | undefined;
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
  // The Strategy functions, one state field each: every engine then has one
  // object shape, whichever algorithm built it (V8 monomorphic loads).
  readonly sample: Strategy<G>["sample"];
  readonly rerank: Strategy<G>["rerank"];
  readonly update: Strategy<G>["update"];
  readonly converged: Strategy<G>["converged"];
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
  /** Best-first rows of the current population, valid once `told`. */
  order: Int32Array;
  /** `tell` orders the incoming population here before committing it (then swaps it with `order`). */
  stage: Int32Array;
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
  /** A batch has been told: `order`, `best` and `bestScore` describe a population. */
  told: boolean;
  /** A run, runAsync or steps round owns the engine: other drivers and `tell` are refused. */
  busy: boolean;
  /** The engine's private best-ever (a placeholder until `told`); its genome is never exposed. */
  best: Scored<G>;
  /** The best-ever reported in Steps: its genome is the caller's clone. */
  bestShown: Scored<G>;
  /** A dead genome the next best-ever is cloned into (the previous private genome). */
  bestSpare: G;
  bestScore: number;
  errCode: TellErrorCode;
  errIndex: number;
  errValue: number;
}

function handle<G, K extends Kind>(st: State<G>): Ga<G, K> {
  return st as unknown as Ga<G, K>; // cast-ok: Ga<G, K> is the opaque view of State<G> whose kind is K (single construction site)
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

/**
 * `invalid-type` unless `rep` has the four operator functions and `validate`
 * is absent or a function (catches passing a `make` Result tuple).
 */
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
  return checkFunction(rep.validate, "representation.validate");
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

const MASK64 = 0xffff_ffff_ffff_ffffn;

/**
 * A sync engine for `run`/`steps`: `config.fitness` scores each genome.
 * Validates `config` field by field (the first error wins, in declaration
 * order; a missing `fitness` is code `missing`), then creates and clones
 * generation 0 from `Random.stream(seed, 0, 0)`. The first `ask` returns
 * that population. Allocates O(N) genomes and buffers. Throws whatever
 * `create`/`clone`/`validate` throws.
 */
export function make<G>(config: SyncConfig<G>): Result<Ga<G, "sync">, ConfigError> {
  return build(config, "sync");
}

/** An async engine for `runAsync`: `config.evaluate` scores each batch. Otherwise as `make`. */
export function makeAsync<G>(config: AsyncConfig<G>): Result<Ga<G, "async">, ConfigError> {
  return build(config, "async");
}

/** A manual engine you drive with `ask`/`tell`: no `fitness`, no `evaluate`. Otherwise as `make`. */
export function makeManual<G>(config: ManualConfig<G>): Result<Ga<G, "manual">, ConfigError> {
  return build(config, "manual");
}

/** `make` + `Result.orThrow`: throws `RangeError(message, { cause: ConfigError })`. */
export function makeExn<G>(config: SyncConfig<G>): Ga<G, "sync"> {
  return orThrow(make(config));
}

/** `makeAsync` + `Result.orThrow`. */
export function makeAsyncExn<G>(config: AsyncConfig<G>): Ga<G, "async"> {
  return orThrow(makeAsync(config));
}

/** `makeManual` + `Result.orThrow`. */
export function makeManualExn<G>(config: ManualConfig<G>): Ga<G, "manual"> {
  return orThrow(makeManual(config));
}

/** `missing` unless `f` is set, `invalid-choice` unless it is absent, per the constructor's kind. */
function checkEvaluation(fitness: unknown, evaluate: unknown, kind: Kind): ConfigError | undefined {
  if (kind === "sync" && fitness === undefined)
    return configError(
      "missing",
      "fitness",
      "fitness is required by make (use makeAsync or makeManual without it)",
    );
  if (kind === "async" && evaluate === undefined)
    return configError(
      "missing",
      "evaluate",
      "evaluate is required by makeAsync (e.g. Async.limit(fitness, 8))",
    );
  if (kind !== "sync" && fitness !== undefined)
    return configError(
      "invalid-choice",
      "fitness",
      `fitness belongs to make, not make${kind === "async" ? "Async" : "Manual"}`,
    );
  if (kind !== "async" && evaluate !== undefined)
    return configError(
      "invalid-choice",
      "evaluate",
      `evaluate belongs to makeAsync, not make${kind === "sync" ? "" : "Manual"}`,
    );
  return undefined;
}

/**
 * @internal `make`/`makeAsync`/`makeManual` (chosen by `kind`) with a
 * `Strategy`, for the other algorithms in this package. Not part of the
 * public API: stripped from the declarations. Same checks, defaults, cost and
 * allocation as `make`; an empty strategy is exactly the plain GA.
 */
export function withStrategy<G, K extends Kind>(
  config: AnyConfig<G>,
  kind: K,
  strategy: Strategy<G>,
): Result<Ga<G, K>, ConfigError> {
  return build(config, kind, strategy);
}

function build<G, K extends Kind>(
  config: AnyConfig<G>,
  kind: K,
  strategy?: Strategy<G> | undefined,
): Result<Ga<G, K>, ConfigError> {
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
    checkEvaluation(config.fitness, config.evaluate, kind) ??
    checkFunction(config.fitness, "fitness") ??
    checkFunction(config.evaluate, "evaluate") ??
    checkFunction(config.violation, "violation");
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
    if (config.replacement === "plus" && elitismIn > 0) {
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
  const sel = Sel.validate(config.selection ?? tournament(2), n);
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
  const validate = rep.validate;
  if (validate !== undefined) {
    for (let i = 0; i < initial.length; i++) {
      const g = initial[i];
      const problem = g === undefined ? undefined : validate(g);
      if (problem !== undefined) {
        const path = `initial[${i}]`;
        return err(configError("invalid-genome", path, `${path}: ${problem}`));
      }
    }
  }
  const clockErr = checkFunction(config.clock, "clock");
  if (clockErr !== undefined) return err(clockErr);
  const plus = replacement === "plus";
  // Stored and reported mod 2^64, the part of the seed that drives the draws.
  const seedValue = (seedIn ?? entropySeed()) & MASK64;
  const clock = config.clock ?? defaultClock;
  const rows = plus ? 2 * n : n;
  const sample = strategy === undefined ? undefined : strategy.sample;
  const elitism = plus || sample !== undefined ? 0 : (elitismIn ?? 1);
  const lambda = n - elitism;

  const r = stream(seedValue, 0, 0);
  const pop: G[] = [];
  for (let i = 0; i < n; i++) {
    const g = initial[i];
    pop.push(i < initial.length && g !== undefined ? rep.clone(g, undefined) : rep.create(r));
  }
  const batch0 = pop.slice();
  // A fresh stream: the sample must not depend on how much `create` drew.
  if (sample !== undefined) sample(batch0, stream(seedValue, 0, 0));
  // Dead genomes for breeding to write into (plus: rows N..2N; generational: next).
  const spare: G[] = [];
  for (let i = 0; i < n; i++) spare.push(rep.clone(pop[i]!, undefined));
  if (plus) for (let i = 0; i < n; i++) pop.push(spare[i]!);
  // plus: `next` is the reorder temp, fully overwritten by every survival step.
  const next: G[] = plus ? pop.slice() : spare;
  const batchL: G[] = plus ? spare.slice() : spare.slice(0, lambda);

  const fitness = config.fitness;
  const evaluate = config.evaluate;
  // The private best-ever and its spare start as dead clones (replaced by the first tell),
  // so improving the best never allocates a private genome.
  const placeholder = scored(rep.clone(pop[0]!, undefined), NaN, Infinity);
  const bestSpare = rep.clone(pop[0]!, undefined);
  const st: State<G> = {
    rep,
    kind,
    maximize: sense === "maximize",
    size: n,
    fitness,
    evaluate,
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
    sample,
    rerank: strategy === undefined ? undefined : strategy.rerank,
    update: strategy === undefined ? undefined : strategy.update,
    converged: strategy === undefined ? undefined : strategy.converged,
    pop,
    next,
    score: new Float64Array(rows),
    viol: new Float64Array(rows),
    raw: new Float64Array(rows),
    nscore: new Float64Array(rows),
    nviol: new Float64Array(rows),
    nraw: new Float64Array(rows),
    order: new Int32Array(rows),
    stage: new Int32Array(rows),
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
    told: false,
    busy: false,
    best: placeholder,
    bestShown: placeholder,
    bestSpare,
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
  st.told = false;
  st.busy = false;
  st.bestScore = Infinity;
  return ok(handle<G, K>(st));
}

function defaultClock(): number {
  return performance.now();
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
  const sample = st.sample;
  if (sample === undefined) breed(st);
  else resample(st, sample);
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

/**
 * `breed` for a `Strategy.sample` engine (never any elites): hands it the dead
 * rows breeding would have written into. Kept out of `breed`, where a branch
 * for it cost the plain GA about 1.4% per individual at N=1000 (node 26.14).
 */
function resample<G>(st: State<G>, sample: NonNullable<Strategy<G>["sample"]>): void {
  const target = st.plus ? st.pop : st.next;
  const offset = st.plus ? st.size : 0;
  const batch = st.batchL;
  for (let k = 0; k < st.lambda; k++) batch[k] = target[offset + k]!;
  sample(batch, stream(st.seed, st.gen + 1, 1));
}

/** The reusable buffer for the current batch's fitness; length = current batch length. */
export function fitnessBuffer<G>(ga: Ga<G>): Float64Array {
  const st = stateOf(ga);
  return st.phase !== READY && !st.bred ? st.fit0 : st.fitL;
}

/**
 * Reports fitness (and optional violation) for the batch `ask` returned, in
 * batch order. Without `violation`, `config.violation` (if set) is applied
 * to the batch, else every member is feasible. Err leaves the state
 * unchanged; its `code` is `busy` (a `run`, `runAsync` or `steps` round
 * owns the engine and will tell this batch itself), `no-pending-batch` (no
 * ask since `make` or the last tell), `length-mismatch` (`value` = the
 * length received), `non-finite` (NaN/±Infinity under `nonFinite: "error"`)
 * or `invalid-violation` (not finite and >= 0), with the bad `index`/`value`.
 * Under `nonFinite: "worst"` every NaN is stored as the standard NaN, so
 * its payload bits never depend on the runtime. A throw from `clone`
 * (copying a new best-ever) or the clock leaves the state unchanged too.
 * O(N log N); allocates the Step and, when the best improves, one clone.
 */
export function tell<G>(
  ga: Ga<G>,
  fitness: Float64Array,
  violation?: Float64Array | undefined,
): Result<Step<G>, TellError> {
  const st = stateOf(ga);
  const v =
    violation === undefined && st.phase === AWAIT_TELL && !st.busy
      ? violations(st, st.bred ? st.batchL : st.batch0)
      : violation;
  const step = tellState(st, fitness, v, false);
  return step === undefined
    ? err({ code: st.errCode, index: st.errIndex, value: st.errValue })
    : ok(step);
}

/**
 * tell; on failure returns undefined with errCode/errIndex/errValue set.
 * `driver` is true only for the driver that owns the engine (`busy`), so a
 * public `tell` can never commit scores under a running driver. Stages
 * everything that can throw (the best-ever clones, the clock) before the
 * first visible write.
 */
function tellState<G>(
  st: State<G>,
  f: Float64Array,
  v: Float64Array | undefined,
  driver: boolean,
): Step<G> | undefined {
  if (st.busy !== driver) return fail(st, "busy", -1, 0);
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
  const plus = st.plus;
  const survival = st.bred && plus;
  // The rows the incoming population occupies; until the commit below they
  // are dead (offspring rows, the next generation, or generation 0 before
  // its first tell), so writing them changes nothing visible.
  const offset = !st.bred ? 0 : plus ? n : st.elitism;
  const score = !st.bred || plus ? st.score : st.nscore;
  const viol = !st.bred || plus ? st.viol : st.nviol;
  const raw = !st.bred || plus ? st.raw : st.nraw;
  const genomes = !st.bred || plus ? st.pop : st.next;
  for (let i = 0; i < len; i++) {
    const x = f[i]!;
    const row = offset + i;
    // x !== x only for NaN: store the standard NaN (Float64Array keeps payload bits).
    raw[row] = x !== x ? NaN : x;
    score[row] = Number.isFinite(x) ? (maximize ? -x : x) : Infinity;
    viol[row] = v === undefined ? 0 : v[i]!;
  }
  const rows = survival ? 2 * n : n;
  const rerank = st.rerank;
  if (rerank !== undefined) rerank(raw, viol, score, rows);
  const stage = st.stage;
  Sel.order(score, viol, rows, stage, st.scratch, survival);
  const b = stage[0]!;
  const bv = viol[b]!;
  const bs = score[b]!;
  const prev = st.best;
  const improved = !st.told || bv < prev.violation || (bv === prev.violation && bs < st.bestScore);
  const elapsedMs = st.clock() - st.start;
  let shown = st.bestShown;
  let best = prev;
  if (improved) {
    const rep = st.rep;
    shown = scored(rep.clone(genomes[b]!, undefined), raw[b]!, bv);
    best = scored(rep.clone(genomes[b]!, st.bestSpare), raw[b]!, bv);
  }
  // Commit: nothing below calls user code.
  const update = st.update;
  if (update !== undefined) update(stage, raw, viol, score, rows);
  if (improved) {
    st.bestSpare = prev.genome;
    st.best = best;
    st.bestShown = shown;
    st.bestScore = bs;
  }
  if (survival) {
    survive(st);
    Sel.order(st.score, st.viol, n, st.order, st.scratch);
  } else {
    if (st.bred) swapGenerations(st);
    st.stage = st.order;
    st.order = stage;
  }
  if (st.bred) st.gen += 1;
  st.evals += len;
  st.told = true;
  st.phase = READY;
  return summarize(st, shown, improved, elapsedMs);
}

function fail<G>(st: State<G>, code: TellErrorCode, index: number, value: number): undefined {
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

/**
 * (mu+mu): keep the best N of all 2N rows in rows 0..N (best-first), losers
 * in N..2N, following `stage` (the order of the 2N rows `tellState` built
 * with `lateFirst`). Ties go to the later row, so an offspring (rows N..2N)
 * equal to a parent survives and a plateau keeps moving.
 */
function survive<G>(st: State<G>): void {
  const rows = 2 * st.size;
  const order = st.stage;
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

/** The Step for the committed population (order already computed). Calls no user code. */
function summarize<G>(
  st: State<G>,
  bestEver: Scored<G>,
  improved: boolean,
  elapsedMs: number,
): Step<G> {
  const n = st.size;
  const pop = st.pop;
  const viol = st.viol;
  const raw = st.raw;
  const b = st.order[0]!;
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
    spread(raw, viol, n, 1);
    // Finite values near ±1.8e308 overflow the differences; rerun on values
    // scaled by an exact power of two (results identical when nothing overflows).
    if (!(Number.isFinite(moments[0]!) && Number.isFinite(moments[1]!))) {
      spread(raw, viol, n, SCALE_DOWN);
    }
    mean = moments[0]!;
    stdev = moments[1]!;
  }
  return {
    generation: st.gen,
    evaluations: st.evals,
    elapsedMs,
    best: scored(pop[b]!, raw[b]!, viol[b]!),
    bestEver,
    improved,
    mean,
    stdev,
    worst,
    feasible,
    invalid,
  };
}

/** 2^-600: values <= 2^1024 shrink to <= 2^424, so differences of them stay finite. */
const SCALE_DOWN = 2.409919865102884e-181; // exactly 2^-600
const SCALE_UP = 4.149515568880993e180; // exactly 2^600
/** [mean, population stdev] written by `spread` (module scratch, no allocation per step). */
const moments = new Float64Array(2);

/**
 * Mean and population stdev over valid rows of x·scale, written unscaled
 * into `moments`. Shifted two-pass: deviations are taken from the first
 * valid value k (so a large common offset cancels exactly instead of
 * rounding the mean), centred on their mean, then divided by the largest
 * centred deviation before squaring (so neither tiny values underflow nor
 * large ones overflow). Uses only +, −, ×, ÷ and sqrt, all correctly rounded.
 */
function spread(raw: Float64Array, viol: Float64Array, n: number, scale: number): void {
  let count = 0;
  let k = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = raw[i]! * scale;
    if (viol[i] === 0 && Number.isFinite(x)) {
      if (count === 0) k = x;
      count++;
      sum += x - k;
    }
  }
  const md = sum / count;
  let big = 0;
  for (let i = 0; i < n; i++) {
    const x = raw[i]! * scale;
    if (viol[i] === 0 && Number.isFinite(x)) {
      const a = Math.abs(x - k - md);
      if (a > big) big = a;
    }
  }
  let ss = 0;
  if (big > 0) {
    for (let i = 0; i < n; i++) {
      const x = raw[i]! * scale;
      if (viol[i] === 0 && Number.isFinite(x)) {
        const t = (x - k - md) / big;
        ss += t * t;
      }
    }
  }
  const up = scale === 1 ? 1 : SCALE_UP;
  moments[0] = (k + md) * up;
  moments[1] = big * Math.sqrt(ss / count) * up;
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

/**
 * Validates `until` (non-empty, every entry a valid Stop) and starts its
 * bookkeeping on a copy, so changing the caller's list mid-run (say in
 * `onStart`) cannot disable a stop.
 */
function tracker(stops: readonly Stop[], fn: string): Tracker {
  const until = stops.slice();
  if (until.length === 0) {
    throw new RangeError(`GA.${fn}: until must list at least one Stop (an empty list never stops)`);
  }
  for (let i = 0; i < until.length; i++) {
    const problem = stopProblem(until[i]!);
    if (problem !== undefined) throw new RangeError(`GA.${fn}: until[${i}] ${problem}`);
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

/** Whether a generations, evaluations or target Stop holds for the engine's current counters and best-ever. */
function met<G>(st: State<G>, s: Stop, best: Scored<G>): boolean {
  switch (s.kind) {
    case "generations":
      return st.gen >= s.n;
    case "evaluations":
      // A budget: stop before the round whose scoring would pass n. After a
      // tell every round scores `lambda` genomes (N - elitism, or N under plus).
      return st.evals + st.lambda > s.n;
    case "target":
      // bestScore < Infinity: an invalid best-ever (all members so far
      // non-finite under nonFinite "worst") never satisfies a target.
      return (
        best.violation === 0 &&
        st.bestScore < Infinity &&
        (st.maximize ? best.fitness >= s.fitness : best.fitness <= s.fitness)
      );
    default:
      return false;
  }
}

/** Whether the engine's algorithm has said it can make no further progress. */
function stuck<G>(st: State<G>): boolean {
  const f = st.converged;
  return f !== undefined && f();
}

/**
 * The reason to stop after `step`, or undefined: the first Stop in list order
 * that fires, else `"converged"`.
 */
function fired<G>(st: State<G>, t: Tracker, step: Step<G>): StopReason | undefined {
  const until = t.until;
  const best = st.best;
  const bs = st.bestScore;
  const first = !t.primed;
  t.primed = true;
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    // Every entry passed `stopProblem` in `tracker`, so the kind is one of the five.
    if (s.kind === "stagnation") {
      const rv = t.refViol[i]!;
      // The gain itself is compared: `bs < ref - epsilon` would round the
      // threshold onto `bs` and miss a gain just above epsilon.
      if (
        first ||
        best.violation < rv ||
        (best.violation === rv && t.refScore[i]! - bs > s.epsilon)
      ) {
        t.refViol[i] = best.violation;
        t.refScore[i] = bs;
        t.count[i] = 0;
      } else {
        t.count[i] = t.count[i]! + 1;
        if (t.count[i]! >= s.generations) return s.kind;
      }
    } else if (s.kind === "time") {
      if (step.elapsedMs >= s.ms) return s.kind;
    } else if (met(st, s, best)) {
      return s.kind;
    }
  }
  return stuck(st) ? "converged" : undefined;
}

/**
 * A resumed engine whose generations, evaluations or target stop already
 * holds ends at once, without breeding: the Outcome for the first such Stop
 * in list order, else `"converged"` for a converged engine, else undefined
 * (also for an engine never told).
 */
function resumed<G>(st: State<G>, t: Tracker): Outcome<G> | undefined {
  if (!st.told) return undefined;
  const until = t.until;
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    if (met(st, s, st.best)) return outcome(st, s.kind);
  }
  return stuck(st) ? outcome(st, "converged") : undefined;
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

/** The call's Outcome from the engine's private best-ever (never a Step's, which the caller may have changed). */
function outcome<G>(st: State<G>, reason: StopReason): Outcome<G> {
  const best = st.best;
  return {
    best: scored(st.rep.clone(best.genome, undefined), best.fitness, best.violation),
    stopReason: reason,
    generation: st.gen,
    evaluations: st.evals,
    elapsedMs: st.clock() - st.start,
    seed: st.seed,
  };
}

/**
 * The engine's sync fitness. Typed callers cannot pass another kind; the
 * TypeError is for untyped JavaScript callers.
 */
function syncFitness<G>(st: State<G>, fn: string): (genome: G) => number {
  const f = st.fitness;
  if (f === undefined) throw wrongKind(st, fn, "sync");
  return f;
}

function wrongKind<G>(st: State<G>, fn: string, need: Kind): TypeError {
  const use = st.kind === "async" ? "runAsync" : st.kind === "sync" ? "run or steps" : "ask/tell";
  return new TypeError(
    `GA.${fn}: needs a ${need} engine (config.${need === "sync" ? "fitness" : "evaluate"}), got a ${st.kind} engine: use ${use}`,
  );
}

/** Fills the violation buffer for `batch` when the config has a violation function. */
function violations<G>(st: State<G>, batch: G[]): Float64Array | undefined {
  const vf = st.violation;
  if (vf === undefined) return undefined;
  const v = st.bred ? st.vioL : st.vio0;
  for (let i = 0; i < batch.length; i++) v[i] = vf(batch[i]!);
  return v;
}

/** tellState for the driver that owns the engine, or the RangeError the drivers throw. */
function tellOrThrow<G>(st: State<G>, f: Float64Array, v: Float64Array | undefined): Step<G> {
  const gen = st.bred ? st.gen + 1 : 0;
  const step = tellState(st, f, v, true);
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

/**
 * Makes the calling driver the engine's only owner, or throws `RangeError`
 * (cause `{ code: "busy" }`) while another run, runAsync or steps round
 * owns it: two drivers interleaving on one engine would tell scores to
 * genomes they were not computed for. The owner clears `busy` in `finally`.
 */
function claim<G>(st: State<G>, fn: string): void {
  if (st.busy) {
    throw new RangeError(
      `GA.${fn}: the engine is busy: another run, runAsync or steps round owns it until it settles`,
      { cause: { code: "busy" } },
    );
  }
  st.busy = true;
}

/** One ask → evaluate → tell round with the sync fitness. */
function round<G>(st: State<G>, fitness: (genome: G) => number): Step<G> {
  const batch = askState(st);
  const buf = st.bred ? st.fitL : st.fit0;
  for (let i = 0; i < batch.length; i++) buf[i] = fitness(batch[i]!);
  return tellOrThrow(st, buf, violations(st, batch));
}

/**
 * Runs ask → fitness → tell on a sync engine until a Stop in `until` fires
 * (checked in list order after each tell), the engine has converged (reason
 * `"converged"`, only `CMAES` engines; see `converged`), `onStep` returns `"stop"`
 * (reason `"hook"`) or `options.signal` aborts (checked between generations;
 * reason `"aborted"`, or a throw of `signal.reason` before the first tell).
 * A resumed engine whose generations, evaluations or target stop already
 * holds, or that has converged, returns at once without breeding. Throws
 * `RangeError` for an empty
 * `until` or an invalid Stop in it, `RangeError` (cause `{ code,
 * generation, index, value }`) for a non-finite fitness or bad violation;
 * user throws propagate unchanged (after `onError`) and the engine can be
 * resumed. `onStart` and one of `onEnd`/`onError` run once each (see
 * `RunHooks`); no options cost nothing per generation.
 */
export function run<G>(
  ga: Ga<G, "sync">,
  until: readonly Stop[],
  options?: RunOptions<G> | undefined,
): Outcome<G> {
  const st = stateOf<G>(ga);
  const t = tracker(until, "run");
  const fitness = syncFitness(st, "run");
  const signal = options === undefined ? undefined : options.signal;
  const onStart = options === undefined ? undefined : options.onStart;
  const onStep = options === undefined ? undefined : options.onStep;
  const onEnd = options === undefined ? undefined : options.onEnd;
  const onError = options === undefined ? undefined : options.onError;
  const seen: AbortSeen = { aborted: false, reason: undefined };
  claim(st, "run");
  let unwatch = noop;
  // The loop stays inline: a helper's untyped parameters would put it in scriptc's dynamic
  // tier when a program compiles the installed .js (scripts/smoke/consumer.sh).
  let out: Outcome<G> | undefined;
  try {
    unwatch = watch(signal, seen);
    try {
      if (onStart !== undefined) onStart(runStart(st, until));
      out = resumed(st, t);
      while (out === undefined) {
        if (seen.aborted) {
          out = aborted(st, seen);
          break;
        }
        const step = round(st, fitness);
        if (onStep !== undefined && stops(onStep(step))) {
          out = outcome(st, "hook");
          break;
        }
        const reason = fired(st, t, step);
        if (reason !== undefined) out = outcome(st, reason);
      }
    } catch (e) {
      if (onError !== undefined) onError(e);
      throw e;
    }
  } finally {
    unwatch();
    st.busy = false;
  }
  if (onEnd !== undefined) onEnd(out);
  return out;
}

/**
 * An `onStep` result that stops the run: the string `"stop"` exactly.
 * `typeof` first: scriptc cannot compare an untyped value, which is what
 * this is in a program compiling the installed .js.
 */
function stops(r: void | "stop"): boolean {
  return typeof r === "string" && r === "stop";
}

/**
 * Combines hook sets into one: each combined hook calls the hooks of every
 * set that has one, in argument order. The genome type comes from the typed
 * sets (`GA.hooks(Progress.reporter(), myHooks)` is a `RunHooks` of
 * `myHooks`'s genome) or else from where the result goes (inline hooks in
 * `GA.run(ga, until, GA.hooks(Progress.reporter(), { onStep: (s) => ... }))`
 * see `ga`'s genome): the reporter reads only `StepSummary`/`OutcomeSummary`,
 * which name no genome, so it never pins the type. The combined `onStep` returns `"stop"` when any of them did (all
 * of them still see the step). A throw propagates at once, skipping the
 * later sets. Signals are not combined: pass `signal` next to the result.
 * Allocates one record of four closures.
 */
export function hooks<G>(...sets: readonly RunHooks<G>[]): RunHooks<G> {
  return {
    onStart: (start: RunStart): void => {
      for (let i = 0; i < sets.length; i++) {
        const f = sets[i]!.onStart;
        if (f !== undefined) f(start);
      }
    },
    onStep: (step: Step<G>): void | "stop" => {
      let stop = false;
      for (let i = 0; i < sets.length; i++) {
        const f = sets[i]!.onStep;
        if (f !== undefined && stops(f(step))) stop = true;
      }
      return stop ? "stop" : undefined;
    },
    onEnd: (out: Outcome<G>): void => {
      for (let i = 0; i < sets.length; i++) {
        const f = sets[i]!.onEnd;
        if (f !== undefined) f(out);
      }
    },
    onError: (error: unknown): void => {
      for (let i = 0; i < sets.length; i++) {
        const f = sets[i]!.onError;
        if (f !== undefined) f(error);
      }
    },
  };
}

/**
 * `run` as a generator on a sync engine: yields each Step, returns the
 * Outcome. Validates `until` and the engine kind at call time. A resumed
 * engine whose generations, evaluations or target stop already holds, or
 * that has converged, returns at once, yielding nothing. Each round (ask → fitness → tell) owns
 * the engine while it runs; between yields the engine is free, so another
 * driver may advance it and the generator continues from there. A round
 * started while a `run`/`runAsync` owns the engine throws `RangeError`
 * (cause `{ code: "busy" }`).
 */
export function steps<G>(
  ga: Ga<G, "sync">,
  until: readonly Stop[],
): Generator<Step<G>, Outcome<G>, void> {
  const st = stateOf<G>(ga);
  const t = tracker(until, "steps");
  const fitness = syncFitness(st, "steps");
  return stepping(st, t, fitness);
}

function* stepping<G>(
  st: State<G>,
  t: Tracker,
  fitness: (genome: G) => number,
): Generator<Step<G>, Outcome<G>, void> {
  const done = resumed(st, t);
  if (done !== undefined) return done;
  for (;;) {
    claim(st, "steps");
    let step: Step<G>;
    try {
      step = round(st, fitness);
    } finally {
      st.busy = false;
    }
    yield step;
    const reason = fired(st, t, step);
    if (reason !== undefined) return outcome(st, reason);
  }
}

/**
 * `run` on an async engine: `config.evaluate` scores each batch. Each
 * generation gets a fresh AbortController linked to `options.signal`; the
 * evaluator's rejection aborts it and rejects unchanged. On abort: before
 * the first tell, rejects with `signal.reason`; afterwards resolves
 * `stopReason: "aborted"` without telling the interrupted batch. Draws no
 * randomness during evaluation, so completion order cannot change the
 * trajectory. Stops, resumption and hooks behave as in `run`.
 */
export async function runAsync<G>(
  ga: Ga<G, "async">,
  until: readonly Stop[],
  options?: RunOptions<G> | undefined,
): Promise<Outcome<G>> {
  const st = stateOf<G>(ga);
  const t = tracker(until, "runAsync");
  const evaluate = st.evaluate;
  if (evaluate === undefined) throw wrongKind(st, "runAsync", "async");
  const signal = options === undefined ? undefined : options.signal;
  const onStart = options === undefined ? undefined : options.onStart;
  const onStep = options === undefined ? undefined : options.onStep;
  const onEnd = options === undefined ? undefined : options.onEnd;
  const onError = options === undefined ? undefined : options.onError;
  // The loop reads a typed flag, not `signal.aborted` (see signalOf below).
  const seen: AbortSeen = { aborted: false, reason: undefined };
  // Owned across every await: a second driver or a public tell meanwhile is refused.
  claim(st, "runAsync");
  let unwatch = noop;
  let out: Outcome<G> | undefined;
  try {
    unwatch = watch(signal, seen);
    try {
      if (onStart !== undefined) onStart(runStart(st, until));
      out = resumed(st, t);
      // Inline for the same reason as in `run`.
      while (out === undefined) {
        if (seen.aborted) {
          out = aborted(st, seen);
          break;
        }
        const batch = askState(st);
        // Breeding runs user operators, which may have aborted the signal.
        if (seen.aborted) {
          out = aborted(st, seen);
          break;
        }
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
          out = outcome(st, "hook");
          break;
        }
        const reason = fired(st, t, step);
        if (reason !== undefined) out = outcome(st, reason);
      }
    } catch (e) {
      if (onError !== undefined) onError(e);
      throw e;
    }
  } finally {
    unwatch();
    st.busy = false;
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

/**
 * Forwards an abort of `outer` to `inner`, at once when `outer` has already
 * aborted (an evaluator never sees a live signal for an aborted run); returns
 * the function that removes the link.
 */
function link(outer: AbortSignal | undefined, inner: AbortController): () => void {
  if (outer === undefined) return noop;
  if (abortedNow(outer)) {
    forwardAbort(outer, inner);
    return noop;
  }
  const forward = (): void => {
    const reason: unknown = outer.reason;
    inner.abort(reason);
  };
  outer.addEventListener("abort", forward);
  return () => outer.removeEventListener("abort", forward);
}

// Out of `link` for the reason given at signalOf: member access on an AbortSignal is dynamic in scriptc.
function abortedNow(signal: AbortSignal): boolean {
  return signal.aborted;
}

function forwardAbort(outer: AbortSignal, inner: AbortController): void {
  const reason: unknown = outer.reason;
  inner.abort(reason);
}

function aborted<G>(st: State<G>, seen: AbortSeen): Outcome<G> {
  if (!st.told) throw seen.reason;
  return outcome(st, "aborted");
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
  if (!st.told) return out;
  for (let r = 0; r < st.size; r++) {
    const o = st.order[r]!;
    out.push(scored(st.pop[o]!, st.raw[o]!, st.viol[o]!));
  }
  return out;
}

/**
 * Whether the search has collapsed and can make no further progress. Only a
 * `CMAES` engine ever does; a `GA.make*` engine is always false. `run`,
 * `steps` and `runAsync` check it themselves and end with stopReason
 * `"converged"`; ask/tell callers read it after `tell` and stop their loop.
 * Once true it stays true. O(1), no allocation.
 */
export function converged<G>(ga: Ga<G>): boolean {
  return stuck(stateOf(ga));
}

/** The seed this engine draws from (the replay handle). */
export function seed<G>(ga: Ga<G>): bigint {
  return stateOf(ga).seed;
}

/** Breeding generations told so far (0 after the initial population). */
export function generation<G>(ga: Ga<G>): number {
  return stateOf(ga).gen;
}
