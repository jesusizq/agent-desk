// What the key screens look like, against baselines drawn on the developer's machine: a change of
// layout or colour fails with a picture of where. `npm run visual:update` accepts an intended change.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { readOptionsReview, renderOptionsPage } from "../src/cli/review-options.ts";
import { Store } from "../src/store/store.ts";
import { Browser, findChrome, type Page } from "./browser.ts";
import { LONG_ASK, serve, tempHome } from "./helpers.ts";
import { allAgents, arrived, chooseOnPhone, DRAWN, FILTER, openFilter, openWindowMenu, sickMachine, STILL, toCard, toConversation } from "./page-harness.ts";
import { DOCS_BOARD, giveIds, INFRA_BOARD, INVOICES_BOARD, keepColors, SHOP_BOARD, writeBoards } from "./board-fixtures.ts";
import { sessionStarter } from "../src/server/start.ts";
import { fakeStart } from "./fake-start.ts";

/** The box of the field open in a card's window (card-edits.js). */
const EDIT_BOX = "document.querySelector('#session .cw-field textarea')";
/** The demo's now and the page's, frozen: every time the page shows is the same on every run. */
const NOW = "2026-11-10T10:30:00.000Z";
const BASELINES = path.join(import.meta.dirname, "visual", process.platform);
/** The Chrome and the fonts the baselines were drawn with. */
const RENDERER = path.join(BASELINES, "renderer.json");
const OUT = path.join(os.tmpdir(), "agent-desk-visual");
const UPDATE = process.env.UPDATE_VISUAL === "1";
/** A channel off by more than this (of 255) counts its pixel as changed: a colour nudged by 3% already is. */
const CHANNEL_TOLERANCE = 8;
/** Changed pixels a screen may have: the logo's SVG edges rasterize up to 3 differently from run to run; a moved box changes hundreds. */
const ALLOWED_PIXELS = 16;

const chrome = findChrome();
function skipped(): string | false {
  // Fonts, their hinting and Chrome's version are the machine's: CI draws text differently from the baselines.
  if (process.env.CI) return "the baselines are drawn on the developer's machine, whose fonts CI does not have";
  if (!chrome) return "no Chrome found (set AGENT_DESK_CHROME)";
  if (!UPDATE && !fs.existsSync(RENDERER)) return `no baselines for ${process.platform} in ${BASELINES}: \`npm run visual:update\` draws them`;
  return false;
}

type Renderer = { chrome: string; fonts: string[] };
type Device = "desktop" | "phone";
type Theme = "light" | "dark";
/** The demo desk a screen opens, as `before` prepares each: `busy` unless it says otherwise. */
type Desk = "busy" | "marked" | "sent" | "activity" | "servers" | "moving" | "sick" | "asking" | "left" | "closed" | "alone" | "start";
/** `moving`: on boards of its own, which its show moves cards of. `boards: "hand"`: on boards of its own a hand edit changed (handBoards). */
type Screen = { name: string; device: Device; theme: Theme; desk?: Desk; boards?: boolean | "hand"; show?: (page: Page) => Promise<void> };
const SIZES: Record<Device, { width: number; height: number; deviceScaleFactor: number; mobile: boolean }> = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
  // Twice the pixels, as a phone draws them; three times would only make the files larger.
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
};

/**
 * Runs before the page's own scripts: a frozen clock, the browser's first visit (Auto theme, nothing kept), and no
 * result marked seen: the desks are shared, and a window opened on one screen would take them off the board of the next.
 */
const FIRST_VISIT = `(() => {
  const now = Date.parse(${JSON.stringify(NOW)});
  const Real = Date;
  window.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  };
  localStorage.clear();
  const real = window.fetch;
  window.fetch = (url, init) => (String(url) === "/api/results/seen" ? new Promise(() => {}) : real(url, init));
})()`;

/** Waits for the fonts, the pictures and every finite animation, and holds the endless ones at their start. */
const SETTLE = `(async () => {
  await document.fonts.ready;
  await Promise.all([...document.images].filter((i) => i.src && i.checkVisibility()).map((i) => i.decode()));
  for (;;) {
    const moving = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
    if (!moving.length) break;
    // A redraw cancels an animation, whose finished promise then rejects: either way it no longer moves.
    await Promise.allSettled(moving.map((a) => a.finished));
  }
  for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().iterations === Infinity) (a.pause(), (a.currentTime = 0));
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
})()`;

