// @ts-check
// Every string the desk itself shows. Session text never goes here: it is data, shown as text.

/** @param {number} n @param {string} one @param {string} many */
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const NOW = "now";
/** How long ago, of a time said as `ago` says it: "3 min ago", and "just now" under a minute. @param {string} t */
const past = (t) => (t === NOW ? "just now" : `${t} ago`);
/** A question of a review page as the desk names it: the options outside any question have no name. @param {string} name */
const questionName = (name) => (name ? `«${name}»` : "the options outside any question");
/** Questions not decided, named, and how many more besides. @param {string[]} names the first ones, in the page's order @param {number} count all of them */
const notDecided = (names, count) => `Not decided yet: ${names.map(questionName).join(", ")}${count > names.length ? ` and ${count - names.length} more` : ""}.`;
/** @param {number} c */
const contextAt = (c) => `Context ${Math.round(c)}%`;
/** A cost in US dollars, to the cent; one under half a cent is not shown as nothing. @param {number} v */
const usd = (v) => (v > 0 && v < 0.005 ? "<$0.01" : `$${v.toFixed(2)}`);
/** @param {number} n */
const tokens = (n) => `${n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : n} tokens`;
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** What resuming over a cold cache costs: its price when known, else the tokens it rewrites. @param {Metrics} m */
const resuming = (m) => (m.coldResume?.costUsd !== undefined ? `≈ ${usd(m.coldResume.costUsd)}` : `rewrites ${tokens(m.contextTokens ?? 0)}`);
const DICTATE_HOW = "tap, speak, then tap ✓; the text goes in the box, not sent";
/** @typedef {import("../core/protocol.ts").CompactionTrigger} CompactionTrigger */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @type {Record<CompactionTrigger, string>} */
const compactionHow = { manual: "manual", auto: "automatic" };
/**
 * What the bar says of one kind of edit of a board where every kind says the same in its own words: the board
 * was not as the page saw it (`changed`, `shownNow`) or was busy (`notDone`; `notUndone`, at its undo), its undo
 * came after another change (`undoRefused`, `byHand`), and what else stopped it (`failed`) or its undo (`failedBack`).
 * @typedef {object} EditText
 * @property {(project: string, title: string) => string} changed
 * @property {string} shownNow
 * @property {(title: string) => string} notDone
 * @property {(title: string) => string} notUndone
 * @property {(project: string) => string} undoRefused
 * @property {(title: string) => string} byHand
 * @property {(title: string) => string} failed
 * @property {(title: string) => string} failedBack
 */

