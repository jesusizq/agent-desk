// Which checkouts a session's work runs in: the working folder of the commands sessions and their
// agents started through a shell, and which wait at the load gate, read only from fixed /proc files of
// each session's own process tree.
import * as fs from "node:fs";
import * as path from "node:path";
import type { BranchRow } from "../core/protocol.ts";
import { commandLine, processName, startedThroughShell } from "../core/ports.ts";
import { procInfo, type ProcInfo, SHELLS } from "../core/proc.ts";
import { READ_SHELLS, shellOperand, simpleCommands, UnreadableCommandLine } from "../core/shell-words.ts";
import { isCode } from "../store/fsx.ts";

/** This install of the desk: a process running one of its scripts is the desk's own helper. */
const DESK_ROOT = path.resolve(import.meta.dirname, "..", "..");
const DESK_PARTS = ["src", "adapters", "bin"].map((p) => `${path.join(DESK_ROOT, p)}${path.sep}`);
/** The desk's commands: its CLI `agent-desk` and each adapter's `agent-desk-<adapter>`, whichever adapters are installed. */
const DESK_PROGRAM = /^agent-desk(?:-[a-z\d]+)*$/;

/**
 * Whether a command line is one of the desk's own helpers: its CLI, its adapter (hooks, the waiter,
 * the scan), or a hook's shell or a wrapper that runs them, so that neither they nor what they start is counted as work.
 */
export function deskHelper(args: readonly string[]): boolean {
  if (DESK_PROGRAM.test(path.basename(args[0] ?? ""))) return true;
  if (args.some((a) => path.isAbsolute(a) && DESK_PARTS.some((part) => path.resolve(a).startsWith(part)))) return true;
  // The words quoted back into the line that runs them: a shell's -c script and a wrapper's command are read as commands.
  const line = args.map((a) => `'${a.replaceAll("'", String.raw`'\''`)}'`).join(" ");
  try {
    return simpleCommands(line).some((c) => DESK_PROGRAM.test(c.program));
  } catch (error) {
    if (!(error instanceof UnreadableCommandLine)) throw error;
    return false; // a line simpleCommands does not read is not known to run the desk: its work is shown rather than hidden
  }
}

/**
 * For each folder, the command names of the processes working in it and in no deeper folder of the
 * list (a worktree nested in the main checkout keeps its own), at most `max` each. Only what a live
 * session started through a shell counts (its commands and its agents', the rule src/core/ports.ts
 * follows for servers): not the tool servers its provider runs for itself, not processes outside its
 * tree, not shells, and not the desk's own helpers (this scan among them). Reads only the trees' own
 * `stat`, `task/<tid>/children`, `cmdline` and `cwd`.
 */
export function workingIn(dirs: readonly string[], sessions: readonly LiveProcess[], max: number): Map<string, string[]> {
  const out = new Map(dirs.map((d) => [d, [] as string[]]));
  for (const { dir, proc } of placed(dirs, sessions, (p) => !SHELLS.has(p.name))) {
    const names = out.get(dir);
    if (!names || names.length >= max) continue;
    const name = processName(proc);
    if (!names.includes(name)) names.push(name);
  }
  return out;
}

/** The script an orchestration runs before a heavy command: it blocks, sleeping, while the machine is loaded. */
export const LOAD_GATE = "load-gate.sh";

/** Whether a command line runs the load gate: the program itself, or a shell given it as its script file. */
export function runsLoadGate(args: readonly string[]): boolean {
  const [program, ...rest] = args;
  if (program === undefined) return false;
  const name = path.basename(program);
  if (name === LOAD_GATE) return true;
  if (!READ_SHELLS.has(name)) return false; // env execs what it runs (/proc then shows that); fish, csh, nu are not read
  try {
    const { runs, operand } = shellOperand(name, rest);
    return runs === "file" && operand !== undefined && path.basename(operand) === LOAD_GATE;
  } catch (error) {
    if (!(error instanceof UnreadableCommandLine)) throw error;
    return false; // options the shells read differently: not known to wait at the gate, so its work is shown
  }
}

/**
 * The folders of `dirs` where a process of these sessions runs the load gate, each process placed in
 * the deepest folder holding it, by the rules of workingIn but for shells, since a shell runs the script.
 */
export function gatedIn(dirs: readonly string[], sessions: readonly LiveProcess[]): Set<string> {
  return new Set([...placed(dirs, sessions, (p) => runsLoadGate(commandLine(p.pid) ?? []))].map((x) => x.dir));
}

/**
 * The working agents of a session's rows whose checkout holds a process of the session's own tree
 * running the load gate, by name: they wait for the machine's load. `checkouts`: every checkout of
 * the project, so that a process is placed in the deepest one, as `busy` places it.
 */
export function agentsAtLoadGate(session: LiveProcess | undefined, rows: readonly BranchRow[], checkouts: readonly string[]): NonNullable<BranchRow["agent"]>[] {
  const candidates = rows.filter((r): r is BranchRow & { agent: NonNullable<BranchRow["agent"]>; path: string } => r.agent?.state === "working" && r.path !== undefined && r.status === "found");
  if (!session || candidates.length === 0) return [];
  const gated = gatedIn(checkouts, [session]);
  return candidates.filter((r) => gated.has(r.path)).map((r) => r.agent);
}

type LiveProcess = { pid: number; start?: string };

/**
 * Each process a live session started through a shell that `want` keeps (never the desk's helpers,
 * nor what they start), with the folder of `dirs` deepest holding its working folder.
 */
function* placed(dirs: readonly string[], sessions: readonly LiveProcess[], want: (proc: ProcInfo) => boolean): Generator<{ dir: string; proc: ProcInfo }> {
  if (dirs.length === 0) return;
  const roots = dirs.map((d) => ({ dir: d, real: realOr(d) })).sort((a, b) => b.real.length - a.real.length);
  const helper = (p: ProcInfo) => p.pid === process.pid || deskHelper(commandLine(p.pid) ?? []);
  for (const session of sessions) {
    const info = procInfo(session.pid);
    if (!info || (session.start !== undefined && info.start !== session.start)) continue; // gone, or its pid reused
    for (const proc of startedThroughShell(session.pid, helper)) {
      if (!want(proc)) continue;
      const cwd = read(() => fs.readlinkSync(`/proc/${proc.pid}/cwd`));
      if (cwd === undefined) continue;
      const root = roots.find((r) => cwd === r.real || cwd.startsWith(`${r.real}/`));
      if (root) yield { dir: root.dir, proc };
    }
  }
}

/** A /proc read of a process that may have exited meanwhile or belong to another user (a sudo child): undefined then. */
function read<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (isCode(error, "ENOENT") || isCode(error, "ESRCH") || isCode(error, "EACCES") || isCode(error, "EPERM")) return undefined;
    throw error;
  }
}

/** /proc gives a working folder with symlinks resolved: so is each folder compared with it. */
function realOr(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch (error) {
    if (isCode(error, "ENOENT")) return path.resolve(dir); // a worktree removed since git listed it: nothing works there
    throw error;
  }
}
