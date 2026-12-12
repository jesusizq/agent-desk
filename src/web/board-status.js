// @ts-check
// How the work stands: a project board's columns as the desk draws them, one to one (docs/board.md), and where
// a card is on its board. The one owner of that mapping; no page state, so it runs and is tested anywhere.

/** @typedef {import("../core/protocol.ts").DeskBoard} DeskBoard */
/** @typedef {import("../core/protocol.ts").Card} Card */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */

/**
 * Who works a card: a session still running (by id), or none: its lock names a session that
 * ended, or one the desk does not know, which the lock rules count as ended (docs/board.md › Locks); its id
 * kept, the way to what that session did when the desk still has it.
 * @typedef {{ kind: "running", sessionId: string } | { kind: "ended", sessionId: string }} Lock
 */
/** What a task's line under its title says: its first note, or what it waits for. @typedef {{ kind: "note" | "waits", text: string }} Detail */
/**
 * A card as its column shows it: its subtasks ticked of all (`count`); `agents`, the running agents of the
 * session that holds it go under it; `carries`, the session holding it is shown in it (cardCarrying); `rose`, the
 * column it stays in on the board while it shows in Waiting on you, its session needing the developer.
 * @typedef {{ kind: "task", card: Card, lock: Lock | null, count: { done: number, total: number } | null, detail: Detail | null, agents: boolean, carries: boolean, rose: ColumnName | null }} TaskRow
 */
/** A session of the project that holds none of its cards: a dotted card of its own. @typedef {{ kind: "loose", sessionId: string }} LooseRow */
/** @typedef {TaskRow | LooseRow} Row */
/** One group, named by its board column: Waiting is Waiting on you, Doing is In progress, then To do and Done. @typedef {{ name: ColumnName, rows: Row[] }} Group */
/** A card on its board, and its column there. @typedef {{ card: Card, column: ColumnName }} Placed */

/** The columns in the order the desk draws them: Waiting on you first, where the developer acts. */
export const COLUMN_ORDER = /** @type {const} */ (["Waiting", "Doing", "Todo", "Done"]);
/** The columns in the order a session's cards are looked through: what it works on first. */
const LOOKED_IN = /** @type {const} */ (["Doing", "Waiting", "Todo", "Done"]);

/** @param {DeskBoard | undefined} board @param {ColumnName} name @returns {Card[]} */
const cardsIn = (board, name) => (board !== undefined && "columns" in board ? (board.columns.find((c) => c.name === name)?.cards ?? []) : []);
/** The board's first card that `is` the one, looked for In progress first. @param {DeskBoard | undefined} board @param {(card: Card) => boolean} is @returns {Placed | undefined} */
function findCard(board, is) {
  for (const column of LOOKED_IN) {
    const card = cardsIn(board, column).find(is);
    if (card) return { card, column };
  }
  return undefined;
}
/** @param {DeskBoard | undefined} board @param {string} title */
export const cardTitled = (board, title) => findCard(board, (c) => c.title === title);
/** The card that carries session `id`, of those it holds: the first, In progress first; the desk shows the session in it. @param {DeskBoard | undefined} board @param {string} id */
export const cardCarrying = (board, id) => findCard(board, (c) => c.lock === id);

/** A card's subtasks ticked, of all; null without any. @param {Card} card */
export const countOf = (card) => (card.subtasks.length ? { done: card.subtasks.filter((t) => t.done).length, total: card.subtasks.length } : null);

/**
 * A project's columns on the desk (COLUMN_ORDER). Each session is shown in the card
 * that carries it, its agents under it; while it needs the developer (`needs`: text that sorts
 * first the session that needs them most, null while it does not) that card shows in Waiting on you instead, `rose` naming the column
 * it stays in on the board, which the page never changes. Of the sessions the page shows (`shown`), each
 * holding none of the cards gets a dotted card of its own: in Waiting on you while it needs the developer,
 * else In progress while it runs, else Done (In progress would claim it works). Waiting on you holds those
 * first, the one that needs the developer most first, then the board's Waiting cards. `whole`: Done complete, latest first; else
 * only Done's latest (its list's end: `board move` appends).
 * @param {{ board: DeskBoard | undefined, live: (id: string) => boolean, atWork: (id: string) => boolean, needs: (id: string) => string | null, shown: readonly string[], whole: boolean }} of
 * @returns {Group[]}
 */
