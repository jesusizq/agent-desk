// @ts-check
// What the page knows: the desk's state as last fetched, the page's own state, and the lookups on them.
import { PROJECTS_KEY } from "./dom.js";
import { color, distinctColors } from "./format.js";
import { TEXT } from "./text.js";
import { inToReview, latestRoundAt, reviewNeedsYou } from "./review-rules.js";

/** @typedef {import("../core/protocol.ts").DeskState} DeskState */
/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Question} Question */
/** @typedef {import("../core/protocol.ts").Agent} Agent */
/** @typedef {import("../core/protocol.ts").AgentState} AgentState */
/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {AgentState | "needs"} DotState */

/** @param {string} name */
const unwired = (name) => () => {
  throw new Error(`page.${name} called before app.js wired it`);
};
/**
 * What the modules call back into above them (app.js wires it once every module is loaded), so no
 * module imports one that imports it: the page's drawing, and what follows each fetch of the state.
 */
export const page = {
  /** @type {(how?: { instant?: boolean }) => void} */ render: unwired("render"),
  /** @type {(how?: { instant?: boolean }) => void} */ renderView: unwired("renderView"),
  /** @type {() => void} */ renderPanel: unwired("renderPanel"),
  /** @type {() => void} */ noticeArrivals: unwired("noticeArrivals"),
  /** @type {() => void} */ renewPush: unwired("renewPush"),
};

export const CONTEXT_WARN = 80;
export const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// Opened from another device (through Tailscale), a terminal on this machine cannot be brought forward.
export const ON_THIS_MACHINE = ["127.0.0.1", "localhost"].includes(location.hostname);

export const secret = document.querySelector('meta[name="agent-desk-secret"]')?.getAttribute("content") ?? "";

/**
 * Something the developer sent from a session's conversation, shown there as a chat app shows it:
 * sending, delivered, or not sent with the error and a way to send it again. `id` (SEND_ID) is posted
 * with it and kept on the conversation's copy, to tell when the conversation fetched holds it; `held`,
 * it does while its send still waits for the desk's answer.
 * `fromBox`: its text left the box for the conversation as it was sent.
 * @typedef {{ id: string, key: string, sid: string, text: string, images: string[], state: "sending" | "sent" | "failed", error?: string, held?: boolean, sentAt?: number, fromBox?: boolean }} Outgoing
 */

/** @typedef {"agents" | "results" | "services" | "more"} PanelPart */
/** The session panel's two tabs: how its work stands, and its conversation. @typedef {"status" | "conversation"} PanelTab */