/** A page a session made with its options marked for the desk's controls, in its own plain style. */
const MARKED_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Empty cart headline</title>
<style>body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 20px; background: #f6f7f9; color: #1d2330 } h1 { font-size: 20px; margin: 0 0 16px }
article { background: #fff; border: 1px solid #dde1e8; border-radius: 12px; padding: 16px; margin: 0 0 12px } article p { margin: 0; font-size: 18px }
@media (prefers-color-scheme: dark) { body { background: #12151b; color: #e4e7ec } article { background: #1a1e26; border-color: #2c323d } }</style></head><body>
<h1>Empty cart headline</h1>
<section data-agent-desk-group="Which headline for the empty cart?">
<article data-agent-desk-option="A"><p>Your cart is empty.</p></article>
<article data-agent-desk-option="B"><p>Nothing here yet. Find something you like.</p></article>
<article data-agent-desk-option="C"><p>Your cart is empty! Start shopping →</p></article>
</section></body></html>`;

/** A session's options data, as agent-desk review --options reads it: three variants with screenshots, and one more question. */
const PAY_OPTIONS = readOptionsReview(
  {
    intro: "Three pay buttons for the checkout.\nSame text and size; only the style changes.",
    questions: [
      {
        title: "Which pay button?",
        options: [
          { label: "A", title: "Solid green", text: "Highest contrast. Matches the success colour.", images: ["pay-button-a.png"], recommended: true },
          { label: "B", title: "Brand purple", images: ["pay-button-b.png"] },
          { label: "C", title: "Outline", text: "Quieter; may read as secondary.", images: ["pay-button-c.png"] },
        ],
      },
      { title: "Show the card logos under it?", options: [{ label: "Yes", title: "Visa, Mastercard, Apple Pay" }, { label: "No", title: "Only the lock icon" }] },
    ],
  },
  "PAY_OPTIONS",
);

const desktop = (name: string, extra: Omit<Screen, "name" | "device" | "theme"> = {}): Screen[] =>
  (["light", "dark"] as const).map((theme) => ({ name: `${name}-${theme}`, device: "desktop", theme, ...extra }));

describe("what the page looks like", { skip: skipped() }, () => {
  let browser: Browser;
  let desks: Record<Desk, { store: Store; base: string }>;
  const closers: (() => Promise<void>)[] = [];
  let boards = "";
  const noBoards = process.env.AGENT_DESK_BOARDS;
  /** Compares two PNGs in Chrome itself, which decodes and encodes them without a PNG library. */
  let lab: Page;
  let renderer: Renderer;
  /** Why this machine cannot be compared with the baselines, if it cannot. */
  let mismatch: string | undefined;
  let recorded: Renderer | undefined;
  const pages: Page[] = [];

  /** The demo store at the frozen now, with a clock of its own for what is written later. */
  function demoStore(): Store {
    const home = path.join(tempHome(), "store");
    execFileSync(process.execPath, [path.join(import.meta.dirname, "../scripts/demo.ts"), home, NOW]);
    let t = Date.parse(NOW) + 1000;
    return new Store(home, () => new Date((t += 1)));
  }

  before(async () => {
    const busy = demoStore();
    // A session the developer can write to while it works, so its panel shows the composer.
    busy.updateSession("demo-checkout", (s) => ({ ...s, takesMessagesWhileWorking: true }));
    // The busy desk and one more review, whose page marks its options for the desk's controls.
    const marked = demoStore();
    marked.publishReview({ sessionId: "demo-checkout", title: "Empty cart headline", html: MARKED_PAGE, separate: true });
    // And one the desk drew itself from a session's options data, with its screenshots.
    const drawn = renderOptionsPage("Pay button variant", PAY_OPTIONS, path.join(import.meta.dirname, "../scripts/demo-images"));
    marked.publishReview({ sessionId: "demo-checkout", title: "Pay button variant", html: drawn.html, separate: true });
    // The busy desk and two messages sent from the desk to a session at work: one it took, one still waiting on the desk.
    const sent = demoStore();
    sent.updateSession("demo-checkout", (s) => ({ ...s, takesMessagesWhileWorking: true }));
    sent.messageFromDesk("demo-checkout", "Keep the summary sticky while the cart scrolls.");
    sent.takeInbox("demo-checkout");
    sent.messageFromDesk("demo-checkout", "Use the same lock as takeInbox for the summary writes.");
    // The busy desk and what the checkout session did between its replies: its agents' reports and its steps.
    const activity = demoStore();
    for (const m of [
      { from: "agent", sender: "pay-button: variant A", text: "Variant A in Storybook." },
      { from: "agent", sender: "pay-button: variants B and C", text: "Variants B and C in Storybook." },
      { from: "session", text: "Storybook is up; waiting on e2e.", step: true },
      { from: "agent", sender: "e2e: checkout suite", text: "The suite failed: the disk is full." },
    ] as const) activity.addMessage({ sessionId: "demo-checkout", ...m });
    activity.addMessage({ sessionId: "demo-checkout", from: "session", text: "The e2e run failed: the **disk is full**. See what the traces take:\n\n```\n! du -sh test-results/traces\n```" });
    // The busy desk with all the window can show: five local servers on the checkout session, two shown and the rest
    // folded; two sessions in tmux, and instructions suggested for /compact.
    const withServers = demoStore();
    for (const id of ["demo-checkout", "demo-iva"]) {
      withServers.updateSession(id, (s) => ({ ...s, tmux: { socket: "/tmp/tmux-1000/default", pane: "%3", clients: [] } }));
    }
    withServers.updateSession("demo-iva", (s) => ({ ...s, compactInstructions: { text: "keep the rounding decision and the credit note test", at: NOW } }));
    for (const [name, port] of [["next dev", 3000], ["python3 -m http.server", 8000], ["@storybook/cli dev", 6007]] as const) {
      withServers.addService({ sessionId: "demo-checkout", name, url: `http://localhost:${port}` });
    }
    // The busy desk and a session of the web shop at work that holds no card on its board.
    const moving = demoStore();
    moving.upsertSession({ id: "demo-cart", provider: "Claude Code", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "cart test fixes", terminal: "vscode", state: "working", startedAt: NOW });
    moving.updateSession("demo-cart", (s) => ({ ...s, workedWithoutCardAt: NOW }));
    // The busy desk on a machine past its cores' load and short of memory: two warnings in the bell's menu.
    const sick = demoStore();
    // The busy desk once the session that waited longest ends its turn asking, its options each with a description.
    const asking = demoStore();
    for (const q of asking.openQuestions()) asking.dismiss(q.id);
    asking.addMessage({ sessionId: "demo-checkout", from: "session", text: LONG_ASK.message });
    asking.ask({ sessionId: "demo-checkout", kind: "waiting", ...LONG_ASK.question });
    // The busy desk two days after the session on the webhooks card ended, its agents never finished.
    const left = demoStore();
    left.updateSession("demo-pagos", (s) => ({ ...s, state: "ended", endedAt: new Date(Date.parse(NOW) - 2 * 24 * 3_600_000).toISOString() }));
    // The busy desk with two projects closed: one a moment ago, after its board's last change, one eight days before.
    const closed = demoStore();
    closed.changeClosedProjects(() => [{ name: "docs-site", closedAt: new Date(Date.parse(NOW) - 60_000).toISOString() }, { name: "infra", closedAt: new Date(Date.parse(NOW) - 8 * 24 * 3_600_000).toISOString() }]);
    // The busy desk with one project left open: the invoices' session ended two minutes ago, its project closed a minute ago.
    const alone = demoStore();
    alone.updateSession("demo-iva", (s) => ({ ...s, state: "ended", endedAt: new Date(Date.parse(NOW) - 120_000).toISOString() }));
    alone.changeClosedProjects(() => [{ name: "invoices-api", closedAt: new Date(Date.parse(NOW) - 60_000).toISOString() }]);
    // The busy desk that starts sessions: a fake adapter and tool on a private tmux server, and a projects folder of its own.
    const starts = fakeStart("Claude Code");
    for (const d of ["personal/miniaturz", "personal/recipes", "work/client-portal", "solo"]) fs.mkdirSync(path.join(starts.projects, d), { recursive: true });
    closers.push(async () => starts.close());
    const desk = async (store: Store, machine?: Parameters<typeof serve>[3], start?: Parameters<typeof serve>[5]) => {
      const served = await serve(store, undefined, undefined, machine, undefined, start);
      closers.push(served.close);
      return { store, base: served.base };
    };
    desks = { busy: await desk(busy), marked: await desk(marked), sent: await desk(sent), activity: await desk(activity), servers: await desk(withServers), moving: await desk(moving), sick: await desk(sick, sickMachine()), asking: await desk(asking), left: await desk(left), closed: await desk(closed), alone: await desk(alone), start: await desk(demoStore(), undefined, sessionStarter(starts.setup)) };
    boards = mockBoards();
    // A desktop screen is drawn as a computer with a mouse draws it: what a hover tells is in its tooltip, not written out.
    browser = await Browser.launch(chrome ?? "", { mouse: true });
    lab = await browser.newPage(64, 64);
    renderer = await measureRenderer();
    if (UPDATE) {
      fs.mkdirSync(BASELINES, { recursive: true });
      fs.writeFileSync(RENDERER, `${JSON.stringify(renderer, null, 2)}\n`);
      return;
    }
    const kept: unknown = JSON.parse(fs.readFileSync(RENDERER, "utf8"));
    const valid = (v: unknown): v is Renderer => typeof v === "object" && v !== null && "chrome" in v && typeof v.chrome === "string" && "fonts" in v && Array.isArray(v.fonts) && v.fonts.every((f) => typeof f === "string");
    if (!valid(kept)) throw new Error(`${RENDERER} is not { chrome, fonts }: draw it again with \`npm run visual:update\``);
    recorded = kept;
    if (recorded.fonts.join() !== renderer.fonts.join()) {
      mismatch = `this machine draws the page with ${renderer.fonts.join(", ")}; the baselines in ${BASELINES} were drawn with ${recorded.fonts.join(", ")}`;
    }
  });
  afterEach(async () => {
    const done = pages.splice(0);
    await Promise.all(done.map((page) => page.close()));
    for (const page of done) assert.deepEqual(page.errors, [], "the page reports no errors");
  });
  after(async () => {
    try {
      await browser?.close();
    } finally {
      await Promise.all(closers.map((close) => close()));
    }
  });

  /**
   * The Projects mock's boards in a folder of their own, each with a fixed colour, changed three minutes before the frozen now; `ids`, the web
   * shop's cards a window shows as they are written given ids of their own, the same on every run (the first write
   * draws the others').
   */
  function mockBoards(ids = false): string {
    const root = path.join(tempHome(), "boards");
    writeBoards(root, { "web-shop": SHOP_BOARD, "invoices-api": INVOICES_BOARD, "docs-site": DOCS_BOARD, infra: INFRA_BOARD });
    keepColors(root, { "web-shop": "#a855f7", "invoices-api": "#14b8a6", "docs-site": "#84cc16", infra: "#f01678" });
    if (ids) giveIds(root, "web-shop", { "Order summary beside the cart": "a3f9c1", "Coupon field": "b7e2d4" });
    const changed = new Date(Date.parse(NOW) - 3 * 60_000);
    for (const project of ["web-shop", "invoices-api", "docs-site", "infra"]) fs.utimesSync(path.join(root, project, "board.md"), changed, changed);
    return root;
  }

  /**
   * The mock's boards as the web shop's was after a write and then a hand edit, every id fixed: the write's text kept as
   * board.last (with "Old drawer", #c4d5e6), then board.md changed by hand: that card gone, Coupon field's line copied
   * into Done (#b7e2d4 twice), and a card with an id the board never gave (#ff0000).
   */
  function handBoards(): string {
    const root = mockBoards(true);
    const dir = path.join(root, "web-shop");
    const file = path.join(dir, "board.md");
    const written = fs.readFileSync(file, "utf8").replace("- Saved cards\n", "- Saved cards\n- Old drawer #c4d5e6\n");
    const sha = createHash("sha256").update(written).digest("hex");
    fs.writeFileSync(path.join(dir, "board.last"), written, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, "history.jsonl"), `${JSON.stringify({ at: "2026-11-10T10:20:00.000Z", by: { desk: true }, what: 'move "Saved cards" to Todo', after: sha })}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, "board.json"), `${JSON.stringify({ id: "0123456789abcdef", given: ["a3f9c1", "b7e2d4", "c4d5e6"] })}\n`, { mode: 0o600 });
    fs.writeFileSync(file, written.replace("- Old drawer #c4d5e6\n", "- Wrap #ff0000\n").replace("## Done\n", "## Done\n- Coupon field #b7e2d4\n"), { mode: 0o600 });
    const changed = new Date(Date.parse(NOW) - 3 * 60_000);
    fs.utimesSync(file, changed, changed);
    return root;
  }

  /** The desk as `device` shows it, in `theme`, drawn and at rest. */
  async function open(device: Device, theme: Theme, desk: Desk = "busy"): Promise<Page> {
    const size = SIZES[device];
    const page = await browser.newPage(size.width, size.height);
    pages.push(page);
    await page.send("Emulation.setDeviceMetricsOverride", size);
    const touch = device === "phone";
    if (touch) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const pointer = touch ? [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] : [];
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }, ...pointer] });
    await page.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Madrid" });
    await page.send("Emulation.setLocaleOverride", { locale: "en-GB" });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: FIRST_VISIT });
    await page.goto(desks[desk].base + "/");
    await page.waitFor(DRAWN);
    await page.waitFor(`document.documentElement.dataset.theme === '${theme}'`);
    // Inherited by every box: a blinking caret would make two captures differ.
    await page.eval("document.documentElement.style.caretColor = 'transparent'");
    return page;
  }

  /** The platform fonts the busy desk's text is drawn with, and the Chrome drawing it. */
  async function measureRenderer(): Promise<Renderer> {
    const page = await open("desktop", "light");
    const { product } = await browser.send<{ product: string }>("Browser.getVersion");
    await page.send("DOM.enable");
    await page.send("CSS.enable");
    const { root } = await page.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: -1 });
    const { nodeIds } = await page.send<{ nodeIds: number[] }>("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "body *" });
    const fonts = new Set<string>();
    for (const nodeId of nodeIds) {
      const { fonts: used } = await page.send<{ fonts: { postScriptName: string }[] }>("CSS.getPlatformFontsForNode", { nodeId });
      for (const f of used) fonts.add(f.postScriptName);
    }
    await page.close();
    pages.splice(pages.indexOf(page), 1);
    assert.deepEqual(page.errors, [], "the page reports no errors");
    return { chrome: product, fonts: [...fonts].sort() };
  }

  /** The viewport once it no longer changes: two captures in a row alike, the pointer parked on the header's empty middle. */
  async function capture(page: Page, device: Device): Promise<Buffer> {
    await page.send("Page.bringToFront");
    if (device === "desktop") {
      const [x, y] = await page.eval<[number, number]>("(() => { const r = document.querySelector('.top .spacer').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    }
    let last: Buffer | undefined;
    for (let i = 0; i < 10; i++) {
      await page.eval(SETTLE);
      const shot = await page.screenshot();
      if (last?.equals(shot)) return shot;
      last = shot;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error("the screen kept changing over 10 captures: something on it moves or keeps loading");
  }

  /** How many pixels differ beyond the tolerance, and a picture of them: magenta on a faded baseline. */
  async function compare(baseline: Buffer, actual: Buffer): Promise<{ size?: string; changed: number; diff?: Buffer }> {
    const r = await lab.eval<{ size?: string; changed: number; diff?: string }>(`(async () => {
      const load = async (b64) => createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const [a, b] = await Promise.all([load(${JSON.stringify(baseline.toString("base64"))}), load(${JSON.stringify(actual.toString("base64"))})]);
      if (a.width !== b.width || a.height !== b.height) return { size: a.width + "x" + a.height + " drawn " + b.width + "x" + b.height, changed: a.width * a.height };
      const pixels = (img) => { const c = new OffscreenCanvas(img.width, img.height).getContext("2d"); c.drawImage(img, 0, 0); return c.getImageData(0, 0, img.width, img.height).data; };
      const [pa, pb] = [pixels(a), pixels(b)];
      const out = new ImageData(a.width, a.height);
      let changed = 0;
      for (let i = 0; i < pa.length; i += 4) {
        const off = Math.abs(pa[i] - pb[i]) > ${CHANNEL_TOLERANCE} || Math.abs(pa[i + 1] - pb[i + 1]) > ${CHANNEL_TOLERANCE} || Math.abs(pa[i + 2] - pb[i + 2]) > ${CHANNEL_TOLERANCE};
        if (off) changed++;
        const grey = 255 - (255 - (pa[i] + pa[i + 1] + pa[i + 2]) / 3) * 0.25;
        out.data.set(off ? [255, 0, 255, 255] : [grey, grey, grey, 255], i);
      }
      if (!changed) return { changed };
      const canvas = new OffscreenCanvas(a.width, a.height);
      canvas.getContext("2d").putImageData(out, 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      let s = "";
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { changed, diff: btoa(s) };
    })()`);
    return { ...(r.size ? { size: r.size } : {}), changed: r.changed, ...(r.diff ? { diff: Buffer.from(r.diff, "base64") } : {}) };
  }

  const screens: Screen[] = [
    // The page as it opens: on the boards, the oldest question open in its session's card in Waiting on you.
    ...desktop("board", { boards: true }),
    // A card In progress whose session ended, with agents that did not finish: left, since when; under it, one of a session the desk does not know.
    ...desktop("board-left", { boards: true, desk: "left", show: (page) => showProjects(page, ["web-shop"]) }),
    // Without boards: the line of projects off the board with their sessions, and the sessions as dotted cards.
    { name: "board-no-boards-light", device: "desktop", theme: "light" },
    ...desktop("projects-two", { boards: true, show: (page) => showProjects(page, ["invoices-api", "web-shop"]) }),
    // A question as its message was written, in its session's card.
    ...desktop("ask-order", { boards: true, desk: "asking" }),
    ...(["light", "dark"] as const).map((theme): Screen => ({ name: `phone-ask-order-${theme}`, device: "phone", theme, boards: true, desk: "asking", show: (page) => page.eval("document.querySelector('.next').scrollIntoView()") })),
    { name: "phone-projects-all", device: "phone", theme: "light", boards: true, show: (page) => showProjects(page, []) },
    { name: "phone-projects-two", device: "phone", theme: "light", boards: true, show: (page) => showProjects(page, ["invoices-api", "web-shop"]) },
    // Closing a project: its menu's item turned into its question, and the list of the projects closed, opened from the filter's last entry.
    ...desktop("projects-close-ask", { boards: true, show: (page) => askToClose(page, false) }),
    { name: "phone-projects-close-ask", device: "phone", theme: "light", boards: true, show: (page) => askToClose(page, true) },
    ...desktop("projects-closed-list", { boards: true, desk: "closed", show: (page) => openClosedList(page, false) }),
    { name: "phone-projects-closed-list", device: "phone", theme: "light", boards: true, desk: "closed", show: (page) => openClosedList(page, true) },
    // Starting a session: the window from the top bar, its list of where open; then from the web shop's menu, a message typed.
    ...desktop("start-list", { desk: "start", show: (page) => openStart(page, false) }),
    { name: "phone-start-list", device: "phone", theme: "light", desk: "start", show: (page) => openStart(page, true) },
    ...desktop("start-ready", { desk: "start", boards: true, show: (page) => startHere(page, false) }),
    { name: "phone-start-ready", device: "phone", theme: "light", desk: "start", boards: true, show: (page) => startHere(page, true) },
    // One project open and no filter: its header with the way to close it, and Closed on the header's first row.
    { name: "phone-projects-one-open", device: "phone", theme: "light", desk: "alone" },
    // As it opens: the cards that need the developer unfolded, the oldest question open in its session's; the rest folded.
    { name: "phone-board", device: "phone", theme: "light", boards: true },
    // The quick switcher open: a list under its button on a computer, a sheet from the bottom on a phone, no veil in either.
    ...desktop("switcher", {
      boards: true,
      show: async (page) => {
        await page.click("#sessions");
        await page.waitFor(arrived("switcher"));
      },
    }),
    {
      name: "phone-switcher",
      device: "phone",
      theme: "light",
      boards: true,
      show: async (page) => {
        await page.tap("#sessions");
        await page.waitFor(arrived("switcher"));
      },
    },
    // Its end: the columns stacked, each project folded to a line, and the credit last.
    { name: "phone-board-end", device: "phone", theme: "light", boards: true, show: (page) => page.eval("scrollTo(0, document.documentElement.scrollHeight)") },
    // Moving cards: the bar after a drop, the Waiting window, «Move to…» by a card from the keyboard, and on a phone its sheet and bar.
    { name: "projects-move-bar-light", device: "desktop", theme: "light", boards: true, desk: "moving", show: (page) => moveCard(page, "todo", "Todo") },
    { name: "projects-move-waits-light", device: "desktop", theme: "light", boards: true, desk: "moving", show: (page) => moveCard(page, "waiting", "Doing") },
    { name: "projects-move-menu-light", device: "desktop", theme: "light", boards: true, desk: "moving", show: (page) => openMoveTo(page, false) },
    { name: "phone-projects-move-sheet", device: "phone", theme: "light", boards: true, desk: "moving", show: (page) => openMoveTo(page, true) },
    {
      name: "phone-projects-move-bar",
      device: "phone",
      theme: "light",
      boards: true,
      desk: "moving",
      show: async (page) => {
        await openMoveTo(page, true);
        await page.tap("#board-move .mv-row", "To do");
        await page.waitFor(`document.querySelector('#move-bar .mv-bar') && !document.getElementById('board-move').open && ${STILL}`);
      },
    },
    // Quick add: the line open over To do with its list of projects; a card added, the line still open; a title a card has.
    ...desktop("projects-add", { boards: true, desk: "moving", show: (page) => quickAdd(page, { list: true }) }),
    { name: "projects-add-bar-light", device: "desktop", theme: "light", boards: true, desk: "moving", show: (page) => quickAdd(page, { title: "Gift cards", says: "Added" }) },
    { name: "projects-add-taken-light", device: "desktop", theme: "light", boards: true, desk: "moving", show: (page) => quickAdd(page, { chosen: "web-shop", title: "Saved cards", taken: true }) },
    { name: "phone-projects-add", device: "phone", theme: "light", boards: true, desk: "moving", show: (page) => quickAdd(page, { phone: true, title: "Gift cards", says: "Added" }) },
    { name: "phone-projects-add-taken", device: "phone", theme: "dark", boards: true, desk: "moving", show: (page) => quickAdd(page, { phone: true, title: "Saved cards", taken: true }) },
    // A card deleted from its window: the bar, with its Undo.
    ...desktop("projects-delete-bar", { boards: true, desk: "moving", show: (page) => deleteCard(page) }),
    { name: "phone-projects-delete-bar", device: "phone", theme: "light", boards: true, desk: "moving", show: (page) => deleteCard(page, true) },
    // A hand edit of board.md: the notice of the card it took away, in its project until answered, and the two cards
    // carrying one id marked; «Edit file» opened on that board, its questions asked beside the text.
    { name: "projects-hand-change-light", device: "desktop", theme: "light", boards: "hand", desk: "moving", show: (page) => showProjects(page, []) },
    { name: "phone-projects-hand-change", device: "phone", theme: "light", boards: "hand", desk: "moving", show: (page) => page.eval("document.querySelector('.pv-lost').scrollIntoView({ block: 'center' })") },
    ...desktop("board-file", { boards: "hand", desk: "moving", show: (page) => openBoardFile(page, false) }),
    { name: "phone-board-file", device: "phone", theme: "light", boards: "hand", desk: "moving", show: (page) => openBoardFile(page, true) },
    // The machine's warnings, the bell counting them.
    {
      name: "alerts-menu-light",
      device: "desktop",
      theme: "light",
      desk: "sick",
      show: async (page) => {
        await page.waitFor("document.getElementById('alerts').dataset.warnings === '2 warnings'");
        await page.click("#alerts");
        await page.waitFor(`!document.getElementById('alerts-menu').hidden && ${STILL}`);
      },
    },
    // Text whose box is gone, under the switches: the bell does not count it.
    {
      name: "unsent-text-dark",
      device: "phone",
      theme: "dark",
      show: async (page) => {
        await page.eval(`import("/drafts.js").then((m) => {
          m.writeDraft("message-gone", "Keep the retries at a day: a week fills the queue when the provider is down, and what matters is that nothing is charged twice. " + "Write it in the runbook too. ".repeat(6));
          m.writeDraft("waits-web-shop/Renamed since", "the bank's approval");
          return import("/state.js").then((s) => s.page.render());
        })`);
        await page.click("#alerts");
        await page.waitFor(`!document.getElementById('alerts-menu').hidden && document.querySelector('#unsent [data-cut]') && ${STILL}`);
      },
    },
    ...desktop("session-agents", {
      show: async (page) => {
        await openCheckout(page, false);
        await allAgents(page);
        await page.waitFor("document.querySelectorAll('#session .atimeline .abar').length === 5");
      },
    }),
    ...desktop("session-branches", {
      show: async (page) => {
        await openCheckout(page, false);
        await allAgents(page);
        await page.waitFor("document.querySelectorAll('#session .branches-sec .brow').length === 4");
        await page.eval("document.querySelector('#session .branches-sec').scrollIntoView({ block: 'end' })");
      },
    }),
    ...desktop("session-composer", {
      show: async (page) => {
        await openCheckout(page, false);
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .chat-footer textarea')`);
        // Focused with a draft: the ring is the whole rounded box's. (The frozen clock holds off the panel's redraws after
        // its scroll, so a picture is shown in the open question's box instead.)
        await page.eval(`(() => {
          const t = document.querySelector("#session .chat-footer textarea");
          t.value = "Variant B reads best: keep its padding, drop A and C.";
          t.dispatchEvent(new Event("input", { bubbles: true }));
          t.focus();
        })()`);
        await page.waitFor("document.activeElement?.matches('#session .chat-footer textarea')");
      },
    }),
    {
      name: "needs-composer-light",
      device: "desktop",
      theme: "light",
      show: async (page) => {
        // In the open question's card, a picture and a draft of several lines: both inside the rounded box, the text grown, its buttons at its foot.
        await page.eval(`(() => {
          const c = document.createElement("canvas");
          c.width = 320; c.height = 200;
          const g = c.getContext("2d");
          g.fillStyle = "#e8ecf4"; g.fillRect(0, 0, 320, 200);
          g.fillStyle = "#4f46e5"; g.fillRect(24, 140, 120, 36);
          const png = Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]), (ch) => ch.charCodeAt(0));
          const data = new DataTransfer();
          data.items.add(new File([png], "pay.png", { type: "image/png" }));
          document.querySelector(".next .answer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        await page.waitFor("document.querySelector('.next .answer .attached img')?.complete");
        await page.eval(`(() => {
          const t = document.querySelector(".next .answer textarea");
          t.value = "Per line, as the PDF does.\\nKeep a test that checks the total against the PDF for three lines of €0.333.\\nThen tell me the diff.";
          t.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        // Its card is below the web shop's, which waits longer: the box is brought into view.
        await page.eval(`document.querySelector(".next .answer").scrollIntoView({ block: "center" })`);
        await page.waitFor(`document.querySelector('.next .answer textarea').offsetHeight > 60 && ${STILL}`);
      },
    },
    ...desktop("result-compare", {
      show: async (page) => {
        const r = desks.busy.store.listResults().find((x) => x.title === "Checkout: before and after");
        assert.ok(r, "the demo has its before and after");
        await page.eval(`location.hash = "#r=${r.id}"`);
        // The compare shows once both its pictures are decoded.
        await page.waitFor(`${arrived("result")} && document.querySelector('#result .compare')?.checkVisibility({ visibilityProperty: true })`);
      },
    }),
    {
      name: "phone-needs-you-review",
      device: "phone",
      theme: "light",
      show: async (page) => {
        // On the card of its session, a review round not opened yet with its Open button, which a phone shows too.
        await page.waitFor(reviewLine("Landing hero headlines"));
        await page.eval(`${reviewLine("Landing hero headlines")}.scrollIntoView({ block: 'center' })`);
        await page.waitFor(STILL);
      },
    },
    // The window: a card whose session asks, beside its conversation; one at work, with agents, previews and results;
    // one no session holds; and on a phone its two tabs, the card's scrolled to its end.
    ...desktop("window-asks", { boards: true, desk: "servers", show: (page) => openWindow(page, "Per-line VAT rounding") }),
    ...desktop("window-busy", { boards: true, desk: "servers", show: (page) => openWindow(page, "Order summary beside the cart") }),
    { name: "window-no-session-light", device: "desktop", theme: "light", boards: true, desk: "servers", show: (page) => openWindow(page, "Coupon field") },
    { name: "phone-window", device: "phone", theme: "dark", boards: true, desk: "servers", show: (page) => openWindow(page, "Order summary beside the cart") },
    {
      name: "phone-window-agents",
      device: "phone",
      theme: "light",
      boards: true,
      desk: "servers",
      show: async (page) => {
        await openWindow(page, "Order summary beside the cart");
        await toCard(page);
      },
    },
    {
      name: "phone-window-card",
      device: "phone",
      theme: "dark",
      boards: true,
      desk: "servers",
      show: async (page) => {
        await openWindow(page, "Order summary beside the cart");
        await toCard(page);
        await page.eval("(() => { const c = document.querySelector('#session .win-card'); c.scrollTop = c.scrollHeight; })()");
        await page.waitFor(STILL);
      },
    },
    // A card changed in its window (card-edits.js): beside its session's conversation, a subtask ticked (the bar's
    // Undo over the card's column), another's field open and the pencil and × of a row reached from the keyboard
    // (capture moves the pointer away: hover is the page tests'); alone, its title's field; on a phone, a subtask's
    // field with Save and Remove under the bar of a tick, and a title the board refused, said under its field.
    {
      name: "window-edit-light",
      device: "desktop",
      theme: "light",
      boards: true,
      desk: "moving",
      show: async (page) => {
        await openWindow(page, "Order summary beside the cart");
        await tickIn(page, "Checkout e2e suite green");
        await page.click("#session .cw-st .cw-ed", "Pay button variants");
        await page.waitFor(`document.activeElement === ${EDIT_BOX}`);
        await page.eval(`[...document.querySelectorAll('#session .cw-st')].find((li) => li.textContent.includes('Summary column')).querySelector('.cw-act').focus()`);
        await page.waitFor(STILL);
      },
    },
    {
      name: "window-edit-title-dark",
      device: "desktop",
      theme: "dark",
      boards: true,
      desk: "moving",
      show: async (page) => {
        await openWindow(page, "Try the new checkout on staging");
        await page.click("#session h3 .cw-ed");
        await page.waitFor(`document.activeElement === ${EDIT_BOX}`);
        await page.type(", with the client's own test cards");
        await page.waitFor(STILL);
      },
    },
    {
      name: "phone-window-edit",
      device: "phone",
      theme: "light",
      boards: true,
      desk: "moving",
      show: async (page) => {
        await openWindow(page, "Coupon field");
        await tickIn(page, "Validation", true);
        await page.tap("#session .cw-st .cw-ed", "Field");
        await page.waitFor(`${EDIT_BOX}?.value === 'Field' && ${STILL}`);
      },
    },
    {
      name: "phone-window-rename-taken",
      device: "phone",
      theme: "dark",
      boards: true,
      desk: "moving",
      show: async (page) => {
        await openWindow(page, "Coupon field");
        await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/rename") ? Promise.resolve(new Response('{"error":"a card has this title","taken":true}', { status: 422 })) : real(url, init)); })()`);
        await page.tap("#session h3 .cw-ed");
        await page.waitFor(EDIT_BOX);
        await page.eval(`${EDIT_BOX}.focus(); ${EDIT_BOX}.select()`);
        await page.type("Saved cards");
        await page.tap("#session .cw-field .cw-do button", "Save");
        await page.waitFor(`document.querySelector('#session .cw-field .pv-add-why') && !document.querySelector('#session .cw-field[aria-busy]') && ${STILL}`);
      },
    },
    {
      name: "phone-session-branches",
      device: "phone",
      theme: "light",
      show: async (page) => {
        await openCheckout(page, true);
        await allAgents(page);
        await page.waitFor("document.querySelectorAll('#session .branches-sec .brow').length === 4");
        await page.eval("document.querySelector('#session .branches-sec').scrollIntoView({ block: 'end' })");
      },
    },
    {
      name: "phone-session-composer",
      device: "phone",
      theme: "light",
      show: async (page) => {
        await openCheckout(page, true);
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .chat-footer textarea')`);
      },
    },
    ...desktop("review-open", { show: (page) => openReview(page, "Checkout copy proposals") }),
    ...desktop("review-send", {
      show: async (page) => {
        await openReview(page, "Checkout copy proposals");
        await page.click(".rv-send");
        await page.waitFor(`${arrived("review-send")} && document.querySelector('.rv-answers pre')`);
        // The developer's note, shown after the line exactly as it goes.
        await page.eval("(() => { const t = document.querySelector('.rv-note textarea'); t.value = 'Drop 2 and 5. Iterate 3: keep it under six words.'; t.dispatchEvent(new Event('input')); })()");
        await page.waitFor("document.querySelector('#review-send .rv-line-text').textContent.endsWith('under six words.')");
        await sameId(page);
      },
    }),
    { name: "phone-review-open", device: "phone", theme: "light", show: (page) => openReview(page, "Checkout copy proposals", true) },
    {
      name: "phone-review-send",
      device: "phone",
      theme: "dark",
      show: async (page) => {
        await openReview(page, "Landing hero headlines", true);
        await page.tap(".rv-send");
        await page.waitFor(`${arrived("review-send")} && document.querySelector('#review-send input[value=other]').checked`);
        await sameId(page);
      },
    },
    ...desktop("review-options", { desk: "marked", show: (page) => markOptions(page, false) }),
    { name: "phone-review-options", device: "phone", theme: "light", desk: "marked", show: (page) => markOptions(page, true) },
    ...desktop("review-drawn", { desk: "marked", show: (page) => openDrawn(page, false) }),
    { name: "phone-review-drawn", device: "phone", theme: "dark", desk: "marked", show: (page) => openDrawn(page, true) },
    { name: "phone-sent-menu", device: "phone", theme: "light", desk: "sent", show: (page) => holdSent(page, "same lock") },
    { name: "phone-sent-menu-read", device: "phone", theme: "dark", desk: "sent", show: (page) => holdSent(page, "sticky") },
    {
      name: "phone-sent-edit",
      device: "phone",
      theme: "light",
      desk: "sent",
      show: async (page) => {
        await holdSent(page, "same lock");
        await page.tap("#msg-focus .mf-menu button", "Edit");
        await page.waitFor(`document.querySelector('#msg-focus.editing textarea')?.value.startsWith('Use the same lock') && ${STILL}`);
      },
    },
    // Its reply's `! ` line cannot run from the desk (the session is not in tmux): the block says why.
    ...desktop("session-command-blocked", {
      desk: "activity",
      show: async (page) => {
        await openCheckout(page, false);
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && document.querySelector('#session .shell-run.blocked') && ${STILL}`);
      },
    }),
    { name: "phone-activity", device: "phone", theme: "light", desk: "activity", show: (page) => openActivity(page, false) },
    { name: "phone-activity-open", device: "phone", theme: "dark", desk: "activity", show: (page) => openActivity(page, true) },
    {
      name: "phone-display-menu",
      device: "phone",
      theme: "light",
      show: async (page) => {
        await page.tap("#theme");
        await page.waitFor("!document.querySelector('#display-menu').hidden");
      },
    },
  ];

  /** The window on a board card, opened from its title. */
  async function openWindow(page: Page, title: string): Promise<void> {
    const at = `document.querySelector(".pv-card[data-title='${title}'] .pv-t > span")`;
    await page.waitFor(`document.querySelector(".pv-board")`);
    // On a phone its project may be folded.
    await page.eval(`(() => { if (!${at}) for (const f of document.querySelectorAll(".pv-fold")) f.click(); })()`);
    await page.waitFor(at);
    await page.eval(`${at}.click()`);
    await page.waitFor(`${arrived("session")} && (!document.querySelector('#session .session-body') || document.querySelector('#session .session-body').dataset.fetched === 'yes') && ${STILL}`);
  }

  /** Ticks or unticks a subtask in the open window, by a click or a tap on its box, and waits for the bar to say so. */
  async function tickIn(page: Page, text: string, touch = false): Promise<void> {
    const box = `[...document.querySelectorAll('#session .cw-st')].find((li) => li.textContent.includes(${JSON.stringify(text)})).querySelector('.cw-tick')`;
    if (touch) await page.tapAt(...(await page.centre(box)));
    else await page.clickAt(...(await page.centre(box)));
    await page.waitFor(`/ticked/i.test(document.querySelector('#move-bar .mv-bar')?.textContent ?? '') && !${box}.disabled`);
  }

  /** The checkout session's window, opened from its chip in the line of projects off the board, by a tap or a click. */
  async function openCheckout(page: Page, touch: boolean): Promise<void> {
    if (touch) await page.tap(".pv-ses", "checkout redesign");
    else await page.click(".pv-ses", "checkout redesign");
    await page.waitFor(arrived("session"));
  }

  /** A review's line on the card of its session. */
  const reviewLine = (title: string) => `[...document.querySelectorAll('.rv-sline')].find((l) => l.title === ${JSON.stringify(title)})`;

  /** The busy desk's checkout session open on a phone, and the menu of the message from the desk whose text holds `text`, opened as a right-click does. */
  async function holdSent(page: Page, text: string): Promise<void> {
    await openCheckout(page, true);
    await toConversation(page);
    const bubble = `[...document.querySelectorAll('#session .msg.sent')].find((m) => m.textContent.includes(${JSON.stringify(text)}))`;
    await page.waitFor(`${arrived("session")} && ${bubble} && ${STILL}`);
    await page.eval(`${bubble}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
    await page.waitFor(`document.querySelector('#msg-focus.open .mf-menu button') && ${STILL}`);
  }

  /** The activity store's checkout session open on a phone, its activity line closed or open, in sight. */
  async function openActivity(page: Page, unfoldLine: boolean): Promise<void> {
    await openCheckout(page, true);
    await toConversation(page);
    // The tab scrolls the conversation to its end at the next frame, which would undo a scroll made before it.
    const atEnd = "(() => { const b = document.querySelector('#session .session-body'); return b.scrollHeight - b.scrollTop - b.clientHeight < 2; })()";
    await page.waitFor(`${arrived("session")} && document.querySelector('#session .act-line') && ${atEnd} && ${STILL}`);
    // At the end, the question in the foot leaves the line above what shows: brought to the top of it.
    const toTop = "(() => { const b = document.querySelector('#session .session-body'); b.scrollTop -= b.getBoundingClientRect().top - b.querySelector('.act-line').getBoundingClientRect().top; })()";
    await page.eval(toTop);
    await page.waitFor(STILL);
    if (unfoldLine) {
      await page.tap("#session .act-line");
      // Unfolded, it follows the end only if the line sat within NEAR_END of it (follow.js), which the store's heights decide:
      // either way, once it rests, the line is brought back to the top.
      await page.waitFor(`!document.querySelector('#session .act-tl').inert && ${STILL}`);
      await page.eval(toTop);
      await page.waitFor(STILL);
    }
  }

  /** The review's id in the line shown is drawn at random by each demo store: one fixed id in its place keeps the screen the same. */
  const sameId = (page: Page) => page.eval("(() => { const line = document.querySelector('#review-send .rv-line-text'); line.textContent = line.textContent.replace(/agent-desk review rv-[\\w-]+/, 'agent-desk review rv-demo'); })()");

  /** The review whose page marks its options, open, with one chosen and one to iterate. */
  async function markOptions(page: Page, touch: boolean): Promise<void> {
    await openReview(page, "Empty cart headline", touch);
    const root = (label: string) => `document.querySelector('[data-agent-desk-option="${label}"] agent-desk-control').shadowRoot`;
    await page.inFrame("/review/", `new Promise((r) => { const ready = () => (document.querySelectorAll('agent-desk-control').length === 4 ? r(true) : setTimeout(ready, 50)); ready(); })`);
    // Every screen opens the same store: a pick already made by the screen before is left as it is.
    const press = (label: string, pick: string) => `(${root(label)}.querySelector('button.${pick}').getAttribute('aria-pressed') === 'true' || ${root(label)}.querySelector('button.${pick}').click())`;
    await page.inFrame("/review/", `(${press("B", "choose")}, ${press("C", "iterate")}, true)`);
    await page.inFrame("/review/", `(() => { const t = ${root("C")}.querySelector('textarea'); t.value = 'Keep the link, lose the exclamation mark'; t.dispatchEvent(new Event('input', { bubbles: true, composed: true })); return true; })()`);
    // The note typed again is saved again, even when the screen before saved the same: Saved only once the desk has its message.
    await frameHeard(page);
    await page.waitFor("document.querySelector('.rv-count')?.textContent === '1 of 1' && document.querySelector('.rv-saved')?.textContent.startsWith('Saved')");
  }

  /** The review drawn from options data, open, its images loaded and its controls placed. */
  async function openDrawn(page: Page, touch: boolean): Promise<void> {
    await openReview(page, "Pay button variant", touch);
    await page.inFrame("/review/", `new Promise((r) => { const ready = () => (document.querySelectorAll('agent-desk-control').length === 7 && [...document.images].every((i) => i.complete) ? r(true) : setTimeout(ready, 50)); ready(); })`);
    // Its first open saves the progress the shim counts (no counter of its own): drawn once saved.
    await frameHeard(page);
    await page.waitFor("document.querySelector('.rv-count')?.textContent === '0 of 2' && document.querySelector('.rv-saved')?.textContent.startsWith('Saved')");
  }

  /**
   * Returns once the desk page has handled every message the review's frame posted so far: a frame's
   * messages reach the page in the order posted, so a mark posted after them arrives after them. Without
   * it, Saved can be read before the frame's last change reaches the desk, which then shows Saving….
   */
  async function frameHeard(page: Page): Promise<void> {
    const mark = `heard-${++heard}`;
    // No agentDesk field: the desk leaves the mark alone.
    await page.eval(`(addEventListener('message', function heard(e) { if (e.data?.testMark === '${mark}') (window.__heard = '${mark}', removeEventListener('message', heard)); }), true)`);
    await page.inFrame("/review/", `(parent.postMessage({ testMark: '${mark}' }, '*'), true)`);
    await page.waitFor(`window.__heard === '${mark}'`);
  }
  let heard = 0;

  /** The board at rest, with `chosen` projects chosen in the filter (none: all of them). */
  async function showProjects(page: Page, chosen: string[]): Promise<void> {
    await page.waitFor("document.querySelectorAll('.pv-col').length === 4");
    if (chosen.length && (await page.eval<boolean>(`!!document.querySelector('${FILTER}')`))) await chooseOnPhone(page, ...chosen);
    else for (const name of chosen) await page.eval(`document.querySelector('#projects button[data-key="${name}"]').click()`);
    await page.waitFor(`document.querySelectorAll('.pv-ph').length === ${chosen.length} && ${STILL}`);
  }

  /** The docs site, which no session works on, chosen in the filter, and Close project of its header's menu asking for its confirming click. */
  async function askToClose(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, ["docs-site"]);
    for (const selector of [".pv-ph .more", ".pv-ph .menu-item:last-child"]) await (phone ? page.tap(selector) : page.click(selector));
    await page.waitFor(`document.querySelector('.pv-ph .menu-item.armed') && ${STILL}`);
  }
  /** «New session» from the top bar: the window with its list of where to start, read from the desk. */
  async function openStart(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, []);
    await (phone ? page.tap("#new-session") : page.click("#new-session"));
    await page.waitFor(`${arrived("start-session")} && document.querySelectorAll('#start-session .st-row').length > 4 && ${STILL}`);
  }
  /** «Start a session here» from the web shop's menu, its past conversations listed, and a first message typed. */
  async function startHere(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, ["web-shop"]);
    for (const selector of [".pv-ph .more", ".pv-ph [data-key=start-here]"]) await (phone ? page.tap(selector) : page.click(selector));
    await page.waitFor(`${arrived("start-session")} && document.querySelector('#start-session select') && ${STILL}`);
    await page.eval("(() => { const box = document.querySelector('#start-session .st-msg textarea'); box.value = 'Add Apple Pay to the checkout, behind the same pay button; start with a plan and wait for me.'; box.dispatchEvent(new Event('input', { bubbles: true })); box.blur(); })()");
    await page.waitFor(`!document.querySelector('#start-session [data-key=start]').disabled && ${STILL}`);
  }
  /** «Edit file» of the web shop, from its header's menu, the desk's review of its text beside it. */
  async function openBoardFile(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, ["web-shop"]);
    for (const selector of [".pv-ph .more", '.pv-ph .menu [data-key="edit-file"]']) await (phone ? page.tap(selector) : page.click(selector));
    await page.waitFor(`document.getElementById('board-file').querySelector('.bf-side[aria-busy="false"] .bf-q') && ${STILL}`);
  }
  /** The list of the projects closed, opened from the filter's last entry, or on a phone at the end of the filter's list. */
  async function openClosedList(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, []);
    if (phone) return openFilter(page);
    await page.click("#closed-button");
    await page.waitFor(`!document.getElementById('closed-menu').hidden && ${STILL}`);
  }

  /**
   * The web shop's "Stripe webhooks" dragged on the board with nothing chosen, from In progress to
   * the end of `column` (`then`: "Todo" waits for the bar, "Doing" for the Waiting window).
   */
  async function moveCard(page: Page, column: string, then: "Todo" | "Doing"): Promise<void> {
    await showProjects(page, []);
    const group = `[...document.querySelectorAll('.pv-${column} > .pv-g')].find((g) => g.dataset.key === 'g-web-shop')`;
    const from = await page.centre(`document.querySelector('.pv-card[data-title="Stripe webhooks"]')`);
    await page.drag(from, () => page.eval<[number, number]>(`(() => { const r = (${group}).getBoundingClientRect(); return [r.x + r.width / 2, r.bottom - 3]; })()`), { lifted: "document.querySelector('.mv-ghost')" });
    await page.waitFor(then === "Todo" ? `document.querySelector('#move-bar .mv-bar') && ${STILL}` : `${arrived("board-waits")} && ${STILL}`);
  }
  /**
   * Quick add on the web shop's board (`chosen`: with that project chosen, else with nothing chosen, picked in the
   * line's list, left open when `list`): «+ Add» pressed, then `title` typed and entered, until the bar `says` so,
   * or, `taken`, the line says a card has that title (the desk's 422, answered in the page: the browser logs no
   * failed request). On a phone the web shop is unfolded first, its To do in sight.
   */
  async function quickAdd(page: Page, { chosen, list = false, phone = false, title, says, taken = false }: { chosen?: string; list?: boolean; phone?: boolean; title?: string; says?: string; taken?: boolean }): Promise<void> {
    await showProjects(page, chosen === undefined ? [] : [chosen]);
    if (phone) {
      await page.eval("document.querySelector('.pv-todo').scrollIntoView()");
      await page.tap(".pv-todo .pv-fold", "Coupon field");
      await page.waitFor(`document.querySelector('.pv-todo .pv-card[data-title="Saved cards"]') && ${STILL}`);
      await page.eval("document.querySelector('.pv-todo').scrollIntoView()");
      await page.tap(".pv-todo > .pv-ch .pv-add-open");
    } else await page.click(".pv-todo > .pv-ch .pv-add-open");
    await page.waitFor("document.activeElement?.matches('.pv-add input')");
    if (chosen === undefined) {
      await page.eval("document.querySelector('.pv-add .pv-add-p').click()");
      if (!list) await page.eval("[...document.querySelectorAll('.pv-add .pv-add-list button')].find((b) => b.textContent === 'web-shop').click()");
      await page.waitFor(list ? "document.querySelector('.pv-add .pv-add-list')" : "document.querySelector('.pv-add .pv-add-p').textContent === 'web-shop' && document.activeElement?.matches('.pv-add input')");
    }
    if (taken) await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).endsWith("/add") ? Promise.resolve(new Response('{"error":"a card has this title","taken":true}', { status: 422 })) : real(url, init)); })()`);
    if (title !== undefined) {
      await page.type(title);
      await page.press("Enter");
      await page.waitFor(`${taken ? "document.querySelector('.pv-add-why')" : `document.querySelector('#move-bar .mv-bar')?.textContent.includes(${JSON.stringify(says ?? title)})`} && !document.querySelector('.pv-add[aria-busy]')`);
    }
    await page.waitFor(STILL);
  }
  /** The web shop's "Saved cards" deleted from its window, with nothing chosen: the bar says so. */
  async function deleteCard(page: Page, phone = false): Promise<void> {
    await openWindow(page, "Saved cards");
    await openWindowMenu(page, phone);
    await (phone ? page.tap("#session .win-acts .win-del") : page.click("#session .win-acts .win-del"));
    await page.waitFor(`document.querySelector('#move-bar .mv-bar')?.textContent.includes('Deleted') && !document.getElementById('session').open && ${STILL}`);
  }
  /** «Move to…» of the web shop's "Stripe webhooks": from Enter on the card on a computer, from its ⋯ on a phone. */
  async function openMoveTo(page: Page, phone: boolean): Promise<void> {
    await showProjects(page, []);
    const card = `document.querySelector('.pv-card[data-title="Stripe webhooks"]')`;
    if (phone) {
      await page.eval(`[...document.querySelectorAll('.pv-doing .pv-fold')].find((b) => b.textContent.includes('Stripe webhooks')).scrollIntoView({ block: "center" })`);
      await page.tap(".pv-doing .pv-fold", "Stripe webhooks");
      await page.waitFor(`${card} && ${STILL}`);
      await page.eval(`${card}.scrollIntoView({ block: "center" })`);
      await page.tap('.pv-card[data-title="Stripe webhooks"] .mv-more');
    } else {
      await page.eval(`${card}.focus()`);
      await page.press("Enter");
    }
    await page.waitFor(`${arrived("board-move")} && ${STILL}`);
  }

  /** A demo review open, its page drawn in its frame. */
  async function openReview(page: Page, title: string, touch = false): Promise<void> {
    if (touch) {
      // In the card of its session, which needs the developer: unfolded on a phone.
      await page.waitFor(reviewLine(title));
      await page.eval(`${reviewLine(title)}.scrollIntoView({ block: 'center' })`);
      await page.waitFor(STILL);
      await page.tapAt(...(await page.centre(reviewLine(title))));
    } else await page.click(".rv-sline", title);
    await page.waitFor(`${arrived("review")} && document.querySelector('#review iframe') && document.querySelector('.rv-saved')`);
    await page.inFrame("/review/", "document.fonts.ready.then(() => true)");
  }

  for (const screen of screens) {
    it(screen.name, async (t) => {
      if (mismatch) return t.skip(mismatch);
      // Only these screens read boards: the board of every other one shows its projects off the board.
      if (screen.boards) process.env.AGENT_DESK_BOARDS = screen.boards === "hand" ? handBoards() : screen.desk === "moving" ? mockBoards(true) : boards;
      // «Edit file» shows where board.md is from the home folder: the same on every run.
      const home = process.env.HOME;
      if (screen.boards === "hand") process.env.HOME = path.dirname(process.env.AGENT_DESK_BOARDS ?? "");
      t.after(() => {
        if (home === undefined) delete process.env.HOME;
        else process.env.HOME = home;
        if (noBoards === undefined) delete process.env.AGENT_DESK_BOARDS;
        else process.env.AGENT_DESK_BOARDS = noBoards;
      });
      const page = await open(screen.device, screen.theme, screen.desk);
      await screen.show?.(page);
      const actual = await capture(page, screen.device);
      const file = path.join(BASELINES, `${screen.name}.png`);
      const outActual = path.join(OUT, `${screen.name}.png`);
      const outDiff = path.join(OUT, `${screen.name}.diff.png`);
      fs.rmSync(outActual, { force: true });
      fs.rmSync(outDiff, { force: true });
      if (UPDATE) return fs.writeFileSync(file, actual);
      assert.ok(fs.existsSync(file), `no baseline ${file}: \`npm run visual:update\` draws it`);
      const result = await compare(fs.readFileSync(file), actual);
      if (result.size === undefined && result.changed <= ALLOWED_PIXELS) {
        if (result.changed) t.diagnostic(`${result.changed} pixels changed, within the ${ALLOWED_PIXELS} allowed`);
        return;
      }
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(outActual, actual);
      if (result.diff) fs.writeFileSync(outDiff, result.diff);
      const chromeNote = recorded && recorded.chrome !== renderer.chrome ? ` The baselines were drawn by ${recorded.chrome}, this is ${renderer.chrome}.` : "";
      assert.fail(
        `${screen.name} looks different from ${file}: ${result.size ?? `${result.changed} pixels changed (${ALLOWED_PIXELS} allowed)`}.\n` +
          `  drawn now: ${outActual}\n` +
          (result.diff ? `  changes in magenta: ${outDiff}\n` : "") +
          `  If the change is intended, accept it with \`npm run visual:update\`.${chromeNote}`,
      );
    });
  }
});
