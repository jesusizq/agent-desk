// Where boards live and how one is written: `<root>/<project>/board.md`, outside every repository,
// each project's folder its own local git repository, committed after every write and never pushed.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { InputError } from "../core/check.ts";
import { gitFailure } from "../project/git.ts";
import { gitDirs, locateProject } from "../project/locate.ts";
import { reasonOf } from "../store/error-log.ts";
import { atomicTempWriter, ensureDir, isCode, isRunning, withLock, writeAtomic } from "../store/fsx.ts";
import { BOARD_MAX_CHARS, type Change, emptyBoard, type ParsedBoard, parseBoard } from "./board.ts";

export const BOARD_FILE = "board.md";
/** A board's file larger than this is refused before it is read. */
export const BOARD_MAX_BYTES = BOARD_MAX_CHARS;
// Project names become a folder: no "/" and no leading "." (so never "." or "..").
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/**
 * Each git call under the board's lock, which nothing refreshes: a first write's five (config, init, add,
 * diff, commit) take at most 12.5 s, under the 15 s after which another writer takes the lock over.
 */
const BOARD_GIT_TIMEOUT_MS = 2_500;
// Every git call: no hook from any config or template, no signing prompt, no fsmonitor daemon, no
// line-ending rewrite or diff driver from config or a global attributes file, no gc, and init's branch fixed.
const GIT_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.attributesFile=/dev/null", "-c", "init.defaultBranch=main", "-c", "gc.auto=0"];
// Every git call reads no global or system config or attributes (the developer's excludes, filters, hooks or
// missing identity) and commits as the desk: inherited GIT_AUTHOR_* and GIT_COMMITTER_* override `-c user.*`.
// The `-c` flags stay for the board repository's own config and for old gits, which ignore GIT_CONFIG_GLOBAL.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "agent-desk",
  GIT_AUTHOR_EMAIL: "agent-desk@localhost.invalid",
  GIT_COMMITTER_NAME: "agent-desk",
  GIT_COMMITTER_EMAIL: "agent-desk@localhost.invalid",
} as const;
/** A dead writer's temp file older than this is removed; a younger one may be a writer's that lost the lock. */
const BOARD_TEMP_STALE_MS = 60_000;
// Variables that point git at another repository or other objects (a command run from a git hook would commit
// there), pass it config of their own (a parent git's `-c`; without GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n> is
// ignored), date the commit or read attributes from a tree: `git rev-parse --local-env-vars` (git 2.34), then the rest.
const GIT_ENV_DROPPED = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_OBJECT_DIRECTORY", "GIT_DIR", "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_INTERNAL_SUPER_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR",
  "GIT_NAMESPACE", "GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE", "GIT_ATTR_SOURCE",
];
/** The config key, set to the project, that marks a repository as the board's own: the desk made it. */
const BOARD_MARK = "agentDesk.board";
/** The file marking a folder as a boards root the desk made, so it never takes over a folder of projects. */
export const BOARDS_ROOT_MARK = ".agent-desk-boards";
const BOARDS_ROOT_MARK_TEXT = "agent-desk boards: each folder here is one project's board.md in its own git repository, made by agent-desk.\n";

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

/** The board's text (a leading BOM kept) and its mtime, or undefined when it does not exist yet; what it refuses names board.md, its callers the path. */
export function readBoard(file: string): { text: string; mtime: Date } | undefined {
  let fd: number;
  try {
    // No symlink (a write would replace it with a plain file), and no wait on a FIFO before fstat refuses it.
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    if (isCode(error, "ELOOP")) throw new InputError(`${BOARD_FILE} is a symbolic link; a board is a plain file, so put the file it points to in its place`, { cause: error });
    throw new Error(`cannot read ${BOARD_FILE}: ${reasonOf(error)}`, { cause: error });
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new InputError(`${BOARD_FILE} is not a file; a board is a plain file`);
    if (stat.size > BOARD_MAX_BYTES) throw new InputError(`${BOARD_FILE}: ${stat.size} bytes, more than the ${BOARD_MAX_BYTES} a board may hold; move old Done cards out of it`);
    return { text: fs.readFileSync(fd, "utf8"), mtime: stat.mtime };
  } finally {
    fs.closeSync(fd);
  }
}

/** A board as read: a new empty one when the file does not exist, else the file's, with its text and mtime. */
export type LoadedBoard = { parsed: ParsedBoard; exists: false } | { parsed: ParsedBoard; exists: true; text: string; mtime: Date };

/**
 * The board as read from `file`, a new empty one titled `project` when there is none; its errors name
 * lines of board.md, after refusing a boards root (`boardsRootOwn`) or a folder (`boardFolder`) that is
 * not the desk's. It writes nothing, not even a missing root's mark. Without `git`, it runs no process:
 * a board repository's mark is read from its config file (`configMark`) instead of by git.
 */
