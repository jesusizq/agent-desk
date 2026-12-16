// The page: a card's note in its window (the next step on top, the sections whole when nobody holds the card), and
// the project's note opened from the project's menu, an item deleted with a confirming second click.
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { addCard } from "../src/board/board.ts";
import { writeCardNote, writeProjectNote } from "../src/board/card-files.ts";
import { boardFile, changeBoard, loadBoard } from "../src/board/file.ts";
import { loadNote } from "../src/board/card-folder.ts";
import { parseNoteFile } from "../src/board/note.ts";
import { running, tempHome } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { base, browser, DRAWN, openCard, pages, RECORD, setupPage, SKIP, STILL } from "./page-harness.ts";
import { type Page } from "./browser.ts";

describe("page: notes", SKIP, () => {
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
    // A write gives every card its id: a note is kept by it.
    changeBoard(root, "web-shop", (p) => addCard(p, { title: "Saved searches", column: "Todo" }));
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  async function openBoard(): Promise<Page> {
    const page = await browser.newPage(1440, 900);
    pages.push(page);
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
    await page.goto(base + "/");
    await page.waitFor(DRAWN).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(page.errors)}`); });
    return page;
  }
  const win = "document.getElementById('session')";

  it("shows a card's note on top of its window: its next step with the note's age, then every section, as written", async () => {
    const id = loadBoard(boardFile(root, "web-shop"), "web-shop").parsed.cards.find((c) => c.card.title === "Coupon field")?.card.id ?? assert.fail("an id");
    writeCardNote(root, "web-shop", id, parseNoteFile("## Next step\nWire the coupon API; right when <b>checkout</b> applies it.\n## Decisions\n- One code per order.\n## From you\n- «solo uno»", "card", "f"), { at: new Date().toISOString(), session: "s-old" }, running());
    const page = await openBoard();
    await openCard(page, "Coupon field");
    await page.waitFor(`${win}.querySelector('.nt-next')`);
    assert.equal(await page.eval(`${win}.querySelector('.nt-next .nt-text').textContent`), "Wire the coupon API; right when <b>checkout</b> applies it.", "a session's text drawn as written, never as markup");
    assert.match(await page.eval<string>(`${win}.querySelector('.nt-next small').textContent`), /^note written just now$/);
    assert.deepEqual(await page.eval<string[]>(`[...${win}.querySelectorAll('.nt-sec h5')].map((e) => e.firstChild.textContent)`), ["Decisions", "From you"], "nobody holds it: the note whole");
    assert.equal(await page.eval(`${win}.querySelector('.cw-part.nt') === ${win}.querySelector('.win-card .cw-part')`), true, "the first part of the card's side");
    // A write from a file changes no board: the desk's state still says the note changed, and the window reads it again.
    writeCardNote(root, "web-shop", id, parseNoteFile("## Next step\nShip the coupon.", "card", "f"), { at: new Date().toISOString() }, running());
    await page.waitFor(`${win}.querySelector('.nt-next .nt-text')?.textContent === 'Ship the coupon.'`);
  });

  it("opens the project's note from its menu and deletes an item with a second click", async () => {
    const at = new Date().toISOString();
    writeProjectNote(root, "web-shop", parseNoteFile("## Verify\n- npm test\n- npm run check\n## Do not delete\n- fixtures/", "project", "f"), { at, session: "s1" });
    const page = await openBoard();
    await page.eval(`document.querySelector('#projects button[data-key="web-shop"]').click()`);
    await page.waitFor(`document.querySelector('.pv-ph[data-key="ph-web-shop"]') && ${STILL}`);
    await page.click(".pv-ph .more");
    await page.waitFor(`document.querySelector('.pv-ph .menu [data-key="project-note"]')`);
    await page.click('.pv-ph .menu [data-key="project-note"]');
    const d = "document.getElementById('project-note')";
    await page.waitFor(`${d}.open && ${d}.querySelectorAll('.nt-list li').length === 3`);
    assert.deepEqual(await page.eval<string[]>(`[...${d}.querySelectorAll('.nt-item')].map((e) => e.textContent)`), ["npm test", "npm run check", "fixtures/"]);
    const remove = `[...${d}.querySelectorAll('.nt-list li')].find((li) => li.querySelector('.nt-item').textContent === 'npm test').querySelector('.nt-remove')`;
    await page.eval(`${remove}.click()`);
    await page.waitFor(`${remove}.classList.contains('armed') && ${remove}.getAttribute('aria-label') === 'Delete line?'`);
    await page.eval(`${remove}.click()`);
    await page.waitFor(`${d}.querySelectorAll('.nt-list li').length === 2`);
    assert.deepEqual(loadNote(path.dirname(boardFile(root, "web-shop")), undefined)?.lists.verify?.map((i) => i.text), ["npm run check"]);
  });
});
