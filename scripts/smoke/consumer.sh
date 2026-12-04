#!/usr/bin/env bash
# Consumer check (spec §11 "consumer", probe P3): installs the packed tarball
# into a fresh project, type-checks every example against it under the strict
# consumer flags, runs each on node, and builds examples/quickstart.ts with scriptc
# from the installed package, diffing every output against its golden `.out`.
# Usage: scripts/smoke/consumer.sh   (exit 0 = all pass). Needs network for npm.
# Env: KEEP=1 keeps the temp project and prints its path.
set -eu -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/genetic-consumer.XXXXXX")"
if [ "${KEEP:-}" = 1 ]; then echo "consumer project: $TMP"; else trap 'rm -rf "$TMP"' EXIT; fi

cd "$ROOT"
tarball="$(npm pack --silent --pack-destination "$TMP" | tail -n 1)"
SCRIPTC_VERSION="$(node -p 'require("./package.json").devDependencies.scriptc')"
TS_VERSION="$(node -p 'require("./node_modules/typescript/package.json").version')"
TYPES_NODE_VERSION="$(node -p 'require("./node_modules/@types/node/package.json").version')"

cd "$TMP"
cat >package.json <<JSON
{ "name": "genetic-consumer", "private": true, "type": "module" }
JSON
npm install --silent --no-audit --no-fund "./$tarball" "typescript@$TS_VERSION" "@types/node@$TYPES_NODE_VERSION" "scriptc@$SCRIPTC_VERSION" >/dev/null
mkdir -p examples/visual
cp "$ROOT"/examples/*.ts "$ROOT"/examples/*.out examples/
cp "$ROOT"/examples/visual/*.ts examples/visual/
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
  "include": ["examples/*.ts"]
}
JSON
npx tsc -p tsconfig.json
echo "ok   consumer typecheck examples/*.ts"
rc=0
for f in examples/*.ts; do
  # Progress reports go to stderr; keep them out of the log unless the run fails.
  if node "$f" 2>"${f%.ts}.stderr" | diff -u "${f%.ts}.out" -; then
    echo "ok   consumer node $f"
  else
    echo "FAIL consumer node $f"; tail -n 5 "${f%.ts}.stderr"; rc=1
  fi
done
if npx scriptc build examples/quickstart.ts -o quickstart >scriptc.log 2>&1 && ./quickstart 2>quickstart.stderr | diff -u examples/quickstart.out -; then
  echo "ok   consumer scriptc examples/quickstart.ts"
else
  echo "FAIL consumer scriptc examples/quickstart.ts"; tail -n 20 scriptc.log; tail -n 5 quickstart.stderr 2>/dev/null; rc=1
fi
# Report, not a gate: the installed .js compiles largely in scriptc's dynamic
# tier (docs/runtimes.md#scriptc); a change in this count is worth a look.
dyn="$(npx scriptc coverage examples/quickstart.ts 2>&1 | sed -n 's/^ *in dynamic tier *\([0-9]*\).*/\1/p')"
echo "info consumer scriptc examples/quickstart.ts: ${dyn:-?} dynamic-tier statements (source build: see run.sh scriptc)"
exit "$rc"
