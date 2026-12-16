// @ts-check
// A card changed in its window, each thing where it is: a click on its title, on what it waits for or on a subtask
// opens that one's field in place (Enter saves; Escape or a press outside leaves it as it was; where a finger
// points, «Save», and «Remove» for a subtask); a subtask's box ticks it at once; «+ Add a subtask…» adds one at the
// end. Each change is one edit, sent, drawn and said as every edit of a board is (edits.js), its Undo on the bar,
// which says whether the session holding the card is told. A card a session holds is changed all the same.
import { codePointMarks, dialog, h, icon, onKept } from "./dom.js";
import { lineTrim } from "./input-rules.js";
import { TEXT } from "./text.js";
import { isCard, named, refKey, refOf } from "./board-status.js";
import { sendEdit, twins } from "./edits.js";
import { composing, fitBox } from "./layout.js";
import { holderName, readerOf } from "./moves.js";
import { deskSessions } from "./status.js";

/** @typedef {import("./board-status.js").Placed} Placed */
/** @typedef {import("./board-status.js").CardRef} CardRef */
/** @typedef {import("./dom.js").Child} Child */

/**
 * The card a window edits: of `project`, where its board has it (`at`); `redraw` draws the window again;
 * `renamed`, told the title a rename wrote, as it lands.
 * @typedef {{ project: string, at: Placed, redraw: () => void, renamed?: (title: string) => void }} Editing
 */
/**
 * What a field edits: the card's title, what it waits for, a subtask to add, or the subtask the page drew at `at`
 * (its place among the card's subtasks) with `text`.
 * @typedef {{ kind: "title" } | { kind: "waits" } | { kind: "add" } | { kind: "subtask", at: number, text: string }} Thing
 */
/**
 * The one field open in a card's window: on `project`'s card `ref`, editing `thing`; `drew`, what the card had for it
 * as the field opened (a title, a waits line; null: none), sent with what replaces it so the desk refuses it once
 * the card has another (a session changed it meanwhile), then what the card has once the board is drawn again for
 * that refusal (`stale`); `sent`, the value on its way to the desk, which Enter does not send twice; `refused`, why
 * the desk refused the value it holds.
 * @typedef {{ project: string, ref: CardRef, thing: Thing, drew: string | null, stale: boolean, sent: string | null, refused: string | null, redraw: () => void }} Field
 */
/** @type {Field | null} */
let field = null;
/**
 * The subtasks with a change on its way ("<project> <card's refKey> <place>"), and its kind: until the desk answers,
 * their box waits and they are not removed twice. @type {Map<string, "tick" | "remove-subtask">}
 */
const pending = new Map();

/** What the edits show, for the window to know it must be drawn again. */
export const editShows = () => JSON.stringify([field && [field.project, refKey(field.ref), field.thing, field.sent, field.refused, field.stale], [...pending]]);

/** @param {Thing} thing */
const keyOf = (thing) => (thing.kind === "subtask" ? `subtask-${thing.at}` : thing.kind);
/** @param {Thing} a @param {Thing} b */
const same = (a, b) => keyOf(a) === keyOf(b) && (a.kind !== "subtask" || (b.kind === "subtask" && a.text === b.text));
/** The box of the field open in the card's window. */
const box = () => {
  const el = dialog("session").querySelector(".cw-field textarea");
  return el instanceof HTMLTextAreaElement ? el : null;
};

/**
 * The thing the field open on the card `at` edits; null when none is open on it. A subtask's field follows its
 * subtask to another place (when one before it is removed), and closes once the card no longer has it.
 * @param {Editing} e @returns {Thing | null}
 */
