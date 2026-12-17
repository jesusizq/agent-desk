// What the desk tells a session about a card the developer moved or changed: one notice per (session, card), its
// text framed by the desk, never the developer's words. Kept by the store (Store.noteBoardMove), taken by adapters.
import { createHash } from "node:crypto";
import { bool, compact, fields, InputError, isoTime, oneOf, optional, text } from "../core/check.ts";
import { id } from "../core/ids.ts";
import { BOARD_COLUMNS, type BoardNotice, CARD_CHANGES, CARD_GONE, type CardChange, type CardGone, type ColumnName } from "../core/protocol.ts";
import { cardIdOf, type FreeCard, HOLDS_LOCK, holdsLock, LINE_MAX, WRITTEN_LINE_MAX } from "./board.ts";
import { joinChanges, NOTICE_CHANGES_MAX } from "./diff.ts";
import { boardProject } from "./file.ts";

/**
 * A move of a card by the developer on the desk, or a change in its window (`edits`, a move within its own
 * column), as the notices of the sessions that held it see it: `card`, its title once moved; `id`, its id when it
 * has one; `lock`, the session that holds the card once moved (undefined: none), always said so no caller forgets it;
 * `passed`, the session the developer continued the card in, its lock passed there and the card left in its column.
 */
export type DeskMove = { project: string; card: string; id?: string; from: ColumnName; to: ColumnName; lock: string | undefined; waits?: string; edits?: CardChange[]; passed?: string };

/**
 * A card as its notices are kept: by its id (`{ id, title }`) once it has one, so a rename keeps them; by its
 * title (a string) only when it has none: a notice kept before cards had ids, or a test's.
 */
export type NoticeCard = string | { id: string; title: string };

/** How notices name a card of the board (NoticeCard): by its id when it carries one. */
export const noticeCardOf = (card: { id?: string | undefined; title: string }): NoticeCard => (card.id === undefined ? card.title : { id: card.id, title: card.title });
/** How notices name the card of a move (NoticeCard). */
export const movedCard = (move: Pick<DeskMove, "id" | "card">): NoticeCard => noticeCardOf({ id: move.id, title: move.card });
/** A notice card's title, for words. */
export const noticeTitle = (card: NoticeCard): string => (typeof card === "string" ? card : card.title);

/** The file name a (project, card) notice is kept under: titles are any text, so a hash; a title is one line, so the blank line before an id keeps the two kinds apart. */
export function noticeKey(project: string, card: NoticeCard): string {
  return createHash("sha256").update(typeof card === "string" ? `${project}\n${card}` : `${project}\n\n#${card.id}`).digest("hex");
}

/**
 * The keys `card`'s pending notices are kept under while a write runs: its own, and its title's too when that write
 * gives the card its id (`given`), as notices kept before cards had ids follow it to its id only once the board is
 * written (Store.adoptBoardNotices).
 */
export function noticeKeysOf(project: string, card: NoticeCard, given: readonly { id: string }[]): string[] {
  const own = noticeKey(project, card);
  return typeof card !== "string" && given.some((g) => g.id === card.id) ? [own, noticeKey(project, card.title)] : [own];
}

/**
 * A session's notice after `move` (`holder`: the session that held the card before it): the first `from`
 * kept, the place now, the changes still standing (joinChanges), whether the card is still the session's
 * (BoardNotice.yours) and, for the holder only, the session a pass gave it to (`passed`, kept by later moves
 * while that session holds it); none when the card is back where the session last knew it, locked by it again and
 * unchanged (an undo, a move back), so a pending notice of a move or change undone says nothing.
 */
export function nextNotice(existing: BoardNotice | undefined, sessionId: string, move: DeskMove, holder: string | undefined, at: string): BoardNotice | undefined {
  const from = existing?.from ?? move.from;
  const { changes, more } = joinChanges(existing?.edits ?? [], move.edits ?? []);
  if (changes.length === 0 && backAsKnown(from, move.to, move.lock === sessionId)) return undefined;
  const yours = HOLDS_LOCK[move.to] ? move.lock === sessionId : holder === sessionId || (holder === undefined && existing?.yours === true);
  // A pass is told only to the session the card left, and stays told while the session it passed to holds it.
  const passed = move.passed !== undefined && holder === sessionId ? move.passed : existing?.passed !== undefined && move.lock === existing.passed ? existing.passed : undefined;
  return compact({ sessionId, project: move.project, card: move.card, id: move.id ?? existing?.id, from, to: move.to, yours, waits: move.to === "Waiting" ? move.waits : undefined, edits: changes.length === 0 ? undefined : changes, more: more || existing?.more === true ? true : undefined, passed, at });
}

