// @ts-check
// Reviews: a page a session made for the developer to review, published to the desk. It opens filling
// the window in a sandboxed frame, under a slim bar; what the page saves goes to the desk, so the
// review goes on from any device, days later, and its answers are sent to the session from here.
import { dialog, h, icon, patch, REVIEWS_KEY } from "./dom.js";
import { logError } from "./errors.js";
import { TEXT } from "./text.js";
import { ago, dayLabel, stamp } from "./format.js";
import { armedButton } from "./control.js";
import { badge, inform, localLink, projectMark, report, sayIn, sheetError, shortUrl } from "./pieces.js";
import { bindDraft, draftKind, draftWent, textOf } from "./drafts.js";
import { DeskError, getJson, OfflineError, post, postJson, refresh, run, statusLine, unlockEnded } from "./server.js";
import { absent, data, ID, isLive, label, ON_THIS_MACHINE, page, S, takesMessages, ui } from "./state.js";
import { LOCAL_URL, LOCAL_URL_MAX } from "./input-rules.js";
import { inToReview, lateLine, lateUnseen, OPTION_LABEL_MAX, parseProgress, REVIEW_KEY_MAX, REVIEW_MISSING_MAX, REVIEW_NOTE_MAX, REVIEW_PROGRESS_MAX, REVIEW_STATE_MAX, REVIEW_SUMMARY_MAX, latestRoundAt, reviewLine, roundSent, roundUnopened } from "./review-rules.js";

/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("../core/protocol.ts").ReviewLate} ReviewLate */
/** `options`: what the options marked in the page read as, built by the desk (src/core/options.ts). @typedef {{ data: Record<string, string>, summary?: string, options?: string, rev: number }} Saved */
/** @typedef {{ op: "set", key: string, value: string } | { op: "remove", key: string } | { op: "clear" }} Op */
/**
 * What the page changed and the desk has not saved yet: a clear first, then the last change of each key
 * (the desk keeps the last write of a key, so earlier ones need not travel).
 * `round`: the round the page that made them shows (none: kept by a page older than rounds on changes).
 * @typedef {{ clear: boolean, keys: Map<string, string | null>, progress?: string, summary?: string, round?: number }} Pending
 */

/** The longest notice the page has the desk show. */
const NOTICE_MAX = 500;
/** The page's changes travel together, at most this often. */
const BATCH_MS = 400;
/** How long Send waits for the page to hand over its answers before the sheet opens without them. */
const COLLECT_MS = 250;
/** Untouched this long, a review open says so, calmly. */
const UNTOUCHED_MS = 2 * 24 * 3600_000;

/** @param {string} id */
const R = (id) => data.reviews.find((r) => r.id === id);
/** Its latest round's number; 0 for none. @param {Review | undefined} r */
const latestRound = (r) => r?.rounds.at(-1)?.n ?? 0;
/** @param {{ done: number, total: number } | undefined} p */
const countOf = (p) => (p ? TEXT.review.count(p.done, p.total) : TEXT.review.notStarted);
/** @param {{ done: number, total: number } | undefined} p */
const percentOf = (p) => (p && p.total > 0 ? Math.min(100, Math.round((100 * p.done) / p.total)) : 0);
/** When the developer last did something with it: a change, else its latest round. @param {Review} r */
const touchedAt = (r) => [r.updatedAt, latestRoundAt(r), r.openedAt].filter((x) => typeof x === "string").sort().at(-1) ?? "";
/** Open and left alone for two days or more. @param {Review} r */
const untouched = (r) => !r.closedAt && Date.now() - Date.parse(touchedAt(r)) >= UNTOUCHED_MS;
/** The other device, as the desk tells them apart. */
const otherDevice = () => (ON_THIS_MACHINE ? "phone" : "computer");

// ---------- Kept on this device ----------

/**
 * `stale`: changes made in a round a newer one replaced before the desk saved them, never sent as the newer
 * round's: handed to the desk as their round's late answers (handOver) and dropped here once it keeps them;
 * `refused`, why the desk refused them, kept here until more changes of that round come. Those of no known
 * round (`round` 0) stay here.
 * `raw`: the round of the copy of the page this device keeps for offline (sw.js).
 * @typedef {{ round: number, ops: Op[], progress?: string, summary?: string, refused?: string }} Shelved
 * @typedef {{ ops?: Op[], progress?: string, summary?: string, round?: number, stale?: Shelved[], at?: number, raw?: number }} Kept
 */
/** @returns {Record<string, Kept>} */
function kept() {
  const raw = localStorage.getItem(REVIEWS_KEY);
  if (raw === null) return {};
  try {
    const v = /** @type {unknown} */ (JSON.parse(raw));
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not an object");
    return /** @type {Record<string, Kept>} */ (Object.fromEntries(Object.entries(v).filter(([id]) => ID.test(id))));
  } catch (error) {
    localStorage.removeItem(REVIEWS_KEY);
    report(TEXT.pageError(`saved review changes unreadable, dropped: ${/** @type {Error} */ (error).message}`), error);
    return {};
  }
}
/** @param {string} id @param {(k: Kept) => Kept} change */
function keep(id, change) {
  if (unlockEnded) return; // the reload to the PIN page must not write them back
  const all = kept();
  const next = change(all[id] ?? {});
  if (Object.values(next).some((v) => v !== undefined)) all[id] = next;
  else delete all[id];
  if (Object.keys(all).length) localStorage.setItem(REVIEWS_KEY, JSON.stringify(all));
  else localStorage.removeItem(REVIEWS_KEY);
}
/** @param {Pending} p @returns {Op[]} */
const opsOf = (p) => [...(p.clear ? [/** @type {Op} */ ({ op: "clear" })] : []), ...[...p.keys].map(([key, value]) => /** @type {Op} */ (value === null ? { op: "remove", key } : { op: "set", key, value }))];
/** @param {Kept} k @returns {Pending | undefined} */
function pendingOf(k) {
  if (!k.ops?.length && k.progress === undefined && k.summary === undefined) return undefined;
  /** @type {Pending} */
  const p = { clear: false, keys: new Map() };
  for (const o of k.ops ?? []) {
    if (o.op === "clear") ((p.clear = true), p.keys.clear());
    else if (o.op === "set" && typeof o.key === "string" && typeof o.value === "string") p.keys.set(o.key, o.value);
    else if (o.op === "remove" && typeof o.key === "string") p.keys.set(o.key, null);
  }
  if (typeof k.progress === "string") p.progress = k.progress;
  if (typeof k.summary === "string") p.summary = k.summary;
  if (typeof k.round === "number") p.round = k.round;
  return p;
}
/** `later` on top of `earlier`, both of one round. @param {Pending} earlier @param {Pending} later @returns {Pending} */
function combine(earlier, later) {
  const keys = later.clear ? new Map(later.keys) : new Map([...earlier.keys, ...later.keys]);
  return { clear: earlier.clear || later.clear, keys, progress: later.progress ?? earlier.progress, summary: later.summary ?? earlier.summary, round: later.round ?? earlier.round };
}
/** What waits for a review, as kept on this device. @param {Pending} p */
const keptOf = (p) => ({ ops: opsOf(p), progress: p.progress, summary: p.summary, round: p.round });
const nothingWaits = { ops: undefined, progress: undefined, summary: undefined, round: undefined };

