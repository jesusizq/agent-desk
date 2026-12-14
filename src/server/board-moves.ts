// The developer's moves of cards on the desk, and their undo: the one place the server writes a board,
// only through the board writer (changeBoard), never making a root, folder or board, and running no process.
import { randomBytes } from "node:crypto";
import { fields, InputError, oneOf, optional, text } from "../core/check.ts";
import { BOARD_COLUMNS, type BoardView } from "../core/protocol.ts";
import { BoardChanged, boardText, boardView, type Change, heldToday, moveSeen, parseBoard, restoreBoard, type SeenMove } from "../board/board.ts";
import { lockHolders } from "../core/continued.ts";
import { BOARD_FILE, boardProject, boardSha, boardsRoot, changeBoard } from "../board/file.ts";
import type { DeskMove } from "../board/notice.ts";
import { reasonOf } from "../store/error-log.ts";
import type { Store } from "../store/store.ts";

/** How long a move can be undone: the page's "Undo" lasts as long, then the move stays. */
export const UNDO_MS = 30_000;
/** How long a busy board is waited for before the page is told to try again (503): the lock's wait blocks the server. */
export const BOARD_WAIT_MS = 250;

const TOKEN = /^[0-9a-f]{32}$/;
const TITLE_MAX = 4096;

/** A move the desk can still undo: the board's text before it and the sha256 of the text it wrote. */
type Undoable = { project: string; before: string; after: string; move: DeskMove; expires: number };

/** What a move answers the page: the token its undo takes, and the board as written. */
export type Moved = { token: string; board: BoardView };

/**
 * A move written whose follow-up failed (its sessions not told, its history line not written): it stands, and
 * `moved` carries its undo as a move's answer does, registered before anything that may fail after the write.
 */
export class MoveWritten extends Error {
  override name = "MoveWritten";
  readonly moved: Moved;
  constructor(cause: unknown, moved: Moved) {
    super(reasonOf(cause), { cause });
    this.moved = moved;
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
   * Moves a card as the page saw the board (`moveSeen`), as the desk, giving it back to the session the
   * desk's earlier moves released it from (Store.boardKeeper), and tells the sessions it concerns
   * (Store.noteBoardMove), all under the board's lock. Refusals are typed: UnknownName (no such card),
   * AmbiguousName (two cards of that title: one is renamed in the file), BoardChanged (the page redraws),
   * BoardMissing (no board or root), LockBusy (busy); a failure after the write is MoveWritten, with the undo.
   */
  move(projectName: string, body: unknown): Moved {
    const project = boardProject(projectName, "project");
    const seen = seenMove(body);
    let before = "";
    let moved: Moved | undefined;
    try {
      const { change } = changeBoard(boardsRoot(), project, (parsed) => {
        before = boardText(parsed);
        const problems: string[] = [];
        const keeper = this.store.boardKeeper(project, seen.card, problems);
        for (const p of problems) this.store.errors.report("server", p);
        return moveSeen(parsed, seen, keeper);
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        written: (done) => {
          moved = this.remember(project, before, done);
          this.tell(deskMove(project, done), done.held);
        },
      });
      if (!change.changed) throw new InputError(change.why);
      if (moved === undefined) throw new Error(`the desk's move "${change.what}" was written without its undo: a bug of changeBoard's written`);
      return { ...moved, board: this.heldToday(moved.board) };
    } catch (error) {
      if (moved === undefined) throw error;
      throw new MoveWritten(error, moved);
    }
  }

  /** Registers the undo of a move just written, before anything that may fail after it. */
  private remember(project: string, before: string, change: Change & { changed: true }): Moved {
    this.forgetExpired();
    const token = randomBytes(16).toString("hex");
    this.undoable.set(token, { project, before, after: boardSha(change.text), move: deskMove(project, change), expires: this.now() + (this.options.undoMs ?? UNDO_MS) });
    return { token, board: boardView(project, true, parseBoard(change.text, BOARD_FILE).board) };
  }

  /**
   * Writes back the text before the move `token` names, only while board.md is still what that move wrote
   * (else BoardChanged), and reverses its notice (an undo of a move not yet told leaves none), told as a move
   * from the session holding the card after the move to the lock the text puts back. A token past its time,
   * used, or of another project is BoardChanged too: the move stays, to be moved back by hand.
   */
  undo(projectName: string, body: unknown): { board: BoardView } {
    const project = boardProject(projectName, "project");
    const token = text(fields(body, "body").token, "token", 64);
    if (!TOKEN.test(token)) throw new InputError("token: expected the 32 hex characters a move answered with");
    this.forgetExpired();
    const entry = this.undoable.get(token);
    if (entry === undefined || entry.project !== project) throw new BoardChanged(`that move can no longer be undone (an undo lasts ${Math.round((this.options.undoMs ?? UNDO_MS) / 1000)} s, once): move the card back`);
    const restored = parseBoard(entry.before, BOARD_FILE).cards.find((c) => c.card.title === entry.move.card)?.card;
    const back: DeskMove = { ...entry.move, from: entry.move.to, to: entry.move.from, lock: restored?.lock };
    if (back.to === "Waiting" && restored?.waits !== undefined) back.waits = restored.waits;
    else delete back.waits;
    try {
      changeBoard(boardsRoot(), project, (parsed) => {
        if (boardSha(boardText(parsed)) !== entry.after) throw new BoardChanged("the board changed since that move: move it back");
        return restoreBoard(entry.before, `undo the desk's move of ${JSON.stringify(entry.move.card)} to ${entry.move.to}`, { card: entry.move.card, from: back.from, to: back.to });
      }, {
        create: false,
        waitMs: this.waitMs,
        by: { desk: true },
        written: () => {
          this.undoable.delete(token); // undone once written, whatever fails after
          this.tell(back, entry.move.lock);
        },
      });
    } catch (error) {
      if (error instanceof BoardChanged) this.undoable.delete(token); // it can never apply now; a busy board may be tried again
      throw error;
    }
    return { board: this.heldToday(boardView(project, true, parseBoard(entry.before, BOARD_FILE).board)) };
  }

  /**
   * The board a move or its undo wrote, as the desk's state gives it: each lock naming the session that holds it
   * today (deskBoards). Sessions that cannot be listed are reported and the board answered as written: the move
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

/** The move's body, every field checked: exact titles and column names as the page shows them. */
function seenMove(body: unknown): SeenMove {
  const f = fields(body, "body");
  const column = oneOf(BOARD_COLUMNS);
  const title = (v: unknown, w: string) => {
    const t = text(v, w, TITLE_MAX);
    if (t.trim() === "") throw new InputError(`${w}: must not be empty`);
    return t;
  };
  const before = optional(f.before, "before", title);
  const waits = optional(f.waits, "waits", (v, w) => text(v, w, TITLE_MAX));
  return { card: title(f.card, "card"), from: column(f.from, "from"), to: column(f.to, "to"), ...(before === undefined ? {} : { before }), ...(waits === undefined ? {} : { waits }) };
}

/** A written move as its notices see it. */
function deskMove(project: string, change: Change & { changed: true }): DeskMove {
  if (change.card === undefined || change.from === undefined || change.to === undefined) throw new Error(`a desk move wrote "${change.what}" without saying which card it moved where: a bug of moveSeen`);
  return { project, card: change.card, from: change.from, to: change.to, lock: change.lock, ...(change.waits === undefined ? {} : { waits: change.waits }) };
}
