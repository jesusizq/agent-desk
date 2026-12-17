// The page tests' shared harness: a demo desk, its server and a headless Chrome per test file, and the helpers the files share.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { renderOptionsPage } from "../src/cli/review-options.ts";
import { procInfo } from "../src/core/proc.ts";
import { Store } from "../src/store/store.ts";
import { Browser, findChrome, type Page } from "./browser.ts";
import { writeBoards } from "./board-fixtures.ts";
import { projectId, scanProject } from "../src/project/scan.ts";
import { gitIn, landedRepo, PNG, runScript, serve, tempHome, waitingScript } from "./helpers.ts";

export const chrome = findChrome();
/** Nothing on the page moving any more, but for the marks of work in progress, which turn for as long as the work goes on. */
/**
 * The way to a session on the board by its name, as an expression for page.eval: its chip in the line of
 * projects not on the board (the demo has no boards), or in its project's header once that project is chosen.
 */
export const sessionChipOf = (text: string) => `[...document.querySelectorAll('.pv-ses')].find((c) => c.textContent.includes(${JSON.stringify(text)}))`;
export const STILL = "document.getAnimations().every((a) => a.effect?.getComputedTiming().iterations === Infinity)";
/**
 * Fails when `part` jumps between two frames. Every motion of a redraw runs style.css's --dur-3 (280 ms) on
 * its --ease-out, cubic-bezier(.2, .8, .2, 1), whose steepest slope is 4.06: in dt ms nothing moving with
 * it goes farther than 4.1 × travel × dt / 280, travel being all it moves over the frames (moved in one go,
 * it goes all of it at once); 2 px more for the scroll, kept in whole pixels. A part that leaves the page
 * over a gap between frames (over 50 ms, three at 60 Hz) may leave mid-way, the rest of its travel unseen:
 * its last step, which no frame after it shows as a jump (back, or staying put), is not weighed.
 */
export function smooth<K extends string>(frames: ({ t: number } & Record<K, number | null>)[], part: K, log: string) {
  const seen = frames.filter((f) => f[part] !== null) as ({ t: number } & Record<K, number>)[];
  assert.ok(seen.length >= 2, `the ${part} shows in at least two frames, to compare: ${log}`);
  const travel = Math.max(...seen.map((f) => f[part])) - Math.min(...seen.map((f) => f[part]));
  const lastAt = frames.findLastIndex((f) => f[part] !== null);
  const [last, after] = [frames[lastAt], frames[lastAt + 1]];
  const unseen = last !== undefined && after !== undefined && after.t - last.t > 50;
  seen.forEach((f, i) => {
    const prev = seen[i - 1];
    if (!prev || (unseen && i === seen.length - 1)) return;
    const step = Math.abs(f[part] - prev[part]);
    assert.ok(step <= (4.1 * travel * (f.t - prev.t)) / 280 + 2, `the ${part} moves ${step.toFixed(1)} px in ${(f.t - prev.t).toFixed(1)} ms, of ${travel.toFixed(1)} in all: ${log}`);
  });
}

/** A file of page tests: skipped without Chrome. */
export const SKIP = { skip: chrome ? false : "no Chrome found (set AGENT_DESK_CHROME)" } as const;
export let browser: Browser;
export let store: Store;
export let base: string;
let close: () => Promise<void>;
export const pages: Page[] = [];

/** Each file's own demo desk and browser, set up before its tests and closed after them; a test's pages close with it. */
export function setupPage(): void {
  before(async () => {
    const home = path.join(tempHome(), "store");
    execFileSync(process.execPath, [path.join(import.meta.dirname, "../scripts/demo.ts"), home]);
    store = new Store(home);
    ({ base, close } = await serve(store));
    browser = await Browser.launch(chrome ?? "");
  });
  // A test's pages close with it: left open, every one would chime at each new question, and past a
  // few dozen at once the browser has no audio stream left for them.
  afterEach(async () => {
    const done = pages.splice(0);
    await Promise.all(done.map((page) => page.close()));
    for (const page of done) assert.deepEqual(page.errors, [], "the page reports no errors");
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      await close?.();
    }
  });
}

