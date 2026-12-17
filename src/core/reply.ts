// What a session's reply says, read from its text: the question it ends with and the options it offers, the
// instructions to /compact with, the shell command it asks the developer to run (a one-line `! ` block) and the
// next step of its work ("Next step: …"). One reader of code fences for all of them, so a mark inside code is
// never read as one of these.
import { compact } from "./check.ts";
import { compactInstructionsLine, shellSuggestionLine } from "./model.ts";
import type { Question } from "./protocol.ts";
import { CARD_ID } from "../web/board-rules.js";
import { codePointOf, hiddenAdvice, hiddenIn } from "../web/input-rules.js";
import { boldSpans, unbold } from "../web/mark-rules.js";

/** The last paragraph shown large as the question; what comes before it, as its context. */
const LAST_TEXT_MAX = 2000;
export const CONTEXT_MAX = 8000;

// ── Code fences ─────────────────────────────────────────────────────────

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

/**
 * Reads a text's lines in order and tells each one's part: a fence that opens or closes a block, a line
 * inside one, or text. A block closes on a fence of its mark at least as long with nothing after it; a
 * backtick fence's info string has no backtick ("```a```" is inline code, not a block).
 */
export class Fences {
  private open: { char: string; size: number } | undefined;
  read(line: string): "open" | "close" | "inside" | "text" {
    const fence = FENCE.exec(line);
    const marks = fence?.[1] ?? "";
    const info = fence?.[2] ?? "";
    if (this.open === undefined) {
      if (!fence || (marks.startsWith("`") && info.includes("`"))) return "text";
      this.open = { char: marks.charAt(0), size: marks.length };
      return "open";
    }
    if (fence && marks.charAt(0) === this.open.char && marks.length >= this.open.size && info.trim() === "") {
      this.open = undefined;
      return "close";
    }
    return "inside";
  }
  get inBlock(): boolean {
    return this.open !== undefined;
  }
}

/** Whether a block opened in `text` is still open at its end. */
export function endsInCode(text: string): boolean {
  const fences = new Fences();
  for (const line of text.split("\n")) fences.read(line);
  return fences.inBlock;
}

/** Whether `text` opens or closes a fenced block. */
const hasFence = (text: string) => {
  const fences = new Fences();
  return text.split("\n").some((line) => {
    const part = fences.read(line);
    return part === "open" || part === "close";
  });
};

/** The trimmed contents of the fenced code blocks of `markdown`, in order; a block left open runs to the end. */
function fencedBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const fences = new Fences();
  let body: string[] | undefined;
  for (const row of markdown.split(/\r?\n/)) {
    const part = fences.read(row);
    if (part === "open") body = [];
    else if (part === "inside") body?.push(row);
    else if (part === "close" && body !== undefined) {
      blocks.push(body.join("\n").trim());
      body = undefined;
    }
  }
  if (body !== undefined) blocks.push(body.join("\n").trim());
  return blocks;
}

// ── What the reply asks the developer to type ───────────────────────────

const COMPACT = /^\/compact\s/;

/**
 * The instructions of the last `/compact ` code block in `markdown`, as one line
 * (compactInstructionsLine); undefined when it has none, or only a bare `/compact`.
 */
export function compactSuggestionIn(markdown: string): string | undefined {
  let found: string | undefined;
  for (const content of fencedBlocks(markdown)) {
    const line = COMPACT.test(content) ? compactInstructionsLine(content.slice("/compact".length)) : "";
    if (line !== "") found = line;
  }
  return found;
}

/**
 * The shell command of the last code block in `markdown` that is one line starting with `! ` (the
 * terminal's shell prefix), exactly as written (shellSuggestionLine); undefined when it has none.
 */
export function shellSuggestionIn(markdown: string): string | undefined {
  let found: string | undefined;
  for (const content of fencedBlocks(markdown)) {
    const line = content.includes("\n") ? "" : shellSuggestionLine(content);
    if (line !== "") found = line;
  }
  return found;
}

/** The latest suggestion among the session's texts, oldest first; undefined when none has one. */
export function latestCompactSuggestion(texts: readonly string[]): string | undefined {
  for (let i = texts.length - 1; i >= 0; i--) {
    const found = compactSuggestionIn(texts[i] ?? "");
    if (found !== undefined) return found;
  }
  return undefined;
}

