// The store: one JSON file per record under the desk's home, shared by hooks, the CLI and the server.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { bool, compact, fields, InputError, int, isoTime, list, optional, text } from "../core/check.ts";
import { ID_PATTERN, id, isNewId, newId, sendId, slug } from "../core/ids.ts";
import { addSamples, type PlanHistory } from "../core/limits.ts";
import { isAlive, procInfo, sessionFinished } from "../core/proc.ts";
import { DESK_TYPED_KEPT, DESK_TYPED_MS, type TypeIn, type Typed, typedRun, TypedPartly } from "../core/typing.ts";
import { stoppedAt } from "../web/board-status.js";
import { STARTING_KEPT_MS } from "../web/input-rules.js";
import { continuedFrom, lockHolder } from "../core/continued.ts";
import {
  type Agent,
  type BoardLoss,
  type BoardNotice,
  type CardGone,
  type Answer,
  type CheckReopened,
  type CompactionTrigger,
  type InboxEntry,
  type Metrics,
  type MessageAuthor,
  type ConversationEntry,
  type CardTake,
  type ClosedProject,
  type ProjectScan,
  type Question,
  type QuestionGroup,
  type QuestionKind,
  type Result,
  type LateAnswers,
  type Review,
  type ReviewLate,
  type ReviewState,
  type Seen,
  type Service,
  type Session,
  type Undelivered,
  readAgent,
  readInboxEntry,
  readMetrics,
  readPlanHistory,
  readSavedReplies,
  type PlanWindow,
  readConversationEntry,
  readCardTake,
  readProjectScan,
  readQuestion,
  readResult,
  readReview,
  readReviewState,
  readLateAnswers,
  withoutRemoved,
  readClosedProjects,
  readSeen,
  readService,
  readSession,
  SET_ASIDE_KEPT,
  REVIEW_ROUNDS_KEPT,
  latestRoundOpened,
  takesTypedAnswer,
  reviewNote,
  reviewTitle,
  stateBytes,
} from "../core/model.ts";
import { optionsText, readOptionMarks } from "../core/options.ts";
import { applyOps, CHANGE_ID, mapView, readReviewOp, REVIEW_OPS_MAX, type ReviewOp, SENDERS_MAX, type StateView } from "../web/review-ops.js";
import { latestRoundAt, OPTIONS_KEY, parseProgress, REVIEW_PAGE_MAX, REVIEW_PROGRESS_MAX, REVIEW_STATE_MAX, REVIEW_SUMMARY_MAX, lateLine, reviewLine, roundSent, roundUnopened } from "../web/review-rules.js";
import { type Claim, claimFile, claimsIn, ensureDir, isCode, jsonNames, listJson, listNames, LockBusy, moveInto, msLeft, readJson, readPlainText, removeDeadTemps, sleep, stageJson, type StagedWrite, treeBytes, withLock, writeAtomic, writeJson } from "./fsx.ts";
import { type QuestionFolder, StorePaths } from "./paths.ts";
import { changedOnly, type DeskMove, joinNotices, movedCard, nextNotice, type NoticeCard, noticeKey, noticeKeysOf, noticeTitle, readBoardNotice } from "../board/notice.ts";
import type { BoardBack } from "../board/file.ts";
import type { ProcessId } from "../core/protocol.ts";
import { type BoardLosses, isBack, readBoardLosses, settleLoss, withLosses } from "../board/losses.ts";
import { ErrorLog, type ErrorSource, reasonOf } from "./error-log.ts";
import { IMAGE_MAX_BYTES, IMAGE_MAX_MB, IMAGE_TYPES, type ImageExt, imageType } from "../web/image-rules.js";
import { FORMER_PROCESSES_KEPT, sameProcess } from "../web/agent-rules.js";

export type Clock = () => Date;

/** Everything the page shows, plus the files that could not be read (never silently skipped). */
export type Snapshot = {
  projects: ProjectScan[];
  sessions: Session[];
  questions: Question[];
  agents: Agent[];
  results: Result[];
  services: Service[];
  metrics: Metrics[];
  reviews: Review[];
  seen: Seen | undefined;
  problems: string[];
};

/**
 * How the checks run at the end of a session's latest turn (provider hooks that can refuse the end
 * and send it back to work) ended it, as its adapter read it: one refused it (`reopened`); one that
 * had refused it let the turn end without passing (`failing`, with what it said at that end, if
 * anything); one that had refused it let the turn end silently, as when it passes (`passed`); or none
 * refused the turn (`unrefused`, with what a check said at its end, if anything), which does not tell
 * a check that passed from one that never ran, or from one that gave up at once.
 */
/** A process listening for a session's answers (Store.listeners). */
export type Listening = { pid: number; since: string; checks?: true; turn?: true; questions?: string[] };

export type TurnCheck =
  | { outcome: "reopened"; reopened: CheckReopened }
  | { outcome: "failing"; reopened: CheckReopened; said?: string }
  | { outcome: "passed" }
  | { outcome: "unrefused"; said?: string };

/**
 * A change to a review's saved state from its page: its operations (src/web/review-ops.js), in order. `round`: the
 * round the page that made the change shows; a change to a round a newer one replaced is refused (StaleReview).
 * `id` and `sender`, made by the desk page that sends it (one sender, one page as loaded, sending one change at a time,
 * in order), so a change sent again after its answer was lost is applied once: given both, or neither.
 */
export type ReviewChange = { ops: ReviewOp[]; progress?: string; summary?: string; round: number; id?: string; sender?: string };
/** A review as read to show a session, and when it was read (Store.reviewToShow, recordReviewRead). */
export type ShownReview = { review: Review; at: string };

/** The store holds nothing under the id asked for: gone since it was shown, or never there. */
/** The most questions one listener waits for: a dialog asks at most 10. */
const AWAITED_MAX = 20;

export class MissingError extends InputError {
  override name = "MissingError";
}

/** What marking results seen did: how many were marked, those the store no longer holds, those it could not mark and why. */
export type MarkedSeen = { seen: number; missing: string[]; failed: { id: string; error: string }[] };

/** An answer or message from the desk to change after its session took it: it is in its context already. */
export class AlreadyDelivered extends InputError {
  override name = "AlreadyDelivered";
}

/**
 * A message the page sent with an id (`sendId`) its session already has: posted again because its answer was lost,
 * it is delivered already and nothing more is done. `sent` is that message, unless the conversation dropped it since.
 */
export class AlreadySent extends Error {
  override name = "AlreadySent";
  readonly sent: ConversationEntry | undefined;
  constructor(sessionId: string, sendId: string, sent: ConversationEntry | undefined) {
    super(`the message sent as ${sendId} is already in session ${sessionId}'s ${sent ? `conversation, as message ${sent.id}` : "history"}; it is not delivered again`);
    this.sent = sent;
  }
}

/**
 * How an answer or message from the desk goes: `sendId`, the page's id for it (see AlreadySent); `problems`, as
 * `takeInbox`'s for what fails once delivered; `typeIn`, what types it into the session's terminal as the
 * developer's prompt instead of its inbox, when it may (`typeIn` of Store).
 */
export type DeskSend = { sendId?: string | undefined; problems?: string[] | undefined; typeIn?: TypeIn | undefined };

/** An answer or message sent from the desk, as its item; `typedUnsent` when it was typed into the session's terminal but may stand there unsent. */
export type DeskAnswer = Question & { typedUnsent?: true };

/** An answer or message from the desk being edited or deleted from another device, or changing hands: worth trying again. */
export class HeldElsewhere extends InputError {
  override name = "HeldElsewhere";
}

/** A review's line could not reach the session that published it; the message says why. */
export class Undeliverable extends InputError {
  override name = "Undeliverable";
}

/** The saved replies and the revision they are at. */
export type SavedReplies = { replies: string[]; rev: number };

/** The saved replies were saved from an editor opened on an older revision of them (another device saved since). */
export class StaleReplies extends InputError {
  override name = "StaleReplies";
  readonly rev: number;
  constructor(message: string, rev: number) {
    super(message);
    this.rev = rev;
  }
}

/**
 * A desk move written to every session it tells but `sessions`, whose notice of the card waits for its join with
 * one a dead process left claimed: written now, the join would overwrite it. Raised once the others are told.
 */
export class NoticesUntold extends Error {
  override name = "NoticesUntold";
  readonly sessions: readonly string[];
  constructor(move: DeskMove, sessions: readonly string[]) {
    super(`session(s) ${sessions.join(", ")} not told of the desk's move of ${JSON.stringify(move.card)} from ${move.from} to ${move.to}, as the notice of it each keeps waits for its join with one a dead process left claimed: tell them in their terminals`);
    this.sessions = sessions;
  }
}

/**
 * A review was sent from a view of it older than its saved state or its latest round: what the developer
 * saw is not what would be recorded. `round`: its latest round, when the view showed an earlier one.
 */
export class StaleReview extends InputError {
  override name = "StaleReview";
  readonly rev: number;
  readonly round: number | undefined;
  constructor(message: string, rev: number, round?: number) {
    super(message);
    this.rev = rev;
    this.round = round;
  }
}

/** The developer closed the review: nothing is kept for it from a page any more (late answers). */
export class ReviewClosed extends InputError {
  override name = "ReviewClosed";
}

/**
 * The signals naming the review a page continues disagree (its agent-desk-round-of tag, its title,
 * --round-of, --new): nothing is published, as either reading would put answers on the wrong review.
 */
export class RoundConflict extends InputError {
  override name = "RoundConflict";
}

/** Fields to merge into an agent; one given as undefined is removed from it. */
export type AgentFields = { [K in keyof Omit<Agent, "sessionId" | "name">]?: Agent[K] | undefined };

export type NewSession = Pick<Session, "id" | "provider" | "project"> & Partial<Omit<Session, "id" | "provider" | "project">>;

export type ResultInput = {
  sessionId: string;
  title: string;
  summary?: string;
  status?: "ok" | "failed";
  url?: string;
  /** Paths of image files to copy into the store. */
  images?: { path: string; caption?: string }[];
  /** Indexes into `images` to compare with a slider. */
  compare?: { before: number; after: number };
  assumptions?: string[];
  decisions?: string[];
  checks?: { criterion: string; verification: string }[];
};

export type DecisionQuery = {
  /** A folder (the recorded project it is in, with every project folder inside that) or a project's name. */
  project: { dir: string } | { name: string };
  /** Words that must all occur, ignoring case and accents. */
  search?: string;
  permissions?: boolean;
  /** Also questions closed without an answer (dismissed, or the session moved on). */
  unanswered?: boolean;
  limit: number;
};

export type DecisionSession = { id: string; title?: string; project: Session["project"] };

/** An answered question, or the decisions a session reported with a result. `at`: when it was decided. */
export type Decision =
  | { source: "question"; at: string; session: DecisionSession; question: Question }
  | { source: "result"; at: string; session: DecisionSession; result: Result };

/** How long a question asked during a turn waits for that turn's end before it shows anyway. */
const WRITING_MAX_MS = 5 * 60_000;
/**
 * How long an item an end replaced waits for that end's outcome, and one a refused end asked for the turn's
 * next end, past the later of its marking and the session's last tool call: a round of checks (Stop hooks)
 * ends well within it, and a turn going on calls tools; a session that does neither (interrupted, which
 * fires no Stop) shows it again.
 */
const HELD_MAX_MS = 10 * 60_000;

/** One file or folder of the archive, with its bytes. */
type ArchivedFile = { readonly file: string; readonly bytes: number };
/** What goes from the archive together, record first, with when it was archived (ms) and its bytes. */
type ArchiveEntry = { readonly files: readonly [ArchivedFile, ...ArchivedFile[]]; readonly at: number; readonly bytes: number };
/** What became of what was sent to archive/: moved there, gone before (nothing to move), or kept where it was (reported). */
type ArchiveMove = "moved" | "gone" | "kept";
/** What `deleteFromArchive` deletes: what was archived before a time, past a size, or both; never neither. */
export type ArchiveLimits = { archivedBefore: Date; maxBytes?: number } | { archivedBefore?: Date; maxBytes: number };
/** A folder's merge into the one archived before under its name failed partway: what of it moved stays there. */
class MergeFailed extends Error {}
/** archive/ and its folders down to one: all folders of their own, one missing (made when needed), or the first that is not. */
type ArchiveFolders = "own" | "missing" | { readonly at: string; readonly symlink: boolean };

/**
 * When an archived file or folder was archived: the later of its mtime, which `moveToArchive` sets then,
 * and its ctime, which every change sets and nothing sets back (for one archived before the mtime was set, the move).
 */
const archivedAt = (stat: fs.Stats) => Math.max(stat.mtimeMs, stat.ctimeMs);

/** The problem of a path of the archive that is a symlink or a file where a folder of its own must be. */
function notAnArchiveFolder(at: string, symlink: boolean, consequence: string): string {
  return `${at}: ${symlink ? "a symlink" : "not a folder"}, so ${consequence}: the archive must stay inside the store; make it a folder of its own`;
}

/** The ids of the records a folder holds, read or not. */
function recordIds(dir: string): string[] {
  return listJson(dir)
    .map((n) => n.slice(0, -".json".length))
    .filter((n) => ID_PATTERN.test(n));
}

type ReadRecord = { ino: bigint; size: bigint; mtimeNs: bigint; value: unknown };
type FsStamp = { ino: bigint; mtimeNs: bigint; ctimeNs: bigint };
/**
 * A folder's times have the clock's coarse granularity, so a change within the same tick as the last one
 * may keep them: only a folder quiet this long before it was listed is trusted unchanged while they are.
 */
const FOLDER_QUIET_NS = 5_000_000_000n;

const sameStamp = (a: FsStamp, b: FsStamp) => a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** Images a live record shows; `sessionId`, the session they were sent to, when its end lets them go. */
type ImageShowing = { readonly sessionId?: string; readonly images: readonly string[] };
/** A store folder with a record that cannot be read, of `sessionId`'s when the folder says. */
type UnreadableShowings = { readonly dir: string; readonly sessionId?: string };

/** What a pass did not do because the folders named hold a record that cannot be read. */
function cannotTellWhatShows(notDone: string, unreadable: readonly UnreadableShowings[]): string {
  return `${notDone}: ${unreadable.map((u) => u.dir).join(", ")} cannot be read whole, and what cannot be read may still show one; fix or remove the files named`;
}

/**
 * The session ended before `before`: by its record (`endedAt`, on a session `ended`) or, its process
 * gone, from when the desk first found it gone (`goneSince`); never from its last write (`updatedAt`).
 */
function endedBefore(s: Session, before: string): boolean {
  const at = stoppedAt(s);
  return sessionFinished(s) && at !== undefined && at < before;
}

