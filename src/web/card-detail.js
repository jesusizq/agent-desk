// @ts-check
// A board card's detail, beside the board and full screen on a phone: what it is and where it stands, the
// question or review it is parked on (answerable there), what it waits for, its subtasks, the session
// holding it with its agents and last message, and that session's results. Opening it marks those seen,
// and that session read: its last message, and the agents' failures it took off the desk.
import { h, icon, inTextField } from "./dom.js";
import { TEXT } from "./text.js";
import { standDot } from "./agents.js";
import { askAge, askKind, openAsk } from "./answer.js";
import { holderOf } from "./board-status.js";
import { NOTHING_HELD, otherNeeds, PANEL, standTag } from "./cards.js";
import { ago } from "./format.js";
import { goLink, projectMark } from "./pieces.js";
import { markResultsSeen, resultTile } from "./result.js";
import { reviewCardLine, reviewFacts } from "./review.js";
import { run } from "./server.js";
import { workLine } from "./services.js";
import { markRead, openConversation, openSession } from "./session.js";
import { count, deskSessions, lastCard, lockTag, mark, runView } from "./status.js";
import { data, heldFor, isLive, metricsOf, nameOf, page, S, sessionName, ui, waitsSince } from "./state.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("./board-status.js").Lock} Lock */
/** @typedef {import("./board-status.js").Row} Row */
/** @typedef {import("./board-status.js").TaskRow} TaskRow */
/** @typedef {import("./board-status.js").LooseRow} LooseRow */
/** @typedef {import("./projects-tab.js").Project} Project */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */

/** Results the open detail has asked the desk to mark seen, each with when a redraw may ask again: never, unless its post failed. @type {Map<string, number>} */
const seenAsked = new Map();
// A mark that failed is asked again at a later draw, never at the one its own error message makes.
const SEEN_RETRY_MS = 30_000;

/**
 * Opens a card's detail (or a dotted card's, a session holding none): a click of the developer's, so the
 * results of the session it carries are seen from now on, as they arrive (a failed result stays until dismissed).
 * Its title takes the focus. @param {string} project @param {TaskRow | LooseRow} r
 */
export function openCard(project, r) {
  ui.card = r.kind === "task" ? { project, title: r.card.title } : { project, sessionId: r.sessionId };
  seenAsked.clear();
  page.renderView({ instant: true });
  const title = document.querySelector(".pv-detail h2");
  if (title instanceof HTMLElement) title.focus({ preventScroll: true });
}

/** The board's cards as drawn, in the page's order. */
const boardCards = () => [...document.querySelectorAll(".pv-board .pv-card")].flatMap((c) => (c instanceof HTMLElement ? [c] : []));

/**
 * Closes the detail, the focus back on its card; gone with the redraw (a dotted card of a session ended,
 * its results now seen), on the card that followed it on the board, else the one before it.
 */
export function closeCard() {
  const at = ui.card;
  ui.card = null;
  if (!at) return void page.renderView({ instant: true });
  const isIt = (/** @type {HTMLElement} */ c) => ("title" in at ? c.dataset.project === at.project && c.dataset.title === at.title : c.dataset.key === `nc-${at.sessionId}`);
  const was = boardCards();
  const i = was.findIndex(isIt);
  const near = i < 0 ? [] : [...was.slice(i + 1), ...was.slice(0, i).reverse()].map((c) => c.dataset.key);
  page.renderView({ instant: true });
  const now = boardCards();
  const card = now.find(isIt) ?? near.map((key) => now.find((c) => c.dataset.key === key)).find((c) => c !== undefined);
  card?.focus({ preventScroll: true });
}

/** Closes the detail if it shows session `sid`: left open, it would mark it read again at its next draw. @param {string} sid */
export function closeCardOf(sid) {
  if (ui.card && ui.cardHolder === sid) closeCard();
}

// Escape closes the detail, unless a window over it, a box being typed in, or what took it first (a drag
// cancelled, a header menu closed: they prevent its default) takes it. On window, so it hears them first.
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || !ui.card || document.querySelector("dialog[open]") || inTextField(document.activeElement)) return;
  e.preventDefault();
  closeCard();
});

