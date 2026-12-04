/**
 * ReferenceGA — a slow, readable GA that makes the same draws in the same order as `GA`, for differential tests.
 *
 * When to use: G9 compares its per-generation trace with the optimised engine
 * on random configs. Any indexing, recycling or swap bug in `GA` shows up as
 * a diverging population.
 *
 * Internal design: the population is an array of `Member` records in the
 * engine's row layout (generational: elites best-first, then children in
 * breeding order; plus: the best N of parents ++ offspring, an offspring
 * winning a tie). Ordering uses `Array#sort` with the documented total order; selection scans prefix sums
 * linearly; every clone and crossover allocates (never `reuse`).
 *
 * Design tradeoffs: shares `Random` and the representation with the engine
 * (they are tested on their own), so it isolates engine bookkeeping.
 *
 * Prior art: the house differential-oracle fixtures (vjuga PRNGReference).
 *
 * @example
 * ```ts
 * import * as ReferenceGA from "./ReferenceGA.ts";
 * ```
 */

import * as Random from "../../Random.ts";
import type { Representation } from "../../Representation.ts";
import type { Selection } from "../../Selection.ts";

export interface RefConfig<G> {
  readonly rep: Representation<G>;
  readonly maximize: boolean;
  readonly size: number;
  readonly fitness: (g: G) => number;
  readonly violation: ((g: G) => number) | undefined;
  readonly seed: bigint;
  readonly elitism: number;
  readonly crossoverRate: number;
  readonly mutationRate: number;
  readonly selection: Selection;
  readonly plus: boolean;
}

export interface Member<G> {
  readonly genome: G;
  readonly raw: number;
  readonly score: number;
  readonly viol: number;
}

export interface RefStep<G> {
  readonly generation: number;
  readonly evaluations: number;
  readonly best: Member<G>;
  readonly bestEver: Member<G>;
  readonly improved: boolean;
  readonly mean: number;
  readonly stdev: number;
  readonly worst: number;
  readonly feasible: number;
  readonly invalid: number;
  /** Best-first. */
  readonly population: readonly Member<G>[];
}

function evaluate<G>(c: RefConfig<G>, genome: G): Member<G> {
  const raw = c.fitness(genome);
  const score = Number.isFinite(raw) ? (c.maximize ? -raw : raw) : Infinity;
  const viol = c.violation === undefined ? 0 : c.violation(genome);
  return { genome, raw, score, viol };
}

/** Row indices best-first by (viol, score, index), or index descending with `late` (plus survival). */
function sortRows<G>(rows: readonly Member<G>[], late = false): number[] {
  const idx = rows.map((_, i) => i);
  idx.sort((x, y) => {
    const a = rows[x]!;
    const b = rows[y]!;
    if (a.viol !== b.viol) return a.viol < b.viol ? -1 : 1;
    if (a.score !== b.score) return a.score < b.score ? -1 : 1;
    return late ? y - x : x - y;
  });
  return idx;
}

/** First index whose running sum of weights exceeds u; the last positive weight when none does. */
function scan(weights: readonly number[], u: number): number {
  let total = 0;
  let last = 0;
  for (let i = 0; i < weights.length; i++) {
    if (weights[i]! > 0) {
      total += weights[i]!;
      last = i;
      if (total > u) return i;
    }
  }
  return last;
}

function sumPositive(weights: readonly number[]): number {
  let t = 0;
  for (const w of weights) if (w > 0) t += w;
  return t;
}

/** Linear rank weights per sorted position; a run of tied rows shares its average weight. */
function rankWeights<G>(
  pressure: number,
  rows: readonly Member<G>[],
  sorted: readonly number[],
): number[] {
  const n = sorted.length;
  if (n === 1) return [1];
  const out: number[] = [];
  const slope = (2 * pressure - 2) / (n - 1);
  for (let a = 0; a < n;) {
    let b = a;
    while (b + 1 < n && !better(rows[sorted[a]!]!, rows[sorted[b + 1]!]!)) b++;
    for (let r = a; r <= b; r++) out.push(pressure - (slope * (a + b)) / 2);
    a = b + 1;
  }
  return out;
}

