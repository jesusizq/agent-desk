// A card's note and a project's note: what only the sessions know of the work, written from a file with fixed
// headings, validated and capped, each section or item stamped with when and by which session it was written.
// A text section (the next step, the state) is replaced; a list section keeps its items, an item written again
// keeping its stamp, one left out removed and said so. Stored as JSON beside the board (card-files.ts).
import { compact, fields, InputError, int, isoTime, list, optional, text } from "../core/check.ts";
import { id } from "../core/ids.ts";
import { readCheckoutState } from "../core/model.ts";
import type { CheckoutState } from "../core/protocol.ts";
import { staleRefusal } from "./board.ts";
import { codePointOf, hiddenAdvice, hiddenIn } from "../web/input-rules.js";
import { CARD_NOTE as CARD_SECTIONS, PROJECT_NOTE as PROJECT_SECTIONS } from "../web/note-rules.js";

/** A section of a note: its heading in the file, and whether it is one text or a list of items. */
type Section = { readonly key: string; readonly heading: string; readonly kind: "text" | "list"; readonly about: string };

export const CARD_NOTE = CARD_SECTIONS satisfies readonly Section[];
export const PROJECT_NOTE = PROJECT_SECTIONS satisfies readonly Section[];

export type NoteKind = "card" | "project";
export const SECTIONS: Readonly<Record<NoteKind, readonly Section[]>> = { card: CARD_NOTE, project: PROJECT_NOTE };

export const NOTE_FILE_MAX = 32 * 1024;
export const NOTE_TEXT_MAX = 2000;
export const NOTE_ITEM_MAX = 500;
export const NOTE_ITEMS_MAX = 30;
/** The most a card's note may hold whole, as its file reads (noteFileText): a screen and a half, of how the card stands now. */
export const NOTE_CHARS_MAX = 4000;

/** A text or an item of a note, with when and by which session it was written (none: the developer or the CLI). */
export type NoteEntry = { text: string; at: string; session?: string };

/**
 * A note: `rev` counts its writes; `at`, `session` and `tree` stamp the latest write from a file (how the checkout
 * stood then: the work since is measured against it); `texts` and `lists` by section key.
 */
export type Note = { rev: number; at: string; session?: string; tree?: CheckoutState; texts: Record<string, NoteEntry>; lists: Record<string, NoteEntry[]> };

/** Who writes a note, and when; `tree`, how the writer's checkout stands. */
export type NoteWriter = { at: string; session?: string; tree?: CheckoutState };

/** What a note file says: each section it has, by key, as text or items; a section it leaves out stays as it was. */
export type NoteInput = Map<string, string | string[]>;

const HEADING = /^#{1,3}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const ITEM = /^[-*][ \t]+(.*)$/;

/** The headings of a note's sections, as a file's error lists them. */
const headings = (kind: NoteKind) => SECTIONS[kind].map((s) => JSON.stringify(s.heading)).join(", ");

/**
 * Reads a note file: its sections under headings ("## Next step"), each once, in any order; a list's items as
 * lines starting with "- ", an item's further lines indented under it. Refuses anything else, saying where.
 */
export function parseNoteFile(raw: string, kind: NoteKind, where: string): NoteInput {
  if (Buffer.byteLength(raw) > NOTE_FILE_MAX) throw new InputError(`${where}: ${Buffer.byteLength(raw)} bytes, more than a note's ${NOTE_FILE_MAX}`);
  const input: NoteInput = new Map();
  let section: Section | undefined;
  let body: string[] = [];
  const close = (line: number) => {
    if (section === undefined) return;
    input.set(section.key, section.kind === "text" ? textOf(body, section, where) : itemsOf(body, section, where, line));
  };
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const hidden = hiddenIn(line)[0];
    if (hidden !== undefined) throw new InputError(`${where}, line ${i + 1}: a hidden or control character (${codePointOf(hidden.char)}) at column ${hidden.at + 1}; ${hiddenAdvice(line, hidden, "write it without one (tabs too)")}`);
    const heading = HEADING.exec(line)?.[1];
    if (heading !== undefined) {
      close(i);
      section = SECTIONS[kind].find((s) => s.heading.toLowerCase() === heading.toLowerCase());
      if (section === undefined) throw new InputError(`${where}, line ${i + 1}: ${JSON.stringify(heading)} is no section of a ${kind}'s note; its sections: ${headings(kind)}`);
      if (input.has(section.key)) throw new InputError(`${where}, line ${i + 1}: the section ${JSON.stringify(section.heading)} comes twice`);
      body = [];
      continue;
    }
    if (section === undefined) {
      if (line.trim() !== "") throw new InputError(`${where}, line ${i + 1}: text before the first heading; a note's sections: ${headings(kind)}`);
      continue;
    }
    body.push(line);
  }
  close(lines.length);
  if (input.size === 0) throw new InputError(`${where}: no section; a ${kind}'s note has these, each under its heading ("## ${SECTIONS[kind][0]?.heading}"): ${headings(kind)}`);
  return input;
}

