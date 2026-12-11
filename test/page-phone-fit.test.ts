// The page in a real headless Chrome on a phone held upright and on its side, with long names and
// titles: every view fits the screen, what scrolls sideways says there is more, round marks are centred.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { type Page } from "./browser.ts";
import { tempHome } from "./helpers.ts";
import { DOCS_BOARD, INVOICES_BOARD, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { arrived, base, browser, DRAWN, open, pages, planWindows, setupPage, SKIP, STILL, store, toConversation } from "./page-harness.ts";

const LONG = {
  id: "fit-long",
  project: "agent-desk-mobile-experience-workspace",
  title: "Redesign the mobile review experience so explorations are readable in landscape and portrait on small phones",
};
const OPTIONS = ["Scroll horizontally in one row", "Collapse into a select menu", "Hide on scroll down, show on scroll up", "Leave it as it is"];
/** A notched phone on its side: the notch and the rounded corners take this much of each side. */
const SIDE_INSETS = { top: 0, left: 47, right: 47, bottom: 21 };

/**
 * A session whose every name is long, with many agents each after the one before, a question, a review, a result, a
 * full context, a wide table in a message and a plan window running out; its images go into its drafts (drafted).
 */
function seedLong(): { review: string; result: string; images: string[]; question: string } {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const sid = LONG.id;
  store.upsertSession({ id: sid, provider: "Claude Code", project: { name: LONG.project, dir: `/home/demo/Projects/${LONG.project}` }, title: LONG.title, terminal: "tmux", startedAt: ago(200), takesMessagesWhileWorking: true });
  store.mergeMetrics({ sessionId: sid, model: "Opus 5.5", effort: "xhigh", branch: "feature/very-long-branch-name-for-the-mobile-review-redesign-2026", contextPercent: 93, costUsd: 18.7 });
  const states = [undefined, "done", "failed", "waiting", "blocked", undefined, "done", "failed"] as const;
  states.forEach((state, i) =>
    store.upsertAgent(sid, `agent-${i}-with-an-unusually-long-name`, {
      goal: `Investigate step ${i} across every view of the desk on phones and tablets in both orientations`,
      activity: `Running node --test test/page-step-${i}.test.ts with a very long command line that never wraps nicely`,
      branch: `agent/step-${i}-with-an-unusually-long-suffix`,
      commit: "a1b2c3d",
      ...(state ? { state } : {}),
      after: i ? [`agent-${i - 1}-with-an-unusually-long-name`] : [],
      startedAt: ago(10 + i * 7),
    }),
  );
  const table = ["| Surface | Portrait | Landscape | Notes |", "|---|---|---|---|", ...["Needs you", "Sessions", "Projects"].map((v) => `| ${v} | 390 x 844, nothing cut | 844 x 390, the notch kept clear | measured_with_a_very_long_identifier_that_does_not_wrap |`)];
  store.addMessage({ sessionId: sid, from: "session", text: ["Measured every surface:", "", ...table].join("\n") });
  planWindows(store);
  const question = store.ask({
    sessionId: sid,
    kind: "question",
    text: "The template's tab bar wraps into three rows on a landscape phone; should I make it scroll, collapse it into a select, or hide it while scrolling down?",
    context: "A very_long_identifier_without_spaces_like_/home/demo/Projects/agent-desk-mobile-experience-workspace/design-explorations/harmony.html would wrap too.",
    options: OPTIONS,
  });
  const review = store.publishReview({ sessionId: sid, title: "Harmony: six surfaces explored for the mobile desk, each in both orientations", html: "<!doctype html><title>Harmony</title><p>Six surfaces.</p>" });
  const result = store.addResult({ sessionId: sid, title: "Mobile overflow audit: before and after, with a very long title that should wrap on a phone", summary: "Every view measured at 390×844 and 844×390.", url: "http://localhost:5173/a/very/long/path/that/goes/on/and/on/checkout?with=query&params=1" });
  store.saveReplies(["Go ahead with the plan", "Run the whole suite first", "Keep the desktop as it is", "Commit and tell me"], 0);
  const png = fs.readFileSync(path.join(import.meta.dirname, "../scripts/demo-images/pay-button-a.png"));
  return { review: review.id, result: result.id, images: Array.from({ length: 6 }, () => store.addImage(png)), question: question.id };
}

/** The page's saved drafts, as server.js reads them at load: these images in the session's message box and its question's answer box. */
const drafted = (images: string[], question: string) =>
  `localStorage.setItem("agent-desk:drafts", ${JSON.stringify(JSON.stringify({ drafts: [], images: [[`message-${LONG.id}`, images], [`answer-${question}`, images]] }))})`;

/** A phone as Chrome emulates one: three device pixels to the CSS pixel, a touch screen, and on its side the notch's insets; `onLoad` runs before the page's scripts. */
async function phone(width: number, height: number, onLoad: string): Promise<Page> {
  const page = await browser.newPage(width, height);
  pages.push(page);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: onLoad });
  const side = width > height;
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 3, mobile: true, screenOrientation: side ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  if (side) await page.send("Emulation.setSafeAreaInsetsOverride", { insets: SIDE_INSETS });
  await page.goto(base + "/");
  await page.waitFor(DRAWN);
  return page;
}

