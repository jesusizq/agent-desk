// @ts-check
// The session panel's Status tab: what the session asks, oldest first, how each task of its project
// stands (its board, board-status.js), and its last message, with the way to the conversation.
import { boxesOf, h, mdBlocks } from "./dom.js";
import { TEXT } from "./text.js";
import { agentRows, agentsAtWork, agentsLeft, sessionQuiet } from "./agents.js";
import { answersNow, askBody, askedIn, dismissItem, pickOption } from "./answer.js";
import { outgoingView } from "./conversation.js";
import { correctionOf } from "./sent.js";
import { takingInto } from "./dictate.js";
import { ago, firstLine } from "./format.js";
import { dot, kindOf } from "./pieces.js";
import { projectOf } from "./projects.js";
import { openReview } from "./review.js";
import { inToReview } from "./review-rules.js";
import { statusOf } from "./board-status.js";
import { asksOf, checksAgain, compactingNow, data, isLive, itemsOf, page, S, sessionName, turnAtWork, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("../core/protocol.ts").Question} Question */
/** @typedef {import("../core/protocol.ts").Worktree} Worktree */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("./board-status.js").Status} Status */
/** @typedef {import("./board-status.js").Row} Row */
/** @typedef {import("./board-status.js").TaskRow} TaskRow */
/** @typedef {import("./board-status.js").Lock} Lock */
/** @typedef {import("./board-status.js").Group} Group */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */
/** What the tab asks of the panel that holds it. @typedef {{ toConversation: () => void, openSession: (sid: string) => void, openConversation: (sid: string) => void }} Panel */

/** What a board's rows ask of the desk about the session holding a card, by its id: the same for a session's tab and the Projects tab. */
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
};

/** How the session's work stands, from its project's board and what the desk knows of it. @param {Session} s @returns {Status} */
export function sessionStatus(s) {
  return statusOf({
    board: data.boards.find((b) => b.project === s.project.name),
    sessionId: s.id,
    live: deskSessions.live,
    asking: deskSessions.asking,
    reviews: data.reviews.filter((r) => r.sessionId === s.id && inToReview(r)),
    running: deskSessions.atWork(s.id),
  });
}

/** Everything the tab shows of the desk beyond the session itself, for the panel to redraw when it changes. @param {Session} s */
export function statusTabShows(s) {
  const st = sessionStatus(s);
  const locks = st.groups.flatMap((g) => g.rows.flatMap((r) => (r.kind === "task" && r.lock?.kind === "other" ? [r.lock.sessionId] : [])));
  return [st, locks.map((id) => { const o = S(id); return o ? sessionName(o) : ""; }), ui.panelTab, [...ui.writing], ui.doneOpen.has(s.id)];
}

/** What a session said at the end of its turns: its replies, not its steps nor a compaction. @param {ConversationEntry} m */
const isReply = (m) => m.from === "session" && !m.step && !m.compaction;
/** The session's replies in its conversation as fetched; unknown until then. @param {ConversationEntry[] | undefined} list */
export const repliesIn = (list) => (list ? list.filter(isReply).length : null);
/** How many replies the session wrote after asking `q`, the message that asked it left out. @param {ConversationEntry[]} list @param {Question} q */
function repliesAfter(list, q) {
  const own = askedIn(q);
  return list.filter((m) => isReply(m) && m.at > q.askedAt && !own(m)).length;
}

/** The board's line beside the tabs: where the groups come from and when it last changed; nothing without a board. @param {Status} st */
export const boardLine = (st) => (st.source.kind === "board" ? h("span", { class: "st-src" }, TEXT.work.fromBoard(ago(st.source.updatedAt))) : null);

/**
 * The Status tab: what the session asks, then how its work stands, then its last message.
 * @param {Session} s @param {Status} st @param {ConversationEntry[] | undefined} list its conversation, once fetched @param {Panel} panel
 */
export function statusTab(s, st, list, panel) {
  const items = itemsOf(asksOf(s.id));
  const shown = (list ?? []).map((m) => m.text);
  const out = outgoingView(s.id);
  // What the session said last: its latest reply once its conversation is fetched, else what its turn ended with.
  const last = list?.findLast(isReply) ?? s.lastMessage;
  return h(
    "div",
    { class: "st-grid", "data-key": `status-${s.id}` },
    h(
      "div",
      { class: "st-col st-qs" },
      items.length
        ? h("section", { class: "st-needs", "aria-label": TEXT.work.needsYou }, h("h3", { class: "st-h" }, TEXT.work.needsYou, h("span", { class: "count" }, items.length)), items.map((item, i) => askCard(item, { oldest: i === 0 && items.length > 1, list, shown, task: st.task })))
        : null,
      // Sent from this tab and not in the conversation yet: how its delivery goes, a failure with Retry and Edit.
      out.length ? h("div", { class: "conversation chat st-out" }, out) : null,
    ),
    h("section", { class: "st-col st-board", "aria-label": TEXT.work.stands }, h("h3", { class: "st-h" }, TEXT.work.stands, doneShown(st) ? null : pushTags(s)), workView(s, st, list, panel)),
    last ? lastCard(last, repliesIn(list), panel) : null,
  );
}

