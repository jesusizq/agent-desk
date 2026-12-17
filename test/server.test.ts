import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { procInfo } from "../src/core/proc.ts";
import { Push } from "../src/server/push.ts";
import { createDeskServer, deskState, diskWarnings, recordPlanUsage, SEEN_BODY_LIMIT, tidyStore } from "../src/server/server.ts";
import { SEEN_IDS_MAX } from "../src/web/input-rules.js";
import { compactInstructionsLine, type Session } from "../src/core/model.ts";
import { TMUX_ACTIONS } from "../src/core/tmux.ts";
import { inputLine } from "../src/core/typing.ts";
import { Store } from "../src/store/store.ts";
import { projectId } from "../src/project/scan.ts";
import { hasTmux, INPUT, privateTmux } from "./fake-tui.ts";
import { addSession, PNG, QUIET_MACHINE, runScript, serve, shellListener, tempHome, testStore, waitingScript } from "./helpers.ts";

let store: Store;
let base: string;
let port: number;
let secret: string;
let close: () => Promise<void>;

before(async () => {
  store = testStore();
  addSession(store);
  secret = store.secret();
  ({ base, port, close } = await serve(store));
});
after(() => close());
/** A write that changes nothing, to test who may write. */
const NO_IDS = JSON.stringify({ ids: [] });
/**
 * Walks the modules `roots` import, each fetched with `get`, checking each is served as a script (`why` says
 * what a missing one breaks); returns the routes walked.
 */
async function walkModules(roots: string[], get: (route: string) => Promise<{ status: number; type: string; text: string }>, why: string): Promise<Set<string>> {
  const queue = [...roots];
  const seen = new Set<string>();
  for (let route = queue.shift(); route !== undefined; route = queue.shift()) {
    if (seen.has(route)) continue;
    seen.add(route);
    const res = await get(route);
    assert.equal(res.status, 200, `${route} is served (${why})`);
    assert.match(res.type, /^text\/javascript/, route);
    for (const m of res.text.matchAll(/^import\s[^;]*?["'](\.\/[^"']+)["'];?$/gm)) queue.push(new URL(m[1] ?? "", `http://desk${route}`).pathname);
  }
  return seen;
}

const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret, ...headers },
    body: JSON.stringify(body),
  });