function openOn({ project, at }) {
  if (field === null || field.project !== project || !isCard(field.ref, at.card)) return null;
  const { thing } = field;
  if (thing.kind !== "subtask" || at.card.subtasks[thing.at]?.text === thing.text) return thing;
  const now = at.card.subtasks.findIndex((x) => x.text === thing.text);
  if (now === -1) return (field = null);
  return (field.thing = { ...thing, at: now });
}
/** Whether the field is open on `thing` of the card `e.at`. @param {Editing} e @param {Thing} thing */
const openFor = (e, thing) => field !== null && field.project === e.project && isCard(field.ref, e.at.card) && same(field.thing, thing);
/** Whether the field is still open on `thing`, holding `value`: only then does what the desk answers act on it. @param {Editing} e @param {Thing} thing @param {string} value */
const holds = (e, thing, value) => openFor(e, thing) && lineTrim(box()?.value ?? "") === value;

/** What the card `e.at` has for `thing`'s field: its title, its waits line; null for none, or a subtask's (its Thing says it). @param {Editing} e @param {Thing} thing */
const drawnFor = (e, thing) => (thing.kind === "title" ? e.at.card.title : thing.kind === "waits" ? (e.at.card.waits ?? null) : null);

/**
 * Refused as the card changed and drawn again, what the card has now for the field's title or waits line, which
 * Enter replaces: said under the field, else it goes unseen. Null when it is what the field opened on.
 * @param {Editing} e @param {Thing} thing
 */
function meanwhile(e, thing) {
  if (field === null || !field.stale || (thing.kind !== "title" && thing.kind !== "waits")) return null;
  const now = drawnFor(e, thing);
  return now === field.drew ? null : TEXT.cardEdits.meanwhile(now);
}

/** Opens the field of `thing`, in place of any other, its box focused, the caret at its end. @param {Editing} e @param {Thing} thing */
function open(e, thing) {
  field = { project: e.project, ref: refOf(e.at.card), thing, drew: drawnFor(e, thing), stale: false, sent: null, refused: null, redraw: e.redraw };
  e.redraw();
  const b = box();
  if (!b) return;
  b.focus();
  b.setSelectionRange(b.value.length, b.value.length);
  fitBox(b);
}
/** Closes the field, nothing sent; `back`, closed from the keyboard, the focus goes back to what opened it. @param {boolean} back */
function close(back) {
  if (field === null) return;
  const { thing, redraw } = field;
  field = null;
  redraw();
  if (back) refocus(thing);
}
/** Gives the focus to what opens `thing`'s field. @param {Thing} thing */
function refocus(thing) {
  const opener = dialog("session").querySelector(`[data-key="${CSS.escape(`cw-open-${keyOf(thing)}`)}"]`);
  if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
}
/** @param {EventTarget | null} target */
const inField = (target) => target instanceof Element && target.closest(".cw-field") !== null;
/** Whether the latest press started in the field: a selection dragged out of it is no click outside. */
let pressedIn = false;
document.addEventListener("pointerdown", (e) => void (pressedIn = inField(e.target)), { capture: true });
// A click outside the field leaves it as it was, before what was clicked acts: on what opens another, that one opens.
// Not at the press: closed then, the field would move what is under the pointer before the click lands.
document.addEventListener(
  "click",
  (e) => {
    const outside = !pressedIn && !inField(e.target);
    pressedIn = false;
    if (outside) close(false);
  },
  { capture: true },
);
// Closed, the window takes its field with it.
dialog("session").addEventListener("close", () => void (field = null));

/**
 * Sends a change of the card `e.at` (`kind`, a route of the desk's board edits; `body`, what it takes besides the
 * card's name and the column the page drew it in); the bar says `said.head`, then `said.undone` once undone, and
 * whether a session is told, as the desk answers. `lands` runs as the board written is drawn (what it returns, once
 * it is); `refused`, a refusal its field says where it is; `settled`, once the desk answered (sendEdit).
 * @param {Editing} e @param {string} kind @param {object} body @param {{ head: string, undone: string }} said
 * @param {{ lands?: () => (() => void) | void, refused?: import("./edits.js").Edit["refused"], settled?: (redrawn: boolean) => void }} [more]
 */
