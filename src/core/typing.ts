// Typing the developer's answer or message into a session's terminal as their own prompt
// (security-keys.md): which texts may be typed so, and what a captured screen says of the input line.
import { codePointOf, hiddenIn } from "../web/input-rules.js";
import type { Session, TypedInput } from "./protocol.ts";

/** What a capture of the terminal tells of its input line: empty, holding text, or not recognised (a dialog, a menu, a screen its adapter did not describe). */
export type InputLine = "empty" | "text" | "unknown";

/** How typing went: `typed`, in the terminal as typed; `line-busy`, its input line held text; `not-typed`, anything else kept it to its adapter's delivery. */
export type Typed = "typed" | "line-busy" | "not-typed";

/**
 * Types `text` into the terminal of `session` as the developer's prompt, or says why not; `typing` runs once
 * every check passed, before the line is read for the last time and the first key is sent. Throws
 * `TypedPartly` once a key may have been sent; any other error means nothing was.
 */
export type TypeIn = (session: Session, text: string, typing: () => void) => Typed;

/** Raised once a key may have reached the terminal: what was typed may stand in its input line unsent, and it is never delivered again. */
export class TypedPartly extends Error {
  override name = "TypedPartly";
}

/** The fewest characters of a rule around the input line: a few in a row in a reply are no frame. */
const RULE_MIN = 10;

/** A capture of a pane (`capture-pane -e`): its lines as shown, with the SGR escapes that style them, and its width in columns. */
export type Screen = { text: string; width: number };

/** What a capture holds: an SGR escape (its parameters kept), any other CSI or OSC escape, or one shown character. */
const SHOWN = /\u001b\[([0-9;:]*)m|\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|([^])/gu;

/** The characters `line` shows, each with whether it is drawn dim (SGR 2), as a suggestion or a placeholder is. */
function cells(line: string): { char: string; dim: boolean }[] {
  const out: { char: string; dim: boolean }[] = [];
  let dim = false;
  for (const [, sgr, char] of line.matchAll(SHOWN)) {
    if (char !== undefined) out.push({ char, dim });
    else if (sgr !== undefined) dim = dimAfter(sgr, dim);
  }
  return out;
}

/** Whether text is drawn dim after an SGR escape with `params`: 2 sets it, 0 (or none) and 22 clear it; a colour's own numbers are skipped. */
function dimAfter(params: string, dim: boolean): boolean {
  const p = params.split(";");
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "" || p[i] === "0" || p[i] === "22") dim = false;
    else if (p[i] === "2") dim = true;
    else if (p[i] === "38" || p[i] === "48" || p[i] === "58") i += p[i + 1] === "5" ? 2 : p[i + 1] === "2" ? 4 : 0;
  }
  return dim;
}

/**
 * Reads the input line of `screen` as `input` describes it: the one line between the screen's last two rules,
 * starting at column 0 with one of its marks; any number of lines may follow (the tool's hints, status line,
 * task list), none of them a rule. A rule is drawn from column 0 across the pane's whole width (the top one
 * may end in a label, the session's name), so a frame the conversation shows (indented) is never taken for it,
 * nor a rule or mark further up. The line is empty when nothing but blanks and dim text (the tool's
 * suggestion or placeholder, which typing replaces) follows its mark. Anything else is `unknown`, so only a
 * screen read as surely empty is typed into.
 */
export function inputLine(screen: Screen, input: TypedInput): InputLine {
  const rows = screen.text.split("\n").map(cells);
  const lines = rows.map((r) => r.map((c) => c.char).join("").trimEnd());
  const rule = (line: string) => [...line].length === screen.width && line.startsWith(input.rule.repeat(RULE_MIN)) && line.endsWith(input.rule);
  const [above, below] = lines.flatMap((l, i) => (rule(l) ? [i] : [])).slice(-2);
  if (above === undefined || below === undefined || lines[below] !== input.rule.repeat(screen.width)) return "unknown";
  const first = lines[above + 1];
  const mark = below - above > 1 && first !== undefined ? input.marks.find((m) => first.startsWith(m)) : undefined;
  if (mark === undefined) return "unknown";
  if (below - above > 2) return "text";
  const typed = (rows[above + 1] ?? []).slice([...mark].length).some((c) => !c.dim && !/\s/u.test(c.char));
  return typed ? "text" : "empty";
}

/**
 * Why `text` is not typed as the developer's prompt (it is delivered as its adapter does), or undefined when
 * it may be. A control or invisible character (but the line breaks a paste keeps) would type other than the
 * page showed, an escape even end the paste early; a text starting with one of the tool's command marks
 * (`/` a command, `!` a shell line, in one tool) would run instead of being read. A text the Enter after it
 * would not send stays unsent in the terminal: one ending in `\` (which makes that Enter a new line) or in a
 * word starting with one of the tool's completion marks (`@` a file, whose menu takes that Enter).
 */
export function untypable(text: string, input: TypedInput): string | undefined {
  const hidden = hiddenIn(text).find((h) => h.char !== "\n");
  if (hidden) return `it holds ${codePointOf(hidden.char)} at ${hidden.at}, which typing would not show as the page did`;
  const lead = input.commands.find((c) => text.trimStart().startsWith(c));
  if (lead !== undefined) return `it starts with ${JSON.stringify(lead)}, which the session's terminal runs as a command`;
  if (text.endsWith("\\")) return `it ends with "\\", which makes the Enter after it a new line instead of sending it`;
  const last = /(?:^|\s)(\S+)$/u.exec(text)?.[1] ?? "";
  const opener = input.completes.find((c) => last.startsWith(c));
  if (opener !== undefined) return `its last word starts with ${JSON.stringify(opener)}, whose completion menu takes the Enter after it instead of sending it`;
  return undefined;
}

/**
 * How long a typed text still waits to be seen arriving as a prompt after the session's turn ended (or after it
 * was typed, while the session waited): a message typed mid-turn waits in the terminal until the turn's next
 * step or its end, however long that takes.
 */
export const DESK_TYPED_MS = 30 * 60_000;
/** Typed texts a session keeps waiting to be seen at once. */
export const DESK_TYPED_KEPT = 10;

/** `text` as a terminal hands a prompt over: its line breaks as `\n`, without the blanks typing leaves at its ends. */
const asPrompt = (text: string) => text.replace(/\r\n?/g, "\n").replace(/^[ \t\n]+|[ \t\n]+$/g, "");

/**
 * Which of `typed` (texts the desk typed into a terminal, oldest first) the prompt it handed over holds: the
 * longest run of them in a row, joined by line breaks as a terminal joins prompts queued together, that the
 * prompt is or ends with; `before`, what precedes the run, which the developer typed ("" when nothing).
 * Undefined when the prompt ends with none of them.
 */
export function typedRun(typed: readonly string[], prompt: string): { from: number; to: number; before: string } | undefined {
  const said = asPrompt(prompt);
  let best: { from: number; to: number; before: string } | undefined;
  for (let from = 0; from < typed.length; from++) {
    for (let to = from + 1; to <= typed.length; to++) {
      const run = typed.slice(from, to).map(asPrompt).join("\n");
      if (run === "" || (said !== run && !said.endsWith(`\n${run}`))) continue;
      if (!best || to - from > best.to - best.from) best = { from, to, before: asPrompt(said.slice(0, -run.length)) };
    }
  }
  return best;
}