/** @type {DeskState} */
export let data = { sessions: [], questions: [], agents: [], results: [], services: [], metrics: [], seen: undefined, problems: [], now: new Date().toISOString(), gone: [], listening: [], checking: [], awaited: [], undelivered: [], disk: [], machine: [], planForecasts: [], projects: [], resumes: [], reviews: [], reviewAlertsSince: "", branches: [], boards: [], noCard: [], build: "" };
/** @type {Map<string, string>} */
let projectColors = new Map();
/** @param {DeskState} next */
export function setData(next) {
  data = next;
  // A box unfolded for a question no longer open (answered, dismissed, its session forgotten) has nothing left to hold.
  const open = new Set(next.questions.filter((q) => q.status === "open").map(itemKey));
  for (const key of ui.writing) if (!open.has(key)) ui.writing.delete(key);
  // Projects keep their colour as new ones arrive: the oldest session of each decides its turn.
  const firstSeen = new Map();
  for (const s of [...next.sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) if (!firstSeen.has(s.project.name)) firstSeen.set(s.project.name, s.startedAt);
  projectColors = distinctColors([...firstSeen.keys()]);
}
/** How many boards the page drew as a write answered them (a move, an undo): a read of the state begun before is older. */
export let boardWrites = 0;
/** A project's readable board as a write answered it, in place of the one fetched. @param {string} project @param {import("../core/protocol.ts").BoardView} board */
export function putBoard(project, board) {
  data.boards = data.boards.map((b) => (b.project === project && "columns" in b && b.exists ? { ...board, project, exists: true, updatedAt: new Date().toISOString() } : b));
  boardWrites++;
}
/** A project's colour on the desk, different from every other project's while the palette lasts. @param {string} name */
export const projectColor = (name) => projectColors.get(name) ?? color(name);

export const ui = {
  view: /** @type {"desk" | "projects" | "history"} */ ("desk"),
  /** @type {Set<string>} the projects every tab shows, chosen in the filter (chooseProjects); empty, all of them */ projects: new Set(),
  hq: "",
  hfilter: /** @type {"all" | "decision" | "result"} */ ("all"),
  /** how many history entries are drawn; more are drawn on demand */ hshown: 0,
  /** @type {string | null} the item shown large (itemKey) */ sel: null,
  /** @type {Map<string, string>} */ drafts: new Map(),
  /** @type {Map<string, string[]>} ids of the images attached to each draft */ draftImages: new Map(),
  /** @type {Map<string, number>} images of each draft still on their way to the store */ uploading: new Map(),
  /** @type {Set<string>} attached images the desk answered it does not have: deleted, their session ended a day before */ deletedImages: new Set(),
  /** @type {Set<string> | null} questions and review rounds (roundKey) already told of */ known: null,
  /** @type {Map<string, string>} the message each session was last marked read for; a failure is not retried in a loop */ readFor: new Map(),
  /** what the session panel showed when it was last drawn */ panelDrawn: "",
  /** when the developer last scrolled or touched the session panel */ panelTouchedAt: 0,
  /** @type {number | undefined} a redraw of the panel put off while it is scrolled */ panelLater: undefined,
  /** @type {Set<string>} */ sending: new Set(),
  /** @type {Map<string, Outgoing>} what was sent from a session's conversation, shown there until the conversation holds it */ outbox: new Map(),
  /** the session panel scrolls to its newest message at its next drawing */ panelToEnd: false,
  /** the session panel's conversation follows its newest message: not scrolled up to read (follow.js) */ panelStick: true,
  /** @type {string[]} questions that arrived out of sight, as items, oldest first: the arrival bubble shows the last */ arrivals: [],
  /** the arrival bubble shows its question whole, to answer it there */ arrivalOpen: false,
  /** @type {string | null} a question that arrived in the open session panel, to draw coming in */ panelArrival: null,
  /** a part of the bubble's question answered with the keys: the part still open takes the focus */ arrivalFocus: false,
  /** @type {Map<string, number>} questions answered from the desk, shown answered on their card until then */ resolved: new Map(),
  /** @type {string | null} a question answered with the keys: the box that replaces it takes the focus */ focusAfter: null,
  /** @type {{ key: string, until: number } | null} the session control waiting for its confirming click */ armed: null,
  /** @type {{ key: string, state: "sending" | "sent" | "failed" } | null} the session control just confirmed, until its outcome has shown */ fired: null,
  /** @type {{ key: string, at: number } | null} the shell command whose confirmation is open, and since when it is on screen (performance.now() in the frame after the one that drew it; Infinity until then) */ confirmShell: null,
  /** @type {Set<string>} sessions whose agents at work are unfolded in the session panel */ agentsOpen: new Set(),
  /** @type {Set<string>} questions already brought up a second time */ reminded: new Set(),
  /** @type {Set<string>} questions whose long context is unfolded */ contextOpen: new Set(),
  /** @type {Set<string>} folds of a conversation unfolded: runs of messages between tool calls, by their first message, and agents' reports */ stepsOpen: new Set(),
  /** @type {Set<string> | null} failures already noticed */ failuresSeen: null,
  offline: false,
  /** the desk answered that this device is not allowed */ refused: false,
  /** @type {string | null} when the desk shown was saved on this device, while the computer does not answer */ savedAt: null,
  /** @type {string | null} when the desk shown was last the desk's own, fresh or saved */ updatedAt: null,
  loaded: false,
  /** @type {string | null} the session shown in the side panel */ panelSession: null,
  /** @type {string | null} what the panel's session had said when its conversation was fetched */ panelHeard: null,
  /** @type {PanelPart | null} the part of the session panel unfolded under its chips */ panelPart: null,
  /** @type {PanelTab} the session panel's tab: a session opens on its status */ panelTab: /** @type {PanelTab} */ ("status"),
  /** @type {Set<string>} questions whose box for an answer of the developer's own words is unfolded in the Status tab */ writing: new Set(),
  /** @type {Set<string>} sessions whose Done tasks are unfolded on a phone, where they fold to one line */ doneOpen: new Set(),
  /** @type {Map<string, boolean>} projects the developer folded (true) or unfolded in the Projects tab; the rest fold on a phone only */ folds: new Map(),
  /** @type {string | null} the item the session panel shows, when its session asks several things */ panelAsk: null,
  /** @type {Set<string>} items the session panel shows folded to one line, by item key: still open, answered later */ askFolded: new Set(),
  /** which part of the desk a phone shows; History is the history view */ tab: /** @type {"inbox" | "sessions" | "review"} */ ("inbox"),
  /** @type {Map<string, number>} where each tab of the phone's tab bar was scrolled when left */ tabScroll: new Map(),
  /** @type {Set<string>} questions whose earlier conversation is unfolded */ unfolded: new Set(),
  /** @type {Map<string, ConversationEntry[]>} */ conversations: new Map(),
};

/** The session panel shows its conversation: its tab, with no part unfolded in its place. */
export const onConversation = () => ui.panelPart === null && ui.panelTab === "conversation";

/** @param {string} id */
export const S = (id) => data.sessions.find((s) => s.id === id);
/** The session said something the developer has not opened yet. @param {Session} s */
export const unread = (s) => !!s.lastMessage && (!s.readAt || s.readAt < s.lastMessage.at);

/** @param {string} sid @param {string} name */
export const agentOf = (sid, name) => data.agents.find((a) => a.sessionId === sid && a.name === name);
/** @param {string} sid */
export const metricsOf = (sid) => data.metrics.find((m) => m.sessionId === sid);
/** @param {Agent} a */
export const waitingOn = (a) => (a.state === "blocked" ? a.after.filter((n) => agentOf(a.sessionId, n)?.state !== "done") : []);

/** @param {Session} s */
export const sessionName = (s) => s.title ?? `${TEXT.unnamed} ${s.id.slice(0, 6)}`;
/** "project › session", the one way a session is named on the page. @param {Session | undefined} s */
export const label = (s) => (s ? `${s.project.name} › ${sessionName(s)}` : "?");

/** Whether project `name` is shown: chosen in the filter, or the filter shows all. @param {string | undefined} name */
export const inSelected = (name) => ui.projects.size === 0 || (name !== undefined && ui.projects.has(name));
/** @param {string} sid */
export const inProject = (sid) => inSelected(S(sid)?.project.name);
/** Chooses the projects every tab shows (none: all of them), kept on this device. @param {Iterable<string>} names */
export function chooseProjects(names) {
  ui.projects = new Set(names);
  if (ui.projects.size) localStorage.setItem(PROJECTS_KEY, JSON.stringify([...ui.projects]));
  else localStorage.removeItem(PROJECTS_KEY);
}
/** Shows project `name` with those chosen, which stay; a project the desk cannot name shows every one. @param {string | undefined} name */
export function addProject(name) {
  chooseProjects(name === undefined ? [] : [...ui.projects, name]);
}
/** Selects a question in Needs you; from a project not chosen in the filter, its project joins the chosen ones. @param {string} sessionId @param {string} key its item's */
export function goToQuestion(sessionId, key) {
  if (!inProject(sessionId)) addProject(S(sessionId)?.project.name);
  ui.sel = key;
}
/** Takes back the projects chooseProjects kept on this device; what is kept but is no list of names is dropped, and thrown. */
export function restoreProjects() {
  const kept = localStorage.getItem(PROJECTS_KEY);
  if (kept === null) return;
  /** @type {unknown} */
  let names;
  try {
    names = JSON.parse(kept);
  } catch (error) {
    localStorage.removeItem(PROJECTS_KEY);
    throw new Error(`the projects chosen on this device are unreadable, dropped: ${/** @type {Error} */ (error).message}`, { cause: error });
  }
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string")) {
    localStorage.removeItem(PROJECTS_KEY);
    throw new Error(`the projects chosen on this device are not a list of names, dropped: ${kept.slice(0, 200)}`);
  }
  ui.projects = new Set(names);
}
/**
 * The projects the filter offers, the same in every tab: every one with a board (read or not), and every
 * one with a session on the desk, a result not seen yet or an open review; by name.
 */
