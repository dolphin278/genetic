// Probe: ns per Random.float / Random.int through the real module, per runtime.
// stdout (checksums) must match across runtimes; timing on stderr.
import * as Random from "../../../src/Random.ts";

const rng = Random.stream(1n, 0, 0);
const N = 20_000_000;
for (let round = 0; round < 3; round++) {
  let t0 = performance.now();
  let s = 0;
  for (let i = 0; i < N; i++) s += Random.float(rng);
  const tf = performance.now() - t0;
  t0 = performance.now();
  let k = 0;
  for (let i = 0; i < N; i++) k += Random.int(rng, 1000);
  const ti = performance.now() - t0;
  console.log("round " + String(round) + " " + String(s) + " " + String(k));
  console.error(
    "round " +
      String(round) +
      " ns/float=" +
      ((tf * 1e6) / N).toFixed(2) +
      " ns/int=" +
      ((ti * 1e6) / N).toFixed(2),
  );
}
