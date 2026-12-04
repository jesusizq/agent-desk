// The page in a real headless Chrome, over the demo store: a session's Status tab, from its project's board.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BOARDS_ROOT_MARK } from "../src/board/file.ts";
import type { Worktree } from "../src/core/protocol.ts";
import { tempHome } from "./helpers.ts";
import { arrived, fetchNow, open, openPhone, setupPage, SKIP, store } from "./page-harness.ts";
import { type Page } from "./browser.ts";

/** The web shop's board: this session's card, another known session's, one of a session the desk does not know, and the rest. */
const SHOP_BOARD = `# web-shop

## Doing
- Order summary beside the cart [lock] demo-checkout
  - [x] Summary column on desktop
  - [x] Pay button variants in Storybook
  - [ ] Checkout e2e suite green
  Keeps the pay button in view at 1280 × 720.
  [[src/checkout/OrderSummary.tsx]]
- Stripe webhooks [lock] demo-pagos
  - [ ] Idempotent retries
- Cart rebase on the new summary [lock] 0a1b2c3d

## Waiting
- Try the new checkout on staging
  waits: you decide whether it ships this week

## Todo
- Coupon field
  - [ ] Field
  - [x] Validation
- Saved cards
- <img src=x onerror="window.pwned=1"> & <b>bold</b>
  [[<script>alert(1)</script>.md]]

## Done
- Remove the old cart drawer (4f2a9c1)
  Merged after 3 review rounds.
- Price formatting per locale
`;

const SESSION = "#session";
const status = `${SESSION} .session-body[data-part="status"]`;
/** The texts of a part of the open panel's Status tab, as an expression for page.eval. */
const texts = (selector: string) => `[...document.querySelectorAll('${status} ${selector}')].map((e) => e.textContent.trim())`;
/** The heads of the groups, each part of one apart, as an expression for page.eval. */
const heads = `[...document.querySelectorAll('${status} .st-gh')].map((g) => [...g.childNodes].map((n) => n.textContent).join(" | "))`;
/** A group of How the work stands, by its board column. */
const group = (column: string) => `${status} .st-task[data-key="grp-${column}"]`;

async function openStatus(page: Page, title: string, phone = false): Promise<void> {
  if (phone) {
    await page.tap(".tabbar button", "Sessions");
    await page.tap(".scard", title);
  } else await page.click(".scard", title);
  await page.waitFor(`${arrived("session")} && document.querySelector('${status} .st-grid')`);
}