describe("server", () => {
  it("serves the page with its secret and a strict CSP", async () => {
    const res = await fetch(base + "/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.ok((await res.text()).includes(secret));
  });

  it("rejects an unknown Host (DNS rebinding)", async () => {
    const http = await import("node:http");
    const status = await new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/api/state", headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on("error", reject);
    });
    assert.equal(status, 421);
    const page = await new Promise<{ status: number; type: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/", headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"] ?? "" });
      }).on("error", reject);
    });
    assert.deepEqual(page, { status: 421, type: "text/plain; charset=utf-8" }, "opened directly, a sentence instead of JSON");
  });

  it("returns the state and a 304 while nothing changes", async () => {
    const first = await fetch(base + "/api/state");
    const data = (await first.json()) as { sessions: { id: string }[]; problems: string[] };
    assert.deepEqual(data.sessions.map((s) => s.id), ["s1"]);
    const again = await fetch(base + "/api/state", { headers: { "If-None-Match": first.headers.get("etag") ?? "" } });
    assert.equal(again.status, 304);
  });

  it("sends the state compressed, with what was said around open questions only", async () => {
    const around = { context: "why it asks", after: "a word more", options: ["Yes"], optionDescriptions: ["at once"] };
    const open = store.ask({ sessionId: "s1", kind: "question", text: "Open?", ...around });
    const closed = store.ask({ sessionId: "s1", kind: "question", text: "Closed?", ...around });
    store.dismiss(closed.id);
    const res = await fetch(base + "/api/state", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(res.headers.get("content-encoding"), "gzip");
    const { questions } = (await res.json()) as { questions: { id: string }[] };
    assert.deepEqual(questions.find((q) => q.id === open.id), open);
    const past = await fetch(base + "/api/history", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(past.headers.get("content-encoding"), "gzip");
    const history = (await past.json()) as { questions: { id: string }[] };
    const { context: _context, after: _after, optionDescriptions: _descriptions, ...alone } = store.getQuestion(closed.id) ?? closed;
    assert.deepEqual(history.questions.find((q) => q.id === closed.id), alone);
    store.dismiss(open.id);
  });

  it("sends what is over apart, so a change to the rest does not send it again", async () => {
    const asked = store.ask({ sessionId: "s1", kind: "question", text: "Over?" });
    store.dismiss(asked.id);
    store.upsertAgent("s1", "done-one", { state: "done" });
    store.upsertAgent("s1", "busy-one", { state: "working" });
    type Live = { history: string; questions: { id: string }[]; agents: { name: string }[] };
    type Past = { version: string; questions: { id: string }[]; agents: { name: string }[] };
    const live = async () => {
      const res = await fetch(base + "/api/state");
      return { etag: res.headers.get("etag") ?? "", body: (await res.json()) as Live };
    };
    const first = await live();
    assert.equal(first.body.questions.some((q) => q.id === asked.id), false, "a closed question is the history's");
    assert.deepEqual(first.body.agents.map((a) => a.name), ["busy-one"]);
    const res = await fetch(base + "/api/history");
    const past = (await res.json()) as Past;
    assert.equal(res.headers.get("etag"), first.body.history, "the state names the history's version");
    assert.equal(past.version, first.body.history);
    assert.ok(past.questions.some((q) => q.id === asked.id));
    assert.deepEqual(past.agents.map((a) => a.name), ["done-one"]);
    assert.equal((await fetch(base + "/api/history", { headers: { "If-None-Match": past.version } })).status, 304);

    store.upsertAgent("s1", "busy-one", { activity: "something else" });
    const second = await live();
    assert.notEqual(second.etag, first.etag, "the rest changed");
    assert.equal(second.body.history, first.body.history, "the history did not: the page does not fetch it again");
    store.upsertAgent("s1", "busy-one", { state: "done" });
    const third = await live();
    assert.notEqual(third.body.history, first.body.history, "an agent that finished moves to the history");
    store.upsertAgent("s1", "done-one", { summary: "Changed after it ended" });
    const fourth = await live();
    assert.notEqual(fourth.body.history, third.body.history, "a record of the history rewritten, as many records as before");
    const changed = (await (await fetch(base + "/api/history")).json()) as { version: string; agents: { name: string; summary?: string }[] };
    assert.equal(changed.version, fourth.body.history);
    assert.equal(changed.agents.find((a) => a.name === "done-one")?.summary, "Changed after it ended");
  });

  it("refuses writes without the exact Origin or the secret", async () => {
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Ok?" });
    for (const headers of [{ Origin: "http://evil.example" }, { Origin: `http://127.0.0.1:${port + 1}` }, { "X-Agent-Desk-Secret": "0".repeat(64) }]) {
      const res = await post(`/api/questions/${q.id}/answer`, { text: "yes" }, headers);
      assert.equal(res.status, 403, JSON.stringify(headers));
    }
    assert.equal(store.getQuestion(q.id)?.status, "open");
  });

  it("answers a question from the page into the session's inbox", async () => {
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Which?", options: ["A", "B"] });
    const stop = store.listen("s1");
    const res = await post(`/api/questions/${q.id}/answer`, { text: "B" });
    assert.equal(res.status, 200);
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["B"]);
    const twice = await post(`/api/questions/${q.id}/answer`, { text: "A" });
    assert.equal(twice.status, 400);
    assert.match(((await twice.json()) as { error: string }).error, /already answered/);
    stop();
  });

  it("keeps an image pasted on the page and sends it with the answer", async () => {
    const upload = (body: Uint8Array, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/images`, { method: "POST", headers: { "Content-Type": "image/png", Origin: base, "X-Agent-Desk-Secret": secret, ...headers }, body });
    assert.equal((await upload(PNG, { "X-Agent-Desk-Secret": "0".repeat(64) })).status, 403, "the secret is required");
    assert.equal((await upload(PNG, { Origin: "http://evil.example" })).status, 403, "the exact origin is required");
    assert.equal((await upload(PNG, { "Content-Type": "application/json" })).status, 415);
    assert.equal((await upload(Buffer.from("<svg onload=alert(1)>"), { "Content-Type": "image/svg+xml" })).status, 400, "only PNG, JPEG, WebP and GIF are kept");
    const res = await upload(PNG);
    assert.equal(res.status, 200);
    const { id } = (await res.json()) as { id: string };
    assert.equal((await fetch(`${base}/images/${id}`)).headers.get("content-type"), "image/png");
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Like this?" });
    const stop = store.listen("s1");
    assert.equal((await post(`/api/questions/${q.id}/answer`, { text: "no", images: ["../secret"] })).status, 400);
    assert.equal((await post(`/api/questions/${q.id}/answer`, { text: "no, like this", images: [id] })).status, 200);
    assert.deepEqual(store.takeInbox("s1").map((e) => e.images), [[id]]);
    stop();
  });

  it("delivers a message posted again with its send id once, answering it as sent, and refuses a send id that is no random UUID", async () => {
    const stop = store.listen("s1");
    const sendId = "3c9a7e52-1d4b-4f6a-a8e3-5b2c1d0e9f87";
    const first = await post("/api/sessions/s1/message", { text: "use pnpm", sendId });
    assert.equal(first.status, 200);
    const again = await post("/api/sessions/s1/message", { text: "use pnpm", sendId });
    assert.equal(again.status, 200, "its first post delivered it: the page learns it was sent");
    const body = (await again.json()) as { alreadySent?: boolean; message?: { text: string; sendId?: string } };
    assert.deepEqual([body.alreadySent, body.message?.text, body.message?.sendId], [true, "use pnpm", sendId]);
    for (const bad of ["out-1", sendId.toUpperCase(), 7]) {
      const res = await post("/api/sessions/s1/message", { text: "use pnpm", sendId: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.match(((await res.json()) as { error: string }).error, /^sendId: expected a send id, a random UUID in lowercase/);
    }
    stop();
    assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["use pnpm"], "delivered once, and nothing of the refused posts");
  });

  it("rejects malformed ids and bodies", async () => {
    assert.equal((await post("/api/questions/..%2F..%2Fsecret/answer", { text: "x" })).status, 400);
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Ok?" });
    assert.equal((await post(`/api/questions/${q.id}/answer`, { text: 42 })).status, 400);
    assert.equal((await post(`/api/questions/${q.id}/answer`, "x".repeat(70_000))).status, 400);
    assert.equal(store.getQuestion(q.id)?.status, "open");
  });

  it("serves every script the page loads and every module they import", async () => {
    const page = await (await fetch(base + "/")).text();
    const queue = [...page.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1] ?? "");
    assert.ok(queue.includes("/app.js"), "the page loads app.js");
    const get = async (route: string) => {
      const res = await fetch(base + route);
      return { status: res.status, type: res.headers.get("content-type") ?? "", text: await res.text() };
    };
    const seen = await walkModules(queue, get, "a module missing from STATIC in server.ts breaks the page");
    assert.ok(seen.size > 3, `the walk found the page's modules (${[...seen].join(", ")})`);
  });

  it("serves stored images as inert data, and nothing else from disk", async () => {
    const dir = tempHome();
    fs.writeFileSync(path.join(dir, "a.png"), PNG);
    const r = store.addResult({ sessionId: "s1", title: "Shot", images: [{ path: path.join(dir, "a.png") }] });
    const res = await fetch(`${base}/images/${r.images[0]?.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
    for (const probe of ["/images/..%2Fsecret", "/secret", "/../secret", "/index.html", "/src/web/app.js"]) {
      const r2 = await fetch(base + probe);
      assert.notEqual(r2.status, 200, probe);
      assert.ok(!(await r2.text()).includes(secret), probe);
    }
  });

  it("marks one result seen, or just the results listed by id, and never everything at once", async () => {
    const r = store.addResult({ sessionId: "s1", title: "Done" });
    assert.equal((await post(`/api/results/${r.id}/seen`, {})).status, 200);
    assert.ok(store.listResults().find((x) => x.id === r.id)?.seenAt);

    const listed = [store.addResult({ sessionId: "s1", title: "Finished" }), store.addResult({ sessionId: "s1", title: "Broke", status: "failed" })];
    const left = store.addResult({ sessionId: "s1", title: "Not listed" });
    const ids = listed.map((x) => x.id);
    assert.equal((await post("/api/results/seen", { ids }, { "X-Agent-Desk-Secret": "wrong" })).status, 403, "behind the secret");
    assert.equal((await post("/api/results/seen", { ids }, { Origin: "http://evil.example" })).status, 403, "and the page's origin");
    for (const bad of [{}, { ids: "r-1" }, { ids: ["../secret"] }, { ids: Array.from({ length: 5001 }, (_, i) => `r-${i}`) }]) {
      assert.equal((await post("/api/results/seen", bad)).status, 400, JSON.stringify(bad).slice(0, 40));
    }
    assert.ok(listed.every((x) => !store.listResults().find((y) => y.id === x.id)?.seenAt), "a refused request marks nothing");

    const unreadable = store.addResult({ sessionId: "s1", title: "Unreadable" });
    fs.writeFileSync(store.paths.result(unreadable.id), "{ half");
    const logged: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = (chunk: string | Uint8Array) => (logged.push(String(chunk)), true);
    let res: Response;
    try {
      res = await post("/api/results/seen", { ids: [...ids, "r-gone", unreadable.id] });
    } finally {
      process.stderr.write = write;
    }
    assert.equal(res.status, 200);
    const reply = (await res.json()) as { seen: number; missing: string[]; failed: { id: string; error: string }[] };
    assert.equal(reply.seen, 2);
    assert.deepEqual(reply.missing, ["r-gone"], "one gone is said apart: the page has nothing left to mark there");
    assert.deepEqual(reply.failed.map((f) => f.id), [unreadable.id], "what could not be marked is said");
    assert.ok(logged.some((l) => l.includes(`marking ${unreadable.id} seen`) && l.includes("not valid JSON")), `the unexpected error goes to the desk's stderr (${logged.join("")})`);
    fs.rmSync(store.paths.result(unreadable.id));
    const now = store.listResults();
    assert.ok(ids.every((id) => now.find((x) => x.id === id)?.seenAt), "the listed ones are marked, the failure too");
    assert.equal(now.find((x) => x.id === left.id)?.seenAt, undefined, "a result not listed stays new");
    assert.equal(store.getSeen(), undefined);
    const gone = await post("/api/results/r-gone/seen", {});
    assert.equal(gone.status, 404, "a result no longer in the store: nothing left to mark, said as such");
    assert.match(((await gone.json()) as { error: string }).error, /no result r-gone in the store/);
    assert.equal((await post("/api/seen", {})).status, 404, "no endpoint marks everything any more");
  });

  it("takes the most ids one request may mark seen, each of the longest an id may be, and refuses a larger body", async () => {
    const ids = Array.from({ length: SEEN_IDS_MAX }, (_, i) => `r${String(i).padStart(127, "0")}`);
    const body = JSON.stringify({ ids });
    assert.ok(body.length <= SEEN_BODY_LIMIT);
    const res = await post("/api/results/seen", { ids });
    assert.equal(res.status, 200);
    const reply = (await res.json()) as { seen: number; missing: string[]; failed: unknown[] };
    assert.deepEqual([reply.seen, reply.missing.length, reply.failed.length], [0, SEEN_IDS_MAX, 0], "every id read, none held by the store");
    const larger = await fetch(base + "/api/results/seen", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret },
      body: body + " ".repeat(SEEN_BODY_LIMIT - body.length + 1),
    });
    assert.equal(larger.status, 400);
    assert.match(((await larger.json()) as { error: string }).error, new RegExp(`larger than ${SEEN_BODY_LIMIT} bytes`));
  });

  it("has no way left to take a result off the desk but marking it seen", async () => {
    const r = store.addResult({ sessionId: "s1", title: "Seen and done" });
    assert.equal((await post(`/api/results/${r.id}/dismiss`, {})).status, 404);
    assert.equal(store.listResults().find((x) => x.id === r.id)?.seenAt, undefined);
  });

  it("sends terminal keys only from the allow-list, and only to a session in a live tmux pane", async () => {
    const bad = await post("/api/sessions/s1/keys", { action: "rm -rf /" });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /action: expected one of compact, fresh, shell, interrupt/);
    const noTmux = await post("/api/sessions/s1/keys", { action: "compact" });
    assert.equal(noTmux.status, 400);
    assert.match(((await noTmux.json()) as { error: string }).error, /does not run in a live tmux pane/);
    const cross = await post("/api/sessions/s1/keys", { action: "compact" }, { Origin: "http://evil.example" });
    assert.equal(cross.status, 403);
  });

  it("types /compact with the session's suggested instructions as one line, and the command that starts it afresh, only those the page showed", { skip: !hasTmux() && "tmux is not installed" }, async () => {
    const t = await privateTmux("keys-test");
    const { store, post } = t;
    const out = path.join(t.dir, "first");
    /** Waits until the session's program received `expected` in all and draws its input line empty again. */
    const received = async (expected: string) => {
      const done = () => t.received(out) === expected && inputLine({ text: t.tmux("capture-pane", "-p", "-e", "-t", t.first), width: 120 }, INPUT) === "empty";
      for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.received(out), expected);
    };
    try {
      await t.session("tm1", t.first, out);
      assert.equal((await post("/api/sessions/tm1/keys", { action: "compact" })).status, 200, "no suggestion: /compact alone");
      const bare = "/compact\r";
      await received(bare);
      const deskSent = (command: "compact" | "fresh" | "shell") => store.getSession("tm1")?.deskSent?.[command];
      assert.equal(deskSent("compact")?.text, "", "marked as sent, so the page does not send it twice");

      // What the session wrote, kept as its adapter keeps it: one line, whatever it held.
      const suggested = compactInstructionsLine("keep the plan\nthen\x03 run\r\x1b[2J this; kill-server;");
      store.updateSession("tm1", (s) => ({ ...s, compactInstructions: { text: suggested, at: new Date().toISOString() } }));
      for (const shown of [undefined, "", "keep the plan"]) {
        const stale = await post("/api/sessions/tm1/keys", { action: "compact", ...(shown === undefined ? {} : { instructions: shown }) });
        assert.equal(stale.status, 400, `shown ${JSON.stringify(shown)}`);
        assert.match(((await stale.json()) as { error: string }).error, /changed since the page showed them; nothing was sent/);
      }
      assert.equal((await post("/api/sessions/tm1/keys", { action: "enter", instructions: suggested })).status, 400, "only compact takes instructions");
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(t.received(out), bare, "nothing was typed by the refused requests");

      assert.equal((await post("/api/sessions/tm1/keys", { action: "compact", instructions: suggested })).status, 200);
      const compacted = `${bare}/compact ${suggested} \r`;
      await received(compacted);
      assert.equal(deskSent("compact")?.text, suggested, "the instructions typed with it");
      assert.equal(suggested, "keep the plan then run [2J this; kill-server", "one line: no Enter, Ctrl-C, Escape or trailing ';' for tmux to drop");
      assert.equal(t.tmux("list-panes", "-t", t.first, "-F", "#{pane_dead}").trim(), "0", "the pane's process and the tmux server live on");

      // The command its adapter says starts the session afresh, typed only while it is the one the page showed.
      assert.equal((await post("/api/sessions/tm1/keys", { action: "fresh" })).status, 400, "no adapter named one");
      store.mergeMetrics({ sessionId: "tm1", coldResume: { command: "/ahorro:handoff" } });
      for (const shown of [undefined, "", "/clear"]) {
        const stale = await post("/api/sessions/tm1/keys", { action: "fresh", ...(shown === undefined ? {} : { command: shown }) });
        assert.equal(stale.status, 400, `shown ${JSON.stringify(shown)}`);
        assert.match(((await stale.json()) as { error: string }).error, /changed since the page showed it; nothing was sent/);
      }
      assert.equal((await post("/api/sessions/tm1/keys", { action: "enter", command: "/ahorro:handoff" })).status, 400, "only fresh and shell take a command");
      store.mergeMetrics({ sessionId: "tm1", coldResume: { command: "/x; kill-server" } });
      assert.equal((await post("/api/sessions/tm1/keys", { action: "fresh", command: "/x; kill-server" })).status, 400, "an adapter's command with more than itself is never typed");
      store.mergeMetrics({ sessionId: "tm1", coldResume: { command: "/ahorro:handoff" } });
      assert.equal((await post("/api/sessions/tm1/keys", { action: "fresh", command: "/ahorro:handoff" })).status, 200);
      const fresh = `${compacted}/ahorro:handoff \r`;
      await received(fresh);
      assert.equal(deskSent("fresh")?.text, "/ahorro:handoff");
      assert.equal(deskSent("shell"), undefined, "a refused request marks nothing");

      // A shell command the session's last reply asked for: typed only while it is the one shown and the session waits, then gone.
      const run = "! echo ran";
      assert.equal((await post("/api/sessions/tm1/keys", { action: "shell", command: run })).status, 400, "none asked for");
      store.updateSession("tm1", (s) => ({ ...s, state: "working", shellSuggestion: { text: run, at: new Date().toISOString() } }));
      const busy = await post("/api/sessions/tm1/keys", { action: "shell", command: run });
      assert.equal(busy.status, 400);
      assert.match(((await busy.json()) as { error: string }).error, /the session is working/);
      store.updateSession("tm1", (s) => ({ ...s, state: "waiting" }));
      const unlisten = store.listen("tm1", process.pid, { checks: true, turn: true }); // its turn-end checks still run
      const checking = await post("/api/sessions/tm1/keys", { action: "shell", command: run });
      assert.equal(checking.status, 400);
      assert.match(((await checking.json()) as { error: string }).error, /checks that run at the session's turn end are still running .*; nothing was sent/);
      unlisten();
      for (const shown of [undefined, "", "! echo other"]) {
        const stale = await post("/api/sessions/tm1/keys", { action: "shell", ...(shown === undefined ? {} : { command: shown }) });
        assert.equal(stale.status, 400, `shown ${JSON.stringify(shown)}`);
        assert.match(((await stale.json()) as { error: string }).error, /changed or is gone since the page showed it; nothing was sent/);
      }
      assert.equal((await post("/api/sessions/tm1/keys", { action: "shell", command: run })).status, 200);
      const shelled = `${fresh}${run} \r`;
      await received(shelled);
      assert.equal(store.getSession("tm1")?.shellSuggestion, undefined, "sent once: a second tap types nothing");
      assert.equal(deskSent("shell")?.text, run);
      assert.equal((await post("/api/sessions/tm1/keys", { action: "shell", command: run })).status, 400);

      // The widest instructions kept, typed whole: tmux refuses a command of more than about 16 KiB, and the
      // program keeps what it reads past the 4 KiB a canonical-mode line holds, as a full-screen prompt does.
      const wide = compactInstructionsLine(`${"漢字を残す ".repeat(4000)}\\;`);
      assert.ok(Buffer.byteLength(wide) > 11_000 && !wide.endsWith("\\"), `${Buffer.byteLength(wide)} bytes`);
      store.updateSession("tm1", (s) => ({ ...s, compactInstructions: { text: wide, at: new Date().toISOString() } }));
      const sent = await post("/api/sessions/tm1/keys", { action: "compact", instructions: wide });
      assert.equal(sent.status, 200, await sent.text());
      await received(`${shelled}/compact ${wide} \r`); // typed whole as one line, then sent once
    } finally {
      await t.close();
    }
  });

  it("types a line only into an empty input line, never after text it holds (a prompt recalled from its history)", { skip: !hasTmux() && "tmux is not installed" }, async () => {
    const t = await privateTmux("keys-held");
    // The incident's shape: the review's pick-up line recalled into the input line, which a /compact typed after it would send with it.
    const held = "Pick up the review «Plan» from agent-desk (round 1, 4 of 4 reviewed): agent-desk review rv-abc";
    const heldOut = path.join(t.dir, "held");
    const pane = t.tmux("new-window", "-P", "-F", "#{pane_id}", `exec ${t.fake(heldOut, ">", held)}`).trim();
    const run = "! echo ran";
    const at = new Date().toISOString();
    try {
      await t.session("held", pane, heldOut, { state: "waiting", compactInstructions: { text: "keep the plan", at }, shellSuggestion: { text: run, at } });
      t.store.mergeMetrics({ sessionId: "held", coldResume: { command: "/ahorro:handoff" } });
      for (const body of [{ action: "compact", instructions: "keep the plan" }, { action: "fresh", command: "/ahorro:handoff" }, { action: "shell", command: run }, { action: "option-1" }]) {
        const refused = await t.post("/api/sessions/held/keys", body);
        assert.equal(refused.status, 400, JSON.stringify(body));
        assert.match(((await refused.json()) as { error: string }).error, /input line holds text .*nothing was sent, clear that line/);
      }
      assert.equal(t.store.getSession("held")?.shellSuggestion?.text, run, "kept: refused before its first key");
      assert.equal(t.store.getSession("held")?.deskSent, undefined, "nothing marked as sent");
      t.store.updateSession("held", ({ typedInput: _input, ...s }) => s);
      const undescribed = await t.post("/api/sessions/held/keys", { action: "fresh", command: "/ahorro:handoff" });
      assert.equal(undescribed.status, 400, "no input line described: no line typed");
      assert.match(((await undescribed.json()) as { error: string }).error, /cannot see its terminal's input line empty/);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(t.received(heldOut), "", "nothing was typed after the held line");
      assert.equal((await t.post("/api/sessions/held/keys", { action: "interrupt" })).status, 200, "a key that types no line still goes");
      for (let i = 0; i < 100 && t.received(heldOut) === ""; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.received(heldOut), "\x1b");

      const emptyOut = path.join(t.dir, "first");
      await t.session("empty", t.first, emptyOut);
      assert.equal((await t.post("/api/sessions/empty/keys", { action: "compact" })).status, 200, "an empty input line, its suggestion drawn dim: typed");
      for (let i = 0; i < 100 && !t.received(emptyOut).endsWith("\r"); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.received(emptyOut), "/compact\r");
    } finally {
      await t.close();
    }
  });

  it("sends no key at all, Enter and Escape included, while the pane is in tmux copy mode", { skip: !hasTmux() && "tmux is not installed" }, async () => {
    const t = await privateTmux("keys-copy-mode");
    const out = path.join(t.dir, "first");
    const run = "! echo ran";
    try {
      await t.session("copy", t.first, out, { state: "waiting", shellSuggestion: { text: run, at: new Date().toISOString() } });
      t.store.mergeMetrics({ sessionId: "copy", coldResume: { command: "/ahorro:handoff" } });
      t.tmux("copy-mode", "-t", t.first);
      for (const action of Object.keys(TMUX_ACTIONS)) {
        const body = action === "fresh" ? { action, command: "/ahorro:handoff" } : action === "shell" ? { action, command: run } : { action };
        const refused = await t.post("/api/sessions/copy/keys", body);
        assert.equal(refused.status, 400, action);
        assert.match(((await refused.json()) as { error: string }).error, /in a mode of tmux .*nothing was sent/, action);
      }
      assert.equal(t.tmux("display-message", "-p", "-t", t.first, "#{pane_in_mode}").trim(), "1", "no key reached tmux's copy mode either");
      assert.equal(t.store.getSession("copy")?.shellSuggestion?.text, run, "kept: refused before its first key");
      t.tmux("send-keys", "-t", t.first, "-X", "cancel");
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(t.received(out), "", "nothing reached the session");
    } finally {
      await t.close();
    }
  });

  it("types an asked-for shell command once even when tmux fails after typing part of it", { skip: !hasTmux() && "tmux is not installed" }, async () => {
    // The session: a program holding its terminal's foreground, as keys are sent only to one (a private tmux server's pane).
    const dir = tempHome();
    const host = (...args: string[]) => execFileSync("tmux", ["-S", path.join(dir, "host.sock"), ...args], { encoding: "utf8" });
    host("new-session", "-d", "cat");
    const pid = Number(host("list-panes", "-F", "#{pane_pid}").trim());
    // A tmux that hosts it in pane %1, shows its input line empty, keeps what is typed, and refuses Enter.
    const rule = "─".repeat(12);
    const typed = path.join(dir, "typed");
    fs.writeFileSync(path.join(dir, "tmux"), `#!/bin/sh\nshift 2\ncase "$1" in\n  display-message) echo ${pid} 0 ;;\n  capture-pane) printf '%s\\n' ${rule} '> ' ${rule} ${rule.length} ;;\n  send-keys) if [ "$4" = Enter ]; then echo "lost the server" >&2; exit 1; fi; [ "$5" = -- ] || exit 1; printf '%s' "$6" >> '${typed}' ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o700 });
    const run = "! echo once";
    store.upsertSession({ id: "tm-half", provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "waiting", typedInput: INPUT, process: { pid, start: procInfo(pid)?.start ?? "", ancestors: [] }, tmux: { socket: path.join(dir, "sock"), pane: "%1", clients: [] }, shellSuggestion: { text: run, at: new Date().toISOString() } });
    const pathBefore = process.env.PATH;
    process.env.PATH = `${dir}:${pathBefore}`;
    try {
      const failed = await post("/api/sessions/tm-half/keys", { action: "shell", command: run });
      assert.equal(failed.status, 500);
      assert.equal(fs.readFileSync(typed, "utf8"), `${run} `, "typed, not sent");
      assert.equal(store.getSession("tm-half")?.shellSuggestion, undefined, "gone once typing began: a retry has nothing to type");
      assert.match(((await failed.json()) as { error: string }).error, /may be typed in its terminal without being sent.*lost the server/s);
      assert.equal(store.getSession("tm-half")?.deskSent?.shell, undefined, "and not marked as sent");
      assert.equal((await post("/api/sessions/tm-half/keys", { action: "shell", command: run })).status, 400);
      assert.equal(fs.readFileSync(typed, "utf8"), `${run} `, "typed once in all");
    } finally {
      process.env.PATH = pathBefore;
      host("kill-server");
    }
  });

  it("ends a session's process only while it is still that process, and only from the page", async () => {
    const { spawn } = await import("node:child_process");
    const { procInfo } = await import("../src/core/proc.ts");
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    const pid = child.pid ?? 0;
    const start = procInfo(pid)?.start ?? "";
    addSession(store, "s-end");
    store.updateSession("s-end", (s) => ({ ...s, process: { pid, start: `${start}0`, ancestors: [] } }));
    const reused = await post("/api/sessions/s-end/end", {});
    assert.equal(reused.status, 400, "a pid now held by another process is not signalled");
    assert.equal(procInfo(pid)?.start, start);
    store.updateSession("s-end", (s) => ({ ...s, process: { pid, start, ancestors: [] } }));
    assert.equal((await post("/api/sessions/s-end/end", {}, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await post("/api/sessions/s-end/end", {})).status, 200);
    assert.equal(await exited, "SIGTERM");
  });

  it("shows the servers a running session listens on as its services, under the name it gave one, and drops them when they stop", async () => {
    const own = testStore();
    own.upsertSession({ id: "live", provider: "Test", project: { name: "shop", dir: "/work/shop" }, process: { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] } });
    own.upsertSession({ id: "over", provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "ended", process: { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] } });
    const vite = await shellListener();
    const named = await shellListener();
    const services = () => deskState(own).services.map((v) => [v.sessionId, v.name, v.url, v.detected]);
    try {
      own.addService({ sessionId: "live", name: "storybook", url: `http://localhost:${named.port}/docs`, detected: true });
      own.addService({ sessionId: "live", name: "db admin", url: "http://localhost:8081/" });
      assert.deepEqual(services(), [
        ["live", "storybook", `http://localhost:${named.port}/docs`, true],
        ["live", "db admin", "http://localhost:8081/", undefined],
        ["live", "serve", `http://127.0.0.1:${vite.port}/`, true],
      ], "an ended session's processes are not scanned");
      const detected = deskState(own).services.find((v) => v.name === "serve");
      assert.equal(detected?.id, deskState(own).services.find((v) => v.name === "serve")?.id, "a stable id, so the state's version stays");
      await vite.stop();
      await named.stop();
      assert.deepEqual(services(), [["live", "db admin", "http://localhost:8081/", undefined]], "a server the desk cannot see stays until the session stops it");
    } finally {
      await vite.stop();
      await named.stop();
    }
  });

  it("forgets a session only from the page, and never one still running", async () => {
    addSession(store, "s-forget");
    store.updateSession("s-forget", (s) => ({ ...s, process: { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] } }));
    const q = store.ask({ sessionId: "s-forget", kind: "question", text: "Still there?" });
    const running = await post("/api/sessions/s-forget/forget", {});
    assert.equal(running.status, 400);
    assert.match(((await running.json()) as { error: string }).error, /still running/);
    store.updateSession("s-forget", (s) => ({ ...s, state: "ended" }));
    assert.equal((await post("/api/sessions/s-forget/forget", {}, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await post("/api/sessions/s-forget/forget", {}, { "X-Agent-Desk-Secret": "wrong" })).status, 403);
    assert.equal(store.getQuestion(q.id)?.status, "open", "a refused request changes nothing");
    const res = await post("/api/sessions/s-forget/forget", {});
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { dismissed: number }).dismissed, 1);
    assert.equal(store.getQuestion(q.id)?.status, "dismissed");
    assert.equal((await post("/api/sessions/..%2Fx/forget", {})).status, 400);
  });

  it("subscribes a phone to push only from the page, and only to a known push service", async () => {
    const { createECDH } = await import("node:crypto");
    const keys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
    const key = ((await (await fetch(`${base}/api/push/key`)).json()) as { key: string }).key;
    assert.equal(Buffer.from(key, "base64url").length, 65, "a P-256 point the page subscribes with");
    assert.equal((await post("/api/push/subscribe", { endpoint: "https://web.push.apple.com/x", keys }, { Origin: "http://evil.example" })).status, 403);
    const other = await post("/api/push/subscribe", { endpoint: "https://collector.example/x", keys });
    assert.equal(other.status, 400);
    assert.match(((await other.json()) as { error: string }).error, /only the push services of Apple, Google and Mozilla/);
    assert.equal((await post("/api/push/subscribe", { endpoint: "https://web.push.apple.com/x", keys })).status, 200);
    assert.equal((await post("/api/push/unsubscribe", { endpoint: "https://web.push.apple.com/x" })).status, 200);
  });

  it("serves a session's conversation, desk answers included", async () => {
    store.addMessage({ sessionId: "s1", from: "session", text: "Which name?" });
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Which name?" });
    const stop = store.listen("s1");
    await post(`/api/questions/${q.id}/answer`, { text: "Ñandú" });
    stop();
    const list = (await (await fetch(`${base}/api/sessions/s1/messages`)).json()) as { from: string; text: string; via?: string }[];
    assert.deepEqual(list.slice(-2).map((m) => [m.from, m.text, m.via]), [["session", "Which name?", undefined], ["developer", "Ñandú", "desk"]]);
    assert.equal((await fetch(`${base}/api/sessions/..%2Fx/messages`)).status, 400);
  });

  it("edits or deletes from the page what the session has not taken yet, and answers 409 once it has", async () => {
    type Pending = { questionId: string; sessionId: string; messageId?: string; editable: boolean; editedAt?: string };
    const state = async (etag?: string) => {
      const res = await fetch(`${base}/api/state`, { headers: etag ? { "If-None-Match": etag } : {} });
      return { status: res.status, etag: res.headers.get("etag") ?? "", undelivered: res.status === 200 ? ((await res.json()) as { undelivered: Pending[] }).undelivered : [] };
    };
    store.takeInbox("s1"); // what earlier tests sent
    const q = store.ask({ sessionId: "s1", kind: "question", text: "Which port?" });
    const stop = store.listen("s1");
    try {
      assert.equal((await post(`/api/questions/${q.id}/answer`, { text: "3000" })).status, 200);
      const sent = await state();
      const pending = sent.undelivered.find((u) => u.questionId === q.id);
      assert.deepEqual([pending?.sessionId, pending?.editable, pending?.editedAt], ["s1", true, undefined]);
      const list = (await (await fetch(`${base}/api/sessions/s1/messages`)).json()) as { id: string; text: string; editedAt?: string }[];
      assert.equal(list.find((m) => m.id === pending?.messageId)?.text, "3000", "the state names the conversation's message still on its way");

      for (const [body, why] of [
        [{ text: 42 }, /text: expected text/],
        [{}, /text: expected text/],
        [{ text: "x".repeat(20_001) }, /longer than 20000/],
        [{ text: "3001", images: [] }, /changes the text only/],
        ["3001", /body: expected an object/],
      ] as const) {
        const res = await post(`/api/questions/${q.id}/edit`, body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, why);
      }
      assert.equal((await post("/api/questions/..%2F..%2Fsecret/edit", { text: "x" })).status, 400);
      assert.equal((await post("/api/questions/q-none/edit", { text: "x" })).status, 404);
      assert.equal((await post(`/api/questions/${q.id}/edit`, { text: "3001" }, { "X-Agent-Desk-Secret": "0".repeat(64) })).status, 403);
      assert.equal((await post(`/api/questions/${q.id}/delete`, {}, { Origin: "http://evil.example" })).status, 403);
      assert.equal(store.getQuestion(q.id)?.answer?.text, "3000", "nothing refused changed it");

      const edit = await post(`/api/questions/${q.id}/edit`, { text: "3001" });
      assert.equal(edit.status, 200);
      const edited = await state(sent.etag);
      assert.equal(edited.status, 200, "an edit changes the state's version");
      assert.ok(edited.undelivered.find((u) => u.questionId === q.id)?.editedAt);
      assert.deepEqual(store.takeInbox("s1").map((e) => e.answer), ["3001"]);
      const delivered = await state(edited.etag);
      assert.equal(delivered.status, 200, "a delivery changes the state's version, so the page hears of it");
      assert.equal(delivered.undelivered.find((u) => u.questionId === q.id), undefined);

      const late = await post(`/api/questions/${q.id}/edit`, { text: "3002" });
      assert.equal(late.status, 409);
      const said = (await late.json()) as { error: string; delivered?: boolean };
      assert.equal(said.delivered, true);
      assert.match(said.error, /already reached session s1 .* send a correction as a new message/);
      assert.equal((await post(`/api/questions/${q.id}/delete`, {})).status, 409);

      const r = store.ask({ sessionId: "s1", kind: "question", text: "Which host?" });
      await post(`/api/questions/${r.id}/answer`, { text: "localhost" });
      // Another device holds it to edit: worth trying again, and not delivered.
      const entry = store.paths.inboxEntry("s1", r.id);
      const held = path.join(path.dirname(entry), `.${path.basename(entry)}.${process.pid}.0badc0de.held`);
      fs.renameSync(entry, held);
      const busy = await post(`/api/questions/${r.id}/delete`, {});
      assert.equal(busy.status, 409);
      const busyBody = (await busy.json()) as { error: string; delivered?: boolean };
      assert.deepEqual([busyBody.delivered, /being edited or deleted from another device/.test(busyBody.error)], [undefined, true]);
      fs.renameSync(held, entry);
      const del = await post(`/api/questions/${r.id}/delete`, {});
      assert.equal(del.status, 200);
      assert.deepEqual([((await del.json()) as { status: string }).status, store.getQuestion(r.id)?.status], ["open", "open"]);
      assert.equal((await post(`/api/questions/${r.id}/delete`, {})).status, 400, "nothing from the desk left to delete");
      assert.deepEqual(store.takeInbox("s1"), []);
    } finally {
      stop();
    }
  });

  it("records that a session's conversation was read", async () => {
    assert.equal(store.getSession("s1")?.readAt, undefined);
    assert.equal((await post("/api/sessions/s1/read", {})).status, 200);
    assert.ok(store.getSession("s1")?.readAt);
  });

  it("reports sessions whose process is gone", async () => {
    addSession(store, "s9");
    store.updateSession("s9", (s) => ({ ...s, process: { pid: 2 ** 31 - 1, ancestors: [] } }));
    const data = (await (await fetch(base + "/api/state")).json()) as { gone: string[] };
    assert.ok(data.gone.includes("s9"));
  });

  it("gives as idle, stopped with its session, the agent a session that ended or is gone left at work; its record stays", () => {
    const own = testStore();
    for (const id of ["runs", "ended", "gone"]) addSession(own, id);
    for (const id of ["runs", "ended", "gone"]) own.upsertAgent(id, "busy", { state: "working", activity: "Run the suite" });
    own.upsertAgent("ended", "on-its-job", { state: "waiting" });
    own.upsertAgent("ended", "failed", { state: "failed" });
    own.upsertAgent("ended", "finished", { state: "done" });
    own.updateSession("ended", (s) => ({ ...s, state: "ended", endedAt: "2026-10-26T08:00:00.000Z" }));
    own.updateSession("gone", (s) => ({ ...s, process: { pid: 2 ** 31 - 1, ancestors: [] } }));
    // It ran again after an end, then its process died: stopped when it was found gone, not at that earlier end.
    addSession(own, "again");
    own.upsertAgent("again", "busy", { state: "working" });
    own.updateSession("again", (s) => ({ ...s, state: "working", endedAt: "2026-10-01T08:00:00.000Z", goneSince: "2026-10-26T08:00:00.000Z", process: { pid: 2 ** 31 - 1, ancestors: [] } }));
    const shown = () => deskState(own, new Date(), QUIET_MACHINE).agents.map((a) => [`${a.sessionId}/${a.name}`, a.state, a.endedAt === undefined ? null : a.endedAt === "2026-10-26T08:00:00.000Z"]);
    const of = (id: string) => shown().filter(([name]) => String(name).startsWith(`${id}/`)).sort();
    assert.deepEqual(of("runs"), [["runs/busy", "working", null]]);
    assert.deepEqual(of("ended"), [["ended/busy", "idle", true], ["ended/failed", "failed", false], ["ended/finished", "done", false], ["ended/on-its-job", "idle", true]], "what was over keeps its own end");
    assert.deepEqual(of("gone"), [["gone/busy", "idle", null]], "found gone at no recorded time: stopped, no end said");
    assert.deepEqual(of("again"), [["again/busy", "idle", true]]);
    assert.deepEqual(own.listAgents("ended").map((a) => a.state).sort(), ["done", "failed", "waiting", "working"], "read as it stands, never written");
    // Resumed, its agents are its adapter's to settle: shown as recorded.
    own.updateSession("ended", ({ endedAt: _ended, ...s }) => ({ ...s, state: "waiting" }));
    assert.deepEqual(of("ended").map(([, state]) => state), ["working", "failed", "done", "waiting"]);
  });

  it("keeps at work the agents an ended session left running while a later session of its process runs, and stops them once none does", () => {
    // A provider that starts a new conversation in the same process (/clear): the agents run on.
    const own = testStore();
    const alive = { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] };
    own.upsertSession({ id: "old", provider: "Test", project: { name: "shop", dir: "/work/shop" }, process: alive });
    own.upsertAgent("old", "early", { state: "done" });
    for (const name of ["busy", "later"]) own.upsertAgent("old", name, { state: "working" });
    const early = own.listAgents("old").find((a) => a.name === "early")?.endedAt ?? "";
    own.updateSession("old", (s) => ({ ...s, state: "ended", endedAt: early }));
    const cleared = new Date(Date.parse(early) + 1).toISOString(); // the test store's clock moves on a second each write
    own.upsertSession({ id: "new", provider: "Test", project: { name: "shop", dir: "/work/shop" }, startedAt: cleared, process: alive });
    own.upsertAgent("old", "later", { state: "done" });
    const states = () => deskState(own, new Date(), QUIET_MACHINE).agents.map((a) => [a.name, a.state]).sort();
    // Row 2 and 3: at work, then done, under the live session; row 4: the one over before stays (agent-rules.test.ts).
    assert.deepEqual(states(), [["busy", "working"], ["early", "done"], ["later", "done"]], "not stopped: its process still runs it");
    // Row 6: the later session ended too, its process alive.
    own.updateSession("new", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    assert.deepEqual(states(), [["busy", "idle"], ["early", "done"], ["later", "done"]]);
    // Row 7: the process dead, the later session gone without an end.
    own.updateSession("new", ({ endedAt: _e, ...s }) => ({ ...s, state: "working", process: { pid: 2 ** 31 - 1, start: "1", ancestors: [] } }));
    own.updateSession("old", (s) => ({ ...s, process: { pid: 2 ** 31 - 1, start: "1", ancestors: [] } }));
    assert.deepEqual(states(), [["busy", "idle"], ["early", "done"], ["later", "done"]]);
    // Row 5: no later session of its process.
    own.updateSession("old", (s) => ({ ...s, process: alive }));
    assert.deepEqual(states(), [["busy", "idle"], ["early", "done"], ["later", "done"]]);
    assert.deepEqual(own.listAgents("new"), [], "records never move");
  });

  it("keeps at work the agent a cleared-into session left running once the session it cleared resumes back into the process", () => {
    // cc-1 cleared into cc-2, cc-2 launched one, then cc-1 resumed in the same process (in-process /resume).
    const own = testStore();
    const alive = { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] };
    const shop = { provider: "Test", project: { name: "shop", dir: "/work/shop" }, process: alive };
    own.upsertSession({ id: "cc-1", ...shop });
    own.updateSession("cc-1", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    own.upsertSession({ id: "cc-2", ...shop });
    own.upsertAgent("cc-2", "sleeper", { state: "working", process: { pid: alive.pid, start: alive.start } });
    own.updateSession("cc-2", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    own.upsertSession({ id: "cc-1", ...shop });
    own.updateSession("cc-1", ({ endedAt: _e, ...s }) => ({ ...s, state: "working" }));
    assert.deepEqual(deskState(own, new Date(), QUIET_MACHINE).agents.map((a) => [a.sessionId, a.name, a.state]), [["cc-2", "sleeper", "working"]]);
  });

  it("stops an agent whose own process died under its session gone on in another, and keeps the one its new process runs (round 3, B1)", () => {
    // Resumed in P2 after P1 died: what P1 ran is over, though its session runs; the adapter settles the record at
    // the session's next turn.
    const own = testStore();
    const p2 = { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] };
    own.upsertSession({ id: "cc-1", provider: "Test", project: { name: "shop", dir: "/work/shop" }, process: p2 });
    own.upsertAgent("cc-1", "in-p1", { state: "working", process: { pid: 2 ** 31 - 1, start: "1" } });
    own.upsertAgent("cc-1", "in-p2", { state: "working", process: { pid: p2.pid, start: p2.start } });
    const state = deskState(own, new Date(), QUIET_MACHINE);
    assert.deepEqual(state.agents.map((a) => [a.name, a.state]).sort(), [["in-p1", "idle"], ["in-p2", "working"]]);
    assert.deepEqual(own.listAgents("cc-1").map((a) => a.state), ["working", "working"], "the record is the adapter's to settle");
  });
});

