// The desk's HTTP server: the page, a read-only view of the store, and the few actions the page takes.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as path from "node:path";
import { gzipSync } from "node:zlib";
import { compact, fields, InputError, int, list, oneOf, optional, text } from "../core/check.ts";
import { type PaneOwner, pasteIntoPane, sendTmuxAction, TMUX_ACTIONS, type TmuxAction } from "../core/tmux.ts";
import { type InputLine, inputLine, type Screen, type TypeIn, untypable } from "../core/typing.ts";
import { ID_PATTERN, id, sendId } from "../core/ids.ts";
import { closedNow } from "../core/closed.ts";
import { planForecasts } from "../core/limits.ts";
import { sessionBranches } from "../core/branches.ts";
import { archivedCards, cardNoteOf, deskBoards, projectNoteOf } from "./boards.ts";
import { closedProjectsNow, closeProject, ProjectRunning, recordReopened, reopenProject } from "./closed-projects.ts";
import { type Agent, type BranchRow, COMPACT_INSTRUCTIONS_MAX, DICTATION_PROMPT_MAX, type DeskBoard, type DeskCommand, type DeskHistory, type DeskState, type DiskWarning, imageIds, type LiveState, type ProjectScan, projectName, type Question, readSavedReplies, reviewNote, type Session, type SessionBranches, type TypedInput } from "../core/model.ts";
import { heldWarnings, type HeldWarnings, MACHINE, type MachineSources, machineWarnings } from "../core/machine.ts";
import { agentsAtLoadGate } from "../project/busy.ts";
import { OPTIONS_TEXT_MAX, optionsText } from "../core/options.ts";
import { liveServices } from "../core/ports.ts";
import { endProcess, isAlive, liveSessions, sessionFinished } from "../core/proc.ts";
import { stoppedAt } from "../web/board-status.js";
import { DICTATION_BODY_MAX, DICTATION_SECONDS_MAX, DictationError, NO_SPEECH, NOT_INSTALLED, ON_DEMAND, readDictation, readWav, type SpeechEngine } from "./dictation.ts";
import { NO_PIN, Push, subscription } from "./push.ts";
import { whisperEngine, whisperHome } from "./whisper.ts";
import { describeError, reasonOf, RecurringFailure } from "../store/error-log.ts";
import { isCode, LockBusy } from "../store/fsx.ts";
import { BoardChanged, BoardLineError, CardIdTwice, CardLocked, heldBy, LineRefused, TitleTaken, UnknownName } from "../board/board.ts";
import { BoardMissing, isBoardProject } from "../board/file.ts";
import { type BoardEditKind, BoardMoves, BoardWritten, isBoardEdit, removeProjectNoteLine } from "./board-moves.ts";
import { BOARD_TEXT_BODY_LIMIT, boardFileOf, reviewOf } from "./board-file.ts";
import { agentProcess, aliveOnce, shownUnder } from "../web/agent-rules.js";
import { IMAGE_MAX_BYTES, IMAGE_TYPES } from "../web/image-rules.js";
import { SEEN_IDS_MAX, SHELL_LINE_MAX } from "../web/input-rules.js";
import { LOCKED_HEADER, UNLOCK_ENDS_HEADER } from "../web/headers.js";
import { pushedKeys, REVIEW_ROUND_HEADER, reviewDocument, reviewHeaders } from "../web/review-rules.js";
import { AlreadyDelivered, AlreadySent, type ArchiveLimits, type Clock, type DeskSend, HeldElsewhere, heldOf, MissingError, readReviewChange, ReviewClosed, StaleReplies, StaleReview, type Store, Undeliverable } from "../store/store.ts";
import { colorGiver, keptColors } from "./project-colors.ts";
import { type FeedOptions, StateFeed } from "./feed.ts";
import { adaptersIn, NO_START, type SessionStarter, sessionStarter } from "./start.ts";
import { PAGE_ERRORS_BODY_LIMIT, PageErrors, readPageErrors } from "./page-errors.ts";
import { PinRefused, RemoteUnlock } from "./remote-unlock.ts";
import { type Access, deskOrigin, IMAGE_HEADERS, originAllowed, reachOf, remoteFromEnv, send, sendJson, writeAllowed } from "./security.ts";

const WEB_DIR = path.join(import.meta.dirname, "..", "web");
const STATIC: Record<string, string> = {
  "/app.js": "text/javascript; charset=utf-8",
  "/boot.js": "text/javascript; charset=utf-8",
  "/agents.js": "text/javascript; charset=utf-8",
  "/alerts.js": "text/javascript; charset=utf-8",
  "/answer.js": "text/javascript; charset=utf-8",
  "/answer-parts.js": "text/javascript; charset=utf-8",
  "/images.js": "text/javascript; charset=utf-8",
  "/image-rules.js": "text/javascript; charset=utf-8",
  "/input-rules.js": "text/javascript; charset=utf-8",
  "/mark-rules.js": "text/javascript; charset=utf-8",
  "/runs.js": "text/javascript; charset=utf-8",
  "/error-rules.js": "text/javascript; charset=utf-8",
  "/errors.js": "text/javascript; charset=utf-8",
  "/headers.js": "text/javascript; charset=utf-8",
  "/closed.js": "text/javascript; charset=utf-8",
  "/control.js": "text/javascript; charset=utf-8",
  "/conversation.js": "text/javascript; charset=utf-8",
  "/sent.js": "text/javascript; charset=utf-8",
  "/find.js": "text/javascript; charset=utf-8",
  "/follow.js": "text/javascript; charset=utf-8",
  "/format.js": "text/javascript; charset=utf-8",
  "/header.js": "text/javascript; charset=utf-8",
  "/layout.js": "text/javascript; charset=utf-8",
  "/live.js": "text/javascript; charset=utf-8",
  "/notice.js": "text/javascript; charset=utf-8",
  "/pieces.js": "text/javascript; charset=utf-8",
  "/projects.js": "text/javascript; charset=utf-8",
  "/replies.js": "text/javascript; charset=utf-8",
  "/push.js": "text/javascript; charset=utf-8",
  "/result.js": "text/javascript; charset=utf-8",
  "/review.js": "text/javascript; charset=utf-8",
  "/review-rules.js": "text/javascript; charset=utf-8",
  "/review-ops.js": "text/javascript; charset=utf-8",
  "/server.js": "text/javascript; charset=utf-8",
  "/window.js": "text/javascript; charset=utf-8",
  "/chat.js": "text/javascript; charset=utf-8",
  "/drafts.js": "text/javascript; charset=utf-8",
  "/draft-store.js": "text/javascript; charset=utf-8",
  "/unsent.js": "text/javascript; charset=utf-8",
  "/seen.js": "text/javascript; charset=utf-8",
  "/status.js": "text/javascript; charset=utf-8",
  "/board-status.js": "text/javascript; charset=utf-8",
  "/projects-tab.js": "text/javascript; charset=utf-8",
  "/cards.js": "text/javascript; charset=utf-8",
  "/card-edits.js": "text/javascript; charset=utf-8",
  "/card-part.js": "text/javascript; charset=utf-8",
  "/notes.js": "text/javascript; charset=utf-8",
  "/color-rules.js": "text/javascript; charset=utf-8",
  "/note-rules.js": "text/javascript; charset=utf-8",
  "/edits.js": "text/javascript; charset=utf-8",
  "/adds.js": "text/javascript; charset=utf-8",
  "/deletes.js": "text/javascript; charset=utf-8",
  "/start.js": "text/javascript; charset=utf-8",
  "/archive.js": "text/javascript; charset=utf-8",
  "/board-file.js": "text/javascript; charset=utf-8",
  "/hand-changes.js": "text/javascript; charset=utf-8",
  "/moves.js": "text/javascript; charset=utf-8",
  "/move-waits.js": "text/javascript; charset=utf-8",
  "/board-rules.js": "text/javascript; charset=utf-8",
  "/agent-rules.js": "text/javascript; charset=utf-8",
  "/move-menu.js": "text/javascript; charset=utf-8",
  "/drag.js": "text/javascript; charset=utf-8",
  "/services.js": "text/javascript; charset=utf-8",
  "/state.js": "text/javascript; charset=utf-8",
  "/suggest.js": "text/javascript; charset=utf-8",
  "/swipe.js": "text/javascript; charset=utf-8",
  "/switcher.js": "text/javascript; charset=utf-8",
  "/zoom.js": "text/javascript; charset=utf-8",
  "/dictate.js": "text/javascript; charset=utf-8",
  "/dictate-worklet.js": "text/javascript; charset=utf-8",
  "/wave.js": "text/javascript; charset=utf-8",
  "/dom.js": "text/javascript; charset=utf-8",
  "/device.js": "text/javascript; charset=utf-8",
  "/motion.js": "text/javascript; charset=utf-8",
  "/theme.js": "text/javascript; charset=utf-8",
  "/text.js": "text/javascript; charset=utf-8",
  "/review-shim.js": "text/javascript; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
  "/favicon.svg": "image/svg+xml",
  "/unlock.js": "text/javascript; charset=utf-8",
  "/sw.js": "text/javascript; charset=utf-8",
  "/saved.js": "text/javascript; charset=utf-8",
  "/manifest.webmanifest": "application/manifest+json",
  "/apple-touch-icon.png": "image/png",
  "/icon-192.png": "image/png",
  "/icon-512.png": "image/png",
  "/icon-maskable-512.png": "image/png",
};
const BODY_LIMIT = 64 * 1024;
/** A request body past its limit: refused like any bad input (400), save where its route says what to do instead. */
class BodyTooLarge extends InputError {}
/** A review's saved state (2 MB) with the text its page copies (200 KB), as JSON; the store checks the real limits. */
const REVIEW_BODY_LIMIT = 5 * 1024 * 1024;
/** A request marking results seen: at most SEEN_IDS_MAX ids, each up to 128 characters, as JSON. */
export const SEEN_BODY_LIMIT = SEEN_IDS_MAX * 132 + 64;
/**
 * What a device may load before it is unlocked: the PIN page's assets, and the service worker with the modules
 * it imports, which Chrome fetches without the unlock cookie (Safari too, its imports). Code, never data.
 */
