// Claude Code adapter: turns Claude Code hook events into desk records, at no cost to the model.
import * as fs from "node:fs";
import * as path from "node:path";
import { bool, compact, fields, type Fields, InputError, list, nonEmpty, optional, text } from "../../src/core/check.ts";
import { ID_PATTERN, id, newId, slug } from "../../src/core/ids.ts";
import { type Agent, CHECK_REASON_MAX, type CheckReopened, type CompactionTrigger, compactInstructionsLine, FAILURES_KEPT, type Review, type SessionProcess, unreadSend } from "../../src/core/model.ts";
import { asksSomething, CONTEXT_MAX, freeQuestion, latestCompactSuggestion, type NextStep, nextStepIn, offeredQuestion, sameQuestion, sameWords, shellSuggestionIn, splitLastParagraph, storedOptions } from "../../src/core/reply.ts";
import { simpleCommands, UnreadableCommandLine } from "../../src/core/shell-words.ts";
import { outerTerminal } from "../../src/core/tmux.ts";
import { isAlive, lockRules } from "../../src/core/proc.ts";
import { checkedOutBranch, locateProject } from "../../src/project/locate.ts";
import { failureText, reasonOf } from "../../src/store/error-log.ts";
import { isCode, LockBusy, msLeft, withLock } from "../../src/store/fsx.ts";
import type { CardTake, CheckoutState, ColumnName, InboxEntry, ProcessId, Question, Session } from "../../src/core/protocol.ts";
import { brokenRule, isDeskRefusal, nextStepText } from "../../src/board/turn-rules.ts";
import { boardAndPassedAway, recordNextStep, recordNoteWork } from "../../src/board/card-files.ts";
import { cardNotePath, loadFacts, loadNote } from "../../src/board/card-folder.ts";
import { commitsAfter, linkedMoved, treeOf } from "../../src/project/tree.ts";
import { leftCardsLine, leftCardsText, noCardText, noticeLine, noticeText, quoted } from "../../src/board/notice.ts";
import { type Board, BOARD_WRITES, type Card, freeCards, type LockRules } from "../../src/board/board.ts";
import { boardFile, boardsRoot, isBoardProject, projectBoard } from "../../src/board/file.ts";
import { passCard } from "../../src/board/pass.ts";
import { type BriefLimits, unreadCardBrief } from "../../src/board/brief.ts";
import { type AgentFields, NOTICES_HOOK_WAIT_MS, plainWaiting, type Store, type TurnCheck, withSent } from "../../src/store/store.ts";
import { publishOpenedPages } from "./pages.ts";
import { agentProcess, aliveOnce, ranIn, sameProcess } from "../../src/web/agent-rules.js";
import { readTally, type Tally, tallyTranscript } from "./usage.ts";

export const PROVIDER = "Claude Code";

/** What a hook prints and exits with. */
/** `failure`: what went wrong producing the output, kept in the error log only once the output is handed over. */
export type HookOutput = { code: number; stdout?: string; stderr?: string; questionId?: string; dialog?: Dialog; failure?: string };
/** Claude Code's AskUserQuestion call shown on the desk: its input, and one desk question per question. */
export type Dialog = { input: Fields; questions: { id: string; text: string }[] };

export type HookContext = {
  store: Store;
  env: NodeJS.ProcessEnv;
  /** The Claude Code process that ran this hook, with its ancestors (see src/core/proc.ts). */
  sessionProcess: () => SessionProcess | undefined;
  /** Starts measuring the project's worktrees in the background, without waiting for it. */
  startScan?: (projectDir: string) => void;
  /** The tmux pane the session runs in, if any (see src/core/tmux.ts). */
  tmuxLocation?: () => { socket: string; pane: string; clients: number[] } | undefined;
};

/** Hook input fields every event carries. */
type Common = { sessionId: string; event: string; cwd: string; permissionMode?: string; raw: Fields };

// A closing list of decisions is one paragraph: room for several, each with a line or two.

export function readHookInput(json: string): Common {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new InputError(`hook input is not JSON (${reasonOf(error)})`);
  }
  const f = fields(parsed, "hook input");
  return compact({
    sessionId: id(f.session_id, "hook input.session_id"),
    event: text(f.hook_event_name, "hook input.hook_event_name", 100),
    cwd: text(f.cwd, "hook input.cwd", 4096),
    permissionMode: optional(f.permission_mode, "hook input.permission_mode", (v, w) => text(v, w, 100)),
    raw: f,
  });
}

/** Handles one synchronous hook event. Answers from the desk are awaited separately by `waitForAnswer`. */
export function handleHook(input: Common, ctx: HookContext): HookOutput {
  // Unreadable store files are reported (stderr, and on the page) without failing the hook.
  const problems: string[] = [];
  const out = dispatch(input, ctx, problems);
  return problems.length ? { ...out, stderr: [out.stderr, ...problems.map((p) => `agent-desk: ${p}`)].filter(Boolean).join("\n") } : out;
}

function dispatch(input: Common, ctx: HookContext, problems: string[]): HookOutput {
  const { store } = ctx;
  register(input, ctx);
  const sid = input.sessionId;
  const f = input.raw;
  // A compaction cancelled or failed tells nothing: the session going on or ending without it ends it.
  if ((input.event === "UserPromptSubmit" || input.event === "Stop" || input.event === "SessionEnd") && !bySubAgent(input)) store.endCompaction(sid, { compacted: false });
  switch (input.event) {
    case "PreCompact":
      // A sub-agent compacting its own context: the session is not compacting.
      if (!bySubAgent(input)) store.startCompaction(sid, compactTrigger(input));
      return { code: 0 };

    case "SessionStart": {
      // A sub-agent compacted its own context: the session's state, suggestion and protocol are not its.
      if (bySubAgent(input)) return { code: 0 };
      reviseEnvelopes(store, problems);
      // Started again (resumed, or the plugins reloaded): what its last end left no longer holds, the
      // shell command its last reply asked for included. Once compacted, its suggested instructions too.
      const source = optional(f.source, "hook input.source", (v, w) => text(v, w, 100));
      const compacted = source === "compact";
      store.endCompaction(sid, { compacted }, (was) => {
        const { shellSuggestion: _shell, compactInstructions, ...s } = runningAgain(was);
        // An automatic compaction comes mid-turn, and the turn goes on after it; one the developer asked for comes while it waits.
        const midTurn = compacted && s.state === "working" && s.compacting?.trigger !== "manual";
        return compact({ ...s, state: midTurn ? ("working" as const) : ("waiting" as const), compactInstructions: compacted ? undefined : compactInstructions });
      });
      retireContinued(input, ctx, problems);
      const taken = takeCard(input, ctx, source === "startup", problems);
      const parts = [instructions(), unreadReviews(input, ctx, problems), ...heldBriefs(input, ctx, source, problems), taken, leftCards(input, ctx, problems)];
      return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: startContext(parts, problems) } }) };
    }

    case "UserPromptSubmit": {
      const handed = text(f.prompt ?? "", "hook input.prompt", 10_000_000);
      const transcript = transcriptOf(input); // validated before anything is written
      const typed = store.takeDeskTyped(sid, handed);
      if (typed?.before === "") {
        // The desk typed it (answers or messages from the page, already in the conversation as sent from
        // there): it goes on the session as the desk's answers do at a turn's end (waitForAnswer), mid-turn as a message.
        const session = store.getSession(sid);
        if (session?.state !== "working") {
          const failed = deskAnswerTaken(store, sid, session?.turnEndedAt, new Date().toISOString(), true, problems);
          if (failed.hold !== undefined) problems.push(failureText(`the desk's typed answer reached session ${sid}, but agent-desk could not hold what its turn's end asked while the turn goes on`, failed.hold));
          if (failed.working !== undefined) problems.push(failureText(`the desk's typed answer reached session ${sid}, but the session could not be marked as working`, failed.working));
        }
        settleAgents(input, ctx, problems);
        return withNotices(input, store, problems);
      }
      // What the developer typed: the whole prompt, or what they had queued ahead of the desk's texts handed over with it.
      const prompt = typed ? typed.before : handed;
      const sent = fromAnother(prompt);
      if (sent || fromClaudeCode(prompt)) {
        // A background task's notification, another session's message or an agent's report wakes the
        // session like a prompt: it works again, but nothing was said by the developer and nothing they
        // were asked is answered. Only messages join the conversation, as their sender's. A new turn
        // starts, with no refusals of its end yet.
        const tree = checkoutNow(store, sid, workDir(input, ctx), problems);
        store.updateSession(sid, ({ checkReopened: _reopened, ...s }) => ({ ...turnStarts(runningAgain(s), tree, new Date().toISOString()), state: "working", activityAt: new Date().toISOString() }));
        if (sent) store.addMessage(compact({ sessionId: sid, from: sent.from, sender: senderOf(store, sid, sent), text: sent.text }));
        settleAgents(input, ctx, problems);
        return withNotices(input, store, problems);
      }
      // Without a title from Claude Code, the first thing asked of the session names it. A prompt
      // that arrives while the session works is kept, to show later whether that turn took it in.
      const at = new Date().toISOString();
      const wasWorking = store.getSession(sid)?.state === "working";
      // A prompt queued while the session works joins the turn running: it starts none.
      const tree = wasWorking ? undefined : checkoutNow(store, sid, workDir(input, ctx), problems);
      // A shell command the last reply asked for is for that reply only. A suggested compaction stays
      // until one is done or a newer one replaces it: it is offered once, and compacting may come turns later.
      store.updateSession(sid, ({ checkReopened: _reopened, shellSuggestion: _shell, ...s }) =>
        compact({
          ...(s.state === "working" ? runningAgain(s) : turnStarts(runningAgain(s), tree, at)),
          state: "working" as const,
          activityAt: at,
          title: s.title ?? (titleFrom(prompt) || undefined),
          sentWhileWorking: s.state === "working" ? withSent(s.sentWhileWorking, prompt, at) : s.sentWhileWorking,
        }),
      );
      store.addMessage({ sessionId: sid, from: "developer", text: readablePrompt(prompt), via: "terminal" });
      // Written to the session waiting on a review round it published: probably that round's answer,
      // as with a question, so it leaves the desk. A slash command is a command, not an answer.
      if (!wasWorking && !prompt.trimStart().startsWith("/")) store.answerReviewsInTerminal(sid, problems);
      // An answer given on the page but not yet delivered is overtaken by what was typed; a message
      // sent from the page while the session works still reaches it, at its next step.
      if (!wasWorking) store.withdrawInbox(sid, prompt, problems);
      // The developer wrote: the end that replaced an item stood, so that item answers nothing, unless
      // its unread round refused it (the prompt then comes mid-turn), keeping that item for the prompt.
      store.settleReplacement(sid, !refusedUnread(sid, transcript, store, problems), problems);
      // What was typed next may be about something else: probable, never a certain answer.
      store.closeOpen(sid, { answer: prompt, probable: true, problems });
      syncPermissionMarker(store, problems);
      settleAgents(input, ctx, problems);
      // The desk's notices of moved cards come with the next prompt: the session takes input then, never woken for them.
      return withNotices(input, store, problems, wasWorking ? [] : staleNotes(input, ctx, problems));
    }

    case "PermissionRequest": {
      // A tool that asks the developer to choose is shown as its questions, not as a permission.
      if (f.tool_name === ASK_TOOL) {
        const dialog = askDialog(sid, f.tool_input, store, problems, saidBefore(input));
        syncPermissionMarker(store, problems);
        return { code: 0, dialog };
      }
      const q = store.ask({ sessionId: sid, kind: "permission", text: describeTool(f.tool_name, f.tool_input), options: [ALLOW, DENY] });
      syncPermissionMarker(store, problems);
      return { code: 0, questionId: q.id };
    }

    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionDenied":
      // The tool ran or was refused: any permission prompt of this session is settled, and so are
      // the questions of a dialog, answered in the terminal or from the desk.
      store.closeOpen(sid, { kinds: ["permission"], problems });
      if (f.tool_name === ASK_TOOL) closeDialog(sid, f.tool_response, store, problems);
      syncPermissionMarker(store, problems);
      if (input.event !== "PermissionDenied") recordActivity(atHolder(input, ctx, problems), ctx, problems);
      if (input.event !== "PermissionDenied" && (f.tool_name === "Agent" || f.tool_name === "Task")) launchReturned(input, ctx);
      if (input.event === "PostToolUse" && f.tool_name === "TaskStop") stoppedBySession(input, ctx, problems);
      if (input.event === "PostToolUse" && f.tool_name === "Bash") return publishPages(input, ctx, problems);
      return { code: 0 };

    case "Notification": {
      const type = optional(f.notification_type, "hook input.notification_type", (v, w) => text(v, w, 100));
      if (type === "elicitation_dialog" || type === "agent_needs_input") {
        // An MCP server's form is drawn over the input line: what the desk would type there goes to that form.
        store.ask({ sessionId: sid, kind: "question", text: text(f.message ?? "", "hook input.message") || type, overInput: type === "elicitation_dialog" });
      }
      return { code: 0 };
    }

    case "PreToolUse":
      if (f.tool_name === "Agent" || f.tool_name === "Task") launchAgent(input, ctx);
      if (f.tool_name === "SendMessage") messageAgent(input, ctx, problems);
      return { code: 0 };

    // While a workflow runs, its other agents' starts and stops are what tell of one that died.
    case "SubagentStart": {
      const at = atHolder(input, ctx, problems);
      startAgent(at, ctx, problems);
      pairing(store, at.sessionId, () => settleWorkflowFailures(at, ctx, problems));
      return { code: 0 };
    }

    case "SubagentStop": {
      const at = atHolder(input, ctx, problems);
      stopAgent(at, ctx, problems);
      pairing(store, at.sessionId, () => settleWorkflowFailures(at, ctx, problems));
      ctx.startScan?.(locateProject(workDir(input, ctx)).dir); // its branch may have moved
      return { code: 0 };
    }

    case "Stop": {
      const end = stopInput(input); // all of it checked before anything changes
      retireContinued(input, ctx, problems);
      const blocks = readTurnBlocks(input, problems);
      endTurn(input, end, textsOf(blocks), ctx, problems);
      store.releaseQuestions(sid, problems); // last: with the turn's message already on them
      ctx.startScan?.(locateProject(workDir(input, ctx)).dir);
      return judgeEnd(input, ctx, turnChanged(input, ctx, blocks, problems), nextStepIn(end.message), problems);
    }

    case "SessionEnd":
      store.withdrawInbox(sid, undefined, problems);
      store.settleNotices(sid, problems);
      const asking = store.openQuestions(sid, problems).length > 0;
      store.closeOpen(sid, { status: "dismissed", problems });
      syncPermissionMarker(store, problems);
      // A question that goes with its session must not vanish unseen: the session stays in view, unread.
      store.updateSession(sid, ({ readAt, ...s }) => ({ ...s, ...(asking ? { endedAsking: true } : readAt ? { readAt } : {}), state: "ended", endedAt: new Date().toISOString() }));
      return { code: 0 };

    default:
      return { code: 0 };
  }
}

/**
 * A session's record once it runs again (started, resumed, or given a prompt in a terminal left open after
 * its end): without what its last end left, the id its conversation went on as included, so a card it takes
 * from here on is its own (lockHolder).
 */
function runningAgain<S extends { endedAt?: string; endedAsking?: boolean; continuedAs?: string }>({ endedAt: _endedAt, endedAsking: _endedAsking, continuedAs: _continuedAs, ...s }: S) {
  return s;
}

/**
 * A conversation sent to the background goes on under a new session id, and the old one never gets
 * a SessionEnd: its terminal stays open. Its transcript says so; the session is ended here, recording
 * the id it continued as: the conversation still reads what the old one was sent. Their notices pass within
 * one hook's wait for the notices' lock in all, however many ids retire (SessionStart and Stop, which run it,
 * have 10 s each); the rest wait for the next pass.
 */
function retireContinued(input: Common, ctx: HookContext, problems: string[]): void {
  const { store } = ctx;
  const transcript = optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096));
  if (!transcript) return;
  const dir = workDir(input, ctx);
  const passBy = Date.now() + NOTICES_HOOK_WAIT_MS;
  for (const s of store.listSessions(problems)) {
    if (s.id === input.sessionId || s.state === "ended" || (s.project.worktree ?? s.project.dir) !== dir) continue;
    const continuedAs = continuedElsewhere(path.join(path.dirname(transcript), `${s.id}.jsonl`), input.sessionId);
    if (continuedAs === undefined) continue;
    store.withdrawInbox(s.id, undefined, problems);
    store.closeOpen(s.id, { status: "dismissed", problems });
    // Its agents stay as a SessionEnd leaves them, unfinished: Claude Code stops them when it moves the conversation (2.1.348, `/bg`).
    store.updateSession(s.id, (old) => ({ ...old, state: "ended", endedAt: new Date().toISOString(), continuedAs }));
    // Once it names the id it went on as: a desk move from here on tells that session, and what this one was still to be told passes to it.
    store.passNotices(s.id, problems, msLeft(passBy));
  }
}

/**
 * The session id the transcript's last word says it continued in, when that is its last word (a
 * conversation resumed since has written on). A line naming no valid id names `finder`, whose hook found it.
 */
function continuedElsewhere(transcript: string, finder: string): string | undefined {
  for (const line of readTail(transcript, 8192).split("\n").reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // the blank last line, or the first one, cut by the tail
    }
    const entry: Fields = typeof parsed === "object" && parsed !== null ? (parsed as Fields) : {};
    const next = entry.continuedInSessionId;
    if (entry.type === "continued-in") return typeof next === "string" && ID_PATTERN.test(next) ? next : finder;
    if (entry.type === "user" || entry.type === "assistant") return undefined;
  }
  return undefined;
}

/** The folder the session was started in. */
const workDir = (input: Common, ctx: HookContext) => ctx.env.CLAUDE_PROJECT_DIR || input.cwd;

