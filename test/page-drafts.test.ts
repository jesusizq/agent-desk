// The page in a real headless Chrome: whatever the developer is writing anywhere on it outlives what closes or
// replaces its box, shown in its box or, with none to show it, once in the bell's unsent text; only their own action
// sends, moves or drops it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { Store } from "../src/store/store.ts";
import { SHOP_BOARD } from "./board-fixtures.ts";
import type { Page } from "./browser.ts";
import { arrived, browser, DRAWN, fetchNow, KEPT_DRAFTS, NO_DRAFT_KEPT, ownDesk, pickQuestion, setupPage, SKIP, STILL, toConversation, until, withBoards } from "./page-harness.ts";
import { filesUnder } from "./sources.ts";

const SID = "drafting";
const ASKER = "drafting-asks";
const ASKED = "Which branch takes the fix?";
const TYPED = "half a thought";
const REPLIES = ["sigue", "haz commit y push"];
const foot = "#session .chat-footer textarea";

const session = (own: Store, id: string, title: string) => own.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title, takesMessagesWhileWorking: true });
function prepare(own: Store): void {
  session(own, SID, "drafting here");
  own.messageFromDesk(SID, "use the old lock");
  session(own, ASKER, "drafting an answer");
  own.ask({ sessionId: ASKER, kind: "question", text: ASKED, options: ["main", "dev"], several: true });
  own.publishReview({ sessionId: SID, title: "Drafted variants", html: "<!doctype html><title>variants</title><p>One</p>" });
  own.saveReplies(REPLIES, 0);
}

async function openSession(page: Page, sid: string): Promise<void> {
  await page.eval(`(location.hash = "", location.hash = "#s=${sid}")`);
  await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.session === '${sid}' && document.querySelector('#session .session-body').dataset.fetched === 'yes'`);
  await toConversation(page);
}
const lifted = "[...document.querySelectorAll('#session .msg.sent')].find((m) => m.textContent.includes('use the old lock'))";

const board = () => path.join(process.env.AGENT_DESK_BOARDS ?? "", "web-shop/board.md");
const asked = (own: Store) => own.listQuestions().find((q) => q.text === ASKED)?.id ?? "";
const review = (own: Store) => own.listReviews().find((r) => r.title === "Drafted variants")?.id ?? "";
/** The message a change is begun on, as the desk has it to change or delete. */
const sentFirst = (own: Store) => own.undelivered(own.listQuestions()).find((u) => u.sessionId === SID)?.questionId ?? "";
/** What closes a question's box elsewhere, and what the desk answers while it only does not list it, held. */
const QUESTION = { close: (own: Store) => void own.dismiss(asked(own)), missing: `s.questions = s.questions.filter((q) => q.text !== ${JSON.stringify(ASKED)})`, about: /Which branch takes the fix/ };

/**
 * Every place of the page the developer writes in: the field in the code it is (`source`, below), how it is opened,
 * what it opens on, and the click that cancels it, where one does; what closes its thing elsewhere, so its box can show
 * no more, what the desk's state `s` lacks while it only cannot say (see `hiding`), and what the unsent text says it is for.
 */
const PLACES: ({
  name: string;
  source: string;
  open: (page: Page) => Promise<unknown>;
  field: string;
  opensOn?: string;
  cancel?: string;
} & ({ close: (own: Store) => void; missing: string; about: RegExp } | { stays: string }))[] = [
  { name: "the box to write to a session", source: "answer.js textarea", open: (page) => openSession(page, SID), field: foot, close: (own) => (own.upsertSession({ id: SID, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, state: "ended" }), void own.forgetSession(SID)), missing: `s.sessions = s.sessions.filter((x) => x.id !== "${SID}"); s.problems = ["unreadable"]`, about: /drafting here/ },
  { name: "a question's box in the window", source: "answer.js textarea", open: (page) => openSession(page, ASKER), field: foot, ...QUESTION },
  { name: "a question's box on the board", source: "answer.js textarea", open: (page) => pickQuestion(page, "drafting an answer", ASKED), field: "#view .next .answer textarea", ...QUESTION },
  {
    name: "a sent message being changed",
    source: "sent.js textarea",
    open: async (page) => {
      await openSession(page, SID);
      await page.waitFor(`${lifted} && ${STILL}`);
      await page.eval(`${lifted}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
      await page.waitFor(`document.querySelector('#msg-focus.open .mf-menu button') && ${STILL}`);
      await page.click("#msg-focus .mf-menu button", "Edit");
    },
    field: "#msg-focus .mf-edit textarea",
    opensOn: "use the old lock",
    cancel: "#msg-focus .mf-edit .mf-plain",
    close: (own) => void own.deleteUndelivered(sentFirst(own)),
    missing: `s.undelivered = []; s.problems = ["unreadable"]`,
    about: /Change to your message/,
  },
  {
    name: "what a card moved to Waiting waits for",
    source: "move-waits.js input",
    open: (page) => page.eval(`import("/move-waits.js").then((m) => m.moveCard({ project: "web-shop", card: { title: "Stripe webhooks" }, from: "Doing", to: "Waiting" }))`),
    field: "#board-waits input",
    cancel: "#board-waits button.secondary",
    close: () => fs.writeFileSync(board(), fs.readFileSync(board(), "utf8").replace("Stripe webhooks", "Stripe hooks")),
    missing: `s.boards = []; s.problems = ["unreadable"]`,
    about: /Stripe webhooks/,
  },
  {
    name: "the note sent with a review",
    source: "review.js textarea",
    open: async (page) => {
      await page.eval(`document.querySelector('.rv-sline[title="Drafted variants"]').click()`);
      await page.waitFor(`${arrived("review")} && document.querySelector('#review iframe')`);
      await page.inFrame("/review/", "true");
      await page.click("#review .rv-send");
    },
    field: "#review-send .rv-note textarea",
    close: (own) => void own.closeReview(review(own)),
    missing: `s.reviews = []; s.problems = ["unreadable"]`,
    about: /Drafted variants/,
  },
  {
    name: "the saved replies' editor",
    source: "replies.js textarea",
    open: async (page) => {
      await openSession(page, SID);
      await page.click("#session .chat-footer .reply-edit");
    },
    field: "#replies-edit textarea",
    opensOn: REPLIES.join("\n"),
    cancel: "#replies-edit button.secondary",
    close: (own) => void own.saveReplies(["from the phone"], 1),
    missing: "",
    about: /Saved replies/,
  },
  {
    name: "a new session's first message",
    source: "start.js textarea",
    open: async (page) => {
      await page.eval("document.getElementById('new-session').click()");
      await page.waitFor(arrived("start-session"));
    },
    field: "#start-session .st-msg textarea",
    stays: "its box shows again whenever the New session window opens, so its text never waits as unsent",
  },
];
/** The places whose box can go, so what was typed in it waits as unsent text. */
const GOING = PLACES.flatMap((p) => ("close" in p ? [p] : []));
/** The fields whose text is no draft of the page's, and why. */
const NO_DRAFT: Record<string, string> = {
  "card-edits.js textarea": "a card's title, what it waits for or a subtask, changed where it is in the card's window: one line typed in a moment over what the card already holds; Escape or a click outside leaves it as it was, as the developer asked, and so does the window closing",
  "adds.js input": "a card's title in quick add, one line typed in a moment: Escape or a press outside closes the line and drops it, as the developer asked, and so does its project leaving those a card can be added to (the filter changed, its board no longer readable)",
  "find.js input": "words to find in the conversation, worth nothing once the bar closes",
  "board-file.js textarea": "the whole board.md in «Edit file», saved only over the text the editor read: kept past the window, it would be a text of a file that may have changed since; only Cancel drops what was typed, Escape does not",
  "archive.js input": "words to find among the archived cards' titles, worth nothing once the archive's window closes",
  "start.js input": "words to find among the places a session can start in, worth nothing once the list closes",
  "unlock.js input": "the PIN, which is never stored",
  "review-shim.js textarea": "a note on an option inside a review's page, saved on the desk with its marks as it is typed (review.js)",
};

