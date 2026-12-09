// CMA-ES reference comparison: genetic/CMAES against pycma on the same
// problems, start points, step size, population size and target.
//
// Setup (once; only these two packages):
//   python3 -m venv <venv>
//   <venv>/bin/python -m pip install --only-binary=:all: --no-deps cma==4.6.0 numpy==2.0.2
// Run: PYTHON=<venv>/bin/python node bench/cmaes-reference.ts [--blocks 3] [--seeds 51] [--jobs 8]
// Writes bench/cmaes-reference.md and exits 1 when the gate fails.
//
// Evaluation counts do not depend on timing, so jobs run in parallel and the
// table is the same on a loaded machine. pycma is run in `blocks` disjoint
// seed blocks; the ratios between their medians are its own seed-to-seed
// spread. The gate, on the unimodal functions: median(genetic) / median(pycma)
// is within [0.8, 1.25] and the success counts are not significantly
// different (two-sided Fisher exact p >= 0.01).
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as CMAES from "../src/CMAES.ts";
import * as GA from "../src/GA.ts";
import * as Random from "../src/Random.ts";
import * as Stop from "../src/Stop.ts";

const DIMENSIONS = [2, 5, 10, 20, 40];
const TARGET = 1e-8;
const SIGMA = 0.3;
const LOWER = -5;
const UPPER = 5;
const BUDGET = 200_000;
const BAND_LOW = 0.8;
const BAND_HIGH = 1.25;
const ALPHA = 0.01;

type Name =
  | "sphere"
  | "ellipsoid"
  | "rotated-ellipsoid"
  | "ellipsoid-1e14"
  | "rotated-ellipsoid-1e14"
  | "cigar"
  | "rosenbrock"
  | "corner-sphere"
  | "rastrigin";

interface Problem {
  readonly fn: Name;
  readonly d: number;
  readonly unimodal: boolean;
  /** Optimum offset (unused by rosenbrock, whose optimum is at 1). */
  readonly shift: readonly number[];
  /** Per-axis weights of the quadratic forms. */
  readonly scales: readonly number[];
  /** Row-major orthogonal matrix, or empty. */
  readonly rotation: readonly number[];
}

