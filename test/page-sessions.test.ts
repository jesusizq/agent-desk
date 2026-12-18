// The page in a real headless Chrome, over the demo store: sessions, the unlock, the connection and the event stream.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { splitQuestion } from "../src/core/reply.ts";
import { PNG, serve, tempHome } from "./helpers.ts";
import { Store } from "../src/store/store.ts";
import { writeJson } from "../src/store/fsx.ts";
import { SHOP_BOARD } from "./board-fixtures.ts";
import { allAgents, arrived, base, browser, DRAFTS_FORGOTTEN, DRAWN, elsewhere, fetchNow, KEPT_DRAFTS, NO_DRAFT_KEPT, open, openCard, ownDesk, pages, pickQuestion, sessionChipOf, setupPage, SKIP, STILL, store, toConversation, withBoards } from "./page-harness.ts";
import { type Page } from "./browser.ts";

describe("page: sessions, the unlock, the connection and the event stream", SKIP, () => {
  setupPage();

  /** Waiting on you, the board's column of what needs the developer. */
  const WAITING = "document.querySelector('.pv-col[data-column=Waiting]')";
  /** The window's part about its card. */
  const CARD = "document.querySelector('#session .win-card')";
  it("opens a session from its chip, shows the turn at work, and closes with Escape", async () => {
    const page = await open();
    await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.getElementById('session').open");
    await page.waitFor("document.querySelector('#session .working-now')?.textContent.includes('Edit: src/checkout/OrderSummary.tsx')");
    assert.match(await page.eval<string>("document.querySelector('#session .working-now').textContent"), /^\s*Working/);
    assert.equal(await page.eval<boolean>("!!document.querySelector('#session .win-conv .arow')"), false, "its agents beside it, not in it too");
    const agents = "[...document.querySelectorAll('#session .win-card .agoal')].map((g) => g.textContent)";
    assert.ok((await page.eval<string[]>(agents)).includes("Order summary beside the cart"), "those not finished");
    assert.ok(!(await page.eval<string[]>(agents)).includes("Three pay button variants"), "finished ones are not");
    await allAgents(page);
    assert.ok((await page.eval<string[]>(agents)).includes("Three pay button variants"), "all of them, asked for");
    store.upsertAgent("demo-checkout", "summary", { activity: "Editing src/checkout/Totals.tsx" });
    await page.waitFor(`${CARD}.textContent.includes('Totals.tsx')`);
    assert.ok((await page.eval<string[]>(agents)).includes("Three pay button variants"), "they stay so across redraws");
    await page.click("#session [data-key=agents] > .linkish", "Only those not finished");
    await page.waitFor(`!${agents}.includes("Three pay button variants")`);
    await page.press("Escape");
    await page.waitFor("!document.getElementById('session').open");
  });

  it("writes to a session while it works, when its adapter delivers mid-turn", async () => {
    store.upsertSession({ id: "mid-turn", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "release notes", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "release notes");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.click("#session .chat-footer textarea");
    assert.equal(await page.eval<string>("document.querySelector('#session .chat-footer textarea').placeholder"), "Write to it while it works…");
    await page.type("and push it when the tests pass");
    // A second click before the answer arrives (a slow phone network) sends nothing more.
    const button = "document.querySelector('#session .chat-footer .send')";
    const box = "document.querySelector('#session .chat-footer textarea')";
    const width = await page.eval<number>(`${box}.getBoundingClientRect().width`);
    const mine = "[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes('and push it when the tests pass'))";
    assert.deepEqual(
      await page.eval(`(() => { const b = ${button}; b.click(); b.click(); return [b.getAttribute("aria-busy"), ${box}.readOnly, ${box}.getBoundingClientRect().width, ${box}.value, ${mine}.map((m) => m.querySelector('.msg-meta').textContent)]; })()`),
      ["true", true, width, "", ["You, from the desk · Sending…"]],
      "it says at once, in the conversation, that the message is on its way, without resizing the box",
    );
    await page.waitFor(`${mine}.length === 1 && ${mine}[0].querySelector('.msg-meta .delivered') && !${box}.readOnly && !${button}.hasAttribute("aria-busy")`);
    assert.equal(await page.eval<string>(`${mine}[0].querySelector('.delivered').getAttribute('aria-label')`), "Sent: the session takes it at its next step", "its one tick is read out");
    await page.waitFor(`${mine}.length === 1 && !${mine}[0].classList.contains('out') && !${mine}[0].querySelector('.delivered.taken')`); // the conversation itself now holds it, once, still waiting
    assert.deepEqual(store.takeInbox("mid-turn").map((e) => e.answer), ["and push it when the tests pass"], "sent once");
    // Taken by the session: its second tick, read out as delivered.
    await page.waitFor(`${mine}.length === 1 && ${mine}[0].querySelector('.delivered.taken')?.getAttribute('aria-label') === 'Delivered'`);
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "nothing else says it was sent");
  });

  it("shows a message once while its send is slow to answer and the conversation already holds it, and the same text sent again twice", async () => {
    store.upsertSession({ id: "slow-send", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "slow send", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "slow send");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes'");
    const text = "rebase onto main first";
    const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    const box = "document.querySelector('#session .chat-footer textarea')";
    // As over a slow phone link: the desk writes the message and its change reaches the page (which fetches the
    // conversation with it) before the answer to the send does. Every drawing between is counted.
    await page.eval(`(() => {
      const real = window.fetch;
      window.most = 0;
      new MutationObserver(() => (window.most = Math.max(window.most, ${mine}.length))).observe(document.getElementById('session'), { childList: true, subtree: true });
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/message')) return real(url, init);
        window.fetch = real;
        return real(url, init).then((res) => new Promise((r) => (window.release = () => r(res))));
      };
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.some((m) => !m.classList.contains('out'))`);
    assert.deepEqual(await page.eval(`[${mine}.length, window.most, ${box}.value, ${box}.readOnly]`), [1, 1, "", true], "the conversation's own copy only, the box still empty and waiting for the answer");
    await page.eval("window.release()");
    await page.waitFor(`!${box}.readOnly && !document.querySelector('#session .msg.out')`);
    assert.deepEqual(await page.eval(`[${mine}.length, window.most, ${box}.value]`), [1, 1, ""], "one bubble at every drawing, and the draft gone once delivered");
    // The same words sent again are a second message: two bubbles.
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.length === 2 && !document.querySelector('#session .msg.out') && !${box}.readOnly`);
    assert.deepEqual(store.takeInbox("slow-send").map((e) => e.answer), [text, text], "both reached the session");
  });

  it("shows the same words sent again before the conversation holds the first as a second message, sending, until its own copy arrives", async () => {
    store.upsertSession({ id: "said-twice", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "said twice", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "said twice");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes'");
    const text = "yes, go ahead";
    const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    const box = "document.querySelector('#session .chat-footer textarea')";
    // As over a slow link: the conversation fetched after the first send arrives only once released, and the
    // second send leaves only once released, so the desk does not have it meanwhile. Every drawing is counted.
    await page.eval(`(() => {
      const real = window.fetch;
      window.most = 0;
      window.fewest = Infinity;
      new MutationObserver(() => {
        const n = ${mine}.length;
        window.most = Math.max(window.most, n);
        if (window.second && n >= 2) window.armed = true;
        if (window.armed) window.fewest = Math.min(window.fewest, n);
      }).observe(document.getElementById('session'), { childList: true, subtree: true });
      const lists = [];
      window.holdLists = true;
      window.fetch = (url, init) => {
        const u = String(url);
        if (window.holdLists && u.endsWith('/messages')) {
          const answer = real(url, init);
          return new Promise((r) => lists.push(() => r(answer)));
        }
        if (window.second && u.endsWith('/message')) return new Promise((r) => (window.releaseSecond = () => r(real(url, init))));
        return real(url, init);
      };
      window.releaseLists = () => ((window.holdLists = false), lists.splice(0).forEach((go) => go()));
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.length === 1 && ${mine}[0].querySelector('.msg-meta .delivered') && !${box}.readOnly`);
    assert.equal(await page.eval<boolean>(`${mine}[0].classList.contains('out')`), true, "delivered, and not yet in the conversation fetched");
    await page.eval("window.second = true");
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.length === 2 && ${box}.readOnly`);
    await page.eval("window.releaseLists()");
    await page.waitFor(`${mine}.some((m) => !m.classList.contains('out'))`);
    assert.deepEqual(
      await page.eval(`[${mine}.length, ${mine}.filter((m) => m.classList.contains('out')).map((m) => m.querySelector('.msg-meta').textContent), ${box}.readOnly]`),
      [2, ["You, from the desk · Sending…"], true],
      "the conversation holds the first, and the second still shows as sending",
    );
    await page.eval("window.releaseSecond()");
    await page.waitFor(`${mine}.length === 2 && !document.querySelector('#session .msg.out') && !${box}.readOnly`);
    assert.deepEqual(await page.eval("[window.most, window.fewest]"), [2, 2], "at every drawing since the second was sent, both show, never one twice");
    assert.deepEqual(store.takeInbox("said-twice").map((e) => e.answer), [text, text], "both reached the session");
  });

  it("takes a send whose answer is lost after the conversation showed it as sent, and one lost before the desk has it as not sent", async () => {
    store.upsertSession({ id: "lost-answer", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "lost answer", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "lost answer");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes'");
    const text = "ship it on friday";
    const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    const box = "document.querySelector('#session .chat-footer textarea')";
    const retries = "[...document.querySelectorAll('#session .msg.out button')].map((b) => b.textContent)";
    // The send reaches the desk, which writes it, and its answer is lost on the way back, as over a link that drops.
    await page.eval(`(() => {
      const real = window.fetch;
      window.most = 0;
      new MutationObserver(() => (window.most = Math.max(window.most, ${mine}.length))).observe(document.getElementById('session'), { childList: true, subtree: true });
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/message')) return real(url, init);
        window.fetch = real;
        return real(url, init).then(() => new Promise((_, no) => (window.lose = () => no(new TypeError('Failed to fetch')))));
      };
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.some((m) => !m.classList.contains('out')) && ${box}.readOnly`);
    await page.eval("window.lose()");
    await page.waitFor(`!${box}.readOnly`);
    assert.deepEqual(
      await page.eval(`[${mine}.length, window.most, ${retries}, ${box}.value]`),
      [1, 1, [], ""],
      "the conversation's own copy only, with nothing to send again, and the draft gone",
    );
    assert.deepEqual(store.takeInbox("lost-answer").map((e) => e.answer), [text], "delivered once");
    // Lost before it reached the desk: not sent, with Retry and Edit.
    const next = "and tag the release";
    await page.eval(`(() => {
      const real = window.fetch;
      window.fetch = (url, init) => (String(url).endsWith('/message') ? ((window.fetch = real), Promise.reject(new TypeError('Failed to fetch'))) : real(url, init));
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(next);
    await page.click("#session .chat-footer .send");
    await page.waitFor("document.querySelector('#session .msg.out.failed')");
    assert.deepEqual(await page.eval(retries), ["Retry", "Edit"]);
    assert.equal(store.takeInbox("lost-answer").length, 0);
    await page.click("#session .msg.out.failed button", "Retry");
    await page.waitFor("!document.querySelector('#session .msg.out')");
    assert.deepEqual(store.takeInbox("lost-answer").map((e) => e.answer), [next], "sent once, at Retry");
  });

  it("shows a send that never reached the desk as not sent, though another device sent the same words meanwhile", async () => {
    store.upsertSession({ id: "same-words", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "same words", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "same words");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes'");
    const text = "merge it after review";
    const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    const retries = "[...document.querySelectorAll('#session .msg.out button')].map((b) => b.textContent)";
    // This page's send hangs on the way and then dies, never reaching the desk; every drawing is counted.
    await page.eval(`(() => {
      const real = window.fetch;
      window.fewest = Infinity;
      new MutationObserver(() => window.sent && (window.fewest = Math.min(window.fewest, ${mine}.length))).observe(document.getElementById('session'), { childList: true, subtree: true });
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/message')) return real(url, init);
        window.fetch = real;
        return new Promise((_, no) => (window.die = () => no(new TypeError('Failed to fetch'))));
      };
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor(`${mine}.length === 1 && typeof window.die === 'function'`);
    await page.eval("window.sent = true");
    store.messageFromDesk("same-words", text); // the same words, from the desk on another device
    await page.waitFor(`${mine}.some((m) => !m.classList.contains('out'))`);
    assert.deepEqual(
      await page.eval(`[${mine}.length, ${mine}.filter((m) => m.classList.contains('out')).map((m) => m.querySelector('.msg-meta').textContent)]`),
      [2, ["You, from the desk · Sending…"]],
      "the other device's message is not this one's: this one still shows as sending",
    );
    await page.eval("window.die()");
    await page.waitFor("document.querySelector('#session .msg.out.failed')");
    assert.deepEqual(await page.eval(`[${mine}.length, window.fewest, ${retries}]`), [2, 2, ["Retry", "Edit"]], "not sent, with Retry, never hidden as if delivered");
    assert.deepEqual(store.takeInbox("same-words").map((e) => e.answer), [text], "only the other device's reached the session");
    await page.click("#session .msg.out.failed button", "Retry");
    await page.waitFor(`!document.querySelector('#session .msg.out') && ${mine}.length === 2`);
    assert.deepEqual(store.takeInbox("same-words").map((e) => e.answer), [text], "sent at Retry, once");
  });

  it("sends once what is sent again after its answer was lost before the conversation showed it, and drops a lost one the conversation then holds", async () => {
    store.upsertSession({ id: "lost-unseen", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "lost unseen", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "lost unseen");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes'");
    const text = "bump the minor version";
    const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    const box = "document.querySelector('#session .chat-footer textarea')";
    const retries = "[...document.querySelectorAll('#session .msg.out button')].map((b) => b.textContent)";
    // Each send reaches the desk and its answer is lost, while no conversation is fetched until released.
    await page.eval(`(() => {
      const real = window.fetch;
      window.most = 0;
      new MutationObserver(() => (window.most = Math.max(window.most, ${mine}.length))).observe(document.getElementById('session'), { childList: true, subtree: true });
      const lists = [];
      window.holdLists = true;
      window.loseAnswers = true;
      window.fetch = (url, init) => {
        const u = String(url);
        if (window.holdLists && u.endsWith('/messages')) {
          const answer = real(url, init);
          return new Promise((r) => lists.push(() => r(answer)));
        }
        if (window.loseAnswers && u.endsWith('/message')) return real(url, init).then(() => Promise.reject(new TypeError('Failed to fetch')));
        return real(url, init);
      };
      window.releaseLists = () => ((window.holdLists = false), lists.splice(0).forEach((go) => go()));
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type(text);
    await page.click("#session .chat-footer .send");
    await page.waitFor("document.querySelector('#session .msg.out.failed')");
    assert.deepEqual(await page.eval(`[${mine}.length, ${retries}, ${box}.value]`), [1, ["Retry", "Edit"], ""], "its answer lost and nothing seen of it: not sent, to send again");
    await page.eval("window.loseAnswers = false");
    await page.click("#session .msg.out.failed button", "Retry");
    await page.waitFor(`${mine}.length === 1 && ${mine}[0].querySelector('.msg-meta .delivered') && !${box}.readOnly`);
    await page.eval("window.releaseLists()");
    await page.waitFor(`${mine}.length === 1 && !${mine}[0].classList.contains('out')`);
    assert.equal(await page.eval<number>("window.most"), 1, "one bubble at every drawing");
    assert.deepEqual(store.takeInbox("lost-unseen").map((e) => e.answer), [text], "delivered once: Retry found it delivered");
    // Lost again, and this time the conversation fetched next holds it: its failed bubble leaves on its own.
    const next = "and tag it";
    const theirs = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(next)}))`;
    await page.eval("window.holdLists = true; window.loseAnswers = true");
    await page.click("#session .chat-footer textarea");
    await page.type(next);
    await page.click("#session .chat-footer .send");
    await page.waitFor("document.querySelector('#session .msg.out.failed')");
    await page.eval("window.releaseLists()");
    await page.waitFor(`${theirs}.length === 1 && !document.querySelector('#session .msg.out')`);
    assert.deepEqual(await page.eval(`[${theirs}.length, ${retries}]`), [1, []], "the conversation's own copy only, nothing to send again");
    assert.deepEqual(store.takeInbox("lost-unseen").map((e) => e.answer), [next], "delivered once");
  });

  it("opens a question's box while its session works, puts the exact text in that session's inbox as its answer, and marks only that message", async () => {
    store.upsertSession({ id: "asked-at-work", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "endpoint cleanup", state: "working", takesMessagesWhileWorking: true });
    const text = "keep it a week,  then drop it";
    // Written the same way in an earlier turn: it was not sent while the session worked.
    store.addMessage({ sessionId: "asked-at-work", from: "developer", text, via: "terminal" });
    // Asked as a turn ended, then a background task woke the session: nothing answered it.
    const asked = store.ask({ sessionId: "asked-at-work", kind: "question", text: "Keep the old endpoint?", options: ["Yes", "No"] });
    try {
      const page = await open();
      await pickQuestion(page, "endpoint cleanup", "Keep the old endpoint?");
      assert.deepEqual(
        await page.eval("[!!document.querySelector('.next .answer.off'), !!document.querySelector('.next .go-link kbd')]"),
        [false, false],
        "on the board too, its box answers and Enter is not offered as the only way",
      );
      await page.click(".pv-ses", "endpoint cleanup");
      await page.waitFor(arrived("session"));
      await toConversation(page);
      const panel = "document.querySelector('#session .panel-question')";
      await page.waitFor(`${panel}?.textContent.includes('Keep the old endpoint?')`);
      assert.deepEqual(
        await page.eval(`[!!${panel}.querySelector('.answer.off'), ${panel}.querySelector('textarea').placeholder, ${panel}.querySelector('textarea').readOnly]`),
        [false, "Write to it while it works…", false],
        "the box takes what is written, for the session's next step",
      );
      await page.click("#session .panel-question textarea");
      await page.type(text);
      await page.click("#session .panel-question .send");
      const mine = `[...document.querySelectorAll('#session .msg.from-developer')].filter((m) => m.textContent.includes(${JSON.stringify(text)}))`;
      await page.waitFor(`${mine}.length === 2 && !${mine}.some((m) => m.classList.contains('out'))`);
      assert.deepEqual(store.takeInbox("asked-at-work").map((e) => [e.questionId, e.answer, e.message]), [[asked.id, text, undefined]], "delivered once, exactly as written, to that session, as the answer to that question");
      assert.equal(store.getQuestion(asked.id)?.answer?.via, "desk");
      await page.waitFor(`${mine}[1].querySelector('.msg-meta').textContent.includes('sent while it worked')`);
      assert.equal(await page.eval<boolean>(`${mine}[0].querySelector('.msg-meta').textContent.includes('sent while it worked')`), false, "the earlier same words are not marked");
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("keeps a question's box inert at work when the session takes no message then, or a hook must settle it", async () => {
    store.upsertSession({ id: "deaf-at-work", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "deaf at work", state: "working" });
    store.upsertSession({ id: "prompt-at-work", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "prompt at work", state: "working", takesMessagesWhileWorking: true });
    const asked = [
      store.ask({ sessionId: "deaf-at-work", kind: "question", text: "Rename the table?" }),
      store.ask({ sessionId: "prompt-at-work", kind: "permission", text: "Bash: rm -rf dist", options: ["Allow", "Deny"] }),
      store.ask({ sessionId: "prompt-at-work", kind: "question", text: "Which layout?", options: ["A", "B"], dialog: true }),
    ];
    // Another sub-agent's prompt, whose hook waits: only that one is answered from the desk.
    const awaited = store.ask({ sessionId: "prompt-at-work", kind: "permission", text: "Bash: npm publish", options: ["Allow", "Deny"] });
    const stop = store.listen("prompt-at-work", process.pid, { questions: [awaited.id] });
    try {
      const page = await open();
      await pickQuestion(page, "prompt at work", awaited.text);
      assert.equal(await page.eval<boolean>("!!document.querySelector('.next .answer.off')"), false, "the prompt whose hook waits is answered from the board");
      for (const q of asked) {
        await pickQuestion(page, q.sessionId === "deaf-at-work" ? "deaf at work" : "prompt at work", q.text);
        assert.deepEqual(
          await page.eval(`[!!document.querySelector('.next .answer.off'), document.querySelector('.next textarea').placeholder, !!document.querySelector('.next .go-link kbd')]`),
          [true, "Answer in its terminal", true],
          `${q.text}: answered in its terminal`,
        );
      }
    } finally {
      stop();
      for (const q of [...asked, awaited]) store.dismiss(q.id);
    }
  });

  it("opens what came earlier in a session on the turn right before its question", async () => {
    store.upsertSession({ id: "earlier", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "earlier turns", state: "waiting" });
    for (let i = 1; i <= 8; i++) store.addMessage({ sessionId: "earlier", from: "session", text: `Turn ${i}: ${"what the session reported at length. ".repeat(6)}` });
    const asked = store.ask({ sessionId: "earlier", kind: "question", text: "Ship the earlier turns?" });
    try {
      const page = await open();
      await pickQuestion(page, "earlier turns", "Ship the earlier turns?");
      await page.click(".next button", "Earlier in this session");
      const block = "document.querySelector('.next .conversation')";
      await page.waitFor(`${block} && ${STILL}`);
      const [top, height, shown] = await page.eval<[number, number, number]>(`[${block}.scrollTop, ${block}.scrollHeight, ${block}.clientHeight]`);
      assert.ok(height > shown, "longer than its box");
      assert.ok(Math.abs(top + shown - height) <= 1, `scrolled to its newest end: ${top} + ${shown} of ${height}`);
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("titles a turn that ends asking with its question, between what its message says before and after it, and leaves that turn out of the earlier ones", async () => {
    store.upsertSession({ id: "pin-copy", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "pin copy", state: "waiting" });
    store.addMessage({ sessionId: "pin-copy", from: "session", text: "Turn 1: the offline banner is in." });
    // As the Claude Code adapter records a turn that ends asking in plain text.
    const paragraph = "Si el PIN caduca, la copia guardada sigue en el móvil. ¿Lo dejo así, o la borro? Yo recomiendo borrarla.";
    store.addMessage({ sessionId: "pin-copy", from: "session", text: `Los tests pasan.\n\n${paragraph}` });
    const { before, question, after } = splitQuestion(paragraph);
    const asked = store.ask({ sessionId: "pin-copy", kind: "waiting", text: question, context: `Los tests pasan.\n\n${before}`, after });
    try {
      const page = await open();
      await pickQuestion(page, "pin copy", "¿Lo dejo así, o la borro?");
      assert.equal(await page.eval<string>("document.querySelector('.next .qtext').textContent"), "¿Lo dejo así, o la borro?");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.next :is(.qctx, .qtext, .qafter)')].map((e) => e.textContent)"), ["Los tests pasan.Si el PIN caduca, la copia guardada sigue en el móvil.", "¿Lo dejo así, o la borro?", "Yo recomiendo borrarla."], "in the order it was written");
      await page.click(".next button", "Earlier in this session");
      await page.waitFor("document.querySelector('.next .conversation')");
      const earlier = await page.eval<string>("document.querySelector('.next .conversation').textContent");
      assert.ok(earlier.includes("Turn 1: the offline banner is in."));
      assert.ok(!earlier.includes("Yo recomiendo borrarla"), "the asking turn is on the card already");
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("knows the message that asked a question however its sentences were spaced and its bold spans cut", async () => {
    const paragraphs = [
      "Done. Shall I push it?  It is small.  Or wait?",
      "已完成。要推送吗？这是小的。还要第二个吗？好。",
      "He acabado. **Una decisión. ¿Lo subo?**",
      "**Dos cosas. ¿Lo mando?** Tarda. **¿O espero? Di.** Fin.",
      "Ready.\nShall I push the **first**?\n  It is small.\nAnd the second? Say.",
    ];
    const asked = paragraphs.map((p) => ({ text: splitQuestion(p).question, message: `All done.\n\n${p}` }));
    // Stored before the text between its sentences was kept.
    asked.push({ text: "Shall I push it? Or wait?", message: "Shall I push it? It is small. Or wait?" });
    const page = await open();
    const known = await page.eval<boolean[][]>(`import("/answer.js").then(({ askedIn }) => { const asked = ${JSON.stringify(asked)}; return asked.map((q) => asked.map((m) => askedIn(q)({ from: "session", text: m.message }))); })`);
    const holds = (question: number, message: number) => question === message || (asked[question]?.text === "Shall I push it? Or wait?" && message === 0);
    assert.deepEqual(known, asked.map((_, q) => asked.map((_m, m) => holds(q, m))), "its own message and no other");
  });

  it("shows in an open session what it writes and what is typed to it while it works, without reopening", async () => {
    store.upsertSession({ id: "live-steps", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "live steps", state: "working" });
    store.addMessage({ sessionId: "live-steps", from: "developer", text: "migrate the schema", via: "terminal" });
    const page = await open();
    await page.click(".pv-ses", "live steps");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor("document.querySelector('#session .session-body')?.dataset.fetched === 'yes' && document.querySelector('#session').textContent.includes('migrate the schema')");
    // Mid-turn, neither its state nor its last message changes: only the conversation grows.
    store.addMessage({ sessionId: "live-steps", from: "session", text: "Generated the migration for the orders table.", step: true });
    await page.waitFor("document.querySelector('#session').textContent.includes('Generated the migration for the orders table.')");
    store.addMessage({ sessionId: "live-steps", from: "developer", text: "and keep the old column for a week", via: "terminal" });
    await page.waitFor("document.querySelector('#session').textContent.includes('and keep the old column for a week')");
    await page.press("Escape");
  });

  /** What the server answers from now on a device whose 24 hours ended; a reload loads the page's real fetch again. */
  const LOCKED_NEXT = `(() => {
    window.beforeReload = true;
    const real = window.fetch;
    window.fetch = (url, init) => String(url) === "/api/state" ? Promise.resolve(new Response("{}", { status: 401, headers: { "X-Agent-Desk-Locked": "1" } })) : real(url, init);
  })()`;
  /** The desk's state asked for from now on answered only by `window.answerState(saved)`, the requests so far, `saved` as the copy a device keeps of it (sw.js). */
  const STATE_HELD = `(() => {
    const real = window.fetch;
    const held = [];
    window.fetch = (url, init) => String(url) === "/api/state" ? real(url).then(async (r) => [await r.text(), r.headers.get("ETag")]).then(([body, tag]) => new Promise((done) => held.push((saved) => done(new Response(body, { headers: saved ? { "X-Agent-Desk-Saved-At": new Date().toISOString() } : { ETag: tag } }))))) : real(url, init);
    window.stateAsked = () => held.length;
    window.answerState = (saved = false) => held.splice(0).forEach((answer) => answer(saved));
  })()`;
  /** A session's box written in, as the developer's typing does, and left, which keeps it on the device at once. */
  const write = (page: Page, text: string) => page.eval(`(() => { const box = ${CHAT_BOX}; box.focus(); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new InputEvent("input", { bubbles: true })); dispatchEvent(new PageTransitionEvent("pagehide")); })()`);
  const CHAT_BOX = "document.querySelector('#session .chat-footer textarea')";
  const keptOnDevice = (text: string) => `JSON.stringify(${KEPT_DRAFTS}).includes(${JSON.stringify(text)})`;
  const NOT_KEPT = "document.querySelector('#session .status-line')?.textContent.includes('cannot keep what you write (the PIN was asked for in another tab since)')";
  /** Two tabs of one browser, sharing its storage, each with the session `id` open. */
  async function twoTabsOn(id: string): Promise<[Page, Page]> {
    store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: `${id} session`, takesMessagesWhileWorking: true });
    const first = await open();
    const tabs: [Page, Page] = [first, await open(1400, 900, { tabOf: first })];
    for (const tab of tabs) {
      await tab.click(".pv-ses", `${id} session`);
      await tab.waitFor(CHAT_BOX);
    }
    return tabs;
  }
  /** The device wiped in `tab`, as its unlock's end or the PIN page does, and the desk loaded again in it. */
  async function wipedIn(tab: Page): Promise<void> {
    await tab.eval("import('/device.js').then((m) => m.forgetDevice())");
    await tab.reloadedBy(() => tab.send("Page.reload"));
    await tab.waitFor(DRAWN);
  }

  /** Closed for good: open, it would write again on the device what it holds. */
  async function closed(tab: Page): Promise<void> {
    pages.splice(pages.indexOf(tab), 1);
    await tab.close();
    assert.deepEqual(tab.errors, []);
  }

  it("asks for the PIN again when the unlock ends, and drops what was being written", async () => {
    store.upsertSession({ id: "pin-ended", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "pin ended", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "pin ended");
    await page.click("#session .chat-footer textarea");
    await page.type("half a thought");
    await page.waitFor(`JSON.stringify(${KEPT_DRAFTS}).includes("half a thought")`);
    await page.eval(LOCKED_NEXT);
    await page.reloadedBy(() => fetchNow(page));
    await page.waitFor(`window.beforeReload === undefined && ${DRAWN}`);
    assert.ok(await page.eval<boolean>(DRAFTS_FORGOTTEN), "nothing written outlives the unlock");
    await page.click(".pv-ses", "pin ended");
    await page.waitFor("document.querySelector('#session .chat-footer textarea')");
    assert.equal(await page.eval<string>("document.querySelector('#session .chat-footer textarea').value"), "");
  });

  it("lets no tab write back what was being written once another tab ended the unlock, though it has not learnt of it", async () => {
    store.upsertSession({ id: "pin-ended-tabs", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "pin ended tabs", takesMessagesWhileWorking: true });
    const box = "document.querySelector('#session .chat-footer textarea')";
    const typed = "Object.values(localStorage).some((v) => v.includes('thought'))";
    // Two tabs of one browser, sharing its storage; A hears nothing more of the desk, which would answer it as unlocked.
    const a = await open();
    const b = await open(1400, 900, { tabOf: a });
    await a.eval(STATE_HELD);
    for (const tab of [a, b]) {
      await tab.click(".pv-ses", "pin ended tabs");
      await tab.waitFor(box);
    }
    await a.eval(`(() => { const box = ${box}; box.focus(); box.value = "first thought"; box.dispatchEvent(new InputEvent("input", { bubbles: true })); dispatchEvent(new PageTransitionEvent("pagehide")); })()`);
    assert.ok(await a.eval<boolean>(`JSON.stringify(${KEPT_DRAFTS}).includes("first thought")`), "while the unlock lasts the page's end keeps what was typed");
    // Typed again, A's second to keep it outlasts what follows: the timers its typing starts wait until the end.
    await a.eval(`(() => {
      window.held = [];
      const real = window.setTimeout;
      window.setTimeout = (run, _ms, ...args) => (held.push(() => run(...args)), 0);
      try {
        const box = ${box};
        box.value += ", then a second thought";
        box.dispatchEvent(new InputEvent("input", { bubbles: true }));
      } finally {
        window.setTimeout = real;
      }
    })()`);
    assert.ok(!(await a.eval<boolean>(`JSON.stringify(${KEPT_DRAFTS}).includes("second thought")`)), "what A typed waits for its second");
    // B is told the unlock ended: it drops what the device keeps and reloads.
    await b.eval(LOCKED_NEXT);
    await b.reloadedBy(() => fetchNow(b));
    await b.waitFor(`window.beforeReload === undefined && ${DRAWN}`);
    assert.ok(!(await b.eval<boolean>(typed)), "the device kept nothing once the unlock ended");
    // A closes before any word of it reaches it, then would be typed in again.
    await a.eval(`(() => { dispatchEvent(new PageTransitionEvent("pagehide")); held.forEach((run) => run()); })()`);
    await a.eval(`(() => { const box = ${box}; box.value += ", and a third thought"; box.dispatchEvent(new InputEvent("input", { bubbles: true })); box.blur(); })()`);
    assert.ok(!(await b.eval<boolean>(typed)), "nothing A held is written back to the device");
    // A page loaded since keeps what is typed in it again.
    await b.click(".pv-ses", "pin ended tabs");
    await b.click("#session .chat-footer textarea");
    await b.type("a new thought");
    await b.waitFor(`JSON.stringify(${KEPT_DRAFTS}).includes("a new thought")`);
    await b.eval(`(() => { const box = ${box}; box.value = ""; box.dispatchEvent(new InputEvent("input", { bubbles: true })); box.blur(); })()`);
    await b.waitFor(NO_DRAFT_KEPT);
  });

  it("keeps on the device again what a tab holds and is typed in it, once the desk itself answers it after another tab's wipe", async () => {
    const PROJECTS = "localStorage.getItem('agent-desk:projects')";
    const [a, b] = await twoTabsOn("unlocked-again");
    await write(a, "before the wipe");
    assert.ok(await a.eval<boolean>(keptOnDevice("before the wipe")));
    await a.eval(STATE_HELD);
    // Asked before the wipe and answered after it: no proof the device is unlocked since.
    await fetchNow(a);
    await a.waitFor("window.stateAsked() === 1");
    await wipedIn(b);
    await a.eval("window.answerState()");
    // The wipe heard of, A asks the desk by itself; the copy the device saved is no proof either.
    await a.waitFor("window.stateAsked() === 1");
    await write(a, "typed while it may be locked");
    assert.ok(await a.eval<boolean>(DRAFTS_FORGOTTEN), "an answer to a request older than the wipe proves nothing");
    await a.eval("import('/state.js').then((m) => m.chooseProjects(['web-shop']))");
    assert.equal(await a.eval<string | null>(PROJECTS), null, "nor does the choice of projects stay on the device");
    await a.waitFor(NOT_KEPT);
    await a.eval("window.answerState(true)");
    await fetchNow(a);
    await a.waitFor("window.stateAsked() === 1");
    await write(a, "typed over the saved desk");
    assert.ok(await a.eval<boolean>(DRAFTS_FORGOTTEN), "nor does the device's own copy of the desk");
    await a.eval("window.answerState()");
    await a.waitFor(keptOnDevice("typed over the saved desk"));
    await a.waitFor(`!${NOT_KEPT}`);
    assert.equal(await a.eval<string | null>(PROJECTS), '["web-shop"]');
    await a.eval("import('/state.js').then((m) => m.chooseProjects([]))");
    await write(a, "typed once unlocked");
    assert.ok(await a.eval<boolean>(keptOnDevice("typed once unlocked")));
    await write(a, "");
    await a.waitFor(NO_DRAFT_KEPT);
  });

  it("only reloads a tab whose timer runs after its unlock ended and another began, what that one keeps left on the device", async () => {
    const [a, b] = await twoTabsOn("woke-late");
    // A's first answer names an unlock's end an hour away, whose timer it sleeps through; none comes after.
    await a.eval(`(() => {
      const [real, later] = [window.fetch, window.setTimeout];
      let asked = 0;
      window.fetch = (url, init) => String(url) !== "/api/state" ? real(url, init) : asked++ ? new Promise(() => {}) : real(url).then(async (r) => new Response(await r.text(), { headers: { ETag: r.headers.get("ETag"), "X-Agent-Desk-Unlock-Ends": String(Date.now() + 36e5) } }));
      window.setTimeout = (run, ms, ...args) => (ms > 35e5 && ms < 37e5 ? ((window.unlockOver = run), 0) : later(run, ms, ...args));
    })()`);
    await fetchNow(a);
    await a.waitFor("window.unlockOver");
    await wipedIn(b);
    await b.click(".pv-ses", "woke-late session");
    await b.waitFor(CHAT_BOX);
    await write(b, "under the new unlock");
    await closed(b);
    await a.reloadedBy(() => a.eval("setTimeout(window.unlockOver)"));
    await a.waitFor(DRAWN);
    assert.ok(await a.eval<boolean>(keptOnDevice("under the new unlock")));
    await a.click(".pv-ses", "woke-late session");
    await a.waitFor(CHAT_BOX);
    await write(a, "");
    await a.waitFor(NO_DRAFT_KEPT);
  });

  /**
   * From now on `route` is answered in `tab` only by `window.answerLate()`: as locked, as a tab frozen meanwhile reads
   * it, and by the desk what it asked after, its state too.
   */
  const heldIn = (tab: Page, route: string) =>
    tab.eval(`(() => {
      const real = window.fetch, held = [];
      let answered = false;
      window.fetch = (url, init) => {
        if (answered) return real(url, init);
        if (String(url) === ${JSON.stringify(route)} || (held.length > 0 && String(url) === "/api/state")) return new Promise((done) => held.push((late) => done(late ? new Response('{"error":"locked: enter the PIN"}', { status: 401, headers: { "X-Agent-Desk-Locked": "1" } }) : real(url, init))));
        // The history is asked for when the state names another version of it.
        if (${JSON.stringify(route)} === "/api/history" && String(url) === "/api/state") return real(url).then(async (r) => new Response(JSON.stringify({ ...(await r.json()), history: "another" }), { headers: { ETag: "another" } }));
        return real(url, init);
      };
      window.heldAnswers = held;
      window.answerLate = () => { answered = true; held.forEach((answer, i) => answer(i === 0)); };
      window.notReloaded = true;
    })()`);

  /** Another once the device is wiped (device.js). */
  const MARK = "localStorage.getItem('agent-desk:forgotten')";
  for (const [asked, route, ask] of [
    ["its state", "/api/state", (page: Page) => fetchNow(page)],
    ["its history", "/api/history", (page: Page) => fetchNow(page)],
    ["a write", "/api/late-answer", (page: Page) => page.eval("void import('/server.js').then((m) => m.post('/api/late-answer')).catch(() => {})")],
  ] as const) {
    it(`leaves on the device what a newer unlock kept when a tab reads late that ${asked} met the end of the one before, and keeps there what is typed in that tab, not loaded again`, async () => {
      store.upsertSession({ id: "other-box", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "other box session" });
      const [a, b] = await twoTabsOn("heard-late");
      await heldIn(a, route);
      await ask(a);
      await a.waitFor("window.heldAnswers.length > 0");
      await wipedIn(b);
      await b.click(".pv-ses", "other box session");
      await b.waitFor(CHAT_BOX);
      await write(b, "under the newer unlock");
      await closed(b);
      const mark = await a.eval<string>(MARK);
      await write(a, "typed in the late tab");
      await a.waitFor(NOT_KEPT);
      assert.ok(!(await a.eval<boolean>(keptOnDevice("typed in the late tab"))), "refused until the desk answers it as unlocked");
      await a.eval("setTimeout(window.answerLate)");
      await a.waitFor(keptOnDevice("typed in the late tab"));
      assert.ok(await a.eval<boolean>(keptOnDevice("under the newer unlock")));
      await a.waitFor(`!${NOT_KEPT}`);
      assert.deepEqual(await a.eval(`[window.notReloaded, ${CHAT_BOX}.value, ${MARK}]`), [true, "typed in the late tab", mark], "neither loaded again nor wiped");
      await a.eval("import('/device.js').then((m) => m.forgetDevice())");
    });
  }

  it("says that a message was not sent when its tab reads late that it met the end of the unlock before, and keeps it to send again", async () => {
    const [a, b] = await twoTabsOn("sent-late");
    await heldIn(a, "/api/sessions/sent-late/message");
    await write(a, "refused late");
    // By the page itself: behind the other tab, it has no frames for a mouse's click to wait on.
    await a.eval("document.querySelector('#session .chat-footer .send').click()");
    await a.waitFor("window.heldAnswers.length === 1");
    await wipedIn(b);
    await closed(b);
    await a.eval("setTimeout(window.answerLate)");
    await a.waitFor("document.querySelector('#session .msg.out.failed')?.textContent.includes('this device was locked when the desk was asked')");
    await a.waitFor(keptOnDevice("refused late"));
    assert.ok(await a.eval<boolean>("window.notReloaded"));
    await a.eval("[...document.querySelectorAll('#session .msg.out.failed button')].find((b) => b.textContent.includes('Retry')).click()");
    await a.waitFor(NO_DRAFT_KEPT);
    assert.deepEqual(store.takeInbox("sent-late").map((e) => e.answer), ["refused late"]);
  });

  it("keeps what was being written when the app closes while the desk is unlocked", async () => {
    store.upsertSession({ id: "app-closed", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "app closed", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "app closed");
    await page.click("#session .chat-footer textarea");
    await page.type("half a thought");
    // As iOS closing the app: nothing warned the page, the draft is already on the device.
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.click(".pv-ses", "app closed");
    await page.waitFor("document.querySelector('#session .chat-footer textarea')?.value === 'half a thought'");
    await page.click("#session .chat-footer .primary");
    await page.waitFor(NO_DRAFT_KEPT);
    assert.deepEqual(store.takeInbox("app-closed").map((e) => e.answer), ["half a thought"], "sent, and no longer kept");
  });

  it("reloads when the unlock the desk named ends, so a device offline then shows nothing it saved", async () => {
    const page = await open();
    // What the server tells a device that entered the PIN: when its unlock ends, here in a moment from
    // its first answer, so a slow answer cannot already be past it. The tab's session storage outlives
    // the reload, to compare when it came with that end.
    await page.eval(`(() => {
      window.beforeReload = true;
      const real = window.fetch;
      let ends = "";
      window.fetch = (url, init) => String(url) === "/api/state" ? real(url).then(async (r) => {
        const body = await r.text();
        if (!ends) sessionStorage.setItem("ends", (ends = String(Date.now() + 800)));
        return new Response(body, { headers: { "Content-Type": "application/json", "X-Agent-Desk-Unlock-Ends": ends } });
      }) : real(url, init);
      addEventListener("pagehide", () => sessionStorage.setItem("left", String(Date.now())));
    })()`);
    await page.eval(`localStorage.setItem("agent-desk:drafts", JSON.stringify({ drafts: [["message-demo-pagos", "unsent idea"]], images: [] }))`);
    await page.eval(`localStorage.setItem("agent-desk:drafts:message-demo-pagos", JSON.stringify({ text: "unsent idea, longer", images: [], about: "", at: 1 }))`);
    await page.eval(`localStorage.setItem("agent-desk:reviews", JSON.stringify({ "rv-gone": { ops: [{ op: "set", key: "answers", value: "kept offline" }], at: 0.4 } }))`);
    await page.reloadedBy(() => fetchNow(page));
    await page.waitFor(`window.beforeReload === undefined && ${DRAWN}`);
    const [ends, left] = await page.eval<[number, number]>(`[Number(sessionStorage.getItem("ends")), Number(sessionStorage.getItem("left"))]`);
    assert.ok(ends > 0 && left >= ends, `not before the end (left at ${left}, the unlock ended at ${ends})`);
    assert.ok(await page.eval<boolean>(DRAFTS_FORGOTTEN), "its drafts went with the unlock");
    assert.deepEqual(await page.eval<string[]>("Object.keys(localStorage).filter((k) => k.startsWith('agent-desk:reviews'))"), [], "and the review changes kept on the device, an older page's or taken over by this one");
    assert.equal(await page.eval<string | null>("localStorage.getItem('agent-desk:projects')"), null, "and the projects chosen on it");
  });

  /** The desk behind its PIN, as Tailscale Serve reaches it for the developer's own device, which has not entered it: every page is the PIN page. */
  async function behindPin(test: (openPin: (how?: { source?: string; tabOf?: Page }) => Promise<Page>) => Promise<void>): Promise<void> {
    const remote = { host: "laptop.tail1234.ts.net:8443", user: "dev@example.com" };
    const served = await serve(store, remote);
    const proxy = http.createServer((req, res) => {
      const out = http.request({ host: "127.0.0.1", port: served.port, path: req.url, method: req.method, headers: { ...req.headers, host: remote.host, "tailscale-user-login": remote.user, ...(req.headers.origin ? { origin: `https://${remote.host}` } : {}) } }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      });
      out.on("error", (error) => res.writeHead(502).end(error.message));
      req.pipe(out);
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    const opened: Page[] = [];
    try {
      await test(async ({ source, tabOf } = {}) => {
        const page = await browser.newPage(390, 800, { tabOf });
        opened.push(page);
        if (source) await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
        await page.goto(`http://127.0.0.1:${(proxy.address() as import("node:net").AddressInfo).port}/`);
        await page.waitFor(PIN_FORM);
        return page;
      });
      for (const page of opened) assert.deepEqual(page.errors, []);
    } finally {
      for (const page of opened) await page.close();
      proxy.closeAllConnections();
      await new Promise((r) => proxy.close(r));
      await served.close();
    }
  }
  const PIN_FORM = "document.querySelector('#unlock input[type=password]')";

  it("drops on the PIN page all a device kept of the desk, also when its unlock ended while the desk was closed", () =>
    behindPin(async (openPin) => {
      const keys = JSON.stringify(["agent-desk:drafts", "agent-desk:drafts:message-gone", "agent-desk:reviews", "agent-desk:projects", "agent-desk:projects:added"]);
      const page = await openPin();
      await page.eval(`${keys}.forEach((k) => localStorage.setItem(k, "kept"))`);
      await page.goto(await page.eval<string>("location.href"));
      await page.waitFor(PIN_FORM);
      assert.deepEqual(await page.eval<(string | null)[]>(`${keys}.map((k) => localStorage.getItem(k))`), [null, null, null, null, null]);
    }));

  it("drops on the PIN page, while it is open, what a tab that had not seen the wipe yet still writes", () =>
    behindPin(async (openPin) => {
      // Two tabs of one browser, sharing its storage.
      const pin = await openPin();
      const late = await openPin({ tabOf: pin });
      await pin.reloadedBy(() => late.eval("localStorage.setItem('agent-desk:drafts:message-late', 'typed under the unlock that ended')"));
      await pin.waitFor(`${PIN_FORM} && localStorage.getItem('agent-desk:drafts:message-late') === null`);
    }));

  it("marks the device anew once the PIN is taken, so a locked answer to what another tab asked meanwhile, read later, is known as old", async () => {
    const { setPin } = await import("../src/server/remote-unlock.ts");
    setPin(store.paths.pin, "424242");
    try {
      await behindPin(async (openPin) => {
        // With no service worker: Chrome asks for its script without the unlock's cookie, which the desk refuses.
        const page = await openPin({ source: "delete Navigator.prototype.serviceWorker" });
        const MARK = "localStorage.getItem('agent-desk:forgotten')";
        const locked = await page.eval<string | null>(MARK);
        assert.ok(locked, "marked as the PIN page wiped it");
        await page.eval(`(() => { const pin = ${PIN_FORM}; pin.value = "424242"; pin.form.requestSubmit(); })()`);
        await page.waitFor(DRAWN);
        assert.notEqual(await page.eval<string | null>(MARK), locked);
      });
    } finally {
      fs.rmSync(store.paths.pin);
    }
  });

  it("registers the service worker on a device that entered the PIN, though Chrome fetches its script without the unlock cookie, and keeps the desk it saved", async () => {
    const { setPin } = await import("../src/server/remote-unlock.ts");
    setPin(store.paths.pin, "424242");
    try {
      await behindPin(async (openPin) => {
        const page = await openPin();
        await page.eval(`(() => { const pin = ${PIN_FORM}; pin.value = "424242"; pin.form.requestSubmit(); })()`);
        await page.waitFor(DRAWN);
        await page.eval("window.sameDocument = true");
        assert.match(await page.eval<string>("navigator.serviceWorker.ready.then((r) => r.active.scriptURL)"), /\/sw\.js$/);
        // The worker's own script and imports came marked locked (no cookie): that must not delete the copies it keeps, nor send the page back to the PIN.
        await page.waitFor("navigator.serviceWorker.controller");
        await page.eval(`fetch("/api/state").then((r) => r.status)`);
        const kept = `caches.open("agent-desk-2").then((c) => c.keys()).then((k) => k.some((r) => r.url.endsWith("/api/state")))`;
        await page.waitFor(`(window.kept ??= false) || (${kept}.then((k) => (window.kept = k)), false)`);
        assert.ok(await page.eval<boolean>("window.sameDocument === true && !document.querySelector('#unlock')"), "the page was not reloaded to the PIN");
      });
    } finally {
      fs.rmSync(store.paths.pin);
    }
  });

  it("asks for the PIN, and says why, on a device with no room to tell its other tabs its unlock ended", () =>
    behindPin(async (openPin) => {
      const page = await openPin({ source: "Storage.prototype.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }" });
      assert.match(await page.eval<string>("document.querySelector('#unlock .unlock-msg').textContent"), /could not tell its other tabs .*\(The quota has been exceeded\.\)/);
    }));

  /** Fills this browser's storage to its last character, but for what `free` names, under one key of no page's. */
  const FILL = `(() => {
    let all = "";
    for (let size = 2 ** 22; size >= 1; size = size > 1 ? size / 2 : 0) for (;;) try { localStorage.setItem("test:fill", all + "x".repeat(size)); all += "x".repeat(size); } catch { break; }
    return all.length;
  })()`;
  it("asks for the PIN again when the unlock ends though the device's storage has no room left", async () => {
    const page = await open();
    try {
      // A device never wiped: no mark there yet, whose place its new one could take.
      await page.eval("localStorage.clear()");
      await page.reloadedBy(() => page.send("Page.reload"));
      await page.waitFor(DRAWN);
      assert.ok((await page.eval<number>(FILL)) > 1e6, "full");
      await page.eval(LOCKED_NEXT);
      await page.reloadedBy(() => fetchNow(page));
      await page.waitFor(`window.beforeReload === undefined && ${DRAWN}`);
      assert.equal(await page.eval<string | null>("localStorage.getItem('agent-desk:forgotten')"), null, "no room for the mark");
    } finally {
      await page.eval("localStorage.removeItem('test:fill')");
    }
  });

  it("keeps a saved draft whose question or session the desk does not list, as unsent text", async () => {
    const page = await open();
    await page.eval(`localStorage.setItem("agent-desk:drafts", JSON.stringify({ drafts: [["answer-closed", "too late"], ["message-gone", "nobody"]], images: [] }))`);
    await page.goto(base + "/");
    await page.waitFor(`${DRAWN} && document.querySelectorAll('#unsent .unsent-text').length === 2`);
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('#unsent .unsent-what')].map((x) => x.textContent)"), ["too late", "nobody"]);
  });

  it("says when the device is not allowed, and how old the saved desk is", async () => {
    const page = await open();
    await page.eval(`(() => {
      window.realFetch = window.fetch;
      window.fetch = (url, init) => String(url) === "/api/state" ? Promise.resolve(new Response("{}", { status: 421 })) : window.realFetch(url, init);
    })()`);
    await fetchNow(page);
    await page.waitFor("document.querySelector('#status .offline')?.textContent.includes('not allowed')");
    const yesterday = new Date(Date.now() - 864e5).toISOString();
    await page.eval(`(() => {
      window.fetch = async (url, init) => {
        if (String(url) !== "/api/state") return window.realFetch(url, init);
        const headers = new Headers({ "X-Agent-Desk-Saved-At": ${JSON.stringify(yesterday)} });
        return new Response(await (await window.realFetch(url)).blob(), { headers });
      };
    })()`);
    await page.waitFor("document.querySelector('#status .offline')?.textContent.includes('Offline · last update Yesterday')");
    await page.eval("window.fetch = window.realFetch");
    await page.waitFor("!document.querySelector('#status .offline')");
  });


  it("a hidden page notifies on the computer, and on a phone leaves it to the push, which carries no text", async () => {
    const away = await elsewhere();
    const remote = away.url;
    /** The titles of the page's own notifications when a question opens while it is hidden. @param url where the page runs */
    const notified = async (url: string, text: string) => {
      // Where the page runs decides, not its size: a window wide enough to show the question in its card.
      const page = await browser.newPage(1400, 900);
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `Object.defineProperty(document, "hidden", { get: () => true });
          window.raised = [];
          window.Notification = class { static permission = "granted"; constructor(title) { raised.push(title); } };`,
      });
      await page.goto(url);
      await page.waitFor("document.title.endsWith('Agent Desk') && document.querySelector('.next')");
      const q = store.ask({ sessionId: "demo-iva", kind: "question", text });
      await page.waitFor(`document.body.textContent.includes(${JSON.stringify(text)})`);
      store.dismiss(q.id);
      return page.eval<string[]>("raised");
    };
    try {
      assert.match((await notified(base + "/", "Asked on the computer?")).join(), /New question/);
      assert.deepEqual(await notified(remote, "Asked on the phone?"), []);
    } finally {
      const opened = pages.splice(0);
      await Promise.all(opened.map((page) => page.close()));
      await away.close();
      for (const page of opened) assert.deepEqual(page.errors, [], "the page reports no errors");
    }
  });

  it("a tapped notification shows what needs the developer, whatever was open", async () => {
    const page = await open(390, 800);
    const [oldest] = store.openQuestions().sort((x, y) => x.askedAt.localeCompare(y.askedAt));
    assert.ok(oldest, "the demo asks something");
    // The board, its oldest question open in its session's card, in view, nothing over it.
    const shown = `!document.querySelector('dialog[open]') && (() => { const n = document.querySelector('.next'); const r = n?.getBoundingClientRect(); return n?.dataset.key === ${JSON.stringify(`nc-${oldest.sessionId}`)} && r.top >= 0 && r.top < innerHeight; })()`;
    await page.click(".pv-ses", "payment webhooks");
    await page.waitFor(arrived("session"));
    await page.eval(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { show: "needs" } }))`);
    await page.waitFor(shown);
    await page.click(".pv-ses", "payment webhooks");
    await page.waitFor(arrived("session"));
    await page.eval(`location.hash = "#needs"`);
    await page.waitFor(shown);
    await page.eval(`location.hash = ""`);
  });

  it("says the connection is lost when requests hang, also inside a session, and recovers", async () => {
    store.upsertSession({ id: "hung", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "hung line", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "hung line");
    await page.waitFor("document.querySelector('#session .chat-footer textarea')");
    // A computer asleep: no answer and no failure, only the page's own limit ends the wait (shortened here).
    await page.eval(`(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = () => timeout(300);
      window.realFetch = window.fetch;
      window.fetch = (url, init) => String(url) === "/api/state" ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) : window.realFetch(url, init);
    })()`);
    await fetchNow(page);
    await page.waitFor("document.querySelector('#status .offline')?.textContent.includes('agent-desk serve')");
    await page.waitFor("document.querySelector('#session .panel-status.offline')?.textContent.includes('agent-desk serve')");
    await page.eval("window.fetch = window.realFetch");
    await page.waitFor("!document.querySelector('#status .offline') && !document.querySelector('#session .panel-status.offline')");
  });

  it("shows a question as soon as it is asked, told by the desk's event stream, with no poll at all", async () => {
    const page = await browser.newPage(1400, 900);
    pages.push(page);
    // The poll's tick (live.js) taken away: only the event stream can bring the question.
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "const every = window.setInterval; window.setInterval = (fn, ms, ...rest) => (ms === 1500 ? 0 : every(fn, ms, ...rest));" });
    await page.goto(base + "/");
    await page.waitFor("document.querySelector('.next') && document.documentElement.dataset.live === 'stream'");
    const q = store.ask({ sessionId: "demo-iva", kind: "question", text: "Told by the stream?" });
    try {
      await page.waitFor(`${WAITING}?.textContent.includes('Told by the stream?')`);
    } finally {
      store.dismiss(q.id);
    }
    await page.waitFor(`!${WAITING}?.textContent.includes('Told by the stream?')`);
  });

  it("shows a question the session opened again in Waiting on you, in its place by when it was asked", async () => {
    const reopened = store.ask({ sessionId: "demo-iva", kind: "waiting", text: "Opened again in its place?" });
    const later = store.ask({ sessionId: "demo-iva", kind: "question", text: "Asked after it?" });
    store.closeOpen("demo-iva", { answer: "something else entirely", probable: true, which: (q) => q.id === reopened.id });
    // What waits, in order: the question open in its card, then a line each.
    const waits = "[...document.querySelectorAll('.pv-col[data-column=Waiting] :is(.next .qtext, .pv-need)')].map((e) => e.textContent)";
    const shows = (text: string) => `${waits}.some((t) => t.includes(${JSON.stringify(text)}))`;
    try {
      const page = await open();
      await page.waitFor(shows("Asked after it?"));
      assert.equal(await page.eval<boolean>(shows("Opened again in its place?")), false, "answered, it left Waiting on you");
      store.unanswered("demo-iva", reopened.id);
      await page.waitFor(shows("Opened again in its place?"));
      const order = await page.eval<string[]>(waits);
      const at = (text: string) => order.findIndex((t) => t.includes(text));
      assert.ok(at("Opened again in its place?") < at("Asked after it?"), `before the question asked after it: ${JSON.stringify(order)}`);
    } finally {
      store.dismiss(reopened.id);
      store.dismiss(later.id);
    }
  });

  it("shares one event stream among the tabs of a browser, handed to another tab when its tab closes", async () => {
    const noPoll = "const every = window.setInterval; window.setInterval = (fn, ms, ...rest) => (ms === 1500 ? 0 : every(fn, ms, ...rest));";
    const tab = async (of?: Page) => {
      const page = await browser.newPage(1400, 900, { tabOf: of });
      pages.push(page);
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: noPoll });
      await page.goto(base + "/");
      await page.waitFor("document.querySelector('.next') && document.documentElement.dataset.live === 'stream'");
      return page;
    };
    const first = await tab();
    const second = await tab(first);
    // The stream's lock alone: each tab holds its own lock of review changes too (review.js).
    const streams = (page: Page) => page.eval<number[]>("navigator.locks.query().then((s) => [s.held, s.pending].map((all) => all.filter((l) => l.name === 'agent-desk:events').length))");
    assert.deepEqual(await streams(second), [1, 1], "one tab holds the stream, the other waits to take it over");
    const shows = (text: string) => `${WAITING}?.textContent.includes(${JSON.stringify(text)})`;
    const q1 = store.ask({ sessionId: "demo-iva", kind: "question", text: "Heard in both tabs?" });
    try {
      await first.waitFor(shows("Heard in both tabs?"));
      await second.waitFor(shows("Heard in both tabs?"));
    } finally {
      store.dismiss(q1.id);
    }
    await first.close();
    pages.splice(pages.indexOf(first), 1);
    const q2 = store.ask({ sessionId: "demo-iva", kind: "question", text: "Heard once the first tab closed?" });
    try {
      await second.waitFor(shows("Heard once the first tab closed?"));
    } finally {
      store.dismiss(q2.id);
    }
    assert.deepEqual(first.errors, [], "the closed tab reported no errors");
  });

  it("when the desk stops, keeps its last state marked offline, with answering off and the draft kept, and comes back by itself", async () => {
    store.upsertSession({ id: "stopping", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "desk stopping", takesMessagesWhileWorking: true });
    // A desk of its own, to stop and start again on the same port.
    const own = await serve(store);
    const { createDeskServer } = await import("../src/server/server.ts");
    let back: http.Server | undefined;
    // Closed by the test before the desk it streams from: cutting its stream first logs one more unanswered request.
    const page = await browser.newPage(1400, 900);
    try {
      await page.goto(own.base + "/");
      await page.waitFor(`${DRAWN} && document.documentElement.dataset.live === 'stream'`);
      await page.click(".pv-ses", "desk stopping");
      await page.click("#session .chat-footer textarea");
      await page.type("half a thought");
      const box = "document.querySelector('#session .chat-footer textarea')";

      await own.close();
      await page.waitFor("document.querySelector('#status .offline')?.textContent.includes('Offline · last update')");
      assert.match(await page.eval<string>("document.querySelector('#status .offline').textContent"), /agent-desk serve/, "and why");
      assert.equal(await page.eval<string>("document.documentElement.dataset.live"), "poll", "polled while the stream is away");
      await page.waitFor(`${box}?.readOnly`);
      assert.deepEqual(
        await page.eval(`[${box}.value, ${box}.placeholder, ${box}.getAttribute("aria-disabled"), document.querySelector('#session .chat-footer .send').disabled, document.querySelector('#session .send-hint').textContent]`),
        ["half a thought", "Offline", "true", true, "Offline: it can be sent once the desk answers again."],
        "the draft stays, nothing can be sent, and the box says why",
      );
      assert.ok(await page.eval<boolean>("document.querySelector('#session').textContent.includes('desk stopping') && !!document.querySelector('#session .panel-status.offline')"), "the last state stays in view, marked");

      back = createDeskServer(store, own.port);
      await new Promise<void>((r) => back?.listen(own.port, "127.0.0.1", r));
      await page.waitFor(`!document.querySelector('#status .offline') && !${box}.readOnly && document.documentElement.dataset.live === 'stream'`, 10_000);
      assert.equal(await page.eval<string>(`${box}.value`), "half a thought");
      await page.press("Escape");
    } finally {
      await page.close();
      back?.closeAllConnections();
      await new Promise((r) => (back ? back.close(r) : r(undefined)));
    }
    // The browser logs each request the stopped desk could not answer; nothing else may have gone wrong.
    const unanswered = (e: string) => /^Failed to load resource: net::ERR_\w+ /.test(e) && e.includes(`${own.base}/api/`);
    assert.deepEqual(page.errors.filter((e) => !unanswered(e)), [], "the page reports no other errors");
  });

  it("shows a question asked during a turn only when the turn has finished writing it", async () => {
    store.upsertSession({ id: "still-writing", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "still writing" });
    store.updateSession("still-writing", (s) => ({ ...s, state: "working" }));
    const q = store.ask({ sessionId: "still-writing", kind: "question", text: "Half-written question?", writing: true });
    const page = await open();
    const seen = "document.body.textContent.includes('Half-written question?')";
    await new Promise((r) => setTimeout(r, 1800)); // more than a poll
    assert.equal(await page.eval<boolean>(seen), false, "held while its turn runs");
    store.addAfter(q.id, "The whole explanation.");
    store.releaseQuestions("still-writing");
    await page.waitFor(seen);
    store.dismiss(q.id);
  });

  it("gives two projects whose names hash alike colours of their own", async () => {
    for (const [id, name] of [["hue-a", "psicolegalmente"], ["hue-b", "cooktops-ng"]] as const) store.upsertSession({ id, provider: "Test", project: { name, dir: `/home/demo/Projects/${name}` }, title: `colour of ${name}` });
    const page = await open();
    const colours = await page.eval<string[]>(`["psicolegalmente", "cooktops-ng"].map((n) => getComputedStyle([...document.querySelectorAll('#projects .pname, .pv-off .pname')].find((e) => e.textContent === n).previousElementSibling).backgroundColor)`);
    assert.notEqual(colours[0], colours[1], `${colours[0]} and ${colours[1]}`);
    for (const id of ["hue-a", "hue-b"]) store.updateSession(id, (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
  });

  it("still honours the seen.json cut-off an earlier page wrote: results before it are seen, after it new, and opening one leaves the earlier ones alone", async () => {
    const own = new Store(path.join(tempHome(), "store"));
    own.upsertSession({ id: "legacy", provider: "Test", project: { name: "alpha", dir: "/home/demo/Projects/alpha" }, title: "work in alpha", state: "working" });
    const before = own.addResult({ sessionId: "legacy", title: "finished before the cut-off" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    own.addResult({ sessionId: "legacy", title: "finished after it" });
    fs.writeFileSync(own.paths.seen, JSON.stringify({ since: before.at }), { mode: 0o600 });
    const served = await serve(own);
    const page = await browser.newPage(1400, 900);
    try {
      await page.goto(served.base + "/");
      const fresh = "[...document.querySelectorAll('.pv-r .pv-r-t')].map((t) => t.textContent)";
      await page.waitFor(`${fresh}.length`);
      assert.deepEqual(await page.eval<string[]>(fresh), ["finished after it"], "its session's card shows as new only what came after the cut-off");
      await page.click(".pv-r", "finished after it");
      await page.waitFor(`${arrived("result")} && !${fresh}.length`);
      const seen = Object.fromEntries(own.listResults().map((r) => [r.title, r.seenAt !== undefined]));
      assert.deepEqual(seen, { "finished before the cut-off": false, "finished after it": true }, "only the result opened is marked; the cut-off keeps the earlier one seen");
      assert.equal(own.getSeen()?.since, before.at, "the cut-off is read, never rewritten");
    } finally {
      // The page first: a desk closed under it breaks its event stream, which the page reports as an error.
      await page.close();
      await served.close();
    }
    assert.deepEqual(page.errors, [], "the page reports no errors");
  });

  it("takes a result the store no longer holds as seen, from its × or its window, with no error", async () => {
    const own = new Store(path.join(tempHome(), "store"));
    own.upsertSession({ id: "gone-result", provider: "Test", project: { name: "alpha", dir: "/home/demo/Projects/alpha" }, title: "work in alpha", state: "working" });
    const dismissed = own.addResult({ sessionId: "gone-result", title: "alpha broke", status: "failed" });
    const opened = own.addResult({ sessionId: "gone-result", title: "alpha built" });
    const served = await serve(own);
    const page = await browser.newPage(1400, 900);
    try {
      await page.goto(served.base + "/");
      // Settled once the seen request's answer is read and no fetch of the state runs: a refusal's note
      // is shown in the microtasks after, so a zero timeout comes after it.
      await page.eval(`import('/server.js').then((m) => {
        window.desk = m;
        const real = window.fetch;
        window.fetch = async (url, init) => {
          const res = await real(url, init);
          if (!String(url).includes('/seen')) return res;
          const json = res.json.bind(res);
          res.json = () => json().finally(() => { window.seenRead = true; });
          return res;
        };
      })`);
      const line = `document.querySelector('[data-key="f-${dismissed.id}"]')`;
      const thumbnail = `document.querySelector('[data-key="r-${opened.id}"]')`;
      // A failure's line in its session's card has its ×; a result's thumbnail there opens its window.
      for (const [r, tile, button] of [[dismissed, line, `${line}?.querySelector('.rdismiss')`], [opened, thumbnail, thumbnail]] as const) {
        await page.waitFor(`!!${button}`);
        // Held before the store loses it: the click comes from a line still drawn when it went.
        await page.eval(`window.held = ${button}; window.seenRead = false`);
        fs.rmSync(own.paths.result(r.id));
        await page.eval("window.held.click()");
        await page.waitFor("window.seenRead && window.desk.requestsWaiting === 0");
        await page.eval("new Promise((done) => setTimeout(done, 0))");
        assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.said-note, .status-line[data-key^=said]')].map((t) => t.textContent)"), [], `${r.title}: nothing says it is missing`);
        await page.waitFor(`!${tile}`);
      }
    } finally {
      await page.close();
      await served.close();
    }
    assert.deepEqual(page.errors, [], "the page reports no errors");
  });

  it("keeps what was sent in the conversation while the device's saved copy answers for a slow computer", async () => {
    const sid = "full-load";
    store.upsertSession({ id: sid, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "a computer at full load", takesMessagesWhileWorking: true });
    store.updateSession(sid, (s) => ({ ...s, state: "working", activityAt: new Date().toISOString() }));
    store.addMessage({ sessionId: sid, from: "session", text: "Running the whole suite" });
    const page = await open();
    await page.click(".pv-ses", "a computer at full load");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    const chat = "document.querySelector('#session .conversation.chat')";
    await page.waitFor(`${chat}?.textContent.includes('Running the whole suite') && ${STILL}`);
    // From now on the conversation comes from the copy the device saved before, as sw.js answers past its wait.
    await page.eval(`(async () => {
      const saved = await (await fetch('/api/sessions/${sid}/messages')).text();
      const real = window.fetch;
      window.savedServed = 0;
      window.slow = true;
      window.fetch = (url, init) => window.slow && String(url).endsWith('/${sid}/messages')
        ? (window.savedServed++, Promise.resolve(new Response(saved, { headers: { 'Content-Type': 'application/json', 'X-Agent-Desk-Saved-At': new Date(Date.now() - 60000).toISOString() } })))
        : real(url, init);
    })()`);
    await page.click("#session .chat-footer textarea");
    await page.type("how is it going?");
    await page.click("#session .chat-footer .send");
    const sent = `[...${chat}.querySelectorAll('.msg.from-developer')].filter((m) => m.textContent.includes('how is it going?'))`;
    await page.waitFor(`${sent}.length === 1 && !!${sent}[0].querySelector('.delivered')`);
    const served = await page.eval<number>("window.savedServed");
    store.addMessage({ sessionId: sid, from: "session", text: "Half of it passes" });
    await page.waitFor(`window.savedServed > ${served}`);
    await page.eval("new Promise((done) => setTimeout(done, 100))");
    assert.equal(await page.eval<number>(`${sent}.length`), 1, "the saved copy predates the message: it stays on the page as sent");
    await page.eval("window.slow = false");
    await page.waitFor(`${chat}.textContent.includes('Half of it passes')`);
    assert.equal(await page.eval<number>(`${sent}.length`), 1, "once the computer answers, the conversation holds it once");
    await page.press("Escape");
  });

  it("marks a session unread back to the board, and opening it reads it again", async () => {
    store.upsertSession({ id: "come-back", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "come back later" });
    store.updateSession("come-back", (s) => ({ ...s, state: "waiting", lastMessage: { text: "Here is the long report", at: new Date().toISOString() } }));
    // The card the session holds says what it said last while the developer has not read it.
    await withBoards({ "web-shop": "# web-shop\n\n## Doing\n- Read the long report [lock] come-back\n" }, async () => {
      const page = await open();
      const card = "document.querySelector('.pv-board .pv-card[data-title=\"Read the long report\"]')";
      const unread = `${card}?.querySelector('.pv-agents .new-mark')?.textContent === 'New'`;
      const read = `${card}?.textContent.includes('Waiting for you') && !${card}.querySelector('.new-mark')`;
      await page.waitFor(unread);
      await page.click(".pv-card[data-title='Read the long report'] .pv-t > span");
      await page.waitFor(`document.querySelector('#session .win-card')?.textContent.includes('Mark unread')`);
      await page.waitFor(read);
      assert.ok(store.getSession("come-back")?.readAt, "opened: read");
      await page.click("#session .win-card button", "Mark unread");
      await page.waitFor(`!document.getElementById('session').open && ${unread}`);
      assert.equal(store.getSession("come-back")?.readAt, undefined);
      await page.click(".pv-card[data-title='Read the long report'] .pv-t > span");
      await page.waitFor(read);
      await page.press("Escape");
    });
  });

  it("keeps in view a session that ended asking, until it is opened", async () => {
    store.upsertSession({ id: "ended-asking", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "gone mid question" });
    store.updateSession("ended-asking", (s) => ({ ...s, state: "ended", endedAsking: true, lastMessage: { text: "Should I delete it?", at: new Date().toISOString() } }));
    const page = await open();
    const chip = sessionChipOf("gone mid question");
    await page.waitFor(`${chip}?.textContent.includes('Ended')`);
    await page.click(".pv-ses", "gone mid question");
    await page.waitFor(`document.getElementById('session').open`);
    await page.waitFor(`document.querySelector('#session .win-card')?.textContent.includes('Mark unread')`);
    await page.press("Escape");
    await page.waitFor(`!${chip}`);
    // Started again, it is an ordinary live session even if an old mark is left on it.
    store.updateSession("ended-asking", (s) => ({ ...s, state: "waiting", readAt: undefined as never, lastMessage: { text: "Should I delete it?", at: new Date().toISOString() } }));
    await page.waitFor(`${chip}?.textContent.includes('Waiting for you')`);
    assert.ok(!(await page.eval<string>(`${chip}.textContent`)).includes("Ended"));
  });

  it("warns only when a plan window fills before it resets", async () => {
    const page = await open();
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const resetsAt = new Date(Date.now() + 3 * 3600_000).toISOString();
    store.recordPlan([{ label: "5 h", percent: 50, resetsAt }], at(40));
    store.recordPlan([{ label: "5 h", percent: 70, resetsAt }], at(1));
    // A row of the bell's menu, among the warnings it counts.
    await page.waitFor(`[...document.querySelectorAll('#warnings .alert-row.warn')].some((r) => r.textContent.includes('5 h limit: at this pace, out around'))`);
    fs.rmSync(store.paths.plan);
    await page.waitFor(`!document.querySelector('#warnings')?.textContent.includes('5 h limit')`);
  });

  it("sends an image pasted into the box with the message", async () => {
    store.upsertSession({ id: "with-image", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "hero picture", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "hero picture");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.click("#session .chat-footer textarea");
    await page.type("like this one");
    await page.eval(`(() => {
      const png = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([png], "shot.png", { type: "image/png" }));
      document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("document.querySelector('#session .attached img')?.complete");
    assert.equal(await page.eval<string>("document.querySelector('#session .chat-footer textarea').value"), "like this one", "the text typed stays as it was");
    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('like this one') && m.querySelector('.msg-imgs img') && m.querySelector('.delivered'))");
    const [entry] = store.takeInbox("with-image");
    assert.equal(entry?.answer, "like this one");
    assert.equal(entry?.images?.length, 1);
    assert.ok(store.imageFile(entry?.images?.[0] ?? ""), "the image is in the store");
  });

  it("leaves to the browser a file copied in a file manager, pasted with its name as text, and attaches an untyped image pasted alone", async () => {
    store.upsertSession({ id: "pasting-files", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "files pasted from a file manager", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "files pasted from a file manager");
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    await page.eval(`(() => {
      const real = window.fetch;
      window.sent = [];
      window.fetch = (url, init) => (new URL(String(url), location.href).pathname === "/api/images" && window.sent.push(init.headers["Content-Type"]), real(url, init));
    })()`);
    /** Pastes into the box an untyped file (a Makefile's text or the fixture PNG), with its name as text/plain when `named`; true when the browser's own paste is left to run. */
    const paste = (bytes: "makefile" | "png", named: boolean) =>
      page.eval<boolean>(`(() => {
        const data = new DataTransfer();
        const bytes = ${JSON.stringify(bytes)} === "png" ? Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0)) : "all:\\n\\tnode build.js\\n";
        // As Chrome puts a file copied in a file manager: the file, with no type for an unknown extension, and its name as text.
        data.items.add(new File([bytes], ${JSON.stringify(bytes)} === "png" ? "Captura" : "Makefile", { type: "" }));
        if (${named}) data.setData("text/plain", "Makefile");
        return document.querySelector("#session .chat-footer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);

    assert.equal(await paste("makefile", true), true, "the browser pastes its name into the box");
    await page.waitFor(STILL);
    assert.deepEqual(await page.eval<string[]>("window.sent"), [], "nothing uploaded");
    assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.said-note, .status-line[data-key^=said]')].map((t) => t.textContent)"), [], "and nothing says it cannot be read");

    assert.equal(await paste("png", false), false, "an untyped file pasted alone is taken by the box");
    await page.waitFor("document.querySelector('#session .chat-footer .attached img')?.complete");
    assert.deepEqual(await page.eval<string[]>("window.sent"), ["image/png"], "attached as the PNG its bytes say");
  });

  it("counts the images still on their way toward the 10 a message takes", async () => {
    store.upsertSession({ id: "dropping-fast", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "screenshots dropped fast", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "screenshots dropped fast");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    // Every image stays on its way until `release()`.
    await page.eval(`(() => {
      const real = window.fetch;
      window.held = [];
      window.fetch = (url, init) => new URL(String(url), location.href).pathname === "/api/images" ? new Promise((go) => window.held.push(() => go(real(url, init)))) : real(url, init);
      window.release = () => window.held.forEach((go) => go());
    })()`);
    const drop = (from: number) =>
      page.eval(`(() => {
        const data = new DataTransfer();
        for (let i = ${from}; i < ${from} + 6; i++) data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0)), new Uint8Array([i])], "shot-" + i + ".png", { type: "image/png" }));
        document.querySelector("#session .chat-footer textarea").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      })()`);
    await drop(0);
    await page.waitFor("window.held.length === 6");
    await drop(6);
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('At most 10 images'))");
    assert.equal(await page.eval<number>("window.held.length"), 10, "the six on their way leave room for four");
    await page.eval("window.release()");
    await page.waitFor("document.querySelectorAll('#session .chat-footer .attached img').length === 10");
    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.querySelectorAll('.msg-imgs img').length === 10 && m.querySelector('.delivered'))");
    assert.equal(store.takeInbox("dropping-fast")[0]?.images?.length, 10);
  });

  it("converts a dropped image the store does not keep as is (an iPhone's HEIC) one at a time, and names one this browser cannot read", async () => {
    store.upsertSession({ id: "dropping-heic", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "screenshots from a phone", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "screenshots from a phone");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    // What each upload says it carries; how many conversions run at once, each from its decoding to its encoding (or its
    // failed decoding); and, while `window.hold` is set, every decoding waits for `release()`.
    // `window.bmp(width, height, noise)`: a 24-bit BMP, which Chrome reads and the store does not keep, black at its top left
    // quarter, or noise throughout.
    await page.eval(`(() => {
      window.bmp = (width, height, noise) => {
        const size = 54 + width * 3 * height, view = new DataView(new ArrayBuffer(size)), pixels = new Uint8Array(view.buffer, 54);
        [[0, 2, 0x4d42], [2, 4, size], [10, 4, 54], [14, 4, 40], [18, 4, width], [22, 4, -height], [26, 2, 1], [28, 2, 24]].forEach(([at, n, v]) => (n === 2 ? view.setUint16(at, v, true) : view.setInt32(at, v, true)));
        if (noise) for (let at = 0; at < pixels.length; at += 65536) crypto.getRandomValues(pixels.subarray(at, at + 65536));
        else for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.fill(x < width / 2 && y < height / 2 ? 0 : 255, (y * width + x) * 3, (y * width + x + 1) * 3);
        return view.buffer;
      };
      window.shot = window.bmp(40, 30, false);
      const real = window.fetch, decode = window.createImageBitmap, toBlob = HTMLCanvasElement.prototype.toBlob;
      window.sent = [];
      window.fetch = (url, init) => (new URL(String(url), location.href).pathname === "/api/images" && window.sent.push(init.headers["Content-Type"]), real(url, init));
      window.held = [];
      window.converting = 0;
      window.mostConverting = 0;
      const decoding = (...args) => decode(...args).catch((e) => (window.converting--, Promise.reject(e)));
      window.createImageBitmap = (...args) => {
        window.mostConverting = Math.max(window.mostConverting, ++window.converting);
        return window.hold ? new Promise((go) => window.held.push(() => go(decoding(...args)))) : decoding(...args);
      };
      HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
        return toBlob.call(this, (blob) => (window.converting--, done(blob)), ...rest);
      };
      window.release = () => window.held.forEach((go) => go());
    })()`);
    /** Drops files labelled image/heic: a 40×30 BMP's bytes (Chrome reads an image by its content) or bytes no browser reads. */
    const drop = (names: string[], bytes: "bmp" | "junk") =>
      page.eval(`(() => {
        const bytes = ${JSON.stringify(bytes)} === "bmp" ? window.shot : new TextEncoder().encode("not an image at all");
        const data = new DataTransfer();
        for (const name of ${JSON.stringify(names)}) data.items.add(new File([bytes], name, { type: "image/heic" }));
        document.querySelector("#session .chat-footer textarea").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      })()`);
    const thumbs = "document.querySelectorAll('#session .chat-footer .attached img').length";
    // A conversion takes as long as the device needs: waited for while the box says it is attaching.
    const attaching = "document.querySelector('#session .chat-footer .attaching')";

    await drop(["Captura 2026-11-27 a las 15.23.31.heic"], "bmp");
    await page.waitFor(`${thumbs} === 1 && document.querySelector('#session .attached img').complete && document.querySelector('#session .attached img').naturalWidth === 40`, undefined, attaching);
    assert.deepEqual(await page.eval<string[]>("window.sent"), ["image/png"], "uploaded as a PNG, which the store keeps");

    await drop(["Captura rota.heic"], "junk");
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('Captura rota.heic: this browser cannot read image/heic; attach it as PNG or JPEG'))", undefined, attaching);
    assert.equal(await page.eval<number>(thumbs), 1, "nothing attached for it");
    assert.deepEqual(await page.eval<string[]>("window.sent"), ["image/png"], "and nothing uploaded");

    // Past the 20 MB the store keeps, one this browser cannot decode is named as unreadable: a smaller file of it would not help.
    await page.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(21 * 1024 * 1024).fill(7)], "IMG_0002.heic", { type: "image/heic" }));
      document.querySelector("#session .chat-footer textarea").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('IMG_0002.heic: this browser cannot read image/heic; attach it as PNG or JPEG'))", undefined, attaching);
    assert.equal(await page.eval<number>(thumbs), 1, "nothing attached for it");

    // A conversion is part of its upload: those still waiting to be converted count toward the 10 a message takes.
    await page.eval("window.hold = true");
    await drop(Array.from({ length: 6 }, (_, i) => `shot-${i}.heic`), "bmp");
    await page.waitFor("window.held.length === 1");
    await drop(Array.from({ length: 6 }, (_, i) => `shot-${6 + i}.heic`), "bmp");
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('At most 10 images'))");
    await page.waitFor(STILL);
    assert.equal(await page.eval<number>("window.held.length"), 1, "one decoded at a time, the rest waiting their turn");
    await page.eval("window.hold = false, window.release()");
    await page.waitFor(`${thumbs} === 10`, undefined, attaching);
    assert.equal(await page.eval<number>("window.sent.length"), 10, "one attached and six on their way left room for three");
    assert.equal(await page.eval<number>("window.mostConverting"), 1, "never two conversions at once");
    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.querySelectorAll('.msg-imgs img').length === 10 && m.querySelector('.delivered'))");
    const sent = store.takeInbox("dropping-heic")[0]?.images ?? [];
    assert.equal(sent.length, 10);
    assert.deepEqual([...new Set(sent.map((id) => store.imageFile(id)?.ext))], ["png"], "every one kept as a PNG");

    // A photo, whose PNG would pass the 4 MB a phone's screenshot fits in (1600×1000 pixels of noise: 4.8 MB), goes as a JPEG.
    await page.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([window.bmp(1600, 1000, true)], "IMG_0001.heic", { type: "image/heic" }));
      document.querySelector("#session .chat-footer textarea").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor(`${thumbs} === 1`, undefined, attaching);
    assert.equal(await page.eval<string>("window.sent.at(-1)"), "image/jpeg");
    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.querySelectorAll('.msg-imgs img').length === 1 && m.querySelector('.delivered'))");
    assert.deepEqual((store.takeInbox("dropping-heic")[0]?.images ?? []).map((id) => store.imageFile(id)?.ext), ["jpg"], "kept as a JPEG");

    // One with transparency (a 32-bit BMP with an alpha mask: its top left quarter transparent, noise elsewhere) goes as a
    // JPEG too, white where it was transparent, not black.
    const pixel = await page.eval<[string, ...number[]]>(`(async () => {
      const [width, height] = [2000, 1200], size = 122 + width * height * 4, view = new DataView(new ArrayBuffer(size)), pixels = new Uint8Array(view.buffer, 122);
      [[0, 2, 0x4d42], [2, 4, size], [10, 4, 122], [14, 4, 108], [18, 4, width], [22, 4, -height], [26, 2, 1], [28, 2, 32], [30, 4, 3],
        [54, 4, 0x00ff0000], [58, 4, 0x0000ff00], [62, 4, 0x000000ff], [66, 4, 0xff000000 | 0], [70, 4, 0x73524742]].forEach(([at, n, v]) => (n === 2 ? view.setUint16(at, v, true) : view.setInt32(at, v, true)));
      for (let at = 0; at < pixels.length; at += 65536) crypto.getRandomValues(pixels.subarray(at, at + 65536));
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[(y * width + x) * 4 + 3] = x < width / 2 && y < height / 2 ? 0 : 255;
      const real = window.fetch;
      window.fetch = (url, init) => (new URL(String(url), location.href).pathname === "/api/images" && (window.uploaded = init.body), real(url, init));
      const data = new DataTransfer();
      data.items.add(new File([view.buffer], "IMG_0003.heic", { type: "image/heic" }));
      document.querySelector("#session .chat-footer textarea").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      while (!window.uploaded) await new Promise((go) => setTimeout(go, 50));
      const image = await createImageBitmap(window.uploaded);
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return [window.uploaded.type, ...context.getImageData(100, 100, 1, 1).data];
    })()`);
    assert.equal(pixel[0], "image/jpeg", "its PNG passes the 4 MB budget");
    assert.ok(pixel.slice(1, 4).every((c) => Number(c) > 245), `white where it was transparent, got rgb(${pixel.slice(1, 4).join(", ")})`);
  });

  it("attaches an image as its bytes say, whatever its label, and names what it leaves out", async () => {
    store.upsertSession({ id: "mislabelled", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "images labelled oddly", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "images labelled oddly");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    // What each upload says it carries; `window.png` is the fixture PNG, `window.jpeg` a JPEG this browser made.
    const jpeg = await page.eval<string>(`(async () => {
      const real = window.fetch;
      window.sent = [];
      window.fetch = (url, init) => (new URL(String(url), location.href).pathname === "/api/images" && window.sent.push(init.headers["Content-Type"]), real(url, init));
      window.png = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0));
      const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
      canvas.getContext("2d").fillRect(0, 0, 20, 15);
      window.jpeg = new Uint8Array(await (await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.8))).arrayBuffer());
      return btoa(String.fromCharCode(...window.jpeg));
    })()`);
    const thumbs = "document.querySelectorAll('#session .chat-footer .attached img').length";
    const box = "document.querySelector('#session .chat-footer textarea')";

    // Picked: a PNG with no type, and a JPEG labelled image/jpg, as some browsers and file managers label them.
    await page.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([window.png], "no-type.png", { type: "" }));
      data.items.add(new File([window.jpeg], "photo.jpg", { type: "image/jpg" }));
      const input = document.querySelector("#session .chat-footer input[type=file]");
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await page.waitFor(`${thumbs} === 2`);
    assert.deepEqual((await page.eval<string[]>("window.sent")).sort(), ["image/jpeg", "image/png"], "each under the type its bytes say");

    // Dropped: a file with no type lights the box, and is attached; a PDF beside it is named, not dropped without a word.
    const lit = await page.eval<boolean>(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([window.png], "Captura.png", { type: "" }));
      data.items.add(new File(["%PDF-1.7"], "notes.pdf", { type: "application/pdf" }));
      ${box}.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
      const lit = ${box}.closest(".compose").classList.contains("drop-over");
      ${box}.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      return lit;
    })()`);
    assert.equal(lit, true, "lit for a file with no type");
    await page.waitFor(`${thumbs} === 3 && [...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('notes.pdf: not an image, left out'))`);

    // Larger than the store keeps: refused before its upload, by name.
    await page.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([window.png, new Uint8Array(21 * 1024 * 1024)], "huge.png", { type: "image/png" }));
      ${box}.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('huge.png: larger than 20 MB, the most the desk keeps; attach a smaller image'))");
    assert.equal(await page.eval<number>("window.sent.length"), 3, "nothing uploaded for it");

    // Refused by the desk at its upload (answered here as the desk answers one without an image/* type): the refusal names the file.
    await page.eval(`(() => {
      const sending = window.fetch;
      window.fetch = (url, init) => {
        if (new URL(String(url), location.href).pathname !== "/api/images") return sending(url, init);
        window.fetch = sending;
        return Promise.resolve(new Response(JSON.stringify({ error: "expected the image itself, with an image/* Content-Type" }), { status: 415, headers: { "Content-Type": "application/json" } }));
      };
      const data = new DataTransfer();
      data.items.add(new File([window.png], "refused.png", { type: "image/png" }));
      ${box}.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('refused.png: expected the image itself, with an image/* Content-Type'))");
    assert.equal(await page.eval<number>(thumbs), 3, "nothing attached for it");

    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.querySelectorAll('.msg-imgs img').length === 3 && m.querySelector('.delivered'))");
    const kept = (store.takeInbox("mislabelled")[0]?.images ?? []).map((id) => fs.readFileSync(store.imageFile(id)?.file ?? "").toString("base64"));
    assert.deepEqual(kept.sort(), [PNG.toString("base64"), PNG.toString("base64"), jpeg].sort(), "every one kept byte for byte as it was");
  });

  it("takes images dropped onto the box, which lights up while they are over it; leaves other files out and text to the box", async () => {
    store.upsertSession({ id: "dropping", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "dropped screenshots", takesMessagesWhileWorking: true });
    const page = await open();
    await page.click(".pv-ses", "dropped screenshots");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes'`);
    const png = PNG.toString("base64");
    /** A drag event on the box, as the browser sends one: its files (name, type) and text. */
    const drag = (type: string, files: [string, string][], text = "") =>
      page.eval<{ prevented: boolean; lit: boolean; border: string }>(`(() => {
        const data = new DataTransfer();
        for (const [name, type] of ${JSON.stringify(files)}) data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0))], name, { type }));
        if (${JSON.stringify(text)}) data.setData("text/plain", ${JSON.stringify(text)});
        const box = document.querySelector("#session .chat-footer textarea");
        const e = new DragEvent(${JSON.stringify(type)}, { dataTransfer: data, bubbles: true, cancelable: true });
        box.dispatchEvent(e);
        const compose = box.closest(".compose");
        compose.getAnimations().forEach((a) => a.finish()); // the border's colour as it ends, not mid-transition
        return { prevented: e.defaultPrevented, lit: compose.classList.contains("drop-over"), border: getComputedStyle(compose).borderTopColor };
      })()`);
    const thumbs = "document.querySelectorAll('#session .chat-footer .attached img').length";
    const shot: [string, string] = ["shot.png", "image/png"];

    const resting = (await drag("dragleave", [])).border;
    const over = await drag("dragover", [shot]);
    assert.deepEqual({ ...over, border: over.border !== resting }, { prevented: true, lit: true, border: true }, "an image over the box: it takes it, and its border says so");
    assert.equal((await drag("dragleave", [shot])).lit, false, "gone from the box: no longer lit");
    await drag("dragover", [shot]);
    assert.deepEqual(await drag("drop", [shot]), { prevented: true, lit: false, border: resting }, "dropped: the browser opens nothing");
    await page.waitFor(`${thumbs} === 1 && document.querySelector('#session .attached img').complete`);

    // The box's pictures, text and buttons are one composer: crossing from one part to another, it stays lit.
    await drag("dragover", [shot]);
    assert.equal(
      await page.eval(`(() => {
        const img = document.querySelector("#session .chat-footer .attached img"), pencil = document.querySelector("#session .chat-footer .send-col .reply-edit");
        img.dispatchEvent(new DragEvent("dragleave", { relatedTarget: pencil, bubbles: true }));
        return img.closest(".compose").classList.contains("drop-over");
      })()`),
      true,
      "from a picture to the box's buttons: still lit",
    );
    await drag("dragleave", []);

    /** A drag as Safari shows it until the drop: it carries files, but lists none of them. */
    const hidden = (type: string) =>
      page.eval<{ prevented: boolean; lit: boolean; effect: string }>(`(() => {
        const box = document.querySelector("#session .chat-footer textarea");
        const e = new DragEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true });
        const data = { types: ["Files"], items: [], files: [], dropEffect: "none" };
        Object.defineProperty(e, "dataTransfer", { value: data });
        box.dispatchEvent(e);
        return { prevented: e.defaultPrevented, lit: box.closest(".compose").classList.contains("drop-over"), effect: data.dropEffect };
      })()`);
    assert.deepEqual(await hidden("dragover"), { prevented: true, lit: true, effect: "copy" }, "files it cannot see yet may be images: lit, and dropped as a copy");
    const dropped = await hidden("drop");
    assert.deepEqual([dropped.prevented, dropped.lit], [true, false], "and the drop takes only the images among them");
    assert.equal(await page.eval<number>(thumbs), 1);

    /** A file dragged onto a part of the page that is no box. */
    const outside = (type: string, where: string) =>
      page.eval<boolean>(`(() => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
        const e = new DragEvent(${JSON.stringify(type)}, { dataTransfer: data, bubbles: true, cancelable: true });
        document.querySelector(${JSON.stringify(where)}).dispatchEvent(e);
        return e.defaultPrevented;
      })()`);
    for (const where of ["#session .chat-footer .send-hint", "#session .session-body", "header.top"])
      assert.deepEqual([await outside("dragover", where), await outside("drop", where)], [true, true], `dropped on ${where}: the browser opens nothing`);
    assert.equal(await page.eval<number>(thumbs), 1, "and nothing is attached");

    const notes: [string, string] = ["notes.pdf", "application/pdf"];
    assert.deepEqual(await drag("dragover", [notes]), { prevented: true, lit: false, border: resting }, "a file it does not take: not lit, and not dropped");
    assert.equal((await drag("drop", [notes])).prevented, true, "never opened in place of the desk");
    const text = await drag("dragover", [], "some words");
    assert.deepEqual([text.prevented, text.lit, (await drag("drop", [], "some words")).prevented], [false, false, false], "text dragged in is the box's as always");

    const many = Array.from({ length: 10 }, (_, i): [string, string] => [`shot-${i}.jpg`, "image/jpeg"]);
    await drag("drop", many);
    await page.waitFor(`${thumbs} === 10 && [...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.includes('At most 10 images'))`);
    await page.click("#session .chat-footer .primary");
    await page.waitFor("[...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.querySelectorAll('.msg-imgs img').length === 10 && m.querySelector('.delivered'))");
    assert.equal(store.takeInbox("dropping")[0]?.images?.length, 10, "sent with the message, as pasted ones are");

    // A permission prompt's box takes no images, and the browser opens none dropped there.
    const asked = store.ask({ sessionId: "dropping", kind: "permission", text: "Bash: rm -rf dist", options: ["Allow", "Deny"] });
    try {
      await page.waitFor("document.querySelector('#session .chat-footer .decide')");
      assert.deepEqual(await drag("dragover", [shot]), { prevented: true, lit: false, border: resting });
      assert.equal((await drag("drop", [shot])).prevented, true);
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("names each local server by its program and port, and past three shows two in the window, the rest unfolding in place", () =>
    withBoards({ "web-shop": SHOP_BOARD }, () =>
      ownDesk(
        async (page, own) => {
          await openCard(page, "Order summary beside the cart");
          const chips = `[...${CARD}.querySelectorAll('.s-live')]`;
          const more = `${CARD}.querySelector('.show-more')`;
          await page.waitFor(more);
          assert.deepEqual(await page.eval<string[]>(`${chips}.map((c) => c.textContent.trim())`), ["vite dev :5173", "storybook :6006"]);
          assert.match(await page.eval<string>(`${chips}[0].title`), /^vite dev · http:\/\/localhost:5173\/?\nup for /);
          assert.deepEqual(await page.eval<string[]>(`[${more}.textContent, ${more}.getAttribute('aria-expanded')]`), ["+3 more", "false"]);
          await page.click("#session .show-more", "more");
          await page.waitFor(`${chips}.length === 5 && ${more}.getAttribute('aria-expanded') === 'true'`);
          own.addService({ sessionId: "demo-checkout", name: "hugo server", url: "http://localhost:1313" });
          await page.waitFor(`${chips}.length === 6`);
          await page.click("#session .show-more", "Show fewer");
          await page.waitFor(`${chips}.length === 2 && ${more}.textContent === '+4 more'`);
        },
        (own) => {
          for (const [name, port] of [["next dev", 3000], ["python3 -m http.server", 8000], ["@storybook/cli dev", 6007]] as const) own.addService({ sessionId: "demo-checkout", name, url: `http://localhost:${port}` });
        },
      ),
    ));

  it("rises in only the servers an unfold reveals, names what it unfolds, and folds a session's servers again once they have stopped folding", () =>
    withBoards({ "web-shop": SHOP_BOARD }, () =>
      ownDesk(
        async (page, own) => {
          await openCard(page, "Order summary beside the cart");
          const chips = `[...${CARD}.querySelectorAll('.s-live')]`;
          const more = `${CARD}.querySelector('.show-more')`;
          const rising = () => page.eval<string[]>(`${chips}.filter((c) => c.classList.contains('late')).map((c) => c.textContent.trim())`);
          await page.waitFor(more);
          assert.equal(await page.eval<boolean>(`document.getElementById(${more}.getAttribute('aria-controls')) === ${CARD}.querySelector('.s-svcs')`), true, "the button names the list it unfolds");
          await page.click("#session .show-more", "more");
          await page.waitFor(`${chips}.length === 5`);
          assert.deepEqual(await rising(), ["next dev :3000", "python3 -m http.server :8000", "@storybook/cli dev :6007"]);
          // A server listed first pushes storybook, already shown, past the first two.
          writeJson(own.paths.service("svc-0first"), { id: "svc-0first", sessionId: "demo-checkout", name: "hugo server", url: "http://localhost:1313", startedAt: new Date().toISOString() });
          await page.waitFor(`${chips}.length === 6`);
          assert.deepEqual(await page.eval<string[]>(`${chips}.slice(0, 3).map((c) => c.textContent.trim())`), ["hugo server :1313", "vite dev :5173", "storybook :6006"]);
          assert.deepEqual(await rising(), ["next dev :3000", "python3 -m http.server :8000", "@storybook/cli dev :6007"], "storybook keeps still");
          for (const name of ["hugo server", "next dev", "python3 -m http.server"]) own.removeService("demo-checkout", name);
          await page.waitFor(`${chips}.length === 3 && !${more}`);
          own.addService({ sessionId: "demo-checkout", name: "next dev", url: "http://localhost:3000" });
          await page.waitFor(`${more}?.textContent === '+2 more'`);
          assert.deepEqual([await page.eval<number>(`${chips}.length`), await page.eval<string>(`${more}.getAttribute('aria-expanded')`)], [2, "false"], "folded again");
          // A session the desk no longer has takes its servers' fold with it: back, they fold afresh.
          await page.click("#session .show-more", "more");
          await page.waitFor(`${more}?.getAttribute('aria-expanded') === 'true'`);
          const file = own.paths.session("demo-checkout");
          const saved = fs.readFileSync(file, "utf8");
          fs.rmSync(file);
          await page.waitFor(`${CARD} && !${CARD}.querySelector('.s-svcs')`);
          fs.writeFileSync(file, saved, { mode: 0o600 });
          await page.waitFor(`${CARD}?.querySelector('.show-more')?.getAttribute('aria-expanded') === 'false'`);
          assert.equal(await page.eval<number>(`${chips}.length`), 2, "folded afresh");
        },
        (own) => {
          for (const [name, port] of [["next dev", 3000], ["python3 -m http.server", 8000], ["@storybook/cli dev", 6007]] as const) own.addService({ sessionId: "demo-checkout", name, url: `http://localhost:${port}` });
        },
      ),
    ));

  // Opening the card marks the checkout's results seen on the shared desk: no later test counts them.
  it("from another device, names each local server in the window, unlinked, as on the computer", () =>
    withBoards({ "web-shop": SHOP_BOARD }, async () => {
      const away = await elsewhere();
      const page = await browser.newPage(1400, 900);
      try {
        await page.goto(away.url);
        await page.waitFor(DRAWN);
        await openCard(page, "Order summary beside the cart");
        const named = (list: string) => page.eval<[string, string, boolean][]>(`[...${list}.querySelectorAll('.s-live')].map((c) => [c.textContent.trim(), c.querySelector('.faint')?.title, !c.querySelector('a')])`);
        await page.waitFor(`${CARD}?.querySelector('.s-live')`);
        const remote = [["vite dev :5173", "Live at localhost:5173 (on the computer)", true], ["storybook :6006", "Live at localhost:6006 (on the computer)", true]];
        assert.deepEqual(await named(CARD), remote);
        assert.deepEqual(page.errors, []);
      } finally {
        await page.close();
        await away.close();
      }
    }));

  it("on a phone, keeps a long draft where it is written", async () => {
    store.upsertSession({ id: "long-draft", provider: "Test", project: { name: "invoices-api", dir: "/home/demo/Projects/invoices-api" }, title: "a session whose title is far too long for a phone", takesMessagesWhileWorking: true });
    const page = await open(390, 844);
    await page.click(".pv-ses", "far too long");
    await page.click("#session .chat-footer textarea");
    const box = "document.querySelector('#session .chat-footer textarea')";
    const before = await page.eval<number>(`${box}.clientHeight`);
    await page.type(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n"));
    assert.ok((await page.eval<number>(`${box}.clientHeight`)) > before, "the box grows with the draft");
    const top = await page.eval<number>(`${box}.scrollTop`);
    assert.ok(top > 0, "a draft taller than the box is scrolled to where it is written");
    store.upsertAgent("long-draft", "helper", { goal: "Redraw the panel" });
    await page.waitFor(`document.querySelector('#session').textContent.includes('Redraw the panel')`);
    assert.equal(await page.eval<number>(`${box}.scrollTop`), top, "a redraw keeps the draft's scroll");
    assert.equal(await page.eval<boolean>(`document.activeElement === ${box}`), true);
  });

  it("says why the page did not start when one of its files does not load, instead of staying blank", async () => {
    const page = await browser.newPage(390, 844);
    try {
      // The desk started before a file was added: the page asks for a module the desk does not serve.
      await page.send("Network.enable");
      await page.send("Network.setBypassServiceWorker", { bypass: true });
      await page.send("Network.setBlockedURLs", { urls: ["*/follow.js"] });
      await page.goto(base + "/");
      await page.waitFor("document.querySelector('#boot-failed')?.textContent.includes('could not load all its files')");
      assert.ok(await page.eval<boolean>("!!document.querySelector('#boot-failed button')"), "with a way to reload");
      assert.equal(await page.eval<boolean>(`!!(${DRAWN})`), false, "the desk did not start");
      page.errors.length = 0; // the blocked file is this test's doing
      await page.send("Network.setBlockedURLs", { urls: [] });
      await page.goto(base + "/");
      await page.waitFor(DRAWN);
      assert.equal(await page.eval<boolean>("!!document.querySelector('#boot-failed')"), false, "started, the page says nothing of it");
    } finally {
      await page.close();
    }
  });

});
