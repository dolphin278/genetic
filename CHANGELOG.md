# Changelog

All notable changes to `genetic`. Versions follow [Semantic Versioning](https://semver.org/).

**Trajectory changes** are listed in their own section. A trajectory change is
any change to what a seeded run computes: the order or number of random draws,
an operator's arithmetic, a selection or replacement rule, a default, or
`internal/DetMath`. It needs at least a minor version bump, and the updated
`examples/*.out` goldens land in the same commit. Users replaying a stored
seed read this section to learn whether their run still reproduces.

## [1.1.0] - 2026-12-09

### Added

- `genetic/CMAES`: CMA-ES for real vectors in a box, up to 1000 dimensions.
  `make`, `makeAsync`, `makeManual` and their `Exn` twins return an ordinary
  `GA.Ga`, so `GA.run`, `runAsync`, `steps`, `ask`/`tell`, `Stop` and
  `Progress` work unchanged. Candidates stay inside the box through a smooth
  transform (pycma's), so an optimum on a bound is approached as fast as pycma
  does. Like pycma, it moves badly scaled variables out of the search
  distribution, and a tilted covariance of condition 1e12 into a linear map
  once, so such runs do not stop as converged at that point. At condition
  1e14 a single run without restarts succeeds only some of the time, as with
  pycma, and from 10 dimensions up it needs more evaluations when it does (1.6x
  at 10). Runs are the same bit for bit on every runtime. The comparison with
  pycma is
  [bench/cmaes-reference.md](https://github.com/dolphin278/genetic/blob/master/bench/cmaes-reference.md).
- `GA.converged(ga)`: true once a CMA-ES search has collapsed, for `ask`/`tell`
  loops. Always false for a `GA.make*` engine.
- `genetic/NSGA2`: optimise several objectives at once with NSGA-II and get the
  Pareto front, with sync, async and ask/tell styles, constraints through
  `violation`, and the GA's determinism, resume and abort rules. See
  [docs/multi-objective.md](./docs/multi-objective.md).
- `Async.limitMany`: bounded concurrency for a fitness that resolves one number
  per objective.
- `Progress.frontReporter` (and the `Progress.FrontReporter` type): progress
  lines and JSON records for NSGA-II runs.

### Changed

- **`Stop.StopReason` gained `"converged"`.** A TypeScript `switch` over
  `StopReason` that lists every value and ends in a `never` check no longer
  compiles: add a `case "converged"` or a default branch. Only CMA-ES runs end
  with it. `Progress` prints `stopped: search converged` and writes
  `"stopReason":"converged"` in JSON Lines. Upgrading from 1.0 is
  [section 12 of MIGRATION.md](./MIGRATION.md#12-from-10-to-11).
- Seeded `GA` runs compute the same results as in 1.0.1.

## [1.0.2] - not published

Prepared on 2026-12-09 but never published to npm; its change shipped in
1.1.0. No library code changes, and seeded runs compute the same results as
1.0.1.

### Changed

- The npm description and keywords name "genetic algorithm" as a phrase, so
  npm search finds the package for that query.

## [1.0.1] - 2026-12-07

No library code changes, and seeded runs compute the same results as 1.0.0.

### Fixed

- Text in the story pictures reads at 12 px or more on a 375 px phone. The
  `--svg-light` and `--svg-dark` output of the story examples changes
  accordingly.
- The `float` uniformity test now fails when low mantissa bits are lost, and
  `scripts/smoke/README.md` records an observed defect for every statistical
  test.
- `CONTRIBUTING-AGENTS.md` says correctly which of `docs/` the package ships.
- Benchmark figures are remeasured on an idle machine at this release.

## [1.0.0] - 2026-12-07

A rewrite. The 0.3 API is removed; see
[MIGRATION.md](https://github.com/dolphin278/genetic/blob/master/MIGRATION.md).

### Breaking changes

- `Task`, its options, callbacks and events are removed. The engine is
  `genetic/GA`: `run`, `steps`, `runAsync` or `ask`/`tell` drive it, and
  hooks replace events.
- Operators return their result and draw from a seeded `rng`; a
  representation also needs `clone`. `fitness` is synchronous: fitness that
  does I/O goes into `makeAsync` as `evaluate`.
- An ES module package with no root export: import `genetic/<Module>`
  (CommonJS loads the same subpaths with `require`).
- Node.js 22.12 or later, or Bun 1.4.4 or later.
- `sense` and `populationSize` are required.
- New defaults: tournament selection instead of roulette, elitism 1,
  `crossoverRate` 0.9 and `mutationRate` 1. The crossover rate now gates
  crossover.
- The library no longer writes `score` onto solutions.

### Added

- Modules `GA`, `Async`, `Stop`, `Selection`, `Representation`, `BitString`,
  `RealVector`, `Permutation`, `Problems`, `Progress`, `Random`, `Result`.
- One constructor per evaluation style: `GA.make` for a synchronous
  `fitness`, `GA.makeAsync` for a batch `evaluate` (such as
  `Async.limit(...)`) and `GA.makeManual` for `ask`/`tell`, each with an
  `Exn` form. Using the wrong driver for an engine is a compile error.
- Seeded runs: `seed` config, `Outcome.seed`, per-generation random streams.
- Identical output on Node.js, Bun, `bun build --compile` and scriptc native
  builds, checked against committed golden files.
- Constraint handling (`violation`), elitism, (mu+mu) replacement, stop
  conditions and `AbortSignal` cancellation. `Stop.evaluations(n)` is a
  budget the run never exceeds, except that generation 0 always runs.
- Run hooks `onStart`, `onStep` (return `"stop"` to end the run), `onEnd` and
  `onError`; `GA.hooks(...sets)` combines hook sets.
- `Progress.reporter()` reports a long run's round, evaluations, best so far
  and when it last improved, recent gain, evaluations per second, elapsed
  time, ETA and stop reason on stderr, as text in a terminal and JSON Lines
  (records start with `"v":1`) otherwise.
- Config checks that name the bad field, including for JavaScript callers
  (`ConfigError` codes such as `invalid-type` and `invalid-genome`).
- TypeScript types (TypeScript 5.4 or later), for ES module and CommonJS
  projects. Keep one format per program: a GA handle made in a `.cts` file
  and used in an `.mts` file is a type error.
- In the package: `AGENTS.md`, `llms.txt`, the `docs/` guides (with a
  glossary and a graded reading list) and `examples/`, including six story
  programs that can write an offline HTML page or SVG.

Output unions (`StopReason`, error `code`s, JSON Lines record types) may gain
members in minor releases.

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
  `examples/*.out` files. 0.3 runs cannot be reproduced.
- A seed recorded with a `1.0.0-alpha.0` build from source does not
  reproduce on 1.0.0.

### License

- Licensed under Apache-2.0. 0.3.x declared no license (no `license` field
  on npm, no license file in the repository).

## [0.3.1] — 2014-08-26

Last release of the callback API. Unchanged on npm; install with
`npm install genetic@0.3.1`.
