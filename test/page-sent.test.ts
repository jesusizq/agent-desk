// The page tests of what the developer sent from the desk: its ticks, and copying, changing, deleting or correcting it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Page } from "./browser.ts";
import { PNG } from "./helpers.ts";
import { arrived, open, setupPage, SKIP, STILL, store, toConversation } from "./page-harness.ts";

/** A session at work whose adapter delivers mid-turn, with `texts` sent to it from the desk, still waiting in its inbox: their question ids. */
function atWork(sid: string, title: string, ...texts: string[]): string[] {
  store.upsertSession({ id: sid, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title, takesMessagesWhileWorking: true });
  return texts.map((text) => store.messageFromDesk(sid, text).id);
}
const bubble = (text: string) => `[...document.querySelectorAll('#session .msg.sent')].find((m) => m.textContent.includes(${JSON.stringify(text)}))`;
const menuItems = "[...document.querySelectorAll('#msg-focus .mf-menu button')].map((b) => (b.disabled ? '(' + b.textContent + ')' : b.textContent))";
const editBox = "document.querySelector('#msg-focus .mf-edit textarea')";
const replyBox = "document.querySelector('#session .chat-footer textarea')";

/** The session's panel open, `text`'s bubble drawn and at rest. */
async function openPanel(page: Page, title: string, text: string): Promise<void> {
  await page.click(".pv-ses", title);
  await page.waitFor(arrived("session"));
  await toConversation(page);
  await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes' && ${bubble(text)} && ${STILL}`);
}
/** The bubble's menu, opened as a right-click does. */
async function openMenu(page: Page, text: string): Promise<void> {
  await page.eval(`${bubble(text)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await page.waitFor(`document.querySelector('#msg-focus.open .mf-menu button') && ${STILL}`);
}
/** The next request to the desk whose path ends with `/${what}` answered with `status` and `body` (once `window.release()` runs, with `held`), recording it was asked (`window.asked`). */
const refuseNext = (page: Page, what: "edit" | "delete", status: number, body: object, held = false) =>
  page.eval(`(() => {
    const real = window.fetch;
    window.asked = 0;
    window.fetch = (url, init) => {
      if (!String(url).endsWith('/${what}')) return real(url, init);
      window.fetch = real;
      window.asked++;
      const answer = () => new Response(JSON.stringify(${JSON.stringify(body)}), { status: ${status}, headers: { "Content-Type": "application/json" } });
      return ${held} ? new Promise((r) => (window.release = () => r(answer()))) : Promise.resolve(answer());
    };
  })()`);
const menuOpen = "document.getElementById('msg-focus').open";
/** Sets the edit bar's text as typing it would. */
const setEdit = (page: Page, text: string) => page.eval(`(() => { const b = ${editBox}; b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);

describe("page: what was sent from the desk", SKIP, () => {
  setupPage();

  it("changes a message its session has not taken, refusing it empty, and says it was edited", async () => {
    atWork("sent-edit", "edit what was sent", "use the old lock");
    const page = await open();
    await openPanel(page, "edit what was sent", "use the old lock");
    assert.equal(await page.eval<boolean>(`!!${bubble("use the old lock")}.querySelector('.delivered:not(.taken)')`), true, "one tick: waiting on the desk");
    assert.deepEqual(await page.eval(`[${bubble("use the old lock")}.tabIndex, ${bubble("use the old lock")}.getAttribute('aria-haspopup')]`), [0, "menu"], "the keys reach its menu too");
    await openMenu(page, "use the old lock");
    assert.deepEqual(await page.eval<string[]>(menuItems), ["Copy", "Edit", "Delete"]);
    await page.click("#msg-focus .mf-menu button", "Edit");
    await page.waitFor(`${editBox}?.value === 'use the old lock'`);
    await setEdit(page, "  ");
    assert.equal(await page.eval<string>("document.querySelector('#msg-focus .mf-lifted .md').textContent.trim()"), "", "the lifted message shows the text as typed");
    await page.click("#msg-focus .mf-round");
    assert.equal(await page.eval<string>("document.querySelector('#msg-focus .sheet-error').textContent"), "Empty: use Delete to remove it");
    await setEdit(page, "use the inbox lock");
    await page.click("#msg-focus .mf-round");
    await page.waitFor(`!document.getElementById('msg-focus').open && ${bubble("use the inbox lock")}?.querySelector('.edited') && !${bubble("use the old lock")}`);
    assert.deepEqual(store.takeInbox("sent-edit").map((e) => e.answer), ["use the inbox lock"], "the session gets the new text only");
    await page.waitFor(`${bubble("use the inbox lock")}.querySelector('.delivered.taken')`);
  });

  it("deletes a message its session has not taken, after a confirmation", async () => {
    atWork("sent-delete", "delete what was sent", "drop the cache table");
    const page = await open();
    await openPanel(page, "delete what was sent", "drop the cache table");
    // Copied, the message says so in its own meta line for a moment, then shows its time and ticks again.
    await page.eval("navigator.clipboard.writeText = async (text) => { window.copiedText = text; }");
    await openMenu(page, "drop the cache table");
    await page.click("#msg-focus .mf-menu button", "Copy");
    await page.waitFor(`window.copiedText === 'drop the cache table' && ${bubble("drop the cache table")}.querySelector('.msg-meta.copied .meta-copied')?.textContent === 'Copied'`);
    // Said to a screen reader too, through the page's one live region, in the window on top.
    await page.waitFor("document.querySelector('#session > #said-aloud[aria-live=polite]')?.textContent === 'Copied'");
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "never anywhere else");
    await page.waitFor(`!${bubble("drop the cache table")}.querySelector('.msg-meta.copied')`);
    // Not copied, it says so in the same place.
    await page.eval("navigator.clipboard.writeText = async () => { throw new Error('the clipboard is busy'); }");
    await openMenu(page, "drop the cache table");
    await page.click("#msg-focus .mf-menu button", "Copy");
    await page.waitFor(`${bubble("drop the cache table")}.querySelector('.msg-meta.copied .meta-copied.failed')?.textContent === 'Not copied'`);
    await page.waitFor("document.getElementById('said-aloud').textContent === 'Not copied'");
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "never anywhere else");
    await page.waitFor(`!${bubble("drop the cache table")}.querySelector('.msg-meta.copied')`);
    await openMenu(page, "drop the cache table");
    await page.click("#msg-focus .mf-menu button", "Delete");
    await page.waitFor("document.querySelector('#msg-focus.confirming .mf-sheet')?.textContent.includes('The session will never see it.')");
    await page.click("#msg-focus .mf-del");
    await page.waitFor(`!document.getElementById('msg-focus').open && !${bubble("drop the cache table")}`);
    assert.deepEqual(store.takeInbox("sent-delete"), [], "the session never gets it");
  });

  it("offers a correction once the session took the message, sent exactly as the quote and the box show it", async () => {
    atWork("sent-taken", "correct what was read", "ship it on Friday");
    store.takeInbox("sent-taken");
    const page = await open();
    await openPanel(page, "correct what was read", "ship it on Friday");
    await page.waitFor(`${bubble("ship it on Friday")}.querySelector('.delivered.taken')`);
    await openMenu(page, "ship it on Friday");
    assert.deepEqual(await page.eval<string[]>(menuItems), ["Send correction", "Copy", "(Edit)", "(Delete)"]);
    assert.equal(await page.eval<string>("document.querySelector('#msg-focus .mf-why').textContent"), "The session already read it: it can no longer change");
    await page.click("#msg-focus .mf-menu button", "Send correction");
    await page.waitFor(`!document.getElementById('msg-focus').open && document.querySelector('#session .correction')?.textContent === 'Correction to «ship it on Friday»:' && document.activeElement === ${replyBox}`);
    await page.type("on Monday");
    await page.click("#session .chat-footer .send");
    await page.waitFor(`!document.querySelector('#session .correction') && ${bubble("Correction to «ship it on Friday»: on Monday")}`);
    assert.deepEqual(store.takeInbox("sent-taken").map((e) => e.answer), ["Correction to «ship it on Friday»: on Monday"]);
  });

  it("turns an edit the session beat into a correction in the reply box, saying so there", async () => {
    atWork("sent-race", "edit while it is taken", "deploy at five");
    const page = await open();
    await openPanel(page, "edit while it is taken", "deploy at five");
    await openMenu(page, "deploy at five");
    await page.click("#msg-focus .mf-menu button", "Edit");
    await setEdit(page, "deploy at six");
    // Taken while the edit was on its way, before the page heard of it: the desk refuses it as delivered.
    await refuseNext(page, "edit", 409, { error: "the session already took it", delivered: true });
    await page.click("#msg-focus .mf-round");
    store.takeInbox("sent-race");
    await page.waitFor(`!${menuOpen} && document.querySelector('#session .correction .corr-why') && ${replyBox}.value === 'deploy at six'`);
    assert.equal(await page.eval<number>("window.asked"), 1, "the edit was sent, and refused");
    assert.equal(await page.eval<string>("document.querySelector('#session .correction .corr-text').textContent"), "Correction to «deploy at five»:");
    await page.waitFor(`${bubble("deploy at five")}.querySelector('.delivered.taken')`);
    await page.click("#session .correction .corr-x");
    await page.waitFor(`!document.querySelector('#session .correction') && ${replyBox}.value === 'deploy at six'`);
    assert.equal(await page.eval<number>("document.querySelectorAll('.said-note, .status-line[data-key^=said]').length"), 0, "said in the panel, nowhere else");
  });

  it("turns a delete the session beat back into the menu of a message it read", async () => {
    atWork("sent-delete-race", "delete while it is taken", "truncate the logs");
    const page = await open();
    await openPanel(page, "delete while it is taken", "truncate the logs");
    await openMenu(page, "truncate the logs");
    await page.click("#msg-focus .mf-menu button", "Delete");
    await page.waitFor(`document.querySelector('#msg-focus.confirming .mf-sheet') && ${STILL}`);
    assert.equal(await page.eval<boolean>("document.querySelector('#msg-focus .mf-menu').inert"), true, "the menu under the sheet takes no focus");
    await refuseNext(page, "delete", 409, { error: "the session already took it", delivered: true });
    await page.click("#msg-focus .mf-del");
    store.takeInbox("sent-delete-race");
    await page.waitFor(`!document.querySelector('#msg-focus .mf-sheet') && !document.querySelector('#msg-focus .mf-menu').inert && document.activeElement?.closest('#msg-focus .mf-menu')`);
    assert.equal(await page.eval<number>("window.asked"), 1, "the delete was sent, and refused");
    assert.deepEqual(await page.eval<string[]>(menuItems), ["Send correction", "Copy", "(Edit)", "(Delete)"]);
    assert.equal(await page.eval<boolean>(`!!${bubble("truncate the logs")}`), true, "the message stays");
    await page.press("Escape");
    await page.waitFor(`!${menuOpen} && ${bubble("truncate the logs")}.querySelector('.delivered.taken')`);
  });

  it("follows the message while the menu is open, keeping the focus in it", async () => {
    atWork("sent-follow", "menu that follows", "pin the node version");
    const page = await open();
    await openPanel(page, "menu that follows", "pin the node version");
    await openMenu(page, "pin the node version");
    assert.deepEqual(await page.eval<string[]>(menuItems), ["Copy", "Edit", "Delete"]);
    assert.equal(await page.eval<string>("document.activeElement.textContent"), "Copy");
    store.takeInbox("sent-follow");
    await page.waitFor(`document.querySelector('#msg-focus .mf-why')`);
    assert.deepEqual(await page.eval<string[]>(menuItems), ["Send correction", "Copy", "(Edit)", "(Delete)"]);
    assert.equal(await page.eval<string>("document.activeElement.textContent"), "Send correction", "the focus stays in the menu");
    assert.equal(await page.eval<boolean>("!!document.querySelector('#msg-focus .mf-lifted .delivered.taken')"), true, "the lifted copy shows it read");
    assert.equal(await page.eval<string>(`getComputedStyle(${bubble("pin the node version")}).visibility`), "hidden", "its bubble stays hidden under the blur after the redraw");
    await page.press("Escape");
    await page.waitFor(`!${menuOpen} && getComputedStyle(${bubble("pin the node version")}).visibility === 'visible'`);
  });

  it("says a change held on another device is a moment's wait, and nothing closes the bar while it is on its way", async () => {
    atWork("sent-held", "edit held elsewhere", "bump the cache key");
    const page = await open();
    await openPanel(page, "edit held elsewhere", "bump the cache key");
    await openMenu(page, "bump the cache key");
    await page.click("#msg-focus .mf-menu button", "Edit");
    await setEdit(page, "bump the cache key twice");
    assert.equal(await page.eval<boolean>("document.querySelector('#msg-focus .mf-menu').inert"), true, "the menu under the bar takes no focus");
    await refuseNext(page, "edit", 409, { error: "another device is changing it" }, true);
    await page.click("#msg-focus .mf-round");
    await page.waitFor("window.asked === 1 && document.querySelector('#msg-focus .mf-round').hasAttribute('aria-busy')");
    await page.press("Escape");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.eval<boolean>(menuOpen), true, "Escape waits for the answer");
    await page.eval("window.release()");
    await page.waitFor("document.querySelector('#msg-focus .sheet-error').textContent === 'Being changed on another device, or taken by the session, right now: try again in a moment'");
    assert.equal(await page.eval<string>(editBox + ".value"), "bump the cache key twice", "what was typed stays");
    await page.click("#msg-focus .mf-round");
    await page.waitFor(`!${menuOpen} && ${bubble("bump the cache key twice")}?.querySelector('.edited')`);
    assert.deepEqual(store.takeInbox("sent-held").map((e) => e.answer), ["bump the cache key twice"]);
  });

  it("keeps the arrival bubble that lived in the menu's window when the menu closes", async () => {
    atWork("sent-arrival", "menu over an arrival", "rename the column");
    store.upsertSession({ id: "sent-asker", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "asks meanwhile", state: "waiting" });
    const stop = store.listen("sent-asker");
    try {
      const page = await open();
      await openPanel(page, "menu over an arrival", "rename the column");
      const arrival = "document.getElementById('arrival')";
      store.ask({ sessionId: "sent-asker", kind: "question", text: "Which column name ships?", options: ["user_name", "username"] });
      await page.waitFor(`${arrival}?.matches(':popover-open') && ${arrival}.parentElement.id === 'session'`);
      await openMenu(page, "rename the column");
      await page.waitFor(`${arrival}?.parentElement.id === 'msg-focus'`);
      await page.press("Escape");
      await page.waitFor(`!${menuOpen} && ${arrival}?.parentElement.id === 'session' && ${arrival}.matches(':popover-open')`);
      await openMenu(page, "rename the column");
      await page.click("#msg-focus .mf-menu button", "Copy");
      await page.waitFor(`!${menuOpen} && ${arrival}?.parentElement.id === 'session'`);
    } finally {
      stop();
      for (const q of store.openQuestions("sent-asker")) store.dismiss(q.id);
      store.updateSession("sent-asker", (s) => ({ ...s, state: "ended" }));
    }
  });

  it("offers no correction while a question takes the message box's place, never putting one on the question's box", async () => {
    atWork("sent-asking", "correct while it asks", "use port 8080");
    store.takeInbox("sent-asking");
    store.ask({ sessionId: "sent-asking", kind: "permission", text: "Run the migration?", options: ["Allow", "Deny"] });
    try {
      const page = await open();
      await openPanel(page, "correct while it asks", "use port 8080");
      await page.waitFor("document.querySelector('#session .panel-question textarea')");
      await openMenu(page, "use port 8080");
      assert.deepEqual(await page.eval<string[]>(menuItems), ["(Send correction)", "Copy", "(Edit)", "(Delete)"]);
      assert.equal(await page.eval<string>("document.getElementById('mf-why-c').textContent"), "From its conversation, once no question waits");
      await page.press("Escape");
      await page.waitFor(`!${menuOpen}`);
      assert.equal(await page.eval<boolean>("!!document.querySelector('.correction')"), false);
    } finally {
      for (const q of store.openQuestions("sent-asking")) store.dismiss(q.id);
    }
  });

  it("sends a correction with an image and no text, its words included", async () => {
    atWork("sent-picture", "correct with a picture", "the logo goes left");
    store.takeInbox("sent-picture");
    const page = await open();
    await openPanel(page, "correct with a picture", "the logo goes left");
    await page.waitFor(`${bubble("the logo goes left")}.querySelector('.delivered.taken')`);
    await openMenu(page, "the logo goes left");
    await page.click("#msg-focus .mf-menu button", "Send correction");
    await page.waitFor(`document.querySelector('#session .correction') && document.activeElement === ${replyBox}`);
    await page.eval(`(() => {
      const png = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([png], "shot.png", { type: "image/png" }));
      ${replyBox}.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitFor("document.querySelector('#session .attached img')?.complete");
    await page.click("#session .chat-footer .send");
    await page.waitFor(`!document.querySelector('#session .correction') && ${bubble("Correction to «the logo goes left»:")}?.querySelector('.msg-imgs img')`);
    const [entry] = store.takeInbox("sent-picture");
    assert.equal(entry?.answer, "Correction to «the logo goes left»:");
    assert.equal(entry?.images?.length, 1);
  });

  it("draws an edit made on another device, and edits from that text", async () => {
    const [questionId = ""] = atWork("sent-elsewhere", "edited elsewhere", "cache for an hour");
    const page = await open();
    await openPanel(page, "edited elsewhere", "cache for an hour");
    store.editUndelivered(questionId, "cache for a day");
    await page.waitFor(`${bubble("cache for a day")}?.querySelector('.edited') && !${bubble("cache for an hour")}`);
    await openMenu(page, "cache for a day");
    await page.click("#msg-focus .mf-menu button", "Edit");
    await page.waitFor(`${editBox}?.value === 'cache for a day'`);
    await page.press("Escape");
    await page.waitFor(`!${menuOpen}`);
  });
});
