// A review's saved state changed from two devices: each operation sets one field whole (src/web/review-ops.js),
// so the desk merges per field whatever each device's page showed, and a change sent again is applied once.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { applyOps, foldOps, mapView, readGroups, type ReviewOp, SENDERS_MAX } from "../src/web/review-ops.js";
import { OPTIONS_KEY } from "../src/web/review-rules.js";
import { readReviewChange, StaleReview, Store } from "../src/store/store.ts";
import { addSession, testStore } from "./helpers.ts";

const PAGE = "<!doctype html><html><head><title>Cards</title></head><body><p>12 cards</p></body></html>";

type M = { label: string; pick: "choose" | "iterate" | "discard"; note?: string };
const marks = (...groups: { name: string; none?: string; options?: M[] }[]) =>
  JSON.stringify({ groups: groups.map((g) => (g.none === undefined ? { name: g.name, options: g.options ?? [] } : { name: g.name, none: g.none, options: g.options ?? [] })) });
const chosen = (label: string, note?: string): M => (note === undefined ? { label, pick: "choose" } : { label, pick: "choose", note });
const discarded = (label: string): M => ({ label, pick: "discard" });
const iterate = (label: string, note?: string): M => (note === undefined ? { label, pick: "iterate" } : { label, pick: "iterate", note });
const mark = (group: string, label: string, m?: M): ReviewOp => (m ? { op: "mark", group, label, mark: m.note === undefined ? { pick: m.pick } : { pick: m.pick, note: m.note } } : { op: "mark", group, label });
const none = (group: string, why?: string): ReviewOp => (why === undefined ? { op: "none", group } : { op: "none", group, none: why });
const ID_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const ID_B = "bbbbbbbbbbbbbbbbbbbbbbbb";
/** Two desk pages, each the sender of its changes: one on this device, one on the other. */
const PAGE_A = "page-a-0000000000000000";
const PAGE_B = "page-b-0000000000000000";
/** A change's id and sender, a device's page sending it once only. */
const by = (id: string | undefined, sender: string) => (id === undefined ? {} : { id, sender });

function withReview(): { store: Store; id: string } {
  const store = testStore();
  addSession(store);
  return { store, id: store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE }).id };
}
/** A review whose marks are `held`, as another device left them, and a device's change to them. */
function holding(held?: string) {
  const { store, id } = withReview();
  if (held !== undefined) store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: held }] }, "remote");
  const write = (ops: ReviewOp[], changeId?: string, sender = PAGE_A) => store.changeReviewState(id, { round: 1, ops, ...by(changeId, sender) }, "local");
  const now = () => store.reviewState(id).data[OPTIONS_KEY];
  return { store, id, write, now };
}

