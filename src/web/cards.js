// @ts-check
// What a board card carries of the session that holds it, the same on the board and in the card's detail
// (card-detail.js): what it asks, its reviews, its failures, its results not seen yet, its new message.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { sessionAgents, spoken, standWord } from "./agents.js";
import { decisionOf } from "./answer.js";
import { firstLine, headline, stamp } from "./format.js";
import { badge, dot, kindOf } from "./pieces.js";
import { dismissResult, openResult } from "./result.js";
import { reviewCardLine } from "./review.js";
import { imageUrl } from "./server.js";
import { openConversation, openSession } from "./session.js";
import { endedUnseen, heldFor, nameOf, unread } from "./state.js";

/** @typedef {import("../core/protocol.ts").Agent} Agent */
/** @typedef {import("../core/protocol.ts").Result} Result */
/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("./dom.js").Leaf} Leaf */
/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {ReturnType<typeof heldFor>} Held */

/** What a card carries when it holds no session. @type {Held} */
export const NOTHING_HELD = { items: [], reviews: [], failures: [], failedAgents: [], results: [] };

/** What a card's tags ask of the page: the session holding it, and what an ended one did. */
export const PANEL = { openSession, openConversation };

/** A click on something of its own inside a card, or one that ends selecting its text, which the card itself must not take. @param {Event} e */
export const onControl = (e) => (e.target instanceof Element && e.target.closest("button, a, input, textarea, label, [role=button], .answer, .qmore") !== null) || !!getSelection()?.toString();

/**
 * A question of the session in one line: its kind, what it asks (questions asked together, each still open)
 * and how many options it offers; answered whole where the card opens. @param {Item} item
 */
export function questionLine(item) {
  const q = item.open[0];
  if (!q) return null;
  const text = q.kind === "permission" ? h("code", {}, q.text) : item.open.map((x) => headline(x.text)).join(" · ");
  const options = item.open.length === 1 && q.options.length && !decisionOf(q) ? h("span", { class: "pv-opts" }, TEXT.nOptions(q.options.length)) : null;
  return h("div", { class: "pv-need", "data-key": `q-${item.key}` }, badge(kindOf(q)), " ", h("span", {}, text), options ? [" ", options] : null);
}

/** A failure not looked at yet, in one line: opening it, or its ×, marks it seen. @param {Result} r */
export function failureLine(r) {
  return h(
    "div",
    { class: "pv-need failed", "data-key": `f-${r.id}`, role: "button", tabindex: "0", title: r.title, onclick: (/** @type {Event} */ e) => (e.stopPropagation(), openResult(r)), onkeydown: (/** @type {Event} */ e) => e instanceof KeyboardEvent && e.key === "Enter" && (e.stopPropagation(), openResult(r)) },
    badge("failed"),
    " ",
    h("span", {}, [r.title, r.summary ? firstLine(r.summary) : ""].filter(Boolean).join(" · ")),
    dismissResult(r),
  );
}

/** An agent failed since its session's last turn, in one line; its session's next turn sees it. @param {Agent} a */
const agentFailureLine = (a) => h("div", { class: "pv-need failed", "data-key": `fa-${a.name}` }, badge("failed"), " ", h("span", {}, `${a.goal ?? a.name} · ${spoken(a) ?? TEXT.failedAgent}`));

/**
 * What a session needs from the developer but its questions, a line each: its reviews (drawn by `review`) and its
 * failures. @param {Held} held @param {(r: Review) => Leaf | Leaf[]} [review]
 */
export const otherNeeds = (held, review = reviewCardLine) => [...held.reviews.flatMap((r) => review(r)), ...held.failures.map(failureLine), ...held.failedAgents.map(agentFailureLine)];
/** What a session needs from the developer, a line each, but the item shown open elsewhere (`open`). @param {Held} held @param {Item | undefined} [open] */
export const needLines = (held, open) => [held.items.filter((it) => it !== open && it.key !== open?.key).map(questionLine), otherNeeds(held)];

/** Results not seen yet, each by its first picture (or today's plain mark) and title, marked new; opening one marks it seen. @param {Result[]} results */
export function newResults(results) {
  if (!results.length) return null;
  return h(
    "div",
    { class: "pv-res" },
    results.map((r) =>
      h(
        "button",
        { class: "pv-r", "data-key": `r-${r.id}`, title: `${r.title}\n${stamp(r.at)}`, onclick: (/** @type {Event} */ e) => (e.stopPropagation(), openResult(r)) },
        r.images[0] ? h("img", { src: imageUrl(r.images[0].id), alt: "" }) : h("span", { class: "ph" }, dot("done")),
        h("span", { class: "pv-r-t" }, r.title),
        h("span", { class: "badge k-new" }, TEXT.newResult),
      ),
    ),
  );
}

/** What the session said last and the developer has not read yet, in one line: while it waits, or ended unseen. @param {Session} s */
export function newMessage(s) {
  if (!s.lastMessage || !unread(s) || (s.state !== "waiting" && !endedUnseen(s))) return null;
  const line = firstLine(s.lastMessage.text);
  return h("div", { class: "pv-msg", title: line }, h("span", { class: "badge k-new" }, TEXT.newBadge), " ", line);
}

/** A session in a few words: its name (nameOf) and how many of its agents work. @param {string} sid */
export function sessionWords(sid) {
  const working = sessionAgents(sid).filter((a) => a.state === "working").length;
  return h("span", { class: "pv-who" }, h("b", {}, nameOf(sid)), working ? ` · ${TEXT.sessionLine.agents(working, 0)}` : "");
}

/** How a session stands, as a tag: Needs you, Working, or Waiting for you; Ended once it ended. @param {Session} s */
export const standTag = (s) => h("span", { class: "st-tag stand" }, standWord(s));
