#!/usr/bin/env bash
# Waits (never fails) while the machine is too loaded to start heavy work, then exits 0.
# Call it before builds, servers, browsers or a batch of agents. Needs run-lib.sh beside it.
#
#   load-gate.sh [--class C]          wait until the machine has room
#   load-gate.sh [--class C] --check  print why it would wait and exit 1, or exit 0 when it has room
#   load-gate.sh --limits             print the thresholds in force (KEY=value), for capacity.sh
#
# Waits while any holds: load1 > GATE_LOAD_MAX (nproc), CPU package temp > GATE_TEMP_MAX (99 C,
# ignored without a sensor), MemAvailable < GATE_MEM_MIN_GB (5), or a live seal holds the
# priority (test-slot.sh --seal; the seal's own processes carry GATE_ROLE=seal and skip that rule);
# and, for a launch of class heavy or gpu (--class, else GATE_CLASS; capacity.sh names the
# classes), the NVIDIA card's utilisation > GATE_GPU_UTIL_MAX (90 %) or free memory <
# GATE_GPU_MEM_MIN_MB (1024), ignored without nvidia-smi (machine-lib.sh reads the machine).
# A governor may write LOAD_MAX=/TEMP_MAX=/GPU_UTIL_MAX=/GPU_MEM_MIN_MB= lines to GATE_LIMITS_FILE (/tmp/load-gate-limits); they
# replace the defaults on every poll, the environment wins. GATE_POLL (5 s) is the polling step,
# GATE_REPORT (30 s) how often the reason is written. GATE_DEADLINE (epoch seconds, set by the
# seal): past it the gate says so and opens, so a run hung elsewhere never holds the seal for ever.
# GATE_OFF=1 opens the gate.
set -uo pipefail
# shellcheck source=run-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/run-lib.sh"
# shellcheck source=machine-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/machine-lib.sh"

LIMITS_FILE="${GATE_LIMITS_FILE:-${TMPDIR:-/tmp}/load-gate-limits}"
MEM_MIN_GB="${GATE_MEM_MIN_GB:-5}"
POLL="${GATE_POLL:-5}"
REPORT="${GATE_REPORT:-30}"

# Thresholds for this poll: the environment, else the governor's file, else the defaults.
limits() {
    local file_load="" file_temp="" file_util="" file_vram="" key value
    if [ -r "$LIMITS_FILE" ]; then
        while IFS='=' read -r key value; do
            [[ "$value" =~ ^[0-9]+$ ]] || continue
            case "$key" in
                LOAD_MAX) file_load="$value" ;;
                TEMP_MAX) file_temp="$value" ;;
                GPU_UTIL_MAX) file_util="$value" ;;
                GPU_MEM_MIN_MB) file_vram="$value" ;;
            esac
        done < "$LIMITS_FILE"
    fi
    LOAD_MAX="${GATE_LOAD_MAX:-${file_load:-$(machine_nproc)}}"
    TEMP_MAX="${GATE_TEMP_MAX:-${file_temp:-99}}"
    GPU_UTIL_MAX="${GATE_GPU_UTIL_MAX:-${file_util:-90}}"
    GPU_MEM_MIN_MB="${GATE_GPU_MEM_MIN_MB:-${file_vram:-1024}}"
}

# Prints the reasons to wait, one line, empty when there are none.
reasons() {
    local out=() load temp mem_mb gpu util free
    limits
    if seal_holds; then out+=("the seal has priority"); fi
    load="$(machine_load1)"
    if awk -v l="$load" -v m="$LOAD_MAX" 'BEGIN { exit !(l > m) }'; then
        out+=("load1 $load > $LOAD_MAX")
    fi
    temp="$(machine_cpu_temp)"
    if [ -n "$temp" ] && [ "$temp" -gt "$TEMP_MAX" ]; then
        out+=("CPU ${temp}C > ${TEMP_MAX}C")
    fi
    mem_mb="$(machine_mem_available_mb)"
    if [ "$mem_mb" -lt "$((MEM_MIN_GB * 1024))" ]; then
        out+=("MemAvailable $((mem_mb / 1024)).$(((mem_mb % 1024) * 10 / 1024)) GB < $MEM_MIN_GB GB")
    fi
    if [ "$GPU_CLASS" = 1 ] && gpu="$(machine_gpu)"; then
        read -r util free _ <<< "$gpu"
        [ "$util" -le "$GPU_UTIL_MAX" ] || out+=("GPU ${util}% > ${GPU_UTIL_MAX}%")
        [ "$free" -ge "$GPU_MEM_MIN_MB" ] || out+=("GPU memory free $free MB < $GPU_MEM_MIN_MB MB")
    fi
    local IFS=';'
    echo "${out[*]}"
}

CHECK=0
CLASS="${GATE_CLASS:-}"
while [ $# -gt 0 ]; do
    case "$1" in
        --check) CHECK=1 ;;
        --class) CLASS="${2:-}"; shift ;;
        --limits)
            limits
            printf 'LOAD_MAX=%s\nTEMP_MAX=%s\nMEM_MIN_GB=%s\nGPU_UTIL_MAX=%s\nGPU_MEM_MIN_MB=%s\n' \
                "$LOAD_MAX" "$TEMP_MAX" "$MEM_MIN_GB" "$GPU_UTIL_MAX" "$GPU_MEM_MIN_MB"
            exit 0
            ;;
        *) echo "load-gate: ignoring unknown argument $1" >&2 ;;
    esac
    shift
done
case "$CLASS" in heavy | gpu) GPU_CLASS=1 ;; *) GPU_CLASS=0 ;; esac

if [ "${GATE_OFF:-}" = 1 ]; then exit 0; fi

if [ "$CHECK" = 1 ]; then
    why="$(reasons)"
    [ -z "$why" ] && exit 0
    echo "$why"
    exit 1
fi

started=$SECONDS
last=-999999
while :; do
    why="$(reasons)"
    [ -n "$why" ] || break
    if [ -n "${GATE_DEADLINE:-}" ] && [ "$(date +%s)" -ge "$GATE_DEADLINE" ]; then
        echo "load-gate: still busy after $((SECONDS - started))s ($why); going on anyway." >&2
        exit 0
    fi
    if [ $((SECONDS - last)) -ge "$REPORT" ]; then
        echo "load-gate: waiting ($why), $((SECONDS - started))s so far." >&2
        last=$SECONDS
    fi
    sleep "$POLL"
done
[ "$last" -eq -999999 ] || echo "load-gate: open after $((SECONDS - started))s." >&2
exit 0
