// The project boards (docs/board.md) in the desk's state: only read, never written, and no git run.
// Read whole at every state, so any change is seen at the next; an unchanged outcome keeps its object.
import * as fs from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { boardView, cardSha, heldToday, type ParsedBoard } from "../board/board.ts";
import { lockHolders } from "../core/continued.ts";
import { archiveFile, BoardMissing, BOARDS_ROOT_MARK, boardFile, boardLabel, boardsRoot, cutMarks, isBoardProject, loadArchive, loadBoard, loadIds } from "../board/file.ts";
import { type BoardLosses, shownLosses } from "../board/losses.ts";
import { type Holder, loadFacts, loadNote, noteStamps, type NoteWork } from "../board/card-folder.ts";
import type { Note } from "../board/note.ts";
import type { ArchivedCard, BoardArchive, BoardIdsRead, BoardLoss, BoardNotesRead, DeskBoard, Session } from "../core/model.ts";
import type { LoadedBoard } from "../board/file.ts";
import { reasonOf } from "../store/error-log.ts";
import { isCode } from "../store/fsx.ts";

/** What a read of a board came to: what decides its `DeskBoard`, which is the same object while this is the same. */
type Outcome = { kind: "unreadable"; why: string } | { kind: "absent" } | { kind: "read"; text: string; mtimeMs: number; archive: BoardArchive; ids: BoardIdsRead; notes: BoardNotesRead };
type Shown = { outcome: Outcome; board: DeskBoard };
/** The last board shown for each file, kept while it is in the state. */
const shown = new Map<string, Shown>();

/**
 * Every board under the boards root and the board of each project the sessions work in, one per project,
 * sorted by name, each lock naming the session that holds it today (heldToday); what cannot be read goes to
 * `problems` too, and each change a hand edit cut short (`cutProblems`). `losses`: the cards hand edits took off
 * the boards as the store keeps them (Store.boardLosses), shown with those taken since each board's last write.
 */
export function deskBoards(sessions: readonly Session[], problems: string[], losses: BoardLosses): DeskBoard[] {
  const named = sessions.map((s) => s.project.name).filter(isBoardProject);
  let root: string;
  try {
    root = boardsRoot();
  } catch (error) {
    const why = reasonOf(error);
    const projects = [...new Set(named)].sort();
    if (projects.length > 0) problems.push(`project boards: ${why}`);
    return projects.map((project) => ({ project, unreadable: why }));
  }
  const projects = [...new Set([...named, ...listedProjects(root, problems)])].sort();
  const files = new Set<string>();
  const boards = projects.map((project) => {
    const file = boardFile(root, project);
    files.add(file);
    const read = readDeskBoard(project, file, losses);
    if (read.outcome.kind === "unreadable") problems.push(`${boardLabel(project, file)}: ${read.outcome.why}`);
    if (read.outcome.kind === "read" && "archiveUnreadable" in read.outcome.archive) problems.push(`archive of ${project} (${archiveFile(file)}): ${read.outcome.archive.archiveUnreadable}`);
    if (read.outcome.kind === "read" && "idsUnreadable" in read.outcome.ids) problems.push(`card ids of ${project}'s board (${file}): ${read.outcome.ids.idsUnreadable}`);
    if (read.outcome.kind === "read" && "notesUnreadable" in read.outcome.notes) problems.push(`cards' notes of ${project}'s board (${file}): ${read.outcome.notes.notesUnreadable}`);
    problems.push(...cutProblems(project, file, read.outcome.kind === "unreadable"));
    const last = shown.get(file);
    if (last !== undefined && sameOutcome(last.outcome, read.outcome)) return last.board;
    shown.set(file, read);
    return read.board;
  });
  for (const file of shown.keys()) if (!files.has(file)) shown.delete(file);
  const holder = lockHolders(sessions);
  return boards.map((board) => ("columns" in board ? heldToday(board, holder) : board));
}

/**
 * The project folders under a boards root the desk made (its mark there): a root it would refuse lists
 * nothing, and its sessions' boards say why. Files beside the folders (their locks) are no boards; a link
 * is listed, for its read to refuse it visibly.
 */
export function listedProjects(root: string, problems: string[]): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    // No root yet, or not a folder: no board to list, and a session's board says why when it cannot be read.
    if (isCode(error, "ENOENT") || isCode(error, "ENOTDIR")) return [];
    problems.push(`project boards: cannot list ${root}: ${reasonOf(error)}`);
    return [];
  }
  if (!entries.some((e) => e.name === BOARDS_ROOT_MARK)) return [];
  return entries.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && isBoardProject(e.name)).map((e) => e.name);
}

function readDeskBoard(project: string, file: string, losses: BoardLosses): Shown {
  try {
    const loaded = loadBoard(file, project);
    const view = boardView(project, loaded.exists, loaded.parsed.board);
    if (!loaded.exists) return { outcome: { kind: "absent" }, board: { ...view, exists: false } };
    const { archive, parsed } = readArchived(file);
    const ids = readIds(file, project, loaded, parsed, losses);
    const notes = readNoteStamps(file, loaded.parsed);
    return { outcome: { kind: "read", text: loaded.text, mtimeMs: loaded.mtime.getTime(), archive, ids, notes }, board: { ...view, exists: true, updatedAt: loaded.mtime.toISOString(), ...archive, ...ids, ...notes } };
  } catch (error) {
    // Shown, not thrown: one unreadable board must not take the desk's state down with it.
    const why = reasonOf(error);
    return { outcome: { kind: "unreadable", why }, board: { project, unreadable: why } };
  }
}

/**
 * What the ids of the board `file` say (`loadIds`), with the losses the store keeps shown with those found now
 * (`shownLosses`); or why they could not be read, its cards shown all the same.
 */
