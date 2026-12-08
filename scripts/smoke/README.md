# Smoke probes and golden runner

Who reads this: whoever changes a toolchain pin (scriptc, Bun, Node), the
package `exports`, `src/Random.ts`, `src/internal/*` or a statistical test,
and the README runtimes table (spec §10, Bun AOT status row).

## Commands

| what                       | command                                                                              | blocking in CI                    |
| -------------------------- | ------------------------------------------------------------------------------------ | --------------------------------- |
| golden outputs, one target | `scripts/smoke/run.sh <node\|bun\|bun-compile\|scriptc>`                             | yes (`golden`)                    |
| all blocking targets       | `scripts/smoke/run.sh all`                                                           | —                                 |
| Bun AOT (canary)           | `BUN_AOT=<canary bun> scripts/smoke/run.sh bun-aot`                                  | no (`bun-aot`, continue-on-error) |
| packed-tarball consumer    | `scripts/smoke/consumer.sh`                                                          | yes (`consumer`)                  |
| CommonJS consumer          | `scripts/smoke/cjs-consumer.sh`                                                      | yes (`cjs-consumer`)              |
| regenerate a golden        | `UPDATE=1 scripts/smoke/run.sh node <file.ts>`, then read the diff before committing | —                                 |

Every `examples/*.ts`, `examples/stories/*.ts` and `scripts/smoke/probes/p*.ts`
has a committed `.out`; every target must print it byte for byte. Every line a
program writes to stderr must be a progress JSON record (`start`, `step` or
`end`), with at least as many `end` records as `start` records. The scriptc target also requires
`scriptc coverage --fail-on dynamic` to pass; that flag fails only on
likely-hot functions that use untyped values (SC6101), not on every
dynamic-tier statement, so `run.sh scriptc` prints each file's dynamic-tier
count next to its result. Build logs, binaries and `--explain` reports land in
`scripts/smoke/out/<target>/` (git-ignored); a full run (no file arguments)
empties that directory first.
`rng-choice.ts` and `rng-speed.ts` are measurement probes without a golden.

## Probe results (spec §12)

Run 2026-12-04 on macOS arm64: Node v26, Bun 1.4.4, scriptc 0.5.0 (npm,
pinned devDependency), Bun canary 1.4.6-canary.1+9b9b4784f. Linux runs come
from the CI `golden` matrix.

| id         | result         | evidence                                                                                                                                                                                                                                                                                                                      | consequence                                                    |
| ---------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| P1         | pass           | `p1-generic-reuse.ts`: generic record field with `reuse: G \| undefined`, called from a top-level generic fn, with Uint8Array and string; same output on node, bun, bun-compile, scriptc, bun-aot                                                                                                                             | keep the spec `Representation` shape                           |
| P2         | pass           | `p2-generator.ts`: `Generator<Step, Outcome, void>` from a top-level generic fn, for-of and manual `next()`; same output on all five targets                                                                                                                                                                                  | keep generator `steps`                                         |
| P3         | **fallback**   | see "P3 details"                                                                                                                                                                                                                                                                                                              | the package ships `.js` + `.d.ts` only, no `aot` condition     |
| P4         | pass           | `p4-detmath-hash.ts` prints `P4 detmath-hash 9a411d` (10^5 seeded inputs plus the exp k = 63 and cos 2^30 boundaries) on node, bun, bun-compile, scriptc, bun-aot (macOS arm64, 2026-12-04); Linux via CI                                                                                                                     | DetMath outputs are bit-identical; no FMA contraction observed |
| P5         | pass           | `p5-exact-optional.ts`: `?: ((g: G) => number) \| undefined` fields under `exactOptionalPropertyTypes`, all targets                                                                                                                                                                                                           | keep optional callback fields                                  |
| P6         | pass           | `p6-clock-timers.ts`: `performance.now` monotonic, `setTimeout` + `AbortSignal`, all targets                                                                                                                                                                                                                                  | default clock `performance.now`                                |
| P7         | pass           | tsc-rs 0.8.0 accepts `allowImportingTsExtensions` + `rewriteRelativeImportExtensions` + `erasableSyntaxOnly`: `npx tsc-rs --noEmit -p <cfg>` exits 0 for all four tsconfigs                                                                                                                                                   | keep the tsc-rs CI leg                                         |
| P8         | pass           | `p8-number-format.ts`: FNV hash of `String(x)` over 10^5 seeded doubles plus specials; identical on all targets                                                                                                                                                                                                               | print with `String(x)`                                         |
| RNG choice | xoshiro256**   | `node scripts/smoke/probes/rng-choice.ts`: reference vectors for both, ns/float in a bigint-free int32 formulation                                                                                                                                                                                                            | `src/internal/RngCore.ts`                                      |
| Bun AOT    | works (canary) | `BUN_AOT=<canary> run.sh bun-aot` on 1.4.6-canary.1+9b9b4784f (2026-12-04): 23/23 goldens pass. `--explain` warns 2–6 times per example (untyped values at operator call sites, shape-changing records, `clone`/`create` return types) and 0–3 per probe; `grep -c '^warn:' scripts/smoke/out/bun-aot/*.build.log` lists them | stays non-blocking until a stable Bun documents `--aot`        |