/**
 * A question in Needs you, answerable where it is: its options, its own words on demand, and Dismiss. It
 * says how many replies ago it was asked and the task it belongs to.
 * @param {Item} item @param {{ oldest: boolean, list: ConversationEntry[] | undefined, shown: string[], task: string | null }} how
 */
function askCard(item, { oldest, list, shown, task }) {
  const lead = item.open[0];
  if (!lead) return null;
  const kind = kindOf(lead);
  const after = list ? repliesAfter(list, lead) : 0;
  // A choice is a click: the box for other words unfolds on demand, unless something is in it or on its way (a take), or there is no choice.
  const typed = item.open.some((q) => !!ui.drafts.get(`answer-${q.id}`) || (ui.draftImages.get(`answer-${q.id}`) ?? []).length > 0 || !!correctionOf(`answer-${q.id}`) || takingInto(`answer-${q.id}`));
  const choices = item.open.every((q) => q.options.length > 0 && answersNow(q) !== null) && !ui.offline;
  const short = choices && !typed && !ui.writing.has(item.key);
  const write = () => unfold(item, lead);
  return h(
    "article",
    { class: `st-q${short ? " short" : ""}`, "data-key": `ask-${item.key}` },
    h(
      "div",
      { class: "st-q-meta" },
      h("span", { class: `qkind k-${kind}` }, TEXT.kinds[kind]),
      after > 0 ? h("span", { class: oldest ? "st-old" : "" }, TEXT.work.repliesAgo(after)) : null,
      task ? h("span", { class: "st-q-task" }, `· ${task}`) : null,
    ),
    askBody(item, { panel: true, shown }),
    h("div", { class: "st-q-foot" }, short ? h("button", { class: "linkish", title: TEXT.work.writeOtherHint, onclick: write }, TEXT.work.writeOther) : null, h("span", { class: "spacer" }), dismissItem(item)),
  );
}

/** The box of question `q` in the session panel, where the Status tab draws it. @param {Question} q */
const panelBox = (q) => boxesOf(`answer-${q.id}`).find((b) => b.closest("#session"));

/** Unfolds the box for the developer's own words under question `lead` of `item`, drawn at once, and focuses it. @param {Item} item @param {Question} lead */
function unfold(item, lead) {
  ui.writing.add(item.key);
  ui.panelTouchedAt = 0; // the developer's own action: not a scroll to wait out
  page.renderPanel();
  panelBox(lead)?.focus();
}

/**
 * Picks option `n` of the first question in Needs you as a digit typed in its box would, its box
 * unfolded and focused: never sends (Enter does). False when it has no such option or holds something
 * written. @param {Session} s @param {number} n
 */
export function pickOnStatus(s, n) {
  const item = itemsOf(asksOf(s.id)).find((it) => it.open[0] !== undefined);
  const lead = item?.open[0];
  const box = lead && panelBox(lead);
  if (!item || !lead || !box || !pickOption(box, n)) return false;
  // Picked into a box still folded away, which cannot take the focus: shown, it takes it.
  unfold(item, lead);
  return true;
}

/** The session's last message, the way to its conversation under it. @param {{ text: string, at: string }} last @param {number | null} replies @param {Pick<Panel, "toConversation">} panel */
export function lastCard(last, replies, panel) {
  return h(
    "section",
    { class: "st-last", "aria-label": TEXT.work.lastMessage(ago(last.at)) },
    h("div", { class: "st-lbl" }, TEXT.work.lastMessage(ago(last.at))),
    h("div", { class: "md st-last-text" }, mdBlocks(last.text)),
    h("button", { class: "linkish st-to-conv", onclick: panel.toConversation }, TEXT.work.seeConversation(replies)),
  );
}

/** A group is drawn only with something in it. @param {Group} g */
const drawn = (g) => g.rows.length > 0;

/**
 * How the work stands: the groups with something in them, and what stands for the board when there is
 * none or it cannot be read, never an empty look.
 * @param {Session} s @param {Status} st @param {ConversationEntry[] | undefined} list @param {Panel} panel
 */
