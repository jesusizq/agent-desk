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
