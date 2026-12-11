// @ts-check
// Every string the desk itself shows. Session text never goes here: it is data, shown as text.

/** @param {number} n @param {string} one @param {string} many */
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** @param {number} done @param {number} failed */
const counts = (done, failed) =>
  [done && plural(done, "finished", "finished"), failed && plural(failed, "failure", "failures")].filter(Boolean).join(", ");

const NOW = "now";
// One name per part of the desk, the same on a phone's tab bar as on the desktop's columns.
const COLS = { needs: "Needs you", sessions: "Sessions", review: "To review" };
/** @param {number} c */
const contextAt = (c) => `Context ${Math.round(c)}%`;
/** A cost in US dollars, to the cent; one under half a cent is not shown as nothing. @param {number} v */
const usd = (v) => (v > 0 && v < 0.005 ? "<$0.01" : `$${v.toFixed(2)}`);
/** @param {number} n */
const tokens = (n) => `${n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : n} tokens`;
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** @typedef {import("../core/protocol.ts").Suggestion} Suggestion */
/** What resuming over a cold cache costs: its price when known, else the tokens it rewrites. @param {Metrics} m */
const resuming = (m) => (m.coldResume?.costUsd !== undefined ? `≈ ${usd(m.coldResume.costUsd)}` : `rewrites ${tokens(m.contextTokens ?? 0)}`);
const CLEAR = "All clear";
const DICTATE_HOW = "tap, speak, then tap ✓; the text goes in the box, not sent";
/** @typedef {import("../core/protocol.ts").CompactionTrigger} CompactionTrigger */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @type {Record<CompactionTrigger, string>} */
const compactionHow = { manual: "manual", auto: "automatic" };
/** @param {boolean} resultsToo @param {number} [reviews] reviews open, at the developer's pace */
const clearRest = (resultsToo, reviews = 0) =>
  reviews ? `nothing needs you · ${reviews === 1 ? "1 review open" : `${reviews} reviews open`}, at your pace` : resultsToo ? "nothing needs you, nothing new to review" : "nothing needs you";