function selectOne<G>(
  c: RefConfig<G>,
  rows: readonly Member<G>[],
  sorted: readonly number[],
  rng: Random.Rng,
): number {
  const n = rows.length;
  const s = c.selection;
  switch (s.kind) {
    case "tournament": {
      let best = Random.int(rng, n);
      for (let t = 1; t < s.size; t++) {
        const cand = Random.int(rng, n);
        if (better(rows[cand]!, rows[best]!)) best = cand;
      }
      return best;
    }
    case "truncation": {
      const m = Math.min(n, Math.max(1, Math.ceil(s.fraction * n)));
      return sorted[Random.int(rng, m)]!;
    }
    case "rank": {
      const w = rankWeights(s.pressure, rows, sorted);
      return sorted[scan(w, Random.float(rng) * sumPositive(w))]!;
    }
    case "roulette": {
      const valid = rows.map((m) => m.viol === 0 && m.score < Infinity);
      if (!valid.includes(true)) {
        const w = rankWeights(2, rows, sorted);
        return sorted[scan(w, Random.float(rng) * sumPositive(w))]!;
      }
      const vs = rows.filter((_, i) => valid[i]).map((m) => m.score);
      const worst = Math.max(...vs);
      const best = Math.min(...vs);
      const delta = (worst - best) / n > 0 ? (worst - best) / n : 1;
      const w = rows.map((m, i) => (valid[i] ? worst - m.score + delta : 0));
      return scan(w, Random.float(rng) * sumPositive(w));
    }
  }
}

function better<G>(a: Member<G>, b: Member<G>): boolean {
  return a.viol < b.viol || (a.viol === b.viol && a.score < b.score);
}

/** Runs generation 0 plus `generations` breeding generations; returns one RefStep per tell. */
export function run<G>(c: RefConfig<G>, generations: number): RefStep<G>[] {
  const n = c.size;
  const r0 = Random.stream(c.seed, 0, 0);
  let rows: Member<G>[] = [];
  for (let i = 0; i < n; i++) rows.push(evaluate(c, c.rep.create(r0)));
  let evaluations = n;
  let bestEver: Member<G> | undefined;
  const trace: RefStep<G>[] = [];
  for (let g = 0; ; g++) {
    if (g > 0) {
      const rng = Random.stream(c.seed, g, 1);
      const sorted = sortRows(rows);
      const e = c.plus ? 0 : c.elitism;
      const lambda = n - e;
      const elites = sorted
        .slice(0, e)
        .map((i) => ({ ...rows[i]!, genome: c.rep.clone(rows[i]!.genome, undefined) }));
      const parents: number[] = [];
      for (let p = 0; p < 2 * lambda; p++) parents.push(selectOne(c, rows, sorted, rng));
      const children: Member<G>[] = [];
      const genomes: G[] = [];
      for (let k = 0; k < lambda; k++) {
        const a = rows[parents[2 * k]!]!.genome;
        const b = rows[parents[2 * k + 1]!]!.genome;
        let child = Random.chance(rng, c.crossoverRate)
          ? c.rep.crossover(a, b, rng, undefined)
          : c.rep.clone(a, undefined);
        if (Random.chance(rng, c.mutationRate)) child = c.rep.mutate(child, rng);
        genomes.push(child);
      }
      for (const child of genomes) children.push(evaluate(c, child));
      evaluations += lambda;
      if (c.plus) {
        const all = rows.concat(children);
        rows = sortRows(all, true)
          .slice(0, n)
          .map((i) => all[i]!);
      } else {
        rows = elites.concat(children);
      }
    }
    const sorted = sortRows(rows);
    const best = rows[sorted[0]!]!;
    const improved = bestEver === undefined || better(best, bestEver);
    if (improved) bestEver = { ...best, genome: c.rep.clone(best.genome, undefined) };
    const valid = rows.filter((m) => m.viol === 0 && Number.isFinite(m.raw)).map((m) => m.raw);
    const mean = valid.length === 0 ? NaN : valid.reduce((s, x) => s + x, 0) / valid.length;
    const variance =
      valid.length === 0
        ? NaN
        : valid.reduce((s, x) => s + (x - mean) * (x - mean), 0) / valid.length;
    trace.push({
      generation: g,
      evaluations,
      best,
      bestEver: bestEver!,
      improved,
      mean,
      stdev: Math.sqrt(variance),
      worst: valid.length === 0 ? NaN : c.maximize ? Math.min(...valid) : Math.max(...valid),
      feasible: rows.filter((m) => m.viol === 0).length,
      invalid: rows.filter((m) => !Number.isFinite(m.raw)).length,
      population: sorted.map((i) => rows[i]!),
    });
    if (g === generations) return trace;
  }
}