/**
 * Claude Code's input line as its terminal shows it, for the desk to type the developer's answers there as
 * their prompts (src/core/typing.ts): `❯` (`>` in older versions) at column 0 between the screen's last two
 * rules of `─` across the pane (the top one may end in the session's name), nothing after it while empty (a
 * no-break space) but a dimmed suggestion of what to say next, with the status line and the background tasks
 * under it; it stays drawn while a turn works, and what is typed then is queued as the next prompt. Checked
 * against captures of Claude Code 2.1.348 (test/fixtures/claude-code-*.txt); a screen that differs is never typed
 * into. A prompt starting with `/` runs a command, `!` a shell line, `#` (older versions) writes a memory and
 * `&` may hand the task to the cloud: those go as the hooks deliver them; one ending in an `@` word leaves its
 * file menu open, which takes the Enter.
 */
const CLAUDE_CODE_INPUT = { marks: [">", "❯"], rule: "─", commands: ["/", "!", "#", "&"], completes: ["@"] };

/** Every event refreshes who and where the session is: it may have been resumed in another terminal. */
function register(input: Common, ctx: HookContext): void {
  const title = optional(input.raw.session_title, "hook input.session_title", (v, w) => text(v, w, 200));
  const proc = ctx.sessionProcess();
  const source = optional(input.raw.source, "hook input.source", (v, w) => text(v, w, 100));
  const terminal = ctx.env.TERM_PROGRAM;
  // Where the session runs inside tmux changes only when the terminal attaches or detaches.
  const tmux = ["SessionStart", "UserPromptSubmit", "Stop"].includes(input.event) ? ctx.tmuxLocation?.() : undefined;
  const dir = workDir(input, ctx);
  ctx.store.upsertSession(
    compact({
      id: input.sessionId,
      provider: PROVIDER,
      project: locateProject(dir),
      title: title || undefined,
      process: proc,
      takesMessagesWhileWorking: true, // deliverWhileWorking, after each tool call
      typedInput: CLAUDE_CODE_INPUT,
      // Inside tmux the terminal is the one attached to it, looked up only with the pane; the other
      // events keep what was found then.
      terminal: (terminal === "tmux" ? tmux && outerTerminal(tmux.clients) : terminal) || undefined,
      tmux,
    }),
    { began: input.event === "SessionStart" && !bySubAgent(input) && source !== "compact" },
  );
  if (input.permissionMode) ctx.store.mergeMetrics({ sessionId: input.sessionId, permissionMode: input.permissionMode });
}

/** What a Stop hook is told about the turn's end. */
interface StopInput {
  readonly message: string;
  readonly continued: boolean;
  readonly running: RunningTasks | undefined;
  readonly shells: number;
}

function stopInput(input: Common): StopInput {
  transcriptOf(input);
  const message = text(input.raw.last_assistant_message ?? "", "hook input.last_assistant_message", 1_000_000).trim();
  const continued = optional(input.raw.stop_hook_active, "hook input.stop_hook_active", bool) === true;
  const running = runningTasks(input.raw.background_tasks);
  const tasks = Array.isArray(input.raw.background_tasks) ? input.raw.background_tasks : [];
  const shells = tasks.filter((t) => typeof t === "object" && t !== null && (t as Fields).type === "shell").length;
  return { message, continued, running, shells };
}

/** The turn ended: the session waits for the developer. Unless it already asked a question, its last message is what waits. */
function endTurn(input: Common, { message, continued, running, shells }: StopInput, texts: string[], ctx: HookContext, problems: string[]): void {
  const { store } = ctx;
  const sid = input.sessionId;
  store.closeOpen(sid, { kinds: ["permission"], problems });
  syncPermissionMarker(store, problems);
  const at = new Date().toISOString();
  // Continued by a Stop hook's refusal: the refusals so far are those counted on the session, or read
  // from the transcript's tail, whichever saw more (a long fix loop pushes the early ones out of it).
  // Sent on by the desk's answers delivered at the previous end, the turn was refused by no check.
  // Refused by the desk's own turn-end rule alone, the end was no check's refusal either.
  const previous = store.getSession(sid);
  const rounds = continued ? stopRounds(transcriptOf(input)) : [];
  const byDesk = previous?.turnRefusals?.some((r) => r.at === previous.turnEndedAt) === true && (rounds.at(-1)?.refusals.length ?? 0) === 0;
  const refused = continued && !byDesk && (previous?.wokenAt === undefined || previous.wokenAt !== previous.turnEndedAt);
  const seen = refused ? reopenedBy(rounds) : undefined;
  // The previous end, if no waiter recorded its checks: continued by a Stop hook, it was refused and
  // keeps what it replaced; otherwise it stood. What it asked stays open either way.
  store.settleReplacement(sid, !continued, problems);
  const suggested = latestCompactSuggestion(message === "" ? texts : [...texts, message]);
  // Only the reply that ends the turn, the one the page runs it from: what the turn wrote before it is
  // kept as steps, and a command asked for there was already answered or dropped.
  const shell = message !== "" ? shellSuggestionIn(message) : undefined;
  // The turn is over: what its calls were doing, failing in a row or waiting on, ends with it.
  store.updateSession(sid, ({ failedAt: _failed, failedWhat: _what, waitsForJob: _waits, checkReopened: counted, wokenAt: _woken, ...s }) =>
    compact({
      ...s,
      compactInstructions: suggested !== undefined ? { text: suggested, at } : s.compactInstructions,
      shellSuggestion: shell !== undefined ? { text: shell, at } : undefined,
      checkReopened: refused ? (latestOf(seen, counted) ?? { times: 1, reason: REASON_UNSEEN, at }) : undefined,
      state: "waiting" as const,
      activity: undefined,
      activityIsCall: undefined,
      turnEndedAt: at,
      lastMessage: message ? { text: bounded(message, MESSAGE_MAX), at } : undefined,
      sentWhileWorking: s.sentWhileWorking?.map((m) => (m.turnEndedAt ? m : { ...m, turnEndedAt: at })),
    }),
  );
  recordTurnTexts(input, store, texts, message);
  settleAgents(input, ctx, problems, running);
  if (message) store.addMessage({ sessionId: sid, from: "session", text: message });
  store.mergeMetrics({ sessionId: sid, backgroundShells: shells });
  // The next step it ends with goes to the card's note (judgeEnd); the question, if any, is above it.
  const reply = nextStepIn(message).rest;
  if (reply === "") return;
  const { last, before } = splitLastParagraph(reply);
  // A question still open here was not answered: this turn started without a typed prompt (e.g. a
  // background task finishing), or an earlier end of this turn asked it. It stays open until the
  // developer answers or writes, or an end asks it again in the same words, which replaces it; a
  // question in other words, or a report that asks nothing, leaves it open beside it.
  const open = store.openQuestions(sid, problems);
  const reopened = open.filter((q) => q.setAside !== undefined);
  const asked = open.filter((q) => q.kind === "question" && q.setAside === undefined);
  if (asked.length > 0) {
    // The model asked through the CLI: the message it ended the turn with explains the question.
    // Its last paragraph is left out only when it repeats the question; anything more it says stays.
    // A refusal keeps the CLI question open, so what it asks again goes at once.
    for (const r of open) if ((r.setAside !== undefined || plainWaiting(r)) && asked.some((q) => sameQuestion(q, r))) store.dismiss(r.id);
    const whole = [before, last].filter(Boolean).join("\n\n");
    for (const q of asked) store.addAfter(q.id, sameWords(last, q.text) ? before : whole);
    return;
  }
  // Only a turn that ends asking something needs the developer; a report waits quietly on the session.
  const offered = offeredQuestion(last, before);
  if (offered === undefined && !asksSomething(last)) return;
  const { question, context, after, options, several } = offered ?? freeQuestion(last, before);
  const waiting = { kind: "waiting" as const, text: question };
  // A Stop hook may still refuse this end: what it asks again goes only once it stands (settleReplacement).
  store.replaceOnceStands(sid, (q) => plainWaiting(q) && sameQuestion(q, waiting), problems);
  if (reopened.some((r) => sameQuestion(r, waiting))) return;
  store.ask(compact({ sessionId: sid, ...waiting, context: context || undefined, after: after || undefined, ...storedOptions(options), several: several || undefined }));
}

/**
 * How the checkout of session `sid` stands now, for a turn's start or end (treeOf), with the worktrees of its
 * own agents (`linked`: their commits are its work, another session's are not), each named by its folder, by
 * its branch only when its adapter saw no folder; an agent that ended before the session's last turn started
 * commits nothing now and is left out. Undefined outside a git checkout, or when git cannot read it, said in `problems`.
 */
function checkoutNow(store: Store, sid: string, dir: string, problems: string[]): CheckoutState | undefined {
  const since = store.getSession(sid)?.turnStart?.at;
  const agents = store.listAgents(sid, problems).filter((a) => a.endedAt === undefined || since === undefined || a.endedAt >= since);
  try {
    return treeOf(dir, { folders: agents.flatMap((a) => (a.worktree === undefined ? [] : [a.worktree])), branches: agents.flatMap((a) => (a.worktree !== undefined || a.branch === undefined ? [] : [a.branch])) });
  } catch (error) {
    problems.push(`could not read how the checkout in ${dir} stands, so whether this turn changed files is read from its tool calls: ${reasonOf(error)}`);
    return undefined;
  }
}

/** A session's record as a turn starts at `at`: how its checkout stands (`tree`), and no refusal of its end yet. */
function turnStarts<S extends Pick<Session, "turnStart" | "turnRefusals">>({ turnRefusals: _refusals, ...s }: S, tree: CheckoutState | undefined, at: string): Omit<S, "turnRefusals"> {
  return { ...s, turnStart: compact({ at, tree }) };
}

/**
 * Whether the turn that ends changed files: its checkout stands otherwise than when it started (a commit, an
 * edit), or one of its agents committed in its linked worktree (linkedMoved); a write outside the checkout,
 * another session's agent's commit, an agent's worktree made or removed, is none. Without both states
 * (no git checkout, git failed, a turn that started before this was recorded), its own calls tell (changedFiles).
 */
function turnChanged(input: Common, ctx: HookContext, blocks: readonly Fields[], problems: string[]): TurnWork {
  const start = ctx.store.getSession(input.sessionId)?.turnStart;
  const before = start?.tree;
  const now = checkoutNow(ctx.store, input.sessionId, workDir(input, ctx), problems);
  if (start === undefined || before === undefined || now === undefined) return { changed: changedFiles(blocks, problems), tree: now };
  try {
    return { changed: now.digest !== before.digest || linkedMoved(before, now, start.at), tree: now };
  } catch (error) {
    problems.push(`could not read whether its agents' new worktrees got a commit, so whether this turn changed files is read from its tool calls: ${reasonOf(error)}`);
    return { changed: changedFiles(blocks, problems), tree: now };
  }
}

/** Whether a turn changed files (turnChanged), and how its checkout stands at its end. */
type TurnWork = { changed: boolean; tree: CheckoutState | undefined };

/**
 * The desk's turn-end rules (turn-rules.ts) on the end that was just recorded: the first one it breaks and that
 * has not refused this turn yet refuses it, recorded on the session with that end's time. A turn that changed
 * files while the session holds no card on its project's board (`held`) is refused once, the reason listing the
 * cards no running session holds so it takes its own instead of adding a twin (noCardText); its record says so
 * (`workedWithoutCardAt`) for the desk, until a turn ends with a card held; not one whose card the developer
 * passed to another session during the turn (boardAndPassedAway: held and passed from one read under the board's
 * lock, so a pass landing as the turn ends counts once, whole, on both), told so by its notice. One that changed files and holds a
 * card is refused once when its reply ends with no next step (nextStepText). A next step goes into the note of
 * the card it names, else of the one card held, else of the one taken last (recordTurn); one naming a card the
 * session does not hold, or one nextStepIn refused, counts as none, its refusal saying so (said in `problems` when
 * no rule refuses). A board that cannot be read (its lock held past its wait among them) refuses nothing, said in `problems`.
 */