const UNLOCK_ASSETS = new Set(["/sw.js", "/saved.js", "/headers.js", "/error-rules.js", "/review-rules.js", "/review-ops.js", "/unlock.js", "/dom.js", "/device.js", "/input-rules.js", "/mark-rules.js", "/runs.js", "/text.js", "/theme.js", "/style.css", "/favicon.svg", "/manifest.webmanifest", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"]);
/** Marks what a locked device gets: the device never keeps the PIN page as the desk, and drops the desk it kept (sw.js). */
const LOCKED = { [LOCKED_HEADER]: "1" };
const YEAR_S = 31_536_000;
const LOW_DISK_RATIO = 0.1;
const DISK_STEP_BYTES = 1e8;
const REFUSED_PAGE = "This device is not allowed on this desk: it accepts only its owner's Tailscale account. Sign in to Tailscale with that account and open it again.\n";

const BUILD = new Date().toISOString();

/** A session, or a message of its conversation, as the page gets it: without how far its adapter had read and the store had counted, which are theirs. */
function forPage<T extends Pick<Session, "stepsRead" | "countedThrough">>({ stepsRead: _read, countedThrough: _counted, ...shown }: T) {
  return shown;
}

export function deskState(store: Store, now = new Date(), machine: MachineSources = MACHINE): DeskState {
  const snap = store.snapshot();
  // From the records the snapshot read: a second read would report each unreadable file twice.
  const held = heldOf(snap.sessions, snap.questions, now.getTime());
  const heard = snap.sessions.map((s) => [s.id, store.listeners(s.id, snap.problems)] as const);
  const live = liveSessions(snap.sessions);
  const shownIn = shownUnder(snap.sessions, live);
  const branches = snap.sessions.flatMap((s) => {
    if (!live.has(s.id)) return [];
    const scan = snap.projects.find((p) => path.resolve(p.dir) === path.resolve(s.project.dir));
    const shown = sessionBranches(s, snap.agents, scan, shownIn);
    return shown && scan ? [{ s, scan, shown }] : [];
  });
  const everyBoard = deskBoards(snap.sessions, snap.problems, store.boardLosses(snap.problems));
  const closedProjects = closedNow(store.closedProjects(snap.problems), snap.sessions, everyBoard);
  const boards = everyBoard.filter((b) => !closedProjects.some((p) => p.name === b.project));
  // Keyed by the session holding each record: a session's branches may show agents of several (shownIn).
  const gated = new Set(branches.flatMap(({ s, scan, shown }) => atLoadGate(s, shown, scan, snap.problems).map((a) => `${a.sessionId}/${a.name}`)));
  return {
    ...snap,
    sessions: snap.sessions.map(forPage),
    agents: stoppedWithSession(gated.size === 0 ? snap.agents : snap.agents.map((a) => (gated.has(`${a.sessionId}/${a.name}`) ? { ...a, waitingFor: "machine-load" as const } : a)), snap.sessions, live, shownIn),
    services: liveServices(snap.services, snap.sessions, snap.problems),
    // The page shows what was said around a question only while it is open; the history needs no more.
    questions: snap.questions.filter((q) => !held.has(q.id)).map((q) => (q.status === "open" ? q : questionAlone(q))),
    now: now.toISOString(),
    gone: goneSessions(snap.sessions),
    listening: heard.filter(([, ls]) => ls.length > 0).map(([id]) => id),
    // The permission prompts and dialog questions a live hook waits for: only those are answered from the desk.
    awaited: heard.flatMap(([, ls]) => ls.flatMap((l) => l.questions ?? [])),
    // Listed at every state: a delivery removes the entry, so the inbox watch tells the page it flipped.
    undelivered: store.undelivered(snap.questions, snap.problems),
    checking: heard.filter(([, ls]) => ls.some((l) => l.checks)).map(([id]) => id),
    disk: diskWarnings(snap.sessions, snap.problems),
    machine: machineWarnings(snap.problems, machine),
    planForecasts: planForecasts(store.planHistory(snap.problems), now),
    branches: branches.map((b) => b.shown),
    boards,
    closedProjects,
    projectColors: keptColors(everyBoard, snap.problems),
    noCard: withoutCard(snap.sessions, boards),
    reviewAlertsSince: store.reviewAlertsSince(snap.problems),
    build: BUILD,
  };
}

/**
 * An agent shown under a session that ended, or whose process is gone, or whose own process is gone, runs no more:
 * one its record still says at work is given as idle, stopped when its session was (when that is known), so nothing
 * draws it as work under way. An ended session's agent its process still runs shows under that process's live
 * session (shownIn), at work. Its record stays as the adapter left it: resumed, the session's agents are its
 * adapter's to settle.
 */
function stoppedWithSession(agents: Agent[], sessions: readonly Session[], live: ReadonlySet<string>, shownIn: (a: Agent) => string): Agent[] {
  const stopped = new Map(sessions.filter((s) => !live.has(s.id)).map((s) => [s.id, stoppedAt(s)]));
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const alive = aliveOnce(isAlive);
  const ranOut = (a: Agent) => alive(agentProcess(a, byId.get(a.sessionId))) === false;
  const cut = (a: Agent) => (a.state === "working" || a.state === "waiting") && (stopped.has(shownIn(a)) || ranOut(a));
  if (!agents.some(cut)) return agents;
  return agents.map((a) => {
    if (!cut(a)) return a;
    const endedAt = a.endedAt ?? stopped.get(a.sessionId);
    return { ...a, state: "idle" as const, ...(endedAt === undefined ? {} : { endedAt }) };
  });
}

/**
 * The running sessions that worked without a card and still hold none on their project's board, as read for
 * this state; a board that cannot be read tells nothing either way.
 */
function withoutCard(sessions: readonly Session[], boards: readonly DeskBoard[]): string[] {
  return sessions.flatMap((s) => {
    if (s.workedWithoutCardAt === undefined || sessionFinished(s)) return [];
    const board = boards.find((b) => b.project === s.project.name);
    if (board !== undefined && !("columns" in board)) return [];
    // The boards of the state name each lock's holder of today (deskBoards).
    return board !== undefined && heldBy(board, s.id, (lock) => lock) ? [] : [s.id];
  });
}

/** Each closed question without what was said around it and its options, made once per record read, so an unchanged history keeps its objects (stateVersion). */
const alone = new WeakMap<Question, Question>();
function questionAlone(q: Question): Question {
  let out = alone.get(q);
  if (out === undefined) {
    const { context: _context, after: _after, optionDescriptions: _descriptions, ...rest } = q;
    alone.set(q, (out = rest));
  }
  return out;
}

/** The session's agents waiting at the load gate, read from its process tree at each state, since a scan is too rare for a wait. */
function atLoadGate(s: Session, shown: SessionBranches, scan: ProjectScan, problems: string[]): NonNullable<BranchRow["agent"]>[] {
  try {
    return agentsAtLoadGate(s.process, shown.rows, scan.worktrees.map((w) => w.path));
  } catch (error) {
    problems.push(`agents waiting for the machine in ${s.project.dir}: ${(error as Error).message}`);
    return [];
  }
}

/** Sessions still marked running whose process has disappeared (closed terminal, crash). */
function goneSessions(sessions: Session[]): string[] {
  return sessions.filter((s) => s.state !== "ended" && sessionFinished(s)).map((s) => s.id);
}

/** The filesystems of the projects that running sessions work in, when one runs short of space; a session whose process is gone runs nothing there. */
export function diskWarnings(sessions: Session[], problems: string[], lowRatio = LOW_DISK_RATIO): DiskWarning[] {
  const byDevice = new Map<number, DiskWarning>();
  for (const s of sessions) {
    if (sessionFinished(s)) continue;
    let dev: number;
    let stat: fs.StatsFs;
    try {
      dev = fs.statSync(s.project.dir).dev;
      stat = fs.statfsSync(s.project.dir);
    } catch (error) {
      if (isCode(error, "ENOENT")) continue; // a moved or deleted project has no disk to watch
      problems.push(`disk space of ${s.project.dir}: ${(error as Error).message}`);
      continue;
    }
    const totalBytes = stat.blocks * stat.bsize;
    // To the tenth of a GB the page shows: exact, the free space of a busy disk would change the state's version every check.
    const freeBytes = Math.floor((stat.bavail * stat.bsize) / DISK_STEP_BYTES) * DISK_STEP_BYTES;
    if (totalBytes === 0 || stat.bavail * stat.bsize >= lowRatio * totalBytes) continue;
    const entry = byDevice.get(dev) ?? { dir: s.project.dir, projects: [], freeBytes, totalBytes };
    if (!entry.projects.includes(s.project.name)) entry.projects.push(s.project.name);
    byDevice.set(dev, entry);
  }
  return [...byDevice.values()];
}

/** The session with `command` marked as typed now, `text` after it: its button shows it was sent. */
const sentFromDesk = (s: Session, command: DeskCommand, text: string): Session => ({ ...s, deskSent: { ...s.deskSent, [command]: { text, at: new Date().toISOString() } } });

type Action = (store: Store, target: string, body: unknown) => unknown;

/**
 * What the developer sends a session from the desk: text, images attached, or both. `sendId` only from the
 * conversation, whose stand-in for the message is posted again with it: a card's box sends without one.
 */
function reply(body: unknown): [text: string, images: string[], sendId: string | undefined] {
  const f = fields(body, "body");
  return [text(f.text ?? "", "text"), optional(f.images, "images", imageIds) ?? [], optional(f.sendId, "sendId", sendId)];
}

/**
 * Delivers what `reply` read from `body` with `deliver`, typed into the session's terminal as the developer's
 * prompt when it may be (typeIntoPane); a side problem once delivered goes to the log.
 */
const replied = (store: Store, body: unknown, deliver: (text: string, images: string[], how: DeskSend) => Question) => {
  const [said, images, sent] = reply(body);
  return reported(store, (problems) => deliver(said, images, { sendId: sent, problems, typeIn: typeIntoPane }));
};

/**
 * The tmux pane of a registered, live session, with the session's process, which it must host (PaneOwner); none
 * for a session that recorded no start time for its process, which could not be told from a process reusing its pid.
 */
function livePane(s: Session | undefined): { tmux: NonNullable<Session["tmux"]>; owner: PaneOwner } | undefined {
  const start = s?.process?.start;
  if (!s?.tmux || !s.process || !start || sessionFinished(s)) return undefined;
  return { tmux: s.tmux, owner: { pid: s.process.pid, start, ancestors: s.process.ancestors } };
}

/** How a session's terminal shows its input line in a capture, as its adapter describes it; never empty when it describes none. */
const judgeOf = (input: TypedInput | undefined) => (screen: Screen): InputLine => (input ? inputLine(screen, input) : "unknown");

/**
 * Types the developer's answer or message into the session's tmux pane as their own prompt (security-keys.md),
 * where its adapter describes the terminal's input line; any other session, or a text that would type other
 * than the page showed or run a command (`untypable`), goes as its adapter delivers it.
 */
const typeIntoPane: TypeIn = (s, said, typing) => {
  const pane = livePane(s);
  const input = s.typedInput;
  if (!pane || !input || untypable(said, input) !== undefined) return "not-typed";
  return pasteIntoPane(pane.tmux, pane.owner, said, judgeOf(input), typing);
};

/** The new text of an answer from the desk not delivered yet: its images stay as they were sent. */
function edited(body: unknown): string {
  const f = fields(body, "body");
  if (f.images !== undefined) throw new InputError("images: an edit changes the text only; the images stay as they were sent");
  return text(f.text, "text");
}

/** Runs a delivery whose side problems must not fail the request: they go to the log, also when it fails. */
function reported<T>(store: Store, act: (problems: string[]) => T): T {
  const problems: string[] = [];
  try {
    return act(problems);
  } finally {
    for (const p of problems) store.errors.report("server", p);
  }
}

const ACTIONS: Record<string, Action> = {
  "questions/answer": (store, target, body) => replied(store, body, (said, images, how) => store.answerFromDesk(target, said, images, how)),
  "questions/dismiss": (store, target) => store.dismiss(target),
  "questions/edit": (store, target, body) => reported(store, (problems) => store.editUndelivered(target, edited(body), problems)),
  "questions/delete": (store, target) => reported(store, (problems) => store.deleteUndelivered(target, problems)),
  "results/seen": (store, target) => store.markResultSeen(target),
  "sessions/read": (store, target) => forPage(store.markSessionRead(target)),
  "sessions/unread": (store, target) => forPage(store.markSessionUnread(target)),
  "sessions/message": (store, target, body) => replied(store, body, (said, images, how) => store.messageFromDesk(target, said, images, how)),
  "sessions/keys": (store, target, body) => {
    const f = fields(body, "body");
    const action = oneOf(Object.keys(TMUX_ACTIONS) as TmuxAction[])(f.action, "action");
    // What the page showed on the button: what is typed is what the session stored, sent only while it is still that.
    const shown = optional(f.instructions, "instructions", (v, w) => text(v, w, COMPACT_INSTRUCTIONS_MAX)) ?? "";
    if (shown !== "" && action !== "compact") throw new InputError(`only compact takes instructions, not ${action}`);
    const shownCommand = optional(f.command, "command", (v, w) => text(v, w, SHELL_LINE_MAX)) ?? "";
    if (shownCommand !== "" && action !== "shell") throw new InputError(`only shell takes a command, not ${action}`);
    const s = store.getSession(target);
    const pane = livePane(s);
    if (!s || !pane) throw new InputError("this session does not run in a live tmux pane; use its terminal");
    // A line goes only into an input line its adapter describes, read empty: never after text already there.
    const instructions = action === "compact" ? (s.compactInstructions?.text ?? "") : "";
    if (shown !== instructions) {
      throw new InputError("the session's suggested compact instructions changed since the page showed them; nothing was sent, look at the button again");
    }
    if (action === "shell") {
      const asked = s.shellSuggestion?.text ?? "";
      if (asked === "" || shownCommand !== asked) {
        throw new InputError("the shell command this session's last reply asked for changed or is gone since the page showed it; nothing was sent, look at the button again");
      }
      // Typed while the session works, it would wait in the terminal's queue and run at some later step.
      if (s.state !== "waiting") throw new InputError("the session is working; a shell command is typed only while it waits; nothing was sent");
      // Waiting from its own Stop hook on, while the other turn-end checks still run and may send it back to work.
      if (store.listeners(target).some((l) => l.checks)) throw new InputError("the checks that run at the session's turn end are still running and may send it back to work; nothing was sent, try again once they end");
      // Dropped before its first key: if tmux fails part way, a retry cannot type the line a second time.
      sendTmuxAction(pane.tmux, pane.owner, "shell", asked, judgeOf(s.typedInput), () => store.updateSession(target, ({ shellSuggestion: _typing, ...rest }) => rest));
      store.updateSession(target, (rest) => sentFromDesk(rest, "shell", asked));
      return { sent: action };
    }
    sendTmuxAction(pane.tmux, pane.owner, action, instructions, judgeOf(s.typedInput));
    if (action === "compact") store.updateSession(target, (rest) => sentFromDesk(rest, action, instructions));
    return { sent: action };
  },
  "sessions/end": (store, target) => {
    const s = store.getSession(target);
    if (!s?.process?.start || sessionFinished(s)) {
      throw new InputError("this session's process is not running or cannot be identified; nothing was sent");
    }
    endProcess(s.process.pid, s.process.start);
    return { ended: target };
  },
  "sessions/forget": (store, target) => {
    const { session, ...closed } = reported(store, (problems) => store.forgetSession(target, problems));
    return { session: forPage(session), ...closed };
  },
};

export function createDeskServer(store: Store, port: number, remote: Access["remote"] = remoteFromEnv(process.env), feedOptions: Partial<FeedOptions> = {}, machine: MachineSources = MACHINE, speech: SpeechEngine = NO_SPEECH, start: SessionStarter = NO_START, clock: Clock = () => new Date()): Server {
  const secret = store.secret();
  // The desk's start: rounds published before a desk first counted reviews stay quiet. A file it cannot read is named at every state (deskState).
  store.reviewAlertsSince([]);
  const access: Access = remote ? { port, remote } : { port };
  const unlock = new RemoteUnlock(store.paths.pin, secret);
  let last: StateVersion | undefined;
  const version = () => (last = stateVersion(store, machine, clock(), last));
  const feed = new StateFeed(() => version().etag, () => store.stateDirs(), { report: (problem) => store.errors.report("server", problem), ...feedOptions });
  const failures: Failures = { page: new PageErrors(store.errors), replies: new RecurringFailure() };
  const moves = new BoardMoves(store);
  return createServer((req, res) => {
    handle(store, access, secret, unlock, feed, version, speech, start, failures, moves, req, res).catch((error: unknown) => {
      store.errors.report("server", `${req.method} ${req.url}`, error);
      if (!res.headersSent) sendJson(res, 500, { error: reasonOf(error) });
      else res.destroy();
    });
  });
}

/** What the desk keeps of failures across requests: the page's errors and their limits, and the saved replies' unreadable file, logged once while it lasts. */
type Failures = { page: PageErrors; replies: RecurringFailure };

async function handle(store: Store, access: Access, secret: string, unlock: RemoteUnlock, feed: StateFeed, version: () => StateVersion, speech: SpeechEngine, start: SessionStarter, failures: Failures, moves: BoardMoves, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const reach = reachOf(req, access);
  if ("refused" in reach) {
    // Opened directly, a sentence for the person; the page's own requests read the status.
    if (req.url === "/") return send(res, 421, REFUSED_PAGE, "text/plain; charset=utf-8");
    return sendJson(res, 421, { error: `refused: ${reach.refused}` });
  }
  const remote = reach.from === "remote";
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${access.port}`);
  const route = url.pathname;
  const unlockEnds = remote ? unlock.unlockedUntil(req) : undefined;
  if (remote && unlockEnds === undefined) return locked(route, access, unlock, req, res, (problem) => store.errors.report("server", problem));
  if (unlockEnds !== undefined) res.setHeader(UNLOCK_ENDS_HEADER, String(unlockEnds)); // the device drops its saved desk then (sw.js)

  if (req.method === "GET" || req.method === "HEAD") {
    if (route === "/") return page(res, secret);
    const type = STATIC[route];
    if (type) return send(res, 200, fs.readFileSync(path.join(WEB_DIR, route.slice(1))), type);
    if (route === "/api/state") {
      const v = version();
      return versioned(() => ({ ...v.stable, now: v.now }), v.etag, req, res);
    }
    if (route === "/api/history") {
      const v = version();
      return versioned(() => v.history, v.history.version, req, res);
    }
    // A remote device's stream ends with its unlock, as its next request would.
    if (route === "/api/events") return req.method === "GET" ? feed.stream(res, unlockEnds) : sendJson(res, 405, { error: "method not allowed" });
    if (route === "/api/dictation") return sendJson(res, 200, dictationInfo(speech));
    if (route === "/api/push/key") return sendJson(res, 200, { key: new Push(store.paths.push).publicKey() });
    if (route === "/api/replies") {
      const problems: string[] = [];
      const saved = store.savedReplies(problems);
      // Read at every GET: said once while the same problem lasts.
      if (problems.length === 0) failures.replies.worked();
      else failures.replies.failed(problems.join("; "), () => {
        for (const p of problems) store.errors.report("server", "saved replies unreadable, shown as none", p);
      });
      return sendJson(res, 200, problems.length ? { ...saved, problem: problems.join("; ") } : saved);
    }
    const conversation = /^\/api\/sessions\/([^/]+)\/messages$/.exec(route);
    if (conversation?.[1]) {
      if (!ID_PATTERN.test(conversation[1])) return sendJson(res, 400, { error: "invalid id" });
      return sendJson(res, 200, store.listMessages(conversation[1]).map(forPage));
    }
    const review = /^\/review\/([^/]+)(\/raw)?$/.exec(route);
    if (review?.[1]) return reviewPage(store, review[1], review[2] === undefined, deskOrigin(req, access, reach.from), res);
    const reviewState = /^\/api\/reviews\/([^/]+)\/state$/.exec(route);
    if (reviewState?.[1]) {
      if (!ID_PATTERN.test(reviewState[1])) return sendJson(res, 400, { error: "invalid id" });
      if (!store.getReview(reviewState[1])) return sendJson(res, 404, { error: "not found" });
      const state = store.reviewState(reviewState[1]);
      // What the marks read as, built here once: the Send sheet shows exactly this.
      const options = optionsText(state.data);
      return sendJson(res, 200, options === undefined ? state : { ...state, options });
    }
    const image = /^\/images\/([^/]+)$/.exec(route);
    if (image?.[1]) return imageFile(store, image[1], res, unlockEnds);
    const archive = /^\/api\/boards\/([^/]+)\/archive$/.exec(route);
    if (archive?.[1]) return boardRead(archive[1], res, () => ({ project: archive[1], cards: archivedCards(archive[1] ?? "") }));
    const cardNote = /^\/api\/boards\/([^/]+)\/cards\/([^/]+)\/note$/.exec(route);
    if (cardNote?.[1] && cardNote[2]) return boardRead(cardNote[1], res, () => cardNoteOf(cardNote[1] ?? "", cardNote[2] ?? ""));
    const projectNote = /^\/api\/boards\/([^/]+)\/note$/.exec(route);
    if (projectNote?.[1]) return boardRead(projectNote[1], res, () => projectNoteOf(projectNote[1] ?? ""));
    const boardText = /^\/api\/boards\/([^/]+)\/file$/.exec(route);
    if (boardText?.[1]) return boardRead(boardText[1], res, () => boardFileOf(boardText[1] ?? ""));
    return sendJson(res, 404, { error: "not found" });
  }

  // The saved replies are replaced whole, the one write that is a PUT.
  if (req.method !== (route === "/api/replies" ? "PUT" : "POST")) return sendJson(res, 405, { error: "method not allowed" });
  // A device already unlocked may still show an old PIN page (a phone restoring a tab): nothing to do.
  if (route === "/api/unlock" && remote) return sendJson(res, 200, { unlocked: true });
  if (!writeAllowed(req, access, reach.from, secret)) return sendJson(res, 403, { error: "forbidden: this request lacks the page's secret or comes from another origin; reload the page" });
  // Kept apart from what the page shows: no other page needs telling.
  if (route === "/api/errors") return logPageErrors(failures.page, req, res);
  // Only reads, at every pause in the developer's typing: no other page needs telling.
  const review = /^\/api\/boards\/([^/]+)\/file-review$/.exec(route);
  if (review?.[1]) {
    const project = review[1];
    const body = await readBody(req, BOARD_TEXT_BODY_LIMIT).catch((error: unknown) => error);
    return boardRead(project, res, () => {
      if (body instanceof Error) throw body;
      return reviewOf(project, body);
    });
  }
  // What the desk itself writes is told to the other pages at once, without waiting for the watch.
  res.on("finish", () => feed.poke());
  if (route === "/api/results/seen") {
    try {
      const ids = list(fields(await readBody(req, SEEN_BODY_LIMIT), "body").ids, "ids", id, SEEN_IDS_MAX);
      const unexpected = (resultId: string, error: unknown) => store.errors.report("server", `${req.method} ${req.url}: marking ${resultId} seen`, error);
      return sendJson(res, 200, store.markResultsSeen(ids, unexpected));
    } catch (error) {
      if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
      throw error;
    }
  }
  if (route === "/api/images") return attachImage(store, req, res);
  if (route === "/api/dictation/warm" || route === "/api/dictation/transcribe") return dictation(speech, route === "/api/dictation/warm", req, res);
  // Starting a session: what can be started (the adapters read their tool's defaults), then the start itself.
  if (route === "/api/start/options") return sendJson(res, 200, await start.options());
  if (route === "/api/start") {
    try {
      return sendJson(res, 200, await start.start(store, await readBody(req)));
    } catch (error) {
      if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
      throw error;
    }
  }
  if (route === "/api/replies") {
    try {
      const f = fields(await readBody(req), "body");
      return sendJson(res, 200, store.saveReplies(readSavedReplies(f.replies, "replies"), int(f.rev, "rev")));
    } catch (error) {
      if (error instanceof StaleReplies) return sendJson(res, 409, { error: error.message, stale: true, rev: error.rev });
      if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
      throw error;
    }
  }
  if (route === "/api/push/subscribe" || route === "/api/push/unsubscribe") {
    try {
      const body = await readBody(req);
      const push = new Push(store.paths.push);
      if (route === "/api/push/subscribe") push.subscribe(subscription(body), unlockEnds ?? NO_PIN);
      else push.unsubscribe(text(fields(body, "body").endpoint, "endpoint", 2048));
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
      throw error;
    }
  }
  const noteItem = /^\/api\/boards\/([^/]+)\/note\/remove$/.exec(route);
  if (noteItem?.[1]) return removeNoteItem(noteItem[1], req, res);
  const b = /^\/api\/boards\/([^/]+)\/([^/]+)$/.exec(route);
  if (b?.[1] && b[2] && (b[2] === "undo" || b[2] === "settle" || isBoardEdit(b[2]))) return boardAction(store, moves, b[1], b[2], req, res);
  const p = /^\/api\/projects\/([^/]+)\/(close|reopen)$/.exec(route);
  if (p?.[1] && p[2]) return projectAction(store, p[1], p[2] === "close", req, res);
  const r = /^\/api\/reviews\/([^/]+)\/(state|send|late|send-late|opened|close)$/.exec(route);
  if (r?.[1] && r[2]) return reviewAction(store, r[1], r[2], reach.from, req, res);
  const m = /^\/api\/(questions|results|sessions)\/([^/]+)\/(answer|dismiss|edit|delete|seen|message|keys|read|unread|end|forget)$/.exec(route);
  const action = m ? ACTIONS[`${m[1]}/${m[3]}`] : undefined;
  if (!m?.[2] || !action) return sendJson(res, 404, { error: "not found" });
  if (!ID_PATTERN.test(m[2])) return sendJson(res, 400, { error: "invalid id" });
  try {
    return sendJson(res, 200, action(store, m[2], await readBody(req)));
  } catch (error) {
    if (error instanceof MissingError) return sendJson(res, 404, { error: error.message });
    if (error instanceof AlreadyDelivered) return sendJson(res, 409, { error: error.message, delivered: true });
    // Posted again after its answer was lost: delivered by the first post, which is what the page learns.
    if (error instanceof AlreadySent) return sendJson(res, 200, { alreadySent: true, message: error.sent });
    if (error instanceof HeldElsewhere) return sendJson(res, 409, { error: error.message });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/**
 * What the page reads of a board, writing nothing: the cards of its archive, for the page's list of them (`{ project,
 * cards }`, ArchivedCard in the archive's order); its board.md for «Edit file» (BoardFile); the review of the text
 * typed there (FileReview). The project comes checked as a board's and no path from the request: 404 no board, 400
 * naming what does not read (a text's line in `line`, with `why`).
 */
function boardRead(project: string, res: ServerResponse, read: () => unknown): void {
  if (!isBoardProject(project)) return sendJson(res, 400, { error: `project: expected a board's project name, got ${JSON.stringify(project.slice(0, 200))}` });
  try {
    return sendJson(res, 200, read());
  } catch (error) {
    if (error instanceof BoardMissing) return sendJson(res, 404, { error: error.message });
    if (error instanceof BoardLineError) return sendJson(res, 400, { error: error.message, line: error.line, why: error.why });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/**
 * Removes the item of the project's note the page showed (its section, text and time), at the developer's action:
 * the one write the desk makes beside a board that is no edit of it (removeProjectNoteLine).
 */
async function removeNoteItem(project: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isBoardProject(project)) return sendJson(res, 400, { error: `project: expected a board's project name, got ${JSON.stringify(project.slice(0, 200))}` });
  try {
    return sendJson(res, 200, { project, note: removeProjectNoteLine(project, await readBody(req)) });
  } catch (error) {
    if (error instanceof BoardMissing) return sendJson(res, 404, { error: error.message });
    if (error instanceof LockBusy) return sendJson(res, 503, { error: `the board is being written by another command; try again: ${error.message}` });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/**
 * The developer edits a board on the desk (`action`, a kind of BOARD_EDITS), or undoes that edit (BoardMoves):
 * 404 no such card or board, 409 the board or its archive is not as the page saw it (it redraws), 422 a card
 * added under a title refused, or restored under one (`taken`: a card of the board has it), 423 a card deleted
 * or archived that a session still running holds, 503 the board is busy, 400 naming what failed (a body that
 * does not read, or two cards of one title: a redraw shows them still, the file must be changed); 500 for an
 * edit or its undo written whose follow-up failed, logged, with the board and an edit's undo token as each answers them.
 */
async function boardAction(store: Store, moves: BoardMoves, project: string, action: BoardEditKind | "undo" | "settle", req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isBoardProject(project)) return sendJson(res, 400, { error: `project: expected a board's project name, got ${JSON.stringify(project.slice(0, 200))}` });
  try {
    const body = await readBody(req, action === "file" ? BOARD_TEXT_BODY_LIMIT : BODY_LIMIT);
    return sendJson(res, 200, action === "undo" ? moves.undo(project, body) : action === "settle" ? moves.settle(project, body) : moves.edit(action, project, body));
  } catch (error) {
    if (error instanceof UnknownName || error instanceof BoardMissing) return sendJson(res, 404, { error: error.message });
    // Only a card's lines written by hand make it this long: the desk sends them back to say what it saw.
    if (error instanceof BodyTooLarge) return sendJson(res, 413, { error: action === "file" ? `${error.message}: no board's text is that long` : `${error.message}, as the card's lines written by hand are too long to send back from the desk: change this card with «Edit file»` });
    if (error instanceof BoardChanged) return sendJson(res, 409, { error: error.message, redraw: true });
    if (error instanceof LockBusy) return sendJson(res, 503, { error: `the board is being written by another command; try again: ${error.message}` });
    if (error instanceof LineRefused) return sendJson(res, 422, { error: error.message, ...(error instanceof TitleTaken ? { taken: true } : {}) });
    if (error instanceof CardLocked) return sendJson(res, 423, { error: error.message });
    // Only what names that id waits for the developer's choice of the card that keeps it.
    if (error instanceof CardIdTwice) return sendJson(res, 409, { error: error.message, twin: { id: error.id, lines: error.lines } });
    if (error instanceof BoardLineError) return sendJson(res, 400, { error: error.message, line: error.line, why: error.why });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    if (error instanceof BoardWritten) {
      store.errors.report("server", `${req.method} ${req.url}`, error);
      return sendJson(res, 500, { error: error.message, ...error.edited });
    }
    throw error;
  }
}

/**
 * The developer closes a project on the desk, or reopens it (closed-projects.ts), by its name as the path
 * carries it, percent-encoded: 404 no such project on the desk, 409 a session of it runs, 400 naming what
 * is wrong with the request.
 */
async function projectAction(store: Store, segment: string, close: boolean, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const name = projectName(percentDecoded(segment, "project"), "project");
    fields(await readBody(req), "body");
    if (close) closeProject(store, name);
    else reopenProject(store, name);
    return sendJson(res, 200, close ? { closed: name } : { reopened: name });
  } catch (error) {
    if (error instanceof MissingError) return sendJson(res, 404, { error: error.message });
    if (error instanceof ProjectRunning) return sendJson(res, 409, { error: error.message });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/** A path segment as the text it encodes. */
function percentDecoded(segment: string, where: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    throw new InputError(`${where}: ${JSON.stringify(segment.slice(0, 200))} is not percent-encoded text (${reasonOf(error)})`, { cause: error });
  }
}

/** A remote device that has not unlocked yet gets the PIN page and its assets, and nothing else. */
async function locked(route: string, access: Access, unlock: RemoteUnlock, req: IncomingMessage, res: ServerResponse, report: (problem: string) => void): Promise<void> {
  if (req.method === "GET" || req.method === "HEAD") {
    if (route === "/") return send(res, 200, fs.readFileSync(path.join(WEB_DIR, "unlock.html")), "text/html; charset=utf-8", LOCKED);
    const type = UNLOCK_ASSETS.has(route) ? STATIC[route] : undefined;
    if (type) return send(res, 200, fs.readFileSync(path.join(WEB_DIR, route.slice(1))), type, LOCKED);
    // The PIN page loads none of the desk's own code: a device asking for it believes it is unlocked (its page or worker).
    if (STATIC[route]) report(`GET ${route} refused to a locked device (${unlock.hasCookie(req) ? "an unlock cookie the desk does not accept" : "no unlock cookie"}; Service-Worker: ${String(req.headers["service-worker"] ?? "none").slice(0, 40)}; Sec-Fetch-Dest: ${String(req.headers["sec-fetch-dest"] ?? "none").slice(0, 40)})`);
    return sendJson(res, 401, { error: "locked: enter the PIN" }, LOCKED);
  }
  if (req.method !== "POST" || route !== "/api/unlock") return sendJson(res, 401, { error: "locked: enter the PIN" }, LOCKED);
  if (!originAllowed(req, access)) return sendJson(res, 403, { error: `forbidden: the PIN is accepted only from https://${access.remote?.host ?? "?"}, this came from ${req.headers.origin ?? "no origin"}` });
  try {
    const cookie = unlock.unlock(fields(await readBody(req), "body").pin);
    return sendJson(res, 200, { unlocked: true }, { "Set-Cookie": cookie });
  } catch (error) {
    if (error instanceof PinRefused) return sendJson(res, error.status, { error: error.message }, LOCKED);
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/** The page's errors, kept in the store's error log (src/server/page-errors.ts); answers how many were kept and dropped. */
async function logPageErrors(pageErrors: PageErrors, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    return sendJson(res, 200, pageErrors.keep(readPageErrors(await readBody(req, PAGE_ERRORS_BODY_LIMIT))));
  } catch (error) {
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/** An image pasted on the desk, kept for an answer or message about to be sent; the body is the image itself. */
async function attachImage(store: Store, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!/^image\//.test(req.headers["content-type"] ?? "")) return sendJson(res, 415, { error: "expected the image itself, with an image/* Content-Type" });
  try {
    return sendJson(res, 200, { id: store.addImage(await readBytes(req, IMAGE_MAX_BYTES), "the attached image") });
  } catch (error) {
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

/**
 * What the page needs of dictation: whether an engine is installed (and why one installed cannot be used),
 * whether its last start left it slow (the warm-up answers that too), the longest recording and prompt, and the
 * longest the desk waits on each call, which bounds the page's own wait.
 */
function dictationInfo(speech: SpeechEngine): Record<string, unknown> {
  let available = false;
  let problem: string | undefined;
  try {
    available = speech.available();
  } catch (error) {
    if (!(error instanceof DictationError)) throw error;
    problem = error.message;
  }
  const s = (ms: number) => Math.ceil(ms / 1000);
  return { available, ...(problem ? { problem } : {}), slow: speech.slow(), seconds: DICTATION_SECONDS_MAX, promptTokens: speech.promptTokens, promptMax: DICTATION_PROMPT_MAX, warmSeconds: s(speech.waitMs.warm), transcribeSeconds: s(speech.waitMs.transcribe) };
}

/**
 * Dictation: `warm` starts the speech engine as the developer starts speaking; `transcribe` takes a
 * multipart form with the recording (`audio`, a WAV file) and its prompt, and answers its text.
 * The audio and the text stay in memory and are never logged.
 */
async function dictation(speech: SpeechEngine, warm: boolean, req: IncomingMessage, res: ServerResponse): Promise<void> {
  // The page cancelled or gave up: the engine's request is closed too, which ends its inference (req's own 'close' also fires once its body is read).
  const left = new AbortController();
  res.once("close", () => res.writableFinished || left.abort());
  try {
    if (warm) {
      await readBody(req);
      if (!speech.available()) return sendJson(res, 409, { error: NOT_INSTALLED });
      await speech.warm();
      return sendJson(res, 200, { ready: true, slow: speech.slow() });
    }
    const type = req.headers["content-type"] ?? "";
    if (!/^multipart\/form-data;/i.test(type)) return sendJson(res, 415, { error: "expected multipart/form-data: the recording as its audio field (audio/wav), the words likely in it as its prompt field" });
    const body = await readBytes(req, DICTATION_BODY_MAX);
    const form = await new Response(body, { headers: { "content-type": type } }).formData().catch((error: unknown) => {
      throw new InputError(`the dictation's form is unreadable (${error instanceof Error ? error.message : String(error)}): expected multipart/form-data`);
    });
    const { wav, prompt } = await readDictation(form);
    readWav(wav);
    if (!speech.available()) return sendJson(res, 409, { error: NOT_INSTALLED });
    return sendJson(res, 200, { text: await speech.transcribe(wav, prompt, left.signal) });
  } catch (error) {
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    if (error instanceof DictationError) return sendJson(res, 503, { error: error.message });
    throw error;
  }
}

/** The latest round of a review, only ever with reviewHeaders: it is a session's HTML, never the desk's. */
function reviewPage(store: Store, reviewId: string, withShim: boolean, origin: string, res: ServerResponse): void {
  if (!ID_PATTERN.test(reviewId)) return sendJson(res, 400, { error: "invalid id" });
  const found = store.reviewPage(reviewId);
  if (!found) return sendJson(res, 404, { error: "not found" });
  const shim = withShim ? fs.readFileSync(path.join(WEB_DIR, "review-shim.js"), "utf8") : undefined;
  // The round of the page read, not the latest when the state is read: a round published in between is refused when this one saves.
  const round = found.review.rounds.at(-1)?.n ?? 1;
  res.writeHead(200, { ...reviewHeaders(origin), [REVIEW_ROUND_HEADER]: String(round) });
  res.end(shim === undefined ? found.html : reviewDocument(found.html, store.reviewState(reviewId), shim, round));
}

/** What the desk page does with a review: save its state, keep an earlier round's late answers, send either, open it, close it. */
async function reviewAction(store: Store, reviewId: string, action: string, from: "local" | "remote", req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!ID_PATTERN.test(reviewId)) return sendJson(res, 400, { error: "invalid id" });
  try {
    const body = await readBody(req, action === "state" || action === "late" ? REVIEW_BODY_LIMIT : BODY_LIMIT);
    if (action === "state") return sendJson(res, 200, store.changeReviewState(reviewId, readReviewChange(body), from));
    if (action === "late") return sendJson(res, 200, store.keepLateAnswers(reviewId, readReviewChange(body)));
    if (action === "send-late") {
      const f = fields(body, "body");
      return sendJson(res, 200, { line: store.sendLateAnswers(reviewId, int(f.round, "round", 1), oneOf(["session", "other"] as const)(f.to, "to"), int(f.rev, "rev", 1)).line });
    }
    if (action === "send") {
      const f = fields(body, "body");
      const note = f.note === undefined || (typeof f.note === "string" && f.note.trim() === "") ? undefined : reviewNote(f.note, "note");
      const options = f.options === undefined ? undefined : text(f.options, "options", OPTIONS_TEXT_MAX);
      // A tab loaded before sends carried their round cannot say which one it shows.
      if (f.round === undefined) return sendJson(res, 400, { error: "this page is older than the desk: reload it, then send the review again" });
      return sendJson(res, 200, { line: store.sendReview(reviewId, oneOf(["session", "other"] as const)(f.to, "to"), { rev: int(f.rev, "rev"), round: int(f.round, "round", 1) }, note, options).line });
    }
    if (action === "opened") return sendJson(res, 200, store.markReviewOpened(reviewId));
    return sendJson(res, 200, store.closeReview(reviewId).review);
  } catch (error) {
    if (error instanceof StaleReview) return sendJson(res, 409, compact({ error: error.message, stale: true, rev: error.rev, round: error.round }));
    if (error instanceof ReviewClosed) return sendJson(res, 409, { error: error.message, closed: true });
    if (error instanceof Undeliverable) return sendJson(res, 409, { error: error.message });
    if (error instanceof InputError) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

function page(res: ServerResponse, secret: string): void {
  const html = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8").replace("{{SECRET}}", secret);
  send(res, 200, html, "text/html; charset=utf-8");
}

/** What is over: an agent that finished, a question closed. Most of the state, and it changes far less often than the rest. */
const isOver = { agent: (a: Agent) => a.state === "done" || a.state === "failed", question: (q: Question) => q.status !== "open" };
const etagOf = (value: unknown) => `"${createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22)}"`;

type StateVersion = { stable: Omit<LiveState, "now">; etag: string; history: DeskHistory; machine: HeldWarnings; now: string };
/**
 * What the page shows but the clock, and its version: the ETag ignores the clock, so an unchanged store
 * costs the page a 304. What is over goes apart (/api/history), fetched only when its version changes:
 * sent with the rest, every status-line refresh would carry it again, megabytes to a phone. The machine's
 * warnings are held between their refreshes (heldWarnings), so a loaded machine is not a new state at every check.
 */
function stateVersion(store: Store, machine: MachineSources, at: Date, before?: StateVersion): StateVersion {
  const { now, agents, questions, machine: fresh, ...rest } = deskState(store, at, machine);
  const over = { agents: agents.filter(isOver.agent), questions: questions.filter(isOver.question) };
  // Records are reused, frozen, while their files are unchanged: the same records are the same history, hashed once.
  const old = before?.history;
  const history: DeskHistory = old && sameItems(old.agents, over.agents) && sameItems(old.questions, over.questions) ? old : { ...over, version: etagOf(over) };
  const held = heldWarnings(before?.machine, fresh, at.getTime());
  const stable = { ...rest, machine: held.warnings, agents: agents.filter((a) => !isOver.agent(a)), questions: questions.filter((q) => !isOver.question(q)), history: history.version };
  return { stable, etag: etagOf(stable), history, machine: held, now };
}

const sameItems = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function versioned(body: () => object, etag: string, req: IncomingMessage, res: ServerResponse): void {
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" });
    res.end();
    return;
  }
  const json = JSON.stringify(body());
  // Fetched at every change, also from a phone over the tailnet: compressed when the browser takes it.
  const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  send(res, 200, gzip ? gzipSync(json) : json, "application/json; charset=utf-8", { ETag: etag, "Cache-Control": "no-cache", Vary: "Accept-Encoding", ...(gzip ? { "Content-Encoding": "gzip" } : {}) });
}

/** A remote device's browser keeps the image only until its unlock ends, so that it cannot show it after. */
function imageFile(store: Store, imageId: string, res: ServerResponse, unlockEnds: number | undefined): void {
  if (!ID_PATTERN.test(imageId)) return sendJson(res, 400, { error: "invalid id" });
  const found = store.imageFile(imageId);
  if (!found) return sendJson(res, 404, { error: "not found" });
  const maxAge = unlockEnds === undefined ? YEAR_S : Math.max(0, Math.min(YEAR_S, Math.floor((unlockEnds - Date.now()) / 1000)));
  res.writeHead(200, { ...IMAGE_HEADERS, "Content-Type": IMAGE_TYPES[found.ext], "Cache-Control": `private, max-age=${maxAge}, immutable` });
  res.end(fs.readFileSync(found.file));
}

async function readBody(req: IncomingMessage, limit = BODY_LIMIT): Promise<unknown> {
  const body = await readBytes(req, limit);
  if (body.length === 0) return {};
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new InputError("expected Content-Type: application/json");
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new InputError("request body is not valid JSON");
  }
}

function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk); // past the limit the rest is drained, then refused
    });
    req.on("error", reject);
    req.on("close", () => {
      if (!req.complete) reject(new InputError("the request was aborted before its body arrived"));
    });
    req.on("end", () => {
      if (size > limit) return reject(new BodyTooLarge(`request body larger than ${limit} bytes`));
      resolve(Buffer.concat(chunks));
    });
  });
}

const ARCHIVE_AFTER_DAYS = 60;
/** The owner practically never reads the history: the archive keeps a month, and at most this much. */
const ARCHIVE_KEEP_DAYS = 30;
const ARCHIVE_MAX_MB = 500;
/** A megabyte as the desk's other limits count it (IMAGE_MAX_BYTES). */
const MB = 1024 * 1024;
const ATTACHED_IMAGES_HOURS = 24;
const TIDY_EVERY_MS = 6 * 3600_000;

/**
 * Keeps the store small: the card takes no started session took are dropped, the images attached on the desk to what a session received are deleted 24 h
 * after it ended, what was archived over 30 days ago is deleted from archive/, what is older than 60 days
 * moves there, and then what was archived first while archive/ holds more than 500 MB. A pass that throws
 * is reported and the others still run; the next run tries them all again.
 */
export function tidyStore(store: Store, now = Date.now()): void {
  const pass = (what: string, run: (problems: string[]) => void) => {
    const problems: string[] = [];
    try {
      run(problems);
    } catch (error) {
      store.errors.report("server", `${what} failed (the other passes run regardless; all run again in ${TIDY_EVERY_MS / 3600_000} hours)`, error);
    }
    for (const problem of problems) store.errors.report("server", what, problem);
  };
  // A session that ended without its end hook (its process gone), or a move told as it ended, leaves notices nobody takes.
  pass("settling the board notices of ended sessions", (problems) => store.dropEndedNotices(problems));
  // A session started to take a card that never started, or never took it: its card stays with its holder.
  pass("dropping the cards no started session took", (problems) => store.dropLateCardTakes(problems));
  const daysAgo = (days: number) => new Date(now - days * 86_400_000);
  // A session archived and then deleted from the archive ended before this.
  const deletedBefore = daysAgo(ARCHIVE_AFTER_DAYS + ARCHIVE_KEEP_DAYS);
  pass("deleting the images attached to ended sessions", (problems) => {
    const deleted = store.deleteImagesOfEndedSessions(new Date(now - ATTACHED_IMAGES_HOURS * 3600_000), deletedBefore, problems);
    if (deleted > 0) process.stdout.write(`agent-desk: deleted ${deleted} images attached to sessions that ended over ${ATTACHED_IMAGES_HOURS} hours ago\n`);
  });
  /** `archived`: when what it deletes was archived, in the words of both the pass's name and its log line. */
  const deleteFromArchive = (archived: string, limits: ArchiveLimits) =>
    pass(`deleting from the archive what was archived ${archived}`, (problems) => {
      const deleted = store.deleteFromArchive(limits, problems);
      const items = deleted.aged + deleted.overCap;
      if (items > 0) process.stdout.write(`agent-desk: deleted from the archive ${items} ${items === 1 ? "item" : "items"} archived ${archived} (${(deleted.bytes / MB).toFixed(1)} MB)\n`);
    });
  // Before archiving: what a session resumed after it was archived left there would be merged with it and dated anew.
  deleteFromArchive(`over ${ARCHIVE_KEEP_DAYS} days ago`, { archivedBefore: daysAgo(ARCHIVE_KEEP_DAYS) });
  pass("archiving", (problems) => {
    const counts = store.archiveOlderThan(daysAgo(ARCHIVE_AFTER_DAYS), deletedBefore, problems);
    if (counts.questions + counts.results + counts.sessions + counts.images > 0) {
      process.stdout.write(`agent-desk: archived ${counts.questions} questions, ${counts.results} results, ${counts.sessions} sessions, ${counts.images} images older than ${ARCHIVE_AFTER_DAYS} days\n`);
    }
  });
  // After archiving, so what it moved there counts too.
  deleteFromArchive(`first, to keep it under ${ARCHIVE_MAX_MB} MB`, { maxBytes: ARCHIVE_MAX_MB * MB });
}

/** The speech engine is the desk's child: it ends with the desk, which a signal would end without its exit event. */
function stopWithTheDesk(speech: SpeechEngine): void {
  process.once("exit", () => speech.stop());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      speech.stop();
      process.kill(process.pid, signal); // this handler gone, the signal ends the desk as it would have
    });
  }
}

