// @ts-check
// Starting a session from the desk: «New session» in the top bar (a «+» on the phone), «Start a session here» in a
// project's menu and «Continue» on a card whose session ended open one window: where (one list with a search: the
// open projects, the other folders of ~/Projects, «Nothing in particular»), or a past conversation of the chosen
// project to resume, the first message (typed or dictated), the model and the effort (as the tool is configured
// unless changed here), and Start, which a second click confirms. The desk runs the command the session's adapter
// fixes; the page sends only what was chosen here.
import { armedButton } from "./control.js";
import { closeWindows, codePointMarks, dialog, h, icon, onKept, patch } from "./dom.js";
import { bindDraft, draftKind, draftOf, dropDraft } from "./drafts.js";
import { keepTake, micButton, recordingRow } from "./dictate.js";
import { showBar } from "./edits.js";
import { ago } from "./format.js";
import { fitBox } from "./layout.js";
import { dialogHead, projectMark } from "./pieces.js";
import { DeskError, OfflineError, postJson, postShown } from "./server.js";
import { data, ID, isLive, leftSince, metricsOf, page, projectNames, S, sessionName, ui } from "./state.js";
import { TEXT } from "./text.js";
import { openSession } from "./window.js";
import { START_MESSAGE_MAX_BYTES, STARTING_KEPT_MS } from "./input-rules.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {{ id: string, label: string }} Choice */
/** @typedef {{ adapter: string, tool: string, models: Choice[], efforts: Choice[], defaults: { model?: string, effort?: string } }} Tool */
/** @typedef {{ tools: Tool[], root: string, places: { path: string, name: string }[], scratch: { path: string, exists: boolean }, problems: string[] }} Options */
/** A place to start in: its folder, its name, and the open project it is, if one. @typedef {{ path: string, name: string, project?: string }} Where */

const d = dialog("start-session");
/** How many folders not open on the desk show before a search, and past conversations before «More». */
const FOLDERS_SHOWN = 3;
const PAST_SHOWN = 5;
/** How long a start may take to show its first sign before the page says to look at its window. */
const STARTING_MS = 30_000;

/**
 * What the window holds: what can be started (being read, read, or why not), where, the search typed while the
 * list is open, the conversation to resume, the card it goes on with, the model and effort chosen, and the id of
 * this opening's start, so a start posted again starts nothing more.
 * @type {{ options: { kind: "reading" } | { kind: "read", options: Options } | { kind: "failed", why: string }, where: Where | null, listing: boolean, query: string, resume: string | null, pastAll: boolean, card: { project: string, title: string, id?: string } | null, takeFrom: string | null, model: string, effort: string, startId: string, opening: number }}
 */
const view = { options: { kind: "reading" }, where: null, listing: false, query: "", resume: null, pastAll: false, card: null, takeFrom: null, model: "", effort: "", startId: "", opening: 0 };

/** The window's boxes: a new session's message, and one per card it goes on with (which opens written). */
// A new session's box shows whenever the window opens again; a card's, while the card can be continued: once it
// is renamed, done or gone, what was typed for it waits as unsent text.
const draftKey = draftKind("start", { open: (rest) => rest === "new" || continuable(rest), about: () => TEXT.start.draft });

/**
 * Whether the card a draft's key names (`card:<project>/<title>`) is on its board in progress or waiting;
 * undefined while its board is not read. @param {string} rest @returns {boolean | undefined}
 */
function continuable(rest) {
  const at = /^card:([^/]+)\/(.*)$/s.exec(rest);
  if (!at) return false;
  const board = data.boards.find((b) => b.project === at[1]);
  if (!board || !("columns" in board)) return undefined;
  return board.columns.some((c) => (c.name === "Doing" || c.name === "Waiting") && c.cards.some((card) => card.title === at[2]));
}
const keyOf = () => draftKey(view.card ? `card:${view.card.project}/${view.card.title}` : "new");
const continueText = () => (view.card ? TEXT.start.continueWith(view.card.title, view.card.id) : "");
/** What the box holds: its draft, else the text it opens on (a box emptied by hand holds nothing). */
const messageOf = () => draftOf(keyOf())?.text ?? continueText();

/**
 * The sessions started from this page, until each shows on the desk: its project, its first words, its tmux
 * window and when it was started. @type {Map<string, { project: string, title: string, window: string, at: number }>}
 */
const starting = new Map();