export const TEXT = {
  appName: "Agent Desk",
  locale: "en-GB",
  projectsLabel: "Project",
  allProjects: "All",
  /** The filter on a phone: one button, and the list it opens. */
  projectsMenu: {
    all: "All projects",
    /** What its button shows with several chosen: how many, their names being in the list and over the board. @param {number} n */
    several: (n) => `${n} projects`,
    /** Its button as a screen reader says it. @param {string} shown what it shows @param {string[]} names the projects chosen, when several */
    title: (shown, names) => `${shown} shown${names.length > 1 ? `: ${names.join(", ")}` : ""}`,
  },
  /** @param {number} n what waits for the developer in projects the filter does not show */
  waitingElsewhere: (n) => `+${n} in other projects`,
  theme: { auto: "Auto", light: "Light", dark: "Dark" },
  display: {
    title: "Display",
    theme: "Theme",
    text: "Text size",
    /** @param {string} size */
    sizes: (size) => `${size[0]?.toUpperCase()}${size.slice(1)} text`,
  },
  /** @param {number} n */
  nOptions: (n) => plural(n, "option", "options"),

  /** @param {number} m */
  quietFor: (m) => `no activity for ${m} min`,
  sessionLine: {
    /** @param {number} working @param {number} done */
    agents: (working, done) => [working && `${working} agent${working === 1 ? "" : "s"} working`, done && `${done} done`].filter(Boolean).join(" · "),
  },
  /** @param {number} n */
  checkReopened: (n) => (n === 1 ? "A check sent it back to work" : `A check sent it back to work ${n} times`),
  /** @param {number} n */
  failingCalls: (n) => `${n} failed calls in a row`,
  /** @param {string} call */
  lastFailed: (call) => `Last failed: ${call}`,
  /** @param {string} where */
  reminder: (where) => `Still waiting for you: ${where}`,
  /** @param {string} what @param {string} where */
  failedAlert: (what, where) => `Failed in ${where}: ${what}`,
  /** The chip over a cold cache on a large context: a new session goes on from the card's note. @param {Metrics} m */
  continueNew: (m) => `Cold cache ${resuming(m)} · Continue in a new session`,
  /** @param {Metrics} m */
  continueNewHint: (m) => `Its prompt cache has expired: resuming writes its whole context to the cache again (${resuming(m)}). A new session going on from its card's note costs less.`,
  /** @param {string} label @param {number} v @param {string} at when it resets, as a clock time */
  planChip: (label, v, at) => `${label} limit ${Math.round(v)}%${at ? ` · resets ${at}` : ""}`,
  kinds: { question: "Question", permission: "Permission", waiting: "Your turn", check: "Check failing", dismissed: "Dismissed", result: "Result", failed: "Failed", review: "Review" },
  /** @param {string} t */
  askedAt: (t) => `Asked at ${t}`,
  goTo: "Go to session",
  /** @param {string} where */
  goToTitle: (where) => `Brings the terminal of ${where} to the front`,
  /** @param {string} terminal */
  noLink: (terminal) => `Cannot bring a "${terminal}" terminal to the front; find it by hand`,
  noTerminal: "This session did not say which terminal it runs in",
  remoteNoLink: "Opened from another device: answer here, or go to the computer",
  dismissResult: "Seen, take it off the board",
  now: NOW,
  next: "Next",
  unfoldMessage: "Show the whole message",
  foldMessage: "Show less",
  pickSeveral: "Pick one or more",
  group: {
    /** @param {number} i @param {number} n */
    part: (i, n) => `Question ${i + 1} of ${n}`,
    /** @param {number} n @param {number} answered */
    waits: (n, answered) =>
      answered >= n ? `All ${n} answered.` : answered ? `${answered} of ${n} answered: its terminal waits for ${n - answered === 1 ? "the last one" : `the other ${n - answered}`}.` : `Asked together: its terminal waits for all ${n} answers.`,
  },
  // Placeholders fit one line of a phone's box: the options above say the rest.
  answerPlaceholder: "Or your own answer…",
  replyPlaceholder: "Type your next instruction…",
  workingPlaceholder: "Write to it while it works…",
  sendHintWorking: "It reaches this session at its next step, exactly as written, as if typed in its terminal.",
  send: "Send to the session",
  /** Its word on the button beside its icon; the button's name stays `send`. */
  sendWord: "Send",
  sending: "Sending…",
  sendKeys: "Enter sends, Shift+Enter adds a line.",
  optionKeys: "1–9 picks, Enter sends.",
  /** @param {string} option */
  answerWith: (option) => `Answer: ${option}`,
  sendHint: "It reaches this session exactly as written.",
  notListening: "This session is not listening for answers right now: answer in its terminal.",
  notListeningShort: "Answer in its terminal",
  workingNoMessages: "At work: use its terminal",
  attachImage: "Attach images",
  pasteImages: "Paste images to attach them.",
  attachedImage: "Attached image",
  imageDeleted: "Image deleted",
  removeImage: "Remove this image",
  attaching: "Attaching",
  /** @param {number} n */
  tooManyImages: (n) => `At most ${n} images per message; the rest were left out.`,
  /** @param {string} name @param {string} type */
  unreadableImage: (name, type) => `${name}: this browser cannot read ${type || "its type"}; attach it as PNG or JPEG`,
  /** @param {string} name @param {string} type */
  unconvertedImage: (name, type) => `${name}: this browser could not convert it to ${type}; attach it as PNG or JPEG`,
  /** @param {string} name @param {number} mb the most the store keeps */
  tooLargeImage: (name, mb) => `${name}: larger than ${mb} MB, the most the desk keeps; attach a smaller image`,
  /** @param {string} name @param {number} mb the most the store keeps */
  tooLargeConverted: (name, mb) => `${name}: larger than ${mb} MB, the most the desk keeps, even as a JPEG; attach a smaller image`,
  /** @param {string} name @param {string} why */
  fileNotRead: (name, why) => `${name}: could not be read (${why}); attach it again`,
  /** @param {string} names */
  notImages: (names) => `${names}: not an image, left out`,
  permission: {
    allow: "Allow",
    deny: "Deny",
    reason: "Reason for denying (optional)",
    hint: "Allow lets it run now. Deny stops it, with the reason written here if there is one.",
    keys: "Enter denies with this reason.",
    allowedLine: "Allowed",
    deniedLine: "Denied",
  },
  dismiss: "Dismiss",
  dismissTitle: "Take it off the board without answering",
  answered: "Answered",
  /** @param {string} where */
  newQuestion: (where) => `New question in ${where}`,
  /** @param {string} where @param {number} round */
  newReview: (where, round) => (round > 1 ? `Review round ${round} from ${where}` : `New review from ${where}`),
  markUnread: "Mark unread",
  markUnreadHint: "Keep it as a new message until you open it again",
  /** @param {string} names */
  waits: (names) => `waits for ${names}`,
  waitsForMachine: "waits for the machine's load to drop",
  flow: "Flow",
  /** @param {string} t how long its context has been compacting */
  compactingFor: (t) => `Compacting…${t && t !== NOW ? ` · ${t}` : ""}`,
  /** @param {string} t */
  conversation: {
    whileWorking: "sent while it worked",
    lineBusy: "not typed in its terminal: its input line held unsent text",
    /** Said on the message, or on the status line naming its session. @param {string} [session] */
    typedUnsent: (session) => `Typed in ${session ? `${session}'s` : "its"} terminal, but it may stand there unsent: look at that terminal; the desk does not send it again`,
    /** @param {number} n @param {number} agents */
    steps: (n, agents) => `${n === 1 ? "1 message" : `${n} messages`} while it worked${agents ? ` · ${agents === 1 ? "1 agent" : `${agents} agents`}` : ""}`,
    /** An activity line's summary: the agents' reports and the messages written between tool calls it gathers. @param {number} reports @param {number} messages */
    activity: (reports, messages) => [reports && (reports === 1 ? "1 agent report" : `${reports} agent reports`), messages && (messages === 1 ? "1 message" : `${messages} messages`)].filter(Boolean).join(" · "),
    foldAsk: "Fold it away; it stays open on the desk",
    unfoldAsk: "Show it",
    /** @param {number} i @param {number} n */
    askOf: (i, n) => `${i} of ${n}`,
    working: "Its reply appears here when the turn ends. To write to it while it works, use its terminal.",
    /** @param {string} t */
    workingFor: (t) => (t && t !== NOW ? `Working for ${t}` : "Working"),
    /** @param {string} time @param {CompactionTrigger | undefined} trigger */
    compacted: (time, trigger) => `Context compacted · ${time}${trigger ? ` (${compactionHow[trigger]})` : ""}`,
    /** @param {number} n */
    agentsAtWork: (n) => `Its turn ended; ${n === 1 ? "1 agent is" : `${n} agents are`} still at work`,
    checking: "Its checks run again on the end of its turn",
    you: "You",
    youDesk: "You, from the desk",
    /** @param {string} [name] */
    fromPeer: (name) => (name ? `From ${name}` : "From another session"),
    /** @param {string} [name] */
    fromAgent: (name) => (name ? `Agent report: ${name}` : "Agent report"),
    delivered: "Delivered",
    /** On the desk, not taken by its session yet. */
    waiting: "Sent: the session takes it at its next step",
    /** @param {string} error */
    notSent: (error) => `Not sent: ${error}`,
    interrupted: "the page closed before the desk answered",
    retry: "Retry",
    edit: "Edit",
    showEarlier: "Earlier in this session",
    hideEarlier: "Hide earlier messages",
    none: "Nothing earlier recorded.",
    toEnd: "Go to the latest message",
  },
  sent: {
    copy: "Copy",
    edit: "Edit",
    delete: "Delete",
    correct: "Send correction",
    edited: "edited",
    actions: "What to do with this message",
    read: "The session already read it: it can no longer change",
    // The state does not tell these apart: a held entry is listed not editable until it is let go.
    fixed: "It cannot change now: it answers a permission, a dialog or a review, or another device is changing it",
    noBox: "From its conversation, once no question waits",
    editTitle: "Edit message",
    cancel: "Cancel",
    save: "Save",
    empty: "Empty: use Delete to remove it",
    busy: "Being changed on another device, or taken by the session, right now: try again in a moment",
    unsure: "Not known yet whether the session took it: try again in a moment",
    deleteWhy: "The session will never see it.",
    deleteConfirm: "Delete message",
    correctionTo: "Correction to",
    /** What the reply box's correction shows after "Correction to"; the message sent starts with both. @param {string} original */
    quoted: (original) => `«${original}»:`,
    /** The message a correction sends, exactly as its quote and box show it. @param {string} original @param {string} text */
    correction: (original, text) => (text ? `Correction to «${original}»: ${text}` : `Correction to «${original}»:`),
    dropCorrection: "Drop the correction",
    raced: "It reached the session before your change: what you wrote goes as a correction.",
    racedNoBox: "It reached the session before your change: send what you wrote as a correction from its conversation.",
    racedAway: "It reached the session before your change: what you wrote waits as a correction in its conversation.",
  },
  swipe: {
    /** @param {string} name */
    next: (name) => `${name} ›`,
    /** @param {string} name */
    previous: (name) => `‹ ${name}`,
  },
  find: {
    open: "Find in the conversation",
    label: "Find in the conversation",
    placeholder: "Find…",
    /** @param {number} i @param {number} n */
    of: (i, n) => `${i} of ${n}`,
    none: "No matches",
    older: "Earlier match",
    newer: "Later match",
    close: "Close the search",
  },
  control: {
    compact: "Compact",
    /** What /compact types with it, said under the facts while Compact asks. @param {string} instructions */
    compactHint: (instructions) => `with: ${instructions}`,
    interrupt: "Interrupt",
    interruptHint: "Sends Esc to its terminal: it stops what it is doing and waits for you",
    dialog: "Dialog option:",
    attach: "Open its terminal from another one, over SSH too:",
    /** @param {string} what */
    confirm: (what) => `Send ${what}?`,
    /** The accessible name of /compact with instructions; its tooltip, then their own row, say which. */
    compactWith: "/compact with the session's suggested instructions",
    /** What a confirmed control shows on itself: on its way, then how it went. */
    fired: { sending: "Sending…", sent: "Sent", failed: "Not sent" },
    /** The mark of a command the desk already typed, until the session's next turn ends. @param {string} when */
    sentMark: (when) => `Sent ${when}`,
    /** @param {string} when */
    sentMarkHint: (when) => `Already sent from the desk (${when}): it shows until the session's next turn ends`,
    shellRun: "Run in its terminal…",
    shellClickTwice: "or double-click the command",
    shellTapTwice: "or tap the command twice",
    shellHint: "Types this line into the session's terminal: its ! prefix runs it in the shell, outside the session's permissions",
    shellConfirm: "Run this line in the session's terminal?",
    shellCheck: "Its ! prefix runs it in the shell, outside the session's permissions: read all of it first.",
    shellNotAscii: "Each character outside ASCII shows its code after it: some look like others.",
    shellGo: "Run",
    shellCancel: "Cancel",
    /** Why a `! ` block of the reply does not run from the desk. */
    blocked: {
      tmux: "This session is not in tmux, so the desk cannot type into it",
      tmuxHow: "Start the session inside tmux to run commands from the desk (see the README's tmux section).",
      /** @param {number} max */
      long: (max) => `It is longer than ${max} characters`,
      spaces: "It has two spaces in a row",
      hidden: "It has a character the desk cannot type",
      end: "It ends in “;” or “\\”, which the terminal would not take as typed",
      ended: "The session has ended",
      gone: "Its process is gone",
      waiting: "The session is not waiting for you",
      checking: "Its checks are still running",
    },
    /** A key short enough that "Send" would double its button, and what is asked by its own name. @param {string} what */
    confirmShort: (what) => `${what}?`,
    end: "End session",
    endConfirm: "End the session?",
    endHint: "End session stops its process, as closing its terminal would.",
    /** What End says once the session was asked to end. */
    ending: "Asked to end",
    forget: "Forget",
    forgetConfirm: "Forget it?",
    forgetHint: "Takes it off the desk now: what it still asks is dismissed",
  },
  /** @param {string} type */
  agentType: (type) => `${type} agent`,
  /** @param {number} n */
  agentsN: (n) => plural(n, "agent", "agents"),
  /** A session's agents that may need a look, counted, beside how it stands. */
  agentsTrouble: {
    /** @param {number} n */
    failed: (n) => `${plural(n, "agent", "agents")} failed`,
    /** @param {number} n */
    blocked: (n) => `${plural(n, "agent", "agents")} blocked`,
    /** @param {number} n */
    stuck: (n) => `${plural(n, "agent", "agents")} may be stuck`,
  },
  agentsUnfold: "Show each agent with its time",
  agentsFold: "Fold the agents into one line",
  /** @param {string} what */
  now_: (what) => `now: ${what}`,
  /** @param {string} state @param {string} doing */
  stateLine: (state, doing) => (state && doing ? `${state}: ${doing}` : state || doing),
  /** @param {string} t */
  tookFor: (t) => `took ${t}`,
  timeline: {
    /** @param {string} t */
    now: (t) => `now ${t}`,
    /** @param {string} t */
    ended: (t) => `ended ${t}`,
    /** @param {string} from @param {string} to */
    bar: (from, to) => `${from} → ${to}`,
  },
  state: { needs: "Needs you", working: "Working", waiting: "Waiting on its job", blocked: "Blocked", idle: "Idle", done: "Done", failed: "Failed" },
  sessionWorking: "The session is working",
  failedAgent: "failed",
  context: contextAt,
  /** @param {number} failed @param {number} total @param {string} why */
  notSeen: (failed, total, why) => `${failed} of ${plural(total, "result", "results")} could not be marked seen: ${why}`,
  /** @param {number} total */
  seenUnknown: (total) => `The desk did not say which of ${plural(total, "result", "results")} it marked seen; what is still new stays listed.`,
  /** @param {string} free @param {string} projects */
  disk: (free, projects) => `Disk: ${free} free (${projects})`,
  machine: {
    /** @param {number} load @param {number} cores */
    load: (load, cores) => `Load: ${load}, above its ${cores} cores`,
    /** @param {string} free @param {string} floor */
    memory: (free, floor) => `Memory: ${free} free, under ${floor}`,
    /** @param {number} c @param {number} limit */
    temperature: (c, limit) => `Temperature: ${c} °C, at or above ${limit} °C`,
  },
  limitForecast: {
    pace: { recent: "at this pace", window: "at its pace so far", usual: "at your usual pace" },
    /** @param {string} label @param {string} pace @param {string} out @param {string} reset clock times */
    out: (label, pace, out, reset) => `${label} limit: ${pace}, out around ${out} (resets ${reset})`,
    /** @param {string} label @param {string} pace @param {number} v @param {string} reset a clock time */
    high: (label, pace, v, reset) => `${label} limit: ${pace}, about ${v}% by its reset ${reset}`,
  },
  /** @param {number} n */
  problems: (n) => plural(n, "unreadable file", "unreadable files"),
  /** What the developer wrote and did not send, whose box is gone, in the alerts menu. */
  unsent: {
    title: "Unsent text",
    gone: "What you were writing has no box any more: it waits in the bell's menu, under Unsent text",
    /** @param {string} question */
    answer: (question) => `Answer to «${question}»`,
    /** @param {string} session */
    message: (session) => `Message to ${session}`,
    /** @param {string} message */
    edit: (message) => `Change to your message «${message}»`,
    /** @param {string} card */
    waits: (card) => `What «${card}» waits for`,
    /** @param {string} review */
    note: (review) => `Note with the review «${review}»`,
    replies: "Saved replies, changed elsewhere since",
    unknown: "Written for something no longer on the desk",
    copy: "Copy",
    discard: "Discard",
    discardConfirm: "Discard it?",
  },
  /** The warnings about the machine, the plan and the projects, in the alerts menu. */
  warnings: {
    title: "Warnings",
    /** @param {number} n */
    count: (n) => plural(n, "warning", "warnings"),
  },
  /** @param {string} name @param {string} size @param {number} merged @param {string} reclaim */
  worktreeChip: (name, size, merged, reclaim) => `${name}: ${size} in worktrees${merged ? ` · ${merged} merged (${reclaim})` : ""}`,
  /** @param {number} n @param {string} size @param {number} merged */
  worktreeLine: (n, size, merged) => `${plural(n, "checkout", "checkouts")} · ${size}${merged ? ` · ${merged} already merged` : ""}`,
  worktrees: {
    title: "Worktrees",
    /** @param {string} size @param {string} grew @param {string} t */
    summary: (size, grew, t) => `${size} on disk${grew ? ` · ${grew} more than this morning` : ""} · measured ${past(t)}`,
    /** @param {string} base @param {number} n @param {string} size */
    merged: (base, n, size) => `Already in ${base}, safe to remove · ${n} · ${size}`,
    /** @param {number} n */
    open: (n) => `Not merged yet · ${n}`,
    main: "Main checkout",
    /** @param {number} n */
    ahead: (n) => plural(n, "commit ahead", "commits ahead"),
    detached: "detached",
    picked: "landed by cherry-pick",
    notMeasured: "not measured yet",
    copyCleanup: "Copy the commands to remove them and their branches",
    cleanupNote: "The desk never removes anything: paste them in a terminal if you agree. A checkout with changes, or one that moved since, is kept, and its line says so.",
    /** What a copied cleanup line prints when the checkout moved since the scan. @param {string} path @param {string} head */
    kept: (path, head) => `kept ${path}: its HEAD or branch is no longer at ${head.slice(0, 12)}, which the scan found merged`,
  },
  branches: {
    title: "Branches",
    /** @param {string} t */
    read: (t) => `read from git ${past(t)}`,
    /** @param {string} t */
    stale: (t) => `read from git ${t} ago · may have changed since`,
    main: "main checkout",
    you: "this session",
    /** @param {string} head */
    detached: (head) => `detached at ${head}`,
    clean: "clean",
    /** @param {number} n */
    changed: (n) => plural(n, "changed file", "changed files"),
    merged: "merged",
    picked: "landed by cherry-pick",
    pickedNote: "Each of its commits is in the main branch as a copy with the same changes",
    /** @param {number} n */
    unpushed: (n) => `↑${n} not pushed`,
    /** @param {number} n @param {string} upstream */
    unpushedTo: (n, upstream) => `${plural(n, "commit", "commits")} not pushed to ${upstream}`,
    /** @param {string} upstream */
    upstreamGone: (upstream) => `upstream ${upstream} gone`,
    noUpstream: "no upstream",
    /** @param {string} names */
    inUse: (names) => `in use: ${names}`,
    /** @param {string} subject @param {string} t */
    last: (subject, t) => `«${subject}» · ${past(t)}`,
    /** @param {number} ahead @param {number} behind @param {string} base */
    counts: (ahead, behind, base) => `${plural(ahead, "commit", "commits")} ahead of ${base}, ${behind} behind`,
    missing: "branch not found",
    gone: "checkout gone",
    unread: "not read yet",
    /** @param {string} why */
    error: (why) => `git could not be read: ${why}`,
    /** @param {number} n */
    hidden: (n) => `${plural(n, "more checkout", "more checkouts")} merged, clean and idle`,
    /** @param {number} n */
    goneAgents: (n) => `${plural(n, "finished agent", "finished agents")}: branch already gone, integrated or deleted`,
  },
  dictation: {
    start: `Dictate: ${DICTATE_HOW}`,
    starting: "Starting the microphone…",
    stop: "Stop and write it in the box",
    transcribing: "Transcribing…",
    startOnCpu: `Dictate, slowly for now (the speech engine runs on the CPU, not the GPU; restarting this computer usually brings it back): ${DICTATE_HOW}`,
    transcribingOnCpu: "Transcribing on the CPU, slowly…",
    cancel: "Cancel dictation: nothing goes in the box",
    nothing: "Nothing was heard: try again closer to the microphone",
    denied: "This page may not use the microphone: allow it in the browser's settings for this site",
    noMic: "No microphone found on this device",
    forgotten: "The browser is asking for the microphone again: to stop it asking, choose to remember the decision for good in its prompt, or allow it in this site's settings",
    /** @param {string} why */
    failed: (why) => `Dictation failed: ${why}`,
    /** @param {string} text */
    kept: (text) => `Transcribed, and kept in its box: ${text}`,
    /** @param {number} s */
    longest: (s) => `Stopped at ${Math.round(s / 60)} min, the longest a recording runs`,
    gone: "Nothing was recorded: its box closed before the microphone started",
    /** @param {number} s */
    slowStart: (s) => `The microphone did not start within ${s} s: tap the mic to try again`,
    /** @param {number} s */
    noAnswer: (s) => `the desk did not answer within ${s} s`,
  },
  replies: {
    row: "Saved replies",
    /** @param {string} reply */
    use: (reply) => `Send “${reply}”; hold or right-click to edit it first`,
    edit: "Edit replies",
    add: "Save replies…",
    title: "Saved replies",
    /** @param {number} max @param {number} chars */
    lead: (max, chars) => `One per line, up to ${max}, each up to ${chars} characters. A tap sends one as written; a long press or right-click puts it in the box to change first.`,
    field: "Replies",
    placeholder: "go on\ncommit and push\nreview it with a subagent",
    /** @param {string} why */
    unreadable: (why) => `The replies saved before could not be read (${why}): saving replaces them.`,
    /** @param {string} why */
    notSaved: (why) => `The saved replies were not saved: ${why}`,
    cancel: "Cancel",
    save: "Save",
    saving: "Saving…",
  },
  offline: {
    title: "Offline",
    /** @param {string} at */
    updated: (at) => `last update ${at}`,
    answer: "Offline: it can be sent once the desk answers again.",
    placeholder: "Offline",
    desk: "No connection to the desk: is \"agent-desk serve\" still running?",
    device: "This device has no connection.",
    refused: "This device is not allowed on this desk: sign in to Tailscale with the owner's account.",
    computer: "Can't reach the computer: it may be off or asleep, or Tailscale may be off on this device.",
    reconnect: "Reconnect",
    reconnectTitle: "Try to reach the desk now",
    trying: "Reconnecting…",
    still: "Still offline",
  },
  /** What the page says in the element whose action it answers. */
  said: {
    copied: "Copied",
    notCopied: "Not copied",
    /** @param {string} why */
    notCopiedWhy: (why) => `Not copied: ${why}`,
  },
  /** The status line: a failure or notice no element of the page stands for, until dismissed. */
  status: {
    dismiss: "Dismiss",
    /** @param {number} n */
    times: (n) => `(${n} times)`,
  },
  /** @param {string} m */
  pageError: (m) => `Page error: ${m}`,
  /** @param {string} m */
  draftsUnkept: (m) => `This browser cannot keep what you write (${m}): it stays on this page until you close it.`,
  /** Why this page does not keep something on the device: it may still be locked, for all the page knows. */
  lockedSince: "the PIN was asked for in another tab since",
  /** Why the desk refused a request sent before the device was unlocked again. */
  lockedWhenAsked: "this device was locked when the desk was asked",
  /** The unlock ended, and the device had no room to tell its other tabs. @param {string} why */
  lockUntold: (why) => `This device could not tell its other tabs that the PIN is needed (${why}): close them, as they may still keep what you write.`,
  /** @param {string} m */
  noSavedDesk: (m) => `This browser cannot keep the desk to show while the computer is off (${m}); the desk works as usual.`,
  /** The board: one kanban of every project's board, cards grouped by project in each column. */
  projects: {
    none: "No project yet: a session or a board under the boards root makes one.",
    allClosed: "Every project is closed: reopen one from Closed, in the header.",
    offBoard: "Not on the board",
    noBoard: "no board yet",
    unreadable: "its board can't be read:",
    /** @param {string} t how long ago its file changed */
    updated: (t) => `board updated ${past(t)}`,
    noSession: "No session open",
    stands: { needs: "Needs you", working: "Working", still: "Waiting for you", ended: "Ended" },
    /** @param {string} name */
    fold: (name) => `Fold ${name} in every column`,
    /** @param {string} name */
    unfold: (name) => `Unfold ${name} in every column`,
    /** @param {number} n a folded project's cards that need the developer now, a dotted one included */
    waitingOnYou: (n) => `${n} waiting on you`,
    /** After the name of a session of the project that asks the developer while it holds none of its cards. */
    asksNoCard: " is waiting on you without a card",
    /** After the name of a session working on the project while it holds none of its cards. */
    noCard: " is working without a card",
    /** After the name of a session of the project that holds none of its cards and is not at work. */
    holdsNoCard: " holds no card",
    /** What a session holding no card asks of the developer, the headline of its card in Waiting on you. */
    asks: {
      /** @param {number} n */
      questions: (n) => plural(n, "question to answer", "questions to answer"),
      /** @param {number} n */
      rounds: (n) => plural(n, "review round to open", "review rounds to open"),
      /** @param {number} n */
      failures: (n) => plural(n, "failure to look at", "failures to look at"),
      /** @param {number} n its reviews, every round opened */
      reviews: (n) => plural(n, "review to continue", "reviews to continue"),
      /** @param {string} name */
      from: (name) => `Session «${name}» · no card`,
    },
    openSession: "Open session ›",
    /** The cards of Waiting on you that wait on something else, under those that need the developer now. */
    parked: "Waiting",
    /** A card's board column, said where it is shown elsewhere: Waiting is the board's own, not Waiting on you. */
    columns: { Doing: "In progress", Waiting: "Waiting", Todo: "To do", Done: "Done" },
    /** The menu of a chosen project's header. @param {string} name */
    more: (name) => `More for ${name}`,
    close: "Close project",
    /** Why a project cannot be closed now. @param {number} n its sessions running */
    closeRunning: (n) => `${plural(n, "session is", "sessions are")} running`,
    closeConfirm: "Close project?",
  },
  /** The projects the developer closed: the filter's last entry and the list it opens. */
  closed: {
    entry: "Closed",
    title: "Closed projects",
    /** @param {string} t how long ago, as `ago` says it */
    when: (t) => `closed ${past(t)}`,
    reopen: "Reopen",
    /** @param {string} name */
    reopenName: (name) => `Reopen ${name}`,
  },
  /** Starting a session: the top bar's «New session», a project's «Start a session here», a card's «Continue» and the window they open. */
  start: {
    open: "New session",
    here: "Start a session here",
    title: "New session",
    where: "Where",
    choose: "Choose where it works",
    search: "Search projects and folders in ~/Projects",
    openProjects: "Open projects",
    otherFolders: "Other folders in ~/Projects",
    nothing: "Nothing in particular",
    /** @param {number} n its sessions running @param {string | undefined} branch */
    running: (n, branch) => [n ? `${n} running` : "none running", branch].filter(Boolean).join(" · "),
    notOpen: "not open on the desk",
    /** @param {string} folder */
    scratch: (folder) => `${folder} · to try something`,
    /** @param {string} folder */
    noScratch: (folder) => `Make it once to use it: mkdir ${folder}`,
    /** @param {number} n */
    more: (n) => `${n} more · type to find one`,
    /** @param {string} q */
    noMatch: (q) => `No project or folder holds «${q}»`,
    reading: "Reading what can be started…",
    /** @param {string} why */
    unreadable: (why) => `What can be started could not be read: ${why}`,
    noTool: "No AI tool on this desk can start a session: its adapter answers nothing.",
    card: "Card",
    continueLabel: "Continue",
    continueHint: "a new session takes this card",
    /** What a new session that takes a card is told: its id when it has one, the desk's way to name it. @param {string} title @param {string} [id] */
    continueWith: (title, id) => (id === undefined ? `Go on with the card «${title}» of the board: read it first, then take it.` : `go on with #${id}`),
    /** @param {string} name */
    resumeOne: (name) => `Or resume one of ${name}`,
    /** @param {string} t how long ago, as `ago` says it */
    ended: (t) => `ended ${past(t)}`,
    moreSessions: "More",
    message: "First message",
    placeholder: "What should it do? Type or dictate…",
    optional: "Optional: what should it do now?",
    model: "Model",
    effort: "Effort",
    /** @param {string} label the model or effort the tool's settings name */
    configured: (label) => `${label} (as configured)`,
    asConfigured: "As configured",
    /** @param {string} tool @param {string} folder */
    what: (tool, folder) => `${tool} · ${folder} · new tmux window`,
    /** @param {string} tool @param {string} title */
    whatResume: (tool, title) => `${tool} · resumes «${title}» · new tmux window`,
    start: "Start",
    resume: "Resume",
    /** @param {string} name */
    startAsk: (name) => `Start in ${name}?`,
    /** @param {string} name */
    resumeAsk: (name) => `Resume in ${name}?`,
    /** @param {number} bytes @param {number} max */
    long: (bytes, max) => `${bytes} of ${max} bytes: shorten it and send the rest once the session runs`,
    /** @param {string} name */
    started: (name) => `Started in ${name}`,
    /** @param {string} window */
    inWindow: (window) => `tmux window ${window}`,
    goTo: "Go to session",
    starting: "Starting…",
    /** @param {string} window */
    notStarted: (window) => `It has not started: look at its tmux window ${window}`,
    draft: "A new session's first message",
  },
  /** The window: a session's conversation beside its card (in two tabs where they do not fit), or a card alone. */
  /** A card's note and a project's (notes.js): what sessions wrote, drawn as written. */
  notes: {
    title: "Note",
    reading: "Reading the note…",
    /** @param {string} why */
    failed: (why) => `The note could not be read: ${why}`,
    none: "No note yet: the session that takes the card writes it.",
    /** @param {string} t how long ago, as `ago` says it */
    written: (t) => `note written ${past(t)}`,
    nothingSince: "nothing changed since",
    /** The work since the note. @param {number} turns @param {number | undefined} commits @param {number} lines */
    workSince: (turns, commits, lines) => `since: ${plural(turns, "turn", "turns")}, ${commits === undefined ? "history rewritten" : plural(commits, "commit", "commits")}, ${plural(lines, "line", "lines")} not committed`,
    /** The note folded while a session works the card. @param {number} n sections @param {string} t */
    folded: (n, t) => `Note · ${plural(n, "section", "sections")} · updated ${past(t)}`,
    /** @param {number} n */
    whole: (n) => `Note · ${plural(n, "section", "sections")}`,
    /** Who wrote it, and when. @param {string} t @param {string | undefined} session */
    by: (t, session) => ` · ${past(t)}${session === undefined ? "" : ` · session ${session}`}`,
    project: "Project note",
    projectTitle: "Project note",
    projectNone: "No project note yet: a session writes what holds for every task here.",
    remove: "Delete",
    removeAsk: "Delete line?",
  },
  window: {
    tabs: "The conversation and the card",
    conversation: "Conversation",
    card: "Card",
    noCard: "No card",
    boardUnread: "Its board can't be read",
    waitsAnswer: "Waits for your answer",
    /** The name of its ⋯, which holds what takes the card off the board and ending the session. */
    more: "Card and session",
    waitsFor: "Waits for",
    /** @param {string[]} dates a deadline the card carries, already past */
    datePassed: (dates) => `${dates.map((d) => `"${d}"`).join(", ")}: ${dates.length === 1 ? "this date has" : "these dates have"} passed`,
    /** @param {number} done @param {number} total */
    subtasksDone: (done, total) => `Subtasks · ${done} of ${total}`,
    subtasks: "Subtasks",
    noSubtasks: "This card has no subtasks",
    agents: {
      /** @param {number} n @param {number} working @param {number} failed */
      head: (n, working, failed) => ["Agents", working ? `${working} working` : failed ? "" : n, failed && `${failed} failed`].filter(Boolean).join(" · "),
      /** @param {number} n @param {number} [cost] what they cost together, when known */
      all: (n, cost) => `${n === 1 ? "It" : `All ${n}`} on a time axis${cost === undefined ? "" : ` · ${usd(cost)}`}`,
      fewer: "Only those not finished",
    },
    previews: "Live previews",
    session: "Session",
    noSession: "No session holds this card",
    /** @param {number} n */
    results: (n) => `Results · ${n}`,
  },
  /**
   * Moving a board's cards on the desk: what each destination asks of the session holding the card, the
   * bar after a move (what moved, who is told, Undo) and what stopped one. The words follow what the desk
   * tells the session (src/board/notice.ts, MEANING): To do stops and releases, Waiting pauses, Done
   * finishes and releases, In progress goes on.
   */
  moves: {
    /** @param {string} title */
    more: (title) => `Move "${title}" to…`,
    moveTo: "Move to",
    here: "Here now",
    up: "Up",
    down: "Down",
    cancel: "Cancel",
    dropHere: "Drop here",
    latestDone: "Dropped here, it becomes the latest done",
    /** Who holds a card the desk does not know by name. */
    holder: "the session holding it",
    /** What a move to each column asks of `who`, the session holding the card. @type {Record<ColumnName, (who: string) => string>} */
    held: {
      Waiting: (who) => `${who} pauses it; you say what it waits for`,
      Doing: (who) => `${who} goes on with it`,
      Todo: (who) => `${who} stops and releases it`,
      Done: (who) => `Finished: ${who} stops and releases it`,
    },
    /** A card no session holds, moved to each column. @type {Record<ColumnName, string>} */
    free: { Waiting: "You say what it waits for", Doing: "No session holds it now", Todo: "Back to the list", Done: "Finished" },
    /** What `who` is told of the move to each column. @type {Record<ColumnName, (who: string) => string>} */
    told: {
      Waiting: (who) => `${who} is told to pause it.`,
      Doing: (who) => `${who} is told to go on.`,
      Todo: (who) => `${who} is told to stop and release it.`,
      Done: (who) => `${who} is told it is finished and released.`,
    },
    /** A card the desk gave back to `who`, the session its earlier moves released it from. @type {Record<"Doing" | "Waiting", (who: string) => string>} */
    back: { Doing: (who) => `Back with ${who}, told to go on.`, Waiting: (who) => `Back with ${who}, told to pause it.` },
    later: "It reads it after your answer.",
    nobody: "No session holds it: nobody is told.",
    reordered: "Reordered: nobody is told.",
    /** @param {string} title @param {string} column */
    moved: (title, column) => `Moved "${title}" to ${column}.`,
    /** @param {string} who */
    unsaid: (who) => `It stands, but ${who} was not told: tell it in its terminal.`,
    /** @param {string} title @param {string} column */
    undone: (title, column) => `"${title}" is back in ${column}.`,
    nobodyWasTold: "Nobody was told.",
    /** @param {string} who */
    hearsIfRead: (who) => `${who} hears of it only if it already read the move.`,
    rename: "Rename one in the board file to move it.",
    waits: {
      move: "Move",
      /** @param {string} column */
      to: (column) => `to ${column}`,
      ask: "What does it wait for?",
      placeholder: "e.g. the client's test keys",
      confirm: "Move to Waiting",
      /** @param {string} who */
      pause: (who) => `${who} is told to pause it until then.`,
      free: "No session holds it now.",
    },
  },
  /** Quick add (adds.js): the line at the top of To do that adds a card to its end, and what the bar says of one added. */
  adds: {
    add: "Add",
    open: "Add a card to To do",
    /** @param {string} project */
    openIn: (project) => `Add a card to ${project}'s To do`,
    /** Short: beside its project's chip the box is narrow. Its name says the whole. */
    placeholder: "New card",
    title: "New card title",
    enter: "Enter",
    /** @param {string} project */
    project: (project) => `Adds to ${project}: choose another project`,
    projects: "The project it adds to",
    lastUsed: "last used",
    taken: "A card with this title is already on the board",
    /** @param {string} title @param {string} column */
    added: (title, column) => `Added "${title}" to ${column}.`,
    /** @param {string} title */
    undone: (title) => `"${title}" is off the board again.`,
  },
  /** Deleting a card from its window (deletes.js), and what the bar says of one deleted. */
  deletes: {
    delete: "Delete",
    /** Why a card cannot be deleted: a session still running holds it. */
    held: "A session is working on it",
    /** @param {string} title */
    deleted: (title) => `Deleted "${title}".`,
    nobody: "No session held it: nobody is told.",
    undone: "Back on the board.",
    /** @param {string} title @param {string} column */
    where: (title, column) => `"${title}" is where it was in ${column}.`,
    rename: "Rename one in the board file to delete it.",
  },
  /**
   * A card changed in its window (card-edits.js): its title, what it waits for and its subtasks, each edited where
   * it is; what the bar says of each change, of its undo, and whether the session holding the card is told.
   */
  cardEdits: {
    rename: "Rename",
    remove: "Remove",
    save: "Save",
    /** @param {string} text */
    editSubtask: (text) => `Edit the subtask "${text}"`,
    /** @param {string} text */
    removeSubtask: (text) => `Remove the subtask "${text}"`,
    editWaits: "Change what it waits for",
    add: "+ Add a subtask…",
    newSubtask: "New subtask",
    title: "Card title",
    waits: "What it waits for",
    subtask: "Subtask",
    enter: "Enter",
    esc: "Esc",
    /** What Enter does in each field, before "· Esc leaves it as it was". */
    saves: "saves",
    renames: "renames",
    adds: "adds",
    leaves: "leaves it as it was",
    taken: "A card with this title is already on the board",
    /** @param {string} title */
    renamed: (title) => `Renamed to "${title}".`,
    /** @param {string} title */
    renameUndone: (title) => `Back to "${title}".`,
    /** @param {string} why */
    waitsNow: (why) => `Now waits for: ${why}`,
    /** @param {string} why */
    waitsUndone: (why) => `Back to waiting for: ${why}`,
    waitsNone: "It no longer says what it waits for.",
    addWaits: "+ What it waits for…",
    /** @param {string} text */
    ticked: (text) => `Ticked "${text}".`,
    /** @param {string} text */
    unticked: (text) => `Unticked "${text}".`,
    /** @param {string} text */
    openAgain: (text) => `"${text}" is open again.`,
    /** @param {string} text */
    tickedAgain: (text) => `"${text}" is ticked again.`,
    /** @param {string} text */
    changed: (text) => `Changed the subtask "${text}".`,
    /** @param {string} text */
    changeUndone: (text) => `The subtask is "${text}" again.`,
    /** @param {string} text */
    added: (text) => `Added the subtask "${text}".`,
    /** @param {string} text */
    addUndone: (text) => `"${text}" is off the card again.`,
    /** @param {string} text */
    removed: (text) => `Removed the subtask "${text}".`,
    /** @param {string} text */
    removeUndone: (text) => `"${text}" is back on the card.`,
    told: "Its session reads it at its next step.",
    renameOne: "Rename one in the board file to change it.",
    /** Under a field refused as the card changed: what the card has now (null: no waits line), which Enter replaces. @param {string | null} now */
    meanwhile: (now) => (now === null ? "Removed meanwhile; Enter puts yours in." : `Changed meanwhile to "${now}"; Enter replaces it.`),
  },
  /** A Done card archived from its window, the archive's list in its window and Restore there (archive.js), and what the bar says of each. */
  archive: {
    archive: "Archive",
    /** Done's foot and a project's menu: what opens the archive's list. */
    entry: "Archived",
    /** @param {string} title */
    archived: (title) => `Archived "${title}".`,
    /** @param {number} n how many cards the archive holds now */
    findIt: (n) => `Find it under Archived · ${n}.`,
    undone: "Back in Done.",
    restore: "Restore",
    /** @param {string} title */
    restored: (title) => `Restored "${title}" to Done.`,
    backIn: "Back in the archive.",
    /** @param {string} title */
    again: (title) => `"${title}" is archived again.`,
    all: "All projects · the latest archived first",
    one: "The latest archived first",
    filter: "Filter by title",
    reading: "Reading the archive…",
    none: "Nothing archived.",
    /** @param {string} q */
    noMatch: (q) => `No archived card's title has "${q}".`,
    /** @param {string} project @param {string} why */
    unreadable: (project, why) => `${project}'s archive can't be read: ${why}`,
    /** Why «Archived» is marked: one of its archives cannot be read. */
    someUnreadable: "An archive can't be read: open it to see why",
    /** @param {string} title */
    taken: (title) => `A card on the board is called "${title}": rename one to restore it.`,
    rename: "Rename one in the board file to archive it.",
  },
  /** «Edit file» (board-file.js): a project's whole board.md in the large window, what saving does, its questions, its save. */
  boardFile: {
    entry: "Edit file",
    /** @param {string} t when the editor read the file */
    read: (t) => `read ${t}`,
    reading: "Reading board.md…",
    title: "board.md",
    saving: "What saving does",
    reviewing: "Reading your text…",
    nothing: "Nothing to save: the text is board.md as read.",
    outside: "No card changes: only lines outside the cards do.",
    newTag: "new",
    /** @param {string} title */
    isNew: (title) => `«${title}» is a new card: it gets its id when saved`,
    /** @param {string} title */
    back: (title) => `«${title}» comes back with its id`,
    /** @param {string} title */
    deleted: (title) => `«${title}» is deleted: its lines are gone`,
    /** @param {string} title */
    renamed: (title) => `Renamed to «${title}»`,
    /** @param {string} column */
    moved: (column) => `Moved to ${column}`,
    reordered: "Put elsewhere in its column",
    lines: "Other lines changed",
    /** @param {string | undefined} holder who holds it after, by name */
    locked: (holder) => (holder === undefined ? "Lock taken off" : `Locked by ${holder}`),
    /** @param {string | undefined} why */
    waits: (why) => (why === undefined ? "No longer waits" : `Waits for «${why}»`),
    /** How many subtasks each change touched, in one phrase. @type {Record<"ticked" | "unticked" | "subtaskAdded" | "subtaskRemoved" | "subtaskChanged", string>} */
    subtasks: { ticked: "ticked", unticked: "unticked", subtaskAdded: "added", subtaskRemoved: "removed", subtaskChanged: "reworded" },
    /** @param {number} n */
    subtask: (n) => (n === 1 ? "1 subtask" : `${n} subtasks`),
    needsYou: "Needs you",
    /** @param {string} id @param {number[]} lines */
    twin: (id, lines) => `#${id} is on ${lines.length === 2 ? "two" : lines.length} lines, ${lines.slice(0, -1).join(", ")} and ${lines.at(-1)}. One keeps #${id}; ${lines.length === 2 ? "the other becomes a new card" : "the others become new cards"}.`,
    /** @param {number} line @param {string} id */
    keeps: (line, id) => `Line ${line} keeps #${id}`,
    /** @param {number} line @param {string} id @param {string} title */
    lost: (line, id, title) => `Line ${line} lost its #${id} («${title}»).`,
    /** @param {string} id */
    itIs: (id) => `It is #${id}`,
    newCard: "It is a new card",
    /** @param {string} id @param {number} line */
    foreign: (id, line) => `#${id} on line ${line} is not an id this board gave.`,
    /** @param {string} id @param {number} line */
    archived: (id, line) => `#${id} on line ${line} is the id of a card in the archive: restore that card from Archived instead.`,
    partOfTitle: "Part of the title",
    removeIt: "Remove it",
    /** @param {number} n */
    answer: (n) => `Answer the ${n === 1 ? "question" : `${n} questions`} above to save`,
    /** @param {number} n */
    save: (n) => (n > 0 ? `Save ${plural(n, "change", "changes")}` : "Save"),
    cancel: "Cancel",
    /** @param {number} line @param {string} why */
    unreadable: (line, why) => `Line ${line} does not read as a board: ${why}`,
    /** @param {string} t */
    changed: (t) => `board.md changed outside this editor (seen at ${t}), so nothing was saved. Your text stays here.`,
    theyChanged: "What changed meanwhile",
    openAgain: "Open the new file",
    openAgainNote: "It replaces your text: copy what you want to keep first.",
    /** @param {number} n */
    saved: (n) => `Saved board.md: ${plural(n, "change", "changes")}.`,
    undone: "board.md is back as it was.",
    /** @param {string[]} ids */
    told: (ids) => (ids.length === 1 ? `The session holding #${ids[0]} reads them at its next step.` : `The sessions holding ${ids.slice(0, -1).map((id) => `#${id}`).join(", ")} and #${ids.at(-1)} read them at their next step.`),
    nobody: "No session holds those cards: nobody is told.",
    toldBack: "Each session told is told back.",
  },
  /** The notice of a card a hand change of board.md took away, in its project, and the mark of two cards with one id (projects-tab.js). */
  lost: {
    needsYou: "Needs you",
    /** @param {string} t */
    changed: (t) => `board.md changed outside the desk at ${t}.`,
    /** @param {string} id @param {string} title */
    gone: (id, title) => `#${id} «${title}» is no longer on it.`,
    putBack: "Put it back",
    deleted: "It is deleted",
    deletedAsk: "Deleted for good?",
    /** @param {string} title @param {string} column */
    putBackDone: (title, column) => `Put back "${title}" in ${column}.`,
    /** @param {string} title */
    offAgain: (title) => `"${title}" is off the board again: its notice is back.`,
    /** @param {string} title */
    taken: (title) => `A card on the board is called "${title}": if it is this card, answer "It is deleted"; else rename it, then put it back.`,
    /** @param {string} id */
    twin: (id) => `Same #${id} as another card`,
    choose: "Choose",
    /** @param {string} id */
    chooseLong: (id) => `Choose which card keeps #${id}, in Edit file`,
  },
  /** The bar of the desk's edits of a board (edits.js): its own words, then each kind's. */
  edits: {
    undo: "Undo",
    /** @param {number} n seconds left to undo */
    left: (n) => `${n} s`,
    /** @param {number} n */
    leftLong: (n) => `${plural(n, "second", "seconds")} left to undo`,
    dismiss: "Dismiss",
    tryAgain: "Try again",
    /** @param {string} project */
    busy: (project) => `${project}'s board is busy: a session is writing it.`,
    /** @param {string} project @param {string} title */
    twoCards: (project, title) => `Two cards in ${project} are called "${title}".`,
    /** An edit written whose record the desk could not finish, when no session was to be told of it. */
    unrecorded: "It stands, but the desk could not finish recording it: see its errors.",
    kinds: /** @satisfies {Record<string, EditText>} */ ({
      move: {
        changed: (project, title) => `${project}'s board changed while you moved "${title}".`,
        shownNow: "Shown as it is now; nothing was moved.",
        notDone: (title) => `"${title}" was not moved.`,
        notUndone: (title) => `"${title}" was not moved back.`,
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that move.`,
        byHand: (title) => `Move "${title}" back by hand.`,
        failed: (title) => `Couldn't move "${title}".`,
        failedBack: (title) => `Couldn't undo the move of "${title}".`,
      },
      add: {
        changed: (project, title) => `${project}'s board changed while you added "${title}".`,
        shownNow: "Shown as it is now; nothing was added.",
        notDone: (title) => `"${title}" was not added.`,
        notUndone: (title) => `"${title}" is still on the board.`,
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that add.`,
        byHand: (title) => `Delete "${title}" from its window.`,
        failed: (title) => `Couldn't add "${title}".`,
        failedBack: (title) => `Couldn't undo the add of "${title}".`,
      },
      delete: {
        changed: (project, title) => `${project}'s board changed while you deleted "${title}".`,
        shownNow: "Shown as it is now; nothing was deleted.",
        notDone: (title) => `"${title}" was not deleted.`,
        notUndone: (title) => `"${title}" was not put back.`,
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that delete.`,
        byHand: (title) => `Add "${title}" again by hand: the desk no longer has its lines.`,
        failed: (title) => `Couldn't delete "${title}".`,
        failedBack: (title) => `Couldn't undo the delete of "${title}".`,
      },
      archive: {
        changed: (project, title) => `${project}'s board changed while you archived "${title}".`,
        shownNow: "Shown as it is now; nothing was archived.",
        notDone: (title) => `"${title}" was not archived.`,
        notUndone: (title) => `"${title}" is still in the archive.`,
        undoRefused: (project) => `Can't undo: ${project}'s board or archive changed since that archive.`,
        byHand: (title) => `Restore "${title}" from the archive.`,
        failed: (title) => `Couldn't archive "${title}".`,
        failedBack: (title) => `Couldn't undo the archive of "${title}".`,
      },
      change: {
        changed: (project, title) => `${project}'s board changed while you changed "${title}".`,
        shownNow: "Shown as it is now; nothing was changed.",
        notDone: (title) => `"${title}" was not changed.`,
        notUndone: (title) => `"${title}" was not changed back.`,
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that change.`,
        byHand: (title) => `Change "${title}" back in its window.`,
        failed: (title) => `Couldn't change "${title}".`,
        failedBack: (title) => `Couldn't undo the change of "${title}".`,
      },
      file: {
        changed: (project) => `${project}'s board.md changed while you edited it.`,
        shownNow: "Nothing was saved.",
        notDone: () => "board.md was not saved.",
        notUndone: () => "board.md was not put back.",
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that save.`,
        byHand: () => "Put it back by hand in Edit file.",
        failed: () => "Couldn't save board.md.",
        failedBack: () => "Couldn't undo the save of board.md.",
      },
      putBack: {
        changed: (project, title) => `${project}'s board changed while you put back "${title}".`,
        shownNow: "Shown as it is now; nothing was put back.",
        notDone: (title) => `"${title}" was not put back.`,
        notUndone: (title) => `"${title}" is still on the board.`,
        undoRefused: (project) => `Can't undo: ${project}'s board changed since that put back.`,
        byHand: (title) => `Delete "${title}" from its window.`,
        failed: (title) => `Couldn't put back "${title}".`,
        failedBack: (title) => `Couldn't undo the put back of "${title}".`,
      },
      restore: {
        changed: (project, title) => `${project}'s archive changed while you restored "${title}".`,
        shownNow: "Shown as it is now; nothing was restored.",
        notDone: (title) => `"${title}" was not restored.`,
        notUndone: (title) => `"${title}" is still in Done.`,
        undoRefused: (project) => `Can't undo: ${project}'s board or archive changed since that restore.`,
        byHand: (title) => `Archive "${title}" again from its window.`,
        failed: (title) => `Couldn't restore "${title}".`,
        failedBack: (title) => `Couldn't undo the restore of "${title}".`,
      },
    }),
  },
  /** How work stands: the board's columns and what their cards say of who holds them. */
  work: {
    groups: { Doing: "In progress", Waiting: "Waiting on you", Todo: "To do", Done: "Done" },
    /** @param {string} name @param {number} n */
    counted: (name, n) => `${name} · ${n}`,
    /** A card whose lock names a session no longer running: any session may take it. */
    sessionEnded: "Its session ended",
    /** A card In progress no session took. */
    noSession: "No session works it",
    /** Since when the session that worked a card In progress left it. @param {string} t */
    left: (t) => `Left ${past(t)}`,
    /** The agents a session that left did not see finish. @param {number} n */
    unfinished: (n) => plural(n, "agent unfinished", "agents unfinished"),
    /** @param {string} title */
    seeWhatItDid: (title) => `See what «${title}» did: its conversation`,
    /** @param {string} title */
    openSession: (title) => `Open the session «${title}»`,
    /** @param {number} n */
    notPushed: (n) => `${n} not pushed`,
    noUpstream: "no upstream",
    /** @param {number} done @param {number} total */
    subtasks: (done, total) => `${done} of ${total} subtasks done`,
  },
  alerts: {
    title: "Notifications and sound",
    notify: "Desktop notifications",
    notifyHint: "When something needs you and this tab is not in view",
    blocked: "Blocked by the browser: allow notifications for this page in its site settings",
    unavailable: "This browser cannot show them",
    sound: "Sound",
    soundHint: "A short chime when a question or permission prompt arrives",
    failures: "Failures too",
    failuresHint: "Also notify when an agent or a result fails",
    push: "Notifications",
    pushHint: "On this phone, even when it is locked, while the desk's PIN is in: how many questions and new reviews wait, never what they say",
    pushInstall: "Add the desk to the Home Screen first (Share → Add to Home Screen), then open it from there",
    pushDenied: "Notifications are not allowed for the desk: allow them in Settings → Notifications",
    /** @param {string} why */
    pushNoWorker: (why) => `Cannot be set: the desk's background part did not start on this phone (${why})`,
  },
  newLabel: "New",
  copy: "Copy",
  suggest: {
    /** @param {Metrics} m */
    "context-full": (m) => `Context at ${Math.round(m.contextPercent ?? 0)}%. A good moment to compact, between two tasks:`,
  },
  openLive: "Open live",
  /** @param {string} where */
  onComputer: (where) => `Live at ${where} (on the computer)`,
  close: "Close",
  slider: "Slider",
  /** Each side of the slider whose picture has no caption. */
  before: "Before",
  after: "After",
  sideBySide: "Side by side",
  zoomHint: "Click an image to zoom",
  zoomHintTouch: "Tap an image to zoom",
  assumed: "What the agent assumed",
  taste: "Taste decisions",
  criteria: "Acceptance criteria",
  /** @param {string} label @param {number} v @param {string} t */
  plan: (label, v, t) => `${label} ${Math.round(v)}%${t ? ` · resets in ${t}` : ""}`,
  /** @param {string} t */
  running: (t) => `running for ${t}`,
  ended: "ended",
  gone: "its process is gone",
  /** @param {string} t */
  cache: (t) => `cache ${t}`,
  /** @param {string} t */
  cacheLeft: (t) => `${t} left`,
  cacheExpired: "expired",
  /** @param {Metrics} m */
  cacheCold: (m) => `expired, resuming ${resuming(m)}`,
  underMinute: "< 1 min",
  /** @param {string} m */
  mode: (m) => `permission mode: ${m}`,
  /** @param {number} n */
  shells: (n) => plural(n, "background shell", "background shells"),
  cost: usd,
  tokens,
  noAgents: "No agents recorded.",
  /** @param {string} t */
  svcSince: (t) => `up for ${t}`,
  /** @param {number} n */
  more: (n) => `+${n} more`,
  fewer: "Show fewer",
  unnamed: "session",
  /** The quick switcher (switcher.js): every live session, the first started first. */
  switcher: {
    label: "Sessions",
    /** @param {number} n live sessions @param {number} asking those that need the developer */
    button: (n, asking) => `${plural(n, "live session", "live sessions")}${asking ? `, ${asking} ${asking === 1 ? "needs" : "need"} you` : ""}`,
    /** @param {number} n */
    title: (n) => `Live sessions · ${n}`,
    /** A session with no card In progress, no title and nothing said yet: nothing was asked of it. */
    nothingAsked: "Nothing asked yet",
  },
  days: {
    today: "Today",
    yesterday: "Yesterday",
  },

  unlock: {
    title: "Enter your PIN",
    label: "PIN",
    placeholder: "PIN",
    submit: "Unlock",
    noConnection: "Can't reach the desk: check this device's connection and Tailscale, then try again.",
    wrong: "That PIN is not right. Try again.",
    tooMany: "Too many wrong PINs. Try again in 15 minutes.",
  },
  review: {
    new: "New",
    /** @param {number} n */
    round: (n) => `Round ${n}`,
    /** @param {string[]} titles */
    mayContinue: (titles) => `may be the next round of ${titles.map((x) => `«${x}»`).join(", ")}: close the one it replaces`,
    /** @param {number} done @param {number} total */
    count: (done, total) => `${done} of ${total}`,
    /** The bar's counter names the question its tap brings into view, and the others not decided besides (a phone has room for the name alone). @param {number} more */
    missingWord: (more) => (more ? "next: " : "left: "),
    missingName: questionName,
    /** @param {number} more */
    missingMore: (more) => `, ${more} more`,
    /** @param {string[]} names the first ones, in the page's order @param {number} count all of them */
    missingTitle: (names, count) => `${notDecided(names, count)} Click to go to the next one in the page`,
    /** What the counter says and does, as read aloud. @param {string} count @param {string} next @param {number} more */
    missingLabel: (count, next, more) => `${count}. Go to the next question not decided: ${questionName(next)}${more ? `, and ${more} more` : ""}`,
    /** @param {string} name */
    missingHidden: (name) => `${name ? `${questionName(name)} is` : "The options outside any question are"} in a part of the page not shown now, like another tab or a closed section: open that part to answer it`,
    notStarted: "Not started",
    open: "Open ›",
    continue: "Continue ›",
    /** @param {string} where @param {string} t */
    lastChange: (where, t) => `Last change on ${where} · ${t}`,
    /** @param {string} day */
    untouched: (day) => `Untouched since ${day}`,
    where: { thisComputer: "this computer", yourComputer: "your computer", phone: "your phone" },
    /** @param {string} t @param {string | null} read when the session read it, if it did after this send */
    sentSession: (t, read) => `Sent to the session ${t} · ${read ? `read ${read}` : "not read yet"} · you can go on and send again`,
    /** @param {string} t @param {string | null} read */
    sentOther: (t, read) => `Copied for another conversation ${t} · ${read ? `read ${read}` : "not read yet"}`,
    /** @param {string} when */
    sentAt: (when) => `Sent ${when}`,
    /** @param {string} when */
    copiedAt: (when) => `Copied ${when}`,
    back: "Board",
    backTitle: "Back to the board (Esc)",
    frameTitle: "The review page",
    strayed: "This page tried to open another address, so the desk closed it.",
    reopen: "Open the review again",
    /** @param {string} where */
    openLink: (where) => `Open ${where}`,
    linkTitle: "The browser did not let the page open it: open it from here",
    /** @param {string} url */
    outside: (url) => `This page links outside this computer; the desk opens only local previews: ${url}`,
    saved: "Saved",
    /** On this computer, what is saved reaches the phone too: said where the bar has the room. */
    savedEverywhere: " · on your phone too",
    saving: "Saving…",
    /** @param {string} why */
    notSaved: (why) => `Not saved: ${why}`,
    offlineSaved: "Kept on this device: saved to the desk once it answers",
    /** After why a change is not saved, what becomes of it while the device keeps it. */
    keptHere: "kept on this device",
    keptTrying: "kept on this device and tried again shortly",
    /**
     * The device's storage refuses what the desk does not hold (full, or locked since): `goes`, some of it is still sent
     * from this page; `stays`, some is not, refused by the desk or of a round not known. @param {string} why @param {boolean} goes @param {boolean} stays
     */
    notKeptHere: (why, goes, stays) => {
      const what = [goes ? "your last changes go to the desk from this page while it stays open" : "", stays ? "what the desk did not take stays in this page only, until you close it" : ""].filter(Boolean).join("; ");
      return `Not kept on this device (${why})${what ? `: ${what}` : ""}`;
    },
    /** Send or Close refused: the desk does not hold the last changes yet. @param {string} [unkept] that the device does not keep them */
    unsaved: (unkept) => `Not saved to the desk yet: ${unkept ?? "your last changes are kept on this device; try again shortly"}`,
    /** @param {string} reply */
    savedOddReply: (reply) => `Saved, but the desk's reply was malformed (no revision): ${reply}`,
    /** @param {number} n @param {string} reply */
    lateOddReply: (n, reply) => `Round ${n}'s late answers were kept, but the desk's reply was malformed (no revision): ${reply}`,
    /** @param {"phone" | "computer" | null} from */
    sync: (from) => (from ? `New changes from your ${from}` : "New changes made elsewhere"),
    newRound: "A new round was published",
    /** @param {number} n */
    staleRound: (n) => `A new round was published: your last changes${n ? ` to round ${n}` : ""} were not saved into it`,
    /** @param {number} n */
    lateKept: (n) => `A new round was published: your last changes to round ${n} were kept as its late answers, apart from the new round`,
    /** @param {number} n @param {string} why */
    lateRefused: (n, why) => `round ${n}'s late answers were refused (${why})`,
    /** @param {number} n */
    late: (n) => `Round ${n} has late answers, changed after the next round was published: the session has not seen them`,
    /** @param {number} n */
    lateSend: (n) => `Send round ${n}'s late answers to the session`,
    lateSendAsk: "Send them?",
    /** @param {number} n */
    lateCopy: (n) => `Copy round ${n}'s late answers for another conversation`,
    lateCopyAsk: "Copy their line?",
    /** @param {number[]} rounds */
    lateOn: (rounds) => `late answers to round ${rounds.join(", ")}`,
    update: "Update",
    send: "Send",
    /** @param {string} provider */
    sendTo: (provider) => ` to ${provider}`,
    close: "Close review",
    closeTitle: "Close the review",
    closeConfirm: "Close review?",
    closeHint: "Takes it off the board without sending it",
    sheet: {
      title: "Send the review",
      /** @param {number} total */
      complete: (total) => `All ${total} reviewed.`,
      /** @param {string} count @param {"phone" | "computer"} other */
      partial: (count, other) => `${count} reviewed. Send what you have now and go on later, here or on your ${other}.`,
      none: "Nothing reviewed yet.",
      missing: notDecided,
      session: "To the session that asked",
      sessionNow: "waiting: it gets it now",
      sessionNext: "working: it gets it at its next step",
      ended: "It ended: no message reaches it. Send it to another conversation.",
      notTaking: "It is not taking messages from the desk right now. Send it to another conversation.",
      other: "To another conversation",
      /** @param {string} provider */
      otherHint: (provider) => `Copy one line and paste it in any ${provider} session, today or in a few days`,
      note: "Note for the session (optional)",
      notePlaceholder: "In your words: drop some options, iterate one, anything about this review",
      sessionLine: "What the session receives, word for word",
      otherLine: "The line you paste in the other conversation",
      answers: "The answers it will read",
      /** @param {number} n */
      noSummary: (n) => `The page has not handed over its summary: the session reads everything the page saved (${plural(n, "entry", "entries")}).`,
      keep: "Keep it open on its card to go on later",
      cancel: "Cancel",
      go: "Send",
      copyLine: "Copy the line",
      sentShort: "Sent",
      copiedOther: "Copied: paste it in the other conversation",
      copyFailed: "Copy failed: select the line and copy it",
      changed: "The review changed meanwhile: check the line and send again",
      newRound: "A new round was published meanwhile: update the page, look at it, then send",
      roundUnknown: "This copy of the page does not say which round it is: update the page, look at it, then send",
    },
    /** @param {string} what */
    badMessage: (what) => `The review page sent something the desk does not take: ${what}`,
  },
  zoom: { in: "Zoom in", out: "Zoom out", fit: "Fit", previous: "Previous image (←)", next: "Next image (→)" },
};
