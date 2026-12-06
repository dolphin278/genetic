# Performance

How to make fitness functions and custom operators fast, and how genetic
keeps its own loop cheap. Measured numbers are in
[benchmarks.md](./benchmarks.md).

In most real problems the fitness function dominates the run time. Profile it
first.

## The `reuse` contract

The engine keeps the previous generations' genome objects and, when breeding,
hands `clone` and `crossover` a dead one as `reuse`. Writing into it instead of
allocating means a running GA creates no genome garbage after the first two
generations.

<!-- @run -->

```ts
import * as Random from "genetic/Random";
import * as Representation from "genetic/Representation";

const N = 256;

const rep: Representation.Representation<Float64Array> = {
  create: (rng) => {
    const x = new Float64Array(N);
    for (let i = 0; i < N; i++) x[i] = Random.float(rng);
    return x;
  },
  clone: (src, reuse) => {
    const out = reuse ?? new Float64Array(N); // allocate only when no dead genome is offered
    out.set(src);
    return out;
  },
  crossover: (a, b, rng, reuse) => {
    const child = reuse ?? new Float64Array(N);
    for (let i = 0; i < N; i++) child[i] = Random.chance(rng, 0.5) ? a[i]! : b[i]!;
    return child;
  },
  mutate: (x, rng) => {
    const i = Random.int(rng, N);
    x[i] = Random.float(rng); // in place: the engine owns the child
    return x;
  },
};

const equal = (a: Float64Array, b: Float64Array): boolean => {
  for (let i = 0; i < N; i++) if (a[i] !== b[i]) return false;
  return true;
};
const r = Representation.check(rep, equal, 11n);
console.log(r[0] ? "ok" : `broken: ${r[1].code}`);
if (!r[0]) process.exit(1);
```

Rules that make this safe (the engine guarantees them):

- `reuse` is never a parent of the same child, never an elite, and never the
  best-ever genome.
- `reuse` came from the same representation, so it has the same shape.
  If your genomes vary in size, check and allocate when it does not fit.

The presets (`BitString`, `RealVector`, `Permutation`) all honour `reuse`. A CI
gate (`src/tests/alloc.test.ts`) wraps them with a counter and runs 1 000
generations, generational and plus. From generation 2 on, it fails if `clone`
or `crossover` return
anything but their `reuse` genome, apart from the one copy made each time the
best-ever solution improves, or if `mutate` returns a new genome. Under
`node --expose-gc` it also fails if the heap after 10 000 generations is more
than 64 KiB above the heap after 1 000.

## Fitness functions

- **Typed arrays.** Prefer `Float64Array`, `Int32Array` or `Uint8Array` genomes
  for numeric data; they have fixed element types and no holes.
- **Plain loops.** A `for` loop over indices beats `map`/`reduce` with a
  callback in hot code, and allocates nothing.
- **Precompute.** Build lookup tables (a distance matrix, weights) once,
  outside `fitness`. `Problems.distanceMatrix` does this for TSP.
- **No closures created per call.** Define helpers at module level.
- **One type per variable.** A variable or array that holds only numbers stays
  on the fast path; mixing in `undefined` or strings makes the runtime
  generalise.
- **Return a number, not an object.** Constraints go in `violation`, not in a
  `{ value, penalty }` record.

## Choosing engine settings

- `populationSize` multiplies everything. Start small (50–200) and raise it
  only when the run converges too early.
- Selection cost: `tournament(k)` costs `k` draws per parent; `rank` and
  `roulette` build a prefix sum once per generation and binary-search per
  parent. All are O(n log n) or better per generation, because the population
  is sorted once with a merge sort.
- Bit-flip mutation skips geometrically between flips, so a low rate on a long
  bit string costs proportional to the number of flips, not the length.
- One representation instance per engine: presets keep scratch buffers
  (for OX and PMX crossover), allocated once in `make`. Sharing an instance
  between two engines that run interleaved corrupts them.

## Checking that code reaches the fast tier

For a hot function of your own, check optimisation status on Node with
natives syntax:

```sh
node --allow-natives-syntax your-bench.ts
```

and in the script call `%PrepareFunctionForOptimization(f)`, warm up, then
`%OptimizeFunctionOnNextCall(f)` and print `%GetOptimizationStatus(f)`. On
Bun, `numberOfDFGCompiles(f)` from `bun:jsc` should be greater than 0 after
warm-up. genetic's own benchmarks do this: `npm run verify:v8` in the
repository.

When you compare two versions, run them in alternating fresh processes, with
an unchanged copy of the baseline as a third arm (A/A). Warm up until the time
per chunk of generations stops falling, not for a fixed count: the engine's
own functions run once per generation, so they reach the optimising tier only
after many generations. Pair the runs by round, and trust a difference only
when its interval lies beyond the largest A/A difference. `bench/driver.ts`
and `bench/report.ts` do all of this; [benchmarks.md](./benchmarks.md) shows
the output.

Compare libraries by the work they do, not only by fitness calls: a library
that evaluates both members of each pairwise contest breeds far fewer children
per evaluation, so it can take less time per evaluation and more per child
bred ([benchmarks.md](./benchmarks.md#against-other-npm-libraries-equal-fitness-calls-b4)).
