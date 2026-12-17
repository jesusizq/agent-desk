// The page in a real headless Chrome: dictation into a reply box, with a fake microphone and a stand-in speech engine.
import assert from "node:assert/strict";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { ON_DEMAND } from "../src/server/dictation.ts";
import { whisperEngine } from "../src/server/whisper.ts";
import type { Store } from "../src/store/store.ts";
import { LIVE_ROW } from "../src/web/answer-parts.js";
import { hiddenIn } from "../src/web/input-rules.js";
import { TICK_MS } from "../src/web/wave.js";
import type { Page } from "./browser.ts";
import { fakeWhisper, ON_CPU_START, ON_GPU_START } from "./fake-whisper.ts";
import { tempHome } from "./helpers.ts";
import { arrived, DRAWN, KEPT_DRAFTS, open, ownDesk, pickQuestion, setupPage, SKIP, STILL, toCard, toConversation } from "./page-harness.ts";

const SID = "dictating";
const atWork = (own: Store) => {
  own.upsertSession({ id: SID, provider: "Claude Code", project: { name: "web-shop", dir: "/home/demo/Projects/web-shop" }, title: "dictation at work", takesMessagesWhileWorking: true });
  own.mergeMetrics({ sessionId: SID, model: "Opus 5.5" });
  own.addMessage({ sessionId: SID, from: "developer", text: "Revisa el checkout en el worktree", via: "terminal" });
  own.addMessage({ sessionId: SID, from: "session", text: "Done #\u{FE0F}\u{20E3} \u2764\ufe0f \u{1F468}\u200d\u{1F469}\u200d\u{1F467}: the pay button stays in view.\n\n```ts\nconst hidden = true;\n```\nShall I open the pull request against main?" });
};
const box = "document.querySelector('#session .chat-footer textarea')";
const mic = `document.querySelector('#session .chat-footer ${LIVE_ROW} button.mic')`;
/** The recording row's parts in the window's box. */
const row = (part: string) => `document.querySelector('#session .chat-footer ${LIVE_ROW} .${part}')`;
const recording = `${row("dict-wave")} && ${row("dict-time")}.textContent === '0:01'`;
/** The loudness each bar of the wave shows, the oldest first. */
const bars = `[...${row("dict-wave")}.querySelectorAll('i')].map((b) => b.style.getPropertyValue('--l'))`;
/** How the bars of a wave fit it at rest (less the glide of their track): how many, how many clipped, and whether one more would fit. */
const fitOf = (wave: string) => `(() => {
  const w = ${wave}, at = w.getBoundingClientRect(), dx = w.firstElementChild.getBoundingClientRect().right - at.right;
  const b = [...w.querySelectorAll('i')].map((i) => { const r = i.getBoundingClientRect(); return { left: r.left - dx, right: r.right - dx }; });
  return { bars: b.length, clipped: b.filter((r) => r.left < at.left - 0.5 || r.right > at.right + 0.5).length, roomForOneMore: b[0].left - at.left >= b[1].left - b[0].left };
})()`;
/**
 * The wave at each frame of a display of the test's own, a steady 60 Hz however loaded the machine (its real frames
 * come hundreds of ms apart then): each bar's place, height and level, the newest last, as the page drew it in that
 * frame. `then` runs at the first, and the next comes `late` ms of the display's time after it; it runs for `ms` of
 * the display's time, and on until `until` holds of `frames` (10 s at most), each frame with real time before it for
 * what the microphone hears meanwhile.
 */
const framesOf = (wave: string, ms: number, then = "", until = "true", late = 0) => `(async () => {
  const w = ${wave}, frames = [], real = window.requestAnimationFrame, asked = [];
  const shot = (t) => {
    const b = [...w.querySelectorAll('i')];
    frames.push({ t, bars: b.map((i) => { const r = i.getBoundingClientRect(); return [r.left, r.height]; }), levels: b.map((i) => i.style.getPropertyValue('--l')) });
  };
  window.requestAnimationFrame = (cb) => asked.push(cb);
  try {
    // The page's frame asked for already runs on the real display, and asks this one for the next.
    const start = await new Promise(real);
    ${then};
    shot(start);
    for (let i = 1; i <= 600; i++) {
      await new Promise((r) => setTimeout(r, 16));
      const t = start + ${late} + (i * 1000) / 60;
      for (const cb of asked.splice(0)) cb(t);
      shot(t);
      if (t - start >= ${ms} && (${until})) break;
    }
  } finally {
    window.requestAnimationFrame = real;
    for (const cb of asked.splice(0)) real(cb);
  }
  return frames;
})()`;
type Frame = { t: number; bars: [number, number][]; levels: string[] };
/** A microphone that hears a tone as loud as `window.micGain` lets it, and every request the page makes, kept in `window.asked`. */
const FAKE_MIC = `(() => {
  navigator.mediaDevices.getUserMedia = async () => {
    const c = new AudioContext();
    await c.resume();
    const tone = c.createOscillator();
    const out = c.createMediaStreamDestination();
    window.micGain = c.createGain();
    tone.connect(window.micGain).connect(out);
    tone.start();
    return out.stream;
  };
  window.asked = [];
  const real = window.fetch;
  window.fetch = (url, init) => (window.asked.push((init?.method ?? "GET") + " " + new URL(String(url), location.href).pathname), real(url, init));
})()`;

async function openPanel(page: Page): Promise<void> {
  await page.click(".pv-ses", "dictation at work");
  await page.waitFor(`${arrived("session")} && document.querySelector('#session .session-body')?.dataset.fetched === 'yes' && ${STILL}`);
}
/** Enter on the focused button, as a keyboard presses it: the key's text is what activates a button. */
async function activate(page: Page): Promise<void> {
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
}

