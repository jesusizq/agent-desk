// @ts-check
// Moving board cards: every move is the developer's own, a drop, a destination picked in «Move to…», a Try
// again or an Undo clicked; the desk answers with the board as written, drawn at once, and the bar says what it did.
import { byId, h, icon, patch } from "./dom.js";
import { TEXT } from "./text.js";
import { cardTitled, COLUMN_ORDER, UNDO_MS } from "./board-status.js";
import { draftKind, draftWent } from "./drafts.js";
import { DeskError, OfflineError, postShown, refresh, run } from "./server.js";
import { asksOf as asking, data, page, putBoard, S, sessionName } from "./state.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").BoardView} BoardView */

/** A move as the desk takes it (POST /api/boards/<project>/move). @typedef {{ card: string, from: ColumnName, to: ColumnName, before?: string, waits?: string }} MoveBody */
/** A move; `focus`, asked from the keyboard: the card keeps the focus where it lands. @typedef {{ project: string, body: MoveBody, focus?: boolean }} Move */
/** What the desk answers a move: the token of its undo and the board as written. @typedef {{ token: string, board: BoardView }} Moved */
/**
 * A card on its way: under the pointer (`dragging`; `over`, where it would land: its column, and its place
 * among the cards drawn there, the card held left out), or waiting for what it waits for.
 * @typedef {{ project: string, from: ColumnName, title: string, dragging: boolean, over: { column: ColumnName, at: number } | null }} Held
 */
/**
 * The bar at the bottom: the latest move, with its Undo (`undo`, while `ends`), its undo, or what stopped
 * one, then `notice` (a quiet dot, never red) and maybe `again`, what Try again repeats; it leaves at `ends`.
 * `undo.told`: the session told of the move, which hears of the undo.
 * @typedef {{ key: string, head: string, detail: string, notice?: boolean, undo?: { move: Move, token: string, told: string | undefined }, again?: () => void, ends?: number }} Bar
 */

/**
 * What moving cards holds: `held`, the card on its way, and `landed`, the card just moved, which glows a
 * moment where it landed.
 * @type {{ held: Held | null, landed: { project: string, title: string, until: number } | null }}
 */
export const moving = { held: null, landed: null };
const GLOW_MS = 2600;
/** How long the line of an undo done stays. */
const UNDONE_MS = 6000;
/** @type {Bar | null} */
let bar = null;
let ticking = 0;
const TOKEN = /^[0-9a-f]{32}$/;

/** @param {ColumnName} c */
export const columnLabel = (c) => TEXT.work.groups[c];
/** @param {string} s */
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** The name of the session holding a card, the way the desk knows it, for a sentence's start or its middle. @param {string} lock @param {boolean} [start] */
export const holderName = (lock, start = false) => {
  const s = S(lock);
  return s ? sessionName(s) : start ? capital(TEXT.moves.holder) : TEXT.moves.holder;
};
/** "It reads it after your answer", for a session that asks the developer something now. @param {string} lock */
export const later = (lock) => (asking(lock).length ? ` ${TEXT.moves.later}` : "");

/** A project's board as the page has it, when it can be read. @param {string} project */
function boardOf(project) {
  const b = data.boards.find((x) => x.project === project);
  return b !== undefined && "columns" in b && b.exists ? b : undefined;
}
/** A column's titles, in the file's order. @param {string} project @param {ColumnName} column */
export const titlesIn = (project, column) => (boardOf(project)?.columns.find((c) => c.name === column)?.cards ?? []).map((c) => c.title);
/** The session holding a card now, as the page has the board. @param {string} project @param {string} title */
export const lockOf = (project, title) => boardOf(project)?.columns.flatMap((c) => c.cards).find((c) => c.title === title)?.lock;

/** The bar's place: under the board, and its seconds left to undo. */
export function renderMoveBar() {
  patch(byId("move-bar"), bar ? barView(bar) : null);
}

