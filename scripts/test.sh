#!/usr/bin/env bash
# The test suite (or the files given), started only once the machine has room (scripts/load-gate.sh) and run
# with as many files at once as it has free cores, so parallel agents and sessions never pile suites on a
# saturated machine. TEST_GATE_WAIT caps the wait in seconds (600); past it the run starts anyway, saying so.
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
suite=(node --test --test-concurrency="$files" --test-timeout=120000)
# Any argument may leave tests out: only the run without them is the whole suite.
[ "$#" -eq 0 ] || exec "${suite[@]}" "$@"
passed_run test "${suite[@]}" 'test/*.test.ts'
