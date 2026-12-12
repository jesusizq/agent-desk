// @ts-check
// What the developer sent from the desk: its ticks, and the menu a long press or right-click opens on it,
// to copy it, change or delete it while its session has not taken it, or correct it once it has.
import { boxesOf, dialog, fill, h, holdable, icon, mdBlocks, svgEl } from "./dom.js";
import { TEXT } from "./text.js";
import { firstLine, hm } from "./format.js";
import { copy, inform, report, SAID_MS, sayAloud, sheetError } from "./pieces.js";
import { bindDraft, draftKind, draftWent, dropDraft, putInBox, textOf } from "./drafts.js";
import { DeskError, postJson, refresh, run } from "./server.js";
import { absent, data, page, ui } from "./state.js";
import { reducedMotion } from "./motion.js";
import { enterAction } from "./layout.js";

/** @typedef {import("../core/protocol.ts").ConversationEntry} ConversationEntry */
/** @typedef {import("../core/protocol.ts").Undelivered} Undelivered */

/** A finger held this long on a message opens its menu: shorter than a chip's, as a chat app's. */
const HOLD_MS = 420;
/** The reverse of the overlay's opening, before it leaves the page (style.css's closing transitions). */
const CLOSE_MS = 200;
/** A deleted message shrinking away. */
const LEAVE_MS = 320;

/** The entry of its session's inbox a message from the desk still waits in, if it does. @param {ConversationEntry} m */
const pendingOf = (m) => data.undelivered.find((u) => u.messageId === m.id);
/** Messages deleted from the desk, shrinking away: drawn as they were until they leave. @type {Set<string>} */
const leaving = new Set();
/**
 * Taken by its session: in no inbox of the latest state, which was read after the message was written
 * (one written since may be in an inbox that state could not list). Derived at each drawing, never kept.
 * @param {ConversationEntry} m
 */
const takenOf = (m) => !leaving.has(m.id) && !pendingOf(m) && m.at <= data.now;

