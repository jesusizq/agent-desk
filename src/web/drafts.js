// @ts-check
// What the developer writes and has not sent: its one owner on the page. Every field is bound to a draft by its key:
// typing in it writes the draft, and a write from anywhere shows in every field of it. Nothing moves or drops a draft
// but the developer (or the unlock's end): one whose box cannot show now is listed as unsent text (unsent.js), and back
// in its box once that can. How it is kept on the device, and between tabs, is the store's (draft-store.js).
import { deviceStorage, DRAFTS_KEY, keepsDevice, onKeepsAgain } from "./device.js";
import { boxesOf, onKept } from "./dom.js";
import { TEXT } from "./text.js";
import { draftStore } from "./draft-store.js";
import { fitBox } from "./layout.js";
import { report } from "./pieces.js";

/** @typedef {import("./draft-store.js").Draft} Draft */
/** @typedef {import("./draft-store.js").Sending} Sending */
/**
 * What a kind of draft knows of its own, each asked with the rest of the key: whether its box can show (`undefined`,
 * the desk does not say now), what it is for, and whether what it says went already, so nothing of it is unsent.
 * @typedef {{ open: (rest: string, draft: Draft) => boolean | undefined, about: (rest: string, draft: Draft) => string | undefined, went?: (rest: string, draft: Draft) => boolean }} Kind
 */

/** @type {Map<string, Kind>} */
const kinds = new Map();
/** Adds a kind of draft; returns the key of each of its drafts. @param {string} name @param {Kind} kind */
export function draftKind(name, kind) {
  kinds.set(name, kind);
  return (/** @type {string} */ rest) => `${name}-${rest}`;
}
/** What its kind says of a draft. @param {string} key @param {Draft} draft */
function standing(key, draft) {
  const at = key.indexOf("-");
  const kind = kinds.get(key.slice(0, at));
  const rest = key.slice(at + 1);
  return { open: kind?.open(rest, draft), about: kind?.about(rest, draft) ?? draft.about, went: kind?.went?.(rest, draft) === true };
}

/** @type {string[]} */
const dropped = [];
const store = draftStore({
  storage: deviceStorage,
  name: DRAFTS_KEY,
  tab: crypto.randomUUID().slice(0, 6),
  now: Date.now,
  standing,
  changed: (key) => boxesOf(key).forEach(show),
  refused: (error) => report(TEXT.draftsUnkept(/** @type {Error} */ (error).message), error),
  locked: () => !keepsDevice(),
  unreadable(what) {
    dropped.push(what); // the status line shows the last report only
    report(TEXT.pageError(`saved drafts unreadable, dropped: ${dropped.join(", ")}`));
  },
});
addEventListener("storage", (e) => e instanceof StorageEvent && store.hear(e.key, e.newValue));
onKeepsAgain(store.keepAgain);

// ---------- Its boxes ----------

/** What each bound field shows while its draft holds nothing. @type {WeakMap<Element, { key: string, opens: string }>} */
const bound = new WeakMap();
/** @typedef {HTMLInputElement | HTMLTextAreaElement} Field */
/** Binds a field to the draft `key`; `opens`, the text it opens on, which written as it was is no draft. @param {Field} field @param {string} key @param {string} [opens] */
export function bindDraft(field, key, opens = "") {
  field.setAttribute("data-draft", key);
  /** @param {Field} el */
  const bind = (el) => {
    bound.set(el, { key, opens });
    show(el);
  };
  bind(field);
  onKept(field, bind);
}
/** Written only where it differs: setting a value resets the keyboard, and takes the caret to the end. @param {Field} el */
function show(el) {
  const at = bound.get(el);
  const text = at && (store.get(at.key)?.text ?? at.opens);
  if (text === undefined || el.value === text) return;
  el.value = text;
  if (el instanceof HTMLTextAreaElement && el.style.height) fitBox(el);
}
// Before the field's own handlers: they read what was typed from its draft.
document.addEventListener(
  "input",
  (e) => {
    const at = e.target instanceof Element ? bound.get(e.target) : undefined;
    if (at) writeDraft(at.key, /** @type {Field} */ (e.target).value, at.opens, true);
  },
  true,
);
// What is typed is kept on the device once a second, and before whatever may send it or leave its box (a tap, a click,
// Enter, the focus going) or end the page; a write per key costs each key a read and a write of the whole draft.
for (const type of ["pointerdown", "focusout"]) document.addEventListener(type, keepTyped, true);
document.addEventListener("keydown", (e) => e.key === "Enter" && keepTyped(), true);
addEventListener("pagehide", keepTyped);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && keepTyped());

