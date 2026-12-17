// @ts-check
// What the window marks as it shows it: its session's message read, and its results seen; each once, however often it redraws.
import { dialog } from "./dom.js";
import { markResultsSeen } from "./result.js";
import { post, run } from "./server.js";
import { readUpTo } from "./state.js";

/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {import("../core/protocol.ts").Result} Result */

/** What was asked to be marked, each with when a drawing may ask again: never, unless its post failed. @type {Map<string, number>} */
const asked = new Map();
// A mark that failed is asked again at a later drawing, never at the one its own error message makes.
const RETRY_MS = 30_000;

/** The window opened anew: what it could not mark before is asked again at once. */
export const askAgain = () => asked.clear();

/**
 * Posts the mark of those of `keys` not asked yet, where a tab shown draws them.
 * @param {string[]} keys @param {(due: string[]) => Promise<unknown>} mark
 */
function markOnce(keys, mark) {
  if (document.hidden) return;
  const due = keys.filter((k) => (asked.get(k) ?? 0) <= Date.now());
  if (!due.length) return;
  for (const k of due) asked.set(k, Infinity);
  const sent = mark(due);
  // run() says what failed; this branch only lets a later drawing ask again.
  sent.catch(() => due.forEach((k) => asked.set(k, Date.now() + RETRY_MS)));
  run(sent);
}

/** Marks a session read up to readUpTo, once for each message. @param {Session} s */
export function markRead(s) {
  const upTo = readUpTo(s);
  if (upTo !== null) markOnce([`read ${s.id} ${upTo}`], () => post(`/api/sessions/${encodeURIComponent(s.id)}/read`));
}

/** Marks seen the results drawn, those arrived since the window opened too. @param {readonly Result[]} results not seen yet */
export const seeResults = (results) => markOnce(results.map((r) => r.id), (due) => markResultsSeen(results.filter((r) => due.includes(r.id))));

/** Back to the board with the session new again: left open, the window would mark it read at once. @param {Session} s */
export function markUnread(s) {
  dialog("session").close();
  run(post(`/api/sessions/${encodeURIComponent(s.id)}/unread`));
}
