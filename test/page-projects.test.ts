// The page in a real headless Chrome, over the demo store and the boards of the Projects mock: the board,
// the page's one screen, and its project filter.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { Store } from "../src/store/store.ts";
import { procInfo } from "../src/core/proc.ts";
import type { Review } from "../src/core/protocol.ts";
import { shownOf, tempHome } from "./helpers.ts";
import { DOCS_BOARD, INFRA_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, base, browser, DRAWN, fetchNow, FILTER, FILTER_LIST, open, openCard, openFilter, openPhone, ownDesk, pages, setFolded, setupPage, sickMachine, SKIP, store } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const KEY = "agent-desk:projects";
/** The texts of what a selector finds, as an expression for page.eval. */
const texts = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
/** The projects named in a column, in their order. */
const projectsIn = (column: string) => `[...document.querySelectorAll('.pv-${column} .pv-g')].map((g) => g.dataset.key.slice(2))`;
/** The cards of a part of Waiting on you ("n-": what needs the developer now; "g-": the board's Waiting cards), by title or, a dotted one, by key. */
const cardsIn = (part: string) => `[...document.querySelectorAll('.pv-waiting .pv-g[data-key^="${part}"] > .pv-card')].map((c) => c.dataset.title ?? c.dataset.key)`;
/** The page's text outside its windows (dialogs) the bell's menu and a card's detail: the board, the header and the status line. */
const outsideWindows = `(() => { const page = document.body.cloneNode(true); page.querySelectorAll("dialog, #alerts-menu").forEach((e) => e.remove()); return page.textContent; })()`;
/** The projects chosen in the filter, as its chips say. */
const chosen = `[...document.querySelectorAll('#projects button[aria-pressed="true"]')].map((b) => b.dataset.key)`;

/**
 * A desk page hidden behind another window, the only time it raises notifications, each kept in
 * `window.notes` (its title as `t`); its 30 s tick runs every 200 ms, nothing chosen in the filter.
 */