/** The drafts the device keeps for the page (draft-store.js) by the key of their box, « aside» after it for one that lost it; that it keeps none, though it says which went; and that it keeps nothing of them at all. */
export const KEPT_DRAFTS = "Object.fromEntries(Object.entries(localStorage).flatMap(([k, v]) => (k.startsWith('agent-desk:drafts:') ? Object.values(JSON.parse(v).texts).map((d) => [k.slice('agent-desk:drafts:'.length) + (d.aside ? ' aside' : ''), d]) : [])))";
export const NO_DRAFT_KEPT = `(localStorage.getItem('agent-desk:drafts') === null && !Object.keys(${KEPT_DRAFTS}).length)`;
export const DRAFTS_FORGOTTEN = "!Object.keys(localStorage).some((k) => k.startsWith('agent-desk:drafts'))";
/**
 * The message `text` sent from the open conversation, delivered: the desk answered its send (or the conversation holds it).
 * Its box empties and it shows as on its way before the desk has it.
 */
export const delivered = (text: string) => `[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes(${JSON.stringify(text)}) && m.querySelector('.delivered'))`;
/** The desk's first data drawn: the board, no longer the placeholder. */
export const DRAWN = "document.querySelector('.pv-page:not([aria-busy])')";

/** Opens the ⋯ of the session window open, which holds its card's Archive and Delete and End session, by a click or a tap. */
export async function openWindowMenu(page: Page, touch = false): Promise<void> {
  await (touch ? page.tap("#session .win-acts .more") : page.click("#session .win-acts .more"));
  await page.waitFor("document.querySelector('#session .win-acts .menu[data-drawn]')");
}

/** The desk loaded at a window size, its data drawn. */
export async function open(width = 1400, height = 900, of: { tabOf?: Page | undefined } = {}): Promise<Page> {
  const page = await browser.newPage(width, height, of);
  pages.push(page);
  await page.goto(base + "/");
  await page.waitFor(DRAWN);
  return page;
}
/**
 * As iOS: the layout keeps its height with the keyboard open, while the visual viewport and
 * innerHeight, which follows it there, shrink. The page gets `setKeyboard(px)`.
 */
export const coveringKeyboard = (height: number) => `(() => {
  const vv = new EventTarget();
  window.covered = 0;
  Object.defineProperties(vv, { height: { get: () => ${height} - covered }, width: { get: () => document.documentElement.clientWidth }, offsetTop: { value: 0 }, scale: { value: 1 } });
  Object.defineProperty(window, "visualViewport", { value: vv });
  Object.defineProperty(window, "innerHeight", { get: () => vv.height, configurable: true });
  window.setKeyboard = (px) => { covered = px; vv.dispatchEvent(new Event("resize")); };
})()`;
/** A dialog open and done moving in (on a phone it slides in from the side). */
export const arrived = (id: string) => `document.getElementById('${id}').open && !document.getElementById('${id}').getAnimations().length`;
export const openDialogs = (page: Page) => page.eval<string[]>("[...document.querySelectorAll('dialog[open]')].map((d) => d.id)");
/** The state fetched now: as at the stream's next change or its slow poll, which a stubbed fetch would wait for. */
export const fetchNow = (page: Page) => page.eval("dispatchEvent(new Event('online'))");

/**
 * The desk at an address that is not this machine's, as a phone reaches it: forwarded under the Host
 * and Origin the desk accepts, with a review's frame ancestor named as the address reached, as the desk
 * names its tailnet host. Its pages close before it does: cut under an open page, the event stream reads
 * as a load error.
 */
export async function elsewhere(): Promise<{ url: string; close: () => Promise<void> }> {
  const target = new URL(base);
  let url = "";
  const proxy = http.createServer((req, res) => {
    const headers = { ...req.headers, host: target.host, ...(req.headers.origin ? { origin: target.origin } : {}) };
    const out = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (up) => {
      const csp = up.headers["content-security-policy"];
      res.writeHead(up.statusCode ?? 502, { ...up.headers, ...(typeof csp === "string" ? { "content-security-policy": csp.replace(`frame-ancestors ${target.origin}`, `frame-ancestors ${new URL(url).origin}`) } : {}) });
      up.pipe(res);
    });
    out.on("error", (error) => res.writeHead(502).end(error.message));
    req.pipe(out);
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  url = `http://desk.localhost:${(proxy.address() as AddressInfo).port}/`;
  return {
    url,
    close: async () => {
      proxy.closeAllConnections();
      await new Promise((r) => proxy.close(r));
    },
  };
}

/** A result opened by its link, which leaves it unseen for the other tests. */
export async function openResultOf(page: Page, title: string, from = store): Promise<void> {
  const r = from.listResults().find((x) => x.title === title);
  assert.ok(r, `the demo has a result "${title}"`);
  await page.eval(`location.hash = "#r=${r.id}"`);
  // A before and after shows once both its pictures are decoded.
  await page.waitFor(`${arrived("result")} && (document.querySelector('#result .compare')?.checkVisibility({ visibilityProperty: true }) ?? true)`);
}
/** A phone with a touch screen. */
export async function openPhone(): Promise<Page> {
  const page = await open(390, 844);
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  return page;
}
export const touch = (page: Page, type: string, points: [number, number][]) =>
  page.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });

