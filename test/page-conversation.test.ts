// The page in a real headless Chrome: the window's conversation follows its end, and finds in it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { arrived, ownDesk, ownPhone, sessionChipOf, setupPage, SKIP, STILL, toConversation } from "./page-harness.ts";
import { type Page } from "./browser.ts";
import { type Store } from "../src/store/store.ts";

const BODY = "document.querySelector('#session .session-body')";
const FROM_END = `(() => { const b = ${BODY}; return b.scrollHeight - b.scrollTop - b.clientHeight; })()`;
const BUTTON_SHOWN = "!document.querySelector('#session .to-end').hidden";
const frames = (page: Page) => page.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");

/** A waiting session with a conversation long enough to scroll many screens. */
function longTalk(own: Store): void {
  own.upsertSession({ id: "long-talk", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "long talk", state: "waiting" });
  // Taller than any screen, with a word three times far apart.
  const lines = Array.from({ length: 90 }, (_, i) => `Line ${i} of the plan for the panel.`);
  for (const at of [5, 45, 85]) lines[at] = `Line ${at}: the swipe gestures go here.`;
  own.addMessage({ sessionId: "long-talk", from: "session", text: lines.join("\n\n") });
  for (let i = 0; i < 40; i++) own.addMessage({ sessionId: "long-talk", from: i % 2 ? "developer" : "session", text: `Round ${i}: the migration of the orders table, its indexes and the backfill of the totals, checked against a copy of production before going on to the next table.` });
  own.addMessage({ sessionId: "long-talk", from: "session", text: "Checking the schema", step: true });
  own.addMessage({ sessionId: "long-talk", from: "session", text: "The trigger on refunds needs a rewrite", step: true });
  own.addMessage({ sessionId: "long-talk", from: "session", text: "Done: the **Búsqueda** del `índice` is fast again, see [the notes](http://localhost:3000/notes)." });
}

async function openLongTalk(page: Page): Promise<void> {
  await page.eval("location.hash = '#s=long-talk'");
  await page.waitFor(arrived("session"));
  await toConversation(page);
  await page.waitFor(`${arrived("session")} && ${BODY}?.dataset.fetched === 'yes' && ${STILL}`);
  await frames(page);
}

/** Turns the phone, as its browser does: the viewport swaps its sides and the orientation changes. */
const turn = (page: Page, landscape: boolean) =>
  page.send("Emulation.setDeviceMetricsOverride", { width: landscape ? 844 : 390, height: landscape ? 390 : 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: landscape ? "landscapePrimary" : "portraitPrimary", angle: landscape ? 90 : 0 } });

