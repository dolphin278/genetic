/**
 * pack-check — asserts the npm tarball's file list (spec §11 quality).
 *
 * Runs `npm pack --dry-run --json` (which builds through `prepack`) and checks:
 *   - every public module ships src/<M>.js, src/<M>.d.ts and src/<M>.d.cts;
 *   - every internal module ships src/internal/<M>.js, .d.ts and .d.cts
 *     (imported by the public modules), which package.json `exports` does
 *     not list;
 *   - every `exports` subpath but package.json has a `require` condition whose
 *     `types` is the shipped .d.cts of its `types` and whose `default` is the
 *     same .js, and `typesVersions` maps exactly those subpaths to src/*.d.cts (node10);
 *   - every examples/ program ships (.ts, its .out golden, examples/visual/
 *     helpers), so the docs' example citations resolve inside node_modules;
 *   - nothing from src/tests, src/benchmarks, scripts or bench ships;
 *   - no .ts sources ship under src/ (scriptc 0.5.0 cannot compile a package
 *     whose .ts modules import each other, probe P3), except declarations;
 *   - every relative link in a shipped .md/.txt, and every examples/ path it
 *     names (code span or GitHub URL), exists in the tarball;
 *   - LICENSE, README.md and package.json ship, and AGENTS.md, llms.txt and
 *     MIGRATION.md ship whenever they exist in the repository;
 *   - every docs/*.md ships (AGENTS.md sends agents to node_modules/genetic/docs/);
 *   - the install advice matches the version: while package.json holds a
 *     prerelease (`1.0.0-alpha.0`), the pages with install steps (README.md,
 *     docs/getting-started.md, docs/examples.md) say "not on npm yet" (plain
 *     `npm install genetic` gives 0.3.1, which has no `genetic/GA`); for a
 *     release, neither README.md nor any docs/*.md may say it.
 *
 * Usage: node scripts/pack-check.ts   (exit 0 = file list as expected)
 */
import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function exists(path: string): Promise<boolean> {
  try {
    await access(join(ROOT, path));
    return true;
  } catch {
    return false;
  }
}

async function modules(dir: string): Promise<string[]> {
  return (await readdir(join(ROOT, dir)))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .map((f) => f.slice(0, -3));
}

const { stdout } = await run("npm", ["pack", "--dry-run", "--json", "--ignore-scripts=false"], {
  cwd: ROOT,
  // npm is npm.cmd on Windows, which execFile can only start through a shell.
  shell: process.platform === "win32",
  maxBuffer: 16 * 1024 * 1024,
});
const parsed: unknown = JSON.parse(stdout.slice(stdout.indexOf("[")));
const entry = Array.isArray(parsed)
  ? (parsed[0] as { files?: { path: string }[] } | undefined)
  : undefined; // cast-ok: npm pack --json shape
const files = new Set((entry?.files ?? []).map((f) => f.path));

const problems: string[] = [];
const need = (p: string): void => {
  if (!files.has(p)) problems.push(`missing from tarball: ${p}`);
};
for (const m of await modules("src")) {
  need(`src/${m}.js`);
  need(`src/${m}.d.ts`);
  need(`src/${m}.d.cts`);
}
for (const m of await modules("src/internal")) {
  need(`src/internal/${m}.js`);
  need(`src/internal/${m}.d.ts`);
  need(`src/internal/${m}.d.cts`);
}
for (const dir of ["examples", "examples/stories", "examples/visual"]) {
  for (const f of await readdir(join(ROOT, dir))) {
    if (f.endsWith(".ts") || f.endsWith(".out")) need(`${dir}/${f}`);
  }
}
for (const p of ["LICENSE", "README.md", "package.json"]) need(p);
for (const p of ["AGENTS.md", "llms.txt", "MIGRATION.md"]) if (await exists(p)) need(p);
for (const f of await readdir(join(ROOT, "docs"))) if (f.endsWith(".md")) need(`docs/${f}`);
for (const p of files) {
  if (/^(src\/(tests|benchmarks)\/|scripts\/|bench\/)/.test(p))
    problems.push(`must not ship: ${p}`);
  if (p.startsWith("src/") && p.endsWith(".ts") && !p.endsWith(".d.ts"))
    problems.push(`must not ship TypeScript source (probe P3): ${p}`);
}

const pkgText = await readFile(join(ROOT, "package.json"), "utf8");
const pkg: unknown = JSON.parse(pkgText);
const version =
  typeof pkg === "object" && pkg !== null && "version" in pkg ? String(pkg.version) : "";

