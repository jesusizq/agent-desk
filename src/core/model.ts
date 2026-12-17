// Validators that read protocol records back from untrusted files and input.
import { bool, compact, type Fields, fields, InputError, int, isoTime, list, localUrl, nonEmpty, num, oneOf, optional, text } from "./check.ts";
import { id, sendId } from "./ids.ts";
import { DESK_TYPED_KEPT } from "./typing.ts";
import type { PlanHistory, PlanWindowHistory } from "./limits.ts";
import { ATTACHED_IMAGES_MAX } from "../web/image-rules.js";
import { FORMER_PROCESSES_KEPT } from "../web/agent-rules.js";
import { CONTROL, hiddenIn, INVISIBLE, SAVED_REPLIES_MAX, SAVED_REPLY_MAX, SHELL_LINE_MAX, shellLineProblem } from "../web/input-rules.js";
import { answeredInTerminal, REVIEW_KEY_MAX, REVIEW_NOTE_MAX, REVIEW_REASON_MAX, REVIEW_STATE_MAX, REVIEW_SUMMARY_MAX, REVIEW_TITLE_MAX } from "../web/review-rules.js";
import {
  AGENT_STATES,
  ANSWER_CHANNELS,
  ANSWER_SOURCES,
  CHECK_REASON_MAX,
  COMPACTION_TRIGGERS,
  DESK_COMMANDS,
  TURN_RULES,
  type CheckoutState,
  LINKED_MAX,
  GROUP_SIZE_MAX,
  MESSAGE_AUTHORS,
  QUESTION_KINDS,
  QUESTION_STATUSES,
  SESSION_STATES,
  SUGGESTION_REASONS,
  type Agent,
  type Answer,
  type Check,
  type CheckReopened,
  type ColdResume,
  type ConversationEntry,
  type InboxEntry,
  type BranchState,
  type Handoff,
  type ClosedProject,
  type ProjectResumes,
  type ResumeNote,
  type ProjectScan,
  type Worktree,
  type Metrics,
  type PlanWindow,
  type Question,
  type QuestionGroup,
  type Result,
  type Review,
  type LateAnswers,
  type ReviewLate,
  type ReviewProgress,
  type ReviewRound,
  type ReviewSend,
  type ReviewState,
  type Seen,
  type Service,
  type Session,
  type ProcessId,
  type SessionProcess,
  type Suggestion,
  type TypedInput,
} from "./protocol.ts";

export * from "./protocol.ts";

const label = (v: unknown, w: string) => nonEmpty(v, w, 200);
/** A project's name as a session gives it: what the filter, a review and the projects the developer closed name it by. */
export const projectName = label;
const line = (v: unknown, w: string) => text(v, w, 2000);

export function readSession(value: unknown, where = "session"): Session {
  const f = fields(value, where);
  const project = fields(f.project, `${where}.project`);
  return compact({
    id: id(f.id, `${where}.id`),
    provider: label(f.provider, `${where}.provider`),
    project: compact({
      name: projectName(project.name, `${where}.project.name`),
      dir: nonEmpty(project.dir, `${where}.project.dir`, 4096),
      worktree: optional(project.worktree, `${where}.project.worktree`, (v, w) => nonEmpty(v, w, 4096)),
    }),
    title: optional(f.title, `${where}.title`, line),
    state: oneOf(SESSION_STATES)(f.state, `${where}.state`),
    startedAt: isoTime(f.startedAt, `${where}.startedAt`),
    updatedAt: isoTime(f.updatedAt, `${where}.updatedAt`),
    endedAt: optional(f.endedAt, `${where}.endedAt`, isoTime),
    goneSince: optional(f.goneSince, `${where}.goneSince`, isoTime),
    continuedAs: optional(f.continuedAs, `${where}.continuedAs`, id),
    process: optional(f.process, `${where}.process`, readProcess),
    formerProcesses: optional(f.formerProcesses, `${where}.formerProcesses`, (v, w) => list(v, w, readProcessId, FORMER_PROCESSES_KEPT)),
    terminal: optional(f.terminal, `${where}.terminal`, label),
    tmux: optional(f.tmux, `${where}.tmux`, readTmux),
    takesMessagesWhileWorking: optional(f.takesMessagesWhileWorking, `${where}.takesMessagesWhileWorking`, bool),
    typedInput: optional(f.typedInput, `${where}.typedInput`, readTypedInput),
    deskTyped: optional(f.deskTyped, `${where}.deskTyped`, (v, w) => list(v, w, readMessage, DESK_TYPED_KEPT)),
    resumesId: optional(f.resumesId, `${where}.resumesId`, id),
    activity: optional(f.activity, `${where}.activity`, line),
    activityIsCall: optional(f.activityIsCall, `${where}.activityIsCall`, bool),
    activityAt: optional(f.activityAt, `${where}.activityAt`, isoTime),
    failedAt: optional(f.failedAt, `${where}.failedAt`, (v, w) => list(v, w, isoTime, FAILURES_KEPT)),
    failedWhat: optional(f.failedWhat, `${where}.failedWhat`, line),
    waitsForJob: optional(f.waitsForJob, `${where}.waitsForJob`, bool),
    turnEndedAt: optional(f.turnEndedAt, `${where}.turnEndedAt`, isoTime),
    turnStart: optional(f.turnStart, `${where}.turnStart`, readTurnStart),
    turnRefusals: optional(f.turnRefusals, `${where}.turnRefusals`, (v, w) => list(v, w, readTurnRefusal, TURN_RULES.length * 2)),
    workedWithoutCardAt: optional(f.workedWithoutCardAt, `${where}.workedWithoutCardAt`, isoTime),
    lastMessage: optional(f.lastMessage, `${where}.lastMessage`, readMessage),
    messageCount: optional(f.messageCount, `${where}.messageCount`, int),
    readAt: optional(f.readAt, `${where}.readAt`, isoTime),
    endedAsking: optional(f.endedAsking, `${where}.endedAsking`, bool),
    sentWhileWorking: optional(f.sentWhileWorking, `${where}.sentWhileWorking`, (v, w) => list(v, w, readSent, 20)),
    checkReopened: optional(f.checkReopened, `${where}.checkReopened`, readCheckReopened),
    wokenAt: optional(f.wokenAt, `${where}.wokenAt`, isoTime),
    compactInstructions: optional(f.compactInstructions, `${where}.compactInstructions`, readCompactInstructions),
    shellSuggestion: optional(f.shellSuggestion, `${where}.shellSuggestion`, readShellSuggestion),
    deskSent: optional(f.deskSent, `${where}.deskSent`, readDeskSent),
    compacting: optional(f.compacting, `${where}.compacting`, (v, w) => {
      const c = fields(v, w);
      return { trigger: oneOf(COMPACTION_TRIGGERS)(c.trigger, `${w}.trigger`), since: isoTime(c.since, `${w}.since`) };
    }),
  });
}

