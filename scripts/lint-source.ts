/**
 * lint-source — greps that keep the library deterministic and cast-free (spec §6, §11 quality).
 *
 * Rules (comments are stripped before matching, and for casts the text of
 * '...' and "..." literals too; a line ending in a
 * `// cast-ok: <reason>` or `// determinism-ok: <reason>` comment is exempt
 * from the matching rule):
 *   determinism  src/ (outside src/internal/DetMath.ts, src/tests, src/benchmarks)
 *                and examples/: no Math.random, Date.now, new Date, no libm
 *                transcendental (Math.log/exp/pow/cos/sin/tan/atan2/... ) and
 *                no `**` operator; use internal/DetMath instead.
 *   casts        src/ library files and examples/: no `as T` (except `as const`),
 *                no `any`, no @ts-ignore / @ts-expect-error / @ts-nocheck.
 *   sync-io      src/, scripts/, examples/, bench/: no `*Sync(` calls (async I/O only).
 *
 * Usage: node scripts/lint-source.ts   (exit 0 = clean, 1 = violations listed)
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function walk(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(ROOT, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== "out") out.push(...(await walk(path)));
    } else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Replaces comment text with spaces, keeping line structure and string literals. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote = "";
  while (i < src.length) {
    const c = src[i]!;
    const n = src[i + 1];
    if (quote !== "") {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = "";
      i++;
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
    } else if (c === "/" && n === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Blanks the text inside '...' and "..." literals (for the casts rule: English
 * such as "counts as still balancing" is not a cast). Template literals stay,
 * since their `${...}` parts are code.
 */
function stripQuoted(line: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote === "") {
      if (c === '"' || c === "'") quote = c;
      out += c;
    } else if (c === "\\") {
      out += "  ";
      i++;
    } else if (c === quote) {
      quote = "";
      out += c;
    } else {
      out += " ";
    }
  }
  return out;
}

interface Rule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly exempt: RegExp;
  readonly applies: (file: string) => boolean;
}

const isLibrary = (f: string): boolean =>
  f.startsWith("src/") && !/^src\/(tests|benchmarks)\//.test(f);
const isExample = (f: string): boolean => f.startsWith("examples/");

const RULES: readonly Rule[] = [
  {
    name: "determinism",
    pattern:
      /\bMath\.(random|log|log1p|log2|log10|exp|expm1|pow|cos|sin|tan|acos|asin|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|cbrt|hypot)\b|\bDate\.now\b|\bnew Date\b|\*\*/,
    exempt: /\/\/ determinism-ok: /,
    applies: (f) => (isLibrary(f) && f !== "src/internal/DetMath.ts") || isExample(f),
  },
  {
    name: "casts",
    pattern:
      /\bas (?!const\b)[A-Za-z_{([]|:\s*any\b|<any\b|\bany\[\]|@ts-(ignore|expect-error|nocheck)/,
    exempt: /\/\/ cast-ok: /,
    applies: (f) => isLibrary(f) || isExample(f),
  },
  {
    name: "sync-io",
    pattern: /\b\w+Sync\(/,
    exempt: /$^/,
    applies: () => true,
  },
];

const files = [
  ...(await walk("src")),
  ...(await walk("scripts")),
  ...(await walk("examples")),
  ...(await walk("bench")),
];
const problems: string[] = [];
// The rules' predicates match "/"-separated repository paths, which walk()
// builds on every platform; path.relative would turn them into "\\" paths on
// Windows and silently switch the library and example rules off.
for (const file of files) {
  const raw = await readFile(join(ROOT, file), "utf8");
  const rawLines = raw.split("\n");
  const code = stripComments(raw).split("\n");
  for (const rule of RULES) {
    if (!rule.applies(file)) continue;
    for (let i = 0; i < code.length; i++) {
      // Import/export renames (`import * as X`, `export { a as b }`) are not casts.
      const line =
        rule.name === "casts"
          ? stripQuoted(code[i]!.replace(/^\s*(import|export)\b.*$/, ""))
          : code[i]!;
      if (rule.pattern.test(line) && !rule.exempt.test(rawLines[i]!)) {
        problems.push(`${file}:${i + 1}: [${rule.name}] ${rawLines[i]!.trim()}`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error(`lint-source: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`lint-source: ok (${files.length} files)`);