/** Counts in `window.hints` every hint shown that the browser asks again for the microphone. */
const HINTS = `(() => {
  window.hints = 0;
  new MutationObserver((changes) => {
    for (const c of changes) for (const n of c.addedNodes) if (n instanceof Element && n.matches('.said-note') && n.textContent.startsWith('The browser is asking for the microphone again')) window.hints++;
  }).observe(document.body, { childList: true, subtree: true });
})()`;
/** The hint is said under the box whose mic was pressed. */
const HINT_ON_PAGE = "[...document.querySelectorAll('#session .answer > .said-note')].some((t) => t.textContent.startsWith('The browser is asking for the microphone again'))";
const HINT_SHOWN = "[...document.querySelectorAll('#session .answer > .said-note:not(.leaving)')].some((t) => t.textContent.startsWith('The browser is asking for the microphone again'))";
/** A take (the browser's permission in `state`, when given) held until its clock reads 0:01, then dropped with ✕. */
async function takeWith(page: Page, state?: string): Promise<void> {
  if (state) await page.eval(`window.micState = ${JSON.stringify(state)}`);
  await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
  await page.waitFor(recording);
  await page.click(`#session .chat-footer ${LIVE_ROW} .dict-x`);
  await page.waitFor(`!${row("dict-x")} && ${mic} && !${mic}.disabled`);
}

