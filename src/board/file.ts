// Where boards live and how one is written: `<root>/<project>/board.md`, outside every repository, with
// beside it its history (history.jsonl), the writer's last text (board.last) and what outside changes replaced (outside/).
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fields, InputError } from "../core/check.ts";
import { gitDirs, locateProject } from "../project/locate.ts";
import { reasonOf } from "../store/error-log.ts";
import { appendRotating, atomicTempOf, atomicTempWriter, ensureDir, isCode, isRunning, NotPlainFile, openPlainFile, stageAtomic, withLock, writeAtomic } from "../store/fsx.ts";
import { BOARD_MAX_CHARS, type Change, emptyBoard, heldBy, type ParsedBoard, parseBoard } from "./board.ts";

export const BOARD_FILE = "board.md";
/** One line per write (`HistoryEntry`): an audit, read back only for its last line's `after`. */
export const BOARD_HISTORY = "history.jsonl";
/** The exact text the writer last wrote: what an outside change replaced, when nothing wrote since. */
export const BOARD_LAST = "board.last";
/** The folder of the texts outside changes replaced, `<time>-<rand>.md` each. */
export const BOARD_OUTSIDE = "outside";
/** A board's file larger than this is refused before it is read. */
export const BOARD_MAX_BYTES = BOARD_MAX_CHARS;
/** Past it history.jsonl is renamed to history.jsonl.1, replacing the one before. */
export const BOARD_HISTORY_MAX_BYTES = 1024 * 1024;
/** How many texts outside/ keeps, the latest. */
export const BOARD_OUTSIDE_KEPT = 50;
// Project names become a folder: no "/" and no leading "." (so never "." or "..").
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** A dead writer's temp file older than this is removed; a younger one may be a writer's that lost the lock. */
const BOARD_TEMP_STALE_MS = 60_000;
/** Hand saves in a row during one write, each starting it again, before it gives up. */
const BOARD_REDOS_MAX = 5;
// A history line is a few hundred bytes (`what` holds at most two 300-character titles): its last one is in this tail.
const HISTORY_TAIL_BYTES = 64 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const OUTSIDE_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{8}\.md$/;
/** The file marking a folder as a boards root the desk made, so it never takes over a folder of projects. */
export const BOARDS_ROOT_MARK = ".agent-desk-boards";
const BOARDS_ROOT_MARK_TEXT = "agent-desk boards: each folder here is one project's board.md and its history, made by agent-desk.\n";

/** The folder holding every project's board: AGENT_DESK_BOARDS (absolute) or ~/boards. */
export function boardsRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGENT_DESK_BOARDS;
  if (override !== undefined && override !== "") {
    if (!path.isAbsolute(override)) throw new InputError(`AGENT_DESK_BOARDS must be an absolute path, got ${JSON.stringify(override)}`);
    return path.resolve(override);
  }
  return path.join(os.homedir(), "boards");
}

/** A project name usable as a board's folder. */
export function boardProject(value: string, where: string): string {
  if (!isBoardProject(value)) throw new InputError(`${where}: expected a project name of letters, digits, ".", "_" or "-" (max 128, not starting with "." or "-"), got ${JSON.stringify(value)}`);
  return value;
}

/** Whether `value` is usable as a board's folder (`boardProject`). */
export function isBoardProject(value: string): boolean {
  return PROJECT_NAME.test(value);
}

/** How a project's board is named in what it refuses or fails at. */
export const boardLabel = (project: string, file: string): string => `board of ${project} (${file})`;

/** Runs `fn` on a project's board, naming that board in what it refuses or fails at (a LockBusy or other subclass names it already). */
export function onBoard<T>(project: string, file: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    const board = boardLabel(project, file);
    if (error instanceof InputError) throw new InputError(`${board}: ${error.message}`, { cause: error });
    if (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype) throw new Error(`${board}: ${error.message}`, { cause: error });
    throw error;
  }
}

/**
 * The project of folder `dir` as the desk names a session's: its git checkout's top folder, a linked
 * worktree's being the main checkout's (so every worktree shares one board); outside git, the folder.
 */
export function projectOfDir(dir: string): string {
  return locateProject(gitDirs(dir)?.top ?? dir).name;
}

export function boardFile(root: string, project: string): string {
  const file = path.resolve(root, boardProject(project, "project"), BOARD_FILE);
  if (!file.startsWith(path.resolve(root) + path.sep)) throw new Error(`refusing a board outside ${root}: ${file}`);
  return file;
}

