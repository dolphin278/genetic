# Smoke probes and golden runner

Who reads this: whoever changes a toolchain pin (scriptc, Bun, Node), the
package `exports`, or `src/Random.ts` / `src/internal/*`, and the README
runtimes table (spec §10, Bun AOT status row).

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
| all 12 public modules and internal/\* | golden | golden | golden      | golden; 15–31 dynamic-tier statements per example, all on error-message, config and opaque-handle paths (SC6101 gate passes) | golden (canary) |

## Mutation record for the statistical tests (spec §10.1)

Each stat test in `src/tests/stat/Random.stat.test.ts` failed against its
named mutant before landing (2026-12-04, `npm run test:stat`):

| mutant                                                 | caught by                              |
| ------------------------------------------------------ | -------------------------------------- |
| `int` by plain modulo instead of rejection             | R5b (stat) and the rejection unit test |
| `shuffle` draws j in [0, n) instead of [0, i]          | R7                                     |
| `gaussian` without the `sqrt`, or without the factor 2 | R6                                     |
| `stream` lane constant changed                         | Random unit tests (reference pin)      |
| xoshiro `rotl(s3, 45)` → 44                            | reference vectors                      |
| DetMath `cos` without the third Cody-Waite round       | D2 hash                                |
| DetMath `LG3` / `C4` / `P3` changed by 1%              | D1 (ulp fuzz) and D2                   |
| DetMath `exp` double rounding in the subnormal range   | D2 (after adding subnormal cases)      |

Equivalent (not killable): changing the last digit of `LG3`, which rounds to
the same double.
