// The developer's edits of a board on the desk, each of a kind of BOARD_EDITS, and their undo: the one place the
// server writes a board, only through the board writer (changeBoard), never making a root, folder or board, and running no process.
import { randomBytes } from "node:crypto";
import { removeProjectNoteItem } from "../board/card-files.ts";
import { type Note, NOTE_ITEM_MAX, PROJECT_NOTE } from "../board/note.ts";
import { bool, type Fields, fields, InputError, int, isoTime, nonEmpty, oneOf, optional, sha256, text } from "../core/check.ts";
import { BOARD_COLUMNS, type BoardLoss, type BoardView, type CardGone } from "../core/protocol.ts";
import { addCard, addSubtask, ARCHIVED_FROM, type ArchiveChange, archiveSeen, BoardChanged, boardLine, boardSha, boardText, boardView, cardIdOf, cardsWithId, type Change, changeSubtask, editCard, type GivenId, heldToday, type LockRules, moveSeen, type ParsedBoard, parseBoard, putBack, refuseLive, removeSeen, removeSubtask, restoreBoard, restoreSeen, type SeenCard, seenCard as seenOn, type SeenMove, seenName, type SeenSubtask, tickSubtask, TitleRefused, type Written, WRITTEN_LINE_MAX } from "../board/board.ts";
import { cardChanges, inverseChange } from "../board/diff.ts";
import { boardTextIn, fileChoices, type FileSave, fileText, parseEdited } from "../board/file-edit.ts";
import { projectLosses } from "./boards.ts";
import { lockHolders } from "../core/continued.ts";
import { lockRules } from "../core/proc.ts";
import { ARCHIVE_FILE, BOARD_FILE, type BoardBack, type BoardRead, boardProject, boardsRoot, changeBoard, idsOf } from "../board/file.ts";
import { type DeskMove, type NoticeCard, noticeCardOf, noticeTitle, quoted } from "../board/notice.ts";
import { eachStep, reasonOf } from "../store/error-log.ts";
import { LockBusy } from "../store/fsx.ts";
import { NoticesUntold, type Store } from "../store/store.ts";

/** How long an edit can be undone: the page's "Undo" lasts as long, then the edit stays. */
export const UNDO_MS = 30_000;
/** How long a busy board is waited for before the page is told to try again (503): the lock's wait blocks the server. */
export const BOARD_WAIT_MS = 250;

const TOKEN = /^[0-9a-f]{32}$/;

/** A move or a change of a card the sessions it concerns are told of (Store.noteBoardMove): `held`, who held the card before it. */
type Told = { move: DeskMove; held: string | undefined };
/** A card the desk took off the board, whose pending notices leave its card for `key` (Store.leaveBoardNotices). */
type Gone = { card: NoticeCard; how: CardGone; key: string };
/**
 * What follows an edit written: `undoes`, its undo as the board's history says it; `told`, what the sessions it
 * concerns are told of it, a move or a change of each card it moved or changed, and its undo tells them back;
 * `gone`, the cards it took off the board, whose notices come back with its undo; `lost`, the cards a hand edit took
 * away that it put back, whose losses its undo keeps again before it writes, so a card never leaves unseen; `file`,
 * its undo puts back a whole text, which no one card's move says.
 */
type Follows = { undoes: string; told?: Told[]; gone?: Gone[]; lost?: BoardLoss[]; file?: true };
/** What follows an edit, and what it could not do (`untold`), said on the page once the board is written, as `tell`'s failure is. */
type Followed = Follows & { untold?: string };

/**
 * An edit as its body asks it. `change`: its operation on the board, run under the board's lock, refused
 * (BoardChanged) when the board is not as the page saw it; an edit that takes a card to the board's archive or
 * back has `archives` instead, its operation on both, the archive read under that lock; `follows`: what follows
 * the change it wrote (`before`, the board it changed). It only describes: it runs before the undo is kept,
 * which its failure keeps all the same, told as written but not followed.
 */
type BoardEdit = ({ change: (parsed: ParsedBoard, project: string, read: BoardRead, archive: () => ParsedBoard) => Change } | { archives: (parsed: ParsedBoard, archive: ParsedBoard) => ArchiveChange }) & {
  follows: (project: string, written: Written, before: ParsedBoard) => Followed;
};

/**
 * The kinds of edit, each under the name its route ends with (POST /api/boards/<project>/<kind>): it reads its
 * body, every field checked, into the edit it asks, with the store when its operation reads it. "undo" is the
 * route of every kind's undo, so never a kind.
 */
export const BOARD_EDITS = { move, add, delete: remove, archive, restore, rename, waits, tick, "add-subtask": addTo, "change-subtask": reword, "remove-subtask": unlist, file: saveFile, "put-back": putBackLost } as const satisfies Record<string, (body: unknown, store: Store) => BoardEdit> & { undo?: never };
export type BoardEditKind = keyof typeof BOARD_EDITS;
/** Whether `kind`, the end of a route, names a kind of edit: its own key only, never one every object has. */
export const isBoardEdit = (kind: string): kind is BoardEditKind => Object.hasOwn(BOARD_EDITS, kind);