export function projectStatusOf({ board, live, atWork, needs, shown, whole }) {
  /** @param {Card} card @param {Detail | null} [detail] @returns {TaskRow} */
  const task = (card, detail = note(card)) => {
    const carries = card.lock !== undefined && cardCarrying(board, card.lock)?.card === card;
    return {
      kind: "task",
      card,
      lock: card.lock === undefined ? null : { kind: live(card.lock) ? "running" : "ended", sessionId: card.lock },
      count: countOf(card),
      detail,
      agents: carries && card.lock !== undefined && atWork(card.lock),
      carries,
      rose: null,
    };
  };
  /** @type {{ row: Row, rank: string }[]} */
  const rising = [];
  /** @param {ColumnName} name @param {TaskRow} row @returns {TaskRow[]} */
  const stays = (name, row) => {
    const rank = row.carries && row.card.lock !== undefined ? needs(row.card.lock) : null;
    if (rank === null) return [row];
    rising.push({ row: { ...row, rose: name }, rank });
    return [];
  };
  const waiting = cardsIn(board, "Waiting").flatMap((card) => stays("Waiting", task(card, card.waits !== undefined ? { kind: "waits", text: card.waits } : note(card))));
  const doing = cardsIn(board, "Doing").flatMap((card) => stays("Doing", task(card)));
  const todo = cardsIn(board, "Todo").flatMap((card) => stays("Todo", task(card)));
  // Any Done card may rise, the latest drawn or not; those that stay are drawn as Done draws.
  const left = new Set(cardsIn(board, "Done").flatMap((card) => stays("Done", task(card))).map((r) => r.card));
  const done = inDrawnOrder(cardsIn(board, "Done"), drawnAs("Done", whole)).filter((card) => left.has(card)).map((card) => task(card));
  /** @type {LooseRow[]} */
  const idle = [];
  /** @type {LooseRow[]} */
  const over = [];
  for (const sessionId of shown) {
    if (cardCarrying(board, sessionId)) continue;
    const rank = needs(sessionId);
    if (rank !== null) rising.push({ row: { kind: "loose", sessionId }, rank });
    else (live(sessionId) ? idle : over).push({ kind: "loose", sessionId });
  }
  const risen = rising.sort((a, b) => a.rank.localeCompare(b.rank)).map((x) => x.row);
  /** @type {Record<ColumnName, Row[]>} */
  const rows = { Waiting: [...risen, ...waiting], Doing: [...doing, ...idle], Todo: todo, Done: [...done, ...over] };
  return COLUMN_ORDER.map((name) => ({ name, rows: rows[name] }));
}

/** The session a row shows: a dotted card's, or the one its card carries. @param {Row} r */
export const holderOf = (r) => (r.kind === "loose" ? r.sessionId : r.carries ? r.card.lock : undefined);

/** Whether a row of Waiting on you needs the developer now, above the board's Waiting cards: a card risen there, or a dotted one. @param {Row} r */
export const needsNow = (r) => r.kind === "loose" || r.rose !== null;

// Where a card the developer moves on the desk lands: the page draws Done latest first, or only its
// latest, while a move names its place by the card that follows it in the file.
/** How long a move can be undone: the server's UNDO_MS (src/server/board-moves.ts), checked equal by a test. */
export const UNDO_MS = 30_000;

/**
 * How a column's cards are drawn: as in the file, latest first (Done, projects chosen), or only the
 * latest (Done with All), where a card dropped goes to the end and becomes the latest.
 * @typedef {"file" | "reversed" | "latest"} Drawn
 */

/** @param {ColumnName} column @param {boolean} whole @returns {Drawn} */
export const drawnAs = (column, whole) => (column !== "Done" ? "file" : whole ? "reversed" : "latest");

/** A column's cards in the order drawn. @template T @param {T[]} cards @param {Drawn} drawn @returns {T[]} */
const inDrawnOrder = (cards, drawn) => (drawn === "reversed" ? [...cards].reverse() : drawn === "latest" ? cards.slice(-1) : cards);

/**
 * A move's `before`: the title of the card that follows the moved one in the file once it lands at `at`,
 * its place among the cards drawn; undefined, the column's end.
 * @param {string[]} titles the column's cards in the file's order, the moved one left out @param {number} at @param {Drawn} drawn
 */
export function beforeAt(titles, at, drawn) {
  if (drawn === "latest") return undefined;
  return titles[drawn === "reversed" ? titles.length - at : at];
}

/** Whether a card put before `before` in its own column stays where it is. @param {string[]} titles the column's cards in the file's order @param {string} card @param {string | undefined} before */
export function staysPut(titles, card, before) {
  const i = titles.indexOf(card);
  return i !== -1 && titles[i + 1] === before;
}

/**
 * The `before` of one step up (-1) or down (1) of a card in its column, in the order drawn; null when it
 * cannot take that step (the first going up, the last going down, Done with All).
 * @param {string[]} titles the column's cards in the file's order @param {string} card @param {-1 | 1} step @param {Drawn} drawn
 * @returns {{ before: string | undefined } | null}
 */
export function stepped(titles, card, step, drawn) {
  if (drawn === "latest") return null;
  const shown = drawn === "reversed" ? [...titles].reverse() : titles;
  const i = shown.indexOf(card);
  const at = i + step;
  if (i === -1 || at < 0 || at >= shown.length) return null;
  return { before: beforeAt(without(titles, card), at, drawn) };
}

/** A column's titles without the card moved (its first of that title). @param {string[]} titles @param {string} card */
export function without(titles, card) {
  const i = titles.indexOf(card);
  return i === -1 ? titles : [...titles.slice(0, i), ...titles.slice(i + 1)];
}

/** A card's first note, its line under the title. @param {Card} card @returns {Detail | null} */
const note = (card) => (card.notes[0] !== undefined ? { kind: "note", text: card.notes[0] } : null);