// ---------- Saving to the desk ----------

/** @type {Map<string, Pending>} changes of each review waiting to travel */
const pending = new Map();
for (const [id, k] of Object.entries(kept())) {
  const p = pendingOf(k);
  if (p) pending.set(id, p);
}
/** @type {Set<string>} reviews whose changes are on their way */
const flying = new Set();
/** @type {Map<string, number>} */
const timers = new Map();
/** `error`, `note`: what the bar says, `error` as a failure. @type {Map<string, "saving" | "saved" | "kept" | { error: string } | { note: string }>} */
const status = new Map();
/**
 * Late answers on their way to the desk, by review and round (`<id> <round>`, handOver): the entry sent, as kept
 * (JSON), so what is shelved meanwhile is kept apart from it and goes next, alone. @type {Map<string, string>}
 */
const handing = new Map();

/**
 * The round of changes an older desk page kept without one: unambiguous only while the review has one
 * round; else unknown, and they are kept here, never sent. @param {string} id
 */
const roundOfOld = (id) => (R(id)?.rounds.length === 1 ? 1 : undefined);

/** @param {string} id @param {Pending} change */
function queue(id, change) {
  // Of a round the desk knows a newer one replaced, or of none known: the desk would refuse it, or could misplace it.
  if (change.round === undefined || change.round < latestRound(R(id))) return (shelve(id, change), paintBar());
  const waiting = pending.get(id);
  if (waiting) waiting.round ??= roundOfOld(id);
  // Changes of another round still waiting: kept apart, the older one never sent.
  if (waiting && waiting.round !== change.round) {
    if (waiting.round !== undefined && change.round < waiting.round) return (shelve(id, change), paintBar());
    pending.delete(id);
    shelve(id, waiting);
  }
  const p = combine(pending.get(id) ?? { clear: false, keys: new Map() }, change);
  pending.set(id, p);
  keep(id, (k) => ({ ...k, ...keptOf(p) }));
  status.set(id, "saving");
  paintBar();
  clearTimeout(timers.get(id));
  timers.set(id, window.setTimeout(() => void flush(id), BATCH_MS));
}

/**
 * A refusal the desk would repeat for these very answers (a closed review 409, a body it cannot read 400): final.
 * Anything else may pass later: the desk out of reach, failing (a busy lock, a full disk, Tailscale Serve's 502 while
 * it restarts), refusing this device (421) or behind the PIN. @param {unknown} error
 */
const refusedForGood = (error) => error instanceof DeskError && error.status >= 400 && error.status < 500 && error.status !== 421 && !error.locked;

/** After the desk failed a review's save, sendKept tries it again this long after, doubled each failure in a row up to RETRY_MAX_MS. */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 60_000;
/**
 * A review's two saves, each with a backoff of its own, as the desk's answer to one says nothing of the other: its
 * state (flush) and its earlier rounds' late answers (handOver). @typedef {"state" | "late"} Save
 */
/**
 * Saves the desk failed or did not answer, by review and Save: the failures in a row, the timer of the next try (0
 * once it is due), and whether the latest was out of reach, which the desk answering again makes due at once.
 * @type {Map<string, { failures: number, timer: number, away: boolean }>}
 */
const retries = new Map();
/** Whether sendKept last ran with the desk out of reach: the next one that finds it back sends what waited for it. */
let wasAway = false;
/**
 * The desk failed save `what` of review `id`, or did not answer it (`away`) while the page still reached it:
 * sendKept leaves it alone until its next try, set once a try. @param {string} id @param {Save} what @param {boolean} [away]
 */
function retryLater(id, what, away = false) {
  const was = retries.get(`${id} ${what}`);
  if (was?.timer) return; // tried again before its time (flushNow, a change made) and failed again: the next try stands
  const next = { failures: (was?.failures ?? 0) + 1, timer: 0, away };
  next.timer = window.setTimeout(() => ((next.timer = 0), sendKept()), Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (next.failures - 1)));
  retries.set(`${id} ${what}`, next);
}
/** The desk answered save `what` of review `id` (kept, or refused for good): nothing waits to be tried again. @param {string} id @param {Save} what */
function answered(id, what) {
  clearTimeout(retries.get(`${id} ${what}`)?.timer);
  retries.delete(`${id} ${what}`);
}
/** Whether sendKept may try save `what` of review `id` now: no failure of the desk waits for its next try. @param {string} id @param {Save} what */
const due = (id, what) => !retries.get(`${id} ${what}`)?.timer;

/**
 * Sends what waits for one review. Out of reach or failing (refusedForGood), it stays on this device and goes
 * when the desk answers again or at the next try (retryLater); refused, it is dropped and the bar says why (it would
 * be refused again).
 * @param {string} id
 */
async function flush(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const p = pending.get(id);
  if (!p || flying.has(id)) return;
  pending.delete(id);
  flying.add(id);
  const round = p.round ?? roundOfOld(id);
  if (round === undefined) {
    flying.delete(id);
    shelve(id, p);
    if (!pending.has(id)) keep(id, (k) => ({ ...k, ...nothingWaits }));
    return paintBar();
  }
  // A 2xx: the desk saved them, so they are never sent again, even when what follows fails.
  let saved = false;
  /** Kept on this device to go again: not sent again by this call. */
  let keptBack = false;
  try {
    const reply = await postJson(`/api/reviews/${id}/state`, { ops: opsOf(p), ...(round !== undefined ? { round } : {}), ...(p.progress !== undefined ? { progress: p.progress } : {}), ...(p.summary !== undefined ? { summary: p.summary } : {}) });
    saved = true;
    answered(id, "state");
    if (typeof (/** @type {{ rev?: unknown }} */ (reply).rev) !== "number") tellFailed(id, TEXT.review.savedOddReply(JSON.stringify(reply)));
    else status.set(id, pending.has(id) ? "saving" : "saved");
    if (!pending.has(id)) keep(id, (k) => ({ ...k, ...nothingWaits }));
  } catch (error) {
    if (error instanceof DeskError && error.status === 409 && /** @type {{ stale?: unknown }} */ (error.body)?.stale === true) {
      answered(id, "state");
      shelve(id, { ...p, round });
      if (!pending.has(id)) keep(id, (k) => ({ ...k, ...nothingWaits }));
    } else if (!saved && !refusedForGood(error)) {
      keptBack = true;
      const later = pending.get(id);
      // Changed meanwhile in a newer round: these, of the round before, the desk would refuse.
      const replaced = later?.round !== undefined && later.round !== round;
      if (replaced) shelve(id, { ...p, round });
      const back = replaced ? later : combine({ ...p, round }, later ?? { clear: false, keys: new Map() });
      pending.set(id, back);
      keep(id, (k) => ({ ...k, ...keptOf(back) }));
      keptForLater(id, "state", error);
    } else {
      answered(id, "state");
      tellNotSaved(id, /** @type {Error} */ (error).message, error);
      keep(id, (k) => (pending.has(id) ? k : { ...k, ...nothingWaits }));
    }
  } finally {
    flying.delete(id);
  }
  paintBar();
  if (pending.has(id) && !keptBack) await flush(id);
  else await refresh(); // the review's progress, as the desk now reads it, before anything relies on it (Send's line)
}
/** A review's save failed: its window's bar says why while it is open; closed, the status line does. @param {string} id @param {string} why @param {unknown} error */
const tellNotSaved = (id, why, error) => tellFailed(id, TEXT.review.notSaved(why), error);
/** What went wrong saving a review, said in its window's bar while it is open, else on the status line. @param {string} id @param {string} text @param {unknown} [error] */
function tellFailed(id, text, error = new Error(text)) {
  status.set(id, { error: text });
  if (current?.id === id) logError(text, error);
  else report(text, error);
}
/**
 * A save of review `id` kept on this device to go again at its next try (retryLater): out of reach, also once the
 * desk answers again (the status bar says it is offline; a lone failure while the page reaches it is no reason to
 * try at every drawing); the desk failing, said. @param {string} id @param {Save} what @param {unknown} error
 */
