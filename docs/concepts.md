# Concepts

The model behind genetic's API: what a genome and a representation are, how
solutions are compared, what one generation does, when a run stops, and who
owns which genome. This page uses the technical terms; the
[glossary](./glossary.md) gives each one in plain words, and
[getting-started.md](./getting-started.md#the-idea-in-one-minute) explains the
method without them.

## Genome and representation

A **genome** is one candidate solution, of any type `G`: a `Uint8Array`, a
`Float64Array`, a string, a record. The engine never looks inside it. Everything
it does with genomes goes through a **representation**, a record of four
functions:

| function                      | called                                                     | contract                                                |
| ----------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| `create(rng)`                 | for the initial population                                 | return a fresh random genome                            |
| `clone(src, reuse)`           | for elites, the best-ever copy, children without crossover | return an equal copy; never `src` itself                |
| `crossover(a, b, rng, reuse)` | for most children                                          | return one child; never modify or return `a` or `b`     |
| `mutate(child, rng)`          | for children                                               | change the child, in place or by returning a new genome |

`reuse` is either `undefined` or a dead genome of the same representation that
the engine no longer needs. Writing into it and returning it avoids an
allocation ([performance.md](./performance.md)).

The presets `genetic/BitString`, `genetic/RealVector` and
`genetic/Permutation` return a representation for the common cases;
[representations.md](./representations.md) covers them and how to write your
own.

## Sense and the canonical score

You say which way is better with `sense: "maximize"` or `"minimize"`; it is
required. Internally the engine turns each fitness `f` into a
**lower-is-better score**: `-f` when maximising, `f` when minimising. Selection
and ranking only ever see this score, never your raw fitness. That is why any
sign works under either sense, and why there is nothing like 0.3's crash on
negative fitness.

All values you read (`Step.best.fitness`, `mean`, `worst`, `Outcome.best`) are
in your own sense, as your fitness function returned them.

Fitness must be finite. With the default `nonFinite: "error"`, NaN or ±Infinity
stops the run with a `RangeError`. With `nonFinite: "worst"`, such a member is
counted as **invalid** and ranks below every valid member.

## Constraints (feasibility)

Give the config a `violation(genome)` function that returns 0 for a feasible
solution and a positive amount of violation otherwise (for example, weight
over capacity). Members are ordered by:

1. violation, smaller first (every feasible member beats every infeasible one);
2. score, better first;
3. position in the population, earlier first (a total order, so ties break the
   same way on every runtime).

These are Deb's feasibility rules (Deb 2000). There are no penalty weights to
tune. `Step.feasible` counts feasible members, and a `target` stop fires only on
a feasible best.

## One generation

With the default **generational** replacement:

1. The best `elitism` members (default 1) are copied into the next population
   unchanged.
2. Selection picks two parents per remaining slot (default: tournament of 2).
3. With probability `crossoverRate` (default 0.9) the child is
   `crossover(a, b)`; otherwise it is a copy of `a`.
4. With probability `mutationRate` (default 1) the child goes through
   `mutate`. How much `mutate` changes is the representation's business (for
   example 1/length bits on average for `BitString`).
5. The children are evaluated, and they replace everything but the elites.

With **`replacement: "plus"`** (the (μ+μ) strategy), `populationSize` children
are bred, then parents and children compete together and the best
`populationSize` of the combined set survive. The best always survives, so
setting `elitism` together with `"plus"` is a config error (`invalid-choice`
at path `elitism`).

Selection kinds (`genetic/Selection`):

| kind                   | picks                                                                  | pressure knob                  |
| ---------------------- | ---------------------------------------------------------------------- | ------------------------------ |
| `tournament(size)`     | best of `size` random members (default 2)                              | larger size, stronger pressure |
| `truncation(fraction)` | uniformly from the best `fraction`                                     | smaller fraction, stronger     |
| `rank(pressure)`       | by linear rank weights, best weight `pressure` in [1, 2] (default 1.5) | closer to 2, stronger          |
| `roulette()`           | proportional to how much better than the worst valid member            | depends on fitness spread      |

Roulette here never sums raw fitness: weights are the distance from the worst
valid member plus a small floor, recomputed each generation. If no member is
valid it falls back to rank weights.

## Stop conditions

`until` is a list; the run stops after the first generation at which any
condition fires, checked in list order. The one that fired is
`Outcome.stopReason`.