function readTurnStart(value: unknown, where: string): NonNullable<Session["turnStart"]> {
  const f = fields(value, where);
  return compact({ at: isoTime(f.at, `${where}.at`), tree: optional(f.tree, `${where}.tree`, readCheckoutState) });
}

const GIT_OBJECT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A checkout's state as a store or board file keeps it (CheckoutState). */
export function readCheckoutState(value: unknown, where: string): CheckoutState {
  const f = fields(value, where);
  const digest = text(f.digest, `${where}.digest`, 64);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new InputError(`${where}.digest: expected 64 hex characters, got ${JSON.stringify(digest.slice(0, 80))}`);
  const tip = optional(f.tip, `${where}.tip`, (v, w) => text(v, w, 64));
  if (tip !== undefined && !GIT_OBJECT.test(tip)) throw new InputError(`${where}.tip: expected a commit id, got ${JSON.stringify(tip)}`);
  return compact({ branch: optional(f.branch, `${where}.branch`, (v, w) => nonEmpty(v, w, 250)), tip, lines: int(f.lines, `${where}.lines`), digest, linked: optional(f.linked, `${where}.linked`, readLinkedTips) });
}

/** CheckoutState.linked: at most LINKED_MAX absolute folders, each with a commit id. */
function readLinkedTips(value: unknown, where: string): Record<string, string> {
  const entries = Object.entries(fields(value, where));
  if (entries.length > LINKED_MAX) throw new InputError(`${where}: ${entries.length} worktrees, more than ${LINKED_MAX}`);
  return Object.fromEntries(
    entries.map(([folder, tip]) => {
      if (!nonEmpty(folder, `${where} folder`, 4096).startsWith("/")) throw new InputError(`${where}: expected absolute folders, got ${JSON.stringify(folder.slice(0, 80))}`);
      const sha = text(tip, `${where}[${JSON.stringify(folder)}]`, 64);
      if (!GIT_OBJECT.test(sha)) throw new InputError(`${where}[${JSON.stringify(folder)}]: expected a commit id, got ${JSON.stringify(sha)}`);
      return [folder, sha];
    }),
  );
}

function readTurnRefusal(value: unknown, where: string): NonNullable<Session["turnRefusals"]>[number] {
  const f = fields(value, where);
  return { rule: oneOf(TURN_RULES)(f.rule, `${where}.rule`), at: isoTime(f.at, `${where}.at`) };
}

function readDeskSent(value: unknown, where: string): Session["deskSent"] {
  const f = fields(value, where);
  // The fresh key the desk no longer has: what it sent is dropped from a record written before.
  const unknown = Object.keys(f).find((k) => k !== "fresh" && !(DESK_COMMANDS as readonly string[]).includes(k));
  if (unknown !== undefined) throw new InputError(`${where}: ${JSON.stringify(unknown)} is not one of ${DESK_COMMANDS.join(", ")}`);
  const sent = (v: unknown, w: string) => {
    const s = fields(v, w);
    return { text: text(s.text, `${w}.text`, COMPACT_INSTRUCTIONS_MAX), at: isoTime(s.at, `${w}.at`) };
  };
  return compact(Object.fromEntries(DESK_COMMANDS.map((c) => [c, optional(f[c], `${where}.${c}`, sent)])));
}

function readCompactInstructions(value: unknown, where: string): { text: string; at: string } {
  const f = fields(value, where);
  const t = nonEmpty(f.text, `${where}.text`, COMPACT_INSTRUCTIONS_MAX);
  // Made one line again on reading, so text kept before a rule was tightened is shown as it would be typed.
  const line = compactInstructionsLine(t);
  if (line === "") throw new InputError(`${where}.text: nothing is left of ${JSON.stringify(t.slice(0, 200))} once made one line; expected instructions with words`);
  return { text: line, at: isoTime(f.at, `${where}.at`) };
}

function readShellSuggestion(value: unknown, where: string): { text: string; at: string } | undefined {
  const f = fields(value, where);
  const t = nonEmpty(f.text, `${where}.text`, SHELL_LINE_MAX);
  const at = isoTime(f.at, `${where}.at`);
  // Absent once the rule was tightened after it was kept: unlike instructions it cannot be reworded, and
  // a refusal here would fail every later update of the session.
  return shellSuggestionLine(t) === t ? { text: t, at } : undefined;
}


/**
 * A shell command for the terminal's `!` prefix, exactly as written, when it is one line that starts
 * with `! ` and types nothing but itself (shellLineProblem, which the page also uses to say why a block
 * does not run); "" otherwise, so the page never shows a command other than the one typed.
 */
export function shellSuggestionLine(value: string): string {
  const t = value.trim();
  return t.startsWith("! ") && shellLineProblem(t) === null ? t : "";
}

/** The most instructions a compaction is given, in characters. */
export const COMPACT_INSTRUCTIONS_MAX = 10_000;
/** And in UTF-8 bytes: tmux refuses a command of more than about 16 KiB ("command too long"). */
const COMPACT_INSTRUCTIONS_BYTES = 12_000;

/**
 * Instructions for a compaction as one line that types nothing but itself: line breaks become spaces,
 * other control, bidi and invisible characters go, spaces are collapsed, and a trailing `;` goes (tmux
 * reads one ending an argument as the end of its command and drops it), as does a trailing `\` (a
 * terminal prompt may read `\` and Enter as a new line, not as sending it); at most `max` characters
 * and COMPACT_INSTRUCTIONS_BYTES bytes, never half a character.
 */