function textOf(body: readonly string[], section: Section, where: string): string {
  const said = body.join("\n").trim();
  if (said.length > NOTE_TEXT_MAX) throw new InputError(`${where}: the section ${JSON.stringify(section.heading)} has ${said.length} characters, more than ${NOTE_TEXT_MAX}`);
  if (said === "" && section.key === "next") throw new InputError(`${where}: the section "Next step" is empty; a note says where the work goes on (leave the section out to keep the one written)`);
  return said;
}

function itemsOf(body: readonly string[], section: Section, where: string, end: number): string[] {
  const items: string[][] = [];
  for (const [i, line] of body.entries()) {
    if (line.trim() === "") continue;
    const item = ITEM.exec(line);
    if (item) items.push([item[1]?.trim() ?? ""]);
    else if (/^[ \t]/.test(line) && items.length > 0) items.at(-1)?.push(line.trim());
    else throw new InputError(`${where}, line ${end - body.length + i + 1}: the section ${JSON.stringify(section.heading)} is a list: each item a line starting with "- ", its further lines indented under it`);
  }
  const texts = items.map((lines) => lines.join("\n").trim()).filter((t) => t !== "");
  if (texts.length > NOTE_ITEMS_MAX) throw new InputError(`${where}: the section ${JSON.stringify(section.heading)} has ${texts.length} items, more than ${NOTE_ITEMS_MAX}`);
  const long = texts.find((t) => t.length > NOTE_ITEM_MAX);
  if (long !== undefined) throw new InputError(`${where}: an item of ${JSON.stringify(section.heading)} has ${long.length} characters, more than ${NOTE_ITEM_MAX}: ${JSON.stringify(long.slice(0, 80))}…`);
  if (new Set(texts).size !== texts.length) throw new InputError(`${where}: the section ${JSON.stringify(section.heading)} lists an item twice`);
  return texts;
}

/** A note before its first write. */
const emptyNote = (by: NoteWriter): Note => ({ rev: 0, ...stampOf(by), texts: {}, lists: {} });

const stampOf = (by: NoteWriter) => compact({ at: by.at, session: by.session, tree: by.tree });
const entryOf = (said: string, by: NoteWriter): NoteEntry => compact({ text: said, at: by.at, session: by.session });

/**
 * `note` (undefined: none yet) with the sections of `input` written by `by`: a text replaced (stamped again only
 * when it changed; an empty State removes it), a list's items as `input` lists them, each item kept with its
 * stamp when written again; `addOnly`, a list's items only added to, none removed nor moved; `said`, what
 * changed, section by section.
 */
export function mergeNote(note: Note | undefined, input: NoteInput, by: NoteWriter, kind: NoteKind, { addOnly = false } = {}): { note: Note; said: string[] } {
  const was = note ?? emptyNote(by);
  refuseStale(was, input, new Date(by.at), kind);
  const texts = { ...was.texts };
  const lists = { ...was.lists };
  const said: string[] = [];
  for (const section of SECTIONS[kind]) {
    const value = input.get(section.key);
    if (value === undefined) continue;
    if (typeof value === "string") {
      const old = texts[section.key];
      if (old?.text === value) continue;
      if (value === "") delete texts[section.key];
      else texts[section.key] = entryOf(value, by);
      said.push(`${section.heading} ${value === "" ? "removed" : old === undefined ? "written" : "replaced"}`);
      continue;
    }
    const old = lists[section.key] ?? [];
    const written = value.map((item) => old.find((o) => o.text === item) ?? entryOf(item, by));
    const kept = addOnly ? [...old, ...written.filter((w) => !old.includes(w))] : written;
    const added = kept.filter((k) => !old.includes(k)).length;
    const removed = old.filter((o) => !kept.includes(o)).length;
    if (added + removed > 0 || kept.some((k, i) => k !== old[i])) said.push(`${section.heading}: ${[added > 0 ? `${added} added` : "", removed > 0 ? `${removed} removed` : "", added + removed === 0 ? "reordered" : ""].filter(Boolean).join(", ")}`);
    if (kept.length === 0) delete lists[section.key];
    else lists[section.key] = kept;
  }
  if (said.length === 0) return { note: was, said };
  // The stamp is the writer's whole: a write with no session or tree keeps none of the previous writer's.
  const { session: _session, tree: _tree, ...unstamped } = was;
  const merged = { ...unstamped, ...stampOf(by), rev: was.rev + 1, texts, lists };
  if (kind === "card") refuseLong(was, merged);
  return { note: merged, said };
}

/**
 * Refuses (staleRefusal) a text or an item of `input` holding a commit hash or a date already past on `today`;
 * one the note already holds as written is not judged again, so a write never refuses what it does not change.
 */
