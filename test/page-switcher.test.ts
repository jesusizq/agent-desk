// The page in a real headless Chrome: the quick switcher. Every live session in the order it started, as a terminal's
// tabs, with what it does and how it stands; one tap opens its conversation, from the board or from another one. A list
// under its header button on a computer, a sheet from the bottom on a phone; no veil over the page in either.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Store } from "../src/store/store.ts";
import { type Page } from "./browser.ts";
import { SHOP_BOARD } from "./board-fixtures.ts";
import { arrived, fetchNow, ownDesk, ownPhone, setupPage, SKIP, underFinger, withBoards } from "./page-harness.ts";

const ROWS = "[...document.querySelectorAll('#switcher .sw-row')]";
const rowOf = (sid: string) => `document.querySelector('#switcher .sw-row[data-session="${sid}"]')`;
/** The rows as the list shows them: session, project, what it does, the word for how it stands, and whether it is loud. */
const rows = (page: Page) =>
  page.eval<[string, string, string, string, boolean][]>(
    `${ROWS}.map((r) => [r.dataset.session, r.querySelector('.sw-p').textContent, r.querySelector('.sw-t').textContent, r.querySelector('.sw-w').textContent, r.classList.contains('needs')])`,
  );
const BODY = "document.querySelector('#session .session-body')";
/** The window open on a session's conversation, with the box to write to it. */
const onConversationOf = (sid: string) => `${arrived("session")} && ${BODY}?.dataset.session === '${sid}' && !!document.querySelector('#session .chat-footer textarea')`;
/** What the browser draws behind the open list: nothing (no colour, no blur) is no veil. */
const VEIL = "(() => { const s = getComputedStyle(document.getElementById('switcher'), '::backdrop'); return [s.backgroundColor, s.backdropFilter]; })()";
const NO_VEIL = ["rgba(0, 0, 0, 0)", "none"];
/** An element's box, as getBoundingClientRect().toJSON() gives it. */
type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

/** Boards whose card a session holds outside In progress: VAT rounding's in Waiting, the untitled one's in To do. */
const HELD_WAITING = "# invoices-api\n\n## Waiting\n- Credit notes rounding [lock] demo-iva\n  waits: the accountant's rule for credit notes\n";
const HELD_TODO = "# docs-site\n\n## Todo\n- Search over the guides [lock] new-said\n";

/** Two sessions after the demo's three: one never asked anything, one that said something but has no title. */
function twoMore(own: Store): void {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  own.upsertSession({ id: "new-quiet", provider: "Tool", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, startedAt: at(40) });
  own.updateSession("new-quiet", (s) => ({ ...s, state: "waiting" }));
  own.upsertSession({ id: "new-said", provider: "Tool", project: { name: "docs-site", dir: "/home/demo/Projects/docs-site" }, startedAt: at(20) });
  own.updateSession("new-said", (s) => ({ ...s, state: "waiting", lastMessage: { text: "\n\n**Ready** when you are.\nSecond line.", at: at(19) } }));
}