describe("saved replies", () => {
  const saved = async () => (await (await fetch(base + "/api/replies")).json()) as { replies: string[]; rev: number; problem?: string };
  /** A save from the page: `rev`, the revision it edited from, that of the list kept now unless given. */
  const put = async (body: unknown, headers: Record<string, string> = {}, rev?: number) =>
    fetch(base + "/api/replies", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: base, "X-Agent-Desk-Secret": secret, ...headers },
      body: JSON.stringify(typeof body === "object" && body !== null && !Array.isArray(body) && !("rev" in body) ? { ...body, rev: rev ?? (await saved()).rev } : body),
    });

  it("are replaced whole by the page and read back by every device, trimmed and without duplicates, at a new revision each time", async () => {
    assert.deepEqual(await saved(), { replies: [], rev: 0 }, "none before any is saved");
    const res = await put({ replies: ["  sigue ", "haz commit y push", "sigue", "revísalo con un subagente"] });
    assert.equal(res.status, 200);
    const kept = ["sigue", "haz commit y push", "revísalo con un subagente"];
    assert.deepEqual(await res.json(), { replies: kept, rev: 1 }, "it answers with the list as kept and its revision");
    assert.deepEqual(await saved(), { replies: kept, rev: 1 });
    assert.equal(fs.statSync(store.paths.replies).mode & 0o777, 0o600);
    assert.equal((await put({ replies: ["sigue"] })).status, 200);
    assert.deepEqual(await saved(), { replies: ["sigue"], rev: 2 }, "a save replaces the list, it does not add to it");
  });

  it("refuses a list it would not keep, saying why by the line of the editor, and keeps the one before", async () => {
    assert.equal((await put({ replies: ["sigue"] })).status, 200);
    const before = await saved();
    const bad: [unknown, RegExp][] = [
      [{ replies: ["ok", ""] }, /replies, line 2: a saved reply must not be empty/],
      [{ replies: ["x".repeat(501)] }, /at most 500 characters/],
      [{ replies: Array.from({ length: 21 }, (_, i) => `reply ${i}`) }, /at most 20 saved replies, got 21/],
      [{ replies: ["a\u001bb"] }, /replies, line 1: a saved reply is one line with no control character but tab and no bidi or invisible one/],
      [{ replies: ["sigue", "haz esto\ny esto"] }, /replies, line 2: a saved reply is one line/],
      [{ replies: ["sigue", "ok", "rm\u202e -rf"] }, /replies, line 3: .*no bidi or invisible one/],
      [{ replies: ["\u200bsigue"] }, /replies, line 1: .*no bidi or invisible one/],
      [{ replies: ["sigue"], rev: "1" }, /rev: expected an integer/],
      [{ replies: "sigue" }, /replies: expected a list/],
      [{}, /replies: expected a list/],
      [["sigue"], /body: expected an object/],
    ];
    for (const [body, why] of bad) {
      const res = await put(body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
      assert.match(((await res.json()) as { error: string }).error, why);
    }
    assert.deepEqual(await saved(), before);
  });

  it("refuses with 409 a save edited from a revision another device has saved over, the file unchanged", async () => {
    assert.equal((await put({ replies: ["sigue"] })).status, 200);
    const { rev } = await saved();
    assert.equal((await put({ replies: ["from the phone"] }, {}, rev)).status, 200, "another device saves first");
    const file = fs.readFileSync(store.paths.replies, "utf8");
    const late = await put({ replies: ["from the laptop"] }, {}, rev);
    assert.equal(late.status, 409);
    const body = (await late.json()) as { error: string; stale: boolean; rev: number };
    assert.deepEqual({ stale: body.stale, rev: body.rev }, { stale: true, rev: rev + 1 }, "it says so, with the revision kept now");
    assert.match(body.error, /changed on another device/);
    assert.equal(fs.readFileSync(store.paths.replies, "utf8"), file, "the file is unchanged");
    assert.deepEqual(await saved(), { replies: ["from the phone"], rev: rev + 1 });
    assert.equal((await put({ replies: ["from the laptop"] }, {}, body.rev)).status, 200, "saved again from that revision, it applies");
    assert.deepEqual(await saved(), { replies: ["from the laptop"], rev: rev + 2 });
  });

  it("are written only from the page: its secret, its exact origin, and only by PUT", async () => {
    assert.equal((await put({ replies: ["sigue"] })).status, 200);
    const before = await saved();
    assert.equal((await put({ replies: ["rm -rf"] }, { "X-Agent-Desk-Secret": "wrong" })).status, 403, "behind the secret");
    assert.equal((await put({ replies: ["rm -rf"] }, { Origin: "http://evil.example" })).status, 403, "and the page's origin");
    const noSecret = await fetch(base + "/api/replies", { method: "PUT", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ replies: ["rm -rf"], rev: before.rev }) });
    assert.equal(noSecret.status, 403, "without the secret at all");
    assert.equal((await post("/api/replies", { replies: ["rm -rf"], rev: before.rev })).status, 405, "a POST is not how they are saved");
    assert.deepEqual(await saved(), before, "none of them changed the list");
  });

  it("reads an unreadable file as none at revision 0, and says why", async () => {
    fs.writeFileSync(store.paths.replies, "{ not json", { mode: 0o600 });
    const shown = await saved();
    assert.deepEqual([shown.replies, shown.rev], [[], 0]);
    assert.match(shown.problem ?? "", /replies\.json: not valid JSON/);
    assert.equal((await put({ replies: ["sigue"] }, {}, 0)).status, 200, "a save replaces it");
    assert.deepEqual(await saved(), { replies: ["sigue"], rev: 1 });
  });
});

