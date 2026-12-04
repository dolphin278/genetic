// A one-line fingerprint of a run for the golden tests in this repository.
// Not part of the library, and not needed in your own program.
//
// The printed results round their numbers, so a change in the last bit of a
// score (one ulp) would not show in them. The fingerprint hashes the full 64
// bits of every round's best-so-far score and of every number in the final
// population, so the same program on another runtime prints the same line
// only if the whole run is bit for bit the same (32-bit FNV-1a, Fowler, Noll,
// Vo).
import type { RunHooks, Scored, Step } from "genetic/GA";

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** A running hash and how many rounds it has seen. */
export interface Fingerprint {
  hash: number;
  rounds: number;
}

export function make(): Fingerprint {
  return { hash: 0x811c_9dc5, rounds: 0 };
}

/** Adds the 64 bits of `x`. */
export function addNumber(fp: Fingerprint, x: number): void {
  f64[0] = x;
  const h1 = Math.imul(fp.hash ^ u32[0]!, 0x0100_0193);
  fp.hash = Math.imul(h1 ^ u32[1]!, 0x0100_0193);
}

/** Adds one round: the best score seen so far. */
export function addStep<G>(fp: Fingerprint, step: Step<G>): void {
  addNumber(fp, step.bestEver.fitness);
  fp.rounds++;
}

/** Run hooks that add every round; combine with others through `GA.hooks`. */
export function hooks<G>(fp: Fingerprint): RunHooks<G> {
  return { onStep: (step: Step<G>): void => addStep(fp, step) };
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

/** "fingerprint 1a2b3c4d over 46 rounds". */
export function line(fp: Fingerprint): string {
  let hex = (fp.hash >>> 0).toString(16);
  while (hex.length < 8) hex = "0" + hex;
  return "fingerprint " + hex + " over " + String(fp.rounds) + " rounds";
}
