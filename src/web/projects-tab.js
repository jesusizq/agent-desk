// @ts-check
// The board, the page's main screen: one kanban of every project's board, its cards grouped by project in
// each column (board-status.js). Each card carries the session that holds it (cards.js); while that session needs the
// developer the card shows in Waiting on you, the oldest question there open to answer. A click opens the
// window on the card (window.js). With projects chosen in the filter, a header for each. The developer
// moves cards: dragged on a computer (drag.js), from «Move to…» on a phone or from the keyboard
// (move-menu.js), and adds one to To do from «+ Add» (adds.js); the desk's answers in edits.js.
import { codePointMarks, h } from "./dom.js";
import { TEXT } from "./text.js";
import { addButton, addButtonOf, addLine } from "./adds.js";
import { standDot, standWord } from "./agents.js";
import { askKind, openAsk, waitAge } from "./answer.js";
import { COLUMN_ORDER, drawnAs, holderOf, isCard, markOf, needsNow, projectStatusOf, refKey, refOf } from "./board-status.js";
import { NOTHING_HELD, needLines, newMessage, newResults, onControl, otherNeeds, questionLine, sessionWords } from "./cards.js";
import { archivedButton } from "./archive.js";
import { lostNotices, twinMark } from "./hand-changes.js";
import { projectMenu } from "./closed.js";
import { ago } from "./format.js";
import { folded, ONE_COLUMN, showWaitingElsewhere } from "./layout.js";
import { emptyState, headCount, moreButton, projectMark } from "./pieces.js";
import { forgetGoneFolds } from "./services.js";
import { inToReview, latestRoundAt, roundUnopened } from "./review-rules.js";
import { reviewCardLine } from "./review.js";
import { moving } from "./moves.js";
import { openMoves } from "./move-menu.js";
import { count, deskSessions, leftLine, lockTag, mark, pushState, runView } from "./status.js";
import { data, forgetGone, heldFor, holdsAny, inSelected, isLive, nameOf, needRank, onDesk, openItems, page, projectNames, readBoard, S, selectedItem, sessionName, ui, waitingOnYou, waitsAtTheirPace, waitsSince } from "./state.js";
import { openCard, openSession } from "./window.js";
import { startingChips } from "./start.js";

/** @typedef {import("../core/protocol.ts").DeskBoard} DeskBoard */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("./board-status.js").Row} Row */
/** @typedef {import("./board-status.js").TaskRow} TaskRow */
/** @typedef {import("./board-status.js").LooseRow} LooseRow */
/** @typedef {import("./board-status.js").Group} Group */
/** @typedef {import("./state.js").Item} Item */
/** @typedef {import("./dom.js").Child} Child */

/**
 * A project as the board shows it: its board, its sessions on the desk, its columns, and how much it needs the
 * developer (needOf), read once for the projects' order.
 * @typedef {{ name: string, board: DeskBoard | undefined, sessions: Session[], groups: Group[], need: string | undefined }} Project
 */

/** @param {string} name @param {boolean} whole Done unfolded @returns {Project} */
function projectOf(name, whole) {
  const board = data.boards.find((b) => b.project === name);
  const sessions = data.sessions.filter((s) => s.project.name === name);
  const readable = readBoard(name) !== undefined;
  // The sessions the board shows, by a card of their own if they hold none: needing the developer, with
  // results not seen, or at work without a card on a board they could take one from.
  const shown = new Set([
    ...data.reviews.filter((r) => inToReview(r) && r.project.name === name).map((r) => r.sessionId),
    ...sessions.filter(holdsAny).map((s) => s.id),
    ...(readable ? data.noCard.filter((id) => S(id)?.project.name === name) : []),
  ]);
  const groups = projectStatusOf({ board, ...deskSessions, needs: needRank, quiet: waitsAtTheirPace, shown: [...shown], whole });
  return { name, board, sessions: sessions.filter(onDesk), groups, need: needOf({ groups }) };
}

