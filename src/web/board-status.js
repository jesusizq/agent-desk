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
/**
 * What a session that runs no more left of a card it worked: since when (null: not known), and how many of
 * its agents did not finish.
 * @typedef {{ since: string | null, unfinished: number }} Left
 */
/** What a task's line under its title says: its first note, or what it waits for. @typedef {{ kind: "note" | "waits", text: string }} Detail */
/**
 * A card as its column shows it: its subtasks ticked of all (`count`); `carries`, the session holding it is shown
 * in it (cardCarrying); In progress, the cards one running session holds one after another are drawn as one card:
 * `joins`, it follows a card of that session, and `line`, that session's id on the last of them, which says what
 * the session does (null on the others and in every other column); `rose`, the column it stays in on the board
 * while it shows in Waiting on you, its session needing the developer; `left`, a card In progress no running
 * session works, so not work under way: what its session left (nothing known with no session on it), null anywhere else.
 * @typedef {{ kind: "task", card: Card, lock: Lock | null, count: { done: number, total: number } | null, detail: Detail | null, carries: boolean, joins: boolean, line: string | null, rose: ColumnName | null, left: Left | null }} TaskRow
 */
/** A session of the project that holds none of its cards: a dotted card of its own. @typedef {{ kind: "loose", sessionId: string }} LooseRow */
/** @typedef {TaskRow | LooseRow} Row */
/**
 * One group, named by its board column: Waiting is Waiting on you, Doing is In progress, then To do and Done;
 * `folds`, how many of its cards Done drawn folded leaves out (0 in the other columns).
 * @typedef {{ name: ColumnName, rows: Row[], folds: number }} Group
 */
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
 * only Done's DONE_LATEST latest (its list's end: `board move` appends), latest first.
 * `left`: what a session that runs no more left (Left), asked only of a lock that ended. `quiet`: what it
 * needs waits at the developer's pace (a review its ended session left unsent), which raises a card only
 * out of Done, where it would read as finished; in any other column it stays, its line on it.
 * @param {{ board: DeskBoard | undefined, live: (id: string) => boolean, left: (id: string) => Left, needs: (id: string) => string | null, quiet: (id: string) => boolean, shown: readonly string[], whole: boolean }} of
 * @returns {Group[]}
 */
export function projectStatusOf({ board, live, left, needs, quiet, shown, whole }) {
  /** @param {ColumnName} name @param {Card} card @returns {TaskRow} */
  const task = (name, card) => {
    const carries = card.lock !== undefined && cardCarrying(board, card.lock)?.card === card;
    /** @type {Lock | null} */
    const lock = card.lock === undefined ? null : { kind: live(card.lock) ? "running" : "ended", sessionId: card.lock };
    return {
      kind: "task",
      card,
      lock,
      count: countOf(card),
      detail: name === "Waiting" && card.waits !== undefined ? { kind: "waits", text: card.waits } : note(card),
      carries,
      joins: false,
      line: null,
      rose: null,
      left: name !== "Doing" || lock?.kind === "running" ? null : lock ? left(lock.sessionId) : NOBODY,
    };
  };
  /** @type {{ row: Row, rank: string }[]} */
  const rising = [];
  /** @param {ColumnName} name @param {TaskRow} row @returns {TaskRow[]} */
  const stays = (name, row) => {
    const lock = row.carries ? row.card.lock : undefined;
    const rank = lock === undefined || (name !== "Done" && quiet(lock)) ? null : needs(lock);
    if (rank === null) return [row];
    rising.push({ row: { ...row, rose: name }, rank });
    return [];
  };
  /** @param {ColumnName} name */
  const staying = (name) => cardsIn(board, name).flatMap((card) => stays(name, task(name, card)));
  const waiting = staying("Waiting");
  const doing = joined(staying("Doing"));
  const todo = staying("Todo");
  // Any Done card may rise, the latest drawn or not; those that stay are drawn as Done draws.
  const stayed = new Map(staying("Done").map((r) => [r.card, r]));
  const done = inDrawnOrder(cardsIn(board, "Done"), drawnAs("Done", whole)).flatMap((card) => stayed.get(card) ?? []);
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
  const folds = Math.max(0, cardsIn(board, "Done").length - DONE_LATEST);
  return COLUMN_ORDER.map((name) => ({ name, rows: rows[name], folds: name === "Done" ? folds : 0 }));
}

