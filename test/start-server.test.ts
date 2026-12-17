import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { adaptersIn, NO_START, processAdapter, sessionStarter } from "../src/server/start.ts";
import { InputError } from "../src/core/check.ts";
import { START_MESSAGE_MAX_BYTES } from "../src/web/input-rules.js";
import type { Store } from "../src/store/store.ts";
import { FAKE_OFFER, type FakeStart, fakeStart, proveFake, until } from "./fake-start.ts";
import { serve, testStore } from "./helpers.ts";

describe("start: the endpoint", () => {
  let f: FakeStart;
  let store: Store;
  let base: string;
  let close: () => Promise<void>;
  let secret: string;
  let shop: string;
  const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret, ...headers }, body: JSON.stringify(body) });
  const start = (body: Record<string, unknown>) => post("/api/start", { adapter: "test", folder: shop, message: "add Apple Pay", startId: crypto.randomUUID(), ...body });

  beforeEach(async () => {
    f = fakeStart();
    proveFake(f);
    shop = path.join(fs.realpathSync(f.projects), "web-shop");
    fs.mkdirSync(shop);
    store = testStore();
    secret = store.secret();
    ({ base, close } = await serve(store, undefined, undefined, undefined, undefined, sessionStarter(f.setup)));
  });
  afterEach(async () => {
    await close();
    await f.close();
  });

  it("finds the adapters among the bin folder's agent-desk-<name> programs", () => {
    assert.deepEqual(adaptersIn(path.join(f.dir, "bin")).map((a) => a.name), ["test"]);
  });

  it("offers the adapters' tools and choices and the folders by name, with no confirming click, starting nothing", async () => {
    const res = await post("/api/start/options", {});
    assert.equal(res.status, 200);
    const options = (await res.json()) as { tools: unknown[]; places: { name: string }[]; scratch: { exists: boolean }; problems: string[] };
    assert.deepEqual(options.tools, [{ ...FAKE_OFFER, adapter: "test" }]);
    assert.deepEqual(options.places.map((p) => p.name), ["web-shop"]);
    assert.equal(options.scratch.exists, false, "no scratch folder: the page says how to make one");
    assert.deepEqual(options.problems, []);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(f.runs(), [], "reading the offer ran no tool");
    assert.throws(() => f.tmux("list-sessions"), "and opened no tmux window");
  });

  it("starts the adapter's command in a new tmux window, the message last after '--', once per start id", async () => {
    const startId = crypto.randomUUID();
    const res = await start({ startId, message: "-n; #(x) add Apple Pay;", command: ["/bin/sh", "-c", "evil"], argv: ["/bin/sh"] });
    assert.equal(res.status, 200, await res.clone().text());
    const started = (await res.json()) as { sessionId: string; folder: string; window: string; tool: string };
    assert.match(started.sessionId, /^[0-9a-f-]{36}$/);
    assert.equal(started.folder, shop);
    assert.equal(started.tool, "Test");
    await until(() => f.runs().length === 1);
    assert.deepEqual(f.runs()[0], { argv: ["--session-id", started.sessionId, "--", "-n; #(x) add Apple Pay;"], cwd: shop }, "the adapter's command, not the body's; untouched, no model or effort: the tool runs as configured");
    const again = await start({ startId, message: "-n; #(x) add Apple Pay;" });
    assert.deepEqual(await again.json(), started, "posted again, the first start's answer");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(f.runs().length, 1, "and no second session");
  });

  it("passes a model and an effort only as the developer changed them, each from the adapter's lists", async () => {
    const res = await start({ model: "small", message: "changed" });
    assert.equal(res.status, 200, await res.clone().text());
    const { sessionId } = (await res.json()) as { sessionId: string };
    const res2 = await start({ effort: "low", message: "effort only" });
    assert.equal(res2.status, 200, await res2.clone().text());
    await until(() => f.runs().length === 2);
    const argvOf = (m: string) => f.runs().find((r) => r.argv.at(-1) === m)?.argv;
    assert.deepEqual(argvOf("changed"), ["--session-id", sessionId, "--model", "small", "--", "changed"]);
    assert.deepEqual(argvOf("effort only")?.slice(2), ["--effort", "low", "--", "effort only"]);
  });

  it("opens beside the project's live session in its tmux session", async () => {
    f.tmux("new-session", "-d", "-s", "shop-work", "-c", shop, "--", f.tool, "--", "[stay]");
    const pane = f.tmux("list-panes", "-t", "=shop-work", "-F", "#{pane_id}").trim();
    store.upsertSession({ id: "live", provider: "Test", project: { name: "web-shop", dir: shop }, process: { pid: process.pid, ancestors: [] }, tmux: { socket: f.socket, pane, clients: [] } });
    const started = (await (await start({})).json()) as { window: string };
    assert.match(started.window, /^shop-work:\d+$/);
  });

  it("refuses, saying why, whatever it may not start, and starts nothing", async () => {
    store.upsertSession({ id: "gone", provider: "Test", project: { name: "old", dir: path.join(f.dir, "deleted-worktree") } });
    store.updateSession("gone", (s) => ({ ...s, state: "ended" }));
    store.upsertSession({ id: "running", provider: "Test", project: { name: "web-shop", dir: shop }, process: { pid: process.pid, ancestors: [] } });
    store.upsertSession({ id: "other-tool", provider: "Other", project: { name: "web-shop", dir: shop } });
    store.updateSession("other-tool", (s) => ({ ...s, state: "ended" }));
    for (const [body, why] of [
      [{ adapter: "nope" }, /not one this desk starts sessions with/],
      [{ adapter: "../test" }, /not one this desk starts sessions with/],
      [{ model: "huge" }, /model: "huge" is not one of big, small/],
      [{ effort: "max" }, /effort: "max" is not one of low, high/],
      [{ message: "   " }, /starts with a first message/],
      [{ message: "refuse me" }, /fake adapter refuses/],
      [{ message: "a".repeat(START_MESSAGE_MAX_BYTES + 1) }, /longer than/],
      [{ folder: "/etc" }, /neither a project/],
      [{ folder: `${shop}/../../..` }, /absolute folder path/],
      [{ resume: "never-seen" }, /recorded no conversation/],
      [{ resume: "running" }, /still running/],
      [{ resume: "gone", folder: undefined }, /is gone/],
      [{ resume: "other-tool", folder: undefined }, /not recorded from Test/],
      [{ resume: "other-tool", folder: f.projects }, /only in the folder it worked in/],
      [{ startId: "1" }, /startId/],
    ] as const) {
      const res = await start(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(((await res.json()) as { error: string }).error, why);
    }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(f.runs().length, 0);
  });

  it("resumes a recorded conversation in the folder it worked in, the message optional", async () => {
    const worktree = path.join(f.dir, "wt");
    fs.mkdirSync(worktree);
    store.upsertSession({ id: "past", provider: "Test", project: { name: "web-shop", dir: shop, worktree } });
    store.updateSession("past", (s) => ({ ...s, state: "ended" }));
    const res = await start({ resume: "past", folder: undefined, message: "" });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(((await res.json()) as { resumed: boolean }).resumed, true);
    await until(() => f.runs().length === 1);
    assert.deepEqual(f.runs()[0], { argv: ["--resume", "past"], cwd: worktree });
  });

  it("records the card a new session takes from a running session, and refuses one from a session not running or for a resume", async () => {
    store.upsertSession({ id: "holder", provider: "Test", project: { name: "web-shop", dir: shop } });
    const res = await start({ takeFrom: "holder", card: "a1b2c3", message: "go on with #a1b2c3" });
    assert.equal(res.status, 200, await res.clone().text());
    const { sessionId } = (await res.json()) as { sessionId: string };
    const take = store.takeCardTake(sessionId)?.take;
    assert.deepEqual(take && { ...take, at: "" }, { sessionId, project: "web-shop", card: "a1b2c3", from: "holder", at: "" }, "recorded under the new session's id before its window opened");
    assert.equal(store.takeCardTake(sessionId), undefined, "taken once");
    const refused = async (body: Record<string, unknown>, why: RegExp) => {
      const r = await start(body);
      assert.equal(r.status, 400);
      assert.match(((await r.json()) as { error: string }).error, why);
    };
    await refused({ takeFrom: "holder", card: "Pay button" }, /^card: expected a card's id/);
    await refused({ takeFrom: "nobody", card: "a1b2c3" }, /^takeFrom: no running session nobody/);
    store.upsertSession({ id: "past", provider: "Test", project: { name: "web-shop", dir: shop } });
    store.updateSession("past", (s) => ({ ...s, state: "ended" }));
    await refused({ takeFrom: "past", card: "a1b2c3" }, /^takeFrom: no running session past/);
    await refused({ resume: "past", folder: undefined, message: "", takeFrom: "holder", card: "a1b2c3" }, /^takeFrom: a resumed conversation takes no card/);
    await until(() => f.runs().length === 1);
    assert.deepEqual(fs.readdirSync(store.paths.cardTakesDir), [], "a refused start records nothing");
  });

  it("refuses a card taken into a folder of another project, and drops the take when tmux opens no window, starting nothing", async () => {
    store.upsertSession({ id: "holder", provider: "Test", project: { name: "web-shop", dir: shop } });
    const recipes = path.join(fs.realpathSync(f.projects), "recipes");
    fs.mkdirSync(recipes);
    const res = await start({ folder: recipes, takeFrom: "holder", card: "a1b2c3", message: "go on with #a1b2c3" });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, new RegExp(`^folder: card #a1b2c3 is of web-shop, and a session started in ${recipes} works on recipes, so it could not take it from session holder; .*nothing was started$`));
    const broken = sessionStarter({ ...f.setup, tmux: { socket: path.join(f.dir, "no-such-folder", "tmux.sock") } });
    await assert.rejects(broken.start(store, { adapter: "test", folder: shop, message: "go on with #a1b2c3", startId: crypto.randomUUID(), takeFrom: "holder", card: "a1b2c3" }), /tmux could not open the session's window/);
    assert.deepEqual(fs.readdirSync(store.paths.cardTakesDir), [], "the take of a window that did not open is dropped");
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(f.runs(), [], "nothing started");
  });

  it("resumes one conversation once at a time, whatever device posts it", async () => {
    store.upsertSession({ id: "past", provider: "Test", project: { name: "web-shop", dir: shop } });
    store.updateSession("past", (s) => ({ ...s, state: "ended" }));
    const [a, b] = await Promise.all([start({ resume: "past", folder: undefined, message: "" }), start({ resume: "past", folder: undefined, message: "" })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
    assert.match(((await (a.status === 400 ? a : b).json()) as { error: string }).error, /being resumed already/);
    assert.equal((await start({ resume: "past", folder: undefined, message: "" })).status, 400, "still resuming until its first hook");
    await until(() => f.runs().length === 1);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(f.runs().length, 1);
  });

  it("asks an adapter program without a shell and says what went wrong with its answer", async () => {
    const program = (name: string, body: string) => {
      const file = path.join(f.dir, name);
      fs.writeFileSync(file, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
      return processAdapter("x", file, 500);
    };
    const asked = { sessionId: "s", model: "big", effort: "high", message: "go" };
    await assert.rejects(program("fails", 'process.stderr.write("no settings"); process.exit(3);').offer(), /fails start-offer ended with code 3: no settings/);
    await assert.rejects(program("prose", 'process.stdout.write("hello");').offer(), /answered no JSON/);
    await assert.rejects(program("stuck", 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000);').offer(), /did not answer within 0.5 s/);
    await assert.rejects(program("refuses", 'process.stdout.write(JSON.stringify({ refused: "not that" }));').command(asked), (e) => e instanceof InputError && e.message === "not that");
    await assert.rejects(program("odd", 'process.stdout.write(JSON.stringify({ tool: "X", models: [], efforts: [] }));').offer(), /offers no model/);
  });

  it("starts again under the same start id after a failure that opened no window", async () => {
    const [real] = f.setup.starters;
    assert.ok(real);
    let calls = 0;
    const flaky = { ...real, command: (asked: Parameters<typeof real.command>[0]) => (++calls === 1 ? Promise.reject(new Error("the adapter crashed")) : real.command(asked)) };
    const starter = sessionStarter({ ...f.setup, starters: [flaky] });
    const body = { adapter: "test", folder: shop, model: "big", effort: "high", message: "try again", startId: crypto.randomUUID() };
    await assert.rejects(starter.start(store, body), /the adapter crashed/);
    assert.equal((await starter.start(store, body)).folder, shop);
    await until(() => f.runs().length === 1);
  });

  it("needs the page's secret and origin, like every write", async () => {
    assert.equal((await post("/api/start", {}, { "X-Agent-Desk-Secret": "0".repeat(64) })).status, 403);
    assert.equal((await post("/api/start/options", {}, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await fetch(`${base}/api/start`)).status, 404, "never a GET");
  });

  it("starts from the tailnet only behind the PIN, from its https origin", async () => {
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const far = await serve(store, remote, undefined, undefined, undefined, sessionStarter(f.setup));
    const http = await import("node:http");
    const call = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: far.port, method: "POST", path: "/api/start", headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(JSON.stringify({ adapter: "test", folder: shop, model: "big", effort: "high", message: "from the phone", startId: crypto.randomUUID() }));
      });
    try {
      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, secret).unlock("424242").split(";")[0] ?? "";
      const locked = { Host: remote.host, "Tailscale-User-Login": remote.user, "Content-Type": "application/json", "X-Agent-Desk-Secret": secret, Origin: `https://${remote.host}` };
      assert.equal(await call(locked), 401, "locked until the PIN");
      assert.equal(await call({ ...locked, Cookie: cookie, Origin: `http://${remote.host}` }), 403, "from its https origin only");
      assert.equal(await call({ ...locked, Cookie: cookie, "Tailscale-User-Login": "someone@else.com" }), 421, "another Tailscale account");
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(f.runs().length, 0, "nothing started so far");
      assert.equal(await call({ ...locked, Cookie: cookie }), 200);
      await until(() => f.runs().some((r) => r.argv.at(-1) === "from the phone"));
    } finally {
      await far.close();
    }
  });

  it("offers nothing and refuses a start on a desk with no adapter", async () => {
    assert.deepEqual((await NO_START.options()).tools, []);
    await assert.rejects(NO_START.start(store, {}), /no adapter/);
  });
});
