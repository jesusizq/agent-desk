// @ts-check
// Quick add: «+ Add» opens one line at the top of To do; Enter adds the card it names to the end of its project's
// To do and the line stays, empty, for the next; Escape or a press outside closes it. The add is sent, drawn
// and said as every edit of a board is (edits.js), but a title the desk refuses, said under the line that holds it.
import { deviceStorage, keepsDevice, PROJECTS_KEY } from "./device.js";
import { h } from "./dom.js";
import { lineTrim } from "./input-rules.js";
import { TEXT } from "./text.js";
import { sendEdit, unrecordedOr } from "./edits.js";
import { composing } from "./layout.js";
import { columnLabel, glow } from "./moves.js";
import { projectMark } from "./pieces.js";
import { inSelected, page, projectNames, readBoard } from "./state.js";

/** The project last added to, kept on this device with the projects chosen, and forgotten with them (forgetDevice). */
const LAST_KEY = `${PROJECTS_KEY}:added`;
const CLOSED = { project: null, opener: null, choosing: false, refused: null, sent: null };
/**
 * The line: `project`, the one it adds to (null: closed); `opener`, the project whose header's «+ Add» opened it
 * (null: To do's); `choosing`, its list of projects is open; `refused`, why the desk refused the title it holds;
 * `sent`, the title on its way to the desk, which Enter does not send twice.
 * @type {{ project: string | null, opener: string | null, choosing: boolean, refused: string | null, sent: string | null }}
 */
const line = { ...CLOSED };

/** The projects a card can be added to: those the board shows whose board exists and can be read (the desk makes none). */
export const addable = () => projectNames().filter((name) => inSelected(name) && readBoard(name) !== undefined);
/** The project the line is open on, while the board still shows it. */
const openOn = () => (line.project !== null && addable().includes(line.project) ? line.project : null);
/** @returns {HTMLInputElement | null} */
const box = () => document.querySelector(".pv-add input");
/** Whether the line still holds `title` for `project`: only then is the desk's refusal of that add said under it. @param {string} project @param {string} title */
const holds = (project, title) => openOn() === project && lineTrim(box()?.value ?? "") === title;

/** «+ Add»: opens the line, or goes back to it. `where`, what it says it adds to. @param {() => void} open @param {string} where */
const opener = (open, where) => h("button", { class: "secondary pv-add-open", title: where, "aria-label": where, onclick: open }, h("span", { "aria-hidden": "true" }, "+"), TEXT.adds.add);
/** «+ Add» of the To do column, while a card can be added to a project shown. */
export const addButton = () => (addable().length ? opener(() => openAdd(), TEXT.adds.open) : null);
/** «+ Add» of a chosen project's header, while its board exists. @param {string} project */
export const addButtonOf = (project) => (readBoard(project) ? opener(() => openAdd(project), TEXT.adds.openIn(project)) : null);

/**
 * Opens the line on `project`; without one, where it is, else on the project last added to, else on the first
 * shown. Already open, it keeps what is typed. It takes the focus, in the click's own task (a phone's keyboard
 * rises only then). @param {string} [project]
 */
function openAdd(project) {
  const names = addable();
  const last = localStorage.getItem(LAST_KEY);
  const to = project ?? openOn() ?? (last !== null && names.includes(last) ? last : names[0]);
  if (to === undefined) return;
  Object.assign(line, { project: to, opener: project ?? null, choosing: false, refused: to === line.project ? line.refused : null });
  page.renderView({ instant: true });
  box()?.focus();
}

/**
 * Closes the line, what it held dropped; `back`, closed from the keyboard, the focus goes back to the «+ Add»
 * that opened it, To do's when its project's header is no longer drawn. @param {boolean} back
 */
function close(back) {
  const { opener } = line;
  Object.assign(line, CLOSED);
  page.renderView({ instant: true });
  if (!back) return;
  const opened = opener === null ? null : document.querySelector(`.pv-ph[data-key="${CSS.escape(`ph-${opener}`)}"] .pv-add-open`);
  /** @type {HTMLElement | null} */ (opened ?? document.querySelector(".pv-todo .pv-add-open"))?.focus();
}

/** Closes the line at a press outside it and outside what opens it. Listened for once. */
export function watchAdds() {
  document.addEventListener("pointerdown", (e) => {
    if (line.project === null || (e.target instanceof Element && e.target.closest(".pv-add, .pv-add-open"))) return;
    close(false);
  });
}

/** Closes the line's list of projects once the developer is past it: a press, or the focus, in the line outside the list and its chip. @param {Event} e */
function pastList(e) {
  if (!line.choosing || (e.target instanceof Element && e.target.closest(".pv-add-list, .pv-add-p"))) return;
  line.choosing = false;
  page.renderView({ instant: true });
}