function readIds(file: string, project: string, loaded: LoadedBoard, archive: ParsedBoard | undefined, losses: BoardLosses): BoardIdsRead {
  try {
    const { found, present, ...said } = loadIds(file, project, loaded, archive);
    return { ...said, lost: shownLosses(losses, project, found, present).map(({ id, title, column, at }) => ({ id, title, column, at })) };
  } catch (error) {
    // Shown, not thrown: ids that cannot be read must not hide the board's cards, as an unreadable archive does not.
    return { idsUnreadable: reasonOf(error) };
  }
}

/** When each card's note on the board `file` was last written (noteStamps), so the page reads a note again once written; or why not. */
function readNoteStamps(file: string, parsed: ParsedBoard): BoardNotesRead {
  try {
    return { notes: noteStamps(path.dirname(file), parsed.cards.flatMap((c) => (c.card.id === undefined ? [] : [c.card.id]))) };
  } catch (error) {
    // Shown, not thrown: a card's folder refused must not hide the board's cards, as unreadable ids do not.
    return { notesUnreadable: reasonOf(error) };
  }
}

/** How many cards the archive beside the board `file` holds, read whole as the board is, and the archive as read (undefined when it cannot be). */
function readArchived(file: string): { archive: BoardArchive; parsed: ParsedBoard | undefined } {
  try {
    const parsed = loadArchive(file);
    return { archive: { archived: parsed.cards.length }, parsed };
  } catch (error) {
    // Shown, not thrown: an archive that cannot be read must not hide its board, nor count as empty.
    return { archive: { archiveUnreadable: reasonOf(error) }, parsed: undefined };
  }
}

/**
 * One problem for each mark a change of both files cut short by a hand edit left beside the board `file`
 * (`cutMarks`), there until the developer removes it; or why the marks cannot be listed.
 */
function cutProblems(project: string, file: string, boardUnreadable: boolean): string[] {
  const board = boardLabel(project, file);
  try {
    return cutMarks(file).map((mark) => `${board}: a card going to its archive (${archiveFile(file)}) or back was cut short, then one of the two files was changed by hand, so the card may be in both or in neither (the board's history says which change); its lines, then the change's note, are in ${mark}: leave the card in one of the two files, from those lines if it is in neither, then remove ${mark}`);
  } catch (error) {
    // A board that does not read is already a problem, mostly for the same refused folder: not said twice.
    if (boardUnreadable) return [];
    // Shown, not thrown: marks that cannot be listed must not hide the board.
    return [`${board}: cannot list the marks of changes cut short beside it: ${reasonOf(error)}`];
  }
}

/**
 * The losses of `project`'s cards as the desk's state shows them (`readIds`), each waiting for the developer's answer:
 * kept by the store (`losses`), or found since the board's last write. BoardMissing without a board; ids that cannot
 * be read throw, saying why.
 */
export function projectLosses(project: string, losses: BoardLosses): BoardLoss[] {
  const file = boardFile(boardsRoot(), project);
  const loaded = loadBoard(file, project);
  if (!loaded.exists) throw new BoardMissing(`there is no board of ${project}, and so no card lost from it`);
  const { found, present } = loadIds(file, project, loaded, readArchived(file).parsed);
  return shownLosses(losses, project, found, present);
}

/** A card's note as the page reads it: the note (null: none yet), the work since it when measured for it, and its holding spells. */
export type CardNoteRead = { project: string; id: string; note: Note | null; since: NoteWork | null; holders: Holder[] };

/**
 * The note and facts of card `cardId` of `project`'s board, read behind the guards of a board's read and writing
 * nothing; the id refused unless a card id (cardFolder), BoardMissing without a board.
 */
export function cardNoteOf(project: string, cardId: string): CardNoteRead {
  const file = boardFile(boardsRoot(), project);
  if (!loadBoard(file, project).exists) throw new BoardMissing(`there is no board of ${project}, and so no card's note`);
  const dir = path.dirname(file);
  const facts = loadFacts(dir, cardId);
  const note = loadNote(dir, cardId);
  return { project, id: cardId, note: note ?? null, since: note !== undefined && facts.since?.of === note.at ? facts.since : null, holders: facts.holders };
}

/** The note of `project` (true of all its tasks), read as a card's is; null when none was written. */
export function projectNoteOf(project: string): { project: string; note: Note | null } {
  const file = boardFile(boardsRoot(), project);
  if (!loadBoard(file, project).exists) throw new BoardMissing(`there is no board of ${project}, and so no project note`);
  return { project, note: loadNote(path.dirname(file), undefined) ?? null };
}

/**
 * The cards of the archive of `project`'s board, in the archive's order, read behind the guards of a board's
 * read and writing nothing; BoardMissing when the project has no board, and so no archive the desk shows.
 */
export function archivedCards(project: string): ArchivedCard[] {
  const file = boardFile(boardsRoot(), project);
  if (!loadBoard(file, project).exists) throw new BoardMissing(`there is no board of ${project}, and so no archive of it`);
  const archive = loadArchive(file);
  return archive.cards.map((c, at) => {
    const { lock: _nobodyHolds, ...card } = c.card;
    return { ...card, at, sha: cardSha(archive, c) };
  });
}

function sameOutcome(a: Outcome, b: Outcome): boolean {
  switch (a.kind) {
    case "unreadable":
      return b.kind === "unreadable" && a.why === b.why;
    case "absent":
      return b.kind === "absent";
    case "read":
      return b.kind === "read" && a.text === b.text && a.mtimeMs === b.mtimeMs && isDeepStrictEqual(a.archive, b.archive) && isDeepStrictEqual(a.ids, b.ids) && isDeepStrictEqual(a.notes, b.notes);
  }
}
