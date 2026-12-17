// What the desk's store keeps of a board write by a session or the CLI, and the one write a session's start
// makes: the card the developer continued in it («Continue in a new session») passes to it from its holder, told.
import * as path from "node:path";
import { NOTICES_HOOK_WAIT_MS, NoticesUntold, type Store } from "../store/store.ts";
import { compact } from "../core/check.ts";
import { reasonOf } from "../store/error-log.ts";
import { LOCK_WAIT_MS, msLeft } from "../store/fsx.ts";
import { type CardAt, type Change, cardsWithId, type GivenId, lockCard, type LockRules, parseBoard } from "./board.ts";
import { BOARD_FILE, boardFile, changeBoard } from "./file.ts";
import { markPassed } from "./card-folder.ts";
import { noticeCardOf, quoted } from "./notice.ts";

/**
 * What the desk's store keeps of a write, under the board's lock as the desk writes its notices: the notices
 * kept under the title of a card the write gave an id (`adopted`) follow it to its id (Store.adoptBoardNotices);
 * a rename moves the sessions' notices of the card to its new title (Store.renameBoardNotices); a card left
 * locked by a session is given back by the desk's later moves to no other session (Store.noteBoardLock).
 * Failures are said in `problems`; `by`, when (ms since the epoch) all of them stop waiting for the notices' lock,
 * each given what is left (the store's own wait each when absent).
 */
export function noteWrite(store: Store, project: string, change: Change & { changed: true }, adopted: readonly GivenId[], holder: LockRules["holder"], problems: string[], by?: number): void {
  const wait = () => (by === undefined ? undefined : msLeft(by));
  store.adoptBoardNotices(project, adopted, problems, wait());
  if (change.card !== undefined) {
    const card = noticeCardOf({ id: change.id, title: change.card });
    if (change.was !== undefined) store.renameBoardNotices(project, change.was, card, problems, wait());
    const parsed = parseBoard(change.text, BOARD_FILE);
    const lock = (change.id === undefined ? parsed.cards.find((c) => c.card.title === change.card) : cardsWithId(parsed, change.id)[0])?.card.lock;
    if (lock !== undefined) store.noteBoardLock(project, card, holder(lock), problems, wait());
  }
}

/**
 * Passes card `card` of `project`'s board to session `to` from session `from` (the holder its lock names
 * today, `rules`), under the board's lock: only while `from` holds it, so a card released, moved on or taken
 * by a third session since the developer chose stays as it is, `why` saying so. Written as the session `to`;
 * `from` gets a notice of the pass (BoardNotice.passed), so it stops working on the card at its next prompt.
 * Made in a session's start, so the notices' lock is waited for no longer than a hook does (NOTICES_HOOK_WAIT_MS),
 * in all: one deadline for every notice the pass writes, started once the board is written under its lock, so the
 * board's own wait spends none of it; that wait is shortened by as much, the pass's waits LOCK_WAIT_MS in all. The pass is marked in the card's facts before any of
 * them (markPass), so a hook cut short in that wait leaves it marked.
 */
export function passCard(store: Store, root: string, project: string, card: string, { from, to }: { from: string; to: string }, rules: LockRules, problems: string[]): Change {
  let passing: CardAt | undefined;
  return changeBoard(
    root,
    project,
    (parsed) => {
      const at = cardsWithId(parsed, card)[0];
      if (at === undefined) return { changed: false, why: `card #${card} is no longer on the board of ${project}` };
      const holder = at.card.lock === undefined ? undefined : rules.holder(at.card.lock);
      if (holder === to) return { changed: false, why: `card #${card} ${quoted(at.card.title)} is this session's already` };
      if (holder !== from) return { changed: false, why: `card #${card} ${quoted(at.card.title)} is held by ${holder === undefined ? "no session" : `session ${holder}`} now, not by session ${from}` };
      passing = at;
      return lockCard(parsed, at, to, { force: true, rules });
    },
    {
      create: false,
      waitMs: LOCK_WAIT_MS - NOTICES_HOOK_WAIT_MS,
      by: { session: to },
      written: (done, adopted) => {
        const by = Date.now() + NOTICES_HOOK_WAIT_MS;
        if (passing !== undefined) markPass(root, project, passing, { from, to }, problems);
        noteWrite(store, project, done, adopted, rules.holder, problems, by);
        if (passing !== undefined) tellPassed(store, project, passing, { from, to }, problems, by);
      },
      lost: (lost, back) => store.keepBoardLosses(lost, back),
    },
  ).change;
}

/** The spell the card's holder ends by the pass, marked so its turn's end does not ask it to add a card for the work (Holder.passed); not marked, said in `problems`. */
function markPass(root: string, project: string, { card }: CardAt, { from, to }: { from: string; to: string }, problems: string[]): void {
  if (card.id === undefined || card.lock === undefined) return;
  try {
    markPassed(path.dirname(boardFile(root, project)), card.id, card.lock, to, new Date().toISOString());
  } catch (error) {
    problems.push(`card #${card.id} passed to session ${to}, but the pass was not recorded in its facts, so session ${from}'s turn end may ask it to put its work on a card: ${reasonOf(error)}`);
  }
}

/**
 * The notice of a pass (passCard) for the session the card left, under the board's lock, waiting for the notices'
 * lock no longer than the pass's deadline `by` (a session's start makes the pass); the sessions not told are said in
 * `problems`: `from`, not told of the pass, and any other with a notice of the card pending, not told of the desk's move.
 */
function tellPassed(store: Store, project: string, { card, column }: CardAt, { from, to }: { from: string; to: string }, problems: string[], by: number): void {
  try {
    store.noteBoardMove(compact({ project, card: card.title, id: card.id, from: column, to: column, lock: to, waits: card.waits, passed: to }), from, problems, msLeft(by));
  } catch (error) {
    // NoticesUntold names the sessions not told, the others told; any other failure told nobody, the old holder first.
    const untold = error instanceof NoticesUntold ? error.sessions : [from];
    const passed = `card #${card.id ?? card.title} passed to session ${to}`;
    if (untold.includes(from)) problems.push(`${passed}, but session ${from} was not told of the pass, so it may go on working on the card; tell it in its terminal: ${reasonOf(error)}`);
    const others = untold.filter((sid) => sid !== from);
    if (others.length > 0) problems.push(`${passed}, but session(s) ${others.join(", ")} were not told of the desk's move of it, the notice of it each keeps left as it was; tell them in their terminals: ${reasonOf(error)}`);
  }
}
