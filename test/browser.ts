// Drives a headless Chrome through the DevTools protocol with Node's own WebSocket, so the page is
// tested in a real browser without a test dependency. Chrome comes from AGENT_DESK_CHROME or PATH.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { tempDir } from "./temp.ts";

const CANDIDATES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
const WAIT_MS = 5000;
// A runner's first Chrome start, with a cold disk, takes several seconds.
const LAUNCH_MS = 30_000;
// A person's double click or double tap: inside any page's window for one (the desk's narrowest is 320 ms).
const CLICK_GAP_MS = 80;
const PRESS_MS = 10;
// Outside scripts/test.sh (which waits once for the whole run), a test file's first browser waits for the
// machine to have room, so agents running test files by hand never pile browsers on a saturated machine.
let gated = process.env.AGENT_DESK_GATED === "1";
function waitForRoom(): void {
  if (gated) return;
  gated = true;
  const deadline = String(Math.floor(Date.now() / 1000) + Number(process.env.TEST_GATE_WAIT ?? 300));
  const gate = spawnSync("bash", [path.join(import.meta.dirname, "..", "scripts", "load-gate.sh"), "--class", "heavy"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, GATE_DEADLINE: deadline } });
  if (gate.status !== 0) throw new Error(`scripts/load-gate.sh failed (exit ${gate.status ?? gate.signal}): ${gate.error?.message ?? "see its output above"}`);
}

/** The Chrome to run, or null when this machine has none (the page tests are then skipped, never in CI). */
export function findChrome(): string | null {
  const chosen = process.env.AGENT_DESK_CHROME;
  if (chosen) return chosen;
  return CANDIDATES.find((name) => spawnSync("which", [name]).status === 0) ?? null;
}

type Message = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: { message: string } };

export class Browser {
  private next = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }>();
  private readonly listeners = new Map<string, (m: Message) => void>();
  /** Waiting for a page's session to end with its tab (Page.close), by session. */
  private readonly detaching = new Map<string, () => void>();
  /** The tabs still open in each browser context of the pages, by context. */
  private readonly tabsIn = new Map<string, number>();

  private readonly proc: ChildProcess;
  private readonly ws: WebSocket;

  private constructor(proc: ChildProcess, ws: WebSocket) {
    this.proc = proc;
    this.ws = ws;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as Message;
      if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p?.reject(new Error(`${p.method}: ${m.error.message}`));
        else p?.resolve(m.result);
      } else if (m.sessionId) this.listeners.get(m.sessionId)?.(m);
      else if (m.method === "Target.detachedFromTarget") {
        const sessionId = String(m.params?.sessionId);
        this.detaching.get(sessionId)?.();
        this.listeners.delete(sessionId);
      }
    });
  }

  /**
   * `mouse`: a computer with a mouse. Headless Chrome finds no pointer, so it draws every page as a device nothing
   * hovers on (hover: none); with it, only a page under touch emulation is drawn so.
   */
  static async launch(chrome: string, { mouse = false } = {}): Promise<Browser> {
    waitForRoom();
    const profile = tempDir("agent-desk-chrome-");
    // A fake audio output: each running AudioContext would hold a connection to the machine's sound server, which
    // takes 64 in all, shared with every other Chrome and the desktop. CI runners forbid the user namespaces
    // Chrome's sandbox needs; the page under test is our own.
    const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--disable-audio-output"];
    if (process.env.CI) args.push("--no-sandbox");
    // Blink's own numbers: hover 2 is "hovers", pointer 4 is "fine".
    if (mouse) args.push("--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4");
    // Chrome leaves files of its own in the temp dir: here, they go too. A short name, as it aborts when its socket's path is too long.
    const proc = spawn(chrome, [...args, "about:blank"], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: tempDir("c-") } });
    let err = "";
    proc.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
    try {
      // Chrome writes its port and path to DevToolsActivePort in the profile once it listens.
      const portFile = path.join(profile, "DevToolsActivePort");
      const end = Date.now() + LAUNCH_MS;
      while (!fs.existsSync(portFile) || fs.readFileSync(portFile, "utf8").split("\n").length < 2) {
        if (proc.exitCode !== null) throw new Error(`${chrome} exited with ${proc.exitCode}:\n${err}`);
        if (Date.now() > end) throw new Error(`${chrome} did not open its DevTools port in ${LAUNCH_MS} ms:\n${err}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      const [port, wsPath] = fs.readFileSync(portFile, "utf8").split("\n");
      const url = `ws://127.0.0.1:${port}${wsPath}`;
      const ws = new WebSocket(url);
      await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)), { once: true });
      });
      return new Browser(proc, ws);
    } catch (error) {
      // A Chrome left running would keep the test process alive.
      proc.kill("SIGKILL");
      throw error;
    }
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.next;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method }));
  }

  /**
   * Closes a tab and returns once its session has ended, which Chrome does only after the page's
   * pagehide and unload handlers ran: Target.closeTarget answers before them.
   */
  async closeTab(targetId: string, sessionId: string, context: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const detached = new Promise<void>((resolve, reject) => {
      this.detaching.set(sessionId, resolve);
      timer = setTimeout(() => reject(new Error(`the tab ${targetId} was still open ${WAIT_MS} ms after it was closed`)), WAIT_MS);
    });
    try {
      await this.send("Target.closeTarget", { targetId });
      await detached;
    } finally {
      clearTimeout(timer);
      this.detaching.delete(sessionId);
    }
    const left = (this.tabsIn.get(context) ?? 1) - 1;
    if (left > 0) this.tabsIn.set(context, left);
    else {
      this.tabsIn.delete(context);
      await this.send("Target.disposeBrowserContext", { browserContextId: context });
    }
  }

  /**
   * A page in a browser context of its own, its origin's storage, caches and workers empty as at a first visit: a later
   * desk of the same test file may listen on a port an earlier one had, and find what its pages left. `tabOf`: another
   * tab of that page's context, sharing its storage.
   */
  async newPage(width: number, height: number, { tabOf }: { tabOf?: Page | undefined } = {}): Promise<Page> {
    const context = tabOf?.context ?? (await this.send<{ browserContextId: string }>("Target.createBrowserContext")).browserContextId;
    this.tabsIn.set(context, (this.tabsIn.get(context) ?? 0) + 1);
    const { targetId } = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context });
    const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, targetId, context);
    this.listeners.set(sessionId, (m) => page.onEvent(m));
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable"].map((m) => page.send(m)));
    await page.resize(width, height);
    return page;
  }

  async close(): Promise<void> {
    // A graceful close, so Chrome's helper processes are done with the profile before it is removed.
    const exited = new Promise((resolve) => this.proc.once("exit", resolve));
    await Promise.race([this.send("Browser.close"), exited]).catch(() => {}); // the socket may close before the reply
    const killer = setTimeout(() => this.proc.kill("SIGKILL"), WAIT_MS);
    await exited;
    clearTimeout(killer);
    this.ws.close();
  }
}