function keptForLater(id, what, error) {
  const away = error instanceof OfflineError;
  retryLater(id, what, away);
  if (away) return void status.set(id, "kept");
  tellNotSaved(id, TEXT.review.failedKept(/** @type {Error} */ (error).message), error);
}
/**
 * Changes made in a round a newer one replaced (or of a round not known), which the desk refuses or
 * could record as the newer round's: kept on this device, one entry a round (and apart, the one on its way
 * to the desk), never sent as the newer
 * round's; those of a known round handed to the desk as its late answers (handOver), the others kept
 * here and the developer told once; a counter's text alone is let go.
 * @param {string} id @param {Pending} p
 */
function shelve(id, p) {
  // A counter alone is no answer: the newer round's page counts its own.
  if (!p.clear && p.keys.size === 0 && p.summary === undefined) {
    if (status.get(id) === "saving" && !pending.has(id)) status.delete(id);
    return;
  }
  const round = p.round ?? 0;
  const sending = handing.get(`${id} ${round}`);
  /** Of this round and not on its way: merged with `p`; the one on its way stays as sent. @param {Shelved} x */
  const merged = (x) => x.round === round && JSON.stringify(x) !== sending;
  const earlier = (kept()[id]?.stale ?? []).filter(merged);
  const all = earlier.reduceRight((later, x) => combine(pendingOf(x) ?? { clear: false, keys: new Map() }, later), p);
  // Without `refused`: more changes of the round are offered to the desk again, with what it refused before.
  keep(id, (k) => ({ ...k, stale: [...(k.stale ?? []).filter((x) => !merged(x)), { round, ops: opsOf(all), progress: all.progress, summary: all.summary }] }));
  if (current?.id === id) showSync();
  if (round >= 1) {
    status.set(id, "saving");
    return void handOver(id);
  }
  status.set(id, { error: TEXT.review.notSaved(TEXT.review.staleRound(round)) });
  if (!earlier.length && current?.id !== id) inform(TEXT.review.staleRound(round));
}
/**
 * Hands the desk what this device keeps of rounds a newer one replaced, each as its round's late answers, one
 * entry a round at a time, oldest first: dropped here once the desk keeps them (what was shelved meanwhile is an
 * entry of its own, sent next: the desk merges by arrival, so nothing it kept is sent twice); refused, kept here
 * with why, and offered again only with more changes of that round; anything else (refusedForGood), kept as it
 * was and tried again at the next sendKept (retryLater). @param {string} id
 */
async function handOver(id) {
  // Each entry once a call: one this device could not settle (its storage locked out, another tab) is not sent again.
  const tried = new Set();
  for (;;) {
    const x = (kept()[id]?.stale ?? []).find((y) => y.round >= 1 && y.refused === undefined && !handing.has(`${id} ${y.round}`) && !tried.has(JSON.stringify(y)));
    if (!x) return;
    const key = `${id} ${x.round}`;
    const sent = JSON.stringify(x);
    tried.add(sent);
    /** The entry sent, changed as `change` says (undefined: dropped); those shelved meanwhile left as they are. @param {(y: Shelved) => Shelved | undefined} change */
    const settle = (change) =>
      keep(id, (k) => {
        const at = k.stale?.findIndex((y) => JSON.stringify(y) === sent) ?? -1;
        const was = k.stale?.[at];
        if (!k.stale || !was) return k;
        const next = change(was);
        return { ...k, stale: [...k.stale.slice(0, at), ...(next ? [next] : []), ...k.stale.slice(at + 1)] };
      });
    handing.set(key, sent);
    try {
      const reply = await postJson(`/api/reviews/${id}/late`, { round: x.round, ops: x.ops, ...(x.summary !== undefined ? { summary: x.summary } : {}) });
      // An answer of 2xx: the desk kept them, so they go from here even when its reply is malformed.
      settle(() => undefined);
      answered(id, "late");
      if (typeof (/** @type {{ rev?: unknown }} */ (reply).rev) === "number") {
        status.set(id, { note: TEXT.review.lateKept(x.round) });
        if (current?.id !== id) inform(TEXT.review.lateKept(x.round));
      } else tellFailed(id, TEXT.review.lateOddReply(x.round, JSON.stringify(reply)));
    } catch (error) {
      if (!refusedForGood(error)) {
        keptForLater(id, "late", error);
        return void paintBar();
      }
      const why = TEXT.review.lateRefused(x.round, /** @type {Error} */ (error).message);
      settle((y) => ({ ...y, refused: why }));
      answered(id, "late");
      tellNotSaved(id, why, error);
    } finally {
      handing.delete(key);
    }
    paintBar();
  }
}
/** Everything one review has waiting, sent now, and the desk's state fetched after. @param {string} id */
async function flushNow(id) {
  while (flying.has(id)) await new Promise((r) => setTimeout(r, 50));
  if (pending.has(id)) await flush(id);
}
/**
 * Everything one review has waiting, saved before an action that takes the desk's state as the developer's (Send,
 * Close): refused while any of it is still kept on this device, which the desk would otherwise go on without.
 * @param {string} id
 */
async function savedFirst(id) {
  await flushNow(id);
  if (pending.has(id)) throw new Error(TEXT.review.unsaved);
}
/** Changes kept offline go once the desk answers again (those the desk failed, at their next try), and those of rounds a newer one replaced as their late answers. */
export function sendKept() {
  if (ui.offline || !ui.loaded) return void (wasAway = true);
  if (wasAway) for (const r of retries.values()) if (r.away) (clearTimeout(r.timer), (r.timer = 0));
  wasAway = false;
  for (const id of [...pending.keys()]) {
    if (flying.has(id) || timers.has(id) || !due(id, "state")) continue;
    if (R(id)) void flush(id);
    else (pending.delete(id), keep(id, (k) => ({ stale: k.stale }))); // the review is gone from the desk: its changes have nowhere to go, those kept apart stay
  }
  for (const [id, k] of Object.entries(kept())) if (due(id, "late") && k.stale?.some((x) => x.round >= 1 && x.refused === undefined && !handing.has(`${id} ${x.round}`))) void handOver(id);
}

// ---------- The review open ----------