function judgeEnd(input: Common, ctx: HookContext, work: TurnWork, { step, refused }: { step?: NextStep; refused?: string }, problems: string[]): HookOutput {
  const { store } = ctx;
  const sid = input.sessionId;
  const session = store.getSession(sid);
  if (session === undefined || !isBoardProject(session.project.name)) return { code: 0 };
  // Nothing to tell, record or clear: the board is not read.
  if (!work.changed && step === undefined && refused === undefined && session.workedWithoutCardAt === undefined && work.tree === undefined) return { code: 0 };
  const project = session.project.name;
  // A card held as the turn began and passed away during it (markPassed): its work went on in that session, not without a card.
  const started = session.turnStart?.at;
  const read = readBoard(ctx, project, sid, "to judge this turn's end by the desk's rules, so it refuses nothing and records no next step", problems, work.changed ? started : undefined);
  if (read === undefined) return { code: 0 };
  if (read.held && session.workedWithoutCardAt !== undefined) store.updateSession(sid, ({ workedWithoutCardAt: _gone, ...s }) => s);
  const { passed } = read;
  if (!read.held && work.changed && !passed) store.updateSession(sid, (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
  // A next step naming a card the session does not hold goes into no note: it counts as none.
  const strayCard = step?.card !== undefined && !read.mine.some((c) => c.id === step.card) ? step.card : undefined;
  const given = strayCard === undefined ? step : undefined;
  recordTurn(ctx, project, sid, workDir(input, ctx), read, { tree: work.tree, started: session.turnStart?.at }, given, problems);
  const rule = brokenRule({ changed: work.changed, holds: read.mine.length, passed, nextStep: given !== undefined }, (session.turnRefusals ?? []).map((r) => r.rule));
  if (rule !== "next-step" && strayCard !== undefined) problems.push(`the next step this turn's reply gave names card #${strayCard}, which session ${sid} does not hold on the board of ${project}, so it was written into no note`);
  if (rule !== "next-step" && refused !== undefined) problems.push(`the next step this turn's reply gave was refused, so it was written into no note of the board of ${project}: ${refused}`);
  if (rule === undefined) return { code: 0 };
  const at = session.turnEndedAt ?? new Date().toISOString();
  store.updateSession(sid, (s) => ({ ...s, turnRefusals: [...(s.turnRefusals ?? []), { rule, at }] }));
  const reason = rule === "no-card" ? noCardText(project, read.free(["Doing", "Waiting", "Todo"])) : nextStepText(read.mine, compact({ stray: strayCard, refused }));
  return { code: 0, stdout: JSON.stringify({ decision: "block", reason }) };
}

/**
 * What a turn's end records of the cards session `sid` holds (`mine`): the next step its reply gave, in the note
 * of the card it names, else of the one card held, else of the one it took last; and, for each card with a note
 * written from a file, the work since that note (the turn counted once, by when it `started`), read with git before
 * the board's lock. Failures are said in `problems`.
 */
function recordTurn(ctx: HookContext, project: string, sid: string, checkout: string, { mine, holder }: { mine: readonly Card[]; holder: LockRules["holder"] }, { tree, started }: { tree: CheckoutState | undefined; started: string | undefined }, step: NextStep | undefined, problems: string[]): void {
  const root = boardsRoot(ctx.env);
  const dir = path.dirname(boardFile(root, project));
  const at = new Date().toISOString();
  const ids = mine.flatMap((c) => (c.id === undefined ? [] : [c.id]));
  if (step !== undefined && ids.length > 0) {
    const taken = (id: string) => loadFacts(dir, id).holders.findLast((h) => h.session === sid)?.from ?? "";
    const target = step.card ?? (ids.length === 1 ? ids[0] : [...ids].sort((a, b) => taken(b).localeCompare(taken(a)))[0]);
    try {
      // Held as the board stands under its lock, not as it was read before.
      if (target !== undefined && recordNextStep(root, project, target, step.text, compact({ at, session: sid, tree }), (card) => card.id === target && card.lock !== undefined && holder(card.lock) === sid) === undefined)
        problems.push(`the next step this turn's reply gave was not written into the note of card #${target}: session ${sid} no longer holds it on the board of ${project} (another session took it, or it left the board, after this turn's end read the board)`);
    } catch (error) {
      problems.push(`the next step this turn's reply gave was not written into the note of card #${target}: ${reasonOf(error)}`);
    }
  }
  if (tree === undefined) return;
  for (const cardId of ids) {
    try {
      const note = loadNote(dir, cardId);
      if (note?.tree === undefined) continue;
      const commits = note.tree.tip === undefined ? undefined : commitsAfter(checkout, note.tree.tip);
      recordNoteWork(root, project, cardId, compact({ of: note.at, at, turn: started, commits, lines: tree.lines, same: tree.digest === note.tree.digest }));
    } catch (error) {
      problems.push(`the work since the note of card #${cardId} was not recorded: ${reasonOf(error)}`);
    }
  }
}

/**
 * The card the desk started this session to continue («Continue in a new session», CardTake): passed to it from
 * the session that held it (passCard), which goes on running without it, and its brief; or why it was not. Taken
 * only at the session's first start (`startup`), while the start is recent (not `late`): one a session reads
 * later (a resume days after a hook cut short) is dropped, said so. Empty when the desk started it with none.
 */
function takeCard(input: Common, ctx: HookContext, startup: boolean, problems: string[]): StartPart {
  const { store } = ctx;
  const sid = input.sessionId;
  let read: { take: CardTake; late: boolean } | undefined;
  try {
    read = store.takeCardTake(sid);
  } catch (error) {
    problems.push(`could not read the card the desk started session ${sid} to continue, so it takes none: ${reasonOf(error)}`);
    return "";
  }
  if (read === undefined) return "";
  const { take, late } = read;
  const notPassed = (why: string) => {
    problems.push(`card #${take.card} of ${take.project} was not passed from session ${take.from} to session ${sid}: ${why}`);
    return `agent-desk: the developer started this session to continue card #${take.card} of session ${take.from}, but it was not passed to you: ${why}. Take it only if the developer asks.`;
  };
  if (!startup) return notPassed("this session did not start afresh now, so the desk's start that was to pass it is over");
  if (late) return notPassed(`the desk recorded it at ${take.at}, longer ago than a session takes to start`);
  const project = store.getSession(sid)?.project.name;
  if (project !== take.project) return notPassed(`this session works on ${project ?? "no known project"}, not on ${take.project}`);
  const root = boardsRoot(ctx.env);
  try {
    const passed = passCard(store, root, project, take.card, { from: take.from, to: sid }, lockRules(store.listSessions(problems)), problems);
    if (!passed.changed) return notPassed(passed.why);
  } catch (error) {
    return notPassed(reasonOf(error));
  }
  const yours = `agent-desk: the developer continued card #${take.card} in this session (from session ${take.from}, which goes on running without it): it is yours now, its lock passed to you.`;
  // Passed already: the session is told the card is its, and where its brief is, even when it cannot be read here.
  return briefAfter(yours, input, ctx, project, take.card, `card #${take.card} of ${project} passed to session ${sid}`, problems);
}

/** How long a start after a compaction or a resume gives the briefs of the cards it holds to begin, their locks waited for within it. */
const HELD_BRIEFS_MS = 2_000;
/** Each git command of those briefs gets this long, so they end within 2 s + 8 commands × 0.5 s, SHOWN_MARK_MS after: SessionStart's timeout in hooks/hooks.json is 10 s. */
const HELD_BRIEF_GIT_MS = 500;
/** Claude Code keeps a hook's additionalContext inline up to about 10,000 characters; past that it saves it to a file and shows a ~2 KB preview. */
export const START_CONTEXT_MAX = 9_500;
/** How long counting the briefs shown at a start as read waits for the board's lock, all of them (within SessionStart's 10 s). */
const SHOWN_MARK_MS = 1_000;

/**
 * A part of a start's context with a short form for when the whole one does not fit (startContext): a card's brief,
 * whose `shown` counts its note read, or the cards left (leftCards), shortened only when nothing else fits.
 */
type StartBrief = { kind: "brief"; whole: string; short: string; shown: (waitMs: number) => void };
type StartList = { kind: "list"; whole: string; short: string };
type StartPart = string | StartBrief | StartList;

/** What a start tells a session to do when the brief of card `id` is not given here, `why` saying why. */
const briefPointer = (lead: string, id: string, why: string) =>
  `${lead} Before going on with that card, run agent-desk board brief ${JSON.stringify(`#${id}`)}: it prints the desk's record of where its work stands (${why}) and counts its note as read, so your next write to the note is not refused.`;

/**
 * A start's context within START_CONTEXT_MAX: its texts whole, the cards left whole unless the texts and every brief's
 * pointer alone pass it, then each brief whole while it fits (the pointers after it counted), else its pointer; the
 * briefs shown whole are counted read. Past the cap even so, it says so in `problems`.
 */
function startContext(parts: readonly StartPart[], problems: string[]): string {
  const present = parts.filter((p) => p !== "");
  const size = (form: (p: StartPart) => string) => present.map(form).join("\n\n").length;
  const listsWhole = size((p) => (typeof p === "string" ? p : p.kind === "list" ? p.whole : p.short)) <= START_CONTEXT_MAX;
  const base = (p: StartPart) => (typeof p === "string" ? p : p.kind === "list" && listsWhole ? p.whole : p.short);
  const least = size(base);
  if (least > START_CONTEXT_MAX) problems.push(`this start's context is ${least} characters even with every brief and the cards left only named, past the ${START_CONTEXT_MAX} Claude Code shows inline: it saves it to a file and shows the session a preview`);
  let room = START_CONTEXT_MAX - least;
  const by = Date.now() + SHOWN_MARK_MS;
  return present
    .map((p) => {
      if (typeof p === "string" || p.kind === "list") return base(p);
      const more = p.whole.length - p.short.length;
      if (more > room) return p.short;
      room -= more;
      p.shown(msLeft(by));
      return p.whole;
    })
    .join("\n\n");
}

/**
 * At a start after a compaction or a resume (`source`), the brief of each card the session holds on its project's
 * board (readBoard, as the turn's end reads it), labelled as the desk's record of where that card's work stands; none
 * at other starts, with no card held, or when the board cannot be read (said in `problems`). A brief begins only
 * within HELD_BRIEFS_MS; a card past it is named with the command that prints its brief.
 */
function heldBriefs(input: Common, ctx: HookContext, source: string | undefined, problems: string[]): StartPart[] {
  if (source !== "compact" && source !== "resume") return [];
  const sid = input.sessionId;
  const project = ctx.store.getSession(sid)?.project.name;
  if (project === undefined || !isBoardProject(project)) return [];
  const read = readBoard(ctx, project, sid, "to give this session the briefs of the cards it holds", problems);
  if (read === undefined) return [];
  const by = Date.now() + HELD_BRIEFS_MS;
  const again = source === "compact" ? "its context was compacted" : "it was resumed";
  return read.mine.map((card) => {
    const name = card.id === undefined ? quoted(card.title) : `#${card.id} ${quoted(card.title)}`;
    const lead = `agent-desk: this session holds card ${name} on the board of ${project}, and ${again}.`;
    if (card.id === undefined) return `${lead} It has no id yet, so it has no brief: agent-desk board show shows it.`;
    const holds = `session ${sid} holds card ${name} of ${project}`;
    const waitMs = msLeft(by);
    if (waitMs === 0) {
      problems.push(`${holds}, but its brief was not read for it: this start's ${HELD_BRIEFS_MS} ms for briefs were spent`);
      return briefPointer(lead, card.id, "not read here, for want of time at this start");
    }
    return briefAfter(lead, input, ctx, project, card.id, holds, problems, { waitMs, gitMs: HELD_BRIEF_GIT_MS });
  });
}

/**
 * `lead` and the brief of card `id` as the session reads it, its checkout in the session's folder (unreadCardBrief,
 * within `limits`), or briefPointer when the start's context has no room for it (startContext); when
 * the brief cannot be read here, `lead` and how to read the card and its note, the failure said in `problems` after `unread`.
 */
function briefAfter(lead: string, input: Common, ctx: HookContext, project: string, id: string, unread: string, problems: string[], limits?: BriefLimits): StartPart {
  const root = boardsRoot(ctx.env);
  try {
    const brief = unreadCardBrief(ctx.store, root, project, id, input.sessionId, workDir(input, ctx), problems, limits);
    return {
      kind: "brief",
      whole: `${lead} Here is the desk's record of where that card's work stands, read now:\n\n${brief.text}`,
      short: briefPointer(lead, id, "left out here for room"),
      shown: (waitMs) => {
        try {
          brief.markRead(waitMs);
        } catch (error) {
          problems.push(`${unread}, and its brief was shown, but its note was not counted as read, so its next write is refused once: ${reasonOf(error)}`);
        }
      },
    };
  } catch (error) {
    problems.push(`${unread}, but its brief could not be read for it: ${reasonOf(error)}`);
    // A busy lock passes: `board brief` reads the brief and counts the note read, which reading its file does not.
    if (error instanceof LockBusy) return briefPointer(lead, id, `not read here: ${reasonOf(error)}`);
    // Any other failure `board brief` would meet too: the board and the note's file are read apart.
    return `${lead} Its brief could not be read here (${reasonOf(error)}): read the card with agent-desk board show and its note in ${cardNotePath(path.dirname(boardFile(root, project)), id)}, and go on from them.`;
  }
}

/**
 * What a starting session is told of its project's board: the cards in Doing or Waiting no running session
 * holds, so one continuing that work takes its card (leftCardsText, or leftCardsLine when the start has no room
 * for the list); "" when there are none, or no board can be named or read (said in `problems`).
 */
function leftCards(input: Common, ctx: HookContext, problems: string[]): StartPart {
  const project = ctx.store.getSession(input.sessionId)?.project.name;
  if (project === undefined || !isBoardProject(project)) return "";
  const read = readBoard(ctx, project, input.sessionId, "to tell this session the cards no running session holds", problems);
  if (read === undefined) return "";
  const left = read.free(["Doing", "Waiting"]);
  return left.length === 0 ? "" : { kind: "list", whole: leftCardsText(project, left), short: leftCardsLine(project, left) };
}

/**
 * The board of `project` as session `sid` sees it: the cards it holds (`mine`, `held` when any; `holder`, who
 * holds a lock), and the
 * cards of `columns` no running session but `sid` holds (freeCards); with `passedSince`, read under the board's lock
 * with whether a card `sid` held passed away from it since (`passed`, boardAndPassedAway), else read without the lock,
 * `passed` false. Undefined when it cannot be read, said in `problems` with what is not done for it
 * (`unread`). An unreadable session file is said in `problems` too, and the readable ones still count.
 */
function readBoard(ctx: HookContext, project: string, sid: string, unread: string, problems: string[], passedSince?: string) {
  let read: { board: Board; passedTo: string | undefined };
  try {
    const root = boardsRoot(ctx.env);
    if (passedSince === undefined) read = { board: projectBoard(root, project), passedTo: undefined };
    else {
      // Whose spells are sid's, from the store read before the board's lock (withBoardLock takes one held past 15 s as
      // abandoned); its unreadable files are said by the listing after the board.
      const before = lockRules(ctx.store.listSessions([]));
      read = boardAndPassedAway(root, project, (lock) => before.holder(lock) === sid, passedSince, problems);
    }
  } catch (error) {
    problems.push(`could not read the board of ${project} ${unread}: ${reasonOf(error)}`);
    return undefined;
  }
  // The store after the board: every lock it read has its session listed, so a card taken just now is not offered as free.
  const rules = lockRules(ctx.store.listSessions(problems));
  const { board } = read;
  const mine = board.columns.flatMap((c) => c.cards.filter((card) => card.lock !== undefined && rules.holder(card.lock) === sid));
  return { board, held: mine.length > 0, mine, passed: read.passedTo !== undefined, holder: rules.holder, free: (columns: readonly ColumnName[]) => freeCards(board, { session: sid, ...rules }, columns) };
}

/**
 * The latest end replaced items its waiter never settled, and its round of Stop hooks, read now from the
 * transcript, refused it. Undecided (no round to read: the prompt already cut it, or there is no
 * transcript) reads as the end having stood, the usual case.
 */
function refusedUnread(sid: string, transcript: string, store: Store, problems: string[]): boolean {
  const ended = store.getSession(sid)?.turnEndedAt;
  if (ended === undefined || !store.openQuestions(sid, problems).some((q) => q.replacedAt !== undefined)) return false;
  try {
    return turnCheck(stopRounds(transcript), ended)?.outcome === "reopened";
  } catch (error) {
    problems.push(`could not read how the checks ended the turn from ${transcript}, so what that end replaced is taken as replaced: ${reasonOf(error)}`);
    return false;
  }
}

// ── Checks at the end of a turn ─────────────────────────────────────────
// Claude Code runs every Stop hook at once and records, in this order: each refusal of the end (a
// `hook_blocking_error` attachment, its reason fed back to Claude), each `systemMessage` a Stop hook
// showed the developer (a `hook_system_message` attachment), then, once all have finished, one
// `stop_hook_summary`. A refused end goes on in the same turn, with `stop_hook_active` at its next Stop.

/** One end of the turn and its Stop hooks: their refusals and what they said to the developer, and when the last of them finished. */
export type StopRound = { refusals: string[]; said: string[]; finishedAt: string };

/** What the session wrote between its tool calls this turn (turnTexts); none when its transcript cannot be read, said in `problems`. */
function readTurnTexts(input: Common, problems: string[]): string[] {
  return textsOf(readTurnBlocks(input, problems));
}

/** The blocks of this turn's entries (turnBlocks); none when its transcript cannot be read, said in `problems`. */
function readTurnBlocks(input: Common, problems: string[]): Fields[] {
  const transcript = transcriptOf(input);
  if (!transcript.endsWith(".jsonl")) return [];
  try {
    return turnBlocks(transcript);
  } catch (error) {
    problems.push(`could not read this turn's entries in ${transcript}, so neither what it wrote between its tool calls, a /compact suggested there, nor whether it changed files was read: ${reasonOf(error)}`);
    return [];
  }
}

/** Whether a sub-agent of the session fired the hook (Claude Code passes the session's own id with it). */
const subAgentId = (input: Common) => (typeof input.raw.agent_id === "string" && input.raw.agent_id !== "" ? input.raw.agent_id : undefined);
const bySubAgent = (input: Common) => subAgentId(input) !== undefined;

/** The session's transcript the hook input names; empty when it names none. */
export const transcriptOf = (input: Common) => optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096)) ?? "";

/**
 * The finished rounds of Stop hooks of the session's current turn, or of the turn that just ended,
 * oldest first, read from the end of its transcript: back to the prompt that started the turn, or
 * the end of the turn before (`turn_duration`, after the turn's own one).
 */
export function stopRounds(transcript: string): StopRound[] {
  if (!transcript.endsWith(".jsonl")) return [];
  const rounds: StopRound[] = [];
  let open: StopRound | undefined;
  let inTurn = false;
  for (const line of readTail(transcript, TRANSCRIPT_TAIL).split("\n").reverse()) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // the first line of the tail is cut, and the last may be half written
    }
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Fields;
    if (e.isSidechain === true || !["user", "assistant", "attachment", "system"].includes(String(e.type))) continue;
    if (e.type === "system" && e.subtype === "turn_duration") {
      if (inTurn) break;
      continue;
    }
    inTurn = true;
    const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
    if (e.type === "system" && e.subtype === "stop_hook_summary" && !Number.isNaN(at)) {
      open = { refusals: [], said: [], finishedAt: new Date(at).toISOString() };
      rounds.unshift(open);
      continue;
    }
    const a = typeof e.attachment === "object" && e.attachment !== null ? (e.attachment as Fields) : undefined;
    if (a?.hookEvent === "Stop" && open) {
      const blocking = typeof a.blockingError === "object" && a.blockingError !== null ? (a.blockingError as Fields).blockingError : undefined;
      // The desk's own refusals (turn-rules.ts) are recorded on the session: no check refused that end.
      if (a.type === "hook_blocking_error" && typeof blocking === "string" && blocking.trim() !== "" && !isDeskRefusal(blocking)) open.refusals.unshift(blocking.trim());
      if (a.type === "hook_system_message" && typeof a.content === "string" && a.content.trim() !== "") open.said.unshift(a.content.trim());
      continue;
    }
    if (e.type === "assistant") open = undefined; // a refusal's round is the summary after it, never an earlier one
    if (e.type !== "user") continue;
    const content = typeof e.message === "object" && e.message !== null ? (e.message as Fields).content : undefined;
    const origin = typeof e.origin === "object" && e.origin !== null ? (e.origin as Fields).kind : undefined;
    if (e.isMeta === true && origin !== "peer") continue;
    const blocks = Array.isArray(content) ? content : [];
    if (typeof content === "string" || !blocks.some((b) => typeof b === "object" && b !== null && (b as Fields).type === "tool_result")) break; // the prompt
  }
  return rounds;
}

/** The first lines of a check's refusal, as the desk keeps it. */
export function checkExcerpt(reason: string): string {
  const lines = reason.trim().split("\n").slice(0, 12).join("\n");
  return bounded(lines, CHECK_REASON_MAX);
}

/** The refusals of the turn's end so far, counted by round, with the latest one; undefined when none refused it. */
function reopenedBy(rounds: StopRound[]): CheckReopened | undefined {
  const refused = rounds.filter((r) => r.refusals.length > 0);
  const last = refused.at(-1);
  return last ? { times: refused.length, reason: checkExcerpt(last.refusals.join("\n\n")), at: last.finishedAt } : undefined;
}

/** A turn's refusals as two readings of them saw them: the larger count, with the later refusal. */
function latestOf(a: CheckReopened | undefined, b: CheckReopened | undefined): CheckReopened | undefined {
  if (!a || !b) return a ?? b;
  const later = b.at > a.at ? b : a;
  return { ...later, times: Math.max(a.times, b.times) };
}

/** The reason kept for a refusal known only from `stop_hook_active`, its rows past the transcript's tail read. */
const REASON_UNSEEN = "A Stop hook refused an earlier end of this turn; its reason is no longer in the part of the transcript read.";

/** The round of Stop hooks of the turn's end that started after `since`: the first to finish after it; undefined while they still run. */
export function endRound(rounds: StopRound[], since: string): StopRound | undefined {
  return rounds.find((r) => r.finishedAt > since);
}

/**
 * How the Stop hooks of the turn's end that started after `since` ended it (endRound); undefined
 * while they still run. `before` is what the session counted of the turn's earlier refusals, which
 * the transcript's tail may have lost. A Stop hook that refused an earlier end of the turn and now
 * lets it end with a message to the developer has given up on it: the check still fails. Letting it
 * end silently reads as passing (a check that gives up without a word cannot be told from one that
 * passed). A turn no Stop hook refused says nothing either way: a check that skips a turn (nothing
 * edited) ends it the same way. Which Stop hook wrote a message is not recorded, so any one's counts.
 */
export function turnCheck(rounds: StopRound[], since: string, before?: CheckReopened): TurnCheck | undefined {
  const round = endRound(rounds, since);
  if (!round) return undefined;
  const earlier = latestOf(reopenedBy(rounds.slice(0, rounds.indexOf(round))), before);
  if (round.refusals.length > 0) return { outcome: "reopened", reopened: { times: (earlier?.times ?? 0) + 1, reason: checkExcerpt(round.refusals.join("\n\n")), at: round.finishedAt } };
  const said = round.said.length > 0 ? checkExcerpt(round.said.join("\n")) : undefined;
  if (!earlier) return compact({ outcome: "unrefused" as const, said });
  return said ? { outcome: "failing", reopened: earlier, said } : { outcome: "passed" };
}


const MESSAGE_MAX = 8000;
const bounded = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/**
 * Notices Claude Code itself submits as prompts (a background task finished, a reminder, a local
 * command's output), not typed by the developer: kept off the conversation, where they would only
 * repeat what the agents and services already show.
 */
export function fromClaudeCode(prompt: string): boolean {
  return /^\s*<(task-notification|system-reminder|local-command-stdout|command-name)[\s>]/.test(prompt);
}

