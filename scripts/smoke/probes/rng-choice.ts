// Probe (T1, Random core choice): xoshiro256** vs PCG-XSH-RR 32, both over
// uint32 halves held in object fields (the layout src/Random.ts would use).
// stdout must be identical on every runtime; timing goes to stderr.
// Regenerate: node rng-choice.ts; bun rng-choice.ts;
//   scriptc build rng-choice.ts -o ../out/rng-choice && ../out/rng-choice

interface Xo {
  s0h: number;
  s0l: number;
  s1h: number;
  s1l: number;
  s2h: number;
  s2l: number;
  s3h: number;
  s3l: number;
}
interface Pcg {
  h: number;
  l: number;
}

let oh = 0;
let ol = 0;

function xoStep(x: Xo): void {
  const s1h = x.s1h;
  const s1l = x.s1l;
  // result = rotl(s1 * 5, 7) * 9
  const m5 = s1l * 5;
  const hi = (Math.imul(s1h, 5) + Math.floor(m5 / 0x1_0000_0000)) >>> 0;
  const lo = m5 >>> 0;
  const rh = ((hi << 7) | (lo >>> 25)) >>> 0;
  const rl = ((lo << 7) | (hi >>> 25)) >>> 0;
  const m9 = rl * 9;
  ol = m9 >>> 0;
  oh = (Math.imul(rh, 9) + Math.floor(m9 / 0x1_0000_0000)) >>> 0;
  const th = ((s1h << 17) | (s1l >>> 15)) >>> 0;
  const tl = (s1l << 17) >>> 0;
  const s2h = (x.s2h ^ x.s0h) >>> 0;
  const s2l = (x.s2l ^ x.s0l) >>> 0;
  const s3h = (x.s3h ^ s1h) >>> 0;
  const s3l = (x.s3l ^ s1l) >>> 0;
  x.s1h = (s1h ^ s2h) >>> 0;
  x.s1l = (s1l ^ s2l) >>> 0;
  x.s0h = (x.s0h ^ s3h) >>> 0;
  x.s0l = (x.s0l ^ s3l) >>> 0;
  x.s2h = (s2h ^ th) >>> 0;
  x.s2l = (s2l ^ tl) >>> 0;
  // rotl(s3, 45) = rotl(swap halves, 13)
  x.s3h = ((s3l << 13) | (s3h >>> 19)) >>> 0;
  x.s3l = ((s3h << 13) | (s3l >>> 19)) >>> 0;
}
function xoFloat(x: Xo): number {
  xoStep(x);
  return (oh * 0x20_0000 + (ol >>> 11)) / 0x20_0000_0000_0000;
}

const MH = 0x5851_f42d;
const ML = 0x4c95_7f2d; // 6364136223846793005
const IH = 0xda3e_39cb;
const IL = 0x94b9_5bdb;
function pcgStep(p: Pcg): number {
  const oldH = p.h;
  const oldL = p.l;
  const a0 = oldL & 0xffff;
  const a1 = oldL >>> 16;
  const b0 = ML & 0xffff;
  const b1 = ML >>> 16;
  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  const lo = (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0;
  const hi =
    (a1 * b1 +
      (p01 >>> 16) +
      (p10 >>> 16) +
      (mid >>> 16) +
      Math.imul(oldH, ML) +
      Math.imul(oldL, MH)) >>>
    0;
  const sl = lo + IL;
  p.l = sl >>> 0;
  p.h = (hi + IH + (sl >= 0x1_0000_0000 ? 1 : 0)) >>> 0;
  const xh = (oldH ^ (oldH >>> 18)) >>> 0;
  const xl = (oldL ^ ((oldL >>> 18) | (oldH << 14))) >>> 0;
  const xs = ((xl >>> 27) | (xh << 5)) >>> 0;
  const rot = oldH >>> 27;
  return ((xs >>> rot) | (xs << ((32 - rot) & 31))) >>> 0;
}
function pcgFloat(p: Pcg): number {
  const hi = pcgStep(p) >>> 5;
  const lo = pcgStep(p) >>> 6;
  return (hi * 0x400_0000 + lo) / 0x20_0000_0000_0000;
}

function hex(h: number, l: number): string {
  return h.toString(16).padStart(8, "0") + l.toString(16).padStart(8, "0");
}

function main(): void {
  const x: Xo = { s0h: 0, s0l: 1, s1h: 0, s1l: 2, s2h: 0, s2l: 3, s3h: 0, s3l: 4 };
  // rand_xoshiro reference for state [1,2,3,4]: 11520, 0, 1509978240, 1215971899390074240
  let line = "xoshiro256** [1,2,3,4]:";
  for (let i = 0; i < 4; i++) {
    xoStep(x);
    line += " " + hex(oh, ol);
  }
  console.log(line);
  const p: Pcg = { h: 0x853c_49e6, l: 0x748f_ea9b };
  console.log("pcg32: " + String(pcgStep(p)) + " " + String(pcgStep(p)));

  const N = 20_000_000;
  for (let round = 0; round < 3; round++) {
    let t0 = performance.now();
    let sx = 0;
    for (let i = 0; i < N; i++) sx += xoFloat(x);
    const tx = performance.now() - t0;
    t0 = performance.now();
    let sp = 0;
    for (let i = 0; i < N; i++) sp += pcgFloat(p);
    const tp = performance.now() - t0;
    console.log("round " + String(round) + " sum xoshiro " + String(sx) + " sum pcg " + String(sp));
    console.error(
      "round " +
        String(round) +
        " ns/float xoshiro=" +
        ((tx * 1e6) / N).toFixed(2) +
        " pcg=" +
        ((tp * 1e6) / N).toFixed(2),
    );
  }
}
main();

export {};