const PUSH_EVERY_MS = 5_000;

/**
 * Tells the subscribed phones when a new question opens or a review's new round is published: only
 * how many wait, never what they say. What waits when the desk starts was already there to see.
 * Returns the check, for tests.
 */
export function pushWhatNeedsYou(store: Store, push: Push, post: typeof fetch = fetch): () => Promise<void> {
  const waiting = () => {
    // Unreadable files are named on the page (deskState); the phones need only the count of the rest.
    const problems: string[] = [];
    const held = store.heldQuestions(undefined, problems);
    const questions = store.openQuestions(undefined, problems).filter((q) => !held.has(q.id));
    const sessions = store.listSessions(problems);
    const closed = closedProjectsNow(store, sessions, problems);
    const [reviews, since] = [store.listReviews(problems), store.reviewAlertsSince(problems)];
    // A review counts by its latest round: each new one is new again until the developer opens it.
    const open = pushedKeys(questions, sessions, reviews, since, closed.map((p) => p.name));
    // What waits in a closed project is not counted, and is known all the same: reopened, it is not new.
    return { open, every: closed.length === 0 ? open : pushedKeys(questions, sessions, reviews, since, []) };
  };
  const known = new Set(waiting().every);
  return async () => {
    const { open, every } = waiting();
    const fresh = open.filter((key) => !known.has(key));
    for (const key of every) known.add(key);
    if (fresh.length === 0 || push.subscriptions().length === 0) return;
    for (const problem of await push.send(JSON.stringify({ count: open.length }), post)) store.errors.report("server", problem);
  };
}

