/**
 * Async — turn a per-genome async fitness into a bounded-concurrency batch evaluator.
 *
 * When to use: fitness is I/O-bound (an HTTP call, a simulator process) and
 * you run `GA.runAsync`. `limit(fitness, 8)` keeps at most 8 evaluations in
 * flight and writes each result at its batch index, so completion order never
 * changes the run. `limitMany` is the same for `NSGA2.runAsync`, whose
 * fitness resolves to one number per objective.
 *
 * Internal design: `min(concurrency, batch.length)` workers pull the next
 * index from a shared cursor. One inner AbortController per batch, linked to
 * the engine's signal, is what every fitness call receives. The first
 * rejection sets `failed`, aborts the inner controller (so siblings see their
 * signal fire), stops new launches, and the batch rejects with that error
 * unchanged. Results that settle after a failure or abort are not written.
 * `limitMany` runs the same workers over batch positions and copies each list
 * as it arrives, so a fitness may reuse one output array.
 *
 * Design tradeoffs: `Promise.all` over the workers, not `allSettled` (scriptc
 * has no lowering for it); a rejected batch does not wait for its aborted
 * siblings to settle. No retry or timeout policy: wrap `fitness` for that.
 *
 * Prior art: p-limit; Go `errgroup.SetLimit`.
 *
 * @example
 * ```ts
 * import * as Async from "genetic/Async";
 * const evaluate = Async.limit(async (g: Float64Array) => g[0]!, 4);
 * const out = new Float64Array(2);
 * await evaluate([Float64Array.of(1), Float64Array.of(2)], out, new AbortController().signal);
 * console.log(String(out[1]));
 * ```
 */

import type { BatchEvaluator } from "./GA.ts";
import type { BatchEvaluator as VectorEvaluator } from "./NSGA2.ts";

/** Shared per-batch cursor. */
interface Cursor {
  next: number;
  failed: boolean;
}

/**
 * A BatchEvaluator that runs `fitness` with at most `concurrency` calls in
 * flight and writes each result to `out[i]` by index. The first rejection
 * aborts the siblings' signal and rejects with that error unchanged.
 * Throws `RangeError` at call time unless `concurrency` is an integer >= 1.
 */
export function limit<G>(
  fitness: (genome: G, signal: AbortSignal) => Promise<number>,
  concurrency: number,
): BatchEvaluator<G> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`Async.limit: concurrency must be an integer >= 1, got ${concurrency}`);
  }
  return (batch, out, signal) => evaluateBatch(fitness, concurrency, batch, out, signal);
}

/**
 * `limit` for several objectives: an `NSGA2.BatchEvaluator` that runs
 * `fitness` with at most `concurrency` calls in flight and returns the lists
 * in batch order, each copied when its call resolves. Failure and abort behave
 * as in `limit`. Throws `RangeError` at call time unless `concurrency` is an
 * integer >= 1. Allocates O(batch) per call.
 */
export function limitMany<G>(
  fitness: (genome: G, signal: AbortSignal) => Promise<readonly number[]>,
  concurrency: number,
): VectorEvaluator<G> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError(
      `Async.limitMany: concurrency must be an integer >= 1, got ${concurrency}`,
    );
  }
  return (batch, signal) => collect(fitness, concurrency, batch, signal);
}

async function collect<G>(
  fitness: (genome: G, signal: AbortSignal) => Promise<readonly number[]>,
  concurrency: number,
  batch: readonly G[],
  signal: AbortSignal,
): Promise<readonly (readonly number[])[]> {
  const lists: (readonly number[])[] = [];
  const positions: number[] = [];
  for (let i = 0; i < batch.length; i++) {
    lists.push([]);
    positions.push(i);
  }
  const one = async (i: number, sig: AbortSignal): Promise<number> => {
    const list = await fitness(batch[i]!, sig);
    if (!sig.aborted) lists[i] = list.slice();
    return 0;
  };
  await evaluateBatch(one, concurrency, positions, new Float64Array(batch.length), signal);
  return lists;
}

async function evaluateBatch<G>(
  fitness: (genome: G, signal: AbortSignal) => Promise<number>,
  concurrency: number,
  batch: readonly G[],
  out: Float64Array,
  signal: AbortSignal,
): Promise<void> {
  const inner = new AbortController();
  const forward = (): void => {
    const reason: unknown = signal.reason;
    inner.abort(reason);
  };
  if (signal.aborted) forward();
  else signal.addEventListener("abort", forward);
  const cursor: Cursor = { next: 0, failed: false };
  cursor.next = 0;
  cursor.failed = false;
  const workers: Promise<void>[] = [];
  const w = concurrency < batch.length ? concurrency : batch.length;
  try {
    for (let k = 0; k < w; k++) workers.push(worker(fitness, batch, out, inner, cursor));
    await Promise.all(workers);
  } finally {
    signal.removeEventListener("abort", forward);
  }
}

async function worker<G>(
  fitness: (genome: G, signal: AbortSignal) => Promise<number>,
  batch: readonly G[],
  out: Float64Array,
  inner: AbortController,
  cursor: Cursor,
): Promise<void> {
  const sig = inner.signal;
  while (!cursor.failed && !sig.aborted && cursor.next < batch.length) {
    const i = cursor.next;
    cursor.next = i + 1;
    let value: number;
    try {
      value = await fitness(batch[i]!, sig);
    } catch (e) {
      if (!cursor.failed) {
        cursor.failed = true;
        inner.abort(e);
      }
      throw e;
    }
    if (!cursor.failed && !sig.aborted) out[i] = value;
  }
}
