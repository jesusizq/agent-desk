// @ts-check
// Where things are on the screen: one column or two, what is in sight, the boxes' height, the edges
// that hide more, the keyboard over the page.
import { dialog, topDialog, WINDOWS } from "./dom.js";
import { LIVE_ROW } from "./answer-parts.js";
import { addProject, goToQuestion, inbox, inProject, itemKey, openItems, page, S, ui, waitingElsewhere } from "./state.js";

/** @typedef {import("../core/protocol.ts").Question} Question */

// In one column (a phone) the large card sits above the queue, maybe off screen. Same query as style.css.
export const ONE_COLUMN = matchMedia("(max-width: 700px), (max-height: 500px)");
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
/** @param {ScrollLogicalPosition} [block] */
export function revealNext(block = "nearest") {
  if (ONE_COLUMN.matches) document.querySelector(".next")?.scrollIntoView({ block });
}

/** The session's panel is open on top, on a tab: what the session asks appears there, in the conversation's foot or under Needs you. @param {string} sid */
export const panelShowsAsks = (sid) => topDialog()?.id === "session" && ui.panelSession === sid && ui.panelPart === null;
/** The question shows where it lives: in its session's open panel, or under Needs you with nothing over it. @param {Question} q */
export function questionInSight(q) {
  if (panelShowsAsks(q.sessionId)) return true;
  return !topDialog() && ui.view === "desk" && (!ONE_COLUMN.matches || ui.tab === "inbox") && inProject(q.sessionId);
}

/** Back to the desk, on what needs the developer: nothing left open on top of it. */
export function showNeedsYou() {
  ui.view = "desk";
  ui.tab = "inbox";
  for (const id of WINDOWS) dialog(id).close();
  page.render();
  revealNext("start");
}

/** The first, in Needs you's order, of what waits in a project the filter does not show: its project joins the chosen ones. */
export function showWaitingElsewhere() {
  const { questions, reviews, failures } = waitingElsewhere();
  const [q, r, f] = [questions[0], reviews[0], failures[0]];
  if (q) goToQuestion(q.sessionId, itemKey(q));
  else if (r) addProject(r.project.name);
  else if (f) addProject(S(f.sessionId)?.project.name);
  showNeedsYou();
}

/**
 * What waits on the developer, from the pill or a notification tapped: Needs you on its first item, or, with
 * nothing of it in the projects shown, the first of it elsewhere, its project chosen.
 */
export function showWhatWaits() {
  const { elsewhere, count } = inbox();
  if (elsewhere && count === elsewhere) return showWaitingElsewhere();
  ui.sel = openItems()[0]?.key ?? null;
  showNeedsYou();
}

/** What followKeyboard last measured: the height a keyboard covers (iOS), and a keyboard up for a finger's box (Android resizes instead). */
const keyboard = { covered: 0, up: false };

/** A text box is one line when empty and grows with what is written; style.css caps it, past that it scrolls. @param {HTMLTextAreaElement} box */
export function fitBox(box) {
  if (!box.getClientRects().length) return; // not laid out yet (a window still closed): fitted when it is
  const was = box.offsetHeight;
  box.style.height = "auto";
  // What the panel's foot holds besides the box, at the box's smallest: style.css gives the box the rest of the foot's cap.
  const foot = box.closest(".chat-footer");
  if (foot instanceof HTMLElement) foot.style.setProperty("--footer-rest", `${foot.scrollHeight + foot.clientTop - box.offsetHeight}px`);
  box.style.height = `${box.scrollHeight + 2}px`;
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

// Scroll areas whose edge hides more of what they hold: data-fade="x" scrolls sideways, "y" down; style.css fades that edge.
const CUT = "[data-fade]";
/** @param {Element} el */
export function markCut(el) {
  if (!(el instanceof HTMLElement)) return;
  const across = el.dataset.fade === "x";
  const at = across ? el.scrollLeft : el.scrollTop;
  const rest = across ? el.scrollWidth - el.clientWidth - at : el.scrollHeight - el.clientHeight - at;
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
  // A draft growing its box, or a window or column resized, changes what fits without a redraw.
  document.addEventListener("input", markCuts, { capture: true, passive: true });
  addEventListener("resize", markCuts);
  // A part drawn on its own (a dialog, a reply box) or the short-screen layout changes what fits too: measured once per frame.
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => ((queued = false), markCuts()));
  };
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
