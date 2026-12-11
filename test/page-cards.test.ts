// The page in a real headless Chrome: each board card carries the session that holds it. What the session
// needs from the developer (a question, a review, a failure) and its results not seen are inside that card,
// which shows in Waiting on you while it needs them; a session holding no card gets a dotted one; a click
// opens the card's detail beside the board, full screen on a phone.
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { tempHome } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, open, openDetail, ownDesk, ownPhone, setFolded, setupPage, SKIP, STILL } from "./page-harness.ts";
import { Store } from "../src/store/store.ts";

/** The web shop's board with a card for the demo's ended session, whose review then waits in it. */
const SHOP = SHOP_BOARD.replace("## Waiting\n", "## Waiting\n- Landing hero headlines [lock] demo-landing\n  waits: your pick among the six headlines\n");
const texts = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
/** A card of the board by its title, where it is drawn. */
const card = (title: string) => `document.querySelector('.pv-board .pv-card[data-title=${JSON.stringify(title)}]')`;
/** The column a card is drawn in. */
const drawnIn = (title: string) => `(${card(title)}?.closest('.pv-col')?.dataset.column ?? null)`;

/** A session at work in web-shop holding no card: its dotted card, «lint fixes», In progress. */
function looseSession(own: Store): void {
  own.upsertSession({ id: "demo-loose", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "lint fixes", state: "working" });
  own.updateSession("demo-loose", (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
}

describe("page: board cards carry the session that holds them", SKIP, () => {
  setupPage();
  let saved: string | undefined;
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    const root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD });
    process.env.AGENT_DESK_BOARDS = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("puts a session's question, review, failure and results not seen inside the card it holds, a line each, the card in Waiting on you with its column as a tag", async () => {
    const page = await open();
    assert.equal(await page.eval(drawnIn("Order summary beside the cart")), "Waiting", "risen, its session asks");
    const order = card("Order summary beside the cart");
    assert.deepEqual(await page.eval<string[]>(`[...${order}.querySelectorAll('.pv-need, .rv-sline')].map((e) => e.textContent.trim())`), [
      "Question The e2e run failed: the disk is full. Shall I delete the 4 agent worktrees already merged (14 GB)? 2 options",
      "ReviewCheckout copy proposals · Round 2 · 3 of 6Continue ›",
      "Failed Checkout e2e: failed, disk full · Ran out of space while writing the Playwright traces.Dismiss",
    ], "the e2e agent's failure once: its session told of it by that failed result");
    assert.deepEqual(await page.eval<string[]>(`[...${order}.querySelectorAll('.pv-r')].map((e) => e.querySelector('.pv-r-t').textContent + ' ' + e.querySelector('.chip').textContent)`), ["Three pay button variants New", "Checkout: before and after New"], "newest first");
    assert.deepEqual(await page.eval<string[]>(`[...${order}.querySelectorAll('.pv-foot > *')].map((e) => e.textContent)`), ["checkout redesign · 2 agents working", "In progress"], "who it is, and the column it stays in");
    assert.equal(await page.eval<string>(`${order}.dataset.column`), "Doing", "on the board it does not move");
    // Each thing once: not repeated as a card of its own, nor In progress.
    assert.equal(await page.eval<number>("[...document.querySelectorAll('.pv-board .pv-card')].filter((c) => c.textContent.includes('Checkout copy proposals')).length"), 1);
    assert.equal(await page.eval<boolean>("!!document.querySelector('.pv-doing .pv-card[data-title=\"Order summary beside the cart\"]')"), false);
    // A card the board has Waiting rises too while its session's review waits, its column said.
    const landing = card("Landing hero headlines");
    assert.equal(await page.eval(drawnIn("Landing hero headlines")), "Waiting");
    assert.deepEqual(await page.eval<string[]>(`[...${landing}.querySelectorAll('.pv-foot .chip')].map((e) => e.textContent)`), ["Its session ended", "Waiting"]);
    assert.ok(await page.eval<boolean>(`${landing}.parentElement.dataset.key === 'n-web-shop'`), "above the board's Waiting cards");
  });

  it("opens the oldest question in its card, answerable there; answered, its card goes back to its column and the next question opens", () =>
    ownDesk(async (page, own) => {
      const open = "document.querySelector('.pv-card.next:not([data-leaving])')";
      await page.waitFor(`${open}?.dataset.title === 'Per-line VAT rounding'`);
      assert.match(await page.eval<string>(`${open}.querySelector('.qtext').textContent`), /^Should VAT be rounded per line or on the invoice total\?/);
      assert.deepEqual(await page.eval<string[]>(`[...${open}.querySelectorAll('.opts button')].map((b) => b.textContent.replace(/^\\d/, ''))`), ["Per line, like the customer's PDF", "On the total, as now"]);
      assert.ok(await page.eval<boolean>(`!!${open}.querySelector('textarea') && !!${open}.querySelector('.go-link') && [...${open}.querySelectorAll('button')].some((b) => b.textContent === 'Dismiss')`), "its own words, its terminal, Dismiss");
      assert.equal(await page.eval(drawnIn("Per-line VAT rounding")), "Waiting");
      await page.click(".pv-card.next .opts button", "Per line, like the customer's PDF");
      await page.waitFor(`document.querySelector('.pv-card.next.resolved[data-title="Per-line VAT rounding"]')`);
      const vat = own.listQuestions().find((q) => q.text.startsWith("Should VAT be rounded"));
      assert.equal(vat?.answer?.text, "Per line, like the customer's PDF", "delivered as shown, to the session that asked");
      await page.waitFor(`${drawnIn("Per-line VAT rounding")} === 'Doing'`, 8000);
      await page.waitFor(`${open}?.dataset.title === 'Order summary beside the cart'`);
      assert.equal(await page.eval<boolean>(`!!document.querySelector('.pv-doing .pv-card[data-title="Per-line VAT rounding"] .pv-agents')`), true, "back In progress with its session's agents");
    }),
  );

  it("takes a failure off its card with its ×, as seen; the card stays while its session asks", () =>
    ownDesk(async (page, own) => {
      const failed = `${card("Order summary beside the cart")}.querySelector('.pv-need.failed[data-key^="f-"]')`;
      await page.waitFor(failed);
      await page.eval(`${failed}.querySelector('.rdismiss').click()`);
      await page.waitFor(`!${failed}`);
      assert.ok(own.listResults().find((r) => r.status === "failed")?.seenAt, "marked seen");
      assert.equal(await page.eval(drawnIn("Order summary beside the cart")), "Waiting");
    }),
  );

  it("leads from «Its session ended» to that session's conversation", async () => {
    const page = await open();
    const tag = `${card("Landing hero headlines")}.querySelector('button.chip.ended')`;
    await page.waitFor(tag);
    assert.equal(await page.eval<string>(`${tag}.title`), "See what «landing headlines» did: its conversation");
    await page.eval(`${tag}.click()`);
    await page.waitFor(arrived("session"));
    assert.equal(await page.eval<string>("document.querySelector('#session .ptab[aria-selected=\"true\"]').dataset.tab"), "conversation");
    assert.match(await page.eval<string>("document.querySelector('#session .dhead h3').textContent"), /landing headlines/);
    // A lock the desk knows no session for leads nowhere: no conversation to show.
    assert.equal(await page.eval<string>(`${card("Credit notes rounding")}.querySelector('.chip.ended').tagName`), "SPAN");
  });

  it("draws a session holding no card dotted: In progress while it works without one, in Waiting on you while it asks", () =>
    ownDesk(
      async (page, own) => {
        const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-loose\"]')";
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes is working without a card");
        const asked = own.ask({ sessionId: "demo-loose", kind: "question", text: "Fix the lint errors in the vendored files too?", options: ["Yes", "No"] });
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Waiting'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t > span').textContent`), "lint fixes is waiting on you without a card", "what it does now: it asks");
        assert.match(await page.eval<string>(`${dotted}.querySelector('.pv-need').textContent`), /^Question Fix the lint errors in the vendored files too\? 2 options$/);
        assert.equal(await page.eval<number>("document.querySelectorAll('.pv-card.nocard[data-key=\"nc-demo-loose\"]').length"), 1, "once");
        own.dismiss(asked.id);
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes is working without a card");
      },
      looseSession,
    ),
  );

  it("opens a card's detail beside the board, its results seen from then on, a failure left until dismissed; Escape closes it", () =>
    ownDesk(async (page, own) => {
      await page.waitFor(card("Order summary beside the cart"));
      await openDetail(page, "Order summary beside the cart");
      const d = "document.querySelector('.pv-detail')";
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-h")), ["Waits for your answer", "Subtasks · 2 of 3", "Session", "Results · 2"], "and no recent changes");
      assert.match(await page.eval<string>(`${d}.querySelector('.pvd-sub').textContent`), /^web-shop·In progress·Waits for your answer·(now|\d+ min)$/);
      assert.equal(await page.eval<string>(`${d}.querySelector('.pvd-note').textContent`), "Keeps the pay button in view at 1280 × 720.src/checkout/OrderSummary.tsx");
      assert.ok(await page.eval<boolean>(`${d}.querySelector('.next .qtext').textContent.startsWith('The e2e run failed')`), "its question open to answer");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-sub-l li")), ["Summary column on desktop", "Pay button variants in Storybook", "Checkout e2e suite green"]);
      assert.match(await page.eval<string>(`${d}.querySelector('.pvd-ses').textContent`), /^checkout redesign Needs you/);
      assert.ok((await page.eval<string[]>(texts(".pv-detail .pv-agents .agoal"))).includes("Accessibility audit"), "its agents");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .rtile .rt")), ["Three pay button variants", "Checkout: before and after"], "its results, newest first");
      assert.equal(await page.eval<boolean>(`${d}.getBoundingClientRect().right <= innerWidth && document.querySelector('.pv-waiting').getBoundingClientRect().left < ${d}.getBoundingClientRect().left`), true, "beside the board, Waiting on you in sight");
      // Opened, the results it shows are seen: off its card; a failure stays until dismissed.
      await page.waitFor(`!${card("Order summary beside the cart")}.querySelector('.pv-r')`);
      const seen = Object.fromEntries(own.listResults().filter((r) => r.sessionId === "demo-checkout").map((r) => [r.title, !!r.seenAt]));
      assert.deepEqual(seen, { "Checkout: before and after": true, "Three pay button variants": true, "Checkout e2e: failed, disk full": false });
      assert.equal(await page.eval<boolean>(`!!${card("Order summary beside the cart")}.querySelector('.pv-need.failed[data-key^="f-"]')`), true);
      await page.press("Escape");
      await page.waitFor(`!${d}`);
      assert.equal(await page.eval<string>("document.activeElement.dataset.title"), "Order summary beside the cart", "the focus back on its card");
      // From the keyboard, Space opens it (Enter is «Move to…»).
      for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, ...(type === "keyDown" ? { text: " " } : {}) });
      await page.waitFor(`document.activeElement === document.querySelector('.pv-detail h2')`);
      await page.press("Escape");
      await page.waitFor(`!${d}`);
      // A sparse card: no subtasks, no session, no results.
      await openDetail(page, "Saved cards");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-h")), ["Subtasks", "Session"]);
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-part .faint")), ["This card has no subtasks", "No session holds this card"]);
      await page.click(".pv-detail .pvd-close");
      await page.waitFor(`!${d}`);
      // A card whose session ended leads to what it did; it waits for what the board says.
      await openDetail(page, "Landing hero headlines");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-h")), ["Waits for", "Subtasks", "Session"]);
      assert.equal(await page.eval<string>(`${d}.querySelector('.pvd-box').textContent`), "your pick among the six headlines");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-ses button")), ["Its session ended"], "one way to what it did");
      await page.click(".pv-detail .pvd-ses .chip.ended");
      await page.waitFor(arrived("session"));
      assert.equal(await page.eval<string>("document.querySelector('#session .ptab[aria-selected=\"true\"]').dataset.tab"), "conversation");
    }),
  );

  it("keeps a review opened in its card without raising it; an agent failed raises its card until its session's next turn", () =>
    ownDesk(async (page, own) => {
      const landing = card("Landing hero headlines");
      await page.waitFor(`${landing}?.parentElement.dataset.key === 'n-web-shop'`);
      const review = own.listReviews().find((r) => r.title === "Landing hero headlines");
      assert.ok(review);
      own.markReviewOpened(review.id);
      // Opened, it waits at the developer's pace: back among the board's Waiting cards, its line still in the card.
      await page.waitFor(`${landing}?.parentElement.dataset.key === 'g-web-shop'`);
      assert.match(await page.eval<string>(`${landing}.querySelector('.rv-sline').textContent`), /^ReviewLanding hero headlines/);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Doing");
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      assert.deepEqual(await page.eval<string[]>(`[...${card("Stripe webhooks")}.querySelectorAll('.pv-need')].map((e) => e.textContent.trim())`), ["Failed Partial refunds · Tests crashed: out of memory"]);
      // Its session ended a turn since: it has seen the failure, the card goes back.
      own.updateSession("demo-pagos", (s) => ({ ...s, turnEndedAt: new Date(Date.now() + 1000).toISOString() }));
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
    }),
  );

  it("shows an agent's failure once its session reports it with a failed result: the result's line, in the card and in its detail", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // The session tells of it mid-turn (agent-desk result --failed): one failure, as the session words it.
      own.addResult({ sessionId: "demo-pagos", title: "Refund tests: failed, out of memory", status: "failed", summary: "The test runner ran out of memory." });
      const lines = `[...${card("Stripe webhooks")}.querySelectorAll('.pv-need.failed')].map((e) => e.textContent.trim())`;
      await page.waitFor(`${lines}.some((t) => t.includes('Refund tests'))`);
      assert.deepEqual(await page.eval<string[]>(lines), ["Failed Refund tests: failed, out of memory · The test runner ran out of memory.Dismiss"], "the card");
      await openDetail(page, "Stripe webhooks");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-detail .pv-need.failed').length"), 1, "its detail");
      // A failure after the result is news again.
      own.upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      await page.waitFor("document.querySelectorAll('.pv-detail .pv-need.failed').length === 2");
    }),
  );

  it("lets one failed result stand for one agent's failure only: of two agents failed, the other still shows in the card", () =>
    ownDesk(async (page, own) => {
      new Store(own.paths.home, () => new Date(Date.now() - 2 * 60_000)).upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      new Store(own.paths.home, () => new Date(Date.now() - 60_000)).upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      const lines = `[...${card("Stripe webhooks")}.querySelectorAll('.pv-need.failed')].map((e) => e.textContent.trim())`;
      await page.waitFor(`${lines}.length === 2`);
      // One result, about either: it tells of one failure, never of every one since the turn began.
      own.addResult({ sessionId: "demo-pagos", title: "Refund tests: failed, out of memory", status: "failed", summary: "The test runner ran out of memory." });
      await page.waitFor(`${lines}.some((t) => t.includes('Refund tests'))`);
      assert.equal(await page.eval<number>(`${lines}.length`), 2, "the result's line and one agent's");
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
    }),
  );

  it("lets an agent's failure go with its session: ended, it raises the card while the end is unread, until read or forgotten", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // It ends with no turn end after the failure: still on the desk while its end is unread.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString(), endedAsking: true }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      own.markSessionRead("demo-pagos");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      // Unread again, it is back on the desk with its failure; forgotten, it leaves with it.
      own.markSessionUnread("demo-pagos");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.forgetSession("demo-pagos");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
    }),
  );

  it("keeps an agent's failure of a session that ended with nothing asked raised until its detail is opened, or the session forgotten", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // It ends with no question open and no turn end after the failure: off the desk, its failure not seen yet.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      // Its detail shows the failure: seen, the card goes back.
      await openDetail(page, "Stripe webhooks");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      await page.click(".pv-detail .pvd-close");
      await page.waitFor("!document.querySelector('.pv-detail')");
      // A failure after it was read raises the card again, until the session is forgotten.
      own.upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.forgetSession("demo-pagos");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
    }),
  );

  it("keeps an agent's failure of a session gone without an end (a crash) raised until its detail or its panel is opened", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.updateSession("demo-pagos", (s) => ({ ...s, process: { pid: 2 ** 31 - 3, ancestors: [] } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      await openDetail(page, "Stripe webhooks");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      await page.click(".pv-detail .pvd-close");
      await page.waitFor("!document.querySelector('.pv-detail')");
      // Failed again: the session's panel, its agents chip marked, sees it too.
      own.upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      await page.click(`.pv-board .pv-card[data-title="Stripe webhooks"] button.chip.ended`);
      await page.waitFor("document.getElementById('session').open");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      await page.waitFor("![...document.querySelectorAll('#session .pchips > .chip')].some((c) => c.classList.contains('bad'))");
    }),
  );

  it("keeps a session of a project with no board that ended holding an agent's failure in Waiting on you, its project offered, until its detail is opened", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "demo-solo", provider: "Test", project: { name: "solo-app", dir: "/home/demo/Projects/solo-app" }, title: "solo run", state: "working" });
      own.upsertAgent("demo-solo", "build", { state: "failed", activity: "Build crashed" });
      const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-solo\"]')";
      const offered = "!!document.querySelector('#projects button[data-key=\"solo-app\"]')";
      await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Waiting' && ${offered}`);
      // It ends with nothing asked: off the desk, its failure not seen yet, the only way to it is its card.
      const before = await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`);
      own.updateSession("demo-solo", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      await page.waitFor(`${dotted}?.querySelector('.pv-t').textContent !== ${JSON.stringify(before)}`, 3000);
      assert.equal(await page.eval(`${dotted}.closest('.pv-col').dataset.column`), "Waiting");
      assert.equal(await page.eval<boolean>(offered), true, "its project still in the filter");
      // Its detail shows the failure: the session is read, and the card and its project go.
      await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
      await page.waitFor(`!${dotted} && !${offered} && !document.querySelector('.pv-detail')`);
      assert.ok(own.getSession("demo-solo")?.readAt, "read");
    }),
  );

  it("opening the detail of a session that ended asking, its end unread, shows what it asked and reads it, its agent's failure with it", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString(), endedAsking: true, lastMessage: { text: "Shall I retry with more memory?", at: new Date().toISOString() } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      await openDetail(page, "Stripe webhooks");
      assert.equal(await page.eval<string>("document.querySelector('.pv-detail .st-last-text')?.textContent ?? ''"), "Shall I retry with more memory?");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      assert.ok(own.getSession("demo-pagos")?.readAt, "its end read");
    }),
  );

  it("opening the detail of a live session leaves its new message unread: its panel reads it", () =>
    ownDesk(async (page, own) => {
      own.updateSession("demo-pagos", (s) => ({ ...s, lastMessage: { text: "Webhooks wired; refunds next.", at: new Date().toISOString() } }));
      await openDetail(page, "Stripe webhooks");
      await page.waitFor(`document.querySelector('.pv-detail .st-last')`);
      await page.eval("new Promise((done) => setTimeout(done, 500))");
      assert.equal(own.getSession("demo-pagos")?.readAt, undefined, "not read by the detail");
    }),
  );

  it("marked unread from its panel with a card's detail showing it open, the session stays unread: the detail closes", () =>
    ownDesk(async (page, own) => {
      own.updateSession("demo-pagos", (s) => ({ ...s, lastMessage: { text: "Webhooks wired; refunds next.", at: new Date().toISOString() } }));
      await openDetail(page, "Stripe webhooks");
      await page.waitFor(`document.querySelector('.pv-detail .st-last')`);
      await page.click(".pv-detail .pvd-name");
      await page.waitFor("document.getElementById('session').open");
      for (let i = 0; i < 50 && !own.getSession("demo-pagos")?.readAt; i++) await page.eval("new Promise((done) => setTimeout(done, 100))");
      assert.ok(own.getSession("demo-pagos")?.readAt, "read while shown");
      await page.click("#session button[aria-label='Mark unread']");
      await page.waitFor("!document.getElementById('session').open");
      await page.eval("new Promise((done) => setTimeout(done, 500))");
      assert.equal(own.getSession("demo-pagos")?.readAt, undefined, "not read again");
      assert.equal(await page.eval<boolean>("!!document.querySelector('.pv-detail')"), false, "the detail closed with the panel");
    }),
  );

  it("with the panel and a card's detail open on one session, marks it read once, a failed mark not posted again at each draw", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // Ended after the failure with a message not read: off the desk, the message newer than the failure.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString(), lastMessage: { text: "Stopped: out of memory.", at: new Date(Date.now() + 5).toISOString() } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      await page.eval(`(() => { window.reads = 0; const real = window.fetch; window.fetch = (url, init) => init?.method === 'POST' && String(url).endsWith('/read') ? (window.reads++, Promise.resolve(new Response(JSON.stringify({ error: 'the store is read-only' }), { status: 500, headers: { 'Content-Type': 'application/json' } }))) : real(url, init); })()`);
      await openDetail(page, "Stripe webhooks");
      await page.waitFor("window.reads === 1");
      await page.click(".pv-detail .pvd-ses button.chip.ended");
      await page.waitFor("document.getElementById('session').open");
      await page.eval("new Promise((done) => setTimeout(done, 800))");
      assert.equal(await page.eval<number>("window.reads"), 1);
      page.errors.splice(0); // the refused marks are said on the page, as errors
    }),
  );

  it("answered with the keys, the next question's box takes the focus where it was answered: in the detail, that session's, never another's", () =>
    ownDesk(
      async (page, own) => {
        const second = own.listQuestions().find((q) => q.text.startsWith("Keep the old summary"));
        assert.ok(second);
        const ctrlEnter = async () => {
          for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
        };
        // The board opens another session's question (VAT); in the detail, this session's two.
        await page.waitFor(`document.querySelector('.pv-card.next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'`);
        await openDetail(page, "Order summary beside the cart");
        await page.waitFor("document.querySelectorAll('.pv-detail .next textarea').length === 2");
        await page.click(`.pv-detail textarea[data-key="answer-${second.id}"]`);
        await page.type("Drop it");
        await ctrlEnter();
        await page.waitFor(`document.activeElement?.matches('.pv-detail .next textarea') && !document.querySelector('.pv-detail textarea[data-key="answer-${second.id}"]')`, 8000);
        assert.match(await page.eval<string>("document.activeElement.closest('.next').querySelector('.qtext').textContent"), /^The e2e run failed/, "the session's other question");
        assert.equal(own.listQuestions().find((q) => q.id === second.id)?.answer?.text, "Drop it");
        await page.click(".pv-detail .pvd-close");
        await page.waitFor("!document.querySelector('.pv-detail')");
        // On the board, the next question opens in its card, ready to type in.
        await page.click(`.pv-card.next[data-title="Per-line VAT rounding"] textarea`);
        await page.type("Per line");
        await ctrlEnter();
        await page.waitFor(`document.activeElement?.matches('.pv-board .pv-card.next[data-title="Order summary beside the cart"] textarea')`, 8000);
      },
      (own) => void own.ask({ sessionId: "demo-checkout", kind: "question", text: "Keep the old summary component around for a release?" }),
    ),
  );

  it("opens a dotted card's detail, seeing its results as they arrive; ended with only results not seen, it is Done, gone once they are seen", () =>
    ownDesk(
      async (page, own) => {
        const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-loose\"]')";
        const d = "document.querySelector('.pv-detail')";
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
        await page.waitFor(`document.querySelector('.pv-detail h2')?.textContent === 'lint fixes'`);
        assert.deepEqual(await page.eval<string[]>(texts(".pv-detail .pvd-h")), ["Session"], "no column, waits nor subtasks of its own");
        assert.match(await page.eval<string>(`${d}.querySelector('.pvd-ses').textContent`), /^lint fixes Working/);
        assert.equal(await page.eval<boolean>(`${dotted}.classList.contains('is-open')`), true);
        // A result arriving while it is open shows there, seen.
        const report = own.addResult({ sessionId: "demo-loose", title: "Lint report", status: "ok" });
        await page.waitFor(`[...document.querySelectorAll('.pv-detail .rtile .rt')].some((e) => e.textContent === 'Lint report') && !${dotted}.querySelector('.pv-r')`);
        assert.ok(own.listResults().find((r) => r.id === report.id)?.seenAt, "marked seen");
        // In a tab hidden, one arriving shows in the detail but waits to be seen until the tab is shown.
        await page.eval("(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()");
        const unseen = own.addResult({ sessionId: "demo-loose", title: "Lint warnings", status: "ok" });
        await page.waitFor(`[...document.querySelectorAll('.pv-detail .rtile .rt')].some((e) => e.textContent === 'Lint warnings') && ${dotted}.querySelector('.pv-r')`);
        await page.eval("new Promise((done) => setTimeout(done, 300))");
        assert.equal(own.listResults().find((r) => r.id === unseen.id)?.seenAt, undefined, "not seen while hidden");
        await page.eval("(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); })()");
        await page.waitFor(`!${dotted}.querySelector('.pv-r')`);
        assert.ok(own.listResults().find((r) => r.id === unseen.id)?.seenAt, "seen once shown");
        await page.press("Escape");
        await page.waitFor(`!${d} && document.activeElement === ${dotted}`);
        for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, ...(type === "keyDown" ? { text: " " } : {}) });
        await page.waitFor("document.activeElement === document.querySelector('.pv-detail h2')");
        await page.press("Escape");
        await page.waitFor(`!${d}`);
        // Ended with a result not seen: Done, not In progress, which would claim it works.
        own.addResult({ sessionId: "demo-loose", title: "Lint fixes merged", status: "ok" });
        own.updateSession("demo-loose", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Done'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes holds no card");
        await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
        await page.waitFor(`${d}?.querySelector('.pvd-ses .chip.ended') && !${dotted}.querySelector('.pv-r')`);
        assert.deepEqual(own.listResults().filter((r) => r.sessionId === "demo-loose" && !r.seenAt), [], "its results seen");
        assert.ok(await page.eval<boolean>(`!!${dotted}`), "kept while its detail is open");
        await page.click(".pv-detail .pvd-close");
        await page.waitFor(`!${d} && !${dotted}`);
        assert.ok(await page.eval<boolean>("document.activeElement?.matches('.pv-board .pv-card') ?? false"), "the focus on a card near the one gone, not dropped to the page");
      },
      looseSession,
    ),
  );

  it("asks again, at a later draw, for a result its detail failed to mark seen, never at once in a loop", () =>
    ownDesk(
      async (page, own) => {
        const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-loose\"]')";
        // The first mark is refused, as a desk that cannot write it answers; the next ones reach the desk.
        await page.eval(`(() => {
          const real = window.fetch;
          window.marks = 0;
          window.fetch = (url, init) => {
            if (String(url) !== "/api/results/seen" || ++window.marks > 1) return real(url, init);
            const failed = JSON.parse(init.body).ids.map((id) => ({ id, error: "disk full" }));
            return Promise.resolve(new Response(JSON.stringify({ seen: 0, missing: [], failed }), { status: 200, headers: { "Content-Type": "application/json" } }));
          };
        })()`);
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
        await page.waitFor(`document.querySelector('.pv-detail h2')?.textContent === 'lint fixes'`);
        const report = own.addResult({ sessionId: "demo-loose", title: "Lint report", status: "ok" });
        await page.waitFor("window.marks === 1");
        await page.eval("new Promise((done) => setTimeout(done, 300))");
        assert.equal(await page.eval<number>("window.marks"), 1, "not asked again at the draw its failure makes");
        assert.equal(own.listResults().find((r) => r.id === report.id)?.seenAt, undefined);
        // Later, a draw asks again.
        await page.eval("(() => { const real = Date.now; Date.now = () => real() + 31_000; document.dispatchEvent(new Event('visibilitychange')); })()");
        await page.waitFor(`window.marks === 2 && !${dotted}.querySelector('.pv-r')`);
        assert.ok(own.listResults().find((r) => r.id === report.id)?.seenAt, "marked seen at the second ask");
      },
      looseSession,
    ),
  );

  it("a drag cancelled with Escape leaves the detail open; one no click ends leaves the next click to what it lands on", async () => {
    const page = await open();
    await openDetail(page, "Coupon field");
    // Pointer events with no click after them, as when a redraw takes the pressed card away; off the board, nothing moves.
    const drag = (steps: string[]) =>
      page.eval(`(() => {
        const c = ${card("Saved cards")};
        const r = c.getBoundingClientRect();
        const at = (type, x, buttons) => new PointerEvent(type, { bubbles: true, button: 0, buttons, pointerId: 7, pointerType: "mouse", clientX: x, clientY: r.top + 8 });
        const steps = ${JSON.stringify(steps)};
        if (steps.includes("down")) c.dispatchEvent(at("pointerdown", r.left + 8, 1));
        if (steps.includes("move")) document.dispatchEvent(at("pointermove", -100, 1));
        if (steps.includes("up")) document.dispatchEvent(at("pointerup", -100, 0));
      })()`);
    await drag(["down", "move"]);
    await page.waitFor("document.querySelector('.mv-ghost')");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.mv-ghost')");
    assert.match(await page.eval<string>("document.querySelector('.pv-detail h2')?.textContent ?? ''"), /^Coupon field/, "the Escape was the drag's");
    await drag(["down", "move", "up"]);
    await page.waitFor("!document.querySelector('.mv-ghost')");
    await page.click(".pv-detail .pvd-close");
    await page.waitFor("!document.querySelector('.pv-detail')");
  });

  it("a real drag released on the card it lifted ends with the drag's click, which opens no detail", async () => {
    const page = await open();
    const title = `${card("Saved cards")}.querySelector('.pv-t > span')`;
    const at = await page.centre(title);
    await page.drag(at, async () => at, { lifted: "document.querySelector('.mv-ghost')" });
    await page.waitFor("!document.querySelector('.mv-ghost')");
    await page.eval("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
    assert.equal(await page.eval<boolean>("!!document.querySelector('.pv-detail')"), false, "the click that ended the drag was the drag's");
    // The guard is gone with that click: the next one opens the detail.
    await page.click(".pv-board .pv-card[data-title=\"Saved cards\"] .pv-t > span");
    await page.waitFor("document.querySelector('.pv-detail h2')?.textContent.startsWith('Saved cards')");
  });

  it("opens a card's detail full screen on a phone, and goes back to the board from it", () =>
    ownPhone(async (page) => {
      await page.waitFor(card("Order summary beside the cart"));
      await page.tap(".pv-card[data-title='Order summary beside the cart'] .pv-t > span");
      await page.waitFor("document.querySelector('.pv-detail')");
      const box = await page.eval<number[]>("(() => { const r = document.querySelector('.pv-detail').getBoundingClientRect(); return [r.left, r.top, r.width, Math.round(r.height)]; })()");
      assert.deepEqual(box, [0, 0, 390, 844], "the whole screen");
      assert.equal(await page.eval<string>("document.elementFromPoint(195, 830).closest('.pv-detail')?.className"), "pv-detail", "on top down to the screen's bottom edge");
      assert.equal(await page.eval<number>("document.querySelector('.pv-detail').scrollWidth - document.querySelector('.pv-detail').clientWidth"), 0, "nothing wider than the screen");
      await page.tap(".pv-detail .pvd-back");
      await page.waitFor("!document.querySelector('.pv-detail')");
    }),
  );

  it("shows what waits over a card's detail full screen on a phone: the detail closes, the question's project unfolds, its card on top", () =>
    ownPhone(async (page) => {
      await setFolded(page, "web-shop", false);
      await setFolded(page, "invoices-api", true);
      await page.tap(".pv-card[data-title='Order summary beside the cart'] .pv-t > span");
      await page.waitFor("document.querySelector('.pv-detail')");
      await page.eval(`location.hash = "#needs"`);
      const next = "document.querySelector('.pv-board .next:not([data-leaving])')";
      await page.waitFor(`${next}?.dataset.title === 'Per-line VAT rounding' && ${STILL}`);
      const probe = await page.eval<{ detail: boolean; top: number; onTop: boolean }>(`(() => {
        const r = ${next}.querySelector('.qtext').getBoundingClientRect();
        return { detail: !!document.querySelector('.pv-detail'), top: Math.round(r.top), onTop: ${next}.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 8)) };
      })()`);
      assert.deepEqual(probe, { detail: false, top: probe.top, onTop: true }, "nothing over the question");
      assert.ok(probe.top >= 0 && probe.top < 844, `in view (its top at ${probe.top} px)`);
    }),
  );

  it("shows what waits in a project folded by hand on a computer, the card's detail closed", () =>
    ownDesk(async (page) => {
      await setFolded(page, "invoices-api", true);
      await openDetail(page, "Order summary beside the cart");
      await page.eval(`location.hash = "#needs"`);
      await page.waitFor("!document.querySelector('.pv-detail') && document.querySelector('.pv-board .next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'");
    }),
  );

  it("leads a tapped push to a review round that waits, nothing asked, on a phone: its project unfolds, its card in view", () =>
    ownPhone(
      async (page) => {
        await setFolded(page, "web-shop", true);
        await page.eval(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { show: "needs" } }))`);
        await page.waitFor(`(() => {
          const g = document.querySelector(".pv-waiting .pv-g[data-key='n-web-shop']:not(.folded)");
          const top = g?.getBoundingClientRect().top ?? -1;
          return !!g?.querySelector('.pv-card[data-title="Landing hero headlines"] .rv-sline') && top >= 0 && top < innerHeight;
        })()`);
      },
      (own) => {
        for (const q of own.openQuestions()) own.dismiss(q.id);
      },
    ),
  );

  it("says in a card's detail where its session's review stands: its last change, then what was sent and whether it was read", () =>
    ownDesk(async (page, own) => {
      const review = own.listReviews().find((r) => r.title === "Checkout copy proposals");
      assert.ok(review, "the demo has it");
      await openDetail(page, "Order summary beside the cart");
      const facts = `document.querySelector('.pv-detail [data-key="rvf-${review.id}"]')?.textContent`;
      await page.waitFor(`${facts}?.startsWith('Last change on this computer')`);
      own.sendReview(review.id, "other", own.reviewState(review.id).rev);
      await page.waitFor(`${facts}?.startsWith('Copied for another conversation') && ${facts}.endsWith('not read yet')`);
      own.collectReview(review.id, "demo-checkout");
      await page.waitFor(`/ · read /.test(${facts} ?? '')`);
    }),
  );

  it("picks with a digit in the question of the card's detail open, not in the board's", () =>
    ownDesk(async (page) => {
      await page.waitFor(`document.querySelector('.pv-card.next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'`);
      await openDetail(page, "Order summary beside the cart");
      await page.waitFor("document.querySelector('.pv-detail .next .opts')");
      for (const type of ["rawKeyDown", "char", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "1", code: "Digit1", text: type === "char" ? "1" : undefined, windowsVirtualKeyCode: 49 });
      await page.waitFor("document.activeElement instanceof HTMLTextAreaElement");
      assert.equal(await page.eval<boolean>("!!document.activeElement.closest('.pv-detail')"), true, "the detail's question took the digit");
    }),
  );

  it("keeps a failure line's Dismiss clear of its words on a touch screen, with a finger's reach around it", () =>
    ownPhone(async (page) => {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
      const line = `${card("Order summary beside the cart")}?.querySelector('.pv-need.failed[data-key^="f-"]')`;
      await page.waitFor(line);
      const { overlap, reach } = await page.eval<{ overlap: string[]; reach: boolean }>(`(() => {
        const line = ${line};
        line.scrollIntoView({ block: "center" }); // elementFromPoint finds nothing off screen
        const button = line.querySelector('.rdismiss');
        const x = button.getBoundingClientRect();
        // Its word's own box: on a touch screen its padding reaches over the lines above and below, as a finger's reach does.
        const said = document.createRange();
        said.selectNodeContents(button);
        const w = said.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(line.querySelector(':scope > span:last-of-type'));
        const overlap = [...range.getClientRects()].filter((r) => r.right > w.left && r.left < w.right && r.bottom > w.top && r.top < w.bottom).map((r) => JSON.stringify(r));
        const [cx, cy] = [x.x + x.width / 2, x.y + x.height / 2];
        const reach = [[-21, -21], [21, -21], [-21, 21], [21, 21]].every(([dx, dy]) => button.contains(document.elementFromPoint(cx + dx, cy + dy)));
        return { overlap, reach };
      })()`);
      assert.deepEqual(overlap, [], "no line of its words runs under Dismiss");
      assert.equal(reach, true, "a finger lands on it 21 px from its centre every way");
    }),
  );
});