| condition                     | fires when                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `Stop.generations(n)`         | `generation >= n`                                                                 |
| `Stop.evaluations(n)`         | the next round would take `evaluations` past `n` (a budget; round 0 always runs)  |
| `Stop.target(f)`              | a feasible best-ever reaches `f` (`>=` when maximising, `<=` when minimising)     |
| `Stop.stagnation(g, epsilon)` | best-ever has not improved by more than `epsilon` (default 0) for `g` generations |
| `Stop.time(ms)`               | `ms` milliseconds have passed by the config `clock`                               |

`Stop.evaluations(n)` is a hard budget: the run stops before a round whose
scoring would pass `n`, so it ends with at most `n` evaluations (fewer when
the rounds do not divide the budget; each round after generation 0 scores
`populationSize - elitism` answers, or `populationSize` under `plus`).
Generation 0 always runs, so a budget below `populationSize` ends after it
with `populationSize` evaluations.

Three more reasons exist: `"hook"` (your `onStep` returned `"stop"`),
`"aborted"` (the `signal` given to `run` or `runAsync` fired) and
`"converged"` (a [CMA-ES](./representations.md#cma-es-for-real-vectors) search
collapsed and can make no further progress; no `until` entry asks for it). The
drivers check `until` when the run starts: an empty list, or a hand-built
`Stop` the constructors would reject, is a `RangeError` (a run with no stop
condition would never end). A resumed run whose generation, evaluation or target stop
already holds, or whose engine has converged, returns at once without
breeding.

## Noisy scores

The engine scores each answer once and believes that number. If the same
answer can score differently from call to call (a simulation with its own
randomness, a measured time, a flaky service), a lucky score wins:

- `Outcome.best` and `Step.bestEver` are the single highest (or lowest)
  score ever seen, so with noise they lean towards luck.
- Elitism copies the best members into the next generation without scoring
  them again, so a lucky score can stay on top for many rounds and keep
  `Stop.stagnation` from firing, or fire `Stop.target` early.

What helps: make the score repeatable where you can (seed your simulator
from a fixed seed, so one answer always gets one score); otherwise average a
few measurements inside `fitness` (each call still counts as one evaluation,
so budget for the extra work); prefer `Stop.generations`,
`Stop.evaluations` or `Stop.time` to `Stop.target`; and after the run,
score the final population (`GA.population(ga)`) again several times and
pick by the average rather than trusting `Outcome.best` alone.

## Who owns which genome

The engine recycles genome memory, so some genomes you can see are borrowed.

| you get it from                         | owner                       | lifetime                                       |
| --------------------------------------- | --------------------------- | ---------------------------------------------- |
| `GA.ask(ga)`                            | engine                      | until about two generations later; then reused |
| `Step.best.genome`, `GA.population(ga)` | engine                      | the same                                       |
| `Step.bestEver.genome`                  | engine, never written again | safe to keep                                   |
| `Outcome.best.genome`                   | you                         | a fresh copy                                   |
| `child` passed to `mutate`              | engine, lent to you         | change it freely                               |
| `a`, `b` passed to `crossover`          | engine                      | read only                                      |
| `reuse`                                 | engine, lent to you         | overwrite it freely                            |

To keep a borrowed genome, copy it (`rep.clone(g, undefined)`, or
`.slice()` for a typed array).

A preset representation keeps scratch buffers for its operators, so one
instance must serve only one engine at a time. Call `makeExn` again for a
second engine.

## Errors

| situation                                                                                    | what you get                                                                              |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| bad config to any `make`                                                                     | `[false, ConfigError]`; `makeExn` throws `RangeError` with the `ConfigError` as `cause`   |
| bad literal to a `Stop` constructor or `Async.limit`, empty `until`, `run` without `fitness` | `RangeError` or `TypeError` at the call                                                   |
| `tell` misuse or bad values                                                                  | `[false, "no-pending-batch" \| "length-mismatch" \| "non-finite" \| "invalid-violation"]` |
| NaN/±Infinity fitness or a bad violation inside `run`, `steps`, `runAsync`                   | `RangeError` with `cause` `{ code, generation, index, value }`                            |
| your fitness or operator throws                                                              | the same error, unchanged; the engine stays where it was and can continue                 |

genetic defines no error classes.

## References

- K. Deb, "An efficient constraint handling method for genetic algorithms",
  _Computer Methods in Applied Mechanics and Engineering_ 186 (2000).
- D. E. Goldberg, K. Deb, "A comparative analysis of selection schemes used in
  genetic algorithms", _FOGA_ 1 (1991).
