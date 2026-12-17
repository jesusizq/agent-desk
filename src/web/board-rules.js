// @ts-check
// What a board's card is, as the core writes it and the page reads it: one module for both, which the desk also serves.

/** @typedef {import("../core/protocol.ts").ColumnName} ColumnName */

/**
 * The columns where a card keeps its lock: reaching the others releases it (nobody works a card waiting to be
 * started or finished). The one owner of that rule, for the writer, the notices and the page.
 * @type {Readonly<Record<ColumnName, boolean>>}
 */
export const HOLDS_LOCK = Object.freeze({ Doing: true, Waiting: true, Todo: false, Done: false });

/**
 * Whether a card in `column` keeps its lock (HOLDS_LOCK), narrowing it to those columns.
 * @param {ColumnName} column @returns {column is "Doing" | "Waiting"}
 */
export const holdsLock = (column) => HOLDS_LOCK[column];

/**
 * A card's id as written at the end of its title line, after "#": 6 lowercase hex characters with a letter and a
 * digit at least, so neither an issue's "#45" nor a word of hex letters after "#" reads as one.
 */
export const CARD_ID = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{6}$/;

/** A line's end that reads as a card's id: blanks, "#" and the id (CARD_ID), or the id alone after "#" at the line's start. */
const ID_END = /(^|[ \t]+)#([0-9a-f]{6})$/;

/**
 * `text` split at an id ending it (ID_END), as a card's title line is read: the text before it and the id, or
 * `text` whole when it ends in none.
 * @param {string} text @returns {{ before: string, id?: string }}
 */
export function idAtEnd(text) {
  const m = ID_END.exec(text);
  const id = m?.[2];
  if (m === null || id === undefined || !CARD_ID.test(id)) return { before: text };
  return { before: text.slice(0, m.index), id };
}

