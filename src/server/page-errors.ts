// The page's errors (POST /api/errors): checked, bounded and kept in the store's error log.
import { fields, int, list, nonEmpty, oneOf, optional, text } from "../core/check.ts";
import { type ErrorLog, type MinuteSpend, minuteEnd, minuteOf } from "../store/error-log.ts";
import { PAGE_DEVICES, PAGE_ERROR_COUNT_MAX, PAGE_ERROR_MAX, PAGE_ERROR_PATH_MAX, PAGE_ERRORS_BATCH_MAX, type PageError } from "../web/error-rules.js";

/** A full batch as JSON, each character escaped at worst (`\u0001`, six bytes), with room for the keys. */
export const PAGE_ERRORS_BODY_LIMIT = PAGE_ERRORS_BATCH_MAX * ((PAGE_ERROR_MAX + PAGE_ERROR_PATH_MAX) * 6 + 128) + 64;
/** Page errors the desk keeps in a minute, from all its pages together: a page in a loop cannot fill the disk. */
export const PAGE_ERRORS_KEPT_PER_MINUTE = 60;

function pageError(value: unknown, where: string): PageError {
  const f = fields(value, where);
  return {
    message: nonEmpty(f.message, `${where}.message`, PAGE_ERROR_MAX),
    path: text(f.path, `${where}.path`, PAGE_ERROR_PATH_MAX),
    device: oneOf(PAGE_DEVICES)(f.device, `${where}.device`),
    count: optional(f.count, `${where}.count`, (v, w) => int(v, w, 1, PAGE_ERROR_COUNT_MAX)) ?? 1,
  };
}

/** The body of POST /api/errors: `{ entries: [{ message, path, device, count? }] }`. */
export function readPageErrors(body: unknown): PageError[] {
  return list(fields(body, "body").entries, "entries", pageError, PAGE_ERRORS_BATCH_MAX);
}

/** How the page's errors read in the log: the device and page they came from, then the error (the log adds how many times). */
const pageErrorText = (e: PageError): string => `${e.device} ${e.path === "" ? "/" : e.path}: ${e.message}`;

/**
 * Keeps the page's errors, at most PAGE_ERRORS_KEPT_PER_MINUTE lines and the log's bytesPerMinute (its
 * LOG_SHARE_PER_MINUTE) a minute, from all pages together; past either they are dropped, which the log
 * says once a minute. An error the log only counts (the same again) spends none of it.
 */
export class PageErrors {
  private readonly log: ErrorLog;
  private readonly perMinute: number;
  private spend: MinuteSpend | undefined;

  constructor(log: ErrorLog, perMinute = PAGE_ERRORS_KEPT_PER_MINUTE) {
    this.log = log;
    this.perMinute = perMinute;
  }

  /** One request's errors, written under one hold of the log's lock; `logged` counts those written or counted, `dropped` the rest. */
  keep(entries: readonly PageError[], now = Date.now()): { logged: number; dropped: number } {
    const spend = { ...minuteOf(this.spend, now) }; // a copy, kept only once the log took the lines
    const told = `more than ${this.perMinute} page errors or ${this.log.bytesPerMinute} bytes of them in a minute: the rest are dropped until ${minuteEnd(spend)}`;
    const kept = this.log.keep("page", entries.map((e) => ({ text: pageErrorText(e), times: e.count })), { now: new Date(now), allowance: { spend, maxLines: this.perMinute, told } });
    if (kept === undefined) return { logged: 0, dropped: entries.length };
    this.spend = spend;
    return { logged: kept.written + kept.counted, dropped: kept.dropped };
  }
}
