// Step 2 of the task-life plan: every card carries a stable id ("- <title> #a3f9c1 [lock] <session>"), board.json
// lists every id the board gave, and what a hand edit does to the ids is caught, as the owner decided.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";
import { addCard, archiveSeen, BoardChanged, CardIdTwice, cardSha, editCard, findCard, moveCard, parseBoard, removeSeen, restoreSeen, TitleRefused, twinIds, UnknownName } from "../src/board/board.ts";
import { InputError } from "../src/core/check.ts";
import { ARCHIVE_FILE, BOARD_FILE, BOARD_IDENTITY, type BoardBack, BOARDS_ROOT_MARK, changeBoard, cutMarks, drawer, type HistoryEntry, identityOf, loadBoard, loadIds, onBoard } from "../src/board/file.ts";
import { readBoardLosses, settleLoss, shownLosses, withLosses } from "../src/board/losses.ts";
import type { BoardIds, BoardLoss } from "../src/core/model.ts";
import { BoardMoves } from "../src/server/board-moves.ts";
import { deskBoards } from "../src/server/boards.ts";
import { Store } from "../src/store/store.ts";
import { crashedWrite, running, tempHome, tree, withFsMock } from "./helpers.ts";

const CLI = path.join(import.meta.dirname, "..", "src", "cli", "main.ts");
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");
const exec = promisify(execFile);
const ID = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{6}$/;
const TWIN_SAID = (id: string, project: string, a: number, b: number) => `#${id} is on two cards of ${project}'s board (lines ${a} and ${b}): the developer chooses on the desk which keeps it. Name the card by its title meanwhile.`;

const SHOP = `# shop

## Doing
- Pay button [lock] s1
  - [ ] wire the API

## Todo
- Coupon field
- Fix #45 crash
- Saved cards

## Done
- Old drawer
`;

/** A boards root the desk made, with `project`'s board.md written by hand as `text`; its folder and file. */
function handBoard(text: string, project = "shop"): { root: string; dir: string; file: string } {
  const root = path.join(fs.realpathSync(tempHome()), "boards");
  const dir = path.join(root, project);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "");
  fs.writeFileSync(path.join(dir, BOARD_FILE), text, { mode: 0o600 });
  return { root, dir, file: path.join(dir, BOARD_FILE) };
}

