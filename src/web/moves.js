// @ts-check
// Moving board cards: every move is the developer's own, a drop, a destination picked in «Move to…», a Try
// again or an Undo clicked; it is sent, drawn and said as every edit of a board is (edits.js).
import { TEXT } from "./text.js";
import { cardAt, isCard, named, namedBefore, refKey, refOf } from "./board-status.js";
import { draftKind, draftOf, draftWent } from "./drafts.js";
import { sendEdit, twins } from "./edits.js";
import { asksOf as asking, data, readBoard, runs, S, sessionName } from "./state.js";
import { holdsLock } from "./board-rules.js";
import { lineTrim } from "./input-rules.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Card} Card */
/** @typedef {import("./board-status.js").CardRef} CardRef */
/** @typedef {import("./board-status.js").Named} Named */

/**
 * A move as the developer asks it: the card, from and to which column, the card it goes before (none: the column's
 * end) and, into Waiting, what it waits for; `focus`, asked from the keyboard: the card keeps the focus where it lands.
 * @typedef {{ project: string, card: Named, from: ColumnName, to: ColumnName, before?: Named, waits?: string, focus?: boolean }} Move
 */
/**
 * A card on its way: under the pointer (`dragging`; `over`, where it would land: its column, and its place
 * among the cards drawn there, the card held left out), or waiting for what it waits for.
 * @typedef {{ project: string, from: ColumnName, card: Named, dragging: boolean, over: { column: ColumnName, at: number } | null }} Held
 */

/**
 * What moving cards holds: `held`, the card on its way, and `landed`, the card just moved, which glows a
 * moment where it landed.
 * @type {{ held: Held | null, landed: { project: string, ref: CardRef, until: number } | null }}
 */
export const moving = { held: null, landed: null };
const GLOW_MS = 2600;
/** The card an edit just put on the board glows a moment where it is. @param {string} project @param {CardRef} ref */
export const glow = (project, ref) => void (moving.landed = { project, ref, until: Date.now() + GLOW_MS });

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
/** Of the sessions the desk left a notice of an edit to read (its `told`), the running one, which reads it at its next step. @param {readonly string[]} told */
export const readerOf = (told) => told.find((sid) => runs(sid));

/**
 * A card as the board draws it now, by its project and the card `ref` names there (cardAt: by title, also once given
 * an id); null when it draws none (one on its way out, inert, is not drawn). @param {string} project @param {CardRef} ref @returns {HTMLElement | null}
 */
export function drawnCard(project, ref) {
  const at = cardAt(readBoard(project), ref);
  return at ? document.querySelector(`.pv-board .pv-card[data-project="${CSS.escape(project)}"][data-card="${CSS.escape(refKey(refOf(at.card)))}"]:not([data-leaving])`) : null;
}
/**
 * What an edit that takes a card off its column or puts one there does as it lands: the card glows where it is
 * (back, at an undo); the focus the window had as it closed goes to the card, else to the one after it in its
 * column as the page had it, else the one before. @param {string} project @param {ColumnName} column @param {CardRef} ref
 */
export function landsBeside(project, column, ref) {
  const cards = cardsIn(project, column);
  const at = cards.findIndex((c) => isCard(ref, c));
  const next = at === -1 ? undefined : (cards[at + 1] ?? cards[at - 1]);
  const beside = next === undefined ? undefined : refOf(next);
  return () => {
    glow(project, ref);
    return () => {
      if (document.activeElement !== document.body) return;
      (drawnCard(project, ref) ?? (beside === undefined ? null : drawnCard(project, beside)))?.focus({ preventScroll: true });
    };
  };
}
/** A column's cards, in the file's order. @param {string} project @param {ColumnName} column @returns {Card[]} */
export const cardsIn = (project, column) => readBoard(project)?.columns.find((c) => c.name === column)?.cards ?? [];
/** The session holding a card now, as the page has the board. @param {string} project @param {CardRef} ref */
export const lockOf = (project, ref) => cardAt(readBoard(project), ref)?.card.lock;

