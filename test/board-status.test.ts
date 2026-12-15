import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boardView, parseBoard } from "../src/board/board.ts";
import type { DeskBoard } from "../src/core/protocol.ts";
import { UNDO_MS as SERVER_UNDO_MS } from "../src/server/board-moves.ts";
import { beforeAt, cardCarrying, cardTitled, COLUMN_ORDER, DONE_LATEST, drawnAs, markOf, needsNow, projectStatusOf, stoppedAt, staysPut, stepped, UNDO_MS, without } from "../src/web/board-status.js";

/** A board as the desk's state gives it, read from `text` by the board's own parser. */
const board = (text: string): DeskBoard => ({ ...boardView("shop", true, parseBoard(text).board), exists: true, updatedAt: "2026-12-04T10:00:00.000Z", archived: 0 });

const SHOP = `# shop

## Doing
- Pay button [lock] s1
  - [x] Wire it
  - [ ] Test it
  Keeps the button in view.
  [[src/pay.ts]]
- Webhooks [lock] s2
  - [ ] Retries
- Rebase [lock] gone

## Waiting
- Ship it this week
  waits: you decide
- Logo
  The designer sends it.

## Todo
- Coupons
  - [ ] Field
- Saved cards

## Done
- Old drawer removed
  Merged after 3 rounds.
  - [x] Remove
`;

type Groups = ReturnType<typeof projectStatusOf>;
const titles = (st: Groups) => st.map((g) => [g.name, g.rows.map((r) => (r.kind === "task" ? r.card.title : `loose ${r.sessionId}`))]);
/** The rows of a group, by its board column. */
const rows = (st: Groups, group: string) => st.find((g) => g.name === group)?.rows ?? [];
const row = (st: Groups, group: string, title: string) => {
  const r = rows(st, group).find((x) => x.kind === "task" && x.card.title === title);
  assert.ok(r && r.kind === "task", `${group} holds ${title}`);
  return r;
};

describe("a card found on its board", () => {
  it("is the one of that title and its column, or the first a session holds, In progress first", () => {
    const b = board(SHOP.replace("- Logo", "- Logo [lock] s1").replace("- Saved cards", "- Saved cards [lock] s4"));
    assert.deepEqual([cardTitled(b, "Logo")?.column, cardTitled(b, "Logo")?.card.title], ["Waiting", "Logo"]);
    assert.deepEqual([cardCarrying(b, "s1")?.column, cardCarrying(b, "s1")?.card.title], ["Doing", "Pay button"], "of the two it holds, the one it works on");
    assert.deepEqual([cardCarrying(b, "s4")?.column, cardCarrying(b, "s4")?.card.title], ["Todo", "Saved cards"]);
    assert.equal(cardTitled(b, "Moved away"), undefined);
    assert.equal(cardCarrying(b, "s9"), undefined);
    assert.equal(cardCarrying(undefined, "s1"), undefined, "a project with no board");
    assert.equal(cardTitled({ project: "shop", unreadable: "board.md is not a file" }, "Logo"), undefined, "a board that cannot be read");
  });
});

describe("since when a session runs no more", () => {
  it("is its end when it ended, else when its process was found gone, and never an end it ran again after", () => {
    assert.equal(stoppedAt({ state: "ended", endedAt: "2026-12-02T09:00:00.000Z", goneSince: "2026-12-03T09:00:00.000Z" }), "2026-12-02T09:00:00.000Z");
    assert.equal(stoppedAt({ state: "working", endedAt: "2026-12-02T09:00:00.000Z", goneSince: "2026-12-03T09:00:00.000Z" }), "2026-12-03T09:00:00.000Z", "it ran again after that end, then its process died");
    assert.equal(stoppedAt({ state: "ended", goneSince: "2026-12-03T09:00:00.000Z" }), "2026-12-03T09:00:00.000Z");
    assert.equal(stoppedAt({ state: "waiting", endedAt: "2026-12-02T09:00:00.000Z" }), undefined);
  });
});

