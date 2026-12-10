import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boardView, parseBoard } from "../src/board/board.ts";
import type { DeskBoard } from "../src/core/protocol.ts";
import { COLUMN_ORDER, projectStatusOf, statusOf } from "../src/web/board-status.js";

/** A board as the desk's state gives it, read from `text` by the board's own parser. */
const board = (text: string): DeskBoard => ({ ...boardView("shop", true, parseBoard(text).board), exists: true, updatedAt: "2026-12-04T10:00:00.000Z" });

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

type Of = Parameters<typeof statusOf>[0];
const of = (more: Partial<Of> = {}): Of => ({ board: board(SHOP), sessionId: "s1", known: (id) => id === "s1" || id === "s2", asking: () => false, reviews: [], running: false, ...more });
const titles = (st: ReturnType<typeof statusOf>) => st.groups.map((g) => [g.name, g.rows.map((r) => (r.kind === "task" ? r.card.title : r.kind === "review" ? `review ${r.title}` : "running"))]);
/** The rows of a group, by its board column. */
const rows = (st: Pick<ReturnType<typeof statusOf>, "groups">, group: string) => st.groups.find((g) => g.name === group)?.rows ?? [];
const row = (st: Pick<ReturnType<typeof statusOf>, "groups">, group: string, title: string) => {
  const r = rows(st, group).find((x) => x.kind === "task" && x.card.title === title);
  assert.ok(r && r.kind === "task", `${group} holds ${title}`);
  return r;
};

describe("the Status tab's groups from a project board", () => {
  it("are the board's columns one to one, in the desk's order: Waiting, Doing, Todo, Done", () => {
    const st = statusOf(of());
    assert.deepEqual(titles(st), [
      ["Waiting", ["Ship it this week", "Logo"]],
      ["Doing", ["Pay button", "Webhooks", "Rebase"]],
      ["Todo", ["Coupons", "Saved cards"]],
      ["Done", ["Old drawer removed"]],
    ]);
    assert.deepEqual(st.source, { kind: "board", updatedAt: "2026-12-04T10:00:00.000Z" });
    assert.equal(st.task, "Pay button", "the session's questions carry the title of the card it holds");
  });

  it("puts a Doing card whose session waits on a question also under Waiting, saying whose question it is", () => {
    const st = statusOf(of({ asking: (id) => id === "s1" || id === "s2" }));
    assert.deepEqual(titles(st)[0], ["Waiting", ["Pay button", "Webhooks", "Ship it this week", "Logo"]]);
    const [own, other] = rows(st, "Waiting");
    assert.deepEqual(own?.kind === "task" && own.detail, { kind: "asks", own: true });
    assert.deepEqual(other?.kind === "task" && other.detail, { kind: "asks", own: false });
    assert.equal(own?.kind === "task" && own.lock, null, "its own copy: its In progress row says who holds it");
    assert.deepEqual(other?.kind === "task" && other.lock, { kind: "other", sessionId: "s2" }, "another session's copy keeps the way to it");
    assert.equal(row(st, "Doing", "Pay button").asks, true, "its In progress card says it waits too");
    assert.equal(row(st, "Doing", "Rebase").asks, false);
    assert.deepEqual(titles(statusOf(of()))[0], ["Waiting", ["Ship it this week", "Logo"]], "no question, no copy");
  });

  it("says under each task its first note, and under a Waiting one what it waits for", () => {
    const st = statusOf(of());
    assert.deepEqual(row(st, "Doing", "Pay button").detail, { kind: "note", text: "Keeps the button in view." });
    assert.deepEqual(row(st, "Waiting", "Ship it this week").detail, { kind: "waits", text: "you decide" });
    assert.deepEqual(row(st, "Waiting", "Logo").detail, { kind: "note", text: "The designer sends it." });
    assert.deepEqual(row(st, "Done", "Old drawer removed").detail, { kind: "note", text: "Merged after 3 rounds." });
    assert.equal(row(st, "Doing", "Webhooks").detail, null);
  });

  it("counts the subtasks done of every card that has some, and lists them, with the links, only In progress", () => {
    const st = statusOf(of());
    assert.deepEqual(row(st, "Doing", "Pay button").count, { done: 1, total: 2 });
    assert.deepEqual(row(st, "Doing", "Pay button").subtasks?.map((t) => [t.text, t.done]), [["Wire it", true], ["Test it", false]]);
    assert.deepEqual(row(st, "Doing", "Pay button").links, ["src/pay.ts"]);
    assert.deepEqual(row(st, "Todo", "Coupons").count, { done: 0, total: 1 });
    assert.equal(row(st, "Todo", "Coupons").subtasks, null);
    assert.deepEqual(row(st, "Done", "Old drawer removed").count, { done: 1, total: 1 });
    assert.equal(row(st, "Done", "Old drawer removed").subtasks, null);
    assert.equal(row(st, "Todo", "Saved cards").count, null);
  });

  it("tells this session's cards from another session's the desk knows and one it does not", () => {
    const st = statusOf(of());
    assert.deepEqual(row(st, "Doing", "Pay button").lock, { kind: "own" });
    assert.deepEqual(row(st, "Doing", "Webhooks").lock, { kind: "other", sessionId: "s2" });
    assert.deepEqual(row(st, "Doing", "Rebase").lock, { kind: "unknown" });
    assert.equal(row(st, "Waiting", "Logo").lock, null);
  });

  it("puts the running agents under the card the session holds In progress, else on a row of their own first In progress", () => {
    const held = statusOf(of({ running: true }));
    assert.equal(row(held, "Doing", "Pay button").agents, true);
    assert.equal(row(held, "Doing", "Webhooks").agents, false);
    assert.equal(rows(held, "Doing").some((r) => r.kind === "running"), false);
    // To do reads as one line of titles and Done as a list: a card held there draws no agents, the Running row does.
    for (const [column, card] of [["Todo", "Saved cards"], ["Done", "Old drawer removed"], ["Waiting", "Logo"]] as const) {
      const later = board(SHOP.replace("- Pay button [lock] s1", "- Pay button").replace(`- ${card}`, `- ${card} [lock] s1`));
      const st = statusOf(of({ board: later, running: true }));
      assert.equal(row(st, column, card).agents, false, `a card held in ${column} takes no agents`);
      assert.equal(rows(st, "Doing")[0]?.kind, "running", `held in ${column}, they are on the Running row`);
      assert.equal(st.task, card, `held in ${column}, it still names the session's questions`);
    }
    const none = statusOf(of({ sessionId: "s9", running: true }));
    assert.equal(rows(none, "Doing")[0]?.kind, "running");
    assert.equal(none.task, null);
    assert.equal(rows(statusOf(of({ sessionId: "s9" })), "Doing").some((r) => r.kind === "running"), false, "nothing running, no row");
    const asked = statusOf(of({ running: true, asking: (id) => id === "s1" }));
    const copy = rows(asked, "Waiting")[0];
    assert.equal(copy?.kind === "task" && copy.agents, false, "its copy under Waiting does not repeat them");
    assert.equal(copy?.kind === "task" && copy.lock, null, "nor who holds it, which its In progress row says");
  });

  it("adds the session's open reviews under Waiting, with their progress when the page counts it", () => {
    const st = statusOf(of({ reviews: [{ id: "r1", title: "Copy", progress: { done: 3, total: 12 } }, { id: "r2", title: "Logo variants" }] }));
    assert.deepEqual(rows(st, "Waiting").slice(-2), [
      { kind: "review", id: "r1", title: "Copy", progress: { done: 3, total: 12 } },
      { kind: "review", id: "r2", title: "Logo variants" },
    ]);
  });

  it("without a board shows only what runs, and says why: none yet, or why it could not be read", () => {
    for (const b of [undefined, { ...boardView("shop", false, parseBoard("").board), exists: false } as DeskBoard]) {
      const st = statusOf(of({ board: b, running: true }));
      assert.deepEqual(st.source, { kind: "none" });
      assert.deepEqual(titles(st), [["Waiting", []], ["Doing", ["running"]], ["Todo", []], ["Done", []]]);
    }
    const bad = statusOf(of({ board: { project: "shop", unreadable: "board.md is not a file" } }));
    assert.deepEqual(bad.source, { kind: "unreadable", reason: "board.md is not a file" });
    assert.ok(bad.groups.every((g) => g.rows.length === 0));
  });
});

