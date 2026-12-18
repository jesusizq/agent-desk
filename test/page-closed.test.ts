// The page in a real headless Chrome, over the demo store and the boards of the Projects mock: closing a
// project from its header's menu, and the filter's Closed entry with the list that reopens one.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { closeProject, reopenProject } from "../src/server/closed-projects.ts";
import { Store } from "../src/store/store.ts";
import { pushedKeys } from "../src/web/review-rules.js";
import { DOCS_BOARD, INFRA_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import type { Page } from "./browser.ts";
import { tempHome } from "./helpers.ts";
import { chooseOnPhone, DRAWN, FILTER, FILTER_LIST, OFF_SCALE, openFilter, ownDesk, ownPhone, pages, QUIET_OUT_OF_REACH, setupPage, SKIP, STILL } from "./page-harness.ts";

const KEY = "agent-desk:projects";
/** The texts of what a selector finds, as an expression for page.eval. */
const texts = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
/** The projects the filter offers, and those chosen in it ("" is All). */
const OFFERED = `[...document.querySelectorAll('#projects button')].map((b) => b.dataset.key).filter(Boolean)`;
const CHOSEN = `[...document.querySelectorAll('#projects button[aria-pressed="true"]')].map((b) => b.dataset.key)`;
/** The projects with cards on the board, in any column. */
const ON_BOARD = `[...new Set([...document.querySelectorAll('.pv-col .pv-g')].map((g) => g.dataset.key.slice(2)))].sort()`;
/** The filter's last entry as it reads, or null while no project is closed. */
const CLOSED_ENTRY = `(document.getElementById('closed').hidden ? null : document.getElementById('closed-button').textContent)`;
const LIST_OPEN = `!document.getElementById('closed-menu').hidden`;
/** What the window's title counts: everything that waits on the developer, in every project. */
const COUNTED = "Number(/^\\((\\d+)\\) /.exec(document.title)?.[1] ?? 0)";
const MENU = "document.querySelector('.pv-ph .menu')";
/** Close project in the open menu, the rows of that menu as they read, and whether the item waits for its confirming click. */
const ITEM = "document.querySelector('.pv-ph .menu-item[data-key=close]')";
const ROWS = "[...document.querySelectorAll('.pv-ph .menu > *')].map((e) => e.innerText.trim())";
const ARMED = "!!document.querySelector('.pv-ph .menu-item[data-key=close].armed')";
/** What holds the focus, as its class and the words it shows say. */
const FOCUSED = "document.activeElement.className + ' | ' + (document.activeElement.innerText.trim() || document.activeElement.getAttribute('aria-label'))";
/** A project name as a session could give it: shown as text, never as markup. */
const WEEK_AGO = new Date(Date.now() - 7 * 24 * 3_600_000);
/** Enter on the focused button, as a keyboard gives it: its key down carries the character that presses a button. */
async function enter(page: Page): Promise<void> {
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
}
const HOSTILE = '<img src=x onerror="window.pwned=1"> & <b>co</b>';

/** Chooses a project in the filter, its header drawn. */
async function choose(page: Page, name: string): Promise<void> {
  await page.eval(`document.querySelector('#projects button[data-key="${name}"]').click()`);
  await page.waitFor(`document.querySelector('.pv-ph[data-key="ph-${name}"]') && ${STILL}`);
}
/** The menu of the one chosen project's header, open and done coming in. */
async function openMenu(page: Page): Promise<void> {
  await page.click(".pv-ph .more");
  await page.waitFor(`${MENU} && ${STILL}`);
}
/** Close project of the open menu, and the click that confirms it. */
async function closeFromMenu(page: Page): Promise<void> {
  await page.click(".pv-ph .menu-item[data-key=close]");
  await page.waitFor(ARMED);
  // Within the 3 s it asks: page.click would first wait for its countdown bar to stop moving.
  await page.eval(`${ITEM}.click()`);
}
/** Every session ended: any project can be closed. */
const endAll = (own: Store) => {
  for (const s of own.listSessions()) own.updateSession(s.id, (x) => ({ ...x, state: "ended", endedAt: new Date().toISOString() }));
};
/** A page behind another window, the only time it raises notifications: `raised` holds their titles, `badges` what the app's icon was set to. */
const BEHIND = `Object.defineProperty(document, "hidden", { get: () => true });
  window.raised = [];
  window.Notification = class { static permission = "granted"; constructor(t) { raised.push(t); } };
  window.badges = []; navigator.setAppBadge = async (n) => { badges.push(n); }; navigator.clearAppBadge = async () => { badges.push(0); };`;
const REVIEW = "<!doctype html><title>Proposals</title><p>one</p>";
/** The invoices' only session ended, its question still open: a project that can be closed while something waits in it. */
const endInvoices = (own: Store) => void own.updateSession("demo-iva", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));

