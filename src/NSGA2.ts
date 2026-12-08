/**
 * NSGA2 — several objectives at once: evolve the set of best trade-offs (NSGA-II) with the GA's engine.
 *
 * When to use: goals pull apart (cheap and strong) and you want to see the
 * trade-offs instead of guessing weights. `fitness` returns one number per
 * entry of `sense`; the result is `front`. With one goal use `genetic/GA`;
 * like it, `make`, `makeAsync` (`Async.limitMany`) and `makeManual` exist.
 *
 * Internal design: a private GA with plus replacement and tournament(2). The
 * number the GA stores for a genome is a handle to its objective vector, so
 * the GA's own row moves carry the vectors along. Before the GA orders the
 * rows, every row is ranked (`internal/Pareto`) into staged buffers, swapped
 * in only when the tell commits. Breeding, streams, stops, resume, abort and
 * tell atomicity are the GA's.
 *
 * Design tradeoffs: values are copied as they arrive, so `fitness` may reuse
 * one output array (a batch passed to `tell` or returned by `evaluate` needs
 * one list per genome). An invalid genome (non-finite under "worst") ranks
 * behind every valid one. Differences from the paper: parents are drawn with
 * replacement, each pair gives one child, equal positive violations are
 * broken by dominance, and the front lists each fitness vector once. It holds
 * at most `populationSize` points. Ranking costs O(M N^2) per generation.
 *
 * Prior art: Deb et al. 2002, https://doi.org/10.1109/4235.996017; pymoo.
 *
 * @example
 * ```ts
 * import * as NSGA2 from "genetic/NSGA2";
 * import * as RealVector from "genetic/RealVector";
 * import * as Stop from "genetic/Stop";
 * const engine = NSGA2.makeExn({
 *   representation: RealVector.makeExn(RealVector.box(1, -5, 5)),
 *   sense: ["minimize", "minimize"],
 *   fitness: (x) => [x[0]! * x[0]!, (x[0]! - 2) * (x[0]! - 2)],
 *   populationSize: 40,
 *   seed: 1n,
 * });
 * console.log(NSGA2.run(engine, [Stop.generations(50)]).front.length);
 * ```
 */

import * as GA from "./GA.ts";
import type { Representation } from "./Representation.ts";
import { configError, type ConfigError, err, ok, orThrow, type Result } from "./Result.ts";
import type { StopOf, StopReason } from "./Stop.ts";
import { show } from "./internal/Check.ts";
import { rank, type Workspace, workspace } from "./internal/Pareto.ts";
import { stopProblem } from "./internal/StopCheck.ts";

/** Fields every engine shares. There is no selection, elitism or replacement: NSGA-II fixes them. */
export interface BaseConfig<G> {
  /** The genome operators. */
  readonly representation: Representation<G>;
  /** One entry per objective, in the order `fitness` returns them; at least 2. */
  readonly sense: readonly GA.Sense[];
  /** Integer >= 2; also the largest possible front. */
  readonly populationSize: number;
  /** Constraint violation, finite and >= 0, 0 = feasible. Default: every genome feasible. */
  readonly violation?: ((genome: G) => number) | undefined;
  /** Default `Random.entropySeed()`; always reported in `Outcome.seed`. */
  readonly seed?: bigint | undefined;
  /** P(child = crossover(a, b)), else child = clone(a); [0, 1]; default 0.9. */
  readonly crossoverRate?: number | undefined;
  /** P(child passes through mutate); [0, 1]; default 1. */
  readonly mutationRate?: number | undefined;
  /**
   * `error` (default): a NaN/±Infinity objective is an error; `worst`: a genome
   * with any non-finite objective ranks behind every other and is never in the front.
   */
  readonly nonFinite?: "error" | "worst" | undefined;
  /** Genomes cloned into generation 0, as in `GA.BaseConfig`. */
  readonly initial?: readonly G[] | undefined;
  /** Milliseconds; default `performance.now`. */
  readonly clock?: (() => number) | undefined;
}

