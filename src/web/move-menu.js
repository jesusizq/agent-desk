// @ts-check
// «Move to…» for one board card, from its ⋯ (a phone) or from the keyboard (a computer).
import { codePointMarks, dialog, h } from "./dom.js";
import { TEXT } from "./text.js";
import { COLUMN_ORDER, drawnAs, stepped } from "./board-status.js";
import { ONE_COLUMN } from "./layout.js";
import { projectMark } from "./pieces.js";
import { HEAD_MARK, mark } from "./status.js";
import { ui } from "./state.js";
import { columnLabel, holderName, lockOf, titlesIn } from "./moves.js";
import { moveCard } from "./move-waits.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */

/**
 * «Move to…» for one card: each column and what the session holding it will do there, its own column with
 * Up and Down. A sheet from the bottom on a phone; by the card, as a menu, on a computer (from the keyboard).
 * `keys`: opened from the keyboard, the card keeps the focus where it lands.
 * @param {string} project @param {ColumnName} column @param {string} title @param {Element | null} at the card @param {boolean} keys
 */
export function openMoves(project, column, title, at, keys) {
  const d = dialog("board-move");
  const t = TEXT.moves;
  const lock = lockOf(project, title);
  const drawn = drawnAs(column, ui.doneWhole);
  /** @param {ColumnName} to @param {string | undefined} before */
  const go = (to, before) => {
    d.close();
    moveCard({ project, body: { card: title, from: column, to, ...(before === undefined ? {} : { before }) }, focus: keys });
  };
  /** @param {-1 | 1} step */
  const stepButton = (step) => {
    const next = stepped(titlesIn(project, column), title, step, drawn);
    return h("button", { class: "secondary", disabled: !next, onclick: () => next && go(column, next.before) }, step < 0 ? t.up : t.down);
  };
  /** @param {ColumnName} c */
  const row = (c) =>
    c === column
      ? h("div", { class: "mv-row here", "data-key": `to-${c}` }, mark(HEAD_MARK[c]), h("span", {}, h("b", {}, columnLabel(c)), h("small", {}, t.here)), h("span", { class: "mv-ud" }, stepButton(-1), stepButton(1)))
      : h("button", { class: "mv-row", "data-key": `to-${c}`, onclick: () => go(c, undefined) }, mark(HEAD_MARK[c]), h("span", {}, h("b", {}, columnLabel(c)), h("small", {}, lock !== undefined ? t.held[c](holderName(lock, c !== "Done")) : t.free[c])));
  d.replaceChildren(
    h("div", { class: "mv-sh-h" }, h("span", { class: "mv-sh-p" }, projectMark(project)), h("b", { id: "mv-sh-t" }, codePointMarks(title)), h("small", {}, [columnLabel(column), lock === undefined ? null : holderName(lock)].filter((x) => x !== null).join(" · "))),
    h("div", { class: "mv-sh-l" }, t.moveTo),
    ...COLUMN_ORDER.map(row),
    h("button", { class: "mv-cancel secondary", onclick: () => d.close() }, t.cancel),
  );
  d.setAttribute("aria-label", t.more(title));
  const byCard = !ONE_COLUMN.matches && at !== null;
  d.classList.toggle("at-card", byCard);
  d.style.cssText = "";
  d.showModal();
  if (byCard) {
    const r = at.getBoundingClientRect();
    const [w, ht] = [d.offsetWidth, d.offsetHeight];
    const left = r.right + 8 + w <= innerWidth - 8 ? r.right + 8 : Math.max(8, r.left - 8 - w);
    d.style.cssText = `left: ${Math.round(left)}px; top: ${Math.round(Math.max(8, Math.min(r.top, innerHeight - ht - 8)))}px`;
  }
  /** @type {HTMLElement | null} */ (d.querySelector("button.mv-row, .mv-ud button:not([disabled])"))?.focus();
}