/** A file an edit wrote, for its undo: its text before the edit, and the sha256 of the text the edit wrote. */
type Kept = { before: string; after: string };
/** The files an edit wrote: the board, and its archive when the edit took a card there or back. */
type KeptFiles = { board: Kept; archive?: Kept };
/** An edit the desk can still undo: the files it wrote, and what follows it. */
type Undoable = { project: string; expires: number } & KeptFiles & Follows;

/**
 * What an edit answers the page: the token its undo takes, the board as written and, when it wrote the archive,
 * how many cards that holds; `told`, of an edit that tells sessions, those left with a notice of it to read.
 */
export type Edited = { token: string; board: BoardView; archived?: number; told?: string[] };
/** What an undo answers the page: the board as written and, when it wrote the archive, how many cards that holds. */
export type Undone = Omit<Edited, "token" | "told">;

/**
 * An edit or its undo written whose follow-up failed (its sessions not told, its history line not written): it
 * stands, and `edited` is what it answers the page as written.
 */
export class BoardWritten extends Error {
  override name = "BoardWritten";
  readonly edited: Undone;
  constructor(cause: unknown, edited: Undone) {
    super(reasonOf(cause), { cause });
    this.edited = edited;
  }
}

/** An edit written whose follow-up failed: `edited` carries its undo, registered before anything that may fail after the write. */
export class EditWritten extends BoardWritten {
  override name = "EditWritten";
  declare readonly edited: Edited;
  constructor(cause: unknown, edited: Edited) {
    super(cause, edited);
  }
}

export class BoardMoves {
  private readonly undoable = new Map<string, Undoable>();
  private readonly store: Store;
  private readonly options: { undoMs?: number; waitMs?: number; now?: () => number };

  constructor(store: Store, options: { undoMs?: number; waitMs?: number; now?: () => number } = {}) {
    this.store = store;
    this.options = options;
  }

  /**
   * Makes the edit of `kind` its body asks, as the desk, and tells the sessions it concerns, all under the
   * board's lock. Refusals are typed: UnknownName (no such card), AmbiguousName (two cards of that title: one
   * is renamed in the file), BoardChanged (the page redraws), TitleRefused (a card added under a title that is
   * none, or, TitleTaken, that the board has: also a card restored; LineRefused, a subtask or waits line typed in a
   * card's window that is none, or a subtask the card has), CardLocked (a card deleted or archived that
   * a running session holds), BoardMissing (no board or root), LockBusy (busy); a failure after the write is
   * EditWritten, with the undo.
   */
  edit(kind: BoardEditKind, projectName: string, body: unknown): Edited {
    const project = boardProject(projectName, "project");
    const edit = BOARD_EDITS[kind](body, this.store);
    let before: { board: string; archive?: string } = { board: "" };
    let seen: ParsedBoard | undefined;
    let edited: Edited | undefined;
    try {
      const { change } = changeBoard(boardsRoot(), project, (parsed, archive, read) => {
        seen = parsed;
        if ("change" in edit) {
          before = { board: boardText(parsed) };
          return edit.change(parsed, project, read, archive);
        }
        const archived = archive();
        before = { board: boardText(parsed), archive: boardText(archived) };
        return edit.archives(parsed, archived);
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        lost: (lost, back) => this.store.keepBoardLosses(lost, back),
        written: (done, adopted) => {
          if (seen === undefined) throw new Error(`the desk's ${kind} was written without the board it changed: a bug of BoardMoves.edit`);
          const files = keptFiles(before, done);
          // Whatever fails after, the notices of the cards this write gave an id follow them there.
          this.adopt(project, adopted);
          let followed: Followed;
          try {
            followed = edit.follows(project, done, seen);
          } catch (error) {
            // Its Undo is kept all the same, its history line plain: what failed is a bug, never the developer's to lose.
            edited = this.remember(project, files, done, { undoes: `undo the desk's ${kind}` });
            throw new Error(`what follows the desk's ${kind} could not be worked out (${reasonOf(error)}), so no session was told of it; tell the session holding the card in its terminal`, { cause: error });
          }
          const { untold, ...follows } = followed;
          const remembered = this.remember(project, files, done, follows);
          edited = remembered;
          try {
            eachStep([
              () => {
                if (follows.told !== undefined && follows.told.length > 0) edited = { ...remembered, told: this.tellAll(follows.told) };
              },
              () => this.unbindAll(project, follows.gone ?? [], "leave"),
            ]);
          } catch (error) {
            if (untold === undefined) throw error;
            throw new Error(`${untold}; ${reasonOf(error)}`, { cause: error });
          }
          if (untold !== undefined) throw new Error(untold);
        },
      });
      if (!change.changed) throw new InputError(change.why);
      if (edited === undefined) throw new Error(`the desk's ${kind} "${change.what}" was written without its undo: a bug of changeBoard's written`);
      return { ...edited, board: this.heldToday(edited.board) };
    } catch (error) {
      if (edited === undefined) throw error;
      throw new EditWritten(error, edited);
    }
  }

