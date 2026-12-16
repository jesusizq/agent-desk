// @ts-check
// What a hand change of board.md outside the desk left for the developer (owner's decision, step 2), drawn on the
// board (projects-tab.js): in its project, in the column the card left, the notice of a card whose id is off it,
// there until answered, «Put it back» (an edit of the board, with its Undo: edits.js) or «It is deleted» (no undo, so
// it asks a second click); and on each
// of two cards carrying one id, a mark whose «Choose» opens «Edit file» on that question (board-file.js).
import { armedButton } from "./control.js";
import { codePointMarks, h } from "./dom.js";
import { TEXT } from "./text.js";
import { openBoardFile } from "./board-file.js";
import { sendEdit, unrecordedOr } from "./edits.js";
import { hm } from "./format.js";
import { columnLabel, landsBeside } from "./moves.js";
import { post } from "./server.js";
import { data, page } from "./state.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").LostCard} LostCard */
/** @typedef {import("../core/protocol.ts").Card} Card */

/** What a board's ids say on the page, or nothing while they cannot be read. @param {string} project */
function idsOf(project) {
  const board = data.boards.find((b) => b.project === project);
  return board !== undefined && "lost" in board ? board : undefined;
}

/** The notices of `project`'s cards a hand change took away from `column`, each until answered. @param {string} project @param {ColumnName} column */
export function lostNotices(project, column) {
  return (idsOf(project)?.lost ?? []).filter((l) => l.column === column).map((l) => lostNotice(project, l));
}

/** @param {string} project @param {LostCard} lost */
function lostNotice(project, lost) {
  const t = TEXT.lost;
  return h(
    "div",
    { class: "pv-lost", "data-key": `lost-${lost.id}`, role: "group", "aria-label": t.needsYou },
    h("span", { class: "chip you" }, t.needsYou),
    h("p", {}, h("b", {}, t.changed(hm(lost.at))), " ", codePointMarks(t.gone(lost.id, lost.title))),
    h(
      "div",
      { class: "pv-lost-do" },
      h("button", { class: "secondary", onclick: () => putBack(project, lost) }, t.putBack),
      armedButton({ key: `lost ${project} ${lost.id}`, id: "settle", text: t.deleted, ask: t.deletedAsk, act: () => post(`/api/boards/${encodeURIComponent(project)}/settle`, { id: lost.id }), redraw: () => page.render() }),
    ),
  );
}

/** Puts the card back where it was, at the end of its column: the card glows there, and the bar says so with its Undo. @param {string} project @param {LostCard} lost */
function putBack(project, lost) {
  const t = TEXT.lost;
  const { title, column } = lost;
  sendEdit({
    kind: "put-back",
    project,
    body: { id: lost.id },
    card: title,
    text: TEXT.edits.kinds.putBack,
    says: () => (_board, unsaid) => ({ head: t.putBackDone(title, columnLabel(column)), detail: unrecordedOr(unsaid, TEXT.moves.nobody), undone: (undoUnsaid) => ({ head: t.offAgain(title), detail: unrecordedOr(undoUnsaid, "") }) }),
    lands: landsBeside(project, column, { id: lost.id }),
    refused: (status, _why, answered) => (status === 422 && "taken" in answered && answered.taken === true ? { key: "taken", head: TEXT.edits.kinds.putBack.notDone(title), detail: t.taken(title) } : undefined),
  });
}

/** On a card carrying an id another card of its board carries: the mark, and «Choose», which opens «Edit file» on that question. @param {string} project @param {Card} card */
export function twinMark(project, card) {
  const id = card.id;
  if (id === undefined || !(idsOf(project)?.twins ?? []).some((t) => t.id === id)) return null;
  const t = TEXT.lost;
  return h("div", { class: "pv-twin" }, t.twin(id), " · ", h("button", { class: "linkish", title: t.chooseLong(id), onclick: () => openBoardFile(project) }, t.choose));
}