describe("remote access through Tailscale Serve", () => {
  it("accepts the tailnet name only with the configured Tailscale user, and its https origin for writes", async () => {
    const store = testStore();
    addSession(store);
    const secret = store.secret();
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const server = await serve(store, remote);
    const { port } = server;
    const http = await import("node:http");
    const call = (method: string, path: string, headers: Record<string, string>, body?: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(body);
      });
    try {
      assert.equal(await call("GET", "/api/state", { Host: remote.host, "Tailscale-User-Login": remote.user }), 401, "let in, but locked until the PIN");
      assert.equal(await call("GET", "/api/state", { Host: remote.host, "Tailscale-User-Login": "someone@else.com" }), 421);
      assert.equal(await call("GET", "/api/state", { Host: remote.host }), 421);
      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, secret).unlock("424242").split(";")[0] ?? "";
      const write = { Host: remote.host, "Tailscale-User-Login": remote.user, "Content-Type": "application/json", "X-Agent-Desk-Secret": secret, Cookie: cookie };
      assert.equal(await call("POST", "/api/results/seen", { ...write, Origin: `https://${remote.host}` }, NO_IDS), 200);
      assert.equal(await call("POST", "/api/results/seen", { ...write, Origin: `http://${remote.host}` }, NO_IDS), 403);
      const replies = JSON.stringify({ replies: ["sigue"], rev: 0 });
      const { Cookie: _, ...locked } = write;
      assert.equal(await call("GET", "/api/replies", { ...locked }), 401, "the saved replies only behind the PIN");
      assert.equal(await call("PUT", "/api/replies", { ...locked, Origin: `https://${remote.host}` }, replies), 401, "and saved only behind it");
      assert.equal(await call("PUT", "/api/replies", { ...write, Origin: `http://${remote.host}` }, replies), 403, "from the tailnet's https origin only");
      assert.deepEqual(store.savedReplies([]), { replies: [], rev: 0 }, "nothing saved so far");
      assert.equal(await call("PUT", "/api/replies", { ...write, Origin: `https://${remote.host}` }, replies), 200);
      assert.deepEqual(store.savedReplies([]), { replies: ["sigue"], rev: 1 }, "saved from the phone, for every device");
    } finally {
      server.close();
    }
  });
});