export function compactInstructionsLine(value: string, max = COMPACT_INSTRUCTIONS_MAX): string {
  const one = value
    .replace(/[\r\n\t\v\f\u0085\u2028\u2029]+/g, " ")
    .replace(new RegExp(CONTROL.source, "gu"), "")
    .replace(new RegExp(INVISIBLE.source, "gu"), "")
    .replace(/\s+/g, " ")
    .trim();
  let chars = 0;
  let bytes = 0;
  for (const c of one) {
    const code = c.codePointAt(0) ?? 0;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (chars + c.length > max || bytes + size > COMPACT_INSTRUCTIONS_BYTES) break;
    chars += c.length;
    bytes += size;
  }
  return one.slice(0, chars).replace(/[\s;\\]+$/, "");
}

export function readCheckReopened(value: unknown, where: string): CheckReopened {
  const f = fields(value, where);
  return { times: int(f.times, `${where}.times`, 1, 1000), reason: nonEmpty(f.reason, `${where}.reason`, CHECK_REASON_MAX), at: isoTime(f.at, `${where}.at`) };
}

function readSent(value: unknown, where: string): { text: string; at: string; turnEndedAt?: string } {
  const f = fields(value, where);
  return compact({ text: text(f.text, `${where}.text`), at: isoTime(f.at, `${where}.at`), turnEndedAt: optional(f.turnEndedAt, `${where}.turnEndedAt`, isoTime) });
}

export const TMUX_PANE = /^%\d{1,6}$/;

function readTmux(value: unknown, where: string): { socket: string; pane: string; clients: number[] } {
  const f = fields(value, where);
  const pane = text(f.pane, `${where}.pane`, 10);
  if (!TMUX_PANE.test(pane)) throw new Error(`${where}.pane: expected a tmux pane id such as %3, got ${JSON.stringify(pane)}`);
  const socket = nonEmpty(f.socket, `${where}.socket`, 1024);
  if (!socket.startsWith("/")) throw new Error(`${where}.socket: expected an absolute path`);
  return { socket, pane, clients: list(f.clients ?? [], `${where}.clients`, (v, w) => int(v, w, 1, 2 ** 31), 16) };
}

/** A few visible characters, none blank: a mark, a rule or a command of a terminal's input line (TypedInput). */
function glyphs(value: unknown, where: string): string {
  const g = nonEmpty(value, where, 4);
  if (/\s/.test(g) || hiddenIn(g).length > 0) throw new InputError(`${where}: expected visible characters, no blank, control or invisible one; got ${JSON.stringify(g)}`);
  return g;
}

function readTypedInput(value: unknown, where: string): TypedInput {
  const f = fields(value, where);
  const rule = glyphs(f.rule, `${where}.rule`);
  if ([...rule].length !== 1) throw new InputError(`${where}.rule: expected the one character the rules around the input line are drawn of, got ${JSON.stringify(rule)}`);
  const marks = list(f.marks, `${where}.marks`, glyphs, 4);
  if (marks.length === 0) throw new InputError(`${where}.marks: expected at least one mark that starts the input line`);
  return { marks, rule, commands: list(f.commands ?? [], `${where}.commands`, glyphs, 8), completes: list(f.completes ?? [], `${where}.completes`, glyphs, 4) };
}

function readMessage(value: unknown, where: string): { text: string; at: string } {
  const f = fields(value, where);
  return { text: text(f.text, `${where}.text`), at: isoTime(f.at, `${where}.at`) };
}

const pid = (v: unknown, w: string) => int(v, w, 1, 2 ** 31);

function readProcess(value: unknown, where: string): SessionProcess {
  const f = fields(value, where);
  return compact({
    pid: pid(f.pid, `${where}.pid`),
    start: optional(f.start, `${where}.start`, label),
    ancestors: list(f.ancestors, `${where}.ancestors`, pid, 64),
    since: optional(f.since, `${where}.since`, isoTime),
  });
}

function readProcessId(value: unknown, where: string): ProcessId {
  const f = fields(value, where);
  return { pid: pid(f.pid, `${where}.pid`), start: label(f.start, `${where}.start`) };
}

export function readQuestion(value: unknown, where = "question"): Question {
  const f = fields(value, where);
  const options = list(f.options ?? [], `${where}.options`, (v, w) => nonEmpty(v, w, 500), 20);
  return compact({
    id: id(f.id, `${where}.id`),
    sessionId: id(f.sessionId, `${where}.sessionId`),
    kind: oneOf(QUESTION_KINDS)(f.kind, `${where}.kind`),
    text: nonEmpty(f.text, `${where}.text`),
    writing: optional(f.writing, `${where}.writing`, bool),
    context: optional(f.context, `${where}.context`, text),
    after: optional(f.after, `${where}.after`, text),
    options,
    optionDescriptions: optional(f.optionDescriptions, `${where}.optionDescriptions`, (v, w) => readDescriptions(v, w, options.length)),
    askedAt: isoTime(f.askedAt, `${where}.askedAt`),
    status: oneOf(QUESTION_STATUSES)(f.status, `${where}.status`),
    answer: optional(f.answer, `${where}.answer`, readAnswer),
    interpretation: optional(f.interpretation, `${where}.interpretation`, text),
    closedAt: optional(f.closedAt, `${where}.closedAt`, isoTime),
    setAside: optional(f.setAside, `${where}.setAside`, (v, w) => list(v, w, readAnswer, SET_ASIDE_KEPT)),
    dialog: optional(f.dialog, `${where}.dialog`, bool),
    overInput: optional(f.overInput, `${where}.overInput`, bool),
    several: optional(f.several, `${where}.several`, bool),
    checkFailing: optional(f.checkFailing, `${where}.checkFailing`, bool),
    replacedAt: optional(f.replacedAt, `${where}.replacedAt`, isoTime),
    wentOnAt: optional(f.wentOnAt, `${where}.wentOnAt`, isoTime),
    group: optional(f.group, `${where}.group`, readGroup),
    review: optional(f.review, `${where}.review`, readReviewRef),
  });
}