describe("page: closing a project", SKIP, () => {
  // The pages share one profile: what a test chose, a failed one included, must not reach the next.
  afterEach(async () => {
    const page = pages.at(-1);
    if (page) await page.eval(`localStorage.removeItem('${KEY}')`);
  });
  setupPage();
  let saved: string | undefined;
  before(() => {
    saved = process.env.AGENT_DESK_BOARDS;
    const root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD });
    // The docs' board last changed a week ago: a test closes it days ago, and a board written since would open it again.
    fs.utimesSync(path.join(root, "docs-site", "board.md"), WEEK_AGO, WEEK_AGO);
    process.env.AGENT_DESK_BOARDS = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  it("opens the menu of a chosen project's header on its one item, kept through a redraw, and closes it as a header's menu", () =>
    ownDesk(async (page, own) => {
      assert.equal(await page.eval<number>("document.querySelectorAll('.more').length"), 0, "no menu with every project in view: there is no header");
      await choose(page, "docs-site");
      const more = "document.querySelector('.pv-ph .more')";
      assert.deepEqual(await page.eval<(string | null)[]>(`['aria-label', 'title', 'aria-expanded'].map((a) => ${more}.getAttribute(a))`), ["More for docs-site", "More for docs-site", "false"]);
      assert.equal(await page.eval<boolean>(`!${MENU}`), true, "closed until asked for");
      await openMenu(page);
      assert.equal(await page.eval<string>(`${more}.getAttribute('aria-expanded')`), "true");
      assert.deepEqual(await page.eval<string[]>(ROWS), ["Project note", "Edit file", "Close project"], "its items: its project note, «Edit file» of its board, then Close project");
      assert.equal(await page.eval<boolean>(`(() => { const m = ${MENU}.getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && Math.round(m.top - ${more}.getBoundingClientRect().bottom) === 6; })()`), true, "under its button as a header's menu is, inside the window");
      // A redraw at a change of the desk keeps the menu, the same element with its focus.
      await page.eval(`(${MENU}.querySelector('.menu-item:last-child').focus(), ${MENU}.kept = true)`);
      own.upsertSession({ id: "demo-pipe", provider: "Test", project: { name: "data-pipeline", dir: "/home/demo/Projects/data-pipeline" }, title: "nightly import", state: "working" });
      await page.waitFor(`${OFFERED}.includes('data-pipeline')`);
      assert.deepEqual(await page.eval<[boolean, string]>(`[${MENU}?.kept === true, ${FOCUSED}]`), [true, "menu-item danger arm | Close project"]);
      await page.press("Escape");
      await page.waitFor(`!${MENU}`);
      assert.equal(await page.eval<boolean>(`document.activeElement === ${more}`), true, "Escape gives the focus back to its button");
      await openMenu(page);
      await page.click(".pv-ch");
      await page.waitFor(`!${MENU}`);
      assert.equal(await page.eval<string>(`${more}.getAttribute('aria-expanded')`), "false", "a click anywhere else closes it");
      await openMenu(page);
      await page.click(".pv-ph .more");
      await page.waitFor(`!${MENU}`);
      // Left open on a header that goes, it is not open on the header that comes back.
      await openMenu(page);
      await page.eval(`document.querySelector('#projects button[data-key=""]').click()`);
      await page.waitFor("document.querySelectorAll('.pv-ph').length === 0");
      await choose(page, "docs-site");
      assert.equal(await page.eval<boolean>(`!${MENU}`), true);
    }));

  it("closes a project at the second click on Close project, which then leaves the filter, the columns and the counts, the filter back on All", () =>
    ownDesk(async (page, own) => {
      const before = await page.eval<{ title: number; heads: string[] }>(`({ title: ${COUNTED}, heads: ${texts(".pv-ch")} })`);
      assert.deepEqual(before, { title: 4, heads: ["Waiting on you · 5", "In progress · 3", "To do · 8+Add", "Done · 5"] });
      assert.deepEqual(await page.eval<string[]>(OFFERED), ["docs-site", "infra", "invoices-api", "web-shop"]);
      await choose(page, "invoices-api");
      await openMenu(page);
      await page.click(".pv-ph .menu-item[data-key=close]");
      await page.waitFor(ARMED);
      assert.deepEqual(await page.eval<[string[], string | null, string]>(`[${ROWS}, ${ITEM}.getAttribute('aria-label'), ${FOCUSED}]`), [["Start a session here", "Project note", "Edit file", "Close project?"], "Close project?", "menu-item danger arm armed | Close project?"], "the first click only asks, in the item's place, the focus kept on it");
      assert.deepEqual(own.closedProjects([]), [], "the first click closes nothing");
      // Left alone, it lapses as every control that asks for a second click: the menu stays, its item itself again.
      await page.waitFor(`${ITEM} && !${ARMED}`);
      assert.deepEqual(await page.eval<[string[], string]>(`[${ROWS}, ${FOCUSED}]`), [["Start a session here", "Project note", "Edit file", "Close project"], "menu-item danger arm | Close project"]);
      assert.deepEqual(own.closedProjects([]), [], "nor does letting it lapse");
      // A click elsewhere closes the menu and takes the question back: opened again within its 3 s, the item asks afresh.
      const armedAt = Date.now();
      await page.click(".pv-ph .menu-item[data-key=close]");
      await page.waitFor(ARMED);
      await page.click(".pv-ch");
      await page.waitFor(`!${MENU}`);
      await openMenu(page);
      assert.deepEqual(await page.eval<[string[], boolean]>(`[${ROWS}, ${ARMED}]`), [["Start a session here", "Project note", "Edit file", "Close project"], false], "one click on it would not close the project");
      assert.ok(Date.now() - armedAt < 3000, "taken back by the click elsewhere, before its 3 s ran out");
      assert.deepEqual(own.closedProjects([]), []);
      await closeFromMenu(page);
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 1' && ${STILL}`);
      assert.deepEqual(own.closedProjects([]).map((p) => p.name), ["invoices-api"]);
      assert.deepEqual(await page.eval<string[]>(OFFERED), ["docs-site", "infra", "web-shop"], "out of the filter");
      assert.deepEqual(await page.eval<string[]>(CHOSEN), [""], "the filter back on All");
      assert.equal(await page.eval<string | null>(`localStorage.getItem('${KEY}')`), null, "nor kept as chosen on this device");
      assert.deepEqual(await page.eval<string[]>(ON_BOARD), ["docs-site", "web-shop"], "out of every column");
      assert.equal(await page.eval<number>("document.querySelectorAll('.pv-ph, .pv-ph .menu').length"), 0, "its header gone with it");
      assert.deepEqual(await page.eval<{ title: number; heads: string[] }>(`({ title: ${COUNTED}, heads: ${texts(".pv-ch")} })`), { title: 3, heads: ["Waiting on you · 3", "In progress · 3", "To do · 6+Add", "Done · 3"] }, "out of the counts: its question, and its cards");
      assert.equal(await page.eval<boolean>("!document.querySelector('.pv-ch .elsewhere')"), true, "nor counted as waiting in another project");
      assert.equal(await page.eval<boolean>("!document.body.textContent.includes('Should VAT be rounded')"), true, "its question is on no card");
      assert.equal(await page.eval<string>(FOCUSED), " | All", "the focus on the filter's choice, not lost with the header");
    }, endInvoices));

  it("shows Close project disabled, with why, while a session of the project runs", () =>
    ownDesk(async (page, own) => {
      for (const [project, why] of [["invoices-api", "1 session is running"], ["web-shop", "2 sessions are running"]] as const) {
        await choose(page, project);
        await openMenu(page);
        assert.deepEqual(await page.eval<[string[], boolean, string]>(`[${texts(".pv-ph .menu-item > *")}, ${MENU}.querySelector('.menu-item[data-key=close]').disabled, ${MENU}.querySelector('.menu-item[data-key=close]').firstChild.textContent]`), [[why], true, "Close project"], project);
        await page.click(".pv-ph .menu-item[data-key=close]");
        await page.click(".pv-ph .menu-item[data-key=close] small");
        assert.equal(await page.eval<boolean>(`!!${MENU} && !${ARMED}`), true, "a click on it asks nothing");
        await page.eval(`document.querySelector('#projects button[data-key="${project}"]').click()`);
        await page.waitFor("document.querySelectorAll('.pv-ph').length === 0");
      }
      assert.deepEqual(own.closedProjects([]), []);
      // Its session ended, the item is there to take, with no reload.
      await choose(page, "invoices-api");
      await openMenu(page);
      endInvoices(own);
      await page.waitFor(`${MENU}.querySelector('.menu-item[data-key=close]:not([disabled])')`);
      assert.deepEqual(await page.eval<string[]>(ROWS), ["Start a session here", "Project note", "Edit file", "Close project"]);
    }));

  it("says under the project's header why the desk refused to close it, and keeps it on the board", () =>
    ownDesk(async (page, own) => {
      await choose(page, "docs-site");
      // A session started in it since the page drew its menu: the desk refuses, whatever the page showed.
      await page.eval(`(() => { const real = window.fetch.bind(window); window.fetch = (url, init) => (String(url) === '/api/state' || String(url).startsWith('/api/events') ? new Promise(() => {}) : real(url, init)); })()`);
      await openMenu(page);
      own.upsertSession({ id: "demo-docs", provider: "Test", project: { name: "docs-site", dir: "/home/demo/Projects/docs-site" }, title: "search ranking", state: "working" });
      await closeFromMenu(page);
      await page.waitFor("document.querySelector('.pv-ph + .said-note')");
      assert.equal(await page.eval<string>("document.querySelector('.pv-ph + .said-note').textContent"), 'project "docs-site" stays open: 1 session of it is running; close it once none runs');
      assert.deepEqual(own.closedProjects([]), []);
      assert.equal(await page.eval<boolean>(`!!document.querySelector('.pv-ph[data-key="ph-docs-site"]') && !${MENU}`), true, "still on the board, its menu closed");
      assert.deepEqual(page.errors.splice(0), [`Failed to load resource: the server responded with a status of 409 (Conflict) ${await page.eval<string>("location.origin")}/api/projects/docs-site/close`]);
    }));

  it("lists the closed projects from the filter's last entry, each with when it was closed, and reopens one from there", () =>
    ownDesk(async (page, own) => {
      assert.equal(await page.eval<string | null>(CLOSED_ENTRY), "Closed · 3");
      assert.deepEqual(await page.eval<string[]>(OFFERED), ["invoices-api", "web-shop"], "none of them in the filter");
      assert.deepEqual(await page.eval<[string | null, string | null, string]>(`(() => { const b = document.getElementById('closed-button'); return [b.getAttribute('aria-expanded'), b.getAttribute('aria-controls'), b.title]; })()`), ["false", "closed-menu", "Closed projects"]);
      assert.equal(await page.eval<boolean>(`(() => { const p = document.getElementById('projects').getBoundingClientRect(), c = document.getElementById('closed').getBoundingClientRect(); return c.left >= p.right && c.left - p.right < 16 && Math.abs(c.top - p.top) < 4; })()`), true, "right after the filter's projects, on their line");
      assert.equal(await page.eval<boolean>(LIST_OPEN), false);
      await page.click("#closed-button");
      await page.waitFor(`${LIST_OPEN} && ${STILL}`);
      assert.equal(await page.eval<string>("document.querySelector('#closed-menu .menu-h').textContent"), "Closed projects · 3");
      assert.deepEqual(await page.eval<string[][]>(`[...document.querySelectorAll('#closed-menu .closed-row')].map((r) => [r.querySelector('.pname').textContent, r.querySelector('small').textContent, r.querySelector('button').textContent, r.querySelector('button').getAttribute('aria-label')])`), [
        [HOSTILE, "closed just now", "Reopen", `Reopen ${HOSTILE}`],
        ["infra", "closed just now", "Reopen", "Reopen infra"],
        ["docs-site", "closed 3 d 2 h ago", "Reopen", "Reopen docs-site"],
      ], "the latest closed first");
      assert.deepEqual(await page.eval<[number, boolean]>("[document.querySelectorAll('#closed-menu img, #closed-menu b:not(.pname)').length, 'pwned' in window]"), [0, false], "a name is text, never markup");
      assert.equal(await page.eval<boolean>(`(() => { const m = document.getElementById('closed-menu').getBoundingClientRect(), b = document.getElementById('closed-button').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.top >= b.bottom; })()`), true, "under its entry, inside the window");
      await page.click('#closed-menu .closed-row[data-key="docs-site"] button');
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 2' && ${STILL}`);
      assert.deepEqual(own.closedProjects([]).map((p) => p.name), [HOSTILE, "infra"]);
      assert.deepEqual(await page.eval<string[]>(OFFERED), ["docs-site", "invoices-api", "web-shop"], "back in the filter");
      assert.equal((await page.eval<string[]>(ON_BOARD)).includes("docs-site"), true, "and on the board");
      assert.deepEqual(await page.eval<[boolean, string[], string]>(`[${LIST_OPEN}, ${texts("#closed-menu .closed-row .pname")}, ${FOCUSED}]`), [true, [HOSTILE, "infra"], "linkish | Reopen"], "the list stays open on the rest, the focus on its next Reopen");
      await page.press("Escape");
      await page.waitFor(`!${LIST_OPEN}`);
      assert.equal(await page.eval<boolean>("document.activeElement === document.getElementById('closed-button')"), true, "Escape gives the focus back to the entry");
      await page.click("#closed-button");
      await page.waitFor(`${LIST_OPEN} && ${STILL}`);
      for (const left of ["Closed · 1", null]) {
        await page.click("#closed-menu .closed-row button", "Reopen");
        await page.waitFor(`${CLOSED_ENTRY} === ${JSON.stringify(left)}`);
      }
      // The project with no board and no session on the desk has no entry in the filter, reopened or not.
      assert.deepEqual(await page.eval<[boolean, string[], string]>(`[${LIST_OPEN}, ${OFFERED}, ${FOCUSED}]`), [false, ["docs-site", "infra", "invoices-api", "web-shop"], " | All"], "none closed: no entry, its list closed, the focus on the filter's choice");
      assert.deepEqual(own.closedProjects([]), []);
    }, (own) => {
      own.upsertSession({ id: "demo-hostile", provider: "Test", project: { name: HOSTILE, dir: "/home/demo/Projects/hostile" }, title: "left long ago", state: "ended" });
      // Closed three days ago, after its board's last change; the other two now.
      own.changeClosedProjects(() => [{ name: "docs-site", closedAt: new Date(Date.now() - (3 * 24 + 2) * 3_600_000 - 60_000).toISOString() }]);
      closeProject(own, "infra");
      closeProject(own, HOSTILE);
    }));

  it("brings a closed project back by itself when a session starts in it", () =>
    ownDesk(async (page, own) => {
      assert.deepEqual(await page.eval<[string | null, string[]]>(`[${CLOSED_ENTRY}, ${OFFERED}]`), ["Closed · 1", ["infra", "invoices-api", "web-shop"]]);
      await page.click("#closed-button");
      await page.waitFor(LIST_OPEN);
      own.upsertSession({ id: "demo-docs", provider: "Test", project: { name: "docs-site", dir: "/home/demo/Projects/docs-site" }, title: "search ranking", state: "working" });
      await page.waitFor(`${CLOSED_ENTRY} === null`);
      assert.deepEqual(await page.eval<[string[], boolean]>(`[${OFFERED}, ${ON_BOARD}.includes('docs-site')]`), [["docs-site", "infra", "invoices-api", "web-shop"], true]);
      // Its list went with its entry: closed again, the entry comes back with its list shut.
      own.updateSession("demo-docs", (s) => ({ ...s, state: "ended", endedAt: new Date().toISOString() }));
      closeProject(own, "docs-site");
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 1'`);
      assert.deepEqual(await page.eval<[boolean, string | null]>(`[${LIST_OPEN}, document.getElementById('closed-button').getAttribute('aria-expanded')]`), [false, "false"]);
    }, (own) => closeProject(own, "docs-site")));

  it("says that every project is closed once none is left open, the way back in the header", () =>
    ownDesk(async (page, own) => {
      assert.deepEqual(await page.eval<[string, string | null, string[], boolean]>(`[document.querySelector('.empty').textContent, ${CLOSED_ENTRY}, ${OFFERED}, document.getElementById('projects').hidden]`), ["Every project is closed: reopen one from Closed, in the header.", "Closed · 4", [], true]);
      assert.equal(await page.eval<number>(COUNTED), 0, "nothing counted as waiting");
      await page.click("#closed-button");
      await page.waitFor(LIST_OPEN);
      await page.click('#closed-menu .closed-row[data-key="web-shop"] button');
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 3' && ${ON_BOARD}.join() === 'web-shop'`);
      assert.equal(await page.eval<boolean>("!document.querySelector('.empty')"), true);
    }, (own) => {
      for (const s of own.listSessions()) own.updateSession(s.id, (x) => ({ ...x, state: "ended", endedAt: new Date().toISOString() }));
      for (const name of new Set([...own.listSessions().map((s) => s.project.name), "docs-site", "infra"])) closeProject(own, name);
    }));

  it("offers Close project in the header of the one project left open, the filter hidden, until every project is closed", () =>
    ownDesk(async (page, own) => {
      assert.deepEqual(await page.eval<[string | null, string[], number]>(`[${CLOSED_ENTRY}, ${OFFERED}, document.querySelectorAll('.pv-ph').length]`), ["Closed · 2", ["docs-site", "infra"], 0], "two open: no header until one is chosen");
      await choose(page, "docs-site");
      await openMenu(page);
      await closeFromMenu(page);
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 3' && document.querySelector('.pv-ph[data-key="ph-infra"]') && ${STILL}`);
      assert.deepEqual(await page.eval<[boolean, string[], boolean]>(`[document.getElementById('projects').hidden, ${texts(".pv-ph .pname")}, !document.querySelector('.pv-off, .empty')]`), [true, ["infra"], true], "the one left has its header, with no filter to choose it in");
      await openMenu(page);
      assert.deepEqual(await page.eval<string[]>(ROWS), ["Close project"]);
      await closeFromMenu(page);
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 4' && document.querySelector('.empty') && ${STILL}`);
      assert.deepEqual(await page.eval<[string, number]>(`[document.querySelector('.empty').textContent, document.querySelectorAll('.pv-ph').length]`), ["Every project is closed: reopen one from Closed, in the header.", 0]);
      assert.deepEqual(own.closedProjects([]).map((p) => p.name).sort(), ["docs-site", "infra", "invoices-api", "web-shop"]);
    }, (own) => {
      endAll(own);
      closeProject(own, "web-shop");
      closeProject(own, "invoices-api");
    }));

  it("forgets a project's menu left open when another device closes the project: it does not come back open, and no Escape is spent on it", () =>
    ownDesk(async (page, own) => {
      const gone = `${CLOSED_ENTRY} === 'Closed · 4' && !document.querySelector('.pv-ph') && ${STILL}`;
      const back = `${CLOSED_ENTRY} === 'Closed · 3' && document.querySelector('.pv-ph[data-key="ph-docs-site"]') && ${STILL}`;
      // After the page's own listeners: what they made of the key.
      await page.eval("window.spent = []; document.addEventListener('keydown', (e) => e.key === 'Escape' && spent.push(e.defaultPrevented))");
      await openMenu(page);
      closeProject(own, "docs-site");
      await page.waitFor(gone);
      reopenProject(own, "docs-site");
      await page.waitFor(back);
      assert.equal(await page.eval<boolean>(`!${MENU}`), true, "its header back with no click since: its menu is not open");
      await openMenu(page);
      await page.press("Escape");
      await openMenu(page);
      closeProject(own, "docs-site");
      await page.waitFor(gone);
      await page.press("Escape");
      assert.deepEqual(await page.eval<boolean[]>("spent"), [true, false], "the first closed the menu; the second found none");
    }, (own) => {
      endAll(own);
      for (const name of ["web-shop", "invoices-api", "infra"]) closeProject(own, name);
    }));

  it("counts on the app's icon nothing that waits in a closed project", () =>
    ownDesk(async (page, own) => {
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: BEHIND });
      await page.goto(await page.eval<string>("location.href"));
      await page.waitFor(`${DRAWN} && badges.length > 0`);
      const counted = (closed: string[]) => pushedKeys(own.openQuestions(), own.listSessions(), own.listReviews(), own.reviewAlertsSince([]), closed).length;
      const [every, open] = [counted([]), counted(["invoices-api"])];
      assert.ok(open > 0 && open < every, `something waits in each: ${open} of ${every}`);
      assert.equal(await page.eval<number>("badges.at(-1)"), every);
      closeProject(own, "invoices-api");
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 1' && badges.at(-1) === ${open}`);
    }, endInvoices));

  it("tells of nothing that comes in a closed project, nor of it once the project is reopened", () =>
    ownDesk(async (page, own) => {
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `${BEHIND} localStorage.setItem("agent-desk:failures", "on");` });
      try {
        await page.goto(await page.eval<string>("location.href"));
        await page.waitFor(`${DRAWN} && ${CLOSED_ENTRY} === 'Closed · 1'`);
        for (const sessionId of ["demo-iva", "demo-pagos"]) {
          own.ask({ sessionId, kind: "question", text: "Asked just now?" });
          own.publishReview({ sessionId, title: "Proposals", html: REVIEW });
          own.addResult({ sessionId, title: "Nightly run", status: "failed", summary: "It failed." });
        }
        const told = ["Failed in web-shop › payment webhooks: Nightly run", "New question in web-shop › payment webhooks", "New review from web-shop › payment webhooks"];
        await page.waitFor(`raised.length >= ${told.length}`);
        await new Promise((r) => setTimeout(r, 600));
        assert.deepEqual(await page.eval<string[]>("[...raised].sort()"), told, "only what came in the open project");
        reopenProject(own, "invoices-api");
        await page.waitFor(`${CLOSED_ENTRY} === null && document.body.textContent.includes('Asked just now?')`);
        await new Promise((r) => setTimeout(r, 600));
        assert.deepEqual(await page.eval<string[]>("[...raised].sort()"), told, "what came while it was closed is not new when it comes back");
      } finally {
        await page.eval("localStorage.removeItem('agent-desk:failures')");
      }
    }, (own) => {
      endInvoices(own);
      closeProject(own, "invoices-api");
    }));

  it("reminds of no question left open in a closed project", () =>
    ownDesk(async (page, own) => {
      // A page behind another window, the only time it raises notifications, its 30 s tick every 200 ms.
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `const tick = window.setInterval; window.setInterval = (f, ms, ...a) => tick(f, ms === 30000 ? 200 : ms, ...a);
          Object.defineProperty(document, "hidden", { get: () => true });
          window.raised = [];
          window.Notification = class { static permission = "granted"; constructor(t) { raised.push(t); } };`,
      });
      await page.goto(await page.eval<string>("location.href"));
      await page.waitFor(`${DRAWN} && ${CLOSED_ENTRY} === 'Closed · 1'`);
      const earlier = new Store(own.paths.home, () => new Date(Date.now() - 20 * 60_000));
      earlier.ask({ sessionId: "demo-iva", kind: "question", text: "Left in the closed project?" });
      earlier.ask({ sessionId: "demo-pagos", kind: "question", text: "Still there?" });
      await page.waitFor("raised.some((t) => t.startsWith('Still waiting for you: web-shop'))");
      await new Promise((r) => setTimeout(r, 600));
      assert.deepEqual(await page.eval<string[]>("raised.filter((t) => t.startsWith('Still waiting for you'))"), ["Still waiting for you: web-shop › payment webhooks"], "only the open project's");
    }, (own) => {
      endInvoices(own);
      closeProject(own, "invoices-api");
    }));

  it("closes and reopens a project from the keyboard alone", () =>
    ownDesk(async (page, own) => {
      await choose(page, "docs-site");
      await page.eval("document.querySelector('.pv-ph .more').focus()");
      await enter(page);
      await page.waitFor(MENU);
      await page.press("Tab");
      assert.equal(await page.eval<string>(FOCUSED), "menu-item | Project note", "the menu follows its button in the Tab order");
      await page.press("Tab");
      assert.equal(await page.eval<string>(FOCUSED), "menu-item | Edit file");
      await page.press("Tab");
      assert.equal(await page.eval<string>(FOCUSED), "menu-item danger arm | Close project");
      await enter(page);
      await page.waitFor(ARMED);
      assert.equal(await page.eval<string>(FOCUSED), "menu-item danger arm armed | Close project?", "Enter asks, the focus kept on the item");
      // Escape takes the question back with the menu: opened again, the item asks afresh.
      await page.press("Escape");
      await page.waitFor(`!${MENU}`);
      assert.deepEqual([await page.eval<boolean>("document.activeElement === document.querySelector('.pv-ph .more')"), own.closedProjects([])], [true, []], "nothing closed, the focus back on its button");
      await enter(page);
      await page.waitFor(MENU);
      for (const _ of ["Project note", "Edit file", "Close project"]) await page.press("Tab");
      assert.equal(await page.eval<string>(FOCUSED), "menu-item danger arm | Close project");
      await enter(page);
      await page.waitFor(ARMED);
      await enter(page);
      await page.waitFor(`${CLOSED_ENTRY} === 'Closed · 1'`);
      assert.deepEqual(own.closedProjects([]).map((p) => p.name), ["docs-site"]);
      await page.eval("document.getElementById('closed-button').focus()");
      await enter(page);
      await page.waitFor(LIST_OPEN);
      await page.press("Tab");
      assert.equal(await page.eval<string>(FOCUSED), "linkish | Reopen", "the list follows its entry in the Tab order");
      await enter(page);
      await page.waitFor(`${CLOSED_ENTRY} === null`);
      assert.deepEqual(own.closedProjects([]), []);
    }));

  it("opens the closed projects' list to its entry's left in a window that ends before the list would", async () => {
    // Boards of its own, every one readable: a warning's words on the bell would leave the list room on its right.
    const shared = process.env.AGENT_DESK_BOARDS;
    process.env.AGENT_DESK_BOARDS = path.join(tempHome(), "boards");
    writeBoards(process.env.AGENT_DESK_BOARDS, { "web-shop": SHOP_BOARD, "docs-site": DOCS_BOARD });
    try {
      await ownDesk(
        async (page) => {
          await page.resize(720, 900);
          await page.waitFor(`document.getElementById('alerts').dataset.warnings === undefined && ${CLOSED_ENTRY} === 'Closed · 1'`);
          // No session runs: no Sessions button in the header, so the entry sits far enough right for that at the narrowest
          // computer width.
          assert.equal(await page.eval<boolean>("document.getElementById('sessions').hidden"), true);
          await page.click("#closed-button");
          await page.waitFor(`${LIST_OPEN} && ${STILL}`);
          assert.equal(await page.eval<boolean>(`(() => { const m = document.getElementById('closed-menu').getBoundingClientRect(), b = document.getElementById('closed-button').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && Math.round(m.right) === Math.round(b.right) && b.left + m.width > innerWidth; })()`), true, "inside the window, its right edge under its entry's");
        },
        (own) => {
          endAll(own);
          closeProject(own, "invoices-api");
        },
      );
    } finally {
      process.env.AGENT_DESK_BOARDS = shared;
    }
  });

  it("keeps Closed on the header's row on a phone with one project open, which has no filter", async () => {
    // Boards of its own, every one readable: a warning widens the alerts' button past what the first row holds.
    const shared = process.env.AGENT_DESK_BOARDS;
    process.env.AGENT_DESK_BOARDS = path.join(tempHome(), "boards");
    writeBoards(process.env.AGENT_DESK_BOARDS, { "web-shop": SHOP_BOARD, "docs-site": DOCS_BOARD });
    try {
      await ownPhone(async (page) => {
        const rows = `(() => { const top = (id) => Math.round(document.getElementById(id).getBoundingClientRect().top); const c = document.getElementById('closed-button').getBoundingClientRect(); return { projects: document.getElementById('projects').hidden, sameRow: Math.abs(top('closed-button') - top('theme')) < 4, whole: c.left >= document.querySelector('header.top .brand').getBoundingClientRect().right && c.right <= document.getElementById('alerts').getBoundingClientRect().left, finger: c.height >= 44 }; })()`;
        assert.deepEqual(await page.eval<[string | null, string[]]>(`[${CLOSED_ENTRY}, ${texts(".pv-ph .pname")}]`), ["Closed · 2", ["docs-site"]]);
        assert.deepEqual(await page.eval<Record<string, boolean>>(rows), { projects: true, sameRow: true, whole: true, finger: true }, "between the mark and the menus, not on a row of its own");
        assert.deepEqual(await page.eval<string[]>(OFF_SCALE), [], "in the identity's sizes and weights");
        await page.tap("#closed-button");
        await page.waitFor(`${LIST_OPEN} && ${STILL}`);
        assert.deepEqual(await page.eval<[number, number, boolean]>(`(() => { const m = document.getElementById('closed-menu').getBoundingClientRect(), h = document.querySelector('header.top').getBoundingClientRect(); return [Math.round(m.left), Math.round(innerWidth - m.right), m.top >= h.bottom]; })()`), [8, 8, true], "its list drops from the header, as wide as it");
      }, (own) => {
        endAll(own);
        for (const name of ["web-shop", "invoices-api"]) closeProject(own, name);
      });
    } finally {
      process.env.AGENT_DESK_BOARDS = shared;
    }
  });

  it("closes and reopens a project on a phone: the menu under a finger, the projects closed in the filter's list, under the open ones, as wide as the header", () =>
    ownPhone(async (page, own) => {
      await openFilter(page);
      assert.deepEqual(await page.eval<string[]>(`[...${FILTER_LIST}.children].map((e) => e.dataset.key ?? e.textContent)`), ["", "docs-site", "infra", "invoices-api", "web-shop"], "no word of closed projects while there are none");
      await page.tap(FILTER);
      await page.waitFor(`!${FILTER_LIST}`);
      await chooseOnPhone(page, "docs-site");
      await page.waitFor(`document.querySelector('.pv-ph[data-key="ph-docs-site"]') && ${STILL}`);
      assert.deepEqual(await page.eval<[boolean, boolean]>("(() => { const r = document.querySelector('.pv-ph .more').getBoundingClientRect(); return [r.width >= 44, r.height >= 44]; })()"), [true, true], "a button a finger takes");
      await page.tap(".pv-ph .more");
      await page.waitFor(`${MENU} && ${STILL}`);
      assert.equal(await page.eval<boolean>(`(() => { const m = ${MENU}.getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth; })()`), true, "inside the screen");
      assert.equal(await page.eval<boolean>(`${ITEM}.getBoundingClientRect().height >= 44`), true, "its item too, which both taps land on");
      await page.tap(".pv-ph .menu-item[data-key=close]");
      await page.waitFor(ARMED);
      assert.deepEqual(await page.eval<string[]>(OFF_SCALE), [], "in the identity's sizes and weights");
      assert.deepEqual(own.closedProjects([]), [], "one tap only asks");
      await page.tap(".pv-ph .menu-item[data-key=close]");
      await page.waitFor(`!document.querySelector('.pv-ph') && ${STILL}`);
      assert.deepEqual(own.closedProjects([]).map((p) => p.name), ["docs-site"]);
      assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('${FILTER}')`), true, "its header gone, the focus goes to the filter");
      assert.equal(await page.eval<string | null>(CLOSED_ENTRY), null, "no entry of its own beside the filter");
      await openFilter(page);
      assert.deepEqual(await page.eval<string[]>(`[...${FILTER_LIST}.children].map((e) => e.innerText.trim().replace(/\\s+/g, ' '))`), ["All projects", "infra", "invoices-api", "web-shop", "Closed projects · 1", "docs-site closed just now Reopen"], "under the open ones");
      assert.deepEqual(await page.eval<[number, number, boolean]>(`(() => { const m = ${FILTER_LIST}.getBoundingClientRect(), h = document.querySelector('header.top').getBoundingClientRect(); return [Math.round(m.left), Math.round(innerWidth - m.right), m.top >= h.bottom]; })()`), [8, 8, true], "it drops from the header, as wide as it");
      assert.deepEqual(await page.eval<string[]>(OFF_SCALE), [], "in the identity's sizes and weights");
      assert.deepEqual(await page.eval<string[]>(QUIET_OUT_OF_REACH), [], "a finger lands on Reopen");
      await page.eval("document.querySelector('#projects .closed-row button').focus()");
      await page.tap("#projects .closed-row button");
      await page.waitFor("!document.querySelector('#projects .closed-row')");
      assert.deepEqual(own.closedProjects([]), []);
      assert.equal(await page.eval<boolean>(`${OFFERED}.includes('docs-site') && !!${FILTER_LIST}`), true, "back among the open ones, the list still open");
      assert.equal(await page.eval<string>("document.activeElement.dataset.key + document.activeElement.className"), "menu-item pick", "the focus on the choice, every project");
    }));
});
