// @ts-check
// Dictation: the mic in a reply box records what the developer says, the desk's local speech engine
// makes it text, and the text goes into the box at the caret, to read and send as anything typed.
import { boxesOf, h, icon, inSight, onKept } from "./dom.js";
import { TEXT } from "./text.js";
import { loadConversation } from "./conversation.js";
import { COARSE } from "./layout.js";
import { inform, report, sayUnderBox } from "./pieces.js";
import { keepTyped, textOf, writeDraft } from "./drafts.js";
import { getJson, OfflineError, postForm, postJson } from "./server.js";
import { data, metricsOf, page, S, ui } from "./state.js";
import { HIDDEN } from "./input-rules.js";
import { reducedMotion } from "./motion.js";
import { advance, LEVELS, quietWave, TICK_MS } from "./wave.js";

/** What the desk said of its engine (/api/dictation, and `slow` at each warm-up): without one, no mic is drawn. Its waits bound the page's own. */
let engine = { available: false, slow: false, seconds: 120, promptTokens: 0, warmMs: 0, transcribeMs: 0 };
/** Why the engine installed cannot be used, as the desk said it last: said once, not at each look. */
let problem = "";
const RATE = 16_000;
/** Kept off the engine's prompt limit: the count below is an estimate, and the engine keeps only the last tokens of a longer one. */
const TOKEN_MARGIN = 24;
/** The most the names take, so that the conversation's words have room too; a name longer than NAME_TOKENS is left out. */
const NAMES_TOKENS = 60;
const NAME_TOKENS = 16;
/**
 * Words a developer says to a coding session, in a sentence as one would say it in the page's language:
 * the engine reads its prompt as the transcript before the recording, so a sentence teaches it how they are used better than a list.
 */
const opening = () =>
  /^es(-|$)/i.test(navigator.language ?? "")
    ? `Vale, haz commit y push de la rama; luego un rebase del worktree, abre el pull request y revisa el diff en el dashboard de ${TEXT.work.groups.Waiting}.`
    : `Okay, commit and push the branch, then rebase the worktree, open the pull request and check the diff in the ${TEXT.work.groups.Waiting} dashboard.`;
/** The longest the microphone takes to start (a permission prompt left open, a worklet that does not load): then the take is given up. */
const START_MS = 30_000;
/** Added to what the desk may take on a call: the recording's way up from a phone and the answer's way back. */
const LINK_MS = 30_000;
/** The longest the audio thread takes to hand over its last samples: past it the recording goes without them. */
const FLUSH_MS = 1000;
/** Set once this browser gave the page the microphone: a prompt after that means the browser did not keep the grant. */
const MIC_GRANTED_KEY = "agent-desk:mic-granted";
/** The reason a take is given up by the developer or because its box went: said there, not as a failure. */
const CANCELLED = new DOMException("the recording was cancelled", "AbortError");

/** Fetched when the page starts and when it comes back to the front: the desk looks for the engine at each fetch. */
export function loadDictation() {
  getJson("/api/dictation")
    .then((body) => {
      const b = /** @type {{ available?: unknown, problem?: unknown, slow?: unknown, seconds?: unknown, promptTokens?: unknown, warmSeconds?: unknown, transcribeSeconds?: unknown }} */ (typeof body === "object" && body !== null ? body : {});
      if (typeof b.available !== "boolean" || typeof b.slow !== "boolean" || !Number.isInteger(b.seconds) || !Number.isInteger(b.promptTokens) || !Number.isInteger(b.warmSeconds) || !Number.isInteger(b.transcribeSeconds) || (b.problem !== undefined && typeof b.problem !== "string"))
        throw new Error(`the desk's dictation answer is unreadable: ${JSON.stringify(body).slice(0, 80)}`);
      const next = { available: b.available, slow: b.slow, seconds: Number(b.seconds), promptTokens: Number(b.promptTokens), warmMs: Number(b.warmSeconds) * 1000, transcribeMs: Number(b.transcribeSeconds) * 1000 };
      const said = typeof b.problem === "string" ? b.problem : "";
      if (said && said !== problem) report(TEXT.dictation.failed(said));
      problem = said;
      const changed = next.available !== engine.available || next.slow !== engine.slow;
      engine = next;
      if (changed) page.render();
    })
    .catch((/** @type {unknown} */ e) => {
      // Offline the page says so already; the mic stays as it was until the next fetch.
      if (!(e instanceof OfflineError)) report(reasonOf(e), e);
    });
}

