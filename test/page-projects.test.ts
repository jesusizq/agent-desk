// The page in a real headless Chrome, over the demo store and the boards of the Projects mock: the
// Projects tab's kanban, and the project filter it shares with Desk and History.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { Store } from "../src/store/store.ts";
import type { Review } from "../src/core/protocol.ts";
import { tempHome } from "./helpers.ts";
import { DOCS_BOARD, INFRA_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { base, browser, DRAWN, open, openPhone, pages, setupPage, SKIP, store } from "./page-harness.ts";
import { type Page } from "./browser.ts";

const KEY = "agent-desk:projects";
/** The texts of what a selector finds, as an expression for page.eval. */
const texts = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
/** The projects named in a column, in their order. */
const projectsIn = (column: string) => `[...document.querySelectorAll('.pv-${column} .pv-g')].map((g) => g.dataset.key.slice(2))`;
/** The cards of a part of Waiting on you ("n-": what needs the developer now; "g-": the board's Waiting cards), by title or, a dotted one, by key. */
const cardsIn = (part: string) => `[...document.querySelectorAll('.pv-waiting .pv-g[data-key^="${part}"] > .pv-card')].map((c) => c.dataset.title ?? c.dataset.key)`;
/** The projects chosen in the filter, as its chips say. */
const chosen = `[...document.querySelectorAll('#projects button[aria-pressed="true"]')].map((b) => b.dataset.key)`;

/** The desk on its Projects tab, nothing chosen in the filter (each test clears what it chose). */
async function openProjects(phone = false): Promise<Page> {
  const page = phone ? await openPhone() : await open();
  await toProjects(page, phone);
  return page;
}
async function toProjects(page: Page, phone = false): Promise<void> {
  if (phone) await page.tap(".tabbar button", "Projects");
  else await page.click("#views button", "Projects");
  await page.waitFor("document.querySelector('.pv-board')");
}
/**
 * A desk page hidden behind another window, the only time it raises notifications, each kept in
 * `window.notes` (its title as `t`); its 30 s tick runs every 200 ms, nothing chosen in the filter.
 */
async function noticing(): Promise<Page> {
  const page = await browser.newPage(1400, 900);
  pages.push(page);
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.removeItem("${KEY}");
      const tick = window.setInterval; window.setInterval = (f, ms, ...a) => tick(f, ms === 30000 ? 200 : ms, ...a);
      Object.defineProperty(document, "hidden", { get: () => true });
      window.notes = [];
      window.Notification = class { static permission = "granted"; constructor(t) { this.t = t; notes.push(this); } };`,
  });
  await page.goto(base + "/");
  await page.waitFor(DRAWN);
  return page;
}
/** What the Needs you pill and the window's title count. */
const counted = `[document.getElementById('needs-pill').textContent, document.title]`;

/** Chooses (or leaves) a project in the filter, as a click on its chip does. */
async function toggle(page: Page, name: string): Promise<void> {
  const was = await page.eval<string[]>(chosen);
  await page.eval(`document.querySelector('#projects button[data-key="${name}"]').click()`);
  await page.waitFor(`${chosen}.includes(${JSON.stringify(name)}) === ${!was.includes(name)}`);
}

describe("page: the Projects tab", SKIP, () => {
  // The pages share one profile: what a test chose, a failed one included, must not reach the next.
  // Registered before setupPage's, which closes the test's pages, so it runs while one is still open.
  afterEach(async () => {
    const page = pages.at(-1);
    if (page) await page.eval(`localStorage.removeItem('${KEY}')`);
  });
  setupPage();
  let saved: string | undefined;
  let root = "";
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD });
    process.env.AGENT_DESK_BOARDS = root;
    // A project with a session and no board, and the web shop's main checkout with three commits not pushed.
    store.upsertSession({ id: "demo-pipe", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "nightly import retries", state: "working" });
    const scan = store.listProjectScans().find((p) => p.name === "web-shop");
    assert.ok(scan, "the demo has the web shop's checkouts");
    store.putProjectScan({ ...scan, worktrees: scan.worktrees.map((w) => (w.main ? { ...w, upstream: "origin/main", unpushed: 3 } : w)) });
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("draws one kanban of every project with nothing chosen: Waiting on you first, cards grouped by project, each task in brief", async () => {
    const page = await openProjects();
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ch")), ["Waiting on you · 5", "In progress · 3", "To do · 8", "Done · latest"], "board cards counted, a dotted card not");
    // The same order in every column: who needs the developer most first, then who has cards in Waiting on you, then by name.
    assert.deepEqual(await page.eval<string[]>(projectsIn("doing")), ["web-shop", "docs-site"], "invoices-api's only card In progress shows in Waiting on you");
    // invoices-api first: its VAT question is the oldest open, and a question leads web-shop's older failure.
    for (const column of ["todo", "done"]) assert.deepEqual(await page.eval<string[]>(projectsIn(column)), ["invoices-api", "web-shop", "docs-site"], column);
    // Waiting on you: the cards whose sessions need the developer, a question before a review round, then under a line of their own the board's Waiting cards.
    assert.deepEqual(await page.eval<string[]>(cardsIn("n-")), ["Per-line VAT rounding", "Order summary beside the cart", "nc-demo-landing"]);
    assert.equal(await page.eval<string>("document.querySelector('.pv-waiting .pv-card').dataset.title"), await page.eval<string>("document.querySelector('.next').dataset.title"), "the oldest open question leads Waiting on you");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-sub")), ["Waiting · 3"]);
    assert.deepEqual(await page.eval<string[]>(cardsIn("g-")), ["Credit notes rounding", "Try the new checkout on staging", "New logo in the header"]);
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-waiting .pv-s.cut').length"), 3, "what each waits for, cut to one line");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-done .pv-card")), ["Migration 0041: each line stores its VAT rate", "Price formatting per locale", "Move to the new static site builder"], "of Done, only each project's latest: its list's end");
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-ph').length"), 0, "no headers");
    // A session at work is shown in the card it holds, with how it stands and its agents, with every project in view.
    assert.deepEqual(await page.eval<string[]>(texts(".pv-doing .pv-card[data-title='Stripe webhooks'] .st-tag")), ["payment webhooks", "Working"]);
    assert.ok((await page.eval<string[]>(texts(".pv-doing .pv-card[data-title='Stripe webhooks'] .pv-agents .agoal"))).includes("Partial refunds"));
    // A lock whose session is not running (one the desk does not know counts as ended) says so, in Waiting too: any session may take the card.
    assert.deepEqual(await page.eval<string[]>(texts(".pv-doing .pv-card[data-title='Search over the guides'] .st-tag")), ["Its session ended"]);
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-card[data-title='Credit notes rounding'] .st-tag")), ["Its session ended"]);
    assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-card[data-title='Try the new checkout on staging'] .st-tag")), [], "an unlocked Waiting card names no one");
    // Each card carries what a later move needs: its project, its board column and its exact title.
    assert.deepEqual(await page.eval(`(() => { const c = document.querySelector('.pv-todo .pv-card[data-project="web-shop"]'); return [c.dataset.project, c.dataset.column, c.dataset.title]; })()`), ["web-shop", "Todo", "Coupon field"]);
    assert.equal(await page.eval<string>(`document.querySelector('.pv-waiting .pv-card[data-title="Order summary beside the cart"]').dataset.column`), "Doing", "a card risen keeps its board column");
    // Board text is text: the markup in a card's title is shown, never run, and no link leaves the desk.
    assert.ok((await page.eval<string[]>(texts(".pv-todo .pv-card"))).includes('<img src=x onerror="window.pwned=1"> & <b>bold</b>'));
    assert.deepEqual(await page.eval("[document.querySelectorAll('.pv-card[data-title*=onerror] :is(img, b, a)').length, window.pwned ?? null]"), [0, null]);
    // Its detail too: the title and its file link shown as text.
    await page.eval("document.querySelector('.pv-card[data-title*=onerror] .pv-t > span').click()");
    await page.waitFor("document.querySelector('.pv-detail h2')");
    assert.equal(await page.eval<string>("document.querySelector('.pv-detail h2').textContent"), '<img src=x onerror="window.pwned=1"> & <b>bold</b>');
    assert.equal(await page.eval<string>("document.querySelector('.pv-detail .pvd-note .st-tag.link').textContent"), "<script>alert(1)</script>.md");
    assert.deepEqual(await page.eval("[document.querySelectorAll('.pv-detail :is(img, b, script)').length, window.pwned ?? null]"), [0, null]);
    await page.press("Escape");
    await page.waitFor("!document.querySelector('.pv-detail')");
    // Projects not on the board, in one line above: no board yet with its session, or why it cannot be read.
    const off = await page.eval<string[]>(texts(".pv-off-p"));
    assert.match(off[0] ?? "", /^data-pipeline\s*no board yet\s*nightly import retries\s*Working$/);
    assert.match(off[1] ?? "", /^infra\s*its board can't be read: board\.md line 3: unknown column "Blocked"/);
  });

  it("shares one multi-select filter across Desk, Projects and History, kept on this device until All clears it", async () => {
    const page = await openProjects();
    assert.deepEqual(await page.eval<string[]>(texts("#projects button")), ["All", "data-pipeline", "docs-site", "infra", "invoices-api", "web-shop"], "every project with a board or a session, the same in every tab");
    await toggle(page, "invoices-api");
    await toggle(page, "data-pipeline");
    assert.deepEqual(await page.eval<string[]>(chosen), ["data-pipeline", "invoices-api"]);
    assert.deepEqual(await page.eval<string[]>(projectsIn("todo")), ["invoices-api"], "only the projects chosen");
    await page.click("#views button", "Desk");
    await page.waitFor("document.querySelector('.col-sessions')");
    assert.deepEqual((await page.eval<string[]>(texts(".scard .sname b"))).sort(), ["VAT rounding", "nightly import retries"], "the desk shows the same projects");
    await page.click("#views button", "History");
    await page.waitFor("document.querySelector('.hitem')");
    assert.ok((await page.eval<string[]>(texts(".hitem .meta"))).every((t) => t.includes("invoices-api") || t.includes("data-pipeline")), "and History too");
    // Kept on this device: a reload shows the same choice.
    assert.deepEqual(JSON.parse(await page.eval<string>(`localStorage.getItem('${KEY}')`)), ["invoices-api", "data-pipeline"]);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    assert.deepEqual(await page.eval<string[]>(chosen), ["data-pipeline", "invoices-api"]);
    await toggle(page, "data-pipeline");
    assert.deepEqual(await page.eval<string[]>(chosen), ["invoices-api"], "each project toggles on its own");
    await page.click("#projects button", "All");
    await page.waitFor(`${chosen}.join() === ''`);
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null, "All clears the choice");
  });

  it("with projects chosen, heads each with its main checkout, folder and sessions, and shows every detail of its cards", async () => {
    const page = await openProjects();
    await toggle(page, "web-shop");
    await toggle(page, "invoices-api");
    await page.waitFor("document.querySelectorAll('.pv-ph').length === 2");
    const shop = await page.eval<string[]>(texts(".pv-ph[data-key='ph-web-shop'] .pv-ph-2 > *"));
    assert.deepEqual(shop, ["main", "/home/demo/Projects/web-shop", "3 not pushed"]);
    assert.match(await page.eval<string>("document.querySelector('.pv-ph[data-key=\"ph-web-shop\"] .pv-ph-1').textContent"), /^web-shop\s*board updated (just now|\d+ min ago)$/);
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ph[data-key='ph-web-shop'] .pv-ses")), ["checkout redesignNeeds you", "payment webhooksWorking"]);
    assert.equal(await page.eval<boolean>("!document.querySelector('.pv-ph[data-key=\"ph-invoices-api\"] .pv-ph-2')"), true, "no scan of it: no branch nor folder, never a guessed one");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ph[data-key='ph-invoices-api'] .pv-ses")), ["VAT roundingNeeds you"]);
    assert.equal(await page.eval<boolean>("!document.querySelector('.pv-off')"), true, "the headers say what the line above said");
    // The agents of each session at work under the card it holds; none under a card of a session the desk does not know.
    const agentsOf = (title: string) => `[...document.querySelectorAll('.pv-doing .pv-card[data-title="${title}"] .pv-agents .agoal')].map((e) => e.textContent)`;
    assert.ok((await page.eval<string[]>(agentsOf("Stripe webhooks"))).includes("Partial refunds"));
    assert.deepEqual(await page.eval<string[]>(agentsOf("Cart rebase on the new summary")), []);
    assert.equal(await page.eval<number>("document.querySelectorAll('.pv-waiting .pv-s.cut').length"), 0, "what each waits for, whole");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-done .pv-g[data-key='g-web-shop'] .pv-card")), ["Price formatting per locale", "Remove the old cart drawer (4f2a9c1)"], "Done complete, latest first");
    assert.deepEqual(await page.eval<string[]>(texts(".pv-ch")), ["Waiting on you · 4", "In progress · 2", "To do · 5", "Done · 4"]);
  });

  it("folds a project in every column at once, what waits on the developer too, its Waiting on you line counting it, and unfolds it from a line", async () => {
    // invoices-api waits on the developer with a question and a review on its card, and a Waiting card; docs-site, without its Waiting card, with nothing.
    const docs = path.join(root, "docs-site", "board.md");
    fs.writeFileSync(docs, DOCS_BOARD.replace("## Waiting\n- New logo in the header\n  waits: the designer's SVG files\n\n", ""));
    const review = store.publishReview({ sessionId: "demo-iva", title: "Rounding examples", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
    try {
      const page = await openProjects();
      await page.waitFor("!document.querySelector('.pv-waiting .pv-g[data-key=\"g-docs-site\"]') && document.querySelector('.pv-card[data-title=\"Per-line VAT rounding\"] .rv-sline')?.textContent.includes('Rounding examples')");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g.folded').length"), 0, "unfolded on a computer");
      await page.click(".pv-waiting .pv-g[data-key='n-invoices-api'] .pv-gl");
      await page.waitFor("document.querySelectorAll('.pv-g.folded').length === 4");
      assert.ok(await page.eval<boolean>("[...document.querySelectorAll('.pv-g.folded')].every((g) => g.dataset.key.slice(2) === 'invoices-api')"), "in every column, that project only");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-g[data-key$='-invoices-api'] .pv-fold-t")), ["Per-line VAT rounding", "Credit notes rounding", "One invoice series per year · PDF footer with the VAT breakdown", "Migration 0041: each line stores its VAT rate"], "one line in each: what it holds of the project");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"] .pv-card').length"), 0, "its question, review and Waiting card fold with the rest");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-g[data-key$='-invoices-api'] .pv-wait-n")), ["11 waiting on you"], "once, the cards that need the developer counted");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-g[data-key='n-invoices-api'] .pv-wait-n [aria-hidden]")), ["1"], "on its line in Waiting on you, as a number named for a screen reader");
      await page.click(".pv-doing .pv-g[data-key='g-docs-site'] .pv-gl");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key=\"g-docs-site\"].folded').length === 3");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key=\"g-docs-site\"] .pv-wait-n').length"), 0, "nothing waiting, nothing counted");
      await page.click(".pv-done .pv-g[data-key='g-invoices-api'] .pv-fold");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"].folded').length === 0");
      assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('.pv-waiting .pv-g[data-key$=\"-invoices-api\"] > .pv-card')].map((c) => c.dataset.title)"), ["Per-line VAT rounding", "Credit notes rounding"], "unfolded, all of it again");
    } finally {
      store.closeReview(review.id);
      fs.writeFileSync(docs, DOCS_BOARD);
    }
  });

  it("folds every project on a phone, its columns one under another, each line in Waiting on you counting the cards that need the developer", async () => {
    // Two questions asked together by a session of a project with no board: a dotted card of its own.
    const group = (index: number) => ({ id: "pipe-together", index, size: 2 });
    const asked = [0, 1].map((i) => store.ask({ sessionId: "demo-pipe", kind: "question", group: group(i), text: `Together ${i}?`, options: ["Yes", "No"] }));
    try {
      const page = await openProjects(true);
      await page.waitFor("document.querySelector('.pv-waiting .pv-g[data-key=\"n-data-pipeline\"]')");
      const groups = await page.eval<number>("document.querySelectorAll('.pv-g').length");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g.folded').length"), groups, "folded by default on a phone");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-card').length"), 0, "no card shown, what waits on the developer neither");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-g .pv-wait-n [aria-hidden]")), ["1", "2", "1"], "invoices-api (the oldest question's project), web-shop (its card and a dotted one) and data-pipeline count theirs; docs-site's Waiting card waits on something else");
      assert.deepEqual(await page.eval<string[]>(texts(".pv-waiting .pv-ch")), ["Waiting on you · 5"]);
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-doing .pv-wait-n, .pv-todo .pv-wait-n, .pv-done .pv-wait-n').length"), 0, "in Waiting on you only, once per project");
      const lefts = await page.eval<number[]>("[...document.querySelectorAll('.pv-col')].map((c) => Math.round(c.getBoundingClientRect().left))");
      assert.equal(new Set(lefts).size, 1, "the columns stacked");
      await page.eval("document.querySelector(\".pv-todo .pv-g[data-key='g-web-shop'] .pv-fold\").scrollIntoView({ block: 'center' })");
      await page.tap(".pv-todo .pv-g[data-key='g-web-shop'] .pv-fold");
      await page.waitFor("document.querySelectorAll('.pv-g[data-key$=\"-web-shop\"].folded').length === 0");
      assert.ok((await page.eval<string[]>(texts(".pv-todo .pv-g[data-key='g-web-shop'] .pv-card"))).includes("Saved cards"), "unfolded everywhere by one tap");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-waiting .pv-g[data-key=\"n-web-shop\"] > .pv-card').length"), 2, "its cards that need the developer with it");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-g[data-key$=\"-invoices-api\"].folded').length"), 4, "the others stay folded");
    } finally {
      for (const q of asked) store.dismiss(q.id);
    }
  });

  it("ranks the projects by their open questions, the oldest first, before any review round not opened, however old; opened, it waits at their pace", async () => {
    // Rounds call the developer from review-alerts.json's time on: two days back, the round of a day ago does.
    const alerts = fs.readFileSync(store.paths.reviewAlerts, "utf8");
    let review: Review | undefined;
    try {
      fs.writeFileSync(store.paths.reviewAlerts, JSON.stringify({ since: new Date(Date.now() - 48 * 60 * 60_000).toISOString() }));
      const earlier = new Store(store.paths.home, () => new Date(Date.now() - 24 * 60 * 60_000));
      review = earlier.publishReview({ sessionId: "demo-pipe", title: "Import retry policies", html: "<!doctype html><html><head><title>r</title></head><body><p>a</p></body></html>" });
      const page = await openProjects();
      const dotted = `document.querySelector('.pv-card[data-key="nc-demo-pipe"]')`;
      await page.waitFor(`${dotted}?.querySelector('.rv-sline')`);
      // A round of a day ago, older than every question, still ranks after them: a question is the next thing to do.
      assert.deepEqual(await page.eval<string[]>(projectsIn("waiting")), ["invoices-api", "web-shop", "data-pipeline", "invoices-api", "web-shop", "docs-site"], "what needs the developer now, questions first, then the board's Waiting cards");
      assert.deepEqual(await page.eval<string[]>(cardsIn("n-")), ["Per-line VAT rounding", "Order summary beside the cart", "nc-demo-landing", "nc-demo-pipe"], "a session's card by what it needs most: a question before a round");
      for (const column of ["todo", "done"]) assert.deepEqual(await page.eval<string[]>(projectsIn(column)), ["invoices-api", "web-shop", "docs-site"], column);
      // Opened, it waits at the developer's pace: the line stays in its card, nothing raised.
      store.markReviewOpened(review.id);
      await page.waitFor(`${dotted}?.closest('.pv-col').dataset.column === 'Doing'`);
      assert.match(await page.eval<string>(`${dotted}.querySelector('.rv-sline').textContent`), /^ReviewImport retry policies/, "its line stays in its card");
    } finally {
      if (review) store.closeReview(review.id);
      fs.writeFileSync(store.paths.reviewAlerts, alerts);
    }
  });

  it("adds the project of a question that arrives to the projects chosen, keeping them", async () => {
    const page = await openProjects();
    await toggle(page, "docs-site");
    const asked = store.ask({ sessionId: "demo-pipe", kind: "question", text: "Retry the import at once?" });
    try {
      await page.waitFor("document.getElementById('arrival')?.matches(':popover-open') && document.getElementById('arrival').textContent.includes('Retry the import at once?')");
      await page.click("#arrival .arr-go");
      await page.waitFor(`${chosen}.join() === 'data-pipeline,docs-site'`);
      assert.ok((await page.eval<string>("document.querySelector('.next:not([data-leaving])').textContent")).includes("Retry the import at once?"), "shown in Needs you");
      assert.deepEqual(JSON.parse(await page.eval<string>(`localStorage.getItem('${KEY}')`)).sort(), ["data-pipeline", "docs-site"]);
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("never hides what waits on the developer in a project not chosen: the pill and title count it, Needs you says it and leads to it", async () => {
    const page = await openProjects();
    await page.click("#views button", "Desk");
    await page.waitFor("document.querySelector('.next')");
    const [pill, title] = await page.eval<[string, string]>(counted);
    await toggle(page, "docs-site");
    await page.waitFor("!document.querySelector('.next')");
    assert.deepEqual(await page.eval<[string, string]>(counted), [pill, title], "the same count with only docs-site shown, which asks nothing");
    const n = Number(/\d+/.exec(pill)?.[0]);
    assert.ok(n > 0, pill);
    assert.equal(await page.eval<string>("document.querySelector('.col-needs .col-body .empty .elsewhere')?.textContent ?? ''"), `+${n} in other projects`, "said in the body, as its empty state");
    assert.equal(await page.eval<number>("document.querySelectorAll('.col-needs .col-head .count, .col-needs .col-head .elsewhere, .col-needs [data-key=allclear]').length"), 0, "no count, nor all-clear, for what the column does not list");
    await page.click(".col-needs .elsewhere");
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    assert.match(await page.eval<string>("document.querySelector('.next:not([data-leaving])').textContent"), /VAT be rounded per line/, "the oldest, its project chosen with the others");
  });

  it("counts in Needs you what it lists, and beside it how much more waits in projects not chosen", async () => {
    const page = await openProjects();
    await page.click("#views button", "Desk");
    await page.waitFor("document.querySelector('.next')");
    const n = Number(/\d+/.exec((await page.eval<[string, string]>(counted))[0])?.[0]);
    await toggle(page, "web-shop");
    await page.waitFor("document.querySelector('.col-needs .col-head .elsewhere')");
    const listed = Number(await page.eval<string>("document.querySelector('.col-needs .col-head .count').textContent"));
    const more = Number(/\d+/.exec(await page.eval<string>("document.querySelector('.col-needs .col-head .elsewhere').textContent"))?.[0]);
    assert.ok(listed > 0 && more > 0, `${listed} listed, ${more} elsewhere`);
    assert.equal(listed + more, n, "together, what the pill counts");
  });

  it("leads the pill and a tapped notification to what waits in a project not chosen, its project chosen", async () => {
    const page = await openProjects();
    await page.click("#views button", "Desk");
    await toggle(page, "docs-site");
    await page.waitFor("document.querySelector('.col-needs .empty .elsewhere')");
    await page.click("#needs-pill");
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    await page.waitFor("document.querySelector('.next:not([data-leaving])')?.textContent.includes('VAT be rounded per line')");
    await toggle(page, "invoices-api");
    await page.waitFor("document.querySelector('.col-needs .empty .elsewhere')");
    await page.eval(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { show: "needs" } }))`);
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    await page.waitFor("document.querySelector('.next:not([data-leaving])')?.textContent.includes('VAT be rounded per line')");
  });

  it("shows on the desk a question seen in the panel of a session of a project not chosen, its project chosen", async () => {
    const page = await openProjects();
    await page.click("#views button", "Desk");
    await toggle(page, "docs-site");
    await page.eval(`location.hash = "#s=demo-iva"`);
    await page.waitFor("document.getElementById('session').open");
    await page.click("#session .ptab", "Conversation");
    await page.waitFor("[...document.querySelectorAll('#session button.linkish')].some((b) => b.textContent === 'See it on the desk')");
    await page.click("#session button.linkish", "See it on the desk");
    await page.waitFor(`${chosen}.join() === 'docs-site,invoices-api'`);
    await page.waitFor("!document.getElementById('session').open && document.querySelector('.next:not([data-leaving])')?.textContent.includes('VAT be rounded per line')");
    await page.eval(`location.hash = ""`);
  });

  it("tells of a question of a project not chosen, reminds of it, and its notification shows it, its project chosen", async () => {
    const page = await noticing();
    await toggle(page, "docs-site");
    const earlier = new Store(store.paths.home, () => new Date(Date.now() - 20 * 60_000));
    const asked = earlier.ask({ sessionId: "demo-pipe", kind: "question", text: "Skip the broken rows?" });
    try {
      await page.waitFor("notes.some((n) => n.t.startsWith('New question')) && notes.some((n) => n.t.startsWith('Still waiting for you'))");
      assert.match(await page.eval<string>(counted + "[1]"), /^\(\d+\) /);
      await page.eval("notes.find((n) => n.t.startsWith('Still waiting for you')).onclick()");
      await page.waitFor(`${chosen}.join() === 'data-pipeline,docs-site'`);
      await page.waitFor("document.querySelector('.next:not([data-leaving])')?.textContent.includes('Skip the broken rows?')");
    } finally {
      store.dismiss(asked.id);
    }
  });

  it("drops a choice kept on this device that it cannot read, and says so", async () => {
    const page = await open();
    await page.eval(`localStorage.setItem('${KEY}', '{"web-shop"')`);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.waitFor("(document.querySelector('#strip .status-line.bad .status-text')?.textContent ?? '').includes('the projects chosen on this device are unreadable, dropped')");
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null);
    assert.deepEqual(await page.eval<string[]>(chosen), [""], "All: every project shown");
    assert.equal(page.errors.splice(0).filter((e) => !e.includes("the projects chosen on this device are unreadable")).length, 0);
    await page.eval(`localStorage.setItem('${KEY}', '{"not": "a list"}')`);
    await page.goto(base + "/");
    await page.waitFor(DRAWN);
    await page.waitFor("(document.querySelector('#strip .status-line.bad .status-text')?.textContent ?? '').includes('are not a list of names, dropped')");
    assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null);
    assert.equal(page.errors.splice(0).filter((e) => !e.includes("the projects chosen on this device are not a list of names")).length, 0);
  });
});