export const TEXT = {
  appName: "Agent Desk",
  locale: "en-GB",
  views: { desk: "Desk", projects: "Projects", history: "History" },
  viewsLabel: "View",
  projectsLabel: "Project",
  allProjects: "All",
  /** @param {number} n what waits for the developer in projects the filter does not show */
  waitingElsewhere: (n) => `+${n} in other projects`,
  nothingWaitsHere: "Nothing waits on you in the projects shown.",
  /** @param {number} n */
  needsPill: (n) => (n ? `${n} need${n === 1 ? "s" : ""} you` : "Nothing pending"),
  search: "Search history",
  theme: { auto: "Auto", light: "Light", dark: "Dark" },
  display: {
    title: "Display",
    theme: "Theme",
    text: "Text size",
    /** @param {string} size */
    sizes: (size) => `${size[0]?.toUpperCase()}${size.slice(1)} text`,
  },
  cols: COLS,
  tabbar: { inbox: COLS.needs, sessions: COLS.sessions, review: COLS.review, projects: "Projects", history: "History" },
  /** @param {number} n */
  nOptions: (n) => plural(n, "option", "options"),

  /** @param {number} m */
  quietFor: (m) => `no activity for ${m} min`,
  sessionLine: {
    asks: "Asks you:",
    now: "Now:",
    permission: "Asks permission:",
    /** @param {number} n */
    more: (n) => `and ${n} more`,
    /** @param {number} n */
    moreAsks: (n) => `+${n} more`,
    /** @param {number} n */
    moreAgents: (n) => `+${plural(n, "more agent", "more agents")}`,
    /** @param {number} n */
    moreAtWork: (n) => `+${n} more at work`,
    /** @param {number} n */
    agentsDone: (n) => `${n} done`,
    /** @param {number} n */
    agentsFailed: (n) => `${n} failed`,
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
  /** @param {Suggestion} s @param {Metrics} m */
  suggestChip: (s, m) => `${s.reason === "cache-cold" ? `Cold cache ${resuming(m)}` : contextAt(m.contextPercent ?? 0)} · ${s.command}`,
  chips: {
    /** @param {number} n @param {number} failed @param {number} [cost] what they cost together, when known */
    agents: (n, failed, cost) => `${plural(n, "agent", "agents")}${failed ? ` · ${failed} failed` : ""}${cost === undefined ? "" : ` · ${usd(cost)}`}`,
    /** @param {number} n */
    results: (n) => plural(n, "result", "results"),
    /** @param {number} n */
    live: (n) => `${n} live`,
    more: "More",
  },
  /** @param {string} label @param {number} v @param {string} at when it resets, as a clock time */
  planChip: (label, v, at) => `${label} limit ${Math.round(v)}%${at ? ` · resets ${at}` : ""}`,
  kinds: { question: "Question", permission: "Permission", waiting: "Your turn", check: "Check failing", decision: "Decision", dismissed: "Dismissed", result: "Result", failed: "Failed", review: "Review" },
  /** @param {string} t */
  askedAt: (t) => `Asked at ${t}`,
  goTo: "Go to session",
  /** @param {string} where */
  goToTitle: (where) => `Brings the terminal of ${where} to the front`,
  /** @param {string} terminal */
  noLink: (terminal) => `Cannot bring a "${terminal}" terminal to the front; find it by hand`,
  noTerminal: "This session did not say which terminal it runs in",
  remoteNoLink: "Opened from another device: answer here, or go to the computer",
  keysHint: "oldest first · ↑ ↓ · 1–9 picks an option, Enter sends it · Ctrl+Enter sends · Enter in a box sends",
  /** @param {boolean} resultsToo @param {number} [reviews] */
  allClear: (resultsToo, reviews = 0) =>
    reviews ? `${CLEAR}: nothing needs you. ${reviews === 1 ? "One review is" : `${reviews} reviews are`} open in To review, at your pace.` : `${CLEAR}: ${clearRest(resultsToo)}.`,
  // The desk when nothing needs the developer: Needs you is one line, the sessions take the centre.
  quiet: {
    clear: CLEAR,
    rest: clearRest,
    /** @param {number} working @param {number} agents */
    sessionsAside: (working, agents) => [working && `${working} working`, agents && `${plural(agents, "agent", "agents")} at work`].filter(Boolean).join(" · "),
  },
  emptyResults: "Nothing new to review.",
  seeHistory: "Earlier results",
  dismissResult: "Seen, move it to the history",
  emptyRunning: "No sessions running.",
  now: NOW,
  go: "Go",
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
    /** @param {number} n @param {number} answered */
    row: (n, answered) => (answered ? `${answered} of ${n} answered` : `${n} questions asked together`),
  },
  // Placeholders fit one line of a phone's box: the options above say the rest.
  answerPlaceholder: "Or your own answer…",
  replyPlaceholder: "Type your next instruction…",
  workingPlaceholder: "Write to it while it works…",
  sendHintWorking: "It reaches this session at its next step, exactly as written, as if typed in its terminal.",
  send: "Send to the session",
  sending: "Sending…",
  sendKeys: "Enter sends, Shift+Enter adds a line.",
  optionKeys: "1–9 picks, Enter sends.",
  optionSends: "An option is sent as you choose it, exactly as written.",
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
  dismissTitle: "Remove from the list without answering (it goes to the history)",
  answered: "Answered",
  /** @param {string} where */
  newQuestion: (where) => `New question in ${where}`,
  /** @param {string} where @param {number} round */
  newReview: (where, round) => (round > 1 ? `Review round ${round} from ${where}` : `New review from ${where}`),
  arrival: {
    label: "New question",
    expand: "Expand",
    collapse: "Collapse",
    go: "Go",
    goTitle: "Show it in Needs you",
    dismiss: "Hide this notice: the question stays in Needs you",
    /** @param {number} n */
    more: (n) => `+${n} more`,
  },
  newBadge: "New message",
  markUnread: "Mark unread",
  markUnreadHint: "Keep it as a new message until you open it again",
  endedAsking: "It ended while asking",
  goneAsking: "Its process is gone: no answer reaches it",
  seenBadge: "Seen",
  /** @param {string} t */
  seenAt: (t) => `Opened at ${t}`,
  /** @param {string} names */
  waits: (names) => `waits for ${names}`,
  waitsForMachine: "waits for the machine's load to drop",
  flow: "Flow",
  /** @param {string} t how long ago its turn ended */
  waitingForYou: (t) => `Waiting for you${t && t !== NOW ? ` · ${t}` : ""}`,
  /** @param {string} t how long its context has been compacting */
  compactingFor: (t) => `Compacting…${t && t !== NOW ? ` · ${t}` : ""}`,
  /** @param {string} t */
  details: "Details",
  conversation: {
    whileWorking: "sent while it worked",
    /** @param {number} n @param {number} agents */
    steps: (n, agents) => `${n === 1 ? "1 message" : `${n} messages`} while it worked${agents ? ` · ${agents === 1 ? "1 agent" : `${agents} agents`}` : ""}`,
    /** An activity line's summary: the agents' reports and the messages written between tool calls it gathers. @param {number} reports @param {number} messages */
    activity: (reports, messages) => [reports && (reports === 1 ? "1 agent report" : `${reports} agent reports`), messages && (messages === 1 ? "1 message" : `${messages} messages`)].filter(Boolean).join(" · "),
    openQuestion: "See it on the desk",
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
    /** Its agents not finished, of which `failed` failed. @param {number} n @param {number} failed */
    agentsLeft: (n, failed) => [n - failed && `${n - failed} still running`, failed && `${failed} failed`].filter(Boolean).join(" · "),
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
    title: "Terminal",
    interrupt: "Interrupt (Esc)",
    dialog: "Dialog option:",
    attach: "Open this terminal over SSH (e.g. Termius):",
    /** @param {string} what */
    confirm: (what) => `Send ${what}?`,
    /** The accessible name of /compact with the session's suggested instructions. @param {string} instructions */
    compactWith: (instructions) => `/compact with the session's suggested instructions: ${instructions.length > 200 ? `${instructions.slice(0, 199).replace(/[\ud800-\udbff]$/, "")}…` : instructions}`,
    /** What a confirmed control shows on itself: on its way, then how it went. */
    fired: { sending: "Sending…", sent: "Sent", failed: "Not sent" },
    /** The mark of a command the desk already typed, until the session's next turn ends. @param {string} when */
    sentMark: (when) => `Sent ${when}`,
    /** @param {string} when */
    sentMarkHint: (when) => `Already sent from the desk (${when}): it shows until the session's next turn ends`,
    freshHint: "Starts the session afresh as its tool does it (a handoff to load in a new conversation)",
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
    /** A key short enough that "Send" would double its button. @param {string} what */
    confirmShort: (what) => `${what}?`,
    session: "Session",
    end: "End session",
    endConfirm: "End the session?",
    endHint: "Stops its process, as closing its terminal would.",
    /** What End says once the session was asked to end. */
    ending: "Asked to end",
    forget: "Forget",
    forgetConfirm: "Forget it?",
    forgetHint: "Takes it off the desk now: what it still asks is dismissed; its results and decisions stay in History",
  },
  /** @param {string} type */
  agentType: (type) => `${type} agent`,
  /** @param {string} what */
  now_: (what) => `now: ${what}`,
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
  /** @param {string} t */
  idleSince: (t) => `idle since ${t}`,
  context: contextAt,
  /** @param {number} done @param {number} failed */
  unseenSummary: (done, failed) => `Not reviewed: ${counts(done, failed)}.`,
  nothingYet: "Nothing has finished yet.",
  markSeen: "Mark all as seen",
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
  /** @param {string} where @param {number} c */
  contextWarn: (where, c) => `${contextAt(c)} · ${where}`,
  limitForecast: {
    pace: { recent: "at this pace", window: "at its pace so far", usual: "at your usual pace" },
    /** @param {string} label @param {string} pace @param {string} out @param {string} reset clock times */
    out: (label, pace, out, reset) => `${label} limit: ${pace}, out around ${out} (resets ${reset})`,
    /** @param {string} label @param {string} pace @param {number} v @param {string} reset a clock time */
    high: (label, pace, v, reset) => `${label} limit: ${pace}, about ${v}% by its reset ${reset}`,
  },
  /** @param {number} n */
  problems: (n) => plural(n, "unreadable file", "unreadable files"),
  /** On a phone, the strip's warnings that can wait a moment, behind one chip. */
  stripAlerts: {
    title: "Alerts",
    /** @param {number} n */
    chip: (n) => plural(n, "alert", "alerts"),
  },
  /** @param {string} name @param {string} size @param {number} merged @param {string} reclaim */
  worktreeChip: (name, size, merged, reclaim) => `${name}: ${size} in worktrees${merged ? ` · ${merged} merged (${reclaim})` : ""}`,
  /** @param {number} n @param {string} size @param {number} merged */
  worktreeLine: (n, size, merged) => `${plural(n, "checkout", "checkouts")} · ${size}${merged ? ` · ${merged} already merged` : ""}`,
  resumes: {
    title: "To resume",
    /** @param {string} name @param {number} n */
    chip: (name, n) => `${name}: ${plural(n, "handoff", "handoffs")} to resume`,
    /** @param {string} t @param {string} until */
    written: (t, until) => `written ${t} ago · offered until ${until}`,
    untitled: "A handoff with no objective",
    /** @param {string} name */
    note: (name) => `Paste the command in a new conversation of ${name}: it loads that handoff.`,
    copy: "Copy the command",
  },
  worktrees: {
    title: "Worktrees",
    /** @param {string} size @param {string} grew @param {string} t */
    summary: (size, grew, t) => `${size} on disk${grew ? ` · ${grew} more than this morning` : ""} · measured ${t} ago`,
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
    read: (t) => `read from git ${t} ago`,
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
    last: (subject, t) => `«${subject}» · ${t} ago`,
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
    noBox: (text) => `Transcribed, but its box is gone: ${text}`,
    /** @param {number} s */
    longest: (s) => `Stopped at ${Math.round(s / 60)} min, the longest a recording runs`,
    gone: "The recording was dropped: its box closed",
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
  noSavedDesk: (m) => `This browser cannot keep the desk to show while the computer is off (${m}); the desk works as usual.`,
  /** @param {"status" | "conversation"} tab */
  backTo: (tab) => `← ${tab === "status" ? "Status" : "Conversation"}`,
  /** The Projects tab: one kanban of every project's board, cards grouped by project in each column. */
  projects: {
    none: "No project yet: a session or a board under the boards root makes one.",
    latestDone: "Done · latest",
    offBoard: "Not on the board",
    noBoard: "no board yet",
    unreadable: "its board can't be read:",
    /** @param {string} t how long ago its file changed */
    updated: (t) => `board updated ${t === NOW ? "just now" : `${t} ago`}`,
    /** @param {string} text */
    waits: (text) => `waits: ${text}`,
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
    openSession: "Open session ›",
    /** The cards of Waiting on you that wait on something else, under those that need the developer now. */
    parked: "Waiting",
    /** A card's board column, said where it is shown elsewhere: Waiting is the board's own, not Waiting on you. */
    columns: { Doing: "In progress", Waiting: "Waiting", Todo: "To do", Done: "Done" },
  },
  /** A board card's detail, beside the board (full screen on a phone). */
  detail: {
    /** @param {string} title */
    label: (title) => `Card «${title}»`,
    close: "Close the card",
    waitsAnswer: "Waits for your answer",
    waitsFor: "Waits for",
    /** @param {number} done @param {number} total */
    subtasks: (done, total) => `Subtasks · ${done} of ${total}`,
    noSubtasksHead: "Subtasks",
    noSubtasks: "This card has no subtasks",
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
    undo: "Undo",
    /** @param {number} n seconds left to undo */
    left: (n) => `${n} s`,
    /** @param {number} n */
    leftLong: (n) => `${plural(n, "second", "seconds")} left to undo`,
    dismiss: "Dismiss",
    /** @param {string} title @param {string} column */
    undone: (title, column) => `"${title}" is back in ${column}.`,
    nobodyWasTold: "Nobody was told.",
    /** @param {string} who */
    hearsIfRead: (who) => `${who} hears of it only if it already read the move.`,
    /** @param {string} project @param {string} title */
    changed: (project, title) => `${project}'s board changed while you moved "${title}".`,
    shownNow: "Shown as it is now; nothing was moved.",
    /** @param {string} project */
    busy: (project) => `${project}'s board is busy: a session is writing it.`,
    /** @param {string} title */
    notMoved: (title) => `"${title}" was not moved.`,
    /** @param {string} title */
    notMovedBack: (title) => `"${title}" was not moved back.`,
    tryAgain: "Try again",
    /** @param {string} project */
    undoRefused: (project) => `Can't undo: ${project}'s board changed since that move.`,
    /** @param {string} title */
    byHand: (title) => `Move "${title}" back by hand.`,
    /** @param {string} project @param {string} title */
    twoCards: (project, title) => `Two cards in ${project} are called "${title}".`,
    rename: "Rename one in the board file to move it.",
    /** @param {string} title */
    failed: (title) => `Couldn't move "${title}".`,
    /** @param {string} title */
    failedBack: (title) => `Couldn't undo the move of "${title}".`,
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
  /** The session panel's Status tab: what needs the developer, how each task of its project stands, its last message. */
  work: {
    tab: "Status",
    conversation: "Conversation",
    tabs: "The session's status and its conversation",
    /** @param {string} t how long ago its file changed */
    fromBoard: (t) => `From the project board · updated ${t === NOW ? "just now" : `${t} ago`}`,
    needsYou: "Needs you",
    /** @param {number} n replies of the session since it asked */
    repliesAgo: (n) => `${plural(n, "reply", "replies")} ago`,
    writeOther: "Write something else",
    writeOtherHint: "Answer in your own words instead of an option",
    stands: "How the work stands",
    groups: { Doing: "In progress", Waiting: "Waiting on you", Todo: "To do", Done: "Done" },
    /** @param {string} name @param {number} n */
    counted: (name, n) => `${name} · ${n}`,
    running: "Running",
    thisSession: "This session",
    /** A card whose lock names a session no longer running: any session may take it. */
    sessionEnded: "Its session ended",
    /** @param {string} title */
    seeWhatItDid: (title) => `See what «${title}» did: its conversation`,
    /** @param {string} title */
    openSession: (title) => `Open the session «${title}»`,
    asksHere: "Waits for your answer above.",
    asksThere: "Waits for your answer in its session.",
    asksTag: "Waits for your answer",
    /** @param {number} done @param {number} total */
    reviewed: (done, total) => `${done} of ${total} reviewed`,
    openReview: "Open review ›",
    /** @param {number} n */
    notPushed: (n) => `${n} not pushed`,
    noUpstream: "no upstream",
    /** @param {number} done @param {number} total */
    subtasks: (done, total) => `${done} of ${total} subtasks done`,
    showDone: "Show what is done",
    noBoard: "No board for this project yet.",
    emptyBoard: "The project board has no cards yet.",
    /** @param {string} why */
    unreadable: (why) => `The project board could not be read: ${why}`,
    /** @param {string} t */
    lastMessage: (t) => `Last message · ${t === NOW ? "just now" : `${t} ago`}`,
    /** @param {number | null} n the session's replies, unknown until its conversation is fetched */
    seeConversation: (n) => `See the conversation${n === null ? "" : ` · ${plural(n, "reply", "replies")}`} ›`,
  },
  splitTitle: "Drag to resize the columns, or use ← →; double-click to reset",
  splitLabel: "Width of the sessions column",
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
  },
  newResult: "New",
  copy: "Copy",
  suggest: {
    /** @param {Metrics} m */
    "context-full": (m) => `Context at ${Math.round(m.contextPercent ?? 0)}%. A good moment to compact, between two tasks:`,
    /** @param {Metrics} m */
    "cache-cold": (m) => `Its prompt cache has expired: resuming writes its whole context to the cache again (${resuming(m)}). Starting afresh costs less:`,
  },
  openLive: "Open live",
  /** @param {string} where */
  onComputer: (where) => `Live at ${where} (on the computer)`,
  close: "Close",
  slider: "Slider",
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
  svcMore: (n) => `+${n} more`,
  svcFewer: "Show fewer",
  unnamed: "session",
  history: {
    title: "History",
    search: "Search history",
    all: "All",
    decisions: "Decisions",
    results: "Results",
    /** @param {number} n */
    entries: (n) => plural(n, "entry", "entries"),
    answer: "Answer: ",
    answers: "Answers sent: ",
    reviewCopied: "Answers the review page copied: ",
    reviewNote: "Your note: ",
    viaDesk: " (from the desk)",
    /** @param {string | null} by who closed it, when a session did @param {string | undefined} reason */
    reviewClosed: (by, reason) => `Closed${by ? ` by ${by}` : ""}${reason ? `: ${reason}` : ""}`,
    /** @param {number} round */
    reviewAnswered: (round) => `Round ${round} answered in the terminal`,
    theSession: "the session",
    understood: "Understood as: ",
    /** @param {string} q */
    none: (q) => (q ? `Nothing matches "${q}".` : "Nothing in the history yet."),
    /** @param {number} n */
    more: (n) => `Show ${n} older`,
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
    group: "Reviews",
    results: "Results",
    new: "New",
    /** @param {number} n */
    round: (n) => `Round ${n}`,
    /** @param {number} done @param {number} total */
    count: (done, total) => `${done} of ${total}`,
    notStarted: "Not started",
    open: "Open",
    continue: "Continue",
    /** @param {string} where @param {string} t */
    lastChange: (where, t) => `Last change on ${where} · ${t}`,
    /** @param {string} t */
    published: (t) => `Published ${t} by the session`,
    /** @param {number} n @param {string} t */
    newRound: (n, t) => `Round ${n} published ${t} by the session`,
    /** @param {string} day */
    untouched: (day) => `Untouched since ${day}`,
    where: { thisComputer: "this computer", yourComputer: "your computer", phone: "your phone" },
    /** @param {string} t @param {string | null} read when the session read it, if it did after this send */
    sentSession: (t, read) => `Sent to the session ${t} · ${read ? `read ${read}` : "not read yet"} · you can go on and send again`,
    /** @param {string} t @param {string | null} read */
    sentOther: (t, read) => `Copied for another conversation ${t} · ${read ? `read ${read}` : "not read yet"}`,
    back: "Desk",
    backTitle: "Back to the desk (Esc)",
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
    /** @param {"phone" | "computer" | null} from */
    sync: (from) => (from ? `New changes from your ${from}` : "New changes made elsewhere"),
    update: "Update",
    send: "Send",
    /** @param {string} provider */
    sendTo: (provider) => ` to ${provider}`,
    close: "Close review",
    closeTitle: "Close the review",
    closeConfirm: "Close review?",
    closeShort: "Close?",
    closeHint: "Takes it out of To review without sending it; it stays in History",
    sheet: {
      title: "Send the review",
      /** @param {number} total */
      complete: (total) => `All ${total} reviewed.`,
      /** @param {string} count @param {"phone" | "computer"} other */
      partial: (count, other) => `${count} reviewed. Send what you have now and go on later, here or on your ${other}.`,
      none: "Nothing reviewed yet.",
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
      keep: "Keep it in To review to go on later",
      cancel: "Cancel",
      go: "Send",
      copyLine: "Copy the line",
      sentShort: "Sent",
      copiedOther: "Copied: paste it in the other conversation",
      copyFailed: "Copy failed: select the line and copy it",
      changed: "The review changed meanwhile: check the line and send again",
    },
    /** @param {string} what */
    badMessage: (what) => `The review page sent something the desk does not take: ${what}`,
  },
  zoom: { in: "Zoom in", out: "Zoom out", fit: "Fit", previous: "Previous image (←)", next: "Next image (→)" },
};