/** @param {unknown} error */
const reasonOf = (error) => (error instanceof Error ? error.message : String(error));

/** Says `text` under the take's box (where its mic was tapped), or on the status line when it is gone (sayUnderBox). @param {Take} t @param {string} text @param {Parameters<typeof sayUnderBox>[2]} [how] */
const sayForTake = (t, text, how) => sayUnderBox(boxesOf(t.key).find((b) => idPlaceOf(b) === t.place) ?? boxOf(t), text, how);

/**
 * The recording under way, one at a time: whose box (`place`: the part of the page its mic was tapped in),
 * how far it went (`wave`: how loud the voice was, wave.js; `peak`: the loudest block heard since the last
 * frame of the wave, -1 for none), and how it ends.
 * @typedef {{ key: string, sid: string, place: string, phase: "starting" | "recording" | "transcribing", started: number, peak: number, wave: import("./wave.js").Wave, finish: () => void, cancel: () => void, drop: () => void }} Take
 */
/** @type {Take | null} */
let take = null;

/** What the mics show, for a view that redraws only when what it shows changed: their time and level are written in place. */
export const shownMic = () => [engine.available, engine.slow, take?.key, take?.phase];
/**
 * A take runs only while its box shows: one whose box a drawing of `root` puts out of sight (the card's tab, a fold,
 * something else in its place) ends and is written, though the same box shows elsewhere, behind `root`. Read before
 * the drawing; the function returned ends the take after it.
 * @param {Element} root
 */
export function keepTake(root) {
  const t = take;
  const shown = () => t !== null && [...partsOf(t.key)].some((part) => root.contains(part) && inSight(part));
  const before = shown();
  return () => {
    if (before && t?.phase === "recording" && !shown()) t.finish();
  };
}

/** The elapsed time as the recording shows it. @param {number} ms */
const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** The part of the page an element is in (the desk, the window…), the same across redraws. @param {Element} el */
const idPlaceOf = (el) => el.closest("[id]")?.id ?? "";

/** The mic of the box `key`, or the parts of the row that records it, wherever the page shows that box. @param {string} key */
const partsOf = (key) => document.querySelectorAll(`[data-mic="${CSS.escape(key)}"]`);

/** The mic and the row's ✓ share a key, so the focus a keyboard gave the mic stays on what stops the take, and comes back. */
const MIC_KEY = "mic";

/** Whether the desk has an engine and the browser a microphone (none on a page not served over https or from this computer). */
const canDictate = () => engine.available && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * The mic of the box `key` (answering in session `sid`), or nothing when dictation cannot run. `off`: the box
 * takes nothing now, so no take starts there. While the box records, recordingRow takes the place of its buttons.
 * @param {string} key @param {string} sid @param {boolean} off
 */
export function micButton(key, sid, off) {
  if (!canDictate()) return null;
  return h(
    "button",
    {
      class: engine.slow ? "linkish faint mic slow" : "linkish faint mic",
      "data-mic": key,
      "data-key": MIC_KEY,
      title: engine.slow ? TEXT.dictation.startOnCpu : TEXT.dictation.start,
      "aria-label": engine.slow ? TEXT.dictation.startOnCpu : TEXT.dictation.start,
      disabled: off || take !== null,
      onmousedown: keepFocus,
      onclick: (e) => void record(key, sid, e.currentTarget instanceof Element ? idPlaceOf(e.currentTarget) : ""),
    },
    icon("mic"),
  );
}