/** @param {Pick<Project, "groups">} p @param {ColumnName} name */
const rowsIn = (p, name) => p.groups.find((g) => g.name === name)?.rows ?? [];
/** Its cards that need the developer now, above its Waiting cards. @param {Pick<Project, "groups">} p */
const needing = (p) => rowsIn(p, "Waiting").filter(needsNow);
/** How much the project needs the developer: the rank (needRank) of its card that needs them most; none without one. @param {Pick<Project, "groups">} p */
const needOf = (p) =>
  needing(p)
    .map((r) => {
      const sid = holderOf(r);
      return sid === undefined ? null : needRank(sid);
    })
    .filter((t) => t !== null)
    .sort()[0];

/**
 * Projects in the same order in every column: who needs the developer first (by its card that needs them
 * most, the order of its cards in Waiting on you), then who has cards in Waiting on you, then who has work
 * In progress, then by name. @param {Project} a @param {Project} b
 */
function byNeed(a, b) {
  const [x, y] = [a.need, b.need];
  const since = x === y ? 0 : x === undefined ? 1 : y === undefined ? -1 : x < y ? -1 : 1;
  const some = (/** @type {number} */ n) => Number(n > 0);
  return since || some(rowsIn(b, "Waiting").length) - some(rowsIn(a, "Waiting").length) || some(rowsIn(b, "Doing").length) - some(rowsIn(a, "Doing").length) || a.name.localeCompare(b.name);
}

/**
 * Folds or unfolds a project in every column at once. On a phone, folded from a part that does not need the
 * developer now, it goes back to the default, where what does stays drawn; only the name over that keeps it folds it too.
 * @param {string} name @param {boolean} fold @param {"now" | "parked" | "all"} part where it was folded or unfolded
 */
function setFold(name, fold, part) {
  if (fold && part !== "now" && ONE_COLUMN.matches) ui.folds.delete(name);
  else ui.folds.set(name, fold);
  page.render({ instant: true });
}
// The cards fold on a phone and unfold on a computer: crossing into one column, or out of it, redraws them.
ONE_COLUMN.addEventListener("change", () => page.render({ instant: true }));

/**
 * The board: with nothing chosen in the filter, every project, each task in brief, and a line above for
 * projects not on the board; with projects chosen, only those, a header for each and all of their detail.
 * Done draws each project's latest (DONE_LATEST) until its foot unfolds it whole. The one project open has
 * its header too, with no filter to choose it in: its menu is the way to close it.
 */
export function projectsView() {
  forgetGoneFolds();
  forgetGone(ui.cardAgents);
  const whole = ui.projects.size > 0;
  const names = projectNames();
  const shown = names
    .filter(inSelected)
    .map((name) => projectOf(name, ui.doneWhole))
    .sort(byNeed);
  // The item shown open, the oldest unless another was chosen.
  const lead = selectedItem(openItems());
  return h(
    "div",
    { class: "pv-page", "data-key": "pv-page" },
    h(
      "div",
      { class: "page", "data-scroll": "projects" },
      h(
        "div",
        { class: `pv${whole ? " whole" : ""}`, "data-key": "projects" },
        shown.length === 0 ? emptyState("no-projects", data.closedProjects.length ? TEXT.projects.allClosed : TEXT.projects.none) : [whole || names.length === 1 ? h("div", { class: "pv-heads", "data-key": "heads" }, shown.map(header)) : offBoard(shown), h("div", { class: "pv-board", "data-key": "board" }, COLUMN_ORDER.map((name) => column(name, shown, ui.doneWhole, lead)))],
      ),
    ),
  );
}