const read = (file: string) => parseBoard(fs.readFileSync(file, "utf8"), BOARD_FILE);
const identity = (dir: string) => identityOf(fs.readFileSync(path.join(dir, BOARD_IDENTITY), "utf8"));
const idOf = (file: string, title: string): string => {
  const id = read(file).cards.find((c) => c.card.title === title)?.card.id;
  assert.ok(id !== undefined, `${title} has an id`);
  return id;
};
/** A change of both files cut short: "Saved cards" (in Done) archived, archive.md written and board.md not, archive.intent left. */
function cutShort(root: string, file: string): void {
  withFsMock("renameSync", (real) => (from, to) => {
    if (String(to) === file) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    return real(from, to);
  }, () => {
    assert.throws(() => changeBoard(root, "shop", (parsed, archive) => archiveSeen(parsed, archive(), { card: "Saved cards", from: "Done" }, () => running())), /disk full/);
  });
  assert.ok(fs.existsSync(path.join(path.dirname(file), "archive.intent")));
}
const withoutCard = (file: string, title: string) => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(new RegExp(`^- ${title} #[0-9a-f]{6}\\n`, "m"), ""));
const history = (dir: string): HistoryEntry[] => fs.readFileSync(path.join(dir, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as HistoryEntry);
/** The titles of the cards the desk's read finds taken away by hand from the board `file` (`loadIds`). */
const found = (file: string) => loadIds(file, "shop", loadBoard(file, "shop"), undefined).found.map((l) => l.title);
/** history.jsonl refusing every append after its first `taken`, as a full disk would. */
const historyFull = (dir: string, taken = 0) => (real: typeof fs.openSync) => {
  let appends = 0;
  return ((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
    if (p === path.join(dir, "history.jsonl") && typeof flags === "number" && (flags & fs.constants.O_APPEND) !== 0 && appends++ >= taken) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return real(p, flags ?? "r", mode);
  }) as typeof real;
};
/** The temp files of board.md left in `dir`, as their texts. */
const boardTemps = (dir: string): string[] => fs.readdirSync(dir).filter((n) => n.startsWith(".board.md.") && n.endsWith(".tmp")).map((n) => fs.readFileSync(path.join(dir, n), "utf8"));
/** The ids of the board of "shop" under `root` as the desk's state shows them, with the losses `store` keeps (AGENT_DESK_BOARDS set to `root`). */
const shown = (root: string, store: Store): BoardIds => {
  process.env.AGENT_DESK_BOARDS = root;
  const problems: string[] = [];
  const board = deskBoards([], problems, store.boardLosses(problems)).find((b) => b.project === "shop");
  assert.deepEqual(problems, []);
  assert.ok(board !== undefined && "columns" in board && board.exists && "lost" in board);
  return board;
};

describe("a card's id on its title line", () => {
  it("reads the id between the title and the lock, and only an id of the decided form", () => {
    const board = parseBoard(`## Todo
- Pay #a3f9c1 [lock] s1
- Fix #45 crash
- Paint it #facade
- Count #123456
- Upper #A3F9C1
- Ref #a3f9c1 then #b4e8d2
- Glued#c0ffe1
`);
    const cards = board.board.columns[2]?.cards ?? [];
    assert.deepEqual(cards.map((c) => [c.title, c.id, c.lock]), [
      ["Pay", "a3f9c1", "s1"],
      ["Fix #45 crash", undefined, undefined],
      ["Paint it #facade", undefined, undefined],
      ["Count #123456", undefined, undefined],
      ["Upper #A3F9C1", undefined, undefined],
      ["Ref #a3f9c1 then", "b4e8d2", undefined],
      ["Glued#c0ffe1", undefined, undefined],
    ]);
  });

  it("refuses an id after the lock and a line that is only an id, naming the line", () => {
    assert.throws(() => parseBoard("## Todo\n- Pay [lock] s1 #a3f9c1\n"), /line 2: the card's id #a3f9c1 is written after "\[lock\]"/);
    assert.throws(() => parseBoard("## Todo\n- #a3f9c1\n"), /line 2: a card without a title, only its id #a3f9c1/);
  });

  it("refuses a title ending in an id's form, from an add or a rename, and takes one ending in an issue's number", () => {
    const parsed = parseBoard(SHOP);
    for (const title of ["Fix #a3f9c1", "#a3f9c1"]) {
      assert.throws(() => addCard(parsed, { title, column: "Todo" }), (e: unknown) => e instanceof TitleRefused && /ends in "#a3f9c1", which the board reads as a card's id/.test(e.message));
      assert.throws(() => editCard(parsed, "Coupon field", { title }), TitleRefused);
    }
    assert.equal(addCard(parsed, { title: "Fix #46 too", column: "Todo" }).changed, true);
  });

  it("keeps the id on every line it rewrites: a rename, a move, a lock taken and released", () => {
    const parsed = parseBoard("## Doing\n- Pay #a3f9c1 [lock] s1\n\n## Todo\n- Coupon #b4e8d2\n");
    const renamed = editCard(parsed, "#a3f9c1", { title: "Pay now" });
    assert.ok(renamed.changed);
    assert.match(renamed.text, /^- Pay now #a3f9c1 \[lock\] s1$/m);
    const moved = moveCard(parseBoard(renamed.text), "a3f9c1", "Todo");
    assert.ok(moved.changed);
    assert.match(moved.text, /^- Pay now #a3f9c1$/m);
    const locked = moveCard(parseBoard(moved.text), "b4e8d2", "Doing", {}, { session: "s2", ...running("s2") });
    assert.ok(locked.changed);
    assert.match(locked.text, /^- Coupon #b4e8d2 \[lock\] s2$/m);
  });

  it("finds a card by its id, with or without #, else by title; a title that reads as an id is still found", () => {
    const parsed = parseBoard("## Todo\n- Coupon #b4e8d2\n- a3f9c1\n");
    assert.equal(findCard(parsed, "b4e8d2").card.title, "Coupon");
    assert.equal(findCard(parsed, "#b4e8d2").card.title, "Coupon");
    assert.equal(findCard(parsed, "a3f9c1").card.title, "a3f9c1");
    assert.equal(findCard(parsed, "coup").card.id, "b4e8d2");
  });

  it("refuses only what names an id two cards carry, with the lines of both", () => {
    const parsed = parseBoard("## Todo\n- Coupon #b4e8d2\n- Copy of coupon #b4e8d2\n- Saved cards #c0ffe1\n");
    assert.deepEqual(twinIds(parsed), [{ id: "b4e8d2", lines: [2, 3] }]);
    assert.throws(() => findCard(parsed, "#b4e8d2"), (e: unknown) => e instanceof CardIdTwice && e.message === "#b4e8d2 is on two cards of the board (lines 2 and 3): the developer chooses on the desk which keeps it. Name the card by its title meanwhile.");
    assert.equal(findCard(parsed, "Copy of coupon").start, 2);
    assert.equal(findCard(parsed, "c0ffe1").card.title, "Saved cards");
  });

  it("draws ids of the decided form, never one taken", () => {
    const sequence = ["a3f9c1", "123456", "facade", "A3F9C1", "b4e8d2", "c0ffe1"];
    const draw = drawer(new Set(["a3f9c1"]), () => ["b4e8d2"], () => sequence.shift() ?? "");
    assert.equal(draw(), "c0ffe1", "nor one of the archive's");
    const random = drawer(new Set());
    const drawn = Array.from({ length: 200 }, random);
    assert.ok(drawn.every((id) => ID.test(id)));
    assert.equal(new Set(drawn).size, 200);
  });
});

describe("board.json and the writer", () => {
  it("gives every card an id at the first write, whoever makes it, noting the hand cards in the history, and lists them all as given", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const cards = read(file).cards;
    assert.equal(cards.length, 5);
    assert.ok(cards.every((c) => c.card.id !== undefined && ID.test(c.card.id)));
    assert.match(fs.readFileSync(file, "utf8"), /^- Pay button #[0-9a-f]{6} \[lock\] s1$/m);
    assert.match(fs.readFileSync(file, "utf8"), /^- Fix #45 crash #[0-9a-f]{6}$/m);
    const ids = identity(dir);
    assert.match(ids.id, /^[0-9a-f]{16}$/);
    assert.deepEqual(new Set(ids.given), new Set(cards.map((c) => c.card.id)));
    assert.equal((fs.statSync(path.join(dir, BOARD_IDENTITY)).mode & 0o777).toString(8), "600");
    const what = history(dir).at(-1)?.what ?? "";
    assert.match(what, /^move "Saved cards" to Done; gave an id to each card written without one: #[0-9a-f]{6} "Pay button", #[0-9a-f]{6} "Coupon field", #[0-9a-f]{6} "Fix #45 crash", #[0-9a-f]{6} "Saved cards", #[0-9a-f]{6} "Old drawer"$/);
  });

  it("names a card it adds in the history by its new id, and a write that changes nothing writes no id", () => {
    const { root, dir, file } = handBoard(SHOP);
    const nothing = changeBoard(root, "shop", (parsed) => moveCard(parsed, "Coupon field", "Todo"));
    assert.equal(nothing.change.changed, false);
    assert.equal(fs.readFileSync(file, "utf8"), SHOP);
    assert.equal(fs.existsSync(path.join(dir, BOARD_IDENTITY)), false);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Coupon field", "Done"));
    changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "Gift cards", column: "Todo" }));
    const id = idOf(file, "Gift cards");
    assert.equal(history(dir).at(-1)?.what, `add "Gift cards" to Todo; #${id} given to "Gift cards"`);
    assert.equal(identity(dir).given.at(-1), id);
  });

  it("keeps an id through a rename and a move, and never gives a deleted card's id again", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => editCard(parsed, "Coupon field", { title: "Coupon box" }));
    const id = idOf(file, "Coupon box");
    changeBoard(root, "shop", (parsed) => moveCard(parsed, `#${id}`, "Done"));
    assert.equal(idOf(file, "Coupon box"), id);
    changeBoard(root, "shop", (parsed) => removeSeen(parsed, { card: "Coupon box", from: "Done" }, () => running()));
    assert.equal(read(file).cards.some((c) => c.card.id === id), false);
    assert.ok(identity(dir).given.includes(id), "a deleted card's id stays given");
    const given = identity(dir).given.length;
    changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "Coupon again", column: "Todo" }));
    assert.notEqual(idOf(file, "Coupon again"), id);
    assert.equal(identity(dir).given.length, given + 1);
  });

  it("keeps a card's id when it is archived and restored", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Saved cards");
    changeBoard(root, "shop", (parsed, archive) => archiveSeen(parsed, archive(), { card: "Saved cards", from: "Done" }, () => running()));
    const archive = parseBoard(fs.readFileSync(path.join(dir, ARCHIVE_FILE), "utf8"));
    assert.equal(archive.cards[0]?.card.id, id);
    const { found } = loadIds(file, "shop", loadBoard(file, "shop"), archive);
    assert.deepEqual(found, [], "an archived card is not lost");
    changeBoard(root, "shop", (parsed, archived) => {
      const at = archived().cards[0];
      assert.ok(at);
      return restoreSeen(parsed, archived(), { card: "Saved cards", at: 0, sha: cardSha(archived(), at) });
    });
    assert.equal(idOf(file, "Saved cards"), id);
  });

  it("refuses a malformed board.json, naming it and what to do, writing nothing; the desk shows the board's cards and why its ids are not", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const board = fs.readFileSync(file, "utf8");
    for (const bad of ["{", `{"id":"x","given":[]}`, `{"id":"0123456789abcdef","given":["123456"]}`, `{"id":"0123456789abcdef","given":["a3f9c1","a3f9c1"]}`, `{"id":"0123456789abcdef","given":[],"more":1}`]) {
      fs.writeFileSync(path.join(dir, BOARD_IDENTITY), bad);
      assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Coupon field", "Done")), /board\.json does not read as the board's identity \(.+\): it holds the board's id and every card id the board gave, so that none is given twice\. Put it right by hand, or move it away/);
      assert.equal(fs.readFileSync(file, "utf8"), board);
    }
    const saved = process.env.AGENT_DESK_BOARDS;
    process.env.AGENT_DESK_BOARDS = root;
    try {
      const problems: string[] = [];
      const shown = deskBoards([], problems, { losses: [], settled: [] }).find((b) => b.project === "shop");
      assert.ok(shown !== undefined && "columns" in shown && shown.exists && "idsUnreadable" in shown && /board\.json does not read/.test(shown.idsUnreadable));
      assert.equal(shown.columns.flatMap((c) => c.cards).length, 5);
      assert.ok(problems.some((p) => p.startsWith(`card ids of shop's board (${file}): board.json does not read`)), problems.join("\n"));
    } finally {
      if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
      else process.env.AGENT_DESK_BOARDS = saved;
    }
  });

  it("refuses a board.json that is a link, as every file of the board", () => {
    const { root, dir } = handBoard(SHOP);
    const target = path.join(tempHome(), "elsewhere.json");
    fs.writeFileSync(target, `{"id":"0123456789abcdef","given":[]}`);
    fs.symlinkSync(target, path.join(dir, BOARD_IDENTITY));
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done")), /board\.json is a symbolic link/);
  });

  it("lists an id as given before board.md carries it: a write cut short between the two leaves no id given twice", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    let failed = false;
    withFsMock("renameSync", (real) => (from, to) => {
      if (String(to) === file) {
        failed = true;
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      }
      return real(from, to);
    }, () => {
      assert.throws(() => changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "Gift cards", column: "Todo" })), /disk full/);
    });
    assert.ok(failed);
    assert.equal(read(file).cards.some((c) => c.card.title === "Gift cards"), false);
    const given = identity(dir).given;
    assert.equal(given.length, 6, "the id drawn for the card not written stays given");
    const { found, foreign } = loadIds(file, "shop", loadBoard(file, "shop"), undefined);
    assert.deepEqual([found, foreign], [[], []]);
    changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "Gift cards", column: "Todo" }));
    assert.equal(given.includes(idOf(file, "Gift cards")), false);
  });

  it("gives every card of writers adding at once its own id, all listed as given", async () => {
    const { root, dir, file } = handBoard(SHOP);
    const home = tempHome();
    const env = { ...process.env, AGENT_DESK_HOME: home, AGENT_DESK_BOARDS: root, AGENT_DESK_SESSION: "" };
    const workers = Array.from({ length: 4 }, () => spawn(process.execPath, [WORKER, home, "board-add", "8"], { env, stdio: ["ignore", "ignore", "inherit"] }));
    assert.deepEqual(await Promise.all(workers.map(async (w) => (await once(w, "exit"))[0] as number)), [0, 0, 0, 0]);
    const ids = read(file).cards.map((c) => c.card.id);
    assert.equal(ids.length, 37);
    assert.ok(ids.every((id) => id !== undefined && ID.test(id)));
    assert.equal(new Set(ids).size, 37);
    assert.deepEqual(new Set(identity(dir).given), new Set(ids));
  });
});

