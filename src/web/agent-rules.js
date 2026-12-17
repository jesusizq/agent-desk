// @ts-check
// Which process an agent runs in, and under which session it shows: one module for the store, the adapters, the
// server's state, `agent-desk status` and the page, which the desk also serves. A record never moves: this only
// says where it runs and where it is drawn and counted.

/** @typedef {import("../core/protocol.ts").Agent} Agent */
/** @typedef {import("../core/protocol.ts").Session} Session */
/** @typedef {Pick<Session, "id" | "state" | "startedAt" | "continuedAs" | "process">} ShownSession */
/** @typedef {Pick<Agent, "sessionId" | "state" | "startedAt" | "endedAt" | "process">} ShownAgent */
/** @typedef {import("../core/protocol.ts").SessionProcess | import("../core/protocol.ts").ProcessId} AnyProcess */
/** @typedef {{ process?: AnyProcess | undefined }} RanIn */

/** The processes a session keeps that it ran in before its current one (`formerProcesses`). */
export const FORMER_PROCESSES_KEPT = 8;

/** Whether two ran in one process: the same pid with the same start time, as a pid alone may be reused. @param {RanIn} a @param {RanIn} b */
export function sameProcess(a, b) {
  return a.process?.start !== undefined && a.process.pid === b.process?.pid && a.process.start === b.process.start;
}

/**
 * The process an agent runs in: the one it started in, or, on a record from before agents kept it, that of the
 * session holding it. @param {Pick<Agent, "process">} a @param {Pick<Session, "process"> | undefined} holder
 * @returns {RanIn}
 */
export const agentProcess = (a, holder) => ({ process: a.process ?? holder?.process });

/**
 * Whether session `s` ran in `own`'s process, now or before (`formerProcesses`): it may hold agents that run there.
 * @param {Pick<Session, "process" | "formerProcesses">} s @param {RanIn} own
 */
export const ranIn = (s, own) => sameProcess(s, own) || (s.formerProcesses ?? []).some((p) => sameProcess({ process: p }, own));

/** When the session began running in its current process; a record from before that was kept: when it began. @param {Pick<Session, "startedAt" | "process">} s */
export const beganInProcess = (s) => s.process?.since ?? s.startedAt;

/** @param {RanIn} s */
const processKey = (s) => (s.process?.start === undefined ? undefined : `${s.process.pid} ${s.process.start}`);

/**
 * Whether the process each one runs in is alive, asked of `isAlive` once per process (pid and start time); undefined
 * when its start time is unknown. @param {(pid: number, start: string) => boolean} isAlive
 * @returns {(s: RanIn) => boolean | undefined}
 */
export function aliveOnce(isAlive) {
  /** @type {Map<string, boolean>} */
  const seen = new Map();
  return (s) => {
    if (s.process?.start === undefined) return undefined;
    const key = /** @type {string} */ (processKey(s)); // defined: the start time is
    let alive = seen.get(key);
    if (alive === undefined) seen.set(key, (alive = isAlive(s.process.pid, s.process.start)));
    return alive;
  };
}

/**
 * The session each agent shows under: the one holding its record while that one still runs it (not ended, in the
 * process the agent runs in: agentProcess, and no live session began there after it). Once the holder ended there,
 * went on in another process, or a later session of the process took over (its own end never recorded), the
 * process's live session that began there last, after the agent started (a provider that starts a new conversation
 * in the same process, its agents running on), takes it as its own: open, or ended once that session had begun
 * there. An agent over before then stays where it ran, and so does every agent of a session that went on elsewhere
 * by a move (`continuedAs`: the move stopped them) or whose process runs no live session. `live`: the ids of the
 * sessions still running.
 * @param {readonly ShownSession[]} sessions @param {ReadonlySet<string>} live
 * @returns {(a: ShownAgent) => string}
 */
export function shownUnder(sessions, live) {
  /** @type {Map<string, ShownSession[]>} the live sessions of each process, the latest to begin there first */
  const running = new Map();
  for (const s of [...sessions].sort((a, b) => beganInProcess(b).localeCompare(beganInProcess(a)))) {
    const key = processKey(s);
    if (key !== undefined && live.has(s.id)) running.set(key, [...(running.get(key) ?? []), s]);
  }
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return (a) => {
    const holder = byId.get(a.sessionId);
    if (holder === undefined || holder.continuedAs !== undefined) return a.sessionId;
    const ran = agentProcess(a, holder);
    const runsIt = holder.state !== "ended" && sameProcess(holder, ran);
    const key = processKey(ran);
    const heir = (key === undefined ? [] : (running.get(key) ?? [])).find(
      (s) => s.id !== holder.id && beganInProcess(s) > a.startedAt && (!runsIt || beganInProcess(s) > beganInProcess(holder)),
    );
    if (heir === undefined) return a.sessionId;
    const over = a.state === "done" || a.state === "failed";
    return !over || (a.endedAt !== undefined && a.endedAt >= beganInProcess(heir)) ? heir.id : a.sessionId;
  };
}
