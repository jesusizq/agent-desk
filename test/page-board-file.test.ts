// The page in a real headless Chrome, over the demo store and the Projects mock's boards: «Edit file» from a project's
// menu, with what saving does beside the text and the questions an id asks before «Save», its one Undo; and the notice
// of a card a hand change of board.md took away, and the mark of two cards with one id; on a computer and on a phone.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { addCard, moveCard, parseBoard } from "../src/board/board.ts";
import { changeBoard } from "../src/board/file.ts";
import { tempHome } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { base, browser, chooseOnPhone, DRAWN, pages, RECORD, setupPage, SKIP, STILL } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const SHOTS = process.env.BOARD_FILE_SHOTS;
const win = "document.getElementById('board-file')";
const area = `${win}.querySelector('textarea.bf-area')`;
const barText = "(document.querySelector('#move-bar .mv-bar')?.textContent ?? '')";
/** What saving does, a line per card, as the window reads. */
const CHANGES = `[...${win}.querySelectorAll('.bf-side > .bf-changes .bf-c')].map((li) => li.textContent)`;
const QUESTIONS = `[...${win}.querySelectorAll('.bf-q')].map((q) => q.querySelector('p').textContent)`;
const SAVE = `${win}.querySelector('.bf-save')`;
const WHY = `${win}.querySelector('.bf-why').textContent`;
const MARKED = `[...${win}.querySelectorAll('.bf-l')].flatMap((l, i) => l.classList.length > 1 ? [(i + 1) + ' ' + l.classList[1]] : [])`;

