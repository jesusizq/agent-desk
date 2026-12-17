// Starting a session from the page: the folders offered, the adapters that start one, and the start itself,
// a new tmux window running the command the session's adapter fixes in its code. The desk knows no tool: an
// adapter is an `agent-desk-<name>` program in the desk's own bin folder, asked over its input and output.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Fields, fields, InputError, optional, text } from "../core/check.ts";
import { id, sendId } from "../core/ids.ts";
import { locateProject } from "../project/locate.ts";
import { type Place, placesIn, projectsRoot, SCRATCH, startFolder } from "../project/places.ts";
import { sessionFinished } from "../core/proc.ts";
import { chosen, readStartOffer, type StartCommandRequest, startArgv, startMessage, type StartOffer } from "../core/start.ts";
import { openTmuxWindow, type OpenedWindow, stderrOf, type TmuxServer, type TmuxSession, tmuxSessionOf, TmuxTooLong } from "../core/tmux.ts";
import type { CardTake, Session } from "../core/protocol.ts";
import { CARD_ID } from "../web/board-rules.js";
import { reasonOf } from "../store/error-log.ts";
import type { Store } from "../store/store.ts";

/** An adapter that starts sessions: what it offers, and the command (an argument list) for one request. */
export type StartAdapter = { name: string; offer(): Promise<StartOffer>; command(asked: StartCommandRequest): Promise<unknown> };

/** What the page is offered: each tool with its choices, the folders inside the projects folder, and the scratch folder. */
export type StartOptions = {
  tools: (StartOffer & { adapter: string })[];
  root: string;
  places: Place[];
  scratch: { path: string; exists: boolean };
  problems: string[];
};
/** A session started: its id, the folder, and the tmux window it runs in. */
export type Started = { sessionId: string; folder: string; tool: string; resumed: boolean } & OpenedWindow;

export type SessionStarter = {
  options(): Promise<StartOptions>;
  start(store: Store, body: unknown): Promise<Started>;
};

/** A desk with no adapter to start sessions: the page offers nothing, and a start is refused. */
export const NO_START: SessionStarter = {
  options: async () => ({ tools: [], root: "", places: [], scratch: { path: "", exists: false }, problems: [] }),
  start: async () => {
    throw new InputError("this desk has no adapter that starts sessions; nothing was started");
  },
};

/** Where the starter looks: its adapters, the projects folder (~/Projects) and the tmux server for new tmux sessions. */
export type StartSetup = { starters: readonly StartAdapter[]; projects: string; tmux: TmuxServer };

const STARTS_KEPT_MS = 10 * 60_000;
/** How long a conversation resumed counts as resuming: its record says ended until its first hook comes. */
const RESUMING_MS = 60_000;

export function sessionStarter(setup: StartSetup): SessionStarter {
  // A start posted again (its answer lost): the first one's outcome, never a second session.
  const recent = new Map<string, { at: number; resume?: string; settled: boolean; started: Promise<Started> }>();
  const offers = async (problems: string[]) => {
    const tools: StartOptions["tools"] = [];
    for (const adapter of setup.starters) {
      try {
        tools.push({ ...(await adapter.offer()), adapter: adapter.name });
      } catch (error) {
        problems.push(`agent-desk-${adapter.name} offers nothing to start (${reasonOf(error)})`);
      }
    }
    return tools;
  };
  return {
    async options() {
      const problems: string[] = [];
      const tools = await offers(problems);
      let root = "";
      let places: Place[] = [];
      try {
        root = projectsRoot(setup.projects);
        places = placesIn(root, problems);
      } catch (error) {
        problems.push(reasonOf(error));
      }
      const scratch = path.join(root || setup.projects, SCRATCH);
      return { tools, root: root || setup.projects, places, scratch: { path: scratch, exists: places.some((p) => p.path === scratch) }, problems };
    },
    start(store, body) {
      const f = fields(body, "body");
      const key = sendId(f.startId, "startId");
      const now = Date.now();
      for (const [k, v] of recent) if (now - v.at > STARTS_KEPT_MS) recent.delete(k);
      const earlier = recent.get(key);
      if (earlier) return earlier.started;
      const resume = optional(f.resume, "resume", id);
      // Two resumes of one conversation (from the phone and the computer) would write one transcript at once.
      if (resume !== undefined && [...recent.values()].some((r) => r.resume === resume && (!r.settled || now - r.at < RESUMING_MS))) {
        return Promise.reject(new InputError("resume: this conversation is being resumed already; look for its window; nothing was started"));
      }
      const started = startOne(setup, store, f);
      const entry = { at: now, ...(resume === undefined ? {} : { resume }), settled: false, started };
      recent.set(key, entry);
      started.then(
        () => (entry.settled = true),
        // Only tmux's own failure may leave a window behind, so only then is the id kept: anything else may be posted again.
        (error: unknown) => (error instanceof TmuxFailed ? (entry.settled = true) : recent.delete(key)),
      );
      return started;
    },
  };
}

