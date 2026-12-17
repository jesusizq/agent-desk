// The page in a real headless Chrome, over the demo store and the Projects mock's boards: a card changed in its
// window, each thing where it is (its title, what it waits for, its subtasks), each change one write and one Undo
// on the bar, which says whether the session holding the card is told; on a computer and on a phone.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { changeBoard } from "../src/board/file.ts";
import { editCard } from "../src/board/board.ts";
import { BoardMoves } from "../src/server/board-moves.ts";
import { tempHome, withoutIds } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, base, browser, DRAWN, openCard, openWindowMenu, pages, RECORD, setupPage, SKIP, STILL, store, takeErrors } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const SHOTS = process.env.CARD_EDIT_SHOTS;
const barText = "(document.querySelector('#move-bar .mv-bar')?.textContent ?? '')";
const win = "document.getElementById('session')";
const title = `${win}.querySelector('h3')`;
const field = `${win}.querySelector('.cw-field')`;
const box = `${win}.querySelector('.cw-field textarea')`;
const why = `(${win}.querySelector('.cw-field .pv-add-why')?.textContent ?? null)`;
/** A subtask's row in the window, by its text. */
const row = (text: string) => `[...${win}.querySelectorAll('.cw-st')].find((li) => li.textContent.includes(${JSON.stringify(text)}))`;

