// The developer's edits of a board on the desk, each of a kind of BOARD_EDITS, and their undo: the one place the
// server writes a board, only through the board writer (changeBoard), never making a root, folder or board, and running no process.
import { randomBytes } from "node:crypto";
import { type Fields, fields, InputError, nonEmpty, oneOf, optional, text } from "../core/check.ts";
import { BOARD_COLUMNS, type BoardView } from "../core/protocol.ts";
import { addCard, BoardChanged, boardLine, boardText, boardView, type Change, heldToday, moveSeen, type ParsedBoard, parseBoard, removeSeen, restoreBoard, type SeenCard, type SeenMove, TitleRefused } from "../board/board.ts";
import { lockHolders } from "../core/continued.ts";
import { lockRules } from "../core/proc.ts";
import { BOARD_FILE, boardProject, boardSha, boardsRoot, changeBoard } from "../board/file.ts";
import type { DeskMove } from "../board/notice.ts";
import { reasonOf } from "../store/error-log.ts";
import type { Store } from "../store/store.ts";

/** How long an edit can be undone: the page's "Undo" lasts as long, then the edit stays. */
export const UNDO_MS = 30_000;
/** How long a busy board is waited for before the page is told to try again (503): the lock's wait blocks the server. */
export const BOARD_WAIT_MS = 250;

const TOKEN = /^[0-9a-f]{32}$/;
const TITLE_MAX = 4096;

type Written = Change & { changed: true };

/**
 * What follows an edit written: `undoes`, its undo as the board's history says it; `move`, what the sessions it
 * concerns are told of it (Store.noteBoardMove) and its undo tells them back, absent when it concerns none.
 */
type Follows = { undoes: string; move?: DeskMove };

/**
 * An edit as its body asks it. `change`: its operation on the board, run under the board's lock, refused
 * (BoardChanged) when the board is not as the page saw it; `follows`: what follows the change it wrote. It
 * only describes: it runs before the undo is kept, so anything that could fail there would lose the Undo.
 */
type BoardEdit = {
  change: (parsed: ParsedBoard, project: string) => Change;
  follows: (project: string, written: Written) => Follows;
};

/**
 * The kinds of edit, each under the name its route ends with (POST /api/boards/<project>/<kind>): it reads its
 * body, every field checked, into the edit it asks, with the store when its operation reads it. "undo" is the
 * route of every kind's undo, so never a kind.
 */
export const BOARD_EDITS = { move, add, delete: remove } as const satisfies Record<string, (body: unknown, store: Store) => BoardEdit> & { undo?: never };
export type BoardEditKind = keyof typeof BOARD_EDITS;
/** Whether `kind`, the end of a route, names a kind of edit: its own key only, never one every object has. */
export const isBoardEdit = (kind: string): kind is BoardEditKind => Object.hasOwn(BOARD_EDITS, kind);

/** An edit the desk can still undo: the board's text before it, the sha256 of the text it wrote, and what follows it. */
type Undoable = { project: string; before: string; after: string; expires: number } & Follows;

/** What an edit answers the page: the token its undo takes, and the board as written. */
export type Edited = { token: string; board: BoardView };

/**
 * An edit written whose follow-up failed (its sessions not told, its history line not written): it stands, and
 * `edited` carries its undo as an edit's answer does, registered before anything that may fail after the write.
 */
