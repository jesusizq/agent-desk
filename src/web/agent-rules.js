// @ts-check
// Which process an agent runs in: one module for the store and the adapters. A record never moves between
// sessions: an agent's process says which sessions' hooks may report it.

/** @typedef {import("../core/protocol.ts").Agent} Agent */
/** @typedef {import("../core/protocol.ts").Session} Session */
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
