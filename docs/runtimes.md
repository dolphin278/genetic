# Runtimes

genetic is plain ES module JavaScript with `.d.ts` types (and `.d.cts`
types for CommonJS projects, [below](#commonjs)). It runs on Node.js and
Bun, and the same program can be compiled into a native executable with
`bun build --compile`, scriptc or Bun AOT. Every example prints the same
bytes on all of them ([determinism.md](./determinism.md)).

## Status

From `scripts/smoke/README.md` (probed 2026-12-04 on macOS arm64; Linux by the
CI `golden` job).

| target                      | version checked                      | how it is checked                                                       | blocking in CI                           |
| --------------------------- | ------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------- |
| Node.js                     | 22, 24, 26 (tests); 24, 26 (goldens) | unit, property and golden tests                                         | yes                                      |
| Bun                         | 1.4.4 (local), `.bun-version` (CI)   | unit, property and golden tests                                         | yes                                      |
| `bun build --compile`       | same Bun                             | golden tests                                                            | yes                                      |
| scriptc native              | 0.5.0                                | golden tests, and `scriptc coverage --fail-on dynamic` on every example | yes                                      |
| Bun AOT (`--compile --aot`) | 1.4.6-canary.1                       | golden tests                                                            | no, until a stable Bun documents `--aot` |

`--fail-on dynamic` fails only when a likely-hot function uses untyped values
(SC6101). It does not require zero dynamic-tier statements: built from source,
each example has 15 to 31 (`scripts/smoke/run.sh scriptc` prints the count per
file), all on error-message, config-validation and opaque-handle paths.

"Golden" means each of the 23 golden programs (the 10 `examples/`, the 6
`examples/stories/` and 7 probes in `scripts/smoke/probes/`) prints its
committed `.out` byte for byte; each example's output ends with a
`fingerprint` line that hashes every bit of its run. Last local run, 2026-12-05 on macOS arm64 with Node
26.14, Bun 1.4.4 and scriptc 0.5.0: 23 of 23 on node, bun, bun-compile and
scriptc. `bun-aot` last passed 23 of 23 on 1.4.6-canary.1 on 2026-12-04,
before the fingerprint lines were added.

## Node.js

```sh
node app.ts        # Node 22.18+ strips types natively; or compile with tsc first
```

Nothing else is needed. The package exports `genetic/<Module>` to
`src/<Module>.js` with types from `src/<Module>.d.ts`.

### CommonJS

A CommonJS program loads the same ES module files with `require`:

```js
const GA = require("genetic/GA"); // Node.js 22.12+ or Bun
```

Node.js 20.19 and 22.12 or later do this unflagged; 22.0 to 22.11 do not
(the engines floor is 22.12). Some of these versions, 22.12.0 among them,
print an `ExperimentalWarning` to stderr on that `require`, ahead of any
Progress JSON Lines; `node --no-warnings=ExperimentalWarning` silences it. `require("genetic")` fails: there is no root
export, only `genetic/<Module>`.

TypeScript in a `"type": "commonjs"` project (or a `.cts` file) reads
`src/<Module>.d.cts`, the same declarations in CommonJS form, through the
`require` condition of `exports` (`module` `node16` or `nodenext`) or
`typesVersions` (`module` `commonjs` with `moduleResolution` `node10`;
TypeScript 7 removed `node10`, so there `module` `commonjs` alone). Checked
with TypeScript 5.4 and the latest release by `scripts/smoke/cjs-consumer.sh`.

Keep genetic's types in one format per program. The opaque handles
(`GA.Ga`, `Random.Rng`) are declared once in `.d.ts` and once in `.d.cts`,
and the compiler treats the two as different types: a handle made in a
`.cts` file and passed to `GA.run` in an `.mts` file fails with TS2345
(TypeScript 5.x) or TS2739 (7.x)
("missing the following properties ... [kGa], [kKind]"). Values that are
plain data (`Stop`, `Outcome`, `Step`, configs) cross freely.

A `.ts` file that uses `import` syntax in a `"type": "commonjs"` folder
(npm 11's `npm init` default) stops with "Cannot use import statement
outside a module" under Node. Name it `.mts`, run
`npm pkg set type=module`, or write `require`.

## Bun

```sh
bun app.ts
bun build --compile app.ts --outfile app && ./app
```

## scriptc

[scriptc](https://www.npmjs.com/package/scriptc) compiles TypeScript to a
native executable. Pin the version; genetic is tested with 0.5.0:

```sh
npm install --save-dev scriptc@0.5.0
npx scriptc build app.ts -o app && ./app
npx scriptc coverage app.ts --fail-on dynamic   # fails on likely-hot functions that use untyped values (SC6101)
```

scriptc reads the installed package's `.js` files with their `.d.ts` types,
and compiles genetic natively. `scripts/smoke/consumer.sh` checks exactly this:
it packs the library, installs the tarball into a fresh project, builds an
example with scriptc and compares its output with the golden file.

**Speed depends on where genetic's code comes from.** The installed package
ships JavaScript, and scriptc 0.5.0 compiles most of it in its dynamic tier
(532 dynamic-tier statements for `examples/quickstart.ts` built from the
installed package; a source build keeps nearly everything in the static tier).
OneMax, population 100, per population member per generation, from the
benchmark run in [benchmarks.md](./benchmarks.md) (CSV
`bench/results/2026-12-07-dd7bfa3-apple-m1-pro.csv`, Apple M1 Pro, medians
of 10 paired rounds):

| how it runs                                      | µs per individual per generation |
| ------------------------------------------------ | -------------------------------- |
| Node 26, installed package                       | 10.3                             |
| Bun 1.4.4, installed package                     | 5.6                              |
| scriptc native, built from genetic's sources     | 14.6                             |
| scriptc native, built from the installed package | 155.9 (15x Node)                 |

Reproduce: `KEEP=1 scripts/smoke/consumer.sh` keeps the consumer project and
prints its dynamic-tier count; the timed program is OneMax as above with
`GA.run(ga, [Stop.generations(500)])`, built once with `npx scriptc build`
in that project and once inside this repository.

So for a scriptc build of a program that imports the npm package, expect the
same output but run it on Node or Bun if speed matters. The source build is
what this repository's examples and benchmarks use (tsconfig `paths` maps
`genetic/*` to `src/*.ts`); scriptc 0.5.0 refuses the same `.ts` files inside
`node_modules` (they become a Node island), so a consumer cannot opt into it
by `paths` alone.

Use a scriptc installed from npm and pinned in your project. Other installs
(for example an old system package) may be much older versions.

### Writing fitness code that compiles well

genetic's own modules stay inside what scriptc 0.5.0 compiles natively. Your
fitness function and custom representation should too:

| avoid                                                         | scriptc 0.5.0 result                          | instead                                             |
| ------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------- |
| reading a property of a generic `G` inside a generic function | build error SC1090                            | write concrete functions over your genome type      |
| a generic function declared inside another function           | build error SC1090                            | declare generic functions at the top level          |
| `ArrayLike<number>` parameters                                | build error SC2020                            | `Float64Array`, `number[]` or another concrete type |
| `new Function`, `eval`                                        | build error / `EvalError` at run time         | ordinary functions                                  |
| `any`, `unknown` with runtime checks                          | compiles, but runs in the slower dynamic tier | concrete types                                      |
| printing arrays with `console.log`                            | formatting differs from Bun                   | print scalars with `String(x)`                      |

The probe programs behind genetic's own choices are in
`scripts/smoke/probes/`.

## Bun AOT

Bun's ahead-of-time compiler (`bun build --compile --aot`) is in canary builds
only. With 1.4.6-canary.1 every golden program in the repository built and
matched its `.out` (23 of 23 on 2026-12-04).

In GitHub Actions, `oven-sh/setup-bun` with `bun-version: canary`
installs one (genetic's CI `bun-aot` job does this). Locally, unpack a canary
build into its own directory so your regular Bun stays in place, then:

```sh
/path/to/canary/bun build --compile --aot app.ts --outfile app && ./app
```

genetic does not ship a separate `aot` export condition or TypeScript sources:
an early probe showed scriptc 0.5.0 ignores that condition and cannot compile a
package of `.ts` files that import each other, so one layout (`.js` +
`.d.ts`) serves every target.

## Speed

Per-runtime engine and end-to-end numbers, with quartiles and an A/A control,
are in [benchmarks.md](./benchmarks.md).
