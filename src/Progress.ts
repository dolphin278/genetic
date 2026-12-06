/**
 * Progress — a live report of a running search: round, scorings, best so far, stall, speed, ETA, stop reason.
 *
 * When to use: a run takes longer than a glance. Pass `Progress.reporter()`
 * as the hooks of `GA.run` or `GA.runAsync`; it writes human-readable lines
 * to stderr in a terminal and JSON Lines otherwise, so stdout stays yours.
 *
 * Internal design: one state record behind four closures (`onStart`,
 * `onStep`, `onEnd`, `onError`). `onStep` updates counters and an 11-slot
 * ring of the best-ever fitness, and formats a line only when the throttle
 * lets one through (every `every` rounds, else once per engine-clock second),
 * so a quiet step allocates nothing. Numbers print with `String(x)` and
 * IEEE-exact arithmetic only, so a line is the same on every runtime.
 *
 * Design tradeoffs: time fields come from the engine clock (`Config.clock`),
 * so an injected clock gives deterministic speed and ETA; `timing: false`
 * drops them for byte-stable logs. ETA counts only round, scoring and time
 * budgets; a scoring budget ends at the last whole round within it
 * (`Stop.evaluations`), which is where 100% points. No in-place redraw: a line too wide for the terminal drops parts
 * instead. Best-effort: after an EPIPE the default writer goes quiet instead
 * of crashing the program.
 *
 * Prior art: tqdm, DEAP `Logbook`, pymoo `Display`, cargo progress lines.
 *
 * @example
 * ```ts
 * import * as GA from "genetic/GA";
 * import * as BitString from "genetic/BitString";
 * import * as Progress from "genetic/Progress";
 * import * as Stop from "genetic/Stop";
 * const ga = GA.makeExn({
 *   representation: BitString.makeExn({ length: 64 }),
 *   fitness: (bits) => BitString.count(bits),
 *   sense: "maximize",
 *   populationSize: 50,
 *   seed: 7n,
 * });
 * const out = GA.run(ga, [Stop.target(64), Stop.generations(500)], Progress.reporter());
 * console.log(out.stopReason);
 * ```
 */

import type { OutcomeSummary, RunStart, StepSummary } from "./GA.ts";
import type { Stop, StopReason } from "./Stop.ts";
import { unreachable } from "./internal/Unreachable.ts";

/** `auto` (default): `text` when writing to stderr and stderr is a terminal, else `jsonl`. */
export type Format = "auto" | "text" | "jsonl";

/** Reporter options; every field is optional. */
export interface Options {
  /** Default `"auto"`. */
  readonly format?: Format | undefined;
  /** Receives whole lines, each ending in `"\n"`. Default: `process.stderr.write`. */
  readonly write?: ((chunk: string) => void) | undefined;
  /**
   * Report every `every` rounds (integer >= 1). Default: at most one line per
   * second of engine clock with `timing`, else only the start and end lines.
   */
  readonly every?: number | undefined;
  /** Include elapsed time, scorings per second and ETA. Default true. */
  readonly timing?: boolean | undefined;
  /** Stops to forecast against when `onStart` is not called (e.g. with `GA.steps`). */
  readonly until?: readonly Stop[] | undefined;
  /**
   * Fit text step lines in this many columns (integer >= 1) by dropping
   * their least useful parts. Default: the terminal width when writing text
   * to a terminal stderr, else no limit.
   */
  readonly width?: number | undefined;
}

/** The hooks `reporter` returns; assignable to `GA.RunHooks<G>` for every G. */
export interface Reporter {
  readonly onStart: (start: RunStart) => void;
  readonly onStep: (step: StepSummary) => void;
  readonly onEnd: (outcome: OutcomeSummary) => void;
  readonly onError: (error: unknown) => void;
}

/** Rounds the recent-gain figure looks back over. */
const WINDOW = 10;
/** Time-throttled reports: at most one per this many engine-clock ms. */
const INTERVAL_MS = 1000;

