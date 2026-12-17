// Adds to a session's conversation what Claude wrote in it, each text once, told apart by its entry's id in the transcript.
import { createHash } from "node:crypto";
import { compact, type Fields } from "../../src/core/check.ts";
import { reasonOf } from "../../src/store/error-log.ts";
import { type EntryPlan, keptText, type Store } from "../../src/store/store.ts";
import { addedWithinTurn, assistantBlocks, byClaudeCode, endsTurn, entriesFrom, textsOf, turnEntries } from "./transcript.ts";

/**
 * How far the transcript was added to the conversation: through the first `texts` texts of the entry whose uuid is
 * `id` (empty: nothing of it yet), one more once a Stop hook was given them as its message. `awaited` are the last
 * messages, oldest first, a Stop hook added from its input before the transcript held them (`digest`): their entries
 * come past the mark and were added already.
 */
type Mark = { id: string; texts: number; awaited: readonly string[] };

const ENTRY_ID = /^[\w-]{1,100}$/;
const MARK = /^([\w-]{0,100})\/(\d{1,6})((?:\+[0-9a-f]{16})*)$/;
/** Ends of turn in a row the transcript may be behind by; with more, it is not these messages that it holds. */
const AWAITED_MAX = 8;

const markText = ({ id, texts, awaited }: Mark): string => [`${id}/${texts}`, ...awaited].join("+");

function readMark(kept: string | undefined): Mark | undefined {
  const [, id, texts, awaited = ""] = MARK.exec(kept ?? "") ?? [];
  return id === undefined ? undefined : { id, texts: Number(texts), awaited: awaited.split("+").slice(1) };
}

/** The mark of a session whose transcript starts with it: all it will hold is to be added. */
export const NOTHING_READ = markText({ id: "", texts: 0, awaited: [] });

/** A message as told again in other whitespace: the hook joins an entry's texts its own way. */
const digest = (message: string): string => createHash("sha256").update(message.replace(/\s+/g, "")).digest("hex").slice(0, 16);

/**
 * Adds to the session's conversation the texts its transcript holds past its mark (`stepsRead`), moved in the same
 * write, as steps: what Claude wrote between its tool calls. `ended` is the message that ended the turn, as its Stop
 * hook is given it, added after them as no step.
 *
 * Without `ended` (a tool call's hook, which may run late), a text with nothing after it is left for later: it may be
 * the message its Stop hook is to add. An empty `ended` leaves nothing: `addAllWritten`. Claude Code writes its
 * transcript about 0.1 s behind, so at Stop that message's entry may not be there yet: the mark then awaits it
 * (`Mark.awaited`).
 */
export function addTurnTexts(store: Store, sessionId: string, transcript: string, problems: string[], ended?: string): void {
  const said = new Set<string>(); // the plan is made twice: each problem is told once
  store.addMessages(sessionId, (s) => {
    const met: string[] = [];
    const kept = readMark(s.stepsRead);
    let from: Read = NONE_READ;
    try {
      from = entriesPast(transcript, kept);
    } catch (error) {
      // What the turn ended with does not wait for a transcript that cannot be read.
      met.push(`could not read ${transcript}, so what session ${sessionId} wrote since it was last read is added once it can be: ${reasonOf(error)}`);
    }
    const held = from.past ? undefined : store.listMessages(sessionId, met).map((m) => m.text);
    for (const problem of met) said.add(problem);
    return planTexts(kept, from.entries, held, ended);
  });
  problems.push(...said);
}

/**
 * Adds all the session wrote so far, at a moment that comes after it: a prompt, or the session's end. Nothing is left
 * to a Stop hook, as neither the session's state nor its transcript tells that none will come (killed, or Claude Code
 * died); one that does come finds its message read (planTexts). A session with no mark yet may have a copied
 * transcript: that is not caught up with.
 */
export function addAllWritten(store: Store, sessionId: string, transcript: string, problems: string[]): void {
  if (store.getSession(sessionId)?.stepsRead !== undefined) addTurnTexts(store, sessionId, transcript, problems, "");
}

/** Entries of a transcript, those `past` the mark or the current turn's. */
type Read = { entries: Fields[]; past: boolean };
const NONE_READ: Read = { entries: [], past: true };

