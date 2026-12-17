// Process ancestry, read from /proc on Linux. Used to tie a session to its terminal and the CLI to its session.
import * as fs from "node:fs";
import { isCode } from "../store/fsx.ts";
import { type LockRules, lockHolders } from "./continued.ts";
import type { Session } from "./protocol.ts";

/**
 * One process as /proc/<pid>/stat tells it: `state` its one-letter state ("T"/"t" stopped), `pgrp` its process
 * group, `tty` its controlling terminal's device (0 without one), `tpgid` the group holding that terminal's
 * foreground (-1 without a terminal).
 */
export type ProcInfo = { pid: number; ppid: number; name: string; start: string; state: string; pgrp: number; tty: number; tpgid: number };

/** undefined when the process is gone or the platform has no /proc. */
export function procInfo(pid: number): ProcInfo | undefined {
  let stat: string;
  try {
    stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT") || isCode(error, "ESRCH")) return undefined;
    throw error;
  }
  // "pid (name) state ppid pgrp session tty_nr tpgid … starttime(22nd field) …"; the name may itself contain ") ".
  const open = stat.indexOf("(");
  const close = stat.lastIndexOf(")");
  const rest = stat.slice(close + 2).split(" ");
  const [state, ppid, pgrp, tty, tpgid] = [rest[0], Number(rest[1]), Number(rest[2]), Number(rest[4]), Number(rest[5])];
  const start = rest[19];
  if (open < 0 || close < open || !state || ![ppid, pgrp, tty, tpgid].every(Number.isInteger) || start === undefined) throw new Error(`/proc/${pid}/stat: unexpected format`);
  return { pid, ppid, name: stat.slice(open + 1, close), start, state, pgrp, tty, tpgid };
}

/** pid's parent, grandparent… nearest first, stopping before pid 1. */
export function ancestors(pid: number, max = 64): ProcInfo[] {
  const out: ProcInfo[] = [];
  let info = procInfo(pid);
  while (info && info.ppid > 1 && out.length < max) {
    const parent = procInfo(info.ppid);
    if (!parent) break;
    out.push(parent);
    info = parent;
  }
  return out;
}

export const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "dash", "zsh", "fish", "ksh", "tcsh", "csh", "nu", "env"]);

/**
 * The session's own process as seen from a hook it spawned: the nearest ancestor that is not a
 * shell wrapper. Its ancestors include the terminal's shell.
 */
export function sessionProcess(fromPid = process.pid): { pid: number; start: string; ancestors: number[] } | undefined {
  const chain = ancestors(fromPid);
  const index = chain.findIndex((p) => !SHELLS.has(p.name));
  const own = chain[index];
  if (!own) return undefined;
  return { pid: own.pid, start: own.start, ancestors: chain.slice(index + 1).map((p) => p.pid) };
}

/**
 * Asks a session's own process to end (SIGTERM), only while pid is still that very process: the
 * same start time, read from /proc. Without /proc nothing is sent.
 */
export function endProcess(pid: number, start: string): void {
  const info = procInfo(pid);
  if (!info || info.start !== start) throw new Error(`process ${pid} is no longer this session's; nothing was sent`);
  process.kill(pid, "SIGTERM");
}

/** The session ended, or its own process is gone: nothing runs it any more. One that reported no process is taken at its word. */
export function sessionFinished(s: Pick<Session, "state" | "process">): boolean {
  return s.state === "ended" || (s.process !== undefined && !isAlive(s.process.pid, s.process.start));
}

/**
 * What a board's lock rules ask of `sessions`: `holder`, the session a lock names today (lockHolder), and
 * `live`, the ids of those still running (not `sessionFinished`). A lock whose holder is not among them has ended.
 */
export function lockRules(sessions: readonly Pick<Session, "id" | "state" | "process" | "continuedAs">[]): LockRules {
  return { live: liveSessions(sessions), holder: lockHolders(sessions) };
}

/** The ids of `sessions` still running (not `sessionFinished`). */
export function liveSessions(sessions: readonly Pick<Session, "id" | "state" | "process">[]): Set<string> {
  return new Set(sessions.filter((s) => !sessionFinished(s)).map((s) => s.id));
}

/**
 * Whether `own`, that very process (its pid and start time), holds the foreground of the terminal `host` runs on
 * and reads keys (not stopped, nor exited unreaped): what is typed on that terminal reaches it, not a shell it was suspended to (Ctrl+Z), a
 * program run over it, nor a terminal `host` draws inside its own (vim's `:terminal`, screen), whose foreground
 * `own` may hold while another of those inner terminals shows.
 */
export function holdsForeground(host: number, own: { pid: number; start: string }): boolean {
  const outer = procInfo(host);
  const info = procInfo(own.pid);
  if (!outer || !info || info.start !== own.start || outer.tty === 0) return false;
  return info.tty === outer.tty && info.pgrp === outer.tpgid && !NOT_READING.has(info.state);
}

/** States of a process that reads no keys: stopped (T, t), or exited and not yet reaped (Z, X, x), whose group may still hold its terminal. */
const NOT_READING: ReadonlySet<string> = new Set(["T", "t", "Z", "X", "x"]);

/** True when pid runs and, if a start time is known, is still the same process (pids get reused). */
export function isAlive(pid: number, start?: string): boolean {
  const info = procInfo(pid);
  if (info) return start === undefined || info.start === start;
  if (fs.existsSync("/proc/self")) return false;
  try {
    process.kill(pid, 0); // signal 0 only checks existence (platforms without /proc)
    return true;
  } catch (error) {
    return isCode(error, "EPERM");
  }
}
