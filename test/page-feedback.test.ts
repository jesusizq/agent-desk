// What the page says of what it did: in the element that did it, or, with none behind it, on one status line;
// and the Offline line's Reconnect. No balloon floats over the page.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { arrived, base, browser, DRAWN, fetchNow, open, openResultOf, pages, pickQuestion, setupPage, SKIP, STILL, store, touchPanel } from "./page-harness.ts";

const said = (where: string) => `document.querySelector('${where} .status-line[data-key^=said]')`;

describe("page: what it says of what it did", SKIP, () => {
  setupPage();

  it("says a failure no element stands for on one status line, in the status bar and in a window over it, counted when it repeats, until dismissed", async () => {
    store.upsertSession({ id: "status-line", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "status line under the box", takesMessagesWhileWorking: true });
    const page = await open();
    await page.eval(`import("/pieces.js").then((m) => m.report("Saved drafts unreadable, dropped: the test broke them"))`);
    await page.waitFor(`${said("#status")}?.textContent.startsWith('Saved drafts unreadable')`);
    assert.deepEqual(await page.eval(`[${said("#status")}.className, ${said("#status")}.getAttribute('role')]`), ["status-line bar-status bad", "alert"]);
    await page.eval(`import("/pieces.js").then((m) => m.report("Saved drafts unreadable, dropped: the test broke them"))`);
    await page.click(".pv-ses", "status line under the box");
    await page.waitFor(arrived("session"));
    await page.waitFor(`${said("#session .chat-footer")}?.textContent === 'Saved drafts unreadable, dropped: the test broke them (2 times)'`);
    assert.equal(await page.eval<number>("document.querySelectorAll('#status .status-line[data-key^=said]').length"), 1, "one line: the same failure again is counted, not added");
    // The same again while it shows: its count changes at once, in every place the line is drawn.
    assert.deepEqual(
      await page.eval(`import("/pieces.js").then((m) => (m.report("Saved drafts unreadable, dropped: the test broke them"), [...document.querySelectorAll('.status-line[data-key=said] .status-count')].map((c) => c.textContent)))`),
      [" (3 times)", " (3 times)"],
    );
    await page.click("#session .status-line[data-key^=said] .status-x");
    await page.waitFor(`!${said("#session")} && !${said("#status")}`);
    assert.equal(await page.eval<boolean>("document.activeElement === document.querySelector('#session [autofocus]')"), true, "the focus the × held goes to the window's title");
    // A notice, not a failure: the same line, calm, read out politely.
    await page.eval(`import("/pieces.js").then((m) => m.inform("The recording was dropped: its box closed"))`);
    await page.waitFor(`${said("#session")}?.getAttribute('role') === 'status' && !${said("#session")}.classList.contains('bad')`);
    await page.click("#session .status-line[data-key^=said] .status-x");
    await page.waitFor(`!${said("#session")}`);
    await page.press("Escape");
  });

  it("says a failed action under the element it was started from, read out, and takes the note away after a while or at a tap", async () => {
    const asked = store.ask({ sessionId: "demo-pagos", kind: "waiting", text: "Dismiss me if you can?" });
    try {
      const page = await open();
      await pickQuestion(page, "payment webhooks", "Dismiss me if you can?");
      await page.waitFor(STILL);
      await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => String(url).endsWith('/dismiss') ? Promise.resolve(new Response(JSON.stringify({ error: 'the store is read-only' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : real(url, init); })()`);
      await page.click(".next .actions button", "Dismiss");
      const note = "document.querySelector('.next .actions button.faint + .said-note')";
      await page.waitFor(`${note}?.textContent === 'the store is read-only'`);
      assert.deepEqual(await page.eval(`[${note}.getAttribute('role'), ${note}.classList.contains('bad')]`), ["alert", true]);
      assert.equal(await page.eval<boolean>(`!!${said("#status")}`), false, "said where it failed, not on the status line");
      await page.eval(`${note}.click()`);
      await page.waitFor(`!${note}`);
      page.errors.splice(0); // the browser logs the refused request itself
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("says on the status line what would go under an element out of sight: in a closed window, inert, or gone", async () => {
    store.upsertSession({ id: "out-of-sight", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "its box out of sight", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "its box out of sight");
    await page.waitFor(arrived("session"));
    await page.eval("window.box = document.querySelector('#session .chat-footer textarea'); window.button = document.querySelector('#session .chat-footer button')");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('session').open && !window.button.getClientRects().length"); // its closing slide over
    const failure = "document.querySelector('#status .status-line.bad[data-key=said] .status-text')?.textContent";
    const notice = "document.querySelector('#status .status-line[data-key=said-notice] .status-text')?.textContent";
    const notes = "document.querySelectorAll('.said-note').length";
    // Its box in the closed panel: a note held until taken away is said on the status line, and taken away from there.
    await page.eval(`import("/pieces.js").then((m) => { window.unsay = m.sayUnderBox(window.box, "Waiting for the microphone", { ms: 0 }); })`);
    await page.waitFor(`${notice} === 'Waiting for the microphone'`);
    assert.equal(await page.eval<number>(notes), 0, "nothing under the box no one sees");
    await page.eval("window.unsay()");
    await page.waitFor(`${notice} === undefined`);
    // A failure under a button of the closed panel.
    await page.eval(`import("/server.js").then((m) => m.run(Promise.reject(new Error("failed in a closed window")), undefined, window.button))`);
    await page.waitFor(`${failure} === 'failed in a closed window'`);
    // Under an inert element (a bubble on its way out).
    await page.eval(`import("/server.js").then((m) => { const card = document.querySelector('.pv-card'); card.inert = true; window.inertCard = card; m.run(Promise.reject(new Error("failed under an inert card")), undefined, card); })`);
    await page.waitFor(`${failure} === 'failed under an inert card'`);
    await page.eval("window.inertCard.inert = false");
    // Not copied from an element a redraw took away.
    await page.eval(`(() => { navigator.clipboard.writeText = async () => { throw new Error("the clipboard is busy"); }; return import("/pieces.js").then((m) => m.copy("du -sh", document.createElement("pre"))); })()`);
    await page.waitFor(`${failure} === 'Not copied: the clipboard is busy'`);
    assert.equal(await page.eval<number>(notes), 0, "never a note no one sees");
    // Its × held the focus: the focus goes to the status bar, not to the page's end.
    await page.eval("(() => { const x = document.querySelector('#status .status-line[data-key=said] .status-x'); x.focus(); x.click(); })()");
    await page.waitFor(`${failure} === undefined`);
    assert.equal(await page.eval<string>("document.activeElement?.id"), "status");
  });

  it("shows again a failure that still stands once the one said over it is taken back, and not one taken back or dismissed", async () => {
    const page = await open();
    const failure = "(document.querySelector('#status .status-line[data-key=said] .status-text')?.textContent ?? null)";
    await page.eval(`import("/pieces.js").then((m) => { window.undo = {}; window.say = (text) => (window.undo[text] = m.report(text)); })`);
    const say = async (text: string) => {
      await page.eval(`void window.say(${JSON.stringify(text)})`);
      await page.waitFor(`${failure} === ${JSON.stringify(text)}`);
    };
    const undo = (text: string) => page.eval(`window.undo[${JSON.stringify(text)}]()`);
    await say("a draft is not kept");
    await say("a review is not kept");
    await undo("a review is not kept");
    await page.waitFor(`${failure} === 'a draft is not kept'`);
    await undo("a review is not kept"); // once only
    await undo("a draft is not kept");
    await page.waitFor(`${failure} === null`);
    // Taken back under the other.
    await say("a draft is not kept");
    await say("a review is not kept");
    await undo("a draft is not kept");
    await undo("a review is not kept");
    await page.waitFor(`${failure} === null`);
    // Dismissed, then another said.
    await say("a draft is not kept");
    await page.click("#status .status-line[data-key=said] .status-x");
    await page.waitFor(`${failure} === null`);
    await say("a review is not kept");
    await undo("a review is not kept");
    await page.waitFor(`${failure} === null`);
    // Many in a row: only the one before is remembered.
    for (const text of ["first", "second", "third"]) await say(text);
    await undo("third");
    await page.waitFor(`${failure} === 'second'`);
    await undo("second");
    await page.waitFor(`${failure} === null`);
  });

  it("keeps a note under its element when a redraw moves it, and takes it away when a redraw removes it", async () => {
    const page = await open();
    const drawn = await page.eval<string[]>(`Promise.all([import("/dom.js"), import("/pieces.js")]).then(([d, p]) => {
      const root = d.h("div", {});
      document.body.append(root);
      const row = (key) => d.h("div", { "data-key": key }, key);
      d.patch(root, row("a"), row("b"));
      p.noteAfter(root.firstElementChild, "about a", { bad: false, ms: 0 });
      const texts = () => [...root.children].map((n) => n.textContent).join("|");
      d.patch(root, row("b"), row("a"));
      const moved = texts();
      d.patch(root, row("b"));
      const removed = texts();
      root.remove();
      return [moved, removed];
    })`);
    assert.deepEqual(drawn, ["b|a|about a", "b"]);
  });

  it("reads out a confirmation and a note through the page's one live region, never through nodes born with a role", async () => {
    const page = await open();
    await page.eval(`import("/pieces.js").then((m) => m.sayIn(document.querySelector('.pv-card'), "Copied"))`);
    await page.waitFor("document.querySelector('body > #said-aloud[aria-live=polite]')?.textContent === 'Copied'");
    assert.equal(await page.eval<boolean>("document.querySelector('.pv-card > .said').hasAttribute('role')"), false);
    await page.eval(`import("/pieces.js").then((m) => m.noteAfter(document.querySelector('.pv-card'), "Left out: 2 images", { bad: false }))`);
    await page.waitFor("document.getElementById('said-aloud').textContent === 'Left out: 2 images'");
    assert.equal(await page.eval<boolean>("document.querySelector('.pv-card + .said-note').hasAttribute('role')"), false);
    assert.equal(await page.eval<number>("document.querySelectorAll('#said-aloud').length"), 1, "one region, kept");
  });

  it("still marks and reads out once a window rebuilt whole took the live region with it", async () => {
    const page = await open();
    await openResultOf(page, "Three pay button variants");
    const title = "document.querySelector('#result .dhead h3')";
    await page.eval(`import("/pieces.js").then((m) => m.sayIn(${title}, "Copied"))`);
    await page.waitFor("document.querySelector('#result > #said-aloud')?.textContent === 'Copied'");
    await page.eval(`location.hash = "#r=${store.listResults().find((r) => r.title === "Checkout: before and after")?.id}"`);
    await page.waitFor(`${title}.textContent === 'Checkout: before and after' && !document.getElementById('said-aloud')`);
    await page.eval(`import("/pieces.js").then((m) => m.sayIn(${title}, "Copied again"))`);
    await page.waitFor(`${title}.querySelector('.said')?.textContent === 'Copied again'`);
    await page.waitFor("document.querySelector('#result > #said-aloud[aria-live=polite]')?.textContent === 'Copied again'");
    await page.waitFor(`!${title}.querySelector('.said')`); // the mark still goes
    assert.equal(await page.eval<number>("document.querySelectorAll('#said-aloud').length"), 1);
    await page.press("Escape");
  });

  it("reads out a text only once a hidden tab draws it, and empties the region from then", async () => {
    const page = await open();
    const timers = await page.eval<number[]>(`import("/pieces.js").then((m) => {
      const frames = [];
      const delays = [];
      const [raf, timeout] = [window.requestAnimationFrame, window.setTimeout];
      window.requestAnimationFrame = (fn) => (frames.push(fn), 1);
      window.setTimeout = (fn, ms, ...rest) => (delays.push(ms), timeout(fn, ms, ...rest));
      try {
        m.sayAloud("Copied while hidden");
        const before = delays.length;
        frames.forEach((fn) => fn(0));
        return [before, delays.length, document.getElementById('said-aloud').textContent === "Copied while hidden" ? 1 : 0];
      } finally {
        [window.requestAnimationFrame, window.setTimeout] = [raf, timeout];
      }
    })`);
    assert.deepEqual(timers, [0, 1, 1], "no clearing is timed before the text is written, one after");
  });

  it("takes one of a repeated line's count away at each of its sayers' end, and the line at the last", async () => {
    const page = await open();
    const failure = "document.querySelector('#status .status-line.bad[data-key=said]')";
    await page.eval(`import("/pieces.js").then((m) => { window.untell = [m.sayAt(null, "Waiting for the speech engine"), m.sayAt(null, "Waiting for the speech engine")]; })`);
    await page.waitFor(`${failure}?.textContent === 'Waiting for the speech engine (2 times)'`);
    await page.eval("window.untell[0](); window.untell[0]()");
    await page.waitFor(`${failure}?.textContent === 'Waiting for the speech engine'`);
    await page.eval("window.untell[1]()");
    await page.waitFor(`!${failure}`);
  });

  it("says a failure behind a window on top in that window: its own status line, else one drawn at its top", async () => {
    const page = await touchPanel();
    const card = "document.querySelector('.pv-card')";
    // The desk's card behind the panel is laid out, but out of sight.
    await page.eval(`import("/pieces.js").then((m) => m.sayAt(${card}, "Not dismissed: behind the panel"))`);
    await page.waitFor(`${said("#session .chat-footer")}?.textContent === 'Not dismissed: behind the panel'`);
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note').length"), 0, "never a note under the card no one sees");
    assert.equal(await page.eval<number>("document.querySelectorAll('#session .status-line').length"), 1, "the panel's own line, not a second one over it");
    await page.click("#session .status-line[data-key^=said] .status-x");
    await page.waitFor(`!${said("#session")}`);
    await page.press("Escape");
    await page.waitFor("!document.getElementById('session').open");
    // A window that draws no status line of its own gets one at its top while something is said.
    await openResultOf(page, "Three pay button variants");
    assert.equal(await page.eval<boolean>("!!document.querySelector('.status-over')"), false, "nothing said: no line");
    await page.eval(`import("/pieces.js").then((m) => m.sayAt(${card}, "Not dismissed: behind the result"))`);
    await page.waitFor(`${said("#result > .dhead + .status-over")}?.textContent === 'Not dismissed: behind the result'`);
    const shown = await page.eval<{ top: number; head: number; seen: boolean }>(`(() => {
      const line = ${said("#result .status-over")}.getBoundingClientRect();
      const at = document.elementFromPoint(line.x + 4, line.y + line.height / 2);
      return { top: line.top, head: document.querySelector('#result .dhead').getBoundingClientRect().bottom, seen: !!at?.closest('.status-over') };
    })()`);
    assert.ok(shown.seen && shown.top >= shown.head - 1, `under the window's head, in sight (${JSON.stringify(shown)})`);
    await page.click("#result .status-over .status-x");
    await page.waitFor("!document.querySelector('.status-over')");
    await page.eval(`import("/pieces.js").then((m) => m.report("Could not refresh: behind the result"))`);
    await page.waitFor(`${said("#result .status-over")}?.textContent === 'Could not refresh: behind the result'`);
    // Closed, it leaves the window with it; the status bar still says it.
    await page.press("Escape");
    await page.waitFor("!document.getElementById('result').open && !document.querySelector('.status-over')");
    assert.equal(await page.eval<string>(`${said("#status")}?.textContent`), "Could not refresh: behind the result");
    await page.click("#status .status-line[data-key^=said] .status-x");
  });

  it("says a failure in the window opened last, though the page lists it first: a result over the panel", async () => {
    const page = await open();
    await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .chat-footer .answer > .compose')`);
    await openResultOf(page, "Three pay button variants");
    assert.equal(await page.eval<boolean>("document.getElementById('session').open"), true, "the panel stays open under the result");
    const box = "document.querySelector('#session .chat-footer .answer > .compose')";
    await page.eval(`import("/pieces.js").then((m) => { m.sayAt(${box}, "Not sent: behind the result"); m.sayAloud("Read out over the result"); })`);
    await page.waitFor(`${said("#result > .dhead + .status-over")}?.textContent === 'Not sent: behind the result'`);
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note').length"), 0, "never a note under the panel's box, which the result covers");
    // The panel draws the line too once its redraw is due (PANEL_REST_MS after its scroll), as the status bar does.
    assert.equal(await page.eval<boolean>("document.getElementById('result').matches(':modal')"), true, "the windows it covers lie under the result's backdrop");
    assert.equal(await page.eval<boolean>("!!document.querySelector('#result > #said-aloud')"), true, "read out from the window on top");
    await page.press("Escape");
    await page.waitFor(`!document.getElementById('result').open && ${said("#session .chat-footer")}?.textContent === 'Not sent: behind the result'`);
    await page.click("#session .status-line[data-key^=said] .status-x");
    await page.waitFor(`!${said("#session")}`);
    await page.press("Escape");
  });

  it("moves the status line with the window's tab: over the card at the window's top, back in the conversation's foot, one at a time", async () => {
    const page = await open(800, 900);
    await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .chat-footer')`);
    await page.eval(`import("/pieces.js").then((m) => m.report("Could not refresh: the panel changes view"))`);
    await page.waitFor(`${said("#session .chat-footer")}?.textContent === 'Could not refresh: the panel changes view'`);
    // Checked in the click's own task, before any other redraw of the page could put the line right.
    const linesAfter = (tab: string) =>
      page.eval<string[]>(`(() => { document.querySelector("#session .ptab[data-tab='${tab}']").click(); return [...document.querySelectorAll('#session .status-line[data-key^=said]')].filter((l) => l.checkVisibility()).map((l) => l.parentElement.className); })()`);
    assert.deepEqual(await linesAfter("card"), ["status-over"], "the card: the line over it");
    assert.deepEqual(await linesAfter("conversation"), ["chat-footer"], "the conversation again: its own line, not a second one");
    await page.click("#session .status-line[data-key^=said] .status-x");
    await page.waitFor(`!${said("#session")} && !${said("#status")}`);
    await page.press("Escape");
  });

  it("reconnects at a tap: its icon turns while it tries, says in place when the desk is still away, and leaves once the page has caught up", async () => {
    const page = await browser.newPage(1400, 900);
    pages.push(page);
    // Only Reconnect asks: the poll's 1.5 s tick is put off for the test.
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "const tick = window.setInterval; window.setInterval = (f, ms, ...a) => tick(f, ms === 1500 ? 600000 : ms, ...a);" });
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.eval(`(() => {
      window.realFetch = window.fetch;
      window.away = true;
      window.fetch = (url, init) => String(url) === "/api/state" && window.away ? new Promise((_, no) => setTimeout(() => no(new TypeError("Failed to fetch")), 300)) : window.realFetch(url, init);
    })()`);
    await fetchNow(page);
    const line = "document.querySelector('#status .offline')";
    const button = `${line}?.querySelector('.reconnect')`;
    await page.waitFor(`${button}?.textContent === 'Reconnect'`);
    await page.click("#status .offline .reconnect");
    await page.waitFor(`${button}?.getAttribute('aria-busy') === 'true'`);
    assert.equal(await page.eval<string>(`${button}.textContent`), "Reconnecting…");
    assert.equal(await page.eval<string>(`getComputedStyle(${button}.querySelector('svg')).animationName`), "spin", "its icon turns");
    await page.waitFor(`${line}?.querySelector('.reconnect-still')?.textContent === 'Still offline' && !${button}.hasAttribute('aria-busy')`);
    assert.equal(await page.eval<string>(`${button}.textContent`), "Reconnect", "settled back, ready to try again");
    await page.waitFor(`!${line}.querySelector('.reconnect-still')`, 6000);

    store.upsertSession({ id: "back-again", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "caught up after reconnecting", state: "working" });
    // Back at the press itself: the stream tells the page of the change above, and a refresh that ran on it after
    // the desk was back would catch up before Reconnect, taking its button away.
    await page.eval(`document.addEventListener("click", (e) => e.target.closest(".reconnect") && (window.away = false), { capture: true, once: true })`);
    await page.click("#status .offline .reconnect");
    await page.waitFor(`!${line} && [...document.querySelectorAll('.pv-ses')].some((c) => c.textContent.includes('caught up after reconnecting'))`);
    await page.waitFor("document.activeElement?.id === 'status'"); // the focus Reconnect held stays in the status bar, once its turn ends
    store.updateSession("back-again", (s) => ({ ...s, state: "ended" }));
  });
});