/** The focus stays in the box, and its caret where the text goes. @param {Event} e */
const keepFocus = (e) => e.preventDefault();

/**
 * The buttons of the box `key` while its take is under way, or nothing when none is: ✕ drops the take at
 * any point; the wave of how loud the voice was and the time while recording, the wave held still and read
 * through before «Transcribing…» after; ✓ ends the recording and has it written in the box.
 * @param {string} key
 */
export function recordingRow(key) {
  const t = take?.key === key ? take : null;
  return t && takeRow(t);
}

/** The row of the take `t` in its phase. @param {Take} t */
function takeRow(t) {
  const { key: mic, phase } = t; // the key is what the take's clock and the box-gone check find
  const reading = phase === "transcribing";
  const transcribing = engine.slow ? TEXT.dictation.transcribingOnCpu : TEXT.dictation.transcribing;
  const done = phase === "recording" ? TEXT.dictation.stop : phase === "starting" ? TEXT.dictation.starting : transcribing;
  // The wave first in both, so a redraw keeps it in place, with its bars, from the recording to its transcript.
  const progress = [
    waveOf(t, `dict-wave${reading ? " reading" : ""}`),
    reading ? h("span", { class: "dict-label", "data-mic": mic }, transcribing) : h("span", { class: "dict-time", "data-mic": mic, "aria-hidden": "true" }, clockOf(t)),
  ];
  return [
    h("button", { class: "secondary dict-x", "data-mic": mic, title: TEXT.dictation.cancel, "aria-label": TEXT.dictation.cancel, onmousedown: keepFocus, onclick: (e) => dropTake(t, e) }, icon("x")),
    ...progress,
    h(
      "button",
      {
        class: "primary dict-go",
        "data-mic": mic,
        "data-key": MIC_KEY,
        title: done,
        "aria-label": done,
        // Not `disabled`: a button disabled while focused drops the focus the keyboard gave it.
        "aria-disabled": phase === "recording" ? null : "true",
        "aria-busy": phase === "transcribing" ? "true" : null,
        onmousedown: keepFocus,
        onclick: () => t.phase === "recording" && t.finish(),
      },
      icon("check"),
    ),
  ];
}

/** ✕ drops the take; a keyboard's focus on it goes back to the text above it, as the row goes with the take. @param {Take} t @param {Event} e */
function dropTake(t, e) {
  const x = e.currentTarget;
  const held = x === document.activeElement;
  const place = x instanceof Element ? idPlaceOf(x) : t.place; // read before the drop takes ✕ off the page
  t.drop();
  if (held) boxOf(t, place)?.focus();
}

/** How long the take has recorded, as the row shows it. @param {Take} t */
const clockOf = (t) => clock(t.phase === "recording" ? Date.now() - t.started : 0);

/** A redraw's waves are counted and drawn once, after the redraw: set while that is pending. */
let drawPending = false;

/** A wave of the take, with only the bar countBars measures: a redraw keeps the one on the page with its own bars
 *  (data-own), drawn at once, or puts this one in, counted and drawn once the redraw is done. @param {Take} t @param {string} classes */
function waveOf(t, classes) {
  const wave = h("span", { class: classes, "data-mic": t.key, "data-own": true, "aria-hidden": "true", style: `--levels: ${LEVELS}` }, h("span", { class: "dict-bars" }, h("i", {})));
  // No width is read mid-patch, where the page is half drawn: the count waits for the redraw's end.
  onKept(wave, (live) => drawWave(t, live));
  if (!drawPending) {
    drawPending = true;
    queueMicrotask(() => {
      drawPending = false;
      if (take) showProgress(take, partsOf(take.key));
    });
  }
  return wave;
}

/** The take's time and waves, written in place between redraws: only what changed, every wave's width read
 *  before anything is written, so the places showing it cost one layout. `draw` false: the waves are counted
 *  only, as flow draws them. @param {Take} t @param {Iterable<Element>} parts @param {boolean} [draw] */
