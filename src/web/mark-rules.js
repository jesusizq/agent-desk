// @ts-check
// How the desk reads the marks of a session's text: one module for the page, which draws them, and an adapter,
// which cuts that text in parts.

/** Inline code, with its marks, as the source of a pattern. */
export const CODE = "`[^`\\n]+`";
/** What a bold span may start right after and end right before, besides a space or the text's edge; fullwidth marks take no space. */
const OPENING = "([{\"'«“‘¿¡—–（「『《【，。、！？；：";
const CLOSING = ")]}\"'»”’.,;:!?…—–）」』》】，。、！？；：";
/** Code, whose stars are its own; a line's end no bold crosses (a blank line, code or a list's item follows); a run of stars. */
const MARKS = new RegExp(`${CODE}|(\\n(?=[^\\S\\n]*(?:\\n|\`\`\`|~~~|[-*+•]\\s|\\d+[.)]\\s)))|(\\*{2,})`, "g");

/**
 * Whether a mark may stand beside the character at `at`, looking `step` away from it: a space, the edge or one of
 * `marks`. A straight quote is both an opening and a closing one, so what lies past it tells which (`**"Save"**?`).
 * @param {string} text @param {number} at @param {-1 | 1} step @param {string} marks
 */
function borders(text, at, step, marks) {
  const free = (/** @type {string} */ c) => c === "" || /\s/.test(c) || marks.includes(c);
  const c = text.charAt(at);
  return free(c) && (!/["']/.test(c) || free(text.charAt(at + step)));
}

/**
 * The bold spans of a text, marks included, each [start, end): only those beyond doubt. A mark opens at a word's start
 * and closes at its end, never beside a path's slash (`src/**`, `2**3`, `a**b` do neither), and one opening mark has one
 * closing mark: with two to choose from (`**kwargs and **this**`) any pair could hide part of a name, so none is bold.
 * @param {string} text @returns {[start: number, end: number][]}
 */
export function boldSpans(text) {
  /** @type {[number, number][]} */
  const spans = [];
  /** @type {number[]} */
  let opened = [];
  /** @type {number[]} */
  let closed = [];
  const settle = () => {
    const [start, end] = [opened[0], closed[0]];
    if (start !== undefined && end !== undefined && opened.length === 1 && closed.length === 1) spans.push([start, end]);
    opened = [];
    closed = [];
  };
  for (const { 0: { length }, 1: edge, 2: stars, index } of text.matchAll(MARKS)) {
    if (edge !== undefined) settle();
    // A third star is the text's own (`***.tmp**`); more are no mark.
    if (stars === undefined || length > 3) continue;
    const opens = borders(text, index - 1, -1, OPENING) && /[^\s/\\]/.test(text.charAt(index + length));
    const closes = borders(text, index + length, 1, CLOSING) && /[^\s/\\]/.test(text.charAt(index - 1));
    if (opens === closes) continue;
    if (opens) {
      if (closed.length > 0) settle();
      opened.push(index);
    } else if (opened.length > 0) closed.push(index + length);
  }
  settle();
  return spans;
}

/** A text without the marks of its bold spans. @param {string} text */
export function unbold(text) {
  let out = "";
  let from = 0;
  for (const [start, end] of boldSpans(text)) {
    out += text.slice(from, start) + text.slice(start + 2, end - 2);
    from = end;
  }
  return out + text.slice(from);
}
