import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { addCard, AmbiguousName, type ArchiveChange, archiveSeen, BOARD_MAX_CHARS, BoardChanged, CardLocked, cardSha, type ParsedBoard, parseBoard, restoreBoard, restoreSeen, TitleTaken, UnknownName } from "../src/board/board.ts";
import { BOARD_OUTSIDE_KEPT, type BoardOperation, type BoardWriteOptions, changeBoard, cutMarks, type HistoryEntry, loadArchive } from "../src/board/file.ts";
import { InputError } from "../src/core/check.ts";
import type { BoardLoss } from "../src/core/model.ts";
import { running, tempHome, tree, whatWithoutIds, withFsMock, withoutIds } from "./helpers.ts";

const CLI = path.join(import.meta.dirname, "..", "src", "cli", "main.ts");
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");
const exec = promisify(execFile);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** No session runs: a card's lock, if any, is of one that ended. */
const none = () => running();
const archive = (board: string, archived: string, card: string, rules: Parameters<typeof archiveSeen>[3] = none) => archiveSeen(parseBoard(board), parseBoard(archived), { card, from: "Done" }, rules);
/** The sha256 the archive's list gives its card at `at` (none there: one of no card). */
const seenSha = (parsed: ParsedBoard, at: number) => {
  const card = parsed.cards[at];
  return card === undefined ? "0".repeat(64) : cardSha(parsed, card);
};
const listedSha = (archived: string, at: number) => seenSha(parseBoard(archived), at);
/** A restore as the page asks it, of the card it listed at `at` in `archived` unless `sha` says another. */
const restore = (board: string, archived: string, card: string, at: number, sha = listedSha(archived, at)) => restoreSeen(parseBoard(board), parseBoard(archived), { card, at, sha });
/** The two texts a change of both files writes. */
const texts = (change: ArchiveChange) => [change.text, change.archive];