  /** Registers the undo of an edit just written, before anything that may fail after it. */
  private remember(project: string, files: KeptFiles, change: Written | ArchiveChange, follows: Follows): Edited {
    this.forgetExpired();
    const token = randomBytes(16).toString("hex");
    this.undoable.set(token, { project, ...files, expires: this.now() + (this.options.undoMs ?? UNDO_MS), ...follows });
    return { token, ...asWritten(project, change.text, "archive" in change ? change.archive : undefined) };
  }

  /**
   * Writes back the text before the edit `token` names, of the board and of its archive when the edit wrote
   * it, only while each is still what that edit wrote (else BoardChanged), and reverses the notice of a move
   * (its undo before it was told leaves none), told as a move from the session holding the card after the move
   * to the lock the text puts back. A token past its time, used, or of another project is BoardChanged too: the
   * edit stays, to be put back by hand. A failure after the write is BoardWritten: the undo is done, its token spent.
   */
  undo(projectName: string, body: unknown): Undone {
    const project = boardProject(projectName, "project");
    const token = text(fields(body, "body").token, "token", 64);
    if (!TOKEN.test(token)) throw new InputError("token: expected the 32 hex characters an edit of the board answered with");
    this.forgetExpired();
    const entry = this.undoable.get(token);
    if (entry === undefined || entry.project !== project) throw new BoardChanged(`that edit of the board can no longer be undone (an undo lasts ${Math.round((this.options.undoMs ?? UNDO_MS) / 1000)} s, once): put the board back by hand`);
    const back = (entry.told ?? []).map((t): Told => ({ move: movedBack(t.move, entry.board.before), held: t.move.lock }));
    const [only] = back.length === 1 && entry.file === undefined ? back : [];
    // Kept again before the board is written, never seen as back: the card leaves the board with this undo.
    const relost = entry.lost ?? [];
    const keep = (lost: readonly BoardLoss[], back: BoardBack) => this.store.keepBoardLosses([...lost, ...relost], { project: back.project, ids: new Set([...back.ids].filter((id) => !relost.some((l) => l.id === id))) });
    const put = asWritten(project, entry.board.before, entry.archive?.before);
    let wrote = false;
    try {
      changeBoard(boardsRoot(), project, (parsed, archive) => {
        if (boardSha(boardText(parsed)) !== entry.board.after) throw new BoardChanged("the board changed since that edit, so its undo would take the later change away: put the board back by hand");
        const restored = restoreBoard(entry.board.before, entry.undoes, only === undefined ? {} : { card: only.move.card, from: only.move.from, to: only.move.to });
        if (entry.archive === undefined) return restored;
        if (boardSha(boardText(archive())) !== entry.archive.after) throw new BoardChanged("the archive changed since that edit, so its undo would take the later change away: put the card back by hand");
        return { ...restored, archive: entry.archive.before };
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        lost: keep,
        written: () => {
          wrote = true;
          this.undoable.delete(token); // undone once written, whatever fails after
          eachStep([() => this.tellAll(back), () => this.unbindAll(project, entry.gone ?? [], "return")]);
        },
      });
    } catch (error) {
      if (wrote) throw new BoardWritten(error, put);
      if (error instanceof BoardChanged) this.undoable.delete(token); // it can never apply now; a busy board may be tried again
      throw error;
    }
    return { ...put, board: this.heldToday(put.board) };
  }

  /**
   * The board an edit or its undo wrote, as the desk's state gives it: each lock naming the session that holds it
   * today (deskBoards). Sessions that cannot be listed are reported and the board answered as written: the edit
   * is done, and the next state names the holders.
   */
  private heldToday(board: BoardView): BoardView {
    const problems: string[] = [];
    let holder: (lock: string) => string;
    try {
      holder = lockHolders(this.store.listSessions(problems));
    } catch (error) {
      this.store.errors.report("server", `the sessions could not be listed to name who holds the cards of ${board.project} today, so its board was answered as written`, error);
      return board;
    } finally {
      for (const p of problems) this.store.errors.report("server", p);
    }
    return heldToday(board, holder);
  }

  /**
   * Tells the sessions of a move; a notice it cannot read is reported and replaced. A notice it cannot write
   * fails, saying so, after the board was written: changeBoard raises it once its bookkeeping is done; so does
   * one waiting for its join (NoticesUntold), naming the sessions not told, once the others are.
   */
  private tell(move: DeskMove, held: string | undefined): string[] {
    const problems: string[] = [];
    try {
      return this.store.noteBoardMove(move, held, problems);
    } catch (error) {
      if (error instanceof NoticesUntold) throw error; // the others told; it names who was not
      throw new Error(`the session holding ${JSON.stringify(move.card)} was not told of the move (${reasonOf(error)}); tell it in its terminal`, { cause: error });
    } finally {
      for (const p of problems) this.store.errors.report("server", p);
    }
  }

