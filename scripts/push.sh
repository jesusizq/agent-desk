#!/usr/bin/env bash
# Pushes one branch to origin on a busy machine, unattended: scripts/push.sh <branch>
#
# The checks come first, with no connection open: GitHub drops one held past ~6 min, which a push does while its
# hook tests. The push then finds them recorded (scripts/passed-lib.sh). It is tried again, after a growing wait,
# only when the connection was cut or could not be made: never when the remote or a check said no.
# The last line says whether the branch was pushed, as git ls-remote shows it; exit 0 only then.
set -euo pipefail
cd "$(dirname "$0")/.."

waits=(10 30 90 270 600)
# What git, ssh and curl say (LC_ALL=C) of a connection cut or not made. "Could not read from remote repository" is not
# here: git says it of a refused key too.
CUT='hung up unexpectedly|early EOF|unexpected disconnect|connection (to .* )?(closed|reset|refused)|timed out|timeout, server|broken pipe|could not resolve host|unable to connect|failed to connect|network is unreachable|no route to host|kex_exchange_identification'
# A remote that refuses closes the connection as well: these win.
REFUSED='^ERROR: |^remote: (fatal|error):|permission denied|\[(remote )?rejected\]|authentication failed|host key verification failed|HTTP 4[0-9][0-9]|returned error: 4[0-9][0-9]'

[ "$#" -eq 1 ] || { echo "usage: scripts/push.sh <branch>" >&2; exit 2; }
branch="$1"
ref="refs/heads/$branch"
sha="$(git rev-parse --verify --quiet "$ref^{commit}")" || { echo "push: NOT pushed: there is no local branch '$branch'." >&2; exit 2; }

said="$(mktemp)"
verdict="NOT pushed: $branch ($sha): stopped before the end."
trap 'rm -f "$said"; echo "push: $verdict"' EXIT

finish() {
    verdict="$2"
    exit "$1"
}

# Runs git with its output in `out`. Fails, once waited, when the connection was cut and tries are left; any other failure ends here.
over_network() {
    local status=0 pause
    out="$(LC_ALL=C git "$@" 2> "$said")" || status=$?
    cat "$said" >&2
    [ "$status" -ne 0 ] || return 0
    if grep -qiE "$REFUSED" "$said" || ! { [ "$status" -eq 141 ] || { [ "$status" -eq 128 ] && grep -qiE "$CUT" "$said"; }; }; then
        finish 1 "NOT pushed: $branch ($sha): git ended with $status, and not for a cut connection (see above)."
    fi
    [ "${#waits[@]}" -gt 0 ] || finish 1 "NOT pushed: $branch ($sha): the connection failed every time. Run this again when the network is back."
    pause="${waits[0]}"
    waits=("${waits[@]:1}")
    echo "push: the connection was cut or not made (exit $status); trying again in ${pause}s." >&2
    sleep "$pause"
    return 1
}

proved="" sent=""
while :; do
    # Asked before every push: one that was cut may have arrived.
    over_network ls-remote origin "$ref" || continue
    there="$(awk -v ref="$ref" '$2 == ref { print $1 }' <<< "$out")"
    [ "$there" != "$sha" ] || finish 0 "pushed: $branch is at $sha on origin."
    [ -z "$sent" ] || finish 1 "NOT confirmed: git pushed $branch ($sha), but origin now has it at ${there:-nothing}."
    if [ -z "$proved" ]; then
        # The hook itself, told what git will tell it: one place decides what a push needs. Nothing is held, so the gate's usual patience.
        echo "$ref $sha $ref ${there:-0000000000000000000000000000000000000000}" |
            TEST_GATE_WAIT="${TEST_GATE_WAIT:-600}" .githooks/pre-push origin "$(git remote get-url --push origin)" ||
            finish 1 "NOT pushed: $branch ($sha): the checks did not pass (see above)."
        proved=1
    fi
    # The commit checked, not the branch, which may have moved since; the hooks of this checkout, whichever core.hooksPath names.
    if over_network -c core.hooksPath="$PWD/.githooks" push --no-follow-tags origin "$sha:$ref"; then sent=1; fi
done
