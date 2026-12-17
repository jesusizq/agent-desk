#!/usr/bin/env bash
# What the machine has right now, for the load gate, its governor and capacity.sh: source it.
#
#   machine_nproc            cores (MACHINE_NPROC overrides)
#   machine_load1            1-minute load average
#   machine_busy_cores <s>   cores busy over the next <s> seconds (/proc/stat), one decimal
#   machine_mem_available_mb MemAvailable in MB
#   machine_cpu_temp         hottest CPU package reading in whole degrees, empty without a sensor
#   machine_gpu              «<util %> <free MB> <total MB> <temp C>» of the first NVIDIA card;
#                            fails without nvidia-smi or when it does not answer
#   machine_gpu_slowdown     true while that card slows its clocks for heat
#
# Seams for tests: MACHINE_PROC (/proc), MACHINE_THERMAL (/sys/class/thermal), MACHINE_SENSORS
# (sensors) and MACHINE_NVIDIA_SMI (nvidia-smi) name the files and commands it reads.

MACHINE_PROC="${MACHINE_PROC:-/proc}"
MACHINE_THERMAL="${MACHINE_THERMAL:-/sys/class/thermal}"
MACHINE_SENSORS="${MACHINE_SENSORS:-sensors}"
MACHINE_NVIDIA_SMI="${MACHINE_NVIDIA_SMI:-nvidia-smi}"

machine_nproc() { echo "${MACHINE_NPROC:-$(nproc)}"; }

machine_load1() { cut -d' ' -f1 "$MACHINE_PROC/loadavg"; }

machine_busy_cores() {
    local a b
    # «read» takes the first line byte by byte; «head» buffers a block of a pipe and drops the rest.
    read -r a < "$MACHINE_PROC/stat"
    sleep "$1"
    read -r b < "$MACHINE_PROC/stat"
    # Fields after «cpu»: user nice system idle iowait irq softirq steal; idle and iowait are free.
    LC_ALL=C awk -v a="$a" -v b="$b" -v n="$(machine_nproc)" 'BEGIN {
        split(a, x); split(b, y); total = 0; idle = 0
        for (i = 2; i <= 9; i++) { d = y[i] - x[i]; total += d; if (i == 5 || i == 6) idle += d }
        printf "%.1f\n", (total > 0 ? (total - idle) / total * n : 0)
    }'
}

machine_mem_available_mb() { LC_ALL=C awk '/^MemAvailable:/ { print int($2 / 1024) }' "$MACHINE_PROC/meminfo"; }

machine_cpu_temp() {
    local zone best="" milli
    for zone in "$MACHINE_THERMAL"/thermal_zone*; do
        case "$(cat "$zone/type" 2> /dev/null)" in x86_pkg_temp | TCPU | k10temp | coretemp) ;; *) continue ;; esac
        milli="$(cat "$zone/temp" 2> /dev/null)" || continue
        [[ "$milli" =~ ^[0-9]+$ ]] || continue
        [ -n "$best" ] && [ "$best" -ge "$((milli / 1000))" ] || best="$((milli / 1000))"
    done
    if [ -z "$best" ] && command -v "$MACHINE_SENSORS" > /dev/null 2>&1; then
        best="$("$MACHINE_SENSORS" 2> /dev/null | sed -nE 's/^(Package id 0|Tctl):[^0-9+]*\+?([0-9]+).*/\2/p' | head -1)"
    fi
    echo "$best"
}

machine_gpu() {
    local out
    command -v "$MACHINE_NVIDIA_SMI" > /dev/null 2>&1 || return 1
    out="$(timeout 5 "$MACHINE_NVIDIA_SMI" --query-gpu=utilization.gpu,memory.free,memory.total,temperature.gpu \
        --format=csv,noheader,nounits 2> /dev/null | head -1 | tr -d ' ' | tr ',' ' ')" || return 1
    [[ "$out" =~ ^[0-9]+\ [0-9]+\ [0-9]+\ [0-9]+$ ]] || return 1
    echo "$out"
}

# Older drivers name the field clocks_throttle_reasons, newer ones clocks_event_reasons.
machine_gpu_slowdown() {
    local field out
    for field in clocks_event_reasons clocks_throttle_reasons; do
        out="$(timeout 5 "$MACHINE_NVIDIA_SMI" --query-gpu="$field.hw_thermal_slowdown,$field.sw_thermal_slowdown" \
            --format=csv,noheader 2> /dev/null | head -1)" || continue
        [[ "$out" == *Active* ]] || continue
        out="${out//Not Active/}"
        [[ "$out" == *Active* ]]
        return
    done
    return 1
}
