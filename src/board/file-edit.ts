// «Edit file» (owner's decision, step 2): the developer's whole text of a board, reviewed against the text the editor
// read before it is saved: what saving does to each card, by its id, and what an id lost, carried by two cards or
// never given by the board asks first, each answered by the developer, never by the desk.
import { fields, InputError, int, list, oneOf, text } from "../core/check.ts";
import { type CardChange, FILE_ANSWERS, type FileAnswer, type FileChange, type FileChoice, type FileQuestion, type FileReview } from "../core/protocol.ts";
import { BOARD_MAX_CHARS, boardText, cardIdOf, type ParsedBoard, parseBoard, retitled, type Retitle } from "./board.ts";
import { cardChanges } from "./diff.ts";
import { increasing } from "../web/runs.js";

type At = ParsedBoard["cards"][number];

/** A save refused while a question waits for the developer's answer. */
export class FileQuestionsOpen extends InputError {
  override name = "FileQuestionsOpen";
}

/** The most answers a save carries: one per line at most. */
const CHOICES_MAX = 10_000;
const answer = oneOf(FILE_ANSWERS);

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A board's whole text in a request's body: at most what a board may hold, Unicode a file can be written in (no lone surrogate), no NUL. */
export function boardTextIn(value: unknown, where: string): string {
  const t = text(value, where, BOARD_MAX_CHARS);
  if (LONE_SURROGATE.test(t)) throw new InputError(`${where}: holds a lone UTF-16 surrogate, which no file can be written in; paste the text again`);
  const nul = t.indexOf("\0");
  if (nul !== -1) throw new InputError(`${where}: line ${t.slice(0, nul).split("\n").length} holds a NUL character, which a board never does; remove it`);
  return t;
}

/** The developer's answers in a request's body, every field checked; none when absent. */
export function fileChoices(value: unknown, where: string): FileChoice[] {
  if (value === undefined) return [];
  return list(value, where, (v, w) => {
    const f = fields(v, w);
    return { line: int(f.line, `${w}.line`, 1), id: cardIdOf(f.id, `${w}.id`), answer: answer(f.answer, `${w}.answer`) };
  }, CHOICES_MAX);
}

/** The text the developer saves, read as a board: a line that does not read is refused, naming it, as a hand edit's would be. */
export function parseEdited(value: string): ParsedBoard {
  return parseBoard(value, "your text");
}

/**
 * The ids a review judges the text's by: `given`, those the board gave (board.json; undefined until it is made: no id
 * is foreign then); `archived`, those its archive's cards carry.
 */
export type FileIds = { given: ReadonlySet<string> | undefined; archived: ReadonlySet<string> };

/**
 * What a save writes (`text`) and what follows it, from the same comparison the review shows: each card of the text
 * that is a card of the text read (`was`), by its place among the text's cards (`at`, of `cards`), its session told
 * when it moved, changed or was locked or unlocked; the cards of the text read it deletes (`gone`); the ids it brings
 * back (`back`). Writing the text changes no card's place: only title lines are rewritten (retitled, giveIds).
 */
export type FileSave = { text: string; cards: number; pairs: { was: At; at: number }[]; gone: At[]; back: string[] };

/**
 * What saving `after` over `before` (the text the editor read) does, and what it asks first, `choices` answering what
 * they name (one naming nothing asked: the text changed since, it is left out).
 */
export function reviewFile(before: ParsedBoard, after: ParsedBoard, ids: FileIds, choices: readonly FileChoice[]): FileReview {
  const { questions, changes } = compare(before, after, ids, choices, false);
  return { questions, changes };
}

/**
 * The save: `after` with every question answered as `choices` say (strictly: one naming nothing asked is refused,
 * an open question is FileQuestionsOpen), each card that keeps a foreign id as its title given its own by `give`. The
 * cards left without an id get theirs as it is written (changeBoard).
 */