// ── The next step of the work ───────────────────────────────────────────

/** "Next step: …" or, naming the card it goes on, "Next step (#a3f9c1): …"; the mark may be bold. */
const NEXT_STEP = /^\s*(?:\*\*|__)?Next step(?:\s*\(#([0-9a-f]{6})\))?:(?:\*\*|__)?\s+(\S.*)$/i;
export const NEXT_STEP_MAX = 600;
/** What a reply says comes next, and the id of the card it names, if any. */
export type NextStep = { text: string; card?: string };

/**
 * The next step a reply ends with: its last line that says anything, outside code, when that line is a
 * "Next step:" line (NEXT_STEP), its text without bold marks and cut to NEXT_STEP_MAX; `rest`, the reply
 * without that line, for the readers of its question. A card id that is not one (CARD_ID) names no card; a line
 * with a hidden or control character (hiddenIn, as a note file is checked) is no next step, `refused` saying why.
 */
export function nextStepIn(message: string): { step?: NextStep; refused?: string; rest: string } {
  const lines = message.split("\n");
  const fences = new Fences();
  let last: number | undefined;
  for (const [i, line] of lines.entries()) {
    const part = fences.read(line);
    if (line.trim() !== "") last = part === "text" ? i : undefined;
  }
  const m = last === undefined ? null : NEXT_STEP.exec(lines[last] ?? "");
  if (last === undefined || m === null) return { rest: message };
  const said = unbold(m[2] ?? "").replace(/(?:\*\*|__)\s*$/, "").trim();
  if (said === "") return { rest: message };
  const hidden = hiddenIn(said)[0];
  if (hidden !== undefined) return { refused: `it has a hidden or control character (${codePointOf(hidden.char)}) at character ${hidden.at + 1} of its text; ${hiddenAdvice(said, hidden, "write it without one")}`, rest: message };
  const text = said.length > NEXT_STEP_MAX ? `${said.slice(0, NEXT_STEP_MAX - 1)}…` : said;
  const card = m[1] !== undefined && CARD_ID.test(m[1]) ? m[1] : undefined;
  return { step: compact({ text, card }), rest: lines.slice(0, last).join("\n").trimEnd() };
}

// ── The question a turn ends with ───────────────────────────────────────

/** A question without options: the sentences that ask, with what the message says before and after them. */
export function freeQuestion(last: string, before: string): OfferedQuestion {
  const split = splitQuestion(last);
  return { question: split.question, context: joined([before, split.before]), after: split.after, options: [], several: false };
}

/** The paragraphs that say something, as one text. */
const joined = (paragraphs: string[]) => paragraphs.filter((p) => p.trim() !== "").join("\n\n");

const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const ENDS = ".!?…。！？";
/** What may close a sentence after its mark: more marks, emphasis, quotes, brackets. */
const CLOSERS = `${ENDS})]"'»”’」*_`;
/** "e.g.", "i.e.", "U.S.": a full stop inside an abbreviation does not end the sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:\p{L}\.){2,}$/u;
/** Quote marks and inline code, each opening mark with its closing one. */
const QUOTES: Readonly<Record<string, string>> = { "«": "»", "“": "”", "‘": "’", "「": "」", '"': '"', "'": "'", "`": "`" };
/** Marks that also stand for an apostrophe or inches ("don't", 5"): they quote only at a word's edges. */
const AMBIGUOUS = new Set(['"', "'", "’"]);
const WORD = /[\p{L}\p{N}]/u;
const opens = (line: string, i: number) => !WORD.test(line.charAt(i - 1)) && !/\s/.test(line.charAt(i + 1) || " ");
const closes = (line: string, i: number) => !/\s/.test(line.charAt(i - 1) || " ") && !WORD.test(line.charAt(i + 1));

/**
 * The quoted and code spans of a line, each from its opening mark to past its closing one: what a
 * session quotes (a line for another session, a message it read) asks the developer nothing. A mark
 * with no closing one on its line quotes nothing.
 */
function quotedSpans(line: string): [number, number][] {
  const spans: [number, number][] = [];
  for (let i = 0; i < line.length; i++) {
    const open = line.charAt(i);
    const close = QUOTES[open];
    if (close === undefined || (AMBIGUOUS.has(open) && !opens(line, i))) continue;
    let j = i + 1;
    while (j < line.length && (line.charAt(j) !== close || (AMBIGUOUS.has(close) && !closes(line, j)))) j++;
    if (j === line.length) continue;
    spans.push([i, j + 1]);
    i = j;
  }
  return spans;
}
/** A line without what it quotes or shows as code. */
const unquoted = (line: string) => {
  let out = "";
  let from = 0;
  for (const [start, end] of quotedSpans(line)) {
    out += line.slice(from, start);
    from = end;
  }
  return out + line.slice(from);
};
const asks = (sentence: string) => /[?？]$/.test(unquoted(sentence).trimEnd().replace(/[)\]"'»”’」*_]+$/, ""));

/** Whether a turn's last paragraph asks anything: a question mark outside quotes, inline code and fenced code. */
export function asksSomething(paragraph: string): boolean {
  const fences = new Fences();
  return paragraph.split("\n").some((line) => fences.read(line) === "text" && /[?¿？]/.test(unquoted(line)));
}

/** Where a run of a text starts and ends in it. */
type Span = readonly [start: number, end: number];

/**
 * A line's sentences, cut after their closing mark, without the spaces around them; a mark inside a word
 * ("v1.2"), inline code or a quote cuts nothing, but the one that ends a quote may end its sentence too
 * ('He said "go." Then…').
 */
function sentenceSpans(line: string): Span[] {
  const out: Span[] = [];
  const keep = (from: number, to: number) => {
    const said = line.slice(from, to);
    if (said.trim() !== "") out.push([to - said.trimStart().length, from + said.trimEnd().length]);
  };
  const spans = quotedSpans(line);
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    const within = spans.find(([from, to]) => i > from && i < to - 1);
    if ((within && i !== within[1] - 2) || !ENDS.includes(c) || (c === "." && ABBREVIATION.test(line.slice(0, i + 1)))) continue;
    let end = i + 1;
    while (end < line.length && CLOSERS.includes(line.charAt(end))) end++;
    // Fullwidth marks end a sentence with no space after them, as Chinese and Japanese write.
    if (end < line.length && !/\s/.test(line.charAt(end)) && !"。！？".includes(c)) continue;
    keep(start, end);
    start = end;
    i = end - 1;
  }
  keep(start, line.length);
  return out;
}
const sentences = (line: string) => sentenceSpans(line).map(([from, to]) => line.slice(from, to));

/**
 * A turn's last paragraph in its order: what it says before the question, the question (from its first
 * sentence that asks to its last, with what lies between them), and what it says after, each a slice of
 * it as written. A bold span is never cut: the question takes all of it, so a mark misread moves the cut
 * and changes no character. The paragraph stays whole when it is a list whose items ask (a list of
 * decisions, shown as a block), when it opens and ends asking, or when nothing outside quotes and code
 * ends in a question mark.
 */
export function splitQuestion(paragraph: string): { before: string; question: string; after: string } {
  const whole = { before: "", question: paragraph, after: "" };
  /** Its sentences, and its lines that are not prose (code, a list's items), which never ask. */
  const pieces: { span: Span; asks: boolean }[] = [];
  const fences = new Fences();
  let inItem = false;
  let next = 0;
  for (const line of paragraph.split("\n")) {
    const at = next;
    next += line.length + 1;
    if (line.trim() === "") continue;
    const code = fences.read(line) !== "text";
    // An item's own lines are indented under it.
    if (!code) inItem = LIST_ITEM.test(line) || (inItem && /^\s/.test(line));
    if (code || inItem) {
      if (!code && /[?？¿]/.test(unquoted(line))) return whole;
      pieces.push({ span: [at, at + line.trimEnd().length], asks: false });
    } else pieces.push(...sentenceSpans(line).map(([from, to]) => ({ span: [at + from, at + to] as const, asks: asks(line.slice(from, to)) })));
  }
  let first = pieces.findIndex((p) => p.asks);
  let end = pieces.findLastIndex((p) => p.asks) + 1;
  if (first < 0) return whole;
  const bold = boldSpans(paragraph);
  const startsInBold = (i: number) => bold.some(([from, to]) => pieces[i] !== undefined && from < pieces[i].span[0] && pieces[i].span[0] < to);
  while (startsInBold(first)) first--;
  while (startsInBold(end)) end++;
  if (first === 0 && end === pieces.length) return whole;
  const written = (run: typeof pieces) => {
    const [head, tail] = [run[0], run.at(-1)];
    return head && tail ? paragraph.slice(head.span[0], tail.span[1]) : "";
  };
  return { before: written(pieces.slice(0, first)), question: written(pieces.slice(first, end)), after: written(pieces.slice(end)) };
}

// ── Options a turn's question offers ────────────────────────────────────

/** What answers a question: the label sent and what the session says it means, if anything. */
type Option = { label: string; description?: string | undefined };
/** The question a turn ends with, what its message says before it and after it, and the options it lists for it. */
export type OfferedQuestion = { question: string; context: string; after: string; options: Option[]; several: boolean };

/** A question's options as the store keeps them: the labels and, when any says more, the descriptions beside them. */
export function storedOptions(options: Option[]): { options?: string[]; optionDescriptions?: string[] } {
  if (options.length === 0) return {};
  const descriptions = options.map((o) => o.description ?? "");
  return compact({ options: options.map((o) => o.label), optionDescriptions: descriptions.some((d) => d.trim() !== "") ? descriptions : undefined });
}

const OPTIONS_MAX = 8;
type LabelLimit = { chars: number; words: number };
/** An option's label is short; a longer one only in a list the question clearly offers to choose from. */
const OPTION_LABEL: LabelLimit = { chars: 80, words: 12 };
const OPTION_LABEL_CHOSEN: LabelLimit = { chars: 200, words: 40 };
/** A one-line item: a bullet, or a number or letter that counts from the first. */
const OPTION_ITEM = /^( {0,3})(?:([-*+•])|(\d{1,2})[.)]|([a-zA-Z])[.)])\s+(\S.*)$/;
/** The developer's convention for the option the session recommends. */
const RECOMMENDED = /\((?:recomendad[oa]|recommended)\)/i;
/** A question that asks to choose, in its folded words (no case, no accents). */
const CHOOSING =
  /\b(?:cual(?:es)?|prefier\w*|prefer\w*|elig\w*|elij\w*|escog\w*|escoj\w*|opcion(?:es)?|alternativas?|como (?:sigo|seguimos|continuo|continuamos|procedo|procedemos|lo hago|lo hacemos)|que (?:hago|hacemos)|por donde (?:sigo|seguimos|empiezo|empezamos)|which|choose|choice|options?|alternatives?|how (?:should|shall|do|would) (?:i|we|you like (?:me|us) to|you want (?:me|us) to) (?:proceed|continue|go on)|how to proceed|what (?:should|shall) (?:i|we) do)\b/;