/**
 * A page on a demo desk of its own, for a test that changes what every other test reads (results
 * marked seen), needs a machine of its own, or must not see what earlier tests left on the shared
 * desk; the page closes before its desk. A phone is 390 × 844 with a touch screen, else a 1400 × 900 window.
 */
export async function ownDesk(test: (page: Page, own: Store) => Promise<void>, prepare: (own: Store) => void = () => {}, { machine, phone = false, speech, start, clock }: { machine?: Parameters<typeof serve>[3]; phone?: boolean; speech?: Parameters<typeof serve>[4]; start?: Parameters<typeof serve>[5]; clock?: Parameters<typeof serve>[6] } = {}): Promise<void> {
  const home = path.join(tempHome(), "store");
  execFileSync(process.execPath, [path.join(import.meta.dirname, "../scripts/demo.ts"), home]);
  const own = new Store(home);
  prepare(own);
  const desk = await serve(own, undefined, undefined, machine, speech, start, clock);
  const page = phone ? await browser.newPage(390, 844) : await browser.newPage(1400, 900);
  try {
    if (phone) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.goto(desk.base + "/");
    await page.waitFor(DRAWN);
    await test(page, own);
  } finally {
    await page.close();
    await desk.close();
  }
  assert.deepEqual(page.errors, [], "the page reports no errors");
}
/** The filter's button on a phone, and the list it opens (header.js projectsMenu). */
export const FILTER = "#projects > .pop > button";
export const FILTER_LIST = "document.querySelector('#projects .menu')";
/** The filter's list opened on a phone, as a finger does. */
export async function openFilter(page: Page): Promise<void> {
  await page.tap(FILTER);
  await page.waitFor(`${FILTER_LIST} && ${STILL}`);
}
/** Projects chosen (or left) in the filter's list on a phone, then the list closed by a tap on the logo: one on its button leaves that hovered. */
export async function chooseOnPhone(page: Page, ...names: string[]): Promise<void> {
  await openFilter(page);
  for (const name of names) await page.tap(`#projects .menu button[data-key="${name}"]`);
  await page.tap(".top .logo");
  await page.waitFor(`!${FILTER_LIST} && ${STILL}`);
}
export const ownPhone = (test: (page: Page, own: Store) => Promise<void>, prepare?: (own: Store) => void, machine?: Parameters<typeof serve>[3]) => ownDesk(test, prepare, { machine, phone: true });
/** Whether a finger lands on the element at its centre, or at the height `y` gives from its box `r`: in the viewport, and nothing else on top. */
export const underFinger = (el: string, y = "r.y + r.height / 2") =>
  `(() => { const el = ${el}; const r = el.getBoundingClientRect(); const x = r.x + r.width / 2, y = ${y}; const top = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null; return !!top && el.contains(top); })()`;
/**
 * What the screen draws off the identity's scale (style.css :root, at the default text size), as lines naming it: a word
 * (text, a field's, a pseudo-element's, in open shadow roots too) not in 12, 14, 16 or 20 px or not weighing 400 or
 * 600, and a chip not drawn as the one label: a chip that opens something is a label that opens, not a fourth button.
 */