function showProgress(t, parts, draw = true) {
  const shown = [...parts];
  for (const el of shown) if (el.classList.contains("dict-wave")) countBars(el);
  for (const el of shown) {
    if (el.classList.contains("dict-time")) {
      const time = clockOf(t);
      if (el.textContent !== time) el.textContent = time;
    } else if (draw && el.classList.contains("dict-wave")) drawWave(t, el);
  }
}

/** How many bars each wave on the page has room for, the width they were counted at, and a bar's step (px). @type {WeakMap<Element, { width: number, bars: number, pitch: number }>} */
const counted = new WeakMap();

/** Counts the bars the wave has room for once it is on the page, and again when its width changes. @param {Element} wave */
function countBars(wave) {
  const width = wave.getBoundingClientRect().width;
  const track = wave.firstElementChild;
  const bar = track?.firstElementChild;
  if (width <= 0 || counted.get(wave)?.width === width || !track || !(bar instanceof HTMLElement)) return;
  const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
  const pitch = bar.getBoundingClientRect().width + gap;
  counted.set(wave, { width, bars: Math.max(1, Math.min(LEVELS, Math.floor((width + gap) / pitch))), pitch });
}

/** What each wave on the page last drew: up to which tick, with how many bars, and whether still. @type {WeakMap<Element, string>} */
const drawn = new WeakMap();

/**
 * The wave as many bars as it was counted to have room for, the newest moment at the right; it reads
 * no layout. While recording the bars glide left a bar's step per tick, the tick under way's bar sliding in
 * at the right edge. Under reduced motion it does not run: only the newest bar moves.
 * @param {Take} t @param {Element} wave
 */
function drawWave(t, wave) {
  const track = wave.firstElementChild;
  if (!(track instanceof HTMLElement)) return;
  const fit = counted.get(wave);
  const room = fit?.bars ?? LEVELS;
  while (track.childElementCount > room) track.firstElementChild?.remove();
  while (track.childElementCount < room) track.prepend(h("i", {}));
  const bars = track.children;
  const still = reducedMotion();
  const { levels, live, into, ticks } = t.wave;
  const state = `${ticks} ${bars.length} ${still}`;
  // Between two ticks only the bar under way changes: one bar's style recalculated per frame, not the row's.
  const from = drawn.get(wave) === state ? bars.length - 1 : 0;
  drawn.set(wave, state);
  for (let i = from; i < bars.length; i++) {
    const at = levels.length + 1 - bars.length + i; // in the levels, then the bar under way
    const level = (still && i < bars.length - 1 ? 0 : at === levels.length ? live : levels[at]) ?? 0;
    const shown = bars[i];
    if (shown instanceof HTMLElement) {
      if (shown.style.getPropertyValue("--l") !== level.toFixed(2)) shown.style.setProperty("--l", level.toFixed(2));
      const p = (i / Math.max(1, bars.length - 1)).toFixed(3); // where the reading passes it
      if (shown.style.getPropertyValue("--p") !== p) shown.style.setProperty("--p", p);
    }
  }
  const x = still || t.phase !== "recording" || !fit ? 0 : (1 - into / TICK_MS) * fit.pitch;
  const glide = x ? `translateX(${x.toFixed(2)}px)` : "";
  if (track.style.transform !== glide) track.style.transform = glide;
}

/** How many times the page was hidden: a wave's frame after one is back from the background (wave.js). */
let hides = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hides++;
});

/**
 * Starts the take's waves flowing while it records: its loudness followed and its bars moved, no layout read,
 * at display rate, or under reduced motion only at the take's tick. Returns what the tick calls.
 * @param {Take} t @returns {() => void}
 */
