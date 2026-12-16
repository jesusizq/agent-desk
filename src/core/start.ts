// Starting a session from the desk: what an adapter offers (its tool, the models and efforts it takes, and
// the tool's own defaults), what the desk asks it for, and the checks on the command it answers with. The
// server and the adapters exchange these as JSON, so both read them through this one module.
import { fields, InputError, list, optional, text } from "./check.ts";
import { id } from "./ids.ts";
import { START_MESSAGE_MAX_BYTES } from "../web/input-rules.js";

/** One model or effort an adapter takes: the value its tool is given and the name the page shows. */
export type StartChoice = { id: string; label: string };
/**
 * What an adapter starts: its tool's name, the models and efforts it allows (fixed in its code) and, among
 * them, the ones the tool's settings name (absent when they name none of them), which the page shows as
 * configured: what the tool runs with when the developer changes nothing.
 */
export type StartOffer = { tool: string; models: StartChoice[]; efforts: StartChoice[]; defaults: { model?: string; effort?: string } };
/**
 * What the desk asks an adapter's command for: a new session under `sessionId`, or `resume` a recorded one;
 * a model or effort only when the developer chose one, else the tool runs as configured.
 */
export type StartCommandRequest = { sessionId: string; resume?: string; model?: string; effort?: string; message: string };

const CHOICE_ID = /^[A-Za-z0-9][A-Za-z0-9.[\]_-]{0,63}$/;
const CHOICES_MAX = 20;
const ARGV_MAX = 64;

function choice(value: unknown, where: string): StartChoice {
  const f = fields(value, where);
  if (typeof f.id !== "string" || !CHOICE_ID.test(f.id)) throw new InputError(`${where}.id: expected letters, digits, ".", "_", "-", "[" or "]" (max 64), got ${JSON.stringify(f.id)}`);
  return { id: f.id, label: oneLine(f.label, `${where}.label`, 60) };
}

function oneLine(value: unknown, where: string, max: number): string {
  const t = text(value, where, max);
  if (t.trim() === "" || /[\u0000-\u001f\u007f]/.test(t)) throw new InputError(`${where}: expected one line of text`);
  return t;
}

/** `value` as one of `among`'s ids: a model or effort is never free text. */
export function chosen(value: unknown, among: readonly StartChoice[], where: string): string {
  if (typeof value !== "string" || !among.some((c) => c.id === value)) {
    throw new InputError(`${where}: ${JSON.stringify(value)} is not one of ${among.map((c) => c.id).join(", ")}; nothing was started`);
  }
  return value;
}

/** An adapter's offer, checked: its defaults, when it names them, are among its own lists. */
export function readStartOffer(value: unknown, where: string): StartOffer {
  const f = fields(value, where);
  const models = list(f.models, `${where}.models`, choice, CHOICES_MAX);
  const efforts = list(f.efforts, `${where}.efforts`, choice, CHOICES_MAX);
  if (models.length === 0 || efforts.length === 0) throw new InputError(`${where}: offers no model or no effort`);
  const d = fields(f.defaults, `${where}.defaults`);
  const model = optional(d.model, `${where}.defaults.model`, (v, w) => chosen(v, models, w));
  const effort = optional(d.effort, `${where}.defaults.effort`, (v, w) => chosen(v, efforts, w));
  return { tool: oneLine(f.tool, `${where}.tool`, 60), models, efforts, defaults: { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) } };
}

/**
 * The developer's first message, exactly as typed: never trimmed or rewritten, refused only when it cannot
 * travel as one argument (a NUL ends one) or is longer than START_MESSAGE_MAX_BYTES.
 */
export function startMessage(value: unknown, where: string): string {
  const message = text(value ?? "", where, START_MESSAGE_MAX_BYTES);
  if (/\p{Cs}/u.test(message)) throw new InputError(`${where}: holds half a character (a lone surrogate), which cannot be passed on as it is; nothing was started`);
  if (message.includes("\u0000")) throw new InputError(`${where}: holds a NUL character, which cannot be passed to a command; nothing was started`);
  const bytes = Buffer.byteLength(message);
  if (bytes > START_MESSAGE_MAX_BYTES) throw new InputError(`${where}: ${bytes} bytes, more than the ${START_MESSAGE_MAX_BYTES} a session can be started with; shorten it and send the rest once the session runs`);
  return message;
}

/** The request as an adapter reads it from its input. */
export function readStartCommandRequest(value: unknown, where: string): StartCommandRequest {
  const f = fields(value, where);
  const resume = optional(f.resume, `${where}.resume`, id);
  const model = optional(f.model, `${where}.model`, (v, w) => text(v, w, 64));
  const effort = optional(f.effort, `${where}.effort`, (v, w) => text(v, w, 64));
  return {
    sessionId: id(f.sessionId, `${where}.sessionId`),
    ...(resume === undefined ? {} : { resume }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    message: startMessage(f.message, `${where}.message`),
  };
}

/**
 * The command an adapter answered `asked` with, checked before tmux runs it: two arguments at least (so tmux
 * runs none through a shell), the tool by its absolute path, no NUL, the session's id among them, and the
 * message, when there is one, as the very last argument right after `--`, byte for byte as the page sent it.
 */
export function startArgv(value: unknown, asked: StartCommandRequest, where: string): string[] {
  const argv = list(value, where, (v, w) => text(v, w, START_MESSAGE_MAX_BYTES), ARGV_MAX);
  const [tool] = argv;
  if (argv.length < 2 || tool === undefined || !tool.startsWith("/")) throw new InputError(`${where}: expected the tool by its absolute path and its arguments, got ${JSON.stringify(argv.slice(0, 3))}`);
  if (argv.some((a) => a.includes("\u0000"))) throw new InputError(`${where}: an argument holds a NUL character`);
  if (!argv.includes(asked.resume ?? asked.sessionId)) throw new InputError(`${where}: does not name the session ${asked.resume ?? asked.sessionId}`);
  if (asked.message !== "" && (argv.at(-1) !== asked.message || argv.at(-2) !== "--")) throw new InputError(`${where}: does not end with "--" and the message as it was sent`);
  if (asked.message === "" && argv.includes("--")) throw new InputError(`${where}: passes "--" with no message after it`);
  return argv;
}