/** A line that introduces a list of options. */
const INTRODUCING = /\b(?:opcion(?:es)?|alternativas?|caminos|options|alternatives|choices|ways)\b/;
/** A question that takes several of the options. */
const SEVERAL = /\b(?:cuales|which ones)\b/;
const folded = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The question a turn's message ends with and the options it offers for it, when the structure says
 * so unambiguously: a list right after the question (closing the message) or right before it, of
 * 2 to 8 one-line items of one kind (bullets, or numbers or letters counting from the first), none
 * asking, each a short label with an optional description after a colon or a dash; one question,
 * outside code; and a sign that it asks to choose (its words, the line introducing the list, or
 * exactly one item marked recommended). A label is the item as written before its description,
 * without bold marks; the list is then in the options alone. Undefined otherwise: the question, if
 * any, takes a free answer.
 */
export function offeredQuestion(last: string, before: string): OfferedQuestion | undefined {
  const earlier = before === "" ? [] : before.split(/\n\s*\n/);
  const lines = last.split("\n");
  const items = lines.map((l) => OPTION_ITEM.test(l));
  const first = items.indexOf(true);
  const end = items.lastIndexOf(true) + 1;
  if (first < 0) {
    // The list closes the paragraph before the question, maybe under a line introducing it.
    const listed = earlier.pop()?.split("\n") ?? [];
    const start = trailingItems(listed);
    if (start === undefined) return undefined;
    return offer({ question: last, intro: listed.slice(0, start), list: listed.slice(start), after: false, others: earlier });
  }
  if (items.slice(first, end).includes(false)) return undefined;
  if (end === lines.length) {
    // The list closes the message: the question is right before it, in its paragraph or the one before.
    const own = lines.slice(0, first);
    const question = own.length > 0 ? own.join("\n") : earlier.pop();
    return question === undefined ? undefined : offer({ question, intro: [], list: lines.slice(first), after: true, others: earlier });
  }
  // The question follows the list in the same paragraph.
  return offer({ question: lines.slice(end).join("\n"), intro: lines.slice(0, first), list: lines.slice(first, end), after: false, others: earlier });
}

