// Each card's folder beside its board, `cards/<id>/`, kept by its id whatever column or archive holds the card:
// its note (note.json) and the facts code records of it (facts.json: who held it and when, which note revision
// each session last read, the work done since the note). The project's own note is `note.json` beside board.md.
// Plain files, 0600 in folders 0700, written atomically by the board's writers under the board's lock.
import * as fs from "node:fs";
import * as path from "node:path";
import { compact, fields, InputError, int, isoTime, list, optional } from "../core/check.ts";
import { id, ID_PATTERN } from "../core/ids.ts";
import { reasonOf } from "../store/error-log.ts";
import { ensureDir, notAFolder, readPlainText, writeJson } from "../store/fsx.ts";
import { CARD_ID, type ParsedBoard } from "./board.ts";
import { type Note, type NoteKind, readNote } from "./note.ts";

export const CARDS_FOLDER = "cards";
export const NOTE_FILE = "note.json";
export const FACTS_FILE = "facts.json";
const FILE_MAX = 256 * 1024;
/** Holding spells kept per card, the latest. */
export const HOLDERS_KEPT = 100;

/** The folder of card `cardId` of the board in `dir`; refuses an id that is not one (CARD_ID), so no name leaves the folder. */
export function cardFolder(dir: string, cardId: string): string {
  if (!CARD_ID.test(cardId)) throw new InputError(`${JSON.stringify(cardId)} is not a card id (6 hex characters with a letter and a digit)`);
  return path.join(dir, CARDS_FOLDER, cardId);
}

/** cardFolder, refused when it or `cards/` is a symbolic link or no folder, so no file of a card is read or written outside the board's folder. */
function plainCardFolder(dir: string, cardId: string): string {
  const folder = cardFolder(dir, cardId);
  for (const f of [path.dirname(folder), folder]) {
    const kind = notAFolder(f);
    if (kind !== undefined) throw new InputError(`${f} is ${kind}, not a folder; a card's folder beside its board is a plain folder, so nothing was read or written: remove it, and the next write makes the folder`);
  }
  return folder;
}

/**
 * A spell a session held the card: from when its lock was written, to when it went (open while it holds it);
 * `passed`, the session the developer continued the card in when the spell ended by that pass (passCard).
 */
export type Holder = { session: string; from: string; to?: string; passed?: string };
/**
 * The work since the note was last written from a file (`of`, its `at`), as the latest turn end of a session holding
 * the card measured it at `at`: the turns ended since (`turn`, when the latest counted one started, so its ends
 * refused and ended again count once), the commits since its tip (absent when the head no longer descends from
 * it), the lines not committed now, and whether the checkout stands exactly as then (`same`).
 */
export type NoteWork = { of: string; at: string; turn?: string; turns: number; commits?: number; lines: number; same: boolean };
/** What code records of a card: who held it (`holders`, oldest first), the note revision each session last read (`reads`), the work since its note (`since`). */
export type CardFacts = { holders: Holder[]; reads: Record<string, number>; since?: NoteWork };

const NO_FACTS: CardFacts = { holders: [], reads: {} };

/** A JSON file kept beside a board, read (`read` checks its value) unless it is no plain file or too large; undefined when there is none. */
export function readJsonFile<T>(file: string, read: (value: unknown, where: string) => T): T | undefined {
  const raw = readPlainText(file, FILE_MAX, (size) => new InputError(`${file}: ${size} bytes, more than the ${FILE_MAX} a card's file holds`));
  if (raw === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new InputError(`${file}: not valid JSON (${(error as Error).message}); the desk writes it whole, so something else changed it: remove it to start it again`);
  }
  return read(value, file);
}

function writeFile(file: string, value: unknown): void {
  ensureDir(path.dirname(path.dirname(file)));
  ensureDir(path.dirname(file));
  writeJson(file, value);
}

function readFacts(value: unknown, where: string): CardFacts {
  const f = fields(value, where);
  const holder = (v: unknown, w: string): Holder => {
    const h = fields(v, w);
    return compact({ session: id(h.session, `${w}.session`), from: isoTime(h.from, `${w}.from`), to: optional(h.to, `${w}.to`, isoTime), passed: optional(h.passed, `${w}.passed`, id) });
  };
  const reads = fields(f.reads ?? {}, `${where}.reads`);
  const since = (v: unknown, w: string): NoteWork => {
    const s = fields(v, w);
    return compact({ of: isoTime(s.of, `${w}.of`), at: isoTime(s.at, `${w}.at`), turn: optional(s.turn, `${w}.turn`, isoTime), turns: int(s.turns, `${w}.turns`), commits: optional(s.commits, `${w}.commits`, int), lines: int(s.lines, `${w}.lines`), same: s.same === true });
  };
  return compact({
    holders: list(f.holders ?? [], `${where}.holders`, holder, HOLDERS_KEPT),
    reads: Object.fromEntries(Object.entries(reads).map(([k, v]) => [id(k, `${where}.reads key`), int(v, `${where}.reads.${k}`)])),
    since: optional(f.since, `${where}.since`, since),
  });
}

/** Where card `cardId`'s note is, its folder not checked: for a reader told the path (cardNoteFile reads and writes it). */
export const cardNotePath = (dir: string, cardId: string): string => path.join(cardFolder(dir, cardId), NOTE_FILE);
export const cardNoteFile = (dir: string, cardId: string): string => {
  plainCardFolder(dir, cardId);
  return cardNotePath(dir, cardId);
};
export const projectNoteFile = (dir: string): string => path.join(dir, NOTE_FILE);
const factsFile = (dir: string, cardId: string): string => path.join(plainCardFolder(dir, cardId), FACTS_FILE);