async function noticing(): Promise<Page> {
  const page = await browser.newPage(1400, 900);
  pages.push(page);
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.removeItem("${KEY}");
      const tick = window.setInterval; window.setInterval = (f, ms, ...a) => tick(f, ms === 30000 ? 200 : ms, ...a);
      Object.defineProperty(document, "hidden", { get: () => true });
      window.notes = [];
      window.Notification = class { static permission = "granted"; constructor(t) { this.t = t; notes.push(this); } };`,
  });
  await page.goto(base + "/");
  await page.waitFor(DRAWN);
  return page;
}
/** What the window's title counts: everything that waits on the developer, in every project. */
const counted = "Number(/^\\((\\d+)\\) /.exec(document.title)?.[1] ?? 0)";
/** The way, in Waiting on you's head, to what waits in projects the filter does not show. */
const ELSEWHERE = "document.querySelector('.pv-waiting .pv-ch .elsewhere')";

/** Chooses (or leaves) a project in the filter, as a click on its chip does. */
async function toggle(page: Page, name: string): Promise<void> {
  const was = await page.eval<string[]>(chosen);
  await page.eval(`document.querySelector('#projects button[data-key="${name}"]').click()`);
  await page.waitFor(`${chosen}.includes(${JSON.stringify(name)}) === ${!was.includes(name)}`);
}

describe("page: the board", SKIP, () => {
  // The pages share one profile: what a test chose, a failed one included, must not reach the next.
  // Registered before setupPage's, which closes the test's pages, so it runs while one is still open.
  afterEach(async () => {
    const page = pages.at(-1);
    if (page) await page.eval(`localStorage.removeItem('${KEY}')`);
  });
  setupPage();
  let saved: string | undefined;
  let root = "";
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD });
    process.env.AGENT_DESK_BOARDS = root;
    // A project with a session and no board, and the web shop's main checkout with three commits not pushed.
    store.upsertSession({ id: "demo-pipe", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "nightly import retries", state: "working" });
    const scan = store.listProjectScans().find((p) => p.name === "web-shop");
    assert.ok(scan, "the demo has the web shop's checkouts");
    store.putProjectScan({ ...scan, worktrees: scan.worktrees.map((w) => (w.main ? { ...w, upstream: "origin/main", unpushed: 3 } : w)) });
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("draws one kanban of every project with nothing chosen: Waiting on you first, cards grouped by project, each task in brief", async () => {
    const page = await open();
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ch")), ["Waiting on you · 5", "In progress · 3", "To do · 8+Add", "Done · 5"], "board cards counted, a dotted card not; To do's head carries «+ Add»");
    // The same order in every column: who needs the developer most first, then who has cards in Waiting on you, then by name.
    assert.deepEqual(await page.eval<string[]>(projectsIn("doing")), ["web-shop", "docs-site"], "invoices-api's only card In progress shows in Waiting on you");
    // invoices-api first: its VAT question is the oldest open, and a question leads web-shop's older failure.
    for (const column of ["todo", "done"]) assert.deepEqual(await page.eval<string[]>(projectsIn(column)), ["invoices-api", "web-shop", "docs-site"], column);
    // Waiting on you: the cards whose sessions need the developer, a question before a review round, then under a line of their own the board's Waiting cards.
    assert.deepEqual(await page.eval<string[]>(cardsIn("n-")), ["Per-line VAT rounding", "Order summary beside the cart", "nc-demo-landing"]);
    assert.equal(await page.eval<string>("document.querySelector('.pv-waiting .pv-card').dataset.title"), await page.eval<string>("document.querySelector('.next').dataset.title"), "the oldest open question leads Waiting on you");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-sub")), ["Waiting · 3"]);
    assert.deepEqual(await page.eval<string[]>(cardsIn("g-")), ["Credit notes rounding", "Try the new checkout on staging", "New logo in the header"]);
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-waiting .pv-line.cut').length"), 3, "what each waits for, cut to two lines");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-done .pv-card")), ["Migration 0041: each line stores its VAT rate", "Upgrade to Node 22 (b71e3d0)", "Price formatting per locale", "Remove the old cart drawer (4f2a9c1)", "Move to the new static site builder"], "of Done, each project's latest 3, latest first: its list's end first");
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-ph').length"), 0, "no headers");
    // A session at work is shown in the card it holds by its agents, in one line, with every project in view; its name is not on the card.
    assert.equal(await page.eval<number>("document.querySelectorAll(\".pv-doing .pv-card[data-title='Stripe webhooks'] .st-t-tags\").length"), 0);
    assert.match(await page.eval<string>("document.querySelector(\".pv-doing .pv-card[data-title='Stripe webhooks'] .pv-agents .st-goals\").textContent"), /Partial refunds/);
    // A lock whose session is not running (one the desk does not know counts as ended): In progress it is drawn as left, not as
    // work under way: no ring, and that its session ended in place of who holds it; in Waiting, the usual case, it is not said.
    const guides = ".pv-doing .pv-card[data-title='Search over the guides']";
    assert.deepEqual(await page.eval<string[]>(texts(`${guides} .pv-left`)), ["Its session ended"]);
    assert.deepEqual(await page.eval(`[".st-m.left", ".st-m.doing", ".chip", ".pv-agents"].map((q) => document.querySelectorAll(${JSON.stringify(guides)} + " " + q).length)`), [1, 0, 0, 0]);
    assert.equal(await page.eval<number>("document.querySelectorAll(\".pv-doing .pv-card[data-title='Stripe webhooks'] .st-m.doing\").length"), 1, "work under way keeps its ring");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-card[data-title='Credit notes rounding'] .chip")), []);
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-card[data-title='Try the new checkout on staging'] .chip")), [], "an unlocked Waiting card names no one");
    // Each card carries what a later move needs: its project, its board column and its exact title.
    assert.deepEqual(await page.eval(`(() => { const c = document.querySelector('.pv-todo .pv-card[data-project="web-shop"]'); return [c.dataset.project, c.dataset.column, c.dataset.title]; })()`), ["web-shop", "Todo", "Coupon field"]);
    assert.equal(await page.eval<string>(`document.querySelector('.pv-waiting .pv-card[data-title="Order summary beside the cart"]').dataset.column`), "Doing", "a card risen keeps its board column");
    // Board text is text: the markup in a card's title is shown, never run, and no link leaves the desk.
    assert.ok((await page.eval<string[]>(texts(".pv-todo .pv-card .pv-tt"))).includes('<img src=x onerror="window.pwned=1"> & <b>bold</b>'));
    assert.deepEqual(await page.eval("[document.querySelectorAll('.pv-card[data-title*=onerror] :is(img, b, a)').length, window.pwned ?? null]"), [0, null]);
    // Its window too: the title and its file link shown as text.
    await page.eval("document.querySelector('.pv-card[data-title*=onerror] .pv-t > span').click()");
    await page.waitFor(arrived("session"));
    assert.equal(await page.eval<string>("document.querySelector('#session h3').textContent"), '<img src=x onerror="window.pwned=1"> & <b>bold</b>');
    assert.equal(await page.eval<string>("document.querySelector('#session .cw-note .chip.link').textContent"), "<script>alert(1)</script>.md");
    assert.deepEqual(await page.eval("[document.querySelectorAll('#session :is(img, b, script)').length, window.pwned ?? null]"), [0, null]);
    await page.press("Escape");
    await page.waitFor("!document.getElementById('session').open");
    // Projects not on the board, in one line above: no board yet with its session, or why it cannot be read.
    const off = await page.eval<string[]>(texts(".pv-off-p"));
    assert.match(off[0] ?? "", /^data-pipeline\s*no board yet\s*nightly import retries\s*Working$/);
    assert.match(off[1] ?? "", /^infra\s*its board can't be read: board\.md line 3: unknown column "Blocked"/);
  });

  it("draws a card In progress whose session ended as left: since when, its agents that did not finish, and none of them at work", () =>
    ownDesk(async (page, own) => {
      const card = ".pv-doing .pv-card[data-title='Stripe webhooks']";
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-agents`)})`);
      const unfinished = own.listAgents("demo-pagos").filter((a) => a.state !== "done").length;
      assert.ok(unfinished > 0, "the demo's session has agents at work");
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date(Date.now() - 2 * 24 * 3_600_000).toISOString() }));
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-left`)})`);
      assert.deepEqual(await page.eval<string[]>(texts(`${card} .pv-left > *`)), ["Left 2 d ago", `${unfinished} ${unfinished === 1 ? "agent" : "agents"} unfinished`]);
      assert.deepEqual(await page.eval(`[".st-m.left", ".st-m.doing", ".pv-agents", ".st-t-tags", ".live"].map((q) => document.querySelectorAll(${JSON.stringify(card)} + " " + q).length)`), [1, 0, 0, 0, 0]);
      // Its window says the same in its head, and its conversation shows no work under way.
      await page.eval(`document.querySelector(${JSON.stringify(`${card} .pv-t > span`)}).click()`);
      await page.waitFor(arrived("session"));
      assert.ok((await page.eval<string[]>(texts("#session .win-fact"))).some((t) => t.startsWith("Left 2 d ago")));
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .working-now, #session .live').length"), 0);
    }));

  it("draws the agents a session left running when its process went on with another (/clear) under that live session, and back as unfinished once the process dies", () =>
    ownDesk(async (page, own) => {
      const card = ".pv-doing .pv-card[data-title='Stripe webhooks']";
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-agents`)})`);
      const open = own.listAgents("demo-pagos").filter((a) => a.state !== "done");
      assert.ok(open.length > 0, "the demo's session has agents at work");
      const alive = { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] };
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date(Date.now() - 2 * 24 * 3_600_000).toISOString(), process: alive }));
      own.upsertSession({ id: "pagos-cleared", provider: "Test", project: own.getSession("demo-pagos")?.project ?? { name: "web-shop", dir: "/" }, title: "after the clear", state: "waiting", process: alive });
      // The card its lock names is left, with nothing said unfinished: those agents work for the live session.
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-left`)})`);
      assert.deepEqual(await page.eval<string[]>(texts(`${card} .pv-left > *`)), ["Left 2 d ago"]);
      const agentsOf = (id: string) => page.eval<string[]>(`import("/agents.js").then((m) => m.sessionAgents(${JSON.stringify(id)}).filter((a) => a.state !== "done").map((a) => a.name).sort())`);
      assert.deepEqual([await agentsOf("pagos-cleared"), await agentsOf("demo-pagos")], [open.map((a) => a.name).sort(), []]);
      // Its window lists them, at work as recorded (not stopped with the ended session).
      await page.eval(`import("/window.js").then(({ openSession }) => openSession("pagos-cleared"))`);
      await page.waitFor(arrived("session"));
      const rows = "[...document.querySelectorAll('#session .win-card .arow[data-key^=agent-]')].map((r) => r.dataset.key.slice(r.dataset.key.indexOf('/') + 1)).sort()";
      await page.waitFor(`${rows}.length > 0`);
      assert.deepEqual(await page.eval<string[]>(rows), open.map((a) => a.name).sort());
      assert.ok((await page.eval<number>("document.querySelectorAll('#session .win-card .arow .dot.st-working').length")) > 0, "at work");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('session').open");
      // Its process dead: back on the ended session, unfinished, as with no later session.
      for (const id of ["demo-pagos", "pagos-cleared"]) own.updateSession(id, (s) => ({ ...s, process: { pid: 2 ** 31 - 1, start: "1", ancestors: [] } }));
      await page.waitFor(`document.querySelectorAll(${JSON.stringify(`${card} .pv-left > *`)}).length === 2`);
      assert.deepEqual(await page.eval<string[]>(texts(`${card} .pv-left > *`)), ["Left 2 d ago", `${open.length} ${open.length === 1 ? "agent" : "agents"} unfinished`]);
      assert.deepEqual(await agentsOf("pagos-cleared"), []);
    }));

  it("draws no work under way for a session whose process died mid-turn, on its card or in its window", () =>
    ownDesk(async (page, own) => {
      const card = ".pv-doing .pv-card[data-title='Stripe webhooks']";
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-agents`)})`);
      // Mid-turn by its record, and its process gone: no pid this high runs.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "working", process: { pid: 2 ** 31 - 1, ancestors: [] } }));
      await page.waitFor(`document.querySelector(${JSON.stringify(`${card} .pv-left`)})`);
      assert.deepEqual(await page.eval(`[".st-m.left", ".st-m.doing", ".pv-agents", ".live"].map((q) => document.querySelectorAll(${JSON.stringify(card)} + " " + q).length)`), [1, 0, 0, 0]);
      await page.eval(`document.querySelector(${JSON.stringify(`${card} .pv-t > span`)}).click()`);
      await page.waitFor(arrived("session"));
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .working-now, #session .live').length"), 0);
      // Its box to write to it: off as for a session that is not listening, never as one at work.
      assert.deepEqual(await page.eval("(b => [b.placeholder, b.readOnly])(document.querySelector('#session .chat-footer textarea'))"), ["Answer in its terminal", true]);
    }));

  it("keeps one multi-select filter on this device until All clears it", async () => {
    const page = await open();
    assert.deepEqual(await page.eval<string[]>(texts("#projects button")), ["All", "data-pipeline", "docs-site", "infra", "invoices-api", "web-shop"], "every project with a board or a session");
    await toggle(page, "invoices-api");
    await toggle(page, "data-pipeline");
    assert.deepEqual(await page.eval<string[]>(chosen), ["data-pipeline", "invoices-api"]);
    assert.deepEqual(await page.eval<string[]>(projectsIn("todo")), ["invoices-api"], "only the projects chosen");
    assert.deepEqual((await page.eval<string[]>(texts(".pv-ses b"))).sort(), ["VAT rounding", "nightly import retries"], "their sessions only");
    // Kept on this device: a reload shows the same choice.
    assert.deepEqual(JSON.parse(await page.eval<string>(`localStorage.getItem('${KEY}')`)), ["invoices-api", "data-pipeline"]);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    assert.deepEqual(await page.eval<string[]>(chosen), ["data-pipeline", "invoices-api"]);
    await toggle(page, "data-pipeline");
    assert.deepEqual(await page.eval<string[]>(chosen), ["invoices-api"], "each project toggles on its own");
    await page.click("#projects button", "All");
    await page.waitFor(`${chosen}.join() === ''`);
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null, "All clears the choice");
  });

  it("on a phone, keeps the filter behind one button that says what the board shows, its list open while projects are chosen and through a redraw", async () => {
    const page = await openPhone();
    const colours = (of: string) => `[...document.querySelectorAll('#projects ${of}')].filter((b) => b.dataset.key).map((b) => [b.textContent, getComputedStyle(b.querySelector('.tag')).backgroundColor])`;
    await page.resize(1024, 768);
    await page.waitFor("document.querySelector('#projects.seg > button')");
    const tabs = await page.eval<string[][]>(colours("> button"));
    await page.resize(390, 844);
    await page.waitFor(`document.querySelector('${FILTER}')`);
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
    const button = `document.querySelector('${FILTER}')`;
    const says = () => page.eval<[string, string | null, string | null]>(`[${button}.textContent, ${button}.getAttribute('aria-label'), ${button}.getAttribute('aria-expanded')]`);
    assert.deepEqual(await says(), ["All projects", "All projects shown", "false"]);
    await openFilter(page);
    assert.equal((await says())[2], "true");
    const ROWS = `[...${FILTER_LIST}.querySelectorAll('.pick')]`;
    const rows = () => page.eval<[string, boolean, boolean, boolean][]>(`${ROWS}.map((r) => [r.textContent, !!r.querySelector('.tag'), r.getAttribute('aria-pressed') === 'true', r.querySelector('svg').checkVisibility({ visibilityProperty: true })])`);
    const listed = ["docs-site", "infra", "invoices-api", "web-shop"];
    /** Each row: its words, its colour, pressed, ticked. */
    const expected = (picked: string[]) => [["All projects", false, !picked.length, !picked.length], ...["data-pipeline", ...listed].map((n) => [n, true, picked.includes(n), picked.includes(n)])];
    assert.deepEqual(await rows(), expected([]), "every project with its colour, all of them shown");
    assert.deepEqual(await page.eval<string[][]>(colours(".pick")), tabs, "the colour the computer's tabs give it");
    assert.ok(await page.eval<boolean>(`${ROWS}.every((r) => r.getBoundingClientRect().height >= 44)`), "a finger's height each");
    await page.tap(`#projects .menu button[data-key="web-shop"]`);
    await page.waitFor(`${chosen}.join() === 'web-shop' && document.querySelectorAll('.pv-ph').length === 1`);
    assert.deepEqual(await says(), ["web-shop", "web-shop shown", "true"], "one chosen: its name, the list still open");
    assert.equal(await page.eval<boolean>(`!!${button}.querySelector('.tag')`), true, "with its colour");
    await page.tap(`#projects .menu button[data-key="docs-site"]`);
    await page.waitFor(`document.querySelectorAll('.pv-ph').length === 2`);
    assert.deepEqual(await says(), ["2 projects", "2 projects shown: docs-site, web-shop", "true"], "several: how many, named to a screen reader");
    assert.deepEqual(await rows(), expected(["docs-site", "web-shop"]));
    assert.deepEqual(JSON.parse(await page.eval<string>(`localStorage.getItem('${KEY}')`)), ["web-shop", "docs-site"], "kept as the tabs keep it");
    // A redraw, and new data, leave the list open with the focus where it was.
    await page.eval(`(window.list = ${FILTER_LIST}, list.querySelector('[data-key="infra"]').focus())`);
    await fetchNow(page);
    assert.equal(await page.eval<boolean>(`${FILTER_LIST} === window.list && document.activeElement.dataset.key === 'infra'`), true);
    // Escape closes it and gives the focus back, its own button and a tap elsewhere close it too, and the choice stays.
    await page.press("Escape");
    await page.waitFor(`!${FILTER_LIST}`);
    assert.equal(await page.eval<boolean>(`document.activeElement === ${button}`), true, "the focus back on its button");
    await openFilter(page);
    await page.tap(FILTER);
    await page.waitFor(`!${FILTER_LIST}`);
    await openFilter(page);
    await page.tapAt(195, 800);
    await page.waitFor(`!${FILTER_LIST}`);
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('dialog[open]')].map((d) => d.id)"), [], "the tap elsewhere opened nothing");
    assert.deepEqual(await says(), ["2 projects", "2 projects shown: docs-site, web-shop", "false"]);
    await openFilter(page);
    await page.tap(`#projects .menu button[data-key=""]`);
    await page.waitFor(`${button}.textContent === 'All projects' && !document.querySelector('.pv-ph')`);
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null, "All projects clears the choice");
  });

  it("on a phone, cuts the name of the project chosen, never the count of several, and leaves no list behind when the window grows to a computer's", async () => {
    const name = "reclamacion-trenes-y-vuelos-con-retraso-2026-12";
    store.upsertSession({ id: "demo-long", provider: "Test", project: { name, dir: `/home/demo/Projects/${name}` }, title: "claims", state: "working" });
    try {
      const page = await openPhone();
      await page.resize(360, 740);
      await openFilter(page);
      await page.tap(`#projects .menu button[data-key="${name}"]`);
      const word = `document.querySelector('${FILTER} .pname')`;
      await page.waitFor(`${word}.textContent === ${JSON.stringify(name)}`);
      const inside = `document.querySelector('header.top').scrollWidth <= innerWidth && document.querySelector('${FILTER}').getBoundingClientRect().right <= document.getElementById('new-session').getBoundingClientRect().left`;
      assert.deepEqual(await page.eval<boolean[]>(`[${word}.scrollWidth > ${word}.clientWidth, getComputedStyle(${word}).textOverflow === 'ellipsis', ${inside}]`), [true, true, true], "cut, the buttons in their place");
      await page.tap(`#projects .menu button[data-key="web-shop"]`);
      await page.waitFor(`${word}.textContent === '2 projects'`);
      assert.deepEqual(await page.eval<boolean[]>(`[${word}.scrollWidth <= ${word}.clientWidth, ${inside}]`), [true, true], "whole");
      await page.resize(1024, 768);
      await page.waitFor(`!${FILTER_LIST} && document.querySelectorAll('#projects > button[aria-pressed="true"]').length === 2`);
      await page.resize(390, 844);
      await page.waitFor(`document.querySelector('${FILTER}')?.textContent === '2 projects'`);
      assert.equal(await page.eval<boolean>(`!${FILTER_LIST}`), true, "closed, not open again by itself");
    } finally {
      store.updateSession("demo-long", (s) => ({ ...s, state: "ended" }));
    }
  });

  it("with projects chosen, heads each with its main checkout, folder and sessions, and shows every detail of its cards", async () => {
    const page = await open();
    await toggle(page, "web-shop");
    await toggle(page, "invoices-api");
    await page.waitFor("document.querySelectorAll('.pv-ph').length === 2");
    const shop = await page.eval<string[]>(texts(".pv-ph[data-key='ph-web-shop'] .pv-ph-2 > *"));
    assert.deepEqual(shop, ["main", "/home/demo/Projects/web-shop", "3 not pushed"]);
    assert.match(await page.eval<string>("document.querySelector('.pv-ph[data-key=\"ph-web-shop\"] .pv-ph-1').textContent"), /^web-shop\s*board updated (just now|\d+ min ago)\+Add$/);
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ph[data-key='ph-web-shop'] .pv-ses")), ["checkout redesignNeeds you", "payment webhooksWorking"]);
    assert.equal(await page.eval<boolean>("!document.querySelector('.pv-ph[data-key=\"ph-invoices-api\"] .pv-ph-2')"), true, "no scan of it: no branch nor folder, never a guessed one");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ph[data-key='ph-invoices-api'] .pv-ses")), ["VAT roundingNeeds you"]);
    assert.equal(await page.eval<boolean>("!document.querySelector('.pv-off')"), true, "the headers say what the line above said");
    // The agents of each session at work under the card it holds; none under a card of a session the desk does not know.
    const agentsOf = (title: string) => `[...document.querySelectorAll('.pv-doing .pv-card[data-title="${title}"] .pv-agents .st-goals')].map((e) => e.textContent)`;
    assert.match((await page.eval<string[]>(agentsOf("Stripe webhooks")))[0] ?? "", /Partial refunds/);
    assert.deepEqual(await page.eval<string[]>(agentsOf("Cart rebase on the new summary")), []);
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-waiting .pv-line.cut, .pv-board .pv-title.cut').length"), 0, "what each waits for and each title, whole");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-done .pv-g[data-key='g-web-shop'] .pv-card")), ["Price formatting per locale", "Remove the old cart drawer (4f2a9c1)"], "Done complete, latest first");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ch")), ["Waiting on you · 4", "In progress · 2", "To do · 5+Add", "Done · 4"]);
  });

  it("shows the context of the session a card holds once, in the window's head, never on its card", async () => {
    const page = await open();
    assert.doesNotMatch(await page.eval<string>(outsideWindows), /Context \d+%/);
    await openCard(page, "Per-line VAT rounding");
    assert.match(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), /Context 86%/);
    assert.equal(await page.eval<number>("document.querySelector('#session').textContent.split('Context 86%').length - 1"), 1, "once in the window");
    assert.doesNotMatch(await page.eval<string>(outsideWindows), /Context \d+%/, "nor on the board beside it");
  });

  it("folds a project in every column at once, what waits on the developer too, its Waiting on you line counting it, and unfolds it from a line", async () => {
    // invoices-api waits on the developer with a question and a review on its card, and a Waiting card; docs-site, without its Waiting card, with nothing.
    const docs = path.join(root, "docs-site", "board.md");
    fs.writeFileSync(docs, DOCS_BOARD.replace("## Waiting\n- New logo in the header\n  waits: the designer's SVG files\n\n", ""));
    const review = store.publishReview({ sessionId: "demo-iva", title: "Rounding examples", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
    try {
      const page = await open();
      await page.waitFor("!document.querySelector('.pv-waiting .pv-g[data-key=\"g-docs-site\"]') && document.querySelector('.pv-card[data-title=\"Per-line VAT rounding\"] .rv-sline')?.textContent.includes('Rounding examples')");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g.folded').length"), 0, "unfolded on a computer");
      await page.click(".pv-waiting .pv-g[data-key='n-invoices-api'] .pv-gl");
      await page.waitFor("document.querySelectorAll('.pv-g.folded').length === 4");
      assert.ok(await page.eval<boolean>("[...document.querySelectorAll('.pv-g.folded')].every((g) => g.dataset.key.slice(2) === 'invoices-api')"), "in every column, that project only");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-g[data-key$='-invoices-api'] .pv-fold-t")), ["Per-line VAT rounding", "Credit notes rounding", "One invoice series per year · PDF footer with the VAT breakdown", "Migration 0041: each line stores its VAT rate · Upgrade to Node 22 (b71e3d0)"], "one line in each: what it holds of the project");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"] .pv-card').length"), 0, "its question, review and Waiting card fold with the rest");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-g[data-key$='-invoices-api'] .pv-wait-n")), ["11 waiting on you"], "once, the cards that need the developer counted");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-g[data-key='n-invoices-api'] .pv-wait-n [aria-hidden]")), ["1"], "on its line in Waiting on you, as a number named for a screen reader");
      await page.click(".pv-doing .pv-g[data-key='g-docs-site'] .pv-gl");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key=\"g-docs-site\"].folded').length === 3");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key=\"g-docs-site\"] .pv-wait-n').length"), 0, "nothing waiting, nothing counted");
      await page.click(".pv-done .pv-g[data-key='g-invoices-api'] .pv-fold");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"].folded').length === 0");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-waiting .pv-g[data-key$=\"-invoices-api\"] > .pv-card')].map((c) => c.dataset.title)"), ["Per-line VAT rounding", "Credit notes rounding"], "unfolded, all of it again");
    } finally {
      store.closeReview(review.id);
      fs.writeFileSync(docs, DOCS_BOARD);
    }
  });

  it("folds each project on a phone but for its cards that need the developer, its columns one under another, Waiting on you first", async () => {
    // Two questions asked together by a session of a project with no board: a dotted card of its own.
    const group = (index: number) => ({ id: "pipe-together", index, size: 2 });
    const asked = [0, 1].map((i) => store.ask({ sessionId: "demo-pipe", kind: "question", group: group(i), text: `Together ${i}?`, options: ["Yes", "No"] }));
    try {
      const page = await openPhone();
      await page.waitFor("document.querySelector('.pv-waiting .pv-g[data-key=\"n-data-pipeline\"]')");
      const keys = (folded: boolean) => page.eval<string[]>(`[...document.querySelectorAll('.pv-g${folded ? ".folded" : ":not(.folded)"}')].map((g) => g.closest('.pv-col').dataset.column + ' ' + g.dataset.key)`);
      assert.deepEqual(await keys(false), ["Waiting n-invoices-api", "Waiting n-web-shop", "Waiting n-data-pipeline"], "what needs the developer now, seen without a tap, the oldest question's project first");
      assert.ok((await keys(true)).length > 0 && (await keys(true)).every((k) => !k.includes(" n-")), "the rest folded to a line");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-card')].map((c) => c.closest('.pv-g').dataset.key)"), ["n-invoices-api", "n-web-shop", "n-web-shop", "n-data-pipeline"], "invoices-api's card, web-shop's card and dotted card, data-pipeline's dotted card");
      assert.equal(await page.eval<boolean>("document.querySelector('.pv-waiting .pv-card').matches('.next.pv-open') && !!document.querySelector('.pv-waiting .next .answer')"), true, "the oldest question first, open to answer there");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-ch")), ["Waiting on you · 5", "In progress · 3", "To do · 8+Add", "Done · 5"], "the four columns in their order, Waiting on you first");
      const lefts = await page.eval<number[]>("[...document.querySelectorAll('.pv-col')].map((c) => Math.round(c.getBoundingClientRect().left))");
      assert.equal(new Set(lefts).size, 1, "the columns stacked");
      // A tap on a folded line unfolds its project in every column; a tap on its name folds it everywhere, what needs the developer too.
      await page.eval("document.querySelector(\".pv-todo .pv-g[data-key='g-web-shop'] .pv-fold\").scrollIntoView({ block: 'center' })");
      await page.tap(".pv-todo .pv-g[data-key='g-web-shop'] .pv-fold");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key$=\"-web-shop\"].folded').length === 0");
      assert.ok((await page.eval<string[]>(texts(".pv-todo .pv-g[data-key='g-web-shop'] .pv-card .pv-tt"))).includes("Saved cards"), "unfolded everywhere by one tap");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"].folded').length"), 3, "the others as they were");
      // Its name in another column folds it back to the default: what needs the developer stays drawn.
      await page.eval("document.querySelector(\".pv-doing .pv-g[data-key='g-web-shop'] > .pv-gl\").scrollIntoView({ block: 'center' })");
      await page.tap(".pv-doing .pv-g[data-key='g-web-shop'] > .pv-gl");
      await page.waitFor("document.querySelector(\".pv-doing .pv-g[data-key='g-web-shop']\").matches('.folded')");
      assert.deepEqual(
        await page.eval<string[]>("[...document.querySelectorAll('.pv-g[data-key$=\"-web-shop\"]:not(.folded)')].map((g) => g.dataset.key)"),
        ["n-web-shop"],
        "folded from In progress, back to the default: its cards that need the developer drawn, the rest folded",
      );
      await page.eval("document.querySelector(\".pv-waiting .pv-g[data-key='n-web-shop'] > .pv-gl\").scrollIntoView({ block: 'center' })");
      await page.tap(".pv-waiting .pv-g[data-key='n-web-shop'] > .pv-gl");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key$=\"-web-shop\"]:not(.folded)').length === 0");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-g .pv-wait-n [aria-hidden]")), ["2"], "folded, its line in Waiting on you counts the cards that need the developer");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-doing .pv-wait-n, .pv-todo .pv-wait-n, .pv-done .pv-wait-n').length"), 0, "in Waiting on you only, once per project");
      // Led to what waits (a notification): the fold of the open question's project gives way, the rest stays calm.
      const lead = await page.eval<string>("document.querySelector('.next').closest('.pv-g').dataset.key.slice(2)");
      await page.eval(`document.querySelector(".pv-waiting .pv-g[data-key='n-${lead}'] > .pv-gl")?.click()`);
      await page.waitFor(`!document.querySelector('.next') && document.querySelector(".pv-waiting .pv-g[data-key='n-${lead}']").classList.contains('folded')`);
      await page.eval("location.hash = 'needs'");
      await page.waitFor(`document.querySelector(".pv-waiting .pv-g[data-key='n-${lead}'] .next")`);
      assert.ok((await keys(true)).filter((k) => k.endsWith(`-${lead}`)).length > 0, "its other cards folded as by default");
    } finally {
      for (const q of asked) store.dismiss(q.id);
    }
  });

  it("ranks the projects by their open questions, the oldest first, before any review round not opened, however old; opened, it waits at their pace", async () => {
    // Rounds call the developer from review-alerts.json's time on: two days back, the round of a day ago does.
    const alerts = fs.readFileSync(store.paths.reviewAlerts, "utf8");
    let review: Review | undefined;
    try {
      fs.writeFileSync(store.paths.reviewAlerts, JSON.stringify({ since: new Date(Date.now() - 48 * 60 * 60_000).toISOString() }));
      const earlier = new Store(store.paths.home, () => new Date(Date.now() - 24 * 60 * 60_000));
      review = earlier.publishReview({ sessionId: "demo-pipe", title: "Import retry policies", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
      const page = await open();
      const dotted = `document.querySelector('.pv-card[data-key="nc-demo-pipe"]')`;
      await page.waitFor(`${dotted}?.querySelector('.rv-sline')`);
      // A round of a day ago, older than every question, still ranks after them: a question is the next thing to do.
      assert.deepEqual(await page.eval<string[]>(projectsIn("waiting")), ["invoices-api", "web-shop", "data-pipeline", "invoices-api", "web-shop", "docs-site"], "what needs the developer now, questions first, then the board's Waiting cards");
      assert.deepEqual(await page.eval<string[]>(cardsIn("n-")), ["Per-line VAT rounding", "Order summary beside the cart", "nc-demo-landing", "nc-demo-pipe"], "a session's card by what it needs most: a question before a round");
      for (const column of ["todo", "done"]) assert.deepEqual(await page.eval<string[]>(projectsIn(column)), ["invoices-api", "web-shop", "docs-site"], column);
      // Opened, it waits at the developer's pace: the line stays in its card, nothing raised.
      store.markReviewOpened(review.id);
      await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
      assert.match(await page.eval<string>(`${dotted}.querySelector('.rv-sline').textContent`), /^ReviewImport retry policies/, "its line stays in its card");
    } finally {
      if (review) store.closeReview(review.id);
      fs.writeFileSync(store.paths.reviewAlerts, alerts);
    }
  });

  it("keeps out of Done, quietly, the card of a session that ended leaving a round never opened from before the rounds called", async () => {
    // Table row 2: a round published before review-alerts.json's time never calls; unopened and unsent, it is still the developer's.
    const sid = "rv-before";
    const column = `document.querySelector('.pv-card[data-key="nc-${sid}"]')?.closest('.pv-col')?.dataset.column`;
    const alerts = fs.readFileSync(store.paths.reviewAlerts, "utf8");
    let review: Review | undefined;
    try {
      fs.writeFileSync(store.paths.reviewAlerts, JSON.stringify({ since: new Date(Date.now() - 60 * 60_000).toISOString() }));
      const page = await open();
      await page.waitFor("document.querySelector('.next')");
      const before = await page.eval<number>(counted);
      store.upsertSession({ id: sid, provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "old retries review", state: "waiting" });
      const earlier = new Store(store.paths.home, () => new Date(Date.now() - 24 * 60 * 60_000));
      review = earlier.publishReview({ sessionId: sid, title: "Old retry windows", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
      await page.waitFor(`${column} === 'Doing' && ${counted} === ${before}`);
      store.updateSession(sid, (s) => ({ ...s, state: "ended" }));
      await page.waitFor(`${column} === 'Waiting' && ${counted} === ${before}`);
      assert.match(await page.eval<string>(`document.querySelector('.pv-card[data-key="nc-${sid}"] .rv-sline').textContent`), /^ReviewOld retry windows · New/, "its line on its card, New, not counted");
    } finally {
      if (review) store.closeReview(review.id);
      store.forgetSession(sid);
      fs.writeFileSync(store.paths.reviewAlerts, alerts);
    }
  });

  it("keeps out of Done the card of a session that ended leaving a review unsent, quietly, until the review is sent", async () => {
    const sid = "rv-left";
    const column = `document.querySelector('.pv-card[data-key="nc-${sid}"]')?.closest('.pv-col')?.dataset.column`;
    const page = await open();
    await page.waitFor("document.querySelector('.next')");
    const before = await page.eval<number>(counted);
    store.upsertSession({ id: sid, provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "import retries review", state: "waiting" });
    const review = store.publishReview({ sessionId: sid, title: "Retry windows", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
    try {
      store.markReviewOpened(review.id);
      // Opened, while its session runs it waits at the developer's pace on its card In progress.
      await page.waitFor(`${column} === 'Doing' && ${counted} === ${before}`);
      store.updateSession(sid, (s) => ({ ...s, state: "ended" }));
      // Its session ended, it is still the developer's to answer: Waiting on you rather than Done, not counted.
      await page.waitFor(`${column} === 'Waiting' && ${counted} === ${before}`);
      assert.match(await page.eval<string>(`document.querySelector('.pv-card[data-key="nc-${sid}"] .rv-sline').textContent`), /Retry windows/, "its line on its card");
      await page.eval(`document.querySelector('.pv-waiting .pv-g[data-key="n-data-pipeline"] .pv-gl').click()`);
      await page.waitFor(`document.querySelector('.pv-waiting .pv-g.folded[data-key="n-data-pipeline"]')`);
      assert.equal(await page.eval<boolean>(`!document.querySelector('.pv-waiting .pv-g.folded[data-key="n-data-pipeline"] .pv-wait-n')`), true, "folded, its project counts none waiting on you");
      await page.eval(`document.querySelector('.pv-waiting .pv-g.folded[data-key="n-data-pipeline"] .pv-fold').click()`);
      // Sent, nothing of it waits on the developer: its session's card is Done.
      store.sendReview(review.id, "other", shownOf(store, review.id));
      await page.waitFor(`${column} === 'Done'`);
    } finally {
      store.closeReview(review.id);
      store.forgetSession(sid);
    }
  });

  it("adds the project of a question gone to from its notification to the projects chosen, keeping them", async () => {
    const page = await open();
    await toggle(page, "docs-site");
    const asked = store.ask({ sessionId: "demo-pipe", kind: "question", text: "Retry the import at once?" });
    try {
      // What a click on its notification does (notice.js), once the page holds the question.
      await page.eval(`(async () => {
        const [layout, state] = await Promise.all([import("/layout.js"), import("/state.js")]);
        for (let tries = 0; tries < 200; tries++) {
          const q = state.data.questions.find((x) => x.id === ${JSON.stringify(asked.id)});
          if (q) return layout.showQuestion(q.sessionId, state.itemKey(q));
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error("the page never held the question");
      })()`);
      await page.waitFor(`${chosen}.join() === 'data-pipeline,docs-site'`);
      assert.ok((await page.eval<string>("document.querySelector('.next:not([data-leaving])').textContent")).includes("Retry the import at once?"), "shown open in Waiting on you");
      assert.deepEqual(JSON.parse(await page.eval<string>(`localStorage.getItem('${KEY}')`)).sort(), ["data-pipeline", "docs-site"]);
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("never hides what waits on the developer in a project not chosen: the title counts it, Waiting on you says it and leads to it", async () => {
    const page = await open();
    await page.waitFor("document.querySelector('.next')");
    const n = await page.eval<number>(counted);
    assert.ok(n > 0, "the title counts what waits");
    assert.equal(await page.eval<boolean>(`!${ELSEWHERE}`), true, "every project shown: nothing elsewhere");
    await toggle(page, "docs-site");
    await page.waitFor("!document.querySelector('.next')");
    assert.equal(await page.eval<number>(counted), n, "the same count with only docs-site shown, which asks nothing");
    assert.equal(await page.eval<string>(`${ELSEWHERE}?.textContent ?? ''`), `+${n} in other projects`, "said in Waiting on you's head");
    assert.equal(await page.eval<number>("document.querySelectorAll('.elsewhere').length"), 1, "once on the page");
    await page.click(".pv-waiting .pv-ch .elsewhere");
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    assert.match(await page.eval<string>("document.querySelector('.next.pv-card.pv-open:not([data-leaving])').textContent"), /VAT be rounded per line/, "the oldest open in its card, its project chosen with the others");
    assert.ok(Number(/\d+/.exec(await page.eval<string>(`${ELSEWHERE}.textContent`))?.[0]) < n, "less left elsewhere");
  });

  it("says beside Waiting on you how much more waits in projects not chosen: with what the board shows, what the title counts", async () => {
    const page = await open();
    await page.waitFor("document.querySelector('.next')");
    const n = await page.eval<number>(counted);
    await toggle(page, "web-shop");
    await page.waitFor(ELSEWHERE);
    // Each thing once: the question open in its card, a line for each other question and failure, and for each
    // review whose round is new; one opened waits at the developer's pace, shown but not counted.
    const listed = await page.eval<number>("[...document.querySelectorAll('.pv-waiting .next.pv-open, .pv-waiting .pv-need, .pv-waiting .rv-sline')].filter((e) => !e.matches('.rv-sline') || / · New( · |$)/.test(e.querySelector('.rv-sl-t').textContent)).length");
    const more = Number(/\d+/.exec(await page.eval<string>(`${ELSEWHERE}.textContent`))?.[0]);
    assert.ok(listed > 0 && more > 0, `${listed} listed, ${more} elsewhere`);
    assert.equal(listed + more, n, "together, what the title counts");
  });

  it("leads from \"+N in other projects\" to a review round or a failure waiting there, its project chosen and its cards in view", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "pipe", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "nightly import", state: "waiting" });
      const failed = own.addResult({ sessionId: "pipe", title: "Nightly import: failed", status: "failed", summary: "The source timed out." });
      const pipeline = `document.querySelector('.pv-waiting [data-key="n-data-pipeline"]')`;
      const inView = `(${pipeline} && ${pipeline}.getBoundingClientRect().top >= 0 && ${pipeline}.getBoundingClientRect().top < innerHeight)`;
      try {
        for (const [what, leave] of [["a failure", () => own.markResultSeen(failed.id)], ["a review round", () => {}]] as const) {
          if (what === "a review round") own.publishReview({ sessionId: "pipe", title: "Import retry policies", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
          await toggle(page, "web-shop");
          await toggle(page, "invoices-api");
          await page.waitFor(`${ELSEWHERE}?.textContent === '+1 in other projects'`);
          await page.click(".pv-waiting .pv-ch .elsewhere");
          await page.waitFor(`${chosen}.join() === 'data-pipeline,invoices-api,web-shop' && ${inView}`);
          assert.equal(await page.eval<boolean>(`!${ELSEWHERE}`), true, `${what}: nothing left elsewhere`);
          leave();
          await toggle(page, "data-pipeline");
          await toggle(page, "web-shop");
          await toggle(page, "invoices-api");
        }
      } finally {
        await page.eval(`localStorage.removeItem('${KEY}')`);
      }
    }));

  it("leads from \"+N in other projects\" to the failure the board puts first, the oldest, whether an agent's or a result", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "early", provider: "Test", project: { name: "alpha-app", dir: "/home/demo/Projects/alpha-app" }, title: "failed early", state: "working" });
      own.upsertSession({ id: "late", provider: "Test", project: { name: "beta-app", dir: "/home/demo/Projects/beta-app" }, title: "failed late", state: "working" });
      new Store(own.paths.home, () => new Date(Date.now() - 60 * 60_000)).upsertAgent("early", "build", { goal: "Build", state: "failed", activity: "Out of memory" });
      own.addResult({ sessionId: "late", title: "Deploy: failed", status: "failed", summary: "Host unreachable." });
      try {
        await toggle(page, "web-shop");
        await toggle(page, "invoices-api");
        await page.waitFor(`${ELSEWHERE}?.textContent === '+2 in other projects'`);
        await page.click(".pv-waiting .pv-ch .elsewhere");
        await page.waitFor(`${chosen}.join() === 'alpha-app,invoices-api,web-shop'`);
      } finally {
        await page.eval(`localStorage.removeItem('${KEY}')`);
      }
    }));

  it("counts no failure whose session left the store: the board has no card to show it in", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "left", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "left the store", state: "ended" });
      const n = await page.eval<number>(counted);
      own.addResult({ sessionId: "left", title: "Build: failed", status: "failed", summary: "Out of memory." });
      await page.waitFor(`${counted} === ${n + 1}`);
      // Its record gone (archived, or unreadable), its failed result stays: nowhere on the board to open it.
      fs.rmSync(own.paths.session("left"));
      await page.waitFor(`!document.querySelector('.pv-waiting [data-key="n-data-pipeline"]')`);
      await page.waitFor(`${counted} === ${n}`);
    }));

  it("counts no question whose session left the store, in the title nor on the app's icon", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "left", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "left the store", state: "waiting" });
      await page.eval("window.badges = []; navigator.setAppBadge = async (n) => { badges.push(n); }; navigator.clearAppBadge = async () => { badges.push(0); };");
      const n = await page.eval<number>(counted);
      own.ask({ sessionId: "left", kind: "question", text: "Asked before its record went?" });
      await page.waitFor(`${counted} === ${n + 1} && badges.length > 0`);
      const badge = await page.eval<number>("badges.at(-1)");
      fs.rmSync(own.paths.session("left"));
      await page.waitFor(`${counted} === ${n}`);
      await page.waitFor(`badges.at(-1) === ${badge - 1}`, 3000);
    }));

  it("leads a tapped notification to what waits in a project not chosen, its project chosen", async () => {
    const page = await open();
    await toggle(page, "docs-site");
    await page.waitFor(ELSEWHERE);
    await page.eval(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { show: "needs" } }))`);
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    await page.waitFor("document.querySelector('.next:not([data-leaving])')?.textContent.includes('VAT be rounded per line')");
  });

  it("tells of a question of a project not chosen, reminds of it, and its notification shows it, its project chosen", async () => {
    const page = await noticing();
    await toggle(page, "docs-site");
    const earlier = new Store(store.paths.home, () => new Date(Date.now() - 20 * 60_000));
    const asked = earlier.ask({ sessionId: "demo-pipe", kind: "question", text: "Skip the broken rows?" });
    try {
      await page.waitFor("notes.some((n) => n.t.startsWith('New question')) && notes.some((n) => n.t.startsWith('Still waiting for you'))");
      assert.ok((await page.eval<number>(counted)) > 0, "the title counts it");
      await page.eval("notes.find((n) => n.t.startsWith('Still waiting for you')).onclick()");
      await page.waitFor(`${chosen}.join() === 'data-pipeline,docs-site'`);
      await page.waitFor("document.querySelector('.next:not([data-leaving])')?.textContent.includes('Skip the broken rows?')");
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("shows a notified question from wherever the page was: the window closed, its project folded by hand unfolded", async () => {
    const page = await noticing();
    await setFolded(page, "invoices-api", true);
    await openCard(page, "Stripe webhooks");
    const asked = store.ask({ sessionId: "demo-iva", kind: "question", text: "Round the credit notes the same way?" });
    try {
      await page.waitFor("notes.some((n) => n.t.startsWith('New question'))");
      await page.eval("notes.find((n) => n.t.startsWith('New question')).onclick()");
      await page.waitFor("!document.getElementById('session').open && !!document.querySelector('.pv-board .next:not([data-leaving])')?.textContent.includes('Round the credit notes the same way?')");
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("drops a choice kept on this device that it cannot read, and says so", async () => {
    const page = await open();
    await page.eval(`localStorage.setItem('${KEY}', '{"web-shop"')`);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.waitFor("(document.querySelector('#status .status-line.bad .status-text')?.textContent ?? '').includes('the projects chosen on this device are unreadable, dropped')");
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null);
    assert.deepEqual(await page.eval<string[]>(chosen), [""], "All: every project shown");
    assert.equal(page.errors.splice(0).filter((e) => !e.includes("the projects chosen on this device are unreadable")).length, 0);
    await page.eval(`localStorage.setItem('${KEY}', '{"not": "a list"}')`);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.waitFor("(document.querySelector('#status .status-line.bad .status-text')?.textContent ?? '').includes('are not a list of names, dropped')");
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null);
    assert.equal(page.errors.splice(0).filter((e) => !e.includes("the projects chosen on this device are not a list of names")).length, 0);
  });
});

describe("page: the board as the page's one screen", SKIP, () => {
  setupPage();

  it("opens on the board, its four columns in order, and nothing of the views it replaced", async () => {
    const page = await open();
    assert.equal(await page.eval<number>("document.querySelectorAll('#view > .pv-page > .page > .pv > .pv-board').length"), 1, "the board is the view");
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-board > section.pv-col')].map((c) => c.dataset.column)"), ["Waiting", "Doing", "Todo", "Done"]);
    const heads = await page.eval<string[]>(texts(".pv-board > section.pv-col .pv-ch"));
    ["Waiting on you", "In progress", "To do", "Done"].forEach((name, i) => assert.ok(heads[i]?.startsWith(name), `${heads[i]} heads ${name}`));
    assert.equal(await page.eval<boolean>("!document.querySelector('#views, #needs-pill, #strip, #q, .tabbar, .legend, .qrow, .col-sessions, .col-needs')"), true, "no views, pill, strip, search, tab bar, legend nor Needs you rows");
    const header = await page.eval<string>(`(() => { const top = document.querySelector("header.top").cloneNode(true); top.querySelector(".brand").remove(); return top.textContent; })()`);
    assert.doesNotMatch(header, /\b(Desk|History|Projects)\b/, "no view named in the header but its mark");
    const all = await page.eval<string>("document.documentElement.textContent");
    assert.doesNotMatch(all, /Not reviewed|Mark all as seen/);
    assert.equal(await page.eval<boolean>("document.querySelector('.credits').getClientRects().length > 0"), true, "the credits on a computer");
  });

  it("lists the machine past its limits in the bell's menu, the bell counting the warnings, and nowhere else", () =>
    ownDesk(
      async (page) => {
        const load = "Load: 21.4, above its 12 cores";
        const memory = "Memory: 2.0 GB free, under 3.3 GB";
        const rows = texts("#alerts-menu #warnings .alert-list .alert-row.warn");
        await page.waitFor(`${rows}.includes(${JSON.stringify(load)})`);
        assert.equal(await page.eval<boolean>("document.getElementById('alerts-menu').hidden"), true, "closed until the bell is clicked");
        assert.doesNotMatch(await page.eval<string>(outsideWindows), /Load:|Memory:/);
        await page.click("#alerts");
        await page.waitFor("!document.getElementById('alerts-menu').hidden");
        const shown = await page.eval<string[]>(rows);
        assert.ok(shown.includes(load) && shown.includes(memory), shown.join(" | "));
        assert.equal(await page.eval<boolean>("[...document.querySelectorAll('#warnings .alert-row')].every((r) => r.getClientRects().length > 0)"), true, "in sight once open");
        assert.equal(await page.eval<string | undefined>("document.getElementById('alerts').dataset.warnings"), `${shown.length} warning${shown.length === 1 ? "" : "s"}`, "the bell counts those that warn");
        assert.equal(await page.eval<number>(`document.body.textContent.split(${JSON.stringify(load)}).length - 1`), 1, "once on the page");
      },
      undefined,
      { machine: sickMachine() },
    ));
});