function flow(t) {
  let last = performance.now();
  /** @type {Element[]} */
  let waves = [];
  let found = -1;
  let looping = false;
  // Hidden at the last frame or since: the span between had no frames while it was.
  let [hidesSeen, wasHidden] = [hides, document.hidden];
  /** @param {number} now */
  const step = (now) => {
    advance(t.wave, t.peak, now - last, wasHidden || document.hidden || hides !== hidesSeen);
    [hidesSeen, wasHidden] = [hides, document.hidden];
    t.peak = -1;
    last = now;
    // Looked up once a tick: a wave a redraw puts in meanwhile is drawn by its own redraw (waveOf).
    if (found !== t.wave.ticks) [waves, found] = [[...partsOf(t.key)].filter((el) => el.classList.contains("dict-wave")), t.wave.ticks];
    for (const wave of waves) drawWave(t, wave);
  };
  /** @param {number} now */
  const frame = (now) => {
    looping = take === t && t.phase === "recording" && !reducedMotion();
    if (!looping) return;
    step(now);
    requestAnimationFrame(frame);
  };
  const tick = () => {
    if (reducedMotion()) step(performance.now());
    else if (!looping) {
      looping = true;
      requestAnimationFrame(frame);
    }
  };
  tick();
  return tick;
}

/**
 * `run` given `ms` to answer, and stopped with the take (`outer`): past the bound it fails saying so.
 * @template T @param {number} ms @param {AbortSignal} outer @param {(signal: AbortSignal) => Promise<T>} run @returns {Promise<T>}
 */
function bounded(ms, outer, run) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException(TEXT.dictation.noAnswer(Math.round(ms / 1000)), "TimeoutError")), ms);
  const follow = () => controller.abort(outer.reason);
  if (outer.aborted) follow();
  else outer.addEventListener("abort", follow, { once: true });
  return run(controller.signal).finally(() => {
    clearTimeout(timer);
    outer.removeEventListener("abort", follow);
  });
}

/**
 * Records from the microphone until its ✓ is tapped (or the longest recording is reached), then
 * has it transcribed. The engine is warmed at the tap, while the developer starts speaking. A take whose
 * box goes while it records ends there and is written (insert); one whose microphone does not start in time is given up.
 * @param {string} key @param {string} sid @param {string} place
 */
