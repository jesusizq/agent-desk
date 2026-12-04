// @ts-check
// How a session's work stands: its project board's columns as the Status tab's groups, one to one
// (docs/board.md). The one owner of that mapping; no page state, so it runs and is tested anywhere.

/** @typedef {import("../core/protocol.ts").DeskBoard} DeskBoard */
/** @typedef {import("../core/protocol.ts").Card} Card */
/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */
/** @typedef {import("../core/protocol.ts").Subtask} Subtask */
/** @typedef {import("../core/protocol.ts").ReviewProgress} ReviewProgress */

/** Who works a card: this session, another the desk knows (by id), or one it does not know. @typedef {{ kind: "own" } | { kind: "other", sessionId: string } | { kind: "unknown" }} Lock */
/** What a task's line under its title says: its first note, what it waits for, or that its session waits on a question (`own`: this one). @typedef {{ kind: "note" | "waits", text: string } | { kind: "asks", own: boolean }} Detail */
/**
 * A card as its group shows it: its subtasks ticked of all (`count`), listed only In progress; `agents`, this
 * session's running agents go under it (only In progress); `asks`, the session that holds it waits on a question.
 * @typedef {{ kind: "task", card: Card, lock: Lock | null, count: { done: number, total: number } | null, detail: Detail | null, subtasks: Subtask[] | null, links: string[], agents: boolean, asks: boolean }} TaskRow
 */
/** A review the session opened, waiting on the developer. @typedef {{ kind: "review", id: string, title: string, progress?: ReviewProgress }} ReviewRow */
/** The session's running agents when it holds no card In progress. @typedef {{ kind: "running" }} RunningRow */
/** @typedef {TaskRow | ReviewRow | RunningRow} Row */
/** One group, named by its board column: Doing is In progress, Waiting is Waiting on you, then To do and Done. @typedef {{ name: ColumnName, rows: Row[] }} Group */
/**
 * Where the groups come from: the board (and when it last changed), no board yet, or a board that could
 * not be read and why. `task`: the title of the card this session holds (In progress first), which its questions carry.
 * @typedef {{ source: { kind: "board", updatedAt: string } | { kind: "none" } | { kind: "unreadable", reason: string }, groups: Group[], task: string | null }} Status
 */

/**
 * The Status tab's groups for session `sessionId`: the board's columns in their order, a card held by a
 * session that waits on a question also under Waiting (its own copy without the lock tag: its In progress row has it), the
 * session's open reviews there too, and its running agents under the card it holds In progress (else on a
 * row of their own, first In progress: To do and Done draw no agents).
 * @param {{ board: DeskBoard | undefined, sessionId: string, known: (id: string) => boolean, asking: (id: string) => boolean, reviews: { id: string, title: string, progress?: ReviewProgress }[], running: boolean }} of
 * @returns {Status}
 */
export function statusOf({ board, sessionId, known, asking, reviews, running }) {
  const columns = board !== undefined && "columns" in board ? board.columns : [];
  /** @param {ColumnName} name */
  const cards = (name) => columns.find((c) => c.name === name)?.cards ?? [];
  const own = [...cards("Doing"), ...cards("Waiting"), ...cards("Todo"), ...cards("Done")].filter((c) => c.lock === sessionId);
  const held = own[0];
  const working = cards("Doing").find((c) => c.lock === sessionId);
  /** @param {Card} card @returns {Lock | null} */
  const lockOf = (card) => (card.lock === undefined ? null : card.lock === sessionId ? { kind: "own" } : known(card.lock) ? { kind: "other", sessionId: card.lock } : { kind: "unknown" });
  /** @param {Card} card @param {{ detail?: Detail | null, list?: boolean }} [how] @returns {TaskRow} */
  const task = (card, { detail = note(card), list = false } = {}) => ({
    kind: "task",
    card,
    lock: lockOf(card),
    count: card.subtasks.length ? { done: card.subtasks.filter((t) => t.done).length, total: card.subtasks.length } : null,
    detail,
    subtasks: list && card.subtasks.length ? card.subtasks : null,
    links: list ? card.links : [],
    agents: running && card === working,
    asks: card.lock !== undefined && asking(card.lock),
  });
  /** @type {Row[]} */
  const doing = cards("Doing").map((card) => task(card, { list: true }));
  if (running && working === undefined) doing.unshift({ kind: "running" });
  /** @type {Row[]} */
  const waiting = [
    ...cards("Doing")
      .filter((card) => card.lock !== undefined && asking(card.lock))
      .map((card) => ({ ...task(card, { detail: { kind: "asks", own: card.lock === sessionId } }), ...(card.lock === sessionId ? { lock: null } : {}), agents: false })),
    ...cards("Waiting").map((card) => task(card, { detail: card.waits !== undefined ? { kind: "waits", text: card.waits } : note(card) })),
    ...reviews.map((r) => /** @type {ReviewRow} */ ({ kind: "review", id: r.id, title: r.title, ...(r.progress ? { progress: r.progress } : {}) })),
  ];
  const source = board === undefined ? { kind: /** @type {const} */ ("none") } : "unreadable" in board ? { kind: /** @type {const} */ ("unreadable"), reason: board.unreadable } : board.exists ? { kind: /** @type {const} */ ("board"), updatedAt: board.updatedAt } : { kind: /** @type {const} */ ("none") };
  return {
    source,
    groups: [
      { name: "Doing", rows: doing },
      { name: "Waiting", rows: waiting },
      { name: "Todo", rows: cards("Todo").map((card) => task(card)) },
      { name: "Done", rows: cards("Done").map((card) => task(card)) },
    ],
    task: held?.title ?? null,
  };
}

/** A card's first note, its line under the title. @param {Card} card @returns {Detail | null} */
const note = (card) => (card.notes[0] !== undefined ? { kind: "note", text: card.notes[0] } : null);
