// @ts-check
// What the page knows: the desk's state as last fetched, the page's own state, and the lookups on them.
import { shownUnder } from "./agent-rules.js";
import { stoppedAt } from "./board-status.js";
import { deviceStorage, keepsDevice, onKeepsAgain, PROJECTS_KEY } from "./device.js";
import { color, distinctColors } from "./format.js";
import { TEXT } from "./text.js";
import { awaitsDeveloper, inToReview, latestRoundAt, projectsOf, pushedKeys, reviewNeedsYou } from "./review-rules.js";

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
  /** @type {(sid: string) => void} */ openSession: unwired("openSession"),
};

export const CONTEXT_WARN = 80;
export const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// Opened from another device (through Tailscale), a terminal on this machine cannot be brought forward.
export const ON_THIS_MACHINE = ["127.0.0.1", "localhost"].includes(location.hostname);

export const secret = document.querySelector('meta[name="agent-desk-secret"]')?.getAttribute("content") ?? "";

/**
 * Something the developer sent from a session's conversation, shown there as a chat app shows it:
 * sending, delivered, or not sent (notSent, conversation.js) with the error and a way to send it again. `id` (SEND_ID) is posted
 * with it and kept on the conversation's copy, to tell when the conversation fetched holds it; `held`,
 * it does while its send still waits for the desk's answer.
 * @typedef {{ id: string, key: string, sid: string, text: string, images: string[], state: "sending" | "sent" | "failed", error?: string, held?: boolean, sentAt?: number }} Outgoing
 */

/**
 * What the window shows (window.js): a board card, the conversation of a session, or both side by side. Never neither.
 * The card by its reference, and its title as last read, said while its board cannot be read.
 * @typedef {{ sid: string | null, card: { project: string, ref: import("./board-status.js").CardRef, title: string } | null }} Shown
 */
/** The window's two parts, one at a time where they do not fit side by side (layout.js TABBED). @typedef {"conversation" | "card"} PanelTab */

/** @type {DeskState} */
export let data = { sessions: [], questions: [], agents: [], results: [], services: [], metrics: [], seen: undefined, problems: [], now: new Date().toISOString(), gone: [], listening: [], checking: [], awaited: [], undelivered: [], disk: [], machine: [], planForecasts: [], projects: [], reviews: [], reviewAlertsSince: "", branches: [], boards: [], closedProjects: [], noCard: [], build: "" };
/** @type {Map<string, string>} */
let projectColors = new Map();
/** @type {(a: Agent) => string} */
let shownOf = (a) => a.sessionId;
/** The session agent `a` shows under, as the server's state does (shownUnder): its card counts and lists it. @param {Agent} a */
export const shownIn = (a) => shownOf(a);
/**
 * A session's records in the state drawn, each in the state's order: its agents (shownIn), its questions, those
 * still open, its results and its reviews. Built once per state, so that what is asked of each session reads its
 * own records, not all of them: at a few hundred sessions, filtering every list per session cost seconds a redraw.
 * @typedef {{ agents: Agent[], questions: Question[], open: Question[], results: Result[], reviews: Review[] }} SessionRecords
 */
