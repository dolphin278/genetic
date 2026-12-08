# Glossary

The words genetic algorithms use, in plain language. Each entry says what the
word means, gives an everyday picture, and names the part of genetic's API it
maps to. Want to learn more? [learn.md](./learn.md) lists free explainers,
books and papers, ordered from beginner to advanced.

## Plain words and their technical names

The first pages of these docs use the plain word. The rest of the docs, the
API and most books use the technical name.

| plain word                                | technical name                                                                             | in the API                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| a candidate answer                        | [genome](#genome), [individual](#individual)                                               | the value of type `G` you get back         |
| how a candidate answer is written down    | [representation](#representation)                                                          | `representation`, `Representation<G>`      |
| the candidate answers in play right now   | [population](#population)                                                                  | `populationSize`, `GA.population`          |
| score                                     | [fitness](#fitness)                                                                        | `fitness`                                  |
| higher is better, or lower is better      | [sense](#sense)                                                                            | `sense: "maximize"` or `"minimize"`        |
| a rule an answer must obey                | [constraint](#constraint)                                                                  | `violation`                                |
| one round                                 | [generation](#generation)                                                                  | `Step.generation`, `Stop.generations`      |
| scoring one candidate answer              | [evaluation](#evaluation)                                                                  | `Step.evaluations`, `Stop.evaluations`     |
| picking which answers get to have "kids"  | [selection](#selection)                                                                    | `selection`, `genetic/Selection`           |
| mixing two good answers                   | [crossover](#crossover)                                                                    | `crossoverRate`, each preset's `crossover` |
| a small random tweak                      | [mutation](#mutation)                                                                      | `mutationRate`, each preset's `mutation`   |
| keeping the best answers as they are      | [elitism](#elitism)                                                                        | `elitism`                                  |
| when to stop                              | [stop condition](#stop-condition)                                                          | `until`, `genetic/Stop`                    |
| no longer getting better                  | [stagnation](#stagnation)                                                                  | `Stop.stagnation`                          |
| the number that makes a run repeatable    | [seed](#seed)                                                                              | `seed`, `Outcome.seed`                     |
| the whole method                          | [genetic algorithm](#genetic-algorithm), [evolutionary algorithm](#evolutionary-algorithm) | `genetic/GA`                               |
| the best trade-offs between several goals | [Pareto front](#multi-objective-optimization)                                              | `Outcome.front`, `genetic/NSGA2`           |

## Terms, A to Z

### Ask/tell

A way to run the search where you do the scoring yourself. The engine hands
you a batch of candidate answers ("ask"), you score them however you like, and
you hand the scores back ("tell").

**Everyday picture:** a judge at a baking contest who receives a tray of cakes,
tastes them all, then returns a score sheet.

**In genetic:** `GA.ask`, `GA.fitnessBuffer`, `GA.tell`. Use it when scoring
happens on a server, in a queue or in another process. `GA.makeManual` builds
an engine of kind `manual` that you drive only this way; ask/tell also work on
the `sync` engines `GA.make` builds and the `async` ones from `GA.makeAsync`.

### Benchmark problem

A practice problem whose best answer is already known, used to check that a
search method works and to compare methods.

**Everyday picture:** a crossword with the solution printed on the back page.

**In genetic:** the `genetic/Problems` module:

- `Problems.oneMax`: count the 1s in a string of 0s and 1s (best answer: all
  1s). `Problems.leadingOnes` counts the 1s before the first 0.
- `Problems.trap`: a deceptive problem, built so that small improvements lead
  away from the best answer.
- `Problems.sphere`, `Problems.rastrigin`, `Problems.rosenbrock`,
  `Problems.ackley`: functions of real numbers, each with its lowest point
  known. Rastrigin and Ackley have many [local optima](#local-optimum) that
  trap naive searches.
- `Problems.knapsackInstance`: the [knapsack problem](#knapsack-problem).
- `Problems.berlin52`: a [travelling salesman problem](#travelling-salesman-problem)
  over 52 places in Berlin, best tour length 7542.

**Also called:** test problem, test function, OneMax, deceptive problem,
deceptive.

### Best-ever

The best candidate answer seen at any point in the run, as opposed to the best
one in the current round. With [elitism](#elitism) they are usually the same;
without it, a good answer can be lost from the population while best-ever
keeps it.

**Everyday picture:** a personal record. Today's run may be slower, but the
record stands.

**In genetic:** `Step.bestEver` (and `Step.improved`, true when it changed this
round), `Step.best` (best of this round), `Outcome.best` (the final best-ever,
copied for you to keep).

### Bit string

A candidate answer written as a fixed-length row of 0s and 1s. Each position is
a yes/no decision: is this item packed, is this switch on.

**Everyday picture:** a row of light switches.

**In genetic:** `genetic/BitString` (`BitString.makeExn({ length })`), stored
as a `Uint8Array`.

### Child

A new candidate answer made from one or two [parents](#parent) by
[crossover](#crossover) and [mutation](#mutation).

**Everyday picture:** a new recipe that takes the sauce from one dish and the
filling from another.

**Also called:** offspring.

**In genetic:** the `child` argument of `mutate` and the return value of
`crossover` in a [representation](#representation).

### Constraint

A rule an answer must obey, separate from how good it is. A packing plan must
fit in the bag; a timetable must not put one teacher in two rooms.

**Everyday picture:** "dinner must be under 30 euros" is a constraint; "the
tastier the better" is the score.

**In genetic:** a `violation(genome)` function in the config. It returns 0 when
the rule is obeyed and a positive amount (for example, kilograms over the
limit) when it is broken. See [feasible](#feasible) for how such answers are
ranked.

### Convergence

The population becoming more and more alike as the search settles on one
region of answers. Convergence on a good answer is the goal; **premature
convergence** is settling too early, on a mediocre answer, before the search
has looked around enough.

**Everyday picture:** a group choosing a restaurant. Agreeing is good; agreeing
on the first place anyone named, without looking at the others, is premature.

**In genetic:** watch `Step.stdev` (spread of the scores) shrink. Raise
`populationSize`, weaken [selection pressure](#selection-pressure) or allow
more [mutation](#mutation) when it happens too early. A
[CMA-ES](#evolution-strategy) engine detects the end of its own search:
`GA.converged` turns true and the run stops with `converged`.

**Also called:** premature convergence (the failure mode).

### Crowding distance

How much room an answer has to itself on the
[Pareto front](#multi-objective-optimization): the gap between its two
neighbours, added up over the scores. When there is room for only some of the
trade-offs, NSGA-II keeps the ones with more space around them, so the front
stays spread out instead of bunching in one spot.

**Everyday picture:** thinning seedlings: pull the ones that stand too close
and the bed stays evenly covered.

**In genetic:** used inside `genetic/NSGA2`; there is nothing to set.

### Crossover

Making a new candidate answer by mixing parts of two good ones.

**Everyday picture:** two cooks each have a good chili recipe; you take the
beans and spices from one and the meat and cooking time from the other.

**In genetic:** `crossoverRate` is the chance a child is made by crossover
(default 0.9; otherwise it is a copy of one parent). Each preset chooses how to
mix:

- `genetic/BitString`: `uniform` (each position from either parent, default),
  `one-point`, `two-point` (cut the strings and swap the pieces).
- `genetic/RealVector`: `sbx` (simulated binary crossover, default: children
  near the parents), `blend` (anywhere in and around the box the parents span),
  `uniform`.
- `genetic/Permutation`: `ox` (order crossover, default), `pmx` (partially
  mapped), `cx` (cycle). All three keep every item exactly once.

**Also called:** recombination, mixing.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Deterministic

Giving the same result every time for the same input. genetic is
deterministic for a given [seed](#seed): the same config and seed print the
same bytes on Node, Bun and a native build.

**Everyday picture:** a shuffled deck that you can shuffle again into exactly
the same order because you wrote down how you shuffled it.

**In genetic:** see [determinism.md](./determinism.md).

### Diversity

How different the candidate answers in the population are from one another.
Diversity lets the search keep exploring; losing it means
[convergence](#convergence).

**Everyday picture:** a brainstorm with people from different backgrounds
produces more distinct ideas than a room of clones.

**In genetic:** `Step.stdev` and `Step.mean` against `Step.best` give a rough
reading.

### Elitism

Copying the best few candidate answers into the next round unchanged, so the
best answer found so far is never lost.

**Everyday picture:** a sports team keeps its top players for next season while
it tries out new ones.

**In genetic:** `elitism` (default 1, the single best). The members copied are
called **elites**. With `replacement: "plus"` the best always survive, and setting
`elitism` as well is a config error.

**Also called:** elites.

### Evaluation

Scoring one candidate answer: one call of your [fitness](#fitness) function.
Evaluations are usually the expensive part, so a budget is often counted in
them.

**Everyday picture:** one taste test.

**In genetic:** `Step.evaluations`, `Outcome.evaluations`,
`Stop.evaluations(n)`.

### Evolution strategy

A family of evolutionary methods for real-number problems that rely mostly on
[mutation](#mutation) and adapt how big each tweak is as they go. CMA-ES is
the best-known member; it learns which directions are promising.

**Everyday picture:** tuning a radio: big turns of the dial while you are far
off, small ones as the station comes in.

**In genetic:** `genetic/CMAES` is CMA-ES
([how to use it](./representations.md#cma-es-for-real-vectors));
`replacement: "plus"` is the (μ+μ) survivor rule from this family. See
[learn.md](./learn.md) for the CMA-ES tutorial.

**Also called:** evolution strategies, ES, CMA-ES.

### Evolutionary algorithm

Any search method that keeps a population of candidate answers and improves it
round by round through selection and random variation. Genetic algorithms,
[evolution strategies](#evolution-strategy) and
[genetic programming](#genetic-programming) are all evolutionary algorithms.

**Everyday picture:** a plant breeder: plant many seeds, keep the best plants,
cross them, repeat.

**Also called:** evolutionary computation (the field), EA.

**In genetic:** `genetic/GA` is one.

### Exploration and exploitation

Two pulls every search balances. **Exploration** is trying new, different
answers in case something better is out there. **Exploitation** is refining
the good answers you already have.

**Everyday picture:** at a restaurant you love, ordering your usual
(exploitation) or something new on the menu (exploration).

**Also called:** exploration, exploitation.

**In genetic:** stronger [selection pressure](#selection-pressure) and more
[elitism](#elitism) exploit; a larger `populationSize` and more
[mutation](#mutation) explore.

### Feasible

A candidate answer that obeys every [constraint](#constraint) (its violation is
0). One that breaks a rule is **infeasible**. genetic ranks answers by Deb's
**feasibility rules**: every feasible answer beats every infeasible one,
feasible answers compare by score, infeasible ones by how badly they break the
rules. There are no penalty weights to tune.

**Everyday picture:** in a job search, a candidate who lacks the required visa
is out no matter how strong the interview; among those with a visa, the best
interview wins.

**In genetic:** `Step.feasible` counts feasible members; `Stop.target` fires
only on a feasible answer. See [concepts.md](./concepts.md#constraints-feasibility).

**Also called:** infeasible (the opposite), feasibility, feasibility rules.

### Fitness

The score of a candidate answer: a number saying how good it is. You write the
**fitness function** that computes it; it is the only place your problem enters
the search.

**Everyday picture:** a judge's score card.

**In genetic:** `fitness: (genome) => number` in the config, with
[sense](#sense) saying whether higher or lower is better. Results report it as
`Step.best.fitness` and `Outcome.best.fitness`.

**Also called:** fitness function, objective, objective function, score, cost
(when lower is better).

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Fitness landscape

A picture of all possible answers laid out like terrain, with each answer's
score as its height. Searching means walking this terrain looking for the
highest peak (or lowest valley). Rugged landscapes with many hills are hard;
smooth ones with one hill are easy.

**Everyday picture:** hiking in fog, trying to reach the highest summit when you
can only see the ground near your feet.

**Also called:** landscape, search landscape.

### Gene

One position in a candidate answer: one bit of a [bit string](#bit-string),
one number of a [real vector](#real-vector), one slot of a
[permutation](#permutation).

**Everyday picture:** one ingredient line in a recipe.

**In genetic:** per-gene settings such as the bit-flip `rate` (default
1/length).

**Also called:** allele (the value a gene holds), locus (a gene's position).

### Generation

One round of the search: pick parents, make children, score them, decide who
stays. Generation 0 is the starting population, scored.

**Everyday picture:** one season in a breeding programme.

**In genetic:** `Step.generation`, `GA.generation`, `Stop.generations(n)`.

**Also called:** round, iteration.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Generational replacement

The default rule for who survives a round: the children replace the whole
population except the [elites](#elitism). The alternative is
[plus replacement](#plus-replacement).

**Everyday picture:** a school year: the class moves on and a new class takes
its place, except a few who stay to help.

**In genetic:** `replacement: "generational"` (the default).

**Also called:** generational.

### Genetic algorithm

A search method inspired by evolution: keep a population of candidate answers,
let the better ones have "children" by mixing and tweaking them, and repeat.
Useful when there are far too many possible answers to try them all and no
formula leads straight to the best one.

**Everyday picture:** a plant breeder: plant many seeds, keep the best plants,
cross them, repeat.

**In genetic:** `genetic/GA`. John Holland introduced the idea in the 1970s;
[learn.md](./learn.md) has the history.

**Also called:** GA.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Genetic programming

An evolutionary method where the candidate answers are programs (or formulas,
or drawings) rather than fixed-length lists. Recent systems such as
AlphaEvolve use language models to write the [mutations](#mutation).

**Everyday picture:** breeding recipes that are whole cooking procedures, not
just ingredient amounts.

**In genetic:** possible through a custom [representation](#representation)
(see `examples/custom-genome.ts`); no tree genome is built in.

**Also called:** GP.

### Genome

One candidate answer, in the form the search works on.

**Everyday picture:** a recipe card: the written-down version of a dish.

**In genetic:** a value of your type `G`: a `Uint8Array` for a bit string, a
`Float64Array` for a real vector, an `Int32Array` for a permutation, or
anything you define. The engine never looks inside it; it only passes it to
your [representation](#representation) and [fitness](#fitness) functions.

**Also called:** candidate answer, candidate solution, solution, chromosome,
genotype.

### Hill climbing

The simplest search: keep one candidate answer, try a small random tweak, and
keep the tweak only if the score improves. Fast, but it stops at the first
[local optimum](#local-optimum) it climbs. A genetic algorithm adds a
population and mixing to get past such peaks.

**Everyday picture:** walking uphill in fog, always taking the step that goes
up, and stopping when no step does.

**Also called:** hill climber, local search.

### Individual

One member of the [population](#population): a [genome](#genome) together with
its score.

**Everyday picture:** one contestant, with their score on the board.

**In genetic:** `Scored<G>` (`genome`, `fitness`, `violation`), as returned by
`GA.population`.

**Also called:** member.

### Initial population

The candidate answers the search starts from. Normally random; you can also
start from answers you already know are decent.

**Everyday picture:** the first batch of seeds a breeder plants.

**In genetic:** `initial` in the config (the rest are made by `create` in the
[representation](#representation)).

### Invalid

A candidate answer whose score could not be computed, such as NaN or infinity.

**Everyday picture:** a contest entry that arrived broken; it gets last place.

**In genetic:** by default (`nonFinite: "error"`) an invalid score stops the run
with an error. With `nonFinite: "worst"` it ranks last and is counted in
`Step.invalid`.

### Knapsack problem

Choose which items to pack so the total value is as high as possible without
going over a weight limit. A classic test of [constraints](#constraint).

**Everyday picture:** packing a carry-on bag for a trip.

**In genetic:** `Problems.knapsackInstance`, `Problems.knapsackValue`,
`Problems.knapsackExcess`, and `examples/knapsack.ts`.

**Also called:** knapsack.

### Local optimum

An answer better than every answer a small change away, but not the best
answer overall (that is the **global optimum**). Simple searches that only ever
take small uphill steps get stuck on local optima; a population, mixing and
random tweaks help escape them.

**Everyday picture:** the top of a foothill. Every step goes down, yet the real
mountain is over there.

**Also called:** global optimum (the best overall), optimum, local optima.

### Metaheuristic

A general-purpose search strategy that does not depend on the details of your
problem: genetic algorithms, evolution strategies and many others. You supply a way to score answers; the metaheuristic supplies the
search.

**Everyday picture:** a general method for finding things in an unfamiliar
house, as opposed to knowing where your own keys are.

**Also called:** heuristic search.

### Multi-objective optimization

Optimizing several scores at once that pull against each other, such as cost
and speed. There is no single best answer, only a set of trade-offs where you
cannot improve one score without worsening another (the **Pareto front**). An
answer that is at least as good on every score and better on one **dominates**
the other. NSGA-II is the classic genetic algorithm for it.

**Everyday picture:** choosing a flight: cheapest, fastest and fewest stops
rarely come in one ticket.

**In genetic:** `genetic/NSGA2`: `sense` is a list, `fitness` returns one
number per entry and the result is `Outcome.front`
([Several goals at once](./multi-objective.md)).

**Also called:** multi-objective, NSGA-II, Pareto, Pareto front, dominance.

### Mutation

A small random tweak to a candidate answer. It brings in variety that mixing
alone cannot create.

**Everyday picture:** adding a pinch of a new spice to a recipe to see what
happens.

**In genetic:** `mutationRate` is the chance a child is tweaked (default 1).
Each preset chooses how:

- `genetic/BitString`: `flip` (flip each bit with chance `rate`, default
  1/length).
- `genetic/RealVector`: `polynomial` (default; small moves are likely, large
  ones possible) or `gaussian` (a bell-curve sized move, `sigma` sets the size).
  Moves that leave the allowed range are brought back by
  [repair](#repair).
- `genetic/Permutation`: `inversion` (reverse a stretch, default), `swap` (two
  items trade places), `insert` (move one item), `scramble` (shuffle a
  stretch).

**Also called:** tweak, small random change.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Operator

One of the functions that make new answers from old ones: [crossover](#crossover)
and [mutation](#mutation) (sometimes [selection](#selection) is counted too).

**Everyday picture:** kitchen techniques: combining, seasoning.

**In genetic:** `create`, `clone`, `crossover` and `mutate` in a
[representation](#representation).

**Also called:** variation operator, genetic operator.

### Parent

A candidate answer chosen by [selection](#selection) to make a
[child](#child).

**Everyday picture:** the two dishes whose recipes you combine.

### Permutation

A candidate answer that is an ordering of items, each used exactly once: a
delivery route, a schedule, a seating plan.

**Everyday picture:** the order you visit errands on a Saturday.

**In genetic:** `genetic/Permutation` (`Permutation.makeExn({ size })`),
stored as an `Int32Array` of 0..size-1; `Permutation.isPermutation` checks one.

### Plus replacement

A survivor rule where parents and children compete together and only the best
of both groups stay. The best answer can never be lost. Written (μ+μ) or
(mu+mu) in the literature, from [evolution strategies](#evolution-strategy).

**Everyday picture:** open try-outs where current team members and new
applicants compete for the same places.

**In genetic:** `replacement: "plus"`.

**Also called:** (μ+μ), mu plus mu, plus.

### Population

The set of candidate answers in play at one time. Larger populations look at
more of the possibilities each round but cost more per round.

**Everyday picture:** all the plants in a breeder's field this season.

**In genetic:** `populationSize` (required; 100 is a fine start),
`GA.population`.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Progress report

Regular status lines while a long search runs: the current round, how many
answers have been scored, the best score so far and when it last improved,
scorings per second, and an estimated time left when the run has a round,
scoring or time limit. The last line says why the run stopped.

**Everyday picture:** the progress bar and "time remaining" of a file download.

**In genetic:** `genetic/Progress`. Pass `Progress.reporter()` as the options of
`GA.run` or `GA.runAsync`, or combine it with your own hooks via `GA.hooks`. It writes to stderr: readable lines (`"text"`) in a
terminal, JSON Lines (`"jsonl"`) otherwise; `format: "auto"` (the default)
picks between them. "breaks rules by N" in a line means the best answer still
breaks must-rules ([constraint](#constraint)); "improved by N in last 10
rounds" is the recent gain, and "no gain" a stall
([stagnation](#stagnation)).

### Real vector

A candidate answer that is a fixed-length list of real numbers, each within
its own lower and upper bound: settings, dimensions, weights.

**Everyday picture:** the dials on a mixing desk, each with its own range.

**In genetic:** `genetic/RealVector` (`RealVector.makeExn({ lower, upper })`,
`RealVector.box`), stored as a `Float64Array`.

### Repair

Bringing an answer that has stepped outside the allowed range back inside.

**Everyday picture:** a ball bouncing off the wall of a court (`reflect`), or
stopping at the wall (`clamp`).

**In genetic:** `repair: "reflect"` (default) or `"clamp"` in
`genetic/RealVector`.

### Representation

How a candidate answer is written down, plus the rules for making, copying,
mixing and tweaking one. Choosing a good representation is usually the most
important design decision.

**Everyday picture:** the format of a recipe card, and the rules for writing a
new card from two old ones.

**In genetic:** `Representation<G>`, four functions: `create`, `clone`,
`crossover`, `mutate`. The presets `genetic/BitString`, `genetic/RealVector`
and `genetic/Permutation` build one; `Representation.check` tests your own.
See [representations.md](./representations.md).

**Also called:** encoding.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Schema

In the theory of genetic algorithms, a pattern shared by many bit strings, such
as "starts with 1, ends with 0". Holland's schema theorem explains why short,
good patterns spread through the population. The plural is **schemata**.

**Everyday picture:** "any recipe with garlic and lemon" describes many dishes
at once.

**Also called:** schemata, building block.

### Search space

The set of all possible candidate answers. Even modest problems have
astronomically many: 100 yes/no choices give 2¹⁰⁰ (about 10³⁰) combinations,
far beyond trying each one.

**Everyday picture:** every possible combination of a bicycle lock, but with
billions of dials.

**Also called:** solution space.

### Seed

The starting number for the random choices a run makes. The same seed with
the same settings replays the same run exactly.

**Everyday picture:** the number printed on a crossword so two people can solve
the same puzzle.

**In genetic:** `seed` in the config (a `bigint`). Leave it out and genetic
picks one (`Random.entropySeed`) and reports it as `Outcome.seed` and
`GA.seed`, so any run can be replayed.

### Selection

Choosing which candidate answers get to be [parents](#parent). Better answers
are picked more often, but not always, so weaker ones with useful parts still
get a chance.

**Everyday picture:** choosing which dogs to breed from at a kennel.

**In genetic:** `selection` in the config, built with `genetic/Selection`:

- `Selection.tournament(size)` (default, size 2): draw `size` answers at
  random, keep the best. Like a quick playoff.
- `Selection.truncation(fraction)`: pick at random from the top `fraction`.
- `Selection.rank(pressure)`: chance by position in the ranking, not by score.
- `Selection.roulette()`: chance in proportion to how much better than the
  worst an answer scores, like a wheel with bigger slices for better answers.

**Also called:** parent selection, tournament, tournament selection, roulette,
roulette selection, truncation selection, rank selection.

**Learn more:** the first item of
[learn.md](./learn.md#start-here-no-background-needed), a free chapter that
builds a genetic algorithm step by step in JavaScript.

### Selection pressure

How strongly selection favours the best answers. High pressure improves
quickly but risks [premature convergence](#convergence); low pressure keeps
[diversity](#diversity) but improves slowly.

**Everyday picture:** a strict versus a lenient admissions office.

**In genetic:** a larger tournament `size`, a smaller truncation `fraction` or
a rank `pressure` closer to 2 all raise it.

### Sense

Whether a higher or a lower score is better.

**Everyday picture:** points in basketball (higher wins) versus strokes in golf
(lower wins).

**In genetic:** `sense: "maximize"` or `sense: "minimize"`; required, so the
engine never guesses. Internally every score is turned into a lower-is-better
number, so negative scores work under either sense.

### Stagnation

The best answer has stopped improving for a while. Often a sign to stop, or to
add more variety.

**Everyday picture:** a diet where the scale has not moved in weeks.

**In genetic:** `Stop.stagnation(g, epsilon)` stops the run when the
[best-ever](#best-ever) has not improved by more than `epsilon` for `g`
generations.

**Also called:** plateau.

### Stop condition

The rule for when the search ends. A genetic algorithm has no built-in moment
when it knows it has the best answer, so you decide.

**Everyday picture:** "stop searching for a flat when I find one under budget,
or after three weekends, whichever comes first."

**In genetic:** the `until` list; the run stops when any condition fires, and
`Outcome.stopReason` names it:

- `Stop.generations(n)`: after `n` rounds.
- `Stop.evaluations(n)`: before the round that would pass `n` scorings, so
  the run never scores more than `n` (generation 0 always runs).
- `Stop.target(f)`: when a feasible answer reaches score `f`.
- `Stop.stagnation(g)`: see [stagnation](#stagnation).
- `Stop.time(ms)`: after `ms` milliseconds by the config `clock`.

Three more reasons have no constructor: `hook` (your `onStep` returned
`"stop"`), `aborted` (the `signal` given to `GA.run` or `GA.runAsync` fired)
and `converged` (a [CMA-ES](#evolution-strategy) search collapsed and can make
no further progress).

**Also called:** termination criterion, budget.

### Travelling salesman problem

Find the shortest route that visits every city once and returns home. With 52
cities there are about 10⁶⁶ possible routes.

**Everyday picture:** planning a delivery round.

**In genetic:** `Problems.berlin52`, `Problems.tourLength`,
`Problems.distanceMatrix`, and `examples/tsp-berlin52.ts`, solved with a
[permutation](#permutation).

**Also called:** TSP, travelling salesman.
