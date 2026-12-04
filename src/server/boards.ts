// The project boards (docs/board.md) in the desk's state: only read, never written, and no git run.
// Read whole at every state, so any change is seen at the next; an unchanged outcome keeps its object.
import { boardView } from "../board/board.ts";
import { boardFile, boardLabel, boardsRoot, isBoardProject, loadBoard } from "../board/file.ts";
import type { DeskBoard, Session } from "../core/model.ts";
import { reasonOf } from "../store/error-log.ts";

/** What a read of a board came to: what decides its `DeskBoard`, which is the same object while this is the same. */
type Outcome = { kind: "unreadable"; why: string } | { kind: "absent" } | { kind: "read"; text: string; mtimeMs: number };
type Shown = { outcome: Outcome; board: DeskBoard };
/** The last board shown for each file, kept while its sessions are on the desk. */
const shown = new Map<string, Shown>();

/** The board of each project the sessions work in, sorted by name; what cannot be read goes to `problems` too. */
export function deskBoards(sessions: readonly Session[], problems: string[]): DeskBoard[] {
  const projects = [...new Set(sessions.map((s) => s.project.name))].filter(isBoardProject).sort();
  if (projects.length === 0) return [];
  let root: string;
  try {
    root = boardsRoot();
  } catch (error) {
    const why = reasonOf(error);
    problems.push(`project boards: ${why}`);
    return projects.map((project) => ({ project, unreadable: why }));
  }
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
  return boards;
}

function readDeskBoard(project: string, file: string): Shown {
  try {
    const loaded = loadBoard(file, project, { git: false });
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