/** Where the run of items closing `lines` starts; undefined when the last line is no item. */
function trailingItems(lines: string[]): number | undefined {
  let start = lines.length;
  while (start > 0 && OPTION_ITEM.test(lines[start - 1] ?? "")) start--;
  return start === lines.length ? undefined : start;
}

type Layout = {
  /** The text that asks, without the list. */
  question: string;
  /** The lines before the list in its own paragraph, when the question follows it. */
  intro: string[];
  list: string[];
  /** Whether the list follows the question. */
  after: boolean;
  /** The message's paragraphs before the question and the list. */
  others: string[];
};

function offer(at: Layout): OfferedQuestion | undefined {
  // A fence left open before them puts both inside a code block.
  if (endsInCode(at.others.join("\n")) || hasFence(at.question) || hasFence(at.intro.join("\n"))) return undefined;
  if (at.question.split("\n").some((l) => LIST_ITEM.test(l))) return undefined;
  const asked = askingSentences(at.question);
  if (asked.length !== 1) return undefined;
  if (at.after && !closesWithQuestion(at.question)) return undefined;
  // A list between two questions answers either.
  const above = at.intro.length > 0 ? at.intro.join("\n") : (at.others.at(-1) ?? "");
  if (!at.after && askingSentences(above).length > 0) return undefined;
  const words = folded(asked.join(" "));
  const recommended = at.list.filter((l) => RECOMMENDED.test(l)).length === 1;
  // A list under a question with one item recommended is a choice however long its items ("¿La hago ahora?").
  const options = optionItems(at.list, OPTION_LABEL) ?? (recommended ? optionItems(at.list, OPTION_LABEL_CHOSEN) : undefined);
  if (options === undefined) return undefined;
  const lastLine = (text: string | undefined) => text?.split("\n").filter((l) => l.trim() !== "").at(-1) ?? "";
  const lead = at.after ? lastLine(at.question) : at.intro.length > 0 ? lastLine(at.intro.join("\n")) : lastLine(at.others.at(-1));
  const introduced = /:\**$/.test(lead.trimEnd()) && INTRODUCING.test(folded(lead));
  if (!CHOOSING.test(words) && !introduced && !recommended) return undefined;
  const { before, question, after } = splitQuestion(at.question);
  return { question, context: joined([...at.others, at.intro.join("\n").trim(), before]), after, options, several: SEVERAL.test(words) };
}