function refuseStale(was: Note, input: NoteInput, today: Date, kind: NoteKind): void {
  for (const section of SECTIONS[kind]) {
    const value = input.get(section.key);
    const kept = new Set([was.texts[section.key]?.text, ...(was.lists[section.key] ?? []).map((i) => i.text)]);
    for (const said of typeof value === "string" ? [value] : (value ?? [])) {
      const refused = kept.has(said) ? undefined : staleRefusal(said, `note, section ${JSON.stringify(section.heading)}`, today, kind);
      if (refused !== undefined) throw new InputError(refused);
    }
  }
}

/** Refuses a card's note that would hold more than NOTE_CHARS_MAX and more than it held (`was`): one already over may still shrink. */
function refuseLong(was: Note, note: Note): void {
  const chars = (n: Note) => [...noteFileText(n, "card")].length;
  const size = chars(note);
  if (size <= NOTE_CHARS_MAX || size <= chars(was)) return;
  throw new InputError(`note: ${size.toLocaleString("en")} characters, over the ${NOTE_CHARS_MAX.toLocaleString("en")} a note holds. A note is how the card stands now, each section written replacing the one before: keep what the next session needs (next step, state, decisions in force); git, the desk and the archive keep how it got there. Nothing was written.`);
}

/** `note` with its next step replaced by `step`, read from the reply that ended a turn; the stamp of a write from a file stays (a note's first write takes it). */
export function withNextStep(note: Note | undefined, step: string, by: NoteWriter): Note {
  const was = note ?? emptyNote(by);
  if (was.texts.next?.text === step) return was;
  return { ...was, rev: was.rev + 1, texts: { ...was.texts, next: entryOf(step, by) } };
}

/** `note` without the item of list section `key` whose text and time are those given; undefined when it has no such item. */
export function withoutItem(note: Note, key: string, item: { text: string; at: string }): Note | undefined {
  const items = note.lists[key];
  const at = items?.findIndex((i) => i.text === item.text && i.at === item.at) ?? -1;
  if (items === undefined || at < 0) return undefined;
  const lists = { ...note.lists, [key]: items.filter((_, i) => i !== at) };
  if (lists[key]?.length === 0) delete lists[key];
  return { ...note, rev: note.rev + 1, lists };
}

/** The note as a file says it (parseNoteFile reads it back): each section it has, in the table's order. */
export function noteFileText(note: Note, kind: NoteKind): string {
  const parts: string[] = [];
  for (const section of SECTIONS[kind]) {
    if (section.kind === "text") {
      const entry = note.texts[section.key];
      if (entry !== undefined) parts.push(`## ${section.heading}\n${entry.text}`);
    } else {
      const items = note.lists[section.key];
      if (items !== undefined && items.length > 0) parts.push(`## ${section.heading}\n${items.map((i) => `- ${i.text.replace(/\n/g, "\n  ")}`).join("\n")}`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

/** A note file to fill: every section's heading, and under it what goes there. */
export function noteTemplate(kind: NoteKind): string {
  return `${SECTIONS[kind].map((s) => `## ${s.heading}\n${s.kind === "list" ? "- " : ""}<${s.about}>`).join("\n\n")}\n`;
}

/** The newest stamp of a section: its text's, or its latest item's; undefined when it is empty. */
export function sectionStamp(note: Note, section: Section): NoteEntry | undefined {
  if (section.kind === "text") return note.texts[section.key];
  return (note.lists[section.key] ?? []).reduce<NoteEntry | undefined>((newest, i) => (newest === undefined || i.at > newest.at ? i : newest), undefined);
}


function readEntry(value: unknown, where: string, max: number): NoteEntry {
  const f = fields(value, where);
  return compact({ text: text(f.text, `${where}.text`, max), at: isoTime(f.at, `${where}.at`), session: optional(f.session, `${where}.session`, id) });
}

/** A stored note (JSON), validated against its kind's sections. */
export function readNote(value: unknown, kind: NoteKind, where: string): Note {
  const f = fields(value, where);
  const t = fields(f.texts ?? {}, `${where}.texts`);
  const l = fields(f.lists ?? {}, `${where}.lists`);
  const texts: Record<string, NoteEntry> = {};
  const lists: Record<string, NoteEntry[]> = {};
  for (const key of [...Object.keys(t), ...Object.keys(l)]) {
    const section = SECTIONS[kind].find((s) => s.key === key);
    if (section === undefined) throw new InputError(`${where}: ${JSON.stringify(key)} is no section of a ${kind}'s note`);
    if (section.kind === "text" && key in t) texts[key] = readEntry(t[key], `${where}.texts.${key}`, NOTE_TEXT_MAX);
    else if (section.kind === "list" && key in l) lists[key] = list(l[key], `${where}.lists.${key}`, (v, w) => readEntry(v, w, NOTE_ITEM_MAX), NOTE_ITEMS_MAX);
    else throw new InputError(`${where}: the section ${JSON.stringify(key)} is a ${section.kind}, kept in the wrong place`);
  }
  return compact({
    rev: int(f.rev, `${where}.rev`),
    at: isoTime(f.at, `${where}.at`),
    session: optional(f.session, `${where}.session`, id),
    tree: optional(f.tree, `${where}.tree`, readCheckoutState),
    texts,
    lists,
  });
}