/** `make`'s config: `fitness` returns one number per entry of `sense`. */
export interface SyncConfig<G> extends BaseConfig<G> {
  readonly fitness: (genome: G) => readonly number[];
  readonly evaluate?: undefined;
}

/** `makeAsync`'s config: `evaluate` scores each batch, e.g. `Async.limitMany(fitness, 8)`. */
export interface AsyncConfig<G> extends BaseConfig<G> {
  readonly evaluate: BatchEvaluator<G>;
  readonly fitness?: undefined;
}

/** `makeManual`'s config: neither `fitness` nor `evaluate`; you call `ask` and `tell`. */
export interface ManualConfig<G> extends BaseConfig<G> {
  readonly fitness?: undefined;
  readonly evaluate?: undefined;
}

/** Resolves to one list per genome: `result[i]` holds the objectives of `batch[i]`. */
export type BatchEvaluator<G> = (
  batch: readonly G[],
  signal: AbortSignal,
) => Promise<readonly (readonly number[])[]>;

declare const kNsga2: unique symbol;
declare const kKind: unique symbol;
/** Opaque engine handle; G and K are phantom, as in `GA.Ga`. */
export interface Nsga2<G, K extends GA.Kind = GA.Kind> {
  readonly [kNsga2]: G;
  readonly [kKind]: K;
}

/**
 * When a run ends. `Stop.target` and `Stop.stagnation` follow a single best
 * value, which several objectives do not have: return `"stop"` from `onStep`
 * for a rule of your own.
 */
export type Budget = StopOf<"generations" | "evaluations" | "time">;

/** One trade-off of the front. */
export interface Point<G> {
  /** The caller's clone: the engine never writes it. */
  readonly genome: G;
  /** As returned by `fitness`, in the order of `sense`. */
  readonly fitness: readonly number[];
  readonly violation: number;
}

/** What one `tell` produced. No genomes: call `front` when you want them. */
export interface Step {
  /** 0 = initial population evaluated; n = n breeding generations done. */
  readonly generation: number;
  /** Cumulative genomes scored (not genomes times objectives). */
  readonly evaluations: number;
  /** By the injected clock, since `make`. */
  readonly elapsedMs: number;
  /** The length of `front(engine)` now. */
  readonly frontSize: number;
  /**
   * Per objective, the best value any point of the front has; NaN when the
   * front is empty. The values usually come from different points: no genome
   * need reach `ideal`.
   */
  readonly ideal: readonly number[];
  /**
   * The violation shared by the whole front: 0 once anything feasible exists,
   * NaN when the front is empty.
   */
  readonly violation: number;
}

/** An `Outcome` without genomes (what `Progress.frontReporter` reads). */
export interface OutcomeSummary {
  /** `generations`, `evaluations`, `time`, `hook` or `aborted`. */
  readonly stopReason: StopReason;
  readonly generation: number;
  readonly evaluations: number;
  readonly elapsedMs: number;
  /** Replay handle: the same config with this seed reproduces the run. */
  readonly seed: bigint;
  /** As in `Step`. */
  readonly frontSize: number;
  /** As in `Step`: no genome need reach it. */
  readonly ideal: readonly number[];
  /** As in `Step`. */
  readonly violation: number;
}

/** How a `run`/`runAsync` call ended. */
export interface Outcome<G> extends OutcomeSummary {
  /** `front(engine)` at the end of the run. */
  readonly front: readonly Point<G>[];
}

/** What a `run`/`runAsync` call starts from, passed to `RunHooks.onStart`. */
export interface RunStart {
  /** The stop list of this call. */
  readonly until: readonly Budget[];
  readonly seed: bigint;
  readonly sense: readonly GA.Sense[];
  readonly populationSize: number;
  /** Engine counters before this call (non-zero when resuming an engine). */
  readonly generation: number;
  readonly evaluations: number;
  readonly elapsedMs: number;
}

