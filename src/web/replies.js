// @ts-check
// Saved replies: the phrases the developer sends sessions again and again, kept on the desk for every
// device and sent with one tap from above a reply box; and the sheet that changes them.
import { afterHold, dialog, h, holdable, icon, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { report, sheetError } from "./pieces.js";
import { bindDraft, draftKind, draftOf, draftWent, dropDraft, writeDraft } from "./drafts.js";
import { DeskError, getJson, OfflineError, postJson } from "./server.js";
import { page } from "./state.js";
import { SAVED_REPLIES_MAX, SAVED_REPLY_MAX } from "./input-rules.js";

/** A finger held this long on a chip puts its reply in the box instead of sending it. */
const LONG_PRESS_MS = 500;

/** The saved replies as the desk last gave them, and their revision there: a save from an older one is refused. @type {string[]} */
let saved = [];
/** Null until they are first fetched. @type {number | null} */
let savedRev = null;
/** Why the desk could not read the file it keeps them in, when it could not. @type {string | null} */
let unreadable = null;

/** The saved replies the chips show, for a view that redraws only when what it shows changed. */
export const shownReplies = () => saved;

/** What the desk answers for the saved replies, checked. @param {unknown} body */
function repliesOf(body) {
  const b = /** @type {{ replies?: unknown, rev?: unknown, problem?: unknown }} */ (typeof body === "object" && body !== null ? body : {});
  const { replies, rev, problem } = b;
  if (!Array.isArray(replies) || !replies.every((r) => typeof r === "string") || !Number.isInteger(rev)) throw new Error(`the desk's saved replies are unreadable: ${JSON.stringify(body).slice(0, 80)}`);
  return { replies: /** @type {string[]} */ (replies), rev: /** @type {number} */ (rev), problem: typeof problem === "string" ? problem : null };
}

/** Fetched when the page starts, after a save and when the window comes back to the front; never at a redraw. */
export function loadReplies() {
  getJson("/api/replies")
    .then((body) => {
      const got = repliesOf(body);
      const changed = got.rev !== savedRev || JSON.stringify(got.replies) !== JSON.stringify(saved);
      saved = got.replies;
      savedRev = got.rev;
      unreadable = got.problem;
      if (changed) page.render();
    })
    .catch((/** @type {Error} */ e) => {
      // Offline the page says so already, and keeps the replies it has until the next fetch.
      if (!(e instanceof OfflineError)) report(e.message, e);
    });
}

/**
 * The saved replies above a reply box, none when there are none: a tap or click sends a reply exactly as
 * saved (`send`); a long press or right-click hands it to `insert`, to change before sending.
 * @param {{ disabled: boolean, send: (e: Event, reply: string) => void, insert: (reply: string) => void }} how
 */
export function repliesRow({ disabled, send, insert }) {
  if (!saved.length) return null;
  const chips = saved.map((reply) =>
    h(
      "button",
      {
        class: "chip reply",
        type: "button",
        "data-key": `r:${reply}`,
        title: reply,
        "aria-label": TEXT.replies.use(reply),
        disabled,
        // The focus stays in the box, as the Send button leaves it.
        onmousedown: (e) => e.preventDefault(),
        ...holdable(LONG_PRESS_MS),
        onhold: () => insert(reply),
        onclick: (e) => {
          if (!afterHold(e)) send(e, reply);
        },
      },
      h("span", {}, reply),
    ),
  );
  return h("div", { class: "replies", role: "group", "aria-label": TEXT.replies.row, "data-fade": "x" }, chips);
}

/** The button that opens the saved replies' editor, among the reply box's buttons: an icon, named by its title. */
export function editRepliesButton() {
  const name = saved.length ? TEXT.replies.edit : TEXT.replies.add;
  return h("button", { class: "linkish faint reply-edit", type: "button", "data-key": "edit-replies", "aria-haspopup": "dialog", title: name, "aria-label": name, onclick: openEditor }, icon("pencil"));
}

/** @typedef {{ opened: string, rev: number, error: string | null, saving: boolean }} Editor */
/**
 * The editor while it is open or saves: the replies it opened on and their revision, and why the desk refused
 * what is typed, which is a draft of that revision until it is saved or cancelled. @type {Editor | null}
 */
let editing = null;
/** A change to the replies as they were at a revision: saved elsewhere since, it never replaces the newer list unseen. */
const changeKey = draftKind("replies", {
  open: (rev) => (savedRev === null ? undefined : rev === String(savedRev) || (editing !== null && rev === String(editing.rev))),
  about: () => TEXT.unsent.replies,
  went: (_, { text }) => text === saved.join("\n"),
});
/** @param {Editor} ed */
const keyOf = (ed) => changeKey(String(ed.rev));
/** @param {Editor} ed */
const textIn = (ed) => draftOf(keyOf(ed))?.text ?? ed.opened;

function openEditor() {
  // Closed while it saved, it is the same one: the desk's answer is said in it.
  editing = editing?.saving ? editing : { opened: saved.join("\n"), rev: savedRev ?? 0, error: unreadable ? TEXT.replies.unreadable(unreadable) : null, saving: false };
  drawEditor();
  const d = dialog("replies-edit");
  if (!d.open) d.showModal();
  d.querySelector("textarea")?.focus();
}

function drawEditor() {
  const ed = editing;
  if (!ed) return;
  const t = TEXT.replies;
  const d = dialog("replies-edit");
  const cancel = () => {
    if (!ed.saving) dropDraft(keyOf(ed));
    d.close();
  };
  const box = h("textarea", { "data-key": "replies-text", rows: 8, placeholder: t.placeholder, readonly: ed.saving });
  bindDraft(box, keyOf(ed), ed.opened);
  patch(
    d,
    h(
      "form",
      { method: "dialog", class: "rv-form replies-form", onsubmit: (e) => (e.preventDefault(), saveEditor()) },
      h("h2", { id: "replies-title" }, t.title),
      h("p", { class: "lead" }, t.lead(SAVED_REPLIES_MAX, SAVED_REPLY_MAX)),
      h(
        "label",
        { class: "rv-note" },
        h("span", { class: "rv-eyebrow" }, t.field),
        box,
      ),
      ed.error ? sheetError(ed.error) : null,
      h(
        "div",
        { class: "rv-row" },
        h("button", { type: "button", class: "secondary", onclick: cancel }, t.cancel),
        h("button", { type: "submit", class: "primary", disabled: ed.saving, "aria-busy": ed.saving ? "true" : null }, ed.saving ? t.saving : t.save),
      ),
    ),
  );
}

/**
 * Saves one reply per line of the editor; refused, the reason shows in it and the text stays, its empty
 * lines and the spaces around each reply gone, so the line a refusal names is the one shown. Closed
 * before the desk answered, a refusal shows on the status line.
 */
function saveEditor() {
  const ed = editing;
  if (!ed || ed.saving) return;
  const replies = textIn(ed).split("\n").map((line) => line.trim()).filter(Boolean);
  const text = replies.join("\n");
  writeDraft(keyOf(ed), text, ed.opened);
  ed.saving = true;
  ed.error = null;
  drawEditor();
  postJson("/api/replies", { replies, rev: ed.rev }, "PUT")
    .then((body) => {
      const got = repliesOf(body);
      saved = got.replies;
      savedRev = got.rev;
      unreadable = null;
      draftWent(keyOf(ed), text);
      if (onScreen(ed)) dialog("replies-edit").close();
    })
    .catch((/** @type {Error} */ e) => {
      const refused = e instanceof DeskError && e.status === 409 ? /** @type {{ stale?: unknown, rev?: unknown }} */ (e.body) : null;
      // Saved from another device since this editor opened: a second Save puts this text, still shown in it, over that list.
      if (refused?.stale === true && Number.isInteger(refused.rev)) {
        if (onScreen(ed)) {
          dropDraft(keyOf(ed));
          ed.rev = /** @type {number} */ (refused.rev);
          writeDraft(keyOf(ed), text);
        }
        loadReplies();
      }
      if (onScreen(ed)) ed.error = e.message;
      else report(TEXT.replies.notSaved(e.message), e);
    })
    .finally(() => {
      ed.saving = false;
      if (onScreen(ed)) drawEditor();
      else editing = null;
      page.render();
    });
}
/** Whether the editor still shows `ed`: its close event comes a task after it closed, so `editing` alone may name one already closed. @param {Editor} ed */
const onScreen = (ed) => editing === ed && dialog("replies-edit").open;
// A close event that arrives once the editor was opened again belongs to the editor that closed.
dialog("replies-edit").addEventListener("close", () => {
  if (dialog("replies-edit").open || editing?.saving) return;
  editing = null;
  page.render();
});