// The state table: what the desk holds × a change from a device whose page showed it (fresh) or showed it before
// another device's change (stale) × the field changed. The shim says only the fields its own page changed.
describe("option marks from two devices, mark by mark", () => {
  it("fresh view, a mark set: added", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    write([mark("Q1", "B", discarded("B"))]);
    assert.equal(now(), marks({ name: "Q1", options: [chosen("A"), discarded("B")] }));
  });

  it("fresh view, a mark taken back: gone, the group with it when nothing else is left, the key when no group is", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }, { name: "Q2", options: [chosen("1")] }));
    write([mark("Q1", "A")]);
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }));
    write([mark("Q2", "1")]);
    assert.equal(now(), undefined);
  });

  it("stale view, another question changed: both kept", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    write([mark("Q2", "1", chosen("1"))]);
    assert.equal(now(), marks({ name: "Q1", options: [chosen("A")] }, { name: "Q2", options: [chosen("1")] }));
  });

  it("stale view, another option of the same question changed: both kept", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    write([mark("Q1", "B", discarded("B"))]);
    assert.equal(now(), marks({ name: "Q1", options: [chosen("A"), discarded("B")] }));
  });

  it("stale view, the same mark changed on both: the later write wins it whole, pick and note", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [iterate("A", "from the phone")] }));
    write([mark("Q1", "A", discarded("A"))]);
    assert.equal(now(), marks({ name: "Q1", options: [discarded("A")] }));
  });

  it("stale view, a mark taken back here and its note changed on the other device: taken back, the later write", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [iterate("A", "from the phone")] }, { name: "Q2", options: [chosen("1")] }));
    write([mark("Q1", "A")]);
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }));
  });

  it("stale view, a mark the other device took back: stays gone when this device changes another", () => {
    // The device's page still shows A chosen; it changes only B, so it says only B.
    const { write, now } = holding(undefined);
    write([mark("Q2", "1", chosen("1"))]);
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }));
  });

  it("stale view, None of these on the other device and an option chosen here, in the same question: both kept", () => {
    const { write, now } = holding(marks({ name: "Q1", none: "" }));
    write([mark("Q1", "A", chosen("A"))]);
    assert.equal(now(), marks({ name: "Q1", none: "", options: [chosen("A")] }));
  });

  it("stale view, an option chosen on the other device and None of these here: both kept", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    write([none("Q1", "neither fits")]);
    assert.equal(now(), marks({ name: "Q1", none: "neither fits", options: [chosen("A")] }));
  });

  it("fresh view, None of these taken back by a choice here: the choice alone", () => {
    const { write, now } = holding(marks({ name: "Q1", none: "" }, { name: "Q2", options: [chosen("1")] }));
    write([none("Q1"), mark("Q1", "A", chosen("A"))]);
    assert.equal(now(), marks({ name: "Q1", options: [chosen("A")] }, { name: "Q2", options: [chosen("1")] }));
  });

  it("fresh view, the marks written whole (a page older than per-mark changes): the later write wins the key, as before", () => {
    const { store, id, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    const mine = marks({ name: "Q2", options: [chosen("1")] });
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: mine }] }, "local");
    assert.equal(now(), mine);
  });

  it("a value the page wrote over the key that does not read as marks: the next mark replaces it", () => {
    const { store, id, write, now } = holding(undefined);
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "other", value: "x" }] }, "local");
    // Written directly in the file, as the desk refuses such a write of the key.
    const file = store.paths.reviewState(id);
    const state = JSON.parse(fs.readFileSync(file, "utf8")) as { data: Record<string, string> };
    state.data[OPTIONS_KEY] = "{the page's own";
    fs.writeFileSync(file, JSON.stringify(state));
    write([mark("Q1", "A", chosen("A"))]);
    assert.equal(now(), marks({ name: "Q1", options: [chosen("A")] }));
  });

  it("a clear, then marks, in one change: only those marks", () => {
    const { write, now } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    write([{ op: "clear" }, mark("Q2", "1", chosen("1"))]);
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }));
  });

  it("marks that each fit, merged past what the marks may read as: refused whole, nothing of the change saved", () => {
    const noted = (prefix: string) => Array.from({ length: 9 }, (_, i) => chosen(`${prefix}${i}`, "n".repeat(2000)));
    const held = marks({ name: "Q1", options: noted("A") });
    const { store, id, write, now } = holding(held);
    const rev = store.reviewState(id).rev;
    assert.throws(() => write([{ op: "set", key: "other", value: "x" }, ...noted("B").map((m) => mark("Q2", m.label, m))]), /option marks \(agent-desk:options\); nothing was saved: the marks read longer than 32768 characters/);
    assert.equal(now(), held);
    assert.equal(store.reviewState(id).data["other"], undefined, "the change applied whole or not at all");
    assert.equal(store.reviewState(id).rev, rev);
  });
});

