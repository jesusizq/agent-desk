// @ts-check
// How the work stands: a project board's columns as the Status tab's groups and the Projects view's
// columns, one to one (docs/board.md). The one owner of that mapping; no page state, so it runs and is tested anywhere.

/** @typedef {import("../core/protocol.ts").DeskBoard} DeskBoard */
/** @typedef {import("../core/protocol.ts").Card} Card */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Subtask} Subtask */
/** @typedef {import("../core/protocol.ts").ReviewProgress} ReviewProgress */

/**
 * Who works a card: this session, another one still running (by id), or none: its lock names a session that
 * ended, or one the desk does not know, which the lock rules count as ended (docs/board.md › Locks); its id
 * kept, the way to what that session did when the desk still has it.
 * @typedef {{ kind: "own" } | { kind: "other", sessionId: string } | { kind: "ended", sessionId: string }} Lock
 */
/** What a task's line under its title says: its first note, what it waits for, or that its session waits on a question (`own`: this one). @typedef {{ kind: "note" | "waits", text: string } | { kind: "asks", own: boolean }} Detail */
/**
 * A card as its group shows it: its subtasks ticked of all (`count`), listed only In progress; `agents`, the
 * running agents of the session that holds it go under it; `asks`, that session waits on a question;
 * `carries`, the session holding it is shown in it (its first card, In progress first); `rose`, the column
 * it stays in on the board while it shows in Waiting on you, its session needing the developer.
 * @typedef {{ kind: "task", card: Card, lock: Lock | null, count: { done: number, total: number } | null, detail: Detail | null, subtasks: Subtask[] | null, links: string[], agents: boolean, asks: boolean, carries: boolean, rose: ColumnName | null }} TaskRow
 */
/** A review the session opened, waiting on the developer. @typedef {{ kind: "review", id: string, title: string, progress?: ReviewProgress }} ReviewRow */
/** The session's running agents when it holds no card In progress. @typedef {{ kind: "running" }} RunningRow */
/** A session of the project that holds none of its cards: a dotted card of its own. @typedef {{ kind: "loose", sessionId: string }} LooseRow */
/** @typedef {TaskRow | ReviewRow | RunningRow | LooseRow} Row */
/** One group, named by its board column: Waiting is Waiting on you, Doing is In progress, then To do and Done. @typedef {{ name: ColumnName, rows: Row[] }} Group */
/**
 * Where the groups come from: the board (and when it last changed), no board yet, or a board that could
 * not be read and why. `task`: the title of the card this session holds (In progress first), which its questions carry.
 * @typedef {{ source: { kind: "board", updatedAt: string } | { kind: "none" } | { kind: "unreadable", reason: string }, groups: Group[], task: string | null }} Status
 */

/** The columns in the order the desk draws them, in Projects and the Status tab: Waiting on you first, where the developer acts. */
export const COLUMN_ORDER = /** @type {const} */ (["Waiting", "Doing", "Todo", "Done"]);

/**
 * What both views make of a board's cards: each column's cards, and a card as its row. `own`: the
 * session whose cards say This session (none in Projects); `carriers`: the columns, in order, whose first
 * card a session holds carries it; `atWork(id)`: that session's agents go under that card.
 * @param {{ board: DeskBoard | undefined, own: string | null, carriers: readonly ColumnName[], live: (id: string) => boolean, asking: (id: string) => boolean, atWork: (id: string) => boolean }} of
 */
function cardRows({ board, own, carriers, live, asking, atWork }) {
  const columns = board !== undefined && "columns" in board ? board.columns : [];
  /** @param {ColumnName} name */
  const cards = (name) => columns.find((c) => c.name === name)?.cards ?? [];
  /** The card that carries each session holding one. @type {Map<string, Card>} */
  const carrier = new Map();
  for (const card of carriers.flatMap(cards)) if (card.lock !== undefined && !carrier.has(card.lock)) carrier.set(card.lock, card);
  /** @param {Card} card */
  const carries = (card) => card.lock !== undefined && carrier.get(card.lock) === card;
  /** @param {Card} card @returns {Lock | null} */
  const lockOf = (card) => (card.lock === undefined ? null : card.lock === own ? { kind: "own" } : live(card.lock) ? { kind: "other", sessionId: card.lock } : { kind: "ended", sessionId: card.lock });
  /** @param {Card} card @param {{ detail?: Detail | null, list?: boolean }} [how] @returns {TaskRow} */
  const task = (card, { detail = note(card), list = false } = {}) => ({
    kind: "task",
    card,
    lock: lockOf(card),
    count: card.subtasks.length ? { done: card.subtasks.filter((t) => t.done).length, total: card.subtasks.length } : null,
    detail,
    subtasks: list && card.subtasks.length ? card.subtasks : null,
    links: list ? card.links : [],
    agents: carries(card) && card.lock !== undefined && atWork(card.lock),
    asks: card.lock !== undefined && asking(card.lock),
    carries: carries(card),
    rose: null,
  });
  /** @param {Card} card */
  const waitRow = (card) => task(card, { detail: card.waits !== undefined ? { kind: "waits", text: card.waits } : note(card) });
  const source = board === undefined ? { kind: /** @type {const} */ ("none") } : "unreadable" in board ? { kind: /** @type {const} */ ("unreadable"), reason: board.unreadable } : board.exists ? { kind: /** @type {const} */ ("board"), updatedAt: board.updatedAt } : { kind: /** @type {const} */ ("none") };
  return { cards, task, waitRow, source, carrier };
}

/** @param {Partial<Record<ColumnName, Row[]>>} rows @returns {Group[]} */
const inOrder = (rows) => COLUMN_ORDER.map((name) => ({ name, rows: rows[name] ?? [] }));