  /** Tells the sessions of each move or change (`tell`), every one tried; what failed is said once all were. Returns those told. */
  private tellAll(told: readonly Told[]): string[] {
    const sessions: string[] = [];
    eachStep(told.map((t) => () => sessions.push(...this.tell(t.move, t.held))));
    return [...new Set(sessions)];
  }

  /** Takes the notices of each card gone away from its title, or back (`unbind`), every one tried; what failed is said once all were. */
  private unbindAll(project: string, gone: readonly Gone[], way: "leave" | "return"): void {
    eachStep(gone.map((g) => () => this.unbind(project, g, way)));
  }

  /**
   * Answers that a card a hand edit took away (its id in the body) is deleted: its notice ends, never shown again for
   * the same text (Store.settleBoardLoss); the board is not written. BoardChanged when none waits for an answer (put
   * back or answered meanwhile), BoardMissing without a board.
   */
  settle(projectName: string, body: unknown): { settled: string } {
    const project = boardProject(projectName, "project");
    const id = cardIdOf(fields(body, "body").id, "id");
    const loss = lossesShown(this.store, project).find((l) => l.id === id);
    if (loss === undefined) throw new BoardChanged(`#${id} no longer waits for an answer on ${project}'s board: it was put back or answered already`);
    this.store.settleBoardLoss(project, id, loss);
    return { settled: id };
  }

  /**
   * The notices kept under the title of a card this write gave an id (`adopted`) follow it to its id
   * (Store.adoptBoardNotices), before the sessions are told of the edit. One that cannot follow is reported and
   * stays under the title, as all do when the notices cannot be listed: the edit is told all the same.
   */
  private adopt(project: string, adopted: readonly GivenId[]): void {
    if (adopted.length === 0) return;
    const problems: string[] = [];
    try {
      this.store.adoptBoardNotices(project, adopted, problems);
    } catch (error) {
      this.store.errors.report("server", `the notices kept under the titles of the cards of ${project} given an id could not follow them, so they no longer refuse a session's next write to the card nor give it back`, error);
    } finally {
      for (const p of problems) this.store.errors.report("server", p);
    }
  }

  /**
   * Takes the pending notices of a card the desk took off the board away from its title (`leave`), or back to it
   * when the undo puts the card back (`return`). One that cannot move is reported and stays where it was; a
   * failure that leaves the rest unknown fails, saying so, after the board was written, as `tell`'s does.
   */
  private unbind(project: string, gone: Gone, way: "leave" | "return"): void {
    const problems: string[] = [];
    try {
      if (way === "leave") this.store.leaveBoardNotices(project, gone.card, gone.how, gone.key, problems);
      else this.store.returnBoardNotices(project, gone.card, gone.how, gone.key, problems);
    } catch (error) {
      // Leaving, they may still hear the card is on the board; returning, that it is gone.
      const stale = way === "leave" ? "it is on the board" : `it was ${gone.how}`;
      throw new Error(`the sessions told of ${JSON.stringify(noticeTitle(gone.card))} may still be told ${stale} (${reasonOf(error)}); tell them in their terminals`, { cause: error });
    } finally {
      for (const p of problems) this.store.errors.report("server", p);
    }
  }

  private forgetExpired(): void {
    const now = this.now();
    for (const [token, entry] of this.undoable) if (entry.expires <= now) this.undoable.delete(token);
  }