describe("a request through a proxy is never local", () => {
  const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
  /** A raw request, so the Host and proxy headers are exactly the ones given. */
  const call = async (port: number, method: string, path: string, headers: Record<string, string>, body?: string, address = "127.0.0.1") => {
    const http = await import("node:http");
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: address, port, method, path, headers }, (res) => {
        let text = "";
        res.on("data", (d: Buffer) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  };
  // What a port forward, a portproxy, a reverse proxy or Tailscale Serve adds to a request it passes on.
  const PROXY_HEADERS: Record<string, string>[] = [
    { "Tailscale-User-Login": remote.user },
    { "Tailscale-User-Name": "Dev" },
    { "Tailscale-Headers-Info": "https://tailscale.com/s/serve-headers" },
    { "X-Forwarded-For": "192.168.1.20" },
    { "X-Forwarded-Host": "127.0.0.1" },
    { "X-Forwarded-Proto": "http" },
    { Forwarded: "for=192.168.1.20" },
    { Via: "1.1 proxy" },
    { "X-Real-IP": "192.168.1.20" },
  ];

  for (const configured of [undefined, remote]) {
    it(`refuses a local Host carrying any proxy header, and never hands it the secret (${configured ? "remote configured" : "no remote"})`, async () => {
      const store = testStore();
      addSession(store);
      const server = await serve(store, configured);
      try {
        const local = `127.0.0.1:${server.port}`;
        const real = await call(server.port, "GET", "/", { Host: local });
        assert.ok(real.status === 200 && real.body.includes(store.secret()), "a request from this machine is local");
        for (const proxy of PROXY_HEADERS) {
          for (const host of [local, `localhost:${server.port}`]) {
            const page = await call(server.port, "GET", "/", { Host: host, ...proxy });
            assert.equal(page.status, 421, `${host} with ${Object.keys(proxy)[0]} is refused`);
            assert.ok(!page.body.includes(store.secret()), `${host} with ${Object.keys(proxy)[0]} never gets the secret`);
            const write = await call(server.port, "POST", "/api/results/seen", { Host: host, ...proxy, Origin: `http://${local}`, "X-Agent-Desk-Secret": store.secret(), "Content-Type": "application/json" }, NO_IDS);
            assert.equal(write.status, 421, `${host} with ${Object.keys(proxy)[0]} cannot write even with the secret`);
          }
        }
      } finally {
        await server.close();
      }
    });
  }

  it("lets Tailscale Serve's own request in only as the configured remote, behind the PIN and its https origin", async () => {
    const store = testStore();
    addSession(store);
    const server = await serve(store, remote);
    // Tailscale Serve passes the tailnet Host and adds the caller's identity and the X-Forwarded headers.
    const fromServe = { Host: remote.host, "Tailscale-User-Login": remote.user, "Tailscale-User-Name": "Dev", "X-Forwarded-For": "100.64.0.2", "X-Forwarded-Host": remote.host, "X-Forwarded-Proto": "https" };
    try {
      const page = await call(server.port, "GET", "/", fromServe);
      assert.equal(page.status, 200);
      assert.ok(page.body.includes("unlock.js") && !page.body.includes(store.secret()), "the PIN page, without the secret");
      assert.equal((await call(server.port, "GET", "/api/state", fromServe)).status, 401, "locked until the PIN");
      assert.equal((await call(server.port, "GET", "/api/state", { ...fromServe, "Tailscale-User-Login": "someone@else.com" })).status, 421, "another Tailscale user is refused");
      const { "Tailscale-User-Login": _login, ...anonymous } = fromServe;
      assert.equal((await call(server.port, "GET", "/api/state", anonymous)).status, 421, "no Tailscale user is refused");

      const { RemoteUnlock, setPin } = await import("../src/server/remote-unlock.ts");
      setPin(store.paths.pin, "424242");
      const cookie = new RemoteUnlock(store.paths.pin, store.secret()).unlock("424242").split(";")[0] ?? "";
      const write = { ...fromServe, Cookie: cookie, "X-Agent-Desk-Secret": store.secret(), "Content-Type": "application/json" };
      assert.equal((await call(server.port, "POST", "/api/results/seen", { ...write, Origin: `https://${remote.host}` }, NO_IDS)).status, 200);
      assert.equal((await call(server.port, "POST", "/api/results/seen", { ...write, Origin: `http://127.0.0.1:${server.port}` }, NO_IDS)).status, 403, "a remote write needs the remote origin, not this machine's");
    } finally {
      await server.close();
    }
  });

  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
  it("refuses a connection that does not come from a loopback address, whatever its Host", { skip: lan === undefined ? "no non-loopback IPv4 address on this machine" : false }, async () => {
    const address = lan ?? "";
    const store = testStore();
    addSession(store);
    // Listening on the LAN address stands for a server reached from elsewhere (bound 0.0.0.0, or forwarded).
    const probe = createDeskServer(store, 0).listen(0, address);
    await once(probe, "listening");
    const port = (probe.address() as AddressInfo).port;
    probe.close();
    const server = createDeskServer(store, port).listen(port, address);
    await once(server, "listening");
    try {
      const page = await call(port, "GET", "/", { Host: `127.0.0.1:${port}` }, undefined, address);
      assert.equal(page.status, 421);
      assert.ok(!page.body.includes(store.secret()));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("PIN in front of remote access", () => {
  it("shows only the PIN page until the right PIN, then lets the device in for 24 hours", async () => {
    const store = testStore();
    addSession(store);
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const { setPin } = await import("../src/server/remote-unlock.ts");
    const server = await serve(store, remote);
    const { port } = server;
    const http = await import("node:http");
    const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
      new Promise<{ status: number; body: string; cookie?: string; locked?: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, method, path, headers: { Host: remote.host, "Tailscale-User-Login": remote.user, ...headers } },
          (res) => {
            let text = "";
            res.on("data", (d: Buffer) => (text += d));
            const locked = res.headers["x-agent-desk-locked"];
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers, ...(res.headers["set-cookie"]?.[0] ? { cookie: res.headers["set-cookie"][0] } : {}), ...(typeof locked === "string" ? { locked } : {}) }));
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    const unlock = (pin: string) => call("POST", "/api/unlock", { Origin: `https://${remote.host}`, "Content-Type": "application/json" }, JSON.stringify({ pin }));
    try {
      const page = await call("GET", "/");
      assert.equal(page.status, 200);
      assert.ok(page.body.includes("unlock.js") && !page.body.includes(store.secret()), "the PIN page carries no secret");
      for (const asset of ["/unlock.js", "/dom.js", "/input-rules.js", "/mark-rules.js", "/runs.js", "/text.js", "/theme.js", "/style.css", "/manifest.webmanifest", "/apple-touch-icon.png"]) assert.equal((await call("GET", asset)).status, 200, `the PIN page loads ${asset}`);
      assert.equal(page.locked, "1", "a locked answer is marked, so the device never keeps it as the desk");
      assert.equal((await call("GET", "/app.js")).status, 401, "but not the desk itself");
      assert.equal((await call("GET", "/review.js", { "Sec-Fetch-Dest": "script", Cookie: "agent_desk_unlock=1.forged" })).status, 401);
      assert.deepEqual(
        store.errors.last(2).map((l) => l.replace(/^\S+ /, "")),
        ["server GET /app.js refused to a locked device (no unlock cookie; Service-Worker: none; Sec-Fetch-Dest: none)", "server GET /review.js refused to a locked device (an unlock cookie the desk does not accept; Service-Worker: none; Sec-Fetch-Dest: script)"],
        "a device asking for the desk's code believes it is unlocked: logged with what tells why",
      );
      // Safari fetches what the service worker imports without the unlock cookie (sw.js itself with it): all of it is served locked.
      const worker = (await call("GET", "/sw.js")).status === 401 ? (await fetch(`${base}/sw.js`)).text() : Promise.reject(new Error("sw.js is served locked"));
      const imports = [...(await worker).matchAll(/^import\s[^;]*?["'](\.\/[^"']+)["'];?$/gm)].map((m) => new URL(m[1] ?? "", "http://desk/sw.js").pathname);
      const locked = async (route: string) => {
        const res = await call("GET", route, { "Sec-Fetch-Dest": "serviceworker" });
        return { status: res.status, type: String(res.headers["content-type"] ?? ""), text: res.body };
      };
      assert.ok((await walkModules(imports, locked, "Safari's worker fails to register without it")).has("/saved.js"));
      assert.equal((await call("GET", "/api/state")).status, 401);
      assert.match((await unlock("123456")).body, /no PIN is set/);

      setPin(store.paths.pin, "424242");
      assert.equal((await unlock("000000")).status, 401, "a wrong PIN is told apart, for the page to say so");
      assert.equal((await call("POST", "/api/unlock", { Origin: "https://evil.example", "Content-Type": "application/json" }, '{"pin":"424242"}')).status, 403);
      const ok = await unlock("424242");
      assert.equal(ok.status, 200);
      assert.match(ok.cookie ?? "", /HttpOnly; Secure; SameSite=Strict/);
      const cookie = (ok.cookie ?? "").split(";")[0] ?? "";
      assert.equal((await call("GET", "/api/state", { Cookie: cookie })).status, 200);
      const ends = Number(/=(\d+)\./.exec(cookie)?.[1]);
      for (const route of ["/", "/api/state", "/app.js"]) {
        assert.equal((await call("GET", route, { Cookie: cookie })).headers["x-agent-desk-unlock-ends"], String(ends), `${route} says when this device's unlock ends, for the device to drop its saved desk then`);
      }
      assert.equal(page.headers["x-agent-desk-unlock-ends"], undefined, "a locked answer has no unlock to end");
      const imageId = store.addImage(PNG, "a screenshot");
      const maxAge = Number(/max-age=(\d+)/.exec(String((await call("GET", `/images/${imageId}`, { Cookie: cookie })).headers["cache-control"]))?.[1]);
      assert.ok(maxAge > 23 * 3600 && maxAge <= 24 * 3600, `the device's browser keeps an image only until the unlock ends, got max-age=${maxAge}`);
      const { createECDH } = await import("node:crypto");
      const pushKeys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
      const subscribed = await call("POST", "/api/push/subscribe", { Cookie: cookie, Origin: `https://${remote.host}`, "Content-Type": "application/json", "X-Agent-Desk-Secret": store.secret() }, JSON.stringify({ endpoint: "https://web.push.apple.com/pin", keys: pushKeys }));
      assert.equal(subscribed.status, 200);
      const [device] = new Push(store.paths.push).subscriptions();
      assert.ok(device && device.until > Date.now() && device.until <= Date.now() + 24 * 3600_000, "push lasts as long as this device's unlock");
      const again = await call("POST", "/api/unlock", { Cookie: cookie, Origin: `https://${remote.host}`, "Content-Type": "application/json" }, '{"pin":"000000"}');
      assert.equal(again.status, 200, "an unlocked device sending the PIN again (an old PIN page) is told it is unlocked");
      assert.ok((await call("GET", "/", { Cookie: cookie })).body.includes(store.secret()), "unlocked, the device gets the desk");
      assert.equal((await call("GET", "/api/state", { Cookie: cookie.replace(/.$/, "x") })).status, 401, "a tampered cookie does not unlock");

      for (let i = 0; i < 5; i++) await unlock("111111");
      const lockedOut = await unlock("424242");
      assert.equal(lockedOut.status, 429, "five failures lock out even the right PIN");
      assert.match(lockedOut.body, /too many wrong PINs/);
      const local = await new Promise<number>((resolve) => http.get({ host: "127.0.0.1", port, path: "/api/state" }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }));
      assert.equal(local, 200, "this machine never needs the PIN");
      const localDesk = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(localDesk.headers.get("x-agent-desk-unlock-ends"), null, "this machine has no unlock to end, and keeps its saved desk");
      assert.equal((await fetch(`http://127.0.0.1:${port}/images/${imageId}`)).headers.get("cache-control"), "private, max-age=31536000, immutable");
    } finally {
      server.close();
    }
  });
});

describe("unreadable session files", () => {
  it("answers the state with a malformed and a truncated session file counted as unreadable, and the other sessions' questions shown", async () => {
    const own = testStore();
    addSession(own, "s1");
    addSession(own, "s2");
    const shown = own.ask({ sessionId: "s1", kind: "question", text: "Which layout?" });
    const held = own.ask({ sessionId: "s2", kind: "question", text: "Still writing?", writing: true });
    fs.writeFileSync(own.paths.session("broken"), JSON.stringify({ id: "broken", provider: 7 }));
    fs.writeFileSync(own.paths.session("cut"), '{"id":"cut","provider":"Test","proj');
    const desk = await serve(own);
    try {
      const res = await fetch(desk.base + "/api/state");
      assert.equal(res.status, 200);
      const data = (await res.json()) as { sessions: { id: string }[]; questions: { id: string }[]; problems: string[] };
      assert.deepEqual(data.sessions.map((s) => s.id).sort(), ["s1", "s2"]);
      // The test store's clock is long past, so the desk's real clock shows the question being written too.
      assert.deepEqual(data.questions.map((q) => q.id).sort(), [shown.id, held.id].sort());
      assert.equal(data.problems.length, 2, `each unreadable file counted once: ${data.problems.join(" | ")}`);
      assert.ok(data.problems.some((p) => p.includes("broken.json")) && data.problems.some((p) => p.includes("cut.json")));
      const writing = deskState(own, new Date(Date.parse(held.askedAt) + 1000), QUIET_MACHINE);
      assert.deepEqual(writing.questions.map((q) => q.id), [shown.id], "a question still being written stays held");
      assert.equal(writing.problems.length, 2);
      const problems: string[] = [];
      assert.deepEqual([...own.heldQuestions(Date.parse(held.askedAt) + 1000, problems)], [held.id]);
      assert.equal(problems.length, 2);
    } finally {
      await desk.close();
    }
  });

  it("holds from the state's questions what a live session's later end replaces, never one already dismissed", () => {
    const own = testStore();
    addSession(own, "s1");
    fs.writeFileSync(own.paths.session("cut"), '{"id":"cut","provider":"Test","proj');
    const replaced = own.ask({ sessionId: "s1", kind: "waiting", text: "Shall I fix the four of them?" });
    const settled = own.ask({ sessionId: "s1", kind: "waiting", text: "Shall I fix the old ones?" });
    own.replaceOnceStands("s1", (q) => q.id === replaced.id || q.id === settled.id);
    own.closeOpen("s1", { which: (q) => q.id === settled.id, status: "dismissed" });
    const asked = own.ask({ sessionId: "s1", kind: "waiting", text: "Shall I fix only two?" });
    const at = Date.parse(own.getQuestion(replaced.id)?.replacedAt ?? "");
    assert.equal(own.getQuestion(settled.id)?.replacedAt, new Date(at).toISOString(), "dismissed with its mark kept");
    const shown = (ms: number) => deskState(own, new Date(at + ms), QUIET_MACHINE).questions.map((q) => q.id).sort();
    assert.deepEqual(shown(1000), [settled.id, asked.id].sort(), "the dismissed one stays in the history");
    assert.deepEqual(shown(10 * 60_000 + 1000), [replaced.id, settled.id, asked.id].sort(), "past ten quiet minutes it shows again");
    assert.equal(deskState(own, new Date(at + 1000), QUIET_MACHINE).problems.length, 1);
  });

  it("answers the state with a session's inbox that cannot be listed named in the problems", async () => {
    const own = testStore();
    addSession(own, "s1");
    addSession(own, "s2");
    fs.mkdirSync(own.paths.inboxDir, { recursive: true });
    fs.writeFileSync(own.paths.sessionInbox("s1"), "not a folder");
    const desk = await serve(own);
    try {
      const res = await fetch(desk.base + "/api/state");
      assert.equal(res.status, 200);
      const data = (await res.json()) as { sessions: { id: string }[]; problems: string[] };
      assert.deepEqual(data.sessions.map((s) => s.id).sort(), ["s1", "s2"]);
      assert.ok(data.problems.some((p) => /listeners of session s1 .*ENOTDIR/.test(p)), data.problems.join(" | "));
    } finally {
      await desk.close();
    }
    assert.throws(() => own.listeners("s1"), /ENOTDIR/, "without problems to collect into, the caller is told");
    assert.deepEqual(own.listeners("s2"), [], "a session without an inbox has no listener");
  });

  it("keeps recording the plan's usage while a metrics file is unreadable", () => {
    const own = testStore();
    addSession(own, "s1");
    own.mergeMetrics({ sessionId: "s1", planWindows: [{ label: "5 h", percent: 42 }] });
    fs.writeFileSync(own.paths.metrics("cut"), '{"sessionId":"cut","planW');
    recordPlanUsage(own);
    assert.deepEqual(Object.keys(own.planHistory()), ["5 h"], "the readable report is recorded");
  });

  it("keeps a plan history it cannot read as it is, instead of overwriting it with the new samples", () => {
    const own = testStore();
    addSession(own, "s1");
    own.mergeMetrics({ sessionId: "s1", planWindows: [{ label: "5 h", percent: 42 }] });
    for (const broken of ['{"5 h":[{"samples":[{"at":"2026-01-01T00:00:00Z","percent":', JSON.stringify({ "5 h": [{ samples: "none" }] })]) {
      fs.writeFileSync(own.paths.plan, broken);
      assert.throws(() => recordPlanUsage(own), /plan usage not recorded: .*plan\.json.*; the file is kept as it is, fix or remove it/);
      assert.equal(fs.readFileSync(own.paths.plan, "utf8"), broken, "the history is never overwritten");
      assert.ok(deskState(own, new Date(), QUIET_MACHINE).problems.some((p) => p.includes("plan.json")), "the page counts it");
    }
  });
});

describe("tidying the store", () => {
  /** What tidyStore wrote to stdout and stderr, run on `own` at `now`. */
  function tidyLogged(own: Store, now: number): { out: string[]; err: string[] } {
    const logged = { out: [] as string[], err: [] as string[] };
    const [out, err] = [process.stdout.write, process.stderr.write];
    process.stdout.write = (chunk: string | Uint8Array) => (logged.out.push(String(chunk)), true);
    process.stderr.write = (chunk: string | Uint8Array) => (logged.err.push(String(chunk)), true);
    try {
      tidyStore(own, now);
    } finally {
      [process.stdout.write, process.stderr.write] = [out, err];
    }
    return logged;
  }

  it("deletes from the archive what was archived over 30 days ago, saying how many", () => {
    const own = testStore();
    const file = own.paths.archived(own.paths.question("q-old", "closed"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    assert.deepEqual(tidyLogged(own, Date.now() + 29 * 86_400_000), { out: [], err: [] });
    assert.ok(fs.existsSync(file), "archived 29 days before: kept");
    const logged = tidyLogged(own, Date.now() + 31 * 86_400_000);
    assert.equal(fs.existsSync(file), false, "archived 31 days before: deleted");
    assert.deepEqual(logged, { out: ["agent-desk: deleted from the archive 1 item archived over 30 days ago (0.0 MB)\n"], err: [] });
  });

  it("deletes from the archive past 500 MB after archiving, so one run that archives past the cap ends under it", () => {
    const MB = 1024 * 1024;
    // An hour ahead of the real clock: what this run archives is stamped after what was there.
    const now = Date.now() + 3600_000;
    const own = new Store(tempHome(), () => new Date(now));
    const p = own.paths;
    const there = path.join(p.archiveDir, "earlier");
    fs.mkdirSync(p.archiveDir, { recursive: true });
    fs.writeFileSync(there, "");
    fs.truncateSync(there, 300 * MB); // sparse: counted by its size, costing no disk
    addSession(own, "s1");
    own.upsertAgent("s1", "worker", { goal: "x" });
    fs.writeFileSync(path.join(p.agentDir("s1"), "big.log"), "");
    fs.truncateSync(path.join(p.agentDir("s1"), "big.log"), 300 * MB);
    own.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: new Date(now - 61 * 86_400_000).toISOString() }));
    const logged = tidyLogged(own, now);
    assert.deepEqual(logged, {
      out: ["agent-desk: archived 0 questions, 0 results, 1 sessions, 0 images older than 60 days\n", "agent-desk: deleted from the archive 1 item archived first, to keep it under 500 MB (300.0 MB)\n"],
      err: [],
    });
    assert.equal(fs.existsSync(there), false, "archived first: deleted");
    assert.equal(fs.statSync(path.join(p.archived(p.agentDir("s1")), "big.log")).size, 300 * MB, "archived by this run: kept, the archive under 500 MB");
  });

  it("deletes from the archive before archiving, so a session resumed after it was archived keeps none of what was there over 30 days", () => {
    const DAY = 86_400_000;
    // Ahead of the real clock: when an item was archived is the store's stamp then, later than the move's ctime.
    let now = Date.now() + 365 * DAY;
    const own = new Store(tempHome(), () => new Date(now));
    const p = own.paths;
    const run = (agent: string) => {
      addSession(own, "s1");
      own.upsertAgent("s1", agent, { goal: agent });
      own.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: new Date(now).toISOString() }));
      now += 61 * DAY; // the desk down meanwhile: this tidying is the first since
      assert.deepEqual(tidyLogged(own, now).err, []);
    };
    run("first");
    assert.deepEqual(fs.readdirSync(p.archived(p.agentDir("s1"))), ["first.json"]);
    run("second"); // resumed under the same id
    assert.deepEqual(fs.readdirSync(p.archived(p.agentDir("s1"))), ["second.json"], "what was archived 61 days before went first, not merged and dated anew");
  });

  it("takes a session whose successor never registered as ended 90 days after it, archiving it and deleting its attached images then", () => {
    const DAY = 86_400_000;
    const now = Date.now();
    for (const [days, over] of [[89, false], [91, true]] as const) {
      const own = new Store(tempHome(), () => new Date(now));
      addSession(own, "s1");
      const image = own.addImage(PNG);
      own.addMessage({ sessionId: "s1", from: "developer", text: "see", via: "desk", images: [image] });
      const file = own.imageFile(image)?.file ?? "";
      // 60 days archived and 30 more in the archive: only then may the session it went on as have been deleted from it.
      own.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: new Date(now - days * DAY).toISOString(), continuedAs: "never-registered" }));
      assert.deepEqual(tidyLogged(own, now).err, [], `${days} days`);
      assert.equal(own.getSession("s1") === undefined, over, `${days} days: ${over ? "archived" : "live"}`);
      assert.equal(fs.existsSync(file), !over, `${days} days: its image ${over ? "deleted" : "kept"}`);
      assert.equal(fs.existsSync(own.paths.archived(file)), false, `${days} days: its image not archived`);
    }
  });

  it("deletes the images attached to what a session received a day after it ended, saying how many and what failed", () => {
    const own = testStore();
    for (const id of ["s1", "s2"]) addSession(own, id);
    const [gone, stuck, kept] = [own.addImage(PNG), own.addImage(PNG), own.addImage(PNG)];
    own.addMessage({ sessionId: "s1", from: "developer", text: "see", via: "desk", images: [gone, stuck] });
    own.addMessage({ sessionId: "s2", from: "developer", text: "see", via: "desk", images: [kept] });
    const stuckFile = own.imageFile(stuck)?.file ?? "";
    fs.rmSync(stuckFile);
    fs.mkdirSync(stuckFile);
    fs.writeFileSync(path.join(stuckFile, "inside"), "");
    own.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T08:00:00.000Z" }));
    own.updateSession("s2", (s) => ({ ...s, state: "ended", endedAt: "2026-10-28T09:00:00.000Z" }));
    const logged = tidyLogged(own, Date.parse("2026-10-29T08:30:00.000Z"));
    assert.equal(own.imageFile(gone), undefined, "ended 24.5 h ago: deleted");
    assert.ok(own.imageFile(kept), "ended 23.5 h ago: kept");
    assert.deepEqual(logged.out, ["agent-desk: deleted 1 images attached to sessions that ended over 24 hours ago\n"]);
    assert.ok(logged.err.some((l) => l.startsWith("agent-desk: deleting the images attached to ended sessions: ") && l.includes(stuckFile)), logged.err.join(""));
  });
});