/** The top bar's button: «New session», a «+» alone on the phone. */
export function newSessionButton() {
  return h("button", { class: "secondary", id: "new-session", "aria-label": TEXT.start.open, title: TEXT.start.open, "aria-haspopup": "dialog", onclick: () => openStart({}) }, icon("plus"), h("span", { class: "lbl" }, TEXT.start.open));
}

/** A project's menu item: the window with the project chosen. @param {string} project @param {() => void} close the menu */
export function startHereButton(project, close) {
  // A project the desk knows only by its board has no folder to start in.
  if (projectPlace(project) === null) return null;
  return h("button", { class: "menu-item", "data-key": "start-here", "aria-haspopup": "dialog", onclick: () => (close(), openStart({ project })) }, TEXT.start.here);
}

/** «Continue» on a card no live session holds: a new session that takes it, its message written. @param {string} project @param {{ title: string, id?: string }} card */
export function continueButton(project, { title, id }) {
  return h("div", { class: "wt-actions", "data-key": "continue" }, h("button", { class: "secondary", "aria-haspopup": "dialog", onclick: () => openStart({ project, card: { project, title, ...(id === undefined ? {} : { id }) } }) }, TEXT.start.continueLabel), h("small", { class: "muted" }, TEXT.start.continueHint));
}

/**
 * Opens the window: on `project` when one is given or the filter holds only one, on its card for «Continue»; the
 * card's lock passes from session `takeFrom` to the new session as it starts («Continue in a new session»).
 * @param {{ project?: string, card?: { project: string, title: string, id?: string }, takeFrom?: string }} how
 */
export function openStart({ project, card, takeFrom }) {
  closeWindows(d);
  const chosen = project ?? (ui.projects.size === 1 ? [...ui.projects][0] : undefined);
  const where = chosen === undefined ? null : projectPlace(chosen);
  Object.assign(view, { options: { kind: "reading" }, where, listing: where === null, query: "", resume: null, pastAll: false, card: card ?? null, takeFrom: takeFrom ?? null, model: "", effort: "", startId: crypto.randomUUID(), opening: view.opening + 1 });
  draw();
  if (!d.open) d.showModal();
  void readOptions(view.opening);
}

/** @param {number} opening */
async function readOptions(opening) {
  /** @type {typeof view.options} */
  let read;
  try {
    read = { kind: "read", options: optionsOf(await postJson("/api/start/options")) };
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError || error instanceof TypeError)) throw error;
    read = { kind: "failed", why: error.message };
  }
  if (opening !== view.opening || !d.open) return;
  view.options = read;
  draw();
}

/** What the desk answered, checked as far as the window reads it. @param {unknown} v @returns {Options} */
function optionsOf(v) {
  const o = /** @type {Partial<Options>} */ (typeof v === "object" && v !== null ? v : {});
  const choices = (/** @type {unknown} */ c) => Array.isArray(c) && c.every((x) => typeof x?.id === "string" && typeof x?.label === "string");
  const tools = Array.isArray(o.tools) ? o.tools : null;
  if (!tools || !tools.every((t) => typeof t?.adapter === "string" && typeof t.tool === "string" && choices(t.models) && choices(t.efforts) && typeof t.defaults === "object" && t.defaults !== null) || !Array.isArray(o.places) || typeof o.scratch?.path !== "string" || typeof o.root !== "string") {
    throw new TypeError("the desk answered what can be started with something that does not read as it");
  }
  return /** @type {Options} */ (o);
}

/** The window again, when it is open: what it shows changes with the desk (sessions starting and ending). */
export function renderStart() {
  if (d.open) draw();
}

/** An open project as a place: its main folder, from its scan or else its latest session; none for a project known only by its board. @param {string} name @returns {Where | null} */
function projectPlace(name) {
  const scan = data.projects.find((p) => p.name === name);
  const latest = [...data.sessions].filter((s) => s.project.name === name).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const dir = scan?.dir ?? latest?.project.dir;
  return dir === undefined ? null : { path: dir, name, project: name };
}

/** The tool a start goes to: the one that recorded the conversation resumed, else the first the desk offers. @param {Options} o */
function toolOf(o) {
  const past = view.resume ? S(view.resume) : undefined;
  return (past ? o.tools.find((t) => t.tool === past.provider) : o.tools[0]) ?? null;
}

/** How a folder is said: under ~ when it is in the home folder the projects folder is in. @param {string} folder @param {string} root */
function shown(folder, root) {
  const home = root.replace(/\/Projects$/, "");
  return home && folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
}