  private get waitMs(): number {
    return this.options.waitMs ?? BOARD_WAIT_MS;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

/**
 * A card moved as the page saw the board (`moveSeen`), given back to the session the desk's earlier moves
 * released it from (Store.boardKeeper); the session holding it before or after is told.
 */
function move(body: unknown, store: Store): BoardEdit {
  const seen = seenMove(body);
  let untold: string | undefined; // the keeper could not be read: the move goes on, giving the card back to nobody
  return {
    change: (parsed, project, read) => {
      untold = undefined; // changeBoard runs this again when the board changed meanwhile: only the last run is written
      const problems: string[] = [];
      let keeper: string | undefined;
      // The keeper is kept by the card's id (Store.boardKeeper): the card as the board has it now.
      const card = noticeCardOf(seenOn(parsed, seen).card);
      const title = noticeTitle(card);
      try {
        keeper = store.boardKeeper(project, card, problems, read.adopted);
      } catch (error) {
        if (!(error instanceof LockBusy)) throw error;
        untold = `the desk's move gave ${JSON.stringify(title)} back to no session, as its board notices could not be read (${reasonOf(error)}); a session the desk released it from earlier must lock it again from its terminal`;
      } finally {
        for (const p of problems) store.errors.report("server", p);
      }
      return moveSeen(parsed, seen, keeper);
    },
    follows: (project, written) => {
      const told = deskMove(project, written);
      return { undoes: `undo the desk's move of ${JSON.stringify(told.card)} to ${told.to}`, told: [{ move: told, held: written.held }], ...(untold === undefined ? {} : { untold }) };
    },
  };
}

/**
 * A card added at the end of To do under the title the developer typed. Any text is judged as a title, whatever
 * its length: one that is no board line (boardLine), or that `addCard` refuses, is TitleRefused, and TitleTaken
 * when a card carries it. No session holds it, so none is told.
 */
function add(body: unknown): BoardEdit {
  const title = boardLine(text(fields(body, "body").title, "title", WRITTEN_LINE_MAX), "title", { Refused: TitleRefused });
  return {
    change: (parsed) => addCard(parsed, { title, column: "Todo" }),
    follows: () => ({ undoes: `undo the desk's add of ${JSON.stringify(title)} to Todo` }),
  };
}

/**
 * A card deleted as the page saw the board (`removeSeen`), refused while a session still running holds it
 * (CardLocked), so none holds it; the pending notices of its earlier moves leave its title, saying it was deleted.
 * The sessions are read under the board's lock, and only for a card that carries a lock: a record that cannot be
 * read then refuses the delete, as its session may be the one holding the card.
 */
function remove(body: unknown, store: Store): BoardEdit {
  const seen = seenCard(fields(body, "body"));
  return {
    change: (parsed) => removeSeen(parsed, seen, runningRules(store, seenName(seen), "delete")),
    follows: (_, written) => {
      const card = writtenCard(written);
      return { undoes: `undo the desk's delete of ${JSON.stringify(noticeTitle(card))} from ${seen.from}`, gone: [goneCard(card, "deleted")] };
    },
  };
}

/**
 * A Done card archived as the page saw the board (`archiveSeen`): its lines go to the board's archive. Refused
 * while a session still running holds it (CardLocked), its sessions read as a delete reads them; its pending
 * notices leave its title as a delete's do, saying it was archived.
 */
function archive(body: unknown, store: Store): BoardEdit {
  const f = fields(body, "body");
  const seen = { ...namedIn(f), from: archivedFrom(f.from, "from") };
  return {
    archives: (parsed, archived) => archiveSeen(parsed, archived, seen, runningRules(store, seenName(seen), "archive")),
    follows: (_, written) => {
      const card = writtenCard(written);
      return { undoes: `undo the desk's archive of ${JSON.stringify(noticeTitle(card))} from ${seen.from}`, gone: [goneCard(card, "archived")] };
    },
  };
}

/** A card the desk takes off the board, with the key its pending notices leave its title for: this edit's own. */
function goneCard(card: NoticeCard, how: CardGone): Gone {
  return { card, how, key: randomBytes(32).toString("hex") };
}

/**
 * An archived card restored to the end of Done as the page saw the archive (`restoreSeen`): by its exact title,
 * its place among the archive's cards and the sha256 of its lines, as the archive may hold several of one title.
 * Nobody holds it, so none is told.
 */
function restore(body: unknown): BoardEdit {
  const f = fields(body, "body");
  const seen = { card: shownTitle(f.card, "card"), at: int(f.at, "at"), sha: sha256(f.sha, "sha") };
  return {
    archives: (parsed, archived) => restoreSeen(parsed, archived, seen),
    follows: () => ({ undoes: `undo the desk's restore of ${JSON.stringify(seen.card)} to ${ARCHIVED_FROM}` }),
  };
}

/** The card an edit wrote, as its operation's facts say it: by its id when it has one (NoticeCard). */
function writtenCard(written: Written): NoticeCard {
  if (written.card === undefined) throw new Error(`the desk wrote "${written.what}" without saying which card: a bug of its operation`);
  return noticeCardOf({ id: written.id, title: written.card });
}

/**
 * An edit of a card in its window as the page saw the board (the card by `seenCard`, its subtask by SeenSubtask):
 * `read` checks the rest of its body, before the board's lock, into its operation, made as the developer (no
 * writer: a card a session holds is changed all the same); the session holding it is told what changed
 * (cardEdited), as of a move, and its undo tells it back.
 */
function cardEdit(body: unknown, read: (f: Fields) => (parsed: ParsedBoard, at: ReturnType<typeof seenOn>) => Change, undoes: (title: string) => string): BoardEdit {
  const f = fields(body, "body");
  const seen = seenCard(f);
  const operation = read(f);
  return {
    change: (parsed) => operation(parsed, seenOn(parsed, seen)),
    follows: (project, written, before) => {
      const move = cardEdited(project, before, written);
      return { undoes: undoes(move.card), told: [{ move, held: written.held }] };
    },
  };
}

/**
 * A card renamed in its window from the title the page drew (`was`), refused (BoardChanged) once the card has
 * another, so a page drawn before a session's rename never writes over it: refused (TitleRefused) as an
 * added card's title is, and TitleTaken when another card has it.
 */
function rename(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    const typed = text(f.title, "title", WRITTEN_LINE_MAX);
    const was = shownTitle(f.was, "was");
    const title = boardLine(typed, "title", { Refused: TitleRefused, was });
    return (parsed, at) => {
      if (at.card.title !== was) throw new BoardChanged(`the card titled ${quoted(was)} on the page is titled ${quoted(at.card.title)} now: the board changed; look at it again`);
      return editCard(parsed, at, { title });
    };
  }, (title) => `undo the desk's rename of ${JSON.stringify(title)}`);
}

