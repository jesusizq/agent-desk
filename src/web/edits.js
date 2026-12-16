// @ts-check
// The developer's edits of a board, whatever their kind (a move's is made by moves.js, an add's by adds.js, a
// delete's by deletes.js, an archive's and a restore's by archive.js): each is sent to the desk, which answers with the board as written, drawn at once,
// and the bar says what it did, with its Undo.
import { byId, codePointMarks, dialog, h, icon, patch, topDialog } from "./dom.js";
import { TEXT } from "./text.js";
import { COLUMN_ORDER, isCard, UNDO_MS } from "./board-status.js";
import { CARD_ID } from "./board-rules.js";
import { DeskError, OfflineError, postShown, refresh, run } from "./server.js";
import { page, putBoard, readBoard } from "./state.js";

/** @typedef {import("../core/protocol.ts").BoardView} BoardView */
/** @typedef {import("./board-status.js").CardRef} CardRef */

/** What the bar says in one line. @typedef {{ head: string, detail: string }} Line */
/** What the bar says of an edit written, and `undone`, of its undo, read once it is undone (`unsaid` as the edit's). @typedef {Line & { undone: (unsaid: boolean) => Line }} Said */
/**
 * An edit of a project's board, as the page sends it and the bar says it; each kind makes its own.
 * @typedef {object} Edit
 * @property {string} kind the end of its route: POST /api/boards/<project>/<kind>
 * @property {string} project
 * @property {object} body what the desk takes
 * @property {string} card the title the bar names its card by (the body names it by its reference: board-status.js named)
 * @property {import("./text.js").EditText} text its kind's words
 * @property {() => (board: BoardView, unsaid: boolean, told: readonly string[]) => Said} says run as the edit leaves,
 *   while the page has the board as it was; what it returns says the edit written, of the board the desk answered
 *   (`unsaid`: what follows its write failed, a session not told or its record not finished; `told`, the sessions
 *   the desk says it left a notice of it to read, none when it says none), and so its undo
 * @property {() => (() => void) | void} lands run before the board the desk answered is drawn; what it returns,
 *   once it is drawn
 * @property {(status: number, why: string, answered: object) => (Line & { key: string }) | "there" | undefined} [refused]
 *   asked first of a refusal (`status` 0: the desk not reached; `why`, the reason; `answered`, the rest of the desk's
 *   answer): what the bar says of it, or "there" once its kind said it where the developer acted, the bar left as it is;
 *   undefined leaves it to what the bar says of every kind
 */
/**
 * What the desk answers an edit: the token of its undo, the board as written and, when it wrote the archive, how
 * many cards that holds; `told`, the sessions left with a notice of it to read (none said: none).
 * @typedef {{ token: string, board: BoardView, archived?: number, told: string[] }} Written
 */
/**
 * The bar at the bottom: the latest edit, with its Undo (`undo`, while `ends`), its undo, or what stopped
 * one, then `notice` (a quiet dot, never red) and maybe `again`, what Try again repeats; it leaves at `ends`.
 * `go`: a way to what the bar says (a session started), offered once `ready`.
 * @typedef {Line & { key: string, notice?: boolean, undo?: { edit: Edit, token: string, undone: Said["undone"] }, again?: () => void, ends?: number, go?: { label: string, ready: () => boolean, act: () => void } }} Bar
 */

/** How long the line of an undo done stays. */
const UNDONE_MS = 6000;
/** @type {Bar | null} */
let bar = null;
let ticking = 0;
const TOKEN = /^[0-9a-f]{32}$/;
/** The refusals the page says in place, so not kept in the desk's error log: a title refused (422), a card held (423), written but not followed (500), busy (503). */
const SHOWN = [422, 423, 500, 503];

/**
 * The bar's place: under the board, or in a card's window while it is on top, which makes everything outside it inert:
 * an edit made there is undone there. The window draws itself with patch, which leaves the bar where it is (a visitor).
 * And its seconds left to undo. Drawn with the page, and when a window opens or closes (onWindowChange).
 */