/**
 * What does not fit in the view on top (the last open dialog, else the page), as lines naming the element:
 * the page or a box scrolling sideways with no fade saying so; an element past the screen's edge that no box
 * inside the screen clips; a row that scrolls sideways without its fade, holding a control wider than the row,
 * or cutting a text that only informs, which no tap reads whole; a cut text too narrow to read; on its side, a
 * control under the notch's inset, unless its row scrolls it past its edge.
 */
const MISFITS = (inset: { left: number; right: number }) => `(async () => {
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
  const vw = document.documentElement.clientWidth;
  const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + [...e.classList].map((c) => '.' + c).join('');
  const where = (e) => { const a = []; for (let x = e; x && x !== document.body && a.length < 3; x = x.parentElement) a.unshift(name(x)); return a.join(' > ') + ' "' + (e.textContent || '').trim().slice(0, 30) + '"'; };
  const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  const shown = [top, ...top.querySelectorAll('*')].filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width >= 1 && e.getBoundingClientRect().height >= 1);
  const across = (e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1;
  const faded = (e) => e.closest('[data-fade="x"]');
  const CONTROL = 'button, a[href], input, textarea, select, iframe, [role="tab"]';
  const cutText = (t) => getComputedStyle(t).overflowX !== 'visible' && [...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && t.scrollWidth > t.clientWidth + 1;
  const out = [];
  if (document.documentElement.scrollWidth > vw + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth + ' px in ' + vw);
  for (const e of shown) {
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    if (across(e) && e.dataset.fade !== 'x') out.push('scrolls sideways with no fade: ' + where(e) + ' (' + e.scrollWidth + ' px in ' + e.clientWidth + ')');
    if (r.right > vw + 0.5 || r.left < -0.5) {
      let clipped = false;
      for (let x = e.parentElement; x && !clipped; x = x.parentElement) {
        const c = x.getBoundingClientRect();
        clipped = getComputedStyle(x).overflowX !== 'visible' && c.left >= -0.5 && c.right <= vw + 0.5;
      }
      if (!clipped) out.push('past the screen: ' + where(e) + ' [' + Math.round(r.left) + ', ' + Math.round(r.right) + '] in ' + vw);
    }
    if (e.dataset.fade === 'x' && across(e)) {
      const more = e.scrollWidth - e.clientWidth - e.scrollLeft > 1;
      if (more && !(e.dataset.cut ?? '').includes('end')) out.push('hides more with no fade at its end: ' + where(e));
      const room = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      for (const item of e.children) {
        if (!item.matches(CONTROL)) {
          // What only informs is read whole by scrolling its row, as wide as it is: a row of such items never cuts one.
          if (cs.display.includes('flex')) for (const t of [item, ...item.querySelectorAll('*')]) if (cutText(t)) out.push('cut, though no tap reads it whole: ' + where(t) + ' (' + t.clientWidth + ' px of ' + t.scrollWidth + ')');
        } else if (item.getBoundingClientRect().width > room + 0.5) out.push('a control wider than its row: ' + where(item) + ' (' + Math.round(item.getBoundingClientRect().width) + ' px in ' + Math.round(room) + ')');
      }
    }
    // A row that clips what it holds, as a card's where-and-who, cuts its text with an ellipsis, never a part of the row.
    if (['hidden', 'clip'].includes(cs.overflowX) && cs.display.includes('flex') && cs.whiteSpace === 'nowrap') {
      const edge = r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      for (const item of e.children) if (item.checkVisibility() && getComputedStyle(item).position !== 'absolute' && item.getBoundingClientRect().width > 0 && item.getBoundingClientRect().right > edge + 0.5) out.push('cut off by its row: ' + where(item) + ' [' + Math.round(item.getBoundingClientRect().right) + ' past ' + Math.round(edge) + ']');
    }
    const text = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (text && cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1 && e.clientWidth < 2 * parseFloat(cs.fontSize)) out.push('cut too short to read: ' + where(e) + ' (' + e.clientWidth + ' px)');
    // A control a row scrolls past its padding passes under the inset on its way; one wholly inside it rests there.
    const row = faded(e);
    const box = row && { left: row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft), right: row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) };
    const resting = !box || (r.left >= box.left - 0.5 && r.right <= box.right + 0.5);
    if (${inset.left + inset.right} && e.matches(CONTROL) && resting && (r.left < ${inset.left} - 0.5 || r.right > vw - ${inset.right} + 0.5)) out.push('under the side inset: ' + where(e) + ' [' + Math.round(r.left) + ', ' + Math.round(r.right) + '] in ' + vw);
  }
  // A session card on a phone: its title says which session, so it is never cut shorter than the project.
  for (const s of top.querySelectorAll('.scard .sname')) {
    const [proj, title] = [s.querySelector('.sproj'), s.querySelector('b')];
    if (proj && title && title.scrollWidth > title.clientWidth + 1 && title.clientWidth + 1 < proj.clientWidth) out.push('a card cuts its title before its project: ' + where(s) + ' (title ' + title.clientWidth + ' px, project ' + proj.clientWidth + ' px)');
  }
  return [...new Set(out)];
})()`;

