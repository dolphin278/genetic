#!/usr/bin/env bash
# Golden-output runner (spec §11, invariant of §0): every example and every
# smoke probe prints byte-identical stdout on every target, equal to its
# committed `.out` file next to the source.
#
# Usage: scripts/smoke/run.sh <target> [file.ts ...]
#   target: node | bun | bun-compile | scriptc | bun-aot | all
#   files:  default examples/*.ts, examples/stories/*.ts and scripts/smoke/probes/p*.ts
# Env:
#   SCRIPTC   scriptc binary (default node_modules/.bin/scriptc, the pinned devDependency)
#   BUN       bun for the bun and bun-compile targets (default: bun on PATH)
#   BUN_AOT   bun with --aot support for the bun-aot target (default: $BUN)
#   UPDATE=1  write each target's stdout to the `.out` file instead of diffing
#             (review the diff by reading before committing it)
# stderr goes to scripts/smoke/out/<target>/<name>.stderr, not the log. Programs
# report progress there as JSON Lines (Progress.reporter() off a terminal);
# every stderr line must be a Progress record (schema "v":1) and every "start"
# record needs an "end" or "error" (a crash leaves a start without either).
# Exit status: 0 when every file built, ran with status 0, matched and kept
# that stderr contract; 1 otherwise.
# `all` runs node, bun, bun-compile and scriptc; bun-aot is never part of
# `all` because it is non-blocking until a stable Bun documents --aot.
set -u -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 1
SCRIPTC="${SCRIPTC:-$ROOT/node_modules/.bin/scriptc}"
BUN="${BUN:-bun}"
BUN_AOT="${BUN_AOT:-$BUN}"
OUT="$ROOT/scripts/smoke/out"

target="${1:-}"
if [ -z "$target" ]; then
  echo "usage: scripts/smoke/run.sh <node|bun|bun-compile|scriptc|bun-aot|all> [file.ts ...]" >&2
  exit 2
fi
shift

if [ "$target" = "all" ]; then
  rc=0
  for t in node bun bun-compile scriptc; do
    "$0" "$t" "$@" || rc=1
  done
  exit "$rc"
fi

if [ "$#" -gt 0 ]; then
  files=("$@")
else
  files=()
  for f in examples/*.ts examples/stories/*.ts scripts/smoke/probes/p*.ts; do
    [ -e "$f" ] && files+=("$f")
  done
fi

# Examples import "genetic/<Module>", which resolves through package.json
# exports to the emitted src/*.js for node/bun ("default" condition).
if [ ! -e src/Random.js ] || [ -n "$(find src -name '*.ts' ! -name '*.d.ts' -newer src/Random.js -print -quit)" ]; then
  npm run --silent build >/dev/null || { echo "smoke: npm run build failed" >&2; exit 1; }
fi

# A full run starts from an empty output directory, so logs of deleted
# programs cannot linger next to current ones.
[ "$#" -eq 0 ] && rm -rf "${OUT:?}/$target"
mkdir -p "$OUT/$target"
pass=0
fail=0
for f in "${files[@]}"; do
  name="$(basename "$f" .ts)"
  expected="${f%.ts}.out"
  actual="$OUT/$target/$name.stdout"
  errlog="$OUT/$target/$name.stderr"
  bin="$OUT/$target/$name"
  status=ok
  dyn=""
  case "$target" in
    node) node "$f" >"$actual" 2>"$errlog" || status="run failed" ;;
    bun) "$BUN" "$f" >"$actual" 2>"$errlog" || status="run failed" ;;
    bun-compile)
      if "$BUN" build --compile "$f" --outfile "$bin" >"$bin.build.log" 2>&1; then
        "$bin" >"$actual" 2>"$errlog" || status="run failed"
      else
        status="build failed (see $bin.build.log)"
      fi
      ;;
    bun-aot)
      # --explain also writes the executable; its report is the build log.
      if "$BUN_AOT" build --compile --aot --explain "$f" --outfile "$bin" >"$bin.build.log" 2>&1; then
        "$bin" >"$actual" 2>"$errlog" || status="run failed"
      else
        status="build failed (see $bin.build.log)"
      fi
      ;;
    scriptc)
      if "$SCRIPTC" build "$f" -o "$bin" >"$bin.build.log" 2>&1; then
        "$bin" >"$actual" 2>"$errlog" || status="run failed"
        # --fail-on dynamic fails on likely-hot functions that use untyped
        # values (SC6101) only; the dynamic-tier statement count is reported
        # per file (error, config and cast paths; see docs/runtimes.md).
        if [ "$status" = ok ] && ! "$SCRIPTC" coverage "$f" --fail-on dynamic >"$bin.coverage.txt" 2>&1; then
          status="coverage: likely-hot untyped functions, SC6101 (see $bin.coverage.txt)"
        fi
        dyn="$(sed -n 's/^ *in dynamic tier *\([0-9]*\).*/\1/p' "$bin.coverage.txt")"
      else
        status="build failed (see $bin.build.log)"
      fi
      ;;
    *)
      echo "smoke: unknown target '$target'" >&2
      exit 2
      ;;
  esac
  if [ "$status" = ok ] && [ -s "$errlog" ]; then
    starts="$(grep -c '^{"v":1,"type":"start"' "$errlog")"
    ends="$(grep -cE '^[{]"v":1,"type":"(end|error)"' "$errlog")"
    if grep -qvE '^[{]"v":1,"type":"(start|step|end|error)",.*[}]$' "$errlog"; then
      status="stderr has a line that is not a Progress JSON record (see $errlog)"
    elif [ "$ends" -lt "$starts" ]; then
      status="stderr: $starts start records but $ends end/error records (see $errlog)"
    fi
  fi
  if [ "$status" = "run failed" ] && [ -s "$errlog" ]; then tail -n 5 "$errlog"; fi
  if [ "$status" = ok ]; then
    if [ "${UPDATE:-}" = 1 ]; then
      cp "$actual" "$expected"
    elif [ ! -e "$expected" ]; then
      status="missing $expected (run with UPDATE=1 and review it)"
    elif ! diff -u "$expected" "$actual" >"$actual.diff"; then
      status="stdout differs from $expected"
      cat "$actual.diff"
    fi
  fi
  if [ "$status" = ok ]; then
    pass=$((pass + 1))
    echo "ok   $target $f${dyn:+ (dynamic-tier statements: $dyn)}"
  else
    fail=$((fail + 1))
    echo "FAIL $target $f: $status"
    [ -e "$bin.build.log" ] && [ "$status" != "${status#build}" ] && tail -n 20 "$bin.build.log"
  fi
done
echo "smoke $target: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