describe("a hand change of board.md outside the desk", () => {
  let saved: string | undefined;
  beforeEach(() => (saved = process.env.AGENT_DESK_BOARDS));
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("counts a card whose id a hand edit took away as deleted, shown at once and kept by the next write until the developer answers", () => {
    const { root, dir, file } = handBoard(SHOP);
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    const written = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, written.replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
    const mtime = fs.statSync(file).mtime.toISOString();
    // Shown at the next state, before any write, from the text the desk last wrote.
    assert.deepEqual(shown(root, store).lost, [{ id, title: "Coupon field", column: "Todo", at: mtime }]);
    // The next write, a session's through the CLI or the desk's, keeps it.
    let lost: readonly BoardLoss[] = [];
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), { lost: (l, back) => {
      lost = l;
      store.keepBoardLosses(l, back);
    } });
    assert.equal(lost.length, 1);
    assert.equal(lost[0]?.lines, `- Coupon field #${id}`);
    assert.ok(lost[0]?.kept !== undefined && fs.readFileSync(path.join(dir, "outside", lost[0].kept), "utf8") === written, "its lines are in the text outside/ kept");
    assert.match(history(dir).at(-2)?.what ?? "", new RegExp(`^board\\.md was changed outside the board writer; the text it replaced is in outside/.+; no longer on it nor in archive\\.md, so counted as deleted until the developer answers on the desk: #${id} "Coupon field"$`));
    assert.deepEqual(shown(root, store).lost, [{ id, title: "Coupon field", column: "Todo", at: mtime }], "still shown once the write moved on");
    // Answered: never shown again for that text.
    assert.equal(store.settleBoardLoss("shop", id)?.id, id);
    assert.deepEqual(shown(root, store).lost, []);
  });

  it("does not show a loss once the card is back on the board or in its archive, and none for a card the desk deleted", () => {
    const { root, file } = handBoard(SHOP);
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    changeBoard(root, "shop", (parsed) => removeSeen(parsed, { card: "Old drawer", from: "Done" }, () => running()));
    assert.deepEqual(shown(root, store).lost, [], "the desk's own delete is no loss");
    const written = fs.readFileSync(file, "utf8");
    const line = /^- Coupon field #[0-9a-f]{6}$/m.exec(written)?.[0] ?? "";
    fs.writeFileSync(file, written.replace(`${line}\n`, ""));
    assert.equal(shown(root, store).lost.length, 1);
    fs.writeFileSync(file, written.replace(`${line}\n`, "").replace("## Done\n", `## Done\n${line}\n`));
    assert.deepEqual(shown(root, store).lost, [], "moved by hand, not lost");
  });

  it("marks an id two cards carry and refuses only the commands naming it, with the decided message; everything else works", async () => {
    const { root, file } = handBoard(SHOP);
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(`- Coupon field #${id}\n`, `- Coupon field #${id}\n- Coupon copy #${id}\n`));
    const lines = read(file).cards.filter((c) => c.card.id === id).map((c) => c.start + 1);
    assert.equal(lines.length, 2);
    assert.deepEqual(shown(root, store).twins, [{ id, lines }]);
    assert.throws(() => onBoard("shop", file, () => changeBoard(root, "shop", (parsed) => moveCard(parsed, id, "Done"))), (e: unknown) => e instanceof CardIdTwice && e.message === TWIN_SAID(id, "shop", lines[0] ?? 0, lines[1] ?? 0));
    const out = await exec(process.execPath, [CLI, "board", "move", `#${id}`, "Done", "--project", "shop"], { env: { ...process.env, AGENT_DESK_HOME: tempHome(), AGENT_DESK_BOARDS: root, AGENT_DESK_SESSION: "" } }).then(() => "", (e: { stderr: string }) => e.stderr);
    assert.ok(out.includes(TWIN_SAID(id, "shop", lines[0] ?? 0, lines[1] ?? 0)), out);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Coupon copy", "Done"));
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Fix #45", "Done"));
    assert.equal(read(file).cards.filter((c) => c.card.id === id).length, 2, "nothing renumbered without the developer choosing");
    assert.deepEqual(shown(root, store).lost, [], "a twin is no loss");
  });

  it("leaves an id written by hand that the board never gave to the developer's choice: shown, named by commands, never listed as given nor drawn", () => {
    const { root, dir, file } = handBoard(SHOP);
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Done\n", "## Done\n- From elsewhere #c0ffe1\n"));
    assert.deepEqual(shown(root, store).foreign, ["c0ffe1"]);
    const given = identity(dir).given;
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "c0ffe1", "Todo"));
    assert.equal(read(file).cards.find((c) => c.card.id === "c0ffe1")?.column, "Todo");
    assert.deepEqual(identity(dir).given, given, "not listed as given");
    assert.equal(history(dir).at(-1)?.what, 'move "From elsewhere" to Todo');
    assert.deepEqual(shown(root, store).foreign, ["c0ffe1"], "still the developer's to choose");
    const sequence = ["c0ffe1", "d00d1e"];
    assert.equal(drawer(new Set([...given, ...read(file).cards.flatMap((c) => c.card.id ?? [])]), () => [], () => sequence.shift() ?? "")(), "d00d1e");
  });

  it("gives a card added by hand without an id one at the next write, whoever makes it", async () => {
    const { root, dir, file } = handBoard(SHOP);
    const env = { ...process.env, AGENT_DESK_HOME: tempHome(), AGENT_DESK_BOARDS: root, AGENT_DESK_SESSION: "" };
    await exec(process.execPath, [CLI, "board", "move", "Saved cards", "Done", "--project", "shop"], { env });
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Todo\n", "## Todo\n- Written by hand\n"));
    await exec(process.execPath, [CLI, "board", "tick", "Pay button", "wire the API", "--project", "shop"], { env });
    const id = idOf(file, "Written by hand");
    assert.match(history(dir).at(-1)?.what ?? "", new RegExp(`; gave an id to each card written without one: #${id} "Written by hand"$`));
    const shownOut = (await exec(process.execPath, [CLI, "board", "show", "--project", "shop"], { env })).stdout;
    assert.match(shownOut, new RegExp(`^- #${id} Written by hand$`, "m"));
    assert.match(shownOut, /^- #[0-9a-f]{6} Pay button · locked by s1 · 1\/1 done$/m);
    await exec(process.execPath, [CLI, "board", "move", id, "Doing", "--project", "shop"], { env });
    assert.equal(read(file).cards.find((c) => c.card.id === id)?.column, "Doing");
  });
});