/** The sentences of a paragraph that ask, outside quotes and code. */
function askingSentences(paragraph: string): string[] {
  return paragraph.split("\n").flatMap((line) => sentences(line).filter(asks));
}

type Asked = Pick<Question, "kind" | "text">;
/**
 * The words that tell a question from another. One read from a turn's end leaves out the prose between its first
 * and last sentences that ask, which each end words anew; one the CLI asked is all the question it wrote, and a
 * list or code may be what the question is about.
 */
function askedWords({ kind, text }: Asked): string {
  if (kind !== "waiting" || hasFence(text) || text.split("\n").some((l) => LIST_ITEM.test(l))) return text;
  const said = text.split("\n").flatMap(sentences);
  const [first, last] = [said.findIndex(asks), said.findLastIndex(asks)];
  return said.filter((sentence, i) => i < first || i > last || asks(sentence)).join(" ");
}

/** Whether two questions ask the same, so one of them may go: in doubt they do not, and both stay. */
export const sameQuestion = (a: Asked, b: Asked) => sameWords(a.text, b.text) || sameWords(askedWords(a), askedWords(b));

/** Whether the paragraph's last sentence asks, or introduces what follows (":") right after one that does. */
function closesWithQuestion(paragraph: string): boolean {
  const said = sentences(paragraph.split("\n").filter((l) => l.trim() !== "").at(-1) ?? "");
  const lastSaid = said.at(-1) ?? "";
  return asks(lastSaid) || (/:\**$/.test(lastSaid) && asks(said.at(-2) ?? ""));
}

