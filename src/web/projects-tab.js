// @ts-check
// The Projects tab: one kanban of every project's board, its cards grouped by project in each column
// (board-status.js); with projects chosen in the filter, a header for each and all of its detail. The
// developer moves cards: dragged on a computer (drag.js), from «Move to…» on a phone or from the keyboard
// (move-menu.js), the desk's answers in moves.js.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { sessionStand, standDot } from "./agents.js";
import { COLUMN_ORDER, drawnAs, projectStatusOf } from "./board-status.js";
import { ago, headline } from "./format.js";
import { ONE_COLUMN } from "./layout.js";
import { emptyState, projectMark } from "./pieces.js";
import { openReview } from "./review.js";
import { inToReview, latestRoundAt } from "./review-rules.js";
import { moving } from "./moves.js";
import { openMoves } from "./move-menu.js";
import { openSession } from "./session.js";
import { count, deskSessions, HEAD_MARK, lockTag, mark, pushState, runView, tagsOf } from "./status.js";
import { data, inSelected, itemsOf, onDesk, page, projectNames, S, sessionName, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").DeskBoard} DeskBoard */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("./board-status.js").Row} Row */
/** @typedef {import("./board-status.js").TaskRow} TaskRow */
/** @typedef {import("./board-status.js").ReviewRow} ReviewRow */
/** @typedef {import("./board-status.js").Group} Group */
/** @typedef {import("./state.js").Item} Item */

/**
 * A project as the tab shows it: its board, its sessions on the desk, what it asks (oldest first), its
 * open reviews, its columns, and its sessions at work without a card on its board.
 * @typedef {{ name: string, board: DeskBoard | undefined, sessions: Session[], items: Item[], reviews: Review[], groups: Group[], idle: string[] }} Project
 */

/** @param {string} name @param {boolean} whole @returns {Project} */
function projectOf(name, whole) {
  const board = data.boards.find((b) => b.project === name);
  const asked = data.questions.filter((q) => q.status === "open" && S(q.sessionId)?.project.name === name).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  const reviews = data.reviews.filter((r) => inToReview(r) && r.project.name === name);
  const { groups } = projectStatusOf({ board, ...deskSessions, reviews, whole });
  const idle = board !== undefined && "columns" in board && board.exists ? data.noCard.filter((id) => S(id)?.project.name === name) : [];
  return { name, board, sessions: data.sessions.filter((s) => s.project.name === name && onDesk(s)), items: itemsOf(asked), reviews, groups, idle };
}

/** @param {Project} p @param {ColumnName} name */
const rowsIn = (p, name) => p.groups.find((g) => g.name === name)?.rows ?? [];
/** Its questions still open, each counted as the pill counts it. @param {Project} p */
const asksOf = (p) => p.items.reduce((n, it) => n + it.open.length, 0);
/** How many things of the project wait on the developer: its questions (by question, as the pill counts them), open reviews and Waiting cards. @param {Project} p */
const waitingOf = (p) => asksOf(p) + rowsIn(p, "Waiting").length;
/** Since when the project waits on the developer: its oldest open question or review round; none without either. @param {Project} p */
const waitingSince = (p) => [p.items[0]?.open[0]?.askedAt, ...p.reviews.map(latestRoundAt)].filter((t) => !!t).sort()[0];

/**
 * Projects in the same order in every column: who waits on the developer first (a question or review
 * round by its time, then Waiting cards, which have none), then who has work In progress, then by name.
 * @param {Project} a @param {Project} b
 */
function byNeed(a, b) {
  const [x, y] = [waitingSince(a), waitingSince(b)];
  const since = x === y ? 0 : x === undefined ? 1 : y === undefined ? -1 : x < y ? -1 : 1;
  const some = (/** @type {number} */ n) => Number(n > 0);
  return since || some(waitingOf(b)) - some(waitingOf(a)) || some(rowsIn(b, "Doing").length) - some(rowsIn(a, "Doing").length) || a.name.localeCompare(b.name);
}

/** Folded on a phone, unfolded on a computer, until the developer folds or unfolds it. @param {string} name */
const folded = (name) => ui.folds.get(name) ?? ONE_COLUMN.matches;
/** Folds or unfolds a project in every column at once. @param {string} name @param {boolean} fold */
function setFold(name, fold) {
  ui.folds.set(name, fold);
  page.render({ instant: true });
}

/**
 * The tab: with nothing chosen in the filter, every project, each task in one line and only the latest
 * done, and a line above for projects not on the board; with projects chosen, only those, a header for
 * each and all of their detail.
 */
export function projectsView() {
  const whole = ui.projects.size > 0;
  const shown = projectNames()
    .filter(inSelected)
    .map((name) => projectOf(name, whole))
    .sort(byNeed);
  return h(
    "div",
    { class: "page", "data-scroll": "projects" },
    h(
      "div",
      { class: `pv${whole ? " whole" : ""}`, "data-key": "projects" },
      shown.length === 0 ? emptyState("no-projects", TEXT.projects.none) : [whole ? h("div", { class: "pv-heads", "data-key": "heads" }, shown.map(header)) : offBoard(shown), h("div", { class: "pv-board", "data-key": "board" }, COLUMN_ORDER.map((name) => column(name, shown, whole)))],
    ),
  );
}

/** Projects with no board yet, or one that cannot be read, and why; nothing while every one has its board. @param {Project[]} projects */
function offBoard(projects) {
  const off = projects.filter((p) => p.board === undefined || "unreadable" in p.board || !p.board.exists);
  if (!off.length) return null;
  return h(
    "div",
    { class: "pv-off", "data-key": "off" },
    h("b", {}, TEXT.projects.offBoard),
    off.map((p) => h("span", { class: "pv-off-p", "data-key": `off-${p.name}` }, projectMark(p.name), boardWhen(p.board), p.sessions.map(sessionChip))),
  );
}

/** When the board last changed, or that there is none yet, or why it cannot be read. @param {DeskBoard | undefined} board */
function boardWhen(board) {
  if (board !== undefined && "unreadable" in board) return h("span", {}, h("span", { class: "bad" }, TEXT.projects.unreadable), " ", board.unreadable);
  return h("span", {}, board?.exists ? TEXT.projects.updated(ago(board.updatedAt)) : TEXT.projects.noBoard);
}

/** A session of the project, how it stands, and the way to it. @param {Session} s */
function sessionChip(s) {
  const st = sessionStand(s);
  return h(
    "button",
    { class: "pv-ses", "data-key": `ses-${s.id}`, title: TEXT.work.openSession(sessionName(s)), onclick: () => openSession(s.id) },
    standDot(s),
    h("b", {}, sessionName(s)),
    h("small", {}, st === "still" && s.state === "ended" ? TEXT.projects.stands.ended : TEXT.projects.stands[st]),
  );
}

/**
 * A chosen project's header: its board's time, its main checkout's branch, folder and what is not pushed
 * (from its last scan: none, none shown), and its sessions. @param {Project} p
 */
function header(p) {
  const scan = data.projects.find((x) => x.name === p.name);
  const main = scan?.worktrees.find((w) => w.main);
  return h(
    "section",
    { class: "pv-ph", "data-key": `ph-${p.name}`, "aria-label": p.name },
    h("div", { class: "pv-ph-1" }, projectMark(p.name), h("em", {}, boardWhen(p.board))),
    scan && main ? h("div", { class: "pv-ph-2" }, main.branch ? h("span", { class: "st-tag" }, main.branch) : null, h("code", { title: main.path }, main.path), pushState(main)) : null,
    h("div", { class: "pv-sessions" }, p.sessions.length ? p.sessions.map(sessionChip) : h("span", { class: "faint" }, TEXT.projects.noSession)),
  );
}

/** One column: its head, then each project's cards under its name, in the projects' order. @param {ColumnName} name @param {Project[]} projects @param {boolean} whole */
function column(name, projects, whole) {
  const n = projects.reduce((sum, p) => sum + rowsIn(p, name).length + (name === "Waiting" ? asksOf(p) : 0), 0);
  const label = TEXT.work.groups[name];
  return h(
    "section",
    { class: `pv-col pv-${name.toLowerCase()}`, "data-key": `col-${name}`, "data-column": name, "aria-label": label },
    h("h2", { class: "pv-ch" }, mark(HEAD_MARK[name]), name === "Done" && !whole ? TEXT.projects.latestDone : TEXT.work.counted(label, n)),
    projects.map((p) => group(p, name, whole)),
  );
}

/**
 * A project's cards in one column, under its dot and name, which folds it in every column. Folded, one
 * line names it and what the column holds of it; Waiting on you's says how many of its things wait on the developer.
 * While one of its cards is dragged, it is outlined in every column with a line where the card would land,
 * and the other projects are dimmed: a card never changes project.
 * @param {Project} p @param {ColumnName} name @param {boolean} whole
 */
function group(p, name, whole) {
  const rows = rowsIn(p, name);
  const asks = name === "Waiting" ? p.items : [];
  const idle = name === "Doing" ? p.idle : [];
  const drag = moving.held?.dragging && moving.held.project === p.name ? moving.held : null;
  const dim = moving.held?.dragging && moving.held.project !== p.name ? " mv-dim" : "";
  if (!asks.length && !rows.length && !idle.length && !drag) return null;
  const tasks = /** @type {TaskRow[]} */ (rows.filter((r) => r.kind === "task"));
  const reviews = /** @type {ReviewRow[]} */ (rows.filter((r) => r.kind === "review"));
  if (folded(p.name) && !drag) {
    const titles = [...asks.map((it) => headline((it.open[0] ?? it.questions[0])?.text ?? "")), ...reviews.map((r) => r.title), ...tasks.map((t) => t.card.title), ...idle.map((id) => idleName(id) + TEXT.projects.noCard)];
    return h(
      "div",
      { class: `pv-g folded${dim}`, "data-key": `g-${p.name}` },
      h("button", { class: "pv-fold", title: TEXT.projects.unfold(p.name), "aria-expanded": "false", onclick: () => setFold(p.name, false) }, projectMark(p.name), h("span", { class: "pv-fold-t" }, titles.join(" · ")), name === "Waiting" ? waitingCount(waitingOf(p)) : null),
    );
  }
  const cards = tasks.map((t, i) => taskCard(p.name, name, t, cardKey(tasks, i), whole));
  if (drag) {
    const left = cards.filter((c) => !c.classList.contains("mv-lifted"));
    const line = h("div", { class: "mv-ins", "data-key": "mv-ins", "aria-hidden": "true" });
    const at = drag.over?.column !== name ? null : drawnAs(name, whole) === "latest" ? left.length : drag.over.at;
    const next = at === null ? undefined : left[at];
    if (at !== null) cards.splice(next ? cards.indexOf(next) : cards.length, 0, line);
  }
  const slot = drag ? ` mv-slot${drag.over?.column === name ? " mv-over" : ""}` : "";
  return h(
    "div",
    { class: `pv-g${slot}${dim}`, "data-key": `g-${p.name}` },
    h("button", { class: "pv-gl", title: TEXT.projects.fold(p.name), "aria-expanded": "true", onclick: () => setFold(p.name, true) }, projectMark(p.name)),
    asks.map(askCard),
    reviews.map(reviewCard),
    drag && !tasks.length ? h("div", { class: "mv-empty", "data-key": "mv-empty" }, TEXT.moves.dropHere) : null,
    cards,
    drag && name === "Done" && !whole ? h("p", { class: "mv-note", "data-key": "mv-note" }, TEXT.moves.latestDone) : null,
    idle.map(idleCard),
  );
}

/** A card's key: its title, and which card of that title it is, so a redraw keeps each card's element (and its focus) as cards move. @param {TaskRow[]} tasks @param {number} i */
function cardKey(tasks, i) {
  const title = tasks[i]?.card.title ?? "";
  return `card-${tasks.slice(0, i).filter((t) => t.card.title === title).length}-${title}`;
}

/** On a folded project's Waiting on you line, how many of its things wait on the developer: small, there only when some do. @param {number} n */
function waitingCount(n) {
  if (!n) return null;
  return h("span", { class: "pv-wait-n", title: TEXT.projects.waitingOnYou(n) }, h("span", { "aria-hidden": "true" }, String(n)), h("span", { class: "sr-only" }, TEXT.projects.waitingOnYou(n)));
}
/** A question waiting on the developer, the way to answer it in its session. @param {Item} item */
function askCard(item) {
  const lead = item.open[0] ?? item.questions[0];
  if (!lead) return null;
  const s = S(lead.sessionId);
  return h(
    "div",
    { class: "pv-card q", "data-key": `ask-${item.key}` },
    h("div", { class: "pv-t" }, mark("you"), h("span", {}, lead.kind === "permission" ? h("code", {}, lead.text) : headline(lead.text))),
    h("div", { class: "pv-s" }, TEXT.projects.asks(s ? sessionName(s) : lead.sessionId, ago(lead.askedAt)), " · ", h("button", { class: "linkish", onclick: () => openSession(lead.sessionId) }, TEXT.projects.answer)),
  );
}
/** A review the project's sessions opened, waiting on the developer. @param {ReviewRow} r */
function reviewCard(r) {
  return h(
    "div",
    { class: "pv-card q", "data-key": `rv-${r.id}` },
    h("div", { class: "pv-t" }, mark("you"), h("span", {}, r.title)),
    h("div", { class: "pv-s" }, r.progress ? [TEXT.work.reviewed(r.progress.done, r.progress.total), " · "] : null, h("button", { class: "linkish", onclick: () => openReview(r.id) }, TEXT.work.openReview)),
  );
}

/**
 * A board card: its title and subtasks done, what it waits for, who holds it (outside Doing, only that its
 * session ended) and, with its project
 * chosen, the agents of the session at work that holds it. It carries its project, column and exact
 * title, which say which card it is, and moves: dragged, from its ⋯ (a phone) or from Enter or the
 * context-menu key. @param {string} project @param {ColumnName} name @param {TaskRow} r @param {string} key @param {boolean} whole
 */
function taskCard(project, name, r, key, whole) {
  const slim = name === "Todo" || name === "Done";
  const title = r.card.title;
  const holder = r.agents && r.card.lock !== undefined ? S(r.card.lock) : undefined;
  const waits = name === "Waiting" && r.detail?.kind === "waits" ? TEXT.projects.waits(r.detail.text) : name === "Waiting" && r.detail?.kind === "note" ? r.detail.text : null;
  const lifted = moving.held?.project === project && moving.held.from === name && moving.held.title === title ? " mv-lifted" : "";
  const glow = moving.landed?.project === project && moving.landed.title === title && moving.landed.until > Date.now() ? " mv-flash" : "";
  return h(
    "div",
    {
      class: `pv-card${slim ? " slim" : ""}${lifted}${glow}`,
      "data-key": key,
      "data-project": project,
      "data-column": name,
      "data-title": title,
      tabindex: "0",
      "aria-haspopup": "dialog",
      "aria-keyshortcuts": "Enter",
      onkeydown: (/** @type {Event} */ e) => {
        if (!(e instanceof KeyboardEvent) || e.target !== e.currentTarget || !(e.key === "Enter" || e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
        e.preventDefault();
        openMoves(project, name, title, /** @type {Element} */ (e.currentTarget), true);
      },
    },
    h(
      "div",
      { class: "pv-t" },
      slim ? null : mark(name === "Doing" ? "doing" : "wait"),
      h("span", {}, title, count(r)),
      // A click with no presses counted (detail 0) came from Enter or Space on the ⋯: the keyboard's.
      h("button", { class: "mv-more", title: TEXT.moves.more(title), "aria-label": TEXT.moves.more(title), "aria-haspopup": "dialog", onclick: (/** @type {Event} */ e) => openMoves(project, name, title, /** @type {Element} */ (e.currentTarget).closest(".pv-card"), e instanceof MouseEvent && e.detail === 0) }),
    ),
    waits ? h("div", { class: `pv-s${whole ? "" : " cut"}`, title: whole ? null : waits }, waits) : null,
    // Outside Doing only a lock left by an ended session is said: the card waits for whoever takes it.
    name === "Doing" ? tagsOf(r, { name }, { openSession }) : r.lock?.kind === "ended" ? h("div", { class: "st-t-tags" }, lockTag(r.lock, { openSession })) : null,
    holder ? h("div", { class: "pv-agents" }, runView(holder, undefined)) : null,
  );
}

/** @param {string} id */
const idleName = (id) => {
  const s = S(id);
  return s ? sessionName(s) : id;
};
/** A session at work on the project that holds none of its cards: dotted and colourless, the way to it. @param {string} id */
function idleCard(id) {
  return h(
    "div",
    { class: "pv-card nocard", "data-key": `nc-${id}` },
    h("div", { class: "pv-t" }, mark("none"), h("span", {}, h("b", {}, idleName(id)), TEXT.projects.noCard)),
    h("div", { class: "pv-s" }, h("button", { class: "linkish", onclick: () => openSession(id) }, TEXT.projects.openSession)),
  );
}
