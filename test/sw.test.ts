// The service worker in a real headless Chrome: what a device shows when the computer stops answering.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { after, afterEach, before, describe, it, mock } from "node:test";
import { pathToFileURL } from "node:url";
import { reviewCsp, REVIEW_ROUND_HEADER, reviewDocument, reviewHeaders } from "../src/web/review-rules.js";
import { Browser, findChrome, type Page } from "./browser.ts";

const chrome = findChrome();
const WEB = path.join(import.meta.dirname, "../src/web");
/** The desk's page as far as its worker goes: registered as app.js does, each time it is said why not counted in the tab. */
const PAGE = `<!doctype html><title>desk</title><script type="module">import { keepSavedDesk } from "/saved.js";
keepSavedDesk(() => sessionStorage.setItem("said", String(Number(sessionStorage.getItem("said") ?? 0) + 1))).then(() => (window.settled = true));</script>`;
/** What PAGE loads to register the worker, kept by it with the page. */
const PAGE_MODULES = ["/saved.js"];
/**
 * The worker as the desk registers it, behind a probe: the work it hands the browser to finish after an answer
 * (each `waitUntil`, as the copy it keeps of an answer already given) is tracked, and a `settled?` message is
 * answered once all of it has ended, so a test reads what the device kept only after it was written.
 */
