// Where boards live and how one is written: `<root>/<project>/board.md`, outside every repository, with
// beside it its history (history.jsonl), the writer's last text (board.last), what outside changes replaced
// (outside/) and the cards archived from it (archive.md, with archive.intent while a card goes there or back).
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fields, InputError, isSha256, nonEmpty, oneOf, sha256, text } from "../core/check.ts";
import { ID_PATTERN } from "../core/ids.ts";
import { gitDirs, locateProject } from "../project/locate.ts";
import { reasonOf } from "../store/error-log.ts";
import { appendRotating, atomicTempOf, atomicTempWriter, ensureDir, isCode, isRunning, NotPlainFile, openPlainFile, type StagedWrite, stageAtomic, withLock, writeAtomic } from "../store/fsx.ts";
import { type ArchiveChange, type Board, BOARD_MAX_CHARS, boardSha, cardLines, type Change, emptyBoard, type ParsedBoard, parseBoard, type Written } from "./board.ts";

export const BOARD_FILE = "board.md";
/** One line per write (`HistoryEntry`): an audit, read back only for its last line's `after`. */
export const BOARD_HISTORY = "history.jsonl";
/** The exact text the writer last wrote: what an outside change replaced, when nothing wrote since. */
export const BOARD_LAST = "board.last";
/** The folder of the texts outside changes replaced, `<time>-<rand>.md` each, and of the marks of changes a hand edit cut short (`cutByHand`), `cut-<time>-<rand>.md`. */
export const BOARD_OUTSIDE = "outside";
/** The cards archived from the board, in the board's format, written only with board.md, by the same writer. */
export const ARCHIVE_FILE = "archive.md";
/** What a change of both board.md and archive.md has still to write (`Intent`), there while it is made: the next write finishes one cut short. */
export const ARCHIVE_INTENT = "archive.intent";
/** A board's file larger than this is refused before it is read. */
export const BOARD_MAX_BYTES = BOARD_MAX_CHARS;
// Two texts of a board's size at most (the second file's, the card's lines) as JSON, a character taking 6 bytes at most there, and the few lines around them.
const INTENT_MAX_BYTES = 2 * 6 * BOARD_MAX_BYTES + 64 * 1024;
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
const OUTSIDE_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{8}\.md$/;
// A mark of `cutByHand` is the only copy of a card that may be in neither file: never pruned, it lasts until the developer removes it.
const CUT_PREFIX = "cut-";
const CUT_NAME = new RegExp(`^${CUT_PREFIX}${OUTSIDE_NAME.source.slice(1)}`);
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

/** The archive beside the board `file`. */
export const archiveFile = (file: string): string => path.join(path.dirname(file), ARCHIVE_FILE);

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
  deskFolder(file);
  const read = readPlain(file, BOARD_WHY);
  if (read === undefined) return { parsed: parseBoard(emptyBoard(project), BOARD_FILE), exists: false };
  return { parsed: parseBoard(read.text, BOARD_FILE), exists: true, text: read.text, mtime: read.mtime };
}

/**
 * The archive beside the board `file`, read as a board is (none: no card), behind `loadBoard`'s refusals; its
 * errors name lines of archive.md. It writes nothing: a change cut short between the two files (ARCHIVE_INTENT)
 * is finished by the next write, so until then a card may read in both.
 */
export function loadArchive(file: string): ParsedBoard {
  deskFolder(file);
  return readArchive(path.dirname(file)).parsed;
}

/** Refuses, before a file beside the board `file` is read, a boards root (`boardsRootOwn`) or a folder (`boardFolder`) that is not the desk's. */
function deskFolder(file: string): void {
  boardsRootOwn(path.dirname(path.dirname(file)), { adopt: false });
  boardFolder(path.dirname(file));
}