function draw() {
  const t = TEXT.start;
  const o = view.options.kind === "read" ? view.options.options : null;
  const tool = o && toolOf(o);
  if (tool && !tool.models.some((m) => m.id === view.model)) view.model = "";
  if (tool && !tool.efforts.some((e) => e.id === view.effort)) view.effort = "";
  keepTake(d);
  patch(
    d,
    dialogHead(d, null, t.title),
    h(
      "div",
      { class: "dbody st-body", "data-key": "body" },
      h("section", { class: "st-part", "data-key": "where" }, h("h4", { class: "cw-h" }, t.where), whereField(o), view.listing ? whereList(o) : null),
      view.card ? h("section", { class: "st-part", "data-key": "card" }, h("h4", { class: "cw-h" }, t.card), h("p", { class: "st-card" }, codePointMarks(view.card.title))) : null,
      !view.listing && view.where?.project ? pastPart(view.where.project, o) : null,
      h("section", { class: "st-part", "data-key": "message" }, h("h4", { class: "cw-h" }, t.message), messageBox()),
      view.options.kind === "failed" ? h("p", { class: "bad", "data-key": "failed" }, t.unreadable(view.options.why)) : null,
      view.options.kind === "reading" ? h("p", { class: "muted", "data-key": "reading" }, t.reading) : null,
      o && !tool ? h("p", { class: "bad", "data-key": "no-tool" }, t.noTool) : null,
      o && tool ? choicesRow(tool) : null,
      o && tool ? startRow(o, tool) : null,
    ),
  );
}

/** The chosen place, or the prompt to choose one; a click opens or closes the list. @param {Options | null} o */
function whereField(o) {
  const t = TEXT.start;
  const w = view.where;
  const toggle = () => {
    view.listing = !view.listing;
    view.query = "";
    draw();
    if (view.listing) d.querySelector("input")?.focus();
  };
  return h(
    "button",
    { class: "st-where", "data-key": "where-field", "aria-expanded": String(view.listing), onclick: toggle },
    w ? [h("span", { class: "st-name" }, w.project ? projectMark(w.project) : codePointMarks(w.name)), h("small", {}, o ? shown(w.path, o.root) : w.path)] : h("span", { class: "muted" }, t.choose),
    icon(view.listing ? "chevUp" : "chevDown"),
  );
}

/** The list of places: open projects, other folders of ~/Projects, then «Nothing in particular»; a search narrows it. @param {Options | null} o */
function whereList(o) {
  const t = TEXT.start;
  const q = view.query.trim().toLowerCase();
  const hits = (/** @type {string} */ name) => !q || name.toLowerCase().includes(q);
  const projects = projectNames().flatMap((name) => {
    const at = projectPlace(name);
    return at && hits(name) ? [at] : [];
  });
  const openDirs = new Set(projects.map((p) => p.path));
  const folders = (o?.places ?? []).filter((p) => !openDirs.has(p.path) && p.path !== o?.scratch.path && hits(p.name));
  const shownFolders = q ? folders : folders.slice(0, FOLDERS_SHOWN);
  /** @param {Where} w @param {import("./dom.js").Child} name @param {string} sub @param {boolean} [off] */
  const row = (w, name, sub, off = false) =>
    h("button", { class: `menu-item st-row${view.where?.path === w.path ? " on" : ""}`, "data-key": `w-${w.path}`, disabled: off, onclick: () => choose(w) }, h("span", { class: "st-name" }, name), h("small", {}, sub));
  const scratch = o && hits(t.nothing) ? o.scratch : null;
  return h(
    "div",
    { class: "st-list", "data-key": "list" },
    h("input", { class: "arch-filter st-search", type: "search", placeholder: t.search, "aria-label": t.search, autocomplete: "off", "data-key": "search", oninput: searched }),
    projects.length ? [h("div", { class: "menu-h", "data-key": "h-open" }, t.openProjects), projects.map((p) => row(p, projectMark(p.name), t.running(data.sessions.filter((s) => s.project.name === p.name && isLive(s)).length, branchOf(p.name))))] : null,
    shownFolders.length ? [h("div", { class: "menu-h", "data-key": "h-folders" }, t.otherFolders), shownFolders.map((p) => row(p, codePointMarks(p.name), t.notOpen))] : null,
    !q && folders.length > FOLDERS_SHOWN ? h("small", { class: "muted st-more", "data-key": "more" }, t.more(folders.length - FOLDERS_SHOWN)) : null,
    scratch ? [h("div", { class: "menu-h", "data-key": "h-nothing" }, t.nothing), row({ path: scratch.path, name: "scratch" }, "scratch", scratch.exists ? t.scratch(shown(scratch.path, o?.root ?? "")) : t.noScratch(shown(scratch.path, o?.root ?? "")), !scratch.exists)] : null,
    q && !projects.length && !folders.length && !scratch ? h("p", { class: "muted", "data-key": "none" }, t.noMatch(view.query.trim())) : null,
  );
}