export function projectNames() {
  const current = (/** @type {Session} */ s) => onDesk(s) || data.results.some((r) => r.sessionId === s.id && isNew(r));
  const boards = data.boards.filter((b) => "unreadable" in b || b.exists).map((b) => b.project);
  const reviews = data.reviews.filter(inToReview).map((r) => r.project.name);
  return [...new Set([...data.sessions.filter(current).map((s) => s.project.name), ...boards, ...reviews])].sort();
}
const openQuestions = () => data.questions.filter((q) => q.status === "open" && inProject(q.sessionId));
/**
 * What waits for the developer as one thing: a question, or the questions a session asked together,
 * all of which it waits for. @typedef {{ key: string, questions: Question[], open: Question[] }} Item
 */
/** @param {Question} q */
export const itemKey = (q) => (q.group ? `g-${q.group.id}` : q.id);
/** The item a question belongs to, with all its questions in the order asked. @param {Question} q @returns {Item} */
export function itemOf(q) {
  const group = q.group?.id;
  const questions = group ? data.questions.filter((x) => x.sessionId === q.sessionId && x.group?.id === group).sort((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0)) : [q];
  return { key: itemKey(q), questions, open: questions.filter((x) => x.status === "open") };
}
/** Open questions as items, in their order, one per group. @param {Question[]} open */
export function itemsOf(open) {
  const keys = new Set();
  return open.filter((q) => !keys.has(itemKey(q)) && keys.add(itemKey(q))).map(itemOf);
}
export const openItems = () => itemsOf(openQuestions());
/** The sessions the Needs you list asks for, in its order: each once, where its first item stands. */
export const askingSessions = () => [...new Set(openItems().flatMap((it) => it.questions.slice(0, 1).map((q) => q.sessionId)))];
/** @param {Result} r */
export const isNew = (r) => !r.seenAt && (!data.seen || r.at > data.seen.since);
/** @param {Session} s */
export const isLive = (s) => s.state !== "ended" && !data.gone.includes(s.id);
// A compaction cancelled in its terminal tells nothing until the session's next turn: past this, it is over.
const COMPACTING_SHOWN_MS = 10 * 60_000;
/** The compaction of its context under way, if any: a session ended or gone compacts nothing. @param {Session} s */
export const compactingNow = (s) => (s.compacting && isLive(s) && Date.now() - Date.parse(s.compacting.since) < COMPACTING_SHOWN_MS ? s.compacting : null);
/** A turn's end a check refused before, its checks running again: the turn is not over yet. @param {Session} s */
export const checksAgain = (s) => !!s.checkReopened && isLive(s) && data.checking.includes(s.id);
/** The session's own turn at work: working, its checks running again, or compacting. @param {Session} s */
export const turnAtWork = (s) => s.state === "working" || checksAgain(s) || !!compactingNow(s);
/** Ended with a question open and not looked at since: its question must not vanish unseen. @param {Session} s */
export const endedUnseen = (s) => s.state === "ended" && s.endedAsking === true && unread(s);

