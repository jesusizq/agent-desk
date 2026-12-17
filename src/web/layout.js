// @ts-check
// Where things are on the screen: one column or two, the boxes' height, the edges
// that hide more, the keyboard over the page.
import { closeWindows, topDialog } from "./dom.js";
import { LIVE_ROW } from "./answer-parts.js";
import { addProject, goToQuestion, howMany, inSelected, itemKey, needRank, openItems, page, S, selectedItem, shownIn, shownSession, ui, waiting } from "./state.js";

/** @typedef {import("./state.js").Waiting} Waiting */

// One column: a phone, where the card open in Waiting on you may be off screen. Same query as style.css.
export const ONE_COLUMN = matchMedia("(max-width: 700px), (max-height: 500px)");
/** The window (window.js) shows its conversation and its card one at a time, in tabs: 900 px is the least both fit side by side in. */
export const TABBED = matchMedia("(max-width: 899px), (max-height: 500px)");
/** The window shows its session's conversation: beside the card, or on its tab. */
export const onConversation = () => shownSession() !== null && (!TABBED.matches || ui.panelTab === "conversation");
/** The window shows the card's part: beside the conversation, alone without one, or on its tab. */
export const onCardPart = () => ui.shown !== null && (shownSession() === null || !TABBED.matches || ui.panelTab === "card");
/** The room a sheet hung by an element keeps from the screen's edges. */
const SHEET_EDGE_PX = 8;
/**
 * Opens a sheet as a modal: from the bottom on a phone, or with nothing to hang it by; on a computer hung by `at`
 * (class `anchored`), where `place` puts it from `at`'s box and its own width, kept on the screen.
 * @param {HTMLDialogElement} d @param {Element | null} at @param {(r: DOMRect, width: number) => { left: number, top: number }} place
 */
export function showSheet(d, at, place) {
  const anchored = !ONE_COLUMN.matches && at !== null;
  d.classList.toggle("anchored", anchored);
  d.style.cssText = "";
  d.showModal();
  if (!anchored) return;
  const [w, ht] = [d.offsetWidth, d.offsetHeight];
  const { left, top } = place(at.getBoundingClientRect(), w);
  /** @param {number} v @param {number} room */
  const within = (v, room) => Math.round(Math.max(SHEET_EDGE_PX, Math.min(v, room - SHEET_EDGE_PX)));
  d.style.cssText = `left: ${within(left, innerWidth - w)}px; top: ${within(top, innerHeight - ht)}px`;
}
/** A finger, not a mouse: no hover, and a focused box raises a keyboard. */
export const COARSE = matchMedia("(pointer: coarse)");
/** An IME composition in progress (keyCode 229 is Safari's flag for it). @param {KeyboardEvent} e */
export const composing = (e) => e.isComposing || e.keyCode === 229;
/**
 * What Enter does in a box: "send" on a computer for a plain Enter, anywhere for Ctrl or ⌘ with it; "hold" for the
 * auto-repeats of that key (focus may have moved on, and the box the first press emptied must stay empty); null for a new line.
 * @param {KeyboardEvent} e @returns {"send" | "hold" | null}
 */
export function enterAction(e) {
  if (e.key !== "Enter") return null;
  const sends = e.ctrlKey || e.metaKey || (!COARSE.matches && !e.shiftKey && !e.altKey && !composing(e));
  if (!sends) return null;
  return e.repeat ? "hold" : "send";
}

/** The window is on top, on the session's conversation: what the session asks appears there, at its foot. @param {string} sid */
export const panelShowsAsks = (sid) => topDialog()?.id === "session" && shownSession() === sid && onConversation();
/**
 * Until the developer folds or unfolds it: unfolded on a computer; on a phone folded, but for its cards that
 * need the developer now, so what waits on them is seen without a tap. @param {string} name @param {"now" | "parked" | "all"} part
 */
export const folded = (name, part) => ui.folds.get(name) ?? (ONE_COLUMN.matches && part !== "now");

/**
 * The board, on what waits on the developer: no window left over it, its project's cards
 * that wait drawn whole and in view the card open in Waiting on you; or, given the `project` of what waits when that is no question
 * (a review round, a failure), that project's cards in Waiting on you. @param {string} [project]
 */
function showWaiting(project) {
  closeWindows();
  const lead = project === undefined ? selectedItem(openItems())?.questions[0] : undefined;
  const name = lead ? S(lead.sessionId)?.project.name : project;
  // A fold the developer made of its project gives way to the default, where the cards that wait are drawn whole.
  if (name !== undefined && ui.folds.get(name)) ui.folds.delete(name);
  page.render();
  const shown = lead ? document.querySelector(".pv-board .next:not([data-leaving])") : name !== undefined ? document.querySelector(`.pv-waiting [data-key="${CSS.escape(`n-${name}`)}"]`) : null;
  shown?.scrollIntoView({ block: ONE_COLUMN.matches ? "start" : "nearest" });
}

