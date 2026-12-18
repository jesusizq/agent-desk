// Where boards live and how one is written: `<root>/<project>/board.md`, outside every repository, with
// beside it its history (history.jsonl), the writer's last text (board.last), what outside changes replaced
// (outside/), the cards archived from it (archive.md, with archive.intent while a card goes there or back) and its
// identity (board.json: its own id and every card id it gave).
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fields, InputError, isSha256, nonEmpty, oneOf, sha256, text } from "../core/check.ts";
import type { BoardIds, BoardLoss } from "../core/protocol.ts";
import { ID_PATTERN } from "../core/ids.ts";
import { gitDirs, locateProject } from "../project/locate.ts";
import { reasonOf, runEvery } from "../store/error-log.ts";
import { appendRotating, atomicTempOf, atomicTempWriter, ensureDir, isCode, isRunning, notAFolder, NotPlainFile, openPlainFile, type StagedWrite, stageAtomic, withLock, writeAtomic } from "../store/fsx.ts";
import { recordHolders } from "./card-folder.ts";
import { type ArchiveChange, type Board, BOARD_MAX_CHARS, boardText, boardSha, CARD_ID, CardIdTwice, cardIdOf, cardLines, type Change, emptyBoard, type GivenId, giveIds, type ParsedBoard, parseBoard, twinIds, type Written } from "./board.ts";

export const BOARD_FILE = "board.md";
/**
 * One line per write (`HistoryEntry`), read back only for its last line's `after`: a writer makes that the sha256 of
 * board.md as it found it before it renames board.last (`recordOutside`), so board.md is always board.last's text or
 * that `after` unless a hand changed it.
 */
export const BOARD_HISTORY = "history.jsonl";
/**
 * The exact text of the writer's last write, written just before board.md (`commitBoard`): what a hand change of
 * board.md is told from and its lost cards found against (`changedOutside`, `lostByHand`).
 */