/** The unsent text the bell's menu lists: what each was for, and its text. */
const unsent = (page: Page) => page.eval<{ about: string; text: string }[]>("[...document.querySelectorAll('#unsent .unsent-text')].map((x) => ({ about: x.querySelector('.unsent-for').textContent, text: x.querySelector('.unsent-what')?.textContent ?? '' }))");
/** The visible fields of the page that hold `text`. */
const boxesWith = (text: string) => `[...document.querySelectorAll('textarea, input')].filter((b) => b.checkVisibility() && !b.closest('[inert]') && b.value === ${JSON.stringify(text)})`;
/** The page learns now what the desk has: its state, and the saved replies it asks for as the window comes to the front. */
const learn = async (page: Page) => {
  await page.eval("dispatchEvent(new Event('focus'))");
  await fetchNow(page);
};
/** While the tab's `missing` is set, every state the page is given, its first after a reload too, lacks what `missing` takes out of it; the saved replies do not answer. */
const hiding = (page: Page, missing: string) =>
  page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const real = window.fetch;
      window.fetch = (url, init) => {
        if (sessionStorage.getItem("missing") === null) return real(url, init);
        if (String(url) === "/api/replies") return new Promise(() => {});
        if (String(url) !== "/api/state") return real(url, init);
        return real(url).then(async (r) => {
          const s = await r.json();
          ${missing};
          return new Response(JSON.stringify(s), { headers: { "Content-Type": "application/json" } });
        });
      };
    })()`,
  });
/** Fills what the device keeps for the page to its last character, and takes it out. */
const FILL = `(() => { for (let size = 4_000_000, n = 0; size >= 1; ) try { localStorage.setItem("full" + n, "x".repeat(size)); n++; } catch { size = Math.floor(size / 2); } })()`;
const EMPTY = "Object.keys(localStorage).filter((k) => k.startsWith('full')).forEach((k) => localStorage.removeItem(k))";
const reload = async (page: Page) => {
  await page.reloadedBy(() => page.eval("(location.hash = '', location.reload())"));
  await page.waitFor(DRAWN);
};
/** Writes `text` in the window's box and leaves it, which keeps it on the device at once (typing alone keeps it within a second). */
const write = (page: Page, text: string) => page.eval(`(() => { const b = document.querySelector('${foot}'); b.focus(); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event("input", { bubbles: true })); b.blur(); })()`);

/** Each field that takes typing in the page's code, as «file tag», a file's second one of a tag «file tag 2»: boxes to tick and the files' picker take none. */
function typingFields(): string[] {
  const web = path.join(import.meta.dirname, "../src/web");
  const field = /(?:\b(?:h|el|createElement)\([^"'`;]*["'`]|<)(textarea|input)\b(?!["'`]?,?\s*\{\s*type: "(?:checkbox|radio|file)")|\b(contenteditable)\b(?!\])|\b(contentEditable)\b/g;
  return filesUnder(web, /\.(?:js|html)$/).flatMap((file) => {
    const seen: Record<string, number> = {};
    const code = fs.readFileSync(path.join(web, file), "utf8").replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
    return [...code.matchAll(field)].map((m) => {
      const tag = m[1] ?? "contenteditable";
      const n = (seen[tag] = (seen[tag] ?? 0) + 1);
      return `${file} ${tag}${n > 1 ? ` ${n}` : ""}`;
    });
  });
}

