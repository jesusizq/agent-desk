import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Agent, Session } from "../src/core/protocol.ts";
import { aliveOnce, beganInProcess, sameProcess, shownUnder } from "../src/web/agent-rules.js";

type Held = Pick<Session, "id" | "state" | "startedAt" | "continuedAs" | "process">;
type Shown = Pick<Agent, "sessionId" | "state" | "startedAt" | "endedAt" | "process">;
const PROC = { pid: 4242, start: "17890", ancestors: [] };
const P2 = { pid: 5151, start: "18000", ancestors: [] };
const at = (min: number) => new Date(Date.parse("2026-12-17T10:00:00.000Z") + min * 60_000).toISOString();
/** A session begun at `startedMin`, in its current process since then unless `sinceMin` says when it came to it. */
const session = (id: string, startedMin: number, more: Partial<Held> = {}, sinceMin = startedMin): Held => ({ id, state: "working", startedAt: at(startedMin), process: { ...PROC, since: at(sinceMin) }, ...more });
/** cc-1 started at 0 and ended by /clear at 10, when cc-2 started in its process. */
const OLD = session("cc-1", 0, { state: "ended" });
const NEW = session("cc-2", 10);
/** An agent of `sessionId` started at minute 1, ended at `endedMin` when given. */
const agent = (state: Agent["state"], endedMin?: number, sessionId = "cc-1", more: Partial<Shown> = {}): Shown => ({ sessionId, state, startedAt: at(1), ...(endedMin === undefined ? {} : { endedAt: at(endedMin) }), ...more });
const shown = (sessions: Held[], live: string[]) => shownUnder(sessions, new Set(live));