export const OFF_SCALE = `(() => {
  const off = new Set();
  const name = (e) => e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join('');
  const check = (e, pseudo, text) => {
    const s = getComputedStyle(e, pseudo);
    if (!['12px', '14px', '16px', '20px'].includes(s.fontSize) || !['400', '600'].includes(s.fontWeight)) off.add(name(e) + (pseudo ?? '') + ' ' + s.fontSize + ' ' + s.fontWeight + ' "' + text.trim().slice(0, 30) + '"');
  };
  const seen = (e) => e.checkVisibility({ visibilityProperty: true });
  const sweep = (root) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent.trim() && n.parentElement && !n.parentElement.closest('style, script') && seen(n.parentElement)) check(n.parentElement, null, n.textContent);
    for (const e of root.querySelectorAll('*')) {
      if (e.shadowRoot) sweep(e.shadowRoot);
      if (!seen(e)) continue;
      for (const pseudo of ['::before', '::after']) { const c = getComputedStyle(e, pseudo).content; if (/^"[^"]|^attr\\(/.test(c)) check(e, pseudo, c); }
      if (e.matches('input:not([type=checkbox], [type=radio], [type=range], [type=hidden]), textarea, select')) check(e, null, e.value || e.placeholder || '');
      if (e.matches('.chip')) { const s = getComputedStyle(e); if (s.fontSize !== '12px' || s.fontWeight !== '400' || s.borderTopLeftRadius !== '999px') off.add('a chip not drawn as the label: ' + name(e) + ' "' + e.textContent.trim().slice(0, 30) + '"'); }
    }
  };
  sweep(document.body);
  return [...off];
})()`;
/**
 * The quiet buttons (.linkish) a finger misses: a word under 44 px high (its padding, laid over the lines around it,
 * is what a finger takes), or an icon alone under 44 × 44 or not taken 21 px from its centre up, right, down and left
 * (a round one too). Each is brought into sight to be measured, and every box it scrolled is put back; one whose
 * centre is under something else (a window, a detail over the board) is not on the screen to be tapped, and is left out.
 */
export const QUIET_OUT_OF_REACH = `(() =>
  [...document.querySelectorAll(':is(button, a).linkish')].filter((b) => b.checkVisibility()).flatMap((b) => {
    const boxes = [];
    for (let e = b.parentElement; e; e = e.parentElement) boxes.push([e, e.scrollLeft, e.scrollTop]);
    b.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = b.getBoundingClientRect();
    const [cx, cy] = [r.x + r.width / 2, r.y + r.height / 2];
    const icon = !b.textContent.trim();
    const shown = b.contains(document.elementFromPoint(cx, cy));
    const missed = icon ? [[0, -21], [21, 0], [0, 21], [-21, 0]].filter(([dx, dy]) => !b.contains(document.elementFromPoint(cx + dx, cy + dy))) : [];
    for (const [e, left, top] of boxes) e.scrollTo({ left, top, behavior: 'instant' });
    const short = r.height < 43.5 || (icon && r.width < 43.5);
    return shown && (short || missed.length) ? [b.tagName.toLowerCase() + [...b.classList].map((c) => '.' + c).join('') + ' "' + b.textContent.trim().slice(0, 20) + '" ' + r.width.toFixed(1) + ' × ' + r.height.toFixed(1) + (missed.length ? ', missed at ' + JSON.stringify(missed) : '')] : [];
  }))()`;
/** A machine past its cores' load and short of memory: two warnings, its files the test may change. */
export function sickMachine(): { proc: string; sys: string; cores: number } {
  const sick = tempHome();
  fs.writeFileSync(path.join(sick, "loadavg"), "21.37 9.00 4.00 9/900 1234\n");
  fs.writeFileSync(path.join(sick, "meminfo"), "MemTotal:       32000000 kB\nMemAvailable:    1953125 kB\n");
  return { proc: sick, sys: sick, cores: 12 };
}
export const LONG_PROJECT = "/home/demo/Projects/a-checkout-project-with-a-long-name";
/** A project with a long name whose merged worktrees hold 8 GB (a warning), or none any more. */
export function worktrees(own: Store, merged = true): void {
  const dir = LONG_PROJECT;
  const worktree = (n: number) => ({ path: `${dir}/.claude/worktrees/w${n}`, branch: `agent/w${n}`, head: `abc123${n}`, main: false, merged: true, bytes: 4e9 });
  const main = { path: dir, branch: "main", head: "abc1234", main: true, bytes: 1e9 };
  const total = merged ? 9e9 : 1e9;
  own.putProjectScan({ id: projectId(dir), name: path.basename(dir), dir, worktrees: merged ? [main, worktree(1), worktree(2)] : [main], totalBytes: total, dayStart: { day: "2026-10-28", bytes: total }, measuredAt: new Date().toISOString(), problems: [] });
}
/** Plan windows: the 5 h one runs out before it resets (a warning); the 7 d one gets to about 90% by its reset, which only informs. */
export function planWindows(own: Store): void {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const hour = 3600_000;
  own.recordPlan([{ label: "5 h", percent: 50, resetsAt: at(3 * hour) }], at(-40 * 60_000));
  own.recordPlan([{ label: "5 h", percent: 70, resetsAt: at(3 * hour) }], at(-60_000));
  own.recordPlan([{ label: "7 d", percent: 10, resetsAt: at(120 * hour) }], at(-72 * hour));
  own.recordPlan([{ label: "7 d", percent: 40, resetsAt: at(120 * hour) }], at(-60_000));
}
/** The page's state with web-shop's disk short of space, which the test machine's own disk may not be; fetched in full, never as not modified. */
export const LOW_DISK = `(() => { const real = window.fetch.bind(window); window.fetch = async (url, init) => {
  if (String(url) !== "/api/state") return real(url, init);
  const body = await (await real(url, { ...init, headers: {} })).json();
  body.disk = [{ dir: "/home/demo/Projects/web-shop", projects: ["web-shop"], freeBytes: 12e9, totalBytes: 500e9 }];
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}; })()`;

