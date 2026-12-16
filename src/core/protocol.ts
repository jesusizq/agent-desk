// The protocol: every record the desk stores. Plain types with no runtime imports, shared with the page.

export const SESSION_STATES = ["working", "waiting", "ended"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export type SessionProcess = {
  /** The session's own process. */
  pid: number;
  /** Process start time as reported by the OS; guards against a reused pid. */
  start?: string;
  /** Parent, grandparent… of `pid`, nearest first. An editor extension finds its terminal among them. */
  ancestors: number[];
  /**
   * When the session began running in this process (the store sets it when the process changes): of the sessions
   * of one process, the one that began there last is the one it runs on with.
   */
  since?: string;
};

/** A process told apart from one that reuses its pid: its pid and the start time the OS reports. */
export type ProcessId = { pid: number; start: string };

export type Session = {
  id: string;
  /** Display label of the AI tool, as its adapter names it. The core never branches on it. */
  provider: string;
  /**
   * The project it works on. Inside a linked git worktree, `dir` is the repository's main checkout
   * (so its worktrees group under one project) and `worktree` the folder the session works in.
   */
  project: { name: string; dir: string; worktree?: string };
  title?: string;
  state: SessionState;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  /**
   * When the desk first found its process gone with no end recorded (`endedAt` on an `ended` record):
   * what it was sent counts as ended from then. Gone once its process is seen running again.
   */
  goneSince?: string;
  /**
   * The session its conversation went on under when its adapter ended it for that reason: what it
   * was sent is still that conversation's while the one it continued as runs.
   */
  continuedAs?: string;
  process?: SessionProcess;
  /** The processes it ran in before `process`, latest last: agents it started there may run on there. */
  formerProcesses?: ProcessId[];
  /** Terminal program the session runs in (the TERM_PROGRAM convention), e.g. "vscode". */
  terminal?: string;
  /**
   * The tmux pane the session runs in, when it runs inside tmux: the desk can send it keys from a
   * fixed list. `clients` are the processes of the terminals attached to that tmux session (an
   * editor extension finds its terminal among them, since the session no longer descends from it).
   */
  tmux?: { socket: string; pane: string; clients: number[] };
  /**
   * Its adapter hands it messages from the desk while it works, at its next step (as a provider
   * does with what the developer types mid-turn); otherwise only while it waits.
   */
  takesMessagesWhileWorking?: boolean;
  /**
   * How its terminal takes text pasted into it as the developer's own prompt, as its adapter describes it
   * (`TypedInput`): the desk then types its answers and messages there while that line is empty
   * (src/core/typing.ts). Absent: they go only as its adapter delivers them.
   */
  typedInput?: TypedInput;
  /**
   * The developer's answers and messages the desk typed into its terminal as theirs, oldest first, until
   * its adapter sees each arrive as a prompt: already in its conversation as sent from the desk.
   */
  deskTyped?: { text: string; at: string }[];
  /**
   * The id of the `ProjectResumes` record its adapter files the notes it can resume from under, which
   * may not be its project's (a session in a subfolder shares its repository's): its project's filter shows them.
   */
  resumesId?: string;
  /** What the session is doing now, sampled from its tool calls (e.g. "Edit: src/app.ts"). */
  activity?: string;
  /**
   * Its activity is the tool call its adapter recorded ("Bash: npm test"), not words the session or
   * the adapter wrote: a page shows such a line only where the call itself helps.
   */
  activityIsCall?: boolean;
  /** When its last tool call was recorded. */
  activityAt?: string;
  /**
   * When its latest tool calls failed in a row, the last 10: a successful call ends the streak and
   * empties it, so several here mean the same thing keeps failing.
   */
  failedAt?: string[];
  /** The latest failed call of that streak, as its activity line reads ("Bash: npm test"). */
  failedWhat?: string;
  /**
   * Its latest tool call started work that runs on, or waited for it (a background command or agent,
   * a monitor, a wait): it is waiting on its own job, not quiet, until its next call.
   */
  waitsForJob?: boolean;
  /** When its latest turn ended: an answer given after it belongs to the turn now running. */
  turnEndedAt?: string;
  /**
   * When its latest turn started, and how its checkout stood then (absent outside a git checkout, or when
   * git could not read it): the turn changed files when the checkout stands otherwise at its end.
   */
  turnStart?: { at: string; tree?: CheckoutState };
  /** The desk's turn-end rules that refused an end of the turn now running (each refuses once a turn), with that end's time; gone when a turn starts. */
  turnRefusals?: { rule: TurnRule; at: string }[];
  /**
   * When a turn of it last ended having changed files or committed while it held no card on its project's
   * board (its adapter tells); removed at a turn's end while it holds one. The state's `noCard` uses it.
   */
  workedWithoutCardAt?: string;
  /** The session's last message at the end of a turn: shown quietly unless it asks something. */
  lastMessage?: { text: string; at: string };
  /** How many entries its conversation has received (messages and compactions), so a reader sees one added mid-turn. */
  messageCount?: number;
  /** When the developer last read this session's conversation on the desk (any device). */
  readAt?: string;
  /** It ended with a question still open, so it stays in view until the developer opens it. */
  endedAsking?: boolean;
  /**
   * Messages the developer sent while the session was working (latest last), and when the turn
   * that received them ended; the session's last message says how it applied them.
   */
  sentWhileWorking?: { text: string; at: string; turnEndedAt?: string }[];
  /**
   * A check its provider runs when a turn ends (a hook that can refuse the end and send the session
   * back to work, e.g. the repository's tests) refused the end of the turn now running `times` times;
   * `reason` is the start of its latest refusal, `at` when it was given. Gone once a turn ends with no
   * refusal, or the developer writes to the session.
   */
  checkReopened?: CheckReopened;
  /**
   * The end of the turn (its `turnEndedAt`) past which answers the desk delivered sent the session
   * on: going on from that end is no check's refusal of it. Gone at the next end.
   */
  wokenAt?: string;
  /**
   * The instructions the session last suggested compacting its context with, and when its adapter
   * read them: one line (`compactInstructionsLine`). Gone once a compaction has been done, so an
   * older suggestion never compacts the context that followed it.
   */
  compactInstructions?: { text: string; at: string };
  /**
   * The shell command the session's last reply asked the developer to run in its terminal (a code
   * block of one line starting with `! `, the terminal's shell prefix), and when its adapter read it:
   * one line (`shellSuggestionLine`). Gone once the developer writes to the session, the session starts
   * again, or the desk starts typing it.
   */
  shellSuggestion?: { text: string; at: string };
  /**
   * The commands the desk last typed into the session's terminal, by action: what was typed after the
   * command (instructions, the command itself; "" for a bare /compact) and when, so the page marks its
   * button as sent and the developer does not send it twice.
   */
  deskSent?: Partial<Record<DeskCommand, { text: string; at: string }>>;
  /**
   * A compaction of its context is under way, since `since`: asked for by the developer (`manual`) or
   * started by its provider (`auto`). Gone once it is done (a `compaction` entry then joins its
   * conversation) or the session goes on without it (cancelled, failed, ended).
   */
  compacting?: { trigger: CompactionTrigger; since: string };
};

/** How a compaction of a session's context started: asked for by the developer, or by its provider. */
export const COMPACTION_TRIGGERS = ["manual", "auto"] as const;
export type CompactionTrigger = (typeof COMPACTION_TRIGGERS)[number];

/** The tmux actions that type a command, marked on their button once the desk sent them. */
export const DESK_COMMANDS = ["compact", "fresh", "shell"] as const;
export type DeskCommand = (typeof DESK_COMMANDS)[number];

export type CheckReopened = { times: number; reason: string; at: string };

/** The desk's rules for the end of a turn, in the order they are judged (src/board/turn-rules.ts). */
export const TURN_RULES = ["no-card", "next-step"] as const;
export type TurnRule = (typeof TURN_RULES)[number];

/**
 * How a git checkout stood (src/project/tree.ts): `tip` absent before its first commit, `branch` on a detached head,
 * `lines` added and removed not committed, `digest` changing with any of them; `linked`, the tip of each linked
 * worktree of the session's own agents by its folder (at most LINKED_MAX), absent when it has none.
 */
export type CheckoutState = { branch?: string; tip?: string; lines: number; digest: string; linked?: Readonly<Record<string, string>> };
/** The most linked worktrees a CheckoutState keeps the tips of. */
export const LINKED_MAX = 100;
/** The start of a check's refusal kept on the desk: its first lines, up to this many characters. */
export const CHECK_REASON_MAX = 2000;

export const QUESTION_KINDS = ["question", "permission", "waiting"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const QUESTION_STATUSES = ["open", "answered", "dismissed"] as const;
export const ANSWER_CHANNELS = ["terminal", "desk"] as const;
/** Where an answer comes from: a channel, or `review`, the text a review's page copied (written by the page, not the developer). */
export const ANSWER_SOURCES = [...ANSWER_CHANNELS, "review"] as const;

/**
 * `images`: ids of images in the store the developer attached on the desk. `probable`: taken from
 * the developer's next message in the terminal, which may be about something else; an answer given
 * to that very question (on the desk, or in the provider's own dialog) is certain and has none.
 */
/** `editedAt`: when the developer last changed an answer from the desk before it reached the session. `sendId`: the page's id for what it sent. */
export type Answer = { text: string; at: string; via: (typeof ANSWER_SOURCES)[number]; images?: string[]; probable?: boolean; editedAt?: string; sendId?: string };

/** The questions asked together: `index` is this one's place among `size` of them, from 0. */
export type QuestionGroup = { id: string; index: number; size: number };

/** The most questions one group holds. */
export const GROUP_SIZE_MAX = 10;

export type Question = {
  id: string;
  sessionId: string;
  /** question: asked by the model; permission: the tool asks to run something; waiting: the turn ended. */
  kind: QuestionKind;
  text: string;
  /** What the session wrote before it, in its order: a page draws it above the question. */
  context?: string;
  /** What the session wrote after it, at that message's end or later, its options left out: a page draws it under the question, before them. */
  after?: string;
  /** What an answer sends, verbatim. */
  options: string[];
  /** What each option means, in the options' order, "" for one that says nothing more: shown with it, never sent. */
  optionDescriptions?: string[];
  askedAt: string;
  status: (typeof QUESTION_STATUSES)[number];
  answer?: Answer;
  /** How the session understood the answer, when it reports it. */
  interpretation?: string;
  closedAt?: string;
  /**
   * Replies that closed it without answering it, as the session said (oldest first): the question
   * opened again, and they stay in the conversation as messages, never as its answer.
   */
  setAside?: Answer[];
  /**
   * A dialog of the provider shown on the desk (a tool asking the developer to choose): its answer
   * goes only to the provider hook that waits for it, as a permission answer does.
   */
  dialog?: boolean;
  /**
   * Shown by the session's terminal over its input line until answered there (a form a tool asks the
   * developer to fill in): what is typed in that terminal goes to it, not to the session as a prompt.
   */
  overInput?: boolean;
  /** More than one option can be picked: the answer names them, separated by commas. */
  several?: boolean;
  /**
   * The turn ended while a check that had refused its end was still failing (the check let it end
   * without passing): a waiting item that says so, its context the check's latest refusal.
   */
  checkFailing?: boolean;
  /**
   * When a later end of its session's turn asked it again in the same words while it was open: it is
   * dismissed once that end stands (no check refuses it, or the developer answers or writes), and stays
   * open if a check refuses it. Held from Needs you meanwhile.
   */
  replacedAt?: string;
  /**
   * The end (its session's `turnEndedAt`) past which the turn went on, a check refusing it or a message
   * from the desk delivered at it, when that end asked it, asked it again or came while it was held: it
   * is held from Needs you until a later end is recorded, and loses the mark once an end stands.
   */
  wentOnAt?: string;
  /** Asked together with other questions (one dialog), which waits until every one of them is answered. */
  group?: QuestionGroup;
  /**
   * Asked while the session's turn still runs: the message that explains it comes when the turn ends,
   * so the desk holds the question until then.
   */
  writing?: boolean;
  /**
   * The answers of a review, recorded when the developer sent it from the desk: closed when written,
   * never opened again, so a review never shows in Needs you.
   */
  review?: { id: string; round: number; note?: boolean; late?: boolean };
};

export const AGENT_STATES = ["working", "waiting", "blocked", "idle", "done", "failed"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export type Agent = {
  sessionId: string;
  name: string;
  /** Kind of agent as the provider calls it, e.g. "Explore". */
  type?: string;
  /** The provider's own id for this agent, used by its adapter to match later events. */
  ref?: string;
  /**
   * The provider's id of the call that launched it, when its adapter follows launches: it settles a
   * launch that never started, and keeps the launch apart from the agent its adapter paired with it.
   */
  launch?: string;
  /**
   * The provider's id of the sub-agent whose call launched this one, when a sub-agent launched it: it
   * runs while that one runs, even where the provider lists only the agents its session launched.
   */
  launchedBy?: string;
  /** When the session last sent it a message (resuming it, or redirecting it while it ran). */
  resumedAt?: string;
  /** Short title of the task (the description it was launched with). */
  goal?: string;
  /** One sentence from the orchestrating session: what this agent must deliver. */
  summary?: string;
  state: AgentState;
  activity?: string;
  /**
   * Its activity is the tool call its adapter recorded ("Bash: npm test"), not words the session or
   * the adapter wrote: a page shows such a line only where the call itself helps.
   */
  activityIsCall?: boolean;
  /** When its last tool call was recorded. */
  activityAt?: string;
  /**
   * When its latest tool calls failed in a row, the last 10: a successful call ends the streak and
   * empties it, so several here mean the same thing keeps failing.
   */
  failedAt?: string[];
  /** The latest failed call of that streak, as its activity line reads ("Bash: npm test"). */
  failedWhat?: string;
  /**
   * Its latest tool call started work that runs on, or waited for it (a background command or agent,
   * a monitor, a wait): it is waiting on its own job, not quiet, until its next call.
   */
  waitsForJob?: boolean;
  /**
   * Set by the desk in `DeskState`, never stored: what a process of its checkout waits for now
   * (`machine-load`: it runs the load gate, src/project/busy.ts).
   */
  waitingFor?: WaitingFor;
  branch?: string;
  /**
   * Its branch is the one its adapter read checked out in its worktree, not one the session reported
   * (`agent-desk agent --branch`): it follows that worktree, and a reported one replaces it.
   */
  branchFromWorktree?: boolean;
  commit?: string;
  /** The linked git worktree its tool calls ran in, as its adapter saw them. */
  worktree?: string;
  /** Names of agents of the same session this one builds on or waits for. */
  after: string[];
  /**
   * The process its session ran in when it started, where it runs on: a session may go on in another process
   * meanwhile (resumed elsewhere). Absent on a record from before agents kept it: its session's process then.
   */
  process?: ProcessId;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  /** The tokens its requests used, every kind together (input, cache writes and reads, output). */
  tokens?: number;
  /** What those requests cost, when its adapter knows its model's prices. */
  costUsd?: number;
};

export type Check = { criterion: string; verification: string };

export type Result = {
  id: string;
  sessionId: string;
  title: string;
  summary: string;
  status: "ok" | "failed";
  at: string;
  url?: string;
  /** Image ids in the store, shown in this order. */
  images: { id: string; caption?: string }[];
  /** Two of `images` to compare with a slider. */
  compare?: { before: string; after: string };
  assumptions: string[];
  decisions: string[];
  checks: Check[];
  seenAt?: string;
};

export type Service = {
  id: string;
  sessionId: string;
  name: string;
  url: string;
  startedAt: string;
  /**
   * The desk found its port listening in the session's own processes (src/core/ports.ts): it is shown
   * only while it still listens there. Without it, a server the session named that the desk cannot
   * see (a container's port) is shown until the session stops it.
   */
  detected?: boolean;
};

/**
 * Why a command is suggested: the context is nearly full (`context-full`), or the prompt cache has
 * expired on a large context, so resuming rewrites all of it to the cache (`cache-cold`, decided by
 * the page as time passes, from `Metrics.coldResume`).
 */
export const SUGGESTION_REASONS = ["context-full", "cache-cold"] as const;
export type Suggestion = { reason: (typeof SUGGESTION_REASONS)[number]; command: string };
/**
 * What resuming a session costs once its prompt cache has expired: the command that starts its work
 * afresh instead, and what writing its whole context back to the cache costs at its model's price,
 * when its adapter knows that price.
 */
export type ColdResume = { command: string; costUsd?: number };

export type PlanWindow = { label: string; percent: number; resetsAt?: string };
/**
 * How a plan window fills by its reset: when it runs out (`fullAt`), or, for a long window, how full it
 * gets when that is 85% or more (`atReset`). `pace` is what the forecast follows: the last while
 * (`recent`, a short window), the window's own average so far (`window`), or the developer's usual pace
 * over the past windows weighed with this one (`usual`).
 */
export type PlanForecast = { label: string; percent: number; resetsAt: string; pace: "recent" | "window" | "usual" } & (
  | { fullAt: string; atReset?: never }
  | { atReset: number; fullAt?: never }
);

/** What a session's status line shows; every field is optional because providers differ. */
export type Metrics = {
  sessionId: string;
  at: string;
  model?: string;
  effort?: string;
  branch?: string;
  contextPercent?: number;
  contextTokens?: number;
  costUsd?: number;
  planWindows?: PlanWindow[];
  permissionMode?: string;
  cacheExpiresAt?: string;
  backgroundShells?: number;
  /** A terminal command worth running now, chosen by the provider's adapter; the page words the reason. */
  suggestion?: Suggestion;
  coldResume?: ColdResume;
};

/**
 * Who wrote a message of a session's conversation: the session, the developer, another session
 * (`peer`), or an agent of this session reporting to it (`agent`); the last two never speak for the developer.
 */
export const MESSAGE_AUTHORS = ["session", "developer", "peer", "agent"] as const;
export type MessageAuthor = (typeof MESSAGE_AUTHORS)[number];

/**
 * A terminal's input line as an adapter describes it, read from what the terminal shows: the one line
 * between two lines drawn of `rule`, starting with one of `marks` (followed by nothing but blanks or dim text
 * while it is empty); a prompt starting with one of `commands` runs a command of the tool instead of saying
 * something, and one whose last word starts with one of `completes` opens a completion menu that takes the
 * Enter meant to send it.
 */
export type TypedInput = { marks: string[]; rule: string; commands: string[]; completes: string[] };

/** One message of a session's conversation: a turn's last message, a reply, or what another session or an agent sent it. */
export type ConversationEntry = {
  id: string;
  sessionId: string;
  from: MessageAuthor;
  /** For `peer` and `agent` messages: the sender's name as its adapter knows it (the other session's, the agent's). */
  sender?: string;
  text: string;
  at: string;
  /** For the developer's messages: typed in the terminal or sent from the desk. */
  via?: "terminal" | "desk";
  /** Ids of images in the store attached on the desk. */
  images?: string[];
  /** For the developer's messages from the desk: when last edited, before it reached the session. */
  editedAt?: string;
  /** For the developer's messages from the desk: the id the page sent it with, which no later post of it delivers again. */
  sendId?: string;
  /**
   * For the developer's messages from the desk: not typed into the session's terminal as theirs because
   * its input line held text then, so it went as the desk's message (`Session.typedInput`).
   */
  lineBusy?: boolean;
  /**
   * For the developer's messages from the desk: typed into the session's terminal as theirs, but its input
   * line did not show it sent, so it may stand there unsent (`Session.typedInput`).
   */
  typedUnsent?: boolean;
  /** For the session's messages: written between its tool calls, not at the end of its turn. */
  step?: boolean;
  /**
   * Not a message: the session's context was compacted, done at `at`, with how it started (absent when
   * its start was not seen). Such an entry is the session's, with an empty text and nothing else.
   */
  compaction?: { trigger?: CompactionTrigger };
};

/** An answer from the desk waiting for its session; `message` when it answers no question the session asked, only carried by `questionId`. */
export type InboxEntry = {
  questionId: string;
  question: string;
  answer: string;
  at: string;
  images?: string[];
  message?: true;
  /** The developer's message in the session's conversation that shows it. */
  messageId?: string;
};

/**
 * An answer or message from the desk still in its session's inbox, not delivered yet: `messageId`, its
 * message in the conversation; `editable` when the developer may still edit or delete it (false while one device holds it
 * to edit or delete: it is still listed), `editedAt` when they did.
 */
export type Undelivered = { questionId: string; sessionId: string; messageId?: string; editable: boolean; editedAt?: string };

export type Seen = { since: string };

/** One checkout of a project's repository: the main one or a git worktree. */
export type Worktree = {
  path: string;
  /** Branch checked out, absent when detached. */
  branch?: string;
  head: string;
  /** Bytes on disk, everything under the path (build folders and dependencies included); absent until measured. */
  bytes?: number;
  /** When `bytes` was measured; sizes are re-measured less often than branches. */
  sizedAt?: string;
  main: boolean;
  /**
   * For non-main worktrees: whether its work is already in the main checkout's branch, its head an
   * ancestor of it or each of its commits matched there by a patch-equivalent one (`cherryPicked`).
   */
  merged?: boolean;
  /** Merged only through patch-equivalent commits (landed by cherry-pick): `git branch -d` refuses it. */
  cherryPicked?: boolean;
  /** Commits on this worktree's head with no patch-equivalent commit in the main branch, merges left out. */
  ahead?: number;
  /** Commits of the main branch not yet in this worktree's head. */
  behind?: number;
  /** Its branch's upstream (`origin/main`); absent when it has none (`noUpstream`) or is detached. */
  upstream?: string;
  /** Commits on its head not in its upstream; absent with `upstream` set when that ref is gone. */
  unpushed?: number;
  /** Its branch has no upstream configured. */
  noUpstream?: boolean;
  /** Files changed and not committed (staged, unstaged or untracked); 0 when clean. */
  dirty?: number;
  /** Its head commit's subject and commit time. */
  subject?: string;
  committedAt?: string;
  /** Live processes whose working folder is in this checkout (not a nested one), by command name. */
  busy?: string[];
  /** What failed while reading its git state, said instead of a guess. */
  error?: string;
};

/**
 * A branch an agent was said to work on that no checkout has: whether it exists, and where it stands
 * against the main branch when it does.
 */
export type BranchState = {
  name: string;
  exists: boolean;
  head?: string;
  merged?: boolean;
  cherryPicked?: boolean;
  ahead?: number;
  behind?: number;
  subject?: string;
  committedAt?: string;
  error?: string;
};

/** What a project's checkouts look like on disk, measured from outside the project. */
export type ProjectScan = {
  id: string;
  name: string;
  dir: string;
  /** The main checkout's branch, the one others are compared against. */
  baseBranch?: string;
  worktrees: Worktree[];
  /** Branches the project's agents were said to work on, checked out nowhere. */
  branches?: BranchState[];
  totalBytes: number;
  /** Total at the first scan of the day, to tell how much it grew today. */
  dayStart: { day: string; bytes: number };
  /** When git was read (branches, commits, changes); sizes carry their own time. */
  measuredAt: string;
  /** Files or folders that could not be measured, reported instead of skipped. */
  problems: string[];
};

/** Where one branch of a session's work stands: an agent's checkout or branch, or a checkout of its project. */
export type BranchRow = {
  /** The agent that works or worked on it: the session holding its record, and its name there. */
  agent?: { sessionId: string; name: string; goal?: string; state: AgentState };
  branch?: string;
  /** The checkout's folder; absent for a branch checked out nowhere. */
  path?: string;
  main?: boolean;
  /** The session itself works in this checkout. */
  session?: boolean;
  /** `found` in the last scan; `missing`: no such branch; `unread`: named after the last scan read git. */
  status: "found" | "missing" | "unread";
  head?: string;
  merged?: boolean;
  cherryPicked?: boolean;
  ahead?: number;
  behind?: number;
  upstream?: string;
  unpushed?: number;
  noUpstream?: boolean;
  dirty?: number;
  subject?: string;
  committedAt?: string;
  busy?: string[];
  error?: string;
};

/**
 * A session's branches as the last scan of its project read them (`checkedAt`): its agents' first,
 * then the project's other checkouts; `hidden` counts the merged, clean and idle ones left out, and
 * `gone` the finished agents whose branch or checkout no longer exists.
 */
export type SessionBranches = { sessionId: string; projectId: string; baseBranch?: string; checkedAt: string; rows: BranchRow[]; hidden: number; gone: number };

/** The mechanical half of a session's handoff, recorded by its adapter before its context is compacted. */
export type Handoff = { sessionId: string; at: string; trigger: CompactionTrigger; text: string };

/**
 * Work left for a new conversation of the project, as its adapter last read it: what it is about
 * (`title`, one line, absent when it says nothing), when it was written, until when it can be loaded
 * (the page hides it after), and the command that loads it in a new conversation.
 */
export type ResumeNote = { title?: string; writtenAt: string; expiresAt: string; command: string };

/**
 * A project's resume notes, newest first, as its adapter read them at `at`; `id` as `ProjectScan`'s.
 * `source` names the adapter's source that wrote it (an id it chooses): a record belongs to the
 * adapter that wrote it, and only that adapter replaces or removes it. Absent on records written
 * before the field; every write names it (`WrittenResumes`).
 */
export type ProjectResumes = { id: string; name: string; dir: string; source?: string; at: string; notes: ResumeNote[] };

/** A `ProjectResumes` as an adapter writes it: naming its source. */
export type WrittenResumes = ProjectResumes & { source: string };

/** A filesystem holding active projects that is running out of space. */
export type DiskWarning = { dir: string; projects: string[]; freeBytes: number; totalBytes: number };

/** What an agent's work waits for, besides other agents and its own jobs. */
export type WaitingFor = "machine-load";

/**
 * A reading of this machine past its limit (src/core/machine.ts): the 1-minute load above the core
 * count, the bytes of memory available under the floor, or the hottest thermal zone's °C at or above the ceiling.
 */
export type MachineWarning = { reading: "load" | "memory" | "temperature"; value: number; limit: number };

/** Rounds whose page is kept; every round's metadata is. */
export const REVIEW_ROUNDS_KEPT = 5;

export type ReviewProgress = { done: number; total: number };
/** `page`: the real path of the HTML file the round was published from, when it came from one. */
export type ReviewRound = { n: number; at: string; sessionId: string; bytes: number; page?: string };
/** `to`: the session it was delivered to, or null when its line was copied for another conversation. `note`: the developer's words sent after the line. */
export type ReviewSend = { at: string; to: string | null; round: number; progress?: ReviewProgress; note?: string };

/** An HTML page a session published for the developer to review or choose from, round after round. */
export type Review = {
  id: string;
  title: string;
  project: { name: string; dir: string };
  /** The session that published the latest round. */
  sessionId: string;
  /** Oldest first, at least one. */
  rounds: ReviewRound[];
  /** Parsed from the page's counter (`data-agent-desk-progress`). */
  progress?: ReviewProgress;
  /** Last change of its saved state, and whether it came from this computer or a tailnet device. */
  updatedAt?: string;
  updatedFrom?: "local" | "remote";
  /** The page has handed over the text it copies (`data-agent-desk-answers`). */
  hasSummary: boolean;
  sends: ReviewSend[];
  /** Last read through `agent-desk review <id>`. */
  collected?: { at: string; sessionId: string; round: number };
  /** When its latest round was first opened on the desk ("New" until then); a next round resets what counts. */
  openedAt?: string;
  /**
   * The developer wrote to the session in its terminal while it waited on this round, after opening it
   * on the desk, and did not send it: taken as their answer (probable), so the round leaves the desk;
   * a next round brings the review back. Written only once that round was opened (`openedAt`),
   * and never on a page that counts its marks (`progress`).
   */
  answered?: { at: string; round: number };
  /** Left the desk; the store keeps it. */
  closedAt?: string;
  /** Why it was closed, when whoever closed it said (one line). */
  closedReason?: string;
  /** The session that closed it with `agent-desk review <id> --close`; absent when closed on the desk or outside a session. */
  closedBy?: string;
  /**
   * Published from a page opened in the browser, under a title of its own, while its session had several
   * open reviews in the project whose latest round it published: their ids, as one of them may be what it
   * continues (the desk cannot tell which). The desk names those still open on its line.
   */
  mayContinue?: string[];
  /** The earlier rounds that have late answers (LateAnswers), oldest first. */
  late?: ReviewLate[];
};

/**
 * Round `round` has late answers, at revision `rev`, the last arrived `at`. `seenRev`: the revision the
 * session last got, sent from the desk or read with `agent-desk review` (`seenBy`, `seenAt`); the session
 * has not seen them while `rev` is past it.
 */
export type ReviewLate = { round: number; rev: number; at: string; seenRev?: number; seenAt?: string; seenBy?: "sent" | "read" };

/**
 * What a round's page changed after the round after it was published (a device offline, a frame still
 * showing it), kept apart from what the round held then: each key's last value (`null`: removed),
 * `cleared` when the page cleared its saved state first, and the text it copied (`""`: cleared).
 */
export type LateAnswers = { round: number; changes: Record<string, string | null>; cleared: boolean; summary?: string; rev: number };

/**
 * A review's saved state, kept apart from the review (it can be large): the page's localStorage and the
 * text it copied. `round`: the round it answers, as stored (an older store's file has none); a next
 * round starts empty.
 */
export type ReviewState = { data: Record<string, string>; summary?: string; rev: number; round?: number };

/** A project board's columns, in order (docs/board.md); `src/board/board.ts` reads and changes boards. */
export const BOARD_COLUMNS = ["Doing", "Waiting", "Todo", "Done"] as const;
export type ColumnName = (typeof BOARD_COLUMNS)[number];
export type Subtask = { text: string; done: boolean };
/** `id`: the card's id on its title line (CARD_ID, src/web/board-rules.js), absent on a card written by hand until the board's next write gives it one. */
export type Card = { id?: string; title: string; lock?: string; subtasks: Subtask[]; waits?: string; links: string[]; notes: string[] };
export type Column = { name: ColumnName; cards: Card[] };
/** Every column in BOARD_COLUMNS order, those the file lacks empty. */
export type Board = { title?: string; columns: Column[] };
/** A project's board as `agent-desk board show --json` and the desk's state give it: the one owner of that shape. */
export type BoardView = { project: string; exists: boolean } & Board;

/**
 * One change the developer made to a card in its window on the desk, as its notice tells it (src/board/diff.ts):
 * renamed; a subtask ticked, unticked, added, removed or reworded; what it waits for set (`now` absent: its waits
 * line gone, as an undo may leave it).
 */
export type CardChange =
  | { what: "renamed"; was: string; now: string }
  | { what: "ticked" | "unticked" | "subtaskAdded" | "subtaskRemoved"; subtask: string }
  | { what: "subtaskChanged"; was: string; now: string }
  | { what: "waits"; was?: string; now?: string };
export const CARD_CHANGES = ["renamed", "ticked", "unticked", "subtaskAdded", "subtaskRemoved", "subtaskChanged", "waits"] as const satisfies readonly CardChange["what"][];

/**
 * What the desk tells the session that held a card the developer moved or changed on the desk (src/board/notice.ts):
 * the column the card was in before the first move not yet told (`from`), where it is now (`to`) and, in
 * Waiting, what it waits for; `at`, the latest move or change. `card`: its title as the desk last wrote it; `id`,
 * its id, the key the notice is kept under once the card has one. `edits`: the changes made in its window not
 * told yet, oldest first (`more`: earlier ones were dropped, past the most a notice keeps). `yours`: in Doing or
 * Waiting, the card is locked by the session; in Todo or Done, the desk released it from the session and no other
 * has held it since (the desk's next move to Doing or Waiting locks it for the session again). `gone`: the desk
 * then took the card off the board, so the notice is kept apart from its card (a card added under its title later
 * is another card). Never an inbox entry: it wakes no session.
 */
export type BoardNotice = { sessionId: string; project: string; card: string; id?: string; from: ColumnName; to: ColumnName; yours: boolean; waits?: string; edits?: CardChange[]; more?: true; gone?: CardGone; at: string };

/**
 * «Edit file» (src/board/file-edit.ts): an answer the developer gives on one line of a question: "keep", this line keeps the id two lines carry; "id", the
 * card is the one that lost its id; "new", it is a new card; "title", the id is part of its title; "remove", it goes.
 */
export const FILE_ANSWERS = ["keep", "id", "new", "title", "remove"] as const;
export type FileAnswer = (typeof FILE_ANSWERS)[number];
/** An answer on line `line` (from 1) of the text saved, to the question about the id `id` there. */
export type FileChoice = { line: number; id: string; answer: FileAnswer };

/**
 * A question saving asks first, its lines from 1 in the text saved: `twin`, an id two or more lines carry, which one
 * keeps (`keeps`), the others becoming new cards; `lost`, a card written without its id whose title a card of the text
 * read had, with an id no line carries now: that card (`id`) or a new one (`new`, the other then deleted); `foreign`, an
 * id the board never gave, or (`archived`) one a card of its archive carries: part of the card's title, which gets an id
 * of its own (`title`), or taken off (`remove`). Nothing is renumbered without an answer.
 */
export type FileQuestion =
  | { kind: "twin"; id: string; title: string; lines: number[]; keeps?: number }
  | { kind: "lost"; id: string; title: string; line: number; answer?: "id" | "new" }
  | { kind: "foreign"; id: string; title: string; line: number; archived?: true; answer?: "title" | "remove" };

/**
 * What saving does to a card: `changed`, a card of the text read (by its id) moved (`from`, `to`), changed (`edits`),
 * locked or unlocked (`locks`, the sessions its lines named before and after), put elsewhere among the cards of its
 * column (`reordered`), or with other lines changed (`lines`: notes, links, its subtasks' order, the lines' form);
 * `new`, a card that gets its id at the save; `back`, one carrying an id the board gave that no line of the text read
 * carries; `deleted`, a card of the text read whose lines are gone. `lock`: the session its lines name.
 */
export type FileChange =
  | { kind: "changed"; id: string; title: string; from: ColumnName; to: ColumnName; edits: CardChange[]; lock?: string; locks?: { was?: string; now?: string }; reordered?: true; lines?: true }
  | { kind: "new"; title: string; column: ColumnName; line: number }
  | { kind: "back"; id: string; title: string; column: ColumnName; line: number }
  | { kind: "deleted"; id: string; title: string; column: ColumnName; lock?: string };

/** What saving the text does (`changes`, in the text's order, the deleted last) and what it asks first (`questions`). */
export type FileReview = { changes: FileChange[]; questions: FileQuestion[] };

/** How the desk takes a card off its board: deleted, or archived (a Done card, to the board's archive). */
export const CARD_GONE = ["deleted", "archived"] as const;
export type CardGone = (typeof CARD_GONE)[number];

/**
 * How many cards a board's archive holds (`archived`: 0 when it has none), or why it could not be read
 * (`archiveUnreadable`, also in `problems`): an archive that cannot be read is never counted as empty.
 */
export type BoardArchive = { archived: number } | { archiveUnreadable: string };

/**
 * A card of a board's archive as the desk lists it: `at`, its place among the archive's cards (from 0), and `sha`,
 * the sha256 of its lines as written, by which, with its title, a restore names it (the archive may hold twins).
 * It carries no lock: nobody holds an archived card.
 */
export type ArchivedCard = Omit<Card, "lock"> & { at: number; sha: string };

/**
 * A card a change of board.md outside the desk took away (owner's decision, step 2): its id was on the board the
 * desk last wrote and is now neither on it nor in its archive. It counts as deleted, and the desk keeps its notice
 * until the developer answers (put it back, or it is deleted). `column`: where it was; `at`: when board.md was
 * changed (its mtime as read).
 */
export type LostCard = { id: string; title: string; column: ColumnName; at: string };

/**
 * A lost card as the store keeps it until the developer answers: `lines`, the lines of every card that carried its id
 * as the desk last wrote them, all that putting it back restores; `from`, the sha256 of that text (board.last); `kept`,
 * the file of the board's outside/ that text was copied to, when it was (pruned with the oldest, it may be gone since).
 */
export type BoardLoss = LostCard & { project: string; lines: string; from: string; kept?: string };

/** An id two or more cards of a board carry (a hand edit copied a line): `lines`, their title lines (from 1), in the board's order. */
export type TwinId = { id: string; lines: number[] };

/**
 * What a board's ids say (step 2), beside its cards: `boardId`, its own id (absent until its first write makes
 * board.json); `lost`, the cards hand edits took away still waiting for the developer's answer; `twins`, the ids
 * two cards carry, which only the commands naming them refuse; `foreign`, ids written on it by hand that the board
 * never gave: the developer chooses whether each is the card's id or part of its title.
 */
export type BoardIds = { boardId?: string; lost: LostCard[]; twins: TwinId[]; foreign: string[] };

/** What a board's ids say (BoardIds), or why they could not be read (`idsUnreadable`: board.json, board.last or history.jsonl refused; also in `problems`), its cards shown all the same. */
export type BoardIdsRead = BoardIds | { idsUnreadable: string };

/** When each card's note was last written (ms, by card id; a card with no note left out), or why that could not be read (`notesUnreadable`, also in `problems`). */
export type BoardNotesRead = { notes: Record<string, number> } | { notesUnreadable: string };

/**
 * A project's board (docs/board.md) as `agent-desk board show --json` gives it, without its file:
 * `updatedAt`, the file's mtime, with its archive (BoardArchive) and what its ids say (BoardIds); or `unreadable`, why it could not be read
 * (also in `problems`).
 */
export type DeskBoard = (BoardView & { exists: true; updatedAt: string } & BoardArchive & BoardIdsRead & BoardNotesRead) | (BoardView & { exists: false }) | { project: string; unreadable: string };

/** A project the developer closed on the desk, by the name its sessions and its board give it, and when. */
export type ClosedProject = { name: string; closedAt: string };

/** What the page receives: the store, plus what only the machine can tell. */
export type DeskState = {
  sessions: Session[];
  questions: Question[];
  agents: Agent[];
  results: Result[];
  services: Service[];
  metrics: Metrics[];
  seen: Seen | undefined;
  /** Store files that could not be read, shown on the page instead of being skipped silently. */
  problems: string[];
  now: string;
  /** Sessions still marked running whose process has disappeared. */
  gone: string[];
  /** Plan windows that fill before they reset at the recent pace. */
  planForecasts: PlanForecast[];
  /** Sessions with a listener waiting for answers from the desk right now. */
  listening: string[];
  /** Of those, the sessions whose listener still reads how the checks of their turn's end ended. */
  checking: string[];
  /** The permission prompts and dialog questions (ids) a listener waits for: only those take an answer from the desk. */
  awaited: string[];
  /** What the desk sent that its session has not taken yet; a message from the desk absent here was delivered. */
  undelivered: Undelivered[];
  disk: DiskWarning[];
  /** This machine's readings past their limits; empty while it is healthy. */
  machine: MachineWarning[];
  projects: ProjectScan[];
  reviews: Review[];
  /** Only a round published at or after this time calls the developer while unopened (reviewNeedsYou). */
  reviewAlertsSince: string;
  /** Projects with work left for a new conversation; a note past its `expiresAt` is not shown. */
  resumes: ProjectResumes[];
  /** Each running session's branches, from its project's last scan. */
  branches: SessionBranches[];
  /** Every board under the boards root and the board of each project the sessions work in (`project.name`), by name; none for a name no board can have, nor for a closed project. */
  boards: DeskBoard[];
  /** The projects closed now (`closedNow`), latest first: the page shows them only in its Closed list, its history and its search. */
  closedProjects: ClosedProject[];
  /** Running sessions that worked without a card (`workedWithoutCardAt`) and whose board, read now, still shows none locked by them. */
  noCard: string[];
  /** Changes when the server restarts; the page reloads itself to pick up new code. */
  build: string;
};

/** What /api/history serves: the agents that finished and the questions closed, and their version. */
export type DeskHistory = { agents: Agent[]; questions: Question[]; version: string };
/** What /api/state serves: the desk without its history, and the version of the history to fetch with it. */
export type LiveState = DeskState & { history: string };
