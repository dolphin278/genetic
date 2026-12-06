# What you can solve with genetic

Six everyday problems, each one a short program you can run. Every program
starts with the problem in plain words, counts how many possible answers there
are, shows the search improving round by round, prints the answer it found and
ends with other problems of the same shape.

They all follow one recipe:

1. Say what a **candidate answer** looks like: a packing, a route, a rota.
2. Say how to **score** an answer, and whether a higher or lower score is
   better.
3. Let genetic hold a few dozen to a few hundred candidate answers, keep the
   better ones, **mix two good answers** into new ones, make **small random
   tweaks**, and repeat for many **rounds**.

None of the programs tells the search how to solve its problem. It only scores
the answers the search proposes. That is why the recipe carries over to your
own problems: if you can score an answer, you can search for a good one.
[Make it yours](#make-it-yours) shows the smallest program of that shape, with
the lines to change marked.

Each section ends with a short "Under the hood" note that names the technical
terms and API parts the program uses, linked to the [glossary](./glossary.md).
Skip those notes on a first read.

## Running them

The programs ship with the package, in `node_modules/genetic/examples/`
(with `stories/`, and the `visual/` helpers they import). You need Node.js
22.18 or later, or Bun. 1.0 is not on npm yet (`npm install genetic` still
gives 0.3.1): the [README's "Try it"](../README.md#try-it) builds it from the
`v1-rewrite` branch into a new project. There, Bun runs the programs in
place:

```sh
bun node_modules/genetic/examples/stories/delivery.ts
```

Node.js refuses to run TypeScript from inside `node_modules`
(`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so copy them out first,
into a folder of your project marked as ES modules:

```sh
cp -R node_modules/genetic/examples genetic-examples
echo '{ "type": "module" }' > genetic-examples/package.json
node genetic-examples/stories/delivery.ts
```

They import `genetic/<Module>`, so they find the installed package from
there. A clone of the repository works too: `git clone -b v1-rewrite
https://github.com/dolphin278/genetic.git && cd genetic && npm install &&
npm run build && node examples/stories/delivery.ts` (that `npm install`
also fetches the build and test tools, about 600 MB).

Each program reports its progress as it searches, in one of two places.
Packing, delivery and shifts print their progress lines in the normal output
(stdout), with the result and without timings, so `node
examples/stories/packing.ts > packing.txt` saves the whole transcript and the
error stream (stderr) stays empty. The scale, pole and picture programs
print only the result to stdout and a live report to stderr:
`> result.txt` saves the result, and the report still shows in the terminal.

Add `--html delivery.html` to also write a page with charts, or
`--svg delivery.svg` for the picture alone.
Both files work offline and follow your light or dark theme. Without these
flags nothing is written. Each program also works with `bun` in place of
`node`, and what it prints to stdout is the same, byte for byte.

The times below are for Node.js on an Apple M1 Pro laptop.

## Pack the car

You are going camping. You have 60 things you would like to bring and 400
litres of boot and roof box. Each thing takes some space and has a score for
how much you would miss it, from 1 to 100. Which things go in, so the total
score is as high as possible and everything still fits?

**Why not try them all?** Each thing is either in or out, so there are
2 × 2 × … (60 times) = 1,152,921,504,606,846,976 packings. A computer checking
a billion a second would need 36 years.

**What genetic did:** it kept 200 candidate packings and stopped when the best
had not improved for 150 rounds. After 295 rounds and 58,905 packings scored
(about one in every 20 trillion), its best packing scored 2085 and used 398 of
the 400 litres. A shortcut that works only for this exact puzzle proves 2085
is the best possible score, and the program prints that check. The whole run
takes about a fifth of a second. Every score is a multiple of 5, so a search
that stops short misses by at least 5 points: with seeds 1 to 10, six runs
reach 2085 and four stop at 2080. The check line then says how close it got.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-packing-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-packing.svg" width="360" alt="Every item as a bar of its size in litres, with its score: 47 packed items in blue, from the tent and first-aid kit down to the road atlas, and 13 items left at home in grey, such as the cool box and the inflatable kayak.">
</picture>

```sh
node examples/stories/packing.ts --html packing.html
```

**The same shape:** which projects to fund from a fixed budget; which features
fit in the next release; which parcels to load into a truck with a weight
limit; which ads to run in a fixed amount of airtime.

**Under the hood:** a packing is a [bit string](./glossary.md#bit-string)
(`genetic/BitString`, one 0 or 1 per thing). The score is the
[fitness](./glossary.md#fitness), maximised. The space limit is a
[constraint](./glossary.md#constraint): `violation` returns the litres over
400, and any packing that fits ranks above every packing that does not
([feasible](./glossary.md#feasible)). The run stops on
[stagnation](./glossary.md#stagnation). This is the
[knapsack problem](./glossary.md#knapsack-problem).

## Plan a delivery round

A van leaves the depot in the made-up town of Fernhill, stops once at each of
39 addresses (the bakery, the school, the vet…) and comes back. In which order
should it visit them so the drive is as short as possible?

**Why not try them all?** The first stop can be any of 39 places, the next any
of the 38 left, and so on, halved because a route driven backwards has the
same length. That is a 47-digit number of routes, about 10<sup>46</sup>. A
computer checking a billion a second would need about 23 billion billion times
the age of the universe.

**What genetic did:** the best of 200 random routes was 126 km. After 1,042
rounds and 208,600 routes measured, the best was 43 km, in about a quarter
of a second. The terminal shows a text map of the first route and the last
one, and the stops in order.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-delivery-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-delivery.svg" width="400" alt="Four maps of the same 39 addresses. Round 0: a tangle of crossing lines, 126 km. Round 50: 73.1 km. Round 200: 53.7 km. Final, round 1042: a clean loop, 43 km.">
</picture>

```sh
node examples/stories/delivery.ts --html delivery.html
```

**The same shape:** a technician's or nurse's daily round of home visits; the
order a warehouse picker walks the shelves; the path of a drill or laser
cutter over a sheet; a school-bus or rubbish-truck route.

**Under the hood:** a route is a [permutation](./glossary.md#permutation)
(`genetic/Permutation`), an ordering of the 40 places. Two routes are mixed
with order crossover (`"ox"`), and the small tweak reverses one stretch of the
route (`"inversion"` [mutation](./glossary.md#mutation)). Parents compete with
their children for a place in the next round
([plus replacement](./glossary.md#plus-replacement)). This is the
[travelling salesman problem](./glossary.md#travelling-salesman-problem).

## Write a week of shifts

A small cafe opens 7 days a week in three shifts (morning, midday, evening),
and each shift needs 2 of its 8 staff. Some rules must never be broken: nobody
works when they said they can't, every shift has someone with the keys, nobody
works all three shifts of a day, and nobody closes in the evening and opens
again the next morning. Other rules are wishes: give everyone close to the
number of shifts they asked for, avoid shifts people dislike, and avoid a
morning plus an evening with a long gap in between.

**Why not try them all?** Each shift can go to any of 28 pairs of people, and
there are 21 shifts: 28 × 28 × … (21 times), a 31-digit number of rotas. A
computer checking a billion a second would need 5,640 times the age of the
universe.

**What genetic did:** the best random rota broke 11 must-rules. By round 16
it broke none. By round 212 it met every wish too, and the search stopped
after 300 more rounds without improving: 102,088 rotas scored in about a
third of a second. The terminal prints the finished rota and each
person's shifts next to what they asked for. Results vary by seed: over seeds
1 to 10, every must-rule held by round 12 to 29, and the final rota missed
the wishes by 1 to 9 points. The program uses seed 14, one of the better
runs.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-shifts-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-shifts.svg" width="400" alt="The week's rota as a 7-by-3 grid of names, an asterisk marking who has keys, and a chart of broken must-rules falling from 11 in round 0 to 0 by round 16.">
</picture>

```sh
node examples/stories/shifts.ts --html shifts.html
```

**The same shape:** nurse, call-centre or shop rotas; school or university
timetables; booking meeting rooms or sports pitches for a league; assigning
volunteers to tasks at an event; planning which machine runs which job in
which hour.

**Under the hood:** the rota is a custom
[representation](./glossary.md#representation) written in the example (a
`Representation<Int32Array>`: how to make, copy, mix and tweak a rota). For
your own rota, a simpler start needs no custom code: one yes/no per (person,
shift) as a [bit string](./glossary.md#bit-string) (`genetic/BitString`),
with the must-rules counted in `violation`. The must-rules are counted by
`violation`, so a rota that breaks one always ranks below one that breaks
none; the wishes are the [fitness](./glossary.md#fitness), minimised. In the progress lines, "breaks
rules by N" means N must-rules are still broken
([constraint](./glossary.md#constraint)).

## Paint a picture with 50 circles

You have a small picture (a 32 × 32 smiley) and a box of 50 tinted,
see-through paper circles. Where should each circle go, how big and how dark
should it be, so that the stack looks as much like the picture as possible?

**Why not try them all?** Each circle has 32 × 32 positions, about 10 sizes, 16
shades and 4 levels of see-through: 655,360 ways to place one circle. For 50
circles that is 655,360<sup>50</sup>, a 291-digit number.

**What genetic did:** the search kept 50 candidate stacks for 3,000 rounds.
Nobody told it where the eyes are; the score alone, how alike the stack and
the picture look, pulled the circles into place. The best stack went from 68.8%
alike to 95.9% alike, after 150,050 stacks scored in about 3.6 seconds. The
terminal draws the picture and the best stack at rounds 0, 100, 1,000 and
3,000 with characters. Results vary by seed: over seeds 1 to 10 the start
was 67.4% to 73% alike and the end 89.2% to 95.9%. The program uses seed 5,
the best of those ten.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-picture-from-shapes-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-picture-from-shapes.svg" width="408" alt="The target smiley, then the best stack of circles at rounds 0, 100, 1,000 and 3,000: random grey blobs become a recognisable smiley.">
</picture>

```sh
node examples/stories/picture-from-shapes.ts --html shapes.html
```

**The same shape:** squeezing an image or icon into a few dozen shapes for a
tiny file; arranging tiles, stickers or plants to match a sketch; setting the
brightness of each lamp in a room to match a lighting plan; tuning the
settings of a drawing program to match a reference.

**Under the hood:** a stack is a [real vector](./glossary.md#real-vector)
(`genetic/RealVector`): position, size, shade and see-through level of every
circle as numbers within bounds. The likeness is the
[fitness](./glossary.md#fitness).

## Balance a pole on a cart

Balance a broom upright on your palm. Here the palm is a cart on a 4.8 m track
that can push left or right, and the broom is a 1 m pole on a hinge. A small
"brain" looks at four numbers (where the cart is, how fast it moves, how far
the pole leans, how fast it tips) and decides how hard to push. The brain is
25 dials. Which dial settings keep the pole up?

**Why not try them all?** With each dial limited to 201 positions that is
201<sup>25</sup>, about 3.8 × 10<sup>57</sup> settings, and each one needs a
full simulation to score. Nobody writes down the right pushes either: there
is only a score, the seconds the pole stays up over four 20-second tests with
a gust of wind halfway. Each second counts in full with the cart at the centre
of the track, less the further the cart drifts, and nothing at the ends. The
score is out of 80, a ceiling no brain reaches, because two of the tests start
with the cart off-centre.

**What genetic did:** with 50 candidate brains for 100 rounds, the best score
went from 3.9 to 78.2, after 4,950 brains were tested, in about two thirds of a
second. The best brain of round 0 lets the pole fall within a third of a
second; the final brain keeps it up for all 20 seconds, near the centre of the
track, and recovers from the gust. The terminal plays both as a text film.
Results vary by seed: over seeds 1 to 10 the best random brain scored 3.4 to
36.3, and the best after 100 rounds 77.7 to 78.2. The program uses seed 1.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-balance-a-pole-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-balance-a-pole.svg" width="416" alt="A cart on a track with a pole on a hinge, leaning right, with the 12-degree fall limits dashed; the best score per round climbing from 3.9 to 78.2 out of 80; and the pole's lean over 20 seconds for the best brain of round 0 and of round 100. The first brain's pole falls within a third of a second. The final brain's pole stays near upright, swings when the gust hits at 10 seconds and settles again.">
</picture>

```sh
node examples/stories/balance-a-pole.ts --html pole.html
```

**The same shape:** a thermostat or oven controller that should reach a
temperature without overshoot; a drone, robot arm or self-parking car in a
simulator; the timing of traffic lights in a traffic simulation; the strategy
of a game bot, scored by games won.

**Under the hood:** the 25 dials are a [real vector](./glossary.md#real-vector)
(`genetic/RealVector`, each dial between −2 and 2), and the seconds up are the
[fitness](./glossary.md#fitness), maximised. Searching for the weights of a
small neural network this way, with no gradient, is called neuroevolution;
[learn.md](./learn.md) lists a paper that scales it up (Salimans et al.).

## Read a wobbling scale early

You step on an old spring scale and the needle swings past your weight, back,
and past it again, slowly settling. You only have the first 3 seconds of
readings: 20 a second, a bit noisy, and three of them junk because your foot
slipped. Where will the needle stop?

Physics says a swinging needle follows one formula with five unknown numbers
(the weight, how far it swings, how fast the swing calms down, how fast it
swings, and where in the swing it started). Find the five numbers and the
weight is the answer, seconds before the needle gets there.

**Why not try them all?** On a fine grid (weight and swing to 0.1 kg, the
other three to two decimals) there are 99,310,245,724,879 combinations, each compared with 60
readings. Comparing a billion readings a second would take about 69 days. And there
is no school recipe for these numbers, the way there is for fitting a straight
line.

**What genetic did:** with 100 candidate curves, it scored 29,800 curves in
about a quarter of a second. The curve it found settles at 72.1 kg; the
made-up truth the readings came from is 72.4 kg. The average of all readings
says 71 kg and the last reading says 73.3 kg. The score adds plain distances
rather than squared ones, so the three junk readings cannot drag the curve
towards them: choosing the scoring rule is up to you.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="https://github.com/dolphin278/genetic/raw/master/docs/img/story-guess-the-formula-dark.svg">
<img src="https://github.com/dolphin278/genetic/raw/master/docs/img/story-guess-the-formula.svg" width="400" alt="Scale readings in kilograms over 3 seconds with three junk points far below, the fitted curve through the rest, and its dashed forecast to 6 seconds settling at 72.1 kg.">
</picture>

```sh
node examples/stories/guess-the-formula.ts --html scale.html
```

**The same shape:** predicting when a cooling drink, a charging battery or a
rising dough levels off; fitting a growth curve to early sales or sign-ups to
see where they top out; finding the settings of a model of a heater or a motor
from a short test run; calibrating a sensor from a few noisy measurements.

**Under the hood:** the five numbers are a
[real vector](./glossary.md#real-vector) (`genetic/RealVector`) with a lower
and upper bound each. The total miss over all 60 readings (the sum of plain
distances, in kg) is the [fitness](./glossary.md#fitness), minimised; the
program divides it by 60 only to print the average miss per reading.

## Make it yours

The stories are long because they print maps, films and pictures. The search
itself is a few lines. This program seats 40 wedding guests at 5 tables of 8
so that the 15 couples sit together and 16 pairs of relatives sit apart: about
6.4 × 10<sup>23</sup> ways to split the guests, two million years at a billion
a second. It has no picture code, so you can copy it as it is and change the
three numbered parts: (1) what an answer is, (2) how to score it, (3) when to
stop.

Save it as `seating.ts` in a folder set up as in the
[README's "Try it"](../README.md#try-it) and run `node seating.ts` (Node.js
22.18 or later) or `bun seating.ts`. The plan goes to the normal output
(stdout); the live progress report goes to the error stream (stderr), so
`node seating.ts > plan.txt` saves only the plan. With stderr sent to a file,
the report is one JSON record per line; [progress.md](./progress.md) explains
its fields. The package ships the same program as
[`examples/seating.ts`](https://github.com/dolphin278/genetic/blob/master/examples/seating.ts)
(`node_modules/genetic/examples/seating.ts`), plus a fingerprint line for the
repository's own tests.

<!-- @run -->

```ts
import * as GA from "genetic/GA";
import * as Permutation from "genetic/Permutation";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";

const GUESTS = 40;
const SEATS = 8; // per table
type Pair = readonly [number, number];
/** Pairs who must share a table: guests 0-29 are 15 couples, 0 and 1, 2 and 3, ... */
const together: readonly Pair[] = Array.from({ length: 15 }, (_, i): Pair => [2 * i, 2 * i + 1]);
/** Pairs who must not share a table. */
// prettier-ignore
const apart: readonly Pair[] = [
  [0, 2], [0, 30], [1, 31], [4, 6], [4, 32], [8, 10], [12, 33], [14, 34],
  [16, 18], [20, 35], [22, 24], [26, 36], [30, 31], [32, 33], [37, 38], [38, 39],
];

/** The table (0-4) of every guest, when `order` is read 8 seats at a time. */
function tables(order: Int32Array): Int32Array {
  const table = new Int32Array(GUESTS);
  for (let seat = 0; seat < GUESTS; seat++) table[order[seat]!] = Math.floor(seat / SEATS);
  return table;
}

// 2. How to score an answer: the number of wishes it breaks. Lower is better.
function broken(order: Int32Array): number {
  const table = tables(order);
  let n = 0;
  for (const [a, b] of together) if (table[a] !== table[b]) n++;
  for (const [a, b] of apart) if (table[a] === table[b]) n++;
  return n;
}

const ga = GA.makeExn({
  // 1. What an answer is: an order of the 40 guests; the first 8 sit at table 1, and so on.
  // Here a seat matters, not who comes next, so the small random tweak swaps two guests
  // and two plans are mixed seat by seat (cycle crossover keeps each guest in a seat it
  // had in one of the two plans).
  representation: Permutation.makeExn({
    size: GUESTS,
    mutation: { kind: "swap" },
    crossover: { kind: "cx" },
  }),
  fitness: broken,
  sense: "minimize",
  populationSize: 100,
  seed: 1n,
});
// 3. When to stop: no wish broken, or after 1,000 rounds.
const out = GA.run(ga, [Stop.target(0), Stop.generations(1_000)], Progress.reporter());

console.log(
  "wishes broken: " + String(out.best.fitness) + ", after round " + String(out.generation),
);
const table = tables(out.best.genome);
for (let t = 0; t < GUESTS / SEATS; t++) {
  const at: number[] = [];
  for (let g = 0; g < GUESTS; g++) if (table[g] === t) at.push(g);
  console.log("table " + String(t + 1) + ": guests " + at.join(", "));
}
```

```text
wishes broken: 0, after round 97
table 1: guests 2, 3, 8, 9, 30, 35, 36, 39
table 2: guests 4, 5, 12, 13, 14, 15, 31, 38
table 3: guests 0, 1, 10, 11, 16, 17, 26, 27
table 4: guests 18, 19, 22, 23, 28, 29, 32, 37
table 5: guests 6, 7, 20, 21, 24, 25, 33, 34
```

To adapt it, keep the shape and swap the parts:

- **An order of things** (guests, stops, jobs): `Permutation`, as here. Read
  the order in chunks for groups, or as a sequence for a route
  ([delivery](#plan-a-delivery-round)).
- **Yes/no per thing** (pack it or not, fund it or not): `BitString`
  ([packing](#pack-the-car)).
- **A handful of numbers** (dials, sizes, settings): `RealVector`
  ([scale](#read-a-wobbling-scale-early), [pole](#balance-a-pole-on-a-cart)).

The score is any function that takes an answer and returns a number. Rules
that must never break can go in a separate function next to `fitness`,
`violation: (answer) => number`: it returns 0 when every rule holds and more
the worse they are broken, and an answer with 0 always ranks above one that
breaks a rule ([shifts](#write-a-week-of-shifts) does this). `Stop.target`
fires only on an answer whose violation is 0, so a run never stops at a
target score that breaks a rule. In each story, the part to copy is the
`GA.makeExn` call (what an answer is and how to score it) and the `GA.run`
call (when to stop); the rest prints the report and the pictures.

## Watching a long search

Every program above reports its progress while it searches: the round, how
many answers have been scored, the best score so far, when it last improved
and how much it gained over the last 10 rounds. "% of budget" says how far
the run is towards its round limit. Packing, delivery and shifts
print those lines with the rest of their output and leave out the clock, so
their text never changes. The other three use plain `Progress.reporter()`, as
your own program would: it writes to stderr and adds the speed, the time so
far and the time left ([progress.md](./progress.md);
[`examples/progress.ts`](https://github.com/dolphin278/genetic/blob/master/examples/progress.ts) shows both formats).

## Feature examples

The programs in [`examples/`](https://github.com/dolphin278/genetic/blob/master/examples) (shipped in `node_modules/genetic/examples/`; run them as [above](#running-them)) each show one part of the API, and
use the technical terms. They report their progress on stderr too, with
plain `Progress.reporter()`, so their printed output stays the same. The [README](../README.md#examples) lists them.