describe("the losses the store keeps", () => {
  const loss = (over: Partial<BoardLoss> = {}): BoardLoss => ({ project: "shop", id: "a3f9c1", title: "Pay", column: "Todo", at: "2026-12-16T10:00:00.000Z", lines: "- Pay #a3f9c1", from: "0".repeat(64), ...over });

  it("reads back only what it wrote, every field checked", () => {
    const kept = withLosses({ losses: [], settled: [] }, [loss({ kept: "20261216T100000000Z-0a1b2c3d.md" })]);
    assert.deepEqual(readBoardLosses(JSON.parse(JSON.stringify(kept)), "f"), kept);
    for (const bad of [{ losses: [loss({ id: "123456" })], settled: [] }, { losses: [loss({ project: "../x" })], settled: [] }, { losses: [loss({ kept: "../../etc" })], settled: [] }, { losses: [loss(), loss()], settled: [] }, { losses: [loss({ column: "Later" as never })], settled: [] }]) {
      assert.throws(() => readBoardLosses(bad, "f"), /^InputError: f/);
    }
  });

  it("replaces a card's older loss, forgets one answered, and shows neither an answered one again nor one back on the board", () => {
    const first = withLosses({ losses: [], settled: [] }, [loss()]);
    const again = withLosses(first, [loss({ from: "1".repeat(64), title: "Pay now" })]);
    assert.deepEqual(again.losses.map((l) => l.title), ["Pay now"]);
    const settled = settleLoss(again, "shop", "a3f9c1");
    assert.ok(settled);
    assert.deepEqual(settled.kept.losses, []);
    assert.deepEqual(withLosses(settled.kept, [loss({ from: "1".repeat(64) })]).losses, [], "answered for that text");
    assert.deepEqual(shownLosses(settled.kept, "shop", [loss({ from: "1".repeat(64) })], new Set()), []);
    assert.deepEqual(shownLosses(first, "shop", [], new Set(["a3f9c1"])), []);
    assert.deepEqual(shownLosses(first, "other", [], new Set()), []);
  });
});