/**
 * Observers of one `run`/`runAsync` call, called as `GA.RunHooks` are:
 * `onStart` once, `onStep` after every tell (returning `"stop"` stops with
 * reason `"hook"`), then exactly one of `onEnd` or `onError`.
 */
export interface RunHooks<G> {
  readonly onStart?: ((start: RunStart) => void) | undefined;
  readonly onStep?: ((step: Step) => void | "stop") | undefined;
  readonly onEnd?: ((outcome: Outcome<G>) => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** Hooks plus an abort signal, honoured as `GA.RunOptions.signal` is. */
export interface RunOptions<G> extends RunHooks<G> {
  readonly signal?: AbortSignal | undefined;
}

/**
 * Objective storage. The GA's `raw` value of a row is a handle: >= 0 names a
 * row of `objectives` (committed), < 0 names slot `-raw - 1` of `pending`.
 * Objectives are stored canonical (lower is better).
 */
interface Table {
  readonly m: number;
  readonly maximize: Int32Array;
  readonly worst: boolean;
  /** One slot of m values per batch position, as `fitness` returned them. */
  readonly pending: Float64Array;
  /** The next slot a sync `fitness` call fills. */
  cursor: number;
  objectives: Float64Array;
  staged: Float64Array;
  /** Front index per row of `objectives`. */
  front: Float64Array;
  stagedFront: Float64Array;
  readonly workspace: Workspace;
}

/** Set once the config is valid; the GA calls nothing that reads it before. */
interface Late {
  table: Table | undefined;
}

/** Internal layout behind `Nsga2<G, K>`. */
interface State<G, K extends GA.Kind> {
  readonly ga: GA.Ga<G, K>;
  readonly kind: GA.Kind;
  readonly rep: Representation<G>;
  readonly sense: readonly GA.Sense[];
  readonly table: Table;
  /** A run or runAsync owns the engine. */
  running: boolean;
}

function handle<G, K extends GA.Kind>(st: State<G, K>): Nsga2<G, K> {
  return st as unknown as Nsga2<G, K>; // cast-ok: Nsga2<G, K> is the opaque view of State<G, K> (single construction site)
}

function stateOf<G, K extends GA.Kind>(engine: Nsga2<G, K>): State<G, K> {
  return engine as unknown as State<G, K>; // cast-ok: every Nsga2 comes from `handle`
}

// ---------------------------------------------------------------------------
// Objectives
// ---------------------------------------------------------------------------

/**
 * Copies the objectives of batch position `i` and returns what the GA stores
 * as that genome's fitness: the handle, or under `nonFinite: "error"` the
 * offending value, so the GA reports it.
 */
function encode(t: Table, i: number, list: readonly number[]): number {
  const m = t.m;
  if (list === undefined || list.length !== m) {
    const got = list === undefined ? "undefined" : String(list.length);
    throw new RangeError(`NSGA2: fitness must return ${m} numbers, got ${got}`);
  }
  const pending = t.pending;
  for (let j = 0; j < m; j++) {
    const x = list[j]!;
    if (!t.worst && !Number.isFinite(x)) return x;
    pending[i * m + j] = x;
  }
  return -i - 1;
}

/**
 * `GA.Strategy.rerank`: gathers every row's objectives into the staged table,
 * marks invalid rows and ranks. Writes no committed buffer, so a failed tell
 * leaves `front` as it was and the retry repeats this exactly.
 */
function rerank(
  t: Table,
  raw: Float64Array,
  viol: Float64Array,
  score: Float64Array,
  rows: number,
): void {
  const m = t.m;
  const next = t.staged;
  const committed = t.objectives;
  const pending = t.pending;
  for (let r = 0; r < rows; r++) {
    const id = raw[r]!;
    const at = r * m;
    if (id >= 0) {
      const from = id * m;
      for (let j = 0; j < m; j++) next[at + j] = committed[from + j]!;
    } else {
      const from = (-id - 1) * m;
      let valid = true;
      for (let j = 0; j < m; j++) if (!Number.isFinite(pending[from + j]!)) valid = false;
      for (let j = 0; j < m; j++) {
        const x = pending[from + j]!;
        next[at + j] = !valid ? Infinity : t.maximize[j] === 1 ? -x : x;
      }
    }
    // An invalid row goes behind every valid one, whatever its violation. A
    // committed row already holds Infinity here, so this changes nothing.
    if (next[at] === Infinity) viol[r] = Infinity;
  }
  rank(t.workspace, next, m, viol, rows, t.stagedFront, score);
}

/** `GA.Strategy.update`: the staged ranking becomes the committed one; handles become row numbers. */
function commit(t: Table, raw: Float64Array, rows: number): void {
  const objectives = t.staged;
  t.staged = t.objectives;
  t.objectives = objectives;
  const front = t.stagedFront;
  t.stagedFront = t.front;
  t.front = front;
  for (let r = 0; r < rows; r++) raw[r] = r;
  t.cursor = 0;
}

function table(sense: readonly GA.Sense[], worst: boolean, size: number): Table {
  const m = sense.length;
  const maximize: Int32Array = new Int32Array(m);
  for (let j = 0; j < m; j++) maximize[j] = sense[j] === "maximize" ? 1 : 0;
  const rows = 2 * size;
  const t: Table = {
    m,
    maximize,
    worst,
    pending: new Float64Array(size * m),
    cursor: 0,
    objectives: new Float64Array(rows * m),
    staged: new Float64Array(rows * m),
    front: new Float64Array(rows),
    stagedFront: new Float64Array(rows),
    workspace: workspace(rows),
  };
  // Double-write the mutable fields so V8 tracks them as mutable (house pattern).
  t.cursor = 0;
  t.objectives = new Float64Array(rows * m);
  t.front = new Float64Array(rows);
  return t;
}

// ---------------------------------------------------------------------------
// make
// ---------------------------------------------------------------------------

/**
 * A sync engine for `run`. Validates `config` (the first error is returned;
 * `sense` needs 2 or more entries, a missing `fitness` is code `missing`) and
 * builds generation 0 as `GA.make` does. Defaults: crossoverRate 0.9,
 * mutationRate 1, nonFinite "error". Allocates 2N genomes and O(M N) buffers.
 * Throws whatever `create`, `clone` or `validate` throws.
 */
export function make<G>(config: SyncConfig<G>): Result<Nsga2<G, "sync">, ConfigError> {
  return build(config, "sync", config.fitness, config.evaluate);
}

/** An async engine for `runAsync`: `config.evaluate` scores each batch. Otherwise as `make`. */
export function makeAsync<G>(config: AsyncConfig<G>): Result<Nsga2<G, "async">, ConfigError> {
  return build(config, "async", config.fitness, config.evaluate);
}

/** A manual engine you drive with `ask`/`tell`. Otherwise as `make`. */
export function makeManual<G>(config: ManualConfig<G>): Result<Nsga2<G, "manual">, ConfigError> {
  return build(config, "manual", config.fitness, config.evaluate);
}

/** `make` + `Result.orThrow`: throws `RangeError(message, { cause: ConfigError })`. */
export function makeExn<G>(config: SyncConfig<G>): Nsga2<G, "sync"> {
  return orThrow(make(config));
}

/** `makeAsync` + `Result.orThrow`. */
export function makeAsyncExn<G>(config: AsyncConfig<G>): Nsga2<G, "async"> {
  return orThrow(makeAsync(config));
}

/** `makeManual` + `Result.orThrow`. */
export function makeManualExn<G>(config: ManualConfig<G>): Nsga2<G, "manual"> {
  return orThrow(makeManual(config));
}

function senseProblem(sense: readonly GA.Sense[]): ConfigError | undefined {
  const s: unknown = sense;
  if (s === undefined)
    return configError("missing", "sense", `sense is required: one entry per objective`);
  if (!Array.isArray(s)) {
    return configError(
      "invalid-type",
      "sense",
      `sense must list "maximize" or "minimize" per objective, got ${show(s)} (one objective: use GA)`,
    );
  }
  if (sense.length < 2) {
    return configError(
      "out-of-range",
      "sense",
      `sense must list at least 2 objectives, got ${sense.length} (one objective: use GA)`,
    );
  }
  for (let j = 0; j < sense.length; j++) {
    const x = sense[j];
    if (x !== "maximize" && x !== "minimize") {
      const path = `sense[${j}]`;
      return configError(
        "invalid-choice",
        path,
        `${path} must be "maximize" or "minimize", got ${String(x)}`,
      );
    }
  }
  return undefined;
}

/** `invalid-type` unless `f` is undefined or a function: the wrappers below would hide it from the GA. */
function functionProblem(f: unknown, path: string): ConfigError | undefined {
  if (f === undefined || typeof f === "function") return undefined;
  return configError("invalid-type", path, `${path} must be a function, got ${typeof f}`);
}

/** The scalar fitness the GA sees. */
function scalar<G>(late: Late, fitness: (genome: G) => readonly number[]): (genome: G) => number {
  return (genome: G): number => {
    const t = late.table!;
    const i = t.cursor;
    t.cursor = i + 1;
    return encode(t, i, fitness(genome));
  };
}

/** The `GA.BatchEvaluator` over a vector one. */
function batched<G>(late: Late, evaluate: BatchEvaluator<G>): GA.BatchEvaluator<G> {
  return async (batch: readonly G[], out: Float64Array, signal: AbortSignal): Promise<void> => {
    // After an abort the engine discards the batch and swallows what is thrown
    // here, so a cut-short evaluator needs no check of its own.
    const lists = await evaluate(batch, signal);
    if (lists.length !== batch.length) {
      throw new RangeError(
        `NSGA2: evaluate must return one list per genome, got ${lists.length} for ${batch.length}`,
      );
    }
    const t = late.table!;
    for (let i = 0; i < lists.length; i++) out[i] = encode(t, i, lists[i]!);
  };
}

function build<G, K extends GA.Kind>(
  config: BaseConfig<G>,
  kind: K,
  fitness: ((genome: G) => readonly number[]) | undefined,
  evaluate: BatchEvaluator<G> | undefined,
): Result<Nsga2<G, K>, ConfigError> {
  const problem =
    senseProblem(config.sense) ??
    functionProblem(fitness, "fitness") ??
    functionProblem(evaluate, "evaluate");
  if (problem !== undefined) return err(problem);
  const late: Late = { table: undefined };
  const inner: GA.AnyConfig<G> = {
    representation: config.representation,
    sense: "minimize",
    populationSize: config.populationSize,
    replacement: "plus",
    violation: config.violation,
    seed: config.seed,
    crossoverRate: config.crossoverRate,
    mutationRate: config.mutationRate,
    nonFinite: config.nonFinite,
    initial: config.initial,
    clock: config.clock,
    fitness: fitness === undefined ? undefined : scalar(late, fitness),
    evaluate: evaluate === undefined ? undefined : batched(late, evaluate),
  };
  const strategy: GA.Strategy<G> = {
    rerank: (raw: Float64Array, viol: Float64Array, score: Float64Array, rows: number): void => {
      rerank(late.table!, raw, viol, score, rows);
    },
    update: (
      _order: Int32Array,
      raw: Float64Array,
      _viol: Float64Array,
      _score: Float64Array,
      rows: number,
    ): void => {
      commit(late.table!, raw, rows);
    },
  };
  const made = GA.withStrategy(inner, kind, strategy);
  if (!made[0]) {
    const e = made[1];
    if (e.code !== "missing" || e.path !== "evaluate") return err(e);
    return err(
      configError(
        "missing",
        "evaluate",
        "evaluate is required by makeAsync (e.g. Async.limitMany(fitness, 8))",
      ),
    );
  }
  const sense = config.sense.slice();
  const t = table(sense, config.nonFinite === "worst", config.populationSize);
  late.table = t;
  const st: State<G, K> = {
    ga: made[1],
    kind,
    rep: config.representation,
    sense,
    table: t,
    running: false,
  };
  st.running = false;
  return ok(handle(st));
}

// ---------------------------------------------------------------------------
// The front
// ---------------------------------------------------------------------------

/** Lexicographic order of two committed rows: -1, 0 or 1. */
function byObjectives(t: Table, a: number, b: number): number {
  const m = t.m;
  const objectives = t.objectives;
  for (let j = 0; j < m; j++) {
    const x = objectives[a * m + j]!;
    const y = objectives[b * m + j]!;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

/**
 * The valid members of front 0, one per distinct fitness vector, sorted by
 * objective 0 best first, then 1, ... Each record's `fitness` is its row of
 * the table and its genome is engine-owned.
 */
function frontRows<G, K extends GA.Kind>(st: State<G, K>): GA.Scored<G>[] {
  const t = st.table;
  const all = GA.population(st.ga);
  const members: GA.Scored<G>[] = [];
  for (let i = 0; i < all.length; i++) {
    const p = all[i]!;
    const row = p.fitness;
    if (t.front[row] === 0 && t.objectives[row * t.m]! < Infinity) members.push(p);
  }
  members.sort((a: GA.Scored<G>, b: GA.Scored<G>): number => {
    const c = byObjectives(t, a.fitness, b.fitness);
    return c !== 0 ? c : a.fitness - b.fitness;
  });
  const distinct: GA.Scored<G>[] = [];
  for (let i = 0; i < members.length; i++) {
    const p = members[i]!;
    if (i === 0 || byObjectives(t, members[i - 1]!.fitness, p.fitness) !== 0) distinct.push(p);
  }
  return distinct;
}

// Built through a factory: an object literal pushed in a loop has no scriptc lowering from the installed .js.
function point<G>(genome: G, fitness: readonly number[], violation: number): Point<G> {
  return { genome, fitness, violation };
}

/** The caller's points for `rows`: one `clone` and one fitness list each. */
function points<G, K extends GA.Kind>(st: State<G, K>, rows: GA.Scored<G>[]): Point<G>[] {
  const t = st.table;
  const m = t.m;
  const out: Point<G>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i]!;
    const fitness: number[] = [];
    for (let j = 0; j < m; j++) {
      const x = t.objectives[p.fitness * m + j]!;
      fitness.push(t.maximize[j] === 1 ? -x : x);
    }
    out.push(point(st.rep.clone(p.genome, undefined), fitness, p.violation));
  }
  return out;
}

/** Per objective the best value among `rows`, in the user's sense; NaN without rows. */
function idealOf<G>(t: Table, rows: GA.Scored<G>[]): number[] {
  const m = t.m;
  const out: number[] = [];
  for (let j = 0; j < m; j++) {
    let low = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const x = t.objectives[rows[i]!.fitness * m + j]!;
      if (x < low) low = x;
    }
    out.push(rows.length === 0 ? NaN : t.maximize[j] === 1 ? -low : low);
  }
  return out;
}

function stepOf<G, K extends GA.Kind>(
  st: State<G, K>,
  generation: number,
  evaluations: number,
  elapsedMs: number,
): Step {
  const rows = frontRows(st);
  return {
    generation,
    evaluations,
    elapsedMs,
    frontSize: rows.length,
    ideal: idealOf(st.table, rows),
    violation: rows.length === 0 ? NaN : rows[0]!.violation,
  };
}

function outcomeOf<G, K extends GA.Kind>(st: State<G, K>, o: GA.Outcome<G>): Outcome<G> {
  const rows = frontRows(st);
  return {
    front: points(st, rows),
    stopReason: o.stopReason,
    generation: o.generation,
    evaluations: o.evaluations,
    elapsedMs: o.elapsedMs,
    seed: o.seed,
    frontSize: rows.length,
    ideal: idealOf(st.table, rows),
    violation: rows.length === 0 ? NaN : rows[0]!.violation,
  };
}

/**
 * The non-dominated set of the current population: one point per distinct
 * fitness vector, sorted by objective 0 best first (then 1, ...), each genome
 * cloned for the caller. With no feasible genome it holds the least-violating
 * ones (`violation` > 0). Invalid genomes never appear, so it can be empty; it
 * is empty before the first tell. O(N log N), one clone per point.
 */
export function front<G>(engine: Nsga2<G>): readonly Point<G>[] {
  const st = stateOf(engine);
  return points(st, frontRows(st));
}

// ---------------------------------------------------------------------------
// ask / tell
// ---------------------------------------------------------------------------

/** The batch to score, as `GA.ask`: engine-owned and the same array until `tell`. */
export function ask<G>(engine: Nsga2<G>): readonly G[] {
  return GA.ask(stateOf(engine).ga);
}

/**
 * Reports one objective list per genome of the batch `ask` returned (and
 * optionally each violation; default `config.violation`). The values are
 * copied. Err leaves the state unchanged, with the codes of `GA.tell`:
 * `index` is the genome's, and `length-mismatch` has `value` = the number of
 * lists (or violations) received. A list of the wrong length throws
 * `RangeError`. O(M N^2); allocates the Step and the front's bookkeeping.
 */
export function tell<G>(
  engine: Nsga2<G>,
  fitness: readonly (readonly number[])[],
  violation?: readonly number[] | undefined,
): Result<Step, GA.TellError> {
  const st = stateOf(engine);
  // Before anything is copied: the running driver owns the pending slots too.
  if (st.running) return err({ code: "busy", index: -1, value: 0 });
  const values: Float64Array = new Float64Array(fitness.length);
  if (fitness.length === GA.fitnessBuffer(st.ga).length) {
    for (let i = 0; i < fitness.length; i++) values[i] = encode(st.table, i, fitness[i]!);
  }
  const given: Float64Array | undefined =
    violation === undefined ? undefined : Float64Array.from(violation);
  const told = GA.tell(st.ga, values, given);
  if (!told[0]) return err(told[1]);
  const s = told[1];
  return ok(stepOf(st, s.generation, s.evaluations, s.elapsedMs));
}

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------

/** The checks `run`/`runAsync` make before touching the engine. */
function checkRun<G, K extends GA.Kind>(
  st: State<G, K>,
  until: readonly Budget[],
  fn: string,
  need: GA.Kind,
): void {
  if (until.length === 0) {
    throw new RangeError(
      `NSGA2.${fn}: until must list at least one Stop (an empty list never stops)`,
    );
  }
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    const problem = stopProblem(s);
    if (problem !== undefined) throw new RangeError(`NSGA2.${fn}: until[${i}] ${problem}`);
    const kind: string = s.kind;
    if (kind === "target" || kind === "stagnation") {
      throw new RangeError(
        `NSGA2.${fn}: until[${i}] ${kind} follows a single best: use generations, evaluations or time`,
      );
    }
  }
  if (st.kind !== need) {
    const use = st.kind === "async" ? "runAsync" : st.kind === "sync" ? "run" : "ask/tell";
    throw new TypeError(`NSGA2.${fn}: needs a ${need} engine, got a ${st.kind} engine: use ${use}`);
  }
  if (st.running) {
    throw new RangeError(
      `NSGA2.${fn}: the engine is busy: another run or runAsync owns it until it settles`,
      { cause: { code: "busy" } },
    );
  }
}

