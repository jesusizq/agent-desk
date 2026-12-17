// The page in a real headless Chrome: each board card carries the session that holds it. What the session
// needs from the developer (a question, a review, a failure) and its results not seen are inside that card,
// which shows in Waiting on you while it needs them; a session holding no card gets a dotted one; a click
// opens the window on it: its session's conversation beside the card, in two tabs on a phone.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { shownOf, tempHome, toShow } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, DRAWN, open, openCard, ownDesk, ownPhone, setFolded, setupPage, SKIP, STILL, toCard, withBoards, until } from "./page-harness.ts";
import { Store } from "../src/store/store.ts";
import type { Page } from "./browser.ts";

/** The web shop's board with a card for the demo's ended session, whose review then waits in it. */
const SHOP = SHOP_BOARD.replace("## Waiting\n", "## Waiting\n- Landing hero headlines [lock] demo-landing\n  waits: your pick among the six headlines\n");
const texts = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
/** A card of the board by its title, where it is drawn. */
const card = (title: string) => `document.querySelector('.pv-board .pv-card[data-title=${JSON.stringify(title)}]')`;
/** The column a card is drawn in. */
const drawnIn = (title: string) => `(${card(title)}?.closest('.pv-col')?.dataset.column ?? null)`;

/** The window, its title, and its conversation's messages. */
const win = "document.querySelector('#session[open]')";
const title = "document.querySelector('#session h3').textContent";
/** The heads of the window's card part, in order. */
const heads = texts("#session .win-card .cw-h");
/** Space pressed on the focused card, which opens the window on it. */
const space = async (page: Page) => {
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, ...(type === "keyDown" ? { text: " " } : {}) });
};