/** The note of card `cardId` (kind "card") or the project's (`cardId` undefined); undefined when none was written. */
export function loadNote(dir: string, cardId: string | undefined): Note | undefined {
  const kind: NoteKind = cardId === undefined ? "project" : "card";
  return readJsonFile(cardId === undefined ? projectNoteFile(dir) : cardNoteFile(dir, cardId), (v, w) => readNote(v, kind, w));
}

/**
 * When the note of each card of `cardIds` was last written (its file's mtime, ms), for a reader to see it changed
 * without reading it; a card with no note is left out. Refused as a card's files are (plainCardFolder).
 */
export function noteStamps(dir: string, cardIds: readonly string[]): Record<string, number> {
  const stamps: Record<string, number> = {};
  for (const cardId of cardIds) {
    const stat = fs.lstatSync(cardNoteFile(dir, cardId), { throwIfNoEntry: false });
    if (stat !== undefined) stamps[cardId] = stat.mtimeMs;
  }
  return stamps;
}

/** Writes a note: the board's writer's own call, under the board's lock. */
export function saveNote(dir: string, cardId: string | undefined, note: Note): void {
  if (cardId === undefined) writeJson(projectNoteFile(dir), note);
  else writeFile(cardNoteFile(dir, cardId), note);
}

export function loadFacts(dir: string, cardId: string): CardFacts {
  return readJsonFile(factsFile(dir, cardId), readFacts) ?? NO_FACTS;
}

/** Changes a card's facts: the board's writer's own call, under the board's lock. */
export function changeFacts(dir: string, cardId: string, change: (facts: CardFacts) => CardFacts): CardFacts {
  const facts = change(loadFacts(dir, cardId));
  writeFile(factsFile(dir, cardId), { ...facts, holders: facts.holders.slice(-HOLDERS_KEPT) });
  return facts;
}

/**
 * Marks the open spell of `lock` on card `cardId` as ending by a pass to session `to` (Holder.passed), before the
 * write's recordHolders ends it at its own time. Under the board's lock. A card whose holder's spell was never
 * recorded (locked before cards had facts) gets one from `at`, so the pass is still known.
 */
export function markPassed(dir: string, cardId: string, lock: string, to: string, at: string): void {
  changeFacts(dir, cardId, (facts) => {
    const open = facts.holders.some((h) => h.to === undefined && h.session === lock);
    const holders = open ? facts.holders.map((h) => (h.to === undefined && h.session === lock ? { ...h, passed: to } : h)) : [...facts.holders, { session: lock, from: at, passed: to }];
    return { ...facts, holders };
  });
}

/**
 * The session a card of `cardIds` passed to from a spell `mine` names (a lock its session holds by), ended at or
 * after `since`: the card the session held as its turn began and lost to a pass (markPassed); undefined when none.
 * A card whose facts cannot be read is said in `problems`, the others still read.
 */
export function passedAwaySince(dir: string, cardIds: readonly string[], mine: (session: string) => boolean, since: string, problems: string[]): string | undefined {
  const from = Date.parse(since);
  if (Number.isNaN(from)) throw new InputError(`the turn's start ${JSON.stringify(since)} is not a time, so whether a card passed away since is not known`);
  for (const cardId of cardIds) {
    try {
      const spell = loadFacts(dir, cardId).holders.findLast((h) => h.passed !== undefined && h.to !== undefined && Date.parse(h.to) >= from && mine(h.session));
      if (spell?.passed !== undefined) return spell.passed;
    } catch (error) {
      problems.push(`could not read who held card #${cardId}, so a pass of it away from this session is not known: ${reasonOf(error)}`);
    }
  }
  return undefined;
}

/** The lock each card with an id carries on a board, by id. */
const locksOf = (parsed: ParsedBoard): Map<string, string | undefined> => new Map(parsed.cards.flatMap((c) => (c.card.id === undefined ? [] : [[c.card.id, c.card.lock] as const])));

/**
 * Records, after a write of the board in `dir` from `before` to `after`, each card whose lock changed: the spell
 * of the session that held it ends at `at`, and the one of the session that holds it now starts. Under the lock.
 * A card whose facts cannot be read or written does not stop the others: their failures are thrown together at the end.
 */
export function recordHolders(dir: string, before: ParsedBoard, after: ParsedBoard, at: string): void {
  const was = locksOf(before);
  const now = locksOf(after);
  const failed: string[] = [];
  for (const cardId of new Set([...was.keys(), ...now.keys()])) {
    const [from, to] = [was.get(cardId), now.get(cardId)];
    if (from === to) continue;
    try {
      changeFacts(dir, cardId, (facts) => ({
        ...facts,
        holders: [...facts.holders.map((h) => (h.to === undefined ? { ...h, to: at } : h)), ...(to === undefined || !ID_PATTERN.test(to) ? [] : [{ session: to, from: at }])],
      }));
    } catch (error) {
      failed.push(`card #${cardId}: ${reasonOf(error)}`);
    }
  }
  if (failed.length > 0) throw new Error(`who holds ${failed.length === 1 ? "a card" : `${failed.length} cards`} was not recorded (the others were): ${failed.join("; ")}`);
}
