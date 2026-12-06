// P5 (spec §12): exactOptionalPropertyTypes with `?: ((g: G) => number) | undefined`
// function fields in a generic config record, read from a top-level generic function.
interface Config<G> {
  readonly populationSize: number;
  readonly fitness?: ((genome: G) => number) | undefined;
  readonly violation?: ((genome: G) => number) | undefined;
  readonly seed?: bigint | undefined;
}

function score<G>(c: Config<G>, g: G): string {
  const f = c.fitness;
  const v = c.violation;
  const fs = f === undefined ? "none" : String(f(g));
  const vs = v === undefined ? "none" : String(v(g));
  return fs + "/" + vs + "/" + String(c.seed ?? -1n) + "/" + String(c.populationSize);
}

const a: Config<Float64Array> = {
  populationSize: 4,
  fitness: (x) => x[0]! * 2,
  violation: undefined,
};
const b: Config<Float64Array> = { populationSize: 5, seed: 9n };
const c: Config<string> = {
  populationSize: 6,
  fitness: (s) => s.length,
  violation: (s) => (s === "ok" ? 0 : 1),
};
const x = new Float64Array([1.5]);
console.log(
  "P5 " + score(a, x) + " " + score(b, x) + " " + score(c, "ok") + " " + score(c, "nope"),
);
