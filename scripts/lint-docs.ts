/**
 * lint-docs — enforces the documentation rules of spec §10.3.
 *
 * Always enforced (source side):
 *   - every module in src/*.ts and src/internal/*.ts starts with a docstring of
 *     at most 40 lines whose first line is `<Module> — <sentence>`;
 *   - every public module (src/*.ts) has src/tests/<Module>.test.ts;
 *   - every examples/*.ts and examples/stories/*.ts has a committed .out;
 *   - package.json exports list exactly one "./<Module>" subpath per public
 *     module (src/*.ts) plus "./package.json", and no export target points
 *     into src/internal or src/tests or src/benchmarks.
 * Enforced once AGENTS.md exists (the docs task has landed):
 *   - README.md and AGENTS.md contain the required links and consumer pointer;
 *   - every `name(` cited in llms.txt for a module is a real export of it;
 *   - every examples/*.ts and examples/stories/*.ts has a row in README.md (its
 *     file name appears there), and every story a section in docs/examples.md;
 *   - every `<Module>.<name>` and `genetic/<Module>` in the docs is a real export;
 *   - docs/glossary.md covers the docs' GA terms and the API's option names
 *     (scripts/lint-glossary.ts).
 *
 * Usage: node scripts/lint-docs.ts   (exit 0 = clean, 1 = violations listed)
 */
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkGlossary } from "./lint-glossary.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MAX_DOCSTRING_LINES = 40;
const CONSUMER_POINTER =
  "When working with `genetic`, read `node_modules/genetic/AGENTS.md` first.";
const REQUIRED_LINKS: readonly (readonly [string, readonly string[]])[] = [
  ["README.md", ["[AGENTS.md](./AGENTS.md)", "[llms.txt](./llms.txt)", CONSUMER_POINTER]],
  ["AGENTS.md", ["[llms.txt](./llms.txt)", CONSUMER_POINTER, "no root export"]],
];

const problems: string[] = [];

async function exists(path: string): Promise<boolean> {
  try {
    await access(join(ROOT, path));
    return true;
  } catch {
    return false;
  }
}

async function tsModules(dir: string): Promise<string[]> {
  const names = await readdir(join(ROOT, dir));
  return names
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".d.ts"))
    .map((n) => n.slice(0, -3))
    .toSorted();
}

/** The leading `/** ... *\/` block of a file, or undefined. */
function leadingDocstring(text: string): string | undefined {
  const t = text.trimStart();
  if (!t.startsWith("/**")) return undefined;
  const end = t.indexOf("*/");
  return end === -1 ? undefined : t.slice(0, end + 2);
}

async function checkDocstrings(dir: string, modules: readonly string[]): Promise<void> {
  for (const m of modules) {
    const file = `${dir}/${m}.ts`;
    const doc = leadingDocstring(await readFile(join(ROOT, file), "utf8"));
    if (doc === undefined) {
      problems.push(`${file}: must start with a module docstring (/** ... */)`);
      continue;
    }
    const lines = doc.split("\n");
    if (lines.length > MAX_DOCSTRING_LINES) {
      problems.push(`${file}: docstring is ${lines.length} lines, max ${MAX_DOCSTRING_LINES}`);
    }
    const first = (lines[1] ?? "").replace(/^\s*\*\s?/, "");
    if (!first.startsWith(`${m} — `)) {
      problems.push(`${file}: docstring must start "${m} — <one sentence>", got "${first}"`);
    }
  }
}

async function checkTests(modules: readonly string[]): Promise<void> {
  for (const m of modules) {
    if (!(await exists(`src/tests/${m}.test.ts`)))
      problems.push(`src/${m}.ts: missing src/tests/${m}.test.ts`);
  }
}

type ExportTarget = string | null | { readonly [condition: string]: ExportTarget };

function targets(t: ExportTarget): string[] {
  if (t === null) return [];
  if (typeof t === "string") return [t];
  return Object.values(t).flatMap(targets);
}

async function checkExports(): Promise<void> {
  const pkg: unknown = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  const exportsField =
    typeof pkg === "object" && pkg !== null && "exports" in pkg
      ? (pkg as { exports: unknown }).exports
      : undefined; // cast-ok: narrowed by `in`
  if (typeof exportsField !== "object" || exportsField === null) {
    problems.push("package.json: exports must be an object");
    return;
  }
  const map = exportsField as Record<string, ExportTarget>; // cast-ok: JSON object checked above
  // Exactly one subpath per public module, plus ./package.json: no root, no wildcard.
  const want = new Set(["./package.json", ...(await tsModules("src")).map((m) => `./${m}`)]);
  for (const key of Object.keys(map)) {
    if (!want.has(key))
      problems.push(`package.json: exports["${key}"] is not a public module subpath`);
  }
  for (const key of want) {
    if (!(key in map)) problems.push(`package.json: exports lacks "${key}"`);
    else if (key !== "./package.json") {
      const m = key.slice(2);
      const t = targets(map[key]!);
      if (!t.includes(`./src/${m}.js`) || !t.includes(`./src/${m}.d.ts`))
        problems.push(`package.json: exports["${key}"] must map to ./src/${m}.js and .d.ts`);
    }
  }
  for (const [key, value] of Object.entries(map)) {
    for (const target of targets(value)) {
      if (/\/(internal|tests|benchmarks)\//.test(target)) {
        problems.push(`package.json: exports["${key}"] exposes ${target}`);
      }
    }
  }
}

