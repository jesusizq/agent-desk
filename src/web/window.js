// @ts-check
// The window, the one place a card or a session opens: the session's conversation beside the board card it works
// on, or the card alone while no session holds it. Its head says what it is and how it stands, and holds what the
// desk types in its terminal. Nearly the whole screen on a computer, all of it on a phone.
import { closeWindows, codePointMarks, dialog, h, icon, patch } from "./dom.js";
import { arrive } from "./motion.js";
import { TEXT } from "./text.js";
import { standWord } from "./agents.js";
import { cardAt, cardCarrying, countOf, isCard, refKey, refOf } from "./board-status.js";
import { editShows, titleEdit } from "./card-edits.js";
import { cardPart } from "./card-part.js";
import { cardActs } from "./deletes.js";
import { chat } from "./chat.js";
import { compactButton, compactWith, contextGauge, endButton, interruptButton } from "./control.js";
import { loadConversation, notSent } from "./conversation.js";
import { keepTake, shownMic } from "./dictate.js";
import { draftsOf } from "./drafts.js";
import { closeFind, find, findBar, openFind, paintFind } from "./find.js";
import { fromEnd as distanceToEnd, followPanel, NEAR_END, toEndButton } from "./follow.js";
import { fitNewBoxes, onCardPart, onConversation, ONE_COLUMN, TABBED } from "./layout.js";
import { noteVersion } from "./notes.js";
import { dialogHead, drawnMenu, forgetMenu, goLink, newMark, projectMark } from "./pieces.js";
import { projectOf } from "./projects.js";
import { shownReplies } from "./replies.js";
import { askAgain, markRead, seeResults } from "./seen.js";
import { sentShows } from "./sent.js";
import { switcherButton } from "./switcher.js";
import { renderStatusOver, statusShows } from "./server.js";
import { count } from "./status.js";
import { ago } from "./format.js";
import { asksOf, data, heldFor, isLive, leftSince, metricsOf, needsYou, page, S, sessionName, shownAgents, shownSession, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("./board-status.js").Placed} Placed */
/** @typedef {import("./board-status.js").CardRef} CardRef */
/** @typedef {import("./state.js").PanelTab} PanelTab */
/** @typedef {import("./state.js").Shown} Shown */
/** @typedef {import("./dom.js").Child} Child */

const d = dialog("session");

/**
 * What the window draws, as the desk has it now: the session, and the card by its reference (`ref`), its `title` and
 * where it is (`at`), which a board that cannot be read (`unreadable`, why) does not say.
 * @typedef {{ project: string, s: Session | undefined, ref: CardRef | null, title: string | null, at: Placed | null, unreadable: string | null }} Now
 */

/** @param {string} project */
const boardOf = (project) => data.boards.find((b) => b.project === project);

/** Why a project's board cannot be read; null when it can, or has none. @param {string} project */
function whyUnread(project) {
  const board = boardOf(project);
  return board && "unreadable" in board ? board.unreadable : null;
}

/**
 * Opens a board card, which the window stays on, renamed too: beside the conversation of the session holding it, ended
 * too, while the desk has one. @param {string} project @param {import("./board-status.js").Named} card
 */
export function openCard(project, card) {
  const ref = refOf(card);
  const lock = cardAt(boardOf(project), ref)?.card.lock;
  show({ sid: lock !== undefined && S(lock) ? lock : null, card: { project, ref, title: card.title } });
}

/** Opens a session: its conversation, beside the card that carries it at each moment, when it holds one. @param {string} sid */
export function openSession(sid) {
  if (S(sid)) show({ sid, card: null });
}

/** @param {Shown} next */
function show(next) {
  closeWindows(d); // one of them over it would hide it
  // Left open, its ⋯ would act on the session and the card shown next.
  forgetMenu();
  if (!d.open) {
    nearby = [];
    place = null;
  }
  if (!d.open || shownSession() !== next.sid) {
    ui.panelAsk = null;
    ui.confirmShell = null;
    ui.armed = null;
    closeFind();
  }
  ui.shown = next;
  // On its conversation, which holds what a session asks, says and does.
  ui.panelTab = "conversation";
  ui.panelHeard = null;
  askAgain();
  // Drawn before it opens, for its title to take the focus; its boxes are measured once it is laid out.
  if (!draw()) return;
  if (!d.open) d.showModal();
  fitNewBoxes(d);
  renderPanel();
}