describe("a project's columns in the Projects view", () => {
  const SHOP_DONE = SHOP.replace("- Old drawer removed", "- Older fix\n- Old drawer removed");
  type POf = Parameters<typeof projectStatusOf>[0];
  const pof = (more: Partial<POf> = {}): POf => ({ board: board(SHOP_DONE), known: (id) => id === "s1" || id === "s2", asking: () => false, atWork: () => true, reviews: [], whole: false, ...more });

  it("are the board's columns in the desk's order, Done cut to its latest with nothing selected and whole, latest first, with a selection", () => {
    assert.deepEqual(COLUMN_ORDER, ["Waiting", "Doing", "Todo", "Done"]);
    assert.deepEqual(titles({ ...projectStatusOf(pof()), task: null }), [
      ["Waiting", ["Ship it this week", "Logo"]],
      ["Doing", ["Pay button", "Webhooks", "Rebase"]],
      ["Todo", ["Coupons", "Saved cards"]],
      ["Done", ["Old drawer removed"]],
    ]);
    assert.deepEqual(rows(projectStatusOf(pof({ whole: true })), "Done").map((r) => r.kind === "task" && r.card.title), ["Old drawer removed", "Older fix"]);
  });

  it("names no session's own card, keeps who holds each, and copies no card under Waiting for a question: the page shows the question", () => {
    const st = projectStatusOf(pof({ asking: (id) => id === "s1" }));
    assert.deepEqual(row(st, "Doing", "Pay button").lock, { kind: "other", sessionId: "s1" });
    assert.deepEqual(row(st, "Doing", "Rebase").lock, { kind: "unknown" });
    assert.equal(row(st, "Doing", "Pay button").asks, true);
    assert.deepEqual(rows(st, "Waiting").map((r) => r.kind === "task" && r.card.title), ["Ship it this week", "Logo"]);
    assert.equal(row(st, "Doing", "Pay button").subtasks, null, "counted, not listed");
  });

  it("puts each session's agents under the first card it holds In progress, only with the project selected and the session at work", () => {
    const twice = board(SHOP_DONE.replace("- Rebase [lock] gone", "- Rebase [lock] s1"));
    const st = projectStatusOf(pof({ board: twice, whole: true, atWork: (id) => id === "s1" }));
    assert.deepEqual(rows(st, "Doing").map((r) => r.kind === "task" && [r.card.title, r.agents]), [["Pay button", true], ["Webhooks", false], ["Rebase", false]]);
    assert.ok(rows(projectStatusOf(pof({ board: twice, atWork: () => true })), "Doing").every((r) => r.kind === "task" && !r.agents), "with nothing selected, no agents");
  });

  it("puts the project's open reviews under Waiting, after its cards", () => {
    const st = projectStatusOf(pof({ reviews: [{ id: "r1", title: "Copy" }] }));
    assert.deepEqual(rows(st, "Waiting").at(-1), { kind: "review", id: "r1", title: "Copy" });
  });
});