function change({ project, at }, kind, body, said, { lands, refused, settled } = {}) {
  const t = TEXT.cardEdits;
  const { card, column } = at;
  const ref = refOf(card);
  sendEdit(
    {
      kind,
      project,
      body: { ...named(ref), from: column, ...body },
      card: card.title,
      text: TEXT.edits.kinds.change,
      says: () => {
        // Not followed, the desk told nobody: the bar names the session that holds the card, to be told by hand.
        const holder = card.lock !== undefined && deskSessions.live(card.lock) ? card.lock : undefined;
        const notTold = holder === undefined ? TEXT.edits.unrecorded : TEXT.moves.unsaid(holderName(holder));
        return (_board, unsaid, told) => {
          // A running session the desk left a notice to read, which it reads at its next step.
          const reader = readerOf(told);
          const tells = reader === undefined ? TEXT.moves.nobody : deskSessions.asking(reader) ? TEXT.moves.later : t.told;
          return {
            head: said.head,
            detail: unsaid ? notTold : tells,
            undone: (undoUnsaid) => ({ head: said.undone, detail: undoUnsaid ? notTold : reader === undefined ? TEXT.moves.nobodyWasTold : t.told }),
          };
        };
      },
      lands: () => lands?.(),
      refused: (status, why, answered) => refused?.(status, why, answered) ?? twins(status, project, [ref], t.renameOne),
    },
    settled,
  );
}

/**
 * Saves what the field of `thing` holds, unless it is empty, already on its way, or what the card has (`was`): then
 * nothing is sent, and an unchanged one closes. Written, the field closes (one adding a subtask is emptied for the
 * next); refused, it keeps what was typed.
 * @param {Editing} e @param {Thing} thing @param {string | null} was
 */
function save(e, thing, was) {
  const value = lineTrim(box()?.value ?? "");
  if (field === null || value === "" || value === field.sent) return;
  if (value === was) return close(true);
  // Refused as the board changed, it now replaces what the board drawn again has, which the developer saw.
  if (field.stale) {
    field.drew = drawnFor(e, thing);
    field.stale = false;
  }
  const { drew } = field;
  const t = TEXT.cardEdits;
  const { card } = e.at;
  const said =
    thing.kind === "title"
      ? { kind: "rename", body: { was: drew ?? card.title, title: value }, head: t.renamed(value), undone: t.renameUndone(card.title) }
      : thing.kind === "waits"
        ? { kind: "waits", body: { ...(drew === null ? {} : { was: drew }), waits: value }, head: t.waitsNow(value), undone: drew === null ? t.waitsNone : t.waitsUndone(drew) }
        : thing.kind === "add"
          ? { kind: "add-subtask", body: { text: value }, head: t.added(value), undone: t.addUndone(value) }
          : { kind: "change-subtask", body: { subtask: { at: thing.at, text: thing.text }, text: value }, head: t.changed(value), undone: t.changeUndone(thing.text) };
  field.sent = value;
  field.refused = null;
  e.redraw();
  change(e, said.kind, said.body, said, {
    lands: () => {
      if (!holds(e, thing, value)) return;
      if (thing.kind === "add") {
        const b = box();
        if (b) b.value = "";
        if (field) field.sent = null;
        return;
      }
      const back = dialog("session").querySelector(".cw-field")?.contains(document.activeElement) ?? false;
      field = null;
      if (thing.kind === "title") e.renamed?.(value);
      return () => back && refocus(thing);
    },
    // What the board refuses for a line of the card (a title another card has, a subtask the card has) is said
    // under the field while it still holds it.
    refused: (status, why, answered) => {
      if (status !== 422 || !holds(e, thing, value) || field === null) return undefined;
      field.refused = "taken" in answered && answered.taken === true ? t.taken : why;
      e.redraw();
      return "there";
    },
    settled: (redrawn) => {
      if (field === null) return;
      if (field.sent === value) field.sent = null;
      if (!redrawn || !openFor(e, thing)) return;
      field.stale = true;
      field.redraw();
    },
  });
}

/**
 * The field of `thing`, open where it is: its box holding `was` (a new subtask's, nothing), what Enter and Escape
 * do, or, where a finger points, «Save» (and «Remove», `remove`); under it, why the desk refused what it holds.
 * @param {Editing} e @param {Thing} thing @param {string | null} was @param {string} label @param {string} enter what Enter does @param {() => void} [remove]
 */