/**
 * The entries from the marked one on (`past`). With no mark, with one this transcript does not hold (it is another, or
 * was rewritten), or with entries that have no id, the current turn's.
 */
function entriesPast(transcript: string, mark: Mark | undefined): Read {
  if (!transcript.endsWith(".jsonl")) return NONE_READ;
  const entries = mark && entriesFrom(transcript, mark.id);
  return entries?.every((e) => e.type !== "assistant" || idOf(e) !== undefined) ? { entries, past: true } : { entries: turnEntries(transcript), past: false };
}

/**
 * The texts of `entries` to add, and the mark past them. `held`, when they are not those past the mark, are the texts
 * the conversation holds: each leaves out one of the same. What Claude Code wrote in Claude's place is read and never
 * added, but as the message a Stop hook is given.
 */
function planTexts(kept: Mark | undefined, entries: readonly Fields[], held: string[] | undefined, ended: string | undefined): EntryPlan {
  const open = openText(entries);
  const add: EntryPlan["add"][number][] = [];
  let mark = held === undefined ? kept : undefined;
  let found = false; // the message that ended the turn
  let added = false; // it too, before its Stop hook (addAllWritten)
  // Never past the open text: a line after it would take the mark off the text its Stop hook is to find there.
  for (const [i, e] of entries.slice(0, ended === undefined ? open : open + 1).entries()) {
    const texts = textsOf(assistantBlocks(e));
    const id = idOf(e);
    const before = mark !== undefined && mark.id === id ? mark.texts : 0;
    const said = digest(texts.join(""));
    const came = before === 0 && texts.length > 0 ? (mark?.awaited.indexOf(said) ?? -1) : -1;
    const awaited = mark?.awaited.slice(came + 1) ?? [];
    const through = (n: number): Mark | undefined => (id === undefined ? mark : { id, texts: n, awaited });
    // Given to a Stop hook already (`Mark.texts`), it is not this message, which says the same again and is still to be written.
    const last = came < 0 && i === open && before <= texts.length && ended !== undefined && said === digest(ended);
    if (last) [found, added] = [true, before > 0 && !byClaudeCode(e)];
    if (came < 0 && (!last || added) && !byClaudeCode(e)) {
      for (const [n, text] of texts.entries()) {
        if (n < before || (held !== undefined && takeOne(held, keptText(text)))) continue;
        add.push(step(text, through(n + 1)));
      }
    }
    mark = through(Math.max(before, texts.length + Number(last || came >= 0)));
  }
  let read = mark ?? kept;
  if (ended) {
    // Found, it is the latest: nothing said before it is still to come.
    if (read) read = { ...read, awaited: found ? [] : [...read.awaited, digest(ended)].slice(-AWAITED_MAX) };
    if (!added) add.push(compact({ from: "session" as const, text: ended, stepsRead: read && markText(read) }));
  }
  const now = read && markText(read);
  return { add, change: now === undefined || (kept && now === markText(kept)) ? undefined : (s) => ({ ...s, stepsRead: now }) };
}

const idOf = (e: Fields): string | undefined => (typeof e.uuid === "string" && ENTRY_ID.test(e.uuid) ? e.uuid : undefined);

const step = (text: string, read: Mark | undefined) => compact({ from: "session" as const, text, step: true, stepsRead: read && markText(read) });

/** Whether `held` has `text`, taking one such out of it. */
function takeOne(held: string[], text: string): boolean {
  const at = held.indexOf(text);
  if (at >= 0) held.splice(at, 1);
  return at >= 0;
}

/**
 * Where `entries` end with a text in Claude's place that nothing of the turn follows; their number when they do not.
 * What Claude Code adds does not follow it: another Stop hook's refusal may be there before the desk's hook runs.
 */
function openText(entries: readonly Fields[]): number {
  const calls = (e: Fields) => assistantBlocks(e).some((b) => b.type === "tool_use");
  const at = entries.findLastIndex((e) => (e.type === "user" && !addedWithinTurn(e)) || endsTurn(e) || calls(e) || textsOf(assistantBlocks(e)).length > 0);
  const last = entries[at];
  return last !== undefined && !calls(last) && textsOf(assistantBlocks(last)).length > 0 ? at : entries.length;
}