export function fileText(before: ParsedBoard, after: ParsedBoard, ids: FileIds, choices: readonly FileChoice[], give: (title: string) => string): FileSave {
  const { questions, pairs, gone, changes } = compare(before, after, ids, choices, true);
  const open = questions.filter((q) => (q.kind === "twin" ? q.keeps === undefined : q.answer === undefined));
  if (open.length > 0) throw new FileQuestionsOpen(`${open.length === 1 ? "a question waits" : `${open.length} questions wait`} for your answer, so nothing was saved: ${open.map(asked).join("; ")}`);
  const at = (line: number): At => after.cards.find((c) => c.start + 1 === line) ?? fail(`line ${line} carries no card`);
  const lines = new Map<At, Retitle>();
  for (const q of questions) {
    if (q.kind === "twin") for (const l of q.lines.filter((l) => l !== q.keeps)) lines.set(at(l), { title: at(l).card.title });
    else if (q.kind === "lost" && q.answer === "id") lines.set(at(q.line), { title: at(q.line).card.title, id: q.id });
    else if (q.kind === "foreign") {
      const card = at(q.line).card;
      lines.set(at(q.line), q.answer === "title" ? { title: `${card.title} #${q.id}`, id: give(card.title) } : { title: card.title });
    }
  }
  const place = new Map(after.cards.map((c, i) => [c, i]));
  return {
    text: boardText(retitled(after, lines, "save board.md's text from the desk")),
    cards: after.cards.length,
    pairs: pairs.map(({ was, now }) => ({ was, at: place.get(now) ?? fail("a card paired is not one of the text's") })),
    gone,
    back: changes.flatMap((c) => (c.kind === "back" ? [c.id] : [])),
  };
}

const fail = (why: string): never => {
  throw new Error(`internal error of agent-desk's «Edit file»: ${why}; nothing was saved, so report this bug`);
};

/** A question as an open one is named in a refusal. */
function asked(q: FileQuestion): string {
  if (q.kind === "twin") return `#${q.id} is on lines ${q.lines.join(" and ")}: say which keeps it`;
  if (q.kind === "lost") return `line ${q.line} lost its #${q.id}: say whether it is #${q.id} or a new card`;
  return `#${q.id} on line ${q.line} is ${q.archived ? "the id of a card in the archive" : "not an id this board gave"}: say whether it is part of the title or goes`;
}

/** The answers a question takes, by its kind. */
const TAKES = { twin: ["keep"], lost: ["id", "new"], foreign: ["title", "remove"] } as const satisfies Record<FileQuestion["kind"], readonly FileAnswer[]>;

/** A map of `key` to the values of `items` in their order. */
function grouped<T, K>(items: Iterable<T>, key: (item: T) => K | undefined): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    const group = groups.get(k);
    if (group === undefined) groups.set(k, [item]);
    else group.push(item);
  }
  return groups;
}

/**
 * The one comparison of the two texts both the review and the save read: the questions, each with its answer, then
 * which card of `after` is which of `before` (its id; a new card; or not known until a question is answered).
 */