/** Keeps how the plan windows fill, from the freshest report of any session. */
export function recordPlanUsage(store: Store): void {
  // An unreadable metrics file is named on the page (deskState); the freshest readable report is kept.
  const latest = store.listMetrics([]).filter((m) => m.planWindows).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (latest?.planWindows) store.recordPlan(latest.planWindows, latest.at);
}

/** Tells a device once that its PIN ended, since from then on it hears nothing more. */
export async function pushEndedUnlocks(store: Store, push: Push, post: typeof fetch = fetch): Promise<void> {
  for (const problem of await push.sendEnded(JSON.stringify({ pinEnded: true }), post)) store.errors.report("server", problem);
}

export function startServer(store: Store, port: number): Promise<Server> {
  const speech = whisperEngine(whisperHome(process.env), store.paths.runDir, ON_DEMAND, (problem) => store.errors.report("server", problem));
  stopWithTheDesk(speech);
  // The adapters that start sessions, found in the desk's own bin folder once, now: never from the store or a request.
  const start = sessionStarter({ starters: adaptersIn(path.join(import.meta.dirname, "..", "..", "bin")), projects: path.join(os.homedir(), "Projects"), tmux: {} });
  const server = createDeskServer(store, port, undefined, undefined, undefined, speech, start);
  const push = new Push(store.paths.push);
  const checkPush = pushWhatNeedsYou(store, push);
  const failed = (what: string) => (error: unknown) => store.errors.report("server", `${what} failed`, error);
  // What the desk records as it starts, then every 5 s. A step fails the same way until its cause is fixed (an
  // unreadable history, a file that cannot be written): said once, and counted on the page.
  const records = [
    { what: "recording plan usage", run: () => recordPlanUsage(store), failure: new RecurringFailure() },
    { what: "recording the projects that came back", run: () => recordReopened(store), failure: new RecurringFailure() },
    { what: "giving a project's board its colour", run: colorGiver(store), failure: new RecurringFailure() },
  ];
  const record = () => {
    for (const { what, run, failure } of records) {
      try {
        run();
        failure.worked();
      } catch (error) {
        failure.failed(describeError(error), () => failed(what)(error));
      }
    }
  };
  record();
  setInterval(() => {
    checkPush().catch(failed("push"));
    pushEndedUnlocks(store, push).catch(failed("push of the ended PIN"));
    record();
  }, PUSH_EVERY_MS).unref();
  tidyStore(store);
  setInterval(() => tidyStore(store), TIDY_EVERY_MS).unref();
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "EADDRINUSE" ? new Error(`port ${port} is in use; is the desk already running? Use --port to pick another`) : error),
    );
    server.listen(port, "127.0.0.1", () => {
      process.stdout.write(`agent-desk: http://127.0.0.1:${port}  (data in ${store.paths.home})\n`);
      resolve(server);
    });
  });
}