/**
 * `data`: the page's saved state as this page's frame has it, once `known`: what the desk holds besides
 * is another device's change. `edits`: how many changes the page made to `data`. `link`: a local preview the page
 * asked to open that the browser did not let open. `round`: the round its frame shows, the latest this page knew
 * when it made the frame (the frame loads that one or a later one: a send then is refused, never misrecorded).
 * `roundUnknown`: the frame's page said no round and this device kept none for it: Send is refused.
 * `missing`: the questions the page marks that are not decided yet, as its frame says: the first `names` in its
 * order, the one the bar's next tap brings into view, and how many in all.
 * @typedef {{ names: string[], next: string, count: number }} Missing
 * @typedef {{ id: string, frame: HTMLIFrameElement, round: number, roundUnknown: boolean, known: boolean, seen: string | undefined, data: Map<string, string>, edits: number,
 *   summary: string, options: string, progress: { done: number, total: number } | undefined, sync: boolean, collecting: number, strayed: boolean,
 *   link: string | null, missing: Missing | undefined }} Current
 */
/** @type {Current | null} */
let current = null;
/**
 * The question the bar went to that is in a part of the page not shown, and the notice saying so: gone at the next
 * tap, once that question is decided, or with its page (a new round, a page that strayed, the review closed).
 * @type {{ name: string, untell: () => void } | null}
 */
let hidden = null;
function untellHidden() {
  hidden?.untell();
  hidden = null;
}

/** Where this device was in a review, 0..1. @param {string} id */
const scrolledTo = (id) => {
  const at = Number(kept()[id]?.at);
  return at > 0 && at <= 1 ? at : 0;
};
/** @param {string} id */
const frameSrc = (id) => `/review/${encodeURIComponent(id)}${scrolledTo(id) ? `#at=${scrolledTo(id).toFixed(4)}` : ""}`;

/**
 * A new frame for the page: a sandbox without the desk's origin, scripts only, no referrer and no
 * permissions. A scripted page can still navigate its own frame: its one expected load is counted, and
 * a second means it went elsewhere, so the frame goes at once (`strayed`). @param {string} id
 */
function newFrame(id) {
  const frame = h("iframe", { class: "rv-frame", src: frameSrc(id), sandbox: "allow-scripts", referrerpolicy: "no-referrer", allow: "", title: TEXT.review.frameTitle });
  let loads = 0;
  frame.addEventListener("load", () => {
    if (++loads > 1 && current?.frame === frame) strayed();
  });
  return frame;
}

/** The page loaded another address in its frame: nothing of it stays, and the review can be opened again. */
function strayed() {
  if (!current) return;
  current.frame.remove();
  current.strayed = true;
  untellHidden();
  drawView();
}

/** What the desk holds of the page's saved state now. @param {string} id */
async function fetchSaved(id) {
  const v = /** @type {Saved} */ (await getJson(`/api/reviews/${id}/state`));
  if (typeof v !== "object" || v === null || typeof v.rev !== "number" || typeof v.data !== "object") throw new Error(`the desk's saved state of review ${id} is unreadable`);
  return v;
}
/** @param {Saved} saved */
function took(saved) {
  if (!current) return;
  current.known = true;
  current.data = new Map(Object.entries(saved.data));
  current.summary = saved.summary ?? "";
  current.options = saved.options ?? "";
}

/**
 * Opens a review filling the window. `fromRoute`: the page was loaded at its address (#rv=…), whose
 * entry becomes the desk's, so going back closes the review as it would have. `restored`: the tab came
 * back to an entry that showed it (reload, session restore, back or forward), no opening by the
 * developer, so its latest round stays unseen and a terminal prompt does not answer it (`openedAt`).
 * @param {string} id @param {{ fromRoute?: boolean, restored?: boolean }} [how]
 */
export function openReview(id, { fromRoute = false, restored = false } = {}) {
  const r = R(id);
  if (!r || !ID.test(id)) return;
  const d = dialog("review");
  if (current?.id === id && d.open) return;
  if (current) closeFrame();
  if (fromRoute) history.replaceState(null, "", location.pathname + location.search);
  if (history.state?.review !== id) history.pushState({ review: id }, "", `#rv=${id}`);
  const frame = newFrame(id);
  current = { id, frame, round: latestRound(r), roundUnknown: false, known: false, seen: r.updatedAt, data: new Map(), edits: 0, summary: "", options: "", progress: r.progress, sync: false, collecting: 0, strayed: false, link: null, missing: undefined };
  const shown = current;
  if (!restored) {
    // Even when this copy shows it opened: a newer round may be published but not fetched yet (the store keeps the first opening).
    const opened = !roundUnopened(r);
    run(
      post(`/api/reviews/${id}/opened`).catch((error) => {
        // Offline, the opening this copy shows is kept already: nothing to tell.
        if (!(opened && error instanceof OfflineError)) throw error;
      }),
    );
  }
  drawView();
  if (!d.open) d.showModal();
  // Changes kept from before go first: the page then loads with them.
  run(
    flushNow(id).then(async () => {
      if (current !== shown) return;
      d.append(frame);
      const saved = await fetchSaved(id).catch((error) => {
        if (!(error instanceof OfflineError)) throw error;
        status.set(id, "kept"); // offline: what is done now is kept here, and saved once the desk answers
        return null;
      });
      if (current !== shown || !saved) return drawView();
      took(saved);
      drawView();
      keepForOffline(r);
    }),
  );
}

/** The page, its saved state and the shim kept by this device's service worker (sw.js), to open it offline. @param {Review} r */
function keepForOffline(r) {
  if (!navigator.serviceWorker?.controller || kept()[r.id]?.raw === latestRound(r)) return;
  const get = (/** @type {string} */ url) => fetch(url).then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`${url}: ${res.status}`))));
  run(Promise.all([get(`/review/${encodeURIComponent(r.id)}/raw`), get("/review-shim.js")]).then(() => keep(r.id, (k) => ({ ...k, raw: latestRound(r) }))));
}

/** Leaves the page: what it changed is sent, the frame emptied. */
function closeFrame() {
  if (!current) return;
  const { id, frame } = current;
  current = null;
  untellHidden();
  frame.remove();
  if (pending.has(id)) void flush(id);
}

