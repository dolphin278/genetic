/**
 * doc-snippets — type-checks every ```ts block in the docs and runs the ones marked `// @run` (spec §10.2).
 *
 * Sources: README.md, AGENTS.md, MIGRATION.md, docs/*.md (each if present) and
 * the `@example` block of every public module docstring (src/*.ts). Each block
 * becomes scripts/smoke/out/doc-snippets/<source>-<n>.ts, type-checked in one
 * `tsc` run against the library sources (`genetic/*` maps to src/*.ts through
 * tsconfig paths) with the strict flags of tsconfig.json. Blocks containing
 * `// @run` then run under `node` and `bun` (built package, through exports)
 * and must exit 0. If the next fenced block after a `@run` block is ```text,
 * that text is the block's expected stdout on both runtimes. A block containing
 * `// @same-as <path>` must equal that file once `// @` marker lines and the
 * file's leading comment lines are dropped (README quickstart = example).
 * A block containing `// @skip-check` is skipped (use for fragments). Markers
 * may instead sit in an HTML comment on the line before the fence, so readers
 * do not copy them: `<!-- @run @same-as examples/quickstart.ts -->`.
 *
 * Usage: node scripts/doc-snippets.ts   (exit 0 = all snippets check and run)
 */
import { execFile } from "node:child_process";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "scripts/smoke/out/doc-snippets");

async function exists(path: string): Promise<boolean> {
  try {
    await access(join(ROOT, path));
    return true;
  } catch {
    return false;
  }
}

interface Snippet {
  readonly name: string;
  readonly code: string;
  /** Expected stdout: the ```text block right after a `@run` block. */
  readonly expected: string | undefined;
}

interface Fenced {
  readonly lang: string;
  readonly body: string;
  /** The fence had a `<!-- @... -->` marker line above it. */
  readonly marked: boolean;
}

function fencedBlocks(md: string): Fenced[] {
  // An HTML comment on the line before a fence carries markers the reader never
  // sees: `<!-- @run @same-as examples/quickstart.ts -->` acts like those lines in the block.
  return [...md.matchAll(/^(?:<!-- (@[^\n]*?) -->\n\n?)?```(\w*)\n([\s\S]*?)^```/gm)].map((m) => ({
    lang: m[2]!,
    marked: m[1] !== undefined,
    body: (m[1] ?? "").replace(/(@\S+(?: [^@\s]+)?)\s*/g, "// $1\n") + m[3]!,
  }));
}

/** Code lines of a block or example file, without `// @` markers and leading comments. */
function codeLines(code: string, dropLeadingComments: boolean): string {
  const lines = code.split("\n").filter((l) => !/^\s*\/\/ @/.test(l));
  const start = dropLeadingComments ? lines.findIndex((l) => !l.startsWith("//")) : 0;
  return lines.slice(Math.max(start, 0)).join("\n").trim();
}

function docstringExample(src: string): string | undefined {
  const doc = src.trimStart().startsWith("/**") ? src.slice(0, src.indexOf("*/")) : "";
  const m = /@example\s*\n\s*\*\s*```ts\n([\s\S]*?)\n\s*\*\s*```/.exec(doc);
  return m === null ? undefined : m[1]!.replace(/^\s*\* ?/gm, "");
}

const snippets: Snippet[] = [];
let failed = false;
const mdFiles = ["README.md", "AGENTS.md", "MIGRATION.md"];
if (await exists("docs")) {
  for (const f of (await readdir(join(ROOT, "docs"))).toSorted())
    if (f.endsWith(".md")) mdFiles.push(`docs/${f}`);
}
for (const f of mdFiles) {
  if (!(await exists(f))) continue;
  const md = await readFile(join(ROOT, f), "utf8");
  const blocks = fencedBlocks(md);
  const markers = md.match(/^<!-- @/gm)?.length ?? 0;
  const attached = blocks.filter((b) => b.marked).length;
  if (markers > attached) {
    failed = true;
    console.error(`doc-snippets: ${f} has a <!-- @... --> marker not directly above a fence`);
  }
  let n = 0;
  for (const [i, b] of blocks.entries()) {
    if (b.lang !== "ts") continue;
    n++;
    const next = blocks[i + 1];
    const expected =
      b.body.includes("// @run") && next !== undefined && next.lang === "text"
        ? next.body
        : undefined;
    snippets.push({ name: `${f.replace(/[/.]/g, "_")}-${n}`, code: b.body, expected });
  }
}
for (const f of (await readdir(join(ROOT, "src"))).toSorted()) {
  if (!f.endsWith(".ts") || f.endsWith(".d.ts")) continue;
  const ex = docstringExample(await readFile(join(ROOT, "src", f), "utf8"));
  if (ex !== undefined)
    snippets.push({ name: `src_${f.slice(0, -3)}-example`, code: ex, expected: undefined });
}

for (const s of snippets) {
  const path = /\/\/ @same-as (\S+)/.exec(s.code)?.[1];
  if (path === undefined) continue;
  const file = await readFile(join(ROOT, path), "utf8");
  if (codeLines(s.code, false) !== codeLines(file, true)) {
    failed = true;
    console.error(`doc-snippets: ${s.name} differs from ${path}`);
  }
}

const checked = snippets.filter((s) => !s.code.includes("// @skip-check"));
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const s of checked) await writeFile(join(OUT, `${s.name}.ts`), `export {};\n${s.code}`);
await writeFile(
  join(OUT, "tsconfig.json"),
  JSON.stringify({
    extends: "../../../../tsconfig.json",
    compilerOptions: { noEmit: true, composite: false, incremental: false, declaration: false },
    include: ["*.ts"],
  }),
);

if (checked.length > 0) {
  try {
    await run(join(ROOT, "node_modules/.bin/tsc"), ["-p", join(OUT, "tsconfig.json")], {
      cwd: ROOT,
    });
  } catch (e) {
    failed = true;
    const out = e instanceof Error && "stdout" in e ? String(e.stdout) : String(e);
    console.error(`doc-snippets: type errors\n${out}`);
  }
}

const runnable = checked.filter((s) => s.code.includes("// @run"));
if (!failed && runnable.length > 0) {
  // npm is npm.cmd on Windows, which execFile can only start through a shell.
  await run("npm", ["run", "--silent", "build"], {
    cwd: ROOT,
    shell: process.platform === "win32",
  });
  // Both runtimes a README reader may use; CI's quality job installs Bun.
  const runtimes: readonly (readonly [string, string])[] = [
    ["node", process.execPath],
    ["bun", "bun"],
  ];
  for (const s of runnable) {
    for (const [label, bin] of runtimes) {
      try {
        const { stdout } = await run(bin, [join(OUT, `${s.name}.ts`)], { cwd: ROOT });
        if (s.expected !== undefined && stdout !== s.expected) {
          failed = true;
          console.error(
            `doc-snippets: ${s.name} on ${label} printed ${JSON.stringify(stdout)}, the doc shows ${JSON.stringify(s.expected)}`,
          );
        }
      } catch (e) {
        failed = true;
        console.error(
          `doc-snippets: ${s.name} failed on ${label}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
}

if (failed) process.exit(1);
console.log(
  `doc-snippets: ok (${checked.length} type-checked, ${runnable.length} run on node and bun, ${snippets.filter((s) => s.expected !== undefined).length} outputs matched, ${snippets.length - checked.length} skipped)`,
);
