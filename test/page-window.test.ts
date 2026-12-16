// The page in a real headless Chrome: the window a card or a session opens in. What the desk types in the session's
// terminal is in its head, two clicks to send; the card beside the conversation says how the session runs; a draft
// outlives the window, and the focus goes back to where it was.
import assert from "node:assert/strict";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Session, Worktree } from "../src/core/protocol.ts";
import { procInfo } from "../src/core/proc.ts";
import type { Store } from "../src/store/store.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import type { Page } from "./browser.ts";
import { tempHome } from "./helpers.ts";
import { arrived, fetchNow, open, openCard, ownDesk, ownPhone, setupPage, SKIP, STILL, store, toCard, toConversation, until, withBoards } from "./page-harness.ts";

const TMUX: NonNullable<Session["tmux"]> = { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] };
/** The checkout session in tmux, whose adapter says how to start it afresh. */
function typable(own: Store): void {
  own.updateSession("demo-checkout", (s) => ({ ...s, tmux: TMUX }));
  own.mergeMetrics({ sessionId: "demo-checkout", coldResume: { command: "/ahorro:handoff" } });
}
/** A conversation several screens long on the checkout session. */
function longTalk(own: Store): void {
  for (let i = 0; i < 12; i++) own.addMessage({ sessionId: "demo-checkout", from: "session", text: `Step ${i}\n\n${"The pay button stays in view. ".repeat(12)}` });
}
const closed = "!document.getElementById('session').open";
const key = (id: string) => `document.querySelector('#session .dhead [data-key=${id}]')`;
/** What the page would send to a terminal, kept in `window.sentKeys`: these sessions' panes are no real ones. */
const keepKeys = (page: Page) =>
  page.eval(`(() => { window.sentKeys = []; const real = window.fetch; window.fetch = (route, init) => String(route).endsWith('/keys') ? (window.sentKeys.push(JSON.parse(init.body)), Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))) : real(route, init); })()`);

