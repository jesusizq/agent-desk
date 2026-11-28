// File primitives for the store: private permissions, atomic writes, per-record locks, sizes on disk.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
}

/** Write via a temp file in the same directory and rename, so readers never see a partial file. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  ensureDir(path.dirname(file));
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    const fd = fs.openSync(tmp, "wx", FILE_MODE);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function writeJson(file: string, value: unknown): void {
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** undefined when the file does not exist; any other failure (including bad JSON) throws with the path. */
export function readJson(file: string): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    const message = (error as Error).message;
    // Node names the file for an open that fails, not for a read (EISDIR, EIO).
    throw new Error(message.includes(file) ? message : `${file}: ${message}`, { cause: error });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${(error as Error).message})`, { cause: error });
  }
}

/** Record files of a directory: visible `*.json` names only (temp and lock files start with "."). */
export function listJson(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (isCode(error, "ENOENT")) return [];
    throw error;
  }
  return names.filter((n) => !n.startsWith(".") && n.endsWith(".json")).sort();
}

const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 15_000;
const LOCK_EMPTY_MS = 1_000;
const LOCK_VANISHED_RETRIES = 100;

/** Another process holds the lock, and held it past the wait. */
export class LockBusy extends Error {
  override name = "LockBusy";
}

/**
 * Runs `fn` while holding an exclusive lock on `file`, so read-modify-write cycles from
 * concurrent processes (hooks, CLI, server) do not lose updates. The lock file holds a token: an
 * abandoned lock is taken over by renaming it away (only one process can), and a lock is released
 * only by the process whose token it still holds. `waitMs`: how long another process's live lock is
 * waited for before LockBusy is thrown (0: not at all).
 */
export function withLock<T>(file: string, fn: () => T, { waitMs = LOCK_WAIT_MS }: { waitMs?: number } = {}): T {
  ensureDir(path.dirname(file));
  const lock = path.join(path.dirname(file), `.${path.basename(file)}.lock`);
  const token = `${process.pid}.${randomBytes(6).toString("hex")}`;
  const deadline = Date.now() + waitMs;
  let vanished = 0;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx", FILE_MODE);
      try {
        fs.writeFileSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
      const state = lockState(lock);
      if (state === "gone") {
        // Released between the failed open and the check: free now, unless something keeps doing so.
        if (++vanished > LOCK_VANISHED_RETRIES) throw new LockBusy(`${file}: its lock ${lock} was found taken and then gone ${LOCK_VANISHED_RETRIES} times in a row; find what else creates and removes it`);
        continue;
      }
      vanished = 0;
      if (state === "stale") {
        const away = `${lock}.stale.${token}`;
        try {
          fs.renameSync(lock, away);
          fs.rmSync(away, { force: true });
        } catch (renameError) {
          if (!isCode(renameError, "ENOENT")) throw renameError; // another process took it over first
        }
        continue;
      }
      if (Date.now() >= deadline) throw new LockBusy(`${file}: ${waitMs > 0 ? `still locked after ${waitMs} ms` : "locked"} by ${lock}; remove it if no agent-desk process is running`);
      sleep(10);
    }
  }
  try {
    return fn();
  } finally {
    release(lock, token);
  }
}

function release(lock: string, token: string): void {
  let holder: string;
  try {
    holder = fs.readFileSync(lock, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return; // taken over as stale while held: nothing of ours to remove
    throw error;
  }
  if (holder === token) fs.rmSync(lock, { force: true });
}

/**
 * Stale when abandoned: its holder's process is gone (a hook or status line killed mid-write, which Claude
 * Code does to a status line that runs late), it was never given a token, or it is older than any write.
 */
function lockState(lock: string): "gone" | "stale" | "held" {
  let age: number;
  let holder: string;
  try {
    const stat = fs.lstatSync(lock);
    if (stat.isDirectory()) throw new Error(`${lock}: a directory where a lock file goes (no agent-desk process makes one); remove it`);
    if (!stat.isFile()) return "stale"; // a symlink, FIFO or socket no holder wrote: renamed away, never followed (a dangling link reads as gone)
    age = Date.now() - stat.mtimeMs;
    holder = fs.readFileSync(lock, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return "gone";
    throw error;
  }
  if (age > LOCK_STALE_MS) return "stale";
  // A live holder writes its token right after creating the file.
  if (holder === "") return age > LOCK_EMPTY_MS ? "stale" : "held";
  const pid = Number(holder.split(".")[0]);
  return Number.isInteger(pid) && pid > 0 && !isRunning(pid) ? "stale" : "held";
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isCode(error, "ESRCH"); // EPERM: it runs, as another user
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleep(ms: number): void {
  Atomics.wait(sleeper, 0, 0, ms);
}

/**
 * Moves what folder `from` holds into folder `to`, one rename per file (each atomic, replacing a file of
 * the same name), merging the folders both have, then removes `from`; after a crash, safe to run again.
 */
export function moveInto(from: string, to: string): void {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory() && fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) moveInto(source, target);
    else fs.renameSync(source, target);
  }
  fs.rmdirSync(from);
}

/**
 * Bytes in what `file` holds, all the way down a folder (`bytesUnder`); 0 when it is gone or is not a
 * file or folder (a symlink). Synchronous, for the store, whose passes all are; checkouts use `diskUsage`.
 */
export function treeBytes(file: string, problems: string[]): number {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isDirectory()) return stat?.isFile() ? stat.size : 0;
  const walk = bytesUnder(file, new Set(), problems);
  for (let step = walk.next(); ; ) {
    if (step.done) return step.value;
    const ask = step.value;
    let answer: SizeAnswer;
    try {
      answer = ask.list !== undefined ? fs.readdirSync(ask.list, { withFileTypes: true }) : fs.lstatSync(ask.measure).size;
    } catch (error) {
      answer = asError(error);
    }
    step = walk.next(answer);
  }
}

/**
 * Bytes under folder `dir` (`bytesUnder`) without blocking, for checkouts, too large to walk while the
 * desk waits (85 GB take minutes); `exclude` holds the worktrees nested inside it, counted on their own.
 */
export async function diskUsage(dir: string, exclude: ReadonlySet<string>, problems: string[]): Promise<number> {
  const walk = bytesUnder(dir, exclude, problems);
  for (let step = walk.next(); ; ) {
    if (step.done) return step.value;
    const ask = step.value;
    const answer: Promise<SizeAnswer> = ask.list !== undefined ? fs.promises.readdir(ask.list, { withFileTypes: true }) : fs.promises.lstat(ask.measure).then((stat) => stat.size);
    step = walk.next(await answer.catch(asError));
  }
}

/** What the walk asks its caller to do, synchronously or not: list a folder or measure a file. */
type SizeStep = { readonly list: string; readonly measure?: undefined } | { readonly list?: undefined; readonly measure: string };
/** What the caller hands back: the folder's entries, the file's size, or why it failed. */
type SizeAnswer = fs.Dirent[] | number | Error;

/**
 * Bytes in the regular files under folder `dir`, not following symlinks and skipping the folders in
 * `exclude`: the one walk `treeBytes` and `diskUsage` share. A folder or file that cannot be read goes
 * to `problems`, a file removed while walking is skipped.
 */
function* bytesUnder(dir: string, exclude: ReadonlySet<string>, problems: string[]): Generator<SizeStep, number, SizeAnswer> {
  let total = 0;
  const stack = [dir];
  for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
    const entries = yield { list: current };
    if (entries instanceof Error) {
      problems.push(`${current}: ${entries.message}`);
      continue;
    }
    if (!Array.isArray(entries)) throw new Error(`bytesUnder: listing ${current} was answered with a size`);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!exclude.has(full)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const size = yield { measure: full };
      if (typeof size === "number") total += size;
      else if (size instanceof Error) {
        if (!isCode(size, "ENOENT")) problems.push(`${full}: ${size.message}`); // ENOENT: removed while walking
      } else throw new Error(`bytesUnder: measuring ${full} was answered with a listing`);
    }
  }
  return total;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}
