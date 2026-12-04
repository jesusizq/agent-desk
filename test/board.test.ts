import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { addCard, addSubtask, BOARD_MAX_CHARS, boardText, CardLocked, emptyBoard, findCard, lockCard, moveCard, parseBoard, type ParsedBoard, tickSubtask } from "../src/board/board.ts";
import { BOARDS_ROOT_MARK, changeBoard, loadBoard } from "../src/board/file.ts";
import { Store } from "../src/store/store.ts";
import { gitIn, tempHome, withFsMock } from "./helpers.ts";

const CLI = path.join(import.meta.dirname, "..", "src", "cli", "main.ts");
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");
const exec = promisify(execFile);

const EXAMPLE = `# agent-desk

## Doing
- Questions survive later turns [lock] 5bae0093
  - [x] hold instead of dismiss
  - [ ] code review round 2
  [[docs/protocol.md]]

## Waiting
- Try feature/come-back for a few days
  waits: the owner decides whether to keep the branch

## Todo
- Board CLI (show, add, move, tick, lock)

## Done
- Tell sessions to end a decision as a question (cf647d1)
`;

/** A board as people leave it: text above the columns, a column's own lead, notes, blank lines, other bullets. */
const HAND_EDITED = `# shop
Cards for the shop; edit freely.

## Todo
What to pick next, most urgent first.

* Pay button
    - [ ] wire the API
      - [X] nested check, kept as written
    see the thread with design

  more notes after a blank line
- Search page

- Refunds
  [[docs/refunds.md]] [[docs/api.md]]


## Doing

## Done
- Old thing
`;

function changed(change: ReturnType<typeof addCard>): string {
  assert.ok(change.changed, `expected a change, got: ${change.changed ? "" : change.why}`);
  return change.text;
}

const apply = (text: string, op: (p: ParsedBoard) => ReturnType<typeof addCard>) => changed(op(parseBoard(text)));