export class Page {
  /** Uncaught exceptions, console errors and browser errors (CSP, failed loads), in order. */
  readonly errors: string[] = [];
  /** The sessions attached to this page's out-of-process frames (a sandboxed iframe runs in its own process), by target. */
  private readonly frames = new Map<string, string>();
  /** Waiting for the page's next document to load (reloadedBy). */
  private readonly loads = new Set<() => void>();

  private readonly browser: Browser;
  private readonly sessionId: string;
  private readonly targetId: string;
  /** The browser context the page's tab is in. */
  readonly context: string;

  constructor(browser: Browser, sessionId: string, targetId: string, context: string) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.context = context;
  }

  /**
   * Closes the tab, so it no longer reacts to the store (a chime of its own, a stream of the browser's),
   * once what it does as it goes (the errors it still sends at pagehide) is done.
   */
  close(): Promise<void> {
    return this.browser.closeTab(this.targetId, this.sessionId, this.context);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.browser.send<T>(method, params, this.sessionId);
  }

  /** Grants `origin` the `permissions` in this page's browser context, as the developer allowing them. */
  async grant(origin: string, permissions: string[]): Promise<void> {
    await this.browser.send("Browser.grantPermissions", { origin, permissions, browserContextId: this.context });
  }

  onEvent(m: Message): void {
    const p = m.params ?? {};
    if (m.method === "Runtime.exceptionThrown") {
      const d = p.exceptionDetails as { text: string; exception?: { description?: string } };
      this.errors.push(d.exception?.description ?? d.text);
    } else if (m.method === "Log.entryAdded") {
      const entry = p.entry as { level: string; text: string; url?: string };
      if (entry.level === "error") this.errors.push(`${entry.text} ${entry.url ?? ""}`.trim());
    } else if (m.method === "Runtime.consoleAPICalled" && p.type === "error") {
      this.errors.push((p.args as { value?: unknown; description?: string }[]).map((a) => String(a.value ?? a.description)).join(" "));
    } else if (m.method === "Page.loadEventFired") for (const loaded of this.loads) loaded();
  }

  /**
   * The value of an expression run in this page's one frame whose address holds `url`, once it has
   * loaded. Such a frame (a sandboxed iframe) runs in a process of its own: it is reached as its own target.
   */
  async inFrame<T>(url: string, expression: string): Promise<T> {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const { targetInfos } = await this.browser.send<{ targetInfos: { targetId: string; type: string; url: string; parentFrameId?: string }[] }>("Target.getTargets");
      // A frame replaced lingers a moment as a target: only once it is gone is the one left the page's.
      const found = targetInfos.filter((t) => t.type === "iframe" && t.parentFrameId === this.targetId && t.url.includes(url));
      const target = found.length === 1 ? found[0] : undefined;
      if (target) {
        let session = this.frames.get(target.targetId);
        if (!session) {
          session = (await this.browser.send<{ sessionId: string }>("Target.attachToTarget", { targetId: target.targetId, flatten: true })).sessionId;
          this.frames.set(target.targetId, session);
        }
        type Evaluated = { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text: string } };
        const ready = await this.browser.send<Evaluated>("Runtime.evaluate", { expression: "document.readyState === 'complete'", returnByValue: true }, session).catch(() => null);
        if (ready?.result.value === true) {
          const r = await this.browser.send<Evaluated>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
          if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
          return r.result.value as T;
        }
      }
      if (Date.now() > end) throw new Error(`no loaded frame at ${url} in the page after ${WAIT_MS} ms`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * Resizes the viewport and returns once the page has handled it: CSS follows the new size at once, but the
   * page's `resize` listeners run only at the next frame's rendering update, before its animation frame callbacks.
   */
  async resize(width: number, height: number): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await this.waitFor(`innerWidth === ${width} && innerHeight === ${height}`);
    await this.eval(`new Promise((r) => (document.hidden ? setTimeout(r, 100) : requestAnimationFrame(() => r(true))))`);
  }

  async goto(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'");
  }

  /** The value of an expression run in the page (awaited when it is a promise). */
  async eval<T>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text: string } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }

  /**
   * Runs an action after which the page loads a new document by itself (a reload of its own), and
   * returns once that document has loaded: an evaluation sent while it navigates fails with "Inspected
   * target navigated or closed", so a page about to reload cannot be polled for it.
   */
  async reloadedBy(action: () => Promise<unknown>, ms = WAIT_MS): Promise<void> {
    let loaded = () => {};
    const load = new Promise<void>((resolve) => (loaded = resolve));
    this.loads.add(loaded);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await action();
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`the page loaded no new document in ${ms} ms`)), ms)));
      await Promise.race([load, late]);
    } finally {
      clearTimeout(timer);
      this.loads.delete(loaded);
    }
  }

  /**
   * Waits until an expression is truthy in the page, for `ms` at most once `busy` (the page saying it is at
   * work, as its "Attaching…") stops holding: a slow device takes longer to finish what it shows it is doing.
   * A page still busy after 20 × `ms` fails too, so the error names the wait, not a bare test timeout.
   */
  async waitFor(expression: string, ms = WAIT_MS, busy?: string): Promise<void> {
    const start = Date.now();
    const cap = start + 20 * ms;
    let end = start + ms;
    for (;;) {
      const [done, working] = await this.eval<[boolean, boolean]>(`[!!(${expression}), ${busy ? `!!(${busy})` : "false"}]`);
      if (done) return;
      if (working) end = Math.min(Date.now() + ms, cap);
      if (Date.now() > end) throw new Error(`timed out after ${Date.now() - start} ms waiting for ${expression}${busy ? `, ${busy} ${working ? "still" : "no longer"} holding` : ""}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * A real mouse click on the element's centre (the first match containing `text`, when given): it gives the page a user activation, as a person would.
   * `count` clicks in a row make a double click, as a mouse sends one.
   */
  async click(selector: string, text = "", count = 1): Promise<number> {
    const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().height && el.textContent.includes(${JSON.stringify(text)}))`;
    await this.waitFor(find);
    // As a person would, it waits for a moving element (a panel sliding in) to come to rest. A
    // transition can hold its first frames before it starts moving, so its own end is waited for too.
    // So is the end of a change of height around the element (a card closing up): it shortens the page, and the browser
    // then pulls back the scroll made below to reach the element, which slides from under the mouse before it presses.
    const still = `(async () => {
      const el = ${find};
      const moving = () => document.getAnimations().some((a) => a.playState !== "finished" && a.effect?.target instanceof Element && a.effect.target.contains(el) && a.effect.getKeyframes().some((k) => "transform" in k || "translate" in k || "height" in k));
      const at = () => JSON.stringify(el?.getBoundingClientRect());
      const before = at();
      // A tab behind another is hidden and gets no animation frames: a timer stands in there only. In a shown tab a
      // loaded machine can hold a frame past any timer (a redraw's scroll due in it would move el after): one late only retries.
      const frame = () => new Promise((r) => {
        if (document.hidden) return setTimeout(() => r(true), 100);
        const end = (framed) => (cancelAnimationFrame(id), clearTimeout(late), document.removeEventListener("visibilitychange", hidden), r(framed));
        const hidden = () => end(true);
        const id = requestAnimationFrame(() => end(true));
        const late = setTimeout(() => end(false), 1000);
        document.addEventListener("visibilitychange", hidden);
      });
      for (let i = 0; i < 2; i++) if (!(await frame())) return "got no animation frame within 1 s";
      return before === at() && !moving() ? "" : "kept moving";
    })()`;
    const end = Date.now() + WAIT_MS;
    for (let why = await this.eval<string>(still); why; why = await this.eval<string>(still)) if (Date.now() > end) throw new Error(`${selector} "${text}" ${why}, still after ${WAIT_MS} ms`);
    const [x, y] = await this.eval<[number, number]>(`(() => {
      const el = ${find};
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    })()`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return this.clickAt(x, y, count);
  }

  /**
   * `count` clicks in a row at a point, the first numbered `first` (3: one more after a double click), stamped
   * as `presses` stamps them from `at` on (ms since the epoch). Returns when the last one happened, for a click that follows it.
   */
  async clickAt(x: number, y: number, count = 1, { at = Date.now(), first = 1 } = {}): Promise<number> {
    return this.presses(count, at, async (i, down, up) => {
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: first + i, timestamp: down });
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: first + i, timestamp: up });
    });
  }

  /** A finger's tap on the element's centre (the first match containing `text`), on a page with touch emulated; `count` taps make a double tap. */
  async tap(selector: string, text = "", count = 1): Promise<void> {
    const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().height && el.textContent.includes(${JSON.stringify(text)}))`;
    await this.waitFor(find);
    const [x, y] = await this.centre(find);
    await this.tapAt(x, y, count);
  }

  /** `count` taps in a row at a point, stamped as `presses` stamps them, so a double tap stays one under load. */
  async tapAt(x: number, y: number, count = 1): Promise<void> {
    await this.presses(count, Date.now(), async (_i, down, up) => {
      await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }], timestamp: down });
      await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: up });
    });
  }

  /**
   * `count` presses in a row, each stamped with when it happens from `at` on (ms since the epoch), CLICK_GAP_MS
   * apart, as a person's double click or tap: a loaded machine delays when they reach the page, never the time
   * the page reads on them. `press` sends the i-th, down and up in CDP's seconds. Returns when the last one ended, in ms.
   */
  private async presses(count: number, at: number, press: (i: number, down: number, up: number) => Promise<void>): Promise<number> {
    let last = at;
    for (let i = 0; i < count; i++) {
      const down = at + i * CLICK_GAP_MS;
      last = down + PRESS_MS;
      await press(i, down / 1000, last / 1000);
    }
    return last;
  }

  /**
   * A mouse drag: pressed at `from`, a first step that lifts what it holds, then moved in a few steps to
   * where `to` says once lifted (the page may make room as it lifts), and released there, unless `hold`.
   * `lifted`, a page expression true once the page took the drag up. Returns where it ended.
   */
  async drag(from: [number, number], to: () => Promise<[number, number]>, { lifted, hold = false }: { lifted: string; hold?: boolean }): Promise<[number, number]> {
    const [x, y] = from;
    const move = (px: number, py: number) => this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, button: "left", buttons: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await move(x + 8, y + 8);
    await this.waitFor(lifted);
    const end = await to();
    for (let i = 1; i <= 4; i++) await move(x + ((end[0] - x) * i) / 4, y + ((end[1] - y) * i) / 4);
    if (!hold) await this.release(end);
    return end;
  }

  /** Releases the mouse's button at a point, as the end of a drag. */
  async release([x, y]: [number, number]): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }

  /** The centre, in the viewport's pixels, of the element a page expression gives. */
  async centre(element: string): Promise<[number, number]> {
    return this.eval<[number, number]>(`(() => { const r = (${element}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  }

  /** The viewport as a PNG, at the device scale emulated. */
  async screenshot(): Promise<Buffer> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  }

  /** Types text into the focused element, as a keyboard would. */
  async type(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  /** A real key press. */
  async press(key: "Escape" | "Enter" | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Tab"): Promise<void> {
    const code = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Tab: 9 }[key];
    for (const type of ["rawKeyDown", "keyUp"]) await this.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
  }
}
