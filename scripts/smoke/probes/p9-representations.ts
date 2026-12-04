// P9 (T2): every BitString / RealVector / Permutation operator gives the same
// genomes on every golden target. For each preset x operator pair, breed 200
// children with reuse (crossover then mutate, parents rotating) and print an
// FNV-1a hash of every child plus the final genome's first gene, so a draw-order,
// rounding or FMA difference on any target changes the line.
import * as BitString from "../../../src/BitString.ts";
import * as Permutation from "../../../src/Permutation.ts";
import * as Random from "../../../src/Random.ts";
import * as RealVector from "../../../src/RealVector.ts";
import type { Representation } from "../../../src/Representation.ts";

const ROUNDS = 200;
const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

function mix(h: number, v: number): number {
  return Math.imul(h ^ v, 16777619) >>> 0;
}

function hashBits(h: number, g: Uint8Array): number {
  for (let i = 0; i < g.length; i++) h = mix(h, g[i]!);
  return h;
}

function hashReals(h: number, g: Float64Array): number {
  for (let i = 0; i < g.length; i++) {
    f64[0] = g[i]!;
    h = mix(mix(h, u32[0]!), u32[1]!);
  }
  return h;
}

function hashPerm(h: number, g: Int32Array): number {
  for (let i = 0; i < g.length; i++) h = mix(h, g[i]!);
  return h;
}

function bits(name: string, rep: Representation<Uint8Array>): void {
  const rng = Random.stream(9n, 0, 0);
  let a = rep.create(rng);
  let b = rep.create(rng);
  let dead = rep.clone(a, undefined);
  let h = 2166136261;
  for (let t = 0; t < ROUNDS; t++) {
    const c = rep.mutate(rep.crossover(a, b, rng, dead), rng);
    h = hashBits(h, c);
    dead = a;
    a = b;
    b = c;
  }
  console.log(`bits ${name} ${String(h)} ${BitString.format(b)}`);
}

function reals(name: string, rep: Representation<Float64Array>): void {
  const rng = Random.stream(9n, 0, 0);
  let a = rep.create(rng);
  let b = rep.create(rng);
  let dead = rep.clone(a, undefined);
  let h = 2166136261;
  for (let t = 0; t < ROUNDS; t++) {
    const c = rep.mutate(rep.crossover(a, b, rng, dead), rng);
    h = hashReals(h, c);
    dead = a;
    a = b;
    b = c;
  }
  console.log(`real ${name} ${String(h)} ${String(b[0]!)}`);
}

function perm(name: string, rep: Representation<Int32Array>): void {
  const rng = Random.stream(9n, 0, 0);
  let a = rep.create(rng);
  let b = rep.create(rng);
  let dead = rep.clone(a, undefined);
  let h = 2166136261;
  let ok = true;
  for (let t = 0; t < ROUNDS; t++) {
    const c = rep.mutate(rep.crossover(a, b, rng, dead), rng);
    h = hashPerm(h, c);
    if (!Permutation.isPermutation(c)) ok = false;
    dead = a;
    a = b;
    b = c;
  }
  console.log(`perm ${name} ${String(h)} ${String(ok)} ${String(b[0]!)}`);
}

const L = 40;
bits("uniform+flip", BitString.makeExn({ length: L }));
bits(
  "uniform0.3+flip0.2",
  BitString.makeExn({
    length: L,
    mutation: { kind: "flip", rate: 0.2 },
    crossover: { kind: "uniform", bias: 0.3 },
  }),
);
bits(
  "one-point+flip1",
  BitString.makeExn({
    length: L,
    mutation: { kind: "flip", rate: 1 },
    crossover: { kind: "one-point" },
  }),
);
bits(
  "two-point+flip0",
  BitString.makeExn({
    length: L,
    mutation: { kind: "flip", rate: 0 },
    crossover: { kind: "two-point" },
  }),
);

const box = RealVector.box(5, -5.12, 5.12);
reals("sbx+polynomial", RealVector.makeExn(box));
reals(
  "sbx2+polynomial5",
  RealVector.makeExn({
    ...box,
    mutation: { kind: "polynomial", eta: 5, rate: 0.5 },
    crossover: { kind: "sbx", eta: 2 },
  }),
);
reals(
  "blend+gaussian-reflect",
  RealVector.makeExn({
    ...box,
    mutation: { kind: "gaussian", sigma: 0.5, rate: 1 },
    crossover: { kind: "blend" },
  }),
);
reals(
  "blend+gaussian-clamp",
  RealVector.makeExn({
    ...box,
    mutation: { kind: "gaussian", sigma: 0.5, rate: 1 },
    crossover: { kind: "blend", alpha: 1 },
    repair: "clamp",
  }),
);
reals(
  "uniform+polynomial",
  RealVector.makeExn({ lower: [0, -1, 10], upper: [1, 1, 1000], crossover: { kind: "uniform" } }),
);

const n = 12;
perm("ox+inversion", Permutation.makeExn({ size: n }));
perm(
  "pmx+swap",
  Permutation.makeExn({ size: n, mutation: { kind: "swap" }, crossover: { kind: "pmx" } }),
);
perm(
  "cx+insert",
  Permutation.makeExn({ size: n, mutation: { kind: "insert" }, crossover: { kind: "cx" } }),
);
perm(
  "ox+scramble",
  Permutation.makeExn({ size: n, mutation: { kind: "scramble" }, crossover: { kind: "ox" } }),
);
