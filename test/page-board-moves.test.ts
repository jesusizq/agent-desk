// The page in a real headless Chrome, over the demo store and the Projects mock's boards: the developer's edits
// of a board. Moving cards (a drag on a computer, «Move to…» from the keyboard or a phone's ⋯), the bar that says
// what moved with its Undo, the Waiting window, what stops a move, and a session at work without a card; then
// To do as a list, quick add from «+ Add», «Delete» in a card's window, and Done folded to its latest with its
// archive: «Archive» in a Done card's window, the archive's list and its «Restore».
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { tempHome, withoutIds } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, browser, DRAWN, fetchNow, loggedErrors, openCard, openWindowMenu, pages, RECORD, setupPage, SKIP, STILL, store, base, takeErrors } from "./page-harness.ts";
import { type Page } from "./browser.ts";
import { BoardMoves } from "../src/server/board-moves.ts";

const KEY = "agent-desk:projects";
/** The project last added to, kept beside the projects chosen. */
const ADDED_KEY = `${KEY}:added`;
/** A board card, as the page marks it. */
const card = (project: string, title: string) => `document.querySelector('.pv-board .pv-card[data-project="${project}"][data-title=${JSON.stringify(title).replaceAll('"', '\\"')}]')`;
/** A project's group in a column. */
const group = (column: string, project: string) => `[...document.querySelectorAll('.pv-${column} > .pv-g')].find((g) => g.dataset.key === 'g-${project}')`;
/** The titles of a project's cards in a column, in the order drawn. */
const titles = (column: string, project: string) => `[...(${group(column, project)}?.querySelectorAll('.pv-card[data-title]') ?? [])].map((c) => c.dataset.title)`;
const barText = "(document.querySelector('#move-bar .mv-bar')?.textContent ?? '')";
/** The moves and undos the page posted, each its route and body. */
const posted = "window.moves";

