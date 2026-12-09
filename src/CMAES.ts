/**
 * CMAES — CMA-ES for real-valued vectors, run by the same drivers as a `GA` engine.
 *
 * When to use: continuous black-box problems in a box, up to about 100
 * dimensions, where the variables interact (a curved valley, rotated or badly
 * scaled axes). `make`/`makeAsync`/`makeManual` return an ordinary `GA.Ga`:
 * use `GA.run`, `runAsync`, `steps`, `ask`/`tell`, `Stop` and `Progress`.
 *
 * Internal design: a GA engine whose breeding is replaced by sampling a
 * multivariate normal (`internal/CmaKernel`). The engine ranks (feasibility,
 * then fitness, then index), so `sense`, `violation` and `nonFinite` work as in
 * `GA`. The box is scaled to [0, 1]^d. The search runs on an unbounded
 * coordinate; the candidate you score is its smooth transform into the box
 * (pycma's linear-quadratic one), so every candidate is inside.
 *
 * Design tradeoffs: when the search collapses (largest step below 1e-12 of the
 * box or above 1e12, axis ratio above 1e7, or the whole batch tying for
 * 10 + ceil(30d/populationSize) rounds) the run ends with stopReason
 * `"converged"` and `GA.converged` is true; there is no restart (IPOP/BIPOP
 * are not provided), and later rounds sample the final distribution unchanged.
 * Unequal scales per variable are factored out of the axis ratio; tilted axes
 * with condition about 1e14 can end short. Edits you make to a candidate are
 * not seen by the update. O(d²) memory, O(populationSize·d²) per round plus an
 * O(d³) eigendecomposition (every round up to a couple of hundred dimensions).
 *
 * Prior art: Hansen, "The CMA Evolution Strategy: A Tutorial"
 * (arXiv:1604.00772); pycma.
 *
 * @example
 * ```ts
 * import * as CMAES from "genetic/CMAES";
 * import * as GA from "genetic/GA";
 * import * as Problems from "genetic/Problems";
 * import * as RealVector from "genetic/RealVector";
 * import * as Stop from "genetic/Stop";
 * const box = RealVector.box(10, -5, 5);
 * const es = CMAES.makeExn({ ...box, sense: "minimize", seed: 1n, fitness: Problems.rosenbrock });
 * console.log(GA.run(es, [Stop.target(1e-8), Stop.evaluations(100_000)]).stopReason);
 * ```
 */

import { type BatchEvaluator, type Ga, type Kind, type Sense, withStrategy } from "./GA.ts";
import * as CmaKernel from "./internal/CmaKernel.ts";
import { arrayType, numberType } from "./internal/Check.ts";
import { log } from "./internal/DetMath.ts";
import * as RealVector from "./RealVector.ts";
import { configError, type ConfigError, err, orThrow, type Result } from "./Result.ts";

/** Fields every CMA-ES engine shares; the constructors validate every field. */
export interface BaseConfig {
  /** As in `RealVector`, so `...RealVector.box(d, lo, hi)` works. 1 <= d <= 1000. */
  readonly lower: readonly number[];
  readonly upper: readonly number[];
  /** Required, as in `GA`. */
  readonly sense: Sense;
  /** Candidates per round; integer 4..100000. Default `4 + floor(3 ln d)`. */
  readonly populationSize?: number | undefined;
  /** Initial step as a fraction of each `upper - lower`, in (0, 1]. Default 0.3. */
  readonly sigma?: number | undefined;
  /** Initial mean, inside the bounds. Default: a uniform random point drawn from the seed. */
  readonly start?: readonly number[] | undefined;
  /** As `GA.BaseConfig.violation`: finite and >= 0, 0 = feasible. */
  readonly violation?: ((x: Float64Array) => number) | undefined;
  /** Default `Random.entropySeed()`; always reported in `Outcome.seed`. */
  readonly seed?: bigint | undefined;
  /** As `GA.BaseConfig.nonFinite`. Default `"error"`. */
  readonly nonFinite?: "error" | "worst" | undefined;
  /** Milliseconds; default `performance.now`. */
  readonly clock?: (() => number) | undefined;
}

/** `make`'s config: the engine calls `fitness` once per candidate. */
export interface SyncConfig extends BaseConfig {
  readonly fitness: (x: Float64Array) => number;
  readonly evaluate?: undefined;
}

/** `makeAsync`'s config: `evaluate` scores each batch, e.g. `Async.limit(fitness, 8)`. */
export interface AsyncConfig extends BaseConfig {
  readonly evaluate: BatchEvaluator<Float64Array>;
  readonly fitness?: undefined;
}

/** `makeManual`'s config: you drive the engine with `GA.ask`/`GA.tell`. */
export interface ManualConfig extends BaseConfig {
  readonly fitness?: undefined;
  readonly evaluate?: undefined;
}

/** What the three configs have in common as `build` reads them. */
interface EitherConfig extends BaseConfig {
  readonly fitness?: ((x: Float64Array) => number) | undefined;
  readonly evaluate?: BatchEvaluator<Float64Array> | undefined;
}

const MAX_DIMENSION = 1000;
const MIN_POPULATION = 4;
const MAX_POPULATION = 100_000;