/** One description per option: a list of another length would put a description under the wrong one. */
function readDescriptions(value: unknown, where: string, options: number): string[] {
  const descriptions = list(value, where, text, 20);
  if (descriptions.length !== options) throw new InputError(`${where}: expected one description per option (${options}), got ${descriptions.length}`);
  return descriptions;
}

/** `note`: the question holds the developer's note sent with that round, not the page's answers. */
function readReviewRef(value: unknown, where: string): { id: string; round: number; note?: boolean; late?: boolean } {
  const f = fields(value, where);
  const flag = (v: unknown, w: string) => (v === undefined || v === false ? undefined : bool(v, w));
  return compact({ id: id(f.id, `${where}.id`), round: int(f.round, `${where}.round`, 1), note: flag(f.note, `${where}.note`), late: flag(f.late, `${where}.late`) });
}

function readGroup(value: unknown, where: string): QuestionGroup {
  const f = fields(value, where);
  const size = int(f.size, `${where}.size`, 2, GROUP_SIZE_MAX);
  return { id: id(f.id, `${where}.id`), index: int(f.index, `${where}.index`, 0, size - 1), size };
}

function readAnswer(value: unknown, where: string): Answer {
  const f = fields(value, where);
  return compact({
    text: text(f.text, `${where}.text`),
    at: isoTime(f.at, `${where}.at`),
    via: oneOf(ANSWER_SOURCES)(f.via, `${where}.via`),
    images: optional(f.images, `${where}.images`, imageIds),
    probable: optional(f.probable, `${where}.probable`, bool),
    editedAt: optional(f.editedAt, `${where}.editedAt`, isoTime),
    sendId: optional(f.sendId, `${where}.sendId`, sendId),
  });
}

/** How many replies set aside a question keeps. */
export const SET_ASIDE_KEPT = 20;

/** How many failed tool calls in a row a session or an agent keeps. */
export const FAILURES_KEPT = 10;

/** Ids of images attached on the desk. */
export function imageIds(value: unknown, where: string): string[] {
  return list(value, where, id, ATTACHED_IMAGES_MAX);
}

export function readAgent(value: unknown, where = "agent"): Agent {
  const f = fields(value, where);
  return compact({
    sessionId: id(f.sessionId, `${where}.sessionId`),
    name: id(f.name, `${where}.name`),
    type: optional(f.type, `${where}.type`, label),
    ref: optional(f.ref, `${where}.ref`, label),
    launch: optional(f.launch, `${where}.launch`, label),
    launchedBy: optional(f.launchedBy, `${where}.launchedBy`, label),
    resumedAt: optional(f.resumedAt, `${where}.resumedAt`, isoTime),
    goal: optional(f.goal, `${where}.goal`, line),
    summary: optional(f.summary, `${where}.summary`, line),
    state: oneOf(AGENT_STATES)(f.state, `${where}.state`),
    activity: optional(f.activity, `${where}.activity`, line),
    activityIsCall: optional(f.activityIsCall, `${where}.activityIsCall`, bool),
    activityAt: optional(f.activityAt, `${where}.activityAt`, isoTime),
    failedAt: optional(f.failedAt, `${where}.failedAt`, (v, w) => list(v, w, isoTime, FAILURES_KEPT)),
    failedWhat: optional(f.failedWhat, `${where}.failedWhat`, line),
    waitsForJob: optional(f.waitsForJob, `${where}.waitsForJob`, bool),
    branch: optional(f.branch, `${where}.branch`, label),
    branchFromWorktree: optional(f.branchFromWorktree, `${where}.branchFromWorktree`, bool),
    commit: optional(f.commit, `${where}.commit`, label),
    worktree: optional(f.worktree, `${where}.worktree`, (v, w) => nonEmpty(v, w, 4096)),
    after: list(f.after ?? [], `${where}.after`, id, 50),
    process: optional(f.process, `${where}.process`, readProcessId),
    startedAt: isoTime(f.startedAt, `${where}.startedAt`),
    updatedAt: isoTime(f.updatedAt, `${where}.updatedAt`),
    endedAt: optional(f.endedAt, `${where}.endedAt`, isoTime),
    tokens: optional(f.tokens, `${where}.tokens`, (v, w) => int(v, w)),
    costUsd: optional(f.costUsd, `${where}.costUsd`, (v, w) => num(v, w, 0)),
  });
}

export function readResult(value: unknown, where = "result"): Result {
  const f = fields(value, where);
  const images = list(f.images ?? [], `${where}.images`, readImageRef, 50);
  const compare = optional(f.compare, `${where}.compare`, readCompare);
  if (compare) {
    for (const side of [compare.before, compare.after]) {
      if (!images.some((i) => i.id === side)) throw new Error(`${where}.compare: image ${side} is not in ${where}.images`);
    }
  }
  return compact({
    id: id(f.id, `${where}.id`),
    sessionId: id(f.sessionId, `${where}.sessionId`),
    title: nonEmpty(f.title, `${where}.title`, 300),
    summary: text(f.summary ?? "", `${where}.summary`),
    status: oneOf(["ok", "failed"] as const)(f.status, `${where}.status`),
    at: isoTime(f.at, `${where}.at`),
    url: optional(f.url, `${where}.url`, localUrl),
    images,
    compare,
    assumptions: list(f.assumptions ?? [], `${where}.assumptions`, line, 50),
    decisions: list(f.decisions ?? [], `${where}.decisions`, line, 50),
    checks: list(f.checks ?? [], `${where}.checks`, readCheck, 50),
    seenAt: optional(f.seenAt, `${where}.seenAt`, isoTime),
  });
}

function readImageRef(value: unknown, where: string): { id: string; caption?: string } {
  const f = fields(value, where);
  return compact({ id: id(f.id, `${where}.id`), caption: optional(f.caption, `${where}.caption`, line) });
}

function readCompare(value: unknown, where: string): { before: string; after: string } {
  const f = fields(value, where);
  return { before: id(f.before, `${where}.before`), after: id(f.after, `${where}.after`) };
}

function readCheck(value: unknown, where: string): Check {
  const f = fields(value, where);
  return { criterion: nonEmpty(f.criterion, `${where}.criterion`, 2000), verification: line(f.verification, `${where}.verification`) };
}

