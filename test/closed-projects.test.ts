// Closing and reopening a project: the rule that says which are closed now, the store's file, the two actions and their routes.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";
import { closedNow } from "../src/core/closed.ts";
import type { ClosedProject, DeskBoard, DeskState } from "../src/core/model.ts";
import { closeProject, ProjectRunning, recordReopened, reopenProject } from "../src/server/closed-projects.ts";
import { Push } from "../src/server/push.ts";
import { deskState, pushWhatNeedsYou } from "../src/server/server.ts";
import { MissingError, Store } from "../src/store/store.ts";
import { pushedKeys } from "../src/web/review-rules.js";
import { writeBoards } from "./board-fixtures.ts";
import { QUIET_MACHINE, serve, tempHome, testStore } from "./helpers.ts";

const run = promisify(execFile);
const WORKER = path.join(import.meta.dirname, "fixtures", "worker.ts");

const BOARD = "# shop\n\n## Doing\n\n## Waiting\n\n## Todo\n- Coupon field\n\n## Done\n";
/** Before the test store's clock (helpers.ts testStore), and after anything a test does on it. */
const [EARLIER, LATER] = [new Date("2026-10-01T08:00:00.000Z"), new Date("2026-11-01T08:00:00.000Z")];

describe("closed projects: which are closed now", () => {
  const CLOSED = "2026-12-01T10:00:00.000Z";
  const [BEFORE, AFTER] = ["2026-12-01T09:59:59.999Z", "2026-12-01T10:00:00.001Z"];
  const closing: ClosedProject = { name: "shop", closedAt: CLOSED };
  const session = (startedAt: string, name = "shop") => ({ project: { name, dir: `/work/${name}` }, startedAt, state: "ended" as const });
  const board = (updatedAt: string, project = "shop"): DeskBoard => ({ project, title: project, columns: [], exists: true, updatedAt, archived: 0, lost: [], twins: [], foreign: [], notes: {} });
  const none = () => false;

  it("keeps closed a project nothing touched since: its sessions ended and started before, its board written before", () => {
    assert.deepEqual(closedNow([closing], [session(BEFORE), session(CLOSED)], [board(BEFORE)], none), [closing]);
    assert.deepEqual(closedNow([closing], [], [], none), [closing], "with no session and no board");
    assert.deepEqual(closedNow([closing], [], [board(CLOSED)], none), [closing], "a board written at that very time was not written after it");
    assert.deepEqual(closedNow([closing], [], [{ project: "shop", title: "shop", columns: [], exists: false }, { project: "shop", unreadable: "a link" }], none), [closing], "no board, or one that cannot be read");
  });

  it("closes no project the developer did not close", () => {
    assert.deepEqual(closedNow([], [session(BEFORE)], [board(BEFORE)], none), []);
    assert.deepEqual(closedNow([closing], [session(BEFORE, "api")], [board(BEFORE, "api")], none), [closing], "only the one closed");
  });

  it("opens it again while a session of that name runs", () => {
    const old = session(BEFORE);
    assert.deepEqual(closedNow([closing], [old], [], (s) => s === old), []);
    const other = session(BEFORE, "api");
    assert.deepEqual(closedNow([closing], [old, other], [], (s) => s === other), [closing], "another project's session opens only its own");
  });

  it("opens it again once a session of that name started after it was closed, though it ended", () => {
    assert.deepEqual(closedNow([closing], [session(BEFORE), session(AFTER)], [], none), []);
    assert.deepEqual(closedNow([closing], [session(AFTER, "api")], [], none), [closing], "another project's session opens only its own");
  });

  it("opens it again once a session of that name ended after it was closed, though it started before: it ran again under its id", () => {
    const ended = (endedAt: string, name = "shop") => ({ ...session(BEFORE, name), endedAt });
    assert.deepEqual(closedNow([closing], [session(BEFORE), ended(AFTER)], [], none), []);
    assert.deepEqual(closedNow([closing], [ended(BEFORE), ended(CLOSED)], [], none), [closing], "an end before it, or at that very time, is no run after it");
    assert.deepEqual(closedNow([closing], [ended(AFTER, "api")], [], none), [closing], "another project's session opens only its own");
  });

  it("opens it again at the end the desk gave a session found gone when the developer forgot it: an end after it, whatever wrote it", () => {
    const forgotten = { ...session(BEFORE), endedAt: AFTER, readAt: AFTER };
    assert.deepEqual(closedNow([closing], [forgotten], [], none), [], "ended and read at the same instant: an end as any other");
  });

  it("opens it again once its board was written after it was closed", () => {
    assert.deepEqual(closedNow([closing], [], [board(AFTER)], none), []);
    assert.deepEqual(closedNow([closing], [], [board(AFTER, "api")], none), [closing], "another project's board opens only its own");
  });

  it("takes a session at its word while it reports no process, and lists the latest closed first", () => {
    const working = { ...session(BEFORE), state: "working" as const };
    assert.deepEqual(closedNow([closing], [working], []), [], "running, by its record");
    assert.deepEqual(closedNow([closing], [session(BEFORE)], []), [closing], "ended, by its record");
    const later = { name: "api", closedAt: AFTER };
    const same = { name: "docs", closedAt: AFTER };
    assert.deepEqual(closedNow([closing, same, later], [], [], none), [later, same, closing]);
  });
});

