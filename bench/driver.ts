// Benchmark driver (spec §9, B2–B5). Builds the library and the native targets
// once (always: the emitted src/*.js is what node measures), then runs
// every program in fresh processes, interleaving targets within each round
// (the start target rotates per round) so drift hits all targets alike. Node
// runs twice per round ("node" and "node-aa"): the A/A pair bounds the noise,
// and no difference inside it is claimed.
//
// Usage: node bench/driver.ts [--smoke] [--rounds N] [--compare-rounds N] [--settle-seconds S]
//                              [--skip-compare] [--skip-quality]
// Env:   BUN (default bun), BUN_AOT (a bun with --aot; target skipped if unset),
//        SCRIPTC (default node_modules/.bin/scriptc)
// Targets: node and node-aa run the emitted src/*.js through the package
// exports; bun, bun-compile, bun-aot and scriptc resolve genetic/* to src/*.ts
// through tsconfig `paths`; scriptc-pkg is scriptc building against the packed
// and installed package (its .js and .d.ts), as a consumer gets it (overhead
// and startup only).
// Output: bench/results/<date>-<commit>-<host>.csv with the columns
//   date,commit,host,os,arch,runtime,runtime_version,bench,config,seed,metric,value,unit
// then `node bench/report.ts` turns the newest CSV into docs/benchmarks.md.
// System conditions: every timed process gets `system,<program>,<seed>,load1_before|load1_after,<v>,load`
// rows (1-minute load average) and, on macOS, a `cycles` row from /usr/bin/time -l
// (cycles survive load better than wall time). Before each process the driver
// waits up to --settle-seconds (default 120) for the load to drop to <= 1 per core; report.ts refuses
// to publish a CSV with any load1 row above that unless given --allow-loaded.
// The commit column is the HEAD sha, plus `+src.<hash>` (a sha256 prefix over
// src/**/*.ts and bench/**/*.ts) when the tree differs from HEAD, so a
// measurement of uncommitted code is identifiable. The .js is rebuilt from
// those sources on every run, so the hash covers what is measured.
// B4 runs genetic-v1 twice per round (`genetic-v1` and `genetic-v1-aa`, the
// same program) as its A/A pair.
// --smoke runs each program once on the current runtime with tiny inputs and
// checks its output parses; it writes no CSV (CI bench-smoke job).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const smoke = argv.includes("--smoke");
const flag = (name: string, fallback: number): number => {
  const i = argv.indexOf(name);
  return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const ROUNDS = flag("--rounds", 10);
const COMPARE_ROUNDS = flag("--compare-rounds", 10);
/** Longest wait for the load to settle before each process, in seconds. */
const SETTLE_S = flag("--settle-seconds", 120);
const BUN = process.env["BUN"] ?? "bun";
const BUN_AOT = process.env["BUN_AOT"];
const SCRIPTC = process.env["SCRIPTC"] ?? join(ROOT, "node_modules/.bin/scriptc");

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

function run(cmd: string, args: readonly string[], cwd = ROOT): Promise<Run> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    p.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) =>
      resolve({ code: code ?? 1, stdout, stderr, ms: performance.now() - t0 }),
    );
  });
}

