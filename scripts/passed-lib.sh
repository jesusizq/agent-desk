# shellcheck shell=bash
# The record «this step passed on this tree», so that a push need not run again, with its connection open, what
# already passed. Source it from bash, at the root of the checkout it is about (check.sh, test.sh, the pre-push).
#
#   passed_tree               prints the tree of the checkout; fails, saying why, unless its files are exactly it
#   passed_run <step> <cmd>…  runs the command, recording its pass when nothing makes it worth less than a normal one
#   run_stoppable <cmd>…      runs the command, which a signal to this shell ends too
#   passed_has <step> <tree>  true when that step is recorded for that tree, in an environment like this one
#
# One file per tree and step, agent-desk-passed/<tree>.<step> in the git directory every worktree shares. It holds
# the environment the step ran in, and counts for a day: what else the machine changes (Chrome, fonts) is not in it.

PASSED_MINUTES=1440
# Set, each makes a run exit 0 having compared or run less than a normal one.
PASSED_WEAKENING=(UPDATE_VISUAL CI NODE_OPTIONS NODE_TEST_CONTEXT)

# git exports GIT_DIR and friends to hooks: kept, they would answer here, and in the tests' repositories, for another checkout.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

passed_dir() {
    local common
    common="$(git rev-parse --path-format=absolute --git-common-dir)" || return
    echo "$common/agent-desk-passed"
}

passed_tree() {
    local tree scratch changes status=0
    tree="$(git rev-parse --verify 'HEAD^{tree}')" || return
    scratch="$(mktemp -d)" || return
    # An index of its own reads every file again: the checkout's may hide a change (assume-unchanged, skip-worktree).
    changes="$(
        export GIT_INDEX_FILE="$scratch/index"
        git read-tree "$tree" && git status --porcelain --untracked-files=normal
    )" || status=$?
    rm -rf "$scratch"
    [ "$status" = 0 ] || return "$status"
    if [ -n "$changes" ]; then
        echo "uncommitted changes here: $(head -n 3 <<< "$changes" | paste -sd ';')" >&2
        return 1
    fi
    echo "$tree"
}

# What decides a result besides the tree: Node, the packages installed, and the programs without which tests are skipped.
passed_environment() {
    local node dir="$PWD" packages=none
    node="$(node --version)" || return
    while [ ! -e "$dir/node_modules" ] && [ "$dir" != / ]; do dir="$(dirname "$dir")"; done
    # npm's own list of what it installed: package-lock.json, in the tree, says only what should be.
    if [ -e "$dir/node_modules/.package-lock.json" ]; then
        packages="$(sha256sum < "$dir/node_modules/.package-lock.json")" || return
    fi
    printf 'node %s\npackages %s\nchrome %s\n' "$node" "${packages%% *}" "${AGENT_DESK_CHROME:-}"
    command -v google-chrome google-chrome-stable chromium chromium-browser tmux vim || true
}

# The tree and the environment a run starting now would prove, or why it would prove nothing.
passed_proves() {
    local name
    for name in "${PASSED_WEAKENING[@]}"; do
        [ -z "${!name:-}" ] || { echo "$name is set" >&2; return 1; }
    done
    passed_tree && passed_environment
}

passed_record() {
    local step="$1" tree="${2%%$'\n'*}" environment="${2#*$'\n'}" dir new
    dir="$(passed_dir)" && mkdir -p "$dir" || return
    find "$dir" -ignore_readdir_race -type f -mmin "+$PASSED_MINUTES" -delete || return
    new="$(mktemp "$dir/new.XXXXXX")" || return
    printf '%s\n' "$environment" > "$new" && mv "$new" "$dir/$tree.$step"
}

run_stoppable() {
    local child stopped="" status=0
    # In the background: a shell waiting for a command in front hears a signal only once it ends.
    "$@" &
    child=$!
    trap 'stopped=1; kill -TERM "$child"' TERM INT HUP
    wait "$child" || status=$?
    trap - TERM INT HUP
    if [ -n "$stopped" ]; then
        wait "$child" || true # its status says nothing more: the run was stopped
        return 143
    fi
    return "$status"
}

passed_run() {
    local step="$1" before after status=0
    shift
    before="$(passed_proves)" || { before=""; echo "$step: a pass of this run will not be recorded (why: the line above)." >&2; }
    run_stoppable "$@" || status=$?
    [ "$status" = 0 ] && [ -n "$before" ] || return "$status"
    if ! after="$(passed_proves)" || [ "$after" != "$before" ]; then
        echo "$step: passed, but not recorded: the checkout or what is installed changed during the run." >&2
    elif ! passed_record "$step" "$before"; then
        echo "$step: passed, but its record could not be written (see the error above): a push will run it again." >&2
    fi
}

passed_has() {
    local dir file environment
    dir="$(passed_dir)" && environment="$(passed_environment)" || return
    file="$dir/$2.$1"
    [ -f "$file" ] && [ -n "$(find "$file" -mmin "-$PASSED_MINUTES")" ] && [ "$(cat "$file")" = "$environment" ]
}