export function loadBoard(file: string, project: string, { git = true }: { git?: boolean } = {}): LoadedBoard {
  boardsRootOwn(path.dirname(path.dirname(file)), { adopt: false });
  return readOwnBoard(file, project, { writing: false, git });
}

function readOwnBoard(file: string, project: string, mode: { writing: boolean; git: boolean }): LoadedBoard {
  boardFolder(path.dirname(file), project, mode);
  const read = readBoard(file);
  if (read === undefined) return { parsed: parseBoard(emptyBoard(project), BOARD_FILE), exists: false };
  return { parsed: parseBoard(read.text, BOARD_FILE), exists: true, ...read };
}

/** A write: what changed, the file, and why its commit failed when it did (the write stands). */
export type BoardWrite = { change: Change; file: string; commitFailure?: unknown };

/**
 * Applies `operation` to the project's board under its lock, writes the result atomically and commits
 * it, all before another writer may read it. An operation that throws, or changes nothing, writes nothing
 * and leaves no project folder behind; so does a boards root or a folder that is not the desk's
 * (`boardsRootOwn`, `boardFolder`). A failed commit does not undo the write: the file is the board, and
 * the next write commits it too.
 */
export function changeBoard(root: string, project: string, operation: (parsed: ParsedBoard) => Change): BoardWrite {
  const file = boardFile(root, project);
  const dir = path.dirname(file);
  boardsRootOwn(path.dirname(dir), { adopt: true });
  // The lock lives in the root, so a write that fails before writing creates no project folder.
  return withLock(path.join(path.dirname(dir), `${path.basename(dir)}.${BOARD_FILE}`), () => {
    const change = operation(readOwnBoard(file, project, { writing: true, git: true }).parsed);
    if (!change.changed) return { change, file };
    removeDeadTemps(dir);
    writeAtomic(file, change.text);
    try {
      commitBoard(dir, project, `board(${project}): ${change.what}`);
    } catch (error) {
      return { change, file, commitFailure: error };
    }
    return { change, file };
  }, { guards: file });
}

/** Removes the temp files of board writers that died before their rename (only those: never read, never committed). */
function removeDeadTemps(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (isCode(error, "ENOENT")) return; // no folder yet: the first write makes it
    throw error;
  }
  for (const name of names) {
    const pid = atomicTempWriter(name, BOARD_FILE);
    if (pid === undefined || isRunning(pid)) continue;
    const temp = path.join(dir, name);
    const stat = fs.lstatSync(temp, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > BOARD_TEMP_STALE_MS) fs.rmSync(temp, { force: true });
  }
}

/**
 * Refuses, before anything in it is read or written, a boards root the desk did not make: one that holds
 * anything but no `BOARDS_ROOT_MARK` (a folder of projects, a checkout), where every project's folder
 * would be taken for a board's. With `adopt`, a missing or empty root is made the desk's (0700) by writing the mark.
 */
function boardsRootOwn(root: string, { adopt }: { adopt: boolean }): void {
  const notRoot = (what: string) => new InputError(`${root} ${what}, so it is not a boards folder the desk made and nothing was read or written: point AGENT_DESK_BOARDS at a boards folder the desk made, or at an empty or new folder`);
  const stat = fs.statSync(root, { throwIfNoEntry: false });
  if (stat !== undefined) {
    if (!stat.isDirectory()) throw notRoot("is not a folder");
    // One listing decides: a writer adopting the root meanwhile lands its mark before its lock, and before
    // the mark leaves only the mark's temp file, which may be renamed meanwhile, so only the mark (never removed) is looked at.
    const names = fs.readdirSync(root);
    if (names.includes(BOARDS_ROOT_MARK)) {
      if (fs.lstatSync(path.join(root, BOARDS_ROOT_MARK)).isFile()) return;
      throw notRoot(`has a ${BOARDS_ROOT_MARK} that is not a plain file`);
    }
    const held = names.filter((name) => atomicTempWriter(name, BOARDS_ROOT_MARK) === undefined);
    if (held.length > 0) throw notRoot(`holds ${listed(held)} and no ${BOARDS_ROOT_MARK}`);
  }
  if (!adopt) return;
  ensureDir(root);
  try {
    fs.chmodSync(root, 0o700);
  } catch (error) {
    // Only a root that already existed can refuse: one ensureDir made is this user's.
    if (isCode(error, "EPERM")) throw new InputError(`cannot make ${root} 0700 (it belongs to another user, or its filesystem has no Unix modes), so nothing was written: point AGENT_DESK_BOARDS at a folder of yours on a Unix filesystem, or at a new one`, { cause: error });
    throw error;
  }
  writeAtomic(path.join(root, BOARDS_ROOT_MARK), BOARDS_ROOT_MARK_TEXT);
}

