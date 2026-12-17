// Writes of a card's note and facts and of the project's note, each under the board's lock (withBoardLock), the
// card named as the board commands name it. Git and the store are read by the callers before.
import { InputError } from "../core/check.ts";
import { type Board, type BoardWriter, type Card, type CardAt, CardLocked, findCard, type LockRules, type ParsedBoard, refuseHeld } from "./board.ts";
import { changeFacts, type CardFacts, loadFacts, loadNote, type NoteWork, passedAwaySince, saveNote } from "./card-folder.ts";
import { BoardMissing, projectBoard, withBoardLock } from "./file.ts";
import { reasonOf } from "../store/error-log.ts";
import { mergeNote, type Note, type NoteInput, noteFileText, type NoteWriter, withNextStep, withoutItem } from "./note.ts";

/** A write of a note refused once: another session changed it since this one read it; the note as it is now, for the writer to merge. */
export class NoteChanged extends InputError {
  override name = "NoteChanged";
  constructor(what: string, note: Note) {
    super(
      `${what}'s note was changed by another session (or by a turn's next step) since this session last read it, so this write was refused once: merge what it says now into your file and write again, which goes through. The note now:\n\n${noteFileText(note, "card")}`,
    );
  }
}

/** A card of the board as a command names it, with its id; refused when it has none yet. */
function cardWithId(parsed: ParsedBoard, ref: string): CardAt & { card: Card & { id: string } } {
  const at = findCard(parsed, ref);
  if (at.card.id === undefined) throw new InputError(`the card ${JSON.stringify(at.card.title)} has no id yet (written by hand since the last write), so it has no note: any board command that writes, such as agent-desk board lock, gives it one`);
  return at as CardAt & { card: Card & { id: string } };
}

/**
 * Refuses once the write of card `cardId`'s note `session` last read at an older revision than `note`'s: the
 * revision it has now counts as read, so the next write goes through. A write with no session (the CLI's, the
 * developer's) is not checked.
 */
function refuseUnread(dir: string, cardId: string, note: Note | undefined, session: string | undefined, what: string): void {
  if (session === undefined || note === undefined || note.rev === 0) return;
  if ((loadFacts(dir, cardId).reads[session] ?? 0) >= note.rev) return;
  changeFacts(dir, cardId, (f) => ({ ...f, reads: { ...f.reads, [session]: note.rev } }));
  throw new NoteChanged(what, note);
}

/** refuseHeld, said of a note: only the session holding a card writes its note. */
function refuseHeldNote(at: CardAt, writer: BoardWriter): void {
  try {
    refuseHeld(at, writer);
  } catch (error) {
    if (!(error instanceof CardLocked)) throw error;
    throw new CardLocked(`${error.message}, so this session does not write its note: say in your reply what it should hold, for the session holding the card (or the developer)`, error.holder);
  }
}

/** Counts revision `rev` of a note read by `session`; a later one it read already stays (a brief's read is counted after it). */
const markRead = (dir: string, cardId: string, session: string | undefined, rev: number): void => {
  if (session !== undefined) changeFacts(dir, cardId, (f) => ((f.reads[session] ?? 0) >= rev ? f : { ...f, reads: { ...f.reads, [session]: rev } }));
};

export type NoteWritten = { card?: { id: string; title: string }; note: Note; said: string[] };

/**
 * Writes the note of the card `ref` names from a note file's `input` (mergeNote): refused (CardLocked) to a session
 * while another running one holds the card (`rules`), and once when another session changed it since `by.session`
 * read it. The developer's own write (no session) is not checked.
 */
export function writeCardNote(root: string, project: string, ref: string, input: NoteInput, by: NoteWriter, rules: LockRules): NoteWritten {
  return withBoardLock(root, project, (dir, parsed) => {
    const at = cardWithId(parsed, ref);
    const { card } = at;
    if (by.session !== undefined) refuseHeldNote(at, { session: by.session, ...rules });
    const was = loadNote(dir, card.id);
    refuseUnread(dir, card.id, was, by.session, `card #${card.id} ${JSON.stringify(card.title)}`);
    const { note, said } = mergeNote(was, input, by, "card");
    if (note !== was) saveNote(dir, card.id, note);
    markRead(dir, card.id, by.session, note.rev);
    return { card: { id: card.id, title: card.title }, note, said };
  });
}

/**
 * Writes the project's note from a note file's `input`. Its items name their writer; a session only adds to it,
 * so no session's write drops another's items (removing one is the developer's: removeProjectNoteItem); the
 * developer's own write (no session) lists each section whole.
 */
export function writeProjectNote(root: string, project: string, input: NoteInput, by: NoteWriter): NoteWritten {
  return withBoardLock(root, project, (dir) => {
    const was = loadNote(dir, undefined);
    const { note, said } = mergeNote(was, input, by, "project", { addOnly: by.session !== undefined });
    if (note !== was) saveNote(dir, undefined, note);
    return { note, said };
  });
}