/** The board on a question, its item open in Waiting on you (goToQuestion). @param {string} sessionId @param {string} key its item's */
export function showQuestion(sessionId, key) {
  goToQuestion(sessionId, key);
  showWaiting();
}

/**
 * The first of what waits in `w`, in the board's order (needRank): its session's question open in Waiting on you,
 * else its project's cards there, that project joining those chosen if the filter hid it. @param {Waiting} w
 */
function showFirst({ questions, reviews, failures, failedAgents }) {
  /** @type {Map<string, string | undefined>} each session in `w`, with its project */
  const projects = new Map([...questions, ...failures].map((x) => x.sessionId).concat(failedAgents.map(shownIn)).map((id) => [id, S(id)?.project.name]));
  for (const r of reviews) projects.set(r.sessionId, r.project.name);
  const ranked = [...projects.keys()].flatMap((id) => {
    const rank = needRank(id);
    return rank === null ? [] : [{ id, rank }];
  });
  const sid = ranked.sort((a, b) => a.rank.localeCompare(b.rank))[0]?.id;
  const q = questions.find((x) => x.sessionId === sid);
  if (q) return showQuestion(q.sessionId, itemKey(q));
  const project = sid === undefined ? undefined : projects.get(sid);
  if (project !== undefined && !inSelected(project)) addProject(project);
  showWaiting(project);
}

/** The first of what waits in a project the filter does not show. */
export const showWaitingElsewhere = () => showFirst(waiting(false));

/** What waits on the developer, from #needs or a notification tapped: the first of it in the projects shown, else elsewhere. */
export function showWhatWaits() {
  const here = waiting(true);
  showFirst(howMany(here) ? here : waiting(false));
}

/** What followKeyboard last measured: the height a keyboard covers (iOS), and a keyboard up for a finger's box (Android resizes instead). */
const keyboard = { covered: 0, up: false };

/** What each box was last fitted around: its text's length and lines, its width, and its foot besides it. @type {WeakMap<HTMLTextAreaElement, { length: number, lines: number, width: number, rest: number }>} */
const fitted = new WeakMap();
/** A text box is one line when empty and grows with what is written; style.css caps it, past that it scrolls. @param {HTMLTextAreaElement} box */
export function fitBox(box) {
  if (!box.getClientRects().length) return; // not laid out yet (a window still closed): fitted when it is
  const was = box.offsetHeight;
  const foot = box.closest(".chat-footer");
  // What the panel's foot holds besides the box: style.css gives the box the rest of the foot's cap.
  const rest = () => (foot instanceof HTMLElement ? foot.scrollHeight + foot.clientTop - box.offsetHeight : 0);
  const now = { length: box.value.length, lines: box.value.split("\n").length, width: box.clientWidth, rest: rest() };
  const last = fitted.get(box);
  fitted.set(box, now);
  // Measured at its smallest, a box lays the whole panel out twice per key: a text that only grew, as wide and beside
  // the same foot, needs no shrinking and is measured as it stands.
  if (last && now.length > last.length && now.lines >= last.lines && now.width === last.width && now.rest === last.rest) {
    if (box.scrollHeight > box.clientHeight) box.style.height = `${box.scrollHeight + 2}px`;
  } else {
    box.style.height = "auto";
    if (foot instanceof HTMLElement) foot.style.setProperty("--footer-rest", `${rest()}px`);
    box.style.height = `${box.scrollHeight + 2}px`;
  }
  // A box on the page grows down under a keyboard that covers it, whatever the pointer, as followKeyboard brings it
  // above one (the panel's foot sits on the keyboard instead).
  if (!foot && box === document.activeElement && box.offsetHeight > was && (keyboard.covered > 0 || keyboard.up)) showAboveKeyboard(box);
}
/** Scrolls the page so the box being typed in, with its Send button, ends above the visual viewport's bottom. @param {HTMLTextAreaElement} box */
function showAboveKeyboard(box) {
  const vv = window.visualViewport;
  if (!vv) return;
  const send = box.closest(".answer")?.querySelector(LIVE_ROW);
  const bottom = Math.max(box.getBoundingClientRect().bottom, send?.getBoundingClientRect().bottom ?? 0);
  window.scrollBy(0, Math.max(0, bottom + 16 - (vv.offsetTop + vv.height)));
}
/** Fits the boxes a redraw just placed, in the same frame: one drawn at its default height first would push the page down a frame later. @param {ParentNode} root */
export function fitNewBoxes(root) {
  for (const box of root.querySelectorAll("textarea[data-key]")) if (box instanceof HTMLTextAreaElement && !box.style.height) fitBox(box);
}