/** What a card moved to Waiting waits for, asked (move-waits.js) of one in any other column; a board that is not there or cannot be read does not say. */
const waitsKey = draftKind("waits", {
  open: (rest) => {
    const card = waitsCard(rest);
    if (card === undefined) return false; // not a key the page writes: listed as unsent text, never lost
    const { project, ref } = card;
    const board = data.boards.find((b) => b.project === project);
    const at = board && !("unreadable" in board) ? cardAt(board, ref) : undefined;
    const held = moving.held?.project === project ? refOf(moving.held.card) : undefined;
    if (held !== undefined && (refKey(held) === refKey(ref) || (at !== undefined && isCard(held, at.card)))) return true; // being asked, or on its way
    if (!board || "unreadable" in board) return undefined;
    return at !== undefined && at.column !== "Waiting";
  },
  // Of a card known by its id alone and gone from the board, the title it had when last written (Draft.about).
  about: (rest) => {
    const card = waitsCard(rest);
    const title = card === undefined ? undefined : "title" in card.ref ? card.ref.title : cardAt(data.boards.find((b) => b.project === card.project), card.ref)?.card.title;
    return title === undefined ? undefined : TEXT.unsent.waits(title);
  },
  went: (rest, { text }) => {
    const card = waitsCard(rest);
    return card !== undefined && cardAt(data.boards.find((b) => b.project === card.project), card.ref)?.card.waits === lineTrim(text);
  },
});
/**
 * The key of the draft of what a card waits for: "<project>#<id>", or "<project>/<title>" for a card with no id yet and
 * for one whose draft was written so before it had one, which stays its draft (project names hold neither "#" nor "/").
 * @param {string} project @param {Named} card
 */
export function waitsDraft(project, card) {
  const byTitle = waitsKey(`${project}/${card.title}`);
  return card.id === undefined || draftOf(byTitle) !== undefined ? byTitle : waitsKey(`${project}#${card.id}`);
}
/** The card a waits draft is for (waitsDraft): its project and reference; undefined for a key the page never writes. @param {string} rest @returns {{ project: string, ref: CardRef } | undefined} */
function waitsCard(rest) {
  const at = rest.search(/[#/]/);
  if (at <= 0) return undefined;
  const project = rest.slice(0, at);
  const after = rest.slice(at + 1);
  return { project, ref: rest[at] === "#" ? { id: after } : { title: after } };
}

/**
 * A move as the sender and the bar take an edit: the card glows where it lands and, moved from the keyboard,
 * keeps the focus there; the bar says what moved where and who is told what (the one the desk gave it back to, as
 * the board written says, else the session the desk says it told), and names two cards of one title.
 * @param {Move} move @returns {import("./edits.js").Edit}
 */
function moveEdit({ project, card, from, to, before, waits, focus }) {
  const t = TEXT.moves;
  const { title } = card;
  const ref = refOf(card);
  const beforeRef = before === undefined ? undefined : refOf(before);
  return {
    kind: "move",
    project,
    body: { ...named(ref), from, to, ...(beforeRef === undefined ? {} : namedBefore(beforeRef)), ...(waits === undefined ? {} : { waits }) },
    card: title,
    text: TEXT.edits.kinds.move,
    says: () => {
      const lock = lockOf(project, ref);
      return (board, unsaid, told) => {
        const after = board.columns.find((c) => c.name === to)?.cards.find((c) => isCard(ref, c))?.lock;
        const back = lock === undefined && after !== undefined && holdsLock(to) ? { to, lock: after } : undefined;
        // The session told of the move, which hears of the undo: one the desk released the card from and has not
        // read that yet is told too, which the card's lock does not say.
        const reader = from === to ? undefined : (back?.lock ?? readerOf(told));
        // Not followed (500), the desk told nobody: the session that held the card, to be told by hand; none, what
        // failed after the write is its record (history.jsonl).
        const holder = from === to ? undefined : (lock ?? back?.lock);
        const notTold = holder === undefined ? TEXT.edits.unrecorded : t.unsaid(holderName(holder));
        /** @returns {string} */
        const said = () => {
          if (unsaid) return notTold;
          if (from === to) return t.reordered;
          if (back) return t.back[back.to](holderName(back.lock));
          return reader === undefined ? t.nobody : t.told[to](holderName(reader, true)) + later(reader);
        };
        return {
          head: t.moved(title, columnLabel(to)),
          detail: said(),
          undone: (undoUnsaid) => ({ head: t.undone(title, columnLabel(from)), detail: undoUnsaid ? notTold : reader === undefined ? t.nobodyWasTold : t.hearsIfRead(holderName(reader, true)) }),
        };
      };
    },
    lands: () => {
      // What it waits for is on the board: no longer a draft of the window that asked (move-waits.js).
      if (waits !== undefined) draftWent(waitsDraft(project, card), waits);
      glow(project, ref);
      return () => {
        // In another column it is another element: the focus left with the old one.
        const drawn = focus ? drawnCard(project, ref) : null;
        if (drawn && document.activeElement === document.body) drawn.focus();
      };
    },
    refused: (status) => twins(status, project, [ref, beforeRef], t.rename),
  };
}

/** Sends a move; `waiting`, the card held while the developer said what it waits for, let go once answered. @param {Move} move @param {Held | null} [waiting] */
export function send(move, waiting = null) {
  sendEdit(moveEdit(move), () => {
    if (moving.held === waiting) moving.held = null;
  });
}