// The same table for a key the page keeps a JSON object in: by top-level property.
describe("a page's JSON object from two devices, property by property", () => {
  const prop = (key: string, name: string, value?: unknown): ReviewOp => (value === undefined ? { op: "prop", key, prop: name } : { op: "prop", key, prop: name, value: JSON.stringify(value) });
  /** A review whose key `answers` holds `held`, as another device left it. */
  function answers(held?: string) {
    const { store, id } = withReview();
    if (held !== undefined) store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "answers", value: held }] }, "remote");
    const write = (ops: ReviewOp[]) => store.changeReviewState(id, { round: 1, ops }, "local");
    const now = () => store.reviewState(id).data["answers"];
    return { store, id, write, now };
  }

  it("fresh view, a property set: added, the others as they were", () => {
    const { write, now } = answers('{"q1":"yes"}');
    write([prop("answers", "q2", { pick: "B", why: "cheaper" })]);
    assert.equal(now(), '{"q1":"yes","q2":{"pick":"B","why":"cheaper"}}');
  });

  it("stale view, another property changed: both kept", () => {
    const { write, now } = answers('{"q1":"yes"}');
    write([prop("answers", "q2", "no")]);
    assert.equal(now(), '{"q1":"yes","q2":"no"}');
  });

  it("stale view, the same property changed on both: the later write wins it whole", () => {
    const { write, now } = answers('{"q1":{"pick":"A","why":"phone"}}');
    write([prop("answers", "q1", { pick: "B" })]);
    assert.equal(now(), '{"q1":{"pick":"B"}}');
  });

  it("stale view, a property deleted here and changed on the other device: deleted, the later write", () => {
    const { write, now } = answers('{"q1":"changed on the phone","q2":"yes"}');
    write([prop("answers", "q1")]);
    assert.equal(now(), '{"q2":"yes"}');
  });

  it("stale view, the first write of the key on both devices: both objects' properties kept", () => {
    const { write, now } = answers(undefined);
    write([prop("answers", "q1", "yes")]);
    write([prop("answers", "q2", "no")]);
    assert.equal(now(), '{"q1":"yes","q2":"no"}');
  });

  it("the key holding no object (another device wrote text there): a property starts it anew, the later write", () => {
    const { write, now } = answers("plain text");
    write([prop("answers", "q1", "yes")]);
    assert.equal(now(), '{"q1":"yes"}');
  });

  it("the key written whole after its properties (a page older than per-property changes, or text): the whole wins; properties after it apply to it", () => {
    const { write, now } = answers('{"q1":"yes"}');
    write([prop("answers", "q2", "no"), { op: "set", key: "answers", value: '{"q3":"maybe"}' }, prop("answers", "q4", 4)]);
    assert.equal(now(), '{"q3":"maybe","q4":4}');
  });

  it("keeps a property such as __proto__ a property, and integer-like names in the order JSON.stringify gives the page's own objects", () => {
    const { write, now, store, id } = answers('{"b":1}');
    write([prop("answers", "__proto__", { polluted: true }), prop("answers", "2", "two")]);
    assert.equal(now(), '{"2":"two","b":1,"__proto__":{"polluted":true}}');
    assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
    assert.equal(Object.getPrototypeOf(JSON.parse(store.reviewState(id).data["answers"] ?? "{}")), Object.prototype);
  });

  it("refuses a property of the marks' key, a value that is not JSON, or a name too long, saving nothing", () => {
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "prop", key: OPTIONS_KEY, prop: "groups", value: "[]" }] }), /ops\[0\]\.key: agent-desk:options changes mark by mark, not by property/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "prop", key: "answers", prop: "q1", value: "{nope" }] }), /ops\[0\]\.value: not JSON/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "prop", key: "answers", prop: "p".repeat(201), value: "1" }] }), /ops\[0\]\.prop: text longer than 200/);
    assert.deepEqual(readReviewChange({ round: 1, ops: [{ op: "prop", key: "answers", prop: "q1" }] }).ops, [{ op: "prop", key: "answers", prop: "q1" }]);
  });

  it("late answers: a property changes the key as round 1's page showed it, and the other device's late property stays", () => {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: "answers", value: '{"q1":"yes"}' }] }, "local");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.keepLateAnswers(id, { round: 1, ops: [prop("answers", "q2", "phone")] });
    store.keepLateAnswers(id, { round: 1, ops: [prop("answers", "q3", "computer")] });
    assert.deepEqual(store.earlierRoundAnswers(id)[0]?.late?.changes, { answers: '{"q1":"yes","q2":"phone","q3":"computer"}' });
  });
});