async function record(key, sid, place) {
  if (take) return;
  // Made in the tap itself: iOS lets audio start only from a gesture.
  const context = new AudioContext();
  /** @type {Float32Array[]} */
  const blocks = [];
  /** @type {MediaStream | null} */
  let stream = null;
  let ended = false;
  let released = false;
  /** The samples still on their way from the audio thread, awaited before the recording is made. */
  let flush = () => Promise.resolve();
  const controller = new AbortController();
  /** Ends the hint said while the browser asks for the microphone again. */
  let unasked = () => {};
  const release = () => {
    stream?.getTracks().forEach((track) => track.stop());
    if (released) return;
    released = true;
    context.close().catch((/** @type {unknown} */ e) => report(TEXT.dictation.failed(reasonOf(e)), e));
  };
  /** @type {Take} */
  const t = {
    key,
    sid,
    place,
    phase: "starting",
    started: Date.now(),
    peak: -1,
    wave: quietWave(),
    drop: () => (t.phase === "transcribing" ? controller.abort(CANCELLED) : t.cancel()),
    finish: () => {
      if (ended) return;
      ended = true;
      t.phase = "transcribing";
      page.render();
      void flush().then(() => {
        release();
        return transcribe(t, blocks, context.sampleRate, controller.signal);
      });
    },
    cancel: () => {
      if (ended) return;
      ended = true;
      unasked();
      release();
      controller.abort(CANCELLED);
      take = null;
      page.render();
    },
  };
  take = t;
  page.render();
  /** @type {(() => void) | null} */
  let flowing = null;
  // One clock for the take: its box still there, its start bounded, its length, its time and its waves' room (flow moves them).
  const watch = window.setInterval(() => {
    if (take !== t) return clearInterval(watch);
    if (t.phase === "transcribing") return; // its text, the box gone meanwhile, is kept for it (insert)
    const parts = [...partsOf(key)];
    // Shown, not only in the document: a closed panel keeps its content.
    if (!parts.some((b) => b.getClientRects().length > 0)) {
      if (t.phase === "recording") return t.finish();
      t.cancel();
      inform(TEXT.dictation.gone);
    } else if (t.phase === "starting" && Date.now() - t.started > START_MS) {
      t.cancel();
      sayForTake(t, TEXT.dictation.slowStart(START_MS / 1000), { bad: true });
    } else if (t.phase === "recording" && Date.now() - t.started >= engine.seconds * 1000) {
      sayForTake(t, TEXT.dictation.longest(engine.seconds));
      t.finish();
    } else {
      showProgress(t, parts, !flowing);
      flowing?.();
    }
  }, TICK_MS);
  const warm = bounded(engine.warmMs + LINK_MS, controller.signal, (signal) => postJson("/api/dictation/warm", {}, "POST", signal)).then((body) => {
    const slow = typeof body === "object" && body !== null && "slow" in body ? body.slow : undefined;
    if (typeof slow !== "boolean") throw new Error(`the desk's warm-up answer is unreadable: ${JSON.stringify(body).slice(0, 80)}`);
    // This start's finding: a later one on the GPU clears it.
    if (slow === engine.slow) return;
    engine = { ...engine, slow };
    page.render();
  });
  warm.catch((/** @type {unknown} */ e) => {
    // Nothing would come of the recording: it stops at once, and the next tap starts the engine again.
    if (controller.signal.aborted || t.phase === "transcribing") return; // cancelled, or said as its transcript's failure
    t.cancel();
    sayForTake(t, TEXT.dictation.failed(reasonOf(e)), { bad: true, cause: e });
  });
  warms.set(t, warm);
  // The words of the conversation it answers bias the transcript: fetched now when the page lacks them.
  if (!ui.conversations.has(sid) && S(sid)) loadConversation(sid, () => {});
  /** @param {Float32Array} samples */
  const heard = (samples) => {
    if (released) return;
    blocks.push(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    t.peak = Math.max(t.peak, Math.min(1, Math.sqrt(sum / Math.max(1, samples.length)) * 6));
  };
  if (localStorage.getItem(MIC_GRANTED_KEY)) unasked = sayWhileAsked(t);
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).finally(unasked);
    localStorage.setItem(MIC_GRANTED_KEY, "yes");
    if (ended) return release();
    await context.resume();
    const source = context.createMediaStreamSource(stream);
    if (context.audioWorklet) {
      await context.audioWorklet.addModule("/dictate-worklet.js");
      const node = new AudioWorkletNode(context, "agent-desk-capture");
      /** @type {() => void} */
      let flushed = () => {};
      node.port.onmessage = (e) => (e.data === "flushed" ? flushed() : e.data instanceof Float32Array ? heard(e.data) : undefined);
      // The blocks posted before "flushed" arrive before it: the port keeps their order.
      flush = () =>
        new Promise((resolve) => {
          flushed = () => resolve(undefined);
          node.port.postMessage("flush");
          setTimeout(resolve, FLUSH_MS); // an audio thread that does not answer (a suspended context): the recording goes without its last 21 ms
        });
      source.connect(node).connect(context.destination);
    } else {
      // Older browsers: no worklet, the same samples on the main thread.
      const node = context.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = (e) => heard(e.inputBuffer.getChannelData(0).slice());
      source.connect(node).connect(context.destination);
    }
    if (ended) return release();
    // A phone locked or the mic taken by another app ends the track: what was said until then is kept.
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", t.finish);
    t.phase = "recording";
    t.started = Date.now();
    page.render();
    flowing = flow(t);
  } catch (error) {
    if (ended) return release(); // already stopped, and said why
    t.cancel();
    sayForTake(t, micError(error), { bad: true, cause: error });
  }
}
/** The warm-up of each recording, awaited before its transcript is asked for. @type {WeakMap<Take, Promise<unknown>>} */
const warms = new WeakMap();

/** Says under the take's box, for as long as the browser asks again for the microphone it gave the page before, how
 *  to stop it asking; the function returned ends it, or keeps it from showing. @param {Take} t */