/** The board's shape while the first data arrives. */
export function skeleton() {
  /** @param {number[]} heights */
  const blocks = (heights) => heights.map((px) => h("div", { class: "skel", style: `height:${px}px` }));
  return h(
    "div",
    { class: "pv-page", "aria-busy": "true" },
    h(
      "div",
      { class: "page" },
      h("div", { class: "pv" }, h("div", { class: "pv-board" }, COLUMN_ORDER.map((name, i) => h("section", { class: `pv-col pv-${name.toLowerCase()}` }, h("h2", { class: "pv-ch" }, h("span", { class: "skel", style: "width:90px;height:12px" })), blocks(i ? [54, 54] : [150, 54]))))),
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
  return h(
    "button",
    { class: "pv-ses", "data-key": `ses-${s.id}`, title: TEXT.work.openSession(sessionName(s)), onclick: () => openSession(s.id) },
    standDot(s),
    h("b", {}, sessionName(s)),
    h("small", {}, standWord(s)),
  );
}

/**
 * A chosen project's header: its board's time, «+ Add» to its To do and its menu, its main checkout's branch,
 * folder and what is not pushed (from its last scan: none, none shown), and its sessions. @param {Project} p
 */
function header(p) {
  const scan = data.projects.find((x) => x.name === p.name);
  const main = scan?.worktrees.find((w) => w.main);
  const starts = startingChips(p.name);
  return h(
    "section",
    { class: "pv-ph", "data-key": `ph-${p.name}`, "aria-label": p.name },
    h("div", { class: "pv-ph-1" }, projectMark(p.name), h("em", {}, boardWhen(p.board)), addButtonOf(p.name), projectMenu(p.name)),
    scan && main ? h("div", { class: "pv-ph-2" }, main.branch ? h("span", { class: "chip" }, main.branch) : null, h("code", { title: main.path }, main.path), pushState(main)) : null,
    h("div", { class: "pv-sessions" }, p.sessions.map(sessionChip), starts, p.sessions.length || starts.length ? null : h("span", { class: "faint" }, TEXT.projects.noSession)),
  );
}

/**
 * One column: its head, then each project's cards under its name, in the projects' order. Waiting on you
 * holds first the cards that need the developer now, then, under a line of their own, the board's Waiting
 * cards, which wait on something else. To do's head carries «+ Add», whose line opens over its cards; Done's
 * foot unfolds it whole, or folds it to each project's latest, and opens the archive (doneFoot).
 * @param {ColumnName} name @param {Project[]} projects @param {boolean} whole Done unfolded @param {Item | undefined} lead
 */
function column(name, projects, whole, lead) {
  // Board cards are counted; a dotted card is a session, not one of them.
  const cards = (/** @type {Row[]} */ rows) => rows.filter((r) => r.kind === "task").length;
  // Done counts the cards its fold leaves out too.
  const folds = name === "Done" && !whole ? projects.reduce((sum, p) => sum + foldsIn(p), 0) : 0;
  const n = projects.reduce((sum, p) => sum + cards(rowsIn(p, name)), folds);
  const label = TEXT.work.groups[name];
  const now = name === "Waiting" ? projects.reduce((sum, p) => sum + needing(p).length, 0) : 0;
  const parked = name === "Waiting" ? projects.reduce((sum, p) => sum + rowsIn(p, name).filter((r) => !needsNow(r)).length, 0) : 0;
  // The filter never hides that something waits: how much, in projects it does not show, and the way to the first of it.
  const elsewhere = name === "Waiting" ? waitingOnYou().elsewhere : 0;
  const head = h(
    "h2",
    { class: "pv-ch" },
    headCount(label, n),
    elsewhere ? h("button", { class: "linkish elsewhere", onclick: showWaitingElsewhere }, TEXT.waitingElsewhere(elsewhere)) : null,
    name === "Todo" ? addButton() : null,
  );
  // Waiting on you's head and what needs the developer now share a lane (style.css .pv-lane), the board's Waiting cards under it.
  const needs = name === "Waiting" ? projects.map((p) => group(p, name, whole, lead, "now")) : [];
  const parts =
    name === "Waiting"
      ? [now && (parked || moving.held?.dragging) ? h("h3", { class: "pv-sub", "data-key": "parked" }, headCount(TEXT.projects.parked, parked)) : null, ...projects.map((p) => group(p, name, whole, lead, "parked"))]
      : projects.map((p) => group(p, name, whole, lead, "all"));
  const adding = name === "Todo" ? addLine() : null;
  // With nothing under its head it gives its room to the others (style.css); a card dragged draws its place in each, which brings it back.
  const bare = adding === null && [...needs, ...parts].every((part) => part === null);
  return h(
    "section",
    { class: `pv-col pv-${name.toLowerCase()}${bare ? " bare" : ""}`, id: `pv-col-${name}`, "data-key": `col-${name}`, "data-column": name, "aria-label": label },
    name === "Waiting" ? h("div", { class: "pv-lane", "data-key": "lane" }, head, needs) : head,
    adding,
    parts,
    name === "Done" ? doneFoot(projects, whole) : null,
  );
}

/** How many of a project's Done cards Done folded leaves out. @param {Project} p */
const foldsIn = (p) => p.groups.find((g) => g.name === "Done")?.folds ?? 0;

/**
 * Done's foot: «+N more» unfolds Done whole in place, and «Show fewer» folds it back to each project's latest;
 * «Archived · N» opens the list of the shown projects' archives (archive.js). Nothing while neither has anything.
 * @param {Project[]} projects @param {boolean} whole
 */
function doneFoot(projects, whole) {
  const folds = projects.reduce((sum, p) => sum + foldsIn(p), 0);
  const unfold = () => {
    ui.doneWhole = !ui.doneWhole;
    page.render();
  };
  const more = folds ? moreButton("pv-col-Done", whole, folds, unfold) : null;
  const archived = archivedButton(projects.map((p) => p.name), "linkish faint");
  return more || archived ? h("div", { class: "pv-done-foot", "data-key": "done-foot" }, more, archived) : null;
}

/**
 * A project's cards in one column (or one part of Waiting on you), under its dot and name, which folds it in
 * every column. Folded, one line names it and what it holds there; the line of the cards that need the
 * developer says how many. While one of its cards is dragged, the part of each column that holds the board's
 * own cards is outlined, with a line where the card would land, and the other projects are dimmed: a card
 * never changes project.
 * @param {Project} p @param {ColumnName} name @param {boolean} whole @param {Item | undefined} lead @param {"now" | "parked" | "all"} part
 */
function group(p, name, whole, lead, part) {
  const all = rowsIn(p, name);
  const rows = part === "now" ? all.filter(needsNow) : part === "parked" ? all.filter((r) => !needsNow(r)) : all;
  const drag = part !== "now" && moving.held?.dragging && moving.held.project === p.name ? moving.held : null;
  const dim = moving.held?.dragging && moving.held.project !== p.name ? " mv-dim" : "";
  // A card a hand change took away needs the developer: in Waiting on you, with what needs them now.
  const lost = part === "parked" ? [] : lostNotices(p.name, name);
  if (!rows.length && !drag && !lost.length) return null;
  const key = `${part === "now" ? "n" : "g"}-${p.name}`;
  if (folded(p.name, part) && !drag) {
    const calling = rows.filter((r) => {
      const sid = holderOf(r);
      return sid === undefined || !waitsAtTheirPace(sid);
    });
    const titles = rows.map((r) => (r.kind === "task" ? r.card.title : nameOf(r.sessionId) + looseWords(r.sessionId)));
    return h(
      "div",
      { class: `pv-g folded${dim}`, "data-key": key },
      lost,
      rows.length ? h("button", { class: "pv-fold", title: TEXT.projects.unfold(p.name), "aria-expanded": "false", onclick: () => setFold(p.name, false, part) }, projectMark(p.name), h("span", { class: "pv-fold-t" }, titles.join(" · ")), part === "now" ? waitingCount(calling.length) : null) : null,
    );
  }
  const tasks = /** @type {TaskRow[]} */ (rows.filter((r) => r.kind === "task"));
  const cards = rows.map((r) => (r.kind === "task" ? taskCard(p.name, name, r, tasks.indexOf(r), cardKey(tasks, tasks.indexOf(r)), lead) : looseCard(r, name, lead))).filter((c) => c !== null);
  if (drag) {
    const left = cards.filter((c) => c.matches("[data-card]:not(.mv-lifted)"));
    const line = h("div", { class: "mv-ins", "data-key": "mv-ins", "aria-hidden": "true" });
    const at = drag.over?.column !== name ? null : drawnAs(name, whole) === "latest" ? left.length : drag.over.at;
    const next = at === null ? undefined : left[at];
    if (at !== null) cards.splice(next ? cards.indexOf(next) : cards.filter((c) => c.matches("[data-card]")).length, 0, line);
  }
  const slot = drag ? ` mv-slot${drag.over?.column === name ? " mv-over" : ""}` : "";
  return h(
    "div",
    { class: `pv-g${slot}${dim}`, "data-key": key, "data-list": true },
    h("button", { class: "pv-gl", title: TEXT.projects.fold(p.name), "aria-expanded": "true", onclick: () => setFold(p.name, true, part) }, projectMark(p.name)),
    lost,
    drag && !tasks.length ? h("div", { class: "mv-empty", "data-key": "mv-empty" }, TEXT.moves.dropHere) : null,
    cards,
    drag && name === "Done" && !whole ? h("p", { class: "mv-note", "data-key": "mv-note" }, TEXT.moves.latestDone) : null,
  );
}

/**
 * A card's key: its reference (refKey), and which card of that reference it is, so a redraw keeps each card's element
 * (and its focus) as cards move and as a card with an id is renamed. @param {TaskRow[]} tasks @param {number} i
 */
function cardKey(tasks, i) {
  const at = tasks[i];
  const key = at === undefined ? "" : refKey(refOf(at.card));
  return `card-${tasks.slice(0, i).filter((t) => refKey(refOf(t.card)) === key).length}-${key}`;
}

/** On a folded project's line of what needs the developer, how many cards: small, there only when some do. @param {number} n */
function waitingCount(n) {
  if (!n) return null;
  return h("span", { class: "chip you pv-wait-n", title: TEXT.projects.waitingOnYou(n) }, h("span", { "aria-hidden": "true" }, String(n)), h("span", { class: "sr-only" }, TEXT.projects.waitingOnYou(n)));
}

/**
 * What opens the window on a card: a click, but on a control of its own, or Space; `keys`, its
 * other keys. @param {() => void} open @param {(e: KeyboardEvent) => void} [keys]
 */
const opens = (open, keys) => ({
  tabindex: "0",
  "aria-haspopup": "dialog",
  onclick: (/** @type {Event} */ e) => onControl(e) || open(),
  onkeydown: (/** @type {Event} */ e) => {
    if (!(e instanceof KeyboardEvent) || e.target !== e.currentTarget) return;
    if (e.key === " ") return void (e.preventDefault(), open());
    keys?.(e);
  },
});

/** The session's item shown open, when it is `lead`. @param {Item | undefined} lead @param {string | undefined} sid */
const ownLead = (lead, sid) => (lead !== undefined && sid !== undefined && lead.questions[0]?.sessionId === sid ? lead : undefined);

/**
 * A board card: its title and subtasks done, and what the session holding it brings (cards.js). In Waiting
 * on you, while that session needs the developer: what it asks, its reviews and failures a line each (the
 * item shown open whole, to answer there), its results not seen, who it is and the column the card stays
 * in. A card of Waiting or In progress says one thing under its title, its title cut to two lines but with
 * projects chosen (whole in its tooltip and its window): in Waiting, what it waits for, and beside its title how
 * the running session holding it stands (also when another of its cards carries it), never that a session ended; In progress, the cards one session
 * holds one after another drawn as one, with what that session does under the last (runView). In progress
 * with no running session on it, it is drawn as left, not as work under way: since when, and the agents that
 * did not finish (leftLine). In To do its title is one line, cut, after its place in its project's list, which
 * is its priority: the title is whole in its tooltip and its window. In To do and Done it says who holds it: a
 * session that ended, which leads to what it did, or the session it carries. Each card carrying a session
 * shows the session's new message as its New mark alone, the message in its tooltip, and its results not seen.
 * It carries its project, its board column, its reference (`data-card`, refKey), which says which card it is, and
 * its exact title; a click (or Space) opens the window on it, and it moves: dragged, from its ⋯ (a phone) or
 * from Enter or the context-menu key.
 * @param {string} project @param {ColumnName} drawnIn @param {TaskRow} r @param {number} at its place among its project's cards drawn there, from 0
 * @param {string} key @param {Item | undefined} lead
 */
function taskCard(project, drawnIn, r, at, key, lead) {
  const column = r.rose ?? drawnIn;
  const face = markOf(r, drawnIn);
  const slim = face === null;
  const listed = drawnIn === "Todo";
  // Waiting's and In progress' own cards: a title and one line under it.
  const brief = r.rose === null && (drawnIn === "Waiting" || drawnIn === "Doing");
  const whole = ui.projects.size > 0;
  const title = r.card.title;
  const holder = r.carries ? r.card.lock : undefined;
  const s = holder === undefined ? undefined : S(holder);
  const held = holder === undefined ? NOTHING_HELD : heldFor(holder);
  const since = r.rose !== null && holder !== undefined ? waitsSince(holder) : null;
  const lifted = moving.held?.project === project && moving.held.from === column && isCard(refOf(moving.held.card), r.card) ? " mv-lifted" : "";
  const glow = moving.landed?.project === project && isCard(moving.landed.ref, r.card) && moving.landed.until > Date.now() ? " mv-flash" : "";
  const marks = `${lifted}${glow}`;
  const open = () => openCard(project, r.card);
  const attrs = {
    "data-key": key,
    "data-project": project,
    "data-column": column,
    "data-card": refKey(refOf(r.card)),
    "data-title": title,
    "aria-keyshortcuts": "Enter Space",
    ...opens(open, (e) => {
      if (!(e.key === "Enter" || e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
      e.preventDefault();
      openMoves(project, column, r.card, /** @type {Element} */ (e.currentTarget), true);
    }),
  };
  const lock = r.lock;
  /** The session running that holds the card, a click away. @type {(l: import("./board-status.js").Lock) => Node} */
  const holding = (l) => lockTag(l, () => openSession(l.sessionId));
  // Beside a Waiting card's title, only the exception: a session holding it still runs (whether or not the card
  // carries it); and the New mark of the session it carries.
  const stands = brief && drawnIn === "Waiting" ? [lock?.kind === "running" ? holding(lock) : null, s ? newMessage(s) : null].filter((x) => x !== null) : [];
  const top = h(
    "div",
    { class: "pv-t" },
    face === null ? null : mark(face),
    listed
      ? [h("span", { class: "pv-n num" }, String(at + 1)), h("span", { class: "pv-tt", title }, codePointMarks(title)), count(r.count)]
      : brief
        ? [h("span", { class: `pv-title${whole ? "" : " cut"}`, title: whole ? null : title }, codePointMarks(title)), count(r.count)]
        : h("span", {}, codePointMarks(title), count(r.count)),
    stands.length ? h("div", { class: "pv-meta" }, stands) : null,
    since ? waitAge(since) : null,
    // A click with no presses counted (detail 0) came from Enter or Space on the ⋯: the keyboard's.
    h("button", { class: "secondary mv-more", title: TEXT.moves.more(title), "aria-label": TEXT.moves.more(title), "aria-haspopup": "dialog", onclick: (/** @type {Event} */ e) => (e.stopPropagation(), openMoves(project, column, r.card, /** @type {Element} */ (e.currentTarget).closest(".pv-card"), e instanceof MouseEvent && e.detail === 0)) }),
  );
  if (r.rose !== null && holder !== undefined) {
    const foot = h("div", { class: "pv-foot" }, sessionWords(holder), r.lock?.kind === "ended" ? lockTag(r.lock, open) : null, h("span", { class: "chip col" }, TEXT.projects.columns[column]));
    const own = ownLead(lead, holder);
    const asked = own?.open[0] ?? own?.questions[0];
    const rest = [needLines(held, own), newResults(held.results)];
    if (own && asked) return openAsk(own, [h("div", { class: "pv-head" }, top, foot), h("div", { class: "meta" }, askKind(asked))], { attrs, cls: ` pv-card pv-open${marks}`, foot: rest });
    return h("div", { ...attrs, class: `pv-card risen${marks}` }, top, rest, foot);
  }
  const waits = brief && drawnIn === "Waiting" ? (r.detail?.text ?? null) : null;
  const runner = r.line === null ? undefined : S(r.line);
  // In To do and Done, who holds it: a session that ended (the card opens what it did), or the one it carries.
  const who = brief || r.left !== null || lock === null ? [] : lock.kind === "ended" ? [lockTag(lock, open)] : r.carries && s ? [holding(lock), newMessage(s)] : [];
  return h(
    "div",
    { ...attrs, class: `pv-card${slim ? " slim" : ""}${listed ? " listed" : ""}${r.joins ? " joined" : ""}${marks}` },
    top,
    twinMark(project, r.card),
    waits ? h("div", { class: `pv-line${whole ? "" : " cut"}`, title: whole ? null : waits }, codePointMarks(waits)) : null,
    r.left ? leftLine(lock, r.left) : null,
    who.length ? h("div", { class: "st-t-tags" }, who) : null,
    // Not risen, it may still carry a review the developer opened, which waits at their pace.
    r.carries ? [needLines(held), newResults(held.results)] : null,
    runner ? h("div", { class: "pv-agents" }, runView(runner, newMessage(runner), `card-agents-${encodeURIComponent(project)}-${runner.id}-${at}`)) : null,
  );
}

/** What a session holding no card does: it asks the developer, it is at work, or nothing. @param {string} id */
const looseWords = (id) => {
  const s = S(id);
  if (deskSessions.asking(id)) return TEXT.projects.asksNoCard;
  return s && isLive(s) && deskSessions.atWork(id) ? TEXT.projects.noCard : TEXT.projects.holdsNoCard;
};

/**
 * A session of the project that holds none of its cards. In Waiting on you it reads by what it asks of the
 * developer (asksCard), but the item shown open, drawn whole to answer there. Elsewhere it is dotted and
 * colourless, the way to it: a review it opened and its results not seen. A click (or Space) opens the window
 * on it, as a card's.
 * @param {LooseRow} r @param {ColumnName} drawnIn @param {Item | undefined} lead
 */
function looseCard(r, drawnIn, lead) {
  const id = r.sessionId;
  const s = S(id);
  const held = heldFor(id);
  const since = drawnIn === "Waiting" ? waitsSince(id) : null;
  const attrs = { "data-key": `nc-${id}`, "aria-keyshortcuts": "Space", ...opens(() => openSession(id)) };
  const open = drawnIn === "Waiting" ? ownLead(lead, id) : undefined;
  const asked = open?.open[0] ?? open?.questions[0];
  const fresh = s ? newMessage(s) : null;
  if (drawnIn === "Waiting" && !(open && asked)) return asksCard(id, held, attrs, fresh, since);
  const top = h("div", { class: "pv-t" }, mark("none"), h("span", {}, h("b", {}, nameOf(id)), looseWords(id)), fresh, since ? waitAge(since) : null);
  const go = s ? h("div", { class: "pv-s" }, h("button", { class: "linkish", onclick: () => openSession(id) }, TEXT.projects.openSession)) : null;
  const cls = "pv-card nocard";
  if (open && asked) return openAsk(open, [h("div", { class: "pv-head" }, top), h("div", { class: "meta" }, askKind(asked))], { attrs, cls: ` ${cls} pv-open`, foot: [needLines(held, open), newResults(held.results), go] });
  return h("div", { ...attrs, class: cls }, top, needLines(held), newResults(held.results), go);
}

/**
 * A session holding no card that needs the developer, read by what it asks: how many questions to answer, review
 * rounds to open and failures to look at; its questions a line each, its reviews a row each, the rounds not
 * opened first; the session it is, at its foot.
 * @param {string} id @param {import("./state.js").Held} held @param {Record<string, string | EventListener>} attrs
 * @param {Node | null} fresh its New mark @param {string | null} since
 */
function asksCard(id, held, attrs, fresh, since) {
  const t = TEXT.projects.asks;
  const questions = held.items.reduce((n, it) => n + it.open.length, 0);
  const rounds = held.reviews.filter(roundUnopened).length;
  const failures = held.failures.length + held.failedAgents.length;
  const asks = [questions ? t.questions(questions) : "", rounds ? t.rounds(rounds) : "", failures ? t.failures(failures) : ""].filter(Boolean);
  const headline = asks.length ? asks.join(" · ") : held.reviews.length ? t.reviews(held.reviews.length) : nameOf(id) + looseWords(id);
  const reviews = [...held.reviews].sort((a, b) => Number(roundUnopened(b)) - Number(roundUnopened(a)) || latestRoundAt(b).localeCompare(latestRoundAt(a)));
  return h(
    "div",
    { ...attrs, class: "pv-card asks" },
    h("div", { class: "pv-t" }, mark("you"), h("span", {}, headline), fresh, since ? waitAge(since) : null),
    held.items.map(questionLine),
    reviews.length ? h("div", { class: "pv-rvs" }, reviews.map(reviewCardLine)) : null,
    otherNeeds({ ...held, reviews: [] }),
    newResults(held.results),
    h("div", { class: "pv-from" }, t.from(nameOf(id))),
  );
}