/** Up to 5 of `names`, sorted and quoted, and how many more. */
function listed(names: readonly string[]): string {
  const shown = [...names].sort().slice(0, 5).map((name) => JSON.stringify(name)).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

/**
 * Refuses, before board.md is read or written, a folder that is not the board's own, where a write would
 * land in another project or a commit in another repository: a symbolic link (O_NOFOLLOW guards only
 * board.md itself), a `.git` git follows elsewhere (a link, a gitfile, a `commondir` sharing another
 * repository's objects, refs and config), or a repository the desk did not make (no `BOARD_MARK` of
 * this project: asked of git, or without `git` read from the config's start, `configMark`). A folder
 * without a repository (`isRepository`) is taken over only when it holds what the desk alone leaves
 * before its first commit (`boardFolderBegun`).
 */
function boardFolder(dir: string, project: string, { writing, git: askGit }: { writing: boolean; git: boolean }): void {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (stat.isSymbolicLink()) throw new InputError(`${dir} is a symbolic link; a board's folder is a plain folder, so nothing was read or written: remove the link, and the next write makes the folder`);
  const notBoard = (what: string) => new InputError(`${dir} ${what}, so it is not a board's folder and nothing was read or written: move it out of the boards root, or point AGENT_DESK_BOARDS at the boards root`);
  if (!stat.isDirectory()) throw notBoard("is not a folder");
  const gitDir = path.join(dir, ".git");
  const git = fs.lstatSync(gitDir, { throwIfNoEntry: false });
  if (git !== undefined && !git.isDirectory()) throw notBoard(git.isSymbolicLink() ? "has a .git that is a symbolic link, which git follows to the repository it points to" : git.isFile() ? "has a .git file, which git reads as a gitfile naming another repository" : "has a .git that is neither a folder nor a file");
  if (git !== undefined && fs.lstatSync(path.join(gitDir, "commondir"), { throwIfNoEntry: false }) !== undefined) throw notBoard("has a .git folder with a commondir file, which makes git use another repository's objects, refs and config");
  if (git === undefined || !isRepository(gitDir)) return boardFolderBegun(dir, project, notBoard, { writing });
  if (!askGit) {
    const mark = configMark(path.join(gitDir, "config"), project);
    if (mark !== "marked") throw notBoard(notMarked(mark, project));
    return;
  }
  let read: { status: number; stdout: string };
  try {
    read = runGit(dir, ["config", "--local", "--get", BOARD_MARK], [0, 1]);
  } catch (error) {
    throw new Error(`cannot tell whether ${gitDir} is the board's repository, so nothing was read or written: ${reasonOf(error)}; if git is installed, ${gitDir} may be damaged (an empty or garbled HEAD): remove it to start the board's history afresh`, { cause: error });
  }
  const mark = read.status === 0 ? read.stdout.trim() : undefined;
  if (mark !== project) throw notBoard(mark === undefined ? `has a git repository not marked as a board's (no ${BOARD_MARK} in its config)` : `has the git repository of the board of ${JSON.stringify(mark)}`);
}

/**
 * Refuses a folder without a board repository that holds anything the desk would not have left there
 * before its first commit: only board.md, its writers' temp files and a `.git` folder holding nothing
 * or only the mark `commitBoard` writes first. Anything more in that `.git` (a config with a filter, an
 * attributes file, an init cut short past the mark) cannot be told from someone else's, so a write, which
 * runs git there, refuses it rather than removing it; a read runs no git there, and may come in the middle
 * of a first write (its `config.lock`, `refs`, `HEAD`), so it does not look.
 */
function boardFolderBegun(dir: string, project: string, notBoard: (what: string) => InputError, { writing }: { writing: boolean }): void {
  const held = fs.readdirSync(dir).filter((name) => name !== BOARD_FILE && name !== ".git" && atomicTempWriter(name, BOARD_FILE) === undefined);
  if (held.length > 0) throw notBoard(`has no board repository and holds ${listed(held)}, which the desk did not write`);
  const gitDir = path.join(dir, ".git");
  if (!writing || !fs.existsSync(gitDir)) return;
  const inGit = fs.readdirSync(gitDir).filter((name) => !(name === "config" && holdsOnlyMark(path.join(gitDir, name), project)));
  if (inGit.length > 0) throw new InputError(`${gitDir} is not a git repository yet (git needs its HEAD, objects and refs) and holds ${listed(inGit)}, more than the mark the desk writes first, so it is not a board repository the desk began and nothing was read or written: if this folder is a board whose first commit was cut short, remove ${gitDir} and the next write makes it again; otherwise move the folder out of the boards root`);
}

/** The mark of `project` as `git config --file` writes it in a new config, which `init` then extends. */
function markText(project: string): string {
  const [section, key] = BOARD_MARK.split(".");
  return `[${section}]\n\t${key} = ${project}\n`;
}

/** Whether `file` holds nothing but the mark of `project`: a plain file as `git config --file` writes it. */
function holdsOnlyMark(file: string, project: string): boolean {
  const expected = markText(project);
  const stat = fs.lstatSync(file);
  return stat.isFile() && stat.size === Buffer.byteLength(expected) && fs.readFileSync(file, "utf8") === expected;
}

/** What a repository's config file says of the mark of `project`, read without git (`configMark`). */
type ConfigMark = "marked" | "unmarked" | "missing" | "link" | "not a file";
/** Why a repository whose config is not `marked` is not the board's, completing `notBoard`'s "<dir> …". */
function notMarked(mark: Exclude<ConfigMark, "marked">, project: string): string {
  switch (mark) {
    case "unmarked":
      return `has a git repository whose .git/config does not begin with the mark the desk writes first (${BOARD_MARK} = ${project})`;
    case "missing":
      return "has a git repository without a .git/config, so it is not marked as a board's";
    case "link":
      return "has a .git/config that is a symbolic link, which git follows to the file it points to";
    case "not a file":
      return "has a .git/config that is not a file";
  }
}

/** Whether the config `file` begins with the mark of `project`, as that of every board repository the desk made does. */
function configMark(file: string, project: string): ConfigMark {
  const expected = Buffer.from(markText(project));
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (isCode(error, "ENOENT")) return "missing";
    if (isCode(error, "ELOOP")) return "link";
    throw new Error(`cannot read ${file} to tell whether it is the board's repository: ${reasonOf(error)}`, { cause: error });
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return "not a file";
    const head = Buffer.alloc(expected.length);
    return fs.readSync(fd, head, 0, head.length, 0) === head.length && head.equals(expected) ? "marked" : "unmarked";
  } finally {
    fs.closeSync(fd);
  }
}