describe("tidying the store, a pass that throws", () => {
  /** Runs tidyStore on a store whose session s1 ended 61 days ago with an image attached, one pass made to throw. */
  function tidyWith(failing: "deleteImagesOfEndedSessions" | "archiveOlderThan" | "deleteFromArchive"): { own: Store; image: string; err: string } {
    const own = testStore();
    addSession(own, "s1");
    const image = own.addImage(PNG);
    own.addMessage({ sessionId: "s1", from: "developer", text: "see", via: "desk", images: [image] });
    own.updateSession("s1", (s) => ({ ...s, state: "ended", endedAt: "2026-08-01T08:00:00.000Z" }));
    own[failing] = () => {
      throw new Error("disk on fire");
    };
    const logged: string[] = [];
    const [out, err] = [process.stdout.write, process.stderr.write];
    process.stdout.write = () => true;
    process.stderr.write = (chunk: string | Uint8Array) => (logged.push(String(chunk)), true);
    try {
      tidyStore(own, Date.parse("2026-10-29T08:30:00.000Z"));
    } finally {
      [process.stdout.write, process.stderr.write] = [out, err];
    }
    return { own, image, err: logged.join("") };
  }

  it("is reported with what failed, and the archive still runs after the deletion failed", () => {
    const { own, image, err } = tidyWith("deleteImagesOfEndedSessions");
    assert.match(err, /agent-desk: deleting the images attached to ended sessions failed \(the other passes run regardless; all run again in 6 hours\): Error: disk on fire/);
    assert.equal(own.getSession("s1"), undefined, "archived");
    assert.ok(fs.existsSync(own.paths.archived(own.paths.session("s1"))));
    assert.ok(own.imageFile(image), "the deletion that failed deleted nothing");
  });

  it("is reported with what failed, and the deletion has run when the archive fails", () => {
    const { own, image, err } = tidyWith("archiveOlderThan");
    assert.match(err, /agent-desk: archiving failed \(the other passes run regardless; all run again in 6 hours\): Error: disk on fire/);
    assert.equal(own.imageFile(image), undefined, "deleted");
    assert.ok(own.getSession("s1"), "not archived");
  });

  it("is reported with what failed, and the deletion and the archive have run when deleting from the archive fails", () => {
    const { own, image, err } = tidyWith("deleteFromArchive");
    for (const what of ["was archived over 30 days ago", "was archived first, to keep it under 500 MB"]) {
      assert.ok(err.includes(`agent-desk: deleting from the archive what ${what} failed (the other passes run regardless; all run again in 6 hours): Error: disk on fire`), err);
    }
    assert.equal(own.imageFile(image), undefined, "deleted");
    assert.ok(fs.existsSync(own.paths.archived(own.paths.session("s1"))), "archived");
  });
});