export function readService(value: unknown, where = "service"): Service {
  const f = fields(value, where);
  return compact({
    id: id(f.id, `${where}.id`),
    sessionId: id(f.sessionId, `${where}.sessionId`),
    name: label(f.name, `${where}.name`),
    url: localUrl(f.url, `${where}.url`),
    startedAt: isoTime(f.startedAt, `${where}.startedAt`),
    detected: optional(f.detected, `${where}.detected`, bool),
  });
}

export function readMetrics(value: unknown, where = "metrics"): Metrics {
  const f = fields(value, where);
  const pct = (v: unknown, w: string) => num(v, w, 0, 100);
  return compact({
    sessionId: id(f.sessionId, `${where}.sessionId`),
    at: isoTime(f.at, `${where}.at`),
    model: optional(f.model, `${where}.model`, label),
    effort: optional(f.effort, `${where}.effort`, label),
    branch: optional(f.branch, `${where}.branch`, label),
    contextPercent: optional(f.contextPercent, `${where}.contextPercent`, pct),
    contextTokens: optional(f.contextTokens, `${where}.contextTokens`, (v, w) => int(v, w)),
    costUsd: optional(f.costUsd, `${where}.costUsd`, (v, w) => num(v, w, 0)),
    planWindows: optional(f.planWindows, `${where}.planWindows`, (v, w) => list(v, w, readPlanWindow, 10)),
    permissionMode: optional(f.permissionMode, `${where}.permissionMode`, label),
    cacheExpiresAt: optional(f.cacheExpiresAt, `${where}.cacheExpiresAt`, isoTime),
    backgroundShells: optional(f.backgroundShells, `${where}.backgroundShells`, (v, w) => int(v, w)),
    suggestion: optional(f.suggestion, `${where}.suggestion`, readSuggestion),
    coldResume: optional(f.coldResume, `${where}.coldResume`, readColdResume),
  });
}

function readColdResume(value: unknown, where: string): ColdResume {
  const f = fields(value, where);
  // A `command` written before the desk offered a new session instead (the fresh key) is no longer read.
  return compact({ costUsd: optional(f.costUsd, `${where}.costUsd`, (v, w) => num(v, w, 0)) });
}

function readSuggestion(value: unknown, where: string): Suggestion {
  const f = fields(value, where);
  return { reason: oneOf(SUGGESTION_REASONS)(f.reason, `${where}.reason`), command: label(f.command, `${where}.command`) };
}

function readPlanWindow(value: unknown, where: string): PlanWindow {
  const f = fields(value, where);
  return compact({
    label: label(f.label, `${where}.label`),
    percent: num(f.percent, `${where}.percent`, 0, 100),
    resetsAt: optional(f.resetsAt, `${where}.resetsAt`, isoTime),
  });
}

export function readConversationEntry(value: unknown, where = "message"): ConversationEntry {
  const f = fields(value, where);
  const from = oneOf(MESSAGE_AUTHORS)(f.from, `${where}.from`);
  if (f.sender !== undefined && from !== "peer" && from !== "agent") throw new InputError(`${where}.sender: only a peer's or an agent's message names its sender, not a ${from}'s`);
  const entry = compact({
    id: id(f.id, `${where}.id`),
    sessionId: id(f.sessionId, `${where}.sessionId`),
    from,
    sender: optional(f.sender, `${where}.sender`, label),
    text: text(f.text, `${where}.text`),
    at: isoTime(f.at, `${where}.at`),
    via: optional(f.via, `${where}.via`, oneOf(ANSWER_CHANNELS)),
    images: optional(f.images, `${where}.images`, imageIds),
    editedAt: optional(f.editedAt, `${where}.editedAt`, isoTime),
    sendId: optional(f.sendId, `${where}.sendId`, sendId),
    lineBusy: optional(f.lineBusy, `${where}.lineBusy`, bool),
    typedUnsent: optional(f.typedUnsent, `${where}.typedUnsent`, bool),
    step: optional(f.step, `${where}.step`, bool),
    compaction: optional(f.compaction, `${where}.compaction`, (v, w) => compact({ trigger: optional(fields(v, w).trigger, `${w}.trigger`, oneOf(COMPACTION_TRIGGERS)) })),
  });
  if (entry.editedAt !== undefined && entry.via !== "desk") throw new InputError(`${where}.editedAt: only the developer's message from the desk is edited`);
  if (entry.sendId !== undefined && (from !== "developer" || entry.via !== "desk")) throw new InputError(`${where}.sendId: only the developer's message from the desk is sent from the page`);
  for (const k of ["lineBusy", "typedUnsent"] as const) {
    if (entry[k] !== undefined && (from !== "developer" || entry.via !== "desk")) throw new InputError(`${where}.${k}: only the developer's message from the desk is typed into the terminal`);
  }
  const extra = (["sender", "via", "images", "step"] as const).filter((k) => entry[k] !== undefined);
  if (entry.compaction && (from !== "session" || entry.text !== "" || extra.length > 0)) {
    throw new InputError(`${where}.compaction: a compaction is the session's, with no text and nothing else; got from ${from}, ${entry.text.length} characters of text${extra.length ? `, ${extra.join(", ")}` : ""}`);
  }
  return entry;
}

export function readInboxEntry(value: unknown, where = "inbox entry"): InboxEntry {
  const f = fields(value, where);
  return compact({
    questionId: id(f.questionId, `${where}.questionId`),
    question: text(f.question, `${where}.question`),
    answer: text(f.answer, `${where}.answer`),
    at: isoTime(f.at, `${where}.at`),
    images: optional(f.images, `${where}.images`, imageIds),
    message: optional(f.message, `${where}.message`, bool) === true ? (true as const) : undefined,
    messageId: optional(f.messageId, `${where}.messageId`, id),
  });
}

