// A project's board (board.md): parsed tolerantly, and changed line by line, so what people write by
// hand (notes, blank lines, other indented text) survives every write untouched.
import { createHash } from "node:crypto";
import { compact, InputError, text } from "../core/check.ts";
import { ID_PATTERN } from "../core/ids.ts";
import type { LockRules } from "../core/continued.ts";
import { BOARD_COLUMNS, type Board, type BoardView, type Card, type ColumnName, type Subtask } from "../core/protocol.ts";
import { CARD_ID, HOLDS_LOCK, idAtEnd, staleWord } from "../web/board-rules.js";
import { codePointOf, hiddenAdvice, hiddenIn, lineTrim } from "../web/input-rules.js";

export type { Board, BoardView, Card, Column, ColumnName, Subtask } from "../core/protocol.ts";
export type { LockRules } from "../core/continued.ts";
export { CARD_ID, HOLDS_LOCK, holdsLock } from "../web/board-rules.js";

/** A card's id as an input gives it (a protocol file, a request's body), checked against CARD_ID. */
export function cardIdOf(value: unknown, where: string): string {
  const id = text(value, where, 64);
  if (!CARD_ID.test(id)) throw new InputError(`${where}: expected a card's id, 6 lowercase hex characters with a letter and a digit at least, got ${JSON.stringify(id)}`);
  return id;
}

/** A board larger than this is refused: it is read whole into an agent's context and on every write. */
export const BOARD_MAX_CHARS = 1024 * 1024;
/** A card title, a subtask or a waits text written through the CLI: one line of at most this. */
export const LINE_MAX = 300;
/** The longest line text a board admits as written by hand: bounded only by the board's own size, so whatever carries one (a notice, a request) admits as much. */
export const WRITTEN_LINE_MAX = BOARD_MAX_CHARS;
/**
 * The board commands only the orchestrating session runs: those that change the board or a note, and `brief`, which
 * counts the card's note as read by that session. The CLI has these and `show`; a provider's guard keeps sub-agents off them.
 */
export const BOARD_WRITES = ["add", "move", "tick", "lock", "edit", "note", "brief"] as const;
export type BoardWriteCommand = (typeof BOARD_WRITES)[number];

/** A project's board as `board show --json` and the desk's state give it (`BoardView`). */
export function boardView(project: string, exists: boolean, board: Board): BoardView {
  return { project, exists, ...board };
}

/**
 * A card's place in the lines: `start` its title line, `end` one past its last non-blank line (0-based);
 * `indent`, that of its least indented line under the title (its own lines' indentation).
 */
export type CardAt = { card: Card; column: ColumnName; start: number; end: number; subtaskLines: number[]; waitsLine?: number; indent?: string };
/** A column's place: its heading line and `end`, the next heading or the end of the file. */
type ColumnAt = { name: ColumnName; heading: number; end: number; cards: CardAt[] };

export type ParsedBoard = {
  readonly board: Board;
  /** The lines without their endings; `endings[i]` is line i's own ("" for a last line without one). */
  readonly lines: readonly string[];
  readonly endings: readonly string[];
  /** The ending most lines have: a new line takes it. */
  readonly eol: string;
  readonly finalNewline: boolean;
  /** The file began with a UTF-8 BOM, kept when it is written. */
  readonly bom: boolean;
  /** The columns the file has, in file order. */
  readonly columns: readonly ColumnAt[];
  readonly cards: readonly CardAt[];
};

/**
 * The card an operation changed (its title, and its id when it has one: a card added gets its id after) and, for
 * one it put in a column, from which and to which; the session that held the card before it (`held`); for a
 * move, the one that holds it after (`lock`) and, in Waiting, what it waits for then; for a rename, the title
 * the card had before (`was`).
 */
export type ChangeFacts = { card?: string; id?: string; from?: ColumnName; to?: ColumnName; held?: string; lock?: string; waits?: string; was?: string };
/** What an operation did: the board's new text, what it did (its history line) and its facts; or why nothing changed. */
export type Change = ({ changed: true; text: string; what: string } & ChangeFacts) | { changed: false; why: string };
/** A change made. */
export type Written = Change & { changed: true };
/** A change that takes a card to the board's archive or back from it: `archive`, the archive's whole text after it. */
export type ArchiveChange = Written & { archive: string };

/** A board line that does not read as the board's format: `line` counts from 1. */
export class BoardLineError extends InputError {
  override name = "BoardLineError";
  readonly line: number;
  readonly why: string;
  constructor(source: string, line: number, why: string) {
    super(`${source} line ${line}: ${why}; fix it by hand, then run the command again`);
    this.line = line;
    this.why = why;
  }
}

/** A lock refused because another session holds the card. */
export class CardLocked extends InputError {
  override name = "CardLocked";
  readonly holder: string;
  constructor(message: string, holder: string) {
    super(message);
    this.holder = holder;
  }
}

/** A name (of a card, a subtask) that matches nothing on the board. */
export class UnknownName extends InputError {
  override name = "UnknownName";
}

/** A name (of a card, a subtask) that matches more than one. */
export class AmbiguousName extends InputError {
  override name = "AmbiguousName";
}

/**
 * A card named by an id two or more cards of the board carry (a hand edit copied its line): only what names that
 * id is refused, until the developer chooses on the desk which card keeps it; `lines`, theirs, from 1. The writer,
 * which knows the project, says it as the owner decided (`onProject`).
 */
