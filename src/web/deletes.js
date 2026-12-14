// @ts-check
// Deleting a card, from its window: one click, with no question, sent, drawn and said as every edit of a board
// is (edits.js), its Undo on the bar. A card a session still running holds is not deleted, here or by the desk.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { sendEdit, twins } from "./edits.js";
import { columnLabel, drawnCard, glow, titlesIn } from "./moves.js";
import { deskSessions } from "./status.js";

/** @typedef {import("./board-status.js").Placed} Placed */

/**
 * «Delete» in the window of a card of `project`: it closes the window (`closes`) and deletes the card. Off while
 * a session still running holds the card: that session would go on working a card the board no longer has. Why
 * is its tooltip and its description, one text written beside it only where nothing hovers (style.css).
 * @param {string} project @param {Placed} at @param {() => void} closes
 */
export function deleteButton(project, at, closes) {
  const t = TEXT.deletes;
  if (at.card.lock !== undefined && deskSessions.live(at.card.lock))
    return h(
      "span",
      { class: "win-held", "data-key": "delete" },
      h("button", { class: "secondary danger win-del", disabled: true, title: t.held, "aria-describedby": "win-held-why" }, t.delete),
      h("small", { id: "win-held-why" }, t.held),
    );
  return h("button", { class: "secondary danger win-del", "data-key": "delete", onclick: () => (closes(), deleteCard(project, at)) }, t.delete);
}

/**
 * Deletes a card as the page sees it: the bar says so, and that nobody is told (no running session held it);
 * undone, the card glows where it is back. The focus its card had as the window closed goes to the card after
 * it in its column, else the one before, and to the card itself once it is back. The desk refuses one a
 * session took meanwhile (423), and two cards of its title. @param {string} project @param {Placed} at
 */
function deleteCard(project, { card: { title }, column }) {
  const t = TEXT.deletes;
  const kind = TEXT.edits.kinds.delete;
  const titles = titlesIn(project, column);
  const beside = titles[titles.indexOf(title) + 1] ?? titles[titles.indexOf(title) - 1];
  sendEdit({
    kind: "delete",
    project,
    body: { card: title, from: column },
    card: title,
    text: kind,
    says: () => (_board, unsaid) => ({ head: t.deleted(title), detail: unsaid ? TEXT.edits.unrecorded : t.nobody, undone: () => ({ head: t.undone, detail: t.where(title, columnLabel(column)) }) }),
    lands: () => {
      glow(project, title);
      return () => {
        if (document.activeElement !== document.body) return;
        (drawnCard(project, title) ?? (beside === undefined ? null : drawnCard(project, beside)))?.focus({ preventScroll: true });
      };
    },
    refused: (status) => (status === 423 ? { key: "held", head: kind.notDone(title), detail: `${t.held}.` } : twins(status, project, [title], t.rename)),
  });
}