describe("page: the window's conversation", SKIP, () => {
  setupPage();

  it("on a phone, stays on the latest message however often it turns, and a button brings it down once scrolled up", async () => {
    await ownPhone(async (page) => {
      await openLongTalk(page);
      assert.ok((await page.eval<number>(FROM_END)) < 2, "it opens on the latest message");
      assert.equal(await page.eval<boolean>(BUTTON_SHOWN), false, "no button at the end");
      for (const landscape of [true, false, true, false]) {
        await turn(page, landscape);
        await frames(page);
        await frames(page);
        assert.ok((await page.eval<number>(FROM_END)) < 2, `turned to ${landscape ? "landscape" : "portrait"}, it stays on the latest message: ${await page.eval<number>(FROM_END)} px from the end`);
        assert.equal(await page.eval<boolean>(BUTTON_SHOWN), false);
      }
      await page.eval(`(() => { const b = ${BODY}; b.scrollTop = b.scrollHeight - b.clientHeight - 100; })()`);
      await frames(page);
      assert.equal(await page.eval<boolean>(BUTTON_SHOWN), false, "a little up, the end is in sight: no button over it");
      await page.eval(`(() => { const b = ${BODY}; b.scrollTop = b.scrollHeight - b.clientHeight - 900; })()`);
      await frames(page);
      assert.equal(await page.eval<boolean>(BUTTON_SHOWN), true, "scrolled up, the button shows");
      await turn(page, true);
      await frames(page);
      await frames(page);
      assert.ok((await page.eval<number>(FROM_END)) > 100, "scrolled up to read, turning does not pull it down");
      const r = await page.eval<{ x: number; y: number; foot: number }>("(() => { const r = document.querySelector('#session .to-end').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom, foot: document.querySelector('#session .chat-footer').getBoundingClientRect().top }; })()");
      assert.ok(r.y <= r.foot, `the button sits above the answer box: ${r.y} over ${r.foot}`);
      assert.ok(await page.eval<boolean>("(() => { const b = document.querySelector('#session .to-end'); const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()"), "nothing covers it");
      await page.click("#session .to-end");
      await frames(page);
      assert.ok((await page.eval<number>(FROM_END)) < 2, "the button brings it to the end at once");
      assert.equal(await page.eval<boolean>(BUTTON_SHOWN), false, "and hides");
      await turn(page, false);
      await frames(page);
      await frames(page);
      assert.ok((await page.eval<number>(FROM_END)) < 2, "back at the end, it follows it again");
    }, longTalk);
  });

  it("on a touch phone, stops a glide still going before the jump to the end, and only there", async () => {
    await ownPhone(async (page) => {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
      await openLongTalk(page);
      /** Taps the button scrolled far up: what the body's overflow is at the jump, and in the frames after. */
      const jump = () => page.eval<{ at: string; after: string[]; fromEnd: number }>(`new Promise((done) => {
        const b = ${BODY};
        b.scrollTop = b.scrollHeight - b.clientHeight - 2000;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          document.querySelector('#session .to-end').click();
          const at = getComputedStyle(b).overflowY;
          const after = [];
          const frame = () => {
            after.push(getComputedStyle(b).overflowY);
            if (after.length < 4) requestAnimationFrame(frame);
            else done({ at, after, fromEnd: b.scrollHeight - b.scrollTop - b.clientHeight });
          };
          requestAnimationFrame(frame);
        }));
      })`);
      // iOS ends a glide only when its element can no longer scroll; a scrollTop set alone loses to it.
      const touch = await jump();
      assert.equal(touch.at, "hidden", "at the jump the conversation cannot scroll, which ends a glide on iOS");
      assert.equal(touch.after.at(-1), "auto", `it scrolls again two frames later: ${touch.after.join(", ")}`);
      assert.ok(touch.fromEnd < 2, `at the end: ${touch.fromEnd} px from it`);
      assert.equal(await page.eval<boolean>(BUTTON_SHOWN), false);
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "fine" }, { name: "hover", value: "hover" }] });
      assert.equal(await page.eval<boolean>("matchMedia('(pointer: coarse)').matches"), false);
      const mouse = await jump();
      assert.deepEqual([mouse.at, ...mouse.after], ["auto", "auto", "auto", "auto", "auto"], "with a mouse its scrollbar never goes: no flicker");
      assert.ok(mouse.fromEnd < 2);
    }, longTalk);
  });

  it("finds in the conversation: each match in turn, accents aside, inside a fold too, marked, and Escape closes only the search", async () => {
    await ownDesk(async (page) => {
      await openLongTalk(page);
      await page.click("#session .dhead .find-open");
      await page.waitFor("document.activeElement?.matches('#session .find-bar input')");
      const count = "document.querySelector('#session .find-count').textContent";
      const nowIn = "(() => { const h = CSS.highlights.get('find-now'); const [r] = h ? [...h] : []; return r ? r.startContainer.parentElement.closest('.msg').textContent : ''; })()";
      const inSight = "(() => { const h = CSS.highlights.get('find-now'); const [r] = [...h]; const box = r.getBoundingClientRect(); const b = document.querySelector('#session .session-body').getBoundingClientRect(); const foot = document.querySelector('#session .chat-footer').getBoundingClientRect().top; return box.top >= b.top && box.bottom <= foot; })()";
      const clear = "(() => { const i = document.querySelector('#session .find-bar input'); i.value = ''; i.dispatchEvent(new Event('input')); })()";
      await page.type("busqueda del indice");
      await page.waitFor(`${count} === '1 of 1'`);
      assert.equal(await page.eval<string>("[...CSS.highlights.get('find-now')][0].toString()"), "Búsqueda del índice", "without its accents, across its bold and code, the words are found and marked whole");
      await page.eval(clear);
      await page.type("localhost");
      await page.waitFor(`${count} === 'No matches'`); // a link's target is not what the message shows
      await page.eval(clear);
      // At the end, as the panel opens: what the search shows must not be pulled back there.
      await page.eval(`(() => { const b = ${BODY}; b.scrollTop = b.scrollHeight; })()`);
      await frames(page);
      assert.ok((await page.eval<number>(FROM_END)) < 2);
      await page.click("#session .find-bar input");
      await page.type("round 1");
      await page.waitFor(`${count} === '11 of 11'`); // Round 1 and Round 10 to 19
      assert.match(await page.eval<string>(nowIn), /Round 19:/, "a match screens up is brought into sight");
      assert.ok(await page.eval<boolean>(inSight));
      assert.ok((await page.eval<number>(FROM_END)) > 400, "away from the end");
      await page.press("Enter");
      await page.waitFor(`${count} === '10 of 11'`);
      await page.eval("new Promise((r) => setTimeout(r, 300))");
      assert.match(await page.eval<string>(nowIn), /Round 18:/);
      assert.ok(await page.eval<boolean>(inSight), "and not pulled back to the end");
      await page.eval(clear);
      await page.type("round 3");
      await page.waitFor(`${count} === '11 of 11'`); // Round 3 and Round 30 to 39
      assert.match(await page.eval<string>(nowIn), /Round 39:/, "it starts from the newest match");
      assert.ok(await page.eval<boolean>(inSight), "shown in sight, above the answer box");
      assert.equal(await page.eval<number>("CSS.highlights.get('find').size"), 10, "the other matches are marked too");
      await page.press("Enter");
      await page.waitFor(`${count} === '10 of 11'`);
      assert.match(await page.eval<string>(nowIn), /Round 38:/, "Enter goes to the earlier one");
      assert.ok(await page.eval<boolean>(inSight));
      await page.eval("new Promise((r) => setTimeout(r, 300))");
      assert.ok(await page.eval<boolean>(inSight), "a match is not pulled back to the end");
      await page.click("#session .find-bar button[aria-label='Later match']");
      await page.waitFor(`${count} === '11 of 11'`);
      await page.press("Escape");
      await page.waitFor("!document.querySelector('#session .find-bar')");
      assert.equal(await page.eval<boolean>("document.getElementById('session').open"), true, "Escape from the bar's buttons too closes only the search");
      await page.click("#session .dhead .find-open");
      await page.waitFor("document.activeElement?.matches('#session .find-bar input')");
      await page.eval(clear);
      await page.type("refunds");
      await page.waitFor(`${count} === '1 of 1'`);
      assert.match(await page.eval<string>(nowIn), /trigger on refunds/, "a match in folded steps opens their fold");
      assert.ok(await page.eval<boolean>(inSight));
      await page.eval(clear);
      await page.type("gestures");
      await page.waitFor(`${count} === '3 of 3'`); // three times in one message: each is a match
      assert.match(await page.eval<string>(nowIn), /Line 85:/);
      const wordInSight = "(() => { const [r] = [...CSS.highlights.get('find-now')]; const box = r.getBoundingClientRect(); const b = document.querySelector('#session .session-body').getBoundingClientRect(); const foot = document.querySelector('#session .chat-footer').getBoundingClientRect().top; return r.toString() === 'gestures' && box.top >= b.top && box.bottom <= foot; })()";
      assert.ok(await page.eval<boolean>(wordInSight), "the word itself is in sight, not its message's top");
      await page.press("Enter");
      await page.waitFor(`${count} === '2 of 3'`);
      assert.ok(await page.eval<boolean>(wordInSight), "the earlier one in the same message too");
      await page.press("Enter");
      await page.waitFor(`${count} === '1 of 3'`);
      assert.ok(await page.eval<boolean>(wordInSight));
      await page.press("Escape");
      await page.waitFor("!document.querySelector('#session .find-bar')");
      assert.equal(await page.eval<boolean>("document.getElementById('session').open"), true, "Escape closes the search, not the panel");
      assert.equal(await page.eval<number>("CSS.highlights.size"), 0, "and its marks");
      for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
      await page.waitFor("document.activeElement?.matches('#session .find-bar input')");
    }, longTalk);
  });

  it("finds a past answer given on the desk in its session's conversation, the place decisions are looked up", async () => {
    await ownDesk(
      async (page) => {
        await page.eval("location.hash = '#s=decided'");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${BODY}?.dataset.fetched === 'yes' && ${STILL}`);
        await page.click("#session .dhead .find-open");
        await page.waitFor("document.activeElement?.matches('#session .find-bar input')");
        await page.type("per line");
        await page.waitFor("document.querySelector('#session .find-count').textContent === '1 of 1'");
        const found = await page.eval<{ text: string; mine: boolean; who: string }>(`(() => {
          const [r] = [...CSS.highlights.get('find-now')];
          const msg = r.startContainer.parentElement.closest('.msg');
          return { text: r.toString(), mine: msg.classList.contains('from-developer'), who: msg.textContent };
        })()`);
        assert.equal(found.text, "Per line", "the answer's words, marked");
        assert.ok(found.mine && found.who.includes("You, from the desk"), `in the developer's own message, sent from the desk: ${found.who}`);
      },
      (own) => {
        own.upsertSession({ id: "decided", provider: "Test", project: { name: "invoices-api", dir: "/home/demo/Projects/invoices-api" }, title: "decided earlier", state: "waiting" });
        const stop = own.listen("decided");
        own.answerFromDesk(own.ask({ sessionId: "decided", kind: "question", text: "Round VAT per line or on the total?", options: ["Per line", "On the total"] }).id, "Per line");
        own.takeInbox("decided");
        stop();
        own.addMessage({ sessionId: "decided", from: "session", text: "Done: VAT is now rounded on each line." });
      },
    );
  });

  it("shows a compaction under way as work on the session's chip and in its conversation, then a line across the conversation where it ended", async () => {
    const chip = sessionChipOf("compacting its context");
    await ownDesk(
      async (page, own) => {
        await page.waitFor(`${chip}?.querySelector('small')?.textContent === 'Waiting for you'`);
        own.startCompaction("compactor", "manual");
        await page.waitFor(`${chip}?.querySelector('small')?.textContent === 'Working'`);
        assert.deepEqual(await page.eval(`(() => { const d = ${chip}.querySelector('.live > .dot'); return [d.classList.contains('st-working'), d.title]; })()`), [true, "The session is working"], "its dot at work, named so");
        await page.click(".pv-ses", "compacting its context");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .working-now .msg-meta')?.textContent.trim() === 'Compacting…'`);
        assert.equal(own.getSession("compactor")?.state, "waiting", "shown at work, its state, and so how the desk delivers to it, unchanged");

        const mark = own.endCompaction("compactor", { compacted: true });
        await page.waitFor("document.querySelector('#session .cmark') && !document.querySelector('#session .working-now')");
        assert.deepEqual(
          await page.eval(`(() => { const m = document.querySelector('#session .cmark'); return [m.textContent, m.getAttribute('role'), m.previousElementSibling?.textContent.includes('Ready for a compaction.')]; })()`),
          [`Context compacted · ${await page.eval<string>(`new Date(${JSON.stringify(mark?.at)}).toTimeString().slice(0, 5)`)} (manual)`, "note", true],
          "at its place in time, after what was said before it",
        );
        await page.press("Escape");

        // One that never ended (cancelled in its terminal, which tells nothing) stops showing after 10 minutes.
        own.updateSession("compactor", (s) => ({ ...s, compacting: { trigger: "auto", since: new Date(Date.now() - 11 * 60_000).toISOString() } }));
        await page.eval("dispatchEvent(new Event('online'))");
        await page.waitFor(`${chip}?.querySelector('small')?.textContent === 'Waiting for you'`);
      },
      (own) => {
        own.upsertSession({ id: "compactor", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "compacting its context", state: "waiting" });
        own.addMessage({ sessionId: "compactor", from: "session", text: "Ready for a compaction." });
      },
    );
  });

  it("shows an attached image once decoded, and a redraw does not hide it again", async () => {
    await ownDesk(
      async (page) => {
        await page.eval("location.hash = '#s=pictures'");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        const img = "document.querySelector('#session .msg-imgs img')";
        await page.waitFor(`${img}?.complete && !${img}.hasAttribute('data-decoding')`);
        // A redraw morphs a fresh picture, still being decoded, into the one on the page: the page's stays as it is.
        const kept = await page.eval<boolean>(`(async () => {
          const { patch, shownDecoded, h } = await import("/dom.js");
          const live = ${img};
          const row = live.parentElement;
          patch(row, [...row.children].map((c) => (c === live ? shownDecoded(h("img", { src: live.getAttribute("src"), alt: live.alt })) : c.cloneNode(true))));
          return ${img} === live && !live.hasAttribute("data-decoding") && getComputedStyle(live).visibility === "visible";
        })()`);
        assert.ok(kept, "the picture on the page keeps showing through a redraw");
      },
      (own) => {
        own.upsertSession({ id: "pictures", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "sent pictures", state: "waiting" });
        const png = fs.readFileSync(path.join(import.meta.dirname, "../scripts/demo-images/pay-button-a.png"));
        own.addMessage({ sessionId: "pictures", from: "developer", text: "Like this", via: "desk", images: [own.addImage(png)] });
      },
    );
  });

  it("shows an attached image the desk deleted as «Image deleted» in the conversation, the size of a thumbnail", async () => {
    const gone: string[] = [];
    await ownDesk(
      async (page) => {
        await page.eval("location.hash = '#s=pictures'");
        const placeholders = (where: string) => page.eval<string[]>(`[...document.querySelectorAll('${where} .msg-imgs .img-gone')].map((p) => p.textContent)`);
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelectorAll('#session .msg-imgs .img-gone').length === 2`);
        assert.deepEqual(await placeholders("#session"), ["Image deleted", "Image deleted"], "the message's and the answer's");
        const sizes = await page.eval<{ kept: number[]; gone: number[] }>(`(() => {
          const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
          const kept = document.querySelector('#session .msg-imgs img');
          return { kept: kept.complete && kept.naturalWidth > 0 ? box(kept) : [], gone: box(document.querySelector('#session .msg-imgs .img-gone')) };
        })()`);
        assert.equal(sizes.kept[1], 72, "the image still kept shows as before");
        assert.deepEqual(sizes.gone, [96, 72], "the placeholder takes a thumbnail's room");
        const colour = () => page.eval<string>("getComputedStyle(document.querySelector('#session .img-gone')).color");
        assert.equal(await colour(), "rgb(88, 98, 116)", "the muted text of the light theme");
        await page.eval("document.documentElement.dataset.theme = 'dark'");
        assert.equal(await colour(), "rgb(159, 167, 181)", "and of the dark one");
        await page.eval("document.documentElement.dataset.theme = 'light'");
        const origin = await page.eval<string>("location.origin");
        const failed = page.errors.splice(0);
        assert.ok(failed.length > 0 && failed.every((e) => gone.some((id) => e === `Failed to load resource: the server responded with a status of 404 (Not Found) ${origin}/images/${id}`)), failed.join("\n"));
      },
      (own) => {
        own.upsertSession({ id: "pictures", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "sent pictures", state: "waiting" });
        const png = fs.readFileSync(path.join(import.meta.dirname, "../scripts/demo-images/pay-button-a.png"));
        const [deleted, kept, answered] = [own.addImage(png), own.addImage(png), own.addImage(png)];
        own.addMessage({ sessionId: "pictures", from: "developer", text: "Like these", via: "desk", images: [deleted, kept] });
        const stop = own.listen("pictures");
        own.answerFromDesk(own.ask({ sessionId: "pictures", kind: "question", text: "Which mock?" }).id, "this one", [answered]);
        own.takeInbox("pictures");
        stop();
        for (const id of [deleted, answered]) fs.rmSync(own.imageFile(id)?.file ?? "");
        gone.push(deleted, answered);
      },
    );
  });
});