/** A session at work in web-shop holding no card: its dotted card, «lint fixes», In progress. */
function looseSession(own: Store): void {
  own.upsertSession({ id: "demo-loose", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "lint fixes", state: "working" });
  own.updateSession("demo-loose", (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
}

/**
 * The pixels at a framed picture's edge (its 1px border and the pixel around it) that change when the paper behind it
 * goes: the paper under the rounded, anti-aliased edge shows there as a light fringe on a dark page.
 */
async function fringe(page: Page, img: string): Promise<number> {
  const frame = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))";
  await page.eval(`(${img}).scrollIntoView({ block: "center", behavior: "instant" }), (${img}).decode()`);
  await page.waitFor(STILL);
  await page.eval(frame);
  const r = await page.eval<{ left: number; top: number; right: number; bottom: number }>(`(${img}).getBoundingClientRect().toJSON()`);
  const clip = { x: Math.floor(r.left) - 2, y: Math.floor(r.top) - 2, width: Math.ceil(r.right) - Math.floor(r.left) + 4, height: Math.ceil(r.bottom) - Math.floor(r.top) + 4, scale: 1 };
  const shot = async () => (await page.send<{ data: string }>("Page.captureScreenshot", { format: "png", clip })).data;
  const shown = await shot();
  await page.eval(`(${img}).style.setProperty("background", "none", "important"), ${frame}`);
  const bare = await shot();
  await page.eval(`(${img}).style.removeProperty("background")`);
  return page.eval<number>(`(async () => {
    const pixels = async (b64) => {
      const shot = new Image();
      shot.src = "data:image/png;base64," + b64;
      await shot.decode();
      const c = new OffscreenCanvas(shot.width, shot.height).getContext("2d");
      c.drawImage(shot, 0, 0);
      return c.getImageData(0, 0, shot.width, shot.height);
    };
    const [a, b] = await Promise.all([pixels(${JSON.stringify(shown)}), pixels(${JSON.stringify(bare)})]);
    const [r, clip] = [${JSON.stringify(r)}, ${JSON.stringify(clip)}];
    let changed = 0;
    for (let y = 0; y < a.height; y++)
      for (let x = 0; x < a.width; x++) {
        const [cx, cy] = [clip.x + x + 0.5, clip.y + y + 0.5];
        if (Math.min(Math.abs(cx - r.left), Math.abs(cx - r.right), Math.abs(cy - r.top), Math.abs(cy - r.bottom)) > 1.5) continue;
        const i = (y * a.width + x) * 4;
        if ([0, 1, 2].some((k) => Math.abs(a.data[i + k] - b.data[i + k]) > 8)) changed++;
      }
    return changed;
  })()`);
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
    assert.deepEqual(await page.eval<string[]>(`[...${order}.querySelectorAll('.pv-r')].map((e) => e.querySelector('.pv-r-t').textContent + ' ' + e.querySelector('.new-mark').textContent)`), ["Three pay button variants New", "Checkout: before and after New"], "newest first");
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

  it("leads from «Its session ended» to that session's conversation, beside the card it was said on", async () => {
    const page = await open();
    const tag = `${card("Landing hero headlines")}.querySelector('button.chip.ended')`;
    await page.waitFor(tag);
    assert.equal(await page.eval<string>(`${tag}.title`), "See what «landing headlines» did: its conversation");
    await page.eval(`${tag}.click()`);
    await page.waitFor(arrived("session"));
    assert.equal(await page.eval<string>(title), "Landing hero headlines");
    assert.equal(await page.eval<string>("document.querySelector('#session .win-card .cw-name').textContent"), "landing headlines");
    assert.match(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), /^web-shop·Waiting·Ended$/);
    assert.ok(await page.eval<boolean>("!!document.querySelector('#session .session-body .chat')"), "its conversation, to read");
    assert.deepEqual(await page.eval<string[]>(heads), ["Waits for", "Subtasks", "Session"], "what the board says it waits for, and where to add a subtask");
    // On a card of the board's Waiting it is the usual case, not said (review rv-mxng2fx1-0005778654c).
    assert.equal(await page.eval<number>(`${card("Credit notes rounding")}.querySelectorAll('.chip.ended').length`), 0);
  });

  it("draws a session holding no card dotted In progress while it works without one, and in Waiting on you, while it asks, by what it asks", () =>
    ownDesk(
      async (page, own) => {
        const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-loose\"]')";
        const asks = "document.querySelector('.pv-card.asks[data-key=\"nc-demo-loose\"]')";
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes is working without a card");
        const asked = own.ask({ sessionId: "demo-loose", kind: "question", text: "Fix the lint errors in the vendored files too?", options: ["Yes", "No"] });
        await page.waitFor(`${asks}?.closest('.pv-col').dataset.column === 'Waiting'`);
        assert.equal(await page.eval<string>(`${asks}.querySelector('.pv-t > span').textContent`), "1 question to answer", "what it asks now");
        assert.match(await page.eval<string>(`${asks}.querySelector('.pv-need').textContent`), /^Question Fix the lint errors in the vendored files too\? 2 options$/);
        assert.equal(await page.eval<string>(`${asks}.querySelector('.pv-from').textContent`), "Session «lint fixes» · no card", "who asks, at its foot");
        assert.equal(await page.eval<number>("document.querySelectorAll('.pv-card[data-key=\"nc-demo-loose\"]').length"), 1, "once");
        own.dismiss(asked.id);
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes is working without a card");
      },
      looseSession,
    ),
  );

  it("opens a card beside its session's conversation, its results seen from then on, a failure left until dismissed; Escape closes it", () =>
    ownDesk(async (page, own) => {
      await page.waitFor(card("Order summary beside the cart"));
      await openCard(page, "Order summary beside the cart");
      assert.deepEqual(await page.eval<string[]>(heads), ["Subtasks · 2 of 3", "Agents · 2 working · 1 failed", "Live previews", "Results · 2", "Session"]);
      assert.equal(await page.eval<string>(title), "Order summary beside the cart2/3");
      assert.equal(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), "web-shop·In progress·Waits for your answer·Context 71%");
      assert.equal(await page.eval<string>("document.querySelector('#session .cw-note').textContent"), "Keeps the pay button in view at 1280 × 720.src/checkout/OrderSummary.tsx");
      assert.ok(await page.eval<boolean>("document.querySelector('#session .panel-question .qtext').textContent.startsWith('The e2e run failed')"), "its question open to answer, at the conversation's foot");
      assert.equal(await page.eval<number>(`document.querySelector('#session').textContent.split('Shall I delete the 4 agent worktrees').length - 1`), 1, "and nowhere else in the window");
      assert.deepEqual(await page.eval<string[]>(texts("#session .win-card .st-sub li")), ["Summary column on desktop", "Pay button variants in Storybook", "Checkout e2e suite green"]);
      assert.equal(await page.eval<string>("document.querySelector('#session .cw-name').textContent"), "checkout redesign");
      assert.ok((await page.eval<string[]>(texts("#session .win-card .agoal"))).includes("Accessibility audit"), "its agents");
      assert.deepEqual(await page.eval<string[]>(texts("#session .win-card .rtile .rt")), ["Three pay button variants", "Checkout: before and after"], "its results, newest first");
      // Opened, the results it shows are seen: off its card; a failure stays until dismissed.
      await page.waitFor(`!${card("Order summary beside the cart")}.querySelector('.pv-r')`);
      const seen = Object.fromEntries(own.listResults().filter((r) => r.sessionId === "demo-checkout").map((r) => [r.title, !!r.seenAt]));
      assert.deepEqual(seen, { "Checkout: before and after": true, "Three pay button variants": true, "Checkout e2e: failed, disk full": false });
      assert.equal(await page.eval<boolean>(`!!${card("Order summary beside the cart")}.querySelector('.pv-need.failed[data-key^="f-"]')`), true);
      // Dismissed, the failed result is one more of its results, saying it failed.
      await page.click("#session .cw-lines .rdismiss");
      await page.waitFor(`${heads}.includes('Results · 3') && [...document.querySelectorAll('#session .rtile')].some((r) => /disk full.*Failed/.test(r.textContent))`);
      await page.press("Escape");
      await page.waitFor(`!${win}`);
      await page.waitFor(`document.activeElement === ${card("Order summary beside the cart")}`); // the focus back on its card
      // From the keyboard, Space opens it (Enter is «Move to…»).
      await space(page);
      await page.waitFor(`${win} && document.activeElement === document.querySelector('#session h3')`);
      await page.click("#session .dclose");
      await page.waitFor(`!${win}`);
    }),
  );

  it("opens a card no session holds in a small window, centred at its own height, with its part alone", () =>
    ownDesk(async (page) => {
      await openCard(page, "Saved cards");
      await page.waitFor(STILL);
      assert.deepEqual(await page.eval<string[]>(heads), ["Subtasks", "Session"]);
      assert.deepEqual(await page.eval<string[]>(texts("#session .cw-part p")), ["This card has no subtasks", "No session holds this card"]);
      assert.equal(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), "web-shop·To do");
      assert.deepEqual(await page.eval<(string | null)[]>("[...document.querySelectorAll('#session button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)"), ["Card and session", "Close", "+ Add a subtask…"], "nothing to do but delete it, close it, or change it (its title a click away)");
      assert.equal(await page.eval<boolean>("!!document.querySelector('#session :is(.win-conv, .ptabs, textarea)')"), false, "no conversation");
      const [left, top, width, height] = await page.eval<[number, number, number, number]>("(() => { const r = document.querySelector('#session').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()");
      assert.equal(width, 760);
      assert.ok(Math.abs(left * 2 + width - 1400) <= 1 && Math.abs(top * 2 + height - 900) <= 1, "centred");
      assert.ok(height < 320, `its own height (${height} px)`);
      await page.press("Escape");
      await page.waitFor(`!${win}`);
      // Its lock names a session the desk does not know: over, with nothing of it to show.
      await openCard(page, "Credit notes rounding");
      assert.deepEqual(await page.eval<string[]>(texts("#session [data-key='session'] p")), ["Its session ended"]);
    }),
  );

  it("takes nearly the whole screen on a computer, centred, the messages in a column that reads and the card beside them", async () => {
    const page = await open(1880, 1000);
    await openCard(page, "Order summary beside the cart");
    await page.waitFor(STILL);
    const box = (selector: string) => page.eval<{ left: number; top: number; width: number; height: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
    assert.deepEqual(await box("#session"), { left: 20, top: 20, width: 1840, height: 960 });
    const [conv, chat, side] = [await box("#session .win-conv"), await box("#session .chat"), await box("#session .win-card")];
    assert.equal(chat.width, 960);
    assert.ok(Math.abs(chat.left + chat.width / 2 - (conv.left + conv.width / 2)) <= 8, "centred, but for its scrollbar");
    assert.deepEqual([side.left, side.width], [conv.left + conv.width, 520]);
    assert.equal(side.top, conv.top, "side by side");
    assert.equal(await page.eval<boolean>("!!document.querySelector('#session .ptabs')"), false, "no tabs where both fit");
  });

  it("shows one part at a time in tabs where both do not fit, the one hidden out of reach, and both again in a wider window", async () => {
    const page = await open(899, 800);
    await openCard(page, "Order summary beside the cart");
    const parts = "[...document.querySelectorAll('#session .win-parts > section')].map((s) => [s.getAttribute('role'), s.checkVisibility()])";
    assert.deepEqual(await page.eval(parts), [["tabpanel", true], ["tabpanel", false]]);
    const tab = "document.querySelector('#session .ptab[aria-selected=\"true\"]')";
    assert.equal(await page.eval<string>(`${tab}.dataset.tab`), "conversation");
    assert.equal(await page.eval<boolean>(`document.getElementById(${tab}.getAttribute('aria-controls')).matches('.win-conv')`), true);
    // The arrows move between them, the focus with the tab.
    await page.eval(`${tab}.focus()`);
    await page.press("ArrowRight");
    await page.waitFor(`${tab}?.dataset.tab === 'card' && document.activeElement === ${tab}`);
    assert.deepEqual(await page.eval(parts), [["tabpanel", false], ["tabpanel", true]]);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.waitFor("!document.querySelector('#session .ptabs')");
    assert.deepEqual(await page.eval(parts), [[null, true], [null, true]]);
  });

  it("shows of a session's cards the one clicked, and by the session's name the one that carries it", () =>
    withBoards({ "web-shop": SHOP.replace("- Coupon field\n", "- Coupon field [lock] demo-pagos\n") }, () =>
      ownDesk(async (page) => {
        await openCard(page, "Coupon field");
        assert.equal(await page.eval<string>("document.querySelector('#session .session-body').dataset.session"), "demo-pagos");
        assert.equal(await page.eval<string>(title), "Coupon field1/2", "the one clicked");
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        // Its name is in its project's header, with the project chosen in the filter.
        await page.eval(`document.querySelector('#projects button[data-key="web-shop"]').click()`);
        await page.click(".pv-ses", "payment webhooks");
        await page.waitFor(arrived("session"));
        assert.equal(await page.eval<string>(title), "Stripe webhooks0/1", "In progress, the one it works on");
      }),
    ),
  );

  it("says in a card's window which deadline it carries has passed, while it is still to finish", () =>
    withBoards({ "web-shop": SHOP.replace("- Coupon field\n  - [ ] Field\n", "- Coupon field by 2020-01-05\n  - [ ] Field by 2020-01-04\n  - [ ] Copy by 2099-01-01\n").replace("## Done\n", "## Done\n- Sale of 2020-01-02\n") }, () =>
      ownDesk(async (page) => {
        const passed = "document.querySelector('#session .win-card [data-key=passed]')?.textContent ?? null";
        await page.waitFor(`!!${card("Coupon field by 2020-01-05")}`);
        await openCard(page, "Coupon field by 2020-01-05");
        assert.equal(await page.eval(passed), '"2020-01-05", "2020-01-04": these dates have passed');
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        await openCard(page, "Sale of 2020-01-02");
        assert.equal(await page.eval(passed), null, "a card done says nothing of it");
      }),
    ));

  it("shows each invisible character a card's title, subtask or waits line holds in the file marked by its code point: in its line, its window and its «Move to…» sheet", () =>
    withBoards({ "web-shop": SHOP.replace("- Coupon field\n  - [ ] Field\n", "- Coupon\u{200B} field\n  - [ ] Fi\u{2060}eld\n").replace("waits: you decide", "waits: you\u{200E} decide") }, () =>
      ownDesk(async (page) => {
        const hidden = "Coupon\u{200B} field";
        const marks = (where: string) => `[...document.querySelectorAll(${JSON.stringify(where)})].map((m) => [m.textContent, m.dataset.cp, getComputedStyle(m, '::after').content])`;
        const mark = (c: string, cp: string) => [c, cp, `" ${cp}"`];
        await page.waitFor(`!!${card(hidden)}`);
        assert.deepEqual(await page.eval(marks(`.pv-board .pv-card[data-title="${hidden}"] mark.cp-mark`)), [mark("\u{200B}", "U+200B")]);
        assert.deepEqual(await page.eval(marks(`.pv-board .pv-card[data-title="Try the new checkout on staging"] .pv-line mark.cp-mark`)), [mark("\u{200E}", "U+200E")], "its waits line");
        assert.deepEqual(await page.eval(marks(".pv-board .pv-card:not([data-title*='\u{200B}'], [data-title='Try the new checkout on staging']) mark.cp-mark")), [], "a card without one has no mark");
        await openCard(page, hidden);
        assert.deepEqual(await page.eval(marks("#session h3 mark.cp-mark")), [mark("\u{200B}", "U+200B")]);
        assert.deepEqual(await page.eval(marks("#session .st-sub mark.cp-mark")), [mark("\u{2060}", "U+2060")], "its subtask");
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        await openCard(page, "Try the new checkout on staging");
        assert.deepEqual(await page.eval(marks("#session [data-key='waits'] mark.cp-mark")), [mark("\u{200E}", "U+200E")], "what it waits for");
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        await page.eval(`${card(hidden)}.querySelector('.mv-more').click()`);
        await page.waitFor(arrived("board-move"));
        assert.deepEqual(await page.eval(marks("#mv-sh-t mark.cp-mark")), [mark("\u{200B}", "U+200B")], "the «Move to…» sheet's title");
        await page.click("#board-move .mv-row", "Done");
        await page.waitFor("!!document.querySelector('#move-bar .mv-bar .mv-act')");
        assert.deepEqual(await page.eval(marks("#move-bar mark.cp-mark")), [mark("\u{200B}", "U+200B")], "the bar that says it moved");
        await page.click("#move-bar .mv-act", "Undo");
        await page.waitFor("document.querySelector('#move-bar .mv-bar')?.dataset.key === 'undone'");
        assert.deepEqual(await page.eval(marks("#move-bar mark.cp-mark")), [mark("\u{200B}", "U+200B")], "the bar that says it is back");
      }),
    ),
  );

  it("keeps the conversation being read when its card goes to another hand, and brings a card's once a session takes it", () =>
    withBoards({ "web-shop": SHOP }, () =>
      ownDesk(async (page) => {
        const file = path.join(process.env.AGENT_DESK_BOARDS ?? "", "web-shop", "board.md");
        const on = "document.querySelector('#session .session-body')?.dataset.session";
        await openCard(page, "Stripe webhooks");
        // Released and done meanwhile: the window goes on with the same session and card, its column the new one.
        fs.writeFileSync(file, SHOP.replace("- Stripe webhooks [lock] demo-pagos\n  - [ ] Idempotent retries\n", "").replace("## Done\n", "## Done\n- Stripe webhooks\n  - [x] Idempotent retries\n"));
        await page.waitFor("document.querySelector('#session .dhead .meta').textContent.startsWith('web-shop·Done·')", 8000);
        assert.deepEqual([await page.eval(on), await page.eval(title)], ["demo-pagos", "Stripe webhooks1/1"]);
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        await openCard(page, "Coupon field");
        assert.equal(await page.eval(`${on} ?? null`), null);
        fs.writeFileSync(file, SHOP.replace("- Coupon field\n", "- Coupon field [lock] demo-pagos\n"));
        await page.waitFor(`${on} === 'demo-pagos'`, 8000);
        assert.equal(await page.eval<string>(title), "Coupon field1/2");
      }),
    ),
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

  it("shows an agent's failure once its session reports it with a failed result: the result's line, in the card and in its window", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // The session tells of it mid-turn (agent-desk result --failed): one failure, as the session words it.
      own.addResult({ sessionId: "demo-pagos", title: "Refund tests: failed, out of memory", status: "failed", summary: "The test runner ran out of memory." });
      const lines = `[...${card("Stripe webhooks")}.querySelectorAll('.pv-need.failed')].map((e) => e.textContent.trim())`;
      await page.waitFor(`${lines}.some((t) => t.includes('Refund tests'))`);
      assert.deepEqual(await page.eval<string[]>(lines), ["Failed Refund tests: failed, out of memory · The test runner ran out of memory.Dismiss"], "the card");
      await openCard(page, "Stripe webhooks");
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .pv-need.failed').length"), 1, "its window");
      // A failure after the result is news again: on the card a line of its own, in the window its row among its agents.
      own.upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      await page.waitFor(`${lines}.length === 2 && document.querySelectorAll('#session .arow.failed').length === 2`);
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .pv-need.failed').length"), 1, "not said twice");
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

  it("keeps an agent's failure of a session that ended with nothing asked raised until its window is opened, or the session forgotten", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // It ends with no question open and no turn end after the failure: off the desk, its failure not seen yet.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      // Its window shows the failure: seen, the card goes back.
      await openCard(page, "Stripe webhooks");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      await page.click("#session .dclose");
      await page.waitFor(`!${win}`);
      // A failure after it was read raises the card again, until the session is forgotten.
      own.upsertAgent("demo-pagos", "webhooks", { state: "failed", activity: "Signature check failed" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.forgetSession("demo-pagos");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
    }),
  );

  it("keeps an agent's failure of a session gone without an end (a crash) raised until its window is opened", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.updateSession("demo-pagos", (s) => ({ ...s, process: { pid: 2 ** 31 - 3, ancestors: [] } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      await openCard(page, "Stripe webhooks");
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      assert.match(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), /·its process is gone·/);
    }),
  );

  it("keeps a session of a project with no board that ended holding an agent's failure in Waiting on you, its project offered, until its window is opened", () =>
    ownDesk(async (page, own) => {
      own.upsertSession({ id: "demo-solo", provider: "Test", project: { name: "solo-app", dir: "/home/demo/Projects/solo-app" }, title: "solo run", state: "working" });
      own.upsertAgent("demo-solo", "build", { state: "failed", activity: "Build crashed" });
      const dotted = "document.querySelector('.pv-card.asks[data-key=\"nc-demo-solo\"]')";
      const offered = "!!document.querySelector('#projects button[data-key=\"solo-app\"]')";
      await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Waiting' && ${offered}`);
      // It ends with nothing asked: off the desk, its failure not seen yet, the only way to it is its card.
      own.updateSession("demo-solo", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      // Its card reads the same, by what it asks: a page drawn anew knows it ended.
      await page.reloadedBy(() => page.send("Page.reload"));
      await page.waitFor(`${DRAWN} && ${dotted}`);
      assert.equal(await page.eval(`${dotted}.closest('.pv-col').dataset.column`), "Waiting");
      assert.equal(await page.eval<boolean>(offered), true, "its project still in the filter");
      // Its window shows the failure: the session is read, and the card and its project go from the board behind it.
      await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
      await page.waitFor(`!${dotted} && !${offered}`);
      assert.ok(own.getSession("demo-solo")?.readAt, "read");
      assert.equal(await page.eval<string>(title), "solo run", "still open to read");
    }),
  );

  it("reads a session that ended asking as its window opens, what it asked shown, its agent's failure with it", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString(), endedAsking: true, lastMessage: { text: "Shall I retry with more memory?", at: new Date().toISOString() } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      assert.equal(await page.eval(drawnIn("Stripe webhooks")), "Waiting");
      await openCard(page, "Stripe webhooks");
      assert.match(await page.eval<string>("document.querySelector('#session .chat').textContent"), /Shall I retry with more memory\?/);
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Doing'`);
      assert.ok(own.getSession("demo-pagos")?.readAt, "its end read");
    }),
  );

  it("reads a live session's new message as its card opens, and leaves it unread from Mark unread, which closes the window", () =>
    ownDesk(async (page, own) => {
      own.updateSession("demo-pagos", (s) => ({ ...s, lastMessage: { text: "Webhooks wired; refunds next.", at: new Date().toISOString() } }));
      await openCard(page, "Stripe webhooks");
      await until(() => own.getSession("demo-pagos")?.readAt !== undefined, "read while shown");
      await page.click("#session .win-card button", "Mark unread");
      await page.waitFor(`!${win}`);
      await until(() => own.getSession("demo-pagos")?.readAt === undefined, "unread");
      await page.eval("new Promise((done) => setTimeout(done, 500))");
      assert.equal(own.getSession("demo-pagos")?.readAt, undefined, "not read again");
    }),
  );

  it("marks a session read once while its window stays open, a failed mark not posted again at each draw", () =>
    ownDesk(async (page, own) => {
      own.upsertAgent("demo-pagos", "refunds", { state: "failed", activity: "Tests crashed: out of memory" });
      await page.waitFor(`${drawnIn("Stripe webhooks")} === 'Waiting'`);
      // Ended after the failure with a message not read: off the desk, the message newer than the failure.
      own.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString(), lastMessage: { text: "Stopped: out of memory.", at: new Date(Date.now() + 5).toISOString() } }));
      await page.waitFor(`${card("Stripe webhooks")}?.querySelector('button.chip.ended')`);
      await page.eval(`(() => { window.reads = 0; const real = window.fetch; window.fetch = (url, init) => init?.method === 'POST' && String(url).endsWith('/read') ? (window.reads++, Promise.resolve(new Response(JSON.stringify({ error: 'the store is read-only' }), { status: 500, headers: { 'Content-Type': 'application/json' } }))) : real(url, init); })()`);
      await openCard(page, "Stripe webhooks");
      await page.waitFor("window.reads === 1");
      own.mergeMetrics({ sessionId: "demo-pagos", contextPercent: 35 });
      await page.waitFor("document.querySelector('#session .dhead .meta').textContent.endsWith('Context 35%')");
      await page.eval("new Promise((done) => setTimeout(done, 800))");
      assert.equal(await page.eval<number>("window.reads"), 1);
      page.errors.splice(0); // the refused marks are said on the page, as errors
    }),
  );

  it("answered with the keys, the next question's box takes the focus where it was answered: in the window, that session's, never another's", () =>
    ownDesk(
      async (page, own) => {
        const second = own.listQuestions().find((q) => q.text.startsWith("Keep the old summary"));
        assert.ok(second);
        const ctrlEnter = async () => {
          for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
        };
        // The board opens another session's question (VAT); the window, this session's two, one at a time.
        await page.waitFor(`document.querySelector('.pv-card.next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'`);
        await openCard(page, "Order summary beside the cart");
        await page.click("#session .panel-question .meta button", "Next");
        await page.click(`#session textarea[data-key="answer-${second.id}"]`);
        await page.type("Drop it");
        await ctrlEnter();
        await page.waitFor(`document.activeElement?.matches('#session .panel-question textarea') && !document.querySelector('#session textarea[data-key="answer-${second.id}"]')`, 8000);
        assert.match(await page.eval<string>("document.activeElement.closest('.panel-question').querySelector('.qtext').textContent"), /^The e2e run failed/, "the session's other question");
        assert.equal(own.listQuestions().find((q) => q.id === second.id)?.answer?.text, "Drop it");
        // With nothing more asked, the box to write to the session.
        await page.type("Yes");
        await ctrlEnter();
        await page.waitFor("document.activeElement?.matches('#session textarea[data-key=\"message-demo-checkout\"]')", 8000);
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        // On the board, the next question opens in its card, ready to type in.
        const third = own.ask({ sessionId: "demo-checkout", kind: "question", text: "Ship it behind a flag?" });
        await page.waitFor(`${card("Order summary beside the cart")}.querySelector('.pv-need')?.textContent.includes('Ship it behind a flag?')`);
        await page.click(`.pv-card.next[data-title="Per-line VAT rounding"] textarea`);
        await page.type("Per line");
        await ctrlEnter();
        await page.waitFor(`document.activeElement?.matches('.pv-board .pv-card.next[data-title="Order summary beside the cart"] textarea[data-key="answer-${third.id}"]')`, 8000);
      },
      (own) => void own.ask({ sessionId: "demo-checkout", kind: "question", text: "Keep the old summary component around for a release?" }),
    ),
  );

  it("opens the window on a dotted card, seeing its results as they arrive; ended with only results not seen, it is Done, gone once they are seen", () =>
    ownDesk(
      async (page, own) => {
        const dotted = "document.querySelector('.pv-card.nocard[data-key=\"nc-demo-loose\"]')";
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
        await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
        await page.waitFor(`${win} && ${title} === 'lint fixes'`);
        assert.deepEqual(await page.eval<string[]>(heads), ["Session"], "no column, waits nor subtasks of its own");
        assert.equal(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), "web-shop·No card·Working");
        assert.equal(await page.eval<boolean>("!!document.querySelector('#session .cw-name')"), false, "its name is the title, not said twice");
        // A result arriving while it is open shows there, seen.
        const report = own.addResult({ sessionId: "demo-loose", title: "Lint report", status: "ok" });
        await page.waitFor(`[...document.querySelectorAll('#session .rtile .rt')].some((e) => e.textContent === 'Lint report') && !${dotted}.querySelector('.pv-r')`);
        assert.ok(own.listResults().find((r) => r.id === report.id)?.seenAt, "marked seen");
        // In a tab hidden, one arriving shows in the window but waits to be seen until the tab is shown.
        await page.eval("(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()");
        const unseen = own.addResult({ sessionId: "demo-loose", title: "Lint warnings", status: "ok" });
        await page.waitFor(`[...document.querySelectorAll('#session .rtile .rt')].some((e) => e.textContent === 'Lint warnings') && ${dotted}.querySelector('.pv-r')`);
        await page.eval("new Promise((done) => setTimeout(done, 300))");
        assert.equal(own.listResults().find((r) => r.id === unseen.id)?.seenAt, undefined, "not seen while hidden");
        await page.eval("(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); })()");
        await page.waitFor(`!${dotted}.querySelector('.pv-r')`);
        assert.ok(own.listResults().find((r) => r.id === unseen.id)?.seenAt, "seen once shown");
        await page.press("Escape");
        await page.waitFor(`!${win} && document.activeElement === ${dotted}`);
        await space(page);
        await page.waitFor(`${win} && document.activeElement === document.querySelector('#session h3')`);
        await page.press("Escape");
        await page.waitFor(`!${win}`);
        // Ended with a result not seen: Done, not In progress, which would claim it works.
        own.addResult({ sessionId: "demo-loose", title: "Lint fixes merged", status: "ok" });
        own.updateSession("demo-loose", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
        await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Done'`);
        assert.equal(await page.eval<string>(`${dotted}.querySelector('.pv-t').textContent`), "lint fixes holds no card");
        await page.eval(`${dotted}.querySelector('.pv-t > span').click()`);
        await page.waitFor(`${win} && document.querySelector('#session .dhead .meta').textContent.endsWith('Ended') && !${dotted}`);
        assert.deepEqual(own.listResults().filter((r) => r.sessionId === "demo-loose" && !r.seenAt), [], "its results seen, its card gone from the board behind");
        await page.click("#session .dclose");
        await page.waitFor(`!${win} && document.activeElement?.matches('.pv-board .pv-card')`); // the focus on a card near the one gone, not dropped to the page
      },
      looseSession,
    ),
  );

  it("asks again, at a later draw, for a result its window failed to mark seen, never at once in a loop", () =>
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
        await page.waitFor(`${win} && ${title} === 'lint fixes'`);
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

  it("a drag no click ends leaves the next click to what it lands on", async () => {
    const page = await open();
    await page.waitFor(card("Saved cards"));
    // Pointer events with no click after them, as when a redraw takes the pressed card away; off the board, nothing moves.
    await page.eval(`(() => {
      const c = ${card("Saved cards")};
      const r = c.getBoundingClientRect();
      const at = (type, x, buttons) => new PointerEvent(type, { bubbles: true, button: 0, buttons, pointerId: 7, pointerType: "mouse", clientX: x, clientY: r.top + 8 });
      c.dispatchEvent(at("pointerdown", r.left + 8, 1));
      document.dispatchEvent(at("pointermove", -100, 1));
      document.dispatchEvent(at("pointerup", -100, 0));
    })()`);
    await page.waitFor("!document.querySelector('.mv-ghost')");
    await openCard(page, "Coupon field");
  });

  it("a real drag released on the card it lifted ends with the drag's click, which opens no window", async () => {
    const page = await open();
    const at = await page.centre(`${card("Saved cards")}.querySelector('.pv-t > span')`);
    await page.drag(at, async () => at, { lifted: "document.querySelector('.mv-ghost')" });
    await page.waitFor("!document.querySelector('.mv-ghost')");
    await page.eval("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
    assert.equal(await page.eval<boolean>(`!!${win}`), false, "the click that ended the drag was the drag's");
    // The guard is gone with that click: the next one opens the window.
    await page.click(".pv-board .pv-card[data-title=\"Saved cards\"] .pv-t > span");
    await page.waitFor(`${win} && ${title}.startsWith('Saved cards')`);
  });

  it("opens a card full screen on a phone, on its conversation, its card's part in a tab, and goes back to the board from it", () =>
    ownPhone(async (page, own) => {
      await page.waitFor(card("Order summary beside the cart"));
      // Under the question open above it, at the screen's fold: a tap lands only on what is on screen.
      await page.eval("document.querySelector(\".pv-card[data-title='Order summary beside the cart']\").scrollIntoView({ block: 'center' })");
      await page.tap(".pv-card[data-title='Order summary beside the cart'] .pv-t > span");
      await page.waitFor(`${arrived("session")} && ${STILL}`);
      assert.deepEqual(await page.eval<number[]>("(() => { const r = document.querySelector('#session').getBoundingClientRect(); return [r.left, r.top, r.width, Math.round(r.height)]; })()"), [0, 0, 390, 844], "the whole screen");
      assert.equal(await page.eval<boolean>("document.querySelector('#session').contains(document.elementFromPoint(195, 842))"), true, "on top down to the screen's bottom edge");
      assert.equal(await page.eval<number>("document.querySelector('#session').scrollWidth - document.querySelector('#session').clientWidth"), 0, "nothing wider than the screen");
      const tabs = "[...document.querySelectorAll('#session .ptab')].map((t) => [t.textContent, t.getAttribute('aria-selected')])";
      assert.deepEqual(await page.eval(tabs), [["Conversation", "true"], ["Card2/3New", "false"]], "the card's says it holds something new");
      // A result is seen once its part shows, not before.
      await page.eval("new Promise((done) => setTimeout(done, 500))");
      const unseen = () => own.listResults().filter((r) => r.sessionId === "demo-checkout" && r.status === "ok" && !r.seenAt).length;
      assert.equal(unseen(), 2, "not seen behind the conversation");
      await page.tap("#session .ptab[data-tab='card']");
      await page.waitFor("document.querySelector('#session .win-card').checkVisibility() && !document.querySelector('#session .win-conv').checkVisibility()");
      await until(() => unseen() === 0, "seen");
      await page.tap("#session .dclose");
      await page.waitFor(`!${win}`);
    }),
  );

  it("shows what waits over the window full screen on a phone: it closes, the question's project unfolds, its card on top", () =>
    ownPhone(async (page) => {
      await setFolded(page, "web-shop", false);
      await setFolded(page, "invoices-api", true);
      await page.tap(".pv-card[data-title='Order summary beside the cart'] .pv-t > span");
      await page.waitFor(arrived("session"));
      await page.eval(`location.hash = "#needs"`);
      const next = "document.querySelector('.pv-board .next:not([data-leaving])')";
      await page.waitFor(`${next}?.dataset.title === 'Per-line VAT rounding' && ${STILL}`);
      const probe = await page.eval<{ open: boolean; top: number; onTop: boolean }>(`(() => {
        const r = ${next}.querySelector('.qtext').getBoundingClientRect();
        return { open: !!${win}, top: Math.round(r.top), onTop: ${next}.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 8)) };
      })()`);
      assert.deepEqual(probe, { open: false, top: probe.top, onTop: true }, "nothing over the question");
      assert.ok(probe.top >= 0 && probe.top < 844, `in view (its top at ${probe.top} px)`);
    }),
  );

  it("shows what waits in a project folded by hand on a computer, the window closed", () =>
    ownDesk(async (page) => {
      await setFolded(page, "invoices-api", true);
      await openCard(page, "Order summary beside the cart");
      await page.eval(`location.hash = "#needs"`);
      await page.waitFor("!document.querySelector('#session[open]') && document.querySelector('.pv-board .next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'");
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

  it("says in the window where its session's review stands: its last change, then what was sent and whether it was read", () =>
    ownDesk(async (page, own) => {
      const review = own.listReviews().find((r) => r.title === "Checkout copy proposals");
      assert.ok(review, "the demo has it");
      await openCard(page, "Order summary beside the cart");
      const facts = `document.querySelector('#session [data-key="rvf-${review.id}"]')?.textContent`;
      await page.waitFor(`${facts}?.startsWith('Last change on this computer')`);
      own.sendReview(review.id, "other", shownOf(own, review.id));
      await page.waitFor(`${facts}?.startsWith('Copied for another conversation') && ${facts}.endsWith('not read yet')`);
      own.recordReviewRead(toShow(own, review.id), "demo-checkout", new Map());
      await page.waitFor(`/ · read /.test(${facts} ?? '')`);
    }),
  );

  it("picks with a digit in the question of the window open, not in the board's", () =>
    ownDesk(async (page) => {
      await page.waitFor(`document.querySelector('.pv-card.next:not([data-leaving])')?.dataset.title === 'Per-line VAT rounding'`);
      await openCard(page, "Order summary beside the cart");
      await page.waitFor("document.querySelector('#session .panel-question .opts')");
      for (const type of ["rawKeyDown", "char", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "1", code: "Digit1", text: type === "char" ? "1" : undefined, windowsVirtualKeyCode: 49 });
      await page.waitFor("document.activeElement instanceof HTMLTextAreaElement");
      assert.equal(await page.eval<boolean>("!!document.activeElement.closest('#session')"), true, "the window's question took the digit");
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

  it("frames a result's picture with no light fringe at its rounded edges in the dark theme, on its card and in its window", () =>
    ownDesk(async (page) => {
      await page.eval("document.documentElement.dataset.theme = 'dark'");
      const order = card("Order summary beside the cart");
      await page.waitFor(`${order}?.querySelector('.pv-r img')`);
      assert.equal(await fringe(page, `${order}.querySelector('.pv-r img')`), 0, "a result's on its card");
      await openCard(page, "Order summary beside the cart");
      assert.equal(await fringe(page, "document.querySelector('#session .rtile img')"), 0, "a result's in its window");
    }),
  );
});