/** A board as read: a new empty one when the file does not exist, else the file's, with its text and mtime. */
export type LoadedBoard = { parsed: ParsedBoard; exists: false } | { parsed: ParsedBoard; exists: true; text: string; mtime: Date };

/**
 * The board as read from `file`, a new empty one titled `project` when there is none; its errors name
 * lines of board.md, after refusing a boards root (`boardsRootOwn`) or a folder (`boardFolder`) that is
 * not the desk's. It writes nothing, not even a missing root's mark, and runs no process.
 */
export function loadBoard(file: string, project: string): LoadedBoard {
  boardsRootOwn(path.dirname(path.dirname(file)), { adopt: false });
  boardFolder(path.dirname(file));
  const read = readPlain(file, BOARD_WHY);
  if (read === undefined) return { parsed: parseBoard(emptyBoard(project), BOARD_FILE), exists: false };
  return { parsed: parseBoard(read.text, BOARD_FILE), exists: true, text: read.text, mtime: read.mtime };
}

/** Whether `session` holds a card on `project`'s board (a board not made yet holds none); reads only, as loadBoard. */
export function holdsCard(root: string, project: string, session: string): boolean {
  return heldBy(loadBoard(boardFile(root, project), project).parsed.board, session);
}

/** A write that makes no root, folder or board (`create: false`), refused because the board or its root does not exist. */
export class BoardMissing extends InputError {
  override name = "BoardMissing";
}

/** Who wrote a board, as its history says: an identified session, the desk, or a command run by no session found. */
export type BoardActor = { session: string } | { desk: true } | { cli: true };
/** A line of history.jsonl: `after` is the sha256 of board.md's text once the change was made. */
export type HistoryEntry = { at: string; by: BoardActor | { outside: true }; what: string; after: string };
/**
 * `create`: false never makes a boards root, a project's folder or a board, refusing a write to one that
 * does not exist (BoardMissing); `waitMs`: how long another writer's lock is waited for (`withLock`); `by`:
 * who writes; `written`: run with the change as soon as board.md is written, before its history line and
 * board.last, still under the board's lock, so what it records follows the board's writes in their order;
 * its failure is raised once that bookkeeping is done, saying the board was written.
 */
export type BoardWriteOptions = { create?: boolean; waitMs?: number; by?: BoardActor; written?: (change: Change & { changed: true }) => void };
/** A write: what changed, and the file. */
export type BoardWrite = { change: Change; file: string };

/**
 * Applies `operation` to the project's board under its lock and writes the result atomically, then its
 * history line and board.last, before another writer may read it. A board.md that is neither what the
 * writer last wrote nor what the history's last line says (a hand edit, or a writer that died between its
 * rename and its history line) is first recorded as a change from outside (`recordOutside`); a hand save
 * during the write starts it again from the read. An operation that throws, or changes nothing, writes
 * nothing and leaves no project folder behind; so does a boards root or a folder that is not the desk's
 * (`boardsRootOwn`, `boardFolder`). `by` is `{ cli }` unless said (`BoardWriteOptions`).
 */
export function changeBoard(root: string, project: string, operation: (parsed: ParsedBoard) => Change, { create = true, waitMs, by = { cli: true }, written }: BoardWriteOptions = {}): BoardWrite {
  const file = boardFile(root, project);
  const dir = path.dirname(file);
  if (!boardsRootOwn(path.dirname(dir), { adopt: create })) throw new BoardMissing(`${path.dirname(dir)} is not a boards folder yet, and this write makes none, so nothing was written`);
  // The lock lives in the root, so a write that fails before writing creates no project folder.
  return withLock(path.join(path.dirname(dir), `${path.basename(dir)}.${BOARD_FILE}`), () => {
    for (let attempt = 1; ; attempt++) {
      boardFolder(dir);
      const read = readPlain(file, BOARD_WHY);
      if (read === undefined && !create) throw new BoardMissing(`there is no ${BOARD_FILE} yet, and this write makes none, so nothing was written`);
      const writer = writerState(dir);
      const change = operation(parseBoard(read?.text ?? emptyBoard(project), BOARD_FILE));
      if (!change.changed) return { change, file };
      removeDeadTemps(dir, (base) => base === BOARD_FILE || base === BOARD_LAST);
      const staged = stageAtomic(file, change.text);
      try {
        recordOutside(dir, read, writer);
        if (!sameFile(read?.id, fileId(file))) {
          if (attempt < BOARD_REDOS_MAX) continue;
          throw new Error(`${BOARD_FILE} changed ${BOARD_REDOS_MAX} times while it was being written, so the change was not made: run the command again once nothing else writes it`);
        }
        staged.commit();
      } finally {
        staged.discard();
      }
      // Right after the write, so a bookkeeping failure below cannot keep what follows it from happening.
      let follows: Error | undefined;
      try {
        written?.(change);
      } catch (error) {
        follows = new Error(`${BOARD_FILE} was written (${change.what}), but what follows the write failed: ${reasonOf(error)}`, { cause: error });
      }
      const also = follows === undefined ? "" : `; also, ${follows.message}`;
      try {
        appendHistory(dir, { at: new Date().toISOString(), by, what: change.what, after: boardSha(change.text) });
      } catch (error) {
        throw new Error(`${BOARD_FILE} was written, but its line in ${BOARD_HISTORY} could not be (${reasonOf(error)}), so the next write records this change as one made outside the board writer${also}`, { cause: follows === undefined ? error : new AggregateError([error, follows]) });
      }
      try {
        writeAtomic(path.join(dir, BOARD_LAST), change.text);
      } catch (error) {
        throw new Error(`${BOARD_FILE} and its line in ${BOARD_HISTORY} were written, but ${BOARD_LAST} could not be (${reasonOf(error)}), so until the next write a hand edit's replaced text is not kept in ${BOARD_OUTSIDE}/${also}`, { cause: follows === undefined ? error : new AggregateError([error, follows]) });
      }
      if (follows !== undefined) throw follows;
      return { change, file };
    }
  }, { guards: file, ...(waitMs === undefined ? {} : { waitMs }) });
}

