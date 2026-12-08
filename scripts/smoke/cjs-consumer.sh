#!/usr/bin/env bash
# CommonJS consumer check: installs the packed tarball into a fresh
# "type": "commonjs" project and checks what such a project does with it.
#   1. type-checks a CommonJS TypeScript file (import syntax compiled to
#      require) under module/moduleResolution node10, node16 and nodenext with
#      TypeScript 5.4 (the oldest we claim) and the latest release, and asserts
#      the compiler read the CommonJS declarations (.d.cts) through the
#      `require` export condition (node16/nodenext) or `typesVersions` (node10);
#   2. type-checks an ES module file (.mts) in the same project with both
#      compilers and asserts it read the ES declarations (.d.ts);
#   3. compiles both with the latest compiler and runs the output on node, plus
#      a plain .js file that calls require() directly, diffing stdout.
# TypeScript 7 removed moduleResolution node10 (TS5108); at the latest release
# the node10 row runs `module commonjs` with the compiler's default resolution.
# Reported, not gated: a mixed project passing a GA handle from a .cts file to
# an .mts file (the opaque brands in .d.ts and .d.cts are distinct types).
# Usage: scripts/smoke/cjs-consumer.sh   (exit 0 = all pass). Needs network for npm.
# Env: KEEP=1 keeps the temp project and prints its path.
#      TARBALL=/abs/path.tgz tests that file instead of running `npm pack`.
#      TS_LATEST=<version> pins the "latest" compiler (default: npm's latest).
set -eu -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/genetic-cjs.XXXXXX")"
if [ "${KEEP:-}" = 1 ]; then echo "cjs consumer project: $TMP"; else trap 'rm -rf "$TMP"' EXIT; fi

