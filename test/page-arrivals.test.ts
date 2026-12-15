// The page in a real headless Chrome, over the demo store: arrivals, forgetting and the question's card.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DOCS_BOARD, INFRA_BOARD, INVOICES_BOARD, SHOP_BOARD } from "./board-fixtures.ts";
import { arrived, base, browser, DRAWN, elsewhere, NO_DRAFT_KEPT, QUIET_OUT_OF_REACH, open, openPhone, openResultOf, ownDesk, ownPhone, pages, pickQuestion, sessionChipOf, setFolded, setupPage, SKIP, STILL, store, toCard, toConversation, withBoards } from "./page-harness.ts";
import { type Page } from "./browser.ts";

describe("page: arrivals, forgetting and the question's card", SKIP, () => {
  setupPage();

  describe("a question that arrives tells of itself without interrupting", () => {
    /** A waiting session listening on the desk; ended afterwards, its questions dismissed. */
    function listening(id: string, title: string) {
      store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title, state: "waiting" });
      const stop = store.listen(id);
      return () => {
        stop();
        for (const q of store.openQuestions(id)) store.dismiss(q.id);
        store.updateSession(id, (s) => ({ ...s, state: "ended" }));
      };
    }
    const bubble = "document.getElementById('arrival')";
    const bubbleUp = `${bubble}.matches(':popover-open') && !${bubble}.inert`;
    /** The bubble's 8 s before it goes back into Waiting on you pass when the test says (`retreatNow()`, the count of retreats it ran), never during its steps on a loaded machine. */
    const heldRetreat =
      "const later = window.setTimeout, drop = window.clearTimeout, due = new Map(); let n = 0;" +
      "window.setTimeout = (f, ms, ...a) => (ms === 8000 ? (due.set(--n, () => f(...a)), n) : later(f, ms, ...a));" +
      "window.clearTimeout = (id) => (due.delete(id) ? undefined : drop(id));" +
      "window.retreatNow = () => { const run = [...due.values()]; due.clear(); run.forEach((f) => f()); return run.length; };";
    async function openWith(source: string, width = 1400, height = 900): Promise<Page> {
      const page = await browser.newPage(width, height);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      return page;
    }

    it("in the asking session's open panel, comes into its conversation: no bubble, nothing said elsewhere, the focus left where it was", async () => {
      const done = listening("arrive-panel", "asks in its panel");
      try {
        const page = await open();
        await page.click(".pv-ses", "asks in its panel");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
        await page.eval("document.querySelector('#session .dhead .dclose').focus()");
        await page.eval("window.rose = 0; const a = Element.prototype.animate; Element.prototype.animate = function (f, o) { if (this.matches('.panel-question') && f[0]?.opacity === 0) rose++; return a.call(this, f, o); }");
        store.ask({ sessionId: "arrive-panel", kind: "question", text: "Asked while its panel is open?", options: ["Yes", "No"] });
        await page.waitFor("document.querySelector('#session .panel-question')?.textContent.includes('Asked while its panel is open?')");
        assert.equal(await page.eval<number>("rose"), 1, "it comes into the panel's foot with a motion");
        await new Promise((r) => setTimeout(r, 400));
        assert.deepEqual(
          await page.eval(`[${bubble}.matches(':popover-open'), document.querySelectorAll('.said-note, .status-line[data-key^=said]').length, document.activeElement === document.querySelector('#session .dhead .dclose')]`),
          [false, 0, true],
        );
        await page.press("Escape");
      } finally {
        done();
      }
    });

    /** Where the line of what demo-pagos asks lands on the board: its top, and the bottom of the board's scroll area. */
    const landed = (text: string) =>
      `(() => { const l = [...document.querySelectorAll('.pv-col[data-column=Waiting] .pv-need')].find((r) => r.textContent.includes(${JSON.stringify(text)})); return l ? [l.getBoundingClientRect().top, l.closest('.page').getBoundingClientRect().bottom] : null; })()`;

    it("in sight on the board, arrives in its session's card only", async () => {
      // A screen tall enough for the card the session's question raises into Waiting on you.
      const page = await open(1400, 1400);
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Arriving in plain sight?" });
      try {
        await page.waitFor(`${landed("Arriving in plain sight?")} !== null`);
        const [top, bottom] = await page.eval<[number, number]>(landed("Arriving in plain sight?"));
        assert.ok(top < bottom, `its line on the screen: ${top} above ${bottom}`);
        await new Promise((r) => setTimeout(r, 400));
        assert.deepEqual(await page.eval(`[${bubble}.matches(':popover-open'), document.querySelectorAll('.said-note, .status-line[data-key^=said]').length]`), [false, 0]);
      } finally {
        store.dismiss(asked.id);
      }
    });

    it("on a computer, landing in a card below the board's scroll area, is out of sight: a bubble tells of it, gone once scrolled to", async () => {
      // Its 8 s retreat held: only the scroll takes the bubble away.
      const page = await openWith(heldRetreat);
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Arriving below the screen?" });
      try {
        await page.waitFor(`${landed("Arriving below the screen?")} !== null && ${bubbleUp}`);
        const [top, bottom] = await page.eval<[number, number]>(landed("Arriving below the screen?"));
        assert.ok(top >= bottom, `its line under the board's scroll area: ${top} below ${bottom}`);
        await page.eval("[...document.querySelectorAll('.pv-waiting .pv-need')].find((r) => r.textContent.includes('Arriving below the screen?')).scrollIntoView({ block: 'center' })");
        await page.waitFor(`!${bubble}.matches(':popover-open')`);
      } finally {
        store.dismiss(asked.id);
      }
    });

    it("out of sight, a bubble over the window says where and what, answered whole in place, and leaves once answered", async () => {
      const done = listening("arrive-out", "asks out of sight");
      try {
        const page = await open();
        await openResultOf(page, "Three pay button variants");
        store.ask({ sessionId: "arrive-out", kind: "question", text: "Which pay button ships?", context: "Variant B tested best on phones.", options: ["A", "B", "C"] });
        await page.waitFor(`${bubbleUp} && !${bubble}.getAnimations().length`); // come to rest
        assert.deepEqual(
          await page.eval(`[${bubble}.parentElement.id, ${bubble}.getAttribute('aria-label'), [...${bubble}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)]`),
          ["result", "New question", ["Hide this notice: the question stays on the board", "Expand", "Go"]],
          "inside the window on top, so it can be clicked; every button named",
        );
        assert.match(await page.eval<string>(`${bubble}.querySelector('[role=status]').textContent`), /^web-shop›.*asks out of sightWhich pay button ships\?$/, "it says where and what, read out politely");
        const head = await page.eval<number>("document.querySelector('#result .dhead').getBoundingClientRect().bottom");
        assert.ok((await page.eval<number>(`${bubble}.getBoundingClientRect().top`)) >= head, "under the window's head");
        assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "nothing said elsewhere");
        await page.click("#arrival .arr-expand");
        await page.waitFor("document.querySelector('#arrival .arr-body textarea')");
        assert.match(await page.eval<string>("document.querySelector('#arrival .arr-body').textContent"), /Variant B tested best on phones\..*Which pay button ships\?/, "the whole question, after what was said before it");
        await page.eval("document.querySelector('#arrival textarea').focus()");
        await page.press("Escape");
        assert.deepEqual(await page.eval("[!!document.querySelector('#arrival .arr-body'), document.getElementById('result').open]"), [false, true], "Escape folds the bubble, not the window under it");
        await page.click("#arrival .arr-expand");
        await page.waitFor("document.querySelector('#arrival .arr-body textarea')");
        await page.click("#arrival .opts button", "B");
        await page.waitFor("document.querySelector('#arrival .resolved-line')?.textContent.includes('Answered')");
        assert.deepEqual(store.takeInbox("arrive-out").map((e) => e.answer), ["B"], "delivered as picked, to the session that asked");
        await page.waitFor(`!${bubble}.matches(':popover-open')`);
        assert.deepEqual(await page.eval(`[document.getElementById('result').open, document.querySelectorAll('.said-note, .status-line[data-key^=said]').length]`), [true, 0], "the window stays; nothing said elsewhere");
        await page.press("Escape");
      } finally {
        done();
      }
    });

    it("Go opens it in its card in Waiting on you, with the window over the board closed; one bubble counts the others", async () => {
      const page = await open();
      await openResultOf(page, "Three pay button variants");
      const first = store.ask({ sessionId: "demo-pagos", kind: "question", text: "First while a window is open?" });
      await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('First while a window is open?')`);
      const second = store.ask({ sessionId: "demo-iva", kind: "question", text: "Second while a window is open?" });
      try {
        await page.waitFor(`${bubble}.textContent.includes('Second while a window is open?')`);
        assert.match(await page.eval<string>(`${bubble}.querySelector('.arr-more').textContent`), /^\+1 more$/);
        assert.equal(await page.eval<number>("document.querySelectorAll('#arrival').length"), 1, "one bubble, never a wall");
        await page.click("#arrival .arr-go");
        await page.waitFor(`!${bubble}.matches(':popover-open') && document.querySelector('.pv-col[data-column=Waiting] .next:not([data-leaving])')?.textContent.includes('Second while a window is open?')`);
        assert.equal(await page.eval<boolean>("document.getElementById('result').open"), false, "the window over the board closed");
      } finally {
        store.dismiss(first.id);
        store.dismiss(second.id);
      }
    });

    it("goes back into Waiting on you by itself, never while expanded or under the pointer; Escape folds it, then hides it", async () => {
      const page = await openWith(heldRetreat);
      await openResultOf(page, "Three pay button variants");
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 400 });
      const first = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Left alone, where does it go?" });
      try {
        await page.waitFor(bubbleUp);
        await page.eval("window.bumped = 0; const a = Element.prototype.animate; Element.prototype.animate = function (f, o) { if (this.matches('.pv-waiting > .pv-ch') && o?.id === 'bump') bumped++; return a.call(this, f, o); }");
        assert.equal(await page.eval<number>("retreatNow()"), 1, "left alone, it was due to go");
        await page.waitFor(`!${bubble}.matches(':popover-open')`, 3000);
        assert.equal(await page.eval<number>("bumped"), 1, "the head of Waiting on you it went into says so");
        assert.ok(store.openQuestions("demo-pagos").some((q) => q.id === first.id), "the question still waits on the board");

        const second = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Expanded, does it stay?" });
        try {
          await page.waitFor(`${bubbleUp} && !${bubble}.getAnimations().length`);
          assert.equal(await page.eval<string>(`getComputedStyle(${bubble}).opacity`), "1", "back after a retreat, it shows whole");
          await page.click("#arrival .arr-expand");
          await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 400 });
          await page.eval("document.activeElement.blur()");
          // Once the page has rescheduled its retreat, a frame after the focus left it.
          assert.equal(await page.eval<number>("new Promise((r) => requestAnimationFrame(() => r(retreatNow())))"), 0, "expanded, no retreat is even due");
          assert.equal(await page.eval<boolean>(bubbleUp), true, "expanded, it stays");
          await page.eval("document.querySelector('#arrival textarea').focus()");
          await page.press("Escape");
          assert.equal(await page.eval<boolean>("!document.querySelector('#arrival .arr-body') && document.activeElement.matches('#arrival .arr-expand')"), true, "Escape folds it");
          await page.press("Escape");
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
          assert.equal(await page.eval<boolean>("document.getElementById('result').open"), true, "and then hides it, nothing else");
        } finally {
          store.dismiss(second.id);
        }
      } finally {
        store.dismiss(first.id);
      }
    });

    it("leaves when its question is answered elsewhere", async () => {
      const page = await open();
      await openResultOf(page, "Three pay button variants");
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Answered in the terminal instead?" });
      await page.waitFor(bubbleUp);
      store.dismiss(asked.id);
      await page.waitFor(`!${bubble}.matches(':popover-open')`);
    });

    it("on a phone, sits at the screen's foot, inside it, while its project is filtered out", async () => {
      const page = await open(390, 844);
      await page.click("#projects button", "invoices-api");
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Seen with its project filtered out?" });
      try {
        await page.waitFor(`${bubbleUp} && !${bubble}.getAnimations().length`); // come to rest
        const [left, right, bottom] = await page.eval<[number, number, number]>(`(() => { const r = ${bubble}.getBoundingClientRect(); return [r.left, r.right, r.bottom]; })()`);
        assert.ok(left >= 8 && right <= 382 && bottom <= 844 && bottom >= 820, `inside the screen, at its foot: ${left} ${right} ${bottom}`);
        await page.click("#projects button", "All");
        // Shown again, its project may be folded to a line, which does not draw the question: unfolded and scrolled to, it is in sight.
        await setFolded(page, "web-shop", false);
        await page.eval("[...document.querySelectorAll('.pv-waiting .pv-need')].find((r) => r.textContent.includes('Seen with its project filtered out?')).scrollIntoView({ block: 'center' })");
        await page.waitFor(`!${bubble}.matches(':popover-open')`); // now in sight
      } finally {
        store.dismiss(asked.id);
        // The pages share one profile: the project chosen must not reach the next test.
        await page.eval("localStorage.removeItem('agent-desk:projects')");
      }
    });

    it("on a phone, in a project folded to a line or under the window, is out of sight: a bubble tells of it", () =>
      ownPhone(async (page, own) => {
        own.upsertSession({ id: "arrive-folded", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks while folded", state: "waiting" });
        const stop = own.listen("arrive-folded");
        try {
          await setFolded(page, "web-shop", true);
          const first = own.ask({ sessionId: "arrive-folded", kind: "question", text: "Asked into a folded project?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked into a folded project?')`);
          own.dismiss(first.id);
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
          await setFolded(page, "web-shop", false);
          // Below invoices-api, whose question is the oldest: a tap lands only on what is on screen.
          await page.eval("document.querySelector('.pv-waiting .pv-g[data-key=\"n-web-shop\"]').scrollIntoView({ block: 'start' })");
          await page.tap(".pv-waiting .pv-card[data-key='nc-demo-checkout'] .pv-t > span");
          await page.waitFor(arrived("session"));
          own.ask({ sessionId: "arrive-folded", kind: "question", text: "Asked under the window?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes("Asked under the window?")`);
        } finally {
          stop();
        }
      }),
    );

    for (const [where, width, height] of [["on a computer", 1400, 900], ["on a phone", 390, 844]] as const)
      it(`${where}, over the window, comes in under its head and tabs, within its edges`, () =>
        ownDesk(async (page, own) => {
          await page.resize(width, height);
          await page.eval("location.hash = '#s=demo-checkout'");
          await page.waitFor(arrived("session"));
          await toCard(page);
          own.ask({ sessionId: "demo-pagos", kind: "question", text: "Retry for a day or a week?" });
          await page.waitFor(`${bubble}.matches(':popover-open') && ${STILL}`);
          const [top, left, right, head, from, to] = await page.eval<[number, number, number, number, number, number]>(
            `(() => { const r = ${bubble}.getBoundingClientRect(), w = document.getElementById('session').getBoundingClientRect(), p = document.querySelector('#session .win-parts').getBoundingClientRect(); return [r.top, r.left, r.right, p.top, w.left, w.right]; })()`,
          );
          assert.ok(top >= head && left > from && right < to, JSON.stringify({ top, head, left, from, right, to }));
        }));

    it("on a phone, on the window's card tab, is out of sight: a bubble tells of it; on its conversation, it comes in there, though its session lets the card go as it asks", () =>
      withBoards({ "web-shop": "# web-shop\n\n## Doing\n- Receipt emails [lock] arrive-held\n" }, async () => {
        const done = listening("arrive-held", "holds the receipt card");
        try {
          const page = await openPhone();
          await page.eval(`[...document.querySelectorAll(".pv-doing .pv-fold")].find((b) => b.textContent.includes("Receipt emails")).scrollIntoView({ block: "center" })`);
          await page.tap(".pv-doing .pv-fold", "Receipt emails");
          await page.waitFor("document.querySelector('.pv-card[data-title=\"Receipt emails\"]')");
          await page.eval("document.querySelector('.pv-card[data-title=\"Receipt emails\"]').scrollIntoView({ block: 'center' })");
          await page.tap(".pv-card[data-title='Receipt emails'] .pv-t > span");
          await page.waitFor(arrived("session"));
          await toCard(page);
          const under = store.ask({ sessionId: "arrive-held", kind: "question", text: "Asked under its card?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked under its card?')`);
          await toConversation(page);
          await page.waitFor(`!${bubble}.matches(':popover-open') && document.querySelector('#session .panel-question')?.textContent.includes('Asked under its card?')`);
          store.dismiss(under.id);
          await page.waitFor("!document.querySelector('#session .panel-question')");
          // Read by the same fetch: the card let go, and the question, which the window still shows.
          fs.writeFileSync(path.join(process.env.AGENT_DESK_BOARDS ?? "", "web-shop", "board.md"), "# web-shop\n\n## Doing\n- Receipt emails\n");
          store.ask({ sessionId: "arrive-held", kind: "question", text: "Asked as the card goes?" });
          await page.waitFor("document.querySelector('#session .panel-question')?.textContent.includes('Asked as the card goes?')");
          assert.equal(await page.eval<boolean>(`${bubble}.matches(':popover-open')`), false);
        } finally {
          done();
        }
      }),
    );

    it("on a phone, scrolled to until its line lies under the bubble at the screen's foot, is still out of sight: the bubble goes once the line clears it", () =>
      withBoards({ "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD }, async () => {
        const done = listening("arrive-under", "asks under the bubble");
        try {
          const page = await openWith(heldRetreat, 390, 844);
          for (const name of ["web-shop", "invoices-api", "docs-site", "infra"]) await page.eval(`document.querySelector(".pv-g.folded[data-key='g-${name}'] .pv-fold")?.click()`);
          await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
          store.ask({ sessionId: "arrive-under", kind: "question", text: "Asked under the bubble?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked under the bubble?') && !${bubble}.getAnimations().length`);
          const line = "[...document.querySelectorAll('.pv-waiting .pv-need')].find((l) => l.textContent.includes('Asked under the bubble?'))";
          const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))";
          // Its line's top 8 px below the bubble's: on the screen, but under the bubble.
          await page.eval(`scrollBy({ top: ${line}.getBoundingClientRect().top - ${bubble}.getBoundingClientRect().top - 8, behavior: 'instant' })`);
          const [top, under, bottom] = await page.eval<[number, number, number]>(`[${line}.getBoundingClientRect().top, ${bubble}.getBoundingClientRect().top, innerHeight]`);
          assert.ok(top > under && top < bottom, `its line on the screen, under the bubble: ${top} between ${under} and ${bottom}`);
          await page.eval(frames);
          assert.equal(await page.eval<boolean>(bubbleUp), true, "the bubble stays: the line under it is not seen");
          // Clear of the bubble, the line is seen: the bubble goes.
          await page.eval(`scrollBy({ top: ${line}.getBoundingClientRect().bottom - ${bubble}.getBoundingClientRect().top + 8, behavior: 'instant' })`);
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
        } finally {
          done();
        }
      }),
    );

    it("on a phone, landing above the screen while the developer reads the columns below, is out of sight: a bubble tells of it", () =>
      withBoards({ "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD }, async () => {
        const done = listening("arrive-below", "asks above the screen");
        try {
          const page = await openPhone();
          // Every project unfolded: the columns under Waiting on you run longer than the screen.
          for (const name of ["web-shop", "invoices-api", "docs-site", "infra"]) await page.eval(`document.querySelector(".pv-g.folded[data-key='g-${name}'] .pv-fold")?.click()`);
          await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
          assert.ok(await page.eval<boolean>("document.querySelector('.pv-waiting .pv-g[data-key=\"n-web-shop\"]').getBoundingClientRect().bottom < 0"), "web-shop's cards in Waiting on you above the screen");
          store.ask({ sessionId: "arrive-below", kind: "question", text: "Asked above the screen?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked above the screen?')`);
          assert.ok(await page.eval<boolean>("[...document.querySelectorAll('.pv-waiting .pv-need')].some((l) => l.textContent.includes('Asked above the screen?'))"), "drawn in its session's card, above");
        } finally {
          done();
        }
      }),
    );

    it("on a touch screen, gives the bubble's × and the status line's × a finger's reach", async () => {
      const done = listening("arrive-reach", "asks for a finger");
      try {
        const page = await openPhone();
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
        await page.click(".pv-ses", "checkout redesign");
        await page.waitFor(arrived("session"));
        store.ask({ sessionId: "arrive-reach", kind: "question", text: "Reached by a finger?" });
        await page.waitFor(`${bubbleUp} && !${bubble}.getAnimations().length`);
        await page.eval(`import("/pieces.js").then((m) => m.report("Said for a finger to dismiss"))`);
        await page.waitFor("document.querySelector('#status .status-x')?.checkVisibility() || document.querySelector('.status-over .status-x')?.checkVisibility()");
        assert.deepEqual(
          await page.eval<string[]>("['.arr-x', '.status-x'].filter((x) => ![...document.querySelectorAll(x)].some((b) => b.checkVisibility()))"),
          [],
          "both crosses on the screen",
        );
        assert.deepEqual(await page.eval<string[]>(QUIET_OUT_OF_REACH), [], "a finger lands on each 21 px from its centre every way");
      } finally {
        done();
      }
    });

    it("on a phone with iOS's keyboard up, reads in sight by what the screen shows, the visual viewport offset in the page", () =>
      withBoards({ "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD }, async () => {
        const done = listening("arrive-keyboard", "asks over the keyboard");
        // As iOS with its keyboard up: the layout keeps its height, the screen shows [shownTop, shownTop + 400] of it, and innerHeight follows.
        const keyboard = `(() => {
          const vv = new EventTarget();
          window.shownTop = 0;
          Object.defineProperties(vv, { height: { value: 400 }, width: { get: () => document.documentElement.clientWidth }, offsetTop: { get: () => shownTop }, scale: { value: 1 } });
          Object.defineProperty(window, "visualViewport", { value: vv });
          Object.defineProperty(window, "innerHeight", { get: () => vv.height, configurable: true });
        })()`;
        try {
          const page = await openWith(`${keyboard};${heldRetreat}`, 390, 844);
          for (const name of ["web-shop", "invoices-api", "docs-site", "infra"]) await page.eval(`document.querySelector(".pv-g.folded[data-key='g-${name}'] .pv-fold")?.click()`);
          await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }); shownTop = 300");
          store.ask({ sessionId: "arrive-keyboard", kind: "question", text: "Asked over the keyboard?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked over the keyboard?')`);
          const line = "[...document.querySelectorAll('.pv-waiting .pv-need')].find((l) => l.textContent.includes('Asked over the keyboard?'))";
          const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))";
          await page.waitFor(STILL); // the cards unfolded and the one that came still grow, and move the line
          // In the page's top 300 px, above what the screen shows: not seen, though inside [0, innerHeight].
          await page.eval(`scrollBy({ top: ${line}.getBoundingClientRect().top - 100, behavior: 'instant' })`);
          assert.equal(await page.eval<number>(`Math.round(${line}.getBoundingClientRect().top)`), 100, "the line 100 px down the page");
          await page.eval(frames);
          assert.equal(await page.eval<boolean>(bubbleUp), true, "the bubble stays: the line is above the screen");
          // At 450, past innerHeight but inside what the screen shows: seen, the bubble goes.
          await page.eval(`scrollBy({ top: ${line}.getBoundingClientRect().top - 450, behavior: 'instant' })`);
          assert.equal(await page.eval<number>(`Math.round(${line}.getBoundingClientRect().top)`), 450, "the line 450 px down the page");
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
          // With the keyboard up (as iOS's leaves the page) the bubble comes from the top of what the screen shows, though
          // past innerHeight's middle: it hides the lines above its foot, so a line just under it is seen.
          await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
          await page.eval("document.documentElement.toggleAttribute('data-keyboard', true); document.documentElement.style.setProperty('--viewport-top', '300px')");
          await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
          store.ask({ sessionId: "arrive-keyboard", kind: "question", text: "Asked under the bubble?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked under the bubble?') && !${bubble}.getAnimations().length`);
          assert.equal(await page.eval<number>(`Math.round(${bubble}.getBoundingClientRect().top)`), 312, "the bubble at the top of what the screen shows");
          const under = "[...document.querySelectorAll('.pv-waiting .pv-need')].find((l) => l.textContent.includes('Asked under the bubble?'))";
          await page.eval(`scrollBy({ top: ${under}.getBoundingClientRect().top - ${bubble}.getBoundingClientRect().bottom - 40, behavior: 'instant' })`);
          assert.equal(
            await page.eval<number>(`Math.round(${under}.getBoundingClientRect().top - ${bubble}.getBoundingClientRect().bottom)`),
            40,
            "the line 40 px under the bubble",
          );
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
        } finally {
          done();
        }
      }),
    );

    it("in a browser with no visual viewport, reads in sight by the window", () =>
      withBoards({ "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD }, async () => {
        const done = listening("arrive-no-viewport", "asks with no visual viewport");
        try {
          const page = await openWith(`delete window.visualViewport;${heldRetreat}`, 390, 844);
          assert.equal(await page.eval<string>("typeof visualViewport"), "undefined", "no visual viewport");
          for (const name of ["web-shop", "invoices-api", "docs-site", "infra"]) await page.eval(`document.querySelector(".pv-g.folded[data-key='g-${name}'] .pv-fold")?.click()`);
          await page.eval("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
          store.ask({ sessionId: "arrive-no-viewport", kind: "question", text: "Asked with no visual viewport?" });
          await page.waitFor(`${bubbleUp} && ${bubble}.textContent.includes('Asked with no visual viewport?') && !${bubble}.getAnimations().length`);
          const line = "[...document.querySelectorAll('.pv-waiting .pv-need')].find((l) => l.textContent.includes('Asked with no visual viewport?'))";
          await page.eval(`scrollBy({ top: ${line}.getBoundingClientRect().top - 200, behavior: 'instant' })`);
          await page.waitFor(`!${bubble}.matches(':popover-open')`);
        } finally {
          done();
        }
      }),
    );
  });

  it("a message that cannot be sent stays in the conversation with why and Retry, kept on the device, and Retry sends it once", async () => {
    store.upsertSession({ id: "unsent", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a message that fails", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "a message that fails");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.click("#session .chat-footer textarea");
    await page.type("deploy after lunch");
    await page.eval(`(() => {
      const real = window.fetch;
      window.fetch = (url, init) => init?.method === "POST" && String(url).endsWith("/message") ? (window.fetch = real, Promise.resolve(new Response(JSON.stringify({ error: "the desk is busy" }), { status: 503 }))) : real(url, init);
    })()`);
    await page.click("#session .chat-footer .send");
    const failed = "document.querySelector('#session .msg.out.failed')";
    await page.waitFor(failed);
    assert.deepEqual(
      await page.eval(`[${failed}.querySelector('.md').textContent, ${failed}.querySelector('.unsent-why').textContent, document.querySelector('#session .chat-footer textarea').value, document.querySelectorAll('.said-note, .status-line[data-key^=said]').length]`),
      ["deploy after lunch", "Not sent: the desk is busy", "", 0],
      "the message stays where it was sent, saying why, nowhere else; the box is free",
    );
    assert.equal(store.takeInbox("unsent").length, 0);
    // Never lost: a reload shows it again, not sent.
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.click(".pv-ses", "a message that fails");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(failed);
    await page.click("#session .msg.out.failed button", "Retry");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('deploy after lunch') && m.querySelector('.delivered')) && !document.querySelector('#session .msg.out.failed')");
    assert.deepEqual(store.takeInbox("unsent").map((e) => e.answer), ["deploy after lunch"], "sent once, as written");
    await page.waitFor(NO_DRAFT_KEPT);
    await page.press("Escape");
  });

  it("on a phone, a result's pictures read one under the other, each with its caption, and a tap opens it in the viewer", async () => {
    const page = await open(390, 844);
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await openResultOf(page, "Three pay button variants");
    const figures = await page.eval<{ top: number; bottom: number; width: number; caption: string }[]>(
      "[...document.querySelectorAll('#result .vimgs figure')].map((f) => { const r = f.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, caption: f.querySelector('figcaption').textContent }; })",
    );
    const column = await page.eval<number>("document.querySelector('#result .vimgs').clientWidth");
    assert.deepEqual(figures.map((f) => f.caption), ["A", "B", "C"]);
    figures.forEach((f, i) => {
      assert.ok(Math.abs(f.width - column) < 1, `picture ${f.caption} takes the width: ${f.width} of ${column}`);
      if (i) assert.ok(f.top >= figures[i - 1]!.bottom, `picture ${f.caption} sits under the one before`);
    });
    await page.eval("document.querySelectorAll('#result .vimgs img')[1].click()");
    await page.waitFor(arrived("zoom"));
    assert.match(await page.eval<string>("document.querySelector('#zoom .zcount')?.textContent ?? ''"), /^2/, "the viewer opens on the picture tapped");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('zoom').open");
    await page.press("Escape");
    await openResultOf(page, "Checkout: before and after");
    assert.equal(await page.eval<boolean>("!!document.querySelector('#result .compare')"), true, "a before and after keeps its slider");
    await page.press("Escape");
  });

  describe("forgetting a session", () => {
    it("offers Forget only on a session that is not running, acts on the second click, and takes it off the desk", async () => {
      const at = new Date(Date.now() - 30 * 60000).toISOString();
      store.upsertSession({ id: "to-forget", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "ended and forgotten", state: "ended", endedAt: at, endedAsking: true, lastMessage: { text: "Shall I go on?", at } });
      const result = store.addResult({ sessionId: "to-forget", title: "Left behind by the ended session", url: "http://localhost:5173/left" });
      const page = await open();
      const forget = "document.querySelector('#session [data-key=forget]')";
      await page.click(".pv-ses", "payment webhooks");
      await page.waitFor(arrived("session"));
      assert.equal(await page.eval<boolean>(`!!${forget}`), false, "a running session does not offer it");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('session').open");
      const chip = sessionChipOf("ended and forgotten");
      await page.click(".pv-ses", "ended and forgotten");
      await page.waitFor(`${arrived("session")} && ${forget}`);
      await page.click("#session [data-key=forget]");
      assert.equal(await page.eval<string>(`${forget}.getAttribute('aria-label')`), "Forget it?");
      assert.equal(store.getSession("to-forget")?.endedAsking, true, "one click does nothing yet");
      // Its 3 s countdown runs as a transform, which page.click waits out: the second click comes at once, as a person's does.
      await page.eval(`${forget}.click()`);
      // Its panel closing and its chip leaving the board is what says it was forgotten: nothing else is said.
      await page.waitFor(`!document.getElementById('session').open && !${chip}`);
      assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0);
      assert.ok(store.listResults().find((r) => r.id === result.id)?.seenAt, "its result was marked seen");
      assert.equal(await page.eval<boolean>("[...document.querySelectorAll('.pv-r')].some((t) => t.textContent.includes('Left behind'))"), false);
    });

    it("keeps a session whose process is gone on the desk while it asks, and forgets it from its panel", async () => {
      store.upsertSession({ id: "gone-asking", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "gone while asking", state: "waiting", process: { pid: 2 ** 31 - 3, ancestors: [] } });
      const q = store.ask({ sessionId: "gone-asking", kind: "question", text: "Asked before its process went away?" });
      const page = await open();
      await page.click(".pv-ses", "gone while asking");
      await page.waitFor(arrived("session"));
      assert.match(await page.eval<string>("document.querySelector('#session .dhead .meta').textContent"), /its process is gone/);
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('#session .win-card .wt-actions button')].map((b) => b.getAttribute('aria-label'))"), ["Forget"], "nothing to end: its process is gone");
      await page.click("#session [data-key=forget]");
      await page.eval("document.querySelector('#session [data-key=forget]').click()");
      await page.waitFor("!document.getElementById('session').open");
      await page.waitFor("![...document.querySelectorAll('.pv-ses, .pv-card')].some((c) => c.textContent.includes('gone while asking') || c.textContent.includes('Asked before its process'))");
      assert.equal(store.getQuestion(q.id)?.status, "dismissed");
      assert.equal(store.getSession("gone-asking")?.state, "ended");
    });
  });

  it("asks before leaving only while an image or an answer is on its way", async () => {
    store.upsertSession({ id: "leaving", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "leaving mid-upload", takesMessagesWhileWorking: true });
    const page = await browser.newPage(1400, 900);
    pages.push(page);
    // The image never reaches the store: it stays on its way.
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "const real = window.fetch; window.fetch = (url, init) => (String(url).includes('/api/images') ? new Promise(() => {}) : real(url, init));" });
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    const asks = "(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; })()";
    assert.equal(await page.eval<boolean>(asks), false, "nothing on its way: leaving is free");
    await page.click(".pv-ses", "leaving mid-upload");
    // Pasted once the conversation is in, with no redraw of its own to come after the paste.
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    await page.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(8)], "shot.png", { type: "image/png" }));
      document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("document.querySelector('#session .attached')?.textContent.includes('Attaching')");
    assert.equal(await page.eval<boolean>(asks), true, "an image on its way: the browser asks first");
    // Its place held by a thumbnail a light sweeps, the words shining with three pulsing dots; none of it moves for reduced motion.
    const moving = "(() => { const a = document.querySelector('#session .attached'); const thumb = a.querySelector('.thumb.loading'); return [a.querySelectorAll('.thumb.loading').length, thumb.getAnimations({ subtree: true }).length > 0 || getComputedStyle(thumb, '::after').animationName === 'sweep', getComputedStyle(a.querySelector('.attaching-text')).animationName, [...a.querySelectorAll('.attaching-dots i')].map((i) => getComputedStyle(i).animationName)]; })()";
    assert.deepEqual(await page.eval(moving), [1, true, "shine", ["dot", "dot", "dot"]]);
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    assert.deepEqual(await page.eval(moving), [1, false, "none", ["none", "none", "none"]]);
  });

  describe("a window's first focus", () => {
    const focus = (page: Page) => page.eval<{ active: string; ring: boolean }>("({ active: document.activeElement?.tagName + ' ' + (document.activeElement?.textContent ?? ''), ring: document.activeElement?.matches(':focus-visible') ?? false })");

    it("is its title: no ring after a click or a tap, one for the keyboard", async () => {
      const titles = ["Focus by click", "Focus by key", "Focus by tap"];
      for (const title of titles) store.addResult({ sessionId: "demo-iva", title, url: "http://localhost:5173/focus" });
      const page = await open();
      await page.click(".pv-r", "Focus by click");
      await page.waitFor(arrived("result"));
      assert.deepEqual(await focus(page), { active: "H3 Focus by click", ring: false }, "not Open live, and no ring");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('result').open");
      await page.eval("[...document.querySelectorAll('.pv-r')].find((t) => t.textContent.includes('Focus by key')).focus()");
      // A button acts on the Enter that types (its "char"), not on the bare key press.
      for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
      await page.waitFor(arrived("result"));
      assert.deepEqual(await focus(page), { active: "H3 Focus by key", ring: true }, "the keyboard sees where it is");
      await page.press("Escape");
      const phone = await openPhone();
      await phone.eval("[...document.querySelectorAll('.pv-r')].find((t) => t.textContent.includes('Focus by tap')).scrollIntoView({ block: 'center' })");
      await phone.tap(".pv-r", "Focus by tap");
      await phone.waitFor(arrived("result"));
      assert.deepEqual(await focus(phone), { active: "H3 Focus by tap", ring: false });
      assert.equal(await phone.eval<boolean>("!!document.querySelector('#result :focus-visible')"), false);
      await phone.press("Escape");
    });
  });

  it("knows every window of the page by one list", async () => {
    const page = await open();
    assert.deepEqual(await page.eval<string[]>("import('/dom.js').then((m) => [...m.WINDOWS])"), await page.eval<string[]>("[...document.querySelectorAll('dialog')].map((d) => d.id)"));
  });

  describe("a question's card", () => {
    /** Whether the line of `el` with `text`, its last, ends where `el` ends: it is in sight, right above the question. */
    const BESIDE = `(el, text) => {
      const last = document.createRange();
      last.selectNodeContents(el);
      const lines = [...last.getClientRects()].sort((a, b) => a.bottom - b.bottom);
      return el.textContent.trimEnd().includes(text) && Math.abs(lines.at(-1).bottom - el.getBoundingClientRect().bottom) < 8;
    }`;

    it("reads what was said before the question first, then the question, the options and the box, wherever it shows", async () => {
      store.upsertSession({ id: "reading", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "read then choose", state: "waiting" });
      const context = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of what the session said.`).join("\n\n");
      const q = store.ask({ sessionId: "reading", kind: "question", text: "Which way after reading?", context, options: ["This way", "That way"] });
      const huge = store.ask({ sessionId: "reading", kind: "question", text: "Which way after a huge message?", context: Array.from({ length: 90 }, (_, i) => `Huge line ${i + 1}.`).join("\n\n"), options: ["Up", "Down"] });
      // As many lines in its source, which the page joins into one paragraph: all of it fits.
      const joined = store.ask({ sessionId: "reading", kind: "question", text: "Which way after a wrapped message?", context: Array.from({ length: 90 }, (_, i) => `Word ${i + 1}`).join("\n"), options: ["Left", "Right"] });
      const unfold = "[...document.querySelectorAll('.next .qbefore button')].filter((b) => b.getClientRects().length).map((b) => b.textContent)";
      try {
        const page = await open();
        await pickQuestion(page, "read then choose", "Which way after reading?");
        const order = (scope: string) =>
          page.eval<string[]>(`[...document.querySelectorAll('${scope} :is(.qtext, .qctx, .opts, textarea)')].map((el) => el.matches('.qtext') ? 'title' : el.matches('.qctx') ? 'context' : el.matches('.opts') ? 'options' : 'box')`);
        assert.deepEqual(await order(".next"), ["context", "title", "options", "box"]);
        assert.deepEqual(await page.eval<string[]>(unfold), ["Earlier in this session"], "30 lines read whole");
        assert.ok(await page.eval<boolean>("(() => { const c = document.querySelector('.next .qctx'); return c.scrollHeight <= c.clientHeight + 1 && c.textContent.includes('Line 30 of'); })()"));
        // In its session's panel, the same order.
        await page.click(".pv-ses", "read then choose");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        assert.deepEqual(await order("#session .panel-question"), ["context", "title", "options", "box"]);
        assert.ok(await page.eval<boolean>(`(${BESIDE})(document.querySelector('#session .panel-question .qctx'), 'Line 30 of')`), "scrolled in its own box, it opens at the part beside the question");
        assert.ok(await page.eval<boolean>("(() => { const c = document.querySelector('#session .panel-question .qctx'); return c.firstElementChild.getBoundingClientRect().top < c.getBoundingClientRect().top - 100; })()"), "its first lines a scroll away");
        await page.press("Escape");
        await page.waitFor("!document.getElementById('session').open");
        // Only a huge message folds, at its start: the part beside the question stays in sight.
        // The session's one question left, its panel offers it first.
        store.dismiss(q.id);
        await pickQuestion(page, "read then choose", "Which way after a wrapped message?");
        assert.deepEqual(await page.eval<[string[], string]>(`[${unfold}, getComputedStyle(document.querySelector('.next .qctx')).maskImage]`), [["Earlier in this session"], "none"], "nothing cut: no fade, nothing to unfold");
        await pickQuestion(page, "read then choose", "Which way after a huge message?");
        assert.deepEqual(await page.eval<string[]>(unfold), ["Earlier in this session", "Show the whole message"]);
        assert.match(await page.eval<string>("getComputedStyle(document.querySelector('.next .qctx')).maskImage"), /^linear-gradient/, "it fades where it is cut");
        assert.ok(await page.eval<boolean>(`(${BESIDE})(document.querySelector('.next .qctx'), 'Huge line 90.')`));
        assert.ok(await page.eval<boolean>("(() => { const c = document.querySelector('.next .qctx'); return c.firstElementChild.getBoundingClientRect().top < c.getBoundingClientRect().top - 100; })()"), "its first lines are the ones folded away");
        await page.click(".next .linkish", "Show the whole message");
        await page.waitFor("!document.querySelector('.next .qctx').classList.contains('folded')");
        assert.ok(await page.eval<boolean>("(() => { const c = document.querySelector('.next .qctx'); return c.firstElementChild.getBoundingClientRect().top >= c.getBoundingClientRect().top - 1 && c.textContent.startsWith('Huge line 1.'); })()"), "shown whole from its first line");
        assert.deepEqual(await page.eval<[string[], string]>(`[${unfold}, getComputedStyle(document.querySelector('.next .qctx')).maskImage]`), [["Earlier in this session", "Show less"], "none"]);
      } finally {
        store.dismiss(q.id);
        store.dismiss(huge.id);
        store.dismiss(joined.id);
      }
    });

    it("folds at its end what a huge message says after the question, so the options stay near it", async () => {
      store.upsertSession({ id: "said-after", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "said after", state: "waiting" });
      const said = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name} ${i + 1}.`).join("\n\n");
      const q = store.ask({ sessionId: "said-after", kind: "question", text: "Which way before a huge message?", options: ["Back", "Forth"] });
      store.addAfter(q.id, said("After", 120));
      const both = store.ask({ sessionId: "said-after", kind: "question", text: "Which way between two?", context: said("Before", 90), after: said("After", 90), options: ["One", "Two"] });
      const short = store.ask({ sessionId: "said-after", kind: "question", text: "Which way before a short one?", after: said("After", 3), options: ["Big", "Small"] });
      /** What the card shows: how far its options are from its question, the folds' buttons in sight, and whether what comes after fades at its end and starts at its first line. */
      const card = (page: Page) =>
        page.eval<{ options: number; buttons: string[]; cut: string | null; mask: string; first: boolean }>(`(() => {
          const [title, after, opts] = ['.qtext', '.qafter', '.opts'].map((s) => document.querySelector('.next ' + s));
          const box = after.getBoundingClientRect();
          return {
            options: Math.round(opts.getBoundingClientRect().top - title.getBoundingClientRect().bottom),
            buttons: [...document.querySelectorAll('.next button')].filter((b) => b.getClientRects().length && /^Show/.test(b.textContent)).map((b) => b.textContent),
            cut: after.dataset.cut ?? null,
            mask: getComputedStyle(after).maskImage.split('(')[0],
            first: after.querySelector('p').textContent === 'After 1.' && Math.abs(after.querySelector('p').getBoundingClientRect().top - box.top) < 8,
          };
        })()`);
      try {
        const page = await open();
        await pickQuestion(page, "said after", "Which way before a huge message?");
        const { options, ...folded } = await card(page);
        assert.deepEqual(folded, { buttons: ["Show the whole message"], cut: "end", mask: "linear-gradient", first: true });
        assert.ok(options < 1500, `the options are ${options}px under the question`);
        await page.click(".next .linkish", "Show the whole message");
        await page.waitFor("!document.querySelector('.next .qafter').classList.contains('folded')");
        const { options: whole, ...unfolded } = await card(page);
        assert.deepEqual(unfolded, { buttons: ["Show less"], cut: null, mask: "none", first: true });
        assert.ok(whole > 2 * options, `whole, it takes ${whole}px`);
        // Each side folds on its own.
        await pickQuestion(page, "said after", "Which way between two?");
        assert.deepEqual((await card(page)).buttons, ["Show the whole message", "Show the whole message"]);
        await page.click(".next .qbefore .linkish", "Show the whole message");
        await page.waitFor("!document.querySelector('.next .qctx').classList.contains('folded')");
        assert.deepEqual([(await card(page)).buttons, (await card(page)).cut], [["Show less", "Show the whole message"], "end"]);
        await pickQuestion(page, "said after", "Which way before a short one?");
        const { options: _near, ...fits } = await card(page);
        assert.deepEqual(fits, { buttons: [], cut: null, mask: "none", first: true }, "nothing cut: no fade, nothing to unfold");
      } finally {
        for (const x of [q, both, short]) store.dismiss(x.id);
      }
    });

    it("in its session's panel, leaves out what the conversation right above already shows", async () => {
      store.upsertSession({ id: "said-above", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "said above", state: "waiting" });
      const message = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of the measurements.`).join("\n\n");
      store.addMessage({ sessionId: "said-above", from: "session", text: `${message}\n\n**Your turn. Which one do I do?** You choose:\n- Both (recommended)\n- Only the first` });
      const q = store.ask({ sessionId: "said-above", kind: "waiting", text: "Which one do I do?", context: `${message}\n\nYour turn.`, after: "You choose:", options: ["Both (recommended)", "Only the first"] });
      try {
        const page = await open();
        await page.click(".pv-ses", "said above");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .panel-question') && [...document.querySelectorAll('#session .chat .msg')].some((el) => el.textContent.includes('Paragraph 12 of the measurements.'))`);
        const order = await page.eval<string[]>(`[...document.querySelectorAll('#session .panel-question :is(.qtext, .pq-text, .qctx, .qafter, .opts, textarea)')].map((el) => el.matches('.qtext, .pq-text') ? 'title' : el.matches('.qctx, .qafter') ? el.className : el.matches('.opts') ? 'options' : 'box')`);
        assert.deepEqual([...new Set(order)], ["title", "options", "box"], "the message is not repeated in the box");
        assert.ok(await page.eval<boolean>("(() => { const f = document.querySelector('#session .chat-footer'); return f.getBoundingClientRect().height <= innerHeight / 2 + 1; })()"), "the box takes at most half the window");
      } finally {
        store.dismiss(q.id);
      }
    });

    it("sends a single choice with one click, as Send does, and the next card takes the keys", async () => {
      store.upsertSession({ id: "one-click", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "one click answers", state: "waiting" });
      store.ask({ sessionId: "one-click", kind: "question", text: "Answered with one click?", options: ["Yes, at once", "No"] });
      const stops = [...new Set(store.openQuestions().map((x) => x.sessionId))].map((id) => store.listen(id));
      try {
        const page = await open();
        await pickQuestion(page, "one click answers", "Answered with one click?");
        await page.waitFor(`document.querySelector('.next .opts button:not([disabled])') && ${STILL}`);
        assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.next .opts button')].map((b) => b.getAttribute('aria-label'))"), ["Answer: Yes, at once", "Answer: No"]);
        await page.click(".next .opts button", "Yes, at once");
        await page.waitFor("document.querySelector('.next.resolved')?.textContent.includes('Yes, at once')");
        assert.deepEqual(store.takeInbox("one-click").map((e) => e.answer), ["Yes, at once"], "sent once, verbatim");
        await page.waitFor("!document.querySelector('.next.resolved') && document.activeElement?.matches('.next:not([data-leaving]) textarea')", 5000);
      } finally {
        for (const stop of stops) stop();
      }
    });

    it("picks an option with a digit without sending it, and Enter sends it", async () => {
      store.upsertSession({ id: "digits", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "digits pick", state: "waiting" });
      const q = store.ask({ sessionId: "digits", kind: "question", text: "Picked with a digit?", options: ["First", "Second"] });
      const stop = store.listen("digits");
      try {
        const page = await open();
        await pickQuestion(page, "digits pick", "Picked with a digit?");
        await page.waitFor(`document.querySelector('.next textarea:not([readonly])') && ${STILL}`);
        await page.eval("document.activeElement.blur()");
        for (const type of ["rawKeyDown", "char", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "2", code: "Digit2", text: type === "char" ? "2" : undefined, windowsVirtualKeyCode: 50 });
        await page.waitFor("document.querySelector('.next textarea').value === 'Second' && document.activeElement === document.querySelector('.next textarea')");
        assert.equal(await page.eval<string>("[...document.querySelectorAll('.next .opts button')].find((b) => b.textContent.includes('Second')).getAttribute('aria-pressed')"), "true");
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(store.getQuestion(q.id)?.status, "open", "a digit alone never sends");
        await page.press("Enter");
        await page.waitFor("document.querySelector('.next.resolved')?.textContent.includes('Second')");
        assert.deepEqual(store.takeInbox("digits").map((e) => e.answer), ["Second"]);
      } finally {
        stop();
      }
    });

    it("on a phone, a tapped option sends at once without raising the keyboard", async () => {
      store.upsertSession({ id: "tap-sends", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a tap answers", state: "waiting" });
      store.ask({ sessionId: "tap-sends", kind: "question", text: "Answered with a tap?", options: ["Tapped", "Not tapped"] });
      const stops = [...new Set(store.openQuestions().map((x) => x.sessionId))].map((id) => store.listen(id));
      try {
        const page = await openPhone();
        await pickQuestion(page, "a tap answers", "Answered with a tap?");
        await page.waitFor(`document.querySelector('.next .opts button:not([disabled])') && ${STILL}`);
        // The panel gives the focus back to the chip that opened it: the tap starts with no focus, as the board's own would.
        await page.eval("document.activeElement.blur(); document.querySelector('.next').scrollIntoView()");
        await page.tap(".next .opts button", "Tapped");
        await page.waitFor("document.querySelector('.next.resolved')?.textContent.includes('Tapped')");
        assert.deepEqual(store.takeInbox("tap-sends").map((e) => e.answer), ["Tapped"]);
        await new Promise((r) => setTimeout(r, 1500));
        assert.equal(await page.eval<string>("document.activeElement?.tagName"), "BODY", "no box took the focus: no keyboard");
      } finally {
        for (const stop of stops) stop();
      }
    });
  });

});