// One test per row of the states table: the agent open or over; the session holding it live in the agent's
// process, ended, or gone on in another; a session of the agent's process that began there later live, absent,
// ended, or begun before the agent; and that process alive or dead (no session of it live).
describe("the session an agent shows under", () => {
  it("row 1: the live session that began last in the agent's process shows its own agents, whatever else its process ran", () => {
    const of = shown([OLD, NEW, session("cc-0", -5, { state: "ended" })], ["cc-2"]);
    const own = (state: Agent["state"], endedMin?: number) => agent(state, endedMin, "cc-2", { startedAt: at(11) });
    assert.deepEqual([of(own("working")), of(own("done", 20))], ["cc-2", "cc-2"]);
  });

  it("row 1b: two live in one process (the earlier one's end lost): the later one took over, as its turn end settles them", () => {
    const of = shown([session("cc-1", 0), NEW], ["cc-1", "cc-2"]);
    assert.deepEqual([of(agent("working")), of(agent("done", 20)), of(agent("done", 5))], ["cc-2", "cc-2", "cc-1"]);
    const second = agent("working", undefined, "cc-2", { startedAt: at(11) });
    assert.equal(of(second), "cc-2", "the later one keeps its own");
  });

  it("row 2: an agent left open by an ended session shows under the live session its process went on with", () => {
    const of = shown([OLD, NEW], ["cc-2"]);
    assert.deepEqual(["working", "waiting", "blocked", "idle"].map((s) => of(agent(s as Agent["state"]))), ["cc-2", "cc-2", "cc-2", "cc-2"]);
  });

  it("row 3: once it ends there, it shows there done or failed, as that session's own", () => {
    const of = shown([OLD, NEW], ["cc-2"]);
    assert.deepEqual([of(agent("done", 15)), of(agent("failed", 10))], ["cc-2", "cc-2"]);
  });

  it("row 4: an agent over before the live session began in the process stays where it ran", () => {
    const of = shown([OLD, NEW], ["cc-2"]);
    assert.deepEqual([of(agent("done", 9)), of(agent("failed", 5)), of(agent("done"))], ["cc-1", "cc-1", "cc-1"], "over with no end known: kept where it ran");
  });

  it("row 5: with no later session of its process, it stays on the ended session", () => {
    assert.deepEqual([shown([OLD], []), shown([OLD, session("cc-0", -5, { state: "ended" })], [])].map((of) => of(agent("working"))), ["cc-1", "cc-1"]);
  });

  it("row 6: with the later session ended too, it stays on the session holding it", () => {
    const of = shown([OLD, { ...NEW, state: "ended" }], []);
    assert.deepEqual([of(agent("working")), of(agent("done", 15))], ["cc-1", "cc-1"]);
  });

  it("row 7: with its process dead (its later session gone, not live), it stays on the ended session, open or over", () => {
    const of = shown([OLD, NEW], []);
    assert.deepEqual([of(agent("working")), of(agent("done", 15))], ["cc-1", "cc-1"]);
  });

  it("row 8: a session that went on elsewhere by a move (continuedAs) keeps its agents, its process alive with a live session or not", () => {
    for (const live of [["cc-2"], []]) assert.equal(shown([{ ...OLD, continuedAs: "cc-3" }, NEW], live)(agent("working")), "cc-1");
  });

  it("row 9: only a session of the very same process takes them: pid and start time, both known", () => {
    const other = shown([OLD, session("cc-2", 10, { process: { ...PROC, start: "99999" } })], ["cc-2"]);
    const { start: _start, ...noStart } = PROC;
    const unknown = shown([{ ...OLD, process: noStart }, session("cc-2", 10, { process: noStart })], ["cc-2"]);
    const { process: _p, ...bare } = OLD;
    const none = shown([bare, { id: "cc-2", state: "working", startedAt: at(10) }], ["cc-2"]);
    assert.deepEqual([other, unknown, none].map((of) => of(agent("working"))), ["cc-1", "cc-1", "cc-1"]);
  });

  it("row 10: after two /clears, each ended session's open agents show under the live one", () => {
    const of = shown([OLD, { ...NEW, state: "ended" }, session("cc-3", 20)], ["cc-3"]);
    const second = (state: Agent["state"], endedMin?: number) => agent(state, endedMin, "cc-2", { startedAt: at(11) });
    assert.deepEqual([of(agent("working")), of(second("working")), of(second("done", 15)), of(agent("done", 25))], ["cc-3", "cc-3", "cc-2", "cc-3"]);
  });

  it("row 11: of several live sessions of the process, the one that began there last; one that began there before the agent started takes nothing", () => {
    assert.equal(shown([OLD, NEW, session("cc-3", 20)], ["cc-2", "cc-3"])(agent("working")), "cc-3");
    assert.equal(shown([OLD, session("cc-0", -5)], ["cc-0"])(agent("working")), "cc-1");
  });

  it("row 12: an agent of a session the state does not have shows under that id", () => {
    assert.equal(shown([NEW], ["cc-2"])(agent("working", undefined, "cc-9")), "cc-9");
  });

  it("row 13: an agent shows by the process it runs in, not the one its ended session went on in (resumed elsewhere)", () => {
    const of = shown([{ ...OLD, process: P2 }, NEW], ["cc-2"]);
    const ran = (process?: { pid: number; start: string }) => of(agent("working", undefined, "cc-1", process === undefined ? {} : { process }));
    assert.deepEqual([ran({ pid: PROC.pid, start: PROC.start }), ran({ pid: P2.pid, start: P2.start }), ran()], ["cc-2", "cc-1", "cc-1"], "a record without its process: its session's");
  });

  it("row 14: a holder live in another process (resumed there) gives the agent its first process still runs to the live session there", () => {
    const resumed = session("cc-1", 0, { process: { ...P2, since: at(12) } });
    const of = shown([resumed, NEW], ["cc-1", "cc-2"]);
    const inP1 = { process: { pid: PROC.pid, start: PROC.start } };
    assert.deepEqual([of(agent("working", undefined, "cc-1", inP1)), of(agent("working", undefined, "cc-1", { process: { pid: P2.pid, start: P2.start } }))], ["cc-2", "cc-1"]);
  });

  it("row 15: a holder live in another process keeps the agent whose first process runs no live session (it died)", () => {
    const resumed = session("cc-1", 0, { process: { ...P2, since: at(12) } });
    assert.equal(shown([resumed, NEW], ["cc-1"])(agent("working", undefined, "cc-1", { process: { pid: PROC.pid, start: PROC.start } })), "cc-1");
  });

  it("row 16: a session resumed into the process (in-process /resume) takes the agents by when it came to it, not when it began", () => {
    const cc0 = session("cc-0", -60, {}, 20);
    const of = shown([{ ...NEW, state: "ended" }, cc0], ["cc-0"]);
    const of2 = (state: Agent["state"], endedMin?: number) => of(agent(state, endedMin, "cc-2", { startedAt: at(11) }));
    assert.deepEqual([of2("working"), of2("done", 15), of2("done", 25)], ["cc-0", "cc-2", "cc-0"]);
  });

  it("row 17: a session recorded before `since` was kept began in its process when it began", () => {
    const { since: _since, ...noSince } = { ...PROC, since: "" };
    assert.equal(beganInProcess({ startedAt: at(3), process: noSince }), at(3));
    assert.equal(shown([OLD, { ...NEW, process: noSince }], ["cc-2"])(agent("working")), "cc-2");
  });

  it("row 18: a session resumed back into its own process (in-process /resume) takes what the session it resumed from left there", () => {
    // cc-1 cleared into cc-2 at 10, cc-2 launched an agent at 11, then cc-1 was resumed in the same process at 20.
    const back = session("cc-1", 0, {}, 20);
    const second = (state: Agent["state"], endedMin?: number) => agent(state, endedMin, "cc-2", { startedAt: at(11) });
    for (const cc2 of [{ ...NEW, state: "ended" as const }, NEW]) {
      const of = shown([back, cc2], cc2.state === "ended" ? ["cc-1"] : ["cc-1", "cc-2"]);
      assert.deepEqual([of(second("working")), of(second("done", 15)), of(agent("working"))], ["cc-1", "cc-2", "cc-1"], `cc-2 ${cc2.state}`);
    }
  });

  it("tells sessions of one process apart by pid and start time", () => {
    assert.deepEqual([sameProcess(OLD, NEW), sameProcess(OLD, { process: { ...PROC, pid: 1 } }), sameProcess({ process: { pid: 4242, ancestors: [] } }, { process: { pid: 4242, ancestors: [] } }), sameProcess({}, {})], [true, false, false, false]);
  });

  it("asks whether a process is alive once per process, and nothing of one whose start time is unknown", () => {
    const asked: string[] = [];
    const alive = aliveOnce((pid, start) => (asked.push(`${pid} ${start}`), pid === PROC.pid));
    const { start: _start, ...noStart } = PROC;
    const answers = [OLD, NEW, { process: P2 }, { process: { ...P2 } }, { process: noStart }, {}].map((s) => alive(s));
    assert.deepEqual([answers, asked], [[true, true, false, false, undefined, undefined], ["4242 17890", "5151 18000"]]);
  });
});