/** @param {Child} title @param {Child} body @param {string} key */
const part = (title, body, key) => h("section", { class: "pvd-part", "data-key": key }, h("h3", { class: "pvd-h" }, title), body);

/** Whether a row is the card whose detail is open. @param {Row} x @param {NonNullable<typeof ui.card>} at */
const isOpen = (x, at) => ("title" in at ? x.kind === "task" && x.card.title === at.title : x.kind === "loose" && x.sessionId === at.sessionId);

/** Marks seen the results the detail shows, those arrived since it opened too; forgets those no longer shown. @param {Result[]} results */
function seeResults(results) {
  for (const id of seenAsked.keys()) if (!results.some((r) => r.id === id)) seenAsked.delete(id);
  const now = Date.now();
  const fresh = results.filter((r) => (seenAsked.get(r.id) ?? 0) <= now);
  if (!fresh.length) return;
  for (const r of fresh) seenAsked.set(r.id, Infinity);
  const asked = markResultsSeen(fresh);
  // run() says what failed; this branch only lets a later draw ask again for those still not seen.
  asked.catch(() => fresh.forEach((r) => seenAsked.set(r.id, Date.now() + SEEN_RETRY_MS)));
  run(asked);
}

/**
 * The detail of the card open, drawn with the board it belongs to; none once that card is gone from it
 * (moved off the projects shown, or deleted). A dotted card's has no column, note, waits nor subtasks.
 * @param {Project[]} projects as the board draws them @param {Item | undefined} lead the item the board shows open
 */
export function cardDetail(projects, lead) {
  const at = ui.card;
  if (!at) return null;
  const p = projects.find((x) => x.name === at.project);
  const group = p?.groups.find((g) => g.rows.some((x) => isOpen(x, at)));
  const r = group?.rows.find((x) => isOpen(x, at));
  if (!p || !group || !r || (r.kind !== "task" && r.kind !== "loose")) {
    ui.card = null;
    return null;
  }
  const card = r.kind === "task" ? r.card : null;
  const column = r.kind === "task" ? (r.rose ?? group.name) : group.name;
  const holder = holderOf(r);
  ui.cardHolder = holder;
  const held = holder === undefined ? NOTHING_HELD : heldFor(holder);
  // Drawn in a tab shown, its results are seen: those there on opening and those arriving while it is open.
  if (!document.hidden) seeResults(held.results);
  // A session only the detail leads to (ended or gone) is read here, its end and failures with it; a live one is read in its panel.
  const holding = holder === undefined ? undefined : S(holder);
  if (holding && !isLive(holding)) markRead(holding);
  // Just answered here, the item says so a moment before it goes.
  const asks = lead && !lead.open.length && lead.questions[0]?.sessionId === holder ? [lead, ...held.items] : held.items;
  const since = holder === undefined ? null : waitsSince(holder);
  const title = r.kind === "task" ? r.card.title : nameOf(r.sessionId);
  // Who it shows: the session holding the card, which may have ended, or the dotted card's own.
  /** @type {Lock | null} */
  const lock = r.kind === "task" ? r.lock : { kind: deskSessions.live(r.sessionId) ? "other" : "ended", sessionId: r.sessionId };
  const results = holder === undefined ? [] : data.results.filter((x) => x.sessionId === holder && x.status !== "failed");
  // A review shows there where it stands too: whether what was sent reached its session.
  const lines = otherNeeds(held, (rv) => [reviewCardLine(rv), reviewFacts(rv)]);
  const where = card ? TEXT.projects.columns[column] : "";
  const done = card ? card.subtasks.filter((t) => t.done).length : 0;
  return h(
    "aside",
    { class: "pv-detail", "data-key": "detail", role: "region", "aria-label": TEXT.detail.label(title) },
    h(
      "div",
      { class: "pvd-top" },
      h("button", { class: "linkish pvd-back", onclick: closeCard }, "‹ ", projectMark(p.name)),
      h("button", { class: "icon-btn pvd-close", title: TEXT.detail.close, "aria-label": TEXT.detail.close, onclick: closeCard }, icon("x")),
    ),
    h(
      "div",
      { class: "pvd-head" },
      h("div", { class: "pvd-t" }, mark(asks.length ? "you" : !card ? "none" : column === "Doing" ? "doing" : column === "Done" ? "done" : column === "Todo" ? "todo" : "wait"), h("h2", { tabindex: "-1" }, title, r.kind === "task" ? count(r) : null)),
      h("div", { class: "pvd-sub" }, projectMark(p.name), [where, asks.length ? TEXT.detail.waitsAnswer : "", since ? ago(since) : ""].filter(Boolean).map((x) => [h("span", { class: "sep" }, "·"), x])),
      card && (card.notes.length || card.links.length) ? h("div", { class: "pvd-note" }, card.notes.join(" "), card.links.map((l) => h("span", { class: "st-tag link" }, l))) : null,
    ),
    asks.length ? part(TEXT.detail.waitsAnswer, asks.map((item) => askIn(item)), "asks") : null,
    card?.waits !== undefined ? part(TEXT.detail.waitsFor, [h("div", { class: "pvd-box" }, card.waits)], "waits") : null,
    lines.length ? h("div", { class: "pvd-lines", "data-key": "lines" }, lines) : null,
    card ? part(card.subtasks.length ? TEXT.detail.subtasks(done, card.subtasks.length) : TEXT.detail.noSubtasksHead, card.subtasks.length ? [h("ul", { class: "st-sub pvd-sub-l" }, card.subtasks.map((t) => h("li", { class: t.done ? "" : "open" }, mark(t.done ? "done" : "todo"), h("span", {}, t.text))))] : [h("p", { class: "faint" }, TEXT.detail.noSubtasks)], "subtasks") : null,
    part(TEXT.detail.session, sessionPart(lock, holder), "session"),
    results.length ? part(TEXT.detail.results(results.length), [h("div", { class: "rtiles" }, results.map((x) => resultTile(x, { dismiss: false })))], "results") : null,
  );
}