describe("the marks' order", () => {
  it("follows the page's, whatever order the marks reached the desk in, from either device", () => {
    const { write, now } = holding(undefined);
    const order = [{ op: "order", group: "Q1", names: ["A", "B", "C"] }, { op: "order", names: ["Q1", "Q2"] }] as ReviewOp[];
    write([mark("Q2", "1", chosen("1")), { op: "order", group: "Q2", names: ["1"] }, ...order.slice(1)]);
    write([mark("Q1", "C", chosen("C")), ...order]);
    // A mark folded after the order operations on the device: still in the page's order.
    write(foldOps([mark("Q1", "A", discarded("A")), ...order], [mark("Q1", "A", iterate("A"))]));
    assert.equal(now(), marks({ name: "Q1", options: [iterate("A"), chosen("C")] }, { name: "Q2", options: [chosen("1")] }));
  });
});

describe("a change sent again", () => {
  it("after the desk saved it and its answer was lost: applied once, so a later change by the other device stands", () => {
    const { write, now, store, id } = holding(undefined);
    const first = [mark("Q1", "A", chosen("A"))];
    const { rev } = write(first, ID_A);
    // The other device changes the same mark; then this device, its answer lost, sends the same change again.
    write([mark("Q1", "A", discarded("A"))], ID_B, PAGE_B);
    assert.deepEqual(write(first, ID_A), { rev: rev + 1, again: true }, "answered with the desk's revision, nothing applied");
    assert.equal(now(), marks({ name: "Q1", options: [discarded("A")] }));
    assert.equal(store.reviewState(id).rev, rev + 1);
  });

  it("a mark chosen then taken back, the first change's answer lost: sent again as it went, then the taking back, gone", () => {
    const { write, now } = holding(marks({ name: "Q2", options: [chosen("1")] }));
    write([mark("Q1", "X", chosen("X"))], ID_A);
    // The page sends the next change only once the first is answered: the first again, then the taking back.
    assert.equal(write([mark("Q1", "X", chosen("X"))], ID_A).again, true);
    write([mark("Q1", "X")], ID_B);
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }));
  });

  it("sent again by one device after the other sent a hundred changes: applied once, whatever the other sent", () => {
    const { write, now } = holding(undefined);
    const first = [mark("Q1", "A", chosen("A"))];
    write(first, ID_A);
    // Its answer lost; the other device takes A back, then goes on marking, one change every 400 ms for 40 s.
    write([mark("Q1", "A")], "other-take-back-0000", PAGE_B);
    for (let i = 0; i < 100; i++) write([mark("Q2", "1", i % 2 ? chosen("1") : discarded("1"))], `other-${String(i).padStart(12, "0")}`, PAGE_B);
    assert.equal(write(first, ID_A).again, true, "answered as saved");
    assert.equal(now(), marks({ name: "Q2", options: [chosen("1")] }), "A stays taken back");
  });

  it("of round 1, its answer lost, sent again once round 2 has a change: answered as saved, never late answers, though round 1 saved nothing", () => {
    const { store, id, write } = holding(undefined);
    const x = [mark("Q1", "X", chosen("X"))];
    write(x, ID_A);
    // The other device takes X back: round 1 ends holding nothing, only the changes it applied.
    write([mark("Q1", "X")], ID_B, PAGE_B);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    store.changeReviewState(id, { round: 2, ops: [{ op: "set", key: "k", value: "v" }], ...by("round-two-change-00", PAGE_B) }, "remote");
    const { rev } = store.reviewState(id);
    assert.deepEqual(write(x, ID_A), { rev, again: true }, "the desk's revision, nothing applied");
    assert.equal(store.reviewState(id).rev, rev);
    assert.equal(store.getReview(id)?.late, undefined, "no late answers");
    assert.deepEqual(store.earlierRoundAnswers(id), [], "round 1 has no answers, X not among them");
    assert.deepEqual(store.reviewState(id).data, { k: "v" }, "round 2 as it was");
    const kept = JSON.parse(fs.readFileSync(store.paths.reviewRoundAnswers(id, 1), "utf8")) as { applied: Record<string, string> };
    assert.deepEqual(kept.applied, { [PAGE_A]: ID_A, [PAGE_B]: ID_B }, "round 1's changes kept with it");
    // A change of round 1 not applied yet is stale, as before.
    assert.throws(() => write([mark("Q1", "Y", chosen("Y"))], "round-one-later-000"), StaleReview);
  });

  it("of round 1, its answer lost, sent again once round 2 is out but has no change yet: answered as saved", () => {
    const { store, id, write } = holding(undefined);
    write([mark("Q1", "X", chosen("X"))], ID_A);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(write([mark("Q1", "X", chosen("X"))], ID_A).again, true);
    assert.equal(store.getReview(id)?.late, undefined);
  });

  it("after a newer round was published: answered as saved, never refused as stale nor kept again as late answers", () => {
    const { store, id, write } = holding(undefined);
    write([mark("Q1", "A", chosen("A"))], ID_A);
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    assert.equal(typeof write([mark("Q1", "A", chosen("A"))], ID_A).rev, "number");
    assert.equal(store.getReview(id)?.late, undefined);
    // A new change of round 1 is stale.
    assert.throws(() => write([mark("Q1", "B", chosen("B"))], ID_B), StaleReview);
  });

  it("remembers each sender's last change, at most SENDERS_MAX senders, letting go of the one that wrote least recently", () => {
    const { store, id, write } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    const sender = (i: number) => `page-${String(i).padStart(12, "0")}`;
    write([mark("Q1", "A", discarded("A"))], "first-of-page-0-000", sender(0));
    for (let i = 1; i <= SENDERS_MAX; i++) write([mark("Q2", "1", chosen("1"))], `change-${String(i).padStart(12, "0")}`, sender(i));
    // Sender 1 writes again: now the most recent, so sender 2 is the one let go at the next new sender.
    write([mark("Q2", "1", chosen("1"))], "again-of-page-1-000", sender(1));
    write([mark("Q2", "1", chosen("1"))], "change-new-sender-00", sender(SENDERS_MAX + 1));
    const applied = (JSON.parse(fs.readFileSync(store.paths.reviewState(id), "utf8")) as { applied: Record<string, string> }).applied;
    assert.equal(Object.keys(applied).length, SENDERS_MAX);
    assert.equal(applied[sender(0)], undefined, "the first sender let go when the 257th came");
    assert.equal(applied[sender(2)], undefined, "then the least recent");
    assert.equal(applied[sender(1)], "again-of-page-1-000", "a sender's last change, the one it wrote again kept");
    assert.equal(Object.keys(applied).at(-1), sender(SENDERS_MAX + 1), "the latest last");
    assert.equal("applied" in store.reviewState(id), false, "never shown to a page or a session");
  });
});

