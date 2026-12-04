// P2 (spec §12): `Generator<Step<G>, Outcome<G>, void>` returned by a top-level
// generic function, consumed with for-of and with manual next().
interface Step<G> {
  readonly generation: number;
  readonly best: G;
}
interface Outcome<G> {
  readonly best: G;
  readonly reason: string;
}

function* steps<G>(start: G, next: (g: G) => G, n: number): Generator<Step<G>, Outcome<G>, void> {
  let g = start;
  for (let i = 0; i < n; i++) {
    g = next(g);
    yield { generation: i, best: g };
  }
  return { best: g, reason: "generations" };
}

let line = "P2 for-of";
for (const s of steps(1, (x) => x * 2, 5))
  line += " " + String(s.generation) + ":" + String(s.best);
console.log(line);
const it = steps("a", (x) => x + "b", 3);
let r = it.next();
let line2 = "P2 next";
while (r.done !== true) {
  line2 += " " + r.value.best;
  r = it.next();
}
console.log(line2 + " -> " + r.value.best + " " + r.value.reason);
const u8 = steps(
  new Uint8Array(2),
  (x) => {
    const y = x.slice();
    y[0] = y[0]! + 1;
    return y;
  },
  4,
);
let last = u8.next();
while (last.done !== true) last = u8.next();
console.log("P2 typed " + String(last.value.best[0]));