describe("closed projects: the store's file", () => {
  it("keeps none before any is closed, and what a change makes of them, in a file of the developer's alone", () => {
    const store = testStore();
    const problems: string[] = [];
    assert.deepEqual(store.closedProjects(problems), []);
    assert.equal(fs.existsSync(store.paths.closedProjects), false, "a read writes nothing");
    const kept = store.changeClosedProjects((before, at) => [...before, { name: "shop", closedAt: at }]);
    assert.deepEqual(kept, [{ name: "shop", closedAt: "2026-10-28T08:00:01.000Z" }]);
    assert.deepEqual(new Store(store.paths.home).closedProjects(problems), kept, "read back as kept");
    assert.equal(fs.statSync(store.paths.closedProjects).mode & 0o777, 0o600);
    assert.equal(store.paths.closedProjects, path.join(store.paths.home, "closed-projects.json"));
    assert.deepEqual(problems, []);
    assert.deepEqual(fs.readdirSync(store.paths.home).filter((n) => n.includes("closed-projects")), ["closed-projects.json"], "no temp or lock file left behind");
  });

  it("does not write the file again for a change that changes nothing", () => {
    const store = testStore();
    store.changeClosedProjects((before, at) => [...before, { name: "shop", closedAt: at }]);
    const written = fs.statSync(store.paths.closedProjects, { bigint: true });
    assert.deepEqual(store.changeClosedProjects((before) => before).map((p) => p.name), ["shop"]);
    assert.deepEqual(store.changeClosedProjects((before) => [...before]).map((p) => p.name), ["shop"]);
    const now = fs.statSync(store.paths.closedProjects, { bigint: true });
    assert.deepEqual([now.ino, now.mtimeNs], [written.ino, written.mtimeNs]);
  });

  it("reads a file it cannot read as none, saying why, and never writes over it", () => {
    const store = testStore();
    const at = "2026-10-28T08:00:00.000Z";
    for (const [content, why] of [
      ["{ not json", /closed-projects\.json: not valid JSON/],
      ['["shop"]', /closed-projects\.json: expected an object/],
      ['{"projects":{"shop":"x"}}', /closed-projects\.json: projects: expected a list/],
      [`{"projects":[{"name":"","closedAt":"${at}"}]}`, /closed-projects\.json: projects\[0\]\.name: must not be empty/],
      [`{"projects":[{"name":"${"x".repeat(201)}","closedAt":"${at}"}]}`, /projects\[0\]\.name: text longer than 200 characters/],
      [`{"projects":[{"name":7,"closedAt":"${at}"}]}`, /projects\[0\]\.name: expected text/],
      ['{"projects":[{"name":"shop","closedAt":"yesterday"}]}', /projects\[0\]\.closedAt: expected a UTC ISO time/],
      ['{"projects":[{"name":"shop"}]}', /projects\[0\]\.closedAt: expected a UTC ISO time/],
      [`{"projects":[{"name":"shop","closedAt":"${at}"},{"name":"shop","closedAt":"${at}"}]}`, /projects: "shop" is listed twice; keep one of its entries/],
    ] as const) {
      fs.writeFileSync(store.paths.closedProjects, content);
      const problems: string[] = [];
      assert.deepEqual(store.closedProjects(problems), [], content);
      assert.equal(problems.length, 1, content);
      assert.match(problems[0] ?? "", why);
      assert.match(problems[0] ?? "", /every project is shown until the file is fixed or removed$/);
      assert.throws(() => store.changeClosedProjects((before, now) => [...before, { name: "api", closedAt: now }]), (e: unknown) => e instanceof Error && /^closed projects not changed: .*closed-projects\.json.*the file is kept as it is, fix or remove it$/.test(e.message) && why.test(e.message), content);
      assert.equal(fs.readFileSync(store.paths.closedProjects, "utf8"), content, "kept as it is");
    }
    assert.deepEqual(deskStateOf(store).problems.filter((p) => p.includes("closed-projects.json")).length, 1, "named in the state's problems");
  });

  it("refuses what a change makes that is no list of closed projects, and keeps the file", () => {
    const store = testStore();
    store.changeClosedProjects((before, at) => [...before, { name: "shop", closedAt: at }]);
    const before = fs.readFileSync(store.paths.closedProjects, "utf8");
    assert.throws(() => store.changeClosedProjects((kept, at) => [...kept, { name: "shop", closedAt: at }]), /"shop" is listed twice/);
    assert.throws(() => store.changeClosedProjects((kept) => [...kept, { name: " ", closedAt: "2026-10-28T08:00:00.000Z" }]), /projects\[1\]\.name: must not be empty/);
    assert.throws(() => store.changeClosedProjects(() => { throw new Error("no"); }), { message: "no" });
    assert.equal(fs.readFileSync(store.paths.closedProjects, "utf8"), before);
  });

  it("loses no closing when processes close projects at once, and is read whole meanwhile", async () => {
    const store = testStore();
    const writing = Promise.all(Array.from({ length: 4 }, () => run(process.execPath, [WORKER, store.paths.home, "close-project", "25"])));
    let done = false;
    void writing.finally(() => (done = true));
    let reads = 0;
    while (!done) {
      const problems: string[] = [];
      store.closedProjects(problems);
      assert.deepEqual(problems, [], "never a partial file");
      reads++;
      await new Promise((r) => setImmediate(r));
    }
    await writing;
    assert.ok(reads > 0);
    assert.equal(store.closedProjects([]).length, 100);
    assert.deepEqual(fs.readdirSync(store.paths.home).filter((n) => n.includes("closed-projects")), ["closed-projects.json"], "no temp or lock file left behind");
  });
});