/**
 * What a card in Waiting waits for, set in its window from what the page drew (`was`, none when absent),
 * refused (BoardChanged) once the card waits for something else, so it never writes over a session's change.
 */
function waits(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    // Typed, judged by editCard as a board line (LineRefused); `was` only compared: a hand-written line of any length.
    const why = text(f.waits, "waits", WRITTEN_LINE_MAX);
    const was = optional(f.was, "was", (v, w) => text(v, w, WRITTEN_LINE_MAX));
    return (parsed, at) => {
      const said = (line: string | undefined, none: string) => (line === undefined ? none : quoted(line));
      if (at.card.waits !== was) throw new BoardChanged(`what ${quoted(at.card.title)} waits for is ${said(at.card.waits, "not written")} now, where the page showed ${said(was, "none")}: the board changed; look at it again`);
      return editCard(parsed, at, { waits: why });
    };
  }, (title) => `undo the desk's change of what ${JSON.stringify(title)} waits for`);
}

/** A subtask ticked (`done`) or unticked in the card's window. */
function tick(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    const subtask = seenSubtask(f.subtask, "subtask");
    const done = bool(f.done, "done");
    return (parsed, at) => tickSubtask(parsed, at, subtask, done);
  }, (title) => `undo the desk's tick on ${JSON.stringify(title)}`);
}

/** A subtask added at the end of the card's subtasks, open. */
function addTo(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    const value = text(f.text, "text", WRITTEN_LINE_MAX); // judged by addSubtask as a board line (LineRefused)
    return (parsed, at) => addSubtask(parsed, at, value);
  }, (title) => `undo the desk's subtask added to ${JSON.stringify(title)}`);
}

/** A subtask's text changed in the card's window. */
function reword(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    const subtask = seenSubtask(f.subtask, "subtask");
    const value = text(f.text, "text", WRITTEN_LINE_MAX); // judged by changeSubtask as a board line (LineRefused)
    return (parsed, at) => changeSubtask(parsed, at, subtask, value);
  }, (title) => `undo the desk's change of a subtask of ${JSON.stringify(title)}`);
}

/** A subtask removed in the card's window. */
function unlist(body: unknown): BoardEdit {
  return cardEdit(body, (f) => {
    const subtask = seenSubtask(f.subtask, "subtask");
    return (parsed, at) => removeSubtask(parsed, at, subtask);
  }, (title) => `undo the desk's removal of a subtask of ${JSON.stringify(title)}`);
}

/** A subtask as the page saw it, every field checked: its place among the card's subtasks and its exact text. */
function seenSubtask(value: unknown, where: string): SeenSubtask {
  const f = fields(value, where);
  return { at: int(f.at, `${where}.at`), text: text(f.text, `${where}.text`, WRITTEN_LINE_MAX) }; // only compared: a hand-written subtask of any length
}

/**
 * A change of a card in its window, as its notices see it: the card by its id in the board before and as
 * written, what changed on it (cardChanges), where it is and who holds it.
 */
function cardEdited(project: string, before: ParsedBoard, written: Written): DeskMove {
  const id = written.id;
  if (id === undefined) throw new Error(`the desk's "${written.what}" did not say its card's id, so the session holding it cannot be told: a bug of its operation`);
  const was = cardsWithId(before, id)[0];
  const now = cardsWithId(parseBoard(written.text, BOARD_FILE), id)[0];
  if (was === undefined || now === undefined) throw new Error(`the desk's "${written.what}" did not keep its card's id ${JSON.stringify(id)}, so the session holding it cannot be told: a bug of its operation`);
  return deskChange(project, was, now);
}

/** A card as it was (`was`) and as written (`now`), as its notices see the change: where it went, who holds it, what changed on it. */
function deskChange(project: string, was: ParsedBoard["cards"][number], now: ParsedBoard["cards"][number]): DeskMove {
  const edits = cardChanges(was.card, now.card);
  return { project, card: now.card.title, ...(now.card.id === undefined ? {} : { id: now.card.id }), from: was.column, to: now.column, lock: now.card.lock, ...(now.card.waits === undefined ? {} : { waits: now.card.waits }), ...(edits.length === 0 ? {} : { edits }) };
}