function sayWhileAsked(t) {
  let asking = true;
  let leave = () => {};
  // Through a promise: a browser without navigator.permissions, or one whose query throws, says nothing.
  Promise.resolve()
    .then(() => navigator.permissions?.query({ name: "microphone" }))
    .then(
      (status) => void (asking && status?.state === "prompt" && (leave = sayForTake(t, TEXT.dictation.forgotten, { ms: 0 }))),
      () => {}, // a browser that cannot query the microphone's permission shows only its own prompt
    );
  return () => {
    asking = false;
    leave();
  };
}

/** Why the microphone could not be used, as the developer can act on it. @param {unknown} error */
function micError(error) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return TEXT.dictation.denied;
  if (name === "NotFoundError" || name === "OverconstrainedError") return TEXT.dictation.noMic;
  return TEXT.dictation.failed(error instanceof Error ? error.message : String(error));
}

/** @param {Take} t @param {Float32Array[]} blocks @param {number} rate @param {AbortSignal} signal */
async function transcribe(t, blocks, rate, signal) {
  try {
    await warms.get(t);
    const form = new FormData();
    form.append("audio", wavOf(blocks, rate, engine.seconds), "dictation.wav");
    form.append("prompt", vocabulary(t.key, t.sid, engine.promptTokens));
    const body = await bounded(engine.transcribeMs + LINK_MS, signal, (s) => postForm("/api/dictation/transcribe", form, s));
    if (signal.aborted) throw signal.reason; // cancelled while its answer was read
    const text = typeof body === "object" && body !== null && "text" in body && typeof body.text === "string" ? body.text : null;
    if (text === null) throw new Error(`the desk answered without a transcript: ${JSON.stringify(body).slice(0, 80)}`);
    if (text === "") sayForTake(t, TEXT.dictation.nothing);
    else insert(t, text);
  } catch (error) {
    if (error !== CANCELLED) sayForTake(t, TEXT.dictation.failed(reasonOf(error)), { bad: true, cause: error });
  } finally {
    take = null;
    page.render();
  }
}

/**
 * The box a take writes in: the one in `place` (where its mic was tapped), else the one with the focus, else any
 * showing the same draft. @param {Take} t @param {string} [place]
 */
function boxOf(t, place = t.place) {
  const boxes = boxesOf(t.key).filter((b) => !b.readOnly);
  return boxes.find((b) => idPlaceOf(b) === place) ?? boxes.find((b) => b === document.activeElement) ?? boxes[0];
}

/**
 * The text put in the box at its caret, spaced from what is around it, as if typed: never sent. With no box that takes it
 * now, it goes at the draft's end, which its box shows when drawn (or the unsent text, its box gone). @param {Take} t @param {string} text
 */
function insert(t, text) {
  const box = boxOf(t);
  const draft = textOf(t.key);
  if (!box || !inSight(box)) inform(TEXT.dictation.kept(text)); // never logged: a transcript stays on this page and device only
  if (box) writeAtCaret(box, text);
  else writeDraft(t.key, draft + spaceAfter(draft) + text);
}

/** @param {HTMLInputElement | HTMLTextAreaElement} box @param {string} text */
function writeAtCaret(box, text) {
  const start = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? start;
  const before = box.value.slice(0, start);
  const after = box.value.slice(end);
  const trail = after !== "" && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  box.setRangeText(spaceAfter(before) + text + trail, start, end, "end");
  // As typing does: the draft is written and the box grows to fit (answer.js); kept on the device at once, as a take
  // with no box is: it is no key, and may hold minutes of speech.
  box.dispatchEvent(new Event("input", { bubbles: true }));
  keepTyped();
  // Under a finger the focus would raise the keyboard over what was just written.
  if (!COARSE.matches) box.focus();
}

/** The space a text needs after what is before it. @param {string} before */
const spaceAfter = (before) => (before !== "" && !/\s$/.test(before) ? " " : "");

