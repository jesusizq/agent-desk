// The page in a real headless Chrome, over the demo store: a session's Status tab, from its project's board.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BOARDS_ROOT_MARK } from "../src/board/file.ts";
import type { Worktree } from "../src/core/protocol.ts";
import { tempHome } from "./helpers.ts";
import { arrived, fetchNow, open, openPhone, ownDesk, setupPage, SKIP, store } from "./page-harness.ts";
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

/** A key pressed as a keyboard does, with `modifiers` held (2: Ctrl). */
async function key(page: Page, k: string, code: string, vk: number, modifiers = 0): Promise<void> {
  for (const type of ["rawKeyDown", "char", "keyUp"]) {
    if (type === "char" && modifiers) continue;
    await page.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, modifiers, text: type === "char" ? k : undefined });
  }
}
/** What the open page's Status tab keeps of the boxes unfolded for other words, as an expression for page.eval. */
const writing = `(async () => [...(await import("/state.js")).ui.writing])()`;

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

  it("groups the board's columns as Waiting on you, In progress, To do and Done, each task with how it stands", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    assert.deepEqual(await page.eval<string[]>(heads), ["Waiting on you", "In progress", "To do · 3", "Done · 2 | main | 3 not pushed"]);
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('${group("Doing")} .st-t-n')].map((e) => e.firstChild.textContent)`), ["Order summary beside the cart", "Stripe webhooks", "Cart rebase on the new summary"]);
    assert.equal(await page.eval<string>(`document.querySelector('${group("Doing")} .st-t-s').textContent`), "Keeps the pay button in view at 1280 × 720.", "a task's first note under it");
    assert.ok((await page.eval<string[]>(texts(`.st-task[data-key="grp-Waiting"] .st-t-s`))).includes("you decide whether it ships this week"), "a waiting task says what it waits for");
    // The subtasks: counted on every card that has some, listed only In progress.
    assert.deepEqual(await page.eval<string[]>(texts(".st-prog")), ["2/3", "2/3", "0/1", "1/2"], "Waiting on you first: the copy of the card whose session asks");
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
    assert.match(waiting[0] ?? "", /^Order summary beside the cart2\/3Waits for your answer above\.$/, "its copy names no holder: its In progress row does");
    assert.equal(await page.eval<string>(`document.querySelector('${group("Waiting")} .st-t .st-m').className`), "st-m you");
    assert.ok((await page.eval<string[]>(texts(`.st-task[data-key="grp-Doing"] .st-tag.you`))).includes("Waits for your answer"), "its In progress card says it waits too");
    assert.deepEqual(await page.eval<string[]>(texts(".st-needs .st-q-meta > span")), ["Question", "2 replies ago", "· Order summary beside the cart"]);
    assert.equal(await page.eval<string>(`document.querySelector('${status} .st-needs .st-h').textContent`), "Needs you1");
  });

  it("keeps the box for other words behind Write something else, which unfolds and focuses it", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const card = `${status} .st-q`;
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('${card} .answer > .compose')).display`), "none", "the box waits behind its link");
    assert.deepEqual(await page.eval<string[]>(texts(".st-q .answer .opts .opt-text")), ["Yes, delete them", "No, I will free space myself"]);
    await page.click(`${card} .st-q-foot .linkish`, "Write something else");
    await page.waitFor(`getComputedStyle(document.querySelector('${card} .answer > .compose')).display !== 'none' && document.activeElement === document.querySelector('${card} textarea')`);
    assert.deepEqual(await page.eval<string[]>(texts(".st-q .st-q-foot button")), ["Dismiss"], "unfolded, the link goes");
  });

  it("answers in place: an option's click sends exactly its text to the session that asked, and Dismiss dismisses", async () => {
    await ownDesk(async (page, own) => {
      await openStatus(page, "checkout redesign");
      const [asked] = own.openQuestions("demo-checkout");
      assert.ok(asked);
      await page.click(`${status} .st-q .answer .opts button`, "Yes, delete them");
      await page.waitFor(`!document.querySelector('${status} .st-q')`);
      assert.deepEqual(own.takeInbox("demo-checkout").map((e) => [e.questionId, e.answer, e.message]), [[asked.id, "Yes, delete them", undefined]]);
      assert.equal(own.getQuestion(asked.id)?.answer?.via, "desk");
      const next = own.ask({ sessionId: "demo-checkout", kind: "question", text: "Dismissed from Status?", options: ["A", "B"] });
      await fetchNow(page);
      await page.waitFor(`document.querySelector('${status} .st-q')?.textContent.includes('Dismissed from Status?')`);
      await page.click(`${status} .st-q .st-q-foot button`, "Dismiss");
      await page.waitFor(`!document.querySelector('${status} .st-q')`);
      assert.equal(own.getQuestion(next.id)?.status, "dismissed");
      assert.deepEqual(own.takeInbox("demo-checkout"), [], "nothing sent to the session");
    });
  });

  it("picks an option with a digit as the conversation's box does, unfolding the box, never sending; Enter sends it", async () => {
    await ownDesk(async (page, own) => {
      await openStatus(page, "checkout redesign");
      const [asked] = own.openQuestions("demo-checkout");
      assert.ok(asked);
      const card = `document.querySelector('${status} .st-q')`;
      const box = `${card}.querySelector('.answer > .compose textarea')`;
      // Typed in a text field, or with a modifier held, a digit is not the tab's.
      await page.click(`${SESSION} .chat-footer textarea`);
      await key(page, "1", "Digit1", 49);
      assert.equal(await page.eval<string>(`document.querySelector('${SESSION} .chat-footer textarea').value`), "1", "the digit is written in the box it was typed in");
      await page.eval("document.activeElement.blur()");
      await key(page, "1", "Digit1", 49, 2);
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(await page.eval(`[${box}.value, ${card}.classList.contains('short')]`), ["", true], "Ctrl+1 picks nothing");
      await key(page, "2", "Digit2", 50);
      await page.waitFor(`${box}.value === 'No, I will free space myself' && !${card}.classList.contains('short') && document.activeElement === ${box}`);
      assert.equal(await page.eval<string>(`[...${card}.querySelectorAll('.opts button')].find((b) => b.textContent.includes('No, I will')).getAttribute('aria-pressed')`), "true");
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(own.getQuestion(asked.id)?.status, "open", "a digit alone never sends");
      await page.press("Enter");
      await page.waitFor(`!document.querySelector('${status} .st-q')`);
      assert.deepEqual(own.takeInbox("demo-checkout").map((e) => [e.questionId, e.answer]), [[asked.id, "No, I will free space myself"]]);
    });
  });

  it("forgets a box unfolded for other words once its question is no longer open", async () => {
    await ownDesk(async (page, own) => {
      await openStatus(page, "checkout redesign");
      const [asked] = own.openQuestions("demo-checkout");
      assert.ok(asked);
      await page.click(`${status} .st-q .st-q-foot .linkish`, "Write something else");
      await page.waitFor(`!document.querySelector('${status} .st-q').classList.contains('short')`);
      assert.deepEqual(await page.eval<string[]>(writing), [asked.id]);
      own.dismiss(asked.id);
      await fetchNow(page);
      await page.waitFor(`!document.querySelector('${status} .st-q')`);
      assert.deepEqual(await page.eval<string[]>(writing), []);
    });
  });

  it("brings a question that arrives while Status shows in softly", async () => {
    await ownDesk(async (page, own) => {
      await openStatus(page, "checkout redesign");
      // Every animation played on a question card of the tab, by its key.
      await page.eval(`(() => { window.came = []; const real = Element.prototype.animate; Element.prototype.animate = function (frames, options) { if (this.matches('${status} .st-q')) window.came.push([this.dataset.key, JSON.stringify(frames)]); return real.call(this, frames, options); }; })()`);
      const q = own.ask({ sessionId: "demo-checkout", kind: "question", text: "Arrived on Status?", options: ["Yes", "No"] });
      await fetchNow(page);
      await page.waitFor(`document.querySelectorAll('${status} .st-q').length === 2`);
      await page.waitFor(`window.came.some(([k]) => k === 'ask-${q.id}')`);
      const came = await page.eval<[string, string][]>("window.came");
      assert.ok(came.every(([k]) => k === `ask-${q.id}`), `only the new card moves: ${came.map(([k]) => k).join()}`);
      assert.match(came[0]?.[1] ?? "", /"opacity":0/, "it fades in");
      assert.equal(await page.eval<boolean>(`document.activeElement?.closest('${status} .st-q') != null`), false, "the focus stays where it was");
    });
  });

  it("finds in the conversation from Status: Ctrl+F or the search button shows it with the focus in the search box", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const found = `document.querySelector('${SESSION} .session-body[data-part="conversation"]') && document.activeElement?.matches('${SESSION} .find-bar input')`;
    await key(page, "f", "KeyF", 70, 2);
    await page.waitFor(found);
    await page.press("Escape");
    await page.waitFor(`!document.querySelector('${SESSION} .find-bar')`);
    await page.click(`${SESSION} .ptab`, "Status");
    await page.waitFor(`document.querySelector('${status} .st-grid')`);
    await page.click(`${SESSION} .find-open`);
    await page.waitFor(found);
  });

  it("has the tabs pattern: each tab controls the panel, the one shown is the one Tab stops at, Left and Right move between them", async () => {
    const page = await open();
    await openStatus(page, "checkout redesign");
    const tabs = `[...document.querySelectorAll('${SESSION} .ptab')].map((t) => [t.id, t.getAttribute('role'), t.getAttribute('aria-selected'), t.getAttribute('aria-controls'), t.getAttribute('tabindex')].join(' '))`;
    const panel = `(() => { const b = document.querySelector('${SESSION} .session-body'); return [b.id, b.getAttribute('role'), b.getAttribute('aria-labelledby'), b.dataset.part].join(' '); })()`;
    assert.deepEqual(await page.eval<string[]>(tabs), ["ptab-status tab true session-tabpanel 0", "ptab-conversation tab false session-tabpanel -1"]);
    assert.equal(await page.eval<string>(panel), "session-tabpanel tabpanel ptab-status status");
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelector('${SESSION} [role=tablist]').children].map((c) => c.getAttribute('role'))`), ["tab", "tab"], "the tablist holds only its tabs");
    await page.eval(`document.getElementById('ptab-status').focus()`);
    await page.press("ArrowRight");
    await page.waitFor(`document.activeElement?.id === 'ptab-conversation' && ${panel} === 'session-tabpanel tabpanel ptab-conversation conversation'`);
    assert.deepEqual(await page.eval<string[]>(tabs), ["ptab-status tab false session-tabpanel -1", "ptab-conversation tab true session-tabpanel 0"]);
    await page.press("ArrowRight");
    await page.waitFor(`document.activeElement?.id === 'ptab-status' && ${panel} === 'session-tabpanel tabpanel ptab-status status'`);
    await page.press("ArrowLeft");
    await page.waitFor(`document.activeElement?.id === 'ptab-conversation' && ${panel} === 'session-tabpanel tabpanel ptab-conversation conversation'`);
    await page.click(`${SESSION} .pchips button.chip`, "More");
    await page.waitFor(`document.querySelector('${SESSION} .ppart')`);
    assert.deepEqual(await page.eval<string[]>(tabs), ["ptab-status tab false  -1", "ptab-conversation tab false  0"], "a part in the tabpanel's place: no tab selected, none controls it");
    assert.equal(await page.eval<string>(`document.querySelector('${SESSION} .session-body').getAttribute('role')`), null);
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
    assert.equal(await page.eval<string>(`document.querySelector('${status} .st-note').textContent`), "No board for this project yet.", "no command suggested: the board's CLI refuses some project names");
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

  it("says what of the checkout is not pushed on How the work stands' head when no Done group shows it", async () => {
    const page = await open();
    const board = path.join(root, "web-shop", "board.md");
    const stands = `[...document.querySelectorAll('${status} .st-board > .st-h .st-tag')].map((t) => t.className + ' ' + t.textContent)`;
    await openStatus(page, "checkout redesign");
    assert.deepEqual(await page.eval<string[]>(stands), [], "Done says it: not twice");
    try {
      fs.writeFileSync(board, SHOP_BOARD.slice(0, SHOP_BOARD.indexOf("## Done")), { mode: 0o600 });
      await fetchNow(page);
      await page.waitFor(`!document.querySelector('${group("Done")}') && ${stands}.join() === 'st-tag main,st-tag warn 3 not pushed'`);
      fs.rmSync(board);
      await fetchNow(page);
      await page.waitFor(`document.querySelector('${status} .st-note')?.textContent === 'No board for this project yet.' && ${stands}.join() === 'st-tag main,st-tag warn 3 not pushed'`);
    } finally {
      fs.writeFileSync(board, SHOP_BOARD, { mode: 0o600 });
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
