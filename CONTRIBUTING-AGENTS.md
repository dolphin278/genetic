# CONTRIBUTING-AGENTS.md

Contributor guide for coding agents (Claude, Codex or any other) changing this
repository. Every load-bearing rule is written here; you do not need an
external skill to follow it.

## Start here

- [AGENTS.md](./AGENTS.md) and [llms.txt](./llms.txt) ship in the npm tarball
  and orient a **user** of the package. Keep them valid for an agent that only
  has `node_modules/genetic`: `docs/*.md` ships, so link those pages with a
  relative link (`./docs/async.md`). Never link a file the tarball lacks with a
  relative link, such as this file, `CLAUDE.md`, `RELEASE-PLAYBOOK.md` or
  `docs/img/` (use a GitHub URL for the images). `npm run pack-check` catches
  this for inline Markdown links that start with `./` or `../`, not for bare
  paths or HTML `src`/`srcset`.
- The source of truth is `src/<Module>.ts`. The `.js` and `.d.ts` next to it
  are build output and are git-ignored.
- `CLAUDE.md` is a Claude discovery file that points here. It holds no rules.

## Layout

| path                         | what                                                                      |
| ---------------------------- | ------------------------------------------------------------------------- |
| `src/<Module>.ts`            | one public module per file, imported as `genetic/<Module>`                |
| `src/internal/*.ts`          | not exported (`DetMath`, `RngCore`, `SelectionKernel`, `StopCheck`, …)    |
| `src/tests/<Module>.test.ts` | unit tests, `node:test`, 100% coverage                                    |
| `src/tests/fuzz/`            | property and stateful tests (vjuga `Arbitrary`/`Property`, devDependency) |
| `src/tests/stat/`            | statistical tests, fresh seed per run                                     |
| `src/benchmarks/`            | mitata micro benchmarks, one file per module                              |
| `examples/*.ts` + `.out`     | runnable programs and their golden output                                 |
| `bench/`                     | end-to-end and cross-library benchmarks, `docs/benchmarks.md` generator   |
| `scripts/`                   | lint, snippet, pack and smoke scripts                                     |
| `docs/`                      | guides (`docs/*.md` ships in the tarball, `docs/img/` does not)           |

## The two invariants

1. **For a fixed seed, every example prints byte-identical output on Node,
   Bun, `bun build --compile` and scriptc native, equal to its committed
   `.out`.** `scripts/smoke/run.sh` and the CI `golden` job enforce it.
2. **No fitness value of any sign, under either sense, can crash or bias
   selection out of range.** Selection sees only the canonical
   lower-is-better score and a total order with an index tie-break.

## Rules for library code (`src/`)

- **Determinism.** No `Math.random`, `Date.now`, `new Date`, no
  `Math.log/exp/pow/cos/sin/tan/atan2/...` and no `**` outside
  `src/internal/DetMath.ts`. Use `DetMath` and draw from the `Rng` you are
  given. `npm run lint:source` enforces it; exempt a line only with
  `// determinism-ok: <reason>`.
- **No casts.** No `as T` (except `as const`), no `any`, no `@ts-ignore`,
  `@ts-expect-error` or `@ts-nocheck` in library files or examples. The rare
  exception carries `// cast-ok: <reason>`.
- **Erasable TypeScript only.** No `enum`, `namespace`, parameter properties
  or decorators. Relative imports use the `.ts` extension (`./Random.ts`).
- **API shape.** A `make(config)` that returns `Result<Handle, ConfigError>`,
  a `makeExn` that is `make` plus `orThrow`, and free functions
  `(handle, ...args)`. Named exports only. No classes, including error
  classes: programmer errors throw `RangeError`/`TypeError`, expected
  failures return `Result`.
- **Optional properties** are written `?: T | undefined`.
- **Unions** are pure data with a `kind` field and an exhaustive `switch`
  ending in `unreachable(x)` from `src/internal/Unreachable.ts`. Function
  fields live only in non-union records.
- **scriptc constraints** (the full list with probe references is in
  `scripts/smoke/README.md` and `docs/runtimes.md`): no nested generic
  functions, no member reads on a generic `G`, no `ArrayLike`, no
  `number | number[]` parameters, no `Omit<>`, no `eval`/`new Function`,
  `WeakRef`, `BigUint64Array` or `worker_threads`. Annotate typed-array
  locals. bigint only in `Random.make`, `stream` and `entropySeed`.
- **Hot paths** use `for` loops and typed arrays, no closures or
  `map`/`filter`/`reduce`. Each performance trick carries a comment naming the
  runtime behaviour it relies on.
- **No synchronous I/O** (`*Sync(`) anywhere in `src/`, `scripts/`,
  `examples/` or `bench/`.

## Docstrings

