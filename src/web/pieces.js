// @ts-check
// Small pieces shared by every part of the page: marks, links to sessions, toasts, switches and menus.
import { byId, h, icon, windowHead } from "./dom.js";
import { logError } from "./errors.js";
import { LOCAL_ORIGIN } from "./input-rules.js";
import { grow } from "./motion.js";
import { TEXT } from "./text.js";
import { ago, clockAt, color, heat, providerMark } from "./format.js";
import { CONTEXT_WARN, ID, isLive, label, ON_THIS_MACHINE, projectColor, sessionName } from "./state.js";
import { suggestionOf } from "./suggest.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Metrics} Metrics */
/** @typedef {import("../core/protocol.ts").PlanWindow} PlanWindow */
/** @typedef {import("./dom.js").Child} Child */
/** @typedef {import("./state.js").DotState} DotState */

/** How to bring a session's terminal to the front, per terminal program (TERM_PROGRAM). */
const SESSION_LINKS = /** @type {Record<string, (id: string) => string>} */ ({
  vscode: (id) => `vscode://agent-desk.agent-desk/focus?session=${encodeURIComponent(id)}`,
});

/** @param {DotState} st */
export const dot = (st) => h("span", { class: `dot st-${st}`, title: TEXT.state[st] });
/** What a question is, as its badge names it: a failing check's item says so. @param {import("../core/protocol.ts").Question} q @returns {keyof typeof TEXT.kinds} */
export const kindOf = (q) => (q.checkFailing ? "check" : q.kind);
/** @param {keyof typeof TEXT.kinds} kind */
export const badge = (kind) => h("span", { class: `badge k-${kind}` }, TEXT.kinds[kind]);
/** @param {string} iso */
export const beacon = (iso) => h("span", { class: `beacon${heat(iso)}`, "aria-hidden": "true" });
/** @param {string} c */
export function tagIcon(c) {
  const i = icon("tag", "tag");
  i.style.setProperty("--g", c);
  return i;
}
/** A project's tag and name, both in the project's colour. @param {string} name @param {string} [cls] */
export function projectMark(name, cls = "pname") {
  const c = projectColor(name);
  const n = h("span", { class: cls }, name);
  n.style.setProperty("--g", c);
  return [tagIcon(c), n];
}
/** @param {Session | undefined} s @param {string} [name] */
export function where(s, name) {
  if (!s) return h("span", { class: "where" }, "?");
  const mark = h("span", { class: "prov", title: s.provider }, providerMark(s.provider));
  mark.style.setProperty("--p", color(s.provider));
  return h("span", { class: "where" }, projectMark(s.project.name), h("span", { class: "sep" }, "›"), mark, h("span", { class: "wname" }, name ?? sessionName(s)));
}
/** @param {number} v */
export function bar(v) {
  const fill = h("i", {});
  fill.style.width = `${Math.min(100, Math.max(0, v))}%`;
  return h("span", { class: `mini${v >= CONTEXT_WARN ? " warn" : ""}` }, fill);
}
/** A plan window: how full it is, and when it resets. @param {PlanWindow} w @param {string} cls */
export const planGauge = (w, cls) =>
  h("span", { class: cls, title: TEXT.plan(w.label, w.percent, w.resetsAt ? ago(new Date().toISOString(), w.resetsAt) : "") }, bar(w.percent), TEXT.planChip(w.label, w.percent, w.resetsAt ? clockAt(w.resetsAt) : ""));
/** @param {string} msg */
export function toast(msg) {
  setTimeout(heldToast(msg), 3400);
}
/** A toast that stays until the function it returns is called. @param {string} msg @returns {() => void} */
export function heldToast(msg) {
  const box = byId("toasts");
  const t = h("div", { class: "toast" }, msg);
  // A toast on screen stays at the edge it came in from, even when a window closes or the keyboard drops under it.
  if (!box.childElementCount) {
    const head = [...document.querySelectorAll("dialog[open]")].map(windowHead).filter(Boolean).at(-1);
    box.style.setProperty("--dialog-head", `${head ? Math.round(head.getBoundingClientRect().bottom) : 0}px`);
    box.dataset.edge = document.querySelector("dialog[open]") || document.documentElement.hasAttribute("data-keyboard") ? "top" : "bottom";
  }
  box.append(t);
  // Re-shown each time so it sits above any open dialog in the browser's top layer.
  if (box.matches(":popover-open")) box.hidePopover();
  box.showPopover();
  grow(t); // the toasts above it slide up instead of jumping
  return () => {
    if (t.classList.contains("leaving")) return;
    t.classList.add("leaving");
    setTimeout(() => {
      t.remove();
      if (!box.childElementCount && box.matches(":popover-open")) box.hidePopover();
    }, 200);
  };
}
/** A toast saying something failed, kept in the desk's error log too (errors.js), with what caused it. @param {string} msg @param {unknown} [cause] */
export function toastError(msg, cause) {
  toast(msg);
  logError(msg, cause);
}
/**
 * Copies `text`; copied, `done` says so, by default in a toast; not copied, `failed` says so, by default in
 * a toast, and the error log keeps why either way. @param {string} text @param {() => void} [done] @param {() => void} [failed]
 */
export function copy(text, done, failed) {
  const lines = text.split("\n");
  const shown = (lines[0] ?? "").length > 80 || lines.length > 1 ? `${(lines[0] ?? "").slice(0, 79)}…` : text;
  navigator.clipboard.writeText(text).then(
    () => (done ? done() : toast(TEXT.copied(shown))),
    (/** @type {Error} */ e) => {
      if (!failed) return toastError(e.message, e);
      failed();
      logError(e.message, e);
    },
  );
}
/**
 * What a click on a command or path does: copies it, unless the click ended a text selection, which
 * it leaves alone. @param {string} text @returns {boolean} whether it copied
 */
