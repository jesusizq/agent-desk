// The page in a real headless Chrome, over the demo store: reviews.
import * as fs from "node:fs";
import * as http from "node:http";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { handleHook, readHookInput } from "../adapters/claude-code/hooks.ts";
import { Store } from "../src/store/store.ts";
import { arrived, base, browser, DRAWN, elsewhere, fetchNow, OFF_SCALE, open, openPhone, pages, setupPage, SKIP, STILL, store, until } from "./page-harness.ts";
import { renderOptionsPage } from "../src/cli/review-options.ts";
import { shownOf } from "./helpers.ts";
import { type Page } from "./browser.ts";

/**
 * Holds the page's next save try after a failure (RETRY_MS, 1 s) until the test runs it (RUN_HELD), so a loaded
 * machine's clock never adds a try to those counted.
 */
const HOLD_RETRIES = `const later = window.setTimeout, drop = window.clearTimeout, held = new Map();
  let n = 0;
  window.realSetTimeout = later;
  window.realClearTimeout = drop;
  window.setTimeout = (f, ms, ...a) => (ms === 1000 ? (held.set(--n, () => f(...a)), n) : later(f, ms, ...a));
  window.clearTimeout = (id) => (held.delete(id) ? undefined : drop(id));
  window.retryNow = () => { const run = [...held.values()]; held.clear(); run.forEach((f) => f()); return run.length; };`;
/** Gives the page its own timers back and runs the tries HOLD_RETRIES held; evaluates to how many it ran. */
const RUN_HELD = "(window.setTimeout = window.realSetTimeout, window.clearTimeout = window.realClearTimeout, window.retryNow())";