describe("page: dictation", SKIP, () => {
  setupPage();
  const engines: { stop(): void }[] = [];
  after(() => engines.forEach((e) => e.stop()));
  const engineFor = (home: string, report: (problem: string) => void = (problem) => assert.fail(`reported with no reason to: ${problem}`)) => {
    const e = whisperEngine(home, path.join(tempHome(), "run"), { ...ON_DEMAND, pollMs: 20 }, report);
    engines.push(e);
    return e;
  };

  it("shows no mic when the desk has no speech engine", async () => {
    const page = await open();
    await page.waitFor("document.querySelector('#view .answer textarea')");
    assert.equal(await page.eval<number>("document.querySelectorAll('button.mic').length"), 0);
  });

  it("puts what was said in the box at the caret, as typed, and sends nothing", async () => {
    const fake = fakeWhisper({ text: " Haz commit.\n" });
    await ownDesk(
      async (page, own) => {
        await page.eval(FAKE_MIC);
        await page.eval(`Object.defineProperty(navigator, "language", { value: "es-ES", configurable: true })`);
        await openPanel(page);
        await page.waitFor(mic);
        await page.eval(`(() => { const b = ${box}; b.focus(); b.value = "Primero luego"; b.dispatchEvent(new Event("input", { bubbles: true })); b.setSelectionRange(7, 7); })()`);
        const before = own.listMessages(SID).length;
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(recording);
        // The box's buttons are the recording's now: ✕, the wave, the time and ✓, and the text stays as it was.
        assert.deepEqual(
          await page.eval<string[]>(`[...document.querySelector('#session .chat-footer ${LIVE_ROW}').children].map((c) => c.className + (c.getAttribute('aria-label') ? ': ' + c.getAttribute('aria-label') : ''))`),
          ["secondary dict-x: Cancel dictation: nothing goes in the box", "dict-wave", "dict-time", "primary dict-go: Stop and write it in the box"],
        );
        assert.equal(await page.eval<string>(`${box}.value`), "Primero luego");
        // The wave: one bar per tick, as many as fit under the box up to the 48 it keeps (the last 4.8 s), none clipped, the newest at the right.
        assert.deepEqual(await page.eval(fitOf(row("dict-wave"))), { bars: 48, clipped: 0, roomForOneMore: false });
        // A level scales a bar of the wave's full height, nothing laid out again, and with no CSS transition, which would part its round ends from it.
        assert.deepEqual(await page.eval(`(() => { const b = getComputedStyle(${row("dict-wave")}.querySelector('i:last-child')); return [b.height, b.transitionDuration]; })()`), ["34px", "0s"]);
        // The tone fills the newest, the oldest still silent: waited for, as the bar under way still rises in a frame or two
        // after the page was slow to hear it.
        await page.waitFor(`(() => { const l = ${bars}; return l[0] === "0.00" && l.at(-1) === "1.00"; })()`);
        // Silence moves in from the right, the loud moments move left; a redraw of the page keeps them.
        await page.eval("window.micGain.gain.value = 0");
        await page.waitFor(`(() => { const l = ${bars}; return l.at(-1) === "0.00" && l.at(-2) === "0.00" && l.includes("1.00"); })()`);
        // The wave flows at display rate: the voice back, the newest bar rises through the frames, not at once, and the bars
        // glide left a fraction of a bar's step each frame, rather than every level jumping a bar over at each tick.
        // Framed until the newest bar has risen and stays, however long the voice takes to reach the page.
        const risen = "(() => { const h = frames.map((f) => f.bars.at(-1)[1]); return h.at(-1) > h[0] + 0.5 && h.at(-1) === h.at(-2); })()";
        const flowing = await page.eval<Frame[]>(framesOf(row("dict-wave"), 600, "window.micGain.gain.value = 1", risen));
        const rise = flowing.map((f) => f.bars.at(-1)?.[1] ?? 0);
        const [low, high] = [Math.min(...rise), Math.max(...rise)];
        const between = new Set(rise.filter((h) => h > low + 0.5 && h < high - 0.5).map((h) => h.toFixed(1)));
        assert.ok(between.size >= 1, `the newest bar rises through frames: ${rise.map((h) => h.toFixed(1)).join(" ")}`);
        // Each frame the oldest bar moves left as far as a step per tick takes it in that frame's time, less a whole step when a
        // tick passes, which reads as the next bar gliding on: whatever the frame rate, never a bar's jump.
        const pitch = flowing[0]!.bars[1]![0] - flowing[0]!.bars[0]![0];
        const glides = flowing.slice(1).map((f, i) => {
          const dx = f.bars[0]![0] - flowing[i]!.bars[0]![0];
          const off = (((dx + (pitch * (f.t - flowing[i]!.t)) / 100) % pitch) + pitch * 1.5) % pitch - pitch / 2;
          return { dx, off };
        });
        assert.ok(glides.every((g) => Math.abs(g.off) < 0.6) && glides.filter((g) => Math.abs(g.dx) > 0.05).length >= glides.length * 0.6, `the bars glide: ${glides.map((g) => `${g.dx.toFixed(2)}/${g.off.toFixed(2)}`).join(" ")}`);
        // A page back from the background: its one frame back, a second on, leaves the ticks it missed silent rather than
        // all at the hidden span's loudest, though the tone sounded throughout. `document.hidden` is faked on the document
        // itself, so deleting it gives the browser's back.
        await page.waitFor(`${bars}.at(-1) === "1.00"`);
        const HIDDEN_MS = 1000;
        const hideAndShow = `for (const v of [true, false]) { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); } delete document.hidden`;
        const [shown, back] = await page.eval<Frame[]>(framesOf(row("dict-wave"), 0, hideAndShow, "true", HIDDEN_MS));
        assert.ok(shown!.levels.at(-1) === "1.00" && back!.levels.slice(-HIDDEN_MS / TICK_MS).every((l) => l === "0.00") && back!.levels.includes("1.00"), `the ticks missed while hidden are silent: ${back!.levels.join(" ")}`);
        // The panel redraws only when what it shows changed: forgetting what it drew makes it redraw the row now.
        // Read in the same task as the redraw, so no tick of the take rewrites the row in between.
        const [redrawn, time, kept] = await page.eval<[string[], string, boolean]>(
          `(async () => { const s = await import("/state.js"); const was = [...${row("dict-wave")}.querySelectorAll('i')]; s.ui.panelDrawn = ""; s.page.render();
            const now = [...${row("dict-wave")}.querySelectorAll('i')]; return [${bars}, ${row("dict-time")}.textContent, now.length === was.length && now.every((b, i) => b === was[i])]; })()`,
        );
        assert.ok(redrawn.length === 48 && redrawn.includes("1.00"), `the wave is drawn from the take's levels, not from scratch: ${redrawn.join(" ")}`);
        assert.match(time, /^0:\d\d$/, "and the time with it");
        assert.ok(kept, "the redraw keeps the wave's own bars");
        // Under reduced motion the wave stands still: only its newest bar follows the voice.
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        await page.eval("window.micGain.gain.value = 1");
        await page.waitFor(`(() => { const l = ${bars}; return l.at(-1) === "1.00" && l.slice(0, -1).every((v) => v === "0.00"); })()`);
        const still = await page.eval<Frame[]>(framesOf(row("dict-wave"), 300));
        assert.ok(still.every((f) => f.bars.every(([x], i) => x === still[0]!.bars[i]![0])), "no bar moves sideways");
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-go`);
        await page.waitFor(`${box}.value !== "Primero luego"`);
        assert.equal(await page.eval<string>(`${box}.value`), "Primero Haz commit. luego", "at the caret, spaced from the words around it");
        assert.equal(await page.eval<number>(`${box}.selectionStart`), "Primero Haz commit.".length, "the caret after what was said");
        await page.waitFor(`!${row("dict-go")} && ${mic} && !${mic}.disabled`);
        assert.match(await page.eval<string>(`JSON.stringify(${KEPT_DRAFTS})`), /Primero Haz commit\. luego/, "kept as a draft, as typing keeps it");
        const writes = (await page.eval<string[]>("window.asked")).filter((r) => r.startsWith("POST"));
        assert.ok(writes.includes("POST /api/dictation/warm") && writes.includes("POST /api/dictation/transcribe"), writes.join(", "));
        assert.ok(!writes.some((r) => /\/(message|answer)$/.test(r)), `nothing sent: ${writes.join(", ")}`);
        assert.equal(own.listMessages(SID).length, before);

        const asked = fake.log().find((l) => l.inference)?.inference;
        const file = asked?.file;
        assert.ok(typeof file === "object" && file.size > 16_000 * 2 && file.type === "audio/wav", `a WAV of over a second: ${JSON.stringify(file)}`);
        const prompt = String(asked?.prompt);
        const spanish = "Vale, haz commit y push de la rama; luego un rebase del worktree, abre el pull request y revisa el diff en el dashboard de Waiting on you.";
        assert.ok(prompt.startsWith(`${spanish} web-shop, dictation at work, Claude Code, Opus 5.5, `), `a sentence in the page's Spanish first, then this session's names: ${prompt}`);
        // An emoji's joiners and selectors go too: the server's Unicode may not know one this browser does.
        assert.match(prompt, /Revisa el checkout en el worktree Done \u{20E3} \u{2764} \u{1F468} \u{1F469} \u{1F467}: the pay button stays in view\. Shall I open the pull request against main\?$/u, "the conversation last, without its code or a hidden character");
        assert.deepEqual(hiddenIn(prompt), [], "nothing the desk refuses in a prompt");

        // A long conversation on an English page: its end fills what the sentence and the names leave of the engine's 224 tokens.
        const [long, tokens] = await page.eval<[string, number]>(`(async () => {
          Object.defineProperty(navigator, "language", { value: "en-GB", configurable: true });
          const { ui } = await import("/state.js");
          const d = await import("/dictate.js");
          ui.conversations.set(${JSON.stringify(SID)}, [...ui.conversations.get(${JSON.stringify(SID)}), { id: "long", sessionId: ${JSON.stringify(SID)}, from: "session", text: "palabra ".repeat(400) + "y el final del todo", at: new Date().toISOString() }]);
          const p = d.vocabulary("message-${SID}", ${JSON.stringify(SID)}, 224);
          return [p, d.tokensOf(p)];
        })()`);
        assert.ok(tokens <= 200 && tokens > 180, `within the engine's prompt, counted high: ${tokens} tokens`);
        const english = "Okay, commit and push the branch, then rebase the worktree, open the pull request and check the diff in the Waiting on you dashboard.";
        assert.ok(long.startsWith(`${english} web-shop, dictation at work, `), `a sentence in the page's English first, then the names: ${long.slice(0, 200)}`);
        assert.match(long, /\. (palabra )+y el final del todo$/, "the latest words last");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("on a phone, records in the box's row of buttons, ✕ at the left and ✓ at the right, leaving the text its whole width, down to 320 px", async () => {
    const fake = fakeWhisper({ text: "Vale." });
    await ownDesk(
      async (page) => {
        await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(mic);
        /** The row's parts from left to right, each after the one before, all in one line under the text and inside the composer. */
        const shape = (parts: string[]) => `(() => {
          const r = (s) => document.querySelector('#session .chat-footer ' + s).getBoundingClientRect();
          const c = r('.compose'), box = r('textarea'), at = ${JSON.stringify(parts)}.map((p) => r('${LIVE_ROW} ' + p));
          const middle = (p) => p.top + p.height / 2;
          return {
            text: box.width,
            row: at.slice(1).every((p, i) => at[i].right <= p.left && Math.abs(middle(p) - middle(at[i])) < 1) && at.every((p) => p.top >= box.bottom - 1 && p.left >= c.left && p.right <= c.right),
            within: c.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
          };
        })()`;
        const idle = await page.eval<{ text: number }>(shape([".add-image", ".mic", ".send"]));
        assert.deepEqual(idle, { text: idle.text, row: true, within: true });
        assert.equal(await page.eval<number>("document.querySelectorAll('#session .chat-footer .send-col').length"), 1, "one row of buttons, no copy kept for its width");
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(recording);
        assert.deepEqual(await page.eval(shape([".dict-x", ".dict-wave", ".dict-time", ".dict-go"])), { text: idle.text, row: true, within: true }, "the recording takes the row's room, not the text's");
        assert.ok((await page.eval<number>(`${row("dict-wave")}.getBoundingClientRect().width`)) > 100, "the wave takes what the buttons leave");
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-go`);
        await page.waitFor(`${box}.value.includes("Vale.") && !${row("dict-go")}`);
      },
      atWork,
      { phone: true, speech: engineFor(fake.home) },
    );
  });

  it("drops a recording at its ✕, writes it in the draft when its window closes, and frees the mics", async () => {
    const fake = fakeWhisper({ text: " Haz commit.\n" });
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(mic);
        await page.eval(`(() => { const b = ${box}; b.focus(); b.value = "Ya escrito"; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(recording);
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-x`);
        await page.waitFor(`!${row("dict-x")} && ${mic} && !${mic}.disabled && document.activeElement === ${box}`);
        assert.equal(await page.eval<string>(`${box}.value`), "Ya escrito", "the draft stays as it was");
        assert.equal(await page.eval<boolean>("[...document.querySelectorAll('.said-note, .status-line[data-key^=said]')].some((t) => t.textContent.includes('Dictation'))"), false, "a cancel is not a failure");

        // By keyboard: Enter on ✕ drops the take, and the focus goes back to the box rather than to whatever takes ✕'s place.
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(row("dict-wave"));
        await page.eval(`${row("dict-x")}.focus()`);
        await activate(page);
        await page.waitFor(`!${row("dict-x")} && ${mic} && !${mic}.disabled`);
        assert.equal(await page.eval<string>("document.activeElement?.tagName"), "TEXTAREA");
        assert.equal(await page.eval<boolean>(`document.activeElement === ${box}`), true, "the focus is in the box");

        await page.eval(`${box}.blur()`);
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(row("dict-wave"));
        assert.equal(fake.log().filter((l) => l.inference).length, 0, "nothing dropped was transcribed");
        await page.press("Escape");
        // Its box out of sight, it is said on the status line.
        await page.waitFor("document.querySelector('.status-line[data-key^=said]:not(.bad)')?.textContent.includes('Transcribed, and kept in its box: Haz commit.')", 10_000);
        // No take any more, so no mic is held for it (shownMic is what the views redraw on).
        assert.deepEqual(await page.eval<unknown[]>(`(async () => (await import("/dictate.js")).shownMic())()`), [true, false, null, null]);
        await openPanel(page);
        assert.equal(await page.eval<string>(`${box}.value`), "Ya escrito Haz commit.");
        const writes = (await page.eval<string[]>("window.asked")).filter((r) => r.startsWith("POST"));
        assert.ok(!writes.some((r) => /\/(message|answer)$/.test(r)), `nothing sent: ${writes.join(", ")}`);
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("on a phone, writes what was said when the card's tab takes the box out of sight, instead of dropping it", async () => {
    const fake = fakeWhisper();
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await page.resize(390, 844);
        await openPanel(page);
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(`${row("dict-wave")}`);
        await new Promise((r) => setTimeout(r, TICK_MS * 4));
        await toCard(page);
        await page.waitFor(`${box}.value !== ''`, 10_000);
        assert.equal(await page.eval<boolean>("document.querySelector('#session .win-card').checkVisibility()"), true, "the card's tab stays");
        await toConversation(page);
        assert.notEqual(await page.eval<string>(`${box}.value`), "", "in the box, to send or go on with");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("goes on through a wide window narrowed, and is written when a drawing puts its box out of sight: the question folded, or another thing in its place", async () => {
    const fake = fakeWhisper({ text: " Haz commit.\n" });
    const recordABit = async (page: Page) => {
      await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
      await page.waitFor(row("dict-wave"));
      await new Promise((r) => setTimeout(r, TICK_MS * 4));
    };
    const dropped = "document.querySelector('#session .status-line')?.textContent.includes('dropped') === true";
    await ownDesk(
      async (page, own) => {
        await page.eval(FAKE_MIC);
        await page.resize(820, 1180);
        await openPanel(page);
        await toCard(page);
        await page.resize(1180, 820);
        await recordABit(page);
        await page.resize(820, 1180);
        await page.waitFor("document.querySelector('#session .ptabs')");
        await new Promise((r) => setTimeout(r, TICK_MS * 3));
        assert.deepEqual(await page.eval(`[!!${row("dict-x")}, ${dropped}]`), [true, false], "still recording, in sight");
        await page.eval(`(() => { const b = ${box}; b.value = "Typed before"; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        // A question takes the place of the message box: its text has no box on the page, and is kept for it.
        const q = own.ask({ sessionId: SID, kind: "question", text: "Which branch?", options: ["main", "dev"] });
        await page.waitFor("document.querySelector('#session .chat-footer .status-line')?.textContent.includes('Transcribed, and kept in its box: Haz commit.')", 10_000);
        assert.equal(await page.eval<boolean>(dropped), false);
        // Folded away, the question keeps its box, where the text is once unfolded; nothing is sent.
        await recordABit(page);
        await page.click("#session .pq-fold");
        await page.waitFor(`${box}.value === 'Haz commit.'`, 10_000);
        await page.click("#session .pq-fold");
        await page.waitFor("!document.querySelector('#session .panel-question').matches('.folded')");
        assert.equal(await page.eval<string>(`${box}.value`), "Haz commit.");
        assert.equal(own.getQuestion(q.id)?.status, "open");
        await page.eval(`(() => { const b = ${box}; b.value = ""; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        own.dismiss(q.id);
        await page.waitFor(`${box}?.dataset.key === 'message-${SID}' && ${box}.value === 'Typed before Haz commit.'`);
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("keeps each take for the question it answers, past the next one recorded, and one closed meanwhile as unsent text", async () => {
    const fake = fakeWhisper({ text: " Haz commit.\n" });
    await ownDesk(
      async (page, own) => {
        await page.eval(FAKE_MIC);
        await openPanel(page);
        const asked = ["Which branch?", "Which engine?"].map((text) => own.ask({ sessionId: SID, kind: "question", text, options: [] }));
        const shows = (id: string | undefined) => `${box}?.dataset.key === 'answer-${id}'`;
        const next = () => page.click("#session .panel-question .linkish", "Next");
        for (const [i, q] of asked.entries()) {
          await page.waitFor(`${shows(q.id)} && ${mic} && !${mic}.disabled && document.querySelector('#session .panel-question')?.textContent.includes('of 2')`);
          await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
          await page.waitFor(row("dict-wave"));
          await new Promise((r) => setTimeout(r, TICK_MS * 4));
          await next();
          await page.waitFor(`${shows(asked[1 - i]?.id)} && ${mic} && !${mic}.disabled`, 10_000);
        }
        for (const q of asked) {
          await page.waitFor(shows(q.id));
          assert.equal(await page.eval<string>(`${box}.value`), "Haz commit.", q.text);
          await next();
        }
        // Answered in its terminal as its take is written: it is no other box's.
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(row("dict-wave"));
        await new Promise((r) => setTimeout(r, TICK_MS * 4));
        for (const q of asked) own.dismiss(q.id);
        await page.waitFor(`${box}?.dataset.key === 'message-${SID}' && ${mic} && !${mic}.disabled`, 10_000);
        assert.equal(await page.eval<string>(`${box}.value`), "", "in no other box");
        await page.waitFor("document.querySelectorAll('#unsent .unsent-what').length === 2");
        assert.deepEqual(await page.eval<string[]>("[...document.querySelectorAll('#unsent .unsent-what')].map((x) => x.textContent).sort()"), ["Haz commit.", "Haz commit. Haz commit."], "all that was said");
        assert.deepEqual(own.takeInbox(SID), [], "nothing sent");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("keeps in the box a take written while the message before it is on its way", async () => {
    const fake = fakeWhisper({ text: " Haz commit.\n" });
    await ownDesk(
      async (page, own) => {
        await page.eval(FAKE_MIC);
        await page.eval(`(() => { const real = window.fetch; window.fetch = (url, init) => String(url).endsWith("/message") ? new Promise((go) => (window.release = () => go(real(url, init)))) : real(url, init); })()`);
        await openPanel(page);
        await page.eval(`${box}.focus()`);
        await page.type("Primero esto");
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(row("dict-wave"));
        await new Promise((r) => setTimeout(r, TICK_MS * 4));
        await page.eval(`${box}.focus()`);
        await page.press("Enter");
        await page.waitFor("window.release && document.querySelector('#session .msg.out.sending')");
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-go`);
        await page.waitFor(`!${row("dict-go")}`, 10_000);
        await page.eval("window.release()");
        await page.waitFor(`${box}.value === 'Haz commit.' && !${box}.readOnly`);
        assert.deepEqual(own.takeInbox(SID).map((e) => e.answer), ["Primero esto"], "only what was sent");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("hands the focus to the box beside the ✕ pressed when two places show the box that records", async () => {
    const fake = fakeWhisper();
    /** A part of the row of buttons the box on the desk, or in the window, shows now. */
    const inView = (part: string) => `document.querySelector('#view .answer ${LIVE_ROW} ${part}')`;
    const inPanel = (part: string) => `document.querySelector('#session .answer ${LIVE_ROW} ${part}')`;
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        // Narrow enough that the desk's wave holds fewer bars than the most the panel's shows.
        await page.resize(701, 900);
        await page.click(`#view .answer ${LIVE_ROW} button.mic`);
        await page.waitFor(inView(".dict-wave"));
        // The question's session, opened over the desk, shows the same box recording.
        await page.click(".pv-ses", "VAT rounding");
        await page.waitFor(arrived("session"));
        await toConversation(page);
        await page.waitFor(`${arrived("session")} && ${STILL} && ${inPanel(".dict-x")}`);
        // Each wave has as many bars as its own width has room for, also right after a redraw of both. With the
        // panel's wave taken off, the redraw puts a new one in, counted and drawn before any tick of the take can run.
        const fits = await page.eval<unknown[]>(
          `(async () => { const s = await import("/state.js"); s.ui.panelDrawn = ""; ${inPanel(".dict-wave")}.remove(); s.page.render(); await Promise.resolve(); return [${fitOf(inView(".dict-wave"))}, ${fitOf(inPanel(".dict-wave"))}]; })()`,
        );
        assert.deepEqual(fits, [
          { bars: 44, clipped: 0, roomForOneMore: false },
          { bars: 48, clipped: 0, roomForOneMore: false },
        ]);
        await page.eval(`${inPanel(".dict-x")}.focus()`);
        await activate(page);
        await page.waitFor(`!document.querySelector('${LIVE_ROW} .dict-x') && ${inPanel("button.mic")}`);
        assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('#session .answer textarea')`), true, "the focus is in the panel's box, not in the desk's under it");
      },
      undefined,
      { speech: engineFor(fake.home) },
    );
  });

  it("keeps a desktop box's buttons one width idle, recording and transcribing, with or without images, at any font size", async () => {
    const fake = fakeWhisper({ inferenceDelayMs: 4000 });
    const IMAGES = "Should VAT be rounded per line or on the invoice total?";
    const DIALOG = "Which engine should search use?";
    const part = (s: string) => `document.querySelector('.next .answer ${LIVE_ROW} ${s}')`;
    /** The width of the row of buttons and of the box above it, and whether the buttons overflow the row. */
    const widths = `(() => {
      const col = document.querySelector('.next .answer ${LIVE_ROW}');
      return { col: col.getBoundingClientRect().width, box: document.querySelector('.next .answer textarea').getBoundingClientRect().width, fits: col.scrollWidth <= col.clientWidth };
    })()`;
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await page.resize(701, 900);
        /** The widths idle, recording and transcribing in the next question's box, left idle again. */
        const phases = async () => {
          await page.waitFor(`${part("button.mic")} && !${part("button.mic")}.disabled`);
          const idle = await page.eval(widths);
          await page.click(`.next .answer ${LIVE_ROW} button.mic`);
          await page.waitFor(`${part(".dict-wave")} && !${part(".dict-go")}.hasAttribute('aria-disabled')`);
          const recording = await page.eval(widths);
          const wave = await page.eval<number>(`${part(".dict-wave")}.getBoundingClientRect().width`);
          // Sending marks the row's Send, which the recording's row does not show: the text being dictated into is not greyed.
          const sending = (on: boolean) => `(async () => { const t = document.querySelector('.next .answer textarea'); const was = getComputedStyle(t).color;
            (await import("/conversation.js")).markSending(t.dataset.key, ${on}); return [getComputedStyle(t).color === was, document.querySelectorAll('.next .answer .send[aria-busy]').length]; })()`;
          assert.deepEqual([await page.eval(sending(true)), await page.eval(sending(false))], [[true, 0], [true, 0]], "a send while recording leaves the text alone and marks no Send");
          await page.click(`.next .answer ${LIVE_ROW} .dict-go`);
          await page.waitFor(part(".dict-label"));
          const transcribing = await page.eval(widths);
          const busy = await page.eval<number>(`${part(".dict-wave.reading")}.getBoundingClientRect().width`);
          // The row spans the box, so no copy of the other rows is kept for their width: everything the take writes is in the one row.
          assert.deepEqual(
            await page.eval(`(() => { const a = document.querySelector('.next .answer'); return [a.querySelectorAll('.send-col').length, [...a.querySelectorAll('[data-mic]')].every((m) => m.closest('${LIVE_ROW}'))]; })()`),
            [1, true],
          );
          await page.click(`.next .answer ${LIVE_ROW} .dict-x`);
          return { seen: [idle, recording, transcribing], wave, busy };
        };
        /** The question asking `text` of `session` as the next one, its box with images or without. */
        const show = async (session: string, text: string, images: boolean) => {
          const next = `document.querySelector('.next')?.textContent.includes(${JSON.stringify(text)})`;
          if (!(await page.eval<boolean>(next))) await pickQuestion(page, session, text);
          await page.waitFor(`${next} && ${images ? "" : "!"}${part(".add-image")}`);
        };
        // A root font smaller than the browser's default shrinks the labels (rem) but not the buttons (px).
        for (const font of ["", "12px"]) {
          await page.eval(`document.documentElement.style.fontSize = ${JSON.stringify(font)}`);
          for (const [session, text, images] of [["VAT rounding", IMAGES, true], ["search engine", DIALOG, false]] as const) {
            await show(session, text, images);
            const { seen, wave, busy } = await phases();
            const [idle] = seen as { col: number, box: number }[];
            const at = `${images ? "with images" : "text only"}, root font ${font || "default"}: ${JSON.stringify({ seen, wave, busy })}`;
            assert.deepEqual(seen, [idle, idle, idle].map((w) => ({ ...w, fits: true })), at);
            // The wave read through is what says a transcription of up to 120 s goes on: never squeezed out of a row at its narrowest.
            assert.ok(busy >= 24, `reading wave ${at}`);
          }
        }
      },
      (own) => {
        own.upsertSession({ id: "picking", provider: "Test", project: { name: "docs", dir: "/home/demo/Projects/docs" }, title: "search engine", state: "waiting" });
        own.listen("picking", process.pid, { questions: [own.ask({ sessionId: "picking", kind: "question", dialog: true, text: DIALOG, options: ["Pagefind", "Lunr"] }).id] });
      },
      { speech: engineFor(fake.home) },
    );
  });

  it("shows no copy of a box's buttons in a window between the phone's and the desktop's sizes", async () => {
    const fake = fakeWhisper({ text: "Vale." });
    await ownDesk(
      async (page) => {
        await page.resize(701, 900);
        await page.waitFor("document.querySelector('.next .answer button.mic')");
        // A 700.5 px window (zoom), which the emulation cannot set (whole pixels): 701 px with every 700/701 and 500/501 px edge 0.5 px on.
        const moved = await page.eval<number>(`(() => {
          const rules = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /\\b(?:70[01]|50[01])px/.test(r.media.mediaText));
          for (const r of rules) r.media.mediaText = r.media.mediaText.replace(/\\b(70[01]|50[01])px/g, (_, n) => (Number(n) + 0.5) + "px");
          return rules.length;
        })()`);
        assert.ok(moved > 0, "the page's size edges were found");
        // One row of buttons, shown whole inside the box.
        assert.deepEqual(
          await page.eval(`(() => { const rows = document.querySelectorAll('.next .answer .send-col'), r = rows[0].getBoundingClientRect(), c = rows[0].closest('.compose').getBoundingClientRect();
            return [rows.length, getComputedStyle(rows[0]).visibility, r.height > 0, r.left >= c.left && r.right <= c.right && r.bottom <= c.bottom]; })()`),
          [1, "visible", true, true],
        );
      },
      () => {},
      { speech: engineFor(fake.home) },
    );
  });

  it("records by keyboard, says it is transcribing, and cancels that from its ✕, writing nothing", async () => {
    const fake = fakeWhisper({ inferenceDelayMs: 4000, text: " tarde" });
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(mic);
        // The focus on the mic passes to ✓, so the same key that started the recording ends it.
        await page.eval(`${mic}.focus()`);
        await activate(page);
        await page.waitFor(`${recording} && document.activeElement === ${row("dict-go")}`);
        await page.eval(`window.recorded = ${row("dict-wave")}`);
        await activate(page);
        await page.waitFor(`${row("dict-label")}?.textContent === 'Transcribing…' && ${row("dict-wave.reading")} && !${row("dict-time")}`);
        assert.ok(await page.eval<boolean>(`${row("dict-wave.reading")} === window.recorded && window.recorded.querySelectorAll('i').length > 1`), "the recording's own wave, with its bars, held while it is transcribed");
        assert.deepEqual(
          await page.eval(`(() => { const go = ${row("dict-go")}; return [go === document.activeElement, go.getAttribute('aria-disabled'), go.getAttribute('aria-busy'), go.getAttribute('aria-label')]; })()`),
          [true, "true", "true", "Transcribing…"],
          "✓ waits, keeping the focus",
        );
        await activate(page);
        assert.ok(await page.eval<boolean>(`!!${row("dict-wave.reading")}`), "✓ does nothing while the text is written");
        // A light passes along the held wave, each bar lit in turn from the oldest, but not for a developer who prefers reduced motion.
        const reading = `[...${row("dict-wave.reading")}.querySelectorAll('i')].map((b) => [getComputedStyle(b).animationName, parseFloat(getComputedStyle(b).animationDelay)])`;
        const lit = await page.eval<[string, number][]>(reading);
        assert.ok(lit.length > 1 && lit.every(([name], i) => name === "dict-read" && (i === 0 || lit[i]![1] > lit[i - 1]![1])), `each bar lit after the one before it: ${JSON.stringify(lit)}`);
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        assert.deepEqual([...new Set((await page.eval<[string, number][]>(reading)).map(([name]) => name))], ["none"]);
        assert.equal(await page.eval<string>(`${row("dict-wave.reading")}.firstElementChild.style.transform`), "", "held where the bars rest");
        await page.waitFor("window.asked.includes('POST /api/dictation/transcribe')");
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-x`);
        await page.waitFor(`!${row("dict-wave")} && !${mic}.disabled && document.activeElement === ${mic}`, 1500);
        await new Promise((r) => setTimeout(r, 4500));
        assert.equal(await page.eval<string>(`${box}.value`), "", "the answer that came after the cancel was not written");
        assert.equal(await page.eval<boolean>("[...document.querySelectorAll('.said-note, .status-line[data-key^=said]')].some((t) => t.textContent.includes('Dictation failed'))"), false, "a cancel is not a failure");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("marks the mic and says it transcribes on the CPU while the engine runs there, until a start finds the GPU", async () => {
    const fake = fakeWhisper({ startStderr: ON_CPU_START, inferenceDelayMs: 1500, text: " Lento." });
    const reported: string[] = [];
    const engine = engineFor(fake.home, (problem) => reported.push(problem));
    const marked = `(() => { const m = ${mic}; return [m.classList.contains('slow'), m.getAttribute('aria-label'), getComputedStyle(m, '::after').content]; })()`;
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(mic);
        assert.deepEqual(await page.eval(marked), [false, "Dictate: tap, speak, then tap ✓; the text goes in the box, not sent", "none"], "not started: nothing known");
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(recording);
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-go`);
        // Known at the warm-up, said where the wait is felt.
        await page.waitFor(`${row("dict-label")}?.textContent === 'Transcribing on the CPU, slowly…'`);
        await page.waitFor(`${box}.value === 'Lento.' && ${mic} && !${mic}.disabled`);
        const onCpu = "Dictate, slowly for now (the speech engine runs on the CPU, not the GPU; restarting this computer usually brings it back): tap, speak, then tap ✓; the text goes in the box, not sent";
        assert.deepEqual(await page.eval(marked), [true, onCpu, '""'], "the mic marked, its name saying why");
        // A page opened later asks the desk, which keeps what the last start found.
        await page.goto(await page.eval<string>("location.href"));
        await page.waitFor(DRAWN);
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(`${mic}?.classList.contains('slow')`);
        engine.stop();
        fake.behave({ startStderr: ON_GPU_START, text: " Rápido." });
        await page.eval(`(() => { const b = ${box}; b.value = ""; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(recording);
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-go`);
        await page.waitFor(`${box}.value === 'Rápido.' && ${mic} && !${mic}.disabled`);
        assert.deepEqual((await page.eval<unknown[]>(marked)).slice(0, 1), [false], "a start on the GPU clears it");
        assert.equal(reported.length, 1, "the CPU start said once to the desk");
      },
      atWork,
      { speech: engine },
    );
  });

  it("says why when the engine cannot start, and the mic is ready for the next press", async () => {
    const fake = fakeWhisper({ failStart: "ggml_cuda_init: no CUDA-capable device is detected" });
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await openPanel(page);
        await page.waitFor(mic);
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        // Said under the box whose mic was pressed, read out as an alert.
        await page.waitFor("[...document.querySelectorAll('#session .answer > .said-note.bad[role=alert]')].some((t) => t.textContent.includes('Dictation failed') && t.textContent.includes('no CUDA-capable device'))");
        await page.waitFor(`!${row("dict-x")} && ${mic} && !${mic}.disabled`);
        assert.equal(await page.eval<string>(`${box}.value`), "", "nothing written");
        assert.deepEqual(page.errors.splice(0), [`Failed to load resource: the server responded with a status of 503 (Service Unavailable) ${await page.eval<string>("location.origin")}/api/dictation/warm`]);
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("says how to keep the microphone for good while the browser asks again for one it gave the page", async () => {
    const fake = fakeWhisper();
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await page.eval(`navigator.permissions.query = async ({ name }) => ({ name, state: window.micState })`);
        await page.eval(HINTS);
        await openPanel(page);
        await page.waitFor(mic);
        await takeWith(page, "prompt");
        assert.equal(await page.eval<number>("window.hints"), 0, "the first prompt in this browser is only the browser's");
        assert.equal(await page.eval<string | null>("localStorage.getItem('agent-desk:mic-granted')"), "yes");
        await takeWith(page, "granted");
        assert.equal(await page.eval<number>("window.hints"), 0, "a grant kept asks nothing");
        // The browser's prompt stays open until it is answered: getUserMedia waits for window.answer.
        await page.eval(`(() => {
          const real = navigator.mediaDevices.getUserMedia;
          navigator.mediaDevices.getUserMedia = (c) => new Promise((done) => (window.answer = () => done(real(c))));
        })()`);
        await page.eval("window.micState = 'prompt'");
        await page.click(`#session .chat-footer ${LIVE_ROW} button.mic`);
        await page.waitFor(`${HINT_SHOWN} && typeof window.answer === 'function'`);
        await page.eval("new Promise((done) => setTimeout(done, 8500))");
        assert.equal(await page.eval<boolean>(HINT_SHOWN), true, "the hint outlasts a note's time while the prompt is open");
        await page.eval("window.answer()");
        await page.waitFor(recording);
        await page.waitFor(`!${HINT_ON_PAGE}`);
        assert.equal(await page.eval<number>("window.hints"), 1, "said once, beside the browser's prompt");
        await page.click(`#session .chat-footer ${LIVE_ROW} .dict-x`);
        await page.waitFor(`!${row("dict-x")} && ${mic} && !${mic}.disabled`);
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });

  it("records and says nothing when the browser cannot query the microphone's permission", async () => {
    const fake = fakeWhisper();
    await ownDesk(
      async (page) => {
        await page.eval(FAKE_MIC);
        await page.eval("localStorage.setItem('agent-desk:mic-granted', 'yes')");
        await page.eval(HINTS);
        await openPanel(page);
        await page.waitFor(mic);
        // A browser without the "microphone" name rejects the query.
        await page.eval(`navigator.permissions.query = () => Promise.reject(new TypeError("'microphone' is not a valid PermissionName"))`);
        await takeWith(page);
        await page.eval("Object.defineProperty(navigator, 'permissions', { value: undefined })");
        await takeWith(page);
        assert.equal(await page.eval<number>("window.hints"), 0, "only the browser's own prompt");
      },
      atWork,
      { speech: engineFor(fake.home) },
    );
  });
});
