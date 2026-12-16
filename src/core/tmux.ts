// tmux: where a session runs when it runs inside tmux, and the few keys the desk may send it.
// Every call is `tmux` with an argument list (no shell), against the socket the session reported.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sleep } from "../store/fsx.ts";
import { InputError } from "./check.ts";
import { compactInstructionsLine, shellSuggestionLine, TMUX_PANE } from "./model.ts";
import { holdsForeground } from "./proc.ts";
import { type InputLine, type Screen, type Typed, TypedPartly } from "./typing.ts";

const TIMEOUT_MS = 3000;

function tmux(socket: string, ...args: string[]): string {
  return tmuxBy(Date.now() + TIMEOUT_MS, socket, ...args);
}

/** `tmux` that must answer by `deadline` (a `Date.now()` time), or is killed and raised then; not run once it has passed. */
function tmuxBy(deadline: number, socket: string, ...args: string[]): string {
  const left = Math.min(deadline - Date.now(), TIMEOUT_MS);
  if (left <= 0) throw new Error(`tmux ${args[0]} was not run: the time it had was up`);
  return execFileSync("tmux", ["-S", socket, ...args], { timeout: left, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** `tmux` reading `input` on its stdin: text handed over without a file or an argument. */
function tmuxReading(socket: string, input: string, ...args: string[]): void {
  execFileSync("tmux", ["-S", socket, ...args], { timeout: TIMEOUT_MS, encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });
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

/** The session's process (its pid and start time), which a pane must host: its own process is it or one of `ancestors`. */
export type PaneOwner = { pid: number; start: string; ancestors: readonly number[] };

/** The actions that type a line and Enter: typed after text already in the input line, both would go as one prompt. */
const TYPES_A_LINE: ReadonlySet<TmuxAction> = new Set(["compact", "fresh", "shell"]);

/** Why no key is sent while keys would not reach the session (keysGo). */
const NOT_REACHED: Record<Exclude<KeysGo, "session">, string> = {
  away: "the session's process is not in its terminal's foreground (suspended with Ctrl+Z, or another program runs over it): keys sent there would reach that program; nothing was sent, bring the session back in its terminal",
  tmux: "its tmux pane is in a mode of tmux (scrolled back in copy mode): keys sent there would go to tmux, not the session; nothing was sent, leave that mode in its terminal (q), then send again",
};

/** Why a line is not typed into an input line not read as empty. */
const LINE_REFUSED: Record<Exclude<InputLine, "empty">, string> = {
  text: "its terminal's input line holds text (typed there, or a prompt recalled from its history): the line would be typed after it and sent with it as one prompt; nothing was sent, clear that line in its terminal, then send again",
  unknown: "the desk cannot see its terminal's input line empty (a dialog or a menu is open there, or its adapter describes no input line its screen shows); nothing was sent, look at its terminal",
};

/**
 * Sends one allowed action to a pane, only while the pane still hosts the session and its keys reach it
 * (keysGo: not while the session is out of its terminal's foreground, nor while the pane is in copy mode). An
 * action that types a line (TYPES_A_LINE) is typed only while `judge` reads the pane's input line as empty in a
 * capture of it (whose text serves nothing else), and an option's digit never while it reads text there. `typing` runs once those checks passed, before the first key:
 * what must not be typed twice is dropped there, so a failure part way leaves nothing to type again.
 */
export function sendTmuxAction(where: { socket: string; pane: string }, owner: PaneOwner, action: TmuxAction, text: string, judge: (screen: Screen) => InputLine, typing = (): void => {}): void {
  const keys = tmuxKeys(action, text);
  const go = keysGo(where, owner);
  if (go !== "session") throw new InputError(NOT_REACHED[go]);
  const picksAnOption = action.startsWith("option-");
  if (TYPES_A_LINE.has(action) || picksAnOption) {
    const line = judge(capture(where));
    // An option's digit goes to a dialog drawn over the input line (read "unknown"), never after text it holds.
    if (line === "text" || (line === "unknown" && !picksAnOption)) throw new InputError(LINE_REFUSED[line]);
    // Read again after the capture, as the paste does: suspended or in copy mode since, its first piece would go astray.
    const again = keysGo(where, owner);
    if (again !== "session") throw new InputError(NOT_REACHED[again]);
  }
  typing();
  for (const [i, k] of keys.entries()) {
    let went: KeysGo = "session";
    try {
      // Read again before each further piece: suspended, covered or in copy mode since, the rest and its Enter would not reach the session.
      if (i > 0) went = keysGo(where, owner);
      if (went === "session") tmux(where.socket, "send-keys", "-t", where.pane, ...k);
    } catch (error) {
      throw new Error(`tmux failed at key ${i + 1} of ${keys.length} of ${action}: it may be typed in its terminal without being sent; look there before sending it again (${(error as Error).message.trim()})`);
    }
    if (went !== "session") {
      const why = went === "away" ? "the session left its terminal's foreground" : "its pane went into a mode of tmux";
      throw new TypedPartly(`${action}: ${i} of its ${keys.length} keys were typed, the rest not sent: ${why}; no Enter was sent, look at its terminal before sending it again`);
    }
  }
}

/**
 * Checks that the pane still hosts the session: its own process must be the session process or one of its
 * ancestors. Says whether keys sent there reach the session (`inFront`, holdsForeground): only while the
 * session, that very process, holds the foreground of the pane's own terminal and is not stopped (Ctrl+Z
 * leaves a shell in front, under the session's last frame still on screen); and whether the pane is in a mode
 * of tmux (copy mode), where keys go to tmux. tmux must answer by `by`.
 */
export function hostingPane(where: { socket: string; pane: string }, owner: PaneOwner, by = Date.now() + TIMEOUT_MS): { inFront: boolean; inMode: boolean } {
  if (!TMUX_PANE.test(where.pane)) throw new Error(`not a tmux pane: ${where.pane}`);
  const [pid, mode] = tmuxBy(by, where.socket, "display-message", "-p", "-t", where.pane, "#{pane_pid} #{pane_in_mode}").trim().split(" ");
  const host = Number(pid);
  if (![owner.pid, ...owner.ancestors].includes(host)) throw new Error(`tmux pane ${where.pane} no longer hosts this session; nothing was sent`);
  return { inFront: holdsForeground(host, owner), inMode: mode !== "0" };
}

/**
 * Where keys typed into the pane now go (hostingPane, which tmux must answer by `by`): to the session; to tmux,
 * the pane in one of its modes (copy mode); or `away`, to the program in front of the session in its terminal.
 */
type KeysGo = "session" | "tmux" | "away";
function keysGo(where: { socket: string; pane: string }, owner: PaneOwner, by?: number): KeysGo {
  const pane = hostingPane(where, owner, by);
  return pane.inMode ? "tmux" : pane.inFront ? "session" : "away";
}

/**
 * What the pane shows, with its styles (`-e`: a dim suggestion is told from typed text), and its width, read by
 * one tmux command (the width on the line after the capture's last), which must answer by `by`.
 */
function capture(where: { socket: string; pane: string }, by = Date.now() + TIMEOUT_MS): Screen {
  const out = tmuxBy(by, where.socket, "capture-pane", "-p", "-e", "-t", where.pane, ";", "display-message", "-p", "-t", where.pane, "#{pane_width}");
  const cut = out.lastIndexOf("\n", out.length - 2);
  const width = Number(out.slice(cut + 1).trim());
  if (!Number.isInteger(width) || width <= 0) throw new Error(`tmux gave no width for pane ${where.pane}`);
  return { text: out.slice(0, cut + 1), width };
}

/** Time between the paste and its Enter: a terminal program may still be taking a long paste in when the next key arrives. */
const PASTE_SETTLE_MS = 150;
/**
 * After Enter, the input line is read every SENT_POLL_MS until it shows the prompt sent (empty); all that follows
 * the paste (its settling, the checks, Enter and those reads, tmux's own time included) ends SENT_WAIT_MS after it.
 */
const SENT_POLL_MS = 100;
const SENT_WAIT_MS = 1500;

/**
 * Types `text` into a session's pane as the developer's own prompt (security-keys.md): one bracketed paste
 * and Enter, only while the pane hosts the session and its keys reach it (keysGo, checked first and again
 * just before the paste), and only while `judge` reads the pane's input line as empty in a capture of it (whose
 * text serves nothing else), taken after `typing` ran. The text reaches tmux on its stdin, never in a file or an
 * argument; its line feeds stay line feeds (`-r`), which a prompt reads as new lines, not as Enter, also if it
 * did not ask for bracketed pastes. After Enter the line must read empty again: else the text may stand there
 * unsent; the pane is checked once more just before Enter, which is not sent if the session lost its foreground.
 * Throws TypedPartly once the paste may have reached the pane, any other error before.
 * Synchronous, as the store's delivery that calls it: the server takes no other request between the line's
 * capture, the mark `typing` leaves and the paste, which is what keeps two texts from being typed into one
 * line read empty; it blocks the server for the paste's settling and the read after Enter (SENT_WAIT_MS at most).
 */
export function pasteIntoPane(where: { socket: string; pane: string }, owner: PaneOwner, text: string, judge: (screen: Screen) => InputLine, typing: () => void): Typed {
  if (keysGo(where, owner) !== "session") return "not-typed";
  const buffer = `agent-desk-${randomUUID()}`;
  tmuxReading(where.socket, text, "load-buffer", "-b", buffer, "-");
  let line: InputLine;
  try {
    typing();
    line = judge(capture(where));
    // Read again just before the paste: suspended or covered since, the paste would reach another program.
    if (line === "empty" && keysGo(where, owner) !== "session") line = "unknown";
  } catch (error) {
    dropBuffer(where.socket, buffer, error);
    throw error;
  }
  if (line !== "empty") {
    dropBuffer(where.socket, buffer);
    return line === "text" ? "line-busy" : "not-typed";
  }
  try {
    tmux(where.socket, "paste-buffer", "-p", "-r", "-d", "-b", buffer, "-t", where.pane);
  } catch (error) {
    throw new TypedPartly(`tmux failed pasting into pane ${where.pane}: the text may stand in its input line unsent, and the desk does not deliver it again; look at its terminal (${(error as Error).message.trim()})${leftBuffer(where.socket, buffer)}`, { cause: error });
  }
  const deadline = Date.now() + SENT_WAIT_MS;
  sleep(PASTE_SETTLE_MS);
  let front: boolean;
  try {
    front = keysGo(where, owner, deadline) === "session";
  } catch (error) {
    throw new TypedPartly(`tmux pasted into pane ${where.pane} but could not check it before Enter: the text may stand in its input line unsent, no Enter was sent, and the desk does not deliver it again; look at its terminal (${(error as Error).message.trim()})`, { cause: error });
  }
  if (!front) {
    throw new TypedPartly(`tmux pasted into pane ${where.pane}, but no Enter was sent: the session left its terminal's foreground; the text may stand in its input line unsent, and the desk does not deliver it again; look at its terminal`);
  }
  try {
    tmuxBy(deadline, where.socket, "send-keys", "-t", where.pane, "Enter");
  } catch (error) {
    throw new TypedPartly(`tmux pasted into pane ${where.pane} but failed sending Enter: the text may stand in its input line unsent, and the desk does not deliver it again; send it from its terminal (${(error as Error).message.trim()})`, { cause: error });
  }
  for (;;) {
    sleep(SENT_POLL_MS);
    try {
      line = judge(capture(where, deadline));
    } catch (error) {
      throw new TypedPartly(`tmux pasted into pane ${where.pane} and sent Enter, but could not read whether it was sent: the text may stand in its input line unsent, and the desk does not deliver it again; look at its terminal (${(error as Error).message.trim()})`, { cause: error });
    }
    if (line === "empty") return "typed";
    // Another read must have a poll's wait and a poll's time for tmux before the deadline.
    if (Date.now() + 2 * SENT_POLL_MS > deadline) {
      throw new TypedPartly(`tmux pasted into pane ${where.pane} and sent Enter, but its input line ${line === "text" ? "still holds text" : "is no longer drawn as its adapter describes"}: the text may stand there unsent, and the desk does not deliver it again; look at its terminal`);
    }
  }
}

/** Deletes a paste buffer not pasted; a failure is raised, with `after`, the error it came after, as its cause. */
function dropBuffer(socket: string, buffer: string, after?: unknown): void {
  try {
    tmux(socket, "delete-buffer", "-b", buffer);
  } catch (error) {
    throw new Error(`tmux buffer ${buffer}, never pasted, could not be deleted: it holds the developer's text until the tmux server ends (${(error as Error).message.trim()})`, { cause: after ?? error });
  }
}

/** After a failed paste, deletes its buffer if tmux kept it; says what is left behind, "" when nothing is. */
function leftBuffer(socket: string, buffer: string): string {
  try {
    if (tmux(socket, "list-buffers", "-F", "#{buffer_name}").split("\n").includes(buffer)) tmux(socket, "delete-buffer", "-b", buffer);
    return "";
  } catch (error) {
    return `; its tmux buffer ${buffer} may hold the text until the tmux server ends (${(error as Error).message.trim()})`;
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

/** A tmux session (an id, `$3`) on its server. */
export type TmuxSession = { server: TmuxServer; session: string };

/**
 * Runs `argv` in a new tmux window whose folder is `folder`, without making it the current one: in tmux
 * session `beside`, or, when none is given or it ended before the window opened, in the DESK_TMUX_SESSION on
 * `desk`, made detached when it does not exist (also when no tmux server runs). `argv` is at least two
 * arguments: tmux runs a lone one through `sh -c`, several straight away, so no shell ever reads them. The
 * window closes when the command ends.
 */
export function openTmuxWindow(desk: TmuxServer, beside: TmuxSession | undefined, folder: string, argv: readonly string[]): OpenedWindow {
  if (argv.length < 2) throw new Error(`a command of ${argv.length} argument would run through a shell; nothing was started`);
  if (beside !== undefined && !/^\$\d+$/.test(beside.session)) throw new Error(`not a tmux session id: ${JSON.stringify(beside.session)}`);
  const at = ["-c", formatLiteral(folder), "-P", "-F", OPENED, "--", ...argv];
  const printed = (beside && newWindow(beside.server, beside.session, at)) ?? inDeskSession(desk, at);
  const [pane = "", window = ""] = printed.trim().split("\t");
  if (!TMUX_PANE.test(pane)) throw new Error(`tmux started the window but named no pane (${JSON.stringify(printed.slice(0, 200))})`);
  return { pane, window };
}

/**
 * Opens the window in the DESK_TMUX_SESSION, made when it is not there. The session ends with its last window
 * (and the server with its last session), so it can go or come at any moment: no look beforehand holds, each
 * try is the look, for at most DESK_SESSION_ROUNDS rounds.
 */
function inDeskSession(server: TmuxServer, at: readonly string[]): string {
  for (let round = 1; ; round++) {
    const opened = newWindow(server, `=${DESK_TMUX_SESSION}`, at);
    if (opened !== undefined) return opened;
    try {
      return tmuxOn(server, ["new-session", "-d", "-s", DESK_TMUX_SESSION, ...at]);
    } catch (error) {
      // Made by another start between the two tries: the next round's window goes in it.
      if (!/duplicate session/.test(stderrOf(error))) throw error;
      if (round === DESK_SESSION_ROUNDS) throw new Error(`tmux's ${DESK_TMUX_SESSION} session came and went ${round} times while the window was opening; nothing was started; try again`);
    }
  }
}

const DESK_SESSION_ROUNDS = 3;

/** What new-window printed in `session` on `server`; undefined when tmux answered that the session, or its whole server, is gone. */
function newWindow(server: TmuxServer, session: string, at: readonly string[]): string | undefined {
  try {
    return tmuxOn(server, ["new-window", "-d", "-t", `${session}:`, ...at]);
  } catch (error) {
    if (SESSION_GONE.test(stderrOf(error))) return undefined; // nothing started: the caller opens the window elsewhere
    throw error;
  }
}

/** What tmux answers, before it starts anything, when the session named, or any server at all, is not there. */
const SESSION_GONE = /^(can't find session:? |no server running on |error connecting to .* \(No such file or directory\)$)/m;