/** The round marks with a glyph meant at their centre: counters, and a task's state mark. Text drawn by a pseudo-element is listed apart. */
const MARKS = `(() => {
  const out = { marks: [], textGlyphs: [] };
  const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  const name = (e) => e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join('');
  const glyph = (e, p) => { const c = getComputedStyle(e, p).content; return c !== 'none' && c !== 'normal' && c !== '""' ? c : null; };
  for (const e of top.querySelectorAll('*')) {
    const r = e.getBoundingClientRect();
    if (r.width < 10 || r.width > 64 || Math.abs(r.width - r.height) > 2 || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const cs = getComputedStyle(e);
    if (parseFloat(cs.borderTopLeftRadius) < Math.min(r.width, r.height) / 2 - 1 && !cs.borderTopLeftRadius.endsWith('%')) continue;
    const drawn = glyph(e, '::before') ?? glyph(e, '::after');
    if (drawn) out.textGlyphs.push(name(e) + ' draws ' + drawn);
    const filled = cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
    if (filled && !e.querySelector('svg') && (e.textContent.trim() || e.matches('.st-m'))) out.marks.push(e);
  }
  window.roundMarks = out.marks;
  return { count: out.marks.length, names: out.marks.map(name), textGlyphs: [...new Set(out.textGlyphs)] };
})()`;