describe("page: «Edit file» and a hand change's notice", SKIP, () => {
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
    // A first write gives every card its id and makes board.json and board.last, as any write of a hand-written board.
    changeBoard(root, "web-shop", (p) => addCard(p, { title: "Gift wrap", column: "Todo" }));
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });
  const shopFile = () => path.join(root, "web-shop", "board.md");
  const shop = () => fs.readFileSync(shopFile(), "utf8");
  const idOf = (title: string) => parseBoard(shop()).cards.find((c) => c.card.title === title)?.card.id ?? assert.fail(`no card ${title}`);

  async function openBoard(phone = false): Promise<Page> {
    const page = await browser.newPage(phone ? 390 : 1440, phone ? 844 : 900);
    pages.push(page);
    if (phone) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
    // Each test starts on every project: the filter's choice is kept on the device, which the tests' pages share.
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "localStorage.removeItem('agent-desk:projects')" });
    await page.goto(base + "/");
    await page.waitFor(DRAWN).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(page.errors)}`); });
    return page;
  }
  /** The board's posts but the reviews, which follow the typing. */
  const writes = (page: Page) => page.eval<{ route: string; body: Record<string, unknown> }[]>("window.moves.filter((m) => !m.route.endsWith('/file-review'))");
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    await page.waitFor(STILL);
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), await page.screenshot());
  };
  /** «Edit file» from web-shop's menu: the project chosen in the filter, its header's ⋯, the item; the text read. */
  async function openEditor(page: Page, phone = false): Promise<void> {
    if (phone) await chooseOnPhone(page, "web-shop");
    else await page.eval(`document.querySelector('#projects button[data-key="web-shop"]').click()`);
    await page.waitFor(`document.querySelector('.pv-ph[data-key="ph-web-shop"]') && ${STILL}`);
    if (phone) await page.tap(".pv-ph .more");
    else await page.click(".pv-ph .more");
    await page.waitFor(`document.querySelector('.pv-ph .menu [data-key="edit-file"]')`);
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-ph .menu > *')].map((e) => e.innerText.trim().split('\\n')[0])"), ["Start a session here", "Project note", "Edit file", "Close project"], "between «Archived» (none here) and Close project, after the project note");
    if (phone) await page.tap('.pv-ph .menu [data-key="edit-file"]');
    else await page.click('.pv-ph .menu [data-key="edit-file"]');
    await page.waitFor(`${win}.open && ${area} && ${area}.value.length > 0 && ${win}.querySelector('.bf-side p, .bf-side ul')`);
    await reviewed(page);
  }
  /** Replaces the text typed, as the developer's typing does, and waits for the desk's review of it. */
  async function retype(page: Page, change: (text: string) => string): Promise<void> {
    const text = change(await page.eval<string>(`${area}.value`));
    await page.eval(`(() => { const a = ${area}; a.focus(); a.value = ${JSON.stringify(text)}; a.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await reviewed(page);
  }
  /** The desk's review of the text typed and the answers given is in the window. */
  const reviewed = (page: Page) => page.waitFor(`${win}.querySelector('.bf-side[aria-busy="false"]') && ${STILL}`);

  it("opens board.md from the project's menu, says per card what saving does as you type, saves through the desk, and its one Undo puts the whole file back", async () => {
    const page = await openBoard();
    await openEditor(page);
    const before = shop();
    assert.equal(await page.eval<string>(`${area}.value`), before, "the whole file, as plain text");
    assert.match(await page.eval<string>(`${win}.querySelector('.dhead').textContent`), /^web-shop·.*web-shop\/board\.md·read \d\d:\d\dboard\.md/);
    assert.equal(await page.eval<boolean>("window.pwned === undefined && !document.querySelector('#board-file img, #board-file b:not(.bf-h b)')"), true, "a title's markup is text");
    assert.deepEqual(await page.eval<string[]>(CHANGES), []);
    assert.equal(await page.eval<boolean>(`${SAVE}.disabled`), true, "nothing to save");
    const coupon = idOf("Coupon field");
    const order = idOf("Order summary beside the cart");
    await retype(page, (t) => t.replace("- Coupon field", "- Coupon code field").replace("  - [ ] Checkout e2e suite green\n", "  - [x] Checkout e2e suite green\n").replace(/(- Saved cards #\w+\n)/, "$1- Gift card\n"));
    await shot(page, "1440-edit-typed");
    assert.deepEqual(await page.eval<string[]>(CHANGES), [`#${order}1 subtask ticked`, `#${coupon}Renamed to «Coupon code field»`, "new«Gift card» is a new card: it gets its id when saved"]);
    assert.deepEqual(await page.eval<string[]>(MARKED), [`${shop().split("\n").findIndex((l) => l.startsWith("- Saved cards")) + 2} new`], "the new card's line marked");
    assert.deepEqual([await page.eval<string>(`${SAVE}.textContent`), await page.eval<boolean>(`${SAVE}.disabled`)], ["Save 3 changes", false]);
    await page.click(`#board-file .bf-save`);
    await page.waitFor(`${barText}.startsWith('Saved board.md')`);
    assert.equal(await page.eval<boolean>(`${win}.open`), false, "the window closes, so the bar is in view");
    assert.match(await page.eval<string>(barText), /^Saved board\.md: 3 changes\. The session holding #[0-9a-f]{6} reads them at its next step\.Undo\d+ s$/);
    const [save] = await writes(page);
    assert.deepEqual([save?.route, Object.keys(save?.body ?? {})], ["/api/boards/web-shop/file", ["sha", "text", "choices"]]);
    assert.match(shop(), /- Coupon code field #[0-9a-f]{6}\n/);
    assert.match(shop(), /- Gift card #[0-9a-f]{6}\n/);
    await shot(page, "1440-edit-saved-bar");
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`${barText}.startsWith('board.md is back as it was.')`);
    assert.equal(shop(), before, "the whole file as it was");
  });

  it("asks about an id on two lines, a line that lost its id and an id the board never gave, each line marked, «Save» waiting for every answer", async () => {
    const search = idOf("Saved cards");
    const coupon = idOf("Coupon field");
    // A hand copy of a card's line, before the editor opens.
    fs.writeFileSync(shopFile(), shop().replace("## Done\n", `## Done\n- Saved cards again #${search}\n`));
    const page = await openBoard();
    await page.waitFor(`document.querySelectorAll('.pv-twin').length === 2`);
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-twin')].map((t) => t.textContent)"), [`Same #${search} as another card · Choose`, `Same #${search} as another card · Choose`], "both cards marked");
    await openEditor(page);
    await retype(page, (t) => t.replace(`- Coupon field #${coupon}`, "- Coupon field").replace("- Gift wrap", "- Wrap #ff0000\n- Gift wrap"));
    const lines = (await page.eval<string>(`${area}.value`)).split("\n");
    const at = (start: string) => lines.findIndex((l) => l.startsWith(start)) + 1;
    assert.deepEqual(await page.eval<string[]>(QUESTIONS), [
      `Line ${at("- Coupon field")} lost its #${coupon} («Coupon field»).`,
      `#${search} is on two lines, ${at("- Saved cards #")} and ${at("- Saved cards again")}. One keeps #${search}; the other becomes a new card.`,
      `#ff0000 on line ${at("- Wrap")} is not an id this board gave.`,
    ]);
    assert.deepEqual((await page.eval<string[]>(MARKED)).filter((m) => m.endsWith("ask")), [at("- Coupon field"), at("- Saved cards #"), at("- Wrap"), at("- Saved cards again")].sort((a, b) => a - b).map((n) => `${n} ask`));
    assert.deepEqual([await page.eval<string>(WHY), await page.eval<boolean>(`${SAVE}.disabled`)], ["Answer the 3 questions above to save3", true]);
    await shot(page, "1440-edit-questions");
    await page.click("#board-file .bf-opt", `Line ${at("- Saved cards #")} keeps #${search}`);
    await page.click("#board-file .bf-opt", `It is #${coupon}`);
    await reviewed(page);
    assert.equal(await page.eval<string>(WHY), "Answer the question above to save1");
    await page.click("#board-file .bf-opt", "Part of the title");
    await reviewed(page);
    assert.deepEqual([await page.eval<string>(WHY), await page.eval<boolean>(`${SAVE}.disabled`)], ["", false]);
    assert.equal(await page.eval<number>(`${win}.querySelectorAll('.bf-opt[aria-pressed="true"]').length`), 3);
    await page.click(`#board-file .bf-save`);
    await page.waitFor(`${barText}.startsWith('Saved board.md')`);
    assert.equal(idOf("Saved cards"), search, "the line chosen keeps it");
    assert.equal(idOf("Coupon field"), coupon, "it is that card");
    assert.notEqual(idOf("Saved cards again"), search);
    assert.match(shop(), /- Wrap #ff0000 #[0-9a-f]{6}\n/, "part of its title, with an id of its own");
    await page.waitFor(`document.querySelectorAll('.pv-twin').length === 0`);
  });

  it("opens «Edit file» on the question from a twin's «Choose», and Cancel closes it writing nothing, which Escape does not while text is typed", async () => {
    const search = idOf("Saved cards");
    fs.writeFileSync(shopFile(), shop().replace("## Done\n", `## Done\n- Saved cards again #${search}\n`));
    const page = await openBoard();
    await page.waitFor(`document.querySelector('.pv-twin')`);
    await page.click(".pv-twin .linkish", "Choose");
    await page.waitFor(`${win}.open && ${win}.querySelector('.bf-q')`);
    await reviewed(page);
    assert.match((await page.eval<string[]>(QUESTIONS))[0] ?? "", new RegExp(`^#${search} is on two lines`));
    await retype(page, (t) => t.replace("- Gift wrap", "- Gift wrapping"));
    await page.press("Escape");
    assert.equal(await page.eval<boolean>(`${win}.open`), true, "Escape keeps what was typed");
    await page.click("#board-file .bf-foot button", "Cancel");
    await page.waitFor(`!${win}.open`);
    assert.deepEqual(await writes(page), [], "nothing saved");
    assert.match(shop(), /- Gift wrap #/);
  });

  it("overwrites nothing when a session changed board.md meanwhile: says so, shows what changed, keeps the text typed until the new file is opened", async () => {
    const page = await openBoard();
    await openEditor(page);
    await retype(page, (t) => t.replace("- Coupon field", "- Coupon code field"));
    // A session moves a card from its terminal while the editor is open.
    changeBoard(root, "web-shop", (p) => moveCard(p, "Saved cards", "Done"));
    const changed = shop();
    await page.click(`#board-file .bf-save`);
    await page.waitFor(`${win}.querySelector('.bf-stale')`);
    assert.deepEqual(page.errors.splice(0), [`Failed to load resource: the server responded with a status of 409 (Conflict) ${await page.eval<string>("location.origin")}/api/boards/web-shop/file`]);
    assert.equal(shop(), changed, "nothing overwritten");
    assert.match(await page.eval<string>(`${win}.querySelector('.bf-stale').textContent`), /^board\.md changed outside this editor \(seen at \d\d:\d\d\), so nothing was saved\. Your text stays here\.What changed meanwhile#[0-9a-f]{6}Moved to DoneOpen the new file It replaces your text/);
    assert.match(await page.eval<string>(`${area}.value`), /- Coupon code field/, "the text typed stays");
    assert.equal(await page.eval<boolean>(`${SAVE}.disabled`), true);
    await shot(page, "1440-edit-stale");
    await page.click("#board-file .bf-stale button", "Open the new file");
    await reviewed(page);
    assert.equal(await page.eval<string>(`${area}.value`), changed);
    assert.equal(await page.eval<boolean>(`!${win}.querySelector('.bf-stale')`), true);
  });

  it("saves what only the file changes, a reorder of subtasks or a lock taken off, and keeps an answer only while its line reads as it did", async () => {
    const page = await openBoard();
    await openEditor(page);
    const order = idOf("Order summary beside the cart");
    const lines = shop().split("\n");
    const first = lines.findIndex((l) => l.startsWith("- Order summary beside the cart")) + 1;
    const [a, b] = [lines[first], lines[first + 1]];
    assert.ok(a?.startsWith("  - [") && b?.startsWith("  - ["), "two subtasks to swap");
    await retype(page, (t) => t.replace(`${a}\n${b}\n`, `${b}\n${a}\n`));
    assert.deepEqual(await page.eval<string[]>(CHANGES), [`#${order}Other lines changed`]);
    assert.deepEqual([await page.eval<string>(`${SAVE}.textContent`), await page.eval<boolean>(`${SAVE}.disabled`)], ["Save 1 change", false]);
    const held = parseBoard(shop()).cards.find((c) => c.card.lock !== undefined && c.card.id !== order) ?? assert.fail("no other card held");
    const lock = shop().split("\n")[held.start] ?? "";
    await retype(page, (t) => t.replace(lock, lock.replace(/ \[lock\].*$/, "")));
    assert.ok((await page.eval<string[]>(CHANGES)).includes(`#${held.card.id}Lock taken off`), "a lock taken off is said");
    // An answer follows its line's text: lines added above move another card onto its number, which asks again.
    const search = idOf("Saved cards");
    await retype(page, (t) => t.replace(/(- Saved cards #\w+\n)/, `$1- Saved cards again #${search}\n`));
    const twin = (await page.eval<string>(`${area}.value`)).split("\n").findIndex((l) => l.startsWith("- Saved cards again")) + 1;
    await page.click("#board-file .bf-opt", `Line ${twin} keeps #${search}`);
    await reviewed(page);
    assert.equal(await page.eval<boolean>(`${SAVE}.disabled`), false);
    await retype(page, (t) => t.replace(/(- Saved cards #)/, "- Filler\n$1"));
    assert.equal(await page.eval<number>(`${win}.querySelectorAll('.bf-opt[aria-pressed="true"]').length`), 0, "the card now on that line was not the one chosen");
    assert.equal(await page.eval<string>(WHY), "Answer the question above to save1");
    // Identical twins, as a line copied: a line added above moves the other copy onto the chosen number, same text.
    await retype(page, (t) => t.replace(`- Saved cards again #${search}`, `- Saved cards #${search}`));
    const copy = (await page.eval<string>(`${area}.value`)).split("\n").lastIndexOf(`- Saved cards #${search}`) + 1;
    await page.click("#board-file .bf-opt", `Line ${copy} keeps #${search}`);
    await reviewed(page);
    await retype(page, (t) => t.replace(/(- Saved cards #)/, "- Another filler\n$1"));
    assert.equal(await page.eval<string>(`${area}.value`).then((v) => v.split("\n")[copy - 1]), `- Saved cards #${search}`, "the other copy now on the chosen line");
    assert.equal(await page.eval<number>(`${win}.querySelectorAll('.bf-opt[aria-pressed="true"]').length`), 0, "asked again, not kept for the other copy");
  });

  it("keeps what was typed when the window closes but by Cancel or a save, and opens on it again", async () => {
    const page = await openBoard();
    await openEditor(page);
    await retype(page, (t) => t.replace("- Coupon field", "- Coupon code field"));
    // A click beside the window, or another window opening, closes it as this does.
    await page.eval(`${win}.close()`);
    await page.click(".pv-ph .more");
    await page.click('.pv-ph .menu [data-key="edit-file"]');
    await page.waitFor(`${win}.open && ${area}.value.includes('- Coupon code field')`);
    await reviewed(page);
    assert.deepEqual([await page.eval<string>(`${SAVE}.textContent`), await page.eval<boolean>(`${SAVE}.disabled`)], ["Save 1 change", false]);
    await page.click("#board-file .bf-foot button", "Cancel");
    await page.waitFor(`!${win}.open`);
    await page.click(".pv-ph .more");
    await page.click('.pv-ph .menu [data-key="edit-file"]');
    await page.waitFor(`${win}.open && ${win}.querySelector('textarea.bf-area')?.value.length > 0`);
    assert.equal(await page.eval<string>(`${area}.value`), shop(), "Cancel dropped it");
    assert.deepEqual(await writes(page), []);
  });

  it("shows in its project a card a hand change took away, until answered: Put it back once, with its Undo, or It is deleted", async () => {
    const saved = idOf("Saved cards");
    const wrap = idOf("Gift wrap");
    fs.writeFileSync(shopFile(), shop().replace(new RegExp(`- Saved cards #${saved}\\n`), "").replace(new RegExp(`- Gift wrap #${wrap}\\n`), ""));
    const page = await openBoard();
    const notices = "[...document.querySelectorAll('#pv-col-Todo .pv-lost')].map((n) => n.textContent)";
    await page.waitFor(`document.querySelectorAll('#pv-col-Todo .pv-lost').length === 2`);
    const at = /^Needs youboard\.md changed outside the desk at \d\d:\d\d\. /;
    assert.deepEqual((await page.eval<string[]>(notices)).map((n) => n.replace(at, "")), [`#${saved} «Saved cards» is no longer on it.Put it backIt is deletedDeleted for good?`, `#${wrap} «Gift wrap» is no longer on it.Put it backIt is deletedDeleted for good?`], "«It is deleted» holds its question in the same cell");
    await shot(page, "1440-lost-notice");
    await page.click(`#pv-col-Todo .pv-lost[data-key="lost-${saved}"] button`, "Put it back");
    await page.waitFor(`${barText}.startsWith('Put back')`);
    assert.match(await page.eval<string>(barText), /^Put back "Saved cards" in To do\. No session holds it: nobody is told\.Undo\d+ s$/);
    assert.match(shop(), new RegExp(`- Saved cards #${saved}\\n`));
    await page.waitFor(`!document.querySelector('.pv-lost[data-key="lost-${saved}"]') && document.querySelector('[data-card="id:${saved}"]')`);
    // Never shown again once answered, and with no undo: it asks a second click, within its 3 s.
    const settle = `#pv-col-Todo .pv-lost[data-key="lost-${wrap}"] [data-key=settle]`;
    await page.click(settle);
    await page.waitFor(`document.querySelector('${settle}.armed')?.getAttribute('aria-label') === 'Deleted for good?' && window.moves.length === 1`);
    // Within the 3 s it asks: page.click would first wait for its countdown bar to stop moving.
    await page.eval(`document.querySelector('${settle}').click()`);
    await page.waitFor(`!document.querySelector('.pv-lost')`);
    assert.equal(shop().includes("Gift wrap"), false, "the board unwritten");
    assert.deepEqual((await writes(page)).map((w) => [w.route, w.body]), [["/api/boards/web-shop/put-back", { id: saved }], ["/api/boards/web-shop/settle", { id: wrap }]]);
    await page.click("#move-bar .mv-act", "Undo");
    await page.waitFor(`document.querySelector('.pv-lost[data-key="lost-${saved}"]')`);
    assert.doesNotMatch(shop(), /Saved cards/, "off the board again, its notice back");
  });

  it("edits the file on a phone: the text, then what saving does, then the foot in reach; the notice fits the screen", async () => {
    const search = idOf("Saved cards");
    const wrap = idOf("Gift wrap");
    fs.writeFileSync(shopFile(), shop().replace("## Done\n", `## Done\n- Saved cards again #${search}\n`).replace(new RegExp(`- Gift wrap #${wrap}\\n`), ""));
    const page = await openBoard(true);
    // Projects start folded on a phone: the notice shows above its project's folded line.
    await page.waitFor(`document.querySelector('#pv-col-Todo .pv-lost')`);
    assert.equal(await page.eval<boolean>("[...document.querySelectorAll('.pv-lost')].every((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })"), true, "inside the screen");
    await shot(page, "390-lost-twin");
    await openEditor(page, true);
    const fits = `(() => { const w = ${win}.getBoundingClientRect(), f = ${win}.querySelector('.bf-foot').getBoundingClientRect(), t = ${win}.querySelector('.bf-text').getBoundingClientRect(), s = ${win}.querySelector('.bf-side').getBoundingClientRect(); return [w.width === innerWidth, f.bottom <= innerHeight && f.top > 0, t.bottom <= s.top + 1, ${area}.getBoundingClientRect().right <= innerWidth]; })()`;
    assert.deepEqual(await page.eval<boolean[]>(fits), [true, true, true, true], "whole width; the foot on the screen; the text above what saving does");
    assert.equal(await page.eval<number>(`${win}.querySelectorAll('.bf-q').length`), 1);
    await shot(page, "390-edit-question");
    // A finger scrolls the window to the question first.
    await page.eval("document.querySelector('#board-file .bf-opt').scrollIntoView({ block: 'center' })");
    await page.tap("#board-file .bf-opt");
    await reviewed(page);
    assert.equal(await page.eval<boolean>(`${SAVE}.disabled`), false);
    await page.tap("#board-file .bf-save");
    await page.waitFor(`${barText}.startsWith('Saved board.md')`);
    await shot(page, "390-edit-saved");
  });
});
