// File primitives for the store: private permissions, atomic writes, per-record locks, sizes on disk.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
}

/** The temp file writeAtomic writes `file` through, beside it: `.<name>.<writer's pid>.<8 hex>.tmp`. */
function atomicTemp(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
}
// What follows `.<name>` in an atomicTemp name.
const TEMP_TAIL = /^\.(\d+)\.[0-9a-f]{8}\.tmp$/;

/** The pid of the writer of `name` when it is an atomicTemp of a file named `base`, else undefined. */
export function atomicTempWriter(name: string, base: string): number | undefined {
  if (!name.startsWith(`.${base}`)) return undefined;
  const pid = Number(TEMP_TAIL.exec(name.slice(base.length + 1))?.[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

/** Write via a temp file in the same directory and rename, so readers never see a partial file. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  ensureDir(path.dirname(file));
  const tmp = atomicTemp(file);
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

/**
 * Claims `file` by renaming it aside to a hidden name ending in `.<tag>`, so of all callers racing
 * for it exactly one gets it; returns that name, or undefined when the file is gone (claimed first).
 * `from`: an earlier claim of `file` to take over (or a claim of this process's to renew), claimed the same way.
 * The name carries the claiming process and the time `at` (ms, from the clock that judges claims abandoned):
 * a rename does not change ctime on every filesystem.
 */
export function claimFile(file: string, tag: string, from = file, at = Date.now()): string | undefined {
  const claim = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${at}.${randomBytes(4).toString("hex")}.${tag}`);
  try {
    fs.renameSync(from, claim);
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  return claim;
}

/**
 * A claim `claimFile` made: where it is, the file it was claimed from, its tag, the claiming process
 * and when (ms since the epoch; undefined for a claim an older desk named without its time).
 */
export type Claim = { path: string; file: string; tag: string; pid: number; at?: number };

// The time is optional for claims an older desk named; the file part is lazy, so a timed name's pid is
// never read as part of it (claimed files are named `<id>.json`, with no dot-separated number of their own).
const CLAIM_NAME = /^\.(.+?)\.(\d+)(?:\.(\d{13,}))?\.[0-9a-f]+\.([a-z]+)$/;

/** The claims among `names` (the listing of `dir`) whose tag is one of `tags`. */
export function claimsIn(dir: string, names: readonly string[], tags: readonly string[]): Claim[] {
  return names.flatMap((name) => {
    const [, file, pid, at, tag] = CLAIM_NAME.exec(name) ?? [];
    if (!file || !pid || !tag || !tags.includes(tag)) return [];
    return [{ path: path.join(dir, name), file: path.join(dir, file), tag, pid: Number(pid), ...(at === undefined ? {} : { at: Number(at) }) }];
  });
}

/** The names in `dir`, hidden ones included; none when it does not exist. */
export function listNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    if (isCode(error, "ENOENT")) return [];
    throw error;
  }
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
  return jsonNames(listNames(dir));
}

/** The visible `.json` names among `names`, sorted. */
export function jsonNames(names: readonly string[]): string[] {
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
 * abandoned lock is taken over by renaming it away (only one process can), a rename undone (the lock
 * linked back) when what it moved is a lock made since it was judged abandoned, and a lock is released
 * only by the process whose token it still holds. `waitMs`: how long another process's live lock is
 * waited for before LockBusy is thrown (0: not at all); `guards`: the file its errors name, when not `file`.
 */
export function withLock<T>(file: string, fn: () => T, { waitMs = LOCK_WAIT_MS, guards = file }: { waitMs?: number; guards?: string } = {}): T {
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
      if (state.kind === "gone") {
        // Released between the failed open and the check: free now, unless something keeps doing so.
        if (++vanished > LOCK_VANISHED_RETRIES) throw new LockBusy(`${guards}: its lock ${lock} was found taken and then gone ${LOCK_VANISHED_RETRIES} times in a row; find what else creates and removes it`);
        continue;
      }
      vanished = 0;
      if (state.kind === "stale") {
        takeOver(guards, lock, state.entry, `${lock}.stale.${token}`);
        continue;
      }
      if (Date.now() >= deadline) throw new LockBusy(`${guards}: ${waitMs > 0 ? `still locked after ${waitMs} ms` : "locked"} by ${lock}; remove it if no agent-desk process is running`);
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

/** What a lock path held when judged, to tell it from an entry that replaced it there since. */
type LockEntry = { readonly dev: bigint; readonly ino: bigint; readonly mtimeNs: bigint; readonly holder: string | undefined };
type LockState = { readonly kind: "gone" } | { readonly kind: "held" } | { readonly kind: "stale"; readonly entry: LockEntry };

/** undefined when nothing is there; `holder`, a regular file's text only (a symlink, FIFO or socket is never followed or read). */
function entryAt(lock: string): LockEntry | undefined {
  try {
    const stat = fs.lstatSync(lock, { bigint: true });
    if (stat.isDirectory()) throw new Error(`${lock}: a directory where a lock file goes (no agent-desk process makes one); remove it`);
    const holder = stat.isFile() ? fs.readFileSync(lock, "utf8") : undefined;
    return { dev: stat.dev, ino: stat.ino, mtimeNs: stat.mtimeNs, holder };
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

// The text too: a freed inode is reused at once, and a lock of a process killed at once can share its mtime tick.
function sameEntry(a: LockEntry, b: LockEntry): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.holder === b.holder;
}

/**
 * Stale when abandoned: its holder's process is gone (a hook or status line killed mid-write, which Claude
 * Code does to a status line that runs late), it was never given a token, it is older than any write, or
 * it is a symlink, FIFO or socket, which no holder writes (a dangling link would read as gone forever).
 */
function lockState(lock: string): LockState {
  const entry = entryAt(lock);
  if (entry === undefined) return { kind: "gone" };
  if (entry.holder === undefined) return { kind: "stale", entry };
  const age = Date.now() - Number(entry.mtimeNs / 1_000_000n);
  // A live holder writes its token right after creating the file.
  const pid = Number(entry.holder.split(".")[0]);
  const abandoned = age > LOCK_STALE_MS || (entry.holder === "" ? age > LOCK_EMPTY_MS : Number.isInteger(pid) && pid > 0 && !isRunning(pid));
  return abandoned ? { kind: "stale", entry } : { kind: "held" };
}

/**
 * Removes the abandoned entry `judged` from `lock`. A rename cannot be told which entry to move, so what it
 * moved to `away` may be a live lock another process made since the check: that one is linked back.
 * `away` is removed whatever happens; when that fails too, the error carries both failures.
 */
function takeOver(file: string, lock: string, judged: LockEntry, away: string): void {
  try {
    fs.renameSync(lock, away);
  } catch (error) {
    if (isCode(error, "ENOENT")) return; // another process took it over first
    throw error;
  }
  let failure: { readonly why: string; readonly cause: unknown } | undefined;
  let moved: LockEntry | undefined;
  try {
    moved = entryAt(away);
  } catch (error) {
    failure = { why: "it could not be read to tell it from another process's live lock", cause: error };
  }
  if (moved !== undefined && !sameEntry(moved, judged)) {
    try {
      fs.linkSync(away, lock);
    } catch (error) {
      const why = isCode(error, "EEXIST") ? "it was another process's live lock, which a third process replaced before it could be put back" : "it was another process's live lock, which could not be put back";
      failure = { why, cause: error };
    }
  }
  const movedIt = `${file}: taking over its abandoned lock ${lock} moved it to ${away}`;
  const race = `two processes may have changed ${file} at once; check it`;
  try {
    fs.rmSync(away, { force: true });
  } catch (error) {
    if (failure === undefined) throw new Error(`${movedIt}, which could not be removed; remove it`, { cause: error });
    throw new AggregateError([failure.cause, error], `${movedIt}, and ${failure.why}; removing it failed too, so remove it, and ${race}`);
  }
  if (failure !== undefined) throw new Error(`${movedIt}, and ${failure.why}, so it was removed and ${race}`, { cause: failure.cause });
}

/** Whether process `pid` runs, as any user: a lock's or a temp file's writer still at work. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isCode(error, "ESRCH"); // EPERM: it runs, as another user
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
/** Blocks this thread for `ms`: the store's operations are synchronous. */
export function sleep(ms: number): void {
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