/**
 * The whole text of the board the developer saves from «Edit file» after its review: refused (BoardChanged) unless
 * board.md is still the text the editor read (`sha`), so a session's change meanwhile is never overwritten; every
 * question the review asks answered by `choices` (fileText), and no card a session still running holds deleted
 * (CardLocked), as the desk's delete refuses it. Each session holding a card it moved, changed, locked or unlocked is
 * told, as of a change in the card's window; the notices of a card deleted leave it; a card a hand edit took away
 * that it brings back ends its loss, which its undo keeps again. Its undo puts the whole file back. What it refuses,
 * writes and tells is read from the one comparison the review shows (FileSave), never from the text again.
 */
function saveFile(body: unknown, store: Store): BoardEdit {
  const f = fields(body, "body");
  const sha = sha256(f.sha, "sha");
  const after = parseEdited(boardTextIn(f.text, "text"));
  const choices = fileChoices(f.choices, "choices");
  let saved: { save: FileSave; lost: BoardLoss[] } | undefined;
  return {
    change: (_parsed, project, was, archive) => {
      saved = undefined; // changeBoard runs this again when the board changed meanwhile: only the last run is written
      if (boardSha(was.text) !== sha) throw new BoardChanged(`${BOARD_FILE} changed since you opened it, so nothing was saved: your text stays in the editor; open the file again and redo your change on it`);
      const save = fileText(parseBoard(was.text, BOARD_FILE), after, { given: was.given, archived: idsOf(archive()) }, choices, was.give);
      for (const at of save.gone) refuseLive(at, runningRules(store, JSON.stringify(at.card.title), "delete"));
      if (save.text === was.text) return { changed: false, why: `nothing to save: the text is ${BOARD_FILE} as you opened it` };
      saved = { save, lost: save.back.length === 0 ? [] : lossesShown(store, project).filter((l) => save.back.includes(l.id)) };
      return { changed: true, text: save.text, what: `save ${BOARD_FILE}'s text from the desk` };
    },
    follows: (project, written) => {
      if (saved === undefined) throw new Error(`the desk saved ${BOARD_FILE}'s text without what it read: a bug of saveFile`);
      const { save, lost } = saved;
      const cards = parseBoard(written.text, BOARD_FILE).cards;
      if (cards.length !== save.cards) throw new Error(`the desk saved ${save.cards} cards of ${BOARD_FILE}'s text but wrote ${cards.length}: a bug of saveFile`);
      const told = save.pairs.flatMap(({ was, at }): Told[] => {
        const now = cards[at];
        if (now === undefined) throw new Error(`the desk saved no card at place ${at} of ${BOARD_FILE}'s text: a bug of saveFile`);
        const same = was.column === now.column && was.card.lock === now.card.lock && cardChanges(was.card, now.card).length === 0;
        return same ? [] : [{ move: deskChange(project, was, now), held: was.card.lock }];
      });
      return { undoes: `undo the desk's save of ${BOARD_FILE}'s text`, told, gone: save.gone.map((at) => goneCard(noticeCardOf(at.card), "deleted")), file: true, ...(lost.length === 0 ? {} : { lost }) };
    },
  };
}

/**
 * A card a hand edit took away put back as the developer asks on its notice: its lines as the desk last wrote them, at
 * the end of the column it was in (putBack), the loss as the desk shows it read under the board's lock; refused
 * (BoardChanged) once none waits for an answer, so a second put back never makes a twin. The write ends its loss; its
 * undo keeps it again.
 */
function putBackLost(body: unknown, store: Store): BoardEdit {
  const id = cardIdOf(fields(body, "body").id, "id");
  let loss: BoardLoss | undefined;
  return {
    change: (parsed, project) => {
      loss = lossesShown(store, project).find((l) => l.id === id);
      if (loss === undefined) throw new BoardChanged(`#${id} no longer waits for an answer on ${project}'s board: it was put back or answered already`);
      return putBack(parsed, loss);
    },
    follows: () => {
      if (loss === undefined) throw new Error(`the desk put #${id} back without its loss: a bug of putBackLost`);
      return { undoes: `undo the desk's put back of #${id} ${JSON.stringify(loss.title)}`, lost: [loss] };
    },
  };
}

/** The losses of `project`'s cards the desk shows (projectLosses), what the store could not read of them reported. */
function lossesShown(store: Store, project: string): BoardLoss[] {
  const problems: string[] = [];
  try {
    return projectLosses(project, store.boardLosses(problems));
  } finally {
    for (const p of problems) store.errors.report("server", p);
  }
}

/**
 * The lock rules an edit that takes `card` off the board (`verb`: "delete") reads, only when the card carries a
 * lock: sessions that cannot be read refuse it, as one of them may be the one holding the card. `card`: how
 * the refusal names it (`seenName`).
 */