/** A message another session or one of this session's agents sent it: Claude Code hands it over as a prompt. */
export type FromAnother = { from: "peer" | "agent"; text: string; sender?: string; ref?: string };

// Claude Code may write a line before the envelope and a note of its own after it; neither is the message.
const ENVELOPE = /^\s*(?:Another Claude session sent a message:\s*\n)?\s*<(cross-session-message|agent-message)((?:\s+[\w-]+="[^"]*")*)\s*>/;
// A sub-agent's final report comes after one line of Claude Code's, with every line of it indented.
const HANDBACK = /^\[Subagent hand-back\][^\n]*\n/;
const SENDER_MAX = 200;

/**
 * What another session (`cross-session-message`, named by its `from-name`) or an agent of this
 * session (`agent-message`, by its agent id) sent, without Claude Code's envelope; undefined for any
 * other prompt. One without its closing tag is still theirs, never the developer's.
 */
export function fromAnother(prompt: string): FromAnother | undefined {
  const open = ENVELOPE.exec(prompt);
  if (!open) return undefined;
  const tag = open[1] === "agent-message" ? "agent-message" : "cross-session-message";
  const attrs = new Map([...(open[2] ?? "").matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const rest = prompt.slice(open[0].length);
  const close = rest.lastIndexOf(`</${tag}>`);
  const body = (close < 0 ? rest : rest.slice(0, close)).replace(/^\n/, "").trimEnd();
  if (tag === "cross-session-message") return compact({ from: "peer" as const, text: body, sender: bounded(attrs.get("from-name")?.trim() ?? "", SENDER_MAX) || undefined });
  const report = HANDBACK.test(body) ? dedent(body.replace(HANDBACK, "")) : body;
  return compact({ from: "agent" as const, text: report, ref: attrs.get("from") || undefined });
}

/** Lines all indented by Claude Code's two spaces, without them. */
function dedent(body: string): string {
  const lines = body.split("\n");
  return lines.every((l) => l.startsWith("  ") || l.trim() === "") ? lines.map((l) => l.slice(2)).join("\n") : body;
}

/** The name the desk shows for a message's sender: an agent by its record's goal, or its name. */
function senderOf(store: Store, sessionId: string, sent: FromAnother): string | undefined {
  if (sent.from === "peer") return sent.sender;
  const agent = sent.ref ? store.listAgents(sessionId).find((a) => a.ref === sent.ref) : undefined;
  return agent ? bounded(agent.goal ?? agent.name, SENDER_MAX) : undefined;
}

/** Marks that the conversations were read for messages an older adapter took for the developer's. */
export const ENVELOPES_REVISED = ".envelopes-revised";

/**
 * An older adapter recorded what another session or an agent sent as the developer's words, envelope
 * and all: once per store, those messages are given back to their senders.
 */
function reviseEnvelopes(store: Store, problems: string[]): void {
  const marker = path.join(store.paths.home, ENVELOPES_REVISED);
  if (fs.existsSync(marker)) return;
  store.reviseMessages((m) => {
    const sent = m.from === "developer" && m.via === "terminal" ? fromAnother(m.text) : undefined;
    if (!sent) return undefined;
    const { via: _via, ...rest } = m;
    return compact({ ...rest, from: sent.from, sender: senderOf(store, m.sessionId, sent), text: sent.text });
  }, problems);
  fs.writeFileSync(marker, "", { mode: 0o600 });
}

/** Pasted text arrives wrapped in Claude Code's paste markers; on the desk it reads as a quoted block. */
export function readablePrompt(prompt: string): string {
  return prompt.replace(/<pasted_content[^>]*>\n?/g, "\n```\n").replace(/\n?<\/pasted_content[^>]*>/g, "\n```\n").trim();
}

/** A session title from the first prompt: its first line, at most 60 characters. */
function titleFrom(prompt: string): string {
  const first = firstLine(prompt).replace(/\s+/g, " ");
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

/**
 * Adds to the conversation what Claude wrote to the developer during the turn, between its tool
 * calls, so it can be read later on the desk (the turn's last message is recorded on its own).
 * Runs at the end of the turn and, at most every few seconds, after the session's tool calls.
 */
function recordTurnTexts(input: Common, store: Store, texts: readonly string[], last = ""): void {
  const known = new Set(store.listMessages(input.sessionId).slice(-100).map((m) => m.text));
  for (const said of texts) {
    if (known.has(said) || (last !== "" && last.includes(said))) continue;
    store.addMessage({ sessionId: input.sessionId, from: "session", text: said, step: true });
    known.add(said);
  }
}

const TRANSCRIPT_TAIL = 1024 * 1024;

/** The last `bytes` of a transcript; empty when it is not written yet. */
function readTail(transcript: string, bytes: number): string {
  try {
    const fd = fs.openSync(transcript, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, bytes);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      return buffer.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (isCode(error, "ENOENT")) return ""; // a session or agent that has not written its transcript yet
    throw error;
  }
}

/** Whether a transcript ends where the developer interrupted it (Esc, or a stopped workflow). */
export function endsInterrupted(transcript: string): boolean {
  const last = readTail(transcript, 8192).trimEnd().split("\n").at(-1) ?? "";
  let entry: unknown;
  try {
    entry = JSON.parse(last);
  } catch {
    return false; // a last line longer than the tail, or half written: not the short interruption note
  }
  if (typeof entry !== "object" || entry === null || (entry as Fields).type !== "user") return false;
  const message = (entry as Fields).message;
  const content = typeof message === "object" && message !== null ? (message as Fields).content : undefined;
  const said = typeof content === "string" ? [content] : Array.isArray(content) ? content.map((b) => (typeof b === "object" && b !== null ? (b as Fields).text : undefined)) : [];
  return said.some((t) => typeof t === "string" && t.startsWith("[Request interrupted by user"));
}

/**
 * At each turn's start and end, agents no hook will stop are recorded as stopped:
 * - a launch whose Agent call returned without its sub-agent starting (refused, failed, interrupted;
 *   no hook reports most of those): settled from the call's result in the session's transcript
 *   (settleLaunch);
 * - an interrupted sub-agent gets no SubagentStop: one still working whose transcript ends
 *   interrupted;
 * - a record still open with no sub-agent running behind it (`runs`): one that never followed
 *   a sub-agent (an earlier `agent-desk agent` made it) at either end; at the turn's end, when Claude
 *   Code lists what still runs in the background (`running`), also a launch no sub-agent took and a
 *   sub-agent no longer listed, as no other may run once the turn is over; and, at either end, one that runs in
 *   another process that has ended (settleOwnNotRunning). The list also settles the agents of the process the
 *   other sessions that ran in it hold (settleOthersNotRunning).
 * Like every change to which record follows which sub-agent, it ends with one record per sub-agent
 * (pairing), which also mends two records an older adapter left following the same one. A failure
 * here goes to `problems`: what the hook records of the turn itself (its message, its question, its
 * prompt) never waits on its agents, and the next turn's start or end settles them again.
 */
function settleAgents(input: Common, ctx: HookContext, problems: string[], listed?: RunningTasks): void {
  const { store } = ctx;
  const sid = input.sessionId;
  const here = processOf(ctx);
  const running = listed && { ...listed, claimed: teammateGoals(store, sid, here, problems) };
  try {
    pairing(store, sid, () => {
      settleLaunches(input, ctx, problems);
      settleWorkflowFailures(input, ctx, problems);
      for (const agent of store.listAgents(sid)) {
        if (agent.state !== "working" || !agent.ref || agent.ref.startsWith(PENDING)) continue;
        const meta = subagentMeta(input, agent.ref);
        if (meta && endsInterrupted(meta.replace(/\.meta\.json$/, ".jsonl"))) {
          store.updateAgent(sid, agent.name, { state: "done", activity: "Interrupted before it finished" });
        }
      }
      settleOwnNotRunning(store, sid, running, here);
    });
  } catch (error) {
    problems.push(`could not settle the sub-agents of session ${sid} (${reasonOf(error)}); those no hook will stop stay as they are until the next turn starts or ends`);
  }
  if (running !== undefined && here !== undefined) settleOthersNotRunning(store, sid, here, running, problems);
}

/**
 * The session's own open agents no sub-agent may run behind any more, ended as not seen running: those that run in
 * another process that has ended (resumed here after its first process died, as nothing ends them there), and
 * those settleNotRunning ends from the tasks its turn's end lists, in the process `here` it runs in (an agent of
 * another process still running is that process's to list; with `here` unknown, those whose process is unknown).
 * Runs under the session's agents lock (pairing).
 */
function settleOwnNotRunning(store: Store, sessionId: string, running: ProcessTasks | undefined, here: ProcessId | undefined): void {
  const own = store.getSession(sessionId);
  const alive = aliveOnce(isAlive);
  for (const agent of store.listAgents(sessionId)) {
    const ran = agentProcess(agent, own);
    if (!OPEN.has(agent.state) || sameProcess(ran, { process: here }) || alive(ran) !== false) continue;
    store.updateAgent(sessionId, agent.name, { state: "done", activity: NOT_SEEN_RUNNING }, (a) => OPEN.has(a.state) && a.ref === agent.ref);
  }
  settleNotRunning(store, sessionId, running, true, (a) => (here === undefined ? agentProcess(a, own).process?.start === undefined : sameProcess(agentProcess(a, own), { process: here })));
}

/**
 * settleNotRunning on the open agents that run in process `here` (agentProcess) and that the other sessions which ran
 * there hold, from the tasks `sessionId`'s turn's end there lists; each session on its own. Claude Code runs one
 * conversation at a time in a process, and its Stop lists every task of the process: those a conversation it ran
 * before left running (after /clear and an in-process /resume, captured from 2.1.351), an in-process teammate (not a
 * session: its hooks carry the lead's id) as a task of its own. So the list holds for every agent of the process,
 * whichever session holds it and whatever that session's state.
 */
function settleOthersNotRunning(store: Store, sessionId: string, here: ProcessId, running: ProcessTasks, problems: string[]): void {
  let others: Session[];
  try {
    others = processSessions(store, sessionId, here, problems);
  } catch (error) {
    problems.push(`could not find the other sessions that ran in session ${sessionId}'s process to settle their sub-agents from the tasks its turn's end lists (${reasonOf(error)}); those stay as they are until a later turn of the process ends`);
    return;
  }
  for (const other of others) {
    try {
      pairing(store, other.id, () => settleNotRunning(store, other.id, running, false, (a) => sameProcess(agentProcess(a, other), { process: here })));
    } catch (error) {
      problems.push(`could not settle the sub-agents of session ${other.id} from the tasks the end of session ${sessionId}'s turn lists (${reasonOf(error)}); those stay as they are until a later turn of the process ends`);
    }
  }
}

/**
 * Ends, as not seen running, the open agents of `sessionId` that run in the process whose tasks `running` lists
 * (`here`) and that no task of it may be behind (runs), and, when `untracked`, those that follow no sub-agent
 * (`ref` undefined: reported by the session). Runs under the session's agents lock (pairing).
 */
function settleNotRunning(store: Store, sessionId: string, running: ProcessTasks | undefined, untracked: boolean, here: (a: Agent) => boolean): void {
  const agents = store.listAgents(sessionId);
  for (const agent of agents) {
    if (!OPEN.has(agent.state) || (agent.ref === undefined ? !untracked : running === undefined || !here(agent) || runs(agent, agents, running))) continue;
    store.updateAgent(sessionId, agent.name, { state: "done", activity: NOT_SEEN_RUNNING }, (a) => OPEN.has(a.state) && a.ref === agent.ref);
  }
}

/**
 * The goals of the teammates' records that run in process `here` (unknown: all of the session's own), held by
 * `sessionId` or by the other sessions that ran there: the process lists every teammate of it, whichever session
 * holds its record. A record that cannot be read claims none, so the listed teammates keep more records open.
 */
function teammateGoals(store: Store, sessionId: string, here: ProcessId | undefined, problems: string[]): Set<string> {
  const own = store.getSession(sessionId);
  let sessions = own ? [own] : [];
  if (here !== undefined) {
    try {
      sessions = [...sessions, ...processSessions(store, sessionId, here, problems)];
    } catch (error) {
      problems.push(`could not find the other sessions that ran in session ${sessionId}'s process to tell which listed teammates their records follow (${reasonOf(error)}); a listed teammate keeps open the teammates' records without its goal until a later turn ends`);
    }
  }
  const ranHere = (a: Agent, s: Session) => here === undefined || sameProcess(agentProcess(a, s), { process: here });
  return new Set(sessions.flatMap((s) => store.listAgents(s.id, problems).flatMap((a) => (isTeammate(a) && a.goal !== undefined && ranHere(a, s) ? [a.goal] : []))));
}

/**
 * A workflow's agent that dies (an API error after its retries) makes no further call and gets no
 * SubagentStop; its run's journal (`journal.jsonl` beside its notes) marks it `failed`. Its record
 * then ends failed, named after its label. Runs under the session's agents lock (pairing).
 */
function settleWorkflowFailures(input: Common, ctx: HookContext, problems: string[]): void {
  const open = ctx.store.listAgents(input.sessionId).filter((a) => OPEN.has(a.state) && a.launch === undefined && a.ref !== undefined && !a.ref.startsWith(PENDING));
  if (open.length === 0) return;
  const journals = workflowRuns(input).map((run) => ({ run, journal: readWorkflowJournal(path.join(run, "journal.jsonl")) }));
  for (const agent of open) {
    const ref = agent.ref ?? "";
    const found = journals.find((j) => j.journal.failed.has(ref));
    if (!found) continue;
    settleName(input, ctx, ref, launchNotes(path.join(found.run, `agent-${ref}.meta.json`), problems).description ?? found.journal.labels.get(ref));
    updateByRef(ctx.store, input.sessionId, ref, (a) => (OPEN.has(a.state) ? { state: "failed", activity: FAILED_IN_WORKFLOW, activityIsCall: undefined, waitsForJob: undefined } : undefined));
  }
}

type WorkflowJournal = { failed: Set<string>; labels: Map<string, string> };

/** The agents a workflow run's journal marks failed, and the label each agent started with. */
export function readWorkflowJournal(file: string): WorkflowJournal {
  const journal: WorkflowJournal = { failed: new Set(), labels: new Map() };
  for (const line of readTail(file, TRANSCRIPT_TAIL).split("\n")) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a tail's first line is cut, and the last may be half written
    }
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Fields;
    if (typeof e.agentId !== "string" || !/^[\w-]{1,200}$/.test(e.agentId)) continue;
    if (e.type === "failed") journal.failed.add(e.agentId);
    if (e.type === "started" && typeof e.label === "string" && e.label.trim() !== "") journal.labels.set(e.agentId, bounded(e.label.trim(), 2000));
  }
  return journal;
}

/** States of an agent that may still be at work. */
const OPEN: ReadonlySet<Agent["state"]> = new Set(["working", "waiting", "blocked", "idle"]);
const NOT_SEEN_RUNNING = "Not seen running";
const STOPPED_BY_SESSION = "Stopped by the session";
const HANDED_BACK = "Handed back its result";
const FAILED_IN_WORKFLOW = "Failed in its workflow, with no result";

/** What Claude Code lists as still running in the background when a turn ends (Stop's `background_tasks`). */
type RunningTasks = { agents: Map<string, string>; teammates: string[]; workflows: boolean };

/** RunningTasks, with the goals the teammates' records of every session that ran in the listing process hold (teammateGoals). */
type ProcessTasks = RunningTasks & { readonly claimed: ReadonlySet<string> };

/**
 * An in-process teammate's agent id: "a", its name, "-", 16 hex digits (a sub-agent's is "a" and 17 hex digits);
 * Stop lists it as a "teammate" task of another id, with its Agent call's description (captured from 2.1.351).
 */
const TEAMMATE_ID = /^a[\w-]+-[0-9a-f]{16}$/;

/** A teammate's record: as the return of the call that launched it says, or, with no return seen, of a teammate's id. */
const isTeammate = (a: Agent): boolean => a.teammate ?? (a.ref !== undefined && TEAMMATE_ID.test(a.ref));

/**
 * The sub-agents (id to description), the teammates (their descriptions) and whether a workflow runs, from Stop's
 * `background_tasks`; undefined when it has none.
 */
function runningTasks(value: unknown): RunningTasks | undefined {
  if (value === undefined || value === null) return undefined;
  const tasks = list(value, "hook input.background_tasks", (v, w) => fields(v, w), 10_000);
  const agents = new Map<string, string>();
  const teammates: string[] = [];
  let workflows = false;
  for (const [i, t] of tasks.entries()) {
    const where = `hook input.background_tasks[${i}]`;
    const type = text(t.type ?? "", `${where}.type`, 100);
    if (type === "workflow") workflows = true;
    if (type !== "subagent" && type !== "teammate") continue;
    // Whatever its status, a listed sub-agent or teammate counts as running.
    const description = text(t.description ?? "", `${where}.description`, 10_000).trim();
    if (type === "teammate") {
      teammates.push(description);
      continue;
    }
    const agentId = text(t.id ?? "", `${where}.id`, 200);
    if (!AGENT_ID.test(agentId)) throw new InputError(`${where}.id: expected letters, digits, _ or -, got ${JSON.stringify(agentId)}`);
    agents.set(agentId, description);
  }
  return { agents, teammates, workflows };
}

/**
 * Whether a sub-agent may run behind the record: its own is listed; or it awaits its start and a
 * listed sub-agent of its description no record follows yet will take it; or it was not launched
 * with the Agent tool (a workflow's, which Claude Code lists only as its workflow) while a workflow
 * runs; or it is a teammate still open and a listed teammate is or may be it (of its goal, or of a goal no
 * teammate's record of the process has); or the sub-agent that launched it runs, as it then waits for it in the
 * foreground.
 */
function runs(agent: Agent, agents: Agent[], running: ProcessTasks, seen = new Set<string>()): boolean {
  const ref = agent.ref;
  if (ref === undefined || seen.has(ref)) return false;
  seen.add(ref);
  if (ref.startsWith(PENDING)) {
    return [...running.agents].some(([id, description]) => description === agent.goal && !agents.some((a) => a.ref === id));
  }
  if (running.agents.has(ref) || (agent.launch === undefined && running.workflows)) return true;
  if (OPEN.has(agent.state) && isTeammate(agent) && running.teammates.some((d) => d === agent.goal || !running.claimed.has(d))) return true;
  const by = agent.launchedBy;
  if (by === undefined) return false;
  if (running.agents.has(by)) return true;
  const parent = agents.find((a) => a.ref === by);
  return parent !== undefined && runs(parent, agents, running, seen);
}

/**
 * The texts Claude wrote in the session's current turn, oldest first: its assistant entries after
 * the prompt that started it, read from the end of the transcript (sub-agents' left out). What Claude
 * Code adds within a turn (a skill's instructions, an image read) is passed over; a message from
 * another session starts a turn like a prompt, and so does any entry after the previous turn's end.
 */
export function turnTexts(transcript: string): string[] {
  return textsOf(turnBlocks(transcript));
}

/** The texts among a turn's blocks (turnBlocks), trimmed, empty ones left out. */
const textsOf = (blocks: readonly Fields[]): string[] => blocks.flatMap((b) => (b.type === "text" && typeof b.text === "string" && b.text.trim() !== "" ? [b.text.trim()] : []));

/** Tools that change files in the session's checkout; a Bash call does when it commits. */
const FILE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
/** git's options before its subcommand that take the next word as their value (`git -C dir commit`). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);

/** Whether a shell command line runs `git commit` as one of its simple commands: not `commit-tree`, not `log --grep commit`, not a text naming it. */
function commits(command: string): boolean {
  return simpleCommands(command).some(({ program, argv }) => {
    if (program !== "git") return false;
    let i = 1;
    while (argv[i]?.startsWith("-")) i += GIT_VALUE_OPTIONS.has(argv[i] ?? "") ? 2 : 1;
    return argv[i] === "commit";
  });
}

/**
 * Whether a turn's blocks (turnBlocks) hold a call of the session's own that changed files or committed; a Bash
 * command too long or nested to be read counts as not committing, said in `problems` (the reminder is best-effort).
 */
export function changedFiles(blocks: readonly Fields[], problems: string[]): boolean {
  return blocks.some((b) => {
    if (b.type !== "tool_use" || typeof b.name !== "string") return false;
    if (FILE_TOOLS.has(b.name)) return true;
    const input = typeof b.input === "object" && b.input !== null ? (b.input as Fields) : {};
    if (b.name !== "Bash" || typeof input.command !== "string") return false;
    try {
      return commits(input.command);
    } catch (error) {
      if (!(error instanceof UnreadableCommandLine)) throw error;
      problems.push(`could not read this turn's Bash call ${typeof b.id === "string" ? b.id : "(no id)"} to tell whether it committed, so it is not counted as a change and no card is asked for it: ${error.message}`);
      return false;
    }
  });
}

/** The content blocks of Claude's entries in the session's current turn, oldest first, read as turnTexts reads them. */
function turnBlocks(transcript: string): Fields[] {
  const tail = readTail(transcript, TRANSCRIPT_TAIL);
  const out: Fields[] = [];
  for (const line of tail.split("\n").reverse()) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // the first line of the tail is cut, and the last may be half written
    }
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Fields;
    if (e.isSidechain === true) continue;
    if (e.type === "system" && e.subtype === "turn_duration") break; // the previous turn ended here
    const content = typeof e.message === "object" && e.message !== null ? (e.message as Fields).content : undefined;
    const blocks = Array.isArray(content) ? content.filter((b): b is Fields => typeof b === "object" && b !== null) : [];
    if (e.type === "user") {
      const origin = typeof e.origin === "object" && e.origin !== null ? (e.origin as Fields).kind : undefined;
      if (e.isMeta === true && origin !== "peer") continue;
      if (typeof content === "string" || !blocks.some((b) => b.type === "tool_result")) break; // a prompt: the turn starts after it
      continue;
    }
    if (e.type !== "assistant") continue;
    out.unshift(...blocks);
  }
  return out;
}