describe("page: the window of a card and its session", SKIP, () => {
  setupPage();
  let saved: string | undefined;
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    const root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD });
    process.env.AGENT_DESK_BOARDS = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("has /compact, the command that starts afresh and Interrupt in its head as it opens, each sent by a second click", () =>
    ownDesk(async (page) => {
      await openCard(page, "Order summary beside the cart");
      await page.waitFor(STILL);
      const acts = "[...document.querySelectorAll('#session .win-acts > *')]";
      assert.deepEqual(await page.eval<string[]>(`${acts}.map((b) => b.dataset.key ?? b.getAttribute('aria-label') ?? b.textContent.trim())`), ["compact", "fresh", "interrupt", "held", "Go to session", "Find in the conversation"]);
      assert.equal(await page.eval<string>("document.querySelector('#session .dhead > :last-child').getAttribute('aria-label')"), "Close", "then Close");
      assert.equal(await page.eval<boolean>(`${acts}.every((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })`), true, "in sight, nothing over them");
      // On a computer's narrowest window they do not all fit beside the title: it keeps the width it starts from, they wrap under themselves, and Close stays by the corner.
      await page.resize(1241, 900);
      const head = await page.eval<{ title: number; rows: number; besideTitle: boolean; closeInCorner: boolean }>(`(() => {
        const box = (part) => document.querySelector('#session .dhead' + part).getBoundingClientRect();
        const [all, title, acts, close] = ['', ' > div:first-child', ' > .win-acts', ' > .dclose'].map(box);
        const tops = new Set([...document.querySelectorAll('#session .win-acts > *')].map((a) => Math.round(a.getBoundingClientRect().top)));
        return { title: Math.round(title.width), rows: tops.size, besideTitle: acts.left >= title.right && acts.top === close.top, closeInCorner: close.top === title.top && all.right - close.right < 30 };
      })()`);
      assert.deepEqual(head, { title: 260, rows: 2, besideTitle: true, closeInCorner: true });
      await page.resize(1400, 900);
      await keepKeys(page);
      for (const [id, sent] of [["compact", { action: "compact" }], ["fresh", { action: "fresh", command: "/ahorro:handoff" }], ["interrupt", { action: "interrupt" }]] as const) {
        const before = await page.eval<number>("window.sentKeys.length");
        await page.click(`#session .dhead [data-key=${id}]`);
        await page.waitFor(`${key(id)}.classList.contains('armed')`);
        assert.equal(await page.eval<number>("window.sentKeys.length"), before, "one click only asks");
        // Within the 3 s it asks: page.click would first wait for its countdown bar to stop moving.
        await page.eval(`${key(id)}.click()`);
        await page.waitFor(`window.sentKeys.length === ${before + 1}`);
        assert.deepEqual(await page.eval("window.sentKeys.at(-1)"), sent);
      }
      // The way to the same terminal from another one, in the session's part.
      assert.equal(await page.eval<string>("document.querySelector('#session .win-card .attach code').textContent"), "tmux attach -t %1");
      assert.equal(await page.eval<boolean>("!!document.querySelector('#session .cw-why')"), false);
    }, typable));

  it("offers none of them outside tmux, and says why the desk cannot type there", () =>
    ownDesk(async (page, own) => {
      await openCard(page, "Order summary beside the cart");
      assert.equal(await page.eval<number>("document.querySelectorAll('#session :is([data-key=compact], [data-key=fresh], [data-key=interrupt], [data-key^=option-], .attach)').length"), 0);
      assert.match(await page.eval<string>("document.querySelector('#session .win-card .cw-why').textContent"), /^This session is not in tmux, so the desk cannot type into it\. Start the session inside tmux/);
      // Moved into tmux, they come; ended, they go again, with no reason needed: it says it left its card In progress.
      typable(own);
      await page.waitFor(`${key("compact")} && ${key("fresh")} && ${key("interrupt")} && !document.querySelector('#session .cw-why')`);
      own.updateSession("demo-checkout", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      await page.waitFor(`!${key("compact")} && !${key("interrupt")} && document.querySelector('#session .dhead .meta').textContent.includes('Left just now')`);
    }));

  it("offers the keys of a dialog only while the session has one open", () =>
    ownDesk(async (page, own) => {
      await openCard(page, "Stripe webhooks");
      const keys = "[...document.querySelectorAll('#session .win-card [data-key=session] [data-key]')].map((b) => b.dataset.key).filter((k) => /^option-|^enter/.test(k)).join()";
      assert.equal(await page.eval<string>(keys), "");
      const q = own.ask({ sessionId: "demo-pagos", kind: "permission", text: "Run npm test?", options: ["Allow", "Deny"] });
      await page.waitFor(`${keys} === 'option-1,option-2,option-3,option-4,option-5,enter'`);
      own.dismiss(q.id);
      await page.waitFor(`${keys} === ''`);
    }, (own) => void own.updateSession("demo-pagos", (s) => ({ ...s, tmux: TMUX }))));

  it("keeps what is being written through redraws, closing and opening again, never sending it", () =>
    ownDesk(async (page, own) => {
      const box = "document.querySelector('#session .chat-footer textarea')";
      const asked = own.openQuestions().find((q) => q.sessionId === "demo-checkout");
      assert.ok(asked);
      await openCard(page, "Order summary beside the cart");
      await page.click("#session .chat-footer textarea");
      await page.type("Delete only the oldest");
      await page.eval(`window.keptBox = ${box}`);
      // The card, its session and its agents change under the box being typed in: it stays the same element, focused.
      own.mergeMetrics({ sessionId: "demo-checkout", contextPercent: 72 });
      own.upsertAgent("demo-checkout", "summary", { activity: "Editing src/checkout/Totals.tsx" });
      await page.waitFor("document.querySelector('#session .dhead .meta').textContent.endsWith('Context 72%') && document.querySelector('#session .win-card').textContent.includes('Totals.tsx')");
      assert.equal(await page.eval<boolean>(`window.keptBox === ${box} && document.activeElement === ${box}`), true);
      await page.type(" two");
      await page.press("Escape");
      await page.waitFor(closed);
      await openCard(page, "Order summary beside the cart");
      assert.equal(await page.eval<string>(`${box}.value`), "Delete only the oldest two");
      // Too narrow for both parts, through its tabs too.
      await page.resize(800, 900);
      await page.click("#session .ptab[data-tab='card']");
      await page.click("#session .ptab[data-tab='conversation']");
      assert.equal(await page.eval<string>(`${box}.value`), "Delete only the oldest two");
      assert.equal(own.getQuestion(asked.id)?.status, "open", "nothing sent");
    }));

  it("draws the conversation as it arrives, the window's own jump to its end taken for no scroll of the developer's", async () => {
    const page = await open(1400, 400);
    await page.eval("(() => { const real = window.fetch; window.fetch = (u, i) => (String(u).endsWith('/messages') ? new Promise((r) => (window.release = () => r(real(u, i)))) : real(u, i)); })()");
    await openCard(page, "Order summary beside the cart");
    await page.waitFor("window.release");
    const ms = await page.eval<number>(`(async () => {
      const at = performance.now();
      document.querySelector('#session .session-body').dispatchEvent(new Event('scroll')); // as its jump to the end makes one
      release();
      while (document.querySelector('#session .session-body').dataset.fetched !== 'yes') await new Promise(requestAnimationFrame);
      return performance.now() - at;
    })()`);
    assert.ok(ms < 1000, `drawn ${Math.round(ms)} ms after it was let through, not once a scroll would have rested (1200 ms)`);
  });

  it("brings a question that arrives in softly at the conversation's foot, the focus where it was, and takes it away with Dismiss", () =>
    ownDesk(async (page, own) => {
      await openCard(page, "Stripe webhooks");
      await page.waitFor(STILL);
      // Every animation played on the question's card, by its key.
      await page.eval("(() => { window.came = []; const real = Element.prototype.animate; Element.prototype.animate = function (frames, options) { if (this.matches('#session .panel-question')) window.came.push([this.dataset.key, JSON.stringify(frames)]); return real.call(this, frames, options); }; })()");
      const q = own.ask({ sessionId: "demo-pagos", kind: "question", text: "Retry for a day or a week?", options: ["A day", "A week"] });
      await page.waitFor("window.came.length > 0");
      const came = await page.eval<[string, string][]>("window.came");
      assert.deepEqual(came.map(([k]) => k), [`ask-${q.id}`], "once");
      assert.match(came[0]?.[1] ?? "", /"opacity":0/, "it fades in");
      assert.equal(await page.eval<boolean>("document.activeElement === document.querySelector('#session h3')"), true);
      await page.click("#session .panel-question .meta button", "Dismiss");
      await page.waitFor("!document.querySelector('#session .panel-question')");
      assert.equal(own.getQuestion(q.id)?.status, "dismissed");
    }));

  it("is a dialog named by its title, which takes the focus; closed, the focus is back on what opened it", async () => {
    const page = await open();
    const card = ".pv-card[data-title='Order summary beside the cart'] .pv-t > span";
    await page.click(card);
    await page.waitFor(arrived("session"));
    const { nodes } = (await page.send("Accessibility.getFullAXTree")) as { nodes: { role?: { value: string }; name?: { value: string }; ignored: boolean }[] };
    assert.deepEqual(nodes.filter((n) => n.role?.value === "dialog" && !n.ignored).map((n) => n.name?.value), ["Order summary beside the cart 2/3"], "its title, a control that renames it, then its subtasks' count");
    assert.equal(await page.eval<boolean>("document.activeElement === document.querySelector('#session h3')"), true);
    await page.click("#session .dclose");
    await page.waitFor(`${closed} && document.activeElement?.dataset.title === 'Order summary beside the cart'`);
    // From how a session stands, beside the title of a Waiting card it carries, back on it.
    await withBoards({ "web-shop": "# web-shop\n\n## Waiting\n- Stripe webhooks [lock] demo-pagos\n  waits: the bank's answer\n" }, async () => {
      await fetchNow(page);
      await page.click(".pv-card[data-title='Stripe webhooks'] .st-stand");
      await page.waitFor(arrived("session"));
      await page.press("Escape");
      await page.waitFor(`${closed} && document.activeElement?.matches(".pv-card[data-title='Stripe webhooks'] .st-stand")`);
    });
  });

  it("says in the session's part its branch and what of it is not pushed, as its last scan read it", async () => {
    const page = await open();
    const scan = store.listProjectScans().find((p) => p.name === "web-shop");
    assert.ok(scan);
    const main = (more: Partial<Worktree>) =>
      store.putProjectScan({ ...scan, worktrees: scan.worktrees.map((w) => { if (!w.main) return w; const { upstream: _u, unpushed: _n, noUpstream: _x, ...rest } = w; return { ...rest, ...more }; }) });
    const branch = "document.querySelector('#session .cw-facts div:has(> code)').textContent.trim()";
    try {
      main({ upstream: "origin/main", unpushed: 3 });
      await fetchNow(page);
      await openCard(page, "Order summary beside the cart");
      assert.equal(await page.eval<string>(branch), "feat/checkout-mobile", "its scan read another branch: nothing to say of this one");
      store.mergeMetrics({ sessionId: "demo-checkout", branch: "main" });
      await page.waitFor(`${branch} === 'main 3 not pushed'`);
      main({ noUpstream: true });
      await fetchNow(page);
      await page.waitFor(`${branch} === 'main no upstream'`);
      main({ upstream: "origin/main", unpushed: 0 });
      await fetchNow(page);
      await page.waitFor(`${branch} === 'main'`);
    } finally {
      main({ upstream: "origin/main", unpushed: 3 });
      store.mergeMetrics({ sessionId: "demo-checkout", branch: "feat/checkout-mobile" });
    }
  });

  it("opens the project's checkouts over it, and is there again once they close", async () => {
    const page = await open();
    await openCard(page, "Order summary beside the cart");
    await page.click("#session .cw-facts .linkish", "Worktrees");
    await page.waitFor(`${arrived("result")} && document.querySelector('#result h3').textContent === 'Worktrees'`);
    await page.press("Escape");
    await page.waitFor("!document.getElementById('result').open");
    assert.equal(await page.eval<string>("document.querySelector('#session[open] h3')?.textContent"), "Order summary beside the cart2/3");
  });

  /** The card's title the window shows, without its count. */
  const TITLE = "document.querySelector('#session[open] h3 > span')?.textContent";
  const META = "document.querySelector('#session .dhead .meta').textContent";

  it("keeps the box being typed in in sight and focused when a wide window narrows, though the card's tab was shown before it widened", () =>
    ownDesk(async (page) => {
      const box = "document.querySelector('#session .chat-footer textarea')";
      await page.resize(820, 1180);
      await openCard(page, "Order summary beside the cart");
      await toCard(page);
      await page.resize(1180, 820);
      await page.waitFor(`${box}.checkVisibility() && !document.querySelector('#session .ptabs')`);
      await page.click("#session .chat-footer textarea");
      await page.type("Only the oldest");
      await page.resize(1180, 420);
      await page.waitFor("document.querySelector('#session .ptabs')");
      assert.deepEqual(await page.eval(`[document.activeElement === ${box}, ${box}.checkVisibility(), ${box}.value]`), [true, true, "Only the oldest"]);
    }));

  it("keeps the card it was opened on while its board cannot be read, saying so, and has it whole once it can", () =>
    withBoards({ "web-shop": SHOP_BOARD, "docs-site": DOCS_BOARD }, (change) =>
      ownDesk(async (page) => {
        // A card its session carries, and two no session on the desk does.
        for (const [project, title, text] of [["web-shop", "Order summary beside the cart", SHOP_BOARD], ["docs-site", "Search over the guides", DOCS_BOARD], ["web-shop", "Saved cards", SHOP_BOARD]] as const) {
          await openCard(page, title);
          change(project, null);
          await fetchNow(page);
          await page.waitFor(`${META}.includes("Its board can't be read")`);
          assert.equal(await page.eval<string>(TITLE), title, "still the card asked for");
          assert.doesNotMatch(await page.eval<string>("document.getElementById('session').textContent"), /No card|No session holds/);
          assert.match(await page.eval<string>("document.querySelector('#session .win-card [data-key=unread]').textContent"), /^Its board can't be read: .*EACCES/);
          change(project, text);
          await fetchNow(page);
          await page.waitFor(`!${META}.includes("can't be read") && ${TITLE} === ${JSON.stringify(title)}`);
          await page.press("Escape");
          await page.waitFor(closed);
        }
      })));

  it("opened on a session, shows the card it carries at each moment; opened on a card, stays on that card", () =>
    withBoards({ "web-shop": SHOP_BOARD }, (change) =>
      ownDesk(async (page) => {
        // Its session finishes the card and takes another one.
        const later = SHOP_BOARD.replace("- Order summary beside the cart [lock] demo-checkout\n", "- Coupon field at checkout [lock] demo-checkout\n").replace("## Done\n", "## Done\n- Order summary beside the cart\n");
        await page.eval("location.hash = '#s=demo-checkout'");
        await page.waitFor(`${arrived("session")} && ${TITLE} === 'Order summary beside the cart'`);
        change("web-shop", later);
        await fetchNow(page);
        await page.waitFor(`${TITLE} === 'Coupon field at checkout' && ${META}.includes('In progress')`);
        await page.press("Escape");
        await page.waitFor(closed);
        change("web-shop", SHOP_BOARD);
        await fetchNow(page);
        await page.waitFor("!document.querySelector('.pv-card[data-title=\"Coupon field at checkout\"]')");
        await openCard(page, "Order summary beside the cart");
        change("web-shop", later);
        await fetchNow(page);
        await page.waitFor(`${META}.includes('Done')`);
        assert.equal(await page.eval<string>(TITLE), "Order summary beside the cart");
      })));

  it("opens on top of a result left open: the notification of an agent's failure clicked shows the window, with nothing over it", () =>
    ownDesk(async (page, own) => {
      await page.eval("localStorage.setItem('agent-desk:failures', 'on')");
      await page.eval("(() => { window.notes = []; window.Notification = class { static permission = 'granted'; constructor(t) { this.t = t; notes.push(this); } }; Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); })()");
      await openCard(page, "Order summary beside the cart");
      await page.click("#session .rtile");
      await page.waitFor(arrived("result"));
      own.upsertAgent("demo-pagos", "deploy", { goal: "Deploy agent", state: "failed", activity: "Host unreachable" });
      await page.waitFor("notes.some((n) => n.t.includes('Deploy agent'))");
      await page.eval("(() => { delete document.hidden; notes.find((n) => n.t.includes('Deploy agent')).onclick(new Event('click')); })()");
      await page.waitFor(`${TITLE} === 'Stripe webhooks'`);
      assert.deepEqual(await page.eval("[...document.querySelectorAll('dialog[open]')].map((x) => x.id)"), ["session"]);
    }));

  it("asks again for a read that failed, opened again or at a later draw, never at once in a loop", () =>
    ownDesk(async (page, own) => {
      await page.eval(`(() => {
        const real = window.fetch;
        window.reads = 0;
        window.refused = true;
        window.fetch = (url, init) => {
          if (!String(url).endsWith("/demo-pagos/read")) return real(url, init);
          window.reads++;
          return window.refused ? Promise.resolve(new Response('{"error":"disk full"}', { status: 500, headers: { "Content-Type": "application/json" } })) : real(url, init);
        };
      })()`);
      own.updateSession("demo-pagos", (s) => ({ ...s, lastMessage: { text: "Retries are idempotent now.", at: new Date().toISOString() } }));
      await page.waitFor("document.querySelector('.pv-card[data-title=\"Stripe webhooks\"] .chip.you')?.title === 'Retries are idempotent now.'");
      await openCard(page, "Stripe webhooks");
      await page.waitFor("reads === 1");
      await page.eval("new Promise((done) => setTimeout(done, 300))");
      assert.equal(await page.eval<number>("reads"), 1, "not at the draw its failure makes");
      await page.press("Escape");
      await page.waitFor(closed);
      await openCard(page, "Stripe webhooks");
      await page.waitFor("reads === 2 && document.querySelector('#session .status-line.bad .status-count')?.textContent.includes('2 times')"); // the second failure is recorded, not only asked
      await page.eval("window.refused = false");
      await page.eval("(() => { const real = Date.now; Date.now = () => real() + 31_000; document.dispatchEvent(new Event('visibilitychange')); })()");
      await page.waitFor("reads === 3");
      await until(() => !!own.getSession("demo-pagos")?.readAt, "read at the third ask");
    }));

  it("on a phone, keeps the place in the conversation through the card's tab, and its end when it was there", () =>
    ownPhone(async (page) => {
      const body = "document.querySelector('#session .session-body')";
      const fromEnd = `${body}.scrollHeight - ${body}.clientHeight - ${body}.scrollTop`;
      await openCard(page, "Order summary beside the cart");
      await page.waitFor(`${body}.dataset.fetched === 'yes' && ${body}.scrollTop > 450 && ${STILL}`);
      await page.eval(`${body}.scrollTop = 400`);
      await page.waitFor(`document.querySelector('#session .to-end')?.hidden === false`);
      await toCard(page);
      await toConversation(page);
      assert.equal(await page.eval<number>(`Math.round(${body}.scrollTop)`), 400);
      await page.eval(`${body}.scrollTop = ${body}.scrollHeight`);
      await page.waitFor(`document.querySelector('#session .to-end').hidden`);
      await toCard(page);
      await toConversation(page);
      assert.ok((await page.eval<number>(fromEnd)) < 2, "still at its end");
      // Turned while the card's tab shows, its messages wrap anew: the one at the top is still there.
      const onTop = `[...document.querySelectorAll('#session .chat .msg')].find((m) => m.getBoundingClientRect().bottom > ${body}.getBoundingClientRect().top + 1).textContent.match(/Step \\d+/)?.[0]`;
      await page.eval(`[...document.querySelectorAll('#session .chat .msg')].find((m) => m.textContent.includes('Step 8')).scrollIntoView()`);
      await page.eval(`${body}.scrollTop += 20`);
      await page.waitFor(`document.querySelector('#session .to-end')?.hidden === false`);
      assert.equal(await page.eval<string>(onTop), "Step 8");
      await toCard(page);
      await page.resize(844, 390);
      await toConversation(page);
      assert.equal(await page.eval<string>(onTop), "Step 8", "turned");
    }, longTalk));

  it("opens a fold cut at the top where it is, without moving the conversation", () =>
    ownDesk(
      async (page) => {
        const body = "document.querySelector('#session .session-body')";
        await openCard(page, "Order summary beside the cart");
        await page.waitFor(`${body}.dataset.fetched === 'yes' && ${STILL}`);
        await page.eval("document.querySelector('#session .act-line').click()");
        await page.waitFor(`document.querySelector('#session .act.open .act-item') && ${STILL}`);
        const fold = "document.querySelector('#session .act-entry')";
        await page.eval(`${body}.scrollTop += ${fold}.getBoundingClientRect().top - ${body}.getBoundingClientRect().top + ${fold}.offsetHeight / 2`);
        await page.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        const at = `Math.round(${fold}.getBoundingClientRect().top - ${body}.getBoundingClientRect().top)`;
        const before = await page.eval<number>(at);
        assert.ok(before < 0, "cut");
        await page.eval(`${fold}.querySelector('.act-item').click()`);
        await page.waitFor(`${fold}.querySelector('.act-body') && ${fold}.offsetHeight > 300 && ${STILL}`);
        const moved = (await page.eval<number>(at)) - before;
        assert.ok(Math.abs(moved) <= 2, `moved ${moved} px`);
      },
      (own) => {
        for (let i = 0; i < 4; i++) own.addMessage({ sessionId: "demo-checkout", from: "session", step: true, text: `Trying ${i}\n\n${"The pay button stays in view. ".repeat(20)}` });
        longTalk(own);
      },
    ));

  it("has its results seen as soon as it is wide enough to show them", () =>
    ownDesk(async (page, own) => {
      const unseen = () => own.listResults().filter((r) => r.sessionId === "demo-checkout" && r.status === "ok" && !r.seenAt).length;
      await page.resize(820, 900);
      await openCard(page, "Order summary beside the cart");
      await page.waitFor(STILL);
      assert.equal(unseen(), 2, "behind the conversation");
      // No fetch of the desk draws the page meanwhile.
      await page.eval("(() => { const real = window.fetch; window.fetch = (u, i) => (String(u).startsWith('/api/state') ? new Promise(() => {}) : real(u, i)); })()");
      await page.resize(1200, 900);
      await until(() => unseen() === 0, "seen");
    }));

  it("gives the command its context calls for to copy only where no button of its head types it", () =>
    ownDesk(async (page) => {
      const ctx = "document.querySelector('#session .dhead .ctx')";
      await openCard(page, "Order summary beside the cart");
      assert.deepEqual(await page.eval(`[${ctx}.textContent, ${ctx}.querySelector('.warn:not(.mini)').tagName, !!${ctx}.querySelector('.mini.warn')]`), ["Context 84%", "SPAN", true]);
      assert.match(await page.eval<string>(`${ctx}.querySelector('.chip').title`), /A good moment to compact, between two tasks: \/compact$/);
    }, (own) => {
      typable(own);
      own.mergeMetrics({ sessionId: "demo-checkout", contextPercent: 84, suggestion: { reason: "context-full", command: "/compact" } });
    }));

  it("shows the first eight agents not finished, the failed and blocked first, the rest a click away", () =>
    ownDesk(async (page) => {
      const rows = "[...document.querySelectorAll('#session [data-key=agents] .arow')].map((r) => r.querySelector('.agoal').textContent)";
      await openCard(page, "Stripe webhooks");
      const first = await page.eval<string[]>(rows);
      assert.equal(first.length, 8);
      assert.deepEqual(first.slice(0, 2), ["Agent 11", "Agent 10"], "what is in trouble, though it started last");
      const total = await page.eval<number>("import('/agents.js').then((m) => m.agentsLeft('demo-pagos').length)");
      await page.click("#session [data-key=agents] .show-more", `+${total - 8} more`);
      await page.waitFor(`${rows}.length === ${total}`);
      await page.click("#session [data-key=agents] .show-more", "Show fewer");
      await page.waitFor(`${rows}.length === 8`);
    }, (own) => {
      for (let i = 0; i < 12; i++) own.upsertAgent("demo-pagos", `many-${i}`, { goal: `Agent ${i}`, state: i === 11 ? "failed" : i === 10 ? "blocked" : "working" });
    }));

  it("on a phone, cuts a very long title to three lines, whole in its tooltip, and tells in words what End session does", () => {
    const long = `Checkout ${"that keeps the pay button in view at every size and ".repeat(8)}ships`;
    return withBoards({ "web-shop": SHOP_BOARD.replace("Order summary beside the cart", long) }, () =>
      ownPhone(async (page) => {
        await openCard(page, long);
        const lines = "(() => { const h = document.querySelector('#session h3'); return Math.round(h.clientHeight / parseFloat(getComputedStyle(h).lineHeight)); })()";
        assert.equal(await page.eval<number>(lines), 3);
        assert.equal(await page.eval<string>("document.querySelector('#session h3 > span').title"), long);
        await toCard(page);
        assert.equal(await page.eval<boolean>("[...document.querySelectorAll('#session .win-card .cw-why')].some((p) => p.checkVisibility() && p.textContent === 'End session stops its process, as closing its terminal would.')"), true);
      }, (own) => void own.updateSession("demo-checkout", (s) => ({ ...s, process: { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] } }))));
  });
});