/**
 * The window's session and card, as the desk has them now; null once it has neither. The session stays the one it
 * opened on, whoever holds the card later: its conversation is never taken away while it is read. The card is the one
 * the developer opened, renamed or given an id since too, until its board, read, no longer has it; else the one that
 * carries the session now. A card a session takes gets its conversation.
 * @returns {Now | null}
 */
function settle() {
  if (!ui.shown) return null;
  const { sid, card } = ui.shown;
  const found = card ? cardAt(boardOf(card.project), card.ref) : undefined;
  const s = S(sid ?? found?.card.lock ?? "");
  // Kept as the board has it now: by its id once it has one, so a later rename does not lose it.
  const asked = card && found ? { project: card.project, ref: refOf(found.card), title: found.card.title } : card && whyUnread(card.project) !== null ? card : null;
  const project = asked?.project ?? s?.project.name;
  if (project === undefined) return null;
  ui.shown = { sid: s?.id ?? null, card: asked };
  const at = found ?? (s ? cardCarrying(boardOf(project), s.id) : undefined) ?? null;
  return { project, s, ref: at ? refOf(at.card) : (asked?.ref ?? null), title: at?.card.title ?? asked?.title ?? null, at, unreadable: whyUnread(project) };
}

// ---------- The focus, back where it was ----------

const boardCards = () => [...document.querySelectorAll(".pv-board .pv-card:not([data-leaving])")].flatMap((c) => (c instanceof HTMLElement ? [c] : []));
/** A card as the board tells it from the rest: its key is one per project. @param {HTMLElement} c */
const cardId = (c) => `${c.dataset.project ?? ""} ${c.dataset.key}`;
/** The board cards (cardId) that take the focus as the window closes: its own, else the ones after it, else those before it, as the board was. @type {string[]} */
let nearby = [];
/** Finds its card on the board behind the window, where it still is: of `project`, by its reference; else the session's dotted card. @param {string} project @param {string | null} sid @param {CardRef | null} ref */
function rememberCard(project, sid, ref) {
  const was = boardCards();
  const i = was.findIndex((c) => (ref ? c.dataset.project === project && c.dataset.card === refKey(ref) : c.dataset.key === `nc-${sid}`));
  if (i >= 0) nearby = [...was.slice(i), ...was.slice(0, i).reverse()].map(cardId);
}
// The browser gives the focus back to what opened the window; gone from the page since (a dotted card whose results
// are now seen), or with nothing focused then, a card takes it.
d.addEventListener("close", () => {
  if (d.open) return; // opened again before this was told
  closeFind();
  ui.shown = null;
  ui.focusAfter = null;
  // Its ⋯ left open does not come back open with the next window: its rows stay in the closed dialog, unseen.
  if (ui.menu === WINDOW_MENU) forgetMenu();
  const now = boardCards();
  const card = nearby.map((id) => now.find((c) => cardId(c) === id)).find((c) => c !== undefined);
  nearby = [];
  if (document.activeElement === document.body) card?.focus({ preventScroll: true });
  page.render(); // what was being written to a session off the desk has no box now
});

/**
 * Answered with the keys, what takes the question's place at the foot (the next one, or the box to write to the
 * session) is ready to type in once drawn, unless the developer went elsewhere.
 */
function focusNextBox() {
  if (!d.open || ui.focusAfter === null) return;
  const box = d.querySelector(".chat-footer textarea:not([readonly])");
  if (!(box instanceof HTMLTextAreaElement) || box.dataset.key === `answer-${ui.focusAfter}`) return;
  ui.focusAfter = null;
  if (document.activeElement === document.body) box.focus({ preventScroll: true });
}

// ---------- Its head and its tabs ----------

/**
 * Where the card is and its id, how its session stands (since when it left a card In progress, as the board says
 * it), and how full the session's context is, Compact beside it. @param {Now} w
 */
