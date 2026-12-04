// Turns a bench/driver.ts CSV into docs/benchmarks.md and the README's
// benchmark block (between `<!-- bench:begin` and `<!-- bench:end -->`).
// Usage: node bench/report.ts [results.csv [compare.csv]] [--allow-loaded]
// Default: the published CSVs pinned below, so regenerating the page does not
// depend on which CSV in bench/results was written last. With a second CSV,
// its B4 rows (and their system rows) replace the first CSV's.
// Refuses a CSV whose `system` load1 rows exceed 1 per core unless
// --allow-loaded; the page states the load either way.
// Every number in both outputs comes from the CSV; the prose states only how
// to read the tables. Medians come with [p25, p75] over rounds (or seeds).
// Comparisons are paired within a round (the driver runs every target once
// per round, in fresh processes): per round 100 * (B - A) / A, then the median
// over rounds with an exact binomial order-statistic interval (>= 95%
// coverage for the population median, assuming independent rounds). A
// difference is called only when the whole interval lies beyond the larger of
// a 3% practical floor and the largest A/A effect seen in any round.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Smallest effect worth reporting, in percent. */
const FLOOR = 3;

interface Row {
  readonly date: string;
  readonly commit: string;
  readonly host: string;
  readonly os: string;
  readonly arch: string;
  readonly runtime: string;
  readonly version: string;
  readonly bench: string;
  readonly config: string;
  readonly seed: string;
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
}

/** The published full driver run (B2, B3, B5, and B4 unless replaced). */
const PUBLISHED = "bench/results/2026-12-04-784bf1c-apple-m1-pro.csv";
/**
 * The published B4 run, after the comparison was fixed to score every library
 * within the budget (`node bench/driver.ts --rounds 0 --skip-quality`).
 */
const PUBLISHED_COMPARE = "bench/results/2026-12-04-8c2f368-apple-m1-pro.csv";

/** A B4 row: the comparison itself, or the load readings of its processes. */
const isCompare = (r: Row): boolean =>
  r.bench === "compare-onemax" || (r.bench === "system" && r.config.startsWith("compare-"));

function parse(text: string): Row[] {
  const lines = text.trim().split("\n").slice(1);
  return lines.map((l) => {
    const f = l.split(",");
    if (f.length !== 13) throw new Error(`bad CSV line: ${l}`);
    return {
      date: f[0]!,
      commit: f[1]!,
      host: f[2]!,
      os: f[3]!,
      arch: f[4]!,
      runtime: f[5]!,
      version: f[6]!,
      bench: f[7]!,
      config: f[8]!,
      seed: f[9]!,
      metric: f[10]!,
      value: Number(f[11]),
      unit: f[12]!,
    };
  });
}

/** Linear-interpolated quantile of an unsorted sample. */
function quantile(xs: readonly number[], q: number): number {
  const s = xs.slice().sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}
const median = (xs: readonly number[]): number => quantile(xs, 0.5);

function fmt(x: number): string {
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1000) return x.toFixed(0);
  if (a >= 100) return x.toFixed(1);
  if (a >= 1) return x.toFixed(2);
  return x.toPrecision(3);
}
const spread = (xs: readonly number[]): string =>
  xs.length === 0
    ? "—"
    : `${fmt(median(xs))} [${fmt(quantile(xs, 0.25))}, ${fmt(quantile(xs, 0.75))}]`;

function matches(r: Row, f: Partial<Row>): boolean {
  return Object.entries(f).every(([k, v]) => r[k as keyof Row] === v); // cast-ok: keys of Partial<Row>
}

function pick(rows: readonly Row[], f: Partial<Row>): number[] {
  return rows.filter((r) => matches(r, f)).map((r) => r.value);
}

/** Values by seed (the round, for timed rows). */
function bySeed(rows: readonly Row[], f: Partial<Row>): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) if (matches(r, f)) m.set(r.seed, r.value);
  return m;
}