interface State {
  readonly write: (chunk: string) => void;
  readonly text: boolean;
  readonly every: number;
  readonly timing: boolean;
  /** Text step lines are trimmed to this many columns (Infinity = no limit). */
  readonly width: number;
  until: readonly Stop[];
  /** Counters and budget fraction when the call started (ETA and speed baselines). */
  gen0: number;
  evals0: number;
  ms0: number;
  frac0: number;
  /** Last finished round when the call started (-1 = none), for recomputing frac0. */
  finished0: number;
  /** Scorings per round after generation 0, from consecutive steps; 0 = not seen yet. */
  batch: number;
  /** Generation whose step set a new best-ever; -1 = not seen in this call. */
  improvedAt: number;
  steps: number;
  /** Seed from `onStart` ("" without one) and counters of the last step seen, for the error line. */
  seed: string;
  /** -1 = no step seen in this call. */
  lastEvals: number;
  lastGen: number;
  lastStepMs: number;
  /** Generation and engine-clock ms of the last reported step (throttle). */
  reportedGen: number;
  lastMs: number;
  /** Best-ever fitness and violation of the last WINDOW + 1 steps (ring). */
  readonly ringFit: Float64Array;
  readonly ringViol: Float64Array;
}

/**
 * Returns the four hooks `{ onStart, onStep, onEnd, onError }` that report a
 * run: pass it as `GA.run(ga, until, Progress.reporter())`, or combine it
 * with your own hooks through `GA.hooks`. One reporter serves one call at
 * a time; `onStart` resets it, so it can follow a resumed engine. Throws
 * `RangeError` for a bad `format` or `every`, `TypeError` for a non-function
 * `write`. Cost per step without output: a few comparisons, no allocation;
 * a reported line allocates its string.
 */
export function reporter(options?: Options | undefined): Reporter {
  const format = options?.format ?? "auto";
  if (format !== "auto" && format !== "text" && format !== "jsonl") {
    throw new RangeError(
      `Progress.reporter: format must be "auto", "text" or "jsonl", got ${String(format)}`,
    );
  }
  const writeIn = options?.write;
  const writeType: unknown = writeIn;
  if (writeType !== undefined && typeof writeType !== "function") {
    throw new TypeError(`Progress.reporter: write must be a function, got ${typeof writeType}`);
  }
  const every = options?.every ?? 0;
  if (options?.every !== undefined && (!Number.isSafeInteger(every) || every < 1)) {
    throw new RangeError(`Progress.reporter: every must be an integer >= 1, got ${String(every)}`);
  }
  const width = options?.width;
  if (width !== undefined && (!Number.isSafeInteger(width) || width < 1)) {
    throw new RangeError(`Progress.reporter: width must be an integer >= 1, got ${String(width)}`);
  }
  const tty = writeIn === undefined && stderrIsTty();
  const text = format === "text" || (format === "auto" && tty);
  const st: State = {
    write: writeIn ?? writeStderr,
    text,
    every,
    timing: options?.timing ?? true,
    width: width ?? (tty ? stderrColumns() : Infinity),
    until: options?.until ?? [],
    gen0: 0,
    evals0: 0,
    ms0: 0,
    frac0: 0,
    finished0: -1,
    batch: 0,
    improvedAt: -1,
    steps: 0,
    seed: "",
    lastEvals: -1,
    lastGen: 0,
    lastStepMs: 0,
    reportedGen: 0,
    lastMs: 0,
    ringFit: new Float64Array(WINDOW + 1),
    ringViol: new Float64Array(WINDOW + 1),
  };
  return {
    onStart: (start: RunStart): void => {
      begin(st, start);
    },
    onStep: (step: StepSummary): void => {
      advance(st, step);
    },
    onEnd: (outcome: OutcomeSummary): void => {
      finish(st, outcome);
    },
    onError: (error: unknown): void => {
      failed(st, error);
    },
  };
}

/** Set once stderr reports an error (EPIPE when the reader went away): later lines are dropped. */
let stderrBroken = false;
let stderrWatched = false;

function writeStderr(chunk: string): void {
  const err = process.stderr;
  if (!stderrWatched) {
    stderrWatched = true;
    // Without a listener, an async EPIPE is an uncaught 'error' event that kills the process.
    err.on("error", () => {
      stderrBroken = true;
    });
  }
  if (!stderrBroken) err.write(chunk);
}

function stderrIsTty(): boolean {
  return process.stderr.isTTY === true;
}

function stderrColumns(): number {
  const c = process.stderr.columns;
  return typeof c === "number" && c >= 1 ? c : Infinity;
}

