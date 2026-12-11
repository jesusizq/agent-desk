// The page in a real headless Chrome, over the demo store: answering what a session asks, in the card it holds on the board.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Store } from "../src/store/store.ts";
import { arrived, LOW_DISK, loggedErrors, open, ownDesk, pickQuestion, setupPage, SKIP, smooth, STILL, store, takeErrors, toConversation, withBoards } from "./page-harness.ts";
import { type Page } from "./browser.ts";

describe("page: answering what a session asks", SKIP, () => {
  setupPage();

  describe("answering what a session asks", () => {
    /** A session waiting on the desk (the shared one, unless `on`), its answers taken from its inbox; ended afterwards. */
    function asking(id: string, title: string, on: Store = store, project = "web-shop") {
      on.upsertSession({ id, provider: "Test", project: { name: project, dir: `/home/demo/Projects/${project}` }, title, state: "waiting" });
      const stop = on.listen(id);
      return () => {
        stop();
        for (const q of on.openQuestions(id)) on.dismiss(q.id);
        on.updateSession(id, (s) => ({ ...s, state: "ended" }));
      };
    }
    /** As a permission or dialog hook does: the session's listener waits for these very questions (`asking`'s end withdraws it). */
    const hookWaits = (id: string, ...questions: { id: string }[]) => store.listen(id, process.pid, { questions: questions.map((q) => q.id) });
    const answers = async (id: string, n: number) => {
      const end = Date.now() + 5000;
      const got: string[] = [];
      while (got.length < n && Date.now() < end) {
        got.push(...store.takeInbox(id).map((e) => e.answer));
        await new Promise((r) => setTimeout(r, 50));
      }
      return got;
    };

    it("ticks each option of a question that takes several on and off, in their order", async () => {
      const done = asking("picking", "picking sections");
      try {
        hookWaits("picking", store.ask({ sessionId: "picking", kind: "question", text: "Which sections go in the index?", options: ["Guides", "API reference", "Changelog"], several: true, dialog: true }));
        const page = await open();
        await pickQuestion(page, "picking sections", "Which sections go in the index?");
        assert.match(await page.eval<string>("document.querySelector('.next .opts-note').textContent"), /Pick one or more/);
        const box = "document.querySelector('.next textarea').value";
        const pressed = "[...document.querySelectorAll('.next .opts button[aria-pressed=\"true\"]')].map((b) => b.textContent.replace(/^\\d/, ''))";
        await page.click(".next .opts button", "Changelog");
        await page.click(".next .opts button", "Guides");
        assert.equal(await page.eval<string>(box), "Guides, Changelog", "picked in the options' order, not the clicks'");
        assert.deepEqual(await page.eval<string[]>(pressed), ["Guides", "Changelog"]);
        await page.click(".next .opts button", "Guides");
        assert.equal(await page.eval<string>(box), "Changelog", "a second click takes it out");
        await page.click(".next .opts button", "API reference");
        await page.click(".next .send");
        assert.deepEqual(await answers("picking", 1), ["API reference, Changelog"]);
      } finally {
        done();
      }
    });

    it("allows a permission prompt with one click, and denies it with the reason written, if any", async () => {
      const done = asking("permitting", "permission prompts");
      try {
        // The answered card says so for 650 ms, then the oldest question open takes its place: one picked before then goes with it.
        const answeredGone = (text: string) => `![...document.querySelectorAll('.next')].some((c) => c.textContent.includes(${JSON.stringify(text)}))`;
        const prompt = (text: string) => hookWaits("permitting", store.ask({ sessionId: "permitting", kind: "permission", text, options: ["Allow", "Deny"] }));
        prompt("Bash: rm -rf build");
        const page = await open();
        await pickQuestion(page, "permission prompts", "rm -rf build");
        assert.equal(await page.eval<boolean>("!!document.querySelector('.next .opts')"), false, "no options to pick: two buttons that decide");
        assert.equal(await page.eval<string>("document.querySelector('.next textarea').placeholder"), "Reason for denying (optional)");
        assert.equal(await page.eval<boolean>("document.querySelector('.next .send-hint').textContent.includes('exactly as written')"), false);
        await page.click(".next .allow");
        await page.waitFor("document.querySelector('.next.resolved .resolved-line')?.textContent.includes('Allowed')");
        assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "the card says it, nothing else does");
        assert.deepEqual(await answers("permitting", 1), ["Allow"]);

        prompt("Bash: make deploy");
        // Its session's other prompt, one line in the card under the answered one.
        const line = "[...document.querySelectorAll('.next .pv-need')].find((r) => r.textContent.includes('make deploy'))";
        await page.waitFor(line);
        assert.deepEqual(await page.eval(`[${line}.querySelector('code')?.textContent, !!${line}.querySelector('.pv-opts')]`), ["Bash: make deploy", false], "a permission line shows the command and counts no options");
        await page.waitFor(answeredGone("rm -rf build"));
        await pickQuestion(page, "permission prompts", "make deploy");
        await page.click(".next textarea");
        await page.type("not on main");
        await page.click(".next .deny");
        assert.deepEqual(await answers("permitting", 1), ["not on main"], "the reason goes with Deny, as written");

        prompt("Bash: npm publish");
        await page.waitFor(answeredGone("make deploy"));
        await pickQuestion(page, "permission prompts", "npm publish");
        await page.click(".next textarea");
        await page.type("Allow");
        await page.click(".next .deny");
        assert.deepEqual(await answers("permitting", 1), ["Deny"], "a reason that reads as the allowing answer never allows");
      } finally {
        done();
      }
    });

    it("shows questions asked together as one item that says the terminal waits for all of them", async () => {
      const done = asking("grouped", "questions asked together");
      try {
        const group = (index: number) => ({ id: "dialog-grouped", index, size: 2 });
        hookWaits(
          "grouped",
          store.ask({ sessionId: "grouped", kind: "question", dialog: true, group: group(0), text: "Which engine should search use?", options: ["Pagefind", "Lunr"] }),
          store.ask({ sessionId: "grouped", kind: "question", dialog: true, group: group(1), text: "Which theme should it ship with?", options: ["Light", "Dark"] }),
        );
        const page = await open();
        // Not the oldest question on the desk, it is one line in its session's card until picked.
        const lines = "[...document.querySelectorAll('.pv-need')].filter((r) => r.textContent.includes('Which engine should search use?'))";
        await page.waitFor(`${lines}.length === 1`);
        assert.match(await page.eval<string>(`${lines}[0].textContent`), /Which engine should search use\?.*Which theme should it ship with\?/, "one line names both");
        await pickQuestion(page, "questions asked together", "Which engine should search use?");
        assert.equal(await page.eval<number>("document.querySelectorAll('.next .qpart').length"), 2);
        assert.match(await page.eval<string>("document.querySelector('.next .group-note').textContent"), /waits for all 2 answers/);
        assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.next .qpart-n')].map((n) => n.textContent)"), ["Question 1 of 2", "Question 2 of 2"]);

        await page.click(".next .qpart .opts button", "Lunr");
        await page.eval("document.querySelector('.next .qpart .send').click()");
        assert.deepEqual(await answers("grouped", 1), ["Lunr"]);
        await page.waitFor("document.querySelector('.next .group-note')?.textContent.includes('1 of 2 answered')");
        assert.match(await page.eval<string>("document.querySelector('.next .qpart.done').textContent"), /Which engine should search use\?.*Answered.*Lunr/, "the answered part stays, with its answer");
        assert.equal(await page.eval<number>("document.querySelectorAll('.next .qpart:not(.done) .opts button').length"), 2, "the other part is still to answer");

        await page.click(".next .qpart:not(.done) .opts button", "Dark");
        await page.eval("document.querySelector('.next .qpart:not(.done) .send').click()");
        assert.deepEqual(await answers("grouped", 1), ["Dark"]);
        await page.waitFor("document.querySelector('.next.resolved .group-note')");
        assert.equal(await page.eval<string>("document.querySelector('.next.resolved .group-note').textContent"), "All 2 answered.", "the answered card says all are answered");
      } finally {
        done();
      }
    });

    it("answered with Ctrl+Enter, questions asked together hand the keys to the part still open, then to the next question", async () => {
      const done = asking("grouped-keys", "questions answered with the keys");
      // Every waiting session listens, so whichever question comes next has a box that takes text.
      const stops = [...new Set(store.openQuestions().map((q) => q.sessionId))].filter((id) => id !== "grouped-keys").map((id) => store.listen(id));
      try {
        const group = (index: number) => ({ id: "dialog-grouped-keys", index, size: 2 });
        hookWaits(
          "grouped-keys",
          store.ask({ sessionId: "grouped-keys", kind: "question", dialog: true, group: group(0), text: "Which port should the preview use?", options: ["5173", "8080"] }),
          store.ask({ sessionId: "grouped-keys", kind: "question", dialog: true, group: group(1), text: "Which browser should it open?", options: ["Chrome", "Firefox"] }),
        );
        const page = await open();
        const ctrlEnter = async () => {
          for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
        };
        await pickQuestion(page, "questions answered with the keys", "Which port should the preview use?");
        await page.waitFor(`document.querySelectorAll('.next .qpart').length === 2 && ${STILL}`);
        await page.click(".next .qpart textarea");
        await page.type("5173");
        await ctrlEnter();
        assert.deepEqual(await answers("grouped-keys", 1), ["5173"]);
        await page.waitFor("document.querySelector('.next .qpart.done') && document.activeElement?.matches('.next .qpart:not(.done) textarea')", 5000);
        await page.type("Chrome");
        await ctrlEnter();
        assert.deepEqual(await answers("grouped-keys", 1), ["Chrome"]);
        await page.waitFor("document.querySelector('.next.resolved')");
        await page.waitFor("!document.querySelector('.next.resolved') && document.activeElement?.matches('.next textarea')", 5000);
        await page.type("x");
        const box = "document.querySelector('.next textarea')";
        assert.equal(await page.eval<string>(`${box}.value`), "x", "the key landed in the next question's box");
        await page.eval(`(() => { const b = ${box}; b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true })); })()`); // no draft left for the other tests
      } finally {
        for (const stop of stops) stop();
        done();
      }
    });

    /**
     * A desk of its own with none of the demo's questions open: the card open to answer is the test's oldest
     * question, and the next one takes its place, not one of the demo's.
     */
    const ownAsking = (test: (page: Page, own: Store) => Promise<void>, prepare: (own: Store) => void, phone = false) =>
      ownDesk(
        test,
        (own) => {
          for (const q of own.openQuestions()) own.dismiss(q.id);
          prepare(own);
        },
        { phone },
      );
    /** A project chosen alone in the filter, unfolded on a phone, its cards at rest. */
    async function showAlone(page: Page, project: string, phone: boolean) {
      await page.click("#projects button", project);
      if (phone) await page.click(".pv-fold", project);
      await page.waitFor(`document.querySelector('.pv-g[data-list]') && ${STILL}`);
    }
    /** The cards in Waiting on you, as an expression for page.eval. */
    const WAITING = "[...document.querySelectorAll('.pv-col[data-column=Waiting] .pv-card')]";

    /** What the frames below see of the open card, the board's scroll and the last card in Waiting on you. */
    type Frame = { t: number; redraw: boolean; scroll: number; card: number | null; box: number | null; row: number | null; resolved: boolean; leaving: boolean; heights: number };
    const DISMISS = "[...card.querySelectorAll('.actions button')].find((b) => b.textContent.includes('Dismiss')).click()";
    /**
     * Scrolls the open card 120 px past the top of the board's scroll, runs `act` on it (`card` in the page), and
     * records every frame, at its time, until it is gone and nothing moves: the scroll, the card's top against
     * the scroll's, the top of the box it held (where its content showed) and of the last card in Waiting on you,
     * and whether a redraw started moving the page since the frame before. `then` runs on the card that took its
     * place (`card` again), 4 frames after the card started leaving, while it still folds; `heights` counts
     * the animations of that card's height once it leaves too. Every motion starts a frame past the one it would
     * start on, as on a busy device: Blink starts a redraw's motions with those it hands to the compositor, at the
     * time the compositor started them, which can be past the time of the next frame the page draws.
     */
    const recordFrames = (page: Page, phone: boolean, act: string, then?: string) =>
      page.eval<Frame[]>(`new Promise((done) => {
        const scroller = ${phone ? "document.scrollingElement" : "document.querySelector('.page')"};
        const edge = () => ${phone ? "0" : "scroller.getBoundingClientRect().top + scroller.clientTop"};
        const card = document.querySelector('.next');
        const box = card.querySelector('.answer textarea');
        const row = ${WAITING}.at(-1);
        scroller.scrollTop += card.getBoundingClientRect().top - edge() + 120;
        const frames = [];
        let next = null;
        const known = new WeakSet();
        const started = () => document.getAnimations().filter((a) => a.id === 'motion' && !known.has(a) && known.add(a)).length > 0;
        started();
        const sample = (t) => frames.push({ t, redraw: started(), scroll: scroller.scrollTop, card: card.isConnected ? card.getBoundingClientRect().top - edge() : null, box: box.isConnected ? box.getBoundingClientRect().top : null, row: row?.isConnected ? row.getBoundingClientRect().top : null, resolved: card.classList.contains('resolved'), leaving: card.hasAttribute('data-leaving'), heights: next?.hasAttribute('data-leaving') ? next.getAnimations().filter((a) => a.effect.getKeyframes().some((k) => 'height' in k)).length : 0 });
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
          const a = animate.apply(this, args);
          requestAnimationFrame((t) => {
            if (!a.pending || a.playState !== 'running') return;
            a.startTime = t + 1e6;
            requestAnimationFrame((t) => a.playState === 'running' && (a.startTime = t));
          });
          return a;
        };
        sample(document.timeline.currentTime);
        ${act};
        const end = performance.now() + 4000;
        const tick = (t) => {
          sample(t);
          ${
            then
              ? `if (!next && frames.filter((f) => f.leaving).length === 4) {
            next = document.querySelector('.next:not([data-leaving])');
            ((card) => { ${then}; })(next);
          }`
              : ""
          }
          if ((!card.isConnected && !next?.isConnected && !document.getAnimations().some((a) => a.id === 'motion')) || performance.now() > end) {
            Element.prototype.animate = animate;
            done(frames);
          }
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })`);
    /** What holds however a scrolled card goes: nothing jumps, the scroll included, nor any of `parts`. */
    function nothingJumps(frames: Frame[], parts: ("box" | "row")[] = ["box", "row"]) {
      const [first] = frames;
      const log = JSON.stringify(frames);
      assert.ok(first && first.card !== null && first.card < -100, `the card's top starts out of sight: ${log}`);
      assert.equal(frames.at(-1)?.card, null, `the card went: ${log}`);
      // Where what is left is shorter than the window, the scroll follows the content down, never back up.
      assert.ok(frames.every((f, i) => i === 0 || f.scroll <= frames[i - 1]!.scroll + 0.5), `the scroll never goes back up: ${log}`);
      // It moves only as a redraw starts: pulled down mid-way, in whole pixels while the cards shrink by fractions, it would shake all below.
      assert.ok(frames.every((f, i) => i === 0 || f.redraw || f.scroll === frames[i - 1]!.scroll), `the scroll goes where it ends at once: ${log}`);
      // Each part is followed across the motion, from the frame before it starts: seen only before, it could not jump.
      const start = frames.findIndex((f) => f.redraw);
      assert.ok(start > 0, `a redraw started moving the page: ${log}`);
      for (const part of parts) {
        assert.ok(frames[start - 1]![part] !== null && frames.slice(start).filter((f) => f[part] !== null).length >= 2, `the ${part} shows as the page moves: ${log}`);
        smooth(frames, part, log);
      }
      return log;
    }
    const context = (lines: number, between = "\n") => Array.from({ length: lines }, (_, i) => `Line ${i + 1}: what the session found before asking.`).join(between);
    /**
     * A session's failure not looked at: its card stays in Waiting on you, under the questions, and never opens to
     * answer, keeping its project's group, the list the cards dismissed leave, on the page.
     */
    function stayingFailure(own: Store, project: string) {
      own.upsertSession({ id: `${project}-broke`, provider: "Test", project: { name: project, dir: `/home/demo/Projects/${project}` }, title: "a failure stays", state: "working" });
      own.addResult({ sessionId: `${project}-broke`, title: "The build broke", status: "failed" });
    }

    // Each question is a session's own, whose card leaves once it asks nothing more, and the next takes the open place.
    // A phone 1000 px tall has little left below the card: the scroll must come down as it goes, and nothing may jump with it.
    for (const [phone, width, height] of [[false, 1400, 640], [true, 390, 700], [true, 390, 1000]] as const) {
      const below = height === 1000 ? " with little below it," : "";
      it(`${phone ? "on a phone, " : ""}answers or dismisses an open card scrolled past its top from what shows,${below} nothing below jumping`, () =>
        ownAsking(
          async (page) => {
            await page.resize(width, height);
            if (phone) await page.click(".pv-fold", "web-shop");
            const answer = "[...card.querySelectorAll('.opts button')].find((b) => b.textContent.includes('Yes')).click()";
            // Answered, the card shows its answer at once where its box was: only the cards below are followed.
            const acts = [["Answered while scrolled?", answer, ["row"]], ["Dismissed while scrolled?", DISMISS, ["box", "row"]]] as const;
            for (const [text, act, parts] of acts) {
              await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes(${JSON.stringify(text)}) && ${STILL}`);
              const frames = await recordFrames(page, phone, act);
              const log = nothingJumps(frames, [...parts]);
              const staying = frames.filter((f) => !f.leaving && f.row !== null).map((f) => f.row!);
              assert.ok(staying.every((top, i) => i === 0 || top <= staying[i - 1]! + 0.5), `the cards below the answered card only rise: ${log}`);
              for (const f of frames.filter((f) => f.resolved && f.card !== null)) assert.ok(f.card! >= -1, `the answered card shows from its top: ${log}`);
              const shown = frames.filter((f) => f.box !== null).map((f) => f.box!);
              const followed: readonly string[] = parts;
              if (!below && followed.includes("box")) assert.ok(Math.max(...shown) - Math.min(...shown) <= 20, `what showed of the card stays in place as it goes, but for its padding folding: ${log}`);
            }
          },
          (own) => {
            for (const [id, text] of [["scrolled-answered", "Answered while scrolled?"], ["scrolled-dismissed", "Dismissed while scrolled?"]] as const) {
              asking(id, "scrolled past the top", own);
              own.ask({ sessionId: id, kind: "question", text, context: context(24), options: ["Yes", "No"] });
            }
            // Enough cards below for what is left to fill the window, whatever else the desk shows: the scroll can stay.
            if (!below)
              for (let i = 1; i <= 10; i++) {
                asking(`waiting-below-${i}`, `waiting below ${i}`, own);
                own.ask({ sessionId: `waiting-below-${i}`, kind: "question", text: `Waiting below, ${i}?`, options: ["Yes", "No"] });
              }
          },
          phone,
        ),
      );
    }

    it("dismisses an open card scrolled past its top with little below it, on a desktop, nothing below jumping", () =>
      ownAsking(
        async (page) => {
          await showAlone(page, "short-desk", false);
          await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('Dismissed with little below?') && ${WAITING}.length === 3 && ${STILL}`);
          const frames = await recordFrames(page, false, DISMISS);
          const log = nothingJumps(frames);
          assert.ok(frames.at(-1)!.scroll < frames[0]!.scroll - 50, `what is left ends above the board's bottom, so the scroll comes down: ${log}`);
        },
        (own) => {
          // A project of its own, shown alone: the demo's cards would fill the column below the card.
          // One paragraph a line: a desktop's wide card would run them together into a few lines, too short to scroll.
          // Two cards below: the first opens in its place, the second stays a card to follow.
          const asks = [["Dismissed with little below?", context(28, "\n\n")], ["Waiting below the dismissed one?"], ["Last card below the dismissed one?"]] as const;
          asks.forEach(([text, ctx], i) => {
            asking(`short-desk-${i}`, `little below ${i}`, own, "short-desk");
            own.ask({ sessionId: `short-desk-${i}`, kind: "question", text, ...(ctx ? { context: ctx } : {}), options: ["Yes", "No"] });
          });
        },
      ));

    it("measures how far the board scrolls only for a redraw that changes a column", async () => {
      const id = "measured-redraw";
      const prepare = (own: Store) => {
        own.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "measured only on a change", state: "waiting" });
      };
      await ownDesk(async (page, own) => {
        await page.waitFor(STILL);
        // Each measure takes the board's motions off their elements: a motion of a card counts the measures.
        await page.eval(`(() => {
          const card = ${WAITING}[0];
          window.boardMotion = card.animate([{ opacity: 1 }, { opacity: 1 }], { id: 'motion', duration: 60000 });
          const effect = boardMotion.effect;
          const target = Object.getOwnPropertyDescriptor(KeyframeEffect.prototype, 'target');
          window.measures = 0;
          Object.defineProperty(effect, 'target', { get: () => target.get.call(effect), set: (el) => { if (el === null) measures++; target.set.call(effect, el); } });
          // Listing the page's animations forces a style pass too.
          const list = document.getAnimations.bind(document);
          window.listings = 0;
          document.getAnimations = () => (listings++, list());
        })()`);
        await page.eval("import('/state.js').then((m) => m.page.renderView())");
        assert.deepEqual(await page.eval("({ measures, listings })"), { measures: 0, listings: 0 }, "a redraw that changes no list forces no layout to measure, nor lists the page's animations");
        own.ask({ sessionId: id, kind: "question", text: "Asked to change a column?", options: ["Yes", "No"] });
        await page.waitFor(`${WAITING}.some((c) => c.textContent.includes('measured only on a change'))`);
        assert.deepEqual(await page.eval("({ measures, listings })"), { measures: 1, listings: 1 }, "a card added to Waiting on you is measured, once");
        await page.eval("boardMotion.cancel(); delete document.getAnimations");
      }, prepare);
    });

    // The board's cards scroll with the page; a box of the open card with a scroll of its own (its earlier conversation)
    // carries its motions, which a redraw of the board neither takes off to measure nor starts again.
    it("a redraw of the board leaves alone the motions of a box in the open card that scrolls on its own", () =>
      ownAsking(
        async (page, own) => {
          await page.waitFor(`document.querySelector('.next')?.textContent.includes('Asked after a long talk?') && ${STILL}`);
          await page.click(".next button", "Earlier in this session");
          await page.waitFor(`document.querySelector('.next .conversation .msg') && ${STILL}`);
          assert.equal(await page.eval<boolean>("(() => { const e = document.querySelector('.next .conversation'); return e.scrollHeight > e.clientHeight; })()"), true, "the earlier conversation scrolls on its own");
          // A change of height of the desk's in that box, which counts each time it is taken off its element.
          await page.eval(`(() => {
            const msg = document.querySelector('.next .conversation .msg');
            window.ownMotion = msg.animate([{ height: msg.getBoundingClientRect().height + 'px' }, { height: msg.getBoundingClientRect().height + 'px' }], { id: 'motion', duration: 60000 });
            const effect = ownMotion.effect;
            const target = Object.getOwnPropertyDescriptor(KeyframeEffect.prototype, 'target');
            window.takenOff = 0;
            Object.defineProperty(effect, 'target', { get: () => target.get.call(effect), set: (el) => { if (el === null) takenOff++; target.set.call(effect, el); } });
          })()`);
          asking("beside-own-scroll", "asks beside a scrolled box", own);
          own.ask({ sessionId: "beside-own-scroll", kind: "question", text: "Asked beside a scrolled box?", options: ["Yes", "No"] });
          await page.waitFor(`${WAITING}.some((c) => c.textContent.includes('asks beside a scrolled box'))`);
          assert.deepEqual(await page.eval("({ takenOff, state: ownMotion.playState })"), { takenOff: 0, state: "running" }, "the box's motion is neither measured nor started again");
          await page.eval("ownMotion.cancel()");
        },
        (own) => {
          asking("own-scroll", "a long talk", own);
          for (let i = 1; i <= 8; i++) own.addMessage({ sessionId: "own-scroll", from: i % 2 ? "session" : "developer", text: context(6) });
          own.ask({ sessionId: "own-scroll", kind: "question", text: "Asked after a long talk?", options: ["Yes", "No"] });
        },
      ));

    it("puts back the motions and the leaving cards it set aside to measure the board, also when the measure fails", () =>
      ownAsking(
        async (page) => {
          await showAlone(page, "failing-shop", false);
          await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('Dismissed first?') && ${STILL}`);
          // Every failure is said and logged, through the action's promise or, uncaught, by the page's own handler: the log's entries count them.
          await page.eval(loggedErrors("measure failed"));
          // The second card goes while the first still folds, held mid-way, and reading how far the board scrolls throws.
          const seen = await page.eval<{ display: string; motions: number } | null>(`new Promise((done) => {
            const first = document.querySelector('.next');
            const read = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
            window.measureFailures = 0;
            const thrown = () => measureFailures > 0;
            ((card) => { ${DISMISS}; })(first);
            const end = performance.now() + 5000;
            let armed = false;
            // Checked at the frame after the failed redraw; how the page reports it may come later.
            const tick = () => {
              if (thrown() || performance.now() > end) {
                Object.defineProperty(Element.prototype, 'scrollHeight', read);
                const motions = first.getAnimations().filter((a) => a.id === 'motion');
                for (const a of motions) a.play();
                return done(thrown() ? { display: first.style.display, motions: motions.length } : null);
              }
              if (!armed && first.hasAttribute('data-leaving')) {
                armed = true;
                for (const a of first.getAnimations()) a.pause();
                const measuring = () => [...document.querySelectorAll('[data-leaving]')].some((el) => el.style.display === 'none');
                Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get() { if (measuring()) { measureFailures++; throw new Error('measure failed'); } return read.get.call(this); } });
                ((card) => { ${DISMISS}; })(document.querySelector('.next:not([data-leaving])'));
              }
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          })`);
          assert.ok(seen, "the second card's redraw measured the board while the first card folded");
          assert.deepEqual({ display: seen.display, moving: seen.motions > 0 }, { display: "", moving: true }, "the folding card shows and goes on folding");
          // A redraw from the event stream fails as an uncaught rejection, reported in a task after that frame.
          await page.waitFor("logged.length === measureFailures", 8000);
          const logged = await page.eval<string[]>("logged");
          assert.match(await page.eval<string>("document.querySelector('#status .status-line.bad .status-text')?.textContent ?? ''"), /measure failed/, "and said on the status line");
          // Uncaught, it is also an error of the page's.
          const uncaught = logged.filter((t) => t.startsWith("Page error:")).length;
          const reported = await takeErrors(page, "measure failed", uncaught);
          assert.equal(reported.length, uncaught, `each failure the page did not catch is reported, once: ${JSON.stringify({ logged, errors: reported })}`);
        },
        (own) => {
          // A project of its own, shown alone: the cards dismissed are this test's.
          for (const [id, text] of [["measure-fails-1", "Dismissed first?"], ["measure-fails-2", "Dismissed while the first folds?"]] as const) {
            asking(id, "measure fails", own, "failing-shop");
            own.ask({ sessionId: id, kind: "question", text, options: ["Yes", "No"] });
          }
          stayingFailure(own, "failing-shop");
        },
      ));

    // The event stream and a change ask for the state while it is fetched, and nothing waits on either's promise:
    // the second fetch, waiting behind the first, must not take its failure, which then nothing would log.
    it("logs a redraw that fails in a fetch of the state another one waits behind", async () => {
      const page = await open();
      await page.eval(LOW_DISK); // each fetch brings the state in full, which the page draws
      await page.eval(loggedErrors("redraw failed"));
      await page.eval(`Promise.all([import('/state.js'), import('/server.js')]).then(([{ page }, server]) => {
        const render = page.render;
        page.render = () => {
          page.render = render;
          throw new Error('redraw failed');
        };
        server.refresh();
        server.refresh();
      })`);
      await page.waitFor("logged.length > 0", 5000);
      assert.deepEqual(await page.eval<string[]>("logged"), ["Page error: redraw failed"], "logged once, as the page's error");
      assert.equal((await takeErrors(page, "redraw failed", 1)).length, 1, "and reported as one");
    });

    // A motion of the desk in the panel (a question rising into it) is not the board's behind it: a redraw there
    // that took it off to measure the board would restore the panel's scroll, which ends a smooth scroll mid-way.
    for (const [phone, width, height] of [[false, 1400, 900], [true, 390, 844]] as const) {
      it(`${phone ? "on a phone, " : ""}a redraw of the desk behind the session panel leaves the developer's scroll of the panel going`, async () => {
        const id = `behind-panel-${width}`;
        const done = asking(id, "asks behind the panel");
        const text = `Asked behind the panel at ${width}`;
        try {
          const page = await open(width, height);
          // A phone folds each project to a line: unfolded, the session's card shows a line for each question it asks.
          if (phone) await page.click(".pv-fold", "web-shop");
          await page.eval("location.hash = '#s=demo-checkout'");
          await page.waitFor(arrived("session"));
          await toConversation(page);
          await page.waitFor(`${arrived("session")} && document.querySelector('#session .msg.from-session') && ${STILL}`);
          const scrolled = page.eval<{ at: number | null; target: number; end: number; turns: number; redraws: number }>(`new Promise((done) => {
            const body = document.querySelector('#session .session-body');
            // Taller while it runs, so the measure would also clamp the panel's scroll.
            const motion = body.firstElementChild.animate([{ marginBottom: '4000px' }, { marginBottom: '4000px' }], { id: 'motion', duration: 60000 });
            const ends = [0, body.scrollHeight - body.clientHeight];
            let target = 0, at = null, turns = 0, still = 0, last = -1;
            // The developer scrolls the panel down and up, smoothly, until the desk behind it redraws, then lets the scroll end.
            const go = () => { target = ends[++turns % 2]; body.scrollTo({ top: target, behavior: 'smooth' }); };
            window.panelRedraws = 0;
            window.panelAt = null;
            new MutationObserver((_, observer) => {
              const lines = [...document.querySelectorAll('#view .pv-need')].filter((r) => r.textContent.includes(${JSON.stringify(text)})).length;
              if (lines <= panelRedraws) return;
              panelRedraws = lines;
              // Landed in the frame a leg of the scroll ended in, before the next began, it could not end one: the next question's is awaited.
              if (Math.abs(body.scrollTop - target) < 1) return;
              observer.disconnect();
              at = panelAt = body.scrollTop;
            }).observe(document.getElementById('view'), { childList: true, subtree: true });
            go();
            const tick = () => {
              const top = body.scrollTop;
              if (at === null && Math.abs(top - target) < 1) go();
              still = top === last ? still + 1 : 0;
              last = top;
              if ((at !== null && still >= 10) || window.panelGiveUp) {
                motion.cancel();
                done({ at, target, end: top, turns, redraws: panelRedraws });
              } else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          })`);
          for (let i = 1; i <= 5; i++) {
            store.ask({ sessionId: id, kind: "question", text: `${text}, ${i}?`, options: ["Yes", "No"] });
            await page.waitFor(`panelRedraws >= ${i}`);
            if ((await page.eval<number | null>("panelAt")) !== null) break;
          }
          await page.eval("window.panelGiveUp = panelAt === null");
          const seen = await scrolled;
          assert.ok(seen.at !== null && Math.abs(seen.at - seen.target) >= 1, `the desk redrew while the panel scrolled: ${JSON.stringify(seen)}`);
          assert.ok(Math.abs(seen.end - seen.target) < 1, `the panel's scroll went on to its end: ${JSON.stringify(seen)}`);
        } finally {
          done();
        }
      });
    }

    // A loaded machine draws few frames: the second card may go as the first ends its fold, and the card growing
    // in their place must not let the content dip below the scroll mid-way; cards below keep the scroll off the top.
    for (const slow of [false, true]) {
      const how = slow ? ", with cards below and a slow renderer," : "";
      it(`on a phone, dismisses a scrolled open card and the next one while the first still folds${how} nothing jumping`, () =>
        ownAsking(
          async (page) => {
            await page.resize(390, 1000);
            await page.click(".pv-fold", "web-shop");
            await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('First of two in a row?') && ${STILL}`);
            // 20 ms of work in every frame, as on a machine busy with other work.
            if (slow) await page.eval("(() => { const busy = () => { const end = performance.now() + 20; while (performance.now() < end); if (!window.rested) requestAnimationFrame(busy); }; requestAnimationFrame(busy); })()");
            const frames = await recordFrames(page, true, DISMISS, DISMISS);
            await page.eval("window.rested = true");
            // The cards below change pace there, as the card growing above them stops to fold: only the first card's content keeps one.
            const log = nothingJumps(frames, ["box"]);
            assert.ok(frames.some((f) => f.heights), `the second card left while the first still folded: ${log}`);
            // Out of the page for a moment as the redraw drops it, it must still lose the growth it had, and fold from where it shows.
            assert.ok(frames.every((f) => f.heights <= 1), `the second card only folds once it leaves: ${log}`);
          },
          (own) => {
            for (const [id, text] of [["twice-1", "First of two in a row?"], ["twice-2", "Second of two in a row?"]] as const) {
              asking(id, "dismissed in a row", own);
              own.ask({ sessionId: id, kind: "question", text, context: context(24), options: ["Yes", "No"] });
            }
            if (slow)
              for (let i = 1; i <= 4; i++) {
                asking(`twice-below-${i}`, `below the two ${i}`, own);
                own.ask({ sessionId: `twice-below-${i}`, kind: "question", text: `Below the two in a row, ${i}?`, options: ["Yes", "No"] });
              }
          },
          true,
        ),
      );
    }

    // Each redraw that moves a column starts again the folds still running there: a burst of them (the event
    // stream's) must not hold a card on its way out for longer than two lengths from its first start.
    it("a burst of redraws restarting a card's fold lets it leave within two lengths of its start", () =>
      ownAsking(
        async (page, own) => {
          await showAlone(page, "burst-shop", false);
          await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('Folds during a burst?') && ${STILL}`);
          // Every change of height the card runs, when it started and ends on the document's timeline, and the
          // last frame it was seen running in.
          const seen = page.eval<{ move: number; folds: { start: number; end: number; last: number }[]; gone: boolean }>(`new Promise((done) => {
            const card = document.querySelector('.next');
            const css = getComputedStyle(document.documentElement).getPropertyValue('--dur-3').trim();
            const move = css.endsWith('ms') ? parseFloat(css) : parseFloat(css) * 1000;
            const folds = [];
            const known = new Map();
            const until = performance.now() + 5000;
            ${DISMISS};
            const tick = (now) => {
              for (const a of card.getAnimations()) {
                if (a.id !== 'motion' || a.playState !== 'running' || a.currentTime === null || !a.effect.getKeyframes().some((k) => 'height' in k)) continue;
                if (!known.has(a)) folds.push(known.set(a, {}).get(a));
                const start = now - a.currentTime;
                Object.assign(known.get(a), { start, end: start + a.effect.getComputedTiming().endTime, last: now });
              }
              if (!card.isConnected || performance.now() > until) done({ move, folds, gone: !card.isConnected });
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          })`);
          // A card a redraw every 70 ms until the card is gone: the dismissal may reach the page late, and the fold start late.
          let over = false;
          seen.then(
            () => (over = true),
            () => (over = true),
          );
          for (let i = 1; !over; i++) {
            own.ask({ sessionId: `burst-${i}`, kind: "question", text: `Asked in the burst, ${i}?`, options: ["Yes", "No"] });
            await new Promise((r) => setTimeout(r, 70));
          }
          const { move, folds, gone } = await seen;
          const log = JSON.stringify({ move, folds });
          assert.ok(gone, `the card left: ${log}`);
          const [first] = folds;
          assert.ok(first && move > 0, `the card folded: ${log}`);
          assert.ok(folds.some((f) => f.start > first.start + move), `a redraw started its fold again past one length, where a whole length more would hold it: ${log}`);
          // Started again from where it was in the redraw's frame, each fold waits for the next frame to start, as the redraw's own do.
          assert.ok(folds.every((f, i) => i === 0 || f.end <= first.start + 2 * move + Math.max(0, f.start - folds[i - 1]!.last) + 1), `it never folds past two lengths from its start: ${log}`);
        },
        (own) => {
          // A project of its own, shown alone, one session's card staying open: the board keeps its shape.
          for (const [id, text] of [["burst-folds", "Folds during a burst?"], ["burst-open", "Stays open during the burst?"]] as const) {
            asking(id, "folds through a burst", own, "burst-shop");
            own.ask({ sessionId: id, kind: "question", text, options: ["Yes", "No"] });
          }
          // The sessions that ask in the burst, ready (more than its 5 s at one each 70 ms): each redraw then costs one question.
          for (let i = 1; i <= 80; i++) asking(`burst-${i}`, `asks in the burst ${i}`, own, "burst-shop");
        },
      ));

    // A board card whose session asks, with no other question open, rises from the cards waiting on something else
    // into the open card: its height changes with a hold of its stacking, and it slides up with another hold, which
    // ends with the slide. A redraw of another column of the same scroll starts the first two again, paused as they
    // were, with the fold of the card dismissed before it, and leaves the slide's alone. A card that stays in each
    // group the redraws change keeps that group's list on the page, so each redraw changes a list already shown.
    it("a redraw that starts again a paused change of height leaves it paused, with what holds its stacking, and a slide's stacking ends with its slide", () =>
      withBoards({ "paused-shop": "# paused-shop\n\n## Doing\n- Already under way\n\n## Waiting\n- Picked up and paused [lock] paused-picked\n  waits: what the session finds\n- Stays parked\n  waits: the designer's files\n\n## Todo\n\n## Done\n" }, () =>
        ownAsking(
          async (page, own) => {
            await showAlone(page, "paused-shop", false);
            await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('Folds and is paused?') && document.querySelector('.pv-card[data-title="Picked up and paused"]') && ${STILL}`);
            // Every motion of the page is held once the card dismissed starts folding, then again some way into the growth of the card that rises.
            const held = page.eval(`new Promise((done, fail) => {
              const card = document.querySelector('.next');
              window.pausedCard = card;
              ((card) => { ${DISMISS}; })(card);
              const end = performance.now() + 5000;
              const tick = () => {
                if (performance.now() > end) return fail(new Error('the card that rose never grew 40 ms in: a frame took longer than its whole growth'));
                if (!card.hasAttribute('data-leaving')) return requestAnimationFrame(tick);
                if (!window.foldHeld) {
                  for (const a of document.getAnimations()) if (a.id === 'motion') a.pause();
                  window.foldHeld = true;
                }
                window.grownCard = document.querySelector('.next:not([data-leaving])');
                const growth = grownCard?.getAnimations().find((a) => a.id === 'motion' && a.playState === 'running' && 'height' in a.effect.getKeyframes().at(-1));
                if (!(growth?.currentTime >= 40)) return requestAnimationFrame(tick);
                for (const a of document.getAnimations()) if (a.id === 'motion') a.pause();
                window.slideHold = grownCard.getAnimations().find((a) => a.effect.getKeyframes().some((k) => k.zIndex === '1'));
                done();
              };
              requestAnimationFrame(tick);
            })`);
            await page.waitFor("window.foldHeld");
            own.ask({ sessionId: "paused-picked", kind: "question", text: "Picked up and paused?", options: ["Yes", "No"] });
            await held;
            type Motion = { kind: string; state: string; left: number };
            const motions = (card: string) =>
              page.eval<Motion[]>(`${card}.getAnimations().filter((a) => a.id === 'motion').map((a) => {
                const end = a.effect.getKeyframes().at(-1);
                return { kind: 'height' in end ? 'height' : 'zIndex' in end ? 'zIndex ' + end.zIndex : 'transform' in end ? 'transform' : 'other', state: a.playState, left: Math.round(a.effect.getComputedTiming().endTime - a.currentTime) };
              }).filter((m) => m.kind !== 'other')`);
            const of = (ms: Motion[], kind: string) => ms.filter((m) => m.kind === kind);
            const grownBefore = await motions("grownCard");
            assert.deepEqual(grownBefore.map((m) => m.kind).sort(), ["height", "transform", "zIndex 1", "zIndex 2"], `the card that rose grows over the cards it crosses and slides up over them: ${JSON.stringify(grownBefore)}`);
            // A session with a result arrives In progress, a column sharing the page's scroll with Waiting on you.
            own.upsertSession({ id: "arrives-paused", provider: "Test", project: { name: "paused-shop", dir: "/home/demo/Projects/paused-shop" }, title: "arrives while paused", state: "working" });
            own.addResult({ sessionId: "arrives-paused", title: "Arrived while paused" });
            await page.waitFor("[...document.querySelectorAll('.pv-col[data-column=Doing] .pv-card')].some((c) => c.textContent.includes('arrives while paused'))");
            const grown = await motions("grownCard");
            const folding = await motions("pausedCard");
            const log = JSON.stringify({ grownBefore, grown, folding });
            assert.ok(of(folding, "height").length === 1 && of(grown, "height").length === 1 && of(grown, "zIndex 2").length === 1, `each change of height and its stacking runs once: ${log}`);
            assert.ok([...folding, ...grown].every((m) => m.state === "paused"), `all stay paused: ${log}`);
            assert.ok(of(grown, "height")[0]!.left > of(grownBefore, "height")[0]!.left, `the redraw started the card's change of height again: ${log}`);
            assert.equal(of(grown, "zIndex 2")[0]!.left, of(grown, "height")[0]!.left, `its stacking is held as long as its height changes: ${log}`);
            assert.equal(await page.eval("grownCard.getAnimations().includes(slideHold) && slideHold.playState"), "paused", `the slide's stacking is not started again: ${log}`);
            assert.equal(of(grown, "zIndex 1")[0]!.left, of(grown, "transform")[0]!.left, `the slide's stacking ends with its slide: ${log}`);
            await page.eval("new Promise((done) => { for (const a of document.getAnimations()) if (a.id === 'motion') a.play(); const tick = () => (pausedCard.isConnected ? requestAnimationFrame(tick) : done()); requestAnimationFrame(tick); })");
          },
          (own) => {
            asking("paused-fold", "a paused fold", own, "paused-shop");
            own.ask({ sessionId: "paused-fold", kind: "question", text: "Folds and is paused?", options: ["Yes", "No"] });
            stayingFailure(own, "paused-shop");
            own.upsertSession({ id: "paused-picked", provider: "Test", project: { name: "paused-shop", dir: "/home/demo/Projects/paused-shop" }, title: "picked up while paused", state: "working" });
          },
        ),
      ));

    it("on a phone, a redraw that changes the view at once mid-way stops the header and the status bar with the cards", () =>
      ownAsking(
        async (page) => {
          await page.resize(390, 1000);
          // A project of its own, shown alone: the demo's cards would fill the window, and the page would not slide.
          await showAlone(page, "instant-shop", true);
          await page.waitFor(`document.querySelector('.next:not([data-leaving])')?.textContent.includes('Dismissed, then all projects?') && ${STILL}`);
          // Dismissed 120 px past its top, the page slides down as it goes; 4 frames on, All projects redraws the view at once.
          const seen = await page.eval<{ top: number; moving: [string, number][]; left: [string, number, string][] } | null>(`new Promise((done) => {
            const card = document.querySelector('.next');
            const end = performance.now() + 5000;
            document.scrollingElement.scrollTop += card.getBoundingClientRect().top + 120;
            const top = card.getBoundingClientRect().top;
            ${DISMISS};
            const parts = ['header.top', '#status'].map((s) => document.querySelector(s));
            const motion = (el) => el.getAnimations().filter((a) => a.id === 'motion').length;
            const named = (el) => (el.matches('header') ? 'header' : el.id);
            let frames = 0;
            const tick = () => {
              if (performance.now() > end) return done(null);
              if (!card.hasAttribute('data-leaving') || ++frames < 4) return requestAnimationFrame(tick);
              const moving = parts.map((el) => [named(el), motion(el)]);
              document.querySelector('#projects button[data-key=""]').click();
              done({ top, moving, left: parts.map((el) => [named(el), motion(el), getComputedStyle(el).transform]) });
            };
            requestAnimationFrame(tick);
          })`);
          assert.ok(seen, "the card dismissed folds away");
          assert.ok(seen.top < -100, `the card's top starts out of sight: ${JSON.stringify(seen)}`);
          assert.ok(seen.moving.every(([, n]) => n > 0), `the header and the status bar slid with the page: ${JSON.stringify(seen)}`);
          assert.deepEqual(seen.left, [["header", 0, "none"], ["status", 0, "none"]], "they stand where the layout puts them, as the board does");
        },
        (own) => {
          asking("scrolled-instant", "stopped mid-way", own, "instant-shop");
          own.ask({ sessionId: "scrolled-instant", kind: "question", text: "Dismissed, then all projects?", context: context(28), options: ["Yes", "No"] });
          stayingFailure(own, "instant-shop");
        },
        true,
      ));

  });

  it("dates a result from an earlier day on its card and in its window, and gives today's its time only", async () => {
    const weeksAgo = new Store(store.paths.home, () => new Date(Date.now() - 21 * 86400_000));
    const old = weeksAgo.addResult({ sessionId: "demo-iva", title: "Rounding report from weeks ago", summary: "Old run.", url: "http://127.0.0.1:5173/" });
    try {
      const page = await open();
      // A result not seen yet shows on its session's card, its title then when it came on its tooltip's second line.
      const result = (title: string) => `[...document.querySelectorAll('.pv-r')].find((t) => t.textContent.includes(${JSON.stringify(title)}))`;
      await page.waitFor(result("Rounding report from weeks ago"));
      const day = new Date(old.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      assert.equal(await page.eval<string>(`${result("Rounding report from weeks ago")}.title.split('\\n')[1]`), `${day} ${new Date(old.at).toTimeString().slice(0, 5)}`);
      assert.match(await page.eval<string>("[...document.querySelectorAll('.pv-r')].map((r) => r.title.split('\\n')[1]).find((t) => /^\\d\\d:\\d\\d$/.test(t)) ?? ''"), /^\d\d:\d\d$/, "a result from today shows its time alone");
      await page.click(".pv-r", "Rounding report from weeks ago");
      await page.waitFor(arrived("result"));
      assert.match(await page.eval<string>("document.querySelector('#result .dhead .meta').textContent"), new RegExp(`·\\s*${day} `));
      await page.press("Escape");
    } finally {
      store.markResultSeen(old.id);
    }
  });

});
