// @ts-check
// Closing a project and reopening it: the last item of a chosen project's menu, and the filter's last entry
// with the list of the projects closed.
import { archivedButton } from "./archive.js";
import { projectNoteButton } from "./notes.js";
import { openBoardFile } from "./board-file.js";
import { armedButton } from "./control.js";
import { byId, h, patch } from "./dom.js";
import { ago, stamp } from "./format.js";
import { drawnMenu, headerMenu, projectMark } from "./pieces.js";
import { post, run } from "./server.js";
import { data, isLive, page, readBoard } from "./state.js";
import { startHereButton } from "./start.js";
import { TEXT } from "./text.js";

/** @param {string} name @param {"close" | "reopen"} action */
const send = (name, action) => post(`/api/projects/${encodeURIComponent(name)}/${action}`);

/** Gives the focus to the first of `places` that is on the page, when what held it left the page. @param {(Element | null)[]} places */
function focusOn(...places) {
  if (document.activeElement !== document.body) return;
  const place = places.find((p) => p instanceof HTMLElement && p.getClientRects().length > 0);
  if (place instanceof HTMLElement) place.focus({ preventScroll: true });
}
/** The filter's choice, where a project that left the board or came back to it shows. */
const filterChoice = () => byId("projects").querySelector('button[aria-pressed="true"]');

/**
 * The menu of a chosen project's header: «Archived · N», opening its archive's list while it holds a card
 * (archive.js), «Edit file», opening its board.md in the editor while it can be read (board-file.js), and Close
 * project, which a second click confirms (the project then leaves the board, the filter
 * and the counts), or says why it cannot while a session of it runs.
 * @param {string} name
 */
export function projectMenu(name) {
  const t = TEXT.projects;
  const running = data.sessions.filter((s) => s.project.name === name && isLive(s)).length;
  const key = `project ${name}`;
  return drawnMenu(key, t.more(name), (close) => {
    const archived = archivedButton([name], "menu-item", close);
    const here = startHereButton(name, close);
    const file = readBoard(name) === undefined ? null : h("button", { class: "menu-item", "data-key": "edit-file", "aria-haspopup": "dialog", onclick: () => (close(), openBoardFile(name)) }, TEXT.boardFile.entry);
    const note = readBoard(name) === undefined ? null : projectNoteButton(name, close);
    if (running) return [here, archived, note, file, h("button", { class: "menu-item", "data-key": "close", disabled: true }, t.close, h("small", {}, t.closeRunning(running)))];
    // Confirmed, its menu closes at once: the project leaves with its header, or why not is said under it.
    const act = () => (close(), send(name, "close").then(() => focusOn(filterChoice())));
    return [here, archived, note, file, armedButton({ key: `${key} close`, id: "close", text: t.close, ask: t.closeConfirm, act, redraw: () => page.render(), cls: "menu-item danger" })];
  });
}

const closeList = headerMenu("closed-button", "closed-menu", renderClosed);
/** The room the list takes from its button's left: its width in style.css, and the window's edge. */
const LIST_PX = 328;

/**
 * The filter's last entry, there while a project is closed: how many, and under it their list, the latest
 * closed first, each with when it was closed and Reopen, which brings it back to the desk.
 */
export function renderClosed() {
  const closed = data.closedProjects;
  const t = TEXT.closed;
  const entry = byId("closed");
  entry.hidden = closed.length === 0;
  if (entry.hidden) closeList();
  const button = byId("closed-button");
  button.textContent = TEXT.work.counted(t.entry, closed.length);
  button.title = t.title;
  // Its list opens to the right of its button, or to its left where the window ends first (style.css).
  if (!entry.hidden) entry.classList.toggle("to-left", button.getBoundingClientRect().left + LIST_PX > innerWidth);
  /** @param {string} name */
  const reopen = (name) => (/** @type {Event} */ e) => {
    const row = e.currentTarget instanceof Element ? e.currentTarget.closest(".closed-row") : null;
    run(send(name, "reopen").then(() => focusOn(byId("closed-menu").querySelector("button"), button, filterChoice())), undefined, row);
  };
  patch(
    byId("closed-menu"),
    h("h3", { class: "menu-h" }, TEXT.work.counted(t.title, closed.length)),
    closed.map((p) =>
      h(
        "div",
        { class: "closed-row", "data-key": p.name },
        h("span", { class: "closed-p" }, projectMark(p.name)),
        h("small", { title: stamp(p.closedAt) }, t.when(ago(p.closedAt))),
        h("button", { class: "linkish", "aria-label": t.reopenName(p.name), onclick: reopen(p.name) }, t.reopen),
      ),
    ),
  );
}