function fieldView(e, thing, was, label, enter, remove) {
  const t = TEXT.cardEdits;
  const key = keyOf(thing);
  const why = field?.refused ?? meanwhile(e, thing);
  const whyId = `cw-why-${key}`;
  /** @param {Event} ev */
  const keys = (ev) => {
    if (!(ev instanceof KeyboardEvent) || composing(ev)) return;
    if (ev.key === "Escape") {
      // The field's, not the window's: it stays open.
      ev.preventDefault();
      ev.stopPropagation();
      close(true);
    } else if (ev.key === "Enter" && ev.target instanceof HTMLTextAreaElement) {
      // One line: Enter saves, never breaks it.
      ev.preventDefault();
      if (!ev.repeat) save(e, thing, was);
    }
  };
  const retyped = () => {
    const b = box();
    if (b) fitBox(b);
    if (field === null || field.refused === null) return;
    field.refused = null;
    e.redraw();
  };
  return h(
    "div",
    { class: "cw-field", "data-key": `cw-field-${key}`, "aria-busy": (field?.sent ?? null) === null ? null : "true", onkeydown: keys },
    h(
      "div",
      { class: `pv-add-f cw-box${why === null ? "" : " bad"}` },
      h("textarea", { "data-key": `cw-box-${key}`, rows: 1, "aria-label": label, placeholder: thing.kind === "add" ? t.newSubtask : null, autocomplete: "off", enterkeyhint: "done", "aria-invalid": why === null ? null : "true", "aria-describedby": why === null ? null : whyId, oninput: retyped }, was ?? ""),
    ),
    h("p", { class: "cw-keys", "aria-hidden": "true" }, h("kbd", {}, t.enter), ` ${enter} · `, h("kbd", {}, t.esc), ` ${t.leaves}`),
    h("div", { class: "cw-do" }, h("button", { class: "primary", onclick: () => save(e, thing, was) }, t.save), remove ? h("button", { class: "secondary danger", onclick: remove }, t.remove) : null),
    why === null ? null : h("p", { class: "pv-add-why", id: whyId, role: "alert" }, why),
  );
}

/**
 * What opens `thing`'s field: its text, which a click or a tap opens, and Enter or Space from the keyboard; its own
 * text is its name (in the window's head, the window's), `hint` what it does; `whole`, its text is its tooltip too
 * (a phone cuts a long title); `pen`, a pencil after it (pencil), shown on hover.
 * @param {Editing} e @param {Thing} thing @param {string} text @param {string} hint @param {{ whole?: boolean, pen?: boolean }} [how]
 */
const opener = (e, thing, text, hint, { whole = false, pen = true } = {}) =>
  h(
    "span",
    {
      class: "cw-ed",
      role: "button",
      tabindex: "0",
      "data-key": `cw-open-${keyOf(thing)}`,
      title: whole ? text : null,
      "aria-description": hint,
      onclick: () => open(e, thing),
      onkeydown: (/** @type {Event} */ ev) => {
        if (!(ev instanceof KeyboardEvent) || (ev.key !== "Enter" && ev.key !== " ")) return;
        ev.preventDefault();
        open(e, thing);
      },
    },
    codePointMarks(text),
    pen ? pencil() : null,
  );
/**
 * The pencil that says a text opens a field, shown on hover; after it, beside it (a title's count between them), it
 * `opens` that field too. Not a control of its own: its text is, from the keyboard too. @param {() => void} [opens]
 */
const pencil = (opens) => h("span", { class: "cw-pen", "aria-hidden": "true", onclick: opens }, icon("pencil"));

/**
 * The card's title in its window's head, a click away from its field, `after` it (its subtasks' count) then its
 * pencil while it is not open. Whole in its tooltip: a phone cuts a long one. @param {Editing} e @param {HTMLElement | null} after @returns {Child}
 */
