// @ts-check
// Moving board cards: every move is the developer's own, a drop, a destination picked in «Move to…», a Try
// again or an Undo clicked; it is sent, drawn and said as every edit of a board is (edits.js).
import { TEXT } from "./text.js";
import { cardTitled } from "./board-status.js";
import { draftKind, draftWent } from "./drafts.js";
import { sendEdit, twins } from "./edits.js";
import { asksOf as asking, data, readBoard, S, sessionName } from "./state.js";
import { holdsLock } from "./board-rules.js";
import { lineTrim } from "./input-rules.js";

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */

/** A move as the desk takes it (POST /api/boards/<project>/move). @typedef {{ card: string, from: ColumnName, to: ColumnName, before?: string, waits?: string }} MoveBody */
/** A move; `focus`, asked from the keyboard: the card keeps the focus where it lands. @typedef {{ project: string, body: MoveBody, focus?: boolean }} Move */
/**
 * A card on its way: under the pointer (`dragging`; `over`, where it would land: its column, and its place
 * among the cards drawn there, the card held left out), or waiting for what it waits for.
 * @typedef {{ project: string, from: ColumnName, title: string, dragging: boolean, over: { column: ColumnName, at: number } | null }} Held
 */

/**
 * What moving cards holds: `held`, the card on its way, and `landed`, the card just moved, which glows a
 * moment where it landed.
 * @type {{ held: Held | null, landed: { project: string, title: string, until: number } | null }}
 */
export const moving = { held: null, landed: null };
const GLOW_MS = 2600;
/** The card an edit just put on the board glows a moment where it is. @param {string} project @param {string} title */
export const glow = (project, title) => void (moving.landed = { project, title, until: Date.now() + GLOW_MS });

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

/** A card as the board draws it now, by its project and exact title; null when it draws none (one on its way out, inert, is not drawn). @param {string} project @param {string} title @returns {HTMLElement | null} */
export const drawnCard = (project, title) => document.querySelector(`.pv-board .pv-card[data-project="${CSS.escape(project)}"][data-title="${CSS.escape(title)}"]:not([data-leaving])`);
/**
 * What an edit that takes a card off its column or puts one there does as it lands: the card glows where it is
 * (back, at an undo); the focus the window had as it closed goes to the card, else to the one after it in its
 * column as the page had it, else the one before. @param {string} project @param {ColumnName} column @param {string} title
 */
export function landsBeside(project, column, title) {
  const titles = titlesIn(project, column);
  const at = titles.indexOf(title);
  const beside = at === -1 ? undefined : (titles[at + 1] ?? titles[at - 1]);
  return () => {
    glow(project, title);
    return () => {
      if (document.activeElement !== document.body) return;
      (drawnCard(project, title) ?? (beside === undefined ? null : drawnCard(project, beside)))?.focus({ preventScroll: true });
    };
  };
}
/** A column's titles, in the file's order. @param {string} project @param {ColumnName} column */
export const titlesIn = (project, column) => (readBoard(project)?.columns.find((c) => c.name === column)?.cards ?? []).map((c) => c.title);
/** The session holding a card now, as the page has the board. @param {string} project @param {string} title */
export const lockOf = (project, title) => readBoard(project)?.columns.flatMap((c) => c.cards).find((c) => c.title === title)?.lock;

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
    return cardTitled(data.boards.find((b) => b.project === project), title)?.card.waits === lineTrim(text);
  },
});
/** A card's project and its title. @param {string} rest @returns {[string, string]} */
const cardOf = (rest) => [rest.slice(0, rest.indexOf("/")), rest.slice(rest.indexOf("/") + 1)];

/**
 * A move as the sender and the bar take an edit: the card glows where it lands and, moved from the keyboard,
 * keeps the focus there; the bar says what moved where and who is told what (the session holding it before,
 * or the one the desk gave it back to, as the board written says), and names two cards of one title.
 * @param {Move} move @returns {import("./edits.js").Edit}
 */
function moveEdit({ project, body, focus }) {
  const t = TEXT.moves;
  const { card: title, from, to } = body;
  return {
    kind: "move",
    project,
    body,
    card: title,
    text: TEXT.edits.kinds.move,
    says: () => {
      const lock = lockOf(project, title);
      return (board, unsaid) => {
        const after = board.columns.find((c) => c.name === to)?.cards.find((c) => c.title === title)?.lock;
        const back = lock === undefined && after !== undefined && holdsLock(to) ? { to, lock: after } : undefined;
        // The session told of the move, which hears of the undo.
        const told = from === to ? undefined : (lock ?? back?.lock);
        // With no session told, what failed after the write is its record (history.jsonl).
        const notTold = told === undefined ? TEXT.edits.unrecorded : t.unsaid(holderName(told));
        /** @returns {string} */
        const said = () => {
          if (unsaid) return notTold;
          if (from === to) return t.reordered;
          if (lock !== undefined) return t.told[to](holderName(lock, true)) + later(lock);
          return back ? t.back[back.to](holderName(back.lock)) : t.nobody;
        };
        return {
          head: t.moved(title, columnLabel(to)),
          detail: said(),
          undone: (undoUnsaid) => ({ head: t.undone(title, columnLabel(from)), detail: undoUnsaid ? notTold : told === undefined ? t.nobodyWasTold : t.hearsIfRead(holderName(told, true)) }),
        };
      };
    },
    lands: () => {
      // What it waits for is on the board: no longer a draft of the window that asked (move-waits.js).
      if (body.waits !== undefined) draftWent(waitsKey(`${project}/${title}`), body.waits);
      glow(project, title);
      return () => {
        // In another column it is another element: the focus left with the old one.
        const card = focus ? drawnCard(project, title) : null;
        if (card && document.activeElement === document.body) card.focus();
      };
    },
    refused: (status) => twins(status, project, [title, body.before], t.rename),
  };
}

/** Sends a move; `waiting`, the card held while the developer said what it waits for, let go once answered. @param {Move} move @param {Held | null} [waiting] */
export function send(move, waiting = null) {
  sendEdit(moveEdit(move), () => {
    if (moving.held === waiting) moving.held = null;
  });
}