/**
 * A sync engine for `GA.run`/`GA.steps`. Returns the first invalid field as a
 * `ConfigError` (`lower`/`upper`, then `populationSize`, `sigma`, `start`,
 * then the checks of `GA.make`). Allocates O(d² + populationSize·d) numbers
 * and 2·populationSize genomes, and samples generation 0.
 */
export function make(config: SyncConfig): Result<Ga<Float64Array, "sync">, ConfigError> {
  return build(config, "sync");
}

/** An async engine for `GA.runAsync`. Otherwise as `make`. */
export function makeAsync(config: AsyncConfig): Result<Ga<Float64Array, "async">, ConfigError> {
  return build(config, "async");
}

/** A manual engine for `GA.ask`/`GA.tell`; check `GA.converged` after a tell. Otherwise as `make`. */
export function makeManual(config: ManualConfig): Result<Ga<Float64Array, "manual">, ConfigError> {
  return build(config, "manual");
}

/** `make` + `Result.orThrow`: throws `RangeError(message, { cause: ConfigError })`. */
export function makeExn(config: SyncConfig): Ga<Float64Array, "sync"> {
  return orThrow(make(config));
}

/** `makeAsync` + `Result.orThrow`. */
export function makeAsyncExn(config: AsyncConfig): Ga<Float64Array, "async"> {
  return orThrow(makeAsync(config));
}

/** `makeManual` + `Result.orThrow`. */
export function makeManualExn(config: ManualConfig): Ga<Float64Array, "manual"> {
  return orThrow(makeManual(config));
}

function checkPopulation(n: number): ConfigError | undefined {
  const t = numberType(n, "populationSize");
  if (t !== undefined) return t;
  if (!Number.isFinite(n))
    return configError("not-finite", "populationSize", `populationSize must be finite, got ${n}`);
  if (!Number.isInteger(n)) {
    return configError(
      "not-integer",
      "populationSize",
      `populationSize must be an integer, got ${n}`,
    );
  }
  if (n < MIN_POPULATION || n > MAX_POPULATION) {
    return configError(
      "out-of-range",
      "populationSize",
      `populationSize must be in ${MIN_POPULATION}..${MAX_POPULATION}, got ${n}`,
    );
  }
  return undefined;
}

function checkSigma(sigma: number): ConfigError | undefined {
  const t = numberType(sigma, "sigma");
  if (t !== undefined) return t;
  if (!Number.isFinite(sigma))
    return configError("not-finite", "sigma", `sigma must be finite, got ${sigma}`);
  if (!(sigma > 0 && sigma <= 1))
    return configError("out-of-range", "sigma", `sigma must be in (0, 1], got ${sigma}`);
  return undefined;
}

/** Checked element by element before any typed-array copy, which would coerce a string or `true`. */
function checkStart(
  start: readonly number[],
  lower: readonly number[],
  upper: readonly number[],
): ConfigError | undefined {
  const shape = arrayType(start, "start");
  if (shape !== undefined) return shape;
  const d = lower.length;
  if (start.length !== d) {
    return configError(
      "length-mismatch",
      "start",
      `start must have length ${d} (the length of lower), got ${start.length}`,
    );
  }
  for (let i = 0; i < d; i++) {
    const x = start[i]!;
    const path = `start[${i}]`;
    const t = numberType(x, path);
    if (t !== undefined) return t;
    if (!Number.isFinite(x))
      return configError("not-finite", path, `${path} must be finite, got ${x}`);
    if (x < lower[i]! || x > upper[i]!) {
      return configError(
        "out-of-range",
        path,
        `${path} must be in [${lower[i]!}, ${upper[i]!}], got ${x}`,
      );
    }
  }
  return undefined;
}

function build<K extends Kind>(
  config: EitherConfig,
  kind: K,
): Result<Ga<Float64Array, K>, ConfigError> {
  const { lower, upper, start } = config;
  // RealVector owns the bounds rules; the engine uses its clone for the candidates.
  const rep = RealVector.make({ lower, upper });
  if (!rep[0]) return rep;
  const d = lower.length;
  if (d > MAX_DIMENSION) {
    return err(
      configError(
        "out-of-range",
        "lower",
        `lower must have at most ${MAX_DIMENSION} elements, got ${d}`,
      ),
    );
  }
  const lambda = config.populationSize ?? 4 + Math.floor(3 * log(d));
  const sigma = config.sigma ?? 0.3;
  const problem =
    checkPopulation(lambda) ??
    checkSigma(sigma) ??
    (start === undefined ? undefined : checkStart(start, lower, upper));
  if (problem !== undefined) return err(problem);
  const es = CmaKernel.make(lower, upper, lambda, sigma, start);
  return withStrategy(
    {
      representation: rep[1],
      sense: config.sense,
      populationSize: lambda,
      fitness: config.fitness,
      evaluate: config.evaluate,
      violation: config.violation,
      seed: config.seed,
      nonFinite: config.nonFinite,
      clock: config.clock,
    },
    kind,
    {
      sample: (batch, rng) => CmaKernel.sample(es, batch, rng),
      update: (order, _raw, viol, score) => CmaKernel.update(es, order, viol, score),
      converged: () => es.converged,
    },
  );
}