/** What the writer left: board.last's text and its sha256, and the history's last `after`. */
type WriterState = { last?: { text: string; sha: string }; lastAfter?: string };

/** The writer's state in `dir`, each of its files refused unless a plain file, and outside/ unless a plain folder. */
function writerState(dir: string): WriterState {
  outsideFolder(dir);
  const last = readPlain(path.join(dir, BOARD_LAST), OWN_WHY);
  const lastAfter = historyTail(path.join(dir, BOARD_HISTORY));
  return { ...(last === undefined ? {} : { last: { text: last.text, sha: boardSha(last.text) } }), ...(lastAfter === undefined ? {} : { lastAfter }) };
}

/**
 * Records a board.md (`read`, undefined when removed) that is neither what the writer last wrote nor what
 * the history's last line says: board.last copied to outside/ when it is the last write's text (else it is
 * a write older, not what was replaced), then the history line. A board the writer never wrote has nothing to compare with.
 */
function recordOutside(dir: string, read: PlainRead | undefined, writer: WriterState): void {
  const known = [writer.last?.sha, writer.lastAfter].filter((sha) => sha !== undefined);
  const now = boardSha(read?.text ?? "");
  if (known.length === 0 || known.includes(now)) return;
  let kept = `the text it replaced was not kept, as ${BOARD_LAST} was not the last write's`;
  if (writer.last !== undefined && writer.last.sha === writer.lastAfter) {
    const name = `${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}.md`;
    const outside = outsideFolder(dir);
    removeDeadTemps(outside, (base) => OUTSIDE_NAME.test(base));
    writeAtomic(path.join(outside, name), writer.last.text);
    pruneOutside(outside);
    kept = `the text it replaced is in ${BOARD_OUTSIDE}/${name}`;
  }
  appendHistory(dir, { at: new Date().toISOString(), by: { outside: true }, what: `${BOARD_FILE} was ${read === undefined ? "removed" : "changed"} outside the board writer; ${kept}`, after: now });
}

/** Removes all but the latest BOARD_OUTSIDE_KEPT texts of outside/ (their names begin with their time). */
function pruneOutside(outside: string): void {
  const names = fs.readdirSync(outside).filter((name) => OUTSIDE_NAME.test(name)).sort();
  for (const name of names.slice(0, Math.max(0, names.length - BOARD_OUTSIDE_KEPT))) {
    const file = path.join(outside, name);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) fs.rmSync(file, { force: true });
  }
}

/** outside/, refused when it is there and is anything but a plain folder. */
function outsideFolder(dir: string): string {
  const outside = path.join(dir, BOARD_OUTSIDE);
  const stat = fs.lstatSync(outside, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isDirectory()) throw new InputError(`${BOARD_OUTSIDE} is ${stat.isSymbolicLink() ? "a symbolic link" : "not a folder"}; the desk keeps in it, a plain folder, the texts outside changes replaced, so nothing was written: move it away, and the next write makes the folder again`);
  return outside;
}