/** The months by name, English and Spanish, whole and short, each as its number. */
const MONTHS = /** @type {Readonly<Record<string, number>>} */ (Object.freeze({
  january: 1, jan: 1, enero: 1, ene: 1, february: 2, feb: 2, febrero: 2, march: 3, mar: 3, marzo: 3, april: 4, apr: 4,
  abril: 4, abr: 4, mayo: 5, june: 6, jun: 6, junio: 6, july: 7, jul: 7, julio: 7, august: 8, aug: 8,
  agosto: 8, ago: 8, september: 9, sep: 9, sept: 9, septiembre: 9, setiembre: 9, october: 10, oct: 10,
  octubre: 10, november: 11, nov: 11, noviembre: 11, december: 12, dec: 12, diciembre: 12, dic: 12,
}));
// No "set" (Spanish for September) and no "may" (English for can): "set 2 flags" and "step 3 may fail" are English. Longest first, so "marzo" is read whole, not as "mar".
const MONTH = `(${Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|")})(?!\\p{L})\\.?`;
/** Short months that are common words written lowercase ("2 dec places", "sep 3 parser", "4 mar tests"): read only capitalised or with a year. */
const WORDY = new Set(["dec", "sep", "mar"]);
const DAY = "(\\d{1,2})(?:st|nd|rd|th|º)?";
/** Not inside a word, a number, a path or a hyphenated id ("rv-mxhbx3ro-000078bb7eb", "GHSA-2xp9-vwfh-vxw4"). */
const BEFORE = "(?<![\\p{L}\\p{N}_\\-./#])";
const AFTER = "(?![\\p{L}\\p{N}_\\-/]|[.,][\\p{L}\\p{N}])";
/** The dates a text may hold, each with how to read its day, month and year from its groups. */
const DATES = /** @type {const} */ ([
  { re: new RegExp(`${BEFORE}(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?${AFTER}`, "gu"), day: 1, month: 2, year: 3 },
  { re: new RegExp(`${BEFORE}(\\d{4})-(\\d{2})-(\\d{2})(?![\\p{N}\\-])`, "gu"), day: 3, month: 2, year: 1 },
  { re: new RegExp(`${BEFORE}${DAY}\\s+(?:de\\s+)?${MONTH}(?:,?\\s+(?:de\\s+)?(\\d{4}))?(?![\\p{L}\\p{N}])`, "giu"), day: 1, month: 2, year: 3 },
  { re: new RegExp(`${BEFORE}${MONTH}\\s+${DAY}(?:,?\\s+(\\d{4}))?(?![\\p{L}\\p{N}])`, "giu"), day: 2, month: 1, year: 3 },
]);
/** A commit hash: 7 to 40 hex characters with a letter and a digit at least, not part of a word, a path or a hyphenated id. */
const HASH = /(?<![\p{L}\p{N}_\-#/])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}(?![\p{L}\p{N}_\-/]|[.][\p{L}\p{N}])/gu;

/**
 * A hash or a date found in a text, where it starts (`at`); `yearless`, a date written without its year.
 * @typedef {{ word: string, at: number, kind: "hash" } | { word: string, at: number, kind: "date", date: Date, yearless: boolean }} Dated
 */

/** The day `y`-`m`-`d` at local midnight, or undefined when there is no such day (31/2). @param {number} y @param {number} m @param {number} d */
function dayOf(y, m, d) {
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? date : undefined;
}

/** `today` at local midnight. @param {Date} today */
const midnight = (today) => new Date(today.getFullYear(), today.getMonth(), today.getDate());

/**
 * The day a date without a year means: the one nearest `today` ("11/01" written in December is next January),
 * the later of two as near; undefined when no year around has it (29/2). @param {number} m @param {number} d @param {Date} today
 * @returns {Date | undefined}
 */
function nearest(m, d, today) {
  const now = midnight(today).getTime();
  const away = (/** @type {Date} */ x) => Math.abs(x.getTime() - now);
  return [-1, 0, 1].map((k) => dayOf(today.getFullYear() + k, m, d)).reduce((best, x) => (x === undefined || (best !== undefined && away(best) < away(x)) ? best : x), undefined);
}

/**
 * The commit hashes and dates `text` holds, in its order: a date as d/m, d/m/yy, d/m/yyyy, yyyy-mm-dd or a day
 * and a month in words (English or Spanish), its day read against `today` when it has no year (nearest).
 * @param {string} text @param {Date} today @returns {Dated[]}
 */
function datedIn(text, today) {
  /** @type {Dated[]} */
  const found = [...text.matchAll(HASH)].map((m) => ({ word: m[0], at: m.index, kind: "hash" }));
  for (const { re, day, month, year } of DATES) {
    for (const m of text.matchAll(re)) {
      const d = Number(m[day]);
      const name = m[month] ?? "";
      const mo = /^\d+$/.test(name) ? Number(name) : (MONTHS[name.toLowerCase()] ?? 0);
      const y = m[year] === undefined ? undefined : m[year].length === 2 ? 2000 + Number(m[year]) : Number(m[year]);
      if (y === undefined && WORDY.has(name)) continue;
      const date = y === undefined ? nearest(mo, d, today) : dayOf(y, mo, d);
      if (date !== undefined) found.push({ word: m[0].trim(), at: m.index, kind: "date", date, yearless: y === undefined });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * The first word of `text` that tells how things got where they are, not how they stand ("State, not a diary"):
 * a commit hash, or a date before `today`; undefined when it holds neither. A date of today or later (a deadline)
 * stands. @param {string} text @param {Date} today @returns {Dated | undefined}
 */
export function staleWord(text, today) {
  const from = midnight(today).getTime();
  return datedIn(text, today).find((x) => x.kind === "hash" || x.date.getTime() < from);
}

/** The dates of `text` already past on `today`: a deadline a card still carries once its day has gone. @param {string} text @param {Date} today @returns {string[]} */
export function passedDates(text, today) {
  const from = midnight(today).getTime();
  return datedIn(text, today).flatMap((x) => (x.kind === "date" && x.date.getTime() < from ? [x.word] : []));
}

/**
 * The deadlines a card still to finish carries past `today`, as written: in its title, its waits line and its open
 * subtasks, each once. What `board show` and the card's window say of it.
 * @param {Pick<import("../core/protocol.ts").Card, "title" | "waits" | "subtasks">} card @param {Date} today @returns {string[]}
 */
export function cardPassed(card, today) {
  const lines = [card.title, card.waits ?? "", ...card.subtasks.filter((s) => !s.done).map((s) => s.text)];
  return [...new Set(lines.flatMap((line) => passedDates(line, today)))];
}