/** The bar and the frame, drawn again: the frame is kept unless replaced (Update). */
function drawView() {
  const d = dialog("review");
  if (!current) return;
  const r = R(current.id);
  if (!r) return;
  const t = TEXT.review;
  const s = S(r.sessionId);
  const st = status.get(r.id);
  const failed = typeof st === "object" && "error" in st;
  const saved = st === "saving" ? t.saving : st === "kept" ? t.offlineSaved : typeof st === "object" ? ("error" in st ? st.error : st.note) : t.saved;
  const everywhere = st === undefined || st === "saved" ? (ON_THIS_MACHINE ? h("span", { class: "lbl-long" }, t.savedEverywhere) : null) : null;
  const name = projectMark(r.project.name)[1];
  const sent = sentMark(r);
  const line = h("i", {});
  line.style.width = `${percentOf(current.progress ?? r.progress)}%`;
  // The bar is redrawn; the frame is only ever placed, as moving it would load the page again.
  const head = d.querySelector(":scope > .rv-head") ?? d.appendChild(h("div", { class: "rv-head", "data-status-line": "" }));
  for (const f of d.querySelectorAll(":scope > iframe")) if (f !== current.frame || current.strayed) f.remove();
  const away = d.querySelector(":scope > .rv-strayed");
  if (current.strayed && !away) d.append(h("div", { class: "rv-strayed", role: "status" }, h("p", {}, t.strayed), h("button", { class: "primary", onclick: reloadPage }, t.reopen)));
  else if (!current.strayed) away?.remove();
  patch(
    head,
    h(
      "header",
      { class: "rv-bar" },
      h("button", { class: "secondary rv-back", "aria-label": t.backTitle, title: t.backTitle, onclick: () => d.close() }, icon("back"), h("span", { class: "lbl" }, t.back)),
      h(
        "div",
        { class: "rv-name" },
        h("b", { title: r.title }, r.title),
        h(
          "span",
          { class: "rv-sub" },
          name,
          h("span", { class: "rv-dot pdot" }, "·"),
          missingCount(current, countOf(current.progress ?? r.progress)),
          sent ? [h("span", { class: "rv-dot" }, "·"), h("span", { class: "rv-sent-at" }, sent)] : null,
          h("span", { class: "rv-dot" }, "·"),
          h("span", { class: `rv-saved${st === "saving" ? " saving" : failed ? " failed" : st === undefined || st === "saved" ? " ok" : ""}`, title: saved, role: "status" }, failed ? icon("x") : icon("check"), h("span", {}, saved, everywhere)),
        ),
      ),
      current.sync
        ? h(
            "span",
            { class: "rv-sync", "data-key": "sync" },
            h("span", {}, latestRound(r) > current.round ? t.newRound : t.sync(r.updatedFrom === "remote" && ON_THIS_MACHINE ? "phone" : r.updatedFrom === "local" && !ON_THIS_MACHINE ? "computer" : null)),
            h("button", { class: "primary", onclick: reloadPage }, t.update),
          )
        : null,
      lateNotice(r),
      current.link ? h("span", { class: "rv-link", "data-key": "link", title: t.linkTitle }, localLink(current.link, [h("span", {}, t.openLink(shortUrl(current.link))), icon("go")], { cls: "secondary" })) : null,
      r.closedAt ? null : closeButton(r, "secondary danger rv-close-bar", [icon("archive"), h("span", { class: "lbl" }, t.close)], t.closeConfirm, drawView),
      h(
        "button",
        { class: "primary rv-send", onclick: collect },
        icon("send"),
        h("span", {}, t.send, s ? h("span", { class: "lbl-long" }, t.sendTo(s.provider)) : null),
      ),
    ),
    h("div", { class: "rv-line" }, line),
    // The window covers the status bar: the status line shows under its own bar.
    statusLine("rv-status"),
  );
}

/**
 * The bar's counter: while questions are not decided, it names the next one and is the button that brings it into
 * view in the page, each tap the one after. @param {Current} shown @param {string} count
 */
function missingCount(shown, count) {
  const m = shown.missing;
  const c = h("span", { class: "rv-count num" }, count);
  if (!m || m.count === 0 || shown.strayed) return c;
  const t = TEXT.review;
  const more = m.count - 1;
  return h(
    "button",
    { type: "button", class: "linkish rv-missing", title: t.missingTitle(m.names, m.count), "aria-label": t.missingLabel(count, m.next, more), onclick: () => shown.frame.contentWindow?.postMessage({ type: "next" }, "*") },
    c,
    h("span", { class: "rv-next" }, h("span", { class: "rv-next-word" }, t.missingWord(more)), t.missingName(m.next)),
    more ? h("span", { class: "rv-more" }, t.missingMore(more)) : null,
  );
}
/**
 * An earlier round's late answers the session has not seen, named calmly in the bar of the review open, and
 * sent on a confirming click under their own line (lateLine): to the session while it takes messages, else
 * copied for another conversation. Nothing for a closed review. @param {Review} r
 */
function lateNotice(r) {
  const late = r.closedAt ? undefined : lateUnseen(r)[0];
  if (!late) return null;
  const t = TEXT.review;
  const to = sessionRefusal(r) === null ? "session" : "other";
  const line = lateLine(r, late.round, to);
  return h(
    "span",
    { class: "rv-late", "data-key": "late", title: line },
    h("span", {}, t.late(late.round)),
    armedButton({ key: `${r.id} late ${late.round}`, id: "rv-late-send", text: to === "session" ? t.lateSend(late.round) : t.lateCopy(late.round), ask: to === "session" ? t.lateSendAsk : t.lateCopyAsk, title: line, redraw: drawView, act: () => sendLate(r, late, to, line) }),
  );
}
/**
 * Sends the late answers named, or copies their line (at the click itself, while the browser counts it as the
 * developer's): exactly the line shown. @param {Review} r @param {ReviewLate} late @param {"session" | "other"} to @param {string} line
 */
async function sendLate(r, late, to, line) {
  const copied = to === "other" ? navigator.clipboard.writeText(line) : null;
  if (copied) await copied.catch(() => Promise.reject(new Error(TEXT.review.sheet.copyFailed)));
  const reply = /** @type {{ line?: unknown }} */ (await postJson(`/api/reviews/${encodeURIComponent(r.id)}/send-late`, { round: late.round, to, rev: late.rev }));
  if (reply.line !== line) throw new Error(`the desk sent "${String(reply.line)}", not the line shown`);
  if (copied) inform(TEXT.review.sheet.copiedOther);
  await refresh();
}

/** Another device changed the review: the page is updated on a tap, never under the developer's finger. */
function showSync() {
  if (!current || current.sync) return;
  current.sync = true;
  drawView();
}
/** The page again, with the desk's latest, at the same place. */
function reloadPage() {
  if (!current) return;
  const shown = current;
  run(
    flushNow(shown.id)
      .then(() => fetchSaved(shown.id))
      .then((saved) => {
        if (current !== shown) return;
        took(saved);
        shown.sync = false;
        shown.strayed = false;
        shown.round = latestRound(R(shown.id)) || shown.round;
        shown.roundUnknown = false;
        shown.missing = undefined; // the new frame's page says its own
        untellHidden();
        shown.frame = newFrame(shown.id);
        drawView();
        dialog("review").append(shown.frame);
      }),
  );
}

/** @param {Record<string, string>} saved @param {Map<string, string>} mine */
const sameData = (saved, mine) => Object.keys(saved).length === mine.size && Object.entries(saved).every(([k, v]) => mine.get(k) === v);

/** The review open, redrawn with the desk's latest: its progress, and whether another device changed it. */
export function renderReview() {
  sendKept();
  const d = dialog("review");
  if (!current) return;
  const r = R(current.id);
  // A new round: shown on a tap, as another device's change; the sheet of the round before goes, as it sends no more.
  if (r && latestRound(r) > current.round) {
    showSync();
    if (sheet?.open) dialog("review-send").close();
  }
  if (sheet?.open) drawSheet();
  if (!r) return d.close(); // gone from the desk (closed elsewhere)
  if (r.updatedAt !== current.seen && !flying.has(r.id) && !pending.has(r.id) && !current.sync) {
    current.seen = r.updatedAt;
    const shown = current;
    const edits = shown.edits;
    run(
      fetchSaved(r.id).then((saved) => {
        if (current !== shown || !shown.known) return;
        // The page changed while the desk answered: what it sent is older than this frame's, so it is checked again later.
        if (shown.edits !== edits) shown.seen = undefined;
        else if (!sameData(saved.data, shown.data)) showSync();
      }),
    );
  }
  if (current.progress && r.progress && !pending.has(r.id) && !flying.has(r.id)) current.progress = r.progress;
  drawView();
}
/** The bar's progress and Saved, after a change. */
function paintBar() {
  if (current) drawView();
}

