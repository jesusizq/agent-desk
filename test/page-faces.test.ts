// The page in a real headless Chrome: the faces of Waiting's and In progress' cards, a title and one line
// under it (the board's direction A, review rv-mxng2fx1-0005778654c). What a card is read by sits at 14 px,
// counters and times at 12; a long title or line is cut to two, whole in its tooltip.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DOCS_BOARD, INVOICES_BOARD } from "./board-fixtures.ts";
import { arrived, fetchNow, ownDesk, setupPage, SKIP, toConversation, withBoards } from "./page-harness.ts";
import type { Store } from "../src/store/store.ts";

const LONG_WAITS = "the staging deploy, then a week of real orders before the new checkout becomes the default for everyone who pays by card, and only then the old one goes";
const LONG_TITLE = "Editable board from the page: delete, rename and tick in the card's window, and «Edit file» per project, before Face ID, with its undo";
const SHOP = `# web-shop

## Doing
- Stripe webhooks [lock] demo-pagos
  - [ ] Idempotent retries
- Partial refunds on the order page [lock] demo-pagos
- ${LONG_TITLE} [lock] demo-site

## Waiting
- Try the new checkout on staging [lock] demo-staging
  waits: ${LONG_WAITS}
- Credit card copy [lock] 0a1b2c3d
  waits: the copywriter
`;
const REASON = "verify failed. Fix it before finishing:\n\n[web-shop] typecheck: 1 error";
const BOARDS = { "web-shop": SHOP, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD };
/** A card of the board by its title, where it is drawn. */
const card = (title: string) => `document.querySelector(${JSON.stringify(`.pv-board .pv-card[data-title=${JSON.stringify(title)}]`)})`;
/** A computed style of the first element a selector finds in a card. */
const style = (title: string, selector: string, property: string) => `getComputedStyle(${card(title)}.querySelector(${JSON.stringify(selector)}))[${JSON.stringify(property)}]`;

/** Sessions of web-shop: one at work carrying a Waiting card, one at work with no agent, payment webhooks' agents with a tool call. */
function sessions(own: Store): void {
  const at = (id: string, title: string) => own.upsertSession({ id, provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title, state: "working" });
  at("demo-staging", "staging checkout");
  at("demo-site", "site copy");
  own.updateSession("demo-site", (s) => ({ ...s, activity: "Rewriting the pricing page intro", activityIsCall: false }));
  own.upsertAgent("demo-pagos", "refunds", { activity: "Bash: npm test -- refund.ts", activityIsCall: true });
}