/**
 * The Status tab's groups for session `sessionId`: the board's columns (COLUMN_ORDER), a card held by a
 * session that waits on a question also under Waiting (its own copy without the lock tag: its In progress row has it), the
 * session's open reviews there too, and its running agents under the card it holds In progress (else on a
 * row of their own, first In progress: To do and Done draw no agents).
 * @param {{ board: DeskBoard | undefined, sessionId: string, live: (id: string) => boolean, asking: (id: string) => boolean, reviews: { id: string, title: string, progress?: ReviewProgress }[], running: boolean }} of
 * @returns {Status}
 */
export function statusOf({ board, sessionId, live, asking, reviews, running }) {
  const { cards, task, waitRow, source } = cardRows({ board, own: sessionId, carriers: ["Doing"], live, asking, atWork: (id) => running && id === sessionId });
  const own = [...cards("Doing"), ...cards("Waiting"), ...cards("Todo"), ...cards("Done")].filter((c) => c.lock === sessionId);
  /** @type {Row[]} */
  const doing = cards("Doing").map((card) => task(card, { list: true }));
  if (running && !cards("Doing").some((c) => c.lock === sessionId)) doing.unshift({ kind: "running" });
  /** @type {Row[]} */
  const waiting = [
    ...cards("Doing")
      .filter((card) => card.lock !== undefined && asking(card.lock))
      .map((card) => ({ ...task(card, { detail: { kind: "asks", own: card.lock === sessionId } }), ...(card.lock === sessionId ? { lock: null } : {}), agents: false })),
    ...cards("Waiting").map(waitRow),
    ...reviews.map(reviewRow),
  ];
  return {
    source,
    groups: inOrder({ Doing: doing, Waiting: waiting, Todo: cards("Todo").map((card) => task(card)), Done: cards("Done").map((card) => task(card)) }),
    task: own[0]?.title ?? null,
  };
}

/**
 * A project's columns in Projects (COLUMN_ORDER), no session's own. Each session is shown in the first card
 * it holds (In progress first), its agents under it; while it needs the developer (`needs`: text that sorts
 * first the session that needs them most, null while it does not) that card shows in Waiting on you instead, `rose` naming the column
 * it stays in on the board, which the page never changes. Of the sessions the page shows (`shown`), each
 * holding none of the cards gets a dotted card of its own: in Waiting on you while it needs the developer,
 * else In progress while it runs, else Done (In progress would claim it works). Waiting on you holds those
 * first, the one that needs the developer most first, then the board's Waiting cards. `whole`: Done complete, latest first; else
 * only Done's latest (its list's end: `board move` appends).
 * @param {{ board: DeskBoard | undefined, live: (id: string) => boolean, asking: (id: string) => boolean, atWork: (id: string) => boolean, needs: (id: string) => string | null, shown: readonly string[], whole: boolean }} of
 * @returns {Omit<Status, "task">}
 */
export function projectStatusOf({ board, live, asking, atWork, needs, shown, whole }) {
  const { cards, task, waitRow, source, carrier } = cardRows({ board, own: null, carriers: ["Doing", "Waiting", "Todo", "Done"], live, asking, atWork });
  /** @type {{ row: Row, rank: string }[]} */
  const rising = [];
  /** @param {ColumnName} name @param {TaskRow} row @returns {TaskRow[]} */
  const stays = (name, row) => {
    const rank = row.carries && row.card.lock !== undefined ? needs(row.card.lock) : null;
    if (rank === null) return [row];
    rising.push({ row: { ...row, rose: name }, rank });
    return [];
  };
  const waiting = cards("Waiting").flatMap((card) => stays("Waiting", waitRow(card)));
  const doing = cards("Doing").flatMap((card) => stays("Doing", task(card)));
  const todo = cards("Todo").flatMap((card) => stays("Todo", task(card)));
  // Any Done card may rise, the latest drawn or not; those that stay are drawn as Done draws.
  const left = new Set(cards("Done").flatMap((card) => stays("Done", task(card))).map((r) => r.card));
  const done = inDrawnOrder(cards("Done"), drawnAs("Done", whole)).filter((card) => left.has(card)).map((card) => task(card));
  /** @type {LooseRow[]} */
  const idle = [];
  /** @type {LooseRow[]} */
  const over = [];
  for (const sessionId of shown) {
    if (carrier.has(sessionId)) continue;
    const rank = needs(sessionId);
    if (rank !== null) rising.push({ row: { kind: "loose", sessionId }, rank });
    else (live(sessionId) ? idle : over).push({ kind: "loose", sessionId });
  }
  const risen = rising.sort((a, b) => a.rank.localeCompare(b.rank)).map((x) => x.row);
  return { source, groups: inOrder({ Waiting: [...risen, ...waiting], Doing: [...doing, ...idle], Todo: todo, Done: [...done, ...over] }) };
}

/** The session a row shows: a dotted card's, or the one its card carries. @param {Row} r */
export const holderOf = (r) => (r.kind === "loose" ? r.sessionId : r.kind === "task" && r.carries ? r.card.lock : undefined);

/** Whether a row of Waiting on you needs the developer now, above the board's Waiting cards: a card risen there, or a dotted one. @param {Row} r */
export const needsNow = (r) => r.kind === "loose" || (r.kind === "task" && r.rose !== null);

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

/** @param {{ id: string, title: string, progress?: ReviewProgress }} r @returns {ReviewRow} */
const reviewRow = (r) => ({ kind: "review", id: r.id, title: r.title, ...(r.progress ? { progress: r.progress } : {}) });

/** A card's first note, its line under the title. @param {Card} card @returns {Detail | null} */
const note = (card) => (card.notes[0] !== undefined ? { kind: "note", text: card.notes[0] } : null);