describe("the desk's edits naming a card by id", () => {
  let saved: string | undefined;
  beforeEach(() => (saved = process.env.AGENT_DESK_BOARDS));
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });
  /** The shop's board written once (so every card has an id), the desk's edits on it, and its file. */
  const desk = () => {
    const { root, dir, file } = handBoard(SHOP);
    process.env.AGENT_DESK_BOARDS = root;
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const store = new Store(tempHome());
    store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
    return { moves: new BoardMoves(store), file, dir };
  };

  it("moves, deletes and archives the card of the id the page saw, before the card of an id, its undo as a title's", () => {
    const { moves, file, dir } = desk();
    const [coupon, fix, saved_] = [idOf(file, "Coupon field"), idOf(file, "Fix #45 crash"), idOf(file, "Saved cards")];
    const moved = moves.edit("move", "shop", { id: fix, from: "Todo", to: "Todo", beforeId: coupon });
    assert.deepEqual(moved.board.columns.find((c) => c.name === "Todo")?.cards.map((c) => c.id), [fix, coupon]);
    moves.undo("shop", { token: moved.token });
    assert.deepEqual(read(file).columns.find((c) => c.name === "Todo")?.cards.map((c) => c.card.id), [coupon, fix]);
    moves.edit("delete", "shop", { id: coupon, from: "Todo" });
    assert.equal(read(file).cards.some((c) => c.card.id === coupon), false);
    assert.match(history(dir).at(-1)?.what ?? "", /^delete "Coupon field" from Todo$/);
    const archived = moves.edit("archive", "shop", { id: saved_, from: "Done" });
    assert.equal(archived.archived, 1);
    assert.equal(parseBoard(fs.readFileSync(path.join(dir, ARCHIVE_FILE), "utf8")).cards[0]?.card.id, saved_);
  });

  it("refuses a body naming the card both ways, an id of another form, and an id the board no longer has or has in another column", () => {
    const { moves, file } = desk();
    const coupon = idOf(file, "Coupon field");
    assert.throws(() => moves.edit("delete", "shop", { id: coupon, card: "Coupon field", from: "Todo" }), /name the card by id or by card, not both/);
    assert.throws(() => moves.edit("delete", "shop", { id: "123456", from: "Todo" }), /id: expected a card's id/);
    assert.throws(() => moves.edit("move", "shop", { id: coupon, from: "Doing", to: "Done" }), (e: unknown) => e instanceof BoardChanged && new RegExp(`#${coupon} is in Todo now, not Doing`).test(e.message));
    assert.throws(() => moves.edit("delete", "shop", { id: "c0ffe1", from: "Todo" }), (e: unknown) => e instanceof UnknownName && /no card #c0ffe1 on the board/.test(e.message));
  });

  it("refuses an edit naming an id two cards carry with the decided message, and takes the same card by its title", () => {
    const { moves, file } = desk();
    const coupon = idOf(file, "Coupon field");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(`- Coupon field #${coupon}\n`, `- Coupon field #${coupon}\n- Coupon copy #${coupon}\n`));
    const lines = read(file).cards.filter((c) => c.card.id === coupon).map((c) => c.start + 1);
    assert.throws(() => moves.edit("move", "shop", { id: coupon, from: "Todo", to: "Done" }), (e: unknown) => e instanceof CardIdTwice && e.message === TWIN_SAID(coupon, "shop", lines[0] ?? 0, lines[1] ?? 0));
    moves.edit("move", "shop", { card: "Coupon copy", from: "Todo", to: "Done" });
    assert.equal(read(file).cards.find((c) => c.card.title === "Coupon copy")?.column, "Done");
  });
});

describe("what the review of the ids found", () => {
  let saved: string | undefined;
  beforeEach(() => (saved = process.env.AGENT_DESK_BOARDS));
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("keeps a card lost by hand when the write that finds it starts again after a hand save", () => {
    const { root, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
    const store = new Store(tempHome());
    let runs = 0;
    changeBoard(root, "shop", (parsed) => {
      if (runs++ === 0) fs.appendFileSync(file, "\n"); // saved by hand while the write is made
      return moveCard(parsed, "Saved cards", "Todo");
    }, { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.equal(runs, 2);
    assert.deepEqual(store.boardLosses([]).losses.map((l) => [l.id, l.title]), [[id, "Coupon field"]]);
  });

  it("refuses a write while the desk cannot keep a card lost by hand, writing nothing, the card still shown, then kept once it can", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    withoutCard(file, "Coupon field");
    const found = () => loadIds(file, "shop", loadBoard(file, "shop"), undefined).found.map((l) => l.id);
    const full = { lost: () => {
      throw new Error("store full");
    } };
    // The operation runs before anything is kept: its refusal is said as itself.
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Nowhere", "Todo"), full), (e: unknown) => e instanceof UnknownName);
    const files = tree(dir);
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), full), (e: unknown) => e instanceof Error && e.message === `board.md was changed outside the board writer, taking away #${id} "Coupon field", and the desk could not keep them until the developer answers (store full), so nothing was written: the desk still shows them from the board's files. Only the developer puts this right: an AI session stops here and tells them, removing no file of the desk. Once it is put right, run the command again`);
    assert.deepEqual(tree(dir), files, "nothing written, no outside/ copy left");
    assert.deepEqual(found(), [id]);
    // The next write that can keeps it, its lines as last written, and board.last is board.md again.
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.deepEqual(store.boardLosses([]).losses.map((l) => [l.id, l.lines]), [[id, `- Coupon field #${id}`]]);
    assert.deepEqual(found(), []);
    assert.equal(fs.readFileSync(path.join(dir, "board.last"), "utf8"), fs.readFileSync(file, "utf8"));
  });

  it("leaves an id-shaped ending a board had before its ids to the developer: never listed as given, the card's line as written", () => {
    const { root, dir, file } = handBoard("## Todo\n- Make header #ff0000\n- Plain\n");
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Plain", "Done"));
    assert.match(fs.readFileSync(file, "utf8"), /^- Make header #ff0000$/m);
    assert.deepEqual(identity(dir).given, [idOf(file, "Plain")]);
    process.env.AGENT_DESK_BOARDS = root;
    const board = deskBoards([], [], { losses: [], settled: [] }).find((b) => b.project === "shop");
    assert.ok(board !== undefined && "foreign" in board);
    assert.deepEqual(board.foreign, ["ff0000"]);
  });

  it("writes board.json again only when it gives an id", () => {
    const { root, dir } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const json = path.join(dir, BOARD_IDENTITY);
    fs.writeFileSync(json, `${JSON.stringify(identity(dir), null, 2)}\n`);
    const before = fs.readFileSync(json, "utf8");
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"));
    assert.equal(fs.readFileSync(json, "utf8"), before);
  });

  it("reads the archive for a hand change only when a card is missing: an unreadable archive refuses no other write", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    fs.writeFileSync(path.join(dir, ARCHIVE_FILE), "- before any column\n");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Todo\n", "## Todo\nA note by hand.\n"));
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Coupon field", "Doing"));
    assert.equal(read(file).cards.find((c) => c.card.title === "Coupon field")?.column, "Doing");
  });

  it("refuses a board.last changed by hand into no board, saying to move it away", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const last = fs.readFileSync(path.join(dir, "board.last"), "utf8");
    fs.writeFileSync(path.join(dir, "board.last"), `- before any column\n${last}`);
    fs.writeFileSync(path.join(dir, "history.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), by: { cli: true }, what: "x", after: createHash("sha256").update(`- before any column\n${last}`).digest("hex") })}\n`);
    fs.writeFileSync(file, last.replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo")), /board\.last does not read as a board \(.+\): the desk writes it as the board's last written text, so move it away/);
  });

  it("keeps a lost card for the desk from a session's CLI write and from the desk's own edit", async () => {
    for (const how of ["cli", "desk"] as const) {
      const { root, file } = handBoard(SHOP);
      const home = tempHome();
      const store = new Store(home);
      store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: "/work/shop" } });
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      const id = idOf(file, "Coupon field");
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
      if (how === "cli") await exec(process.execPath, [CLI, "board", "move", "Saved cards", "Todo", "--project", "shop"], { env: { ...process.env, AGENT_DESK_HOME: home, AGENT_DESK_BOARDS: root, AGENT_DESK_SESSION: "" } });
      else {
        process.env.AGENT_DESK_BOARDS = root;
        new BoardMoves(store).edit("move", "shop", { card: "Saved cards", from: "Done", to: "Todo" });
      }
      assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id), [id], how);
    }
  });
});

