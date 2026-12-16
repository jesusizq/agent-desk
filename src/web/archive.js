// @ts-check
// A board's archive on the desk (archive.md beside the board): «Archive» in a Done card's window takes the card
// there, and «Archived · N», at Done's foot or in a project's menu, opens the archive's list in the large window,
// the latest archived first, each line with «Restore», which puts the card back at the end of Done. Both are sent,
// drawn and said as every edit of a board is (edits.js), each with its Undo; the window closes as a restore leaves,
// so the bar that says it is in view.
import { closeWindows, codePointMarks, dialog, h, icon, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { countOf, named, refOf } from "./board-status.js";
import { subtaskList } from "./card-part.js";
import { idRead, sendEdit, twins, unrecordedOr } from "./edits.js";
import { columnLabel, landsBeside } from "./moves.js";
import { dialogHead, projectMark } from "./pieces.js";
import { DeskError, getJson, OfflineError, run } from "./server.js";
import { count } from "./status.js";
import { data, inSelected, projectNames } from "./state.js";

/** @typedef {import("../core/protocol.ts").ArchivedCard} ArchivedCard */
/** A project's archive as the window has it: being read, its cards in the archive's order, or why it could not be read. @typedef {{ kind: "reading" } | { kind: "read", cards: ArchivedCard[] } | { kind: "failed", why: string }} List */

const d = dialog("board-archive");
/**
 * What the window shows: the projects whose archives it lists, each one's list, the filter typed, the lines opened
 * on their subtasks and notes, and which opening it is, so a list read for an earlier one is dropped.
 * @type {{ projects: string[], lists: Map<string, List>, filter: string, open: Set<string>, opening: number }}
 */
const view = { projects: [], lists: new Map(), filter: "", open: new Set(), opening: 0 };

/**
 * How many cards the archives of `projects` hold, those whose archive holds some or cannot be read (`lists`), and
 * whether one cannot be read: never counted as empty. @param {string[]} projects
 */
export function archivedIn(projects) {
  let n = 0;
  let unreadable = false;
  /** @type {string[]} */
  const lists = [];
  for (const name of projects) {
    const board = data.boards.find((b) => b.project === name);
    if (board === undefined) continue;
    if ("archived" in board && board.archived > 0) {
      n += board.archived;
      lists.push(name);
    } else if ("archiveUnreadable" in board) {
      unreadable = true;
      lists.push(name);
    }
  }
  return { n, unreadable, lists };
}

/**
 * «Archived · N», opening the list of the archives of `projects` that hold a card or cannot be read; none while
 * none does. `before`: what the place it is drawn in does first (a menu closes). @param {string[]} projects @param {string} cls @param {() => void} [before]
 */
export function archivedButton(projects, cls, before) {
  const t = TEXT.archive;
  const { n, unreadable, lists } = archivedIn(projects);
  if (!lists.length) return null;
  return h(
    "button",
    { class: `${cls}${unreadable ? " bad" : ""}`, "data-key": "archived", "aria-haspopup": "dialog", title: unreadable ? t.someUnreadable : null, onclick: () => (before?.(), openArchive(lists)) },
    TEXT.work.counted(t.entry, n),
  );
}

/** Opens the window on the archives of `projects`, each read from the desk as it opens. @param {string[]} projects */
function openArchive(projects) {
  closeWindows(d);
  const opening = view.opening + 1;
  Object.assign(view, { projects, lists: new Map(projects.map((p) => [p, { kind: "reading" }])), filter: "", open: new Set(), opening });
  draw();
  if (!d.open) d.showModal();
  for (const project of projects) run(readList(project, opening));
}

/** @param {string} project @param {number} opening */
async function readList(project, opening) {
  /** @type {List} */
  let list;
  try {
    list = { kind: "read", cards: cardsOf(await getJson(`/api/boards/${encodeURIComponent(project)}/archive`), project) };
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    list = { kind: "failed", why: error.message };
  }
  if (opening !== view.opening || !d.open) return;
  view.lists.set(project, list);
  draw();
}

/** The cards an archive's read answered, checked as far as the window reads them. @param {unknown} v @param {string} project @returns {ArchivedCard[]} */
function cardsOf(v, project) {
  const cards = typeof v === "object" && v !== null && "cards" in v && Array.isArray(v.cards) ? /** @type {unknown[]} */ (v.cards) : null;
  /** @param {unknown} x */
  const texts = (x) => Array.isArray(x) && x.every((s) => typeof s === "string");
  /** @param {unknown} c */
  const isCard = (c) =>
    typeof c === "object" &&
    c !== null &&
    "title" in c &&
    typeof c.title === "string" &&
    idRead(c) &&
    "at" in c &&
    Number.isInteger(c.at) &&
    "sha" in c &&
    typeof c.sha === "string" &&
    "subtasks" in c &&
    Array.isArray(c.subtasks) &&
    c.subtasks.every((/** @type {unknown} */ s) => typeof s === "object" && s !== null && "text" in s && typeof s.text === "string" && "done" in s && typeof s.done === "boolean") &&
    "notes" in c &&
    texts(c.notes);
  if (cards === null || !cards.every(isCard)) throw new Error(`the desk answered the archive of ${project} with cards that do not read as cards`);
  return /** @type {ArchivedCard[]} */ (cards);
}

function draw() {
  const t = TEXT.archive;
  const several = view.projects.length > 1;
  const q = view.filter.trim().toLowerCase();
  const read = view.projects.flatMap((p) => {
    const list = view.lists.get(p);
    return list?.kind === "read" ? [list.cards.length] : [];
  });
  const total = read.reduce((sum, n) => sum + n, 0);
  const parts = view.projects.map((p) => projectPart(p, view.lists.get(p) ?? { kind: "reading" }, q, several));
  const reading = view.projects.some((p) => view.lists.get(p)?.kind === "reading");
  const empty = parts.every((part) => part === null) && !reading ? h("p", { class: "muted", "data-key": "empty" }, q ? t.noMatch(view.filter.trim()) : t.none) : null;
  patch(
    d,
    dialogHead(d, several ? t.all : [projectMark(view.projects[0] ?? ""), h("span", { class: "sep" }, "·"), t.one], TEXT.work.counted(t.entry, total)),
    h(
      "div",
      { class: "dbody arch-body", "data-key": "body" },
      h("input", { class: "arch-filter", type: "search", placeholder: t.filter, "aria-label": t.filter, autocomplete: "off", "data-key": "filter", oninput: filtered }),
      parts,
      empty,
    ),
  );
}

/** @param {Event} e */
function filtered(e) {
  if (!(e.currentTarget instanceof HTMLInputElement)) return;
  view.filter = e.currentTarget.value;
  draw();
}

/**
 * A project's part of the list: its name when the window lists several, then its cards, the latest archived (the
 * archive's end) first, those whose title has the filter's text; or that it is being read, or why it cannot be.
 * @param {string} project @param {List} list @param {string} q @param {boolean} several
 */
function projectPart(project, list, q, several) {
  const t = TEXT.archive;
  const head = several ? h("h4", { class: "arch-p" }, projectMark(project)) : null;
  /** @param {import("./dom.js").Child} body */
  const part = (body) => h("section", { class: "arch-part", "data-key": `p-${project}`, "aria-label": project }, head, body);
  if (list.kind === "reading") return part(h("p", { class: "muted" }, t.reading));
  if (list.kind === "failed") return part(h("p", { class: "bad" }, t.unreadable(project, list.why)));
  const cards = [...list.cards].reverse().filter((c) => !q || c.title.toLowerCase().includes(q));
  return cards.length ? part(h("ul", { class: "plain arch-list" }, cards.map((c) => line(project, c)))) : null;
}

/** One archived card: its title, which opens its subtasks and notes when it has some, their count, and «Restore». @param {string} project @param {ArchivedCard} card */
function line(project, card) {
  const key = `${project}/${card.at}/${card.title}`;
  const more = card.subtasks.length > 0 || card.notes.length > 0;
  const open = more && view.open.has(key);
  const toggle = () => {
    if (!view.open.delete(key)) view.open.add(key);
    draw();
  };
  return h(
    "li",
    { class: `arch-line${open ? " open" : ""}`, "data-key": key },
    h(
      "div",
      { class: "arch-row" },
      more ? h("button", { class: "linkish arch-t", "aria-expanded": String(open), onclick: toggle }, icon("chev", "i act-chev"), h("span", { title: card.title }, codePointMarks(card.title))) : h("span", { class: "arch-t", title: card.title }, codePointMarks(card.title)),
      count(countOf(card)),
      h("button", { class: "secondary arch-restore", onclick: () => restoreCard(project, card) }, TEXT.archive.restore),
    ),
    open ? h("div", { class: "arch-more" }, card.subtasks.length ? subtaskList(card) : null, card.notes.map((n) => h("p", { class: "muted" }, n))) : null,
  );
}

/** The projects the board shows, whose archives «Archived · N» at Done's foot counts. */
const shownProjects = () => projectNames().filter(inSelected);

/**
 * Archives a Done card as the page sees it: the bar says so and where to find it; undone, the card glows where it
 * is back. The desk refuses one a session took meanwhile (423), and two cards of its title. @param {string} project
 * @param {import("./board-status.js").Named} card
 */
export function archiveCard(project, card) {
  const t = TEXT.archive;
  const kind = TEXT.edits.kinds.archive;
  const { title } = card;
  const ref = refOf(card);
  sendEdit({
    kind: "archive",
    project,
    body: { ...named(ref), from: "Done" },
    card: title,
    text: kind,
    says: () => (_board, unsaid) => ({ head: t.archived(title), detail: unrecordedOr(unsaid, t.findIt(archivedIn(shownProjects()).n)), undone: (undoUnsaid) => ({ head: t.undone, detail: unrecordedOr(undoUnsaid, TEXT.deletes.where(title, columnLabel("Done"))) }) }),
    lands: landsBeside(project, "Done", ref),
    refused: (status) => (status === 423 ? { key: "held", head: kind.notDone(title), detail: `${TEXT.deletes.held}.` } : twins(status, project, [ref], t.rename)),
  });
}

/**
 * Restores an archived card as the window lists it, by its title, its place in the archive and the sha256 of its
 * lines, so a twin of its title that took its place meanwhile is refused (409), never restored instead: the window closes,
 * the card glows at the top of its project's Done (the end of its list) and the bar says so. The desk refuses it
 * while a card of the board carries its title (422, `taken`). @param {string} project @param {ArchivedCard} card
 */
function restoreCard(project, card) {
  const { title, at, sha } = card;
  const t = TEXT.archive;
  const kind = TEXT.edits.kinds.restore;
  d.close();
  sendEdit({
    kind: "restore",
    project,
    body: { card: title, at, sha },
    card: title,
    text: kind,
    says: () => (_board, unsaid) => ({ head: t.restored(title), detail: unrecordedOr(unsaid, ""), undone: (undoUnsaid) => ({ head: t.backIn, detail: unrecordedOr(undoUnsaid, t.again(title)) }) }),
    // Back with the id it was archived with, or, given none yet, by its title.
    lands: landsBeside(project, "Done", refOf(card)),
    refused: (status, _why, answered) => (status === 422 && "taken" in answered && answered.taken === true ? { key: "taken", head: kind.notDone(title), detail: t.taken(title) } : undefined),
  });
}