/** Per-round percent change of B against A, 100 * (B - A) / A, over rounds present in both. */
function paired(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number[] {
  const out: number[] = [];
  for (const [seed, x] of a) {
    const y = b.get(seed);
    if (y !== undefined) out.push((100 * (y - x)) / x);
  }
  return out;
}

/** P(X <= k) for X ~ Binomial(n, 1/2). */
function binomCdf(k: number, n: number): number {
  let p = 0;
  let c = 1; // C(n, 0)
  for (let i = 0; i <= k; i++) {
    p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return p / 2 ** n;
}

interface Effect {
  readonly median: number;
  readonly lo: number;
  readonly hi: number;
  readonly n: number;
}

/** Median of paired effects with the exact order-statistic interval; undefined below 6 rounds. */
function effect(xs: readonly number[]): Effect | undefined {
  const n = xs.length;
  const s = xs.slice().sort((a, b) => a - b);
  // Largest k with P(X <= k - 1) <= 0.025: [s_k, s_(n-k+1)] covers the median with >= 95%.
  let k = 0;
  while (k < n && binomCdf(k, n) <= 0.025) k++;
  if (k === 0) return undefined;
  return { median: median(s), lo: s[k - 1]!, hi: s[n - k]!, n };
}

const pct = (x: number): string => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`;
const interval = (e: Effect): string => `${pct(e.median)} [${pct(e.lo)}, ${pct(e.hi)}]`;

/** "−39.2% [−40.1%, −38.5%] faster"; "inconclusive" when the interval reaches the threshold. */
function effectCell(e: Effect | undefined, threshold: number): string {
  if (e === undefined) return "— (fewer than 6 rounds)";
  const verdict = e.lo > threshold ? "slower" : e.hi < -threshold ? "faster" : "inconclusive";
  return `${interval(e)} ${verdict}`;
}

const maxAbs = (xs: readonly number[]): number => Math.max(0, ...xs.map((x) => Math.abs(x)));

function uniq(xs: readonly string[]): string[] {
  return [...new Set(xs)];
}

function table(head: readonly string[], body: readonly (readonly string[])[]): string {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...body.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
}

const ORDER = ["node", "node-aa", "bun", "bun-compile", "bun-aot", "scriptc", "scriptc-pkg"];

async function main(): Promise<void> {
  const allowLoaded = process.argv.includes("--allow-loaded");
  const args = process.argv.slice(2).filter((a) => a !== "--allow-loaded");
  const [file, compareFile] =
    args.length === 0
      ? [join(ROOT, PUBLISHED), join(ROOT, PUBLISHED_COMPARE)]
      : [args[0]!, args[1] ?? args[0]!];
  const rel = file.replace(ROOT, "");
  const compareRel = compareFile.replace(ROOT, "");
  const compareRows = parse(await readFile(compareFile, "utf8")).filter(isCompare);
  const rows = [
    ...parse(await readFile(file, "utf8")).filter((r) => !isCompare(r)),
    ...compareRows,
  ];
  // Refuse a CSV measured on a loaded machine unless asked: load inflates every
  // runtime alike, so the A/A pair shows only part of it.
  const loads = rows.filter((r) => r.bench === "system" && r.metric.startsWith("load1"));
  const cores = pick(rows, { bench: "system", metric: "cores" })[0] ?? Number.NaN;
  const loaded = loads.filter((r) => r.value > cores);
  if (loaded.length > 0 && !allowLoaded) {
    const worst = Math.max(...loaded.map((r) => r.value));
    throw new Error(
      `${file}: ${loaded.length} load readings above 1 per core (max ${worst.toFixed(1)}); rerun on a quiet machine or pass --allow-loaded`,
    );
  }
  const first = rows[0]!;
  const ov = rows.filter((r) => r.bench === "e2e-overhead");
  const runtimes = ORDER.filter((rt) => ov.some((r) => r.runtime === rt));
  const version = (rt: string): string => rows.find((r) => r.runtime === rt)?.version ?? "?";
  const rounds = pick(rows, {
    runtime: "node",
    bench: "e2e-process",
    config: "overhead",
    metric: "wall",
  }).length;
  const out: string[] = [];

  out.push("# Benchmarks");
  out.push("");
  const sources = compareRel === rel ? rel : `${rel} and ${compareRel} (B4)`;
  const b4 = compareRows[0];
  if (b4 === undefined) throw new Error(`${compareFile}: no compare-onemax rows`);
  const sameRun = compareRel === rel;
  out.push(`<!-- Generated by bench/report.ts from ${sources}; do not edit by hand. -->`);
  out.push("");
  out.push(
    `How fast genetic is, on which runtime, against which libraries, and how good its answers are at fixed budgets. Every number below comes from ${sameRun ? "one driver run" : "two driver runs (B4 against other libraries from the second)"} on one machine; rerun it on yours before relying on a ratio.`,
  );
  out.push("");
  out.push("## Setup");
  out.push("");
  const loadValues = loads.map((r) => r.value);
  const loadText =
    loads.length === 0
      ? "not recorded"
      : `1-minute load median ${fmt(median(loadValues))}, max ${fmt(Math.max(...loadValues))}, on ${cores} cores; ${loaded.length} of ${loads.length} readings above 1 per core`;
  out.push(
    table(
      ["item", "value"],
      [
        ["date (UTC)", first.date],
        ["commit", `\`${first.commit}\``],
        ...(sameRun ? [] : [["B4 run (date, commit)", `${b4.date}, \`${b4.commit}\``]]),
        ["machine", `${first.host}, ${first.os} ${first.arch}`],
        ["machine load", loadText],
        [
          "rounds",
          `${rounds} interleaved rounds per runtime (fresh process each), start target rotated per round`,
        ],
        ...runtimes.map((rt) => [rt, `\`${version(rt)}\``]),
      ],
    ),
  );
  out.push("");
  out.push("Regenerate (macOS or Linux; `BUN_AOT` optional):");
  out.push("");
  out.push("```sh");
  out.push("npm ci && (cd bench/compare && npm ci --ignore-scripts)");
  out.push(
    "BUN_AOT=/path/to/bun-canary node bench/driver.ts   # writes bench/results/<date>-<commit>-<host>.csv",
  );
  out.push(
    "node bench/report.ts <that.csv>                    # rewrites this page and the README block",
  );
  out.push(
    "node bench/driver.ts --rounds 0 --skip-quality     # B4 alone; then: node bench/report.ts <full.csv> <b4.csv>",
  );
  out.push("```");
  out.push("");
  out.push(
    `\`node bench/report.ts${loaded.length > 0 ? " --allow-loaded" : ""}\` with no CSV arguments rebuilds this page from the CSVs named above.`,
  );
  out.push("");
  out.push(
    "Targets: `node` and `node-aa` run the emitted `src/*.js`; `bun`, `bun-compile`, `bun-aot` and `scriptc` build from genetic's TypeScript sources (tsconfig `paths`); `scriptc-pkg` is scriptc building the same program against the packed and installed npm package, as a user of the package gets it.",
  );
  out.push("");
  out.push(
    `Cells read \`median [p25, p75]\`. Comparisons are paired within a round: per round \`100 × (B − A) / A\` (negative = B takes less time), then the median over rounds with an exact order-statistic interval of at least 95% coverage. \`node-aa\` (and \`genetic-v1-aa\` in B4) is a second, identical run: the A/A pair shows how much two runs of the same thing differ. A difference is called \`faster\` or \`slower\` only when the whole interval lies beyond the larger of ${FLOOR}% and the largest A/A change in any round; otherwise it is \`inconclusive\`.`,
  );

  // ---- B2 engine overhead -------------------------------------------------
  const configs = uniq(ov.map((r) => r.config));
  const M = "ns_per_member_generation";
  const series = (rt: string, config: string): Map<string, number> =>
    bySeed(ov, { runtime: rt, config, metric: M });
  const threshold = new Map<string, number>();
  for (const c of configs)
    threshold.set(c, Math.max(FLOOR, maxAbs(paired(series("node", c), series("node-aa", c)))));
  const vsNode = (rt: string, c: string): Effect | undefined =>
    effect(paired(series("node", c), series(rt, c)));
  out.push("");
  out.push("## Engine overhead per population member (B2)");
  out.push("");
  out.push(
    "Time per population member per generation, in ns, through ask/tell: the timed batch's time divided by generations × population size N. Generational replacement keeps one elite and evaluates N − 1 children per generation; plus evaluates N. `tiny` is an 8-gene representation with near-empty operators and fitness `g[0]`: the engine's own cost (ordering, selection, bookkeeping, operator calls). `onemax` is BitString L=1000 with the default operators and OneMax fitness: what a user gets by default. Lower is better.",
  );
  out.push("");
  out.push(
    table(
      ["config", ...runtimes],
      configs.map((c) => [
        c,
        ...runtimes.map((rt) => spread(pick(ov, { runtime: rt, config: c, metric: M }))),
      ]),
    ),
  );
  out.push("");
  out.push(
    "Time against node, paired by round (negative = less time than node), and the threshold each verdict used:",
  );
  out.push("");
  const others = runtimes.filter((rt) => rt !== "node");
  out.push(
    table(
      ["config", "threshold", ...others],
      configs.map((c) => [
        c,
        `${threshold.get(c)!.toFixed(1)}%`,
        ...others.map((rt) => effectCell(vsNode(rt, c), threshold.get(c)!)),
      ]),
    ),
  );
  out.push("");
  out.push(
    "Warm-up before each timed batch runs in chunks of 1/20 of the batch, at least 10× the earlier fixed warm-up, until the median of the last 5 chunks is within 2% of the 5 before (a plateau), or to 4× that minimum. The earlier fixed warm-up (a quarter of the timed batch) ended before tiering settled.",
  );
  out.push("");
  out.push(
    table(
      [
        "config",
        "evaluations per generation",
        "timed generations",
        "warm-up generations (min–max over runs)",
        "plateau detected",
      ],
      configs.map((c) => {
        const ev = pick(ov, { runtime: "node", config: c, metric: "evaluations" });
        const gens = pick(ov, { runtime: "node", config: c, metric: "generations" });
        const warm = pick(ov, { config: c, metric: "warmup_generations" });
        const plateau = pick(ov, { config: c, metric: "warmup_plateau" });
        return [
          c,
          fmt(ev[0]! / gens[0]!),
          String(gens[0]),
          `${Math.min(...warm)}–${Math.max(...warm)}`,
          `${plateau.filter((x) => x === 1).length} of ${plateau.length} runs`,
        ];
      }),
    ),
  );

  // ---- B5 process ---------------------------------------------------------
  out.push("");
  out.push("## Startup, memory, binary size (B5)");
  out.push("");
  out.push(
    "`startup` is the wall time of a whole process that loads genetic, runs one generation of a 10-member GA and prints one line. Peak RSS is from `/usr/bin/time`. The first run of a fresh native binary on macOS pays a one-time signature check; the medians absorb it.",
  );
  out.push("");
  const proc = (rt: string, config: string, metric: string): number[] =>
    pick(rows, { runtime: rt, bench: "e2e-process", config, metric });
  out.push(
    table(
      [
        "runtime",
        "startup ms",
        "startup peak RSS MiB",
        "overhead.ts peak RSS MiB",
        "binary MiB (overhead.ts)",
      ],
      runtimes.map((rt) => {
        const size = pick(rows, {
          runtime: rt,
          bench: "e2e-binary",
          config: "overhead",
          metric: "size",
        });
        return [
          rt,
          spread(proc(rt, "startup", "wall")),
          spread(proc(rt, "startup", "peak_rss")),
          spread(proc(rt, "overhead", "peak_rss")),
          size.length === 0 ? "— (needs the runtime)" : fmt(size[0]!),
        ];
      }),
    ),
  );

  // ---- B3 quality ---------------------------------------------------------
  const q = rows.filter((r) => r.bench === "e2e-quality");
  if (q.length > 0) {
    out.push("");
    out.push("## Solution quality at fixed budgets (B3)");
    out.push("");
    out.push(
      "15 fixed seeds per problem, default operators unless stated. The runs are seeded and use DetMath, so every runtime must print the same per-seed values; the last column checks that. `scriptc-pkg` does not run this program.",
    );
    out.push("");
    const qRuntimes = ORDER.filter((rt) => q.some((r) => r.runtime === rt));
    const keys = uniq(q.map((r) => `${r.config}|${r.metric}|${r.unit}`));
    out.push(
      table(
        ["problem", "metric", "median [p25, p75]", "min", "max", "seeds", "identical on"],
        keys.map((k) => {
          const [config, metric, unit] = k.split("|") as [string, string, string];
          const ref = q.filter(
            (r) => r.runtime === "node" && r.config === config && r.metric === metric,
          );
          const xs = ref.map((r) => r.value);
          const same = qRuntimes.filter((rt) =>
            ref.every((r0) =>
              q.some((r) =>
                matches(r, { runtime: rt, config, metric, seed: r0.seed, value: r0.value }),
              ),
            ),
          );
          return [
            config,
            `${metric} (${unit})`,
            spread(xs),
            fmt(Math.min(...xs)),
            fmt(Math.max(...xs)),
            String(xs.length),
            same.length === qRuntimes.length
              ? `all ${same.length} runtimes`
              : `only ${same.join(", ")}`,
          ];
        }),
      ),
    );
    out.push("");
    out.push(
      table(
        ["runtime", "quality.ts wall s (one run)"],
        qRuntimes.map((rt) => [rt, fmt(proc(rt, "quality", "wall")[0]! / 1000)]),
      ),
    );
  }

  // ---- B4 compare ---------------------------------------------------------
  const c = rows.filter((r) => r.bench === "compare-onemax");
  const libs = uniq(c.map((r) => r.config));
  const lib = (name: string): string => {
    const l = libs.find((x) => x.startsWith(name + "@"));
    if (l === undefined) throw new Error(`${file}: no compare-onemax rows for ${name}`);
    return l;
  };
  const v1 = lib("genetic-v1");
  const PE = "ms_per_1e6_evals";
  const PC = "ms_per_1e6_children";
  const cs = (l: string, metric: string): Map<string, number> => bySeed(c, { config: l, metric });
  const thrEval = Math.max(FLOOR, maxAbs(paired(cs(v1, PE), cs(lib("genetic-v1-aa"), PE))));
  const thrChild = Math.max(FLOOR, maxAbs(paired(cs(v1, PC), cs(lib("genetic-v1-aa"), PC))));
  const perEval = (l: string): Effect | undefined => effect(paired(cs(v1, PE), cs(l, PE)));
  const perChild = (l: string): Effect | undefined => effect(paired(cs(v1, PC), cs(l, PC)));
  const childrenPerEval = (l: string): number[] => {
    const ev = cs(l, "evaluations");
    return [...cs(l, "children")].map(([s, x]) => x / ev.get(s)!);
  };
  const compareRounds = cs(v1, PE).size;
  out.push("");
  out.push("## Against other npm libraries, equal fitness calls (B4)");
  out.push("");
  out.push(
    "OneMax, L = 1000, population 100, a budget of 50 000 fitness evaluations, on node. One scoring function serves every library: it counts the evaluations, keeps the best score seen, and stops the library on the call after the 50 000th, so no library scores a genome beyond the budget, and `best` is the best genome scored within it (not the library's own report, which for some is only the last population's best). Equal fitness calls are not equal work: the libraries breed different numbers of children per evaluation, so each run also counts its crossover and mutate calls and the children it bred, and time is given both per 10^6 evaluations and per 10^6 children. genetic v1 uses its own BitString presets (uniform crossover at rate 0.9, flip at 1/L, tournament-2, seeded); the other libraries get user-side operators written in the benchmark, with the same algorithms on plain arrays and `Math.random`. `random-search` scores 50 000 random genomes: the floor a GA must beat at this budget. Each library runs in a fresh process per round, interleaved.",
  );
  out.push("");
  out.push(`Work done per run, median [min, max] over ${compareRounds} rounds:`);
  out.push("");
  const mm = (xs: readonly number[]): string =>
    xs.length === 0
      ? "—"
      : Math.min(...xs) === Math.max(...xs)
        ? fmt(xs[0]!)
        : `${fmt(median(xs))} [${fmt(Math.min(...xs))}, ${fmt(Math.max(...xs))}]`;
  out.push(
    table(
      [
        "library",
        "evaluations",
        "children bred",
        "children per evaluation",
        "crossover calls",
        "mutate calls",
        "best within the budget (max 1000)",
      ],
      libs.map((l) => {
        const ratio = childrenPerEval(l);
        return [
          `\`${l}\``,
          mm(pick(c, { config: l, metric: "evaluations" })),
          mm(pick(c, { config: l, metric: "children" })),
          ratio.length === 0 ? "—" : fmt(median(ratio)),
          mm(pick(c, { config: l, metric: "crossover_calls" })),
          mm(pick(c, { config: l, metric: "mutate_calls" })),
          mm(pick(c, { config: l, metric: "best" })),
        ];
      }),
    ),
  );
  out.push("");
  out.push(
    `Time, and time against \`genetic-v1\` paired by round (negative = less time than genetic v1; thresholds from the A/A pair: ${thrEval.toFixed(1)}% per evaluation, ${thrChild.toFixed(1)}% per child):`,
  );
  out.push("");
  out.push(
    table(
      [
        "library",
        "ms per 10^6 evaluations",
        "per evaluation vs genetic-v1",
        "ms per 10^6 children",
        "per child vs genetic-v1",
        "peak RSS MiB",
      ],
      libs.map((l) => {
        const hasChildren = pick(c, { config: l, metric: PC }).length > 0;
        return [
          `\`${l}\``,
          spread(pick(c, { config: l, metric: PE })),
          l === v1 ? "baseline" : effectCell(perEval(l), thrEval),
          spread(pick(c, { config: l, metric: PC })),
          l === v1 ? "baseline" : hasChildren ? effectCell(perChild(l), thrChild) : "—",
          spread(pick(c, { config: l, metric: "peak_rss" })),
        ];
      }),
    ),
  );
  out.push("");
  out.push(
    "`genetic-v1-bare` is genetic v1 without the counting wrappers around its operators: its per-evaluation row is what the instrumentation costs.",
  );
  out.push("");
  out.push(
    "What differs between the libraries, by their APIs (genetic-js's elitism is the one setting that could be matched, and is):",
  );
  out.push("");
  out.push(
    "- `genetic-v1`: seeded, tournament-2, elitism 0 so every generation breeds and evaluates 100 children; `Uint8Array` genomes reused in place.",
  );
  out.push(
    "- `genetic@0.3.1`: roulette selection only, no elitism; calls crossover for every child (without a crossover draw the second parent is the first), JSON-clones each child, one `setImmediate` per generation, unseeded. Its roulette uses raw scores, so on OneMax (all scores near 500) the best genome is barely likelier to breed than the worst: it evolves, weakly; compare its best with `random-search`.",
  );
  out.push(
    "- `genetic-js`: tournament-2; its elitism (`fittestAlwaysSurvives`) is configurable and is off here, as genetic-v1 runs with elitism 0, so both breed 49 900 children from 50 000 evaluations (with it on, genetic-js breeds 49 401); each crossover call returns two children; JSON-clones every parent and re-creates user functions with `eval` each run; per-generation notifications are off (they JSON-serialise the population); unseeded.",
  );
  out.push(
    "- `geneticalgorithm` and `ga-island`: pairwise contests instead of tournaments (the loser is replaced by a mutant or crossover child of the winner); both contestants are evaluated in every contest, so they breed far fewer children per evaluation. geneticalgorithm reads only the first child its crossover function returns, so the benchmark's crossover breeds just that one; it is given a full random population (given one genome it fills the rest with mutants of it); unseeded.",
  );

  out.push("");
  out.push("## Not measured");
  out.push("");
  const missing = ORDER.filter((rt) => !runtimes.includes(rt));
  out.push(
    `- Node 24: not installed on the benchmark machine; CI's test matrix covers its correctness, not its speed.${missing.length > 0 ? ` Also missing from this run: ${missing.join(", ")}.` : ""}`,
  );
  out.push(
    "- Per-operator microbenchmarks (B1) live in `src/benchmarks/` (`npm run bench:node`, `npm run bench:bun`).",
  );
  out.push("");
  await writeFile(join(ROOT, "docs/benchmarks.md"), out.join("\n"));

  // ---- README block: headline numbers, each a cell of the tables above ----
  const us = (rt: string, config: string): string => {
    const xs = pick(ov, { runtime: rt, config, metric: M });
    return xs.length === 0 ? "?" : fmt(median(xs) / 1000);
  };
  const ci = (e: Effect | undefined): string => (e === undefined ? "?" : interval(e));
  const tinyMeds = runtimes
    .filter((rt) => rt !== "scriptc-pkg")
    .flatMap((rt) =>
      configs
        .filter((k) => k.startsWith("tiny"))
        .map((k) => median(pick(ov, { runtime: rt, config: k, metric: M })) / 1000),
    );
  const startup = (rt: string): string => fmt(median(proc(rt, "startup", "wall")));
  const bestRange = (l: string): string => {
    const b = pick(c, { config: l, metric: "best" });
    const lo = Math.min(...b);
    const hi = Math.max(...b);
    return lo === hi ? `${lo} in every round` : `${lo}–${hi}`;
  };
  const cpe = (l: string): string => fmt(median(childrenPerEval(l)));
  const ONE = "onemax L=1000 N=100 generational";
  const TINY = "tiny N=100 generational";
  const isl = lib("ga-island");
  const gal = lib("geneticalgorithm");
  const old = lib("genetic-0.3.1");
  const gjs = lib("genetic-js");
  const block = [
    "<!-- bench:begin: generated by bench/report.ts; do not edit by hand -->",
    "",
    `From ${sameRun ? "one run" : "two runs"} of \`bench/driver.ts\` on \`${first.host}\` (${first.date}, \`${first.commit}\`${sameRun ? "" : `; the library comparison ${b4.date}, \`${b4.commit}\``}${loaded.length > 0 ? "; other work running on the machine" : ""}), medians of ${rounds} rounds. Each change is the median per-round paired change with a ≥95% interval; [docs/benchmarks.md](./docs/benchmarks.md) has every table, the A/A thresholds and the command to rerun it.`,
    "",
    `- **Engine cost** (selection, bookkeeping, operator calls, no real fitness): ${fmt(Math.min(...tinyMeds))}–${fmt(Math.max(...tinyMeds))} µs per population member per generation across runtimes and configs (scriptc-pkg aside). Bun against Node on \`${TINY}\`: ${effectCell(vsNode("bun", TINY), threshold.get(TINY)!)}.`,
    `- **OneMax, 1000 bits, default operators** (N=100, generational): ${us("node", ONE)} µs per member per generation on Node, ${us("bun", ONE)} µs on Bun (${ci(vsNode("bun", ONE))}), ${us("scriptc", ONE)} µs as a scriptc native binary built from genetic's TypeScript sources. A scriptc binary built against the installed npm package takes ${us("scriptc-pkg", ONE)} µs, ${(median(pick(ov, { runtime: "scriptc-pkg", config: ONE, metric: M })) / median(pick(ov, { runtime: "node", config: ONE, metric: M }))).toFixed(1)}× Node's median (paired change ${ci(vsNode("scriptc-pkg", ONE))}): use Node or Bun for a program that imports the package.`,
    `- **Startup** (load, one generation, print): Node ${startup("node")} ms, Bun ${startup("bun")} ms, scriptc ${startup("scriptc")} ms.`,
    `- **Against other npm GA libraries** at 50,000 fitness calls of OneMax (1000 bits); equal fitness calls are not equal work. genetic breeds ${cpe(v1)} children per evaluation and reaches ${bestRange(v1)} (the optimum is 1000). \`ga-island\` breeds ${cpe(isl)} per evaluation: ${ci(perEval(isl))} time per evaluation against genetic, but ${ci(perChild(isl))} per child bred; it ends at ${bestRange(isl)}. \`geneticalgorithm\` (${cpe(gal)} per evaluation): ${ci(perEval(gal))} per evaluation, ${ci(perChild(gal))} per child; ends at ${bestRange(gal)}. \`genetic-js\`: ${ci(perChild(gjs))} per child. \`genetic@0.3.1\` (${ci(perChild(old))} per child) ends at ${bestRange(old)}, against ${bestRange(lib("random-search"))} for 50,000 random genomes. It does evolve, weakly: its selection is proportional to the raw score, and every OneMax genome scores about 500, so the best is barely likelier to breed than the worst; with no elitism, good genomes are also lost. Offset the score towards 0 (e.g. ones − 450) and it climbs. Every "ends at" is the best genome scored within the 50,000 calls.`,
    "",
    "<!-- bench:end -->",
  ].join("\n");
  const readmePath = join(ROOT, "README.md");
  const text = await readFile(readmePath, "utf8");
  const re = /<!-- bench:begin[^]*?<!-- bench:end -->/;
  if (!re.test(text))
    throw new Error("README.md: no <!-- bench:begin --> … <!-- bench:end --> block");
  await writeFile(
    readmePath,
    text.replace(re, () => block),
  );
  console.log(`wrote docs/benchmarks.md and the README block from ${sources}`);
}

await main();
