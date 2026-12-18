// @ts-check
// Small pieces shared by every part of the page: marks, links to sessions, what the page says of what it did, switches and menus.
import { color } from "./color-rules.js";
import { byId, followHost, h, icon, inSight, topDialog } from "./dom.js";
import { logError } from "./errors.js";
import { LOCAL_ORIGIN } from "./input-rules.js";
import { markCuts } from "./layout.js";
import { grow, reducedMotion } from "./motion.js";
import { TEXT } from "./text.js";
import { ago, clockAt, providerMark } from "./format.js";
import { CONTEXT_WARN, ID, label, ON_THIS_MACHINE, page, projectColor, sessionName, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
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
/** The word for what the developer has not seen yet, after a dot: it waits on them, so it wears the accent. @param {string} [what] its tooltip */
export const newMark = (what) => h("span", { class: "new-mark", title: what }, TEXT.newLabel);
/** A section's name and its count, the dot between them read but not drawn (style.css .head-n). @param {string} name @param {number} n */
export const headCount = (name, n) => [name, h("span", { class: "head-n" }, h("span", { class: "sr-only" }, " · "), String(n))];
/** A project's name beside a small square of its colour. @param {string} name @param {string} [cls] */
export function projectMark(name, cls = "pname") {
  const square = h("span", { class: "tag", "aria-hidden": "true" });
  square.style.setProperty("--g", projectColor(name));
  return [square, h("span", { class: cls }, name)];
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
// ---------- What the page says of what it did: in the element that caused it, or on the status line ----------

/** How long a confirmation shows in its element, and a note under it. */
export const SAID_MS = 1600;
const NOTE_MS = 8000;
/** Marks put in an element by `sayIn` and `noteAfter`: a redraw leaves them alone (dom.js), and their text is not the element's. */
const SAID = ".said, .said-note";

/** What an element shows as its own text, without what the page said in it for a moment. @param {Element} el */
export function ownText(el) {
  if (!el.querySelector(SAID)) return el.textContent ?? "";
  const copy = /** @type {Element} */ (el.cloneNode(true));
  for (const said of copy.querySelectorAll(SAID)) said.remove();
  return copy.textContent ?? "";
}

let aloudFrame = 0;
let aloudClear = 0;
/**
 * Says `text` to a screen reader, politely, through the page's one live region (index.html), which lives in
 * the window on top: a modal window keeps everything outside it from a screen reader. A node born with
 * role=status is not read reliably; one region written to is. @param {string} text
 */
export function sayAloud(text) {
  // A window rebuilt whole while it held the region took it with it: made again, never lost.
  const region = document.getElementById("said-aloud") ?? h("div", { id: "said-aloud", class: "sr-only", "aria-live": "polite", "data-visitor": "" });
  const host = topDialog() ?? document.body;
  if (region.parentElement !== host) host.append(region);
  region.textContent = "";
  cancelAnimationFrame(aloudFrame);
  clearTimeout(aloudClear);
  // Written a frame after it was emptied, so the same text twice is read twice; emptied later, so it is not read again on a later visit.
  aloudFrame = requestAnimationFrame(() => {
    region.textContent = text;
    // Timed from the writing: a hidden tab runs no frame until it is shown again, but runs its timers.
    aloudClear = setTimeout(() => (region.textContent = ""), NOTE_MS);
  });
}

/**
 * Confirms in `host` what it just did ("Copied ✓"): a mark over a button, in the corner of anything else,
 * that comes in, stays a moment and goes; another one replaces it. @param {Element} host @param {string} text
 */
export function sayIn(host, text) {
  // A block now asking something else (a command shown whole to confirm) takes no late mark from an earlier click.
  if (host.closest("[data-no-said]")) return;
  host.querySelector(":scope > .said")?.remove();
  const over = host instanceof HTMLButtonElement || host.classList.contains("chip");
  const mark = h("span", { class: `said${over ? " over" : ""}`, "data-visitor": "" }, icon("check"), text);
  host.append(mark);
  if (!over && !reducedMotion()) host.animate([{ boxShadow: "0 0 0 0 transparent" }, { boxShadow: "0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent)", offset: 0.3 }, { boxShadow: "0 0 0 0 transparent" }], { duration: 700, easing: "ease-out" });
  setTimeout(() => {
    mark.classList.add("leaving");
    setTimeout(() => mark.remove(), 220);
  }, SAID_MS);
  // Last: what is seen is whole and goes in time, whatever becomes of reading it out.
  sayAloud(text);
}

/**
 * Says under `host` what came of it: a failure (`bad`, read out at once) or what was left out. It opens
 * from no height, stays NOTE_MS or, with `ms` 0, until the function returned is called, and a tap takes it
 * away; another one under the same host replaces it. @param {Element} host @param {string} text
 * @param {{ bad?: boolean, ms?: number }} [how] @returns {() => void} takes it away
 */
export function noteAfter(host, text, { bad = true, ms = NOTE_MS } = {}) {
  const next = host.nextElementSibling;
  if (next?.matches(".said-note")) next.remove();
  const note = h("div", { class: `said-note${bad ? " bad" : ""}`, role: bad ? "alert" : null, "data-visitor": "" }, h("span", {}, text));
  const gone = () => {
    if (!note.isConnected || note.classList.contains("leaving")) return;
    note.classList.add("leaving");
    setTimeout(() => note.remove(), 220);
  };
  note.addEventListener("click", gone);
  host.after(note);
  followHost(note, host);
  grow(note);
  if (bad && !reducedMotion()) host.animate([{ translate: "0" }, { translate: "-3px" }, { translate: "3px" }, { translate: "-2px" }, { translate: "0" }], { duration: 320, easing: "ease-out" });
  if (ms > 0) setTimeout(gone, ms);
  if (!bad) sayAloud(text);
  return gone;
}

/** The composer of the reply box `el` is part of (answer.js): its images, text and buttons as one piece. @param {Element} el */
export const composerOf = (el) => el.closest(".answer")?.querySelector(":scope > .compose") ?? null;
/**
 * Says `text` under `at` while the developer can see it there, else on the status line: a failure (`bad`)
 * goes to the error log too, with its `cause`. @param {Element | null | undefined} at @param {string} text
 * @param {{ bad?: boolean, cause?: unknown, ms?: number }} [how] @returns {() => void} takes it away
 */
export function sayAt(at, text, { bad = true, cause, ms } = {}) {
  // A modal window hides what is under it without marking it [inert]: there `at` is laid out, yet unseen.
  const top = topDialog();
  if (!at || !inSight(at) || (top && !top.contains(at))) return tell(text, bad, cause);
  if (bad) logError(text, cause);
  return noteAfter(at, text, { bad, ...(ms === undefined ? {} : { ms }) });
}
/**
 * Says `text` under the reply box `from` is part of (its composer), or on the status line when that box is
 * out of sight (sayAt). @param {EventTarget | null | undefined} from @param {string} text
 * @param {{ bad?: boolean, cause?: unknown, ms?: number }} [how] @returns {() => void} takes it away
 */
export const sayUnderBox = (from, text, { bad = false, ...how } = {}) => sayAt(from instanceof Element ? composerOf(from) : null, text, { bad, ...how });

/** Why the last try of a sheet or an editor failed, in it above its buttons: read out as it is written. @param {string} text */
export const sheetError = (text) => h("p", { class: "sheet-error", role: "alert", "data-key": "sheet-error" }, text);

/**
 * `count`: how many times it was said and not taken back; `under`: what it replaced, shown again once this is taken
 * back if that still stands. Only one deep, so failures in a row keep nothing more. @typedef {{ text: string, count: number, under: Said | null }} Said
 */
/**
 * What the status line says besides the connection, with no element behind it: the last failure, and the
 * last notice on a line of its own, so a notice (one a review page sent among them) never hides a failure.
 * @type {{ failure: Said | null, notice: Said | null }}
 */
const said = { failure: null, notice: null };
let drawing = false;
/** Redrawn once the modules are wired, and once for a burst: a failure while drawing must not draw again and again. */
function redrawSoon() {
  if (drawing) return;
  drawing = true;
  setTimeout(() => {
    drawing = false;
    page.render();
  });
}
/**
 * A failure no element of the page stands for (a background fetch, a page error): said on the status line
 * until dismissed, and kept in the desk's error log (errors.js) with what caused it.
 * @param {string} msg @param {unknown} [cause] @returns {() => void} takes it away, once it is no longer so
 */
export function report(msg, cause) {
  return tell(msg, true, cause);
}
/**
 * Something to know that no element on the page stands for, said on the status line until dismissed; not an
 * error, never logged. @param {string} msg @returns {() => void} takes it away
 */
export const inform = (msg) => tell(msg, false);
/** @param {string} text @param {boolean} bad @param {unknown} [cause] @returns {() => void} takes it away (untell) */
function tell(text, bad, cause) {
  if (bad) logError(text, cause);
  const slot = bad ? "failure" : "notice";
  const now = said[slot];
  // The same again is counted in place, not drawn again: a failure each drawing meets must not loop through the drawing.
  if (now?.text === text) {
    now.count++;
    showCount(slot, now);
    return untell(slot, now);
  }
  if (now) now.under = null;
  const entry = { text, count: 1, under: now };
  said[slot] = entry;
  redrawSoon();
  return untell(slot, entry);
}
/**
 * Takes away, once, what was said in `slot` as `entry`: one of its count when it was said again since; under
 * something else said since, it only does not come back (Said). @param {"failure" | "notice"} slot @param {Said} entry
 */
function untell(slot, entry) {
  let taken = false;
  return () => {
    if (taken) return;
    taken = true;
    entry.count--;
    if (said[slot] !== entry) return;
    if (entry.count > 0) return showCount(slot, entry);
    said[slot] = entry.under?.count ? entry.under : null;
    redrawSoon(); // not at once: what was said may stop being so while drawing
  };
}
/** Writes `entry`'s count on the status lines that show it. @param {"failure" | "notice"} slot @param {Said} entry */
function showCount(slot, entry) {
  for (const n of document.querySelectorAll(`.status-line[data-key="${slotKey(slot)}"] .status-count`)) n.textContent = countText(entry);
}
/** @param {"failure" | "notice"} slot */
const slotKey = (slot) => (slot === "failure" ? "said" : "said-notice");
/** @param {Said} s */
const countText = (s) => (s.count > 1 ? ` ${TEXT.status.times(s.count)}` : "");
/** What the status line says, for what decides whether it is drawn again. */
export const saidNow = () => [said.failure, said.notice];
/**
 * The status line's own part: the failure, then the notice, each with a count when it repeated and the way to
 * dismiss it, which leaves the focus on the window's title (or the status line's place) when it held it. @param {string} cls
 */
export function saidLine(cls) {
  const t = TEXT.status;
  return /** @type {const} */ (["failure", "notice"]).map((slot) => {
    const s = said[slot];
    if (!s) return null;
    const bad = slot === "failure";
    /** @param {Event} e */
    const dismiss = (e) => {
      if (e.currentTarget instanceof Element && e.currentTarget.contains(document.activeElement)) placeOf(e.currentTarget)?.focus({ preventScroll: true });
      said[slot] = null;
      page.render();
    };
    return h(
      "div",
      { class: `status-line ${cls}${bad ? " bad" : ""}`, role: bad ? "alert" : "status", "data-key": slotKey(slot) },
      h("span", { class: "status-text" }, s.text, h("span", { class: "faint status-count" }, countText(s))),
      h("button", { class: "linkish faint status-x", type: "button", title: t.dismiss, "aria-label": t.dismiss, onclick: dismiss }, icon("x")),
    );
  });
}
/**
 * Where the focus goes when `el`, which holds it, leaves the page: the title of its window (else its first
 * button), or the status line's place under the header. @param {Element} el
 */
export function placeOf(el) {
  const d = el.closest("dialog");
  const to = d ? (d.querySelector("[autofocus]") ?? d.querySelector("button:not(:disabled)")) : byId("status");
  return to instanceof HTMLElement ? to : null;
}

/**
 * Copies `text`, and says how it went in `at`: the element it was copied from, which shows "Copied" for a
 * moment or a note that it was not; or a function told whether it was. The error log keeps why it was not.
 * @param {string} text @param {Element | ((ok: boolean) => void)} at
 */
export function copy(text, at) {
  navigator.clipboard.writeText(text).then(
    () => (typeof at === "function" ? at(true) : sayIn(at, TEXT.said.copied)),
    (/** @type {Error} */ e) => {
      if (typeof at !== "function") return void sayAt(at, TEXT.said.notCopiedWhy(e.message), { cause: e });
      logError(e.message, e);
      at(false);
    },
  );
}
/**
 * What a click on a command or path does: copies its text, saying so in it, unless the click ended a text
 * selection, which it leaves alone. @param {Element} el @returns {boolean} whether it copied
 */
export function copyClicked(el) {
  if (!document.getSelection()?.isCollapsed) return false;
  copy(ownText(el), el);
  return true;
}
/** Whether `url` is `text` serialised as a URL (scheme lowercased, the rest percent-encoded), not a link of its own. @param {string} url @param {string} text */
function encodedAsUrl(url, text) {
  if (url === text) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    return false; // malformed escapes: a URL of its own, not text that iOS encoded
  }
  return decoded.toLowerCase() === text.toLowerCase();
}
// iOS stores copied text that parses as a URL ("Fallo: a b") also as that URL, and pastes the URL, percent-encoded;
// the text as copied is still its plain-text side, so a box of the desk takes that one.
document.addEventListener("paste", (e) => {
  const box = e.target;
  const data = e.clipboardData;
  if (!(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) || !data?.types.includes("text/uri-list") || data.files.length > 0) return;
  const text = data.getData("text/plain");
  if (text === "" || !encodedAsUrl(data.getData("text/uri-list").trim(), text)) return;
  if (document.execCommand("insertText", false, text)) e.preventDefault();
}, true);
// A command or path in session text is copied with a click, before the card around it opens.
document.addEventListener("click", (e) => {
  const code = e.target instanceof Element ? e.target.closest("[data-copy]") : null;
  if (code && copyClicked(code)) e.stopPropagation();
}, true);
/**
 * A link to a local preview. From another device localhost is that device, so the preview is only
 * named there, as running on the computer: by the content itself, unlinked, when it `names` what runs
 * there; else (an invitation to open it) by its address. @param {string} url @param {Child} content
 * @param {{ cls?: string, names?: boolean }} [how]
 */
export function localLink(url, content, { cls, names = false } = {}) {
  if (ON_THIS_MACHINE || !LOCAL_ORIGIN.test(url)) return h("a", { class: cls, href: url, target: "_blank", rel: "noopener noreferrer" }, content);
  const onComputer = TEXT.onComputer(shortUrl(url));
  return names ? h("span", { class: "faint", title: onComputer }, content) : h("span", { class: "faint", title: url }, onComputer);
}
/** A local preview's address as the developer reads it: no scheme, no last slash. @param {string} url */
export const shortUrl = (url) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** The link that brings a session's terminal to the front, or why there is none. @param {Session | undefined} s */
function sessionLink(s) {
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
 * button: a tap shows no ring on a button nothing touched, and a keyboard starts from the top. The title names
 * the window (index.html's aria-labelledby).
 * @param {HTMLDialogElement} d @param {Child} meta @param {Child} title @param {Child[]} actions
 */
export function dialogHead(d, meta, title, ...actions) {
  return h(
    "div",
    { class: "dhead" },
    h("div", {}, h("div", { class: "meta" }, meta), h("h3", { id: `${d.id}-title`, tabindex: "-1", autofocus: true }, title)),
    h("span", { class: "spacer" }),
    ...actions,
    h("button", { class: "secondary dclose", "aria-label": TEXT.close, onclick: () => d.close() }, icon("x")),
  );
}

/**
 * The one shape of "nothing here" in every column: an optional mark, one line, and at most one way on.
 * @param {string} key @param {string} text @param {{ mark?: Child, action?: Child }} [more]
 */
export function emptyState(key, text, { mark, action } = {}) {
  return h("div", { class: "empty", role: "status", "data-key": key }, mark ?? null, h("p", {}, text), action ?? null);
}

/** The button of a list (`id`) that folds past its first ones: shows the `rest`, or folds them again. @param {string} id @param {boolean} open @param {number} rest @param {() => void} toggle */
export const moreButton = (id, open, rest, toggle) => h("button", { class: "linkish faint show-more", "aria-expanded": String(open), "aria-controls": id, onclick: toggle }, open ? TEXT.fewer : TEXT.more(rest));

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
 * Closes an open menu at a click anywhere but in what holds it and its button, or at Escape, which gives
 * the focus back to its button when the menu had it. The path is read as dispatched.
 * @param {() => { menu: Element | null, button: Element | null } | null} open the menu while it is open, as the page holds it now @param {() => void} close
 */
function closesAway(open, close) {
  document.addEventListener("click", (e) => {
    const m = open();
    if (m && !(m.menu?.parentElement && e.composedPath().includes(m.menu.parentElement))) close();
  });
  document.addEventListener("keydown", (e) => {
    const m = e.key === "Escape" ? open() : null;
    if (!m) return;
    e.preventDefault();
    const inside = m.menu?.contains(document.activeElement) ?? false;
    close();
    if (inside && m.button instanceof HTMLElement) m.button.focus();
  });
}

/**
 * A header button that opens its menu; a click anywhere else or Escape closes it.
 * @param {string} buttonId @param {string} menuId @param {() => void} fill @returns {() => void} closes it
 */
export function headerMenu(buttonId, menuId, fill) {
  const menu = byId(menuId);
  const button = byId(buttonId);
  button.setAttribute("aria-controls", menuId);
  /** @param {boolean} open */
  const show = (open) => {
    if (open) fill();
    menu.hidden = !open;
    if (open) markCuts(); // laid out only now
    button.setAttribute("aria-expanded", String(open));
  };
  show(false);
  button.onclick = () => show(menu.hidden);
  // A row that opens something elsewhere closes the menu as it does.
  menu.addEventListener("click", (e) => e.target instanceof Element && e.target.closest("[data-closes-menu]") && show(false));
  closesAway(() => (menu.hidden ? null : { menu, button }), () => show(false));
  return () => show(false);
}

/** What draws the drawn menu open: the page, or what draws itself and holds it (drawnMenu's `draw`). */
let drawsMenu = () => page.render();
/** Forgets the drawn menu open, and what a row of it was armed for: opened again, one click would already confirm it. */
export function forgetMenu() {
  ui.menu = null;
  if (ui.armed?.inMenu) ui.armed = null;
}
/** Opens the drawn menu `key` names, or closes the one open; `draw` draws it, and closes it later. @param {string | null} key @param {() => void} [draw] */
function setMenu(key, draw = drawsMenu) {
  forgetMenu();
  ui.menu = key;
  drawsMenu = draw;
  draw();
}
/**
 * A menu drawn with what it belongs to (a project's header, a window's head), as a header's: its button and, while it
 * is open (`ui.menu`, so a redraw keeps it), its rows under it; a click anywhere else or Escape closes it. `draw` draws
 * what holds it, the page unless that draws itself (a window, which puts off the page's redraws while it is touched).
 * @param {string} key one per menu @param {string} name what its button says to a screen reader
 * @param {(close: () => void) => Child} rows its rows, an action of which closes it with `close`
 * @param {{ draw?: () => void, face?: Child }} [how] `face`, what its button shows in place of the ⋯
 */
export function drawnMenu(key, name, rows, { draw = () => page.render(), face } = {}) {
  const open = ui.menu === key;
  return h(
    "span",
    // Keyed: drawn at another place of its row (one column or more), its button keeps the focus.
    { class: "pop", "data-key": `menu-${key}` },
    h("button", { class: face ? "secondary" : "secondary more", title: name, "aria-label": name, "aria-expanded": String(open), onclick: () => setMenu(open ? null : key, draw) }, face),
    open ? h("div", { class: "menu", "data-drawn": "" }, rows(() => setMenu(null, draw))) : null,
  );
}
/** Forgets the drawn menu left open once the page draws its anchor no more (its project closed from another device): no Escape is spent on it, and it does not come back open with its anchor. */
export function forgetGoneMenu() {
  if (ui.menu !== null && !document.querySelector(".menu[data-drawn]")) forgetMenu();
}
closesAway(
  () => {
    if (ui.menu === null) return null;
    const menu = document.querySelector(".menu[data-drawn]");
    return { menu, button: menu?.previousElementSibling ?? null };
  },
  // Once the click that closes it has done its own work: a redraw within it would undo what it changes (a box it ticks).
  () => setTimeout(() => ui.menu !== null && setMenu(null)),
);
