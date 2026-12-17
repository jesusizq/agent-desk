// @ts-check
// «Edit file» (owner's decision, step 2): a project's whole board.md in a plain editor in the large window, opened from
// its «⋯» menu; beside it what saving does to each card by its id, as the desk reviews the text at each pause in the
// typing, and the questions an id lost, carried twice or never given asks first, each line asked about marked in the
// text. «Save» waits for every answer, then is sent as every edit of a board is (edits.js), with its one Undo; the
// desk saves only over the text the editor read, and says so when a session changed it meanwhile.
import { closeWindows, codePointMarks, dialog, h, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { sendEdit, unrecordedOr } from "./edits.js";
import { hm } from "./format.js";
import { columnLabel, holderName } from "./moves.js";
import { dialogHead, projectMark } from "./pieces.js";
import { DeskError, getJson, OfflineError, postShown, run } from "./server.js";
import { deskSessions } from "./status.js";

/** @typedef {import("../core/protocol.ts").FileReview} FileReview */
/** @typedef {import("../core/protocol.ts").FileQuestion} FileQuestion */
/** @typedef {import("../core/protocol.ts").FileChange} FileChange */
/** @typedef {import("../core/protocol.ts").FileChoice} FileChoice */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** An answer as the window keeps it: with its line's text, so an edit of that line drops it. @typedef {FileChoice & { text: string }} Answer */
/** What was typed in a project's window and neither saved nor cancelled. @typedef {{ base: string, sha: string, path: string, readAt: number, text: string, choices: Answer[] }} Draft */

const d = dialog("board-file");
/** The pause in the typing after which the desk reviews the text. */
const REVIEW_MS = 250;
const SHA = /^[0-9a-f]{64}$/;

/**
 * What the window holds: the project; board.md as read (`base`, `sha`, `path`, when: `readAt`); the text typed and the
 * developer's answers; the desk's review of that text (`reviewed`, the text it is of), why the text does not read
 * (`bad`), what changed meanwhile once a save found the file changed (`stale`), and the desk's other refusals (`said`).
 * `opening` and `asking` drop the answers of an earlier opening or review.
 * @type {{ project: string, reading: boolean, base: string, sha: string, path: string, readAt: number, text: string,
 *   choices: Answer[], review: FileReview | null, reviewed: string | null, bad: { line: number, why: string } | null,
 *   stale: { at: number, text: string, sha: string, review: FileReview | null } | null, said: string | null,
 *   saving: boolean, opening: number, asking: number }}
 */
const view = { project: "", reading: false, base: "", sha: "", path: "", readAt: 0, text: "", choices: [], review: null, reviewed: null, bad: null, stale: null, said: null, saving: false, opening: 0, asking: 0 };
let pause = 0;
/** Each project's draft: a click beside the window or another window opening keep it, only Cancel and a save drop it. @type {Map<string, Draft>} */
const drafts = new Map();
/** The window closes by Cancel or a save, so its draft goes. */
let dropping = false;

const route = (/** @type {string} */ end) => `/api/boards/${encodeURIComponent(view.project)}/${end}`;
const area = () => d.querySelector("textarea.bf-area");

/** Opens the window on `project`'s board.md, read from the desk as it opens, or on its draft. @param {string} project */
export function openBoardFile(project) {
  closeWindows(d);
  clearTimeout(pause);
  const draft = drafts.get(project);
  Object.assign(view, { project, reading: draft === undefined, base: "", sha: "", path: "", readAt: 0, text: "", choices: [], review: null, reviewed: null, bad: null, stale: null, said: null, saving: false, opening: view.opening + 1 }, draft);
  draw();
  if (!d.open) d.showModal();
  if (draft === undefined) return run(readFile(view.opening));
  // Saved over the text it read only while board.md still is it: a change since is said at its save.
  const box = area();
  if (box instanceof HTMLTextAreaElement) box.value = view.text;
  run(review());
}

// Escape never drops what was typed: only Cancel does.
d.addEventListener("cancel", (e) => {
  if (!view.reading && view.text !== shown(view.base)) e.preventDefault();
});
d.addEventListener("close", () => {
  clearTimeout(pause);
  view.opening++;
  const { project, base, sha, path, readAt, text, choices } = view;
  if (!dropping && sha !== "" && (text !== shown(base) || choices.length > 0)) drafts.set(project, { base, sha, path, readAt, text, choices });
  else drafts.delete(project);
  dropping = false;
});

/** Closes the window, its draft dropped: Cancel, or a save the desk writes. */
function leave() {
  dropping = true;
  d.close();
}

/** @param {number} opening */
async function readFile(opening) {
  try {
    const file = fileOf(await getJson(route("file")));
    if (opening !== view.opening || !d.open) return;
    Object.assign(view, { reading: false, base: file.text, sha: file.sha, path: file.path, readAt: Date.now(), text: shown(file.text) });
    draw();
    const box = area();
    if (box instanceof HTMLTextAreaElement) box.value = view.text;
    await review();
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    if (opening !== view.opening) return;
    Object.assign(view, { reading: false, said: error.message });
    draw();
  }
}

/** What the desk answered for board.md, checked. @param {unknown} v */
function fileOf(v) {
  if (typeof v === "object" && v !== null && "text" in v && typeof v.text === "string" && "sha" in v && typeof v.sha === "string" && SHA.test(v.sha) && "path" in v && typeof v.path === "string") return { text: v.text, sha: v.sha, path: v.path };
  throw new Error(`the desk answered board.md of ${view.project} without its text, sha and path`);
}

/** A text as the editor holds it: a text field keeps "\n" alone, so a board written with "\r\n" is shown with "\n". @param {string} text */
const shown = (text) => text.replace(/\r\n/g, "\n");
/** The text typed as the desk is sent it, with the line endings the file read had. */
const sent = () => (view.base.includes("\r\n") ? view.text.replace(/\n/g, "\r\n") : view.text);
/** The answers as the desk takes them. @returns {FileChoice[]} */
const answers = () => view.choices.map(({ line, id, answer }) => ({ line, id, answer }));

/** The text typed: drawn in the margin at once, reviewed at the next pause. @param {Event} e */
function typed(e) {
  if (!(e.currentTarget instanceof HTMLTextAreaElement)) return;
  const before = view.text.split("\n");
  view.text = e.currentTarget.value;
  // An answer is to its line as it read: once that line changes, or lines come or go above it (moving an
  // identical twin onto its number), the question is asked again.
  const lines = view.text.split("\n");
  let same = 0;
  while (same < lines.length && same < before.length && lines[same] === before[same]) same++;
  const shifted = lines.length !== before.length;
  view.choices = view.choices.filter((c) => lines[c.line - 1] === c.text && (!shifted || c.line <= same));
  view.bad = null;
  view.said = null;
  draw();
  clearTimeout(pause);
  pause = window.setTimeout(() => run(review()), REVIEW_MS);
}

/** Asks the desk what saving the text typed does; an answer to an earlier text is dropped. */
async function review() {
  const asking = ++view.asking;
  const text = view.text;
  const opening = view.opening;
  try {
    const answer = reviewOf(await postShown(route("file-review"), { base: view.base, text: sent(), choices: answers() }, [400]));
    if (asking !== view.asking || opening !== view.opening) return;
    // Kept: the answers to what the text asks, the only ones a save takes.
    view.choices = view.choices.filter((c) => answer.questions.some((q) => q.id === c.id && linesOf(q).includes(c.line)));
    Object.assign(view, { review: answer, reviewed: text, bad: null });
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    if (asking !== view.asking || opening !== view.opening) return;
    const body = error instanceof DeskError ? error.body : {};
    view.reviewed = null;
    if ("line" in body && typeof body.line === "number" && "why" in body && typeof body.why === "string") view.bad = { line: body.line, why: body.why };
    else view.said = error.message;
  }
  if (d.open) draw();
}

/** A review the desk answered, checked as far as the window reads it. @param {unknown} v @returns {FileReview} */
function reviewOf(v) {
  const ok = typeof v === "object" && v !== null && "changes" in v && Array.isArray(v.changes) && "questions" in v && Array.isArray(v.questions);
  if (!ok) throw new Error(`the desk answered the review of ${view.project}'s board.md without its changes and questions`);
  return /** @type {FileReview} */ (v);
}

/** The lines a question is asked on. @param {FileQuestion} q */
const linesOf = (q) => (q.kind === "twin" ? q.lines : [q.line]);
/** Whether a question still waits for its answer. @param {FileQuestion} q */
const open = (q) => (q.kind === "twin" ? q.keeps === undefined : q.answer === undefined);

/** The developer's answer on `line` to question `q`, in place of the one it had. @param {FileQuestion} q @param {number} line @param {FileChoice["answer"]} answer */
function choose(q, line, answer) {
  view.choices = [...view.choices.filter((c) => !(c.id === q.id && linesOf(q).includes(c.line))), { line, id: q.id, answer, text: view.text.split("\n")[line - 1] ?? "" }];
  // Not saveable until the desk reviewed the text with this answer.
  view.reviewed = null;
  draw();
  run(review());
}

/** What the window lets the developer save: a review of the text typed, nothing asked, a text other than the one read or an answer. */
function saveable() {
  const r = view.review;
  return !view.saving && !view.stale && view.bad === null && r !== null && view.reviewed === view.text && r.questions.every((q) => !open(q)) && (view.text !== shown(view.base) || view.choices.length > 0);
}

/**
 * The ids of the cards saving moves, changes, locks or unlocks that a running session holds, before or after: those
 * sessions are told. @param {FileReview} r
 */
const toldIds = (r) =>
  r.changes.flatMap((c) => (c.kind === "changed" && (c.from !== c.to || c.edits.length > 0 || c.locks !== undefined) && [c.locks === undefined ? c.lock : c.locks.was, c.lock].some((l) => l !== undefined && deskSessions.live(l)) ? [c.id] : []));

/** Saves the text typed; the window closes as the desk writes it, so the bar that says it is in view. */
function save() {
  const r = view.review;
  if (!saveable() || r === null) return;
  const t = TEXT.boardFile;
  const project = view.project;
  const told = toldIds(r);
  const n = r.changes.length;
  view.saving = true;
  draw();
  sendEdit(
    {
      kind: "file",
      project,
      body: { sha: view.sha, text: sent(), choices: answers() },
      card: t.title,
      text: TEXT.edits.kinds.file,
      says: () => (_board, unsaid) => ({
        head: t.saved(n),
        detail: unrecordedOr(unsaid, told.length ? t.told(told) : t.nobody),
        undone: (undoUnsaid) => ({ head: t.undone, detail: unrecordedOr(undoUnsaid, told.length ? t.toldBack : TEXT.moves.nobodyWasTold) }),
      }),
      // Closed while it was saving (a click beside it), the window kept the text as a draft: it is saved now.
      lands: () => {
        drafts.delete(project);
        if (d.open) leave();
      },
      // Said in the window, which stays over the page with the text typed.
      refused: (status, why, answered) => {
        if (!d.open) return undefined;
        // Said at once: reading what changed may fail too (the file gone, the desk unreachable).
        if (status === 409) (view.said = why), run(stale());
        else if ("line" in answered && typeof answered.line === "number" && "why" in answered && typeof answered.why === "string") view.bad = { line: answered.line, why: answered.why };
        else view.said = status === 503 ? `${TEXT.edits.busy(project)} ${why}` : why;
        draw();
        return "there";
      },
    },
    () => {
      view.saving = false;
      if (d.open) draw();
    },
  );
}

/** board.md changed since the editor read it: what changed meanwhile, read and reviewed against the text read. */
async function stale() {
  const opening = view.opening;
  const now = fileOf(await getJson(route("file")));
  const changed = reviewOf(await postShown(route("file-review"), { base: view.base, text: now.text, choices: [] }, [400]));
  if (opening !== view.opening || !d.open) return;
  view.stale = { at: Date.now(), text: now.text, sha: now.sha, review: changed };
  view.said = null;
  draw();
}

/** Opens the file as it is now, in place of the text typed, which the developer was told it replaces. */
function openAgain() {
  const s = view.stale;
  if (s === null) return;
  Object.assign(view, { base: s.text, sha: s.sha, readAt: Date.now(), text: shown(s.text), choices: [], review: null, reviewed: null, bad: null, stale: null, said: null });
  const box = area();
  if (box instanceof HTMLTextAreaElement) box.value = view.text;
  draw();
  run(review());
}

function draw() {
  const t = TEXT.boardFile;
  const read = view.readAt ? hm(new Date(view.readAt).toISOString()) : "";
  patch(
    d,
    dialogHead(d, [projectMark(view.project), view.path ? [h("span", { class: "sep" }, "·"), h("code", { class: "bf-path" }, view.path)] : null, read ? [h("span", { class: "sep" }, "·"), t.read(read)] : null], t.title),
    view.reading
      ? h("div", { class: "dbody", "data-key": "reading" }, h("p", { class: "muted" }, view.said ?? t.reading))
      : view.sha === ""
        ? h("div", { class: "dbody", "data-key": "failed" }, h("p", { class: "bad" }, view.said ?? ""))
        : [h("div", { class: "bf-body", "data-key": "body" }, editor(), side()), foot()],
  );
}

/** The text, its lines numbered in the margin and those asked about, new or not read marked: the text field over its mirror. */
function editor() {
  const r = view.reviewed === view.text ? view.review : null;
  /** @type {Map<number, string>} */
  const marks = new Map();
  for (const c of r?.changes ?? []) if (c.kind === "new") marks.set(c.line, "new");
  for (const q of r?.questions ?? []) for (const l of linesOf(q)) marks.set(l, "ask");
  if (view.bad) marks.set(view.bad.line, "bad");
  const lines = view.text.split("\n");
  return h(
    "div",
    { class: "bf-text", "data-key": "text" },
    h(
      "div",
      { class: "bf-wrap" },
      h("div", { class: "bf-lines", "aria-hidden": "true" }, lines.map((line, i) => h("div", { class: `bf-l${marks.has(i + 1) ? ` ${marks.get(i + 1)}` : ""}` }, h("span", { class: "bf-n num" }, String(i + 1)), h("span", { class: "bf-t" }, line)))),
      h("textarea", { class: "bf-area", spellcheck: "false", autocapitalize: "off", autocomplete: "off", wrap: "soft", "aria-label": TEXT.boardFile.title, oninput: typed }),
    ),
  );
}

/** Beside the text: what changed meanwhile once a save found the file changed, what saving does, and the questions. */
function side() {
  const t = TEXT.boardFile;
  const r = view.review;
  const current = r !== null && view.reviewed === view.text;
  const asked = r?.questions ?? [];
  const s = view.stale;
  return h(
    "aside",
    // Busy until the desk reviewed the text typed and the answers given.
    { class: "bf-side", "data-key": "side", "aria-busy": String(!current && view.bad === null && view.said === null) },
    s
      ? h(
          "section",
          { class: "bf-stale", "data-key": "stale", role: "status" },
          h("p", {}, h("b", {}, t.changed(hm(new Date(s.at).toISOString())))),
          h("h4", { class: "bf-h" }, t.theyChanged),
          changeList(s.review?.changes ?? []),
          h("button", { class: "secondary", onclick: openAgain }, t.openAgain),
          h("small", { class: "muted" }, " ", t.openAgainNote),
        )
      : null,
    h("h4", { class: "bf-h" }, t.saving, current && r.changes.length ? h("span", { class: "chip num" }, String(r.changes.length)) : null),
    r === null ? h("p", { class: "muted" }, t.reviewing) : r.changes.length ? changeList(r.changes) : h("p", { class: "muted" }, view.text === shown(view.base) ? t.nothing : t.outside),
    asked.map(question),
  );
}

/** What saving does, a line per card; a card deleted that was written without an id shows none. @param {FileChange[]} changes */
const changeList = (changes) =>
  h("ul", { class: "plain bf-changes" }, changes.map((c, i) => {
    const id = c.kind === "new" ? undefined : c.id;
    return h("li", { class: "bf-c", "data-key": `c-${i}-${id ?? c.title}` }, id === undefined && c.kind !== "new" ? null : h("code", { class: "bf-id" }, id === undefined ? TEXT.boardFile.newTag : `#${id}`), h("span", {}, codePointMarks(changeText(c))));
  }));

/** One card's line of what saving does. @param {FileChange} c */
function changeText(c) {
  const t = TEXT.boardFile;
  if (c.kind === "new") return t.isNew(c.title);
  if (c.kind === "back") return t.back(c.title);
  if (c.kind === "deleted") return t.deleted(c.title);
  /** @type {string[]} */
  const parts = [];
  /** @type {Map<string, number>} */
  const subtasks = new Map();
  for (const e of c.edits) {
    if (e.what === "renamed") parts.push(t.renamed(e.now));
    else if (e.what === "waits") parts.push(t.waits(e.now));
    else subtasks.set(e.what, (subtasks.get(e.what) ?? 0) + 1);
  }
  if (c.from !== c.to) parts.push(t.moved(columnLabel(c.to)));
  if (c.locks !== undefined) parts.push(t.locked(c.locks.now === undefined ? undefined : holderName(c.locks.now)));
  if (c.reordered) parts.push(t.reordered);
  if (c.lines) parts.push(t.lines);
  const words = /** @type {[keyof typeof t.subtasks, number][]} */ ([...subtasks]);
  if (words.length) parts.push(words.map(([what, n], i) => (i === 0 ? `${t.subtask(n)} ${t.subtasks[what]}` : `${n} ${t.subtasks[what]}`)).join(", "));
  return parts.join("; ");
}

/** A question saving asks, its answers as buttons, the one given pressed. @param {FileQuestion} q */
function question(q) {
  const t = TEXT.boardFile;
  /** @param {string} label @param {number} line @param {FileChoice["answer"]} answer @param {boolean} pressed */
  const option = (label, line, answer, pressed) => h("button", { class: "secondary bf-opt", "aria-pressed": String(pressed), onclick: () => choose(q, line, answer) }, label);
  const [said, options] =
    q.kind === "twin"
      ? [t.twin(q.id, q.lines), q.lines.map((l) => option(t.keeps(l, q.id), l, "keep", q.keeps === l))]
      : q.kind === "lost"
        ? [t.lost(q.line, q.id, q.title), [option(t.itIs(q.id), q.line, "id", q.answer === "id"), option(t.newCard, q.line, "new", q.answer === "new")]]
        : [q.archived ? t.archived(q.id, q.line) : t.foreign(q.id, q.line), [option(t.partOfTitle, q.line, "title", q.answer === "title"), option(t.removeIt, q.line, "remove", q.answer === "remove")]];
  return h(
    "section",
    { class: `bf-q${open(q) ? "" : " done"}`, "data-key": `q-${q.kind}-${q.id}-${linesOf(q)[0]}` },
    h("span", { class: "chip you" }, t.needsYou),
    h("p", {}, codePointMarks(said)),
    h("div", { class: "bf-opts" }, options),
  );
}

/** The window's foot: why it cannot save yet, Cancel and «Save N changes». */
function foot() {
  const t = TEXT.boardFile;
  const r = view.review;
  const waiting = r?.questions.filter(open).length ?? 0;
  const why = view.bad ? t.unreadable(view.bad.line, view.bad.why) : (view.said ?? (waiting ? t.answer(waiting) : null));
  return h(
    "div",
    { class: "bf-foot", "data-key": "foot" },
    h("span", { class: `bf-why${view.bad || view.said ? " bad" : ""}`, role: "status" }, why === null ? null : codePointMarks(why), !view.bad && !view.said && waiting ? h("span", { class: "chip you num" }, String(waiting)) : null),
    h("button", { class: "secondary", onclick: leave }, t.cancel),
    h("button", { class: "primary bf-save", disabled: !saveable(), onclick: save }, t.save(r?.changes.length ?? 0)),
  );
}
