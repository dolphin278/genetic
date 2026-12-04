# Representations

How to choose a genome type and its operators, and how to write your own.
Every operator draws only from the `rng` it is given, in a fixed order, so a
seed reproduces it on every runtime.

## Choosing a preset

| your solution                                     | preset                       | genome                                |
| ------------------------------------------------- | ---------------------------- | ------------------------------------- |
| yes/no per item: subsets, feature masks, knapsack | `genetic/BitString`          | `Uint8Array` of 0 and 1               |
| real parameters in bounds                         | `genetic/RealVector`         | `Float64Array`                        |
| an order of n items: routes, schedules            | `genetic/Permutation`        | `Int32Array` holding 0..n-1 once each |
| anything else                                     | your own `Representation<G>` | any type                              |

Each preset has `make(config)` returning a `Result` and `makeExn(config)` that
throws `RangeError` on a bad config. Leave out `mutation` or `crossover` to get
the default.

## BitString

<!-- @run -->

```ts
import * as BitString from "genetic/BitString";
const rep = BitString.makeExn({
  length: 64,
  mutation: { kind: "flip", rate: 2 / 64 },
  crossover: { kind: "two-point" },
});
const bits = BitString.parse("0101");
if (bits[0]) console.log(BitString.format(bits[1]), String(BitString.count(bits[1])));
```

| operator              | config | default            | what it does                                                                                                   |
| --------------------- | ------ | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| mutation `flip`       | `rate` | 1/length           | flips each bit independently with probability `rate` (geometric skipping, so cost follows the number of flips) |
| crossover `uniform`   | `bias` | 0.5 (default kind) | each bit from parent a with probability `bias`, else from b (Syswerda 1989)                                    |
| crossover `one-point` | —      |                    | a's bits before a random cut, b's after                                                                        |
| crossover `two-point` | —      |                    | b's bits between two random cuts, a's elsewhere                                                                |

Helpers: `count(bits)` (number of ones), `parse("0101")` (a `Result`; any
other character is `invalid-choice` at path `[i]`), `format(bits)`.

## RealVector

<!-- @run -->

```ts
import * as RealVector from "genetic/RealVector";
const rep = RealVector.makeExn({
  lower: [0, -1, -1],
  upper: [10, 1, 1],
  mutation: { kind: "gaussian", sigma: 0.05 },
  crossover: { kind: "blend", alpha: 0.5 },
  repair: "clamp",
});
const same = RealVector.makeExn(RealVector.box(30, -5.12, 5.12)); // 30 dimensions, same bounds
console.log(typeof rep.create, typeof same.create);
```

`lower` and `upper` have the same length (the dimension, at least 1), are
finite, and `lower[i] < upper[i]`. `box(dimension, lower, upper)` builds that
config; `make` validates it.

| operator                        | config          | default  | what it does                                                                                            |
| ------------------------------- | --------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| mutation `polynomial` (default) | `eta`, `rate`   | 20, 1/d  | Deb–Goyal bounded polynomial mutation (Deb & Goyal 1996, as in pymoo); larger `eta` means smaller steps |
| mutation `gaussian`             | `sigma`, `rate` | 0.1, 1/d | adds `sigma · (upper − lower) · N(0, 1)` to each chosen gene                                            |
| crossover `sbx` (default)       | `eta`           | 15       | simulated binary crossover, bounded form from Deb's NSGA-II code (Deb & Agrawal 1995)                   |
| crossover `blend`               | `alpha`         | 0.5      | BLX-α: uniform in the parents' interval widened by α on each side (Eshelman & Schaffer 1993)            |
| crossover `uniform`             | —               |          | each gene from a or b with probability 1/2                                                              |
| repair `reflect` (default)      |                 |          | a gene outside the bounds is mirrored back inside                                                       |
| repair `clamp`                  |                 |          | a gene outside the bounds is set to the nearest bound                                                   |

SBX and polynomial mutation keep their output inside the bounds by
construction (then clamp); Gaussian mutation and blend crossover use `repair`.

## Permutation

<!-- @run -->

```ts
import * as Permutation from "genetic/Permutation";
const rep = Permutation.makeExn({
  size: 52,
  mutation: { kind: "swap" },
  crossover: { kind: "pmx" },
});
console.log(String(Permutation.isPermutation(new Int32Array([2, 0, 1]))), typeof rep.mutate);
```

`size` is an integer, at least 2. A genome holds each of 0..size-1 exactly
once; `create` shuffles the identity.