describe("page: the quick switcher of live sessions", SKIP, () => {
  setupPage();

  it("lists the live sessions as they started, each with its project and its card In progress, else its title, else what it said, else that nothing was asked; only one that asks is loud, and asking never moves it", async () => {
    // A card held in Waiting or To do is not what the session does now: its row keeps the title, or what it said.
    await withBoards({ "web-shop": SHOP_BOARD, "invoices-api": HELD_WAITING, "docs-site": HELD_TODO }, () =>
      ownDesk(async (page, own) => {
        const button = "document.getElementById('sessions')";
        await page.waitFor(`!${button}.hidden && ${button}.textContent.includes('5')`);
        assert.equal(await page.eval<boolean>(`!!${button}.querySelector('.dot.st-needs') && ${button}.hasAttribute('data-asking')`), true, "sessions ask: its mark is the loud one");
        assert.equal(await page.eval<string>(`${button}.getAttribute('aria-label')`), "5 live sessions, 2 need you");
        await page.click("#sessions");
        await page.waitFor(arrived("switcher"));
        assert.equal(await page.eval<string>("document.querySelector('#switcher .sw-h').textContent"), "Live sessions · 5");
        assert.deepEqual(await rows(page), [
          ["demo-iva", "invoices-api", "VAT rounding", "Needs you", true],
          ["demo-checkout", "web-shop", "Order summary beside the cart", "Needs you", true],
          ["demo-pagos", "web-shop", "Stripe webhooks", "Working", false],
          ["new-quiet", "web-shop", "Nothing asked yet", "Waiting for you", false],
          ["new-said", "docs-site", "Ready when you are.", "Waiting for you", false],
        ]);
        assert.equal(await page.eval<boolean>(`${ROWS}.some((r) => r.dataset.session === 'demo-landing')`), false, "an ended session is not listed");
        // A question from the last started: it turns loud where it is, the order kept as the sessions started.
        own.ask({ sessionId: "new-said", kind: "question", text: "Publish the docs now?", options: ["Yes", "No"] });
        await fetchNow(page);
        await page.waitFor(`${rowOf("new-said")}?.classList.contains('needs')`);
        assert.deepEqual((await rows(page)).map((r) => r[0]), ["demo-iva", "demo-checkout", "demo-pagos", "new-quiet", "new-said"]);
        // One that ends leaves the list, and the count; its row had the focus: the row now in its place takes it.
        await page.eval(`${rowOf("new-quiet")}.focus()`);
        own.updateSession("new-quiet", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
        await fetchNow(page);
        await page.waitFor(`!${rowOf("new-quiet")} && document.querySelector('#switcher .sw-h').textContent === 'Live sessions · 4'`);
        assert.match(await page.eval<string>(`${button}.textContent`), /4$/);
        assert.equal(await page.eval<string>("document.activeElement.dataset.session"), "new-said", "the focus stays in the list");
      }, twoMore),
    );
  });

  it("is calm while no session asks: its button carries no loud mark", async () => {
    await ownDesk(
      async (page) => {
        const button = "document.getElementById('sessions')";
        await page.waitFor(`!${button}.hidden && ${button}.textContent.includes('3')`);
        assert.equal(await page.eval<boolean>(`!${button}.querySelector('.dot') && !!${button}.querySelector('svg.i') && !${button}.hasAttribute('data-asking')`), true);
        assert.equal(await page.eval<string>(`${button}.getAttribute('aria-label')`), "3 live sessions");
      },
      (own) => {
        for (const q of own.listQuestions().filter((x) => x.status === "open")) own.dismiss(q.id);
      },
    );
  });

  it("on a computer, opens as a list under its button with no veil; Escape or a click outside closes it, the focus back on its button", async () => {
    await ownDesk(async (page) => {
      await page.click("#sessions");
      await page.waitFor(arrived("switcher"));
      const [list, button] = await page.eval<[Box, Box]>("[document.getElementById('switcher').getBoundingClientRect().toJSON(), document.getElementById('sessions').getBoundingClientRect().toJSON()]");
      assert.ok(list.top >= button.bottom && list.top - button.bottom < 12, `the list hangs under its button: ${list.top} under ${button.bottom}`);
      assert.ok(list.width < 500, `a list, not a sheet across the screen: ${list.width}`);
      assert.deepEqual(await page.eval<string[]>(VEIL), NO_VEIL, "the board behind is not dimmed");
      assert.equal(await page.eval<string>("document.getElementById('sessions').getAttribute('aria-expanded')"), "true");
      // From the keys: the first row has the focus, Down and Up move through them, round the ends.
      assert.equal(await page.eval<string>("document.activeElement.dataset.session"), "demo-iva");
      await page.press("ArrowDown");
      assert.equal(await page.eval<string>("document.activeElement.dataset.session"), "demo-checkout");
      await page.press("ArrowUp");
      await page.press("ArrowUp");
      assert.equal(await page.eval<string>("document.activeElement.dataset.session"), "demo-pagos");
      await page.press("Escape");
      // Its button says it is closed once the dialog's close event (queued after it closes) has run.
      await page.waitFor("!document.getElementById('switcher').open && document.getElementById('sessions').getAttribute('aria-expanded') === 'false'");
      assert.equal(await page.eval<string>("document.activeElement.id"), "sessions", "the focus goes back to its button");
      // A click outside closes it and does nothing else.
      await page.click("#sessions");
      await page.waitFor(arrived("switcher"));
      await page.clickAt(200, 600);
      await page.waitFor("!document.getElementById('switcher').open");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('dialog[open]')].map((d) => d.id)"), []);
    });
  });

  it("on a computer, one click opens a session's conversation with its box, and from it another session's without closing the window", async () => {
    await ownDesk(async (page) => {
      await page.click("#sessions");
      await page.waitFor(arrived("switcher"));
      await page.click(".sw-row", "payment webhooks");
      await page.waitFor(onConversationOf("demo-pagos"));
      assert.equal(await page.eval<boolean>("document.getElementById('switcher').open"), false);
      await page.eval("window.windowClosed = 0; document.getElementById('session').addEventListener('close', () => window.windowClosed++)");
      // The window's head holds the switcher too: the session shown is marked, and has the focus.
      await page.click("#session .win-sw");
      await page.waitFor(arrived("switcher"));
      assert.equal(await page.eval<string>(`${ROWS}.filter((r) => r.getAttribute('aria-current') === 'true').map((r) => r.dataset.session).join()`), "demo-pagos");
      assert.equal(await page.eval<string>("document.activeElement.dataset.session"), "demo-pagos");
      assert.deepEqual(await page.eval<string[]>(VEIL), NO_VEIL, "the conversation behind is not dimmed");
      await page.click(".sw-row", "VAT rounding");
      await page.waitFor(onConversationOf("demo-iva"));
      assert.equal(await page.eval<number>("window.windowClosed"), 0, "the window stayed open");
      assert.equal(await page.eval<string>("document.querySelector('#session .dhead h3').textContent"), "VAT rounding");
    });
  });

  it("on a phone, its button sits in the header beside the bell and Display, its mark and count, loud while a session asks; shown with a question on top, it covers nothing, the question's Send in reach", async () => {
    await ownPhone(async (page) => {
      const SEND = "document.querySelector('.next button.send')";
      await page.waitFor(`!!${SEND} && !document.getElementById('sessions').hidden`);
      const at = await page.eval<{ inHeader: boolean; label: string; count: string; loud: boolean; aria: string; centres: number[]; boxes: [Box, Box, Box]; over: number }>(`(() => {
        const b = document.getElementById('sessions');
        const hd = document.querySelector('header.top');
        const box = (s) => document.querySelector(s).getBoundingClientRect().toJSON();
        const [r, h] = [b.getBoundingClientRect(), hd.getBoundingClientRect()];
        return { inHeader: r.top >= h.top && r.bottom <= h.bottom, label: getComputedStyle(b.querySelector('.sw-lbl')).display, count: b.querySelector('.sw-n').textContent,
          loud: !!b.querySelector('.dot.st-needs') && b.hasAttribute('data-asking'), aria: b.getAttribute('aria-label'),
          centres: ['.brand', '#sessions', '#alerts', '#theme'].map((s) => { const x = box(s); return Math.round(x.top + x.height / 2); }),
          boxes: ['#sessions', '#alerts', '#theme'].map(box), over: hd.scrollWidth - hd.clientWidth };
      })()`);
      assert.equal(at.inHeader, true, "in the header, not floating over the board");
      assert.ok(Math.max(...at.centres) - Math.min(...at.centres) <= 2, `one row with the product's name: ${at.centres.join(", ")}`);
      const [sw, bell, display] = at.boxes;
      assert.ok(sw.right <= bell.left && bell.left - sw.right <= 10 && bell.right <= display.left, `just before the bell, then Display: ${JSON.stringify(at.boxes)}`);
      assert.equal(at.over, 0, "the header does not overflow");
      assert.deepEqual([at.label, at.count, at.loud, at.aria], ["none", "3", true, "3 live sessions, 2 need you"], "its mark and count, loud while sessions ask");
      // Nothing hides it, and nothing covers the first question's box: a finger reaches both.
      assert.equal(await page.eval<boolean>(underFinger("document.getElementById('sessions')")), true, "the button shows");
      assert.equal(await page.eval<boolean>(underFinger(SEND)), true, "the question's Send is not covered");
    });
  });

  it("on a phone, its header button opens a sheet from the bottom with no veil; a tap outside or on its handle closes it, a row opens that conversation, its Send in reach, and its head switches to another", async () => {
    await ownPhone(async (page) => {
      await page.waitFor("!document.getElementById('sessions').hidden");
      await page.tap("#sessions");
      await page.waitFor(arrived("switcher"));
      const sheet = await page.eval<Box>("document.getElementById('switcher').getBoundingClientRect().toJSON()");
      assert.ok(sheet.width === 390 && Math.abs(sheet.bottom - 844) <= 1, `a sheet across the bottom: ${JSON.stringify(sheet)}`);
      assert.deepEqual(await page.eval<string[]>(VEIL), NO_VEIL, "the board behind is not dimmed");
      await page.tapAt(195, 300);
      await page.waitFor("!document.getElementById('switcher').open");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('dialog[open]')].map((d) => d.id)"), [], "the tap outside did nothing else");
      await page.tap("#sessions");
      await page.waitFor(arrived("switcher"));
      await page.tap("#switcher .sw-handle");
      await page.waitFor("!document.getElementById('switcher').open");
      await page.tap("#sessions");
      await page.waitFor(arrived("switcher"));
      await page.tap(".sw-row", "checkout redesign");
      await page.waitFor(onConversationOf("demo-checkout"));
      assert.equal(await page.eval<boolean>(underFinger("document.querySelector('#session .chat-footer .send')")), true, "the composer's Send is not covered");
      // The window hides the page's header: the switcher is in its head, at the end of the row under the title, under Close.
      const [sw, close] = await page.eval<[Box, Box]>("[document.querySelector('#session .win-sw').getBoundingClientRect().toJSON(), document.querySelector('#session .dclose').getBoundingClientRect().toJSON()]");
      assert.ok(sw.top >= close.bottom && Math.abs(sw.right - close.right) < 2, `under Close: ${JSON.stringify([sw, close])}`);
      await page.tap("#session .win-sw");
      await page.waitFor(arrived("switcher"));
      await page.tap(".sw-row", "VAT rounding");
      await page.waitFor(onConversationOf("demo-iva"));
    });
  });
});
