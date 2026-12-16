// @ts-check
// A card's note on the page, read from the desk when its window shows it (the note lives beside the board, not
// in the desk's state): its next step on top, with its age and the work since the note; the note whole when
// nobody holds the card, folded to one line while a live session does. And the project's note, opened from the
// project's menu, each item deletable. Every text is a session's, drawn as plain text.
import { armedButton } from "./control.js";
import { closeWindows, dialog, h } from "./dom.js";
import { ago } from "./format.js";
import { CARD_NOTE, PROJECT_NOTE } from "./note-rules.js";
import { dialogHead } from "./pieces.js";
import { DeskError, getJson, OfflineError, post, run } from "./server.js";
import { data } from "./state.js";
import { TEXT } from "./text.js";

/** @typedef {import("./dom.js").Child} Child */
/** @typedef {{ text: string, at: string, session?: string }} Entry */
/** @typedef {{ rev: number, at: string, session?: string, texts: Record<string, Entry>, lists: Record<string, Entry[]> }} Note */
/** @typedef {{ at: string, turns: number, commits?: number, lines: number, same: boolean }} Since */
/** @typedef {{ kind: "reading" } | { kind: "read", note: Note | null, since: Since | null } | { kind: "failed", why: string }} Read */

/** The keys of a card's note's sections and of a project's, in order. */
const CARD_SECTIONS = CARD_NOTE.map((s) => s.key);
const PROJECT_SECTIONS = PROJECT_NOTE.map((s) => s.key);
/** Each section's heading, by key (Verify and Pitfalls are in both). */
const HEADINGS = /** @type {Map<string, string>} */ (new Map([...CARD_NOTE, ...PROJECT_NOTE].map((s) => [s.key, s.heading])));

/** Each card's note as last read, by `project#id`, with the version of the board and holder it was read at. @type {Map<string, { version: string, read: Read }>} */
const notes = new Map();
/** The cards whose folded note the developer opened. @type {Set<string>} */
const unfolded = new Set();

/** @param {unknown} v @returns {v is Entry} */
const isEntry = (v) => typeof v === "object" && v !== null && "text" in v && typeof v.text === "string" && "at" in v && typeof v.at === "string";
/** A note as the desk answered it, checked as far as the page reads it; null for none. @param {unknown} v @returns {Note | null} */
function noteOf(v) {
  if (v === null || typeof v !== "object" || !("texts" in v) || !("lists" in v) || !("at" in v) || typeof v.at !== "string") return null;
  const texts = typeof v.texts === "object" && v.texts !== null ? Object.fromEntries(Object.entries(v.texts).filter(([, e]) => isEntry(e))) : {};
  const lists = typeof v.lists === "object" && v.lists !== null ? Object.fromEntries(Object.entries(v.lists).filter(([, l]) => Array.isArray(l)).map(([k, l]) => [k, /** @type {unknown[]} */ (l).filter(isEntry)])) : {};
  return { rev: "rev" in v && typeof v.rev === "number" ? v.rev : 0, at: v.at, texts, lists };
}
/** @param {unknown} v @returns {Since | null} */
function sinceOf(v) {
  if (v === null || typeof v !== "object" || !("turns" in v) || typeof v.turns !== "number" || !("lines" in v) || typeof v.lines !== "number" || !("at" in v) || typeof v.at !== "string") return null;
  return { at: v.at, turns: v.turns, lines: v.lines, same: "same" in v && v.same === true, ...("commits" in v && typeof v.commits === "number" ? { commits: v.commits } : {}) };
}

/** @param {string} project @param {string} id @param {string} version @param {() => void} redraw */
async function readNote(project, id, version, redraw) {
  const key = `${project}#${id}`;
  /** @type {Read} */
  let read;
  try {
    const v = /** @type {Record<string, unknown>} */ (await getJson(`/api/boards/${encodeURIComponent(project)}/cards/${encodeURIComponent(id)}/note`));
    read = { kind: "read", note: noteOf(v.note), since: sinceOf(v.since) };
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    read = { kind: "failed", why: error.message };
  }
  if (notes.get(key)?.version !== version) return;
  notes.set(key, { version, read });
  redraw();
}

