import assert from "node:assert/strict";
import childProcess from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { addCard, addSubtask, archiveSeen, lockCard, moveCard, tickSubtask } from "../src/board/board.ts";
import { BOARD_OUTSIDE_KEPT, type BoardOperation, BOARDS_ROOT_MARK, changeBoard } from "../src/board/file.ts";
import type { DeskBoard, DeskState } from "../src/core/model.ts";
import { deskState } from "../src/server/server.ts";
import type { Store } from "../src/store/store.ts";
import { QUIET_MACHINE, running, serve, tempHome, testStore, tree, withFsMock, withoutIds } from "./helpers.ts";

/** The state with no process run while it is computed: the desk runs no git (nor anything else) for a board. */
function stateRunningNothing(store: Store): DeskState {
  const ran: string[] = [];
  const spies = (["spawnSync", "execFileSync", "spawn", "execFile", "exec", "execSync"] as const).map((name) =>
    mock.method(childProcess, name, ((...args: unknown[]) => {
      ran.push(`${name} ${String(args[0])}`);
      throw new Error(`ran ${String(args[0])}`);
    }) as never),
  );
  syncBuiltinESMExports();
  try {
    return deskState(store, new Date(), QUIET_MACHINE);
  } finally {
    for (const spy of spies) spy.mock.restore();
    syncBuiltinESMExports();
    assert.deepEqual(ran, [], "no process run for the state");
  }
}

const boardOf = (state: DeskState, project = "shop"): DeskBoard | undefined => state.boards.find((b) => b.project === project);
/** The card titles of each column of the project's board, or undefined when it has no columns. */
const titles = (state: DeskState, project = "shop"): string[][] | undefined => {
  const board = boardOf(state, project);
  return board !== undefined && "columns" in board ? board.columns.map((c) => c.cards.map((card) => card.title)) : undefined;
};