describe("page: a session's Status tab", SKIP, () => {
  setupPage();
  let root = "";
  let saved: string | undefined;
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(tempHome(), "boards");
    fs.mkdirSync(path.join(root, "web-shop"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, "web-shop", "board.md"), SHOP_BOARD, { mode: 0o600 });
    fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "agent-desk boards\n", { mode: 0o600 }); // a root the desk made: it reads the boards in it
    process.env.AGENT_DESK_BOARDS = root;
    // The web shop's main checkout, which the checkout session works in, with three commits not pushed.
    const scan = store.listProjectScans().find((p) => p.name === "web-shop");
    assert.ok(scan, "the demo has the web shop's checkouts");
    store.putProjectScan({ ...scan, worktrees: scan.worktrees.map((w) => (w.main ? { ...w, upstream: "origin/main", unpushed: 3 } : w)) });
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("opens a session on its Status tab, the conversation a click away with its replies, and Status again at the next opening", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    await page.waitFor(`document.querySelector('${SESSION} .ptab[data-tab="conversation"] em')?.textContent === '2'`);
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('${SESSION} .ptab')].map((t) => t.getAttribute('aria-selected') + ' ' + t.textContent)`), ["true Status", "false Conversation2"], "the conversation's tab counts the session's replies");
    assert.match(await page.eval<string>(`document.querySelector('${SESSION} .ptabs .st-src').textContent`), /^From the project board · updated (just now|\d+ min ago)$/);
    assert.equal(await page.eval<boolean>(`!!document.querySelector('${SESSION} .conversation.chat:not(.st-out)')`), false, "the conversation is not drawn under Status");
    await page.click(`${status} .st-to-conv`, "See the conversation · 2 replies");
    await page.waitFor(`document.querySelector('${SESSION} .session-body[data-part="conversation"] .conversation.chat .msg')`);
    assert.equal(await page.eval<string>(`document.querySelector('${SESSION} .ptab[aria-selected="true"]').textContent`), "Conversation2");
    await page.click(`${SESSION} .ptab`, "Status");
    await page.waitFor(`document.querySelector('${status} .st-grid')`);
    await page.click(`${SESSION} .ptab`, "Conversation");
    await page.press("Escape");
    await page.waitFor(`!document.getElementById('session').open`);
    await page.click(".scard", "checkout redesign");
    await page.waitFor(`${arrived("session")} && document.querySelector('${status} .st-grid')`);
  });

  it("groups the board's columns as In progress, Waiting on you, To do and Done, each task with how it stands", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    assert.deepEqual(await page.eval<string[]>(heads), ["In progress", "Waiting on you", "To do · 3", "Done · 2 | main | 3 not pushed"]);
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('${group("Doing")} .st-t-n')].map((e) => e.firstChild.textContent)`), ["Order summary beside the cart", "Stripe webhooks", "Cart rebase on the new summary"]);
    assert.equal(await page.eval<string>(`document.querySelector('${group("Doing")} .st-t-s').textContent`), "Keeps the pay button in view at 1280 × 720.", "a task's first note under it");
    assert.ok((await page.eval<string[]>(texts(`.st-task[data-key="grp-Waiting"] .st-t-s`))).includes("you decide whether it ships this week"), "a waiting task says what it waits for");
    // The subtasks: counted on every card that has some, listed only In progress.
    assert.deepEqual(await page.eval<string[]>(texts(".st-prog")), ["2/3", "0/1", "2/3", "1/2"]);
    assert.deepEqual(await page.eval<string[]>(texts(`.st-task[data-key="grp-Doing"] .st-gh + .st-t .st-sub li`)), ["Summary column on desktop", "Pay button variants in Storybook", "Checkout e2e suite green"]);
    assert.equal(await page.eval<number>(`document.querySelectorAll('${status} .st-sub').length`), 2, "only the two In progress cards with subtasks list them");
    assert.equal(await page.eval<number>(`document.querySelectorAll('${group("Todo")} .st-sub, ${group("Waiting")} .st-sub, ${group("Done")} .st-sub').length`), 0);
    // A link is plain text: the desk opens no paths.
    assert.equal(await page.eval<string>(`document.querySelector('${group("Doing")} .st-tag.link').textContent`), "src/checkout/OrderSummary.tsx");
    assert.equal(await page.eval<number>(`document.querySelectorAll('${status} .st-board a').length`), 0, "the board has no links out");
  });

  it("puts the task of a session that waits on a question also under Waiting on you, and the question carries the task's name", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const waiting = await page.eval<string[]>(`[...document.querySelectorAll('${group("Waiting")} .st-t')].map((t) => t.textContent)`);
    assert.match(waiting[0] ?? "", /^Order summary beside the cart2\/3Waits for your answer above\.This session$/);
    assert.equal(await page.eval<string>(`document.querySelector('${group("Waiting")} .st-t .st-m').className`), "st-m you");
    assert.ok((await page.eval<string[]>(texts(`.st-task[data-key="grp-Doing"] .st-tag.you`))).includes("Waits for your answer"), "its In progress card says it waits too");
    assert.deepEqual(await page.eval<string[]>(texts(".st-needs .st-q-meta > span")), ["Question", "2 replies ago", "· Order summary beside the cart"]);
    assert.equal(await page.eval<string>(`document.querySelector('${status} .st-needs .st-h').textContent`), "Needs you1");
  });

  it("answers in place: a choice is a click, other words behind Write something else, and Dismiss", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const card = `${status} .st-q`;
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('${card} .answer > .compose')).display`), "none", "the box waits behind its link");
    assert.deepEqual(await page.eval<string[]>(texts(".st-q .answer .opts .opt-text")), ["Yes, delete them", "No, I will free space myself"]);
    await page.click(`${card} .st-q-foot .linkish`, "Write something else");
    await page.waitFor(`getComputedStyle(document.querySelector('${card} .answer > .compose')).display !== 'none' && document.activeElement === document.querySelector('${card} textarea')`);
    assert.deepEqual(await page.eval<string[]>(texts(".st-q .st-q-foot button")), ["Dismiss"], "unfolded, the link goes");
  });

  it("tags each card with who holds it: this session, another one (opening it), or one the desk does not know", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const tags = await page.eval<string[]>(`[...document.querySelectorAll('${group("Doing")} .st-t')].map((t) => [...t.querySelectorAll(':scope > .st-t-b > .st-t-tags > .st-tag:not(.link):not(.you)')].map((x) => x.tagName + ' ' + x.textContent).join())`);
    assert.deepEqual(tags, ["SPAN This session", "BUTTON payment webhooks", "SPAN Another session"]);
    await page.click(`${group("Doing")} button.st-tag.other`, "payment webhooks");
    await page.waitFor(`document.querySelector('#session .dhead')?.textContent.includes('payment webhooks') && document.querySelector('${status} .st-grid')`);
  });

  it("shows the session's running agents under the card it holds, and on a Running row when it holds none, with no board said so", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const own = `${group("Doing")} .st-gh + .st-t`;
    await page.waitFor(`document.querySelector('${own} .st-run .arow')`);
    const agents = await page.eval<string[]>(`[...document.querySelectorAll('${own} .st-run .agoal')].map((g) => g.textContent)`);
    assert.ok(agents.includes("Order summary beside the cart"), "its agents at work are listed under its card");
    assert.ok(!agents.includes("Three pay button variants"), "finished ones are not");
    assert.equal(await page.eval<number>(`document.querySelectorAll('${status} .st-run').length`), 1, "only under the card it holds");
    assert.equal(await page.eval<string>(`document.querySelector('${own} .st-run .msg-meta').textContent.trim()`).then((t) => t.split(" ")[0]), "Working", "its own turn first");
    await page.press("Escape");
    await page.waitFor(`!document.getElementById('session').open`);
    await openStatus(page, "VAT rounding");
    assert.deepEqual(await page.eval<string[]>(heads), ["In progress"]);
    assert.equal(await page.eval<string>(`document.querySelector('${group("Doing")} .st-t .st-t-n').textContent`), "Running");
    await page.waitFor(`document.querySelector('${group("Doing")} .st-run .arow')`);
    assert.equal(await page.eval<string>(`document.querySelector('${status} .st-note').textContent`), "No board for this project yet: the session keeps it with agent-desk board");
    assert.equal(await page.eval<boolean>(`!!document.querySelector('${SESSION} .ptabs .st-src')`), false, "no board, nothing beside the tabs");
  });

  it("shows a board that cannot be read as such, with why, never as empty", async () => {
    const page = await open();
    fs.mkdirSync(path.join(root, "invoices-api", "board.md"), { recursive: true });
    try {
      await fetchNow(page);
      await openStatus(page, "VAT rounding");
      await page.waitFor(`document.querySelector('${status} .st-note.bad')`);
      assert.equal(await page.eval<string>(`document.querySelector('${status} .st-note.bad').textContent`), "The project board could not be read: board.md is not a file; a board is a plain file");
      assert.equal(await page.eval<string>(`document.querySelector('${status} .st-note.bad').getAttribute('role')`), "status");
    } finally {
      fs.rmSync(path.join(root, "invoices-api"), { recursive: true });
    }
  });

  it("says on the Done group what of the checkout is not pushed: the count, no upstream, or nothing once all is pushed", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const push = `[...document.querySelectorAll('${group("Done")} .st-gh .st-tag')].map((t) => t.className + ' ' + t.textContent)`;
    assert.deepEqual(await page.eval<string[]>(push), ["st-tag main", "st-tag warn 3 not pushed"]);
    const scan = store.listProjectScans().find((p) => p.name === "web-shop");
    assert.ok(scan);
    const main = (more: Partial<Worktree>) =>
      store.putProjectScan({ ...scan, worktrees: scan.worktrees.map((w) => { if (!w.main) return w; const { upstream: _u, unpushed: _n, noUpstream: _x, ...rest } = w; return { ...rest, ...more }; }) });
    try {
      main({ noUpstream: true });
      await fetchNow(page);
      await page.waitFor(`${push}.join() === 'st-tag main,st-tag warn no upstream'`);
      main({ upstream: "origin/main", unpushed: 0 });
      await fetchNow(page);
      await page.waitFor(`${push}.length === 0 && document.querySelector('${group("Done")} .st-gh').textContent === 'Done · 2'`);
    } finally {
      main({ upstream: "origin/main", unpushed: 3 });
    }
  });

  it("lists the session's open review under Waiting on you with its progress, and opens it", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const review = `[...document.querySelectorAll('${group("Waiting")} .st-t')].find((t) => t.textContent.includes('Checkout copy proposals'))`;
    assert.match(await page.eval<string>(`${review}.textContent`), /^Checkout copy proposals(\d+ of \d+ reviewed)?Open review ›$/);
    await page.eval(`${review}.querySelector('button.st-tag').click()`);
    await page.waitFor(`${arrived("review")} && document.querySelector('#review iframe')`);
  });

  it("folds Done to one line on a phone, which a tap unfolds", async () => {
    const page = await openPhone();
    await openStatus(page, "checkout redesign", true);
    const list = `getComputedStyle(document.querySelector('${group("Done")} .st-done-list')).display`;
    assert.equal(await page.eval<string>(list), "none");
    assert.equal(await page.eval<string>(`document.querySelector('${group("Done")} .st-done-sum').textContent`), "Remove the old cart drawer (4f2a9c1) · Price formatting per locale ›");
    await page.eval(`document.querySelector('${group("Done")} .st-done-sum').scrollIntoView({ block: "center" })`);
    await page.tap(`${group("Done")} .st-done-sum`);
    await page.waitFor(`${list} !== 'none' && !document.querySelector('${group("Done")} .st-done-sum')`);
    assert.deepEqual(await page.eval<string[]>(texts(`.st-task[data-key="grp-Done"] .st-done-list .st-t-n`)), ["Remove the old cart drawer (4f2a9c1)", "Price formatting per locale"]);
  });

  it("shows on the desktop what is Done in full, with no line to unfold", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    assert.notEqual(await page.eval<string>(`getComputedStyle(document.querySelector('${group("Done")} .st-done-list')).display`), "none");
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('${group("Done")} .st-done-sum')).display`), "none");
  });

  it("draws the board's text as text: markup in a title or a link is shown, never run", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const todo = await page.eval<string>(`document.querySelector('${group("Todo")} .st-todo').textContent`);
    assert.equal(todo, `Coupon field1/2 · Saved cards · <img src=x onerror="window.pwned=1"> & <b>bold</b>`);
    assert.equal(await page.eval<number>(`document.querySelectorAll('${status} .st-board :is(img, b, script)').length`), 0, "no element made from the board's text");
    assert.equal(await page.eval<unknown>("window.pwned"), undefined);
  });
});
