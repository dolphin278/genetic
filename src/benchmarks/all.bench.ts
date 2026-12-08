// Runs every micro benchmark file in sequence (each registers its benches and
// awaits mitata's run(); mitata's registry is module state, so files run one
// after another rather than all registered at once). Module owners append
// their `<Module>.bench.ts` here.
// Usage: node src/benchmarks/all.bench.ts [--smoke]   (also: bun, node --allow-natives-syntax)
export {};

const modules: readonly string[] = [
  "./Random.bench.ts",
  "./DetMath.bench.ts",
  "./BitString.bench.ts",
  "./RealVector.bench.ts",
  "./Permutation.bench.ts",
  "./Selection.bench.ts",
  "./GA.bench.ts",
  "./Progress.bench.ts",
  "./CMAES.bench.ts",
  "./NSGA2.bench.ts",
];
for (const m of modules) {
  console.log(`\n# ${m}`);
  await import(m);
}
