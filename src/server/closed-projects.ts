// Closing and reopening a project on the desk: the developer's own action on the page, never a session's.
import { InputError } from "../core/check.ts";
import { closedNow } from "../core/closed.ts";
import { sessionFinished } from "../core/proc.ts";
import type { ClosedProject, Session } from "../core/protocol.ts";
import { MissingError, type Store } from "../store/store.ts";
import { inToReview, projectsOf } from "../web/review-rules.js";
import { deskBoards } from "./boards.ts";

/** A project that cannot be closed now: a session of it runs, which would open it again at once. */
export class ProjectRunning extends InputError {
  override name = "ProjectRunning";
}

/**
 * Closes project `name` from now: it leaves the desk until a session runs in it, its board is written or
 * the developer reopens it. One closed already stays as it is. Refused while a session of it runs
 * (ProjectRunning), and for a name the desk does not have (MissingError): one no session, no board and no
 * open review carries (`projectsOf`, as the page lists them).
 */
export function closeProject(store: Store, name: string): void {
  changeInForce(store, (closed, at, { sessions, boards, reviews }) => {
    if (closed.some((p) => p.name === name)) return closed;
    const running = sessions.filter((s) => s.project.name === name && !sessionFinished(s)).length;
    if (running > 0) throw new ProjectRunning(`project ${JSON.stringify(name)} stays open: ${running === 1 ? "1 session of it is" : `${running} sessions of it are`} running; close it once none runs`);
    if (!projectsOf(sessions, boards, reviews().filter(inToReview)).has(name)) throw new MissingError(`no project ${JSON.stringify(name)} on the desk: no session, no board and no open review has that name`);
    return [{ name, closedAt: at }, ...closed];
  });
}

/** Reopens project `name`: it is on the desk again. One that is not closed stays as it is. */
export function reopenProject(store: Store, name: string): void {
  changeInForce(store, (closed) => closed.filter((p) => p.name !== name));
}

/**
 * The projects closed now by the `sessions` just read, nothing written. The boards are read only while a
 * project is kept as closed.
 */
export function closedProjectsNow(store: Store, sessions: Session[], problems: string[]): ClosedProject[] {
  const kept = store.closedProjects(problems);
  return kept.length === 0 ? kept : closedNow(kept, sessions, deskBoards(sessions, problems, store.boardLosses(problems)));
}

/**
 * Records each reopening, as the desk's timer asks: a closing out of force (`closedNow`) leaves the file, so
 * its project stays open until the developer closes it again, whatever becomes of the session or the board
 * that brought it back. Nothing is written while every closing kept is in force.
 */
export function recordReopened(store: Store): void {
  // An unreadable file is named on the page (deskState), and reads here as no closing or no session.
  const kept = store.closedProjects([]);
  if (kept.length > 0 && closedProjectsNow(store, store.listSessions([]), []).length < kept.length) changeInForce(store, (inForce) => inForce);
}

/**
 * Replaces the closings kept with what `change` makes of those still in force (`closedNow`, the latest
 * first), judged under the file's lock by what stands then: the one place a closing out of force leaves the
 * file, with every write of it.
 */
function changeInForce(store: Store, change: (closed: ClosedProject[], at: string, now: ReturnType<typeof standing>) => ClosedProject[]): ClosedProject[] {
  return store.changeClosedProjects((kept, at) => {
    const now = standing(store);
    return change(closedNow(kept, now.sessions, now.boards), at, now);
  });
}

/** The sessions and the boards a closing is judged by, as the state reads them, and the reviews when asked. */
function standing(store: Store) {
  // What cannot be read is named on the page at every state (deskState): not said again at each click.
  const problems: string[] = [];
  const sessions = store.listSessions(problems);
  return { sessions, boards: deskBoards(sessions, problems, store.boardLosses(problems)), reviews: () => store.listReviews(problems) };
}
