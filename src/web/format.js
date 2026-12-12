// @ts-check
// Formatting: times, durations, sizes, colours and the lines read out of session text.
import { unbold } from "./mark-rules.js";
import { TEXT } from "./text.js";

/** Projects' and providers' colours: none near a state's (indigo, blue, orange, red, green, grey), so a square never reads as one. */
const PALETTE = /** @type {const} */ (["#14b8a6", "#c98a1a", "#ec4899", "#84cc16", "#a855f7"]);

/** The first line of a message, without Markdown markers. @param {string} text */
export const firstLine = (text) => unbold((text.split("\n").map((l) => l.trim()).find(Boolean) ?? "").replace(/^(?:#+|[-*>]|\d+[.)])\s+/, "")).replaceAll("`", "");

/** Where a text's colour falls in the palette, the same on every device. @param {string} text */
const slotOf = (text) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length;
/** @param {string} text */
export const color = (text) => PALETTE[slotOf(text)] ?? PALETTE[0];
/**
 * Distinct colours for names seen in this order: each keeps its own slot, or takes the next one free, so
 * two projects share a colour only once the palette runs out. @param {string[]} names oldest first
 */
export function distinctColors(names) {
  /** @type {Map<string, string>} */
  const colors = new Map();
  const taken = new Set();
  for (const name of names) {
    let slot = slotOf(name);
    for (let tries = 0; taken.has(slot) && tries < PALETTE.length; tries++) slot = (slot + 1) % PALETTE.length;
    taken.add(slot);
    colors.set(name, PALETTE[slot] ?? PALETTE[0]);
  }
  return colors;
}
/** @param {string} iso */
export const hm = (iso) => new Date(iso).toTimeString().slice(0, 5);
/** @param {string} iso @param {number} [to] */
const minutes = (iso, to = Date.now()) => Math.max(0, Math.round((to - Date.parse(iso)) / 60000));
/** @param {number} m */
export function duration(m) {
  if (m < 1) return TEXT.now;
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  if (hours < 48) return `${hours} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.floor(hours / 24)} d${hours % 24 ? ` ${hours % 24} h` : ""}`;
}
/** When something happened: its time today, its day too before then. @param {string} iso */
export const stamp = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? hm(iso) : dayLabel(iso));
/** A time to come as a clock time, with its weekday once it is not today. @param {string} iso */
export function clockAt(iso) {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hm(iso) : `${d.toLocaleDateString(TEXT.locale, { weekday: "short" })} ${hm(iso)}`;
}
/** @param {string} iso @param {string} [until] */
export const ago = (iso, until) => duration(minutes(iso, until ? Date.parse(until) : Date.now()));
/** @param {number} bytes */
export const gb = (bytes) => (bytes > 0 && bytes < 0.05e9 ? "< 0.1 GB" : `${(bytes / 1e9).toFixed(1)} GB`);

/** @param {string} provider */
export const providerMark = (provider) =>
  provider.split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, 2).toUpperCase() || "?";

/** The line of a question that asks (the line introducing a list of them, or its first line), without list markers. @param {string} text */
export function headline(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const item = /^(?:[-*•]|\d+[.)])\s+/;
  // Several questions in a list: the line that introduces them names them all.
  const first = lines.findIndex((l) => item.test(l));
  const intro = first > 0 && lines.filter((l) => item.test(l) && /[?¿]/.test(l)).length > 1 && /:$/.test(lines[first - 1] ?? "") ? lines[first - 1] : undefined;
  const asking = (intro ?? lines.find((l) => /[?¿]/.test(l)) ?? lines[0] ?? "").replace(item, "");
  if (asking.length <= 240) return asking;
  // A long paragraph: the sentence that asks, cut at a word if it is still too long.
  const sentence = asking.split(/(?<=[.!?…;])\s+/).find((x) => /[?¿]/.test(x)) ?? asking;
  return sentence.length > 240 ? `${sentence.slice(0, 240).replace(/\s+\S*$/, "")}…` : sentence;
}

/** @param {string} iso */
export function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 864e5);
  const t = TEXT.days;
  return days <= 0 ? `${t.today} ${hm(iso)}` : days === 1 ? `${t.yesterday} ${hm(iso)}` : `${d.toLocaleDateString(TEXT.locale, { day: "numeric", month: "short" })} ${hm(iso)}`;
}