/** Reviews a session published and the developer has not closed, in the projects shown, as the desk orders them (newest round first). */
export const openReviews = () => data.reviews.filter((r) => inToReview(r) && inSelected(r.project.name));
/** Where a review comes from, as the page names it: its session, or its project once the session left the store. @param {Review} r */
export const reviewSource = (r) => {
  const s = S(r.sessionId);
  return s ? label(s) : r.project.name;
};
/** Its latest round calls the developer until opened, by the desk's cut-off (reviewNeedsYou). @param {Review} r */
export const needsYou = (r) => reviewNeedsYou(r, data.reviewAlertsSince);
/** Open reviews whose latest round the developer has not opened yet, oldest first: they wait in Needs you until opened. */
export const unopenedReviews = () => openReviews().filter(needsYou).sort(byLatestRound);
/** @param {Review} a @param {Review} b */
const byLatestRound = (a, b) => latestRoundAt(a).localeCompare(latestRoundAt(b));
/** At work, a session whose adapter delivers mid-turn gets a message from the desk at its next step. @param {Session} s */
export const midTurn = (s) => s.state === "working" && s.takesMessagesWhileWorking === true && isLive(s);
/** A message from the desk reaches the session now: it listens for one, or takes them while it works. @param {Session} s */
export const takesMessages = (s) => data.listening.includes(s.id) || midTurn(s);

