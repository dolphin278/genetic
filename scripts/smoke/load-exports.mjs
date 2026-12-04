// Loads every subpath the installed `genetic` package exports through both
// `import` and `require` (require of ES modules is unflagged from Node
// 22.12, the engines floor) and checks that both give the same non-empty set
// of exported names (keys, for JSON). A broken or missing condition for
// either loader fails.
// Plain JavaScript, so it runs on Node 22.12 without type stripping.
// Usage: copy it into a project that has the packed tarball installed and run
// `node load-exports.mjs` there (the ci.yml `exports` job does).
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = JSON.parse(
  await readFile(new URL("node_modules/genetic/package.json", import.meta.url), "utf8"),
);
const subpaths = Object.keys(pkg.exports);
if (subpaths.length === 0) throw new Error("genetic exports no subpaths");
let failed = 0;
for (const sub of subpaths) {
  const spec = "genetic" + sub.slice(1);
  try {
    // A JSON subpath (./package.json) needs the import attribute; its
    // namespace holds the object as `default`.
    const esm = Object.keys(
      sub.endsWith(".json")
        ? (await import(spec, { with: { type: "json" } })).default
        : await import(spec),
    ).toSorted();
    const cjs = Object.keys(require(spec)).toSorted();
    if (esm.length === 0) throw new Error("import gave no exports");
    if (esm.join(",") !== cjs.join(","))
      throw new Error(`import and require differ: ${esm.join(",")} | ${cjs.join(",")}`);
    console.log(`ok   ${spec} (${esm.length} names, import and require)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${spec}: ${e instanceof Error ? (e.code ?? e.message) : String(e)}`);
  }
}
console.log(`${subpaths.length - failed} of ${subpaths.length} subpaths load both ways`);
process.exitCode = failed === 0 ? 0 : 1;