// Scroll areas whose edge hides more of what they hold: data-fade="x" scrolls sideways, "y" down, "up" from its end (a column-reverse box); style.css fades that edge.
const CUT = "[data-fade]";
/** @param {Element} el */
export function markCut(el) {
  if (!(el instanceof HTMLElement)) return;
  const across = el.dataset.fade === "x";
  const over = across ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
  // Laid from its end, a box's scroll counts back from there: 0 at its end.
  const at = across ? el.scrollLeft : el.scrollTop + (el.dataset.fade === "up" ? over : 0);
  const rest = over - at;
  const cut = [at > 1 ? "start" : "", rest > 1 ? "end" : ""].filter(Boolean).join(" ");
  if (cut) el.dataset.cut = cut;
  else delete el.dataset.cut;
}
export function markCuts() {
  for (const el of document.querySelectorAll(CUT)) markCut(el);
}
/** Keeps the cut edges marked as their areas scroll. */
export function watchCuts() {
  document.addEventListener("scroll", (e) => e.target instanceof Element && e.target.matches(CUT) && markCut(e.target), { capture: true, passive: true });
  // Measured once per frame: a draft growing its box, a part drawn on its own (a dialog, a reply box) or the
  // short-screen layout changes what fits without a redraw; read in the input itself, it would lay the page out per key.
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => ((queued = false), markCuts()));
  };
  document.addEventListener("input", soon, { capture: true, passive: true });
  // A window or column resized changes what fits too.
  addEventListener("resize", markCuts);
  new MutationObserver(soon).observe(document.body, { childList: true, characterData: true, subtree: true });
  // An image that loads after its row was measured widens the row without any mutation; load does not bubble.
  document.addEventListener("load", (e) => e.target instanceof HTMLImageElement && soon(), { capture: true, passive: true });
  new MutationObserver(soon).observe(document.documentElement, { attributes: true, attributeFilter: ["data-compact", "data-keyboard"] });
}

/**
 * iOS ignores interactive-widget: its keyboard covers the page, whose layout keeps its height. Only the
 * visual viewport knows what is left, so the layout is told, and the box being typed in brought above it.
 * Android resizes the layout instead. On both, `data-keyboard` says a keyboard is up, and `data-compact`
 * that the screen is short (that, or landscape), for style.css.
 */
export function followKeyboard() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const short = matchMedia("(max-height: 500px)");
  let tallest = 0;
  let wide = 0;
  const follow = () => {
    if (vv && vv.scale > 1.01) return; // a pinch shrinks the visual viewport too, with no keyboard
    const box = document.activeElement;
    const typing = box instanceof HTMLTextAreaElement || (box instanceof HTMLInputElement && /^(text|search|email|url|tel|password|number)$/.test(box.type));
    let covered = 0;
    let raised = false;
    if (vv) {
      // Against the layout's height: on iOS innerHeight shrinks with the keyboard too. Less than this is a browser's toolbar.
      const gap = Math.round(root.clientHeight - vv.height);
      covered = gap > 80 ? gap : 0;
      // Android shrinks the layout with the keyboard, so only the height lost since the tallest seen in this orientation tells.
      if (Math.abs(vv.width - wide) > 1) [wide, tallest] = [vv.width, 0];
      tallest = Math.max(tallest, vv.height);
      raised = COARSE.matches && typing && (covered > 0 || tallest - vv.height > 150);
      root.style.setProperty("--keyboard", `${covered}px`);
      root.style.setProperty("--viewport-top", `${Math.round(vv.offsetTop)}px`);
      if (covered) root.style.setProperty("--viewport-height", `${Math.round(vv.height)}px`);
      else root.style.removeProperty("--viewport-height");
    }
    root.toggleAttribute("data-keyboard", raised);
    root.toggleAttribute("data-compact", raised || short.matches);
    if (covered === keyboard.covered && raised === keyboard.up) return;
    keyboard.covered = covered;
    keyboard.up = raised;
    if (!(covered || raised) || !(box instanceof HTMLTextAreaElement)) return;
    const chat = box.closest(".session-body");
    if (chat) chat.scrollTop = chat.scrollHeight;
    else showAboveKeyboard(box);
  };
  follow();
  vv?.addEventListener("resize", follow);
  vv?.addEventListener("scroll", follow);
  short.addEventListener("change", follow);
  // The keyboard comes and goes with the focus; measured once the focus has settled on its new element.
  for (const event of ["focusin", "focusout"]) document.addEventListener(event, () => requestAnimationFrame(follow));
}