/** @type {Map<string, SessionRecords>} */
let records = new Map();
/** @type {SessionRecords} */
const NO_RECORDS = { agents: [], questions: [], open: [], results: [], reviews: [] };
for (const list of Object.values(NO_RECORDS)) Object.freeze(list);
/** @param {string} sid */
const recordsOf = (sid) => records.get(sid) ?? NO_RECORDS;
/** @type {Map<string, Session>} the state's sessions by id, the first of each */
let sessionById = new Map();
/** heldFor of each session asked, for the state drawn: it reads only the state, which no code changes in place. @type {Map<string, Held>} */
let heldNow = new Map();
/** The agents shown under session `sid` (shownIn), in the state's order. @param {string} sid */
export const shownAgents = (sid) => recordsOf(sid).agents.slice();
/** @param {DeskState} next */
export function setData(next) {
  data = next;
  shownOf = shownUnder(next.sessions, new Set(next.sessions.filter(isLive).map((s) => s.id)));
  sessionById = new Map();
  for (const s of next.sessions) if (!sessionById.has(s.id)) sessionById.set(s.id, s);
  records = new Map();
  const add = (/** @type {string} */ sid) => {
    const known = records.get(sid);
    if (known) return known;
    /** @type {SessionRecords} */
    const fresh = { agents: [], questions: [], open: [], results: [], reviews: [] };
    records.set(sid, fresh);
    return fresh;
  };
  for (const a of next.agents) add(shownOf(a)).agents.push(a);
  for (const q of next.questions) {
    const own = add(q.sessionId);
    own.questions.push(q);
    if (q.status === "open") own.open.push(q);
  }
  for (const r of next.results) add(r.sessionId).results.push(r);
  for (const r of next.reviews) add(r.sessionId).reviews.push(r);
  heldNow = new Map();
  // Projects keep their colour as new ones arrive: the oldest session of each decides its turn.
  const firstSeen = new Map();
  for (const s of [...next.sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) if (!firstSeen.has(s.project.name)) firstSeen.set(s.project.name, s.startedAt);
  projectColors = distinctColors([...firstSeen.keys()]);
}
/** How many boards the page drew as a write answered them (a move, an undo): a read of the state begun before is older. */
export let boardWrites = 0;
/**
 * A project's readable board as a write answered it, in place of the one fetched, with `archived`, how many cards its
 * archive holds, when the write took a card there or back; else what the page had of the archive, its ids and its notes' times stays until the next state.
 * @param {string} project @param {import("../core/protocol.ts").BoardView} board @param {number} [archived]
 */
export function putBoard(project, board, archived) {
  const had = readBoard(project);
  const archive = had === undefined ? undefined : archived !== undefined ? { archived } : "archived" in had ? { archived: had.archived } : { archiveUnreadable: had.archiveUnreadable };
  // What its ids say (BoardIds) stays as the state said it until the next one.
  const ids = had === undefined ? undefined : "idsUnreadable" in had ? { idsUnreadable: had.idsUnreadable } : { lost: had.lost, twins: had.twins, foreign: had.foreign, ...(had.boardId === undefined ? {} : { boardId: had.boardId }) };
  // When each card's note was written stays too: a board's write writes no note.
  const notes = had === undefined ? undefined : "notesUnreadable" in had ? { notesUnreadable: had.notesUnreadable } : { notes: had.notes };
  data.boards = data.boards.map((b) => (b === had && archive !== undefined && ids !== undefined && notes !== undefined ? { ...board, project, exists: true, updatedAt: new Date().toISOString(), ...archive, ...ids, ...notes } : b));
  boardWrites++;
}
/** A project's board as the page has it, while it exists and can be read: the one the developer edits. @param {string} project */
export function readBoard(project) {
  const b = data.boards.find((x) => x.project === project);
  return b !== undefined && "columns" in b && b.exists ? b : undefined;
}
/** A project's colour on the desk, different from every other project's while the palette lasts. @param {string} name */
export const projectColor = (name) => projectColors.get(name) ?? color(name);

export const ui = {
  /** @type {Set<string>} the projects the board shows, chosen in the filter (chooseProjects); empty, all of them */ projects: new Set(),
  /** @type {string | null} the item shown open in Waiting on you (itemKey) */ sel: null,
  /** @type {Map<string, number>} images of each draft (drafts.js) still on their way to the store */ uploading: new Map(),
  /** @type {Set<string>} attached images the desk answered it does not have: deleted, their session ended a day before */ deletedImages: new Set(),
  /** @type {Set<string> | null} questions and review rounds (roundKey) already told of */ known: null,
  /** what the window showed when it was last drawn */ panelDrawn: "",
  /** when the developer last scrolled or touched the window */ panelTouchedAt: 0,
  /** @type {number | undefined} a redraw of the panel put off while it is scrolled */ panelLater: undefined,
  /** @type {Set<string>} */ sending: new Set(),
  /** @type {Map<string, Outgoing>} what is sent from a session's conversation, on its way or delivered, shown there until the conversation holds it */ outbox: new Map(),
  /** the window scrolls to its newest message at its next drawing */ panelToEnd: false,
  /** the window's conversation follows its newest message: not scrolled up to read (follow.js) */ panelStick: true,
  /** @type {string | null} a question that arrived in the open window, to draw coming in */ panelArrival: null,
  /** @type {Map<string, number>} questions answered from the desk, shown answered on their card until then */ resolved: new Map(),
  /** @type {string | null} a question answered with the keys, on the board or in the window: the box that takes its place there takes the focus */ focusAfter: null,
  /** @type {{ key: string, until: number, inMenu: boolean } | null} the session control waiting for its confirming click, and whether it is a row of the drawn menu open */ armed: null,
  /** @type {string | null} the key of the menu drawn open (pieces.js drawnMenu) */ menu: null,
  /** @type {{ key: string, state: "sending" | "sent" | "failed" } | null} the session control just confirmed, until its outcome has shown */ fired: null,
  /** @type {{ key: string, at: number } | null} the shell command whose confirmation is open, and since when it is on screen (performance.now() in the frame after the one that drew it; Infinity until then) */ confirmShell: null,
  /** @type {Set<string>} sessions whose agents the window shows all, on a time axis, not only those not finished */ agentsOpen: new Set(),
  /** @type {Set<string>} sessions whose agents not finished the window shows past the first few */ agentsUnfolded: new Set(),
  /** @type {Set<string>} sessions whose agents their cards In progress show a row each, not in one line */ cardAgents: new Set(),
  /** @type {Set<string>} questions already brought up a second time */ reminded: new Set(),
  /** @type {Set<string>} sides of a question (`before-<id>`, `after-<id>`) whose long text is unfolded */ contextOpen: new Set(),
  /** @type {Set<string>} folds of a conversation unfolded: runs of messages between tool calls, by their first message, and agents' reports */ stepsOpen: new Set(),
  /** @type {Set<string> | null} failures already noticed */ failuresSeen: null,
  offline: false,
  /** the desk answered that this device is not allowed */ refused: false,
  /** @type {string | null} when the desk shown was saved on this device, while the computer does not answer */ savedAt: null,
  /** @type {string | null} when the desk shown was last the desk's own, fresh or saved */ updatedAt: null,
  loaded: false,
  /** @type {Shown | null} what the window shows; null while it is closed */ shown: null,
  /** @type {string | null} what the window's session had said when its conversation was fetched */ panelHeard: null,
  /** @type {PanelTab} the window's part shown while only one fits */ panelTab: /** @type {PanelTab} */ ("conversation"),
  /** @type {Map<string, boolean>} projects the developer folded (true) or unfolded on the board; the rest fold on a phone only */ folds: new Map(),
  /** Done drawn whole, from «+N more», rather than each project's latest (DONE_LATEST) */ doneWhole: false,
  /** @type {string | null} the item the window shows, when its session asks several things */ panelAsk: null,
  /** @type {Set<string>} items the window shows folded to one line, by item key: still open, answered later */ askFolded: new Set(),
  /** @type {Set<string>} questions whose earlier conversation is unfolded */ unfolded: new Set(),
  /** @type {Map<string, ConversationEntry[]>} */ conversations: new Map(),
};

/** The session whose conversation the window shows; null with the window closed, or on a card no session holds. */
export const shownSession = () => ui.shown?.sid ?? null;

/** @param {string} id */
export const S = (id) => sessionById.get(id);
/** Whether what the desk does not list can show: it cannot, unless the desk could not read some of its records, or is a saved copy, which do not say. */
export const absent = () => (data.problems.length || ui.savedAt ? undefined : false);
/** The session said something the developer has not opened yet. @param {Session} s */
export const unread = (s) => !!s.lastMessage && (!s.readAt || s.readAt < s.lastMessage.at);

/** @param {string} sid @param {string} name */
export const agentOf = (sid, name) => data.agents.find((a) => a.sessionId === sid && a.name === name);
/** @param {string} sid */
export const metricsOf = (sid) => data.metrics.find((m) => m.sessionId === sid);
/** @param {Agent} a */
export const waitingOn = (a) => (a.state === "blocked" ? a.after.filter((n) => agentOf(a.sessionId, n)?.state !== "done") : []);
/** When an agent ended: failed, the time it failed. @param {Agent} a */
const failedAt = (a) => a.endedAt ?? a.updatedAt;
/** toldByResults of each session of the data drawn, asked once per agent: no code changes a session, agent or result in place. @type {WeakMap<Session, Set<Agent>>} */
const toldOf = new WeakMap();
/**
 * The failed agents of session `s` a failed result of it stands for: each result, in time order, for the latest
 * failure before it since the last turn ended that no earlier result stood for, so one result tells of one failure.
 * @param {Session} s @returns {Set<Agent>}
 */
function toldByResults(s) {
  const known = toldOf.get(s);
  if (known) return known;
  const since = s.turnEndedAt === undefined ? -Infinity : Date.parse(s.turnEndedAt);
  const own = recordsOf(s.id);
  const failures = own.agents.filter((a) => a.state === "failed" && Date.parse(failedAt(a)) > since).map((a) => ({ at: Date.parse(failedAt(a)), a }));
  const results = own.results.filter((r) => r.status === "failed").map((r) => ({ at: Date.parse(r.at), a: undefined }));
  // At the same time, the failure comes first: the result tells of it.
  const events = [...failures, ...results].sort((x, y) => x.at - y.at || (x.a ? -1 : 0) - (y.a ? -1 : 0));
  /** @type {Agent[]} failures so far that no result stood for yet */
  const before = [];
  /** @type {Set<Agent>} */
  const told = new Set();
  for (const { a } of events) {
    if (a) before.push(a);
    else {
      const latest = before.pop();
      if (latest) told.add(latest);
    }
  }
  toldOf.set(s, told);
  return told;
}
/**
 * It failed and its session has told the developer nothing of it since: no turn ended, and no failed result it
 * posted stands for it (toldByResults). Once it has, the session has seen the failure and told of it (in its reply,
 * or as that result, which the desk then shows instead), and the agent is one more failed row in its list. A
 * session off the desk (ended, gone, forgotten) tells no more: its failure holds until the developer sees it, the
 * session read after it (opened, or forgotten), never by the session leaving. Blocked, idle and stuck agents get
 * no such end: they are still open, and may need a look after any turn.
 * @param {Agent} a
 */
export const failedUnseen = (a) => {
  const s = S(shownIn(a));
  if (a.state !== "failed" || s === undefined) return false;
  const at = Date.parse(failedAt(a));
  if (s.turnEndedAt !== undefined && at <= Date.parse(s.turnEndedAt)) return false;
  if (toldByResults(s).has(a)) return false;
  return onDesk(s) || s.readAt === undefined || Date.parse(s.readAt) <= at;
};
/**
 * Up to when reading a session reads what it holds (ms): its last message not read yet, and the failures it took
 * off the desk (failedUnseen); null when reading it ends nothing. The one key every view reading it marks it by.
 * @param {Session} s
 */
export function readUpTo(s) {
  const failed = onDesk(s) ? [] : recordsOf(s.id).agents.filter(failedUnseen).map(failedAt);
  const times = [...(s.lastMessage && unread(s) ? [s.lastMessage.at] : []), ...failed].map(Date.parse);
  return times.length ? Math.max(...times) : null;
}

/** @param {Session} s */
export const sessionName = (s) => s.title ?? `${TEXT.unnamed} ${s.id.slice(0, 6)}`;
/** "project › session", the one way a session is named on the page. @param {Session | undefined} s */
export const label = (s) => (s ? `${s.project.name} › ${sessionName(s)}` : "?");
/** A session's name by its id; the id itself when the desk does not have it. @param {string} sid */
export const nameOf = (sid) => {
  const s = S(sid);
  return s ? sessionName(s) : sid;
};

/**
 * Whether project `name` is on the desk: not one the developer closed (the state's `closedProjects`), which
 * no list and no count holds but the Closed list, the history and the search. @param {string | undefined} name
 */
export const projectOpen = (name) => !data.closedProjects.some((p) => p.name === name);
/** Whether project `name` is shown: open, and chosen in the filter or the filter shows all. @param {string | undefined} name */
export const inSelected = (name) => projectOpen(name) && (ui.projects.size === 0 || (name !== undefined && ui.projects.has(name)));
/** @param {string} sid */
export const inProject = (sid) => inSelected(S(sid)?.project.name);
/** Chooses the projects the board shows (none: all of them), kept on this device. @param {Iterable<string>} names */
export function chooseProjects(names) {
  ui.projects = new Set(names);
  if (!keepsDevice()) return; // this page's only, until it may write again
  if (ui.projects.size) deviceStorage.setItem(PROJECTS_KEY, JSON.stringify([...ui.projects]));
  else localStorage.removeItem(PROJECTS_KEY);
}
onKeepsAgain(() => localStorage.getItem(PROJECTS_KEY) === null && chooseProjects(ui.projects));
/** Shows project `name` with those chosen, which stay; a project the desk cannot name shows every one. @param {string | undefined} name */
export function addProject(name) {
  chooseProjects(name === undefined ? [] : [...ui.projects, name]);
}
/** Chooses the question shown open in Waiting on you; from a project not chosen in the filter, its project joins the chosen ones. @param {string} sessionId @param {string} key its item's */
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
 * The projects the filter offers: every one with a board (read or not), and every one with a session
 * on the desk or holding something (holdsAny), or an open review; by name, none of them closed.
 */
export function projectNames() {
  const current = (/** @type {Session} */ s) => onDesk(s) || holdsAny(s);
  return [...projectsOf(data.sessions.filter(current), data.boards, data.reviews.filter(inToReview))].filter(projectOpen).sort();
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
  const questions = group ? recordsOf(q.sessionId).questions.filter((x) => x.group?.id === group).sort((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0)) : [q];
  return { key: itemKey(q), questions, open: questions.filter((x) => x.status === "open") };
}
/** Open questions as items, in their order, one per group. @param {Question[]} open */
export function itemsOf(open) {
  const keys = new Set();
  return open.filter((q) => !keys.has(itemKey(q)) && keys.add(itemKey(q))).map(itemOf);
}
export const openItems = () => itemsOf(openQuestions());
/** The sessions that ask, oldest question first: each once, where its first item stands. */
export const askingSessions = () => [...new Set(openItems().flatMap((it) => it.questions.slice(0, 1).map((q) => q.sessionId)))];
/** @param {Result} r */
export const isNew = (r) => !r.seenAt && (!data.seen || r.at > data.seen.since);
/**
 * Forgets, of what the page keeps per session (by its id), every session the desk no longer has: one ended and
 * forgotten starts afresh if it comes back. @param {{ keys(): Iterable<string>, delete(id: string): boolean }} kept
 */
export function forgetGone(kept) {
  const ids = new Set(data.sessions.map((s) => s.id));
  for (const id of [...kept.keys()]) if (!ids.has(id)) kept.delete(id);
}
/** @param {Session} s */
export const isLive = (s) => s.state !== "ended" && !data.gone.includes(s.id);
// A compaction cancelled in its terminal tells nothing until the session's next turn: past this, it is over.
const COMPACTING_SHOWN_MS = 10 * 60_000;
/** The compaction of its context under way, if any: a session ended or gone compacts nothing. @param {Session} s */
export const compactingNow = (s) => (s.compacting && isLive(s) && Date.now() - Date.parse(s.compacting.since) < COMPACTING_SHOWN_MS ? s.compacting : null);
/** A turn's end a check refused before, its checks running again: the turn is not over yet. @param {Session} s */
export const checksAgain = (s) => !!s.checkReopened && isLive(s) && data.checking.includes(s.id);
/** A session the desk knows still running: a lock any other names has ended, as the lock rules count it. @param {string} id */
export const runs = (id) => {
  const s = S(id);
  return s !== undefined && isLive(s);
};
/** In a turn of its own, by its record, while it still runs: one whose process is gone works on nothing, whatever its record says. @param {Session} s */
export const inTurn = (s) => s.state === "working" && isLive(s);
/** The session's own turn at work: in its turn, its checks running again, or compacting. @param {Session} s */
export const turnAtWork = (s) => inTurn(s) || checksAgain(s) || !!compactingNow(s);
/** Since when a session that runs no more left its work (stoppedAt); null when that is not known. @param {Session} s */
export const leftSince = (s) => (isLive(s) ? null : (stoppedAt(s) ?? null));
/** Ended with a question open and not looked at since: its question must not vanish unseen. @param {Session} s */
export const endedUnseen = (s) => s.state === "ended" && s.endedAsking === true && unread(s);

/** Where a review comes from, as the page names it: its session, or its project once the session left the store. @param {Review} r */
export const reviewSource = (r) => {
  const s = S(r.sessionId);
  return s ? label(s) : r.project.name;
};
/** Its latest round calls the developer until opened, by the desk's cut-off (reviewNeedsYou). @param {Review} r */
export const needsYou = (r) => reviewNeedsYou(r, data.reviewAlertsSince);
/** @param {Review} a @param {Review} b */
const byLatestRound = (a, b) => latestRoundAt(a).localeCompare(latestRoundAt(b));
/** At work, a session whose adapter delivers mid-turn gets a message from the desk at its next step. @param {Session} s */
export const midTurn = (s) => inTurn(s) && s.takesMessagesWhileWorking === true;
/** A message from the desk reaches the session now: it listens for one, or takes them while it works. @param {Session} s */
export const takesMessages = (s) => data.listening.includes(s.id) || midTurn(s);

/** What a session asks that is still open, in the order asked. @param {string} sid */
export const asksOf = (sid) => recordsOf(sid).open.slice();
/** On the desk: it runs, or its process is gone while it still asks or ended unseen, so what it asked can be forgotten with it. @param {Session} s */
export const onDesk = (s) => isLive(s) || endedUnseen(s) || recordsOf(s.id).open.length > 0;

/** An answer or message is on its way to the desk, or an image to the store: leaving now would lose it. */
export const inFlight = () => ui.sending.size > 0 || [...ui.uploading.values()].some((n) => n > 0);

/** Answered from the desk a moment ago, or its answer on its way: where it shows, it says so before it goes. @param {Question} q */
export const answeredNow = (q) => ui.sending.has(`answer-${q.id}`) || (ui.resolved.get(q.id) ?? 0) > Date.now();

/** The item whose last question was just answered from the desk, while its card still says so. */
function resolvedItem() {
  const q = data.questions.find((x) => itemKey(x) === ui.sel && x.status !== "open" && answeredNow(x));
  return q ? itemOf(q) : undefined;
}
/**
 * The item shown open, answerable in one step: the one selected, else the one just answered while it says
 * so, else the oldest; selected from then on. @param {Item[]} items open, oldest first
 */
export function selectedItem(items) {
  const selected = items.find((it) => it.key === ui.sel) ?? resolvedItem() ?? items[0];
  ui.sel = selected?.key ?? null;
  return selected;
}

/** @typedef {{ items: readonly Item[], reviews: readonly Review[], failures: readonly Result[], failedAgents: readonly Agent[], results: readonly Result[] }} Held */
/**
 * What a session has for the developer, shown in the card it holds: its questions still open, as items, its
 * open reviews, its failures not looked at yet (results, and agents failed it has not told of: failedUnseen) and its
 * other results not seen yet. Read once per state, its lists frozen: every caller gets the same ones.
 * @param {string} sid @returns {Held}
 */
export function heldFor(sid) {
  const known = heldNow.get(sid);
  if (known) return known;
  const own = recordsOf(sid);
  const fresh = own.results.filter(isNew);
  const held = {
    items: itemsOf(own.open),
    reviews: own.reviews.filter(inToReview),
    failures: fresh.filter((r) => r.status === "failed"),
    failedAgents: own.agents.filter(failedUnseen),
    results: fresh.filter((r) => r.status !== "failed"),
  };
  for (const list of Object.values(held)) Object.freeze(list);
  heldNow.set(sid, held);
  return held;
}
/**
 * What a session waits on the developer for, by kind in the order that needs them most (AGENTS.md, Decisions
 * first): the oldest of its questions open (or answered from the desk a moment ago, while that shows), of its
 * review rounds not opened yet (opened, they wait at their pace), of its failures not looked at, and, once the
 * session runs no more, last, of its reviews still the developer's to answer (awaitsDeveloper), which its card
 * would otherwise take to Done; undefined, none.
 * @param {string} sid @param {ReturnType<typeof heldFor>} held
 */
function waitsBy(sid, { reviews, failures, failedAgents }) {
  const oldest = (/** @type {string[]} */ times) => times.sort()[0];
  return [
    oldest(recordsOf(sid).questions.filter((q) => q.status === "open" || answeredNow(q)).map((q) => q.askedAt)),
    oldest(reviews.filter(needsYou).map(latestRoundAt)),
    oldest([...failures.map((r) => r.at), ...failedAgents.map(failedAt)]),
    runs(sid) ? undefined : oldest(reviews.filter(awaitsDeveloper).map(latestRoundAt)),
  ];
}
/** The kind of what a session waits for that needs the developer most (waitsBy's first given); -1, none. @param {ReturnType<typeof waitsBy>} by */
const firstKind = (by) => by.findIndex((t) => t !== undefined);
/** It waits on the developer only for reviews its ended session left (waitsBy's last kind): in Waiting on you, never counted. @param {string} sid */
export const waitsAtTheirPace = (sid) => {
  const by = waitsBy(sid, heldFor(sid));
  return firstKind(by) === by.length - 1;
};
/** Since when a session waits on the developer: the oldest of what it waits for (waitsBy); null while it waits on nothing. @param {string} sid @param {ReturnType<typeof heldFor>} [held] */
export const waitsSince = (sid, held = heldFor(sid)) => waitsBy(sid, held).flatMap((t) => t ?? []).sort()[0] ?? null;
/**
 * Where a session stands among those that wait on the developer, as text that sorts first the one that needs
 * them most: a question before a review round, a round before a failure, a failure before a review an ended
 * session left unanswered, each the oldest first (waitsBy). The
 * board orders its projects and their cards in Waiting on you by it; null while it waits on nothing.
 * @param {string} sid @param {ReturnType<typeof heldFor>} [held]
 */
export function needRank(sid, held = heldFor(sid)) {
  const by = waitsBy(sid, held);
  const kind = firstKind(by);
  return kind === -1 ? null : `${kind} ${by[kind]}`;
}

/** It holds something for the developer, off the desk too: it waits on them (waitsSince) or has results not seen yet. @param {Session} s */
export const holdsAny = (s) => {
  const held = heldFor(s.id);
  return waitsSince(s.id, held) !== null || held.results.length > 0;
};

/**
 * What waits on the developer, oldest first: questions and permission prompts, review rounds not opened yet
 * and failures not looked at yet (results, and agents failed unseen); in the projects the filter shows
 * (`shown`), or in the others: the filter hides it, never that it waits. A question or failure whose session
 * left the store is not counted: the board has no card to show it in; nor is what waits in a closed project.
 * @param {boolean} shown
 */
export function waiting(shown) {
  const here = (/** @type {string | undefined} */ name) => name !== undefined && projectOpen(name) && inSelected(name) === shown;
  const project = (/** @type {string} */ sid) => S(sid)?.project.name;
  return {
    questions: data.questions.filter((q) => q.status === "open" && here(project(q.sessionId))),
    reviews: data.reviews.filter((r) => needsYou(r) && here(r.project.name)).sort(byLatestRound),
    failures: newFailures().filter((r) => here(project(r.sessionId))),
    failedAgents: unseenFailedAgents().filter((a) => here(project(shownIn(a)))),
  };
}
/** @typedef {ReturnType<typeof waiting>} Waiting */
/** How many things wait in `w`: questions asked together wait for an answer each. @param {Waiting} w */
export const howMany = (w) => w.questions.length + w.reviews.length + w.failures.length + w.failedAgents.length;

/**
 * How much waits on the developer, what Waiting on you lists (the title counts it): `count` every project's,
 * `elsewhere` that of projects the filter does not show. A session that finished with a report and asked
 * nothing is not counted: its card marks the message as new.
 */
export function waitingOnYou() {
  const elsewhere = howMany(waiting(false));
  return { count: howMany(waiting(true)) + elsewhere, elsewhere };
}

/** How much a phone's push counts (pushedKeys), the app's badge with it: on the desk's state, whose questions leave out those still being written. */
export const pushedCount = () => pushedKeys(data.questions.filter((q) => q.status === "open"), data.sessions, data.reviews, data.reviewAlertsSince, data.closedProjects.map((p) => p.name)).length;

/** Failed results not looked at yet, oldest first. */
const newFailures = () => data.results.filter((r) => isNew(r) && r.status === "failed").sort((a, b) => a.at.localeCompare(b.at));
/** Agents failed unseen (failedUnseen), oldest first. */
const unseenFailedAgents = () => data.agents.filter(failedUnseen).sort((a, b) => Date.parse(failedAt(a)) - Date.parse(failedAt(b)));
