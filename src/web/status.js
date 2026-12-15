// @ts-check
// How work stands, in small pieces the board and the window share: a column's mark, a card's subtasks done, who
// holds it, what is not pushed, and what its session does now.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { agentsAtWork, agentsLeft, agentsLine, agentsTrouble, sessionQuiet, spoken, standDot, standWord } from "./agents.js";
import { ago, firstLine } from "./format.js";
import { dot } from "./pieces.js";
import { asksOf, checksAgain, compactingNow, inTurn, isLive, leftSince, page, S, sessionName, turnAtWork, ui } from "./state.js";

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
 * Who holds a card: a session running, by how it stands and what goes wrong in it (its own turn stuck, its agents
 * failed, blocked or stuck: troubleOf), its title and that trouble's detail in the tooltip, a click away; or, as a
 * tag, that it ended, which frees the card: the way to what that session did while the desk still has it.
 * @param {Lock} lock @param {() => void} open opens the window on it
 */
export function lockTag(lock, open) {
  const s = S(lock.sessionId);
  if (lock.kind === "ended" || !s) return s ? h("button", { class: "chip ended", title: TEXT.work.seeWhatItDid(sessionName(s)), onclick: open }, TEXT.work.sessionEnded) : h("span", { class: "chip ended" }, TEXT.work.sessionEnded);
  const trouble = troubleOf(s);
  const title = [TEXT.work.openSession(sessionName(s)), ...trouble.map((n) => n.tip ?? n.text)].join("\n");
  return h("button", { class: "linkish faint st-stand", title, onclick: open }, standDot(s), standWord(s), trouble.length ? h("span", { class: "astuck st-trouble" }, trouble.map((n) => ` · ${n.short ?? n.text}`).join("")) : null);
}

/**
 * What goes wrong in a session, for a card whose agents' line is not drawn: its own turn stuck (turnNotes), the
 * agents its line would show (agentsShown) failed, blocked or stuck (agentsTrouble); `short`, the words beside how it stands. @param {Session} s
 * @returns {{ text: string, short?: string, tip?: string }[]}
 */
function troubleOf(s) {
  const agents = agentsTrouble(agentsShown(s.id));
  return [...turnNotes(s).filter((n) => n.kind !== "compacting"), ...(agents ? [agents] : [])];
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
 * What a session does, in one line under its cards In progress: at work, its agents not finished by their
 * descriptions (agentsLine), else its own turn, in words when it has some; else how it stands. Never a tool
 * call. What says its own turn goes wrong (turnNotes) comes first after how it stands, or at the agents'
 * line's end; `tail` ends the line (its New mark); `id`, its agents' rows unfolded (agentsLine).
 * @param {Session} s @param {Node | null} tail @param {string} id
 */
export function runView(s, tail, id) {
  const agents = agentsShown(s.id);
  const toggle = () => {
    if (!ui.cardAgents.delete(s.id)) ui.cardAgents.add(s.id);
    page.render({ instant: true });
  };
  const notes = turnNotes(s);
  const said = notes.length ? h("span", { class: "astuck st-note", title: notes.map((n) => n.tip ?? n.text).join("\n") }, notes.map((n) => n.text).join(" · ")) : null;
  // Compacting, it does that alone: what it did before is not what it does now.
  const words = turnAtWork(s) && !noteOf(notes, "compacting") ? spoken(s) : undefined;
  return h(
    "div",
    { class: "st-run" },
    agentsLine(agents, ui.cardAgents.has(s.id), toggle, [said, tail], id) ?? h("div", { class: "st-line" }, standDot(s), h("span", {}, standWord(s)), said, words ? h("span", { class: "st-goals", title: words }, words) : null, tail),
  );
}

/**
 * The agents a card says of its running session: those not finished, while it is at work; none once it is not, so a
 * failure the developer already saw is not said for the rest of the session's life. @param {string} id
 */
const agentsShown = (id) => (deskSessions.atWork(id) ? agentsLeft(id) : []);

/** @typedef {{ kind: "compacting" | "quiet" | "reopened", text: string, short?: string, tip?: string }} TurnNote */
/**
 * What says a session's own turn at work does not go as it should, in words, each with its tooltip, by its kind:
 * compacting its context, quiet a while, its checks sending it back to work (why in the tooltip); the last two
 * say it may be stuck. None while its turn is not at work; `short`, fewer words where there is little room. The
 * one source of those words: the board's line, the mark beside a title and the conversation's foot read them.
 * @param {Session} s @returns {TurnNote[]}
 */
export function turnNotes(s) {
  if (!turnAtWork(s)) return [];
  const compacting = compactingNow(s);
  const quiet = sessionQuiet(s);
  const reopened = reopenedNote(s);
  /** @type {(TurnNote | null)[]} */
  const notes = [compacting ? { kind: "compacting", text: TEXT.compactingFor(ago(compacting.since)) } : null, quiet ? { kind: "quiet", text: TEXT.quietFor(quiet) } : null, reopened ? { kind: "reopened", ...reopened } : null];
  return notes.filter((n) => n !== null);
}
/** @param {TurnNote[]} notes @param {TurnNote["kind"]} kind */
const noteOf = (notes, kind) => notes.find((n) => n.kind === kind);

/**
 * Its checks sent its turn back to work: how many times and the first line of why (`short`: the count alone), all of why for a tooltip;
 * while that turn goes on (in its turn, or its checks' waiter reading them again), else null. @param {Session} s
 */
function reopenedNote(s) {
  const r = s.checkReopened;
  // Only its checks' waiter reads how they end; once none does, the count stays until the next prompt, and says nothing now.
  if (!r || !(inTurn(s) || checksAgain(s))) return null;
  return { text: [TEXT.checkReopened(r.times), firstLine(r.reason)].filter(Boolean).join(" · "), short: TEXT.checkReopened(r.times), tip: r.reason };
}

/**
 * The session's own turn at work: how long it has run since the developer's last message, compacting, or
 * its checks run again; what it does now. Null while its turn is not at work.
 * @param {Session} s @param {{ from: string, at: string }[]} list
 */
export function turnNow(s, list) {
  if (!turnAtWork(s)) return null;
  const turn = inTurn(s);
  const notes = turnNotes(s);
  // Compacting, asked for while it waited or by its provider mid-turn, it is at work on that alone.
  const compacting = noteOf(notes, "compacting");
  const since = list.findLast((m) => m.from === "developer")?.at;
  const reopened = noteOf(notes, "reopened");
  return [
    h(
      "div",
      { class: "msg-meta" },
      h("span", { class: "live" }, dot("working")),
      " ",
      compacting ? compacting.text : turn ? TEXT.conversation.workingFor(since ? ago(since) : "") : TEXT.conversation.checking,
      quietNote(s, notes),
    ),
    turn && !compacting && s.activity ? h("div", { class: "adoing", title: s.activity }, s.activity) : null,
    reopened ? h("div", { class: "adoing", title: reopened.tip }, reopened.text) : null,
  ];
}

/** How long the session has been quiet at work, when that is worth a look (turnNotes). @param {Session} s @param {TurnNote[]} [notes] its turnNotes, when read already */
export const quietNote = (s, notes = turnNotes(s)) => {
  const quiet = noteOf(notes, "quiet");
  return quiet ? h("span", { class: "astuck" }, ` · ${quiet.text}`) : null;
};