/** `project`'s board under `root` (a board not made yet: empty, holding no card); reads only, as loadBoard. */
export function projectBoard(root: string, project: string): Board {
  return loadBoard(boardFile(root, project), project).parsed.board;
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
export type BoardWriteOptions = { create?: boolean; waitMs?: number; by?: BoardActor; written?: (change: Written | ArchiveChange) => void };
/** A write: what changed, and the file. */
export type BoardWrite = { change: Change; file: string };
/**
 * What a write does to the board as read; `archive` reads its archive (none: no card), under the same lock, for
 * an operation that takes a card there or back and so answers both files' texts (ArchiveChange).
 */
export type BoardOperation = (parsed: ParsedBoard, archive: () => ParsedBoard) => Change | ArchiveChange;

/**
 * Applies `operation` to the project's board under its lock and writes the result atomically, then its
 * history line and board.last, before another writer may read it. A board.md that is neither what the
 * writer last wrote nor what the history's last line says (a hand edit, or a writer that died between its
 * rename and its history line) is first recorded as a change from outside (`recordOutside`); a hand save
 * during the write starts it again from the read. An operation that throws, or changes nothing, writes
 * nothing and leaves no project folder behind; so does a boards root or a folder that is not the desk's
 * (`boardsRootOwn`, `boardFolder`). `by` is `{ cli }` unless said (`BoardWriteOptions`).
 *
 * A change of both files (ArchiveChange) writes the one that gains the card first (`bothFiles`), so the card
 * is in one at least at every instant, after noting in ARCHIVE_INTENT what the second write is: a writer
 * stopped between the two, or whose second write failed, leaves the card in both and that note, and every
 * write starts by finishing what it finds noted (`finishInterrupted`).
 */
export function changeBoard(root: string, project: string, operation: BoardOperation, { create = true, waitMs, by = { cli: true }, written }: BoardWriteOptions = {}): BoardWrite {
  const file = boardFile(root, project);
  const dir = path.dirname(file);
  if (!boardsRootOwn(path.dirname(dir), { adopt: create })) throw new BoardMissing(`${path.dirname(dir)} is not a boards folder yet, and this write makes none, so nothing was written`);
  // The lock lives in the root, so a write that fails before writing creates no project folder.
  return withLock(path.join(path.dirname(dir), `${path.basename(dir)}.${BOARD_FILE}`), () => {
    for (let attempt = 1; ; attempt++) {
      boardFolder(dir);
      finishInterrupted(dir);
      const read = readPlain(file, BOARD_WHY);
      if (read === undefined && !create) throw new BoardMissing(`there is no ${BOARD_FILE} yet, and this write makes none, so nothing was written`);
      const writer = writerState(dir);
      const parsed = parseBoard(read?.text ?? emptyBoard(project), BOARD_FILE);
      let archive: ArchiveRead | undefined;
      const archived = () => (archive ??= readArchive(dir));
      const change = operation(parsed, () => archived().parsed);
      if (!change.changed) return { change, file };
      removeDeadTemps(dir, (base) => OWN_TEMPS.includes(base));
      const board: FileWrite = { file, text: change.text, read, why: BOARD_WHY };
      const both = "archive" in change ? bothFiles(board, parsed, { file: archiveFile(file), text: change.archive, read: archived().read, why: ARCHIVE_WHY }, archived().parsed, change.what) : undefined;
      const writes: [FileWrite] | [FileWrite, FileWrite] = both?.writes ?? [board];
      for (const write of writes) {
        const bytes = Buffer.byteLength(write.text);
        if (bytes > BOARD_MAX_BYTES) throw new InputError(`${path.basename(write.file)} would be ${bytes} bytes, more than the ${BOARD_MAX_BYTES} ${write.why.tooBig}`);
      }
      const [first, second] = writes;
      const intent = path.join(dir, ARCHIVE_INTENT);
      const staged: StagedWrite[] = [];
      const stage = (write: FileWrite): StagedWrite => {
        const temp = stageAtomic(write.file, write.text);
        staged.push(temp);
        return temp;
      };
      try {
        const gaining = stage(first);
        const losing = second === undefined ? undefined : { ...second, temp: stage(second) };
        recordOutside(dir, read, writer);
        const saved = writes.find((write) => !sameFile(write.read?.id, fileId(write.file)));
        if (saved !== undefined) {
          if (attempt < BOARD_REDOS_MAX) continue;
          throw new Error(`${path.basename(saved.file)} changed ${BOARD_REDOS_MAX} times while it was being written, so the change was not made: run the command again once nothing else writes it`);
        }
        if (losing !== undefined && both !== undefined) writeAtomic(intent, intentText({ what: change.what, by, first: { file: path.basename(first.file), before: boardSha(first.read?.text ?? ""), after: boardSha(first.text), cards: both.moved }, second: { file: path.basename(losing.file), before: boardSha(losing.read?.text ?? ""), after: boardSha(losing.text), text: losing.text } }));
        gaining.commit();
        if (losing !== undefined) {
          try {
            losing.temp.commit();
          } catch (error) {
            throw new Error(`${path.basename(first.file)} was written (${change.what}), but ${path.basename(losing.file)} could not be (${reasonOf(error)}), so the card is in both until the next write of this board, which finishes the change as ${ARCHIVE_INTENT} says`, { cause: error });
          }
        }
      } finally {
        for (const s of staged) s.discard();
      }
      // Right after the write, so a bookkeeping failure below cannot keep what follows it from happening.
      const failed: unknown[] = [];
      const follow = (step: () => void) => {
        try {
          step();
        } catch (error) {
          failed.push(error);
        }
      };
      if (second !== undefined) follow(() => removeIntent(intent));
      follow(() => written?.(change));
      const wrote = second === undefined ? `${BOARD_FILE} was written` : `${BOARD_FILE} and ${ARCHIVE_FILE} were written`;
      const follows = failed.length === 0 ? undefined : new Error(`${wrote} (${change.what}), but what follows the write failed: ${failed.map(reasonOf).join("; also, ")}`, { cause: failed.length === 1 ? failed[0] : new AggregateError(failed) });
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

/** One file of a change: its new text, what was read of it (undefined: it did not exist) and why it is refused. */
type FileWrite = { file: string; text: string; read: PlainRead | undefined; why: PlainWhy };
/** The archive as read under the lock: `read` undefined when there is none, which parses as holding no card. */
type ArchiveRead = { read: PlainRead | undefined; parsed: ParsedBoard };
/** The files written through a temp file beside them, whose dead writers' temp files a write removes. */
const OWN_TEMPS: readonly string[] = [BOARD_FILE, BOARD_LAST, ARCHIVE_FILE, ARCHIVE_INTENT];

function readArchive(dir: string): ArchiveRead {
  const read = readPlain(path.join(dir, ARCHIVE_FILE), ARCHIVE_WHY);
  return { read, parsed: parseBoard(read?.text ?? "", ARCHIVE_FILE) };
}

type CardKey = (parsed: ParsedBoard, at: ParsedBoard["cards"][number]) => string;
const byTitle: CardKey = (_, at) => at.card.title;

/** How many more cards of each key (`byTitle`, `cardLines`) `after` holds than `before` (fewer: below 0), the keys it holds as many of left out. */
function gains(before: ParsedBoard, after: ParsedBoard, key: CardKey): Map<string, number> {
  const more = new Map<string, number>();
  for (const at of after.cards) more.set(key(after, at), (more.get(key(after, at)) ?? 0) + 1);
  for (const at of before.cards) more.set(key(before, at), (more.get(key(before, at)) ?? 0) - 1);
  for (const [title, n] of more) if (n === 0) more.delete(title);
  return more;
}

/**
 * The two writes of a change of both files (`was`: each as read), in the order that keeps every card in one of
 * them at every instant: first the file that gains cards; `moved`, the lines of the cards it gains (`cardLines`),
 * one card after the other. Refused, as a bug of its operation, unless one file only gains cards and the other
 * loses exactly those, by title.
 */
function bothFiles(board: FileWrite, boardWas: ParsedBoard, archive: FileWrite, archiveWas: ParsedBoard, what: string): { writes: [FileWrite, FileWrite]; moved: string } {
  const [boardIs, archiveIs] = [parseBoard(board.text, BOARD_FILE), parseBoard(archive.text, ARCHIVE_FILE)];
  const toBoard = gains(boardWas, boardIs, byTitle);
  const toArchive = gains(archiveWas, archiveIs, byTitle);
  const gainsOnly = (more: Map<string, number>) => more.size > 0 && [...more.values()].every((n) => n > 0);
  const mirrored = toBoard.size === toArchive.size && [...toBoard].every(([title, n]) => toArchive.get(title) === -n);
  const moved = (was: ParsedBoard, is: ParsedBoard) => [...gains(was, is, cardLines)].flatMap(([lines, n]) => Array<string>(Math.max(0, n)).fill(lines)).join("\n");
  if (mirrored && gainsOnly(toArchive)) return { writes: [archive, board], moved: moved(archiveWas, archiveIs) };
  if (mirrored && gainsOnly(toBoard)) return { writes: [board, archive], moved: moved(boardWas, boardIs) };
  throw new Error(`internal error of agent-desk board: ${what} would not leave every card in ${BOARD_FILE} or ${ARCHIVE_FILE}, one gaining exactly the cards the other loses; both were left as they were, so report this bug with the command that ran`);
}

/**
 * What a change of both files has still to write once its first file is written, noted before either is:
 * `first`, the file that gains the card, the sha256 of its text read and of its new text, and the card's lines
 * (`cards`), so that a change cut short can be put right by hand from them; `second`, the file
 * that loses it, the sha256 of the text read and the new text, with its sha256; `what` and `by`, the change's history line.
 */
type Intent = { what: string; by: BoardActor; first: { file: string; before: string; after: string; cards: string }; second: { file: string; before: string; after: string; text: string } };

const intentText = (intent: Intent): string => `${JSON.stringify(intent)}\n`;

/** An ARCHIVE_INTENT as written, every field checked: one that does not read is refused, saying what to do, never applied or dropped. */
function readIntent(raw: string): Intent {
  const name = oneOf([BOARD_FILE, ARCHIVE_FILE]);
  try {
    const f = fields(JSON.parse(raw), ARCHIVE_INTENT);
    const [by, first, second] = [fields(f.by, "by"), fields(f.first, "first"), fields(f.second, "second")];
    const actor: BoardActor | undefined = typeof by.session === "string" && ID_PATTERN.test(by.session) ? { session: by.session } : by.desk === true ? { desk: true } : by.cli === true ? { cli: true } : undefined;
    if (actor === undefined) throw new InputError(`by: expected who wrote, {"session": "<id>"}, {"desk": true} or {"cli": true}`);
    const intent: Intent = {
      what: nonEmpty(f.what, "what", BOARD_MAX_CHARS),
      by: actor,
      first: { file: name(first.file, "first.file"), before: sha256(first.before, "first.before"), after: sha256(first.after, "first.after"), cards: nonEmpty(first.cards, "first.cards", BOARD_MAX_CHARS) },
      second: { file: name(second.file, "second.file"), before: sha256(second.before, "second.before"), after: sha256(second.after, "second.after"), text: text(second.text, "second.text", BOARD_MAX_CHARS) },
    };
    if (intent.first.file === intent.second.file) throw new InputError(`first.file and second.file: expected ${BOARD_FILE} and ${ARCHIVE_FILE}, got ${intent.first.file} twice`);
    if (boardSha(intent.second.text) !== intent.second.after) throw new InputError("second.text: not the text whose sha256 second.after is");
    return intent;
  } catch (error) {
    if (!(error instanceof InputError || error instanceof SyntaxError)) throw error;
    throw new InputError(`${ARCHIVE_INTENT} does not read as what a card going to ${ARCHIVE_FILE} or back had still to write (${reasonOf(error)}), so nothing was written: see whether a card is in both ${BOARD_FILE} and ${ARCHIVE_FILE}, take it out of one by hand, then remove ${ARCHIVE_INTENT}`, { cause: error });
  }
}

/**
 * Finishes the change of both files a writer was stopped in, as its ARCHIVE_INTENT says, under the lock and
 * before the board is read. A change never begun (both files as it read them) leaves both as they are. One
 * whose first file is what it wrote has its second written while that is what it read, so the card it takes
 * away is in the first; found whole, it gets the history line and board.last its writer did not reach. Then
 * the note goes. Any other state is a file changed by hand once the change may have begun (a first file put
 * back as it was read while the second is written loses the card), so the card may be in both files or in
 * neither: `cutByHand` keeps the note and the card's lines, and fails this write, saying so.
 */
function finishInterrupted(dir: string): void {
  const file = path.join(dir, ARCHIVE_INTENT);
  const noted = readPlain(file, INTENT_WHY, INTENT_MAX_BYTES);
  if (noted === undefined) return;
  const intent = readIntent(noted.text);
  const held = (name: string): PlainRead | undefined => readPlain(path.join(dir, name), name === BOARD_FILE ? BOARD_WHY : ARCHIVE_WHY);
  const first = held(intent.first.file)?.text ?? "";
  const second = boardSha(held(intent.second.file)?.text ?? "");
  if (boardSha(first) === intent.first.after && (second === intent.second.before || second === intent.second.after)) {
    if (second === intent.second.before) writeAtomic(path.join(dir, intent.second.file), intent.second.text);
    const board = intent.first.file === BOARD_FILE ? first : intent.second.text;
    const writer = writerState(dir);
    if (writer.lastAfter !== boardSha(board)) appendHistory(dir, { at: new Date().toISOString(), by: intent.by, what: intent.what, after: boardSha(board) });
    if (writer.last?.sha !== boardSha(board)) writeAtomic(path.join(dir, BOARD_LAST), board);
  } else {
    const never = boardSha(first) === intent.first.before && second === intent.second.before;
    if (!never) cutByHand(dir, intent, noted.text, held(BOARD_FILE));
  }
  removeIntent(file);
}

/**
 * A change of both files cut short, then either file changed by hand (`board`: board.md as found): its card may
 * be in both or in neither. The hand edit is recorded as any is (`recordOutside`), the card's lines and the note
 * kept in a mark in outside/ (`cutMarks`, named on the desk until the developer removes it) and named by a history
 * line, the note removed so the board stays writable; then this write fails, saying what to do. Its message may
 * reach an AI session through the CLI, so it sends that to the developer.
 */
function cutByHand(dir: string, intent: Intent, note: string, board: PlainRead | undefined): never {
  recordOutside(dir, board, writerState(dir));
  const lost = `so ${intent.what} was not finished, and its card may now be in both ${BOARD_FILE} and ${ARCHIVE_FILE} or in neither`;
  const kept = `its lines, then the note, are in ${BOARD_OUTSIDE}/${keepOutside(dir, `${intent.first.cards}\n\n${note}`, CUT_PREFIX)}`;
  appendHistory(dir, { at: new Date().toISOString(), by: { outside: true }, what: `${ARCHIVE_INTENT} was left by a change cut short, then ${BOARD_FILE} or ${ARCHIVE_FILE} was changed outside the board writer, ${lost}; ${kept}`, after: boardSha(board?.text ?? "") });
  removeIntent(path.join(dir, ARCHIVE_INTENT));
  throw new Error(`${ARCHIVE_INTENT} was left by a change cut short, and ${BOARD_FILE} or ${ARCHIVE_FILE} was changed by hand since, ${lost}; ${kept}, and ${BOARD_HISTORY} says so. Only the developer puts this right, leaving the card in one file, from those lines if it is in neither, then removing that file, which the desk names until then: an AI session stops here and tells them, editing neither file. Nothing else was written: do it again once that is done`);
}

function removeIntent(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    throw new Error(`${ARCHIVE_INTENT} could not be removed (${reasonOf(error)}); the change it notes is whole, and the next write of this board removes it`, { cause: error });
  }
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
  const kept = writer.last !== undefined && writer.last.sha === writer.lastAfter ? `the text it replaced is in ${BOARD_OUTSIDE}/${keepOutside(dir, writer.last.text)}` : `the text it replaced was not kept, as ${BOARD_LAST} was not the last write's`;
  appendHistory(dir, { at: new Date().toISOString(), by: { outside: true }, what: `${BOARD_FILE} was ${read === undefined ? "removed" : "changed"} outside the board writer; ${kept}`, after: now });
}

/**
 * Keeps `text` in outside/ under a new name, `prefix` then its time, the oldest texts beyond BOARD_OUTSIDE_KEPT
 * removed (a mark, CUT_PREFIX, never is); that name.
 */
function keepOutside(dir: string, text: string, prefix: "" | typeof CUT_PREFIX = ""): string {
  const name = `${prefix}${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}.md`;
  const outside = outsideFolder(dir);
  removeDeadTemps(outside, (base) => OUTSIDE_NAME.test(base) || CUT_NAME.test(base));
  writeAtomic(path.join(outside, name), text);
  pruneOutside(outside);
  return name;
}

/** Removes all but the latest BOARD_OUTSIDE_KEPT texts of outside/ (their names begin with their time). */
function pruneOutside(outside: string): void {
  const names = fs.readdirSync(outside).filter((name) => OUTSIDE_NAME.test(name)).sort();
  for (const name of names.slice(0, Math.max(0, names.length - BOARD_OUTSIDE_KEPT))) {
    const file = path.join(outside, name);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) fs.rmSync(file, { force: true });
  }
}

/**
 * The marks `cutByHand` left in the outside/ of the board `file`, as paths, sorted: plain files of a mark's name
 * only, read behind `loadBoard`'s refusals and writing nothing. Each says a card may be in both files or in neither.
 */
export function cutMarks(file: string): string[] {
  deskFolder(file);
  const outside = outsideFolder(path.dirname(file), (at) => `the desk reads the marks of changes cut short (${CUT_PREFIX}*.md, each maybe a card's only copy) only from a plain folder, so none in ${at} was looked for: move it away, put right by hand the card any ${CUT_PREFIX}*.md in it holds, and the next write makes the folder again`);
  let names: string[];
  try {
    names = fs.readdirSync(outside);
  } catch (error) {
    if (isCode(error, "ENOENT")) return []; // no outside/: nothing kept, so no mark
    throw error;
  }
  return names.filter((name) => CUT_NAME.test(name) && fs.lstatSync(path.join(outside, name), { throwIfNoEntry: false })?.isFile() === true).sort().map((name) => path.join(outside, name));
}

/**
 * outside/, refused when it is there and is anything but a plain folder; `refused` says, after what it is,
 * what the refusal stopped and what to do: by default a write's.
 */
function outsideFolder(dir: string, refused: (outside: string) => string = () => "the desk keeps in it, a plain folder, the texts outside changes replaced, so nothing was written: move it away, and the next write makes the folder again"): string {
  const outside = path.join(dir, BOARD_OUTSIDE);
  const stat = fs.lstatSync(outside, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isDirectory()) throw new InputError(`${BOARD_OUTSIDE} is ${stat.isSymbolicLink() ? "a symbolic link" : "not a folder"}; ${refused(outside)}`);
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
    return isSha256(after) ? after : undefined;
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
const ARCHIVE_WHY: PlainWhy = { link: "an archive is a plain file, so put the file it points to in its place", notFile: "an archive is a plain file", tooBig: "an archive may hold; move its oldest cards to another file" };
const INTENT_FILE = `the desk writes it as a plain file while a card goes to ${ARCHIVE_FILE} or back, so nothing was written: move it away, then see that no card is in both ${BOARD_FILE} and ${ARCHIVE_FILE}`;
const INTENT_WHY: PlainWhy = { link: INTENT_FILE, notFile: INTENT_FILE, tooBig: `the note of a card going to ${ARCHIVE_FILE} or back may hold, so nothing was written: move it away, then see that no card is in both ${BOARD_FILE} and ${ARCHIVE_FILE}` };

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

/** The text (a leading BOM kept), mtime and identity of the plain file `file` (`openPlain`), at most `max` bytes; undefined when it does not exist. */
function readPlain(file: string, why: PlainWhy, max = BOARD_MAX_BYTES): PlainRead | undefined {
  const opened = openPlain(file, fs.constants.O_RDONLY, why);
  if (opened === undefined) return undefined;
  try {
    const { stat } = opened;
    if (stat.size > BigInt(max)) throw new InputError(`${path.basename(file)}: ${stat.size} bytes, more than the ${max} ${why.tooBig}`);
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
