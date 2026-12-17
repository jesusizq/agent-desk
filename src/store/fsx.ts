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
// An atomicTemp name: `.<base>.<pid>.<8 hex>.tmp`, the base being all before the last such tail.
const TEMP_NAME = /^\.(.+)\.(\d+)\.[0-9a-f]{8}\.tmp$/;

/** The name of the file `name` is an atomicTemp of, and its writer's pid; undefined when it is none. */
export function atomicTempOf(name: string): { base: string; pid: number } | undefined {
  const m = TEMP_NAME.exec(name);
  const pid = Number(m?.[2]);
  return m?.[1] !== undefined && Number.isSafeInteger(pid) && pid > 0 ? { base: m[1], pid } : undefined;
}

/** The pid of the writer of `name` when it is an atomicTemp of a file named `base`, else undefined. */
export function atomicTempWriter(name: string, base: string): number | undefined {
  const temp = atomicTempOf(name);
  return temp?.base === base ? temp.pid : undefined;
}

/** A file's new content written to its temp file (`temp`, its path): `commit` renames it into place, `discard` removes it unless committed. */
export type StagedWrite = { readonly temp: string; commit(): void; discard(): void };

/** Writes `data` to a temp file beside `file`, synced, for a rename the caller decides on (`writeAtomic`). */
export function stageAtomic(file: string, data: string | Uint8Array): StagedWrite {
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
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  let settled = false;
  return {
    temp: tmp,
    commit() {
      fs.renameSync(tmp, file);
      settled = true;
    },
    discard() {
      if (settled) return;
      settled = true;
      fs.rmSync(tmp, { force: true });
    },
  };
}

/** Write via a temp file in the same directory and rename, so readers never see a partial file. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  const staged = stageAtomic(file, data);
  try {
    staged.commit();
  } finally {
    staged.discard();
  }
}

/** The generation appendRotating renamed `file` to: the one before the current. */
export const rotatedFile = (file: string): string => `${file}.1`;

/**
 * Appends each of `lines` to `file` (0600, never through a symbolic link), first renaming it to
 * `rotatedFile` (replacing the one before) when the line would take it past `maxBytes`; the caller holds its lock.
 */
export function appendRotating(file: string, lines: readonly string[], maxBytes: number): void {
  const notAppended = (error: NotPlainFile) => new Error(`${error.message}, so nothing was appended to it: move it away, and the next append starts a new one`, { cause: error });
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  // Checked before the size is trusted: a folder or link past maxBytes would be rotated in place of a log.
  if (stat !== undefined && !stat.isFile()) throw notAppended(new NotPlainFile(file, kindOf(stat)));
  let size = stat?.size ?? 0;
  for (const line of lines) {
    const bytes = Buffer.byteLength(line);
    if (size > 0 && size + bytes > maxBytes) {
      fs.renameSync(file, rotatedFile(file));
      size = 0;
    }
    let fd: number;
    try {
      fd = openPlainFile(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT).fd;
    } catch (error) {
      if (error instanceof NotPlainFile) throw notAppended(error);
      throw error;
    }
    try {
      fs.writeFileSync(fd, line);
    } finally {
      fs.closeSync(fd);
    }
    size += bytes;
  }
}

/** What a path refused for not being a plain file is instead. */
export type NotPlainKind = "a symbolic link" | "a folder" | "a FIFO" | "a socket" | "a device" | "an unknown kind of file";

/** A path refused for not being a plain file: `kind` says what it is instead. */
export class NotPlainFile extends Error {
  override name = "NotPlainFile";
  readonly file: string;
  readonly kind: NotPlainKind;
  constructor(file: string, kind: NotPlainKind, options?: ErrorOptions) {
    super(`${file} is ${kind}, not a plain file`, options);
    this.file = file;
    this.kind = kind;
  }
}

function kindOf(stat: fs.Stats | fs.BigIntStats): NotPlainKind {
  if (stat.isSymbolicLink()) return "a symbolic link";
  if (stat.isDirectory()) return "a folder";
  if (stat.isFIFO()) return "a FIFO";
  if (stat.isSocket()) return "a socket";
  if (stat.isBlockDevice() || stat.isCharacterDevice()) return "a device";
  return "an unknown kind of file";
}

/** What `dir` is when it exists but is no plain folder (a symbolic link to one included: O_NOFOLLOW guards only a path's last part); undefined when it is a folder or absent. */
export function notAFolder(dir: string): NotPlainKind | undefined {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  return stat === undefined || stat.isDirectory() ? undefined : kindOf(stat);
}

/**
 * `file` opened with `flags` (a new one 0600), never through a symbolic link and without waiting on a
 * FIFO, and its stat; NotPlainFile, naming what it is, unless it is a plain file. The caller closes `fd`.
 */
export function openPlainFile(file: string, flags: number): { fd: number; stat: fs.BigIntStats } {
  let fd: number;
  try {
    fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, FILE_MODE);
  } catch (error) {
    // O_NOFOLLOW fails on a link with ELOOP; opening to write fails on a FIFO without a reader (O_NONBLOCK) or a socket with ENXIO, on a folder with EISDIR.
    if (isCode(error, "ELOOP")) throw new NotPlainFile(file, "a symbolic link", { cause: error });
    const stat = isCode(error, "ENXIO") || isCode(error, "EISDIR") ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined;
    if (stat !== undefined && !stat.isFile()) throw new NotPlainFile(file, kindOf(stat), { cause: error });
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new NotPlainFile(file, kindOf(stat));
    return { fd, stat };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

/**
 * The text of the plain file `file` (openPlainFile: NotPlainFile for a link, a folder or a FIFO), refused past
 * `maxBytes` with the error `tooBig` makes of its size; undefined when it does not exist.
 */
export function readPlainText(file: string, maxBytes: number, tooBig: (size: bigint) => Error): string | undefined {
  let opened: { fd: number; stat: fs.BigIntStats };
  try {
    opened = openPlainFile(file, fs.constants.O_RDONLY);
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  try {
    if (opened.stat.size > BigInt(maxBytes)) throw tooBig(opened.stat.size);
    return fs.readFileSync(opened.fd, "utf8");
  } finally {
    fs.closeSync(opened.fd);
  }
}

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export function writeJson(file: string, value: unknown): void {
  writeAtomic(file, jsonText(value));
}

/** writeJson's content staged (`stageAtomic`), for a rename the caller decides on. */
export function stageJson(file: string, value: unknown): StagedWrite {
  return stageAtomic(file, jsonText(value));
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

/** A dead writer's temp file older than this is removed; a younger one may be a writer's that lost the lock. */
const DEAD_TEMP_STALE_MS = 60_000;
/** Removes the temp files of writers that died before their rename: only those, of a file whose name `ours` takes. */
export function removeDeadTemps(dir: string, ours: (base: string) => boolean): void {
  for (const name of listNames(dir)) {
    const temp = atomicTempOf(name);
    if (temp === undefined || !ours(temp.base) || isRunning(temp.pid)) continue;
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > DEAD_TEMP_STALE_MS) fs.rmSync(file, { force: true });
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

export const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 15_000;
const LOCK_EMPTY_MS = 1_000;
const LOCK_VANISHED_RETRIES = 100;

/** What is left of a wait until `by` (ms since the epoch): several lock waits under one deadline, each given the rest. */
export const msLeft = (by: number): number => Math.max(0, by - Date.now());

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
 * Stale when abandoned: its holder's process is gone (a hook or status line killed mid-write, which a
 * provider may do to a status line that runs late), it was never given a token, it is older than any write, or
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