describe("late answers from two devices, mark by mark", () => {
  /** Round 1 with `held` marked, then round 2 published. */
  function lateReview(held: string) {
    const { store, id } = withReview();
    store.changeReviewState(id, { round: 1, ops: [{ op: "set", key: OPTIONS_KEY, value: held }] }, "local");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: PAGE });
    const late = (ops: ReviewOp[], changeId?: string, sender = PAGE_A) => store.keepLateAnswers(id, { round: 1, ops, ...by(changeId, sender) });
    const lateMarks = () => store.earlierRoundAnswers(id)[0]?.late?.changes[OPTIONS_KEY];
    return { store, id, late, lateMarks };
  }

  it("a mark changes the round's marks as its page showed them, and the other device's late mark stays", () => {
    const { late, lateMarks } = lateReview(marks({ name: "Q1", options: [chosen("A")] }));
    late([mark("Q2", "1", chosen("1"))]);
    late([mark("Q1", "B", discarded("B"))]);
    assert.equal(lateMarks(), marks({ name: "Q1", options: [chosen("A"), discarded("B")] }, { name: "Q2", options: [chosen("1")] }));
    late([mark("Q1", "A"), mark("Q1", "B"), mark("Q2", "1")]);
    assert.equal(lateMarks(), null, "every mark taken back: the key removed");
  });

  it("sent again after the desk kept it and its answer was lost: kept once, the later change standing", () => {
    const { store, id, late, lateMarks } = lateReview(marks({ name: "Q2", options: [chosen("1")] }));
    late([mark("Q1", "X", chosen("X"))], ID_A);
    const second = late([mark("Q1", "X")], ID_B, PAGE_B);
    assert.deepEqual(late([mark("Q1", "X", chosen("X"))], ID_A), second, "the desk's answer as it stands");
    assert.equal(lateMarks(), marks({ name: "Q2", options: [chosen("1")] }));
    assert.equal(store.getReview(id)?.late?.[0]?.rev, 2);
  });

  it("a change refused as stale, kept as late answers under its id, sent again after its answer was lost: kept once", () => {
    const { store, id, late, lateMarks } = lateReview(marks({ name: "Q2", options: [chosen("1")] }));
    const x = [mark("Q1", "X", chosen("X"))];
    assert.throws(() => store.changeReviewState(id, { round: 1, ops: x, ...by(ID_A, PAGE_A) }, "local"), StaleReview);
    late(x, ID_A);
    late([mark("Q1", "X")], ID_B, PAGE_B);
    late(x, ID_A);
    assert.equal(lateMarks(), marks({ name: "Q2", options: [chosen("1")] }), "X stays taken back");
  });
});