// ---------- Reading and writing ----------

/** @param {string} key */
export const draftOf = (key) => store.get(key);
/** @param {string} key */
export const textOf = (key) => draftOf(key)?.text ?? "";
/** @param {string} key */
export const imagesOf = (key) => draftOf(key)?.images ?? [];
/** Every draft of a kind in its box, by the rest of its key. @param {string} kind @returns {[string, Draft][]} */
export const draftsOf = (kind) => store.all().filter(([key, draft]) => key.startsWith(`${kind}-`) && !draft.aside).map(([key, draft]) => [key.slice(kind.length + 1), draft]);

/** The developer sent, saved, cancelled or discarded it: the draft in its box, or the unsent text `write` (unsentDrafts). @param {string} key @param {string} [write] */
export const dropDraft = (key, write) => store.drop(key, write);
/** How long what is typed may be kept on the page only. */
const TYPED_KEPT_MS = 1000;
/** The draft typed and not kept on the device yet, and when it will be. */
const typing = { key: /** @type {string | undefined} */ (undefined), timer: 0 };
/** Keeps on the device, now, the draft typed since it last was. */
export function keepTyped() {
  if (typing.key === undefined) return;
  clearTimeout(typing.timer);
  const key = typing.key;
  typing.key = undefined;
  store.flush(key);
}
/**
 * Writes a draft's text; `opens` (bindDraft) with no image is none. `typed`, the developer typed it: kept on the device
 * within TYPED_KEPT_MS, at once if another draft is typed in.
 * @param {string} key @param {string} text @param {string} [opens] @param {boolean} [typed]
 */
export function writeDraft(key, text, opens = "", typed = false) {
  if (text === opens && !imagesOf(key).length) return dropDraft(key);
  store.write(key, { text }, typed);
  if (!typed || typing.key === key) return;
  keepTyped();
  typing.key = key;
  typing.timer = setTimeout(keepTyped, TYPED_KEPT_MS);
}
/** @param {string} key @param {string[]} images */
export function writeImages(key, images) {
  if (!images.length && !textOf(key)) dropDraft(key);
  else store.write(key, { images });
}
/** Keeps a message on its way, or not sent. @param {string} key @param {string} text @param {string[]} images @param {Sending} send */
export const keepSend = (key, text, images, send) => store.write(key, { text, images, send });
/** The developer puts a text in a box, with its images: before what it holds. @param {string} key @param {string} text @param {string[]} [images] */
export function putInBox(key, text, images = []) {
  store.write(key, { text: [text, textOf(key)].filter(Boolean).join("\n"), images: [...images, ...imagesOf(key)] });
}
/** What was sent or saved goes from its draft; what was written since stays. @param {string} key @param {string} text @param {string[]} [images] */
export function draftWent(key, text, images = []) {
  const now = textOf(key);
  if (images.length) writeImages(key, imagesOf(key).filter((id) => !images.includes(id)));
  if (now === text || (text && now.startsWith(text))) writeDraft(key, now.slice(text.length).trimStart());
}
/** The drafts with no box to show them now, and whether the developer is to be told of one: what is typed first reaches the device, where `told` is marked. */
export const unsentDrafts = () => (keepTyped(), store.unsent());
