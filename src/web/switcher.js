// @ts-check
// The quick switcher: every live session in the order they started, as a terminal's tabs, how each stands and what
// it does; one tap opens its conversation. A list under its button on a computer, a sheet from the bottom on a phone,
// with the page behind left as it is (no veil). Its button sits in the header, beside the bell, and in the window's head.
import { byId, codePointMarks, dialog, h, icon, menuKeys, on, patch, setAttrs } from "./dom.js";
import { TEXT } from "./text.js";
import { sessionStand, standDot, standWord } from "./agents.js";
import { cardCarrying } from "./board-status.js";
import { firstLine } from "./format.js";
import { showSheet } from "./layout.js";
import { dot, projectMark } from "./pieces.js";
import { data, isLive, page, readBoard, shownSession } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */

const d = dialog("switcher");

/** The live sessions, the first started first: an order that never moves under the finger, as a terminal's tabs. */
const liveSessions = () => data.sessions.filter(isLive).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));

/**
 * What a session does, in one line: the card it holds In progress (it follows the work), else its title (its tool's, or
 * the first line of the developer's first prompt, which its adapter makes the title), else the first line of what it
 * last said, else that nothing was asked of it yet. @param {Session} s
 */
function whatItDoes(s) {
  const held = cardCarrying(readBoard(s.project.name), s.id);
  if (held?.column === "Doing") return held.card.title;
  return s.title ?? ((s.lastMessage ? firstLine(s.lastMessage.text) : "") || TEXT.switcher.nothingAsked);
}

/** What a switcher button holds: a mark, loud only while a session needs the developer, its label and the live sessions' count. @param {Session[]} live */
function buttonParts(live) {
  const asking = live.filter((s) => sessionStand(s) === "needs").length;
  const t = TEXT.switcher;
  return {
    attrs: { "aria-label": t.button(live.length, asking), title: t.button(live.length, asking), "data-asking": asking ? "" : null, hidden: live.length === 0 },
    /** Built for each button: a node sits in one place only. */
    kids: () => [asking ? dot("needs") : icon("terminal"), h("span", { class: "sw-lbl" }, t.label), h("span", { class: "sw-n num" }, String(live.length))],
  };
}

/** A button that opens the switcher, drawn where it sits (the window's head); renderSwitcher keeps every one up to date. @param {string} cls */
export function switcherButton(cls) {
  const { attrs, kids } = buttonParts(liveSessions());
  return h("button", { class: `secondary sw-open ${cls}`, "data-key": "switcher", "aria-haspopup": "dialog", "aria-controls": "switcher", "aria-expanded": String(d.open), onclick: (e) => openSwitcher(e.currentTarget), ...attrs }, ...kids());
}

/** A row: how the session stands, its project and what it does, and the word for how it stands. @param {Session} s */
function row(s) {
  const st = sessionStand(s);
  const text = whatItDoes(s);
  return h(
    "button",
    {
      class: `sw-row ${st}`,
      "data-key": `sw-${s.id}`,
      "data-session": s.id,
      "aria-current": s.id === shownSession() ? "true" : null,
      title: `${s.project.name} › ${text} · ${standWord(s)}`,
      onclick: () => {
        d.close();
        page.openSession(s.id);
      },
    },
    standDot(s),
    h("span", { class: "sw-l1" }, projectMark(s.project.name, "sw-p"), h("span", { class: "sw-t" }, codePointMarks(text))),
    h("span", { class: "sw-w" }, standWord(s)),
  );
}

/** Draws the switcher's content while it is open; one whose last session ended closes. */
function drawList() {
  const live = liveSessions();
  if (!live.length) return void d.close();
  const t = TEXT.switcher;
  const focused = [...d.querySelectorAll(".sw-row")].indexOf(/** @type {Element} */ (document.activeElement));
  patch(
    d,
    h("button", { class: "sw-handle", "data-key": "handle", "aria-label": TEXT.close, onclick: () => d.close() }),
    h("h3", { class: "sw-h", id: "switcher-title" }, t.title(live.length)),
    // Up, Down, Home and End move between the rows, as in a menu; Tab still goes through them in order.
    h("div", { class: "sw-list", role: "group", "aria-labelledby": "switcher-title", onkeydown: menuKeys }, live.map(row)),
  );
  // The focused row's session ended: the focus goes to the row now in its place, not to the page behind.
  if (focused >= 0 && !d.querySelector(".sw-row:focus")) {
    const rows = d.querySelectorAll(".sw-row");
    /** @type {HTMLElement | undefined} */ (rows[Math.min(focused, rows.length - 1)])?.focus();
  }
}

/** Opens the switcher from its button: under it on a computer, as a sheet on a phone; the session shown, else the first, takes the focus. @param {EventTarget | null} from */
export function openSwitcher(from) {
  if (d.open) return void d.close();
  drawList();
  if (!d.querySelector(".sw-row")) return;
  showSheet(d, from instanceof Element ? from : null, (r) => ({ left: r.left, top: r.bottom + 6 }));
  /** @type {HTMLElement | null} */ (d.querySelector('.sw-row[aria-current="true"]') ?? d.querySelector(".sw-row"))?.focus();
  renderSwitcher();
}

/** Keeps every switcher button and the open list up to date with the desk: the count, the loud mark, each row. */
export function renderSwitcher() {
  const live = liveSessions();
  const { attrs, kids } = buttonParts(live);
  for (const b of document.querySelectorAll(".sw-open")) {
    if (!(b instanceof HTMLElement)) continue;
    setAttrs(b, { ...attrs, "aria-expanded": String(d.open) });
    patch(b, ...kids());
  }
  if (d.open) drawList();
}
d.addEventListener("close", renderSwitcher);
on(byId("sessions"), "click", (e) => openSwitcher(e.currentTarget));
