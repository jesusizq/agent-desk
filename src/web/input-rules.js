// @ts-check
// What the desk accepts as input, which the page checks too before sending: one module for the core,
// the server and the page, which the desk also serves.

const CONTROL_CHARS = String.raw`\u0000-\u001f\u007f-\u009f\u2028\u2029`;
const INVISIBLE_CHARS = String.raw`\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\u2800`;
/** Characters that break a one-line text: control characters and Unicode line separators. */
export const CONTROL = new RegExp(`[${CONTROL_CHARS}]`);
/** Bidi, format and blank characters and lone surrogates: the page would show other words than those sent. */
export const INVISIBLE = new RegExp(`[${INVISIBLE_CHARS}]`, "u");
/** Every character CONTROL or INVISIBLE finds, all of them, to replace (only with `replace`: its `g` flag keeps `lastIndex` between calls). */
export const HIDDEN = new RegExp(`[${CONTROL_CHARS}${INVISIBLE_CHARS}]`, "gu");
// An emoji, whose joiners, selectors and tags draw one picture: a tag flag or a ZWJ sequence Unicode
// recommends (RGI, the platform's own list), a pictograph with a skin tone or a selector, or a keycap.
// A selector only after an emoji (not a skin tone, an unassigned pictograph or another selector); twins that differ by one are the board's to refuse.
const PICTOGRAPH = String.raw`(?:(?=\p{Emoji})\p{Extended_Pictographic}[\u{FE0E}\u{FE0F}]|\p{Extended_Pictographic}\p{Emoji_Modifier}?)`;
const EMOJI = String.raw`\p{RGI_Emoji_Tag_Sequence}|\p{RGI_Emoji_ZWJ_Sequence}|${PICTOGRAPH}|[#*0-9]\u{FE0F}?\u{20E3}`;
const HIDDEN_OR_EMOJI = (() => {
  try {
    // The v flag, for properties of strings: each takes its longest sequence first, so a ZWJ is kept only inside one.
    return new RegExp(`(${EMOJI})|[${CONTROL_CHARS}${INVISIBLE_CHARS}]`, "gv");
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    // Intended: a browser without the v flag (Safari < 17, Chrome < 112) finds an emoji's joiners hidden too; the server decides.
    return new RegExp(`((?!))|[${CONTROL_CHARS}${INVISIBLE_CHARS}]`, "gu");
  }
})();
/**
 * Each character of `text` CONTROL or INVISIBLE finds but those an emoji draws, with its index: a stray joiner
 * or selector, or a joiner between pictographs that form no RGI sequence, hides as any other invisible character.
 * The one rule of what is hidden in a text for a session or the board, but a line typed by keys (shellLineProblem).
 * @param {string} text @returns {{ at: number, char: string }[]}
 */
export const hiddenIn = (text) => [...text.matchAll(HIDDEN_OR_EMOJI)].flatMap((m) => (m[1] === undefined ? [{ at: m.index, char: m[0] }] : []));
/**
 * What to do about the hidden character `hidden` (as hiddenIn found it) in `text`: `fallback` (remove it), except
 * for a ZWJ between two pictographs, an emoji typed without its selector, which removing would split in two.
 * @param {string} text @param {{ at: number, char: string }} hidden @param {string} fallback
 */
export const hiddenAdvice = (text, hidden, fallback) => {
  const pictograph = /^\p{Extended_Pictographic}$/u;
  const joins = hidden.char === "\u200D" && pictograph.test([...text.slice(0, hidden.at)].at(-1) ?? "") && pictograph.test([...text.slice(hidden.at + 1)][0] ?? "");
  return joins ? "it joins an emoji typed without its selector (U+FE0F): retype the emoji from the keyboard or pick it from the emoji picker, as without the character it splits in two" : fallback;
};
/**
 * `text` with each character hiddenIn finds replaced by `by`, the emoji it keeps whole: a text cleaned to be sent.
 * @param {string} text @param {string} [by] @returns {string}
 */
export const withoutHidden = (text, by = "") => text.replace(HIDDEN_OR_EMOJI, (_, /** @type {string | undefined} */ emoji) => emoji ?? by);
/**
 * `text` without the spaces, tabs and line breaks typing or pasting leaves at its ends: only ASCII ones, so a
 * hidden or non-ASCII blank character there stays, for the check to name it (trim() would drop it unseen).
 * @param {string} text
 */
export const lineTrim = (text) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
/** `c`'s code point as Unicode writes it, as U+200B. @param {string} c */
export const codePointOf = (c) => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
/** `re`'s flags with `g`, for a pattern built from it that replaces every match (a second `g` throws). @param {RegExp} re */
export const everyMatchFlags = (re) => (re.global ? re.flags : `${re.flags}g`);

/** The most characters of a shell command a session suggests the developer run in its terminal: one typed piece. */
export const SHELL_LINE_MAX = 400;
/** @typedef {"long" | "hidden" | "spaces" | "end"} ShellLineProblem */
/**
 * Why a one-line `! ` command would not be typed into a terminal exactly as written; null when it would.
 * It types nothing but itself only without control, invisible or non-space blank characters and without
 * two spaces in a row (all of which a typed line drops or collapses), and without a last `;` (tmux reads it
 * as the end of its command) or `\` (a prompt may read it and Enter as a new line).
 * @param {string} line the command, trimmed @returns {ShellLineProblem | null}
 */
export function shellLineProblem(line) {
  if (line.length > SHELL_LINE_MAX) return "long";
  // Not hiddenIn: a line the keys endpoint types (this, compactInstructionsLine) takes no emoji joiner or selector either.
  if (CONTROL.test(line) || INVISIBLE.test(line) || /[^\S ]/.test(line)) return "hidden";
  if (line.includes("  ")) return "spaces";
  if (/[;\\]$/.test(line)) return "end";
  return null;
}

/** The longest link to a local preview the desk takes. */
export const LOCAL_URL_MAX = 2000;
/** The start of an address on this machine: http(s) to its loopback, by name or number. */
export const LOCAL_ORIGIN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/;
/** A local preview, the one kind of page the desk links to: http(s) to this machine, a port, a path with no space. */
export const LOCAL_URL = new RegExp(String.raw`${LOCAL_ORIGIN.source}(:\d{1,5})?(\/[^\s]*)?$`);

/** Saved replies: the phrases the developer sends sessions again and again, sent from the desk with one tap. */
export const SAVED_REPLIES_MAX = 20;
export const SAVED_REPLY_MAX = 500;

/** Results marked seen in one request at most: every result the desk lists, in one go. */
export const SEEN_IDS_MAX = 5000;

/**
 * The id the page gives each message it sends from a conversation, posted with it so the desk delivers it
 * once however often it is posted: a random UUID (crypto.randomUUID), unique across devices and reloads.
 */
export const SEND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The most bytes (UTF-8) of a first message a session is started with: it travels as one argument of the
 * tmux command that starts it, which takes 16 364 bytes in all (TMUX_COMMAND_MAX), the folder and the
 * tool's own arguments included.
 */
export const START_MESSAGE_MAX_BYTES = 12_000;

/**
 * How long a session started from the page counts as starting: past it, its window is long gone or closed. The
 * page stops saying it starts, and the desk drops the card it was to take at its first start (CardTake).
 */
export const STARTING_KEPT_MS = 5 * 60_000;