const deskStateOf = (store: Store): DeskState => deskState(store, new Date(), QUIET_MACHINE);
const session = (store: Store, id: string, name: string, state: "working" | "ended" = "ended") => store.upsertSession({ id, provider: "Test", project: { name, dir: `/work/${name}` }, state });

describe("closed projects: closing and reopening", () => {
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
  /** The boards of `projects`, each written at `at`. */
  const boards = (at: Date, ...projects: string[]) => {
    writeBoards(root, Object.fromEntries(projects.map((p) => [p, BOARD.replace("shop", p)])));
    for (const p of projects) fs.utimesSync(path.join(root, p, "board.md"), at, at);
  };
  const names = (list: readonly { name: string }[]) => list.map((p) => p.name);
  const boardsOf = (state: DeskState) => state.boards.map((b) => b.project);

  it("takes a closed project's board out of the state and lists the project as closed, until it is reopened", () => {
    const store = testStore();
    boards(EARLIER, "shop", "api");
    session(store, "s1", "shop");
    session(store, "s2", "api", "working");
    assert.deepEqual([boardsOf(deskStateOf(store)), deskStateOf(store).closedProjects], [["api", "shop"], []]);
    closeProject(store, "shop");
    const closed = deskStateOf(store);
    assert.deepEqual(boardsOf(closed), ["api"]);
    assert.equal(closed.closedProjects.length, 1);
    assert.equal(closed.closedProjects[0]?.name, "shop");
    assert.equal(closed.closedProjects[0]?.closedAt, store.closedProjects([])[0]?.closedAt, "with when it was closed");
    assert.deepEqual(closed.sessions.map((s) => s.id).sort(), ["s1", "s2"], "its sessions stay in the state: the history and the search find them");
    assert.deepEqual(closed.problems, []);
    reopenProject(store, "shop");
    assert.deepEqual([boardsOf(deskStateOf(store)), deskStateOf(store).closedProjects], [["api", "shop"], []]);
    assert.deepEqual(store.closedProjects([]), [], "no longer kept as closed");
  });

  it("closes a project with no board, and one with a board and no session", () => {
    const store = testStore();
    boards(EARLIER, "docs");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    closeProject(store, "docs");
    assert.deepEqual([names(deskStateOf(store).closedProjects), boardsOf(deskStateOf(store))], [["docs", "shop"], []], "the latest closed first");
  });

  it("changes nothing when it closes a closed project or reopens an open one", () => {
    const store = testStore();
    boards(EARLIER, "shop");
    session(store, "s1", "shop");
    reopenProject(store, "shop");
    assert.equal(fs.existsSync(store.paths.closedProjects), false, "reopening an open project writes nothing");
    closeProject(store, "shop");
    const kept = fs.readFileSync(store.paths.closedProjects, "utf8");
    const written = fs.statSync(store.paths.closedProjects, { bigint: true }).ino;
    closeProject(store, "shop");
    assert.equal(fs.readFileSync(store.paths.closedProjects, "utf8"), kept, "it keeps the time it was first closed at");
    assert.equal(fs.statSync(store.paths.closedProjects, { bigint: true }).ino, written, "and is not written again");
    reopenProject(store, "shop");
    reopenProject(store, "shop");
    reopenProject(store, "never-there");
    assert.deepEqual(store.closedProjects([]), []);
  });

  it("refuses to close a project while a session of it runs, and a name the desk does not have", () => {
    const store = testStore();
    session(store, "s1", "shop", "working");
    session(store, "s2", "shop");
    assert.throws(() => closeProject(store, "shop"), (e: unknown) => e instanceof ProjectRunning && e.message === 'project "shop" stays open: 1 session of it is running; close it once none runs');
    session(store, "s3", "shop", "working");
    assert.throws(() => closeProject(store, "shop"), (e: unknown) => e instanceof ProjectRunning && /2 sessions of it are running/.test(e.message));
    assert.throws(() => closeProject(store, "nowhere"), (e: unknown) => e instanceof MissingError && e.message === 'no project "nowhere" on the desk: no session, no board and no open review has that name');
    assert.equal(fs.existsSync(store.paths.closedProjects), false, "nothing written");
  });

  it("opens a closed project by itself when a session starts in it, and keeps it open once that session ends", () => {
    const store = testStore();
    boards(EARLIER, "shop");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    const kept = fs.readFileSync(store.paths.closedProjects, "utf8");
    session(store, "s2", "shop", "working");
    assert.deepEqual([names(deskStateOf(store).closedProjects), boardsOf(deskStateOf(store))], [[], ["shop"]], "a session runs in it");
    assert.equal(fs.readFileSync(store.paths.closedProjects, "utf8"), kept, "with no write: its closing stays in the file, no longer in force");
    session(store, "s2", "shop", "ended");
    assert.deepEqual([names(deskStateOf(store).closedProjects), boardsOf(deskStateOf(store))], [[], ["shop"]], "it started after the project was closed");
  });

  it("opens a closed project by itself when its board is written", () => {
    const store = testStore();
    boards(EARLIER, "shop");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    assert.deepEqual(names(deskStateOf(store).closedProjects), ["shop"]);
    fs.utimesSync(path.join(root, "shop", "board.md"), LATER, LATER);
    assert.deepEqual([names(deskStateOf(store).closedProjects), boardsOf(deskStateOf(store))], [[], ["shop"]]);
  });

  it("drops a closing no longer in force at the next write of the file, and closes the project anew from then", () => {
    const store = testStore();
    boards(EARLIER, "shop", "api", "docs");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    closeProject(store, "api");
    closeProject(store, "docs");
    const first = store.closedProjects([]).find((p) => p.name === "shop")?.closedAt ?? "";
    session(store, "s2", "shop", "working");
    session(store, "s2", "shop", "ended");
    fs.utimesSync(path.join(root, "api", "board.md"), LATER, LATER);
    assert.deepEqual(names(store.closedProjects([])).sort(), ["api", "docs", "shop"], "both stay in the file meanwhile");
    reopenProject(store, "docs");
    assert.deepEqual(names(store.closedProjects([])), [], "gone with the write that reopened another");
    closeProject(store, "shop");
    const again = store.closedProjects([]);
    assert.deepEqual(names(again), ["shop"]);
    assert.ok((again[0]?.closedAt ?? "") > first, "closed from now, not from the first time");
    assert.deepEqual(names(deskStateOf(store).closedProjects), ["shop"], "the session that opened it started before this closing");
  });

  /** `id` runs again under its own id, as its adapter records it: what its last end left is gone, its start stays. */
  const again = (store: Store, id: string) => store.updateSession(id, ({ endedAt: _endedAt, endedAsking: _endedAsking, ...s }) => ({ ...s, state: "working" }));
  /** `id` ends at LATER, as its adapter records it; `asking`: with a question open, which goes with it. */
  const end = (store: Store, id: string, asking = false) => {
    if (asking) store.closeOpen(id, { status: "dismissed" });
    return store.updateSession(id, ({ readAt: _readAt, ...s }) => ({ ...s, ...(asking ? { endedAsking: true } : {}), state: "ended", endedAt: LATER.toISOString() }));
  };
  /** What the desk's timer records of the closed projects (startServer). */
  const timer = (store: Store) => () => recordReopened(store);
  /** What a phone's push counts on `state`, as the timer counts it. */
  const pushed = (state: DeskState) => pushedKeys(state.questions.filter((q) => q.status === "open"), state.sessions, state.reviews, state.reviewAlertsSince, names(state.closedProjects));
  const inode = (store: Store) => fs.statSync(store.paths.closedProjects, { bigint: true }).ino;

  it("keeps open, with what it left, a project whose session ran again under its own id after it was closed and ended asking", () => {
    const store = testStore();
    boards(EARLIER, "shop");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    again(store, "s1");
    assert.deepEqual(names(deskStateOf(store).closedProjects), [], "open while it runs");
    const review = store.publishReview({ sessionId: "s1", title: "Checkout", html: "<!doctype html><title>Checkout</title><p>one</p>" });
    store.ask({ sessionId: "s1", kind: "question", text: "Ship it?" });
    end(store, "s1", true);
    assert.deepEqual(names(store.closedProjects([])), ["shop"], "the timer has not run: its closing is still in the file");
    const state = deskStateOf(store);
    assert.equal(state.sessions.find((s) => s.id === "s1")?.startedAt.localeCompare(store.closedProjects([])[0]?.closedAt ?? ""), -1, "it started before the closing");
    assert.deepEqual([names(state.closedProjects), boardsOf(state)], [[], ["shop"]], "its end, after the closing, says it ran since");
    assert.equal(state.sessions.find((s) => s.id === "s1")?.endedAsking, true);
    assert.deepEqual(pushed(state), [`review ${review.id} 1`], "its review counts for the phone");
  });

  it("records that a project came back while its session runs again, whatever is clicked meanwhile, and keeps it open once that session ends", () => {
    boards(EARLIER, "shop", "api");
    for (const meanwhile of ["the timer", "another project closed", "nothing"] as const) {
      const store = testStore();
      session(store, "s1", "shop");
      closeProject(store, "shop");
      const tick = timer(store);
      const written = inode(store);
      tick();
      assert.equal(inode(store), written, `${meanwhile}: every closing in force, the timer writes nothing`);
      again(store, "s1");
      if (meanwhile === "the timer") tick();
      if (meanwhile === "another project closed") closeProject(store, "api");
      assert.deepEqual(names(store.closedProjects([])), { "the timer": [], "another project closed": ["api"], nothing: ["shop"] }[meanwhile], meanwhile);
      const review = store.publishReview({ sessionId: "s1", title: "Checkout", html: "<!doctype html><title>Checkout</title><p>one</p>" });
      end(store, "s1", true);
      const state = deskStateOf(store);
      assert.deepEqual([names(state.closedProjects), boardsOf(state).includes("shop"), pushed(state)], [meanwhile === "another project closed" ? ["api"] : [], true, [`review ${review.id} 1`]], meanwhile);
      tick();
      assert.deepEqual(names(store.closedProjects([])), meanwhile === "another project closed" ? ["api"] : [], `${meanwhile}: recorded by the next run of the timer at the latest`);
    }
  });

  it("counts for the phones without writing: a closing out of force stays in the file until the timer records it", async () => {
    const store = testStore();
    boards(EARLIER, "shop");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    const check = pushWhatNeedsYou(store, new Push(store.paths.push));
    again(store, "s1");
    await check();
    assert.deepEqual(names(store.closedProjects([])), ["shop"], "the phones' check reads only: a write that fails cannot fail it");
    timer(store)();
    assert.deepEqual(names(store.closedProjects([])), []);
  });

  it("keeps a project that came back open once the session that brought it back leaves the store", () => {
    const store = testStore();
    boards(EARLIER, "shop", "api");
    session(store, "s1", "shop");
    closeProject(store, "shop");
    closeProject(store, "api");
    const tick = timer(store);
    session(store, "s2", "shop", "working");
    end(store, "s2");
    tick();
    assert.deepEqual(names(store.closedProjects([])), ["api"], "its reopening is recorded: the closing left the file, the other one kept");
    const archived = store.archiveOlderThan(new Date("2027-06-01T00:00:00.000Z"), undefined);
    assert.deepEqual([archived.sessions, store.listSessions().map((s) => s.id)], [2, []], "the sessions archived");
    assert.deepEqual([names(deskStateOf(store).closedProjects), boardsOf(deskStateOf(store))], [["api"], ["shop"]], "still open: the developer never closed it twice");
    tick();
    assert.deepEqual(names(deskStateOf(store).closedProjects), ["api"]);
  });

  it("opens a closed project again when the developer forgets a session of it found gone with no end, read since or not", () => {
    const store = testStore();
    store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "working", process: { pid: 2 ** 31 - 1, ancestors: [] } });
    closeProject(store, "shop");
    const closedAt = store.closedProjects([])[0]?.closedAt ?? "";
    assert.deepEqual(names(deskStateOf(store).closedProjects), ["shop"], "found gone, it holds the project open no more");
    const forgotten = store.forgetSession("s1").session;
    assert.ok((forgotten.endedAt ?? "") > closedAt, "the end the desk gives it is after the closing");
    assert.deepEqual(names(deskStateOf(store).closedProjects), [], "an end after the closing, whatever wrote it: open again");
    store.markSessionUnread("s1");
    assert.deepEqual(names(deskStateOf(store).closedProjects), [], "marked unread, as open");
    store.markSessionRead("s1");
    assert.deepEqual(names(deskStateOf(store).closedProjects), [], "and read again");
    timer(store)();
    assert.deepEqual(names(store.closedProjects([])), [], "its reopening is recorded");
  });

  it("closes a project the desk has only through an open review, and none once that review is closed", () => {
    const store = testStore();
    session(store, "s1", "docs");
    const review = store.publishReview({ sessionId: "s1", title: "Search", html: "<!doctype html><title>Search</title><p>one</p>" });
    fs.rmSync(store.paths.session("s1"));
    assert.deepEqual([store.listSessions(), deskStateOf(store).boards], [[], []], "no session and no board of that name");
    closeProject(store, "docs");
    assert.deepEqual(names(deskStateOf(store).closedProjects), ["docs"]);
    reopenProject(store, "docs");
    store.closeReview(review.id);
    assert.throws(() => closeProject(store, "docs"), (e: unknown) => e instanceof MissingError && e.message === 'no project "docs" on the desk: no session, no board and no open review has that name');
  });

  it("counts for a phone nothing that waits in a closed project", () => {
    const store = testStore();
    session(store, "s1", "shop");
    session(store, "s2", "api", "working");
    const asked = store.ask({ sessionId: "s1", kind: "question", text: "Ship it?" });
    const other = store.ask({ sessionId: "s2", kind: "question", text: "Merge it?" });
    const sessions = store.listSessions();
    assert.deepEqual(pushedKeys([asked, other], sessions, [], "", []), [asked.id, other.id]);
    assert.deepEqual(pushedKeys([asked, other], sessions, [], "", ["shop"]), [other.id]);
    const review = store.publishReview({ sessionId: "s1", title: "Checkout", html: "<p>one</p>" });
    const since = store.reviewAlertsSince([]);
    assert.deepEqual(pushedKeys([], sessions, [review], since, []), [`review ${review.id} 1`]);
    assert.deepEqual(pushedKeys([], sessions, [review], since, ["shop"]), []);
  });
});

