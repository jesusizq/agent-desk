# shellcheck shell=bash
# Helpers shared by load-gate.sh, test-slot.sh and reap-worktree.sh: source it, keep it beside them.
#
#   seal_holds                  true while a live seal has priority over the caller (never for the
#                               seal's own processes, which carry GATE_ROLE=seal)
#   pids_with_env VAR=value     pids whose environment carries the pair (never the caller)
#   stop_listed <s> <cmd>...    TERM the pids <cmd> prints, KILL those it still prints <s> s later

# Holds the seal's pid from the moment it queues for its slot (test-slot.sh --seal).
GATE_PRIORITY_FILE="${GATE_PRIORITY_FILE:-${TMPDIR:-/tmp}/load-gate-seal-priority}"

seal_holds() {
    local pid
    [ "${GATE_ROLE:-}" != seal ] || return 1
    pid="$(cat "$GATE_PRIORITY_FILE" 2> /dev/null)" || return 1
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2> /dev/null
}

# grep runs without VAR: a helper process carrying the mark would list itself.
pids_with_env() {
    local file pid
    for file in $(env -u "${1%%=*}" grep -lsxz -- "$1" /proc/[0-9]*/environ); do
        pid="${file#/proc/}"
        pid="${pid%/environ}"
        [ "$pid" = "$$" ] || echo "$pid"
    done
}

stop_listed() {
    local grace="$1" pids
    shift
    pids="$("$@")"
    [ -n "$pids" ] || return 0
    # shellcheck disable=SC2086
    kill -TERM $pids 2> /dev/null || true
    for _ in $(seq 1 $((grace * 2))); do
        sleep 0.5
        pids="$("$@")"
        [ -n "$pids" ] || return 0
    done
    # shellcheck disable=SC2086
    kill -KILL $pids 2> /dev/null || true
}