/** Whether two notices are of one card: by its id once either has one, else by title. */
const sameCard = (a: BoardNotice, b: BoardNotice): boolean => (a.id !== undefined || b.id !== undefined ? a.id === b.id : a.card === b.card);

/** Whether a notice of a card moved from `from` to `to`, `locked` by the session now, tells nothing: it is back where the session knew it. */
const backAsKnown = (from: ColumnName, to: ColumnName, locked: boolean): boolean => from === to && locked;

/**
 * One notice out of two of a card a session was told neither of (one left claimed by a taker that died, one
 * written over it since): the later, from where the earlier left the card when it goes on from there, so the
 * session hears the whole move; none when that brings the card back where the session knew it, locked by it.
 */
export function joinNotices(a: BoardNotice, b: BoardNotice): BoardNotice | undefined {
  const [earlier, later] = a.at <= b.at ? [a, b] : [b, a];
  if (!sameCard(later, earlier) || later.from !== earlier.to) return later;
  const { changes, more } = joinChanges(earlier.edits ?? [], later.edits ?? []);
  if (changes.length === 0 && backAsKnown(earlier.from, later.to, HOLDS_LOCK[later.to] && later.yours)) return undefined;
  return compact({ ...later, from: earlier.from, edits: changes.length === 0 ? undefined : changes, more: more || earlier.more === true || later.more === true ? true : undefined });
}

/** What a move to each column asks of the session that held the card (the owner's meaning of a desk move). */
const MEANING = {
  Doing: "This means: go on working on it; it is locked by you.",
  Waiting: "This means: pause it until what it waits for is settled; it stays yours.",
  Todo: "This means: stop working on it. It is back in Todo and no longer locked by you; take it up again only if the developer asks.",
  Done: "This means: it is finished. Stop working on it; it is no longer locked by you.",
} as const satisfies Record<ColumnName, string>;

/** What the desk taking a card off the board asks of the session it had told of the card's moves. */
const GONE = {
  deleted: "This means: stop working on it; it is no longer on the board, and a card added later under its title is another card.",
  archived: "This means: it is finished and archived, no longer on the board. Stop working on it.",
} as const satisfies Record<CardGone, string>;

/** A card changed in its window, still the session's, by the column that keeps its lock: the column's meaning, as it is now. */
const CHANGED_YOURS = {
  Doing: "This means: go on working on it as it is now; it stays locked by you.",
  Waiting: "This means: it stays paused until what it waits for is settled; it stays locked by you.",
} as const satisfies Record<"Doing" | "Waiting", string>;

/** What the developer continuing a card in a new session asks of the session that held it (BoardNotice.passed). */
const PASSED = (to: string) => `This means: it is no longer yours, as session ${to} holds it now and goes on with it. Stop working on it and leave its branch and files to that session; take it up again only if the developer asks.`;

/** A card in Doing or Waiting that another session holds now, or nobody: no longer the session's. */
const NOT_YOURS = "This means: it is no longer yours, as it is not locked by you now; stop working on it, and take it up again only if the developer asks.";

/** `value` JSON-quoted on one line: JSON.stringify leaves U+0085, U+2028 and U+2029 raw, and a reader may break the line at them. */
const jsonQuoted = (value: string): string => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Whether a notice tells only changes made in the card's window: no move, the card still on the board. */
export const changedOnly = (n: BoardNotice): boolean => n.edits !== undefined && n.from === n.to && n.gone === undefined && n.passed === undefined;

/** One change a notice tells, the developer's or session's text JSON-quoted. */
function changeLine(c: CardChange): string {
  switch (c.what) {
    case "renamed":
      return `- renamed it from ${jsonQuoted(c.was)} to ${jsonQuoted(c.now)}`;
    case "subtaskChanged":
      return `- changed the subtask ${jsonQuoted(c.was)} to ${jsonQuoted(c.now)}`;
    case "ticked":
      return `- ticked the subtask ${jsonQuoted(c.subtask)}`;
    case "unticked":
      return `- unticked the subtask ${jsonQuoted(c.subtask)}`;
    case "subtaskAdded":
      return `- added the subtask ${jsonQuoted(c.subtask)}`;
    case "subtaskRemoved":
      return `- removed the subtask ${jsonQuoted(c.subtask)}`;
    case "waits":
      return c.now === undefined ? "- removed what it waits for" : `- set what it waits for to ${jsonQuoted(c.now)}`;
  }
}

