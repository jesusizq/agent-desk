// Reads a session's transcript: the JSON lines Claude Code appends as the session goes, each entry with an id of its own.
import * as fs from "node:fs";
import type { Fields } from "../../src/core/check.ts";
import { isCode } from "../../src/store/fsx.ts";

export const TRANSCRIPT_TAIL = 1024 * 1024;
const SCAN_STEP = 64 * 1024;

/** The last `bytes` of a transcript; empty when it is not written yet. */
export function readTail(transcript: string, bytes: number): string {
  return withTranscript(transcript, (fd, size) => readRange(fd, Math.max(0, size - bytes), size).toString("utf8")) ?? "";
}

/**
 * The session's own entries in its current turn, oldest first, read from the transcript's tail: the prompt, or the
 * end of the turn before, that it starts after, then all that follows. Sub-agents' are left out. What Claude Code
 * adds within a turn (a skill's instructions, an image read) is passed over; a message from another session starts
 * a turn like a prompt, and so does any entry after the previous turn's end.
 */
export function turnEntries(transcript: string): Fields[] {
  const out: Fields[] = [];
  for (const line of readTail(transcript, TRANSCRIPT_TAIL).split("\n").reverse()) {
    const e = ownEntry(line);
    if (e === undefined) continue;
    out.push(e);
    if (endsTurn(e) || startsTurn(e)) break;
  }
  return out.reverse();
}

/** The session's own entries from the one whose uuid is `id` on, however far back it is; all of them for an empty `id`; undefined when the transcript holds none such. */
export function entriesFrom(transcript: string, id: string): Fields[] | undefined {
  return withTranscript(transcript, (fd, size) => {
    const read = (start: number) => readRange(fd, start, size).toString("utf8").split("\n").map(ownEntry).filter((e) => e !== undefined);
    if (id === "") return read(0);
    const named = Buffer.from(`"uuid":${JSON.stringify(id)}`);
    for (let before = size; ; ) {
      const at = lastIndexBefore(fd, named, before);
      if (at < 0) return undefined;
      const start = lastIndexBefore(fd, NEWLINE, at) + 1;
      const entries = read(start);
      if (entries[0]?.uuid === id) return entries;
      before = start; // a later entry that only names it, in something it holds
    }
  });
}

/** The previous turn ended here. */
export const endsTurn = (e: Fields): boolean => e.type === "system" && e.subtype === "turn_duration";

/** What Claude Code adds within a turn in the developer's place: a Stop hook's refusal, a skill's instructions, an image read. */
export function addedWithinTurn(e: Fields): boolean {
  const origin = typeof e.origin === "object" && e.origin !== null ? (e.origin as Fields).kind : undefined;
  return e.type === "user" && e.isMeta === true && origin !== "peer";
}

/** A prompt, or another session's message: the turn starts after it. */
function startsTurn(e: Fields): boolean {
  if (e.type !== "user" || addedWithinTurn(e)) return false;
  return typeof contentOf(e) === "string" || !blocksIn(e).some((b) => b.type === "tool_result");
}

const contentOf = (e: Fields): unknown => (typeof e.message === "object" && e.message !== null ? (e.message as Fields).content : undefined);

function blocksIn(e: Fields): Fields[] {
  const content = contentOf(e);
  return Array.isArray(content) ? content.filter((b): b is Fields => typeof b === "object" && b !== null) : [];
}

/** The content blocks of an entry in Claude's place, Claude Code's own notices included (byClaudeCode). */
export const assistantBlocks = (e: Fields): Fields[] => (e.type === "assistant" ? blocksIn(e) : []);

/** Whether Claude Code wrote the entry in Claude's place: a usage limit, an API error, "No response requested.". */
export const byClaudeCode = (e: Fields): boolean => e.type === "assistant" && typeof e.message === "object" && e.message !== null && (e.message as Fields).model === "<synthetic>";

/** The content blocks of an entry Claude wrote; none for any other. */
export const claudeBlocks = (e: Fields): Fields[] => (byClaudeCode(e) ? [] : assistantBlocks(e));

/** The texts among `blocks`, trimmed, empty ones left out. */
export const textsOf = (blocks: readonly Fields[]): string[] => blocks.flatMap((b) => (b.type === "text" && typeof b.text === "string" && b.text.trim() !== "" ? [b.text.trim()] : []));

/** The entry a transcript line holds; undefined for a sub-agent's, and for a line cut at its start (by a tail) or its end (half written). */
function ownEntry(line: string): Fields | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  return typeof entry === "object" && entry !== null && (entry as Fields).isSidechain !== true ? (entry as Fields) : undefined;
}

/** What `read` makes of the transcript, open, and its size; undefined for a session or agent that has not written its own yet. */
function withTranscript<T>(transcript: string, read: (fd: number, size: number) => T): T | undefined {
  let fd: number;
  try {
    fd = fs.openSync(transcript, "r");
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  try {
    return read(fd, fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
}

function readRange(fd: number, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(end - start);
  return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, start));
}

const NEWLINE = Buffer.from("\n");

/** The byte where the last `what` that ends by byte `before` starts; -1 for none. */
function lastIndexBefore(fd: number, what: Buffer, before: number): number {
  for (let end = before; end >= what.length; ) {
    const start = Math.max(0, end - SCAN_STEP);
    const at = readRange(fd, start, end).lastIndexOf(what);
    if (at >= 0) return start + at;
    if (start === 0) return -1;
    end = start + what.length - 1; // one cut by this step's start is whole in the next
  }
  return -1;
}