/** Frozen all the way down: a record read once is shared by every later read, so no caller may change it. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

export class Store {
  readonly paths: StorePaths;
  /** Where the failures of the server, the page, the CLI and the hooks are kept (`logs/errors.log`). */
  readonly errors: ErrorLog;
  private readonly now: Clock;
  private readonly runBy: ErrorSource;
  /** reviewAlertsSince as last read, with the file it was read from: read again once that file changes. */
  private alertsSince: { since: string; file: FsStamp } | undefined;
  /** reviewAlertsSince while its file cannot be read: the cut-off read before, else when it was first found so (the desk's start, if it was then). */
  private alertsFallback: string | undefined;
  /**
   * Records read before, by folder and file name, reused while their file is unchanged, and the whole
   * folder's while it is (`folder`: read with no failure and quiet then) (readAll).
   */
  private readonly readCache = new Map<string, { reader: unknown; files: Map<string, ReadRecord>; folder?: FsStamp }>();

  /** `runBy`: the process this store runs in, named in the log for the failures the store itself reports. */
  constructor(home: string, now: Clock = () => new Date(), runBy: ErrorSource = "server") {
    this.paths = new StorePaths(home);
    this.errors = new ErrorLog(this.paths);
    this.runBy = runBy;
    this.now = now;
    ensureDir(this.paths.home);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  /** `claimFile`, its name dated by this store's clock, the one that judges a claim abandoned. */
  private claim(file: string, tag: string, from = file): string | undefined {
    return claimFile(file, tag, from, this.now().getTime());
  }

  // ── Secret ──────────────────────────────────────────────────────────────

  /** Per-install secret required by every state-changing HTTP request. */
  secret(): string {
    const file = this.paths.secret;
    return withLock(file, () => {
      try {
        const existing = fs.readFileSync(file, "utf8").trim();
        if (/^[0-9a-f]{64}$/.test(existing)) return existing;
        throw new Error(`${file}: malformed secret; delete the file and restart the desk to create a new one`);
      } catch (error) {
        if (!isCode(error, "ENOENT")) throw error;
      }
      const created = randomBytes(32).toString("hex");
      writeAtomic(file, `${created}\n`);
      return created;
    });
  }

  // ── Sessions ────────────────────────────────────────────────────────────

  getSession(sessionId: string): Session | undefined {
    const file = this.paths.session(sessionId);
    const raw = readJson(file);
    return raw === undefined ? undefined : readSession(raw, file);
  }

  /**
   * Creates the session or merges `fields` into it; a process given is running now, so it is no longer gone. A
   * process other than the one recorded, or the same one once the session had ended there (resumed in the process
   * it ran in), is stamped with when the session began running in it (`since`); only a process other than the one
   * recorded, both with a start time, makes the one it ran in before join its `formerProcesses`. `began` says the
   * provider knows the session began running now, as when it resumes in the process it never left.
   */
  upsertSession(input: NewSession, options: { readonly began?: boolean } = {}): Session {
    const file = this.paths.session(input.id);
    return withLock(file, () => {
      const at = this.stamp();
      const current = this.getSession(input.id);
      const was = current?.process;
      const now = input.process;
      const stays = was !== undefined && now !== undefined && was.pid === now.pid && was.start === now.start;
      const began = !stays || current?.state === "ended" || options.began === true;
      const left = was?.start !== undefined && now?.start !== undefined && !stays ? { pid: was.pid, start: was.start } : undefined;
      const kept = (p: ProcessId) => !sameProcess({ process: p }, input) && (left === undefined || !sameProcess({ process: p }, { process: left }));
      const next = readSession(
        compact({
          ...current,
          ...input,
          process: now === undefined ? was : { ...now, since: now.since ?? (began ? at : was?.since) },
          formerProcesses: left === undefined ? current?.formerProcesses : [...(current?.formerProcesses ?? []).filter(kept), left].slice(-FORMER_PROCESSES_KEPT),
          goneSince: now === undefined ? (input.goneSince ?? current?.goneSince) : undefined,
          state: input.state ?? current?.state ?? "working",
          startedAt: current?.startedAt ?? input.startedAt ?? at,
          updatedAt: at,
        }),
        file,
      );
      writeJson(file, next);
      return next;
    });
  }

  updateSession(sessionId: string, change: (s: Session) => Session): Session {
    return this.withSession(sessionId, (current, write) => write(change(current)));
  }

  /** Runs `fn` under the session's lock with its record, and `write` to save a changed one. */
  private withSession<T>(sessionId: string, fn: (current: Session, write: (next: Session) => Session) => T): T {
    const file = this.paths.session(sessionId);
    return withLock(file, () => {
      const current = this.getSession(sessionId);
      if (!current) throw new InputError(`no session ${sessionId} in the store; it registers when its first hook runs`);
      return fn(current, (next) => {
        const saved = readSession({ ...next, updatedAt: this.stamp() }, file);
        writeJson(file, saved);
        return saved;
      });
    });
  }

  /** The developer read the session's conversation on the desk: its last message is no longer new. */
  markSessionRead(sessionId: string): Session {
    return this.updateSession(sessionId, (s) => ({ ...s, readAt: this.stamp() }));
  }

  /** The developer wants to come back to it: its last message is new again, until it is opened. */
  markSessionUnread(sessionId: string): Session {
    return this.updateSession(sessionId, ({ readAt: _readAt, ...s }) => s);
  }

  /**
   * The developer forgets a session that ended or whose process is gone: it leaves the desk now.
   * It is marked ended and read, what it still asked is dismissed (answers waiting in its inbox
   * included), and its results not seen yet are marked seen; its record, decisions and results stay
   * for the history, until the archive takes them. Refused for a session still running. Only what
   * existed when it was forgotten is closed, and running it again finishes what a failure left.
   */
  forgetSession(sessionId: string, problems?: string[]): { session: Session; dismissed: number; seen: number } {
    let at = "";
    const session = this.updateSession(sessionId, (s) => {
      if (!sessionFinished(s)) throw new InputError(`session ${sessionId} is still running; end it first, then forget it`);
      at = this.stamp();
      const { endedAsking: _endedAsking, ...rest } = s;
      return { ...rest, state: "ended", endedAt: s.endedAt ?? at, readAt: at };
    });
    const before = (iso: string) => iso <= at;
    const dismissed = [
      ...this.withdrawInbox(sessionId, undefined, problems),
      ...this.closeOpen(sessionId, { status: "dismissed", which: (q) => before(q.askedAt) }),
    ];
    this.settleNotices(sessionId, problems);
    const unseen = this.listResults().filter((r) => r.sessionId === sessionId && !r.seenAt && before(r.at));
    for (const r of unseen) this.markResultSeen(r.id);
    return { session, dismissed: dismissed.length, seen: unseen.length };
  }

  listSessions(problems?: string[]): Session[] {
    return this.readAll(this.paths.sessionsDir, readSession, problems).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // ── Questions ───────────────────────────────────────────────────────────
  // Open questions live in questions/open/, closed ones in questions/closed/, so hooks that only
  // need what is open never read the whole history.

  getQuestion(questionId: string): Question | undefined {
    // closed/ again last: a question closed between the two reads is in neither (changeQuestion writes before it removes).
    for (const where of ["closed", "open", "closed"] as const) {
      const file = this.paths.question(questionId, where);
      const raw = readJson(file);
      if (raw !== undefined) return readQuestion(raw, file);
    }
    return undefined;
  }

  /**
   * Every copy read of the questions in both folders, and the folders with one that cannot be read. open/ is read again
   * last: a question opened again between the two reads is in neither (changeQuestion writes before it removes).
   */
  private questionCopies(problems?: string[]): { copies: { where: QuestionFolder; question: Question }[]; unreadable: Set<QuestionFolder> } {
    const copies: { where: QuestionFolder; question: Question }[] = [];
    const unreadable = new Set<QuestionFolder>();
    const said = new Set<string>();
    for (const where of ["open", "closed", "open"] as const) {
      const found = problems && [];
      for (const question of this.readAll(this.paths.questionDir(where), readQuestion, found)) copies.push({ where, question });
      for (const problem of found ?? []) (said.add(problem), unreadable.add(where));
    }
    problems?.push(...said);
    return { copies, unreadable };
  }

  ask(input: { sessionId: string; kind: QuestionKind; text: string; context?: string; after?: string; options?: string[]; optionDescriptions?: string[]; dialog?: boolean; overInput?: boolean; several?: boolean; group?: QuestionGroup; writing?: boolean; checkFailing?: boolean }): Question {
    this.requireSession(input.sessionId);
    const question = readQuestion({
      id: newId("q"),
      sessionId: input.sessionId,
      kind: input.kind,
      text: input.text,
      context: input.context,
      after: input.after,
      options: input.options ?? [],
      optionDescriptions: input.optionDescriptions,
      askedAt: this.stamp(),
      status: "open",
      dialog: input.dialog || undefined,
      overInput: input.overInput || undefined,
      several: input.several || undefined,
      group: input.group,
      writing: input.writing || undefined,
      checkFailing: input.checkFailing || undefined,
    });
    writeJson(this.paths.question(question.id, "open"), question);
    return question;
  }

  /** The session's turn ended: what it asked during the turn is complete, and can be shown. */
  releaseQuestions(sessionId: string, problems?: string[]): void {
    for (const q of this.openQuestions(sessionId, problems)) {
      if (q.writing) this.changeQuestion(q.id, ({ writing: _writing, ...rest }) => rest);
    }
  }

  /**
   * Questions not to be shown yet, and only while their session is live: those still being written (a
   * turn that never ends must not hide what it asked: past a few minutes it shows as it is), those a
   * later end of the turn replaces once it stands (`replacedAt`), and those the turn went on past
   * (`wentOnAt`: asked at an end a check refused or a desk message delivered at it sent on, or one that
   * end was to replace), which show again when the turn ends again; both also once the session has
   * been quiet for HELD_MAX_MS since its last activity or that mark, with the turn unsettled.
   */
  heldQuestions(now = this.now().getTime(), problems?: string[]): Set<string> {
    return heldOf(this.listSessions(problems), this.openQuestions(undefined, problems), now);
  }

  /**
   * The end of the session's turn asked again what its open items `which` picks ask: they are replaced
   * once that end stands (settleReplacement), and held from Needs you until then, so an end a check
   * refuses loses none.
   */
  replaceOnceStands(sessionId: string, which: (q: Question) => boolean, problems?: string[]): void {
    const at = this.stamp();
    for (const q of this.openQuestions(sessionId, problems)) {
      if (which(q)) this.changeQuestion(q.id, (cur) => (cur.status === "open" ? { ...cur, replacedAt: at } : cur));
    }
  }

  /**
   * Settles the replacement an end of the session's turn left waiting (replaceOnceStands): the end
   * stood, and the items it replaced are dismissed, while those the turn went on past (`wentOnAt`, at a
   * refusal or a desk message delivered at an end) lose the mark, the turn being over; or a check
   * refused it, and they stay open, while the waiting item that end asked, the same question again,
   * goes as a duplicate.
   * Every end settles the marks before it at its Stop, so the marks open are all the latest end's.
   */
  settleReplacement(sessionId: string, stands: boolean, problems?: string[]): Question[] {
    const replaced = (q: Question) => q.replacedAt !== undefined;
    if (stands) {
      const dismissed = this.closeOpen(sessionId, compact({ which: replaced, status: "dismissed" as const, problems }));
      for (const q of this.openQuestions(sessionId, problems)) {
        if (q.wentOnAt !== undefined) this.changeQuestion(q.id, ({ wentOnAt: _went, ...rest }) => rest);
      }
      return dismissed;
    }
    const kept = this.openQuestions(sessionId, problems).filter(replaced);
    const ended = this.getSession(sessionId)?.turnEndedAt;
    if (kept.length > 0 && ended !== undefined) this.closeOpen(sessionId, compact({ which: askedAtEnd(ended), status: "dismissed" as const, problems }));
    return kept.map((q) => this.changeQuestion(q.id, ({ replacedAt: _replaced, ...rest }) => rest));
  }

  /**
   * The session's turn went on past its end at `ended` (a check refused it, or a message from the desk
   * delivered at it sent it on): the waiting items that end asked, those it was to replace (a refusal
   * keeps them) and those an earlier refusal of this turn held are held from Needs you until the turn
   * ends again. Safe to repeat.
   */
  holdWentOn(sessionId: string, ended: string | undefined, problems?: string[]): void {
    // Marked with the end it concerns, so any later end releases it, also one recorded while this runs.
    const mark = ended ?? this.stamp();
    const holds = (q: Question) => askedAtEnd(mark)(q) || (plainWaiting(q) && (q.wentOnAt !== undefined || q.replacedAt !== undefined));
    for (const q of this.openQuestions(sessionId, problems)) {
      if (holds(q)) this.changeQuestion(q.id, (cur) => (cur.status === "open" ? { ...cur, wentOnAt: mark } : cur));
    }
  }

  openQuestions(sessionId?: string, problems?: string[]): Question[] {
    return this.readAll(this.paths.questionDir("open"), readQuestion, problems)
      .filter((q) => q.status === "open" && (sessionId === undefined || q.sessionId === sessionId))
      .sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  }

  listQuestions(problems?: string[]): Question[] {
    const byId = new Map<string, Question>();
    // A question moving between the two folders can be in both: its closed copy wins, as in getQuestion.
    for (const { where, question } of this.questionCopies(problems).copies) if (where === "closed" || !byId.has(question.id)) byId.set(question.id, question);
    return [...byId.values()].sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  }

  private changeQuestion(questionId: string, change: (q: Question) => Question): Question {
    return withLock(this.paths.questionLock(questionId), () => {
      const current = this.getQuestion(questionId);
      if (!current) throw new InputError(`no question ${questionId} in the store`);
      const where = (q: Question) => (q.status === "open" ? "open" : "closed");
      const next = readQuestion(change(current), this.paths.question(questionId, where(current)));
      writeJson(this.paths.question(questionId, where(next)), next);
      // Whatever folder it was read in: a process that died between these two steps left its copy in both.
      fs.rmSync(this.paths.question(questionId, where(next) === "open" ? "closed" : "open"), { force: true });
      return next;
    });
  }

  /**
   * The session moved on (the developer typed in its terminal, a tool ran, the session ended):
   * every open item of that session is closed. `answer` is recorded on questions it answers, marked
   * `probable` when it is only what the developer wrote next.
   */
  closeOpen(
    sessionId: string,
    how: { answer?: string; probable?: boolean; kinds?: readonly QuestionKind[]; which?: (q: Question) => boolean; status?: "answered" | "dismissed"; problems?: string[] },
  ): Question[] {
    const closed: Question[] = [];
    // One time for all one event closes, so the questions one reply closed are told by it.
    const at = this.stamp();
    for (const q of this.openQuestions(sessionId, how.problems)) {
      if (how.kinds && !how.kinds.includes(q.kind)) continue;
      if (how.which && !how.which(q)) continue;
      closed.push(
        this.changeQuestion(q.id, (cur) => {
          if (cur.status !== "open") return cur;
          const status = how.status ?? "answered";
          const answer: Answer | undefined =
            status === "answered" && how.answer !== undefined && cur.kind !== "permission"
              ? compact({ text: bounded(how.answer), at, via: "terminal" as const, probable: how.probable || undefined })
              : undefined;
          return compact({ ...cur, status, closedAt: at, answer });
        }),
      );
    }
    return closed;
  }

  /** Adds what the session said after a question it asked, unless something is already said around it. */
  addAfter(questionId: string, after: string): Question {
    return this.changeQuestion(questionId, (q) => (q.context === undefined && q.after === undefined && after.trim() !== "" ? { ...q, after } : q));
  }

  dismiss(questionId: string): Question {
    return this.changeQuestion(questionId, (q) => (q.status === "open" ? { ...q, status: "dismissed", closedAt: this.stamp() } : q));
  }

  /**
   * Records how the checks ended the session's latest turn (TurnCheck), once they finished
   * (`checkedAt`, when known): a turn end recorded after that is a newer one, which this reading no
   * longer concerns, and nothing is recorded. Reopened, the session works again with the refusals
   * counted on it, and the items that end was to replace stay, held with a waiting item it asked
   * until the turn ends again (holdWentOn): the turn goes on, which is activity, as a prompt is. Any other outcome lets the end stand:
   * the items it replaced go (settleReplacement). Failing, the turn is over: the count goes, and the
   * developer gets a waiting item saying the check still fails (replacing one still open), answered like any waiting session. Passed, what a failing check left
   * is gone: the count, and an item asked before this turn ended. Unrefused, only the count goes: a
   * turn no check refused may be one where the check never ran, so an item stays until the developer
   * answers or a newer failure replaces it; what a check said at this end, which may come from another
   * check, goes after it. Returns the item asked, if any.
   */
  recordTurnCheck(sessionId: string, check: TurnCheck, how: { checkedAt?: string; problems?: string[] } = {}): Question | undefined {
    const { checkedAt, problems } = how;
    // A newer end records its turnEndedAt under this lock before it marks or asks: every mark and waiting
    // item from this end on is this end's. The session is written last, so a failed reading can be repeated.
    const session = this.withSession(sessionId, (s, write) => {
      if (checkedAt !== undefined && s.turnEndedAt !== undefined && s.turnEndedAt > checkedAt) return undefined;
      const goesOn = check.outcome === "reopened" && s.state !== "ended";
      if (goesOn) this.holdWentOn(sessionId, s.turnEndedAt, problems);
      this.settleReplacement(sessionId, check.outcome !== "reopened", problems);
      const { checkReopened: _reopened, ...rest } = s;
      return write(goesOn ? { ...rest, state: "working", activityAt: this.stamp(), checkReopened: check.reopened } : rest);
    });
    if (session === undefined || check.outcome === "reopened") return undefined;
    const ended = session.turnEndedAt ?? session.updatedAt;
    if (check.outcome === "unrefused") {
      const said = check.said?.trim();
      if (said) for (const q of this.openQuestions(sessionId, problems)) if (q.checkFailing) this.changeQuestion(q.id, (cur) => (cur.status === "open" ? withLater(cur, said) : cur));
      return undefined;
    }
    const stale = (q: Question) => q.checkFailing === true && (check.outcome === "failing" || q.askedAt < ended);
    this.closeOpen(sessionId, compact({ which: stale, status: "dismissed" as const, problems }));
    if (check.outcome === "passed" || session.state === "ended") return undefined;
    const { reason } = check.reopened;
    return this.ask({ sessionId, kind: "waiting", text: bounded(check.said?.trim() || headline(reason)), context: reason, checkFailing: true });
  }

  /**
   * Records how the session understood the answer of the turn now running: the latest one given
   * since its previous turn ended. An older answer is never taken for it.
   */
  interpret(sessionId: string, interpretation: string): Question {
    const session = this.getSession(sessionId);
    if (!session) throw new InputError(`no session ${sessionId} in the store; it registers when its first hook runs`);
    const since = session.turnEndedAt ?? session.lastMessage?.at ?? session.startedAt;
    const answered = this.readAll(this.paths.questionDir("closed"), readQuestion)
      .filter((q) => q.sessionId === sessionId && q.answer !== undefined)
      .sort((a, b) => (a.answer?.at ?? "").localeCompare(b.answer?.at ?? ""));
    const latest = answered.at(-1);
    if (!latest?.answer || latest.answer.at <= since) {
      const before = latest ? `: the latest answer, to ${JSON.stringify(headline(latest.text))}, was given before this turn began` : "";
      throw new InputError(`no question was answered this turn${before}; the interpretation was not recorded`);
    }
    return this.changeQuestion(latest.id, (q) => ({ ...q, interpretation }));
  }

  /**
   * The session says the developer's reply did not answer what it asked: the question opens again, in
   * its place among the open ones (by when it was asked), and the reply is set aside (it stays in the
   * conversation, and in `setAside`), never kept as its answer, so it is no decision. Without
   * `questionId`: the questions the session's latest answer closed, refused when that answer is
   * certain. A question already open is left as it is, so running it again changes nothing.
   */
  unanswered(sessionId: string, questionId?: string): { reopened: Question[]; alreadyOpen: Question[] } {
    this.requireSession(sessionId);
    const targets = questionId === undefined ? this.lastReplied(sessionId) : [this.replied(sessionId, questionId)];
    const reopened: Question[] = [];
    const alreadyOpen: Question[] = [];
    for (const target of targets) {
      if (target.status === "open") {
        alreadyOpen.push(target);
        continue;
      }
      const reply = target.answer;
      let opened = false;
      const now = this.changeQuestion(target.id, (cur) => {
        if (cur.status === "open") return cur; // opened again meanwhile, or never closed
        if (!holdsAnswer(cur, reply?.at)) {
          throw new InputError(`question ${cur.id} was ${cur.answer === undefined ? cur.status : "answered again"} while this ran, so nothing changed; run it again if its answer now is not one either`);
        }
        opened = true;
        const { answer, closedAt: _closed, interpretation: _understood, ...rest } = cur;
        return { ...rest, status: "open", setAside: [...(cur.setAside ?? []), answer].slice(-SET_ASIDE_KEPT) };
      });
      (opened ? reopened : alreadyOpen).push(now);
    }
    return { reopened, alreadyOpen };
  }

  /** A question of the session named to be opened again: any answer it has, certain or not, is set aside. */
  private replied(sessionId: string, questionId: string): Question {
    const q = this.getQuestion(questionId);
    if (!q || q.sessionId !== sessionId) throw new InputError(`no question ${questionId} of session ${sessionId} in the store`);
    if (q.status === "open") return q;
    if (q.kind === "permission") throw new InputError(`question ${questionId} is a permission prompt: its answer is whether the tool ran, and cannot be set aside`);
    if (q.review) throw new InputError(`question ${questionId} holds the answers of review ${q.review.id}, sent from the desk: it is no question to open again; read them with agent-desk review ${q.review.id}`);
    if (q.answer === undefined) throw new InputError(`question ${questionId} was closed without an answer (${q.status}); there is no reply to set aside`);
    return q;
  }

  /**
   * The questions the session's latest answer closed, while that answer is probable; the question set
   * aside last instead, when no answer came since (it is open already).
   */
  private lastReplied(sessionId: string): Question[] {
    const replyAt = (q: Question) => (q.status === "open" ? q.setAside?.at(-1)?.at : q.answer?.at);
    const mine = this.listQuestions().filter((q) => q.sessionId === sessionId && q.kind !== "permission" && !q.review && replyAt(q) !== undefined);
    const latest = mine.sort((a, b) => (replyAt(a) ?? "").localeCompare(replyAt(b) ?? "")).at(-1);
    if (!latest) throw new InputError(`session ${sessionId} has no answered question to open again`);
    const answer = latest.answer;
    if (latest.status === "open" || answer === undefined) return [latest];
    if (!answer.probable) {
      const where = answer.via === "desk" ? "on the desk" : "in the session's own dialog";
      throw new InputError(`the latest answer, to question ${latest.id} (${JSON.stringify(headline(latest.text))}), was given to that very question ${where}, so it stays; to open it again all the same, name it: --question ${latest.id}`);
    }
    return mine.filter((q) => q.status === "answered" && q.answer?.probable && q.answer.at === answer.at && q.answer.text === answer.text);
  }

  // ── Answers from the desk ───────────────────────────────────────────────

  /**
   * Closes an open question with the developer's answer and puts it in the session's inbox,
   * exactly as typed. Refused unless the session takes it now (`acceptsMessages`; a permission prompt
   * or a choice dialog, only while a hook waits for that very question), so an answer never waits in
   * an inbox to reach a later, unrelated turn. If the inbox write fails the question is reopened.
   * It settles nothing of what the session's latest end replaced: it reaches the session
   * also while a check refuses that end, so the next end or prompt tells how that end went.
   * Delivered, what only labels it fails into `problems` (raised without them). Sent with an id the
   * session's conversation holds already, it is refused with `AlreadySent`, before any other check.
   */
  answerFromDesk(questionId: string, text: string, images: string[] = [], how: DeskSend = {}): DeskAnswer {
    const q = this.getQuestion(questionId);
    if (!q) throw new InputError(`no question ${questionId} in the store`);
    return this.once(q.sessionId, how, () => this.settle(questionId, text, images, how));
  }

  /**
   * Runs `send` unless the session has a message sent with `how.sendId` already (`AlreadySent`), in its
   * conversation or, for one older than all it keeps, as the answer of the item each one leaves: checked and
   * delivered under one lock, so two posts of one message deliver it once. An item whose message the conversation
   * should still hold and does not was never delivered (a delivery cut short).
   * A delivery that fails takes its message back (`deliver`), so its id is not held after.
   */
  private once<T>(sessionId: string, how: DeskSend, send: () => T): T {
    if (how.sendId === undefined) return send();
    const wanted = sendId(how.sendId, "sendId");
    return withLock(this.paths.sendsLock(sessionId), () => {
      const messages = this.listMessages(sessionId, how.problems);
      const sent = messages.find((m) => m.sendId === wanted);
      const oldest = messages[0]?.at ?? "";
      const answered = (q: Question) => q.sessionId === sessionId && [q.answer, ...(q.setAside ?? [])].some((a) => a?.sendId === wanted && a.at < oldest);
      if (sent || this.listQuestions(how.problems).some(answered)) throw new AlreadySent(sessionId, wanted, sent);
      return send();
    });
  }

  /** `answerFromDesk`; `message` when the item only carries a message to a session that asked nothing. */
  private settle(questionId: string, text: string, images: string[], how: DeskSend & { message?: boolean }): DeskAnswer {
    if (text.trim() === "" && images.length === 0) throw new InputError("the answer is empty");
    for (const image of images) if (!this.imageFile(image)) throw new InputError(`no image ${image} in the store; attach it again`);
    const attached = images.length > 0 ? images : undefined;
    let before: Question | undefined;
    const answered = this.changeQuestion(questionId, (q) => {
      if (q.status !== "open") throw new InputError(`question ${questionId} is already ${q.status}`);
      const byHook = q.kind === "permission" || q.dialog === true;
      if (attached && byHook) throw new InputError("a permission prompt or a choice dialog takes text only; remove the images");
      // Only the hook waiting for this permission prompt or dialog takes its answer from the inbox; nothing else hands it over.
      if (byHook && !this.awaits(q.sessionId, q.id)) throw new InputError(`question ${questionId} is settled only while the session's hook waits for it; answer in its terminal`);
      if (!this.acceptsMessages(q.sessionId)) throw new InputError("the session is not taking answers from the desk right now; answer in its terminal");
      before = q;
      const at = this.stamp();
      return { ...q, status: "answered", closedAt: at, answer: compact({ text, at, via: "desk" as const, images: attached, sendId: how.sendId }) };
    });
    let unsent: boolean;
    try {
      unsent = this.deliver(answered, text, attached, how.message === true, how);
    } catch (error) {
      const original = before;
      try {
        if (original) this.changeQuestion(questionId, () => original);
      } catch (rollback) {
        throw new AggregateError([error, rollback], `could not deliver the answer to session ${answered.sessionId}, nor reopen question ${questionId}`);
      }
      throw new Error(`could not deliver the answer to session ${answered.sessionId}; the question is open again`, { cause: error });
    }
    // Mid-turn it reaches the session at its next step, as a message does; a hook's answer is no message.
    if (answered.kind !== "permission" && !answered.dialog && this.getSession(answered.sessionId)?.state === "working") {
      try {
        this.noteSentWhileWorking(answered.sessionId, text, answered.answer?.at);
      } catch (error) {
        // Delivered and recorded: failing now would have the developer send it again.
        const problem = `the answer to question ${questionId} reached session ${answered.sessionId}, but marking it as sent while it worked failed: ${(error as Error).message}`;
        if (!how.problems) throw new Error(problem, { cause: error });
        how.problems.push(problem);
      }
    }
    return unsent ? { ...answered, typedUnsent: true } : answered;
  }

  /**
   * Puts `text` in the session's conversation as the developer's message from the desk, with the page's
   * `sendId` for it, then types it into the session's terminal as theirs when `how.typeIn` may (`typeIn`), or
   * else puts it in the session's inbox as the answer to `question` (`asMessage`: as a message, when
   * `question` only carries it): one or the other, never both. On failure nothing is left behind. True when it
   * was typed but may stand in the terminal unsent.
   */
  private deliver(question: Question, text: string, images: string[] | undefined, asMessage: boolean, how: DeskSend): boolean {
    let message: ConversationEntry | undefined;
    let written = false;
    try {
      message = this.addEntry(compact({ sessionId: question.sessionId, from: "developer" as const, text, via: "desk" as const, images, sendId: how.sendId }));
      const typed = this.typeIn(question, text, images, how);
      if (typed === "unconfirmed") this.markTyping(message, "typedUnsent", how);
      if (typed === "typed" || typed === "unconfirmed") return typed === "unconfirmed";
      if (typed === "line-busy") message = this.markTyping(message, "lineBusy", how);
      const entry: InboxEntry = compact({ questionId: question.id, question: question.text, answer: text, at: question.closedAt ?? this.stamp(), images, message: asMessage || undefined, messageId: message.id });
      // What an earlier answer to it left set aside unreadable is not this one's: an edit must not say this one never arrived.
      fs.rmSync(rejectedPath(this.paths.inboxEntry(question.sessionId, question.id)), { force: true });
      writeJson(this.paths.inboxEntry(question.sessionId, question.id), entry);
      written = true;
      this.syncInboxMarker();
      return false;
    } catch (error) {
      // Its conversation must not show as sent what never reached the session.
      try {
        if (written) fs.rmSync(this.paths.inboxEntry(question.sessionId, question.id), { force: true });
        if (message) this.takeBackMessage(message);
      } catch (rollback) {
        throw new AggregateError([error, rollback], `could not deliver to session ${question.sessionId}, nor take back what was written`);
      }
      throw error;
    }
  }

  /**
   * Types the answer into the session's terminal as the developer's own prompt (security-keys.md) when
   * `how.typeIn` may, and says how it went (`unconfirmed`: a key may have gone, so it is not delivered again, but
   * it may stand there unsent); never raises, so what may have reached the terminal is never put in the inbox
   * too. Only text (images go as its adapter attaches them), never to a permission prompt, a choice dialog or a
   * form shown over the terminal's input line, nor while the session has one of those open (what is typed would
   * go to it), and only while nothing waits in the session's inbox, which would reach it after this one. The
   * session marks it typed before the first key (`deskTyped`), so its adapter tells the prompt it arrives as
   * from one the developer typed (`takeDeskTyped`).
   */
  private typeIn(question: Question, text: string, images: string[] | undefined, how: DeskSend): Typed | "unconfirmed" {
    const sid = question.sessionId;
    const overInput = (q: Question) => q.kind === "permission" || q.dialog === true || q.overInput === true;
    if (!how.typeIn || images !== undefined || overInput(question)) return "not-typed";
    if (this.listQuestions(how.problems).some((q) => q.sessionId === sid && q.status === "open" && overInput(q))) return "not-typed";
    const session = this.getSession(sid);
    const dir = this.paths.sessionInbox(sid);
    const names = listNames(dir);
    if (!session || jsonNames(names).length > 0 || claimsIn(dir, names, CLAIMS).length > 0) return "not-typed";
    let mark: string | undefined;
    const unmark = () => {
      if (mark === undefined) return;
      try {
        this.updateSession(sid, (s) => withoutTyped(s, (t) => t.at === mark && t.text === text));
      } catch (error) {
        this.told(how, `the mark of a text the desk did not type into session ${sid}'s terminal could not be removed, so a prompt typed there as ${JSON.stringify(text.slice(0, 80))} before its turn's end and ${DESK_TYPED_MS / 60_000} minutes more is taken as the desk's: ${reasonOf(error)}`);
      }
    };
    try {
      const typed = how.typeIn(session, text, () => {
        const at = this.stamp();
        this.updateSession(sid, (s) => ({ ...s, deskTyped: [...(s.deskTyped ?? []), { text, at }].slice(-DESK_TYPED_KEPT) }));
        mark = at;
      });
      if (typed !== "typed") unmark();
      return typed;
    } catch (error) {
      if (error instanceof TypedPartly) {
        this.told(how, `the desk's text for session ${sid}: ${error.message}`);
        return "unconfirmed";
      }
      unmark();
      this.told(how, `the desk's text could not be typed into session ${sid}'s terminal, so it goes as the desk's message: ${reasonOf(error)}`);
      return "not-typed";
    }
  }

  /** A problem met delivering, once what was asked is done: given back with `how.problems`, else to the log. */
  private told(how: DeskSend, problem: string): void {
    if (how.problems) how.problems.push(problem);
    else this.errors.report(this.runBy, problem);
  }

  /**
   * `message` marked with what typing it into its terminal met (`lineBusy`: its input line held text, so it
   * goes as the desk's message; `typedUnsent`: typed, but maybe not sent); when that fails, said and left as it was.
   */
  private markTyping(message: ConversationEntry, mark: "lineBusy" | "typedUnsent", how: DeskSend): ConversationEntry {
    const marked = { ...message, [mark]: true };
    try {
      this.rewriteMessage(marked);
      return marked;
    } catch (error) {
      this.told(how, `message ${message.id} to session ${message.sessionId}: marking ${mark === "lineBusy" ? "that its terminal's input line held text, so it goes as the desk's message," : "that it was typed into its terminal but may stand there unsent"} failed: ${reasonOf(error)}`);
      return message;
    }
  }

  /**
   * Whether `prompt`, which the session's terminal just handed over as the developer's, holds texts the desk
   * typed into it (`deskTyped`, typedRun: one, or several queued together, that it is or ends with): those are
   * taken off the session, and `before`, what the developer typed ahead of them ("" when nothing), is returned;
   * undefined when it holds none. A mark is dropped DESK_TYPED_MS after the session's turn ended since it was
   * typed (or after it was typed, while the session waited), never while the session works with no end since:
   * a message typed mid-turn waits for that turn's next step or end, however long it works.
   */
  takeDeskTyped(sessionId: string, prompt: string): { before: string } | undefined {
    if (!this.getSession(sessionId)?.deskTyped) return undefined;
    let found: { before: string } | undefined;
    const now = this.now().getTime();
    this.updateSession(sessionId, (s) => {
      const live = (s.deskTyped ?? []).filter((t) => {
        const ended = s.turnEndedAt !== undefined && s.turnEndedAt > t.at ? s.turnEndedAt : undefined;
        if (ended === undefined && s.state === "working") return true;
        return now - Date.parse(ended ?? t.at) < DESK_TYPED_MS;
      });
      const run = typedRun(live.map((t) => t.text), prompt);
      found = run && { before: run.before };
      return withoutTyped({ ...s, deskTyped: live }, (_, i) => run !== undefined && i >= run.from && i < run.to);
    });
    return found;
  }

  /** A message or answer to a session while it works is kept on it, to show later whether its turn took it in; `at`, when it was sent. */
  private noteSentWhileWorking(sessionId: string, text: string, at = this.stamp()): void {
    this.updateSession(sessionId, (s) => (s.state === "working" ? { ...s, sentWhileWorking: withSent(s.sentWhileWorking, text, at) } : s));
  }

  /**
   * A message to a session that asked nothing: a reply to its last report while it waits, or a
   * message while it works, which it receives at its next step. It is kept in the history as an
   * answered item whose text is that last report. `how`: as `answerFromDesk`'s.
   */
  messageFromDesk(sessionId: string, text: string, images: string[] = [], how: DeskSend = {}): DeskAnswer {
    const session = this.getSession(sessionId);
    if (!session) throw new InputError(`no session ${sessionId} in the store`);
    return this.once(sessionId, how, () => {
      if (text.trim() === "" && images.length === 0) throw new InputError("the message is empty");
      if (!this.acceptsMessages(sessionId)) throw new InputError("the session is not taking messages from the desk right now; write in its terminal");
      const said = session.lastMessage?.text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).at(-1) ?? "(no message)";
      const item = this.ask({ sessionId, kind: "waiting", text: said.length > 600 ? `…${said.slice(-600)}` : said });
      try {
        return this.settle(item.id, text, images, { ...how, message: true });
      } catch (error) {
        this.dismiss(item.id); // it was only created to carry this message; delivered, it is answered and stays
        throw error;
      }
    });
  }

  /**
   * Claims the answers waiting for a session; each one is returned to exactly one caller. If any
   * claimed entry is unreadable, the readable ones go back to the inbox, the unreadable one is set
   * aside as `.<name>.rejected`, and the error is raised. Entries a process left claimed when it died
   * or stood still are recovered first (`recoverClaims`); what fails there, or in `only`, goes to
   * `problems`, and the rest is taken all the same (raised without them, before anything is taken).
   */
  takeInbox(sessionId: string, only?: (questionId: string) => boolean, problems?: string[]): InboxEntry[] {
    const dir = this.paths.sessionInbox(sessionId);
    let names = listNames(dir);
    if (this.recoverClaims(claimsIn(dir, names, CLAIMS), problems)) names = listNames(dir);
    // Chosen before anything is claimed, so a filter that throws leaves no claim behind.
    const wanted = jsonNames(names).filter((name) => {
      try {
        return !only || only(name.slice(0, -".json".length));
      } catch (error) {
        const problem = new Error(`inbox entry ${path.join(dir, name)}: whether this taker is to take it could not be told, so it stays in the inbox: ${reasonOf(error)}`, { cause: error });
        if (!problems) throw problem;
        problems.push(problem.message);
        return false;
      }
    });
    const claimed: { file: string; claim: string }[] = [];
    for (const name of wanted) {
      const file = path.join(dir, name);
      const claim = this.claim(file, TAKEN);
      if (claim === undefined) continue; // another waiter claimed it first, or the desk holds it to edit
      claimed.push({ file, claim });
    }
    const read: { claim: string; entry: InboxEntry }[] = [];
    for (const c of claimed) {
      try {
        const raw = readJson(c.claim);
        if (raw === undefined) continue; // recovered as abandoned while this process stood still: back for the next taker
        read.push({ claim: c.claim, entry: readInboxEntry(raw, c.file) });
      } catch (error) {
        for (const other of claimed) {
          if (other === c) fs.renameSync(c.claim, rejectedPath(c.file));
          else if (fs.existsSync(other.claim)) fs.renameSync(other.claim, other.file);
        }
        throw error;
      }
    }
    const taken = read.filter((r) => dropClaim(r.claim)).map((r) => r.entry);
    if (claimed.length > 0) this.syncInboxMarker();
    return taken.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** Creates or removes `paths.inboxMarker` to match the inboxes, under a lock so no update is lost. */
  syncInboxMarker(): void {
    const marker = this.paths.inboxMarker;
    withLock(marker, () => {
      // A claimed entry counts too: a delivery hook then runs, and recovers it if its claimer died.
      const pending = this.subdirs(this.paths.inboxDir).some((dir) => {
        const names = listNames(dir);
        return jsonNames(names).length > 0 || claimsIn(dir, names, CLAIMS).length > 0;
      });
      if (pending) fs.writeFileSync(marker, "", { mode: 0o600 });
      else fs.rmSync(marker, { force: true });
    });
  }

  // ── Board notices ───────────────────────────────────────────────────────
  //
  // Every change to `notices/` runs under one lock, `.notices.lock` (underNotices): a notice is read and
  // changed by one process at a time, never claimed by rename. Taken after the board's lock where both are,
  // never before it; nothing under it calls a method that takes it again (withLock is not reentrant).

  /**
   * The developer moved a card on the desk: the notice of each session to be told is updated (nextNotice),
   * removed when the card is back where that session knew it, locked by it. Told: `holder`, the session that
   * held the card before the move, and `move.lock`, the one that holds it after (an undo puts a lock back),
   * each as its lock names it today (lockHolder), while they run; and any session with a notice of that card
   * still pending (a move after a release, an undo), one an older desk's taker still holds claimed included.
   * Called under the board's lock, so the moves of one card reach its notices in order; raises LockBusy when
   * the notices' lock stays taken (the move is then told to nobody, and its caller says so), and NoticesUntold,
   * once the others are told, naming the sessions whose notice waits for its join (`joining`). Returns the
   * sessions left with a notice of the card to read (none for one the move took back where it knew it).
   * `waitMs`: how long to wait for the notices' lock, shorter in a hook (NOTICES_HOOK_WAIT_MS).
   */
  noteBoardMove(move: DeskMove, holder: string | undefined, problems?: string[], waitMs = NOTICES_WAIT_MS): string[] {
    return this.underNotices(waitMs, problems, (run) => {
      const key = noticeKey(move.project, movedCard(move));
      // No notice waits under an id whose conversation went on: passed before this move's are written, and after.
      this.passNoticesOf(run, key);
      // The holder's and the lock's records, read as getSession reads them: one that cannot be read fails the telling.
      const session = this.readOnce();
      const today = (id: string | undefined) => (id === undefined ? undefined : lockHolder(id, session));
      const lock = today(move.lock);
      const held = today(holder);
      // The holder first, then the lock, then the sessions with a notice pending: the page names the first that runs.
      const told = new Set<string>();
      for (const sid of [held, lock]) {
        const s = sid === undefined ? undefined : session(sid);
        if (s !== undefined && !sessionFinished(s)) told.add(s.id);
      }
      for (const sid of this.noticeSessions()) if (noticeStands(this.paths.notice(sid, key))) told.add(sid);
      if (told.size === 0) return [];
      const at = this.stamp();
      const untold: string[] = [];
      const reading: string[] = [];
      for (const sessionId of told) {
        const file = this.paths.notice(sessionId, key);
        if (run.joining.has(file)) {
          untold.push(sessionId); // written now, it would be overwritten by the join that finishes later
          continue;
        }
        let existing: BoardNotice | undefined;
        try {
          const raw = readJson(file);
          existing = raw === undefined ? undefined : readBoardNotice(raw, file);
        } catch (error) {
          // Replaced by this move's: what it held cannot be read, so the move is told from where this one started.
          run.said.push(`board notice ${file} could not be read, so it is replaced by this move's: ${reasonOf(error)}`);
        }
        const next = nextNotice(existing, sessionId, { ...move, lock }, held, at);
        if (next === undefined) fs.rmSync(file, { force: true });
        else {
          ensureDir(path.dirname(file));
          writeJson(file, next);
          reading.push(sessionId);
        }
      }
      // A notice written here may pass on to the session its conversation went on as: that one reads it.
      const readers = new Set<string>();
      for (const sid of told) {
        const { went } = this.passIn(run, sid);
        if (reading.includes(sid)) readers.add(went.get(path.basename(this.paths.notice(sid, key))) ?? sid);
      }
      if (untold.length > 0) throw new NoticesUntold(move, untold);
      return [...readers];
    });
  }

  /**
   * Passes on (passIn) what every session with a notice of `key`, taken or not yet, was still to be told,
   * when its conversation went on: what reads that card's notices then finds each under the session it tells
   * today. One that cannot pass stays under the retired id, which gives the card back to no session.
   */
  private passNoticesOf(run: NoticeRun, key: string): void {
    for (const sid of this.noticeSessions()) if (noticeStands(this.paths.notice(sid, key))) this.passIn(run, sid);
  }

  /**
   * The session a desk move of `card` on `project`'s board gives the card back to (moveSeen's `keeper`): the
   * one running session whose pending notice says the desk released the card from it and no other session
   * held it since (BoardNotice.yours); none when there is none, or several (no notice then says it stays theirs).
   * Read under the board's lock, before the move, so the move and its notices agree, once the notices of a
   * conversation that went on are passed to the session that runs it (passNoticesOf): an earlier pass may have
   * failed. Raises LockBusy when the notices' lock stays taken: its caller's move then gives the card back to
   * nobody, and says so. A card the move's write gives its id (`given`) is looked for under its title too (noticeKeysOf).
   */
  boardKeeper(project: string, card: NoticeCard, problems?: string[], given: readonly { id: string }[] = []): string | undefined {
    return this.underNotices(NOTICES_WAIT_MS, problems, (run) => {
      const keys = noticeKeysOf(project, card, given);
      for (const key of keys) this.passNoticesOf(run, key);
      const yours = (sid: string, key: string) => {
        const file = this.paths.notice(sid, key);
        try {
          const raw = readJson(file);
          return raw !== undefined && readBoardNotice(raw, file).yours;
        } catch (error) {
          // Not a keeper: the move then tells it from where it starts, replacing what cannot be read (noteBoardMove).
          run.said.push(`board notice ${file} could not be read, so its session is not given the card back: ${reasonOf(error)}`);
          return false;
        }
      };
      const keepers = this.noticeSessions().filter((sid) => {
        const s = this.getSession(sid);
        return s !== undefined && !sessionFinished(s) && keys.some((key) => yours(sid, key));
      });
      return keepers.length === 1 ? keepers[0] : undefined;
    });
  }

  /**
   * A session's write left `card` on `project`'s board locked by `session`: the other sessions' pending notices
   * of it no longer say no session held it since the desk released it from them (BoardNotice.yours), so no
   * later desk move gives it back to one of them (boardKeeper). One that cannot be read gives nothing back
   * already, and is said in `problems` (raised without them), as is one that cannot be rewritten, and all when
   * the notices' lock stays taken. The notices of a conversation that went on are passed first (passNoticesOf),
   * so `session`'s own, kept under an id it went on from, stay its, as they do when that pass fails: an id
   * `session` went on from is its own (lockHolder). Called under the board's lock, as noteBoardMove is.
   */
  noteBoardLock(project: string, noticeCard: NoticeCard, session: string, problems?: string[], waitMs = NOTICES_WAIT_MS): void {
    const card = noticeTitle(noticeCard);
    try {
      this.underNotices(waitMs, problems, (run) => {
        const key = noticeKey(project, noticeCard);
        this.passNoticesOf(run, key);
        const read = this.readOnce();
        for (const sid of this.noticeSessions()) {
          if (sid === session) continue;
          const file = this.paths.notice(sid, key);
          if (run.joining.has(file)) {
            run.said.push(`board notice ${file} was left as it is: it waits for its join with one a dead process left claimed, so a desk move may still give ${card} back to session ${sid}, though session ${session} locked it since`);
            continue;
          }
          try {
            if (lockHolder(sid, read) === session) continue;
          } catch (error) {
            run.said.push(`board notice ${file} was left as it is: whether session ${sid} went on as session ${session}, which locked ${card}, could not be read, so a desk move may still give the card back to it; repair or delete that record: ${reasonOf(error)}`);
            continue;
          }
          let notice: BoardNotice;
          try {
            const raw = readJson(file);
            if (raw === undefined) continue; // none, or an older desk's taker has it: told as it was
            notice = readBoardNotice(raw, file);
          } catch (error) {
            run.said.push(`board notice ${file} could not be read, so it was left as it is: while unreadable it gives ${card} back to no session, but repaired as it was it could give it back to session ${sid}, though session ${session} locked it since; delete the file, or fix it with "yours": false: ${reasonOf(error)}`);
            continue;
          }
          if (!notice.yours) continue;
          try {
            writeJson(file, { ...notice, yours: false });
          } catch (error) {
            run.said.push(`board notice ${file} could not be rewritten to say session ${session} locked ${card} since, so it was left as it is and a desk move may still give the card back to session ${sid}; check that the store's folder is writable and has space: ${reasonOf(error)}`);
          }
        }
      });
    } catch (error) {
      if (!(error instanceof LockBusy)) throw error;
      const problem = `the board notices of ${card} were left as they are, so a desk move may still give the card back to a session other than ${session}, which locked it: ${reasonOf(error)}`;
      if (!problems) throw new Error(problem, { cause: error });
      problems.push(problem);
    }
  }

  /**
   * A write renamed `from` to `renamed` on `project`'s board: each session's pending notice kept under the old
   * title (one of a card without an id, or kept before cards had ids) follows it to its id, or its new title when
   * it has none (moveNotices); a notice kept under the card's id needs no move, so it still refuses that session's next write to the card once (and names
   * the card as the board does) and still gives it back (boardKeeper); after a crash between its two steps it
   * stays under the old key, so it no longer refuses the next write. A notice already kept under the new title is
   * of a card of that title taken off the board by hand since (the desk's own delete and archive take their
   * notices off the title: leaveBoardNotices). Left there it would refuse a write to the card that now takes the
   * title, and give it back, so the moving one, of the card on the board, replaces it, what it said kept in
   * `problems`; one kept under the card's id is of that card, so the two are joined (joinNotices), the newer's
   * place winning. Called under the board's lock, as noteBoardLock is; its steps wait `waitMs` for the notices' lock in all.
   */
  renameBoardNotices(project: string, from: string, renamed: NoticeCard, problems: string[], waitMs = NOTICES_WAIT_MS): void {
    const by = Date.now() + waitMs;
    const to = noticeTitle(renamed);
    const retitled = (n: BoardNotice): BoardNotice => (typeof renamed === "string" ? { ...n, card: to } : { ...n, card: to, id: renamed.id });
    if (typeof renamed !== "string") {
      // Kept under the id, it stays there, naming the card as the board does.
      const key = noticeKey(project, renamed);
      this.moveNotices(key, key, retitled, {
        failed: `could not take the new title ${JSON.stringify(to)} of its card, so it names it ${JSON.stringify(from)}`,
        stays: (sid) => `it still reaches session ${sid} and refuses its next write to the card once`,
        rewritten: `naming the card ${JSON.stringify(to)}`,
        replaced: () => "",
      }, problems, undefined, msLeft(by));
    }
    this.moveNotices(noticeKey(project, from), noticeKey(project, renamed), retitled, {
      failed: `could not follow its card renamed from ${JSON.stringify(from)} to ${JSON.stringify(to)}, so it stays under the old title`,
      stays: (sid) => `it still reaches session ${sid}, but no longer refuses its next write to the card`,
      rewritten: `under the old title, naming the card ${JSON.stringify(to)}`,
      replaced: (sid, target, said) => `board notice ${target}, of a card titled ${JSON.stringify(to)} no longer on the board, ${said}, was replaced by session ${sid}'s notice of ${JSON.stringify(from)}, renamed so: it no longer reaches the session`,
    }, problems, typeof renamed === "string" ? undefined : joinNotices, msLeft(by));
  }

  /**
   * A write gave ids to cards of `project`'s board written without one (`given`): each session's pending notice
   * kept under such a card's title (kept before cards had ids) follows it to its id, joined with one kept there
   * (joinNotices), so it still refuses that session's next write to the card once and gives it back
   * (boardKeeper). One that cannot move stays under the title, said in `problems`. Called under the board's lock,
   * as noteBoardLock is; the cards' moves wait `waitMs` for the notices' lock in all.
   */
  adoptBoardNotices(project: string, given: readonly { id: string; title: string }[], problems: string[], waitMs = NOTICES_WAIT_MS): void {
    const by = Date.now() + waitMs;
    for (const card of given) {
      this.moveNotices(noticeKey(project, card.title), noticeKey(project, card), (n) => ({ ...n, id: card.id }), {
        failed: `could not follow its card ${JSON.stringify(card.title)} to the id ${card.id} the board gave it, so it stays under the title`,
        stays: (sid) => `it still reaches session ${sid}, but neither refuses its next write to the card nor gives the card back to it`,
        rewritten: `under the card's title, naming its id`,
        replaced: (sid, target, said) => `board notice ${target}, ${said}, was replaced by session ${sid}'s notice of ${JSON.stringify(card.title)}, kept under its title`,
      }, problems, joinNotices, msLeft(by));
    }
  }

  /**
   * The desk took `card` off `project`'s board (`gone`): each session's pending notice of it leaves the card's
   * title for `key`, this edit's own, saying so, so it is still told but neither refuses a write to, nor gives
   * back (boardKeeper), a card that takes the title later. One a dead taker left claimed leaves too, recovered
   * first (underNotices); one that cannot move stays bound to the title, said in `problems`. Called under the
   * board's lock, as noteBoardMove is.
   */
  leaveBoardNotices(project: string, noticeCard: NoticeCard, gone: CardGone, key: string, problems: string[]): void {
    const card = noticeTitle(noticeCard);
    this.moveNotices(noticeKey(project, noticeCard), key, (n) => ({ ...n, gone }), {
      failed: `could not leave the title of its card, ${gone} on the desk, so it stays bound to the title`,
      stays: (sid) => `it tells session ${sid} the card is still on the board, and a card added under its title is refused once to that session and may be given back to it`,
      rewritten: `under the card's title, saying it was ${gone}`,
      replaced: (sid, target, said) => `board notice ${target}, ${said}, was replaced by session ${sid}'s notice of ${JSON.stringify(card)}, ${gone}`,
    }, problems);
  }

  /** The undo of leaveBoardNotices: each notice under `key` still pending goes back under the card's title, as it was. */
  returnBoardNotices(project: string, noticeCard: NoticeCard, gone: CardGone, key: string, problems: string[]): void {
    const card = noticeTitle(noticeCard);
    this.moveNotices(key, noticeKey(project, noticeCard), ({ gone: _gone, ...n }) => n, {
      failed: `could not go back under the title of its card, which the desk's undo put back on the board, so it stays apart`,
      stays: (sid) => `it tells session ${sid} the card was ${gone}`,
      rewritten: `apart from the card's title, no longer saying it was ${gone}`,
      replaced: (sid, target, said) => `board notice ${target}, ${said}, was replaced by session ${sid}'s notice of ${JSON.stringify(card)}, back on the board`,
    }, problems);
  }

  /**
   * Moves each session's pending notice kept under `was` to `now`, rewritten by `change`, then moved by one
   * rename, so a taker gets it once, under one key or the other (`was` and `now` one key: rewritten in place). One already under `now` is replaced, what it
   * told said in `problems`; one that cannot be read or moved stays under `was`, said there in `words` (put back
   * as it was, or as `rewritten` says when that fails too), as does one still claimed by an older desk's live
   * taker or waiting for its join with one a dead taker left (underNotices), and every one when the notices'
   * lock stays taken. Under that lock, so no take, pass or recovery runs behind the walk.
   */
  private moveNotices(was: string, now: string, change: (n: BoardNotice) => BoardNotice, words: NoticeMoveWords, problems: string[], join?: NoticeJoin, waitMs = NOTICES_WAIT_MS): void {
    try {
      this.underNotices(waitMs, problems, ({ said, stuck, joining }) => {
        for (const sid of this.noticeSessions()) {
          const file = this.paths.notice(sid, was);
          if (stuck.has(file)) {
            said.push(`board notice ${file} ${words.failed}, as it waits for its join with one a dead process left claimed: ${words.stays(sid)}`);
            continue;
          }
          const target = this.paths.notice(sid, now);
          if (joining.has(target) && noticeStands(file)) {
            said.push(`board notice ${file} ${words.failed}, as the one under the new key, ${target}, waits for its join with one a dead process left claimed: ${words.stays(sid)}`);
            continue;
          }
          const dir = path.dirname(file);
          for (const c of claimsIn(dir, listNames(dir), CLAIMS).filter((c) => c.file === file)) {
            said.push(`board notice ${file}, claimed by process ${c.pid} of an older desk, ${words.failed}: if that process puts it back, ${words.stays(sid)}`);
          }
          this.moveNotice(file, target, sid, change, words, said, join);
        }
      });
    } catch (error) {
      if (!(error instanceof LockBusy)) throw error;
      problems.push(`no board notice kept under ${was} moved: each ${words.failed}, as the notices' lock stayed taken: ${reasonOf(error)}`);
    }
  }

  /**
   * One session's notice of moveNotices, from `file` to `target`; nothing when there is none. One kept at `target`
   * is replaced, or, with `join`, joined with the moving one (none left when the join tells nothing).
   */
  private moveNotice(file: string, target: string, sid: string, change: (n: BoardNotice) => BoardNotice, words: NoticeMoveWords, said: string[], join?: NoticeJoin): void {
    let notice: BoardNotice | undefined;
    let rewritten = false;
    try {
      const raw = readJson(file);
      if (raw === undefined) return;
      notice = readBoardNotice(raw, file);
      const kept = target !== file && join !== undefined ? this.keptNotice(target) : undefined;
      const replaced = kept === undefined && target !== file && fs.existsSync(target) ? this.noticeSaid(target) : undefined;
      const changed = change(notice);
      const moved = kept === undefined || join === undefined ? changed : join(changed, kept);
      // The join kept one of the two as it is: the older did not lead to it, and what it told is dropped.
      const dropped = kept === undefined || moved === undefined ? undefined : moved === kept ? { file, n: changed } : moved === changed ? { file: target, n: kept } : undefined;
      if (moved === undefined) {
        fs.rmSync(target, { force: true });
        fs.rmSync(file, { force: true });
        return;
      }
      writeJson(file, moved);
      rewritten = true;
      if (target !== file) fs.renameSync(file, target);
      if (replaced !== undefined) said.push(words.replaced(sid, target, replaced));
      if (dropped !== undefined) said.push(`board notice ${dropped.file}, ${toldOf(dropped.n)}, was dropped: session ${sid}'s newer notice of the card does not go on from it, so only that one is kept, at ${target}`);
    } catch (error) {
      const stays = notice === undefined ? "it could not be read, so it is set aside when taken" : words.stays(sid);
      said.push(`board notice ${file} ${words.failed}: ${stays}: ${reasonOf(error)}`);
      if (notice !== undefined && rewritten && fs.existsSync(file)) this.restoreNotice(file, notice, words.rewritten, said);
    }
  }

  /** The notice kept in `file`; undefined when there is none or it cannot be read (noticeSaid then says how). */
  private keptNotice(file: string): BoardNotice | undefined {
    try {
      const raw = readJson(file);
      return raw === undefined ? undefined : readBoardNotice(raw, file);
    } catch {
      return undefined; // replaced, and noticeSaid says how it could not be read
    }
  }

  /** What a kept notice told its session, for a problem that says it is replaced; how it could not be read, if so. */
  private noticeSaid(file: string): string {
    try {
      return toldOf(readBoardNotice(readJson(file), file));
    } catch (error) {
      return `unreadable (${reasonOf(error)})`;
    }
  }

  /**
   * Writes a notice back as it was read, after it was rewritten for a move that then failed; a failure is
   * said in `said` with how the notice, left so, still reads (`rewritten`).
   */
  private restoreNotice(file: string, notice: BoardNotice, rewritten: string, said: string[]): void {
    try {
      writeJson(file, notice);
    } catch (error) {
      said.push(`board notice ${file} could not be written back as it was, so it is put back ${rewritten}: ${reasonOf(error)}`);
    }
  }

  /** The session's notices not taken yet, read without taking them (a sub-agent's `board show` must not swallow one). */
  pendingNotices(sessionId: string, problems?: string[]): BoardNotice[] {
    return this.readAll(this.paths.sessionNotices(sessionId), readBoardNotice, problems).sort((a, b) => a.at.localeCompare(b.at));
  }

  /**
   * Takes the session's notices (only the one of `card` on `project`'s board, when given), each returned to
   * exactly one caller: read and removed under the notices' lock, so a taker killed before the removal leaves
   * it for the next. Nothing is raised: one that cannot be read is set aside as `.<name>.rejected`, one that
   * cannot be removed or waits for its join with one a dead taker left stays for the next take, and all stay
   * when the notices' lock stays taken past `waitMs` (a hook's short wait by default); each said in `problems`, the
   * others taken all the same. With `only` (a write refused once while its card has a notice) a lock that stays
   * taken raises instead: the write must not go on without the refusal it may owe.
   */
  takeNotices(sessionId: string, only: { project: string; card: NoticeCard; given?: readonly { id: string }[] } | undefined, problems: string[], waitMs = NOTICES_HOOK_WAIT_MS): BoardNotice[] {
    try {
      return this.underNotices(waitMs, problems, ({ said, stuck }) => {
        const dir = this.paths.sessionNotices(sessionId);
        const names = only === undefined ? listJson(dir) : noticeKeysOf(only.project, only.card, only.given ?? []).map((key) => path.basename(this.paths.notice(sessionId, key)));
        const taken: BoardNotice[] = [];
        for (const name of names) {
          const file = path.join(dir, name);
          if (stuck.has(file)) {
            said.push(`board notice ${file} was not taken: it waits for its join with one a dead process left claimed, so the session hears the two as one at a later take`);
            continue;
          }
          try {
            const notice = this.readNotice(file, file, said, (aside) => `board notice ${file} could not be read, so it was set aside as ${aside}`);
            if (notice === undefined) continue;
            fs.rmSync(file);
            taken.push(notice);
          } catch (error) {
            said.push(`board notice ${file} could not be taken: ${reasonOf(error)}`);
          }
        }
        return taken.sort((a, b) => a.at.localeCompare(b.at));
      });
    } catch (error) {
      if (!(error instanceof LockBusy)) throw error;
      // Read by the session's model: without LockBusy's advice to remove the lock, which the desk may be holding.
      if (only !== undefined) throw new Error(`the desk is busy with the board's notices, so whether it has a notice of ${JSON.stringify(noticeTitle(only.card))} for session ${sessionId} could not be read: nothing was written; run the command again in a moment`, { cause: error });
      problems.push(`the board notices of session ${sessionId} were not taken, so they wait for its next step: ${reasonOf(error)}`);
      return [];
    }
  }

  /**
   * Runs `fn` holding the notices' lock, waiting `waitMs` for another process's (LockBusy past it), once what a
   * process that died holding it, or an older desk's taker, left is settled (settleNoticeClaims): `stuck` and
   * `joining` (NoticeRun). What `fn` says goes to `problems`, raised at the end without them.
   */
  private underNotices<T>(waitMs: number, problems: string[] | undefined, fn: (run: NoticeRun) => T): T {
    const said = problems ?? [];
    const result = withLock(this.paths.noticesDir, () => fn({ said, ...this.settleNoticeClaims(said) }), { waitMs });
    if (!problems && said.length > 0) throw new Error(said.join("; "));
    return result;
  }

  /**
   * Under the notices' lock: finishes each join a process stopped part way left decided (applyJoin), then
   * recovers each claim a dead process left (recoverNotice), oldest first, so the order a folder lists them in
   * changes nothing. A claim of a live process (an older desk's taker) stays its. Returns the files still
   * claimed by a dead process, or with a join left to finish (`stuck`), and those of the latter (`joining`).
   */
  private settleNoticeClaims(said: string[]): Pick<NoticeRun, "stuck" | "joining"> {
    const stuck = new Set<string>();
    const joining = new Set<string>();
    for (const sid of this.noticeSessions()) {
      const dir = this.paths.sessionNotices(sid);
      for (const name of listNames(dir).filter((n) => n.endsWith(JOINED)).sort()) {
        try {
          this.applyJoin(path.join(dir, name), said);
        } catch (error) {
          said.push(reasonOf(error));
        }
      }
      const claims = claimsIn(dir, listNames(dir), CLAIMS).sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.path.localeCompare(b.path));
      this.recoverClaims(claims, said, (c) => {
        // Joined now, it would be overwritten by the join already decided for that file when it finishes.
        if (joinsPending(dir, listNames(dir)).has(c.file)) return false;
        this.recoverNotice(c, said);
        return true;
      });
      const now = this.now().getTime();
      const names = listNames(dir);
      for (const c of claimsIn(dir, names, CLAIMS)) {
        try {
          if (abandoned(c, now)) stuck.add(c.file);
        } catch (error) {
          stuck.add(c.file);
          said.push(`board notice ${c.file}, claimed as ${c.path}, could not be told live or left behind: ${reasonOf(error)}`);
        }
      }
      for (const file of joinsPending(dir, names)) {
        stuck.add(file);
        joining.add(file);
      }
    }
    return { stuck, joining };
  }

  /**
   * Puts back a notice a dead process left claimed (an older desk's taker killed mid-take: this desk claims
   * none), for the next take. It no longer gives the card back (`yours` false): whether a session locked it
   * while it stood claimed is not known. A notice written at its file since, which the session was not told
   * either, is joined with it (joinNotices), the join decided in a record beside the claim (`<claim>.joined`)
   * before either goes, so a recovery stopped at any step is finished the same by the next (applyJoin); with
   * none there, the claim is rewritten and renamed back, which another run repeats the same. One that cannot be
   * read is set aside, never over another (asideFor): the claimed one as `.<name>.left.rejected`.
   */
  private recoverNotice(c: Claim, said: string[]): void {
    const unread = (whose: string) => (aside: string) => `board notice ${c.file}, ${whose}, cannot be read, so it was set aside as ${aside}`;
    const left = this.readNotice(c.path, c.file, said, unread(`left claimed by process ${c.pid}`), "left");
    if (left === undefined) return;
    const unsure = { ...left, yours: false };
    const newer = this.readNotice(c.file, c.file, said, unread("written over one left claimed"));
    try {
      if (newer === undefined) {
        writeJson(c.path, unsure);
        fs.renameSync(c.path, c.file);
      } else {
        const record = `${c.path}${JOINED}`;
        writeJson(record, joinNotices(unsure, newer) ?? null);
        this.applyJoin(record, said);
      }
    } catch (error) {
      throw new Error(`board notice ${c.file}, left claimed by process ${c.pid}, could not be put back, so it is recovered at the next change of the notices: ${reasonOf(error)}`, { cause: error });
    }
  }

  /**
   * Finishes the join recoverNotice decided in `record`: the claim it joined goes first, then the join takes
   * its file's place, or the file goes when the two tell nothing (null). A record that cannot be read is set
   * aside, said: the claim, if still there, is recovered again; else the notice at the file stands alone.
   */
  private applyJoin(record: string, said: string[]): void {
    const claim = record.slice(0, -JOINED.length);
    const [c] = claimsIn(path.dirname(claim), [path.basename(claim)], CLAIMS);
    if (c === undefined) throw new Error(`${record} names no board notice claim, so it is left as it is; delete it`);
    let kept: BoardNotice | null;
    try {
      const raw = readJson(record);
      kept = raw === null ? null : readBoardNotice(raw, c.file);
    } catch (error) {
      const aside = setAside(record, asideFor(c.file, "joined"));
      const then = fs.existsSync(claim) ? "the claimed one is recovered again" : "the notice at its file stands alone";
      said.push(`the join of board notice ${c.file} with the one process ${c.pid} left claimed cannot be read, so it was set aside as ${aside} and ${then}: ${reasonOf(error)}`);
      return;
    }
    fs.rmSync(claim, { force: true });
    if (kept !== null) fs.renameSync(record, c.file);
    else {
      fs.rmSync(c.file, { force: true });
      fs.rmSync(record);
    }
  }

  /**
   * The notice read at `at` (`file`'s, or a claim of it), undefined when there is none; one that cannot be read
   * is set aside (asideFor `file`, `as`), never read again, and said (`words`, given where it went).
   */
  private readNotice(at: string, file: string, said: string[], words: (aside: string) => string, as?: string): BoardNotice | undefined {
    try {
      const raw = readJson(at);
      return raw === undefined ? undefined : readBoardNotice(raw, file);
    } catch (error) {
      const aside = setAside(at, asideFor(file, as));
      said.push(`${words(aside)}: ${reasonOf(error)}`);
      return undefined;
    }
  }

  /** The sessions with a notices folder: only those named as an id are ever read (paths.sessionNotices makes no other). */
  private noticeSessions(): string[] {
    return this.subdirs(this.paths.noticesDir)
      .map((dir) => path.basename(dir))
      .filter((sid) => ID_PATTERN.test(sid));
  }

  /**
   * The session ended (or the store no longer knows it): no hook of its own takes what it was still to be told
   * about its cards. Passed to the session its conversation went on as (passIn), else dropped: it concerns
   * nobody. What could not pass stays for the next pass, as all do when the notices' lock stays taken past a
   * hook's short wait (SessionEnd's hook has 2 s); the server's tidy pass settles them (dropEndedNotices).
   * `onlyIfEnded`: nothing is done unless the session is still ended (or unknown) when read under the lock, for
   * a caller that judged it ended before taking it: it may run again since, with notices written for it.
   * True when it was settled: not when it runs again, when some notices stay with it, nor when the notices' lock
   * stayed taken.
   */
  settleNotices(sessionId: string, problems?: string[], { onlyIfEnded = false } = {}): boolean {
    return this.passing(sessionId, problems, (run) => {
      if (onlyIfEnded && !this.hasEnded(sessionId)) return false;
      if (this.passIn(run, sessionId).stays) return false; // some stay with it for the next pass
      fs.rmSync(this.paths.sessionNotices(sessionId), { recursive: true, force: true });
      return true;
    }) ?? false;
  }

  /**
   * The conversation of `from` went on as another session that runs today (passIn): what `from` was still to
   * be told about its cards, that one is told. True when any stays with `from` for the next pass (a desk move,
   * the tidy pass), as all do when the notices' lock stays taken past `waitMs` (a hook's short wait by
   * default). Said in `problems` (raised without them).
   */
  passNotices(from: string, problems?: string[], waitMs = NOTICES_HOOK_WAIT_MS): boolean {
    return this.passing(from, problems, (run) => this.passIn(run, from).stays, waitMs) ?? true;
  }

  /** `fn` under the notices' lock, waiting `waitMs` for it: undefined, said, when it stays taken. */
  private passing<T>(from: string, problems: string[] | undefined, fn: (run: NoticeRun) => T, waitMs = NOTICES_HOOK_WAIT_MS): T | undefined {
    try {
      return this.underNotices(waitMs, problems, fn);
    } catch (error) {
      if (!(error instanceof LockBusy)) throw error;
      const problem = `the board notices of session ${from} stay with it until the next pass (a desk move, or the tidy pass): ${reasonOf(error)}`;
      if (!problems) throw new Error(problem, { cause: error });
      problems.push(problem);
      return undefined;
    }
  }

  /**
   * Under the notices' lock: the conversation of `from` went on as another session that runs today
   * (lockHolder): each notice of `from`, readdressed, moves to that session by one rename, so it reaches one
   * session once. One the receiver already has of the same card stands: a move told it since; `from`'s is
   * dropped. One that cannot be read is set aside as `.<name>.rejected`; one that cannot pass, or waits for its
   * join, stays with `from` (`stays`), as all do when a record of the conversation cannot be read, said; and so
   * does `from`'s folder while an older desk's taker holds one claimed. Not `stays` when nothing stays, also when
   * no such session runs (nothing passes then). `went`: the session that now reads each notice that left `from`,
   * by its file's name.
   */
  private passIn({ said, stuck, joining }: NoticeRun, from: string): { stays: boolean; went: ReadonlyMap<string, string> } {
    const went = new Map<string, string>();
    const session = this.readOnce();
    let to: string;
    let receiver: Session | undefined;
    try {
      to = lockHolder(from, session);
      receiver = session(to);
    } catch (error) {
      said.push(`the board notices of session ${from} stay with it: a record of its conversation could not be read to know which session it went on as; repair or delete that file: ${reasonOf(error)}`);
      return { stays: true, went };
    }
    if (to === from || receiver === undefined || sessionFinished(receiver)) return { stays: false, went };
    const dir = this.paths.sessionNotices(from);
    let stays = false;
    for (const name of listJson(dir)) {
      const file = path.join(dir, name);
      const target = path.join(this.paths.sessionNotices(to), name);
      const next = `the next pass (a desk move, or the tidy pass)`;
      if (stuck.has(file) || joining.has(target)) {
        stays = true;
        const whose = stuck.has(file) ? "it waits" : `the one session ${to} keeps of that card, ${target}, waits`;
        said.push(`board notice ${file} stays with ${from} until ${next}: ${whose} for its join with one a dead process left claimed`);
        continue;
      }
      let notice: BoardNotice | undefined;
      let readdressed = false; // the notice names the receiver
      try {
        notice = this.readNotice(file, file, said, (aside) => `board notice ${file} could not be read, so it does not pass to session ${to}, which the conversation of ${from} went on as: set aside as ${aside} while ${from} keeps its notices`);
        if (notice === undefined) continue;
        if (noticeStands(target)) {
          fs.rmSync(file); // the receiver's own, one an older desk's taker holds too, stands: a move told it since
          went.set(name, to);
          continue;
        }
        writeJson(file, { ...notice, sessionId: to });
        readdressed = true;
        ensureDir(path.dirname(target));
        fs.renameSync(file, target);
        went.set(name, to);
      } catch (error) {
        stays = true;
        said.push(`board notice ${file} could not pass to session ${to}, which the conversation of ${from} went on as, so it stays with ${from} until ${next}; check that the store's folder is writable and has space: ${reasonOf(error)}`);
        if (notice !== undefined && readdressed) this.restoreNotice(file, notice, `with ${from}, naming session ${to} as its own (the next pass names it so anyway)`, said);
      }
    }
    return { stays: stays || claimsIn(dir, listNames(dir), CLAIMS).length > 0, went };
  }

  /**
   * The tidy pass: settles the notices of every session that has ended or that the store no longer knows
   * (settleNotices), each judged again under the notices' lock; returns how many sessions it settled.
   */
  dropEndedNotices(problems: string[]): number {
    const ended = this.noticeSessions().filter((sid) => this.hasEnded(sid));
    return ended.filter((sid) => this.settleNotices(sid, problems, { onlyIfEnded: true })).length;
  }

  /** Whether the session has ended, or the store no longer knows it. */
  private hasEnded(sessionId: string): boolean {
    const s = this.getSession(sessionId);
    return s === undefined || sessionFinished(s);
  }

  /** getSession, each record read once: one view of a conversation's records for a whole decision. */
  private readOnce(): (id: string) => Session | undefined {
    const read = new Map<string, Session | undefined>();
    return (id) => (read.has(id) ? read.get(id) : read.set(id, this.getSession(id)).get(id));
  }

  /**
   * The developer moved on in the terminal or the session ended: answers still in the inbox will
   * never be delivered. They are removed, and their questions take `replacement` as the answer
   * (what was typed instead) or are dismissed. `problems`: as `takeInbox`'s.
   */
  withdrawInbox(sessionId: string, replacement?: string, problems?: string[]): Question[] {
    const withdrawn = this.takeInbox(sessionId, undefined, problems).map((entry) => this.withdrawAnswer(entry.questionId, replacement, entry.at).question);
    // Left after the take: held to be edited or deleted, or let go by a hold since the take listed them.
    // Each is withdrawn on its question first, which a holder checks as it lets the entry go (`putBack`,
    // `takeBackIfWithdrawn`), so whatever is in the inbox after that is only removed.
    const dir = this.paths.sessionInbox(sessionId);
    const names = listNames(dir);
    const left = new Set([...jsonNames(names), ...claimsIn(dir, names, [HELD]).map((c) => path.basename(c.file))].flatMap((name) => inboxQuestionId(name) ?? []));
    if (left.size === 0) return withdrawn;
    for (const questionId of left) {
      const { question, changed } = this.withdrawAnswer(questionId, replacement);
      if (changed) withdrawn.push(question);
    }
    this.takeInbox(sessionId, (questionId) => left.has(questionId), problems);
    return withdrawn;
  }

  /**
   * The desk's answer to `questionId`, given at `at` (when known), will never be delivered: `replacement`
   * becomes its answer, or it is dismissed. Unchanged when the question no longer holds that answer.
   */
  private withdrawAnswer(questionId: string, replacement: string | undefined, at?: string): { question: Question; changed: boolean } {
    let changed = false;
    const question = this.changeQuestion(questionId, (q) => {
      if (q.review) return q; // the developer's answers to the review stand; only its line was not delivered
      if (q.status !== "answered" || !holdsAnswer(q, at ?? q.answer?.at, "desk")) return q;
      changed = true;
      const now = this.stamp();
      return replacement === undefined
        ? compact({ ...q, status: "dismissed" as const, closedAt: now, answer: undefined })
        : { ...q, status: "answered", closedAt: now, answer: { text: bounded(replacement), at: now, via: "terminal", probable: true } };
    });
    return { question, changed };
  }

  /**
   * Recovers (`recover`, an inbox entry's by default) those of `claims` a process left when it died, or that
   * stood far longer than any take or hold runs (a hold whose rollback failed). Returns whether any was acted
   * on, recovered or not: the folder changed. Failures go to `problems` (raised without them).
   */
  private recoverClaims(claims: readonly Claim[], problems?: string[], recover = (c: Claim) => this.recoverClaim(c)): boolean {
    const now = this.now().getTime();
    let acted = false;
    for (const c of claims) {
      try {
        if (!abandoned(c, now)) continue;
        acted = recover(c) || acted;
      } catch (error) {
        acted = true;
        if (!problems) throw error;
        problems.push(reasonOf(error));
      }
    }
    return acted;
  }

  /**
   * Takes over an abandoned claim and lets its entry go as a hold does (`putBack`), with the text its
   * question holds when that can change: a hold stopped part way may have changed one and not the other.
   * A delete stopped part way is finished. When a step before the entry is let go fails, it is put back
   * as the claim holds it (set aside as rejected when unreadable), so it is not claimed again in a loop:
   * as it was found, or with its question's text once that was written (its message then still old).
   * Returns false when another process took it over first.
   */
  private recoverClaim(c: Claim): boolean {
    const claim = this.claim(c.file, HELD, c.path);
    if (claim === undefined) return false;
    const what = `inbox entry ${c.file}, left claimed by process ${c.pid}`;
    const stays = `it stays claimed until this process ends or for ${CLAIM_STALE_MS / 60_000} minutes, then it is recovered again`;
    let entry: InboxEntry;
    try {
      entry = readInboxEntry(readJson(claim), c.file);
    } catch (error) {
      fs.renameSync(claim, rejectedPath(c.file));
      throw new Error(`${what}, cannot be read, so it was set aside as ${rejectedPath(c.file)} and never reaches the session: ${reasonOf(error)}`, { cause: error });
    }
    let q: Question | undefined;
    let held = entry; // what the claim holds, put back as it is
    try {
      q = this.getQuestion(entry.questionId);
      if (carries(q, entry) && fixedReason(q) === undefined) {
        // The entry first: when a later step fails, what is put back is what the session is to get.
        if (entry.answer !== q.answer.text) {
          const aligned = { ...entry, answer: q.answer.text };
          writeJson(claim, aligned);
          held = aligned;
        }
        this.alignWithQuestion(q, entry);
      }
    } catch (error) {
      try {
        fs.renameSync(claim, c.file);
      } catch (putBack) {
        throw new Error(`${what}, could not be recovered (${reasonOf(error)}), nor put back (${reasonOf(putBack)}): ${stays}`, { cause: error });
      }
      const back = held === entry ? "as it was found" : `with the text its question holds${entry.messageId === undefined ? "" : "; its message in the conversation still shows the old text"}`;
      throw new Error(`${what}, could not be recovered, so it is back in the inbox ${back}: ${reasonOf(error)}`, { cause: error });
    }
    entry = held;
    const due = q === undefined || carries(q, entry);
    try {
      if (due) fs.renameSync(claim, c.file);
      else fs.rmSync(claim);
    } catch (error) {
      throw new Error(`${what}, could not be ${due ? "put back" : "removed (its answer was withdrawn or deleted)"}: ${stays}: ${reasonOf(error)}`, { cause: error });
    }
    try {
      if (due) this.takeBackIfWithdrawn(c.file, entry);
      else if (c.tag === HELD && q !== undefined && leftByDelete(q, entry)) this.finishDelete(q.sessionId, entry); // only a hold deletes
      this.syncInboxMarker();
    } catch (error) {
      throw new Error(`${what}, was ${due ? "put back" : "removed"}, but not all that follows ran: ${reasonOf(error)}`, { cause: error });
    }
    return true;
  }

  /** Sets the message of a recovered entry, found as `entry`, and the record of what was sent meanwhile to the text its question holds. */
  private alignWithQuestion(q: Question & { answer: Answer }, entry: InboxEntry): void {
    const text = q.answer.text;
    if (entry.answer !== text) this.reviseSent(q.sessionId, { at: entry.at, text: entry.answer }, text);
    const message = entry.messageId === undefined ? undefined : this.getMessage(q.sessionId, entry.messageId);
    if (message && message.text !== bounded(text)) this.rewriteMessage(compact({ ...message, text: bounded(text), editedAt: q.answer.editedAt }));
  }

  /** What a delete stopped part way left: its message taken out of the conversation and the record of what was sent meanwhile. */
  private finishDelete(sessionId: string, entry: InboxEntry): void {
    const message = entry.messageId === undefined ? undefined : this.getMessage(sessionId, entry.messageId);
    if (message) this.takeBackMessage(message);
    this.reviseSent(sessionId, { at: entry.at, text: entry.answer }, undefined);
  }

  /**
   * Puts a claimed inbox entry back while its question still holds that answer (or is gone: nothing
   * contradicts it); removes it when not, withdrawn or deleted meanwhile. Returns whether it went back.
   */
  private putBack(file: string, claim: string, entry: InboxEntry): boolean {
    if (!this.stillDue(entry)) {
      fs.rmSync(claim);
      return false;
    }
    fs.renameSync(claim, file);
    return true;
  }

  /** After `putBack`: a withdrawal between its check and its rename found no entry to take, so it is taken here. */
  private takeBackIfWithdrawn(file: string, entry: InboxEntry): void {
    if (this.stillDue(entry)) return;
    const claim = this.claim(file, TAKEN);
    if (claim !== undefined) dropClaim(claim);
  }

  /** Whether an inbox entry is still to be delivered: its question holds the answer it carries, or is gone. */
  private stillDue(entry: InboxEntry): boolean {
    const q = this.getQuestion(entry.questionId);
    return q === undefined || carries(q, entry);
  }

  // ── What the desk sent and its session has not taken yet ────────────────

  /**
   * The answers and messages from the desk still in their sessions' inboxes, those held to be edited
   * or deleted included (not editable meanwhile); `questions`, the store's, to tell which can still
   * change. Entries left claimed by a process that died are recovered first.
   */
  undelivered(questions: Question[], problems?: string[]): Undelivered[] {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const out: Undelivered[] = [];
    const fail = (what: string, error: unknown) => {
      if (!problems) throw error;
      problems.push(`${what}: ${reasonOf(error)}`);
    };
    let dirs: string[] = [];
    try {
      dirs = this.subdirs(this.paths.inboxDir);
    } catch (error) {
      fail(`inboxes (${this.paths.inboxDir})`, error);
    }
    for (const dir of dirs) {
      const sessionId = path.basename(dir);
      if (!ID_PATTERN.test(sessionId)) {
        fail(`inboxes (${this.paths.inboxDir})`, new Error(`${sessionId} is named by no valid session id`));
        continue;
      }
      let names: string[] = [];
      try {
        names = listNames(dir);
        if (this.recoverClaims(claimsIn(dir, names, CLAIMS), problems)) names = listNames(dir);
      } catch (error) {
        fail(`inbox ${dir}`, error);
      }
      const listed = [...jsonNames(names), ...claimsIn(dir, names, [HELD]).map((c) => path.basename(c.file))];
      for (const name of new Set(listed)) {
        const questionId = inboxQuestionId(name);
        if (questionId === undefined) {
          fail(`inbox ${dir}`, new Error(`${name} is named by no valid question id`));
          continue;
        }
        const file = path.join(dir, name);
        let found: { entry: InboxEntry; held: boolean } | undefined;
        try {
          found = pendingEntry(file);
        } catch (error) {
          fail(`inbox entry ${file}`, error);
          continue;
        }
        if (!found) continue; // taken since it was listed: delivered
        const q = byId.get(questionId);
        const editable = !found.held && found.entry.messageId !== undefined && q !== undefined && fixedReason(q) === undefined;
        out.push(compact({ questionId, sessionId, messageId: found.entry.messageId, editable, editedAt: q?.answer?.editedAt }));
      }
    }
    return out;
  }

  /**
   * Replaces the text of an answer or message from the desk its session has not taken yet; its images
   * stay. Refused once the session took it (`AlreadyDelivered`). The inbox entry, the conversation's
   * message, the question's answer and the record of what was sent while the session worked all
   * change, or none does.
   */
  editUndelivered(questionId: string, text: string, problems?: string[]): Question {
    const q = this.undeliveredQuestion(questionId, "edited");
    if (text.trim() === "" && !q.answer?.images?.length) throw new InputError("the message would be empty; delete it instead");
    return this.whileHeld(q, "edit", ({ entry, message }, undo) => {
      const at = this.stamp();
      let before: Answer | undefined;
      const changed = this.changeQuestion(q.id, (cur) => {
        const was = unchangedSince(cur, q);
        before = was.answer;
        return { ...was, answer: { ...was.answer, text, editedAt: at } };
      });
      // Only the answer goes back, and only while it is this edit's: the rest may have changed since.
      undo(() => this.changeQuestion(q.id, (cur) => (before && cur.answer?.editedAt === at && holdsAnswer(cur, before.at) ? { ...cur, answer: before } : cur)));
      this.rewriteMessage({ ...message, text: bounded(text), editedAt: at });
      undo(() => this.rewriteMessage(message));
      const revised = this.reviseSent(q.sessionId, q.answer, text);
      if (revised) undo(revised);
      return { question: changed, keep: { ...entry, answer: text } };
    }, problems);
  }

  /**
   * Takes back an answer or message from the desk its session has not taken yet: a message's item is
   * dismissed, a question it answered opens again (it still needs an answer). Refused once the session
   * took it (`AlreadyDelivered`). Its message leaves the conversation and the record of what was sent
   * while the session worked; all of it goes, or none does.
   */
  deleteUndelivered(questionId: string, problems?: string[]): Question {
    const q = this.undeliveredQuestion(questionId, "deleted");
    return this.whileHeld(q, "delete", ({ entry, message }, undo) => {
      const at = this.stamp();
      let was: Question | undefined;
      const changed = this.changeQuestion(q.id, (cur) => {
        was = unchangedSince(cur, q);
        const { answer: _answer, closedAt: _closed, interpretation: _understood, ...rest } = was;
        return entry.message ? { ...rest, status: "dismissed", closedAt: at } : { ...rest, status: "open" };
      });
      // Only what the delete took goes back, and only while the question is still as it left it.
      const asLeft = (cur: Question) => cur.status === changed.status && cur.answer === undefined && cur.closedAt === changed.closedAt;
      undo(() => this.changeQuestion(q.id, (cur) => (was && asLeft(cur) ? compact({ ...cur, status: was.status, answer: was.answer, closedAt: was.closedAt, interpretation: was.interpretation }) : cur)));
      if (this.takeBackMessage(message)) undo(() => this.putBackMessage(message));
      const revised = this.reviseSent(q.sessionId, q.answer, undefined);
      if (revised) undo(revised);
      return { question: changed };
    }, problems);
  }

  /** The question whose answer from the desk is to be edited or deleted; refused when there is none, or it cannot change. */
  private undeliveredQuestion(questionId: string, done: "edited" | "deleted"): Question {
    const q = this.getQuestion(questionId);
    if (!q) throw new MissingError(`no question ${questionId} in the store`);
    const fixed = fixedReason(q);
    if (fixed) throw new InputError(`question ${questionId}'s answer cannot be ${done}: ${fixed}`);
    return q;
  }

  /**
   * Runs `change` on `q`'s answer from the desk still in its session's inbox, holding the inbox entry
   * claimed as `takeInbox` claims it, so the session cannot take it meanwhile and once it has, the
   * claim fails. `change` returns the entry to put back (`keep`), or none to remove it; on failure what
   * it did is undone (`undo`, in reverse) and the entry goes back as it was.
   */
  private whileHeld(
    q: Question,
    doing: "edit" | "delete",
    change: (held: { entry: InboxEntry; message: ConversationEntry }, undo: (step: () => void) => void) => { question: Question; keep?: InboxEntry },
    problems?: string[],
  ): Question {
    const done = doing === "edit" ? "edited" : "deleted";
    const file = this.paths.inboxEntry(q.sessionId, q.id);
    let claim: string | undefined = this.holdEntry(q, file, done, problems); // undefined once a recovery took it over
    const undos: (() => void)[] = [];
    let entry: InboxEntry | undefined;
    let written = false; // the claim may no longer hold `entry`: on failure it is written back
    let back: InboxEntry | undefined; // what went back to the inbox, checked once more for a withdrawal
    let result: Question;
    const letGo = () => {
      claim = undefined;
      return new HeldElsewhere(`the message to session ${q.sessionId} stood held over ${CLAIM_STALE_MS / 60_000} minutes (the computer slept, or the desk stalled), so it was let go as abandoned: nothing was ${done}; try again`);
    };
    try {
      const raw = readJson(claim);
      if (raw === undefined) throw letGo();
      entry = readInboxEntry(raw, file);
      const message = entry.messageId === undefined ? undefined : this.getMessage(q.sessionId, entry.messageId);
      if (!message) throw new InputError(`session ${q.sessionId}'s conversation holds no message for question ${q.id}'s answer (${entry.messageId ? `${entry.messageId} is gone` : "sent before the desk linked them"}), so it cannot be ${done}`);
      // Renewed right before the change: a claim a recovery took over meanwhile may have reached the session.
      claim = this.claim(file, HELD, claim);
      if (claim === undefined) throw letGo();
      const { question, keep } = change({ entry, message }, (step) => undos.push(step));
      result = question;
      // Claimed afresh before the entry is written: a hold that stood so long that a recovery took its claim
      // over writes only to the entry that recovery put back, never to a copy of its own (delivered twice).
      const renewed = this.claim(file, HELD, claim);
      claim = renewed ?? this.claim(file, HELD);
      // Claimed afresh, it holds the recovery's copy (aligned with the changed question), not `entry`.
      if (renewed === undefined && claim !== undefined) written = true;
      if (claim !== undefined) {
        if (keep === undefined) fs.rmSync(claim);
        else {
          writeJson(claim, keep);
          written = true;
          if (this.putBack(file, claim, keep)) back = keep; // from here on the session may take it
        }
      } // else a recovery took it over during the change and it left the inbox, aligned with the question, which carries the change
    } catch (error) {
      try {
        for (const step of undos.reverse()) step();
        if (claim !== undefined && entry === undefined) fs.renameSync(claim, file);
        else if (claim !== undefined && entry !== undefined) {
          if (written) writeJson(claim, entry);
          if (this.putBack(file, claim, entry)) back = entry;
        }
      } catch (rollback) {
        throw new AggregateError([error, rollback, ...this.afterHold(file, back)], `could not ${doing} the message to session ${q.sessionId}, nor put back what was changed`);
      }
      const after = this.afterHold(file, back);
      if (after.length > 0) throw new AggregateError([error, ...after], `could not ${doing} the message to session ${q.sessionId}; what was changed is back, but not all that follows a hold ran`);
      throw error;
    }
    for (const failure of this.afterHold(file, back)) {
      const problem = `the message to session ${q.sessionId} was ${done}, but ${failure.message}`;
      if (!problems) throw new Error(problem, { cause: failure });
      problems.push(problem);
    }
    return result;
  }

  /**
   * Claims `q`'s inbox entry for an edit or a delete. Refused (`HeldElsewhere`) while another hold has
   * it, and as `AlreadyDelivered` once taken; tried again when it is back just then (a hold or a take
   * let it go) or once an abandoned claim on it is recovered (what fails there goes to `problems`).
   */
  private holdEntry(q: Question, file: string, done: string, problems?: string[]): string {
    const dir = path.dirname(file);
    const unrecovered: string[] = [];
    for (let attempt = 0; attempt < HOLD_TRIES; attempt++) {
      const claim = this.claim(file, HELD);
      if (claim !== undefined) return claim;
      // Only this entry's claims: another entry's trouble is not this edit's.
      const claims = claimsIn(dir, listNames(dir), CLAIMS).filter((c) => c.file === file);
      const before = problems?.length ?? 0;
      if (this.recoverClaims(claims, problems)) {
        unrecovered.push(...(problems?.slice(before) ?? []));
        continue;
      }
      if (unrecovered.length > 0 && claims.some((c) => c.tag === HELD)) {
        throw new HeldElsewhere(`the message to session ${q.sessionId} was left claimed, and recovering it failed (${unrecovered.join("; ")}); try again in ${CLAIM_STALE_MS / 60_000} minutes`);
      }
      if (claims.some((c) => c.tag === HELD)) throw new HeldElsewhere(`the message to session ${q.sessionId} is being edited or deleted from another device right now; try again in a moment`);
      if (claims.length > 0) sleep(HOLD_PAUSE_MS); // a take under way: delivered in a moment, or put back if it fails
      if (claims.length > 0 || fs.existsSync(file)) continue;
      if (fs.existsSync(rejectedPath(file))) throw new InputError(`the message to session ${q.sessionId} could not be read when the session took it, so it was set aside and never reached the session; send it again`);
      throw new AlreadyDelivered(`the message already reached session ${q.sessionId} and is in its context, so it can no longer be ${done}; send a correction as a new message`);
    }
    throw new HeldElsewhere(`the message to session ${q.sessionId} was being taken or changed while it was to be ${done}; try again in a moment`);
  }

  /** What ends every hold: the entry put back taken out again if withdrawn meanwhile, then the marker synced. Returns what failed. */
  private afterHold(file: string, back: InboxEntry | undefined): Error[] {
    const failures: Error[] = [];
    try {
      if (back) this.takeBackIfWithdrawn(file, back);
    } catch (error) {
      failures.push(new Error(`whether it was withdrawn meanwhile could not be checked, so a withdrawn message may still reach the session: ${reasonOf(error)}`, { cause: error }));
    }
    try {
      // The hold's claim kept the marker; once let go or removed, it must match what is left.
      this.syncInboxMarker();
    } catch (error) {
      failures.push(new Error(`the store's inbox marker could not be updated, so the session may take it only after the next message: ${reasonOf(error)}`, { cause: error }));
    }
    return failures;
  }

  /**
   * Changes what session `sessionId` recorded as sent to it while it worked for `answer`: its text to
   * `text`, or removed when `text` is undefined. Returns how to undo it, undefined when none matched.
   */
  private reviseSent(sessionId: string, answer: { at: string; text: string } | undefined, text: string | undefined): (() => void) | undefined {
    if (!answer) return undefined;
    const was = (w: SentWhileWorking, said: string) => w.at === answer.at && w.text === sentText(said);
    const record = this.getSession(sessionId)?.sentWhileWorking?.find((w) => was(w, answer.text));
    if (!record) return undefined;
    const set = (from: string, to: string | undefined) =>
      this.updateSession(sessionId, (s) => {
        const { sentWhileWorking: sent = [], ...rest } = s;
        const next = to === undefined ? sent.filter((w) => !was(w, from)) : sent.map((w) => (was(w, from) ? { ...w, text: sentText(to) } : w));
        return next.length > 0 ? { ...rest, sentWhileWorking: next } : rest;
      });
    set(answer.text, text);
    if (text !== undefined) return () => set(text, answer.text);
    return () => this.updateSession(sessionId, (s) => ({ ...s, sentWhileWorking: [...(s.sentWhileWorking ?? []), record].sort((a, b) => a.at.localeCompare(b.at)) }));
  }

  /**
   * Marks the session as taking answers from the desk while this process waits for them; `questions`,
   * the permission prompt or dialog questions it waits for. Returns the function that withdraws the mark.
   */
  listen(sessionId: string, me = process.pid, how: { checks?: boolean; turn?: boolean; questions?: string[] } = {}): () => void {
    const file = this.listenerFile(sessionId, me);
    const questions = how.questions?.length ? list(how.questions, `the questions session ${sessionId}'s listener waits for`, id, AWAITED_MAX) : undefined;
    writeJson(file, compact({ pid: me, start: procInfo(me)?.start, since: this.stamp(), checks: how.checks || undefined, turn: how.turn || undefined, questions }));
    return () => fs.rmSync(file, { force: true });
  }

  /** The listener `me` has stopped reading how the checks of the turn's end ended (`listen`'s `checks`); it listens on. */
  checksRead(sessionId: string, me = process.pid): void {
    const file = this.listenerFile(sessionId, me);
    const raw = readJson(file);
    if (raw === undefined) return; // no longer listening
    const { checks: _checks, ...rest } = fields(raw, file);
    writeJson(file, rest);
  }

  private listenerFile(sessionId: string, me: number): string {
    return path.join(this.paths.sessionInbox(sessionId), `.listener.${me}.json`);
  }

  /**
   * Live processes listening for this session's answers, oldest first; `checks` while one reads how the
   * checks of the turn's end ended; `turn` for one waiting on the turn's answers, not on a prompt or dialog.
   */
  listeners(sessionId: string, problems?: string[]): Listening[] {
    const dir = this.paths.sessionInbox(sessionId);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch (error) {
      if (isCode(error, "ENOENT")) return [];
      if (!problems) throw error;
      problems.push(`listeners of session ${sessionId} (${dir}): ${(error as Error).message}`);
      return [];
    }
    const live: Listening[] = [];
    for (const name of names.filter((n) => /^\.listener\.\d+\.json$/.test(n))) {
      const file = path.join(dir, name);
      try {
        const raw = readJson(file);
        if (raw === undefined) continue; // withdrawn since the listing
        const f = fields(raw, file);
        const pid = int(f.pid, `${file}.pid`, 1);
        const checks = optional(f.checks, `${file}.checks`, bool) === true;
        const turn = optional(f.turn, `${file}.turn`, bool) === true;
        const questions = optional(f.questions, `${file}.questions`, (v, w) => list(v, w, id, AWAITED_MAX));
        if (isAlive(pid, f.start === undefined ? undefined : text(f.start, `${file}.start`, 100))) live.push(compact({ pid, since: isoTime(f.since, `${file}.since`), checks: checks || undefined, turn: turn || undefined, questions }));
      } catch (error) {
        if (!problems) throw error;
        problems.push((error as Error).message);
      }
    }
    return live.sort((a, b) => a.since.localeCompare(b.since));
  }

  isListening(sessionId: string, problems?: string[]): boolean {
    return this.listeners(sessionId, problems).length > 0;
  }

  /** A live hook of the session waits for this very permission prompt or dialog question (`listen`'s `questions`). */
  awaits(sessionId: string, questionId: string, problems?: string[]): boolean {
    return this.listeners(sessionId, problems).some((l) => l.questions?.includes(questionId));
  }

  /**
   * The session takes a message from the desk now: something listens for it (it waits), or it works
   * and its adapter hands messages over at its next step.
   */
  acceptsMessages(sessionId: string, problems?: string[]): boolean {
    if (this.isListening(sessionId, problems)) return true;
    const s = this.getSession(sessionId);
    return s?.state === "working" && s.takesMessagesWhileWorking === true && !sessionFinished(s);
  }

  // ── Agents ──────────────────────────────────────────────────────────────

  /** Keeps the whole brief a sub-agent was launched with (`launch`, its launch id), cut to AGENT_BRIEF_MAX characters. */
  keepAgentBrief(sessionId: string, launch: string, brief: string): void {
    const file = this.paths.agentBrief(sessionId, launch);
    ensureDir(path.dirname(file));
    writeAtomic(file, brief.length > AGENT_BRIEF_MAX ? `${brief.slice(0, AGENT_BRIEF_MAX - 1)}…` : brief);
  }

  /** The brief kept for the sub-agent launched as `launch`; undefined when none was. */
  agentBrief(sessionId: string, launch: string): string | undefined {
    const file = this.paths.agentBrief(sessionId, launch);
    // UTF-8 takes at most 3 bytes for each of the UTF-16 units keepAgentBrief counts.
    return readPlainText(file, AGENT_BRIEF_MAX * 3, (size) => new Error(`${file}: ${size} bytes, more than a sub-agent's brief of ${AGENT_BRIEF_MAX} characters is ever kept as; the desk writes it whole, so something else wrote it: remove it`));
  }

  getAgent(sessionId: string, name: string): Agent | undefined {
    const file = this.paths.agent(sessionId, name);
    const raw = readJson(file);
    return raw === undefined ? undefined : readAgent(raw, file);
  }

  /** Creates the agent (working, started now) or merges `fields` into it. */
  upsertAgent(sessionId: string, name: string, fields: AgentFields): Agent {
    this.requireSession(sessionId);
    const file = this.paths.agent(sessionId, name);
    return withLock(file, () => this.writeAgent(sessionId, name, this.getAgent(sessionId, name), fields));
  }

  /** Creates a new agent named `base`, or `base-2`, `base-3`… when that name is taken, also by a concurrent writer. */
  addAgent(sessionId: string, base: string, fields: AgentFields): Agent {
    this.requireSession(sessionId);
    const taken = new Set(this.listAgents(sessionId).map((a) => a.name));
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      if (taken.has(name)) continue;
      const file = this.paths.agent(sessionId, name);
      const added = withLock(file, () => (this.getAgent(sessionId, name) ? undefined : this.writeAgent(sessionId, name, undefined, fields)));
      if (added) return added;
    }
  }

  /**
   * What the session adds to a sub-agent its adapter recorded (`agent-desk agent`): merged into the
   * record named `name` (its record's name, or the description it was launched with), the latest
   * launched or resumed when several match; without `name`, into the session's latest launched or
   * resumed. It never makes a record: none matching is an input error, and so is an `after` naming
   * no agent of the session. An ended record keeps the state its hooks gave it.
   */
  reportAgent(sessionId: string, name: string | undefined, fields: AgentFields): Agent {
    this.requireSession(sessionId);
    return this.withAgentsLocked(sessionId, () => {
      const agents = this.listAgents(sessionId);
      const latest = (found: Agent[]) => found.reduce<Agent | undefined>((best, a) => (best === undefined || lastLaunched(a) >= lastLaunched(best) ? a : best), undefined);
      const known = () => {
        const newest = [...agents].sort((a, b) => lastLaunched(b).localeCompare(lastLaunched(a)));
        if (newest.length === 0) return "no sub-agent was launched in this session yet";
        const more = newest.length > KNOWN_SHOWN ? ` and ${newest.length - KNOWN_SHOWN} earlier` : "";
        return `this session's sub-agents, latest launched or resumed first: ${newest.slice(0, KNOWN_SHOWN).map((a) => a.name).join(", ")}${more}`;
      };
      const named = (value: string) => {
        const key = slug(value);
        return latest(agents.filter((a) => a.name === key)) ?? latest(agents.filter((a) => a.goal !== undefined && slug(a.goal) === key));
      };
      const agent = name === undefined ? latest(agents) : named(name);
      if (!agent) {
        const hint = name !== undefined && agents.length > 0 ? `; leave the name out to add to the latest launched or resumed, ${latest(agents)?.name}` : "";
        throw new InputError(`${name === undefined ? "no sub-agent" : `no sub-agent ${JSON.stringify(name)}`} was launched in this session, so there is nothing to add to: sub-agents are recorded by the session's hooks when they are launched, and a workflow's agent when it starts (${known()})${hint}`);
      }
      if (fields.state !== undefined && fields.state !== agent.state && ENDED.has(agent.state)) {
        throw new InputError(`sub-agent ${agent.name} already stopped (${agent.state}${agent.activity ? `: ${agent.activity}` : ""}); its state is recorded by the hooks, so --state cannot set it to ${fields.state}`);
      }
      const after = fields.after?.map((other) => {
        const found = named(other);
        if (!found || found.name === agent.name) throw new InputError(`--after: no other sub-agent ${JSON.stringify(other)} in this session (${known()})`);
        return found.name;
      });
      // A branch the session reports replaces the one read from the agent's worktree, for good.
      const reported = fields.branch === undefined ? {} : { branchFromWorktree: undefined };
      const updated = this.updateAgent(sessionId, agent.name, { ...compact({ ...fields, after }), ...reported });
      if (!updated) throw new Error(`sub-agent ${agent.name} of session ${sessionId} left the store while it was updated; run the command again`);
      return updated;
    });
  }

  /**
   * Merges `fields` into the agent; undefined, with nothing written, when it is not recorded (e.g.
   * renamed meanwhile) or `when`, checked under the agent's lock, refuses its current record: two
   * writers comparing the same record that way cannot both change it.
   */
  updateAgent(sessionId: string, name: string, fields: AgentFields, when?: (current: Agent) => boolean): Agent | undefined {
    const file = this.paths.agent(sessionId, name);
    return withLock(file, () => {
      const current = this.getAgent(sessionId, name);
      return current && (when === undefined || when(current)) ? this.writeAgent(sessionId, name, current, fields) : undefined;
    });
  }

  /**
   * Gives agent `from` the name `to`, with its state, times and history. When `to` is recorded
   * already, the two become one record under `to`: what was reported for it (goal, summary, branch,
   * commit, `after`) stays, the rest comes from `from`. Nothing moves, and undefined is returned,
   * when `from` is not recorded (another writer moved it first) or `to` follows another agent
   * (`ref`). Safe to run again: interrupted between writing `to` and removing `from`, it merges the
   * same record again.
   */
  renameAgent(sessionId: string, from: string, to: string): Agent | undefined {
    const source = this.paths.agent(sessionId, from);
    const target = this.paths.agent(sessionId, to);
    if (source === target) return this.getAgent(sessionId, from);
    return this.withBothAgents(source, target, () => {
      const moved = this.getAgent(sessionId, from);
      if (!moved) return undefined;
      const existing = this.getAgent(sessionId, to);
      if (existing?.ref !== undefined && existing.ref !== moved.ref) return undefined;
      const reported = existing ? reportedOf(existing) : {};
      const after = existing && existing.after.length > 0 ? existing.after : moved.after;
      const next = readAgent({ ...moved, ...reported, after, name: to, updatedAt: this.stamp() }, target);
      writeJson(target, next);
      fs.rmSync(source, { force: true });
      return next;
    });
  }

  /**
   * Makes two records that follow the same agent (the same `ref`) one record under `into`: what was
   * reported for it (goal, summary, branch, commit, `after`), its launch and type stay as `into`
   * has them, else as `from` has them; state, activity and failures come from the record updated
   * last; it started when the earlier one did. Nothing moves, and undefined is returned, when either
   * is not recorded or they follow different agents. Safe to run again, as renameAgent.
   */
  mergeAgent(sessionId: string, from: string, into: string): Agent | undefined {
    const source = this.paths.agent(sessionId, from);
    const target = this.paths.agent(sessionId, into);
    if (source === target) return undefined;
    return this.withBothAgents(source, target, () => {
      const gone = this.getAgent(sessionId, from);
      const kept = this.getAgent(sessionId, into);
      if (!gone || !kept || gone.ref === undefined || gone.ref !== kept.ref) return undefined;
      const live = gone.updatedAt > kept.updatedAt ? gone : kept;
      const next = readAgent(
        {
          ...live,
          ...reportedOf(gone),
          ...reportedOf(kept),
          ...compact({ type: kept.type ?? gone.type, launch: kept.launch ?? gone.launch }),
          after: kept.after.length > 0 ? kept.after : gone.after,
          startedAt: gone.startedAt < kept.startedAt ? gone.startedAt : kept.startedAt,
          name: into,
          updatedAt: this.stamp(),
        },
        target,
      );
      writeJson(target, next);
      fs.rmSync(source, { force: true });
      return next;
    });
  }

  /**
   * Runs `fn` holding the lock on the session's agents as a whole, which writers take while they
   * decide which record follows which agent (`ref`): one's read, decision and writes cannot
   * interleave with another's. Record locks are taken inside it, never the other way round.
   */
  withAgentsLocked<T>(sessionId: string, fn: () => T): T {
    return withLock(this.paths.agentsLock(sessionId), fn);
  }

  /** Both records' locks, always in the same order, so two writers on the same pair cannot deadlock. */
  private withBothAgents<T>(a: string, b: string, fn: () => T): T {
    const [first, second] = a < b ? [a, b] : [b, a];
    return withLock(first, () => withLock(second, fn));
  }

  private writeAgent(sessionId: string, name: string, current: Agent | undefined, fields: AgentFields): Agent {
    const file = this.paths.agent(sessionId, name);
    const at = this.stamp();
    // The mark goes with the activity it was written with: a new activity without it is someone's words.
    const activityIsCall = "activity" in fields ? fields.activityIsCall : (fields.activityIsCall ?? current?.activityIsCall);
    const merged = compact({ ...current, ...fields, activityIsCall, sessionId, name, updatedAt: at });
    const state = merged.state ?? "working";
    const ended = ENDED.has(state);
    const next = readAgent(
      compact({
        ...merged,
        state,
        after: merged.after ?? [],
        startedAt: current?.startedAt ?? fields.startedAt ?? at,
        endedAt: ended ? (current?.endedAt ?? at) : undefined,
      }),
      file,
    );
    writeJson(file, next);
    return next;
  }

  listAgents(sessionId?: string, problems?: string[]): Agent[] {
    const dirs = sessionId === undefined ? this.subdirs(this.paths.agentsDir) : [this.paths.agentDir(sessionId)];
    return dirs.flatMap((dir) => this.readAll(dir, readAgent, problems)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  // ── Results and images ──────────────────────────────────────────────────

  addResult(input: ResultInput): Result {
    this.requireSession(input.sessionId);
    const images: { id: string; caption?: string }[] = [];
    try {
      return this.writeResult(input, images);
    } catch (error) {
      // No partial result: images copied for it are removed again.
      for (const image of images) {
        const stored = this.imageFile(image.id);
        if (stored) fs.rmSync(stored.file, { force: true });
      }
      throw error;
    }
  }

  private writeResult(input: ResultInput, images: { id: string; caption?: string }[]): Result {
    for (const [i, img] of (input.images ?? []).entries()) images.push(compact({ id: this.copyImage(img.path, `images[${i}]`), caption: img.caption }));
    const side = (i: number, which: string) => {
      const image = images[i];
      if (!image) throw new InputError(`compare.${which}: no image at index ${i} (there are ${images.length})`);
      return image.id;
    };
    const result = readResult({
      id: newId("r"),
      sessionId: input.sessionId,
      title: input.title,
      summary: input.summary ?? "",
      status: input.status ?? "ok",
      at: this.stamp(),
      url: input.url,
      images,
      compare: input.compare ? { before: side(input.compare.before, "before"), after: side(input.compare.after, "after") } : undefined,
      assumptions: input.assumptions ?? [],
      decisions: input.decisions ?? [],
      checks: input.checks ?? [],
    });
    writeJson(this.paths.result(result.id), result);
    return result;
  }

  markResultSeen(resultId: string): Result {
    return this.updateResult(resultId, (r) => (r.seenAt ? r : { ...r, seenAt: this.stamp() }));
  }

  /**
   * Marks these results seen, each under its own lock: one the store no longer holds is named in `missing`,
   * one that cannot be marked (unreadable) in `failed` with its reason, and the others are still marked;
   * `unexpected` is told every error that is not a refusal of the input; running it again is safe.
   */
  markResultsSeen(resultIds: readonly string[], unexpected: (resultId: string, error: unknown) => void): MarkedSeen {
    const marked: MarkedSeen = { seen: 0, missing: [], failed: [] };
    for (const resultId of new Set(resultIds)) {
      try {
        this.markResultSeen(resultId);
        marked.seen++;
      } catch (error) {
        if (error instanceof MissingError) {
          marked.missing.push(resultId);
          continue;
        }
        if (!(error instanceof InputError)) unexpected(resultId, error);
        marked.failed.push({ id: resultId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return marked;
  }

  /** Changes a result under its lock; one `change` returns unchanged is not written. */
  private updateResult(resultId: string, change: (current: Result) => Result): Result {
    const file = this.paths.result(resultId);
    return withLock(file, () => {
      const raw = readJson(file);
      if (raw === undefined) throw new MissingError(`no result ${resultId} in the store`);
      const current = readResult(raw, file);
      const next = change(current);
      if (next !== current) writeJson(file, next);
      return next;
    });
  }

  listResults(problems?: string[]): Result[] {
    return this.readAll(this.paths.resultsDir, readResult, problems).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Copies an image into the store after checking its size and content type; returns its id. */
  private copyImage(source: string, where: string): string {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(source);
    } catch (error) {
      throw new InputError(`${where}: cannot read ${source} (${(error as Error).message})`);
    }
    if (!stat.isFile()) throw new InputError(`${where}: ${source} is not a file`);
    if (stat.size > IMAGE_MAX_BYTES) throw new InputError(`${where}: ${source} is larger than ${IMAGE_MAX_MB} MB`);
    return this.addImage(fs.readFileSync(source), `${where}: ${source}`);
  }

  /** Keeps an image (copied from a file, or attached on the desk) after checking it is one; returns its id. */
  addImage(data: Buffer, where = "image"): string {
    if (data.length > IMAGE_MAX_BYTES) throw new InputError(`${where} is larger than ${IMAGE_MAX_MB} MB`);
    const ext = imageType(data);
    if (!ext) throw new InputError(`${where} is not a PNG, JPEG, WebP or GIF image`);
    const imageId = newId("img");
    writeAtomic(this.paths.image(imageId, ext), data);
    return imageId;
  }

  imageFile(imageId: string): { file: string; ext: ImageExt } | undefined {
    for (const ext of Object.keys(IMAGE_TYPES) as ImageExt[]) {
      const file = this.paths.image(imageId, ext);
      if (fs.existsSync(file)) return { file, ext };
    }
    return undefined;
  }

  // ── Reviews ─────────────────────────────────────────────────────────────
  // reviews/<id>/review.json, round-<n>.html (the last few rounds), round-<n>-answers.json (the saved
  // state of every round before the latest that saved any) and state.json (the saved state of the round
  // it names), all changed under the lock of review.json.

  getReview(reviewId: string): Review | undefined {
    const file = this.paths.review(reviewId);
    const raw = readJson(file);
    return raw === undefined ? undefined : readReview(raw, file);
  }

  /** Every review, the one published last first. */
  listReviews(problems?: string[]): Review[] {
    const out: Review[] = [];
    for (const dir of this.subdirs(this.paths.reviewsDir)) {
      const file = path.join(dir, "review.json");
      try {
        const raw = readJson(file);
        if (raw !== undefined) out.push(readReview(raw, file)); // undefined: a review being created, or a folder left by a failed one
      } catch (error) {
        if (!problems) throw error;
        problems.push((error as Error).message);
      }
    }
    return out.sort((a, b) => latestRoundAt(b).localeCompare(latestRoundAt(a)) || b.id.localeCompare(a.id));
  }

  /**
   * From when a review's unopened round calls the developer (reviewNeedsYou): written once, at the
   * first desk start or publish on a store without it, so the rounds published before stay quiet. A
   * file that cannot be read is named in `problems` and counts from the cut-off read before it, else from
   * when it was found so, never earlier; its lock is taken only to write a missing one.
   */
  reviewAlertsSince(problems: string[]): string {
    const file = this.paths.reviewAlerts;
    try {
      const known = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
      if (this.alertsSince && known && sameStamp(this.alertsSince.file, known)) return this.alertsSince.since;
      if (!known) this.startReviewAlerts();
      // Its stamp before its text: a file replaced in between is read again next time, never cached as new.
      const stat = fs.statSync(file, { bigint: true });
      const raw = readJson(file);
      if (raw === undefined) throw new Error(`${file}: removed while it was read; it is written again at the next look`);
      const since = new Date(isoTime(fields(raw, file).since, `${file}: since (delete the file to count the reviews published from then)`)).toISOString();
      this.alertsSince = { since, file: { ino: stat.ino, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs } };
      this.alertsFallback = undefined;
      return since;
    } catch (error) {
      problems.push(reasonOf(error));
      return (this.alertsFallback ??= this.alertsSince?.since ?? this.stamp());
    }
  }

  /** Writes review-alerts.json now when the store has none; never reads one already there. Takes its lock. */
  private startReviewAlerts(): void {
    const file = this.paths.reviewAlerts;
    withLock(file, () => {
      if (!fs.existsSync(file)) writeJson(file, { since: this.stamp() });
    });
  }

  /**
   * Publishes a page for the developer to review, or the next round of the review it continues, named
   * only by a signal, never guessed: the open review of the project with that very title (case aside);
   * `roundOf` (--round-of), the round taking `title` as the review's, refused when no such review is in
   * the store, when it is closed or of another project, or when another open review of the project has
   * that title; `marked`, the review the page itself names (its `agent-desk-round-of` tag), taken the
   * same way when this conversation published a round of it, else refused saying why; or, within this
   * conversation only, its one open review whose title is this one without a round marker such as
   * ", ronda 5" (`reviewOfTitle`). Signals naming different reviews publish nothing (RoundConflict).
   * Under a title that continues no review, while this conversation has open reviews in the project
   * whose latest round it published (`conversationReviews`), it is refused naming them unless
   * `separate` asks for a new review. A next round starts with an empty saved state: the round before
   * keeps its own in round-<n>-answers.json. The page of the last REVIEW_ROUNDS_KEPT rounds is kept.
   */
  publishReview(input: ReviewPublish & { roundOf?: string; separate?: boolean; marked?: string }): Review {
    if (input.roundOf !== undefined && input.separate) throw new InputError("a page is the next round of a review (--round-of) or a separate review (--new), not both");
    return this.publish(input, { named: input.roundOf, separate: input.separate, marked: input.marked, unsure: "refuse" }).review;
  }

  /**
   * Publishes a page the session opened in the browser, as publishReview would, but what publishReview
   * refuses for want of a signal is published as a new review: one the page's tag names but cannot
   * continue says why (`unfollowed`), and one under a title of its own while the conversation has open
   * reviews in the project names them (`Review.mayContinue`). Signals that disagree still publish
   * nothing (RoundConflict). `continued`: the review's title before, when the page continues it under another.
   */
  publishOpenedPage(input: ReviewPublish & { marked?: string }): { review: Review; continued?: string; unfollowed?: string } {
    return this.publish(input, { marked: input.marked, unsure: "new" });
  }

  /** The open review a page of `sessionId` titled `title` continues by its title (reviewOfTitle), as publishing it would read it. */
  reviewOfTitle(sessionId: string, title: string): Review | undefined {
    const session = this.getSession(sessionId);
    return session && reviewOfTitle(this.listReviews(), session.project.dir, title, this.ofConversation(session.id));
  }

  /** `named`: the review this is the next round of (--round-of); `unsure`: what a page that does not say which review it continues gets (see publishReview, publishOpenedPage). */
  private publish(input: ReviewPublish, how: { named?: string | undefined; marked?: string | undefined; separate?: boolean | undefined; unsure: "refuse" | "new" }): { review: Review; continued?: string; unfollowed?: string } {
    const session = this.getSession(input.sessionId);
    if (!session) throw new InputError(`no session ${input.sessionId} in the store; it registers when its first hook runs`);
    const title = reviewTitle(input.title.trim(), "title");
    const bytes = Buffer.byteLength(input.html);
    if (bytes > REVIEW_PAGE_MAX) throw new InputError(`the page is ${bytes} bytes with its images, more than the ${REVIEW_PAGE_MAX} a review takes`);
    const project = { name: session.project.name, dir: session.project.dir };
    const { named, marked } = how;
    return withLock(this.paths.reviewsLock, () => {
      const reviews = this.listReviews();
      const ofConversation = this.ofConversation(session.id);
      const titled = reviewOfTitle(reviews, project.dir, title, ofConversation);
      let existing: Review | undefined;
      let unfollowed: string | undefined;
      let mayContinue: string[] | undefined;
      if (named !== undefined) {
        const problem = roundOfProblem(reviews, named, project.dir, title, "--round-of");
        if (problem !== undefined) throw new InputError(problem);
        if (marked !== undefined && marked !== named) throw new RoundConflict(`--round-of names review ${named} and the page's agent-desk-round-of tag names review ${marked}; write in the tag the review it continues, or take it out; nothing was published`);
        existing = reviews.find((r) => r.id === named);
      } else if (how.separate) {
        if (marked !== undefined) throw new RoundConflict(`the page's agent-desk-round-of tag names review ${marked}, and --new asks for a separate review; take the tag out of the page, or publish without --new; nothing was published`);
        const other = reviews.find((r) => !r.closedAt && r.project.dir === project.dir && r.title.toLowerCase() === title.toLowerCase());
        if (other) throw new InputError(`review ${other.id} of this project, open, has that title already: publish without --new for its next round, or give the new review another title; nothing was published`);
      } else {
        if (marked !== undefined) {
          if (titled && titled.id !== marked) throw new RoundConflict(`the page's agent-desk-round-of tag names review ${marked}, and its title ${JSON.stringify(title)} continues review ${titled.id} ${JSON.stringify(titled.title)}; write in the tag the review it continues, or give the page another title; nothing was published`);
          // The tag names the review the title continues: that signal alone suffices, whoever published it.
          const problem = titled?.id === marked ? undefined : roundOfProblem(reviews, marked, project.dir, title, "the page's agent-desk-round-of tag", ofConversation);
          if (problem === undefined) existing = reviews.find((r) => r.id === marked);
          else if (how.unsure === "refuse") throw new InputError(`${problem}; nothing was published`);
          else unfollowed = problem;
        }
        existing ??= titled;
        const candidates = existing ? [] : conversationReviews(reviews, project.dir, ofConversation);
        if (candidates.length > 0 && how.unsure === "refuse") throw new InputError(`${unnamedRound(candidates)}; nothing was published`);
        if (candidates.length > 0) mayContinue = candidates.map((r) => r.id);
      }
      const continued = how.unsure === "new" && existing && existing.title.toLowerCase() !== title.toLowerCase() ? existing.title : undefined;
      const reviewId = existing?.id ?? newId("rv");
      return withLock(this.paths.review(reviewId), () => {
        const current = existing && this.getReview(reviewId);
        // closeReview takes only the review's lock: it may have closed it since it was listed.
        if (existing && (!current || current.closedAt)) throw new InputError(`review ${reviewId} was closed while this page was published; nothing was published: publish it again${named === undefined ? "" : " without --round-of"} to start a new review`);
        const before = current?.rounds.at(-1)?.n ?? 0;
        const n = before + 1;
        // Taken before the round's stamp: a store without the cut-off gets it now, and this round counts.
        this.startReviewAlerts();
        const round = compact({ n, at: this.stamp(), sessionId: session.id, bytes, page: input.page });
        // The round before keeps its answers, its progress among them: the new round starts with none (reviewState).
        const review = readReview(
          current
            ? compact({ ...current, title, sessionId: session.id, rounds: [...current.rounds, round], hasSummary: false, progress: undefined })
            : compact({ id: reviewId, title, project, sessionId: session.id, rounds: [round], hasSummary: false, sends: [], mayContinue }),
          this.paths.review(reviewId),
        );
        const answers = current ? this.roundState(reviewId, before) : undefined;
        const written: string[] = [];
        try {
          const page = this.paths.reviewRound(reviewId, n);
          writeAtomic(page, input.html);
          written.push(page);
          if (answers !== undefined) {
            // Written only while round `before` is the latest, under the review's lock: never over a finished round's.
            const kept = this.paths.reviewRoundAnswers(reviewId, before);
            writeJson(kept, answers);
            written.push(kept);
          }
          writeJson(this.paths.review(reviewId), review);
        } catch (error) {
          this.undoPublish(reviewId, n, current === undefined, written, error);
        }
        for (const old of review.rounds.slice(0, -REVIEW_ROUNDS_KEPT)) fs.rmSync(this.paths.reviewRound(reviewId, old.n), { force: true });
        return compact({ review, continued, unfollowed });
      });
    });
  }

  /**
   * A publish of round `n` failed: what it wrote goes, but only once review.json is known not to list
   * that round (it may have been written before the error); otherwise everything stays, and the error says so.
   */
  private undoPublish(reviewId: string, n: number, created: boolean, written: readonly string[], error: unknown): never {
    let listed: boolean;
    try {
      listed = this.getReview(reviewId)?.rounds.some((r) => r.n === n) ?? false;
    } catch (unread) {
      throw new Error(`publishing round ${n} of review ${reviewId} failed, and its review.json cannot be read to tell whether it lists that round (${reasonOf(unread)}); its files are left as they are`, { cause: error });
    }
    if (listed) throw new Error(`publishing round ${n} of review ${reviewId} failed after its review.json listed it: the round is published`, { cause: error });
    for (const file of written) fs.rmSync(file, { force: true });
    if (created) fs.rmSync(this.paths.reviewDir(reviewId), { recursive: true, force: true });
    throw error;
  }

  /** Whether a round published by `publisher` is of `sessionId`'s conversation: that session, or one whose conversation went on as it (Session.continuedAs). */
  private ofConversation(sessionId: string): (publisher: string) => boolean {
    const known = new Map<string, boolean>();
    return (publisher) => {
      let is = known.get(publisher);
      if (is === undefined) {
        is = [...continuedFrom(publisher, (i) => this.getSession(i))].some((s) => s.id === sessionId);
        known.set(publisher, is);
      }
      return is;
    };
  }

  /**
   * The saved state each earlier round of the review had when the round after it was published, as kept
   * then (empty for a round that saved nothing), and its late answers apart (`late`); oldest first, rounds
   * with neither left out.
   */
  earlierRoundAnswers(reviewId: string): { round: number; answers: ReviewState; late?: LateAnswers }[] {
    const review = this.getReview(reviewId);
    if (!review) throw new InputError(`no review ${reviewId} in the store`);
    return review.rounds.slice(0, -1).flatMap(({ n }) => {
      const file = this.paths.reviewRoundAnswers(reviewId, n);
      const raw = readJson(file);
      const lateFile = this.paths.reviewRoundLate(reviewId, n);
      const lateRaw = readJson(lateFile);
      const kept = raw === undefined ? undefined : readReviewState(raw, file);
      // A round that saved nothing keeps the ids of the changes it applied all the same (roundState): it has no answers.
      const answers = kept && (Object.keys(kept.data).length > 0 || kept.summary !== undefined) ? kept : undefined;
      if (answers === undefined && lateRaw === undefined) return [];
      const { data, summary, rev } = answers ?? { data: {}, summary: undefined, rev: 0 };
      return [compact({ round: n, answers: compact({ data, summary, rev }), late: lateRaw === undefined ? undefined : readLateAnswers(lateRaw, lateFile) })];
    });
  }

  /** The page of the review's latest round, as published (images inlined). */
  reviewPage(reviewId: string): { review: Review; html: string } | undefined {
    const review = this.getReview(reviewId);
    const latest = review?.rounds.at(-1);
    if (!review || !latest) return undefined;
    return { review, html: fs.readFileSync(this.paths.reviewRound(reviewId, latest.n), "utf8") };
  }

  /** The saved state of the review's latest round: empty, at the revision reached so far, until its page first writes to it. */
  reviewState(reviewId: string): ReviewState {
    const latest = this.getReview(reviewId)?.rounds.at(-1)?.n;
    return latest === undefined ? { data: {}, rev: 0 } : this.latestState(reviewId, latest).state;
  }

  /**
   * The stored saved state, of the round it was saved in (`round`; an older store's file says none and is
   * of the latest round), and the latest round's view of it: empty when it is an earlier round's.
   */
  private latestState(reviewId: string, latest: number): { stored: (ReviewState & { round: number }) | undefined; tagged: boolean; state: ReviewState } {
    const file = this.paths.reviewState(reviewId);
    const raw = readJson(file);
    if (raw === undefined) return { stored: undefined, tagged: false, state: { data: {}, rev: 0 } };
    const read = readReviewState(raw, file);
    const { round = latest, ...state } = read;
    return { stored: { ...state, round }, tagged: read.round !== undefined, state: round === latest ? state : { data: {}, rev: state.rev } };
  }

  /**
   * Round `n`'s saved state, to keep with it when the next round is published, with the changes it applied
   * (`applied`), kept also when it saved nothing: a change of it sent again after its answer was lost is answered
   * then, never refused as stale (changeReviewState). Undefined when it holds neither.
   */
  private roundState(reviewId: string, n: number): (ReviewState & { round: number; applied?: Applied }) | undefined {
    const { stored, tagged } = this.latestState(reviewId, n);
    if (!stored || stored.round !== n) return undefined;
    // An older store's file says no round: it is tagged first, so it never reads as the next round's.
    if (!tagged) writeJson(this.paths.reviewState(reviewId), stored);
    const applied = appliedTo(this.appliedIn(reviewId, n, stored), undefined);
    return Object.keys(stored.data).length === 0 && stored.summary === undefined && applied === undefined ? undefined : compact({ ...stored, applied });
  }

  /**
   * The last change of each sender applied to round `round`'s saved state: in state.json while it holds that round
   * (`stored`), else as kept with the round's answers when the next round was published (none for a round never
   * saved to, or not published yet).
   */
  private appliedIn(reviewId: string, round: number, stored: { round: number } | undefined): Map<string, string> {
    const file = stored?.round === round ? this.paths.reviewState(reviewId) : this.paths.reviewRoundAnswers(reviewId, round);
    return appliedOf(readJson(file), file);
  }

  /**
   * Applies what the page changed in round `change.round`, under the review's lock: refused as stale
   * when a newer round was published since (its answers would be recorded as that round's). Two
   * devices writing at once merge per key, the later write winning on a key both set. Every accepted
   * change counts one `rev`. An empty `summary` clears it; a counter text that names no "done of
   * total" leaves the progress.
   */
  changeReviewState(reviewId: string, change: ReviewChange, from: "local" | "remote"): { rev: number; again?: true } {
    const file = this.paths.review(reviewId);
    return withLock(file, () => {
      const review = this.getReview(reviewId);
      const latest = review?.rounds.at(-1)?.n;
      if (!review || latest === undefined) throw new InputError(`no review ${reviewId} in the store`);
      const before = readJson(this.paths.reviewState(reviewId));
      const { stored, state } = this.latestState(reviewId, latest);
      // Applied already in its round, its answer lost on the way: the desk's answer again, whatever changed since,
      // also once a newer round is out, so it is never refused as stale and kept again as late answers.
      if (isApplied(this.appliedIn(reviewId, change.round, stored), change)) return { rev: state.rev, again: true };
      if (change.round !== latest) throw new StaleReview(`the review has a new round, ${latest}, since round ${change.round} was shown; what was changed in round ${change.round} was not saved into it`, state.rev, latest);
      const data = new Map(Object.entries(state.data));
      applyOps(mapView(data), change.ops);
      const nextData = Object.fromEntries(data);
      checkReviewData(nextData, state.data[OPTIONS_KEY], "the review's saved state");
      const summary = change.summary === undefined ? state.summary : change.summary === "" ? undefined : change.summary;
      // The ids applied are those of this round: an earlier round's are kept with its answers (roundState).
      const next = compact({ data: nextData, summary, rev: state.rev + 1, round: latest, applied: appliedTo(this.appliedIn(reviewId, latest, stored), change) });
      const changed = change.ops.length > 0 || change.summary !== undefined;
      const progress = change.progress === undefined ? undefined : parseProgress(change.progress);
      const at = this.stamp();
      const nextReview = readReview(
        compact({
          ...review,
          progress: progress ?? review.progress,
          hasSummary: summary !== undefined,
          ...(changed ? { updatedAt: at, updatedFrom: from } : {}),
        }),
        file,
      );
      writeBoth(this.paths.reviewState(reviewId), before, next, file, nextReview);
      return { rev: next.rev };
    });
  }

  /**
   * Keeps what round `change.round`'s page changed after a newer round replaced it (a device offline, a
   * frame still showing it) as that round's late answers, under the review's lock: apart from what the
   * round held when the next was published (round-<n>-answers.json) and from every later round's state.
   * The round stays closed: the review's rounds, opening, sends and progress are left as they are, so
   * nothing calls the developer; `Review.late` says the session has not seen them. Refused, keeping
   * nothing: a closed review (ReviewClosed), a round that is the latest or was never published, nothing
   * but a counter's text (no answer).
   * Two devices' late answers to one round merge by arrival under the lock, as a round's own saved state
   * does: per field, the later arrival wins a field both changed, and a clear drops what arrived before it.
   * An operation on a field within a key (a mark) applies to the key as the round's page saw it: the round's
   * answers, under the late answers kept so far.
   */
  keepLateAnswers(reviewId: string, change: ReviewChange): ReviewLate {
    const file = this.paths.review(reviewId);
    return withLock(file, () => {
      const review = this.getReview(reviewId);
      if (!review) throw new InputError(`no review ${reviewId} in the store`);
      const { round } = change;
      if (review.closedAt) throw new ReviewClosed(`review «${review.title}» was closed, so round ${round}'s late answers were not kept`);
      const latest = review.rounds.at(-1)?.n ?? 0;
      if (round === latest) throw new InputError(`round ${round} is the latest of review ${reviewId}: its changes go to its saved state; nothing was kept as late`);
      if (!review.rounds.some((r) => r.n === round)) throw new InputError(`review ${reviewId} has no round ${round}; nothing was kept`);
      if (change.ops.length === 0 && change.summary === undefined) throw new InputError(`no answers to keep for round ${round} of review ${reviewId}: a counter's text alone is none`);
      const lateFile = this.paths.reviewRoundLate(reviewId, round);
      const before = readJson(lateFile);
      const was = before === undefined ? undefined : readLateAnswers(before, lateFile);
      const applied = appliedOf(before, lateFile);
      const known = review.late?.find((m) => m.round === round);
      // Kept already, its answer lost on the way: the desk's answer again.
      if (isApplied(applied, change) && known) return known;
      const answersFile = this.paths.reviewRoundAnswers(reviewId, round);
      const answers = readJson(answersFile);
      const roundData = answers === undefined ? {} : readReviewState(answers, answersFile).data;
      const changes = new Map(Object.entries(was?.changes ?? {}));
      let cleared = was?.cleared ?? false;
      const view: StateView = {
        get: (key) => (changes.has(key) ? (changes.get(key) ?? undefined) : cleared ? undefined : roundData[key]),
        set: (key, value) => void changes.set(key, value),
        remove: (key) => void changes.set(key, null),
        clear: () => ((cleared = true), changes.clear()),
      };
      applyOps(view, change.ops);
      const nextChanges = Object.fromEntries(changes);
      // Removed keys count too: else removes of new keys would grow the file without bound.
      checkReviewData(nextChanges, was?.changes[OPTIONS_KEY] ?? undefined, `round ${round}'s late answers, removed keys included,`);
      const late: LateAnswers & { applied?: Applied } = compact({ round, changes: nextChanges, cleared, summary: change.summary ?? was?.summary, rev: (was?.rev ?? 0) + 1, applied: appliedTo(applied, change) });
      const marks = review.late ?? [];
      const mark: ReviewLate = { ...marks.find((m) => m.round === round), round, rev: late.rev, at: this.stamp() };
      const nextReview = readReview({ ...review, late: [...marks.filter((m) => m.round !== round), mark].sort((a, b) => a.round - b.round) }, file);
      writeBoth(lateFile, before, late, file, nextReview);
      return mark;
    });
  }

  /** The developer opened it on the desk: it, and its latest round, are no longer new. */
  markReviewOpened(reviewId: string): Review {
    return this.updateReview(reviewId, (r) => (roundUnopened(r) ? { ...r, openedAt: this.stamp() } : r));
  }

  /**
   * It leaves the desk, and stays in the store with its answers; `reason` and `by` (the session that
   * closed it) are kept with it. Publishing its title again then starts a new review. Closing a closed
   * review changes nothing: `already` says so.
   */
  closeReview(reviewId: string, how: { reason?: string; by?: string } = {}): { review: Review; already: boolean } {
    let already = false;
    const review = this.updateReview(reviewId, (r) => {
      already = r.closedAt !== undefined;
      return already ? r : compact({ ...r, closedAt: this.stamp(), closedReason: how.reason, closedBy: how.by });
    });
    return { review, already };
  }

  /**
   * Sends the review: `session` delivers its line to the session that published the latest round,
   * as a message from the desk (refused with `Undeliverable` when that session takes none now);
   * `other` only returns the line, to copy into another conversation. Either way the send and the
   * developer's answers (the text the page copied, else how far they got) are recorded, the answers
   * as a closed question of that session, so the project's decisions and History hold them. `note`,
   * the developer's own words, follows the line verbatim in the same message, and is recorded as a
   * second closed question answered on the desk. `seen`: the saved state's revision and the round the
   * page showed; a send from an older one is refused as stale, as a round published meanwhile is not
   * the one answered. `optionsShown`: the options text the sheet showed; when given, a send whose
   * marks read otherwise is refused as stale.
   */
  sendReview(reviewId: string, to: "session" | "other", seen: { rev: number; round: number }, note?: string, optionsShown?: string): { line: string; review: Review } {
    const file = this.paths.review(reviewId);
    return withLock(file, () => {
      const review = this.getReview(reviewId);
      const round = review?.rounds.at(-1)?.n;
      if (!review || round === undefined) throw new InputError(`no review ${reviewId} in the store`);
      if (seen.round !== round) throw new StaleReview(`the review has a new round, ${round}, since round ${seen.round} was shown; look at it, then send it`, this.reviewState(reviewId).rev, round);
      const session = this.sendingTo(review, to);
      const state = this.reviewState(reviewId);
      if (state.rev !== seen.rev) throw new StaleReview(`the review changed since it was shown (saved state ${state.rev}, shown ${seen.rev}); look at it again, then send it`, state.rev);
      if (optionsShown !== undefined && optionsShown !== (optionsText(state.data) ?? "")) throw new StaleReview("the options marked in the page are not the ones shown; look at them again, then send it", state.rev);
      const said = note === undefined ? undefined : reviewNote(note, "note");
      const line = reviewLine(review, round, review.progress, to, said);
      const at = this.stamp();
      const decision = this.reviewDecision(review, round, state, at);
      const noted = said === undefined ? undefined : this.reviewNoteDecision(review, round, said, at);
      const next = readReview({ ...review, sends: [...review.sends, compact({ at, to: to === "session" ? review.sessionId : null, round, progress: review.progress, note: said })] }, file);
      this.recordSend(review, next, [decision, ...(noted ? [noted] : [])], to === "session" ? line : undefined);
      if (to === "session" && session?.state === "working") this.noteSentWhileWorking(session.id, line);
      return { line, review: next };
    });
  }

  /**
   * Sends round `round`'s late answers (keepLateAnswers) as sendReview sends a round, under their own line
   * (lateLine) and decision (`review: { id, round, late: true }`): never as the latest round's, never one of
   * the review's sends, so nothing of its rounds' state changes. `seenRev`: the revision of them the desk
   * showed; refused as stale when more arrived since. Once sent, the session has seen them (Review.late).
   */
  sendLateAnswers(reviewId: string, round: number, to: "session" | "other", seenRev: number): { line: string; review: Review } {
    const file = this.paths.review(reviewId);
    return withLock(file, () => {
      const review = this.getReview(reviewId);
      if (!review) throw new InputError(`no review ${reviewId} in the store`);
      const mark = review.late?.find((m) => m.round === round);
      if (!mark) throw new InputError(`review ${reviewId} has no late answers to round ${round}`);
      if (mark.rev !== seenRev) throw new StaleReview(`more late answers to round ${round} arrived since they were shown; look at them again, then send them`, mark.rev);
      // Two devices showing the notice: the second click would deliver the same line again.
      if (mark.seenBy === "sent" && mark.seenRev === mark.rev) throw new StaleReview(`round ${round}'s late answers were already sent; nothing was sent again`, mark.rev);
      const session = this.sendingTo(review, to);
      const lateFile = this.paths.reviewRoundLate(reviewId, round);
      const raw = readJson(lateFile);
      if (raw === undefined) throw new Error(`${lateFile}: missing, though review.json lists late answers to round ${round}; nothing was sent`);
      const late = readLateAnswers(raw, lateFile);
      const line = lateLine(review, round, to);
      const at = this.stamp();
      const decision = this.reviewDecision(review, round, compact({ data: withoutRemoved(late.changes), summary: late.summary, rev: late.rev }), at, true);
      const seen = { ...mark, seenRev: mark.rev, seenAt: at, seenBy: "sent" as const };
      const next = readReview({ ...review, late: (review.late ?? []).map((m) => (m.round === round ? seen : m)) }, file);
      this.recordSend(review, next, [decision], to === "session" ? line : undefined);
      if (to === "session" && session?.state === "working") this.noteSentWhileWorking(session.id, line);
      return { line, review: next };
    });
  }

  /** The session that published the review's latest round; refused (Undeliverable) when it is where `to` sends and takes no message now. */
  private sendingTo(review: Review, to: "session" | "other"): Session | undefined {
    const session = this.getSession(review.sessionId);
    if (to === "session") {
      if (!session) throw new Undeliverable("the session that published it is no longer on the desk; send it to another conversation");
      if (sessionFinished(session)) throw new Undeliverable("the session that published it has ended; send it to another conversation");
      if (!this.acceptsMessages(session.id)) throw new Undeliverable("the session that published it is not taking messages from the desk right now; send it to another conversation, or write in its terminal");
    }
    return session;
  }

  /**
   * Records a send of the review: its decisions (`recorded`, the first the one delivered), then `next`
   * as review.json; then `delivered`, when given, goes to the session as a message. A failure at any step
   * leaves nothing recorded.
   */
  private recordSend(review: Review, next: Review, recorded: readonly Question[], delivered: string | undefined): void {
    const file = this.paths.review(review.id);
    try {
      for (const q of recorded) writeJson(this.paths.question(q.id, "closed"), q);
      writeJson(file, next);
      const [decision] = recorded;
      if (delivered !== undefined && decision) {
        try {
          this.deliver(decision, delivered, undefined, true, {}); // the line names its review: no question of the session to quote; it is the desk's, never typed as the developer's
        } catch (error) {
          writeJson(file, review);
          throw error;
        }
      }
    } catch (error) {
      for (const q of recorded) fs.rmSync(this.paths.question(q.id, "closed"), { force: true });
      throw new Error(`could not send review ${review.id}; nothing was recorded`, { cause: error });
    }
  }

  /**
   * The developer's answers to a review as a decision of the session that published it: closed at once,
   * never in Needs you. `late`: round `round`'s late answers, named so (the progress is the latest round's).
   */
  private reviewDecision(review: Review, round: number, state: ReviewState, at: string, late = false): Question {
    const reviewed = review.progress && !late ? `${review.progress.done} of ${review.progress.total} reviewed. ` : "";
    // The options marked and what the page copied are the page's text, told apart from the developer's own words by their source.
    const pages = [optionsText(state.data), state.summary].filter((x) => x !== undefined && x !== "");
    // Late answers that set no key (removes, a clear, the copied text emptied) took answers back: "copied no answers" would hide it.
    const none = late && Object.keys(state.data).length === 0 ? "The page's late answers only cleared or removed answers" : "The page copied no answers";
    const answer = pages.length === 0 ? { text: `${reviewed}${none}; agent-desk review ${review.id} shows its saved state.`, via: "desk" as const } : { text: bounded(pages.join("\n\n")), via: "review" as const };
    return readQuestion({
      id: newId("q"),
      sessionId: review.sessionId,
      kind: "question",
      text: `Review «${review.title}», round ${round}${late ? ", late answers" : ""}`,
      options: [],
      askedAt: at,
      status: "answered",
      closedAt: at,
      answer: { ...answer, at },
      review: compact({ id: review.id, round, late: late || undefined }),
    });
  }

  /** The developer's note sent with a review, as their answer given on the desk: a decision of its own, beside the page's answers. */
  private reviewNoteDecision(review: Review, round: number, note: string, at: string): Question {
    return readQuestion({
      id: newId("q"),
      sessionId: review.sessionId,
      kind: "question",
      text: `Note on the review «${review.title}», round ${round}`,
      options: [],
      askedAt: at,
      status: "answered",
      closedAt: at,
      answer: { text: note, via: "desk", at },
      review: { id: review.id, round, note: true },
    });
  }

  /** A review read to be shown to a session, dated before it is read, for recordReviewRead; undefined when there is none. */
  reviewToShow(reviewId: string): ShownReview | undefined {
    const at = this.stamp();
    const review = this.getReview(reviewId);
    return review && { review, at };
  }

  /**
   * Records that `sessionId` read the review, once what it reads was shown to it (so a read that failed
   * leaves the review unread): the round shown, dated when it was read, so a round published or a send made
   * while it was being shown stays unread; and as seen each round's late answers up to `lateRead`, the
   * revision shown per round (a later arrival stays unseen). Outside a session nothing is recorded.
   */
  recordReviewRead(shown: ShownReview, sessionId: string | undefined, lateRead: ReadonlyMap<number, number>): Review {
    const { review, at } = shown;
    if (sessionId === undefined) {
      const now = this.getReview(review.id);
      if (!now) throw new InputError(`no review ${review.id} in the store`);
      return now;
    }
    const late = (r: Review) =>
      r.late?.map((m) => {
        const seenRev = Math.min(m.rev, lateRead.get(m.round) ?? 0);
        return seenRev > (m.seenRev ?? 0) ? { ...m, seenRev, seenAt: at, seenBy: "read" as const } : m;
      });
    const read = { at, sessionId, round: review.rounds.at(-1)?.n ?? 1 };
    // A read shown later but recorded first stays: this one is older.
    return this.updateReview(review.id, (r) => compact({ ...r, collected: r.collected && r.collected.at > at ? r.collected : read, late: late(r) }));
  }

  /**
   * The developer wrote to `sessionId` in its terminal while it waited: each open review whose latest
   * round that session published, that the developer opened on the desk and that was not sent since,
   * takes it as that round's answer. A round never opened was never seen, and a page that counts its
   * marks is answered by them: nothing typed answers either.
   */
  answerReviewsInTerminal(sessionId: string, problems?: string[]): Review[] {
    const at = this.stamp();
    const waiting = (r: Review) => {
      const latest = r.rounds.at(-1);
      return !r.closedAt && takesTypedAnswer(r) && latest?.sessionId === sessionId && latest.at <= at && latestRoundOpened(r, at) && r.answered?.round !== latest.n && !roundSent(r) ? latest : undefined;
    };
    return this.listReviews(problems)
      .filter((r) => waiting(r))
      .map((r) =>
        this.updateReview(r.id, (cur) => {
          const latest = waiting(cur);
          return latest ? { ...cur, answered: { at, round: latest.n } } : cur;
        }),
      );
  }

  /** Changes a review under its lock; one `change` returns unchanged is not written. */
  private updateReview(reviewId: string, change: (current: Review) => Review): Review {
    const file = this.paths.review(reviewId);
    return withLock(file, () => {
      const current = this.getReview(reviewId);
      if (!current) throw new InputError(`no review ${reviewId} in the store`);
      const next = change(current);
      if (next !== current) writeJson(file, readReview(next, file));
      return next;
    });
  }

  // ── Services, metrics, seen ─────────────────────────────────────────────

  addService(input: { sessionId: string; name: string; url: string; detected?: boolean }): Service {
    this.requireSession(input.sessionId);
    const existing = this.listServices().find((s) => s.sessionId === input.sessionId && s.name === input.name);
    const service = readService(compact({ id: existing?.id ?? newId("svc"), ...input, startedAt: this.stamp() }));
    writeJson(this.paths.service(service.id), service);
    return service;
  }

  removeService(sessionId: string, name: string): boolean {
    const found = this.listServices().filter((s) => s.sessionId === sessionId && s.name === name);
    for (const s of found) fs.rmSync(this.paths.service(s.id), { force: true });
    return found.length > 0;
  }

  listServices(problems?: string[]): Service[] {
    return this.readAll(this.paths.servicesDir, readService, problems);
  }

  /** Merges what one writer knows (the status line, a hook) into the session's metrics. */
  mergeMetrics(metrics: Omit<Metrics, "at">): Metrics {
    const file = this.paths.metrics(metrics.sessionId);
    return withLock(file, () => {
      const raw = readJson(file);
      const current = raw === undefined ? undefined : readMetrics(raw, file);
      const next = readMetrics({ ...current, ...metrics, at: this.stamp() }, file);
      writeJson(file, next);
      return next;
    });
  }

  /** How the plan windows have filled, the current one and the last few; read for the forecast, an unreadable file only costs it. */
  planHistory(problems?: string[]): PlanHistory {
    try {
      return this.readPlan();
    } catch (error) {
      problems?.push((error as Error).message);
      return {};
    }
  }

  private readPlan(): PlanHistory {
    const raw = readJson(this.paths.plan);
    return raw === undefined ? {} : readPlanHistory(raw, this.paths.plan);
  }

  /** Throws, and keeps the file as it is, when the history kept so far cannot be read: never overwrites it. */
  recordPlan(windows: PlanWindow[], at: string): void {
    withLock(this.paths.plan, () => {
      let before: PlanHistory;
      try {
        before = this.readPlan();
      } catch (error) {
        throw new Error(`plan usage not recorded: ${(error as Error).message}; the file is kept as it is, fix or remove it`, { cause: error });
      }
      const after = addSamples(before, windows, at);
      if (JSON.stringify(after) !== JSON.stringify(before)) writeJson(this.paths.plan, after);
    });
  }

  getMetrics(sessionId: string): Metrics | undefined {
    const file = this.paths.metrics(sessionId);
    const raw = readJson(file);
    return raw === undefined ? undefined : readMetrics(raw, file);
  }

  listMetrics(problems?: string[]): Metrics[] {
    return this.readAll(this.paths.metricsDir, readMetrics, problems);
  }

  /** The cut-off an earlier page wrote when it marked everything seen: results before it are still not new. */
  getSeen(): Seen | undefined {
    const raw = readJson(this.paths.seen);
    return raw === undefined ? undefined : readSeen(raw, this.paths.seen);
  }


  // ── Saved replies ───────────────────────────────────────────────────────

  /**
   * The developer's saved replies and their revision, raised by every save (0 before any, and for a
   * file kept before it had one); a file that cannot be read reads as none at revision 0, with why in `problems`.
   */
  savedReplies(problems: string[]): SavedReplies {
    const file = this.paths.replies;
    try {
      const raw = readJson(file);
      if (raw === undefined) return { replies: [], rev: 0 };
      const f = fields(raw, file);
      return { replies: readSavedReplies(f.replies, `${file}: replies`), rev: f.rev === undefined ? 0 : int(f.rev, `${file}: rev`) };
    } catch (error) {
      // Every reason names the file: readJson's and the checks' own.
      problems.push((error as Error).message);
      return { replies: [], rev: 0 };
    }
  }

  /**
   * Replaces the saved replies with `replies`, checked, when they were edited from revision `seenRev`;
   * refused with `StaleReplies`, the file unchanged, when another device saved since. Returns them as kept.
   */
  saveReplies(replies: unknown, seenRev: number): SavedReplies {
    const kept = readSavedReplies(replies, "replies");
    const file = this.paths.replies;
    return withLock(file, () => {
      // An unreadable file is the one a save replaces: the editor already showed why it could not be read.
      const { rev } = this.savedReplies([]);
      if (rev !== seenRev) throw new StaleReplies(`the saved replies changed on another device since this editor opened (revision ${rev}, edited from ${seenRev}); your text is kept: save again to replace them with it`, rev);
      const next = { replies: kept, rev: rev + 1 };
      writeJson(file, next);
      return next;
    });
  }

  // ── Closed projects ─────────────────────────────────────────────────────

  /**
   * The projects the developer closed, as kept: which of them are closed now is derived at every read
   * (`closedNow`). A file that cannot be read reads as none, with why in `problems`: every project shows.
   */
  closedProjects(problems: string[]): ClosedProject[] {
    try {
      return this.readClosedProjects();
    } catch (error) {
      // Every reason names the file: readJson's and the checks' own.
      problems.push(`${reasonOf(error)}; every project is shown until the file is fixed or removed`);
      return [];
    }
  }

  private readClosedProjects(): ClosedProject[] {
    const raw = readJson(this.paths.closedProjects);
    return raw === undefined ? [] : readClosedProjects(raw, this.paths.closedProjects);
  }

  /**
   * Replaces the projects kept as closed with what `change` makes of them (`at`: the time of this change),
   * checked; the same ones are not written again. Throws, and keeps the file as it is, when those kept so
   * far cannot be read: never overwrites it. Returns them as kept.
   */
  changeClosedProjects(change: (kept: ClosedProject[], at: string) => ClosedProject[]): ClosedProject[] {
    const file = this.paths.closedProjects;
    return withLock(file, () => {
      let kept: ClosedProject[];
      try {
        kept = this.readClosedProjects();
      } catch (error) {
        throw new Error(`closed projects not changed: ${reasonOf(error)}; the file is kept as it is, fix or remove it`, { cause: error });
      }
      const next = readClosedProjects({ projects: change(kept, this.stamp()) }, file);
      if (JSON.stringify(next) !== JSON.stringify(kept)) writeJson(file, { projects: next });
      return next;
    });
  }

  // ── Cards lost by hand ──────────────────────────────────────────────────

  /**
   * The cards hand edits took off the boards, waiting for the developer's answer, and those answered lately
   * (BoardLosses). A file that cannot be read reads as none, with why in `problems`.
   */
  boardLosses(problems: string[]): BoardLosses {
    try {
      return this.readBoardLosses();
    } catch (error) {
      problems.push(`${reasonOf(error)}; the cards hand edits took off the boards are not shown until the file is fixed, or removed, which forgets the notices it held`);
      return { losses: [], settled: [] };
    }
  }

  private readBoardLosses(): BoardLosses {
    const raw = readJson(this.paths.boardLosses);
    return raw === undefined ? { losses: [], settled: [] } : readBoardLosses(raw, this.paths.boardLosses);
  }

  /**
   * Keeps the cards a board write found taken away by hand, each until the developer answers, and ends those whose card
   * is `back` (`withLosses`; KeepLosses). Throws, keeping the file as it is, when what is kept cannot be read and there
   * is a card to keep: never overwrites it. With none to keep, a file that is not JSON or not the losses' form is left
   * to the desk's state, which says so at every state (`boardLosses`), and ends nothing: a loss in it whose card is back
   * meanwhile shows again, once the file is put right, if that card is then deleted. A file that cannot be read at all
   * (EACCES, EIO) throws.
   */
  keepBoardLosses(found: readonly BoardLoss[], back: BoardBack): void {
    if (found.length === 0) {
      let kept: BoardLosses;
      try {
        kept = this.readBoardLosses();
      } catch (error) {
        // Intended for a file that does not parse (readJson's cause) or check: nothing to keep, and a notice in it shows nowhere; the desk names the file at every state.
        if (error instanceof InputError || (error instanceof Error && error.cause instanceof SyntaxError)) return;
        throw error;
      }
      if (!kept.losses.some((l) => isBack(l, back))) return;
    }
    this.changeBoardLosses((kept) => withLosses(kept, found, back));
  }

  /**
   * Answers the loss of `project`'s card `id` (`settleLoss`; `shown`, as the desk showed it, for one no write kept yet): it
   * leaves the list, never shown again for the same text. The loss answered; undefined when none waits.
   */
  settleBoardLoss(project: string, id: string, shown?: BoardLoss): BoardLoss | undefined {
    let loss: BoardLoss | undefined;
    this.changeBoardLosses((kept) => {
      const settled = settleLoss(kept, project, id, shown);
      loss = settled?.loss;
      return settled?.kept ?? kept;
    });
    return loss;
  }

  private changeBoardLosses(change: (kept: BoardLosses) => BoardLosses): void {
    const file = this.paths.boardLosses;
    withLock(file, () => {
      let kept: BoardLosses;
      try {
        kept = this.readBoardLosses();
      } catch (error) {
        throw new Error(`the cards hand edits took off the boards were not changed: ${reasonOf(error)}; the file is kept as it is: fix it, or remove it, which forgets the notices it held`, { cause: error });
      }
      const next = readBoardLosses(change(kept), file);
      if (JSON.stringify(next) !== JSON.stringify(kept)) writeJson(file, next);
    });
  }

  // ── Conversation ────────────────────────────────────────────────────────

  /**
   * Adds a message to the session's conversation, keeping its latest MESSAGES_KEPT, and counts it on
   * the session (written after the message, so a reader that sees the count finds the message).
   */
  addMessage(input: { sessionId: string; from: MessageAuthor; sender?: string; text: string; via?: "terminal" | "desk"; images?: string[]; step?: boolean }): ConversationEntry {
    return this.addEntry(input);
  }

  /**
   * The session's context started compacting: it shows as under way until `endCompaction`. A start
   * seen again replaces the one before.
   */
  startCompaction(sessionId: string, trigger: CompactionTrigger): Session {
    return this.updateSession(sessionId, (s) => ({ ...s, compacting: { trigger, since: this.stamp() } }));
  }

  /**
   * The compaction under way is over. Done (`compacted`), it joins the conversation as an entry at this
   * time with how it started, if that was seen; otherwise (the session went on or ended without it) it
   * only stops showing, and with none under way and no `change` nothing is written. `change` goes into
   * the session in the same write, given the record before the compaction is dropped. Returns the entry added.
   */
  endCompaction(sessionId: string, { compacted }: { compacted: boolean }, change?: (s: Session) => Session): ConversationEntry | undefined {
    const started = this.requireSession(sessionId).compacting;
    const over = (s: Session): Session => {
      const { compacting: _compacting, ...rest } = change ? change(s) : s;
      return rest;
    };
    if (compacted) return this.addEntry({ sessionId, from: "session", text: "", compaction: compact({ trigger: started?.trigger }) }, over);
    if (started || change) this.updateSession(sessionId, over);
    return undefined;
  }

  /**
   * Adds messages to the session's conversation under its lock, so two callers never add the same ones:
   * `pick` is given the session as it stands and returns the messages to add, oldest first, and the change
   * written into the session with their count, in one write; with none of either nothing is written.
   * A message may carry how far its adapter had read with it (`stepsRead`), each further than the one before:
   * an add stopped part way then leaves the session read up to the last message it wrote.
   */
  addMessages(sessionId: string, pick: (s: Session) => EntryPlan): ConversationEntry[] {
    return this.addEntries(sessionId, pick);
  }

  /** Adds an entry to the conversation; `change` goes into the session in the same write that counts it. */
  private addEntry(input: Omit<ConversationEntry, "id" | "at">, change: (s: Session) => Session = (s) => s): ConversationEntry {
    const [entry] = this.addEntries(input.sessionId, () => ({ add: [input], change }));
    if (entry === undefined) throw new Error(`session ${input.sessionId}: an add of one conversation entry added none`);
    return entry;
  }

  /**
   * Adds the entries `plan` returns to the session's conversation and counts them in the session write
   * its `change` goes into. Each is written to a synced temp file before the session's lock is taken;
   * under it the plan is made again from the session as it stands, the staged entries are renamed into
   * place when it asks for the same ones and nothing newer was added since (else they are written again
   * there), and the session is written. An add stopped between those two steps (a hook killed at its time
   * limit) leaves its first entries in place and its session as it was: every add starts from the session
   * with them taken in (`withLeftOver`), so `plan` never asks for them again and its write counts them.
   */
  private addEntries(sessionId: string, plan: (s: Session) => EntryPlan): ConversationEntry[] {
    const dir = this.paths.messageDir(sessionId);
    const early = plan(this.withLeftOver(this.requireSession(sessionId))).add;
    const staged: StagedEntry[] = [];
    const stage = (add: readonly NewEntry[]): StagedEntry[] =>
      add.map((m) => {
        const entry = this.newEntry({ ...m, sessionId });
        const file = this.paths.message(sessionId, entry.id);
        const one = { entry, file, write: stageJson(file, entry) };
        staged.push(one);
        return one;
      });
    try {
      const outside = stage(early);
      const added = this.withSession(sessionId, (found, write) => {
        const current = this.withLeftOver(found);
        const { add, change } = plan(current);
        if (add.length === 0 && change === undefined && current === found) return [];
        const newest = current.countedThrough;
        const same = add.length === early.length && add.every((m, i) => isDeepStrictEqual(m, early[i]));
        // Staged before another add came in, they would sort before what it added.
        const ready = same && (newest === undefined || (outside[0]?.entry.id ?? "") > newest) ? outside : stage(add);
        const renamed: string[] = [];
        try {
          for (const one of ready) {
            one.write.commit();
            renamed.push(one.file);
          }
          const last = ready.at(-1)?.entry.id;
          // Never back: with the clock set back, what it adds sorts before what is counted already.
          const countedThrough = last === undefined || (newest !== undefined && newest > last) ? newest : last;
          const counted = compact({ ...current, messageCount: (current.messageCount ?? 0) + ready.length, countedThrough });
          write(change ? change(counted) : counted);
        } catch (error) {
          takeBack(renamed, error, `could not add ${ready.length} conversation entries to session ${sessionId}`);
        }
        return ready.map((one) => one.entry);
      });
      if (added.length > 0) {
        try {
          this.pruneMessages(sessionId);
        } catch (error) {
          // The entries are in and counted: an add that failed here would be told as not made. The next one prunes again.
          this.errors.report(this.runBy, `session ${sessionId}: its conversation kept entries or temp files past what it keeps`, error);
        }
      }
      return added;
    } finally {
      for (const one of staged) {
        try {
          one.write.discard();
        } catch (error) {
          // Each on its own, and never in place of this add's outcome: one that stays goes once this process has ended (pruneMessages).
          this.errors.report(this.runBy, `session ${sessionId}: a temp file of its conversation could not be removed yet`, error);
        }
      }
    }
  }

  /**
   * `s` with what a stopped add left in its conversation (`addEntries`): the entries past its
   * `countedThrough`, counted, and read up to the newest of them that says how far (`stepsRead`). `s` itself
   * when there is none. Only names newId makes are entries: another file there sorts anywhere.
   */
  private withLeftOver(s: Session): Session {
    const ids = listJson(this.paths.messageDir(s.id)).map((name) => name.slice(0, -".json".length)).filter((name) => isNewId(name, MESSAGE_PREFIX));
    const newest = ids.at(-1);
    const through = s.countedThrough;
    if (newest === undefined || (through !== undefined && newest <= through)) return s;
    // Without countedThrough, a session that counted entries counted them before it was kept: none is left over.
    const left = through === undefined ? ((s.messageCount ?? 0) > 0 ? [] : ids) : ids.filter((id) => id > through);
    let stepsRead: string | undefined;
    for (let i = left.length - 1; i >= 0 && stepsRead === undefined; i--) {
      try {
        stepsRead = this.getMessage(s.id, left[i] ?? "")?.stepsRead;
      } catch {
        // It counts all the same and must not stop every later add: listMessages reports it wherever the conversation is read.
      }
    }
    return compact({ ...s, messageCount: (s.messageCount ?? 0) + left.length, countedThrough: newest, stepsRead: stepsRead ?? s.stepsRead });
  }

  private newEntry(input: Omit<ConversationEntry, "id" | "at">): ConversationEntry {
    return readConversationEntry(compact({ id: newId(MESSAGE_PREFIX), ...input, text: bounded(input.text), at: this.stamp() }));
  }

  /** Keeps the session's latest MESSAGES_KEPT conversation entries, and removes what adds killed before their renames staged. */
  private pruneMessages(sessionId: string): void {
    const dir = this.paths.messageDir(sessionId);
    const names = listJson(dir);
    for (const old of names.slice(0, Math.max(0, names.length - MESSAGES_KEPT))) fs.rmSync(path.join(dir, old), { force: true });
    removeDeadTemps(dir, (base) => base.endsWith(".json"));
  }

  /** Removes a message just added, whose delivery failed or was taken back; false when it was gone already (a recovery finished a delete). */
  private takeBackMessage(entry: ConversationEntry): boolean {
    try {
      fs.rmSync(this.paths.message(entry.sessionId, entry.id));
    } catch (error) {
      if (isCode(error, "ENOENT")) return false;
      throw error;
    }
    this.updateSession(entry.sessionId, (s) => ({ ...s, messageCount: Math.max(0, (s.messageCount ?? 1) - 1) }));
    return true;
  }

  /** Undoes `takeBackMessage`. */
  private putBackMessage(entry: ConversationEntry): void {
    this.rewriteMessage(entry);
    this.updateSession(entry.sessionId, (s) => ({ ...s, messageCount: (s.messageCount ?? 0) + 1 }));
  }

  /** Writes a message of the conversation in place, atomically. */
  private rewriteMessage(entry: ConversationEntry): void {
    writeJson(this.paths.message(entry.sessionId, entry.id), readConversationEntry(entry));
  }

  /**
   * Rewrites, in every session's conversation, the messages `change` returns a new version of (same
   * id, session and time); returns how many. Safe to run again: each file is replaced atomically.
   */
  reviseMessages(change: (m: ConversationEntry) => ConversationEntry | undefined, problems?: string[]): number {
    let revised = 0;
    for (const dir of this.subdirs(this.paths.messagesDir)) {
      for (const m of this.readAll(dir, readConversationEntry, problems)) {
        const next = change(m);
        if (!next) continue;
        if (next.id !== m.id || next.sessionId !== m.sessionId || next.at !== m.at) throw new Error(`message ${m.id} of session ${m.sessionId}: a revision keeps its id, session and time`);
        this.rewriteMessage(next);
        revised++;
      }
    }
    return revised;
  }

  getMessage(sessionId: string, messageId: string): ConversationEntry | undefined {
    const file = this.paths.message(sessionId, messageId);
    const raw = readJson(file);
    return raw === undefined ? undefined : readConversationEntry(raw, file);
  }

  /** The session's conversation, oldest first. */
  listMessages(sessionId: string, problems?: string[]): ConversationEntry[] {
    return this.readAll(this.paths.messageDir(sessionId), readConversationEntry, problems).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }

  // ── Projects ────────────────────────────────────────────────────────────

  getProjectScan(projectId: string): ProjectScan | undefined {
    const file = this.paths.project(projectId);
    const raw = readJson(file);
    return raw === undefined ? undefined : readProjectScan(raw, file);
  }

  putProjectScan(scan: ProjectScan): ProjectScan {
    const next = readProjectScan(scan);
    writeJson(this.paths.project(next.id), next);
    return next;
  }

  /**
   * Marks a scan of this project as running, so turn ends in several sessions do not measure the
   * same folders at once. Returns the release function, or undefined while another scan runs
   * (a mark older than 10 minutes is taken as abandoned).
   */
  claimScan(projectId: string): (() => void) | undefined {
    const mark = path.join(this.paths.projectsDir, `.${id(projectId, "project id")}.scanning`);
    ensureDir(this.paths.projectsDir);
    try {
      fs.closeSync(fs.openSync(mark, "wx", 0o600));
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
      if (Date.now() - fs.statSync(mark).mtimeMs < 10 * 60_000) return undefined;
      fs.utimesSync(mark, new Date(), new Date());
    }
    return () => fs.rmSync(mark, { force: true });
  }

  listProjectScans(problems?: string[]): ProjectScan[] {
    return this.readAll(this.paths.projectsDir, readProjectScan, problems);
  }

  // ── Cards passed to a started session ───────────────────────────────────

  /** Records the card a session the desk starts takes at its first SessionStart (CardTake), dated now by this store's clock, the one that judges it late. */
  putCardTake(take: Omit<CardTake, "at">): CardTake {
    const next = readCardTake({ ...take, at: this.stamp() });
    writeJson(this.paths.cardTake(next.sessionId), next);
    return next;
  }

  /**
   * The card session `sessionId` is to take, claimed and removed as it is read, so of two starts reading it one
   * gets it: it is taken once, passed or not. `late`: recorded longer ago than a start takes (STARTING_KEPT_MS),
   * so no longer the developer's choice to pass.
   */
  takeCardTake(sessionId: string): { take: CardTake; late: boolean } | undefined {
    const claimed = this.claim(this.paths.cardTake(sessionId), TAKEN);
    if (claimed === undefined) return undefined;
    try {
      const take = readCardTake(readJson(claimed), claimed);
      return { take, late: this.cardTakeLate(take) };
    } finally {
      fs.rmSync(claimed, { force: true });
    }
  }

  /** Whether a card take was recorded longer ago than a start takes (STARTING_KEPT_MS): its session never started, or never took it. */
  private cardTakeLate(take: CardTake): boolean {
    return this.now().getTime() - Date.parse(take.at) > STARTING_KEPT_MS;
  }

  /**
   * The tidy pass: drops the card takes no session took in time (cardTakeLate, a start that failed before its
   * first hook, a window closed at once), and the claims a reader that died left; returns how many. One that
   * cannot be read is dropped too, said in `problems`.
   */
  dropLateCardTakes(problems: string[]): number {
    const dir = this.paths.cardTakesDir;
    const names = listNames(dir);
    let dropped = 0;
    for (const name of jsonNames(names)) {
      const file = path.join(dir, name);
      try {
        const raw = readJson(file);
        if (raw === undefined || !this.cardTakeLate(readCardTake(raw, file))) continue;
      } catch (error) {
        problems.push(`${file}: ${reasonOf(error)}; dropped, so the session it names takes no card`);
      }
      fs.rmSync(file, { force: true });
      dropped++;
    }
    for (const claim of claimsIn(dir, names, [TAKEN])) {
      if (claim.at !== undefined && this.now().getTime() - claim.at <= STARTING_KEPT_MS) continue;
      fs.rmSync(claim.path, { force: true });
      dropped++;
    }
    return dropped;
  }

  /** Removes what putCardTake recorded for a start that failed. */
  dropCardTake(sessionId: string): void {
    fs.rmSync(this.paths.cardTake(sessionId), { force: true });
  }

  // ── Adapter notes ───────────────────────────────────────────────────────

  /**
   * An adapter's own note on a session (how far it read a file, and what it summed there), opaque to
   * the desk: `change` gets what was noted (undefined at first), validates it, and returns what to note
   * now, or undefined to leave it. It runs under the note's lock, so what it does there is not raced
   * by another hook of the same session. The note is archived with its session.
   */
  updateNote<T>(sessionId: string, key: string, change: (before: unknown) => T | undefined): T | undefined {
    const file = this.paths.note(sessionId, key);
    return withLock(file, () => {
      const next = change(readJson(file));
      if (next !== undefined) writeJson(file, next);
      return next;
    });
  }

  // ── Archive ─────────────────────────────────────────────────────────────

  /**
   * Moves what is older than `cutoff` out of the live store into archive/ (same layout): closed
   * questions, results with their images, and sessions whose conversation ended before `cutoff`
   * (`endedConversations`, a session never seen taken as deleted from the archive only when the one that went on as it
   * ended before `deletedBefore`), with their agents, metrics and services; then the images nothing left shows (attached on the desk
   * to what was archived, or never sent), and projects' resume notes that all ended before `cutoff`.
   * Nothing is deleted here (`deleteFromArchive` does); the page and the hooks stop reading it. A resume record that cannot be read
   * is reported in `problems` and left for its adapter to replace; while a record that could show an
   * image cannot be read, no image is moved (`archiveUnshownImages`).
   */
  archiveOlderThan(cutoff: Date, deletedBefore: Date | undefined, problems: string[] = []): { questions: number; results: number; sessions: number; images: number } {
    const before = cutoff.toISOString();
    const counts = { questions: 0, results: 0, sessions: 0, images: 0 };
    this.noteGoneSessions(problems);
    for (const q of this.readAll(this.paths.questionDir("closed"), readQuestion)) {
      if ((q.closedAt ?? q.askedAt) >= before) continue;
      if (withLock(this.paths.questionLock(q.id), () => this.moveToArchive([this.paths.question(q.id, "closed")], problems)) === "moved") counts.questions++;
    }
    for (const r of this.listResults()) {
      if (r.at >= before) continue;
      const images = r.images.flatMap((image) => this.imageFile(image.id)?.file ?? []);
      if (this.moveToArchive([...images, this.paths.result(r.id)], problems) === "moved") counts.results++;
    }
    const open = new Set(this.openQuestions().map((q) => q.sessionId));
    const over = this.endedConversations(before, deletedBefore, problems);
    for (const s of this.listSessions()) {
      if (open.has(s.id) || !over.has(s.id)) continue;
      const services = this.listServices().filter((v) => v.sessionId === s.id).map((service) => this.paths.service(service.id));
      if (this.moveToArchive([...services, ...this.sessionParts(s.id), this.paths.session(s.id)], problems) !== "moved") continue;
      fs.rmSync(this.paths.sessionInbox(s.id), { recursive: true, force: true }); // listener marks only; answers were withdrawn at the end
      counts.sessions++;
    }
    counts.images = this.archiveUnshownImages(cutoff, problems);
    return counts;
  }

  /**
   * Deletes for good the images the developer attached on the desk once every answer and message
   * showing them belongs to a session that ended before `cutoff`: they were there for that session to
   * read. A session ended as `endedBefore` says, `goneSince` recorded here first; a conversation that
   * went on under another id (`continuedAs`) ends with the last of them (one never seen, when the one before it ended
   * before `deletedBefore`: `endedConversations`). An image a result or an open
   * question shows, or one nothing shows (attached, not sent), stays. The ids stay in the answers and messages, so the history knows an image was there.
   * A record that cannot be read is reported in `problems`; while one could show an image of a session
   * not ended (a question, a result, a message of such a session) nothing is deleted. An image that
   * cannot be deleted is reported there too, and the others still go. Returns how many were deleted.
   */
  deleteImagesOfEndedSessions(cutoff: Date, deletedBefore: Date | undefined, problems: string[] = []): number {
    const before = cutoff.toISOString();
    this.noteGoneSessions(problems);
    const ended = this.endedConversations(before, deletedBefore, problems);
    const { shown, unreadable } = this.imageShowings(problems);
    // What an unreadable message of an ended session shows is that session's, gone with it.
    const holding = unreadable.filter((u) => u.sessionId === undefined || !ended.has(u.sessionId));
    if (holding.length > 0) {
      problems.push(cannotTellWhatShows("no image deleted of the sessions that ended", holding));
      return 0;
    }
    const kept = new Set<string>();
    const ofEnded = new Set<string>();
    for (const { sessionId, images } of shown) for (const image of images) (sessionId !== undefined && ended.has(sessionId) ? ofEnded : kept).add(image);
    let deleted = 0;
    for (const image of ofEnded) {
      if (kept.has(image)) continue;
      const stored = this.imageFile(image);
      if (!stored) continue; // deleted before, or never kept (an id a malformed record carries)
      try {
        fs.unlinkSync(stored.file);
        deleted++;
      } catch (error) {
        if (isCode(error, "ENOENT")) continue; // deleted meanwhile by another run
        problems.push(`${stored.file}: ${(error as Error).message}; not deleted, it is tried again at the next run`);
      }
    }
    return deleted;
  }

  /**
   * Records when a session not ended is first found with its process gone (`goneSince`), and drops it
   * once that session runs again: its images are counted from then, not from its last write.
   */
  private noteGoneSessions(problems: string[]): void {
    const gone = (s: Session) => sessionFinished(s) && !(s.state === "ended" && s.endedAt !== undefined);
    const reportedByThePass: string[] = []; // the same files, read again right after by the pass, report there once
    for (const s of this.readAll(this.paths.sessionsDir, readSession, reportedByThePass)) {
      if (gone(s) === (s.goneSince !== undefined)) continue;
      const file = this.paths.session(s.id);
      try {
        withLock(file, () => {
          const current = this.getSession(s.id);
          if (current === undefined || gone(current) === (current.goneSince !== undefined)) return; // archived or changed meanwhile
          const { goneSince: _goneSince, ...rest } = current;
          // Its updatedAt stays: it is when the session last wrote, which the page shows.
          writeJson(file, readSession(gone(current) ? { ...rest, goneSince: this.stamp() } : rest, file));
        });
      } catch (error) {
        problems.push(`${file}: ${(error as Error).message}; when its process was found gone is not recorded, so it counts as not ended (what it was sent stays, it is not archived); tried again at the next run`);
      }
    }
  }

  /**
   * The ids of the sessions whose conversation ended before `before`: each ended as `endedBefore` says,
   * and so did every session it went on as (`continuedAs`), to the last. A session that cannot be read
   * is not known to have ended, so neither is a conversation that went on as it. One in neither the store
   * nor its archive may never have registered here (a provider names the id it went on as), so it ended
   * only when the one before it ended before `deletedBefore`: early enough to have been archived and
   * deleted from the archive since; without `deletedBefore`, it never has.
   */
  private endedConversations(before: string, deletedBefore: Date | undefined, problems: string[]): Set<string> {
    const dir = this.paths.sessionsDir;
    // A live record is never replaced by an archived copy of the same id (one resumed after it was archived).
    const sessions = this.everyRecord(dir, readSession, problems, { unreadableLiveWins: true });
    const byId = new Map(sessions.map((s) => [s.id, s]));
    // Listed after the reading: a session archived or registered meanwhile is one of them, so it is not taken as gone.
    const filed = new Set([...recordIds(dir), ...recordIds(this.paths.archived(dir))]);
    const over = (s: Session): boolean => {
      let last = s;
      for (const { id, known } of continuedFrom(s.id, (i) => byId.get(i))) {
        // Unreadable, it may run; missing, it ended if it may have been deleted from the archive.
        if (known === undefined) return !filed.has(id) && deletedBefore !== undefined && endedBefore(last, deletedBefore.toISOString());
        if (!endedBefore(known, before)) return false;
        last = known;
      }
      return true; // to its last, or round a cycle: all of it ended
    };
    return new Set(sessions.filter(over).map((s) => s.id));
  }

  /**
   * Every live record that shows images, with what it shows: a result, an open question's answers
   * (no `sessionId`: they stay whatever any session does), a closed question's answers (its session's)
   * and each message (its conversation's). A folder with a record that cannot be read is in
   * `unreadable`, with the session its records belong to when that is known; its problems are reported.
   */
  private imageShowings(problems: string[]): { shown: ImageShowing[]; unreadable: UnreadableShowings[] } {
    const shown: ImageShowing[] = [];
    const unreadable: UnreadableShowings[] = [];
    const walk = <T>(dir: string, reader: (value: unknown, where: string) => T, showing: (record: T) => ImageShowing, sessionId?: string) => {
      const found: string[] = [];
      for (const record of this.readAll(dir, reader, found)) shown.push(showing(record));
      problems.push(...found);
      if (found.length > 0) unreadable.push(sessionId === undefined ? { dir } : { dir, sessionId });
    };
    const answers = (q: Question) => [q.answer, ...(q.setAside ?? [])].flatMap((a) => a?.images ?? []);
    walk(this.paths.resultsDir, readResult, (r) => ({ images: r.images.map((i) => i.id) }));
    // Every copy counts: with both on disk (a process died between a move's write and its removal), the open one may show an image the closed one does not hold.
    const questions = this.questionCopies(problems);
    for (const { where, question } of questions.copies) shown.push({ ...(where === "closed" ? { sessionId: question.sessionId } : {}), images: answers(question) });
    for (const where of questions.unreadable) unreadable.push({ dir: this.paths.questionDir(where) });
    for (const dir of this.subdirs(this.paths.messagesDir)) {
      const sessionId = path.basename(dir);
      walk(dir, readConversationEntry, (m) => ({ sessionId, images: m.images ?? [] }), sessionId);
    }
    return { shown, unreadable };
  }

  /**
   * Moves to archive/ the images older than `cutoff` that no live result, answer or message shows.
   * While a record that could show one cannot be read, none is moved: moved, it would vanish from that
   * record once it is fixed. Each is reported in `problems`.
   */
  private archiveUnshownImages(cutoff: Date, problems: string[]): number {
    const { shown: showings, unreadable } = this.imageShowings(problems);
    if (unreadable.length > 0) {
      problems.push(cannotTellWhatShows("no image archived", unreadable));
      return 0;
    }
    const shown = new Set(showings.flatMap((s) => s.images));
    let names: string[];
    try {
      names = fs.readdirSync(this.paths.imagesDir);
    } catch (error) {
      if (isCode(error, "ENOENT")) return 0; // no image was ever kept
      throw error;
    }
    let moved = 0;
    for (const name of names) {
      const file = path.join(this.paths.imagesDir, name);
      if (shown.has(name.replace(/\.\w+$/, "")) || fs.statSync(file).mtime >= cutoff) continue;
      if (this.moveToArchive([file], problems) === "moved") moved++;
    }
    return moved;
  }

  /** What is a session's own besides its record and its services: archived, and deleted from the archive, with it. */
  private sessionParts(sessionId: string): string[] {
    const p = this.paths;
    return [p.agentDir(sessionId), p.metrics(sessionId), p.handoff(sessionId), p.cardTake(sessionId), p.messageDir(sessionId), p.notesOf(sessionId), p.agentBriefsOf(sessionId)];
  }

  /**
   * Deletes for good what was archived before `archivedBefore`, then, while archive/ holds more than
   * `maxBytes`, what was archived first; one of them may be left out (no age, no cap). A session goes with its parts and services, a result with its images
   * (`archiveEntries`), its record first, so no reader finds it without them; each moves whole into
   * archive/.deleting before it is removed, so what a failure or a crash leaves there goes at the next
   * run. One that cannot be measured or moved is reported in `problems` and kept; the others still go.
   * Counts and bytes are what was moved, so a part kept still counts against `maxBytes`.
   */
  deleteFromArchive(limits: ArchiveLimits, problems: string[] = []): { aged: number; overCap: number; bytes: number } {
    const { archivedBefore = new Date(0), maxBytes = Infinity } = limits;
    const counts = { aged: 0, overCap: 0, bytes: 0 };
    if (!this.archiveIsFolder(problems)) return counts;
    this.emptyArchiveTrash(problems);
    const entries = this.archiveEntries(problems).sort((a, b) => a.at - b.at || a.files[0].file.localeCompare(b.files[0].file));
    let total = entries.reduce((sum, e) => sum + e.bytes, 0);
    for (const entry of entries) {
      const aged = entry.at < archivedBefore.getTime();
      if (!aged && total <= maxBytes) break; // oldest first: none after it is aged either
      const moved = this.discard(entry, problems);
      if (moved.files === 0) continue;
      total -= moved.bytes;
      counts[aged ? "aged" : "overCap"]++;
      counts.bytes += moved.bytes;
    }
    this.emptyArchiveTrash(problems);
    return counts;
  }

  /** False when there is no archive, or archive/ is not a folder (a symlink would take the deletion out of the store). */
  private archiveIsFolder(problems: string[]): boolean {
    const folders = this.archiveFolders(this.paths.archiveDir);
    if (typeof folders === "object") problems.push(notAnArchiveFolder(folders.at, folders.symlink, "nothing is deleted from the archive"));
    return folders === "own"; // missing: nothing archived yet
  }

  /**
   * Whether archive/ and the folders in it down to `dir` are folders of their own; else the first that is
   * there and is not (a symlink, or a file). Those missing are made as folders when something is archived there.
   */
  private archiveFolders(dir: string): ArchiveFolders {
    const root = this.paths.archiveDir;
    if (!within(dir, root)) throw new Error(`${dir} is not in the archive ${root}`);
    let at = root;
    for (const name of ["", ...path.relative(root, dir).split(path.sep).filter(Boolean)]) {
      at = path.join(at, name);
      const stat = fs.lstatSync(at, { throwIfNoEntry: false });
      if (stat === undefined) return "missing";
      if (!stat.isDirectory()) return { at, symlink: stat.isSymbolicLink() };
    }
    return "own";
  }

  /**
   * Everything archive/ holds, each with when it was archived and its size: a session with its parts
   * and services, a result with its images, and each other file or folder on its own (a closed
   * question, a resume record, an image archived on its own, a part whose record is gone or cannot be
   * read, a file directly in archive/), with when it was archived (`archivedAt`): a group's is its latest file's.
   */
  private archiveEntries(problems: string[]): ArchiveEntry[] {
    const p = this.paths;
    const a = (file: string) => p.archived(file);
    const { folders, items } = this.archiveContents(problems);
    const inFolder = (file: string) => folders.has(path.dirname(file));
    const records = <T>(dir: string, read: (value: unknown, where: string) => T): T[] => {
      if (!folders.has(dir)) return [];
      const unreadable: string[] = [];
      const found = this.readAll(dir, read, unreadable);
      for (const problem of unreadable) problems.push(`${problem}; deleted from the archive on its own when its time there ends, and so is each part that goes with it`);
      return found;
    };
    const servicesOf = new Map<string, string[]>();
    for (const v of records(a(p.servicesDir), readService)) servicesOf.set(v.sessionId, [...(servicesOf.get(v.sessionId) ?? []), a(p.service(v.id))]);
    const exts = Object.keys(IMAGE_TYPES) as ImageExt[];
    const groups: [string, ...string[]][] = [
      ...records(a(p.sessionsDir), readSession).map((s): [string, ...string[]] => [a(p.session(s.id)), ...this.sessionParts(s.id).map(a), ...(servicesOf.get(s.id) ?? [])]),
      ...records(a(p.resultsDir), readResult).map((r): [string, ...string[]] => [a(p.result(r.id)), ...r.images.flatMap((i) => exts.map((ext) => a(p.image(i.id, ext))))]),
    ];
    const entries: ArchiveEntry[] = [];
    const claimed = new Set<string>();
    const add = ([record, ...rest]: [string, ...string[]]) => {
      try {
        const measured = (file: string): ArchivedFile => {
          const unreadable: string[] = [];
          const bytes = treeBytes(file, unreadable);
          for (const problem of unreadable) problems.push(`${problem}; left out of the archive's size`);
          return { file, bytes };
        };
        const files: [ArchivedFile, ...ArchivedFile[]] = [measured(record), ...rest.map(measured)];
        const times = files.map(({ file }) => fs.lstatSync(file, { throwIfNoEntry: false })).map((s) => (s === undefined ? 0 : archivedAt(s)));
        entries.push({ files, at: Math.max(...times), bytes: files.reduce((sum, f) => sum + f.bytes, 0) });
      } catch (error) {
        problems.push(`${record}: ${(error as Error).message}; not measured, so not deleted from the archive, tried again at the next run`);
      }
    };
    for (const files of groups) {
      // A record named apart from its id, or gone meanwhile: what it would hold goes on its own.
      if (!fs.existsSync(files[0])) continue;
      // Only what lies in a folder listed as the archive's own (never through a symlink).
      const [record, ...parts] = files;
      const own: [string, ...string[]] = [record, ...parts.filter(inFolder)];
      for (const file of own) claimed.add(file);
      add(own);
    }
    for (const file of items) if (!claimed.has(file)) add([file]);
    return entries;
  }

  /**
   * What archive/ holds, listed without following a symlink out of the store: the folders of each
   * kind (every folder in archive/ but .deleting, and in questions/ the open and closed ones), and
   * each file or folder in them, or directly in archive/, that is an archived item; so is a symlink or
   * a file where a folder of a kind would be (unlinked, it leaves its target alone). A folder that
   * cannot be listed is reported, and nothing in it is deleted.
   */
  private archiveContents(problems: string[]): { folders: Set<string>; items: string[] } {
    const p = this.paths;
    const nested = new Set((["open", "closed"] as const).map((where) => p.archived(p.questionDir(where))));
    const folders = new Set<string>();
    const items: string[] = [];
    const list = (dir: string, top: boolean) => {
      let found: fs.Dirent[];
      try {
        found = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        if (isCode(error, "ENOENT")) return; // deleted meanwhile
        problems.push(`${dir}: ${(error as Error).message}; not listed, so nothing in it is deleted from the archive, tried again at the next run`);
        return;
      }
      if (!top) folders.add(dir);
      for (const entry of found) {
        const file = path.join(dir, entry.name);
        if (file === p.archiveTrash) continue;
        if ((top || nested.has(file)) && entry.isDirectory()) list(file, false);
        else items.push(file);
      }
    };
    list(p.archiveDir, true);
    return { folders, items };
  }

  /**
   * Moves into archive/.deleting, record first, what goes from the archive together, and says how much
   * it moved. A record that cannot be moved keeps the whole entry; a part that cannot is reported and
   * goes on its own later. One archived again since it was listed (by another desk on this store, a
   * session resumed after it was archived) is kept, its time there started over; when it is the record, with all that goes with it.
   */
  private discard(entry: ArchiveEntry, problems: string[]): { files: number; bytes: number } {
    const moved = { files: 0, bytes: 0 };
    for (const [i, { file, bytes }] of entry.files.entries()) {
      try {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (stat !== undefined && archivedAt(stat) > entry.at) {
          if (i === 0) break;
          continue;
        }
        if (!this.intoArchiveTrash(file)) continue; // deleted meanwhile, or a part it never had
        moved.files++;
        moved.bytes += bytes;
      } catch (error) {
        problems.push(`${file}: ${(error as Error).message}; not deleted from the archive${i === 0 && entry.files.length > 1 ? ", nor what goes with it" : ""}, tried again at the next run`);
        if (i === 0) break;
      }
    }
    return moved;
  }

  /**
   * Renames `file` into archive/.deleting; false when it is gone. Another desk on this store may remove
   * .deleting between its making and the rename, which fails with ENOENT too: then it is made again, once.
   */
  private intoArchiveTrash(file: string): boolean {
    for (let tries = 1; ; tries++) {
      ensureDir(this.paths.archiveTrash);
      try {
        fs.renameSync(file, path.join(this.paths.archiveTrash, newId("deleted")));
        return true;
      } catch (error) {
        if (!isCode(error, "ENOENT")) throw error;
        if (fs.lstatSync(file, { throwIfNoEntry: false }) === undefined) return false;
        if (tries === 2) throw error; // still there: what vanished, twice, is .deleting
      }
    }
  }

  private emptyArchiveTrash(problems: string[]): void {
    try {
      fs.rmSync(this.paths.archiveTrash, { recursive: true, force: true });
    } catch (error) {
      problems.push(`${this.paths.archiveTrash}: ${(error as Error).message}; what is left there is deleted at the next run`);
    }
  }

  /**
   * Moves `files` to archive/ (same layout) in order, record last, or none of them when one may not be
   * (`mayArchive`): what goes together stays together, live until the run that can archive it whole. A
   * folder archived there before gets this one's files merged in, the whole dated from now, as is the
   * record it goes with; with `stamp`, each goes under a name of its own that overwrites nothing. A move
   * that fails is reported in `problems` and stops there: what moved before it stays archived, the rest
   * stays live, moved at the next run. Returns what became of the last, the record.
   */
  private moveToArchive(files: readonly string[], problems: string[], stamp?: string): ArchiveMove {
    const together = files.length > 1;
    let [current, moved] = [files.at(-1), 0];
    try {
      const moves = files.map((file) => ({ file, target: this.archiveTarget(file, stamp) }));
      for (const { file, target } of moves) {
        current = file;
        if (!this.mayArchive(file, target, files, problems)) return "kept";
      }
      let last: ArchiveMove = "gone";
      for (const { file, target } of moves) {
        current = file;
        last = this.renameIntoArchive(file, target, problems);
        if (last === "moved") moved++;
      }
      return last;
    } catch (error) {
      const whole = error instanceof MergeFailed ? " whole (what of it moved before that stays archived)" : "";
      const before = moved === 1 ? "the 1 before it is" : `the ${moved} before it are`;
      const rest = !together ? "" : moved > 0 ? `, nor what goes with it after it (${before})` : ", nor what goes with it";
      problems.push(`${current}: ${(error as Error).message}; not archived${whole}${rest}, tried again at the next run`);
      return "kept";
    }
  }

  /** Where `file` goes in archive/: with `stamp`, under a name of its own that overwrites nothing. */
  private archiveTarget(file: string, stamp?: string): string {
    const target = this.paths.archived(file);
    if (stamp === undefined) return target;
    const ext = path.extname(target);
    const stem = `${target.slice(0, -ext.length || undefined)}.${stamp.replace(/[^0-9A-Za-z]/g, "")}`;
    let named = `${stem}${ext}`;
    for (let n = 2; fs.lstatSync(named, { throwIfNoEntry: false }) !== undefined; n++) named = `${stem}-${n}${ext}`;
    return named;
  }

  /**
   * False, reported in `problems`, when `target` may not take `file`, one of `group`: a folder on its way
   * into archive/ is not one of its own (through a symlink it would leave the store, or merge into a
   * folder outside it; checked also when `file` is not there, as the move would fail midway on it once it
   * is), or, `file` there, `target` is a symlink, or a file where a folder goes or the reverse (the move
   * would fail on it every run). The rest of `group` stays too.
   */
  private mayArchive(file: string, target: string, group: readonly string[], problems: string[]): boolean {
    const source = fs.lstatSync(file, { throwIfNoEntry: false });
    // One that is not there is named by its group's record, which stays.
    const named = source === undefined ? (group.at(-1) ?? file) : file;
    const kept = `${named} is not archived${group.length > 1 ? ", nor what goes with it; they stay where they are" : "; it stays where it is"}, tried again at the next run`;
    const folders = this.archiveFolders(path.dirname(target));
    if (typeof folders === "object") {
      problems.push(notAnArchiveFolder(folders.at, folders.symlink, kept));
      return false;
    }
    if (source === undefined) return true; // nothing to move
    const there = folders === "own" ? fs.lstatSync(target, { throwIfNoEntry: false }) : undefined;
    // Nothing there, or one of its kind: a record replaced, a folder archived before merged into.
    if (there === undefined || (!there.isSymbolicLink() && there.isDirectory() === source.isDirectory())) return true;
    const found = there.isSymbolicLink() ? "a symlink" : there.isDirectory() ? "a folder" : "a file";
    problems.push(`${target}: ${found} where ${source.isDirectory() ? "a folder" : "a file"} is archived, so ${kept}: move it out of the archive`);
    return false;
  }

  /**
   * Renames `file` to `target`, merging into a folder archived there before, and dates it from now. A
   * failure to stamp when it was archived, once moved, is reported in `problems`.
   */
  private renameIntoArchive(file: string, target: string, problems: string[]): Exclude<ArchiveMove, "kept"> {
    // Nothing there (a session without metrics, an image already moved): no folder is made for it.
    if (fs.lstatSync(file, { throwIfNoEntry: false }) === undefined) return "gone";
    ensureDir(path.dirname(target));
    try {
      fs.renameSync(file, target);
    } catch (error) {
      if (isCode(error, "ENOENT")) return "gone"; // moved or removed since it was looked at
      // A session archived before, resumed under its id and archived again: its folder there holds the earlier parts.
      if (!isCode(error, "ENOTEMPTY") && !isCode(error, "EEXIST")) throw error;
      try {
        moveInto(file, target);
      } catch (failed) {
        throw new MergeFailed((failed as Error).message, { cause: failed });
      }
    }
    const at = this.now();
    try {
      fs.lutimesSync(target, at, at); // when it was archived, which deleteFromArchive counts from
    } catch (error) {
      if (isCode(error, "ENOENT")) {
        problems.push(`${target}: archived, then gone before its archive time was set (removed from the archive by hand, or by another desk on this store); nothing left to date`);
      } else {
        // Moved all the same: the rename set its ctime, which deleteFromArchive reads too.
        problems.push(`${target}: ${(error as Error).message}; archived, its archive time taken from the move instead`);
      }
    }
    return "moved";
  }

  // ── Decisions ───────────────────────────────────────────────────────────

  /**
   * What was decided in a project, newest first: questions answered (also archived ones) and the
   * decisions sessions reported with their results. Permission prompts, and questions closed without
   * an answer, only when asked for. `total` counts every match, `decisions` holds the first `limit`.
   */
  decisions(query: DecisionQuery, problems?: string[]): { decisions: Decision[]; total: number; projects: Session["project"][] } {
    const members = projectSessions(this.everySession(problems), query.project);
    const words = query.search === undefined ? [] : fold(query.search).split(/\s+/).filter(Boolean);
    const matches = (...hay: (string | undefined)[]) => {
      const folded = fold(hay.filter((h) => h !== undefined).join("\n"));
      return words.every((w) => folded.includes(w));
    };
    const found: Decision[] = [];
    for (const q of this.everyRecord(this.paths.questionDir("closed"), readQuestion, problems)) {
      const session = members.get(q.sessionId);
      if (!session || q.status === "open") continue;
      if (q.kind === "permission" && !query.permissions) continue;
      if ((q.status === "dismissed" || q.answer === undefined) && !query.unanswered) continue;
      if (!matches(q.text, q.context, q.after, ...q.options, ...(q.optionDescriptions ?? []), q.answer?.text, q.interpretation, session.title)) continue;
      found.push({ source: "question", at: q.answer?.at ?? q.closedAt ?? q.askedAt, session, question: q });
    }
    for (const r of this.everyRecord(this.paths.resultsDir, readResult, problems)) {
      const session = members.get(r.sessionId);
      if (!session || r.decisions.length === 0 || !matches(r.title, r.summary, ...r.decisions, session.title)) continue;
      found.push({ source: "result", at: r.at, session, result: r });
    }
    const key = (d: Decision) => (d.source === "question" ? d.question.id : d.result.id);
    found.sort((a, b) => b.at.localeCompare(a.at) || key(b).localeCompare(key(a)));
    const projects = new Map([...members.values()].map((s) => [`${s.project.name}\n${s.project.dir}`, s.project]));
    return { decisions: found.slice(0, query.limit), total: found.length, projects: [...projects.values()].sort((a, b) => a.dir.localeCompare(b.dir)) };
  }

  /** Live sessions and archived ones, which past decisions still belong to. */
  private everySession(problems?: string[]): DecisionSession[] {
    return this.everyRecord(this.paths.sessionsDir, readSession, problems).map((s) => compact({ id: s.id, title: s.title, project: s.project }));
  }

  /**
   * The records of a store folder and of its copy under archive/, one per id. The live folder is read
   * first: a record archived meanwhile moves from it to the archive, so it is seen in one of them. With
   * `unreadableLiveWins`, an id with a file in the folder that cannot be read is not taken from the archive.
   */
  private everyRecord<T extends { id: string }>(dir: string, read: (value: unknown, where: string) => T, problems?: string[], { unreadableLiveWins = false } = {}): T[] {
    const names = unreadableLiveWins ? recordIds(dir) : [];
    const byId = new Map<string, T>();
    for (const record of this.readAll(dir, read, problems)) if (!byId.has(record.id)) byId.set(record.id, record);
    const live = new Set(names);
    for (const record of this.readAll(this.paths.archived(dir), read, problems)) if (!byId.has(record.id) && !live.has(record.id)) byId.set(record.id, record);
    return [...byId.values()];
  }

  // ── Whole view ──────────────────────────────────────────────────────────

  snapshot(): Snapshot {
    const problems: string[] = [];
    let seen: Seen | undefined;
    try {
      seen = this.getSeen();
    } catch (error) {
      problems.push((error as Error).message);
    }
    return {
      sessions: this.listSessions(problems),
      questions: this.listQuestions(problems),
      agents: this.listAgents(undefined, problems),
      results: this.listResults(problems),
      services: this.listServices(problems),
      metrics: this.listMetrics(problems),
      projects: this.listProjectScans(problems),
      reviews: this.listReviews(problems),
      seen,
      problems,
    };
  }

  /**
   * The folders whose files make up what the page shows (the snapshot, the plan's history, who
   * listens), for the server to watch; one that does not exist yet is listed all the same.
   */
  stateDirs(): string[] {
    const p = this.paths;
    return [
      p.home,
      p.sessionsDir,
      p.questionsDir,
      p.questionDir("open"),
      p.questionDir("closed"),
      p.resultsDir,
      p.servicesDir,
      p.metricsDir,
      p.projectsDir,
      p.agentsDir,
      ...this.subdirs(p.agentsDir),
      p.inboxDir,
      ...this.subdirs(p.inboxDir),
      p.reviewsDir,
      ...this.subdirs(p.reviewsDir),
    ];
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private requireSession(sessionId: string): Session {
    const session = this.getSession(sessionId);
    if (!session) throw new InputError(`no session ${sessionId} in the store; it registers when its first hook runs`);
    return session;
  }

  /**
   * Reads every record of a directory. A record that fails to read is reported in `problems`
   * when the caller collects them (the page shows them), and throws otherwise.
   */
  private readAll<T>(dir: string, read: (value: unknown, where: string) => T, problems?: string[]): T[] {
    const out: T[] = [];
    const before = this.readCache.get(dir);
    const known = before?.reader === read ? before.files : undefined;
    // Before the listing: a file renamed in after it changes the folder's times, seen at the next read.
    const listedAt = BigInt(Date.now()) * 1_000_000n;
    const folder = fs.statSync(dir, { bigint: true, throwIfNoEntry: false });
    // Every write renames a file into its folder (writeAtomic), which changes the folder's times.
    if (known && folder && before?.folder && sameStamp(before.folder, folder)) return [...known.values()].map((r) => r.value as T);
    let failed = false;
    const files = new Map<string, ReadRecord>();
    for (const name of listJson(dir)) {
      const file = path.join(dir, name);
      try {
        // Every write replaces the file (writeAtomic), so the same inode, size and time is the same record.
        const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
        if (stat === undefined) continue; // removed since the listing
        const hit = known?.get(name);
        if (hit && hit.ino === stat.ino && hit.size === stat.size && hit.mtimeNs === stat.mtimeNs) {
          files.set(name, hit);
          out.push(hit.value as T);
          continue;
        }
        const raw = readJson(file);
        if (raw === undefined) continue; // removed since the listing
        const value = deepFreeze(read(raw, file));
        files.set(name, { ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, value });
        out.push(value);
      } catch (error) {
        if (!problems) throw error;
        problems.push((error as Error).message);
        failed = true;
      }
    }
    const quiet = folder !== undefined && !failed && folder.mtimeNs < listedAt - FOLDER_QUIET_NS;
    this.readCache.set(dir, { reader: read, files, ...(quiet ? { folder: { ino: folder.ino, mtimeNs: folder.mtimeNs, ctimeNs: folder.ctimeNs } } : {}) });
    return out;
  }

  private subdirs(dir: string): string[] {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => path.join(dir, d.name));
    } catch (error) {
      if (isCode(error, "ENOENT")) return [];
      throw error;
    }
  }
}

const ENDED: ReadonlySet<Agent["state"]> = new Set(["done", "failed"]);

/** A waiting item a turn's end asked: not a failing check's, nor one the session opened again. */
export const plainWaiting = (q: Question) => q.kind === "waiting" && !q.checkFailing && q.setAside === undefined;
/** One the end of the turn at `ended` asked. */
const askedAtEnd = (ended: string) => (q: Question) => plainWaiting(q) && q.askedAt >= ended;

/** Of these questions, those a live session still writes, a later end replaces or its turn went on past (Store.heldQuestions), from records already read. */
export function heldOf(sessions: readonly Session[], questions: readonly Question[], now: number): Set<string> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const held = questions.filter((q) => {
    const s = byId.get(q.sessionId);
    const live = s !== undefined && !sessionFinished(s);
    if (q.status !== "open" || !live) return false;
    // Released with no write once the turn ends again: that end moves turnEndedAt past the mark.
    const mark = q.replacedAt ?? (q.wentOnAt !== undefined && q.wentOnAt >= (s.turnEndedAt ?? "") ? q.wentOnAt : undefined);
    if (mark !== undefined) return now - Date.parse(s.activityAt !== undefined && s.activityAt > mark ? s.activityAt : mark) < HELD_MAX_MS;
    return q.writing === true && now - Date.parse(q.askedAt) < WRITING_MAX_MS;
  });
  return new Set(held.map((q) => q.id));
}

/** Sub-agents named in an error, so a long session's list stays readable. */
const KNOWN_SHOWN = 10;
/** When the agent was last launched or resumed. */
const lastLaunched = (a: Agent) => (a.resumedAt !== undefined && a.resumedAt > a.startedAt ? a.resumedAt : a.startedAt);

/** What the session reported for an agent, and where it worked, which a merge keeps over what its adapter recorded last. */
const reportedOf = (a: Agent) => ({
  ...compact({ goal: a.goal, summary: a.summary, commit: a.commit, worktree: a.worktree }),
  // A branch goes with its mark: one reported replaces one read from the worktree, mark and all.
  ...(a.branch === undefined ? {} : { branch: a.branch, branchFromWorktree: a.branchFromWorktree }),
});

const ANSWER_MAX = 20_000;
const MESSAGES_KEPT = 500;
const MESSAGE_PREFIX = "m";
/** The longest brief of a sub-agent kept whole. */
export const AGENT_BRIEF_MAX = 32_000;
/** A prompt can be a pasted log; the history keeps a bounded copy of it. */
/** A question's first line, at most 200 characters, to name it in a message. */
function headline(value: string): string {
  const first = value.trim().split("\n")[0] ?? "";
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}

/** What `plan` returns to `Store.addEntries`: the entries to add, oldest first, and the change written with their count. */
export type EntryPlan = { add: readonly NewEntry[]; change?: ((s: Session) => Session) | undefined };
type NewEntry = Omit<ConversationEntry, "id" | "at" | "sessionId">;
/** An entry staged by `Store.addEntries`: written to its synced temp file, renamed to `file` at `write.commit`. */
type StagedEntry = { entry: ConversationEntry; file: string; write: StagedWrite };

/**
 * Removes the `files` an add renamed into place before it failed with `error`, newest first and no further than
 * one that cannot be removed, and throws `what` failed with `error` as the cause, naming those that stayed: what
 * stays, also when this is killed part way, is the add's first entries, as `Store.withLeftOver` takes them.
 */
function takeBack(files: readonly string[], error: unknown, what: string): never {
  const left = [...files];
  let stayed = "none was kept";
  try {
    for (const file of files.toReversed()) {
      fs.rmSync(file, { force: true });
      left.pop();
    }
  } catch (failure) {
    stayed = `these stayed, for the next add to count, as ${left.at(-1)} could not be removed (${reasonOf(failure)}): ${left.join(", ")}`;
  }
  throw new Error(`${what}: ${reasonOf(error)}; ${stayed}`, { cause: error });
}

/** A text as a conversation keeps it. */
export const keptText = bounded;

function bounded(answer: string): string {
  return answer.length > ANSWER_MAX ? `${answer.slice(0, ANSWER_MAX - 1)}…` : answer;
}

/** `s` without the texts the desk typed that `drop` picks, and without the field once none is left. */
function withoutTyped({ deskTyped, ...s }: Session, drop: (t: { text: string; at: string }, i: number) => boolean): Session {
  const left = (deskTyped ?? []).filter((t, i) => !drop(t, i));
  return left.length > 0 ? { ...s, deskTyped: left } : s;
}

/** How an inbox entry is claimed: by a session taking it (a card take too), or by the desk while it edits or deletes it. */

const TAKEN = "taken";
const HELD = "held";
const CLAIMS = [TAKEN, HELD];
/**
 * What ends the record of a join recoverNotice decided, named after the claim it joins (`<claim>.joined`): a
 * recovery stopped part way is finished from it (applyJoin), never decided again.
 */
const JOINED = ".joined";
/** How long the desk and the CLI wait for the notices' lock, and a hook (SessionEnd's has 2 s in all): every holder runs in milliseconds. */
export const NOTICES_WAIT_MS = 5_000;
export const NOTICES_HOOK_WAIT_MS = 1_000;
/** A claim older than this is abandoned even while its pid runs (reused, or a hold whose rollback failed): far above any take or hold. */
const CLAIM_STALE_MS = 2 * 60_000;
/** How often an edit or a delete tries to claim an entry that changes hands meanwhile, and how long it waits for a take under way. */
const HOLD_TRIES = 3;
const HOLD_PAUSE_MS = 25;

/** Whether a claim's process is gone, or it has stood far longer than any take or hold runs. */
function abandoned(c: Claim, now: number): boolean {
  if (!isAlive(c.pid)) return true;
  if (c.at !== undefined) return now - c.at > CLAIM_STALE_MS;
  try {
    return now - fs.statSync(c.path).ctimeMs > CLAIM_STALE_MS;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false; // let go since it was listed
    throw error;
  }
}

/** Removes a claim this process holds; false when it was recovered as abandoned meanwhile, so its entry is back for the next taker. */
function dropClaim(claim: string): boolean {
  try {
    fs.rmSync(claim);
    return true;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false;
    throw error;
  }
}

/** Renames a claim this process holds back to its file; nothing when the folder went meanwhile (its session's notices were dropped). */
function putBackClaim(claim: string, file: string): void {
  try {
    fs.renameSync(claim, file);
  } catch (error) {
    if (!isCode(error, "ENOENT") || fs.existsSync(path.dirname(file))) throw new Error(`${file} could not be put back from its claim ${claim}, which stays until it is recovered: ${reasonOf(error)}`, { cause: error });
  }
}

/** Two notices of one session's card as one (joinNotices): none when it tells nothing, or one of the two itself when it drops the other. */
type NoticeJoin = (a: BoardNotice, b: BoardNotice) => BoardNotice | undefined;
/** What a notice told its session, for a problem that says it is replaced or dropped: a move, or changes made in the card's window. */
const toldOf = (n: BoardNotice) =>
  changedOnly(n)
    ? `which told it the developer changed that card in its window, in ${n.to}`
    : `which told it the developer moved that card from ${n.from} to ${n.to}`;
/**
 * What moveNotices says of a notice it could not move (`failed`, then what that leaves: `stays`), how one it could
 * not write back reads (`rewritten`), and of one it replaced (`replaced`, with what that one said).
 */
type NoticeMoveWords = { failed: string; stays: (sid: string) => string; rewritten: string; replaced: (sid: string, target: string, said: string) => string };

/**
 * A run under the notices' lock (underNotices): what it says; `stuck`, the files still waiting for a dead claim's
 * recovery or its join, neither taken, passed nor moved (settleNoticeClaims); `joining`, those whose join is decided
 * (`<claim>.joined`), which nothing writes either: the join would overwrite it. A file with only a dead claim left
 * can be written: its recovery joins it as the newer.
 */
type NoticeRun = { said: string[]; stuck: ReadonlySet<string>; joining: ReadonlySet<string> };

/** The notice files among `names` (the listing of `dir`) with a join decided and not yet finished (`<claim>.joined`). */
function joinsPending(dir: string, names: readonly string[]): Set<string> {
  return new Set(claimsIn(dir, names.filter((n) => n.endsWith(JOINED)).map((n) => n.slice(0, -JOINED.length)), CLAIMS).map((c) => c.file));
}

/** Whether a board notice is kept at `file`, or claimed by an older desk's taker, which tells it. */
function noticeStands(file: string): boolean {
  return fs.existsSync(file) || claimsIn(path.dirname(file), listNames(path.dirname(file)), CLAIMS).some((c) => c.file === file);
}

/** Where a notice of `file` that cannot be read is set aside (rejectedPath), numbered past any set aside there before: none is written over. */
function asideFor(file: string, as?: string): string {
  let aside = rejectedPath(file, as);
  for (let n = 2; fs.existsSync(aside); n++) aside = rejectedPath(file, `${as === undefined ? "" : `${as}.`}${n}`);
  return aside;
}

/** Renames `from` to `aside` (asideFor, under the notices' lock, so nothing takes that name meanwhile); returns `aside`. */
function setAside(from: string, aside: string): string {
  fs.renameSync(from, aside);
  return aside;
}

/** Where an unreadable inbox entry or board notice is set aside (`as`: which of two of one file, kept apart). */
function rejectedPath(file: string, as?: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}${as === undefined ? "" : `.${as}`}.rejected`);
}

/** The question id an inbox file name stands for; undefined when it names none. */
function inboxQuestionId(name: string): string | undefined {
  const id = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
  return ID_PATTERN.test(id) ? id : undefined;
}

/**
 * The inbox entry at `file`, or held aside to be edited or deleted (`held`); undefined once taken.
 * Read again when a hold lets it go between the two reads.
 */
function pendingEntry(file: string): { entry: InboxEntry; held: boolean } | undefined {
  const dir = path.dirname(file);
  for (let attempt = 0; attempt < HOLD_TRIES; attempt++) {
    const raw = readJson(file);
    if (raw !== undefined) return { entry: readInboxEntry(raw, file), held: false };
    const holds = claimsIn(dir, listNames(dir), [HELD]).filter((c) => c.file === file);
    if (holds.length === 0) return undefined;
    for (const c of holds) {
      const held = readJson(c.path);
      if (held !== undefined) return { entry: readInboxEntry(held, file), held: true };
    }
  }
  throw new Error(`it kept changing hands while it was read ${HOLD_TRIES} times; it shows at the next read`);
}

type SentWhileWorking = NonNullable<Session["sentWhileWorking"]>[number];
const SENT_TEXT_MAX = 2000;
const SENT_KEPT = 10;
/** The text a session keeps of what was sent to it while it worked. */
function sentText(text: string): string {
  return text.length > SENT_TEXT_MAX ? `${text.slice(0, SENT_TEXT_MAX - 1)}…` : text;
}

/** `sent` with `text`, sent to the working session at `at`; the latest SENT_KEPT are kept. */
export function withSent(sent: readonly SentWhileWorking[] | undefined, text: string, at: string): SentWhileWorking[] {
  return [...(sent ?? []), { text: sentText(text), at }].slice(-SENT_KEPT);
}

/** Whether `q` holds the answer given at `at` (from `via`, when named). */
function holdsAnswer(q: Question | undefined, at: string | undefined, via?: Answer["via"]): q is Question & { answer: Answer } {
  return q?.answer !== undefined && q.answer.at === at && (via === undefined || q.answer.via === via);
}

/** Whether `q` still holds the answer an inbox entry carries: given at its time, and not typed in the terminal instead (a withdrawal's). */
function carries(q: Question | undefined, entry: InboxEntry): q is Question & { answer: Answer } {
  return holdsAnswer(q, entry.at) && q.answer.via !== "terminal";
}

/** Whether `q` is as a delete of `entry`'s answer leaves it: open again, or dismissed when it only carried a message. */
function leftByDelete(q: Question, entry: InboxEntry): boolean {
  return q.answer === undefined && q.status === (entry.message ? "dismissed" : "open");
}

/**
 * Why `q`'s answer cannot be edited or deleted before its session takes it; undefined when it can.
 * A hook's answer is taken as it is given; a review's answers stay as sent.
 */
export function fixedReason(q: Question): string | undefined {
  if (q.status !== "answered" || q.answer?.via !== "desk") return `it holds no answer from the desk (${q.status})`;
  if (q.kind === "permission" || q.dialog === true) return "a permission prompt or a choice dialog is answered to the hook that waits for it, which takes it at once";
  if (q.review) return `it carries the answers of review ${q.review.id}, which stay as they were sent`;
  return undefined;
}

/** `current`, while it is still the question answered from the desk as `seen` was; raises otherwise. */
function unchangedSince(current: Question, seen: Question): Question & { answer: Answer } {
  if (current.status !== "answered" || !holdsAnswer(current, seen.answer?.at, "desk")) {
    throw new InputError(`question ${current.id} changed while this ran (it is ${current.status} now); nothing was changed`);
  }
  return current;
}

/** An item with what was said at a later end after it, once, within the store's limit. */
function withLater(item: Question, said: string): Question {
  if ([item.context, item.after].some((text) => text?.includes(said))) return item;
  return { ...item, after: bounded(item.after ? `${item.after}\n\n${said}` : said) };
}

/** The sessions of a project, by id. A folder stands for the deepest recorded project folder holding it. */
function projectSessions(sessions: DecisionSession[], project: DecisionQuery["project"]): Map<string, DecisionSession> {
  if ("name" in project) return new Map(sessions.filter((s) => s.project.name === project.name).map((s) => [s.id, s]));
  const dir = path.resolve(project.dir);
  const holding = sessions.map((s) => path.resolve(s.project.dir)).filter((d) => within(dir, d));
  const root = holding.sort((a, b) => b.length - a.length)[0] ?? dir;
  return new Map(sessions.filter((s) => within(path.resolve(s.project.dir), root)).map((s) => [s.id, s]));
}

/** `dir` is `root` or a folder inside it. */
function within(dir: string, root: string): boolean {
  const rel = path.relative(root, dir);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Text compared without case or accents ("Decisión" finds "decision"). */
function fold(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A page to publish as a review: who publishes it, its title, its HTML (images inlined) and the file it came from. */
export type ReviewPublish = { sessionId: string; title: string; html: string; page?: string };

// A round marker ending a title, once folded: ", ronda 5", " round 5", " iteración 3", " (ronda 2)", " · 2.ª ronda" ("ª" folds to "a").
// Only the words for a round: a version ("v22", "r2", "versión 2") names what is reviewed, never which round it is.
const ROUND_WORD = "(?:ronda|round|iteracion|iteration)";
const ROUND_COUNT = `(?:${ROUND_WORD}\\s*\\.?\\s*\\d+|\\d+\\s*(?:\\.?\\s*[ao]|st|nd|rd|th)?\\s+${ROUND_WORD})`;
const ROUND_MARK = new RegExp(`(?:[\\s,;:·—–-]+${ROUND_COUNT}|\\s*\\(${ROUND_COUNT}\\)|\\s*\\[${ROUND_COUNT}\\])$`);

/** A title without case, accents or a round marker ending it (`marked`: it had one): "Respuesta a Karen, ronda 5" → "respuesta a karen". */
export function roundStem(title: string): { stem: string; marked: boolean } {
  const folded = fold(title).replace(/\s+/g, " ").trim();
  const stem = folded.replace(ROUND_MARK, "").replace(/[\s,;:·—–-]+$/, "");
  return stem !== folded && stem !== "" ? { stem, marked: true } : { stem: folded, marked: false };
}

/**
 * The open review a page titled `title` continues by its title: the project's of that title (case
 * aside); else, when a round marker ends the title, the one open review of this conversation
 * (`conversationReviews`) whose title is the same without its own (`roundStem`). Two such, or one of
 * another conversation, leave it to whoever publishes to say which.
 */
export function reviewOfTitle(reviews: readonly Review[], projectDir: string, title: string, ofConversation: (sessionId: string) => boolean): Review | undefined {
  const titled = reviews.find((r) => !r.closedAt && r.project.dir === projectDir && r.title.toLowerCase() === title.toLowerCase());
  if (titled) return titled;
  const { stem, marked } = roundStem(title);
  const same = marked ? conversationReviews(reviews, projectDir, ofConversation).filter((r) => roundStem(r.title).stem === stem) : [];
  return same.length === 1 ? same[0] : undefined;
}

/** The project's open reviews whose latest round this conversation published (`ofConversation` of its publisher), the latest first. */
export function conversationReviews(reviews: readonly Review[], projectDir: string, ofConversation: (sessionId: string) => boolean): Review[] {
  return reviews.filter((r) => !r.closedAt && r.project.dir === projectDir && ofConversation(r.sessionId)).sort((a, b) => latestRoundAt(b).localeCompare(latestRoundAt(a)));
}

/**
 * Why the page cannot be the next round of review `reviewId` that `by` names (--round-of, or the
 * page's tag): none in the store, of another project, closed, another open review of the project
 * with that title, or, given `ofConversation`, no round of it published by this conversation.
 */
function roundOfProblem(reviews: readonly Review[], reviewId: string, projectDir: string, title: string, by: string, ofConversation?: (sessionId: string) => boolean): string | undefined {
  const review = reviews.find((r) => r.id === reviewId);
  const flag = by === "--round-of";
  const without = flag ? "publish without --round-of" : `take ${by} out of the page`;
  const it = flag ? `review ${reviewId}` : `review ${reviewId}, named by ${by},`;
  if (!review) return `no review ${reviewId} in the store${flag ? "" : `, named by ${by}`}; agent-desk reviews lists this project's`;
  if (review.project.dir !== projectDir) return `${it} is of the project ${review.project.dir}, not of this session's ${projectDir}; ${without}`;
  if (review.closedAt) return `${it} is closed; ${without} to start a new review`;
  if (ofConversation && !review.rounds.some((r) => ofConversation(r.sessionId))) return `${it} was not published by this conversation; publish this page as its next round with agent-desk review "<title>" --page <file> --round-of ${reviewId}, or ${without}`;
  const other = reviews.find((r) => r.id !== reviewId && !r.closedAt && r.project.dir === projectDir && r.title.toLowerCase() === title.toLowerCase());
  if (other) return `review ${other.id} of this project, open, has that title already; give this round another title, or publish it as a round of ${other.id}`;
  return undefined;
}

/** Why a page that does not say which review it continues is not published while its conversation has those open reviews, and how to say it. */
function unnamedRound(candidates: readonly Review[]): string {
  const named = candidates.map((r) => `${r.id} ${JSON.stringify(r.title)}`).join(", ");
  return `this conversation has open reviews in this project (${named}) and the page does not say whether it is the next round of one: if it is, add --round-of <its id> (or put <meta name="agent-desk-round-of" content="<its id>"> in the page), else --new for a separate review`;
}

/**
 * The last change applied of each sender (src/web/review-ops.js, CHANGE_ID), as a saved state's, a round's answers'
 * or late answers' file keeps it, the sender that wrote least recently first: at most SENDERS_MAX.
 */
type Applied = Record<string, string>;
function appliedOf(raw: unknown, file: string): Map<string, string> {
  if (raw === undefined) return new Map();
  const entries = Object.entries(fields(fields(raw, file).applied ?? {}, `${file}: applied`));
  if (entries.length > SENDERS_MAX) throw new InputError(`${file}: applied: more than ${SENDERS_MAX} senders`);
  return new Map(entries.map(([sender, id]) => [changeIdOf(sender, `${file}: applied: a sender`), changeIdOf(id, `${file}: applied[${JSON.stringify(sender.slice(0, 64))}]`)]));
}
function changeIdOf(value: unknown, where: string): string {
  const t = text(value, where, 64);
  if (!CHANGE_ID.test(t)) throw new InputError(`${where}: expected a change's id, 16 to 64 letters, digits, - or _`);
  return t;
}
/** Whether `change` is the last its sender had applied: sent again, its answer lost. */
const isApplied = (applied: Map<string, string>, change: ReviewChange): boolean => change.sender !== undefined && applied.get(change.sender) === change.id;
/**
 * The changes applied, with `change` its sender's last and most recent; past SENDERS_MAX the sender that wrote least
 * recently is let go (a change of it sent again after that is applied again). None kept when there are none.
 */
function appliedTo(applied: Map<string, string>, change: ReviewChange | undefined): Applied | undefined {
  const all = new Map(applied);
  if (change?.sender !== undefined && change.id !== undefined) {
    all.delete(change.sender);
    all.set(change.sender, change.id);
  }
  return all.size ? Object.fromEntries([...all].slice(-SENDERS_MAX)) : undefined;
}

/**
 * Refuses a review page's data past its limit, or option marks it changed (from `marksBefore`) that do not
 * read; `what`: the data, as the refusal names it. A removed key (`null`) counts as written.
 */
function checkReviewData(data: Record<string, string | null>, marksBefore: string | undefined, what: string): void {
  if (stateBytes(data) > REVIEW_STATE_MAX) throw new InputError(`${what} would be larger than ${REVIEW_STATE_MAX} bytes; nothing was saved`);
  const marks = data[OPTIONS_KEY];
  if (typeof marks === "string" && marks !== marksBefore) readOptionMarks(marks, `the page's option marks (${OPTIONS_KEY}); nothing was saved`);
}

/**
 * Writes `value` to `file`, then `review` to review.json (`reviewFile`); when the second write fails,
 * `file` is put back as it was (`before`: its content read under the same lock, undefined when absent).
 */
function writeBoth(file: string, before: unknown, value: unknown, reviewFile: string, review: Review): void {
  writeJson(file, value);
  try {
    writeJson(reviewFile, review);
  } catch (error) {
    if (before === undefined) fs.rmSync(file, { force: true });
    else writeJson(file, before);
    throw error;
  }
}

/** A change to a review's saved state as the page sends it, checked against the review limits. */
export function readReviewChange(value: unknown): ReviewChange {
  const f = fields(value, "body");
  const ops = list(f.ops ?? [], "ops", (v, where): ReviewOp => {
    const read = readReviewOp(v, where);
    if ("problem" in read) throw new InputError(read.problem);
    return read.op;
  }, REVIEW_OPS_MAX);
  // A page loaded before changes carried their round cannot say which one it shows.
  if (f.round === undefined) throw new InputError("round: missing, as this page is older than the desk: reload it, then change the review again");
  const id = optional(f.id, "id", changeIdOf);
  const sender = optional(f.sender, "sender", changeIdOf);
  if ((id === undefined) !== (sender === undefined)) throw new InputError(`${id === undefined ? "id" : "sender"}: missing, given ${id === undefined ? "sender" : "id"}: a change sent once only says both`);
  return compact({
    ops,
    id,
    sender,
    round: int(f.round, "round", 1),
    progress: optional(f.progress, "progress", (v, w) => text(v, w, REVIEW_PROGRESS_MAX)),
    summary: optional(f.summary, "summary", (v, w) => text(v, w, REVIEW_SUMMARY_MAX)),
  });
}
