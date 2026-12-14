// @ts-check
// How work stands, in small pieces the board and the window share: a column's mark, a card's subtasks done, who
// holds it, what is not pushed, and what its session does now.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { agentRows, agentsAtWork, agentsLeft, sessionQuiet } from "./agents.js";
import { ago, firstLine } from "./format.js";
import { dot } from "./pieces.js";
import { asksOf, checksAgain, compactingNow, inTurn, isLive, leftSince, S, sessionName, turnAtWork } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Worktree} Worktree */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("./board-status.js").Lock} Lock */

/** What a board's rows ask of the desk about the session holding a card, by its id. */
export const deskSessions = {
  /** A session the desk knows still running: a lock any other names has ended, as the lock rules count it. @param {string} id */
  live: (id) => {
    const s = S(id);
    return s !== undefined && isLive(s);
  },
  /** @param {string} id */
  asking: (id) => asksOf(id).length > 0,
  /** Its turn or its agents at work. @param {string} id */
  atWork: (id) => {
    const s = S(id);
    return s !== undefined && (turnAtWork(s) || agentsAtWork(id));
  },
  /** What a session that runs no more left: since when (leftSince; not known of one the desk does not have), and its agents not finished. @param {string} id */
  left: (id) => {
    const s = S(id);
    return { since: s ? leftSince(s) : null, unfinished: agentsLeft(id).length };
  },
};

/** @param {"doing" | "left" | "wait" | "you" | "todo" | "done" | "none"} kind "left": a card In progress no running session works; "none": a session at work holding no card */
export const mark = (kind) => h("i", { class: `st-m ${kind}`, "aria-hidden": "true" });
/** The mark of each board column's head. @type {Record<ColumnName, "you" | "doing" | "todo" | "done">} */
export const HEAD_MARK = { Waiting: "you", Doing: "doing", Todo: "todo", Done: "done" };

/** A card's subtasks done of all, beside its title. @param {{ done: number, total: number } | null} n countOf's */
export const count = (n) => (n ? h("span", { class: "st-prog num", title: TEXT.work.subtasks(n.done, n.total) }, `${n.done}/${n.total}`) : null);

/**
 * Who holds a card, as a tag: a session running, by its title, or that it ended, which frees the card: the way to
 * what that session did while the desk still has it.
 * @param {Lock} lock @param {() => void} open opens the window on it
 */
export function lockTag(lock, open) {
  const s = S(lock.sessionId);
  if (lock.kind === "ended" || !s) return s ? h("button", { class: "chip ended", title: TEXT.work.seeWhatItDid(sessionName(s)), onclick: open }, TEXT.work.sessionEnded) : h("span", { class: "chip ended" }, TEXT.work.sessionEnded);
  return h("button", { class: "chip other", title: TEXT.work.openSession(sessionName(s)), onclick: open }, sessionName(s));
}

/**
 * What a card In progress no running session works says instead of work under way: since when its session left
 * it (that it ended, when the desk cannot tell; that no session holds it, with none), and that session's agents
 * that did not finish. @param {Lock | null} lock @param {import("./board-status.js").Left} left
 */
export function leftLine(lock, left) {
  const t = TEXT.work;
  return h(
    "div",
    { class: "pv-left" },
    h("b", {}, left.since ? t.left(ago(left.since)) : lock ? t.sessionEnded : t.noSession),
    left.unfinished ? h("span", { class: "chip warn" }, t.unfinished(left.unfinished)) : null,
  );
}

/** What of a checkout is not pushed, as its last scan read it: none once all of it is. @param {Worktree} w */
export function pushState(w) {
  const state = w.noUpstream ? TEXT.work.noUpstream : w.unpushed ? TEXT.work.notPushed(w.unpushed) : null;
  return state ? h("span", { class: "chip warn" }, state) : null;
}

/**
 * What the session does now, on its card: its own turn, as the conversation's foot says it, then its agents not
 * finished, one row each, with what they do and for how long. @param {Session} s
 */
export function runView(s) {
  const agents = agentsLeft(s.id);
  return h("div", { class: "st-run" }, turnNow(s, []), agents.length ? agentRows(agents) : null);
}

/**
 * The session's own turn at work: how long it has run since the developer's last message, compacting, or
 * its checks run again; what it does now. Null while its turn is not at work.
 * @param {Session} s @param {{ from: string, at: string }[]} list
 */
export function turnNow(s, list) {
  if (!turnAtWork(s)) return null;
  const turn = inTurn(s);
  // Only its checks' waiter reads how they end; once none does, the count stays until the next prompt, and says nothing now.
  const checking = !turn && checksAgain(s);
  // Compacting, asked for while it waited or by its provider mid-turn, it is at work on that alone.
  const compacting = compactingNow(s);
  const since = list.findLast((m) => m.from === "developer")?.at;
  return [
    h(
      "div",
      { class: "msg-meta" },
      h("span", { class: "live" }, dot("working")),
      " ",
      compacting ? TEXT.compactingFor(ago(compacting.since)) : turn ? TEXT.conversation.workingFor(since ? ago(since) : "") : TEXT.conversation.checking,
      quietNote(s),
    ),
    turn && !compacting && s.activity ? h("div", { class: "adoing", title: s.activity }, s.activity) : null,
    (turn || checking) && s.checkReopened ? h("div", { class: "adoing", title: s.checkReopened.reason }, [TEXT.checkReopened(s.checkReopened.times), firstLine(s.checkReopened.reason)].filter(Boolean).join(" · ")) : null,
  ];
}

/** How long the session has been quiet at work, when that is worth a look. @param {Session} s */
export const quietNote = (s) => (sessionQuiet(s) ? h("span", { class: "astuck" }, ` · ${TEXT.quietFor(sessionQuiet(s))}`) : null);
