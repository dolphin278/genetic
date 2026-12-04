/**
 * lint-glossary — docs/glossary.md must cover the GA words the docs use, the API's option names and every link into it.
 *
 * Called by scripts/lint-docs.ts (`npm run lint:docs`). Three rules:
 *   - every GA_TERMS word used in a published doc or example (README.md,
 *     AGENTS.md, MIGRATION.md, llms.txt, docs/*.md, examples/*.ts) has a
 *     glossary entry: a `### Term` heading or an item of an entry's
 *     `**Also called:**` line;
 *   - every API option name (GA.Config fields and string-literal options such
 *     as `kind: "ox"`, `Sense`, `Repair`, `StopReason`) appears in a glossary
 *     code span, so a reader can look up any name the `.d.ts` shows them;
 *   - every `glossary.md#anchor` link, and every `(#anchor)` inside the
 *     glossary, names a real heading.
 */
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const GLOSSARY = "docs/glossary.md";

/**
 * Words a newcomer may not know. Kept here, not derived from the glossary, so
 * deleting an entry cannot also delete the check that requires it. Matching
 * ignores case and allows a plural "s"/"es".
 */
const GA_TERMS: readonly string[] = [
  "allele",
  "ask/tell",
  "benchmark problem",
  "best-ever",
  "building block",
  "chromosome",
  "CMA-ES",
  "convergence",
  "crossover",
  "deceptive",
  "diversity",
  "elite",
  "elitism",
  "encoding",
  "epistasis",
  "evolution strategy",
  "evolution strategies",
  "evolutionary algorithm",
  "evolutionary computation",
  "exploitation",
  "exploration",
  "feasibility",
  "feasible",
  "fitness",
  "fitness function",
  "fitness landscape",
  "gene",
  "generation",
  "generational",
  "genetic algorithm",
  "genetic operator",
  "genetic programming",
  "genome",
  "genotype",
  "global optimum",
  "hill climbing",
  "individual",
  "infeasible",
  "island model",
  "knapsack",
  "local optimum",
  "local optima",
  "locus",
  "metaheuristic",
  "multi-objective",
  "mutation",
  "niching",
  "NSGA-II",
  "objective function",
  "offspring",
  "OneMax",
  "operator",
  "Pareto",
  "phenotype",
  "population",
  "premature convergence",
  "recombination",
  "representation",
  "roulette",
  "schema",
  "schemata",
  "search space",
  "selection",
  "selection pressure",
  "simulated annealing",
  "stagnation",
  "steady-state",
  "termination criterion",
  "tournament selection",
  "travelling salesman",
  "truncation selection",
];

interface Glossary {
  /** Lowercased headings and "Also called" items. */
  readonly terms: ReadonlySet<string>;
  readonly anchors: ReadonlySet<string>;
  /** The text of every inline code span. */
  readonly code: readonly string[];
}

async function exists(root: string, path: string): Promise<boolean> {
  try {
    await access(join(root, path));
    return true;
  } catch {
    return false;
  }
}

/** GitHub's heading anchor: lowercase, punctuation other than `-` dropped, spaces to `-`. */
function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");
}