describe("page: what is being written", SKIP, () => {
  setupPage();

  it("has every field of the page that takes typing in the table below, or among those that keep none, with the reason", () => {
    assert.deepEqual(typingFields().sort(), [...new Set(PLACES.map((p) => p.source)), ...Object.keys(NO_DRAFT)].sort(), "a new field is bound to a draft (bindDraft, drafts.js) and goes in PLACES, or in NO_DRAFT");
  });

  for (const place of PLACES)
    it(`keeps ${place.name} through another session opened, the board and a reload, sending nothing${place.cancel ? "; Cancel drops it" : ""}`, () =>
      withBoards({ "web-shop": SHOP_BOARD }, () =>
        ownDesk(async (page, own) => {
          const field = `document.querySelector(${JSON.stringify(place.field)})`;
          const ready = `${field}?.checkVisibility() && !${field}.readOnly`;
          /** What a message, a save or a move would change. */
          const desk = () => JSON.stringify([own.savedReplies([]), own.listQuestions(), own.listReviews().map((r) => r.sends), fs.readFileSync(path.join(process.env.AGENT_DESK_BOARDS ?? "", "web-shop/board.md"), "utf8")]);
          const before = desk();
          const nothingSent = () => assert.equal(desk(), before, "nothing sent, saved or moved");
          await place.open(page);
          await page.waitFor(ready);
          assert.equal(await page.eval<string>(`${field}.value`), place.opensOn ?? "");
          await page.eval(`(${field}.focus(), ${field}.select())`);
          await page.type(TYPED);
          const ways: [string, () => Promise<unknown>][] = [
            ["another session opened by its link", () => openSession(page, "demo-pagos")],
            ["the board, as a notification tapped shows it", () => page.eval(`import("/layout.js").then((m) => m.showWhatWaits())`)],
            ["Escape", () => page.press("Escape")],
            ["a reload", () => page.reloadedBy(() => page.eval("(location.hash = '', location.reload())"))],
          ];
          for (const [way, go] of ways) {
            await go();
            await page.waitFor(`${DRAWN} && !document.querySelector('.mv-lifted')`);
            nothingSent();
            // Back on the board, as the developer closes what is left over it.
            await page.eval(`import("/dom.js").then((m) => m.closeWindows())`);
            await page.waitFor("!history.state?.review"); // a review closed goes back in the tab's history, a moment later
            await place.open(page);
            await page.waitFor(ready);
            assert.equal(await page.eval<string>(`${field}.value`), TYPED, `after ${way}`);
          }
          nothingSent();
          if (!place.cancel) return;
          await page.click(place.cancel);
          await page.waitFor(`!${field}?.checkVisibility()`);
          await place.open(page);
          await page.waitFor(ready);
          assert.equal(await page.eval<string>(`${field}.value`), place.opensOn ?? "", "cancelled, it is gone");
          nothingSent();
        }, prepare)));

  for (const place of GOING)
    for (const shut of [false, true])
      it(`lists ${place.name} as unsent text, once, when its box goes${shut ? " while it is shut" : " as it is typed in, just scrolled"}, past a reload, sending nothing`, () =>
        withBoards({ "web-shop": SHOP_BOARD }, () =>
          ownDesk(async (page, own) => {
            const field = `document.querySelector(${JSON.stringify(place.field)})`;
            const ready = `${field}?.checkVisibility() && !${field}.readOnly`;
            await place.open(page);
            await page.waitFor(ready);
            await page.eval(`(${field}.focus(), ${field}.select())`);
            await page.type(TYPED);
            if (shut) {
              await page.eval(`import("/dom.js").then((m) => m.closeWindows())`);
              await page.waitFor("!history.state?.review");
            }
            place.close(own);
            const inbox = JSON.stringify(own.undelivered(own.listQuestions()));
            await page.eval(`import("/state.js").then((m) => (m.ui.panelTouchedAt = Date.now()))`);
            await learn(page);
            // The developer goes on typing, whatever became of the box.
            const typing = !shut && (await page.eval<boolean>(`document.activeElement === ${field} && ${field}.dataset.draft !== undefined`));
            if (typing) await page.type(" and more");
            await page.eval("new Promise((r) => setTimeout(r, 1500))"); // the redraw a scroll put off
            await page.eval(`import("/dom.js").then((m) => m.closeWindows())`);
            await learn(page);
            await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length > 0");
            const [only, ...more] = await unsent(page);
            assert.deepEqual(more, [], "once");
            assert.match(only?.text ?? "", typing ? /^half a thought( and more)?$/ : /^half a thought$/);
            assert.match(only?.about ?? "", place.about);
            await page.waitFor(`${boxesWith(only?.text ?? "")}.length === 0`); // in no box
            await reload(page);
            await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length > 0");
            assert.deepEqual(await unsent(page), [only]);
            assert.equal(JSON.stringify(own.undelivered(own.listQuestions())), inbox, "nothing sent");
          }, prepare)));

  for (const place of GOING)
    it(`keeps ${place.name} while the desk only does not say its thing is there, from the first state on, and shows it again in its box`, () =>
      withBoards({ "web-shop": SHOP_BOARD }, () =>
        ownDesk(async (page) => {
          const field = `document.querySelector(${JSON.stringify(place.field)})`;
          const ready = `${field}?.checkVisibility() && !${field}.readOnly`;
          await hiding(page, place.missing);
          await reload(page);
          await place.open(page);
          await page.waitFor(ready);
          await page.eval(`(${field}.focus(), ${field}.select())`);
          await page.type(TYPED);
          await page.eval("sessionStorage.setItem('missing', 'yes')");
          await learn(page);
          await reload(page);
          assert.deepEqual((await unsent(page)).map((u) => u.text), [TYPED], "to be found meanwhile");
          assert.equal(await page.eval<boolean>("document.body.textContent.includes('no box any more')"), false, "told of no loss");
          await page.eval("sessionStorage.removeItem('missing')");
          await learn(page);
          await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length === 0");
          await place.open(page);
          await page.waitFor(`${ready} && ${field}.value === ${JSON.stringify(TYPED)}`);
        }, prepare)));

  it("tells once that a box is gone, though the question closed within a second of the last key, with no focusout on its removal", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      await openSession(page, SID);
      const q = own.ask({ sessionId: SID, kind: "question", text: "Which branch, in a second?", options: ["main", "dev"], several: true });
      await page.waitFor(`${box}?.dataset.key === 'answer-${q.id}'`);
      await page.eval(`(addEventListener("focusout", (e) => e.stopImmediatePropagation(), true), ${box}.focus())`); // browsers that fire none as a focused box is removed
      await page.type(TYPED);
      own.dismiss(q.id);
      await page.waitFor(`${box}?.dataset.key === 'message-${SID}'`);
      await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length > 0");
      await page.eval(`(${box}.blur(), 0)`);
      assert.ok(Object.values(await page.eval<Record<string, { told?: number }>>(KEPT_DRAFTS)).some((d) => d.told), "the notice is on the device");
      await reload(page);
      await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length > 0");
      assert.equal(await page.eval<boolean>("document.body.textContent.includes('under Unsent text')"), false, "not told again");
    }, prepare));

  it("leaves in place what is written for a question that closed, saying so once, but neither options only picked nor what was the answer", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const ask = (text: string) => own.ask({ sessionId: SID, kind: "question", text, options: ["main", "dev"], several: true });
      await openSession(page, SID);
      await write(page, "for the session");
      const cases = [
        { typed: "main, dev", close: (id: string) => void own.dismiss(id), left: false },
        { typed: "the new one", close: () => void own.closeOpen(SID, { answer: "the new one, rebased" }), left: false },
        { typed: TYPED, close: (id: string) => void own.dismiss(id), left: true },
      ];
      for (const { typed, close, left } of cases) {
        const q = ask(`Which branch for "${typed}"?`);
        await page.waitFor(`${box}?.dataset.key === 'answer-${q.id}'`);
        await page.eval(`${box}.focus()`);
        await page.type(typed);
        close(q.id);
        await page.waitFor(`${box}?.dataset.key === 'message-${SID}'`);
        assert.equal(await page.eval<string>(`${box}.value`), "for the session", "its session's box holds its own");
        assert.deepEqual((await unsent(page)).map((u) => u.text), left ? [typed] : []);
        assert.equal(await page.eval<boolean>("!!document.querySelector('#session .status-line')?.textContent.includes('under Unsent text')"), left);
      }
      assert.equal(await page.eval<boolean>("/times/.test(document.querySelector('#session .status-line').textContent)"), false, "once");
      assert.deepEqual(own.takeInbox(SID).map((e) => e.answer), ["use the old lock"], "nothing sent");
      // Answered with a saved reply, which goes alone, or with an option: what was written beside it is still the developer's.
      for (const [what, click, sent] of [["and then rest", "#session .replies button.reply", REPLIES[0]], ["or later", "#session .opts button", "main"]] as const) {
        const q = own.ask({ sessionId: SID, kind: "question", text: `Shall I go on, ${what}?`, options: ["main", "dev"] });
        await page.waitFor(`${box}?.dataset.key === 'answer-${q.id}'`);
        await page.eval(`${box}.focus()`);
        await page.type(what);
        await page.eval(`document.querySelector('${click}').click()`);
        await page.waitFor(`${box}?.dataset.key === 'message-${SID}'`);
        await page.waitFor(`document.querySelector('#unsent .unsent-what').textContent === ${JSON.stringify(what)}`);
        assert.deepEqual(own.takeInbox(SID).map((e) => e.answer), [sent], "alone");
      }
      // Ticked where several go, an option joins what is written, never in its place.
      const q = ask("Which branches, then?");
      await page.waitFor(`${box}?.dataset.key === 'answer-${q.id}'`);
      await page.eval(`${box}.focus()`);
      await page.type("the old one");
      await page.eval("document.querySelector('#session .opts button').click()");
      const option = async (i: number) => {
        await page.eval(`document.querySelectorAll('#session .opts button')[${i}].click()`);
        return page.eval<[string, string[]]>(`[${box}.value, [...document.querySelectorAll('#session .opts button')].map((b) => b.getAttribute("aria-pressed"))]`);
      };
      assert.equal(await page.eval<string>(`${box}.value`), "the old one, main");
      assert.deepEqual(await option(1), ["the old one, main, dev", ["true", "true"]]);
      assert.deepEqual(await option(0), ["the old one, dev", ["false", "true"]], "ticked again it goes, the words stay");
      assert.deepEqual(await option(1), ["the old one", ["false", "false"]]);
      // One option reads as the end of another.
      const stores = own.ask({ sessionId: SID, kind: "question", text: "Which stores?", options: ["Redis, Postgres", "Postgres"], several: true });
      own.dismiss(q.id);
      await page.waitFor(`${box}?.dataset.key === 'answer-${stores.id}'`);
      assert.deepEqual(await option(0), ["Redis, Postgres", ["true", "false"]]);
      assert.deepEqual(await option(1), ["Redis, Postgres, Postgres", ["true", "true"]]);
      await page.eval(`${box}.focus()`);
      await page.type(" too");
      assert.deepEqual(await option(0), ["Redis, Postgres, Postgres too, Redis, Postgres", ["true", "false"]]);
      assert.deepEqual(await option(0), ["Redis, Postgres, Postgres too", ["false", "false"]]);
    }, prepare));

  it("takes from a draft only what was sent, what another box wrote over it meanwhile whole", () =>
    ownDesk(async (page, own) => {
      const field = "#view .next .answer textarea";
      await pickQuestion(page, "drafting an answer", ASKED);
      await page.click(field);
      await page.type(TYPED);
      await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/answer") ? new Promise((go) => (window.goOn = go)).then(() => real(url, init)) : real(url, init)); })()`);
      await page.click("#view .next .answer .send");
      await page.waitFor("window.goOn");
      const key = `answer-${asked(own)}`;
      await page.eval(`import("/drafts.js").then((m) => m.writeDraft(${JSON.stringify(key)}, "written over it"))`);
      await page.eval("window.goOn()");
      await until(() => own.getQuestion(asked(own))?.status === "answered", "answered");
      await page.waitFor(`!document.querySelector(${JSON.stringify(field)})?.closest('.next')?.textContent.includes(${JSON.stringify(ASKED)})`);
      assert.equal(await page.eval<string>(`import("/drafts.js").then((m) => m.textOf(${JSON.stringify(key)}))`), "written over it");
    }, prepare));

  it("keeps what is typed on the device within a second, and at once as the focus leaves, the page hides or closes, a tap, another box or a send comes, exactly as typed", () =>
    ownDesk(async (page, own) => {
      const kept = (key: string) => `((${KEPT_DRAFTS})[${JSON.stringify(key)}]?.text ?? null)`;
      /** Types `text` in `field` and runs `then` in the same task, so the second's wait cannot be what keeps it: what the device had before `then` and after, and what the box holds. */
      const typeThen = (field: string, text: string, key: string, then: string) =>
        page.eval<{ before: string | null; after: string | null; value: string }>(`(() => {
          const box = document.querySelector(${JSON.stringify(field)});
          box.focus();
          box.value += ${JSON.stringify(text)};
          box.dispatchEvent(new InputEvent("input", { bubbles: true }));
          const before = ${kept(key)};
          ${then};
          return { before, after: ${kept(key)}, value: box.value };
        })()`);
      const mine = `message-${SID}`;
      await openSession(page, SID);
      const first = await typeThen(foot, "half", mine, "");
      assert.deepEqual(first, { before: null, after: null, value: "half" }, "a key costs the device no write");
      await page.waitFor(`${kept(mine)} === "half"`, 3000);

      const question = "#view .answer textarea";
      const other = `(() => { const q = document.querySelector(${JSON.stringify(question)}); q.value += "x"; q.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`;
      for (const [what, then] of [
        ["the focus leaving", "box.blur()"],
        ["the page hidden", `Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); delete document.visibilityState`],
        ["the page closing", `dispatchEvent(new PageTransitionEvent("pagehide"))`],
        ["a tap or a click", `document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`],
        ["another box typed in", other],
      ] as const) {
        const was = await page.eval<string>(`document.querySelector(${JSON.stringify(foot)}).value`);
        const typed = ` ${what}`;
        assert.deepEqual(await typeThen(foot, typed, mine, then), { before: was, after: was + typed, value: was + typed }, what);
      }

      // Reloaded at once, what the box held comes back in it to the character.
      const exact = "  two  spaces,\n\na line, ñ and 🙂 \t";
      const all = (await page.eval<string>(`document.querySelector(${JSON.stringify(foot)}).value`)) + exact;
      await page.reloadedBy(() => typeThen(foot, exact, mine, "location.reload()"));
      await page.waitFor(DRAWN);
      await openSession(page, SID);
      assert.equal(await page.eval<string>(`document.querySelector(${JSON.stringify(foot)}).value`), all);

      // Saved by Enter, with no blur on the way, a message's change is on the device as its saving begins.
      const edit = PLACES.find((p) => p.source === "sent.js textarea");
      assert.ok(edit);
      await edit.open(page);
      await page.waitFor(`document.querySelector(${JSON.stringify(edit.field)})`);
      const change = await page.eval<string>(`document.querySelector(${JSON.stringify(edit.field)}).dataset.draft`);
      await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/edit") && (window.keptAtSave = ${kept(change)}), real(url, init)); })()`);
      const saved = await typeThen(edit.field, ", then the new one", change, `box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
      await page.waitFor("document.querySelector('#session .msg.sent')?.textContent.includes('then the new one')");
      assert.equal(await page.eval<string | null>("window.keptAtSave"), saved.value);
    }, prepare));

  it("keeps both what the device refused and what another tab writes to the same draft meanwhile: the newer in the box, the other once in the bell", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const key = `answer-${asked(own)}`;
      const other = await browser.newPage(1400, 900, { tabOf: page });
      const elsewhere = (js: string) => other.eval(`import("/drafts.js").then((m) => void m.${js})`);
      const kept = () => page.eval<Record<string, { text: string }>>(KEPT_DRAFTS);
      /** Typed here, refused by a device with no room left, which keeps `TYPED` of it for the other tab. */
      const refused = async (text: string) => {
        await page.send("Page.bringToFront");
        await openSession(page, ASKER);
        await write(page, TYPED);
        await other.waitFor(`import("/drafts.js").then((m) => m.textOf("${key}") === "${TYPED}")`);
        await page.eval(FILL);
        await write(page, text);
        assert.equal((await kept())[key]?.text, TYPED, "refused");
      };
      /** The device takes everything again, and this tab writes in another box. */
      const freed = async () => {
        await page.eval(EMPTY);
        await page.eval(`import("/drafts.js").then((m) => m.writeDraft("message-${SID}", String(Date.now())))`);
      };
      const heard = () => page.eval("new Promise((r) => setTimeout(r, 200))");
      const long = `${TYPED} `.repeat(200);
      const goes = "what goes now, more than it has room for";
      try {
        await other.goto(await page.eval<string>("location.origin + '/'"));
        await other.waitFor(DRAWN);

        // Discarded there: only what that tab had.
        await refused(long);
        await elsewhere(`dropDraft("${key}")`);
        await heard();
        assert.equal(await page.eval<string>(`${box}.value`), long);
        await freed();
        assert.equal((await kept())[key]?.text, long, "kept once it can be");
        await other.waitFor(`import("/drafts.js").then((m) => m.textOf("${key}") === ${JSON.stringify(long)})`);

        // Written there since: never over it, later, what was refused here before.
        await refused(`${long}again`);
        await elsewhere(`writeDraft("${key}", "newer")`);
        await page.waitFor(`${box}.value === "newer"`);
        await freed();
        for (const tab of [page, other]) {
          // Its list is worked out at each drawing, and a tab behind another draws none.
          await tab.send("Page.bringToFront");
          await tab.waitFor(`${KEPT_DRAFTS}["${key} aside"]`);
          await learn(tab);
          await tab.waitFor("document.querySelectorAll('#unsent .unsent-text').length === 1");
          assert.equal(await tab.eval<string>(`import("/drafts.js").then((m) => m.textOf("${key}"))`), "newer");
          assert.deepEqual((await unsent(tab)).map((u) => [u.text, QUESTION.about.test(u.about)]), [[`${long}again`, true]]);
        }

        // Sent here while full; what the other tab then writes is another message, and stays.
        await refused(goes);
        await page.eval(`import("/drafts.js").then((m) => m.draftWent("${key}", "${goes}"))`);
        await elsewhere(`writeDraft("${key}", "a new one")`);
        await freed();
        await page.waitFor(`${box}.value === "a new one"`);
        assert.equal((await kept())[key]?.text, "a new one");
        assert.ok(!JSON.stringify(await kept()).includes(goes), "what went is nowhere");
        page.errors.splice(0);
        assert.deepEqual(other.errors, []);
      } finally {
        await other.close();
      }
    }, prepare));

  it("reads an older page's message not sent as one message, whose Retry delivers it once", () =>
    ownDesk(async (page, own) => {
      const kept = { drafts: [], images: [], unsent: [{ id: "1", key: `message-${SID}`, sid: SID, text: TYPED, images: [], error: "the desk is busy" }] };
      await page.eval(`localStorage.setItem("agent-desk:drafts", ${JSON.stringify(JSON.stringify(kept))})`);
      const before = own.undelivered(own.listQuestions()).length;
      for (let i = 0; i < 2; i++) {
        await reload(page);
        await openSession(page, SID);
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .msg.out.failed').length"), 1);
      }
      await page.click("#session .msg.out.failed button", "Retry");
      await page.waitFor("!document.querySelector('#session .msg.out')");
      assert.equal(own.undelivered(own.listQuestions()).length, before + 1);
    }, prepare));

  it("loses nothing on a device that cannot keep it: an older page's drafts stay, what is written is kept once it can, a message goes, and one unreadable goes alone", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const keptTexts = async () => Object.entries(await page.eval<Record<string, { text: string }>>(KEPT_DRAFTS)).map(([key, d]) => [key, d.text]).sort();
      const olderKept = () => page.eval<string | null>("localStorage.getItem('agent-desk:drafts')");
      const older = JSON.stringify({ drafts: [[`message-${SID}`, TYPED], [`answer-${asked(own)}`, "for the question"]], images: [], unsent: [] });
      await page.eval(`(localStorage.setItem("agent-desk:drafts", ${JSON.stringify(older)}), ${FILL})`);
      const refused = () => page.eval<number>("[...document.querySelectorAll('.status-line')].filter((e) => e.textContent.includes('cannot keep what you write')).length");
      for (let i = 0; i < 2; i++) {
        await reload(page);
        assert.equal(await olderKept(), older, "what the device holds stays");
        await openSession(page, SID);
        assert.equal(await page.eval<string>(`${box}.value`), TYPED);
      }
      assert.equal(await refused(), 0, "reading them writes nothing");
      const before = own.undelivered(own.listQuestions()).length;
      await page.click("#session .chat-footer .send");
      await until(() => own.undelivered(own.listQuestions()).length === before + 1, "sent all the same");
      await page.waitFor(`${box}.value === '' && !document.querySelector('#session .msg.out')`);
      const long = "more ".repeat(400);
      await write(page, `${long}more`);
      assert.ok((await refused()) > 0, "said");
      const said = "[...document.querySelectorAll('.status-line')].map((e) => e.textContent).join()";
      const once = await page.eval<string>(said);
      await write(page, long);
      assert.equal(await page.eval<string>(said), once, "said once");
      assert.deepEqual(await keptTexts(), [], "still full");
      assert.deepEqual(JSON.parse((await olderKept()) ?? "").drafts, [[`answer-${asked(own)}`, "for the question"]], "the older one there, the one sent gone");
      await page.eval(EMPTY);
      await openSession(page, ASKER);
      await write(page, "for the question, then");
      assert.deepEqual(await keptTexts(), [[`answer-${asked(own)}`, "for the question, then"], [`message-${SID}`, long]], "with the one refused before");
      assert.equal(await olderKept(), null, "each in its own place now");
      // One it cannot read goes alone.
      const kept = (draft: object) => JSON.stringify({ saw: { before: 1 }, texts: { "before.1": draft } });
      const good = { text: "good", images: [], about: "", at: Date.now() };
      await page.eval(`${JSON.stringify([["", '"x"'], [":answer-bad", kept({ ...good, text: 7 })], [":answer-cut", kept(good).slice(0, -9)], [`:message-${SID}`, kept(good)]])}.forEach(([k, v]) => localStorage.setItem("agent-desk:drafts" + k, v))`);
      await reload(page);
      await openSession(page, SID);
      assert.equal(await page.eval<string>(`${box}.value`), "good");
      const dropped = await page.eval<string>(said);
      for (const name of ["answer-bad", "answer-cut", "an older page"]) assert.ok(dropped.includes(name), `${name} is named in: ${dropped}`);
      assert.deepEqual(await keptTexts(), [[`answer-${asked(own)}`, "for the question, then"], [`message-${SID}`, "good"]]);
      page.errors.splice(0);
    }, prepare));

  it("never puts what is written for a closed question in another box, its session asking another, nor under a correction", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const first = own.ask({ sessionId: SID, kind: "question", text: "First one?", options: [] });
      const second = own.ask({ sessionId: SID, kind: "question", text: "Second one?", options: [] });
      await openSession(page, SID);
      await page.waitFor(`${box}?.dataset.key === 'answer-${first.id}'`);
      await write(page, TYPED);
      own.dismiss(first.id);
      await page.waitFor(`${box}?.dataset.key === 'answer-${second.id}'`);
      assert.equal(await page.eval<string>(`${box}.value`), "");
      own.dismiss(second.id);
      await page.waitFor(`${box}?.dataset.key === 'message-${SID}'`);
      assert.equal(await page.eval<string>(`${box}.value`), "");
      assert.deepEqual((await unsent(page)).map((u) => u.text), [TYPED]);
    }, prepare));

  it("begins a change from what the message says now, an older one left unsent, and types on in no other box once it is deleted", () =>
    ownDesk(async (page, own) => {
      const edit = PLACES.find((p) => p.source === "sent.js textarea");
      assert.ok(edit);
      const field = `document.querySelector(${JSON.stringify(edit.field)})`;
      await edit.open(page);
      await page.waitFor(field);
      await page.eval(`${field}.select()`);
      await page.type(TYPED);
      // Changed on the phone while its bar is open here.
      own.editUndelivered(sentFirst(own), "use the old lock, then the new one");
      await page.waitFor("!document.getElementById('msg-focus').open && document.querySelectorAll('#unsent .unsent-text').length === 1");
      await page.waitFor("document.querySelector('#session .msg.sent')?.textContent.includes('then the new one')");
      await edit.open(page);
      await page.waitFor(field);
      assert.equal(await page.eval<string>(`${field}.value`), "use the old lock, then the new one");
      await page.type(" please");
      own.deleteUndelivered(sentFirst(own));
      await page.waitFor("!document.getElementById('msg-focus').open && document.querySelectorAll('#unsent .unsent-text').length === 2");
      await page.eval(`document.querySelector('${foot}').focus()`);
      await page.type("hi");
      assert.equal(await page.eval<string>(`document.querySelector('${foot}').value`), "hi");
      assert.deepEqual((await unsent(page)).map((u) => u.text), ["use the old lock, then the new one please", TYPED]);
    }, prepare));

  it("opens the saved replies on the list saved since elsewhere, the change begun before it left unsent", () =>
    ownDesk(async (page, own) => {
      const editor = PLACES.find((p) => p.source === "replies.js textarea");
      assert.ok(editor);
      await editor.open(page);
      await page.waitFor(arrived("replies-edit"));
      await page.eval("document.querySelector('#replies-edit textarea').select()");
      await page.type("from the laptop");
      own.saveReplies(["from the phone"], 1);
      await reload(page);
      await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length === 1");
      assert.deepEqual((await unsent(page)).map((u) => u.text), ["from the laptop"]);
      await editor.open(page);
      await page.waitFor(`${arrived("replies-edit")} && document.querySelector('#replies-edit textarea').value === 'from the phone'`);
      assert.deepEqual(own.savedReplies([]).replies, ["from the phone"]);
    }, prepare));

  it("shows in each tab what another writes, and neither takes the other's back", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const other = await browser.newPage(1400, 900, { tabOf: page });
      try {
        await other.goto(await page.eval<string>("location.origin + '/'"));
        await other.waitFor(DRAWN);
        // A tab behind another draws no frames: each comes to the front to be used.
        const front = (p: Page) => p.send("Page.bringToFront");
        await openSession(other, SID);
        await front(page);
        await openSession(page, SID);
        await write(page, "from one tab");
        await other.waitFor(`${box}.value === 'from one tab'`);
        await front(other);
        await openSession(other, ASKER);
        await write(other, "from the other");
        await write(page, "from one tab, more");
        for (const p of [page, other]) {
          await front(p);
          await reload(p);
          await openSession(p, SID);
          assert.equal(await p.eval<string>(`${box}.value`), "from one tab, more");
          await openSession(p, ASKER);
          assert.equal(await p.eval<string>(`${box}.value`), "from the other");
        }
        // Sent in one, it is in no box of the other.
        await openSession(other, SID);
        await front(page);
        await openSession(page, SID);
        await page.click("#session .chat-footer .send");
        await other.waitFor(`${box}.value === ''`);
        await until(() => own.undelivered(own.listQuestions()).filter((u) => u.sessionId === SID).length === 2, "sent");
        assert.deepEqual(other.errors, []);
      } finally {
        await other.close();
      }
    }, prepare));

  it("keeps a message whose page closes before the desk answers as not sent, unless it arrived, and Retry delivers it once", () =>
    ownDesk(async (page, own) => {
      const box = `document.querySelector('${foot}')`;
      const answers = () => own.undelivered(own.listQuestions()).filter((u) => u.sessionId === SID).length;
      const before = answers();
      for (const arrives of [false, true]) {
        await openSession(page, SID);
        await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/message") ? (${arrives} && real(url, init), new Promise(() => {})) : real(url, init)); })()`);
        await write(page, TYPED);
        await page.click("#session .chat-footer .send");
        await page.waitFor(`${box}.value === ''`);
        if (arrives) await until(() => answers() === before + 2, "arrived");
        await page.eval("import('/state.js').then((m) => m.ui.sending.clear())"); // the browser would ask before leaving
        await reload(page);
        await openSession(page, SID);
        assert.equal(await page.eval<string>(`${box}.value`), "");
        if (arrives) {
          await page.waitFor("!document.querySelector('#session .msg.out')");
          continue;
        }
        await page.waitFor("document.querySelector('#session .msg.out.failed')?.textContent.includes('the page closed')");
        assert.equal(answers(), before);
        await page.click("#session .msg.out.failed button", "Retry");
        await page.waitFor("!document.querySelector('#session .msg.out')");
        assert.equal(answers(), before + 1);
      }
      assert.equal(await page.eval<number>(`[...document.querySelectorAll('#session .msg.sent')].filter((m) => m.textContent.includes(${JSON.stringify(TYPED)})).length`), 2);
      assert.equal(answers(), before + 2, "each once");
    }, prepare));

  it("takes a message not sent back into its box before what it holds, every image with it", () =>
    ownDesk(async (page, own) => {
      const png = fs.readFileSync(path.join(import.meta.dirname, "../src/web/icon-192.png"));
      const images = () => Array.from({ length: 7 }, () => own.addImage(png));
      const kept = { drafts: [[`message-${SID}`, "what follows"]], images: [[`message-${SID}`, images()]], unsent: [{ id: "1", key: `message-${SID}`, sid: SID, text: "not sent", images: images(), error: "the desk is busy" }] };
      await page.eval(`localStorage.setItem("agent-desk:drafts", ${JSON.stringify(JSON.stringify(kept))})`);
      await reload(page);
      await openSession(page, SID);
      await page.click("#session .msg.out.failed button", "Edit");
      await page.waitFor(`document.querySelector('${foot}').value === 'not sent\\nwhat follows' && !document.querySelector('#session .msg.out')`);
      assert.equal(await page.eval<number>("document.querySelectorAll('#session .attached .thumb').length"), 14);
    }, prepare));

  it("copies unsent text, and discards it at a second click; left alone it goes 30 days after it was told and last written, and the bell never counts it", () =>
    ownDesk(async (page, own) => {
      await openSession(page, ASKER);
      const bell = await page.eval<string>("document.getElementById('alerts').dataset.count ?? ''");
      await write(page, TYPED);
      own.dismiss(asked(own));
      await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length === 1");
      await page.press("Escape");
      assert.equal(await page.eval<string>("document.getElementById('alerts').dataset.count ?? ''"), bell);
      await page.eval("navigator.clipboard.writeText = (text) => ((window.copied = text), Promise.resolve())");
      await page.click("#alerts");
      await page.click("#unsent button", "Copy");
      await page.waitFor(`window.copied === ${JSON.stringify(TYPED)}`);
      await page.click("#unsent .arm");
      await page.waitFor("document.querySelector('#unsent .arm.armed')");
      assert.equal((await unsent(page)).length, 1, "asked first");
      await page.eval("document.querySelector('#unsent .arm').click()");
      await page.waitFor(`!document.querySelector('#unsent .unsent-text') && ${NO_DRAFT_KEPT}`);
      const day = 24 * 60 * 60_000;
      // The clock read once: a ms later in its key than in `saw`, a write its own entry had not seen comes back when dropped.
      const now = Date.now();
      const ago = (days: number) => now - days * day;
      const draft = (text: string, at: number, told?: number) => ({ saw: { before: ago(at) }, texts: { [`before.${ago(at)}`]: { text, images: [], about: "", at: ago(at), ...(told === undefined ? {} : { told: ago(told) }) } } });
      const drafts = {
        [`answer-${asked(own)}`]: draft("told long ago", 32, 31),
        "message-gone": draft("told lately", 40, 29),
        "message-gone-2": draft("not told yet", 50),
        "message-gone-3": draft("written since", 1, 40),
        "answer-not-listed": draft("may come back", 32, 31),
        "message-gone-4": draft("  ", 31),
        [`message-${SID}`]: draft("back in its box", 32, 2),
        [`message-${ASKER}`]: draft("back just now", 32, 0.5),
      };
      await page.eval(`Object.entries(${JSON.stringify(drafts)}).forEach(([key, d]) => localStorage.setItem("agent-desk:drafts:" + key, JSON.stringify(d)))`);
      await reload(page);
      await page.waitFor("document.querySelectorAll('#unsent .unsent-text').length === 4");
      assert.deepEqual((await unsent(page)).map((u) => u.text), ["written since", "may come back", "told lately", "not told yet"], "one only not listed now may come back");
      const kept = await page.eval<Record<string, { told?: number }>>(KEPT_DRAFTS);
      assert.deepEqual(Object.keys(kept).sort(), ["answer-not-listed", `message-${SID}`, `message-${ASKER}`, "message-gone", "message-gone-2", "message-gone-3"].sort());
      assert.equal(kept[`message-${SID}`]?.told, undefined, "told again if its box goes again");
      assert.ok(kept[`message-${ASKER}`]?.told, "not yet: another tab may lack its box");
      assert.ok((kept["message-gone-2"]?.told ?? 0) > ago(1), "its 30 days begin now");
    }, prepare));

  it("goes on in a correction with a change begun before its session took the message", () =>
    ownDesk(async (page, own) => {
      const edit = PLACES.find((p) => p.source === "sent.js textarea");
      assert.ok(edit);
      await edit.open(page);
      await page.waitFor(`document.querySelector(${JSON.stringify(edit.field)})`);
      await page.eval(`document.querySelector(${JSON.stringify(edit.field)}).select()`);
      await page.type(TYPED);
      await openSession(page, "demo-pagos");
      own.takeInbox(SID);
      await openSession(page, SID);
      await page.waitFor(`${lifted}?.querySelector('.delivered.taken') && ${STILL}`);
      await page.eval(`${lifted}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
      await page.waitFor(`document.querySelector('#msg-focus.open .mf-menu button') && ${STILL}`);
      await page.click("#msg-focus .mf-menu button");
      await page.waitFor(`document.querySelector('${foot}').value === ${JSON.stringify(TYPED)} && document.querySelector('#session .correction')`);
    }, prepare));
});