/** tmux failed once asked to open the window: one may have opened all the same. */
class TmuxFailed extends Error {
  override name = "TmuxFailed";
}

/** The folders of the sessions the desk recorded: their projects' and the ones they worked in. */
function knownFolders(sessions: readonly Session[]): string[] {
  return [...new Set(sessions.flatMap((s) => [s.project.dir, s.project.worktree ?? s.project.dir]))];
}

async function startOne(setup: StartSetup, store: Store, f: Readonly<Record<string, unknown>>): Promise<Started> {
  const adapter = setup.starters.find((a) => a.name === f.adapter);
  if (!adapter) throw new InputError(`adapter: ${JSON.stringify(f.adapter)} is not one this desk starts sessions with; nothing was started`);
  const resume = optional(f.resume, "resume", id);
  const message = startMessage(f.message, "message");
  const taking = cardTaking(store, f, resume);
  const problems: string[] = [];
  const sessions = store.listSessions(problems);
  // A session that cannot be read leaves its folder out of those a start may use: said, not hidden.
  for (const p of problems) store.errors.report("server", "starting a session: a session record is unreadable", p);
  if (resume === undefined && message.trim() === "") throw new InputError("message: a new session starts with a first message; nothing was started");
  let root = setup.projects;
  try {
    root = projectsRoot(setup.projects);
  } catch {
    // No projects folder: only the projects and sessions the desk knows remain, as startFolder checks.
  }
  const place = () => (resume !== undefined ? resumedFolder(store.getSession(resume), resume, f.folder) : startFolder(f.folder, knownFolders(sessions), root));
  const folder = place();
  const there = taking && locateProject(folder).name;
  if (taking !== undefined && there !== taking.project) {
    throw new InputError(`folder: card #${taking.card} is of ${taking.project}, and a session started in ${folder} works on ${there}, so it could not take it from session ${taking.from}; start it in ${taking.project}, or without the card; nothing was started`);
  }
  const offer = await adapter.offer();
  if (resume !== undefined && store.getSession(resume)?.provider !== offer.tool) {
    throw new InputError(`resume: that conversation was not recorded from ${offer.tool}; nothing was started`);
  }
  // A model or effort only as the developer changed it, from the adapter's lists; absent, the tool runs as configured.
  const model = optional(f.model, "model", (v, w) => chosen(v, offer.models, w));
  const effort = optional(f.effort, "effort", (v, w) => chosen(v, offer.efforts, w));
  const asked: StartCommandRequest = {
    sessionId: resume ?? randomUUID(),
    ...(resume === undefined ? {} : { resume }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    message,
  };
  const argv = startArgv(await adapter.command(asked), asked, `the command agent-desk-${adapter.name} answered`);
  // Checked again after the adapter's two runs (it throws why): a folder gone meanwhile would start the session in tmux's home.
  place();
  // Before the window opens, so the session's first SessionStart finds it.
  if (taking !== undefined) store.putCardTake({ sessionId: asked.sessionId, ...taking });
  try {
    const opened = openTmuxWindow(setup.tmux, tmuxPlace(sessions, folder), folder, argv);
    return { sessionId: asked.sessionId, folder, tool: offer.tool, resumed: resume !== undefined, ...opened };
  } catch (error) {
    // A window tmux opened all the same starts without the card: its holder keeps it.
    if (taking !== undefined) store.dropCardTake(asked.sessionId);
    if (error instanceof TmuxTooLong) throw new InputError(`the first message is too long for tmux to start the session with: ${error.message}; shorten it and send the rest once the session runs`);
    // A failed tmux run's message holds the whole command line, the developer's message with it: only tmux's own words then.
    const ran = error instanceof Error && "cmd" in error;
    const said = ran ? stderrOf(error).slice(0, 500) || (error as NodeJS.ErrnoException).code || "no reason given" : reasonOf(error);
    throw new TmuxFailed(`tmux could not open the session's window in ${folder}: ${said}`);
  }
}

/**
 * The card a new session takes from session `takeFrom` at its first SessionStart («Continue in a new session»):
 * only for a new session, from a recorded session still running, in a folder of its project (checked once the
 * folder is); whether that one holds the card still is checked as it passes, under the board's lock.
 */
function cardTaking(store: Store, f: Fields, resume: string | undefined): Omit<CardTake, "sessionId" | "at"> | undefined {
  const from = optional(f.takeFrom, "takeFrom", id);
  if (from === undefined) return undefined;
  if (resume !== undefined) throw new InputError("takeFrom: a resumed conversation takes no card from another session; nothing was started");
  const card = text(f.card, "card", 64);
  if (!CARD_ID.test(card)) throw new InputError(`card: expected a card's id, got ${JSON.stringify(card)}; nothing was started`);
  const s = store.getSession(from);
  if (s === undefined || sessionFinished(s)) throw new InputError(`takeFrom: no running session ${from} to take card #${card} from; nothing was started`);
  return { project: s.project.name, card, from };
}

/**
 * The folder a recorded conversation is resumed in: the one it worked in, still there and reached through
 * no link. Refused while it runs, or when the page names another folder.
 */
function resumedFolder(s: Session | undefined, resume: string, asked: unknown): string {
  if (!s) throw new InputError(`resume: the desk recorded no conversation ${resume}; nothing was started`);
  if (!sessionFinished(s)) throw new InputError(`resume: «${s.title ?? resume}» is still running; go to it instead; nothing was started`);
  const folder = s.project.worktree ?? s.project.dir;
  if (asked !== undefined && asked !== folder) throw new InputError(`resume: a conversation resumes only in the folder it worked in, ${folder}; nothing was started`);
  try {
    if (fs.realpathSync(folder) === folder && fs.statSync(folder).isDirectory()) return folder;
  } catch (error) {
    throw new InputError(`resume: the folder this conversation worked in, ${folder}, is gone (${reasonOf(error)}), so it cannot be resumed there; start a new session instead; nothing was started`);
  }
  throw new InputError(`resume: the folder this conversation worked in, ${folder}, now goes through a link or is no folder; nothing was started`);
}

/**
 * The tmux session the window opens beside: where the folder's project already works (the newest live session
 * of it inside tmux), on that session's server; else none, so it opens in the desk's own tmux session.
 */
function tmuxPlace(sessions: readonly Session[], folder: string): TmuxSession | undefined {
  const project = locateProject(folder).dir;
  const beside = sessions
    .filter((s) => s.tmux && s.project.dir === project && !sessionFinished(s))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const s of beside) {
    const tmux = s.tmux;
    if (!tmux) continue;
    const session = tmuxSessionOf(tmux.socket, tmux.pane);
    if (session) return { server: { socket: tmux.socket }, session };
  }
  return undefined;
}

