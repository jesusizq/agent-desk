import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { continuedFrom, lockHolder, lockHolders } from "../src/core/continued.ts";
import { lockRules } from "../src/core/proc.ts";

type Link = { id: string; state: "working" | "waiting" | "ended"; continuedAs?: string };
const among = (...sessions: Link[]) => (id: string) => sessions.find((s) => s.id === id);

describe("a conversation that went on under another session id", () => {
  it("follows each session to the one it continued as, to the last, known or not, and stops where a cycle closes", () => {
    const known = among({ id: "a", state: "ended", continuedAs: "b" }, { id: "b", state: "ended", continuedAs: "c" }, { id: "x", state: "ended", continuedAs: "y" }, { id: "y", state: "ended", continuedAs: "x" });
    const ids = (from: string) => [...continuedFrom(from, known)].map((at) => [at.id, at.known?.continuedAs ?? null]);
    assert.deepEqual(ids("a"), [["a", "b"], ["b", "c"], ["c", null]], "c is not known: named, the last");
    assert.deepEqual(ids("b"), [["b", "c"], ["c", null]]);
    assert.deepEqual(ids("nobody"), [["nobody", null]]);
    assert.deepEqual(ids("x"), [["x", "y"], ["y", "x"]]);
    const asked: string[] = [];
    [...continuedFrom("a", (id) => (asked.push(id), known(id)))];
    assert.deepEqual(asked, ["a", "b", "c"], "each asked for once");
  });

  it("names as a lock's holder the last session known of its conversation", () => {
    const known = among({ id: "a", state: "ended", continuedAs: "b" }, { id: "b", state: "ended", continuedAs: "c" }, { id: "c", state: "working" }, { id: "d", state: "ended", continuedAs: "never-seen" }, { id: "e", state: "ended" });
    assert.equal(lockHolder("a", known), "c");
    assert.equal(lockHolder("c", known), "c");
    assert.equal(lockHolder("d", known), "d", "what it went on as never registered: it is the last known");
    assert.equal(lockHolder("e", known), "e", "ended without going on");
    assert.equal(lockHolder("nobody", known), "nobody", "a lock the desk does not know names itself");
  });

  it("stops at a session that runs again, whatever it once continued as, and ends a cycle", () => {
    const known = among({ id: "a", state: "waiting", continuedAs: "b" }, { id: "b", state: "working" }, { id: "x", state: "ended", continuedAs: "y" }, { id: "y", state: "ended", continuedAs: "x" });
    assert.equal(lockHolder("a", known), "a");
    assert.equal(lockHolder("x", known), "y");
  });

  it("gives the board's lock rules among sessions: a lock is live when the session it names today runs", () => {
    const sessions = [{ id: "a", state: "ended" as const, continuedAs: "b" }, { id: "b", state: "working" as const }, { id: "old", state: "ended" as const }];
    const rules = lockRules(sessions);
    assert.deepEqual([...rules.live], ["b"]);
    assert.deepEqual(["a", "b", "old"].map(rules.holder), ["b", "b", "old"]);
    assert.equal(rules.live.has(rules.holder("a")), true, "the card a took is held by b, which runs");
    assert.deepEqual(["a", "old"].map(lockHolders(sessions)), ["b", "old"]);
  });
});