/** What a section is called. @param {string} key */
const heading = (key) => HEADINGS.get(key) ?? key;
/** Who wrote an entry and when. @param {Entry} e */
const stampOf = (e) => TEXT.notes.by(ago(e.at), e.session);

/** The newest entry of a section. @param {Note} note @param {string} key @returns {Entry | undefined} */
function newest(note, key) {
  const text = note.texts[key];
  if (text) return text;
  return (note.lists[key] ?? []).reduce((/** @type {Entry | undefined} */ n, i) => (n === undefined || i.at > n.at ? i : n), undefined);
}

/** A section's body: its text, or its items. @param {Note} note @param {string} key */
function sectionBody(note, key) {
  const text = note.texts[key];
  if (text) return h("p", { class: "nt-text" }, text.text);
  return h("ul", { class: "nt-list" }, (note.lists[key] ?? []).map((i) => h("li", {}, i.text)));
}

/** How the work since the note reads. @param {Since | null} since */
function sinceText(since) {
  if (since === null) return null;
  return since.same ? TEXT.notes.nothingSince : TEXT.notes.workSince(since.turns, since.commits, since.lines);
}

/**
 * The note of card `id` of `project`, for the card's window: read from the desk when shown or when the board or its
 * holder's turn moved on (`version`). The next step on top; the rest whole when nobody holds the card (`live`
 * false), else one line that opens it. @param {string} project @param {string} id @param {boolean} live @param {string} version @param {() => void} redraw
 */
export function cardNote(project, id, live, version, redraw) {
  const key = `${project}#${id}`;
  const held = notes.get(key);
  if (held?.version !== version) {
    notes.set(key, { version, read: held?.read ?? { kind: "reading" } });
    run(readNote(project, id, version, redraw));
  }
  const read = notes.get(key)?.read ?? { kind: "reading" };
  const t = TEXT.notes;
  // Read in a moment: nothing drawn meanwhile, so the window does not flash a line it takes back.
  if (read.kind === "reading") return null;
  if (read.kind === "failed") return h("section", { class: "cw-part nt", "data-key": "note" }, h("p", { class: "cw-why" }, t.failed(read.why)));
  const { note, since } = read;
  // A live session writes it as it goes: until then its window says nothing of it.
  if (note === null && live) return null;
  if (note === null) return h("section", { class: "cw-part nt", "data-key": "note" }, h("h4", { class: "cw-h" }, t.title), h("p", { class: "muted" }, t.none));
  const next = note.texts.next;
  const rest = CARD_SECTIONS.filter((k) => k !== "next" && newest(note, k) !== undefined);
  const open = !live || unfolded.has(key);
  const toggle = () => {
    if (unfolded.has(key)) unfolded.delete(key);
    else unfolded.add(key);
    redraw();
  };
  return h(
    "section",
    { class: "cw-part nt", "data-key": "note" },
    next ? h("div", { class: "nt-next", "data-key": "next" }, h("h4", { class: "cw-h" }, heading("next")), h("p", { class: "nt-text" }, next.text), h("small", { class: "muted" }, [t.written(ago(note.at)), sinceText(since)].filter(Boolean).join(" · "))) : null,
    rest.length === 0
      ? null
      : live
        ? h("button", { class: "nt-fold", "data-key": "fold", "aria-expanded": String(open), onclick: toggle }, t.folded(rest.length, ago(newest(note, rest[0] ?? "")?.at ?? note.at)))
        : h("h4", { class: "cw-h" }, t.whole(rest.length)),
    open ? rest.map((k) => h("div", { class: "nt-sec", "data-key": `sec-${k}` }, h("h5", {}, heading(k), h("span", { class: "muted" }, stampOf(newest(note, k) ?? { text: "", at: note.at }))), sectionBody(note, k))) : null,
  );
}