/**
 * The last `HISTORY_TAIL_BYTES` of history.jsonl (`opened`), its size and the end of its last whole line;
 * refused when that tail holds no line end and the file is longer, a line no write makes.
 */
function tailOf(opened: { fd: number; stat: fs.BigIntStats }): { tail: Buffer; size: number; whole: number } {
  const size = Number(opened.stat.size);
  const tail = Buffer.alloc(Math.min(size, HISTORY_TAIL_BYTES));
  fs.readSync(opened.fd, tail, 0, tail.length, size - tail.length);
  const end = tail.lastIndexOf(0x0a);
  if (end === -1 && size > tail.length) throw new InputError(`${BOARD_HISTORY} ends in a line of more than ${HISTORY_TAIL_BYTES} bytes, which no board write makes, so nothing was written: move ${BOARD_HISTORY} away, and the next write starts a new one`);
  return { tail, size, whole: size - tail.length + end + 1 };
}

/** The `after` of history.jsonl's last whole line; undefined when there is none or it does not read as one. */
function historyTail(file: string): string | undefined {
  const opened = openPlain(file, fs.constants.O_RDONLY, OWN_WHY);
  if (opened === undefined) return undefined;
  let tail: string;
  try {
    tail = tailOf(opened).tail.toString("utf8");
  } finally {
    fs.closeSync(opened.fd);
  }
  // What follows the last newline is "" or a line a writer was cut short in: never a whole line.
  const line = tail.split("\n").slice(0, -1).at(-1);
  if (line === undefined) return undefined;
  try {
    const after = fields(JSON.parse(line), BOARD_HISTORY).after;
    return typeof after === "string" && SHA256.test(after) ? after : undefined;
  } catch {
    // A line edited by hand: it tells nothing, and board.last alone tells an outside change.
    return undefined;
  }
}

/** Appends `entry` to history.jsonl, rotated at BOARD_HISTORY_MAX_BYTES, after dropping a line a writer was cut short in. */
function appendHistory(dir: string, entry: HistoryEntry): void {
  const file = path.join(dir, BOARD_HISTORY);
  dropCutLine(file);
  appendRotating(file, [`${JSON.stringify(entry)}\n`], BOARD_HISTORY_MAX_BYTES);
}