const PROBED_WORKER = `import "/sw.js?unprobed";
const pending = new Set();
const waitUntil = ExtendableEvent.prototype.waitUntil;
ExtendableEvent.prototype.waitUntil = function (work) {
  const ended = Promise.resolve(work).then(() => {}, () => {});
  pending.add(ended);
  ended.then(() => pending.delete(ended));
  return waitUntil.call(this, work);
};
self.addEventListener("message", (e) => {
  if (e.data !== "settled?") return;
  waitUntil.call(e, (async () => {
    while (pending.size) await Promise.all(pending);
    e.ports[0].postMessage(true);
  })());
});`;
/** The caches the classic workers of earlier desks kept the desk in: "agent-desk" until its copies said when their unlock ends. */
const OLD_CACHES = ["agent-desk", "agent-desk-2"];
/** A classic worker as an earlier desk registered: network first, keeping every answer in each cache an earlier worker used. */
const OLD_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => e.request.method === "GET" && e.respondWith(fetch(e.request).then(async (r) => {
  for (const name of ${JSON.stringify(OLD_CACHES)}) await (await caches.open(name)).put(e.request, r.clone());
  return r;
})));`;
/** Logs to sessionStorage, across the tab's reloads, each cache the page deletes and each worker it unregisters, in order. */
const LOG_DELETIONS = `for (const [proto, method, entry] of [[CacheStorage.prototype, "delete", (name) => "delete " + name], [ServiceWorkerRegistration.prototype, "unregister", () => "unregister"]]) {
  const original = proto[method];
  proto[method] = function (...args) {
    sessionStorage.setItem("deletions", JSON.stringify([...JSON.parse(sessionStorage.getItem("deletions") ?? "[]"), entry(...args)]));
    return original.apply(this, args);
  };
}`;

let runs = 0;
/** The worker run as the module it is, a fresh one each time (its own top-level state), over the worker globals given. */
async function runWorker(globals: { self: object; caches?: object }): Promise<void> {
  Object.assign(globalThis, globals);
  await import(`${pathToFileURL(path.join(WEB, "sw.js")).href}?run=${++runs}`);
}

type Shown = { body: string; close: () => void };

/** The worker on a device that, like iOS (WebKit bug 258922), stacks notifications whatever their tag. */
type Tab = { name: string; focused: boolean; visibilityState: "visible" | "hidden" };
/** Two tabs open, the second focused: a failure goes to one of them, so it is logged once. */
const TWO_TABS: Tab[] = [
  { name: "first", focused: false, visibilityState: "visible" },
  { name: "focused", focused: true, visibilityState: "visible" },
];

/** The worker on a device that, like iOS (WebKit bug 258922), stacks notifications whatever their tag. */
async function workerOnIos(getNotifications?: () => Promise<Shown[]>, deleteCache?: (name: string) => Promise<boolean>, tabs = TWO_TABS) {
  const screen: Shown[] = [];
  const deleted: string[] = [];
  const caches = { delete: deleteCache ?? (async (name: string) => (deleted.push(name), true)) };
  const listeners = new Map<string, (e: unknown) => void>();
  const registration = {
    getNotifications: getNotifications ?? (async () => [...screen]),
    showNotification: async (_title: string, options: { body: string }) => {
      const shown: Shown = { body: options.body, close: () => void screen.splice(screen.indexOf(shown), 1) };
      screen.push(shown);
    },
  };
  const posted: unknown[] = [];
  const postedTo: string[] = [];
  const clients = { matchAll: async () => tabs.map(({ name, ...tab }) => ({ ...tab, postMessage: (m: unknown) => void (posted.push(m), postedTo.push(name)) })) };
  const self = { addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn), registration, navigator: {}, clients };
  const logged: unknown[][] = [];
  await runWorker({ self, caches });
  const push = async (message: object) => {
    const waits: Promise<unknown>[] = [];
    // What the worker logs while it handles the push, and only then.
    const errors = mock.method(console, "error", (...args: unknown[]) => void logged.push(args));
    try {
      listeners.get("push")?.({ data: { json: () => message }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    } finally {
      errors.mock.restore();
    }
  };
  return { push, logged, posted, postedTo, deleted, bodies: () => screen.map((n) => n.body) };
}

describe("service worker notifications", () => {
  it("keeps one notification on the screen, with the latest count", async () => {
    const { push, bodies } = await workerOnIos();
    await push({ count: 2 });
    await push({ count: 3 });
    await push({ count: 4 });
    assert.deepEqual(bodies(), ["4 need you"]);
  });

  it("replaces the count with the notice that the PIN ended, and deletes the desk the device kept", async () => {
    const { push, bodies, deleted } = await workerOnIos();
    await push({ count: 2 });
    assert.deepEqual(deleted, [], "a count leaves the saved desk alone");
    await push({ pinEnded: true });
    assert.deepEqual(bodies(), ["Enter the PIN to keep getting notifications"]);
    assert.equal(deleted.length, 1, "the PIN ended: the saved desk is deleted");
  });

  it("still shows the notice that the PIN ended when the saved desk cannot be deleted, and says why", async () => {
    const { push, bodies, logged } = await workerOnIos(undefined, () => Promise.reject(new Error("no cache storage")));
    await push({ pinEnded: true });
    assert.deepEqual(bodies(), ["Enter the PIN to keep getting notifications"]);
    assert.match(String(logged[0]), /no cache storage/);
  });

  it("still shows the notification when the old ones cannot be listed, since iOS requires one for every push", async () => {
    const { push, bodies, logged, posted, postedTo } = await workerOnIos(() => Promise.reject(new Error("no list")));
    await push({ count: 2 });
    assert.deepEqual(bodies(), ["2 need you"]);
    assert.match(String(logged[0]), /no list/);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(postedTo, ["focused"], "told to one open page, the focused one, which keeps it in the desk's error log");
    assert.match(String((posted[0] as { error?: unknown }).error), /^service worker: could not clear the previous notifications: Error: no list\n {4}at /);
  });

  it("tells a visible page when none is focused, else the first one open", async () => {
    const noList = () => Promise.reject(new Error("no list"));
    for (const [tabs, told] of [
      [[{ name: "hidden", focused: false, visibilityState: "hidden" }, { name: "visible", focused: false, visibilityState: "visible" }], "visible"],
      [[{ name: "first", focused: false, visibilityState: "hidden" }, { name: "second", focused: false, visibilityState: "hidden" }], "first"],
    ] satisfies [Tab[], string][]) {
      const { push, postedTo } = await workerOnIos(noList, undefined, tabs);
      await push({ count: 1 });
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(postedTo, [told]);
    }
  });

  it("does not tell the pages a failure met after the PIN ended: the desk refuses their posts then", async () => {
    const { push, posted } = await workerOnIos(undefined, () => Promise.reject(new Error("no cache storage")));
    await push({ pinEnded: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(posted, []);
  });
});

describe("service worker requests", () => {
  it("leaves the event stream to the network, never answering it from the device", async () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const origin = "http://127.0.0.1:7420";
    await runWorker({ self: { addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn), location: { origin } } });
    const answered = (path: string) => {
      let taken = false;
      const respondWith = (p: Promise<unknown>) => {
        taken = true;
        p.catch(() => {}); // the cache this sandbox lacks makes the answer fail; only whether the worker took the request matters
      };
      listeners.get("fetch")?.({ request: { method: "GET", url: origin + path }, respondWith });
      return taken;
    };
    assert.equal(answered("/api/events"), false);
    assert.equal(answered("/api/state"), true, "while the state is kept");
  });
});

describe("service worker", { skip: chrome ? false : "no Chrome found (set AGENT_DESK_CHROME)" }, () => {
  let browser: Browser;
  let server: http.Server;
  let base: string;
  let mode: "up" | "hung" | "gateway" | "dropped" | "locked" | "slow" | "held" | "heldLocked" = "up";
  /** The state's answers held (modes "held" and "heldLocked"), each sending its answer as the desk gave it when asked. */
  const heldStates: (() => void)[] = [];
  /** Once the desk holds a request for the state. */
  async function stateHeld(): Promise<void> {
    for (const end = Date.now() + 5000; !heldStates.length; ) {
      assert.ok(Date.now() < end, "the desk got the state's request");
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  /** Set, the desk answers as to a device that entered the PIN: with when its unlock ends. Unset, as to this computer. */
  let unlockEnds: number | undefined;
  const SAVED_TEXT = "the desk";
  const REVIEW = "rv-offline";
  const REVIEW_HTML = "<!doctype html><html><head><title>cards</title></head><body>cards</body></html>";
  const REVIEW_SHIM = "/* the shim */";
  let reviewSaved: { data: Record<string, string>; rev: number } = { data: {}, rev: 0 };
  /** The changes the desk applied, by id: one sent again is answered `again`, as the desk does (its sender's last). */
  const reviewApplied = new Set<string>();
  /** Set, the worker cannot be fetched, as a browser that cannot run it as a module fails to register it. */
  let workerRefused = false;

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/old-sw.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(OLD_WORKER);
      if (req.url === "/sw.js" && workerRefused) return res.writeHead(404).end();
      if (req.url === "/sw.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(PROBED_WORKER);
      if (req.url === "/sw.js?unprobed") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(fs.readFileSync(path.join(WEB, "sw.js")));
      // The worker and the modules it imports, as the desk serves them; the shim is this test's own.
      if (/^\/[\w-]+\.js$/.test(req.url ?? "") && req.url !== "/review-shim.js" && fs.existsSync(path.join(WEB, req.url ?? ""))) {
        return res.writeHead(200, { "Content-Type": "text/javascript" }).end(fs.readFileSync(path.join(WEB, req.url ?? "")));
      }
      if (req.url?.startsWith("/review") || req.url?.startsWith("/api/reviews/")) {
        if (mode === "dropped") return req.socket.destroy();
        const unlock = unlockEnds === undefined ? {} : { "X-Agent-Desk-Unlock-Ends": String(unlockEnds) };
        if (req.url === "/review-shim.js") return res.writeHead(200, { "Content-Type": "text/javascript", ...unlock }).end(REVIEW_SHIM);
        if (req.url === `/review/${REVIEW}/raw`) return res.writeHead(200, { ...reviewHeaders(base), [REVIEW_ROUND_HEADER]: "3", ...unlock }).end(REVIEW_HTML);
        if (req.url === `/review/${REVIEW}`) return res.writeHead(200, { ...reviewHeaders(base), [REVIEW_ROUND_HEADER]: "3", ...unlock }).end(reviewDocument(REVIEW_HTML, reviewSaved, REVIEW_SHIM, 3));
        if (req.url === `/api/reviews/${REVIEW}/state` && req.method === "GET") return res.writeHead(200, { "Content-Type": "application/json", ...unlock }).end(JSON.stringify(reviewSaved));
        if (req.url === `/api/reviews/${REVIEW}/state` && req.method === "POST") {
          let body = "";
          req.on("data", (c: Buffer) => (body += c.toString()));
          req.on("end", () => {
            const { ops, id } = JSON.parse(body) as { ops: { op: string; key: string; value: string }[]; id?: string };
            if (id !== undefined && reviewApplied.has(id)) return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ rev: reviewSaved.rev, again: true }));
            if (id !== undefined) reviewApplied.add(id);
            for (const o of ops) if (o.op === "set") reviewSaved.data[o.key] = o.value;
            reviewSaved.rev++;
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ rev: reviewSaved.rev }));
          });
          return;
        }
        return res.writeHead(404).end();
      }
      if (req.url === "/" || req.url === "/api/state") {
        if (mode === "hung") return; // never answered: a computer asleep
        if (mode === "gateway") return res.writeHead(502).end("Bad Gateway");
        if (mode === "dropped") return req.socket.destroy(); // no network at all
        const unlock = unlockEnds === undefined ? {} : { "X-Agent-Desk-Unlock-Ends": String(unlockEnds) };
        if (req.url === "/api/state") {
          const locked = () => res.writeHead(401, { "Content-Type": "application/json", "X-Agent-Desk-Locked": "1" }).end('{"error":"locked: enter the PIN"}');
          if (mode === "locked") return locked();
          if (mode === "heldLocked") return void heldStates.push(locked);
          // Answered at once, then carried slowly, as a large state over a weak link to a phone.
          if (mode === "held") return void heldStates.push(() => res.writeHead(200, { "Content-Type": "application/json", ...unlock }).end('{"desk":true}'));
          if (mode === "slow") return void (res.writeHead(200, { "Content-Type": "application/json", ...unlock }).write('{"desk":'), setTimeout(() => res.end('"slow"}'), 6000));
          return res.writeHead(200, { "Content-Type": "application/json", ...unlock }).end('{"desk":true}');
        }
        if (mode === "locked") return res.writeHead(200, { "Content-Type": "text/html", "X-Agent-Desk-Locked": "1" }).end("<!doctype html><title>pin</title>Enter your PIN");
        return res.writeHead(200, { "Content-Type": "text/html", ...unlock }).end(`${PAGE}${SAVED_TEXT}`);
      }
      return res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await Browser.launch(chrome ?? "");
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      server?.closeAllConnections();
      await new Promise((r) => server?.close(r));
    }
  });

  /**
   * The tabs a test opened, closed when it ends: one left on the worker's "can't reach" page reloads itself every 10 s,
   * asking the one server of them all for the desk while a later test has it answer otherwise.
   */
  const tabs: Page[] = [];
  afterEach(async () => {
    for (const tab of tabs.splice(0)) await tab.close();
  });

  /** A tab on the desk, starting with nothing saved, whose requests go through the worker. */
  async function openDesk() {
    mode = "up";
    const page = await browser.newPage(800, 600);
    tabs.push(page);
    /** Once what the worker keeps of the answers given so far is written: an answer reaches the page before its copy is kept. */
    const settled = () => page.eval(`new Promise((done) => { const c = new MessageChannel(); c.port1.onmessage = done; navigator.serviceWorker.controller.postMessage("settled?", [c.port2]); })`);
    /** Loads the desk again and waits for the new document, not the old one still complete. */
    const load = async () => {
      await page.eval("window.oldDocument = true");
      await page.send("Page.navigate", { url: `${base}/` });
      await page.waitFor("window.oldDocument === undefined && document.readyState === 'complete'", 10_000);
      await settled();
      return page.eval<string>("document.title");
    };
    await page.goto(`${base}/`);
    await page.eval("navigator.serviceWorker.ready");
    await page.eval("caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n))))");
    await load(); // this load goes through the worker, which saves it
    /** What the worker answers for `route` now: the page's title, the state's text, or "failed". */
    const fetched = async (route: string) => {
      const answer = await page.eval<string>(`fetch(${JSON.stringify(route)}).then((r) => r.text()).then((t) => /<title>(.*?)<\\/title>/.exec(t)?.[1] ?? t, () => "failed")`);
      await settled();
      return answer;
    };
    const savedCount = () => page.eval<number>("caches.keys().then((names) => Promise.all(names.map((n) => caches.open(n).then((c) => c.keys())))).then((all) => all.flat().length)");
    /** The paths of what the device keeps, in order. */
    const savedPaths = () => page.eval<string[]>("caches.keys().then((names) => Promise.all(names.map((n) => caches.open(n).then((c) => c.keys())))).then((all) => all.flat().map((r) => new URL(r.url).pathname).sort())");
    return { page, load, fetched, settled, savedCount, savedPaths };
  }

  it("shows the saved desk when the computer hangs or the desk is down, and on this computer keeps it", async () => {
    unlockEnds = undefined;
    const { page, load } = await openDesk();
    assert.equal(await page.eval<boolean>(`caches.match("/").then(Boolean)`), true, "saved");

    mode = "gateway";
    assert.equal(await load(), "desk", "a 502 from the gateway shows the saved desk");
    assert.ok((await page.eval<string>("document.body.textContent")).includes(SAVED_TEXT));

    mode = "hung";
    assert.equal(await load(), "desk", "no answer at all shows the saved desk once the wait ends");
  });

  it("with nothing saved, says why the desk cannot be shown instead of the browser's error page, and the desk once it answers", async () => {
    unlockEnds = undefined;
    const { page, load, fetched } = await openDesk();
    await page.eval("caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n))))");
    const shown = () => page.eval<[string, string]>("[document.querySelector('main')?.dataset.unreachable ?? '', document.querySelector('meta[http-equiv=refresh]')?.content ?? '']");
    mode = "dropped";
    assert.equal(await load(), "Agent Desk: Can't reach the computer");
    assert.deepEqual(await shown(), ["offline", "10"], "it tries again on its own");
    assert.equal(await fetched("/"), "failed", "only the page's own load gets it, not a request of the page");
    mode = "gateway";
    assert.equal(await load(), "Agent Desk: The desk is not running");
    mode = "hung";
    assert.equal(await load(), "Agent Desk: The computer does not answer", "once the wait ends");
    mode = "up";
    assert.equal(await load(), "desk");
  });

  it("passes on an answer that began within its wait however long it takes to arrive, and keeps it once whole", async () => {
    unlockEnds = undefined;
    const { fetched } = await openDesk();
    assert.equal(await fetched("/api/state"), '{"desk":true}');
    mode = "slow";
    assert.equal(await fetched("/api/state"), '{"desk":"slow"}', "the computer answered: not the saved copy, which would show the desk offline");
    mode = "hung";
    assert.equal(await fetched("/api/state"), '{"desk":"slow"}', "the slow answer was kept");
  });

  it("deletes a device's saved desk once the desk answers it is locked, and never saves the PIN page", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { load, fetched, savedCount, savedPaths } = await openDesk();
    assert.equal(await fetched("/api/state"), '{"desk":true}');
    assert.deepEqual(await savedPaths(), ["/", "/api/state", ...PAGE_MODULES], "the page, its modules and the state are saved while the unlock lasts");
    mode = "gateway";
    assert.equal(await load(), "desk", "while the unlock lasts the device shows the saved desk");

    mode = "locked";
    assert.match(await fetched("/api/state"), /locked/, "the state answers 401 locked");
    assert.equal(await savedCount(), 0, "a locked answer to the state deletes every saved copy");
    mode = "up";
    await load();
    mode = "locked";
    assert.equal(await load(), "pin", "a locked device sees the PIN page, not the saved desk");
    assert.equal(await savedCount(), 0, "the PIN page deletes the saved desk, and is not saved in its place");

    mode = "gateway";
    assert.notEqual(await load(), "desk", "the desk down, nothing saved is shown");
    mode = "dropped";
    assert.equal(await fetched("/"), "failed", "nor with no network at all");
  });

  it("keeps nothing of an answer still arriving when the desk answers it is locked", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { page, fetched, savedCount } = await openDesk();
    mode = "slow";
    await page.eval(`void (window.slow = fetch("/api/state").then((r) => ((window.begun = true), r.text())))`);
    await page.waitFor("window.begun === true");
    // The PIN page, not the state again: the browser would hold a second request for the state behind the first.
    mode = "locked";
    assert.equal(await fetched("/"), "pin");
    assert.equal(await page.eval("window.slow"), '{"desk":"slow"}', "the answer begun before the lock arrives whole");
    assert.equal(await savedCount(), 0, "its copy, still being written at the lock, is not kept after it");
    mode = "dropped";
    assert.equal(await fetched("/api/state"), "failed", "nor shown offline");
  });

  it("leaves what a device saved under a newer unlock at a locked answer that arrives after it", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { page, fetched, settled, savedCount, savedPaths } = await openDesk();
    mode = "heldLocked";
    await page.eval(`void (window.late = fetch("/api/state").then((r) => r.text()))`);
    await stateHeld();
    mode = "locked";
    assert.equal(await fetched("/"), "pin");
    assert.equal(await savedCount(), 0);
    // The PIN entered: the desk is saved again.
    mode = "up";
    assert.equal(await fetched("/"), "desk");
    heldStates.shift()?.();
    assert.match(await page.eval<string>("window.late"), /locked/);
    await settled();
    assert.deepEqual(await savedPaths(), ["/"]);
  });

  it("keeps nothing of an answer whose headers arrive after the desk answered it is locked", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { page, fetched, settled, savedCount } = await openDesk();
    mode = "held";
    await page.eval(`void (window.late = fetch("/api/state").then((r) => r.text()))`);
    await stateHeld();
    mode = "locked";
    assert.equal(await fetched("/"), "pin");
    heldStates.shift()?.();
    assert.equal(await page.eval("window.late"), '{"desk":true}', "the answer sent before the lock reaches the page");
    await settled();
    assert.equal(await savedCount(), 0, "but no copy of it is kept after the lock");
    mode = "dropped";
    assert.equal(await fetched("/api/state"), "failed", "nor shown offline");
  });

  it("never shows a device's saved desk once its unlock has ended, even offline, and deletes it", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { page, fetched, savedCount, savedPaths } = await openDesk();
    assert.equal(await fetched("/api/state"), '{"desk":true}');
    assert.deepEqual(await savedPaths(), ["/", "/api/state", ...PAGE_MODULES]);
    // The device's clock passes the end while the computer does not answer: the page's copy now says its unlock ended.
    await page.eval(`caches.keys().then(async ([name]) => {
      const cache = await caches.open(name);
      const saved = await cache.match("/");
      const headers = new Headers(saved.headers);
      headers.set("X-Agent-Desk-Unlock-Ends", String(Date.now() - 1));
      await cache.put("/", new Response(await saved.blob(), { headers }));
    })`);
    mode = "dropped";
    assert.equal(await fetched("/"), "failed", "no network: the ended copy is not shown");
    assert.equal(await savedCount(), 0, "and every saved copy is deleted, the state's too");

    unlockEnds = Date.now() - 1000;
    mode = "up";
    assert.equal(await fetched("/"), "desk", "an answer under an unlock already ended by this device's clock is shown");
    assert.equal(await savedCount(), 0, "but not saved");
  });

  it("opens a review offline from what the device kept, with the changes made since, under the review's sandbox", async () => {
    unlockEnds = Date.now() + 3600_000;
    reviewSaved = { data: { a: "1" }, rev: 1 };
    const { page, settled, savedCount } = await openDesk();
    /** What the worker answers for a review route: its status, headers and text, or "failed". */
    const get = async (route: string, init = "{}") => {
      const answer = await page.eval<{ status: number; headers: Record<string, string>; text: string } | "failed">(`fetch(${JSON.stringify(route)}, ${init}).then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers), text: await r.text() }), () => "failed")`);
      await settled();
      return answer;
    };
    const save = (key: string, value: string) => get(`/api/reviews/${REVIEW}/state`, `{ method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ ops: [{ op: "set", key, value }] }))} }`);
    // What the desk page fetches when it opens a review on a device with a worker (src/web/review.js).
    for (const route of [`/review/${REVIEW}/raw`, "/review-shim.js", `/api/reviews/${REVIEW}/state`]) assert.notEqual(await get(route), "failed");
    await save("b", "2");
    mode = "dropped";
    assert.equal(await save("c", "3"), "failed", "offline, the change does not reach the desk");
    const offline = await get(`/review/${REVIEW}`);
    assert.notEqual(offline, "failed");
    if (offline === "failed") return;
    assert.equal(offline.headers["content-security-policy"], reviewCsp(base), "the sandbox, offline as online: never the desk's origin");
    const expected = Object.fromEntries(Object.entries(reviewHeaders(base)).map(([k, v]) => [k.toLowerCase(), v]));
    for (const [k, v] of Object.entries(expected)) assert.equal(offline.headers[k], v, k);
    // Its saved page too, as the desk sent it.
    const raw = await get(`/review/${REVIEW}/raw`);
    assert.ok(raw !== "failed" && raw.headers["content-security-policy"] === reviewCsp(base));
    assert.equal(offline.text, reviewDocument(REVIEW_HTML, { data: { a: "1", b: "2", c: "3" }, rev: 2 }, REVIEW_SHIM, 3), "the page with every change kept, sent or not");
    assert.ok(offline.text.includes("window.__agentDeskRound=3;"), "saying the round its copy is, as the desk's header named it");

    mode = "locked";
    assert.match(await page.eval<string>("fetch('/api/state').then((r) => r.text())"), /locked/);
    assert.equal(await savedCount(), 0, "the PIN ended: the review's copies go with the rest");
    mode = "dropped";
    assert.equal(await get(`/review/${REVIEW}`), "failed");
  });

  it("leaves its copy of a review's state as the desk holds it when a change sent again was applied already", async () => {
    unlockEnds = Date.now() + 3600_000;
    reviewSaved = { data: { a: "1" }, rev: 1 };
    const { page, settled } = await openDesk();
    const get = async (route: string, init = "{}") => {
      const answer = await page.eval<{ text: string } | "failed">(`fetch(${JSON.stringify(route)}, ${init}).then(async (r) => ({ text: await r.text() }), () => "failed")`);
      await settled();
      return answer;
    };
    const change = JSON.stringify({ id: "change-sent-twice-0", sender: "page-of-this-device", round: 3, ops: [{ op: "set", key: "d", value: "4" }] });
    const save = () => get(`/api/reviews/${REVIEW}/state`, `{ method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(change)} }`);
    for (const route of [`/review/${REVIEW}/raw`, "/review-shim.js", `/api/reviews/${REVIEW}/state`]) assert.notEqual(await get(route), "failed");
    await save();
    // Another device changes the same key; this device reads it, then sends its change again, its answer lost.
    reviewSaved.data.d = "5";
    reviewSaved.rev++;
    assert.notEqual(await get(`/api/reviews/${REVIEW}/state`), "failed");
    assert.deepEqual(await save(), { text: JSON.stringify({ rev: 3, again: true }) });
    mode = "dropped";
    const offline = await get(`/review/${REVIEW}`);
    assert.notEqual(offline, "failed");
    if (offline !== "failed") assert.equal(offline.text, reviewDocument(REVIEW_HTML, { data: { a: "1", d: "5" }, rev: 3 }, REVIEW_SHIM, 3), "the other device's value, not this one's again");
  });

  it("where the worker cannot register, deletes the saved desk before the earlier worker, says so once, and keeps nothing after", async () => {
    unlockEnds = Date.now() + 3600_000;
    const { page, savedCount } = await openDesk();
    await page.eval("navigator.serviceWorker.register('/old-sw.js')");
    await page.waitFor("navigator.serviceWorker.controller?.scriptURL.endsWith('/old-sw.js')", 10_000);
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: LOG_DELETIONS });
    workerRefused = true;
    try {
      /** Loads the desk again, once its worker's registration is settled in a tab no worker controls. */
      const settle = async () => {
        await page.eval("window.oldDocument = true");
        await page.send("Page.navigate", { url: `${base}/` });
        await page.waitFor("window.oldDocument === undefined && window.settled === true && navigator.serviceWorker.controller === null", 10_000);
      };
      await settle();
      assert.equal(await page.eval<string>("performance.getEntriesByType('navigation')[0].type"), "reload", "the tab the earlier worker still controlled reloads without it");
      assert.equal(await page.eval<boolean>("navigator.serviceWorker.getRegistration().then((r) => r === undefined)"), true, "the earlier worker is gone");
      assert.equal(await savedCount(), 0, "nothing of the desk is kept with no worker to delete it");
      const deletions = await page.eval<string[]>("JSON.parse(sessionStorage.getItem('deletions'))");
      assert.deepEqual(deletions.slice(0, -1).sort(), OLD_CACHES.map((name) => `delete ${name}`), "every cache an earlier worker kept is deleted");
      assert.equal(deletions.at(-1), "unregister", "and only then that worker");
      assert.equal(await page.eval<string>("sessionStorage.getItem('said')"), "1");
      await settle();
      assert.equal(await page.eval<string>("sessionStorage.getItem('said')"), "1", "said once, not at every load");
      assert.equal(await savedCount(), 0);
    } finally {
      workerRefused = false;
    }
  });
});
