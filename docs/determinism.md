# Determinism

For a fixed seed and config, genetic computes the same run on Node.js, Bun,
`bun build --compile`, a scriptc native binary and Bun AOT, down to the last
bit. This page states the contract, how it is kept, and what you can do to
break it.

## The seed contract

- `seed` is a `bigint` ≥ 0 in the config. The engine stores it mod 2^64, and
  `Outcome.seed` and `GA.seed(ga)` report that stored value, so `2n ** 64n + 5n`
  runs and reports as `5n`.
- Without `seed`, the engine calls `Random.entropySeed()` (from
  `crypto.getRandomValues`) and reports the value in `Outcome.seed` and
  `GA.seed(ga)`. Store it: it is the replay handle.
- Same seed + same config + same fitness + same genetic version = same run:
  every `Step`, the same `Outcome`, the same genomes, except `elapsedMs`.
  `elapsedMs` (in `Step`, `Outcome` and `RunStart`) reads the engine's
  `clock`, wall time by default, so it is not part of the replay contract;
  inject a deterministic `clock` if a record must compare equal as a whole.
- A new genetic version may change a run. Any such change is listed under
  "Trajectory changes" in `CHANGELOG.md` and needs at least a minor version
  bump. A patch release never changes a seeded run.

## Per-generation streams

The engine stores no random-number cursor. Each phase of the run opens its own
stream from the seed:

| lane | stream                      | used for                                                 |
| ---- | --------------------------- | -------------------------------------------------------- |
| 0    | `Random.stream(seed, 0, 0)` | creating the initial population                          |
| 1    | `Random.stream(seed, g, 1)` | breeding generation `g` (selection, crossover, mutation) |

`stream(seed, g, lane)` is `make(mix64((mix64(seed) + g·0xD1B54A32D192ED03 +
lane·0x8CB92BA72F3D8DD7 + 0x9E3779B97F4A7C15) mod 2^64))`; the added odd
constant keeps `stream(s, 0, 0)` apart from `make(s)`. Here `mix64` is the SplitMix64
finaliser and `make` seeds a xoshiro256** generator (Blackman & Vigna 2018)
through SplitMix64. Consequences:

- No random number is drawn while fitness is evaluated, so `run`, `steps`,
  ask/tell and `runAsync` give the same run, whatever order async evaluations
  finish in.
- A generation's draws depend only on the seed, the generation number and
  the population, never on how many draws earlier generations made.
- The engine's coordinates never collide: with lanes 0 and 1, no two
  safe-integer generations reach the same sum mod 2^64, so every phase of a
  run gets its own stream. That is all the construction guarantees. Arbitrary
  coordinates you pick can alias: `1318876985·0xD1B54A32D192ED03 +
  189896883·0x8CB92BA72F3D8DD7` is 0 mod 2^64, so `stream(s, 1318876985,
  189896883)` draws exactly what `stream(s, 0, 0)` draws, for every seed `s`.
  Distinct sums are hashed through SplitMix64, which makes their streams
  look unrelated, not provably independent.

You can use the same streams in your own code:

<!-- @run -->

```ts
import * as Random from "genetic/Random";

const a = Random.stream(42n, 3, 0);
const b = Random.stream(42n, 3, 0);
const same = Random.float(a) === Random.float(b) && Random.int(a, 1000) === Random.int(b, 1000);
console.log(same ? "same draws" : "different draws");
if (!same) process.exit(1);
```

## Why `DetMath`

JavaScript engines do not promise the same last bit from `Math.log`,
`Math.exp`, `Math.pow` or `Math.cos`, and native compilers link their own math
library. One differing bit in a mutation step changes every later generation.
genetic therefore computes these functions itself, in an internal module
(`internal/DetMath`) built only from `+ - * / %`, `Math.floor`, `Math.abs`
and comparisons, which IEEE 754 and the ECMAScript spec define exactly.
Gaussian draws, bit-flip skipping, SBX, polynomial mutation and the test
problems in `genetic/Problems` all use it.

`DetMath` follows fdlibm's algorithms; `log`, `exp` and `cos` stay within
2 ulp of `Math.*` on normal inputs (`cos` for |x| ≤ 1e6). `pow(x, y)` is
`exp(y·log x)`, so the rounding error of `y·log x` is amplified by its
magnitude: within a few ulp while |y·log x| < 1 (the small exponents SBX and
polynomial mutation use), but `pow(2, 100)` is 8 ulp above 2^100. Outside
these ranges every function is still deterministic, just less accurate. A hash of 10^5 `DetMath` results is checked on every
target in CI.

## What breaks determinism

genetic controls its own arithmetic. It cannot control yours.

| in your fitness or operators                                                                         | effect                                                   | fix                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Math.random()`                                                                                      | different run every time                                 | draw from the `rng` argument (`genetic/Random`)                                                                            |
| `Math.sin`, `Math.cos`, `Math.exp`, `Math.log`, `Math.pow`, `**`                                     | may differ in the last bit across runtimes, then diverge | fine if you run on one runtime; for cross-runtime replay use only exact operations, or the functions in `genetic/Problems` |
| `Date.now()`, timers, I/O results                                                                    | different inputs                                         | make fitness a pure function of the genome                                                                                 |
| iteration over a `Set`/`Map` you build from unordered data, `Array#sort` with a non-total comparator | order may vary                                           | sort with a total order and an index tie-break                                                                             |
| printing arrays or objects with `console.log`                                                        | formatting differs across runtimes                       | print scalars with `String(x)`                                                                                             |
| `Stop.time` or `onStep` decisions based on `elapsedMs`                                               | the stop generation depends on machine speed             | stop by generations or evaluations when you need replay                                                                    |

Same-runtime replay only needs the first row fixed; cross-runtime replay
needs all of them.

## The golden-file workflow

Each `examples/*.ts` and `examples/stories/*.ts` has a committed `.out`. CI runs every example
on every target and compares the output with the `.out` byte for byte
(`scripts/smoke/run.sh`). Use the same pattern for your own project:

1. Write a program with a fixed seed that prints scalars with `String(x)`.
   Rounded output can hide a difference in the last bit, so also print a hash
   of the full 64 bits of the numbers that matter (this repository's examples
   end with a `fingerprint` line: 64-bit FNV-1a over a byte stream, each
   number as the 8 little-endian bytes of its double, covering every member's
   fitness and violation in every generation and the final population's
   genomes; `src/tests/fixtures/DetMathHash.ts` hashes the same way), from
   [`examples/visual/fingerprint.ts`](https://github.com/dolphin278/genetic/blob/master/examples/visual/fingerprint.ts)).
2. Run it once and commit its output as the expected file.
3. In CI, run it on each runtime you ship and `diff -u` the output against the
   expected file.
4. When a change is supposed to alter the run, regenerate the file and read
   the diff before committing it.

In this repository the regeneration command is
`UPDATE=1 scripts/smoke/run.sh node examples/<file>.ts`.

## Reference

- D. Blackman, S. Vigna, "Scrambled linear pseudorandom number generators",
  2018 (xoshiro256**, SplitMix64).
- fdlibm (Sun Microsystems, 1993): `e_log.c`, `e_exp.c`, `k_cos.c`, `k_sin.c`.