describe("what the second review of the ids found", () => {
  it("keeps a card deleted by a hand save made while the write that finds another lost starts again", () => {
    const { root, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const [coupon, fix] = [idOf(file, "Coupon field"), idOf(file, "Fix #45 crash")];
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
    const store = new Store(tempHome());
    let runs = 0;
    changeBoard(root, "shop", (parsed) => {
      if (runs++ === 0) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^- Fix #45 crash #[0-9a-f]{6}\n/m, ""));
      return moveCard(parsed, "Saved cards", "Todo");
    }, { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.equal(runs, 2);
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id).sort(), [coupon, fix].sort());
  });

  it("keeps a card a hand edit deleted beside a change cut short, the write failing as it says", () => {
    const { root, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const coupon = idOf(file, "Coupon field");
    cutShort(root, file);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^- Coupon field #[0-9a-f]{6}\n/m, ""));
    const store = new Store(tempHome());
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Pay button", "Todo"), { lost: (l, back) => store.keepBoardLosses(l, back) }), /archive\.intent was left by a change cut short/);
    assert.deepEqual(store.boardLosses([]).losses.map((l) => [l.id, l.title, l.lines]), [[coupon, "Coupon field", `- Coupon field #${coupon}`]]);
  });
});

describe("what the third review of the ids found", () => {
  it("keeps the cards a hand edit took away before the history line that ends their being found, in a write and beside a change cut short", () => {
    for (const how of ["write", "cut"] as const) {
      const { root, dir, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      if (how === "cut") cutShort(root, file);
      const id = idOf(file, "Coupon field");
      withoutCard(file, "Coupon field");
      const lines = history(dir).length;
      let kept: number | undefined;
      const write = () => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Pay button", "Todo"), { lost: (l) => {
        if (l.map((c) => c.id).join() === id) kept = history(dir).length;
      } });
      if (how === "cut") assert.throws(write, /archive\.intent was left by a change cut short/);
      else write();
      // A stop between the line and the keeping would leave the card neither kept nor found.
      assert.equal(kept, lines, `${how}: kept before any line was appended`);
      assert.match(history(dir)[lines]?.what ?? "", new RegExp(`#${id} "Coupon field"$`), how);
    }
  });

  it("fails loudly beside a change cut short when archive.md does not read, appending nothing, the lost card still found, then kept once it reads", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    cutShort(root, file);
    withoutCard(file, "Coupon field");
    const archive = path.join(dir, ARCHIVE_FILE);
    const archived = fs.readFileSync(archive, "utf8");
    fs.writeFileSync(archive, `- before any column\n${archived}`);
    const lines = history(dir).length;
    const store = new Store(tempHome());
    const write = () => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Pay button", "Todo"), { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.throws(write, (e: unknown) => e instanceof InputError && /^archive\.md line 1: a card before any column/.test(e.message));
    assert.equal(history(dir).length, lines, "no outside line");
    assert.ok(fs.existsSync(path.join(dir, "archive.intent")), "the note kept for the next write");
    assert.deepEqual(cutMarks(file), [], "no mark yet");
    assert.deepEqual(store.boardLosses([]).losses, []);
    assert.deepEqual(loadIds(file, "shop", loadBoard(file, "shop"), undefined).found.map((l) => l.id), [id], "still found");
    fs.writeFileSync(archive, archived);
    assert.throws(write, /archive\.intent was left by a change cut short/);
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id), [id], "kept once archive.md reads");
    assert.equal(cutMarks(file).length, 1);
    write();
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.id), [id], "and still kept after the next write");
  });

  it("keeps the outside/ text lost cards came from when a hand save starts the write again", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const written = fs.readFileSync(file, "utf8");
    withoutCard(file, "Coupon field");
    const store = new Store(tempHome());
    let runs = 0;
    changeBoard(root, "shop", (parsed) => {
      if (runs++ === 0) withoutCard(file, "Fix #45 crash");
      return moveCard(parsed, "Saved cards", "Todo");
    }, { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.equal(runs, 2);
    const losses = store.boardLosses([]).losses;
    assert.deepEqual(losses.map((l) => l.title).sort(), ["Coupon field", "Fix #45 crash"]);
    for (const loss of losses) assert.ok(loss.kept !== undefined && fs.readFileSync(path.join(dir, "outside", loss.kept), "utf8") === written, `${loss.title}: the text it was lost from kept`);
  });

  it("refuses, writing nothing, a write given nowhere to keep a card a hand edit took away", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    withoutCard(file, "Coupon field");
    const [text, lines] = [fs.readFileSync(file, "utf8"), history(dir).length];
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo")), (e: unknown) => e instanceof Error && e.message.startsWith(`internal error of agent-desk board: board.md was changed outside the board writer, taking away #${id} "Coupon field", and this write was given nowhere to keep them for the desk, so nothing was written`));
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.equal(history(dir).length, lines);
  });

  it("says a refusal as itself while a lost card waits, never reaching the keeping", () => {
    const { root, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    withoutCard(file, "Coupon field");
    let asked = false;
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Nowhere", "Todo"), { lost: () => {
      asked = true;
      throw new Error("store full");
    } }), (e: unknown) => e instanceof UnknownName);
    assert.equal(asked, false);
  });
});

