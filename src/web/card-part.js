// @ts-check
// The window's card: what it is and what it waits for, its reviews and failures, its subtasks, and of the session
// holding it, its agents, live previews, results and how it runs.
import { codePointMarks, h, icon } from "./dom.js";
import { TEXT } from "./text.js";
import { agentAtWork, agentRows, agentsCost, agentsLeft, agentsPart, sessionAgents } from "./agents.js";
import { countOf } from "./board-status.js";
import { cardPassed } from "./board-rules.js";
import { subtasksEdit, waitsEdit } from "./card-edits.js";
import { otherNeeds } from "./cards.js";
import { attachLine, cannotType, dialogKeys, endButton, forgetButton } from "./control.js";
import { ago, duration, gb } from "./format.js";
import { moreButton, planGauge } from "./pieces.js";
import { mergedOf, openProject, projectOf } from "./projects.js";
import { resultTile } from "./result.js";
import { reviewCardLine, reviewFacts } from "./review.js";
import { markUnread } from "./seen.js";
import { liveServices } from "./services.js";
import { mark, pushState } from "./status.js";
import { continueButton } from "./start.js";
import { cardNote, noteVersion } from "./notes.js";
import { coldResume } from "./suggest.js";
import { data, heldFor, isLive, isNew, metricsOf, sessionName, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Card} Card */
/** @typedef {import("./dom.js").Child} Child */
/** @typedef {import("./window.js").Now} Now */

const TERMINAL_NAMES = /** @type {Record<string, string>} */ ({ vscode: "VS Code" });

/** @param {Child} title @param {Child} body @param {string} key */
const part = (title, body, key) => h("section", { class: "cw-part", "data-key": key }, h("h4", { class: "cw-h" }, title), body);

/**
 * The card's part of the window; of the card and the session, what there is: a session may hold no card, and a
 * card no session. @param {Now} w @param {() => void} redraw draws the window again
 */
export function cardPart({ project, s, title, at, unreadable }, redraw) {
  const t = TEXT.window;
  const card = at?.card ?? null;
  /** @type {import("./card-edits.js").Editing | null} */
  const editing = at ? { project, at, redraw } : null;
  const services = s ? data.services.filter((v) => v.sessionId === s.id) : [];
  // A failure not looked at yet is a line of its own (needs).
  const results = s ? data.results.filter((r) => r.sessionId === s.id && !(r.status === "failed" && isNew(r))) : [];
  const passed = at && at.column !== "Done" ? cardPassed(at.card, new Date()) : [];
  return [
    unreadable === null ? null : h("div", { class: "cw-why", "data-key": "unread" }, `${t.boardUnread}: ${unreadable}`),
    // What its sessions left for the next one, on top: folded to its next step while a live session holds it.
    card?.id !== undefined ? cardNote(project, card.id, s !== undefined && isLive(s), noteVersion(project, card.id, s?.turnEndedAt), redraw) : null,
    card && (card.notes.length || card.links.length) ? h("div", { class: "cw-note", "data-key": "note" }, card.notes.length ? h("p", {}, card.notes.join(" ")) : null, card.links.map((l) => h("span", { class: "chip link" }, l))) : null,
    // Only a card in Waiting has a waits line to change, or to write when it was written without one.
    editing && editing.at.column === "Waiting" ? part(t.waitsFor, waitsEdit(editing, editing.at.card.waits), "waits") : card?.waits !== undefined ? part(t.waitsFor, h("p", {}, codePointMarks(card.waits)), "waits") : null,
    passed.length ? h("div", { class: "cw-why", "data-key": "passed" }, t.datePassed(passed)) : null,
    s ? needs(s) : null,
    editing ? subtasks(editing, s !== undefined) : null,
    s ? agents(s, redraw) : null,
    s && services.length ? part(t.previews, liveServices(s.id, services, redraw), "services") : null,
    results.length ? part(t.results(results.length), h("div", { class: "rtiles" }, results.map(resultTile)), "results") : null,
    s ? part(t.session, sessionPart(s, title !== null, redraw), "session") : card ? part(t.session, h("p", { class: "muted" }, card.lock === undefined ? t.noSession : TEXT.work.sessionEnded), "session") : null,
    // A card at work that no live session holds: a new session can take it.
    card && at && (at.column === "Doing" || at.column === "Waiting") && !(s && isLive(s)) ? continueButton(project, card) : null,
  ];
}

/**
 * The card's subtasks, to tick, change, remove and add to; beside a conversation, a card without subtasks says
 * nothing of them but how to add one. @param {import("./card-edits.js").Editing} editing @param {boolean} beside
 */
function subtasks(editing, beside) {
  const n = countOf(editing.at.card);
  const t = TEXT.window;
  return part(n ? t.subtasksDone(n.done, n.total) : t.subtasks, [!n && !beside ? h("p", { class: "muted" }, t.noSubtasks) : null, subtasksEdit(editing)], "subtasks");
}

/** A card's subtasks, each with its mark: in its window, and an archived card's in the archive's list. @param {Pick<Card, "subtasks">} card */
export const subtaskList = (card) => h("ul", { class: "st-sub" }, card.subtasks.map((x) => h("li", { class: x.done ? "" : "open" }, mark(x.done ? "done" : "todo"), h("span", {}, codePointMarks(x.text)))));