describe("a card archived and restored", () => {
  const CART = "- Old cart (4f2a9c1)\n  - [x] Drawer\n  - [ ] Copy\n  waits: nothing now\n\tkept as written  \n\n  [[docs/cart.md]]\n";
  const BOARD = `# shop\n\n## Doing\n- Pay [lock] s1\n\n## Done\n${CART}- Prices\n`;

  it("takes a Done card's lines, as written, to the end of the archive, and nothing else from the board", () => {
    const first = archive(BOARD, "", "Old cart (4f2a9c1)");
    assert.deepEqual(texts(first), ["# shop\n\n## Doing\n- Pay [lock] s1\n\n## Done\n- Prices\n", `## Done\n${CART}`], "its subtasks, waits line, notes, links and the blank line within it; an archive that was not there starts with its column");
    assert.deepEqual([first.what, first.card, first.from, first.to, first.held], ['archive "Old cart (4f2a9c1)" from Done', "Old cart (4f2a9c1)", "Done", undefined, undefined]);
    assert.deepEqual(parseBoard(first.archive).cards.map((c) => [c.column, c.card.subtasks, c.card.waits, c.card.links, c.card.notes]), [["Done", [{ text: "Drawer", done: true }, { text: "Copy", done: false }], "nothing now", ["docs/cart.md"], ["kept as written"]]], "the archive reads as a board");
    const second = archive(first.text, first.archive, "Prices");
    assert.deepEqual(texts(second), ["# shop\n\n## Doing\n- Pay [lock] s1\n\n## Done\n", `## Done\n${CART}- Prices\n`], "the only card of Done leaves its column empty, and goes after the archive's last card");
  });

  it("keeps each line's own ending, a BOM and a missing final newline, in both files", () => {
    // The last card of a CRLF board without a final newline: its last line takes an ending in the archive, which takes the board's.
    const crlf = archive("\u{FEFF}# shop\r\n\r\n## Todo\r\n- A\r\n\r\n## Done\r\n- First\r\n- Last\r\n  note", "", "Last");
    assert.deepEqual(texts(crlf), ["\u{FEFF}# shop\r\n\r\n## Todo\r\n- A\r\n\r\n## Done\r\n- First", "## Done\r\n- Last\r\n  note\r\n"]);
    assert.deepEqual(texts(archive("## Done\n- Only", "", "Only")), ["## Done", "## Done\n- Only\n"], "the board still without a final newline");
    // An archive as written by hand: its BOM, its endings and its missing final newline stay, the card's lines keep theirs.
    assert.deepEqual(texts(archive("## Done\n- Y\n  n\n", "\u{FEFF}## Done\r\n- X", "Y")), ["## Done\n", "\u{FEFF}## Done\r\n- X\r\n- Y\n  n"]);
    // The blank line that parted it from its neighbour leaves the board with it, and one parts it in an archive whose cards are parted.
    assert.deepEqual(texts(archive("## Done\n- A\n\n- B\n\n- C\n", "## Done\n- X\n\n- Y\n", "B")), ["## Done\n- A\n\n- C\n", "## Done\n- X\n\n- Y\n\n- B\n"]);
    // An archive without the column gets it, as a board does.
    assert.equal(archive("## Done\n- C\n", "## Todo\n- T\n", "C").archive, "## Todo\n- T\n\n## Done\n- C\n");
  });

  it("keeps several archived cards of one title, each where it was archived", () => {
    const weekly = "## Done\n- Weekly report\n  - [ ] week 2\n";
    const twice = archive(weekly, "## Done\n- Weekly report\n  - [x] week 1\n- Other\n", "Weekly report");
    assert.deepEqual(texts(twice), ["## Done\n", "## Done\n- Weekly report\n  - [x] week 1\n- Other\n- Weekly report\n  - [ ] week 2\n"]);
  });

  it("archives a card as written, the lock of a session that ended and a title no command would add included", () => {
    const held = archive("## Done\n- Held [lock] s9\n- Tab\there " + "x".repeat(400) + "\n", "", "Held");
    assert.deepEqual([held.archive, held.held], ["## Done\n- Held [lock] s9\n", "s9"], "its line byte for byte, and whose lock it carried said");
    const long = `Tab\there ${"x".repeat(400)}`;
    const gone = archive(held.text, held.archive, long);
    assert.equal(gone.archive, `## Done\n- Held [lock] s9\n- ${long}\n`);
    const back = restore(gone.text, gone.archive, long, 1);
    assert.deepEqual(texts(back), [`## Done\n- ${long}\n`, "## Done\n- Held [lock] s9\n"], "and restored as written");
  });

  it("refuses a card a running session holds, one not in Done as the page saw it, an unknown one and twins", () => {
    const board = "## Todo\n- Search\n\n## Done\n- Held [lock] s9\n- Free\n- Twin\n- Twin\n";
    assert.throws(() => archive(board, "", "Held", () => running("s9")), (e: unknown) => e instanceof CardLocked && e.holder === "s9" && e.message === '"Held" is locked by session s9, which is still running');
    assert.throws(() => archive(board, "", "Held", () => ({ live: new Set(["s10"]), holder: (lock) => (lock === "s9" ? "s10" : lock) })), (e: unknown) => e instanceof CardLocked && e.message === '"Held" is locked by session s10 (taken as s9), which is still running');
    assert.equal(archive(board, "", "Held", () => running("s1")).archive, "## Done\n- Held [lock] s9\n", "another session running does not keep it");
    // The rules are read only for a card that carries a lock: unreadable, they refuse the card someone may hold, never one nobody can.
    const unread = (): never => assert.fail("the sessions cannot be read");
    assert.equal(archive(board, "", "Free", unread).archive, "## Done\n- Free\n");
    assert.throws(() => archive(board, "", "Held", unread), /the sessions cannot be read/);
    assert.throws(() => archive(board, "", "Search"), (e: unknown) => e instanceof BoardChanged && e.message === '"Search" is in Todo now, not Done: the board changed; look at it again');
    for (const card of ["Gone", "free", "Fre"]) assert.throws(() => archive(board, "", card), (e: unknown) => e instanceof UnknownName, card);
    assert.throws(() => archive(board, "", "Twin"), (e: unknown) => e instanceof AmbiguousName);
  });

  it("refuses an archive that would grow past what can be read back", () => {
    const full = `## Done\n- Big\n  ${"x".repeat(BOARD_MAX_CHARS - 21)}\n`;
    assert.equal(full.length, BOARD_MAX_CHARS - 4, "room for a card of 4 characters");
    assert.equal(archive("## Done\n- A\n", full, "A").archive.length, BOARD_MAX_CHARS, "up to the most a board may hold");
    assert.throws(() => archive("## Done\n- AB\n", full, "AB"), (e: unknown) => e instanceof InputError && e.message === `the archive would hold ${BOARD_MAX_CHARS + 1} characters, more than the ${BOARD_MAX_CHARS} it may, so nothing was written: move its oldest cards to another file, then do it again`);
  });

  it("restores an archived card, with its lines as written, to the end of Done", () => {
    const board = "# shop\n\n## Todo\n- A\n\n## Done\n- Prices\n";
    const back = restore(board, `## Done\n${CART}- Weekly\n`, "Old cart (4f2a9c1)", 0);
    assert.deepEqual(texts(back), [`# shop\n\n## Todo\n- A\n\n## Done\n- Prices\n${CART}`, "## Done\n- Weekly\n"]);
    assert.deepEqual([back.what, back.card, back.from, back.to], ['restore "Old cart (4f2a9c1)" to Done', "Old cart (4f2a9c1)", undefined, "Done"]);
    assert.deepEqual(texts(restore(back.text, back.archive, "Weekly", 0)), [`# shop\n\n## Todo\n- A\n\n## Done\n- Prices\n${CART}- Weekly\n`, "## Done\n"], "the archive's last card leaves its column, empty");
    // Its lines keep their endings; the archive keeps its BOM; a board without Done gets the column.
    assert.deepEqual(texts(restore("## Todo\n- A\n", "\u{FEFF}## Done\r\n- X\r\n  n\r\n- Y\r\n", "X", 0)), ["## Todo\n- A\n\n## Done\n- X\r\n  n\r\n", "\u{FEFF}## Done\r\n- Y\r\n"]);
    // Archived from the middle of Done, it comes back at its end.
    const gone = archive("## Done\n- A\n- B\n- C\n", "", "B");
    assert.equal(restore(gone.text, gone.archive, "B", 0).text, "## Done\n- A\n- C\n- B\n");
  });

  it("restores the card the page saw among several of one title, and refuses when the archive is no longer so", () => {
    const archived = "## Done\n- Weekly\n  - [x] week 1\n- Other\n- Weekly\n  - [ ] week 2\n";
    assert.deepEqual(texts(restore("## Done\n", archived, "Weekly", 2)), ["## Done\n- Weekly\n  - [ ] week 2\n", "## Done\n- Weekly\n  - [x] week 1\n- Other\n"]);
    assert.deepEqual(texts(restore("## Done\n", archived, "Weekly", 0)), ["## Done\n- Weekly\n  - [x] week 1\n", "## Done\n- Other\n- Weekly\n  - [ ] week 2\n"]);
    assert.throws(() => restore("## Done\n", archived, "Weekly", 1), (e: unknown) => e instanceof BoardChanged && e.message === '"Weekly" is no longer card 2 of the archive ("Other" is): the archive changed; look at it again');
    assert.throws(() => restore("## Done\n", archived, "Weekly", 3), (e: unknown) => e instanceof BoardChanged && e.message === '"Weekly" is no longer card 4 of the archive: the archive changed; look at it again');
    assert.throws(() => restore("## Done\n", archived, "weekly", 0), (e: unknown) => e instanceof BoardChanged, "its exact title");
    assert.throws(() => restore("## Done\n", "", "Weekly", 0), (e: unknown) => e instanceof BoardChanged, "no archive");
  });

  it("restores the very card the page listed among twins of its title, refusing it once another of that title took its place", () => {
    // Listed on two devices: one restores Z, then the other the first "Release notes" at the place it saw it.
    const listed = "## Done\n- Z\n- Release notes\n  - [x] v1\n- Release notes\n  - [ ] v2\n";
    const a = listedSha(listed, 1);
    assert.notEqual(a, listedSha(listed, 2), "twins of one title tell apart by their lines");
    const z = restore("## Done\n", listed, "Z", 0);
    assert.throws(() => restore(z.text, z.archive, "Release notes", 1, a), (e: unknown) => e instanceof BoardChanged && e.message === '"Release notes" is no longer card 2 of the archive (another card of that title is): the archive changed; look at it again');
    assert.deepEqual(texts(restore(z.text, z.archive, "Release notes", 0, a)), ["## Done\n- Z\n- Release notes\n  - [x] v1\n", "## Done\n- Release notes\n  - [ ] v2\n"], "listed again, the one it saw");
    assert.equal(listedSha("## Done\n- A\n  note\n\n", 0), listedSha("## Done\n- A\n  note\n- B\n", 0), "its lines only, not the blank ones after it");
  });

  it("refuses to restore a card whose title a card of the board carries, in any case and column", () => {
    const archived = "## Done\n- Weekly\n";
    for (const board of ["## Todo\n- weekly\n\n## Done\n", "## Done\n- Weekly\n", "## Doing\n- WEEKLY [lock] s1\n"]) {
      assert.throws(() => restore(board, archived, "Weekly", 0), (e: unknown) => e instanceof TitleTaken && /^a card titled "(weekly|Weekly|WEEKLY)" is already in (Todo|Done|Doing); a title names one card$/.test(e.message), board);
    }
  });
});