// The review's window: closing it (its button, Escape, a phone's back) leaves the page and its history entry.
const view = dialog("review");
view.addEventListener("close", () => {
  closeFrame();
  if (history.state?.review) history.back();
  page.render();
});
addEventListener("popstate", () => {
  const id = /** @type {{ review?: unknown } | null} */ (history.state)?.review;
  if (typeof id === "string") openReview(id, { restored: true });
  else if (view.open) view.close();
});

// ---------- The page's messages ----------

/** @param {unknown} v @param {number} max */
const text = (v, max) => typeof v === "string" && v.length <= max;

addEventListener("message", (e) => {
  // Only the frame of the review open speaks here, and nothing it says is a command.
  // A sandboxed page has no origin: its messages come as from "null". The review is the one this page framed, never one a message names.
  if (!current || current.strayed || e.source !== current.frame.contentWindow || e.origin !== "null") return;
  const m = /** @type {Record<string, unknown>} */ (e.data);
  if (typeof m !== "object" || m === null || m.agentDesk !== 1) return;
  const id = current.id;
  // The round the frame's page is: as the desk served it, else as this device kept its copy (keepForOffline);
  // it is the round shown, which Send names, and none known keeps the page's changes here.
  const said = typeof m.round === "number" && Number.isSafeInteger(m.round) && m.round >= 1 ? m.round : undefined;
  const raw = said === undefined ? Number(kept()[id]?.raw) : NaN;
  const round = said ?? (Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined);
  if (round === undefined && !current.roundUnknown) {
    current.roundUnknown = true;
    showSync();
  } else if (round !== undefined && (round !== current.round || current.roundUnknown)) {
    current.round = round;
    current.roundUnknown = false;
    renderReview();
  }
  const bad = (/** @type {string} */ what) => report(TEXT.review.badMessage(what));
  switch (m.type) {
    case "set":
      if (!text(m.key, REVIEW_KEY_MAX) || !text(m.value, REVIEW_STATE_MAX)) return bad(`a value for "${String(m.key).slice(0, 40)}" too large or not text`);
      current.data.set(/** @type {string} */ (m.key), /** @type {string} */ (m.value));
      current.edits++;
      return queue(id, { clear: false, keys: new Map([[/** @type {string} */ (m.key), /** @type {string} */ (m.value)]]), round });
    case "remove":
      if (!text(m.key, REVIEW_KEY_MAX)) return bad("a key too long or not text");
      current.data.delete(/** @type {string} */ (m.key));
      current.edits++;
      return queue(id, { clear: false, keys: new Map([[/** @type {string} */ (m.key), null]]), round });
    case "clear":
      current.data.clear();
      current.edits++;
      return queue(id, { clear: true, keys: new Map(), round });
    case "progress": {
      if (!text(m.text, REVIEW_PROGRESS_MAX)) return bad("a progress text too long");
      const p = parseProgress(/** @type {string} */ (m.text));
      const known = R(id)?.progress;
      if (p) current.progress = p;
      // The counter as the page loads says what the desk already knows: nothing to save.
      if (p && known && p.done === known.done && p.total === known.total && !pending.get(id)?.progress) return paintBar();
      return queue(id, { clear: false, keys: new Map(), progress: /** @type {string} */ (m.text), round });
    }
    case "scroll": {
      const at = Number(m.at);
      if (!(at >= 0 && at <= 1)) return bad("a scroll position out of 0..1");
      return keep(id, (k) => ({ ...k, at: at || undefined }));
    }
    case "copy": {
      if (!text(m.text, REVIEW_SUMMARY_MAX)) return bad("answers too long to keep");
      const answers = /** @type {string} */ (m.text);
      if (answers) {
        current.summary = answers;
        queue(id, { clear: false, keys: new Map(), summary: answers, round });
      }
      // The page's own "copy answers" opens Send too: it is what the developer was going to do with them.
      clearTimeout(current.collecting);
      current.collecting = 0;
      return openSend();
    }
    case "missing": {
      const { names, next, count } = m;
      if (!Array.isArray(names) || names.length > REVIEW_MISSING_MAX || !names.every((n) => text(n, OPTION_LABEL_MAX))) return bad("a list of questions not decided that is too long or not text");
      if (!text(next, OPTION_LABEL_MAX) || !Number.isSafeInteger(count) || /** @type {number} */ (count) < names.length || /** @type {number} */ (count) > 1_000_000 || (names.length === 0) !== (count === 0)) return bad("a count of questions not decided that does not add up");
      current.missing = { names: /** @type {string[]} */ (names), next: /** @type {string} */ (next), count: /** @type {number} */ (count) };
      // Decided, it is gone from the list; past the list's first names it cannot be told, and its notice waits for the next tap.
      if (hidden && (count === 0 || (names.length === count && !names.includes(hidden.name)))) untellHidden();
      if (sheet?.open) drawSheet();
      return paintBar();
    }
    case "revealed": {
      if (!text(m.name, OPTION_LABEL_MAX) || typeof m.shown !== "boolean") return bad("a question brought into view that is not named");
      untellHidden();
      if (!m.shown) hidden = { name: /** @type {string} */ (m.name), untell: inform(TEXT.review.missingHidden(/** @type {string} */ (m.name))) };
      return;
    }
    case "shown":
      return; // the page loaded: its round, read above
    case "notice":
      if (!text(m.text, NOTICE_MAX)) return bad("a notice too long");
      return inform(/** @type {string} */ (m.text));
    case "open":
      if (!text(m.url, LOCAL_URL_MAX) || !URL.canParse(/** @type {string} */ (m.url))) return bad("a link that is not a web address");
      return openLink(/** @type {string} */ (m.url));
    default:
      return bad(`a message of type "${String(m.type).slice(0, 40)}"`);
  }
});

/**
 * A link the page asks to open, in a tab of its own, only to a local preview, and only on this computer: on
 * another device localhost is that device. A browser opens a tab only within the developer's click; when
 * the click in the frame did not reach the desk (Safari), the bar offers the link to click once.
 * @param {string} url
 */
function openLink(url) {
  if (!current) return;
  if (!LOCAL_URL.test(url)) return inform(TEXT.review.outside(url));
  if (!ON_THIS_MACHINE) return inform(TEXT.onComputer(shortUrl(url)));
  // With noopener, open() returns null even when it opens: the click's activation says whether it may.
  if (navigator.userActivation?.isActive) {
    window.open(url, "_blank", "noopener,noreferrer");
    current.link = null;
  } else current.link = url;
  drawView();
}