function where({ project, s, at, unreadable }) {
  const t = TEXT.window;
  const left = s !== undefined && at?.column === "Doing" && at.card.lock === s.id ? leftSince(s) : null;
  const stands = s === undefined ? null : !isLive(s) ? (left ? TEXT.work.left(ago(left)) : s.state === "ended" ? TEXT.projects.stands.ended : TEXT.gone) : asksOf(s.id).length ? h("span", { class: "win-asks" }, t.waitsAnswer) : standWord(s);
  const id = at?.card.id;
  const says = [projectMark(project), at ? TEXT.projects.columns[at.column] : unreadable !== null ? t.boardUnread : t.noCard, id === undefined ? null : h("span", { class: "win-id num" }, `#${id}`), stands, s ? contextGauge(s, metricsOf(s.id), compactButton(s, draw)) : null].filter((x) => x !== null);
  // Each with the dot after it, so a line that wraps starts with words.
  return says.map((x, i) => h("span", { class: "win-fact" }, x, i < says.length - 1 ? h("span", { class: "sep" }, "·") : null));
}

/**
 * Its head: where the card is, its title (a card's, a click away from renaming it: card-edits.js), and what acts
 * on its session and on its card: Interrupt, the way to its terminal, its ⋯ (moreMenu), the search and the live
 * sessions' switcher, which shows another conversation without going back to the board. On a phone the ⋯ ends
 * their row, beside Close. What Compact types goes under it all: shown or gone, it moves none of them. @param {Now} w
 */
function head(w) {
  const { project, s, at } = w;
  const name = w.title ?? (s ? sessionName(s) : "");
  // Whole in its tooltip: a phone cuts a long one.
  const title = at ? titleEdit({ project, at, redraw: draw, renamed: (to) => renamed(project, at, to) }, count(countOf(at.card))) : h("span", { title: name }, codePointMarks(name));
  return dialogHead(d, where(w), title, s || at ? h("div", { class: "win-acts", "data-key": "acts" }, ...(s ? sessionActs(s, moreMenu(w)) : [moreMenu(w)])) : null, s ? compactWith(s) : null);
}
/** What acts on its session, with its ⋯ (`more`), in the order they are drawn and reached. @param {Session} s @param {Child} more */
function sessionActs(s, more) {
  const interrupt = interruptButton(s, draw);
  const go = goLink(s, "secondary win-go", icon("go"), TEXT.goTo);
  const search = h("button", { class: "secondary find-open", "data-key": "find", title: TEXT.find.open, "aria-label": TEXT.find.open, "aria-pressed": String(find.open), onclick: () => (find.open ? (closeFind(), draw()) : findIn()) }, icon("search"));
  const sessions = switcherButton("win-sw");
  return ONE_COLUMN.matches ? [go, interrupt, sessions, search, more] : [interrupt, go, more, search, sessions];
}

/** The key of its ⋯ (pieces.js drawnMenu). */
const WINDOW_MENU = "window";
/**
 * Its ⋯: what takes the card off the board («Archive», «Delete»: deletes.js), which closes the window too, and ending
 * the session (control.js endButton), a row each; none while it holds neither. @param {Now} w
 */
function moreMenu({ project, s, at }) {
  const end = s ? endButton(s, draw) : null;
  if (!at && !end) return null;
  // What End does is written under it, not only in a tooltip: a finger has none.
  return drawnMenu(WINDOW_MENU, TEXT.window.more, (close) => [at ? cardActs(project, at, () => (close(), d.close())) : null, end ? h("span", { class: "menu-why" }, end, h("small", {}, TEXT.control.endHint)) : null], { draw });
}

const TABS = /** @type {const} */ (["conversation", "card"]);
/** @param {PanelTab} tab */
const tabId = (tab) => `wtab-${tab}`;
/** @param {PanelTab} tab */
const partId = (tab) => `win-${tab}`;

/** @param {PanelTab} tab */
function showTab(tab) {
  if (tab === "card") closeFind();
  ui.panelTab = tab;
  drawPart();
}
/** Draws the window on another part of it, then the page: what that part shows is read, or seen. */
function drawPart() {
  draw();
  page.render();
}

/**
 * The window's parts as tabs, where they do not fit side by side; the card's says when it holds something new for
 * the developer. Left and Right move between them, the one shown the only one Tab stops at. @param {Now} w
 */
