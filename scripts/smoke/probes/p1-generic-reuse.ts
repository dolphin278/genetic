// P1 (spec §12): a generic record field `(a: G, b: G, rng: Rng, reuse: G | undefined) => G`
// called from a top-level generic function, instantiated with Uint8Array and string.
import type { Representation } from "../../../src/Representation.ts";
import * as Random from "../../../src/Random.ts";

function breed<G>(rep: Representation<G>, a: G, b: G, rng: Random.Rng, reuse: G | undefined): G {
  const child = rep.crossover(a, b, rng, reuse);
  return rep.mutate(child, rng);
}

const L = 16;
const bits: Representation<Uint8Array> = {
  create: (rng) => {
    const g = new Uint8Array(L);
    for (let i = 0; i < L; i++) g[i] = Random.chance(rng, 0.5) ? 1 : 0;
    return g;
  },
  clone: (src, reuse) => {
    const out = reuse ?? new Uint8Array(src.length);
    out.set(src);
    return out;
  },
  crossover: (a, b, rng, reuse) => {
    const out = reuse ?? new Uint8Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = Random.chance(rng, 0.5) ? a[i]! : b[i]!;
    return out;
  },
  mutate: (child, rng) => {
    const i = Random.int(rng, child.length);
    child[i] = 1 - child[i]!;
    return child;
  },
};
const ALPHA = "abcdefghijklmnopqrstuvwxyz";
const strs: Representation<string> = {
  create: (rng) => {
    let s = "";
    for (let i = 0; i < 8; i++) s += ALPHA.charAt(Random.int(rng, 26));
    return s;
  },
  clone: (src, reuse) => (reuse === undefined ? src.slice(0) : src.slice(0)),
  crossover: (a, b, rng, reuse) => {
    const cut = Random.int(rng, a.length);
    return (reuse === undefined ? "" : "") + a.slice(0, cut) + b.slice(cut);
  },
  mutate: (child, rng) => {
    const i = Random.int(rng, child.length);
    return child.slice(0, i) + ALPHA.charAt(Random.int(rng, 26)) + child.slice(i + 1);
  },
};

const rng = Random.stream(7n, 1, 1);
const a = bits.create(rng);
const b = bits.create(rng);
const spare = new Uint8Array(L);
const c1 = breed(bits, a, b, rng, undefined);
const c2 = breed(bits, a, b, rng, spare);
let s1 = "";
for (let i = 0; i < L; i++) s1 += String(c1[i]) + String(c2[i]);
console.log("P1 bits " + s1 + " reused=" + String(c2 === spare));
const sa = strs.create(rng);
const sb = strs.create(rng);
console.log(
  "P1 strings " +
    sa +
    " " +
    sb +
    " " +
    breed(strs, sa, sb, rng, undefined) +
    " " +
    breed(strs, sa, sb, rng, "zzzzzzzz"),
);
