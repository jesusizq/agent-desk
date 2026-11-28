import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { describeError, ErrorLog, LOG_SHARE_PER_MINUTE, REPEAT_QUIET_MS } from "../src/store/error-log.ts";
import { StorePaths } from "../src/store/paths.ts";
import { withLock } from "../src/store/fsx.ts";
import { PAGE_ERRORS_KEPT_PER_MINUTE, PageErrors } from "../src/server/page-errors.ts";
import { PAGE_ERROR_MAX, PAGE_ERRORS_BATCH_MAX } from "../src/web/error-rules.js";
import { addSession, serve, tempHome, testStore } from "./helpers.ts";

const exec = promisify(execFile);
const CLI = path.join(import.meta.dirname, "..", "src", "cli", "main.ts");
const LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z (server|page|cli|adapter) \S/;
const ADAPTER = path.join(import.meta.dirname, "..", "adapters", "claude-code", "main.ts");
const ERROR_LOG_TS = path.join(import.meta.dirname, "..", "src", "store", "error-log.ts");
const PATHS_TS = path.join(import.meta.dirname, "..", "src", "store", "paths.ts");
/** The error log of a store at `home`. */
const logIn = (home = tempHome(), maxBytes?: number) => new ErrorLog(new StorePaths(home), maxBytes);

/** What `fn` writes to stderr, kept off the test's output. */
async function stderrOf(fn: () => unknown): Promise<string> {
  const said: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk: string | Uint8Array) => (said.push(String(chunk)), true);
  try {
    await fn();
  } finally {
    process.stderr.write = write;
  }
  return said.join("");
}

const mode = (file: string) => fs.statSync(file).mode & 0o777;