describe("page: a card changed in its window", SKIP, () => {
  setupPage();
  let saved: string | undefined;
  let root = "";
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
  });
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

  async function openBoard(phone = false): Promise<Page> {
    const page = await browser.newPage(phone ? 390 : 1440, phone ? 844 : 900);
    pages.push(page);
    if (phone) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
    await page.goto(base + "/");
    await page.waitFor(DRAWN).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(page.errors)}`); });
    return page;
  }
  const posts = (page: Page) => page.eval<{ route: string; body: Record<string, unknown> }[]>("window.moves");
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    await page.waitFor(STILL);
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), await page.screenshot());
  };

  /** The id the board's first write gave the card titled `title` (none before: the fixtures are written by hand). */
  const idOf = (title: string) => {
    const line = shopFile().split("\n").find((l) => l.startsWith(`- ${title} #`));
    const id = line?.slice(title.length + 4, title.length + 10);
    assert.ok(id !== undefined && /^[0-9a-f]{6}$/.test(id), `${title} has an id on the board: ${line}`);
    return id;
  };
  const stub = (page: Page, ...answers: { status: number; body: unknown }[]) => page.eval(`window.stubs.push(...${JSON.stringify(answers)})`);
  /** Puts the mouse over an element, as a person's pointer resting there. */
  const hover = async (page: Page, el: string) => {
    const [x, y] = await page.centre(el);
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  };
  /** Replaces what the open field holds with `text`, as typed over its selection. */
  const retype = async (page: Page, text: string) => {
    await page.waitFor(`document.activeElement === ${box}`);
    await page.eval(`${box}.select()`);
    await page.type(text);
  };
  const opacity = (el: string) => `getComputedStyle(${el}).opacity`;
  /** What the window's field shows of its keys and its buttons: the keys on a computer, «Save» (and «Remove») where a finger points. */
  const fieldShows = `(() => { const shown = (el) => !!el && el.getClientRects().length > 0; const f = ${field}; return { keys: shown(f.querySelector('.cw-keys')), save: shown([...f.querySelectorAll('.cw-do button')].find((b) => b.textContent === 'Save')), remove: shown([...f.querySelectorAll('.cw-do button')].find((b) => b.textContent === 'Remove')) }; })()`;
  const UNDO = /Undo\d+ s$/;

  it("renames a card from its title: Enter writes it, the window stays on it with its id under the title, and the bar's Undo puts the old title back", async () => {
    const page = await openBoard();
    await openCard(page, "Coupon field");
    assert.equal(await page.eval(`${win}.querySelector('.win-id')`), null, "a card written by hand has no id yet");
    await page.click("#session h3 .cw-ed");
    assert.equal(await page.eval(`${box}.value`), "Coupon field", "the field holds the title");
    await retype(page, "Coupon code field");
    await shot(page, "1440-rename-typed");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Renamed')`);
    assert.deepEqual(await posts(page), [{ route: "/api/boards/web-shop/rename", body: { card: "Coupon field", from: "Todo", was: "Coupon field", title: "Coupon code field" } }]);
    assert.match(await page.eval(barText), /^Renamed to "Coupon code field"\. No session holds it: nobody is told\.Undo\d+ s$/);
    await page.waitFor(`${win}.open && ${title}.textContent.startsWith('Coupon code field') && !${field}`);
    const id = idOf("Coupon code field");
    await page.waitFor(`${win}.querySelector('.win-id')?.textContent === '#${id}'`);
    assert.equal(await page.eval(`${win}.querySelector('.dhead .meta').textContent`), `web-shop·To do·#${id}`, "after the column, before how its session stands");
    assert.equal(await page.eval(`document.querySelector('.pv-board').textContent.includes('#${id}')`), false, "the board's cards show no id");
    assert.equal(await page.eval("document.activeElement?.matches('#session h3 .cw-ed')"), true, "the focus back on the title");
    assert.equal(await page.eval(`document.getElementById('move-bar').parentElement === ${win}`), true, "the bar in the window, which makes the page behind it inert");
    await shot(page, "1440-renamed-bar");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('Back to')`);
    assert.equal(await page.eval(barText), 'Back to "Coupon field". Nobody was told.');
    await page.waitFor(`${title}.textContent.startsWith('Coupon field')`);
    assert.equal(withoutIds(shopFile()), SHOP_BOARD, "the file as it was");
    await page.press("Escape");
    await page.waitFor(`!${win}.open && document.getElementById('move-bar').parentElement === document.body`);
  });

  it("Escape leaves a field as it was and sends nothing; a title another card has is refused under the field, which keeps what was typed", async () => {
    const page = await openBoard();
    await openCard(page, "Coupon field");
    await page.click("#session h3 .cw-ed");
    await retype(page, "Something else");
    await page.press("Escape");
    await page.waitFor(`!${field}`);
    assert.equal(await page.eval(`${win}.open`), true, "Escape closes the field, not the window");
    assert.equal(await page.eval("document.activeElement?.matches('#session h3 .cw-ed')"), true);
    assert.ok((await page.eval<string>(`${title}.textContent`)).startsWith("Coupon field"));
    // Enter on what the card already has sends nothing either: the desk would refuse it.
    await page.click("#session h3 .cw-ed");
    await page.press("Enter");
    await page.waitFor(`!${field}`);
    assert.deepEqual(await posts(page), []);
    await page.click("#session h3 .cw-ed");
    await retype(page, "Saved cards");
    await page.press("Enter");
    await page.waitFor(`${why} !== null`);
    // The desk's own refusal: the browser logs its failed request.
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.equal(await page.eval(why), "A card with this title is already on the board");
    assert.equal(await page.eval(`${box}.value`), "Saved cards", "the field keeps what was typed");
    assert.equal(await page.eval(`${box}.getAttribute('aria-invalid')`), "true");
    assert.equal(await page.eval(barText), "", "said where it was typed, not on the bar");
    await shot(page, "1440-rename-taken");
    await page.type("!");
    await page.waitFor(`${why} === null`);
    // A click outside leaves it as it was, as Escape does; a selection dragged out of it does not.
    const [fx, fy] = await page.centre(box);
    const [hx, hy] = await page.centre(`${win}.querySelector('.cw-h')`);
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: fx, y: fy, button: "left", clickCount: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hx, y: hy, button: "left", buttons: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hx, y: hy, button: "left", clickCount: 1 });
    assert.equal(await page.eval(`${box}?.value`), "Saved cards!", "still open after a selection dragged out of it");
    await page.click("#session .cw-h", "Subtasks");
    await page.waitFor(`!${field}`);
    // Closed with a field open, the window opens again without it.
    await page.click("#session h3 .cw-ed");
    await page.waitFor(`document.activeElement === ${box}`);
    await page.click("#session .dclose");
    await page.waitFor(`!${win}.open`);
    await openCard(page, "Coupon field");
    assert.equal(await page.eval(`!!${field}`), false);
    assert.equal(withoutIds(shopFile()), SHOP_BOARD, "nothing written");
  });

  it("a card a running session holds is changed all the same, its Delete off: a tick and an untick, each said with its session told", async () => {
    const page = await openBoard();
    await openCard(page, "Stripe webhooks");
    await openWindowMenu(page);
    assert.equal(await page.eval(`${win}.querySelector('.win-acts .win-del').disabled`), true, "Delete stays off");
    const tick = `${row("Idempotent retries")}.querySelector('.cw-tick')`;
    assert.equal(await page.eval(`${tick}.checked`), false);
    await page.eval(`${tick}.click()`);
    await page.waitFor(`${barText}.includes('Ticked')`);
    assert.match(await page.eval(barText), /^Ticked "Idempotent retries"\. (Its session reads it at its next step|It reads it after your answer)\.Undo\d+ s$/);
    assert.deepEqual((await posts(page))[0], { route: "/api/boards/web-shop/tick", body: { card: "Stripe webhooks", from: "Doing", subtask: { at: 0, text: "Idempotent retries" }, done: true } });
    assert.ok(shopFile().includes("  - [x] Idempotent retries"));
    await page.waitFor(`${tick}.checked && !${tick}.disabled`);
    const id = idOf("Stripe webhooks");
    await page.eval(`${tick}.click()`);
    await page.waitFor(`${barText}.includes('Unticked')`);
    assert.match(await page.eval(barText), /^Unticked "Idempotent retries"\. .*Undo\d+ s$/);
    assert.deepEqual((await posts(page))[1], { route: "/api/boards/web-shop/tick", body: { id, from: "Doing", subtask: { at: 0, text: "Idempotent retries" }, done: false } });
    await page.waitFor(`!${tick}.checked`);
    assert.ok(shopFile().includes("  - [ ] Idempotent retries"));
    // Renamed too, its lock kept.
    await page.click("#session h3 .cw-ed");
    await retype(page, "Stripe webhooks, retried");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Renamed')`);
    assert.match(await page.eval(barText), /^Renamed to "Stripe webhooks, retried"\. (Its session reads it at its next step|It reads it after your answer)\.Undo/);
    assert.ok(shopFile().includes(`- Stripe webhooks, retried #${id} [lock] demo-pagos`));
  });

  it("on a computer, a subtask's pencil and × show on hover: it is changed with Enter, removed at once, and «+ Add a subtask…» adds one, the field left open for the next", async () => {
    const page = await openBoard();
    await openCard(page, "Coupon field");
    const acts = (text: string) => `${row(text)}.querySelectorAll('.cw-act')`;
    await hover(page, row("Field"));
    await page.waitFor(`${opacity(`${acts("Field")}[0]`)} === "1" && ${opacity(`${acts("Field")}[1]`)} === "1"`); // the pencil and × of the row under the pointer
    assert.equal(await page.eval(opacity(`${acts("Validation")}[0]`)), "0", "and of no other");
    await shot(page, "1440-subtask-hover");
    await page.clickAt(...(await page.centre(`${acts("Field")}[0]`)));
    assert.equal(await page.eval(`${box}.value`), "Field");
    assert.deepEqual(await page.eval(fieldShows), { keys: true, save: false, remove: false });
    await retype(page, "Coupon input");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Changed')`);
    assert.match(await page.eval(barText), /^Changed the subtask "Coupon input"\. No session holds it: nobody is told\.Undo\d+ s$/);
    assert.deepEqual((await posts(page))[0], { route: "/api/boards/web-shop/change-subtask", body: { card: "Coupon field", from: "Todo", subtask: { at: 0, text: "Field" }, text: "Coupon input" } });
    const id = idOf("Coupon field");
    await page.waitFor(`!${field} && ${row("Coupon input")}`);
    await hover(page, row("Validation"));
    await page.clickAt(...(await page.centre(`${acts("Validation")}[1]`)), 2); // a double click removes it once
    await page.waitFor(`${barText}.includes('Removed')`);
    assert.match(await page.eval(barText), /^Removed the subtask "Validation"\. No session holds it: nobody is told\.Undo/);
    assert.deepEqual((await posts(page)).slice(1), [{ route: "/api/boards/web-shop/remove-subtask", body: { id, from: "Todo", subtask: { at: 1, text: "Validation" } } }]);
    await page.click("#session .cw-add");
    await page.waitFor(`document.activeElement === ${box} && ${box}.value === ''`);
    await page.type("Tests for the codes");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Added')`);
    assert.match(await page.eval(barText), /^Added the subtask "Tests for the codes"\. No session holds it: nobody is told\.Undo/);
    assert.deepEqual((await posts(page))[2], { route: "/api/boards/web-shop/add-subtask", body: { id, from: "Todo", text: "Tests for the codes" } });
    await page.waitFor(`${row("Tests for the codes")} && ${field} && ${box}.value === '' && document.activeElement === ${box}`);
    assert.ok(shopFile().includes("- Coupon field #" + id + "\n  - [ ] Coupon input\n  - [ ] Tests for the codes\n"));
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('off the card')`);
    assert.equal(await page.eval(barText), '"Tests for the codes" is off the card again. Nobody was told.');
    await page.waitFor(`!${row("Tests for the codes")}`);
  });

  it("changes what a card in Waiting waits for, from its text: Enter writes it, and the bar says what it waits for now", async () => {
    const page = await openBoard();
    await openCard(page, "Try the new checkout on staging");
    await page.click("#session .cw-part .cw-ed", "you decide");
    assert.equal(await page.eval(`${box}.value`), "you decide whether it ships this week");
    await retype(page, "the staging deploy of Thursday");
    await shot(page, "1440-waits-typed");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Now waits for')`);
    assert.match(await page.eval(barText), /^Now waits for: the staging deploy of Thursday No session holds it: nobody is told\.Undo\d+ s$/);
    assert.deepEqual(await posts(page), [{ route: "/api/boards/web-shop/waits", body: { card: "Try the new checkout on staging", from: "Waiting", was: "you decide whether it ships this week", waits: "the staging deploy of Thursday" } }]);
    assert.ok(shopFile().includes("  waits: the staging deploy of Thursday\n"));
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('Back to waiting')`);
    assert.equal(await page.eval(barText), "Back to waiting for: you decide whether it ships this week Nobody was told.");
  });

  it("a board changed meanwhile, busy, or with the card's id on two cards is said on the bar, and the field keeps what was typed", async () => {
    const page = await openBoard();
    await openCard(page, "Coupon field");
    await page.click("#session h3 .cw-ed");
    await retype(page, "Coupons");
    await stub(page, { status: 409, body: { error: "the board changed", redraw: true } });
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('changed while')`);
    assert.equal(await page.eval(barText), `web-shop's board changed while you changed "Coupon field". Shown as it is now; nothing was changed.`);
    assert.equal(await page.eval(`${box}.value`), "Coupons");
    // The board read again after each answer is held: Enter sends again as soon as the bar says the last one, not once
    // a loaded desk has answered that read too.
    await page.eval("window.holdState = true");
    await stub(page, { status: 503, body: { error: "the board is being written by another command; try again" } });
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('busy')`);
    assert.equal(await page.eval(barText), `web-shop's board is busy: a session is writing it. "Coupon field" was not changed.Try again`);
    assert.equal(await page.eval(`${box}.value`), "Coupons");
    const twice = "#a3f9c1 is on two cards of web-shop's board (lines 20 and 24): the developer chooses on the desk which keeps it. Name the card by its title meanwhile.";
    await stub(page, { status: 409, body: { error: twice, twin: { id: "a3f9c1", lines: [20, 24] } } });
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('two cards')`);
    assert.equal(await page.eval(barText), `"Coupon field" was not changed. ${twice}`);
    assert.equal(await page.eval(`${box}.value`), "Coupons");
    await page.eval("window.holdState = false; for (const go of window.heldStates.splice(0)) go()");
    assert.equal(withoutIds(shopFile()), SHOP_BOARD, "nothing written");
    // Sent again as it is, it is written.
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Renamed')`);
    assert.equal((await posts(page)).length, 4);
  });

  it("a title or waits line a session changed after the field opened is refused, the field keeping what was typed; sent again, it replaces what is shown now", async () => {
    // A first write gives the cards their ids, as the page then names them.
    changeBoard(root, "web-shop", (p) => editCard(p, "Saved cards", { title: "Saved cards list" }), { by: { session: "demo-checkout" } });
    const page = await openBoard();
    await openCard(page, "Coupon field");
    const id = idOf("Coupon field");
    await page.click("#session h3 .cw-ed");
    await retype(page, "Coupons");
    // A session renames it meanwhile.
    changeBoard(root, "web-shop", (p) => editCard(p, "Coupon field", { title: "Coupon box" }), { by: { session: "demo-checkout" } });
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('changed while')`);
    assert.equal((await takeErrors(page, "409", 1)).length, 1);
    assert.equal(await page.eval(barText), `web-shop's board changed while you changed "Coupon field". Shown as it is now; nothing was changed.`);
    assert.deepEqual((await posts(page))[0]?.body, { id, from: "Todo", was: "Coupon field", title: "Coupons" });
    assert.equal(await page.eval(`${box}.value`), "Coupons", "the field keeps what was typed");
    assert.ok(shopFile().includes(`- Coupon box #${id}\n`), "the session's title stands");
    // What the session wrote is said under the field, which Enter would replace.
    await page.waitFor(`${why} !== null`);
    assert.equal(await page.eval(why), 'Changed meanwhile to "Coupon box"; Enter replaces it.');
    // Escape shows the board drawn again: the session's title.
    await page.press("Escape");
    await page.waitFor(`!${field} && ${title}.textContent.startsWith('Coupon box')`);
    await page.click("#session h3 .cw-ed");
    await retype(page, "Coupons");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Renamed')`);
    assert.deepEqual((await posts(page))[1]?.body, { id, from: "Todo", was: "Coupon box", title: "Coupons" });
    // Refused as changed, the field sent again replaces what the board drawn again has.
    await page.waitFor(`!${field}`);
    await page.press("Escape");
    await page.waitFor(`!${win}.open`);
    await openCard(page, "Try the new checkout on staging");
    await page.click("#session .cw-part .cw-ed", "you decide");
    await retype(page, "Thursday's deploy");
    changeBoard(root, "web-shop", (p) => editCard(p, "Try the new checkout on staging", { waits: "the owner" }), { by: { session: "demo-checkout" } });
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('changed while')`);
    assert.equal((await takeErrors(page, "409", 1)).length, 1);
    assert.equal(await page.eval(`${box}.value`), "Thursday's deploy");
    assert.equal((await posts(page))[2]?.body.was, "you decide whether it ships this week");
    await page.waitFor(`${why} !== null`);
    assert.equal(await page.eval(why), 'Changed meanwhile to "the owner"; Enter replaces it.');
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Now waits for')`);
    assert.equal((await posts(page))[3]?.body.was, "the owner");
    assert.ok(shopFile().includes("  waits: Thursday's deploy\n"));
  });

  it("a subtask the card has, in any case, or one that is not one line of text, is refused under its field, which keeps what was typed", async () => {
    const page = await openBoard();
    await openCard(page, "Coupon field");
    await page.click("#session .cw-add");
    await page.waitFor(`document.activeElement === ${box}`);
    await page.type("VALIDATION");
    await page.press("Enter");
    await page.waitFor(`${why} !== null`);
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.equal(await page.eval(why), '"Coupon field" already has the subtask "Validation"; a subtask names one item of its card');
    assert.equal(await page.eval(`${box}.value`), "VALIDATION");
    assert.equal(await page.eval(barText), "", "said where it was typed, not on the bar");
    await page.press("Escape");
    await page.waitFor(`!${field}`);
    await page.click("#session .cw-st .cw-ed", "Field");
    await retype(page, "validation");
    await page.press("Enter");
    await page.waitFor(`${why} !== null`);
    assert.equal((await takeErrors(page, "422", 1)).length, 1);
    assert.match(await page.eval<string>(why), /already has the subtask "Validation"/);
    assert.equal(await page.eval(`${box}.value`), "validation");
    assert.equal(withoutIds(shopFile()), SHOP_BOARD, "nothing written");
  });

  it("a card in Waiting written without what it waits for offers «+ What it waits for…», an empty field that writes it", async () => {
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD.replace("## Waiting\n", "## Waiting\n- Ask legal about refunds\n"));
    const page = await openBoard();
    await openCard(page, "Ask legal about refunds");
    await page.click("#session .cw-part button.cw-add", "+ What it waits for…");
    await page.waitFor(`document.activeElement === ${box} && ${box}.value === ''`);
    await page.type("legal's answer");
    await page.press("Enter");
    await page.waitFor(`${barText}.includes('Now waits for')`);
    assert.deepEqual((await posts(page))[0]?.body, { card: "Ask legal about refunds", from: "Waiting", waits: "legal's answer" });
    assert.match(shopFile(), /- Ask legal about refunds #[0-9a-f]{6}\n {2}waits: legal's answer\n/);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.includes('no longer says')`);
    assert.equal(await page.eval(barText), "It no longer says what it waits for. Nobody was told.");
    await page.waitFor(`${win}.querySelector('.cw-part button.cw-add')?.textContent === '+ What it waits for…'`);
  });

  it("says a session is told as the desk answers: one the desk released the card from, which has not read it yet, is told of a change", async () => {
    new BoardMoves(store).edit("move", "web-shop", { card: "Stripe webhooks", from: "Doing", to: "Todo" });
    try {
      const page = await openBoard();
      await openCard(page, "Stripe webhooks");
      await openWindowMenu(page);
      assert.equal(await page.eval(`${win}.querySelector('.win-acts .win-del').disabled`), false, "in Todo, no session holds it");
      await page.click("#session h3 .cw-ed");
      await retype(page, "Stripe webhooks, later");
      await page.press("Enter");
      await page.waitFor(`${barText}.includes('Renamed')`);
      assert.match(await page.eval(barText), /^Renamed to "Stripe webhooks, later"\. (Its session reads it at its next step|It reads it after your answer)\.Undo\d+ s$/);
    } finally {
      store.takeNotices("demo-pagos", undefined, []);
    }
  });

  it("on a phone, a tap on a subtask opens its field with «Save» and «Remove»; a tap on the title, with «Save»; the box ticks at a tap", async () => {
    const page = await openBoard(true);
    // On a phone its project may be folded.
    await page.eval(`(() => { if (!document.querySelector('.pv-card[data-title="Coupon field"]')) for (const f of document.querySelectorAll(".pv-fold")) f.click(); })()`);
    await page.waitFor(`document.querySelector('.pv-card[data-title="Coupon field"] .pv-t > span')`);
    await page.eval(`document.querySelector('.pv-card[data-title="Coupon field"] .pv-t > span').click()`);
    await page.waitFor(arrived("session"));
    assert.equal(await page.eval(`getComputedStyle(${row("Field")}.querySelector('.cw-act')).display`), "none", "no pencil nor × where nothing hovers");
    await page.tap("#session .cw-st .cw-ed", "Field");
    await page.waitFor(`${box}?.value === 'Field'`);
    assert.deepEqual(await page.eval(fieldShows), { keys: false, save: true, remove: true });
    await page.eval(`${box}.focus(); ${box}.select()`);
    await page.type("Coupon input");
    await shot(page, "390-subtask-field");
    await page.tap("#session .cw-field .cw-do button", "Save");
    await page.waitFor(`${barText}.includes('Changed')`);
    assert.deepEqual((await posts(page))[0]?.body, { card: "Coupon field", from: "Todo", subtask: { at: 0, text: "Field" }, text: "Coupon input" });
    await page.waitFor(`!${field}`);
    await page.tap("#session .cw-st .cw-ed", "Validation");
    await page.waitFor(`${box}?.value === 'Validation'`);
    await page.tap("#session .cw-field .cw-do button", "Remove");
    await page.waitFor(`${barText}.includes('Removed')`);
    await page.waitFor(`!${field} && !${row("Validation")}`);
    await page.tap("#session .cw-st .cw-tick");
    await page.waitFor(`${barText}.includes('Ticked')`);
    assert.match(await page.eval(barText), /^Ticked "Coupon input"\. No session holds it: nobody is told\.Undo\d+ s$/);
    await shot(page, "390-ticked-bar");
    await page.tap("#session h3 .cw-ed");
    await page.waitFor(`${box}?.value === 'Coupon field'`);
    assert.deepEqual(await page.eval(fieldShows), { keys: false, save: true, remove: false });
    await page.eval(`${box}.focus(); ${box}.select()`);
    await page.type("Coupon codes");
    await shot(page, "390-title-field");
    await page.tap("#session .cw-field .cw-do button", "Save");
    await page.waitFor(`${barText}.includes('Renamed')`);
    await page.waitFor(`${title}.textContent.startsWith('Coupon codes')`);
    // A press outside a field leaves it as it was.
    await page.tap("#session .cw-st .cw-ed", "Coupon input");
    await page.waitFor(`${box}?.value === 'Coupon input'`);
    await page.tap("#session .cw-h", "Subtasks");
    await page.waitFor(`!${field}`);
    assert.equal((await posts(page)).length, 4);
  });
});