describe("project boards in the desk's state", () => {
  let root = "";
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(fs.realpathSync(tempHome()), "boards");
    process.env.AGENT_DESK_BOARDS = root;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  const storeWith = (...projects: string[]): Store => {
    const store = testStore();
    projects.forEach((name, i) => store.upsertSession({ id: `s${i + 1}`, provider: "Test", project: { name, dir: `/work/${name}` } }));
    return store;
  };
  const markRoot = () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "");
  };

  it("says a board is absent, without a problem, creating nothing, when the root or the board is missing", () => {
    const store = storeWith("shop", "shop");
    const state = stateRunningNothing(store);
    assert.deepEqual(state.boards, [{ project: "shop", exists: false, title: "shop", columns: ["Doing", "Waiting", "Todo", "Done"].map((name) => ({ name, cards: [] })) }], "one entry for the project its two sessions share");
    assert.deepEqual(state.problems, []);
    assert.equal(fs.existsSync(root), false, "the missing root is not made");

    markRoot();
    const before = tree(root);
    const again = stateRunningNothing(store);
    assert.equal(boardOf(again)?.project, "shop");
    assert.equal((boardOf(again) as { exists?: boolean }).exists, false);
    assert.deepEqual(again.problems, []);
    assert.deepEqual(tree(root), before, "no project folder made");
  });

  it("gives a board's columns, cards, lock, subtasks and waits, and its file's time, read without git", () => {
    const store = storeWith("shop", "other");
    markRoot();
    // A real board, as the CLI writes it: its history beside it.
    changeBoard(root, "shop", (p) => addCard(p, { title: "Pay button", column: "Todo", subtasks: ["Wire it", "Test it"] }));
    changeBoard(root, "shop", (p) => moveCard(p, "Pay button", "Doing"));
    changeBoard(root, "shop", (p) => lockCard(p, "Pay button", "s1"));
    changeBoard(root, "shop", (p) => tickSubtask(p, "Pay button", "Wire it", true));
    changeBoard(root, "shop", (p) => addCard(p, { title: "Ask about VAT", column: "Waiting", waits: "the VAT rate from you" }));
    changeBoard(root, "shop", (p) => addCard(p, { title: "Shipped", column: "Done" }));
    changeBoard(root, "shop", (p) => addSubtask(p, "Shipped", "Release notes"));
    const file = path.join(root, "shop", "board.md");
    const before = tree(root);

    const state = stateRunningNothing(store);
    assert.deepEqual(state.problems, []);
    assert.deepEqual(state.boards.map((b) => b.project), ["other", "shop"], "one per project, by name");
    const board = boardOf(state);
    assert.ok(board !== undefined && "exists" in board && board.exists);
    assert.equal(board.updatedAt, fs.statSync(file).mtime.toISOString());
    assert.equal("file" in board, false, "the page is not given the file's path");
    const [doing, waiting, todo, done] = board.columns;
    assert.match(doing?.cards[0]?.id ?? "", /^[0-9a-f]{6}$/, "the card carries the id it was given");
    assert.deepEqual(doing, { name: "Doing", cards: [{ title: "Pay button", id: doing?.cards[0]?.id, lock: "s1", subtasks: [{ text: "Wire it", done: true }, { text: "Test it", done: false }], links: [], notes: [] }] });
    assert.deepEqual(waiting?.cards.map((c) => [c.title, c.waits]), [["Ask about VAT", "the VAT rate from you"]]);
    assert.deepEqual(todo?.cards, []);
    assert.deepEqual(done?.cards.map((c) => [c.title, c.subtasks]), [["Shipped", [{ text: "Release notes", done: false }]]]);
    assert.deepEqual(tree(root), before, "nothing written under the root");
  });

  it("names in a card's lock the session its conversation went on as, which holds the card", () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "Pay button", column: "Doing" }));
    changeBoard(root, "shop", (p) => lockCard(p, "Pay button", "s1"));
    const lock = () => {
      const board = boardOf(stateRunningNothing(store));
      return board !== undefined && "columns" in board ? board.columns.find((c) => c.name === "Doing")?.cards[0]?.lock : undefined;
    };
    assert.equal(lock(), "s1");
    // Sent to the background, it goes on as s2: the file keeps s1, the desk shows the card held by s2.
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    store.updateSession("s2", (s) => ({ ...s, workedWithoutCardAt: "2026-10-28T08:00:00.000Z" }));
    store.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z", continuedAs: "s2" }));
    assert.equal(lock(), "s2");
    assert.match(fs.readFileSync(path.join(root, "shop", "board.md"), "utf8"), /^- Pay button #[0-9a-f]{6} \[lock\] s1$/m, "the card carries its id");
    assert.match(withoutIds(fs.readFileSync(path.join(root, "shop", "board.md"), "utf8")), /^- Pay button \[lock\] s1$/m);
    assert.deepEqual(stateRunningNothing(store).noCard, [], "s2 holds a card: it is not shown as working without one");
    // Ended in its turn, nothing going on as it: the lock names it, an ended session.
    store.updateSession("s2", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T09:00:00.000Z" }));
    assert.equal(lock(), "s2");
  });

  it("keeps an unchanged board's object and version, and changes both when the board is edited", async () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "A", column: "Todo" }));
    const first = boardOf(deskState(store, new Date(), QUIET_MACHINE));
    assert.equal(boardOf(deskState(store, new Date(), QUIET_MACHINE)), first, "the same object while the file is unchanged");

    const { base, close } = await serve(store);
    try {
      const etag = async () => (await fetch(base + "/api/state")).headers.get("etag");
      const unchanged = await etag();
      assert.equal(await etag(), unchanged);
      changeBoard(root, "shop", (p) => moveCard(p, "A", "Doing"));
      assert.notEqual(await etag(), unchanged, "a board edit is a new state for the page");
      const edited = boardOf(deskState(store, new Date(), QUIET_MACHINE));
      assert.notEqual(edited, first);
      assert.ok(edited !== undefined && "columns" in edited);
      assert.deepEqual(edited.columns[0]?.cards.map((c) => c.title), ["A"]);
    } finally {
      await close();
    }
  });

  it("sees an in-place rewrite of the same size, inode and mtime at the next state", () => {
    const store = storeWith("shop");
    markRoot();
    fs.mkdirSync(path.join(root, "shop"));
    const file = path.join(root, "shop", "board.md");
    // A whole second, which utimes sets exactly, so the rewrite can be given the very same mtime.
    const tick = new Date("2026-12-04T10:00:00.000Z");
    fs.writeFileSync(file, "# shop\n\n## Todo\n- AAAA\n");
    fs.utimesSync(file, tick, tick);
    const was = fs.statSync(file);
    assert.deepEqual(titles(deskState(store, new Date(), QUIET_MACHINE)), [[], [], ["AAAA"], []]);
    // As an editor writing in place within one timestamp tick: only the text tells it changed.
    fs.writeFileSync(file, "# shop\n\n## Todo\n- BBBB\n");
    fs.utimesSync(file, tick, tick);
    const now = fs.statSync(file);
    assert.deepEqual([now.ino, now.size, now.mtimeMs], [was.ino, was.size, was.mtimeMs]);
    assert.deepEqual(titles(deskState(store, new Date(), QUIET_MACHINE)), [[], [], ["BBBB"], []]);
  });

  it("reads a board again once its permissions let it", { skip: process.getuid?.() === 0 && "root reads any file" }, () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "A", column: "Todo" }));
    const file = path.join(root, "shop", "board.md");
    fs.chmodSync(file, 0o000);
    try {
      const refused = stateRunningNothing(store);
      assert.ok(refused.problems.some((p) => p.includes(file) && p.includes("EACCES")), refused.problems.join("\n"));
    } finally {
      fs.chmodSync(file, 0o600);
    }
    const state = stateRunningNothing(store);
    assert.deepEqual(state.problems, []);
    assert.deepEqual(titles(state), [[], [], ["A"], []]);
  });

  it("says a board folder holding a .git is unreadable, and reads it again once it is removed", () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "A", column: "Todo" }));
    const unreadable = () => {
      const board = boardOf(stateRunningNothing(store));
      return board !== undefined && "unreadable" in board ? board.unreadable : undefined;
    };
    const git = path.join(root, "shop", ".git");
    fs.mkdirSync(git);
    assert.match(unreadable() ?? "", /has a \.git, but a board keeps its history in history\.jsonl, never in git, so nothing was read or written: remove /);
    fs.rmdirSync(git);
    assert.equal(unreadable(), undefined);
  });

  it("counts its archive's cards, sees archive.md change alone, and names one that does not read without hiding the board or counting it empty", () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "Shipped", column: "Done" }));
    const archive = path.join(root, "shop", "archive.md");
    const shop = (state: DeskState) => {
      const board = boardOf(state);
      assert.ok(board !== undefined && "exists" in board && board.exists, JSON.stringify(board));
      return board;
    };
    const count = (state: DeskState) => {
      const board = shop(state);
      return "archived" in board ? board.archived : undefined;
    };
    const none = stateRunningNothing(store);
    assert.deepEqual([count(none), none.problems], [0, []], "no archive.md: none archived");
    fs.writeFileSync(archive, "## Done\n- Old cart\n  - [x] Drawer\n- Old cart\n");
    const two = stateRunningNothing(store);
    assert.deepEqual([count(two), two.problems], [2, []], "two cards, though of one title");
    assert.notEqual(shop(two), shop(none), "a change of archive.md alone is a new entry");
    fs.writeFileSync(archive, "- A card before any column\n");
    const bad = stateRunningNothing(store);
    const board = shop(bad);
    assert.deepEqual(board.columns.at(-1)?.cards.map((c) => c.title), ["Shipped"], "the board still shown");
    assert.equal("archived" in board, false, "never counted as empty");
    assert.match("archiveUnreadable" in board ? board.archiveUnreadable : "", /^archive\.md line 1: /);
    assert.deepEqual(bad.problems.length, 1);
    assert.ok(bad.problems[0]?.includes(archive), bad.problems[0]);
    fs.rmSync(archive);
    fs.symlinkSync(path.join(root, "shop", "board.md"), archive);
    const linked = shop(stateRunningNothing(store));
    assert.match("archiveUnreadable" in linked ? linked.archiveUnreadable : "", /archive\.md is a symbolic link/);
  });

  it("names in the problems each change a hand edit cut short, through any later hand edits, until its mark is removed, and a card only alike in both files never", () => {
    const store = storeWith("shop");
    markRoot();
    const write = (operation: BoardOperation) => changeBoard(root, "shop", operation, { lost: (l, back) => store.keepBoardLosses(l, back) });
    const archive = (card: string) => write((p, archived) => archiveSeen(p, archived(), { card, from: "Done" }, () => running()));
    for (const title of ["Weekly report", "Old cart"]) write((p) => addCard(p, { title, column: "Done" }));
    const board = path.join(root, "shop", "board.md");
    // A title-only card archived, then a new one of that title: the same lines in both files, and no problem.
    archive("Weekly report");
    write((p) => addCard(p, { title: "Weekly report", column: "Done" }));
    assert.deepEqual(stateRunningNothing(store).problems, [], "a repeating card is no change cut short");
    // Stopped between the two writes (archive.md written, board.md too, the note left), then archive.md removed by hand.
    withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
      real(from, to);
      if (String(to) === board) throw new Error("EIO: i/o error");
    }) as typeof real, () => assert.throws(() => archive("Old cart"), /EIO/));
    fs.rmSync(path.join(root, "shop", "archive.md"));
    assert.throws(() => write((p) => addCard(p, { title: "Next", column: "Todo" })), /its lines, then the note, are in outside\/cut-/);
    const [mark] = fs.readdirSync(path.join(root, "shop", "outside")).filter((name) => name.startsWith("cut-")).map((name) => path.join(root, "shop", "outside", name));
    const said = [`board of shop (${board}): a card going to its archive (${path.join(root, "shop", "archive.md")}) or back was cut short, then one of the two files was changed by hand, so the card may be in both or in neither (the board's history says which change); its lines, then the change's note, are in ${mark}: leave the card in one of the two files, from those lines if it is in neither, then remove ${mark}`];
    assert.deepEqual(stateRunningNothing(store).problems, said);
    // More hand edits than outside/ keeps texts of: the oldest texts go, the mark stays, and so does the problem.
    for (let i = 0; i <= BOARD_OUTSIDE_KEPT; i++) {
      fs.appendFileSync(board, `- Hand ${i}\n`);
      write((p) => addCard(p, { title: `Next ${i}`, column: "Todo" }));
    }
    assert.equal(fs.readdirSync(path.join(root, "shop", "outside")).length, BOARD_OUTSIDE_KEPT + 1, "outside/ pruned, its mark kept");
    assert.deepEqual(stateRunningNothing(store).problems, said, "said while the mark is there");
    // Links and other names are no marks the desk left.
    fs.symlinkSync(board, path.join(root, "shop", "outside", "cut-20260101T000000000Z-0000beef.md"));
    fs.writeFileSync(path.join(root, "shop", "outside", "cut-notes.md"), "");
    assert.deepEqual(stateRunningNothing(store).problems, said, "only the plain files of a mark's name");
    // A board that does not read hides no mark.
    const text = fs.readFileSync(board, "utf8");
    fs.writeFileSync(board, "# shop\n\n- A card before any column\n");
    assert.deepEqual(stateRunningNothing(store).problems.slice(1), said, "named while the board does not read");
    fs.writeFileSync(board, text);
    // Marks that cannot be listed are said, not taken for none.
    const outside = path.join(root, "shop", "outside");
    fs.renameSync(outside, `${outside}.away`);
    fs.symlinkSync(`${outside}.away`, outside);
    const unlisted = stateRunningNothing(store).problems.join("\n");
    assert.ok(unlisted.endsWith(`cannot list the marks of changes cut short beside it: outside is a symbolic link; the desk reads the marks of changes cut short (cut-*.md, each maybe a card's only copy) only from a plain folder, so none in ${outside} was looked for: move it away, put right by hand the card any cut-*.md in it holds, and the next write makes the folder again`), unlisted);
    fs.rmSync(outside);
    fs.renameSync(`${outside}.away`, outside);
    fs.rmSync(mark ?? "");
    assert.deepEqual(stateRunningNothing(store).problems, [], "gone once the developer removes the mark");
  });

  it("marks a malformed board unreadable and names its file and why in the problems", () => {
    const store = storeWith("shop");
    markRoot();
    fs.mkdirSync(path.join(root, "shop"));
    const file = path.join(root, "shop", "board.md");
    fs.writeFileSync(file, "# shop\n\n- A card before any column\n\n## Todo\n");
    const before = tree(root);
    const state = stateRunningNothing(store);
    const board = boardOf(state);
    assert.ok(board !== undefined && "unreadable" in board, "not shown as an empty or absent board");
    assert.equal("columns" in board, false);
    assert.match(board.unreadable, /board\.md line 3: /);
    assert.equal(state.problems.length, 1);
    assert.ok(state.problems[0]?.includes(file), state.problems[0]);
    assert.ok(state.problems[0]?.includes(board.unreadable), "the problem says why");
    assert.equal(stateRunningNothing(store).problems.length, 1, "said again at every state while it lasts, from the kept read");
    assert.deepEqual(tree(root), before);
  });

  it("refuses visibly, writing nothing, a root without its mark, a symlinked board and a folder holding a .git", () => {
    const store = storeWith("shop");
    // A folder of projects at the root: not the desk's.
    fs.mkdirSync(path.join(root, "shop"), { recursive: true });
    fs.writeFileSync(path.join(root, "shop", "board.md"), "# shop\n\n## Todo\n");
    let before = tree(root);
    let state = stateRunningNothing(store);
    let board = boardOf(state);
    assert.ok(board !== undefined && "unreadable" in board);
    assert.match(board.unreadable, /no \.agent-desk-boards, so it is not a boards folder the desk made/);
    assert.equal(state.problems.length, 1);
    assert.deepEqual(tree(root), before, "no mark written");

    // A marked root whose board is a symbolic link.
    fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "");
    const elsewhere = path.join(tempHome(), "board.md");
    fs.writeFileSync(elsewhere, "# shop\n\n## Todo\n");
    fs.rmSync(path.join(root, "shop", "board.md"));
    fs.symlinkSync(elsewhere, path.join(root, "shop", "board.md"));
    before = tree(root);
    state = stateRunningNothing(store);
    board = boardOf(state);
    assert.ok(board !== undefined && "unreadable" in board);
    assert.match(board.unreadable, /board\.md is a symbolic link/);
    assert.ok(state.problems[0]?.includes(path.join(root, "shop", "board.md")));
    assert.deepEqual(tree(root), before);

    // A folder holding a git repository.
    fs.rmSync(path.join(root, "shop", "board.md"));
    fs.writeFileSync(path.join(root, "shop", "board.md"), "# shop\n\n## Todo\n");
    fs.mkdirSync(path.join(root, "shop", ".git"));
    before = tree(root);
    state = stateRunningNothing(store);
    board = boardOf(state);
    assert.ok(board !== undefined && "unreadable" in board);
    assert.match(board.unreadable, /has a \.git, but a board keeps its history in history\.jsonl/);
    assert.deepEqual(tree(root), before);
  });

  it("lists every board under the root: boards without sessions, sessions without boards, unreadable ones", () => {
    const store = storeWith("shop", "pipeline");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "Pay button", column: "Todo" }));
    changeBoard(root, "docs", (p) => addCard(p, { title: "Search the guides", column: "Doing" }));
    fs.mkdirSync(path.join(root, "infra"));
    fs.writeFileSync(path.join(root, "infra", "board.md"), "# infra\n\n## Blocked\n- Rotate keys\n");
    // Beside the folders: a lock, a file, a hidden folder and one no project can be named: none is a board.
    fs.writeFileSync(path.join(root, "shop.board.md.lock"), "");
    fs.writeFileSync(path.join(root, "notes.txt"), "");
    fs.mkdirSync(path.join(root, ".trash"));
    fs.mkdirSync(path.join(root, "my shop"));
    const before = tree(root);

    const state = stateRunningNothing(store);
    assert.deepEqual(state.boards.map((b) => [b.project, "unreadable" in b ? "unreadable" : b.exists ? "read" : "absent"]), [["docs", "read"], ["infra", "unreadable"], ["pipeline", "absent"], ["shop", "read"]]);
    assert.deepEqual(titles(state, "docs"), [["Search the guides"], [], [], []], "a board no session works on is read like any other");
    assert.equal(state.problems.length, 1, "only the unreadable board is a problem");
    assert.ok(state.problems[0]?.includes(path.join(root, "infra", "board.md")), state.problems[0]);
    assert.deepEqual(tree(root), before, "nothing written under the root");
  });

  it("lists no folder of a root the desk did not make, and none when there is no root", () => {
    const store = storeWith("shop");
    assert.deepEqual(stateRunningNothing(store).boards.map((b) => b.project), ["shop"], "no root: only the session's project, absent");
    fs.mkdirSync(path.join(root, "docs"), { recursive: true });
    fs.writeFileSync(path.join(root, "docs", "board.md"), "# docs\n\n## Todo\n");
    const before = tree(root);
    const state = stateRunningNothing(store);
    assert.deepEqual(state.boards.map((b) => [b.project, "unreadable" in b]), [["shop", true]], "the session's board says why the root is refused; its folders are not listed");
    assert.deepEqual(tree(root), before, "no mark written");
  });

  it("keeps a board without sessions as the same object while unchanged, and forgets it once its folder goes", () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "docs", (p) => addCard(p, { title: "A", column: "Todo" }));
    const first = boardOf(stateRunningNothing(store), "docs");
    assert.ok(first !== undefined);
    assert.equal(boardOf(stateRunningNothing(store), "docs"), first, "the same object while the file is unchanged");
    changeBoard(root, "docs", (p) => moveCard(p, "A", "Doing"));
    const edited = boardOf(stateRunningNothing(store), "docs");
    assert.notEqual(edited, first);
    assert.deepEqual(titles(stateRunningNothing(store), "docs"), [["A"], [], [], []]);
    const file = path.join(root, "docs", "board.md");
    const [text, mtime] = [fs.readFileSync(file, "utf8"), fs.statSync(file).mtime];
    const identity = fs.readFileSync(path.join(root, "docs", "board.json"), "utf8");
    fs.rmSync(path.join(root, "docs"), { recursive: true });
    assert.deepEqual(stateRunningNothing(store).boards.map((b) => b.project), ["shop"]);
    // Back as it was, file and time: kept while gone, its old object would come back.
    fs.mkdirSync(path.join(root, "docs"), { mode: 0o700 });
    fs.writeFileSync(file, text, { mode: 0o600 });
    fs.writeFileSync(path.join(root, "docs", "board.json"), identity, { mode: 0o600 });
    fs.utimesSync(file, mtime, mtime);
    const back = boardOf(stateRunningNothing(store), "docs");
    assert.deepEqual(back, edited);
    assert.notEqual(back, edited, "a new object: what was shown of it went with its folder");
  });

  it("lists a project folder under the root that is a symbolic link, and refuses it visibly, writing nothing", () => {
    const store = storeWith("shop");
    markRoot();
    const away = path.join(fs.realpathSync(tempHome()), "docs");
    fs.mkdirSync(away);
    fs.writeFileSync(path.join(away, "board.md"), "# docs\n\n## Todo\n- Search the guides\n");
    fs.symlinkSync(away, path.join(root, "docs"));
    const before = [tree(root), tree(away)];
    const state = stateRunningNothing(store);
    const board = boardOf(state, "docs");
    assert.ok(board !== undefined && "unreadable" in board, "listed, and not read through the link");
    assert.match(board.unreadable, /symbolic link/);
    assert.equal(state.problems.length, 1);
    assert.ok(state.problems[0]?.includes(path.join(root, "docs")), state.problems[0]);
    assert.deepEqual([tree(root), tree(away)], before, "nothing written here or there");
  });

  it("names a boards root it cannot list as a problem, and each session's board as unreadable", { skip: process.getuid?.() === 0 && "root lists any folder" }, () => {
    const store = storeWith("shop");
    markRoot();
    changeBoard(root, "shop", (p) => addCard(p, { title: "A", column: "Todo" }));
    fs.chmodSync(root, 0o300); // enterable, not listable
    try {
      const state = stateRunningNothing(store);
      assert.ok(state.problems.some((p) => p.startsWith(`project boards: cannot list ${root}: `)), state.problems.join("\n"));
      assert.deepEqual(state.boards.map((b) => [b.project, "unreadable" in b]), [["shop", true]], "its read refuses the root it cannot list either");
    } finally {
      fs.chmodSync(root, 0o700);
    }
  });

  it("gives no board, and reads nothing for it, for a session whose project name no board can have", () => {
    const store = storeWith("my shop", "..");
    markRoot();
    const looked: string[] = [];
    let state: DeskState | undefined;
    withFsMock("lstatSync", (real) => ((p: fs.PathLike, options?: unknown) => {
      if (String(p).startsWith(root)) looked.push(String(p));
      return real(p, options as never);
    }) as typeof real, () => {
      state = stateRunningNothing(store);
    });
    assert.deepEqual(state?.boards, []);
    assert.deepEqual(state?.problems, []);
    assert.deepEqual(looked, [], "nothing under the boards root looked at");
  });

  it("names a boards root it cannot use as a problem, each board unreadable", () => {
    const store = storeWith("shop");
    process.env.AGENT_DESK_BOARDS = "boards";
    const state = stateRunningNothing(store);
    assert.deepEqual(state.boards, [{ project: "shop", unreadable: 'AGENT_DESK_BOARDS must be an absolute path, got "boards"' }]);
    assert.deepEqual(state.problems, ['project boards: AGENT_DESK_BOARDS must be an absolute path, got "boards"']);
  });
});