/**
 * The recording as the desk takes it: 16 kHz mono 16-bit PCM WAV. Each sample out averages the samples
 * it spans at the microphone's rate, which keeps what lies above 8 kHz from folding into speech.
 * @param {Float32Array[]} blocks @param {number} rate @param {number} maxSeconds
 */
export function wavOf(blocks, rate, maxSeconds) {
  const total = blocks.reduce((n, b) => n + b.length, 0);
  const all = new Float32Array(total);
  let at = 0;
  for (const b of blocks) all.set(b, (at += b.length) - b.length);
  const ratio = rate / RATE;
  const n = Math.min(Math.floor(total / ratio), maxSeconds * RATE);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const ascii = (/** @type {number} */ offset, /** @type {string} */ s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + n * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += all[j] ?? 0;
    const s = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: "audio/wav" });
}

/** Text as words to hear: code blocks, links and markup marks go, and every space is one. @param {string} text */
const spoken = (text) =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    // Every hidden character, an emoji's too: the server's Unicode may not know an emoji this browser does.
    .replace(HIDDEN, " ")
    .replace(/[`*_#>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/**
 * About how many tokens a text takes, counted high: a byte-level vocabulary takes a word in about a token
 * per 3 bytes or fewer, and each mark apart. @param {string} text
 */
export const tokensOf = (text) => (text.match(/[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu) ?? []).reduce((n, piece) => n + (/^[\p{L}\p{M}\p{N}]/u.test(piece) ? Math.ceil(new TextEncoder().encode(piece).length / 3) : 1), 0);

/**
 * What the engine is told the recording likely holds, within the tokens it keeps: the glossary sentence always
 * (it is what works in a new conversation), then the names of the projects, sessions, providers and
 * models on the desk, this session's first, then the end of what was said in the conversation the box
 * answers, the latest words last, as the transcript before this one would read.
 * @param {string} key @param {string} sid @param {number} tokens
 */
export function vocabulary(key, sid, tokens) {
  const budget = Math.max(0, tokens - TOKEN_MARGIN);
  const glossary = opening();
  let left = budget - tokensOf(glossary);
  const own = S(sid);
  const sessions = [own, ...[...data.sessions].filter((s) => s !== own).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))];
  /** @type {string[]} */
  const names = [];
  let namesLeft = Math.min(NAMES_TOKENS, left);
  for (const s of sessions) {
    if (!s) continue;
    for (const raw of [s.project.name, s.title, s.provider, metricsOf(s.id)?.model]) {
      const name = spoken(raw ?? "");
      const cost = tokensOf(name) + 1;
      if (name === "" || names.includes(name) || cost > NAME_TOKENS || cost > namesLeft) continue;
      names.push(name);
      namesLeft -= cost;
      left -= cost;
    }
  }
  const tail = conversationTail(key, sid, left);
  return [glossary, names.length ? `${names.join(", ")}.` : "", tail].filter(Boolean).join(" ");
}

/** The last words said in the box's conversation, at most `budget` tokens of them: the question it answers last. @param {string} key @param {string} sid @param {number} budget */
function conversationTail(key, sid, budget) {
  const said = (ui.conversations.get(sid) ?? []).filter((m) => m.from !== "agent" && !m.compaction).map((m) => m.text);
  const q = key.startsWith("answer-") ? data.questions.find((x) => key === `answer-${x.id}`) : undefined;
  if (q && said.at(-1)?.trim() !== q.text.trim()) said.push(q.text);
  /** @type {string[]} */
  const words = [];
  let left = budget;
  for (let i = said.length - 1; i >= 0 && left > 0; i--) {
    const ws = spoken(said[i] ?? "").split(" ").filter(Boolean);
    for (let j = ws.length - 1; j >= 0; j--) {
      const word = ws[j] ?? "";
      const cost = tokensOf(word);
      if (cost > left) {
        left = 0;
        break;
      }
      words.unshift(word);
      left -= cost;
    }
  }
  return words.join(" ");
}
