// A card's changes between two boards, by its id: what the desk tells the session holding it of an edit made in
// its window (src/board/notice.ts), and back, inverted, at its undo.
import type { Card, CardChange } from "../core/protocol.ts";

/**
 * What changed on a card from `before` to `after` (the same card, by its id): its title, what it waits for, and
 * its subtasks, paired first by their exact text in order (a tick), then the rest by place (a rewording), the
 * rest added or removed. A move is not a change here: its notice says it.
 */
export function cardChanges(before: Card, after: Card): CardChange[] {
  const changes: CardChange[] = [];
  if (before.title !== after.title) changes.push({ what: "renamed", was: before.title, now: after.title });
  if (before.waits !== after.waits) changes.push({ what: "waits", ...(before.waits === undefined ? {} : { was: before.waits }), ...(after.waits === undefined ? {} : { now: after.waits }) });
  const paired = new Map<number, number>(); // after's place -> before's
  const taken = new Set<number>();
  after.subtasks.forEach((s, i) => {
    const j = before.subtasks.findIndex((b, k) => !taken.has(k) && b.text === s.text);
    if (j === -1) return;
    paired.set(i, j);
    taken.add(j);
  });
  const leftBefore = before.subtasks.map((_, k) => k).filter((k) => !taken.has(k));
  after.subtasks.forEach((s, i) => {
    const j = paired.get(i) ?? leftBefore.shift();
    const was = j === undefined ? undefined : before.subtasks[j];
    if (was === undefined) return void changes.push({ what: "subtaskAdded", subtask: s.text });
    if (was.text !== s.text) changes.push({ what: "subtaskChanged", was: was.text, now: s.text });
    if (was.done !== s.done) changes.push({ what: s.done ? "ticked" : "unticked", subtask: s.text });
  });
  for (const k of leftBefore) {
    const gone = before.subtasks[k];
    if (gone !== undefined) changes.push({ what: "subtaskRemoved", subtask: gone.text });
  }
  return changes;
}

/** The change that takes `change` back: an undo tells it, and it cancels `change` in a notice not told yet. */
export function inverseChange(change: CardChange): CardChange {
  switch (change.what) {
    case "renamed":
    case "subtaskChanged":
      return { what: change.what, was: change.now, now: change.was };
    case "waits":
      return { what: "waits", ...(change.now === undefined ? {} : { was: change.now }), ...(change.was === undefined ? {} : { now: change.was }) };
    case "ticked":
      return { what: "unticked", subtask: change.subtask };
    case "unticked":
      return { what: "ticked", subtask: change.subtask };
    case "subtaskAdded":
      return { what: "subtaskRemoved", subtask: change.subtask };
    case "subtaskRemoved":
      return { what: "subtaskAdded", subtask: change.subtask };
  }
}

/** The most changes a notice keeps; past it the oldest leave (BoardNotice.more). */
export const NOTICE_CHANGES_MAX = 100;

/**
 * `told` followed by `next`, each of `next` cancelling the latest of `told` it takes back (an undo, a tick
 * then an untick), so a notice says only what still stands; the latest NOTICE_CHANGES_MAX kept, `more` when
 * some left.
 */
export function joinChanges(told: readonly CardChange[], next: readonly CardChange[]): { changes: CardChange[]; more: boolean } {
  const changes = [...told];
  for (const c of next) {
    const last = changes.at(-1);
    if (last !== undefined && sameChange(last, inverseChange(c))) changes.pop();
    else changes.push(c);
  }
  const more = changes.length > NOTICE_CHANGES_MAX;
  return { changes: more ? changes.slice(-NOTICE_CHANGES_MAX) : changes, more };
}

const sameChange = (a: CardChange, b: CardChange): boolean => JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort());
