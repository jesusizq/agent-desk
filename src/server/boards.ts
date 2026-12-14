// The project boards (docs/board.md) in the desk's state: only read, never written, and no git run.
// Read whole at every state, so any change is seen at the next; an unchanged outcome keeps its object.
import * as fs from "node:fs";
import { boardView, heldToday } from "../board/board.ts";
import { lockHolders } from "../core/continued.ts";
import { BOARDS_ROOT_MARK, boardFile, boardLabel, boardsRoot, isBoardProject, loadBoard } from "../board/file.ts";
import type { DeskBoard, Session } from "../core/model.ts";
import { reasonOf } from "../store/error-log.ts";
import { isCode } from "../store/fsx.ts";

/** What a read of a board came to: what decides its `DeskBoard`, which is the same object while this is the same. */
type Outcome = { kind: "unreadable"; why: string } | { kind: "absent" } | { kind: "read"; text: string; mtimeMs: number };
type Shown = { outcome: Outcome; board: DeskBoard };
/** The last board shown for each file, kept while it is in the state. */
const shown = new Map<string, Shown>();

/**
 * Every board under the boards root and the board of each project the sessions work in, one per project,
 * sorted by name, each lock naming the session that holds it today (heldToday); what cannot be read goes to
 * `problems` too.
 */
export function deskBoards(sessions: readonly Session[], problems: string[]): DeskBoard[] {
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
    const read = readDeskBoard(project, file);
    if (read.outcome.kind === "unreadable") problems.push(`${boardLabel(project, file)}: ${read.outcome.why}`);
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
function listedProjects(root: string, problems: string[]): string[] {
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

function readDeskBoard(project: string, file: string): Shown {
  try {
    const loaded = loadBoard(file, project);
    const view = boardView(project, loaded.exists, loaded.parsed.board);
    if (!loaded.exists) return { outcome: { kind: "absent" }, board: { ...view, exists: false } };
    return { outcome: { kind: "read", text: loaded.text, mtimeMs: loaded.mtime.getTime() }, board: { ...view, exists: true, updatedAt: loaded.mtime.toISOString() } };
  } catch (error) {
    // Shown, not thrown: one unreadable board must not take the desk's state down with it.
    const why = reasonOf(error);
    return { outcome: { kind: "unreadable", why }, board: { project, unreadable: why } };
  }
}

function sameOutcome(a: Outcome, b: Outcome): boolean {
  switch (a.kind) {
    case "unreadable":
      return b.kind === "unreadable" && a.why === b.why;
    case "absent":
      return b.kind === "absent";
    case "read":
      return b.kind === "read" && a.text === b.text && a.mtimeMs === b.mtimeMs;
  }
}