export class EditWritten extends Error {
  override name = "EditWritten";
  readonly edited: Edited;
  constructor(cause: unknown, edited: Edited) {
    super(reasonOf(cause), { cause });
    this.edited = edited;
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
   * none, or, TitleTaken, that the board has), CardLocked (a card deleted that a running session holds),
   * BoardMissing (no board or root), LockBusy (busy); a failure after the write is EditWritten, with the undo.
   */
  edit(kind: BoardEditKind, projectName: string, body: unknown): Edited {
    const project = boardProject(projectName, "project");
    const edit = BOARD_EDITS[kind](body, this.store);
    let before = "";
    let edited: Edited | undefined;
    try {
      const { change } = changeBoard(boardsRoot(), project, (parsed) => {
        before = boardText(parsed);
        return edit.change(parsed, project);
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        written: (done) => {
          const follows = edit.follows(project, done);
          edited = this.remember(project, before, done, follows);
          if (follows.move !== undefined) this.tell(follows.move, done.held);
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
  private remember(project: string, before: string, change: Written, follows: Follows): Edited {
    this.forgetExpired();
    const token = randomBytes(16).toString("hex");
    this.undoable.set(token, { project, before, after: boardSha(change.text), expires: this.now() + (this.options.undoMs ?? UNDO_MS), ...follows });
    return { token, board: boardView(project, true, parseBoard(change.text, BOARD_FILE).board) };
  }

  /**
   * Writes back the text before the edit `token` names, only while board.md is still what that edit wrote
   * (else BoardChanged), and reverses the notice of a move (its undo before it was told leaves none), told as a
   * move from the session holding the card after the move to the lock the text puts back. A token past its time,
   * used, or of another project is BoardChanged too: the edit stays, to be put back by hand.
   */
  undo(projectName: string, body: unknown): { board: BoardView } {
    const project = boardProject(projectName, "project");
    const token = text(fields(body, "body").token, "token", 64);
    if (!TOKEN.test(token)) throw new InputError("token: expected the 32 hex characters an edit of the board answered with");
    this.forgetExpired();
    const entry = this.undoable.get(token);
    if (entry === undefined || entry.project !== project) throw new BoardChanged(`that edit of the board can no longer be undone (an undo lasts ${Math.round((this.options.undoMs ?? UNDO_MS) / 1000)} s, once): put the board back by hand`);
    const back = entry.move === undefined ? undefined : { move: movedBack(entry.move, entry.before), held: entry.move.lock };
    try {
      changeBoard(boardsRoot(), project, (parsed) => {
        if (boardSha(boardText(parsed)) !== entry.after) throw new BoardChanged("the board changed since that edit, so its undo would take the later change away: put the board back by hand");
        return restoreBoard(entry.before, entry.undoes, back === undefined ? {} : { card: back.move.card, from: back.move.from, to: back.move.to });
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        written: () => {
          this.undoable.delete(token); // undone once written, whatever fails after
          if (back !== undefined) this.tell(back.move, back.held);
        },
      });
    } catch (error) {
      if (error instanceof BoardChanged) this.undoable.delete(token); // it can never apply now; a busy board may be tried again
      throw error;
    }
    return { board: this.heldToday(boardView(project, true, parseBoard(entry.before, BOARD_FILE).board)) };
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
   * fails, saying so, after the board was written: changeBoard raises it once its bookkeeping is done.
   */
  private tell(move: DeskMove, held: string | undefined): void {
    const problems: string[] = [];
    try {
      this.store.noteBoardMove(move, held, problems);
    } catch (error) {
      throw new Error(`the session holding ${JSON.stringify(move.card)} was not told of the move (${reasonOf(error)}); tell it in its terminal`, { cause: error });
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
  return {
    change: (parsed, project) => {
      const problems: string[] = [];
      const keeper = store.boardKeeper(project, seen.card, problems);
      for (const p of problems) store.errors.report("server", p);
      return moveSeen(parsed, seen, keeper);
    },
    follows: (project, written) => {
      const told = deskMove(project, written);
      return { undoes: `undo the desk's move of ${JSON.stringify(told.card)} to ${told.to}`, move: told };
    },
  };
}

/**
 * A card added at the end of To do under the title the developer typed. Any text is judged as a title, whatever
 * its length: one that is no board line (boardLine), or that `addCard` refuses, is TitleRefused, and TitleTaken
 * when a card carries it. No session holds it, so none is told.
 */
function add(body: unknown): BoardEdit {
  const title = boardLine(text(fields(body, "body").title, "title", Infinity), "title", TitleRefused);
  return {
    change: (parsed) => addCard(parsed, { title, column: "Todo" }),
    follows: () => ({ undoes: `undo the desk's add of ${JSON.stringify(title)} to Todo` }),
  };
}

/**
 * A card deleted as the page saw the board (`removeSeen`), refused while a session still running holds it
 * (CardLocked), so none is told. The sessions are read under the board's lock, and only for a card that carries
 * a lock: a record that cannot be read then refuses the delete, as its session may be the one holding the card.
 */
function remove(body: unknown, store: Store): BoardEdit {
  const seen = seenCard(fields(body, "body"));
  const rules = () => {
    try {
      return lockRules(store.listSessions());
    } catch (error) {
      throw new Error(`the sessions could not be read to check that none still running holds ${JSON.stringify(seen.card)}, so it was not deleted (${reasonOf(error)}); see the desk's errors, then delete it again`, { cause: error });
    }
  };
  return {
    change: (parsed) => removeSeen(parsed, seen, rules),
    follows: () => ({ undoes: `undo the desk's delete of ${JSON.stringify(seen.card)} from ${seen.from}` }),
  };
}

const column = oneOf(BOARD_COLUMNS);
/** A card's title in a body, exact as the page shows it. */
const shownTitle = (value: unknown, where: string): string => nonEmpty(value, where, TITLE_MAX);

/** The card a body names as the page saw it, both fields checked: its exact title and the column it was in. */
function seenCard(f: Fields): SeenCard {
  return { card: shownTitle(f.card, "card"), from: column(f.from, "from") };
}

/** The move's body, every field checked: exact titles and column names as the page shows them. */
function seenMove(body: unknown): SeenMove {
  const f = fields(body, "body");
  const before = optional(f.before, "before", shownTitle);
  const waits = optional(f.waits, "waits", (v, w) => text(v, w, TITLE_MAX));
  return { ...seenCard(f), to: column(f.to, "to"), ...(before === undefined ? {} : { before }), ...(waits === undefined ? {} : { waits }) };
}

/** A written move as its notices see it. */
function deskMove(project: string, change: Written): DeskMove {
  if (change.card === undefined || change.from === undefined || change.to === undefined) throw new Error(`a desk move wrote "${change.what}" without saying which card it moved where: a bug of moveSeen`);
  return { project, card: change.card, from: change.from, to: change.to, lock: change.lock, ...(change.waits === undefined ? {} : { waits: change.waits }) };
}

/** The undo of a move as its notices see it: back where it came from, with the lock and, in Waiting, the waits line the text put back (`before`) gives the card. */
function movedBack(move: DeskMove, before: string): DeskMove {
  const restored = parseBoard(before, BOARD_FILE).cards.find((c) => c.card.title === move.card)?.card;
  const back: DeskMove = { ...move, from: move.to, to: move.from, lock: restored?.lock };
  if (back.to === "Waiting" && restored?.waits !== undefined) back.waits = restored.waits;
  else delete back.waits;
  return back;
}
