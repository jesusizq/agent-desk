// The page in a real headless Chrome: its errors kept in the desk's error log (POST /api/errors).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Store } from "../src/store/store.ts";
import { DRAWN, ownDesk, setupPage, SKIP } from "./page-harness.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The page's lines in the store's error log, without their time. */
const pageLines = (own: Store) => own.errors.last(1000).filter((l) => l.split(" ")[1] === "page").map((l) => l.split(" ").slice(2).join(" "));
async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await pause(50);
  }
}

describe("page: errors kept in the desk's log", SKIP, () => {
  setupPage();

  it("sends an uncaught error, a failed request and a failure the status line says once each", () =>
    ownDesk(async (page, own) => {
      // Each is said on the status line in turn, the latest in place of the one before: none is only in the log.
      const line = "document.querySelector('#status .status-line.bad .status-text')?.textContent ?? ''";
      const failures = [
        ['dispatchEvent(new ErrorEvent("error", { message: "x is undefined", filename: location.origin + "/app.js", lineno: 3, colno: 7, error: new Error("x is undefined") }))', "Page error: x is undefined"],
        ['setTimeout(() => Promise.reject(new Error("rejected in the test")))', "Page error: rejected in the test"],
        ['import("/server.js").then((m) => m.run(m.post("/api/sessions/no-such-session/forget")))', "no session no-such-session in the store"],
        ['import("/pieces.js").then((m) => m.report("Could not save the review: the test said no"))', "Could not save the review: the test said no"],
      ] as const;
      for (const [cause, said] of failures) {
        await page.eval(cause);
        await page.waitFor(`(${line}).startsWith(${JSON.stringify(said)})`);
      }
      await until("four page errors in the log", () => pageLines(own).length >= 4);
      await pause(2500); // another batch's time: nothing comes twice
      const lines = pageLines(own);
      assert.equal(lines.length, 4, lines.join("\n"));
      const one = (re: RegExp) => assert.equal(lines.filter((l) => re.test(l)).length, 1, `${re}: ${lines.join("\n")}`);
      one(/^computer \/: Page error: x is undefined\\nError: x is undefined\\n {4}at /);
      one(/^computer \/: Page error: rejected in the test\\nError: rejected in the test\\n {4}at /);
      one(/^computer \/: POST \/api\/sessions\/no-such-session\/forget: the desk answered 400: no session no-such-session in the store/);
      one(/^computer \/: Could not save the review: the test said no$/);
      assert.ok(lines.every((l) => !l.includes(own.secret())), "never the secret");
      const seen = page.errors.splice(0);
      assert.ok(seen.some((e) => e.includes("rejected in the test")) && seen.some((e) => e.includes("400")), seen.join("\n"));
    }));

  it("never loops when the errors cannot be sent", () =>
    ownDesk(async (page, own) => {
      await page.eval(`(() => {
        window.errorPosts = 0;
        const real = window.fetch;
        window.fetch = (url, init) => {
          if (new URL(String(url), location.href).pathname !== "/api/errors") return real(url, init);
          window.errorPosts++;
          return window.errorPosts === 1 ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(new Response("{}", { status: 500 }));
        };
        import("/pieces.js").then((m) => m.report("Something failed in the test"));
      })()`);
      await page.waitFor("window.errorPosts === 1");
      await page.eval(`import("/pieces.js").then((m) => m.report("Something else failed in the test"))`);
      await page.waitFor("window.errorPosts === 2");
      await pause(5000);
      assert.equal(await page.eval<number>("window.errorPosts"), 2, "a failure to send is never sent itself");
      assert.deepEqual(pageLines(own), [], "and nothing reached the log");
    }));

  it("gathers the same error into one entry and sends at most 20 a minute", () =>
    ownDesk(async (page, own) => {
      await page.eval(`import("/pieces.js").then((m) => {
        for (let i = 0; i < 5; i++) m.report("The same failure");
        for (let i = 0; i < 30; i++) m.report("Failure " + i);
      })`);
      await until("the first minute's errors", () => pageLines(own).length >= 20);
      await pause(2500);
      const lines = pageLines(own);
      assert.equal(lines.length, 20, lines.join("\n"));
      assert.ok(lines.includes("computer /: The same failure (5 times)"), lines.join("\n"));
      assert.ok(!lines.some((l) => l.includes("Failure 19")), "the rest of the minute is dropped");
    }));

  // Answers the routes the test names with what it gives, the rest from the desk.
  const stub = (answers: string) => `(() => {
    const real = window.fetch;
    const answers = ${answers};
    window.fetch = (url, init) => {
      const answer = answers[new URL(String(url), location.href).pathname];
      return answer ? answer(init) : real(url, init);
    };
  })()`;

  it("never logs a 409, a refused or locked answer or the desk out of reach, nor the line showing them", () =>
    ownDesk(async (page, own) => {
      await page.eval(stub(`{
        "/api/test-stale": () => Promise.resolve(new Response(JSON.stringify({ error: "the review changed since it was shown", stale: true, rev: 3 }), { status: 409 })),
        "/api/test-refused": () => Promise.resolve(new Response(JSON.stringify({ error: "refused: not this host" }), { status: 421 })),
        "/api/test-away": () => Promise.reject(new TypeError("Failed to fetch")),
        "/api/test-broken": () => Promise.resolve(new Response(JSON.stringify({ error: "the test broke it" }), { status: 500 })),
      }`));
      await page.eval(`import("/server.js").then((m) => {
        m.postJson("/api/test-stale").catch(() => {});
        m.run(m.postJson("/api/test-stale"));
        m.run(m.getJson("/api/test-refused"));
        m.run(m.getJson("/api/test-away"));
        m.run(m.getJson("/api/test-broken"));
      })`);
      await until("the one failure worth logging", () => pageLines(own).length >= 1);
      await pause(2500);
      assert.deepEqual(pageLines(own), ["computer /: GET /api/test-broken: the desk answered 500: the test broke it"]);
      page.errors.splice(0);
    }));

  it("never logs a request the desk answered locked, even as the page goes", () =>
    ownDesk(async (page, own) => {
      await page.eval(stub(`{ "/api/test-locked": () => Promise.resolve(new Response("{}", { status: 401, headers: { "X-Agent-Desk-Locked": "1" } })) }`));
      await page.eval(`import("/server.js").then((m) => m.run(m.getJson("/api/test-locked")))`);
      await pause(1000); // the page reloads, for the PIN page it would get from the tailnet
      await page.waitFor(DRAWN);
      await pause(2500);
      assert.deepEqual(pageLines(own), []);
      page.errors.splice(0);
    }));

  it("logs the state's fetch once while the same failure lasts", () =>
    ownDesk(async (page, own) => {
      await page.eval(stub(`{ "/api/state": () => Promise.resolve(new Response("{}", { status: 500 })) }`));
      await page.eval(`import("/server.js").then(async (m) => { await m.refresh(); await m.refresh(); })`);
      await until("the state's failure", () => pageLines(own).length >= 1);
      await pause(2500);
      assert.deepEqual(pageLines(own), ["computer /: GET /api/state: the desk answered 500"]);
      page.errors.splice(0);
    }));

  it("sends what waits as the page goes, with keepalive, only as much as a closing page may send", () =>
    ownDesk(async (page) => {
      await page.eval(`(() => {
        window.sent = [];
        const real = window.fetch;
        window.fetch = (url, init) => {
          if (new URL(String(url), location.href).pathname !== "/api/errors") return real(url, init);
          window.sent.push({ keepalive: init.keepalive, bytes: new TextEncoder().encode(init.body).length, entries: JSON.parse(init.body).entries.length });
          return Promise.resolve(new Response("{}"));
        };
        return import("/pieces.js").then((m) => { for (let i = 0; i < 19; i++) m.report(i + " " + "€".repeat(1990)); });
      })()`);
      await page.eval(`dispatchEvent(new Event("pagehide"))`);
      const [sent] = await page.eval<{ keepalive: boolean; bytes: number; entries: number }[]>("window.sent");
      assert.equal(sent?.keepalive, true);
      assert.ok((sent?.bytes ?? Infinity) <= 64 * 1024, `${sent?.bytes} bytes, within a closing page's 64 KiB`);
      assert.ok((sent?.entries ?? 0) > 0 && (sent?.entries ?? 0) < 19, `${sent?.entries} of 19 entries: those that fit`);
    }));

  it("says how many errors it did not send as soon as their minute ends", () =>
    ownDesk(async (page, own) => {
      await page.eval(`import("/pieces.js").then((m) => {
        const real = Date.now;
        Date.now = () => real() - 57_000; // the minute began 57 s ago
        m.report("Failure 0");
        Date.now = real;
        for (let i = 1; i < 25; i++) m.report("Failure " + i);
      })`);
      await until("the note of the 5 not sent", () => pageLines(own).some((l) => l.includes("5 more page errors in the minute before were not sent")), 15_000);
    }));

  it("keeps the service worker's failures, which the worker tells the page", () =>
    ownDesk(async (page, own) => {
      await page.eval(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { error: "service worker: could not keep /api/state on this device: QuotaExceededError: the quota was exceeded" } }))`);
      await until("the worker's failure", () => pageLines(own).length >= 1);
      assert.deepEqual(pageLines(own), ["computer /: service worker: could not keep /api/state on this device: QuotaExceededError: the quota was exceeded"]);
    }));
});