/** @param {Bar} b */
function barView(b) {
  const left = b.undo && b.ends ? Math.max(0, Math.ceil((b.ends - Date.now()) / 1000)) : 0;
  const undo = b.undo;
  return h(
    "div",
    { class: "mv-bar", "data-key": b.key },
    b.notice ? h("i", { class: "mv-dot", "aria-hidden": "true" }) : null,
    h("span", { class: "mv-bt" }, h("b", {}, b.head), " ", h("small", {}, b.detail)),
    undo ? h("button", { class: "secondary mv-act", onclick: once(() => run(undone(undo))) }, TEXT.moves.undo) : null,
    // Not read aloud: the bar is a live region, and a count each second would be said each second.
    undo ? h("em", { class: "mv-left num", title: TEXT.moves.leftLong(left), "aria-hidden": "true" }, TEXT.moves.left(left)) : null,
    b.again ? h("button", { class: "secondary mv-act", onclick: once(b.again) }, TEXT.moves.tryAgain) : null,
    h("button", { class: "linkish faint mv-close", "aria-label": TEXT.moves.dismiss, title: TEXT.moves.dismiss, onclick: () => showBar(null) }, icon("x")),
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
function showBar(next) {
  bar = next;
  clearInterval(ticking);
  if (bar?.ends !== undefined)
    ticking = window.setInterval(() => {
      if (bar?.ends !== undefined && bar.ends <= Date.now()) showBar(null);
      else renderMoveBar();
    }, 1000);
  renderMoveBar();
}

/** What a move answered, checked; undefined for anything else. @param {unknown} v @returns {Moved | undefined} */
function movedOf(v) {
  if (typeof v !== "object" || v === null || !("token" in v) || typeof v.token !== "string" || !TOKEN.test(v.token) || !("board" in v)) return undefined;
  const board = boardIn(v.board);
  return board && { token: v.token, board };
}
/** A board the desk answered, checked as far as the page reads it. @param {unknown} v @returns {BoardView | undefined} */
function boardIn(v) {
  if (typeof v !== "object" || v === null || !("columns" in v) || !Array.isArray(v.columns)) return undefined;
  /** @param {unknown} k */
  const isCard = (k) => typeof k === "object" && k !== null && "title" in k && typeof k.title === "string";
  /** @param {unknown} c */
  const isColumn = (c) => typeof c === "object" && c !== null && "name" in c && COLUMN_ORDER.some((n) => n === c.name) && "cards" in c && Array.isArray(c.cards) && /** @type {unknown[]} */ (c.cards).every(isCard);
  return /** @type {unknown[]} */ (v.columns).every(isColumn) ? /** @type {BoardView} */ (v) : undefined;
}

/** What a card moved to Waiting waits for, asked (move-waits.js) of one in any other column; a board that is not there or cannot be read does not say. */
export const waitsKey = draftKind("waits", {
  open: (rest) => {
    const [project, title] = cardOf(rest);
    if (moving.held?.project === project && moving.held.title === title) return true; // being asked, or on its way
    const board = data.boards.find((b) => b.project === project);
    if (!board || "unreadable" in board) return undefined;
    const at = cardTitled(board, title);
    return at !== undefined && at.column !== "Waiting";
  },
  about: (rest) => TEXT.unsent.waits(cardOf(rest)[1]),
  went: (rest, { text }) => {
    const [project, title] = cardOf(rest);
    return cardTitled(data.boards.find((b) => b.project === project), title)?.card.waits === text.trim();
  },
});
/** A card's project and its title. @param {string} rest @returns {[string, string]} */
const cardOf = (rest) => [rest.slice(0, rest.indexOf("/")), rest.slice(rest.indexOf("/") + 1)];

/**
 * Draws a board as the desk wrote it, at once, the card moved glowing where it landed; the bar that says so
 * is drawn in the same task. `focus`: the card, moved from the keyboard, keeps the focus there.
 * @param {Move} move @param {BoardView} board
 */
function land({ project, body, focus }, board) {
  const title = body.card;
  // What it waits for is on the board: no longer a draft of the window that asked (move-waits.js).
  if (body.waits !== undefined) draftWent(waitsKey(`${project}/${title}`), body.waits);
  putBoard(project, board);
  moving.landed = { project, title, until: Date.now() + GLOW_MS };
  page.render({ instant: true });
  // In another column it is another element: the focus left with the old one.
  const card = focus ? document.querySelector(`.pv-board .pv-card[data-project="${CSS.escape(project)}"][data-title="${CSS.escape(title)}"]`) : null;
  if (card instanceof HTMLElement && document.activeElement === document.body) card.focus();
}

/** Sends a move; `waiting`, the card held while the developer said what it waits for, let go once answered. @param {Move} move @param {Held | null} [waiting] */
export function send(move, waiting = null) {
  run(posted(move), () => {
    if (moving.held === waiting) moving.held = null;
  });
}

/** @param {Move} move */
async function posted(move) {
  const { project, body } = move;
  const lock = lockOf(project, body.card);
  // The desk's 30 s to undo start when it writes the move: counted from here, they never outlast its own.
  const started = Date.now();
  let fresh = false;
  try {
    const moved = movedOf(await postShown(`/api/boards/${encodeURIComponent(project)}/move`, body, [500, 503]));
    if (!moved) throw new Error(`the desk answered the move of ${JSON.stringify(body.card)} without its undo token and board`);
    land(move, moved.board);
    showBar(movedBar(move, moved, lock, false, started));
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    const next = refusedBar(move, error, lock, started);
    // "Shown as it is now": said once the board fetched is drawn.
    if (next.key === "changed") {
      await refresh();
      fresh = true;
    }
    showBar(next);
  } finally {
    if (!fresh) await refresh();
  }
}

/**
 * The bar after a move: what moved where, who is told what (the session holding it before, or the one the
 * desk gave it back to, as the board written says), and its Undo; `unsaid`, the session was not told.
 * `started`: when the move left, from which its Undo counts down.
 * @param {Move} move @param {Moved} moved @param {string | undefined} lock @param {boolean} unsaid @param {number} started @returns {Bar}
 */
function movedBar(move, moved, lock, unsaid, started) {
  const { body } = move;
  const t = TEXT.moves;
  const after = moved.board.columns.find((c) => c.name === body.to)?.cards.find((c) => c.title === body.card)?.lock;
  const to = body.to;
  const back = lock === undefined && after !== undefined && (to === "Doing" || to === "Waiting") ? { to, lock: after } : undefined;
  const told = body.from === to ? undefined : (lock ?? back?.lock);
  /** @returns {string} */
  const said = () => {
    if (unsaid) return t.unsaid(told === undefined ? t.holder : holderName(told));
    if (body.from === to) return t.reordered;
    if (lock !== undefined) return t.told[to](holderName(lock, true)) + later(lock);
    return back ? t.back[back.to](holderName(back.lock)) : t.nobody;
  };
  return { key: "moved", head: t.moved(body.card, columnLabel(to)), detail: said(), notice: unsaid, undo: { move, token: moved.token, told }, ends: started + UNDO_MS };
}

/**
 * The bar after a move the desk refused or could not finish: written but its session not told (500) keeps
 * its Undo; the board changed (409) is drawn as it is now; busy (503) offers Try again; two cards of one
 * title name it. @param {Move} move @param {DeskError | OfflineError} error @param {string | undefined} lock @param {number} started @returns {Bar}
 */
function refusedBar(move, error, lock, started) {
  const { project, body } = move;
  const t = TEXT.moves;
  const status = error instanceof DeskError ? error.status : 0;
  const written = status === 500 && error instanceof DeskError ? movedOf(error.body) : undefined;
  if (written) {
    land(move, written.board);
    return movedBar(move, written, lock, true, started);
  }
  if (status === 409) return { key: "changed", head: t.changed(project, body.card), detail: t.shownNow, notice: true };
  if (status === 503) return { key: "busy", head: t.busy(project), detail: t.notMoved(body.card), notice: true, again: () => send(move) };
  const twin = status === 400 ? [body.card, body.before].find((title) => title !== undefined && twice(project, title)) : undefined;
  if (twin !== undefined) return { key: "twins", head: t.twoCards(project, twin), detail: t.rename, notice: true };
  return { key: "failed", head: t.failed(body.card), detail: error.message, notice: true };
}
/** Whether two cards or more of the board carry `title`: the desk cannot tell which one is meant. @param {string} project @param {string} title */
const twice = (project, title) => (boardOf(project)?.columns.flatMap((c) => c.cards).filter((c) => c.title === title).length ?? 0) > 1;

/** Undoes the move the bar names. @param {NonNullable<Bar["undo"]>} undo */
async function undone(undo) {
  const { move, token, told } = undo;
  const { project, body } = move;
  const t = TEXT.moves;
  try {
    const answer = await postShown(`/api/boards/${encodeURIComponent(project)}/undo`, { token }, [503]);
    const board = typeof answer === "object" && answer !== null && "board" in answer ? boardIn(answer.board) : undefined;
    if (!board) throw new Error(`the desk answered the undo of ${JSON.stringify(body.card)} without the board`);
    land(move, board);
    showBar({ key: "undone", head: t.undone(body.card, columnLabel(body.from)), detail: told === undefined ? t.nobodyWasTold : t.hearsIfRead(holderName(told, true)), ends: Date.now() + UNDONE_MS });
  } catch (error) {
    if (!(error instanceof DeskError || error instanceof OfflineError)) throw error;
    const status = error instanceof DeskError ? error.status : 0;
    if (status === 409) showBar({ key: "undo-refused", head: t.undoRefused(project), detail: t.byHand(body.card), notice: true });
    else if (status === 503) showBar({ key: "busy", head: t.busy(project), detail: t.notMovedBack(body.card), notice: true, again: () => run(undone(undo)) });
    else showBar({ key: "failed", head: t.failedBack(body.card), detail: error.message, notice: true });
  } finally {
    await refresh();
  }
}