describe("a change as the desk reads it", () => {
  it("takes each operation and its id, and refuses one past its limits or of no known kind, saving nothing", () => {
    assert.deepEqual(readReviewChange({ round: 1, id: ID_A, sender: PAGE_A, ops: [mark("Q", "A", chosen("A", "why")), mark("Q", "B"), none("Q", ""), none("Q")] }), {
      round: 1,
      id: ID_A,
      sender: PAGE_A,
      ops: [mark("Q", "A", chosen("A", "why")), mark("Q", "B"), none("Q", ""), none("Q")],
    });
    assert.deepEqual(readReviewChange({ round: 1, ops: [{ op: "mark", group: "", label: "A", mark: { pick: "iterate", note: "" } }] }).ops, [mark("", "A", iterate("A"))], "an empty note is none");
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "mark", group: "Q", label: " ", mark: { pick: "choose" } }] }), /ops\[0\]\.label: must not be empty/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "mark", group: "Q", label: "A", mark: { pick: "love" } }] }), /ops\[0\]\.mark\.pick: expected one of choose, iterate, discard, got "love"/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "mark", group: "Q", label: "A", mark: { pick: "choose", note: "n".repeat(2001) } }] }), /ops\[0\]\.mark\.note: text longer than 2000/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "mark", group: "g".repeat(201), label: "A" }] }), /ops\[0\]\.group: text longer than 200/);
    assert.throws(() => readReviewChange({ round: 1, ops: [{ op: "none", group: "Q", none: 3 }] }), /ops\[0\]\.none: expected text, got 3/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], id: "short", sender: PAGE_A }), /id: expected a change's id/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], id: "a/".repeat(10), sender: PAGE_A }), /id: expected a change's id/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], id: ID_A, sender: "a/".repeat(10) }), /sender: expected a change's id/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], id: ID_A }), /sender: missing, given id/);
    assert.throws(() => readReviewChange({ round: 1, ops: [], sender: PAGE_A }), /id: missing, given sender/);
  });
});