function compare(before: ParsedBoard, after: ParsedBoard, { given, archived }: FileIds, choices: readonly FileChoice[], strict: boolean) {
  const line = (at: At) => at.start + 1;
  const carriers = grouped(after.cards, (c) => c.card.id);
  const isForeign = (id: string) => given !== undefined && !given.has(id);
  const had = grouped(before.cards, (c) => c.card.id);

  // A card written without an id, whose title a card of the text read had under an id now on no line: each title
  // lowered once, the ids it had looked up by it.
  const vanished = new Map<string, string[]>();
  for (const [id, cards] of had) {
    if (carriers.has(id)) continue;
    for (const key of new Set(cards.map((b) => b.card.title.toLowerCase()))) vanished.set(key, [...(vanished.get(key) ?? []), id]);
  }
  const paired = new Set<string>();
  const lostOf = new Map<At, { id: string; title: string }>();
  for (const c of after.cards) {
    if (c.card.id !== undefined) continue;
    const id = vanished.get(c.card.title.toLowerCase())?.find((v) => !paired.has(v));
    if (id === undefined) continue;
    paired.add(id);
    lostOf.set(c, { id, title: had.get(id)?.[0]?.card.title ?? c.card.title });
  }

  const questions: FileQuestion[] = [];
  const at = new Map<number, FileQuestion>();
  for (const c of after.cards) {
    const id = c.card.id;
    let q: FileQuestion | undefined;
    if (id === undefined) {
      const lost = lostOf.get(c);
      if (lost !== undefined) q = { kind: "lost", id: lost.id, title: lost.title, line: line(c) };
    } else if (isForeign(id)) q = { kind: "foreign", id, title: c.card.title, line: line(c) };
    // Pasted from the archive: the card is still there, so this one is not it.
    else if (archived.has(id) && !had.has(id)) q = { kind: "foreign", id, title: c.card.title, line: line(c), archived: true };
    else {
      const twins = carriers.get(id) ?? [];
      if (twins.length > 1 && twins[0] === c) q = { kind: "twin", id, title: c.card.title, lines: twins.map(line) };
    }
    if (q === undefined) continue;
    questions.push(q);
    for (const l of q.kind === "twin" ? q.lines : [q.line]) at.set(l, q);
  }

  const answered = new Set<number>();
  for (const [i, choice] of choices.entries()) {
    const where = `choices[${i}]`;
    const q = at.get(choice.line);
    if (q === undefined || q.id !== choice.id) {
      if (!strict) continue;
      throw new InputError(`${where}: line ${choice.line} asks nothing about #${choice.id} in your text; review the text again`);
    }
    if (answered.has(choice.line)) throw new InputError(`${where}: line ${choice.line} is answered twice; answer it once`);
    answered.add(choice.line);
    const takes: readonly FileAnswer[] = TAKES[q.kind];
    if (!takes.includes(choice.answer)) throw new InputError(`${where}: "${choice.answer}" does not answer what line ${choice.line} asks (one of ${takes.join(", ")})`);
    if (q.kind === "twin") {
      if (q.keeps !== undefined) throw new InputError(`${where}: lines ${q.keeps} and ${choice.line} both keep #${q.id}; one keeps it`);
      q.keeps = choice.line;
    } else if (q.kind === "lost") q.answer = choice.answer === "id" ? "id" : "new";
    else q.answer = choice.answer === "title" ? "title" : "remove";
  }

  // Which card each card of `after` is: an id of the text read, a new card (null), or not known yet (undefined).
  const waiting = new Set<string>();
  const identity = (c: At): string | null | undefined => {
    const q = at.get(line(c));
    if (q === undefined) return c.card.id ?? null;
    if (q.kind === "foreign") return q.answer === undefined ? undefined : null;
    if (q.kind === "twin") return q.keeps === undefined ? (waiting.add(q.id), undefined) : q.keeps === line(c) ? q.id : null;
    return q.answer === undefined ? (waiting.add(q.id), undefined) : q.answer === "id" ? q.id : null;
  };
  // A card written without an id in the text read too gets one at any write (changeBoard): no change of this save.
  const bare = new Map<string, number>();
  for (const c of before.cards) if (c.card.id === undefined) bare.set(c.card.title, (bare.get(c.card.title) ?? 0) + 1);
  const wasBare = (c: At): boolean => {
    const n = c.card.id === undefined && !at.has(line(c)) ? (bare.get(c.card.title) ?? 0) : 0;
    if (n > 0) bare.set(c.card.title, n - 1);
    return n > 0;
  };
  const pairs: { was: At; now: At }[] = [];
  const shown: ({ was: At; now: At; change: FileChange & { kind: "changed" } } | { change: FileChange })[] = [];
  const present = new Set<string>();
  for (const now of after.cards) {
    const id = identity(now);
    const column = now.column;
    if (id === undefined) continue;
    if (id === null) {
      if (!wasBare(now)) shown.push({ change: { kind: "new", title: now.card.title, column, line: line(now) } });
      continue;
    }
    present.add(id);
    const candidates = had.get(id) ?? [];
    // Twins share a title mostly: the one in its column first.
    const was = candidates.find((b) => b.card.title === now.card.title && b.column === column) ?? candidates.find((b) => b.card.title === now.card.title) ?? candidates[0];
    if (was === undefined) {
      shown.push({ change: { kind: "back", id, title: now.card.title, column, line: line(now) } });
      continue;
    }
    pairs.push({ was, now });
    const edits = cardChanges(was.card, now.card);
    const { lock } = now.card;
    const locks = was.card.lock === lock ? undefined : { ...(was.card.lock === undefined ? {} : { was: was.card.lock }), ...(lock === undefined ? {} : { now: lock }) };
    shown.push({ was, now, change: { kind: "changed", id, title: now.card.title, from: was.column, to: column, edits, ...(lock === undefined ? {} : { lock }), ...(locks === undefined ? {} : { locks }), ...(otherLines(before, was, after, now, edits) ? { lines: true } : {}) } });
  }
  const reordered = reorderedOf(pairs, before);
  const changes: FileChange[] = [];
  for (const s of shown) {
    if (!("was" in s)) {
      changes.push(s.change);
      continue;
    }
    const change = reordered.has(s.now) ? { ...s.change, reordered: true as const } : s.change;
    if (change.edits.length > 0 || change.from !== change.to || change.locks !== undefined || change.reordered || change.lines) changes.push(change);
  }
  // A foreign id was never the board's: its card is the one that now gets an id, not a card deleted.
  const gone = [...had].filter(([id]) => !present.has(id) && !waiting.has(id) && !isForeign(id)).flatMap(([, cards]) => cards.slice(0, 1));
  for (const was of gone) changes.push({ kind: "deleted", id: was.card.id ?? fail("a card without an id was taken for deleted"), title: was.card.title, column: was.column, ...(was.card.lock === undefined ? {} : { lock: was.card.lock }) });
  return { questions, changes, pairs, gone };
}