### P3 details (scriptc 0.5.0 package resolution)

- scriptc matches the `node`, `import`, `require`, `bun` and `default`
  export conditions. It ignores `aot`, `source`, `scriptc` and `typescript`,
  so an `aot` condition pointing at `.ts` sources is never taken.
- When the matched target is a `.js` with a sibling `.ts` and no `types`
  condition, scriptc substitutes the `.ts`. With a `types` condition it
  compiles the `.js` against its `.d.ts`.
- A package that ships `.ts` modules importing each other is refused: the
  module becomes a Node island. Reproduce: `KEEP=1 scripts/smoke/consumer.sh`,
  copy `src/*.ts` and `src/internal/*.ts` into the kept project's
  `node_modules/genetic/src/`, then run
  `npx scriptc coverage examples/quickstart.ts --explain-island=genetic`:
  `node_modules/genetic/src/Random.ts:47:10: SC1090: the reference to 'seeded' (a binding form with no lowering) is not supported yet`.
- With `.js` + `.d.ts` only (the shipped layout), `scriptc build` of an
  installed example compiles natively and matches its golden
  (`scripts/smoke/consumer.sh`, last step).
- In this repository, tsconfig `paths` (`"genetic/*": ["./src/*.ts"]`) makes
  scriptc and Bun compile the `.ts` sources; scriptc honours `paths`.

### Speed (ns per draw, `node scripts/smoke/probes/rng-speed.ts` and its builds)

| runtime                      | `Random.float` | `Random.int(r, 1000)` |
| ---------------------------- | -------------- | --------------------- |
| node 26                      | 5.7–10         | 9–12                  |
| bun 1.4.4                    | 4.8            | 21                    |
| scriptc 0.5.0 native         | 11             | 11                    |
| bun canary `--compile`       | 5              | 21                    |
| bun canary `--compile --aot` | 7.8            | 7.6                   |

The first RngCore draft keyed `RngState` with `unique symbol`s (house style);
scriptc put every access in its dynamic tier: 953 ns per draw vs 12 ns with
string keys. Keep string keys.

## Target × module status

| module                                | node   | bun    | bun-compile | scriptc                                                                                                                      | bun-aot         |
| ------------------------------------- | ------ | ------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------- |
| all 14 public modules and internal/\* | golden | golden | golden      | golden; 16–35 dynamic-tier statements per example, all on error-message, config and opaque-handle paths (SC6101 gate passes) | golden (canary) |

## Mutation record for the statistical tests (spec §10.1)

Every test in `src/tests/stat/` was run against each mutant in its rows and
failed (2026-12-07, Node v26.14.0, three fresh seeds per mutant,
`node --test src/tests/stat/<Module>.stat.test.ts`; the unmutated files pass).
When you add or change a stat test, break the code once and record the row here.

### `Random.stat.test.ts`

| mutant                                                                   | caught by                                |
| ------------------------------------------------------------------------ | ---------------------------------------- |
| `int` returns the top 8 bits of the output modulo n, no rejection        | R5, R5b, R8                              |
| `float` keeps 52 bits (lowest mantissa bit always 0)                     | R5                                       |
| `float` keeps 32 bits (`hi / 2^32`)                                      | R5, R8                                   |
| `int` by plain modulo instead of rejection                               | R5b (R5 cannot see a ~1e-9 bias at n=10) |
| `gaussian` without the `sqrt`, or without the factor 2                   | R6                                       |
| `shuffle` draws j in [0, n) instead of [0, i]                            | R7                                       |
| `int(r, 2^32)` returns the previous output's low word without a new draw | R8                                       |
| `chance` compares with `p * 1.01`                                        | R9                                       |