describe("error log", () => {
  it("keeps one private line per error, escaping what would break the line or steer a terminal", async () => {
    const store = testStore();
    const said = await stderrOf(() => store.errors.report("server", "POST /api/sessions/s1/keys", new Error("tmux failed\n\u001b[31mred")));
    assert.match(said, /^agent-desk: POST \/api\/sessions\/s1\/keys: Error: tmux failed\n/, "said on stderr as before");
    const lines = store.errors.last(10);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", LINE);
    assert.match(lines[0] ?? "", / server POST \/api\/sessions\/s1\/keys: Error: tmux failed\\n\\u\{1b\}\[31mred\\n {4}at /, "the stack on the same line");
    assert.equal(mode(store.paths.errorLog), 0o600);
    assert.equal(mode(store.paths.logsDir), 0o700);
  });

  it("cuts a runaway message", () => {
    const log = logIn();
    log.append("page", "x".repeat(20_000));
    const [line] = log.last(1);
    assert.ok((line ?? "").length < 8100, `cut, ${line?.length} characters`);
    assert.match(line ?? "", /… \(12000 more characters\)$/);
  });

  it("escapes the backslash itself, so a literal \\n never reads as a line break", () => {
    const log = logIn();
    log.append("server", "a literal \\n, then a break\nand C:\\dir");
    assert.match(log.last(1)[0] ?? "", / server a literal \\\\n, then a break\\nand C:\\\\dir$/);
  });

  it("cuts between characters, never inside an escape", () => {
    const log = logIn();
    log.append("page", `${"x".repeat(7998)}\u0001${"y".repeat(10)}`);
    const line = log.last(1)[0] ?? "";
    assert.match(line, / x{7998}… \(11 more characters\)$/, "the escape that would pass the cut goes whole to the part cut");
    log.append("page", `${"x".repeat(7999)}\\${"y".repeat(10)}`);
    assert.match(log.last(1)[0] ?? "", / x{7999}… \(11 more characters\)$/, "an escaped backslash is not split either");
  });

  it("reports what cannot be turned into text without throwing", async () => {
    const store = testStore();
    const strange = Object.create(null) as object;
    await stderrOf(() => assert.doesNotThrow(() => store.errors.report("server", "a strange rejection", strange)));
    assert.match(store.errors.last(1)[0] ?? "", / server a strange rejection: a thrown object that cannot be turned into text$/);
  });

  it("keeps an error's name and message where its stack holds only the frames (Safari, Firefox)", () => {
    const safari = new TypeError("undefined is not an object (evaluating 'card.id')");
    Object.defineProperty(safari, "stack", { value: "render@https://desk.example/app.js:12:3\nglobal code@https://desk.example/app.js:1:1" });
    assert.equal(describeError(safari), "TypeError: undefined is not an object (evaluating 'card.id')\nrender@https://desk.example/app.js:12:3\nglobal code@https://desk.example/app.js:1:1");
    const v8 = new Error("tmux failed");
    assert.equal(describeError(v8), v8.stack, "V8's stack, which starts with them, is kept as it is");
    const framed = new Error("render");
    Object.defineProperty(framed, "stack", { value: "render@https://desk.example/app.js:12:3" });
    assert.equal(describeError(framed), "Error: render\nrender@https://desk.example/app.js:12:3", "a frame that holds the message is no name and message");
    const bare = new RangeError("too far");
    Object.defineProperty(bare, "stack", { value: undefined });
    assert.equal(describeError(bare), "RangeError: too far", "no stack at all: its name and message");
  });

  it("reads the last lines only once a writer holding the log's lock is done", async () => {
    const log = logIn();
    const file = log.file;
    log.append("server", "before");
    const holder = `import { withLock } from ${JSON.stringify(path.join(import.meta.dirname, "..", "src", "store", "fsx.ts"))};
      withLock(process.argv[1], () => { console.log("held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800); });`;
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["--input-type=module", "-e", holder, file], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const start = Date.now();
    assert.deepEqual(log.last(5).map((l) => l.split(" ").slice(2).join(" ")), ["before"]);
    assert.ok(Date.now() - start >= 400, `waited for the writer, ${Date.now() - start} ms`);
    await new Promise((r) => child.once("exit", r));
    assert.ok(withLock(file, () => true), "and left the lock free");
  });

  it("rotates at its limit, keeping one log before it, and reads the last lines across both", () => {
    const log = logIn(tempHome(), 400);
    const file = log.file;
    for (let i = 0; i < 12; i++) log.append("server", `failure ${String(i).padStart(2, "0")} ${"-".repeat(40)}`);
    assert.ok(fs.statSync(file).size <= 400 && fs.statSync(log.previous).size <= 400, "neither passes the limit");
    assert.equal(mode(log.previous), 0o600);
    const all = log.last(100);
    assert.ok(all.length < 12, "the oldest are gone with the log rotated twice");
    const numbers = all.map((l) => Number(/failure (\d+)/.exec(l)?.[1]));
    assert.deepEqual(numbers, numbers.toSorted((a, b) => a - b), "oldest first");
    assert.equal(numbers.at(-1), 11);
    assert.deepEqual(log.last(2).map((l) => /failure (\d+)/.exec(l)?.[1]), ["10", "11"]);
    assert.ok(fs.readFileSync(log.previous, "utf8").includes(`failure ${String(numbers[0]).padStart(2, "0")}`), "the oldest kept are in errors.log.1");
  });

  it("loses and tears no line when several processes append and rotate at once", async () => {
    const home = tempHome();
    const [writers, each] = [4, 150];
    const script = `import { ErrorLog } from ${JSON.stringify(ERROR_LOG_TS)}; import { StorePaths } from ${JSON.stringify(PATHS_TS)};
      const log = new ErrorLog(new StorePaths(process.argv[1]), 1024 * 1024); // with -e, the first argument
      for (let i = 0; i < ${each}; i++) log.append("server", "writer " + process.argv[2] + " line " + i + " " + "y".repeat(200));`;
    await Promise.all(Array.from({ length: writers }, (_, w) => exec(process.execPath, ["--input-type=module", "-e", script, home, String(w)])));
    const lines = logIn(home).last(100_000);
    assert.equal(lines.length, writers * each, "every line kept");
    assert.ok(lines.every((l) => LINE.test(l) && /writer \d line \d+ y{200}$/.test(l)), "no line torn or mixed with another");

    const small = tempHome();
    const rotating = script.replace("1024 * 1024", "20_000");
    await Promise.all(Array.from({ length: writers }, (_, w) => exec(process.execPath, ["--input-type=module", "-e", rotating, small, String(w)])));
    const smallLog = logIn(small);
    const kept = smallLog.last(100_000);
    assert.ok(kept.every((l) => LINE.test(l) && /writer \d line \d+ y{200}$/.test(l)), "rotating under concurrent writers tears no line either");
    assert.ok(fs.statSync(smallLog.file).size <= 20_000 && fs.statSync(smallLog.previous).size <= 20_000, "and each log stays under its limit: one rotation at a time");
  });

  it("says once on stderr that it cannot write, never throwing at whoever reported", async () => {
    const home = tempHome();
    fs.writeFileSync(path.join(home, "logs"), "a file where the folder goes");
    const log = logIn(home);
    const said = await stderrOf(() => {
      log.report("server", "first failure");
      log.report("server", "second failure");
    });
    const told = said.split("\n").filter((l) => l.includes("could not write the error log"));
    assert.equal(told.length, 1, said);
    assert.match(told[0] ?? "", /could not write the error log .*errors\.log \(.*(EEXIST|ENOTDIR).*\); errors go to stderr only until it can/);
    assert.ok(said.includes("agent-desk: first failure\n") && said.includes("agent-desk: second failure\n"), "each error still said on stderr");
  });

  it("says the lines were written when only the record of repeats cannot be saved", async () => {
    const log = logIn();
    fs.mkdirSync(log.recentFile, { recursive: true }); // a folder where the record goes: read and saved, both fail
    const said = await stderrOf(() => log.report("server", "a failure"));
    assert.match(said, /^agent-desk: a failure\nagent-desk: the error log's lines were written, but its record of repeats .*errors\.recent\.json could not be saved, so until it can a repeat may go uncounted or be written twice: .*EISDIR/);
    assert.ok(!said.includes("could not write the error log"), said);
    assert.match(fs.readFileSync(log.file, "utf8"), / server a failure\n$/);
  });

  it("does not wait for the log's lock from a CLI command or a hook, saying on stderr that it keeps the failure there only", async () => {
    const log = logIn();
    log.append("server", "before");
    const holder = `import { withLock } from ${JSON.stringify(path.join(import.meta.dirname, "..", "src", "store", "fsx.ts"))};
      withLock(process.argv[1], () => { console.log("held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); });`;
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["--input-type=module", "-e", holder, log.file], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const start = Date.now();
    const said = await stderrOf(() => log.report("cli", "scan", new Error("no such folder")));
    assert.ok(Date.now() - start < 500, `returned after ${Date.now() - start} ms`);
    assert.match(said, /^agent-desk: scan: no such folder\nagent-desk: the error log .*errors\.log is held by another process \(.*errors\.log: locked by .*\), so this failure is not kept in it, only said on stderr\n$/);
    await new Promise((r) => child.once("exit", r));
    assert.deepEqual(log.last(5).map((l) => l.split(" ").slice(2).join(" ")), ["before"]);
  });
});

describe("the same error again, and floods", () => {
  const recentOf = (log: ErrorLog) => JSON.parse(fs.readFileSync(log.recentFile, "utf8")) as { repeats: { count: number }[] };

  it("writes a failure repeated across processes once, then one line counting the rest", async () => {
    const home = tempHome();
    for (let i = 0; i < 3; i++) {
      const out = await new Promise<number | null>((resolve) => {
        const child = execFile(process.execPath, [ADAPTER, "hook"], { env: { ...process.env, AGENT_DESK_HOME: home } }, () => resolve(child.exitCode));
        child.stdin?.end("not json");
      });
      assert.equal(out, 1);
    }
    const log = logIn(home);
    const written = () => fs.readFileSync(log.file, "utf8").split("\n").filter((l) => / adapter hook: /.test(l));
    assert.equal(written().length, 1, "three runs, one line");
    assert.equal(mode(log.recentFile), 0o600);
    assert.match(log.last(10).at(-1) ?? "", / adapter hook: \w*Error: hook input is not JSON.* \(2 more times until \S+ so far\)$/, "the count shown while it is still counted");
    log.append("server", "something else, past the quiet time", new Date(Date.now() + REPEAT_QUIET_MS + 1000));
    assert.equal(written().length, 2);
    assert.match(written()[1] ?? "", / adapter hook: \w*Error: hook input is not JSON.* \(2 more times until \d{4}-\d{2}-\d{2}T[\d:.]+Z\)$/, "one line counting the rest");
    assert.ok(!log.last(10).some((l) => l.endsWith("so far)")), "and no longer counted");
    assert.deepEqual(recentOf(log).repeats.map((r) => r.count), [0], "only the server's line is in the record now");
  });

  it("keeps at most a share of the log a minute from the CLI and the hooks across processes, when their text varies", async () => {
    const home = tempHome();
    const script = `import { ErrorLog } from ${JSON.stringify(ERROR_LOG_TS)}; import { StorePaths } from ${JSON.stringify(PATHS_TS)};
      const log = new ErrorLog(new StorePaths(process.argv[1]), 64 * 1024);
      for (let i = 0; i < 10; i++) log.keep("adapter", "status line not recorded: run " + process.argv[2] + " try " + i + " " + "w".repeat(150));`;
    // One after another: run at once, a hook that finds the lock taken keeps its failure on stderr only.
    for (let w = 0; w < 3; w++) await exec(process.execPath, ["--input-type=module", "-e", script, home, String(w)]);
    const log = logIn(home, 64 * 1024);
    const lines = log.last(1000);
    const bytes = lines.filter((l) => / adapter status line not recorded: run /.test(l)).reduce((n, l) => n + Buffer.byteLength(`${l}\n`), 0);
    assert.ok(bytes > 0 && bytes <= log.bytesPerMinute, `${bytes} bytes of the hooks' errors, at most ${log.bytesPerMinute}`);
    assert.equal(lines.filter((l) => / adapter more than 1024 bytes of adapter errors in a minute: the rest are dropped until /.test(l)).length, 1, "said once");
    log.append("cli", `another source has its own share ${"c".repeat(150)}`);
    assert.match(log.last(1)[0] ?? "", / cli another source has its own share c+$/);
  });

  it("leaves the server's own lines in the log through half an hour of the CLI and the hooks failing in a loop", () => {
    const log = logIn(tempHome(), 64 * 1024);
    const start = Date.parse("2026-11-28T10:00:00.000Z");
    log.append("server", "the server's own failure", new Date(start));
    for (let minute = 0; minute < 30; minute++) {
      for (let i = 0; i < 40; i++) {
        const at = new Date(start + minute * 60_000 + i * 1000);
        log.append("adapter", `hook PreToolUse (session s${i}): failed at try ${minute}.${i} ${"a".repeat(200)}`, at);
        log.append("cli", `scan: failed at try ${minute}.${i} ${"b".repeat(200)}`, at);
      }
    }
    assert.match(log.last(100_000)[0] ?? "", / server the server's own failure$/);
  });

  it("shows an error still being counted at its last time, among the lines, oldest first", () => {
    const log = logIn();
    const start = Date.parse("2026-11-28T10:00:00.000Z");
    log.append("server", "the same failure", new Date(start));
    log.append("server", "the same failure", new Date(start + 1000));
    log.append("server", "another failure", new Date(start + 2000));
    assert.deepEqual(log.last(10).map((l) => l.split(" ").slice(2).join(" ")), ["the same failure", "the same failure (1 more time until 2026-11-28T10:00:01.000Z so far)", "another failure"]);
    assert.match(log.last(1)[0] ?? "", / another failure$/, "the newest line is the last");
  });

  it("refuses a record of repeats whose text would not be one line, so a tampered record cannot fake a line or steer a terminal", () => {
    for (const tampered of ["fake\n2026-11-28T10:00:00.000Z server a line nobody wrote", "red \u001b[31m text"]) {
      const log = logIn();
      log.append("server", "before");
      const old = new Date(Date.now() - 2 * REPEAT_QUIET_MS).toISOString();
      fs.writeFileSync(log.recentFile, JSON.stringify({ repeats: [{ key: "0".repeat(32), source: "server", since: old, last: old, count: 1, text: tampered }], minutes: {} }));
      const problems: string[] = [];
      const shown = log.last(10, problems);
      assert.ok(shown.every((l) => !/[\n\u001b]/.test(l)), JSON.stringify(shown));
      assert.match(problems[0] ?? "", /\.text: holds a line break, control or invisible character the log escapes/);
      log.append("server", "after");
      const written = fs.readFileSync(log.file, "utf8");
      assert.ok(!written.includes("\u001b") && !written.includes("\n2026-11-28T10:00:00.000Z server a line nobody wrote"), written);
      assert.match(written, / server the error log's record of repeats could not be read/);
    }
  });

  it("replaces a record of repeats it cannot read, saying so once, and still shows the log", () => {
    for (const broken of ["{ not json", JSON.stringify({ repeats: "none", minutes: {} }), JSON.stringify({ repeats: [{ key: "x", source: "server", since: "now", last: "now", count: 1 }], minutes: {} })]) {
      const log = logIn();
      log.append("server", "before");
      fs.writeFileSync(log.recentFile, broken);
      const problems: string[] = [];
      assert.deepEqual(log.last(10, problems).map((l) => l.split(" ").slice(2).join(" ")), ["before"], broken);
      assert.match(problems[0] ?? "", /the errors being counted are not shown: .*errors\.recent\.json/, broken);
      log.append("server", "after");
      log.append("server", "after");
      const lines = log.last(10);
      assert.equal(lines.filter((l) => / server the error log's record of repeats could not be read, so it is replaced by an empty one/.test(l)).length, 1, `said once: ${broken}`);
      assert.equal(lines.filter((l) => / server after$/.test(l)).length, 1, "and counting again at once");
      assert.deepEqual(recentOf(log).repeats.map((r) => r.count), [1], `the record replaced holds only what came since: ${broken}`);
    }
  });
});

describe("POST /api/errors", () => {
  const entry = (message: string) => ({ message, path: "/", device: "phone" as const, count: 1 });

  it("keeps the page's errors behind the secret and the origin, refusing malformed bodies", async () => {
    const store = testStore();
    const secret = store.secret();
    const desk = await serve(store);
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${desk.base}/api/errors`, { method: "POST", headers: { "Content-Type": "application/json", Origin: desk.base, "X-Agent-Desk-Secret": secret, ...headers }, body: JSON.stringify(body) });
    try {
      const good = { entries: [{ message: "Page error: x is undefined\n    at render (app.js:1:2)", path: "/#rv=r-1", device: "phone", count: 3 }] };
      assert.equal((await post(good, { "X-Agent-Desk-Secret": "wrong" })).status, 403, "behind the secret");
      assert.equal((await post(good, { Origin: "http://evil.example" })).status, 403, "and the page's origin");
      const bad = [
        {},
        { entries: "boom" },
        { entries: [{ message: "", path: "/", device: "phone" }] },
        { entries: [{ message: "x".repeat(PAGE_ERROR_MAX + 1), path: "/", device: "phone" }] },
        { entries: [{ message: "x", path: "/".repeat(201), device: "phone" }] },
        { entries: [{ message: "x", path: "/", device: "toaster" }] },
        { entries: [{ message: "x", path: "/", device: "phone", count: 0 }] },
        { entries: Array.from({ length: PAGE_ERRORS_BATCH_MAX + 1 }, () => entry("x")) },
      ];
      for (const body of bad) assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 80));
      assert.deepEqual(store.errors.last(10), [], "nothing refused is kept");

      const res = await post(good);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { logged: 1, dropped: 0 });
      const [line] = store.errors.last(10);
      assert.match(line ?? "", LINE);
      assert.match(line ?? "", / page phone \/#rv=r-1: Page error: x is undefined\\n {4}at render \(app\.js:1:2\) \(3 times\)$/);
    } finally {
      await desk.close();
    }
  });

  it("keeps at most so many a minute from all pages, saying once that it drops the rest", () => {
    const store = testStore();
    const pageErrors = new PageErrors(store.errors);
    const now = Date.parse("2026-11-28T10:00:00.000Z");
    // Each batch its own texts: the same text again would only be counted (the record of repeats).
    const batchOf = (n: number) => Array.from({ length: PAGE_ERRORS_BATCH_MAX }, (_, i) => entry(`error ${n}.${i}`));
    const batch = batchOf(0);
    let logged = 0;
    let dropped = 0;
    for (let i = 0; i < 5; i++) {
      const r = pageErrors.keep(batchOf(i), now + i * 1000);
      [logged, dropped] = [logged + r.logged, dropped + r.dropped];
    }
    assert.equal(logged, PAGE_ERRORS_KEPT_PER_MINUTE);
    assert.equal(dropped, 5 * PAGE_ERRORS_BATCH_MAX - PAGE_ERRORS_KEPT_PER_MINUTE);
    const lines = store.errors.last(1000);
    assert.equal(lines.filter((l) => l.includes("the rest are dropped until 2026-11-28T10:01:00.000Z")).length, 1, "said once");
    assert.equal(lines.length, PAGE_ERRORS_KEPT_PER_MINUTE + 1);
    assert.deepEqual(pageErrors.keep(batch.slice(0, 1), now + 60_000), { logged: 1, dropped: 0 }, "a minute later, kept again");
  });

  it("counts the same page error again, with the times the page counted, spending none of the minute's lines on it", () => {
    const log = logIn();
    const pageErrors = new PageErrors(log, 2);
    const now = Date.parse("2026-11-28T10:00:00.000Z");
    assert.deepEqual(pageErrors.keep([{ ...entry("The same failure"), count: 3 }], now), { logged: 1, dropped: 0 });
    assert.deepEqual(pageErrors.keep([{ ...entry("The same failure"), count: 2 }, entry("The same failure")], now + 1000), { logged: 2, dropped: 0 });
    assert.deepEqual(pageErrors.keep([entry("Another failure")], now + 2000), { logged: 1, dropped: 0 }, "the minute's second line");
    assert.deepEqual(log.last(10).map((l) => l.split(" ").slice(2).join(" ")), [
      "phone /: The same failure (3 times)",
      "phone /: The same failure (3 more times until 2026-11-28T10:00:01.000Z so far)",
      "phone /: Another failure",
    ]);
  });

  it("keeps at most a share of the log a minute from the pages, so the server's own lines survive a page in a loop", () => {
    const log = logIn(tempHome(), 64 * 1024);
    log.append("server", "the server's own failure");
    const pageErrors = new PageErrors(log);
    const now = Date.parse("2026-11-28T10:00:00.000Z");
    // Other texts each minute, as a page in a loop with a varying error sends: the same again would only be counted.
    const big = (minute: number) => Array.from({ length: PAGE_ERRORS_BATCH_MAX }, (_, i) => entry(`error ${i} ${minute} ${"z".repeat(300)}`));
    const r = pageErrors.keep(big(0), now);
    const budget = 64 * 1024 * LOG_SHARE_PER_MINUTE;
    assert.ok(r.logged > 0 && r.logged < PAGE_ERRORS_BATCH_MAX, `some kept, the rest dropped: ${JSON.stringify(r)}`);
    const pageBytes = log.last(1000).filter((l) => / page phone \/: error /.test(l)).reduce((n, l) => n + Buffer.byteLength(`${l}\n`), 0);
    assert.ok(pageBytes <= budget, `${pageBytes} bytes of page errors, at most ${budget}`);
    assert.equal(log.last(1000).filter((l) => l.includes(`bytes of them in a minute: the rest are dropped until 2026-11-28T10:01:00.000Z`)).length, 1, "said once");
    for (let i = 1; i < 30; i++) pageErrors.keep(big(i), now + i * 60_000);
    assert.match(log.last(100_000)[0] ?? "", / server the server's own failure$/, "half an hour of a page in a loop leaves the server's line in the log");
  });

  it("logs the saved replies' unreadable file once while it lasts", async () => {
    const store = testStore();
    const desk = await serve(store);
    const get = () => fetch(`${desk.base}/api/replies`).then((r) => r.json() as Promise<{ problem?: string }>);
    const unreadable = () => store.errors.last(100).filter((l) => l.includes("saved replies unreadable")).length;
    try {
      fs.writeFileSync(store.paths.replies, "{ not json");
      assert.ok((await get()).problem, "the page is told at every GET");
      await get();
      assert.equal(unreadable(), 1, "the log once");
      fs.rmSync(store.paths.replies);
      assert.equal((await get()).problem, undefined);
      fs.writeFileSync(store.paths.replies, "{ not json");
      await get();
      assert.equal(unreadable(), 2, "again once it came back");
    } finally {
      await desk.close();
    }
  });

  it("keeps the state feed's problems", async () => {
    const store = testStore();
    store.stateDirs = () => {
      throw new Error("the store's folders cannot be listed");
    };
    const desk = await serve(store);
    const stream = new AbortController();
    try {
      await stderrOf(async () => {
        const res = await fetch(`${desk.base}/api/events`, { signal: stream.signal });
        assert.equal(res.status, 200);
        const end = Date.now() + 5000;
        while (!store.errors.last(10).some((l) => l.includes("the store's folders cannot be listed")) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      });
      assert.match(store.errors.last(10).join("\n"), / server (listing the store's folders to watch|checking the store for changes) failed: .*the store's folders cannot be listed/);
    } finally {
      stream.abort();
      await desk.close();
    }
  });

  it("is a write a device on the tailnet makes only once unlocked", async () => {
    const store = testStore();
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const desk = await serve(store, remote);
    const http = await import("node:http");
    const call = (route: string, headers: Record<string, string>, body: string) =>
      new Promise<{ status: number; cookie: string }>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: desk.port, method: "POST", path: route, headers: { Host: remote.host, "Tailscale-User-Login": remote.user, ...headers } }, (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, cookie: (res.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "" });
        });
        req.on("error", reject);
        req.end(body);
      });
    try {
      const write = { Origin: `https://${remote.host}`, "Content-Type": "application/json", "X-Agent-Desk-Secret": store.secret() };
      const body = JSON.stringify({ entries: [entry("from the phone")] });
      assert.equal((await call("/api/errors", write, body)).status, 401, "locked behind the PIN, with the secret too");
      assert.deepEqual(store.errors.last(10), []);
      const { setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const { cookie } = await call("/api/unlock", { Origin: `https://${remote.host}`, "Content-Type": "application/json" }, '{"pin":"424242"}');
      assert.equal((await call("/api/errors", { ...write, Cookie: cookie, "X-Agent-Desk-Secret": "wrong" }, body)).status, 403, "unlocked, still behind the secret");
      assert.equal((await call("/api/errors", { ...write, Cookie: cookie }, body)).status, 200);
      assert.match(store.errors.last(10).join("\n"), / page phone \/: from the phone$/);
    } finally {
      await desk.close();
    }
  });

  it("keeps a request handler's failure, with its method, URL and stack", async () => {
    const store = testStore();
    addSession(store);
    store.markSessionRead = () => {
      throw new Error("disk on fire");
    };
    const desk = await serve(store);
    try {
      let status = 0;
      const said = await stderrOf(async () => {
        const res = await fetch(`${desk.base}/api/sessions/s1/read`, { method: "POST", headers: { "Content-Type": "application/json", Origin: desk.base, "X-Agent-Desk-Secret": store.secret() }, body: "{}" });
        status = res.status;
      });
      assert.equal(status, 500);
      assert.match(said, /^agent-desk: POST \/api\/sessions\/s1\/read: Error: disk on fire\n/);
      const [line] = store.errors.last(10);
      assert.match(line ?? "", / server POST \/api\/sessions\/s1\/read: Error: disk on fire\\n {4}at /);
    } finally {
      await desk.close();
    }
  });

  it("answers a handler's failure that is not an Error with its text, not an empty body", async () => {
    const store = testStore();
    addSession(store);
    store.markSessionRead = () => {
      throw "disk on fire"; // as any dependency may throw
    };
    const desk = await serve(store);
    try {
      let res: Response | undefined;
      await stderrOf(async () => {
        res = await fetch(`${desk.base}/api/sessions/s1/read`, { method: "POST", headers: { "Content-Type": "application/json", Origin: desk.base, "X-Agent-Desk-Secret": store.secret() }, body: "{}" });
      });
      assert.equal(res?.status, 500);
      assert.deepEqual(await res?.json(), { error: "disk on fire" });
    } finally {
      await desk.close();
    }
  });
});

describe("agent-desk errors", () => {
  const cli = async (home: string, ...args: string[]) => {
    try {
      const { stdout } = await exec(process.execPath, [CLI, "errors", ...args], { env: { ...process.env, AGENT_DESK_HOME: home } });
      return { code: 0, out: stdout };
    } catch (error) {
      const e = error as { code: number; stderr: string };
      return { code: e.code, out: e.stderr };
    }
  };

  it("prints the last lines across both logs, oldest first, checking --last", async () => {
    const home = tempHome();
    const store = testStore(home);
    assert.match((await cli(home)).out, /^No errors logged in .*errors\.log\.\n$/);
    fs.mkdirSync(store.paths.logsDir, { recursive: true });
    fs.writeFileSync(`${store.paths.errorLog}.1`, Array.from({ length: 40 }, (_, i) => `2026-11-27T10:00:00.000Z server old ${i}\n`).join(""));
    for (let i = 0; i < 30; i++) store.errors.append("page", `new ${i}`);
    const all = (await cli(home)).out.trimEnd().split("\n");
    assert.equal(all.length, 50, "50 by default");
    assert.match(all[0] ?? "", / server old 20$/);
    assert.match(all.at(-1) ?? "", / page new 29$/);
    assert.deepEqual((await cli(home, "--last", "2")).out.trimEnd().split("\n").map((l) => l.split(" ").slice(2).join(" ")), ["new 28", "new 29"]);
    assert.equal((await cli(home, "--last", "100")).out.trimEnd().split("\n").length, 70);
    for (const bad of ["0", "-3", "two", "1.5"]) {
      const r = await cli(home, `--last=${bad}`);
      assert.equal(r.code, 2, bad);
      assert.match(r.out, /--last: expected an integer between 1 and 100000/, bad);
    }
  });
});

describe("failures of the CLI, the hooks and a crash, in the same log", () => {
  const run = (file: string, args: string[], home: string, input = "") =>
    new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = execFile(process.execPath, [file, ...args], { env: { ...process.env, AGENT_DESK_HOME: home } }, (error, _stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({ code: child.exitCode, stderr });
      });
      child.stdin?.end(input);
    });

  it("keeps a desk that could not start, and a command's refusal without its stack", async () => {
    const home = tempHome();
    const net = await import("node:net");
    const taken = net.createServer();
    await new Promise<void>((r) => taken.listen(0, "127.0.0.1", r));
    const port = (taken.address() as import("node:net").AddressInfo).port;
    try {
      const out = await run(CLI, ["serve", "--port", String(port)], home);
      assert.equal(out.code, 1, out.stderr);
      assert.match(out.stderr, new RegExp(`agent-desk: serve: port ${port} is in use`));
    } finally {
      taken.close();
    }
    const log = logIn(home);
    assert.match(log.last(10).join("\n"), new RegExp(` cli serve: Error: port ${port} is in use; is the desk already running\\? Use --port to pick another\\\\n {4}at `));
    assert.equal((await run(CLI, ["errors", "--last", "0"], home)).code, 2);
    assert.match(log.last(1)[0] ?? "", / cli errors: --last: expected an integer between 1 and 100000[^\\]*$/, "a refusal of the input, without a stack");
  });

  it("keeps a hook that failed, with its stack, and still exits so the session goes on", async () => {
    const home = tempHome();
    const out = await run(ADAPTER, ["hook"], home, "not json");
    assert.equal(out.code, 1, "a non-blocking exit");
    assert.match(out.stderr, /^agent-desk: hook: hook input is not JSON/);
    assert.match(logIn(home).last(10).join("\n"), / adapter hook: \w*Error: hook input is not JSON .*\\n {4}at /);
  });

  it("keeps an error that ends the process, which still ends as Node ends it", async () => {
    for (const [throws, said] of [
      ["setTimeout(() => { throw new Error('boom'); });", "ended by an uncaught error: Error: boom"],
      ["Promise.reject(new Error('nope'));", "ended by a promise rejected with no handler: Error: nope"],
    ] as const) {
      const home = tempHome();
      const script = `import { ErrorLog, keepCrashes } from ${JSON.stringify(ERROR_LOG_TS)}; import { StorePaths } from ${JSON.stringify(PATHS_TS)};
        keepCrashes(new ErrorLog(new StorePaths(process.argv[1])), "server");
        ${throws}`;
      const out = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
        const child = execFile(process.execPath, ["--input-type=module", "-e", script, home], (_error, _stdout, stderr) => resolve({ code: child.exitCode, stderr }));
      });
      assert.equal(out.code, 1, "Node's own exit code");
      assert.match(out.stderr, /Error: (boom|nope)/, "and its own report on stderr");
      assert.match(logIn(home).last(1)[0] ?? "", new RegExp(` server ${said.replace(/[()]/g, "\\$&")}\\\\n {4}at `));
    }
  });

  it("keeps a crash of a CLI command and of a hook, which each entry point watches for", async () => {
    // Throws once the entry point watches for crashes, after it is set up: with no watcher, nothing throws and nothing is kept.
    const later = path.join(tempHome(), "throw-later.mjs");
    fs.writeFileSync(later, `process.on("newListener", (event) => { if (event === "uncaughtExceptionMonitor") setImmediate(() => { throw new Error("thrown later"); }); });\n`);
    for (const [entry, args, source] of [[CLI, ["errors"], "cli"], [ADAPTER, ["hook"], "adapter"]] as const) {
      const home = tempHome();
      const child = execFile(process.execPath, ["--import", later, entry, ...args], { env: { ...process.env, AGENT_DESK_HOME: home } });
      // The hook's input never ends: it is still reading when the error is thrown, and waits on without a watcher.
      const stop = setTimeout(() => child.kill(), 15_000);
      const code = await new Promise<number | null>((resolve) => child.on("exit", resolve)).finally(() => clearTimeout(stop));
      assert.equal(code, 1, `${source}: ended by the error, not stopped waiting`);
      assert.match(logIn(home).last(5).join("\n"), new RegExp(` ${source} ended by an uncaught error: Error: thrown later\\\\n {4}at `), source);
    }
  });
});
