# Changelog

All notable changes to `genetic`. Versions follow [Semantic Versioning](https://semver.org/).

**Trajectory changes** are listed in their own section. A trajectory change is
any change to what a seeded run computes: the order or number of random draws,
an operator's arithmetic, a selection or replacement rule, a default, or
`internal/DetMath`. It needs at least a minor version bump, and the updated
`examples/*.out` goldens land in the same commit. Users replaying a stored
seed read this section to learn whether their run still reproduces.

## [Unreleased]

Changes since `1.0.0-alpha.0`, from the 1.0 API and engine review.

### Breaking changes

- `GA` has one constructor per evaluation style: `make`/`makeExn` (config
  requires `fitness`) returns `Ga<G, "sync">` for `run`/`steps`;
  `makeAsync`/`makeAsyncExn` (config requires `evaluate`, a `BatchEvaluator`
  such as `Async.limit(...)`) returns `Ga<G, "async">` for `runAsync`;
  `makeManual`/`makeManualExn` (neither) returns `Ga<G, "manual">`.
  `ask`/`fitnessBuffer`/`tell` take any kind. A missing or misspelled
  `fitness`, or the wrong driver for an engine, is a compile error.
- `runAsync(ga, until, options?)` no longer takes the evaluator, and
  `run(ga, until, options?)` takes the same `RunOptions` (hooks plus
  `signal`); `AsyncOptions` is removed. `run` checks the signal between
  generations and stops with reason `"aborted"`.
- `onStep` returns `void | "stop"`; `"stop"` ends the run with reason
  `"hook"` (it was `false`).
- `TellError` is a record `{ code, index, value }` instead of a string.
- `Random.Rng` is opaque.
- `Selection` exports only the scheme type and its four constructors;
  `validate`, `scratch`, `order` and `select` are internal.
- `Problems.knapsackValue(bits, k)`, `knapsackExcess(bits, k)` and
  `tourLength(perm, dist)` take the genome first; `tourLength` lost `n`.
- `package.json` `exports` lists the 12 module subpaths and
  `./package.json`; `genetic/<Module>.js` no longer resolves.
- Progress JSON Lines records start with `"v":1`. A call that throws ends
  with a `{"type":"error",...}` record instead of an `end` record with
  `"stopReason":"error"`, so `stopReason` is always a `Stop.StopReason`.
- TypeScript 5.4 or later (`GA.hooks` uses `NoInfer`).
- `Stop.evaluations(n)` is a budget the run never exceeds: it stops before
  a round whose scoring would pass `n` (a 5,000 budget with `populationSize` 50
  (49 new scorings per round) used to end at 5,048; it now ends at 4,999). Generation 0 always runs, so
  `n` below `populationSize` ends after it. From the second round on, Progress
  counts the budget to the last whole round within it, so its percent and
  ETA reach 100% and 0 where the run stops.

### Added

- CommonJS consumers: every export subpath has a `require` condition with
  CommonJS declarations (`src/<Module>.d.cts`) over the same ES module
  build, and `typesVersions` routes `moduleResolution` `node10` to them.
  TypeScript in a `"type": "commonjs"` project type-checks under `commonjs`,
  `node16` and `nodenext` (TypeScript 5.4 and later). A GA handle made in a
  `.cts` file and used in an `.mts` file is a type error (the opaque brands
  are declared once per format).
- The package ships `examples/` (programs, goldens and their helpers), so
  the docs' example links resolve inside `node_modules/genetic`; Node needs
  them copied out of `node_modules` to run them (docs/examples.md).
- Docs: a real-vector tuning quickstart in the README, noisy scores
  (docs/concepts.md), a Ctrl-C cancellation recipe and why scoring calls
  can exceed `evaluations` after an abort (docs/async.md), Progress's JSON
  Lines when stderr is piped, a `"type": "commonjs"` folder, a weak answer
  after stagnation, pinning a depot in `Permutation`, and the integer
  rounding of `Problems.distanceMatrix`.
- `GA.hooks(...sets)` combines hook sets (for example
  `Progress.reporter()` and your own `onStep`).
- Optional `Representation.validate(genome)`, implemented by the three
  presets; `make` checks `initial` with it (`ConfigError` code
  `invalid-genome` at `initial[i]`). `Permutation`'s `clone` throws
  `RangeError` on a source of the wrong length.
- The drivers validate every `Stop` in `until` when the run starts
  (`RangeError`, as the `Stop` constructors throw).

### Fixed

- A throw in `onStart` now reaches `onError`.
- A resumed run whose generations, evaluations or target stop already holds
  returns at once in `run`, `steps` and `runAsync`, without breeding another
  generation.
- `replacement: "plus"` with `elitism: 0` is accepted.
- `seed` is stored and reported mod 2^64.

### Trajectory changes

- Ties in (violation, score) no longer favour the lower index: plus
  replacement keeps an offspring over an equal parent (a constant-fitness
  plateau no longer freezes the population), tournament keeps its first
  draw, and rank selection gives tied members their average rank weight.
- Permutation `swap`, `insert`, `inversion` and `scramble` draw the second
  position from the other n - 1 positions, so a mutation always changes the
  genome.
- `Stop.evaluations` (above) ends a run up to one round earlier than
  before; `examples/knapsack.out` is regenerated.
- `Random.stream` adds the odd constant `0x9E3779B97F4A7C15` before the
  outer mix, so `stream(s, 0, 0)` no longer equals `make(s)`. Every seeded
  run changes; the `examples/*.out` goldens and story pictures are
  regenerated.

Output unions (`StopReason`, error `code`s, JSON Lines record types) may gain
members in minor releases.

## [1.0.0] — unreleased

A rewrite. The 0.3 API is removed; see [MIGRATION.md](./MIGRATION.md).

### Breaking changes

- `Task`, its options, callbacks and events are removed. The engine is
  `genetic/GA` (`make`/`makeExn`, `run`, `steps`, `ask`/`tell`, `runAsync`).
- An ES module package (CommonJS loads it with `require` on Node.js 22.12
  or later), Node.js 22 or later, no root export: import `genetic/<Module>`.
- `sense` and `populationSize` are required.
- The library no longer writes `score` onto solutions.

### Added

- Modules `GA`, `Async`, `Stop`, `Selection`, `Representation`, `BitString`,
  `RealVector`, `Permutation`, `Problems`, `Random`, `Result`.
- Seeded runs: `seed` config, `Outcome.seed`, per-generation random streams.
- Identical output on Node.js, Bun, `bun build --compile` and scriptc native
  builds, checked against committed golden files.
- Constraint handling (`violation`), elitism, (mu+mu) replacement, stop
  conditions, async fitness with bounded concurrency and `AbortSignal`.
- TypeScript types (TypeScript 5.4 or later), `AGENTS.md`, `llms.txt` and the
  `docs/` guides in the package.
- Module `Progress`: `Progress.reporter()` reports a long run's round,
  evaluations, best so far and when it last improved, recent gain,
  evaluations per second, elapsed time, ETA and stop reason, as text in a
  terminal and JSON Lines otherwise, on stderr. A line too wide for the
  terminal drops its least useful parts (`width` option), a call that throws
  still ends with a `stopped: error` line or an `error` record,
  and a closed stderr (EPIPE) silences the report instead of ending the
  process. `GA.RunHooks` gains optional `onStart(RunStart)`, `onEnd(Outcome)`
  and `onError(error)` (called once before a `run`/`runAsync` call rethrows),
  and `GA.RunStart` is new. Without hooks the engine does no extra work, and
  no seeded run changes. Every example reports its progress.
- Six story examples in `examples/stories/` (packing, delivery, shifts,
  picture from shapes, pole balancing, curve fitting), each writing an offline
  HTML page or SVG on request, and the gallery `docs/examples.md`;
  `examples/seating.ts`, the smallest program of that shape to copy.
- `docs/glossary.md` (plain words mapped to the API's terms) and
  `docs/learn.md` (graded reading list).
- `ConfigError` code `invalid-type`: a JavaScript caller passing `"10"` for a
  number, `42` for `42n`, or a `make` Result as the representation gets an
  error naming the field and the received type.

### Fixed

- Roulette selection crash with `minimize: true` or negative fitness
  ([#10](https://github.com/dolphin278/genetic/issues/10)).
- Two tasks sharing one event listener table.
- Final statistics taken from the generation before last; the best solution
  could be lost.
- `crossoverProbability` did not gate crossover; unset probabilities silently
  disabled operators.

### Trajectory changes

- First seeded release; the reference trajectories are the committed
  `examples/*.out` files.

### License

- Licensed under Apache-2.0. 0.3.x declared no license (no `license` field
  on npm, no license file in the repository).

## [0.3.1] — 2014-08-26

Last release of the callback API. Unchanged on npm; install with
`npm install genetic@0.3.1`.
