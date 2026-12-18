// The page in a real headless Chrome, over the demo store: phones, the header's menus, pictures and desktop windows.
import * as fs from "node:fs";
import * as path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Store } from "../src/store/store.ts";
import { procInfo } from "../src/core/proc.ts";
import { arrived, browser, fetchNow, LOW_DISK, open, openDialogs, openPhone, openWindowMenu, openResultOf, ownDesk, ownPhone, pickQuestion, planWindows, sessionChipOf, setupPage, sickMachine, SKIP, STILL, store, toConversation, touch, touchPanel, underFinger, worktrees } from "./page-harness.ts";
import { serve, tempHome } from "./helpers.ts";
import { type Page } from "./browser.ts";

/** The warnings' rows in the bell's menu, each row's text. */
const ROWS = "[...document.querySelectorAll('#warnings .alert-row')].map((r) => r.textContent)";
/** The bell's menu open, done moving in. */
const MENU_OPEN = `!document.getElementById('alerts-menu').hidden && ${STILL}`;

describe("page: phones, the header's menus, pictures and desktop windows", SKIP, () => {
  setupPage();

  it("on a touch screen in two columns, gives the bell menu's warnings that open something a finger's whole height", async () => {
    await ownDesk(
      async (page) => {
        await page.resize(1024, 768);
        // Chrome emulates a coarse pointer only on a touch screen.
        await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
        await page.waitFor("matchMedia('(pointer: coarse)').matches && document.querySelector('#warnings button.alert-row')");
        await page.click("#alerts");
        await page.waitFor(MENU_OPEN);
        const rows = "[...document.querySelectorAll('#warnings button.alert-row')]";
        assert.equal(await page.eval<number>(`${rows}.length`), 1, "the worktrees open what they name");
        for (let i = 0; i < 1; i++) {
          const row = `${rows}[${i}]`;
          const name = await page.eval<string>(`${row}.textContent`);
          assert.ok((await page.eval<number>(`${row}.getBoundingClientRect().height`)) >= 44, `${name}: a finger's height, drawn, with no invisible margin, which would cover the row above or below`);
          for (const [where, y] of [["its top", "r.y + 1"], ["its bottom", "r.bottom - 1"]] as const) {
            assert.equal(await page.eval<boolean>(underFinger(row, y)), true, `${name}: a tap on ${where} is its own`);
          }
        }
      },
      (own) => {
        worktrees(own);
      },
    );
  });

  it("on a phone, lists every warning a row in the bell's menu, counts on the bell those that warn, opens what a row names, and follows them as they go", async () => {
    const machine = sickMachine();
    // The desk's clock stops at its first look: the 5 h window's forecast, computed from it, reads the same on the phone and on the desktop.
    let stopped: Date | undefined;
    await ownDesk(
      async (page, own) => {
        await page.eval(`window.realFetch = window.fetch; ${LOW_DISK}`);
        await fetchNow(page);
        await page.waitFor(`${ROWS}.some((t) => t.startsWith('Disk: 12.0 GB free'))`);
        const openAlerts = async () => {
          assert.equal(await page.eval<boolean>(underFinger("document.getElementById('alerts')")), true, "the bell in sight");
          await page.tap("#alerts");
          await page.waitFor(MENU_OPEN);
        };
        await openAlerts();
        const rows = await page.eval<string[]>(ROWS);
        assert.equal(rows.length, 7, rows.join(" | "));
        assert.match(rows[0] ?? "", /^1 unreadable file[\s\S]*broken\.json/, "with the file and why, which a finger cannot hover for");
        assert.equal(rows[1], "Disk: 12.0 GB free (web-shop)");
        assert.deepEqual(rows.slice(2, 4), ["Load: 21.4, above its 12 cores", "Memory: 2.0 GB free, under 3.3 GB"]);
        assert.match(rows[4] ?? "", /^5 h limit: at this pace, out around /, "a window running out before its reset");
        assert.match(rows[5] ?? "", /^7 d limit: at its pace so far, about 90% by its reset/, "how full a window gets by its reset, which only informs");
        assert.deepEqual(rows.slice(6), ["a-checkout-project-with-a-long-name: 9.0 GB in worktrees · 2 merged (8.0 GB)"]);
        assert.equal(await page.eval<string>("document.getElementById('alerts').dataset.warnings"), "6 warnings", "the bell counts the warnings, not the 7 d window, which only inform");
        assert.equal(await page.eval<string>("document.querySelector('#warnings .menu-h').textContent"), "6 warnings");
        assert.doesNotMatch(rows.join(" "), /Context|Not reviewed|Mark all as seen|handoff/, "the menu holds warnings only, and no handoff even though web-shop has one pending");
        const buttons = "[...document.querySelectorAll('#warnings button.alert-row')]";
        assert.ok((await page.eval<number>(`Math.min(...${buttons}.map((r) => r.getBoundingClientRect().height))`)) >= 44, "each a finger's height");
        assert.deepEqual(await page.eval<boolean[]>(`${buttons}.map((_, i) => ${underFinger(`${buttons}[i]`)})`), [true], "each in sight, nothing over it");
        await page.tap("#warnings .alert-row", "in worktrees");
        await page.waitFor(`document.getElementById('alerts-menu').hidden && ${arrived("result")} && document.querySelector('#result h3')?.textContent === 'Worktrees'`);
        await page.press("Escape");
        await page.waitFor("!document.getElementById('result').open");
        // Beside the columns, the same menu holds the same rows.
        await page.resize(1400, 900);
        await page.click("#alerts");
        await page.waitFor(MENU_OPEN);
        assert.deepEqual(await page.eval<string[]>(ROWS), rows, "every warning, on every device");
        await page.press("Escape");
        // Back on a phone, the machine and the disk well again, the file read and the worktrees gone: the 5 h window, which warns, and the 7 d row that only informs.
        await page.resize(390, 844);
        fs.writeFileSync(path.join(machine.proc, "loadavg"), "0.50 0.50 0.50 1/900 1234\n");
        fs.writeFileSync(path.join(machine.proc, "meminfo"), "MemTotal:       32000000 kB\nMemAvailable:   30000000 kB\n");
        fs.rmSync(path.join(own.paths.metricsDir, "broken.json"));
        worktrees(own, false);
        await page.eval("window.fetch = window.realFetch");
        await fetchNow(page);
        await page.waitFor(`${ROWS}.length === 2`);
        assert.deepEqual((await page.eval<string[]>(ROWS)).map((r) => r.slice(0, 9)), ["5 h limit", "7 d limit"]);
        assert.equal(await page.eval<string>("document.getElementById('alerts').dataset.warnings"), "1 warning", "only the 5 h window warns");
      },
      (own) => {
        worktrees(own);
        planWindows(own);
        fs.writeFileSync(path.join(own.paths.metricsDir, "broken.json"), "{ not json");
      },
      { machine, phone: true, clock: () => (stopped ??= new Date()) },
    );
  });

  it("on a 320 to 390 px phone with warnings and live sessions, and a 320, 340 and 390 px one at the larger text, has the logo, the projects' filter, New session, the sessions' button, the bell with its count and Display in the header's one row, the count of projects chosen whole, a finger's size each", () =>
    ownPhone(
      async (page) => {
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
        const filter = "document.querySelector('#projects > .pop > button')";
        for (const [width, size] of [[320, "normal"], [360, "normal"], [390, "normal"], [430, "normal"], [480, "normal"], [320, "larger"], [340, "larger"], [390, "larger"]] as const) {
          if (size === "larger") {
            await page.tap("#theme");
            await page.tap("#display-menu .sizes button:last-child");
            await page.waitFor(`getComputedStyle(document.documentElement).fontSize === "20px"`);
            await page.press("Escape");
            await page.waitFor("document.getElementById('display-menu').hidden");
          }
          await page.resize(width, width === 320 ? 640 : 844);
          await page.waitFor(`document.getElementById('alerts').dataset.count === '2' && getComputedStyle(document.getElementById('alerts'), '::after').content === '"2"' && !document.getElementById('sessions').hidden && ${STILL}`); // a button tapped springs back to its size
          const at = `${width} px, ${size} text`;
          const row = await page.eval<{ centres: number[]; boxes: { left: number; right: number; height: number; width: number }[]; name: string; over: number; high: number; logo: boolean }>(`(() => ({
            boxes: ['.brand', '#projects > .pop > button', '#new-session', '#sessions', '#alerts', '#theme'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()),
            high: document.querySelector('header.top').getBoundingClientRect().height,
            centres: ['.brand', '#projects', '#new-session', '#sessions', '#alerts', '#theme'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return Math.round(r.top + r.height / 2); }),
            name: document.getElementById('warnings-said').textContent,
            over: (({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(document.querySelector('header.top')),
            logo: document.querySelector('.brand .logo').getBoundingClientRect().width > 1,
          }))()`);
          assert.ok(Math.max(...row.centres) - Math.min(...row.centres) <= 2, `one row at ${at}: ${row.centres.join(", ")}`);
          assert.equal(row.over, 0, `the header does not overflow at ${at}`);
          assert.ok(row.logo && row.high <= 60, `the logo shows, and the header is one row high at ${at}: ${row.high} px`);
          assert.ok(row.boxes.every((b, i, all) => b.left >= (all[i - 1]?.right ?? 0) && b.right <= width), `in their order, none over another at ${at}: ${JSON.stringify(row.boxes)}`);
          assert.ok(row.boxes.slice(1).every((b) => b.width >= 44 && b.height >= 44), `a finger's size each at ${at}: ${JSON.stringify(row.boxes)}`);
          if (width >= 360 && size === "normal") assert.ok(await page.eval<boolean>(`(() => { const t = ${filter}.querySelector('.pname'); return t.textContent === 'All projects' && t.scrollWidth <= t.clientWidth; })()`), `its words whole at ${at}`);
          assert.equal(row.name, "2 warnings", `the bell's words stay its description at ${at}`);
          for (const [button, menu] of [["alerts", "alerts-menu"], ["theme", "display-menu"]] as const) {
            await page.tap(`#${button}`);
            await page.waitFor(`!document.getElementById('${menu}').hidden && !document.getElementById('${menu}').getAnimations().length`);
            const [left, right] = await page.eval<[number, number]>(`(() => { const r = document.getElementById('${menu}').getBoundingClientRect(); return [r.left, r.right]; })()`);
            assert.ok(left >= 0 && right <= width, `${menu} on the screen at ${at}: ${left} to ${right}`);
            await page.press("Escape");
            await page.waitFor(`document.getElementById('${menu}').hidden`);
          }
        }
      },
      undefined,
      sickMachine(),
    ));

  it("on a phone, follows the bell menu's warnings while open, and closes it on Escape or a tap elsewhere", async () => {
    const machine = sickMachine();
    await ownPhone(
      async (page) => {
        const menu = "document.getElementById('alerts-menu')";
        const openAlerts = async () => {
          await page.tap("#alerts");
          await page.waitFor(MENU_OPEN);
        };
        await page.waitFor("document.getElementById('alerts').dataset.warnings === '2 warnings'");
        await openAlerts();
        await page.press("Escape");
        await page.waitFor(`${menu}.hidden`);
        await openAlerts();
        await page.tap("header .brand");
        await page.waitFor(`${menu}.hidden`);
        // Open, it follows its warnings: the memory back, one row left; the load too, and none.
        await openAlerts();
        fs.writeFileSync(path.join(machine.proc, "meminfo"), "MemTotal:       32000000 kB\nMemAvailable:   30000000 kB\n");
        await fetchNow(page);
        await page.waitFor(`!${menu}.hidden && ${ROWS}.length === 1`);
        assert.match(await page.eval<string>("document.querySelector('#warnings .alert-row').textContent"), /^Load: 21\.4/);
        assert.equal(await page.eval<string>("document.getElementById('alerts').dataset.warnings"), "1 warning");
        fs.writeFileSync(path.join(machine.proc, "loadavg"), "0.50 0.50 0.50 1/900 1234\n");
        await fetchNow(page);
        await page.waitFor("!document.getElementById('warnings').childElementCount && !('warnings' in document.getElementById('alerts').dataset)");
      },
      undefined,
      machine,
    );
  });

  it("on a phone, gives the status line no room before the first data and with nothing to say, and still shows Offline", async () => {
    const desk = await serve(new Store(path.join(tempHome(), "store")));
    const page = await browser.newPage(390, 844);
    try {
      // The first state waits for the test, as over a slow network; later the desk can stop answering.
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const realFetch = window.fetch;
          let release;
          const gate = new Promise((resolve) => (release = resolve));
          window.releaseState = () => release();
          window.fetch = (url, init) => String(url) !== "/api/state" ? realFetch(url, init) : window.cut ? Promise.reject(new TypeError("Failed to fetch")) : gate.then(() => realFetch(url, init));
        })()`,
      });
      await page.goto(desk.base + "/");
      await page.waitFor("document.querySelector('.pv-page[aria-busy]')");
      const status = "({ room: document.getElementById('status').getBoundingClientRect().height, placeholder: !!document.querySelector('#status .skel') })";
      assert.deepEqual(await page.eval(status), { room: 0, placeholder: false }, "no placeholder for a line with nothing to say yet");
      await page.eval("releaseState()");
      await page.waitFor("!document.querySelector('.pv-page[aria-busy]')");
      assert.deepEqual(await page.eval(status), { room: 0, placeholder: false }, "nothing to say: still no line");
      await page.eval("window.cut = true");
      await fetchNow(page);
      await page.waitFor("document.querySelector('#status .offline')");
      assert.deepEqual(
        await page.eval("(() => { const status = document.getElementById('status'); const r = status.querySelector('.offline').getBoundingClientRect(); return [getComputedStyle(status).display !== 'none', status.childElementCount, r.height > 0 && r.top >= 0 && r.bottom <= innerHeight]; })()"),
        [true, 1, true],
        "Offline alone in the status line, in sight",
      );
    } finally {
      await page.close();
      await desk.close();
    }
    assert.deepEqual(page.errors, [], "the page reports no errors");
  });

  it("marks seen in requests of at most 5000 ids, takes ids gone as done, and says it cannot tell what was marked when the desk does not say", async () => {
    const page = await open();
    // Every write answered here: what the page sends and makes of each answer, not the desk's own marking.
    const tried = (answer: string) =>
      page.eval<{ sizes: number[]; error: string | null }>(`(async () => {
        const real = window.fetch;
        const sizes = [];
        window.fetch = (url, init) => {
          if (String(url) !== "/api/results/seen") return real(url, init);
          const ids = JSON.parse(init.body).ids;
          sizes.push(ids.length);
          return Promise.resolve(new Response(JSON.stringify(${answer}), { status: 200, headers: { "Content-Type": "application/json" } }));
        };
        try {
          const { markResultsSeen } = await import("/result.js");
          await markResultsSeen(Array.from({ length: 10001 }, (_, i) => ({ id: "r-" + i })));
          return { sizes, error: null };
        } catch (error) {
          return { sizes, error: error.message };
        } finally {
          window.fetch = real;
        }
      })()`);
    assert.deepEqual(await tried(`{ seen: ids.length - 1, missing: [ids[0]], failed: [] }`), { sizes: [5000, 5000, 1], error: null }, "the desk takes 5000 at most; one gone in each is nothing left to mark");
    assert.deepEqual(await tried(`{ seen: ids.length - 1, missing: [], failed: [{ id: ids[0], error: "disk full" }] }`), { sizes: [5000, 5000, 1], error: "3 of 10001 results could not be marked seen: disk full" });
    assert.deepEqual(await tried(`{ seen: ids.length }`), { sizes: [5000, 5000, 1], error: "The desk did not say which of 10001 results it marked seen; what is still new stays listed." }, "not a claim that all failed");
  });

  it("opens and closes a header menu from its button or Escape, keeping the focus on each choice", async () => {
    const page = await open();
    await page.click("#theme");
    assert.equal(await page.eval<string>("document.getElementById('theme').getAttribute('aria-expanded')"), "true", "the button shows its menu open");
    await page.eval("document.querySelector('#display-menu button[data-value=dark]').focus()");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await page.waitFor("document.documentElement.dataset.theme === 'dark'");
    assert.equal(await page.eval<string>("document.activeElement.dataset.value"), "dark", "the focus stays on the choice made");
    assert.equal(await page.eval<string>("document.querySelector('#display-menu button[data-value=dark]').getAttribute('aria-pressed')"), "true");
    await page.press("Escape");
    await page.waitFor("document.getElementById('display-menu').hidden && getComputedStyle(document.getElementById('display-menu')).display === 'none'");
    assert.equal(await page.eval<string>("document.activeElement.id"), "theme", "Escape gives the focus back to the button");
    assert.equal(await page.eval<string>("document.getElementById('theme').getAttribute('aria-expanded')"), "false");

    await page.click("#alerts");
    await page.eval("document.querySelectorAll('#alerts-menu input')[2].focus()");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    await page.waitFor("localStorage.getItem('agent-desk:failures') === 'on'");
    assert.equal(await page.eval<boolean>("document.activeElement === document.querySelectorAll('#alerts-menu input')[2] && document.activeElement.checked"), true, "a switch keeps the focus");
    await page.click(".pv-ch", "Waiting on you");
    await page.waitFor("document.getElementById('alerts-menu').hidden");
    await page.eval("localStorage.clear()");
  });

  it("switches the theme in one frame, its native controls and accent included", async () => {
    const page = await open();
    const scheme = "getComputedStyle(document.documentElement).colorScheme";
    assert.equal(await page.eval<string>(scheme), "light");
    assert.equal(await page.eval<string>("getComputedStyle(document.querySelector('#alerts-menu')).accentColor"), "rgb(79, 70, 229)", "checkboxes take the desk's accent");
    await page.click("#theme");
    await page.waitFor(STILL);
    await page.click("#display-menu button", "Dark");
    assert.deepEqual(await page.eval<string[]>("document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.transitionProperty)"), [], "no control fades on its own from the old colours");
    assert.equal(await page.eval<string>(scheme), "dark", "scrollbars and checkboxes follow the theme chosen, not the system's");
    await page.eval("localStorage.clear()");
  });

  it("keeps a dialog open when text selected in it is released over the backdrop", async () => {
    const page = await open();
    await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(arrived("session"));
    await toConversation(page);
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .msg.from-session')`);
    const [x, y] = await page.eval<[number, number]>("(() => { const r = document.querySelector('#session .msg.from-session').getBoundingClientRect(); return [r.x + 5, r.y + 8]; })()");
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    for (let at = x; at > 10; at -= 40) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at, y: y + 20, button: "left", buttons: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 10, y: y + 20, button: "left", clickCount: 1 });
    assert.ok((await page.eval<string>("String(getSelection())")).length > 0, "the text is selected");
    assert.deepEqual(await openDialogs(page), ["session"], "the selection does not close the panel");
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 10, y: y + 20, button: "left", clickCount: 1 });
    await page.waitFor("!document.getElementById('session').open");
  });

  it("zooms either side of a before and after, and moves its divider by a drag on the picture or its handle", async () => {
    const page = await open();
    await openResultOf(page, "Checkout: before and after");
    const box = await page.eval<{ x: number; y: number; w: number; h: number }>("(() => { const r = document.querySelector('#result .compare').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()");
    const y = box.y + box.h * 0.75;
    const divider = "Number(document.querySelector('#result .compare .handle').getAttribute('aria-valuenow'))";
    for (const [at, side] of [[0.8, "After"], [0.2, "Before"]] as const) {
      const x = box.x + box.w * at;
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      await page.waitFor("document.getElementById('zoom').open");
      assert.match(await page.eval<string>("document.querySelector('#zoom .zcaption').textContent"), new RegExp(`· ${side}$`), `a click on the ${side} side zooms it`);
      await page.press("Escape");
      await page.waitFor("!document.getElementById('zoom').open");
    }
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x + box.w * 0.5, y, button: "left", clickCount: 1 });
    for (let i = 10; i >= 5; i--) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + (box.w * i) / 20, y, button: "left", buttons: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + box.w * 0.25, y, button: "left", clickCount: 1 });
    assert.ok(Math.abs((await page.eval<number>(divider)) - 25) <= 2, "a drag on the picture moves the divider");
    assert.equal(await page.eval<boolean>("document.getElementById('zoom').open"), false, "and does not zoom");
    await page.eval("document.querySelector('#result .compare .handle').focus()");
    await page.press("ArrowRight");
    assert.ok(Math.abs((await page.eval<number>(divider)) - 27) <= 2, "the handle moves with the arrow keys");
    await page.press("Escape");
    await page.waitFor("!document.getElementById('result').open");
  });

  it("names each side of a before and after over its own picture, by its caption or a plain word, cut or gone as the divider leaves it room, the drag and the zoom passing through", async () => {
    const LONG = "Checkout as it is today, <b>with</b> the order summary under the form and the pay button below the fold of a 1280 px window, as of 4 November";
    const image = (name: string) => path.join(import.meta.dirname, "../scripts/demo-images", name);
    await ownDesk(
      async (page, own) => {
        const CHIPS = "[...document.querySelectorAll('#result .cmp-side > .chip')]";
        const label = "document.querySelector('#result .compare .handle').getAttribute('aria-label')";
        type Side = { text: string; shown: boolean; cut: boolean; left: number; right: number; top: number; height: number; fill: string };
        const sides = () =>
          page.eval<{ a: Side; b: Side; line: number; box: { left: number; right: number; top: number; bottom: number } }>(`(() => {
            const [a, b] = ${CHIPS}.map((c) => { const r = c.getBoundingClientRect(); return { text: c.textContent, shown: c.checkVisibility(), cut: c.scrollWidth > c.clientWidth, left: r.left, right: r.right, top: r.top, height: r.height, fill: getComputedStyle(c).backgroundColor }; });
            const line = document.querySelector('#result .compare .line').getBoundingClientRect();
            return { a, b, line: line.left + line.width / 2, box: document.querySelector('#result .compare').getBoundingClientRect().toJSON() };
          })()`);
        const at = "Number(document.querySelector('#result .compare .handle').getAttribute('aria-valuenow'))";
        const mouse = (type: string, x: number, y: number, buttons = 0) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });

        await openResultOf(page, "Plain pair", own);
        const plain = await sides();
        assert.deepEqual([plain.a.text, plain.b.text, await page.eval<string>(label)], ["Before", "After", "Before / After"], "a word each where nobody wrote one");
        for (const side of [plain.a, plain.b]) {
          assert.ok(side.shown && !side.cut && side.top >= plain.box.top && side.height <= 24, `whole, one line, over the picture: ${JSON.stringify(plain)}`);
          assert.match(side.fill, /^rgb\(/, "on a fill of its own, nothing of the picture through it");
        }
        assert.ok(plain.a.left >= plain.box.left && plain.a.right < plain.line && plain.b.left > plain.line && plain.b.right <= plain.box.right, `each on its side of the divider: ${JSON.stringify(plain)}`);
        // A click on a word zooms its picture, and a drag that starts on it moves the divider.
        for (const [side, name] of [[plain.b, "2 / 2"], [plain.a, "1 / 2"]] as const) {
          const [x, y] = [(side.left + side.right) / 2, side.top + side.height / 2];
          await mouse("mousePressed", x, y);
          await mouse("mouseReleased", x, y);
          await page.waitFor(`document.getElementById('zoom').open && document.querySelector('#zoom .zcount').textContent === '${name}'`);
          await page.press("Escape");
          await page.waitFor("!document.getElementById('zoom').open");
        }
        const from = [(plain.a.left + plain.a.right) / 2, plain.a.top + plain.a.height / 2] as const;
        await mouse("mousePressed", ...from);
        for (const dx of [10, 60, 120]) await mouse("mouseMoved", from[0] + dx, from[1], 1);
        await mouse("mouseReleased", from[0] + 120, from[1]);
        const dragged = ((from[0] + 120 - plain.box.left) / (plain.box.right - plain.box.left)) * 100;
        assert.ok(Math.abs((await page.eval<number>(at)) - dragged) <= 2, "dragged from the word");
        // No room on a side: its word goes, the other stays; back, both are there.
        const press = (key: string) => page.eval(`document.querySelector('#result .compare .handle').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`);
        for (const [key, shown] of [["Home", [false, true]], ["End", [true, false]]] as const) {
          await press(key);
          const s = await sides();
          assert.deepEqual([s.a.shown, s.b.shown], shown, `${key}: ${JSON.stringify(s)}`);
        }
        await page.press("Escape");
        await page.waitFor("!document.getElementById('result').open");

        await page.resize(390, 844);
        await openResultOf(page, "Long pair", own);
        const long = await sides();
        assert.deepEqual([long.a.text, long.b.text, await page.eval<string>(label)], [LONG, "After", `${LONG} / After`], "a caption is text, never markup, and only the side without one takes the word");
        assert.ok(long.a.cut && long.a.height <= 24 && long.a.right < long.line, `cut to its side, on one line: ${JSON.stringify(long)}`);
        // On a short side a long one is cut more, never over the divider.
        await press("PageDown");
        const short = await sides();
        assert.ok(short.a.shown && short.a.cut && short.a.right < short.line && short.a.right < long.a.right, JSON.stringify(short));
        await page.click("#result .vtools button", "Side by side");
        await page.waitFor("document.querySelector('#result .vimgs figcaption')");
        assert.equal(await page.eval<string>("document.querySelector('#result .vimgs figcaption').textContent"), LONG, "whole, side by side");
      },
      (own) => {
        const pair = (title: string, caption?: string) =>
          own.addResult({ sessionId: "demo-checkout", title, summary: "Two pictures.", images: [{ path: image("checkout-before.png"), ...(caption ? { caption } : {}) }, { path: image("checkout-after.png") }], compare: { before: 0, after: 1 } });
        pair("Plain pair");
        pair("Long pair", LONG);
      },
    );
  });

  it("opens a small picture at its own size, zooms in on a double click and slides to the next one", async () => {
    const page = await open();
    await openResultOf(page, "Three pay button variants");
    await page.click("#result .vimgs img");
    await page.waitFor(`${arrived("zoom")} && document.querySelector('#zoom img.cur').complete`);
    const pct = "document.querySelector('#zoom .zbar .num.zfine').textContent";
    await page.waitFor(`${pct} === "100 %"`);
    const cur = "document.querySelector('#zoom img.cur')";
    const centre = await page.centre(cur);
    await page.clickAt(centre[0], centre[1], 2);
    await page.waitFor(`${pct} === "250 %"`);
    await page.press("ArrowRight");
    await page.waitFor("document.querySelector('#zoom .zcount').textContent === '2 / 3'");
    await page.waitFor(`${pct} === "100 %" && ${cur}.getBoundingClientRect().x > 0`);
    assert.match(await page.eval<string>(`${cur}.alt`), / · B$/, "the next picture is the one shown");
    await page.press("Escape");
    await page.press("Escape");
    await page.waitFor("!document.querySelector('dialog[open]')");
  });

  it("on a phone, pinching a picture out of its fit size springs it back", async () => {
    const page = await openPhone();
    await openResultOf(page, "Checkout: before and after");
    await page.eval("document.querySelector('#result .seg button:last-child').click()");
    await page.eval("document.querySelector('#result .vimgs img').click()");
    await page.waitFor(`${arrived("zoom")} && document.querySelector('#zoom img.cur').complete`);
    const width = "Math.round(document.querySelector('#zoom img.cur').getBoundingClientRect().width)";
    const fit = await page.eval<number>(width);
    assert.ok(fit <= 390, "it opens inside the screen");
    await touch(page, "touchStart", [[95, 420], [295, 420]]);
    for (let s = 100; s >= 20; s -= 20) await touch(page, "touchMove", [[195 - s, 420], [195 + s, 420]]);
    assert.ok((await page.eval<number>(width)) < fit, "the fingers shrink it");
    await touch(page, "touchEnd", []);
    await page.waitFor(`${width} === ${fit}`);
    await page.press("Escape");
    await page.press("Escape");
  });

  it("on a phone, slides a session in from the right, opaque, and takes it back with a swipe from the left edge", async () => {
    const page = await openPhone();
    await page.eval(`(() => {
      window.frames = [];
      const d = document.getElementById("session");
      const tick = () => { frames.push([d.getBoundingClientRect().x, Number(getComputedStyle(d).opacity)]); if (frames.length < 30) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      ${sessionChipOf("checkout redesign")}.click();
    })()`);
    await page.waitFor(`${arrived("session")} && window.frames.length >= 30`);
    const frames = await page.eval<[number, number][]>("window.frames");
    assert.ok(frames.some(([x]) => x > 50), "it moves in from the side");
    assert.ok(frames.every(([, o]) => o === 1), "never see-through over the list");
    await touch(page, "touchStart", [[6, 500]]);
    for (let x = 6; x <= 70; x += 16) await touch(page, "touchMove", [[x, 502]]);
    assert.ok((await page.eval<number>("document.getElementById('session').getBoundingClientRect().x")) > 30, "it follows the finger");
    await touch(page, "touchEnd", []);
    await page.waitFor(`${arrived("session")} && document.getElementById('session').getBoundingClientRect().x === 0`);
    await touch(page, "touchStart", [[6, 500]]);
    for (let x = 6; x <= 246; x += 30) await touch(page, "touchMove", [[x, 502]]);
    await touch(page, "touchEnd", []);
    await page.waitFor("!document.getElementById('session').open");
  });

  it("keeps a session's and a result's window whole while it slides or fades out", async () => {
    /** Closes a window and measures it in the first frame of its way out: its body as wide as it is, under its head. */
    const closing = (page: Page, id: string) =>
      page.eval<Record<string, boolean>>(`(async () => {
        const d = document.getElementById('${id}');
        d.close();
        await new Promise(requestAnimationFrame);
        // Layout sizes, which its transform on the way out does not scale.
        const [head, body] = [d.querySelector('.dhead'), d.querySelector('.dbody, .win-parts')];
        return { leaving: getComputedStyle(d).display !== 'none', bodyFull: Math.abs(body.offsetWidth - d.clientWidth) <= 1, bodyUnderHead: body.offsetTop >= head.offsetTop + head.offsetHeight - 1, headOnTop: head.offsetTop <= 1 };
      })()`);
    const whole = { leaving: true, bodyFull: true, bodyUnderHead: true, headOnTop: true };
    for (const [width, height] of [[1400, 900], [390, 844]] as const) {
      const page = await open(width, height);
      await page.click(".pv-ses", "checkout redesign");
      await page.waitFor(arrived("session"));
      assert.deepEqual(await closing(page, "session"), whole, `the session's window at ${width} px`);
      await page.waitFor(`!document.querySelector('dialog[open]') && ${STILL}`);
      await openResultOf(page, "Checkout: before and after");
      assert.deepEqual(await closing(page, "result"), whole, `the result's window at ${width} px`);
      await page.waitFor("!document.querySelector('dialog[open]')");
    }
  });

  it("keeps a result's window and the button under the pointer still when its comparison changes mode", async () => {
    const page = await open(1400, 900);
    await openResultOf(page, "Checkout: before and after");
    await page.waitFor("[...document.querySelectorAll('#result img')].every((i) => i.complete)");
    const place = () => page.eval<number[]>("[document.getElementById('result'), document.querySelector('#result .seg')].map((el) => Math.round(el.getBoundingClientRect().top))");
    const height = () => page.eval<number>("Math.round(document.getElementById('result').getBoundingClientRect().height)");
    const first = await place();
    const tall = await height();
    for (const mode of ["Side by side", "Slider"]) {
      await page.click("#result .seg button", mode);
      await page.waitFor(`document.querySelector('#result .seg button[aria-pressed=true]')?.textContent.includes(${JSON.stringify(mode)}) && [...document.querySelectorAll('#result img')].every((i) => i.complete)`);
      if (mode === "Side by side") assert.notEqual(await height(), tall, "the comparison changes the window's height");
      assert.deepEqual(await place(), first, `in ${mode}, the window's top and its buttons stay where they were`);
    }
    await page.press("Escape");
  });

  it("shows no grey flash on a tap on a session's chip or card", async () => {
    const page = await open();
    for (const el of [".pv-ses", ".pv-card"]) assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('${el}')).webkitTapHighlightColor`), "rgba(0, 0, 0, 0)", el);
  });

  describe("on a desktop window", () => {
    const LONG = "The current session cookies are stored in Redis with a 30 day expiry, and the refresh logic lives in three different services that each re-implement the same validation; moving to short-lived JWT means we need a token service with rotation and a revocation list so that a user can revoke a single device from the account page. Which storage should the token service use for the revocation list, Postgres or Redis?";
    let long: string;
    before(() => {
      store.upsertSession({ id: "far-project", provider: "Test", project: { name: "customer-portal-monorepo-infrastructure", dir: "/home/demo/Projects/customer-portal-monorepo-infrastructure" }, title: "Migrate the authentication flow from session cookies to short-lived JWT access tokens", state: "waiting" });
      long = store.ask({ sessionId: "far-project", kind: "question", text: LONG, options: ["Postgres, with a nightly cleanup job", "Redis, with the same TTL as the refresh token"] }).id;
    });
    after(() => {
      store.dismiss(long);
      store.updateSession("far-project", (s) => ({ ...s, state: "ended" }));
    });

    it("keeps every header control on screen with three projects, from 720 to 1450 px", async () => {
      const page = await open(1024, 768);
      await page.waitFor("document.querySelectorAll('#projects button').length === 4");
      for (const width of [720, 900, 1024, 1180, 1280, 1450]) {
        await page.resize(width, 768);
        const m = await page.eval<{ over: number; right: number }>(`(() => {
          const hd = document.querySelector('header.top');
          return { over: hd.scrollWidth - hd.clientWidth, right: document.getElementById('theme').getBoundingClientRect().right };
        })()`);
        assert.equal(m.over, 0, `the header does not overflow at ${width} px`);
        assert.ok(m.right <= width, `Display stays on screen at ${width} px`);
        if (width === 720) assert.ok(await page.eval<boolean>("document.getElementById('projects').scrollWidth > document.getElementById('projects').clientWidth"), "the projects scroll instead");
      }
    });

    it("keeps the header's controls in place when a project is picked", async () => {
      const page = await open(1440, 900);
      const at = () => page.eval<number[]>("['#alerts', '#theme', '#projects button:last-child'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().right))");
      const before = await at();
      await page.click("#projects button", "invoices-api");
      await page.waitFor("document.querySelector('.pv.whole .pv-board')");
      assert.deepEqual(await at(), before, "nothing moves sideways");
      await page.click("#projects button", "All");
    });

    it("keeps a long session name clear of the age in the card open to answer", async () => {
      const page = await open(1024, 768);
      await pickQuestion(page, "Migrate the authentication", "Postgres or Redis?");
      const m = await page.eval<{ where: number; age: number; card: number }>(`(() => {
        const top = document.querySelector('.next .pv-t');
        return { where: top.querySelector(':scope > span').getBoundingClientRect().right, age: top.querySelector(':scope > .age').getBoundingClientRect().left, card: document.querySelector('.next').getBoundingClientRect().right };
      })()`);
      assert.ok(m.where <= m.age, "the session's name ends before the age");
      assert.ok(m.age < m.card, "the age stays inside the card");
    });

    it("shows a long question whole in its session's panel", async () => {
      const page = await open(1280, 800);
      await page.click(".pv-ses", "Migrate the authentication");
      await page.waitFor(arrived("session"));
      await toConversation(page);
      assert.match(await page.eval<string>("document.querySelector('#session .panel-question').textContent"), /Postgres or Redis\?/);
      await page.press("Escape");
    });
  });

  for (const [width, height] of [[390, 844], [844, 390]] as const) {
    it(`at ${width} × ${height}, puts the credit at the end of the page, under the Done column, a finger's target, and nowhere else`, async () => {
      const page = await open(width, height);
      await page.eval("scrollTo(0, document.documentElement.scrollHeight)");
      const at = await page.eval<{ href: string; text: string; links: number; height: number; below: number; after: number; last: boolean }>(`(() => {
        const a = document.querySelector('.credits a');
        const r = a.getBoundingClientRect();
        const done = document.querySelector('.pv-done').getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(document.body).paddingBottom);
        const below = [...document.body.querySelectorAll('*')].filter((e) => e.checkVisibility() && getComputedStyle(e).position !== 'fixed' && !e.closest('.credits') && e.getBoundingClientRect().bottom > r.top + 0.5 && e.getBoundingClientRect().height > 0 && !e.contains(a)).length;
        return { href: a.href, text: a.textContent, links: document.querySelectorAll('a[href="https://github.com/jesusizq"]').length, height: r.height, below, after: r.top - done.bottom,
          last: Math.abs(document.documentElement.scrollHeight - (document.querySelector('.credits').getBoundingClientRect().bottom + scrollY + pad)) <= 1 };
      })()`);
      assert.equal(at.href, "https://github.com/jesusizq");
      assert.match(at.text, /© 2026 Jesús Izquierdo/);
      assert.equal(at.links, 1, "one place only: the display menu holds no copy");
      assert.ok(at.height >= 44, "a finger's target");
      assert.ok(at.after >= 0, "under the Done column");
      assert.equal(at.below, 0, "nothing of the page under it");
      assert.equal(at.last, true, "the page ends with it");
      if (width > height) return;
      // Every project folded, the page is shorter than the screen: the credit sits at the screen's foot.
      await page.eval("for (const b of document.querySelectorAll('.pv-g:not(.folded) > .pv-gl')) b.click()");
      await page.waitFor("!document.querySelector('.pv-g:not(.folded)') && document.documentElement.scrollHeight === innerHeight");
      const foot = await page.eval<number>("innerHeight - document.querySelector('.credits').getBoundingClientRect().bottom - parseFloat(getComputedStyle(document.body).paddingBottom)");
      assert.ok(Math.abs(foot) <= 1, `${foot} px between the credit and the screen's foot, past the page's own padding`);
    });
  }

  it("keeps the credit in the band at the foot of the screen on a computer", async () => {
    const page = await open();
    const band = await page.eval<number[]>("(() => { const r = document.querySelector('.credits').getBoundingClientRect(); return [r.bottom, innerHeight, document.querySelector('.credits a').getClientRects().length]; })()");
    assert.deepEqual(band, [900, 900, 1]);
  });

  it("has the projects as tabs on a computer and as one button on a phone, upright or on its side, the header one row in each", async () => {
    const page = await open(1024, 768);
    const tabs = "(() => { const p = document.getElementById('projects'); return [p.querySelectorAll(':scope > button').length, p.querySelectorAll(':scope > .pop > button').length]; })()";
    const oneRow = "document.querySelector('header.top').getBoundingClientRect().height <= 60 && Math.abs(document.getElementById('projects').getBoundingClientRect().top - document.getElementById('theme').getBoundingClientRect().top) < 8";
    for (const [width, height, drawn] of [[701, 900, [3, 0]], [700, 900, [0, 1]], [390, 844, [0, 1]], [844, 390, [0, 1]], [1024, 768, [3, 0]]] as const) {
      await page.resize(width, height);
      await page.waitFor(`${tabs}.join() === '${drawn.join()}'`);
      assert.equal(await page.eval<boolean>(oneRow), true, `one row at ${width} × ${height}`);
    }
  });

  it("on a phone, keeps a table's words whole", async () => {
    const page = await open(390, 844);
    const split = await page.eval<string[]>(`(() => {
      const md = document.createElement('div');
      md.className = 'md';
      md.innerHTML = '<div class="md-table"><table><tr><th>Agente</th><th>Qué hace</th><th>Toca</th></tr>'
        + '<tr><td>feat:calm-arrivals</td><td>Globo de pregunta nueva, una marca en la burbuja al enviar, imágenes una debajo de otra en el móvil</td><td>la página</td></tr>'
        + '<tr><td>fix:agent-lifecycle</td><td>Que los agentes de workflow tomen su nombre real y no se queden trabajando para siempre</td><td>el adaptador</td></tr></table></div>';
      document.getElementById('view').prepend(md);
      const split = [];
      for (const cell of md.querySelectorAll('th, td')) {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          for (const m of n.data.matchAll(/[^\\s:-]+/g)) {
            const r = document.createRange();
            r.setStart(n, m.index);
            r.setEnd(n, m.index + m[0].length);
            if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) split.push(m[0]);
          }
        }
      }
      md.remove();
      return split;
    })()`);
    assert.deepEqual(split, [], "no word is split across lines");
  });

  it("on a touch phone, has what the window can do and Close in one row at the top right, the title and its facts with Compact under it, a finger's reach each, its ⋯ opening on the screen", () =>
    ownDesk(
      async (page, own) => {
        await touchPanel(page);
        const acts = "document.querySelector('#session .win-acts')";
        const named = "(b) => (b.querySelector('.more') ?? b).getAttribute('aria-label') ?? b.textContent.trim()";
        const inRow = `[...${acts}.querySelectorAll(':scope > button, :scope > a, :scope > .pop > .more'), document.querySelector('#session .dclose')].filter((b) => b.checkVisibility())`;
        type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };
        const boxes = () => page.eval<Box[]>(`${inRow}.map((b) => b.getBoundingClientRect().toJSON())`);
        /** Drawn left to right, then down, in the order they are reached. */
        const inOrder = (row: Box[]) => row.slice(0, -1).every((b, i, all) => i === 0 || b.top > (all[i - 1]?.top ?? 0) || b.left >= (all[i - 1]?.right ?? 0));
        assert.deepEqual(await page.eval<string[]>(`[...${acts}.children].map(${named})`), ["Go to session", "Interrupt", "3 live sessions, 2 need you", "Find in the conversation", "Card and session"]);
        const full = await boxes();
        assert.ok(full.every((b) => b.height >= 44 && b.width >= 44), JSON.stringify(full));
        assert.ok(inOrder(full) && new Set(full.map((b) => b.top)).size === 2, `all of it does not fit: a second row, no third: ${JSON.stringify(full)}`);
        // On a phone there is no way to a terminal of the computer's: the rest fits one row with Close.
        own.updateSession("demo-checkout", (s) => ({ ...s, terminal: "one the desk cannot open" }));
        await page.waitFor(`!${acts}.querySelector('.win-go').checkVisibility()`);
        const one = await boxes();
        const title = await page.eval<Box>("document.querySelector('#session .dhead > div:first-child').getBoundingClientRect().toJSON()");
        assert.ok(one.length === 5 && inOrder(one) && new Set(one.map((b) => b.top)).size === 1, `one row: ${JSON.stringify(one)}`);
        assert.ok(one.every((b) => b.bottom <= title.top) && title.width === 390 - 14 - 12 && (one.at(-1)?.right ?? 0) === 390 - 12, "at the top right, the title under it across the window");
        assert.ok(await page.eval<boolean>(`${acts}.scrollWidth <= ${acts}.clientWidth && document.querySelector('#session').scrollWidth <= innerWidth`), "nothing scrolls sideways");
        // Compact is drawn small in its line, a finger's 44 px reach about its centre its own.
        const compact = "document.querySelector('#session .dhead .ctx [data-key=compact]')";
        const lands = await page.eval<boolean[]>(`(() => { const el = ${compact}; const r = el.getBoundingClientRect(); const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
          return [[0, -21], [0, 21], [0, 0]].map(([dx, dy]) => { const top = document.elementFromPoint(cx + dx, cy + dy); return !!top && el.contains(top); }); })()`);
        assert.deepEqual(lands, [true, true, true], "a finger's reach above and below it");
        await page.tap("#session .dhead [data-key=compact]");
        await page.waitFor(`${compact}.classList.contains('armed')`);
        // Its ⋯ opens on the screen, its rows a finger's height, not clipped by the row it sits in.
        await openWindowMenu(page, true);
        await page.waitFor(STILL); // it opens from a slightly smaller scale
        const row = await page.eval<{ height: number; hit: boolean }>(`(() => { const b = document.querySelector('#session .menu .menu-item'); const r = b.getBoundingClientRect(); return { height: r.height, hit: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }; })()`);
        assert.ok(row.height >= 44 && row.hit, JSON.stringify(row));
      },
      (own) => {
        // Its process known, End session is offered: its ⋯ holds it.
        own.updateSession("demo-checkout", (s) => ({ ...s, tmux: { socket: "/tmp/tmux-1000/default", pane: "%1", clients: [] }, process: { pid: process.pid, start: procInfo(process.pid)?.start ?? "", ancestors: [] } }));
      },
      { phone: true },
    ));

  for (const touchScreen of [false, true]) {
    it(`on a phone${touchScreen ? " held by a finger" : ""}, gives the open question's Dismiss and its fold button a finger's 44 px each way to land on`, async () => {
      const page = touchScreen ? await touchPanel() : await open(390, 640);
      if (!touchScreen) {
        await page.click(".pv-ses", "checkout redesign");
        await page.waitFor(arrived("session"));
        await toConversation(page);
      }
      for (const sel of ["button.faint:not(.pq-fold)", ".pq-fold"]) {
        const el = `document.querySelector("#session .panel-question > .meta ${sel}")`;
        // The four corners of a 44 px square about its centre, taken one px inside, and its centre: each lands on it.
        const lands = await page.eval<boolean[]>(`(() => { const el = ${el}; const r = el.getBoundingClientRect(); const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
          return [[-21, -21], [21, -21], [-21, 21], [21, 21], [0, 0]].map(([dx, dy]) => { const top = document.elementFromPoint(cx + dx, cy + dy); return !!top && el.contains(top); }); })()`);
        assert.deepEqual(lands, [true, true, true, true, true], `${sel}: every corner of its 44 px square is its own`);
      }
      await page.press("Escape");
    });
  }
});