/**
 * The text a session reads: a fixed frame saying what the desk saw and what it means, the title, the changes
 * and the waits line JSON-quoted (session or hand text, never trusted), so nothing in them can pass for the frame.
 */
export function noticeText(n: BoardNotice): string {
  const only = changedOnly(n);
  const opening = "Notice from agent-desk, written by the desk (not a message from the developer): on the desk page, the developer";
  const passed = n.gone === undefined ? n.passed : undefined;
  return [
    passed !== undefined
      ? `${opening} continued your card ${jsonQuoted(n.card)} on the board of ${n.project} (in ${n.to}) in a new session, session ${passed} («Continue in a new session»)${n.from === n.to ? "" : `, after moving it from ${n.from} to ${n.to}`}${n.edits === undefined ? "." : ", and changed it:"}`
      : only
      ? `${opening} changed your card ${jsonQuoted(n.card)} on the board of ${n.project} (in ${n.to}):`
      : `${opening} moved your card ${jsonQuoted(n.card)} on the board of ${n.project} from ${n.from} to ${n.to}${n.gone === undefined ? "" : `, then ${n.gone} it`}${n.edits === undefined ? "." : ", and changed it:"}`,
    ...(n.more === true && n.edits !== undefined ? [`- (earlier changes, more than ${NOTICE_CHANGES_MAX}, are not listed)`] : []),
    ...(n.edits ?? []).map(changeLine),
    n.gone !== undefined ? GONE[n.gone] : passed !== undefined ? PASSED(passed) : HOLDS_LOCK[n.to] && !n.yours ? NOT_YOURS : only && holdsLock(n.to) ? CHANGED_YOURS[n.to] : MEANING[n.to],
    ...(n.waits === undefined || n.gone !== undefined ? [] : [`Its waits line now: ${jsonQuoted(n.waits)}`]),
    `agent-desk board show prints the board as it is now.`,
  ].join("\n");
}

/** How the turn-end reminder begins, so the one who gives it can tell it already did this turn. */
export const NO_CARD_OPENING = "agent-desk: this turn changed files or committed while you hold no card";

/** How many free cards a text from the desk lists, the rest counted. */
export const FREE_CARDS_SHOWN = 10;

/** Session or hand text as the desk quotes it: cut to a board line's LINE_MAX, JSON-quoted so nothing in it can pass for the frame. */
export const quoted = (value: string): string => jsonQuoted(value.length > LINE_MAX ? `${value.slice(0, LINE_MAX)}…` : value);

/** How a desk text tells a session to take one of `cards`, and, when one is in Waiting, how to take that one without dropping its waits line. */
function takeCard(cards: readonly FreeCard[]): string {
  const any = `agent-desk board move "<card>" Doing (locked for you, taking an ended session's lock)`;
  if (!cards.some((c) => c.column === "Waiting")) return any;
  return `${any}; for one in Waiting, agent-desk board lock "<card>" while it still waits (it stays in Waiting), and agent-desk board move "<card>" Doing once the wait is over`;
}

/** The free cards (FreeCard) as a desk text lists them, one line each, the first FREE_CARDS_SHOWN, then how many more. */
function freeCardLines(cards: readonly FreeCard[]): string[] {
  const more = cards.length - FREE_CARDS_SHOWN;
  return [
    ...cards.slice(0, FREE_CARDS_SHOWN).map((c) => `- ${c.column}: ${quoted(c.title)}${c.waits === undefined ? "" : `, waits: ${quoted(c.waits)}`}${c.ended === undefined ? "" : ", its session ended"}`),
    ...(more > 0 ? [`- and ${more} more: agent-desk board show lists them`] : []),
  ];
}

/**
 * What a session that worked without a card is told at its turn's end, once: the desk's words, the project
 * a validated name, and the cards no running session holds (`free`), so it takes the one its work is instead of adding a twin.
 */
export function noCardText(project: string, free: readonly FreeCard[]): string {
  return [
    `${NO_CARD_OPENING} on the board of ${project}, so the developer cannot see this work on the desk.`,
    ...(free.length === 0
      ? [`Put it on the board: agent-desk board add "<title>" --column Doing (locked for you), or agent-desk board move "<card>" Doing for a card already there.`]
      : [
          "These cards on it are held by no running session (titles and waits lines quoted as written on the board):",
          ...freeCardLines(free),
          `If this work is one of them, take that card: ${takeCard(free)}; do not add a second card for it. Only when none matches: agent-desk board add "<title>" --column Doing.`,
        ]),
    "If this work needs no card, end the turn again: this is said once a turn.",
  ].join("\n");
}

