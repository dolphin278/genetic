// P4 / D2 (spec §12, §7): hash of DetMath outputs over 10^5 seeded inputs.
// Identical on every target means no FMA contraction and no runtime libm.
// The same function backs src/tests/DetMath.test.ts (D2), which compares it
// with this probe's committed .out.
import { detMathHash } from "../../../src/tests/fixtures/DetMathHash.ts";

console.log("P4 detmath-hash " + detMathHash(100_000));