/** The branch the project's main folder is on, from its last scan. @param {string} name */
const branchOf = (name) => data.projects.find((p) => p.name === name)?.worktrees.find((w) => w.main)?.branch;

/** @param {Event} e */
function searched(e) {
  if (!(e.currentTarget instanceof HTMLInputElement)) return;
  view.query = e.currentTarget.value;
  draw();
}

/** @param {Where} w */
function choose(w) {
  Object.assign(view, { where: w, listing: false, query: "", resume: null, pastAll: false });
  draw();
  d.querySelector(".st-msg")?.querySelector("textarea")?.focus();
}

/**
 * The project's last conversations that ended, the latest first, each to resume (a second tap goes back to a new
 * one); only those a tool on the desk recorded. @param {string} project @param {Options | null} o
 */
function pastPart(project, o) {
  const t = TEXT.start;
  const tools = new Set((o?.tools ?? []).map((x) => x.tool));
  const past = data.sessions
    .filter((s) => s.project.name === project && !isLive(s) && tools.has(s.provider))
    .sort((a, b) => (leftSince(b) ?? b.updatedAt).localeCompare(leftSince(a) ?? a.updatedAt));
  if (past.length === 0) return null;
  const listed = view.pastAll ? past : past.slice(0, PAST_SHOWN);
  /** @param {Session} s */
  const row = (s) => {
    const on = view.resume === s.id;
    const facts = [t.ended(ago(leftSince(s) ?? s.updatedAt)), metricsOf(s.id)?.branch ?? s.project.worktree?.split("/").at(-1)].filter(Boolean).join(" · ");
    return h("button", { class: `menu-item st-row${on ? " on" : ""}`, "data-key": `r-${s.id}`, "aria-pressed": String(on), onclick: () => ((view.resume = on ? null : s.id), draw()) }, h("span", { class: "st-name" }, codePointMarks(sessionName(s))), h("small", {}, facts));
  };
  return h(
    "section",
    { class: "st-part", "data-key": "past" },
    h("h4", { class: "cw-h" }, t.resumeOne(project)),
    h("div", { class: "st-list" }, listed.map(row)),
    !view.pastAll && past.length > PAST_SHOWN ? h("button", { class: "linkish", "data-key": "past-more", onclick: () => ((view.pastAll = true), draw()) }, t.moreSessions) : null,
  );
}

/** The first message's box, with the desk's mic, kept as a draft on this device until it is sent. */
function messageBox() {
  const t = TEXT.start;
  const key = keyOf();
  const placeholder = view.resume ? t.optional : t.placeholder;
  /** @type {HTMLTextAreaElement} */
  let box = h("textarea", { "data-key": key, rows: 3, placeholder, "aria-label": t.message, oninput: (e) => (e.currentTarget instanceof HTMLTextAreaElement && fitBox(e.currentTarget), draw()) });
  bindDraft(box, key, continueText());
  onKept(box, (live) => (box = live));
  const bytes = new TextEncoder().encode(messageOf()).length;
  return h(
    "div",
    { class: "answer st-msg", "data-key": `msg-${key}` },
    h("div", { class: "compose" }, box, h("div", { class: "send-col" }, recordingRow(key) ?? micButton(key, view.resume ?? "", false))),
    bytes > START_MESSAGE_MAX_BYTES ? h("span", { class: "send-hint bad", "data-key": "long" }, t.long(bytes, START_MESSAGE_MAX_BYTES)) : null,
  );
}

/**
 * The model and the effort, first as the tool is configured: that option ("" here, nothing sent) names the
 * default its settings give, or none when they name none of the list. @param {Tool} tool
 */
function choicesRow(tool) {
  const t = TEXT.start;
  /** @param {string} label @param {Choice[]} choices @param {string | undefined} configured @param {string} value @param {(v: string) => void} set */
  const select = (label, choices, configured, value, set) => {
    const named = choices.find((c) => c.id === configured);
    const options = [{ id: "", label: named ? t.configured(named.label) : t.asConfigured }, ...choices.filter((c) => c !== named)];
    return h(
      "label",
      { class: "st-choice" },
      h("span", { class: "muted" }, label),
      h("select", { "aria-label": label, "data-key": label, onchange: (e) => (e.currentTarget instanceof HTMLSelectElement && set(e.currentTarget.value), draw()) }, options.map((c) => h("option", { value: c.id, selected: c.id === value }, c.label))),
    );
  };
  return h(
    "div",
    { class: "st-choices", "data-key": "choices" },
    select(t.model, tool.models, tool.defaults.model, view.model, (v) => (view.model = v)),
    select(t.effort, tool.efforts, tool.defaults.effort, view.effort, (v) => (view.effort = v)),
  );
}