function tabs({ s, title, at }) {
  const held = s ? heldFor(s.id) : null;
  const fresh = held !== null && ui.panelTab !== "card" && (held.reviews.some(needsYou) || held.failures.length + held.failedAgents.length + held.results.length > 0);
  /** @param {PanelTab} tab @param {Child} content */
  const tab = (tab, content) =>
    h("button", { class: "ptab", role: "tab", id: tabId(tab), "aria-selected": String(ui.panelTab === tab), "aria-controls": partId(tab), tabindex: ui.panelTab === tab ? "0" : "-1", "data-tab": tab, onclick: () => showTab(tab) }, content);
  /** @param {Event} e */
  const arrows = (e) => {
    const step = e instanceof KeyboardEvent && !e.altKey && !e.ctrlKey && !e.metaKey && /^Arrow(Left|Right)$/.test(e.key);
    if (!step) return;
    e.preventDefault();
    const next = TABS.find((t) => t !== ui.panelTab) ?? "conversation";
    showTab(next);
    document.getElementById(tabId(next))?.focus();
  };
  const t = TEXT.window;
  return h(
    "div",
    { class: "ptabs", role: "tablist", "aria-label": t.tabs, onkeydown: arrows },
    tab("conversation", t.conversation),
    tab("card", [title === null ? t.session : t.card, at ? count(countOf(at.card)) : null, fresh ? newMark() : null]),
  );
}

/** What makes a part of the window a tab's panel, out of reach while the other one shows; beside the other, a region with its name. @param {PanelTab} tab @param {boolean} tabbed @param {string} name */
const asPart = (tab, tabbed, name) => ({ id: partId(tab), hidden: tabbed && ui.panelTab !== tab, ...(tabbed ? { role: "tabpanel", "aria-labelledby": tabId(tab) } : { "aria-label": name }) });

// ---------- Drawing ----------

/**
 * A card renamed in the window, which names it by its title (it had no id yet), is named by its new one: the window
 * stays on it. @param {string} project @param {Placed} at as the page had it before the rename @param {string} title
 */
function renamed(project, at, title) {
  const card = ui.shown?.card;
  if (ui.shown && card && card.project === project && "title" in card.ref && isCard(card.ref, at.card)) ui.shown = { ...ui.shown, card: { project, ref: { title }, title } };
}

/** Draws the window: its head, then its parts, side by side or the one its tabs show. With nothing left to show it closes, and false. */
function draw() {
  const w = settle();
  if (!w) {
    ui.shown = null;
    d.close();
    return false;
  }
  const { project, s, ref } = w;
  rememberCard(project, s?.id ?? null, ref);
  const tabbed = s !== undefined && TABBED.matches;
  // With no tabs to say it, the card's tab is not kept: narrowed later, the window would hide the box being typed in.
  if (!tabbed) ui.panelTab = "conversation";
  const conversation = onConversation();
  // A confirmation out of sight goes: shown again, its Run would already be live.
  if (!d.open || !conversation) ui.confirmShell = null;
  const t = TEXT.window;
  const scrolled = keepScroll(conversation && s ? s.id : null);
  const arrived = arrival();
  const takeKept = keepTake(d);
  d.toggleAttribute("data-solo", s === undefined);
  patch(
    d,
    head(w),
    tabbed ? tabs(w) : null,
    h(
      "div",
      { class: "win-parts" },
      s
        ? h(
            "section",
            { class: "win-conv", "data-key": "conversation", ...asPart("conversation", tabbed, t.conversation) },
            find.open ? findBar(s.id, draw) : null,
            h("div", { class: "session-body", "data-key": `body-${s.id}`, "data-session": s.id, "data-fetched": fetched(s.id) }, chat(s, draw)),
            toEndButton(),
          )
        : null,
      h("section", { class: "win-card", "data-key": `card-${project}-${ref === null ? s?.id : refKey(ref)}`, ...asPart("card", tabbed, ref === null ? t.session : t.card) }, cardPart(w, draw)),
    ),
  );
  ui.panelDrawn = shows(w);
  fitNewBoxes(d);
  arrived();
  focusNextBox();
  scrolled();
  followPanel();
  paintFind();
  // A part that says the desk's status may have come or gone: a change within the window, which onWindowChange does not see.
  renderStatusOver();
  takeKept();
  return true;
}
for (const layout of [TABBED, ONE_COLUMN]) layout.addEventListener("change", () => d.open && ui.shown && drawPart());

/** Whether a session's conversation has been fetched, as its body says. @param {string} sid */
const fetched = (sid) => (ui.conversations.has(sid) ? "yes" : "no");