async function checkExamples(docsLanded: boolean): Promise<void> {
  if (!(await exists("examples"))) return;
  const examples = await tsModules("examples");
  const readme =
    docsLanded && (await exists("README.md"))
      ? await readFile(join(ROOT, "README.md"), "utf8")
      : "";
  for (const e of examples) {
    if (!(await exists(`examples/${e}.out`)))
      problems.push(`examples/${e}.ts: missing committed examples/${e}.out`);
    if (docsLanded && !readme.includes(`${e}.ts`))
      problems.push(`README.md: no gallery row for examples/${e}.ts`);
  }
  if (!(await exists("examples/stories"))) return;
  const gallery =
    docsLanded && (await exists("docs/examples.md"))
      ? await readFile(join(ROOT, "docs/examples.md"), "utf8")
      : "";
  for (const e of await tsModules("examples/stories")) {
    if (!(await exists(`examples/stories/${e}.out`)))
      problems.push(`examples/stories/${e}.ts: missing committed examples/stories/${e}.out`);
    if (docsLanded && !readme.includes(`stories/${e}.ts`))
      problems.push(`README.md: no gallery entry for examples/stories/${e}.ts`);
    if (docsLanded && !gallery.includes(`examples/stories/${e}.ts`))
      problems.push(`docs/examples.md: no section runs examples/stories/${e}.ts`);
  }
}

async function checkDocLinks(): Promise<void> {
  for (const [file, required] of REQUIRED_LINKS) {
    if (!(await exists(file))) {
      problems.push(`${file}: missing`);
      continue;
    }
    const text = await readFile(join(ROOT, file), "utf8");
    for (const r of required)
      if (!text.includes(r)) problems.push(`${file}: must contain ${JSON.stringify(r)}`);
  }
}

/** Each llms.txt bullet `genetic/<Module>...` citing `fn(` must name a real export of src/<Module>.ts. */
async function checkLlms(publicModules: readonly string[]): Promise<void> {
  if (!(await exists("llms.txt"))) {
    problems.push("llms.txt: missing");
    return;
  }
  const llms = await readFile(join(ROOT, "llms.txt"), "utf8");
  for (const line of llms.split("\n")) {
    const mod = /`genetic\/([A-Za-z]+)(?:\.js)?`/.exec(line)?.[1];
    if (mod === undefined) continue;
    if (!publicModules.includes(mod)) {
      problems.push(`llms.txt: cites unknown module genetic/${mod}`);
      continue;
    }
    const src = await readFile(join(ROOT, `src/${mod}.ts`), "utf8");
    for (const m of line.matchAll(/`([A-Za-z_$][\w$]*)\(/g)) {
      const name = m[1]!;
      const exported = new RegExp(
        `export (?:async )?function\\*? ?${name}\\b|export const ${name}\\b`,
      ).test(src);
      if (!exported) problems.push(`llms.txt: genetic/${mod} has no export named ${name}`);
    }
  }
}

/**
 * Every `<Module>.<name>` (e.g. `GA.runAsync`, `Stop.target`) and every
 * `genetic/<Module>` in the published docs and guides must exist: the module
 * is public and `name` is one of its exports. Keeps prose in step with the
 * `.d.ts` the reader will open (code blocks are type-checked by doc-snippets).
 */
async function checkApiRefs(publicModules: readonly string[]): Promise<void> {
  const files = ["README.md", "AGENTS.md", "MIGRATION.md", "llms.txt"];
  if (await exists("docs")) {
    for (const f of (await readdir(join(ROOT, "docs"))).toSorted())
      if (f.endsWith(".md") && f !== "benchmarks.md") files.push(`docs/${f}`);
  }
  const exportsOf = new Map<string, ReadonlySet<string>>();
  for (const m of publicModules) {
    const src = await readFile(join(ROOT, `src/${m}.ts`), "utf8");
    const names = src.matchAll(
      /^export (?:declare )?(?:async )?(?:function\*? ?|const |let |type |interface |class )(\w+)/gm,
    );
    exportsOf.set(m, new Set([...names].map((x) => x[1]!)));
  }
  const modulePattern = new RegExp(`(?<![\\w/.-])(${publicModules.join("|")})\\.(\\w+)`, "g");
  for (const f of files) {
    if (!(await exists(f))) continue;
    const lines = (await readFile(join(ROOT, f), "utf8")).split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(modulePattern)) {
        const [, mod, name] = m;
        if (["ts", "js", "d", "test", "md", "out"].includes(name!)) continue;
        if (!exportsOf.get(mod!)!.has(name!))
          problems.push(`${f}:${i + 1}: ${mod}.${name} is not an export of src/${mod}.ts`);
      }
      for (const m of line.matchAll(/["`]genetic\/(\w+)/g))
        if (!publicModules.includes(m[1]!))
          problems.push(`${f}:${i + 1}: genetic/${m[1]} is not a public module`);
    });
  }
}

const publicModules = await tsModules("src");
const internalModules = await tsModules("src/internal");
await checkDocstrings("src", publicModules);
await checkDocstrings("src/internal", internalModules);
await checkTests(publicModules);
await checkExports();
const docsLanded = await exists("AGENTS.md");
await checkExamples(docsLanded);
if (docsLanded) {
  await checkDocLinks();
  await checkLlms(publicModules);
  await checkApiRefs(publicModules);
  problems.push(...(await checkGlossary(ROOT, publicModules)));
} else {
  console.log(
    "lint-docs: AGENTS.md not present yet; README/AGENTS/llms.txt rules start when it lands",
  );
}

if (problems.length > 0) {
  console.error(`lint-docs: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(
  `lint-docs: ok (${publicModules.length} public + ${internalModules.length} internal modules)`,
);