/** Finished work to look at, in the projects shown; failures wait in the inbox instead. */
export const toReview = () => data.results.filter((r) => inProject(r.sessionId) && isNew(r) && r.status !== "failed");
/** What a session asks that is still open, in the order asked. @param {string} sid */
export const asksOf = (sid) => data.questions.filter((q) => q.status === "open" && q.sessionId === sid);
/** On the desk: it runs, or its process is gone while it still asks or ended unseen, so what it asked can be forgotten with it. @param {Session} s */
export const onDesk = (s) => isLive(s) || endedUnseen(s) || asksOf(s.id).length > 0;

/** An answer or message is on its way to the desk, or an image to the store: leaving now would lose it. */
export const inFlight = () => ui.sending.size > 0 || [...ui.uploading.values()].some((n) => n > 0);

/** Answered from the desk a moment ago, or its answer on its way: where it shows, it says so before it goes. @param {Question} q */
export const answeredNow = (q) => ui.sending.has(`answer-${q.id}`) || (ui.resolved.get(q.id) ?? 0) > Date.now();

/** @param {string} key */
export function itemByKey(key) {
  const q = data.questions.find((x) => itemKey(x) === key);
  return q ? itemOf(q) : undefined;
}

/**
 * Everything that waits for the developer, in the order to deal with it: questions and permission
 * prompts oldest first, then review rounds not opened yet, then failures not looked at yet. A session
 * that finished with a report and asked nothing is not here: its card under Sessions marks the message as new.
 * Listed for the projects shown; `count` (the pill, the title, the badge) counts every project's, `elsewhere` the rest.
 */
export function inbox() {
  const questions = openQuestions();
  const reviews = unopenedReviews();
  const failures = newFailures().filter((r) => inProject(r.sessionId));
  const elsewhere = waitingElsewhere();
  const hidden = elsewhere.questions.length + elsewhere.reviews.length + elsewhere.failures.length;
  // Counted by question, as a phone's push counts them: questions asked together wait for an answer each.
  return { items: itemsOf(questions), reviews, failures, elsewhere: hidden, count: questions.length + reviews.length + failures.length + hidden };
}

/** What Needs you holds of projects the filter does not show, in its order: the filter hides it, never that it waits. */
export function waitingElsewhere() {
  const questions = data.questions.filter((q) => q.status === "open" && !inProject(q.sessionId));
  const reviews = data.reviews.filter((r) => needsYou(r) && !inSelected(r.project.name)).sort(byLatestRound);
  return { questions, reviews, failures: newFailures().filter((r) => !inProject(r.sessionId)) };
}
/** Failed results not looked at yet, oldest first. */
const newFailures = () => data.results.filter((r) => isNew(r) && r.status === "failed").sort((a, b) => a.at.localeCompare(b.at));
