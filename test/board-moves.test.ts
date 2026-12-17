import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { addCard, BoardChanged, heldBy, lockCard, moveCard, parseBoard } from "../src/board/board.ts";
import { noticeKey, noticeText } from "../src/board/notice.ts";
import { type HistoryEntry, changeBoard, projectBoard } from "../src/board/file.ts";
import type { BoardView, DeskBoard } from "../src/core/protocol.ts";
import { BOARD_EDITS, type BoardEditKind, BoardMoves, BoardWritten, EditWritten } from "../src/server/board-moves.ts";
import type { Store } from "../src/store/store.ts";
import { LockBusy } from "../src/store/fsx.ts";
import { addSession, running, serve, tempHome, testStore, tree, whatWithoutIds, withFsMock, withoutIds } from "./helpers.ts";

const BOARD = ["Pay button", "Search", "Refunds"];

describe("the developer's edits of a board on the desk", () => {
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
    for (const title of BOARD) changeBoard(root, "shop", (p) => addCard(p, { title, column: "Todo" }));
    changeBoard(root, "shop", (p) => moveCard(p, "Pay button", "Doing", {}, { session: "s1", ...running("s1") }));
    secret = store.secret();
    server = await serve(store);
  });
  afterEach(async () => {
    await server.close();
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(server.base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base, "X-Agent-Desk-Secret": secret, ...headers }, body: JSON.stringify(body) });
  const rawBoard = () => fs.readFileSync(path.join(root, "shop", "board.md"), "utf8");
  /** The board's text without the ids its cards carry (every write gives them). */
  const board = () => {
    assert.ok(parseBoard(rawBoard()).cards.every((c) => c.card.id !== undefined), "every card carries an id");
    return withoutIds(rawBoard());
  };
  /** The card titled so on the board as notices name it: by its id. */
  const noticed = (title: string) => {
    const id = parseBoard(rawBoard()).cards.find((c) => c.card.title === title)?.card.id ?? assert.fail(`no card ${title} with an id`);
    return { id, title };
  };
  /** The board's text as a hand left it, before any write gave its cards an id. */
  const handBoard = () => withoutIds(rawBoard());
  /** The history's lines, each `what` without what it says of the ids given. */
  const history = (): HistoryEntry[] => fs.readFileSync(path.join(root, "shop", "history.jsonl"), "utf8").trim().split("\n").map((l) => { const e = JSON.parse(l) as HistoryEntry; return { ...e, what: whatWithoutIds(e.what) }; });
  const shopBoard = async (): Promise<DeskBoard | undefined> => ((await (await fetch(`${server.base}/api/state`)).json()) as { boards: DeskBoard[] }).boards.find((b) => b.project === "shop");

  it("moves it as the developer, tells the session that held it, and shows it at the next state", async () => {
    const res = await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo", before: "Search" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { token: string; board: DeskBoard };
    assert.match(body.token, /^[0-9a-f]{32}$/);
    assert.equal(board(), "# shop\n\n## Doing\n\n## Waiting\n\n## Todo\n- Pay button\n- Search\n- Refunds\n\n## Done\n", "released, before Search");
    assert.deepEqual(history().at(-1)?.by, { desk: true });
    assert.equal(history().at(-1)?.what, 'move "Pay button" to Todo before "Search", released from session s1');
    const notices = store.pendingNotices("s1");
    assert.deepEqual(notices.map((n) => [n.card, n.from, n.to]), [["Pay button", "Doing", "Todo"]]);
    assert.deepEqual(store.pendingNotices("s2"), [], "only the session holding the card");
    assert.deepEqual(store.takeInbox("s1"), [], "never an inbox entry");
    const shown = await shopBoard();
    assert.deepEqual(shown && "columns" in shown && shown.columns.find((c) => c.name === "Todo")?.cards.map((c) => c.title), ["Pay button", "Search", "Refunds"]);
    // A reorder within a column is a change too, told to nobody.
    assert.equal((await post("/api/boards/shop/move", { card: "Refunds", from: "Todo", to: "Todo", before: "Pay button" })).status, 200);
    assert.match(board(), /## Todo\n- Refunds\n- Pay button\n- Search\n/);
    assert.equal((await post("/api/boards/shop/move", { card: "Refunds", from: "Todo", to: "Todo" })).status, 200);
    assert.match(board(), /## Todo\n- Pay button\n- Search\n- Refunds\n/);
    assert.equal(store.pendingNotices("s1").length, 1);
  });

  it("refuses a waits line holding a past date as a refused line (422), not as a defect (400)", async () => {
    const refused = await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Waiting", waits: "the bank since 2020-01-05" });
    assert.equal(refused.status, 422);
    assert.match(((await refused.json()) as { error: string }).error, /^waits: "2020-01-05" is a date already past/);
    assert.doesNotMatch(board(), /## Waiting\n- Pay button/);
  });

  it("asks the reason of a move to Waiting the card does not have, and quotes the developer's", async () => {
    const refused = await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Waiting" });
    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: string }).error, /has no waits line/);
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Waiting", waits: "the owner tries it" })).status, 200);
    assert.match(board(), /## Waiting\n- Pay button \[lock\] s1\n {2}waits: the owner tries it\n/);
    assert.deepEqual(store.pendingNotices("s1").map((n) => [n.to, n.waits]), [["Waiting", "the owner tries it"]]);
  });

  it("refuses without the page's secret or origin, a bad project, an unknown or ambiguous card, a missing root or board, writing nothing", async () => {
    changeBoard(root, "twins", (p) => addCard(p, { title: "Twin", column: "Todo" }));
    fs.appendFileSync(path.join(root, "twins", "board.md"), "- Twin\n");
    const before = tree(root);
    const cases: [string, unknown, Record<string, string>, number][] = [
      ["/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" }, { "X-Agent-Desk-Secret": "0".repeat(64) }, 403],
      ["/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" }, { Origin: "http://evil.example" }, 403],
      ["/api/boards/shop/undo", { token: "0".repeat(32) }, { Origin: "http://evil.example" }, 403],
      ["/api/boards/..%2F..%2Fetc/move", { card: "Pay button", from: "Doing", to: "Todo" }, {}, 400],
      ["/api/boards/.shop/move", { card: "Pay button", from: "Doing", to: "Todo" }, {}, 400],
      // The URL parser takes %2e%2e for "..": /api/move, no route.
      ["/api/boards/%2e%2e/move", { card: "Pay button", from: "Doing", to: "Todo" }, {}, 404],
      ["/api/boards/a%20b/move", { card: "Pay button", from: "Doing", to: "Todo" }, {}, 400],
      ["/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Elsewhere" }, {}, 400],
      ["/api/boards/shop/move", { card: "", from: "Doing", to: "Todo" }, {}, 400],
      ["/api/boards/shop/move", { card: ["Pay button"], from: "Doing", to: "Todo" }, {}, 400],
      ["/api/boards/shop/move", { card: "Pay", from: "Doing", to: "Todo" }, {}, 404],
      ["/api/boards/shop/move", { card: "pay button", from: "Doing", to: "Todo" }, {}, 404],
      ["/api/boards/twins/move", { card: "Twin", from: "Todo", to: "Done" }, {}, 400],
      ["/api/boards/nothing/move", { card: "Pay button", from: "Doing", to: "Todo" }, {}, 404],
      ["/api/boards/shop/undo", { token: "../../x" }, {}, 400],
      ["/api/boards/shop/undo", { token: "0".repeat(32) }, {}, 409],
    ];
    for (const [route, body, headers, status] of cases) assert.equal((await post(route, body, headers)).status, status, `${route} ${JSON.stringify(body)} ${JSON.stringify(headers)}`);
    assert.deepEqual(tree(root), before, "nothing written under the boards root");
    assert.equal(fs.existsSync(path.join(root, "nothing")), false);
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "no notice written");
    // No root at all: refused, and none is made.
    process.env.AGENT_DESK_BOARDS = path.join(fs.realpathSync(tempHome()), "boards");
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).status, 404);
    assert.equal(fs.existsSync(process.env.AGENT_DESK_BOARDS), false, "no root made");
  });

  it("routes each kind of BOARD_EDITS to its own reader and the undo, and answers any other name as no route", async () => {
    const before = tree(root);
    // A body only its own kind refuses so: read as another kind's, each would be refused for another field, or written.
    const own: Record<BoardEditKind, [body: unknown, status: number, error: RegExp]> = {
      move: [{ card: "Search", from: "Todo" }, 400, /^to: expected one of Doing, Waiting, Todo, Done, got undefined$/],
      add: [{}, 400, /^title: expected text, got undefined$/],
      delete: [{ card: "Pay button", from: "Doing" }, 423, /^"Pay button" is locked by session s1, which is still running$/],
      archive: [{ card: "Pay button", from: "Doing" }, 400, /^from: expected one of Done, got "Doing"$/],
      restore: [{ card: "Pay button", from: "Done" }, 400, /^at: expected an integer/],
      rename: [{ card: "Search", from: "Todo", waits: "x", text: "x" }, 400, /^title: expected text, got undefined$/],
      waits: [{ card: "Search", from: "Todo", title: "x", text: "x" }, 400, /^waits: expected text, got undefined$/],
      tick: [{ card: "Search", from: "Todo", subtask: { at: 0, text: "x" }, title: "x", waits: "x", text: "x" }, 400, /^done: expected true or false, got undefined$/],
      "add-subtask": [{ card: "Search", from: "Todo", title: "x", waits: "x" }, 400, /^text: expected text, got undefined$/],
      "change-subtask": [{ card: "Search", from: "Todo", subtask: { at: 0, text: "x" }, title: "x", waits: "x", done: true }, 400, /^text: expected text, got undefined$/],
      "remove-subtask": [{ card: "Search", from: "Todo", subtask: { at: -1, text: "x" }, title: "x", waits: "x", text: "x", done: true }, 400, /^subtask\.at: expected an integer between 0 and \d+, got -1$/],
      file: [{ card: "Search", from: "Todo", text: "## Todo\n- Search\n" }, 400, /^sha: expected/],
      "put-back": [{ card: "Search", from: "Todo", sha: "0".repeat(64), text: "x" }, 400, /^id: expected text, got undefined$/],
    };
    assert.deepEqual(Object.keys(BOARD_EDITS).sort(), Object.keys(own).sort());
    for (const [kind, [body, status, error]] of Object.entries(own)) {
      const res = await post(`/api/boards/shop/${kind}`, body);
      assert.equal(res.status, status, kind);
      assert.match(((await res.json()) as { error: string }).error, error, kind);
    }
    assert.equal((await post("/api/boards/shop/undo", {})).status, 400);
    for (const name of ["Move", "moves", "nothing", "constructor", "toString", "__proto__"]) {
      const res = await post(`/api/boards/shop/${name}`, { card: "Pay button", from: "Doing", to: "Todo" });
      assert.deepEqual([res.status, await res.json()], [404, { error: "not found" }], name);
    }
    assert.deepEqual(tree(root), before, "nothing written under the boards root");
  });

  it("answers 409 when the card is no longer where the page saw it, or the one it goes before is not in the column", async () => {
    const before = board();
    for (const body of [
      { card: "Pay button", from: "Todo", to: "Done" },
      { card: "Search", from: "Todo", to: "Doing", before: "Refunds" },
      { card: "Search", from: "Todo", to: "Todo", before: "Gone" },
    ]) {
      const res = await post("/api/boards/shop/move", body);
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(((await res.json()) as { redraw?: boolean }).redraw, true);
    }
    assert.equal(board(), before);
  });

  it("answers 503 while another writer holds the board, without waiting for it", async () => {
    fs.writeFileSync(path.join(root, ".shop.board.md.lock"), `${process.pid}.abcdef`);
    const before = board();
    const started = Date.now();
    const res = await post("/api/boards/shop/move", { card: "Search", from: "Todo", to: "Done" });
    assert.equal(res.status, 503);
    assert.ok(Date.now() - started < 2000, "the lock's wait is short");
    assert.equal(board(), before);
  });

  it("undoes a move while the board is as it left it, its pending notice with it", async () => {
    const before = board();
    const { token } = (await (await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Done" })).json()) as { token: string };
    assert.equal(store.pendingNotices("s1").length, 1);
    const res = await post("/api/boards/shop/undo", { token });
    assert.equal(res.status, 200);
    assert.equal(board(), before, "the text before the move, its lock included");
    assert.deepEqual(store.pendingNotices("s1"), [], "the notice of a move undone before it was told is gone");
    assert.match(history().at(-1)?.what ?? "", /^undo the desk's move of "Pay button" to Done$/);
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 409, "once");
  });

  it("tells the session going on again when the move it was already told of is undone", async () => {
    const { token } = (await (await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).json()) as { token: string };
    assert.equal(store.takeNotices("s1", undefined, []).length, 1, "told: stop");
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 200);
    assert.deepEqual(store.pendingNotices("s1").map((n) => [n.from, n.to]), [["Todo", "Doing"]]);
  });

  it("gives the card back, locked, to the session it released before that one read it: no notice and no untold card left", async () => {
    for (const away of ["Todo", "Done"] as const) {
      assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: away })).status, 200);
      assert.deepEqual(store.pendingNotices("s1").map((n) => [n.to, n.yours]), [[away, true]], "told: stop, released");
      assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: away, to: "Doing" })).status, 200);
      assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/, `back from ${away}: locked for s1 again`);
      assert.match(history().at(-1)?.what ?? "", /locked again for session s1, which held it before the desk's moves$/);
      assert.deepEqual(store.pendingNotices("s1"), [], "the board is as s1 knew it, so nothing to tell");
      assert.equal(heldBy(projectBoard(root, "shop"), "s1", running().holder), true, "s1 holds a card: no no-card reminder");
    }
  });

  it("keeps a card paused on the desk the session's, so its notice saying so is true", async () => {
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).status, 200);
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Todo", to: "Waiting", waits: "the owner" })).status, 200);
    assert.match(board(), /## Waiting\n- Pay button \[lock\] s1\n {2}waits: the owner\n/);
    const [notice] = store.pendingNotices("s1");
    assert.deepEqual(notice && [notice.from, notice.to, notice.yours], ["Doing", "Waiting", true]);
    assert.match(noticeText(notice ?? assert.fail("no notice")), /it stays yours/);
  });

  it("takes the pending notice of a card it deletes or archives off its title: told so, back with the undo, never another card's of that title", async () => {
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).status, 200);
    const { token } = (await (await post("/api/boards/shop/delete", { card: "Pay button", from: "Todo" })).json()) as { token: string };
    const told = () => store.pendingNotices("s1").map((n) => [n.card, n.from, n.to, n.gone]);
    assert.deepEqual(told(), [["Pay button", "Doing", "Todo", "deleted"]]);
    const deleted = store.pendingNotices("s1")[0] ?? assert.fail("no notice");
    assert.match(noticeText(deleted), /from Doing to Todo, then deleted it\.\nThis means: stop working on it; it is no longer on the board/);
    assert.doesNotMatch(noticeText(deleted), /back in Todo/);
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 200);
    assert.deepEqual(told(), [["Pay button", "Doing", "Todo", undefined]], "the card back, its notice is its again");
    assert.equal(store.boardKeeper("shop", noticed("Pay button")), "s1");
    // Deleted again, then a card of that title added and moved to Doing: nobody's, and s1 is told only of the first.
    assert.equal((await post("/api/boards/shop/delete", { card: "Pay button", from: "Todo" })).status, 200);
    assert.equal((await post("/api/boards/shop/add", { title: "Pay button" })).status, 200);
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Todo", to: "Doing" })).status, 200);
    assert.match(board(), /## Doing\n- Pay button\n/, "not locked for s1");
    assert.deepEqual(told(), [["Pay button", "Doing", "Todo", "deleted"]]);
    assert.deepEqual(store.takeNotices("s1", { project: "shop", card: noticed("Pay button") }, []), [], "its write to the new card is not refused with it");
    // Archived: told so.
    changeBoard(root, "shop", (p) => moveCard(p, "Refunds", "Doing", {}, { session: "s2", ...running("s2") }));
    assert.equal((await post("/api/boards/shop/move", { card: "Refunds", from: "Doing", to: "Done" })).status, 200);
    assert.equal((await post("/api/boards/shop/archive", { card: "Refunds", from: "Done" })).status, 200);
    const archived = store.pendingNotices("s2")[0] ?? assert.fail("no notice");
    assert.deepEqual([archived.card, archived.to, archived.gone], ["Refunds", "Done", "archived"]);
    assert.match(noticeText(archived), /then archived it\.\nThis means: it is finished and archived/);
  });

  it("tells of a move the session its holder's conversation went on as, and shows the card held by it", async () => {
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z", continuedAs: "s2" }));
    const moved = await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Waiting", waits: "the owner" });
    assert.equal(moved.status, 200);
    assert.match(board(), /## Waiting\n- Pay button \[lock\] s1\n/, "the file keeps the id that took it");
    const shown = ((await moved.json()) as { board: { columns: { name: string; cards: { lock?: string }[] }[] } }).board.columns.find((c) => c.name === "Waiting")?.cards[0]?.lock;
    assert.equal(shown, "s2", "as the next state shows it");
    assert.deepEqual(store.pendingNotices("s1"), [], "s1 ended: nothing to tell it");
    const [notice] = store.pendingNotices("s2");
    assert.deepEqual(notice && [notice.from, notice.to, notice.yours], ["Doing", "Waiting", true]);
  });

  it("tells a session its card is no longer its own once another session took it after the desk released it", async () => {
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).status, 200);
    changeBoard(root, "shop", (p) => moveCard(p, "Pay button", "Doing", {}, { session: "s2", ...running("s1", "s2") }));
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Waiting", waits: "the owner" })).status, 200);
    assert.match(board(), /- Pay button \[lock\] s2\n/, "not taken from s2");
    const [s1] = store.pendingNotices("s1");
    assert.deepEqual(s1 && [s1.from, s1.to, s1.yours], ["Doing", "Waiting", false]);
    const text = noticeText(s1 ?? assert.fail("no notice"));
    assert.match(text, /it is no longer yours/);
    assert.doesNotMatch(text, /it stays yours/);
    assert.deepEqual(store.pendingNotices("s2").map((n) => [n.to, n.yours]), [["Waiting", true]]);
    // Back in Todo and to Doing: s2 held it last, so the card is s2's again, never s1's.
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Waiting", to: "Todo" })).status, 200);
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Todo", to: "Doing" })).status, 200);
    assert.match(board(), /## Doing\n- Pay button \[lock\] s2\n/);
    assert.deepEqual(store.pendingNotices("s1").map((n) => [n.to, n.yours]), [["Doing", false]]);
  });

  it("tells the session an undo of a give-back released its card again", async () => {
    assert.equal((await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).status, 200);
    const { token } = (await (await post("/api/boards/shop/move", { card: "Pay button", from: "Todo", to: "Doing" })).json()) as { token: string };
    assert.deepEqual(store.pendingNotices("s1"), []);
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 200);
    assert.match(board(), /- Refunds\n- Pay button\n\n## Done/);
    assert.deepEqual(store.pendingNotices("s1").map((n) => [n.from, n.to, n.yours]), [["Doing", "Todo", true]]);
  });

  it("refuses the undo of one project's move on another project, though its board has the very text the move wrote", async () => {
    changeBoard(root, "twin", (p) => addCard(p, { title: "Search", column: "Todo" }));
    const { token } = (await (await post("/api/boards/shop/move", { card: "Search", from: "Todo", to: "Done" })).json()) as { token: string };
    // Byte for byte what the move wrote: only the project the token was given for tells the two boards apart.
    fs.writeFileSync(path.join(root, "twin", "board.md"), board());
    const before = tree(path.join(root, "twin"));
    assert.equal((await post("/api/boards/twin/undo", { token })).status, 409);
    assert.deepEqual(tree(path.join(root, "twin")), before, "the other project's board and history untouched");
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 200, "and it still undoes its own");
    assert.match(board(), /## Todo\n- Search\n- Refunds\n/);
  });

  it("refuses an undo once the board changed after the move, leaving the change", async () => {
    const { token } = (await (await post("/api/boards/shop/move", { card: "Search", from: "Todo", to: "Done" })).json()) as { token: string };
    changeBoard(root, "shop", (p) => lockCard(p, "Refunds", "s2"));
    const after = board();
    const res = await post("/api/boards/shop/undo", { token });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error: string }).error, "the board changed since that edit, so its undo would take the later change away: put the board back by hand");
    assert.equal(board(), after);
    assert.equal((await post("/api/boards/shop/undo", { token })).status, 409, "and it stays refused");
  });

  it("says the session was not told when the record of the one holding the card cannot be read, the move standing", () => {
    fs.writeFileSync(store.paths.session("s1"), "{ not json");
    assert.throws(() => new BoardMoves(store).edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }), (e: unknown) => e instanceof EditWritten && /the session holding "Pay button" was not told of the move \(.+\); tell it in its terminal$/.test(String(e)));
    assert.match(board(), /## Todo\n- Search\n- Refunds\n- Pay button\n/);
  });

  it("says on the page which sessions a move was not told to, as their notice waits for its join, the move standing with its undo", () => {
    const moves = new BoardMoves(store);
    moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" });
    const card = noticed("Pay button");
    const file = store.paths.notice("s1", noticeKey("shop", card));
    fs.renameSync(file, path.join(path.dirname(file), `.${path.basename(file)}.${2 ** 30}.${Date.now()}.c0ffee00.taken`)); // an older desk's taker died
    fs.writeFileSync(file, JSON.stringify({ sessionId: "s1", project: "shop", card: "Pay button", id: card.id, from: "Todo", to: "Done", yours: false, at: new Date().toISOString() }));
    let written: EditWritten | undefined;
    // The join of the two is decided, but its rename fails at every run of this edit.
    withFsMock("renameSync", (real) => (a, b) => (String(a).endsWith(".joined") ? (() => { throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); })() : real(a, b)), () =>
      assert.throws(() => moves.edit("move", "shop", { card: "Pay button", from: "Todo", to: "Waiting", waits: "the designer" }), (e: unknown) => {
        written = e instanceof EditWritten ? e : undefined;
        return /but what follows the write failed: session\(s\) s1 not told of the desk's move of "Pay button" from Todo to Waiting, .* tell them in their terminals$/.test(String(e));
      }));
    assert.match(board(), /## Waiting\n- Pay button\n {2}waits: the designer\n/, "the move stands");
    assert.match(written?.edited.token ?? "", /^[0-9a-f]{32}$/, "with its undo");
  });

  it("forgets a keeper it could not read once the board, changed meanwhile, is written again: what the page says is what was written", () => {
    const moves = new BoardMoves(store);
    moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }); // released from s1: back to Doing gives it back
    const boardFile = path.join(root, "shop", "board.md");
    let busy = true;
    withFsMock("openSync", (real) => ((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (busy && flags === "wx" && String(p).endsWith(".notices.lock")) {
        busy = false;
        // The keeper's first read finds the lock taken, and board.md is saved by hand meanwhile: the write runs again.
        const copy = `${boardFile}.hand`;
        fs.writeFileSync(copy, fs.readFileSync(boardFile));
        fs.renameSync(copy, boardFile);
        throw new LockBusy(`${String(p)}: still locked after 5000 ms`);
      }
      return real(p, flags ?? "r", mode);
    }) as typeof fs.openSync, () => moves.edit("move", "shop", { card: "Pay button", from: "Todo", to: "Doing" }));
    assert.equal(busy, false);
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/, "given back to s1 at the second run");
  });

  it("says the card went back to no session when its notices' lock stays taken as the keeper is read, the move standing", () => {
    const moves = new BoardMoves(store);
    moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }); // released from s1: back to Doing gives it back
    let busy = true;
    withFsMock("openSync", (real) => ((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (busy && flags === "wx" && String(p).endsWith(".notices.lock")) {
        busy = false; // the keeper's read only: the move's notice is then written
        throw new LockBusy(`${String(p)}: still locked after 5000 ms`);
      }
      return real(p, flags ?? "r", mode);
    }) as typeof fs.openSync, () =>
      assert.throws(() => moves.edit("move", "shop", { card: "Pay button", from: "Todo", to: "Doing" }), (e: unknown) => e instanceof EditWritten && /but what follows the write failed: the desk's move gave "Pay button" back to no session, as its board notices could not be read \(.*still locked after 5000 ms\); a session the desk released it from earlier must lock it again from its terminal$/.test(String(e))));
    assert.match(board(), /## Doing\n- Pay button\n/, "moved, locked by nobody");
  });

  it("says the board was written but the session not told when its notice cannot be written, keeping the history and the undo", async () => {
    const notices = store.paths.sessionNotices("s1");
    fs.mkdirSync(notices, { recursive: true });
    fs.chmodSync(notices, 0o500);
    const moves = new BoardMoves(store);
    let written: EditWritten | undefined;
    assert.throws(() => moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }), (e: unknown) => {
      written = e instanceof EditWritten ? e : undefined;
      return /^EditWritten: board\.md was written \(move "Pay button" to Todo, released from session s1\), but what follows the write failed: the session holding "Pay button" was not told of the move \(.+\); tell it in its terminal$/.test(String(e));
    });
    assert.match(board(), /## Todo\n- Search\n- Refunds\n- Pay button\n/);
    assert.equal(history().at(-1)?.what, 'move "Pay button" to Todo, released from session s1', "its history line written all the same");
    assert.equal(fs.readFileSync(path.join(root, "shop", "board.last"), "utf8"), rawBoard());
    // The move stands, and is undone as any other: its undo was registered before the session was told.
    assert.deepEqual(written?.edited.board.columns.find((c) => c.name === "Todo")?.cards.map((c) => c.title), ["Search", "Refunds", "Pay button"]);
    fs.chmodSync(notices, 0o700);
    moves.undo("shop", { token: written?.edited.token });
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/);
    // Through the server: a 500 that carries the undo, and the failure in the log.
    fs.chmodSync(notices, 0o500);
    const res = await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" });
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: string; token: string; board: DeskBoard };
    assert.match(body.error, /^board\.md was written .+ was not told of the move/);
    fs.chmodSync(notices, 0o700);
    assert.equal((await post("/api/boards/shop/undo", { token: body.token })).status, 200);
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/);
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/shop\/move.*board\.md was written/);
  });

  it("says an undo written whose session was not told is done, with the board as undone, its token spent", async () => {
    const notices = store.paths.sessionNotices("s1");
    const moves = new BoardMoves(store);
    const { token } = moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }); // released from s1, told so
    fs.chmodSync(notices, 0o500);
    let written: BoardWritten | undefined;
    try {
      assert.throws(() => moves.undo("shop", { token }), (e: unknown) => {
        written = e instanceof BoardWritten ? e : undefined;
        return !(e instanceof EditWritten) && /^BoardWritten: board\.md was written \(undo the desk's move of "Pay button" to Todo\), but what follows the write failed: the session holding "Pay button" was not told of the move \(.+\); tell it in its terminal$/.test(String(e));
      });
    } finally {
      fs.chmodSync(notices, 0o700);
    }
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/, "the undo stands");
    assert.deepEqual([written?.edited.board.columns.find((c) => c.name === "Doing")?.cards.map((c) => c.title), "token" in (written?.edited ?? {})], [["Pay button"], false]);
    assert.throws(() => moves.undo("shop", { token }), BoardChanged, "undone once");
    // Through the server: a 500 with the board as undone and no token, and the failure in the log.
    const moved = (await (await post("/api/boards/shop/move", { card: "Pay button", from: "Doing", to: "Todo" })).json()) as { token: string };
    fs.chmodSync(notices, 0o500);
    let res: Response;
    try {
      res = await post("/api/boards/shop/undo", { token: moved.token });
    } finally {
      fs.chmodSync(notices, 0o700);
    }
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: string; token?: string; board: BoardView };
    assert.match(body.error, /^board\.md was written \(undo the desk's move of "Pay button" to Todo\), but what follows the write failed: .+ was not told of the move/);
    assert.deepEqual([body.token, body.board.columns.find((c) => c.name === "Doing")?.cards.map((c) => c.title)], [undefined, ["Pay button"]]);
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n/);
    assert.equal((await post("/api/boards/shop/undo", { token: moved.token })).status, 409, "its token spent");
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/shop\/undo.*board\.md was written/);
  });

  it("says an undo of an archive written is done when the notices cannot follow the card back, with the archive's count", async () => {
    assert.equal((await post("/api/boards/shop/move", { card: "Refunds", from: "Todo", to: "Done" })).status, 200);
    const before = board();
    const moves = new BoardMoves(store);
    const notices = store.paths.noticesDir;
    fs.mkdirSync(notices, { recursive: true });
    // The notices cannot be listed: those told of the card are not given it back, after both files are written.
    const unlisted = async <T>(run: () => T | Promise<T>): Promise<T> => {
      fs.chmodSync(notices, 0o000);
      try {
        return await run();
      } finally {
        fs.chmodSync(notices, 0o700);
      }
    };
    const { token } = moves.edit("archive", "shop", { card: "Refunds", from: "Done" });
    let written: BoardWritten | undefined;
    await unlisted(() =>
      assert.throws(() => moves.undo("shop", { token }), (e: unknown) => {
        written = e instanceof BoardWritten ? e : undefined;
        return !(e instanceof EditWritten) && /^BoardWritten: board\.md and archive\.md were written \(undo the desk's archive of "Refunds" from Done\), but what follows the write failed: the sessions told of "Refunds" may still be told it was archived \(.+\); tell them in their terminals$/.test(String(e));
      }),
    );
    assert.deepEqual([board(), archived()], [before, ""], "both files undone");
    assert.deepEqual([written?.edited.archived, "token" in (written?.edited ?? {})], [0, false]);
    // Through the server: a 500 with the board and the archive's count, and the failure in the log.
    const again = (await (await post("/api/boards/shop/archive", { card: "Refunds", from: "Done" })).json()) as { token: string };
    const res = await unlisted(() => post("/api/boards/shop/undo", { token: again.token }));
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: string; token?: string; board: BoardView; archived?: number };
    assert.deepEqual([body.token, body.archived, body.board.columns.find((c) => c.name === "Done")?.cards.map((c) => c.title)], [undefined, 0, ["Refunds"]]);
    assert.deepEqual([board(), archived()], [before, ""]);
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/shop\/undo.*the sessions told of "Refunds" may still be told it was archived/);
  });

  it("tells the session even when the board's history line cannot be written", () => {
    fs.chmodSync(path.join(root, "shop", "history.jsonl"), 0o400);
    const moves = new BoardMoves(store);
    assert.throws(() => moves.edit("move", "shop", { card: "Pay button", from: "Doing", to: "Todo" }), (e: unknown) => e instanceof EditWritten && /board\.md was written, but its line in history\.jsonl could not be/.test(e.message) && /^[0-9a-f]{32}$/.test(e.edited.token));
    assert.deepEqual(store.pendingNotices("s1").map((n) => [n.from, n.to]), [["Doing", "Todo"]]);
  });

  it("forgets an undo after its time", () => {
    let now = 1_000;
    const moves = new BoardMoves(store, { undoMs: 30_000, now: () => now });
    const { token } = moves.edit("move", "shop", { card: "Search", from: "Todo", to: "Done" });
    now += 30_000;
    assert.throws(() => moves.undo("shop", { token }), (e: unknown) => e instanceof BoardChanged && e.message === "that edit of the board can no longer be undone (an undo lasts 30 s, once): put the board back by hand");
    assert.match(board(), /## Done\n- Search\n/);
    assert.throws(() => moves.undo("shop", { token: "x" }), /^InputError: token: expected the 32 hex characters an edit of the board answered with$/);
  });

  it("adds a card at the end of To do as the developer, telling nobody, and its undo takes it away", async () => {
    const before = board();
    const res = await post("/api/boards/shop/add", { title: "  Gift cards  " });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { token: string; board: DeskBoard };
    assert.match(body.token, /^[0-9a-f]{32}$/);
    assert.equal(board(), "# shop\n\n## Doing\n- Pay button [lock] s1\n\n## Waiting\n\n## Todo\n- Search\n- Refunds\n- Gift cards\n\n## Done\n", "trimmed, last in Todo");
    assert.deepEqual("columns" in body.board && body.board.columns.find((c) => c.name === "Todo")?.cards.map((c) => c.title), ["Search", "Refunds", "Gift cards"]);
    assert.deepEqual([history().at(-1)?.by, history().at(-1)?.what], [{ desk: true }, 'add "Gift cards" to Todo']);
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "nobody is told");
    assert.equal((await post("/api/boards/shop/undo", { token: body.token })).status, 200);
    assert.equal(board(), before);
    assert.deepEqual([history().at(-1)?.by, history().at(-1)?.what], [{ desk: true }, 'undo the desk\'s add of "Gift cards" to Todo']);
    assert.equal((await post("/api/boards/shop/undo", { token: body.token })).status, 409, "once");
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "nor of its undo");
  });

  it("refuses to add a title a card has (422, taken), one that is no card's title (422) and a body that does not read (400), and to a project without a board, writing nothing", async () => {
    const before = tree(root);
    // `taken`: what the answer carries beside its reason, true only when a card of the board has the title.
    const cases: [string, unknown, number, RegExp, taken?: true][] = [
      ["shop", { title: "search" }, 422, /^a card titled "Search" is already in Todo; a title names one card$/, true],
      ["shop", { title: " Pay button " }, 422, /^a card titled "Pay button" is already in Doing; a title names one card$/, true],
      ["shop", { title: "   " }, 422, /^title: must not be empty$/],
      ["shop", { title: "x".repeat(301) }, 422, /^title: longer than 300 characters/],
      ["shop", { title: "x".repeat(5000) }, 422, /^title: longer than 300 characters/],
      ["shop", { title: "Gift\ncards" }, 422, /^title: one line of visible text, but character 5 is U\+000A, a line break, tab, control, bidi or invisible character, or a blank other than a space; write it without that character$/],
      ["shop", { title: "Gift\tcards" }, 422, /^title: one line/],
      ["shop", { title: "Gift\u2028cards" }, 422, /^title: one line/],
      ["shop", { title: "Gift cards [lock] s2" }, 422, /^title: ends in "\[lock\]"/],
      ["shop", { title: "[ ] Gift cards" }, 422, /^title: begins like a subtask/],
      ["shop", { title: "- - -" }, 422, /^title: only dashes/],
      ["shop", { title: "Gift cards (070e3c2)" }, 422, /^title: "070e3c2" reads as a commit hash\. A card says how it stands now and git keeps the hashes: write what that commit did\. Nothing was written\.$/],
      ["shop", { title: "Gift cards since 2020-01-05" }, 422, /^title: "2020-01-05" is a date already past\. A card says how it stands now, not when things happened: leave the date out \(a deadline still to come is kept\)\. Nothing was written\.$/],
      ["shop", { title: ["Gift cards"] }, 400, /^title: expected text, got/],
      ["shop", {}, 400, /^title: expected text, got undefined$/],
      ["shop", "Gift cards", 400, /^body: expected an object/],
      ["nothing", { title: "Gift cards" }, 404, /nothing/],
      ["..%2F..%2Fetc", { title: "Gift cards" }, 400, /^project: expected a board's project name/],
    ];
    for (const [project, body, status, error, taken] of cases) {
      const res = await post(`/api/boards/${project}/add`, body);
      const said = `${project} ${JSON.stringify(body).slice(0, 80)}`;
      assert.equal(res.status, status, said);
      const answer = (await res.json()) as { error: string; taken?: boolean };
      assert.match(answer.error, error, said);
      assert.equal(answer.taken, taken, said);
    }
    assert.equal((await post("/api/boards/shop/add", { title: "Gift cards" }, { "X-Agent-Desk-Secret": "0".repeat(64) })).status, 403);
    assert.equal((await post("/api/boards/shop/add", { title: "Gift cards" }, { Origin: "http://evil.example" })).status, 403);
    assert.deepEqual(tree(root), before, "nothing written under the boards root");
    assert.equal(fs.existsSync(path.join(root, "nothing")), false, "no board made");
    // No root at all: refused, and none is made.
    process.env.AGENT_DESK_BOARDS = path.join(fs.realpathSync(tempHome()), "boards");
    assert.equal((await post("/api/boards/shop/add", { title: "Gift cards" })).status, 404);
    assert.equal(fs.existsSync(process.env.AGENT_DESK_BOARDS), false, "no root made");
  });

  it("deletes a card no running session holds, with all its lines, telling nobody, and its undo puts the text back byte for byte", async () => {
    const file = path.join(root, "shop", "board.md");
    // Refunds is held by a session that ended; its notes, subtasks and the blank line after it are its own.
    store.updateSession("s2", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z" }));
    fs.writeFileSync(file, "# shop\r\n\r\n## Doing\r\n- Pay button [lock] s1\r\n\r\n## Todo\r\n- Search\r\n- Refunds [lock] s2\r\n  - [x] Policy\r\n  - [ ] Stripe call\r\n\tkept as written  \r\n  [[docs/refunds.md]]\r\n\r\n- Gift cards\r\n\r\n## Done\r\n- Old cart");
    const before = handBoard();
    const res = await post("/api/boards/shop/delete", { card: "Refunds", from: "Todo" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { token: string; board: DeskBoard };
    assert.equal(board(), "# shop\r\n\r\n## Doing\r\n- Pay button [lock] s1\r\n\r\n## Todo\r\n- Search\r\n- Gift cards\r\n\r\n## Done\r\n- Old cart", "its lines gone with the blank line that parted it from the next, the rest as written");
    assert.deepEqual("columns" in body.board && body.board.columns.map((c) => c.cards.map((k) => k.title)), [["Pay button"], [], ["Search", "Gift cards"], ["Old cart"]]);
    assert.deepEqual([history().at(-1)?.by, history().at(-1)?.what], [{ desk: true }, 'delete "Refunds" from Todo']);
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "nobody is told");
    assert.equal((await post("/api/boards/shop/undo", { token: body.token })).status, 200);
    assert.equal(board(), before, "byte for byte: its lock, notes, line endings and the missing final newline");
    assert.equal(history().at(-1)?.what, 'undo the desk\'s delete of "Refunds" from Todo');
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "nor of its undo");
    // In any column: Done, and Doing once nobody running holds it.
    assert.equal((await post("/api/boards/shop/delete", { card: "Old cart", from: "Done" })).status, 200);
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z" }));
    assert.equal((await post("/api/boards/shop/delete", { card: "Pay button", from: "Doing" })).status, 200);
    assert.doesNotMatch(board(), /Old cart|Pay button/);
  });

  it("refuses to delete a card a running session holds, an unknown one, twins, one not where the page saw it, and a locked one while the sessions cannot be read, writing nothing", async () => {
    changeBoard(root, "twins", (p) => addCard(p, { title: "Twin", column: "Todo" }));
    fs.appendFileSync(path.join(root, "twins", "board.md"), "- Twin\n");
    const before = tree(root);
    const cases: [string, unknown, Record<string, string>, number, RegExp][] = [
      ["shop", { card: "Pay button", from: "Doing" }, {}, 423, /^"Pay button" is locked by session s1, which is still running$/],
      ["shop", { card: "Gone", from: "Todo" }, {}, 404, /^no card titled "Gone" on the board$/],
      ["shop", { card: "search", from: "Todo" }, {}, 404, /^no card titled "search" on the board$/],
      ["shop", { card: "Sea", from: "Todo" }, {}, 404, /^no card titled "Sea" on the board$/],
      ["twins", { card: "Twin", from: "Todo" }, {}, 400, /^2 cards are titled "Twin"; rename one in the file$/],
      ["shop", { card: "Search", from: "Done" }, {}, 409, /^"Search" is in Todo now, not Done: the board changed; look at it again$/],
      ["shop", { card: "Search" }, {}, 400, /^from: expected one of/],
      ["shop", { card: "", from: "Todo" }, {}, 400, /^card: must not be empty$/],
      ["shop", { from: "Todo" }, {}, 400, /^card: expected text, got undefined$/],
      ["nothing", { card: "Search", from: "Todo" }, {}, 404, /nothing/],
      ["shop", { card: "Search", from: "Todo" }, { "X-Agent-Desk-Secret": "0".repeat(64) }, 403, /./],
      ["shop", { card: "Search", from: "Todo" }, { Origin: "http://evil.example" }, 403, /./],
    ];
    for (const [project, body, headers, status, error] of cases) {
      const res = await post(`/api/boards/${project}/delete`, body, headers);
      assert.equal(res.status, status, `${project} ${JSON.stringify(body)} ${JSON.stringify(headers)}`);
      assert.match(((await res.json()) as { error: string }).error, error);
    }
    // The session its holder's conversation went on as holds it, while it runs.
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z", continuedAs: "s2" }));
    const held = await post("/api/boards/shop/delete", { card: "Pay button", from: "Doing" });
    assert.deepEqual([held.status, ((await held.json()) as { error: string }).error], [423, '"Pay button" is locked by session s2 (taken as s1), which is still running']);
    // A record that cannot be read may be the holder's: a card that carries a lock is not deleted, a 500 with no undo, kept in the desk's errors.
    fs.writeFileSync(store.paths.session("s2"), "{ not json");
    assert.throws(() => new BoardMoves(store).edit("delete", "shop", { card: "Pay button", from: "Doing" }), /^Error: the sessions could not be read to check that none still running holds "Pay button", so it was not deleted \(.+\); see the desk's errors, then delete it again$/);
    const unread = await post("/api/boards/shop/delete", { card: "Pay button", from: "Doing" });
    const answer = (await unread.json()) as { error: string; token?: string };
    assert.deepEqual([unread.status, answer.token], [500, undefined]);
    assert.match(answer.error, /^the sessions could not be read to check that none still running holds "Pay button"/);
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/shop\/delete.*the sessions could not be read/);
    assert.deepEqual(tree(root), before, "nothing written under the boards root");
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "no notice written");
    // A card without a lock is nobody's, whatever the records say: deleted without reading them.
    assert.equal((await post("/api/boards/shop/delete", { card: "Search", from: "Todo" })).status, 200);
    assert.match(board(), /## Doing\n- Pay button \[lock\] s1\n\n## Waiting\n\n## Todo\n- Refunds\n/);
  });

  const archived = () => fs.readFileSync(path.join(root, "shop", "archive.md"), "utf8");
  /** The sha256 the archive's list gives a card of these lines. */
  const lines = (...text: string[]) => createHash("sha256").update(text.join("\n")).digest("hex");
  const listed = async (project = "shop") => {
    const res = await fetch(`${server.base}/api/boards/${project}/archive`);
    return [res.status, await res.json()] as const;
  };

  it("archives a Done card to archive.md, telling nobody, lists it, restores it to the end of Done, and each undo puts both files back byte for byte", async () => {
    const file = path.join(root, "shop", "board.md");
    fs.writeFileSync(file, "# shop\r\n\r\n## Doing\r\n- Pay button [lock] s1\r\n\r\n## Todo\r\n- Search\r\n\r\n## Done\r\n- Old cart [lock] s2\r\n  - [x] Drawer\r\n\tkept as written  \r\n- Prices");
    store.updateSession("s2", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z" }));
    const before = handBoard();
    assert.deepEqual(await listed(), [200, { project: "shop", cards: [] }], "no archive.md: none listed");
    const res = await post("/api/boards/shop/archive", { card: "Old cart", from: "Done" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { token: string; board: DeskBoard; archived: number };
    assert.equal(board(), "# shop\r\n\r\n## Doing\r\n- Pay button [lock] s1\r\n\r\n## Todo\r\n- Search\r\n\r\n## Done\r\n- Prices");
    const id = parseBoard(archived()).cards[0]?.card.id;
    assert.ok(id !== undefined, "the card was given an id");
    assert.equal(withoutIds(archived()), "## Done\r\n- Old cart [lock] s2\r\n  - [x] Drawer\r\n\tkept as written  \r\n", "its lines as written, the lock of a session that ended included");
    assert.deepEqual(["columns" in body.board && body.board.columns.at(-1)?.cards.map((c) => c.title), body.archived], [["Prices"], 1]);
    assert.deepEqual([history().at(-1)?.by, history().at(-1)?.what], [{ desk: true }, 'archive "Old cart" from Done']);
    assert.deepEqual(await listed(), [200, { project: "shop", cards: [{ title: "Old cart", id, subtasks: [{ text: "Drawer", done: true }], links: [], notes: ["kept as written"], at: 0, sha: lines(`- Old cart #${id} [lock] s2`, "  - [x] Drawer", "\tkept as written  ") }] }], "listed without its lock: nobody holds an archived card; its sha256 of its lines as written");
    const shown = await shopBoard();
    assert.equal(shown !== undefined && "archived" in shown && shown.archived, 1, "the next state counts it");
    const undone = await post("/api/boards/shop/undo", { token: body.token });
    assert.deepEqual([undone.status, ((await undone.json()) as { archived: number }).archived], [200, 0]);
    assert.deepEqual([board(), archived()], [before, ""], "board.md byte for byte, archive.md as empty as it was");
    assert.equal(history().at(-1)?.what, 'undo the desk\'s archive of "Old cart" from Done');

    assert.equal((await post("/api/boards/shop/archive", { card: "Old cart", from: "Done" })).status, 200);
    const [boardArchived, archiveHeld] = [board(), archived()];
    const back = await post("/api/boards/shop/restore", { card: "Old cart", at: 0, sha: lines(`- Old cart #${id} [lock] s2`, "  - [x] Drawer", "\tkept as written  ") });
    assert.equal(back.status, 200);
    const restored = (await back.json()) as { token: string; board: DeskBoard; archived: number };
    assert.equal(board(), "# shop\r\n\r\n## Doing\r\n- Pay button [lock] s1\r\n\r\n## Todo\r\n- Search\r\n\r\n## Done\r\n- Prices\r\n- Old cart [lock] s2\r\n  - [x] Drawer\r\n\tkept as written  ", "at the end of Done, its lines as written, the board still without a final newline");
    assert.deepEqual([withoutIds(archived()), restored.archived, history().at(-1)?.what], ["## Done\r\n", 0, 'restore "Old cart" to Done']);
    assert.equal((await post("/api/boards/shop/undo", { token: restored.token })).status, 200);
    assert.deepEqual([board(), archived()], [boardArchived, archiveHeld], "the restore's undo puts it back in the archive");
    assert.equal(history().at(-1)?.what, 'undo the desk\'s restore of "Old cart" to Done');
    assert.equal(fs.existsSync(store.paths.noticesDir), false, "nobody is told of any of it");
  });

  it("refuses to archive or restore what is not as the page saw it, a card a running session holds or a title the board has, and an archive that does not read, writing nothing", async () => {
    fs.writeFileSync(path.join(root, "shop", "board.md"), "# shop\n\n## Doing\n\n## Todo\n- Search\n\n## Done\n- Shipped [lock] s1\n- Prices\n");
    fs.writeFileSync(path.join(root, "shop", "archive.md"), "## Done\n- search\n- Old cart\n");
    const before = tree(root);
    const cases: [string, string, unknown, Record<string, string>, number, RegExp][] = [
      ["shop", "archive", { card: "Shipped", from: "Done" }, {}, 423, /^"Shipped" is locked by session s1, which is still running$/],
      ["shop", "archive", { card: "Search", from: "Done" }, {}, 409, /^"Search" is in Todo now, not Done: the board changed; look at it again$/],
      ["shop", "archive", { card: "Gone", from: "Done" }, {}, 404, /^no card titled "Gone" on the board$/],
      ["shop", "archive", { card: "Search", from: "Todo" }, {}, 400, /^from: expected one of Done, got "Todo"$/],
      ["nothing", "archive", { card: "Prices", from: "Done" }, {}, 404, /nothing/],
      ["shop", "archive", { card: "Prices", from: "Done" }, { "X-Agent-Desk-Secret": "0".repeat(64) }, 403, /./],
      ["shop", "restore", { card: "search", at: 0, sha: lines("- search") }, {}, 422, /^a card titled "Search" is already in Todo; a title names one card$/],
      ["shop", "restore", { card: "Old cart", at: 0, sha: lines("- Old cart") }, {}, 409, /^"Old cart" is no longer card 1 of the archive \("search" is\): the archive changed; look at it again$/],
      ["shop", "restore", { card: "Old cart", at: 2, sha: lines("- Old cart") }, {}, 409, /^"Old cart" is no longer card 3 of the archive: the archive changed; look at it again$/],
      ["shop", "restore", { card: "Old cart", at: -1 }, {}, 400, /^at: expected an integer between 0 and/],
      ["shop", "restore", { card: "Old cart", at: "1" }, {}, 400, /^at: expected an integer/],
      ["shop", "restore", { card: "Old cart", at: 1 }, {}, 400, /^sha: expected a sha256, 64 lowercase hex characters, got undefined$/],
      ["shop", "restore", { card: "Old cart", at: 1, sha: lines("- Old cart").toUpperCase() }, {}, 400, /^sha: expected a sha256, 64 lowercase hex characters, got "[0-9A-F]+…"$/],
      ["shop", "restore", { card: "Old cart", at: 1, sha: lines("- Old cart") }, { Origin: "http://evil.example" }, 403, /./],
    ];
    for (const [project, kind, body, headers, status, error] of cases) {
      const res = await post(`/api/boards/${project}/${kind}`, body, headers);
      const answer = (await res.json()) as { error: string; taken?: boolean };
      assert.equal(res.status, status, `${project} ${kind} ${JSON.stringify(body)} ${JSON.stringify(headers)}`);
      assert.match(answer.error, error);
      if (status === 422) assert.equal(answer.taken, true, "taken, as an add's");
    }
    assert.deepEqual(await listed("nothing"), [404, { error: "there is no board of nothing, and so no archive of it" }]);
    assert.equal((await listed("a%20b"))[0], 400);
    assert.equal((await listed("..%2Fshop"))[0], 400);
    assert.deepEqual(tree(root), before, "nothing written under the boards root");
    assert.equal(fs.existsSync(store.paths.noticesDir), false);
    fs.writeFileSync(path.join(root, "shop", "archive.md"), "- A card before any column\n");
    const kept = handBoard();
    const [status, answer] = await listed();
    assert.deepEqual([status, (answer as { error: string }).error.startsWith("archive.md line 1: ")], [400, true], JSON.stringify(answer));
    assert.equal((await post("/api/boards/shop/archive", { card: "Prices", from: "Done" })).status, 400, "nor archived into it");
    assert.deepEqual([fs.readFileSync(path.join(root, "shop", "board.md"), "utf8"), fs.readFileSync(path.join(root, "shop", "archive.md"), "utf8")], [kept, "- A card before any column\n"]);
  });

  it("restores the card the list gave among twins of its title, and refuses it once another took its place, as an archive listed on two devices", async () => {
    fs.writeFileSync(path.join(root, "shop", "archive.md"), "## Done\n- Z\n- Release notes\n  - [x] v1\n- Release notes\n  - [ ] v2\n");
    const [, { cards }] = (await listed()) as [number, { cards: { title: string; at: number; sha: string }[] }];
    const [z, first, second] = cards;
    assert.deepEqual(cards.map((c) => [c.title, c.at, c.sha]), [["Z", 0, lines("- Z")], ["Release notes", 1, lines("- Release notes", "  - [x] v1")], ["Release notes", 2, lines("- Release notes", "  - [ ] v2")]]);
    assert.equal((await post("/api/boards/shop/restore", { card: z?.title, at: z?.at, sha: z?.sha })).status, 200, "one device restores Z");
    const before = tree(root);
    const late = await post("/api/boards/shop/restore", { card: first?.title, at: first?.at, sha: first?.sha });
    assert.deepEqual([late.status, await late.json()], [409, { error: '"Release notes" is no longer card 2 of the archive (another card of that title is): the archive changed; look at it again', redraw: true }], "the other, at the place it saw, would take the second twin");
    assert.deepEqual(tree(root), before, "nothing written");
    const [, again] = (await listed()) as [number, { cards: { at: number; sha: string }[] }];
    assert.deepEqual(again.cards.map((c) => [c.at, c.sha]), [[0, first?.sha], [1, second?.sha]]);
    assert.equal((await post("/api/boards/shop/restore", { card: "Release notes", at: 0, sha: first?.sha })).status, 200, "listed again, the one it saw");
    assert.equal(archived(), "## Done\n- Release notes\n  - [ ] v2\n");
  });

  it("refuses the undo of an archive once archive.md changed after it, leaving both files as found", async () => {
    changeBoard(root, "shop", (p) => addCard(p, { title: "Shipped", column: "Done" }));
    const done = (await (await post("/api/boards/shop/archive", { card: "Shipped", from: "Done" })).json()) as { token: string };
    fs.appendFileSync(path.join(root, "shop", "archive.md"), "- By hand\n");
    const [b, a] = [board(), archived()];
    const res = await post("/api/boards/shop/undo", { token: done.token });
    assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [409, "the archive changed since that edit, so its undo would take the later change away: put the card back by hand"]);
    assert.deepEqual([board(), archived()], [b, a]);
  });

  it("refuses the undo of an add or a delete once the board changed after it", async () => {
    const added = (await (await post("/api/boards/shop/add", { title: "Gift cards" })).json()) as { token: string };
    const deleted = (await (await post("/api/boards/shop/delete", { card: "Search", from: "Todo" })).json()) as { token: string };
    const after = board();
    const first = await post("/api/boards/shop/undo", { token: added.token });
    assert.deepEqual([first.status, ((await first.json()) as { error: string }).error], [409, "the board changed since that edit, so its undo would take the later change away: put the board back by hand"]);
    assert.equal(board(), after, "the delete after it stands");
    assert.equal((await post("/api/boards/shop/undo", { token: deleted.token })).status, 200);
    assert.match(board(), /## Todo\n- Search\n- Refunds\n- Gift cards\n/);
  });
});
