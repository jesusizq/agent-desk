// The page in a real headless Chrome, over the demo store: the board's redraws, on a quiet desk and a busy one.
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { Store } from "../src/store/store.ts";
import { arrived, base, browser, DRAWN, open, openCard, openPhone, openWindowMenu, ownDesk, pages, pickQuestion, setupPage, showOnBoard, SKIP, STILL, store, toCard, toConversation, underFinger, withBoards } from "./page-harness.ts";
import { procInfo } from "../src/core/proc.ts";
import { serve, tempHome } from "./helpers.ts";
import { type Page } from "./browser.ts";

/** Two animation frames: what the last redraw asked for has been drawn. */
const frames = (page: Page) => page.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");

describe("page: a quiet desk and its redraws", SKIP, () => {
  setupPage();

  describe("the desk when nothing needs the developer", () => {
    let quiet: Store;
    let quietBase: string;
    let closeQuiet: () => Promise<void>;
    before(async () => {
      const home = path.join(tempHome(), "store");
      execFileSync(process.execPath, [path.join(import.meta.dirname, "../scripts/demo.ts"), home]);
      quiet = new Store(home);
      for (const q of quiet.listQuestions()) if (q.status === "open") quiet.dismiss(q.id);
      for (const r of quiet.listResults()) if (!r.seenAt) quiet.markResultSeen(r.id);
      for (const r of quiet.listReviews()) if (!r.closedAt) quiet.closeReview(r.id);
      ({ base: quietBase, close: closeQuiet } = await serve(quiet));
    });
    after(() => closeQuiet?.());

    it("moves nothing for a developer who prefers reduced motion", async () => {
      const page = await browser.newPage(1440, 900);
      pages.push(page);
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await page.goto(quietBase + "/");
      await page.waitFor(`${DRAWN} && !document.querySelector('.next')`);
      quiet.ask({ sessionId: "demo-pagos", kind: "question", text: "Shall I start stripe listen again?", options: ["Yes", "No"] });
      await page.waitFor("document.querySelector('.next')");
      assert.equal(await page.eval<number>("document.getAnimations().filter((a) => a.id === 'motion').length"), 0);
    });
  });

  describe("redraws change only what changed, and lists move on their own cards", () => {
    it("keeps the focused session, the selected text and every node through new data and the 30 s tick", async () => {
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      // The page's 30 s tick runs every 200 ms here.
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "const tick = window.setInterval; window.setInterval = (f, ms, ...a) => tick(f, ms === 30000 ? 200 : ms, ...a);" });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      // A project's sessions go latest changed first: the one changed here is its project's first already, so nothing moves.
      const sid = await page.eval<string>(`(() => {
        window.removed = 0;
        new MutationObserver((ms) => { for (const m of ms) removed += m.removedNodes.length; }).observe(document.getElementById('view'), { childList: true, subtree: true });
        const text = document.querySelector('.next .qtext').firstChild;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 12);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        window.chip = document.querySelector('.pv-off-p .pv-ses');
        chip.focus();
        window.selected = getSelection().toString();
        return chip.dataset.key.slice('ses-'.length);
      })()`);
      const title = store.listSessions().find((s) => s.id === sid)?.title;
      assert.ok(title, `the session ${sid} has a title`);
      await new Promise((r) => setTimeout(r, 600)); // three ticks
      store.updateSession(sid, (s) => ({ ...s, title: `${title}, renamed` }));
      try {
        await page.waitFor("window.chip.textContent.includes('renamed')");
        assert.deepEqual(
          await page.eval(`({ same: chip === document.querySelector('.pv-ses[data-key="ses-${sid}"]'), focused: document.activeElement === chip, selection: getSelection().toString() === selected, removed })`),
          { same: true, focused: true, selection: true, removed: 0 },
        );
      } finally {
        store.updateSession(sid, (s) => ({ ...s, title }));
      }
    });

    it("animates a question arriving on its session's card, inside Waiting on you, and a click meanwhile still lands", async () => {
      const page = await open();
      await page.send("Animation.enable");
      await page.send("Animation.setPlaybackRate", { playbackRate: 0.05 }); // the motion lasts seconds: the click falls inside it
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Arriving while you click?" });
      try {
        const card = "[...document.querySelectorAll('.pv-need')].find((r) => r.textContent.includes('Arriving while you click?'))?.closest('.pv-card')";
        await page.waitFor(`${card}?.getAnimations().some((a) => a.id === 'motion')`);
        assert.equal(await page.eval<boolean>("!!document.activeViewTransition"), false, "no picture of the page is taken");
        assert.equal(await page.eval<boolean>(`${card}.closest('.pv-col[data-column="Waiting"]') !== null`), true);
        await page.click(".pv-ses", "checkout redesign");
        await page.waitFor("document.getElementById('session').open");
        await page.press("Escape");
      } finally {
        await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
        store.dismiss(asked.id);
      }
    });

    it("shows an answer sent from the desk on its card, then brings the next question up in its place", async () => {
      store.upsertSession({ id: "resolving", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "resolving a question", state: "waiting" });
      const stop = store.listen("resolving");
      store.ask({ sessionId: "resolving", kind: "question", text: "Answered from the desk?", options: ["Yes", "No"] });
      try {
        const page = await open();
        await pickQuestion(page, "resolving a question", "Answered from the desk?");
        await page.waitFor(`document.querySelector('.next textarea') && ${STILL}`);
        await page.eval("window.left = 0; new MutationObserver((ms) => { for (const m of ms) if (m.attributeName === 'data-leaving') left++; }).observe(document.getElementById('view'), { attributes: true, subtree: true })");
        await page.click(".next .opts button", "Yes");
        await page.waitFor("document.querySelector('.next.resolved')?.textContent.includes('Answered')");
        assert.match(await page.eval<string>("document.querySelector('.next.resolved .resolved-line').textContent"), /Answered\s*Yes/);
        await page.waitFor("!document.querySelector('.next.resolved') && !document.querySelector('[data-leaving]')", 5000);
        assert.ok((await page.eval<number>("left")) >= 1, "the answered card folded away");
        assert.doesNotMatch(await page.eval<string>("document.querySelector('.next').textContent"), /Answered from the desk/);
      } finally {
        stop();
      }
    });

    it("opens a picked question in its session's card and closes the one open before in place, nothing left over the new one", async () => {
      // A desk of its own: what earlier tests leave open on the shared desk would decide which question is open first.
      await ownDesk(async (page) => {
        await page.waitFor(STILL);
        // Picked over its session's window, frozen mid-way: the one card open is the picked one, which nothing covers; the one open before folds away.
        const midway = async (session: string, text: string) => {
          await page.click(".pv-ses", session);
          await page.waitFor(arrived("session"));
          return page.eval<Record<string, boolean>>(`(async () => {
            const old = document.querySelector('.next').dataset.key;
            const ends = (a) => a.effect?.getComputedTiming().iterations !== Infinity;
            await ${showOnBoard(session, text)};
            for (const a of document.getAnimations().filter(ends)) (a.pause(), (a.currentTime = 140));
            const next = document.querySelector('.next:not([data-leaving])');
            const box = next.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 12);
            const back = document.querySelector('.pv-card[data-key="' + old + '"]:not([data-leaving])');
            const seen = { one: document.querySelectorAll('.next:not([data-leaving])').length === 1, picked: next.textContent.includes(${JSON.stringify(session)}), oldClosed: !!back && !back.matches('.next'), newOnTop: !!hit?.closest('.next:not([data-leaving])') };
            for (const a of document.getAnimations().filter(ends)) a.finish();
            return seen;
          })()`);
        };
        const clean = { one: true, picked: true, oldClosed: true, newOnTop: true };
        assert.deepEqual(await midway("checkout redesign", "Shall I delete the 4 agent worktrees"), clean, "picked");
        assert.deepEqual(await midway("VAT rounding", "Should VAT be rounded"), clean, "and back");
      });
    });

    it("answered with Ctrl+Enter, the next question's box takes the next key once its card is up", async () => {
      store.upsertSession({ id: "keys", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "answering with the keys", state: "waiting" });
      store.ask({ sessionId: "keys", kind: "question", text: "Answered with the keys?", options: ["Yes", "No"] });
      // Every waiting session listens, so whichever question comes next has a box that takes text.
      const stops = [...new Set(store.openQuestions().map((q) => q.sessionId))].map((id) => store.listen(id));
      try {
        const page = await open();
        await pickQuestion(page, "answering with the keys", "Answered with the keys?");
        await page.waitFor(`document.querySelector('.next textarea:not([readonly])') && ${STILL}`);
        await page.click(".next textarea");
        await page.type("Yes, with the keys");
        for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
        await page.waitFor("document.querySelector('.next.resolved')");
        await page.waitFor("!document.querySelector('.next.resolved') && document.activeElement?.matches('.next:not([data-leaving]) textarea')", 5000);
        await page.type("x");
        const box = "document.querySelector('.next:not([data-leaving]) textarea')";
        assert.equal(await page.eval<string>(`${box}.value`), "x", "the key landed in the next question's box");
        await page.eval(`(() => { const b = ${box}; b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true })); })()`); // no draft left for the other tests
      } finally {
        for (const stop of stops) stop();
      }
    });

    it("chimes for a new question once a click unlocked the sound, which sleeps between chimes", async () => {
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: "window.contexts = []; window.notes = 0; const A = AudioContext; window.AudioContext = class extends A { constructor() { super(); contexts.push(this); } createOscillator() { notes++; return super.createOscillator(); } };",
      });
      await page.goto(base + "/");
      await page.waitFor("document.querySelector('.next')");
      const sound = "contexts[0]";
      await page.click(".pv-ch");
      await page.waitFor(`contexts.length === 1 && ${sound}.state === 'suspended'`); // made running by the click, then asleep
      await page.click(".pv-ch");
      const before = await page.eval<number>(`${sound}.currentTime`);
      const asked = store.ask({ sessionId: "demo-pagos", kind: "question", text: "Does the chime sound?" });
      try {
        await page.waitFor(`notes === 2 && ${sound}.state === 'running'`, 5000);
        await page.waitFor(`${sound}.state === 'suspended'`, 5000);
        assert.equal(await page.eval<number>("contexts.length"), 1, "one context for the page");
        assert.ok((await page.eval<number>(`${sound}.currentTime`)) > before + 0.3, "it played the two notes, then went back to sleep");
      } finally {
        store.dismiss(asked.id);
      }
    });

    it("slides the context bar to its new width, and keeps a control's confirmation through a redraw", async () => {
      // This test's own process stands for the session's: the End button is clicked once only, so it never ends it.
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      store.upsertSession({ id: "confirming", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "confirming a control", process: { pid: process.pid, start: own.start, ancestors: [] } });
      store.mergeMetrics({ sessionId: "confirming", contextPercent: 30 });
      try {
        const page = await open();
        await page.click(".pv-ses", "confirming a control");
        await page.waitFor("document.querySelector('#session .mini i')");
        await page.eval("window.bar = document.querySelector('#session .mini i')");
        store.mergeMetrics({ sessionId: "confirming", contextPercent: 85 });
        await page.waitFor("document.querySelector('#session .mini.warn')");
        assert.equal(await page.eval<boolean>("bar === document.querySelector('#session .mini i')"), true, "the same bar");
        assert.equal(await page.eval<boolean>("bar.getAnimations().some((a) => a.transitionProperty === 'width')"), true, "its width slides");
        // End session, in the window's ⋯: the menu stays open through the redraw, and so does the question.
        await openWindowMenu(page);
        await page.click("#session .danger");
        const armed = await page.eval<string>("document.querySelector('#session .danger').innerText");
        assert.notEqual(armed, "End session", "the first click asks for a second");
        store.mergeMetrics({ sessionId: "confirming", contextPercent: 60 });
        await page.waitFor("!document.querySelector('#session .mini.warn')");
        assert.equal(await page.eval<string>("document.querySelector('#session .danger').innerText"), armed, "still asking after the redraw");
        await page.press("Escape");
      } finally {
        store.updateSession("confirming", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("asks for the state one fetch at a time over a slow link, however often it changes, and shows the latest", async () => {
      store.upsertSession({ id: "flight", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "flight 0", state: "waiting" });
      try {
        const page = await open();
        await page.waitFor("[...document.querySelectorAll('.pv-ses')].some((c) => c.textContent.includes('flight 0'))");
        // Each state takes 1.5 s to arrive, as 600 KB do over a weak mobile link.
        await page.eval(`(() => { const real = window.fetch; const c = (window.stateFetches = { now: 0, most: 0, total: 0 }); window.fetch = (url, init) => { if (String(url) !== '/api/state') return real(url, init); c.now++; c.total++; c.most = Math.max(c.most, c.now); return new Promise((r) => setTimeout(r, 1500)).then(() => real(url, init)).finally(() => c.now--); }; })()`);
        for (let i = 1; i <= 6; i++) {
          store.updateSession("flight", (x) => ({ ...x, title: `flight ${i}` }));
          await new Promise((r) => setTimeout(r, 300));
        }
        await page.waitFor("[...document.querySelectorAll('.pv-ses')].some((c) => c.textContent.includes('flight 6'))", 15_000);
        const counts = await page.eval<{ most: number; total: number }>("window.stateFetches");
        assert.equal(counts.most, 1, "never two at once: they would share the link and neither arrive");
        assert.ok(counts.total <= 4, `what changed meanwhile asked once after each, not once per change: ${counts.total} fetches`);
        assert.equal(await page.eval<boolean>("document.documentElement.classList.contains('offline') || !!document.querySelector('#status .offline')"), false, "slow is not offline");
      } finally {
        store.updateSession("flight", (x) => ({ ...x, state: "ended" }));
      }
    });

    it("makes the shell command a waiting session asks for runnable in its own reply only: a double click shows it whole with Run and Cancel, and only Run, after a moment, sends it", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      // As a session wrote one: quotes, backticks, && and backslashes, longer than a line of the conversation.
      const run = "! cd /home/demo/Projects/web-shop && f=.claude/skills/db-migrate/SKILL.md && sed -i 's#^5\\. Run `cd client && npm run migration:run`#5. Run `cd client \\&\\& APP_MIGRATING=true npm run migration:run`#' \"$f\" && git diff -- \"$f\"";
      const reply = `Run:\n\n\`\`\`\n! ls\n\`\`\`\n\nthen:\n\n\`\`\`\n${run}\n\`\`\``;
      const at = new Date().toISOString();
      store.upsertSession({ id: "asks-run", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks to run a command", state: "waiting", lastMessage: { text: reply, at }, process: { pid: process.pid, start: own.start, ancestors: [] }, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] } });
      store.addMessage({ sessionId: "asks-run", from: "session", text: reply });
      // The same line in what the developer, another session and the session between its tool calls wrote
      // after it: only the session's reply asks to run it.
      store.addMessage({ sessionId: "asks-run", from: "developer", text: `Mine:\n\n\`\`\`\n${run}\n\`\`\``, via: "desk" });
      store.addMessage({ sessionId: "asks-run", from: "peer", sender: "api-review", text: `Theirs:\n\n\`\`\`\n${run}\n\`\`\`` });
      store.addMessage({ sessionId: "asks-run", from: "session", text: `A step:\n\n\`\`\`\n${run}\n\`\`\``, step: true });
      try {
        const page = await open();
        await page.click(".pv-ses", "asks to run a command");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor("document.querySelectorAll('#session .conversation pre[data-copy]').length === 5");
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run').length"), 0, "none stored: every block only copies");

        store.updateSession("asks-run", (s) => ({ ...s, shellSuggestion: { text: run, at } }));
        const block = "#session .conversation .msg.from-session .shell-run:not(.blocked)";
        const why = "document.querySelector('#session .shell-run.blocked .shell-why')?.textContent";
        await page.waitFor(`document.querySelector('${block}')`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run').length"), 1);
        assert.equal(await page.eval<string>(`document.querySelector('${block} .shell-cmd').textContent`), run, "the block itself, its command shown");
        assert.equal(await page.eval<string>(`document.querySelector('${block} .shell-foot').innerText`), "Run in its terminal…\nor double-click the command", "what runs it said under it");
        assert.deepEqual(
          await page.eval<[string, string][]>("[...document.querySelectorAll('#session .conversation pre[data-copy]')].map((b) => [b.closest('.msg').className, b.textContent])"),
          [["msg from-session", "! ls"], ["msg from-developer sent", run], ["msg from-peer", run], ["msg from-session step", run]],
          "the other block, and the line where the developer, a peer or a step wrote it, only copy",
        );
        await page.eval(`(() => { window.sentKeys = []; const real = window.fetch; window.fetch = (route, init) => String(route).endsWith('/keys') ? (window.sentKeys.push(JSON.parse(init.body)), Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))) : real(route, init); })()`);
        const confirming = `document.querySelector('${block}.confirming')`;
        const go = `${confirming}?.querySelector('[data-key=shell-go]')`;

        await page.grant(base, ["clipboardReadWrite", "clipboardSanitizedWrite"]);
        await page.click(`${block} .shell-cmd`);
        await page.waitFor(`document.querySelector('${block} .shell-cmd > .said')?.textContent === 'Copied'`);
        assert.equal(await page.eval<string>("navigator.clipboard.readText()"), run, "the command alone, not what the block says over it");
        await new Promise((r) => setTimeout(r, 700));
        assert.equal(await page.eval<boolean>(`!!${confirming}`), false, "one click only copies it");

        const opened = await page.click(`${block} .shell-cmd`, "", 2);
        await page.waitFor(confirming);
        assert.equal(await page.eval<string>(`${confirming}.querySelector('.shell-ask').textContent`), "Run this line in the session's terminal? Its ! prefix runs it in the shell, outside the session's permissions: read all of it first.");
        const shown = await page.eval<{ text: string; cut: boolean }>(`(() => { const p = ${confirming}.querySelector('.shell-cmd'); return { text: p.textContent, cut: p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight }; })()`);
        assert.deepEqual(shown, { text: run, cut: false }, "the command whole, nothing cut off");
        assert.equal(await page.eval<boolean>(`${go}.disabled`), true, "Run waits a moment: the clicks that opened it cannot press it");
        assert.equal(await page.eval<string>("document.activeElement?.dataset.key"), "shell-cancel", "the keys are on Cancel");
        const [x, y] = await page.centre(go);
        await page.clickAt(x, y, 1, { at: opened + 200, first: 3 });
        await page.click(`${block} [data-key=shell-cancel]`);
        await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);
        assert.deepEqual(await page.eval<unknown[]>("window.sentKeys"), [], "a click at once on Run, then Cancel: nothing sent");

        // A page busy longer than the hold runs the opening click late: Run is held from when the confirmation
        // shows, so a click made before it showed, though stamped more than the hold after the opener, finds Run inert.
        const [ox, oy] = await page.centre(`document.querySelector('${block} [data-key=shell]')`);
        const stalled = page.eval("(() => { const end = performance.now() + 1500; while (performance.now() < end); })()");
        await new Promise((r) => setTimeout(r, 100));
        const opener = await page.clickAt(ox, oy);
        await page.clickAt(x, y, 1, { at: opener + 1200 });
        await stalled;
        await page.waitFor(`${confirming} || window.sentKeys.length`);
        await frames(page);
        assert.deepEqual(await page.eval<unknown[]>("window.sentKeys"), [], "a click made before the confirmation showed: nothing sent");
        await page.click(`${block} [data-key=shell-cancel]`);
        await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);

        // Busy after the opening click's handler instead (a later listener of the same click), past the hold: Run is held
        // from when the confirmation was drawn, so a click made while it was not, run once Run is free, does not press it.
        await page.eval("window.addEventListener('click', () => { const end = performance.now() + 2000; while (performance.now() < end); }, { once: true })");
        const [bx, by] = await page.centre(`document.querySelector('${block} [data-key=shell]')`);
        const late = await page.clickAt(bx, by);
        await page.waitFor(`${go} && !${go}.disabled`);
        await page.clickAt(x, y, 1, { at: late + 1500 });
        await frames(page);
        assert.deepEqual(await page.eval<unknown[]>("window.sentKeys"), [], "a click made while the confirmation was being drawn: nothing sent");
        await page.click(`${block} [data-key=shell-cancel]`);
        await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);

        // A page busy between the clicks (a redraw) runs the second one late: still a double click, by when each was made.
        const [cx, cy] = await page.centre(`document.querySelector('${block} .shell-cmd')`);
        const firstAt = await page.clickAt(cx, cy);
        await page.waitFor(`document.querySelector('${block} .shell-cmd > .said')?.textContent === 'Copied'`);
        const busy = page.eval("(() => { const end = performance.now() + 1000; while (performance.now() < end); })()");
        await new Promise((r) => setTimeout(r, 100));
        await page.clickAt(cx, cy, 1, { at: firstAt + 70, first: 2 });
        await busy;
        await page.waitFor(confirming);
        await page.click(`${block} [data-key=shell-cancel]`);
        await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);

        // Its timers fire early (a real one can by up to 1 ms): Run is still freed when the hold is over, with no other redraw.
        await page.eval("(() => { const real = window.setTimeout; window.realSetTimeout = real; window.setTimeout = (f, ms = 0, ...a) => real(f, Math.max(0, ms - 300), ...a); })()");
        const asked = await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(`${go} && !${go}.disabled`);
        await page.eval("window.setTimeout = window.realSetTimeout");
        // A click stamped while Run waited, which reaches the page only once Run is free (as a busy page runs it), does not press it.
        const [gx, gy] = await page.centre(go);
        await page.clickAt(gx, gy, 1, { at: asked + 300 });
        await page.click(`${block} [data-key=shell-go]`);
        await page.waitFor("window.sentKeys.length === 1");
        assert.deepEqual(await page.eval<unknown[]>("window.sentKeys"), [{ action: "shell", command: run }]);
        const sentAt = new Date().toISOString();
        store.updateSession("asks-run", ({ shellSuggestion: _sent, ...s }) => ({ ...s, deskSent: { shell: { text: run, at: sentAt } } })); // as the server does once it typed it
        await page.waitFor(`document.querySelector('${block} .shell-fired.sent')`);
        assert.equal(await page.eval<string>(`document.querySelector('${block} .shell-fired').textContent`), "Sent", "it shows it was sent after the command was dropped");
        const mark = "document.querySelector('#session .conversation .msg.from-session .shell-sent .sent-mark')";
        await page.waitFor(mark, 6000);
        assert.match(await page.eval<string>(`${mark}.textContent`), /^Sent \d\d:\d\d$/, "then the block keeps a mark, so it is not sent twice");
        assert.equal(await page.eval<string>(`${mark}.previousElementSibling.textContent`), run, "on the block it sent");
        store.updateSession("asks-run", (s) => ({ ...s, turnEndedAt: new Date(Date.parse(sentAt) + 1000).toISOString() }));
        await page.waitFor(`!${mark}`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .conversation pre[data-copy]').length"), 5, "a turn ended after it: a block again");

        const later = new Date(Date.parse(sentAt) + 2000).toISOString();
        store.updateSession("asks-run", (s) => ({ ...s, shellSuggestion: { text: run, at: later } }));
        await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(confirming);
        // Asked again, even the same line: what was confirmed is not, until confirmed again.
        store.updateSession("asks-run", (s) => ({ ...s, shellSuggestion: { text: run, at: new Date(Date.parse(later) + 1000).toISOString() } }));
        await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);

        await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(confirming);
        await page.press("Escape");
        await page.waitFor("!document.getElementById('session').open");
        await page.click(".pv-ses", "asks to run a command");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`document.querySelector('${block}')`);
        assert.equal(await page.eval<boolean>(`!!${confirming}`), false, "a window opened again starts with no confirmation open");
        const shownSession = (id: string) => `document.querySelector('#session .session-body')?.dataset.session === '${id}'`;
        const other = store.listSessions().find((s) => s.id !== "asks-run" && s.state !== "ended")?.id ?? "";
        await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(confirming);
        await page.eval(`location.hash = '#s=${other}'`);
        await page.waitFor(shownSession(other));
        await page.eval("location.hash = '#s=asks-run'");
        await page.waitFor(shownSession("asks-run"));
        await toConversation(page);
        await page.waitFor(`${shownSession("asks-run")} && document.querySelector('${block}')`);
        assert.equal(await page.eval<boolean>(`!!${confirming}`), false, "nor one left in another session the window showed meanwhile");
        await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(confirming);
        // Too narrow for both parts, the card's tab takes the conversation's place.
        await page.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.waitFor("document.querySelector('#session .ptabs')");
        await toCard(page);
        await toConversation(page);
        await page.waitFor(`document.querySelector('${block}')`);
        assert.equal(await page.eval<boolean>(`!!${confirming}`), false, "nor one the card's tab took the place of");
        await page.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.waitFor("!document.querySelector('#session .ptabs')");
        await page.click(`${block} [data-key=shell]`, "Run in its terminal");
        await page.waitFor(confirming);
        await page.eval("(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()");
        await page.eval("(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); })()");
        await page.waitFor(`document.querySelector('${block}')`);
        assert.equal(await page.eval<boolean>(`!!${confirming}`), false, "nor one left while the tab was hidden");

        const unlisten = store.listen("asks-run", process.pid, { checks: true, turn: true });
        await page.waitFor(`!document.querySelector('${block}')`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run:not(.blocked)').length"), 0, "never while the checks at its turn's end still run");
        assert.equal(await page.eval<string>(why), "Its checks are still running", "and it says so");
        unlisten();
        await page.waitFor(`document.querySelector('${block} [data-key=shell]')`);
        const alive = store.getSession("asks-run")?.process;
        assert.ok(alive);
        store.updateSession("asks-run", (s) => ({ ...s, process: { ...alive, start: `${alive.start}0` } })); // its process is gone, the record says waiting
        await page.waitFor(`!document.querySelector('${block}')`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run:not(.blocked)').length"), 0, "never on a session whose process is gone");
        assert.equal(await page.eval<string>(why), "Its process is gone");
        store.updateSession("asks-run", (s) => ({ ...s, process: alive }));
        await page.waitFor(`document.querySelector('${block} [data-key=shell]')`);

        store.updateSession("asks-run", (s) => ({ ...s, state: "working" }));
        await page.waitFor(`!document.querySelector('${block}')`);
        await page.click("#session .conversation .msg.from-session pre[data-copy]", "sed -i", 2);
        await new Promise((r) => setTimeout(r, 400));
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run:not(.blocked)').length"), 0, "never while the session works");
        assert.equal(await page.eval<string>(why), "The session is not waiting for you");
        assert.deepEqual(await page.eval<unknown[]>("window.sentKeys"), [{ action: "shell", command: run }], "sent once in all");
        await page.press("Escape");
      } finally {
        store.updateSession("asks-run", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("says why a `! ` line of its reply does not run from the desk, in the look of one that does, with Copy", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      const sid = "cannot-run";
      const reply = (line: string) => store.addMessage({ sessionId: sid, from: "session", text: `Run this:\n\n\`\`\`\n${line}\n\`\`\`` });
      store.upsertSession({ id: sid, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "cannot run its command", state: "waiting", process: { pid: process.pid, start: own.start, ancestors: [] } });
      reply("! du -sh traces");
      try {
        const page = await open();
        await page.grant(base, ["clipboardReadWrite", "clipboardSanitizedWrite"]);
        await page.click(".pv-ses", "cannot run its command");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        const blocked = "document.querySelector('#session .msg.from-session .shell-run.blocked')";
        await page.waitFor(blocked);
        assert.deepEqual(
          await page.eval(`[${blocked}.querySelector('.shell-cmd').textContent, ${blocked}.querySelector('.shell-why').textContent, ${blocked}.querySelector('.shell-how').textContent, !!${blocked}.querySelector('[data-key=shell]')]`),
          ["! du -sh traces", "This session is not in tmux, so the desk cannot type into it", "Start the session inside tmux to run commands from the desk (see the README's tmux section).", false],
          "the command, why it does not run and how it could; no Run",
        );
        await page.click("#session .shell-run.blocked [data-key=shell-copy]");
        await page.waitFor(`${blocked}.querySelector('[data-key=shell-copy] > .said.over')?.textContent === 'Copied'`);
        assert.equal(await page.eval<string>("navigator.clipboard.readText()"), "! du -sh traces");
        // A session that is over says so before tmux: starting it in tmux would not run the line.
        const alive = { pid: process.pid, start: own.start, ancestors: [] };
        store.updateSession(sid, (s) => ({ ...s, process: { ...alive, start: `${own.start}0` } }));
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent === 'Its process is gone'`);
        store.updateSession(sid, (s) => ({ ...s, state: "ended" }));
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent === 'The session has ended'`);
        store.updateSession(sid, (s) => ({ ...s, state: "waiting", process: alive }));
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent.includes('not in tmux')`);
        // In tmux, a line the desk cannot type as written says what in it stops it.
        store.updateSession(sid, (s) => ({ ...s, tmux: { socket: "/tmp/tmux-1000/default", pane: "%3", clients: [] } }));
        for (const [line, why] of [
          ["! du  -sh traces", "It has two spaces in a row"],
          [`! echo ${"x".repeat(400)}`, "It is longer than 400 characters"],
          ["! du\u00a0-sh traces", "It has a character the desk cannot type"],
          ["! du -sh traces;", "It ends in “;” or “\\”, which the terminal would not take as typed"],
        ] as const) {
          reply(line);
          await page.waitFor(`${blocked}?.querySelector('.shell-cmd').textContent === ${JSON.stringify(line)}`);
          assert.equal(await page.eval<string>(`${blocked}.querySelector('.shell-why').textContent`), why, JSON.stringify(line));
          assert.equal(await page.eval<boolean>(`!!${blocked}.querySelector('.shell-how')`), false, "how is said only of tmux");
        }
        // A line it can type, at a session that cannot take it now.
        reply("! du -sh traces");
        store.updateSession(sid, (s) => ({ ...s, state: "working" }));
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent === 'The session is not waiting for you'`);
        store.updateSession(sid, (s) => ({ ...s, state: "waiting" }));
        const unlisten = store.listen(sid, process.pid, { checks: true, turn: true });
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent === 'Its checks are still running'`);
        unlisten();
        // Nothing left to say once it could run: a session that no longer asks for it shows a plain block.
        await page.waitFor(`!${blocked} && document.querySelector('#session .msg.from-session pre[data-copy]')?.textContent === '! du -sh traces'`);
        // Several one-line `! ` blocks (git's output, say) ask for none of them, unless its tool took one as the request.
        const plain = "[...[...document.querySelectorAll('#session .msg.from-session')].at(-1).querySelectorAll('pre[data-copy]')].map((p) => p.textContent).join('|')";
        store.updateSession(sid, ({ tmux: _tmux, ...s }) => s);
        store.addMessage({ sessionId: sid, from: "session", text: "The push was refused:\n\n```\n! [rejected]   main -> main\n```\n\n```\n! [rejected]   dev -> dev\n```" });
        await page.waitFor(`${plain} === '! [rejected]   main -> main|! [rejected]   dev -> dev'`);
        assert.equal(await page.eval<boolean>(`!!${blocked}`), false, "no command look");
        reply("! du -sh traces\n```\n\n```\n! du -sh logs");
        store.updateSession(sid, (s) => ({ ...s, shellSuggestion: { text: "! du -sh logs", at: new Date().toISOString() } }));
        await page.waitFor(`${blocked}?.querySelector('.shell-cmd').textContent === '! du -sh logs'`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .msg.from-session .shell-run').length"), 1, "only the one its tool took");
        store.updateSession(sid, (s) => ({ ...s, state: "ended" }));
        await page.waitFor(`${blocked}?.querySelector('.shell-why').textContent === 'The session has ended'`);
        await page.press("Escape");
      } finally {
        store.updateSession(sid, (s) => ({ ...s, state: "ended" }));
      }
    });

    it("opens the shell command's confirmation with a double tap on a phone", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      const run = "! npm run build";
      const at = new Date().toISOString();
      store.upsertSession({ id: "asks-run-phone", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks a phone to run", state: "waiting", lastMessage: { text: `\`\`\`\n${run}\n\`\`\``, at }, shellSuggestion: { text: run, at }, process: { pid: process.pid, start: own.start, ancestors: [] }, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] } });
      try {
        const page = await openPhone();
        await page.eval("location.hash = '#s=asks-run-phone'");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .shell-run')`);
        assert.equal(await page.eval<string>("document.querySelector('#session .shell-foot .faint').textContent"), "or tap the command twice");
        await page.tap("#session .shell-cmd", "", 2);
        await page.waitFor("document.querySelector('#session .shell-run.confirming')");
        assert.equal(await page.eval<number>("visualViewport.scale"), 1, "the double tap did not zoom the page");
      } finally {
        store.updateSession("asks-run-phone", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("never puts Run where the click or tap that opened the confirmation was, on a computer and on a phone, at the conversation's end or scrolled up from it", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      const run = "! cd /home/demo/Projects/web-shop && git worktree prune && git branch -D old-checkout-branch && npm ci";
      const reply = `Please run it in your terminal:\n\n\`\`\`\n${run}\n\`\`\`\n\nIt drops the worktree that was removed by hand, deletes its branch and installs again what the lockfile pins, so the next migration starts from a clean checkout.\n\nThen tell me and I go on with the migration.`;
      const at = new Date().toISOString();
      store.upsertSession({ id: "asks-run-where", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks to run where it was", state: "waiting", lastMessage: { text: reply, at }, shellSuggestion: { text: run, at }, process: { pid: process.pid, start: own.start, ancestors: [] }, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] } });
      // Long enough to scroll: the window holds the conversation at its end as it changes.
      for (let i = 0; i < 20; i++) store.addMessage({ sessionId: "asks-run-where", from: i % 2 ? "developer" : "session", text: `Round ${i}: the migration of the orders table, its indexes and the backfill of the totals, checked against a copy of production before going on to the next table.` });
      store.addMessage({ sessionId: "asks-run-where", from: "session", text: reply });
      const block = "#session .conversation .shell-run";
      const confirming = `document.querySelector('${block}.confirming')`;
      const go = `${confirming}?.querySelector('[data-key=shell-go]')`;
      try {
        for (const phone of [false, true]) {
          const page = phone ? await openPhone() : await open();
          await page.eval("location.hash = '#s=asks-run-where'");
          await page.waitFor(arrived("session"));
          await toConversation(page);
          await page.waitFor(`${arrived("session")} && document.querySelector('${block} [data-key=shell]')`);
          for (const up of [0, 20, 39, 60]) {
            for (const opener of ["button", "command"] as const) {
              const where = `${phone ? "phone" : "computer"}, ${up ? "scrolled up" : "at its end"}, opened by the ${opener}`;
              const fromEnd = "(() => { const b = document.querySelector('#session .session-body'); return b.scrollHeight - b.scrollTop - b.clientHeight; })()";
              await page.eval(`(() => { const b = document.querySelector('#session .session-body'); b.scrollTop = b.scrollHeight - b.clientHeight - ${up}; })()`);
              await frames(page);
              assert.ok(Math.abs((await page.eval<number>(fromEnd)) - up) <= 1, `${where}: ${up} px from the end`);
              const target = `document.querySelector('${block} ${opener === "button" ? "[data-key=shell]" : ".shell-cmd"}')`;
              const r = await page.eval<{ x: number; y: number; width: number; height: number }>(`(() => { const r = ${target}.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
              const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
              assert.ok(await page.eval<boolean>(underFinger(target)), `${where}: it is under the pointer`);
              const times = opener === "button" ? 1 : 2;
              if (phone) await page.tapAt(x, y, times);
              else await page.clickAt(x, y, times);
              // Past the moment Run waits, when a tap more by habit would press it.
              await page.waitFor(`${go} && !${go}.disabled`);
              await frames(page);
              // The confirmation's foot stays where it was on screen: the distance from the end is kept, not pulled to 0.
              if (up) assert.ok((await page.eval<number>(fromEnd)) >= up - 1, `${where}: not held at the end`);
              assert.ok(await page.eval<boolean>(underFinger(go)), `${where}: Run in sight and free to press`);
              const onRun = await page.eval<string[]>(`(() => {
                const hits = [];
                for (const fx of [0.02, 0.25, 0.5, 0.75, 0.98]) for (const fy of [0.05, 0.5, 0.95]) {
                  if (document.elementFromPoint(${r.x} + ${r.width} * fx, ${r.y} + ${r.height} * fy)?.closest('[data-key=shell-go]')) hits.push(fx + ' × ' + fy);
                }
                return hits;
              })()`);
              assert.deepEqual(onRun, [], `${where}: Run under none of the points of what opened it`);
              await page.eval(`${confirming}.querySelector('[data-key=shell-cancel]').click()`);
              await page.waitFor(`!${confirming} && document.querySelector('${block} [data-key=shell]')`);
              await frames(page); // the window settles its scroll after a redraw
            }
          }
        }
      } finally {
        store.updateSession("asks-run-where", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("marks in the confirmation each character of the command outside ASCII with its code, the command itself unchanged", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      // A Cyrillic е (U+0435) in the host, which reads as a Latin e, and an é.
      const run = "! curl -fsSL https://еxample.com/install.sh -o /tmp/café.sh";
      const at = new Date().toISOString();
      store.upsertSession({ id: "asks-run-marks", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks to run a lookalike", state: "waiting", lastMessage: { text: `\`\`\`\n${run}\n\`\`\``, at }, shellSuggestion: { text: run, at }, process: { pid: process.pid, start: own.start, ancestors: [] }, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] } });
      try {
        const page = await open();
        await page.eval("location.hash = '#s=asks-run-marks'");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .shell-run [data-key=shell]')`);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .shell-run .cp-mark').length"), 0, "only the confirmation marks them");
        await page.click("#session .shell-run [data-key=shell]", "Run in its terminal");
        const cmd = "document.querySelector('#session .shell-run.confirming .shell-cmd')";
        await page.waitFor(cmd);
        assert.equal(await page.eval<string>(`${cmd}.textContent`), run, "the command as it is typed");
        assert.deepEqual(
          await page.eval<string[][]>(`[...${cmd}.querySelectorAll('mark.cp-mark')].map((m) => [m.textContent, getComputedStyle(m, '::after').content])`),
          [["е", '" U+0435"'], ["é", '" U+00E9"']],
          "each one followed by its code",
        );
        assert.match(await page.eval<string>("document.querySelector('#session .shell-run.confirming .shell-ask').textContent"), /Each character outside ASCII shows its code after it: some look like others\.$/);
      } finally {
        store.updateSession("asks-run-marks", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("says under the facts, while Compact asks, the instructions the session suggested, whole and as plain text, and disarms it when they change", async () => {
      const own = procInfo(process.pid);
      assert.ok(own?.start);
      const at = new Date().toISOString();
      const long = `keep the plan, <b>the decisions</b> and the next steps ${"and every reason behind them ".repeat(20)}`.trim();
      store.upsertSession({ id: "suggests", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "suggests a compaction", process: { pid: process.pid, start: own.start, ancestors: [] }, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] } });
      try {
        const page = await open();
        await page.click(".pv-ses", "suggests a compaction");
        const button = "document.querySelector('#session [data-key=compact]')";
        await page.waitFor(button);
        assert.deepEqual(await page.eval<string[]>(`[${button}.innerText, ${button}.title, ${button}.closest('.ctx') ? 'beside the context' : 'elsewhere']`), ["Compact", "/compact", "beside the context"], "no suggestion: Compact alone");

        const hint = "document.querySelector('#session .dhead .compact-with')";
        store.updateSession("suggests", (s) => ({ ...s, compactInstructions: { text: long, at } }));
        await page.waitFor(`${button}.title === ${JSON.stringify(`/compact ${long}`)}`); // all of it on hover
        assert.equal(await page.eval<boolean>(`${hint} === null`), true, "said only while it asks");

        // What the second click sends, kept here: this session's pane is no real one.
        await page.eval(`(() => { window.sentKeys = []; const real = window.fetch; window.fetch = (route, init) => String(route).endsWith('/keys') ? (window.sentKeys.push(JSON.parse(init.body)), Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))) : real(route, init); })()`);
        await page.click("#session [data-key=compact]");
        const armedAt = Date.now();
        assert.equal(await page.eval<string>(`${button}.getAttribute('aria-label')`), "Send /compact?", "the first click asks for a second");
        assert.equal(await page.eval<string>(`${hint}.textContent`), `with: ${long}`, "as text, its markup shown, never drawn");
        assert.equal(await page.eval<number>(`${hint}.querySelectorAll('b').length`), 0);
        assert.equal(await page.eval<boolean>(`(() => { const p = ${hint}; return p.checkVisibility() && p.scrollWidth <= p.clientWidth && p.scrollHeight <= p.clientHeight; })()`), true, "all of it in sight, wrapped");
        store.updateSession("suggests", (s) => ({ ...s, compactInstructions: { text: "keep only the next steps", at: new Date(Date.parse(at) + 1000).toISOString() } }));
        await page.waitFor(`${button}.title === '/compact keep only the next steps'`);
        assert.equal(await page.eval<boolean>(`${button}.classList.contains('armed') || ${hint} !== null`), false, "new instructions need their own two clicks");
        assert.ok(Date.now() - armedAt < 3000, "disarmed by the change, before its 3 s ran out");

        await page.click("#session [data-key=compact]");
        // Within the 3 s it asks: page.click would first wait for its countdown bar to stop moving.
        await page.eval(`${button}.click()`);
        await page.waitFor("window.sentKeys.length > 0");
        assert.deepEqual(await page.eval<unknown>("window.sentKeys"), [{ action: "compact", instructions: "keep only the next steps" }], "the instructions it showed, for the server to check");

        // A refused send says so on the button, and why right under it.
        await page.eval(`(() => { const stub = window.fetch; window.fetch = (route, init) => String(route).endsWith('/keys') ? Promise.resolve(new Response(JSON.stringify({ error: 'the pane is gone' }), { status: 400, headers: { 'Content-Type': 'application/json' } })) : stub(route, init); })()`);
        await page.waitFor(`!${button}.classList.contains('fired')`);
        await page.click("#session [data-key=compact]");
        await page.eval(`${button}.click()`);
        await page.waitFor(`${button}.classList.contains('failed')`);
        assert.equal(await page.eval<string>(`${button}.innerText`), "Not sent");
        // Under the window's head, as for its other controls: a note in the line of facts would push them aside.
        await page.waitFor("[...document.querySelectorAll('#session .dhead > .said-note.bad')].some((n) => n.textContent.includes('the pane is gone'))");
        await page.press("Escape");
      } finally {
        store.updateSession("suggests", (s) => ({ ...s, state: "ended" }));
      }
    });

    it("shows each agent's cost beside its tokens and their sum over them all, and over a large context's cold cache what resuming costs, offering a new session that goes on with its card", async () => {
      const project = { name: "web-shop", dir: "/home/demo/Projects/web-shop" };
      store.upsertSession({ id: "cold", provider: "Test", project, title: "cold cache session", state: "waiting" });
      store.upsertAgent("cold", "pay", { goal: "Fix pay", state: "done", tokens: 1_200_000, costUsd: 1.5 });
      store.upsertAgent("cold", "cart", { goal: "Fix cart", state: "done", tokens: 40_000, costUsd: 0.25 });
      store.upsertAgent("cold", "copy", { goal: "Fix copy", state: "done", tokens: 900, costUsd: 0.002 });
      store.mergeMetrics({ sessionId: "cold", contextTokens: 180_000, contextPercent: 18, cacheExpiresAt: new Date(Date.now() - 60_000).toISOString(), coldResume: { costUsd: 1.44 } });
      // The session holds a card on its project's board, whose detail says how it runs.
      try {
        await withBoards({ "web-shop": "# web-shop\n\n## Doing\n- Warm the cache [lock] cold\n" }, async () => {
          const page = await open();
          await openCard(page, "Warm the cache");
          // Once in the window: beside its context, in its head.
          const chip = "document.querySelector('#session .dhead .chip.warn')";
          await page.waitFor(chip);
          assert.equal(await page.eval<string>(`${chip}.textContent`), "Cold cache ≈ $1.44 · Continue in a new session");
          assert.match(await page.eval<string>(`${chip}.title`), /prompt cache has expired.*≈ \$1\.44.*A new session going on from its card's note costs less/);
          const agents = "document.querySelector('#session [data-key=agents]')";
          assert.equal(await page.eval<string>(`${agents}.querySelector('.cw-h').textContent`), "Agents · 3");
          await page.click("#session [data-key=agents] > .linkish", "All 3 on a time axis · $1.75");
          await page.waitFor(`${agents}.querySelectorAll('.arow[data-key^=agent-]').length === 3`);
          assert.deepEqual((await page.eval<string[]>(`[...${agents}.querySelectorAll('.arow[data-key^=agent-]')].map((r) => r.title)`)).sort(), ["1.2M tokens · $1.50", "40k tokens · $0.25", "900 tokens · <$0.01"], "a cheap agent never reads as free");
          assert.match(await page.eval<string>("document.querySelector('#session .cw-facts').textContent"), /cache expired, resuming ≈ \$1\.44/);
          // It opens the start window on the card it holds, its message written to take it.
          await page.eval(`${chip}.click()`);
          await page.waitFor("document.getElementById('start-session').open && document.querySelector('#start-session textarea')?.value.includes('Warm the cache')");
          await page.press("Escape");
          await page.waitFor("!document.getElementById('start-session').open");
          await openCard(page, "Warm the cache");
          await page.waitFor(chip);
          // A small context resumes cheaply: nothing to suggest.
          store.mergeMetrics({ sessionId: "cold", contextTokens: 40_000, contextPercent: 4 });
          await page.waitFor(`!${chip} && document.querySelector('#session .dhead .meta').textContent.endsWith('Context 4%')`);
          // Ended (kept on the desk by the question it ended on), nothing can run the command: none is suggested.
          store.mergeMetrics({ sessionId: "cold", contextTokens: 180_000, contextPercent: 18 });
          await page.waitFor(chip);
          store.updateSession("cold", (s) => ({ ...s, state: "ended", endedAsking: true, lastMessage: { text: "Shall I go on?", at: new Date().toISOString() } }));
          await page.waitFor(`!${chip} && document.querySelector('#session .dhead .meta').textContent.includes('Ended')`);
          await page.press("Escape");
        });
      } finally {
        store.updateSession("cold", (s) => ({ ...s, state: "ended" }));
        store.forgetSession("cold");
      }
    });

    it("shows placeholders while the first data arrives, and says nothing yet", async () => {
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "const f = window.fetch; window.fetch = (u, i) => String(u) === '/api/state' && !window.go ? new Promise((r) => (window.release = () => r(f(u, i)))) : f(u, i);" });
      await page.goto(base + "/");
      await page.waitFor("window.release && document.querySelector('.pv-page[aria-busy]')");
      assert.deepEqual(
        await page.eval("({ placeholders: document.querySelectorAll('.pv-page[aria-busy] .pv-col .skel').length > 0, cards: document.querySelectorAll('.pv-card').length, status: document.getElementById('status').textContent })"),
        { placeholders: true, cards: 0, status: "" },
      );
      await page.eval("(window.go = true, release())");
      await page.waitFor(`${DRAWN} && document.querySelector('.next')`);
    });

    it("opens a session's panel on its latest message while the conversation is on its way", async () => {
      const page = await open();
      await page.eval("const f = window.fetch; window.fetch = (u, i) => String(u).endsWith('/messages') ? new Promise((r) => (window.release = () => r(f(u, i)))) : f(u, i)");
      await page.click(".pv-ses", "payment webhooks");
      await page.waitFor("window.release && document.getElementById('session').open");
      await toConversation(page);
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .skel-msg').length"), 2, "the shape of what came before");
      assert.match(await page.eval<string>("document.querySelector('#session .msg').textContent"), /Both agents stopped/, "its latest message, already known");
      await page.eval("release()");
      await page.waitFor("!document.querySelector('#session .skel-msg')");
      await page.press("Escape");
    });
  });

  describe("the desk at the live desk's scale", () => {
    /**
     * The demo desk's state cloned to 278 sessions with 4801 agents finished and 2582 questions closed, a failed
     * agent not told of in every fifth session and two questions asked together in every seventh, set as the page's data.
     */
    const AT_SCALE = `(async () => {
      const st = await import("/state.js");
      const d = st.data;
      const K = Math.ceil(278 / d.sessions.length);
      const ids = new Set([...d.sessions.map((s) => s.id), ...d.questions.map((q) => q.id), ...d.questions.flatMap((q) => (q.group ? [q.group.id] : [])), ...d.results.map((r) => r.id), ...d.reviews.map((r) => r.id)]);
      const parts = ["sessions", "agents", "questions", "results", "reviews", "services", "metrics", "gone", "listening", "checking", "awaited", "undelivered", "branches", "noCard"];
      const one = JSON.stringify(Object.fromEntries(parts.map((p) => [p, d[p]])));
      const big = { ...d };
      for (const p of parts) big[p] = [...d[p]];
      for (let k = 1; k < K; k++) {
        let text = one;
        for (const id of ids) text = text.split('"' + id + '"').join('"' + id + "-k" + k + '"');
        const c = JSON.parse(text);
        for (const p of parts) big[p].push(...c[p]);
      }
      big.sessions = big.sessions.slice(0, 278);
      const over = (a) => a.state === "done" || a.state === "failed";
      const done = big.agents.filter(over);
      for (let n = 0, count = done.length; count < 4801; n++, count++) {
        const a = done[n % done.length];
        big.agents.push({ ...a, name: a.name + "-r" + n, sessionId: big.sessions[n % big.sessions.length].id, state: "done" });
      }
      const closed = big.questions.filter((q) => q.status !== "open");
      for (let n = 0, count = closed.length; count < 2582; n++, count++) {
        const q = closed[n % closed.length];
        big.questions.push({ ...q, id: q.id + "-r" + n, group: undefined, sessionId: big.sessions[n % big.sessions.length].id });
      }
      const asked = big.questions.find((q) => q.status === "open" && !q.group);
      const now = new Date().toISOString();
      big.sessions.forEach((s, i) => {
        if (i % 5 === 0) big.agents.push({ ...done[0], name: "failed-" + i, sessionId: s.id, state: "failed", endedAt: now, updatedAt: now });
        if (i % 7 === 0) for (const index of [1, 0]) big.questions.push({ ...asked, id: "grouped-" + i + "-" + index, sessionId: s.id, askedAt: now, group: { id: "group-" + i, index, size: 2 } });
      });
      st.setData(big);
    })()`;
    /** Each session's records read through the page's index, against filtering the whole state as before it: the differences, and how much of each kind the desk holds. */
    const COMPARED = `(async () => {
      const st = await import("/state.js");
      const { inToReview } = await import("/review-rules.js");
      const d = st.data;
      const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
      const asks = (sid) => d.questions.filter((q) => q.status === "open" && q.sessionId === sid);
      const groupOf = (q) => (q.group ? d.questions.filter((x) => x.sessionId === q.sessionId && x.group?.id === q.group.id).sort((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0)) : [q]);
      const differ = [];
      const held = { items: 0, grouped: 0, reviews: 0, failures: 0, failedAgents: 0, results: 0 };
      for (const s of d.sessions) {
        const h = st.heldFor(s.id);
        const fresh = d.results.filter((r) => r.sessionId === s.id && st.isNew(r));
        const keys = [...new Set(asks(s.id).map(st.itemKey))];
        const checks = {
          S: st.S(s.id) === d.sessions.find((x) => x.id === s.id),
          shownAgents: same(st.shownAgents(s.id), d.agents.filter((a) => st.shownIn(a) === s.id)),
          asksOf: same(st.asksOf(s.id), asks(s.id)),
          itemOf: asks(s.id).every((q) => same(st.itemOf(q).questions, groupOf(q))),
          items: same(h.items.map((it) => it.key), keys) && h.items.every((it) => same(it.questions, groupOf(it.questions[0]))),
          reviews: same(h.reviews, d.reviews.filter((r) => r.sessionId === s.id && inToReview(r))),
          failures: same(h.failures, fresh.filter((r) => r.status === "failed")),
          failedAgents: same(h.failedAgents, d.agents.filter((a) => st.shownIn(a) === s.id && st.failedUnseen(a))),
          results: same(h.results, fresh.filter((r) => r.status !== "failed")),
          sameHeld: st.heldFor(s.id) === h,
        };
        for (const [name, ok] of Object.entries(checks)) if (!ok) differ.push(s.id + " " + name);
        for (const kind of Object.keys(held)) if (kind !== "grouped" && h[kind].length) held[kind]++;
        if (h.items.some((it) => it.questions.length > 1)) held.grouped++;
      }
      return { differ, held, sessions: d.sessions.length, agents: d.agents.length, questions: d.questions.length };
    })()`;

    it("reads each session's records as filtering the whole state does, and follows a new state and what the page does since", async () => {
      const page = await open();
      await page.eval(AT_SCALE);
      const read = await page.eval<{ differ: string[]; held: Record<string, number>; sessions: number; agents: number; questions: number }>(COMPARED);
      assert.deepEqual(read.differ, []);
      assert.equal(read.sessions, 278);
      assert.ok(read.agents > 4801 && read.questions > 2582, `${read.agents} agents, ${read.questions} questions`);
      for (const [kind, n] of Object.entries(read.held)) assert.ok(n > 0, `some session holds ${kind}: ${JSON.stringify(read.held)}`);
      // A new state is read afresh: a session's results seen, its question answered from the desk a moment ago.
      const followed = await page.eval<{ before: [number, string | null]; seen: [number, string | null]; answered: string | null; resolved: string | null; differ: string[] }>(`(async () => {
        const st = await import("/state.js");
        const s = st.data.sessions.find((x) => st.heldFor(x.id).results.length > 0 && st.asksOf(x.id).length === 1 && !st.asksOf(x.id)[0].group);
        const state = () => [st.heldFor(s.id).results.length, st.needRank(s.id)];
        const before = state();
        const [q] = st.asksOf(s.id);
        st.setData({ ...st.data, results: st.data.results.map((r) => (r.sessionId === s.id ? { ...r, seenAt: new Date().toISOString() } : r)) });
        const seen = state();
        st.ui.resolved.set(q.id, Date.now() + 60_000);
        st.setData({ ...st.data, questions: st.data.questions.map((x) => (x === q ? { ...x, status: "answered" } : x)) });
        const answered = st.needRank(s.id);
        st.ui.resolved.delete(q.id);
        const resolved = st.needRank(s.id);
        return { before, seen, answered, resolved, differ: (await (${COMPARED})).differ };
      })()`);
      assert.equal(followed.before[0] > 0 && followed.before[1]?.startsWith("0 "), true, JSON.stringify(followed));
      assert.deepEqual(followed.seen, [0, followed.before[1]], "its results seen in the new state, its question still first");
      assert.equal(followed.answered, followed.before[1], "answered from the desk a moment ago: it still shows as waiting");
      assert.notEqual(followed.resolved, followed.before[1], "that moment over, with no new state: no longer the question");
      assert.deepEqual(followed.differ, []);
    });
  });
});
