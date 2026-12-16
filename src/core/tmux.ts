// tmux: where a session runs when it runs inside tmux, and the few keys the desk may send it.
// Every call is `tmux` with an argument list (no shell), against the socket the session reported.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compactInstructionsLine, shellSuggestionLine, TMUX_PANE } from "./model.ts";

const TIMEOUT_MS = 3000;

function tmux(socket: string, ...args: string[]): string {
  return execFileSync("tmux", ["-S", socket, ...args], { timeout: TIMEOUT_MS, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * From the environment tmux gives the processes in a pane (TMUX="socket,pid,index", TMUX_PANE="%3"):
 * the socket, the pane and the processes of the terminals attached to its tmux session.
 */
export function tmuxLocation(env: NodeJS.ProcessEnv): { socket: string; pane: string; clients: number[] } | undefined {
  const socket = env.TMUX?.split(",")[0];
  const pane = env.TMUX_PANE;
  if (!socket || !pane || !TMUX_PANE.test(pane)) return undefined;
  const session = tmux(socket, "display-message", "-p", "-t", pane, "#{session_id}").trim();
  const clients = tmux(socket, "list-clients", "-t", session, "-F", "#{client_pid}")
    .split("\n")
    .map((l) => Number(l.trim()))
    .filter((n) => Number.isInteger(n) && n > 1);
  return { socket, pane, clients };
}

/**
 * Inside tmux, TERM_PROGRAM says "tmux"; the terminal the developer actually looks at is the one
 * attached to it, whose own TERM_PROGRAM (e.g. "vscode") is read from /proc.
 */
export function outerTerminal(clients: number[]): string | undefined {
  for (const pid of clients) {
    let environ: string;
    try {
      environ = readFileSync(`/proc/${pid}/environ`, "utf8");
    } catch {
      continue; // a client that detached or belongs to someone else tells nothing
    }
    const value = environ.split("\0").find((v) => v.startsWith("TERM_PROGRAM="))?.slice("TERM_PROGRAM=".length);
    if (value && value !== "tmux") return value;
  }
  return undefined;
}

/** Text typed as it is: after `--`, so a piece starting with `-` is not read as one of send-keys' options. */
const literal = (text: string) => ["-l", "--", text] as const;

/** The keys the desk may send a session, by name; nothing else can be sent. */
export const TMUX_ACTIONS = {
  compact: [literal("/compact"), ["Enter"]],
  fresh: [], // the command the session's adapter named (FRESH_COMMAND), typed by tmuxKeys
  shell: [], // the shell command the session's last reply asked for (shellSuggestionLine), typed by tmuxKeys
  interrupt: [["Escape"]],
  enter: [["Enter"]],
  "option-1": [literal("1")],
  "option-2": [literal("2")],
  "option-3": [literal("3")],
  "option-4": [literal("4")],
  "option-5": [literal("5")],
} as const satisfies Record<string, readonly (readonly string[])[]>;
export type TmuxAction = keyof typeof TMUX_ACTIONS;

/**
 * Characters typed by one send-keys: a terminal prompt may take a longer burst as a paste, which Enter
 * then sends as text instead of running the command (one was seen to from about 850).
 */
const TYPED_CHUNK = 400;

/**
 * What starts a session afresh, as its adapter names it (`/compact`, `/ahorro:handoff`): one slash
 * command and no arguments, so typing it can type nothing else.
 */
export const FRESH_COMMAND = /^\/[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?$/;

/**
 * The keys of an action. `compact` may carry the instructions the session suggested for its
 * compaction, typed as one line after `/compact` (compactInstructionsLine), so they can type no other
 * key; without them it is `/compact` alone. `fresh` carries the command that starts the session
 * afresh; `shell`, the `! ` shell command the session's last reply asked for. A typed line ends in a space, which closes a completion menu its last word opened (an
 * `@file`, the command menu), so Enter sends it instead of picking from that menu.
 */
export function tmuxKeys(action: TmuxAction, text = ""): readonly (readonly string[])[] {
  if (action === "fresh") {
    if (!FRESH_COMMAND.test(text)) throw new Error(`${JSON.stringify(text.slice(0, 80))} is not one slash command without arguments; nothing was sent`);
    return [literal(`${text} `), ["Enter"]];
  }
  if (action === "shell") {
    if (text === "" || shellSuggestionLine(text) !== text) throw new Error(`${JSON.stringify(text.slice(0, 80))} is not one line starting with "! " that types nothing but itself; nothing was sent`);
    return [...typedChunks(`${text} `).map(literal), ["Enter"]];
  }
  if (text === "") return TMUX_ACTIONS[action];
  if (action !== "compact") throw new Error(`only /compact takes instructions, not ${action}; nothing was sent`);
  const line = compactInstructionsLine(text);
  if (line === "") return TMUX_ACTIONS.compact;
  return [...typedChunks(`/compact ${line} `).map(literal), ["Enter"]];
}

/**
 * `text` in pieces of at most TYPED_CHUNK characters, each cut after a space where it has one, and
 * never after a `;` (tmux reads an argument ending in one as the end of its command and drops it),
 * a `\` or half a character.
 */
function typedChunks(text: string): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > TYPED_CHUNK) {
    let cut = rest.lastIndexOf(" ", TYPED_CHUNK - 1) + 1;
    if (cut === 0) for (cut = TYPED_CHUNK; cut > 0 && /[;\\\ud800-\udbff]/.test(rest.charAt(cut - 1)); cut--);
    if (cut === 0) throw new Error(`the instructions hold ${TYPED_CHUNK} characters in a row that are all ';' or '\\'; nothing was sent`);
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return [...chunks, rest];
}

/**
 * Sends one allowed action to a pane, after checking that the pane still hosts the session: the
 * pane's own process must be the session process or one of its ancestors. `typing` runs once that
 * check passed, before the first key: what must not be typed twice is dropped there, so a failure
 * part way leaves nothing to type again.
 */
export function sendTmuxAction(where: { socket: string; pane: string }, sessionPids: number[], action: TmuxAction, text = "", typing = (): void => {}): void {
  if (!TMUX_PANE.test(where.pane)) throw new Error(`not a tmux pane: ${where.pane}`);
  const keys = tmuxKeys(action, text);
  const panePid = Number(tmux(where.socket, "display-message", "-p", "-t", where.pane, "#{pane_pid}").trim());
  if (!sessionPids.includes(panePid)) throw new Error(`tmux pane ${where.pane} no longer hosts this session; nothing was sent`);
  typing();
  for (const [i, k] of keys.entries()) {
    try {
      tmux(where.socket, "send-keys", "-t", where.pane, ...k);
    } catch (error) {
      throw new Error(`tmux failed at key ${i + 1} of ${keys.length} of ${action}: it may be typed in its terminal without being sent; look there before sending it again (${(error as Error).message.trim()})`);
    }
  }
}

/**
 * The most bytes tmux 3.2 takes in one command's arguments, each counted with its NUL: past it the client
 * refuses with "command too long" (16 384, less its message headers; measured on 3.2a).
 */
export const TMUX_COMMAND_MAX = 16_364;

/**
 * An argument as tmux must be handed it to pass it on unchanged: tmux reads a last `;` as the end of its
 * command and drops it, and gives back a `\;` there as `;`, so only that last `;` is escaped.
 */
export const tmuxArgument = (arg: string): string => (arg.endsWith(";") ? `${arg.slice(0, -1)}\\;` : arg);

/** A value tmux expands as a format (new-window's `-c`): `#` doubled, so `#(…)` runs nothing and `#{…}` stays text. */
export const formatLiteral = (value: string): string => value.replaceAll("#", "##");

/** A tmux server: the one at `socket`, or tmux's default one when none is named. */
export type TmuxServer = { socket?: string };

/** The tmux session the desk opens windows in when the project has none to open them beside. */
export const DESK_TMUX_SESSION = "agent-desk";

/** `args` run by `tmux` on `server`, each passed on as it is (tmuxArgument), refused past what tmux takes. */
function tmuxOn(server: TmuxServer, args: readonly string[]): string {
  const passed = args.map(tmuxArgument);
  const bytes = passed.reduce((sum, a) => sum + Buffer.byteLength(a) + 1, 0);
  if (bytes > TMUX_COMMAND_MAX) throw new TmuxTooLong(bytes);
  return execFileSync("tmux", [...(server.socket ? ["-S", server.socket] : []), ...passed], { timeout: TIMEOUT_MS, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** A command longer than tmux takes: nothing was started. */
export class TmuxTooLong extends Error {
  override name = "TmuxTooLong";
  readonly bytes: number;
  constructor(bytes: number) {
    super(`the command is ${bytes} bytes and tmux takes at most ${TMUX_COMMAND_MAX}; nothing was started`);
    this.bytes = bytes;
  }
}

/** What a failed tmux run wrote on its stderr ("" when it ran none: tmux missing, a timeout). */
export const stderrOf = (error: unknown): string => String((error as { stderr?: unknown }).stderr ?? "").trim();

/** The tmux session (`$3`) holding `pane` on `socket`; undefined when that pane or its server is gone. */
export function tmuxSessionOf(socket: string, pane: string): string | undefined {
  if (!TMUX_PANE.test(pane)) return undefined;
  try {
    const id = tmuxOn({ socket }, ["display-message", "-p", "-t", pane, "#{session_id}"]).trim();
    return /^\$\d+$/.test(id) ? id : undefined;
  } catch {
    return undefined; // the pane or its server ended: the caller opens the window elsewhere
  }
}

/** Where a window was opened: its pane (`%12`) and its name as tmux shows it (`web-shop:4`). */
export type OpenedWindow = { pane: string; window: string };
const OPENED = "#{pane_id}\t#{session_name}:#{window_index}";

/**
 * Runs `argv` in a new tmux window whose folder is `folder`, without making it the current one: in tmux
 * session `session` (an id, `$3`) on `server`, or else in the DESK_TMUX_SESSION, made detached when it does
 * not exist (also when no tmux server runs). `argv` is at least two arguments: tmux runs a lone one through
 * `sh -c`, several straight away, so no shell ever reads them. The window closes when the command ends.
 */
export function openTmuxWindow(server: TmuxServer, session: string | undefined, folder: string, argv: readonly string[]): OpenedWindow {
  if (argv.length < 2) throw new Error(`a command of ${argv.length} argument would run through a shell; nothing was started`);
  if (session !== undefined && !/^\$\d+$/.test(session)) throw new Error(`not a tmux session id: ${JSON.stringify(session)}`);
  const at = ["-c", formatLiteral(folder), "-P", "-F", OPENED, "--", ...argv];
  const inSession = (target: string) => tmuxOn(server, ["new-window", "-d", "-t", `${target}:`, ...at]);
  let printed: string;
  if (session !== undefined) printed = inSession(session);
  else if (hasDeskSession(server)) printed = inSession(`=${DESK_TMUX_SESSION}`);
  else {
    try {
      printed = tmuxOn(server, ["new-session", "-d", "-s", DESK_TMUX_SESSION, ...at]);
    } catch (error) {
      // Made by another start between the look and this one: the window goes in it all the same.
      if (!/duplicate session/.test(stderrOf(error))) throw error;
      printed = inSession(`=${DESK_TMUX_SESSION}`);
    }
  }
  const [pane = "", window = ""] = printed.trim().split("\t");
  if (!TMUX_PANE.test(pane)) throw new Error(`tmux started the window but named no pane (${JSON.stringify(printed.slice(0, 200))})`);
  return { pane, window };
}

function hasDeskSession(server: TmuxServer): boolean {
  try {
    tmuxOn(server, ["has-session", "-t", `=${DESK_TMUX_SESSION}`]);
    return true;
  } catch {
    return false; // no such session, or no server at all: new-session makes both
  }
}