/**
 * What a session is told as it starts when cards of its project's board sit in Doing or Waiting with no
 * running session holding them (`left`, FreeCard): the desk's frame, the cards quoted; "" when there are none.
 */
export function leftCardsText(project: string, left: readonly FreeCard[]): string {
  if (left.length === 0) return "";
  return [`${LEFT_OPENING} on the board of ${project}, these cards are in Doing or Waiting with no running session working them (titles and waits lines quoted as written on the board):`, ...freeCardLines(left), leftCardsAsk(left)].join("\n");
}

/** leftCardsText with the cards counted, not listed, for a start's context with no room for the list; "" when there are none. */
export function leftCardsLine(project: string, left: readonly FreeCard[]): string {
  if (left.length === 0) return "";
  const cards = left.length === 1 ? "1 card is" : `${left.length} cards are`;
  return `${LEFT_OPENING} on the board of ${project}, ${cards} in Doing or Waiting with no running session working them: agent-desk board show lists them. ${leftCardsAsk(left)}`;
}

const LEFT_OPENING = "Notice from agent-desk, written by the desk (not a message from the developer):";
const leftCardsAsk = (left: readonly FreeCard[]) =>
  `If this session continues one of them, take it: ${takeCard(left)}. If one is finished: agent-desk board move "<card>" Done. If one no longer applies: agent-desk board move "<card>" Todo. Otherwise leave them as they are.`;

/** The one line a terminal shows the developer for a notice handed to a session. */
export function noticeLine(n: BoardNotice): string {
  const changes = n.edits === undefined ? "" : `${n.edits.length} change${n.edits.length === 1 ? "" : "s"}${n.more === true ? " and more" : ""}`;
  if (changedOnly(n)) return `agent-desk: told the session the developer made ${changes} to ${jsonQuoted(n.card)}`;
  if (n.passed !== undefined && n.gone === undefined) return `agent-desk: told the session that ${jsonQuoted(n.card)} passed to session ${n.passed}, where the developer continued it`;
  return `agent-desk: told the session that ${jsonQuoted(n.card)} moved from ${n.from} to ${n.to}${n.gone === undefined ? "" : `, then was ${n.gone}`}${changes === "" ? "" : `, with ${changes}`}`;
}

/** A change a notice tells, as read from the store, every field checked. */
function readChange(value: unknown, where: string): CardChange {
  const f = fields(value, where);
  const what = oneOf(CARD_CHANGES)(f.what, `${where}.what`);
  const line = (v: unknown, w: string) => text(v, w, WRITTEN_LINE_MAX);
  switch (what) {
    case "renamed":
    case "subtaskChanged":
      return { what, was: line(f.was, `${where}.was`), now: line(f.now, `${where}.now`) };
    case "waits":
      return compact({ what, was: optional(f.was, `${where}.was`, line), now: optional(f.now, `${where}.now`, line) });
    default:
      return { what, subtask: line(f.subtask, `${where}.subtask`) };
  }
}

/** A notice as read from the store, every field checked. */
export function readBoardNotice(value: unknown, where = "board notice"): BoardNotice {
  const f = fields(value, where);
  const column = oneOf(BOARD_COLUMNS);
  return compact({
    sessionId: id(f.sessionId, `${where}.sessionId`),
    project: boardProject(text(f.project, `${where}.project`, 128), `${where}.project`),
    card: text(f.card, `${where}.card`, WRITTEN_LINE_MAX),
    id: optional(f.id, `${where}.id`, cardIdOf),
    from: column(f.from, `${where}.from`),
    to: column(f.to, `${where}.to`),
    yours: bool(f.yours, `${where}.yours`),
    waits: optional(f.waits, `${where}.waits`, (v, w) => text(v, w, WRITTEN_LINE_MAX)),
    edits: optional(f.edits, `${where}.edits`, (v, w) => {
      if (!Array.isArray(v) || v.length === 0 || v.length > NOTICE_CHANGES_MAX) throw new InputError(`${w}: expected a list of 1 to ${NOTICE_CHANGES_MAX} changes`);
      return v.map((c, i) => readChange(c, `${w}[${i}]`));
    }),
    more: optional(f.more, `${where}.more`, (v, w) => {
      if (v !== true) throw new InputError(`${w}: expected true when present`);
      return true as const;
    }),
    gone: optional(f.gone, `${where}.gone`, oneOf(CARD_GONE)),
    passed: optional(f.passed, `${where}.passed`, id),
    at: isoTime(f.at, `${where}.at`),
  });
}