/** Send asks the page for its answers first (the button it marked), then opens the sheet, with them or without. */
function collect() {
  if (!current) return;
  current.frame.contentWindow?.postMessage({ type: "collect" }, "*"); // the sandboxed page has no origin to name
  clearTimeout(current.collecting);
  const shown = current;
  current.collecting = window.setTimeout(() => {
    shown.collecting = 0;
    if (current === shown) openSend();
  }, COLLECT_MS);
}

// ---------- Send ----------

/**
 * The message the desk sends or copies for the round the page shows, as the desk writes it: its line, then the
 * developer's note verbatim. @param {Review} r @param {"session" | "other"} to @param {string} note trimmed; "" for none @param {number} round
 */
const sendLine = (r, to, note, round) => reviewLine(r, round, r.progress, to, note || undefined);

/** Why the session that asked cannot get it now, or null when it can. @param {Review} r */
function sessionRefusal(r) {
  const s = S(r.sessionId);
  if (!s || !isLive(s)) return TEXT.review.sheet.ended;
  return takesMessages(s) ? null : TEXT.review.sheet.notTaking;
}

/**
 * The sheet's choices while it is open, and the revision of the answers and the round it shows.
 * @type {{ id: string, to: "session" | "other", keep: boolean, refused: string | null, open: boolean, rev: number, round: number, error: string | null } | null}
 */
let sheet = null;
/** A review's note as written, kept until it is sent. */
const noteKey = draftKind("note", {
  open: (id) => {
    const r = R(id);
    return r ? inToReview(r) : absent();
  },
  about: (id) => {
    const r = R(id);
    return r && TEXT.unsent.note(r.title);
  },
  went: (id, { text }) => R(id)?.sends.at(-1)?.note === text.trim(),
});
/** @param {string} id */
const noteOf = (id) => textOf(noteKey(id));
/** What the sheet showed when it was last drawn. */
let sheetDrawn = "";

/** Opens the Send sheet once what the page changed is saved, so the line and the answers are the desk's. */
function openSend() {
  if (!current) return;
  const shown = current;
  run(
    flushNow(shown.id).then(async () => {
      // The answers and the revision as the desk holds them: what a send records.
      const saved = await fetchSaved(shown.id);
      const r = R(shown.id);
      if (current !== shown || !r) return;
      if (latestRound(r) > shown.round) throw new Error(TEXT.review.sheet.newRound); // its bar offers the new round
      if (shown.roundUnknown) throw new Error(TEXT.review.sheet.roundUnknown);
      shown.summary = saved.summary ?? "";
      shown.options = saved.options ?? "";
      const refused = sessionRefusal(r);
      const p = r.progress;
      if (!sheet?.open) sheet = { id: r.id, to: refused ? "other" : "session", keep: !(p && p.done >= p.total), refused, open: true, rev: saved.rev, round: shown.round, error: null };
      else (sheet.rev = saved.rev), (sheet.round = shown.round);
      drawSheet();
      const d = dialog("review-send");
      if (!d.open) d.showModal();
    }),
  );
}

function drawSheet() {
  const d = dialog("review-send");
  const r = current && R(current.id);
  if (!r || !sheet || !current) return;
  const t = TEXT.review.sheet;
  const s = S(r.sessionId);
  const p = r.progress;
  const choice = sheet;
  const lead = p ? (p.done >= p.total ? t.complete(p.total) : t.partial(countOf(p), otherDevice())) : t.none;
  const missing = current.missing?.count ? t.missing(current.missing.names, current.missing.count) : null;
  const sessionHint = choice.refused ?? (s && data.listening.includes(s.id) ? t.sessionNow : t.sessionNext);
  /** @param {"session" | "other"} to @param {string} title @param {string} hint @param {boolean} off */
  const option = (to, title, hint, off) =>
    h(
      "label",
      { class: `rv-opt${off ? " off" : ""}` },
      h("input", { type: "radio", name: "rv-dest", value: to, checked: choice.to === to, disabled: off, onchange: () => ((choice.to = to), drawSheet()) }),
      h("span", {}, h("b", {}, title), h("small", {}, hint)),
    );
  const line = sendLine(r, choice.to, noteOf(r.id).trim(), choice.round);
  // What the decision records, the page's words: the options marked, then what it copied.
  const answers = [current.options, current.summary].filter(Boolean).join("\n\n");
  const provider = s?.provider ?? data.sessions.find((x) => x.project.name === r.project.name)?.provider ?? "";
  // Redrawn only when what it shows changed: the answers can be long, and a redraw at every fetch would be for nothing.
  const shows = JSON.stringify([lead, missing, sessionHint, s && label(s), choice, line, answers, current.data.size, provider]);
  if (shows === sheetDrawn) return;
  sheetDrawn = shows;
  const box = h("textarea", { "data-key": "rv-note", rows: 3, maxlength: REVIEW_NOTE_MAX, placeholder: t.notePlaceholder, oninput: drawSheet });
  bindDraft(box, noteKey(r.id));
  patch(
    d,
    h(
      "form",
      { method: "dialog", class: "rv-form", onsubmit: (e) => (e.preventDefault(), submit(r, line)) },
      h("h2", { id: "rv-sheet-title", tabindex: "-1", autofocus: true }, t.title),
      h("p", { class: "lead" }, lead),
      missing ? h("p", { class: "lead rv-missing-list" }, missing) : null,
      h("fieldset", { class: "rv-dest" }, option("session", t.session, [s ? `${label(s)} · ` : "", sessionHint].join(""), choice.refused !== null), option("other", t.other, t.otherHint(provider), false)),
      h(
        "label",
        { class: "rv-note" },
        h("span", { class: "rv-eyebrow" }, t.note),
        box,
      ),
      h("div", { class: "rv-msg" }, h("span", { class: "rv-eyebrow" }, choice.to === "session" ? t.sessionLine : t.otherLine), h("pre", { class: "rv-line-text" }, line)),
      h("details", { class: "rv-answers", open: true }, h("summary", {}, t.answers), answers ? h("pre", {}, answers) : h("p", { class: "muted" }, t.noSummary(current.data.size))),
      h("label", { class: "rv-keep" }, h("input", { type: "checkbox", checked: choice.keep, onchange: (e) => (choice.keep = /** @type {HTMLInputElement} */ (e.target).checked) }), t.keep),
      // Why the last Send did not go, in the sheet that sent it.
      choice.error ? sheetError(choice.error) : null,
      h(
        "div",
        { class: "rv-row" },
        h("button", { type: "button", class: "secondary", onclick: () => d.close() }, t.cancel),
        h("button", { type: "submit", class: "primary" }, choice.to === "session" ? [icon("send"), t.go] : [icon("copy"), t.copyLine]),
      ),
    ),
  );
  d.setAttribute("aria-labelledby", "rv-sheet-title");
}
dialog("review-send").addEventListener("close", () => {
  if (sheet) sheet.open = false;
  sheetDrawn = "";
});