/** Removes one item of the project's note, the one the page showed (its text and time): the developer's action on the page. */
export function removeProjectNoteItem(root: string, project: string, key: string, item: { text: string; at: string }): Note {
  return withBoardLock(root, project, (dir) => {
    const was = loadNote(dir, undefined);
    const note = was === undefined ? undefined : withoutItem(was, key, item);
    if (note === undefined) throw new InputError(`the project note of ${project} has no such item any more (removed or changed since the page read it); nothing was removed`);
    saveNote(dir, undefined, note);
    return note;
  });
}

/** The card `ref` names, its note and facts, the note counted as read by `session` (a brief, or the note printed); `lock` as withBoardLock takes it. */
export function readCard(root: string, project: string, ref: string, session: string | undefined, lock: { waitMs?: number } = {}): { at: CardAt; id: string; note: Note | undefined; facts: CardFacts; dir: string } {
  return withBoardLock(root, project, (dir, parsed) => {
    const at = cardWithId(parsed, ref);
    const note = loadNote(dir, at.card.id);
    if (note !== undefined) markRead(dir, at.card.id, session, note.rev);
    return { at, id: at.card.id, note, facts: loadFacts(dir, at.card.id), dir };
  }, lock);
}

/** Counts revision `rev` of card `cardId`'s note as read by `session` (a brief of it shown later than it was read), while the card is on the board. */
export function markNoteRead(root: string, project: string, cardId: string, session: string, rev: number, lock: { waitMs?: number } = {}): void {
  withBoardLock(root, project, (dir, parsed) => {
    if (parsed.cards.some((c) => c.card.id === cardId)) markRead(dir, cardId, session, rev);
  }, lock);
}

/**
 * Writes the next step a turn's reply ended with into the note of card `cardId`, if it is still on the board and
 * held by `session` (`holds`); the card's title, or undefined when it is not. The revision it makes counts as read
 * only when the session had read the one before: a change of another session's it never read stays unread.
 */
export function recordNextStep(root: string, project: string, cardId: string, step: string, by: NoteWriter & { session: string }, holds: (card: Card) => boolean): string | undefined {
  return withBoardLock(root, project, (dir, parsed) => {
    const at = parsed.cards.find((c) => c.card.id === cardId);
    if (at === undefined || !holds(at.card)) return undefined;
    const was = loadNote(dir, cardId);
    const note = withNextStep(was, step, by);
    if (note === was) return at.card.title;
    saveNote(dir, cardId, note);
    if (was === undefined || (loadFacts(dir, cardId).reads[by.session] ?? 0) >= was.rev) markRead(dir, cardId, by.session, note.rev);
    return at.card.title;
  });
}

/**
 * Records the work since card `cardId`'s note was written from a file (`work.of`, its stamp), measured at a turn's
 * end: turns count on while the stamp stays, a turn (`work.turn`, its start) once however many of its ends were refused.
 */
export function recordNoteWork(root: string, project: string, cardId: string, work: Omit<NoteWork, "turns">): void {
  withBoardLock(root, project, (dir) => {
    if (loadNote(dir, cardId)?.at !== work.of) return;
    changeFacts(dir, cardId, (f) => {
      const was = f.since?.of === work.of ? f.since : undefined;
      const counted = was !== undefined && work.turn !== undefined && was.turn === work.turn;
      return { ...f, since: { ...work, turns: (was?.turns ?? 0) + (counted ? 0 : 1) } };
    });
  });
}

/**
 * `project`'s board and the session a card of it passed to (passCard) from a spell `mine` names, ended at or after
 * `since` (passedAwaySince), both from one read under the board's lock: a pass is written whole under it (the board,
 * then the card's facts), so the two agree, one being written read once it is done, never half. A board not made
 * yet reads as projectBoard reads it: empty, nothing passed away; a `since` that is no time is said in `problems`, nothing passed away.
 */
export function boardAndPassedAway(root: string, project: string, mine: (session: string) => boolean, since: string, problems: string[]): { board: Board; passedTo: string | undefined } {
  try {
    return withBoardLock(root, project, (dir, parsed) => {
      const ids = parsed.cards.flatMap((c) => (c.card.id === undefined ? [] : [c.card.id]));
      try {
        return { board: parsed.board, passedTo: passedAwaySince(dir, ids, mine, since, problems) };
      } catch (error) {
        // A `since` that is no time (InputError) loses only whether a card passed away, not the board read with it.
        if (!(error instanceof InputError)) throw error;
        problems.push(reasonOf(error));
        return { board: parsed.board, passedTo: undefined };
      }
    });
  } catch (error) {
    // No board (or boards folder) to lock yet: no card on it is held, so none passed away (a pass never makes one).
    if (!(error instanceof BoardMissing)) throw error;
    return { board: projectBoard(root, project), passedTo: undefined };
  }
}