// The `require` condition: CommonJS declarations for the same ES module build.
const manifest = pkg as {
  exports?: Record<string, unknown>;
  typesVersions?: Record<string, Record<string, unknown>>;
}; // cast-ok: package.json shape, every field read below is checked
const shipped = (p: unknown): string | undefined =>
  typeof p === "string" && p.startsWith("./") && files.has(p.slice(2)) ? p : undefined;
for (const [sub, target] of Object.entries(manifest.exports ?? {})) {
  if (sub === "./package.json") continue;
  const t = target as {
    require?: { types?: unknown; default?: unknown };
    types?: unknown;
    default?: unknown;
  }; // cast-ok: checked field by field
  const types = shipped(t.types);
  const js = shipped(t.default);
  if (types === undefined || js === undefined) {
    problems.push(`exports["${sub}"]: types/default must name shipped files`);
    continue;
  }
  if (
    t.require?.types !== types.replace(/\.d\.ts$/, ".d.cts") ||
    shipped(t.require.types) === undefined
  )
    problems.push(
      `exports["${sub}"].require.types must be the shipped ${types.replace(/\.d\.ts$/, ".d.cts")}`,
    );
  if (t.require?.default !== js)
    problems.push(`exports["${sub}"].require.default must be ${js} (one ES module build)`);
  if (Object.keys(t)[0] !== "require")
    problems.push(`exports["${sub}"]: "require" must come first (conditions match in order)`);
}
// node10 resolution reads typesVersions: exactly the public subpaths, so an
// internal path does not type-check and then fail at runtime.
const publicNames = Object.keys(manifest.exports ?? {})
  .filter((sub) => sub !== "./package.json")
  .map((sub) => sub.slice(2));
const wanted = Object.fromEntries(publicNames.map((n) => [n, [`src/${n}.d.cts`]]));
if (JSON.stringify(manifest.typesVersions?.["*"]) !== JSON.stringify(wanted))
  problems.push(`typesVersions["*"] must map exactly the export subpaths to src/<name>.d.cts`);

// Citations: a relative link, or an examples/ path a reader is sent to, must
// open inside node_modules/genetic, not only on GitHub.
const shippedDocs = [...files].filter((p) => /\.(md|txt)$/.test(p) && !p.startsWith("examples/"));
const globMatch = (pattern: string): boolean => {
  if (pattern.endsWith("/")) return [...files].some((f) => f.startsWith(pattern));
  if (!pattern.includes("*")) return files.has(pattern);
  const re = new RegExp(`^${pattern.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]*")}$`);
  return [...files].some((f) => re.test(f));
};
for (const doc of shippedDocs) {
  const text = await readFile(join(ROOT, doc), "utf8");
  const base = doc.includes("/") ? doc.slice(0, doc.lastIndexOf("/") + 1) : "";
  for (const m of text.matchAll(/\]\((\.{1,2}\/[^)#\s]+)(#[^)]*)?\)/g)) {
    const target = new URL(m[1]!, `file:///${base}`).pathname.slice(1);
    if (!globMatch(target)) problems.push(`${doc}: link ${m[1]} is not in the tarball`);
  }
  const cited = [
    ...text.matchAll(/`(examples\/[^`\s]*)`/g),
    ...text.matchAll(/github\.com\/dolphin278\/genetic\/blob\/[^/]+\/(examples(?:\/[^)\s"`]*)?)/g),
  ];
  for (const m of cited) {
    const path = m[1]!.endsWith("/") || m[1]!.includes(".") ? m[1]! : `${m[1]!}/`;
    if (!globMatch(path)) problems.push(`${doc}: cites ${m[1]}, which is not in the tarball`);
  }
}
const prerelease = version.includes("-");
const NOTICE = "not on npm yet";
const says = async (doc: string): Promise<boolean> =>
  (await readFile(join(ROOT, doc), "utf8")).includes(NOTICE);
if (prerelease) {
  for (const doc of ["README.md", "docs/getting-started.md", "docs/examples.md"])
    if (!(await says(doc)))
      problems.push(
        `${doc}: version ${version} is a prerelease; say "${NOTICE}" and how to install`,
      );
} else {
  const docs = (await readdir(join(ROOT, "docs"))).filter((f) => f.endsWith(".md"));
  for (const doc of ["README.md", ...docs.map((f) => `docs/${f}`)])
    if (await says(doc))
      problems.push(`${doc}: version ${version} is a release; drop the "${NOTICE}" notice`);
}

if (problems.length > 0) {
  console.error(`pack-check: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`pack-check: ok (${files.size} files)`);