cd "$ROOT"
if [ -n "${TARBALL:-}" ]; then
  case "$TARBALL" in /*) ;; *) echo "cjs-consumer: TARBALL must be an absolute path, got $TARBALL" >&2; exit 2 ;; esac
  [ -f "$TARBALL" ] || { echo "cjs-consumer: TARBALL $TARBALL does not exist" >&2; exit 2; }
  cp "$TARBALL" "$TMP/"
  tarball="$(basename "$TARBALL")"
else
  tarball="$(npm pack --silent --pack-destination "$TMP" | tail -n 1)"
fi
TYPES_NODE_VERSION="$(node -p 'require("./node_modules/@types/node/package.json").version')"

cd "$TMP"
cat >package.json <<'JSON'
{ "name": "genetic-cjs-consumer", "private": true, "type": "commonjs" }
JSON
npm install --silent --no-audit --no-fund "./$tarball" "ts54@npm:typescript@5.4" \
  "typescript@${TS_LATEST:-latest}" "@types/node@$TYPES_NODE_VERSION" >/dev/null
LATEST="$(node -p 'require("typescript/package.json").version')"
echo "info cjs typescript 5.4 = $(node -p 'require("ts54/package.json").version'), latest = $LATEST"

mkdir -p src mixed
# The same program three ways: CommonJS TypeScript, an ES module, plain require().
cat >src/main.ts <<'TS'
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
import * as CMAES from "genetic/CMAES";
import * as NSGA2 from "genetic/NSGA2";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import type { Representation } from "genetic/Representation";

const rep: Representation<Uint8Array> = BitString.makeExn({ length: 16 });
const ga: GA.Ga<Uint8Array, "sync"> = GA.makeExn({
  representation: rep,
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 20,
  seed: 1n,
});
const hooks = GA.hooks(Progress.reporter({ write: () => {} }));
const out = GA.run(ga, [Stop.generations(20)], hooks);
const es = CMAES.makeExn({
  lower: [-1],
  upper: [1],
  sense: "minimize",
  seed: 1n,
  fitness: (x) => x[0]! * x[0]!,
});
const cma = GA.run(es, [Stop.generations(2000)]).stopReason;
const pareto = NSGA2.makeExn({
  representation: BitString.makeExn({ length: 16 }),
  fitness: (bits) => [BitString.count(bits), BitString.count(bits)],
  sense: ["maximize", "minimize"],
  populationSize: 20,
  seed: 1n,
});
const nsga = NSGA2.run(pareto, [Stop.generations(5)], NSGA2.hooks()).stopReason;
console.log(`best ${String(out.best.fitness)} stop ${out.stopReason} cmaes ${cma} nsga2 ${nsga}`);
TS
sed 's/^console.log(`best/console.log(`esm best/' src/main.ts >src/esm.mts
cat >plain.js <<'JS'
const GA = require("genetic/GA");
const BitString = require("genetic/BitString");
const CMAES = require("genetic/CMAES");
const NSGA2 = require("genetic/NSGA2");
const Stop = require("genetic/Stop");
const ga = GA.makeExn({
  representation: BitString.makeExn({ length: 16 }),
  fitness: (bits) => BitString.count(bits),
  sense: "maximize",
  populationSize: 20,
  seed: 1n,
});
const out = GA.run(ga, [Stop.generations(20)]);
const es = CMAES.makeExn({
  lower: [-1],
  upper: [1],
  sense: "minimize",
  seed: 1n,
  fitness: (x) => x[0] * x[0],
});
const cma = GA.run(es, [Stop.generations(2000)]).stopReason;
const pareto = NSGA2.makeExn({
  representation: BitString.makeExn({ length: 16 }),
  fitness: (bits) => [BitString.count(bits), BitString.count(bits)],
  sense: ["maximize", "minimize"],
  populationSize: 20,
  seed: 1n,
});
const nsga = NSGA2.run(pareto, [Stop.generations(5)]).stopReason;
console.log(
  `require best ${String(out.best.fitness)} stop ${out.stopReason} cmaes ${cma} nsga2 ${nsga}`,
);
JS

rc=0
# check <label> <want: d.cts|d.ts> <tsc> <file> <flags...>: type-check `file`
# and require every genetic declaration the compiler read to end in `want`.
check() {
  local label="$1" want="$2" tsc="$3" file="$4"
  shift 4
  local log="$TMP/$(echo "$label" | tr ' /' '__').log"
  if ! node "node_modules/$tsc/bin/tsc" --noEmit --strict --target es2022 --types node \
    --listFiles "$@" "$file" >"$log" 2>&1; then
    echo "FAIL cjs $label"; grep -v '^/' "$log" | head -n 10; rc=1; return
  fi
  local read wrong
  read="$(grep -c '/node_modules/genetic/src/' "$log" || true)"
  wrong="$(grep '/node_modules/genetic/src/' "$log" | grep -cv "\.$want\$" || true)"
  if [ "$read" -eq 0 ] || [ "$wrong" -ne 0 ]; then
    echo "FAIL cjs $label: read $read genetic declarations, $wrong not .$want"; rc=1; return
  fi
  echo "ok   cjs $label ($read .$want files)"
}

check "ts5.4 node10 commonjs" d.cts ts54 src/main.ts --module commonjs --moduleResolution node10
check "ts5.4 node16 commonjs" d.cts ts54 src/main.ts --module node16 --moduleResolution node16
check "ts5.4 nodenext commonjs" d.cts ts54 src/main.ts --module nodenext --moduleResolution nodenext
check "ts$LATEST commonjs (node10 removed)" d.cts typescript src/main.ts --module commonjs
check "ts$LATEST node16 commonjs" d.cts typescript src/main.ts --module node16 --moduleResolution node16
check "ts$LATEST nodenext commonjs" d.cts typescript src/main.ts --module nodenext --moduleResolution nodenext
check "ts5.4 nodenext esm .mts" d.ts ts54 src/esm.mts --module nodenext --moduleResolution nodenext
check "ts$LATEST nodenext esm .mts" d.ts typescript src/esm.mts --module nodenext --moduleResolution nodenext

# Compiled output runs: CommonJS (require of the ES module build) and ESM.
if node node_modules/typescript/bin/tsc --strict --target es2022 --types node \
  --module nodenext --moduleResolution nodenext --outDir dist src/main.ts src/esm.mts >emit.log 2>&1; then
  want="best 16 stop generations cmaes converged nsga2 generations"
  for run in "dist/main.js|$want" "dist/esm.mjs|esm $want" "plain.js|require $want"; do
    f="${run%%|*}"
    # stdout only: Node 22.12-22.x warns on stderr when it requires an ES module.
    if got="$(node "$f" 2>"$TMP/run.stderr")" && [ "$got" = "${run#*|}" ]; then
      echo "ok   cjs node $f"
    else
      echo "FAIL cjs node $f: got '$got', want '${run#*|}'"; tail -n 5 "$TMP/run.stderr"; rc=1
    fi
  done
else
  echo "FAIL cjs emit"; head -n 10 emit.log; rc=1
fi

# Report: one program in both formats. A GA handle made under require types
# and run under import types is a different opaque type to the compiler.
cat >mixed/make.cts <<'TS'
import * as GA from "genetic/GA";
import * as BitString from "genetic/BitString";
export function make(): GA.Ga<Uint8Array, "sync"> {
  return GA.makeExn({
    representation: BitString.makeExn({ length: 16 }),
    fitness: (bits) => BitString.count(bits),
    sense: "maximize",
    populationSize: 20,
  });
}
TS
cat >mixed/use.mts <<'TS'
import * as GA from "genetic/GA";
import * as Stop from "genetic/Stop";
import { make } from "./make.cjs";
console.log(GA.run(make(), [Stop.generations(1)]).stopReason);
TS
if node node_modules/typescript/bin/tsc --noEmit --strict --types node --module nodenext \
  mixed/use.mts >mixed.log 2>&1; then
  echo "info cjs mixed .cts -> .mts handle: type-checks"
else
  echo "info cjs mixed .cts -> .mts handle: does not type-check ($(grep -o 'TS[0-9]*' mixed.log | head -n 1); docs/runtimes.md#commonjs)"
fi
exit "$rc"