/** The options of a list, when every line is an option item of one kind and indentation, in order; undefined otherwise. */
function optionItems(list: string[], limit: LabelLimit): Option[] | undefined {
  if (list.length < 2 || list.length > OPTIONS_MAX) return undefined;
  const out: Option[] = [];
  let shape: string | undefined;
  for (const [i, line] of list.entries()) {
    const m = OPTION_ITEM.exec(line.trimEnd());
    if (!m) return undefined;
    const [, indent, bullet, number, letter, item = ""] = m;
    const kind = `${indent}${bullet ?? (number !== undefined ? "1" : "a")}`;
    if ((shape ??= kind) !== kind) return undefined;
    if (number !== undefined && Number(number) !== i + 1) return undefined;
    if (letter !== undefined && letter.toLowerCase().charCodeAt(0) !== "a".charCodeAt(0) + i) return undefined;
    const option = readOption(item, limit);
    if (!option) return undefined;
    out.push(option);
  }
  const labels = out.map((o) => o.label.toLowerCase());
  return new Set(labels).size === labels.length ? out : undefined;
}

/** An item as an option: its label as written, without bold marks, and its description (after ": " or a spaced dash). */
function readOption(item: string, limit: LabelLimit): Option | undefined {
  if (/[?¿？]/.test(unquoted(item))) return undefined; // an item that asks is a question of its own
  const quoted = quotedSpans(item);
  const bold = boldSpans(item);
  /** Where the label's separator ends; a cut inside a quote or a bold span would split it. */
  let cut: number | undefined;
  let depth = 0;
  for (let i = 0; i < item.length && cut === undefined; i++) {
    const c = item.charAt(i);
    if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth > 0) depth--;
    // A colon that ends a bold label goes with its closing mark ("**A:** …").
    const end = c === ":" ? (bold.find(([, to]) => to - 2 === i + 1)?.[1] ?? i + 1) : i + 3;
    const separates = c === ":" ? /^(?:\s|$)/.test(item.slice(end)) : /^ [—–-] $/.test(item.slice(i, end));
    if (separates && depth === 0 && ![...quoted, ...bold].some(([from, to]) => from < end && end < to)) cut = end;
  }
  const fits = (label: string) => label !== "" && label.length <= limit.chars && label.split(/\s+/).length <= limit.words && sentences(label).length === 1;
  // An item too long to be a label whole has one in the bold that opens it ("**A: close it.** It is fast…").
  if (cut === undefined && bold[0]?.[0] === 0 && !fits(unbold(item).trim())) cut = bold[0][1];
  const label = (cut === undefined ? unbold(item) : unbold(item.slice(0, cut)).replace(/(?::| [—–-] )$/, "")).trim();
  if (!fits(label)) return undefined;
  return { label, description: cut === undefined ? "" : item.slice(cut).trim() };
}

/** The same text once Markdown marks, case, spacing and punctuation are set aside. */
export const sameWords = (a: string, b: string) => {
  const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return words(a) === words(b);
};

/**
 * The last paragraph is usually the question; what precedes it is context, trimmed from the start.
 * A last paragraph too long to show large is cut between lines, and its first lines join the context:
 * nothing of it is lost.
 */
export function splitLastParagraph(message: string): { last: string; before: string } {
  const paragraphs = message.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const lastRaw = paragraphs.pop() ?? message;
  let last = lastRaw;
  if (last.length > LAST_TEXT_MAX) {
    const lines = lastRaw.split("\n");
    let kept = lines.length - 1;
    while (kept > 0 && lines.slice(kept - 1).join("\n").length <= LAST_TEXT_MAX) kept--;
    last = lines.slice(kept).join("\n");
    if (last.length > LAST_TEXT_MAX) last = `…${last.slice(-LAST_TEXT_MAX)}`; // one line longer than the limit
    else if (kept > 0) paragraphs.push(lines.slice(0, kept).join("\n"));
  }
  const rest = paragraphs.join("\n\n");
  const before = rest.length > CONTEXT_MAX ? `…${rest.slice(-CONTEXT_MAX)}` : rest;
  return { last, before };
}