/** Every list of operations a few fields can make, at random, from a seed. */
function randomOps(seed: number, n: number): ReviewOp[] {
  let x = seed;
  const next = (k: number) => ((x = (x * 1103515245 + 12345) % 2 ** 31), x % k);
  const ops: ReviewOp[] = [];
  for (let i = 0; i < n; i++) {
    const kind = next(10);
    const label = ["A", "B"][next(2)] ?? "A";
    const group = ["Q1", "Q2"][next(2)] ?? "Q1";
    if (kind === 0) ops.push({ op: "clear" });
    else if (kind === 1) ops.push({ op: "set", key: ["k", OPTIONS_KEY][next(2)] ?? "k", value: next(2) ? "v" : marks({ name: "Q1", options: [discarded("B")] }) });
    else if (kind === 2) ops.push({ op: "remove", key: ["k", OPTIONS_KEY][next(2)] ?? "k" });
    else if (kind === 3) ops.push(none(group, next(2) ? "" : "why"));
    else if (kind === 4) ops.push(next(2) ? none(group) : next(2) ? { op: "order", names: next(2) ? ["Q1", "Q2"] : ["Q2", "Q1"] } : { op: "order", group, names: next(2) ? ["A", "B"] : ["B", "A"] });
    else if (kind === 5) ops.push(mark(group, label));
    else if (kind >= 8) ops.push(next(3) ? { op: "prop", key: "k", prop: label, value: JSON.stringify(next(2) ? 1 : { n: label }) } : { op: "prop", key: "k", prop: label });
    else ops.push(mark(group, label, [chosen(label), iterate(label, "n"), discarded(label)][next(3)]));
  }
  return ops;
}
/** The state `lists` leave, applied in turn; the marks and an object's properties whatever their order, which is the page's to give (order operations, its own objects). */
const applied = (start: Record<string, string>, ...lists: ReviewOp[][]) => {
  const data = new Map(Object.entries(start));
  for (const ops of lists) applyOps(mapView(data), ops);
  const by = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const marksSet = (raw: string) => JSON.stringify(readGroups(raw).map((g) => ({ ...g, options: g.options.toSorted((a, b) => by(a.label, b.label)) })).toSorted((a, b) => by(a.name, b.name)));
  const propsSet = (raw: string) => {
    const v: unknown = raw.startsWith("{") ? JSON.parse(raw) : raw;
    return typeof v === "object" && v !== null ? JSON.stringify(Object.entries(v).toSorted(([a], [b]) => by(a, b))) : raw;
  };
  return Object.fromEntries([...data].map(([k, v]) => [k, k === OPTIONS_KEY ? marksSet(v) : propsSet(v)]));
};

describe("operations, as the device folds them and the desk applies them", () => {
  const starts = [{}, { k: "old", [OPTIONS_KEY]: marks({ name: "Q1", options: [chosen("A")] }, { name: "Q2", none: "" }) }, { k: '{"A":2,"C":3}' }];

  it("folded, they apply as each list in order does, from any state: what waits on a device keeps one per field and means the same", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const [a, b] = [randomOps(seed, 1 + (seed % 7)), randomOps(seed * 7919, 1 + (seed % 5))];
      for (const start of starts) assert.deepEqual(applied(start, foldOps(a, b)), applied(start, a, b), `seed ${seed}`);
    }
  });

  it("applied twice, they leave what applying them once does: a change sent again after a lost answer means the same", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const ops = randomOps(seed, 1 + (seed % 9));
      for (const start of starts) assert.deepEqual(applied(start, ops, ops), applied(start, ops), `seed ${seed}`);
    }
  });

  it("folded, at most one a field: what waits while offline does not grow with the clicks", () => {
    let ops: ReviewOp[] = [];
    for (let i = 0; i < 1000; i++) ops = foldOps(ops, [mark("Q1", "A", i % 2 ? chosen("A") : iterate("A", `note ${i}`)), none("Q1", `${i}`)]);
    assert.equal(ops.length, 2);
  });

  it("reads marks leniently: a value the page wrote over the key holds none", () => {
    assert.deepEqual(readGroups("{nope"), []);
    assert.deepEqual(readGroups('{"groups":[{"name":"Q","options":[{"label":"A","pick":"choose"},{"label":3}]},7]}'), [{ name: "Q", options: [{ label: "A", pick: "choose" }] }]);
  });
});

describe("a store from before changes had ids", () => {
  it("applies a change without an id, as an older desk page sends it, and one with an id to a file without applied", () => {
    const { store, id } = withReview();
    const file = store.paths.reviewState(id);
    fs.writeFileSync(file, JSON.stringify({ data: { [OPTIONS_KEY]: marks({ name: "Q1", options: [chosen("A")] }) }, rev: 3 }));
    store.changeReviewState(id, { round: 1, ops: [mark("Q1", "B", chosen("B"))] }, "local");
    store.changeReviewState(id, { round: 1, ...by(ID_A, PAGE_A), ops: [mark("Q1", "C", chosen("C"))] }, "local");
    assert.equal(store.reviewState(id).data[OPTIONS_KEY], marks({ name: "Q1", options: [chosen("A"), chosen("B"), chosen("C")] }));
    assert.equal(store.reviewState(id).rev, 5);
  });
});

