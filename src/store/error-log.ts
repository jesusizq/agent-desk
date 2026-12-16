// The desk's error log: what failed in the server, on the page, in a CLI command or a provider's hooks, one line each, kept in the store for later.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { bool, fields, int, isoTime, list, oneOf, optional, text } from "../core/check.ts";
import { describeError } from "../web/error-rules.js";
import { HIDDEN } from "../web/input-rules.js";
import { appendRotating, ensureDir, isCode, LockBusy, readJson, rotatedFile, withLock, writeJson } from "./fsx.ts";
import type { StorePaths } from "./paths.ts";

/** Past it the log is renamed to `errors.log.1`, replacing the one before, so the two hold at most twice this. */
export const ERROR_LOG_MAX_BYTES = 1024 * 1024;
/** The most characters (code points) of one error kept: a stack with its causes fits, a runaway message is cut. */
export const ERROR_TEXT_MAX = 8000;
/**
 * The share of the log one source that runs unattended (the pages, the CLI, the hooks) may write in a
 * minute: a flood from it takes over an hour to rotate the server's own lines away (16 KiB of the 1 MiB),
 * and the log rotated keeps the hour before.
 */
export const LOG_SHARE_PER_MINUTE = 1 / 64;
/** The same error again within this of its line is counted, not written; the count is written once it passes. */
export const REPEAT_QUIET_MS = 10 * 60_000;
/** The most errors counted at once; past it the oldest is closed early, its count written. */
export const REPEATS_MAX = 200;
const MINUTE_MS = 60_000;

export const ERROR_SOURCES = ["server", "page", "cli", "adapter"] as const;
/** Who failed: the running desk, its page, a command of the CLI, or a provider's adapter (its hooks). */
export type ErrorSource = (typeof ERROR_SOURCES)[number];
/**
 * Short-lived processes that may fail at every run (a status line each second, a hook at every tool call):
 * their bytes a minute are bounded across processes, in the record of repeats; and they never wait for the
 * log's lock, as whoever ran them waits on their exit (a provider may read a hook's result only then), so
 * with the lock taken their failure stays on stderr only. The pages are bounded by the server (PageErrors).
 */
const SHORT_LIVED = ["cli", "adapter"] as const satisfies readonly ErrorSource[];
type ShortLived = (typeof SHORT_LIVED)[number];

/** The files of the log: the log itself, and its record of the errors being counted (`errors.recent.json`). */
export type ErrorLogFiles = Pick<StorePaths, "errorLog" | "errorRecent">;

export { describeError };

/** Why an error happened, without its stack: what a person reads where the stack would bury it. */
export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : describeError(error));

/** Runs every step, whatever the one before it did: what the steps that failed threw, in their order. */
export function runEvery(steps: readonly (() => unknown)[]): unknown[] {
  const failed: unknown[] = [];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      failed.push(error);
    }
  }
  return failed;
}

/** Runs every step (runEvery); one failure is raised as it is, several as one saying each. */
export function eachStep(steps: readonly (() => unknown)[]): void {
  const failed = runEvery(steps);
  if (failed.length === 1) throw failed[0];
  if (failed.length > 1) throw new Error(failed.map(reasonOf).join("; also, "), { cause: new AggregateError(failed) });
}

/** A line for whoever runs the process, in the one form every source uses: `agent-desk: <text>`. */
export const sayOnStderr = (text: string): void => void process.stderr.write(`agent-desk: ${text}\n`);

/** What failed, then why when there is a why. */
export const failureText = (what: string, error?: unknown): string => (error === undefined ? what : `${what}: ${describeError(error)}`);

/** One control or invisible character (HIDDEN finds them all, for `replace`). */
const HIDDEN_ONE = new RegExp(`^${HIDDEN.source}$`, "u");
/** A character as the log writes it: the backslash itself escaped first, so a literal `\n` cannot read as an escaped break. */
const escapeOf = (c: string): string => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : HIDDEN_ONE.test(c) ? `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}` : c);