/** A desk message's ticks: the second draws itself in, in the accent, once its session took it. @param {boolean} taken */
export function ticks(taken) {
  const label = taken ? TEXT.conversation.delivered : TEXT.conversation.waiting;
  const svg = svgEl("svg", { viewBox: "0 0 17 12", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", class: "i", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: "M1.5 6.5l3 3 6.2-7" }), svgEl("path", { class: "t2", d: "M7.2 8.2l1.3 1.3 6.2-7" }));
  return h("span", { class: `delivered${taken ? " taken" : ""}`, role: "img", "aria-label": label, title: label }, svg);
}

/** The message just copied (or not: `ok`), until when it says so. */
let copied = { id: "", until: 0, ok: true };
/**
 * The meta line of a message from the desk: who, "edited", when, `mark` and its ticks, and "Copied" (or
 * "Not copied") over them for a moment after a copy, said aloud once (sayAloud).
 * @param {ConversationEntry} m @param {string | null} who @param {string} mark
 */
export function sentMeta(m, who, mark) {
  const now = copied.id === m.id && Date.now() < copied.until;
  // Kept as it was while it fades out, so the text never changes under the fade.
  const ok = copied.id !== m.id || copied.ok;
  const said = ok ? TEXT.said.copied : TEXT.said.notCopied;
  return h(
    "div",
    { class: `msg-meta${now ? " copied" : ""}` },
    h("span", { class: "meta-main" }, who ? [who, " · "] : null, m.editedAt ? h("i", { class: "edited" }, `${TEXT.sent.edited} `) : null, hm(m.at), mark, ticks(takenOf(m))),
    h("span", { class: `meta-copied${ok ? "" : " failed"}`, "aria-hidden": "true" }, icon(ok ? "check" : "x"), said),
  );
}

/**
 * What a message from the desk takes besides its own attributes: its long press and right-click (or the
 * keys' menu key, Shift+F10, once it has the focus) open its menu. @param {ConversationEntry} m
 */
export function holdsMenu(m) {
  return { ...holdable(HOLD_MS, { feel: true }), tabindex: "0", "aria-haspopup": "menu", onhold: (/** @type {Event} */ e) => e.currentTarget instanceof HTMLElement && openMenu(m, e.currentTarget) };
}
/** Whether the message is the one lifted over the page: its bubble under the blur is hidden, at every drawing. @param {string} id */
export const liftedNow = (id) => focus?.m.id === id;

/**
 * A correction on its way into a session's message box, by the box's key: the message it corrects, and
 * why it is one when the desk made it so (an edit the session beat). Kept on this page only.
 * @type {Map<string, { original: string, why?: string }>}
 */
const corrections = new Map();
/** @param {string} key */
export const correctionOf = (key) => corrections.get(key);
/** @param {string} key */
export const dropCorrection = (key) => corrections.delete(key);
/** The box a correction of a message goes into: its session's message box, never a question's. @param {string} sid */
const messageKey = (sid) => `message-${sid}`;

/** What the menus put in a window, for a panel that redraws only when what it shows changed. @param {string} sid */
export function sentShows(sid) {
  return [
    data.undelivered.filter((u) => u.sessionId === sid),
    // An edit made on another device arrives with the conversation: its time says the text changed.
    (ui.conversations.get(sid) ?? []).filter((m) => m.via === "desk").map((m) => [m.id, m.editedAt, takenOf(m)]),
    copied.id && Date.now() < copied.until ? [copied.id, copied.ok] : "",
    corrections.get(messageKey(sid)) ?? null,
  ];
}

/**
 * The menu while it is open: the message, its bubble on the page and the lifted copy of it, where that copy
 * starts (`from`, the bubble's place) and sits (`top`), the way it goes (`taken` once a refusal said the
 * session has it, before the state does), and whether a pointer went down on it since it opened (`armed`).
 * @typedef {{ m: ConversationEntry, src: HTMLElement, lifted: HTMLElement, from: number, top: number, mode: "menu" | "edit" | "confirm", taken: boolean, busy: boolean, closing: boolean, armed: boolean, drawn: string }} Focus
 */
/** @type {Focus | null} */
let focus = null;
const overlay = () => dialog("msg-focus");
/** The overlay's own part of its window: the arrival bubble (arrivals.js) lives beside it when this window is on top. */
const layer = h("div", { class: "mf-layer" });
overlay().append(layer);
const menuOf = () => /** @type {HTMLElement | null} */ (layer.querySelector(".mf-menu"));
/** Every bubble of a message on the page: the panel and a question's earlier conversation can both show it. @param {string} id */
const bubblesOf = (id) => /** @type {HTMLElement[]} */ ([...document.querySelectorAll(`.msg.sent[data-key="${CSS.escape(id)}"]`)]);
/** The message as the page holds it now (an edit from another device arrives with the conversation). @param {Focus} f */
const currentOf = (f) => (ui.conversations.get(f.m.sessionId) ?? []).find((x) => x.id === f.m.id);

/** The message lifted over the blurred page at its place, with what can be done with it under it. @param {ConversationEntry} m @param {HTMLElement} src */
function openMenu(m, src) {
  if (focus) closeNow(focus);
  const d = overlay();
  // A field's keyboard would shrink the screen under the overlay: down first, then measured.
  if (document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  const lifted = /** @type {HTMLElement} */ (src.cloneNode(true));
  lifted.classList.remove("pressing");
  lifted.classList.add("mf-lifted");
  for (const name of ["data-key", "tabindex", "aria-haspopup"]) lifted.removeAttribute(name);
  lifted.setAttribute("aria-hidden", "true");
  const f = /** @type {Focus} */ ({ m, src, lifted, from: 0, top: 0, mode: "menu", taken: false, busy: false, closing: false, armed: false, drawn: "" });
  focus = f;
  d.className = "msg-focus";
  fill(layer, h("div", { class: "mf-veil", onclick: () => closeMenu() }), lifted, h("div", { class: "mf-menu", role: "menu", "aria-label": TEXT.sent.actions, onkeydown: menuKeys }));
  drawMenu(f);
  d.showModal();
  placeMenu(f);
  lifted.style.top = `${f.from}px`;
  for (const el of bubblesOf(m.id)) el.classList.add("mf-src");
  const open = () => {
    if (focus !== f || f.closing) return;
    d.classList.add("open");
    lifted.style.top = `${f.top}px`;
  };
  if (reducedMotion()) open();
  else requestAnimationFrame(open);
  resized.observe(d);
  /** @type {HTMLElement | null | undefined} */ (menuOf()?.querySelector("button:not(:disabled)"))?.focus({ preventScroll: true });
}

/**
 * Where the lifted copy and the menu sit, in the overlay (which follows the visible screen, a keyboard's
 * too): the copy at its bubble's place, under it the menu, or the copy slid up to make room for it.
 * @param {Focus} f
 */
function placeMenu(f) {
  const d = overlay();
  const menu = menuOf();
  if (!menu || !f.src.isConnected) return;
  const r = f.src.getBoundingClientRect();
  const at = d.getBoundingClientRect();
  const { w, tall: tallest } = sizeOf(f.src, r);
  const left = r.left + (r.width - w) / 2 - at.left;
  f.from = r.top + (r.height - tallest) / 2 - at.top;
  const gap = 10;
  const room = d.clientHeight - 16;
  const tall = Math.min(tallest, room - menu.offsetHeight - gap - 16);
  const shown = Math.max(tall, 48);
  f.lifted.style.left = `${left}px`;
  f.lifted.style.width = `${w}px`;
  f.lifted.style.maxHeight = tall < tallest ? `${shown}px` : "";
  f.top = f.from + tall + gap + menu.offsetHeight > room ? Math.max(16, room - menu.offsetHeight - tall - gap) : f.from;
  menu.style.top = `${f.top + shown + gap}px`;
  menu.style.left = `${Math.max(10, Math.min(left + w - menu.offsetWidth, d.clientWidth - menu.offsetWidth - 10))}px`;
  if (d.classList.contains("open")) f.lifted.style.top = `${f.top}px`;
}
/**
 * A bubble's own size: a pressed one is scaled about its centre (maybe still easing back), so its
 * computed size, unrounded as offsetWidth is not; else its rect as drawn. @param {HTMLElement} el @param {DOMRect} r
 */
function sizeOf(el, r) {
  const style = getComputedStyle(el);
  return style.transform === "none" ? { w: r.width, tall: r.height } : { w: parseFloat(style.width), tall: parseFloat(style.height) };
}
/** Editing: the lifted copy just above the bar, which rises from the bottom, and never under it. @param {Focus} f */
function placeAboveBar(f) {
  const d = overlay();
  const bar = /** @type {HTMLElement | null} */ (layer.querySelector(".mf-edit"));
  if (!bar) return;
  // The bar's height, not where it is on its way up.
  const room = d.clientHeight - bar.offsetHeight - 32;
  f.lifted.style.maxHeight = `${Math.max(room, 48)}px`;
  f.top = Math.max(16, Math.min(f.top, d.clientHeight - bar.offsetHeight - f.lifted.offsetHeight - 16));
  f.lifted.style.top = `${f.top}px`;
}
/** The visible screen changed under the overlay (a keyboard rose or went, the phone turned): what it shows follows. */
const resized = new ResizeObserver(() => {
  const f = focus;
  if (!f || f.closing) return;
  if (f.mode === "menu") placeMenu(f);
  else if (f.mode === "edit") placeAboveBar(f);
});

/** Up and down move between the menu's items, as a native menu's keys do. @param {Event} e */
function menuKeys(e) {
  if (!(e instanceof KeyboardEvent) || !(e.key === "ArrowDown" || e.key === "ArrowUp") || !(e.currentTarget instanceof Element)) return;
  e.preventDefault();
  const items = [...e.currentTarget.querySelectorAll("button:not(:disabled)")];
  const at = items.indexOf(/** @type {Element} */ (document.activeElement));
  const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
  if (next instanceof HTMLElement) next.focus();
}

/**
 * Where the message stands: still in its session's inbox (`u`), taken by its session, or neither yet (not
 * in the latest state's inboxes, written after that state was read: the next state tells).
 * @param {Focus} f @returns {{ u?: Undelivered, taken: boolean }}
 */
function entryOf(f) {
  if (f.taken) return { taken: true };
  const u = pendingOf(f.m);
  return u ? { u, taken: false } : { taken: takenOf(f.m) };
}
/** Why the message cannot change now, if it cannot. @param {Focus} f */
function fixedWhy(f) {
  const { u, taken } = entryOf(f);
  if (taken) return TEXT.sent.read;
  if (!u) return TEXT.sent.unsure;
  return u.editable ? null : TEXT.sent.fixed;
}

/** The menu's items for the message as it stands now: drawn again only when that changed. @param {Focus} f */
function drawMenu(f) {
  const menu = menuOf();
  const why = fixedWhy(f);
  const taken = why === TEXT.sent.read;
  const box = boxesOf(messageKey(f.m.sessionId)).length > 0;
  const drawn = `${why} ${box}`;
  if (!menu || drawn === f.drawn) return;
  f.drawn = drawn;
  const t = TEXT.sent;
  /** @param {import("./dom.js").IconName} name @param {string} label @param {(() => void) | null} act @param {string} [cls] @param {string} [whyId] */
  const item = (name, label, act, cls, whyId = "mf-why") => h("button", { type: "button", role: "menuitem", class: cls, disabled: !act, "aria-describedby": act ? null : whyId, onclick: act ? () => act() : null }, icon(name), h("span", {}, label));
  const had = menu.contains(document.activeElement);
  fill(
    menu,
    // Without its session's message box on the page (a question takes its place), a correction has nowhere to go.
    taken ? [item("reply", t.correct, box ? correct : null, undefined, "mf-why-c"), box ? null : h("div", { class: "mf-why", id: "mf-why-c" }, t.noBox)] : null,
    item("copy", t.copy, copyIt),
    why ? null : item("pencil", t.edit, startEdit),
    h("hr", {}),
    why ? [item("pencil", t.edit, null), item("trash", t.delete, null), h("div", { class: "mf-why", id: "mf-why" }, why)] : item("trash", t.delete, confirmDelete, "mf-danger"),
  );
  if (had) /** @type {HTMLElement | null} */ (menu.querySelector("button:not(:disabled)"))?.focus({ preventScroll: true });
  // The lifted copy's ticks follow the message's, as its bubble's do.
  f.lifted.querySelector(".delivered")?.classList.toggle("taken", taken);
}

/** At each drawing of the page: the open menu follows the message (its session took it, another device changed or deleted it). */
export function renderSentMenu() {
  const f = focus;
  if (!f || f.closing) return;
  const now = currentOf(f);
  // Deleted, or changed under the change being written: that one is unsent text, and a new one begins from what it says now.
  if (!now || (f.mode === "edit" && now.editedAt !== f.m.editedAt)) return closeMenu();
  if (now.text !== f.m.text) preview(f, now.text);
  f.m = now;
  if (f.mode === "menu") drawMenu(f);
}

/**
 * Closes the menu with the reverse of its opening: the message settles back at its place; then `after`
 * runs, once the page under it takes the focus again. Not while a change is on its way: its answer is
 * said in the overlay. @param {() => void} [after]
 */
function closeMenu(after) {
  const f = focus;
  if (!f || f.busy || f.closing) return;
  const done = () => {
    closeNow(f);
    after?.();
    if (f.mode === "edit") page.render(); // with its bar gone, what was written there may be unsent text
  };
  if (reducedMotion()) return done();
  f.closing = true;
  const d = overlay();
  d.classList.remove("open");
  d.classList.add("closing");
  if (f.src.isConnected) {
    const r = f.src.getBoundingClientRect();
    f.from = r.top + (r.height - sizeOf(f.src, r).tall) / 2 - d.getBoundingClientRect().top;
  }
  f.lifted.style.top = `${f.from}px`;
  setTimeout(done, CLOSE_MS);
}
/** @param {Focus} f */
function closeNow(f) {
  if (focus !== f) return;
  focus = null;
  resized.disconnect();
  const d = overlay();
  if (d.open) d.close();
  fill(layer); // never the whole window: the arrival bubble may be in it
  d.className = "msg-focus";
  for (const el of bubblesOf(f.m.id)) el.classList.remove("mf-src");
}
overlay().addEventListener("cancel", (e) => {
  e.preventDefault(); // Escape closes it with its own motion
  closeMenu();
});
// Closed from elsewhere (back to the board, or by the browser at an Escape it would not let wait), or with
// the window under it: its message shows again. An earlier closing's event arriving once it reopened is not.
for (const d of [overlay(), dialog("session")])
  d.addEventListener("close", () => {
    if (!focus || (d === overlay() && d.open)) return;
    closeNow(focus);
    page.render();
  });
// The lift of a long press ends with a click on whatever the overlay put under the finger: only a click
// that began on the overlay acts (or one from the keys, detail 0).
layer.addEventListener("pointerdown", () => focus && (focus.armed = true), true);
layer.addEventListener(
  "click",
  (e) => {
    if (!focus || focus.armed || !(e instanceof MouseEvent) || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);

/** Puts a correction of the message above its session's message box, `text` in the box before what it holds, and the focus there. @param {Focus} f @param {string} text @param {string} [why] */
function correctIn(f, text, why) {
  const key = messageKey(f.m.sessionId);
  corrections.set(key, why ? { original: f.m.text, why } : { original: f.m.text });
  if (text) putInBox(key, text);
  ui.panelTouchedAt = 0; // the developer's own action, not a scroll to wait out
  page.render();
  const box = boxesOf(key)[0];
  if (box && !box.readOnly) {
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
}

function correct() {
  const f = focus;
  if (!f) return;
  closeMenu(() => {
    // A change begun and left before its session took the message goes on here.
    const begun = textOf(changeOf(f.m));
    dropDraft(changeOf(f.m));
    correctIn(f, begun);
  });
}

function copyIt() {
  const f = focus;
  if (!f) return;
  const { id, text } = f.m;
  // Said once the overlay is gone: a modal window keeps what is under it from a screen reader.
  const closed = new Promise((r) => closeMenu(() => r(undefined)));
  /** @param {boolean} ok */
  const say = (ok) =>
    closed.then(() => {
      copied = { id, until: Date.now() + SAID_MS, ok };
      ui.panelTouchedAt = 0;
      page.render();
      sayAloud(ok ? TEXT.said.copied : TEXT.said.notCopied);
      setTimeout(() => page.render(), SAID_MS + 20);
    });
  // Called at the tap itself: a browser lets a page write the clipboard only then. Said in the message itself.
  copy(text, say);
}

/** Refused because the session took the message first: the only refusal that says so. @param {unknown} e */
const deliveredFirst = (e) => e instanceof DeskError && e.status === 409 && /** @type {{ delivered?: unknown }} */ (e.body).delivered === true;
/** Why a change was refused, as the overlay says it: held elsewhere (another device, a take under way) is a moment's wait. @param {unknown} e */
const refusal = (e) => (e instanceof DeskError && e.status === 409 ? TEXT.sent.busy : e instanceof Error ? e.message : String(e));
/** @param {string} questionId @param {"edit" | "delete"} what */
const route = (questionId, what) => `/api/questions/${encodeURIComponent(questionId)}/${what}`;
/**
 * A refusal or failure of a change: in the overlay while it is open for that message, else (closed from
 * elsewhere meanwhile) on the status line, never lost. @param {Focus} f @param {unknown} e
 */
function failed(f, e) {
  if (focus === f) editError(refusal(e));
  else report(refusal(e), e);
}
/** While a change is on its way: its button says so, and nothing closes the overlay under it. @param {Focus} f @param {boolean} on */
function setBusy(f, on) {
  f.busy = on;
  if (focus !== f) return;
  const edit = layer.querySelector(".mf-edit textarea");
  if (edit instanceof HTMLTextAreaElement) edit.readOnly = on;
  layer.querySelector(".mf-round, .mf-del")?.toggleAttribute("aria-busy", on);
  for (const b of layer.querySelectorAll(".mf-edit .mf-plain, .mf-cancel")) if (b instanceof HTMLButtonElement) b.disabled = on;
}

/** A change to a message as it was then: changed since (`editedAt`), an older one never replaces it. */
const changeKey = draftKind("edit", {
  open: (rest) => (focus?.mode === "edit" && changeOf(focus.m) === changeKey(rest)) || data.undelivered.some((u) => u.messageId !== undefined && changeRest(u.sessionId, u.messageId, u.editedAt) === rest) || absent(),
  about: (rest) => {
    const m = messageOf(rest);
    return m && TEXT.unsent.edit(firstLine(m.text));
  },
  went: (rest, { text }) => messageOf(rest)?.text === text,
});
/** @param {string} sid @param {string} id @param {string} [editedAt] */
const changeRest = (sid, id, editedAt = "") => `${sid}/${id}/${editedAt}`;
/** @param {ConversationEntry} m */
const changeOf = (m) => changeKey(changeRest(m.sessionId, m.id, m.editedAt));
/** The message a change was begun on, as it says now. @param {string} rest */
function messageOf(rest) {
  const [sid = "", id] = rest.split("/");
  return ui.conversations.get(sid)?.find((m) => m.id === id);
}
/** The message stays lifted; a bar rises from the bottom with its text to change, the lifted copy showing it as typed. */
function startEdit() {
  const f = focus;
  if (!f) return;
  f.m = currentOf(f) ?? f.m;
  f.mode = "edit";
  const d = overlay();
  const t = TEXT.sent;
  const box = h("textarea", {
    rows: 2,
    "aria-label": t.editTitle,
    oninput: () => preview(f, box.value),
    onkeydown: (e) => {
      // As the reply boxes: Enter sends with a mouse and keyboard, a new line under a finger; Ctrl or ⌘ with Enter always sends.
      const action = e instanceof KeyboardEvent ? enterAction(e) : null;
      if (!action) return;
      e.preventDefault();
      if (action === "send") save(f, box);
    },
  });
  bindDraft(box, changeOf(f.m), f.m.text);
  const bar = h(
    "form",
    { class: "mf-edit", onsubmit: (e) => (e.preventDefault(), save(f, box)) },
    h("div", { class: "mf-edit-head" }, h("span", {}, t.editTitle), h("button", { type: "button", class: "linkish faint mf-plain", title: t.cancel, "aria-label": t.cancel, onclick: () => (dropDraft(changeOf(f.m)), closeMenu()) }, icon("x"))),
    h("div", { class: "mf-edit-row" }, box, h("button", { type: "submit", class: "primary mf-round", title: t.save, "aria-label": t.save }, icon("check"))),
    sheetError(""),
  );
  layer.append(bar);
  const menu = menuOf();
  if (menu) menu.inert = true;
  d.classList.add("editing");
  box.focus({ preventScroll: true });
  box.setSelectionRange(box.value.length, box.value.length);
  if (box.value === f.m.text) placeAboveBar(f);
  else preview(f, box.value);
  resized.observe(bar);
}
/** @param {Focus} f @param {string} text */
function preview(f, text) {
  let md = f.lifted.querySelector(".md");
  if (!md) f.lifted.prepend((md = h("div", { class: "md" })));
  fill(md, mdBlocks(text.trim() ? text : " ", { breaks: true }));
  if (f.mode === "edit") placeAboveBar(f);
}
/** @param {string} text */
function editError(text) {
  const el = layer.querySelector(".sheet-error");
  if (el) el.textContent = text;
}
/** @param {Focus} f @param {HTMLTextAreaElement} box */
function save(f, box) {
  if (f.busy || focus !== f) return;
  const text = box.value;
  if (!text.trim() && !f.m.images?.length) return editError(TEXT.sent.empty);
  if (text === f.m.text) return closeMenu();
  const { u, taken } = entryOf(f);
  if (taken) return raced(f, text);
  if (!u?.editable) return editError(fixedWhy(f) ?? TEXT.sent.unsure);
  setBusy(f, true);
  editError("");
  postJson(route(u.questionId, "edit"), { text })
    .then(() => {
      draftWent(changeOf(f.m), text);
      const list = ui.conversations.get(f.m.sessionId);
      if (list) ui.conversations.set(f.m.sessionId, list.map((x) => (x.id === f.m.id ? { ...x, text, editedAt: new Date().toISOString() } : x)));
      closeNow(f);
      ui.panelTouchedAt = 0;
      page.render(); // drawn with its new text first: the flash is on the bubble as it now reads
      for (const el of bubblesOf(f.m.id)) flash(el);
      run(refresh());
    })
    .catch((/** @type {unknown} */ e) => (deliveredFirst(e) ? raced(f, text) : failed(f, e)))
    .finally(() => setBusy(f, false));
}
/**
 * The session took the message before the change: what was typed goes to its message box, as a
 * correction; with no such box on the page, it stays in the bar, which says where to send it from.
 * @param {Focus} f @param {string} text
 */
function raced(f, text) {
  f.taken = true;
  run(refresh());
  const box = boxesOf(messageKey(f.m.sessionId)).length > 0;
  if (!box && focus === f) return editError(TEXT.sent.racedNoBox);
  closeNow(f);
  draftWent(changeOf(f.m), text);
  correctIn(f, text, TEXT.sent.raced);
  if (!box) inform(TEXT.sent.racedAway); // closed from elsewhere meanwhile: kept as its session's draft
}
/** The bubble just changed, once. @param {HTMLElement} el */
function flash(el) {
  if (reducedMotion()) return;
  el.animate(
    [{ boxShadow: "0 0 0 0 transparent" }, { boxShadow: "0 0 0 3px color-mix(in srgb, var(--accent) 40%, transparent)", offset: 0.3 }, { boxShadow: "0 0 0 0 transparent" }],
    { duration: 1000, easing: "cubic-bezier(.2, .8, .2, 1)" },
  );
}

/** A sheet slides up in the same blur, to confirm the message goes. */
function confirmDelete() {
  const f = focus;
  if (!f) return;
  f.mode = "confirm";
  const d = overlay();
  const t = TEXT.sent;
  layer.append(
    h(
      "div",
      { class: "mf-sheet", role: "group", "aria-label": t.deleteConfirm },
      h("div", { class: "mf-card" }, h("p", {}, t.deleteWhy), h("button", { type: "button", class: "mf-del", onclick: () => remove(f) }, t.deleteConfirm), sheetError("")),
      h("button", { type: "button", class: "mf-cancel", onclick: () => closeMenu() }, t.cancel),
    ),
  );
  const menu = menuOf();
  if (menu) menu.inert = true;
  d.classList.add("confirming");
  /** @type {HTMLElement | null} */ (layer.querySelector(".mf-cancel"))?.focus({ preventScroll: true });
}
/** @param {Focus} f */
function remove(f) {
  if (f.busy || focus !== f) return;
  const { u, taken } = entryOf(f);
  if (!u && !taken) return editError(TEXT.sent.unsure);
  if (!u?.editable) return backToMenu(f); // the menu says why it cannot go
  setBusy(f, true);
  editError("");
  postJson(route(u.questionId, "delete"))
    .then(() => {
      closeNow(f);
      leave(f);
      run(refresh());
    })
    .catch((/** @type {unknown} */ e) => {
      if (!deliveredFirst(e)) return failed(f, e);
      f.taken = true;
      run(refresh());
      if (focus === f) backToMenu(f);
    })
    .finally(() => setBusy(f, false));
}
/** The sheet goes, and the menu says what is left to do (the session took it first). @param {Focus} f */
function backToMenu(f) {
  f.mode = "menu";
  overlay().classList.remove("confirming");
  layer.querySelector(".mf-sheet")?.remove();
  const menu = menuOf();
  if (!menu) return;
  menu.inert = false;
  drawMenu(f);
  /** @type {HTMLElement | null} */ (menu.querySelector("button:not(:disabled)"))?.focus({ preventScroll: true });
}
/** The deleted bubble shrinks and fades, drawn as it was meanwhile, then leaves the conversation. @param {Focus} f */
function leave(f) {
  const { id, sessionId } = f.m;
  leaving.add(id);
  const done = () => {
    leaving.delete(id);
    const list = ui.conversations.get(sessionId);
    if (list) ui.conversations.set(sessionId, list.filter((x) => x.id !== id));
    page.render();
  };
  const el = f.src;
  if (reducedMotion() || !el.isConnected || !el.parentElement) return done();
  const gap = parseFloat(getComputedStyle(el.parentElement).rowGap) || 0;
  const animation = el.animate(
    [
      { opacity: 1, transform: "none", height: `${el.getBoundingClientRect().height}px`, overflow: "hidden" },
      { opacity: 0, transform: "scale(.85)", height: "0px", paddingTop: "0px", paddingBottom: "0px", marginTop: `${-gap}px`, overflow: "hidden" },
    ],
    { duration: LEAVE_MS, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "forwards" },
  );
  // A redraw that cancels it ends it as well: the bubble leaves either way.
  animation.finished.then(done, done);
}
