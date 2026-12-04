// P8 (spec §12): String(x) of 10^5 seeded doubles across magnitudes prints the
// same digits on every runtime. Prints a hash of the strings plus a sample.
import * as Random from "../../../src/Random.ts";

const rng = Random.stream(88n, 0, 0);
let h = 0x811c_9dc5;
let sample = "";
for (let i = 0; i < 100_000; i++) {
  const u = Random.float(rng);
  const e = Random.int(rng, 80) - 40;
  // 10^e by repeated exact-op multiplication (Math.pow may differ by an ulp per runtime).
  let scale = 1;
  for (let k = 0; k < (e < 0 ? -e : e); k++) scale = e < 0 ? scale / 10 : scale * 10;
  let x = (u - 0.5) * scale;
  if (i % 7 === 0) x = Math.round(x);
  const s = String(x);
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x0100_0193);
  if (i % 20_000 === 0) sample += " " + s;
}
console.log("P8 string-hash " + (h >>> 0).toString(16) + sample);
console.log(
  "P8 specials " +
    String(0.1 + 0.2) +
    " " +
    String(-0) +
    " " +
    String(1e21) +
    " " +
    String(1e-7) +
    " " +
    String(123456789012345680000) +
    " " +
    String(5e-324) +
    " " +
    String(NaN) +
    " " +
    String(-Infinity),
);
