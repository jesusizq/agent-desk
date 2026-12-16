// @ts-check
// What takes a card off the board from its window: «Delete», and «Archive» on a Done card (archive.js). One click,
// with no question, sent, drawn and said as every edit of a board is (edits.js), its Undo on the bar. A card a
// session still running holds is neither deleted nor archived, here or by the desk.
import { h } from "./dom.js";
import { TEXT } from "./text.js";
import { archiveCard } from "./archive.js";
import { sendEdit, twins, unrecordedOr } from "./edits.js";
import { named, refOf } from "./board-status.js";
import { columnLabel, landsBeside } from "./moves.js";
import { deskSessions } from "./status.js";

/** @typedef {import("./board-status.js").Placed} Placed */

/**
 * The acts of the window of a card of `project` that take it off the board: «Archive» on a Done card, and «Delete»;
 * each closes the window (`closes`), then acts. Off while a session still running holds the card: that session would
 * go on working a card the board no longer has. Why is their tooltip and their description, one text written beside
 * them only where nothing hovers (style.css).
 * @param {string} project @param {Placed} at @param {() => void} closes
 */
export function cardActs(project, at, closes) {
  const t = TEXT.deletes;
  const acts = [
    ...(at.column === "Done" ? [{ key: "archive", text: TEXT.archive.archive, cls: "secondary win-arch", act: () => archiveCard(project, at.card) }] : []),
    { key: "delete", text: t.delete, cls: "secondary danger win-del", act: () => deleteCard(project, at) },
  ];
  if (at.card.lock !== undefined && deskSessions.live(at.card.lock))
    return h(
      "span",
      { class: "win-held", "data-key": "held" },
      acts.map((a) => h("button", { class: a.cls, "data-key": a.key, disabled: true, title: t.held, "aria-describedby": "win-held-why" }, a.text)),
      h("small", { id: "win-held-why" }, t.held),
    );
  return acts.map((a) => h("button", { class: a.cls, "data-key": a.key, onclick: () => (closes(), a.act()) }, a.text));
}

/**
 * Deletes a card as the page sees it: the bar says so, and that nobody is told (no running session held it);
 * undone, the card glows where it is back (landsBeside). The desk refuses one a session took meanwhile (423), and
 * two cards of its title. @param {string} project @param {Placed} at
 */
function deleteCard(project, { card, column }) {
  const t = TEXT.deletes;
  const kind = TEXT.edits.kinds.delete;
  const { title } = card;
  const ref = refOf(card);
  sendEdit({
    kind: "delete",
    project,
    body: { ...named(ref), from: column },
    card: title,
    text: kind,
    says: () => (_board, unsaid) => ({ head: t.deleted(title), detail: unrecordedOr(unsaid, t.nobody), undone: (undoUnsaid) => ({ head: t.undone, detail: unrecordedOr(undoUnsaid, t.where(title, columnLabel(column))) }) }),
    lands: landsBeside(project, column, ref),
    refused: (status) => (status === 423 ? { key: "held", head: kind.notDone(title), detail: `${t.held}.` } : twins(status, project, [ref], t.rename)),
  });
}