/**
 * The mark beside a card's title, drawn in column `drawnIn`: it needs the developer; In progress, work under
 * way or left by a session that runs no more; it waits on something else; none on the slim cards of To do and Done.
 * @param {TaskRow} r @param {ColumnName} drawnIn @returns {"you" | "doing" | "left" | "wait" | null}
 */
export function markOf(r, drawnIn) {
  if (r.rose !== null) return "you";
  if (drawnIn === "Doing") return r.left ? "left" : "doing";
  return drawnIn === "Waiting" ? "wait" : null;
}

/**
 * Since when a session runs no more, for whoever asks (the store's archive, the desk's state, a left card):
 * when it ended, by its record (`endedAt`, only on a session `ended`: one that ran again after an end keeps no
 * end), else when the desk first found its process gone (`goneSince`); undefined while neither is known.
 * @param {Pick<import("../core/protocol.ts").Session, "state" | "endedAt" | "goneSince">} s
 */
export const stoppedAt = (s) => (s.state === "ended" ? s.endedAt : undefined) ?? s.goneSince;

/** The session a row shows: a dotted card's, or the one its card carries. @param {Row} r */
export const holderOf = (r) => (r.kind === "loose" ? r.sessionId : r.carries ? r.card.lock : undefined);

/** Whether a row of Waiting on you needs the developer now, above the board's Waiting cards: a card risen there, or a dotted one. @param {Row} r */
export const needsNow = (r) => r.kind === "loose" || r.rose !== null;

// Where a card the developer moves on the desk lands: the page draws Done latest first, whole or only its
// latest, while a move names its place by the card that follows it in the file.
/** How long a move can be undone: the server's UNDO_MS (src/server/board-moves.ts), checked equal by a test. */
export const UNDO_MS = 30_000;

/** How many of each project's Done cards the board draws while Done is folded. */
export const DONE_LATEST = 3;

/**
 * How a column's cards are drawn: as in the file, latest first (Done unfolded), or only the latest
 * DONE_LATEST, latest first (Done folded), where a card dropped goes to the end and becomes the latest.
 * @typedef {"file" | "reversed" | "latest"} Drawn
 */

/** @param {ColumnName} column @param {boolean} whole Done unfolded @returns {Drawn} */
export const drawnAs = (column, whole) => (column !== "Done" ? "file" : whole ? "reversed" : "latest");

/** A column's cards in the order drawn. @template T @param {T[]} cards @param {Drawn} drawn @returns {T[]} */
const inDrawnOrder = (cards, drawn) => (drawn === "file" ? cards : drawn === "reversed" ? [...cards].reverse() : cards.slice(-DONE_LATEST).reverse());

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
 * cannot take that step (the first going up, the last going down, Done folded).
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

/** The session running that holds a card, by its id; null without one. @param {TaskRow | undefined} r */
const runningOn = (r) => (r?.lock?.kind === "running" ? r.lock.sessionId : null);

/**
 * In progress, the cards one running session holds one after another, drawn as one card: each joins the card
 * before it, and the last says what that session does (TaskRow). Cards of it apart in the file stay apart, each
 * with that line. @param {TaskRow[]} rows the column's cards that stay there, in the order drawn @returns {TaskRow[]}
 */
const joined = (rows) =>
  rows.map((r, i) => {
    const sid = runningOn(r);
    return { ...r, joins: sid !== null && runningOn(rows[i - 1]) === sid, line: sid !== null && runningOn(rows[i + 1]) !== sid ? sid : null };
  });

/** A card In progress no session took: nothing was left on it. @type {Left} */
const NOBODY = { since: null, unfinished: 0 };

/** A card's first note, its line under the title. @param {Card} card @returns {Detail | null} */
const note = (card) => (card.notes[0] !== undefined ? { kind: "note", text: card.notes[0] } : null);