/** A card's lines after its title line, without the blank ones that end it: what `lines` compares. */
const bodyOf = (parsed: ParsedBoard, at: At): string[] => {
  const body = parsed.lines.slice(at.start + 1, at.end);
  while (body.length > 0 && (body.at(-1) ?? "").trim() === "") body.pop();
  return body;
};

/** The texts `a` and `b` share, in `a`'s order: a subtask only one of them has is left out. */
function shared(a: readonly string[], b: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const t of b) left.set(t, (left.get(t) ?? 0) + 1);
  return a.filter((t) => {
    const n = left.get(t) ?? 0;
    if (n > 0) left.set(t, n - 1);
    return n > 0;
  });
}

/**
 * Whether a card's lines changed past what `edits` say: its notes or links, its subtasks' order, or, with no edit of
 * them, the lines' form (an indent, a blank line).
 */
function otherLines(before: ParsedBoard, was: At, after: ParsedBoard, now: At, edits: readonly CardChange[]): boolean {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (!same(was.card.notes, now.card.notes) || !same(was.card.links, now.card.links)) return true;
  const wasTexts = was.card.subtasks.map((s) => s.text);
  const nowTexts = now.card.subtasks.map((s) => s.text);
  if (!same(shared(wasTexts, nowTexts), shared(nowTexts, wasTexts))) return true;
  return edits.every((e) => e.what === "renamed") && !same(bodyOf(before, was), bodyOf(after, now));
}

/**
 * The cards (`now`) put elsewhere among the others of their column: those of each column not on its longest run of
 * cards still in their order (one card moved says that card only), its cards moved from another column left out.
 */
function reorderedOf(pairs: readonly { was: At; now: At }[], before: ParsedBoard): Set<At> {
  const order = new Map(before.cards.map((c, i) => [c, i]));
  const moved = new Set<At>();
  for (const column of grouped(pairs.filter((p) => p.was.column === p.now.column), (p) => p.now.column).values()) {
    const kept = increasing(column.map((p) => order.get(p.was) ?? fail("a card paired is not one of the text read's")));
    column.forEach((p, i) => kept.has(i) || moved.add(p.now));
  }
  return moved;
}