describe("closed projects: the routes", () => {
  let root = "";
  let saved: string | undefined;
  let store: Store;
  let desk: Awaited<ReturnType<typeof serve>>;
  let secret = "";
  beforeEach(async () => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(fs.realpathSync(tempHome()), "boards");
    process.env.AGENT_DESK_BOARDS = root;
    writeBoards(root, { shop: BOARD });
    fs.utimesSync(path.join(root, "shop", "board.md"), EARLIER, EARLIER);
    store = testStore();
    session(store, "s1", "shop");
    session(store, "s2", "web shop/2", "ended");
    secret = store.secret();
    desk = await serve(store);
  });
  afterEach(async () => {
    await desk.close();
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });
  const post = (route: string, headers: Record<string, string> = {}, body = "{}") =>
    fetch(desk.base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: desk.base, "X-Agent-Desk-Secret": secret, ...headers }, body });
  const state = async () => (await (await fetch(desk.base + "/api/state")).json()) as DeskState;
  const closed = async () => (await state()).closedProjects.map((p) => p.name);

  it("closes and reopens a project by its name, the state following at once", async () => {
    const before = await fetch(desk.base + "/api/state");
    const res = await post("/api/projects/shop/close");
    assert.deepEqual([res.status, await res.json()], [200, { closed: "shop" }]);
    const after = await fetch(desk.base + "/api/state", { headers: { "If-None-Match": before.headers.get("etag") ?? "" } });
    assert.equal(after.status, 200, "a new state");
    const got = (await after.json()) as DeskState;
    assert.deepEqual([got.closedProjects.map((p) => p.name), got.boards.map((b) => b.project)], [["shop"], []]);
    assert.equal((await post("/api/projects/shop/close")).status, 200, "closing it again does not fail");
    const back = await post("/api/projects/shop/reopen");
    assert.deepEqual([back.status, await back.json()], [200, { reopened: "shop" }]);
    assert.deepEqual([await closed(), (await state()).boards.map((b) => b.project)], [[], ["shop"]]);
    assert.equal((await post("/api/projects/shop/reopen")).status, 200, "reopening it again does not fail");
  });

  it("takes a name as its sessions give it, percent-encoded in the path", async () => {
    assert.equal((await post(`/api/projects/${encodeURIComponent("web shop/2")}/close`)).status, 200);
    assert.deepEqual(await closed(), ["web shop/2"]);
    assert.equal((await post(`/api/projects/${encodeURIComponent("web shop/2")}/reopen`)).status, 200);
    assert.deepEqual(await closed(), []);
  });

  it("refuses a name no session could give, a project with a session running, and one the desk does not have", async () => {
    for (const [segment, why] of [
      ["%20", /^project: must not be empty$/],
      ["x".repeat(201), /^project: text longer than 200 characters$/],
      ["%E0%A4%A", /^project: "%E0%A4%A" is not percent-encoded text \(URI malformed\)$/],
    ] as const) {
      for (const action of ["close", "reopen"]) {
        const res = await post(`/api/projects/${segment}/${action}`);
        assert.equal(res.status, 400, `${segment} ${action}`);
        assert.match(((await res.json()) as { error: string }).error, why);
      }
    }
    session(store, "s3", "shop", "working");
    const running = await post("/api/projects/shop/close");
    assert.deepEqual([running.status, await running.json()], [409, { error: 'project "shop" stays open: 1 session of it is running; close it once none runs' }]);
    const missing = await post("/api/projects/nowhere/close");
    assert.deepEqual([missing.status, await missing.json()], [404, { error: 'no project "nowhere" on the desk: no session, no board and no open review has that name' }]);
    assert.equal((await post("/api/projects/shop/delete")).status, 404, "no other action on a project");
    assert.equal((await post("/api/projects/shop/close", {}, "[]")).status, 400, "a body that is no object");
    assert.equal((await post("/api/projects/shop/close", { "Content-Type": "text/plain" })).status, 400, "a body that is not JSON");
    assert.equal(fs.existsSync(store.paths.closedProjects), false, "nothing closed");
  });

  it("closes and reopens only for the page: its secret, its exact origin, a POST", async () => {
    for (const action of ["close", "reopen"]) {
      const route = `/api/projects/shop/${action}`;
      assert.equal((await post(route, { "X-Agent-Desk-Secret": "0".repeat(64) })).status, 403, "another secret");
      assert.equal((await fetch(desk.base + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: desk.base }, body: "{}" })).status, 403, "no secret");
      assert.equal((await post(route, { Origin: "http://evil.example" })).status, 403, "another origin");
      assert.equal((await post(route, { Origin: desk.base.replace("127.0.0.1", "localhost") + "0" })).status, 403, "another port");
      assert.equal((await fetch(desk.base + route)).status, 404, "no GET");
      assert.equal((await fetch(desk.base + route, { method: "PUT", headers: { "Content-Type": "application/json", Origin: desk.base, "X-Agent-Desk-Secret": secret }, body: "{}" })).status, 405, "no PUT");
    }
    assert.equal(fs.existsSync(store.paths.closedProjects), false, "nothing closed");
  });

  it("closes from the tailnet only behind the PIN, from its https origin", async () => {
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const far = await serve(store, remote);
    const http = await import("node:http");
    const call = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: far.port, method: "POST", path: "/api/projects/shop/close", headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end("{}");
      });
    try {
      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, secret).unlock("424242").split(";")[0] ?? "";
      const locked = { Host: remote.host, "Tailscale-User-Login": remote.user, "Content-Type": "application/json", "X-Agent-Desk-Secret": secret, Origin: `https://${remote.host}` };
      assert.equal(await call(locked), 401, "locked until the PIN");
      assert.equal(await call({ ...locked, Cookie: cookie, Origin: `http://${remote.host}` }), 403, "from its https origin only");
      assert.equal(await call({ ...locked, Cookie: cookie, "Tailscale-User-Login": "someone@else.com" }), 421, "another Tailscale account");
      assert.equal(fs.existsSync(store.paths.closedProjects), false, "nothing closed so far");
      assert.equal(await call({ ...locked, Cookie: cookie }), 200);
      assert.deepEqual(store.closedProjects([]).map((p) => p.name), ["shop"]);
    } finally {
      await far.close();
    }
  });
});