/** A question of the card's session, open to answer here: its kind and age, then as the board's card shows it. @param {Item} item */
function askIn(item) {
  const q = item.open[0] ?? item.questions[0];
  if (!q) return null;
  return openAsk(item, h("div", { class: "meta" }, askKind(q), askAge(q)), { attrs: { "data-key": `ask-${item.key}` }, cls: " pvd-ask" });
}

/**
 * Who holds the card: a session running, how it stands and runs, the way to its terminal, its agents and its
 * last message; one that ended, and the way to what it did; or no one. @param {Lock | null} lock
 * @param {string | undefined} holder the session it carries
 */
function sessionPart(lock, holder) {
  if (lock === null || lock.kind === "own") return [h("p", { class: "faint" }, TEXT.detail.noSession)];
  const s = S(lock.sessionId);
  // Shown ended too: the detail marks the session read (markRead), and what it ended asking must not go unseen.
  const last = s?.lastMessage && holder === s.id ? lastCard(s.lastMessage, null, { toConversation: () => openConversation(s.id) }) : null;
  if (lock.kind === "ended" || !s) return [h("div", { class: "pvd-box pvd-ses" }, h("span", { class: "pvd-who" }, h("b", {}, nameOf(lock.sessionId)), " ", lockTag({ kind: "ended", sessionId: lock.sessionId }, PANEL))), last];
  return [
    h(
      "div",
      { class: "pvd-box pvd-ses" },
      h("span", { class: "pvd-who" }, standDot(s), h("button", { class: "linkish pvd-name", title: TEXT.work.openSession(sessionName(s)), onclick: () => openSession(s.id) }, sessionName(s)), " ", standTag(s)),
      goLink(s, "linkish go-link pvd-go", icon("go"), TEXT.goTo),
      workLine(s, metricsOf(s.id)),
    ),
    holder === s.id ? h("div", { class: "pv-agents" }, runView(s, undefined)) : null,
    last,
  ];
}