/**
 * One line whatever it holds: a backslash as `\\`, line breaks as `\n`, other control and invisible
 * characters as `\u{…}`, so no text can fake a line or steer the terminal that prints it. Cut at
 * ERROR_TEXT_MAX code points between characters, never inside an escape or a surrogate pair.
 */
function oneLine(message: string): string {
  let out = "";
  let width = 0;
  let at = 0;
  for (const c of message) {
    const piece = escapeOf(c);
    const w = piece === c ? 1 : piece.length; // an escape is ASCII: one code point per unit
    if (width + w > ERROR_TEXT_MAX) return `${out}… (${[...message.slice(at)].length} more characters)`;
    out += piece;
    width += w;
    at += c.length;
  }
  return out;
}

/** Text as oneLine leaves it: nothing it escapes but the backslashes that begin its escapes. */
const isOneLine = (s: string): boolean => [...s].every((c) => c === "\\" || escapeOf(c) === c);

/** A line of the log from text already made one line. */
const lineOf = (source: ErrorSource, escaped: string, at: string): string => `${at} ${source} ${escaped}\n`;

/** The line kept for a message: `<ISO time> <source> <message>`. */
export const errorLine = (source: ErrorSource, message: string, now: Date): string => lineOf(source, oneLine(message), now.toISOString());

function linesOf(file: string): string[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return [];
    throw new Error(`could not read the error log ${file}: ${reasonOf(error)}`, { cause: error });
  }
  return raw.split("\n").filter((line) => line !== "");
}

/** What one source wrote in the current minute (`start`, ms since the epoch), and whether the log said it drops the rest. */
export type MinuteSpend = { start: number; lines: number; bytes: number; told: boolean };

/** The spend of the minute `now` falls in: `spend` while that minute lasts, a fresh one after. */
export const minuteOf = (spend: MinuteSpend | undefined, now: number): MinuteSpend =>
  spend !== undefined && now >= spend.start && now - spend.start < MINUTE_MS ? spend : { start: now, lines: 0, bytes: 0, told: false };

/** When the minute of `spend` ends: what is dropped is dropped until then. */
export const minuteEnd = (spend: MinuteSpend): string => new Date(spend.start + MINUTE_MS).toISOString();

/** Spends a line of `bytes` from the minute when it fits in `maxBytes` and `maxLines`; false, spending nothing, when it does not. */
function take(spend: MinuteSpend, bytes: number, maxBytes: number, maxLines: number): boolean {
  if (spend.lines >= maxLines || spend.bytes + bytes > maxBytes) return false;
  spend.lines++;
  spend.bytes += bytes;
  return true;
}

/** A source's allowance for the minute, beside the log's bytesPerMinute: what it spent, its most lines, and what the log says once it drops the rest. */
export type Allowance = { spend: MinuteSpend; maxLines: number; told: string };

/** An error to keep: its text, or its text and how many times it came before it was sent (the page counts its own). */
export type ErrorEntry = string | { text: string; times: number };

/** What an append did with its errors: written as lines, only counted (again within REPEAT_QUIET_MS), or dropped past the allowance. */
export type Kept = { written: number; counted: number; dropped: number };

/** `quiet`: the log's own failure is not said on stderr, as when stderr is a session's input (a hook's exit code 2). */
export type KeepOptions = { now?: Date; allowance?: Allowance; quiet?: boolean };

/** The lines were written, the record of repeats was not saved. */
class RecordNotSaved extends Error {
  readonly kept: Kept;

  constructor(message: string, kept: Kept, cause: unknown) {
    super(message, { cause });
    this.kept = kept;
  }
}

/** An error written at `since` and met `count` times since, the last at `last`; its text kept once it repeats, for the line that counts it. */
type Repeat = { key: string; source: ErrorSource; since: string; last: string; count: number; text?: string };
/** The record of repeats (`errors.recent.json`), shared by every writer under the log's lock. */
type Recent = { repeats: Repeat[]; minutes: Partial<Record<ShortLived, MinuteSpend>> };