/** The inner run's options: the caller's hooks, over NSGA-II records. */
function observed<G, K extends GA.Kind>(
  st: State<G, K>,
  until: readonly Budget[],
  options: RunOptions<G> | undefined,
  held: Outcome<G>[],
): GA.RunOptions<G> {
  const signal = options === undefined ? undefined : options.signal;
  const onStart = options === undefined ? undefined : options.onStart;
  const onStep = options === undefined ? undefined : options.onStep;
  const onEnd = options === undefined ? undefined : options.onEnd;
  const onError = options === undefined ? undefined : options.onError;
  return {
    signal,
    onStart:
      onStart === undefined
        ? undefined
        : (s: GA.RunStart): void => {
            onStart({
              until,
              seed: s.seed,
              sense: st.sense.slice(),
              populationSize: s.populationSize,
              generation: s.generation,
              evaluations: s.evaluations,
              elapsedMs: s.elapsedMs,
            });
          },
    onStep:
      onStep === undefined
        ? undefined
        : (s: GA.Step<G>): void | "stop" =>
            onStep(stepOf(st, s.generation, s.evaluations, s.elapsedMs)),
    onError,
    // The GA calls this once, after releasing the engine: the front is read
    // before anything else can run, and `onEnd` gets the object returned.
    onEnd: (o: GA.Outcome<G>): void => {
      st.running = false;
      let out: Outcome<G>;
      try {
        out = outcomeOf(st, o); // clones the front's genomes: user code
      } catch (e) {
        if (onError !== undefined) onError(e);
        throw e;
      }
      held.push(out);
      if (onEnd !== undefined) onEnd(out);
    },
  };
}