/** What a tool call says about the session or sub-agent that made it. */
function recordActivity(input: Common, ctx: HookContext, problems: string[]): void {
  const what = describeTool(input.raw.tool_name, input.raw.tool_input, workDir(input, ctx));
  const agentId = subAgentId(input) ?? "";
  const at = new Date().toISOString();
  // Failed calls are kept only while they come in a row: any successful call ends the streak, so a
  // test failing while it is fixed, or a search that finds nothing, does not read as stuck.
  const fails = input.event === "PostToolUseFailure";
  // A workflow's agent returns its result through this tool: the end of its work, not a call to show.
  const handsBack = input.raw.tool_name === "StructuredOutput" && !fails;
  const call = {
    activity: handsBack ? HANDED_BACK : bounded(what, 200),
    activityIsCall: handsBack ? undefined : true,
    activityAt: at,
    failedWhat: fails ? bounded(what, 200) : undefined,
    waitsForJob: (!fails && waitsOnJob(input.raw.tool_name, input.raw.tool_input)) || undefined,
  };
  const streak = (before: string[] | undefined) => (fails ? [...(before ?? []), at].slice(-FAILURES_KEPT) : undefined);
  if (agentId === "") {
    ctx.store.updateSession(input.sessionId, (s) => {
      if (s.state === "ended") return s;
      const { failedAt, failedWhat: _what, waitsForJob: _waits, ...rest } = s;
      return compact({ ...rest, ...call, failedAt: streak(failedAt) });
    });
    syncFailingMarker(ctx.store, fails, problems);
    const transcript = transcriptOf(input);
    if (transcript.endsWith(".jsonl")) recordTurnTexts(input, ctx.store, turnTexts(transcript));
    return;
  }
  const meta = subagentMeta(input, agentId);
  const label = launchNotes(meta, problems).description;
  settleLabel(input, ctx, agentId, label);
  const worktree = agentWorktree(input, ctx);
  // A workflow's agent whose notes were not written when it started gets its label now.
  const record = (usage: AgentFields) =>
    updateByRef(ctx.store, input.sessionId, agentId, (agent) =>
      agent.state === "working" ? { ...compact({ goal: agent.goal ? undefined : label, worktree }), ...worktreeBranch(agent, worktree), ...call, failedAt: streak(agent.failedAt), ...usage } : undefined,
    );
  if (meta) withAgentUsage(input, ctx, agentId, meta.replace(/\.meta\.json$/, ".jsonl"), problems, record);
  else record({});
  syncFailingMarker(ctx.store, fails, problems);
}

const USAGE_KEPT = "its tokens and cost stay as last counted";

/**
 * Hands `record` the tokens and cost of sub-agent `agentId` so far, summed from its transcript:
 * each hook reads only what was written since the last one (usage.ts), from where its note on the
 * session says; empty before its transcript has a line. `record` runs under the note's lock, so
 * two hooks of one agent write their tallies in the order they read them, never an older one last.
 * A transcript that cannot be read hands it nothing: the tokens and cost last counted stay, both up
 * to the same line, from where a later hook goes on; the reason goes to `problems`.
 */
function withAgentUsage(input: Common, ctx: HookContext, agentId: string, transcript: string, problems: string[], record: (usage: AgentFields) => void): void {
  const key = `usage-${agentId}`;
  if (!ID_PATTERN.test(key)) {
    problems.push(`sub-agent ${agentId}: an id too long to note how far its transcript was read, so its tokens and cost are not recorded`);
    record({});
    return;
  }
  ctx.store.updateNote(input.sessionId, key, (noted) => {
    let before: Tally | undefined;
    try {
      before = noted === undefined ? undefined : readTally(noted, `the note ${key} of session ${input.sessionId}`);
    } catch (error) {
      problems.push(`${reasonOf(error)}; counting again from the start of ${transcript}`);
    }
    let tally: Tally | undefined;
    try {
      tally = tallyTranscript(transcript, before, problems);
    } catch (error) {
      // What the hook records of the agent (its stop, its call) must not wait on its cost.
      problems.push(`could not read the transcript ${transcript} of sub-agent ${agentId} to count its tokens and cost (${reasonOf(error)}); ${USAGE_KEPT}`);
      record({});
      return undefined;
    }
    record(tally ? { tokens: tally.tokens, costUsd: tally.unpriced ? undefined : Math.round(tally.costUsd * 1e6) / 1e6 } : {});
    return tally === before ? undefined : tally;
  });
}

/**
 * The linked worktree of the session's project a sub-agent's call worked in: the one its `cwd` lies
 * in, else, for an agent working from outside one (a workflow's reviewer reaching into an
 * implementer's worktree), the one holding the folder its call names (callTarget).
 */
function agentWorktree(input: Common, ctx: HookContext): string | undefined {
  const project = locateProject(workDir(input, ctx)).dir;
  const target = callTarget(input.raw.tool_input, input.cwd, ctx.env.HOME);
  return worktreeHolding(input.cwd, project) ?? (target === undefined ? undefined : worktreeHolding(target, project));
}

/** The root of the linked worktree of `project` that holds `dir` (maybe a subfolder of it, or not made yet), if one does. */
function worktreeHolding(dir: string, project: string): string | undefined {
  const there = locateProject(dir);
  if (there.worktree === undefined) return undefined;
  // A subfolder of a worktree maps to the same subfolder of the main checkout: both climb back to their roots.
  const up = path.relative(there.dir, project);
  return up === "" || /^\.\.(?:\/\.\.)*$/.test(up) ? path.resolve(there.worktree, up) : undefined;
}