const KEY = /^[0-9a-f]{32}$/;
const keyOf = (source: ErrorSource, escaped: string): string => createHash("sha256").update(`${source} ${escaped}`).digest("hex").slice(0, 32);

function repeatOf(value: unknown, where: string): Repeat {
  const f = fields(value, where);
  const key = text(f.key, `${where}.key`, 32);
  if (!KEY.test(key)) throw new Error(`${where}.key: expected 32 hex digits, got ${JSON.stringify(key)}`);
  const kept = optional(f.text, `${where}.text`, (v, w) => text(v, w, 2 * ERROR_TEXT_MAX + 100));
  if (kept !== undefined && !isOneLine(kept)) throw new Error(`${where}.text: holds a line break, control or invisible character the log escapes; a line written from it would not be one line`);
  return {
    key,
    source: oneOf(ERROR_SOURCES)(f.source, `${where}.source`),
    since: isoTime(f.since, `${where}.since`),
    last: isoTime(f.last, `${where}.last`),
    count: int(f.count, `${where}.count`),
    ...(kept === undefined ? {} : { text: kept }),
  };
}

function spendOf(value: unknown, where: string): MinuteSpend {
  const f = fields(value, where);
  return { start: int(f.start, `${where}.start`), lines: int(f.lines, `${where}.lines`), bytes: int(f.bytes, `${where}.bytes`), told: bool(f.told, `${where}.told`) };
}

function recentOf(value: unknown, where: string): Recent {
  const f = fields(value, where);
  const m = fields(f.minutes, `${where}.minutes`);
  const minutes: Recent["minutes"] = {};
  for (const source of SHORT_LIVED) {
    const spend = optional(m[source], `${where}.minutes.${source}`, spendOf);
    if (spend) minutes[source] = spend;
  }
  return { repeats: list(f.repeats, `${where}.repeats`, repeatOf, REPEATS_MAX), minutes };
}

const isShortLived = (source: ErrorSource): source is ShortLived => (SHORT_LIVED as readonly ErrorSource[]).includes(source);

/** What a repeat's line says of the times it was counted, `so far` while it is still counted. */
const countedText = (r: Repeat & { text: string }, sofar: boolean): string => `${r.text} (${r.count} more ${r.count === 1 ? "time" : "times"} until ${r.last}${sofar ? " so far" : ""})`;
const counted = (r: Repeat): r is Repeat & { text: string } => r.count > 0 && r.text !== undefined;

export class ErrorLog {
  readonly file: string;
  /** The record of the errors being counted and of each budgeted source's minute. */
  readonly recentFile: string;
  /** Past it the log rotates; what one unattended source may write in a minute is a share of it. */
  readonly maxBytes: number;
  /** Why the last append failed, said once on stderr until an append works again. */
  private failing: string | undefined;

  constructor(files: ErrorLogFiles, maxBytes = ERROR_LOG_MAX_BYTES) {
    this.file = files.errorLog;
    this.recentFile = files.errorRecent;
    this.maxBytes = maxBytes;
  }

  /** The log rotated away, the one before the current. */
  get previous(): string {
    return rotatedFile(this.file);
  }

  /** What one unattended source may write in a minute (LOG_SHARE_PER_MINUTE of the log). */
  get bytesPerMinute(): number {
    return Math.floor(this.maxBytes * LOG_SHARE_PER_MINUTE);
  }

  /**
   * The one way a process reports a failure: on stderr and in the log. `what` says what failed, with which
   * input; `error`, when given, why. The server's stderr is its journal and keeps the stack; elsewhere
   * stderr is read by a person (a hook's output in the session), who is told the reason, the log the stack.
   */
  report(source: ErrorSource, what: string, error?: unknown): void {
    const said = source === "server" || error === undefined ? failureText(what, error) : `${what}: ${reasonOf(error)}`;
    sayOnStderr(said);
    this.keep(source, failureText(what, error));
  }