/** Git's own test for a repository (`is_git_directory`): a HEAD and `objects` and `refs` folders. Init writes HEAD before `objects`. */
function isRepository(gitDir: string): boolean {
  const isFolder = (name: string) => fs.statSync(path.join(gitDir, name), { throwIfNoEntry: false })?.isDirectory() === true;
  return fs.existsSync(path.join(gitDir, "HEAD")) && isFolder("objects") && isFolder("refs");
}

/**
 * Commits the board in its folder's own repository (checked by `boardFolder`), made while it is not
 * one yet (`isRepository`): an empty or half-made `.git` would let git find an enclosing repository. Signing and
 * hooks are off: it is a local history nobody pulls, and a signing prompt or slow hook would hold every
 * writer of the board.
 */
function commitBoard(dir: string, project: string, message: string): void {
  const gitDir = path.join(dir, ".git");
  if (!isRepository(gitDir)) {
    // Marked before init writes HEAD, so a repository always carries the mark, even when init is cut short.
    fs.mkdirSync(gitDir, { recursive: true, mode: 0o700 });
    runGit(dir, ["config", "--file", path.join(gitDir, "config"), BOARD_MARK, project]);
    runGit(dir, ["init", "-q", "--template="]);
  }
  // Forced: no ignore rule (the repository's own excludes, an old git's global ones) may keep the board out.
  runGit(dir, ["add", "-f", "--", BOARD_FILE]);
  // Nothing staged when the board went back to what was committed (a write whose commit failed, undone).
  if (runGit(dir, ["diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--", BOARD_FILE], [0, 1]).status === 0) return;
  runGit(dir, ["commit", "-q", "--no-verify", "-m", message, "--only", "--", BOARD_FILE]);
}

/**
 * Runs `git <args>` pinned to the repository of `dir` (its `.git` and work tree given, so git never
 * looks further up), as an argument list without a shell; returns its exit code, when one of `ok`, and stdout.
 */
function runGit(dir: string, args: readonly string[], ok: readonly number[] = [0]): { status: number; stdout: string } {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_ENV_DROPPED.includes(name))), ...GIT_ENV };
  const pinned = [`--git-dir=${path.join(dir, ".git")}`, `--work-tree=${dir}`, ...GIT_CONFIG];
  const run = spawnSync("git", [...pinned, ...args], { cwd: dir, env, encoding: "utf8", timeout: BOARD_GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  if (run.error) {
    if (isCode(run.error, "ETIMEDOUT")) throw gitFailure(dir, args, { timeoutMs: BOARD_GIT_TIMEOUT_MS });
    throw gitFailure(dir, args, { startError: (run.error as NodeJS.ErrnoException).code ?? run.error.message });
  }
  if (run.status !== null && ok.includes(run.status)) return { status: run.status, stdout: run.stdout };
  throw gitFailure(dir, args, run.status === null ? { exit: undefined, signal: run.signal ?? "?", stderr: run.stderr } : { exit: run.status, stderr: run.stderr });
}
