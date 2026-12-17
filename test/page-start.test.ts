// The page: starting a session from the top bar, a project's menu, a card's «Continue», and resuming one; on a
// private tmux server and a fake tool (fake-start.ts), never the developer's tmux or a real tool.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { sessionStarter } from "../src/server/start.ts";
import { SHOP_BOARD } from "./board-fixtures.ts";
import type { Page } from "./browser.ts";
import { type FakeStart, fakeStart, proveFake, until } from "./fake-start.ts";
import { arrived, openCard, ownDesk, setupPage, SKIP, withBoards } from "./page-harness.ts";

const WINDOW = "document.getElementById('start-session')";
const ROWS = `[...${WINDOW}.querySelectorAll('.st-row')].map((r) => r.textContent)`;
// Drawn once the options are read (an adapter run, slow on a busy machine); the message box shows before.
const START = `${WINDOW}.querySelector('[data-key=start]')`;

/** Types `text` in the window's message box as the developer does: the box's draft follows. @param {Page} page @param {string} text */
async function typeMessage(page: Page, text: string): Promise<void> {
  await page.eval(`(() => { const box = ${WINDOW}.querySelector('.st-msg textarea'); box.focus(); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
}

/** The two clicks of Start: it arms, then starts (the second within its 3 s, without waiting for its countdown). */
async function confirmStart(page: Page, ask: string, runs: () => number): Promise<void> {
  const before = runs();
  await page.eval(`${START}.click()`);
  await page.waitFor(`${START}.matches('.armed') && ${START}.getAttribute('aria-label') === ${JSON.stringify(ask)}`);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(runs(), before, "the first click only asks");
  await page.eval(`${START}.click()`);
}

describe("page: starting a session", SKIP, () => {
  setupPage();
  let f: FakeStart;
  let folder: string;
  before(() => {
    f = fakeStart("Claude Code");
    proveFake(f);
    for (const d of ["personal/miniaturz", "personal/recipes", "work/client-portal", "solo"]) fs.mkdirSync(path.join(f.projects, d), { recursive: true });
    folder = path.join(f.projects, "personal", "miniaturz");
  });
  after(() => f.close());
  const own = (test: Parameters<typeof ownDesk>[0], phone = false, prepare: Parameters<typeof ownDesk>[1] = () => {}) => ownDesk(test, prepare, { start: sessionStarter(f.setup), phone });

  it("starts from the top bar in a folder of ~/Projects found by search, after a second click, with the message as typed", () =>
    own(async (page) => {
      await page.eval("document.getElementById('new-session').click()");
      await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('.st-search') && ${WINDOW}.querySelectorAll('.st-row').length > 4`);
      const rows = await page.eval<string[]>(ROWS);
      assert.ok(rows[0]?.startsWith("invoices-api") && rows[1]?.startsWith("web-shop"), `open projects first: ${rows.join(" | ")}`);
      assert.ok(rows.some((r) => r.startsWith("personal") && r.includes("not open on the desk")));
      assert.ok(rows.at(-1)?.includes("mkdir"), "no scratch folder: it says how to make one");
      assert.equal(await page.eval(`${WINDOW}.querySelector('.st-row:last-child').disabled`), true);
      assert.ok(await page.eval(`${WINDOW}.querySelector('.st-more')?.textContent.includes('type to find one')`));
      await page.eval(`(() => { const s = ${WINDOW}.querySelector('.st-search'); s.value = 'mini'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await page.waitFor(`${ROWS}.length === 1`);
      await page.eval(`${WINDOW}.querySelector('.st-row').click()`);
      await page.waitFor(`${WINDOW}.querySelector('.st-where').textContent.includes('personal/miniaturz')`);
      assert.deepEqual(await page.eval(`[...${WINDOW}.querySelectorAll('select')].map((s) => s.selectedOptions[0].textContent)`), ["Big (as configured)", "high (as configured)"], "first as the tool's settings configure it");
      assert.deepEqual(await page.eval(`[...${WINDOW}.querySelectorAll('select')[0].options].map((o) => o.textContent)`), ["Big (as configured)", "Small"], "the configured one listed once");
      assert.equal(await page.eval(`${START}.disabled`), true, "no message yet");
      const message = "-x; add the upload limit\n\nthen #(stop)";
      await typeMessage(page, message);
      assert.match(await page.eval<string>(`${WINDOW}.querySelector('.st-what').textContent`), /^Claude Code · ~\/Projects\/personal\/miniaturz · new tmux window$/);
      await page.eval(`(() => { const s = ${WINDOW}.querySelectorAll('select')[1]; s.value = 'low'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await confirmStart(page, "Start in personal/miniaturz?", () => f.runs().length);
      await until(() => f.runs().some((r) => r.argv.at(-1) === message));
      const run = f.runs().find((r) => r.argv.at(-1) === message);
      assert.equal(run?.cwd, folder);
      assert.deepEqual(run?.argv.slice(2), ["--effort", "low", "--", message], "only the effort changed here is passed; the model runs as configured");
      await page.waitFor(`!${WINDOW}.open && document.querySelector('.mv-bar')?.textContent.includes('Started in personal/miniaturz')`);
      assert.ok(await page.eval(`document.querySelector('.mv-bar [data-key=go]').disabled`), "Go to session waits for it to show on the desk");
      assert.equal(await page.eval("localStorage.getItem('agent-desk:drafts')?.includes('add the upload limit') ?? false"), false, "its draft went with it");
    }));

  it("opens from a project's menu on that project, offers its past conversations, and says why the desk refused under Start", () =>
    own(async (page) => {
      await page.eval("[...document.querySelectorAll('#projects button')].find((b) => b.textContent.includes('web-shop')).click()");
      await page.waitFor("document.querySelector('.pv-ph .more')");
      await page.eval("document.querySelector('.pv-ph .more').click()");
      await page.waitFor("document.querySelector('.pv-ph [data-key=start-here]')");
      await page.eval("document.querySelector('.pv-ph [data-key=start-here]').click()");
      await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('.st-where').textContent.startsWith('web-shop') && ${WINDOW}.querySelector('[data-key=past]')`);
      assert.match(await page.eval<string>(`${WINDOW}.querySelector('[data-key=past] h4').textContent`), /Or resume one of web-shop/);
      await page.eval(`${WINDOW}.querySelector('[data-key=past] .st-row').click()`);
      await page.waitFor(`${START}.textContent.includes('Resume')`);
      assert.match(await page.eval<string>(`${WINDOW}.querySelector('.st-what').textContent`), /^Claude Code · resumes «.+» · new tmux window$/);
      assert.equal(await page.eval(`${WINDOW}.querySelector('.st-msg textarea').placeholder`), "Optional: what should it do now?");
      await confirmStart(page, "Resume in web-shop?", () => f.runs().length);
      // The demo's folders are not on this machine: the desk refuses, and the page says why where it was asked.
      await page.waitFor(`${WINDOW}.textContent.includes('cannot be resumed there')`);
      assert.equal(f.runs().filter((r) => r.argv.includes("--resume")).length, 0);
      const origin = new URL(await page.eval<string>("location.href")).origin;
      assert.deepEqual(page.errors.splice(0), [`Failed to load resource: the server responded with a status of 400 (Bad Request) ${origin}/api/start`], "the refusal, and nothing else");
    }));

  it("offers Continue on a card no live session holds, its message written and editable, a draft per card", () =>
    withBoards({ "web-shop": SHOP_BOARD }, () =>
      own(async (page) => {
        await page.eval("[...document.querySelectorAll('#projects button')].find((b) => b.textContent.includes('web-shop')).click()");
        await openCard(page, "Cart rebase on the new summary");
        await page.waitFor("document.querySelector('#session [data-key=continue] button')");
        await page.eval("document.querySelector('#session [data-key=continue] button').click()");
        await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('[data-key=card]')`);
        assert.equal(await page.eval(`${WINDOW}.querySelector('.st-card').textContent`), "Cart rebase on the new summary");
        assert.match(await page.eval<string>(`${WINDOW}.querySelector('.st-msg textarea').value`), /^Go on with the card «Cart rebase on the new summary» of the board/);
        assert.ok(await page.eval(`${WINDOW}.querySelector('.st-where').textContent.startsWith('web-shop')`));
        await typeMessage(page, "Go on with the cart rebase, and keep the summary sticky");
        await page.eval("document.getElementById('start-session').close()");
        // Another card's Continue opens on its own message, never the one written for the first.
        await openCard(page, "Stripe webhooks");
        await page.eval("document.querySelector('#session [data-key=continue] button').click()");
        await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('.st-card')?.textContent === 'Stripe webhooks'`);
        assert.match(await page.eval<string>(`${WINDOW}.querySelector('.st-msg textarea').value`), /^Go on with the card «Stripe webhooks»/);
        await page.eval("document.getElementById('start-session').close()");
        await openCard(page, "Cart rebase on the new summary");
        await page.eval("document.querySelector('#session [data-key=continue] button').click()");
        await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('.st-card')?.textContent === 'Cart rebase on the new summary'`);
        assert.equal(await page.eval<string>(`${WINDOW}.querySelector('.st-msg textarea').value`), "Go on with the cart rebase, and keep the summary sticky", "its own draft kept");
        await page.eval("document.getElementById('start-session').close()");
        // A card its session holds and runs has nothing to continue.
        await openCard(page, "Order summary beside the cart");
        assert.equal(await page.eval("!!document.querySelector('#session [data-key=continue]')"), false);
      }, false, (store) => store.updateSession("demo-pagos", (x) => ({ ...x, state: "ended" }))),
    ));

  /** recipes' board with a card the running session "cold", its cache cold, holds; and the chip that continues it, clicked. */
  const coldCard = { recipes: "# recipes\n\n## Doing\n- Warm the cache #a1b2c3 [lock] cold\n" };
  const coldSession: Parameters<typeof ownDesk>[1] = (store) => {
    store.upsertSession({ id: "cold", provider: "Claude Code", project: { name: "recipes", dir: path.join(f.projects, "personal", "recipes") }, title: "cold cache session", state: "waiting" });
    store.mergeMetrics({ sessionId: "cold", contextTokens: 180_000, contextPercent: 18, cacheExpiresAt: new Date(Date.now() - 60_000).toISOString(), coldResume: { costUsd: 1.44 } });
  };
  const continueCold = async (page: Page) => {
    await page.eval("[...document.querySelectorAll('#projects button')].find((b) => b.textContent.includes('recipes')).click()");
    await openCard(page, "Warm the cache");
    const chip = "document.querySelector('#session .dhead [data-key=continue-new]')";
    await page.waitFor(chip);
    await page.eval(`${chip}.click()`);
    await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelector('.st-msg textarea')?.value === 'go on with #a1b2c3' && ${START}?.disabled === false`);
  };
  /** The run of the session started with the card's message once `before` were (the fake tool's runs are the suite's). */
  const onCard = () => f.runs().filter((r) => r.argv.at(-1) === "go on with #a1b2c3");
  const startedOnCard = async (before: number) => {
    await until(() => onCard().length > before);
    return onCard().at(-1) ?? assert.fail("no run");
  };

  it("continues a cold session's card in a new session that takes it from that session", () =>
    withBoards(coldCard, () =>
      own(
        async (page, store) => {
          await continueCold(page);
          const before = onCard().length;
          await page.eval(`${START}.click()`);
          await page.waitFor(`${START}.matches('.armed')`);
          await page.eval(`${START}.click()`);
          const sid = (await startedOnCard(before)).argv[1] ?? "";
          const take = store.takeCardTake(sid)?.take;
          assert.deepEqual(take && { ...take, at: "" }, { sessionId: sid, project: "recipes", card: "a1b2c3", from: "cold", at: "" }, "its first SessionStart takes the card from the cold session");
        },
        false,
        coldSession,
      ),
    ));

  it("passes no card to a session the developer starts in another project from the card's window", () =>
    withBoards(coldCard, () =>
      own(
        async (page, store) => {
          await continueCold(page);
          await page.eval(`${WINDOW}.querySelector('.st-where').click()`);
          await page.eval(`(() => { const s = ${WINDOW}.querySelector('.st-search'); s.value = 'mini'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
          await page.waitFor(`${ROWS}.length === 1`);
          await page.eval(`${WINDOW}.querySelector('.st-row').click()`);
          await page.waitFor(`${WINDOW}.querySelector('.st-where').textContent.includes('personal/miniaturz')`);
          const before = onCard().length;
          await confirmStart(page, "Start in personal/miniaturz?", () => f.runs().length);
          const run = await startedOnCard(before);
          const sid = run.argv[1] ?? "";
          assert.equal(run.cwd, folder);
          assert.equal(store.takeCardTake(sid), undefined, "started with the card's words, its lock left with its holder");
        },
        false,
        coldSession,
      ),
    ));

  it("is a «+» on the phone, and starts from there behind the same second click", () =>
    own(async (page) => {
      assert.equal(await page.eval("getComputedStyle(document.querySelector('#new-session .lbl')).display"), "none");
      await page.eval("document.getElementById('new-session').click()");
      await page.waitFor(`${arrived("start-session")} && ${WINDOW}.querySelectorAll('.st-row').length > 4`);
      const box = await page.eval<{ w: number; h: number }>(`(() => { const r = ${WINDOW}.getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
      assert.equal(box.w, 390, "the window takes the phone's width");
      await page.eval(`(() => { const s = ${WINDOW}.querySelector('.st-search'); s.value = 'solo'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await page.waitFor(`${ROWS}.length === 1`);
      await page.eval(`${WINDOW}.querySelector('.st-row').click()`);
      await typeMessage(page, "try the new parser");
      await confirmStart(page, "Start in solo?", () => f.runs().length);
      await until(() => f.runs().some((r) => r.argv.at(-1) === "try the new parser"));
    }, true));
});
