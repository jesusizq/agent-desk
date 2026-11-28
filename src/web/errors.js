// @ts-check
// The page's errors kept in the desk's error log (POST /api/errors), a phone's above all, whose console
// nobody reads: gathered for a moment, the same one again counted, at most a few a minute.
import { PAGE_ERROR_COUNT_MAX, PAGE_ERROR_MAX, PAGE_ERROR_PATH_MAX, PAGE_ERRORS_BATCH_MAX, PAGE_ERRORS_PER_MINUTE } from "./error-rules.js";
import { SECRET_HEADER } from "./headers.js";
import { ONE_COLUMN } from "./layout.js";
import { ON_THIS_MACHINE, secret } from "./state.js";

/** @typedef {import("./error-rules.js").PageError} PageError */
/** @typedef {import("./error-rules.js").PageDevice} PageDevice */

/** How long errors gather before they are sent together. */
const GATHER_MS = 2000;
const MINUTE_MS = 60_000;
/** What a page going away may still send: browsers cap the bodies of keepalive requests at 64 KiB in all. */
const KEEPALIVE_BYTES = 60 * 1024;

/** What waits to be sent, by its text. @type {Map<string, PageError>} */
const waiting = new Map();
/**
 * What was logged already, or is never to be: a failed request is logged where it failed, not again by
 * the toast that shows it. @type {WeakSet<object>}
 */
const handled = new WeakSet();
let minuteStart = 0;
let inMinute = 0;
let dropped = 0;
let timer = 0;
/** Says, when the minute ends, how many of its errors were not sent. */
let droppedTimer = 0;

/** @returns {PageDevice} */
const device = () => (ON_THIS_MACHINE ? "computer" : ONE_COLUMN.matches ? "phone" : "other device");

/**
 * An error the page met, with the stack of what caused it (or where, as text); a cause logged already is
 * not logged again. @param {string} message @param {unknown} [cause]
 */
export function logError(message, cause) {
  const detail = cause instanceof Error ? cause.stack : typeof cause === "string" ? cause : undefined;
  if (once(cause)) keep(detail ? `${message}\n${detail}` : message);
}

/** A request the desk refused or failed, said where it failed: its stack would only name the page's request helpers. @param {string} message @param {unknown} cause */
export function logRequestError(message, cause) {
  if (once(cause)) keep(message);
}

/** A failure that is not for the log (server.js, worthLogging): neither it, nor a toast showing it, nor an error wrapping it is sent. @param {unknown} cause */
export function passOver(cause) {
  if (typeof cause === "object" && cause !== null) handled.add(cause);
}

/** Whether `cause` is new to the log, marking it handled: one wrapping an error handled already (its `cause`) is not. @param {unknown} cause */
function once(cause) {
  if (typeof cause !== "object" || cause === null) return true;
  // A few links deep at most: a cause can be made to point back at itself.
  for (let c = /** @type {unknown} */ (cause), depth = 0; typeof c === "object" && c !== null && depth < 8; c = c instanceof Error ? c.cause : undefined, depth++) if (handled.has(c)) return false;
  handled.add(cause);
  return true;
}

/** @param {string} message */
function keep(message) {
  const text = (message.trim() || "an error with no message").slice(0, PAGE_ERROR_MAX);
  const same = waiting.get(text);
  if (same) {
    same.count = Math.min(same.count + 1, PAGE_ERROR_COUNT_MAX);
    return;
  }
  const now = Date.now();
  if (now - minuteStart >= MINUTE_MS) newMinute(now);
  if (inMinute >= PAGE_ERRORS_PER_MINUTE) {
    dropped++;
    droppedTimer ||= window.setTimeout(() => newMinute(Date.now()), minuteStart + MINUTE_MS - now);
    return;
  }
  add(text);
}

/** A new minute of errors, the first saying how many of the minute before were not sent, as soon as it ends. @param {number} now */
function newMinute(now) {
  clearTimeout(droppedTimer);
  droppedTimer = 0;
  [minuteStart, inMinute] = [now, 0];
  if (dropped > 0) add(`${dropped} more page errors in the minute before were not sent: past the page's limit of ${PAGE_ERRORS_PER_MINUTE} a minute`);
  dropped = 0;
}

/** @param {string} message */
function add(message) {
  inMinute++;
  waiting.set(message, { message, path: (location.pathname + location.hash).slice(0, PAGE_ERROR_PATH_MAX), device: device(), count: 1 });
  if (waiting.size >= PAGE_ERRORS_BATCH_MAX) return send();
  timer ||= window.setTimeout(send, GATHER_MS);
}

/** The body that sends these, as long as it fits in `bytes`: the first entries, the rest left out. @param {PageError[]} entries @param {number} bytes */
function bodyOf(entries, bytes) {
  const size = (/** @type {PageError[]} */ some) => new TextEncoder().encode(JSON.stringify({ entries: some })).length;
  let fit = entries.length;
  while (fit > 0 && size(entries.slice(0, fit)) > bytes) fit--;
  return JSON.stringify({ entries: entries.slice(0, fit) });
}

/**
 * Sends what waits. Offline, locked behind the PIN, or refused, the errors are dropped: nothing more is
 * logged about it, as that would fail the same way and loop. `keepalive` lets it leave as the page goes,
 * with what fits in what the browser lets a closing page send.
 * @param {boolean} [keepalive]
 */
function send(keepalive = false) {
  clearTimeout(timer);
  timer = 0;
  if (waiting.size === 0) return;
  const entries = [...waiting.values()];
  waiting.clear();
  const body = keepalive ? bodyOf(entries, KEEPALIVE_BYTES) : JSON.stringify({ entries });
  const init = { method: "POST", headers: { "Content-Type": "application/json", [SECRET_HEADER]: secret }, body, keepalive };
  fetch("/api/errors", init).catch(() => {}); // dropped on purpose, see above
}
addEventListener("pagehide", () => send(true));