// ── The project's note ─────────────────────────────────────────────────

const d = dialog("project-note");
/** The window's project and its note as read. @type {{ project: string, read: Read, opening: number }} */
const view = { project: "", read: { kind: "reading" }, opening: 0 };

/** «Project note», in a project's menu: opens its note. @param {string} project @param {() => void} before */
export function projectNoteButton(project, before) {
  return h("button", { class: "menu-item", "data-key": "project-note", "aria-haspopup": "dialog", onclick: () => (before(), openProjectNote(project)) }, TEXT.notes.project);
}

/** @param {string} project */
function openProjectNote(project) {
  closeWindows(d);
  const opening = view.opening + 1;
  Object.assign(view, { project, read: { kind: "reading" }, opening });
  drawProjectNote();
  if (!d.open) d.showModal();
  run(readProjectNote(project, opening));
}

/** @param {string} project @param {number} opening */
async function readProjectNote(project, opening) {
  /** @type {Read} */
  let read;
  try {
    const v = /** @type {Record<string, unknown>} */ (await getJson(`/api/boards/${encodeURIComponent(project)}/note`));
    read = { kind: "read", note: noteOf(v.note), since: null };
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    read = { kind: "failed", why: error.message };
  }
  if (opening !== view.opening || !d.open) return;
  view.read = read;
  drawProjectNote();
}

function drawProjectNote() {
  const t = TEXT.notes;
  const { project, read } = view;
  const body =
    read.kind === "reading"
      ? h("p", { class: "muted" }, t.reading)
      : read.kind === "failed"
        ? h("p", { class: "cw-why" }, t.failed(read.why))
        : read.note === null || PROJECT_SECTIONS.every((k) => (read.note?.lists[k] ?? []).length === 0)
          ? h("p", { class: "muted" }, t.projectNone)
          : PROJECT_SECTIONS.map((k) => {
              const items = read.note?.lists[k] ?? [];
              if (items.length === 0) return null;
              return h(
                "section",
                { class: "nt-sec", "data-key": `sec-${k}` },
                h("h4", { class: "cw-h" }, heading(k)),
                h(
                  "ul",
                  { class: "nt-list" },
                  items.map((i) =>
                    h(
                      "li",
                      { "data-key": `${k} ${i.at} ${i.text}` },
                      h("span", { class: "nt-item" }, i.text),
                      h("small", { class: "muted" }, stampOf(i)),
                      armedButton({ key: `note ${project} ${k} ${i.at} ${i.text}`, id: "remove", text: t.remove, ask: t.removeAsk, cls: "secondary nt-remove", redraw: drawProjectNote, act: () => removeItem(project, k, i) }),
                    ),
                  ),
                ),
              );
            });
  d.replaceChildren(dialogHead(d, project, t.projectTitle), h("div", { class: "dbody nt-project" }, body));
}

/** Removes an item as the window showed it, then reads the note again. @param {string} project @param {string} section @param {Entry} item */
async function removeItem(project, section, item) {
  await post(`/api/boards/${encodeURIComponent(project)}/note/remove`, { section, text: item.text, at: item.at });
  if (view.project === project && d.open) run(readProjectNote(project, view.opening));
}

/**
 * The version a card's note is read at: the board's last write, when the note was last written (a write from a
 * file changes no board), and its holder's last turn end. @param {string} project @param {string} id @param {string | undefined} turnEndedAt
 */
export function noteVersion(project, id, turnEndedAt) {
  const board = data.boards.find((b) => b.project === project);
  const written = board !== undefined && "notes" in board ? board.notes[id] : undefined;
  return `${board && "updatedAt" in board ? board.updatedAt : ""}|${written ?? ""}|${turnEndedAt ?? ""}`;
}