function parseGlossary(text: string): Glossary {
  const terms = new Set<string>();
  const anchors = new Set<string>();
  for (const m of text.matchAll(/^#{1,6} (.+)$/gm)) {
    anchors.add(slug(m[1]!));
    terms.add(m[1]!.toLowerCase());
  }
  // An "Also called" paragraph runs to the next blank line; "x (note)" counts as "x".
  for (const m of text.matchAll(/\*\*Also called:\*\*([^]*?)(?:\n\n|$)/g)) {
    for (const item of m[1]!
      .replace(/\s+/g, " ")
      .replace(/\.\s*$/, "")
      .split(","))
      terms.add(
        item
          .replace(/\s+\(.*\)$/, "")
          .trim()
          .toLowerCase(),
      );
  }
  const code = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
  return { terms, anchors, code };
}

/** `term`, or its plural or singular, is a heading or an "Also called" item. */
function covers(g: Glossary, term: string): boolean {
  const t = term.toLowerCase();
  return g.terms.has(t) || g.terms.has(`${t}s`) || g.terms.has(t.replace(/s$/, ""));
}

/** A prose term: any case, optional plural. An API name (`exact`): as written. */
function wordPattern(word: string, exact: boolean): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return exact
    ? new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`)
    : new RegExp(`(?<![\\w-])${escaped}(?:e?s)?(?![\\w-])`, "i");
}

/** The string literals of a type expression, skipping indexed access (`Stop["kind"]`). */
function literals(s: string): string[] {
  return [...s.matchAll(/(?<!\[)"([a-z][\w-]*)"/g)].map((m) => m[1]!);
}

/** API option names, each with where it was found. Error-code unions are not vocabulary. */
async function apiVocabulary(
  root: string,
  publicModules: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const m of publicModules) {
    const src = await readFile(join(root, `src/${m}.ts`), "utf8");
    for (const line of src.split("\n")) {
      const kind = /\bkind: ((?:"[\w-]+"\s*\|?\s*)+)/.exec(line);
      if (kind !== null) for (const n of literals(kind[1]!)) names.set(n, `src/${m}.ts kind`);
      const alias = /^export type (\w+) =(.*)$/.exec(line);
      if (alias !== null && !/Error|Code/.test(alias[1]!))
        for (const n of literals(alias[2]!)) names.set(n, `src/${m}.ts ${alias[1]}`);
    }
  }
  const ga = await readFile(join(root, "src/GA.ts"), "utf8");
  const config = /^export interface Config<G> \{\n([^]*?)\n\}/m.exec(ga)?.[1] ?? "";
  for (const f of config.matchAll(/^ {2}readonly (\w+)\??: ([^;]+);/gm)) {
    if (f[2] === "undefined") continue; // declared only to reject 0.3's flags
    names.set(f[1]!, "GA.Config field");
    for (const n of literals(f[2]!)) names.set(n, `GA.Config.${f[1]}`);
  }
  return names;
}

/**
 * Files under `dir` (recursive, sorted) whose words readers see: guides (.md),
 * programs (.ts, not .d.ts) and the transcripts programs print (.out).
 */
async function scanned(root: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of (await readdir(join(root, dir), { withFileTypes: true })).toSorted((x, y) =>
    x.name < y.name ? -1 : x.name > y.name ? 1 : 0,
  )) {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...(await scanned(root, path)));
    else if (/\.(md|out)$/.test(e.name) || (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")))
      out.push(path);
  }
  return out;
}

/** Problems found, one line each; empty when the glossary is complete. */
export async function checkGlossary(
  root: string,
  publicModules: readonly string[],
): Promise<string[]> {
  if (!(await exists(root, GLOSSARY))) return [`${GLOSSARY}: missing`];
  const problems: string[] = [];
  const glossary = parseGlossary(await readFile(join(root, GLOSSARY), "utf8"));

  const files = ["README.md", "AGENTS.md", "MIGRATION.md", "llms.txt"];
  for (const dir of ["docs", "examples"]) {
    if (!(await exists(root, dir))) continue;
    files.push(...(await scanned(root, dir)));
  }
  const unknown = GA_TERMS.filter((t) => !covers(glossary, t)).map(
    (t) => [t, wordPattern(t, false)] as const,
  );
  const firstUse = new Map<string, string>();
  for (const f of files) {
    if (!(await exists(root, f))) continue;
    const lines = (await readFile(join(root, f), "utf8")).split("\n");
    lines.forEach((line, i) => {
      for (const [t, re] of unknown)
        if (!firstUse.has(t) && re.test(line)) firstUse.set(t, `${f}:${i + 1}`);
      const local = f === GLOSSARY ? [...line.matchAll(/\]\(#([\w-]+)\)/g)] : [];
      for (const m of [...line.matchAll(/glossary\.md#([\w-]+)/g), ...local])
        if (!glossary.anchors.has(m[1]!))
          problems.push(`${f}:${i + 1}: ${GLOSSARY}#${m[1]} is not a heading`);
    });
  }
  for (const [t, where] of firstUse)
    problems.push(`${where}: uses "${t}", which has no ${GLOSSARY} entry (heading or Also called)`);

  for (const [name, from] of await apiVocabulary(root, publicModules)) {
    const re = wordPattern(name, true);
    if (!glossary.code.some((c) => re.test(c)))
      problems.push(`${GLOSSARY}: API name \`${name}\` (${from}) appears in no code span`);
  }
  return problems;
}