describe("page: the developer's edits of a board", SKIP, () => {
  afterEach(async () => {
    const page = pages.at(-1);
    if (page) await page.eval(`localStorage.removeItem('${KEY}'); localStorage.removeItem('${ADDED_KEY}')`);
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
  /** Every card line of a board text ends in the id the first write gave it (before its lock). */
  const everyCardHasId = (text: string) => text.split("\n").filter((l) => l.startsWith("- ")).every((l) => / #[0-9a-f]{6}(?: \[lock\] \S+)?$/.test(l));
  /** The id the board's first write gave the card titled `title` (none before: the fixtures are written by hand). */
  const idOf = (title: string) => {
    const line = shopFile().split("\n").find((l) => l.startsWith(`- ${title} #`));
    const id = line?.slice(title.length + 4, title.length + 10);
    assert.ok(id !== undefined && /^[0-9a-f]{6}$/.test(id), `${title} has an id on the board: ${line}`);
    return id;
  };
  /** The cards of a column of the web shop's file, in order. */
  const inFile = (column: string) => (withoutIds(shopFile()).split(`## ${column}\n`)[1] ?? "").split("\n## ")[0]!.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).replace(/ \[lock\].*/, ""));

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
  /**
   * Stops the page's clock until `unpinClock`: an edit's Undo counts down from when the edit left, so the
   * seconds it shows then lose only what `window.skew` moves, never how long a loaded desk took to answer.
   */
  const pinClock = (page: Page) => page.eval("window.pinned = window.realNow()");
  const unpinClock = (page: Page) => page.eval("window.pinned = undefined");
  /** Lets every read of the state held go on, and no more are held. */
  const letStatesGo = (page: Page) => page.eval("window.holdState = false; for (const go of window.heldStates.splice(0)) go()");
  /** Enter as a keyboard types it, with its character: a button's click and a form's submit follow only that one. */
  const enter = async (page: Page) => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
  };
  const focused = (page: Page) => page.eval<[string | undefined, string | undefined]>("[document.activeElement?.dataset.column, document.activeElement?.dataset.title]");
  /** Keeps what the page sends to the desk's error log from now on (loggedErrors), for `logged` to read. */
  const keepLog = (page: Page) => page.eval(loggedErrors(""));
  /** What the page sent to the desk's error log since `keepLog`, what still gathered sent first, as a page going away sends it. */
  const logged = (page: Page) => page.eval<string[]>(`(dispatchEvent(new Event("pagehide")), window.logged)`);

  it("drags a card to another column: its project outlined, the others dimmed, the board drawn as written, and the bar says who is told", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3), true);
    await page.waitFor("document.querySelector('.mv-ins')");
    assert.ok(await page.eval(`${card("web-shop", "Stripe webhooks")}.classList.contains('mv-lifted')`), "its old place dotted");
    assert.ok(await page.eval(`${group("todo", "web-shop")}.classList.contains('mv-over')`), "the column it would land in");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('.pv-g.mv-slot')].map((g) => g.closest('.pv-col').dataset.column)`), ["Waiting", "Doing", "Todo", "Done"], "its project outlined in every column");
    assert.ok(await page.eval(`${group("todo", "invoices-api")}.classList.contains('mv-dim')`), "another project dimmed");
    await pinClock(page);
    await page.release(await inside(page, group("todo", "web-shop"), -3)());
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/move", body: { card: "Stripe webhooks", from: "Doing", to: "Todo" } }]);
    assert.equal(await page.eval(barText), 'Moved "Stripe webhooks" to To do. payment webhooks is told to stop and release it.Undo30 s');
    await unpinClock(page);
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

  it("drags a card by the line of what its session does, which a drag does not unfold; a click there unfolds it", async () => {
    const page = await openBoard();
    const fold = `${card("web-shop", "Stripe webhooks")}?.querySelector('.st-fold')`;
    await page.waitFor(fold);
    assert.equal(await page.eval(`${fold}.getAttribute('aria-expanded')`), "false");
    await drag(page, fold, inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    assert.equal(inFile("Todo").at(-1), "Stripe webhooks", "moved");
    // Back In progress, its line is drawn as it was: the click the drop ends with did not unfold it.
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in') && ${fold}`);
    assert.equal(await page.eval(`${fold}.getAttribute('aria-expanded')`), "false");
    await page.clickAt(...(await page.centre(fold)));
    await page.waitFor(`${fold}.getAttribute('aria-expanded') === 'true'`);
    assert.equal((await moves(page)).length, 2, "a click moves nothing: only the move and its undo were sent");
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
    // A blank other than an ASCII space is text to send, for the desk to name: it never just leaves the button off.
    await page.type("\u{3000}");
    assert.ok(!(await page.eval("document.querySelector('#board-waits button[type=submit]').disabled")), "U+3000 is no empty line");
    await page.eval("(() => { const b = document.getElementById('mv-why'); b.value = ' \\t'; b.dispatchEvent(new Event('input', { bubbles: true })); })()");
    assert.ok(await page.eval("document.querySelector('#board-waits button[type=submit]').disabled"), "ASCII blanks alone are");
    await page.eval("(() => { const b = document.getElementById('mv-why'); b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true })); })()");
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
    await page.waitFor(`[...${group("waiting", "web-shop")}.querySelectorAll('.pv-card')].some((c) => c.querySelector('.pv-line')?.textContent === "the client's test keys")`);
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

  it("says the session the desk told of a move: one it released the card from, which has not read it yet", async () => {
    new BoardMoves(store).edit("move", "web-shop", { card: "Stripe webhooks", from: "Doing", to: "Todo" });
    try {
      const page = await openBoard();
      await page.eval(`${card("web-shop", "Stripe webhooks")}.focus()`);
      await page.press("Enter");
      await page.waitFor(arrived("board-move"));
      await page.click("#board-move .mv-row", "Done");
      await page.waitFor(`${barText}.includes('Moved')`);
      assert.deepEqual((await moves(page)).map((m) => m.body), [{ id: idOf("Stripe webhooks"), from: "Todo", to: "Done" }]);
      assert.match(await page.eval<string>(barText), /^Moved "Stripe webhooks" to Done\. payment webhooks is told it is finished and released\.( It reads it after your answer\.)?Undo\d+ s$/);
    } finally {
      store.takeNotices("demo-pagos", undefined, []);
    }
  });

  it("moves a focused card from the keyboard: Enter opens «Move to…» by the card", async () => {
    const page = await openBoard();
    await page.eval(`${card("web-shop", "Saved cards")}.focus()`);
    await page.press("Enter");
    await page.waitFor(arrived("board-move"));
    assert.ok(await page.eval("document.getElementById('board-move').classList.contains('anchored')"), "a menu by the card on a computer");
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
    assert.ok(!(await page.eval("document.getElementById('board-move').classList.contains('anchored')")), "a sheet from the bottom");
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
    assert.deepEqual((await moves(page)).at(-1)?.body, { id: idOf("Stripe webhooks"), from: "Doing", to: "Todo" }, "by the id the first move's write gave it");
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
    await page.waitFor(`${titles("done", "web-shop")}.join() === 'Saved cards,Price formatting per locale,Remove the old cart drawer (4f2a9c1)'`);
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

  it("an undo written whose session was not told is drawn undone, saying who to tell, with no Undo left", async () => {
    const page = await openBoard();
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("done", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Undo')`);
    // The holder's notice of the move cannot be taken back: the undo is written, its session not told.
    const folders = fs.readdirSync(store.paths.noticesDir).map((d) => path.join(store.paths.noticesDir, d));
    for (const f of folders) fs.chmodSync(f, 0o500);
    try {
      await page.click("#move-bar .mv-act", "Undo");
      await page.waitFor(`${barText}.includes('back in')`);
    } finally {
      for (const f of folders) fs.chmodSync(f, 0o700);
    }
    assert.equal(await page.eval(barText), '"Stripe webhooks" is back in In progress. It stands, but payment webhooks was not told: tell it in its terminal.');
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot') && !document.querySelector('#move-bar .mv-act')"), "calm, nothing to click but dismiss");
    await page.eval("window.skew = 7000; new Promise((r) => setTimeout(r, 1500))");
    assert.match(await page.eval<string>(barText), /payment webhooks was not told/, "past an undo's 6 s, who to tell is still said");
    assert.deepEqual(inFile("Doing"), ["Order summary beside the cart", "Stripe webhooks", "Cart rebase on the new summary"]);
    await page.waitFor(`${titles("doing", "web-shop")}.includes('Stripe webhooks')`);
    assert.deepEqual((await moves(page)).map((m) => m.route.split("/").at(-1)), ["move", "undo"]);
    assert.equal((await takeErrors(page, "500", 1)).length, 1, "the browser's line of the request the desk failed");
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/web-shop\/undo.*board\.md was written/, "kept in the desk's errors by the desk, not the page");
  });

  it("names two cards of one title, and keeps the Undo of a move written whose session was not told, or whose record was not finished", async () => {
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
    // An id on two cards: no redraw settles it, so the bar says the desk's reason, not that the board changed.
    const twice = "#5e1f0a is on two cards of web-shop's board (lines 12 and 30): the developer chooses on the desk which keeps it. Name the card by its title meanwhile.";
    await stub(page, { status: 409, body: { error: twice, twin: { id: "5e1f0a", lines: [12, 30] } } });
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes("two cards")`);
    assert.equal(await page.eval(barText), `"Stripe webhooks" was not moved. ${twice}`);
    await page.click("#move-bar .mv-close");
    const board = { project: "web-shop", exists: true, title: "web-shop", columns: [{ name: "Doing", cards: [{ title: "Coupon field", subtasks: [], links: [], notes: [] }] }, { name: "Waiting", cards: [] }, { name: "Todo", cards: [] }, { name: "Done", cards: [] }] };
    const todo = (...titles: string[]) => board.columns.map((c) => (c.name === "Todo" ? { ...c, cards: titles.map((title) => ({ title, subtasks: [], links: [], notes: [] })) } : c));
    await stub(page, { status: 500, body: { error: "the session holding it was not told of the move", token: "a".repeat(32), board: { ...board, columns: todo("Stripe webhooks", "Saved cards") } } });
    await pinClock(page);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("todo", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.equal(await page.eval(barText), 'Moved "Stripe webhooks" to To do. It stands, but payment webhooks was not told: tell it in its terminal.Undo30 s');
    await unpinClock(page);
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot')"));
    await page.click("#move-bar .mv-close");
    // A card no session holds: nobody to tell, so what failed after the write is its record.
    await stub(page, { status: 500, body: { error: "board.md was written, but its line in history.jsonl could not be", token: "b".repeat(32), board } });
    await pinClock(page);
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.equal(await page.eval(barText), 'Moved "Saved cards" to In progress. It stands, but the desk could not finish recording it: see its errors.Undo30 s');
    await unpinClock(page);
  });

  /** The web shop's board as a hand left it: some cards with an id, the others without one yet. */
  const MIXED = SHOP_BOARD.replace("- Saved cards\n", "- Saved cards #5a7e0c\n")
    .replace("<b>bold</b>\n", "<b>bold</b> #c0de42\n")
    .replace("- Price formatting per locale\n", "- Price formatting per locale #9d0c3e\n")
    .replace("- Stripe webhooks [lock]", "- Stripe webhooks #5e1f0a [lock]");
  const writeShop = (text: string) => fs.writeFileSync(path.join(root, "web-shop", "board.md"), text);
  /** Steps a card Up or Down in its column from «Move to…», opened from the keyboard. */
  const step = async (page: Page, title: string, way: "Up" | "Down") => {
    await page.eval(`${card("web-shop", title)}.focus()`);
    await page.press("Enter");
    await page.waitFor(arrived("board-move"));
    await page.click("#board-move .mv-ud button", way);
  };

  it("names a card by its id once it has one, by its exact title while it has none: a move and its place, a delete, an archive", async () => {
    writeShop(MIXED);
    const page = await openBoard();
    // Busy, every one: nothing written, so no card is given an id meanwhile.
    const busy = { status: 503, body: { error: "the board is being written by another command; try again" } };
    const sent = async (n: number) => {
      await page.waitFor(`window.moves.length === ${n} && ${barText}.includes('busy')`);
      await page.click("#move-bar .mv-close");
    };
    await stub(page, busy, busy, busy, busy);
    const img = '<img src=x onerror="window.pwned=1"> & <b>bold</b>';
    await step(page, "Saved cards", "Up");
    await sent(1);
    await step(page, img, "Up");
    await sent(2);
    await step(page, "Coupon field", "Down");
    await sent(3);
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await sent(4);
    assert.deepEqual((await moves(page)).map((m) => m.body), [
      { id: "5a7e0c", from: "Todo", to: "Todo", before: "Coupon field" },
      { id: "c0de42", from: "Todo", to: "Todo", beforeId: "5a7e0c" },
      { card: "Coupon field", from: "Todo", to: "Todo", beforeId: "c0de42" },
      { id: "5a7e0c", from: "Todo", to: "Doing" },
    ]);
    assert.equal(await page.eval(`${card("web-shop", img)}.dataset.card`), "id:c0de42");
    assert.equal(await page.eval(`${card("web-shop", "Coupon field")}.dataset.card`), "title:Coupon field");
    await stub(page, busy, busy, busy, busy);
    for (const [i, [title, del]] of ([["Saved cards", true], ["Coupon field", true], ["Price formatting per locale", false], ["Remove the old cart drawer (4f2a9c1)", false]] as const).entries()) {
      await openCard(page, title);
      await openWindowMenu(page);
      await page.click(`#session .win-acts ${del ? ".win-del" : ".win-arch"}`);
      await sent(5 + i);
    }
    assert.deepEqual((await moves(page)).slice(4), [
      { route: "/api/boards/web-shop/delete", body: { id: "5a7e0c", from: "Todo" } },
      { route: "/api/boards/web-shop/delete", body: { card: "Coupon field", from: "Todo" } },
      { route: "/api/boards/web-shop/archive", body: { id: "9d0c3e", from: "Done" } },
      { route: "/api/boards/web-shop/archive", body: { card: "Remove the old cart drawer (4f2a9c1)", from: "Done" } },
    ]);
    assert.equal(withoutIds(shopFile()), SHOP_BOARD, "nothing written");
    // Two cards of one title: one with an id is named by it, so a refusal of its move never blames its twin.
    writeShop(MIXED.replace("- Coupon field\n", "- Saved cards\n"));
    await fetchNow(page);
    await page.waitFor(`document.querySelectorAll('.pv-card[data-title="Saved cards"]').length === 2`);
    await stub(page, { status: 400, body: { error: "card: must not be empty" } });
    await page.eval(`document.querySelector('.pv-card[data-card="id:5a7e0c"]').focus()`);
    await page.press("Enter");
    await page.waitFor(arrived("board-move"));
    await page.click("#board-move .mv-row", "Done");
    await page.waitFor(`${barText}.includes("Couldn't")`);
    assert.equal(await page.eval(barText), `Couldn't move "Saved cards". card: must not be empty`);
    assert.deepEqual((await moves(page)).at(-1)?.body, { id: "5a7e0c", from: "Todo", to: "Done" });
  });

  it("keeps a card renamed by its id: its window stays open on it, its element on the board, and a drag holding it drops it", async () => {
    writeShop(MIXED);
    const page = await openBoard();
    const renamed = (title: string) => MIXED.replace("- Saved cards #5a7e0c", `- ${title} #5a7e0c`);
    const onBoard = `document.querySelector('.pv-card[data-card="id:5a7e0c"]')`;
    await openCard(page, "Saved cards");
    await page.eval(`document.querySelector('#session .win-card').kept = true; ${onBoard}.kept = true`);
    writeShop(renamed("Saved payment cards"));
    await fetchNow(page);
    await page.waitFor(`document.querySelector('#session h3')?.textContent.startsWith('Saved payment cards') && ${onBoard}.dataset.title === 'Saved payment cards'`);
    assert.ok(await page.eval("document.getElementById('session').open"), "the window still open");
    assert.ok(await page.eval("document.querySelector('#session .win-card').kept === true"), "on the same card's part");
    assert.ok(await page.eval(`${onBoard}.kept === true`), "the board kept the card's element");
    await page.eval("document.querySelector('#session .dclose').click()");
    // Renamed again while it is dragged: still held, and dropped by its id.
    const end = await drag(page, card("web-shop", "Saved payment cards"), inside(page, group("doing", "web-shop"), -3), true);
    await page.waitFor("document.querySelector('.mv-ins')");
    writeShop(renamed("Saved cards, renamed"));
    await fetchNow(page);
    await page.waitFor(`${onBoard}?.dataset.title === 'Saved cards, renamed'`);
    assert.ok(await page.eval(`${onBoard}.classList.contains('mv-lifted')`), "still lifted under its new title");
    await page.release(end);
    await page.waitFor(`${barText}.includes('Moved')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ id: "5a7e0c", from: "Todo", to: "Doing" }]);
    assert.match(await page.eval<string>(barText), /^Moved "Saved cards, renamed" to In progress\./);
    assert.equal(inFile("Doing").at(-1), "Saved cards, renamed");
  });

  it("still finds what a card waits for, written before it had an id: a new draft then goes under its id", async () => {
    const page = await openBoard();
    const draftKey = "document.querySelector('#board-waits input').dataset.draft";
    const textOf = (key: string) => page.eval<string>(`import("/drafts.js").then((m) => m.textOf(${JSON.stringify(key)}))`);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    assert.equal(await page.eval(draftKey), "waits-web-shop/Stripe webhooks", "a card with no id yet: by its title");
    await page.type("the client's test keys");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('board-waits').open && !document.querySelector('.mv-lifted')");
    // Another card's move: the write gives every card its id.
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor(`${barText}.includes('Moved') && ${card("web-shop", "Stripe webhooks")}?.dataset.card.startsWith('id:')`);
    const id = idOf("Stripe webhooks");
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    assert.equal(await page.eval(draftKey), "waits-web-shop/Stripe webhooks", "its draft written before, kept where it is");
    assert.equal(await page.eval("document.querySelector('#board-waits input').value"), "the client's test keys");
    await enter(page);
    await page.waitFor(`${barText}.includes('to Waiting')`);
    assert.deepEqual((await moves(page)).at(-1)?.body, { id, from: "Doing", to: "Waiting", waits: "the client's test keys" });
    assert.equal(await textOf("waits-web-shop/Stripe webhooks"), "", "on the board now: no longer a draft");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('back in') && ${titles("doing", "web-shop")}.includes('Stripe webhooks')`);
    await drag(page, card("web-shop", "Stripe webhooks"), inside(page, group("waiting", "web-shop"), -3));
    await page.waitFor(arrived("board-waits"));
    assert.equal(await page.eval(draftKey), `waits-web-shop#${id}`, "a new draft by its id");
    await page.type("staging keys");
    assert.equal(await textOf(`waits-web-shop#${id}`), "staging keys");
    await page.click("#board-waits button", "Cancel");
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
      { id: idOf("Stripe webhooks"), from: "Todo", to: "Done" },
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
    await pinClock(page);
    await drag(page, card("web-shop", "Saved cards"), inside(page, group("doing", "web-shop"), -3));
    await page.waitFor("window.held.length === 1");
    // The answer arrives 5 s after the move left.
    await page.eval("window.skew = 5000; window.held.shift()()");
    await page.waitFor(`${barText}.includes('Undo')`);
    assert.equal(await page.eval("document.querySelector('#move-bar .mv-left').textContent"), "25 s");
    await unpinClock(page);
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
      { id: idOf("Coupon field"), from: "Todo", to: "Todo" },
      { id: idOf("Coupon field"), from: "Todo", to: "Doing" },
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

  // ---------- To do as a list, and quick add ----------

  const LONG = "Migrate every checkout email template to the new renderer, the receipts and the abandoned cart reminders included, before the old one is switched off";
  const glowing = "[...document.querySelectorAll('.pv-board .pv-card.mv-flash')].map((c) => [c.dataset.project, c.dataset.column, c.dataset.title])";
  /** The quick-add line: its box, its project chip, its list of projects and the reason under it. */
  const add = {
    box: "document.querySelector('.pv-todo > .pv-add input')",
    focused: "document.activeElement === document.querySelector('.pv-todo > .pv-add input')",
    chip: "document.querySelector('.pv-add .pv-add-p')",
    listed: "[...document.querySelectorAll('.pv-add .pv-add-list button')].map((b) => b.textContent)",
    why: "(document.querySelector('.pv-add .pv-add-why')?.textContent ?? null)",
  };
  /** Presses «+ Add» of the To do column, and waits for its line to take the focus. */
  async function openAdd(page: Page): Promise<void> {
    await page.click(".pv-todo > .pv-ch .pv-add-open");
    await page.waitFor(add.focused);
  }
  const chooseProject = async (page: Page, name: string) => {
    await page.eval(`document.querySelector('#projects button[data-key="${name}"]').click()`);
    await page.waitFor(`document.querySelector('.pv-ph[data-key="ph-${name}"]')`);
  };

  it("draws To do as a list: one line a card, numbered in its project, the title cut and whole in its tooltip and its window", async () => {
    fs.writeFileSync(path.join(root, "docs-site", "board.md"), DOCS_BOARD.replace("- Versioned docs for 2.x\n", `- ${LONG}\n`).replace("Dark mode for code blocks", "Dark mode"));
    const page = await openBoard();
    const lines = (project: string) =>
      page.eval<{ n: string; title: string; tip: string | null; lines: number; cut: boolean }[]>(`[...(${group("todo", project)}).querySelectorAll('.pv-card')].map((c) => {
        const t = c.querySelector('.pv-tt');
        return { n: c.querySelector('.pv-n').textContent, title: t.textContent, tip: t.getAttribute('title'), lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)), cut: t.scrollWidth > t.clientWidth };
      })`);
    assert.deepEqual(await lines("docs-site"), [
      { n: "1", title: "Dark mode", tip: "Dark mode", lines: 1, cut: false },
      { n: "2", title: LONG, tip: LONG, lines: 1, cut: true },
      { n: "3", title: "Broken links check", tip: "Broken links check", lines: 1, cut: false },
    ]);
    // Each project counts its own; a title is text, whatever it holds.
    const img = '<img src=x onerror="window.pwned=1"> & <b>bold</b>';
    assert.deepEqual((await lines("web-shop")).map((l) => [l.n, l.title]), [["1", "Coupon field"], ["2", "Saved cards"], ["3", img]]);
    assert.equal(await page.eval("window.pwned"), undefined);
    assert.equal(await page.eval(`${card("web-shop", "Coupon field")}.querySelector('.st-prog').textContent`), "1/2", "its subtasks beside it");
    const heights = await page.eval<number[]>("[...document.querySelectorAll('.pv-todo .pv-card')].map((c) => Math.round(c.getBoundingClientRect().height))");
    assert.equal(new Set(heights).size, 1, `every card as high as one line: ${heights.join()}`);
    assert.ok(await page.eval("[...document.querySelectorAll('.pv-col:not(.pv-todo) .pv-card')].every((c) => !c.querySelector('.pv-n') && !c.classList.contains('listed'))"), "only To do");
    await openCard(page, LONG);
    assert.equal(await page.eval("document.querySelector('#session h3 > span').textContent"), LONG, "whole in its window");
  });

  it("«+ Add» opens one line at the top of To do, focused: Enter adds the card to the end of its project's To do, glowing, and the line stays, empty, for the next", async () => {
    const page = await openBoard();
    assert.equal(await page.eval("document.querySelector('.pv-add')"), null, "closed until asked");
    await openAdd(page);
    assert.ok(await page.eval("document.querySelector('.pv-todo > .pv-ch').nextElementSibling === document.querySelector('.pv-todo > .pv-add')"), "at the top of To do, over its cards");
    // With every project shown, a chip says which one it adds to: the first, with none added to yet.
    assert.equal(await page.eval(`${add.chip}.textContent`), "docs-site");
    await page.click(".pv-add .pv-add-p");
    assert.deepEqual(await page.eval(add.listed), ["docs-site", "invoices-api", "web-shop"]);
    await page.click(".pv-add .pv-add-list button", "web-shop");
    await page.waitFor(`${add.chip}.textContent === 'web-shop' && !document.querySelector('.pv-add-list') && ${add.focused}`);
    await page.type("  Gift cards ");
    await pinClock(page);
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/add", body: { title: "Gift cards" } }]);
    assert.equal(await page.eval(barText), 'Added "Gift cards" to To do. Undo30 s');
    await unpinClock(page);
    assert.equal(await page.eval(`${titles("todo", "web-shop")}.at(-1)`), "Gift cards", "last in its project");
    assert.equal(inFile("Todo").at(-1), "Gift cards");
    assert.deepEqual(await page.eval(glowing), [["web-shop", "Todo", "Gift cards"]]);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.focused}]`), ["", true], "open and empty for the next");
    await page.type("Wishlist");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Wishlist')`);
    assert.deepEqual(inFile("Todo").slice(-2), ["Gift cards", "Wishlist"]);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.focused}]`), ["", true]);
    // Its Undo, as a move's: the card leaves the board. Pressed outside the line, which closes.
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('off the board')`);
    assert.equal(await page.eval(barText), '"Wishlist" is off the board again. ');
    assert.equal(inFile("Todo").at(-1), "Gift cards");
    assert.equal((await moves(page)).at(-1)?.route, "/api/boards/web-shop/undo");
    assert.equal(await page.eval("document.querySelector('.pv-add')"), null);
    // Opened again, it starts on the project last added to, which its list names.
    await openAdd(page);
    assert.equal(await page.eval(`${add.chip}.textContent`), "web-shop");
    await page.click(".pv-add .pv-add-p");
    assert.deepEqual(await page.eval(add.listed), ["docs-site", "invoices-api", "web-shoplast used"]);
  });

  it("Escape or a press outside closes the line and what it held; an empty title adds nothing", async () => {
    const page = await openBoard();
    await openAdd(page);
    await page.press("Enter");
    await page.type("   ");
    await page.press("Enter");
    assert.ok(await page.eval(add.focused), "still open");
    await page.type("Half typed");
    // Its list open, Escape closes the list first.
    await page.click(".pv-add .pv-add-p");
    await page.waitFor("document.querySelector('.pv-add-list')");
    await page.press("Escape");
    await page.waitFor(`!document.querySelector('.pv-add-list') && ${add.focused}`);
    assert.equal(await page.eval(`${add.box}.value`), "   Half typed");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.pv-add')");
    assert.ok(await page.eval("document.activeElement === document.querySelector('.pv-todo > .pv-ch .pv-add-open')"), "the focus back on «+ Add»");
    await openAdd(page);
    assert.equal(await page.eval(`${add.box}.value`), "", "what it held was dropped");
    await page.type("Half typed again");
    // A press on its own «+ Add» keeps the line and what it holds; one anywhere else closes it.
    await page.click(".pv-todo > .pv-ch .pv-add-open");
    assert.equal(await page.eval(`${add.focused} && ${add.box}.value`), "Half typed again");
    await page.click(".top .brand");
    await page.waitFor("!document.querySelector('.pv-add')");
    assert.deepEqual(await moves(page), [], "nothing was sent");
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
  });

  it("the line's list of projects closes once the developer is past it: its box pressed, or the focus tabbed on to it", async () => {
    const page = await openBoard();
    await openAdd(page);
    const listOpen = "document.querySelector('.pv-add .pv-add-list') !== null";
    await page.click(".pv-add .pv-add-p");
    await page.waitFor(listOpen);
    await page.click(".pv-todo > .pv-add input");
    await page.waitFor(`!(${listOpen}) && ${add.focused}`);
    // The same where a pressed button takes no focus (Safari), so the box had it all along: the chip clicked without a press.
    await page.eval(`${add.chip}.click()`);
    await page.waitFor(`${listOpen} && ${add.focused}`);
    await page.click(".pv-todo > .pv-add input");
    await page.waitFor(`!(${listOpen}) && ${add.focused}`);
    await page.click(".pv-add .pv-add-p");
    await page.waitFor(listOpen);
    // From its chip, through its three projects, to the box.
    for (let i = 0; i < 3; i++) await page.press("Tab");
    assert.deepEqual(await page.eval(`[${listOpen}, document.activeElement.textContent]`), [true, "web-shop"], "open while the focus is in it");
    await page.press("Tab");
    await page.waitFor(`!(${listOpen}) && ${add.focused}`);
    assert.equal(await page.eval(`${add.chip}.textContent`), "docs-site", "none was picked");
  });

  it("a title a card has is refused under the line, which keeps what was typed; with a project chosen, no chip, and its header adds to it", async () => {
    const page = await openBoard();
    await chooseProject(page, "web-shop");
    await page.click('.pv-ph[data-key="ph-web-shop"] .pv-add-open');
    await page.waitFor(add.focused);
    assert.equal(await page.eval(add.chip), null, "one project to add to: no chip");
    await keepLog(page);
    await page.type("saved CARDS");
    await page.press("Enter");
    await page.waitFor(`${add.why} !== null`);
    // The desk's own refusal: the browser logs its failed request.
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.equal(await page.eval(add.why), "A card with this title is already on the board");
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.focused}, ${add.box}.getAttribute('aria-invalid'), document.getElementById(${add.box}.getAttribute('aria-describedby')).textContent]`), ["saved CARDS", true, "true", "A card with this title is already on the board"]);
    assert.ok(await page.eval("document.querySelector('.pv-add .pv-add-f.bad') && !document.querySelector('#move-bar .mv-bar')"), "said under the line, not on the bar");
    assert.deepEqual(await logged(page), [], "said in place: not kept in the desk's errors");
    assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
    // Typed on, the title is another: its reason leaves, and Enter adds it.
    await page.type(" on file");
    await page.waitFor(`${add.why} === null`);
    assert.equal(await page.eval("document.querySelector('.pv-add .pv-add-f.bad')"), null);
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.equal(inFile("Todo").at(-1), "saved CARDS on file");
    // A blank other than an ASCII space at an end is sent as typed, for the desk to name, never dropped unseen.
    await page.type("\u{3000}Gift cards\u{00A0}");
    await page.press("Enter");
    await page.waitFor(`${add.why} !== null`);
    assert.match(await page.eval<string>(add.why), /^title: one line of visible text, but character 1 is U\+3000, /);
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.equal(inFile("Todo").at(-1), "saved CARDS on file");
    await page.eval(`${add.box}.value = ''; ${add.box}.dispatchEvent(new Event('input', { bubbles: true }))`);
    await page.waitFor(`${add.why} === null`);
    // A title that is no card's: the desk's reason, as text.
    await stub(page, { status: 422, body: { error: 'title: ends in "[lock]" (and a word), <b>reword</b> it' } });
    await page.type("Gift cards [lock] s2");
    await page.press("Enter");
    await page.waitFor(`${add.why} !== null`);
    assert.equal(await page.eval(add.why), 'title: ends in "[lock]" (and a word), <b>reword</b> it');
    assert.equal(await page.eval("document.querySelector('.pv-add-why').children.length"), 0, "plain text");
    assert.equal(await page.eval(`${add.box}.value`), "Gift cards [lock] s2");
    assert.deepEqual(await logged(page), [], "whatever the reason, as a title a card has");
    // A body the desk could not read is no refusal of the title: the bar says it, and it is kept in the desk's errors.
    await stub(page, { status: 400, body: { error: "title: expected text, got a list" } });
    await page.type("!");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes("Couldn't add")`);
    assert.equal(await page.eval(barText), `Couldn't add "Gift cards [lock] s2!". title: expected text, got a list`);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.why}]`), ["Gift cards [lock] s2!", null]);
    assert.deepEqual(await logged(page), ["POST /api/boards/web-shop/add: the desk answered 400: title: expected text, got a list"]);
  });

  it("a title the desk refuses once the line no longer holds it is said on the bar: the line closed, or typed on", async () => {
    const page = await openBoard();
    await openAdd(page);
    /** Types `title`, a card of the docs' board, and enters it, the desk's answer held. */
    const enterHeld = async (title: string) => {
      await stub(page, { hold: true });
      await page.type(title);
      await page.press("Enter");
      await page.waitFor("window.held.length === 1");
    };
    await enterHeld("Broken links check");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.pv-add')");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes("Couldn't add")`);
    assert.equal((await takeErrors(page, "422", 1)).length, 1, "the desk's own refusal");
    assert.equal(await page.eval(barText), `Couldn't add "Broken links check". a card titled "Broken links check" is already in Todo; a title names one card`);
    assert.equal(await page.eval("document.querySelector('.pv-add')"), null, "the line stays closed");
    // Typed on while the desk answered: the reason is of another title than the line holds.
    await openAdd(page);
    await enterHeld("Broken links check");
    await page.type(" twice");
    await page.eval("document.querySelector('#move-bar .mv-close').click()");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes("Couldn't add")`);
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.why}, ${add.box}.getAttribute('aria-invalid')]`), ["Broken links check twice", null, null]);
  });

  it("Enter never sends one title twice while the desk answers, and the line is emptied only if it still holds the title added", async () => {
    const page = await openBoard();
    await openAdd(page);
    await stub(page, { hold: true });
    await page.type("Gift cards");
    await pinClock(page);
    await page.press("Enter");
    await page.waitFor("window.held.length === 1 && document.querySelector('.pv-add[aria-busy]')");
    await page.press("Enter");
    await page.press("Enter");
    assert.equal((await moves(page)).length, 1, "on its way: not sent again");
    await page.type(" for the docs");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.equal(await page.eval(barText), 'Added "Gift cards" to To do. Undo30 s');
    await unpinClock(page);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.focused}]`), ["Gift cards for the docs", true], "typed on meanwhile: kept");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('for the docs')`);
    assert.deepEqual((await moves(page)).map((m) => m.body), [{ title: "Gift cards" }, { title: "Gift cards for the docs" }]);
    assert.equal(await page.eval(`${add.box}.value`), "");
  });

  it("opens on the first project to add to when the one last added to is no longer offered", async () => {
    const page = await openBoard();
    await page.eval(`localStorage.setItem('${ADDED_KEY}', 'a-project-gone')`);
    await openAdd(page);
    assert.equal(await page.eval(`${add.chip}.textContent`), "docs-site");
    await page.click(".pv-add .pv-add-p");
    assert.deepEqual(await page.eval(add.listed), ["docs-site", "invoices-api", "web-shop"], "none marked as last used");
  });

  it("with two projects chosen, each header's «+ Add» opens the line on its project, kept through what is typed; a project whose board cannot be read offers none", async () => {
    fs.writeFileSync(path.join(root, "docs-site", "board.md"), "- a card before any column\n");
    const page = await openBoard();
    assert.ok(await page.eval(`document.querySelector('#projects button[data-key="docs-site"]')`), "a project of the desk");
    await openAdd(page);
    await page.click(".pv-add .pv-add-p");
    assert.deepEqual(await page.eval(add.listed), ["invoices-api", "web-shop"], "only the projects whose board is there to add to");
    await page.press("Escape");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.pv-add')");
    await chooseProject(page, "invoices-api");
    await chooseProject(page, "web-shop");
    await page.click('.pv-ph[data-key="ph-web-shop"] .pv-add-open');
    await page.waitFor(`${add.focused} && ${add.chip}.textContent === 'web-shop'`);
    await page.type("Gift cards");
    await page.click('.pv-ph[data-key="ph-invoices-api"] .pv-add-open');
    await page.waitFor(`${add.focused} && ${add.chip}.textContent === 'invoices-api'`);
    assert.equal(await page.eval(`${add.box}.value`), "Gift cards", "the same line, on the other project");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.deepEqual((await moves(page)).map((m) => m.route), ["/api/boards/invoices-api/add"]);
    assert.equal(await page.eval(`${titles("todo", "invoices-api")}.at(-1)`), "Gift cards");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.pv-add')");
    assert.ok(await page.eval(`document.activeElement === document.querySelector('.pv-ph[data-key="ph-invoices-api"] .pv-add-open')`), "the focus back on the «+ Add» that opened the line, its project's");
    await chooseProject(page, "docs-site");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('.pv-ph')].filter((p) => p.querySelector('.pv-add-open')).map((p) => p.dataset.key)`), ["ph-invoices-api", "ph-web-shop"]);
  });

  it("an add the desk could not make says so on the bar, with Try again when its board was busy, and the line keeps the title", async () => {
    const page = await openBoard();
    await openAdd(page);
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } });
    await page.type("Gift cards");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('busy')`);
    assert.equal(await page.eval(barText), `docs-site's board is busy: a session is writing it. "Gift cards" was not added.Try again`);
    assert.deepEqual(await page.eval(`[${add.box}.value, ${add.why}]`), ["Gift cards", null]);
    const board = { project: "docs-site", exists: true, title: "docs-site", columns: [{ name: "Doing", cards: [] }, { name: "Waiting", cards: [] }, { name: "Todo", cards: [{ title: "Gift cards", subtasks: [], links: [], notes: [] }] }, { name: "Done", cards: [] }] };
    await stub(page, { status: 500, body: { error: "board.md was written, but its line in history.jsonl could not be", token: "a".repeat(32), board } });
    // The same title goes again once the desk's refusal of it has settled: Enter never sends one twice.
    await page.waitFor("!document.querySelector('.pv-add[aria-busy]')");
    await pinClock(page);
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.equal(await page.eval(barText), 'Added "Gift cards" to To do. It stands, but the desk could not finish recording it: see its errors.Undo30 s');
    await unpinClock(page);
    assert.equal(await page.eval(`${add.box}.value`), "", "written: the line is empty again");
  });

  // ---------- Delete ----------

  const del = "document.querySelector('#session .win-acts .win-del')";

  it("«Delete» in a card's window deletes it at once: the window closes, the card leaves the board, and the bar's Undo puts it back where it was", async () => {
    const page = await openBoard();
    const before = shopFile();
    await openCard(page, "Saved cards");
    await openWindowMenu(page);
    assert.deepEqual(await page.eval(`[${del}.textContent, ${del}.disabled, document.querySelector('#session .win-held')]`), ["Delete", false, null]);
    await stub(page, { hold: true });
    await page.eval("window.holdState = true"); // the desk's answer lands first: the board it wrote is read after it
    await pinClock(page);
    await page.click("#session .win-acts .win-del");
    await page.waitFor("window.held.length === 1");
    assert.equal(await page.eval("document.getElementById('session').open"), false, "one click: no question, the window closed before the desk answers");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('Deleted')`);
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/delete", body: { card: "Saved cards", from: "Todo" } }]);
    assert.equal(await page.eval(barText), 'Deleted "Saved cards". No session held it: nobody is told.Undo30 s');
    await unpinClock(page);
    assert.equal(await page.eval(card("web-shop", "Saved cards")), null);
    assert.deepEqual(inFile("Todo"), ["Coupon field", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
    assert.deepEqual(await focused(page), ["Todo", '<img src=x onerror="window.pwned=1"> & <b>bold</b>'], "the focus on the card after it, not lost with its own");
    await letStatesGo(page);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('Back on the board')`);
    assert.equal(await page.eval(barText), 'Back on the board. "Saved cards" is where it was in To do.');
    assert.ok(everyCardHasId(shopFile()), "every card has an id");
    assert.equal(withoutIds(shopFile()), before, "the file as it was");
    assert.deepEqual(await page.eval(titles("todo", "web-shop")), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
    assert.deepEqual(await page.eval(glowing), [["web-shop", "Todo", "Saved cards"]]);
    assert.equal(await page.eval("document.querySelector('#move-bar .mv-act')"), null, "no second Undo");
    // In any column, a card whose session runs no more: In progress, held by one the desk does not know.
    await openCard(page, "Cart rebase on the new summary");
    await pinClock(page);
    await openWindowMenu(page);
    await page.click("#session .win-acts .win-del");
    await page.waitFor(`${barText}.includes('Cart rebase')`);
    assert.equal(await page.eval(barText), 'Deleted "Cart rebase on the new summary". No session held it: nobody is told.Undo30 s');
    await unpinClock(page);
    assert.deepEqual(inFile("Doing"), ["Order summary beside the cart", "Stripe webhooks"]);
  });

  it("«Delete» whose card the board read meanwhile already took off, still leaving as the desk's answer lands: the focus goes to the card after it", async () => {
    const page = await openBoard();
    await openCard(page, "Saved cards");
    await stub(page, { hold: true });
    await openWindowMenu(page);
    await page.click("#session .win-acts .win-del");
    await page.waitFor("window.held.length === 1");
    await page.send("Animation.enable");
    await page.send("Animation.setPlaybackRate", { playbackRate: 0.01 }); // its fold lasts long enough for the answer to land inside it
    try {
      await page.waitFor(`${card("web-shop", "Saved cards")}?.hasAttribute('data-leaving')`);
      await page.eval("window.held.shift()()");
      await page.waitFor(`${barText}.includes('Deleted')`);
    } finally {
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
    }
    await page.waitFor(`${card("web-shop", "Saved cards")} === null`);
    assert.deepEqual(await focused(page), ["Todo", '<img src=x onerror="window.pwned=1"> & <b>bold</b>'], "not on its own card, which cannot take it as it leaves");
  });

  it("a card's window closed as the board, changed meanwhile, takes its card off: the focus goes to the card after it, not to the one leaving", async () => {
    const page = await openBoard();
    await openCard(page, "Saved cards");
    await page.send("Animation.enable");
    await page.send("Animation.setPlaybackRate", { playbackRate: 0.01 }); // its fold lasts long enough for the window to close inside it
    try {
      fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("- Saved cards\n", ""));
      await page.waitFor(`${card("web-shop", "Saved cards")}?.hasAttribute('data-leaving')`);
      await page.press("Escape");
      await page.waitFor("!document.getElementById('session').open");
    } finally {
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
    }
    await page.waitFor(`${card("web-shop", "Saved cards")} === null`);
    assert.deepEqual(await focused(page), ["Todo", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
  });

  it("«Delete» is off on a card a running session holds, why in its tooltip and, where nothing hovers, beside it; the desk refuses one a session took meanwhile, and the bar says why", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("- Saved cards\n", "- Saved cards [lock] demo-late\n"));
    const page = await openBoard();
    await openCard(page, "Stripe webhooks");
    await openWindowMenu(page);
    const why = "A session is working on it";
    // Its tooltip and its description; written beside it too on this page, where nothing hovers (headless Chrome finds no pointer).
    const off = await page.eval(`(() => {
      const said = document.getElementById(${del}.getAttribute('aria-describedby'));
      return { disabled: ${del}.disabled, tip: ${del}.title, said: said.textContent, beside: said.matches('#session .win-held > small'), written: getComputedStyle(said).display !== 'none', hovers: !matchMedia('(hover: none)').matches };
    })()`);
    assert.deepEqual(off, { disabled: true, tip: why, said: why, beside: true, written: true, hovers: false });
    await page.eval(`${del}.click()`);
    await page.eval("document.querySelector('#session .dclose').click()");
    await page.waitFor("!document.getElementById('session').open");
    assert.deepEqual(await moves(page), [], "nothing sent");
    // A session takes the card after the page read the desk: the page still offers Delete, and the desk refuses.
    await openCard(page, "Saved cards");
    await openWindowMenu(page);
    assert.equal(await page.eval(`${del}.disabled`), false, "held by a session the desk does not know: free");
    await page.eval("window.holdState = true");
    store.upsertSession({ id: "demo-late", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "late taker", state: "working" });
    try {
      await keepLog(page);
      await page.click("#session .win-acts .win-del");
      assert.equal((await takeErrors(page, "423", 1)).length, 1, "the desk's own refusal");
      await letStatesGo(page);
      await page.waitFor(`${barText}.includes('not deleted')`);
      assert.equal(await page.eval(barText), '"Saved cards" was not deleted. A session is working on it.');
      assert.deepEqual(await logged(page), [], "said on the bar: not kept in the desk's errors");
      assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot') && !document.querySelector('#move-bar .mv-act')"), "calm, nothing to click but dismiss");
      assert.deepEqual(inFile("Todo"), ["Coupon field", "Saved cards", '<img src=x onerror="window.pwned=1"> & <b>bold</b>']);
    } finally {
      store.updateSession("demo-late", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
    }
  });

  it("names two cards of one title when one is deleted, and says a board that changed or is busy as a move does", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("- Coupon field\n", "- Saved cards\n"));
    const page = await openBoard();
    const press = async (...answer: Parameters<typeof stub>[1][]) => {
      await openCard(page, "Saved cards");
      await stub(page, ...answer);
      await openWindowMenu(page);
      await page.click("#session .win-acts .win-del");
    };
    await press({ status: 400, body: { error: '2 cards are titled "Saved cards"; rename one in the file' } });
    await page.waitFor(`${barText}.includes("Two cards")`);
    assert.equal(await page.eval(barText), `Two cards in web-shop are called "Saved cards". Rename one in the board file to delete it.`);
    await press({ status: 409, body: { error: "the board changed", redraw: true } });
    await page.waitFor(`${barText}.includes('changed')`);
    assert.equal(await page.eval(barText), `web-shop's board changed while you deleted "Saved cards". Shown as it is now; nothing was deleted.`);
    await press({ status: 503, body: { error: "the board is being written by another command; try again" } });
    await page.waitFor(`${barText}.includes('busy')`);
    assert.equal(await page.eval(barText), `web-shop's board is busy: a session is writing it. "Saved cards" was not deleted.Try again`);
    assert.equal(shopFile(), SHOP_BOARD.replace("- Coupon field\n", "- Saved cards\n"), "nothing deleted");
  });

  const archiveFile = () => path.join(root, "web-shop", "archive.md");
  const archived = () => (fs.existsSync(archiveFile()) ? fs.readFileSync(archiveFile(), "utf8") : null);
  const doneFoot = "(document.querySelector('.pv-done .pv-done-foot')?.textContent ?? '')";
  const doneHead = "document.querySelector('.pv-done .pv-ch').textContent";
  const arch = "document.querySelector('#session .win-acts .win-arch')";
  /** The archive's window: each project's part, its name (when several) and its lines' titles. */
  const listed = "[...document.querySelectorAll('#board-archive .arch-part')].map((p) => [p.querySelector('.arch-p')?.textContent ?? '', [...p.querySelectorAll('.arch-line .arch-t')].map((t) => t.textContent)])";

  it("draws Done as each project's latest 3, latest first: «+N more» unfolds it whole in place, «Show fewer» folds it back, and its head counts every card", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("## Done\n", "## Done\n- First done\n- Second done\n- Third done\n"));
    const page = await openBoard();
    const latest = ["Price formatting per locale", "Remove the old cart drawer (4f2a9c1)", "Third done"];
    assert.deepEqual(await page.eval(titles("done", "web-shop")), latest);
    assert.deepEqual(await page.eval(titles("done", "invoices-api")), ["Migration 0041: each line stores its VAT rate", "Upgrade to Node 22 (b71e3d0)"], "two: both");
    assert.equal(await page.eval(doneFoot), "+2 more", "nothing archived: no «Archived»");
    const drawn = await page.eval<number>("document.querySelectorAll('.pv-done .pv-card[data-title]').length");
    assert.equal(await page.eval(doneHead), `Done · ${drawn + 2}`, "the two folded counted");
    await page.click(".pv-done .pv-done-foot button", "more");
    await page.waitFor(`${doneFoot} === 'Show fewer'`);
    assert.deepEqual(await page.eval(titles("done", "web-shop")), [...latest, "Second done", "First done"], "whole, latest first, in place");
    assert.equal(await page.eval(doneHead), `Done · ${drawn + 2}`);
    assert.equal(await page.eval("document.querySelector('.pv-done .pv-done-foot button').getAttribute('aria-expanded')"), "true");
    await page.click(".pv-done .pv-done-foot button", "Show fewer");
    await page.waitFor(`${doneFoot} === '+2 more'`);
    // The two folded leave as cards leave the board, animated out.
    await page.waitFor(`${titles("done", "web-shop")}.join() === ${JSON.stringify(latest.join())}`);
  });

  it("«Archive» in a Done card's window archives it at once: the window closes, the card leaves Done, the bar says where to find it, and Undo puts it back", async () => {
    const page = await openBoard();
    const before = shopFile();
    await openCard(page, "Saved cards");
    await openWindowMenu(page);
    assert.equal(await page.eval(arch), null, "only a Done card's window offers it");
    await page.eval("document.querySelector('#session .dclose').click()");
    await openCard(page, "Price formatting per locale");
    await openWindowMenu(page);
    assert.deepEqual(await page.eval(`[${arch}.textContent, ${arch}.disabled, document.querySelector('#session .win-acts .win-del')?.textContent]`), ["Archive", false, "Delete"]);
    await stub(page, { hold: true });
    await pinClock(page);
    await page.click("#session .win-acts .win-arch");
    await page.waitFor("window.held.length === 1");
    assert.equal(await page.eval("document.getElementById('session').open"), false, "one click: no question");
    await page.eval("window.held.shift()()");
    await page.waitFor(`${barText}.includes('Archived "')`);
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/archive", body: { card: "Price formatting per locale", from: "Done" } }]);
    assert.equal(await page.eval(barText), 'Archived "Price formatting per locale". Find it under Archived · 1.Undo30 s');
    await unpinClock(page);
    assert.deepEqual(await page.eval(titles("done", "web-shop")), ["Remove the old cart drawer (4f2a9c1)"]);
    assert.equal(await page.eval(doneFoot), "Archived · 1", "counted at once, from the desk's answer");
    assert.ok(everyCardHasId(archived() ?? ""), "the archived card has its id");
    assert.equal(withoutIds(archived() ?? ""), "## Done\n- Price formatting per locale\n");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('Back in Done')`);
    assert.equal(await page.eval(barText), 'Back in Done. "Price formatting per locale" is where it was in Done.');
    assert.ok(everyCardHasId(shopFile()), "every card has an id");
    assert.deepEqual([withoutIds(shopFile()), archived()], [before, ""], "the board byte for byte, the archive empty again");
    assert.deepEqual(await page.eval(titles("done", "web-shop")), ["Price formatting per locale", "Remove the old cart drawer (4f2a9c1)"]);
    assert.equal(await page.eval(doneFoot), "", "nothing archived: no «Archived»");
  });

  it("an undo of an archive written whose notices could not follow the card is drawn undone, saying so, its count from the desk", async () => {
    const page = await openBoard();
    const before = shopFile();
    await openCard(page, "Price formatting per locale");
    await openWindowMenu(page);
    await page.click("#session .win-acts .win-arch");
    await page.waitFor(`${barText}.includes('Archived "')`);
    // The notices cannot be listed: those told of the card are not given it back, after the files are written.
    const notices = store.paths.noticesDir;
    fs.mkdirSync(notices, { recursive: true });
    fs.chmodSync(notices, 0o000);
    try {
      await page.click("#move-bar .mv-act", "Undo");
      await page.waitFor(`${barText}.includes('Back in Done')`);
    } finally {
      fs.chmodSync(notices, 0o700);
    }
    assert.equal(await page.eval(barText), "Back in Done. It stands, but the desk could not finish recording it: see its errors.");
    assert.ok(await page.eval("document.querySelector('#move-bar .mv-dot') && !document.querySelector('#move-bar .mv-act')"), "calm, nothing to click but dismiss");
    assert.ok(everyCardHasId(shopFile()), "every card has an id");
    assert.deepEqual([withoutIds(shopFile()), archived()], [before, ""], "both files undone");
    assert.deepEqual(await page.eval(titles("done", "web-shop")), ["Price formatting per locale", "Remove the old cart drawer (4f2a9c1)"]);
    assert.equal(await page.eval(doneFoot), "", "the desk's count: nothing archived");
    assert.equal((await takeErrors(page, "500", 1)).length, 1, "the browser's line of the request the desk failed");
    assert.match(store.errors.last(5).join("\n"), /POST \/api\/boards\/web-shop\/undo.*the sessions told of "Price formatting per locale" may still be told it was archived/);
  });

  it("«Archived · N» opens the archives' list in the large window, the latest first, a line opening on its subtasks, a filter; «Restore» puts the card at the top of Done, with the bar's Undo", async () => {
    fs.writeFileSync(archiveFile(), '## Done\n- Old A\n  - [x] Step one\n  - [ ] Step two\n  Shipped on Monday.\n- Old B\n- <img src=x onerror="window.pwned=1"> old\n');
    fs.writeFileSync(path.join(root, "invoices-api", "archive.md"), "## Done\n- Invoice PDF v1\n");
    const page = await openBoard();
    const kept = archived();
    assert.equal(await page.eval(doneFoot), "Archived · 4");
    await page.click(".pv-done .pv-done-foot button", "Archived");
    await page.waitFor(`${arrived("board-archive")} && document.querySelectorAll('#board-archive .arch-line').length === 4`);
    assert.deepEqual(await page.eval("[document.getElementById('board-archive-title').textContent, document.querySelector('#board-archive .meta').textContent]"), ["Archived · 4", "All projects · the latest archived first"]);
    assert.deepEqual(await page.eval(listed), [
      ["invoices-api", ["Invoice PDF v1"]],
      ["web-shop", ['<img src=x onerror="window.pwned=1"> old', "Old B", "Old A"]],
    ]);
    assert.equal(await page.eval("window.pwned"), undefined, "a title is text");
    // A line with subtasks or notes opens on them; one without has nothing to open.
    assert.equal(await page.eval("[...document.querySelectorAll('#board-archive .arch-line')].find((l) => l.textContent.includes('Old B')).querySelector('button.arch-t')"), null);
    await page.click("#board-archive button.arch-t", "Old A");
    await page.waitFor("document.querySelector('#board-archive .arch-line.open')");
    assert.equal(await page.eval("document.querySelector('#board-archive .arch-line.open .arch-more').textContent"), "Step oneStep twoShipped on Monday.");
    assert.equal(await page.eval("document.querySelector('#board-archive .arch-line.open .st-prog').textContent"), "1/2");
    // The filter keeps the lines whose title has its text, in any case, and keeps its box as the list redraws.
    await page.eval("document.querySelector('#board-archive .arch-filter').focus()");
    await page.type("OLD B");
    await page.waitFor("document.querySelectorAll('#board-archive .arch-line').length === 1");
    assert.deepEqual(await page.eval(listed), [["web-shop", ["Old B"]]]);
    assert.equal(await page.eval("document.activeElement === document.querySelector('#board-archive .arch-filter')"), true);
    await page.type("Z");
    await page.waitFor("document.querySelector('#board-archive .dbody > p')?.textContent === 'No archived card\\'s title has \"OLD BZ\".'");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await page.waitFor("document.querySelectorAll('#board-archive .arch-line').length === 1");
    await pinClock(page);
    await page.click("#board-archive .arch-restore", "Restore");
    await page.waitFor(`${barText}.includes('Restored')`);
    assert.equal(await page.eval("document.getElementById('board-archive').open"), false, "the window closes: the bar is in view");
    assert.deepEqual(await moves(page), [{ route: "/api/boards/web-shop/restore", body: { card: "Old B", at: 1, sha: createHash("sha256").update("- Old B").digest("hex") } }], "named by its title, its place in the archive and the sha256 of its lines");
    assert.equal(await page.eval(barText), 'Restored "Old B" to Done. Undo30 s');
    await unpinClock(page);
    assert.deepEqual(await page.eval(titles("done", "web-shop")), ["Old B", "Price formatting per locale", "Remove the old cart drawer (4f2a9c1)"], "at the end of Done: the latest");
    assert.deepEqual(await page.eval(glowing), [["web-shop", "Done", "Old B"]]);
    assert.equal(await page.eval(doneFoot), "Archived · 3", "three in Done: none folded");
    assert.equal(inFile("Done").at(-1), "Old B");
    assert.doesNotMatch(archived() ?? "", /Old B/);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('Back in the archive')`);
    assert.equal(await page.eval(barText), 'Back in the archive. "Old B" is archived again.');
    assert.equal(archived(), kept, "the archive byte for byte");
    assert.equal(await page.eval(doneFoot), "Archived · 4");
  });

  it("«Archive» is off on a Done card a running session holds, as «Delete» is; a restore under a title the board has is refused, and an archive that cannot be read is said, never counted as empty", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("- Price formatting per locale\n", "- Price formatting per locale [lock] demo-pagos\n"));
    fs.writeFileSync(archiveFile(), "## Done\n- Saved cards\n");
    fs.writeFileSync(path.join(root, "invoices-api", "archive.md"), "- A card before any column\n");
    const page = await openBoard();
    await openCard(page, "Price formatting per locale");
    await openWindowMenu(page);
    const off = await page.eval("[...document.querySelectorAll('#session .win-held > button')].map((b) => [b.textContent, b.disabled, b.title, b.getAttribute('aria-describedby')])");
    assert.deepEqual(off, [["Archive", true, "A session is working on it", "win-held-why"], ["Delete", true, "A session is working on it", "win-held-why"]], "one reason for both");
    await page.eval("document.querySelector('#session .dclose').click()");
    await page.waitFor("!document.getElementById('session').open");
    // invoices-api's archive does not read: «Archived» is marked, and its list says why.
    assert.deepEqual(await page.eval("(() => { const b = [...document.querySelectorAll('.pv-done .pv-done-foot button')].find((x) => x.textContent.startsWith('Archived')); return [b.textContent, b.classList.contains('bad'), b.title]; })()"), ["Archived · 1", true, "An archive can't be read: open it to see why"]);
    await keepLog(page);
    await page.click(".pv-done .pv-done-foot button", "Archived");
    await page.waitFor(`${arrived("board-archive")} && !document.querySelector('#board-archive .arch-body').textContent.includes('Reading')`);
    assert.match(await page.eval<string>("document.querySelector('#board-archive .arch-part .bad').textContent"), /^invoices-api's archive can't be read: archive\.md line 1: /);
    // A card of the board carries the title: refused, said on the bar, nothing written.
    const [board, kept] = [shopFile(), archived()];
    await page.click("#board-archive .arch-restore", "Restore");
    await page.waitFor(`${barText}.includes('not restored')`);
    assert.equal(await page.eval(barText), '"Saved cards" was not restored. A card on the board is called "Saved cards": rename one to restore it.');
    assert.deepEqual([shopFile(), archived()], [board, kept]);
    assert.ok((await logged(page)).every((line) => !line.includes("422")), "said on the bar: not kept in the desk's errors");
    const origin = await page.eval<string>("location.origin");
    assert.deepEqual(page.errors.splice(0), [
      `Failed to load resource: the server responded with a status of 400 (Bad Request) ${origin}/api/boards/invoices-api/archive`,
      `Failed to load resource: the server responded with a status of 422 (Unprocessable Entity) ${origin}/api/boards/web-shop/restore`,
    ], "the browser's own lines of the two refusals the page says");
  });

  it("a chosen project's «⋯» menu opens its own archive, and offers none while it holds no card", async () => {
    fs.writeFileSync(archiveFile(), "## Done\n");
    fs.writeFileSync(path.join(root, "invoices-api", "archive.md"), "## Done\n- Old A\n- Old B\n");
    const page = await openBoard();
    await chooseProject(page, "web-shop");
    await page.click('.pv-ph[data-key="ph-web-shop"] .more');
    assert.deepEqual(await page.eval("[...document.querySelectorAll('.pv-ph .menu button')].map((b) => b.textContent)"), ["Start a session here", "Project note", "Edit file", "Close project3 sessions are running"], "an empty archive: nothing to open, only starting a session, the project's note, «Edit file» and Close");
    await page.press("Escape");
    await chooseProject(page, "invoices-api");
    await page.click('.pv-ph[data-key="ph-invoices-api"] .more');
    await page.click('.pv-ph[data-key="ph-invoices-api"] .menu button', "Archived");
    await page.waitFor(`${arrived("board-archive")} && document.querySelectorAll('#board-archive .arch-line').length === 2`);
    assert.deepEqual(await page.eval("[document.getElementById('board-archive-title').textContent, document.querySelector('#board-archive .meta').textContent, document.querySelector('.pv-ph .menu')]"), ["Archived · 2", "invoices-api·The latest archived first", null], "the menu closed, the window on its project alone");
    assert.deepEqual(await page.eval(listed), [["", ["Old B", "Old A"]]], "one project: no name above its lines");
  });
});