describe("who may change a board", () => {
  // Only the CLI and the desk's edits of a board (one module, at the developer's action) write boards; the rest of
  // the desk and the adapters read them, tell their refusals apart and keep notices. Names outside this list are refused by default.
  const READS = new Set(["BOARDS_ROOT_MARK", "boardView", "boardFile", "archiveFile", "boardLabel", "boardsRoot", "projectBoard", "isBoardProject", "loadBoard", "loadArchive", "cutMarks", "cardSha", "AmbiguousName", "BoardChanged", "BoardMissing", "CardLocked", "LineRefused", "TitleRefused", "TitleTaken", "heldBy", "heldToday", "freeCards", "BOARD_WRITES", "UnknownName", "noticeLine", "noticeText", "noCardText", "leftCardsText", "leftCardsLine", "NO_CARD_OPENING"]);
  const WRITERS = ["src/cli/", "src/board/", "src/server/board-moves.ts"];

  // The store keeps the desk's notices of moved cards (src/board/notice.ts) with these, which touch no board.
  for (const name of ["nextNotice", "joinNotices", "noticeKey", "noticeKeysOf", "readBoardNotice", "movedCard", "noticeTitle", "changedOnly"]) READS.add(name);
  // The ids and the losses (src/board/losses.ts: pure functions of values read) touch no board file.
  for (const name of ["loadIds", "shownLosses", "readBoardLosses", "settleLoss", "withLosses", "isBack", "CardIdTwice"]) READS.add(name);
  // The desk's turn-end rules (src/board/turn-rules.ts): pure functions of what the adapter read.
  for (const name of ["brokenRule", "isDeskRefusal", "nextStepText"]) READS.add(name);
  // The one write an adapter makes beside a board: at a turn's end, the next step its reply gave into the note of a
  // card the session holds, and the work since that note (src/board/card-files.ts), under the board's lock.
  for (const name of ["recordNextStep", "recordNoteWork"]) READS.add(name);
  // The one lock an adapter writes: at a session's start, the card the developer continued in it («Continue in a new
  // session») passes to it from its holder (src/board/pass.ts), under the board's lock; and that card's brief, as the
  // briefs of the cards a session holds at a compacted or resumed start, each note counted read once its brief is shown.
  for (const name of ["passCard", "unreadCardBrief"]) READS.add(name);
  // A card's note, facts and when its note was written, read (src/board/card-folder.ts), where its note is, the board with
  // whether a pass took a card from a session during its turn (src/board/card-files.ts, one read under the board's lock), and a text quoted as the desk quotes it.
  for (const name of ["loadFacts", "loadNote", "noteStamps", "cardNotePath", "boardAndPassedAway", "quoted"]) READS.add(name);
  // «Edit file»'s read and review (src/server/board-file.ts): pure functions of the texts, the ids board.json lists and those its archive's cards carry; its save is a kind of the desk's edits.
  for (const name of ["boardSha", "parseBoard", "BOARD_MAX_BYTES", "BoardLineError", "givenIds", "idsOf", "boardTextIn", "fileChoices", "parseEdited", "reviewFile"]) READS.add(name);

  // A project's colour (src/board/color.ts): read for the state, and given by the server to a board that keeps none, in a
  // file of its own, under the board's lock and never over one kept.
  for (const name of ["loadColor", "colorsStanding", "giveColors"]) READS.add(name);

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const file = path.join(dir, e.name);
      return e.isDirectory() ? sources(file) : /\.(ts|js)$/.test(e.name) ? [file] : [];
    });
  }

  it("lets nothing outside the CLI import from src/board more than its read-only functions, the adapters included", () => {
    const root = path.join(import.meta.dirname, "..");
    const files = [...sources(path.join(root, "src")), ...sources(path.join(root, "adapters"))];
    const imports = files
      .filter((file) => !WRITERS.some((w) => path.relative(root, file).startsWith(w)))
      .flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+"[^"]*\/board\/[^"]+"/g)].flatMap((m) => (m[1] || m[2] === undefined ? [] : m[2].split(",").map((name) => ({ file: path.relative(root, file), name: name.trim() })))))
      .filter(({ name }) => name !== "" && !name.startsWith("type "));
    assert.ok(imports.some(({ name }) => name === "loadBoard"), "the server reads boards, so the scan sees its imports");
    assert.ok(imports.some(({ file, name }) => file.startsWith("adapters/") && name === "projectBoard"), "an adapter reads boards, so the scan sees its imports");
    assert.deepEqual(imports.filter(({ name }) => !READS.has(name)), [], "only the CLI and the desk's module of board edits change a board");
    assert.ok(files.every((file) => !/import\s+\*\s+as\s+\w+\s+from\s+"[^"]*\/board\//.test(fs.readFileSync(file, "utf8"))), "no namespace import hides what is taken from src/board");
  });
});
