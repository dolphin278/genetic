// A one-line fingerprint of a run for the golden tests in this repository.
// Not part of the library, and not needed in your own program.
//
// The printed results round their numbers, so a change in the last bit of a
// score (one ulp) would not show in them. The fingerprint hashes the full 64
// bits of every score the run produced: each round's whole scored population
// (every member's fitness and violation), then every number of the final
// population's genomes. The same program on another runtime prints the same
// line only if the whole run is bit for bit the same.
//
// The hash is 64-bit FNV-1a (Fowler, Noll, Vo; IETF draft-eastlake-fnv) over
// a byte stream: each number as the 8 bytes of its IEEE 754 double, least
// significant byte first, on every host. Hashing byte by byte matters: an
// earlier version XORed whole 32-bit words into a 32-bit state, where a sign
// flip toggles only the state's top bit, so any two sign flips cancelled.
import * as GA from "genetic/GA";
import type { RunHooks, Scored, Step } from "genetic/GA";

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** Index in `u32` of the double's low 32 bits: 0 on a little-endian host. */
const LOW = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 0 : 1;
/** The 64-bit FNV prime is 2^40 + 0x1b3. */
const PRIME_LOW = 0x1b3;
const TWO_32 = 4_294_967_296;

/** A running 64-bit hash, as two unsigned 32-bit halves, and how many rounds it has seen. */
export interface Fingerprint {
  hi: number;
  lo: number;
  rounds: number;
}

export function make(): Fingerprint {
  // The 64-bit FNV offset basis, 0xcbf29ce484222325.
  return { hi: 0xcbf2_9ce4, lo: 0x8422_2325, rounds: 0 };
}

/** One FNV-1a step: XOR a byte in, then multiply by the prime modulo 2^64. */
function addByte(fp: Fingerprint, byte: number): void {
  const lo = (fp.lo ^ byte) >>> 0;
  // (hi·2^32 + lo)(2^40 + 0x1b3) mod 2^64 = lo·0x1b3 + 2^32·(hi·0x1b3 + lo·2^8).
  const product = lo * PRIME_LOW; // below 2^41: exact in a double
  const low = product >>> 0;
  const carry = (product - low) / TWO_32;
  fp.hi = (Math.imul(fp.hi, PRIME_LOW) + (lo << 8) + carry) >>> 0;
  fp.lo = low;
}

/** Adds the 32 bits of `w`, least significant byte first. */
function addWord(fp: Fingerprint, w: number): void {
  addByte(fp, w & 0xff);
  addByte(fp, (w >>> 8) & 0xff);
  addByte(fp, (w >>> 16) & 0xff);
  addByte(fp, w >>> 24);
}

/** Adds the 64 bits of `x`, least significant byte first. */
export function addNumber(fp: Fingerprint, x: number): void {
  f64[0] = x;
  const lo = u32[LOW]!;
  const hi = u32[1 - LOW]!;
  addWord(fp, lo);
  addWord(fp, hi);
}

/**
 * Adds one round: the fitness and violation of every member of `ga`'s scored
 * population (from `GA.population`, best first), then the best score so far.
 * Call it right after the step, before the engine breeds again.
 */
export function addStep<G>(fp: Fingerprint, ga: GA.Ga<G>, step: Step<G>): void {
  const population = GA.population(ga);
  for (let i = 0; i < population.length; i++) {
    addNumber(fp, population[i]!.fitness);
    addNumber(fp, population[i]!.violation);
  }
  addNumber(fp, step.bestEver.fitness);
  addNumber(fp, step.bestEver.violation);
  fp.rounds++;
}

/** Run hooks that add every round of `ga`; combine with others through `GA.hooks`. */
export function hooks<G>(fp: Fingerprint, ga: GA.Ga<G>): RunHooks<G> {
  return { onStep: (step: Step<G>): void => addStep(fp, ga, step) };
}

// One function per genome type, rather than one generic function with a
// callback: scriptc compiles each typed loop natively.

/** Adds every bit of every genome in a population (from `GA.population`), best first. */
export function addBits(fp: Fingerprint, population: readonly Scored<Uint8Array>[]): void {
  for (let i = 0; i < population.length; i++) {
    const g = population[i]!.genome;
    for (let j = 0; j < g.length; j++) addNumber(fp, g[j]!);
  }
}

/** Adds every entry of every Int32Array genome in a population, best first. */
export function addInts(fp: Fingerprint, population: readonly Scored<Int32Array>[]): void {
  for (let i = 0; i < population.length; i++) {
    const g = population[i]!.genome;
    for (let j = 0; j < g.length; j++) addNumber(fp, g[j]!);
  }
}

/** Adds every entry of every Float64Array genome in a population, best first. */
export function addReals(fp: Fingerprint, population: readonly Scored<Float64Array>[]): void {
  for (let i = 0; i < population.length; i++) {
    const g = population[i]!.genome;
    for (let j = 0; j < g.length; j++) addNumber(fp, g[j]!);
  }
}

/** Eight hex digits of `w`. */
function hex8(w: number): string {
  let hex = w.toString(16);
  while (hex.length < 8) hex = "0" + hex;
  return hex;
}

/** "fingerprint 0123456789abcdef over 46 rounds". */
export function line(fp: Fingerprint): string {
  return "fingerprint " + hex8(fp.hi) + hex8(fp.lo) + " over " + String(fp.rounds) + " rounds";
}