/**
 * Runs ask → fitness → tell on a sync engine until a `Budget` in `until`
 * fires, `onStep` returns `"stop"` or `options.signal` aborts; stops, resume,
 * abort, hooks and errors behave as in `GA.run`. Returns the front. Throws
 * `RangeError` for an empty `until`, an invalid or single-best stop in it, or
 * a busy engine. A `Step` is built (O(N log N)) only when `onStep` is given.
 */
export function run<G>(
  engine: Nsga2<G, "sync">,
  until: readonly Budget[],
  options?: RunOptions<G> | undefined,
): Outcome<G> {
  const st = stateOf<G, "sync">(engine);
  checkRun(st, until, "run", "sync");
  // A list, not a nullable field: scriptc infers run's type from the installed .js.
  const held: Outcome<G>[] = [];
  st.running = true;
  st.table.cursor = 0; // a run that threw mid-batch left it part-way
  try {
    GA.run(st.ga, until, observed(st, until, options, held));
  } catch (e) {
    if (held.length === 0) st.running = false;
    throw e;
  }
  return held[0]!;
}

/** `run` on an async engine, as `GA.runAsync`: `config.evaluate` scores each batch. */
export async function runAsync<G>(
  engine: Nsga2<G, "async">,
  until: readonly Budget[],
  options?: RunOptions<G> | undefined,
): Promise<Outcome<G>> {
  const st = stateOf<G, "async">(engine);
  checkRun(st, until, "runAsync", "async");
  // A list, not a nullable field: scriptc infers run's type from the installed .js.
  const held: Outcome<G>[] = [];
  st.running = true;
  try {
    await GA.runAsync(st.ga, until, observed(st, until, options, held));
  } catch (e) {
    if (held.length === 0) st.running = false;
    throw e;
  }
  return held[0]!;
}

/** An `onStep` result that stops the run (as in the GA; `typeof` first for scriptc). */
function stops(r: void | "stop"): boolean {
  return typeof r === "string" && r === "stop";
}

/**
 * Combines hook sets, as `GA.hooks` does: each combined hook calls those of
 * every set that has one, in argument order; `onStep` returns `"stop"` when
 * any did. A throw skips the later sets. Allocates one record of four closures.
 */
export function hooks<G>(...sets: readonly RunHooks<G>[]): RunHooks<G> {
  return {
    onStart: (start: RunStart): void => {
      for (let i = 0; i < sets.length; i++) {
        const f = sets[i]!.onStart;
        if (f !== undefined) f(start);
      }
    },
    onStep: (step: Step): void | "stop" => {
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

// ---------------------------------------------------------------------------
// Inspection
// ---------------------------------------------------------------------------

/** The seed this engine draws from (the replay handle). */
export function seed<G>(engine: Nsga2<G>): bigint {
  return GA.seed(stateOf(engine).ga);
}

/** Breeding generations told so far (0 after the initial population). */
export function generation<G>(engine: Nsga2<G>): number {
  return GA.generation(stateOf(engine).ga);
}