function runningRules(store: Store, card: string, verb: string): () => LockRules {
  return () => {
    try {
      return lockRules(store.listSessions());
    } catch (error) {
      throw new Error(`the sessions could not be read to check that none still running holds ${card}, so it was not ${verb}d (${reasonOf(error)}); see the desk's errors, then ${verb} it again`, { cause: error });
    }
  };
}

/** Both files' texts before an edit and sha256 after it, for its undo; an edit of the board alone keeps no archive. */
function keptFiles(before: { board: string; archive?: string }, done: Written | ArchiveChange): KeptFiles {
  const board = { before: before.board, after: boardSha(done.text) };
  if (!("archive" in done)) return { board };
  if (before.archive === undefined) throw new Error(`the desk's "${done.what}" wrote ${ARCHIVE_FILE} without its text before, so it has no undo: a bug of BoardMoves.edit`);
  return { board, archive: { before: before.archive, after: boardSha(done.archive) } };
}

/** The board as written, as an edit or its undo answers it, with how many cards its archive holds when that was written too. */
function asWritten(project: string, board: string, archive: string | undefined): Undone {
  return { board: boardView(project, true, parseBoard(board, BOARD_FILE).board), ...(archive === undefined ? {} : { archived: parseBoard(archive, ARCHIVE_FILE).cards.length }) };
}

const column = oneOf(BOARD_COLUMNS);
const archivedFrom = oneOf([ARCHIVED_FROM]);
/** A card's title in a body, exact as the page shows it: only compared, so a title written by hand of any length. */
const shownTitle = (value: unknown, where: string): string => nonEmpty(value, where, WRITTEN_LINE_MAX);

/** How a body names a card: by its id (`id`) or by its exact title (`card`), one of the two. */
function namedIn(f: Fields, id = "id", title = "card"): { id: string } | { card: string } {
  if (f[id] !== undefined && f[title] !== undefined) throw new InputError(`body: name the card by ${id} or by ${title}, not both`);
  return f[id] !== undefined ? { id: cardIdOf(f[id], id) } : { card: shownTitle(f[title], title) };
}

/** The card a body names as the page saw it, both fields checked: its id or exact title (`seenName_`) and the column it was in. */
function seenCard(f: Fields): SeenCard {
  return { ...namedIn(f), from: column(f.from, "from") };
}

/** The move's body, every field checked: the card and the one it goes before by id or exact title, column names as the page shows them. */
function seenMove(body: unknown): SeenMove {
  const f = fields(body, "body");
  const before = f.before === undefined && f.beforeId === undefined ? undefined : namedIn(f, "beforeId", "before");
  const waits = optional(f.waits, "waits", (v, w) => text(v, w, WRITTEN_LINE_MAX));
  return { ...seenCard(f), to: column(f.to, "to"), ...(before === undefined ? {} : "id" in before ? { beforeId: before.id } : { before: before.card }), ...(waits === undefined ? {} : { waits }) };
}

/** A written move as its notices see it. */
function deskMove(project: string, change: Written): DeskMove {
  if (change.card === undefined || change.from === undefined || change.to === undefined) throw new Error(`a desk move wrote "${change.what}" without saying which card it moved where: a bug of moveSeen`);
  return { project, card: change.card, ...(change.id === undefined ? {} : { id: change.id }), from: change.from, to: change.to, lock: change.lock, ...(change.waits === undefined ? {} : { waits: change.waits }) };
}

/**
 * The undo of a move or a change as its notices see it: back where it came from, each change taken back, latest
 * first, with the title, the lock and, in Waiting, the waits line the text put back (`before`) gives the card
 * (found by its id, else its title).
 */
function movedBack(move: DeskMove, before: string): DeskMove {
  const parsed = parseBoard(before, BOARD_FILE);
  const restored = (move.id === undefined ? parsed.cards.find((c) => c.card.title === move.card) : cardsWithId(parsed, move.id)[0])?.card;
  const back: DeskMove = { ...move, card: restored?.title ?? move.card, from: move.to, to: move.from, lock: restored?.lock };
  if (back.to === "Waiting" && restored?.waits !== undefined) back.waits = restored.waits;
  else delete back.waits;
  if (move.edits !== undefined) back.edits = [...move.edits].reverse().map(inverseChange);
  return back;
}

/**
 * Removes the item of `project`'s note the page showed (`body`: its section, text and time), at the developer's
 * action: the one write the desk makes beside a board that is no edit of board.md (removeProjectNoteItem, under
 * the board's lock). Refused when the item is no longer there.
 */
export function removeProjectNoteLine(project: string, body: unknown): Note {
  const f = fields(body, "body");
  const section = oneOf(PROJECT_NOTE.map((n) => n.key))(f.section, "section");
  return removeProjectNoteItem(boardsRoot(), boardProject(project, "project"), section, { text: text(f.text, "text", NOTE_ITEM_MAX), at: isoTime(f.at, "at") });
}