/** How far the ink of a round mark's glyph sits from the mark's centre, in CSS px, from a 3× capture of the mark. */
async function inkOffset(lab: Page, png: string): Promise<{ dx: number; dy: number } | null> {
  return lab.eval(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${png}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2;
    const inside = (x, y, k) => Math.hypot(x + .5 - cx, y + .5 - cy) <= R * k;
    const counts = new Map();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y, .9)) { const i = (y * W + x) * 4, k = d[i] + ',' + d[i + 1] + ',' + d[i + 2]; counts.set(k, (counts.get(k) || 0) + 1); }
    const fill = [...counts].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
    let l = W, r = -1, t = H, b = -1, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!inside(x, y, .82)) continue;
      const i = (y * W + x) * 4;
      if (Math.abs(d[i] - fill[0]) + Math.abs(d[i + 1] - fill[1]) + Math.abs(d[i + 2] - fill[2]) < 90) continue;
      n++; l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
    }
    if (n < 4) return null;
    return { dx: +(((l + r + 1) / 2 - cx) / 3).toFixed(2), dy: +(((t + b + 1) / 2 - cy) / 3).toFixed(2) };
  })()`);
}

describe("page: every phone view fits its screen, upright and on its side", SKIP, () => {
  setupPage();
  let ids: ReturnType<typeof seedLong>;
  let saved: string | undefined;
  before(async () => {
    ids = seedLong();
    saved = process.env.AGENT_DESK_BOARDS;
    const boards = path.join(tempHome(), "boards");
    writeBoards(boards, { "web-shop": SHOP_BOARD.replace("waits: you decide whether it ships this week", "waits: you decide whether it ships this week, after the staging run with the real payment provider in test mode and the accountant's sign-off on the VAT lines"), "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD });
    process.env.AGENT_DESK_BOARDS = boards;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_DESK_BOARDS;
    else process.env.AGENT_DESK_BOARDS = saved;
  });

  /** A phone whose drafts hold the long session's images. */
  const longPhone = (width: number, height: number) => phone(width, height, drafted(ids.images, ids.question));
  const tab = (label: string) => async (page: Page) => {
    await page.eval("document.querySelector('dialog[open]')?.close()");
    await page.tap(".tabbar button", label);
    await page.waitFor(`[...document.querySelectorAll('.tabbar button')].find((b) => b.textContent.includes(${JSON.stringify(label)}))?.getAttribute('aria-pressed') === 'true' && ${STILL}`);
  };
  const route = (hash: string, dialog: string) => async (page: Page) => {
    await page.eval("document.querySelector('dialog[open]')?.close()");
    await page.eval(`location.hash = ${JSON.stringify(hash)}`);
    await page.waitFor(`${arrived(dialog)} && ${STILL}`);
  };
  /** A session's window, opened from its card as a finger does. */
  const session = (title: string) => async (page: Page) => {
    await tab("Sessions")(page);
    await page.eval(`[...document.querySelectorAll('.scard .sname')].find((e) => e.textContent.includes(${JSON.stringify(title)})).scrollIntoView({ block: "center", behavior: "instant" })`);
    await page.tap(".scard .sname", title);
    await page.waitFor(`${arrived("session")} && ${STILL}`);
  };
  const menu = (button: string, id: string) => async (page: Page) => {
    await tab("Needs you")(page);
    await page.click(`#${button}`);
    await page.waitFor(`!document.getElementById('${id}').hidden && ${STILL}`);
  };
  const views: { name: string; show: (page: Page) => Promise<void> }[] = [
    { name: "Needs you", show: tab("Needs you") },
    { name: "Sessions", show: tab("Sessions") },
    { name: "To review", show: tab("To review") },
    { name: "Projects", show: async (page) => (await tab("Projects")(page), await page.waitFor("document.querySelector('.pv-board')")) },
    { name: "History", show: tab("History") },
    { name: "the display menu", show: menu("theme", "display-menu") },
    { name: "the alerts menu", show: menu("alerts", "alerts-menu") },
    { name: "a session's status", show: session(LONG.title) },
    { name: "a session's agents", show: async (page) => (await session(LONG.title)(page), await page.click("#session .pchips button.chip", "agents"), await page.waitFor(`document.querySelector('#session .ppart') && ${STILL}`)) },
    { name: "a session's conversation", show: async (page) => (await session(LONG.title)(page), await toConversation(page), await page.waitFor(STILL)) },
    { name: "a session's tasks", show: session("checkout redesign") },
    { name: "a result", show: async (page) => route(`#r=${ids.result}`, "result")(page) },
    { name: "a review", show: async (page) => (await route(`#rv=${ids.review}`, "review")(page), await page.waitFor("document.querySelector('#review iframe')")) },
  ];

  for (const [width, height] of [[390, 844], [844, 390]] as const) {
    const held = width > height ? "on its side, its notch's insets kept clear" : "upright";
    it(`at ${width} × ${height} (${held}), fits every view to the screen: nothing scrolls sideways unseen, nothing cut too short or wider than its row`, async () => {
      const page = await longPhone(width, height);
      const inset = width > height ? SIDE_INSETS : { left: 0, right: 0 };
      const misfits: string[] = [];
      for (const view of views) {
        await view.show(page);
        for (const m of await page.eval<string[]>(MISFITS(inset))) misfits.push(`${view.name}: ${m}`);
      }
      assert.deepEqual(misfits, [], misfits.join("\n"));
    });

    it(`at ${width} × ${height}, centres the glyph of every round mark within 0.75 px, and draws none as text`, async () => {
      // Reads the captures' pixels: Chrome decodes a PNG without a library. Opened first, so the phone is the tab in front, which draws.
      const lab = await browser.newPage(64, 64);
      pages.push(lab);
      const page = await longPhone(width, height);
      const off: string[] = [];
      const glyphs = new Set<string>();
      const measured = new Set<string>();
      const found = new Set<string>();
      for (const view of views.filter((v) => ["Needs you", "Projects", "a session's tasks"].includes(v.name))) {
        await view.show(page);
        const marks = await page.eval<{ count: number; names: string[]; textGlyphs: string[] }>(MARKS);
        for (const g of marks.textGlyphs) glyphs.add(g);
        for (let i = 0; i < marks.count; i++) {
          const name = marks.names[i] ?? "";
          found.add(name);
          // Brought into sight; a bar that still covers it (the tab bar, a session's foot, at the end of a short screen) hides for the capture.
          const box = await page.eval<{ x: number; y: number; width: number; height: number }>(`(async () => {
            const e = roundMarks[${i}]; e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            await new Promise((r) => requestAnimationFrame(r));
            const r = e.getBoundingClientRect();
            window.hidden = [];
            for (let top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); top && !e.contains(top); top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) {
              hidden.push([top, top.style.visibility]);
              top.style.visibility = 'hidden';
            }
            await new Promise((r) => requestAnimationFrame(r));
            return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
          })()`);
          const { data } = await page.send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
          await page.eval("for (const [el, was] of hidden) el.style.visibility = was");
          const ink = await inkOffset(lab, data);
          if (!ink) continue;
          measured.add(name);
          if (Math.abs(ink.dx) > 0.75 || Math.abs(ink.dy) > 0.75) off.push(`${view.name}: ${name} off by (${ink.dx}, ${ink.dy}) px`);
        }
      }
      for (const kind of ["span.tcount", "span.pv-wait-n", "i.st-m.you", "i.st-m.done", "i.st-m.wait"]) assert.ok([...measured].some((n) => n.startsWith(kind)), `a ${kind} measured, of ${[...found].join(", ")}`);
      assert.deepEqual([...found].filter((n) => !measured.has(n)), [], "every kind of round mark measured somewhere");
      // A glyph drawn as text sits where its font puts it, which differs on iOS: an SVG mask sits where it is drawn.
      const problems = [...[...glyphs].map((g) => `${g}, as text`), ...new Set(off)];
      assert.deepEqual(problems, [], problems.join("\n"));
    });

    it(`at ${width} × ${height}, keeps each tab's label on one line, as wide chosen as not`, async () => {
      const page = await longPhone(width, height);
      const labels = "[...document.querySelectorAll('.tabbar button > span:not(.tcount)')]";
      const widths = new Map<string, Set<number>>();
      const wrapped: string[] = [];
      for (const label of ["Needs you", "Sessions", "To review", "Projects", "History"]) {
        await tab(label)(page);
        const shown = await page.eval<{ text: string; width: number; lines: number }[]>(`${labels}.map((s) => {
          const range = document.createRange(); range.selectNodeContents(s);
          return { text: s.textContent, width: Math.round(s.getBoundingClientRect().width * 10) / 10, lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
        })`);
        for (const s of shown) {
          if (s.lines !== 1) wrapped.push(`${s.text} on ${s.lines} lines with ${label} chosen`);
          widths.set(s.text, (widths.get(s.text) ?? new Set()).add(s.width));
        }
      }
      assert.deepEqual(wrapped, []);
      assert.deepEqual([...widths].filter(([, w]) => w.size > 1).map(([t, w]) => `${t}: ${[...w].join(" / ")} px`), [], "choosing a tab does not change its label's width");
    });
  }

  it("on a phone, names a session's full context first in its strip chip, the fact in sight however long the session's name", async () => {
    const page = await longPhone(390, 844);
    const chip = `[...document.querySelectorAll('#strip > .chip')].find((c) => c.textContent.includes(${JSON.stringify(LONG.project)}))`;
    await page.waitFor(chip);
    assert.match(await page.eval<string>(`${chip}.textContent`), /^Context 93%/);
    const range = await page.eval<{ right: number; edge: number }>(`(() => {
      const c = ${chip}; const text = [...c.querySelectorAll('*'), c].flatMap((e) => [...e.childNodes]).find((n) => n.nodeType === 3 && n.textContent.includes('Context'));
      const r = document.createRange(); r.setStart(text, text.textContent.indexOf('Context')); r.setEnd(text, text.textContent.indexOf('%') + 1);
      return { right: r.getBoundingClientRect().right, edge: document.getElementById('strip').getBoundingClientRect().right };
    })()`);
    assert.ok(range.right <= range.edge, `"Context 93%" ends in the strip: ${range.right} <= ${range.edge}`);
  });

  it("titles a strip chip with its whole text only while the strip cuts it: on a phone, never on a wide window", async () => {
    const chip = `[...document.querySelectorAll('#strip > .chip')].find((c) => c.textContent.includes(${JSON.stringify(LONG.project)}))`;
    // Over every chip, then the context chip's title read, and those of the chips repeating their own text.
    const hovered = `(() => {
      for (const c of document.querySelectorAll('#strip > .chip')) c.dispatchEvent(new PointerEvent('pointerenter'));
      const c = ${chip};
      return { title: c.getAttribute('title'), text: c.textContent, repeated: [...document.querySelectorAll('#strip > .chip')].filter((o) => o !== c && o.title === o.textContent).map((o) => o.textContent) };
    })()`;
    const small = await longPhone(390, 844);
    await small.waitFor(`${chip} && document.getElementById('strip').textContent.includes('5 h limit')`);
    const cut = await small.eval<{ title: string | null; text: string; repeated: string[] }>(hovered);
    assert.equal(cut.title, cut.text, "cut on a phone: its title holds the whole");
    assert.deepEqual(cut.repeated, [], "no other chip's title repeats what it shows");
    const wide = await open();
    await wide.waitFor(`${chip} && document.getElementById('strip').textContent.includes('5 h limit')`);
    assert.deepEqual(await wide.eval<{ title: string | null; text: string; repeated: string[] }>(hovered), { ...cut, title: null }, "whole on a wide window: no title repeating it");
  });

  it("on a phone, keeps a scroll area's faded end through a redraw that changes nothing", async () => {
    const page = await longPhone(390, 844);
    await session(LONG.title)(page);
    const cut = "document.querySelector('#session .pchips').dataset.cut";
    await page.waitFor(`${cut} === 'end'`);
    // The panel's own redraw (renderPanel skips one that would draw the same), which morphs the row in place.
    const redrawn = await page.eval<string | undefined>(`import("/session.js").then(async (m) => {
      m.openSession(${JSON.stringify(LONG.id)});
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      return ${cut};
    })`);
    assert.equal(redrawn, "end", "the redraw keeps what layout.js measured");
  });

  it("marks a row's faded end when an image loads after the row was measured", async () => {
    const page = await longPhone(390, 844);
    // A narrow row measured while its image has no size yet; the image then loads with no DOM mutation.
    const cut = await page.eval<string | null>(`(async () => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const row = document.createElement('div');
      row.dataset.fade = 'x';
      Object.assign(row.style, { width: '100px', overflowX: 'auto', whiteSpace: 'nowrap' });
      const img = document.createElement('img');
      row.append(img);
      document.body.append(row);
      for (let i = 0; i < 2; i++) await frame();
      const loaded = new Promise((r) => img.addEventListener('load', r, { once: true }));
      img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="10"/>');
      await loaded;
      for (let i = 0; i < 2; i++) await frame();
      return row.dataset.cut ?? null;
    })()`);
    assert.equal(cut, "end", "the image that widened the row re-measures it");
  });
});