describe("disk warnings", () => {
  it("name only the projects of sessions still running, not one whose process is gone or one that ended", () => {
    const me = procInfo(process.pid);
    assert.ok(me);
    const dir = os.tmpdir();
    const session = (name: string, more: Partial<Session>): Session =>
      ({ id: name, provider: "Test", project: { name, dir }, state: "waiting", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", ...more }) as Session;
    const sessions = [
      session("live", { process: { pid: process.pid, start: me.start, ancestors: [] } }),
      session("gone", { process: { pid: 2 ** 22 + 1, ancestors: [] } }),
      session("ended", { state: "ended" }),
    ];
    const problems: string[] = [];
    // Every disk counts as short of space at a ratio of 1, so only which sessions are listed is tested.
    assert.deepEqual(diskWarnings(sessions, problems, 1).flatMap((w) => w.projects), ["live"]);
    assert.deepEqual(problems, []);
  });

  it("count free space to the tenth of a GB the page shows, so a busy disk does not change the state at every check", () => {
    const me = procInfo(process.pid);
    assert.ok(me);
    const live = { id: "live", provider: "Test", project: { name: "live", dir: os.tmpdir() }, state: "waiting", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", process: { pid: process.pid, start: me.start, ancestors: [] } } as Session;
    const [warning] = diskWarnings([live], [], 1);
    assert.ok(warning);
    assert.equal(warning.freeBytes % 1e8, 0);
    const stat = fs.statfsSync(os.tmpdir());
    assert.ok(stat.bavail * stat.bsize - warning.freeBytes < 1e8 + 1e7, "rounded down, never more than the disk has");
  });
});

describe("machine warnings", () => {
  it("are read with the state, from the machine the desk was given", () => {
    const fake = tempHome();
    fs.writeFileSync(path.join(fake, "loadavg"), "9.20 4.00 2.00 1/100 200\n");
    const at = (cores: number) => deskState(testStore(), new Date(), { proc: fake, sys: fake, cores }).machine;
    assert.deepEqual(at(4), [{ reading: "load", value: 9.2, limit: 4 }]);
    assert.deepEqual(at(16), [], "quiet while healthy");
  });
});

describe("agents waiting for the machine", () => {
  it("shows a working agent waiting for the machine's load while a process of its own checkout runs the load gate, and only then", async () => {
    const me = procInfo(process.pid);
    assert.ok(me);
    const root = tempHome();
    const main = path.join(root, "shop");
    const nested = path.join(main, ".claude", "worktrees", "gated");
    const beside = path.join(root, "shop-plain");
    const over = path.join(root, "shop-over");
    for (const d of [path.join(nested, "src"), beside, over]) fs.mkdirSync(d, { recursive: true });
    const gate = waitingScript("load-gate.sh");
    const build = waitingScript("build.sh");
    const own = testStore();
    // An earlier session of the same process (/clear) left an agent of the same name running, shown under "orch":
    // only the agent of the checkout at the gate waits, keyed by the session holding it, not by where it shows.
    own.upsertSession({ id: "before", provider: "Test", project: { name: "shop", dir: main }, process: { pid: process.pid, start: me.start, ancestors: [] } });
    own.upsertAgent("before", "gated", { goal: "Same name, no checkout" });
    own.updateSession("before", (s) => ({ ...s, state: "ended" }));
    // This test's process stands for the session: what it starts through a shell is its work.
    own.upsertSession({ id: "orch", provider: "Test", project: { name: "shop", dir: main }, process: { pid: process.pid, start: me.start, ancestors: [] } });
    own.upsertAgent("orch", "gated", { goal: "Gated agent", worktree: nested });
    own.upsertAgent("orch", "mainline", { goal: "Agent on the main checkout", branch: "main" });
    own.upsertAgent("orch", "plain", { goal: "Plain agent", worktree: beside });
    own.upsertAgent("orch", "over", { goal: "Finished agent", worktree: over, state: "done" });
    const checkout = (p: string, branch: string, isMain = false) => ({ path: p, branch, head: "abc1234", main: isMain });
    own.putProjectScan({
      id: projectId(main),
      name: "shop",
      dir: main,
      worktrees: [checkout(main, "main", true), checkout(nested, "agent/gated"), checkout(beside, "agent/plain"), checkout(over, "agent/over")],
      totalBytes: 0,
      dayStart: { day: "2026-10-28", bytes: 0 },
      measuredAt: "2026-10-28T08:00:00.000Z",
      problems: [],
    });
    const waiting = () => {
      const state = deskState(own, new Date(), QUIET_MACHINE);
      assert.deepEqual(state.problems, []);
      return state.agents.filter((a) => a.waitingFor === "machine-load").map((a) => (a.sessionId === "orch" ? a.name : `${a.sessionId}/${a.name}`)).sort();
    };
    assert.deepEqual(waiting(), []);
    const started = [await runScript(build, beside), await runScript(gate, over)];
    try {
      assert.deepEqual(waiting(), [], "another script is no gate, and a finished agent waits for nothing");
      // Given to a shell with an option that takes a value, unlike the shebang runs: /proc shows `sh -o errexit <script>`.
      const gated = await runScript(gate, path.join(nested, "src"), ["sh", "-o", "errexit"]);
      started.push(gated);
      assert.deepEqual(waiting(), ["gated"], "in a folder of the nested worktree, the deepest checkout holding it: not the main checkout's agent");
      const atMain = await runScript(gate, main);
      started.push(atMain);
      assert.deepEqual(waiting(), ["gated", "mainline"], "through its shebang, in the main checkout");
      await gated.end();
      assert.deepEqual(waiting(), ["mainline"], "the nested worktree's gate open, its agent works again, and the main checkout's gate is not its");
      await atMain.end();
      assert.deepEqual(waiting(), []);
    } finally {
      await Promise.all(started.map((s) => s.end()));
    }
  });
});