describe("what the fourth review of the ids found", () => {
  let saved: string | undefined;
  beforeEach(() => (saved = process.env.AGENT_DESK_BOARDS));
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("finds a card a write added and a hand edit then took away, whatever stopped that write once board.md was written", () => {
    for (const how of ["a crash right after board.md", "history.jsonl failing", "board.last failing"] as const) {
      const { root, dir, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      const add = () => changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "New card", column: "Todo" }), { lost: () => {} });
      if (how === "history.jsonl failing") withFsMock("openSync", historyFull(dir), () => assert.throws(add, /history\.jsonl could not be/));
      else {
        withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
          if (how === "board.last failing" && String(to) === path.join(dir, "board.last")) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
          real(from, to);
          if (how === "a crash right after board.md" && String(to) === file) throw new Error("crash");
        }) as typeof real, () => assert.throws(add));
      }
      if (how === "board.last failing") {
        // Never a card on board.md that board.last lacks: board.last comes first, so board.md was not written.
        assert.equal(read(file).cards.some((c) => c.card.title === "New card"), false, how);
        continue;
      }
      withoutCard(file, "New card");
      assert.deepEqual(found(file), ["New card"], how);
    }
  });

  it("counts no card the desk itself deleted as taken away by hand when that write's history line failed", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    withFsMock("openSync", historyFull(dir), () => assert.throws(() => changeBoard(root, "shop", (parsed) => removeSeen(parsed, { card: "Old drawer", from: "Done" }, () => running())), /history\.jsonl could not be/));
    assert.deepEqual(found(file), []);
    // A hand edit after it: only the card it took away is lost.
    withoutCard(file, "Coupon field");
    assert.deepEqual(found(file), ["Coupon field"]);
    const store = new Store(tempHome());
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), { lost: (l, back) => store.keepBoardLosses(l, back) });
    assert.deepEqual(store.boardLosses([]).losses.map((l) => l.title), ["Coupon field"]);
  });

  it("keeps writing a board with no card lost by hand while the store's file is broken; refuses, writing nothing, one with such a card until the file is fixed, the card shown all along", () => {
    const { root, dir, file } = handBoard(SHOP);
    const store = new Store(tempHome());
    fs.mkdirSync(path.dirname(store.paths.boardLosses), { recursive: true });
    fs.writeFileSync(store.paths.boardLosses, "{ not json");
    const keep = { lost: (l: readonly BoardLoss[], back: BoardBack) => store.keepBoardLosses(l, back) };
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"), keep);
    const id = idOf(file, "Coupon field");
    withoutCard(file, "Coupon field");
    const files = tree(dir);
    assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), keep), (e: unknown) => e instanceof Error && e.message.includes(`taking away #${id} "Coupon field", and the desk could not keep them until the developer answers (the cards hand edits took off the boards were not changed: `) && e.message.includes("so nothing was written"));
    assert.deepEqual(tree(dir), files, "nothing written");
    assert.deepEqual(found(file), ["Coupon field"]);
    process.env.AGENT_DESK_BOARDS = root;
    const problems: string[] = [];
    const board = deskBoards([], problems, store.boardLosses(problems)).find((b) => b.project === "shop");
    assert.ok(board !== undefined && "lost" in board);
    assert.deepEqual(board.lost.map((l) => l.id), [id], "shown on the desk from the board's files");
    assert.equal(problems.length, 1, "the store's file said broken");
    assert.match(problems[0] ?? "", /removed, which forgets the notices it held$/);
    fs.rmSync(store.paths.boardLosses);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), keep);
    assert.deepEqual(store.boardLosses([]).losses.map((l) => [l.id, l.lines]), [[id, `- Coupon field #${id}`]]);
    assert.deepEqual(found(file), []);
  });
});

describe("what the fifth review of the ids found", () => {
  let saved: string | undefined;
  beforeEach(() => (saved = process.env.AGENT_DESK_BOARDS));
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });
  const lineOf = (file: string, title: string): string => {
    const line = new RegExp(`^- ${title} #[0-9a-f]{6}$`, "m").exec(fs.readFileSync(file, "utf8"))?.[0];
    assert.ok(line !== undefined, `${title} has a line with an id`);
    return line;
  };

  it("shows no card as taken away to a desk reading while a write is between its renames, also after a write whose history line failed", () => {
    for (const before of ["a whole write", "a write whose history line failed"] as const) {
      const { root, dir, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      if (before === "a write whose history line failed") withFsMock("openSync", historyFull(dir), () => assert.throws(() => changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo")), /history\.jsonl could not be/));
      const seen: string[][] = [];
      const last = path.join(dir, "board.last");
      withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === last || String(to) === file) seen.push(found(file));
        real(from, to);
        if (String(to) === last) seen.push(found(file));
      }) as typeof real, () => changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "New card", column: "Todo" }), { lost: () => {} }));
      assert.deepEqual(seen, [[], [], []], `after ${before}: before board.last, between the two renames, before board.md`);
    }
  });

  it("shows and keeps no card as taken away after a crash between board.last's rename and board.md's, a hand card the crashed write gave an id included", () => {
    for (const hand of [false, true]) {
      const { root, dir, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      if (hand) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Done\n", "## Done\n- Hand card\n"));
      crashedWrite(root, "before-board", "New card");
      const last = fs.readFileSync(path.join(dir, "board.last"), "utf8");
      assert.match(last, /^- New card #[0-9a-f]{6}$/m, "board.last is the crashed write's text");
      if (hand) assert.match(last, /^- Hand card #[0-9a-f]{6}$/m);
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), /New card/, "board.md is the text before it");
      assert.deepEqual(found(file), [], `hand card: ${hand}`);
      const store = new Store(tempHome());
      assert.deepEqual(shown(root, store).lost, []);
      let kept: readonly BoardLoss[] | undefined;
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Old drawer", "Todo"), { lost: (l, back) => {
        kept = l;
        store.keepBoardLosses(l, back);
      } });
      assert.deepEqual(kept, []);
      assert.deepEqual([found(file), store.boardLosses([]).losses], [[], []]);
      assert.equal(history(dir).filter((e) => "outside" in e.by).length, hand ? 1 : 0, "only the hand card's edit is a change from outside");
      assert.deepEqual(read(file).cards.filter((c) => c.card.title === "Hand card").map((c) => c.card.id !== undefined), hand ? [true] : []);
      assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "the dead writer's temp files are gone once a write follows");
      assert.equal(fs.readFileSync(path.join(dir, "board.last"), "utf8"), fs.readFileSync(file, "utf8"));
    }
  });

  it("finds a card a crashed write put on board.md and a hand then took away, even back to the very text before that write, and any older card a hand took away after a crash before board.md", () => {
    {
      const { root, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      const before = fs.readFileSync(file, "utf8");
      crashedWrite(root, "after-board", "New card");
      withoutCard(file, "New card");
      assert.equal(fs.readFileSync(file, "utf8"), before, "the hand put back the text before the crashed write");
      assert.deepEqual(found(file), ["New card"]);
      const store = new Store(tempHome());
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Old drawer", "Todo"), { lost: (l, back) => store.keepBoardLosses(l, back) });
      assert.deepEqual(store.boardLosses([]).losses.map((l) => l.title), ["New card"]);
    }
    {
      const { root, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      crashedWrite(root, "before-board", "New card");
      withoutCard(file, "Coupon field");
      // Never missed; what board.md held before the hand changed it is not known here, so the crashed write's card shows too (docs/board.md › Writing).
      assert.ok(found(file).includes("Coupon field"), found(file).join());
    }
  });

  it("ends a kept loss once its card is back, so a later delete of it on the desk, or its archive, restore and delete, shows no old notice", () => {
    for (const how of ["delete", "archive, restore, delete"] as const) {
      const { root, file } = handBoard(SHOP);
      const store = new Store(tempHome());
      const keep = { lost: (l: readonly BoardLoss[], back: BoardBack) => store.keepBoardLosses(l, back) };
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"), keep);
      const line = lineOf(file, "Coupon field");
      withoutCard(file, "Coupon field");
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), keep);
      assert.deepEqual(store.boardLosses([]).losses.map((l) => l.title), ["Coupon field"]);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Done\n", `## Done\n${line}\n`));
      assert.deepEqual(shown(root, store).lost, [], "back by hand");
      const remove = () => changeBoard(root, "shop", (parsed) => removeSeen(parsed, { card: "Coupon field", from: "Done" }, () => running()), keep);
      if (how === "delete") remove();
      else {
        changeBoard(root, "shop", (parsed, archive) => archiveSeen(parsed, archive(), { card: "Coupon field", from: "Done" }, () => running()), keep);
        changeBoard(root, "shop", (parsed, archive) => {
          const archived = archive();
          const at = archived.cards.findIndex((c) => c.card.title === "Coupon field");
          const card = archived.cards[at];
          assert.ok(card !== undefined);
          return restoreSeen(parsed, archived, { card: "Coupon field", at, sha: cardSha(archived, card) });
        }, keep);
        remove();
      }
      assert.deepEqual([shown(root, store).lost, store.boardLosses([]).losses], [[], []], how);
    }
  });

  it("counts a card as taken away when a hand edit removes every card carrying its id, twins included, keeping each one's lines", () => {
    const { root, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const id = idOf(file, "Coupon field");
    const line = lineOf(file, "Coupon field");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(line, `${line}\n- Coupon copy #${id}`));
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), { lost: () => {} });
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.startsWith("- Coupon")).join("\n"));
    assert.deepEqual(found(file), ["Coupon field"]);
    let kept: readonly BoardLoss[] = [];
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"), { lost: (l) => (kept = l) });
    assert.deepEqual(kept.map((l) => [l.id, l.title, l.column, l.lines]), [[id, "Coupon field", "Todo", `${line}\n- Coupon copy #${id}`]]);
  });
});