/** Truncates history.jsonl after its last newline, so every line it holds is whole. */
function dropCutLine(file: string): void {
  const opened = openPlain(file, fs.constants.O_RDWR, OWN_WHY);
  if (opened === undefined) return;
  try {
    const { size, whole } = tailOf(opened);
    if (whole < size) fs.ftruncateSync(opened.fd, whole);
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** The sha256 of a board's text, as its history's `after` names it. */
export const boardSha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** What tells one version of a file from another: a save changes one at least. */
type FileId = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
const idOf = (stat: fs.BigIntStats): FileId => ({ dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });

function fileId(file: string): FileId | undefined {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat === undefined ? undefined : idOf(stat);
}

function sameFile(a: FileId | undefined, b: FileId | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Why a file of the board is refused, completing "<name> is a symbolic link; …", "<name> is not a file; …" and "<name>: <n> bytes, more than the <max> …". */
type PlainWhy = { link: string; notFile: string; tooBig: string };
const BOARD_WHY: PlainWhy = { link: "a board is a plain file, so put the file it points to in its place", notFile: "a board is a plain file", tooBig: "a board may hold; move old Done cards out of it" };
const OWN_FILE = "the desk writes it as a plain file, so nothing was written: move it away, and the next write starts it again";
const OWN_WHY: PlainWhy = { link: OWN_FILE, notFile: OWN_FILE, tooBig: `a board may hold, so nothing was written: move it away, and the next write starts it again` };

/** `file` opened with `flags`, never through a symbolic link, and refused unless a plain file; undefined when it does not exist. */
function openPlain(file: string, flags: number, why: PlainWhy): { fd: number; stat: fs.BigIntStats } | undefined {
  const name = path.basename(file);
  try {
    return openPlainFile(file, flags);
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    if (error instanceof NotPlainFile) throw new InputError(error.kind === "a symbolic link" ? `${name} is a symbolic link; ${why.link}` : `${name} is not a file; ${why.notFile}`, { cause: error });
    throw new Error(`cannot open ${name}: ${reasonOf(error)}`, { cause: error });
  }
}

type PlainRead = { text: string; mtime: Date; id: FileId };

/** The text (a leading BOM kept), mtime and identity of the plain file `file` (`openPlain`), at most BOARD_MAX_BYTES; undefined when it does not exist. */
function readPlain(file: string, why: PlainWhy): PlainRead | undefined {
  const opened = openPlain(file, fs.constants.O_RDONLY, why);
  if (opened === undefined) return undefined;
  try {
    const { stat } = opened;
    if (stat.size > BigInt(BOARD_MAX_BYTES)) throw new InputError(`${path.basename(file)}: ${stat.size} bytes, more than the ${BOARD_MAX_BYTES} ${why.tooBig}`);
    // The mtime as fs.statSync gives it: a bigint stat's Date can differ by a millisecond in rounding.
    return { text: fs.readFileSync(opened.fd, "utf8"), mtime: fs.fstatSync(opened.fd).mtime, id: idOf(stat) };
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** Removes the temp files of writers that died before their rename: only those, of a file whose name `ours` takes. */
function removeDeadTemps(dir: string, ours: (base: string) => boolean): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (isCode(error, "ENOENT")) return; // no folder yet: the first write makes it
    throw error;
  }
  for (const name of names) {
    const temp = atomicTempOf(name);
    if (temp === undefined || !ours(temp.base) || isRunning(temp.pid)) continue;
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > BOARD_TEMP_STALE_MS) fs.rmSync(file, { force: true });
  }
}

/**
 * Refuses, before anything in it is read or written, a boards root the desk did not make: one that holds
 * anything but no `BOARDS_ROOT_MARK` (a folder of projects, a checkout), where every project's folder
 * would be taken for a board's. With `adopt`, a missing or empty root is made the desk's (0700) by writing the mark.
 * Whether the root is the desk's once it returns: false only for a missing or empty root not adopted.
 */
function boardsRootOwn(root: string, { adopt }: { adopt: boolean }): boolean {
  const notRoot = (what: string) => new InputError(`${root} ${what}, so it is not a boards folder the desk made and nothing was read or written: point AGENT_DESK_BOARDS at a boards folder the desk made, or at an empty or new folder`);
  const stat = fs.statSync(root, { throwIfNoEntry: false });
  if (stat !== undefined) {
    if (!stat.isDirectory()) throw notRoot("is not a folder");
    // One listing decides: a writer adopting the root meanwhile lands its mark before its lock, and before
    // the mark leaves only the mark's temp file, which may be renamed meanwhile, so only the mark (never removed) is looked at.
    const names = fs.readdirSync(root);
    if (names.includes(BOARDS_ROOT_MARK)) {
      if (fs.lstatSync(path.join(root, BOARDS_ROOT_MARK)).isFile()) return true;
      throw notRoot(`has a ${BOARDS_ROOT_MARK} that is not a plain file`);
    }
    const held = names.filter((name) => atomicTempWriter(name, BOARDS_ROOT_MARK) === undefined);
    if (held.length > 0) throw notRoot(`holds ${listed(held)} and no ${BOARDS_ROOT_MARK}`);
  }
  if (!adopt) return false;
  ensureDir(root);
  try {
    fs.chmodSync(root, 0o700);
  } catch (error) {
    // Only a root that already existed can refuse: one ensureDir made is this user's.
    if (isCode(error, "EPERM")) throw new InputError(`cannot make ${root} 0700 (it belongs to another user, or its filesystem has no Unix modes), so nothing was written: point AGENT_DESK_BOARDS at a folder of yours on a Unix filesystem, or at a new one`, { cause: error });
    throw error;
  }
  writeAtomic(path.join(root, BOARDS_ROOT_MARK), BOARDS_ROOT_MARK_TEXT);
  return true;
}

/** Up to 5 of `names`, sorted and quoted, and how many more. */
function listed(names: readonly string[]): string {
  const shown = [...names].sort().slice(0, 5).map((name) => JSON.stringify(name)).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}


/**
 * Refuses, before board.md is read or written, a folder that is not a board's: a symbolic link (O_NOFOLLOW
 * guards only the files themselves), anything but a folder, or one holding a `.git`, which a board's never does.
 */
function boardFolder(dir: string): void {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (stat.isSymbolicLink()) throw new InputError(`${dir} is a symbolic link; a board's folder is a plain folder, so nothing was read or written: remove the link, and the next write makes the folder`);
  if (!stat.isDirectory()) throw new InputError(`${dir} is not a folder, so it is not a board's folder and nothing was read or written: move it out of the boards root, or point AGENT_DESK_BOARDS at the boards root`);
  const git = path.join(dir, ".git");
  if (fs.lstatSync(git, { throwIfNoEntry: false }) !== undefined) throw new InputError(`${dir} has a .git, but a board keeps its history in ${BOARD_HISTORY}, never in git, so nothing was read or written: remove ${git}`);
}
