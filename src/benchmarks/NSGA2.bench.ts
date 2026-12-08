// NSGA2 micro benchmarks: the ranking of 2N rows (one survival step) and one
// whole generation through ask/tell, at N ∈ {100, 1000} and 2 or 3 objectives.
// Run: npm run bench:node | bench:bun | verify:v8.
import { bench, run } from "mitata";
import * as NSGA2 from "../NSGA2.ts";
import * as Random from "../Random.ts";
import * as RealVector from "../RealVector.ts";
import * as Pareto from "../internal/Pareto.ts";
import { reportOptimizationStatus, smoke } from "./_v8.ts";

const rng = Random.stream(1n, 0, 0);
const bodies: [string, () => void][] = [];
for (const n of [100, 1000]) {
  for (const m of [2, 3]) {
    const rows = 2 * n;
    const obj = new Float64Array(rows * m);
    for (let i = 0; i < obj.length; i++) obj[i] = Random.float(rng);
    const violation = new Float64Array(rows);
    const front = new Float64Array(rows);
    const score = new Float64Array(rows);
    const ws = Pareto.workspace(rows);
    bodies.push([
      `rank 2N rows, N=${n} m=${m}`,
      () => Pareto.rank(ws, obj, m, violation, rows, front, score),
    ]);

    const engine = NSGA2.makeManualExn({
      representation: RealVector.makeExn(RealVector.box(8, 0, 1)),
      sense: m === 2 ? ["minimize", "minimize"] : ["minimize", "minimize", "minimize"],
      populationSize: n,
      seed: 1n,
    });
    const lists: number[][] = [];
    for (let i = 0; i < n; i++) lists.push(Array.from({ length: m }, () => 0));
    bodies.push([
      `generation (ask, score, tell), N=${n} m=${m}`,
      () => {
        const batch = NSGA2.ask(engine);
        for (let i = 0; i < batch.length; i++) {
          const x = batch[i]!;
          const list = lists[i]!;
          for (let j = 0; j < m; j++) list[j] = x[j]! * (1 + x[7]!);
        }
        NSGA2.tell(engine, lists);
      },
    ]);
  }
}
// Warm-up so the tier report reflects steady state.
const warm = smoke ? 1 : 30;
for (let i = 0; i < warm; i++) for (const [, fn] of bodies) fn();
reportOptimizationStatus(Pareto.compare, "Pareto.compare");
reportOptimizationStatus(Pareto.rank, "Pareto.rank");
for (const [name, fn] of bodies) {
  if (smoke) fn();
  else bench(name, fn);
}
if (smoke) console.log(`NSGA2.bench smoke ok (${bodies.length} bodies)`);
else await run();
