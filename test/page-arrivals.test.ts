// The page in a real headless Chrome, over the demo store: a question arriving, forgetting and the question's card.
import * as http from "node:http";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { arrived, base, browser, DRAWN, elsewhere, NO_DRAFT_KEPT, QUIET_OUT_OF_REACH, open, openPhone, openResultOf, pages, pickQuestion, sessionChipOf, setupPage, SKIP, STILL, store, toConversation } from "./page-harness.ts";
import { type Page } from "./browser.ts";

describe("page: a question arriving, forgetting and the question's card", SKIP, () => {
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
    /** What shows over the page: the open windows and popovers, by id. */
    const over = "[...document.querySelectorAll('dialog[open], :popover-open')].map((e) => e.id)";
    const counted = "Number(/^\\((\\d+)\\) /.exec(document.title)?.[1] ?? 0)";

    it("in the asking session's open panel, comes into its conversation: nothing over it, nothing said elsewhere, the focus left where it was", async () => {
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
          await page.eval(`[${over}, document.querySelectorAll('.said-note, .status-line[data-key^=said]').length, document.activeElement === document.querySelector('#session .dhead .dclose')]`),
          [["session"], 0, true],
        );
        await page.press("Escape");
      } finally {
        done();
      }
    });

    it("in sight on the board, arrives in its session's card only", async () => {
      // A screen tall enough for the card the session's question raises into Waiting on you.
      const page = await open(1400, 1400);
      const line = "[...document.querySelectorAll('.pv-col[data-column=Waiting] .pv-need')].find((r) => r.textContent.includes('Arriving in plain sight?'))";
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Arriving in plain sight?" });
      try {
        await page.waitFor(`${line} !== undefined`);
        const [top, bottom] = await page.eval<[number, number]>(`[${line}.getBoundingClientRect().top, ${line}.closest('.page').getBoundingClientRect().bottom]`);
        assert.ok(top < bottom, `its line on the screen: ${top} above ${bottom}`);
        await new Promise((r) => setTimeout(r, 400));
        assert.deepEqual(await page.eval(`[${over}, document.querySelectorAll('.said-note, .status-line[data-key^=said]').length]`), [[], 0]);
      } finally {
        store.dismiss(asked.id);
      }
    });

    // The app badge, which headless Chrome leaves out, recorded as the page sets it; and every motion started outside the board.
    const spies =
      "window.badges = []; Object.defineProperty(navigator, 'setAppBadge', { value: (n) => (badges.push(n), Promise.resolve()), configurable: true });" +
      "Object.defineProperty(navigator, 'clearAppBadge', { value: () => (badges.push(0), Promise.resolve()), configurable: true });" +
      "window.moved = []; const animate = Element.prototype.animate; Element.prototype.animate = function (f, o) { if (!this.closest('#view')) moved.push(this.id || this.className); return animate.call(this, f, o); };";
    for (const [where, width, height] of [["on a computer", 1400, 900], ["on a phone", 390, 844]] as const)
      it(`${where}, from a session out of sight, shows nothing over the window, moves no focus, and waits in Waiting on you and the counts`, async () => {
        const page = await browser.newPage(width, height);
        pages.push(page);
        await page.send("Page.addScriptToEvaluateOnNewDocument", { source: spies });
        await page.goto(base + "/");
        await page.waitFor(DRAWN);
        await page.eval("location.hash = '#s=demo-checkout'");
        await page.waitFor(`${arrived("session")} && ${STILL}`);
        await page.eval("document.querySelector('#session .dhead .dclose').focus()");
        const [title, badge] = await page.eval<[number, number]>(`[${counted}, badges.at(-1)]`);
        await page.eval("moved.length = 0");
        const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Asked out of sight?", options: ["Yes", "No"] });
        try {
          await page.waitFor(`${counted} === ${title + 1} && [...document.querySelectorAll('.pv-waiting .pv-need')].some((l) => l.textContent.includes('Asked out of sight?'))`);
          // Long enough for anything drawn after the page (a bubble was) to have come.
          await new Promise((r) => setTimeout(r, 400));
          assert.deepEqual(
            await page.eval(`[${over}, document.activeElement === document.querySelector('#session .dhead .dclose'), moved, badges.at(-1)]`),
            [["session"], true, [], badge + 1],
            "only the window over the board, the focus where it was, no motion over the page; the badge counts it",
          );
          assert.equal(await page.eval<boolean>("document.body.textContent.includes('Expand')"), false, "nothing to expand");
        } finally {
          store.dismiss(asked.id);
        }
      });

    it("on a touch screen, gives the status line's × over a window a finger's reach", async () => {
      const page = await openPhone();
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
      await page.click(".pv-ses", "checkout redesign");
      await page.waitFor(arrived("session"));
      await page.eval(`import("/pieces.js").then((m) => m.report("Said for a finger to dismiss"))`);
      await page.waitFor("document.querySelector('#status .status-x')?.checkVisibility() || document.querySelector('.status-over .status-x')?.checkVisibility()");
      assert.deepEqual(
        (await page.eval<string[]>(QUIET_OUT_OF_REACH)).filter((b) => b.includes(".status-x")),
        [],
        "a finger lands on it 21 px from its centre every way",
      );
    });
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