/** Where the conversation was scrolled when last drawn over, which it keeps behind the card's tab: hidden, an element has no scroll. @type {{ sid: string | undefined, fetched: string | undefined, putBack: (body: Element) => void, fromEnd: number } | null} */
let place = null;
/**
 * Remembers the message at the top of the conversation and how far from it, not a scroll in pixels: at another width
 * (a phone turned meanwhile) its messages wrap anew. The function returned scrolls to it again.
 * @param {Element} body @returns {(body: Element) => void}
 */
function topMessage(body) {
  const { scrollTop, clientWidth } = body;
  const edge = body.getBoundingClientRect().top;
  /** @type {Element | null} */
  let first = null;
  for (const el of body.querySelectorAll(".conversation [data-key]")) {
    if (el.getBoundingClientRect().bottom <= edge) continue;
    if (first && !first.contains(el)) break;
    first = el; // the innermost: a fold's message, not the fold
  }
  const key = first?.getAttribute("data-key") ?? "";
  const { top, height } = first?.getBoundingClientRect() ?? { top: edge, height: 0 };
  const offset = top - edge;
  return (now) => {
    const el = first && now.querySelector(`.conversation [data-key="${CSS.escape(key)}"]`);
    if (!el) return void (now.scrollTop = scrollTop);
    const r = el.getBoundingClientRect();
    // Cut at the top and wrapped anew, as much of it stays above; at the same width (a fold of it opened), what is above keeps its height.
    const above = offset < 0 && height > 0 && now.clientWidth !== clientWidth ? (offset * r.height) / height : offset;
    now.scrollTop += r.top - now.getBoundingClientRect().top - above;
  };
}

/**
 * The conversation reads bottom up: it opens at the latest message, as its messages arrive too, and follows new ones, unless
 * the developer scrolled up to read. Read before a drawing; the function returned puts the scroll in its place after it.
 * @param {string | null} sid the session whose conversation the drawing shows; null when it shows none
 */
function keepScroll(sid) {
  const before = d.querySelector(".session-body");
  if (d.open && before instanceof HTMLElement && before.clientHeight > 0) place = { sid: before.dataset.session, fetched: before.dataset.fetched, putBack: topMessage(before), fromEnd: Math.max(0, distanceToEnd(before)) };
  if (sid === null) return () => {};
  const fromEnd = place?.fromEnd ?? 0;
  const same = place?.sid === sid && place.fetched === fetched(sid) ? place : null;
  // Followed by follow.js from where the scroll rests, so a jump to a match is not pulled back to the end.
  const atBottom = ui.panelStick && fromEnd < NEAR_END;
  return () => {
    const body = d.querySelector(".session-body");
    if (same && body) same.putBack(body);
    if (same && !atBottom && !ui.panelToEnd) return;
    ui.panelToEnd = false;
    ui.panelStick = true;
    // After layout, on whichever body is shown then.
    requestAnimationFrame(() => {
      const shown = d.querySelector(".session-body");
      // An open confirmation keeps its distance from the end: its foot, Run included, must not move under the pointer.
      if (shown) shown.scrollTop = shown.scrollHeight - shown.clientHeight - (ui.confirmShell ? fromEnd : 0);
    });
  };
}

/** A question that arrives while the window is open comes in softly at the conversation's foot, the focus staying where it is. Asked before a drawing; the function returned plays it. */
function arrival() {
  const key = ui.panelArrival;
  const find = () => (key === null ? null : d.querySelector(`[data-key="${CSS.escape(`ask-${key}`)}"]`));
  const before = d.open && find() !== null;
  return () => {
    const ask = find();
    if (d.open && ask instanceof HTMLElement && !before) arrive(ask);
    ui.panelArrival = null;
  };
}

// ---------- Following the desk ----------

/**
 * What a session has said and whether it works, and what the desk sent it that waits in its inbox (changed
 * on another device, its text is new): when it changes, its conversation is fetched again. @param {Session} s
 */
const heard = (s) => JSON.stringify([s.state, s.lastMessage?.at ?? "", s.messageCount ?? 0, data.undelivered.filter((u) => u.sessionId === s.id).map((u) => [u.messageId, u.editedAt])]);

