#!/usr/bin/env bash
# The test suite (or the files given), started only once the machine has room (scripts/load-gate.sh) and run
# with as many files at once as it has free cores, so parallel agents and sessions never pile suites on a
# saturated machine. TEST_GATE_WAIT caps the wait in seconds (600); past it the run starts anyway, saying so.
# TEST_TIME_LIMIT caps the run itself in seconds (2400): one whose caller is gone would go on for ever.
# The tests' temporary files go in a folder of the run's own, removed with it, or by a later run when it was killed.
# A pass of the whole suite is recorded for the tree it ran on (scripts/passed-lib.sh), so a push need not repeat it.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/machine-lib.sh
source scripts/machine-lib.sh
# shellcheck source=scripts/passed-lib.sh
source scripts/passed-lib.sh

GATE_DEADLINE="${GATE_DEADLINE:-$(($(date +%s) + ${TEST_GATE_WAIT:-600}))}" bash scripts/load-gate.sh --class heavy
cores="$(machine_nproc)"
# Free cores now: load1 lags a launch by a minute, so the busier of it and what /proc/stat shows over a second.
busy="$(awk -v l="$(machine_load1)" -v b="$(machine_busy_cores 1)" 'BEGIN { print int((l > b ? l : b) + 0.5) }')"
# Never under half the cores: fewer would stretch a whole run past the Stop hook's 540 s budget for scripts/verify.
files=$((cores - busy))
[ "$files" -ge $((cores / 2)) ] || files=$((cores / 2))
[ "$files" -le $((cores - 1)) ] || files=$((cores - 1))
# The page tests' browsers wait at the gate only when started outside this script (test/browser.ts).
export AGENT_DESK_GATED=1
limit="${TEST_TIME_LIMIT:-2400}"
# timeout ends the whole process group, the tests' browsers with it, which each test's own limit leaves behind.
suite=(timeout --kill-after=30 "$limit" node --test --test-concurrency="$files" --test-timeout=120000)
temp="${TMPDIR:-/tmp}"
for left in "$temp"/ad.*.*; do
  owner="${left#"$temp"/ad.}"; owner="${owner%%.*}"
  if [[ "$owner" =~ ^[0-9]+$ ]] && [ -O "$left" ] && [ ! -L "$left" ] && [ ! -e "/proc/$owner" ]; then
    rm -rf "$left" || echo "test: $left, left by a run that was killed, could not be removed." >&2
  fi
done
# A short name: Chrome and tmux make sockets there, and a socket's path takes 107 bytes.
TMPDIR="$(mktemp -d "$temp/ad.$$.XXX")"
export TMPDIR
trap 'rm -rf "$TMPDIR"' EXIT
status=0
# Any argument may leave tests out: only the run without them is the whole suite.
if [ "$#" -eq 0 ]; then passed_run test "${suite[@]}" 'test/*.test.ts' || status=$?
else run_stoppable "${suite[@]}" "$@" || status=$?; fi
# 124: timeout ended it; 137: it had to kill it.
case "$status" in 124 | 137) echo "test: stopped after $limit s without ending (TEST_TIME_LIMIT); the tests that had not finished are missing above." >&2 ;; esac
exit "$status"
