// The page in a real headless Chrome, over the demo store: the answer box and what sessions wrote.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { arrived, base, browser, coveringKeyboard, DRAWN, fetchNow, open, openDialogs, openResultOf, pages, pickQuestion, setupPage, SKIP, STILL, store, toConversation, underFinger } from "./page-harness.ts";
import { type Page } from "./browser.ts";
import { PNG } from "./helpers.ts";

describe("page: the answer box and what sessions wrote", SKIP, () => {
  setupPage();

  describe("the box being typed in stays the same element while the desk changes around it", () => {
    /** Watches the box: iOS drops its autocorrect and its paste menu when the element leaves the page or the focus. */
    const watch = (page: Page, box: string) =>
      page.eval(`(() => {
        window.kept = ${box};
        window.blurs = 0;
        kept.addEventListener("blur", () => blurs++);
        window.drops = 0;
        new MutationObserver((changes) => {
          for (const c of changes) for (const n of c.removedNodes) if (n === kept || n.contains(kept)) drops++;
        }).observe(document, { childList: true, subtree: true });
      })()`);
    const untouched = async (page: Page, box: string) => {
      assert.deepEqual(
        await page.eval(`({ same: ${box} === kept, focused: document.activeElement === kept, blurs, drops })`),
        { same: true, focused: true, blurs: 0, drops: 0 },
      );
    };

    it("in a session's chat, and what is sent is what it holds", async () => {
      store.upsertSession({ id: "writing", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "writing on a phone", takesMessagesWhileWorking: true });
      const page = await open(390, 844);
      await page.click(".pv-ses", "writing on a phone");
      await page.waitFor(arrived("session"));
      await toConversation(page);
      await page.click("#session .chat-footer textarea");
      await page.type("half a thought");
      const box = "document.querySelector('#session .chat-footer textarea')";
      await watch(page, box);
      await page.eval("kept.setSelectionRange(4, 4)");

      store.upsertAgent("writing", "helper", { goal: "Redraw around the box" });
      await page.waitFor("document.querySelector('#session').textContent.includes('Redraw around the box')");
      await untouched(page, box);
      assert.deepEqual(await page.eval("[kept.value, kept.selectionStart, kept.selectionEnd]"), ["half a thought", 4, 4]);

      // The buttons drawn around it act on the box that stayed.
      await page.type(" more");
      await page.eval("document.querySelector('#session .chat-footer .primary').click()"); // a tap on iOS leaves the focus in the box
      await page.waitFor(`[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('half more a thought') && m.querySelector('.delivered')) && ${box}?.value === ''`);
      assert.deepEqual(store.takeInbox("writing").map((e) => e.answer), ["half more a thought"]);
      assert.equal(await page.eval<boolean>(`${box} === kept`), true, "the box empties, it is not replaced");
    });

    it("on the card open in Waiting on you, whose options answer at once", async () => {
      store.upsertSession({ id: "answering", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "answering a question", state: "waiting" });
      const stop = store.listen("answering");
      const asked = store.ask({ sessionId: "answering", kind: "question", text: "Which colour for the button?", options: ["Green", "Blue"] });
      try {
        const page = await open();
        await pickQuestion(page, "answering a question", "Which colour for the button?");
        const box = "document.querySelector('.next textarea')";
        await page.click(".next textarea");
        await page.waitFor(`document.activeElement === ${box}`);
        await page.type("my own answer");
        await watch(page, box);

        const other = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Asked while the other was being answered?" });
        await page.waitFor("document.body.textContent.includes('Asked while the other was being answered?')");
        await untouched(page, box);
        assert.equal(await page.eval<string>("kept.value"), "my own answer");
        store.dismiss(other.id);
        // Its row leaves the column above the card, which moves up under a press aimed before.
        await page.waitFor("!document.body.textContent.includes('Asked while the other was being answered?')");

        // An option clicked is the answer, sent at once, whatever the box held.
        await page.click(".next .opts button", "Blue");
        await page.waitFor("document.querySelector('.next.resolved')?.textContent.includes('Blue')");
        assert.deepEqual(store.takeInbox("answering").map((e) => e.answer), ["Blue"]);
      } finally {
        store.dismiss(asked.id);
        stop();
      }
    });

    it("turns inert when what it answers stops taking messages, in place, saying where to answer", async () => {
      store.upsertSession({ id: "closing", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "closing under the box", takesMessagesWhileWorking: true });
      const page = await open();
      await page.click(".pv-ses", "closing under the box");
      await page.click("#session .chat-footer textarea");
      await page.type("half a thought");
      const box = "document.querySelector('#session .chat-footer textarea')";
      await watch(page, box);
      store.updateSession("closing", (s) => ({ ...s, state: "waiting" }));
      await page.waitFor(`${box}.readOnly`);
      await untouched(page, box);
      assert.deepEqual(
        await page.eval(`[kept.value, kept.placeholder, kept.getAttribute("aria-disabled"), document.querySelector('#session .chat-footer .send').disabled]`),
        ["half a thought", "Answer in its terminal", "true", true],
        "the draft stays, nothing can be sent, and the box says why",
      );
      await page.press("Escape");
    });
  });

  it("on a phone, keeps the box being typed in above a keyboard that covers the page, as iOS's does", async () => {
    store.upsertSession({ id: "covered", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "covered by the keyboard", state: "waiting" });
    const stop = store.listen("covered");
    const asked = store.ask({ sessionId: "covered", kind: "question", text: "Is the box still in view?", options: ["Yes", "No"] });
    store.upsertSession({ id: "covered-chat", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "chat under the keyboard", takesMessagesWhileWorking: true });
    try {
      const page = await browser.newPage(390, 844);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: coveringKeyboard(844) });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      const inView = (box: string) => page.eval<boolean>(`(() => { const r = ${box}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= visualViewport.height; })()`);

      await pickQuestion(page, "covered by the keyboard", "Is the box still in view?");
      const onCard = "document.querySelector('.next textarea')";
      // Covers the box's last 20 px, wherever the board puts its card: below the first screen, it is brought into view first.
      await page.eval(`(() => { ${onCard}.focus(); ${onCard}.scrollIntoView({ block: "center" }); setKeyboard(innerHeight - ${onCard}.getBoundingClientRect().bottom + 20); })()`);
      assert.equal(await inView(onCard), true, "on the card open in Waiting on you");
      await page.eval(`(() => { setKeyboard(0); ${onCard}.blur(); })()`);

      await page.click(".pv-ses", "chat under the keyboard");
      const inChat = "document.querySelector('#session .chat-footer textarea')";
      await page.waitFor(inChat);
      await page.eval(`(() => { ${inChat}.focus(); setKeyboard(340); })()`);
      assert.equal(await inView(inChat), true, "in a session's chat");
      // Waited for: the window slides in as it opens.
      await page.waitFor("document.querySelector('#session').getBoundingClientRect().bottom <= visualViewport.height");
      await page.eval("setKeyboard(0)");
      await page.waitFor("document.querySelector('#session').getBoundingClientRect().height === 844");
      await page.press("Escape");
    } finally {
      store.dismiss(asked.id);
      stop();
    }
  });

  it("on a phone, the connection's error wraps inside the screen", async () => {
    const page = await open(390, 844);
    await page.eval(`(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = () => timeout(200);
      window.realFetch = window.fetch;
      window.fetch = (url, init) => String(url) === "/api/state" ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) : window.realFetch(url, init);
    })()`);
    await fetchNow(page);
    await page.waitFor("document.querySelector('#status .offline')");
    assert.ok(await page.eval<boolean>("document.querySelector('#status .offline').getBoundingClientRect().right <= innerWidth"), "the whole text is in view, with no sideways scroll");
    assert.ok(await page.eval<boolean>("document.querySelector('#status .offline').getBoundingClientRect().height > 20"), "on several lines");
    await page.eval("window.fetch = window.realFetch");
    await page.waitFor("!document.querySelector('#status .offline')");
  });

  it("gives a table's long columns room to read, scrolling sideways when they do not fit", async () => {
    const long = "A long explanation that a narrow column would break into a very tall tower of a few words on each line";
    store.upsertSession({ id: "tables", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a wide table", state: "waiting" });
    store.addMessage({ sessionId: "tables", from: "session", text: `Summary:\n\n| # | What | Why | Next |\n|---|---|---|---|\n| 1 | ${long} | ${long} | ${long} |` });
    const page = await open(390, 844);
    await page.click(".pv-ses", "a wide table");
    await page.waitFor("document.querySelector('#session .md-table td')");
    await page.waitFor(arrived("session"));
    const widths = await page.eval<number[]>("[...document.querySelectorAll('#session .md-table td')].map((c) => c.getBoundingClientRect().width)");
    assert.ok((widths[0] ?? 999) < 60, `a short column stays short: ${widths}`);
    for (const w of widths.slice(1)) assert.ok(w >= 220, `a long column has room: ${widths}`);
    assert.ok(await page.eval<boolean>("(() => { const t = document.querySelector('#session .md-table'); return t.scrollWidth > t.clientWidth && t.getBoundingClientRect().right <= innerWidth; })()"), "the table scrolls inside the screen");
    assert.equal(await page.eval<boolean>("document.querySelector('#session .session-body').scrollWidth <= document.querySelector('#session .session-body').clientWidth"), true, "the conversation does not");
    await page.press("Escape");
  });

  it("lays the page out no more per key than it must: the cut areas measured once a frame, the box shrunk only when what it holds may need less", async () => {
    store.upsertSession({ id: "measuring", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "typing beside a table", takesMessagesWhileWorking: true });
    store.addMessage({ sessionId: "measuring", from: "session", text: "| a | b |\n|---|---|\n| one | two |" });
    const page = await open();
    await page.click(".pv-ses", "typing beside a table");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    const box = "document.querySelector('#session .chat-footer textarea')";
    // Counts what reads a cut area's size, and every change to the box's style.
    await page.eval(`(() => {
      window.cutReads = 0;
      for (const prop of ["scrollHeight", "scrollWidth"]) {
        const real = Object.getOwnPropertyDescriptor(Element.prototype, prop);
        Object.defineProperty(Element.prototype, prop, { configurable: true, get() { if (this.matches("[data-fade]")) cutReads++; return real.get.call(this); } });
      }
      window.styled = 0;
      new MutationObserver((m) => (styled += m.length)).observe(${box}, { attributes: true, attributeFilter: ["style"] });
    })()`);
    const cuts = await page.eval<number>("document.querySelectorAll('[data-fade]').length");
    assert.ok(cuts > 0, "the table is a cut area");
    /** Types `text` key by key in one task: what that task read of the cut areas, and how many changes the box's style took. */
    const keys = (text: string) =>
      page.eval<{ reads: number; styled: number; height: number; overflows: boolean }>(`(() => {
        cutReads = 0;
        const b = ${box};
        b.focus();
        for (const c of ${JSON.stringify(text)}) {
          b.value += c;
          b.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
        return new Promise((r) => queueMicrotask(() => r({ reads: cutReads, styled, height: b.offsetHeight, overflows: b.scrollHeight > b.clientHeight })));
      })()`);
    const frame = () => page.eval<number>("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(cutReads))))");
    await keys("a");
    await frame();
    const oneLine = await page.eval<number>(`${box}.offsetHeight`);
    await page.eval("styled = 0");

    const within = await keys("short words");
    assert.deepEqual(within, { reads: 0, styled: 0, height: oneLine, overflows: false }, "keys within the line touch neither the box's style nor the cut areas");
    assert.equal(await frame(), cuts, "the cut areas measured once in the frame that follows");

    const long = await keys(" and on".repeat(60));
    assert.equal(long.reads, 0);
    assert.ok(long.height > oneLine, `the box grows with what it holds: ${long.height} > ${oneLine}`);
    assert.equal(long.overflows, false, "and shows all of it, with nothing to scroll");
    const pasted = await page.eval<{ height: number; overflows: boolean }>(`(() => {
      const b = ${box};
      b.value += "\\nline".repeat(6);
      b.dispatchEvent(new InputEvent("input", { bubbles: true }));
      return { height: b.offsetHeight, overflows: b.scrollHeight > b.clientHeight };
    })()`);
    assert.ok(pasted.height > long.height, `several lines pasted at once grow it further: ${pasted.height} > ${long.height}`);
    assert.equal(pasted.overflows, false, "and show all of them, below the cap the style sets on its height");
    await page.eval(`(() => { const b = ${box}; b.value = "a"; b.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`);
    assert.equal(await page.eval<number>(`${box}.offsetHeight`), oneLine, "and shrinks back with it");
    await page.press("Escape");
  });

  it("folds what a session wrote between its tool calls once something followed it", async () => {
    store.upsertSession({ id: "steps", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "steps folded", state: "working" });
    store.addMessage({ sessionId: "steps", from: "developer", text: "fix the build", via: "terminal" });
    store.addMessage({ sessionId: "steps", from: "session", text: "Looking at the logs first.", step: true });
    store.addMessage({ sessionId: "steps", from: "session", text: "Found it: a missing import.", step: true });
    store.addMessage({ sessionId: "steps", from: "session", text: "Fixed and tested." });
    store.addMessage({ sessionId: "steps", from: "session", text: "Now running the e2e suite.", step: true });
    const page = await open();
    await page.click(".pv-ses", "steps folded");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .act-line')");
    const texts = () => page.eval<string[]>("[...document.querySelectorAll('#session .msg:not(.working-now) .md')].map((m) => m.textContent)");
    assert.deepEqual(await texts(), ["fix the build", "Fixed and tested.", "Now running the e2e suite."], "the latest run, still being written, stays open");
    assert.equal(await page.eval<string>("document.querySelector('#session .act-sum').textContent"), "2 messages");
    await page.click("#session .act-line");
    await page.waitFor("document.querySelector('#session .act-line').getAttribute('aria-expanded') === 'true' && !document.querySelector('#session .act-tl').getAnimations().length");
    assert.match(await page.eval<string>("document.querySelector('#session .act-item').textContent"), /2 messages while it worked/);
    await page.click("#session .act-item");
    await page.waitFor("document.querySelectorAll('#session .msg.step').length === 3");
    assert.deepEqual((await texts()).slice(1, 3), ["Looking at the logs first.", "Found it: a missing import."]);
    await page.press("Escape");
  });

  it("quotes what another session or an agent sent under their name, never as the developer's, an agent's report folded", async () => {
    store.upsertSession({ id: "peers", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "told by peers", state: "waiting" });
    store.addMessage({ sessionId: "peers", from: "peer", sender: "portfolio-78", text: "Can you rebase onto **main** first?" });
    store.addMessage({ sessionId: "peers", from: "agent", sender: "Review the zoom", text: "No critical findings." });
    store.addMessage({ sessionId: "peers", from: "session", text: "Rebased, and the review found nothing." });
    const page = await open();
    await page.click(".pv-ses", "told by peers");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .msg.from-peer')");
    assert.equal(await page.eval<number>("document.querySelectorAll('#session .msg.from-developer').length"), 0);
    assert.match(await page.eval<string>("document.querySelector('#session .msg.from-peer .msg-meta').textContent"), /^From portfolio-78 · /);
    assert.equal(await page.eval<string>("document.querySelector('#session .msg.from-peer .md b').textContent"), "main", "its Markdown is rendered, as the session's is");
    assert.equal(await page.eval<boolean>("!!document.querySelector('#session .msg.from-agent')"), false, "the report is folded");
    assert.equal(await page.eval<string>("document.querySelector('#session .act-sum').textContent"), "1 agent report");
    await page.click("#session .act-line");
    const fold = "[...document.querySelectorAll('#session .act-item')].find((b) => b.getAttribute('aria-label').startsWith('Agent report: Review the zoom · '))";
    await page.waitFor(`${fold} && !document.querySelector('#session .act-tl').getAnimations().length`);
    assert.equal(await page.eval<string>(`${fold}.getAttribute('aria-expanded')`), "false");
    await page.click("#session .act-item", "Review the zoom");
    await page.waitFor("document.querySelector('#session .msg.from-agent .md')?.textContent === 'No critical findings.'");
    await page.press("Escape");
  });

  it("gathers the agents' reports and the steps that follow one another on one activity line, which opens as a timeline and stays open across redraws", async () => {
    const sid = "activity";
    store.upsertSession({ id: sid, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "activity line", state: "working" });
    store.addMessage({ sessionId: sid, from: "developer", text: "Where do the whales go?", via: "terminal" });
    store.addMessage({ sessionId: sid, from: "agent", sender: "Photos: reef 2/2", text: "Reef done." });
    store.addMessage({ sessionId: sid, from: "agent", sender: "Photos: reef 1/2", text: "Half the reef." });
    store.addMessage({ sessionId: sid, from: "session", text: "Checking the crabs next.", step: true });
    store.addMessage({ sessionId: sid, from: "agent", sender: "Photos: octopus", text: "Octopus done." });
    store.addMessage({ sessionId: sid, from: "session", text: "Whales go in the deep-sea section." });
    store.addMessage({ sessionId: sid, from: "agent", sender: "Photos: rays", text: "Rays done." });
    store.addMessage({ sessionId: sid, from: "session", text: "And the rays beside them." });
    const page = await open();
    await page.click(".pv-ses", "activity line");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelectorAll('#session .act').length === 2");
    const lines = () => page.eval<{ sum: string; when: string; open: string | null }[]>("[...document.querySelectorAll('#session .act')].map((a) => ({ sum: a.querySelector('.act-sum').textContent, when: a.querySelector('.act-when').textContent, open: a.querySelector('.act-line').getAttribute('aria-expanded') }))");
    const shown = await lines();
    assert.deepEqual(shown.map((l) => [l.sum, l.open]), [["3 agent reports · 1 message", "false"], ["1 agent report", "false"]], "a reply between them splits them; each run is one closed line");
    for (const l of shown) assert.match(l.when, /^\d\d:\d\d(–\d\d:\d\d)?$/, "its time, or the range from its first to its last");
    assert.equal(await page.eval<number>("document.querySelector('#session .act .act-tl').getBoundingClientRect().height"), 0, "closed, its timeline takes no room");
    assert.equal(await page.eval<boolean>("document.querySelector('#session .act .act-tl').inert"), true, "nor the keys");
    await page.click("#session .act-line");
    await page.waitFor(`!document.querySelector('#session .act .act-tl').inert && !document.querySelector('#session .act .act-tl').getAnimations().length`);
    assert.deepEqual(
      await page.eval<[string, boolean][]>("[...document.querySelectorAll('#session .act')[0].querySelectorAll('.act-entry')].map((e) => [e.querySelector('.act-what').textContent, e.classList.contains('agent')])"),
      [["Photos: reef 2/2", true], ["Photos: reef 1/2", true], ["1 message while it worked", false], ["Photos: octopus", true]],
      "one line per fold, an agent's report marked",
    );
    assert.ok(await page.eval<number>("document.querySelector('#session .act .act-tl').getBoundingClientRect().height") > 60, "open, the timeline shows its lines");
    // A redraw (a new message at the conversation's end) keeps it open: its state is the page's, by its first fold.
    store.addMessage({ sessionId: sid, from: "session", text: "Anything else?" });
    await page.waitFor("[...document.querySelectorAll('#session .msg .md')].some((m) => m.textContent === 'Anything else?')");
    assert.deepEqual((await lines()).map((l) => l.open), ["true", "false"]);
    await page.click("#session .act-item", "Photos: octopus");
    await page.waitFor("document.querySelector('#session .act-body .msg.from-agent .md')?.textContent === 'Octopus done.'");
    await page.press("Escape");
  });

  it("keeps the line breaks of what the developer pasted, and joins the session's wrapped lines", async () => {
    store.upsertSession({ id: "pasted", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "pasted output" });
    store.addMessage({ sessionId: "pasted", from: "developer", text: "$ git push\nfatal: 403", via: "terminal" });
    store.addMessage({ sessionId: "pasted", from: "session", text: "The push was\nrefused." });
    const page = await open();
    await page.click(".pv-ses", "pasted output");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .msg.from-developer')");
    const shown = (who: string) => page.eval<string>(`document.querySelector('#session .msg.from-${who} .md p').innerText`);
    assert.equal(await shown("developer"), "$ git push\nfatal: 403");
    assert.equal(await shown("session"), "The push was refused.");
    await page.press("Escape");
  });

  it("sets the theme and the text size from the display menu, kept for the next visit", async () => {
    const page = await open();
    const rootSize = "getComputedStyle(document.documentElement).fontSize";
    assert.equal(await page.eval<string>(rootSize), "16px");
    await page.click("#theme");
    await page.click("#display-menu .sizes button:last-child");
    await page.waitFor(`${rootSize} === "20px"`);
    assert.equal(await page.eval<boolean>("!document.querySelector('#display-menu').hidden"), true, "a choice leaves the menu open");
    await page.click("#display-menu button", "Dark");
    await page.waitFor("document.documentElement.dataset.theme === 'dark'");
    await page.goto(base + "/");
    await page.waitFor(`${DRAWN} && ${rootSize} === "20px" && document.documentElement.dataset.theme === 'dark'`);
    await page.eval("localStorage.clear()");
  });

  describe("on a phone, the answer box works as a chat app's", () => {
    /** The desk as a phone shows it: a finger, no hover, the page's own viewport. */
    /** A phone's screen, touched with a finger, or with a mouse when `mouse` (a tablet's keyboard cover, a desktop browser's device mode). */
    async function phone(width = 390, height = 844, setup = "", mouse = false): Promise<Page> {
      const page = await browser.newPage(width, height);
      pages.push(page);
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
      if (!mouse) {
        await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
      }
      if (setup) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: setup });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      return page;
    }
    /** A session waiting on a question with options, its listener running until the returned end, which ends the session: its chip leaves the board. */
    function asking(id: string, title: string) {
      store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title, state: "waiting" });
      const stop = store.listen(id);
      const q = store.ask({ sessionId: id, kind: "question", text: `Which colour, ${title}?`, options: ["Green", "Blue"] });
      return () => {
        store.dismiss(q.id);
        stop();
        store.updateSession(id, (s) => ({ ...s, state: "ended" }));
      };
    }
    /** The session's question open in its card in Waiting on you. */
    const openCard = async (page: Page, title: string) => {
      await pickQuestion(page, title, `Which colour, ${title}?`);
    };
    const openPanel = async (page: Page, title: string) => {
      await page.click(".pv-ses", title);
      await page.waitFor(arrived("session"));
      await toConversation(page);
      await page.waitFor(`document.querySelector('#session .chat-footer textarea') && ${STILL}`);
    };

    it("one line when empty, a finger's buttons, clear of the home indicator, with the conversation resting on it", async () => {
      store.upsertSession({ id: "composer", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a phone's composer", takesMessagesWhileWorking: true });
      const page = await phone();
      await openPanel(page, "a phone's composer");
      const shape = await page.eval<Record<string, unknown>>(`(() => {
        const box = document.querySelector('#session .chat-footer textarea'), send = document.querySelector('#session .chat-footer .send');
        const foot = document.querySelector('#session .chat-footer'), chat = document.querySelector('#session .conversation');
        return { rows: box.rows, oneLine: box.getBoundingClientRect().height <= 46, resize: getComputedStyle(box).resize,
          send: [send.offsetWidth > send.offsetHeight, send.offsetHeight], name: send.getAttribute('aria-label'), footPad: getComputedStyle(foot).paddingBottom,
          resting: foot.getBoundingClientRect().top - chat.getBoundingClientRect().bottom <= 12 };
      })()`);
      assert.deepEqual(shape, { rows: 1, oneLine: true, resize: "none", send: [true, 44], name: "Send to the session", footPad: "12px", resting: true });
      await page.press("Escape");
    });

    it("under a long question with its context and four options, keeps the box and Send on screen, the question's head over them and its start a scroll up", async () => {
      store.upsertSession({ id: "long-ask", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a long question on a phone", state: "waiting" });
      const stop = store.listen("long-ask");
      const said = "Keeping the id in the line makes every move exact even when two cards share a title, but the line gets longer. ";
      const q = store.ask({ sessionId: "long-ask", kind: "question", text: `Which way for the card id? ${"Keep it in the line, move it to a comment, or match by title as before. ".repeat(3)}`, context: said.repeat(5), options: ["Keep the id in the board line, as proposed", "Move the id to a comment after the line", "Drop the id and match by title as before", "Ask me again after the next review round"] });
      try {
        for (const [width, height] of [[390, 844], [375, 667]] as const) {
          const page = await phone(width, height);
          await openPanel(page, "a long question on a phone");
          const body = "document.querySelector('#session .pq-body > div')";
          const fit = await page.eval<Record<string, unknown>>(`(() => {
            const at = (s) => document.querySelector('#session .chat-footer ' + s).getBoundingClientRect();
            return { cut: ${body}.scrollHeight > ${body}.clientHeight, box: at('textarea').bottom <= innerHeight, send: ${underFinger("document.querySelector('#session .chat-footer .send')")},
              head: ${underFinger("document.querySelector('#session .pq-fold')")}, startHidden: at('.qctx').top < ${body}.getBoundingClientRect().top };
          })()`);
          assert.deepEqual(fit, { cut: true, box: true, send: true, head: true, startHidden: true }, `${width} × ${height}: the question's start, not the box, gives way`);
          await page.eval(`${body}.scrollTop = -${body}.scrollHeight`);
          // Scrolled in whole pixels: its top within one of the box's.
          assert.ok(await page.eval<boolean>(`document.querySelector('#session .qctx').getBoundingClientRect().top > ${body}.getBoundingClientRect().top - 1`), "scrolled up, its start shows");
          await page.press("Escape");
        }
      } finally {
        store.dismiss(q.id);
        stop();
        store.updateSession("long-ask", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("one rounded box holds the images, the text the whole width and the buttons under it, focused whole, within a 320 px screen", async () => {
      store.upsertSession({ id: "one-box", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "one box on a phone", takesMessagesWhileWorking: true });
      const stop = store.listen("one-box");
      try {
        const page = await phone();
        await openPanel(page, "one box on a phone");
        const shape = `(() => {
          const r = (s) => { const b = document.querySelector('#session .chat-footer ' + s)?.getBoundingClientRect(); return b && { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
          const c = r('.compose'), box = r('textarea'), add = r('.add-image'), send = r('.send'), img = r('.attached img');
          return c && {
            textWhole: box.l >= c.l && box.r <= c.r && box.w >= c.w - 30,
            buttonsUnder: add.t >= box.b - 1 && send.t === add.t && add.b <= c.b && send.b <= c.b,
            addLeft: add.l - c.l <= 12, sendRight: c.r - send.r <= 12,
            imageAbove: img ? img.b <= box.t && img.l >= c.l && img.r <= c.r : null,
            within: c.r <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
            cross: img ? (() => {
              // The cross's 44 px for a finger, from its ::after: whole inside the row of pictures, which scrolls and so clips.
              const row = document.querySelector('#session .chat-footer .attached'), x = row.querySelector('.thumb .secondary');
              const b = x.getBoundingClientRect(), a = getComputedStyle(x, '::after'), edge = parseFloat(getComputedStyle(x).borderTopWidth), o = row.getBoundingClientRect();
              const l = b.left + edge + parseFloat(a.left), t = b.top + edge + parseFloat(a.top), w = parseFloat(a.width), hh = parseFloat(a.height);
              const corners = [[l + 1, t + 1], [l + w - 1, t + 1], [l + 1, t + hh - 1], [l + w - 1, t + hh - 1]];
              return { drawn: [b.width, b.height], size: [w, hh], inside: l >= o.left && l + w <= o.right && t >= o.top && t + hh <= o.bottom,
                reached: corners.every(([cx, cy]) => document.elementFromPoint(cx, cy) === x), sideways: row.scrollWidth > row.clientWidth };
            })() : null,
          };
        })()`;
        const cross = { drawn: [22, 22], size: [44, 44], inside: true, reached: true, sideways: false };
        assert.deepEqual(await page.eval(shape), { textWhole: true, buttonsUnder: true, addLeft: true, sendRight: true, imageAbove: null, within: true, cross: null });
        const compose = "document.querySelector('#session .chat-footer .compose')";
        assert.deepEqual(
          await page.eval(`(() => { const add = ${compose}.querySelector('.add-image'); return [getComputedStyle(${compose}).borderRadius, add.getAttribute('aria-label'), [...add.querySelectorAll('svg')].map((i) => getComputedStyle(i).display !== 'none'), ${compose}.querySelector('.send').disabled]; })()`),
          ["10px", "Attach images", [true], false],
          "the card's corners, a plus that keeps its name, and Send as clickable as ever with the box empty",
        );
        await page.tap("#session .chat-footer textarea");
        await page.waitFor(`document.activeElement === ${compose}.querySelector('textarea')`);
        assert.deepEqual(await page.eval(`[getComputedStyle(${compose}).boxShadow !== 'none', getComputedStyle(${compose}.querySelector('textarea')).outlineStyle]`), [true, "none"], "the ring is the whole box's, not the text's");
        await page.eval(`(() => {
          const png = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0));
          const data = new DataTransfer();
          data.items.add(new File([png], "shot.png", { type: "image/png" }));
          document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        await page.waitFor(`${compose}.querySelector('.attached img')?.complete`);
        assert.deepEqual(await page.eval(shape), { textWhole: true, buttonsUnder: true, addLeft: true, sendRight: true, imageAbove: true, within: true, cross });
        await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
        await page.waitFor(`${compose}.getBoundingClientRect().right <= 320`);
        assert.deepEqual(await page.eval(shape), { textWhole: true, buttonsUnder: true, addLeft: true, sendRight: true, imageAbove: true, within: true, cross });
        // A phone's portrait screenshot, about 30 px wide at 64 tall: its cross's 44 px must not reach over the cross before it.
        await page.eval(`(() => {
          const c = document.createElement("canvas");
          c.width = 118; c.height = 256;
          c.getContext("2d").fillRect(0, 0, 118, 256);
          const png = Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]), (ch) => ch.charCodeAt(0));
          const data = new DataTransfer();
          data.items.add(new File([png], "portrait.png", { type: "image/png" }));
          document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        await page.waitFor(`[...${compose}.querySelectorAll('.attached img')].filter((i) => i.complete).length === 2`);
        assert.deepEqual(
          await page.eval(`[...${compose}.querySelectorAll('.attached .thumb .secondary')].map((x) => {
            const b = x.getBoundingClientRect();
            return [[b.left + 1, b.top + 1], [b.right - 1, b.top + 1], [b.left + 1, b.bottom - 1], [b.right - 1, b.bottom - 1]].every(([cx, cy]) => document.elementFromPoint(cx, cy) === x);
          })`),
          [true, true],
          "each cross, drawn whole, removes its own picture",
        );
        await page.press("Escape");
      } finally {
        stop();
      }
    });

    it("in a wide window, Tab goes through the saved replies, the images and the text in the order drawn, and a phone's width keeps the text box", async (t) => {
      store.upsertSession({ id: "wide-keys", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "keys beside a wide box", takesMessagesWhileWorking: true });
      const { rev } = store.saveReplies(["sigue", "haz commit y push"], store.savedReplies([]).rev);
      t.after(() => void store.saveReplies([], rev));
      const page = await open();
      await page.click(".pv-ses", "keys beside a wide box");
      await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
      await page.eval(`(() => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
        document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
      const answer = "document.querySelector('#session .chat-footer .answer')";
      await page.waitFor(`${answer}.querySelector('.attached img')?.complete`);
      const top = (s: string) => `${answer}.querySelector('${s}').getBoundingClientRect().top`;
      assert.equal(await page.eval(`${top(".replies")} < ${top(".attached")} && ${top(".attached")} < ${top("textarea")}`), true, "drawn: the saved replies, then the rounded box's images and text");
      await page.eval(`${answer}.querySelector('.replies button').focus()`);
      const at = () => page.eval<string>("document.activeElement.closest('.replies') ? 'replies' : document.activeElement.closest('.attached') ? 'image' : document.activeElement.tagName");
      for (let i = 0; i < 20 && (await at()) === "replies"; i++) await page.press("Tab");
      assert.equal(await at(), "image", "from the saved replies to the picture's cross under them");
      await page.press("Tab");
      assert.equal(await at(), "TEXTAREA", "then to the text");

      await page.eval(`window.kept = ${answer}.querySelector('textarea')`);
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.waitFor(`${answer}.querySelector(':scope > .replies + .compose > .attached')`);
      assert.equal(await page.eval(`${answer}.querySelector('textarea') === kept && document.activeElement === kept`), true, "on a phone's width, the same box, still focused");
    });

    it("a tapped option is sent at once without raising the keyboard; a tap on the box does", async () => {
      const done = asking("picking", "picking on a phone");
      try {
        const page = await phone();
        await openPanel(page, "picking on a phone");
        await page.tap("#session .opts button", "Blue");
        const box = "document.querySelector('#session .chat-footer textarea')";
        await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('Blue') && m.querySelector('.delivered'))");
        assert.deepEqual(store.takeInbox("picking").map((e) => e.answer), ["Blue"], "sent as tapped, once");
        assert.equal(await page.eval<boolean>(`document.activeElement === ${box}`), false, "the box is not focused, so no keyboard rose");
        await page.tap("#session .chat-footer textarea");
        await page.waitFor(`document.activeElement === ${box}`);
        await page.press("Escape");
      } finally {
        done();
      }
    });

    it("keeps the box focused after Send, so the keyboard stays up for the next message", async () => {
      store.upsertSession({ id: "chatting", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "chatting on a phone", takesMessagesWhileWorking: true });
      const page = await phone();
      await openPanel(page, "chatting on a phone");
      const box = "document.querySelector('#session .chat-footer textarea')";
      await page.tap("#session .chat-footer textarea");
      await page.waitFor(`document.activeElement === ${box}`);
      await page.type("first of two");
      await page.tap("#session .chat-footer .send");
      await page.waitFor(`[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('first of two') && m.querySelector('.delivered')) && ${box}.value === ''`);
      assert.equal(await page.eval<boolean>(`document.activeElement === ${box}`), true);
      assert.deepEqual(store.takeInbox("chatting").map((e) => e.answer), ["first of two"]);
      await page.press("Escape");
    });

    it("marks a keyboard up only once one is, with nothing moving under the finger", async () => {
      const done = asking("kbd-room", "room for the keyboard");
      try {
        const page = await phone();
        await openCard(page, "room for the keyboard");
        const box = "document.querySelector('.next textarea')";
        const where = `[Math.round(scrollY), Math.round(${box}.getBoundingClientRect().top), document.documentElement.scrollHeight]`;
        await page.eval("window.scrollTo(0, document.documentElement.scrollHeight)");
        const before = await page.eval<number[]>(where);
        await page.eval(`${box}.focus({ preventScroll: true })`);
        await page.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        assert.deepEqual(await page.eval<number[]>(where), before, "focus alone moves nothing: the keyboard may not even come");
        assert.equal(await page.eval<boolean>("document.documentElement.hasAttribute('data-keyboard')"), false);
        // As Android with interactive-widget=resizes-content: the whole viewport shrinks for the keyboard.
        await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 508, deviceScaleFactor: 1, mobile: true });
        await page.waitFor("document.documentElement.hasAttribute('data-keyboard')");
        await page.eval(`${box}.blur()`);
        await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await page.waitFor("!document.documentElement.hasAttribute('data-keyboard')");
      } finally {
        done();
      }
    });

    it("under a keyboard that covers the page, as iOS's, turns compact and sits on the keyboard", async () => {
      const done = asking("compact", "compact under the keyboard");
      try {
        const page = await phone(390, 844, coveringKeyboard(844));
        await openPanel(page, "compact under the keyboard");
        const box = "document.querySelector('#session .chat-footer textarea')";
        await page.tap("#session .chat-footer textarea");
        await page.eval("setKeyboard(336)");
        await page.waitFor("document.documentElement.hasAttribute('data-compact')");
        const fit = await page.eval<Record<string, unknown>>(`(() => {
          const foot = document.querySelector('#session .chat-footer');
          return { acts: getComputedStyle(document.querySelector('#session .win-acts')).display, kind: getComputedStyle(document.querySelector('#session .panel-question > .meta')).display,
            onKeyboard: 508 - ${box}.closest('.compose').getBoundingClientRect().bottom, roomLeft: foot.getBoundingClientRect().height < 508 * 0.45 };
        })()`);
        assert.deepEqual(fit, { acts: "none", kind: "none", onKeyboard: 8, roomLeft: true }, "the composer, the box and its buttons, sits on the keyboard");
        await page.tap("#session .opts button", "Green");
        await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('Green') && m.querySelector('.delivered'))");
        await page.press("Escape");
      } finally {
        done();
      }
    });

    it("on a short phone, a long draft under the keyboard keeps the question, the box's end and Send above the keyboard", async () => {
      const done = asking("short", "a long draft on a short phone");
      try {
        const page = await phone(375, 667, coveringKeyboard(667));
        await openPanel(page, "a long draft on a short phone");
        await page.tap("#session .chat-footer textarea");
        await page.eval("setKeyboard(260)");
        await page.waitFor("document.documentElement.hasAttribute('data-compact')");
        for (let i = 0; i < 9; i++) await page.type(`Line ${i} of a long draft\n`);
        const fit = await page.eval<Record<string, unknown>>(`(() => {
          const foot = document.querySelector('#session .chat-footer'), compose = foot.querySelector('.compose'), box = foot.querySelector('textarea'), send = foot.querySelector('.send');
          return { footScrolls: foot.scrollHeight - foot.clientHeight, question: foot.querySelector('.qtext').getBoundingClientRect().top >= foot.getBoundingClientRect().top,
            composeOnKeyboard: 407 - Math.round(compose.getBoundingClientRect().bottom), sendOnKeyboard: 407 - Math.round(send.getBoundingClientRect().bottom),
            boxEndOverSend: Math.round(send.getBoundingClientRect().top - box.getBoundingClientRect().bottom), boxScrolls: box.scrollHeight > box.clientHeight };
        })()`);
        // The composer's border 8 px above the keyboard, Send inside it, the text's end right over the buttons.
        assert.deepEqual(fit, { footScrolls: 0, question: true, composeOnKeyboard: 8, sendOnKeyboard: 15, boxEndOverSend: 0, boxScrolls: true });
        await page.press("Escape");
      } finally {
        done();
      }
    });

    for (const mouse of [false, true]) {
      it(`under a keyboard that covers the page, a box on the card open in Waiting on you growing line by line keeps its end and Send above the keyboard${mouse ? ", with a mouse" : ""}`, async () => {
        const id = mouse ? "growing-mouse" : "growing";
        const done = asking(id, "a growing answer");
        try {
          const page = await phone(390, 844, coveringKeyboard(844), mouse);
          await openCard(page, "a growing answer");
          const box = "document.querySelector('.next textarea')";
          // The keyboard leaves 20 px under the box, brought to the middle of the screen first (its card may open low):
          // no scroll is needed until it grows. Measured whatever the pointer (with a mouse, no data-keyboard: a box
          // focused there raises no keyboard of the phone's own).
          await page.eval(`(() => { ${box}.focus(); ${box}.scrollIntoView({ block: "center" }); setKeyboard(innerHeight - ${box}.getBoundingClientRect().bottom - 20); })()`);
          await page.waitFor(`parseFloat(document.documentElement.style.getPropertyValue('--keyboard')) > 0 && ${mouse ? "!" : ""}document.documentElement.hasAttribute('data-keyboard')`);
          for (let i = 0; i < 4; i++) await page.type(`Line ${i} of a longer answer\n`);
          const room = await page.eval<number[]>(`(() => {
            const send = document.querySelector('.next .send');
            return [${box}, send].map((el) => Math.round(visualViewport.height - el.getBoundingClientRect().bottom));
          })()`);
          assert.ok(room.every((px) => px >= 16), `the box's end and Send stay 16 px above the keyboard: ${room}`);
        } finally {
          done();
        }
      });
    }

  });

  it("shows the panel question's focus ring whole and folds it to nothing; a coarse pointer gets a finger's round buttons on a wide window", async () => {
    const page = await open();
    await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    const compose = "document.querySelector('#session .pq-body .answer > .compose')";
    await page.waitFor(`${arrived("session")} && ${compose}`);
    await page.eval(`${compose}.querySelector('textarea').focus()`);
    // Every box between the composer and the window that clips what overflows it must leave room for the ring's 3 px.
    const clipping = await page.eval<string[]>(`(() => {
      const c = ${compose}.getBoundingClientRect();
      const out = [];
      for (let el = ${compose}.parentElement; el && el.id !== "session"; el = el.parentElement) {
        const s = getComputedStyle(el);
        if (s.overflowX === "visible" && s.overflowY === "visible") continue;
        const b = el.getBoundingClientRect(), l = b.left + el.clientLeft, t = b.top + el.clientTop;
        if (c.left - 3 < l || c.right + 3 > l + el.clientWidth || c.bottom + 3 > t + el.clientHeight) out.push(el.className || el.parentElement.className + " > div");
      }
      return out;
    })()`);
    assert.deepEqual(clipping, [], "the ring shows left, right and below");
    await page.click("#session .pq-fold");
    await page.waitFor(`document.querySelector('#session .panel-question.folded') && !document.querySelector('#session .pq-body').getAnimations().length`);
    assert.deepEqual(await page.eval<number[]>("[document.querySelector('#session .pq-body'), document.querySelector('#session .pq-body > div')].map((e) => e.getBoundingClientRect().height)"), [0, 0], "folded, nothing of it shows");
    await page.click("#session .panel-question.folded");
    await page.waitFor(`!document.querySelector('#session .panel-question.folded') && ${compose}`);
    // A touch screen on a wide window.
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
    await page.waitFor(`matchMedia('(pointer: coarse)').matches && ${compose}.querySelector('.send').getBoundingClientRect().height === 44`);
    const sizes = await page.eval<[string, number, number][]>(`[...${compose}.querySelectorAll('.send-col > button')].map((b) => [b.className, b.getBoundingClientRect().width, b.getBoundingClientRect().height])`);
    assert.ok(sizes.some(([cls]) => cls.split(" ").includes("send")), JSON.stringify(sizes));
    assert.deepEqual(sizes.filter(([cls, w, hh]) => hh !== 44 || (cls.split(" ").includes("send") ? w <= 44 : w !== 44)), [], "every button 44 px high, round but Send, wider for its word");
    await page.press("Escape");
  });

  it("pastes the text as copied when iOS hands it over also as a URL it encoded, and a link as the link", async () => {
    store.upsertSession({ id: "pasting", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "pasting from an iPhone", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "pasting from an iPhone");
    await page.waitFor(arrived("session"));
    const box = "document.querySelector('#session .chat-footer textarea')";
    const paste = (plain: string, uri: string) =>
      page.eval<string>(`(() => {
        const box = ${box};
        box.focus();
        box.value = "";
        const data = new DataTransfer();
        data.setData("text/plain", ${JSON.stringify(plain)});
        data.setData("text/uri-list", ${JSON.stringify(uri)});
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        return box.value;
      })()`);
    // What an iPhone holds after the desk copied «Fallo: a b ñ»: the text, and the URL it parses as.
    assert.equal(await paste("Fallo: a b ñ\nsegunda", "fallo:%20a%20b%20%C3%B1%0Asegunda"), "Fallo: a b ñ\nsegunda", "the text as copied, not the URL");
    // A link copied as a link is the browser's to paste: nothing typed by the page (a synthetic paste inserts nothing).
    assert.equal(await paste("https://example.com/a%20b", "https://example.com/a%20b"), "");
    assert.equal(await paste("Example page", "https://example.com/"), "", "a link with its title is not text the desk rewrites");
  });

  it("keeps the large card's shape when its session starts or stops listening", async () => {
    store.upsertSession({ id: "flipping", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "listening on and off", state: "waiting" });
    const asked = store.ask({ sessionId: "flipping", kind: "question", text: "Does the card hold still?", options: ["Yes", "No"] });
    try {
      const page = await open();
      await pickQuestion(page, "listening on and off", "Does the card hold still?");
      const card = "document.querySelector('.next')";
      const height = () => page.eval<number>(`${card}.getBoundingClientRect().height`);
      const off = await height();
      assert.equal(await page.eval<string>(`${card}.querySelector('textarea').placeholder`), "Answer in its terminal");
      const stop = store.listen("flipping");
      await page.waitFor(`!${card}.querySelector('.answer.off')`);
      assert.equal(await height(), off, "the box, the options and the link stay where they were");
      stop();
      await page.waitFor(`${card}.querySelector('.answer.off')`);
      assert.equal(await height(), off);
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("closes only the zoom with Escape, then the result", async () => {
    const page = await open();
    await openResultOf(page, "Three pay button variants");
    await page.click("#result .vimgs img");
    await page.waitFor("document.getElementById('zoom').open");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('zoom').open");
    assert.deepEqual(await openDialogs(page), ["result"], "the result stays open under the zoom");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('result').open");
  });

  it("keeps the board's columns side by side down to tablet widths, and one under another on a phone", async () => {
    const page = await open();
    const box = (column: string) => `document.querySelector('.pv-col[data-column="${column}"]').getBoundingClientRect()`;
    const beside = () => page.eval<boolean>(`${box("Waiting")}.right <= ${box("Doing")}.left`);
    for (const width of [1400, 1000, 760]) {
      await page.resize(width, 900);
      assert.equal(await beside(), true, `Waiting on you beside In progress at ${width} px`);
      assert.equal(await page.eval<number>("document.documentElement.scrollWidth"), width, `nothing overflows sideways at ${width} px`);
    }
    await page.resize(390, 800);
    assert.equal(await page.eval<boolean>(`${box("Waiting")}.bottom <= ${box("Doing")}.top`), true, "In progress under Waiting on you on a phone");
    assert.equal(await page.eval<number>("document.documentElement.scrollWidth"), 390, "nothing overflows sideways on a phone");
  });

});