function workView(s, st, list, panel) {
  const groups = st.groups.filter(drawn);
  const note =
    st.source.kind === "unreadable"
      ? h("div", { class: "st-task st-note bad", role: "status" }, TEXT.work.unreadable(st.source.reason))
      : st.source.kind === "none"
        ? h("div", { class: "st-task st-note" }, TEXT.work.noBoard)
        : groups.length === 0
          ? h("div", { class: "st-task st-note" }, TEXT.work.emptyBoard)
          : null;
  return [groups.map((g) => groupView(s, g, list, panel)), note];
}

/** @param {Session} s @param {Group} g @param {ConversationEntry[] | undefined} list @param {Panel} panel */
function groupView(s, g, list, panel) {
  const name = TEXT.work.groups[g.name];
  const head = g.name === "Todo" || g.name === "Done" ? TEXT.work.counted(name, g.rows.length) : name;
  /** @param {Row} r */
  const row = (r, /** @type {number} */ i) => rowView(s, g, r, i, list, panel);
  if (g.name === "Todo") {
    const tasks = /** @type {TaskRow[]} */ (g.rows.filter((r) => r.kind === "task"));
    // To do reads as one line: what comes next, in order.
    return group(g, head, h("div", { class: "st-t" }, mark("todo"), h("div", { class: "st-t-b" }, h("div", { class: "st-t-s st-todo" }, tasks.map((t, i) => [i ? " · " : null, h("span", { class: "st-todo-t" }, t.card.title, t.count ? count(t) : null, t.lock && t.lock.kind !== "own" ? [" ", lockTag(t.lock, panel)] : null)])))));
  }
  if (g.name === "Done") {
    const open = ui.doneOpen.has(s.id);
    const titles = /** @type {TaskRow[]} */ (g.rows.filter((r) => r.kind === "task")).map((t) => t.card.title).join(" · ");
    return group(
      g,
      [head, pushTags(s)],
      h("div", { class: "st-done-list" }, g.rows.map(row)),
      // On a phone Done folds to one line; a tap unfolds it.
      open ? null : h("button", { class: "st-t st-done-sum", title: TEXT.work.showDone, onclick: () => (ui.doneOpen.add(s.id), (ui.panelTouchedAt = 0), page.renderPanel()) }, mark("done"), h("span", { class: "st-t-b st-t-s" }, `${titles} ›`)),
      open,
    );
  }
  return group(g, head, g.rows.map(row));
}

/** @param {Group} g @param {Child} head @param {Child} body @param {Child} [more] @param {boolean} [open] */
const group = (g, head, body, more = null, open = false) =>
  h("div", { class: `st-task st-${g.name.toLowerCase()}${open ? " open" : ""}`, "data-key": `grp-${g.name}` }, h("div", { class: "st-gh" }, head), body, more);

/** @param {"doing" | "wait" | "you" | "todo" | "done" | "none"} kind "none": a session at work holding no card */
export const mark = (kind) => h("i", { class: `st-m ${kind}`, "aria-hidden": "true" });
/** The mark of each board column's head. @type {Record<ColumnName, "you" | "doing" | "todo" | "done">} */
export const HEAD_MARK = { Waiting: "you", Doing: "doing", Todo: "todo", Done: "done" };

/** @param {TaskRow} t */
export const count = (t) => (t.count ? h("span", { class: "st-prog num", title: TEXT.work.subtasks(t.count.done, t.count.total) }, `${t.count.done}/${t.count.total}`) : null);

