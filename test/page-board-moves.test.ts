// The page in a real headless Chrome, over the demo store and the Projects mock's boards: moving cards on
// the board (a drag on a computer, «Move to…» from the keyboard or a phone's ⋯), the bar that says
// what moved with its Undo, the Waiting window, what stops a move, and a session at work without a card.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { tempHome } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, browser, DRAWN, pages, setupPage, SKIP, STILL, store, base } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const KEY = "agent-desk:projects";
/** A board card, as the page marks it. */
const card = (project: string, title: string) => `document.querySelector('.pv-board .pv-card[data-project="${project}"][data-title=${JSON.stringify(title).replaceAll('"', '\\"')}]')`;
/** A project's group in a column. */
const group = (column: string, project: string) => `[...document.querySelectorAll('.pv-${column} > .pv-g')].find((g) => g.dataset.key === 'g-${project}')`;
/** The titles of a project's cards in a column, in the order drawn. */
const titles = (column: string, project: string) => `[...(${group(column, project)}?.querySelectorAll('.pv-card[data-title]') ?? [])].map((c) => c.dataset.title)`;
const barText = "(document.querySelector('#move-bar .mv-bar')?.textContent ?? '')";
/** The moves and undos the page posted, each its route and body. */
const posted = "window.moves";

/**
 * Records every post to a board, and answers the next ones from `window.stubs` (status and body) while
 * it holds some: what the desk answers when a board changed, is busy or a session was not told. A stub
 * `{ hold: true }` lets the desk answer, delivered when the test calls the release it puts in `window.held`.
 * While `window.holdState`, each read of the state is answered in full (no ETag sent) at once, as the desk
 * was then, and delivered when the test calls its release in `window.heldStates`. `window.skew` moves the page's clock.
 */