export function renderMoveBar() {
  const host = byId("move-bar");
  const top = topDialog();
  const over = top !== undefined && top === dialog("session") ? top : document.body;
  if (host.parentElement !== over) {
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    over.append(host);
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
  patch(host, bar ? barView(bar) : null);
}

/** @param {Bar} b */
function barView(b) {
  const left = b.undo && b.ends ? Math.max(0, Math.ceil((b.ends - Date.now()) / 1000)) : 0;
  const undo = b.undo;
  const t = TEXT.edits;
  return h(
    "div",
    { class: "mv-bar", "data-key": b.key },
    b.notice ? h("i", { class: "mv-dot", "aria-hidden": "true" }) : null,
    // Its texts carry titles read from a hand-edited file: a hidden character in one shows its code point.
    h("span", { class: "mv-bt" }, h("b", {}, codePointMarks(b.head)), " ", h("small", {}, codePointMarks(b.detail))),
    undo ? h("button", { class: "secondary mv-act", onclick: once(() => run(undone(undo))) }, t.undo) : null,
    // Not read aloud: the bar is a live region, and a count each second would be said each second.
    undo ? h("em", { class: "mv-left num", title: t.leftLong(left), "aria-hidden": "true" }, t.left(left)) : null,
    b.again ? h("button", { class: "secondary mv-act", onclick: once(b.again) }, t.tryAgain) : null,
    b.go ? h("button", { class: "secondary mv-act", "data-key": "go", disabled: !b.go.ready(), onclick: b.go.act }, b.go.label) : null,
    h("button", { class: "linkish faint mv-close", "aria-label": t.dismiss, title: t.dismiss, onclick: () => showBar(null) }, icon("x")),
  );
}

/** A bar's Undo or Try again, once: both leave the bar as its request leaves, so a second click sends nothing;
 * a keyboard user's focus stays in the bar instead of falling to the page. @param {() => void} act */
const once = (act) => (/** @type {Event} */ e) => {
  const had = e.currentTarget === document.activeElement;
  if (bar) showBar({ ...bar, undo: undefined, again: undefined, ends: undefined });
  const close = had ? byId("move-bar")?.querySelector(".mv-close") : null;
  if (close instanceof HTMLElement) close.focus();
  act();
};

/** Shows `next` in the bar, in place of what it said; one with an end counts down to it, then leaves. @param {Bar | null} next */
export function showBar(next) {
  bar = next;
  clearInterval(ticking);
  if (bar?.ends !== undefined)
    ticking = window.setInterval(() => {
      if (bar?.ends !== undefined && bar.ends <= Date.now()) showBar(null);
      else renderMoveBar();
    }, 1000);
  renderMoveBar();
}

/** What an edit answered, checked; undefined for anything else. @param {unknown} v @returns {Written | undefined} */
function writtenOf(v) {
  if (typeof v !== "object" || v === null || !("token" in v) || typeof v.token !== "string" || !TOKEN.test(v.token)) return undefined;
  const put = putOf(v);
  const told = !("told" in v) ? [] : Array.isArray(v.told) && v.told.every((sid) => typeof sid === "string") ? v.told : undefined;
  return put && told && { token: v.token, ...put, told };
}
/** The board an edit or its undo answered, and the archive's count when it wrote that too; undefined when either does not read. @param {object} v @returns {{ board: BoardView, archived?: number } | undefined} */
function putOf(v) {
  const board = "board" in v ? boardIn(v.board) : undefined;
  if (!board) return undefined;
  if (!("archived" in v)) return { board };
  return typeof v.archived === "number" && Number.isInteger(v.archived) && v.archived >= 0 ? { board, archived: v.archived } : undefined;
}
/** A board the desk answered, checked as far as the page reads it. @param {unknown} v @returns {BoardView | undefined} */
function boardIn(v) {
  if (typeof v !== "object" || v === null || !("columns" in v) || !Array.isArray(v.columns)) return undefined;
  /** @param {unknown} k */
  const isCardIn = (k) => typeof k === "object" && k !== null && "title" in k && typeof k.title === "string" && idRead(k);
  /** @param {unknown} c */
  const isColumn = (c) => typeof c === "object" && c !== null && "name" in c && COLUMN_ORDER.some((n) => n === c.name) && "cards" in c && Array.isArray(c.cards) && /** @type {unknown[]} */ (c.cards).every(isCardIn);
  return /** @type {unknown[]} */ (v.columns).every(isColumn) ? /** @type {BoardView} */ (v) : undefined;
}

/**
 * What the bar says of an edit the desk refused (400) because two cards of the board carry the title one of `refs`
 * names a card by (one with no id yet), which it cannot tell apart; undefined when none does. `how`: what to do
 * about it, in the kind's words.
 * @param {number} status @param {string} project @param {(CardRef | undefined)[]} refs @param {string} how @returns {(Line & { key: string }) | undefined}
 */
export function twins(status, project, refs, how) {
  if (status !== 400) return undefined;
  const cards = readBoard(project)?.columns.flatMap((c) => c.cards) ?? [];
  const twin = refs.find((r) => r !== undefined && "title" in r && cards.filter((c) => isCard(r, c)).length > 1);
  return twin === undefined || !("title" in twin) ? undefined : { key: "twins", head: TEXT.edits.twoCards(project, twin.title), detail: how };
}

/** Whether a card the desk answered has no id, or one that reads as a card's (CARD_ID): the page names cards by it. @param {object} card */
export const idRead = (card) => !("id" in card) || (typeof card.id === "string" && CARD_ID.test(card.id));

/** What the bar says of an edit or its undo written: `detail`, or, `unsaid`, that what follows its write failed. @param {boolean} unsaid @param {string} detail */
export const unrecordedOr = (unsaid, detail) => (unsaid ? TEXT.edits.unrecorded : detail);

/** Draws a board as the desk wrote it, at once; the bar that says so is drawn in the same task. @param {Edit} edit @param {{ board: BoardView, archived?: number }} put */
function land(edit, { board, archived }) {
  const drawn = edit.lands();
  putBoard(edit.project, board, archived);
  page.render({ instant: true });
  drawn?.();
}

/**
 * Sends an edit; `settled` runs once the desk answered and the bar says so, `redrawn` when it refused the edit as
 * the board changed and the board is drawn as it is now. @param {Edit} edit @param {(redrawn: boolean) => void} [settled]
 */
export function sendEdit(edit, settled) {
  run(posted(edit, settled));
}

/** @param {Edit} edit @param {(redrawn: boolean) => void} [settled] */
async function posted(edit, settled) {
  const { kind, project, body, card } = edit;
  // Read here: a state fetched while the desk answers may draw the board as written before its answer does.
  const say = edit.says();
  // The desk's 30 s to undo start when it writes the edit: counted from here, they never outlast its own.
  const started = Date.now();
  let fresh = false;
  try {
    const written = writtenOf(await postShown(`/api/boards/${encodeURIComponent(project)}/${kind}`, body, SHOWN));
    if (!written) throw new Error(`the desk answered the ${kind} of ${JSON.stringify(card)} without its undo token and board`);
    land(edit, written);
    showBar(writtenBar(edit, written, say, false, started));
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    const next = refusedBar(edit, error, say, started);
    // "Shown as it is now": said once the board fetched is drawn.
    if (next?.key === "changed") {
      await refresh();
      fresh = true;
    }
    if (next) showBar(next);
  } finally {
    // Before the board is read again, which a loaded desk can hold for seconds: what waits for the answer (a field's
    // Enter, held from sending one value twice) goes on as soon as the bar says it.
    settled?.(fresh);
    if (!fresh) await refresh();
  }
}

/**
 * The bar after an edit written: what its kind says of it, and its Undo; `unsaid`, a session was not told.
 * `started`: when the edit left, from which its Undo counts down.
 * @param {Edit} edit @param {Written} written @param {ReturnType<Edit["says"]>} say @param {boolean} unsaid @param {number} started @returns {Bar}
 */
function writtenBar(edit, written, say, unsaid, started) {
  const { head, detail, undone } = say(written.board, unsaid, written.told);
  return { key: "written", head, detail, notice: unsaid, undo: { edit, token: written.token, undone }, ends: started + UNDO_MS };
}

/**
 * The bar after an edit the desk refused or could not finish: written but a session not told (500) keeps
 * its Undo; then what its kind says of the refusal (null once it said it where the developer acted); an id on
 * two cards (409 `twin`) says the desk's reason; the board changed (409) is drawn as it is now; busy (503)
 * offers Try again.
 * @param {Edit} edit @param {DeskError | OfflineError} error @param {ReturnType<Edit["says"]>} say @param {number} started @returns {Bar | null}
 */
function refusedBar(edit, error, say, started) {
  const { project, card, text: t } = edit;
  const status = error instanceof DeskError ? error.status : 0;
  const written = status === 500 && error instanceof DeskError ? writtenOf(error.body) : undefined;
  if (written) {
    land(edit, written);
    return writtenBar(edit, written, say, true, started);
  }
  // First what its kind says where the developer acted: a window over the page (Edit file) says every refusal there.
  const own = edit.refused?.(status, error.message, error instanceof DeskError ? error.body : {});
  if (own === "there") return null;
  if (own) return { ...own, notice: true };
  // An id on two cards: no redraw settles it; the desk says how the developer chooses which keeps it.
  if (status === 409 && error instanceof DeskError && "twin" in error.body) return { key: "twin", head: t.notDone(card), detail: error.message, notice: true };
  if (status === 409) return { key: "changed", head: t.changed(project, card), detail: t.shownNow, notice: true };
  if (status === 503) return { key: "busy", head: TEXT.edits.busy(project), detail: t.notDone(card), notice: true, again: () => sendEdit(edit) };
  return { key: "failed", head: t.failed(card), detail: error.message, notice: true };
}

/**
 * Undoes the edit the bar names; one written whose session was not told (500 with the board) is undone all the
 * same, its Undo spent. @param {NonNullable<Bar["undo"]>} undo
 */
async function undone(undo) {
  const { edit, token } = undo;
  const { project, card, text: t } = edit;
  /** @param {{ board: BoardView, archived?: number }} put @param {boolean} unsaid */
  const back = (put, unsaid) => {
    land(edit, put);
    // Who must be told stays said until dismissed, as a failure does.
    showBar({ key: "undone", ...undo.undone(unsaid), notice: unsaid, ends: unsaid ? undefined : Date.now() + UNDONE_MS });
  };
  try {
    const answer = await postShown(`/api/boards/${encodeURIComponent(project)}/undo`, { token }, [500, 503]);
    const put = typeof answer === "object" && answer !== null ? putOf(answer) : undefined;
    if (!put) throw new Error(`the desk answered the undo of ${JSON.stringify(card)} without the board`);
    back(put, false);
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    const status = error instanceof DeskError ? error.status : 0;
    const put = status === 500 && error instanceof DeskError ? putOf(error.body) : undefined;
    if (put) back(put, true);
    else if (status === 409) showBar({ key: "undo-refused", head: t.undoRefused(project), detail: t.byHand(card), notice: true });
    else if (status === 503) showBar({ key: "busy", head: TEXT.edits.busy(project), detail: t.notUndone(card), notice: true, again: () => run(undone(undo)) });
    else showBar({ key: "failed", head: t.failedBack(card), detail: error.message, notice: true });
  } finally {
    await refresh();
  }
}