describe("page: reviews", SKIP, () => {
  setupPage();

  describe("reviews", () => {
    /** A review page as a session writes one: `n` cards to keep, a counter, and a button that copies the answers; `tall` makes it scroll. */
    const reviewHtml = (n: number, tall = false) => `<!doctype html><html><head><title>cards</title><style>article { ${tall ? "height: 600px;" : ""} }</style></head><body>
<header><span id="count" data-agent-desk-progress></span><button id="copy" data-agent-desk-answers>Copy answers</button></header>
${Array.from({ length: n }, (_, i) => `<article data-i="${i}"><button class="keep">Keep ${i}</button></article>`).join("\n")}
<script>
const answers = JSON.parse(localStorage.getItem("answers") || "{}");
const paint = () => { document.getElementById("count").textContent = Object.keys(answers).length + "/" + ${n}; for (const a of document.querySelectorAll("article")) a.dataset.kept = answers[a.dataset.i] ? "yes" : ""; };
document.body.addEventListener("click", (e) => {
  const b = e.target.closest(".keep");
  if (!b) return;
  answers[b.parentElement.dataset.i] = "yes";
  localStorage.setItem("answers", JSON.stringify(answers));
  paint();
});
document.getElementById("copy").addEventListener("click", () => navigator.clipboard.writeText("kept: " + Object.keys(answers).sort().join(", ")));
paint();
</script></body></html>`;
    /** A session in web-shop, and a review it publishes. */
    function publish(sid: string, title: string, session: Partial<Parameters<Store["upsertSession"]>[0]> = {}, html = reviewHtml(3), at?: Store) {
      store.upsertSession({ id: sid, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: `${title} session`, ...session });
      return (at ?? store).publishReview({ sessionId: sid, title, html });
    }
    /** The desk with a review open, its page loaded in its frame. */
    async function openReview(title: string, page?: Page): Promise<Page> {
      const p = page ?? (await open());
      await p.click(".rv-sline", title);
      await p.waitFor(`${arrived("review")} && document.querySelector('#review iframe')`);
      await p.inFrame("/review/", "true");
      return p;
    }
    /** The review's line on the card of its session. */
    const cardLine = (title: string) => `[...document.querySelectorAll('.rv-sline')].find((l) => l.title === ${JSON.stringify(title)})`;
    /** How many things call for the developer, as the tab's title counts them. */
    const calls = (page: Page) => page.eval<number>("Number(/^\\((\\d+)\\)/.exec(document.title)?.[1] ?? 0)");
    /** A real click on the card's button inside the frame, as the developer's. */
    const keepInFrame = (page: Page, i: number) => page.inFrame("/review/", `document.querySelector('[data-i="${i}"] .keep').click(), true`);

    it("lists each review on its session's card with its round, how far along and the way in, until it is closed", async () => {
      const first = publish("rv-list", "Hero copy");
      store.publishReview({ sessionId: "rv-list", title: "hero copy ", html: reviewHtml(5) });
      store.changeReviewState(first.id, { round: 2, ops: [{ op: "set", key: "answers", value: '{"0":"yes","1":"yes"}' }], progress: "2 of 5" }, "remote");
      const page = await open();
      await page.waitFor(cardLine("hero copy"));
      assert.match(await page.eval<string>(`${cardLine("hero copy")}.textContent`), /^Reviewhero copy · Round 2 · New · 2 of 5Open ›$/, "its round, not opened yet, how far along, and the way in");
      assert.equal(await page.eval<boolean>(`${cardLine("hero copy")}.closest('.pv-card').textContent.includes('Hero copy session')`), true, "on the card of its session");
      store.closeReview(first.id);
      await page.waitFor(`!${cardLine("hero copy")}`);
    });

    it("names on a review's line the open reviews of its session it may be the next round of, while they are open", async () => {
      const older = publish("rv-may", "Karen, ronda 4");
      const other = store.publishReview({ sessionId: "rv-may", title: "BPA, ronda 2", html: reviewHtml(2), separate: true });
      const added = store.publishOpenedPage({ sessionId: "rv-may", title: "Checkout flow", html: reviewHtml(2) }).review;
      assert.deepEqual(added.mayContinue, [other.id, older.id]);
      const page = await open();
      const line = `${cardLine("Checkout flow")}?.textContent`;
      await page.waitFor(line);
      assert.match(await page.eval<string>(line), /^Review\s*Checkout flow · New · Not started · may be the next round of «BPA, ronda 2», «Karen, ronda 4»: close the one it replaces/);
      store.closeReview(other.id);
      await page.waitFor(`${line}.includes('may be the next round of «Karen, ronda 4»: close')`);
      store.closeReview(older.id);
      await page.waitFor(`!${line}.includes('may be the next round')`);
      store.closeReview(added.id);
    });

    it("calls for a round not opened yet as for a question, New on its session's card, until it is opened on any device; its next round again", async () => {
      // Hidden, with notifications allowed: a new round notifies as a question does.
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `Object.defineProperty(document, "hidden", { get: () => true });
          window.raised = [];
          window.Notification = class { static permission = "granted"; constructor(title, o) { raised.push(title + " · " + o.body); } };`,
      });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      const before = await calls(page);
      const r = publish("rv-needs", "Logo variants");
      const shown = `${cardLine("Logo variants")}?.textContent`;
      await page.waitFor(shown);
      assert.match(await page.eval<string>(shown), /^Review\s*Logo variants · New.*Open ›$/);
      assert.equal(await page.eval<boolean>(`${cardLine("Logo variants")}.closest('.pv-card').textContent.includes('Logo variants session')`), true, "on the card of its session");
      assert.equal(await calls(page), before + 1, "counted with the questions");
      assert.deepEqual(await page.eval<string[]>("raised"), ["New review from web-shop › Logo variants session · Logo variants"]);
      // Its line opens it: no longer New nor counted, it stays on the card, at the developer's pace.
      await page.click(".rv-sline", "Logo variants");
      await page.waitFor(`${arrived("review")} && document.querySelector('#review iframe')`);
      for (const end = Date.now() + 5000; store.getReview(r.id)?.openedAt === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.ok(store.getReview(r.id)?.openedAt, "the opening reached the store");
      await page.click(".rv-back");
      await page.waitFor(`!document.getElementById('review').open && ${shown}?.endsWith('Continue ›') && !${shown}.includes('New')`);
      assert.equal(await calls(page), before);
      // A next round needs the developer again; opened on another device, it is no longer New here either.
      store.publishReview({ sessionId: "rv-needs", title: "Logo variants", html: reviewHtml(2) });
      await page.waitFor(`${shown}?.includes('Round 2 · New')`);
      assert.equal(await calls(page), before + 1);
      assert.equal((await page.eval<string[]>("raised")).at(-1), "Review round 2 from web-shop › Logo variants session · Logo variants");
      store.markReviewOpened(r.id);
      await page.waitFor(`!${shown}.includes('New')`);
      assert.equal(await calls(page), before);
      store.closeReview(r.id);
    });

    it("marks a review New again, saying so, when a newer round replaced what the developer saw", async () => {
      const r = publish("rv-round", "Footer copy");
      store.changeReviewState(r.id, { round: 1, ops: [{ op: "set", key: "answers", value: "{}" }] }, "local");
      store.markReviewOpened(r.id);
      const page = await open();
      await page.waitFor(cardLine("Footer copy"));
      assert.equal(await page.eval<boolean>(`${cardLine("Footer copy")}.textContent.includes('New')`), false, "seen, and nothing newer");
      store.publishReview({ sessionId: "rv-round", title: "Footer copy", html: reviewHtml(2) });
      await page.waitFor(`${cardLine("Footer copy")}?.textContent.includes('Round 2 · New')`);
      await openReview("Footer copy", page);
      await page.click(".rv-back");
      await page.waitFor(`!${cardLine("Footer copy")}.textContent.includes('New')`);
      store.closeReview(r.id);
    });

    it("takes as opened only the developer's opening, never a reload or a back and forward of the tab showing it", async () => {
      const r = publish("rv-restored", "Pricing table");
      const page = await openReview("Pricing table");
      const first = store.getReview(r.id)?.openedAt;
      assert.ok(first, "a click opens it");
      // Every write the page sends, and how many are on their way: an opening posts /opened before the review shows.
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `window.writes = []; window.writing = 0; { const real = window.fetch; window.fetch = (url, init) => {
          if (init?.method !== "POST") return real(url, init);
          window.writes.push(new URL(String(url), location.href).pathname); window.writing++;
          return real(url, init).finally(() => window.writing--);
        }; }`,
      });
      const noOpening = async (why: string) => {
        assert.deepEqual(await page.eval<string[]>("window.writes.filter((w) => w.endsWith('/opened'))"), [], why);
        assert.equal(store.getReview(r.id)?.openedAt, first, why);
      };
      // A newer round while the tab shows the older one (what round 1's page saved, saved first): the reload shows it again, as it was, unseen.
      for (const end = Date.now() + 5000; store.getReview(r.id)?.progress === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      await page.waitFor(`!JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]?.progress`);
      const round2 = store.publishReview({ sessionId: "rv-restored", title: "Pricing table", html: reviewHtml(2) }).rounds.at(-1)?.at ?? "";
      const shown = `${arrived("review")} && location.hash === '#rv=${r.id}' && document.querySelector('.rv-saved')?.textContent.startsWith('Saved') && window.writing === 0`;
      await page.reloadedBy(() => page.send("Page.reload"));
      await page.waitFor(shown);
      await page.inFrame("/review/", "true");
      assert.equal(await page.eval<string>("performance.getEntriesByType('navigation')[0].type"), "reload");
      await noOpening("a reload is no opening");
      // Closed, then forward again to its entry: shown, still no opening.
      await page.click(".rv-name");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('review').open && location.hash === ''");
      await page.eval("history.forward()");
      await page.waitFor(shown);
      await noOpening("going forward to it is no opening");
      await page.click(".rv-name");
      await page.press("Escape");
      await page.waitFor(`!document.getElementById('review').open && ${cardLine("Pricing table")}?.textContent.includes('New')`);
      // The developer's click on its line opens the newer round.
      await openReview("Pricing table", page);
      for (const end = Date.now() + 5000; (store.getReview(r.id)?.openedAt ?? "") < round2 && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.ok((store.getReview(r.id)?.openedAt ?? "") >= round2, "the click opens the newer round");
      // Opened again, the store is told whatever the page's copy says: a newer round may not have reached the page yet.
      const openedFirst = store.getReview(r.id)?.openedAt;
      await page.click(".rv-name");
      await page.press("Escape");
      await page.waitFor(`!document.getElementById('review').open && !${cardLine("Pricing table")}?.textContent.includes('New')`);
      await openReview("Pricing table", page);
      await page.waitFor("window.writes.filter((w) => w.endsWith('/opened')).length === 2 && window.writing === 0");
      assert.equal(store.getReview(r.id)?.openedAt, openedFirst, "the store keeps the round's first opening");
      // A link to it opened in a new tab is the developer's opening too.
      const linked = publish("rv-linked", "Shipping copy");
      const tab = await browser.newPage(1400, 900);
      pages.push(tab);
      await tab.goto(`${base}/#rv=${linked.id}`);
      await tab.waitFor(arrived("review"));
      for (const end = Date.now() + 5000; store.getReview(linked.id)?.openedAt === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.ok(store.getReview(linked.id)?.openedAt, "a fresh navigation to its link opens it");
      store.closeReview(r.id);
      store.closeReview(linked.id);
    });

    it("takes a malformed review link as no review, and the desk still follows the store", async () => {
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.goto(`${base}/#rv=%`);
      await page.waitFor(DRAWN);
      // Only the desk's live updates, started after the link is read at load, bring it in.
      const r = publish("rv-malformed", "Malformed link");
      await page.waitFor(cardLine("Malformed link"));
      assert.equal(await page.eval<boolean>("document.getElementById('review').open"), false);
      store.closeReview(r.id);
    });

    it("shows New on its session's card a review published before the desk first counted reviews, never calling for it", async () => {
      const before = new Store(store.paths.home, () => new Date(Date.now() - 3 * 24 * 3600_000));
      const r = publish("rv-still", "Footer links", {}, reviewHtml(3), before);
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.goto(base + "/");
      await page.waitFor(cardLine("Footer links"));
      assert.match(await page.eval<string>(`${cardLine("Footer links")}.textContent`), /New/);
      const counted = await calls(page);
      store.closeReview(r.id);
      await page.waitFor(`!${cardLine("Footer links")}`);
      assert.equal(await calls(page), counted, "never counted with the questions");
    });

    it("opens a review filling the window in a sandbox, keeps what is marked in it, and closes with Escape or going back", async () => {
      const r = publish("rv-open", "Button labels");
      const page = await openReview("Button labels");
      const box = await page.eval<{ w: number; h: number; vw: number; vh: number }>("(() => { const r = document.getElementById('review').getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()");
      assert.deepEqual([box.w, box.h], [box.vw, box.vh], "the review fills the window");
      assert.deepEqual(
        await page.eval<string[]>("['sandbox', 'referrerpolicy', 'allow'].map((a) => document.querySelector('#review iframe').getAttribute(a))"),
        ["allow-scripts", "no-referrer", ""],
        "scripts only, no referrer, no permissions",
      );
      assert.equal(await page.eval<string>("new URL(document.querySelector('#review iframe').src).pathname"), `/review/${r.id}`);
      assert.equal(await page.eval<string>("location.hash"), `#rv=${r.id}`);
      assert.match(await page.eval<string>("document.querySelector('.rv-bar').textContent"), /Button labels.*web-shop.*0 of 3/);
      await keepInFrame(page, 1);
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 3'");
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Saved')");
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"1":"yes"}' });
      assert.deepEqual(store.getReview(r.id)?.progress, { done: 1, total: 3 });
      // Escape, with the desk's bar focused (inside the frame, the keys are the page's own).
      await page.click(".rv-name");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('review').open && location.hash === ''");
      await page.waitFor(`${cardLine("Button labels")}.textContent.includes('1 of 3')`);
      assert.equal(await page.eval<boolean>(`${cardLine("Button labels")}.textContent.includes('New')`), false, "opened: no longer new");
      assert.ok(store.getReview(r.id)?.openedAt);
      await openReview("Button labels", page);
      assert.equal(await page.inFrame<string>("/review/", "document.querySelector('[data-i=\"1\"]').dataset.kept"), "yes", "the page opens with what was kept");
      await page.eval("history.back()");
      await page.waitFor("!document.getElementById('review').open");
      store.closeReview(r.id);
    });

    it("sends to the session that asked exactly the line shown, with the answers the page copied, and keeps it on its session's card", async () => {
      const r = publish("rv-send", "Error messages", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Error messages");
      await keepInFrame(page, 0);
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 3'");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send pre')`);
      assert.equal(await page.eval<boolean>("document.querySelector('#review-send input[value=session]').checked"), true);
      assert.equal(await page.eval<boolean>("document.querySelector('.rv-keep input').checked"), true, "1 of 3: kept to go on later");
      await page.waitFor("document.querySelector('.rv-answers pre')?.textContent === 'kept: 0'");
      assert.equal(await page.eval<boolean>("document.querySelector('.rv-answers').open && document.querySelector('.rv-answers pre').getBoundingClientRect().height > 0"), true, "the answers recorded are in view");
      const line = await page.eval<string>("document.querySelector('#review-send .rv-line-text').textContent");
      assert.equal(line, `Review «Error messages» sent from agent-desk (round 1, 1 of 3 reviewed). Read the answers with: agent-desk review ${r.id}`);
      await page.click("#review-send button[type=submit]");
      await page.waitFor("!document.getElementById('review-send').open");
      assert.deepEqual(store.takeInbox("rv-send").map((e) => e.answer), [line], "delivered word for word");
      assert.equal(store.getReview(r.id)?.sends.length, 1);
      assert.equal(await page.eval<boolean>("document.getElementById('review').open"), true, "kept: the review stays open to go on");
      // Sent with 1 of 3 and kept open, it reads as sent, never as a review untouched since: in its bar and on its line.
      const at = store.getReview(r.id)?.sends[0]?.at ?? "";
      const sentAt = await page.eval<string>(`new Date(${JSON.stringify(at)}).toTimeString().slice(0, 5)`);
      await page.waitFor(`document.querySelector('.rv-sent-at')?.textContent === ${JSON.stringify(`Sent ${sentAt}`)}`);
      await page.click(".rv-back");
      await page.waitFor(`!document.getElementById('review').open && ${cardLine("Error messages")}`);
      assert.match(await page.eval<string>(`${cardLine("Error messages")}.textContent`), new RegExp(`^Review\\s*Error messages · 1 of 3 · Sent ${sentAt}Continue ›$`));
      // Copied for another conversation afterwards: its line says so.
      store.sendReview(r.id, "other", shownOf(store, r.id));
      const copied = await page.eval<string>(`new Date(${JSON.stringify(store.getReview(r.id)?.sends[1]?.at ?? "")}).toTimeString().slice(0, 5)`);
      await page.waitFor(`${cardLine("Error messages")}?.textContent.includes(${JSON.stringify(`· 1 of 3 · Copied ${copied}`)})`);
      // Kept as a decision, never as a question open to answer.
      assert.equal(await page.eval<boolean>("[...document.querySelectorAll('.pv-need, .next')].some((n) => n.textContent.includes('Error messages'))"), false);
      const kept = store.listQuestions().find((q) => q.review?.id === r.id);
      assert.deepEqual([kept?.answer?.text, kept?.answer?.via], ["kept: 0", "review"], "what the page copied, as its answer");
      store.closeReview(r.id);
    });

    it("offers a round published while the review is open before anything is sent, and sends the round the page shows", async () => {
      const r = publish("rv-cross", "Reply drafts", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Reply drafts");
      await keepInFrame(page, 0);
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 3'");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send .rv-line-text')?.textContent.includes('(round 1, 1 of 3 reviewed)')`);
      // The session publishes its next round while the developer has round 1 and its sheet open. Round 2 starts at
      // round 1's revision, however many writes round 1 took (one batch, or more when a batch's timer fired between).
      const { rev } = store.reviewState(r.id);
      store.publishReview({ sessionId: "rv-cross", title: "Reply drafts", html: reviewHtml(4) });
      await page.waitFor("!document.getElementById('review-send').open && document.querySelector('.rv-sync')?.textContent.includes('A new round was published')");
      await page.click(".rv-send");
      await page.waitFor("document.body.textContent.includes('A new round was published meanwhile: update the page, look at it, then send')");
      assert.equal(await page.eval<boolean>("document.getElementById('review-send').open"), false, "no sheet for the round before");
      assert.deepEqual(store.getReview(r.id)?.sends, [], "nothing sent for a round the page no longer shows as the latest");
      // What round 1's page handed over for that Send is round 1's: kept as its late answers, never as round 2's.
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('A new round was published: your last changes to round 1 were kept as its late answers, apart from the new round')");
      assert.deepEqual(store.reviewState(r.id), { data: {}, rev }, "round 2's saved state empty, written to by nothing");
      const [round1] = store.earlierRoundAnswers(r.id);
      assert.deepEqual([round1?.round, round1?.answers.data, round1?.late?.summary], [1, { answers: '{"0":"yes"}' }, "kept: 0"], "round 1's mark kept with round 1, and what it handed over after round 2 was out as its late answers");
      assert.equal(await page.eval<unknown>(`JSON.parse(localStorage.getItem("agent-desk:reviews") ?? "{}")[${JSON.stringify(r.id)}]?.stale?.length ?? 0`), 0, "dropped from this device once the desk kept them");
      await page.click(".rv-sync button", "Update");
      await page.waitFor("!document.querySelector('.rv-sync') && document.querySelector('.rv-count').textContent.endsWith('of 4')");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send .rv-line-text')?.textContent.includes('(round 2,')`);
      const line = await page.eval<string>("document.querySelector('#review-send .rv-line-text').textContent");
      await page.click("#review-send button[type=submit]");
      await page.waitFor("!document.getElementById('review-send').open");
      assert.deepEqual(store.takeInbox("rv-cross").map((e) => e.answer), [line], "delivered word for word");
      assert.deepEqual(store.getReview(r.id)?.sends.map((x) => x.round), [2], "recorded against the round shown");
      store.closeReview(r.id);
    });

    it("sends the developer's note after the line, word for word as the sheet shows it, even with nothing marked, and keeps it as their answer", async () => {
      const r = publish("rv-note", "Hero variants", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Hero variants");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-note textarea')`);
      const fixed = `Review «Hero variants» sent from agent-desk (round 1, 0 of 3 reviewed). Read the answers with: agent-desk review ${r.id}`;
      assert.equal(await page.eval<string>("document.querySelector('#review-send .rv-line-text').textContent"), fixed, "no note: the line alone");
      const note = "Drop 2 and 3.\nIterate 1: shorter, <b>no</b> exclamation marks.";
      await page.click(".rv-note textarea");
      await page.send("Input.insertText", { text: `  ${note}\n` });
      const shown = `${fixed}\n\n${note}`;
      await page.waitFor(`document.querySelector('#review-send .rv-line-text').textContent === ${JSON.stringify(shown)}`);
      assert.equal(await page.eval<number>("document.querySelectorAll('#review-send .rv-line-text b').length"), 0, "text, never markup");
      // Closed and opened again before sending, the note is still there.
      await page.click("#review-send button", "Cancel");
      await page.waitFor("!document.getElementById('review-send').open");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send .rv-line-text')?.textContent === ${JSON.stringify(shown)}`);
      await page.click("#review-send button[type=submit]");
      await page.waitFor("!document.getElementById('review-send').open");
      assert.deepEqual(store.takeInbox("rv-note").map((e) => e.answer), [shown], "one message: the line, then the note, word for word");
      assert.equal(store.getReview(r.id)?.sends.at(-1)?.note, note, "trimmed at its ends only");
      const recorded = store.listQuestions().filter((q) => q.review?.id === r.id);
      assert.deepEqual(
        recorded.map((q) => [q.text, q.answer?.via, q.review?.note ?? false]).sort(),
        [
          ["Note on the review «Hero variants», round 1", "desk", true],
          ["Review «Hero variants», round 1", "review", false],
        ],
        "the note is the developer's answer, given on the desk, beside what the page copied (nothing kept)",
      );
      assert.equal(recorded.find((q) => q.review?.note)?.answer?.text, note);
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send .rv-line-text')?.textContent === ${JSON.stringify(fixed)}`);
      assert.equal(await page.eval<string>("document.querySelector('.rv-note textarea').value"), "", "sent: the box is empty again");
      await page.click("#review-send button", "Cancel");
      await page.click(".rv-back");
      store.closeReview(r.id);
    });

    it("shows the options marked in the page in the Send sheet, as the page's words, and records exactly them", async () => {
      const html = `<!doctype html><html><head><title>marked</title></head><body>
<section data-agent-desk-group="Tagline"><article data-agent-desk-option="Plain">Plain</article><article data-agent-desk-option="Bold">Bold</article></section></body></html>`;
      const r = publish("rv-marked", "Taglines", { state: "working", takesMessagesWhileWorking: true }, html);
      const page = await openReview("Taglines");
      await page.inFrame("/review/", "new Promise((r) => { const ready = () => (document.querySelectorAll('agent-desk-control').length === 3 ? r(true) : setTimeout(ready, 50)); ready(); })");
      await page.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"Bold\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 1'");
      await page.click(".rv-send");
      const shown = 'Options marked in the page:\n[Tagline] Chosen: "Bold"';
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')?.textContent === ${JSON.stringify(shown)}`);
      await page.click("#review-send button[type=submit]");
      await page.waitFor("!document.getElementById('review-send').open");
      const decision = store.listQuestions().find((q) => q.review?.id === r.id && !q.review.note);
      assert.deepEqual([decision?.answer?.via, decision?.answer?.text], ["review", shown], "the page's words, as shown");
      store.takeInbox("rv-marked");
      store.closeReview(r.id);
    });

    it("on a phone, shows options side by side one at a time under a switch that stays on top, inside the screen", async () => {
      // As a session's comparison of two letters: a grid of two columns, and an address longer than a phone is wide.
      const letter = `<div class="mail">Subject: hello\n\n${"A long letter line. ".repeat(80)}\nwrite to someone.with.a.very.long.address@example-university-of-somewhere.edu</div>`;
      const pair = (group: string) => `<section data-agent-desk-group="${group}"><div class="two"><div data-agent-desk-option="yours"><h3>yours</h3>${letter}</div><div data-agent-desk-option="theirs"><h3>theirs</h3>${letter}</div></div></section>`;
      const html = `<!doctype html><html><head><title>pairs</title><style>.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}.mail{white-space:pre-wrap}</style></head><body>${pair("First")}${pair("Second")}</body></html>`;
      const r = publish("rv-narrow", "Letters side by side", {}, html);
      const page = await open(390, 844);
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.eval(`import('/review.js').then((m) => m.openReview(${JSON.stringify(r.id)}))`);
      await page.waitFor(`${arrived("review")} && document.querySelector('#review iframe')`);
      const controls = (n: number) => `new Promise((r) => { const ready = () => (document.querySelectorAll('agent-desk-control').length === ${n} ? r(true) : setTimeout(ready, 50)); ready(); })`;
      await page.inFrame("/review/", controls(8)); // an option's controls 4, a group's 2, a switch over each pair 2
      const look = `(() => {
        const two = document.querySelector('.two'), sw = two.previousElementSibling;
        const options = [...two.querySelectorAll('[data-agent-desk-option]')];
        return { wide: document.documentElement.scrollWidth - innerWidth, switch: sw.tagName, top: Math.round(sw.getBoundingClientRect().top),
          buttons: [...sw.shadowRoot.querySelectorAll('button')].map((b) => b.textContent + ' ' + b.getAttribute('aria-pressed')),
          shown: options.map((o) => o.getClientRects().length ? Math.round(o.getBoundingClientRect().width) === two.clientWidth : 'hidden') };
      })()`;
      type Look = { wide: number; switch: string; top: number; buttons: string[]; shown: (boolean | string)[] };
      const before = await page.inFrame<Look>("/review/", look);
      assert.deepEqual({ ...before, top: 0 }, { wide: 0, switch: "AGENT-DESK-CONTROL", top: 0, buttons: ["yours true", "theirs false"], shown: [true, "hidden"] }, "the first option, the whole width; nothing past the screen");
      await page.inFrame("/review/", "document.querySelector('.two').previousElementSibling.shadowRoot.querySelectorAll('button')[1].click(), true");
      await page.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"theirs\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      // Read down the letter: the switch stays at the top of the screen while its pair scrolls by.
      await page.inFrame("/review/", "scrollTo(0, document.querySelector('.two').offsetTop + 600), true");
      const after = await page.inFrame<Look>("/review/", look);
      assert.deepEqual(after, { wide: 0, switch: "AGENT-DESK-CONTROL", top: 4, buttons: ["yours false", "theirs✓ true"], shown: ["hidden", true] }, "the other option shown, its pick marked on the switch");
      // Wide again, the page's own layout comes back as it was.
      await page.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.inFrame("/review/", controls(6));
      const wide = await page.inFrame<{ styles: string[]; row: boolean }>("/review/", `(() => {
        const options = [...document.querySelectorAll('.two')[0].querySelectorAll('[data-agent-desk-option]')];
        return { styles: options.map((o) => o.getAttribute('style') ?? ''), row: options[0].getBoundingClientRect().top === options[1].getBoundingClientRect().top };
      })()`);
      assert.deepEqual(wide, { styles: ["", ""], row: true });
      store.closeReview(r.id);
    });

    it("opens a review drawn from options data with the desk's controls on every option, counting questions decided", async () => {
      store.upsertSession({ id: "rv-drawn", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "Drawn session" });
      const data = {
        questions: [
          { title: "Pay button", options: [{ label: "A", title: "Solid", images: [], recommended: true }, { label: "B", title: "Outline", images: [], recommended: false }] },
          { title: "Copy", options: [{ label: "1", title: "Pay now", images: [], recommended: false }] },
        ],
      };
      const r = store.publishReview({ sessionId: "rv-drawn", title: "Drawn choice", html: renderOptionsPage("Drawn choice", data, import.meta.dirname).html });
      const page = await openReview("Drawn choice");
      await page.inFrame("/review/", "new Promise((r) => { const ready = () => (document.querySelectorAll('agent-desk-control').length === 5 ? r(true) : setTimeout(ready, 50)); ready(); })");
      assert.equal(await page.eval<string>("document.querySelector('.rv-count').textContent"), "0 of 2", "no counter of its own: the questions decided");
      assert.deepEqual(await page.inFrame<string[]>("/review/", OFF_SCALE), [], "the page the desk drew, and the controls on it, in the identity's sizes and weights");
      await page.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"B\"] agent-desk-control').shadowRoot.querySelector('button.discard').click(), true");
      await page.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"A\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 2'");
      await page.inFrame("/review/", "[...document.querySelectorAll('section')[1].querySelectorAll(':scope > agent-desk-control')].at(-1).shadowRoot.querySelector('button.none').click(), true");
      await page.waitFor("document.querySelector('.rv-count').textContent === '2 of 2'");
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Saved')");
      await page.click(".rv-send");
      const shown = ['Options marked in the page:', '[Pay button] Chosen: "A"', '[Pay button] Discarded "B"', "[Copy] None of these"].join("\n");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')?.textContent === ${JSON.stringify(shown)}`);
      await page.click("#review-send button", "Cancel");
      store.closeReview(r.id);
    });

    it("names in the bar's counter the questions not decided, and a tap brings the next into view in the page, on the computer and the phone, or says it is in a part not shown", async () => {
      // As the page the developer missed a question in: one under a long text, one in a tab its own script hides; each its options side by side.
      const question = (name: string) => `<div data-agent-desk-group="${name}"><h2>${name}</h2><div class="row"><div data-agent-desk-option="Approve">Approve</div><div data-agent-desk-option="Not yet">Not yet</div></div></div>`;
      const html = `<!doctype html><html><head><title>left</title><style>.panel { display: none; } .tall { height: 1500px; } .row { display: flex; gap: 12px; }</style></head><body>
<p class="tall">The plan, to read first.</p>${question("Text: the note, in the plan")}<div class="panel">${question("Which folder?")}</div><p class="tall">The end.</p></body></html>`;
      const r = publish("rv-missing", "Questions left", {}, html);
      const counter = "document.querySelector('.rv-missing')?.textContent";
      const top = "Math.round(document.querySelector('[data-agent-desk-group]').getBoundingClientRect().top)";
      const notice = "document.querySelector('#review .rv-status[data-key=said-notice] .status-text')?.textContent";
      const scrolledToTop = `new Promise((r) => { const end = Date.now() + 3000; const check = () => (Math.abs(${top}) < 2 || Date.now() > end ? r(Math.abs(${top}) < 2) : setTimeout(check, 50)); check(); })`;
      // On a phone, a finger's tap on the counter in the slim bar.
      const phone = await openPhone();
      await phone.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await phone.eval(`import('/review.js').then((m) => m.openReview(${JSON.stringify(r.id)}))`);
      await phone.waitFor(`${arrived("review")} && ${counter} === '0 of 2next: «Text: the note, in the plan», 1 more'`);
      const shape = await phone.eval<{ right: number; width: number; bar: number }>("(() => { const b = document.querySelector('.rv-missing').getBoundingClientRect(); return { right: b.right, width: b.width, bar: document.querySelector('.rv-head').getBoundingClientRect().height }; })()");
      assert.ok(shape.right <= 390 && shape.width > 40 && shape.bar <= 64, `the counter inside the screen, the bar still slim (${JSON.stringify(shape)})`);
      assert.ok((await phone.inFrame<number>("/review/", top)) > 844, "the question under the text is out of sight");
      // The phone's switch shows one option of the row at a time: the question is drawn while any of them is.
      const drawnOptions = "[...document.querySelectorAll('[data-agent-desk-group] [data-agent-desk-option]')].slice(0, 2).map((o) => o.getClientRects().length > 0)";
      await phone.inFrame("/review/", `new Promise((r) => { const ready = () => (JSON.stringify(${drawnOptions}) === '[true,false]' ? r(true) : setTimeout(ready, 50)); ready(); })`);
      await phone.tap(".rv-missing");
      assert.equal(await phone.inFrame<boolean>("/review/", scrolledToTop), true, "the tap brought it to the top of the frame");
      assert.equal(await phone.eval<string | null>(`${notice} ?? null`), null, "said as shown, not as hidden");
      await phone.waitFor(`${counter} === '0 of 2next: «Which folder?», 1 more'`);
      await phone.tap(".rv-missing");
      await phone.waitFor(`${notice} === '«Which folder?» is in a part of the page not shown now, like another tab or a closed section: open that part to answer it'`);
      assert.equal(await phone.inFrame<number>("/review/", `Math.abs(${top}) < 2`), true, "the page stays where it was");
      // The next tap brings one into view: the notice of the hidden one goes.
      await phone.tap(".rv-missing");
      await phone.waitFor(`${counter} === '0 of 2next: «Which folder?», 1 more' && ${notice} === undefined`);
      // On the computer, a click, every one named in its title.
      const page = await openReview("Questions left");
      await page.waitFor(`${counter} === '0 of 2next: «Text: the note, in the plan», 1 more'`);
      assert.deepEqual(
        await page.eval<string[]>("['title', 'aria-label'].map((a) => document.querySelector('.rv-missing').getAttribute(a))"),
        ["Not decided yet: «Text: the note, in the plan», «Which folder?». Click to go to the next one in the page", "0 of 2. Go to the next question not decided: «Text: the note, in the plan», and 1 more"],
        "every one named in the page's order; read aloud, what the tap does",
      );
      await page.click(".rv-missing");
      assert.equal(await page.inFrame<boolean>("/review/", scrolledToTop), true, "the click brought it to the top of the frame");
      await page.waitFor(`${counter} === '0 of 2next: «Which folder?», 1 more'`);
      await page.click(".rv-missing");
      await page.waitFor(`${notice}?.startsWith('«Which folder?» is in a part of the page not shown now')`);
      await page.waitFor(`${counter} === '0 of 2next: «Text: the note, in the plan», 1 more'`);
      await page.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"Approve\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      await page.waitFor(`${counter} === '1 of 2left: «Which folder?»'`);
      assert.equal(await page.eval<string>(notice), "«Which folder?» is in a part of the page not shown now, like another tab or a closed section: open that part to answer it", "another one decided: the hidden one is still not");
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Saved')");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-missing-list')?.textContent === 'Not decided yet: «Which folder?».'`);
      await page.click("#review-send button", "Cancel");
      // Decided where the page shows it (its tab, here a click of the page's own code): the counter is a counter again, and the notice goes.
      await page.inFrame("/review/", "document.querySelector('.panel [data-agent-desk-option=\"Approve\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      await page.waitFor(`!document.querySelector('.rv-missing') && document.querySelector('.rv-count').textContent === '2 of 2' && ${notice} === undefined`);
      store.closeReview(r.id);
    });

    it("refuses from the page a list of questions not decided that is too long, does not add up or is not text, and a question brought into view with no yes or no, leaving the bar as it was; takes one that adds up", async () => {
      const question = (name: string) => `<div data-agent-desk-group="${name}"><h2>${name}</h2><div data-agent-desk-option="Yes">Yes</div><div data-agent-desk-option="No">No</div></div>`;
      const r = publish("rv-missing-bad", "Questions forged", {}, `<!doctype html><html><head><title>two</title></head><body>${question("First")}${question("Second")}</body></html>`);
      const page = await openReview("Questions forged");
      const counter = "document.querySelector('.rv-missing')?.textContent";
      const bar = "0 of 2next: «First», 1 more";
      await page.waitFor(`${counter} === ${JSON.stringify(bar)}`);
      const failure = "document.querySelector('#review .rv-status[data-key=said] .status-text')?.textContent";
      const notice = "document.querySelector('#review .rv-status[data-key=said-notice] .status-text')?.textContent";
      // Each as a page's own script would send it, past the shim, saying the round it is.
      const forged: [string, string][] = [
        [`{ type: "missing", names: Array.from({ length: 21 }, (_, i) => "Q" + i), next: "Q0", count: 21 }`, "a list of questions not decided that is too long or not text"],
        [`{ type: "missing", names: ["First", 7], next: "First", count: 2 }`, "a list of questions not decided that is too long or not text"],
        [`{ type: "missing", names: ["A", "B", "C"], next: "A", count: 2 }`, "a count of questions not decided that does not add up"],
        [`{ type: "revealed", name: "First", shown: "no" }`, "a question brought into view that is not named"],
      ];
      const post = (message: string) => page.inFrame("/review/", `parent.postMessage({ agentDesk: 1, ...(window.__agentDeskRound == null ? {} : { round: window.__agentDeskRound }), ...${message} }, "*"), true`);
      for (const [message, what] of forged) {
        await post(message);
        await page.waitFor(`${failure} === ${JSON.stringify(`The review page sent something the desk does not take: ${what}`)}`);
        assert.deepEqual(await page.eval<[string, string | null]>(`[${counter}, ${notice} ?? null]`), [bar, null], `${message}: the bar as it was`);
        await page.click("#review .status-line[data-key=said] .status-x");
        await page.waitFor(`!${failure}`);
      }
      // What adds up is taken, sent the same way: the options outside any question, named as such.
      await post(`{ type: "missing", names: ["", "First"], next: "", count: 2 }`);
      await page.waitFor(`${counter} === '0 of 2next: the options outside any question, 1 more'`);
      await post(`{ type: "revealed", name: "", shown: false }`);
      await page.waitFor(`${notice}?.startsWith('The options outside any question are in a part of the page not shown now')`);
      store.closeReview(r.id);
    });

    it("on the phone, while questions are not decided, hides only the bar's plain Saved, never a save under way or kept on the device", async () => {
      const question = (name: string) => `<div data-agent-desk-group="${name}"><h2>${name}</h2><div data-agent-desk-option="Yes">Yes</div><div data-agent-desk-option="No">No</div></div>`;
      const r = publish("rv-saved-phone", "Saved on the phone", {}, `<!doctype html><html><head><title>two</title></head><body>${question("First")}${question("Second")}</body></html>`);
      const phone = await openPhone();
      await phone.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await phone.eval(`import('/review.js').then((m) => m.openReview(${JSON.stringify(r.id)}))`);
      await phone.waitFor(`${arrived("review")} && document.querySelector('.rv-missing')`);
      /** The bar's save state: its words as rendered (read aloud), and how wide they are drawn. */
      const saved = () => phone.eval<{ text: string; width: number }>("(() => { const s = document.querySelector('.rv-saved'); return { text: s.innerText.trim(), width: Math.round(s.querySelector(':scope > span').getBoundingClientRect().width) }; })()");
      await phone.waitFor("document.querySelector('.rv-saved.ok')");
      assert.deepEqual(await saved(), { text: "Saved", width: 1 }, "the plain Saved, its mark alone on the line, still read aloud");
      // The desk does not answer the saves: the first one hangs, then fails as out of reach.
      await phone.eval(`(() => {
        ${HOLD_RETRIES}
        window.realFetch = window.fetch;
        window.fetch = (url, init) => String(url).endsWith("/state") && init?.method === "POST" ? new Promise((_, no) => { window.failSave = () => no(new TypeError("Failed to fetch")); }) : window.realFetch(url, init);
      })()`);
      await phone.inFrame("/review/", "document.querySelector('[data-agent-desk-option=\"Yes\"] agent-desk-control').shadowRoot.querySelector('button.choose').click(), true");
      await phone.waitFor("document.querySelector('.rv-saved.saving') && window.failSave && document.querySelector('.rv-missing')");
      const saving = await saved();
      assert.ok(saving.text === "Saving…" && saving.width > 20, `saving says so (${JSON.stringify(saving)})`);
      await phone.eval("window.failSave(), true");
      await phone.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Kept on this device')");
      const kept = await saved();
      assert.ok(kept.width > 40 && (await phone.eval<boolean>("!!document.querySelector('.rv-missing')")), `kept on this device says so, never read as saved (${JSON.stringify(kept)})`);
      // The desk answers again: saved, and the plain Saved goes back to its mark.
      await phone.eval("window.fetch = window.realFetch");
      assert.equal(await phone.eval<number>(RUN_HELD), 1, "one next try waited");
      await phone.waitFor("document.querySelector('.rv-saved.ok')");
      assert.deepEqual(await saved(), { text: "Saved", width: 1 });
      store.closeReview(r.id);
    });

    it("shows the answers again instead of sending when another device changed them after the sheet opened", async () => {
      const r = publish("rv-stale", "Stale answers", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Stale answers");
      await keepInFrame(page, 0);
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 3'");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')?.textContent === 'kept: 0'`);
      store.changeReviewState(r.id, { round: 1, ops: [], summary: "kept: 0, 1 (from the phone)" }, "remote");
      await page.click("#review-send button[type=submit]", "Send");
      await page.waitFor("document.querySelector('.rv-answers pre')?.textContent === 'kept: 0, 1 (from the phone)'");
      // Said in the sheet that sent it, above its buttons.
      await page.waitFor("document.querySelector('#review-send .sheet-error[role=alert]')?.textContent.includes('changed meanwhile')");
      assert.deepEqual(store.takeInbox("rv-stale"), [], "nothing sent from the older view");
      assert.equal(store.getReview(r.id)?.sends.length, 0);
      const refused = page.errors.findIndex((e) => /409 \(Conflict\) .*\/api\/reviews\/[\w-]+\/send$/.test(e));
      assert.ok(refused >= 0, `the desk refused the older view (${page.errors.join("; ")})`);
      page.errors.splice(refused, 1);
      // What is shown now is what goes.
      await page.click("#review-send button[type=submit]", "Send");
      await page.waitFor("!document.getElementById('review-send').open");
      assert.equal(store.takeInbox("rv-stale").length, 1);
      store.closeReview(r.id);
    });

    it("offers only another conversation when the session that asked has ended, copies the line, and leaves its session's card when not kept", async () => {
      const r = publish("rv-ended", "Pricing table");
      store.updateSession("rv-ended", (s) => ({ ...s, state: "ended" }));
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => void copied.push(t) } });" });
      await page.goto(base + "/");
      await page.waitFor(cardLine("Pricing table"));
      await openReview("Pricing table", page);
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send pre')`);
      assert.equal(await page.eval<boolean>("document.querySelector('#review-send input[value=session]').disabled"), true);
      assert.equal(await page.eval<boolean>("document.querySelector('#review-send input[value=other]').checked"), true);
      assert.match(await page.eval<string>("document.querySelector('.rv-opt.off small').textContent"), /ended/);
      const line = await page.eval<string>("document.querySelector('#review-send .rv-line-text').textContent");
      assert.equal(line, `Pick up the review «Pricing table» from agent-desk (round 1, 0 of 3 reviewed): agent-desk review ${r.id}`);
      await page.click(".rv-keep input");
      await page.click("#review-send button[type=submit]", "Copy the line");
      await page.waitFor("!document.getElementById('review').open");
      assert.deepEqual(await page.eval<string[]>("copied"), [line]);
      assert.equal(store.getReview(r.id)?.sends.at(-1)?.to, null);
      assert.ok(store.getReview(r.id)?.closedAt, "not kept: it leaves its session's card");
      await page.waitFor(`!${cardLine("Pricing table")}`);
      // Its window gone, the status line says where the line goes.
      await page.waitFor("document.querySelector('#status .status-line[data-key=said-notice]:not(.bad) .status-text')?.textContent === 'Copied: paste it in the other conversation'");
    });

    it("switches to another conversation, saying why, when the session stops taking messages before Send", async () => {
      const r = publish("rv-refused", "Refusal texts", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Refusal texts");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send pre')`);
      store.updateSession("rv-refused", (s) => ({ ...s, takesMessagesWhileWorking: false }));
      await page.click("#review-send button[type=submit]", "Send");
      await page.waitFor("document.querySelector('#review-send input[value=other]')?.checked && document.querySelector('#review-send input[value=session]').disabled");
      assert.match(await page.eval<string>("document.querySelector('.rv-opt.off small').textContent"), /not taking messages/);
      await page.waitFor("document.querySelector('#review-send .sheet-error[role=alert]')?.textContent.includes('not taking messages')");
      // The browser logs every refused request; this refusal is what the test is about.
      const refused = page.errors.findIndex((e) => /409 \(Conflict\) .*\/api\/reviews\/[\w-]+\/send$/.test(e));
      assert.ok(refused >= 0, `the desk refused the send (${page.errors.join("; ")})`);
      page.errors.splice(refused, 1);
      assert.equal(store.getReview(r.id)?.sends.length, 0, "nothing sent");
      store.closeReview(r.id);
    });

    it("shows what another window changed as a chip, and updates the page on a tap at the same place", async () => {
      const r = publish("rv-sync", "Long list", {}, reviewHtml(12, true));
      const a = await openReview("Long list");
      const b = await openReview("Long list");
      // Scroll events come with a frame drawn: only the tab in front draws.
      await a.send("Page.bringToFront");
      await a.inFrame("/review/", "scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2), true");
      await a.waitFor(`Math.abs(JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]?.at - 0.5) < 0.05`);
      // Opening it alone changes nothing the page shows: no chip.
      await new Promise((r) => setTimeout(r, 800));
      assert.equal(await a.eval<boolean>("!!document.querySelector('.rv-sync')"), false);
      await b.send("Page.bringToFront");
      await keepInFrame(b, 7);
      await a.send("Page.bringToFront");
      await a.waitFor("document.querySelector('.rv-sync')?.textContent.includes('New changes')");
      assert.equal(await a.inFrame<string>("/review/", "document.querySelector('[data-i=\"7\"]').dataset.kept"), "", "the page does not move under the developer");
      await a.click(".rv-sync button", "Update");
      await a.waitFor("!document.querySelector('.rv-sync')");
      await a.waitFor("document.querySelectorAll('#review iframe').length === 1");
      // The new frame has the other window's change, at the same place.
      const after = await a.inFrame<{ kept: string; at: number }>("/review/", "new Promise((r) => setTimeout(() => r({ kept: document.querySelector('[data-i=\"7\"]').dataset.kept, at: scrollY / (document.documentElement.scrollHeight - innerHeight) }), 300))");
      assert.equal(after.kept, "yes");
      assert.ok(Math.abs(after.at - 0.5) < 0.05, `back at the middle, not ${after.at}`);
      store.closeReview(r.id);
    });

    it("never tells of changes from elsewhere while the one window open is typing", async () => {
      const r = publish("rv-typing", "Typed comment", {}, reviewHtml(3));
      const page = await openReview("Typed comment");
      // A phone over the tailnet: every request takes a while, so the developer types on while the desk checks.
      await page.eval(`(() => { const f = window.fetch; window.fetch = (...a) => f(...a).then((res) => new Promise((r) => setTimeout(() => r(res), 300))); return true; })()`);
      // A comment typed key by key, in bursts with pauses long enough for each to be saved; the page saves its
      // whole state on every key, as a textarea's input does.
      const typed = await page.inFrame<number>(
        "/review/",
        `new Promise(async (done) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          let n = 0;
          for (const pause of [450, 600, 750, 900, 1050, 1200]) {
            for (let i = 0; i < 15; i++) (localStorage.setItem("comment", "x".repeat(++n)), await wait(60));
            await wait(pause);
          }
          done(n);
        })`,
      );
      await page.waitFor(`document.querySelector('.rv-saved')?.textContent.startsWith('Saved')`);
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(await page.eval<boolean>("!!document.querySelector('.rv-sync')"), false, "no chip: nothing changed anywhere else");
      assert.equal(store.reviewState(r.id).data.comment, "x".repeat(typed));
      store.closeReview(r.id);
    });

    it("closes a page that opens another address in its frame, and opens the review again on a click", async () => {
      // The first time it loads, the page navigates its own frame away, which no CSP stops.
      const leaving = `<!doctype html><html><head><title>leaves</title></head><body><p id="here">here</p><script>
if (!localStorage.getItem("left")) { localStorage.setItem("left", "1"); setTimeout(() => (location.href = "/favicon.svg"), 300); }
</script></body></html>`;
      const r = publish("rv-leaves", "Wandering page", {}, leaving);
      const page = await open();
      await page.click(".rv-sline", "Wandering page");
      await page.waitFor(`${arrived("review")} && document.querySelector('#review .rv-strayed')`);
      assert.equal(await page.eval<number>("document.querySelectorAll('#review iframe').length"), 0, "the frame is gone at once");
      assert.equal(await page.eval<string>("document.querySelector('.rv-strayed p').textContent"), "This page tried to open another address, so the desk closed it.");
      await page.click(".rv-strayed button", "Open the review again");
      await page.waitFor("!document.querySelector('.rv-strayed') && document.querySelectorAll('#review iframe').length === 1");
      assert.equal(await page.inFrame<string>("/review/", "document.getElementById('here').textContent"), "here");
      // The address it went to refuses to be framed too: the browser says so, which is what the test is about.
      const refused = page.errors.findIndex((e) => /^Framing '.*' violates .*frame-ancestors/.test(e));
      assert.ok(refused >= 0, `the desk's own files refuse a frame (${page.errors.join("; ")})`);
      page.errors.splice(refused, 1);
      store.closeReview(r.id);
    });

    it("shows what the page says in an alert as plain text, never in place of a failure", async () => {
      const r = publish("rv-alert", "Alerting page", {}, `<!doctype html><html><head><title>alert</title></head><body><script>setTimeout(() => alert("<b>bold?</b> <img src=x onerror=alert(2)>"), 1500);</script></body></html>`);
      const page = await openReview("Alerting page");
      await page.eval(`import("/pieces.js").then((m) => m.report("Could not save the review: the test said no"))`);
      const line = (key: string) => `document.querySelector('#review .rv-status[data-key=${key}] .status-text')?.textContent`;
      await page.waitFor(`${line("said")} === 'Could not save the review: the test said no'`);
      // On the status line under the review's bar, which its window shows in place of the status bar it covers.
      await page.waitFor(`${line("said-notice")}?.includes('<b>bold?</b>')`);
      assert.equal(await page.eval<number>("document.querySelectorAll('#review .status-line b, #review .status-line img').length"), 0, "text, never markup");
      assert.equal(await page.eval<string>(line("said")), "Could not save the review: the test said no", "the page's notice leaves the failure in sight, on its own line");
      await page.click("#review .status-line[data-key=said] .status-x");
      await page.waitFor(`!${line("said")} && ${line("said-notice")}?.includes('<b>bold?</b>')`);
      page.errors.splice(0); // the page's failure, logged as one
      store.closeReview(r.id);
    });

    it("keeps what is marked while the desk does not answer, and saves it once it does, not at every drawing", async () => {
      const r = publish("rv-offline", "Offline marks");
      const page = await openReview("Offline marks");
      // The counter the page shows as it loads is saved on its own: counted, it would be a try of no mark.
      await until(() => store.getReview(r.id)?.progress !== undefined, "the counter as the page loads is saved");
      await page.eval(`(() => {
        ${HOLD_RETRIES}
        window.realFetch = window.fetch;
        window.stateTries = 0;
        window.fetch = (url, init) => String(url).startsWith("/api/reviews/") && init?.method === "POST" ? (String(url).endsWith("/state") && window.stateTries++, Promise.reject(new TypeError("Failed to fetch"))) : window.realFetch(url, init);
      })()`);
      await keepInFrame(page, 2);
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Kept on this device')");
      // Only the saves fail: the page still reaches the desk, so it is not offline, and each drawing must not try again.
      const tries = await page.eval<number>("window.stateTries");
      for (let i = 0; i < 5; i++) await fetchNow(page).then(() => new Promise((done) => setTimeout(done, 100)));
      assert.equal(await page.eval<number>("window.stateTries"), tries, "not sent again at every drawing: its next try waits");
      assert.match(await page.eval<string>(`JSON.stringify(JSON.parse(localStorage.getItem('agent-desk:reviews'))[${JSON.stringify(r.id)}].ops)`), /"op":"set","key":"answers"/);
      assert.deepEqual(store.reviewState(r.id).data, {}, "nothing reached the desk");
      // Opened again meanwhile: its opening is tried, and as this copy shows it opened already, its failure is no news.
      await page.click(".rv-name");
      await page.press("Escape");
      await page.waitFor("!document.getElementById('review').open");
      await page.eval(`(() => { window.openings = 0; const stub = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/opened") && window.openings++, stub(url, init)); })()`);
      // Whatever the page said before (a failed save is said as kept, not as a failure) stays as it was: not said again, nor counted.
      const said = "[...document.querySelectorAll('[data-key^=said], .said-note')].map((n) => n.textContent).join('|')";
      const before = await page.eval<string>(said);
      await openReview("Offline marks", page);
      await page.waitFor("window.openings === 1");
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(await page.eval<string>(said), before, "the failed opening is said nowhere");
      await page.eval("window.fetch = window.realFetch");
      // The desk answers again: its next try saves it.
      assert.equal(await page.eval<number>(RUN_HELD), 1, "one next try waited");
      // This review's entry: another review's may keep changes of a round a newer one replaced.
      await page.waitFor(`!JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]?.ops`);
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"2":"yes"}' });
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Saved')");
      store.closeReview(r.id);
    });

    it("keeps what is marked when the desk fails to save it, saying why, and saves it at its next try, not at every drawing; a refusal drops it, saying why", async () => {
      const r = publish("rv-failed", "Failed marks");
      const page = await openReview("Failed marks");
      // The counter the page shows as it loads is saved on its own: counted, it would be a try of no mark.
      await until(() => store.getReview(r.id)?.progress !== undefined, "the counter as the page loads is saved");
      // Each save the page posts is counted; stateMode says how the desk answers it until the test changes it.
      // The next try after a failure (RETRY_MS, 1 s) waits for the test's retryNow(), never for a loaded machine's clock.
      await page.eval(`(() => {
        ${HOLD_RETRIES}
        window.realFetch = window.fetch;
        window.stateTries = 0;
        window.stateMode = "503";
        const answer = (status, error) => Promise.resolve(new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json" } }));
        window.fetch = (url, init) => {
          if (!(String(url).endsWith("/state") && init?.method === "POST")) return window.realFetch(url, init);
          window.stateTries++;
          if (window.stateMode === "503") return answer(503, "the desk is busy");
          if (window.stateMode === "400") return answer(400, "a body the desk cannot read");
          if (window.stateMode === "odd") return Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
          return window.realFetch(url, init);
        };
      })()`);
      const entry = `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]`;
      const bar = "document.querySelector('.rv-saved').textContent";
      // The desk fails (a busy lock, a full disk, Tailscale Serve's 502 while it restarts): kept on the device, and said.
      await keepInFrame(page, 1);
      await page.waitFor(`${bar}.startsWith('Not saved: the desk is busy; kept on this device')`);
      assert.match(await page.eval<string>(`JSON.stringify(${entry}?.ops)`), /"op":"set","key":"answers","value":"\{\\"1\\":\\"yes\\"\}"/);
      assert.deepEqual(store.reviewState(r.id).data, {}, "nothing reached the desk");
      // Drawn again at once (the desk's changes, the developer's taps), it is not sent again before its next try.
      for (let i = 0; i < 3; i++) await fetchNow(page);
      await new Promise((t) => setTimeout(t, 300));
      assert.equal(await page.eval<number>("window.stateTries"), 1, "not sent again at every drawing");
      // The desk answers again: its next try, once due, saves it, with nothing more done here.
      await page.eval("window.stateMode = 'pass'");
      assert.equal(await page.eval<number>(RUN_HELD), 1, "one next try waited");
      await page.waitFor(`window.stateTries === 2 && !${entry}?.ops`);
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"1":"yes"}' });
      await page.waitFor(`${bar}.startsWith('Saved')`);
      // A refusal the desk would repeat: dropped, the bar saying why.
      await page.eval("window.stateMode = '400'");
      await keepInFrame(page, 2);
      await page.waitFor(`${bar} === 'Not saved: a body the desk cannot read'`);
      assert.equal(await page.eval<unknown>(`${entry}?.ops ?? null`), null, "dropped from the device");
      await new Promise((t) => setTimeout(t, 1500));
      assert.equal(await page.eval<number>("window.stateTries"), 3, "never tried again");
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"1":"yes"}' });
      // A 2xx whose reply is malformed: saved, so dropped from the device, and said as what happened.
      await page.eval("window.stateMode = 'odd'");
      await keepInFrame(page, 0);
      await page.waitFor(`${bar} === "Saved, but the desk's reply was malformed (no revision): {}"`);
      assert.equal(await page.eval<unknown>(`${entry}?.ops ?? null`), null, "never sent again");
      await page.eval("window.fetch = window.realFetch");
      store.closeReview(r.id);
    });

    it("refuses Send and Close while the desk has not saved the last changes, which stay on the device; once saved, Send sends them", async () => {
      const r = publish("rv-unsaved", "Unsaved marks", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Unsaved marks");
      await keepInFrame(page, 0);
      await page.waitFor("document.querySelector('.rv-count').textContent === '1 of 3' && document.querySelector('.rv-saved').textContent.startsWith('Saved')");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')?.textContent === 'kept: 0'`);
      // The desk fails the next save: the mark made now is only on this device.
      await page.eval(`(() => {
        window.realFetch = window.fetch;
        window.stateMode = "503";
        window.fetch = (url, init) => String(url).endsWith("/state") && init?.method === "POST" && window.stateMode === "503" ? Promise.resolve(new Response(JSON.stringify({ error: "the desk is busy" }), { status: 503, headers: { "Content-Type": "application/json" } })) : window.realFetch(url, init);
      })()`);
      await keepInFrame(page, 1);
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Not saved: the desk is busy; kept on this device')");
      const unsaved = "Not saved to the desk yet: your last changes are kept on this device; try again shortly";
      await page.click("#review-send button[type=submit]", "Send");
      await page.waitFor(`document.querySelector('#review-send .sheet-error[role=alert]')?.textContent.includes(${JSON.stringify(unsaved)})`);
      assert.deepEqual(store.takeInbox("rv-unsaved"), [], "nothing sent without the last mark");
      assert.equal(store.getReview(r.id)?.sends.length, 0);
      await page.click("#review-send button", "Cancel");
      await page.waitFor("!document.getElementById('review-send').open");
      await page.click(".rv-close-bar");
      await page.waitFor("document.querySelector('.rv-close-bar').classList.contains('armed')");
      await page.eval("document.querySelector('.rv-close-bar').click()");
      // Said in a note under the bar it was confirmed from.
      await page.waitFor(`[...document.querySelectorAll('#review .said-note.bad')].some((n) => n.textContent === ${JSON.stringify(unsaved)})`);
      assert.equal(store.getReview(r.id)?.closedAt, undefined, "not closed without the last mark");
      assert.equal(await page.eval<boolean>("document.getElementById('review').open"), true);
      assert.match(await page.eval<string>(`JSON.stringify(JSON.parse(localStorage.getItem('agent-desk:reviews'))[${JSON.stringify(r.id)}].ops)`), /"op":"set","key":"answers","value":"\{\\"0\\":\\"yes\\",\\"1\\":\\"yes\\"\}"/, "still kept on this device");
      // The desk saves again: Send saves the mark first, then sends the answers with it.
      await page.eval("window.stateMode = 'pass'");
      await page.click(".rv-send");
      await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')?.textContent === 'kept: 0, 1'`);
      const line = await page.eval<string>("document.querySelector('#review-send .rv-line-text').textContent");
      assert.match(line, /\(round 1, 2 of 3 reviewed\)/);
      await page.click("#review-send button[type=submit]", "Send");
      await page.waitFor("!document.getElementById('review-send').open");
      assert.deepEqual(store.takeInbox("rv-unsaved").map((e) => e.answer), [line]);
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"0":"yes","1":"yes"}' });
      await page.eval("window.fetch = window.realFetch");
      store.closeReview(r.id);
    });

    it("never saves what round 1's page marked into round 2: kept offline and flushed after the next round is out, or marked in a frame still showing round 1, it is kept as round 1's late answers", async () => {
      const r = publish("rv-stale", "Stale marks");
      const page = await openReview("Stale marks");
      await page.eval(`(() => {
        window.realFetch = window.fetch;
        window.fetch = (url, init) => String(url).startsWith("/api/reviews/") && init?.method === "POST" ? Promise.reject(new TypeError("Failed to fetch")) : window.realFetch(url, init);
      })()`);
      await keepInFrame(page, 1);
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Kept on this device')");
      // The session publishes round 2 while this device is offline; it comes back with round 1's mark waiting.
      store.publishReview({ sessionId: "rv-stale", title: "Stale marks", html: reviewHtml(4) });
      await page.eval("window.fetch = window.realFetch");
      await fetchNow(page);
      const entry = `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]`;
      const lateOf = () => store.earlierRoundAnswers(r.id)[0]?.late?.changes;
      for (const end = Date.now() + 5000; lateOf() === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(lateOf(), { answers: '{"1":"yes"}' }, "round 1's mark kept as round 1's late answers");
      await page.waitFor(`!${entry}?.ops && !${entry}?.stale?.length`);
      await page.waitFor("document.querySelector('.rv-sync')?.textContent.includes('A new round was published')");
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('A new round was published: your last changes to round 1 were kept as its late answers, apart from the new round')");
      assert.deepEqual(store.reviewState(r.id).data, {}, "round 2 holds nothing of round 1's");
      // The frame still shows round 1: a mark there is refused too, and goes to round 1's late answers.
      await keepInFrame(page, 0);
      for (const end = Date.now() + 5000; lateOf()?.answers !== '{"0":"yes","1":"yes"}' && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(lateOf(), { answers: '{"0":"yes","1":"yes"}' });
      await page.waitFor(`!${entry}?.stale?.length`);
      assert.deepEqual(store.reviewState(r.id).data, {}, "still nothing of round 1's in round 2");
      for (let i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/state$/.test(e)); i >= 0; i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/state$/.test(e))) page.errors.splice(i, 1);
      // Updated to round 2, a mark is round 2's.
      await page.click(".rv-sync button", "Update");
      await page.waitFor("!document.querySelector('.rv-sync') && document.querySelector('.rv-count').textContent.endsWith('of 4')");
      await keepInFrame(page, 3);
      for (const end = Date.now() + 5000; store.reviewState(r.id).data.answers === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"3":"yes"}' }, "round 2's own mark alone");
      store.closeReview(r.id);
    });

    it("names in round 2's bar the late answers to round 1 the session has not seen, and sends them as round 1's on a confirming click; a closed review refuses them, kept on the device with why", async () => {
      const r = publish("rv-late", "Late marks", { state: "working", takesMessagesWhileWorking: true });
      const page = await openReview("Late marks");
      store.publishReview({ sessionId: "rv-late", title: "Late marks", html: reviewHtml(4) });
      await page.waitFor("document.querySelector('.rv-sync')?.textContent.includes('A new round was published')");
      // Marked in the frame still showing round 1: round 1's late answers, never round 2's.
      await keepInFrame(page, 2);
      await page.waitFor("document.querySelector('.rv-late')?.textContent.startsWith('Round 1 has late answers, changed after the next round was published: the session has not seen them')");
      assert.deepEqual(store.earlierRoundAnswers(r.id)[0]?.late?.changes, { answers: '{"2":"yes"}' });
      assert.deepEqual([store.reviewState(r.id).data, store.getReview(r.id)?.sends, store.getReview(r.id)?.openedAt !== undefined], [{}, [], true], "round 2 untouched, and the review where it was");
      // The card is drawn in the board's own redraw, which may follow the bar's.
      await page.waitFor(`${cardLine("Late marks")}?.textContent.includes('late answers to round 1')`);
      const line = await page.eval<string>("document.querySelector('.rv-late button').title");
      assert.equal(line, `Review «Late marks»: late answers to round 1, changed in its page after round 2 was published (round 1's, not round 2's), sent from agent-desk. Read them with: agent-desk review ${r.id}`);
      await page.click(".rv-late button");
      await page.waitFor("document.querySelector('.rv-late button.armed')");
      assert.deepEqual(store.takeInbox("rv-late"), [], "one click sends nothing");
      await page.eval("document.querySelector('.rv-late button').click()");
      await page.waitFor("!document.querySelector('.rv-late')");
      assert.deepEqual(store.takeInbox("rv-late").map((e) => e.answer), [line], "delivered word for word");
      assert.deepEqual(store.getReview(r.id)?.late?.map((m) => m.seenBy), ["sent"]);
      assert.deepEqual(store.getReview(r.id)?.sends, [], "not a send of round 2");
      assert.doesNotMatch(await page.eval<string>(`${cardLine("Late marks")}.textContent`), /late answers/);
      // Closed meanwhile: what this device still keeps of round 1 is refused, and stays here with why.
      await page.press("Escape");
      await page.waitFor("!document.getElementById('review').open");
      store.closeReview(r.id);
      await page.eval(`(() => { window.lateTries = 0; const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/late") && window.lateTries++, real(url, init)); })()`);
      await page.eval(`(() => { const all = JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}'); all[${JSON.stringify(r.id)}] = { stale: [{ round: 1, ops: [{ op: "set", key: "answers", value: '{"3":"yes"}' }] }] }; localStorage.setItem('agent-desk:reviews', JSON.stringify(all)); })()`);
      await fetchNow(page);
      const entry = `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]`;
      await page.waitFor(`${entry}?.stale?.[0]?.refused`);
      assert.equal(await page.eval<string>(`${entry}.stale[0].refused`), "round 1's late answers were refused (review «Late marks» was closed, so round 1's late answers were not kept); kept on this device");
      await page.waitFor("document.getElementById('status').textContent.includes(\"Not saved: round 1's late answers were refused\")");
      await fetchNow(page);
      await new Promise((done) => setTimeout(done, 600));
      assert.equal(await page.eval<number>("window.lateTries"), 1, "not offered again until more changes of round 1 come");
      assert.deepEqual(store.earlierRoundAnswers(r.id)[0]?.late?.changes, { answers: '{"2":"yes"}' }, "nothing kept for a closed review");
      // The frame's round 1 change refused into round 2, and the closed review's refusal: both 409s, said above.
      for (let i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/(state|late)$/.test(e)); i >= 0; i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/(state|late)$/.test(e))) page.errors.splice(i, 1);
    });

    it("hands round 1's late answers over again after the desk failed or was away, never refused for it, and what was marked while one was on its way goes after it, alone", async () => {
      const r = publish("rv-retry", "Retry marks");
      const page = await openReview("Retry marks");
      store.publishReview({ sessionId: "rv-retry", title: "Retry marks", html: reviewHtml(4) });
      await page.waitFor("document.querySelector('.rv-sync')?.textContent.includes('A new round was published')");
      // Each /late the page posts is recorded; lateMode says how the desk answers it until the test changes it.
      await page.eval(`(() => {
        window.realFetch = window.fetch;
        window.lateBodies = [];
        window.lateMode = "503";
        window.fetch = (url, init) => {
          if (!String(url).endsWith("/late")) return window.realFetch(url, init);
          window.lateBodies.push(JSON.parse(init.body));
          if (window.lateMode === "503") return Promise.resolve(new Response(JSON.stringify({ error: "the desk is busy" }), { status: 503, headers: { "Content-Type": "application/json" } }));
          if (window.lateMode === "offline") return Promise.reject(new TypeError("Failed to fetch"));
          if (window.lateMode === "hold") return new Promise((done) => (window.lateMode = "pass", window.release = () => done(window.realFetch(url, init))));
          return window.realFetch(url, init);
        };
      })()`);
      const entry = `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]`;
      const lateOf = () => store.earlierRoundAnswers(r.id)[0]?.late?.changes;
      const until = async (done: () => boolean) => {
        for (const end = Date.now() + 5000; !done() && Date.now() < end; ) await new Promise((t) => setTimeout(t, 50));
      };
      // The desk fails (a busy lock, Tailscale Serve's 502 while it restarts): kept as it was, not refused, sent once it answers.
      await keepInFrame(page, 0);
      await page.waitFor("window.lateBodies.length >= 1");
      await fetchNow(page);
      await page.waitFor("window.lateBodies.length >= 2");
      assert.deepEqual(await page.eval<unknown>(`${entry}?.stale?.map((x) => [x.round, x.refused ?? null])`), [[1, null]], "kept, not refused");
      assert.equal(lateOf(), undefined);
      // Said as the desk's failure, as a failed save of the round shown is.
      await page.waitFor("document.querySelector('.rv-saved').textContent === 'Not saved: the desk is busy; kept on this device and tried again shortly'");
      await page.eval("window.lateMode = 'pass'");
      await fetchNow(page);
      await until(() => lateOf() !== undefined);
      assert.deepEqual(lateOf(), { answers: '{"0":"yes"}' });
      await page.waitFor(`!${entry}?.stale?.length`);
      // The desk out of reach: kept, and sent once it answers.
      await page.eval("window.lateMode = 'offline'");
      const tries = await page.eval<number>("window.lateBodies.length");
      await keepInFrame(page, 1);
      await page.waitFor(`window.lateBodies.length > ${tries}`);
      assert.deepEqual(await page.eval<unknown>(`${entry}?.stale?.map((x) => [x.round, x.refused ?? null])`), [[1, null]], "kept offline, not refused");
      await page.waitFor("document.querySelector('.rv-saved').textContent.startsWith('Kept on this device: saved to the desk once it answers')");
      assert.deepEqual(lateOf(), { answers: '{"0":"yes"}' });
      await page.eval("window.lateMode = 'pass'");
      await fetchNow(page);
      await until(() => lateOf()?.answers === '{"0":"yes","1":"yes"}');
      assert.deepEqual(lateOf(), { answers: '{"0":"yes","1":"yes"}' });
      await page.waitFor(`!${entry}?.stale?.length`);
      // One on its way: what is changed meanwhile goes after it, alone, so nothing the desk kept arrives twice.
      await page.eval("window.lateMode = 'hold'");
      const before = await page.eval<number>("window.lateBodies.length");
      await keepInFrame(page, 2);
      await page.waitFor("typeof window.release === 'function'");
      await page.inFrame("/review/", "localStorage.setItem('note', 'later'), true");
      await page.waitFor(`${entry}?.stale?.length === 2`);
      await page.eval("window.release()");
      await page.waitFor(`window.lateBodies.length === ${before + 2} && !${entry}?.stale?.length`);
      const [held, next] = await page.eval<{ ops: unknown[] }[]>(`window.lateBodies.slice(${before})`);
      assert.deepEqual(held?.ops, [{ op: "set", key: "answers", value: '{"0":"yes","1":"yes","2":"yes"}' }]);
      assert.deepEqual(next?.ops, [{ op: "set", key: "note", value: "later" }], "only what was not on its way");
      await until(() => lateOf()?.note !== undefined);
      assert.deepEqual(lateOf(), { answers: '{"0":"yes","1":"yes","2":"yes"}', note: "later" });
      assert.deepEqual(store.reviewState(r.id).data, {}, "nothing of round 1's in round 2");
      await page.eval("window.fetch = window.realFetch");
      // The frame's round 1 counter refused into round 2: a 409, settled by the page.
      for (let i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/state$/.test(e)); i >= 0; i = page.errors.findIndex((e) => /409 \(Conflict\) .*\/state$/.test(e))) page.errors.splice(i, 1);
      store.closeReview(r.id);
    });

    it("takes the round the frame shows as the round shown: a page older than the desk's latest gets the new round offered, Send refused, its changes kept on the device", async () => {
      const plain = "<!doctype html><html><head><title>plain</title></head><body><p>No answers to copy</p></body></html>";
      const r = publish("rv-older", "Older copy", {}, plain);
      store.publishReview({ sessionId: "rv-older", title: "Older copy", html: plain.replace("No", "Still no") });
      const page = await openReview("Older copy");
      // The frame shows round 1, as a device's offline copy of round 1 does while the desk knows round 2: every message it sends says so.
      await page.inFrame(
        "/review/",
        `(window.realParent = parent, window.roundSaid = 1, window.parent = { postMessage: (m, o) => realParent.postMessage(roundSaid === null ? (({ round, ...rest }) => rest)(m) : { ...m, round: roundSaid }, o) }, parent.postMessage({ agentDesk: 1, type: "shown" }, "*"), true)`,
      );
      await page.waitFor("document.querySelector('.rv-sync')?.textContent.includes('A new round was published')");
      await page.click(".rv-send");
      await page.waitFor("document.body.textContent.includes('A new round was published meanwhile: update the page, look at it, then send')");
      assert.equal(await page.eval<boolean>("document.getElementById('review-send').open"), false, "no sheet: round 2 was never shown");
      assert.deepEqual(store.getReview(r.id)?.sends, [], "nothing sent nor recorded as round 2");
      const entry = `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(r.id)}]`;
      await page.inFrame("/review/", `localStorage.setItem("answers", '{"0":"yes"}'), true`);
      for (const end = Date.now() + 5000; store.getReview(r.id)?.late === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(store.earlierRoundAnswers(r.id)[0]?.late?.changes, { answers: '{"0":"yes"}' }, "kept as round 1's late answers");
      await page.waitFor(`!${entry}?.stale?.length`);
      assert.deepEqual(store.reviewState(r.id), { data: {}, rev: 0 }, "nothing of round 1 saved into round 2, nothing even sent to it");
      store.closeReview(r.id);
    });

    it("takes a copy of the page that says no round as the round this device kept it as, and one with none kept as unknown: never the desk's latest", async () => {
      const plain = "<!doctype html><html><head><title>plain</title></head><body><p>No answers to copy</p></body></html>";
      // The frame's page says no round at all, as a copy cached before pages said theirs.
      const noRound = `(window.realParent = parent, window.parent = { postMessage: (m, o) => realParent.postMessage((({ round, ...rest }) => rest)(m), o) }, parent.postMessage({ agentDesk: 1, type: "shown" }, "*"), true)`;
      const entry = (id: string) => `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(id)}]`;
      const setRaw = (id: string) => `(() => { const all = JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}'); all[${JSON.stringify(id)}] = { ...all[${JSON.stringify(id)}], raw: 1 }; localStorage.setItem('agent-desk:reviews', JSON.stringify(all)); })()`;
      for (const [sid, kept] of [["rv-raw", true], ["rv-unknown", false]] as const) {
        const r = publish(sid, `Copy ${sid}`, {}, plain);
        store.publishReview({ sessionId: sid, title: `Copy ${sid}`, html: plain.replace("No", "Still no") });
        const page = await openReview(`Copy ${sid}`);
        // This device keeps the latest round's copy for offline first; then it is made round 1's, or none.
        await page.waitFor(`${entry(r.id)}?.raw === 2 || !navigator.serviceWorker?.controller`);
        await page.eval(kept ? setRaw(r.id) : `(() => { const all = JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}'); delete all[${JSON.stringify(r.id)}]; localStorage.setItem('agent-desk:reviews', JSON.stringify(all)); })()`);
        await page.inFrame("/review/", noRound);
        await page.waitFor("document.querySelector('.rv-sync')");
        await page.inFrame("/review/", `localStorage.setItem("answers", '{"0":"yes"}'), true`);
        if (kept) {
          for (const end = Date.now() + 5000; store.getReview(r.id)?.late === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
          assert.deepEqual(store.earlierRoundAnswers(r.id)[0]?.late?.changes, { answers: '{"0":"yes"}' }, "round 1's late answers, the round of this device's copy");
          await page.waitFor(`!${entry(r.id)}?.stale?.length`);
        } else {
          await page.waitFor(`${entry(r.id)}?.stale?.length === 1`);
          assert.deepEqual(await page.eval<unknown>(`${entry(r.id)}.stale`), [{ round: 0, ops: [{ op: "set", key: "answers", value: '{"0":"yes"}' }] }], "of no known round: kept on this device, never sent");
        }
        await page.click(".rv-send");
        await page.waitFor(`document.body.textContent.includes(${JSON.stringify(kept ? "A new round was published meanwhile: update the page, look at it, then send" : "This copy of the page does not say which round it is: update the page, look at it, then send")})`);
        assert.equal(await page.eval<boolean>("document.getElementById('review-send').open"), false, "no sheet for a round the frame does not show");
        await new Promise((done) => setTimeout(done, 600));
        assert.deepEqual([store.reviewState(r.id), store.getReview(r.id)?.sends], [{ data: {}, rev: 0 }, []], "nothing saved into round 2, nothing sent");
        store.closeReview(r.id);
      }
    });

    it("sends the changes an older desk page kept without their round only while the review has one round, keeping the others on the device", async () => {
      const one = publish("rv-old-1", "Old one");
      const two = publish("rv-old-2", "Old two");
      store.publishReview({ sessionId: "rv-old-2", title: "Old two", html: reviewHtml(4) });
      const page = await open();
      const ops = [{ op: "set", key: "answers", value: '{"0":"yes"}' }];
      await page.eval(`localStorage.setItem("agent-desk:reviews", JSON.stringify({ ${JSON.stringify(one.id)}: { ops: ${JSON.stringify(ops)} }, ${JSON.stringify(two.id)}: { ops: ${JSON.stringify(ops)} } }))`);
      await page.reloadedBy(() => page.send("Page.reload"));
      const entry = (id: string) => `JSON.parse(localStorage.getItem('agent-desk:reviews') ?? '{}')[${JSON.stringify(id)}]`;
      await page.waitFor(`!${entry(one.id)}?.ops && !${entry(two.id)}?.ops && ${entry(two.id)}?.stale?.length === 1`);
      for (const end = Date.now() + 5000; store.reviewState(one.id).rev === 0 && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(store.reviewState(one.id).data, { answers: '{"0":"yes"}' }, "one round: they are its");
      assert.deepEqual(await page.eval<unknown>(`${entry(two.id)}.stale`), [{ round: 0, ops }], "two rounds: which one they answer is not known, so they stay here");
      assert.deepEqual(store.reviewState(two.id), { data: {}, rev: 0 }, "never sent as round 2's");
      store.closeReview(one.id);
      store.closeReview(two.id);
    });

    it("keeps a review never opened on its session's card whatever is typed to its session, and takes the prompt after opening it as its answer unless the page counts its marks", async () => {
      const dir = "/home/demo/Projects/web-shop";
      const live = { store, env: { TERM_PROGRAM: "vscode", CLAUDE_PROJECT_DIR: dir }, sessionProcess: () => ({ pid: process.pid, ancestors: [] }) };
      const hook = (hook_event_name: string, extra: Record<string, unknown>) =>
        handleHook(readHookInput(JSON.stringify({ session_id: "rv-terminal", cwd: dir, hook_event_name, permission_mode: "auto", ...extra })), live);
      hook("UserPromptSubmit", { prompt: "make an autocorrect test page" });
      const r = store.publishReview({ sessionId: "rv-terminal", title: "Autocorrect test", html: "<!doctype html><html><head><title>autocorrect</title></head><body><p>Type here</p></body></html>" });
      const counted = store.publishReview({ sessionId: "rv-terminal", title: "Cards to mark", html: reviewHtml(3), separate: true });
      hook("Stop", { last_assistant_message: "It is on the desk." });
      hook("UserPromptSubmit", { prompt: "now look at the build warnings" });
      // A round an older desk marked answered in the terminal without its being opened shows again.
      const old = publish("rv-terminal-old", "Old autocorrect test");
      const file = store.paths.review(old.id);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), answered: { at: new Date().toISOString(), round: 1 } }));
      const page = await open();
      await page.waitFor(`${cardLine("Autocorrect test")} && ${cardLine("Old autocorrect test")}`);
      assert.equal(store.getReview(r.id)?.answered, undefined);
      // Seen on the desk, the review is what the next prompt answers.
      await openReview("Autocorrect test", page);
      await page.click(".rv-back");
      // The page records the opening without waiting for it: the prompt comes after the store has it.
      for (const end = Date.now() + 5000; store.getReview(r.id)?.openedAt === undefined && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.ok(store.getReview(r.id)?.openedAt, "the opening reached the store");
      await openReview("Cards to mark", page);
      await page.click(".rv-back");
      for (const end = Date.now() + 5000; !(store.getReview(counted.id)?.openedAt && store.getReview(counted.id)?.progress) && Date.now() < end; ) await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(store.getReview(counted.id)?.progress, { done: 0, total: 3 }, "its counter reached the store");
      assert.ok(store.getReview(counted.id)?.openedAt);
      hook("Stop", { last_assistant_message: "Done." });
      hook("UserPromptSubmit", { prompt: "keep 1 and 3" });
      await page.waitFor(`!${cardLine("Autocorrect test")} && ${cardLine("Old autocorrect test")} && ${cardLine("Cards to mark")}`);
      assert.equal(store.getReview(counted.id)?.answered, undefined, "its marks are its answer, not the prompt");
      assert.equal(store.getReview(r.id)?.answered?.round, 1);
      assert.equal(store.getReview(old.id)?.answered, undefined, "a mark on a round never opened answers nothing");
      store.closeReview(r.id);
      store.closeReview(counted.id);
      store.closeReview(old.id);
    });

    it("closes the review open from its bar, saving what the page changed first; opened again by its link, a closed review offers no Close", async () => {
      const r = publish("rv-bar-close", "Superseded copy");
      const page = await openReview("Superseded copy");
      await keepInFrame(page, 2);
      await page.click(".rv-close-bar");
      await page.waitFor("document.querySelector('.rv-close-bar').classList.contains('armed')");
      assert.equal(await page.eval<boolean>("document.getElementById('review').open"), true, "one click: still open");
      // The second click at once: armed, it runs a line out (an animation the helper would wait on).
      await page.eval("document.querySelector('.rv-close-bar').click()");
      await page.waitFor("!document.getElementById('review').open && location.hash === ''");
      await page.waitFor(`!${cardLine("Superseded copy")}`);
      assert.ok(store.getReview(r.id)?.closedAt);
      assert.deepEqual(store.reviewState(r.id).data, { answers: '{"2":"yes"}' }, "what was marked last is saved");
      await page.eval(`location.hash = "#rv=${r.id}"`);
      await page.waitFor(`${arrived("review")} && document.querySelector('.rv-bar')`);
      assert.equal(await page.eval<boolean>("!!document.querySelector('.rv-close-bar')"), false);
      await page.click(".rv-back");
      await page.waitFor("!document.getElementById('review').open");
    });

    describe("links out of a review", () => {
      /** A local preview, as a session's static server of prototypes: what it was asked, with the referrer sent. */
      let live: http.Server;
      let liveBase = "";
      const asked: { url: string; referer: string | undefined }[] = [];
      before(async () => {
        live = http.createServer((req, res) => {
          asked.push({ url: req.url ?? "", referer: req.headers.referer });
          res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>live</title>live");
        });
        await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
        liveBase = `http://127.0.0.1:${(live.address() as AddressInfo).port}`;
      });
      after(async () => {
        live.closeAllConnections();
        await new Promise((r) => live.close(r));
      });
      const linksHtml = () => `<!doctype html><html><head><title>links</title></head><body>
<a id="live" href="${liveBase}/r3/desk4.html" target="_blank">Open live →</a>
<a id="far" href="https://example.com/x">Elsewhere</a>
<button id="win">Open in a window</button>
<script>document.getElementById("win").addEventListener("click", () => window.open("${liveBase}/w"));</script>
</body></html>`;
      type Tab = { targetId: string; type: string; url: string; canAccessOpener: boolean };
      const tabs = async () => (await browser.send<{ targetInfos: Tab[] }>("Target.getTargets")).targetInfos.filter((t) => t.type === "page");
      /** The tab opened at `url`, once it is there; closed, so the next test starts without it. */
      async function tabAt(url: string): Promise<Tab> {
        const end = Date.now() + 5000;
        for (;;) {
          const tab = (await tabs()).find((t) => t.url === url);
          if (tab) {
            await browser.send("Target.closeTarget", { targetId: tab.targetId });
            return tab;
          }
          if (Date.now() > end) throw new Error(`no tab opened at ${url}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      /** A real click on an element of the review's page, inside its frame: the developer's, with its user activation. */
      async function clickInFrame(page: Page, selector: string): Promise<void> {
        const frame = await page.eval<{ x: number; y: number }>("(() => { const f = document.querySelector('#review iframe'); const r = f.getBoundingClientRect(); return { x: r.x + f.clientLeft, y: r.y + f.clientTop }; })()");
        const at = await page.inFrame<{ x: number; y: number }>("/review/", `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        const [x, y] = [frame.x + at.x, frame.y + at.y];
        await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
      const said = (text: string) => `document.querySelector('#review .rv-status[data-key^=said] .status-text')?.textContent === ${JSON.stringify(text)}`;

      it("opens a local preview the developer clicks in a tab of its own, and names any other address without opening it", async () => {
        const r = publish("rv-links", "Desk prototypes", {}, linksHtml());
        const page = await openReview("Desk prototypes");
        await clickInFrame(page, "#live");
        const tab = await tabAt(`${liveBase}/r3/desk4.html`);
        assert.equal(tab.canAccessOpener, false, "opened without an opener");
        assert.deepEqual(asked.find((a) => a.url === "/r3/desk4.html"), { url: "/r3/desk4.html", referer: undefined }, "nor a referrer");
        await clickInFrame(page, "#win");
        await tabAt(`${liveBase}/w`);
        await clickInFrame(page, "#far");
        await page.waitFor(said("This page links outside this computer; the desk opens only local previews: https://example.com/x"));
        assert.deepEqual((await tabs()).filter((t) => t.url.includes("example.com")), [], "nothing opened");
        assert.equal(await page.eval<boolean>("!document.querySelector('.rv-strayed') && !document.querySelector('.rv-link')"), true, "the page stays, and the bar offers nothing to open");
        assert.equal(await page.inFrame<string>("/review/", "document.title"), "links", "the frame never left the page");
        store.closeReview(r.id);
      });

      it("offers the preview in the bar when the browser keeps the click in the frame from the desk, as Safari does", async () => {
        const data = { questions: [{ title: "Which desk?", options: [{ label: "A", title: "Dense", images: [], recommended: false, url: `${liveBase}/r3/desk4.html` }] }] };
        const r = store.publishReview({ sessionId: "rv-links", title: "Drawn prototypes", html: renderOptionsPage("Drawn prototypes", data, import.meta.dirname).html });
        const page = await openReview("Drawn prototypes");
        await page.eval(`Object.defineProperty(navigator, "userActivation", { value: { isActive: false, hasBeenActive: true }, configurable: true })`);
        const already = (await tabs()).length;
        await clickInFrame(page, ".live a");
        await page.waitFor("document.querySelector('.rv-link a.secondary')");
        const chip = await page.eval<string[]>("['href', 'target', 'rel'].map((a) => document.querySelector('.rv-link a.secondary').getAttribute(a)).concat(document.querySelector('.rv-link').textContent)");
        assert.deepEqual(chip, [`${liveBase}/r3/desk4.html`, "_blank", "noopener noreferrer", `Open ${liveBase.slice("http://".length)}/r3/desk4.html`]);
        assert.equal((await tabs()).length, already, "nothing opened without the click");
        await page.click(".rv-link a.secondary");
        assert.equal((await tabAt(`${liveBase}/r3/desk4.html`)).canAccessOpener, false, "one click on it opens it, without an opener");
        store.closeReview(r.id);
      });

      it("on a phone, says a local preview is on the computer instead of opening it", async () => {
        const r = publish("rv-links", "Phone prototypes", {}, linksHtml());
        const away = await elsewhere();
        const page = await browser.newPage(1000, 800);
        try {
          await page.goto(away.url);
          await page.waitFor("document.querySelector('.rv-sline')");
          await openReview("Phone prototypes", page);
          const already = (await tabs()).length;
          await clickInFrame(page, "#live");
          await page.waitFor(said(`Live at ${liveBase.slice("http://".length)}/r3/desk4.html (on the computer)`));
          assert.equal((await tabs()).length, already, "no tab to the phone's own localhost");
          assert.equal(await page.eval<boolean>("!document.querySelector('.rv-link')"), true);
          assert.deepEqual(page.errors, []);
        } finally {
          await page.close();
          await away.close();
          store.closeReview(r.id);
        }
      });
    });

    it("fills a phone's screen under a slim bar, and sends from a sheet at the bottom", async () => {
      const r = publish("rv-phone", "Phone copy", { state: "working", takesMessagesWhileWorking: true });
      const page = await browser.newPage(390, 844);
      pages.push(page);
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.goto(base + "/");
      // A finger taps what it scrolled to; on a phone the card of a session with a round not opened comes unfolded.
      const tapInView = async (selector: string, text: string) => {
        await page.waitFor(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})); e?.scrollIntoView({ block: "center" }); return !!e; })()`);
        await page.waitFor(STILL);
        await page.tap(selector, text);
      };
      await tapInView(".rv-sline", "Phone copy");
      await page.waitFor(arrived("review"));
      await page.inFrame("/review/", "true");
      const shape = await page.eval<{ w: number; h: number; bar: number; frame: number }>(`(() => ({
        w: document.getElementById('review').getBoundingClientRect().width, h: document.getElementById('review').getBoundingClientRect().height,
        bar: document.querySelector('.rv-head').getBoundingClientRect().height, frame: document.querySelector('#review iframe').getBoundingClientRect().height }))()`);
      assert.deepEqual([shape.w, shape.h], [390, 844]);
      assert.ok(shape.bar <= 64 && shape.frame >= 844 - 64, `a slim bar (${shape.bar}px) over the page (${shape.frame}px)`);
      await page.tap(".rv-send");
      await page.waitFor(arrived("review-send"));
      const sheet = await page.eval<{ bottom: number; width: number }>("(() => { const r = document.getElementById('review-send').getBoundingClientRect(); return { bottom: r.bottom, width: r.width }; })()");
      assert.deepEqual([Math.round(sheet.bottom), Math.round(sheet.width)], [844, 390], "a sheet from the bottom edge");
      store.closeReview(r.id);
    });
  });
});
