// The page in a real headless Chrome: Enter sends in a reply box with a mouse and keyboard, and is a new line under a finger.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { arrived, open, setupPage, SKIP, STILL, store, toConversation } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const BOX = "document.querySelector('#session .chat-footer textarea')";

describe("page: Enter in a reply box", SKIP, () => {
  setupPage();

  /** The session's chat open with `typed` in its box, on a desktop window or a phone held by a finger. */
  async function chat(id: string, phone: boolean, typed: string): Promise<Page> {
    store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: `enter on a ${id}`, takesMessagesWhileWorking: true });
    const page = await open(phone ? 390 : 1400, phone ? 844 : 900);
    if (phone) {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
    }
    if (phone) await page.click(".tabbar button", "Sessions");
    await page.click(".scard", `enter on a ${id}`);
    await page.click("#session .chat-footer textarea");
    if (typed) await page.type(typed);
    return page;
  }
  /** Enter as a keyboard types it: the key's text is the new line a box takes. */
  const enter = async (page: Page, modifiers = 0, autoRepeat = false) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", modifiers, autoRepeat });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers });
  };
  const settle = (page: Page) => page.eval("new Promise((r) => setTimeout(r, 300))");

  it("sends the message once on a desktop", async () => {
    const page = await chat("desktop", false, "send me");
    await enter(page);
    await page.waitFor(`${BOX}.value === '' && [...document.querySelectorAll('#session .msg.from-developer')].some((m) => m.textContent.includes('send me'))`);
    assert.deepEqual(store.takeInbox("desktop").map((e) => e.answer), ["send me"]);
  });

  it("does nothing on an empty box on a desktop", async () => {
    const page = await chat("empty", false, "");
    await enter(page);
    await settle(page);
    assert.deepEqual(store.takeInbox("empty"), []);
  });

  it("takes a new line with Shift+Enter on a desktop, sending nothing", async () => {
    const page = await chat("shifted", false, "first");
    await enter(page, 8);
    await page.type("second");
    assert.equal(await page.eval<string>(`${BOX}.value`), "first\nsecond");
    assert.deepEqual(store.takeInbox("shifted"), []);
  });

  it("does not send while a composition is in progress on a desktop", async () => {
    const page = await chat("composing", false, "にほん");
    // The Enter that accepts a candidate: flagged as composing (Chrome), or as keyCode 229 (Safari).
    await page.eval(`for (const init of [{ isComposing: true }, { keyCode: 229 }]) ${BOX}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }))`);
    await settle(page);
    assert.equal(await page.eval<string>(`${BOX}.value`), "にほん");
    assert.deepEqual(store.takeInbox("composing"), []);
  });

  it("takes a new line with Enter on a phone, sending nothing", async () => {
    const page = await chat("phone", true, "first");
    await enter(page);
    await page.type("second");
    assert.equal(await page.eval<string>(`${BOX}.value`), "first\nsecond");
    assert.deepEqual(store.takeInbox("phone"), []);
  });

  it("does nothing for the auto-repeats of a held Enter on a desktop: one send, no stray new line", async () => {
    const page = await chat("held", false, "once");
    await enter(page);
    await enter(page, 0, true);
    await enter(page, 0, true);
    await settle(page);
    assert.equal(await page.eval<string>(`${BOX}.value`), "", "the box the first press emptied stays empty");
    assert.deepEqual(store.takeInbox("held").map((e) => e.answer), ["once"]);
  });

  it("takes no new line from a held Enter on a desktop, and sends nothing", async () => {
    const page = await chat("held-alone", false, "once");
    await enter(page, 0, true);
    await settle(page);
    assert.equal(await page.eval<string>(`${BOX}.value`), "once");
    assert.deepEqual(store.takeInbox("held-alone"), []);
  });

  it("does nothing for the auto-repeats of a held Ctrl+Enter on a desktop", async () => {
    const page = await chat("held-ctrl", false, "once");
    await enter(page, 2, true);
    await settle(page);
    assert.equal(await page.eval<string>(`${BOX}.value`), "once");
    assert.deepEqual(store.takeInbox("held-ctrl"), [], "only the first press sends");
  });

  it("sends a picked option once when Enter is held on a desktop", async () => {
    store.upsertSession({ id: "held-pick", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "permit held-pick", state: "waiting" });
    const q = store.ask({ sessionId: "held-pick", kind: "question", text: "Which one held-pick?", options: ["1", "2"] });
    store.listen("held-pick", process.pid, { questions: [q.id] });
    const page = await open();
    await page.click(".qrow", "Which one held-pick?");
    await page.waitFor("document.querySelectorAll('.next').length === 1 && document.querySelector('.next').textContent.includes('held-pick') && !document.querySelector('.next').getAnimations({ subtree: true }).length");
    await page.click(".next textarea");
    await page.type("1");
    assert.equal(await page.eval<string>("document.querySelector('.next textarea').value"), "1", "the digit picked the option");
    await enter(page, 0, true);
    await enter(page, 0, true);
    await settle(page);
    assert.deepEqual(store.takeInbox("held-pick"), [], "a held key alone sends nothing");
    await enter(page);
    await enter(page, 0, true);
    await page.waitFor("document.querySelector('.next.resolved') || !document.querySelector('.next')?.textContent.includes('held-pick')");
    await settle(page);
    assert.deepEqual(store.takeInbox("held-pick").map((e) => e.answer), ["1"]);
  });

  it("writes a line for a held Shift+Enter on a desktop, sending nothing", async () => {
    const page = await chat("held-shift", false, "first");
    await enter(page, 8, true);
    await page.type("second");
    assert.equal(await page.eval<string>(`${BOX}.value`), "first\nsecond");
    assert.deepEqual(store.takeInbox("held-shift"), []);
  });

  it("writes a line for a held Enter on a phone, sending nothing", async () => {
    const page = await chat("held-phone", true, "first");
    await enter(page, 0, true);
    await page.type("second");
    assert.equal(await page.eval<string>(`${BOX}.value`), "first\nsecond");
    assert.deepEqual(store.takeInbox("held-phone"), []);
  });

  it("sends nothing for a held Enter on a phone with a picked option", async () => {
    store.upsertSession({ id: "held-pick-phone", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "permit held-pick-phone", state: "waiting" });
    const q = store.ask({ sessionId: "held-pick-phone", kind: "question", text: "Which one held-pick-phone?", options: ["1", "2"] });
    store.listen("held-pick-phone", process.pid, { questions: [q.id] });
    const page = await open(390, 844);
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
    await page.click(".qrow", "Which one held-pick-phone?");
    await page.waitFor("document.querySelectorAll('.next').length === 1 && document.querySelector('.next').textContent.includes('held-pick-phone') && !document.querySelector('.next').getAnimations({ subtree: true }).length");
    await page.click(".next textarea");
    await page.type("1");
    assert.equal(await page.eval<string>("document.querySelector('.next textarea').value"), "1", "the digit picked the option");
    await enter(page, 0, true);
    await enter(page, 0, true);
    await settle(page);
    assert.deepEqual(store.takeInbox("held-pick-phone"), [], "a held Enter under a finger sends nothing");
  });

  it("sends with Ctrl+Enter on a phone", async () => {
    const page = await chat("phone-ctrl", true, "from a keyboard");
    await enter(page, 2);
    await page.waitFor(`${BOX}.value === ''`);
    assert.deepEqual(store.takeInbox("phone-ctrl").map((e) => e.answer), ["from a keyboard"]);
  });

  describe("a permission prompt's reason box", () => {
    /** A permission prompt of a waiting session whose hook waits for it, open on the desk, its box focused with `typed`. */
    async function prompt(id: string, typed: string): Promise<Page> {
      store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: `permit ${id}`, state: "waiting" });
      const q = store.ask({ sessionId: id, kind: "permission", text: `Bash: rm -rf ${id}`, options: ["Allow", "Deny"] });
      store.listen(id, process.pid, { questions: [q.id] });
      const page = await open();
      await page.click(".qrow", `rm -rf ${id}`);
      await page.waitFor(`document.querySelectorAll('.next').length === 1 && document.querySelector('.next').textContent.includes(${JSON.stringify(id)}) && !document.querySelector('.next').getAnimations({ subtree: true }).length`);
      await page.click(".next textarea");
      if (typed) await page.type(typed);
      return page;
    }

    it("does nothing on Enter with an empty reason", async () => {
      const page = await prompt("perm-empty", "");
      await enter(page);
      await settle(page);
      assert.deepEqual(store.takeInbox("perm-empty"), []);
      assert.equal(await page.eval<boolean>("!document.querySelector('.next.resolved')"), true);
    });

    it("denies with the reason written on Enter", async () => {
      const page = await prompt("perm-reason", "too risky");
      await enter(page);
      await page.waitFor("document.querySelector('.next.resolved')");
      assert.deepEqual(store.takeInbox("perm-reason").map((e) => e.answer), ["too risky"]);
    });
  });
});

