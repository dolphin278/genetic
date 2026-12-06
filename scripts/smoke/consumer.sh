#!/usr/bin/env bash
# Consumer check (spec §11 "consumer", probe P3): installs the packed tarball
# into a fresh project, copies the shipped examples out of it, type-checks
# every example against it under the strict consumer flags, runs each on node
# and builds each with scriptc from the installed package, diffing every
# output against its golden `.out`.
# Usage: scripts/smoke/consumer.sh   (exit 0 = all pass). Needs network for npm.
# Env: KEEP=1 keeps the temp project and prints its path.
#      TARBALL=/abs/path.tgz tests that file instead of running `npm pack`
#      (publish.yml passes the tarball it uploads and publishes).
set -eu -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/genetic-consumer.XXXXXX")"
if [ "${KEEP:-}" = 1 ]; then echo "consumer project: $TMP"; else trap 'rm -rf "$TMP"' EXIT; fi

cd "$ROOT"
if [ -n "${TARBALL:-}" ]; then
  case "$TARBALL" in /*) ;; *) echo "consumer: TARBALL must be an absolute path, got $TARBALL" >&2; exit 2 ;; esac
  [ -f "$TARBALL" ] || { echo "consumer: TARBALL $TARBALL does not exist" >&2; exit 2; }
  cp "$TARBALL" "$TMP/"
  tarball="$(basename "$TARBALL")"
else
  tarball="$(npm pack --silent --pack-destination "$TMP" | tail -n 1)"
fi
SCRIPTC_VERSION="$(node -p 'require("./package.json").devDependencies.scriptc')"
TS_VERSION="$(node -p 'require("./node_modules/typescript/package.json").version')"
TYPES_NODE_VERSION="$(node -p 'require("./node_modules/@types/node/package.json").version')"

cd "$TMP"
cat >package.json <<JSON
{ "name": "genetic-consumer", "private": true, "type": "module" }
JSON
npm install --silent --no-audit --no-fund "./$tarball" "typescript@$TS_VERSION" "@types/node@$TYPES_NODE_VERSION" "scriptc@$SCRIPTC_VERSION" >/dev/null
# The examples come from the installed package, copied out the way the docs
# tell a reader to (Node refuses to strip types under node_modules), so a
# program or helper missing from the tarball fails here.
cp -R node_modules/genetic/examples examples
cat >tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "es2024", "module": "nodenext", "moduleResolution": "nodenext",
    "strict": true, "exactOptionalPropertyTypes": true, "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true, "noPropertyAccessFromIndexSignature": true,
    "noUnusedLocals": true, "noUnusedParameters": true, "noFallthroughCasesInSwitch": true,
    "allowUnreachableCode": false, "erasableSyntaxOnly": true, "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true, "skipLibCheck": false, "noEmit": true, "types": ["node"]
  },
  "include": ["examples/*.ts", "examples/stories/*.ts"]
}
JSON
npx tsc -p tsconfig.json
echo "ok   consumer typecheck examples/*.ts examples/stories/*.ts"
rc=0
for f in examples/*.ts examples/stories/*.ts; do
  # Progress reports go to stderr; keep them out of the log unless the run fails.
  if node "$f" 2>"${f%.ts}.stderr" | diff -u "${f%.ts}.out" -; then
    echo "ok   consumer node $f"
  else
    echo "FAIL consumer node $f"; tail -n 5 "${f%.ts}.stderr"; rc=1
  fi
done
# Every example also compiles natively from the installed package (the scriptc
# support the README advertises), so no example may rely on the source build.
scriptc="$(npm root)/.bin/scriptc"
for f in examples/*.ts examples/stories/*.ts; do
  bin="${f%.ts}.bin"
  if "$scriptc" build "$f" -o "$bin" >"${f%.ts}.scriptc.log" 2>&1 && "$bin" 2>"${f%.ts}.native.stderr" | diff -u "${f%.ts}.out" -; then
    echo "ok   consumer scriptc $f"
  else
    echo "FAIL consumer scriptc $f"; tail -n 20 "${f%.ts}.scriptc.log"; tail -n 5 "${f%.ts}.native.stderr" 2>/dev/null; rc=1
  fi
done
# Report, not a gate: the installed .js compiles largely in scriptc's dynamic
# tier (docs/runtimes.md#scriptc); a change in this count is worth a look.
dyn="$("$scriptc" coverage examples/quickstart.ts 2>&1 | sed -n 's/^ *in dynamic tier *\([0-9]*\).*/\1/p')"
echo "info consumer scriptc examples/quickstart.ts: ${dyn:-?} dynamic-tier statements (source build: see run.sh scriptc)"
exit "$rc"