function begin(st: State, start: RunStart): void {
  st.until = start.until;
  st.gen0 = start.generation;
  st.evals0 = start.evaluations;
  st.ms0 = start.elapsedMs;
  st.improvedAt = -1;
  st.steps = 0;
  st.lastEvals = -1;
  st.seed = String(start.seed);
  st.lastStepMs = start.elapsedMs;
  st.batch = 0;
  st.write(st.text ? startText(start) : startJson(st, start));
  // A fresh engine has finished no round (generation 0, no scorings yet).
  st.finished0 = start.evaluations === 0 ? -1 : start.generation;
  st.frac0 = budgetFraction(st, st.finished0, start.evaluations, start.elapsedMs);
}

function advance(st: State, step: StepSummary): void {
  if (step.improved) st.improvedAt = step.generation;
  const slot = st.steps % (WINDOW + 1);
  st.ringFit[slot] = step.bestEver.fitness;
  st.ringViol[slot] = step.bestEver.violation;
  const first = st.steps === 0;
  // Every round after generation 0 scores the same count (N - elitism, or N
  // under plus); a scoring budget ends at the last whole round within it.
  // Measured between consecutive rounds only (a fresh call's first step is
  // generation 0, and a reporter without onStart has no baseline).
  const prevEvals = first ? st.evals0 : st.lastEvals;
  const prevGen = first ? st.gen0 : st.lastGen;
  if (step.generation > 0 && step.generation === prevGen + 1 && prevEvals > 0) {
    const batch = step.evaluations - prevEvals;
    if (batch > 0 && batch !== st.batch) {
      st.batch = batch;
      st.frac0 = budgetFraction(st, st.finished0, st.evals0, st.ms0);
    }
  }
  st.steps += 1;
  st.lastGen = step.generation;
  st.lastEvals = step.evaluations;
  st.lastStepMs = step.elapsedMs;
  let due: boolean;
  if (st.every > 0) due = first || step.generation - st.reportedGen >= st.every;
  else if (st.timing) due = first || step.elapsedMs - st.lastMs >= INTERVAL_MS;
  else due = false;
  if (!due) return;
  st.reportedGen = step.generation;
  st.lastMs = step.elapsedMs;
  st.write(st.text ? stepText(st, step) : stepJson(st, step));
}

function finish(st: State, out: OutcomeSummary): void {
  st.write(st.text ? endText(st, out) : endJson(st, out));
}

function failed(st: State, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  st.write(st.text ? errorText(st, message) : errorJson(st, message));
}

// ---------------------------------------------------------------------------
// Derived figures
// ---------------------------------------------------------------------------

/**
 * Largest fraction used of a round, scoring or (with timing) time budget;
 * NaN when none applies. `gen` is the last finished round, or -1 for none.
 */
function budgetFraction(st: State, gen: number, evals: number, ms: number): number {
  const done = gen + 1;
  let f = NaN;
  const until = st.until;
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    let x: number;
    switch (s.kind) {
      case "generations":
        // Stop.generations(n) runs rounds 0..n: n + 1 of them, `done` finished.
        x = done / (s.n + 1);
        break;
      case "evaluations": {
        // Stop.evaluations never passes n: the run ends at the last whole
        // round within it, so that is where 100% (and the ETA) points.
        const b = st.batch;
        const reach =
          b > 0 && evals > 0 && evals < s.n ? evals + Math.floor((s.n - evals) / b) * b : s.n;
        x = evals / reach;
        break;
      }
      case "time":
        if (!st.timing) continue;
        x = ms / s.ms;
        break;
      case "target":
      case "stagnation":
        continue;
      default:
        return unreachable(s);
    }
    if (!(f >= x)) f = x;
  }
  return f > 1 ? 1 : f;
}

/** Best-ever gain over the last WINDOW steps (absolute: best-ever only moves the good way); NaN when unknown. */
function recentGain(st: State): number {
  if (st.steps <= WINDOW) return NaN;
  const now = (st.steps - 1) % (WINDOW + 1);
  const old = st.steps % (WINDOW + 1);
  if (st.ringViol[now] !== 0 || st.ringViol[old] !== 0) return NaN;
  return Math.abs(st.ringFit[now]! - st.ringFit[old]!);
}