describe("page: Enter in the edit box of a sent message", SKIP, () => {
  setupPage();

  /** A message waiting in its session's inbox, its edit bar open with the text selected for typing over. */
  async function edit(id: string, phone: boolean): Promise<Page> {
    store.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: `edit on ${id}`, takesMessagesWhileWorking: true });
    store.messageFromDesk(id, "old text");
    const page = await open(phone ? 390 : 1400, phone ? 844 : 900);
    if (phone) {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
      await page.click(".tabbar button", "Sessions");
    }
    const bubble = "[...document.querySelectorAll('#session .msg.sent')].find((m) => m.textContent.includes('old text'))";
    await page.click(".scard", `edit on ${id}`);
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes' && ${bubble} && ${STILL}`);
    await page.eval(`${bubble}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
    await page.waitFor(`document.querySelector('#msg-focus.open .mf-menu button') && ${STILL}`);
    await page.click("#msg-focus .mf-menu button", "Edit");
    await page.waitFor(`${EDIT}?.value === 'old text'`);
    await page.eval(`${EDIT}.focus(); ${EDIT}.value = ''`);
    return page;
  }
  const EDIT = "document.querySelector('#msg-focus .mf-edit textarea')";
  const enter = async (page: Page, modifiers = 0) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", modifiers });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers });
  };

  it("saves with Enter on a desktop", async () => {
    const page = await edit("edit-desktop", false);
    await page.type("new text");
    await enter(page);
    await page.waitFor("!document.getElementById('msg-focus').open");
    assert.deepEqual(store.takeInbox("edit-desktop").map((e) => e.answer), ["new text"]);
  });

  it("takes a new line with Shift+Enter on a desktop, saving nothing", async () => {
    const page = await edit("edit-shift", false);
    await page.type("first");
    await enter(page, 8);
    await page.type("second");
    assert.equal(await page.eval<string>(`${EDIT}.value`), "first\nsecond");
    assert.equal(await page.eval<boolean>("document.getElementById('msg-focus').open"), true);
  });

  it("takes a new line with Enter on a phone, saving nothing", async () => {
    const page = await edit("edit-phone", true);
    await page.type("first");
    await enter(page);
    await page.type("second");
    assert.equal(await page.eval<string>(`${EDIT}.value`), "first\nsecond");
    assert.equal(await page.eval<boolean>("document.getElementById('msg-focus').open"), true);
  });
});