export function readProjectScan(value: unknown, where = "project"): ProjectScan {
  const f = fields(value, where);
  const day = fields(f.dayStart, `${where}.dayStart`);
  const bytes = (v: unknown, w: string) => int(v, w);
  return compact({
    id: id(f.id, `${where}.id`),
    name: label(f.name, `${where}.name`),
    dir: nonEmpty(f.dir, `${where}.dir`, 4096),
    baseBranch: optional(f.baseBranch, `${where}.baseBranch`, label),
    worktrees: list(f.worktrees, `${where}.worktrees`, readWorktree, 500),
    branches: optional(f.branches, `${where}.branches`, (v, w) => list(v, w, readBranchState, 500)),
    totalBytes: bytes(f.totalBytes, `${where}.totalBytes`),
    dayStart: { day: label(day.day, `${where}.dayStart.day`), bytes: bytes(day.bytes, `${where}.dayStart.bytes`) },
    measuredAt: isoTime(f.measuredAt, `${where}.measuredAt`),
    problems: list(f.problems ?? [], `${where}.problems`, line, 50),
  });
}

function readWorktree(value: unknown, where: string): Worktree {
  const f = fields(value, where);
  return compact({
    path: nonEmpty(f.path, `${where}.path`, 4096),
    branch: optional(f.branch, `${where}.branch`, label),
    head: label(f.head, `${where}.head`),
    bytes: optional(f.bytes, `${where}.bytes`, (v, w) => int(v, w)),
    sizedAt: optional(f.sizedAt, `${where}.sizedAt`, isoTime),
    main: f.main === true,
    ...gitState(f, where),
    upstream: optional(f.upstream, `${where}.upstream`, label),
    unpushed: optional(f.unpushed, `${where}.unpushed`, (v, w) => int(v, w)),
    noUpstream: optional(f.noUpstream, `${where}.noUpstream`, bool),
    busy: optional(f.busy, `${where}.busy`, (v, w) => list(v, w, label, BUSY_KEPT)),
  });
}

/** How many processes working in a checkout are named. */
export const BUSY_KEPT = 5;

/** Where a head stands against the main branch, as both a checkout and a branch carry it. */
function gitState(f: Fields, where: string) {
  const count = (v: unknown, w: string) => int(v, w);
  return {
    merged: optional(f.merged, `${where}.merged`, bool),
    cherryPicked: optional(f.cherryPicked, `${where}.cherryPicked`, bool),
    ahead: optional(f.ahead, `${where}.ahead`, count),
    behind: optional(f.behind, `${where}.behind`, count),
    dirty: optional(f.dirty, `${where}.dirty`, count),
    subject: optional(f.subject, `${where}.subject`, line),
    committedAt: optional(f.committedAt, `${where}.committedAt`, isoTime),
    error: optional(f.error, `${where}.error`, line),
  };
}

function readBranchState(value: unknown, where: string): BranchState {
  const f = fields(value, where);
  const { dirty: _dirty, ...state } = gitState(f, where);
  return compact({
    name: label(f.name, `${where}.name`),
    exists: bool(f.exists, `${where}.exists`),
    head: optional(f.head, `${where}.head`, label),
    ...state,
  });
}

export function readHandoff(value: unknown, where = "handoff"): Handoff {
  const f = fields(value, where);
  return {
    sessionId: id(f.sessionId, `${where}.sessionId`),
    at: isoTime(f.at, `${where}.at`),
    trigger: oneOf(COMPACTION_TRIGGERS)(f.trigger, `${where}.trigger`),
    text: text(f.text, `${where}.text`, HANDOFF_MAX),
  };
}

/** The most a handoff says, in characters: what a compacted session reads first stays short. */
export const HANDOFF_MAX = 3000;

/** A resume note's title and command are one line each; a project keeps at most this many notes. */
export const RESUME_TITLE_MAX = 200;
export const RESUME_COMMAND_MAX = 200;
export const RESUME_NOTES_MAX = 20;

export function readProjectResumes(value: unknown, where = "resumes"): ProjectResumes {
  const f = fields(value, where);
  return compact({
    id: id(f.id, `${where}.id`),
    name: label(f.name, `${where}.name`),
    dir: nonEmpty(f.dir, `${where}.dir`, 4096),
    source: optional(f.source, `${where}.source`, id),
    at: isoTime(f.at, `${where}.at`),
    notes: list(f.notes, `${where}.notes`, readResumeNote, RESUME_NOTES_MAX),
  });
}

function readResumeNote(value: unknown, where: string): ResumeNote {
  const f = fields(value, where);
  return compact({
    title: optional(f.title, `${where}.title`, (v, w) => oneLine(v, w, RESUME_TITLE_MAX)),
    writtenAt: isoTime(f.writtenAt, `${where}.writtenAt`),
    expiresAt: isoTime(f.expiresAt, `${where}.expiresAt`),
    command: oneLine(f.command, `${where}.command`, RESUME_COMMAND_MAX),
  });
}

export function readSeen(value: unknown, where = "seen"): Seen {
  return { since: isoTime(fields(value, where).since, `${where}.since`) };
}

/** The projects the developer closed as the store keeps them (closed-projects.json): each name once, with when it was closed. */
export function readClosedProjects(value: unknown, where: string): ClosedProject[] {
  const projects = list(fields(value, where).projects, `${where}: projects`, (v, w) => {
    const f = fields(v, w);
    return { name: projectName(f.name, `${w}.name`), closedAt: isoTime(f.closedAt, `${w}.closedAt`) };
  });
  const twice = projects.find((p, i) => projects.findIndex((x) => x.name === p.name) !== i);
  if (twice) throw new InputError(`${where}: projects: ${JSON.stringify(twice.name)} is listed twice; keep one of its entries`);
  return projects;
}

/**
 * The saved replies, checked: each trimmed, non-empty, at most SAVED_REPLY_MAX characters, one line
 * (the editor holds one per line) with no control character but tab and no bidi or invisible one;
 * duplicates dropped, the first kept. A refusal names the reply by its line in the editor, from 1.
 */