/** The session's reviews, each with where it stands too, and its failed results; its failed agents are in their own list. @param {Session} s */
function needs(s) {
  const lines = otherNeeds({ ...heldFor(s.id), failedAgents: [] }, (r) => [reviewCardLine(r), reviewFacts(r)]);
  return lines.length ? h("div", { class: "cw-lines", "data-key": "lines" }, lines) : null;
}

/** The rows of agents not finished shown unasked, trouble first: past them, results and the session would be far down. */
const AGENT_ROWS = 8;

/** Its agents not finished, one row each, or all of them on a time axis with their flow and branches. @param {Session} s @param {() => void} redraw */
function agents(s, redraw) {
  const all = sessionAgents(s.id);
  if (!all.length) return null;
  const t = TEXT.window.agents;
  const left = agentsLeft(s.id);
  const whole = ui.agentsOpen.has(s.id);
  const unfolded = ui.agentsUnfolded.has(s.id);
  /** @param {Set<string>} open */
  const toggle = (open) => () => {
    if (!open.delete(s.id)) open.add(s.id);
    redraw();
  };
  const rows = () => {
    const list = agentRows(unfolded ? left : left.slice(0, AGENT_ROWS));
    list.id = `agents-${s.id}`;
    return [list, left.length > AGENT_ROWS ? moreButton(list.id, unfolded, left.length - AGENT_ROWS, toggle(ui.agentsUnfolded)) : null];
  };
  return part(
    t.head(all.length, all.filter(agentAtWork).length, all.filter((a) => a.state === "failed").length),
    [whole ? agentsPart(s) : left.length ? rows() : null, h("button", { class: "linkish faint", "aria-expanded": String(whole), onclick: toggle(ui.agentsOpen) }, whole ? t.fewer : t.all(all.length, agentsCost(all)))],
    "agents",
  );
}

/**
 * How the session runs, and what is rarely done with it: the keys of a dialog open in its terminal, the way to that
 * terminal, or why the desk cannot type there; its checkouts; marking it unread, ending it, or forgetting it once over.
 * Every field is optional: a provider that does not report one leaves it out.
 * @param {Session} s @param {boolean} named whether the window's title is the card's, so its name is said here @param {() => void} redraw
 */
function sessionPart(s, named, redraw) {
  const m = metricsOf(s.id);
  const p = projectOf(s);
  const dir = s.project.worktree ?? s.project.dir;
  const checkout = p?.worktrees.find((w) => w.path === dir);
  const branch = m?.branch ?? checkout?.branch;
  const windows = m?.planWindows ?? [];
  const blocked = isLive(s) ? cannotType(s) : null;
  const end = endButton(s, redraw);
  const facts = [
    m?.model && [m.model, m.effort].filter(Boolean).join(" · "),
    cacheLine(m),
    m?.permissionMode && TEXT.mode(m.permissionMode),
    m?.backgroundShells !== undefined && TEXT.shells(m.backgroundShells),
    m?.costUsd !== undefined && TEXT.cost(m.costUsd),
  ].filter(Boolean);
  const runs = [s.provider, s.terminal && (TERMINAL_NAMES[s.terminal] ?? s.terminal), isLive(s) ? TEXT.running(ago(s.startedAt)) : null].filter(Boolean);
  return [
    named ? h("b", { class: "cw-name" }, sessionName(s)) : null,
    h(
      "div",
      { class: "cw-facts" },
      facts.length ? h("div", {}, facts.join(" · ")) : null,
      // What its last scan read of the checkout says nothing of a branch it has moved to since.
      branch ? h("div", {}, h("code", {}, branch), " ", checkout?.branch === branch ? pushState(checkout) : null) : null,
      h("div", {}, h("code", {}, dir)),
      h("div", {}, runs.join(" · ")),
      windows.length ? h("div", { class: "cw-plan" }, windows.map((w) => planGauge(w, "ctx"))) : null,
      p ? h("button", { class: "linkish", onclick: () => openProject(p.id) }, `${TEXT.worktrees.title} · ${TEXT.worktreeLine(p.worktrees.length, gb(p.totalBytes), mergedOf(p).length)}`) : null,
    ),
    dialogKeys(s, redraw),
    attachLine(s),
    blocked ? h("p", { class: "cw-why" }, blocked.why, blocked.how ? [". ", blocked.how] : null) : null,
    h(
      "div",
      { class: "wt-actions" },
      s.lastMessage && (isLive(s) || s.endedAsking) ? h("button", { class: "secondary", title: TEXT.markUnreadHint, onclick: () => markUnread(s) }, icon("unread"), TEXT.markUnread) : null,
      end,
      forgetButton(s, redraw),
    ),
    // Beside it, not its tooltip: a finger has none.
    end ? h("p", { class: "cw-why" }, TEXT.control.endHint) : null,
  ];
}

/** How long its prompt cache lasts, or what it costs once expired. @param {import("../core/protocol.ts").Metrics | undefined} m */
function cacheLine(m) {
  if (!m?.cacheExpiresAt) return null;
  const left = Date.parse(m.cacheExpiresAt) - Date.now();
  const cold = coldResume(m) ? TEXT.cacheCold(m) : TEXT.cacheExpired;
  return TEXT.cache(left <= 0 ? cold : TEXT.cacheLeft(left < 60_000 ? TEXT.underMinute : duration(Math.floor(left / 60_000))));
}