describe("a project's columns in the Projects view", () => {
  const SHOP_DONE = SHOP.replace("- Old drawer removed", "- Older fix [lock] s3\n- Old drawer removed");
  type POf = Parameters<typeof projectStatusOf>[0];
  const pof = (more: Partial<POf> = {}): POf => ({ board: board(SHOP_DONE), live: (id) => id === "s1" || id === "s2", atWork: () => true, left: () => ({ since: null, unfinished: 0 }), needs: () => null, shown: [], whole: false, ...more });
  /** Since when each session waits on the developer, by id: the rest wait on nothing. */
  const waits = (since: Record<string, string>) => (id: string) => since[id] ?? null;

  it("are the board's columns in the desk's order, Done folded to its latest 3, latest first, saying how many the fold leaves out, and whole unfolded", () => {
    assert.deepEqual(COLUMN_ORDER, ["Waiting", "Doing", "Todo", "Done"]);
    assert.equal(DONE_LATEST, 3);
    assert.deepEqual(titles(projectStatusOf(pof())), [
      ["Waiting", ["Ship it this week", "Logo"]],
      ["Doing", ["Pay button", "Webhooks", "Rebase"]],
      ["Todo", ["Coupons", "Saved cards"]],
      ["Done", ["Old drawer removed", "Older fix"]],
    ]);
    assert.deepEqual(projectStatusOf(pof()).map((g) => g.folds), [0, 0, 0, 0], "two done: none left out");
    // In the file: D1, D2, D3, Older fix, Old drawer removed; the latest is the list's end.
    const five = board(SHOP_DONE.replace("- Older fix [lock] s3", "- D1\n- D2\n- D3\n- Older fix [lock] s3"));
    const done = (whole: boolean) => rows(projectStatusOf(pof({ board: five, whole })), "Done").map((r) => r.kind === "task" && r.card.title);
    assert.deepEqual(done(false), ["Old drawer removed", "Older fix", "D3"]);
    assert.deepEqual(done(true), ["Old drawer removed", "Older fix", "D3", "D2", "D1"]);
    for (const whole of [false, true]) assert.deepEqual(projectStatusOf(pof({ board: five, whole })).map((g) => g.folds), [0, 0, 0, 2], "what folding leaves out, folded or not");
  });

  it("names no session's own card and keeps who holds each; a session nothing waits on leaves its card in its column", () => {
    const st = projectStatusOf(pof());
    assert.deepEqual(row(st, "Doing", "Pay button").lock, { kind: "running", sessionId: "s1" });
    assert.deepEqual(row(st, "Doing", "Rebase").lock, { kind: "ended", sessionId: "gone" });
    assert.deepEqual(rows(st, "Waiting").map((r) => r.kind === "task" && r.card.title), ["Ship it this week", "Logo"]);
    assert.equal(row(st, "Doing", "Pay button").rose, null);
  });

  it("says under each card its first note, under a Waiting one what it waits for, and counts the subtasks done of those that have some", () => {
    const st = projectStatusOf(pof());
    assert.deepEqual(row(st, "Doing", "Pay button").detail, { kind: "note", text: "Keeps the button in view." });
    assert.deepEqual(row(st, "Waiting", "Ship it this week").detail, { kind: "waits", text: "you decide" });
    assert.deepEqual(row(st, "Waiting", "Logo").detail, { kind: "note", text: "The designer sends it." });
    assert.deepEqual(row(st, "Done", "Old drawer removed").detail, { kind: "note", text: "Merged after 3 rounds." });
    assert.equal(row(st, "Doing", "Webhooks").detail, null);
    assert.deepEqual(row(st, "Doing", "Pay button").count, { done: 1, total: 2 });
    assert.deepEqual(row(st, "Todo", "Coupons").count, { done: 0, total: 1 });
    assert.equal(row(st, "Todo", "Saved cards").count, null);
  });

  it("shows each session in the first card it holds, In progress first, its agents under it with every project in view, while it works", () => {
    const twice = board(SHOP_DONE.replace("- Rebase [lock] gone", "- Rebase [lock] s1").replace("- Logo", "- Logo [lock] s4"));
    const st = projectStatusOf(pof({ board: twice, live: (id) => id !== "gone", atWork: (id) => id === "s1" || id === "s4" }));
    assert.deepEqual(rows(st, "Doing").map((r) => r.kind === "task" && [r.card.title, r.carries, r.agents]), [["Pay button", true, true], ["Webhooks", true, false], ["Rebase", false, false]]);
    assert.deepEqual([row(st, "Waiting", "Logo").carries, row(st, "Waiting", "Logo").agents], [true, true], "a session holding only a Waiting card is shown in it");
    assert.equal(row(projectStatusOf(pof({ board: twice, whole: true })), "Doing", "Pay button").agents, true, "the same with projects chosen");
    // A session that ended has no agents at work, whatever is still recorded of them.
    assert.equal(row(projectStatusOf(pof({ board: twice, live: (id) => id === "s1" })), "Waiting", "Logo").agents, false);
  });

  it("says a card In progress no running session works was left, since when and with how many agents unfinished, and marks it so", () => {
    const left = (id: string) => (id === "gone" ? { since: "2026-12-02T09:00:00.000Z", unfinished: 2 } : assert.fail(`asked of ${id}, which runs`));
    const st = projectStatusOf(pof({ board: board(SHOP_DONE.replace("- Rebase [lock] gone", "- Rebase [lock] gone\n- Unheld").replace("- Logo", "- Logo [lock] gone")), left }));
    assert.deepEqual(rows(st, "Doing").map((r) => r.kind === "task" && [r.card.title, r.left, markOf(r, "Doing")]), [
      ["Pay button", null, "doing"],
      ["Webhooks", null, "doing"],
      ["Rebase", { since: "2026-12-02T09:00:00.000Z", unfinished: 2 }, "left"],
      ["Unheld", { since: null, unfinished: 0 }, "left"],
    ]);
    assert.equal(row(st, "Doing", "Rebase").agents, false, "no work under way is drawn under it");
    // Only In progress claims work: a card waiting, to do or done whose session ended is not left, it says who held it.
    assert.deepEqual([row(st, "Waiting", "Logo").left, markOf(row(st, "Waiting", "Logo"), "Waiting")], [null, "wait"]);
    assert.deepEqual([markOf(row(st, "Todo", "Coupons"), "Todo"), markOf(row(st, "Done", "Old drawer removed"), "Done")], [null, null], "slim cards carry no mark");
    // Its session ended asking: risen, it is marked as what needs the developer.
    const risen = row(projectStatusOf(pof({ left, needs: waits({ gone: "2026-12-04T10:05:00.000Z" }) })), "Waiting", "Rebase");
    assert.deepEqual([risen.rose, markOf(risen, "Waiting")], ["Doing", "you"]);
  });

  it("raises to Waiting on you the card of a session that needs the developer, naming the column it stays in, and leaves it there once nothing waits", () => {
    const st = projectStatusOf(pof({ needs: waits({ s1: "2026-12-04T10:05:00.000Z" }) }));
    assert.deepEqual(titles(st)[0], ["Waiting", ["Pay button", "Ship it this week", "Logo"]], "first, above the board's Waiting cards");
    assert.equal(row(st, "Waiting", "Pay button").rose, "Doing");
    assert.deepEqual(titles(st)[1], ["Doing", ["Webhooks", "Rebase"]], "In progress no longer draws it");
    assert.deepEqual(rows(st, "Waiting").map(needsNow), [true, false, false]);
    assert.deepEqual(titles(projectStatusOf(pof())), titles(projectStatusOf(pof({ needs: waits({ nobody: "2026-12-04T10:05:00.000Z" }) }))), "back where the board has it");
  });

  it("raises only the card that carries the session, from any column, Done's that is not drawn too, the oldest wait first", () => {
    const held = board(SHOP_DONE.replace("- Rebase [lock] gone", "- Rebase [lock] s1").replace("- Logo", "- Logo [lock] s4"));
    const st = projectStatusOf(pof({ board: held, needs: waits({ s1: "2026-12-04T10:05:00.000Z", s4: "2026-12-04T10:01:00.000Z", s3: "2026-12-04T10:03:00.000Z" }) }));
    assert.deepEqual(rows(st, "Waiting").filter(needsNow).map((r) => r.kind === "task" && [r.card.title, r.rose]), [["Logo", "Waiting"], ["Older fix", "Done"], ["Pay button", "Doing"]]);
    assert.deepEqual(titles(st)[1], ["Doing", ["Webhooks", "Rebase"]], "its other card stays, as a card it holds");
    assert.deepEqual(titles(st)[3], ["Done", ["Old drawer removed"]]);
  });

  it("gives a session the board shows that holds none of its cards a dotted card: in Waiting on you while it needs the developer, else In progress while it runs, else Done", () => {
    const st = projectStatusOf(pof({ shown: ["s1", "s7", "s8", "s9"], live: (id) => id !== "s9", needs: waits({ s7: "2026-12-04T10:02:00.000Z" }) }));
    assert.deepEqual(rows(st, "Waiting")[0], { kind: "loose", sessionId: "s7" });
    assert.equal(needsNow({ kind: "loose", sessionId: "s7" }), true);
    assert.deepEqual(rows(st, "Doing").at(-1), { kind: "loose", sessionId: "s8" }, "after the board's cards");
    assert.deepEqual(rows(st, "Done").at(-1), { kind: "loose", sessionId: "s9" }, "ended, with nothing that waits: In progress would claim it works");
    assert.ok(!rows(st, "Doing").some((r) => r.kind === "loose" && r.sessionId === "s9"));
    assert.ok(!rows(st, "Doing").some((r) => r.kind === "loose" && r.sessionId === "s1"), "a session holding a card is shown in it");
    const none = projectStatusOf(pof({ board: undefined, shown: ["s1"], needs: waits({ s1: "2026-12-04T10:02:00.000Z" }) }));
    assert.deepEqual(rows(none, "Waiting"), [{ kind: "loose", sessionId: "s1" }], "with no board, every session holds none");
  });
});