/** Redraws the open window with the latest data, keeping the box being typed in; what it shows is read, or seen. */
export function renderPanel() {
  if (!d.open) return;
  const w = settle();
  if (!w) return void draw();
  const { s } = w;
  if (s) {
    if (onConversation()) markRead(s);
    if (onCardPart()) seeResults(heldFor(s.id).results);
    hear(s);
  }
  if (shows(w) === ui.panelDrawn) return;
  // Redrawing under a finger stops its scroll and jumps the content; wait until it rests. Not for the conversation's
  // arrival: there is nothing to read yet, and opening at its end counts as a scroll.
  const resting = Date.now() - ui.panelTouchedAt;
  const body = d.querySelector(".session-body");
  const arrived = s !== undefined && body instanceof HTMLElement && body.dataset.fetched !== fetched(s.id);
  if (resting < PANEL_REST_MS && !arrived) {
    clearTimeout(ui.panelLater);
    ui.panelLater = setTimeout(renderPanel, PANEL_REST_MS - resting);
    return;
  }
  draw();
}
const PANEL_REST_MS = 1200;
const CONVERSATION_RETRY_MS = 3000;

/** Fetches the session's conversation when it has something new to say. @param {Session} s */
function hear(s) {
  if (ui.panelHeard === heard(s)) return;
  ui.panelHeard = heard(s);
  loadConversation(s.id, (fresh) => {
    // The device's saved copy answered for a computer too slow: asked again in a moment, not at the session's next change.
    if (!fresh) setTimeout(() => shownSession() === s.id && ((ui.panelHeard = null), renderPanel()), CONVERSATION_RETRY_MS);
  });
}

/** Everything the window shows, to redraw it only when some of it changed. @param {Now} w */
function shows({ project, s, title, at, unreadable }) {
  // The card's note: a write from a file changes no board, only the version the note is read at.
  const note = at?.card.id === undefined ? null : noteVersion(project, at.card.id, s?.turnEndedAt);
  // Its ⋯ open (moreMenu), drawn by draw() as it opens and closes, and kept by a later draw.
  const always = [project, title, at, unreadable, note, ui.panelTab, TABBED.matches, editShows(), ui.menu === WINDOW_MENU, Math.floor(Date.now() / 60_000)]; // the minute: times shown as "for 5 min"
  if (!s) return JSON.stringify(always);
  const mine = (/** @type {{ sessionId: string }} */ x) => x.sessionId === s.id;
  return JSON.stringify([
    always,
    s,
    metricsOf(s.id),
    shownAgents(s.id),
    asksOf(s.id),
    data.reviews.filter(mine),
    data.branches.filter(mine),
    data.listening.includes(s.id),
    data.checking.includes(s.id),
    data.gone.includes(s.id),
    data.services.filter(mine),
    data.results.filter(mine),
    projectOf(s),
    ui.conversations.get(s.id)?.length,
    ui.conversations.get(s.id)?.at(-1)?.id, // at the store's cap a new message drops the oldest: the length stays
    [...ui.askFolded],
    [...draftsOf("message"), ...draftsOf("answer")].map(([id, draft]) => [id, draft.images]), [...ui.uploading, ...ui.sending], // the box below: images attached, a message on its way
    ui.deletedImages.size, // attached images the desk answered it does not have, drawn as placeholders
    [...notSent(s.id), ...ui.outbox.values()].filter((o) => o.sid === s.id).map((o) => [o.id, o.state, o.error, o.held]),
    statusShows(), // the status line: the desk out of reach, Reconnect, a failure said there
    [...ui.stepsOpen],
    [...ui.contextOpen],
    shownReplies(), // the chips above the box
    shownMic(), // the mic in it
    sentShows(s.id), // the ticks of what the desk sent, a copy said in place, a correction above the box
  ]);
}

/** Opens the find bar, which finds in the conversation: its tab shows. */
function findIn() {
  if (!onConversation()) showTab("conversation");
  openFind(draw);
}
// Ctrl+F (⌘F) in the window finds in its conversation, not in the page behind it; with a window over it (a zoomed picture), the browser's own.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "f") return;
  if (!d.open || shownSession() === null || document.querySelector("dialog[open]:not(#session)")) return;
  e.preventDefault();
  findIn();
});
// A hidden tab hides the confirmation too: shown again, its Run would already be live.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !ui.confirmShell) return;
  ui.confirmShell = null;
  if (d.open) draw();
});