export function titleEdit(e, after) {
  const t = TEXT.cardEdits;
  const { title } = e.at.card;
  if (openOn(e)?.kind === "title") return fieldView(e, { kind: "title" }, title, t.title, t.renames);
  return [opener(e, { kind: "title" }, title, t.rename, { whole: true, pen: false }), after, pencil(() => open(e, { kind: "title" }))];
}

/**
 * What a card in Waiting waits for, a click away from its field; one written by hand without it, «+ What it waits
 * for…», its field empty. @param {Editing} e @param {string | undefined} waits
 */
export function waitsEdit(e, waits) {
  const t = TEXT.cardEdits;
  if (openOn(e)?.kind === "waits") return fieldView(e, { kind: "waits" }, waits ?? null, t.waits, t.saves);
  if (waits === undefined) return h("button", { class: "linkish faint cw-add", "data-key": "cw-open-waits", onclick: () => open(e, { kind: "waits" }) }, t.addWaits);
  return h("p", {}, opener(e, { kind: "waits" }, waits, t.editWaits));
}

/**
 * The card's subtasks, each with its box, which ticks it at once, and its text, a click away from its field; its
 * pencil and × on hover; then «+ Add a subtask…». @param {Editing} e
 */
export function subtasksEdit(e) {
  const t = TEXT.cardEdits;
  const { project, at } = e;
  const openThing = openOn(e);
  const list = h(
    "ul",
    { class: "st-sub cw-subs" },
    at.card.subtasks.map((x, i) => {
      /** @type {Thing} */
      const thing = { kind: "subtask", at: i, text: x.text };
      const key = `${project} ${refKey(refOf(at.card))} ${i}`;
      const busy = pending.has(key);
      /** Sends `kind`, its box waiting until the desk answers. @param {"tick" | "remove-subtask"} kind @param {object} body @param {{ head: string, undone: string }} said @param {() => void} [lands] */
      const send = (kind, body, said, lands) => {
        pending.set(key, kind);
        e.redraw();
        change(e, kind, { subtask: { at: i, text: x.text }, ...body }, said, { lands, settled: () => pending.delete(key) });
      };
      const remove = () => busy || send("remove-subtask", {}, { head: t.removed(x.text), undone: t.removeUndone(x.text) }, () => void (openFor(e, thing) && (field = null)));
      const tick = (/** @type {Event} */ ev) => {
        const done = ev.currentTarget instanceof HTMLInputElement && ev.currentTarget.checked;
        if (done === x.done) return;
        send("tick", { done }, done ? { head: t.ticked(x.text), undone: t.openAgain(x.text) } : { head: t.unticked(x.text), undone: t.tickedAgain(x.text) });
      };
      // While a tick is on its way, the box shows what the developer clicked; then what the board has.
      const shown = pending.get(key) === "tick" ? !x.done : x.done;
      const check = h("input", { type: "checkbox", class: "cw-tick", "data-key": `cw-tick-${i}`, "aria-label": x.text, checked: shown, disabled: busy, onchange: tick });
      onKept(check, (live) => void (live.checked = shown));
      const editing = openThing !== null && same(openThing, thing);
      return h(
        "li",
        { class: `cw-st${x.done ? "" : " open"}${editing ? " editing" : ""}`, "data-key": `st-${i}` },
        check,
        editing
          ? fieldView(e, thing, x.text, t.subtask, t.saves, remove)
          : [
              opener(e, thing, x.text, t.editSubtask(x.text), { pen: false }),
              h("button", { class: "linkish faint cw-act", title: t.editSubtask(x.text), "aria-label": t.editSubtask(x.text), onclick: () => open(e, thing) }, icon("pencil")),
              h("button", { class: "linkish faint cw-act", title: t.removeSubtask(x.text), "aria-label": t.removeSubtask(x.text), onclick: remove }, icon("x")),
            ],
      );
    }),
  );
  const adding = openThing?.kind === "add";
  return [at.card.subtasks.length ? list : null, adding ? fieldView(e, { kind: "add" }, null, t.newSubtask, t.adds) : h("button", { class: "linkish faint cw-add", "data-key": "cw-open-add", onclick: () => open(e, { kind: "add" }) }, t.add)];
}