export function copyClicked(text) {
  if (!document.getSelection()?.isCollapsed) return false;
  copy(text);
  return true;
}
// A command or path in session text is copied with a click, before the card around it opens.
document.addEventListener("click", (e) => {
  const code = e.target instanceof Element ? e.target.closest("[data-copy]") : null;
  if (code && copyClicked(code.textContent ?? "")) e.stopPropagation();
}, true);
/**
 * A link to a local preview. From another device localhost is that device, so the preview is only
 * named there, as running on the computer. @param {string} url @param {Child} content @param {string} [cls]
 */
export function localLink(url, content, cls) {
  if (ON_THIS_MACHINE || !LOCAL_ORIGIN.test(url)) return h("a", { class: cls, href: url, target: "_blank", rel: "noopener noreferrer" }, content);
  return h("span", { class: "faint", title: url }, TEXT.onComputer(shortUrl(url)));
}
/** A local preview's address as the developer reads it: no scheme, no last slash. @param {string} url */
export const shortUrl = (url) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** The link that brings a session's terminal to the front, or why there is none. @param {Session | undefined} s */
export function sessionLink(s) {
  if (!ON_THIS_MACHINE) return { href: null, why: TEXT.remoteNoLink };
  if (!s || !ID.test(s.id)) return { href: null, why: TEXT.noTerminal };
  if (!s.terminal) return { href: null, why: TEXT.noTerminal };
  const build = SESSION_LINKS[s.terminal];
  return build ? { href: build(s.id), why: TEXT.goToTitle(label(s)) } : { href: null, why: TEXT.noLink(s.terminal) };
}
/** @param {Session | undefined} s @param {string} cls @param {Child[]} content */
export function goLink(s, cls, ...content) {
  if (!ON_THIS_MACHINE) return null; // its terminal is on the computer, not on this device
  const { href, why } = sessionLink(s);
  if (!href) return h("button", { class: cls, disabled: true, title: why }, ...content);
  return h("a", { class: cls, href, title: why, onclick: (e) => e.stopPropagation() }, ...content);
}

/**
 * A window's head, the same in every window (style.css lays it out by its parts): where it comes from
 * and its title, then its actions and Close. Opened, the window focuses its title rather than its first
 * button: a tap shows no ring on a button nothing touched, and a keyboard starts from the top.
 * @param {HTMLDialogElement} d @param {Child} meta @param {Child} title @param {Child[]} actions
 */
export function dialogHead(d, meta, title, ...actions) {
  return h(
    "div",
    { class: "dhead" },
    h("div", {}, h("div", { class: "meta" }, meta), h("h3", { tabindex: "-1", autofocus: true }, title)),
    h("span", { class: "spacer" }),
    ...actions,
    h("button", { class: "icon-btn", "aria-label": TEXT.close, onclick: () => d.close() }, icon("x")),
  );
}

/**
 * The one shape of "nothing here" in every column: an optional mark, one line, and at most one way on.
 * @param {string} key @param {string} text @param {{ mark?: Child, action?: Child }} [more]
 */
export function emptyState(key, text, { mark, action } = {}) {
  return h("div", { class: "empty", role: "status", "data-key": key }, mark ?? null, h("p", {}, text), action ?? null);
}

/**
 * The command a session's state calls for now (suggest.js), copied with a click, on its card and in
 * its panel alike; null when it calls for none. The panel names only the command, its chips around say why.
 * @param {Session} s @param {Metrics | undefined} m @param {{ bare?: boolean }} [how]
 */
export function suggestionChip(s, m, { bare = false } = {}) {
  const suggestion = suggestionOf(m, isLive(s));
  if (!m || !suggestion) return null;
  const { command, reason } = suggestion;
  return h("button", { class: "chip warn", title: TEXT.suggest[reason](m), onclick: (/** @type {Event} */ e) => (e.stopPropagation(), copy(command)) }, icon("copy"), bare ? command : TEXT.suggestChip(suggestion, m));
}

/** The menus' switches, made once and updated in place: a change keeps the focus on its box. @type {Map<string, { label: HTMLLabelElement, box: HTMLInputElement, hint: HTMLElement }>} */
const switches = new Map();
/**
 * @param {string} key @param {string} text @param {(box: HTMLInputElement) => void} change
 * @param {{ checked: boolean, disabled: boolean, hint: string, off: boolean }} state
 */
export function switchRow(key, text, change, { checked, disabled, hint, off }) {
  let row = switches.get(key);
  if (!row) {
    const box = /** @type {HTMLInputElement} */ (h("input", { type: "checkbox" }));
    box.addEventListener("change", () => change(box));
    const small = h("small", {});
    row = { label: h("label", {}, box, h("span", {}, text), small), box, hint: small };
    switches.set(key, row);
  }
  row.box.checked = checked;
  row.box.disabled = disabled;
  row.hint.textContent = hint;
  row.label.className = off ? "off" : "";
  return row.label;
}

/**
 * A header button that opens its menu; a click anywhere else or Escape closes it. The path is read
 * as dispatched. @param {string} buttonId @param {string} menuId @param {() => void} fill
 */
export function headerMenu(buttonId, menuId, fill) {
  const menu = byId(menuId);
  const button = byId(buttonId);
  button.setAttribute("aria-controls", menuId);
  /** @param {boolean} open */
  const show = (open) => {
    if (open) fill();
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  show(false);
  button.onclick = () => show(menu.hidden);
  document.addEventListener("click", (e) => {
    if (!menu.hidden && menu.parentElement && !e.composedPath().includes(menu.parentElement)) show(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || menu.hidden) return;
    e.preventDefault();
    const inside = menu.contains(document.activeElement);
    show(false);
    if (inside) button.focus();
  });
}