/** An orthogonal matrix by Gram-Schmidt over seeded Gaussians: part of the problem's definition. */
function rotationOf(d: number): number[] {
  const rng = Random.stream(20260101n, d, 0);
  const rows: number[][] = [];
  while (rows.length < d) {
    const v = Array.from({ length: d }, () => Random.gaussian(rng));
    for (const u of rows) {
      const dot = v.reduce((s, x, i) => s + x * u[i]!, 0);
      for (let i = 0; i < d; i++) v[i] = v[i]! - dot * u[i]!;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    rows.push(v.map((x) => x / norm));
  }
  return rows.flat();
}

function problem(fn: Name, d: number): Problem {
  // Off-centre optimum, so neither side is helped by the symmetry of the box.
  const offCentre = Array.from({ length: d }, (_, i) => (i % 2 === 0 ? 1.5 : -2));
  const ones = Array.from({ length: d }, () => 1);
  // Axis lengths from 1 to 1e6 (condition number 1e6).
  const graded = Array.from({ length: d }, (_, i) => 10 ** ((6 * i) / Math.max(1, d - 1)));
  // Condition number 1e14: past where both sides move axis scales out of the covariance.
  const steep = Array.from({ length: d }, (_, i) => 10 ** ((14 * i) / Math.max(1, d - 1)));
  const cigar = Array.from({ length: d }, (_, i) => (i === 0 ? 1 : 1e6));
  const base = { fn, d, unimodal: true, shift: offCentre, scales: ones, rotation: [] };
  switch (fn) {
    case "sphere":
      return base;
    case "ellipsoid":
      return { ...base, scales: graded };
    case "rotated-ellipsoid":
      return { ...base, scales: graded, rotation: rotationOf(d) };
    case "ellipsoid-1e14":
      return { ...base, scales: steep };
    case "rotated-ellipsoid-1e14":
      return { ...base, scales: steep, rotation: rotationOf(d) };
    case "cigar":
      return { ...base, scales: cigar, rotation: rotationOf(d) };
    case "rosenbrock":
      return base;
    case "corner-sphere":
      return { ...base, shift: Array.from({ length: d }, () => UPPER) };
    case "rastrigin":
      return { ...base, unimodal: false, shift: Array.from({ length: d }, () => 0) };
  }
}

function objective(p: Problem): (x: Float64Array) => number {
  const { fn, d, shift, scales, rotation } = p;
  const z = new Float64Array(d);
  return (x) => {
    let sum = 0;
    if (fn === "rosenbrock") {
      for (let i = 0; i + 1 < d; i++) {
        const a = x[i + 1]! - x[i]! * x[i]!;
        const b = 1 - x[i]!;
        sum += 100 * a * a + b * b;
      }
      return sum;
    }
    for (let i = 0; i < d; i++) z[i] = x[i]! - shift[i]!;
    if (fn === "rastrigin") {
      for (let i = 0; i < d; i++) sum += z[i]! * z[i]! - 10 * Math.cos(2 * Math.PI * z[i]!) + 10;
      return sum;
    }
    for (let i = 0; i < d; i++) {
      let y = z[i]!;
      if (rotation.length > 0) {
        y = 0;
        for (let j = 0; j < d; j++) y += rotation[i * d + j]! * z[j]!;
      }
      sum += scales[i]! * y * y;
    }
    return sum;
  };
}

/** The start point of run `k` of problem `p`, shared by both sides. */
function startOf(p: Problem, k: number): number[] {
  const rng = Random.stream(BigInt(k + 1), p.d, 7);
  return Array.from({ length: p.d }, () => LOWER + (UPPER - LOWER) * Random.float(rng));
}

interface Run {
  readonly success: boolean;
  readonly evaluations: number;
}

function ours(p: Problem, k: number): Run {
  const es = CMAES.makeExn({
    lower: Array.from({ length: p.d }, () => LOWER),
    upper: Array.from({ length: p.d }, () => UPPER),
    sense: "minimize",
    sigma: SIGMA,
    start: startOf(p, k),
    seed: BigInt(k + 1),
    fitness: objective(p),
  });
  const out = GA.run(es, [Stop.target(TARGET), Stop.evaluations(BUDGET)]);
  return { success: out.stopReason === "target", evaluations: out.evaluations };
}

interface Reply extends Run {
  readonly id: number;
  readonly f0: number;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

function parseReply(line: string): Reply {
  const r: unknown = JSON.parse(line);
  if (
    !isRecord(r) ||
    typeof r["id"] !== "number" ||
    typeof r["success"] !== "boolean" ||
    typeof r["evaluations"] !== "number" ||
    typeof r["f0"] !== "number"
  ) {
    throw new Error(`bad reply from the pycma side: ${line}`);
  }
  return { id: r["id"], success: r["success"], evaluations: r["evaluations"], f0: r["f0"] };
}

interface Job {
  readonly p: Problem;
  readonly k: number;
}

/** Runs every job through `workers` pycma processes; checks both sides compute the same f(start). */
async function reference(
  python: string,
  jobs: readonly Job[],
  workers: number,
): Promise<{ runs: Run[]; versions: string }> {
  const runs: Run[] = Array.from({ length: jobs.length }, () => ({
    success: false,
    evaluations: 0,
  }));
  let versions = "";
  let next = 0;
  let done = 0;
  const script = fileURLToPath(new URL("cmaes-reference.py", import.meta.url));
  const worker = async (): Promise<void> => {
    const child = spawn(python, ["-I", script], { stdio: ["pipe", "pipe", "inherit"] });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    const send = (): void => {
      const job = jobs[next];
      if (job === undefined) {
        child.stdin.end();
        return;
      }
      const { p, k } = job;
      child.stdin.write(
        `${JSON.stringify({
          id: next,
          fn: p.fn,
          d: p.d,
          shift: p.shift,
          scales: p.scales,
          rotation: p.rotation,
          x0: startOf(p, k),
          sigma: SIGMA * (UPPER - LOWER),
          seed: 1000 + k,
          budget: BUDGET,
          target: TARGET,
        })}\n`,
      );
      next++;
    };
    let hello = true;
    for await (const line of createInterface({ input: child.stdout })) {
      if (hello) {
        hello = false;
        versions = line;
      } else {
        const reply = parseReply(line);
        const { p, k } = jobs[reply.id]!;
        const mine = objective(p)(Float64Array.from(startOf(p, k)));
        if (!(Math.abs(mine - reply.f0) <= 1e-9 * Math.max(1, Math.abs(mine)))) {
          throw new Error(`${p.fn} d=${p.d}: f(start) differs, ${mine} here, ${reply.f0} in pycma`);
        }
        runs[reply.id] = reply;
        done++;
        if (done % 500 === 0) console.error(`pycma: ${done}/${jobs.length}`);
      }
      send();
    }
    const code = await exited;
    if (code !== 0) throw new Error(`pycma side exited with ${String(code)}`);
  };
  await Promise.all(Array.from({ length: workers }, worker));
  if (done !== jobs.length) throw new Error(`pycma answered ${done} of ${jobs.length} jobs`);
  return { runs, versions };
}

/** Median evaluations of the successful runs; NaN when none succeeded. */
function median(runs: readonly Run[]): number {
  const e = runs.filter((r) => r.success).map((r) => r.evaluations);
  e.sort((a, b) => a - b);
  if (e.length === 0) return NaN;
  const mid = e.length >> 1;
  return e.length % 2 === 1 ? e[mid]! : (e[mid - 1]! + e[mid]!) / 2;
}

function successes(runs: readonly Run[]): number {
  return runs.filter((r) => r.success).length;
}

/**
 * Two-sided Fisher exact test for two success counts out of n each: the chance
 * of a difference at least this large between two samples of one success rate.
 */
function fisher(a: number, b: number, n: number): number {
  const logFactorial = (m: number): number => {
    let s = 0;
    for (let i = 2; i <= m; i++) s += Math.log(i);
    return s;
  };
  const choose = (m: number, k: number): number =>
    logFactorial(m) - logFactorial(k) - logFactorial(m - k);
  const total = a + b;
  const probability = (x: number): number =>
    Math.exp(choose(n, x) + choose(n, total - x) - choose(2 * n, total));
  const observed = probability(a);
  let p = 0;
  for (let x = Math.max(0, total - n); x <= Math.min(n, total); x++) {
    if (probability(x) <= observed * (1 + 1e-9)) p += probability(x);
  }
  return Math.min(1, p);
}

async function git(args: readonly string[]): Promise<string> {
  const child = spawn("git", args, { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  for await (const chunk of child.stdout) out += String(chunk);
  return out.trim();
}

function option(name: string, fallback: number): number {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : Number(process.argv[i + 1]);
}

async function main(): Promise<void> {
  const python = process.env["PYTHON"];
  if (python === undefined) throw new Error("set PYTHON to the interpreter with cma installed");
  const blocks = option("--blocks", 3);
  const seeds = option("--seeds", 51);
  const workers = option("--jobs", Math.max(1, cpus().length - 2));
  const total = blocks * seeds;
  const names: readonly Name[] = [
    "sphere",
    "ellipsoid",
    "rotated-ellipsoid",
    "ellipsoid-1e14",
    "rotated-ellipsoid-1e14",
    "cigar",
    "rosenbrock",
    "corner-sphere",
    "rastrigin",
  ];
  const problems = [...names.flatMap((fn) => DIMENSIONS.map((d) => problem(fn, d)))];
  const jobs = problems.flatMap((p) => Array.from({ length: total }, (_, k) => ({ p, k })));
  const theirs = await reference(python, jobs, workers);

  const rows: string[] = [];
  const failures: string[] = [];
  for (let i = 0; i < problems.length; i++) {
    const p = problems[i]!;
    const pycma = theirs.runs.slice(i * total, (i + 1) * total);
    const mine = Array.from({ length: total }, (_, k) => ours(p, k));
    const blockMedians = Array.from({ length: blocks }, (_, b) =>
      median(pycma.slice(b * seeds, (b + 1) * seeds)),
    );
    const spreadLow = Math.min(...blockMedians) / Math.max(...blockMedians);
    const ratio = median(mine) / median(pycma);
    const pValue = fisher(successes(mine), successes(pycma), total);
    let verdict = "reported only";
    if (p.unimodal) {
      // A side with no successful run has no median, so only the counts are compared.
      const comparable = !Number.isNaN(ratio);
      const inBand = !comparable || (ratio >= BAND_LOW && ratio <= BAND_HIGH);
      const alike = pValue >= ALPHA;
      const known = p.fn === "rotated-ellipsoid-1e14" && p.d >= 10 && alike;
      const reasons = [...(inBand || known ? [] : ["ratio"]), ...(alike ? [] : ["success"])];
      verdict =
        reasons.length > 0
          ? `FAIL (${reasons.join(", ")})`
          : !comparable
            ? "pass (counts only)"
            : known && !inBand
              ? "known, see #28"
              : "pass";
      if (reasons.length > 0) failures.push(`${p.fn} d=${p.d} (${reasons.join(", ")})`);
    }
    const fixed = (x: number): string => (Number.isNaN(x) ? "-" : x.toFixed(2));
    rows.push(
      `| ${p.fn} | ${p.d} | ${successes(mine)} | ${successes(pycma)} | ${successes(mine) === successes(pycma) ? "-" : pValue.toPrecision(2)} | ${Number.isNaN(median(mine)) ? "-" : median(mine)} | ${Number.isNaN(median(pycma)) ? "-" : median(pycma)} | ${fixed(ratio)} | ${fixed(spreadLow)}-${fixed(1 / spreadLow)} | ${verdict} |`,
    );
    console.error(rows[rows.length - 1]);
  }

  const dirty = (await git(["status", "--porcelain", "--", "src"])) === "" ? "" : "-dirty";
  const report = `# CMA-ES against pycma

Generated by \`bench/cmaes-reference.ts\`; do not edit by hand.

- Kernel: ${await git(["rev-parse", "--short", "HEAD:src/internal"])}${dirty} (tree hash of src/internal, which survives a rebase); Node ${process.version}
- Reference: ${theirs.versions}
- Command: \`PYTHON=<venv>/bin/python node bench/cmaes-reference.ts --blocks ${blocks} --seeds ${seeds}\` (setup in the script header)
- Both sides: box [-5, 5]^d, the same random start per run, initial step 0.3 of
  the box, default population 4 + floor(3 ln d), one run without restarts,
  success = a value <= ${TARGET} within ${BUDGET} evaluations, counted in whole rounds.
- ${total} runs per side and cell. Medians are over successful runs.
- "pycma spread" is the smallest and largest ratio between the medians of ${blocks}
  disjoint blocks of ${seeds} pycma runs: how far pycma is from itself.
- Gate (unimodal functions): median ratio within [${BAND_LOW}, ${BAND_HIGH}] and
  success counts not significantly different: "p", the two-sided Fisher exact
  probability of a difference in counts at least this large between two samples
  of one success rate, is at least ${ALPHA}. A cell where a side
  has no successful run has no median and is gated on the counts alone. A
  failing cell is investigated, never accepted by widening the band; the one
  cell kept outside the band on purpose is marked "known" and has an issue.

Differences expected from the implementations: pycma keeps candidates in the
box with its own smooth transform (this library uses the same transform with a
margin of 5% of the box on each side; pycma's margin is max(1, |bound|)/20 in
the variable's own units, 2.5% of this box), uses different
damping and cumulation constants from the tutorial's, and stops on its own
tolerances. pycma relieves an ill-conditioned covariance in two ways, and this
library does both: it moves unequal per-coordinate variances into a scale
vector (above 1e8), and, once, it moves a tilted conditioning into a full
linear transform (above condition 1e12). Both repair a covariance that has lost
positive definiteness by adding its old smallest eigenvalue to the diagonal.
This library keeps the search mean in the box coordinate and moves it by the
transformed step, where pycma keeps it in the transformed coordinate: the same
distribution.

Reading the table:

- corner-sphere has its optimum on a bound. Both sides use the same smooth
  box transform, up to the margin width noted above.
- Rosenbrock with d >= 5 has a second local minimum (value near 4, first
  coordinate near -1). One run without restarts ends there some of the time on
  both sides, so the two success counts are random samples and need not match; the gate
  tolerates a difference with p >= ${ALPHA}.
- ellipsoid-1e14 has its axes along the variables, so the per-coordinate
  relief applies on both sides. rotated-ellipsoid-1e14 is the same problem
  tilted, where only the linear relief helps. At d >= 10 one run without
  restarts rarely succeeds on either side, and this library needs more
  evaluations than pycma when it does (known, see
  [issue 28](https://github.com/dolphin278/genetic/issues/28)).

| function | d | success genetic | success pycma | p | median genetic | median pycma | ratio | pycma spread | gate |
| --- | --: | --: | --: | --: | --: | --: | --: | --- | --- |
${rows.join("\n")}

Gate: ${failures.length === 0 ? "pass" : `FAIL in ${failures.join(", ")}`}.
`;
  const table = new URL("cmaes-reference.md", import.meta.url);
  await writeFile(table, report);
  // The repository's format check covers Markdown too.
  const formatter = spawn("bun", ["fmt", fileURLToPath(table)], { stdio: "inherit" });
  await new Promise((resolve, reject) => {
    formatter.on("error", reject);
    formatter.on("close", resolve);
  });
  if (failures.length > 0) process.exitCode = 1;
}

await main();