const LEADING_CD = /^\s*cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s;&|$`"'\\]+))\s*(?:&&|;|$)/;

/**
 * The folder a tool call names to work in: the folder of the file it reads or writes, the folder it
 * searches, or the folder a command's leading `cd` enters (literal paths only, `~` for the home).
 */
export function callTarget(toolInput: unknown, cwd: string, home: string | undefined): string | undefined {
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  const f = toolInput as Fields;
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  const file = str(f.file_path) ?? str(f.notebook_path);
  const cd = LEADING_CD.exec(str(f.command) ?? "");
  const dir = file !== undefined ? path.dirname(file) : (str(f.path) ?? (cd ? (cd[1] ?? cd[2] ?? cd[3]) : undefined));
  if (dir === undefined) return undefined;
  if (dir === "~" || dir.startsWith("~/")) return home ? path.join(home, dir.slice(1)) : undefined;
  return path.resolve(cwd, dir);
}

/**
 * The branch checked out in the worktree an agent's call ran in, read from git's files at each call so
 * it follows a branch switched there, and kept once the worktree is gone; a branch the session
 * reported (`agent-desk agent --branch`) is left as it is.
 */
function worktreeBranch(agent: Agent, worktree: string | undefined): AgentFields {
  if (worktree === undefined || (agent.branch !== undefined && agent.branchFromWorktree !== true)) return {};
  const branch = checkedOutBranch(worktree);
  return branch === undefined || branch === agent.branch ? {} : { branch, branchFromWorktree: true };
}

/**
 * A page the call opened in the developer's browser goes on the desk by itself (pages.ts); what the
 * session must know of it goes out as context, which Claude reads at its next turn (the hook is async).
 */
function publishPages(input: Common, ctx: HookContext, problems: string[]): HookOutput {
  const command = fields(input.raw.tool_input ?? {}, "hook input.tool_input").command;
  if (command === undefined) return { code: 0 };
  const told = publishOpenedPages(ctx.store, input.sessionId, text(command, "hook input.tool_input.command", 1_000_000), input.cwd, ctx.env.HOME, problems);
  return told.length === 0 ? { code: 0 } : { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: told.join("\n\n") } }) };
}

/** Tools that wait on work running apart from the call: a monitor, a background task's output, a wake-up. */
const JOB_TOOLS = new Set(["Monitor", "TaskOutput", "BashOutput", "ScheduleWakeup"]);
/** A shell command that waits: `sleep 60 && tail run.log`, `until …; do sleep 5; done`, `wait`. */
const WAIT_COMMAND = /(?:^|[;&|(]\s*|\bdo\s+)(?:sleep\s+\d|wait\b)/;

/** Whether a call started work that runs on after it (in the background), or waited for such work. */
function waitsOnJob(tool: unknown, input: unknown): boolean {
  if (typeof tool !== "string") return false;
  if (JOB_TOOLS.has(tool)) return true;
  if (typeof input !== "object" || input === null) return false;
  const f = input as Fields;
  if (f.run_in_background === true) return true; // Bash, Agent and Task take it
  return tool === "Bash" && typeof f.command === "string" && WAIT_COMMAND.test(f.command.trim());
}

/**
 * hooks.json runs this adapter after every tool call while this marker exists, instead of sampling
 * them every few seconds: the successful call that ends a streak of failures must not be missed.
 */
export const FAILING_MARKER = ".failing";

function syncFailingMarker(store: Store, failed: boolean, problems: string[]): void {
  const marker = path.join(store.paths.home, FAILING_MARKER);
  if (!failed && !fs.existsSync(marker)) return;
  // Under a lock, so a call that ends one streak cannot remove the marker a failure elsewhere just needed.
  withLock(marker, () => {
    if (failed || streakOpen(store, problems)) fs.writeFileSync(marker, "", { mode: 0o600 });
    else fs.rmSync(marker, { force: true });
  });
}

/** Whether a session at work, or a working agent of a live session, has failed calls in a row. */
function streakOpen(store: Store, problems: string[]): boolean {
  return store
    .listSessions(problems)
    .filter((s) => s.state !== "ended")
    .some((s) => (s.state === "working" && (s.failedAt?.length ?? 0) > 0) || store.listAgents(s.id, problems).some((a) => a.state === "working" && (a.failedAt?.length ?? 0) > 0));
}


/**
 * hooks.json runs this adapter after a tool call only while this marker exists, so the many tool
 * calls made while no permission prompt is open do not start a process each.
 */
export const PERMISSION_MARKER = ".permission-open";

function syncPermissionMarker(store: Store, problems: string[]): void {
  const marker = path.join(store.paths.home, PERMISSION_MARKER);
  // Under a lock, so one session's check cannot remove the marker another session just needed.
  withLock(marker, () => {
    if (store.openQuestions(undefined, problems).some((q) => q.kind === "permission" || q.dialog)) fs.writeFileSync(marker, "", { mode: 0o600 });
    else fs.rmSync(marker, { force: true });
  });
}

/** "Bash: npm test", "Edit: src/app.ts" (paths shown relative to the project). */
function describeTool(tool: unknown, input: unknown, projectDir?: string): string {
  const name = typeof tool === "string" && tool !== "" ? tool : "?";
  if (typeof input !== "object" || input === null) return name;
  const f = input as Fields;
  const found = [f.command, f.file_path, f.url, f.pattern, f.description].find((v) => typeof v === "string" && v !== "");
  if (found === undefined) return name;
  let detail = String(found);
  if (projectDir && detail.startsWith(`${projectDir}/`)) detail = detail.slice(projectDir.length + 1);
  return `${name}: ${detail.slice(0, 2000)}`;
}

// ── Sub-agents ──────────────────────────────────────────────────────────
// SubagentStart's input does not name the Agent tool call that launched it, and Claude Code writes its
// notes on the sub-agent (label and Agent call) only after that hook. An agent is named after the
// description given to the Agent tool; SubagentStart pairs with the oldest unpaired launch of its type,
// and the agent's first tool call or its stop corrects the pairing and the name from the notes
// (settleLabel). Once the Agent call returns, its result names its sub-agent and settles the pairing
// for good, or settles a launch that never started (settleLaunch). A background call returns as its
// sub-agent starts, so those hooks run at once: every change to which record follows which sub-agent
// is made under the session's agents lock (pairing).

const PENDING = "tool:";

/**
 * Runs `fn`, which may change which record follows which sub-agent, under the session's agents lock,
 * and leaves one record per sub-agent: a start then either finds the record that already follows its
 * sub-agent, claims a launch, or makes a record, never two of those at once.
 */
function pairing<T>(store: Store, sessionId: string, fn: () => T): T {
  return store.withAgentsLocked(sessionId, () => {
    const out = fn();
    oneRecordPerAgent(store, sessionId);
    return out;
  });
}

/**
 * Records that follow the same sub-agent become one: the record of its launch, else one named after
 * its label rather than its type, else the oldest, takes in those that have no launch. Two launches'
 * records holding one sub-agent are left to the pairing, which tells them apart (settlePairing,
 * settleLaunches).
 */
function oneRecordPerAgent(store: Store, sessionId: string): void {
  const byRef = new Map<string, Agent[]>();
  for (const agent of store.listAgents(sessionId)) {
    if (agent.ref === undefined || agent.ref.startsWith(PENDING)) continue;
    byRef.set(agent.ref, [...(byRef.get(agent.ref) ?? []), agent]);
  }
  for (const records of byRef.values()) {
    if (records.length < 2) continue;
    const keeper = records.find((a) => a.launch !== undefined) ?? records.find((a) => !namedFromType(a)) ?? records[0];
    for (const other of records) {
      // Undefined only when it is gone already: nothing is left to merge.
      if (keeper && other !== keeper && other.launch === undefined) store.mergeAgent(sessionId, other.name, keeper.name);
    }
  }
}

function launchAgent(input: Common, ctx: HookContext): void {
  const toolInput = fields(input.raw.tool_input ?? {}, "hook input.tool_input");
  const description = text(toolInput.description ?? "", "tool_input.description", 2000).trim() || "agent";
  const type = text(toolInput.subagent_type ?? "general-purpose", "tool_input.subagent_type", 200);
  const prompt = text(toolInput.prompt ?? "", "tool_input.prompt", 10_000_000);
  const toolUseId = text(input.raw.tool_use_id ?? "", "hook input.tool_use_id", 200);
  const by = text(input.raw.agent_id ?? "", "hook input.agent_id", 200);
  ctx.store.addAgent(input.sessionId, slug(description), compact({
    type,
    ref: `${PENDING}${toolUseId}`,
    launch: toolUseId || undefined,
    launchedBy: by || undefined,
    process: processOf(ctx),
    goal: description,
    summary: plainSummary(prompt, description),
    state: "working" as const,
  }));
  // The whole brief, for whoever takes the card over if the agent is cut off (the card's brief).
  if (toolUseId !== "" && prompt.trim() !== "") ctx.store.keepAgentBrief(input.sessionId, toolUseId, prompt);
}

const ROLE = /^(?:you are|you're|act as|eres|actúa como|actua como)\b/i;

/**
 * The prompt's opening sentence, when it reads as a plain summary of the task: a sentence of its own
 * line of 4 words or more and at most 160 characters, no code, path, link, markup or label, no role
 * ("You are…"), not the description again. Otherwise none: a wrong summary is worse than none.
 */
export function plainSummary(prompt: string, description: string): string | undefined {
  const line = firstLine(prompt.trim().split(/\n\s*\n/)[0] ?? "");
  if (/^(?:[#>*+|-]|\d+[.)]|```)/.test(line)) return undefined;
  const end = /[.!?](?=\s|$)/.exec(line);
  const sentence = end ? line.slice(0, end.index + 1) : line;
  const plain = !/[`<>{}[\]|\\$:@]|:\/\/|~\/|\S\/\S/.test(sentence) && !ROLE.test(sentence);
  const sized = sentence.length >= 20 && sentence.length <= 160 && sentence.split(/\s+/).length >= 4;
  return plain && sized && !sameWords(sentence, description) ? sentence : undefined;
}

/**
 * A message the session sends one of its sub-agents (SendMessage, to its id) resumes it, or redirects
 * it while it runs: the same record works again, on what the message is about, until its stop.
 * Recorded before the message goes, so the stop of a resumed agent always comes after it.
 */
function messageAgent(input: Common, ctx: HookContext, problems: string[]): void {
  const toolInput = fields(input.raw.tool_input ?? {}, "hook input.tool_input");
  const to = text(toolInput.to ?? "", "tool_input.to", 300).trim();
  const holder = AGENT_ID.test(to) ? agentHolder(ctx.store, input.sessionId, to, processOf(ctx), problems) : undefined;
  if (holder === undefined) return;
  const about = text(toolInput.summary ?? "", "tool_input.summary", 200).trim() || firstLine(text(toolInput.message ?? "", "tool_input.message", 10_000_000));
  const at = new Date().toISOString();
  updateByRef(ctx.store, holder, to, () => ({
    state: "working",
    activity: about ? bounded(about, 200) : "Message from the session",
    activityAt: at,
    resumedAt: at,
    failedAt: undefined,
    failedWhat: undefined,
    waitsForJob: undefined,
  }));
}

/** The session stopped one of its sub-agents (TaskStop of its id): its record ends, whatever it was doing. */
function stoppedBySession(input: Common, ctx: HookContext, problems: string[]): void {
  const response = input.raw.tool_response;
  const r = typeof response === "object" && response !== null && !Array.isArray(response) ? (response as Fields) : {};
  const type = optional(r.task_type, "hook input.tool_response.task_type", (v, w) => text(v, w, 100));
  if (type !== undefined && type !== "local_agent") return;
  const toolInput = fields(input.raw.tool_input ?? {}, "hook input.tool_input");
  const stopped = optional(r.task_id, "hook input.tool_response.task_id", (v, w) => text(v, w, 200)) ?? text(toolInput.task_id ?? toolInput.shell_id ?? "", "tool_input.task_id", 200);
  const holder = AGENT_ID.test(stopped) ? agentHolder(ctx.store, input.sessionId, stopped, processOf(ctx), problems) : undefined;
  if (holder === undefined) return;
  updateByRef(ctx.store, holder, stopped, (agent) => (OPEN.has(agent.state) ? { state: "done", activity: STOPPED_BY_SESSION, activityIsCall: undefined, waitsForJob: undefined } : undefined));
}

/** The Agent call that launched the record's agent; a record from an older adapter names it only while unpaired. */
const launchOf = (a: Agent) => a.launch ?? (a.ref?.startsWith(PENDING) ? a.ref.slice(PENDING.length) || undefined : undefined);

/** A launch no sub-agent start has been paired with yet, and that has not been settled. */
const awaitsStart = (a: Agent) => a.state === "working" && a.ref?.startsWith(PENDING) === true;

/**
 * Pairs a start with the oldest launch of its type that awaits one. Each claim is compared under the
 * record's lock, so two starts of the same type running at once take two different launches.
 */
function claimLaunch(store: Store, sessionId: string, type: string, agentId: string): boolean {
  for (let tries = 0; tries < 3; tries++) {
    const waiting = store.listAgents(sessionId).filter((a) => awaitsStart(a) && (a.type === type || type === ""));
    if (waiting.length === 0) return false;
    for (const launch of waiting) {
      if (store.updateAgent(sessionId, launch.name, claimed(launch, agentId), (a) => awaitsStart(a) && a.ref === launch.ref)) return true;
    }
  }
  throw new Error(`sub-agent ${agentId} of session ${sessionId}: the launches it could pair with were taken or renamed meanwhile, three times; run the hook again`);
}

/** A launch record now following sub-agent `agentId`; one from an older adapter keeps its launch's id from its ref. */
const claimed = (launch: Agent, agentId: string): AgentFields => compact({ ref: agentId, state: "working" as const, launch: launchOf(launch) });

/**
 * Two launch records trade the sub-agents paired with them: id, state and activity. A record left
 * with none awaits its own launch's start again.
 */
function trade(store: Store, sessionId: string, a: Agent, b: Agent): void {
  const given = (from: Agent, to: Agent) =>
    compact({ ref: from.ref?.startsWith(PENDING) && to.launch !== undefined ? `${PENDING}${to.launch}` : from.ref, state: from.state, activity: from.activity, activityIsCall: from.activityIsCall });
  store.updateAgent(sessionId, b.name, given(a, b));
  store.updateAgent(sessionId, a.name, given(b, a));
}

/** What an Agent call returned: its sub-agent and how it ran, or the error it failed with. */
export type LaunchOutcome = { agentId?: string; status?: string; error?: string; interrupted?: boolean };

const AGENT_ID = /^[\w-]{1,200}$/;

/** The Agent call of a launch returned (PostToolUse, PostToolUseFailure): its outcome settles the launch. */
function launchReturned(input: Common, ctx: HookContext): void {
  const launchId = text(input.raw.tool_use_id ?? "", "hook input.tool_use_id", 200);
  if (launchId === "") return;
  let outcome: LaunchOutcome;
  if (input.event === "PostToolUseFailure") {
    const error = firstLine(text(input.raw.error ?? "", "hook input.error", 1_000_000));
    const interrupted = optional(input.raw.is_interrupt, "hook input.is_interrupt", bool) === true || interruption(error);
    outcome = { error, interrupted };
  } else {
    outcome = agentResult(fields(input.raw.tool_response ?? {}, "hook input.tool_response"), "hook input.tool_response");
  }
  pairing(ctx.store, input.sessionId, () => settleLaunch(ctx.store, input.sessionId, launchId, outcome));
}

/** The status of an Agent call's result that made its agent a teammate (captured from 2.1.351, teammate mode in-process). */
const TEAMMATE_SPAWNED = "teammate_spawned";

/** The sub-agent and status an Agent call's result names (`agentId`; `status`: "completed", "async_launched", "teammate_spawned"). */
function agentResult(response: Fields, where: string): LaunchOutcome {
  const agentId = optional(response.agentId, `${where}.agentId`, (v, w) => text(v, w, 200));
  if (agentId !== undefined && !AGENT_ID.test(agentId)) throw new InputError(`${where}.agentId: expected letters, digits, _ or -, got ${JSON.stringify(agentId)}`);
  return compact({ agentId, status: optional(response.status, `${where}.status`, (v, w) => text(v, w, 100)) });
}

const interruption = (said: string) => said.startsWith("[Request interrupted by user");

/**
 * Settles the launch of Agent call `launchId` from what the call returned:
 * - it names its sub-agent: that sub-agent is paired with this launch (pairLaunch); a foreground call
 *   that completed leaves it done, a background one (`async_launched`) working, as its start may
 *   still come;
 * - it failed, was refused or was interrupted before its sub-agent started: failed, or done when
 *   interrupted, with the reason as its activity;
 * - it completed without naming one, and no start was seen: done.
 * Called under the session's agents lock (pairing).
 */
function settleLaunch(store: Store, sessionId: string, launchId: string, outcome: LaunchOutcome): void {
  const agentId = outcome.agentId;
  if (agentId !== undefined) {
    const paired = pairLaunch(store, sessionId, launchId, agentId);
    if (paired && outcome.status === "completed") store.updateAgent(sessionId, paired.name, { state: "done" }, (a) => a.ref === agentId && a.state === "working");
    if (paired) store.updateAgent(sessionId, paired.name, { teammate: outcome.status === TEAMMATE_SPAWNED }, (a) => a.ref === agentId);
    return;
  }
  const launch = store.listAgents(sessionId).find((a) => launchOf(a) === launchId);
  if (!launch || !awaitsStart(launch)) return;
  const change: AgentFields | undefined =
    outcome.error !== undefined
      ? outcome.interrupted
        ? { state: "done", activity: "Interrupted before it started" }
        : { state: "failed", activity: bounded(`Did not start: ${outcome.error || "its Agent call failed"}`, 200) }
      : outcome.status === "completed"
        ? { state: "done", activity: "Finished; its start was not seen" }
        : undefined;
  if (change) store.updateAgent(sessionId, launch.name, change, (a) => awaitsStart(a) && a.ref === launch.ref);
}

/**
 * Makes the record of launch `launchId` the one that follows sub-agent `agentId`: it trades with the
 * launch record a start paired that sub-agent with, or claims it; a sub-agent it held by mistake goes
 * to another launch of its type still awaiting a start. A record made for a start no launch awaited
 * (no `launch`) is no launch to trade with: the launch record takes over its sub-agent as that record
 * saw it run, and takes it in (pairing). Returns the launch record.
 */
function pairLaunch(store: Store, sessionId: string, launchId: string, agentId: string): Agent | undefined {
  const agents = store.listAgents(sessionId);
  const launch = agents.find((a) => launchOf(a) === launchId);
  if (!launch || launch.ref === agentId) return launch;
  const holder = agents.find((a) => a.ref === agentId);
  if (holder?.launch !== undefined) {
    trade(store, sessionId, holder, launch);
  } else {
    if (!launch.ref?.startsWith(PENDING)) {
      const other = agents.find((a) => a.name !== launch.name && awaitsStart(a) && a.type === launch.type);
      if (!other) return launch;
      trade(store, sessionId, launch, other);
    }
    store.updateAgent(sessionId, launch.name, { ...claimed(launch, agentId), ...(holder ? runningOf(holder) : {}) }, (a) => a.ref?.startsWith(PENDING) === true);
  }
  return store.listAgents(sessionId).find((a) => launchOf(a) === launchId);
}

/** What a record saw of its sub-agent running, all of it, so fields it lacks are cleared where it is copied to. */
const runningOf = (a: Agent): AgentFields => ({
  state: a.state,
  activity: a.activity,
  activityIsCall: a.activityIsCall,
  activityAt: a.activityAt,
  failedAt: a.failedAt,
  failedWhat: a.failedWhat,
  waitsForJob: a.waitsForJob,
  tokens: a.tokens,
  costUsd: a.costUsd,
});

/**
 * At a turn's start or end, launches are settled from their Agent calls' results, when the
 * transcript has them: one still awaiting its start, and one a start may have paired by mistake.
 */
function settleLaunches(input: Common, ctx: HookContext, problems: string[]): void {
  const agents = ctx.store.listAgents(input.sessionId);
  if (!agents.some(awaitsStart)) return;
  const transcript = optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096));
  if (!transcript?.endsWith(".jsonl")) return;
  const launches = new Map(agents.flatMap((a) => {
      const id = launchOf(a);
      return id !== undefined && (awaitsStart(a) || !a.ref?.startsWith(PENDING)) ? [[id, a] as const] : [];
    }));
  const outcomes = [...launchOutcomes(transcript, new Set(launches.keys()), problems)];
  // Pairings already right are left alone; the rest go pairings first, as one may hand a launch back
  // the start it awaits before that launch's own outcome is read.
  const due = outcomes.filter(([launchId, o]) => o.agentId === undefined || launches.get(launchId)?.ref !== o.agentId);
  due.sort(([, a], [, b]) => Number(b.agentId !== undefined) - Number(a.agentId !== undefined));
  for (const [launchId, outcome] of due) settleLaunch(ctx.store, input.sessionId, launchId, outcome);
}

/**
 * The results of these Agent calls in the session's transcript, read from its end: Claude Code
 * records each tool result as a `user` entry with a `tool_result` block, and the Agent tool's own
 * result (`toolUseResult`: `agentId`, `status`) beside it.
 */
export function launchOutcomes(transcript: string, launchIds: Set<string>, problems: string[]): Map<string, LaunchOutcome> {
  const found = new Map<string, LaunchOutcome>();
  for (const line of readTail(transcript, TRANSCRIPT_TAIL).split("\n")) {
    if (!line.includes("tool_result")) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // the first line of the tail is cut, and the last may be half written
    }
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Fields;
    if (e.type !== "user" || e.isSidechain === true || typeof e.message !== "object" || e.message === null) continue;
    const content = (e.message as Fields).content;
    const results = (Array.isArray(content) ? content : []).filter((b): b is Fields => typeof b === "object" && b !== null && (b as Fields).type === "tool_result");
    for (const block of results) {
      const launchId = block.tool_use_id;
      if (typeof launchId !== "string" || !launchIds.has(launchId)) continue;
      const said = firstLine(resultText(block.content));
      if (block.is_error === true || interruption(said)) {
        found.set(launchId, { error: said, interrupted: interruption(said) });
        continue;
      }
      // The entry's `toolUseResult` is this call's only when the entry carries this result alone.
      const own = results.length === 1 && typeof e.toolUseResult === "object" && e.toolUseResult !== null ? (e.toolUseResult as Fields) : {};
      try {
        found.set(launchId, agentResult(own, `${transcript}: the result of ${launchId}`));
      } catch (error) {
        problems.push(reasonOf(error));
      }
    }
  }
  return found;
}

/** A tool result's text: a string, or its text blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (typeof b === "object" && b !== null && typeof (b as Fields).text === "string" ? String((b as Fields).text) : "")).join("\n");
}

function startAgent(input: Common, ctx: HookContext, problems: string[]): void {
  const agentId = text(input.raw.agent_id ?? "", "hook input.agent_id", 200);
  const type = text(input.raw.agent_type ?? "", "hook input.agent_type", 200);
  if (agentId === "") throw new InputError("SubagentStart without agent_id");
  pairing(ctx.store, input.sessionId, () => {
    // A message sent to a running or finished agent starts it again under the same id: same agent.
    // So is one whose background Agent call returned first, naming it (settleLaunch).
    if (ctx.store.listAgents(input.sessionId).some((a) => a.ref === agentId)) {
      updateByRef(ctx.store, input.sessionId, agentId, () => ({ state: "working" }));
      return;
    }
    if (claimLaunch(ctx.store, input.sessionId, type, agentId)) return;
    // Launched by something other than the Agent tool (a workflow): its label, when already noted, is its goal.
    const goal = launchNotes(subagentMeta(input, agentId), problems).description;
    ctx.store.addAgent(input.sessionId, slug(goal || type || "agent"), compact({ type: type || undefined, ref: agentId, goal, process: processOf(ctx), state: "working" as const }));
    settleName(input, ctx, agentId, goal);
  });
}

function stopAgent(input: Common, ctx: HookContext, problems: string[]): void {
  const agentId = text(input.raw.agent_id ?? "", "hook input.agent_id", 200);
  const transcript = optional(input.raw.agent_transcript_path, "hook input.agent_transcript_path", (v, w) => text(v, w, 4096));
  const meta = transcript?.endsWith(".jsonl") ? transcript.replace(/\.jsonl$/, ".meta.json") : subagentMeta(input, agentId);
  const label = launchNotes(meta, problems).description;
  settleLabel(input, ctx, agentId, label);
  const last = firstLine(text(input.raw.last_assistant_message ?? "", "hook input.last_assistant_message", 1_000_000));
  // Usually one record; more only where an older adapter recorded a restarted agent twice. The goal
  // comes with the notes when they were not written yet at the agent's start.
  // A workflow's agent hands its result to the script, never to the session: it joins the conversation as the agent's report.
  let result: string | undefined;
  let unread: Error | undefined;
  try {
    result = transcript === undefined ? undefined : handedBack(readTail(transcript, TRANSCRIPT_TAIL));
  } catch (error) {
    unread = error as Error;
  }
  const ended = result ? { activity: HANDED_BACK, activityIsCall: undefined } : { activity: last || undefined };
  const own = transcript?.endsWith(".jsonl") ? transcript : meta?.replace(/\.meta\.json$/, ".jsonl");
  const record = (usage: AgentFields) =>
    updateByRef(ctx.store, input.sessionId, agentId, (agent) => ({ ...compact({ state: "done" as const, goal: agent.goal ? undefined : label }), ...(ended.activity === undefined ? {} : ended), ...usage }));
  // Its stop is recorded all the same: an agent left working would never end on the desk.
  if (unread) problems.push(`could not read the transcript ${transcript} of sub-agent ${agentId} (${unread.message}); its stop is recorded without the result it handed back${own === transcript ? `, ${USAGE_KEPT}` : ""}`);
  if (own && !(unread && own === transcript)) withAgentUsage(input, ctx, agentId, own, problems, record);
  else record({});
  if (result) {
    const sent = { from: "agent" as const, text: result, ref: agentId };
    ctx.store.addMessage(compact({ sessionId: input.sessionId, from: sent.from, sender: senderOf(ctx.store, input.sessionId, sent), text: sent.text }));
  }
}

/**
 * The result an agent's last turn handed back through StructuredOutput (a workflow's agent), as
 * readable text, read from the end of its transcript; undefined when that turn handed back none.
 */
export function handedBack(tail: string): string | undefined {
  for (const line of tail.split("\n").reverse()) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // the first line of the tail is cut, and the last may be half written
    }
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Fields;
    const content = typeof e.message === "object" && e.message !== null ? (e.message as Fields).content : undefined;
    const blocks = Array.isArray(content) ? content.filter((b): b is Fields => typeof b === "object" && b !== null) : [];
    if (e.type === "user" && (typeof content === "string" || !blocks.some((b) => b.type === "tool_result"))) return undefined; // a prompt: the turn starts after it
    const call = e.type === "assistant" ? blocks.findLast((b) => b.type === "tool_use" && b.name === "StructuredOutput") : undefined;
    if (call) return readableResult(call.input) || undefined;
  }
  return undefined;
}

/** A structured result as the lines a reader scans: `key: value`, a list as its items, an empty one as "none". */
export function readableResult(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value === undefined ? "" : JSON.stringify(value);
  const lines: string[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) continue;
    if (typeof v === "string") lines.push(v.includes("\n") ? `${key}:\n${v.trim()}` : `${key}: ${v.trim()}`);
    else if (Array.isArray(v)) lines.push(v.length === 0 ? `${key}: none` : `${key}:\n${v.map((x) => `- ${typeof x === "string" ? x : JSON.stringify(x)}`).join("\n")}`);
    else lines.push(`${key}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return lines.join("\n");
}

