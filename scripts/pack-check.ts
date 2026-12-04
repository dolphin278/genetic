/**
 * pack-check — asserts the npm tarball's file list (spec §11 quality).
 *
 * Runs `npm pack --dry-run --json` (which builds through `prepack`) and checks:
 *   - every public module ships src/<M>.js and src/<M>.d.ts;
 *   - every internal module ships src/internal/<M>.js and .d.ts (imported by
 *     the public modules), which package.json `exports` does not list;
 *   - nothing from src/tests, src/benchmarks, examples, scripts or bench ships;
 *   - no .ts sources ship (scriptc 0.5.0 cannot compile a package whose .ts
 *     modules import each other, probe P3), except .d.ts;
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
}
for (const m of await modules("src/internal")) {
  need(`src/internal/${m}.js`);
  need(`src/internal/${m}.d.ts`);
}
for (const p of ["LICENSE", "README.md", "package.json"]) need(p);
for (const p of ["AGENTS.md", "llms.txt", "MIGRATION.md"]) if (await exists(p)) need(p);
for (const f of await readdir(join(ROOT, "docs"))) if (f.endsWith(".md")) need(`docs/${f}`);
for (const p of files) {
  if (/^(src\/(tests|benchmarks)\/|examples\/|scripts\/|bench\/)/.test(p))
    problems.push(`must not ship: ${p}`);
  if (p.endsWith(".ts") && !p.endsWith(".d.ts"))
    problems.push(`must not ship TypeScript source (probe P3): ${p}`);
}

const pkg: unknown = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
const version =
  typeof pkg === "object" && pkg !== null && "version" in pkg ? String(pkg.version) : "";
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