| operator             | default | what it does                                                                          |
| -------------------- | ------- | ------------------------------------------------------------------------------------- |
| mutation `inversion` | yes     | reverses a random segment (good for routes: changes two edges)                        |
| mutation `swap`      |         | swaps two positions                                                                   |
| mutation `insert`    |         | moves one element to another position                                                 |
| mutation `scramble`  |         | shuffles a random segment                                                             |
| crossover `ox`       | yes     | order crossover: a segment from a, the rest in b's order (Davis 1985)                 |
| crossover `pmx`      |         | partially mapped crossover (Goldberg & Lingle 1985)                                   |
| crossover `cx`       |         | cycle crossover: every position keeps a's or b's value (Oliver, Smith & Holland 1987) |

## Writing your own

Implement `Representation<G>` from `genetic/Representation`. This one evolves
a phrase, held as an array of characters, toward a target
(`examples/custom-genome.ts` is a full program of this kind):

<!-- @run -->

```ts
import * as Random from "genetic/Random";
import * as Representation from "genetic/Representation";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz, ";
const LENGTH = 12;

function randomChar(rng: Random.Rng): string {
  return ALPHABET[Random.int(rng, ALPHABET.length)]!;
}

// `reuse` is a dead genome the engine lends you: fill it instead of allocating.
function target(reuse: string[] | undefined): string[] {
  return reuse ?? new Array<string>(LENGTH).fill(" ");
}

const phrase: Representation.Representation<string[]> = {
  create: (rng) => {
    const s = target(undefined);
    for (let i = 0; i < LENGTH; i++) s[i] = randomChar(rng);
    return s;
  },
  clone: (src, reuse) => {
    const out = target(reuse);
    for (let i = 0; i < LENGTH; i++) out[i] = src[i]!;
    return out;
  },
  // One-point crossover into a new child; a and b stay untouched.
  crossover: (a, b, rng, reuse) => {
    const child = target(reuse);
    const cut = 1 + Random.int(rng, LENGTH - 1);
    for (let i = 0; i < LENGTH; i++) child[i] = i < cut ? a[i]! : b[i]!;
    return child;
  },
  // In place: the engine owns the child.
  mutate: (s, rng) => {
    s[Random.int(rng, LENGTH)] = randomChar(rng);
    return s;
  },
};

const equal = (x: string[], y: string[]): boolean => x.join("") === y.join("");
const verdict = Representation.check(phrase, equal, 7n);
console.log(verdict[0] ? "contract ok" : `broken: ${verdict[1].code} in ${verdict[1].operator}`);
if (!verdict[0]) process.exit(1);
```

Rules (the `check` function tests them):

- `crossover` must return a new child and must not modify `a` or `b`.
- `clone` must return an equal value that is not `src` itself.
- `mutate` may change its argument in place and return it, or return a new
  value.
- Draw randomness only from `rng`, with `genetic/Random`. Never use
  `Math.random`.
- When `reuse` is given, you may overwrite it and return it. That is what
  makes a representation allocation-free ([performance.md](./performance.md)).
  Ignoring it is correct, just slower.
- Use an object genome (an array, a typed array, a record), not a bare
  primitive. `check` compares identities, and two equal strings are the same
  value to `===`, so a plain `string` genome fails it with `returned-input`.

`Representation.check(rep, equals, seed, trials)` runs `trials` (default 100)
seeded trials: it creates parents, clones them, crosses them with and without
`reuse`, and mutates the child. It returns `[true, true]` or the first failure:

| `code`            | meaning                                                   |
| ----------------- | --------------------------------------------------------- |
| `threw`           | an operator (or `equals`) threw; `cause` holds the error  |
| `parent-modified` | crossover changed a parent                                |
| `returned-input`  | clone returned its source, or crossover returned a parent |
| `clone-unequal`   | a clone is not `equals` to its source                     |

`operator` and `trial` say where. Put `check` in your test suite before you
hand a representation to `GA.make`.

## References

- K. Deb, R. B. Agrawal, "Simulated binary crossover for continuous search
  space", _Complex Systems_ 9 (1995).
- K. Deb, M. Goyal, "A combined genetic adaptive search (GeneAS) for
  engineering design", _Computer Science and Informatics_ 26 (1996).
- L. Davis, "Applying adaptive algorithms to epistatic domains", _IJCAI_
  (1985).
- D. E. Goldberg, R. Lingle, "Alleles, loci, and the traveling salesman
  problem", _ICGA_ (1985).
- I. M. Oliver, D. J. Smith, J. R. C. Holland, "A study of permutation
  crossover operators on the traveling salesman problem", _ICGA_ (1987).
- L. J. Eshelman, J. D. Schaffer, "Real-coded genetic algorithms and
  interval-schemata", _FOGA_ 2 (1993).
- G. Syswerda, "Uniform crossover in genetic algorithms", _ICGA_ (1989).
