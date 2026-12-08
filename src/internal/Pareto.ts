/**
 * Pareto — non-dominated sorting and crowding distance behind `genetic/NSGA2`.
 *
 * When to use: only from the NSGA2 engine (and tests/benchmarks).
 *
 * Internal design: rows are `m` consecutive values of `obj`, lower is better.
 * Row a dominates row b when its violation is lower, or the violations are
 * equal and a is no worse in every objective and better in one (constrained
 * domination, Deb 2002, section VI; the second clause among equal positive
 * violations is an extension). An invalid row is one the caller gave violation
 * +Infinity and every objective +Infinity: it needs no rule of its own, since
 * every valid row has a finite violation. Fronts are peeled by counting
 * dominators; crowding is computed per front and objective. `score` receives
 * each row's position in (front ascending, crowding descending), equal rows
 * sharing one, so a tournament on `score` is the crowded comparison.
 *
 * Design tradeoffs: counting and peeling compare rows again instead of storing
 * the domination lists, so the O(m n^2) sort needs O(n) memory. Every buffer
 * is allocated once by `workspace`. Only + - / and comparisons, so every
 * runtime ranks alike; the objective span is taken on halves, because
 * max - min of two finite doubles can overflow.
 *
 * Prior art: Deb, Pratap, Agarwal, Meyarivan 2002 (NSGA-II).
 *
 * @example
 * ```ts
 * import { rank, workspace } from "./Pareto.ts";
 * const obj = new Float64Array([1, 2, 2, 1, 3, 3]);
 * const front = new Float64Array(3);
 * const score = new Float64Array(3);
 * rank(workspace(3), obj, 2, new Float64Array(3), 3, front, score);
 * console.log(String(front[2]));
 * ```
 */

import * as Sel from "./SelectionKernel.ts";
import type { Scratch } from "./SelectionKernel.ts";

/** Preallocated buffers for `rank`; build one with `workspace`. */
export interface Workspace {
  /** Crowding distance of each row, negated before the final sort. */
  readonly crowd: Float64Array;
  /** Dominators not yet peeled; -1 once the row has its front. */
  readonly count: Int32Array;
  readonly members: Int32Array;
  readonly ord: Int32Array;
  readonly values: Float64Array;
  readonly zero: Float64Array;
  readonly scratch: Scratch;
}

/** Buffers for ranking up to `rows` rows. Allocates 7 buffers. */
export function workspace(rows: number): Workspace {
  return {
    crowd: new Float64Array(rows),
    count: new Int32Array(rows),
    members: new Int32Array(rows),
    ord: new Int32Array(rows),
    values: new Float64Array(rows),
    zero: new Float64Array(rows),
    scratch: Sel.scratch(rows),
  };
}

/** -1 when row `a` dominates row `b`, 1 when `b` dominates `a`, else 0. */
export function compare(
  obj: Float64Array,
  m: number,
  viol: Float64Array,
  a: number,
  b: number,
): number {
  const va = viol[a]!;
  const vb = viol[b]!;
  if (va !== vb) return va < vb ? -1 : 1;
  let less = false;
  let more = false;
  const ra = a * m;
  const rb = b * m;
  for (let j = 0; j < m; j++) {
    const x = obj[ra + j]!;
    const y = obj[rb + j]!;
    if (x < y) less = true;
    else if (x > y) more = true;
  }
  if (less === more) return 0;
  return less ? -1 : 1;
}

/**
 * Ranks rows 0..n: writes each row's front (0 = non-dominated) to `front` and
 * its dense position in (front ascending, crowding descending) to `score`.
 * `obj` holds n * m values, lower is better, finite except in invalid rows.
 * O(m n^2) time, no allocation. n must be in 1..rows of the workspace.
 */
export function rank(
  ws: Workspace,
  obj: Float64Array,
  m: number,
  viol: Float64Array,
  n: number,
  front: Float64Array,
  score: Float64Array,
): void {
  const count = ws.count;
  const members = ws.members;
  const crowd = ws.crowd;
  for (let p = 0; p < n; p++) {
    count[p] = 0;
    crowd[p] = 0;
  }
  for (let p = 0; p < n; p++) {
    for (let q = p + 1; q < n; q++) {
      const c = compare(obj, m, viol, p, q);
      if (c < 0) count[q] = count[q]! + 1;
      else if (c > 0) count[p] = count[p]! + 1;
    }
  }
  let done = 0;
  for (let f = 0; done < n; f++) {
    let size = 0;
    for (let p = 0; p < n; p++) {
      if (count[p] === 0) {
        members[size++] = p;
        count[p] = -1;
        front[p] = f;
      }
    }
    for (let i = 0; i < size; i++) {
      const p = members[i]!;
      for (let q = 0; q < n; q++) {
        if (count[q]! > 0 && compare(obj, m, viol, p, q) < 0) count[q] = count[q]! - 1;
      }
    }
    // Invalid rows tie with each other, as they do in the GA: no crowding.
    if (viol[members[0]!]! < Infinity) crowding(ws, obj, m, size);
    done += size;
  }
  const values = ws.values;
  const ord = ws.ord;
  for (let i = 0; i < n; i++) values[i] = -crowd[i]!;
  Sel.order(values, front, n, ord, ws.scratch);
  let position = 0;
  for (let i = 0; i < n; i++) {
    const r = ord[i]!;
    if (i > 0) {
      const q = ord[i - 1]!;
      if (front[r] !== front[q] || values[r] !== values[q]) position = i;
    }
    score[r] = position;
  }
}

/**
 * Adds the crowding distance of the front `ws.members[0..size)` to `ws.crowd`:
 * per objective, the two extreme rows get +Infinity and each other row the gap
 * between its neighbours over the front's span.
 */
function crowding(ws: Workspace, obj: Float64Array, m: number, size: number): void {
  const crowd = ws.crowd;
  const members = ws.members;
  const values = ws.values;
  const ord = ws.ord;
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < size; i++) values[i] = obj[members[i]! * m + j]!;
    Sel.order(values, ws.zero, size, ord, ws.scratch);
    const low = values[ord[0]!]!;
    const high = values[ord[size - 1]!]!;
    crowd[members[ord[0]!]!] = Infinity;
    crowd[members[ord[size - 1]!]!] = Infinity;
    const span = high / 2 - low / 2;
    if (span > 0) {
      for (let i = 1; i < size - 1; i++) {
        const r = members[ord[i]!]!;
        crowd[r] = crowd[r]! + (values[ord[i + 1]!]! / 2 - values[ord[i - 1]!]! / 2) / span;
      }
    }
  }
}