describe("board format", () => {
  it("reads the example into its columns and cards, and writes it back as it was", () => {
    const parsed = parseBoard(EXAMPLE);
    assert.equal(boardText(parsed), EXAMPLE);
    assert.deepEqual(parsed.board, {
      title: "agent-desk",
      columns: [
        { name: "Doing", cards: [{ title: "Questions survive later turns", lock: "5bae0093", subtasks: [{ text: "hold instead of dismiss", done: true }, { text: "code review round 2", done: false }], links: ["docs/protocol.md"], notes: [] }] },
        { name: "Waiting", cards: [{ title: "Try feature/come-back for a few days", waits: "the owner decides whether to keep the branch", subtasks: [], links: [], notes: [] }] },
        { name: "Todo", cards: [{ title: "Board CLI (show, add, move, tick, lock)", subtasks: [], links: [], notes: [] }] },
        { name: "Done", cards: [{ title: "Tell sessions to end a decision as a question (cf647d1)", subtasks: [], links: [], notes: [] }] },
      ],
    });
  });

  it("keeps a hand-edited board's every line, its CRLF endings and a missing final newline", () => {
    const parsed = parseBoard(HAND_EDITED);
    assert.equal(boardText(parsed), HAND_EDITED);
    const todo = parsed.board.columns.find((c) => c.name === "Todo")?.cards ?? [];
    assert.deepEqual(todo.map((c) => c.title), ["Pay button", "Search page", "Refunds"]);
    assert.deepEqual(todo[0], {
      title: "Pay button",
      subtasks: [{ text: "wire the API", done: false }, { text: "nested check, kept as written", done: true }],
      links: [],
      notes: ["see the thread with design", "more notes after a blank line"],
    });
    assert.deepEqual(todo[2]?.links, ["docs/refunds.md", "docs/api.md"]);
    const crlf = HAND_EDITED.replace(/\n/g, "\r\n").replace(/\r\n$/, "");
    assert.equal(boardText(parseBoard(crlf)), crlf);
    const ticked = apply(crlf, (p) => tickSubtask(p, "pay", "wire", true));
    assert.equal(ticked, crlf.replace("    - [ ] wire the API", "    - [x] wire the API"));
  });

  it("changes only the lines an operation is about", () => {
    // The middle card leaves with the blank line after it; the column's lead, notes and gaps stay.
    const moved = apply(HAND_EDITED, (p) => moveCard(p, "search", "Doing"));
    assert.equal(moved, HAND_EDITED.replace("- Search page\n\n", "").replace("## Doing\n", "## Doing\n- Search page\n"));
    // A last card takes the blank lines that parted it from the card before; it goes after the column's last card.
    const last = apply(HAND_EDITED, (p) => moveCard(p, "refunds", "Done"));
    assert.equal(last, HAND_EDITED.replace("- Search page\n\n- Refunds\n  [[docs/refunds.md]] [[docs/api.md]]\n", "- Search page\n").replace("- Old thing\n", "- Old thing\n- Refunds\n  [[docs/refunds.md]] [[docs/api.md]]\n"));
    // Ticking changes only the box, keeping the indentation and bullet; locking keeps the card's bullet.
    const unticked = apply(HAND_EDITED, (p) => tickSubtask(p, "pay button", "nested", false));
    assert.equal(unticked, HAND_EDITED.replace("      - [X] nested", "      - [ ] nested"));
    const locked = apply(HAND_EDITED, (p) => lockCard(p, "pay", "s1"));
    assert.equal(locked, HAND_EDITED.replace("* Pay button\n", "* Pay button [lock] s1\n"));
    assert.equal(apply(locked, (p) => lockCard(p, "pay", "s1", { release: true })), HAND_EDITED);
    // A subtask goes after the card's last one, in the card's own indentation.
    const more = apply(HAND_EDITED, (p) => addSubtask(p, "pay", "test it"));
    assert.equal(more, HAND_EDITED.replace("kept as written\n", "kept as written\n    - [ ] test it\n"));
  });

  it("moves a card with its waits line, and adds a column the board lacks in its place", () => {
    const noWaiting = "# x\n\n## Doing\n- A\n  note\n\n## Todo\n- B\n";
    const moved = apply(noWaiting, (p) => moveCard(p, "a", "Waiting", "the owner"));
    assert.equal(moved, "# x\n\n## Doing\n\n## Waiting\n- A\n  waits: the owner\n  note\n\n## Todo\n- B\n");
    assert.equal(parseBoard(moved).board.columns[1]?.cards[0]?.waits, "the owner");
    const done = apply(noWaiting, (p) => moveCard(p, "B", "Done"));
    assert.equal(done, "# x\n\n## Doing\n- A\n  note\n\n## Todo\n\n## Done\n- B\n");
    const unchanged = moveCard(parseBoard(noWaiting), "a", "Doing");
    assert.deepEqual(unchanged, { changed: false, why: '"A" is already in Doing; nothing changed' });
    const rewaited = apply(moved, (p) => moveCard(p, "a", "Waiting", "the tests"));
    assert.equal(rewaited, moved.replace("waits: the owner", "waits: the tests"));
  });

  it("starts a new board with every column, and adds cards at the end of theirs", () => {
    let text = emptyBoard("shop");
    assert.equal(text, "# shop\n\n## Doing\n\n## Waiting\n\n## Todo\n\n## Done\n");
    text = apply(text, (p) => addCard(p, { title: "First", column: "Todo", subtasks: ["one", "two"] }));
    text = apply(text, (p) => addCard(p, { title: "Second", column: "Todo", waits: "nothing" }));
    assert.equal(text, "# shop\n\n## Doing\n\n## Waiting\n\n## Todo\n- First\n  - [ ] one\n  - [ ] two\n- Second\n  waits: nothing\n\n## Done\n");
  });

  it("names a card by its exact title in any case, else by the one title it begins, listing the candidates otherwise", () => {
    const p = parseBoard("## Todo\n- Board\n- Board CLI\n- Docs\n");
    assert.equal(findCard(p, "board").card.title, "Board");
    assert.equal(findCard(p, "BOARD c").card.title, "Board CLI");
    assert.equal(findCard(p, "do").card.title, "Docs");
    assert.throws(() => findCard(p, "bo"), /"bo" names more than one card: "Board" \(Todo\), "Board CLI" \(Todo\); give more of the title/);
    assert.throws(() => findCard(p, "zzz"), /no card titled or beginning "zzz"; there are: "Board" \(Todo\), "Board CLI" \(Todo\), "Docs" \(Todo\)/);
    assert.throws(() => findCard(parseBoard("## Todo\n- Same\n- same\n"), "same"), /names more than one card/);
    assert.throws(() => tickSubtask(parseBoard("## Todo\n- A\n  - [ ] x one\n  - [ ] x two\n"), "a", "x", true), /names more than one subtask of "A": "x one", "x two"/);
  });

  it("refuses titles that would not read back as written, and a second card of the same title", () => {
    const p = parseBoard(EXAMPLE);
    assert.throws(() => addCard(p, { title: "board cli (show, add, move, tick, lock)", column: "Todo" }), /already in Todo; a title names one card/);
    assert.throws(() => addCard(p, { title: "Fix [lock] parser", column: "Todo" }), /ends in "\[lock\]"/);
    assert.throws(() => addCard(p, { title: "[ ] looks like a subtask", column: "Todo" }), /begins like a subtask/);
    for (const title of ["--", "- -", "---", " -  - "]) assert.throws(() => addCard(p, { title, column: "Todo" }), /only dashes, so its line reads as a Markdown thematic break, not a card; reword it/, JSON.stringify(title));
    assert.match(changed(addCard(p, { title: "-", column: "Todo" })), /^- -$/m);
    assert.throws(() => addCard(p, { title: "two\nlines", column: "Todo" }), /one line/);
    assert.throws(() => addCard(p, { title: "x".repeat(301), column: "Todo" }), /longer than 300/);
    assert.throws(() => addCard(p, { title: "ok", column: "Todo", subtasks: [" "] }), /subtask: must not be empty/);
  });

  it("refuses to lock a card another session holds, unless forced", () => {
    const p = parseBoard(EXAMPLE);
    assert.throws(() => lockCard(p, "questions", "other"), (e: unknown) => e instanceof CardLocked && e.holder === "5bae0093" && /is locked by session 5bae0093/.test(e.message));
    assert.throws(() => lockCard(p, "questions", "other", { release: true }), CardLocked);
    assert.equal(apply(EXAMPLE, (b) => lockCard(b, "questions", "other", { force: true })), EXAMPLE.replace("[lock] 5bae0093", "[lock] other"));
    assert.deepEqual(lockCard(p, "questions", "5bae0093"), { changed: false, why: '"Questions survive later turns" is already locked by session 5bae0093; nothing changed' });
    assert.deepEqual(lockCard(p, "board", "s1", { release: true }), { changed: false, why: '"Board CLI (show, add, move, tick, lock)" is not locked; nothing changed' });
    assert.throws(() => lockCard(p, "board", "../x"), /session: expected an id/);
  });

  it("says which line it cannot place, and why, instead of dropping or rewriting it", () => {
    const cases: [string, RegExp][] = [
      ["# x\n- early card\n## Todo\n", /line 2: a card before any column/],
      ["## Todo\n- a\n## Backlog\n- b\n", /line 3: unknown column "Backlog": a board has the columns Doing, Waiting, Todo, Done/],
      ["## Todo\n- a\n## todo\n", /line 3: a second Todo column \(the first is at line 1\)/],
      ["## Todo\n- a\n  - [] x\n", /line 3: a subtask is written "- \[ \] what" or "- \[x\] what", got "- \[\] x"/],
      ["## Todo\n- a\n  - [y] x\n", /line 3: a subtask is written/],
      ["## Todo\n- a\n  - [x]x\n", /line 3: a subtask is written/],
      ["## Todo\n- a\n  - [ ]\n", /line 3: a subtask is written/],
      ["## Todo\n- [ ] not indented\n", /line 2: a subtask outside a card: indent it under its card/],
      ["## Todo\n  - [ ] before any card\n- a\n", /line 2: a subtask before the column's first card/],
      ["## Todo\n- a [lock] not.an.id\n", /line 2: "\[lock\]" is followed by the id of the session working the card .* got "not\.an\.id"/],
      ["## Todo\n- a [lock]\n", /line 2: "\[lock\]" is followed by the id/],
      ["## Todo\n- [lock] s1\n", /line 2: a card without a title/],
      ["## Todo\n-\n", /line 2: a card without a title/],
      ["## Todo\n- a\nloose text\n", /line 3: text after the card "a" that is not indented under it/],
      ["## Todo\n- a\n  waits: x\n  waits: y\n", /line 4: a second "waits:" line for the card "a" \(the first is at line 3\)/],
      ["## Todo\n- a\n  waits:  \n", /line 3: "waits:" without what the card waits for/],
    ];
    for (const [text, error] of cases) {
      assert.throws(() => parseBoard(text, "board.md"), (e: unknown) => e instanceof Error && error.test(e.message) && e.message.startsWith("board.md line") && e.message.endsWith("fix it by hand, then run the command again"), `${JSON.stringify(text)} should fail with ${error}`);
    }
    assert.throws(() => parseBoard(`## Todo\n${"- x\n".repeat(BOARD_MAX_CHARS / 4 + 1)}`), /more than the 1048576 a board may hold/);
  });

  it("adds a subtask after the last top-level one and the lines nested under it, in that one's indentation", () => {
    // The detail stays under "a"; it does not end up under the new subtask.
    assert.equal(apply("## Todo\n- Card\n  - [ ] a\n    detail about a\n", (p) => addSubtask(p, "card", "b")), "## Todo\n- Card\n  - [ ] a\n    detail about a\n  - [ ] b\n");
    // An odd first line's indentation is not the subtasks': "t" is a sibling of "s", not nested under it.
    assert.equal(apply("## Todo\n- A\n      code\n  - [ ] s\n", (p) => addSubtask(p, "a", "t")), "## Todo\n- A\n      code\n  - [ ] s\n  - [ ] t\n");
    // Nested subtasks and a later note: after the nested ones, before the note.
    assert.equal(apply("## Todo\n- A\n  - [ ] s\n    - [ ] deep\n\n      more of deep\n  note\n", (p) => addSubtask(p, "a", "t")), "## Todo\n- A\n  - [ ] s\n    - [ ] deep\n\n      more of deep\n  - [ ] t\n  note\n");
    // No subtask yet: at the card's end, in its least indentation; a new waits line likewise.
    assert.equal(apply("## Todo\n- A\n      code\n  note\n", (p) => addSubtask(p, "a", "t")), "## Todo\n- A\n      code\n  note\n  - [ ] t\n");
    assert.equal(apply("## Todo\n- A\n      code\n  note\n", (p) => moveCard(p, "a", "Todo", "x")), "## Todo\n- A\n  waits: x\n      code\n  note\n");
    assert.throws(() => addSubtask(parseBoard("## Todo\n- A\n  - [ ] Docs\n"), "a", "docs"), /"A" already has the subtask "Docs"; a subtask names one item of its card/);
    assert.throws(() => addCard(parseBoard(""), { title: "A", column: "Todo", subtasks: ["a", "A"] }), /subtask "A" is given twice/);
  });

  it("drops the waits line of a card leaving Waiting, unless one is given, and releases a card reaching Done", () => {
    const board = "## Doing\n\n## Waiting\n- A [lock] s1\n  waits: the owner\n  note\n\n## Done\n";
    assert.equal(apply(board, (p) => moveCard(p, "a", "Doing")), "## Doing\n- A [lock] s1\n  note\n\n## Waiting\n\n## Done\n");
    assert.equal(apply(board, (p) => moveCard(p, "a", "Doing", "the tests")), "## Doing\n- A [lock] s1\n  waits: the tests\n  note\n\n## Waiting\n\n## Done\n");
    const done = moveCard(parseBoard(board), "a", "Done");
    assert.deepEqual(done.changed && [done.what, done.text], ['move "A" to Done, its waits line "the owner" dropped, released from session s1', "## Doing\n\n## Waiting\n\n## Done\n- A\n  note\n"]);
    const doing = moveCard(parseBoard(board), "a", "Doing");
    assert.equal(doing.changed && doing.what, 'move "A" to Doing, its waits line "the owner" dropped');
    const kept = moveCard(parseBoard(board), "a", "Doing", "the tests");
    assert.equal(kept.changed && kept.what, 'move "A" to Doing');
    // A waits line outside Waiting stays when the card moves on.
    assert.equal(apply("## Todo\n- A\n  waits: x\n\n## Doing\n", (p) => moveCard(p, "a", "Doing")), "## Todo\n\n## Doing\n- A\n  waits: x\n");
  });

  it("keeps each line's own ending, a BOM and closing hashes; new lines take the ending most lines have", () => {
    const mixed = "# x\r\n\r\n## Todo ##\r\n- A\n- B\r\n";
    const parsed = parseBoard(mixed);
    assert.equal(boardText(parsed), mixed);
    assert.equal(parsed.board.columns[2]?.cards.length, 2);
    assert.equal(apply(mixed, (p) => addCard(p, { title: "C", column: "Todo" })), `${mixed}- C\r\n`);
    assert.equal(apply(mixed, (p) => lockCard(p, "a", "s1")), mixed.replace("- A\n", "- A [lock] s1\n"));
    const bom = "\uFEFF# x #\n\n## Todo\n- A\n";
    const read = parseBoard(bom);
    assert.equal(read.board.title, "x");
    assert.equal(boardText(read), bom);
    assert.equal(apply(bom, (p) => addCard(p, { title: "B", column: "Todo" })), `${bom}- B\n`);
  });

  it("reads a thematic break as text, never as a card", () => {
    const lead = "* * *\n# x\n\n## Todo\n- - -\n- A\n";
    assert.deepEqual(parseBoard(lead).board.columns[2]?.cards.map((c) => c.title), ["A"]);
    assert.throws(() => parseBoard("## Todo\n- A\n* * *\n"), /line 3: text after the card "A" that is not indented under it/);
  });

  it("refuses to drop the lock of a card whose title would then read as a thematic break", () => {
    const board = "## Doing\n- - - [lock] s1\n  note\n\n## Done\n- * * [lock] s1\n";
    const parsed = parseBoard(board);
    assert.deepEqual(parsed.cards.map((c) => [c.card.title, c.card.lock]), [["- -", "s1"], ["* *", "s1"]]);
    const breaks = /the card "- -" would be written "- - -", which reads as a Markdown thematic break, not a card; reword its title by hand/;
    assert.throws(() => lockCard(parsed, "- -", "s1", { release: true }), breaks);
    assert.throws(() => moveCard(parsed, "- -", "Done"), breaks);
    // A title of another character than the bullet's is a card: "- * *" is no thematic break.
    assert.match(changed(lockCard(parsed, "* *", "s1", { release: true })), /^- \* \*$/m);
  });

  it("parts a card added or moved into a column whose cards are parted by blank lines", () => {
    const board = "## Doing\n- X\n\n## Todo\n- A\n\n- B\n\n## Done\n";
    assert.equal(apply(board, (p) => moveCard(p, "x", "Todo")), "## Doing\n\n## Todo\n- A\n\n- B\n\n- X\n\n## Done\n");
    assert.equal(apply(board, (p) => addCard(p, { title: "C", column: "Todo" })), "## Doing\n- X\n\n## Todo\n- A\n\n- B\n\n- C\n\n## Done\n");
  });
});

/** A temp store with sessions s1 and s2, a temp boards root, and a git identity of the caller's own, which the desk's commits must not take. */
function deskEnv(extra: NodeJS.ProcessEnv = {}) {
  const home = tempHome();
  const store = new Store(home);
  for (const id of ["s1", "s2"]) store.upsertSession({ id, provider: "Test", project: { name: "shop", dir: "/work/shop" } });
  const boards = extra.AGENT_DESK_BOARDS ?? path.join(fs.realpathSync(tempHome()), "boards");
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_DESK_HOME: home, AGENT_DESK_BOARDS: boards, AGENT_DESK_SESSION: "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...extra };
  // The boards root as the desk makes it (its mark), for a test to put things in before the first write.
  const markRoot = () => {
    fs.mkdirSync(boards, { recursive: true });
    fs.writeFileSync(path.join(boards, BOARDS_ROOT_MARK), "");
  };
  const folder = (project = "shop") => {
    markRoot();
    fs.mkdirSync(path.join(boards, project), { recursive: true });
    return path.join(boards, project);
  };
  return { home, store, boards, env, markRoot, folder, file: (project = "shop") => path.join(boards, project, "board.md") };
}

async function cli(env: NodeJS.ProcessEnv, args: string[], cwd = process.cwd()): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await exec(process.execPath, [CLI, "board", ...args], { env, cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

/** `text` matched as it is, in a RegExp. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const subjects = (dir: string) => gitIn(dir, "log", "--format=%s").trimEnd().split("\n").reverse();

describe("board CLI", () => {
  it("adds, moves, ticks and locks, committing each write with what it did", async () => {
    const { env, file, boards } = deskEnv();
    const run = (...args: string[]) => cli(env, [...args, "--project", "shop"]);
    for (const args of [
      ["add", "Board CLI", "--subtask", "parser", "--subtask", "tests"],
      ["add", "Try the branch", "--column", "waiting", "--waits", "the owner decides"],
      ["move", "board", "Doing"],
      ["tick", "board", "pars"],
      ["add", "docs", "--to", "board cli"],
      ["lock", "board", "--session", "s1"],
    ]) {
      const out = await run(...args);
      assert.equal(out.code, 0, `${args.join(" ")}: ${out.stderr}`);
      assert.equal(out.stderr, "");
    }
    assert.equal(fs.readFileSync(file(), "utf8"), "# shop\n\n## Doing\n- Board CLI [lock] s1\n  - [x] parser\n  - [ ] tests\n  - [ ] docs\n\n## Waiting\n- Try the branch\n  waits: the owner decides\n\n## Todo\n\n## Done\n");
    assert.equal((fs.statSync(file()).mode & 0o777).toString(8), "600");
    const dir = path.join(boards, "shop");
    assert.deepEqual(subjects(dir), [
      'board(shop): add "Board CLI" to Todo',
      'board(shop): add "Try the branch" to Waiting',
      'board(shop): move "Board CLI" to Doing',
      'board(shop): tick "parser" on "Board CLI"',
      'board(shop): add subtask "docs" to "Board CLI"',
      'board(shop): lock "Board CLI" for session s1',
    ]);
    assert.equal(gitIn(dir, "status", "--porcelain"), "", "every write is committed");
    assert.equal(gitIn(dir, "config", "--local", "agentDesk.board"), "shop\n", "the repository is marked as the board's");

    // Nothing to change: said, nothing written or committed.
    const again = await run("tick", "board", "parser");
    assert.deepEqual([again.code, again.stdout], [0, '"parser" is already done; nothing changed\n']);
    assert.equal(subjects(dir).length, 6);

    const shown = await run("show");
    assert.equal(shown.code, 0, shown.stderr);
    assert.equal(shown.stdout, `Board of shop (${file()})\n\nDoing (1)\n- Board CLI · locked by s1 · 1/3 done\n    [x] parser\n    [ ] tests\n    [ ] docs\n\nWaiting (1)\n- Try the branch\n    waits: the owner decides\n\nTodo (0)\n\nDone (0)\n`);
    const json = JSON.parse((await run("show", "--json")).stdout) as { project: string; exists: boolean; columns: { name: string; cards: { title: string; lock?: string }[] }[] };
    assert.deepEqual([json.project, json.exists, json.columns.map((c) => c.cards.map((x) => x.title))], ["shop", true, [["Board CLI"], ["Try the branch"], [], []]]);
    assert.equal(json.columns[0]?.cards[0]?.lock, "s1");
  });

  it("finds the project of the current folder, a worktree's being its main checkout's", async () => {
    const { env, file } = deskEnv();
    const repo = path.join(fs.realpathSync(tempHome()), "shop");
    fs.mkdirSync(repo);
    gitIn(repo, "init", "-q", "-b", "main");
    gitIn(repo, "commit", "-q", "--allow-empty", "-m", "first");
    const worktree = path.join(repo, ".claude", "worktrees", "pay");
    gitIn(repo, "worktree", "add", "-q", "-b", "agent/pay", worktree);
    fs.mkdirSync(path.join(worktree, "src"));
    const out = await cli(env, ["add", "From a worktree"], path.join(worktree, "src"));
    assert.equal(out.code, 0, out.stderr);
    assert.match(fs.readFileSync(file(), "utf8"), /^- From a worktree$/m);
    assert.equal(gitIn(repo, "status", "--porcelain", "--", ":!.claude/worktrees"), "", "the project's own repository is not written to");
    assert.equal(gitIn(repo, "rev-list", "--count", "HEAD"), "1\n");

    const none = await cli(env, ["show"], fs.realpathSync(tempHome()));
    assert.equal(none.code, 0, none.stderr);
    assert.match(none.stdout, /^No board for agent-desk-test-\w+ yet \(.*board\.md\); agent-desk board add "<title>" starts it\.$/m);

    const bad = await cli(env, ["add", "x", "--project", "../escape"]);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /--project: expected a project name of letters, digits/);
    const spaced = path.join(fs.realpathSync(tempHome()), "my shop");
    fs.mkdirSync(spaced);
    const unnamed = await cli(env, ["add", "x"], spaced);
    assert.equal(unnamed.code, 2);
    assert.match(unnamed.stderr, /the project of .*my shop \(pass --project <name> to name it\): expected a project name/);
  });

  it("locks for the calling session, refusing a card another session holds unless --force", async () => {
    const { env, file } = deskEnv({ AGENT_DESK_SESSION: "s1" });
    const run = (...args: string[]) => cli(env, [...args, "--project", "shop"]);
    assert.equal((await run("add", "Pay button")).code, 0);
    assert.equal((await run("lock", "pay")).stdout, 'board(shop): lock "Pay button" for session s1\n');
    const before = fs.readFileSync(file(), "utf8");
    const refused = await run("lock", "pay", "--session", "s2");
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, /"Pay button" is locked by session s1; pass --force to take it over/);
    const notReleased = await run("lock", "pay", "--release", "--session", "s2");
    assert.equal(notReleased.code, 2);
    assert.equal(fs.readFileSync(file(), "utf8"), before);
    const forced = await run("lock", "pay", "--session", "s2", "--force");
    assert.equal(forced.stdout, 'board(shop): lock "Pay button" for session s2 (was s1)\n');
    assert.equal((await run("lock", "pay", "--release", "--session", "s2")).stdout, 'board(shop): release "Pay button"\n');
    assert.match(fs.readFileSync(file(), "utf8"), /^- Pay button$/m);
    const unknown = await run("lock", "pay", "--session", "nobody");
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /no session nobody in the store/);
  });

  it("keeps the write when git is missing, saying so on stderr and in the error log", async () => {
    const { env, file, store } = deskEnv({ PATH: "/nonexistent" });
    const out = await cli(env, ["add", "Without git", "--project", "shop"]);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.stdout, 'board(shop): add "Without git" to Todo\n');
    assert.match(out.stderr, /board add: .*board\.md was written, but its git commit failed; the file is the board, and the next write commits it too: git config --file .*\/shop\/\.git\/config agentDesk\.board shop in .* could not start \(ENOENT\): is git installed and on PATH\?/);
    assert.match(fs.readFileSync(file(), "utf8"), /^- Without git$/m);
    assert.match(store.errors.last(5).join("\n"), /cli board add: .*its git commit failed/);

    // Once the board has its repository, only git tells it from one that is not a board's: without git, nothing is written.
    assert.deepEqual((await cli({ ...env, PATH: process.env.PATH }, ["add", "With git", "--project", "shop"])).stderr, "");
    const before = fs.readFileSync(file(), "utf8");
    const unchecked = await cli(env, ["add", "Unchecked", "--project", "shop"]);
    assert.equal(unchecked.code, 1);
    assert.match(unchecked.stderr, /board of shop \(.*\/shop\/board\.md\): cannot tell whether .*\/shop\/\.git is the board's repository, so nothing was read or written: git config --local --get agentDesk\.board in .* could not start \(ENOENT\)/);
    assert.equal(fs.readFileSync(file(), "utf8"), before);
  });

  it("refuses to write a board it cannot read whole, leaving it as it was", async () => {
    const { env, file, folder } = deskEnv();
    folder();
    const broken = "# shop\n\n## Todo\n- A\nloose line\n";
    fs.writeFileSync(file(), broken);
    for (const args of [["show"], ["add", "B"], ["move", "a", "Done"]]) {
      const out = await cli(env, [...args, "--project", "shop"]);
      assert.equal(out.code, 2, args.join(" "));
      assert.match(out.stderr, /board\.md line 5: text after the card "A" that is not indented under it/);
    }
    assert.equal(fs.readFileSync(file(), "utf8"), broken);
    fs.writeFileSync(file(), broken.replace("loose line", "  loose line"));
    const missing = await cli(env, ["move", "nothing", "Done", "--project", "shop"]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /no card titled or beginning "nothing"; there are: "A" \(Todo\)/);
    const column = await cli(env, ["add", "C", "--column", "Later", "--project", "shop"]);
    assert.match(column.stderr, /--column: expected a column, one of Doing, Waiting, Todo, Done, got "Later"/);
  });

  it("survives a writer that died mid-write: its lock and temp file left behind", async () => {
    const { env, file, boards } = deskEnv();
    const run = (...args: string[]) => cli(env, [...args, "--project", "shop"]);
    assert.equal((await run("add", "A")).code, 0);
    const dir = path.dirname(file());
    // A dead writer's lock (its pid gone) and the temp files writers left: a dead one's, old and fresh, and a live one's.
    fs.writeFileSync(path.join(boards, ".shop.board.md.lock"), "999999999.dead");
    const temp = (pid: number, hex: string, old: boolean) => {
      const name = path.join(dir, `.board.md.${pid}.${hex}.tmp`);
      fs.writeFileSync(name, "## Garbage\n- half a car");
      if (old) fs.utimesSync(name, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
      return name;
    };
    const dead = temp(999999999, "deadbeef", true);
    const fresh = temp(999999999, "0000beef", false);
    const live = temp(process.pid, "1111beef", true);
    const other = path.join(dir, ".board.md.999999999.notours.tmp");
    fs.writeFileSync(other, "");
    fs.utimesSync(other, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    const out = await run("add", "B");
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(parseBoard(fs.readFileSync(file(), "utf8")).board.columns[2]?.cards.map((c) => c.title), ["A", "B"]);
    assert.equal(gitIn(path.join(boards, "shop"), "ls-files"), "board.md\n", "only the board is committed");
    assert.deepEqual([dead, fresh, live, other].map((f) => fs.existsSync(f)), [false, true, true, true], "only a dead writer's old temp file is removed");
  });

  it("leaves the board as it was when the write itself fails", { skip: process.getuid?.() === 0 ? "root writes into a read-only folder" : false }, async () => {
    const { env, file } = deskEnv();
    assert.equal((await cli(env, ["add", "A", "--project", "shop"])).code, 0);
    const before = fs.readFileSync(file(), "utf8");
    fs.chmodSync(path.dirname(file()), 0o500);
    try {
      const out = await cli(env, ["add", "B", "--project", "shop"]);
      assert.equal(out.code, 1);
      assert.match(out.stderr, /EACCES/);
    } finally {
      fs.chmodSync(path.dirname(file()), 0o700);
    }
    assert.equal(fs.readFileSync(file(), "utf8"), before);
  });

  it("loses no card when writers add at once, and the board always reads whole", async () => {
    const { env, file, boards, home } = deskEnv();
    // Eight CLI processes, one add each.
    const outs = await Promise.all(Array.from({ length: 8 }, (_, i) => cli(env, ["add", `cli ${i}`, "--project", "shop"])));
    for (const out of outs) assert.equal(out.code, 0, out.stderr);
    // Four writers adding ten cards each, read all the while.
    const workers = Array.from({ length: 4 }, () => spawn(process.execPath, [WORKER, home, "board-add", "10"], { env, stdio: ["ignore", "ignore", "inherit"] }));
    const exits = Promise.all(workers.map(async (w) => (await once(w, "exit"))[0] as number));
    let running = true;
    void exits.then(() => (running = false));
    let reads = 0;
    while (running) {
      const text = fs.readFileSync(file(), "utf8");
      parseBoard(text, "board read while written");
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.deepEqual(await exits, [0, 0, 0, 0]);
    assert.ok(reads > 0);
    const titles = parseBoard(fs.readFileSync(file(), "utf8")).board.columns[2]?.cards.map((c) => c.title) ?? [];
    assert.equal(titles.length, 48);
    assert.equal(new Set(titles).size, 48);
    for (let i = 0; i < 8; i++) assert.ok(titles.includes(`cli ${i}`));
    assert.equal(subjects(path.join(boards, "shop")).length, 48, "one commit per write");
  });

  it("commits in the board's own folder, never in a repository holding it, even when its .git is broken", async () => {
    const outer = path.join(fs.realpathSync(tempHome()), "outer");
    fs.mkdirSync(outer);
    gitIn(outer, "init", "-q", "-b", "main");
    const { env, folder } = deskEnv({ AGENT_DESK_BOARDS: path.join(outer, "boards") });
    const dir = folder();
    // An empty .git, as a git init stopped by the timeout may leave: git would look further up from it.
    fs.mkdirSync(path.join(dir, ".git"));
    const out = await cli(env, ["add", "A", "--project", "shop"]);
    assert.deepEqual([out.code, out.stderr], [0, ""]);
    assert.deepEqual(subjects(dir), ['board(shop): add "A" to Todo']);
    assert.throws(() => gitIn(outer, "rev-parse", "--verify", "-q", "HEAD"), "the enclosing repository has no commit");
    assert.equal(gitIn(dir, "config", "--local", "agentDesk.board"), "shop\n");
  });

  /** Someone else's repository with one commit, and what of it a stray write or commit would change. */
  function otherRepository(root = fs.realpathSync(tempHome())) {
    const dir = path.join(root, "other");
    fs.mkdirSync(dir);
    gitIn(dir, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "kept.txt"), "kept\n");
    gitIn(dir, "add", "kept.txt");
    gitIn(dir, "commit", "-qm", "theirs");
    const state = () => ({ head: gitIn(dir, "rev-parse", "HEAD"), index: fs.readFileSync(path.join(dir, ".git", "index")).toString("base64"), status: gitIn(dir, "status", "--porcelain"), files: fs.readdirSync(dir).sort() });
    return { dir, state };
  }

  const NOT_BOARD = "so it is not a board's folder and nothing was read or written: move it out of the boards root, or point AGENT_DESK_BOARDS at the boards root";
  const folderCases = {
    "a .git that is a gitfile": { what: "has a \\.git file, which git reads as a gitfile naming another repository", make: (dir: string, other: string) => {
      fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${path.join(other, ".git")}\n`);
    } },
    "a .git that is a symbolic link": { what: "has a \\.git that is a symbolic link, which git follows to the repository it points to", make: (dir: string, other: string) => {
      fs.symlinkSync(path.join(other, ".git"), path.join(dir, ".git"));
    } },
    "a .git folder whose commondir names another repository": { what: "has a \\.git folder with a commondir file, which makes git use another repository's objects, refs and config", make: (dir: string, other: string) => {
      fs.mkdirSync(path.join(dir, ".git"));
      fs.writeFileSync(path.join(dir, ".git", "commondir"), `${path.join(other, ".git")}\n`);
      fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    } },
  };
  for (const [kind, { what, make }] of Object.entries(folderCases)) {
    it(`refuses a board folder with ${kind}, writing nothing and committing in no other repository`, async () => {
      const other = otherRepository();
      const before = other.state();
      const { env, file, folder } = deskEnv();
      const dir = folder();
      make(dir, other.dir);
      const out = await cli(env, ["add", "A", "--project", "shop"]);
      assert.equal(out.code, 2, out.stderr);
      assert.equal(out.stdout, "");
      assert.match(out.stderr, new RegExp(`board of shop \\(${literal(file())}\\): ${literal(dir)} ${what}, ${literal(NOT_BOARD)}`));
      assert.equal(fs.existsSync(file()), false, "no board.md was written");
      assert.deepEqual(other.state(), before, "the other repository's HEAD, index, status and files are untouched");
    });
  }

  it("refuses a board folder that is a symbolic link, to a project's checkout or anywhere, reading and writing nothing", async () => {
    const other = otherRepository();
    fs.writeFileSync(path.join(other.dir, "board.md"), "## Todo\n- Theirs\n");
    gitIn(other.dir, "add", "board.md");
    gitIn(other.dir, "commit", "-qm", "their board");
    const before = other.state();
    const { env, file, markRoot } = deskEnv();
    const dir = path.dirname(file());
    markRoot();
    fs.symlinkSync(other.dir, dir);
    const linked = new RegExp(`board of shop \\(${literal(file())}\\): ${literal(dir)} is a symbolic link; a board's folder is a plain folder, so nothing was read or written: remove the link, and the next write makes the folder`);
    for (const args of [["add", "A"], ["show"]]) {
      const out = await cli(env, [...args, "--project", "shop"]);
      assert.deepEqual([out.code, out.stdout], [2, ""], args.join(" "));
      assert.match(out.stderr, linked);
    }
    assert.equal(fs.readFileSync(path.join(other.dir, "board.md"), "utf8"), "## Todo\n- Theirs\n");
    assert.deepEqual(other.state(), before, "the project's HEAD, index, status and files are untouched");
  });

  it("refuses a repository the desk did not make as a board's, or another board's", async () => {
    const { env, boards, markRoot } = deskEnv();
    markRoot();
    const other = otherRepository(boards);
    const before = other.state();
    for (const args of [["add", "A"], ["show"]]) {
      const out = await cli(env, [...args, "--project", "other"]);
      assert.deepEqual([out.code, out.stdout], [2, ""], args.join(" "));
      assert.match(out.stderr, new RegExp(`${literal(other.dir)} has a git repository not marked as a board's \\(no agentDesk\\.board in its config\\), ${literal(NOT_BOARD)}`));
    }
    assert.deepEqual(other.state(), before, "the project's HEAD, index, status and files are untouched");

    // A board's repository carries its own project: another project's folder is not taken for it.
    assert.equal((await cli(env, ["add", "A", "--project", "cart"])).code, 0);
    fs.renameSync(path.join(boards, "cart"), path.join(boards, "shop"));
    const moved = await cli(env, ["add", "B", "--project", "shop"]);
    assert.equal(moved.code, 2);
    assert.match(moved.stderr, new RegExp(`${literal(path.join(boards, "shop"))} has the git repository of the board of "cart", ${literal(NOT_BOARD)}`));
    assert.deepEqual(subjects(path.join(boards, "shop")), ['board(cart): add "A" to Todo']);
  });

  const NOT_ROOT = "so it is not a boards folder the desk made and nothing was read or written: point AGENT_DESK_BOARDS at a boards folder the desk made, or at an empty or new folder";
  it("refuses a boards root the desk did not make, a folder of projects or a checkout, reading and writing nothing", async () => {
    const projects = fs.realpathSync(tempHome());
    const other = otherRepository(projects);
    const scratch = path.join(projects, "scratch");
    fs.mkdirSync(scratch);
    fs.writeFileSync(path.join(scratch, "main.py"), "x\n");
    const before = other.state();
    const { env } = deskEnv({ AGENT_DESK_BOARDS: projects });
    for (const project of ["scratch", "other", "new"]) {
      for (const args of [["add", "X"], ["show"]]) {
        const out = await cli(env, [...args, "--project", project]);
        assert.deepEqual([out.code, out.stdout], [2, ""], `${args.join(" ")} ${project}`);
        assert.match(out.stderr, new RegExp(`board of ${project} \\(.*\\): ${literal(projects)} holds "other", "scratch" and no \\.agent-desk-boards, ${literal(NOT_ROOT)}`));
      }
    }
    assert.deepEqual(fs.readdirSync(projects).sort(), ["other", "scratch"], "no mark, lock or folder was written");
    assert.deepEqual(fs.readdirSync(scratch), ["main.py"]);
    assert.deepEqual(other.state(), before);

    // The boards root at a checkout's top folder: its files, .git among them, are not boards.
    const inCheckout = await cli({ ...env, AGENT_DESK_BOARDS: other.dir }, ["add", "X", "--project", "shop"]);
    assert.equal(inCheckout.code, 2);
    assert.match(inCheckout.stderr, new RegExp(`${literal(other.dir)} holds .*"\\.git".* and no \\.agent-desk-boards, ${literal(NOT_ROOT)}`));
    assert.deepEqual(other.state(), before);
  });

  it("makes a new or empty boards root the desk's with its mark, and a read writes nothing", async () => {
    const { env, boards } = deskEnv();
    const shown = await cli(env, ["show", "--project", "shop"]);
    assert.equal(shown.code, 0, shown.stderr);
    assert.equal(fs.existsSync(boards), false, "show makes no root");
    assert.deepEqual((await cli(env, ["add", "A", "--project", "shop"])).stderr, "");
    const mark = path.join(boards, BOARDS_ROOT_MARK);
    assert.match(fs.readFileSync(mark, "utf8"), /^agent-desk boards: /);
    assert.deepEqual([fs.statSync(boards).mode & 0o777, fs.statSync(mark).mode & 0o777].map((m) => m.toString(8)), ["700", "600"]);

    const empty = fs.realpathSync(tempHome());
    fs.chmodSync(empty, 0o775);
    const emptyEnv = { ...env, AGENT_DESK_BOARDS: empty };
    assert.equal((await cli(emptyEnv, ["show", "--project", "shop"])).code, 0);
    assert.deepEqual([fs.readdirSync(empty), (fs.statSync(empty).mode & 0o777).toString(8)], [[], "775"], "show adopts no root");
    const out = await cli(emptyEnv, ["add", "A", "--project", "shop"]);
    assert.deepEqual([out.code, out.stderr], [0, ""]);
    assert.deepEqual(fs.readdirSync(empty).sort(), [BOARDS_ROOT_MARK, "shop"]);
    assert.equal((fs.statSync(empty).mode & 0o777).toString(8), "700", "an adopted root is made 0700");
    assert.deepEqual(subjects(path.join(empty, "shop")), ['board(shop): add "A" to Todo']);
  });

  it("takes a root another writer adopts while it is checked for the desk's, writing or reading", () => {
    for (const reading of [false, true]) {
      const root = path.join(fs.realpathSync(tempHome()), "boards");
      fs.mkdirSync(root);
      let landed = false;
      // Another writer, between this one's start and its look at the root: its mark renamed in, then its lock taken.
      const adopting = (real: typeof fs.readdirSync) => ((dir: fs.PathLike, options?: unknown) => {
        if (!landed && dir === root) {
          landed = true;
          fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "");
          fs.writeFileSync(path.join(root, ".other.board.md.lock"), String(process.pid));
        }
        return real(dir, options as never);
      }) as typeof real;
      const file = path.join(root, "shop", "board.md");
      withFsMock("readdirSync", adopting, () => {
        if (reading) assert.equal(loadBoard(file, "shop").exists, false);
        else assert.equal(changeBoard(root, "shop", (parsed) => addCard(parsed, { title: "A", column: "Todo" })).commitFailure, undefined);
      });
      assert.equal(landed, true, "the other writer landed in the gap");
      if (!reading) assert.match(fs.readFileSync(file, "utf8"), /^- A$/m);
    }
  });

  it("takes over a folder without a board repository only when it holds what the desk leaves before its first commit", async () => {
    const { env, file, folder } = deskEnv();
    const scratch = folder("scratch");
    fs.writeFileSync(path.join(scratch, "main.py"), "x\n");
    for (const args of [["add", "X"], ["show"]]) {
      const out = await cli(env, [...args, "--project", "scratch"]);
      assert.deepEqual([out.code, out.stdout], [2, ""], args.join(" "));
      assert.match(out.stderr, new RegExp(`${literal(scratch)} has no board repository and holds "main\\.py", which the desk did not write, ${literal(NOT_BOARD)}`));
    }
    assert.deepEqual(fs.readdirSync(scratch), ["main.py"]);

    // A .git that is no repository yet holding more than the mark (here a filter its config defines and its attributes apply) is refused.
    const dir = folder();
    const ran = path.join(fs.realpathSync(tempHome()), "filter-ran");
    fs.mkdirSync(path.join(dir, ".git", "info"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "config"), `[filter "x"]\n\tclean = sh -c 'echo ran > ${ran}; cat'\n`);
    fs.writeFileSync(path.join(dir, ".git", "info", "attributes"), "board.md filter=x\n");
    const hostile = await cli(env, ["add", "A", "--project", "shop"]);
    assert.equal(hostile.code, 2, hostile.stderr);
    assert.match(hostile.stderr, new RegExp(`${literal(path.join(dir, ".git"))} is not a git repository yet \\(git needs its HEAD, objects and refs\\) and holds "config", "info", more than the mark the desk writes first, so it is not a board repository the desk began and nothing was read or written: if this folder is a board whose first commit was cut short, remove ${literal(path.join(dir, ".git"))} and the next write makes it again; otherwise move the folder out of the boards root`));
    assert.equal(fs.existsSync(file()), false);
    assert.equal(fs.existsSync(ran), false, "the filter never ran");

    // What the desk leaves when its first commit stops after the mark: board.md, a writer's temp file and .git/config with the mark.
    fs.rmSync(path.join(dir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"));
    execFileSync("git", ["config", "--file", path.join(dir, ".git", "config"), "agentDesk.board", "shop"]);
    fs.writeFileSync(file(), "# shop\n\n## Todo\n- A\n");
    fs.writeFileSync(path.join(dir, `.board.md.${process.pid}.abcdef01.tmp`), "");
    const begun = await cli(env, ["add", "B", "--project", "shop"]);
    assert.deepEqual([begun.code, begun.stderr], [0, ""]);
    assert.deepEqual(subjects(dir), ['board(shop): add "B" to Todo']);

    // Another writer's first commit midway (its init's config.lock and refs, no HEAD yet): a read, which runs no git, shows the board.
    const midway = folder("midway");
    fs.mkdirSync(path.join(midway, ".git", "refs", "heads"), { recursive: true });
    execFileSync("git", ["config", "--file", path.join(midway, ".git", "config"), "agentDesk.board", "midway"]);
    fs.writeFileSync(path.join(midway, ".git", "config.lock"), "");
    fs.writeFileSync(file("midway"), "# midway\n\n## Todo\n- A\n");
    const read = await cli(env, ["show", "--project", "midway"]);
    assert.deepEqual([read.code, read.stderr], [0, ""]);
    assert.match(read.stdout, /^- A$/m);
    const written = await cli(env, ["add", "B", "--project", "midway"]);
    assert.equal(written.code, 2, "a write, which runs git there, still refuses what it cannot tell from someone else's");
    assert.match(written.stderr, /is not a git repository yet \(git needs its HEAD, objects and refs\) and holds "config\.lock", "refs", more than the mark the desk writes first/);

    // Further on (git's init writes HEAD before objects/, and git takes a .git for a repository only with all three), and where an
    // init killed there stops: still no repository, so a read shows the board and a write says how to start it again.
    fs.rmSync(path.join(midway, ".git", "config.lock"));
    fs.writeFileSync(path.join(midway, ".git", "HEAD"), "ref: refs/heads/main\n");
    const pastHead = await cli(env, ["show", "--project", "midway"]);
    assert.deepEqual([pastHead.code, pastHead.stderr], [0, ""]);
    assert.match(pastHead.stdout, /^- A$/m);
    const killed = await cli(env, ["add", "B", "--project", "midway"]);
    assert.equal(killed.code, 2, killed.stderr);
    const midwayGit = literal(path.join(midway, ".git"));
    assert.match(killed.stderr, new RegExp(`${midwayGit} is not a git repository yet \\(git needs its HEAD, objects and refs\\) and holds "HEAD", "refs", more than the mark the desk writes first, .*remove ${midwayGit} and the next write makes it again`));
    fs.rmSync(path.join(midway, ".git"), { recursive: true });
    assert.deepEqual((await cli(env, ["add", "B", "--project", "midway"])).stderr, "");
    assert.deepEqual(subjects(midway), ['board(midway): add "B" to Todo']);
  });
  it("commits the board byte for byte, whatever line-ending or diff settings its repository has", async () => {
    const root = fs.realpathSync(tempHome());
    const marker = path.join(root, "diff-ran");
    const tool = path.join(root, "tool");
    fs.writeFileSync(tool, `#!/bin/sh\necho ran >> "${marker}"\ncat "$1" 2>/dev/null\n`, { mode: 0o755 });
    const attributes = path.join(root, "attributes");
    fs.writeFileSync(attributes, "board.md diff=shown text eol=lf\n");
    const { env, file, folder } = deskEnv();
    const dir = folder();
    fs.writeFileSync(file(), "# shop\r\n\r\n## Todo\r\n- A\n");
    assert.deepEqual((await cli(env, ["add", "B", "--project", "shop"])).stderr, "");
    // Global config is not read at all, so the settings go in the board repository's own config, which is.
    fs.appendFileSync(path.join(dir, ".git", "config"), `[core]\n\tautocrlf = true\n\tsafecrlf = true\n\tattributesFile = ${attributes}\n[diff]\n\texternal = ${tool}\n[diff "shown"]\n\ttextconv = ${tool}\n`);
    const out = await cli(env, ["add", "C", "--project", "shop"]);
    assert.deepEqual([out.code, out.stderr], [0, ""]);
    assert.equal(subjects(dir).length, 2);
    assert.equal(execFileSync("git", ["-C", dir, "cat-file", "blob", "HEAD:board.md"]).toString(), fs.readFileSync(file(), "utf8"));
    assert.equal(fs.existsSync(marker), false, "no external diff or textconv ran");
  });
  it("commits the board whatever ignore rules its repository has", async () => {
    // The first commit cut short after init: HEAD and the mark, board.md not yet tracked, and an excludes rule ignoring it.
    const { env, file, folder } = deskEnv();
    const dir = folder();
    fs.mkdirSync(path.join(dir, ".git"));
    execFileSync("git", ["config", "--file", path.join(dir, ".git", "config"), "agentDesk.board", "shop"]);
    execFileSync("git", ["init", "-q", "--template=", dir]);
    fs.mkdirSync(path.join(dir, ".git", "info"));
    fs.writeFileSync(path.join(dir, ".git", "info", "exclude"), "board.md\n");
    fs.writeFileSync(file(), "# shop\n\n## Todo\n- A\n");
    const out = await cli(env, ["add", "B", "--project", "shop"]);
    assert.deepEqual([out.code, out.stderr], [0, ""]);
    assert.deepEqual(subjects(dir), ['board(shop): add "B" to Todo']);
    assert.equal(gitIn(dir, "show", "HEAD:board.md"), fs.readFileSync(file(), "utf8"));
  });

  it("runs no git hook, even one its repository's own config names", async () => {
    const root = fs.realpathSync(tempHome());
    const marker = path.join(root, "hook-ran");
    const hooks = path.join(root, "hooks");
    fs.mkdirSync(hooks);
    for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change"]) {
      fs.writeFileSync(path.join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`, { mode: 0o755 });
    }
    const { env, boards } = deskEnv();
    const dir = path.join(boards, "shop");
    assert.deepEqual((await cli(env, ["add", "A", "--project", "shop"])).stderr, "");
    fs.appendFileSync(path.join(dir, ".git", "config"), `[core]\n\thooksPath = ${hooks}\n`);
    assert.deepEqual((await cli(env, ["add", "B", "--project", "shop"])).stderr, "");
    assert.equal(subjects(dir).length, 2);
    assert.equal(fs.existsSync(marker), false, `a hook ran: ${fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : ""}`);
  });

  it("reads no global git config or config passed down by a parent git: its excludes, filters, hooks, template and identity change nothing", async () => {
    const root = fs.realpathSync(tempHome());
    const marker = path.join(root, "ran");
    const hooks = path.join(root, "hooks");
    const template = path.join(root, "template");
    fs.mkdirSync(path.join(template, "hooks"), { recursive: true });
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, "pre-commit"), `#!/bin/sh\necho hook >> "${marker}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(template, "hooks", "post-commit"), `#!/bin/sh\necho template >> "${marker}"\n`, { mode: 0o755 });
    const excludes = path.join(root, "excludes");
    fs.writeFileSync(excludes, "*.md\n");
    const config = path.join(root, "gitconfig");
    fs.writeFileSync(config, `[core]\n\texcludesFile = ${excludes}\n\thooksPath = ${hooks}\n[init]\n\ttemplateDir = ${template}\n\tdefaultBranch = theirs\n[filter "x"]\n\tclean = sh -c 'echo filter >> ${marker}; echo filtered'\n[user]\n\tuseConfigOnly = true\n`);
    const { env, file, boards } = deskEnv({ GIT_CONFIG_GLOBAL: config });
    const { GIT_AUTHOR_NAME: _an, GIT_AUTHOR_EMAIL: _ae, GIT_COMMITTER_NAME: _cn, GIT_COMMITTER_EMAIL: _ce, EMAIL: _e, ...anonymous } = env;
    const dir = path.join(boards, "shop");
    assert.deepEqual((await cli(anonymous, ["add", "A", "--project", "shop"])).stderr, "", "no identity configured: the desk's own");
    fs.writeFileSync(path.join(dir, ".gitattributes"), "board.md filter=x\n");
    // The caller's identity and dates in the environment, and config a parent git passes down (as when run
    // from a hook), each way in a write of its own: a filter no `-c` of the desk's overrides.
    const filter = (name: string) => `echo ${name} >> ${marker}; echo filtered`;
    const parameters = { ...env, GIT_AUTHOR_DATE: "@0 +0000", GIT_COMMITTER_DATE: "@0 +0000", GIT_CONFIG_PARAMETERS: `'filter.x.clean'='${filter("parameters")}'` };
    assert.deepEqual((await cli(parameters, ["add", "B", "--project", "shop"])).stderr, "");
    const counted = { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "filter.x.clean", GIT_CONFIG_VALUE_0: filter("count") };
    assert.deepEqual((await cli(counted, ["add", "C", "--project", "shop"])).stderr, "");
    assert.equal(fs.existsSync(marker), false, `ran: ${fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : ""}`);
    assert.deepEqual(subjects(dir), ['board(shop): add "A" to Todo', 'board(shop): add "B" to Todo', 'board(shop): add "C" to Todo']);
    assert.equal(gitIn(dir, "log", "--format=%an <%ae> %cn <%ce>"), "agent-desk <agent-desk@localhost.invalid> agent-desk <agent-desk@localhost.invalid>\n".repeat(3));
    assert.ok(gitIn(dir, "log", "--format=%at %ct").trimEnd().split(/\s+/).every((time) => Number(time) > 0), "dated now, not by the caller's GIT_*_DATE");
    assert.equal(gitIn(dir, "symbolic-ref", "HEAD"), "refs/heads/main\n");
    assert.equal(gitIn(dir, "show", "HEAD:board.md"), fs.readFileSync(file(), "utf8"));
    assert.equal(fs.existsSync(path.join(dir, ".git", "hooks", "post-commit")), false, "no template copied");
  });
  it("takes the calling session's project, as the desk recorded it, before the current folder's", async () => {
    const { env, file, store } = deskEnv({ AGENT_DESK_SESSION: "s1" });
    store.upsertSession({ id: "s3", provider: "Test", project: { name: "my shop", dir: "/work/my shop" } });
    const elsewhere = fs.realpathSync(tempHome());
    const out = await cli(env, ["add", "From the session"], elsewhere);
    assert.equal(out.stdout, 'board(shop): add "From the session" to Todo\n');
    assert.match(fs.readFileSync(file(), "utf8"), /^- From the session$/m);
    // Without a session: the current folder's project; --project wins over both.
    const folder = await cli({ ...env, AGENT_DESK_SESSION: "" }, ["add", "From the folder"], elsewhere);
    assert.equal(folder.stdout, `board(${path.basename(elsewhere)}): add "From the folder" to Todo\n`);
    assert.equal((await cli(env, ["add", "Named", "--project", "other"], elsewhere)).stdout, 'board(other): add "Named" to Todo\n');
    const unnamed = await cli(env, ["add", "x", "--session", "s3"], elsewhere);
    assert.equal(unnamed.code, 2);
    assert.match(unnamed.stderr, /the project of session s3 \(pass --project <name> to name it\): expected a project name/);
    const stale = await cli({ ...env, AGENT_DESK_SESSION: "gone" }, ["add", "x"], elsewhere);
    assert.equal(stale.code, 2);
    assert.match(stale.stderr, /AGENT_DESK_SESSION names no session gone in the store; pass --project <name>, or unset AGENT_DESK_SESSION/);
    assert.equal((await cli({ ...env, AGENT_DESK_SESSION: "gone" }, ["add", "x", "--project", "shop"], elsewhere)).code, 0, "--project needs no session");
  });

  it("names the board file and its lock when another writer holds the lock", async () => {
    const { env, file, boards, markRoot } = deskEnv();
    markRoot();
    const lock = path.join(boards, ".shop.board.md.lock");
    fs.writeFileSync(lock, `${process.pid}.live`);
    const busy = await cli(env, ["add", "A", "--project", "shop"]);
    assert.equal(busy.code, 1);
    assert.match(busy.stderr, new RegExp(`${literal(file())}: still locked after 5000 ms by ${literal(lock)}; remove it if no agent-desk process is running`));
    assert.equal(fs.existsSync(file()), false);
  });

  it("names the board in what it refuses, and leaves no project folder when nothing was written", async () => {
    const { env, boards, file } = deskEnv();
    const missing = await cli(env, ["move", "nothing", "Done", "--project", "shop"]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, new RegExp(`board of shop \\(${literal(file())}\\): no card titled or beginning "nothing"; there is none`));
    assert.equal(fs.existsSync(path.join(boards, "shop")), false, "a refused write leaves no folder");
    const dup = await cli(env, ["add", "A", "--subtask", "a", "--subtask", "a", "--project", "shop"]);
    assert.equal(dup.code, 2);
    assert.match(dup.stderr, /board of shop \(.*\): subtask "a" is given twice/);
    assert.equal(fs.existsSync(path.join(boards, "shop")), false);
  });

  it("refuses a board that is a symbolic link or a FIFO, writing nothing", async () => {
    const { env, file, folder } = deskEnv();
    folder();
    const target = path.join(fs.realpathSync(tempHome()), "elsewhere.md");
    fs.writeFileSync(target, "## Todo\n- A\n");
    fs.symlinkSync(target, file());
    const linked = await cli(env, ["add", "B", "--project", "shop"]);
    assert.equal(linked.code, 2);
    assert.match(linked.stderr, new RegExp(`board of shop \\(${literal(file())}\\): board\\.md is a symbolic link; a board is a plain file`));
    assert.equal(fs.lstatSync(file()).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(target, "utf8"), "## Todo\n- A\n");
    fs.rmSync(file());
    execFileSync("mkfifo", [file()]);
    const fifo = await cli(env, ["show", "--project", "shop"]);
    assert.equal(fifo.code, 2);
    assert.match(fifo.stderr, /board\.md is not a file/);
  });

  it("commits a write whose commit failed with the next write", async () => {
    const { env, boards, file } = deskEnv();
    const dir = path.join(boards, "shop");
    assert.deepEqual((await cli(env, ["add", "A", "--project", "shop"])).stderr, "");
    // The index lock a git killed mid-add leaves: the next add fails until it is removed.
    const lock = path.join(dir, ".git", "index.lock");
    fs.writeFileSync(lock, "");
    const failed = await cli(env, ["add", "B", "--project", "shop"]);
    assert.equal(failed.code, 0, failed.stderr);
    assert.match(failed.stderr, /its git commit failed.*git add -f -- board\.md in .* failed \(exit 128\): .*index\.lock/s);
    fs.rmSync(lock);
    const next = await cli(env, ["add", "C", "--project", "shop"]);
    assert.deepEqual([next.code, next.stderr], [0, ""]);
    assert.deepEqual(subjects(dir), ['board(shop): add "A" to Todo', 'board(shop): add "C" to Todo']);
    assert.equal(gitIn(dir, "show", "HEAD:board.md"), fs.readFileSync(file(), "utf8"));
    assert.match(fs.readFileSync(file(), "utf8"), /^- A\n- B\n- C\n/m);
    assert.equal(gitIn(dir, "status", "--porcelain"), "");
  });
  it("documents the board in agent-desk --help and board --help", async () => {
    const { env } = deskEnv();
    const all = (await exec(process.execPath, [CLI, "--help"], { env })).stdout;
    const help = await cli(env, ["--help"]);
    assert.equal(help.code, 0);
    for (const text of [all, help.stdout]) {
      for (const sub of ["show", "add", "move", "tick", "lock"]) assert.match(text, new RegExp(`^  agent-desk board ${sub} `, "m"));
      assert.match(text, /AGENT_DESK_BOARDS/);
    }
    const wrong = await cli(env, ["shuffle"]);
    assert.equal(wrong.code, 2);
    assert.match(wrong.stderr, /board: expected one of show, add, move, tick, lock, got "shuffle"/);
  });
});
