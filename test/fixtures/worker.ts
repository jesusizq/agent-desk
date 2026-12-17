// Child process used by the concurrency tests: `worker.ts <home> <task> <count>`.
import * as fs from "node:fs";
import fsModule from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { handleHook, readHookInput } from "../../adapters/claude-code/hooks.ts";
import { addCard, archiveSeen, cardSha, restoreSeen } from "../../src/board/board.ts";
import { boardsRoot, changeBoard } from "../../src/board/file.ts";
import { passCard } from "../../src/board/pass.ts";
import { lockRules } from "../../src/core/proc.ts";
import { readJson, withLock, writeJson } from "../../src/store/fsx.ts";
import { AlreadySent, StaleReview, Store } from "../../src/store/store.ts";
import { addSteps } from "./steps.ts";

const [home, task, count] = process.argv.slice(2);
if (!home || !task || !count) throw new Error("usage: worker.ts <home> <task> <count>");
const store = new Store(home);
/** Ends this process by SIGKILL, so no catch, finally or put-back of the writer runs. */
const die = (): never => {
  process.kill(process.pid, "SIGKILL");
  // SIGKILL ends the process before kill returns; this only makes sure nothing else runs.
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};

if (task === "board-add") {
  // One writer of several adding cards to the board of project "shop" under AGENT_DESK_BOARDS.
  for (let i = 0; i < Number(count); i++) {
    changeBoard(boardsRoot(), "shop", (p) => addCard(p, { title: `card ${process.pid}-${i}`, column: "Todo" }));
  }
} else if (task === "board-archive") {
  // One writer of several taking the first Done card of "shop" to its archive, when there is one.
  for (let i = 0; i < Number(count); i++) {
    changeBoard(boardsRoot(), "shop", (p, archive) => {
      const first = p.board.columns.find((c) => c.name === "Done")?.cards[0];
      return first === undefined ? { changed: false, why: "no card in Done" } : archiveSeen(p, archive(), { card: first.title, from: "Done" }, () => ({ live: new Set(), holder: (lock) => lock }));
    });
  }
} else if (task.startsWith("board-crash-")) {
  // One writer adding the card titled <count> to "shop", killed by SIGKILL (no catch, finally or put-back runs) at the rename the
  // task names: board-crash-before-last (board.last's), board-crash-before-board or board-crash-after-board (board.md's).
  const point = task.slice("board-crash-".length);
  const dir = path.join(boardsRoot(), "shop");
  const real = fsModule.renameSync;
  fsModule.renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    const target = String(to);
    if ((point === "before-last" && target === path.join(dir, "board.last")) || (point === "before-board" && target === path.join(dir, "board.md"))) die();
    real(from, to);
    if (point === "after-board" && target === path.join(dir, "board.md")) die();
  };
  syncBuiltinESMExports();
  changeBoard(boardsRoot(), "shop", (p) => addCard(p, { title: count, column: "Todo" }), { lost: () => {} });
  throw new Error(`${task}: the write ended without reaching the rename it dies at`);
} else if (task.startsWith("entry-crash-")) {
  // Adds conversation entries, killed by SIGKILL as a hook is at its time limit: entry-crash-<what>-<point>. <what> is `steps` (addSteps up
  // to <count>), `message` (the developer's <count>) or `hook` (the hook input <count>); <point>, `staged` (no entry renamed into
  // place yet), `partly` (2 were), `uncounted` (all were, the session's write not) or `counted` (the session's write too, nothing after it).
  const [what, point] = task.slice("entry-crash-".length).split("-");
  const real = fsModule.renameSync;
  let entries = 0;
  fsModule.renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    const dir = path.dirname(String(to));
    const entry = path.dirname(dir) === store.paths.messagesDir;
    const counts = entries > 0 && dir === store.paths.sessionsDir;
    if (entry ? point === "staged" || (point === "partly" && entries === 2) : point === "uncounted" && counts) die();
    real(from, to);
    if (point === "counted" && counts) die();
    if (entry) entries++;
  };
  syncBuiltinESMExports();
  if (what === "steps") addSteps(store, Number(count));
  else if (what === "message") store.addMessage({ sessionId: "s1", from: "developer", text: count, via: "terminal" });
  else handleHook(readHookInput(count), { store, env: process.env, sessionProcess: () => undefined });
  throw new Error(`${task}: the add ended without reaching the rename it dies at`);
} else if (task.startsWith("hook-killed-")) {
  // Runs the hook whose input is <count>, killed by SIGKILL before its file operation number <n> (hook-killed-<n>), counted once it opens the transcript.
  const before = Number(task.slice("hook-killed-".length));
  const { transcript_path } = JSON.parse(count) as { transcript_path: string };
  let done = -1;
  const counted = <A extends unknown[], R>(real: (...args: A) => R) => (...args: A): R => {
    if (done < 0 && args[0] === transcript_path) done = 0;
    if (done >= 0 && ++done === before) die();
    return real(...args);
  };
  for (const name of ["openSync", "readSync", "writeSync", "writeFileSync", "fsyncSync", "closeSync", "renameSync", "linkSync", "rmSync", "readdirSync"] as const) Object.assign(fsModule, { [name]: counted(fsModule[name] as (...args: unknown[]) => unknown) });
  syncBuiltinESMExports();
  handleHook(readHookInput(count), { store, env: process.env, sessionProcess: () => undefined });
} else if (task === "board-restore") {
  // One writer of several taking the archive's first card of "shop" back to its board, when there is one.
  for (let i = 0; i < Number(count); i++) {
    changeBoard(boardsRoot(), "shop", (p, archive) => {
      const archived = archive();
      const first = archived.cards[0];
      return first === undefined ? { changed: false, why: "no archived card" } : restoreSeen(p, archived, { card: first.card.title, at: 0, sha: cardSha(archived, first) });
    });
  }
} else if (task === "increment") {
  const file = path.join(home, "counter.json");
  for (let i = 0; i < Number(count); i++) {
    withLock(file, () => {
      const n = (readJson(file) as number | undefined) ?? 0;
      writeJson(file, n + 1);
    });
  }
} else if (task === "review-state") {
  // One device of several writing the same review's state, each op on its own key and one shared.
  const [review] = store.listReviews();
  if (!review) throw new Error("no review to write to");
  for (let i = 0; i < Number(count); i++) {
    store.changeReviewState(review.id, { round: 1, ops: [{ op: "set", key: `${process.pid}-${i}`, value: String(i) }, { op: "set", key: "shared", value: String(process.pid) }] }, "remote");
  }
} else if (task === "review-late") {
  // One device of several handing over round 1's late answers once round 2 is out, each op on its own key and one shared;
  // each line out says the revision a hand-over arrived as and what it set the shared key to.
  const [review] = store.listReviews();
  if (!review) throw new Error("no review to write to");
  for (let i = 0; i < Number(count); i++) {
    const shared = `${process.pid}:${i}`;
    const { rev } = store.keepLateAnswers(review.id, { round: 1, ops: [{ op: "set", key: `${process.pid}-${i}`, value: String(i) }, { op: "set", key: "shared", value: shared }] });
    process.stdout.write(`${rev} ${shared}\n`);
  }
} else if (task === "review-state-or-late") {
  // A device marking in round 1 while round 2 is published: a change the desk refuses as stale goes as round 1's late answers.
  const [review] = store.listReviews();
  if (!review) throw new Error("no review to write to");
  for (let i = 0; i < Number(count); i++) {
    const change = { round: 1, ops: [{ op: "set" as const, key: `k${i}`, value: String(i) }] };
    try {
      store.changeReviewState(review.id, change, "remote");
    } catch (error) {
      if (!(error instanceof StaleReview)) throw error;
      store.keepLateAnswers(review.id, change);
    }
  }
} else if (task === "take") {
  const got: string[] = [];
  for (let i = 0; i < Number(count); i++) got.push(...store.takeInbox("s1").map((e) => e.questionId));
  process.stdout.write(JSON.stringify(got));
} else if (task === "message") {
  for (let i = 0; i < Number(count); i++) store.addMessage({ sessionId: "s1", from: "session", text: `step ${process.pid}-${i}`, step: true });
} else if (task === "send-once") {
  // One device of several posting the same message from the desk, with one send id, all from the time in
  // <home>/go so the posts meet: prints how many it delivered.
  const go = Number(fs.readFileSync(path.join(home, "go"), "utf8"));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, go - Date.now()));
  let delivered = 0;
  for (let i = 0; i < Number(count); i++) {
    try {
      store.messageFromDesk("s1", "use pnpm", [], { sendId: "0b6f3c1e-8f4a-4d2b-9c7e-1a2b3c4d5e6f" });
      delivered++;
    } catch (error) {
      if (!(error instanceof AlreadySent)) throw error;
    }
  }
  process.stdout.write(String(delivered));
} else if (task === "activity") {
  for (let i = 0; i < Number(count); i++) store.updateSession("s1", (s) => ({ ...s, activity: `Edit ${process.pid}-${i}` }));
} else if (task === "agent") {
  for (let i = 0; i < Number(count); i++) store.upsertAgent("s1", "builder", { activity: `step ${process.pid}-${i}` });
} else if (task === "add") {
  for (let i = 0; i < Number(count); i++) store.addAgent("s1", "worker", { ref: `${process.pid}-${i}` });
} else if (task === "rename") {
  for (let i = 0; i < Number(count); i++) store.renameAgent("s1", "worker", "build-api");
} else if (task === "report") {
  for (let i = 0; i < Number(count); i++) store.upsertAgent("s1", "build-api", { summary: "Builds the API" });
} else if (task === "decide") {
  for (let i = 0; i < Number(count); i++) {
    const asked = store.ask({ sessionId: "s1", kind: "question", text: `Decided ${process.pid}-${i}?` });
    store.closeOpen("s1", { answer: `yes ${process.pid}-${i}`, which: (q) => q.id === asked.id });
  }
} else if (task === "seen-result") {
  const [result] = store.listResults();
  if (!result) throw new Error("no result to mark");
  for (let i = 0; i < Number(count); i++) store.markResultSeen(result.id);
} else if (task === "unanswered") {
  const runs: { reopened: number; alreadyOpen: number }[] = [];
  for (let i = 0; i < Number(count); i++) {
    const { reopened, alreadyOpen } = store.unanswered("s1");
    runs.push({ reopened: reopened.length, alreadyOpen: alreadyOpen.length });
  }
  process.stdout.write(JSON.stringify(runs));
} else if (task === "close-project") {
  // One device of several closing projects of its own at once.
  for (let i = 0; i < Number(count); i++) store.changeClosedProjects((kept, at) => [...kept, { name: `p-${process.pid}-${i}`, closedAt: at }]);
} else if (task === "forget") {
  for (let i = 0; i < Number(count); i++) store.forgetSession("s1");
} else if (task === "newer-end") {
  // A newer end of the turn records its end under the session's lock, held <count> ms, then marks what it replaces.
  const file = store.paths.session("s1");
  withLock(file, () => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(count));
    writeJson(file, { ...(readJson(file) as object), state: "waiting", turnEndedAt: new Date().toISOString() });
  });
  store.replaceOnceStands("s1", (q) => q.text === "Shall I fix only two?");
} else if (task === "card-pass") {
  // Passes card <count> of "shop" from cc-1 to cc-2 (passCard), stopping under the board's lock at the pass's first
  // notice, board.md written: it writes <home>/pass.ready there, and goes on once <home>/pass.go exists.
  const [ready, go] = [path.join(home, "pass.ready"), path.join(home, "pass.go")];
  let stopped = false;
  const paused = new Proxy(store, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        if (key === "adoptBoardNotices" && !stopped) {
          stopped = true;
          fs.writeFileSync(ready, "");
          while (!fs.existsSync(go)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
  const problems: string[] = [];
  const passed = passCard(paused, boardsRoot(), "shop", count, { from: "cc-1", to: "cc-2" }, lockRules(store.listSessions(problems)), problems);
  if (!passed.changed) throw new Error(`card-pass: not passed: ${passed.why}`);
  if (!stopped) throw new Error("card-pass: the pass wrote no notice, so it never stopped");
} else {
  throw new Error(`unknown task ${task}`);
}
