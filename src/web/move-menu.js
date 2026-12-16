// @ts-check
// «Move to…» for one board card, from its ⋯ (a phone) or from the keyboard (a computer).
import { codePointMarks, dialog, h } from "./dom.js";
import { TEXT } from "./text.js";
import { COLUMN_ORDER, drawnAs, isCard, refOf, stepped } from "./board-status.js";
import { showSheet } from "./layout.js";
import { projectMark } from "./pieces.js";
import { HEAD_MARK, mark } from "./status.js";
import { ui } from "./state.js";
import { cardsIn, columnLabel, holderName, lockOf } from "./moves.js";
import { moveCard } from "./move-waits.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("./board-status.js").Named} Named */

/**
 * «Move to…» for one card: each column and what the session holding it will do there, its own column with
 * Up and Down. A sheet from the bottom on a phone; by the card, as a menu, on a computer (from the keyboard).
 * `keys`: opened from the keyboard, the card keeps the focus where it lands.
 * @param {string} project @param {ColumnName} column @param {Named} card @param {Element | null} at the card @param {boolean} keys
 */
export function openMoves(project, column, card, at, keys) {
  const d = dialog("board-move");
  const t = TEXT.moves;
  const { title } = card;
  const ref = refOf(card);
  const lock = lockOf(project, ref);
  const drawn = drawnAs(column, ui.doneWhole);
  /** @param {ColumnName} to @param {Named | undefined} before */
  const go = (to, before) => {
    d.close();
    moveCard({ project, card, from: column, to, ...(before === undefined ? {} : { before }), focus: keys });
  };
  const cards = cardsIn(project, column);
  const here = cards.find((c) => isCard(ref, c));
  /** @param {-1 | 1} step */
  const stepButton = (step) => {
    const next = here === undefined ? null : stepped(cards, here, step, drawn);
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
  // Beside the card, at its right where it fits, else at its left.
  showSheet(d, at, (r, w) => ({ left: r.right + 8 + w <= innerWidth - 8 ? r.right + 8 : r.left - 8 - w, top: r.top }));
  /** @type {HTMLElement | null} */ (d.querySelector("button.mv-row, .mv-ud button:not([disabled])"))?.focus();
}