async function must(cmd: string, args: readonly string[], cwd = ROOT): Promise<string> {
  const r = await run(cmd, args, cwd);
  if (r.code !== 0)
    throw new Error(`${cmd} ${args.join(" ")} exited ${r.code}\n${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}

/** Program rows are `bench,config,seed,metric,value,unit`; config may not contain commas. */
interface Row {
  readonly bench: string;
  readonly config: string;
  readonly seed: string;
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
}

function parseRows(stdout: string, source: string): Row[] {
  const rows: Row[] = [];
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    const f = line.split(",");
    const value = Number(f[4]);
    if (f.length !== 6 || !Number.isFinite(value)) throw new Error(`${source}: bad row "${line}"`);
    rows.push({ bench: f[0]!, config: f[1]!, seed: f[2]!, metric: f[3]!, value, unit: f[5]! });
  }
  if (rows.length === 0) throw new Error(`${source}: no rows`);
  return rows;
}

/** CPU cycles from macOS /usr/bin/time -l ("N  cycles elapsed"); undefined elsewhere. */
function cyclesOf(stderr: string): number | undefined {
  const m = /(\d+)\s+cycles elapsed/.exec(stderr);
  return m === null ? undefined : Number(m[1]);
}

const CORES = cpus().length;

/** Waits (polling every 5 s, at most --settle-seconds) until the 1-minute load is <= 1 per core; returns the load then. */
async function settle(): Promise<number> {
  for (let waited = 0; loadavg()[0]! > CORES && waited < SETTLE_S * 1000; waited += 5_000) {
    await new Promise((r) => setTimeout(r, 5_000));
  }
  return loadavg()[0]!;
}

/** sha256 prefix over the contents of every .ts file under src/ and bench/ (sorted paths). */
async function contentHash(): Promise<string> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(join(ROOT, dir), { withFileTypes: true })) {
      const p = dir + "/" + e.name;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "results") await walk(p);
      } else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) files.push(p);
    }
  };
  await walk("src");
  await walk("bench");
  files.sort();
  const h = createHash("sha256");
  for (const f of files) h.update(f + "\0" + (await readFile(join(ROOT, f), "utf8")) + "\0");
  return h.digest("hex").slice(0, 12);
}

/** Peak RSS from /usr/bin/time's report (macOS -l: bytes; Linux -v: KiB). */
function peakRssMiB(stderr: string): number | undefined {
  const mac = /(\d+)\s+maximum resident set size/.exec(stderr);
  if (mac !== null) return Number(mac[1]) / 1048576;
  const linux = /Maximum resident set size \(kbytes\): (\d+)/.exec(stderr);
  if (linux !== null) return Number(linux[1]) / 1024;
  return undefined;
}
const TIME_FLAG = process.platform === "darwin" ? "-l" : "-v";

/** load1 before/after and (macOS) cycles for one timed process. */
function systemRows(config: string, seed: string, before: number, stderr: string): Row[] {
  const rows: Row[] = [
    { bench: "system", config, seed, metric: "load1_before", value: before, unit: "load" },
    { bench: "system", config, seed, metric: "load1_after", value: loadavg()[0]!, unit: "load" },
    { bench: "system", config, seed, metric: "cores", value: CORES, unit: "count" },
  ];
  const cycles = cyclesOf(stderr);
  if (cycles !== undefined)
    rows.push({ bench: "system", config, seed, metric: "cycles", value: cycles, unit: "cycles" });
  return rows;
}

interface Target {
  readonly name: string;
  readonly version: string;
  /** The programs this target runs. */
  readonly programs: readonly string[];
  /** Command line that runs `program` (a bench/e2e/*.ts path) on this target. */
  readonly argv: (program: string) => readonly string[];
}

const PROGRAMS = ["bench/e2e/overhead.ts", "bench/e2e/quality.ts", "bench/e2e/startup.ts"];
/** scriptc-pkg runs these only: quality.ts would take minutes per run at its speed. */
const PKG_PROGRAMS = ["bench/e2e/overhead.ts", "bench/e2e/startup.ts"];

async function build(): Promise<void> {
  // Programs import "genetic/<Module>", which node resolves through the package
  // exports to the emitted src/*.js (same rule as scripts/smoke/run.sh). Always
  // rebuild: a stale .js would be measured under the current sources' hash.
  await must("npm", ["run", "--silent", "build"]);
}

/** Packs the library, installs the tarball into a fresh project under `bin`, returns its path. */
async function consumer(bin: string): Promise<string> {
  const dir = join(bin, "consumer");
  await mkdir(dir);
  // npm pack runs prepack (build) and postpack (clean): rebuild afterwards.
  const tarball = (await must("npm", ["pack", "--silent", "--pack-destination", dir]))
    .split("\n")
    .at(-1)!;
  await writeFile(
    join(dir, "package.json"),
    '{ "name": "genetic-consumer", "private": true, "type": "module" }\n',
  );
  await must("npm", ["install", "--silent", "--no-audit", "--no-fund", "./" + tarball], dir);
  for (const p of PKG_PROGRAMS) await copyFile(join(ROOT, p), join(dir, p.replace(/^.*\//, "")));
  return dir;
}

async function targets(bin: string): Promise<Target[]> {
  const out: Target[] = [];
  const node = process.execPath;
  const all = PROGRAMS;
  out.push({ name: "node", version: process.version, programs: all, argv: (p) => [node, p] });
  out.push({ name: "node-aa", version: process.version, programs: all, argv: (p) => [node, p] });
  const bunVersion = await must(BUN, ["--version"]);
  out.push({ name: "bun", version: bunVersion, programs: all, argv: (p) => [BUN, p] });
  const exe = (t: string, p: string): string =>
    join(bin, t + "-" + p.replace(/^.*\//, "").replace(/\.ts$/, ""));
  for (const p of PROGRAMS) {
    await must(BUN, ["build", "--compile", "--bytecode", p, "--outfile", exe("bun-compile", p)]);
    await must(SCRIPTC, ["build", p, "-o", exe("scriptc", p)]);
    if (BUN_AOT !== undefined)
      await must(BUN_AOT, ["build", "--compile", "--aot", p, "--outfile", exe("bun-aot", p)]);
  }
  const pkg = await consumer(bin);
  for (const p of PKG_PROGRAMS) {
    const local = p.replace(/^.*\//, "");
    await must(SCRIPTC, ["build", local, "-o", exe("scriptc-pkg", p)], pkg);
  }
  out.push({
    name: "bun-compile",
    version: bunVersion,
    programs: all,
    argv: (p) => [exe("bun-compile", p)],
  });
  const scriptcVersion = (await must(SCRIPTC, ["--version"])).replace(/^scriptc\s*/, "");
  out.push({
    name: "scriptc",
    version: scriptcVersion,
    programs: all,
    argv: (p) => [exe("scriptc", p)],
  });
  out.push({
    name: "scriptc-pkg",
    version: scriptcVersion,
    programs: PKG_PROGRAMS,
    argv: (p) => [exe("scriptc-pkg", p)],
  });
  if (BUN_AOT !== undefined) {
    const v = await must(BUN_AOT, ["--revision"]);
    out.push({ name: "bun-aot", version: v, programs: all, argv: (p) => [exe("bun-aot", p)] });
  }
  return out;
}

async function sizeOf(path: string): Promise<number> {
  return (await stat(path)).size;
}

async function main(): Promise<void> {
  if (smoke) {
    await build();
    // The runtime that runs the driver (node or bun) runs every program once.
    const programs = [
      ...PROGRAMS.map((p) => [p, "--smoke"]),
      ["bench/compare/onemax.ts", "genetic-v1", "1", "--smoke"],
    ];
    for (const args of programs) {
      const r = await run(process.execPath, args);
      if (r.code !== 0) throw new Error(`${args.join(" ")} exited ${r.code}\n${r.stderr}`);
      console.log(`smoke ok ${args[0]} (${parseRows(r.stdout, args[0]!).length} rows)`);
    }
    return;
  }

  const bin = await mkdtemp(join(tmpdir(), "genetic-bench-"));
  const ts = await targets(bin); // packs (and cleans) the library first
  await build();
  const date = new Date().toISOString().slice(0, 10); // UTC
  const sha = await must("git", ["rev-parse", "--short", "HEAD"]);
  const dirty =
    (await must("git", ["status", "--porcelain", "--", "src", "bench"])) === ""
      ? ""
      : "+src." + (await contentHash());
  const commit = sha + dirty;
  // The CPU model identifies the machine without naming it.
  const host = (cpus()[0]?.model ?? "unknown").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const lines = [
    "date,commit,host,os,arch,runtime,runtime_version,bench,config,seed,metric,value,unit",
  ];
  const emit = (t: { name: string; version: string }, r: Row): void => {
    lines.push(
      [
        date,
        commit,
        host,
        process.platform,
        process.arch,
        t.name,
        t.version,
        r.bench,
        r.config,
        r.seed,
        r.metric,
        String(r.value),
        r.unit,
      ].join(","),
    );
  };
  // `block` labels the round: overhead, startup, process and system rows carry
  // it in the seed column so report.ts can pair runtimes within a round.
  const timed = async (t: Target, program: string, block: string): Promise<Row[]> => {
    const a = t.argv(program);
    const before = await settle();
    const r = await run("/usr/bin/time", [TIME_FLAG, ...a]);
    if (r.code !== 0) throw new Error(`${t.name} ${program} exited ${r.code}\n${r.stderr}`);
    const rows =
      program === "bench/e2e/startup.ts" ? [] : parseRows(r.stdout, `${t.name} ${program}`);
    const name = program.replace(/^.*\//, "").replace(/\.ts$/, "");
    for (let i = 0; i < rows.length; i++)
      if (rows[i]!.bench !== "e2e-quality") rows[i] = { ...rows[i]!, seed: block };
    rows.push(...systemRows(name, block, before, r.stderr));
    rows.push({
      bench: "e2e-process",
      config: name,
      seed: block,
      metric: "wall",
      value: r.ms,
      unit: "ms",
    });
    const rss = peakRssMiB(r.stderr);
    if (rss !== undefined)
      rows.push({
        bench: "e2e-process",
        config: name,
        seed: block,
        metric: "peak_rss",
        value: rss,
        unit: "MiB",
      });
    return rows;
  };

  for (const t of ts) {
    if (t.name !== "node" && t.name !== "node-aa" && t.name !== "bun") {
      for (const p of t.programs) {
        const size = await sizeOf(t.argv(p)[0]!);
        emit(t, {
          bench: "e2e-binary",
          config: p.replace(/^.*\//, "").replace(/\.ts$/, ""),
          seed: "1",
          metric: "size",
          value: size / 1048576,
          unit: "MiB",
        });
      }
    }
  }

  // Quality is seeded: one run per target; report.ts checks the values agree.
  if (!argv.includes("--skip-quality")) {
    for (const t of ts) {
      if (t.name === "node-aa" || !t.programs.includes("bench/e2e/quality.ts")) continue;
      console.error(`quality ${t.name}`);
      for (const r of await timed(t, "bench/e2e/quality.ts", "1")) emit(t, r);
    }
  }

  for (let round = 0; round < ROUNDS; round++) {
    console.error(`round ${round + 1}/${ROUNDS}`);
    for (let k = 0; k < ts.length; k++) {
      const t = ts[(k + round) % ts.length]!;
      const block = String(round + 1);
      for (const r of await timed(t, "bench/e2e/overhead.ts", block)) emit(t, r);
      for (const r of await timed(t, "bench/e2e/startup.ts", block)) emit(t, r);
    }
  }

  if (!argv.includes("--skip-compare")) {
    // genetic-v1-aa is the same program as genetic-v1: the A/A pair.
    const libs = [
      "genetic-v1",
      "genetic-v1-aa",
      "genetic-v1-bare",
      "genetic-0.3.1",
      "genetic-js",
      "geneticalgorithm",
      "ga-island",
      "random-search",
    ];
    const versions = JSON.parse(
      await readFile(join(ROOT, "bench/compare/package-lock.json"), "utf8"),
    ) as {
      packages: Record<string, { version?: string }>;
    };
    const node = ts[0]!;
    for (let round = 0; round < COMPARE_ROUNDS; round++) {
      console.error(`compare round ${round + 1}/${COMPARE_ROUNDS}`);
      for (let k = 0; k < libs.length; k++) {
        const lib = libs[(k + round) % libs.length]!;
        const before = await settle();
        const r = await run("/usr/bin/time", [
          TIME_FLAG,
          process.execPath,
          "bench/compare/onemax.ts",
          lib === "genetic-v1-aa" ? "genetic-v1" : lib,
          String(round + 1),
        ]);
        if (r.code !== 0) throw new Error(`compare ${lib} exited ${r.code}\n${r.stderr}`);
        for (const row of systemRows("compare-" + lib, String(round + 1), before, r.stderr))
          emit({ name: node.name, version: node.version }, row);
        const version =
          lib.startsWith("genetic-v1") || lib === "random-search"
            ? "local"
            : (versions.packages["node_modules/" + (lib === "genetic-0.3.1" ? "genetic" : lib)]
                ?.version ?? "?");
        const t = { name: node.name, version: node.version };
        // ms_per_1e6_evals and wall come from inside the program; drop its own RSS
        // reading in favour of /usr/bin/time's, which is the same on every runtime.
        for (const row of parseRows(r.stdout, lib)) {
          if (row.metric !== "peak_rss") emit(t, { ...row, config: lib + "@" + version });
        }
        const rss = peakRssMiB(r.stderr);
        if (rss !== undefined)
          emit(t, {
            bench: "compare-onemax",
            config: lib + "@" + version,
            seed: String(round + 1),
            metric: "peak_rss",
            value: rss,
            unit: "MiB",
          });
      }
    }
  }

  await mkdir(join(ROOT, "bench/results"), { recursive: true });
  const file = join(ROOT, "bench/results", `${date}-${commit}-${host}.csv`);
  await writeFile(file, lines.join("\n") + "\n");
  console.log(file);
}

await main();
