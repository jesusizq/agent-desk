// @ts-check
// A move into Waiting from another column: the small window that asks what the card waits for, then the move.
import { dialog, h, on } from "./dom.js";
import { lineTrim } from "./input-rules.js";
import { TEXT } from "./text.js";
import { projectMark } from "./pieces.js";
import { bindDraft, dropDraft } from "./drafts.js";
import { page } from "./state.js";
import { columnLabel, holderName, later, lockOf, moving, send, waitsKey } from "./moves.js";

/** @typedef {import("./moves.js").Move} Move */

/** Moves a card as the developer asked; into Waiting from another column, only once they say what it waits for. @param {Move} move */
export function moveCard(move) {
  if (move.body.to === "Waiting" && move.body.from !== "Waiting") return askWaits(move);
  send(move);
}

/**
 * The small window a move into Waiting opens: what the card waits for, and who is told to pause it. The
 * card stays dotted in its old place until the developer confirms; closed any other way, it goes back, and what was
 * written waits for the same move, unless Cancel closed it.
 * @param {Move} move
 */
function askWaits(move) {
  const { project, body } = move;
  const waiting = (moving.held = { project, from: body.from, title: body.card, dragging: false, over: null });
  page.render({ instant: true });
  const d = dialog("board-waits");
  const t = TEXT.moves.waits;
  const lock = lockOf(project, body.card);
  let sent = false;
  const box = h("input", { id: "mv-why", type: "text", autocomplete: "off", maxlength: 4096, placeholder: t.placeholder, "aria-describedby": "mv-why-n" });
  const key = waitsKey(`${project}/${body.card}`);
  bindDraft(box, key);
  const go = h("button", { class: "primary", type: "submit", disabled: lineTrim(box.value) === "" }, t.confirm);
  on(box, "input", () => {
    go.disabled = lineTrim(box.value) === "";
  });
  const confirm = (/** @type {Event} */ e) => {
    e.preventDefault();
    if (lineTrim(box.value) === "") return;
    sent = true;
    d.close();
    send({ ...move, body: { ...body, waits: box.value } }, waiting);
  };
  // Built anew each time: what the handlers hold is what the window shows.
  d.replaceChildren(
    h(
      "form",
      { class: "mv-dlg-f", onsubmit: confirm },
      h("p", { class: "mv-dlg-h", id: "mv-dlg-h" }, TEXT.moves.waits.move, " ", projectMark(project), " ", h("b", {}, `"${body.card}"`), " ", t.to(columnLabel("Waiting"))),
      h("label", { for: "mv-why" }, t.ask),
      box,
      h("p", { class: "mv-dlg-n", id: "mv-why-n" }, lock !== undefined ? t.pause(holderName(lock, true)) + later(lock) : t.free),
      h("div", { class: "mv-do" }, h("button", { class: "secondary", type: "button", onclick: () => (dropDraft(key), d.close()) }, TEXT.moves.cancel), go),
    ),
  );
  d.setAttribute("aria-labelledby", "mv-dlg-h");
  on(d, "close", () => {
    if (sent || moving.held !== waiting) return;
    moving.held = null;
    page.render({ instant: true });
  });
  d.showModal();
  box.focus();
}
