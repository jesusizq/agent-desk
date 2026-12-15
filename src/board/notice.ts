// What the desk tells a session about a card the developer moved: one notice per (session, card), its text
// framed by the desk, never the developer's words. Kept by the store (Store.noteBoardMove), taken by adapters.
import { createHash } from "node:crypto";
import { bool, compact, fields, isoTime, oneOf, optional, text } from "../core/check.ts";
import { id } from "../core/ids.ts";
import { BOARD_COLUMNS, type BoardNotice, CARD_GONE, type CardGone, type ColumnName } from "../core/protocol.ts";
import { type FreeCard, LINE_MAX } from "./board.ts";
import { boardProject } from "./file.ts";

/**
 * A move of a card by the developer on the desk, as the notices of the sessions that held it see it: `lock`,
 * the session that holds the card once moved (undefined: none), always said so no caller forgets it.
 */
export type DeskMove = { project: string; card: string; from: ColumnName; to: ColumnName; lock: string | undefined; waits?: string };

/** The file name a (project, card) notice is kept under: titles are any text, so a hash of both. */
export function noticeKey(project: string, card: string): string {
  return createHash("sha256").update(`${project}\n${card}`).digest("hex");
}

/** The columns where a card keeps its lock; reaching the others releases it (moveCard). */
const HOLDS_LOCK = { Doing: true, Waiting: true, Todo: false, Done: false } as const satisfies Record<ColumnName, boolean>;

/**
 * A session's notice after `move` (`holder`: the session that held the card before it): the first `from`
 * kept, the place now and whether the card is still the session's (BoardNotice.yours); none when the card
 * is back where the session last knew it and locked by it again (an undo, a move back), so a pending notice
 * of a move undone says nothing.
 */
export function nextNotice(existing: BoardNotice | undefined, sessionId: string, move: DeskMove, holder: string | undefined, at: string): BoardNotice | undefined {
  const from = existing?.from ?? move.from;
  if (backAsKnown(from, move.to, move.lock === sessionId)) return undefined;
  const yours = HOLDS_LOCK[move.to] ? move.lock === sessionId : holder === sessionId || (holder === undefined && existing?.yours === true);
  return compact({ sessionId, project: move.project, card: move.card, from, to: move.to, yours, waits: move.to === "Waiting" ? move.waits : undefined, at });
}

/** Whether a notice of a card moved from `from` to `to`, `locked` by the session now, tells nothing: it is back where the session knew it. */
const backAsKnown = (from: ColumnName, to: ColumnName, locked: boolean): boolean => from === to && locked;

/**
 * One notice out of two of a card a session was told neither of (one left claimed by a taker that died, one
 * written over it since): the later, from where the earlier left the card when it goes on from there, so the
 * session hears the whole move; none when that brings the card back where the session knew it, locked by it.
 */
export function joinNotices(a: BoardNotice, b: BoardNotice): BoardNotice | undefined {
  const [earlier, later] = a.at <= b.at ? [a, b] : [b, a];
  if (later.card !== earlier.card || later.from !== earlier.to) return later;
  if (backAsKnown(earlier.from, later.to, HOLDS_LOCK[later.to] && later.yours)) return undefined;
  return { ...later, from: earlier.from };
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

/** A card in Doing or Waiting that another session holds now, or nobody: no longer the session's. */
const NOT_YOURS = "This means: it is no longer yours, as it is not locked by you now; stop working on it, and take it up again only if the developer asks.";

/** `value` JSON-quoted on one line: JSON.stringify leaves U+0085, U+2028 and U+2029 raw, and a reader may break the line at them. */
const jsonQuoted = (value: string): string => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * The text a session reads: a fixed frame saying what the desk saw and what it means, the title and the
 * waits line JSON-quoted (session or hand text, never trusted), so nothing in them can pass for the frame.
 */
export function noticeText(n: BoardNotice): string {
  return [
    `Notice from agent-desk, written by the desk (not a message from the developer): on the desk page, the developer moved your card ${jsonQuoted(n.card)} on the board of ${n.project} from ${n.from} to ${n.to}${n.gone === undefined ? "" : `, then ${n.gone} it`}.`,
    n.gone !== undefined ? GONE[n.gone] : HOLDS_LOCK[n.to] && !n.yours ? NOT_YOURS : MEANING[n.to],
    ...(n.waits === undefined || n.gone !== undefined ? [] : [`Its waits line now: ${jsonQuoted(n.waits)}`]),
    `agent-desk board show prints the board as it is now.`,
  ].join("\n");
}

/** How the turn-end reminder begins, so the one who gives it can tell it already did this turn. */
export const NO_CARD_OPENING = "agent-desk: this turn changed files or committed while you hold no card";

/** How many free cards a text from the desk lists, the rest counted. */
export const FREE_CARDS_SHOWN = 10;

/** Session or hand text as the desk quotes it: cut to a board line's LINE_MAX, JSON-quoted so nothing in it can pass for the frame. */
const quoted = (value: string): string => jsonQuoted(value.length > LINE_MAX ? `${value.slice(0, LINE_MAX)}…` : value);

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
  return [
    `Notice from agent-desk, written by the desk (not a message from the developer): on the board of ${project}, these cards are in Doing or Waiting with no running session working them (titles and waits lines quoted as written on the board):`,
    ...freeCardLines(left),
    `If this session continues one of them, take it: ${takeCard(left)}. If one is finished: agent-desk board move "<card>" Done. If one no longer applies: agent-desk board move "<card>" Todo. Otherwise leave them as they are.`,
  ].join("\n");
}

/** The one line a terminal shows the developer for a notice handed to a session. */
export function noticeLine(n: BoardNotice): string {
  return `agent-desk: told the session that ${jsonQuoted(n.card)} moved from ${n.from} to ${n.to}${n.gone === undefined ? "" : `, then was ${n.gone}`}`;
}

/** A notice as read from the store, every field checked. */
export function readBoardNotice(value: unknown, where = "board notice"): BoardNotice {
  const f = fields(value, where);
  const column = oneOf(BOARD_COLUMNS);
  return compact({
    sessionId: id(f.sessionId, `${where}.sessionId`),
    project: boardProject(text(f.project, `${where}.project`, 128), `${where}.project`),
    card: text(f.card, `${where}.card`, 4096),
    from: column(f.from, `${where}.from`),
    to: column(f.to, `${where}.to`),
    yours: bool(f.yours, `${where}.yours`),
    waits: optional(f.waits, `${where}.waits`, (v, w) => text(v, w, 4096)),
    gone: optional(f.gone, `${where}.gone`, oneOf(CARD_GONE)),
    at: isoTime(f.at, `${where}.at`),
  });
}