describe("where a card moved on the desk lands", () => {
  it("counts the undo down as long as the server keeps it", () => {
    assert.equal(UNDO_MS, SERVER_UNDO_MS);
  });

  it("draws Done latest first, whole unfolded or its latest folded, every other column as the file", () => {
    assert.equal(drawnAs("Doing", false), "file");
    assert.equal(drawnAs("Todo", true), "file");
    assert.equal(drawnAs("Done", true), "reversed");
    assert.equal(drawnAs("Done", false), "latest");
  });

  it("names the card that follows in the file, the end as none", () => {
    const titles = ["A", "B", "C"];
    assert.deepEqual([0, 1, 2, 3].map((at) => beforeAt(titles, at, "file")), ["A", "B", "C", undefined]);
    // Drawn C, B, A: on top is the file's end, at the bottom before A.
    assert.deepEqual([0, 1, 2, 3].map((at) => beforeAt(titles, at, "reversed")), [undefined, "C", "B", "A"]);
    assert.deepEqual([0, 1].map((at) => beforeAt(titles, at, "latest")), [undefined, undefined]);
  });

  it("tells a drop that leaves the card where it was", () => {
    assert.ok(staysPut(["A", "B", "C"], "B", "C"));
    assert.ok(staysPut(["A", "B", "C"], "C", undefined));
    assert.ok(!staysPut(["A", "B", "C"], "B", "A"));
    assert.ok(!staysPut(["A", "B"], "Z", undefined));
  });

  it("steps a card up and down in the order drawn, never past an end", () => {
    const titles = ["A", "B", "C"];
    assert.deepEqual(stepped(titles, "B", -1, "file"), { before: "A" });
    assert.deepEqual(stepped(titles, "B", 1, "file"), { before: undefined });
    assert.equal(stepped(titles, "A", -1, "file"), null);
    assert.equal(stepped(titles, "C", 1, "file"), null);
    // Drawn C, B, A: B up goes above C, the file's end; B down goes below A, before it.
    assert.deepEqual(stepped(titles, "B", -1, "reversed"), { before: undefined });
    assert.deepEqual(stepped(titles, "B", 1, "reversed"), { before: "A" });
    assert.equal(stepped(titles, "C", -1, "reversed"), null);
    assert.equal(stepped(titles, "C", 1, "latest"), null);
    assert.equal(stepped(titles, "Z", 1, "file"), null);
  });

  it("leaves out only the first card of a title", () => {
    assert.deepEqual(without(["A", "B", "A"], "A"), ["B", "A"]);
    assert.deepEqual(without(["A"], "Z"), ["A"]);
  });
});
