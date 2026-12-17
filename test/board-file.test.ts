// «Edit file» and the notice of a hand change (owner's decisions, step 2): the whole board.md saved from the desk only
// after its review, through the board writer, only over the text the editor read, every question about an id
// answered by the developer, with one Undo; and a card a hand edit took away put back or answered deleted.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { addCard, boardSha, moveCard, parseBoard } from "../src/board/board.ts";
import { fileText, reviewFile } from "../src/board/file-edit.ts";
import { changeBoard, type HistoryEntry } from "../src/board/file.ts";
import type { BoardIds, FileReview } from "../src/core/model.ts";
import { BoardMoves } from "../src/server/board-moves.ts";
import { deskBoards } from "../src/server/boards.ts";
import type { Store } from "../src/store/store.ts";
import { addSession, running, serve, tempHome, testStore, withFsMock, withoutIds } from "./helpers.ts";

const ID = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{6}$/;

describe("the review of a board's whole text", () => {
  const before = parseBoard(`## Doing
- Pay button #a1b2c3 [lock] s1
  - [ ] wire
  - [ ] test

## Todo
- Search #b2c3d4
- Refunds #c3d4e5
- Old drawer #d4e5f6
`);
  const given = new Set(["a1b2c3", "b2c3d4", "c3d4e5", "d4e5f6"]);
  const known = { given, archived: new Set<string>() };

  it("says per card by id what saving does: renamed and ticked, moved, new, deleted", () => {
    const after = parseBoard(`## Doing
- Pay by card #a1b2c3 [lock] s1
  - [x] wire

## Todo
- Refunds #c3d4e5
- Coupon field

## Done
- Search #b2c3d4
`);
    const review = reviewFile(before, after, known, []);
    assert.deepEqual(review.questions, []);
    assert.deepEqual(review.changes, [
      { kind: "changed", id: "a1b2c3", title: "Pay by card", from: "Doing", to: "Doing", lock: "s1", edits: [{ what: "renamed", was: "Pay button", now: "Pay by card" }, { what: "ticked", subtask: "wire" }, { what: "subtaskRemoved", subtask: "test" }] },
      { kind: "new", title: "Coupon field", column: "Todo", line: 7 },
      { kind: "changed", id: "b2c3d4", title: "Search", from: "Todo", to: "Done", edits: [] },
      { kind: "deleted", id: "d4e5f6", title: "Old drawer", column: "Todo" },
    ] satisfies FileReview["changes"]);
  });

  it("asks about an id on two lines, a line that lost its id and an id the board never gave, nothing renumbered until answered", () => {
    const after = parseBoard(`## Doing
- Pay button #a1b2c3 [lock] s1

## Todo
- Search #b2c3d4
- Refunds
- Color #ff0000

## Done
- Search again #b2c3d4
`);
    const open = reviewFile(before, after, known, []);
    assert.deepEqual(open.questions, [
      { kind: "twin", id: "b2c3d4", title: "Search", lines: [5, 10] },
      { kind: "lost", id: "c3d4e5", title: "Refunds", line: 6 },
      { kind: "foreign", id: "ff0000", title: "Color", line: 7 },
    ]);
    assert.deepEqual(open.changes.map((c) => c.kind), ["changed", "deleted"], "the pay button lost its subtasks; the old drawer is gone; nothing said of the cards asked about");
    assert.throws(() => fileText(before, after, known, [], () => "e5f6a7"), /3 questions wait for your answer, so nothing was saved: #b2c3d4 is on lines 5 and 10/);
    const choices = [{ line: 10, id: "b2c3d4", answer: "keep" }, { line: 6, id: "c3d4e5", answer: "id" }, { line: 7, id: "ff0000", answer: "title" }] as const;
    const answered = reviewFile(before, after, known, choices);
    assert.deepEqual(answered.changes.map((c) => [c.kind, "id" in c ? c.id : c.title]), [["changed", "a1b2c3"], ["new", "Search"], ["new", "Color"], ["changed", "b2c3d4"], ["deleted", "d4e5f6"]]);
    const { text } = fileText(before, after, known, choices, () => "e5f6a7");
    assert.equal(text, `## Doing
- Pay button #a1b2c3 [lock] s1

## Todo
- Search
- Refunds #c3d4e5
- Color #ff0000 #e5f6a7

## Done
- Search again #b2c3d4
`);
    assert.equal(parseBoard(text).cards.find((c) => c.card.id === "e5f6a7")?.card.title, "Color #ff0000", "kept as part of the title");
    const { text: other } = fileText(before, after, known, [{ line: 5, id: "b2c3d4", answer: "keep" }, { line: 6, id: "c3d4e5", answer: "new" }, { line: 7, id: "ff0000", answer: "remove" }], () => "e5f6a7");
    assert.match(other, /\n- Search #b2c3d4\n- Refunds\n- Color\n\n## Done\n- Search again\n/);
  });

  it("pairs the card that keeps a twin's id with the twin in its own column, so its session is told no move", () => {
    const twins = parseBoard("## Todo\n- Dictation #a1b2c3 [lock] s1\n\n## Done\n- Dictation #a1b2c3\n");
    const kept = parseBoard("## Todo\n- Dictation\n\n## Done\n- Dictation #a1b2c3\n");
    assert.deepEqual(reviewFile(twins, kept, known, []).changes.filter((c) => c.kind === "changed"), [], "#a1b2c3 stays in Done: no move");
  });

  it("refuses at the save an answer to what no line asks, twice the same line, or one that does not answer it; the review leaves out what the text no longer asks", () => {
    const after = parseBoard(`## Todo\n- Search #b2c3d4\n- Search copy #b2c3d4\n`);
    const give = () => "e5f6a7";
    assert.throws(() => fileText(before, after, known, [{ line: 1, id: "b2c3d4", answer: "keep" }], give), /choices\[0\]: line 1 asks nothing about #b2c3d4/);
    assert.throws(() => fileText(before, after, known, [{ line: 2, id: "b2c3d4", answer: "id" }], give), /"id" does not answer what line 2 asks \(one of keep\)/);
    assert.throws(() => fileText(before, after, known, [{ line: 2, id: "b2c3d4", answer: "keep" }, { line: 3, id: "b2c3d4", answer: "keep" }], give), /lines 2 and 3 both keep #b2c3d4/);
    assert.throws(() => fileText(before, after, known, [{ line: 2, id: "b2c3d4", answer: "keep" }, { line: 2, id: "b2c3d4", answer: "keep" }], give), /line 2 is answered twice/);
    assert.deepEqual(reviewFile(before, after, known, [{ line: 9, id: "b2c3d4", answer: "keep" }]).questions, [{ kind: "twin", id: "b2c3d4", title: "Search", lines: [2, 3] }]);
    assert.deepEqual(reviewFile(before, parseBoard("## Todo\n- Color #ff0000\n"), { given: undefined, archived: new Set() }, []).questions, [], "no board.json yet: no id is foreign");
    const handWritten = parseBoard("## Todo\n- Search #b2c3d4\n- Written by hand\n");
    assert.deepEqual(reviewFile(handWritten, handWritten, known, []).changes, [], "a card written without an id gets one at any write: no change of the save");
    assert.deepEqual(reviewFile(handWritten, parseBoard("## Todo\n- Search #b2c3d4\n- Written by hand\n- Written by hand\n"), known, []).changes, [{ kind: "new", title: "Written by hand", column: "Todo", line: 4 }], "one more of its title is new");
  });
  it("knows a card written without an id by its title: deleted when no line has it, as one with an id is, kept when one in another column does", () => {
    const hand = parseBoard("## Doing\n- Hand card [lock] s1\n\n## Todo\n- Search #b2c3d4\n- Loose idea\n");
    const without = parseBoard("## Doing\n\n## Todo\n- Search #b2c3d4\n");
    assert.deepEqual(reviewFile(hand, without, known, []).changes, [
      { kind: "deleted", title: "Hand card", column: "Doing", lock: "s1" },
      { kind: "deleted", title: "Loose idea", column: "Todo" },
    ]);
    assert.deepEqual(fileText(hand, without, known, [], () => "e5f6a7").gone.map((g) => g.card.title), ["Hand card", "Loose idea"], "the save deletes them, so a lock on one is judged");
    const moved = parseBoard("## Doing\n- Loose idea\n\n## Todo\n- Search #b2c3d4\n- Hand card [lock] s1\n");
    assert.deepEqual(reviewFile(hand, moved, known, []).changes, [], "each still on a line of the text, in another column");
    assert.deepEqual(fileText(hand, moved, known, [], () => "e5f6a7").gone, []);
    const twins = parseBoard("## Doing\n- Loose idea\n\n## Todo\n- Loose idea\n");
    assert.deepEqual(reviewFile(twins, parseBoard("## Doing\n\n## Todo\n- Loose idea\n"), known, []).changes, [{ kind: "deleted", title: "Loose idea", column: "Doing" }], "of two with one title, the one left in its column is kept");
  });
  it("pairs a card written without an id before asking of it, by its title as the board compares titles, its lock and column first", () => {
    const give = () => "e5f6a7";
    const both = parseBoard("## Doing\n- Search [lock] s1\n\n## Todo\n- Search #b2c3d4\n");
    const kept = parseBoard("## Doing\n- Search [lock] s1\n\n## Todo\n");
    assert.deepEqual(reviewFile(both, kept, known, []), { questions: [], changes: [{ kind: "deleted", id: "b2c3d4", title: "Search", column: "Todo" }] }, "the card without an id is still there: no id is lost on it");
    assert.deepEqual(fileText(both, kept, known, [], give).gone.map((g) => g.card.id), ["b2c3d4"]);
    const hand = parseBoard("## Todo\n- Loose idea\n");
    const foreign = parseBoard("## Todo\n- Loose idea #f0f0f0\n");
    const asked = [{ kind: "foreign", id: "f0f0f0", title: "Loose idea", line: 2 }];
    assert.deepEqual(reviewFile(hand, foreign, known, []), { questions: asked, changes: [] }, "unanswered, it may be the card");
    assert.deepEqual(reviewFile(hand, foreign, known, [{ line: 2, id: "f0f0f0", answer: "remove" }]).changes, [], "its id gone, it is the card");
    assert.deepEqual(fileText(hand, foreign, known, [{ line: 2, id: "f0f0f0", answer: "remove" }], give).gone, []);
    assert.deepEqual(reviewFile(hand, foreign, known, [{ line: 2, id: "f0f0f0", answer: "title" }]).changes, [{ kind: "new", title: "Loose idea", column: "Todo", line: 2 }, { kind: "deleted", title: "Loose idea", column: "Todo" }], "the id part of its title, it is another card");
    assert.deepEqual(reviewFile(hand, parseBoard("## Todo\n- loose idea\n"), known, []).changes, [], "a title that looks the same");
    const locked = parseBoard("## Doing\n- Loose idea [lock] s1\n\n## Todo\n- Loose idea\n");
    const movedLocked = parseBoard("## Doing\n\n## Todo\n- Loose idea [lock] s1\n");
    assert.deepEqual(reviewFile(locked, movedLocked, known, []).changes, [{ kind: "deleted", title: "Loose idea", column: "Todo" }], "of two, the one with its lock is kept, in any column");
    assert.deepEqual(fileText(locked, movedLocked, known, [], give).gone.map((g) => g.card.lock), [undefined]);
    const held = parseBoard("## Doing\n- Foo #a1b2c3 [lock] s1\n\n## Todo\n- Foo\n");
    const idDropped = parseBoard("## Doing\n- Foo [lock] s1\n\n## Todo\n");
    const lost = { kind: "lost", id: "a1b2c3", title: "Foo", line: 2 };
    assert.deepEqual(reviewFile(held, idDropped, known, []).questions, [lost], "a card under an id now on no line fits it better than the one without an id: asked");
    const keeps = [{ line: 2, id: "a1b2c3", answer: "id" as const }];
    assert.deepEqual(reviewFile(held, idDropped, known, keeps).changes, [{ kind: "deleted", title: "Foo", column: "Todo" }], "it keeps its id: the one without an id is deleted");
    assert.deepEqual(fileText(held, idDropped, known, keeps, give).gone.map((g) => [g.column, g.card.id]), [["Todo", undefined]]);
    const tie = parseBoard("## Doing\n- Foo #a1b2c3 [lock] s1\n- Foo [lock] s2\n");
    assert.deepEqual(reviewFile(tie, parseBoard("## Doing\n- Foo\n"), known, []).questions, [lost], "as close as the one without an id: asked, which deletes nothing");
    assert.deepEqual(reviewFile(tie, parseBoard("## Doing\n- Foo\n"), known, []).changes, [], "while it is asked, the held one without an id is not shown deleted");
    const two = parseBoard("## Doing\n- Foo #a1b2c3\n- Foo #b2c3d4 [lock] s2\n\n## Todo\n- Foo\n");
    const heldKept = parseBoard("## Doing\n- Foo [lock] s2\n\n## Todo\n");
    assert.deepEqual(reviewFile(two, heldKept, known, []).questions, [{ kind: "lost", id: "b2c3d4", title: "Foo", line: 2 }], "the closest vanished id is the one asked");
    assert.deepEqual(reviewFile(two, heldKept, known, [{ line: 2, id: "b2c3d4", answer: "id" }]).changes.map((c) => [c.kind, "id" in c ? c.id : undefined]), [["deleted", "a1b2c3"], ["deleted", undefined]]);
    const many = parseBoard("## Doing\n- Foo #a1b2c3 [lock] s1\n- Foo [lock] s2\n\n## Todo\n- Foo #b2c3d4\n- Foo\n");
    const manyAfter = parseBoard("## Doing\n- Foo [lock] s2\n- Foo [lock] s1\n\n## Todo\n- Foo\n");
    assert.deepEqual(reviewFile(many, manyAfter, known, []).questions, [{ kind: "lost", id: "a1b2c3", title: "Foo", line: 3 }, { kind: "lost", id: "b2c3d4", title: "Foo", line: 6 }], "each line asked of the id closest to it");
    const bothIds = [{ line: 3, id: "a1b2c3", answer: "id" as const }, { line: 6, id: "b2c3d4", answer: "id" as const }];
    assert.deepEqual(reviewFile(many, manyAfter, known, bothIds).changes, [{ kind: "deleted", title: "Foo", column: "Todo" }], "each keeps its id: the Todo one without an id is deleted, the held one kept");
    const notTodo = [{ line: 3, id: "a1b2c3", answer: "id" as const }, { line: 6, id: "b2c3d4", answer: "new" as const }];
    assert.deepEqual(reviewFile(many, manyAfter, known, notTodo).changes, [{ kind: "deleted", id: "b2c3d4", title: "Foo", column: "Todo" }], "not #b2c3d4: it is the Todo one without an id, not a new card");
    assert.deepEqual(fileText(many, manyAfter, known, notTodo, give).gone.map((g) => g.card.id), ["b2c3d4"]);
  });
  it("lists what only «Edit file» changes: subtasks or cards put in another order, other lines, a lock taken off or put on", () => {
    const after = parseBoard(`## Doing
- Pay button #a1b2c3
  - [ ] test
  - [ ] wire

## Todo
- Refunds #c3d4e5 [lock] s2
- Search #b2c3d4
  see the spec
- Old drawer #d4e5f6
`);
    assert.deepEqual(reviewFile(before, after, known, []).changes, [
      { kind: "changed", id: "a1b2c3", title: "Pay button", from: "Doing", to: "Doing", edits: [], locks: { was: "s1" }, lines: true },
      { kind: "changed", id: "c3d4e5", title: "Refunds", from: "Todo", to: "Todo", edits: [], lock: "s2", locks: { now: "s2" }, reordered: true },
      { kind: "changed", id: "b2c3d4", title: "Search", from: "Todo", to: "Todo", edits: [], lines: true },
    ] satisfies FileReview["changes"], "one card put above another says that card only; a note added and subtasks reordered are other lines");
  });

  it("asks about an id an archived card carries pasted on the board, never taking it for that card back", () => {
    const after = parseBoard("## Todo\n- Search #b2c3d4\n- Dark mode #e5f6a7\n");
    const ids = { given: new Set([...given, "e5f6a7"]), archived: new Set(["e5f6a7"]) };
    const review = reviewFile(before, after, ids, []);
    assert.deepEqual(review.questions, [{ kind: "foreign", id: "e5f6a7", title: "Dark mode", line: 3, archived: true }]);
    assert.ok(!review.changes.some((c) => c.kind === "back"), "not back: the archive still has that card");
    assert.throws(() => fileText(before, after, ids, [], () => "f6a7b8"), /#e5f6a7 on line 3 is the id of a card in the archive: say whether it is part of the title or goes/);
    const { text, back } = fileText(before, after, ids, [{ line: 3, id: "e5f6a7", answer: "remove" }], () => "f6a7b8");
    assert.deepEqual([text.split("\n")[2], back], ["- Dark mode", []], "a new card, which gets its own id as it is written");
  });

  it("finds the card that lost its id by title in a long board at once, not card by card", () => {
    const n = 8000;
    const long = parseBoard(`## Todo\n${Array.from({ length: n }, (_, i) => `- Card ${i} #${(0xa00000 + i).toString(16)}\n`).join("")}`);
    const lost = parseBoard(`## Todo\n${Array.from({ length: n }, (_, i) => `- Card ${i}\n`).join("")}`);
    const started = performance.now();
    const review = reviewFile(long, lost, { given: undefined, archived: new Set() }, []);
    assert.equal(review.questions.length, n);
    assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)} ms`);
  });
});

describe("«Edit file» and a hand change's notice, on the desk's server", () => {
  let root = "";
  let saved: string | undefined;
  let store: Store;
  let server: Awaited<ReturnType<typeof serve>>;
  let secret = "";
  beforeEach(async () => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(fs.realpathSync(tempHome()), "boards");
    process.env.AGENT_DESK_BOARDS = root;
    store = testStore();
    addSession(store, "s1");
    addSession(store, "s2");
    changeBoard(root, "shop", (p) => addCard(p, { title: "Pay button", column: "Todo", subtasks: ["wire", "test"] }));
    changeBoard(root, "shop", (p) => addCard(p, { title: "Search", column: "Todo" }));
    changeBoard(root, "shop", (p) => addCard(p, { title: "Refunds", column: "Waiting", waits: "the owner" }));
    changeBoard(root, "shop", (p) => addCard(p, { title: "Old drawer", column: "Todo" }));
    changeBoard(root, "shop", (p) => moveCard(p, "Pay button", "Doing", {}, { session: "s1", ...running("s1") }));
    secret = store.secret();
    server = await serve(store);
  });
  afterEach(async () => {
    await server.close();
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  const post = (kind: string, body: unknown) =>
    fetch(`${server.base}/api/boards/shop/${kind}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": secret }, body: JSON.stringify(body) });
  const file = () => path.join(root, "shop", "board.md");
  const raw = () => fs.readFileSync(file(), "utf8");
  const idOf = (title: string) => parseBoard(raw()).cards.find((c) => c.card.title === title)?.card.id ?? assert.fail(`no card ${title}`);
  const history = (): HistoryEntry[] => fs.readFileSync(path.join(root, "shop", "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as HistoryEntry);
  const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: string; token?: string } });
  const ok = async (kind: string, body: unknown) => {
    const { status, body: said } = await answer(await post(kind, body));
    assert.equal(status, 200, `${kind}: ${said.error ?? ""}`);
    return said;
  };
  /** The ids of the board as the desk's state shows them. */
  const ids = (): BoardIds => {
    const problems: string[] = [];
    const board = deskBoards([], problems, store.boardLosses(problems)).find((b) => b.project === "shop");
    assert.deepEqual(problems, []);
    assert.ok(board !== undefined && "columns" in board && board.exists && "lost" in board);
    return board;
  };

  it("opens board.md for the editor with the sha a save checks, and reviews a text as typed, writing nothing", async () => {
    const before = raw();
    const read = await fetch(`${server.base}/api/boards/shop/file`);
    const opened = (await read.json()) as { project: string; text: string; sha: string; path: string };
    assert.deepEqual([read.status, opened.project, opened.text, opened.sha], [200, "shop", before, boardSha(before)]);
    assert.ok(opened.path.endsWith(path.join("shop", "board.md")), opened.path);
    assert.equal((await fetch(`${server.base}/api/boards/nothing/file`)).status, 404);
    const review = await ok("file-review", { base: before, text: before.replace("- Search", "- Find"), choices: [] });
    assert.deepEqual(review, { questions: [], changes: [{ kind: "changed", id: idOf("Search"), title: "Find", from: "Todo", to: "Todo", edits: [{ what: "renamed", was: "Search", now: "Find" }] }] });
    const broken = await answer(await post("file-review", { base: before, text: before.replace(/(- Search #\w+\n)/, "$1stray line\n") }));
    assert.equal(broken.status, 400);
    assert.match(broken.body.error ?? "", /^your text line \d+: text after the card/);
    assert.equal(typeof broken.body.line, "number");
    assert.equal((await post("file-review", { base: before, text: "a\ud800b" })).status, 400, "a lone surrogate");
    assert.equal(raw(), before, "nothing written");
  });

  it("saves the text through the writer as the developer, its new cards given ids, tells the session holding a card it changed, and its one Undo puts the whole file back", async () => {
    const before = raw();
    const pay = idOf("Pay button");
    const search = idOf("Search");
    const text = before
      .replace(/- Pay button (#\w+ \[lock\] s1)\n {2}- \[ \] wire\n {2}- \[ \] test\n/, "- Pay by card $1\n  - [x] wire\n")
      .replace(/- Old drawer #\w+\n/, "")
      .replace(/(- Search #\w+\n)/, "$1- Coupon field\n");
    const said = await ok("file", { sha: boardSha(before), text, choices: [] });
    const now = raw();
    assert.match(withoutIds(now), /## Doing\n- Pay by card \[lock\] s1\n {2}- \[x\] wire\n/);
    assert.ok(ID.test(idOf("Coupon field")), "the new card has its id");
    assert.equal(idOf("Pay by card"), pay, "its id kept");
    assert.equal(idOf("Search"), search);
    assert.doesNotMatch(now, /Old drawer/);
    const last = history().at(-1);
    assert.deepEqual(last?.by, { desk: true });
    assert.match(last?.what ?? "", /^save board\.md's text from the desk; #[0-9a-f]{6} given to "Coupon field"$/);
    const [notice] = store.pendingNotices("s1");
    assert.deepEqual(notice && [notice.card, notice.id, notice.edits], ["Pay by card", pay, [{ what: "renamed", was: "Pay button", now: "Pay by card" }, { what: "ticked", subtask: "wire" }, { what: "subtaskRemoved", subtask: "test" }]]);
    assert.deepEqual(store.pendingNotices("s2"), []);
    assert.equal((await post("undo", { token: said.token })).status, 200);
    assert.equal(raw(), before, "the whole file as it was");
    assert.deepEqual(store.pendingNotices("s1"), [], "taken back before it was told");
  });

  it("overwrites nothing once board.md changed since the editor read it, and saves nothing for the text as read", async () => {
    const before = raw();
    changeBoard(root, "shop", (p) => moveCard(p, "Search", "Done"));
    const changed = raw();
    const refused = await answer(await post("file", { sha: boardSha(before), text: before.replace("- Search", "- Find"), choices: [] }));
    assert.equal(refused.status, 409);
    assert.match(refused.body.error ?? "", /^board\.md changed since you opened it, so nothing was saved/);
    assert.equal(raw(), changed);
    const same = await answer(await post("file", { sha: boardSha(changed), text: changed, choices: [] }));
    assert.deepEqual([same.status, same.body.error], [400, "nothing to save: the text is board.md as you opened it"]);
    assert.equal(raw(), changed);
  });

  it("refuses a save while an id is lost, on two lines or never given, until each is answered, and writes the answers", async () => {
    const before = raw();
    const search = idOf("Search");
    const refunds = idOf("Refunds");
    const text = before
      .replace(`- Refunds #${refunds}`, "- Refunds")
      .replace(/(## Doing\n)/, `$1- Search copy #${search}\n- Color #ff0000\n`);
    const open = await answer(await post("file", { sha: boardSha(before), text, choices: [] }));
    assert.equal(open.status, 400);
    assert.match(open.body.error ?? "", /^3 questions wait for your answer, so nothing was saved/);
    assert.equal(raw(), before);
    const lines = text.split("\n");
    const at = (start: string) => lines.findIndex((l) => l.startsWith(start)) + 1;
    await ok("file", { sha: boardSha(before), text, choices: [
      { line: at(`- Search #`), id: search, answer: "keep" },
      { line: at("- Refunds"), id: refunds, answer: "id" },
      { line: at("- Color"), id: "ff0000", answer: "title" },
    ] });
    assert.equal(idOf("Search"), search, "the line chosen keeps it");
    assert.equal(idOf("Refunds"), refunds, "it is that card");
    const copy = idOf("Search copy");
    const color = idOf("Color #ff0000");
    assert.ok(ID.test(copy) && copy !== search && ID.test(color) && color !== "ff0000", "the others get ids of their own");
    assert.deepEqual(ids().twins, []);
    assert.deepEqual(ids().foreign, []);
  });

  it("refuses to delete in the text a card a session still running holds, as the desk's delete does", async () => {
    const before = raw();
    const text = before.replace(/- Pay button #\w+ \[lock\] s1\n(?: {2}.*\n)*/, "");
    const refused = await answer(await post("file", { sha: boardSha(before), text, choices: [] }));
    assert.equal(refused.status, 423);
    assert.match(refused.body.error ?? "", /^"Pay button" is locked by session s1, which is still running/);
    assert.equal(raw(), before);
  });

  it("refuses to delete in the text a card written without an id that a session still running holds, and reviews its delete as an id's", async () => {
    fs.writeFileSync(file(), raw().replace("## Doing\n", "## Doing\n- Hand card [lock] s1\n"));
    const before = raw();
    const text = before.replace("- Hand card [lock] s1\n", "");
    const review = await ok("file-review", { base: before, text, choices: [] });
    assert.deepEqual(review, { questions: [], changes: [{ kind: "deleted", title: "Hand card", column: "Doing", lock: "s1" }] });
    const refused = await answer(await post("file", { sha: boardSha(before), text, choices: [] }));
    assert.equal(refused.status, 423);
    assert.match(refused.body.error ?? "", /^"Hand card" is locked by session s1, which is still running/);
    assert.equal(raw(), before);
  });

  it("saves a text deleting a card whose title a held card written without an id carries, that card kept", async () => {
    fs.writeFileSync(file(), raw().replace("## Doing\n", "## Doing\n- Search [lock] s1\n"));
    const before = raw();
    const search = parseBoard(before).cards.find((c) => c.card.title === "Search" && c.card.id !== undefined)?.card.id ?? assert.fail("no Search with an id");
    const text = before.replace(`- Search #${search}\n`, "");
    const review = await ok("file-review", { base: before, text, choices: [] });
    assert.deepEqual(review, { questions: [], changes: [{ kind: "deleted", id: search, title: "Search", column: "Todo" }] });
    await ok("file", { sha: boardSha(before), text, choices: [] });
    const now = parseBoard(raw()).cards.filter((c) => c.card.title === "Search");
    assert.deepEqual(now.map((c) => [c.column, c.card.lock, c.card.id === search]), [["Doing", "s1", false]]);
  });

  it("lets the developer choose which of two cards keeps the id a hand copy put on both, the text otherwise unchanged", async () => {
    const search = idOf("Search");
    fs.writeFileSync(file(), raw().replace("## Waiting\n", `## Waiting\n- Search #${search}\n  waits: a copy\n`));
    assert.deepEqual(ids().twins.map((t) => t.id), [search]);
    const text = raw();
    const keeps = text.split("\n").findIndex((l, i) => i > text.split("\n").indexOf("## Todo") && l.startsWith("- Search")) + 1;
    await ok("file", { sha: boardSha(text), text, choices: [{ line: keeps, id: search, answer: "keep" }] });
    assert.deepEqual(ids().twins, []);
    const cards = parseBoard(raw()).cards.filter((c) => c.card.title === "Search");
    assert.deepEqual(cards.map((c) => [c.column, c.card.id === search]), [["Waiting", false], ["Todo", true]]);
  });

  it("puts back a card a hand edit took away, in its column with its id, once only, and its Undo shows its notice again", async () => {
    const drawer = idOf("Old drawer");
    fs.writeFileSync(file(), raw().replace(`- Old drawer #${drawer}\n`, ""));
    assert.deepEqual(ids().lost.map((l) => [l.id, l.title, l.column]), [[drawer, "Old drawer", "Todo"]]);
    const said = await ok("put-back", { id: drawer });
    assert.match(raw(), new RegExp(`## Todo\\n(?:- .*\\n)*- Old drawer #${drawer}\\n`));
    assert.deepEqual(ids().lost, []);
    assert.deepEqual(store.boardLosses([]).losses, [], "no loss kept for a card back");
    const again = await answer(await post("put-back", { id: drawer }));
    assert.equal(again.status, 409);
    assert.equal(raw().split(`#${drawer}`).length, 2, "on the board once");
    assert.equal((await post("undo", { token: said.token })).status, 200);
    assert.doesNotMatch(raw(), /Old drawer/);
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer], "its notice back");
  });

  it("keeps a card's loss when the put back's write fails, so its notice stays and the put back can be tried again", async () => {
    const drawer = idOf("Old drawer");
    fs.writeFileSync(file(), raw().replace(`- Old drawer #${drawer}\n`, ""));
    changeBoard(root, "shop", (p) => moveCard(p, "Search", "Done"), { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id), [drawer], "kept by the store");
    const before = raw();
    withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file()) throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      real(from, to);
    }) as typeof fs.renameSync, () => assert.throws(() => new BoardMoves(store).edit("put-back", "shop", { id: drawer }), /EIO/));
    assert.equal(raw(), before, "not written");
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id), [drawer], "its loss still kept");
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer], "its notice still shown");
    await ok("put-back", { id: drawer });
    assert.match(raw(), new RegExp(`- Old drawer #${drawer}\\n`));
    assert.deepEqual(store.boardLosses([]).losses, [], "ended once its card is written back");
  });

  it("writes nothing when a put back's undo cannot keep the card's loss again, so the card never leaves unseen", async () => {
    const drawer = idOf("Old drawer");
    fs.writeFileSync(file(), raw().replace(`- Old drawer #${drawer}\n`, ""));
    const said = await ok("put-back", { id: drawer });
    const back = raw();
    const keep = store.keepBoardLosses.bind(store);
    // Only keeping a loss fails: ending none and reading go on.
    store.keepBoardLosses = (found, back) => {
      if (found.length > 0) throw new Error("ENOSPC: no space left on device");
      keep(found, back);
    };
    try {
      const refused = await answer(await post("undo", { token: said.token }));
      assert.equal(refused.status, 500);
      assert.match(refused.body.error ?? "", /ENOSPC.*so nothing was written/);
    } finally {
      store.keepBoardLosses = keep;
    }
    assert.equal(raw(), back, "the card still on the board");
    await ok("undo", { token: said.token });
    assert.doesNotMatch(raw(), /Old drawer/);
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer], "its notice back");
  });

  it("keeps a held card whose hand-written id is part of its title or goes as the review says: a new card, nothing deleted nor refused", async () => {
    const own = idOf("Pay button");
    fs.writeFileSync(file(), raw().replace(`#${own}`, "#ab12cd"));
    const before = raw();
    const text = before.replace("- Search", "- Find");
    const line = text.split("\n").findIndex((l) => l.includes("#ab12cd")) + 1;
    for (const answer of ["title", "remove"] as const) {
      const choices = [{ line, id: "ab12cd", answer }];
      const review = (await ok("file-review", { base: before, text, choices })) as unknown as FileReview;
      assert.deepEqual(review.changes.filter((c) => c.kind !== "changed").map((c) => [c.kind, c.title]), [["new", "Pay button"]], answer);
    }
    await ok("file", { sha: boardSha(before), text, choices: [{ line, id: "ab12cd", answer: "title" }] });
    assert.ok(ID.test(idOf("Pay button #ab12cd")), "its own id, the hand-written one kept in its title");
    assert.deepEqual(store.pendingNotices("s1").filter((n) => n.gone !== undefined), [], "no session told the card was deleted");
  });

  it("refuses, as its review says it deletes a held card, a save whose card that lost its id is answered new", async () => {
    const before = raw();
    const own = idOf("Pay button");
    const text = before.replace(` #${own}`, "");
    const line = text.split("\n").findIndex((l) => l.startsWith("- Pay button")) + 1;
    const choices = [{ line, id: own, answer: "new" }];
    const review = (await ok("file-review", { base: before, text, choices })) as unknown as FileReview;
    assert.deepEqual(review.changes.filter((c) => c.kind === "deleted"), [{ kind: "deleted", id: own, title: "Pay button", column: "Doing", lock: "s1" }]);
    const refused = await answer(await post("file", { sha: boardSha(before), text, choices }));
    assert.equal(refused.status, 423);
    assert.equal(raw(), before);
  });

  it("saves a reorder of a card's subtasks, and tells the session holding a card whose lock the text takes off", async () => {
    const before = raw();
    const reordered = before.replace("  - [ ] wire\n  - [ ] test\n", "  - [ ] test\n  - [ ] wire\n");
    const review = (await ok("file-review", { base: before, text: reordered, choices: [] })) as unknown as FileReview;
    assert.deepEqual(review.changes, [{ kind: "changed", id: idOf("Pay button"), title: "Pay button", from: "Doing", to: "Doing", edits: [], lock: "s1", lines: true }]);
    await ok("file", { sha: boardSha(before), text: reordered, choices: [] });
    assert.equal(raw(), reordered);
    assert.deepEqual(store.pendingNotices("s1"), [], "nothing a notice says");
    const unlocked = reordered.replace(" [lock] s1", "");
    await ok("file", { sha: boardSha(reordered), text: unlocked, choices: [] });
    const [notice] = store.pendingNotices("s1");
    assert.deepEqual(notice && [notice.card, notice.from, notice.to, notice.yours], ["Pay button", "Doing", "Doing", false], "told the card is no longer its");
  });

  it("keeps again, at the Undo of a save that brought back a card a hand edit took away, that card's loss", async () => {
    const drawer = idOf("Old drawer");
    const line = `- Old drawer #${drawer}\n`;
    fs.writeFileSync(file(), raw().replace(line, ""));
    const before = raw();
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer]);
    const text = before.replace(/(## Todo\n)/, `$1${line}`);
    const review = (await ok("file-review", { base: before, text, choices: [] })) as unknown as FileReview;
    assert.deepEqual(review.changes.map((c) => c.kind), ["back"]);
    const said = await ok("file", { sha: boardSha(before), text, choices: [] });
    assert.deepEqual(ids().lost, [], "back");
    assert.deepEqual(store.boardLosses([]).losses, []);
    await ok("undo", { token: said.token });
    assert.equal(raw(), before);
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer], "its notice back");
  });

  it("refuses to put back a card whose title a card on the board carries, as a restore is", async () => {
    const drawer = idOf("Old drawer");
    fs.writeFileSync(file(), raw().replace(`- Old drawer #${drawer}\n`, "- old drawer\n"));
    const refused = await answer(await post("put-back", { id: drawer }));
    assert.equal(refused.status, 422);
    assert.match(refused.body.error ?? "", /a card titled "old drawer" is in Todo: if it is this card, written again by hand, answer that #[0-9a-f]{6} is deleted/);
  });

  it("answers a card a hand edit took away deleted: its notice ends, the board unwritten, and a second answer is refused", async () => {
    const drawer = idOf("Old drawer");
    fs.writeFileSync(file(), raw().replace(`- Old drawer #${drawer}\n`, ""));
    const before = raw();
    assert.deepEqual(ids().lost.map((l) => l.id), [drawer]);
    assert.deepEqual(await ok("settle", { id: drawer }), { settled: drawer });
    assert.deepEqual(ids().lost, []);
    assert.equal(raw(), before, "the board not written");
    assert.equal((await post("settle", { id: drawer })).status, 409);
    changeBoard(root, "shop", (p) => moveCard(p, "Search", "Done"), { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.deepEqual(ids().lost, [], "never shown again by the next write");
    assert.equal((await post("settle", { id: "zz" })).status, 400);
  });
});