/** Scorings per second of this call; NaN before the clock moves. */
function speed(st: State, evals: number, ms: number): number {
  return ms > st.ms0 ? ((evals - st.evals0) * 1000) / (ms - st.ms0) : NaN;
}

/** Forecast ms left from this call's pace through its budget; NaN when unknown. */
function eta(st: State, frac: number, ms: number): number {
  if (!(frac > st.frac0) || !(ms > st.ms0)) return NaN;
  return ((ms - st.ms0) * (1 - frac)) / (frac - st.frac0);
}

// ---------------------------------------------------------------------------
// Text lines
// ---------------------------------------------------------------------------

function startText(start: RunStart): string {
  let line = `start | seed ${String(start.seed)} | ${group(start.populationSize)} per round | ${start.sense}`;
  if (start.generation > 0) line += ` | resuming at round ${group(start.generation)}`;
  const until = start.until;
  for (let i = 0; i < until.length; i++) {
    line += (i === 0 ? " | stops at: " : ", or ") + stopText(until[i]!);
  }
  return `${line}\n`;
}

function stopText(s: Stop): string {
  switch (s.kind) {
    case "generations":
      return `round ${group(s.n)}`;
    case "evaluations":
      return `${group(s.n)} scored`;
    case "target":
      return `best reaches ${fit(s.fitness)}`;
    case "stagnation":
      return `${group(s.generations)} rounds without gain`;
    case "time":
      return duration(s.ms);
    default:
      return unreachable(s);
  }
}

function roundBudget(st: State): number {
  const until = st.until;
  for (let i = 0; i < until.length; i++) {
    const s = until[i]!;
    if (s.kind === "generations") return s.n;
  }
  return -1;
}

/** Trim levels for a narrow terminal, cumulative; see `stepLine`. */
const TRIM_LEVELS = 6;

function stepText(st: State, step: StepSummary): string {
  let line = stepLine(st, step, 0);
  for (let level = 1; line.length > st.width && level < TRIM_LEVELS; level++) {
    line = stepLine(st, step, level);
  }
  return `${line}\n`;
}

/**
 * One step line without its newline. Each `level` drops one more part, least
 * useful first: 1 the budget percent (when `/N` rounds shows it), 2 the
 * speed, 3 the find round (the "N rounds ago" stays), 4 the recent gain,
 * 5 the scored count and the budget percent. Round, best and time stay.
 */
function stepLine(st: State, step: StepSummary, level: number): string {
  const gen = step.generation;
  const rounds = roundBudget(st);
  let line = `round ${group(gen)}`;
  if (rounds >= 0) line += `/${group(rounds)}`;
  const frac = budgetFraction(st, gen, step.evaluations, step.elapsedMs);
  if (!Number.isNaN(frac) && (level < 1 || (rounds < 0 && level < 5))) {
    line += ` | ${String(Math.floor(frac * 100))}% of budget`;
  }
  if (level < 5) line += ` | ${group(step.evaluations)} scored`;
  line += ` | ${bestText(st, step.bestEver.fitness, step.bestEver.violation, gen, level >= 3)}`;
  const gain = recentGain(st);
  if (!Number.isNaN(gain) && level < 4) {
    line +=
      gain === 0
        ? ` | no gain in last ${String(WINDOW)} rounds`
        : ` | improved by ${fit(gain)} in last ${String(WINDOW)} rounds`;
  }
  if (st.timing) {
    const ms = step.elapsedMs;
    const rate = speed(st, step.evaluations, ms);
    if (!Number.isNaN(rate) && level < 2) line += ` | ${group(Math.round(rate))} scored/s`;
    line += ` | ${duration(ms)}`;
    const left = eta(st, frac, ms);
    if (!Number.isNaN(left)) line += `, ~${duration(left)} left`;
  }
  return line;
}

function bestText(
  st: State,
  fitness: number,
  violation: number,
  gen: number,
  short: boolean,
): string {
  let s = `best ${fit(fitness)}`;
  if (violation > 0) s += ` (breaks rules by ${fit(violation)})`;
  const at = st.improvedAt;
  if (at < 0) return s;
  if (at === gen) return `${s} (found this round)`;
  const ago = gen - at;
  const agoText = `${group(ago)} ${ago === 1 ? "round" : "rounds"} ago`;
  return short ? `${s} (${agoText})` : `${s} (found in round ${group(at)}, ${agoText})`;
}