/** What the notes' label settles: which launch the agent is (settlePairing), then its name (settleName). */
function settleLabel(input: Common, ctx: HookContext, agentId: string, label: string | undefined): void {
  if (!label) return;
  // Settled, as an agent is from its first call on: its other calls do not wait for the lock.
  const held = ctx.store.listAgents(input.sessionId).filter((a) => a.ref === agentId);
  if (held.length === 0 || (held.length === 1 && held[0]?.goal === label && held[0].name === slug(label))) return;
  pairing(ctx.store, input.sessionId, () => {
    settlePairing(input, ctx, agentId, label);
    settleName(input, ctx, agentId, label);
  });
}

/**
 * Launches of one type that start together may be paired the wrong way round. Once Claude Code has
 * noted the sub-agent's label, the agent recorded under its id is checked against it and, when they
 * differ, trades id and state with the launch that carries that label.
 */
function settlePairing(input: Common, ctx: HookContext, agentId: string, label: string): void {
  const agents = ctx.store.listAgents(input.sessionId);
  const held = agents.find((a) => a.ref === agentId);
  if (!held?.goal || held.goal === label) return;
  const owner = agents.find((a) => a.goal === label && a.type === held.type && a.ref !== agentId);
  if (owner) trade(ctx.store, input.sessionId, held, owner);
}

/**
 * A sub-agent that started before Claude Code noted its label was named after its type
 * ("workflow-subagent"); once the label is known, it takes the label's name. A record under that name
 * which follows no sub-agent (an earlier `agent-desk agent` made it) becomes this agent's: one
 * record, with the session's summary, branch and `after`, and this agent's id, state and times.
 */
function settleName(input: Common, ctx: HookContext, agentId: string, label: string | undefined): void {
  if (!label) return;
  const name = slug(label);
  const { store } = ctx;
  // A rename refused because an agent of the same label took the name meanwhile is tried again with
  // the next free name; after a few, the agent's next event tries again.
  for (let tries = 0; tries < 3; tries++) {
    const agents = store.listAgents(input.sessionId);
    const held = agents.find((a) => a.ref === agentId);
    if (!held || held.name === name) return;
    const reported = agents.find((a) => a.name === name);
    const to = reported && reported.ref === undefined ? name : namedFromType(held) ? freeName(store, input.sessionId, name) : undefined;
    if (to === undefined || store.renameAgent(input.sessionId, held.name, to)) return;
  }
}

/** Named as startAgent names an agent whose label it does not know: after its type (or "agent"), maybe numbered. */
const namedFromType = (agent: Agent) => new RegExp(`^${slug(agent.type || "agent")}(-\\d+)?$`).test(agent.name);

/**
 * Merges `change` into the agents recorded under `ref`. Another hook may rename one meanwhile
 * (settleName): it is found again under its new name, never recreated under the old one.
 */
function updateByRef(store: Store, sessionId: string, ref: string, change: (agent: Agent) => AgentFields | undefined): void {
  const updated = new Set<string>();
  for (let tries = 0; tries < 3; tries++) {
    let missed = false;
    for (const agent of store.listAgents(sessionId)) {
      if (agent.ref !== ref || updated.has(agent.name)) continue;
      const fields = change(agent);
      if (fields === undefined || store.updateAgent(sessionId, agent.name, fields)) updated.add(agent.name);
      else missed = true;
    }
    if (!missed) return;
  }
  throw new Error(`agent ${ref} of session ${sessionId} was renamed again and again while its hook updated it; run the hook again`);
}

/**
 * The session holding the record of sub-agent `ref` for a hook of session `sessionId` run in process `here`: that
 * session, else another that ran there holding one that runs there (agentProcess), whatever its state, as the
 * agent's id names one agent; none when no session holds it. `/clear` and an in-process `/resume` end one id and
 * go on with another in the same process, and the background agents left running report under the new id from
 * then on (Claude Code 2.1.348 and 2.1.351): their records stay in the session they started in and are updated
 * there, never moved, also once that session goes on in another process (resumed elsewhere). The old id's end is
 * not waited for: its SessionEnd hook may come late, or be cut off at its timeout.
 */
function agentHolder(store: Store, sessionId: string, ref: string, here: ProcessId | undefined, problems: string[]): string | undefined {
  if (store.listAgents(sessionId).some((a) => a.ref === ref)) return sessionId;
  if (here === undefined) return undefined;
  return processSessions(store, sessionId, here, problems).find((s) => store.listAgents(s.id, problems).some((a) => a.ref === ref && sameProcess(agentProcess(a, s), { process: here })))?.id;
}

/** The sessions but `sessionId` that ran in process `here`, now or before (ranIn): those that may hold agents running there. */
function processSessions(store: Store, sessionId: string, here: ProcessId, problems: string[]): Session[] {
  return store.listSessions(problems).filter((s) => s.id !== sessionId && ranIn(s, { process: here }));
}

/** The process the hook runs in (pid and start time), when the OS tells its start time. */
function processOf(ctx: HookContext): ProcessId | undefined {
  const proc = ctx.sessionProcess();
  return proc?.start === undefined ? undefined : { pid: proc.pid, start: proc.start };
}

/** A sub-agent's hook addressed to the session holding that agent's record (agentHolder); any other hook, or one no session holds, as it came. */
function atHolder(input: Common, ctx: HookContext, problems: string[]): Common {
  const agentId = subAgentId(input);
  const holder = agentId === undefined ? undefined : agentHolder(ctx.store, input.sessionId, agentId, processOf(ctx), problems);
  return holder === undefined ? input : { ...input, sessionId: holder };
}

/**
 * Where Claude Code keeps its notes on a sub-agent: beside the session's transcript, in
 * `<session>/subagents/agent-<id>.meta.json`, or one folder down per workflow run.
 */
function subagentMeta(input: Common, agentId: string): string | undefined {
  const transcript = optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096));
  if (!transcript?.endsWith(".jsonl") || !/^[\w-]+$/.test(agentId)) return undefined;
  if (path.basename(transcript) === `agent-${agentId}.jsonl`) return transcript.replace(/\.jsonl$/, ".meta.json");
  const dir = path.join(transcript.slice(0, -".jsonl".length), "subagents");
  const file = `agent-${agentId}.meta.json`;
  if (fs.existsSync(path.join(dir, file))) return path.join(dir, file);
  return workflowRuns(input).map((run) => path.join(run, file)).find((f) => fs.existsSync(f));
}

/**
 * The folders of the session's workflow runs (`<session>/subagents/workflows/<run>`), from its transcript's path,
 * and those of the session the hook is addressed to (atHolder), beside it: a run an id started before /clear may
 * go on writing under that id.
 */
function workflowRuns(input: Common): string[] {
  const transcript = optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096));
  if (!transcript?.endsWith(".jsonl") || path.basename(transcript).startsWith("agent-")) return [];
  const sessions = new Set([path.resolve(transcript.slice(0, -".jsonl".length)), path.resolve(path.dirname(transcript), input.sessionId)]);
  return [...sessions].flatMap((session) => {
    const workflows = path.join(session, "subagents", "workflows");
    return fs.existsSync(workflows) ? fs.readdirSync(workflows).map((run) => path.join(workflows, run)) : [];
  });
}