describe("a send after a merge", () => {
  it("goes only from a device that saw the merge: an older view is refused as stale", () => {
    const { store, id, write } = holding(marks({ name: "Q1", options: [chosen("A")] }));
    const seen = store.reviewState(id).rev;
    write([mark("Q2", "1", chosen("1"))]);
    assert.throws(() => store.sendReview(id, "other", { rev: seen, round: 1 }), StaleReview);
    store.sendReview(id, "other", { rev: store.reviewState(id).rev, round: 1 });
    assert.equal(store.getReview(id)?.sends.length, 1);
  });
});

describe("the marks' order, as the device folds the shim's changes", () => {
  /**
   * A change as the shim makes it: random operations, then the page's order of each group whose marks they changed and
   * of the groups (a random one each time: the page's own order may change between changes).
   */
  function pageOps(seed: number, n: number): ReviewOp[] {
    const ops = randomOps(seed, n);
    let x = seed * 31;
    const next = (k: number) => ((x = (x * 1103515245 + 12345) % 2 ** 31), x % k);
    const shuffled = (names: string[]) => (next(2) ? names : names.toReversed());
    const changed = new Set(ops.flatMap((o) => (o.op === "mark" ? [o.group] : [])));
    const orders: ReviewOp[] = [...changed].map((group) => ({ op: "order", group, names: shuffled(["A", "B"]) }));
    return ops.some((o) => o.op === "mark" || o.op === "none") ? [...ops, ...orders, { op: "order", names: shuffled(["Q1", "Q2"]) }] : ops;
  }
  /** The marks `lists` leave, applied in turn, in their order. */
  const marksAfter = (start: Record<string, string>, ...lists: ReviewOp[][]) => {
    const data = new Map(Object.entries(start));
    for (const ops of lists) applyOps(mapView(data), ops);
    return data.get(OPTIONS_KEY);
  };
  const starts = [{}, { [OPTIONS_KEY]: marks({ name: "Q1", options: [chosen("A")] }, { name: "Q2", none: "" }) }, { [OPTIONS_KEY]: marks({ name: "Q2", options: [chosen("B"), iterate("A")] }, { name: "Q1", options: [chosen("B"), iterate("A")] }) }];

  it("folded, they leave the marks in the order applying each in turn does, also folded again and applied twice", () => {
    for (let seed = 1; seed <= 1000; seed++) {
      const [a, b, c] = [pageOps(seed, 1 + (seed % 7)), pageOps(seed * 7919, 1 + (seed % 5)), pageOps(seed * 104_729, 1 + (seed % 4))];
      const ab = foldOps(a, b);
      for (const start of starts) {
        assert.deepEqual([applied(start, ab), marksAfter(start, ab)], [applied(start, a, b), marksAfter(start, a, b)], `seed ${seed}`);
        assert.deepEqual([applied(start, foldOps(ab, c)), marksAfter(start, foldOps(ab, c))], [applied(start, a, b, c), marksAfter(start, a, b, c)], `seed ${seed}, three`);
        assert.deepEqual([applied(start, ab, ab), marksAfter(start, ab, ab)], [applied(start, ab), marksAfter(start, ab)], `seed ${seed}, twice`);
      }
    }
  });

  it("folded, an order then a mark it does not name yet: the mark goes where the later change put it, as applied in turn", () => {
    const g = (...labels: string[]) => ({ [OPTIONS_KEY]: marks({ name: "g", options: labels.map((l) => chosen(l)) }) });
    const [a, b] = [[{ op: "order", group: "g", names: ["B", "A"] }] as ReviewOp[], [mark("g", "B", chosen("B"))]];
    for (const start of [g("A"), g("A", "B")]) assert.equal(marksAfter(start, foldOps(a, b)), marksAfter(start, a, b));
    assert.equal(marksAfter(g("A"), foldOps(a, b)), marks({ name: "g", options: [chosen("A"), chosen("B")] }));
  });
});