function endText(st: State, out: OutcomeSummary): string {
  let line = endLine(st, out, 0);
  for (let level = 1; line.length > st.width && level < 4; level++) line = endLine(st, out, level);
  return `${line}\n`;
}

/** The end line; each `level` drops one more part: 1 the speed, 2 the find round, 3 the scored count. */
function endLine(st: State, out: OutcomeSummary, level: number): string {
  const gen = out.generation;
  let line = `stopped: ${reasonText(out.stopReason)} | round ${group(gen)}`;
  if (level < 3) line += ` | ${group(out.evaluations)} scored`;
  line += ` | ${bestText(st, out.best.fitness, out.best.violation, gen, level >= 2)}`;
  if (st.timing) {
    const rate = speed(st, out.evaluations, out.elapsedMs);
    if (!Number.isNaN(rate) && level < 1) line += ` | ${group(Math.round(rate))} scored/s`;
    line += ` | ${duration(out.elapsedMs)}`;
  }
  return `${line} | seed ${String(out.seed)}`;
}

function errorText(st: State, message: string): string {
  let line = `stopped: error (${message})`;
  if (st.lastEvals < 0) {
    line += " before the first round";
  } else {
    const gen = st.lastGen;
    const slot = (st.steps - 1) % (WINDOW + 1);
    line += ` | round ${group(gen)} | ${group(st.lastEvals)} scored | ${bestText(st, st.ringFit[slot]!, st.ringViol[slot]!, gen, false)}`;
  }
  if (st.timing) line += ` | ${duration(st.lastStepMs)}`;
  if (st.seed !== "") line += ` | seed ${st.seed}`;
  return `${line}\n`;
}

function reasonText(r: StopReason): string {
  switch (r) {
    case "generations":
      return "round limit reached";
    case "evaluations":
      return "scoring budget used up";
    case "target":
      return "target reached";
    case "stagnation":
      return "best stopped improving";
    case "time":
      return "time limit reached";
    case "hook":
      return "onStep asked to stop";
    case "aborted":
      return "aborted";
    default:
      return unreachable(r);
  }
}

// ---------------------------------------------------------------------------
// JSON Lines, schema version 1 (hand-built: NaN/Infinity become null, key
// order fixed). Every record starts with "v":1 and a "type": "start",
// "step", then one terminal record: "end" (stopReason is a Stop.StopReason)
// or "error" (the call threw).
// ---------------------------------------------------------------------------

function startJson(st: State, start: RunStart): string {
  let until = "";
  for (let i = 0; i < start.until.length; i++) {
    until += (i === 0 ? "" : ",") + stopJson(start.until[i]!);
  }
  let line = `{"v":1,"type":"start","seed":"${String(start.seed)}","sense":"${start.sense}","populationSize":${num(start.populationSize)},"generation":${num(start.generation)},"evaluations":${num(start.evaluations)},"until":[${until}]`;
  if (st.timing) line += `,"elapsedMs":${num(start.elapsedMs)}`;
  return `${line}}\n`;
}

function stopJson(s: Stop): string {
  switch (s.kind) {
    case "generations":
    case "evaluations":
      return `{"kind":"${s.kind}","n":${num(s.n)}}`;
    case "target":
      return `{"kind":"target","fitness":${num(s.fitness)}}`;
    case "stagnation":
      return `{"kind":"stagnation","generations":${num(s.generations)},"epsilon":${num(s.epsilon)}}`;
    case "time":
      return `{"kind":"time","ms":${num(s.ms)}}`;
    default:
      return unreachable(s);
  }
}

/** Shared fields of step and end records. */
function bestJson(st: State, fitness: number, violation: number, gen: number): string {
  const at = st.improvedAt;
  return `"best":${num(fitness)},"violation":${num(violation)},"improvedAt":${at >= 0 ? num(at) : "null"},"sinceImprovement":${at >= 0 ? num(gen - at) : "null"}`;
}