  /**
   * Appends without throwing: whoever reports must not fail for the log. A failure is said on stderr unless
   * `quiet`, once until the reason changes or an append works again, so a full disk does not repeat it at
   * every error. Undefined when the lines could not be written.
   */
  keep(source: ErrorSource, messages: string | readonly ErrorEntry[], { now = new Date(), allowance, quiet = false }: KeepOptions = {}): Kept | undefined {
    try {
      const kept = this.append(source, messages, now, allowance);
      this.failing = undefined;
      return kept;
    } catch (error) {
      if (!quiet) this.sayFailing(source, error);
      return error instanceof RecordNotSaved ? error.kept : undefined;
    }
  }

  private sayFailing(source: ErrorSource, error: unknown): void {
    const reason = reasonOf(error);
    const said =
      error instanceof RecordNotSaved
        ? reason
        : error instanceof LockBusy
          ? `the error log ${this.file} is held by another process (${reason}), so this failure is not kept in it${source === "page" ? "" : ", only said on stderr"}`
          : `could not write the error log ${this.file} (${reason}); errors go to stderr only until it can`;
    if (said !== this.failing) sayOnStderr(said);
    this.failing = said;
  }

  /**
   * One line each, `<ISO time> <source> <message>`, all under one hold of the log's lock: every writer
   * (two desks on one store, the CLI, the hooks) holds it while it reads the record of repeats, checks the
   * size, rotates, appends and saves the record, so lines never mix and a rotation happens once.
   * The same text from the same source within REPEAT_QUIET_MS of its line is only counted (an entry's
   * `times` all at once), and once that passes one line says how many more times it came. A new line past
   * the minute's allowance (`allowance`, or a short-lived source's own in the record, both within
   * bytesPerMinute) is dropped, which the log says once that minute.
   */
  append(source: ErrorSource, messages: string | readonly ErrorEntry[], now = new Date(), allowance?: Allowance): Kept {
    const entries = (typeof messages === "string" ? [messages] : messages).map((m) => (typeof m === "string" ? { escaped: oneLine(m), times: 1 } : { escaped: oneLine(m.text), times: m.times }));
    const kept: Kept = { written: 0, counted: 0, dropped: 0 };
    if (entries.length === 0) return kept;
    ensureDir(path.dirname(this.file));
    return withLock(
      this.file,
      () => {
        const at = now.toISOString();
        const ms = now.getTime();
        const lines: string[] = [];
        const { recent, problem } = this.readRecent();
        if (problem !== undefined) lines.push(errorLine(source, `the error log's record of repeats could not be read, so it is replaced by an empty one (errors counted in it may be written again): ${problem}`, now));
        const close = (r: Repeat) => {
          if (counted(r)) lines.push(lineOf(r.source, countedText(r, false), at));
        };
        const open: Repeat[] = [];
        for (const r of recent.repeats) {
          if (Date.parse(r.since) + REPEAT_QUIET_MS > ms) open.push(r);
          else close(r);
        }
        const budget = allowance ?? this.allowanceOf(source, recent, ms);
        for (const { escaped, times } of entries) {
          const key = keyOf(source, escaped);
          const seen = open.find((r) => r.key === key);
          if (seen) {
            seen.count += times;
            seen.last = at;
            seen.text ??= escaped;
            kept.counted++;
            continue;
          }
          const line = lineOf(source, times > 1 ? `${escaped} (${times} times)` : escaped, at);
          if (budget && !take(budget.spend, Buffer.byteLength(line), this.bytesPerMinute, budget.maxLines)) {
            if (!budget.spend.told) lines.push(errorLine(source, budget.told, now));
            budget.spend.told = true;
            kept.dropped++;
            continue;
          }
          lines.push(line);
          kept.written++;
          open.push({ key, source, since: at, last: at, count: 0 });
        }
        for (const r of open.splice(0, Math.max(0, open.length - REPEATS_MAX))) close(r);
        this.write(lines);
        // After the lines, so none is lost; unsaved, the next append reads the record before this one: what
        // was counted here is lost, a repeat closed here is written again, and a new line's repeats are not counted.
        try {
          writeJson(this.recentFile, { repeats: open, minutes: recent.minutes } satisfies Recent);
        } catch (error) {
          throw new RecordNotSaved(`the error log's lines were written, but its record of repeats ${this.recentFile} could not be saved, so until it can a repeat may go uncounted or be written twice: ${reasonOf(error)}`, kept, error);
        }
        return kept;
      },
      isShortLived(source) ? { waitMs: 0 } : {},
    );
  }