Every module in `src/` and `src/internal/` starts with a JSDoc block of at
most 40 lines whose first line is `<Module> — <one sentence>.`, followed by
When to use, Internal design, Design tradeoffs, Prior art and a fenced
`@example` that imports `genetic/<Module>`. Every exported function's JSDoc
states its defaults, cost and allocation. `npm run lint:docs` enforces the
structure; `npm run doc-snippets` type-checks the `@example`.

## Tests

- **100% lines, branches and functions** on Node (`npm run coverage`) and
  lines and functions on Bun (`npm run coverage:bun`). An ignore comment is
  allowed only for a runtime-specific branch, with the reason on the same line.
- **Each test title names the defect it catches.** Break the code once and
  watch the test fail before you trust it.
- **Property tests are mandatory** for every module (`src/tests/fuzz/`).
  10 000 runs on PRs, 1 000 000 nightly (`GENETIC_FUZZ_RUNS`).
- **Statistical tests** draw a fresh seed, print
  `GENETIC_SEED=<seed> npm run test:stat` on failure, use α = 1e-6, and are
  shown to fail against a named mutant before they land.
- **Never pin a seed to make a test pass.**
- An operator's draw order is part of its contract: pin it with a hand-computed
  test over `src/tests/fixtures/ScriptedRng.ts`.

## Changing a trajectory

A trajectory change alters what a seeded run computes: draw order or count,
operator arithmetic, a selection or replacement rule, a default, or
`DetMath`. When you make one:

1. Regenerate the goldens: `UPDATE=1 scripts/smoke/run.sh node <file.ts>`,
   then read every diff before committing it.
2. Run `scripts/smoke/run.sh all` and check that every target matches.
3. Commit the code and the `.out` files together.
4. Add an entry under "Trajectory changes" in `CHANGELOG.md`; the release
   needs at least a minor bump.

## Public API changes

- Update [llms.txt](./llms.txt) and the tables in [AGENTS.md](./AGENTS.md) in
  the same change as any export added, removed or renamed. `lint:docs`
  rejects an llms.txt line citing a function that does not exist.
- A new public module needs `src/tests/<Module>.test.ts`, a fuzz test, a
  benchmark in `src/benchmarks/` (listed in `all.bench.ts`) and a row in the
  target × module table of `scripts/smoke/README.md`.
- A new example needs a committed `.out` and a row in the README gallery.

## Docs

- Code blocks tagged `ts` in `README.md`, `AGENTS.md`, `MIGRATION.md` and
  `docs/*.md` are type-checked against `src/` by `npm run doc-snippets`. Put
  markers in an HTML comment on the line above the fence, so readers do not
  copy them: `<!-- @run -->` runs a complete program on Node and Bun (it must
  exit 0); a `text` block right after it is its expected stdout;
  `@same-as examples/<file>.ts` keeps a block equal to an example;
  `@skip-check` skips a fragment (say why in the prose).
- `npm run lint:docs` fails on any `<Module>.<name>` or `genetic/<Module>` in
  the docs that is not a real export.
- `docs/benchmarks.md` is generated by `npm run bench:report`; do not edit it
  by hand.
- `docs/img/story-<name>.svg` and `-dark.svg` are written by their story; do
  not edit them by hand. Regenerate with `npm run build`, then
  `node examples/stories/<name>.ts --svg-light docs/img/story-<name>.svg --svg-dark docs/img/story-<name>-dark.svg`.
  Size their text with `legibleFontSize(width)` from `examples/visual/svg.ts`,
  so it reads at 12 px or more in a 343 px phone column.

## Benchmarks

- Report a number with: runtime and version, input size, warm-up count,
  median with spread, the commit, and the command that regenerates it.
- Claim a difference only above the A/A spread, measured in interleaved fresh
  processes. CI never gates on time.
- After a hot-path change, attach `npm run verify:v8` output (optimisation
  status, no deopts).

## Before you hand back

```sh
npm run verify             # lint, format, docs, source rules, typecheck, coverage (Node + Bun), snippets, pack
npm run test:fuzz
npm run test:stat          # if you touched Random, an operator, Selection or internal/
scripts/smoke/run.sh all   # goldens on node, bun, bun-compile, scriptc
scripts/smoke/consumer.sh  # if you touched package.json, exports or src/ layout
scripts/smoke/cjs-consumer.sh  # same trigger: the "type": "commonjs" consumer
```

Toolchain pins: scriptc 0.5.0 from npm (a devDependency; never a globally
installed `scriptc`), tsc-rs 0.8.0, TypeScript 7, Bun from `.bun-version`.
Type-checking runs `tsc`, `tsc-rs` and `bun check --no-script` over
`tsconfig.json`, `tsconfig.test.json`, `tsconfig.consumer-strict.json` and
`tsconfig.scripts.json`.

Commits follow Conventional Commits (`feat:`, `fix:`, `docs:`, `feat!:` for a
breaking change); `RELEASE-PLAYBOOK.md` derives the version bump from them.