### `BitString.stat.test.ts`

| mutant                                                                       | caught by                  |
| ---------------------------------------------------------------------------- | -------------------------- |
| the test's own `pooledChiSquare` keeps the trailing remainder as its own bin | pooledChiSquare            |
| flip: the next skip is `2 + …` instead of `1 + …`                            | B4 at rates 0.02, 0.1, 0.5 |
| flip: the first skip is `1 + …`, so gene 0 never flips                       | B4 at rates 0.02, 0.1, 0.5 |
| uniform crossover uses `1 - bias`                                            | B5                         |
| two-point cuts drawn from `int(rng, L)`, so the last gene never comes from b | two-point                  |

### `CMAES.stat.test.ts`

| mutant                                  | caught by                                |
| --------------------------------------- | ---------------------------------------- |
| rank-mu update removed (rank-one stays) | C-S1 rotated ellipsoid and rotated cigar |

### `Permutation.stat.test.ts`

| mutant                                                            | caught by    |
| ----------------------------------------------------------------- | ------------ |
| inversion: no cut at the first position, or none at the last      | P3 inversion |
| inversion: second cut `int(rng, n)`, so i = j can be drawn        | P3 inversion |
| scramble: no cut at the first position, or none at the last       | P3 scramble  |
| scramble: inner shuffle draws from the whole segment at each step | P3 scramble  |
| swap: first position `int(rng, n - 1)`                            | P3 swap      |
| insert: first position `int(rng, n - 1)`                          | P3 insert    |

### `RealVector.stat.test.ts`

| mutant                                                      | caught by           |
| ----------------------------------------------------------- | ------------------- |
| SBX spread exponent `1 / eta` instead of `1 / (eta + 1)`    | V3 SBX eta 2 and 15 |
| polynomial mutation takes the branches on `u >= 0.5`        | V3 polynomial       |
| Gaussian mutation step is `sigma * N(0, 1)`, without `span` | V3 gaussian         |

### `NSGA2.stat.test.ts`

| mutant                                                                                                  | caught by                      |
| ------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `internal/Pareto`: survival ignores crowding (rows of one front ordered by row number, not by distance) | N5 spread of the front on ZDT1 |

A single mutated run meets the spread bound 53 times in 2000, so the 3-of-5
rule passes the mutant about 2 times in 10,000 (it failed 3 of 3 trials).

### `Selection.stat.test.ts`

| mutant                                                 | caught by   |
| ------------------------------------------------------ | ----------- |
| tournament draws from `int(rng, n - 1)`                | S3          |
| tournament gives a tie to the lower row index          | S3          |
| roulette weighs `abs(score) + δ`, the unwindowed score | S4 roulette |
| roulette window δ = range/(n - 1) instead of range/n   | S4 roulette |
| rank weights reversed (best position weighs least)     | S4 rank     |
| rank returns the drawn position as the row index       | S4 rank     |
| rank without tie groups (each position keeps its own)  | S4 rank     |
| truncation size `floor(f·n)` instead of `ceil`         | truncation  |

### Reference and DetMath tests (not statistical)

Run on the same date and Node version over `Random.test.ts`, `DetMath.test.ts`
and `fuzz/DetMath.fuzz.test.ts`.

| mutant                                               | caught by                              |
| ---------------------------------------------------- | -------------------------------------- |
| `int` by plain modulo instead of rejection           | the `int` rejection unit test          |
| `stream` lane constant changed                       | R2 in `Random.test.ts` (reference pin) |
| xoshiro `rotl(s3, 45)` → 44                          | Random reference vectors               |
| DetMath `cos` without the third Cody-Waite round     | D2 hash                                |
| DetMath `LG3` / `C4` / `P3` changed by 1%            | D1 (ulp fuzz) and D2                   |
| DetMath `exp` double rounding in the subnormal range | D2                                     |

Equivalent (not killable): changing the last digit of `LG3`, which rounds to
the same double.