  /** A short-lived source's allowance for the minute of `ms`, kept in the record; the caller holds the lock. */
  private allowanceOf(source: ErrorSource, recent: Recent, ms: number): Allowance | undefined {
    if (!isShortLived(source)) return undefined;
    const spend = minuteOf(recent.minutes[source], ms);
    recent.minutes[source] = spend;
    return { spend, maxLines: Number.POSITIVE_INFINITY, told: `more than ${this.bytesPerMinute} bytes of ${source} errors in a minute: the rest are dropped until ${minuteEnd(spend)}` };
  }

  /** Appends the lines, renaming a log that one would pass maxBytes; the caller holds the lock. */
  private write(lines: readonly string[]): void {
    appendRotating(this.file, lines, this.maxBytes);
  }

  /** The record of repeats, or an empty one and why it could not be read as one; the caller holds the lock. */
  private readRecent(): { recent: Recent; problem?: string } {
    try {
      const raw = readJson(this.recentFile);
      return { recent: raw === undefined ? { repeats: [], minutes: {} } : recentOf(raw, this.recentFile) };
    } catch (error) {
      return { recent: { repeats: [], minutes: {} }, problem: reasonOf(error) };
    }
  }

  /**
   * The last `n` lines, oldest first, across the log rotated away and the current one, with the errors
   * still being counted, `(N more times until <last> so far)`, each at its last time; read under the lock
   * so a rotation cannot fall between the reads. A record of repeats that cannot be read goes to `problems`.
   */
  last(n: number, problems: string[] = []): string[] {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`the error log's last lines are counted from 1, got ${n}`);
    if (!fs.existsSync(path.dirname(this.file))) return []; // nothing logged yet; locking would make the folder
    return withLock(this.file, () => {
      const { recent, problem } = this.readRecent();
      if (problem !== undefined) problems.push(`the errors being counted are not shown: ${problem}; the next error logged replaces the record`);
      const counting = recent.repeats
        .filter(counted)
        .toSorted((a, b) => a.last.localeCompare(b.last))
        .map((r) => lineOf(r.source, countedText(r, true), r.last).slice(0, -1));
      const lines: string[] = [];
      let next = 0;
      for (const line of [...linesOf(this.previous), ...linesOf(this.file)]) {
        for (; next < counting.length && (counting[next] ?? "") < line; next++) lines.push(counting[next] ?? "");
        lines.push(line);
      }
      return [...lines, ...counting.slice(next)].slice(-n);
    });
  }
}

/** A failure met again at every try (a file read at each request, a pass every few seconds), said once while it lasts: again only once it changed or a try worked. */
export class RecurringFailure {
  private current: string | undefined;

  /** This try failed for `why`: `say` runs only when that is news. */
  failed(why: string, say: () => void): void {
    if (why !== this.current) say();
    this.current = why;
  }

  /** This try worked: the next failure is news again. */
  worked(): void {
    this.current = undefined;
  }
}

/**
 * Keeps in the log an error about to end the process (uncaught, or a promise rejected with no handler),
 * which Node then prints and exits on as it always does: a monitor, so the process ends as it would without it.
 */
export function keepCrashes(log: ErrorLog, source: ErrorSource): void {
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    log.keep(source, failureText(origin === "unhandledRejection" ? "ended by a promise rejected with no handler" : "ended by an uncaught error", error));
  });
}