export class CardIdTwice extends InputError {
  override name = "CardIdTwice";
  readonly id: string;
  readonly lines: readonly number[];
  constructor(id: string, lines: readonly number[], project?: string) {
    super(`#${id} is on ${lines.length === 2 ? "two" : lines.length} cards of ${project === undefined ? "the" : `${project}'s`} board (lines ${lines.slice(0, -1).join(", ")} and ${lines.at(-1)}): the developer chooses on the desk which keeps it. Name the card by its title meanwhile.`);
    this.id = id;
    this.lines = lines;
  }

  /** The same refusal, naming the board by its project. */
  onProject(project: string): CardIdTwice {
    return new CardIdTwice(this.id, this.lines, project);
  }
}

/** A line of a card refused, what the developer typed for it: a title, a subtask or a waits line that is not one board line, or names another. */
export class LineRefused extends InputError {
  override name = "LineRefused";
}

/** A title refused, of a card added or renamed: it is not one line that reads back as a card's title. */
export class TitleRefused extends LineRefused {
  override name = "TitleRefused";
}

/** A title refused because another card of the board carries it, in any case. */
export class TitleTaken extends TitleRefused {
  override name = "TitleTaken";
}

/** A move made on a board as someone saw it, refused because the board is no longer so (the card or the one it goes before moved). */
export class BoardChanged extends InputError {
  override name = "BoardChanged";
}

/** A card put in Waiting, added or moved, refused because it would not say what it waits for. */
export class WaitsMissing extends InputError {
  override name = "WaitsMissing";
}

/** A waits line set on a card outside Waiting, refused: only a card in Waiting waits for something. */
export class WaitsOutsideWaiting extends InputError {
  override name = "WaitsOutsideWaiting";
}

/** A session's move (or, `added`, its add) of a card to Done refused because some of its subtasks are still open (`open`, their texts). */
export class OpenSubtasks extends InputError {
  override name = "OpenSubtasks";
  readonly open: readonly string[];
  readonly added: boolean;
  constructor(message: string, open: readonly string[], added = false) {
    super(message);
    this.open = open;
    this.added = added;
  }
}

/** The session a command was identified as, writing, with the lock rules it keeps. Absent (the desk, or a command no session runs), no lock is taken or kept. */
export type BoardWriter = LockRules & { readonly session: string };

/**
 * Who holds a card locked as `lock`, as `session` meets it: itself (its conversation, under whichever of its
 * ids either names), another session still running, or none (its holder ended).
 */
function heldAs(lock: string, session: string, rules: LockRules): "own" | "other" | "ended" {
  const holder = rules.holder(lock);
  return holder === rules.holder(session) ? "own" : rules.live.has(holder) ? "other" : "ended";
}

/** The refusal of a card another session holds: it names the session that holds it today, the one to ask, and the id the lock was taken under when that differs. */
function lockedBy(title: string, lock: string, rules: LockRules | undefined): CardLocked {
  const holder = rules?.holder(lock) ?? lock;
  return new CardLocked(`${title} is locked by session ${holder}${holder === lock ? "" : ` (taken as ${lock})`}${rules === undefined ? "" : ", which is still running"}`, holder);
}

// ATX headings, their optional closing hashes left out ("## Doing ##").
const HEADING = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const TITLE = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
// A Markdown thematic break ("* * *", "- - -", "---"): text, never a card.
const THEMATIC = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BOM = "\uFEFF";
const CARD = /^([-*+][ \t]+)(\S.*?)[ \t]*$/;
const CARD_EMPTY = /^[-*+][ \t]*$/;
// "[lock]" ends the title line; "Fix [lock] parsing" is read as locked by "parsing", so titles never end so.
const LOCK = /^(.*?)(?:^|[ \t]+)\[lock\](?:[ \t]+(\S+))?$/;
const BLANK = /^[ \t]*$/;
const INDENTED = /^[ \t]+\S/;
const CHECKBOX = /^[ \t]*[-*+][ \t]*\[.?\]/;
const SUBTASK = /^[ \t]+[-*+] \[([ xX])\] (\S.*?)[ \t]*$/;
const WAITS = /^[ \t]+waits:(.*)$/i;
const LINKS = /^[ \t]+((?:\[\[[^\][]+\]\][ \t]*)+)$/;
const LINK = /\[\[([^\][]+)\]\]/g;

/** A new board for `title`: its heading and every column, empty. */
export function emptyBoard(title: string): string {
  return `# ${title}\n\n${BOARD_COLUMNS.map((c) => `## ${c}\n`).join("\n")}`;
}

/** The column named `value`, any case. */
export function columnName(value: string, where: string): ColumnName {
  const found = BOARD_COLUMNS.find((c) => c.toLowerCase() === value.trim().toLowerCase());
  if (found === undefined) throw new InputError(`${where}: expected a column, one of ${BOARD_COLUMNS.join(", ")}, got ${JSON.stringify(value)}`);
  return found;
}

/**
 * Reads a board. `source` names it in errors (its file). Lines it cannot place (a card before any
 * column, an unknown or repeated column, a subtask outside a card, text after a card that is not
 * indented under it) are errors naming the line, never dropped.
 */
export function parseBoard(raw: string, source = "board"): ParsedBoard {
  if (raw.length > BOARD_MAX_CHARS) throw new InputError(`${source}: ${raw.length} characters, more than the ${BOARD_MAX_CHARS} a board may hold; move old Done cards out of it`);
  const bom = raw.startsWith(BOM);
  const text = bom ? raw.slice(BOM.length) : raw;
  const lines: string[] = [];
  const endings: string[] = [];
  let from = 0;
  for (const m of text.matchAll(/\r?\n/g)) {
    lines.push(text.slice(from, m.index));
    endings.push(m[0]);
    from = m.index + m[0].length;
  }
  const finalNewline = from === text.length;
  if (!finalNewline) {
    lines.push(text.slice(from));
    endings.push("");
  }
  const crlf = endings.filter((e) => e === "\r\n").length;
  const eol = crlf * 2 > endings.filter((e) => e !== "").length ? "\r\n" : "\n";
  const fail = (i: number, why: string): never => {
    throw new BoardLineError(source, i + 1, why);
  };
  let title: string | undefined;
  const columns: ColumnAt[] = [];
  const cards: CardAt[] = [];
  let column: ColumnAt | undefined;
  let card: CardAt | undefined;
  lines.forEach((line, i) => {
    const heading = HEADING.exec(line);
    if (heading) {
      const name = BOARD_COLUMNS.find((c) => c.toLowerCase() === (heading[1] ?? "").toLowerCase());
      if (name === undefined) fail(i, `unknown column ${JSON.stringify(heading[1])}: a board has the columns ${BOARD_COLUMNS.join(", ")} (as "## Doing"); rename it to one of them`);
      const twin = columns.find((c) => c.name === name);
      if (twin) fail(i, `a second ${name} column (the first is at line ${twin.heading + 1}); move its cards under the first and remove this heading`);
      if (column) column.end = i;
      column = { name: name as ColumnName, heading: i, end: lines.length, cards: [] };
      columns.push(column);
      card = undefined;
      return;
    }
    if (BLANK.test(line)) return;
    if (column === undefined) {
      if (!THEMATIC.test(line) && (CARD.test(line) || CARD_EMPTY.test(line))) fail(i, `a card before any column: put it under one of ${BOARD_COLUMNS.map((c) => `"## ${c}"`).join(", ")}`);
      title ??= TITLE.exec(line)?.[1];
      return;
    }
    if (INDENTED.test(line)) {
      if (card) return addBody(card, line, i, fail);
      if (CHECKBOX.test(line)) fail(i, `a subtask before the column's first card: put it under its card`);
      return; // text before the column's first card: kept where it is
    }
    if (CARD_EMPTY.test(line)) fail(i, "a card without a title");
    const m = THEMATIC.test(line) ? null : CARD.exec(line);
    if (m) {
      card = { card: cardOf(m[2] ?? "", i, fail), column: column.name, start: i, end: i + 1, subtaskLines: [] };
      column.cards.push(card);
      cards.push(card);
      return;
    }
    if (card) fail(i, `text after the card ${JSON.stringify(card.card.title)} that is not indented under it: indent it to keep it as the card's note, or move it above the column's first card`);
  });
  const board: Board = {
    ...(title === undefined ? {} : { title }),
    columns: BOARD_COLUMNS.map((name) => ({ name, cards: (columns.find((c) => c.name === name)?.cards ?? []).map((c) => c.card) })),
  };
  return { board, lines, endings, eol, finalNewline, bom, columns, cards };
}

function cardOf(rest: string, i: number, fail: (i: number, why: string) => never): Card {
  const { title, id, lock } = readTail(rest, i, fail);
  return { ...(id === undefined ? {} : { id }), title, ...(lock === undefined ? {} : { lock }), subtasks: [], links: [], notes: [] };
}

/** A card's title line after its bullet: its title, then its id (` #a3f9c1`) and its lock (` [lock] <session>`), each when it has one, in that order. */
type Tail = { title: string; id?: string | undefined; lock?: string | undefined };

/** The one reader of a title line's tail (`Tail`): "[lock] <session>" last, the id (`idAtEnd`) before it, the title before both. */
function readTail(rest: string, i: number, fail: (i: number, why: string) => never): Tail {
  const locked = LOCK.exec(rest);
  // As an unlocked title reads (CARD): LOCK takes only the spaces and tabs before "[lock]", so a trailing NBSP stays.
  const { before: title, id } = idAtEnd(locked ? (locked[1] ?? "") : rest);
  if (title === "") fail(i, id === undefined ? "a card without a title" : `a card without a title, only its id #${id}: write its title before it`);
  if (id !== undefined && !locked && LOCK.test(title)) fail(i, `the card's id #${id} is written after "[lock]": a title line reads "- <title> #${id} [lock] <session>", so move it before "[lock]"`);
  if (CHECKBOX.test(`- ${title}`)) fail(i, `a subtask outside a card: indent it under its card ("  - [ ] ${title.replace(/^\[.?\]\s*/, "")}")`);
  if (!locked) return { title, id };
  const session = locked[2];
  if (session === undefined || !ID_PATTERN.test(session)) fail(i, `"[lock]" is followed by the id of the session working the card (letters, digits, "_" or "-", up to 128), got ${JSON.stringify(session ?? "")}`);
  return { title, id, lock: session };
}

/** The one writer of a title line's tail (`Tail`), as `readTail` reads it back: the title, then " #<id>" and " [lock] <session>" when the card has them. */
function tailText({ title, id, lock }: Tail): string {
  return `${title}${id === undefined ? "" : ` #${id}`}${lock === undefined ? "" : ` [lock] ${lock}`}`;
}

function addBody(at: CardAt, line: string, i: number, fail: (i: number, why: string) => never): void {
  at.end = i + 1;
  const indent = leadOf(line);
  if (at.indent === undefined || width(indent) < width(at.indent)) at.indent = indent;
  const { card } = at;
  if (CHECKBOX.test(line)) {
    const s = SUBTASK.exec(line);
    if (!s) fail(i, `a subtask is written "- [ ] what" or "- [x] what", got ${JSON.stringify(line.trim())}`);
    card.subtasks.push({ text: s?.[2] ?? "", done: s?.[1] !== " " });
    at.subtaskLines.push(i);
    return;
  }
  const waits = WAITS.exec(line);
  if (waits) {
    if (at.waitsLine !== undefined) fail(i, `a second "waits:" line for the card ${JSON.stringify(card.title)} (the first is at line ${at.waitsLine + 1}); a card waits for one thing, so merge them`);
    const why = lineTrim(waits[1] ?? "");
    if (why === "") fail(i, `"waits:" without what the card waits for: write it after the colon, or remove the line`);
    card.waits = why;
    at.waitsLine = i;
    return;
  }
  const links = LINKS.exec(line);
  if (links) {
    for (const m of (links[1] ?? "").matchAll(LINK)) card.links.push((m[1] ?? "").trim());
    return;
  }
  card.notes.push(line.trim());
}

/**
 * The card `ref` names: by its id ("a3f9c1" or "#a3f9c1", CARD_ID) when a card carries it (CardIdTwice when
 * several do), else by title: its exact title in any case, else the one title that looks the same (lookKey: but for
 * case and emoji variation selectors), else the one whose look begins so. None, or several, is an error listing the candidates.
 */
export function findCard(parsed: ParsedBoard, ref: string): CardAt {
  const id = /^#?([0-9a-f]{6})$/.exec(lineTrim(ref))?.[1];
  const byId = id !== undefined && CARD_ID.test(id) ? cardsWithId(parsed, id) : [];
  if (byId.length > 1 && id !== undefined) throw new CardIdTwice(id, byId.map((c) => c.start + 1));
  return byId[0] ?? pick(parsed.cards, ref, (c) => c.card.title, "card", (c) => `${JSON.stringify(c.card.title)} (${c.column})`);
}

/** The cards of the board carrying the id `id`: one, or more after a hand edit copied a card's line. */
export function cardsWithId(parsed: ParsedBoard, id: string): CardAt[] {
  return parsed.cards.filter((c) => c.card.id === id);
}

/** The ids two or more cards of the board carry, each with those cards' title lines (from 1), in the board's order. */
export function twinIds(parsed: ParsedBoard): { id: string; lines: number[] }[] {
  const lines = new Map<string, number[]>();
  for (const c of parsed.cards) if (c.card.id !== undefined) lines.set(c.card.id, [...(lines.get(c.card.id) ?? []), c.start + 1]);
  return [...lines].filter(([, at]) => at.length > 1).map(([id, at]) => ({ id, lines: at }));
}

/** A card given an id by `giveIds`: the id, and the card's title. */
export type GivenId = { id: string; title: string };

/**
 * The board with an id (`draw`: a new one each call) on each card's title line that has none, every other line as it
 * was, and the ids so given; the same board when every card has one.
 */
export function giveIds(parsed: ParsedBoard, draw: () => string, what: string): { parsed: ParsedBoard; given: GivenId[] } {
  const bare = parsed.cards.filter((c) => c.card.id === undefined);
  if (bare.length === 0) return { parsed, given: [] };
  const drawn = bare.map((at) => {
    const id = draw();
    if (!CARD_ID.test(id)) throw operationBug(what, `drew ${JSON.stringify(id)}, which is not a card's id`);
    return { at, id };
  });
  return { parsed: retitled(parsed, new Map(drawn.map(({ at, id }) => [at, { title: at.card.title, id }])), what), given: drawn.map(({ at, id }) => ({ id, title: at.card.title })) };
}

/** What a card's title line says once rewritten: its title, and its id (none: the line carries none). */
export type Retitle = { title: string; id?: string | undefined };

/**
 * The board with the title line of each card of `cards` written as its Retitle says (its bullet and lock kept,
 * `tailText`), every other line as it was, read back.
 */
export function retitled(parsed: ParsedBoard, cards: ReadonlyMap<CardAt, Retitle>, what: string): ParsedBoard {
  if (cards.size === 0) return parsed;
  const rows = rowsOf(parsed);
  for (const [at, { title, id }] of cards) {
    if (!parsed.cards.includes(at)) throw operationBug(what, "was given a card of another board than the one it changes");
    rows[at.start] = { ...rows[at.start], text: cardLine(parsed.lines[at.start] ?? "", { title, id, lock: at.card.lock }) };
  }
  return reread(textOf(parsed, rows), what);
}

/** A card named as a command names it (findCard), or one of the board already found: the page's, by its exact title (seenCard). */
export type CardRef = string | CardAt;
function cardFor(parsed: ParsedBoard, ref: CardRef): CardAt {
  if (typeof ref === "string") return findCard(parsed, ref);
  if (!parsed.cards.includes(ref)) throw operationBug(`find ${JSON.stringify(ref.card.title)}`, "was given a card of another board than the one it changes");
  return ref;
}

const LISTED = 30;

/** Two titles that look the same: equal but for case and emoji variation selectors (U+FE0E, U+FE0F), which draw the same text. */
export const lookKey = (title: string): string => title.replace(/[\uFE0E\uFE0F]/g, "").toLowerCase();

function pick<T>(items: readonly T[], ref: string, name: (item: T) => string, what: string, label: (item: T) => string): T {
  const want = lineTrim(ref);
  if (want === "") throw new InputError(`name the ${what}: its title, or the start of it`);
  // Closest first, so of two titles that look alike (written by hand) each is still found by its exact title, in any case.
  const key = lookKey(want);
  const tiers = [(n: string) => n.toLowerCase() === want.toLowerCase(), (n: string) => lookKey(n) === key, (n: string) => lookKey(n).startsWith(key)];
  const found = tiers.map((is) => items.filter((item) => is(name(item)))).find((f) => f.length > 0) ?? [];
  if (found.length === 1 && found[0] !== undefined) return found[0];
  if (found.length > 1) throw new AmbiguousName(`${JSON.stringify(ref)} names more than one ${what}: ${listed(found, label)}; give more of the title`);
  throw new UnknownName(`no ${what} titled or beginning ${JSON.stringify(ref)}; ${items.length === 0 ? "there is none" : `there are: ${listed(items, label)}`}`);
}

/** The first LISTED of `items`, each as `label` gives it, and how many more. */
function listed<T>(items: readonly T[], label: (item: T) => string): string {
  return `${items.slice(0, LISTED).map(label).join(", ")}${items.length > LISTED ? ` and ${items.length - LISTED} more` : ""}`;
}

/**
 * How a board line is judged: `Refused`, the refusal of one that is not (a title's its own); `was`, the text the line
 * holds now, which is not judged as stale again (a write never refuses what it does not change); `today`, what is past.
 */
export type LineCheck = { Refused?: new (message: string) => InputError; was?: string | undefined; today?: Date };

/**
 * Why `text` is refused as what the desk keeps of a project ("State, not a diary"): it holds a commit hash or a
 * date already past on `today` (staleWord), said as at `where`; undefined when it holds neither. `of` names whose note or line it is: a card's, or the project's.
 */
export function staleRefusal(text: string, where: string, today: Date, of: "card" | "project" = "card"): string | undefined {
  const stale = staleWord(text, today);
  if (stale === undefined) return undefined;
  const word = JSON.stringify(stale.word);
  const says = of === "card" ? "A card says how it stands now" : "A note says how things stand now";
  if (stale.kind === "hash") return `${where}: ${word} reads as a commit hash. ${says} and git keeps the hashes: write what that commit did. Nothing was written.`;
  const year = stale.yearless ? ` If it is a deadline still to come, write its year (${JSON.stringify(`${stale.word}${stale.word.includes("/") ? "/" : " "}${stale.date.getFullYear() + 1}`)}).` : "";
  const other = stale.yearless && stale.word.includes("/") ? ` If it is not a date, write it otherwise ("3 of 3", "24x7").` : "";
  return `${where}: ${word} is a date already past. ${says}, not when things happened: leave the date out (a deadline still to come is kept).${year}${other} Nothing was written.`;
}

/** One line of text for the board: a card title, a subtask, a waits text, as `check` judges it (LineCheck). */
export function boardLine(value: string, where: string, { Refused = InputError, was, today = new Date() }: LineCheck = {}): string {
  const t = lineTrim(value);
  if (t === "") throw new Refused(`${where}: must not be empty`);
  if (t.length > LINE_MAX) throw new Refused(`${where}: longer than ${LINE_MAX} characters; a card's details go in its notes, written in the file`);
  const blankEnds = [...t.matchAll(/^\s|\s$/gu)].map((m) => ({ at: m.index, char: m[0] }));
  const [hidden] = [...hiddenIn(t), ...blankEnds].sort((a, b) => a.at - b.at);
  if (hidden) throw new Refused(`${where}: one line of visible text, but character ${[...t.slice(0, hidden.at)].length + 1} is ${codePointOf(hidden.char)}, a line break, tab, control, bidi or invisible character, or a blank other than a space; ${hiddenAdvice(t, hidden, "write it without that character")}`);
  const stale = t === was ? undefined : staleRefusal(t, where, today);
  if (stale !== undefined) throw new Refused(stale);
  return t;
}

/**
 * Adds a card at the end of `column`, with its waits line and subtasks. Its title must name no other card (TitleTaken);
 * one added to Waiting needs its waits line (WaitsMissing). Added to Doing by a `writer`, it is locked for that session.
 * A writer's add to Done with subtasks, every one added open, is refused unless `leaveOpen` (OpenSubtasks), as its move there.
 */
export function addCard(parsed: ParsedBoard, card: { title: string; column: ColumnName; waits?: string; subtasks?: readonly string[]; leaveOpen?: boolean }, writer?: BoardWriter): Change {
  const title = cardTitle(parsed, card.title);
  const subtasks: string[] = [];
  for (const s of card.subtasks ?? []) {
    const text = boardLine(s, "subtask");
    if (subtasks.some((t) => lookKey(t) === lookKey(text))) throw new InputError(`subtask ${JSON.stringify(text)} is given twice; a subtask names one item of its card`);
    subtasks.push(text);
  }
  if (card.column === "Waiting" && card.waits === undefined) throw new WaitsMissing(`${JSON.stringify(title)} would be added to Waiting without a waits line, and a card in Waiting says what it waits for`);
  const open = card.column === "Done" ? subtasks : [];
  if (open.length > 0 && writer !== undefined && !card.leaveOpen) throw new OpenSubtasks(`${JSON.stringify(title)} would be added to Done with ${open.length === 1 ? "its subtask" : `its ${open.length} subtasks`} open: ${listed(open, (s) => JSON.stringify(s))}`, open, true);
  const lock = card.column === "Doing" && writer !== undefined ? sessionId(writer.session) : undefined;
  const rows = [
    cardLine("", { title, lock }),
    ...(card.waits === undefined ? [] : [`  waits: ${boardLine(card.waits, "waits")}`]),
    ...subtasks.map((s) => `  - [ ] ${s}`),
  ].map(fresh);
  const what = `add ${JSON.stringify(title)} to ${card.column}${card.leaveOpen && open.length > 0 ? `, ${open.length} of its subtasks left open` : ""}${lock === undefined ? "" : `, locked for session ${lock}`}`;
  return changed(insertCard(parsed, card.column, rows, what), what, { card: title, to: card.column });
}

/**
 * `value` as a card's title: one board line that reads back as a title (no trailing "[lock] <word>", no
 * subtask box, not only dashes), else TitleRefused, naming no card but `self` in any case (TitleTaken).
 */
function cardTitle(parsed: ParsedBoard, value: string, self?: CardAt): string {
  const title = boardLine(value, "title", { Refused: TitleRefused, was: self?.card.title });
  if (LOCK.test(title)) throw new TitleRefused(`title: ends in "[lock]" (and a word), which the board reads as the session working the card; reword it`);
  const { id } = idAtEnd(title);
  if (id !== undefined) throw new TitleRefused(`title: ends in "#${id}", which the board reads as a card's id; reword it (a reference such as "#45" is fine)`);
  if (CHECKBOX.test(`- ${title}`)) throw new TitleRefused(`title: begins like a subtask ("[ ]"); reword it`);
  if (THEMATIC.test(`- ${title}`)) throw new TitleRefused(`title: only dashes, so its line reads as a Markdown thematic break, not a card; reword it`);
  titleFree(parsed, title, self);
  return title;
}

/** Refuses (TitleTaken) a title that looks the same as one a card of the board other than `self` carries (lookKey). */
function titleFree(parsed: ParsedBoard, title: string, self?: CardAt): void {
  const twin = parsed.cards.find((c) => c !== self && lookKey(c.card.title) === lookKey(title));
  if (!twin) return;
  const looks = twin.card.title.toLowerCase() === title.toLowerCase() ? "" : `, which looks the same: they differ only in emoji variation selectors (U+FE0E, U+FE0F)`;
  throw new TitleTaken(`a card titled ${JSON.stringify(twin.card.title)} is already in ${twin.column}${looks}; a title names one card`);
}

/** What `editCard` changes: the card's title, its waits line. */
export type CardEdit = { title?: string; waits?: string };

/**
 * Renames a card (its title validated as `addCard`'s, naming no other card) and sets its waits line, only
 * for a card in Waiting (WaitsOutsideWaiting), each line rewritten in place, its lock kept; a card a running
 * other session holds is refused (`refuseHeld`). The facts give the title before a rename (`was`).
 */
export function editCard(parsed: ParsedBoard, ref: CardRef, edit: CardEdit, writer?: BoardWriter): Change {
  if (edit.title === undefined && edit.waits === undefined) throw new InputError("name what changes: a new title, a new waits line, or both");
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const old = JSON.stringify(at.card.title);
  const title = edit.title === undefined ? at.card.title : cardTitle(parsed, edit.title, at);
  const why = edit.waits === undefined ? undefined : boardLine(edit.waits, "waits", { Refused: LineRefused, was: at.card.waits });
  if (why !== undefined && at.column !== "Waiting") throw new WaitsOutsideWaiting(`${old} is in ${at.column}, and only a card in Waiting has a waits line`);
  const renamed = title !== at.card.title;
  const rewaited = why !== undefined && why !== at.card.waits;
  if (!renamed && !rewaited) return { changed: false, why: `${old} already has ${[edit.title === undefined ? [] : ["that title"], why === undefined ? [] : ["that waits line"]].flat().join(" and ")}; nothing changed` };
  const rows = rowsOf(parsed);
  if (renamed) rows[at.start] = { ...rows[at.start], text: cardLine(parsed.lines[at.start] ?? "", { title, id: at.card.id, lock: at.card.lock }) };
  if (rewaited) setWaits(rows, parsed, at, why);
  const what = [...(renamed ? [`rename ${old} to ${JSON.stringify(title)}`] : []), ...(rewaited ? [`set what ${JSON.stringify(title)} waits for`] : [])].join(", ");
  return changed(textOf(parsed, rows), what, compact({ ...cardFacts(at, title), was: renamed ? at.card.title : undefined }));
}

/** Sets the card's waits line in `rows`: rewritten in its indentation, or added under its title line. */
function setWaits(rows: Row[], parsed: ParsedBoard, at: CardAt, why: string): void {
  if (at.waitsLine === undefined) rows.splice(at.start + 1, 0, fresh(`${at.indent ?? "  "}waits: ${why}`));
  else rows[at.waitsLine] = { ...rows[at.waitsLine], text: `${leadOf(parsed.lines[at.waitsLine] ?? "")}waits: ${why}` };
}

/** A card no running session works: its column and title, its waits line, and the ended session whose lock it still carries (`ended`). */
export type FreeCard = { column: ColumnName; title: string; waits?: string; ended?: string };

/**
 * The cards of `columns`, in the board's order, that no running session holds: unlocked, or locked by a
 * session that ended, as the lock rules count it (heldAs); never one `writer.session` holds.
 */
export function freeCards(board: Pick<Board, "columns">, writer: BoardWriter, columns: readonly ColumnName[]): FreeCard[] {
  const free = (lock: string | undefined) => lock === undefined || heldAs(lock, writer.session, writer) === "ended";
  return board.columns.filter((c) => columns.includes(c.name)).flatMap((c) => c.cards.filter((card) => free(card.lock)).map((card) => compact({ column: c.name, title: card.title, waits: card.waits, ended: card.lock })));
}

/** `value` as a subtask of the card `at`: one board line naming no subtask of it but its `self`-th, in any case. */
function subtaskText(at: CardAt, value: string, self?: number): string {
  const text = boardLine(value, "subtask", { Refused: LineRefused, was: self === undefined ? undefined : at.card.subtasks[self]?.text });
  const twin = at.card.subtasks.find((s, i) => i !== self && lookKey(s.text) === lookKey(text));
  if (twin) throw new LineRefused(`${JSON.stringify(at.card.title)} already has the subtask ${JSON.stringify(twin.text)}; a subtask names one item of its card`);
  return text;
}

/**
 * Adds an open subtask to a card: after its last subtask of the least indentation and the lines nested
 * under that one, in its indentation; a card without subtasks gets it at its end, in its own indentation.
 */
export function addSubtask(parsed: ParsedBoard, ref: CardRef, subtask: string, writer?: BoardWriter): Change {
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const text = subtaskText(at, subtask);
  const rows = rowsOf(parsed);
  const depth = (i: number) => width(leadOf(parsed.lines[i] ?? ""));
  const top = Math.min(...at.subtaskLines.map(depth));
  const last = at.subtaskLines.findLast((i) => depth(i) === top);
  let after = at.end;
  if (last !== undefined) {
    after = last + 1;
    for (let i = last + 1; i < at.end; i++) {
      const line = parsed.lines[i] ?? "";
      if (BLANK.test(line)) continue;
      if (width(leadOf(line)) <= top) break;
      after = i + 1;
    }
  }
  const indent = last === undefined ? (at.indent ?? "  ") : leadOf(parsed.lines[last] ?? "");
  rows.splice(after, 0, fresh(`${indent}- [ ] ${text}`));
  return changed(textOf(parsed, rows), `add subtask ${JSON.stringify(text)} to ${JSON.stringify(at.card.title)}`, cardFacts(at));
}

/**
 * Where a move puts the card: before the card `before` names in the column, else at its end (within its
 * own column, only with `toEnd`: else it stays where it is); `waits`, its waits line; `leaveOpen`, a writer's
 * move to Done goes through with subtasks still open (dropped, or moved to another card).
 */
export type MovePlace = { waits?: string; before?: CardRef; toEnd?: boolean; leaveOpen?: boolean };

/**
 * Moves a card before the card `before` names in `column`, or to its end (MovePlace); `waits` sets its
 * waits line, which a card reaching Waiting must have. A card already there changes nothing. Leaving Waiting drops the waits line (unless `waits` sets one), and reaching Todo
 * or Done releases its lock: nobody works a card waiting to be started or finished. Moved to Doing by a
 * `writer`, it is locked for that session, taking an ended session's lock; a card a running other session
 * holds is refused (`refuseHeld`), and so is a writer's move to Done of a card with open subtasks, unless
 * `leaveOpen` (OpenSubtasks). Without a writer (the developer's own move) neither is refused.
 */
export function moveCard(parsed: ParsedBoard, ref: CardRef, column: ColumnName, { waits, before, toEnd = false, leaveOpen = false }: MovePlace = {}, writer?: BoardWriter): Change {
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const title = JSON.stringify(at.card.title);
  const open = column === "Done" && at.column !== "Done" ? at.card.subtasks.filter((s) => !s.done) : [];
  if (open.length > 0 && writer !== undefined && !leaveOpen) throw new OpenSubtasks(`${title} would go to Done with ${open.length} of its ${at.card.subtasks.length} subtasks open: ${listed(open, (s) => JSON.stringify(s.text))}`, open.map((s) => s.text));
  const why = waits === undefined ? undefined : boardLine(waits, "waits", { Refused: LineRefused, was: at.card.waits });
  if (column === "Waiting" && why === undefined && at.card.waits === undefined) throw new WaitsMissing(`${title} has no waits line, and a card in Waiting says what it waits for`);
  const next = before === undefined ? undefined : cardFor(parsed, before);
  if (next === at) throw new InputError(`${title} cannot go before itself; name another card of ${column}, or none to put it at the end`);
  if (next !== undefined && next.column !== column) throw new InputError(`${JSON.stringify(next.card.title)} is in ${next.column}, not ${column}, so ${title} cannot go before it there`);
  const lock = column === "Doing" && writer !== undefined && at.card.lock !== writer.session ? sessionId(writer.session) : undefined;
  const place = next === undefined ? "" : ` before ${JSON.stringify(next.card.title)}`;
  const inPlace = at.column === column && (next === undefined && !toEnd ? true : followingIn(parsed, at) === next);
  if (inPlace && (why === undefined || why === at.card.waits) && lock === undefined) return { changed: false, why: `${title} is already in ${column}${place}${why === undefined ? "" : " with that waits line"}; nothing changed` };
  const rows = rowsOf(parsed);
  const release = !HOLDS_LOCK[column] && at.column !== column && at.card.lock !== undefined;
  if (release || lock !== undefined) rows[at.start] = { ...rows[at.start], text: cardLine(parsed.lines[at.start] ?? "", { title: at.card.title, id: at.card.id, lock }) };
  // Any lock left is another id: of a session that ended, or the one the writer took it under (refuseHeld let the change through).
  const taken = at.card.lock === undefined || writer === undefined ? "" : ` (was ${at.card.lock}${heldAs(at.card.lock, writer.session, writer) === "own" ? "" : ", which has ended"})`;
  if (why !== undefined) setWaits(rows, parsed, at, why);
  else if (at.column === "Waiting" && column !== "Waiting" && at.waitsLine !== undefined) rows.splice(at.waitsLine, 1);
  const waitsThen = column === "Waiting" ? (why ?? at.card.waits) : undefined;
  const facts = compact({ ...cardFacts(at), from: at.column, to: column, lock: release ? undefined : (lock ?? at.card.lock), waits: waitsThen });
  const rewaited = why !== undefined && why !== at.card.waits ? [`set what ${title} waits for`] : [];
  const locked = lock === undefined ? [] : [`lock ${title} for session ${lock}${taken}`];
  if (inPlace) return changed(textOf(parsed, rows), [...rewaited, ...locked].join(", "), facts);
  const dropped = why === undefined && at.column === "Waiting" && column !== "Waiting" && at.card.waits !== undefined;
  const what = [
    at.column === column ? `move ${title}${place || ` to the end of ${column}`}` : `move ${title} to ${column}${place}`,
    ...(dropped ? [`its waits line ${JSON.stringify(at.card.waits)} dropped`] : []),
    ...(leaveOpen && open.length > 0 ? [`${open.length} of its subtasks left open`] : []),
    ...(release ? [`released from session ${at.card.lock}`] : []),
    ...(lock === undefined ? [] : [`locked for session ${lock}${taken}`]),
  ].join(", ");
  // Re-read so the card's span takes in its changed lines; changing a card's own lines keeps the cards' order.
  const now = reread(textOf(parsed, rows), what);
  const moved = now.cards[parsed.cards.indexOf(at)];
  if (moved === undefined) throw operationBug(what, "lost the card from the board it produced");
  const { kept, cut } = withoutCard(now, moved);
  const rest = reread(textOf(now, kept), what);
  if (next === undefined) return changed(insertCard(rest, column, cut, what), what, facts);
  // The card it goes before, in the board without the moved one: one place earlier when it came after it.
  const index = parsed.cards.indexOf(next);
  const target = rest.cards[index > parsed.cards.indexOf(at) ? index - 1 : index];
  if (target === undefined || target.card.title !== next.card.title) throw operationBug(what, `lost the card ${JSON.stringify(next.card.title)} it goes before`);
  return changed(insertBefore(rest, target, cut), what, facts);
}

/** A card as the desk's page saw it on the board: by its id (`id`) when it had one, else by its exact title (`card`); in `from`. */
export type SeenCard = ({ card: string } | { id: string }) & { from: ColumnName };

/**
 * A move as the desk's page saw the board: the card (SeenCard), and the one it goes before in `to`, by its id
 * (`beforeId`) or its exact title (`before`), neither: the end.
 */
export type SeenMove = SeenCard & { to: ColumnName; before?: string; beforeId?: string; waits?: string };

/**
 * Moves a card as `moveCard` does (no writer: the developer's move keeps no lock rule), only while the
 * board is as the page saw it: a card not titled exactly so is UnknownName, several so titled AmbiguousName,
 * and the card not in `from`, or the one it goes before not in `to`, BoardChanged. `keeper`: the session
 * the desk's earlier moves released the card from, still to be told (Store.boardKeeper); an unlocked card
 * moved to Doing or Waiting is locked for it again, so its notice says what the board says.
 */
export function moveSeen(parsed: ParsedBoard, seen: SeenMove, keeper?: string): Change {
  const at = seenCard(parsed, seen);
  const nextSeen = seen.beforeId !== undefined ? { id: seen.beforeId } : seen.before !== undefined ? { card: seen.before } : undefined;
  const next = nextSeen === undefined ? undefined : seenAt(parsed, nextSeen);
  if (nextSeen !== undefined && (next === undefined || next.column !== seen.to)) throw new BoardChanged(`${seenName(nextSeen)} is ${next === undefined ? "no longer on the board" : `in ${next.column} now, not ${seen.to}`}: the board changed; look at it again`);
  // The cards found by their exact titles, not named again: a lookup would trim "Pay " to another card's "Pay".
  const moved = moveCard(parsed, at, seen.to, compact({ waits: seen.waits, before: next, toEnd: true }));
  // A move to where the card already is changes nothing, the lock included.
  if (!moved.changed || keeper === undefined || at.card.lock !== undefined || !HOLDS_LOCK[seen.to]) return moved;
  const after = reread(moved.text, moved.what);
  const again = seenAt(after, at.card.id === undefined ? { card: at.card.title } : { id: at.card.id });
  if (again === undefined) throw operationBug(moved.what, `lost the card ${JSON.stringify(at.card.title)} from the board it produced`);
  const relocked = lockCard(after, again, keeper);
  if (!relocked.changed) throw operationBug(`lock ${JSON.stringify(at.card.title)} again for session ${keeper}`, `left it unlocked (${relocked.why})`);
  return changed(relocked.text, `${moved.what}, locked again for session ${keeper}, which held it before the desk's moves`, compact({ card: moved.card, id: moved.id, from: moved.from, to: moved.to, held: moved.held, lock: keeper, waits: moved.waits }));
}

/**
 * Deletes a card as the desk's page saw it (seenCard): its lines leave the board, with the blank lines that
 * parted it from its neighbour. One a session still running holds is CardLocked: that session would go on
 * working a card the board no longer has. `rules` are read only for a card that carries a lock: a read that
 * fails refuses the delete of a card someone may hold, never of one nobody can.
 */
export function removeSeen(parsed: ParsedBoard, seen: SeenCard, rules: () => LockRules): Change {
  const at = seenCard(parsed, seen);
  refuseLive(at, rules);
  return changed(textOf(parsed, withoutCard(parsed, at).kept), `delete ${JSON.stringify(at.card.title)} from ${at.column}`, compact({ ...cardFacts(at), from: at.column }));
}

/** Refuses (CardLocked) taking off the board a card a session still running holds; `rules` are read only for a card that carries a lock. */
export function refuseLive(at: CardAt, rules: () => LockRules): void {
  if (at.card.lock === undefined) return;
  const held = rules();
  if (held.live.has(held.holder(at.card.lock))) throw lockedBy(JSON.stringify(at.card.title), at.card.lock, held);
}

/**
 * Puts back at the end of `lost.column` the lines a card had when the desk last wrote it (`lost.lines`: its title line
 * and the lines under it, of every card that carried its id), as the developer asks of a card a hand edit took away.
 * Refused (BoardChanged) while a card of the board carries its id, so a second put back never makes a twin, and
 * (TitleTaken) while one carries its title in any case, as a card restored from the archive is.
 */
export function putBack(parsed: ParsedBoard, lost: { id: string; title: string; column: ColumnName; lines: string }): Change {
  const what = `put back ${JSON.stringify(lost.title)} in ${lost.column}`;
  const on = cardsWithId(parsed, lost.id)[0];
  if (on !== undefined) throw new BoardChanged(`#${lost.id} ${JSON.stringify(on.card.title)} is on the board already, in ${on.column}: it was put back`);
  const twin = parsed.cards.find((c) => lookKey(c.card.title) === lookKey(lost.title));
  if (twin !== undefined) throw new TitleTaken(`a card titled ${JSON.stringify(twin.card.title)} is in ${twin.column}: if it is this card, written again by hand, answer that #${lost.id} is deleted; else rename it, then put #${lost.id} back`);
  const lines = lost.lines.split(/\r?\n/);
  const piece = parseBoard(`## ${lost.column}\n${lost.lines}`, "the lines kept of the card");
  if (piece.cards[0]?.start !== 1 || !piece.cards.some((c) => c.card.id === lost.id)) throw new InputError(`the lines kept of #${lost.id} do not read as its card, so it was not put back: copy them from the text the board's outside/ keeps`);
  return changed(insertCard(parsed, lost.column, lines.map(fresh), what), what, { card: lost.title, id: lost.id, to: lost.column });
}

/** The column a card is archived from, and restored to the end of. */
export const ARCHIVED_FROM = "Done" satisfies ColumnName;

/**
 * An archived card as the desk's page saw it in the archive: its exact title, its place among the archive's cards
 * (from 0) and the sha256 of its lines (`cardSha`), as the archive may hold several cards of one title.
 */
export type SeenArchived = { card: string; at: number; sha: string };

/** The sha256 of a text, as a board's history names board.md's. */
export const boardSha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A card's lines as written, from its title to its last non-blank line, each ended by "\n" but the last. */
export const cardLines = (parsed: ParsedBoard, at: ParsedBoard["cards"][number]): string => parsed.lines.slice(at.start, at.end).join("\n");

/** The sha256 of a card's lines (`cardLines`): what tells twins of one title apart. */
export const cardSha = (parsed: ParsedBoard, at: ParsedBoard["cards"][number]): string => boardSha(cardLines(parsed, at));

/**
 * Archives a Done card as the desk's page saw it (seenCard): its lines leave the board as a delete takes them
 * and go, as written (its lock too), to the end of the archive's Done, which is added when missing; an archive
 * without a line takes the board's line ending. One a session still running holds is CardLocked, as a delete's.
 */
export function archiveSeen(parsed: ParsedBoard, archive: ParsedBoard, seen: SeenCard & { from: typeof ARCHIVED_FROM }, rules: () => LockRules): ArchiveChange {
  const at = seenCard(parsed, seen);
  refuseLive(at, rules);
  const what = `archive ${JSON.stringify(at.card.title)} from ${at.column}`;
  const { kept, cut } = withoutCard(parsed, at);
  const into = archive.lines.length === 0 ? { ...archive, eol: parsed.eol } : archive;
  return { ...changed(textOf(parsed, kept), what, compact({ ...cardFacts(at), from: at.column })), archive: archiveText(insertCard(into, ARCHIVED_FROM, cut, what), what) };
}

/**
 * Restores an archived card as the page saw it (SeenArchived) to the end of the board's Done, its lines as
 * written: BoardChanged when the archive's card at that place is no longer so titled or has other lines (a twin
 * of its title moved there), TitleTaken when a card of the board carries its title, in any case. Its lines leave
 * the archive as a delete takes a card's.
 */
export function restoreSeen(parsed: ParsedBoard, archive: ParsedBoard, seen: SeenArchived): ArchiveChange {
  const at = archive.cards[seen.at];
  if (at === undefined || at.card.title !== seen.card || cardSha(archive, at) !== seen.sha) throw new BoardChanged(`${JSON.stringify(seen.card)} is no longer card ${seen.at + 1} of the archive${at === undefined ? "" : at.card.title === seen.card ? " (another card of that title is)" : ` (${JSON.stringify(at.card.title)} is)`}: the archive changed; look at it again`);
  titleFree(parsed, at.card.title);
  const what = `restore ${JSON.stringify(at.card.title)} to ${ARCHIVED_FROM}`;
  const { kept, cut } = withoutCard(archive, at);
  return { ...changed(insertCard(parsed, ARCHIVED_FROM, cut, what), what, { card: at.card.title, to: ARCHIVED_FROM }), archive: archiveText(textOf(archive, kept), what) };
}

/** An archive's new text, read back before it is written, as a board's is (`changed`); one larger than a board may be is refused, as it could not be read again. */
function archiveText(text: string, what: string): string {
  if (text.length > BOARD_MAX_CHARS) throw new InputError(`the archive would hold ${text.length} characters, more than the ${BOARD_MAX_CHARS} it may, so nothing was written: move its oldest cards to another file, then do it again`);
  reread(text, what);
  return text;
}

/**
 * The card the page saw, while the board still has it so: none of that id or titled exactly so is UnknownName,
 * several of that id CardIdTwice, of that title AmbiguousName, in another column BoardChanged.
 */
export function seenCard(parsed: ParsedBoard, seen: SeenCard): CardAt {
  const at = seenAt(parsed, seen);
  if (at === undefined) throw new UnknownName(`no card ${"id" in seen ? seenName(seen) : `titled ${seenName(seen)}`} on the board`);
  if (at.column !== seen.from) throw new BoardChanged(`${seenName(seen)} is in ${at.column} now, not ${seen.from}: the board changed; look at it again`);
  return at;
}

/** A card the page names (by id: CardIdTwice when several carry it; by exact title: exactCard), undefined when none. */
function seenAt(parsed: ParsedBoard, seen: { card: string } | { id: string }): CardAt | undefined {
  if (!("id" in seen)) return exactCard(parsed, seen.card);
  const cards = cardsWithId(parsed, seen.id);
  if (cards.length > 1) throw new CardIdTwice(seen.id, cards.map((c) => c.start + 1));
  return cards[0];
}

/** How a refusal names a card the page names: "#a3f9c1", or its title quoted. */
export const seenName = (seen: { card: string } | { id: string }): string => ("id" in seen ? `#${seen.id}` : JSON.stringify(seen.card));

/** The card titled exactly `title`, case included (no prefix, no other case), undefined when none; several are AmbiguousName. */
function exactCard(parsed: ParsedBoard, title: string): CardAt | undefined {
  const same = parsed.cards.filter((c) => c.card.title === title);
  if (same.length > 1) throw new AmbiguousName(`${same.length} cards are titled ${JSON.stringify(title)}; rename one in the file`);
  return same[0];
}

/** The card after `at` in its column, undefined when it is the last. */
function followingIn(parsed: ParsedBoard, at: CardAt): CardAt | undefined {
  const cards = parsed.columns.find((c) => c.name === at.column)?.cards ?? [];
  return cards[cards.indexOf(at) + 1];
}

/** Whether a card of the board is locked by `session`, as `holder` names each lock's session today: the session holds a card. */
export function heldBy(board: Pick<Board, "columns">, session: string, holder: LockRules["holder"]): boolean {
  return board.columns.some((c) => c.cards.some((card) => card.lock !== undefined && holder(card.lock) === session));
}

/** `board` with each lock naming the session that holds it today (`holder`), as the desk shows it; the same board when none differs. */
export function heldToday<B extends Pick<Board, "columns">>(board: B, holder: LockRules["holder"]): B {
  const today = (card: Card): Card => (card.lock === undefined || holder(card.lock) === card.lock ? card : { ...card, lock: holder(card.lock) });
  const columns = board.columns.map((c) => {
    const cards = c.cards.map(today);
    return cards.every((card, i) => card === c.cards[i]) ? c : { ...c, cards };
  });
  return columns.every((c, i) => c === board.columns[i]) ? board : { ...board, columns };
}

/** A board's whole earlier text put back (the desk's undo of its move), read back first as any change is. */
export function restoreBoard(text: string, what: string, facts: ChangeFacts): Written {
  return changed(text, what, facts);
}

/**
 * A subtask of a card: named as a command names it (its text, or the start of it, as `findCard` reads a title),
 * or as the desk's page saw it (SeenSubtask).
 */
export type SubtaskRef = string | SeenSubtask;
/** A subtask as the desk's page saw it: its place among the card's subtasks (from 0) and its exact text. */
export type SeenSubtask = { at: number; text: string };

/** The subtask `ref` names on the card `at`, with its line: a seen one no longer at its place so is BoardChanged. */
function subtaskOf(at: CardAt, ref: SubtaskRef): { subtask: Subtask; n: number; line: number } {
  const n = typeof ref === "string" ? at.card.subtasks.indexOf(pick(at.card.subtasks, ref, (s) => s.text, `subtask of ${JSON.stringify(at.card.title)}`, (s) => JSON.stringify(s.text))) : ref.at;
  const subtask = at.card.subtasks[n];
  if (typeof ref !== "string" && subtask?.text !== ref.text) throw new BoardChanged(`${JSON.stringify(at.card.title)} no longer has the subtask ${JSON.stringify(ref.text)} at place ${ref.at + 1}${subtask === undefined ? "" : ` (${JSON.stringify(subtask.text)} is there)`}: the board changed; look at it again`);
  const line = at.subtaskLines[n];
  if (subtask === undefined || line === undefined) throw new Error(`subtask ${n} of ${JSON.stringify(at.card.title)} has no line: the parser lost track of it`);
  return { subtask, n, line };
}

/** Ticks a card's subtask (`done` false: opens it again), changing only its box. */
export function tickSubtask(parsed: ParsedBoard, ref: CardRef, subtaskRef: SubtaskRef, done: boolean, writer?: BoardWriter): Change {
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const { subtask, line } = subtaskOf(at, subtaskRef);
  const already = `${JSON.stringify(subtask.text)} is already ${done ? "done" : "open"}`;
  // Seen on the page in the other state: ticked or opened since, by a session or another page.
  if (subtask.done === done && typeof subtaskRef !== "string") throw new BoardChanged(`${already}: the board changed; look at it again`);
  if (subtask.done === done) return { changed: false, why: `${already}; nothing changed` };
  const rows = rowsOf(parsed);
  rows[line] = { ...rows[line], text: (parsed.lines[line] ?? "").replace(/^([ \t]+[-*+] \[)[ xX]\]/, `$1${done ? "x" : " "}]`) };
  return changed(textOf(parsed, rows), `${done ? "tick" : "untick"} ${JSON.stringify(subtask.text)} on ${JSON.stringify(at.card.title)}`, cardFacts(at));
}

/**
 * Rewrites a subtask's text (validated as `addSubtask`'s, naming no other subtask of the card), its box and
 * indentation kept.
 */
export function changeSubtask(parsed: ParsedBoard, ref: CardRef, subtaskRef: SubtaskRef, value: string, writer?: BoardWriter): Change {
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const { subtask, n, line } = subtaskOf(at, subtaskRef);
  const text = subtaskText(at, value, n);
  if (text === subtask.text) return { changed: false, why: `${JSON.stringify(at.card.title)} already has the subtask ${JSON.stringify(text)}; nothing changed` };
  const rows = rowsOf(parsed);
  rows[line] = { ...rows[line], text: (parsed.lines[line] ?? "").replace(/^([ \t]+[-*+] \[[ xX]\] ).*$/, (_, box: string) => `${box}${text}`) };
  return changed(textOf(parsed, rows), `change subtask ${JSON.stringify(subtask.text)} of ${JSON.stringify(at.card.title)} to ${JSON.stringify(text)}`, cardFacts(at));
}

/** Removes a subtask's line from its card; lines nested under it stay, under the line before. */
export function removeSubtask(parsed: ParsedBoard, ref: CardRef, subtaskRef: SubtaskRef, writer?: BoardWriter): Change {
  const at = cardFor(parsed, ref);
  refuseHeld(at, writer);
  const { subtask, line } = subtaskOf(at, subtaskRef);
  const rows = rowsOf(parsed);
  rows.splice(line, 1);
  return changed(textOf(parsed, rows), `remove subtask ${JSON.stringify(subtask.text)} from ${JSON.stringify(at.card.title)}`, cardFacts(at));
}

/**
 * Marks the card as worked by `session` (`release`: unmarks it). A card another session holds is refused
 * with CardLocked unless `force`, or unless `rules` say its holder has ended; one locked under an id
 * `session` continued from is its own, and is locked again under the id it has now.
 */
export function lockCard(parsed: ParsedBoard, ref: CardRef, session: string, { release = false, force = false, rules }: { release?: boolean; force?: boolean; rules?: LockRules } = {}): Change {
  sessionId(session);
  const at = cardFor(parsed, ref);
  const holder = at.card.lock;
  const title = JSON.stringify(at.card.title);
  const held = holder === undefined ? undefined : rules === undefined ? (holder === session ? "own" : "other") : heldAs(holder, session, rules);
  const ended = held === "ended" ? ", which has ended" : "";
  if (holder !== undefined && held === "other" && !force) throw lockedBy(title, holder, rules);
  if (release && holder === undefined) return { changed: false, why: `${title} is not locked; nothing changed` };
  if (!release && holder === session) return { changed: false, why: `${title} is already locked by session ${session}; nothing changed` };
  const rows = rowsOf(parsed);
  rows[at.start] = { ...rows[at.start], text: cardLine(parsed.lines[at.start] ?? "", { title: at.card.title, id: at.card.id, lock: release ? undefined : session }) };
  const what = release ? `release ${title}${holder === session ? "" : ` from session ${holder}${ended}`}` : `lock ${title} for session ${session}${holder === undefined ? "" : ` (was ${holder}${ended})`}`;
  return changed(textOf(parsed, rows), what, cardFacts(at));
}

/** `session` as a lock names it: an id of the store's pattern. */
function sessionId(session: string): string {
  if (!ID_PATTERN.test(session)) throw new InputError(`session: expected an id of letters, digits, "_" or "-" (max 128), got ${JSON.stringify(session)}`);
  return session;
}

/** Refuses a change by `writer` to a card a running other session holds, as `lockCard` refuses taking it. */
export function refuseHeld(at: CardAt, writer: BoardWriter | undefined): void {
  const holder = at.card.lock;
  if (writer !== undefined && holder !== undefined && heldAs(holder, writer.session, writer) === "other") throw lockedBy(JSON.stringify(at.card.title), holder, writer);
}

/**
 * A card's title line, the bullet of `line` kept ("- " for a new one), then its tail (`tailText`). A title
 * of dashes written with a lock ("- - - [lock] s1") reads as a thematic break without it, its card lost.
 */
function cardLine(line: string, tail: Tail): string {
  const text = `${CARD.exec(line)?.[1] ?? "- "}${tailText(tail)}`;
  if (THEMATIC.test(text)) throw new InputError(`the card ${JSON.stringify(tail.title)} would be written ${JSON.stringify(text)}, which reads as a Markdown thematic break, not a card; reword its title by hand`);
  return text;
}

/**
 * The lines without the card, and the card's lines. The blank lines that parted it from the next card
 * go with it; a last card takes those that parted it from the card before.
 */
function withoutCard(parsed: ParsedBoard, at: CardAt): { kept: Row[]; cut: Row[] } {
  const column = parsed.columns.find((c) => c.name === at.column);
  if (!column) throw new Error(`card ${JSON.stringify(at.card.title)} is in no column: the parser lost track of it`);
  const index = column.cards.indexOf(at);
  const next = column.cards[index + 1];
  const before = column.cards[index - 1];
  const from = next === undefined && before !== undefined ? before.end : at.start;
  const to = next === undefined ? at.end : next.start;
  const kept = rowsOf(parsed);
  const cut = kept.slice(at.start, at.end);
  kept.splice(from, to - from);
  return { kept, cut };
}

/**
 * The board's text with `card` (rows) after the last non-blank line of `column`, after a blank line when
 * the column's last two cards are parted by one; the column is added when missing. `what`: the operation.
 */
function insertCard(parsed: ParsedBoard, column: ColumnName, card: readonly Row[], what: string): string {
  const rows = rowsOf(parsed);
  let at = parsed.columns.find((c) => c.name === column);
  if (at === undefined) {
    const rank = BOARD_COLUMNS.indexOf(column);
    const later = parsed.columns.find((c) => BOARD_COLUMNS.indexOf(c.name) > rank);
    if (later) rows.splice(later.heading, 0, fresh(`## ${column}`), fresh(""));
    else {
      if (rows.length > 0 && !BLANK.test(rows.at(-1)?.text ?? "")) rows.push(fresh(""));
      rows.push(fresh(`## ${column}`));
    }
    const now = reread(textOf(parsed, rows), what);
    at = now.columns.find((c) => c.name === column);
    if (at === undefined) throw operationBug(what, `lost the ${column} column it added`);
  }
  let end = at.heading + 1;
  for (let i = at.heading + 1; i < Math.min(at.end, rows.length); i++) if (!BLANK.test(rows[i]?.text ?? "")) end = i + 1;
  const [before, last] = at.cards.slice(-2);
  const parted = before !== undefined && last !== undefined && last.start > before.end;
  rows.splice(end, 0, ...(parted ? [fresh("")] : []), ...card);
  return textOf(parsed, rows);
}

/**
 * The board's text with `card` (rows) just before the card `next`, parted from it by a blank line when the
 * column's cards around `next` are parted by one.
 */
function insertBefore(parsed: ParsedBoard, next: CardAt, card: readonly Row[]): string {
  const cards = parsed.columns.find((c) => c.name === next.column)?.cards ?? [];
  const i = cards.indexOf(next);
  const prev = cards[i - 1];
  const after = cards[i + 1];
  const parted = prev !== undefined ? next.start > prev.end : after !== undefined && after.start > next.end;
  const rows = rowsOf(parsed);
  rows.splice(next.start, 0, ...card, ...(parted ? [fresh("")] : []));
  return textOf(parsed, rows);
}

/** A line being written: its text and, for a line read from the file, its own ending. */
type Row = { text: string; eol?: string };

const fresh = (text: string): Row => ({ text });

function rowsOf(parsed: ParsedBoard): Row[] {
  return parsed.lines.map((text, i) => {
    const eol = parsed.endings[i];
    return eol ? { text, eol } : { text };
  });
}

/** The board's text as read: every line, its line endings, BOM and final newline as they were. */
export function boardText(parsed: ParsedBoard): string {
  return textOf(parsed, rowsOf(parsed));
}

/** The text of `rows`: each line with its own ending, a new one (or one that was last without one) with the board's. */
function textOf(parsed: Pick<ParsedBoard, "eol" | "finalNewline" | "bom">, rows: readonly Row[]): string {
  const last = rows.length - 1;
  const body = rows.map((r, i) => `${r.text}${i < last || parsed.finalNewline ? (r.eol ?? parsed.eol) : ""}`).join("");
  return `${parsed.bom ? BOM : ""}${body}`;
}

/** A line's leading spaces and tabs. */
function leadOf(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}

/** The columns an indentation spans, a tab reaching the next multiple of 4 as in Markdown. */
function width(indent: string): number {
  let n = 0;
  for (const c of indent) n = c === "\t" ? n + 4 - (n % 4) : n + 1;
  return n;
}

/** The facts naming the card an operation changed (`title`, when it renamed it), with the session that held it before. */
function cardFacts(at: CardAt, title = at.card.title): ChangeFacts {
  return compact({ card: title, id: at.card.id, held: at.card.lock });
}

/** A change, read back before it is written: what an operation writes must parse as a board. */
function changed(text: string, what: string, facts: ChangeFacts): Written {
  reread(text, what);
  return { changed: true, text, what, ...facts };
}

/** The board an operation produced, read back: a line it cannot read is the operation's bug, not the file's. */
function reread(text: string, what: string): ParsedBoard {
  try {
    return parseBoard(text);
  } catch (error) {
    if (!(error instanceof BoardLineError)) throw error;
    throw operationBug(what, `produced a board whose line ${error.line} does not read back (${error.why})`, error);
  }
}

/** An operation that produced a board it should not have: a bug of the command, the file left as it was. */
function operationBug(what: string, why: string, cause?: unknown): Error {
  return new Error(`internal error of agent-desk board: ${what} ${why}; board.md was left as it was, so report this bug with the command that ran`, { cause });
}
