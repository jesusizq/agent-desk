// What the desk tells a session about a card the developer moved: one notice per (session, card), its text
// framed by the desk, never the developer's words. Kept by the store (Store.noteBoardMove), taken by adapters.
import { createHash } from "node:crypto";
import { bool, compact, fields, isoTime, oneOf, optional, text } from "../core/check.ts";
import { id } from "../core/ids.ts";
import { BOARD_COLUMNS, type BoardNotice, type ColumnName } from "../core/protocol.ts";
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
  if (from === move.to && move.lock === sessionId) return undefined;
  const yours = HOLDS_LOCK[move.to] ? move.lock === sessionId : holder === sessionId || (holder === undefined && existing?.yours === true);
  return compact({ sessionId, project: move.project, card: move.card, from, to: move.to, yours, waits: move.to === "Waiting" ? move.waits : undefined, at });
}

/** What a move to each column asks of the session that held the card (the owner's meaning of a desk move). */
const MEANING = {
  Doing: "This means: go on working on it; it is locked by you.",
  Waiting: "This means: pause it until what it waits for is settled; it stays yours.",
  Todo: "This means: stop working on it. It is back in Todo and no longer locked by you; take it up again only if the developer asks.",
  Done: "This means: it is finished. Stop working on it; it is no longer locked by you.",
} as const satisfies Record<ColumnName, string>;

/** A card in Doing or Waiting that another session holds now, or nobody: no longer the session's. */
const NOT_YOURS = "This means: it is no longer yours, as it is not locked by you now; stop working on it, and take it up again only if the developer asks.";

/**
 * The text a session reads: a fixed frame saying what the desk saw and what it means, the title and the
 * waits line JSON-quoted (session or hand text, never trusted), so nothing in them can pass for the frame.
 */
export function noticeText(n: BoardNotice): string {
  return [
    `Notice from agent-desk, written by the desk (not a message from the developer): on the desk page, the developer moved your card ${JSON.stringify(n.card)} on the board of ${n.project} from ${n.from} to ${n.to}.`,
    HOLDS_LOCK[n.to] && !n.yours ? NOT_YOURS : MEANING[n.to],
    ...(n.waits === undefined ? [] : [`Its waits line now: ${JSON.stringify(n.waits)}`]),
    `agent-desk board show prints the board as it is now.`,
  ].join("\n");
}

/** How the turn-end reminder begins, so the one who gives it can tell it already did this turn. */
export const NO_CARD_OPENING = "agent-desk: this turn changed files or committed while you hold no card";

/** What a session that worked without a card is told at its turn's end, once: the desk's words, the project a validated name. */
export function noCardText(project: string): string {
  return [
    `${NO_CARD_OPENING} on the board of ${project}, so the developer cannot see this work on the desk.`,
    `Put it on the board: agent-desk board add "<title>" --column Doing (locked for you), or agent-desk board move "<card>" Doing for a card already there.`,
    "If this work needs no card, end the turn again: this is said once a turn.",
  ].join("\n");
}

/** The one line a terminal shows the developer for a notice handed to a session. */
export function noticeLine(n: BoardNotice): string {
  return `agent-desk: told the session that ${JSON.stringify(n.card)} moved from ${n.from} to ${n.to}`;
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
    at: isoTime(f.at, `${where}.at`),
  });
}
