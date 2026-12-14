// Which of the projects the developer closed are closed now: the rule that brings one back by itself.
import { sessionFinished } from "./proc.ts";
import type { ClosedProject, DeskBoard, Session } from "./protocol.ts";

type ProjectSession = Pick<Session, "project" | "startedAt" | "endedAt" | "state" | "process">;

/**
 * Of `closings` (the projects the developer closed, and when), those still closed, latest first: no session
 * of that name runs, none started or ended after it was closed, and its board was not written after it (its
 * file's time: no board, or one that cannot be read, was not written). `running`: whether a session runs now.
 */
export function closedNow(
  closings: readonly ClosedProject[],
  sessions: readonly ProjectSession[],
  boards: readonly DeskBoard[],
  running: (s: ProjectSession) => boolean = (s) => !sessionFinished(s),
): ClosedProject[] {
  return closings
    .filter(({ name, closedAt }) => {
      const at = Date.parse(closedAt);
      const board = boards.find((b) => b.project === name);
      if (board !== undefined && "columns" in board && board.exists && Date.parse(board.updatedAt) > at) return false;
      return !sessions.some((s) => s.project.name === name && (running(s) || Date.parse(s.startedAt) > at || (s.endedAt !== undefined && Date.parse(s.endedAt) > at)));
    })
    .sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt) || a.name.localeCompare(b.name));
}