const RECORD = `window.moves = []; window.stubs = []; window.held = []; window.holdState = false; window.heldStates = []; window.stateAsked = 0; window.stateAnswered = 0; window.skew = 0;
  { const now = Date.now; Date.now = () => now() + window.skew; }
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

describe("page: moving cards on the board", SKIP, () => {
  afterEach(async () => {
    const page = pages.at(-1);
    if (page) await page.eval(`localStorage.removeItem('${KEY}')`);
  });
  setupPage();
  let saved: string | undefined;
  let root = "";
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    // A session of the web shop at work that holds no card on its board.
    store.upsertSession({ id: "demo-cart", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "cart test fixes", state: "working" });
    store.updateSession("demo-cart", (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
  });
  // Each test moves cards on boards of its own.
  beforeEach(() => {
    root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD });
    process.env.AGENT_DESK_BOARDS = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });
  const shopFile = () => fs.readFileSync(path.join(root, "web-shop", "board.md"), "utf8");
  /** The cards of a column of the web shop's file, in order. */
  const inFile = (column: string) => (shopFile().split(`## ${column}\n`)[1] ?? "").split("\n## ")[0]!.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).replace(/ \[lock\].*/, ""));

  async function openBoard(phone = false): Promise<Page> {
    const page = await browser.newPage(phone ? 390 : 1400, phone ? 844 : 900);
    pages.push(page);
    if (phone) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    return page;
  }

  /** Drags `from` by its centre to the point `to` gives once it is lifted, released there unless `hold`. */
  const drag = async (page: Page, from: string, to: () => Promise<[number, number]>, hold = false) => page.drag(await page.centre(from), to, { lifted: "document.querySelector('.mv-ghost')", hold });
  /** A point inside an element, `dy` from its top (negative: from its bottom). */
  const inside = (page: Page, el: string, dy: number) => () => page.eval<[number, number]>(`(() => { const r = (${el}).getBoundingClientRect(); return [r.x + r.width / 2, ${dy} < 0 ? r.bottom + ${dy} : r.top + ${dy}]; })()`);
  const moves = (page: Page) => page.eval<{ route: string; body: Record<string, string> }[]>(posted);
  const stub = (page: Page, ...answers: ({ status: number; body: unknown } | { hold: true })[]) => page.eval(`window.stubs.push(...${JSON.stringify(answers)})`);
  /** Lets every read of the state held go on, and no more are held. */
  const letStatesGo = (page: Page) => page.eval("window.holdState = false; for (const go of window.heldStates.splice(0)) go()");
  /** Enter as a keyboard types it, with its character: a button's click and a form's submit follow only that one. */
  const enter = async (page: Page) => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
  };
  const focused = (page: Page) => page.eval<[string | undefined, string | undefined]>("[document.activeElement?.dataset.column, document.activeElement?.dataset.title]");

  it("drags a card to another column: its project outlined, the others dimmed, the board drawn as written, and the bar says who is told", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3), true);
    await page.waitFor("document.querySelector('.mv-ins')");
    assert.ok(await page.eval(`${card("web-shop", "Stripe webhooks")}.classList.contains('mv-lifted')`), "its old place dotted");
    assert.ok(await page.eval(`${group("todo", "web-shop")}.classList.contains('mv-over')`), "the column it would land in");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('.pv-g.mv-slot')].map((g) => g.closest('.pv-col').dataset.column)`), ["Waiting", "Doing", "Todo", "Done"], "its project outlined in every column");
    assert.ok(await page.eval(`${group("todo", "invoices-api")}.classList.contains('mv-dim')`), "another project dimmed");
    await page.release(await inside(page, group("todo", "web-shop"), -3)());
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/move", body: { card: "Stripe webhooks", from: "Doing", to: "Todo" } }]);
    assert.equal(await page.eval(barText), 'Moved "Stripe webhooks" to To do. payment webhooks is told to stop and release it.Undo30 s');
    assert.equal(await page.eval(`${titles("todo", "web-shop")}.at(-1)`), "Stripe webhooks");
    assert.equal(await page.eval("document.querySelector('.mv-ghost, .mv-lifted, .mv-slot')"), null, "the drag is over");
    assert.deepEqual(inFile("Todo").at(-1), "Stripe webhooks");
  });

  it("gives an empty column's room to the others, and takes it back while a card is dragged, to be dropped in", async () => {
    fs.writeFileSync(path.join(root, "docs-site", "board.md"), "# docs-site\n\n## Doing\n\n## Waiting\n\n## Todo\n- Dark mode\n- Broken links check\n\n## Done\n- New builder\n");
    const page = await openBoard();
    await page.eval(`document.querySelector('#projects button[data-key="docs-site"]').click()`);
    const widths = () => page.eval<Record<string, number>>("Object.fromEntries([...document.querySelectorAll('.pv-col')].map((c) => [c.dataset.column, Math.round(c.getBoundingClientRect().width)]))");
    await page.waitFor(`document.querySelectorAll('.pv-ph').length === 1 && ${STILL}`);
    const sum = (w: Record<string, number>) => Object.values(w).reduce((a, b) => a + b);
    const rest = await widths();
    assert.ok((rest.Waiting ?? 999) < 400 && (rest.Doing ?? 999) < 190, `only their heads: ${JSON.stringify(rest)}`);
    assert.equal(rest.Todo, rest.Done, "the room shared by those with cards");
    await drag(page, card("docs-site", "Dark mode"), inside(page, "document.querySelector('.pv-doing')", 60), true);
    const dragging = await widths();
    assert.ok((dragging.Waiting ?? 0) > (dragging.Doing ?? 0) && (dragging.Doing ?? 0) > (dragging.Todo ?? 0) && (dragging.Todo ?? 0) > 200, `back to their widths: ${JSON.stringify(dragging)}`);
    assert.ok((rest.Todo ?? 0) > 1.4 * (dragging.Todo ?? 0), `${JSON.stringify(rest)} was wider`);
    assert.ok(Math.abs(sum(dragging) - sum(rest)) <= 2, "the board as wide as it was");
    await page.release(await inside(page, group("doing", "docs-site"), -3)());
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Dark mode", from: "Todo", to: "Doing" }]);
    const after = await widths();
    assert.ok((after.Doing ?? 0) > (after.Todo ?? 999) && (after.Waiting ?? 999) < 400, `with a card now: ${JSON.stringify(after)}`);
  });

  it("reorders a card within its column, telling nobody, and a drop where it was sends nothing", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Saved cards"), inside(page, card("web-shop", "Saved cards"), 6));
    await page.waitFor("!document.querySelector('.mv-ghost')");
    assert.deepEqual(await moves(page), [], "dropped where it was");
    await drag(page, card("web-shop", "Saved cards"), inside(page, card("web-shop", "Coupon field"), 3));
    await page.waitFor(`${barText}.includes('Reordered')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Saved cards", from: "Todo", to: "Todo", before: "Coupon field" }]);
    assert.match(await page.eval<string>(barText), /^Moved "Saved cards" to To do\. Reordered: nobody is told\./);
    assert.deepEqual((await page.eval<string[]>(titles("todo", "web-shop"))).slice(0, 2), ["Saved cards", "Coupon field"]);
  });

  it("undoes the latest move within its 30 s, once", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("done", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    assert.match(await page.eval<string>(barText), /payment webhooks is told it is finished and released\./);
    assert.equal(inFile("Done").at(-1), "Stripe webhooks");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.equal(await page.eval(barText), '"Stripe webhooks" is back in In progress. payment webhooks hears of it only if it already read the move.');
    const [, undo] = await moves(page);
    assert.equal(undo?.route, "/api/boards/web-shop/undo");
    assert.match(undo?.body.token ?? "", /^[0-9a-f]{32}$/);
    assert.deepEqual(inFile("Doing"), ["Order summary beside the cart", "Stripe webhooks", "Cart rebase on the new summary"]);
    await page.waitFor(`${titles("doing", "web-shop")}.includes('Stripe webhooks')`);
    assert.equal(await page.eval("document.querySelector('#move-bar .mv-act')"), null, "no second Undo");
  });

  it("undoes the move of a card no session held: nobody was told", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("done", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    assert.match(await page.eval<string>(barText), /No session holds it: nobody is told\./);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.equal(await page.eval(barText), '"Saved cards" is back in To do. Nobody was told.');
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
  });

  it("the card just moved glows where it landed, and no other; undone, where it is back", async () => {
    const page = await openBoard();
    const glowing = "[...document.querySelectorAll('.pv-board .pv-card.mv-flash')].map((c) => [c.dataset.column, c.dataset.title])";
    assert.deepEqual(await page.eval(glowing), [], "none before a move");
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual(await page.eval(glowing), [["Doing", "Saved cards"]]);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.deepEqual(await page.eval(glowing), [["Todo", "Saved cards"]]);
  });

  it("asks what a card moved into Waiting waits for: Cancel puts it back and sends nothing, Enter moves it with the reason", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    assert.equal(await page.eval("document.querySelector('#board-waits .mv-dlg-h').textContent"), 'Move web-shop "Stripe webhooks" to Waiting on you');
    assert.equal(await page.eval("document.querySelector('#mv-why-n').textContent"), "payment webhooks is told to pause it until then.");
    assert.ok(await page.eval(`${card("web-shop", "Stripe webhooks")}.classList.contains('mv-lifted')`), "dotted in its old place until confirmed");
    assert.ok(await page.eval("document.querySelector('#board-waits button[type=submit]').disabled"), "nothing to move with yet");
    await page.click("#board-waits button", "Cancel");
    await page.waitFor("!document.getElementById('board-waits').open && !document.querySelector('.mv-lifted')");
    assert.deepEqual(await moves(page), []);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    await page.type("the client's test keys");
    // Enter as a keyboard types it, with its character: a form's submit follows only that one.
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Stripe webhooks", from: "Doing", to: "Waiting", waits: "the client's test keys" }]);
    assert.match(await page.eval<string>(barText), /payment webhooks is told to pause it\./);
    await page.waitFor(`[...${group("waiting", "web-shop")}.querySelectorAll('.pv-card')].some((c) => c.textContent.includes("waits: the client's test keys"))`);
  });

  it("keeps what a card waits for as a draft until its move lands: moved to Waiting again, the window asks anew", async () => {
    const page = await openBoard();
    const draft = () => page.eval<string>(`import("/drafts.js").then((m) => m.textOf("waits-web-shop/Stripe webhooks"))`);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    await page.type("the client's test keys");
    await stub(page, { hold: true });
    await enter(page);
    await page.waitFor("window.held.length === 1");
    assert.equal(await draft(), "the client's test keys", "kept while the move is on its way");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.equal(await draft(), "", "on the board now: no longer a draft");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in') && ${titles("doing", "web-shop")}.includes('Stripe webhooks')`);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    assert.equal(await page.eval("document.querySelector('#board-waits input').value"), "", "nothing left of the reason already sent");
    assert.ok(await page.eval("document.querySelector('#board-waits button[type=submit]').disabled"));
    await page.click("#board-waits button", "Cancel");
    assert.equal((await moves(page)).length, 2, "the move and its undo");
  });

  it("moves a focused card from the keyboard: Enter opens «Move to…» by the card", async () => {
    const page = await openBoard();
    await page.eval(`${card("web-shop", "Saved cards")}.focus()`);
    await page.press("Enter");
    await page.waitFor(arrived("board-move"));
    assert.ok(await page.eval("document.getElementById('board-move').classList.contains('at-card')"), "a menu by the card on a computer");
    assert.deepEqual(await page.eval("[...document.querySelectorAll('#board-move .mv-row')].map((r) => r.textContent)"), ["Waiting on youYou say what it waits for", "In progressNo session holds it now", "To doHere nowUpDown", "DoneFinished"]);
    assert.equal(await page.eval("document.activeElement.textContent"), "Waiting on youYou say what it waits for", "the first destination focused");
    await page.click("#board-move .mv-row", "Done");
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Saved cards", from: "Todo", to: "Done" }]);
    assert.match(await page.eval<string>(barText), /No session holds it: nobody is told\./);
  });

  it("on a phone, the card's ⋯ opens a sheet: each destination says what the session does, Up and Down in its own column", async () => {
    const page = await openBoard(true);
    await page.eval(`[...document.querySelectorAll(".pv-doing .pv-fold")].find((b) => b.textContent.includes("Stripe webhooks")).scrollIntoView({ block: "center" })`);
    await page.tap(`.pv-doing .pv-fold`, "Stripe webhooks");
    await page.waitFor(card("web-shop", "Stripe webhooks"));
    // In sight: a tap lands where the finger is.
    await page.eval(`${card("web-shop", "Stripe webhooks")}.scrollIntoView({ block: "center" })`);
    await page.tap(`.pv-card[data-title="Stripe webhooks"] .mv-more`);
    await page.waitFor(arrived("board-move"));
    assert.ok(!(await page.eval("document.getElementById('board-move').classList.contains('at-card')")), "a sheet from the bottom");
    assert.equal(await page.eval("document.querySelector('#board-move .mv-sh-h small').textContent"), "In progress · payment webhooks");
    assert.deepEqual(await page.eval("[...document.querySelectorAll('#board-move .mv-row small')].map((r) => r.textContent)"), [
      "payment webhooks pauses it; you say what it waits for",
      "Here now",
      "payment webhooks stops and releases it",
      "Finished: payment webhooks stops and releases it",
    ]);
    await page.tap("#board-move .mv-ud button", "Up");
    await page.waitFor(`${barText}.includes('Reordered')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Stripe webhooks", from: "Doing", to: "Doing", before: "Order summary beside the cart" }]);
    await page.eval(`${card("web-shop", "Stripe webhooks")}.scrollIntoView({ block: "center" })`);
    await page.tap(`.pv-card[data-title="Stripe webhooks"] .mv-more`);
    await page.waitFor(arrived("board-move"));
    assert.ok(await page.eval("[...document.querySelectorAll('#board-move .mv-ud button')].find((b) => b.textContent === 'Up').disabled"), "the first goes no higher");
    await page.tap("#board-move .mv-row", "To do");
    await page.waitFor(`${barText}.includes('To do')`);
    assert.deepEqual((await moves(page)).at(-1)?.body, { card: "Stripe webhooks", from: "Doing", to: "Todo" });
    // At the page's end, the credit right under the board and above the bar, never under it.
    await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
    const [gap, credit, bar] = await page.eval<[number, number, number]>(
      "(() => { const c = document.querySelector('.credits').getBoundingClientRect(); return [c.top - document.querySelector('.pv-board').getBoundingClientRect().bottom, c.bottom, document.querySelector('#move-bar .mv-bar').getBoundingClientRect().top]; })()",
    );
    assert.ok(gap <= 32 && credit <= bar, `the credit ${gap}px under the board, its foot at ${credit}, the bar's top at ${bar}`);
  });

  it("with All, a drop on Done goes to its end, the latest done, wherever it lands", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Saved cards"), inside(page, card("web-shop", "Price formatting per locale"), 3), true);
    await page.waitFor("document.querySelector('.pv-done .mv-ins')");
    assert.equal(await page.eval("document.querySelector('.pv-done .mv-note').textContent"), "Dropped here, it becomes the latest done");
    assert.equal(await page.eval("document.querySelector('.pv-done .mv-ins').nextElementSibling?.className"), "mv-note", "the line at the end");
    await page.release(await inside(page, card("web-shop", "Price formatting per locale"), 3)());
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ card: "Saved cards", from: "Todo", to: "Done" }]);
    await page.waitFor(`${titles("done", "web-shop")}.join() === 'Saved cards'`);
    assert.equal(inFile("Done").at(-1), "Saved cards");
  });

  it("a board changed meanwhile is drawn as it is, nothing moved; an undo refused says to move it back by hand", async () => {
    const page = await openBoard();
    await stub(page, { status: 409, body: { error: "the board changed", redraw: true } });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('changed')`);
    assert.equal(await page.eval(barText), `web-shop's board changed while you moved "Saved cards". Shown as it is now; nothing was moved.`);
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot') && !document.querySelector('#move-bar .mv-act')"), "calm, nothing to click but dismiss");
    assert.ok(await page.eval(`${card("web-shop", "Saved cards")}.dataset.column === 'Todo'`));
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    await stub(page, { status: 409, body: { error: "that move can no longer be undone", redraw: true } });
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes("Can't undo")`);
    assert.equal(await page.eval(barText), `Can't undo: web-shop's board changed since that move. Move "Saved cards" back by hand.`);
    await page.click("#move-bar .mv-close");
    await page.waitFor("!document.querySelector('#move-bar .mv-bar')");
  });

  it("a busy board puts the card back with Try again, which moves it only when clicked", async () => {
    const page = await openBoard();
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('busy')`);
    assert.equal(await page.eval(barText), `web-shop's board is busy: a session is writing it. "Saved cards" was not moved.Try again`);
    assert.equal((await moves(page)).length, 1, "no retry on its own");
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
    await page.click("#move-bar .mv-act", "Try again");
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [1, 2].map(() => ({ card: "Saved cards", from: "Todo", to: "Doing" })));
    assert.equal(inFile("Doing").at(-1), "Saved cards");
  });

  it("an undo that finds the board busy leaves the card where it was moved, with Try again, which sends the undo again", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } });
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('busy')`);
    assert.equal(await page.eval(barText), `web-shop's board is busy: a session is writing it. "Saved cards" was not moved back.Try again`);
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot')"), "calm");
    assert.equal((await moves(page)).length, 2, "no retry on its own");
    assert.ok(await page.eval(`${card("web-shop", "Saved cards")}.dataset.column === 'Doing'`), "not drawn back");
    assert.equal(inFile("Doing").at(-1), "Saved cards");
    await page.click("#move-bar .mv-act", "Try again");
    await page.waitFor("window.moves.length >= 3");
    const sent = await moves(page);
    assert.deepEqual(sent.map((m) => m.route.split("/").at(-1)), ["move", "undo", "undo"], "the undo tried again, not the move");
    assert.equal(sent[2]?.body.token, sent[1]?.body.token, "of the same move");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.equal(await page.eval(barText), '"Saved cards" is back in To do. Nobody was told.');
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
  });

  it("an undo the desk could not do says why, with nothing to try again, and the card stays where it was moved", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    // As the desk fails it: answered here, so the browser logs no failed request.
    await stub(page, { status: 500, body: { error: "the board could not be written" } });
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes("Couldn't undo")`);
    assert.equal(await page.eval(barText), `Couldn't undo the move of "Saved cards". the board could not be written`);
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot') && !document.querySelector('#move-bar .mv-act')"), "calm, nothing to click but dismiss");
    assert.deepEqual((await moves(page)).map((m) => m.route.split("/").at(-1)), ["move", "undo"]);
    assert.ok(await page.eval(`${card("web-shop", "Saved cards")}.dataset.column === 'Doing'`), "not drawn as undone");
    assert.equal(inFile("Doing").at(-1), "Saved cards");
  });

  it("names two cards of one title, and keeps the Undo of a move written whose session was not told", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("- Coupon field\n", "- Saved cards\n"));
    const page = await openBoard();
    // As the desk refuses it: answered here, so the browser logs no failed request.
    await stub(page, { status: 400, body: { error: '2 cards are titled "Saved cards"; rename one in the file' } });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes("Two cards")`);
    assert.equal(await page.eval(barText), `Two cards in web-shop are called "Saved cards". Rename one in the board file to move it.`);
    await stub(page, { status: 400, body: { error: "card: must not be empty" } });
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes("Couldn't")`);
    assert.equal(await page.eval(barText), `Couldn't move "Stripe webhooks". card: must not be empty`);
    await page.click("#move-bar .mv-close");
    const board = { project: "web-shop", exists: true, title: "web-shop", columns: [{ name: "Doing", cards: [{ title: "Coupon field", subtasks: [], links: [], notes: [] }] }, { name: "Waiting", cards: [] }, { name: "Todo", cards: [] }, { name: "Done", cards: [] }] };
    await stub(page, { status: 500, body: { error: "the session holding it was not told of the move", token: "a".repeat(32), board } });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.equal(await page.eval(barText), 'Moved "Saved cards" to In progress. It stands, but the session holding it was not told: tell it in its terminal.Undo30 s');
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot')"));
  });

  it("shows a session at work without a card as a dotted row in its project's In progress, the way to it", async () => {
    const page = await openBoard();
    const row = `${group("doing", "web-shop")}.querySelector('.pv-card.nocard')`;
    await page.waitFor(row);
    assert.equal(await page.eval(`${row}.textContent`), "cart test fixes is working without a cardOpen session ›");
    assert.equal(await page.eval(`${row}.dataset.title`), undefined, "not a card: it does not move");
    assert.equal(await page.eval("document.querySelector('.pv-doing .pv-ch').textContent"), "In progress · 3", "not counted as a card: of five, the two whose sessions ask show in Waiting on you");
    await page.click(".pv-card.nocard .linkish", "Open session");
    await page.waitFor(arrived("session"));
  });

  it("draws the board the desk answered with the bar, before the state is fetched: the next drag starts where the card landed, and its Undo replaces the first", async () => {
    const page = await openBoard();
    await page.eval("window.holdState = true");
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.equal(await page.eval(`${titles("todo", "web-shop")}.at(-1)`), "Stripe webhooks", "drawn with the bar");
    assert.ok(await page.eval("window.heldStates.length > 0"), "the state asked after the move is still on its way");
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("done", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('to Done')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [
      { card: "Stripe webhooks", from: "Doing", to: "Todo" },
      { card: "Stripe webhooks", from: "Todo", to: "Done" },
    ]);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.match(await page.eval<string>(barText), /^"Stripe webhooks" is back in To do\./, "the Undo of the newer move");
    assert.equal(inFile("Todo").at(-1), "Stripe webhooks");
    await letStatesGo(page);
  });

  it("says a board changed only once the board fetched is drawn", async () => {
    const page = await openBoard();
    await page.eval("window.holdState = true");
    const asked = await page.eval<number>("window.stateAsked");
    await stub(page, { status: 409, body: { error: "the board changed", redraw: true } });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`window.stateAsked > ${asked}`);
    assert.equal(await page.eval(barText), "", "not said over the board as it was");
    await letStatesGo(page);
    await page.waitFor(`${barText}.includes('changed')`);
  });

  it("drops a state read the desk answered before a move: the card does not jump back", async () => {
    const page = await openBoard();
    await page.eval("window.holdState = true; document.dispatchEvent(new Event('visibilitychange'))");
    await page.waitFor("window.stateAnswered === 1");
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    // The read from before the move arrives; the one the move asked for starts only after it is handled.
    await page.eval("window.heldStates.shift()()");
    await page.waitFor("window.heldStates.length === 1");
    assert.equal(await page.eval(`${titles("todo", "web-shop")}.at(-1)`), "Stripe webhooks");
    assert.ok(!(await page.eval<string[]>(titles("doing", "web-shop"))).includes("Stripe webhooks"), "not back where it was");
    await letStatesGo(page);
    await page.waitFor("window.stateAnswered === 2");
    assert.equal(await page.eval(`${titles("todo", "web-shop")}.at(-1)`), "Stripe webhooks", "the state read after it agrees");
  });

  it("a double click on Try again or Undo sends one request, and the bar says what it did", async () => {
    const page = await openBoard();
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } }, { hold: true });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('busy')`);
    await page.click("#move-bar .mv-act", "Try again", 2);
    await page.waitFor("window.moves.length >= 2");
    assert.equal((await moves(page)).length, 2, "one move tried again");
    assert.equal(await page.eval("document.querySelector('#move-bar .mv-act')"), null, "nothing to click while it is on its way");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('Moved')`);
    await stub(page, { hold: true });
    await page.click("#move-bar .mv-act", "Undo", 2);
    await page.waitFor("window.moves.length >= 3");
    assert.deepEqual((await moves(page)).map((m) => m.route.split("/").at(-1)), ["move", "move", "undo"], "one undo");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('back in')`);
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
  });

  it("keeps a keyboard user's focus in the bar when Try again leaves it", async () => {
    const page = await openBoard();
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } }, { hold: true });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('busy')`);
    await page.eval("document.querySelector('#move-bar .mv-act').focus(); document.activeElement.click()");
    await page.waitFor("window.moves.length >= 2");
    assert.equal(await page.eval("document.activeElement?.classList.contains('mv-close')"), true, "the focus stays in the bar");
    await page.eval("window.held.shift()()");
  });

  it("counts the Undo's 30 s from when the move left, and takes it away when they are over", async () => {
    const page = await openBoard();
    await stub(page, { hold: true });
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor("window.held.length === 1");
    // The answer arrives 5 s after the move left.
    await page.eval("window.skew = 5000; window.held.shift()()");
    await page.waitFor(`${barText}.includes('Undo')`);
    assert.equal(await page.eval("document.querySelector('#move-bar .mv-left').textContent"), "25 s");
    await page.eval("window.skew = 35000");
    await page.waitFor("!document.querySelector('#move-bar .mv-bar')");
  });

  it("from the keyboard, the card moved keeps the focus: down twice in its column, then to another", async () => {
    const page = await openBoard();
    await page.eval(`${card("web-shop", "Coupon field")}.focus()`);
    // «Move to…» opens on its first destination: Waiting on you, In progress, then Up (when it can) and Down.
    const step = async (tabs: number, order: string[]) => {
      await enter(page);
      await page.waitFor(arrived("board-move"));
      for (let i = 0; i < tabs; i++) await page.press("Tab");
      assert.equal(await page.eval("document.activeElement.textContent"), "Down");
      await enter(page);
      await page.waitFor(`${titles("todo", "web-shop")}.join('|') === ${JSON.stringify(order.join("|"))}`);
      assert.deepEqual(await focused(page), ["Todo", "Coupon field"]);
    };
    const img = '<img src=x onerror="window.pwned=1"> & <b>bold</b>';
    await step(2, ["Saved cards", "Coupon field", img]);
    await step(3, ["Saved cards", img, "Coupon field"]);
    await enter(page);
    await page.waitFor(arrived("board-move"));
    await page.press("Tab");
    assert.equal(await page.eval("document.activeElement.querySelector('b')?.textContent"), "In progress");
    await enter(page);
    await page.waitFor(`${titles("doing", "web-shop")}.includes('Coupon field')`);
    assert.deepEqual(await focused(page), ["Doing", "Coupon field"]);
    assert.deepEqual((await moves(page)).map((m) => m.body), [
      { card: "Coupon field", from: "Todo", to: "Todo", before: img },
      { card: "Coupon field", from: "Todo", to: "Todo" },
      { card: "Coupon field", from: "Todo", to: "Doing" },
    ]);
  });

  it("names, on a folded project's line, a session at work without a card when its In progress holds nothing else", async () => {
    // Its only card In progress back in To do.
    fs.writeFileSync(path.join(root, "docs-site", "board.md"), DOCS_BOARD.replace(/## Doing\n[^]*?\n\n/, "## Doing\n\n").replace("## Todo\n", "## Todo\n- Search over the guides\n"));
    store.upsertSession({ id: "demo-docs-nc", provider: "Test", project: { name: "docs-site", dir: "/home/demo/Projects/docs-site" }, title: "typo sweep", state: "working" });
    store.updateSession("demo-docs-nc", (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
    const page = await openBoard();
    await page.waitFor(`${group("doing", "docs-site")}?.querySelector('.pv-card.nocard')`);
    await page.eval(`${group("doing", "docs-site")}.querySelector('.pv-gl').click()`);
    await page.waitFor(`${group("doing", "docs-site")}?.classList.contains('folded')`);
    assert.equal(await page.eval(`${group("doing", "docs-site")}.querySelector('.pv-fold-t').textContent`), "typo sweep is working without a card");
  });
});
