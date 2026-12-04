// P6 (spec §12): performance.now as a default clock and setTimeout-driven
// async evaluation, as GA.runAsync and examples/async-fitness.ts use them.
const clock: () => number = () => performance.now();
const t0 = clock();

function delay(ms: number, value: number): Promise<number> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

async function main(): Promise<void> {
  const ctrl = new AbortController();
  const out = new Float64Array(4);
  await Promise.all(
    [0, 1, 2, 3].map(async (i) => {
      out[i] = await delay(4 - i, i * i);
    }),
  );
  ctrl.abort(new Error("stop"));
  const elapsed = clock() - t0;
  console.log(
    "P6 " +
      String(out[0]) +
      "," +
      String(out[1]) +
      "," +
      String(out[2]) +
      "," +
      String(out[3]) +
      " aborted=" +
      String(ctrl.signal.aborted) +
      " monotonic=" +
      String(elapsed >= 0),
  );
}
await main();

export {};