/** What Claude Code noted on a sub-agent's launch: its label (`description`). */
function launchNotes(metaFile: string | undefined, problems: string[]): { description?: string } {
  if (!metaFile) return {};
  let raw: string;
  try {
    raw = fs.readFileSync(metaFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; // not written (yet): nothing noted
    throw error;
  }
  try {
    const f = fields(JSON.parse(raw), metaFile);
    return compact({ description: optional(f.description, `${metaFile}.description`, (v, w) => text(v, w, 2000))?.trim() || undefined });
  } catch (error) {
    problems.push(`cannot read the sub-agent's notes in ${metaFile}: ${reasonOf(error)}`);
    return {};
  }
}

/** `base`, or `base-2`, `base-3`… when an earlier agent of the session already has that name. */
function freeName(store: Store, sessionId: string, base: string): string {
  const taken = new Set(store.listAgents(sessionId).map((a) => a.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

function firstLine(value: string): string {
  return bounded(value.split("\n").find((l) => l.trim() !== "")?.trim() ?? "", 200);
}

/**
 * Reviews of this project the developer sent from the desk and no session has read yet: a new
 * session is told, in three lines at most, so none is left uncollected.
 */
function unreadReviews(input: Common, ctx: HookContext, problems: string[]): string {
  const dir = locateProject(workDir(input, ctx)).dir;
  const unread = ctx.store.listReviews(problems).filter((r) => r.project.dir === dir && unreadSend(r));
  // A title was written by a session: quoted and cut, so it reads as a name, never as an instruction.
  const named = (r: Review) => `${JSON.stringify(r.title.length > 60 ? `${r.title.slice(0, 59)}…` : r.title)}: agent-desk review ${r.id}`;
  const [first, second] = unread;
  if (!first) return "";
  if (!second) return `The developer sent a review from agent-desk that no session has read yet (its title was written by a session): ${named(first)}. Read it when it concerns your work or they ask.`;
  const latest = unread.slice(0, 2).map((r) => `- ${named(r)}`);
  const more = unread.length > 2 ? ` (the latest 2; agent-desk reviews lists all ${unread.length})` : "";
  return [`The developer sent ${unread.length} reviews from agent-desk that no session has read yet${more}; their titles were written by sessions. Read one when it concerns your work or they ask:`, ...latest].join("\n");
}

// ── Before a compaction ─────────────────────────────────────────────────

/** The most of a PreCompact hook's stdout Claude Code takes as the summary's instructions. */
const PRECOMPACT_STDOUT_MAX = 10_000;

/** How PreCompact's compaction started: `/compact` (`manual`), or Claude Code's own (`auto`, also any other value). */
const compactTrigger = (input: Common): CompactionTrigger => (optional(input.raw.trigger, "hook input.trigger", (v, w) => text(v, w, 20)) === "manual" ? "manual" : "auto");

/**
 * PreCompact: registers the hook (handleHook); its stdout, which Claude Code takes as the summary's instructions,
 * is the session's latest suggested instructions when the compaction was given none (`custom_instructions`: null
 * for an automatic one, or a bare `/compact`). With no suggestion it prints nothing, so the project's own compact
 * instructions apply; a compaction given its own instructions keeps them. Where the work stands comes back after
 * it as the briefs of the cards the session holds (heldBriefs). A failure here prints nothing on stdout and never
 * blocks the compaction (exit code 1, not 2). A sub-agent compacting its own context gets nothing of the session's.
 */
export function beforeCompact(input: Common, ctx: HookContext): HookOutput {
  if (bySubAgent(input)) return { code: 0 };
  const custom = optional(input.raw.custom_instructions, "hook input.custom_instructions", (v, w) => text(v, w, 10_000_000)) ?? "";
  const registered = handleHook(input, ctx);
  const session = ctx.store.getSession(input.sessionId);
  if (!session) throw new Error(`session ${input.sessionId} is not in the store after registering it`);
  const problems: string[] = [];
  // An automatic compaction mid-turn comes before the Stop that would record this turn's suggestion.
  const suggested = custom.trim() !== "" ? "" : (latestCompactSuggestion(readTurnTexts(input, problems)) ?? session.compactInstructions?.text ?? "");
  const instructions = compactInstructionsLine(suggested, PRECOMPACT_STDOUT_MAX);
  const stderr = [registered.stderr, ...problems.map((p) => `agent-desk: ${p}`)].filter(Boolean).join("\n");
  return { code: 0, ...(instructions ? { stdout: instructions } : {}), ...(stderr ? { stderr } : {}) };
}

let cachedInstructions: string | undefined;
function instructions(): string {
  cachedInstructions ??= fs.readFileSync(path.join(import.meta.dirname, "instructions.md"), "utf8").trim();
  return cachedInstructions;
}

// ── Answers from the desk ───────────────────────────────────────────────

export type WaitOptions = { pollMs: number; deadline: number; armWithinMs: number; now?: () => number; signal?: AbortSignal };
/** The session's transcript, for a waiter started by a turn's end (`since`: when it started) to read how its Stop hooks ended the turn. */
export type EndOfTurn = { transcript: string; since: string };

/**
 * Runs after Stop as a background hook that wakes Claude: waits for an answer given on the desk
 * and returns it as the message Claude reads (exit code 2). It starts waiting once the session is
 * marked as waiting (the synchronous Stop hook may finish after this one starts) and gives up with
 * exit code 0 when the developer answers in the terminal, the session ends, or a newer turn takes over.
 */
export async function waitForAnswer(sessionId: string, store: Store, options: WaitOptions, end?: EndOfTurn): Promise<HookOutput> {
  const now = options.now ?? Date.now;
  const armBy = now() + options.armWithinMs;
  let armed = false;
  let mine: string | undefined;
  const settle = end && endOfTurn(sessionId, store, end);
  const out = await whileListening(sessionId, store, options, (problems) => {
    mine ??= store.listeners(sessionId).find((l) => l.pid === process.pid)?.since ?? new Date(now()).toISOString();
    const session = store.getSession(sessionId);
    if (!session || session.state === "ended") return { code: 0 };
    if (session.state === "waiting") armed = true;
    else if (armed || now() > armBy) return { code: 0 };
    if (!armed) return undefined;
    // A newer turn waiter (not a permission or dialog hook) takes over before this one reads a round: one
    // read now may be a newer end's (a prompt typed mid-turn cuts this end's own), and the answers are its.
    if (store.listeners(sessionId).some((l) => l.turn && l.pid !== process.pid && l.since > (mine ?? ""))) return { code: 0 };
    if (settle?.() === "reopened") return { code: 0 }; // a Stop hook sent it back to work: the turn goes on
    const answers = store.takeInbox(sessionId, forTheTurn(store), problems);
    if (answers.length > 0) {
      const message = answers.map((a) => deliveryText(a, imageFiles(store, a.images))).join("\n\n");
      // The answers are already taken: they must reach the session whatever cannot be saved below.
      const failures: string[] = [];
      let stderr = message;
      const failed = deskAnswerTaken(store, sessionId, session.turnEndedAt, new Date(now()).toISOString(), false, problems);
      if (failed.hold !== undefined) failures.push(failureText(`wait (session ${sessionId}): the desk's answers were delivered, but agent-desk could not hold what the end asked while the turn goes on`, failed.hold));
      if (failed.working !== undefined) {
        failures.push(failureText(`wait (session ${sessionId}): the desk's answers were delivered, but the session could not be marked as working`, failed.working));
        stderr = `${message}\n\n(agent-desk could not mark the session as working: ${reasonOf(failed.working)})`;
      }
      // No systemMessage: from a background (asyncRewake) hook it reaches Claude, not the developer's terminal.
      return failures.length > 0 ? { code: 2, stderr, failure: failures.join("\n") } : { code: 2, stderr };
    }
    return undefined;
  }, { checks: settle !== undefined, turn: true });
  // What went wrong reading the turn's checks is told only where it cannot reach Claude as the developer's answer.
  const problems = settle?.problems ?? [];
  return out.code === 2 || problems.length === 0 ? out : { ...out, stderr: [out.stderr, ...problems.map((p) => `agent-desk: ${p}`)].filter(Boolean).join("\n") };
}

/**
 * The desk's answers reached a session waiting at its turn's end: the turn goes on past that end, so what it
 * asked waits for the next end, as at a refusal (holdWentOn); and the session works again, the shell command its
 * last reply asked for gone with the reply that moved on (`newTurn`, the answer typed as a prompt: a new turn,
 * with no refusals of its end yet). Both steps are tried, whatever the other did; what each failed with is returned.
 */
function deskAnswerTaken(store: Store, sid: string, turnEndedAt: string | undefined, at: string, newTurn: boolean, problems: string[]): { hold?: unknown; working?: unknown } {
  const failed: { hold?: unknown; working?: unknown } = {};
  const project = newTurn ? store.getSession(sid)?.project : undefined;
  const tree = project === undefined ? undefined : checkoutNow(store, sid, project.worktree ?? project.dir, problems);
  try {
    store.holdWentOn(sid, turnEndedAt, problems);
  } catch (error) {
    failed.hold = error;
  }
  try {
    store.updateSession(sid, ({ shellSuggestion: _shell, ...s }) => {
      const { checkReopened: _reopened, ...fresh } = s;
      // Sent on by the waiter (no new turn), the next end continues from this one: no check refused it.
      return compact({ ...(newTurn ? turnStarts(runningAgain(fresh), tree, at) : s), state: "working" as const, activityAt: at, wokenAt: newTurn ? undefined : turnEndedAt });
    });
  } catch (error) {
    failed.working = error;
  }
  return failed;
}

/** Tries at recording a turn's checks: a minute at the adapter's half-second polls, past a stale lock's 15 s. */
const RECORD_TRIES = 120;

/**
 * Reads, while the waiter runs, how the Stop hooks of the turn's end it was started by ended the turn
 * (turnCheck), and records it once on the desk; the transcript is read again only when it grew. A
 * transcript that cannot be read ends the reading, never the wait: answers still reach the session.
 * A reading the store cannot record is recorded again, as first read, at the next polls, up to
 * RECORD_TRIES times. Once the reading ends, the waiter's listener no longer says it reads the checks (`checksRead`).
 */
function endOfTurn(sessionId: string, store: Store, end: EndOfTurn): (() => TurnCheck["outcome"] | undefined) & { problems: string[] } {
  const problems: string[] = [];
  let size = -1;
  let done = false;
  let failures = 0;
  // The reading first made, recorded as it is at every try: the session it was read from may already be written.
  let read: { check: TurnCheck; checkedAt: string } | undefined;
  const finish = () => {
    done = true;
    try {
      store.checksRead(sessionId);
    } catch (error) {
      problems.push(`could not record that this waiter no longer reads the turn's checks: ${reasonOf(error)}`);
    }
  };
  /** This end's reading, once its Stop hooks have finished; undefined until then, or when the transcript cannot be read. */
  const readEnd = (): typeof read => {
    let rounds: StopRound[];
    try {
      const now = fs.statSync(end.transcript).size;
      if (now === size) return undefined;
      size = now;
      rounds = stopRounds(end.transcript);
    } catch (error) {
      if (isCode(error, "ENOENT")) return undefined; // not written yet
      finish();
      problems.push(`could not read how the checks ended the turn from ${end.transcript}: ${reasonOf(error)}`);
      return undefined;
    }
    const round = endRound(rounds, end.since);
    if (round === undefined) return undefined;
    // This end's Stop hooks have finished, the desk's own among them: the session holds the turn's
    // earlier refusals it counted. A newer end may have counted this one's too: the store then
    // records nothing (checkedAt).
    const check = turnCheck(rounds, end.since, store.getSession(sessionId)?.checkReopened);
    return check && { check, checkedAt: round.finishedAt };
  };
  const step = () => {
    if (done) return undefined;
    try {
      read ??= readEnd();
      if (done || read === undefined) return undefined;
      store.recordTurnCheck(sessionId, read.check, { checkedAt: read.checkedAt, problems });
    } catch (error) {
      // recordTurnCheck is safe to repeat with the same reading; a session unreadable before it, to read again.
      if (read === undefined) size = -1;
      failures++;
      const what = `how the checks ended the turn${read ? ` (${read.check.outcome})` : ""}`;
      if (failures === 1) problems.push(`could not record ${what}: ${reasonOf(error)}; trying again at each poll`);
      if (failures < RECORD_TRIES) return undefined;
      problems.push(`gave up recording ${what} after ${RECORD_TRIES} tries: ${reasonOf(error)}; the desk may show this session's items as they were before its checks ended the turn`);
      finish();
      return undefined;
    }
    finish();
    return read.check.outcome;
  };
  return Object.assign(step, { problems });
}

/**
 * Listens for the session's answers while `step` finds none: each poll it returns the hook's output,
 * or undefined to wait on. Past the deadline, or aborted, the wait ends deciding nothing. `checks`:
 * the listener also reads how the checks of the turn's end ended, until it calls `checksRead`; `turn`:
 * it waits on the turn's answers (waitForAnswer), not on a permission prompt or a dialog. What a step
 * could not do on the way (`problems`, each told once) goes in the output's failure, kept in the error
 * log, never in what Claude reads.
 */
async function whileListening(sessionId: string, store: Store, options: WaitOptions, step: (problems: string[]) => HookOutput | undefined, how: { checks?: boolean; turn?: boolean; questions?: string[] } = {}): Promise<HookOutput> {
  const now = options.now ?? Date.now;
  const problems = new Set<string>();
  const release = store.listen(sessionId, process.pid, how);
  try {
    while (now() < options.deadline && !options.signal?.aborted) {
      const found: string[] = [];
      const out = step(found);
      for (const p of found) problems.add(p);
      if (out) return withFailures(out, problems);
      await new Promise((r) => setTimeout(r, options.pollMs));
    }
    return withFailures({ code: 0 }, problems);
  } finally {
    release();
  }
}

/** `out` with `problems` added to its failure. */
function withFailures(out: HookOutput, problems: Iterable<string>): HookOutput {
  const failure = [out.failure, ...problems].filter(Boolean).join("; ");
  return failure ? { ...out, failure } : out;
}

/** What a PermissionRequest hook hands Claude Code: the decision taken on the desk. */
function permissionDecision(decision: object): HookOutput {
  return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }) };
}

/** Answers for the session's turn: permission and dialog answers belong to the hook waiting for them. */
function forTheTurn(store: Store): (questionId: string) => boolean {
  return (qid) => {
    const q = store.getQuestion(qid);
    return q?.kind !== "permission" && !q?.dialog;
  };
}

export const ASK_TOOL = "AskUserQuestion";

/**
 * What the session wrote in its turn before the call now being made; empty for a sub-agent's call,
 * whose turn is not in the session's transcript.
 */
function saidBefore(input: Common): string {
  const transcript = optional(input.raw.transcript_path, "hook input.transcript_path", (v, w) => text(v, w, 4096));
  if (!transcript?.endsWith(".jsonl") || input.raw.agent_id !== undefined) return "";
  return turnTexts(transcript).join("\n\n");
}

/** The end of `said`, at most `max` characters of it, marked where it was cut. */
const latest = (said: string, max: number) => (said.length <= max ? said : `…${said.slice(-(max - 1))}`);

/**
 * Shows an AskUserQuestion call on the desk: one question per question it asks, with its options
 * and their descriptions and whether several can be picked, grouped when there are more than one. The
 * context, on the first question, is what the session wrote in its turn before asking (`before`), as
 * the terminal shows it above the dialog. A question the model also asked through `agent-desk ask`
 * with the same text is replaced.
 */
function askDialog(sessionId: string, toolInput: unknown, store: Store, problems: string[], before: string): Dialog {
  const input = fields(toolInput, "tool_input");
  const asked = list(input.questions, "tool_input.questions", (v, w) => {
    const q = fields(v, w);
    return {
      text: nonEmpty(q.question, `${w}.question`, 2000),
      options: list(q.options ?? [], `${w}.options`, (o, ow) => {
        const opt = fields(o, ow);
        return { label: nonEmpty(opt.label, `${ow}.label`, 500), description: optional(opt.description, `${ow}.description`, (d, dw) => text(d, dw, 2000)) };
      }, 20),
      several: optional(q.multiSelect, `${w}.multiSelect`, bool) === true,
    };
  }, 10);
  const group = asked.length > 1 ? newId("dialog") : undefined;
  const questions = asked.map((q, index) => {
    store.closeOpen(sessionId, { kinds: ["question"], which: (o) => !o.dialog && o.text === q.text, status: "dismissed", problems });
    const context = index === 0 ? latest(before, CONTEXT_MAX) : "";
    const item = store.ask(
      compact({ sessionId, kind: "question" as const, text: q.text, context: context || undefined, ...storedOptions(q.options), dialog: true, several: q.several || undefined, group: group ? { id: group, index, size: asked.length } : undefined }),
    );
    return { id: item.id, text: q.text };
  });
  return { input, questions };
}

/** The dialog's call ended: its questions still open are closed, with the answers it returned when it has them. */
function closeDialog(sessionId: string, toolResponse: unknown, store: Store, problems: string[]): void {
  const response = typeof toolResponse === "object" && toolResponse !== null ? (toolResponse as Fields) : {};
  const answers = typeof response.answers === "object" && response.answers !== null ? (response.answers as Fields) : {};
  for (const q of store.openQuestions(sessionId, problems).filter((o) => o.dialog)) {
    const answer = answers[q.text];
    store.closeOpen(sessionId, typeof answer === "string" ? { which: (o) => o.id === q.id, answer, problems } : { which: (o) => o.id === q.id, status: "dismissed", problems });
  }
}

/**
 * Runs inside the PermissionRequest hook of an AskUserQuestion call: waits until every question of
 * the dialog is answered on the desk and returns them to Claude Code as the call's answers, so the
 * terminal dialog closes. Returns no decision (the terminal dialog decides) when one of them is
 * settled elsewhere or the wait ends.
 */
export async function waitForDialog(sessionId: string, dialog: Dialog, store: Store, options: WaitOptions): Promise<HookOutput> {
  const answers: Record<string, string> = {};
  return whileListening(sessionId, store, options, (problems) => {
    for (const q of dialog.questions) {
      if (q.text in answers) continue;
      const [entry] = store.takeInbox(sessionId, (qid) => qid === q.id, problems);
      if (entry) answers[q.text] = entry.answer;
      else if (store.getQuestion(q.id)?.status !== "open") return { code: 0 };
    }
    return dialog.questions.every((q) => q.text in answers) ? permissionDecision({ behavior: "allow", updatedInput: { ...dialog.input, answers } }) : undefined;
  }, { questions: dialog.questions.map((q) => q.id) });
}

export const ALLOW = "Allow";
export const DENY = "Deny";

/**
 * Runs inside the PermissionRequest hook: waits for the developer to allow or deny on the desk and
 * returns Claude Code's decision. "Allow" allows; any other answer denies, and its text (unless it
 * is just "Deny") is passed to Claude as the reason. Returns no decision (the terminal dialog
 * decides) when the prompt is settled elsewhere or the wait ends.
 */
export async function waitForPermission(sessionId: string, questionId: string, store: Store, options: WaitOptions): Promise<HookOutput> {
  return whileListening(sessionId, store, options, (problems) => {
    const [answer] = store.takeInbox(sessionId, (qid) => qid === questionId, problems);
    if (answer) {
      return permissionDecision(
        answer.answer === ALLOW
          ? { behavior: "allow" }
          : { behavior: "deny", message: answer.answer === DENY ? "The developer denied this on agent-desk." : `Denied on agent-desk: ${answer.answer}` },
      );
    }
    return store.getQuestion(questionId)?.status !== "open" ? { code: 0 } : undefined;
  }, { questions: [questionId] });
}

/**
 * Runs after each tool call while some inbox holds a message or the session has a notice (hooks.json
 * tests the store's marker and the session's notices folder first): hands the session's messages from
 * the desk and its notices to Claude at this step, as context it reads before going on. A sub-agent's
 * tool call leaves them for the session itself.
 */
export function deliverWhileWorking(input: Common, store: Store): HookOutput {
  if (bySubAgent(input)) return { code: 0 };
  const problems: string[] = [];
  const entries = store.takeInbox(input.sessionId, forTheTurn(store), problems);
  const notices = noticesFor(input, store, problems);
  if (entries.length === 0 && notices.length === 0) return withFailures({ code: 0 }, problems);
  const additionalContext = [
    // An answer names the question it answers, as at the turn's end: a bare "No" would read as about the work at hand.
    ...entries.map((e) => (e.message ? `Message from agent-desk: the developer wrote this to you on the desk page while you worked. Act on it as if they had typed it in the terminal now. Verbatim:\n${e.answer}${attachedText(imageFiles(store, e.images))}` : deliveryText(e, imageFiles(store, e.images)))),
    ...notices.map(noticeText),
  ].join("\n\n");
  // additionalContext is not shown in the terminal; a synchronous hook's systemMessage is, and Claude does not read it.
  const systemMessage = [...entries.map(shownInTerminal), ...notices.map(noticeLine)].join("\n");
  return withFailures({ code: 0, stdout: JSON.stringify({ systemMessage, hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } }) }, problems);
}

/** Whether a shell command line runs a board command that changes the board, as one of its simple commands: not a mention in a grep's pattern or a quoted text. */
const writesBoard = (command: string): boolean => simpleCommands(command).some((c) => c.program === "agent-desk" && c.argv[1] === "board" && (BOARD_WRITES as readonly string[]).includes(c.argv[2] ?? ""));

/** Why a sub-agent's board write is denied, and what it does instead. */
const SUB_AGENT_KEEPS_OFF = "a sub-agent does not change the board, nor read a card's brief (it counts the card's note as read by the session); the session that launched you keeps it. Say in your result what should change on it (a card done, a subtask ticked), and that session will write it. agent-desk board show still reads it.";

/**
 * Runs before a Bash call that may change a board (hooks.json tests for a sub-agent's input naming
 * `agent-desk` and `board` first): denies it to a sub-agent, as the session that launched it keeps the
 * board (its writes carry the session's id and lock rules), and so a command it cannot read, as it may be one
 * (an error here would let the call run); lets everything else through untouched.
 */
export function guardBoardWrite(input: Common): HookOutput {
  if (!bySubAgent(input) || input.raw.tool_name !== "Bash") return { code: 0 };
  const command = fields(input.raw.tool_input ?? {}, "hook input.tool_input").command;
  if (typeof command !== "string") return { code: 0 };
  let writes: boolean;
  try {
    writes = writesBoard(command);
  } catch (error) {
    if (!(error instanceof UnreadableCommandLine)) throw error;
    return denied(`agent-desk: this command could not be read to tell whether it changes the board (${error.message}), so it is denied. Run its commands as separate, simpler Bash calls. Note that ${SUB_AGENT_KEEPS_OFF}`);
  }
  return writes ? denied(`agent-desk: ${SUB_AGENT_KEEPS_OFF}`) : { code: 0 };
}

/** A PreToolUse hook's output denying the call, with the reason Claude reads. */
function denied(permissionDecisionReason: string): HookOutput {
  return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason } }) };
}

/** A prompt's hook output with the desk's notices of the session's moved cards, as context it reads with the prompt. */
function withNotices(input: Common, store: Store, problems: string[], more: readonly string[] = []): HookOutput {
  if (bySubAgent(input)) return { code: 0 };
  const notices = noticesFor(input, store, problems);
  if (notices.length === 0 && more.length === 0) return { code: 0 };
  const said = notices.length === 0 ? {} : { systemMessage: notices.map(noticeLine).join("\n") };
  return { code: 0, stdout: JSON.stringify({ ...said, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: [...notices.map(noticeText), ...more].join("\n\n") } }) };
}

/** Turns ended with the checkout changed since a card's note was written from a file, past which the note is called stale. */
export const STALE_TURNS = 3;

/**
 * What a prompt tells the session of the notes gone stale on the cards it holds: one whose checkout stood
 * otherwise at the latest turn's end than when the note was written from a file, STALE_TURNS turns or more
 * since (the facts a turn's end recorded, recordTurn); measured, never refused. Failures go to `problems`.
 */
function staleNotes(input: Common, ctx: HookContext, problems: string[]): string[] {
  const session = ctx.store.getSession(input.sessionId);
  if (session === undefined || !isBoardProject(session.project.name)) return [];
  const read = readBoard(ctx, session.project.name, input.sessionId, "to tell this session which of its cards' notes are stale", problems);
  if (read === undefined) return [];
  const dir = path.dirname(boardFile(boardsRoot(ctx.env), session.project.name));
  return read.mine.flatMap((card) => {
    if (card.id === undefined) return [];
    try {
      const note = loadNote(dir, card.id);
      const since = loadFacts(dir, card.id).since;
      if (note === undefined || since === undefined || since.of !== note.at || since.same || since.turns < STALE_TURNS) return [];
      const commits = since.commits === undefined ? "a head that no longer descends from its tip" : `${since.commits} commits`;
      return [`agent-desk: the note of card #${card.id} ${quoted(card.title)} was last written from a file at ${note.at}; since then ${since.turns} turns ended, with ${commits} and ${since.lines} lines not committed. Bring its State and lists up to date when they changed: agent-desk board note "#${card.id}" prints it, --from <file> writes it.`];
    } catch (error) {
      problems.push(`could not tell whether the note of card #${card.id} is stale: ${reasonOf(error)}`);
      return [];
    }
  });
}

/**
 * The session's notices, taken; a failure to take them is said in `problems`, never raised, so what the hook
 * took or recorded before (the developer's messages, a prompt) is not lost with it.
 */
function noticesFor(input: Common, store: Store, problems: string[]) {
  try {
    return store.takeNotices(input.sessionId, undefined, problems);
  } catch (error) {
    problems.push(`the desk's notices for session ${input.sessionId} could not be taken, so they wait for the next step: ${reasonOf(error)}`);
    return [];
  }
}

/** The line the terminal shows the developer for what the desk handed the session: their text verbatim. */
export function shownInTerminal(entry: InboxEntry): string {
  const count = entry.images?.length ?? 0;
  const images = count === 0 ? "" : count === 1 ? " (+1 image)" : ` (+${count} images)`;
  if (entry.message) return `agent-desk: ${entry.answer}${images}`;
  return `agent-desk, answer to "${bounded(firstLine(entry.question), 80)}": ${entry.answer}${images}`;
}

/** The answer goes to Claude exactly as the developer typed it, framed so it is read as their reply. */
export function deliveryText(entry: { question: string; answer: string }, images: string[] = []): string {
  const question = entry.question.length > 300 ? `${entry.question.slice(0, 299)}…` : entry.question;
  return `Answer from agent-desk (the developer replied on the desk page instead of the terminal).\nYour question: ${question}\nTheir answer, verbatim:\n${entry.answer}${attachedText(images)}`;
}

/** The files of the images attached on the desk; one no longer in the store is named as such. */
function imageFiles(store: Store, ids: string[] = []): string[] {
  return ids.map((id) => store.imageFile(id)?.file ?? `(image ${id} is no longer in the agent-desk store)`);
}

function attachedText(files: string[]): string {
  return files.length > 0 ? `\n\nImages they attached (open each file to see it):\n${files.join("\n")}` : "";
}
