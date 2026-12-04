# Changelog

All notable changes to `genetic`. Versions follow [Semantic Versioning](https://semver.org/).

**Trajectory changes** are listed in their own section. A trajectory change is
any change to what a seeded run computes: the order or number of random draws,
an operator's arithmetic, a selection or replacement rule, a default, or
`internal/DetMath`. It needs at least a minor version bump, and the updated
`examples/*.out` goldens land in the same commit. Users replaying a stored
seed read this section to learn whether their run still reproduces.

## [Unreleased]

## [1.0.0] — unreleased

A rewrite. The 0.3 API is removed; see [MIGRATION.md](./MIGRATION.md).

### Breaking changes

- `Task`, its options, callbacks and events are removed. The engine is
  `genetic/GA` (`make`/`makeExn`, `run`, `steps`, `ask`/`tell`, `runAsync`).
- ESM only, Node.js 22 or later, no root export: import `genetic/<Module>`.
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
- TypeScript types (TypeScript 5.0 or later), `AGENTS.md`, `llms.txt` and the
  `docs/` guides in the package.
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