/** @param {Session} s @param {Group} g @param {Row} r @param {number} i its place in the group @param {ConversationEntry[] | undefined} list @param {Panel} panel */
function rowView(s, g, r, i, list, panel) {
  if (r.kind === "loose") return null; // only Projects draws a session holding none of the cards
  if (r.kind === "running") return h("div", { class: "st-t", "data-key": "running" }, mark("doing"), h("div", { class: "st-t-b" }, h("div", { class: "st-t-n" }, TEXT.work.running), runView(s, list)));
  if (r.kind === "review") {
    return h(
      "div",
      { class: "st-t", "data-key": `rv-${r.id}` },
      mark("wait"),
      h(
        "div",
        { class: "st-t-b" },
        h("div", { class: "st-t-n" }, r.title),
        r.progress ? h("div", { class: "st-t-s" }, TEXT.work.reviewed(r.progress.done, r.progress.total)) : null,
        h("div", { class: "st-t-tags" }, h("button", { class: "st-tag you", onclick: () => openReview(r.id) }, TEXT.work.openReview)),
      ),
    );
  }
  const asked = r.detail?.kind === "asks";
  const kind = g.name === "Doing" ? "doing" : g.name === "Waiting" ? (asked ? "you" : "wait") : g.name === "Done" ? "done" : "todo";
  const detail = r.detail === null ? null : r.detail.kind === "asks" ? (r.detail.own ? TEXT.work.asksHere : TEXT.work.asksThere) : r.detail.text;
  return h(
    "div",
    { class: "st-t", "data-key": `${g.name}-${i}` },
    mark(kind),
    h(
      "div",
      { class: "st-t-b" },
      h("div", { class: "st-t-n" }, r.card.title, count(r)),
      detail ? h("div", { class: "st-t-s" }, detail) : null,
      r.subtasks ? h("ul", { class: "st-sub" }, r.subtasks.map((t) => h("li", { class: t.done ? "" : "open" }, mark(t.done ? "done" : "todo"), h("span", {}, t.text)))) : null,
      r.agents ? runView(s, list) : null,
      tagsOf(r, g, panel),
    ),
  );
}

/** A card's tags: who holds it, its links (plain text: the desk opens no paths), and its session's open question. @param {TaskRow} r @param {Pick<Group, "name">} g @param {Pick<Panel, "openSession" | "openConversation">} panel */
export function tagsOf(r, g, panel) {
  const tags = [r.lock ? lockTag(r.lock, panel) : null, r.links.map((l) => h("span", { class: "st-tag link" }, l)), g.name === "Doing" && r.asks ? h("span", { class: "st-tag you" }, TEXT.work.asksTag) : null].flat().filter(Boolean);
  return tags.length ? h("div", { class: "st-t-tags" }, tags) : null;
}

/**
 * This session, another one running (its title, opening it), or one that ended: the card is free to take,
 * and the tag leads to what that session did, its conversation, while the desk still has it.
 * @param {Lock} lock @param {Pick<Panel, "openSession" | "openConversation">} panel
 */
export function lockTag(lock, panel) {
  if (lock.kind === "own") return h("span", { class: "st-tag own" }, TEXT.work.thisSession);
  if (lock.kind === "ended") {
    const ended = S(lock.sessionId);
    if (!ended) return h("span", { class: "st-tag ended" }, TEXT.work.sessionEnded);
    return h("button", { class: "st-tag ended", title: TEXT.work.seeWhatItDid(sessionName(ended)), onclick: () => panel.openConversation(ended.id) }, TEXT.work.sessionEnded);
  }
  // "other" only while the desk knows that session running (deskSessions.live), so S finds it.
  const other = /** @type {Session} */ (S(lock.sessionId));
  const title = sessionName(other);
  return h("button", { class: "st-tag other", title: TEXT.work.openSession(title), onclick: () => panel.openSession(other.id) }, title);
}

/** Whether Done is drawn, whose head then says what is not pushed; else How the work stands' head says it. @param {Status} st */
const doneShown = (st) => st.groups.some((g) => g.name === "Done" && drawn(g));

/**
 * The branch the session's checkout is on and what of it is not pushed, as its last scan read them;
 * nothing once all of it is pushed, or before a scan. @param {Session} s
 */
function pushTags(s) {
  const at = s.project.worktree ?? s.project.dir;
  const w = projectOf(s)?.worktrees.find((x) => x.path === at);
  if (!w?.branch) return null;
  const state = pushState(w);
  return state ? [h("span", { class: "st-tag" }, w.branch), state] : null;
}

/** What of a checkout is not pushed, as its last scan read it: none once all of it is. @param {Worktree} w */
export function pushState(w) {
  const state = w.noUpstream ? TEXT.work.noUpstream : w.unpushed ? TEXT.work.notPushed(w.unpushed) : null;
  return state ? h("span", { class: "st-tag warn" }, state) : null;
}

/**
 * What the session does now: its own turn, as the conversation's foot says it, then its agents not
 * finished, one row each, with what they do and for how long. @param {Session} s @param {ConversationEntry[] | undefined} list
 */
export function runView(s, list) {
  const agents = agentsLeft(s.id);
  return h("div", { class: "st-run" }, turnNow(s, list ?? []), agents.length ? agentRows(agents) : null);
}

/**
 * The session's own turn at work: how long it has run since the developer's last message, compacting, or
 * its checks run again; what it does now. Null while its turn is not at work.
 * @param {Session} s @param {{ from: string, at: string }[]} list
 */
export function turnNow(s, list) {
  if (!turnAtWork(s)) return null;
  const turn = s.state === "working";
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