function stepJson(st: State, step: StepSummary): string {
  const gen = step.generation;
  const frac = budgetFraction(st, gen, step.evaluations, step.elapsedMs);
  let line = `{"v":1,"type":"step","generation":${num(gen)},"evaluations":${num(step.evaluations)},${bestJson(st, step.bestEver.fitness, step.bestEver.violation, gen)},"recentGain":${num(recentGain(st))},"progress":${num(frac)}`;
  if (st.timing) {
    const ms = step.elapsedMs;
    line += `,"elapsedMs":${num(ms)},"evalsPerSec":${num(speed(st, step.evaluations, ms))},"etaMs":${num(Math.round(eta(st, frac, ms)))}`;
  }
  return `${line}}\n`;
}

function errorJson(st: State, message: string): string {
  const seen = st.lastEvals >= 0;
  const slot = (st.steps - 1) % (WINDOW + 1);
  let line = `{"v":1,"type":"error","error":${JSON.stringify(message)}`;
  line += seen
    ? `,"generation":${num(st.lastGen)},"evaluations":${num(st.lastEvals)},${bestJson(st, st.ringFit[slot]!, st.ringViol[slot]!, st.lastGen)}`
    : `,"generation":null,"evaluations":null,"best":null,"violation":null,"improvedAt":null,"sinceImprovement":null`;
  line += st.seed === "" ? `,"seed":null` : `,"seed":"${st.seed}"`;
  if (st.timing) line += `,"elapsedMs":${num(st.lastStepMs)}`;
  return `${line}}\n`;
}

function endJson(st: State, out: OutcomeSummary): string {
  let line = `{"v":1,"type":"end","stopReason":"${out.stopReason}","generation":${num(out.generation)},"evaluations":${num(out.evaluations)},${bestJson(st, out.best.fitness, out.best.violation, out.generation)},"seed":"${String(out.seed)}"`;
  if (st.timing) {
    line += `,"elapsedMs":${num(out.elapsedMs)},"evalsPerSec":${num(speed(st, out.evaluations, out.elapsedMs))}`;
  }
  return `${line}}\n`;
}

// ---------------------------------------------------------------------------
// Number formatting (String(x) and integer arithmetic only: same on every runtime)
// ---------------------------------------------------------------------------

/** JSON number, or null for NaN/±Infinity. */
function num(x: number): string {
  return Number.isFinite(x) ? String(x) : "null";
}

/**
 * A fitness for people: 4 decimals in [1e-3, 1e15); below 1e-3, 4 significant
 * digits ("0.0003805", "2.5e-13" past 9 zeros); 1e15 and up, `String(x)`.
 */
function fit(x: number): string {
  const a = Math.abs(x);
  if (a >= 1e-3 && a < 1e15) return String(Math.round(x * 1e4) / 1e4);
  if (a === 0 || !(a < 1e-3)) return String(x);
  // Scale into [1, 10) by exact-ish multiplication: same IEEE steps on every runtime.
  let m = a;
  let e = 0;
  while (m < 1) {
    m *= 10;
    e++;
  }
  let digits = Math.round(m * 1000); // 1000..10000
  if (digits === 10_000) {
    digits = 1000;
    e--;
  }
  const sign = x < 0 ? "-" : "";
  const sig = String(digits).replace(/0+$/, "");
  if (e > 9) return `${sign}${sig[0]!}${sig.length > 1 ? `.${sig.slice(1)}` : ""}e-${String(e)}`;
  return `${sign}0.${"0".repeat(e - 1)}${sig}`;
}

/** A non-negative integer with thousands separators: 12100 -> "12,100". */
function group(n: number): string {
  let s = String(n);
  if (n < 1000 || !(n < 1e21)) return s;
  let out = "";
  while (s.length > 3) {
    out = `,${s.slice(s.length - 3)}${out}`;
    s = s.slice(0, s.length - 3);
  }
  return s + out;
}

/** Milliseconds for people: 850ms, 1.5s, 2m05s, 1h02m. */
function duration(ms: number): string {
  const whole = Math.round(ms);
  if (whole < 1000) return `${String(whole)}ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${String(Math.floor(tenths / 10))}.${String(tenths % 10)}s`;
  const totalS = Math.round(ms / 1000);
  if (totalS < 3600) return `${String(Math.floor(totalS / 60))}m${pad2(totalS % 60)}s`;
  const totalM = Math.round(ms / 60_000);
  return `${String(Math.floor(totalM / 60))}h${pad2(totalM % 60)}m`;
}

function pad2(n: number): string {
  return n < 10 ? `0${String(n)}` : String(n);
}
