// The projects' colours on the desk's side: the server gives each board without one its own (src/board/color.ts) when it
// starts and as boards appear, never while it answers a request, and the state carries those kept.
import { colorsStanding, giveColors, loadColor } from "../board/color.ts";
import { boardFile, boardsRoot } from "../board/file.ts";
import type { DeskBoard, Session } from "../core/protocol.ts";
import { reasonOf } from "../store/error-log.ts";
import type { Store } from "../store/store.ts";
import { color, paletteFrom } from "../web/color-rules.js";
import { listedProjects } from "./boards.ts";

/** The colour kept for each of `boards`, by project; one that cannot be read goes to `problems`, and the page shows its name's. */
export function keptColors(boards: readonly DeskBoard[], problems: string[]): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const board of boards) {
    const unreadable = "unreadable" in board;
    if (!unreadable && !board.exists) continue;
    try {
      const kept = loadColor(boardFile(boardsRoot(), board.project));
      if (kept !== undefined) colors[board.project] = kept;
    } catch (error) {
      // A board that does not read is already a problem, mostly for the same refused folder: not said twice.
      if (!unreadable) problems.push(`colour of ${board.project}'s board: ${reasonOf(error)}`);
    }
  }
  return colors;
}

/**
 * The colours the desk showed while no board kept one: the palette's, a different one each while it lasted, by the age
 * of each project's first session; then those of the `projects` with no session, by name. Oldest project first.
 */
export function colorsBefore(sessions: readonly Session[], projects: readonly string[]): Map<string, string> {
  const colors = new Map<string, string>();
  for (const { project } of [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    if (colors.has(project.name)) continue;
    const shown = new Set(colors.values());
    colors.set(project.name, paletteFrom(project.name).find((hex) => !shown.has(hex)) ?? color(project.name));
  }
  for (const project of projects) if (!colors.has(project)) colors.set(project, color(project));
  return colors;
}

/**
 * The server's pass giving each board without a colour its own. The boards it finds at its first one while none keeps a
 * colour had been shown with others' (colorsBefore): they stay as they were where they can, also when a later pass gives them theirs.
 */
export function colorGiver(store: Store, random?: () => number): () => void {
  let before: ReadonlyMap<string, string> | undefined;
  return () => {
    const root = boardsRoot();
    // What cannot be listed or read is named on the page at every state (deskState): not said again here.
    const projects = listedProjects(root, []);
    before ??= colorsStanding(root, projects).kept.length === 0 ? colorsBefore(store.listSessions([]), projects) : new Map();
    giveColors(root, projects, before, random);
  };
}
