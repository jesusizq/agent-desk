// @ts-check
// The pointer's drag: a press on a board card that moves past DRAG_PX lifts it, a copy follows the pointer
// and the drop moves it. A finger never drags (it scrolls; the card's ⋯ moves it).
import { h } from "./dom.js";
import { beforeAt, cardAt, COLUMN_ORDER, drawnAs, isCard, keyRef, refKey, refOf, staysPut, without } from "./board-status.js";
import { ONE_COLUMN } from "./layout.js";
import { page, readBoard, ui } from "./state.js";
import { cardsIn, moving } from "./moves.js";
import { moveCard } from "./move-waits.js";

/** @typedef {import("./moves.js").Held} Held */

const DRAG_PX = 5;
/** The press that may become a drag. @type {{ id: number, x: number, y: number, card: HTMLElement } | null} */
let press = null;
/** The copy under the pointer, and where on it the pointer took it. @type {{ el: HTMLElement, dx: number, dy: number } | null} */
let ghost = null;

/** Listens for drags of the board's cards, once. */
export function watchDrags() {
  document.addEventListener("pointerdown", pressed);
  document.addEventListener("pointermove", dragged);
  document.addEventListener("pointerup", dropped);
  document.addEventListener("pointercancel", () => letGo());
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !ghost) return;
    e.preventDefault();
    letGo();
  });
}

/** @param {PointerEvent} e */
function pressed(e) {
  if (e.button !== 0 || e.pointerType === "touch" || moving.held !== null) return;
  const target = e.target instanceof Element ? e.target : null;
  // A card open to answer is read and typed in, not dragged: its ⋯ moves it.
  const card = target?.closest(".pv-board .pv-card[data-card]:not(.next)");
  // The line of what its session does folds with a click and is the card's to drag (the click after a drag is eaten).
  if (!(card instanceof HTMLElement) || target?.closest("button:not(.st-fold), a, input, textarea")) return;
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, card };
}

/** @param {PointerEvent} e */
function dragged(e) {
  if (!press || e.pointerId !== press.id) return;
  // Released outside the window, where no pointerup reached the page: the drag ends there, nothing moved.
  if ((e.buttons & 1) === 0) return letGo();
  if (!ghost && Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_PX) return;
  if (!ghost && !lift(press)) return void (press = null);
  if (!ghost || !moving.held) return;
  e.preventDefault();
  ghost.el.style.transform = `translate(${e.clientX - ghost.dx}px, ${e.clientY - ghost.dy}px)`;
  const over = overAt(e.clientX, e.clientY, moving.held.project);
  if (over?.column === moving.held.over?.column && over?.at === moving.held.over?.at) return;
  moving.held.over = over;
  page.renderView({ instant: true });
}

/** Takes the pressed card up: its copy follows the pointer, its place stays dotted. @param {NonNullable<typeof press>} p */
function lift(p) {
  const { project, column, card: key } = p.card.dataset;
  const from = COLUMN_ORDER.find((c) => c === column);
  const ref = key === undefined ? undefined : keyRef(key);
  const card = project === undefined || ref === undefined ? undefined : cardAt(readBoard(project), ref)?.card;
  if (project === undefined || card === undefined || from === undefined) return false;
  const r = p.card.getBoundingClientRect();
  const el = h("div", { class: "mv-ghost", "aria-hidden": "true" }, p.card.cloneNode(true));
  el.style.width = `${r.width}px`;
  ghost = { el, dx: p.x - r.left, dy: p.y - r.top };
  document.body.append(el);
  document.body.classList.add("mv-dragging");
  getSelection()?.removeAllRanges();
  moving.held = { project, from, card, dragging: true, over: null };
  page.renderView({ instant: true });
  return true;
}

/**
 * Where a card of `project` would land under the pointer: the column under it (beside it, on a computer)
 * and its place among the project's cards drawn there, the card held left out.
 * @param {number} x @param {number} y @param {string} project @returns {Held["over"]}
 */
function overAt(x, y, project) {
  const cols = [...document.querySelectorAll(".pv-board > .pv-col")];
  const inside = (/** @type {Element} */ c, /** @type {boolean} */ high) => {
    const r = c.getBoundingClientRect();
    return x >= r.left && x <= r.right && (!high || (y >= r.top && y <= r.bottom));
  };
  const col = cols.find((c) => inside(c, true)) ?? (ONE_COLUMN.matches ? undefined : cols.find((c) => inside(c, false)));
  const column = COLUMN_ORDER.find((c) => c === (col instanceof HTMLElement ? col.dataset.column : undefined));
  if (!col || !column) return null;
  const group = [...col.querySelectorAll(":scope > .pv-g")].find((g) => g instanceof HTMLElement && g.dataset.key === `g-${project}`);
  const cards = group ? [...group.querySelectorAll(":scope > .pv-card[data-card]:not(.mv-lifted)")] : [];
  return { column, at: cards.filter((c) => c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2 < y).length };
}

/** @param {PointerEvent} e */
function dropped(e) {
  if (!press || e.pointerId !== press.id) return;
  const was = ghost ? moving.held : null;
  // The click that ends a drag is the drag's, not the card's: it opens no window. It comes in this task or
  // never (a redraw took the pressed card away): left armed, the guard would eat the next click anywhere.
  if (ghost) {
    const eat = (/** @type {Event} */ c) => c.stopPropagation();
    addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", eat, { capture: true }));
  }
  letGo();
  const over = was?.over;
  if (!was || !over) return;
  const ref = refOf(was.card);
  const from = cardsIn(was.project, was.from);
  // The card as the board has it now: the same object in every column's list, so the lists leave it out by identity.
  const held = from.find((c) => isCard(ref, c));
  const before = beforeAt(held === undefined ? drawnCards(was.project, over.column) : without(drawnCards(was.project, over.column), held), over.at, drawnAs(over.column, ui.doneWhole));
  if (over.column === was.from && held !== undefined && staysPut(from, held, before)) return;
  moveCard({ project: was.project, card: held ?? was.card, from: was.from, to: over.column, ...(before === undefined ? {} : { before }) });
}

/**
 * A column's cards in the file's order, but the cards drawn elsewhere (risen to Waiting on you, where the
 * line never goes): the place the line shows is among the cards drawn with it. @param {string} project @param {import("./board-status.js").ColumnName} column
 */
function drawnCards(project, column) {
  const home = (/** @type {Element} */ c) => c.closest(".pv-g")?.getAttribute("data-key") === `g-${project}` && c.closest(".pv-col")?.getAttribute("data-column") === column;
  const away = new Set([...document.querySelectorAll(".pv-board .pv-card[data-card]")].filter((c) => c instanceof HTMLElement && c.dataset.project === project && c.dataset.column === column && !home(c)).map((c) => c.getAttribute("data-card")));
  return cardsIn(project, column).filter((c) => !away.has(refKey(refOf(c))));
}

/** Ends a drag, the card back in its place until a move says otherwise. */
function letGo() {
  const dragging = ghost !== null;
  press = null;
  ghost?.el.remove();
  ghost = null;
  document.body.classList.remove("mv-dragging");
  if (!dragging) return;
  moving.held = null;
  page.renderView({ instant: true });
}