describe("what the sixth review of the ids found", () => {
  it("finds a card a write added after recording a hand edit, once a stale save puts back the hand's text, whatever stopped that write after board.md", () => {
    for (const how of ["a crash right after board.md", "its history line failing"] as const) {
      const { root, dir, file } = handBoard(SHOP);
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
      withoutCard(file, "Old drawer");
      const hand = fs.readFileSync(file, "utf8");
      if (how === "a crash right after board.md") crashedWrite(root, "after-board", "New card");
      // The first append is the write's outside line for the hand edit, the second its own line.
      else withFsMock("openSync", historyFull(dir, 1), () => assert.throws(() => changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "New card", column: "Todo" }), { lost: () => {} }), /history\.jsonl could not be/));
      assert.match(fs.readFileSync(file, "utf8"), /^- New card #[0-9a-f]{6}$/m, how);
      assert.ok("outside" in (history(dir).at(-1)?.by ?? {}), `${how}: the last line is the outside line`);
      assert.deepEqual(found(file), [], `${how}: no hand change yet`);
      fs.writeFileSync(file, hand);
      assert.deepEqual(found(file), ["New card"], how);
      let kept: readonly BoardLoss[] = [];
      changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Todo"), { lost: (l) => (kept = l) });
      assert.deepEqual(kept.map((l) => l.title), ["New card"], how);
    }
  });

  it("finds a hand putting back the text before a write that wrote what a dead writer's young temp file held, its history line failing", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const before = fs.readFileSync(file, "utf8");
    crashedWrite(root, "before-board", "New card");
    const crashed = fs.readFileSync(path.join(dir, "board.last"), "utf8");
    // A retry within the minute after which a write removes a dead writer's temp files.
    for (const name of fs.readdirSync(dir)) if (name.endsWith(".tmp")) fs.utimesSync(path.join(dir, name), new Date(), new Date());
    assert.deepEqual(boardTemps(dir), [crashed]);
    withFsMock("openSync", historyFull(dir), () => assert.throws(() => changeBoard(root, "shop", () => ({ changed: true, text: crashed, what: "the crashed change again" }), { lost: () => {} }), /history\.jsonl could not be/));
    assert.equal(fs.readFileSync(file, "utf8"), crashed);
    assert.deepEqual(boardTemps(dir), [], "no temp file holds the text board.md now is");
    fs.writeFileSync(file, before);
    assert.deepEqual(found(file), ["New card"]);
  });

  it("keeps telling board.md from a dead writer's temp file it removed when it writes that same text and board.md's rename fails", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    crashedWrite(root, "before-board", "New card");
    const crashed = fs.readFileSync(path.join(dir, "board.last"), "utf8");
    for (const name of fs.readdirSync(dir)) if (name.endsWith(".tmp")) fs.utimesSync(path.join(dir, name), new Date(), new Date());
    withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file) throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      real(from, to);
    }) as typeof real, () => assert.throws(() => changeBoard(root, "shop", () => ({ changed: true, text: crashed, what: "the crashed change again" }), { lost: () => {} }), /EIO/));
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /New card/, "board.md is the text before");
    assert.deepEqual(boardTemps(dir), [crashed], "this write's temp file stands for the dead one it removed");
    assert.deepEqual(found(file), []);
  });

  it("leaves board.md's temp file when board.md's rename fails and board.last cannot be put back, saying so, no card shown as taken away", () => {
    const { root, dir, file } = handBoard(SHOP);
    changeBoard(root, "shop", (parsed) => moveCard(parsed, "Saved cards", "Done"));
    const last = path.join(dir, "board.last");
    let renames = 0;
    withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file || (String(to) === last && renames++ > 0)) throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      real(from, to);
    }) as typeof real, () => assert.throws(() => changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "New card", column: "Todo" }), { lost: () => {} }), (e: unknown) => e instanceof Error && e.message.startsWith("EIO: i/o error, rename; also, board.last could not be put back as it was (EIO: i/o error, rename), so if board.md is changed by hand before the next write, a card this write would have added may be shown on the desk as taken away")));
    const written = fs.readFileSync(last, "utf8");
    assert.match(written, /^- New card #[0-9a-f]{6}$/m, "board.last is the write's text");
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /New card/, "board.md is the text before");
    assert.deepEqual(boardTemps(dir), [written]);
    assert.deepEqual(found(file), []);
  });

  it("lets a store's file of losses that cannot be read at all fail a write with no card to keep; one that does not parse is left to the desk's state", () => {
    const store = new Store(tempHome());
    fs.mkdirSync(store.paths.boardLosses, { recursive: true });
    assert.throws(() => store.keepBoardLosses([], { project: "shop", ids: new Set() }), /EISDIR: illegal operation on a directory/);
    fs.rmdirSync(store.paths.boardLosses);
    fs.writeFileSync(store.paths.boardLosses, "{ not json");
    store.keepBoardLosses([], { project: "shop", ids: new Set() });
  });
});
