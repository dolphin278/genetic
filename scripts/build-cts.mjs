// build-cts — writes a CommonJS-format declaration (`X.d.cts`) next to every
// emitted `X.d.ts` under src/, so a TypeScript project that loads genetic with
// `require` (a "type": "commonjs" project under module node16/nodenext, or
// node10 through `typesVersions`) type-checks against declarations of the
// module format it actually uses. The runtime stays the one ES module build:
// the `require` export condition points `default` at the same `.js` (Node
// loads ES modules through require from 22.12, the engines floor).
//
// The only change from `.d.ts` is the relative specifiers: `"./GA.ts"`
// becomes `"./GA.cjs"`, which TypeScript resolves to `./GA.d.cts`. Any
// other relative specifier form fails the build, so a new emit shape cannot
// slip a `.d.cts` that silently imports the ES module declarations.
//
// It also fails the build when a declaration still holds an `@internal`
// member, so losing `stripInternal` cannot publish a package-private export.
//
// Plain JavaScript, so `npm pack` (prepack -> build) runs on Node 22.12
// without type stripping.
// Usage: node scripts/build-cts.mjs           (after tsc emitted the .d.ts)
//        node scripts/build-cts.mjs --clean   (delete every src/**/*.d.cts)
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const DIRS = ["", "internal"];
// A relative module specifier after `from` or inside `import(`.
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(["'])(\.\.?\/[^"']*)\2/g;

/** The `.d.cts` text for one `.d.ts` file, or throws naming the offending specifier. */
function toCts(text, file) {
  return text.replace(SPECIFIER, (_all, lead, quote, spec) => {
    if (!spec.endsWith(".ts") || spec.endsWith(".d.ts"))
      throw new Error(`build-cts: ${file}: relative specifier ${spec} does not end in .ts`);
    return `${lead}${quote}${spec.slice(0, -3)}.cjs${quote}`;
  });
}

const clean = process.argv.includes("--clean");
let written = 0;
for (const dir of DIRS) {
  const abs = join(SRC, dir);
  const names = await readdir(abs);
  for (const name of names) {
    if (name.endsWith(".d.cts")) await rm(join(abs, name));
  }
  if (clean) continue;
  for (const name of names) {
    if (!name.endsWith(".d.ts")) continue;
    const from = join(abs, name);
    const out = join(abs, `${name.slice(0, -5)}.d.cts`);
    const text = await readFile(from, "utf8");
    if (text.includes("@internal"))
      throw new Error(
        `build-cts: ${join(dir, name)}: @internal member not stripped (stripInternal)`,
      );
    await writeFile(out, toCts(text, join(dir, name)));
    written++;
  }
}
if (!clean && written === 0) throw new Error("build-cts: no src/**/*.d.ts found; run tsc first");