/** Sends, or copies, the line shown: exactly that line, never another. @param {Review} r @param {string} line */
function submit(r, line) {
  if (!sheet) return;
  const choice = sheet;
  const t = TEXT.review.sheet;
  const d = dialog("review-send");
  const written = noteOf(r.id);
  const note = written.trim();
  // Copied at the click itself, while the browser still counts it as the developer's.
  const copied = choice.to === "other" ? navigator.clipboard.writeText(line) : null;
  choice.error = null;
  drawSheet();
  (async () => {
      if (copied) await copied.catch(() => Promise.reject(new Error(t.copyFailed)));
      // What the page changed last goes first: the line the desk then builds must be the one shown.
      await savedFirst(r.id);
      const now = R(r.id);
      if (!now || sendLine(now, choice.to, noteOf(r.id).trim(), choice.round) !== line) {
        drawSheet();
        throw new Error(t.changed);
      }
      try {
        const reply = /** @type {{ line?: unknown }} */ (await postJson(`/api/reviews/${r.id}/send`, { to: choice.to, rev: choice.rev, round: choice.round, options: current?.options ?? "", ...(note ? { note } : {}) }));
        if (reply.line !== line) throw new Error(`the desk sent "${String(reply.line)}", not the line shown`);
      } catch (error) {
        if (error instanceof DeskError && error.status === 409) {
          const body = /** @type {{ stale?: unknown, round?: unknown }} */ (error.body);
          // A round published since the page showed its own: the developer sees it before anything is sent.
          if (body.stale === true && typeof body.round === "number" && body.round !== choice.round) {
            d.close();
            showSync();
            throw new Error(t.newRound, { cause: error }); // a 409, which the error log does not take (server.js)
          }
          // The answers changed since the sheet showed them (another device): shown again, not sent.
          if (body.stale === true) {
            openSend();
            throw new Error(t.changed, { cause: error }); // a 409, which the error log does not take (server.js)
          }
          // The session could not take it after all: the line goes to another conversation instead.
          if (choice.to === "session") {
            choice.refused = error.message;
            choice.to = "other";
            drawSheet();
          }
        }
        throw error;
      }
      draftWent(noteKey(r.id), written);
      d.close();
      // Kept open, its Send button says it went; closed, the status line says where the copied line goes.
      const button = dialog("review").querySelector(".rv-send");
      if (choice.keep && button) sayIn(button, copied ? TEXT.said.copied : t.sentShort);
      if (!choice.keep) {
        await post(`/api/reviews/${r.id}/close`);
        dialog("review").close();
        if (copied) inform(t.copiedOther);
      }
      await refresh();
  })()
    .catch((/** @type {Error} */ e) => {
      logError(e.message, e);
      // Its sheet closed meanwhile: said on the status line, which the review's bar shows too.
      if (d.open && sheet === choice) {
        choice.error = e.message;
        drawSheet();
      } else report(e.message, e);
    })
    .finally(() => page.render());
}

// ---------- Closing ----------

/**
 * Closes the review without sending it, after a confirming click: it leaves its session's card. What the
 * page changed last is saved first.
 * @param {Review} r @param {string} cls @param {import("./dom.js").Child} idle @param {string} ask @param {() => void} redraw
 */
function closeButton(r, cls, idle, ask, redraw) {
  const t = TEXT.review;
  const act = () =>
    savedFirst(r.id)
      .then(() => post(`/api/reviews/${encodeURIComponent(r.id)}/close`))
      .then(() => {
        // Closed, it leaves its session's card, and its window closes.
        if (current?.id === r.id) dialog("review").close();
      });
  return armedButton({ key: `${r.id} close`, id: "rv-close", text: t.closeTitle, ask, act, redraw, cls: `${cls} arm-swap`, title: t.closeHint, idle });
}

// ---------- On the desk ----------

/** Where the last change was made, from this device's side. @param {Review} r */
function changedOn(r) {
  const w = TEXT.review.where;
  if (r.updatedFrom === "remote") return w.phone;
  return ON_THIS_MACHINE ? w.thisComputer : w.yourComputer;
}

/**
 * Where a review stands beyond its line, in the window: its last send and whether a session read it
 * since; else that it lies untouched, or where and when it last changed; nothing for one never touched.
 * @param {Review} r
 */
export function reviewFacts(r) {
  const t = TEXT.review;
  const last = r.sends.at(-1);
  if (last) {
    const read = r.collected && r.collected.at >= last.at ? ago(r.collected.at) : null;
    return h("div", { class: "rv-sent", "data-key": `rvf-${r.id}` }, icon("check"), h("span", {}, last.to ? t.sentSession(ago(last.at), read) : t.sentOther(ago(last.at), read)));
  }
  const text = untouched(r) ? t.untouched(dayLabel(touchedAt(r))) : r.updatedAt ? t.lastChange(changedOn(r), ago(r.updatedAt)) : null;
  return text === null ? null : h("div", { class: "faint", "data-key": `rvf-${r.id}` }, text);
}

/**
 * Its latest round's last send, said on its line and in its window's bar so a review kept open after it reads
 * apart from one never sent; null while that round is unsent. @param {Review} r @returns {string | null}
 */
function sentMark(r) {
  const last = roundSent(r) ? r.sends.at(-1) : undefined;
  if (!last) return null;
  return last.to ? TEXT.review.sentAt(stamp(last.at)) : TEXT.review.copiedAt(stamp(last.at));
}

/**
 * A review's line on the card of its session: what it is, its round, how far along, and the way into it;
 * one click opens it. @param {Review} r
 */
export function reviewCardLine(r) {
  const t = TEXT.review;
  const fresh = roundUnopened(r);
  const round = r.rounds.length > 1 ? t.round(r.rounds.length) : "";
  // «New» with its own separator: a card that sets the rounds not opened apart (in bold) leaves it out whole.
  const isNew = fresh ? h("span", { class: "rv-sl-new" }, round ? ` · ${t.new}` : `${t.new} · `) : null;
  // Published from a page opened in the browser while several reviews of its session were open: those still open are named.
  const earlier = (r.mayContinue ?? []).map(R).filter((x) => x !== undefined && !x.closedAt).map((x) => x?.title ?? "");
  const late = r.closedAt ? [] : lateUnseen(r).map((x) => x.round);
  const after = [countOf(r.progress), sentMark(r) ?? "", earlier.length > 0 ? t.mayContinue(earlier) : "", late.length > 0 ? t.lateOn(late) : ""].filter(Boolean).join(" · ");
  const line = h(
    "div",
    {
      class: `rv-sline${fresh ? " fresh" : ""}`,
      role: "button",
      tabindex: "0",
      title: r.title,
      onclick: (e) => (e.stopPropagation(), openReview(r.id)),
      onkeydown: (e) => /** @type {KeyboardEvent} */ (e).key === "Enter" && (e.stopPropagation(), openReview(r.id)),
    },
    badge("review"),
    // One line cut at its end; the parts apart, for a card that lines them up in columns (style.css .pv-rvs).
    h("span", { class: "rv-sl-t" }, h("span", { class: "rv-sl-n" }, r.title), h("span", { class: "rv-sl-sep" }, " · "), h("span", { class: "rv-sl-f" }, isNew ? [round, isNew, `${round ? " · " : ""}${after}`] : [round, after].filter(Boolean).join(" · "))),
    h("span", { class: "linkish rv-sl-go" }, fresh ? t.open : t.continue),
  );
  return line;
}