/** What will happen, always in view, and Start (or Resume), which a second click confirms. @param {Options} o @param {Tool} tool */
function startRow(o, tool) {
  const t = TEXT.start;
  const w = view.where;
  const past = view.resume ? S(view.resume) : undefined;
  const message = messageOf();
  const bytes = new TextEncoder().encode(message).length;
  const name = past ? past.project.name : (w?.project ?? w?.name ?? "");
  const what = past ? t.whatResume(tool.tool, sessionName(past)) : w ? t.what(tool.tool, shown(w.path, o.root)) : "";
  const ready = (past !== undefined || (w !== null && message.trim() !== "")) && bytes <= START_MESSAGE_MAX_BYTES;
  const label = past ? t.resume : t.start;
  const act = () => start(tool, w, past, message, name);
  return h(
    "div",
    { class: "st-go", "data-key": "go" },
    h("small", { class: "muted st-what", "data-key": "what" }, what),
    ready ? armedButton({ key: `start ${view.startId}`, id: "start", text: label, ask: past ? t.resumeAsk(name) : t.startAsk(name), act, redraw: draw, cls: "primary" }) : h("button", { class: "primary", "data-key": "start", disabled: true }, label),
  );
}

/**
 * Asks the desk to start: what was chosen here, never a command. Once started the window closes, its draft goes,
 * and the bar says where it runs, with the way to it once it shows on the desk.
 * @param {Tool} tool @param {Where | null} w @param {Session | undefined} past @param {string} message @param {string} name
 */
async function start(tool, w, past, message, name) {
  const key = keyOf();
  // A model or effort only as changed here: untouched, the tool runs with its own settings. The card's lock passes
  // only to a session started in its project: started elsewhere, it goes on with the card's words alone.
  const takes = view.takeFrom !== null && view.card?.id !== undefined && w?.project === view.card.project;
  const body = { adapter: tool.adapter, startId: view.startId, ...(view.model ? { model: view.model } : {}), ...(view.effort ? { effort: view.effort } : {}), message, ...(past ? { resume: past.id } : { folder: w?.path, ...(takes ? { takeFrom: view.takeFrom, card: view.card?.id } : {}) }) };
  // A refusal says why under the button; the desk keeps it in no error log, it is the page's to show.
  const answer = /** @type {{ sessionId?: unknown, window?: unknown }} */ (await postShown("/api/start", body, [400]));
  const sid = typeof answer.sessionId === "string" && ID.test(answer.sessionId) ? answer.sessionId : null;
  const window = typeof answer.window === "string" ? answer.window : "";
  if (sid === null) throw new TypeError("the desk started a session but did not say its id");
  dropDraft(key);
  starting.set(sid, { project: name, title: message.split("\n")[0]?.slice(0, 60) || TEXT.start.starting, window, at: Date.now() });
  setTimeout(() => page.render(), STARTING_MS + 100);
  setTimeout(() => page.render(), STARTING_KEPT_MS + 100);
  d.close();
  showBar({ key: `started-${sid}`, head: TEXT.start.started(name), detail: TEXT.start.inWindow(window), go: { label: TEXT.start.goTo, ready: () => S(sid) !== undefined && isLive(/** @type {Session} */ (S(sid))), act: () => openSession(sid) } });
}

/**
 * The sessions of `project` started from this page and not on the desk yet: «Starting…» with their first words,
 * or, past STARTING_MS, that they have not started and where to look. @param {string} project
 */
export function startingChips(project) {
  const now = Date.now();
  return [...starting].flatMap(([sid, s]) => {
    const there = S(sid);
    if ((there && isLive(there)) || now - s.at > STARTING_KEPT_MS) {
      starting.delete(sid);
      return [];
    }
    if (s.project !== project) return [];
    const late = now - s.at > STARTING_MS;
    return [h("span", { class: `pv-ses st-starting${late ? " late" : ""}`, "data-key": `starting-${sid}` }, h("b", {}, s.title), h("small", { class: late ? "bad" : "" }, late ? TEXT.start.notStarted(s.window) : TEXT.start.starting))];
  });
}