/**
 * The page's errors sent to the desk's log (POST /api/errors) whose text holds `text`, kept in the page's
 * `window.logged` instead of sent: each one's first line, as many times as the page counted it.
 */
export const loggedErrors = (text: string) => `(() => { window.logged = []; const real = window.fetch; window.fetch = (url, init) => {
  if (new URL(String(url), location.href).pathname !== "/api/errors") return real(url, init);
  for (const e of JSON.parse(init.body).entries) if (e.message.includes(${JSON.stringify(text)})) for (let i = 0; i < e.count; i++) logged.push(e.message.split("\\n")[0]);
  return Promise.resolve(new Response("{}"));
}; })()`;
/**
 * The page's errors holding `text` that reached the test, once `count` of them did (or 5 s passed), taken out
 * of those the test's end checks: an uncaught one reaches it only when the browser sends it.
 */
export async function takeErrors(page: Page, text: string, count: number): Promise<string[]> {
  const holding = () => page.errors.filter((e) => e.includes(text));
  for (const end = Date.now() + 5000; holding().length < count && Date.now() < end; ) await page.eval("new Promise((r) => setTimeout(r, 50))");
  const taken = holding();
  page.errors.splice(0, page.errors.length, ...page.errors.filter((e) => !e.includes(text)));
  return taken;
}

/** The window open on its conversation, drawn and at its end: where it opens, and on a phone one of its two tabs. */
export async function toConversation(page: Page): Promise<void> {
  await page.eval(`document.querySelector("#session .ptab[data-tab='conversation'][aria-selected='false']")?.click()`);
  await page.waitFor("document.querySelector('#session .win-conv:not([hidden]) .session-body')");
  // It goes to the conversation's end in the frame after it is drawn: a tap before it lands on the old scroll.
  await page.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
}
/** The window open on its card's part: beside the conversation on a computer, its tab on a phone. */
export async function toCard(page: Page): Promise<void> {
  await page.eval(`document.querySelector("#session .ptab[data-tab='card']")?.click()`);
  await page.waitFor("document.querySelector('#session .win-card:not([hidden])')");
}

/** The window open on its session's agents: all of them on a time axis, with their flow and branches. */
export async function allAgents(page: Page): Promise<void> {
  await toCard(page);
  await page.click("#session [data-key='agents'] > .linkish", "on a time axis");
  await page.waitFor("document.querySelector('#session [data-key=\"agents\"] > .linkish[aria-expanded=\"true\"]')");
}

/** A phone held by a finger, the window open on the checkout session's latest message: on `page`, else on a new one of the shared desk. */
export async function touchPanel(page?: Page): Promise<Page> {
  page ??= await open(390, 640);
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
  await page.click(".pv-ses", "checkout redesign");
  await page.waitFor(arrived("session"));
  await toConversation(page);
  await page.waitFor(`document.querySelector('#session .session-body').scrollTop > 0 && ${STILL}`);
  return page;
}