export function readSavedReplies(value: unknown, where: string): string[] {
  const replies = [
    ...new Set(
      list(value, where, (v) => v).map((v, i) => {
        const w = `${where}, line ${i + 1}`;
        const reply = text(v, w).trim();
        if (reply === "") throw new InputError(`${w}: a saved reply must not be empty`);
        if (reply.length > SAVED_REPLY_MAX) throw new InputError(`${w}: a saved reply holds at most ${SAVED_REPLY_MAX} characters, this one ${reply.length}`);
        if (hiddenIn(reply).some((h) => h.char !== "\t")) throw new InputError(`${w}: a saved reply is one line with no control character but tab and no bidi or invisible one`);
        return reply;
      }),
    ),
  ];
  if (replies.length > SAVED_REPLIES_MAX) throw new InputError(`${where}: at most ${SAVED_REPLIES_MAX} saved replies, got ${replies.length}; remove some`);
  return replies;
}

/** The most a dictation's prompt holds, in characters: a bound on the request, whatever the engine keeps of it. */
export const DICTATION_PROMPT_MAX = 2000;
/** The words a dictation is likely to hold, as the page sends them to bias the transcript: one line, nothing hidden in it. */
export function dictationPrompt(value: unknown, where: string): string {
  const prompt = text(value, where, DICTATION_PROMPT_MAX);
  if (hiddenIn(prompt).length > 0) throw new InputError(`${where}: one line with no control, bidi or invisible character`);
  return prompt;
}

/** The plan windows' history (src/core/limits.ts), checked; a label holding one window is the format before past windows were kept. */
export function readPlanHistory(value: unknown, where: string): PlanHistory {
  const history: PlanHistory = {};
  for (const [label, entry] of Object.entries(fields(value, where))) {
    const at = `${where}.${label}`;
    history[label] = Array.isArray(entry) ? list(entry, at, readPlanWindowHistory, 20) : [readPlanWindowHistory(entry, at)];
  }
  return history;
}

function readPlanWindowHistory(value: unknown, where: string): PlanWindowHistory {
  const f = fields(value, where);
  return compact({
    resetsAt: optional(f.resetsAt, `${where}.resetsAt`, isoTime),
    samples: list(f.samples, `${where}.samples`, (v, w) => {
      const sample = fields(v, w);
      return { at: isoTime(sample.at, `${w}.at`), percent: num(sample.percent, `${w}.percent`, 0, 100) };
    }, 200),
  });
}

// The title names a review on one line of the desk, of the CLI and of the line sent to a session.

/** One line of at most `max` characters, no control characters, no spaces at its ends. */
function oneLine(value: unknown, where: string, max: number): string {
  const t = nonEmpty(value, where, max);
  if (CONTROL.test(t)) throw new InputError(`${where}: one line without control characters, got ${JSON.stringify(t)}`);
  if (t !== t.trim()) throw new InputError(`${where}: no spaces at its start or end, got ${JSON.stringify(t)}`);
  return t;
}

/** A review's title: one line of at most 120 characters, no control characters. */
export function reviewTitle(value: unknown, where: string): string {
  return oneLine(value, where, REVIEW_TITLE_MAX);
}

/** Why a review was closed: one line of at most 300 characters, no control characters. */
export function reviewReason(value: unknown, where: string): string {
  return oneLine(value, where, REVIEW_REASON_MAX);
}

export function readReview(value: unknown, where = "review"): Review {
  const f = fields(value, where);
  const project = fields(f.project, `${where}.project`);
  const rounds = list(f.rounds, `${where}.rounds`, readReviewRound, 10_000);
  if (rounds.length === 0) throw new InputError(`${where}.rounds: a review has at least one round`);
  const review: Review = compact({
    id: id(f.id, `${where}.id`),
    title: reviewTitle(f.title, `${where}.title`),
    project: { name: projectName(project.name, `${where}.project.name`), dir: nonEmpty(project.dir, `${where}.project.dir`, 4096) },
    sessionId: id(f.sessionId, `${where}.sessionId`),
    rounds,
    progress: optional(f.progress, `${where}.progress`, readProgress),
    updatedAt: optional(f.updatedAt, `${where}.updatedAt`, isoTime),
    updatedFrom: optional(f.updatedFrom, `${where}.updatedFrom`, oneOf(["local", "remote"] as const)),
    hasSummary: bool(f.hasSummary ?? false, `${where}.hasSummary`),
    sends: list(f.sends ?? [], `${where}.sends`, readReviewSend, 10_000),
    collected: optional(f.collected, `${where}.collected`, readCollected),
    openedAt: optional(f.openedAt, `${where}.openedAt`, isoTime),
    answered: optional(f.answered, `${where}.answered`, readAnswered),
    closedAt: optional(f.closedAt, `${where}.closedAt`, isoTime),
    closedReason: optional(f.closedReason, `${where}.closedReason`, reviewReason),
    closedBy: optional(f.closedBy, `${where}.closedBy`, id),
    mayContinue: optional(f.mayContinue, `${where}.mayContinue`, (v, w) => list(v, w, id, 10_000)),
    late: optional(f.late, `${where}.late`, (v, w) => list(v, w, readReviewLate, 10_000)),
  });
  // A mark an older desk wrote where nothing typed answers is read as none: it is gone at the review's next write.
  if (review.answered === undefined || (answerAfterOpening(review) && (takesTypedAnswer(review) || review.answered.round !== review.rounds.at(-1)?.n))) return review;
  const { answered: _answered, ...unanswered } = review;
  return unanswered;
}

function readAnswered(value: unknown, where: string): { at: string; round: number } {
  const f = fields(value, where);
  return { at: isoTime(f.at, `${where}.at`), round: int(f.round, `${where}.round`, 1) };
}

function readReviewRound(value: unknown, where: string): ReviewRound {
  const f = fields(value, where);
  return compact({
    n: int(f.n, `${where}.n`, 1),
    at: isoTime(f.at, `${where}.at`),
    sessionId: id(f.sessionId, `${where}.sessionId`),
    bytes: int(f.bytes, `${where}.bytes`),
    page: optional(f.page, `${where}.page`, (v, w) => nonEmpty(v, w, 4096)),
  });
}

export function readProgress(value: unknown, where: string): ReviewProgress {
  const f = fields(value, where);
  const total = int(f.total, `${where}.total`, 1, 1_000_000);
  return { done: int(f.done, `${where}.done`, 0, total), total };
}