describe("board.md and archive.md written as one change", () => {
  const BOARD = "# shop\n\n## Doing\n\n## Waiting\n\n## Todo\n- Search\n\n## Done\n- Old cart\n- Prices\n";
  const LEFT = BOARD.replace("- Old cart\n", "");
  const ARCHIVED = "## Done\n- Old cart\n";
  const EIO = () => Object.assign(new Error("EIO: i/o error"), { code: "EIO" });

  /** A boards root of its own and the board of "shop" in it, written in this process: Search in Todo, Old cart and Prices in Done. */
  function shop() {
    const root = path.join(fs.realpathSync(tempHome()), "boards");
    const dir = path.join(root, "shop");
    const at = (name: string) => path.join(dir, name);
    // What a hand edit took away, kept as the desk's store would (Store.keepBoardLosses).
    const lost: BoardLoss[] = [];
    const write = (operation: BoardOperation, options?: BoardWriteOptions) => changeBoard(root, "shop", operation, { lost: (l) => lost.push(...l), ...options });
    write((p) => addCard(p, { title: "Search", column: "Todo" }));
    for (const title of ["Old cart", "Prices"]) write((p) => addCard(p, { title, column: "Done" }));
    const read = (name: string) => fs.readFileSync(at(name), "utf8");
    assert.ok(parseBoard(read("board.md")).cards.every((c) => c.card.id !== undefined), "every card was given an id");
    assert.equal(withoutIds(read("board.md")), BOARD);
    const history = (): HistoryEntry[] => read("history.jsonl").trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
    return {
      root,
      dir,
      at,
      write,
      read,
      /** The text of a file without the ids its cards were given. */
      plain: (name: string) => withoutIds(read(name)),
      history,
      whats: () => history().map((e) => whatWithoutIds(e.what)),
      archive: (card: string, options?: BoardWriteOptions) => write((p, archived) => archiveSeen(p, archived(), { card, from: "Done" }, none), options),
      restore: (card: string, n: number, options?: BoardWriteOptions) => write((p, archived) => restoreSeen(p, archived(), { card, at: n, sha: seenSha(archived(), n) }), options),
      /** A write that changes nothing: it only finishes what it finds. */
      nothing: () => write(() => ({ changed: false, why: "nothing to do" })),
      /** The titles each file holds. */
      cards: () => ["board.md", "archive.md"].map((name) => (fs.existsSync(at(name)) ? parseBoard(read(name)).cards.map((c) => c.card.title) : [])),
      /** The writer's state is whole: no note of a change under way, no temp file, board.last and the last line's `after` both board.md's. */
      settled: () => {
        assert.deepEqual(fs.readdirSync(dir).filter((n) => n === "archive.intent" || n.endsWith(".tmp")), [], "no note and no temp file left");
        assert.equal(read("board.last"), read("board.md"), "board.last is board.md");
        assert.equal(history().at(-1)?.after, sha(read("board.md")), "the last line's after is board.md's");
      },
    };
  }

  /**
   * renameSync failing with EIO at the rename onto `target`: before it (`done` false: a write that failed) or once it
   * was really made (`done` true: what a writer stopped right after it leaves). `order`: the files of the board's folder renamed onto, in order.
   */
  const failingAt = (target: string, done: boolean, order: string[] = []) => (real: typeof fs.renameSync) =>
    ((from: fs.PathLike, to: fs.PathLike) => {
      if (path.dirname(String(to)) === path.dirname(target)) order.push(path.basename(String(to)));
      if (String(to) !== target) return real(from, to);
      if (done) real(from, to);
      throw EIO();
    }) as typeof real;

  /**
   * `write` finds a change cut short (`what`, its note's text `note`) then a hand edit, and fails saying so: the card's
   * lines ("- Old cart") then the note are kept in a mark in outside/, which the history's last line names. `why`: the case.
   */
  const cutShort = (s: ReturnType<typeof shop>, write: () => unknown, what: string, note: string, why: string) =>
    assert.throws(write, (e: unknown) => {
      const [, mark] = /its lines, then the note, are in outside\/(cut-\d{8}T\d{9}Z-[0-9a-f]{8}\.md), and history\.jsonl says so/.exec(String(e)) ?? [];
      assert.equal(String(e), `Error: archive.intent was left by a change cut short, and board.md or archive.md was changed by hand since, so ${what} was not finished, and its card may now be in both board.md and archive.md or in neither; its lines, then the note, are in outside/${mark}, and history.jsonl says so. Only the developer puts this right, leaving the card in one file, from those lines if it is in neither, then removing that file, which the desk names until then: an AI session stops here and tells them, editing neither file. Nothing else was written: do it again once that is done`, why);
      const { cards } = (JSON.parse(note) as { first: { cards: string } }).first;
      assert.equal(withoutIds(cards), "- Old cart", `${why}: the card's lines, its id aside`);
      assert.ok(/ #[0-9a-f]{6}$/.test(cards), `${why}: with the id it was given`);
      assert.equal(s.read(`outside/${mark}`), `${cards}\n\n${note}`, `${why}: the card's lines and the note's text kept`);
      assert.deepEqual(cutMarks(s.at("board.md")), [s.at(`outside/${mark}`)], `${why}: the one mark`);
      assert.equal(s.whats().at(-1), `archive.intent was left by a change cut short, then board.md or archive.md was changed outside the board writer, so ${what} was not finished, and its card may now be in both board.md and archive.md or in neither; its lines, then the note, are in outside/${mark}`, why);
      return true;
    });

  it("writes both, each a plain 0600 file, with one history line, and tells what follows once both are written", () => {
    const s = shop();
    let seen: unknown;
    const out = s.archive("Old cart", {
      by: { desk: true },
      written: (change) => {
        seen = { files: [s.plain("board.md"), s.plain("archive.md")], note: fs.existsSync(s.at("archive.intent")), archive: "archive" in change && withoutIds(change.archive) };
      },
    });
    assert.deepEqual([s.plain("board.md"), s.plain("archive.md")], [LEFT, ARCHIVED]);
    assert.deepEqual(seen, { files: [LEFT, ARCHIVED], note: false, archive: ARCHIVED }, "what follows runs with both written and nothing left to finish");
    assert.equal(out.change.changed && out.change.what, 'archive "Old cart" from Done');
    assert.deepEqual([fs.statSync(s.at("archive.md")).mode & 0o777, fs.lstatSync(s.at("archive.md")).isFile(), fs.statSync(s.dir).mode & 0o777], [0o600, true, 0o700]);
    assert.deepEqual([s.history().at(-1)?.by, s.history().at(-1)?.what], [{ desk: true }, 'archive "Old cart" from Done']);
    s.settled();
    s.restore("Old cart", 0);
    assert.deepEqual([s.plain("board.md"), s.plain("archive.md")], [`${LEFT}- Old cart\n`, "## Done\n"]);
    assert.deepEqual(s.whats().slice(-2), ['archive "Old cart" from Done', 'restore "Old cart" to Done']);
    s.settled();
    assert.equal(loadArchive(s.at("board.md")).cards.length, 0);
  });

  it("writes first the file that gains the card, after the note of what the second write is, and board.last just before board.md", () => {
    const s = shop();
    const order: string[] = [];
    let noteMode = 0;
    withFsMock("renameSync", (real) => ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === s.at("archive.md")) noteMode = fs.statSync(s.at("archive.intent")).mode & 0o777;
      return failingAt(s.at("never"), false, order)(real)(from, to);
    }) as typeof real, () => void s.archive("Old cart"));
    assert.deepEqual(order, ["archive.intent", "archive.md", "board.last", "board.md"]);
    assert.equal(noteMode, 0o600, "the note is there, 0600, before the first write");
    order.length = 0;
    withFsMock("renameSync", failingAt(s.at("never"), false, order), () => void s.restore("Old cart", 0));
    assert.deepEqual(order, ["archive.intent", "board.last", "board.md", "archive.md"]);
  });

  it("leaves the card in both files when its writer stops between the two writes, and the next write finishes the change", () => {
    // Archive: archive.md written, board.md not. Restore: board.md written, archive.md not.
    for (const kind of ["archive", "restore"] as const) {
      const s = shop();
      if (kind === "restore") s.archive("Old cart");
      const lines = s.whats().length;
      const first = s.at(kind === "archive" ? "archive.md" : "board.md");
      let followed = false;
      withFsMock("renameSync", failingAt(first, true), () => {
        const options: BoardWriteOptions = { by: { desk: true }, written: () => (followed = true) };
        assert.throws(() => (kind === "archive" ? s.archive("Old cart", options) : s.restore("Old cart", 0, options)), /EIO/);
      });
      assert.deepEqual(s.cards(), kind === "archive" ? [["Search", "Old cart", "Prices"], ["Old cart"]] : [["Search", "Prices", "Old cart"], ["Old cart"]], `${kind}: the card is in both, never in neither`);
      assert.deepEqual([followed, s.whats().length, fs.existsSync(s.at("archive.intent"))], [false, lines, true], `${kind}: nothing followed, no history line, the note left`);
      // The next write, whatever it is, finishes it first: under the lock, then makes its own change on what that left.
      s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
      assert.deepEqual(s.cards(), kind === "archive" ? [["Search", "Next", "Prices"], ["Old cart"]] : [["Search", "Next", "Prices", "Old cart"], []], kind);
      const [finished, next] = s.history().slice(-2);
      assert.deepEqual([finished?.by, whatWithoutIds(finished?.what ?? ""), whatWithoutIds(next?.what ?? "")], [{ desk: true }, kind === "archive" ? 'archive "Old cart" from Done' : 'restore "Old cart" to Done', 'add "Next" to Todo'], `${kind}: its history line, as its writer would have written it, and no change from outside`);
      assert.equal(finished?.after, sha(s.read("board.md").replace(/- Next #[0-9a-f]{6}\n/, "")), `${kind}: its after is the board the change left`);
      assert.equal(s.whats().length, lines + 2);
      s.settled();
    }
  });

  it("says what a failed second write leaves, and a write that changes nothing finishes it", () => {
    for (const kind of ["archive", "restore"] as const) {
      const s = shop();
      if (kind === "restore") s.archive("Old cart");
      const lines = s.whats().length;
      const [first, second] = kind === "archive" ? ["archive.md", "board.md"] : ["board.md", "archive.md"];
      let followed = false;
      withFsMock("renameSync", failingAt(s.at(second ?? ""), false), () => {
        const options: BoardWriteOptions = { written: () => (followed = true) };
        assert.throws(() => (kind === "archive" ? s.archive("Old cart", options) : s.restore("Old cart", 0, options)), (e: unknown) => String(e) === `Error: ${first} was written (${kind === "archive" ? 'archive "Old cart" from Done' : 'restore "Old cart" to Done'}), but ${second} could not be (EIO: i/o error), so the card is in both until the next write of this board, which finishes the change as archive.intent says`);
      });
      assert.deepEqual([s.cards().map((c) => c.includes("Old cart")), followed, s.whats().length], [[true, true], false, lines], `${kind}: in both, nothing followed, no history line`);
      assert.deepEqual(fs.readdirSync(s.dir).filter((n) => n.endsWith(".tmp")), [], `${kind}: the temp file of the write that failed is gone`);
      assert.equal(s.nothing().change.changed, false);
      assert.deepEqual(s.cards().map((c) => c.includes("Old cart")), kind === "archive" ? [false, true] : [true, false], kind);
      assert.deepEqual([s.whats().length, s.whats().at(-1), s.history().at(-1)?.by], [lines + 1, kind === "archive" ? 'archive "Old cart" from Done' : 'restore "Old cart" to Done', { cli: true }]);
      s.settled();
      // Finished once: the next write finds nothing to finish, and records no change from outside.
      s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
      assert.deepEqual(s.whats().slice(lines + 1), ['add "Next" to Todo']);
    }
  });

  it("leaves both files as they are when the change it finds noted is whole, was never begun or met a hand edit, and says so loudly at a hand edit", () => {
    // Whole, its writer stopped right after the second write: only its history line is missing, board.last written just before board.md.
    const whole = shop();
    withFsMock("renameSync", failingAt(whole.at("board.md"), true), () => assert.throws(() => whole.archive("Old cart"), /EIO/));
    const written = [whole.plain("board.md"), whole.plain("archive.md")];
    assert.deepEqual(written, [LEFT, ARCHIVED]);
    assert.equal(whole.plain("board.last"), LEFT);
    whole.nothing();
    assert.deepEqual([whole.plain("board.md"), whole.plain("archive.md"), whole.whats().at(-1), whole.whats().length], [...written, 'archive "Old cart" from Done', 4]);
    whole.settled();

    // Whole and recorded, only the note left: the next write removes it and adds no second line.
    const noted = shop();
    let followed = false;
    withFsMock("rmSync", (real) => ((file: fs.PathLike, options?: fs.RmOptions) => {
      if (String(file) === noted.at("archive.intent")) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return real(file, options);
    }) as typeof real, () => {
      assert.throws(() => noted.archive("Old cart", { written: () => (followed = true) }), /^Error: board\.md and archive\.md were written \(archive "Old cart" from Done\), but what follows the write failed: archive\.intent could not be removed \(EACCES: permission denied\); the change it notes is whole, and the next write of this board removes it$/);
    });
    assert.deepEqual([followed, fs.existsSync(noted.at("archive.intent")), noted.whats().length, noted.plain("board.last")], [true, true, 4, LEFT], "what follows ran, and the history line and board.last were written all the same");
    noted.nothing();
    assert.equal(noted.whats().length, 4);
    noted.settled();

    // Never begun: the first write failed, so nothing changed and the note says nothing to finish.
    const never = shop();
    withFsMock("renameSync", failingAt(never.at("archive.md"), false), () => assert.throws(() => never.archive("Old cart"), /^Error: EIO: i\/o error$/));
    assert.deepEqual([never.plain("board.md"), fs.existsSync(never.at("archive.md")), fs.existsSync(never.at("archive.intent"))], [BOARD, false, true]);
    never.nothing();
    assert.deepEqual([never.plain("board.md"), fs.existsSync(never.at("archive.md")), never.whats().length], [BOARD, false, 3], "nothing written, no archive made");
    never.settled();

    // Stopped between the two writes, then either file changed by hand: neither is touched, the card may be in
    // both, so the note is kept in outside/, the history says so and the write that found it fails saying it.
    for (const edited of ["board.md", "archive.md"]) {
      const hand = shop();
      withFsMock("renameSync", failingAt(hand.at("archive.md"), true), () => assert.throws(() => hand.archive("Old cart"), /EIO/));
      const note = hand.read("archive.intent");
      fs.appendFileSync(hand.at(edited), "- By hand\n");
      const before = [hand.read("board.md"), hand.read("archive.md")];
      cutShort(hand, () => hand.write((p) => addCard(p, { title: "Next", column: "Todo" })), 'archive "Old cart" from Done', note, edited);
      assert.deepEqual([hand.read("board.md"), hand.read("archive.md")], before, `${edited}: left as found, the write that found it not made`);
      assert.deepEqual([fs.existsSync(hand.at("archive.intent")), hand.history().slice(3).map((e) => e.by)], [false, edited === "board.md" ? [{ outside: true }, { outside: true }] : [{ outside: true }]], `${edited}: the note removed; a hand edit of board.md recorded as any is, then the line saying the card may be in both`);
      assert.match(hand.whats()[3] ?? "", edited === "board.md" ? /^board\.md was changed outside the board writer; the text it replaced is in outside\// : /^archive\.intent was left/);
      // The board stays writable: the next write makes its change, recording no other change from outside.
      const lines = hand.whats().length;
      hand.write((p) => addCard(p, { title: "Next", column: "Todo" }));
      assert.deepEqual(hand.whats().slice(lines), ['add "Next" to Todo'], edited);
      hand.settled();
    }
  });

  it("says loudly, keeping the card's lines, a change found whole whose first file was put back by hand as it read it, the card then in neither", () => {
    for (const [kind, alsoSecond] of [["archive", false], ["restore", false], ["archive", true], ["restore", true]] as const) {
      const why = `${kind}${alsoSecond ? ", the second file edited too" : ""}`;
      const s = shop();
      if (kind === "restore") s.archive("Old cart");
      const [first, second] = kind === "archive" ? ["archive.md", "board.md"] : ["board.md", "archive.md"];
      const was = kind === "restore" ? s.read("board.md") : undefined;
      // Both written, its writer stopped before removing the note; then a stale editor buffer saves the first file as it was read.
      withFsMock("renameSync", failingAt(s.at(second), true), () => assert.throws(() => (kind === "archive" ? s.archive("Old cart") : s.restore("Old cart", 0)), /EIO/));
      const note = s.read("archive.intent");
      if (was === undefined) fs.rmSync(s.at(first));
      else fs.writeFileSync(s.at(first), was);
      // The second file edited too: neither as the change read it nor as it wrote it, so no state says the change never began.
      if (alsoSecond) fs.appendFileSync(s.at(second), "- By hand\n");
      assert.deepEqual(s.cards().map((c) => c.includes("Old cart")), [false, false], `${why}: the card is in neither file`);
      const what = kind === "archive" ? 'archive "Old cart" from Done' : 'restore "Old cart" to Done';
      cutShort(s, () => s.nothing(), what, note, why);
      assert.equal(fs.existsSync(s.at("archive.intent")), false, `${why}: the note removed, its text kept`);
      s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
      assert.equal(s.whats().at(-1), 'add "Next" to Todo', `${why}: the board stays writable`);
    }
  });

  it("never prunes the mark of a change cut short, the card's only copy when it is in neither file, however many texts outside/ keeps after it", () => {
    const s = shop();
    withFsMock("renameSync", failingAt(s.at("board.md"), true), () => assert.throws(() => s.archive("Old cart"), /EIO/));
    fs.rmSync(s.at("archive.md"));
    assert.throws(() => s.nothing(), /its lines, then the note, are in outside\/cut-/);
    const [mark] = cutMarks(s.at("board.md"));
    s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
    // Texts kept after the mark, later than it by their names, as many as outside/ keeps and more: pruning removes the oldest.
    const later = Array.from({ length: BOARD_OUTSIDE_KEPT + 5 }, (_, i) => `29990101T0000000${String(i).padStart(2, "0")}Z-0000beef.md`);
    for (const name of later) fs.writeFileSync(s.at(`outside/${name}`), name);
    fs.appendFileSync(s.at("board.md"), "- By hand\n");
    s.write((p) => addCard(p, { title: "Then", column: "Todo" }));
    const names = fs.readdirSync(s.at("outside"));
    assert.equal(names.filter((name) => /^\d/.test(name)).length, BOARD_OUTSIDE_KEPT, "outside/ pruned to what it keeps");
    assert.deepEqual(cutMarks(s.at("board.md")), [mark], "the mark kept");
    assert.match(fs.readFileSync(mark ?? "", "utf8"), /^- Old cart #[0-9a-f]{6}\n\n\{"what":"archive \\"Old cart\\" from Done"/, "its text as written");
  });

  it("sweeps from outside/ a dead writer's old temp files, of a text and of a mark, never a mark itself however old", () => {
    const s = shop();
    withFsMock("renameSync", failingAt(s.at("board.md"), true), () => assert.throws(() => s.archive("Old cart"), /EIO/));
    fs.rmSync(s.at("archive.md"));
    assert.throws(() => s.nothing(), /its lines, then the note, are in outside\/cut-/);
    const [mark] = cutMarks(s.at("board.md"));
    const text = fs.readFileSync(mark ?? "", "utf8");
    s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
    const old = new Date(Date.now() - 120_000);
    const temps = [`.${path.basename(mark ?? "")}.999999999.deadbeef.tmp`, ".20261215T000000000Z-0000beef.md.999999999.deadbeef.tmp"].map((name) => s.at(`outside/${name}`));
    for (const file of [...temps, mark ?? ""]) {
      if (file !== mark) fs.writeFileSync(file, "half a text");
      fs.utimesSync(file, old, old);
    }
    // A hand edit, then a write: keeping the text it replaced in outside/ sweeps the folder first.
    fs.appendFileSync(s.at("board.md"), "- By hand\n");
    s.write((p) => addCard(p, { title: "Then", column: "Todo" }));
    assert.match(s.whats().at(-2) ?? "", /^board\.md was changed outside the board writer; the text it replaced is in outside\/\d/, "a text kept, so the sweep ran");
    assert.deepEqual(temps.map((file) => fs.existsSync(file)), [false, false], "the dead writers' temp files removed");
    assert.deepEqual(cutMarks(s.at("board.md")), [mark], "the mark kept");
    assert.equal(fs.readFileSync(mark ?? "", "utf8"), text, "as written");
  });

  it("refuses a note it cannot read, saying what to do, writing nothing and keeping it", () => {
    const s = shop();
    withFsMock("renameSync", failingAt(s.at("archive.md"), true), () => assert.throws(() => s.archive("Old cart"), /EIO/));
    const note = JSON.parse(s.read("archive.intent")) as { what: string; by: unknown; first: { file: string; before: string; after: string; cards: string }; second: { file: string; before: string; after: string; text: string } };
    const left = s.read("board.md").replace(/- Old cart #[0-9a-f]{6}\n/, "");
    assert.equal(withoutIds(left), LEFT);
    assert.deepEqual([note.what, note.by, { ...note.first, cards: withoutIds(note.first.cards) }, { ...note.second, text: undefined }], ['archive "Old cart" from Done', { cli: true }, { file: "archive.md", before: sha(""), after: sha(s.read("archive.md")), cards: "- Old cart" }, { file: "board.md", before: sha(s.read("board.md")), after: sha(left), text: undefined }]);
    assert.ok(/^- Old cart #[0-9a-f]{6}$/.test(note.first.cards), "the card's lines carry its id");
    assert.equal(note.second.text, left);
    const REFUSED = (why: string) => new RegExp(`^InputError: archive\\.intent does not read as what a card going to archive\\.md or back had still to write \\(${why}\\), so nothing was written: see whether a card is in both board\\.md and archive\\.md, take it out of one by hand, then remove archive\\.intent$`);
    const cases: [string, string][] = [
      ["{ not json", ".+JSON.+"],
      ["[]", "archive\\.intent: .+"],
      [JSON.stringify({ ...note, what: "" }), "what: must not be empty"],
      [JSON.stringify({ ...note, by: { outside: true } }), "by: expected who wrote, .+"],
      [JSON.stringify({ ...note, first: { ...note.first, file: "history.jsonl" } }), "first\\.file: expected one of board\\.md, archive\\.md, got \"history\\.jsonl\""],
      [JSON.stringify({ ...note, first: { ...note.first, file: "board.md" } }), "first\\.file and second\\.file: expected board\\.md and archive\\.md, got board\\.md twice"],
      [JSON.stringify({ ...note, first: { ...note.first, after: "abc" } }), "first\\.after: expected a sha256, 64 lowercase hex characters, got \"abc\""],
      [JSON.stringify({ ...note, first: { ...note.first, before: undefined } }), "first\\.before: expected a sha256, 64 lowercase hex characters, got undefined"],
      [JSON.stringify({ ...note, first: { ...note.first, cards: undefined } }), "first\\.cards: expected text, got undefined"],
      [JSON.stringify({ ...note, first: { ...note.first, cards: " \n" } }), "first\\.cards: must not be empty"],
      [JSON.stringify({ ...note, second: { ...note.second, before: undefined } }), "second\\.before: .+"],
      [JSON.stringify({ ...note, second: { ...note.second, text: "## Done\n" } }), "second\\.text: not the text whose sha256 second\\.after is"],
    ];
    for (const [text, why] of cases) {
      fs.writeFileSync(s.at("archive.intent"), text);
      const before = tree(s.root);
      for (const write of [() => s.nothing(), () => s.write((p) => addCard(p, { title: "Next", column: "Todo" })), () => s.archive("Prices")]) assert.throws(write, REFUSED(why), text.slice(0, 60));
      assert.deepEqual(tree(s.root), before, `${text.slice(0, 60)}: nothing written, the note kept`);
    }
    // A link in its place is refused as every file of the board is.
    fs.rmSync(s.at("archive.intent"));
    const elsewhere = path.join(fs.realpathSync(tempHome()), "note");
    fs.writeFileSync(elsewhere, JSON.stringify(note));
    fs.symlinkSync(elsewhere, s.at("archive.intent"));
    assert.throws(() => s.nothing(), /^InputError: archive\.intent is a symbolic link; the desk writes it as a plain file while a card goes to archive\.md or back, so nothing was written: move it away, then see that no card is in both board\.md and archive\.md$/);
    assert.deepEqual([s.plain("board.md"), fs.readFileSync(elsewhere, "utf8")], [BOARD, JSON.stringify(note)]);
    // Removed by hand, the board is written again; the note as written is finished.
    fs.rmSync(s.at("archive.intent"));
    fs.writeFileSync(s.at("archive.intent"), JSON.stringify(note));
    s.nothing();
    assert.deepEqual(s.cards(), [["Search", "Prices"], ["Old cart"]]);
    s.settled();
  });

  it("refuses an archive.md that is a link or not a file, writing nothing through it, and leaves the board's other writes alone", () => {
    const s = shop();
    const elsewhere = path.join(fs.realpathSync(tempHome()), "theirs.md");
    fs.writeFileSync(elsewhere, "## Done\n- Theirs\n");
    fs.symlinkSync(elsewhere, s.at("archive.md"));
    const before = tree(s.root);
    assert.throws(() => s.archive("Old cart"), /^InputError: archive\.md is a symbolic link; an archive is a plain file, so put the file it points to in its place$/);
    assert.throws(() => s.restore("Theirs", 0), /^InputError: archive\.md is a symbolic link; /);
    assert.throws(() => loadArchive(s.at("board.md")), /^InputError: archive\.md is a symbolic link; /);
    assert.deepEqual([tree(s.root), fs.readFileSync(elsewhere, "utf8")], [before, "## Done\n- Theirs\n"], "nothing written, here or through the link");
    s.write((p) => addCard(p, { title: "Next", column: "Todo" }));
    assert.match(s.plain("board.md"), /- Search\n- Next\n/, "a write that does not read the archive goes through");
    fs.rmSync(s.at("archive.md"));
    fs.mkdirSync(s.at("archive.md"));
    assert.throws(() => s.archive("Old cart"), /^InputError: archive\.md is not a file; an archive is a plain file$/);
    fs.rmdirSync(s.at("archive.md"));
    // One that does not read as a board names its line, and nothing is written.
    fs.writeFileSync(s.at("archive.md"), "- A card before any column\n");
    const unread = tree(s.root);
    assert.throws(() => s.archive("Old cart"), /^BoardLineError: archive\.md line 1: a card before any column/);
    assert.deepEqual(tree(s.root), unread);
  });

  it("starts the change again when archive.md is saved by hand during it, losing neither", () => {
    const s = shop();
    let restats = 0;
    withFsMock("lstatSync", (real) => ((p: fs.PathLike, options?: unknown) => {
      if (p === s.at("archive.md") && restats++ === 0) fs.writeFileSync(s.at("archive.md"), "## Done\n- By hand\n");
      return real(p, options as never);
    }) as typeof real, () => void s.archive("Old cart"));
    assert.equal(restats, 2, "the change ran twice");
    assert.deepEqual([s.plain("board.md"), s.plain("archive.md")], [LEFT, "## Done\n- By hand\n- Old cart\n"]);
    assert.equal(s.whats().length, 4, "one history line");
    s.settled();
  });

  it("refuses, writing nothing, a change of both files that would not keep every card in one of them", () => {
    const s = shop();
    const both = (board: string, archived: string): BoardOperation => () => ({ ...restoreBoard(board, "a change that loses a card", {}), archive: archived });
    const before = tree(s.root);
    const cases: [string, string, string][] = [
      ["the card leaves the board and reaches no archive", LEFT, "## Done\n"],
      ["the card is copied, not moved", BOARD, ARCHIVED],
      ["another card arrives than the one that left", LEFT, "## Done\n- Prices\n"],
      ["nothing moves", BOARD, "## Done\n"],
      ["two cards leave, one arrives", "# shop\n\n## Todo\n- Search\n\n## Done\n", ARCHIVED],
    ];
    for (const [what, board, archived] of cases) assert.throws(() => s.write(both(board, archived)), /^Error: internal error of agent-desk board: a change that loses a card would not leave every card in board\.md or archive\.md, one gaining exactly the cards the other loses; both were left as they were/, what);
    assert.deepEqual(tree(s.root), before);
    // Cards going each way at once would leave one in neither file between the two writes.
    fs.writeFileSync(s.at("archive.md"), "## Done\n- Archived\n");
    const crossed = tree(s.root);
    assert.throws(() => s.write(both(`${LEFT}- Archived\n`, ARCHIVED)), /internal error of agent-desk board/);
    assert.deepEqual(tree(s.root), crossed);
  });

  it("refuses a change that would write a file larger than can be read back, by its bytes", () => {
    const s = shop();
    // Under the limit in characters, over it in bytes once the card is added.
    fs.writeFileSync(s.at("archive.md"), `## Done\n- Big\n  ${"é".repeat(524_279)}\n`);
    assert.equal(loadArchive(s.at("board.md")).cards.length, 1, "readable as it is");
    const before = tree(s.root);
    assert.throws(() => s.archive("Old cart"), /^InputError: archive\.md would be 1048\d{3} bytes, more than the 1048576 an archive may hold; move its oldest cards to another file$/);
    assert.deepEqual(tree(s.root), before);
  });

  it("removes the temp files a dead writer left of the archive and of its note", () => {
    const s = shop();
    const old = new Date(Date.now() - 120_000);
    const temps = [".archive.md.999999999.deadbeef.tmp", ".archive.intent.999999999.deadbeef.tmp"].map((name) => s.at(name));
    for (const temp of temps) {
      fs.writeFileSync(temp, "## Done\n- half a car");
      fs.utimesSync(temp, old, old);
    }
    s.archive("Old cart");
    assert.deepEqual(temps.map((temp) => fs.existsSync(temp)), [false, false]);
  });

  it("loses no card and keeps none twice when writers archive, restore, add and move at once", async () => {
    const home = tempHome();
    const boards = path.join(fs.realpathSync(tempHome()), "boards");
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_DESK_HOME: home, AGENT_DESK_BOARDS: boards, AGENT_DESK_SESSION: "" };
    const cli = (...args: string[]) => exec(process.execPath, [CLI, "board", ...args, "--project", "shop"], { env });
    const done = Array.from({ length: 12 }, (_, i) => `done ${i}`);
    const todo = Array.from({ length: 6 }, (_, i) => `todo ${i}`);
    for (const title of done) changeBoard(boards, "shop", (p) => addCard(p, { title, column: "Done" }));
    for (const title of todo) changeBoard(boards, "shop", (p) => addCard(p, { title, column: "Todo" }));
    const dir = path.join(boards, "shop");
    const worker = (task: string, count: number) => spawn(process.execPath, [WORKER, home, task, String(count)], { env, stdio: ["ignore", "ignore", "inherit"] });
    // Three writers archiving, one restoring, and the CLI adding cards and moving them to Done, all at once.
    const workers = [worker("board-archive", 8), worker("board-archive", 8), worker("board-archive", 8), worker("board-restore", 6)];
    const exits = Promise.all(workers.map(async (w) => (await once(w, "exit"))[0] as number));
    let busy = true;
    void exits.then(() => (busy = false));
    const commands = Promise.all([...todo.map((title) => cli("move", title, "Done")), ...Array.from({ length: 6 }, (_, i) => cli("add", `added ${i}`))]);
    let reads = 0;
    while (busy) {
      for (const name of ["board.md", "archive.md"]) if (fs.existsSync(path.join(dir, name))) parseBoard(fs.readFileSync(path.join(dir, name), "utf8"), `${name} read while written`);
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.deepEqual(await exits, [0, 0, 0, 0]);
    await commands;
    assert.ok(reads > 0);
    const read = (name: string) => parseBoard(fs.readFileSync(path.join(dir, name), "utf8")).cards.map((c) => c.card.title);
    const everywhere = [...read("board.md"), ...read("archive.md")];
    assert.deepEqual([...everywhere].sort(), [...done, ...todo, ...Array.from({ length: 6 }, (_, i) => `added ${i}`)].sort(), "every card is in one file, and in one only");
    assert.ok(read("archive.md").length > 0, "cards were archived");
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n === "archive.intent" || n.endsWith(".tmp")), []);
    const lines = fs.readFileSync(path.join(dir, "history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
    assert.deepEqual(lines.filter((e) => "outside" in e.by), [], "no write was taken for a change from outside");
    assert.equal(lines.at(-1)?.after, sha(fs.readFileSync(path.join(dir, "board.md"), "utf8")));
    const moved = lines.filter((e) => /^(archive|restore) /.test(e.what)).length;
    assert.ok(moved >= 12, `archives and restores each have their line (${moved})`);
  });
});