const ADAPTER_ENTRY = /^agent-desk-([a-z][a-z0-9-]{0,30})$/;
const ADAPTER_TIMEOUT_MS = 10_000;
const ADAPTER_OUTPUT_MAX = 256 * 1024;

/**
 * The adapters among the programs in `binDir` (the desk's own bin folder), found once when the desk starts:
 * each `agent-desk-<name>` is asked `start-offer` and `start-command`, and one that answers neither (it
 * starts no sessions) offers nothing. The command always comes from that program's code, never from a request.
 */
export function adaptersIn(binDir: string): StartAdapter[] {
  return fs
    .readdirSync(binDir, { withFileTypes: true })
    .flatMap((e) => {
      const name = ADAPTER_ENTRY.exec(e.name)?.[1];
      return name && (e.isFile() || e.isSymbolicLink()) ? [processAdapter(name, path.join(binDir, e.name))] : [];
    });
}

/** An adapter reached as the program `entry`, without a shell. */
export function processAdapter(name: string, entry: string, timeoutMs = ADAPTER_TIMEOUT_MS): StartAdapter {
  return {
    name,
    offer: async () => readStartOffer(await askProgram(entry, "start-offer", "", timeoutMs), `agent-desk-${name} start-offer`),
    command: async (asked) => {
      const answer = fields(await askProgram(entry, "start-command", JSON.stringify(asked), timeoutMs), `agent-desk-${name} start-command`);
      if (typeof answer.refused === "string") throw new InputError(answer.refused.slice(0, 1000));
      return answer.argv;
    },
  };
}

/** `entry command` with `input` on its standard input: its output as JSON, or an error with what it said. */
function askProgram(entry: string, command: string, input: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(entry, [command], { stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs, killSignal: "SIGKILL" });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > ADAPTER_OUTPUT_MAX) child.kill();
      else out.push(b);
    });
    let errSize = 0;
    child.stderr.on("data", (b: Buffer) => {
      errSize += b.length;
      if (errSize <= ADAPTER_OUTPUT_MAX) err.push(b);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      const said = Buffer.concat(err).toString("utf8").trim().slice(0, 500);
      if (signal === "SIGKILL") return reject(new Error(`${path.basename(entry)} ${command} did not answer within ${timeoutMs / 1000} s and was stopped`));
      if (code !== 0) return reject(new Error(`${path.basename(entry)} ${command} ended with ${signal ?? `code ${code}`}${said ? `: ${said}` : ""}`));
      try {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8")) as unknown);
      } catch (error) {
        reject(new Error(`${path.basename(entry)} ${command} answered no JSON (${reasonOf(error)})`));
      }
    });
    child.stdin.on("error", reject);
    child.stdin.end(input);
  });
}