/** In the page: puts on the board the open question of `session` (its name) that asks `text`, once the page has it, with nothing over it, as its notification does. */
export const showOnBoard = (session: string, text: string) => `(async (session, text) => {
  const [{ showQuestion }, state] = await Promise.all([import("/layout.js"), import("/state.js")]);
  const asked = () => state.data.questions.find((x) => x.status === "open" && x.text.includes(text) && state.sessionName(state.S(x.sessionId)).includes(session));
  for (let i = 0; !asked(); i++) {
    if (i === 100) throw new Error("no open question of " + session + " asks " + text);
    await new Promise((r) => setTimeout(r, 50));
  }
  showQuestion(asked().sessionId, state.itemKey(asked()));
})(${JSON.stringify(session)}, ${JSON.stringify(text)})`;
/** A question chosen to answer on the board: whole in its session's card, the only one open, at rest. */
export async function pickQuestion(page: Page, session: string, text: string): Promise<void> {
  await page.eval(showOnBoard(session, text));
  await page.waitFor(`document.querySelectorAll('.next').length === 1 && document.querySelector('.next').textContent.includes(${JSON.stringify(text)}) && !document.querySelector('.next').getAnimations({ subtree: true }).length`);
}

/** Opens the window on a board card as a click on its title does. */
export async function openCard(page: Page, title: string): Promise<void> {
  await page.eval(`document.querySelector(${JSON.stringify(`.pv-board .pv-card[data-title=${JSON.stringify(title)}] .pv-t > span`)}).click()`);
  await page.waitFor(`${arrived("session")} && document.querySelector('#session h3')?.textContent.startsWith(${JSON.stringify(title)})`);
}

/** Folds or unfolds a project on the board, as a click on its line in Waiting on you does, whatever it was drawn as. */
export async function setFolded(page: Page, project: string, fold: boolean): Promise<void> {
  const group = JSON.stringify(`.pv-waiting .pv-g[data-key='n-${project}']`);
  const done = `document.querySelector(${group})?.matches('.folded') === ${fold}`;
  if (await page.eval<boolean>(done)) return;
  await page.eval(`document.querySelector(${group}).querySelector(${JSON.stringify(fold ? ".pv-gl" : ".pv-fold")}).click()`);
  await page.waitFor(done);
}

/** Waits for what the desk stores, in steps of 50 ms. */
export async function until(is: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 5000; !is(); ) {
    assert.ok(Date.now() < end, `${what}, within 5 s`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Runs `test` with the desk reading these project boards, as it reads them at each request; `change` writes one of them
 * anew, or, given null, leaves it unreadable.
 */
export async function withBoards(boards: Record<string, string>, test: (change: (project: string, text: string | null) => void) => Promise<void>): Promise<void> {
  const saved = process.env.AGENT_DESK_BOARDS;
  const root = path.join(tempHome(), "boards");
  writeBoards(root, boards);
  process.env.AGENT_DESK_BOARDS = root;
  try {
    await test((project, text) => {
      const file = path.join(root, project, "board.md");
      fs.chmodSync(file, text === null ? 0o000 : 0o600);
      if (text !== null) fs.writeFileSync(file, text);
    });
  } finally {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  }
}

/**
 * Records every post to a board, and answers the next ones from `window.stubs` (status and body) while
 * it holds some: what the desk answers when a board changed, is busy or a session was not told. A stub
 * `{ hold: true }` lets the desk answer, delivered when the test calls the release it puts in `window.held`.
 * While `window.holdState`, each read of the state is answered in full (no ETag sent) at once, as the desk
 * was then, and delivered when the test calls its release in `window.heldStates`. `window.skew` moves the page's clock;
 * `window.pinned` stops it at that time of the real clock (`window.realNow`).
 */
export const RECORD = `window.moves = []; window.stubs = []; window.held = []; window.holdState = false; window.heldStates = []; window.stateAsked = 0; window.stateAnswered = 0; window.skew = 0; window.pinned = undefined;
  { const now = Date.now; window.realNow = now; Date.now = () => (window.pinned ?? now()) + window.skew; }
  { const real = window.fetch;
    const later = (answer, releases) => new Promise((resolve) => releases.push(() => resolve(answer)));
    window.fetch = (url, init) => {
    const route = String(url);
    if (init?.method === "POST" && route.startsWith("/api/boards/")) {
      moves.push({ route, body: JSON.parse(init.body) });
      const stub = stubs.shift();
      if (stub?.hold) return later(real(url, init), held);
      if (stub) return Promise.resolve(new Response(JSON.stringify(stub.body), { status: stub.status, headers: { "Content-Type": "application/json" } }));
    }
    if (route === "/api/state") {
      stateAsked++;
      if (holdState) {
        const answer = real(url, { ...init, headers: {} });
        answer.then(() => stateAnswered++);
        return later(answer, heldStates);
      }
    }
    return real(url, init);
  }; }`;