/** @param {string} project */
function pick(project) {
  Object.assign(line, { project, choosing: false, refused: null });
  page.renderView({ instant: true });
  box()?.focus();
}

/** The line's keys, wherever in it the focus is: Escape closes its list, else the line; Enter in its box adds. @param {Event} e */
function keyed(e) {
  if (!(e instanceof KeyboardEvent) || composing(e)) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (!line.choosing) return close(true);
    line.choosing = false;
    page.renderView({ instant: true });
    box()?.focus();
  } else if (e.key === "Enter" && e.target === box() && !e.repeat) {
    e.preventDefault();
    const project = openOn();
    const title = lineTrim(box()?.value ?? "");
    if (project !== null && title !== "" && title !== line.sent) add(project, title);
  }
}

/**
 * Adds a card titled `title` to the end of `project`'s To do. Written, it glows there, the line is emptied
 * unless the developer typed on meanwhile, and the bar says so with its Undo. A title the desk refuses (422) is
 * said under the line while the line still holds it, in the page's words when a card has it (`taken`), else in
 * the desk's; closed, on another project or typed on meanwhile, the bar says it.
 * @param {string} project @param {string} title
 */
function add(project, title) {
  const t = TEXT.adds;
  Object.assign(line, { sent: title, refused: null });
  sendEdit(
    {
      kind: "add",
      project,
      body: { title },
      card: title,
      text: TEXT.edits.kinds.add,
      says: () => (_board, unsaid) => ({ head: t.added(title, columnLabel("Todo")), detail: unrecordedOr(unsaid, ""), undone: (undoUnsaid) => ({ head: t.undone(title), detail: unrecordedOr(undoUnsaid, "") }) }),
      lands: () => {
        // Written, it has an id the page does not know yet: named by its title, which still names it then (isCard).
        glow(project, { title });
        if (keepsDevice()) deviceStorage.setItem(LAST_KEY, project);
        const typed = box();
        if (typed && lineTrim(typed.value) === title) typed.value = "";
        arrived(title);
      },
      refused: (status, why, answered) => {
        if (status !== 422 || !holds(project, title)) return undefined;
        line.refused = "taken" in answered && answered.taken === true ? t.taken : why;
        arrived(title);
        page.renderView({ instant: true });
        return "there";
      },
    },
    () => arrived(title),
  );
  page.renderView({ instant: true });
}

/** The desk answered the add of `title`: it is on its way no more, unless a later one is. @param {string} title */
function arrived(title) {
  if (line.sent === title) line.sent = null;
}

/**
 * The line at the top of To do, while it is open on a project the board shows: with several to add to, a chip
 * names its project and opens their list; under it, why the desk refused the title it holds.
 */
export function addLine() {
  const project = openOn();
  if (project === null) {
    Object.assign(line, CLOSED);
    return null;
  }
  const t = TEXT.adds;
  const names = addable();
  const why = line.refused;
  const last = localStorage.getItem(LAST_KEY);
  const choose = () => {
    line.choosing = !line.choosing;
    page.renderView({ instant: true });
  };
  /** @param {string} name */
  const option = (name) => h("button", { "aria-pressed": String(name === project), "data-key": `to-${name}`, onclick: () => pick(name) }, projectMark(name), name === last ? h("small", {}, t.lastUsed) : null);
  return h(
    "div",
    { class: "pv-add", "data-key": "add", "aria-busy": line.sent === null ? null : "true", onkeydown: keyed, onpointerdown: pastList, onfocusin: pastList },
    h(
      "div",
      { class: `pv-add-f${why === null ? "" : " bad"}` },
      names.length > 1 ? h("button", { class: "chip pv-add-p", title: t.project(project), "aria-label": t.project(project), "aria-expanded": String(line.choosing), onclick: choose }, projectMark(project)) : null,
      // After its chip, before the box: the keyboard reaches it in that order. Drawn under the line (style.css).
      line.choosing ? h("div", { class: "pv-add-list", role: "group", "aria-label": t.projects }, names.map(option)) : null,
      h("input", { type: "text", placeholder: t.placeholder, "aria-label": t.title, autocomplete: "off", enterkeyhint: "done", "aria-invalid": why === null ? null : "true", "aria-describedby": why === null ? null : "pv-add-why", oninput: retyped }),
      h("kbd", { "aria-hidden": "true" }, t.enter),
    ),
    why === null ? null : h("p", { class: "pv-add-why", id: "pv-add-why", role: "alert" }, why),
  );
}

/** A title being typed is not the one the desk refused: its reason leaves. */
function retyped() {
  if (line.refused === null) return;
  line.refused = null;
  page.renderView({ instant: true });
}