describe("page: the faces of Waiting's and In progress' cards", SKIP, () => {
  setupPage();

  it("draws a Waiting card as its title and what it waits for, says nothing of a session that ended, and marks one it carries still running", () =>
    withBoards(BOARDS, () =>
      ownDesk(async (page) => {
        const staging = "Try the new checkout on staging";
        await page.waitFor(card(staging));
        assert.equal(await page.eval<string>(`${card(staging)}.querySelector('.pv-line').textContent`), LONG_WAITS, "word for word, no «waits:» before it: its part says so");
        assert.equal(await page.eval<string>(`${card(staging)}.querySelector('.pv-line').title`), LONG_WAITS, "whole in its tooltip");
        assert.deepEqual(await page.eval<string[]>(`[${style(staging, ".pv-line", "fontSize")}, ${style(staging, ".pv-line", "webkitLineClamp")}]`), ["14px", "2"], "read at 14 px, cut to two lines");
        const stand = `${card(staging)}.querySelector('.pv-t .st-stand')`;
        assert.deepEqual(await page.eval<string[]>(`[${stand}.textContent, ${stand}.title]`), ["Working", "Open the session «staging checkout»"], "beside its title, how its session stands; its name a hover away");
        assert.equal(await page.eval<string>(style(staging, ".st-stand", "fontSize")), "14px");
        // A lock whose session ended is the usual case while a card waits: not said, on the card or as a tag.
        const ended = card("Credit card copy");
        assert.equal(await page.eval<string>(`${ended}.textContent`), "Credit card copythe copywriter");
        assert.equal(await page.eval<number>(`${ended}.querySelectorAll('.chip, .st-stand').length`), 0);
      }, sessions),
    ));

  it("joins In progress the cards one session holds one after another, with one line under the last: its agents by their descriptions, never a tool call", () =>
    withBoards(BOARDS, () =>
      ownDesk(async (page, own) => {
        const first = card("Stripe webhooks");
        const last = card("Partial refunds on the order page");
        await page.waitFor(`${last}?.querySelector('.pv-agents')`);
        assert.deepEqual(await page.eval<boolean[]>(`[${first}.classList.contains('joined'), ${last}.classList.contains('joined'), !!${first}.querySelector('.pv-agents')]`), [false, true, false], "drawn as one card, the line once");
        assert.equal(await page.eval<number>(`${first}.getBoundingClientRect().bottom - ${last}.getBoundingClientRect().top`), 1, "their frames meet on one hairline");
        const line = `${last}.querySelector('.st-fold')`;
        assert.equal(await page.eval<string>(`${line}.textContent`), "2 agentsPartial refunds · Waiting on its job: Stripe webhooksNew", "how many, their descriptions, trouble first, and the New mark");
        assert.equal(await page.eval<string>(`${line}.querySelector('.new-mark').title`), "Both agents stopped when the session restarted, so I relaunched them.", "only the mark: the message's first line in its tooltip");
        assert.equal(await page.eval<boolean>(`[${first}, ${last}].some((c) => /Bash|now:/.test(c.textContent))`), false, "no tool call on the face");
        assert.equal(await page.eval<string>(style("Partial refunds on the order page", ".st-goals", "fontSize")), "14px");
        // A click unfolds a row per agent with its time, kept through the next redraw; still no tool call.
        await page.eval(`${line}.click()`);
        await page.waitFor(`${last}.querySelectorAll('.st-run .arow').length === 2`);
        await fetchNow(page);
        await page.waitFor(`${last}.querySelectorAll('.st-run .arow').length === 2 && ${line}.getAttribute('aria-expanded') === 'true'`);
        assert.deepEqual(await page.eval<string[]>(`[...${last}.querySelectorAll('.st-run .arow')].map((r) => r.querySelector('.agoal').textContent + ' ' + r.querySelector('.num').textContent)`), ["Partial refunds 20 min", "Stripe webhooks 1 h"]);
        assert.equal(await page.eval<boolean>(`/Bash|now:/.test(${last}.textContent)`), false);
        assert.deepEqual(await page.eval<string[]>(`[${style("Partial refunds on the order page", ".st-run .agoal", "fontSize")}, ${style("Partial refunds on the order page", ".st-run .arow .num", "fontSize")}]`), ["14px", "12px"], "read at 14 px, a time at 12");
        // A session at work with no agent: its turn in words; one not at work: how it stands.
        assert.equal(await page.eval<string>(`${card(LONG_TITLE)}.querySelector('.st-line').textContent`), "WorkingRewriting the pricing page intro");
        own.updateSession("demo-site", (s) => ({ ...s, state: "waiting" }));
        await page.waitFor(`${card(LONG_TITLE)}?.querySelector('.st-line')?.textContent === 'Waiting for you'`);
      }, sessions),
    ));

  it("says on In progress' one line that the session itself is quiet, compacting or sent back by its checks, in words, with or without agents", () =>
    withBoards(BOARDS, () =>
      ownDesk(
        async (page, own) => {
          const lone = `${card(LONG_TITLE)}.querySelector('.st-line')`;
          await page.waitFor(`${lone}?.querySelector('.st-note')`);
          assert.deepEqual(await page.eval<string[]>(`[...${lone}.children].map((c) => c.textContent)`), ["", "Working", "no activity for 20 min", "Rewriting the pricing page intro"], "how it stands, what goes wrong, then what it does");
          const fold = `${card("Partial refunds on the order page")}.querySelector('.st-fold')`;
          assert.equal(await page.eval<string>(`${fold}.querySelector('.st-note').textContent`), "A check sent it back to work 2 times · verify failed. Fix it before finishing:", "at the agents' line's end: the count and the refusal's first line");
          assert.equal(await page.eval<string>(`${fold}.querySelector('.st-note').title`), REASON, "why, whole, in its tooltip");
          // Compacting, it does that alone: what it did before is not said.
          own.updateSession("demo-site", (s) => ({ ...s, compacting: { trigger: "auto", since: new Date(Date.now() - 3 * 60_000).toISOString() } }));
          await page.waitFor(`${lone}?.querySelector('.st-note')?.textContent.startsWith('Compacting')`);
          assert.equal(await page.eval<string>(`${lone}.textContent`), "WorkingCompacting… · 3 min");
          assert.equal(await page.eval<boolean>(`/Bash|now:/.test(document.querySelector('.pv-doing').textContent)`), false, "never a tool call");
        },
        (own) => {
          sessions(own);
          own.updateSession("demo-site", (s) => ({ ...s, activityAt: new Date(Date.now() - 20 * 60_000).toISOString() }));
          own.updateSession("demo-pagos", (s) => ({ ...s, state: "working", checkReopened: { times: 2, reason: REASON, at: new Date().toISOString() } }));
        },
      ),
    ));

  it("says beside a Waiting or To do card's title what goes wrong in the running session that holds it: agents blocked or stuck, the session quiet", () =>
    withBoards({ ...BOARDS, "web-shop": `${SHOP}\n## Todo\n- Coupon field [lock] demo-coupon\n` }, () =>
      ownDesk(
        async (page) => {
          const stand = `${card("Try the new checkout on staging")}.querySelector('.pv-t .st-stand')`;
          await page.waitFor(`${stand}?.querySelector('.st-trouble')`);
          assert.equal(await page.eval<string>(`${stand}.textContent`), "Working · 1 agent blocked · 1 agent may be stuck", "how it stands, then what goes wrong, in words");
          assert.equal(await page.eval<string>(`${stand}.title`), "Open the session «staging checkout»\nBlocked: Staging deploy\nSmoke tests · no activity for 20 min", "each agent's detail in its tooltip");
          assert.ok(await page.eval<boolean>(`${card("Try the new checkout on staging")}.querySelector('.pv-title').getBoundingClientRect().width > 150`), "the title keeps its room");
          const todo = `${card("Coupon field")}.querySelector('.st-t-tags .st-stand')`;
          await page.waitFor(todo);
          assert.deepEqual(await page.eval<string[]>(`[${todo}.textContent, ${todo}.title]`), ["Working · no activity for 20 min", "Open the session «coupon»\nno activity for 20 min"]);
        },
        (own) => {
          sessions(own);
          const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
          own.upsertAgent("demo-staging", "deploy", { goal: "Staging deploy", state: "blocked" });
          own.upsertAgent("demo-staging", "smoke", { goal: "Smoke tests", activityAt: ago(20) });
          own.upsertSession({ id: "demo-coupon", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "coupon", state: "working", activityAt: ago(20) });
        },
      ),
    ));

  it("says an agent failed beside the title only while its session is at work, as its line In progress would: not for the rest of its life", () =>
    withBoards(BOARDS, () =>
      ownDesk(
        async (page, own) => {
          const stand = `${card("Try the new checkout on staging")}?.querySelector('.pv-t .st-stand')`;
          await page.waitFor(`${stand}?.querySelector('.st-trouble')`);
          assert.equal(await page.eval<string>(`${stand}.textContent`), "Working · 1 agent failed");
          // Its turn ends: the failure was seen (failedUnseen), the card stays in Waiting, and the mark says how it stands alone.
          own.updateSession("demo-staging", (s) => ({ ...s, state: "waiting", turnEndedAt: new Date().toISOString() }));
          await page.waitFor(`${stand} && ${stand}.textContent === 'Waiting for you'`);
          assert.equal(await page.eval<boolean>(`!${stand}.querySelector('.st-trouble')`), true);
        },
        (own) => {
          sessions(own);
          // Failed in a turn that ended since (the store stamps its end now): seen, so its card does not rise.
          own.upsertAgent("demo-staging", "deploy", { goal: "Staging deploy", state: "failed" });
          own.updateSession("demo-staging", (s) => ({ ...s, turnEndedAt: new Date().toISOString() }));
        },
      ),
    ));

  it("names apart the agents' rows of one session's cards In progress on two boards", () =>
    withBoards({ ...BOARDS, "web-shop": "# web-shop\n\n## Doing\n- Webhooks on the shop [lock] demo-pagos\n", "invoices-api": "# invoices-api\n\n## Doing\n- Webhooks on the invoices [lock] demo-pagos\n" }, () =>
      ownDesk(async (page) => {
        const folds = ["Webhooks on the shop", "Webhooks on the invoices"].map((t) => `${card(t)}?.querySelector('.st-fold')`);
        await page.waitFor(folds.join(" && "));
        await page.eval(`${folds[0]}.click()`);
        await page.waitFor(folds.map((f) => `${f}.getAttribute('aria-expanded') === 'true'`).join(" && "));
        const ids = await page.eval<string[]>(`[${folds.map((f) => `${f}.getAttribute('aria-controls')`).join(", ")}]`);
        assert.notEqual(ids[0], ids[1], "one id per card");
        assert.deepEqual(await page.eval<boolean[]>(`[${["Webhooks on the shop", "Webhooks on the invoices"].map((t, i) => `document.getElementById(${JSON.stringify(ids[i])}) === ${card(t)}.querySelector('.st-run .alist')`).join(", ")}]`), [true, true], "each names its own card's rows");
      }, sessions),
    ));

  it("marks a Waiting card held by a running session whose card In progress carries it", () =>
    withBoards({ ...BOARDS, "web-shop": SHOP.replace("## Waiting\n", "## Waiting\n- Pricing page review [lock] demo-site\n  waits: the designer\n") }, () =>
      ownDesk(async (page) => {
        const stand = `${card("Pricing page review")}?.querySelector('.pv-t .st-stand')`;
        await page.waitFor(stand);
        assert.deepEqual(await page.eval<string[]>(`[${stand}.textContent, ${stand}.title]`), ["Working", "Open the session «site copy»"]);
        assert.equal(await page.eval<string>(`${card(LONG_TITLE)}.querySelector('.st-line').textContent`), "WorkingRewriting the pricing page intro", "its card In progress still says what it does");
      }, sessions),
    ));

  it("says what an agent does in words alone where asked to, never its tool call: its step's progress, whom it waits for", () =>
    withBoards(BOARDS, () =>
      ownDesk(async (page) => {
        const agent = { sessionId: "demo-pagos", name: "x", state: "working", activity: "Bash: npm test -- refund.ts (3/9)", activityIsCall: true, type: "general", after: [], startedAt: new Date().toISOString() };
        const doing = (a: object, words: boolean) => page.eval<string>(`import("/agents.js").then(({ agentDoing }) => agentDoing(${JSON.stringify(a)}, ${words}))`);
        assert.equal(await doing(agent, true), "3/9", "a tool call: only how far it has got");
        assert.equal(await doing(agent, false), "Bash: npm test -- refund.ts (3/9)", "elsewhere, its latest call as before");
        assert.equal(await doing({ ...agent, activity: undefined, activityIsCall: undefined }, true), "", "no kind of agent in its place");
        assert.equal(await doing({ ...agent, state: "blocked", after: ["refunds"] }, true), "waits for Partial refunds", "whom it waits for, first");
      }, sessions),
    ));

  it("names the rows its agents' line unfolds, folds it afresh for a session that left and came back, and reads «Open session ›» at 14 px", () =>
    withBoards(BOARDS, () =>
      ownDesk(
        async (page, own) => {
          const last = card("Partial refunds on the order page");
          const fold = `${last}?.querySelector('.st-fold')`;
          await page.waitFor(fold);
          assert.equal(await page.eval<string | null>(`${fold}.getAttribute('aria-controls')`), null, "folded, it names no rows: none are drawn");
          await page.eval(`${fold}.click()`);
          await page.waitFor(`${fold}.getAttribute('aria-expanded') === 'true'`);
          const id = await page.eval<string>(`${fold}.getAttribute('aria-controls')`);
          assert.ok(id, "unfolded, the fold names the rows it unfolds");
          assert.equal(await page.eval<boolean>(`document.getElementById(${JSON.stringify(id)}) === ${last}.querySelector('.st-run .alist')`), true, "those rows");
          // The desk drops the session, then has it again: its line starts folded, as its servers' fold does.
          await page.eval(`import("/state.js").then(({ data, page, setData }) => { setData({ ...data, sessions: data.sessions.filter((s) => s.id !== "demo-pagos") }); page.renderView({ instant: true }); })`);
          await page.waitFor(`!${fold}`);
          own.updateSession("demo-pagos", (s) => ({ ...s, activity: "Back again" }));
          await fetchNow(page);
          await page.waitFor(fold);
          assert.equal(await page.eval<string>(`${fold}.getAttribute('aria-expanded')`), "false");
          const go = "document.querySelector('.pv-doing .pv-card.nocard .pv-s')";
          await page.waitFor(go);
          assert.deepEqual(await page.eval<string[]>(`[${go}.textContent, getComputedStyle(${go}).fontSize]`), ["Open session ›", "14px"]);
        },
        (own) => {
          sessions(own);
          own.upsertSession({ id: "demo-cart", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "cart test fixes", state: "working" });
          own.updateSession("demo-cart", (s) => ({ ...s, workedWithoutCardAt: new Date().toISOString() }));
        },
      ),
    ));

  it("reads a session's own turn from one place: its notes by kind, said alike on its card and in its conversation's foot", () =>
    withBoards(BOARDS, () =>
      ownDesk(
        async (page) => {
          await page.waitFor(`${card(LONG_TITLE)}?.querySelector('.st-note')`);
          const notes = (id: string) => page.eval<string[]>(`Promise.all([import("/status.js"), import("/state.js")]).then(([{ turnNotes }, { S }]) => turnNotes(S(${JSON.stringify(id)})).map((n) => n.kind + ": " + n.text))`);
          assert.deepEqual(await notes("demo-site"), ["quiet: no activity for 20 min"]);
          assert.deepEqual(await notes("demo-pagos"), ["compacting: Compacting… · 3 min"]);
          assert.equal(await page.eval<string>(`${card(LONG_TITLE)}.querySelector('.st-note').textContent`), "no activity for 20 min");
          await page.eval(`import("/window.js").then(({ openSession }) => openSession("demo-site"))`);
          await page.waitFor(arrived("session"));
          await toConversation(page);
          await page.waitFor("document.querySelector('#session .working-now .msg-meta .astuck')");
          assert.equal(await page.eval<string>("document.querySelector('#session .working-now .msg-meta .astuck').textContent"), " · no activity for 20 min", "the conversation's foot says it in the same words");
        },
        (own) => {
          sessions(own);
          own.updateSession("demo-site", (s) => ({ ...s, activityAt: new Date(Date.now() - 20 * 60_000).toISOString() }));
          own.updateSession("demo-pagos", (s) => ({ ...s, state: "working", compacting: { trigger: "auto", since: new Date(Date.now() - 3 * 60_000).toISOString() } }));
        },
      ),
    ));

  it("cuts a long title to two lines, whole in its tooltip, and its project's name is read at 14 px", () =>
    withBoards(BOARDS, () =>
      ownDesk(async (page) => {
        // On a phone a project that does not need the developer In progress starts folded.
        await page.eval(`document.querySelector(".pv-doing .pv-g[data-key='g-web-shop'] .pv-fold")?.click()`);
        await page.waitFor(card(LONG_TITLE));
        const title = `${card(LONG_TITLE)}.querySelector('.pv-title')`;
        assert.deepEqual(await page.eval<string[]>(`[${title}.title, ${style(LONG_TITLE, ".pv-title", "webkitLineClamp")}]`), [LONG_TITLE, "2"]);
        assert.ok(await page.eval<boolean>(`${title}.scrollHeight > ${title}.clientHeight`), "cut, at the phone's width or the desk's");
        assert.equal(await page.eval<string>("getComputedStyle(document.querySelector('.pv-doing .pv-gl')).fontSize"), "14px");
      }, sessions, { phone: true }),
    ));

  it("raises a joined card under the pointer over the one it shares a line with, in Done too", () =>
    withBoards(BOARDS, () =>
      ownDesk(async (page) => {
        for (const title of ["One invoice series per year", "Migration 0041: each line stores its VAT rate"]) {
          await page.waitFor(card(title));
          const [x, y] = await page.centre(card(title));
          await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
          await page.waitFor(`${card(title)}.matches(':hover')`);
          const shared = await page.eval<{ gap: number; whole: boolean }>(`(() => {
            const el = ${card(title)}, next = el.nextElementSibling, r = el.getBoundingClientRect();
            return { gap: next.getBoundingClientRect().top - r.bottom, whole: el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 0.5)) };
          })()`);
          assert.deepEqual(shared, { gap: -1, whole: true }, `${title}: its whole frame shows`);
        }
      }),
    ));

  it("reads a session holding no card in Waiting on you by what it asks: the rounds to open first, in bold, and the session at its foot", () =>
    withBoards(BOARDS, () =>
      ownDesk(
        async (page) => {
          const asks = "document.querySelector('.pv-waiting .pv-card[data-key=\"nc-demo-mail\"]')";
          await page.waitFor(asks);
          assert.equal(await page.eval<string>(`${asks}.querySelector('.pv-t > span').textContent`), "1 review round to open");
          assert.equal(await page.eval<string>(`getComputedStyle(${asks}).borderTopStyle`), "solid", "a card like the others, not a dotted block");
          const rows = `[...${asks}.querySelectorAll('.pv-rvs .rv-sline')]`;
          assert.deepEqual(await page.eval<string[]>(`${rows}.map((r) => r.querySelector('.rv-sl-n').textContent + ' | ' + r.querySelector('.rv-sl-f').innerText + ' | ' + r.querySelector('.rv-sl-go').textContent)`), [
            "Pending first emails | Round 2 · Not started | Open ›",
            "SEPTG and Mila: partners | 1 of 2 | Continue ›",
          ], "the round not opened first; «New» left to its bold");
          assert.deepEqual(await page.eval<string[]>(`${rows}.map((r) => getComputedStyle(r.querySelector('.rv-sl-n')).fontWeight)`), ["600", "400"]);
          assert.equal(await page.eval<string>(`${asks}.querySelector('.pv-from').textContent`), "Session «first emails» · no card");
          assert.equal(await page.eval<string>(`getComputedStyle(${asks}.querySelector('.pv-from')).fontSize`), "14px");
        },
        (own) => {
          own.upsertSession({ id: "demo-mail", provider: "Test", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "first emails", state: "waiting" });
          const page = (t: string) => `<!doctype html><title>${t}</title><p>${t}</p>`;
          const opened = own.publishReview({ sessionId: "demo-mail", title: "SEPTG and Mila: partners", html: page("a") });
          own.changeReviewState(opened.id, { round: 1, ops: [], progress: "1/2" }, "local");
          own.markReviewOpened(opened.id);
          // A second review of the same conversation (--new), then its next round.
          for (const html of ["b", "c"]) own.publishReview({ sessionId: "demo-mail", title: "Pending first emails", html: page(html), separate: html === "b" });
        },
      ),
    ));
});