export const BOARD_LAST = "board.last";
/** The folder of the texts outside changes replaced, `<time>-<rand>.md` each, and of the marks of changes a hand edit cut short (`cutByHand`), `cut-<time>-<rand>.md`. */
export const BOARD_OUTSIDE = "outside";
/** The cards archived from the board, in the board's format, written only with board.md, by the same writer. */
export const ARCHIVE_FILE = "archive.md";
/** What a change of both board.md and archive.md has still to write (`Intent`), there while it is made: the next write finishes one cut short. */
export const ARCHIVE_INTENT = "archive.intent";
/** The board's identity (`BoardIdentity`): its own id and every card id it gave, so that none is given twice. */
export const BOARD_IDENTITY = "board.json";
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
/** The name of a text outside/ keeps (`keepOutside`). */
export const OUTSIDE_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{8}\.md$/;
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
    if (error instanceof CardIdTwice) throw error; // it names the board as the owner decided it is said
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
export function deskFolder(file: string): void {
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
/**
 * A line of history.jsonl: `after` is the sha256 of board.md's text once the change was made; `last`, on an outside line
 * only, the sha256 of board.last's text when it was appended (of nothing when there was none), so the line tells
 * board.md only until a write replaces board.last (`changedOutside`).
 */
export type HistoryEntry = { at: string; by: BoardActor; what: string; after: string } | { at: string; by: { outside: true }; what: string; after: string; last: string };
/**
 * `create`: false never makes a boards root, a project's folder or a board, refusing a write to one that
 * does not exist (BoardMissing); `waitMs`: how long another writer's lock is waited for (`withLock`); `by`:
 * who writes; `written`: run with the change and the ids it gave to cards written by hand without one (`adopted`,
 * not those of cards it added) as soon as board.md is written, before its history line and
 * board.last, still under the board's lock, so what it records follows the board's writes in their order;
 * its failure is raised once that bookkeeping is done, saying the board was written; `lost`: keeps the cards a hand
 * edit took away (`lostByHand`) for the desk until the developer answers, and ends those whose card is back (`KeepLosses`).
 * A write without it that finds such cards fails, writing nothing.
 */
export type BoardWriteOptions = { create?: boolean; waitMs?: number; by?: BoardActor; written?: (change: Written | ArchiveChange, adopted: readonly GivenId[]) => void; lost?: KeepLosses };
/** The ids on `project`'s board as a write read it, or that it brings back once written: a kept loss of one of them is over, its card back. */
export type BoardBack = { project: string; ids: ReadonlySet<string> };
/**
 * Keeps the cards a change outside the writer took off a board for the desk and ends the kept ones whose card is
 * `back` (Store.keepBoardLosses), under the board's lock, before the write's history line and board.md; throwing when
 * it cannot keep them, which refuses the write, nothing written, so the board's files still tell them. Called again,
 * nothing to keep, once board.md is written, for the cards the write brought back.
 */
export type KeepLosses = (lost: readonly BoardLoss[], back: BoardBack) => void;
/** A write: what changed, and the file. */
export type BoardWrite = { change: Change; file: string };
/**
 * What a write read, for an operation that works on board.md's text as it was: `text`, board.md before any id was
 * given (empty when there is none); `given`, the card ids board.json lists (undefined until it is made); `adopted`,
 * the ids this write gave to cards written by hand without one, whose notices are still kept under their titles
 * (noticeKeysOf); `give`, a new card id for the card `title` names, listed as given by this write.
 */
export type BoardRead = { text: string; given: ReadonlySet<string> | undefined; adopted: readonly GivenId[]; give: (title: string) => string };
/**
 * What a write does to the board as read; `archive` reads its archive (none: no card), under the same lock, for
 * an operation that takes a card there or back and so answers both files' texts (ArchiveChange); `read`, what the
 * write read (BoardRead).
 */
export type BoardOperation = (parsed: ParsedBoard, archive: () => ParsedBoard, read: BoardRead) => Change | ArchiveChange;

/**
 * Applies `operation` to the project's board under its lock and writes the result atomically (`commitBoard`: board.last
 * just before board.md), then its history line, before another writer may read it. First the history's last line is
 * made to tell board.md as read (`recordOutside`): a board.md that is neither board.last's text nor that line's
 * `after` was changed by hand, recorded as a change from outside; one that is board.last's while the line is older
 * (a write whose own line failed or was cut short) gets the line it lacks. A hand save during the write starts it
 * again from the read. An operation that throws, or changes nothing, writes
 * nothing and leaves no project folder behind; so does a boards root or a folder that is not the desk's
 * (`boardsRootOwn`, `boardFolder`). `by` is `{ cli }` unless said (`BoardWriteOptions`).
 *
 * Every card of a board written carries an id (owner's decision, step 2): before the operation runs, each card
 * written by hand without one gets one (`giveIds`), so the operation names any card by id; after it, each card it
 * added. Ids are drawn at random, never one the board gave (board.json, `BoardIdentity`), which lists every id given
 * before the board is written, so an id given is never given again, even when board.md's write fails after it. A card
 * named by an id two cards carry is CardIdTwice, naming the project. When board.md was changed by hand, a card on
 * board.last whose id is neither on the board nor in its archive was taken away by hand (`lostByHand`): `lost` keeps it,
 * and when it cannot the write is refused.
 *
 * A change of both files (ArchiveChange) writes the one that gains the card first (`bothFiles`), so the card
 * is in one at least at every instant, after noting in ARCHIVE_INTENT what the second write is: a writer
 * stopped between the two, or whose second write failed, leaves the card in both and that note, and every
 * write starts by finishing what it finds noted (`finishInterrupted`).
 */
export function changeBoard(root: string, project: string, operation: BoardOperation, { create = true, waitMs, by = { cli: true }, written, lost: keep }: BoardWriteOptions = {}): BoardWrite {
  const file = boardFile(root, project);
  const dir = path.dirname(file);
  if (!boardsRootOwn(path.dirname(dir), { adopt: create })) throw new BoardMissing(`${path.dirname(dir)} is not a boards folder yet, and this write makes none, so nothing was written`);
  return withLock(boardLock(dir), () => {
    for (let attempt = 1; ; attempt++) {
      boardFolder(dir);
      finishInterrupted(dir, project, keep, by);
      const read = readPlain(file, BOARD_WHY);
      if (read === undefined && !create) throw new BoardMissing(`there is no ${BOARD_FILE} yet, and this write makes none, so nothing was written`);
      const writer = writerState(dir);
      const asRead = parseBoard(read?.text ?? emptyBoard(project), BOARD_FILE);
      let archive: ArchiveRead | undefined;
      const archived = () => (archive ??= readArchive(dir));
      const identity = readIdentity(dir);
      // board.last's ids too: one a card lost by hand carries there, given again, would end its loss as a card back.
      const draw = drawer(new Set([...(identity?.identity.given ?? []), ...idsOf(asRead), ...(writer.last === undefined ? [] : idsOf(writer.last.parsed))]), () => archiveIds(archived));
      const adopted = giveIds(asRead, draw, "give an id to each card written without one");
      const drawn: GivenId[] = [];
      const give = (title: string): string => {
        const id = draw();
        drawn.push({ id, title });
        return id;
      };
      let operated: Change | ArchiveChange;
      try {
        operated = operation(adopted.parsed, () => archived().parsed, { text: read?.text ?? "", given: identity === undefined ? undefined : new Set(identity.identity.given), adopted: adopted.given, give });
      } catch (error) {
        throw error instanceof CardIdTwice ? error.onProject(project) : error;
      }
      if (!operated.changed) return { change: operated, file };
      const named = giveIds(parseBoard(operated.text, BOARD_FILE), draw, operated.what);
      // Every id drawn is listed as given, never to be drawn again; the history names those the board keeps.
      const ids = nextIdentity(identity?.identity, [...adopted.given, ...drawn, ...named.given]);
      const on = idsOf(named.parsed);
      const kept = (given: readonly GivenId[]) => given.filter((g) => on.has(g.id));
      const change = { ...operated, text: boardText(named.parsed), what: `${operated.what}${idsSaid(kept(adopted.given), kept([...drawn, ...named.given]))}` };
      // Only the cards on the board as read: a loss whose card this write brings back ends once it is written, never before.
      const back: BoardBack = { project, ids: idsOf(adopted.parsed) };
      const fresh = new Set([...drawn, ...named.given].map((g) => g.id));
      const returned = new Set([...on].filter((id) => !back.ids.has(id) && !fresh.has(id)));
      const board: FileWrite = { file, text: change.text, read, why: BOARD_WHY };
      const identityWrite: FileWrite | undefined = identity !== undefined && identity.identity === ids ? undefined : { file: path.join(dir, BOARD_IDENTITY), text: identityText(ids), read: identity?.read, why: IDENTITY_WHY };
      const both = "archive" in change ? bothFiles(board, adopted.parsed, { file: archiveFile(file), text: change.archive, read: archived().read, why: ARCHIVE_WHY }, archived().parsed, operated.what) : undefined;
      const writes: [FileWrite] | [FileWrite, FileWrite] = both?.writes ?? [board];
      for (const write of writes) {
        const bytes = Buffer.byteLength(write.text);
        if (bytes > BOARD_MAX_BYTES) throw new InputError(`${path.basename(write.file)} would be ${bytes} bytes, more than the ${BOARD_MAX_BYTES} ${write.why.tooBig}`);
      }
      const [first, second] = writes;
      const intent = path.join(dir, ARCHIVE_INTENT);
      const committed = staging(({ stage: staged, hold }) => {
        const stage = (write: FileWrite): StagedWrite => staged(write.file, write.text);
        const identified = identityWrite === undefined ? undefined : stage(identityWrite);
        const gaining = stage(first);
        const losing = second === undefined ? undefined : { ...second, temp: stage(second) };
        recordOutside(dir, project, { writer, read, archive: () => archived().parsed, keep, by, back });
        const saved = [...(identityWrite === undefined ? [] : [identityWrite]), ...writes].find((write) => !sameFile(write.read?.id, fileId(write.file)));
        if (saved !== undefined) {
          if (attempt < BOARD_REDOS_MAX) return false;
          throw new Error(`${path.basename(saved.file)} changed ${BOARD_REDOS_MAX} times while it was being written, so the change was not made: run the command again once nothing else writes it`);
        }
        const commit = (write: FileWrite, temp: StagedWrite) => (write.file === file ? commitBoard(dir, writer, change.text, temp, hold) : temp.commit());
        // First, so every id board.md will carry is listed as given whatever fails after.
        identified?.commit();
        if (losing !== undefined && both !== undefined) writeAtomic(intent, intentText({ what: change.what, by, first: { file: path.basename(first.file), before: boardSha(first.read?.text ?? ""), after: boardSha(first.text), cards: both.moved }, second: { file: path.basename(losing.file), before: boardSha(losing.read?.text ?? ""), after: boardSha(losing.text), text: losing.text } }));
        commit(first, gaining);
        if (losing !== undefined) {
          try {
            commit(losing, losing.temp);
          } catch (error) {
            throw new Error(`${path.basename(first.file)} was written (${change.what}), but ${path.basename(losing.file)} could not be (${reasonOf(error)}), so the card is in both until the next write of this board, which finishes the change as ${ARCHIVE_INTENT} says`, { cause: error });
          }
        }
        return true;
      });
      // A hand save while it was written: start again from the read.
      if (!committed) continue;
      // What follows the write made: each step runs whatever the one before it did, its failure said once the write's bookkeeping is done.
      const failed = runEvery([
        ...(second === undefined ? [] : [() => removeIntent(intent)]),
        // Only once written: a dead writer's temp file of board.md may tell its board.md was not renamed (`stagedFor`).
        () => removeDeadTemps(dir, (base) => OWN_TEMPS.includes(base)),
        // One not ended here stays kept, not shown while its card is on the board, and the next write ends it.
        ...(returned.size === 0 ? [] : [() => keep?.([], { project, ids: returned })]),
        () => written?.(change, adopted.given),
        // Who holds each card, for its brief: the spells end and start as this write changed its lock.
        () => recordHolders(dir, adopted.parsed, named.parsed, new Date().toISOString()),
      ]);
      const wrote = second === undefined ? `${BOARD_FILE} was written` : `${BOARD_FILE} and ${ARCHIVE_FILE} were written`;
      const follows = failed.length === 0 ? undefined : new Error(`${wrote} (${change.what}), but what follows the write failed: ${failed.map(reasonOf).join("; also, ")}`, { cause: failed.length === 1 ? failed[0] : new AggregateError(failed) });
      const also = follows === undefined ? "" : `; also, ${follows.message}`;
      try {
        appendHistory(dir, { at: new Date().toISOString(), by, what: change.what, after: boardSha(change.text) });
      } catch (error) {
        throw new Error(`${BOARD_FILE} was written, but its line in ${BOARD_HISTORY} could not be (${reasonOf(error)}), so the history does not tell this change${also}`, { cause: follows === undefined ? error : new AggregateError([error, follows]) });
      }
      if (follows !== undefined) throw follows;
      return { change, file };
    }
  }, { guards: file, ...(waitMs === undefined ? {} : { waitMs }) });
}

/** The board's lock: in the root, so a write that fails before writing creates no project folder. */
const boardLock = (dir: string): string => path.join(path.dirname(dir), `${path.basename(dir)}.${BOARD_FILE}`);

/**
 * Runs `fn` under the lock changeBoard takes, for a write beside board.md that does not change it (a card's note
 * and facts), on a board that exists: `fn` gets the board's folder and the board as read. Read git and the store
 * before: a lock held longer than 15 s is taken as abandoned.
 */
export function withBoardLock<T>(root: string, project: string, fn: (dir: string, parsed: ParsedBoard) => T, { waitMs }: { waitMs?: number } = {}): T {
  const file = boardFile(root, project);
  const dir = path.dirname(file);
  if (!boardsRootOwn(path.dirname(dir), { adopt: false })) throw new BoardMissing(`${path.dirname(dir)} is not a boards folder yet, so nothing was written`);
  return withLock(boardLock(dir), () => {
    boardFolder(dir);
    const read = readPlain(file, BOARD_WHY);
    if (read === undefined) throw new BoardMissing(`there is no ${BOARD_FILE} for ${project} yet, so nothing was written beside it`);
    return fn(dir, parseBoard(read.text, BOARD_FILE));
  }, { guards: file, ...(waitMs === undefined ? {} : { waitMs }) });
}

/** A write's temp files (`stage`): each removed once the write returns or throws, unless held (`hold`, `commitBoard`), as a crash would leave it. */
type Staging = { stage: (file: string, text: string) => StagedWrite; hold: (temp: StagedWrite) => void };

function staging<T>(run: (staging: Staging) => T): T {
  const staged: StagedWrite[] = [];
  const held = new Set<StagedWrite>();
  try {
    return run({
      stage: (file, text) => {
        const temp = stageAtomic(file, text);
        staged.push(temp);
        return temp;
      },
      hold: (temp) => {
        held.add(temp);
      },
    });
  } finally {
    for (const temp of staged) if (!held.has(temp)) temp.discard();
  }
}

/** One file of a change: its new text, what was read of it (undefined: it did not exist) and why it is refused. */
type FileWrite = { file: string; text: string; read: PlainRead | undefined; why: PlainWhy };
/** The archive as read under the lock: `read` undefined when there is none, which parses as holding no card. */
type ArchiveRead = { read: PlainRead | undefined; parsed: ParsedBoard };
/** The files written through a temp file beside them, whose dead writers' temp files a write removes. */
const OWN_TEMPS: readonly string[] = [BOARD_FILE, BOARD_LAST, ARCHIVE_FILE, ARCHIVE_INTENT, BOARD_IDENTITY];

function readArchive(dir: string): ArchiveRead {
  const read = readPlain(path.join(dir, ARCHIVE_FILE), ARCHIVE_WHY);
  return { read, parsed: parseBoard(read?.text ?? "", ARCHIVE_FILE) };
}

/** board.json: the board's own id (`id`, never its folder's name nor a hash of its path) and every card id it gave (`given`, in the order given). */
export type BoardIdentity = { id: string; given: string[] };
const BOARD_ID = /^[0-9a-f]{16}$/;
// Draws in a row of ids the board gave: past it the board is near the 15.7 million ids there are, a bug rather than bad luck.
const DRAWS_MAX = 1000;

/** board.json as read from `dir`, every field checked (`identityOf`); undefined when there is none yet, which the next write makes. */
function readIdentity(dir: string): { identity: BoardIdentity; read: PlainRead } | undefined {
  const read = readPlain(path.join(dir, BOARD_IDENTITY), IDENTITY_WHY);
  return read === undefined ? undefined : { identity: identityOf(read.text), read };
}

/** A board.json's text read back, every field checked: one that does not read is refused, saying what to do, never replaced. */
export function identityOf(raw: string): BoardIdentity {
  try {
    const f = fields(JSON.parse(raw), BOARD_IDENTITY);
    const extra = Object.keys(f).find((key) => key !== "id" && key !== "given");
    if (extra !== undefined) throw new InputError(`unexpected field ${JSON.stringify(extra)}`);
    const id = text(f.id, "id", 64);
    if (!BOARD_ID.test(id)) throw new InputError(`id: expected 16 lowercase hex characters, got ${JSON.stringify(id)}`);
    if (!Array.isArray(f.given)) throw new InputError("given: expected the list of the card ids the board gave");
    const seen = new Set<string>();
    const given = f.given.map((value: unknown, i) => {
      const card = cardIdOf(value, `given[${i}]`);
      if (seen.has(card)) throw new InputError(`given[${i}]: ${card} is listed twice`);
      seen.add(card);
      return card;
    });
    return { id, given };
  } catch (error) {
    if (!(error instanceof InputError || error instanceof SyntaxError)) throw error;
    throw new InputError(`${BOARD_IDENTITY} does not read as the board's identity (${reasonOf(error)}): it holds the board's id and every card id the board gave, so that none is given twice. Put it right by hand, or move it away: the next write makes it again from the ids on the board and in its archive, and an id given to a card deleted since may then be given again`, { cause: error });
  }
}

const identityText = (identity: BoardIdentity): string => `${JSON.stringify(identity)}\n`;

/** The ids the cards of `parsed` carry, each once. */
export const idsOf = (parsed: ParsedBoard): Set<string> => new Set(parsed.cards.flatMap((c) => (c.card.id === undefined ? [] : [c.card.id])));

/**
 * A drawer of new card ids, at random (`random`: 6 hex characters a call), each one none of `taken` (the ids given, and
 * those on the board) nor of `more` (the archive's, read at the first draw only, so a write that gives none reads no
 * archive), which it joins.
 */
export function drawer(taken: Set<string>, more: () => Iterable<string> = () => [], random: () => string = () => randomBytes(3).toString("hex")): () => string {
  let joined = false;
  return () => {
    if (!joined) for (const id of more()) taken.add(id);
    joined = true;
    for (let n = 0; n < DRAWS_MAX; n++) {
      const id = random();
      if (!CARD_ID.test(id) || taken.has(id)) continue;
      taken.add(id);
      return id;
    }
    throw new Error(`internal error of agent-desk board: ${DRAWS_MAX} card ids drawn in a row were all given before or not ids, so nothing was written; report this bug`);
  };
}

/**
 * board.json after a write: `was` with the ids the write gave (`given`), `was` itself when it gave none; made now
 * (`was` undefined), a new board id and those ids alone. An id already on the board or in its archive that the board
 * did not give (written by hand: on a board older than its ids, an ending such as "#ff0000") stays unlisted: whether
 * it is the card's id or part of its title is the developer's choice (BoardIds.foreign), and the drawer never gives it
 * while a card on the board, or in an archive that reads, carries it.
 */
function nextIdentity(was: BoardIdentity | undefined, given: readonly GivenId[]): BoardIdentity {
  const ids = given.map((g) => g.id);
  if (was !== undefined) return ids.length === 0 ? was : { id: was.id, given: [...was.given, ...ids] };
  return { id: randomBytes(8).toString("hex"), given: ids };
}

/** What a write's history line adds of the ids it gave to cards written by hand without one (`adopted`) and to cards its operation added (`added`): "" when none. */
function idsSaid(adopted: readonly GivenId[], added: readonly GivenId[]): string {
  return [
    ...added.map((c) => `; #${c.id} given to ${JSON.stringify(c.title)}`),
    ...(adopted.length === 0 ? [] : [`; gave an id to each card written without one: ${adopted.map((c) => `#${c.id} ${JSON.stringify(c.title)}`).join(", ")}`]),
  ].join("");
}

/**
 * The ids of the archive's cards, for the drawer to keep off; none when the archive does not read, so it refuses only
 * the writes that need it (an archive, a restore), as before ids.
 */
function archiveIds(archived: () => ArchiveRead): Set<string> {
  try {
    return idsOf(archived().parsed);
  } catch (error) {
    // Intended: its cards come back only through a restore, refused until it reads; an id drawn meanwhile that one of them carries is then a twin, which the developer settles.
    if (error instanceof InputError) return new Set();
    throw error;
  }
}

/** board.last's text read back: one that does not read (changed by hand) is refused, saying what to do. */
function lastBoard(text: string): ParsedBoard {
  try {
    return parseBoard(text, BOARD_LAST);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    throw new InputError(`${BOARD_LAST} does not read as a board (${reasonOf(error)}): the desk writes it as the board's last written text, so move it away, and the next write starts it again`, { cause: error });
  }
}

/**
 * The cards a hand change of board.md took away (`LostCard`), board.md being `read` (undefined: removed) and `board` as
 * parsed: none unless board.md was `changed` outside the writer (`changedOutside`); then each id on board.last that is
 * neither on the board now nor in its archive (`archive`, read only then), as a set, so an id two cards carried is one
 * loss holding both cards' lines.
 */
function lostByHand(project: string, writer: WriterState, changed: boolean, read: { text: string; mtime: Date } | undefined, board: ParsedBoard, archive: () => ParsedBoard): BoardLoss[] {
  const last = writer.last;
  if (last === undefined || !changed) return [];
  const on = idsOf(board);
  const gone = [...idsOf(last.parsed)].filter((id) => !on.has(id));
  if (gone.length === 0) return [];
  const archived = idsOf(archive());
  const at = (read?.mtime ?? new Date()).toISOString();
  return gone.filter((id) => !archived.has(id)).flatMap((id) => {
    const cards = last.parsed.cards.filter((c) => c.card.id === id);
    const [first] = cards;
    return first === undefined ? [] : [{ project, id, title: first.card.title, column: first.column, at, lines: cards.map((c) => cardLines(last.parsed, c)).join("\n"), from: last.sha }];
  });
}

// Reads in a row that each saw a writer change board.last, history.jsonl or board.md before the desk's read gives up until its next state.
const STEADY_TRIES = 5;

/**
 * What the writer left beside the board `file` and board.md, as they all were at one instant (none of the three
 * changed from its read to the end): the desk reads without the board's lock, and a pair a write was changing between
 * its reads would mix two moments. Undefined when writes kept changing them.
 */
function steadyRead(file: string): { writer: WriterState; read: PlainRead | undefined; changed: boolean } | undefined {
  const dir = path.dirname(file);
  const own = [path.join(dir, BOARD_LAST), path.join(dir, BOARD_HISTORY)];
  for (let n = 0; n < STEADY_TRIES; n++) {
    const was = own.map(fileId);
    const writer = lastWrite(dir);
    const read = readPlain(file, BOARD_WHY);
    // Within the instant too: a temp file of board.md goes only as board.md or board.last is renamed.
    const changed = changedOutside(dir, writer, read);
    if (own.every((f, i) => sameFile(was[i], fileId(f))) && sameFile(read?.id, fileId(file))) return { writer, read, changed };
  }
  return undefined;
}

/**
 * What the ids of the board `file` say, board.md as loaded (`loaded`) and its archive as read (`archive`, undefined
 * when it cannot be read): read behind `loadBoard`'s refusals, writing nothing. `found`: the cards a hand edit took
 * away since the last write (`lostByHand`), not yet kept by any write, judged on one instant's files (`steadyRead`):
 * none while a write keeps changing them or once board.md is no longer the text loaded, which the next state reads;
 * `present`: the ids on the board or in its archive.
 */
export function loadIds(file: string, project: string, loaded: LoadedBoard, archive: ParsedBoard | undefined): Omit<BoardIds, "lost"> & { found: BoardLoss[]; present: Set<string> } {
  deskFolder(file);
  const dir = path.dirname(file);
  const identity = readIdentity(dir)?.identity;
  const archived = archive ?? parseBoard("", ARCHIVE_FILE);
  const steady = steadyRead(file);
  const same = steady !== undefined && steady.read?.text === (loaded.exists ? loaded.text : undefined);
  const found = !same ? [] : lostByHand(project, steady.writer, steady.changed, steady.read, loaded.parsed, () => archived);
  const given = new Set(identity?.given ?? []);
  const foreign = identity === undefined ? [] : [...idsOf(loaded.parsed)].filter((id) => !given.has(id));
  return { ...(identity === undefined ? {} : { boardId: identity.id }), twins: twinIds(loaded.parsed), foreign, found, present: new Set([...idsOf(loaded.parsed), ...idsOf(archived)]) };
}

/** The card ids the board `file` gave (board.json), read behind `loadBoard`'s refusals, writing nothing; undefined until a write makes it. */
export function givenIds(file: string): ReadonlySet<string> | undefined {
  deskFolder(file);
  const identity = readIdentity(path.dirname(file))?.identity;
  return identity === undefined ? undefined : new Set(identity.given);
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
 * away is in the first, board.md written as a write writes it (`commitBoard`); found whole, it gets the
 * history line its writer did not reach. Then
 * the note goes. Any other state is a file changed by hand once the change may have begun (a first file put
 * back as it was read while the second is written loses the card), so the card may be in both files or in
 * neither: `cutByHand` keeps the note and the card's lines, and fails this write, saying so. `by`: who writes now.
 */
function finishInterrupted(dir: string, project: string, keep: KeepLosses | undefined, by: BoardActor): void {
  const file = path.join(dir, ARCHIVE_INTENT);
  const noted = readPlain(file, INTENT_WHY, INTENT_MAX_BYTES);
  if (noted === undefined) return;
  const intent = readIntent(noted.text);
  const held = (name: string): PlainRead | undefined => readPlain(path.join(dir, name), name === BOARD_FILE ? BOARD_WHY : ARCHIVE_WHY);
  const first = held(intent.first.file)?.text ?? "";
  const second = boardSha(held(intent.second.file)?.text ?? "");
  if (boardSha(first) === intent.first.after && (second === intent.second.before || second === intent.second.after)) {
    const writer = writerState(dir);
    if (second === intent.second.before) {
      if (intent.second.file === BOARD_FILE) staging(({ stage, hold }) => commitBoard(dir, writer, intent.second.text, stage(path.join(dir, BOARD_FILE), intent.second.text), hold));
      else writeAtomic(path.join(dir, intent.second.file), intent.second.text);
    }
    const board = intent.first.file === BOARD_FILE ? first : intent.second.text;
    if (writer.lastLine?.after !== boardSha(board)) appendHistory(dir, { at: new Date().toISOString(), by: intent.by, what: intent.what, after: boardSha(board) });
  } else {
    const never = boardSha(first) === intent.first.before && second === intent.second.before;
    if (!never) cutByHand(dir, intent, noted.text, held(BOARD_FILE), project, keep, by);
  }
  removeIntent(file);
}

/**
 * A change of both files cut short, then either file changed by hand (`board`: board.md as found): its card may
 * be in both or in neither. The hand edit is recorded as any is, the cards it took off board.md kept for the desk, then
 * the card's lines and the note kept in a mark in outside/ (`cutMarks`, named on the desk until the developer removes
 * it) and named by a history line (`recordOutside`), the note removed so the board stays writable; then this write
 * fails, saying what to do. Its message may reach an AI session through the CLI, so it sends that to the developer.
 * When the hand edit's cards cannot be told or kept, that failure stops the write first, the note kept for the next.
 */
function cutByHand(dir: string, intent: Intent, note: string, board: PlainRead | undefined, project: string, keep: KeepLosses | undefined, by: BoardActor): never {
  const lost = `so ${intent.what} was not finished, and its card may now be in both ${BOARD_FILE} and ${ARCHIVE_FILE} or in neither`;
  let kept = "";
  recordOutside(dir, project, { writer: writerState(dir), read: board, archive: () => readArchive(dir).parsed, keep, by, back: { project, ids: new Set() } }, () => {
    kept = `its lines, then the note, are in ${BOARD_OUTSIDE}/${keepOutside(dir, `${intent.first.cards}\n\n${note}`, outsideName(CUT_PREFIX))}`;
    return `${ARCHIVE_INTENT} was left by a change cut short, then ${BOARD_FILE} or ${ARCHIVE_FILE} was changed outside the board writer, ${lost}; ${kept}`;
  });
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

/** What the writer left: board.last's text, its sha256 and the board it reads as, and the history's last line (`lastLine`). */
type WriterState = { last?: { text: string; sha: string; parsed: ParsedBoard }; lastLine?: LastLine };

/** The writer's state in `dir` before it writes, each of its files refused unless a plain file, and outside/ unless a plain folder. */
function writerState(dir: string): WriterState {
  outsideFolder(dir);
  return lastWrite(dir);
}

/** What the writer left in `dir` (WriterState), each file refused unless a plain file: a read's, which keeps nothing in outside/. */
function lastWrite(dir: string): WriterState {
  const last = readPlain(path.join(dir, BOARD_LAST), OWN_WHY);
  const lastLine = historyTail(path.join(dir, BOARD_HISTORY));
  return { ...(last === undefined ? {} : { last: { text: last.text, sha: boardSha(last.text), parsed: lastBoard(last.text) } }), ...(lastLine === undefined ? {} : { lastLine }) };
}

/**
 * Whether board.md (`read`, undefined when removed) in `dir` was changed outside the writer since the last time the
 * history told it: there is a board.last, and board.md is neither its text nor the history's last `after`, or is that
 * `after` while board.last's text no longer waits in a temp file of board.md (`stagedFor`) and the line is a write's, or
 * an outside line appended beside another board.last (its `last`). Before a write renames board.last, the history's last
 * line tells board.md (`recordOutside`), and board.md's temp file is there until it becomes board.md in one rename, no
 * other temp file holding that text (`commitBoard`): so at every instant a writer leaves, whatever stops it, board.md is
 * board.last's text, or the `after` of an outside line appended beside that board.last, or the `after` of a line with
 * board.last's text staged. Any other board.md is a hand's, a hand putting back the text a write replaced included. An
 * outside line written before lines had `last` tells board.md whatever board.last is, as it did then.
 */
function changedOutside(dir: string, writer: WriterState, read: { text: string } | undefined): boolean {
  if (writer.last === undefined) return false;
  const sha = boardSha(read?.text ?? "");
  if (sha === writer.last.sha) return false;
  const line = writer.lastLine;
  if (sha !== line?.after) return true;
  if (line.outside && (line.last === undefined || line.last === writer.last.sha)) return false;
  return !stagedFor(dir, writer.last.sha);
}

/**
 * Whether a temp file of board.md in `dir` holds the text whose sha256 is `sha` (`tempsHolding`). A write stages
 * board.md's text before it renames board.last, and that temp file becomes board.md in one rename, any other holding
 * that text removed first (`commitBoard`), so one is there exactly while board.md is not yet that text.
 */
const stagedFor = (dir: string, sha: string): boolean => tempsHolding(dir, sha).length > 0;

/** The temp files of board.md in `dir` (plain files of a temp's name, not larger than a board) holding the text whose sha256 is `sha`, as paths. */
function tempsHolding(dir: string, sha: string): string[] {
  return fs.readdirSync(dir).flatMap((name) => {
    if (atomicTempOf(name)?.base !== BOARD_FILE) return [];
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    // Not a temp the writer made (a link, a folder, a file larger than a board): no board's text waits in it.
    if (stat === undefined || !stat.isFile() || stat.size > BOARD_MAX_BYTES) return [];
    const read = readPlain(file, OWN_WHY);
    return read !== undefined && boardSha(read.text) === sha ? [file] : [];
  });
}

const namedLosses = (lost: readonly BoardLoss[]): string => lost.map((c) => `#${c.id} ${JSON.stringify(c.title)}`).join(", ");

/**
 * Writes board.md as `text`, staged in `temp`, and board.last as the same text. First every other temp file of board.md
 * holding `text` goes (a dead writer's, or one a failed write held): once board.md is `text` it would tell a hand putting
 * back the text before as a write between its renames (`changedOutside`). Under the board's lock, no live write stages
 * one. With a board.last, it is written first, board.md's temp file already there: until that temp file is renamed onto
 * board.md, board.md is the text before, which the history's last line tells (`recordOutside`), so neither a reader
 * between the two renames nor a crash there makes a hand change. When board.md's rename fails and it is not `text`,
 * board.last is put back as the writer found it (`writer`); when that fails too, or board.last already was `text` (then
 * not written again, and the temp files removed may have been what told board.md), `temp` is held (`hold`), for the
 * caller to leave it there, as a crash would. Without a board.last (a board the writer never wrote, or whose board.last
 * was moved away) nothing is told from it yet, so board.md goes first, and a crash between the two leaves still none. A
 * failure says what failed, and what was written.
 */
function commitBoard(dir: string, writer: WriterState, text: string, temp: StagedWrite, hold: (temp: StagedWrite) => void): void {
  const last = path.join(dir, BOARD_LAST);
  for (const other of tempsHolding(dir, boardSha(text))) {
    if (other === temp.temp) continue;
    try {
      fs.rmSync(other, { force: true });
    } catch (error) {
      throw new Error(`${path.basename(other)}, a temp file of ${BOARD_FILE} a stopped write left with this write's text, could not be removed (${reasonOf(error)}), so ${BOARD_FILE} was not written: remove that file, then run the command again`, { cause: error });
    }
  }
  const commit = () => temp.commit();
  if (writer.last === undefined) {
    commit();
    try {
      writeAtomic(last, text);
    } catch (error) {
      throw new Error(`${BOARD_FILE} was written, but ${BOARD_LAST} could not be (${reasonOf(error)}), so the history does not tell this change and a hand change of ${BOARD_FILE} is not told until a write makes ${BOARD_LAST}: put right what failed`, { cause: error });
    }
    return;
  }
  const same = writer.last.text === text;
  if (!same) {
    try {
      writeAtomic(last, text);
    } catch (error) {
      throw new Error(`${BOARD_LAST} could not be written (${reasonOf(error)}), so ${BOARD_FILE} was not: run the command again once it can be`, { cause: error });
    }
  }
  try {
    commit();
  } catch (error) {
    if (same) {
      hold(temp);
      throw error;
    }
    try {
      if (boardSha(readPlain(path.join(dir, BOARD_FILE), BOARD_WHY)?.text ?? "") !== boardSha(text)) writeAtomic(last, writer.last.text);
    } catch (back) {
      hold(temp);
      throw new Error(`${reasonOf(error)}; also, ${BOARD_LAST} could not be put back as it was (${reasonOf(back)}), so if ${BOARD_FILE} is changed by hand before the next write, a card this write would have added may be shown on the desk as taken away: answer that it is deleted`, { cause: new AggregateError([error, back]) });
    }
    throw error;
  }
}

/** Who and what make the history's last line tell board.md as read (`recordOutside`), and the losses kept on the way. */
type Found = { writer: WriterState; read: PlainRead | undefined; archive: () => ParsedBoard; keep: KeepLosses | undefined; by: BoardActor; back: BoardBack };

/**
 * Makes the history's last line tell board.md as read (`read`, undefined when removed), before any write of the
 * board: the invariant `changedOutside` rests on. A board.md changed outside the writer (`changedOutside`, `writer` as
 * read under the lock) gets a line `{"outside": true}` naming board.last's sha256 (`last`: the line tells board.md only
 * until a write replaces board.last), board.last copied to outside/ when it is the history's last
 * `after` too (else what board.md held when the hand changed it is not known: a crash between board.last's rename and
 * board.md's), the line naming the cards it took away (`lostByHand`, `archive` read only then). One that is board.last's
 * text while the last line is older or missing (a write whose own line failed or was cut short) gets that write's line,
 * by `by`. Before either line `keep` is given the cards taken away and those `back` (`KeepLosses`): when it throws,
 * or the cards cannot be told, it throws having appended nothing, removing the outside/ copy. `cut`, a change of both
 * files a hand edit cut short (`cutByHand`), says its own line after, with the same `after`, writing what it keeps.
 */
function recordOutside(dir: string, project: string, { writer, read, archive, keep, by, back }: Found, cut?: () => string): void {
  const after = boardSha(read?.text ?? "");
  const outside = (what: string) => appendHistory(dir, { at: new Date().toISOString(), by: { outside: true }, what, after, last: writer.last?.sha ?? boardSha("") });
  const changed = changedOutside(dir, writer, read);
  const lost = lostByHand(project, writer, changed, read, parseBoard(read?.text ?? "", BOARD_FILE), archive);
  const named = namedLosses(lost);
  if (lost.length > 0 && keep === undefined) throw new Error(`internal error of agent-desk board: ${BOARD_FILE} was changed outside the board writer, taking away ${named}, and this write was given nowhere to keep them for the desk, so nothing was written: report this bug with the command that ran`);
  // Named before it is written, so a refused write writes no copy.
  const replaced = changed && writer.last !== undefined && writer.last.sha === writer.lastLine?.after ? { name: outsideName(), text: writer.last.text } : undefined;
  try {
    keep?.(replaced === undefined ? lost : lost.map((loss) => ({ ...loss, kept: replaced.name })), back);
  } catch (error) {
    const what = lost.length === 0 ? `the desk could not keep its notices of the cards hand edits took away from ${BOARD_FILE}` : `${BOARD_FILE} was changed outside the board writer, taking away ${named}, and the desk could not keep them until the developer answers`;
    // It may reach an AI session through the CLI, and the store's reason offers removing its file, which forgets every board's notices.
    throw new Error(`${what} (${reasonOf(error)}), so nothing was written${lost.length === 0 ? "" : `: the desk still shows them from the board's files`}. Only the developer puts this right: an AI session stops here and tells them, removing no file of the desk. Once it is put right, run the command again`, { cause: error });
  }
  if (replaced !== undefined) keepOutside(dir, replaced.text, replaced.name);
  if (changed) {
    const kept = replaced !== undefined ? `the text it replaced is in ${BOARD_OUTSIDE}/${replaced.name}` : `the text it replaced was not kept, as ${BOARD_LAST} was not the last write's`;
    const gone = lost.length === 0 ? "" : `; no longer on it nor in ${ARCHIVE_FILE}, so counted as deleted until the developer answers on the desk: ${named}`;
    outside(`${BOARD_FILE} was ${read === undefined ? "removed" : "changed"} outside the board writer; ${kept}${gone}`);
  } else if (writer.last !== undefined && after === writer.last.sha && writer.lastLine?.after !== after) {
    appendHistory(dir, { at: new Date().toISOString(), by, what: HEALED, after });
  }
  if (cut !== undefined) outside(cut());
}

/** The line a write adds for board.md as the last write left it when the history's last line does not tell it (`recordOutside`). */
export const HEALED = `${BOARD_FILE} as the last write left it, which ${BOARD_HISTORY} did not tell (its line failed, was cut short or is gone)`;

/** A new name for a text outside/ keeps (`keepOutside`): `prefix`, then the time now. */
const outsideName = (prefix: "" | typeof CUT_PREFIX = ""): string => `${prefix}${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}.md`;

/** Keeps `text` in outside/ as `name` (`outsideName`), the oldest texts beyond BOARD_OUTSIDE_KEPT removed (a mark, CUT_PREFIX, never is); that name. */
function keepOutside(dir: string, text: string, name: string): string {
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

/** history.jsonl's last whole line: its `after`, whether it records a change outside the writer (`by.outside`), and then its `last` (HistoryEntry), none on a line older than `last`. */
type LastLine = { after: string; outside: boolean; last?: string };

/** history.jsonl's last whole line (LastLine); undefined when there is none or it does not read as one. */
function historyTail(file: string): LastLine | undefined {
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
    const f = fields(JSON.parse(line), BOARD_HISTORY);
    const by = fields(f.by, "by");
    const outside = by.outside === true;
    const last = outside && isSha256(f.last) ? f.last : undefined;
    // A `last` on a write's line, or not a sha256: a line edited by hand, as below.
    if (!isSha256(f.after) || (f.last !== undefined && last === undefined)) return undefined;
    return { after: f.after, outside, ...(last === undefined ? {} : { last }) };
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
const IDENTITY_FILE = `the desk writes it as a plain file: it holds the board's id and every card id the board gave, so put the file it points to in its place`;
const IDENTITY_WHY: PlainWhy = { link: IDENTITY_FILE, notFile: IDENTITY_FILE, tooBig: "the board's identity may hold, as a board may" };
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
  const kind = notAFolder(dir);
  if (kind === "a symbolic link") throw new InputError(`${dir} is a symbolic link; a board's folder is a plain folder, so nothing was read or written: remove the link, and the next write makes the folder`);
  if (kind !== undefined) throw new InputError(`${dir} is not a folder, so it is not a board's folder and nothing was read or written: move it out of the boards root, or point AGENT_DESK_BOARDS at the boards root`);
  const git = path.join(dir, ".git");
  if (fs.lstatSync(git, { throwIfNoEntry: false }) !== undefined) throw new InputError(`${dir} has a .git, but a board keeps its history in ${BOARD_HISTORY}, never in git, so nothing was read or written: remove ${git}`);
}
