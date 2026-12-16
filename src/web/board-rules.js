// @ts-check
// What a board's card is, as the core writes it and the page reads it: one module for both, which the desk also serves.

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */

/**
 * The columns where a card keeps its lock: reaching the others releases it (nobody works a card waiting to be
 * started or finished). The one owner of that rule, for the writer, the notices and the page.
 * @type {Readonly<Record<ColumnName, boolean>>}
 */
export const HOLDS_LOCK = Object.freeze({ Doing: true, Waiting: true, Todo: false, Done: false });

/**
 * Whether a card in `column` keeps its lock (HOLDS_LOCK), narrowing it to those columns.
 * @param {ColumnName} column @returns {column is "Doing" | "Waiting"}
 */
export const holdsLock = (column) => HOLDS_LOCK[column];

/**
 * A card's id as written at the end of its title line, after "#": 6 lowercase hex characters with a letter and a
 * digit at least, so neither an issue's "#45" nor a word of hex letters after "#" reads as one.
 */
export const CARD_ID = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{6}$/;

/** A line's end that reads as a card's id: blanks, "#" and the id (CARD_ID), or the id alone after "#" at the line's start. */
const ID_END = /(^|[ \t]+)#([0-9a-f]{6})$/;

/**
 * `text` split at an id ending it (ID_END), as a card's title line is read: the text before it and the id, or
 * `text` whole when it ends in none.
 * @param {string} text @returns {{ before: string, id?: string }}
 */
export function idAtEnd(text) {
  const m = ID_END.exec(text);
  const id = m?.[2];
  if (m === null || id === undefined || !CARD_ID.test(id)) return { before: text };
  return { before: text.slice(0, m.index), id };
}