function readReviewSend(value: unknown, where: string): ReviewSend {
  const f = fields(value, where);
  return compact({
    at: isoTime(f.at, `${where}.at`),
    to: f.to === null ? null : id(f.to, `${where}.to`),
    round: int(f.round, `${where}.round`, 1),
    progress: optional(f.progress, `${where}.progress`, readProgress),
    note: optional(f.note, `${where}.note`, reviewNote),
  });
}

/** The developer's note sent with a review: their own words, any lines, at most REVIEW_NOTE_MAX characters, not blank. */
export function reviewNote(value: unknown, where: string): string {
  const t = nonEmpty(value, where, REVIEW_NOTE_MAX);
  if (t.trim() === "") throw new InputError(`${where}: empty; leave it out to send without a note`);
  return t;
}

function readReviewLate(value: unknown, where: string): ReviewLate {
  const f = fields(value, where);
  return compact({
    round: int(f.round, `${where}.round`, 1),
    rev: int(f.rev, `${where}.rev`, 1),
    at: isoTime(f.at, `${where}.at`),
    seenRev: optional(f.seenRev, `${where}.seenRev`, (v, w) => int(v, w, 1)),
    seenAt: optional(f.seenAt, `${where}.seenAt`, isoTime),
    seenBy: optional(f.seenBy, `${where}.seenBy`, oneOf(["sent", "read"] as const)),
  });
}

function readCollected(value: unknown, where: string): { at: string; sessionId: string; round: number } {
  const f = fields(value, where);
  return { at: isoTime(f.at, `${where}.at`), sessionId: id(f.sessionId, `${where}.sessionId`), round: int(f.round, `${where}.round`, 1) };
}

/** A review's saved state; its data is checked against the same limits as a write to it. */
export function readReviewState(value: unknown, where = "review state"): ReviewState {
  const f = fields(value, where);
  // fromEntries defines each key, so one such as "__proto__" stays a key.
  const data: Record<string, string> = Object.fromEntries(
    Object.entries(fields(f.data ?? {}, `${where}.data`)).map(([key, v]) => [reviewKey(key, `${where}.data key`), text(v, `${where}.data[${JSON.stringify(key.slice(0, 40))}]`, REVIEW_STATE_MAX)]),
  );
  if (stateBytes(data) > REVIEW_STATE_MAX) throw new InputError(`${where}.data: larger than ${REVIEW_STATE_MAX} bytes`);
  return compact({ data, summary: optional(f.summary, `${where}.summary`, (v, w) => text(v, w, REVIEW_SUMMARY_MAX)), rev: int(f.rev ?? 0, `${where}.rev`), round: optional(f.round, `${where}.round`, (v, w) => int(v, w, 1)) });
}

/** A round's late answers; their keys and values are checked against the same limits as a write to the round's state, removed keys counted too. */
export function readLateAnswers(value: unknown, where = "late answers"): LateAnswers {
  const f = fields(value, where);
  const changes: Record<string, string | null> = Object.fromEntries(
    Object.entries(fields(f.changes ?? {}, `${where}.changes`)).map(([key, v]) => [reviewKey(key, `${where}.changes key`), v === null ? null : text(v, `${where}.changes[${JSON.stringify(key.slice(0, 40))}]`, REVIEW_STATE_MAX)]),
  );
  if (stateBytes(changes) > REVIEW_STATE_MAX) throw new InputError(`${where}.changes: larger than ${REVIEW_STATE_MAX} bytes, removed keys included`);
  return compact({
    round: int(f.round, `${where}.round`, 1),
    changes,
    cleared: bool(f.cleared ?? false, `${where}.cleared`),
    summary: optional(f.summary, `${where}.summary`, (v, w) => text(v, w, REVIEW_SUMMARY_MAX)),
    rev: int(f.rev, `${where}.rev`, 1),
  });
}

/** The keys changes set, with their values: those removed left out. */
export const withoutRemoved = (changes: Record<string, string | null>): Record<string, string> => Object.fromEntries(Object.entries(changes).filter((e): e is [string, string] => e[1] !== null));

export function reviewKey(value: unknown, where: string): string {
  return text(value, where, REVIEW_KEY_MAX);
}

/** The size a review's saved data counts against its limit: its JSON, in UTF-8 bytes. */
export function stateBytes(data: Record<string, string | null>): number {
  return Buffer.byteLength(JSON.stringify(data));
}

export const REVIEW_STATUSES = ["open", "sent, not read", "read", "answered in the terminal", "closed"] as const;

/** A page that counts what is marked is answered by its marks, sent or closed: a prompt typed meanwhile is about something else. */
export const takesTypedAnswer = (review: Pick<Review, "progress">): boolean => review.progress === undefined;

/** Its latest round was opened on the desk by `at` (`openedAt` is set at the first opening of each round). */
export function latestRoundOpened(review: Review, at: string): boolean {
  const latest = review.rounds.at(-1);
  return latest !== undefined && review.openedAt !== undefined && review.openedAt >= latest.at && review.openedAt <= at;
}

/**
 * `answered` was taken after the developer opened that round on the desk: a mark on a round never
 * opened (written before that was required) answers nothing. Once a later round was opened,
 * `openedAt` is that round's and the mark is trusted.
 */
function answerAfterOpening(review: Review): boolean {
  const answered = review.answered;
  if (answered === undefined || review.openedAt === undefined) return false;
  if (review.openedAt < (review.rounds.find((r) => r.n === answered.round)?.at ?? "")) return false;
  return review.openedAt <= answered.at || answered.round !== review.rounds.at(-1)?.n;
}

/** The send no session has read since, if any: the latest, when it came after the last read. */
export function unreadSend(review: Review): ReviewSend | undefined {
  const last = review.sends.at(-1);
  return last && (review.collected === undefined || review.collected.at < last.at) ? last : undefined;
}

/** Where a review stands for the sessions that read it. A review sent and closed but not read yet is still unread. */
export function reviewStatus(review: Review): (typeof REVIEW_STATUSES)[number] {
  if (unreadSend(review)) return "sent, not read";
  if (review.closedAt) return "closed";
  if (answeredInTerminal(review)) return "answered in the terminal";
  return review.collected ? "read" : "open";
}
