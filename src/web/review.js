// @ts-check
// Reviews: a page a session made for the developer to review, published to the desk. It opens filling
// the window in a sandboxed frame, under a slim bar; what the page saves goes to the desk, so the
// review goes on from any device, days later, and its answers are sent to the session from here.
import { deviceStorage, FORGOTTEN_KEY, keepsDevice, onKeepsAgain, REVIEWS_KEY } from "./device.js";
import { dialog, h, icon, patch } from "./dom.js";
import { logError } from "./errors.js";
import { TEXT } from "./text.js";
import { ago, dayLabel, stamp } from "./format.js";
import { armedButton } from "./control.js";
import { badge, inform, localLink, projectMark, report, sayIn, sheetError, shortUrl } from "./pieces.js";
import { bindDraft, draftKind, draftWent, textOf } from "./drafts.js";
import { DeskError, getJson, OfflineError, post, postJson, refresh, run, statusLine } from "./server.js";
import { absent, data, ID, isLive, label, ON_THIS_MACHINE, page, S, takesMessages, ui } from "./state.js";
import { LOCAL_URL, LOCAL_URL_MAX } from "./input-rules.js";
import { CHANGE_ID, foldOps, opKey, readGroups, readReviewOp, REVIEW_OPS_MAX } from "./review-ops.js";
import { inToReview, lateLine, lateUnseen, OPTION_LABEL_MAX, OPTIONS_KEY, parseProgress, REVIEW_KEY_MAX, REVIEW_MISSING_MAX, REVIEW_NOTE_MAX, REVIEW_PROGRESS_MAX, REVIEW_STATE_MAX, REVIEW_SUMMARY_MAX, latestRoundAt, reviewLine, roundSent, roundUnopened } from "./review-rules.js";

/** @typedef {import("../core/protocol.ts").Review} Review */
/** @typedef {import("../core/protocol.ts").ReviewLate} ReviewLate */
/** `options`: what the options marked in the page read as, built by the desk (src/core/options.ts). @typedef {{ data: Record<string, string>, summary?: string, options?: string, rev: number }} Saved */
/** @typedef {import("./review-ops.js").ReviewOp} Op */
/**
 * What the page changed and the desk has not saved yet: its operations folded, one a field (foldOps), as each
 * sets its field whole. `round`: the round the page that made them shows (none: kept by a page older than rounds on changes).
 * @typedef {{ ops: Op[], progress?: string, summary?: string, round?: number }} Pending
 */
/**
 * Changes sent to the desk whose answer has not come: sent again as they are, with their `id` and `sender`, until the
 * desk answers (it applies a sender's last change once); what changes meanwhile waits apart, in Pending.
 * @typedef {Pending & { id: string, sender: string, round: number }} Batch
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

/** A change's id, for the desk to apply it once however often it is sent (CHANGE_ID). */
const newChangeId = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, "-").replace(/\//g, "_");
/**
 * This page as the sender of the changes it makes (CHANGE_ID): one change on its way at a time to a review's state,
 * and to each of its rounds' late answers, each after the one before was answered, so the desk keeps only its
 * last. Never kept: another load of the page (a reload, another tab) is another sender, and a change kept on the
 * device goes again under the sender it went with.
 */
const SENDER = newChangeId();
/**
 * This page's part of what the device keeps of its reviews' changes, written by this page alone while it lives
 * (its lock held, OWNER): another tab's is another key, so no tab writes over another's, and what a page gone left
 * is taken over by one page only (adopt).
 */
const OWN_KEY = `${REVIEWS_KEY}:${SENDER}`;
/** Where this device was in each review, and the round of the copy it keeps for offline: the device's, any tab writes it. */
const DEVICE_KEY = `${REVIEWS_KEY}:device`;
/**
 * `ops`, `progress`, `summary`, `round`: what waits (Pending). `sending`: what went to the desk without its answer
 * yet (Batch), sent again as it is until the desk answers.
 * `stale`: changes made in a round a newer one replaced before the desk saved them, never sent as the newer
 * round's: handed to the desk as their round's late answers (handOver) and dropped here once it keeps them;
 * `refused`, why the desk refused them, kept here until more changes of that round come. Those of no known
 * round (`round` 0) stay here. A round's entries go in the order kept: those with an `id` and `sender` (sent, or a
 * change refused as stale on its way to the state, which keeps them), then one not sent yet, which what is shelved
 * meanwhile joins.
 * @typedef {{ round: number, ops: Op[], progress?: string, summary?: string, refused?: string, id?: string, sender?: string }} Shelved
 * @typedef {{ ops?: Op[], progress?: string, summary?: string, round?: number, sending?: Batch, stale?: Shelved[] }} Kept
 */
/**
 * A review's entry under DEVICE_KEY: `at`, where this device was in it (0..1); `raw`, the round of the copy of the
 * page this device keeps for offline (sw.js). An older desk page kept them beside its changes, under REVIEWS_KEY.
 * @typedef {{ at?: number, raw?: number }} OnDevice
 */
/**
 * What this page could not write to the device's storage (full, or locked since: deviceStorage), by key, used in its
 * place until a write succeeds, and why, which the bar says while anything of the review open waits. @type {Map<string, string>}
 */
const unwritten = new Map();
/** @type {string | undefined} */
let notKeptWhy;
/** Takes it back from the status line, if said there. @type {(() => void) | undefined} */
let unsay;
/** This page's part as last written (OWN_KEY), read here and not there: another tab's wipe takes it from the device while this page stays open. @type {string | null} */
let ownPart = null;
/** What the device keeps under `key`, by review. @param {string} key @returns {Record<string, Kept & OnDevice>} */
function keptAt(key) {
  const raw = unwritten.get(key) ?? (key === OWN_KEY ? ownPart : localStorage.getItem(key));
  if (raw === null) return {};
  try {
    const v = /** @type {unknown} */ (JSON.parse(raw));
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not an object");
    return /** @type {Record<string, Kept & OnDevice>} */ (Object.fromEntries(Object.entries(v).filter(([id]) => ID.test(id))));
  } catch (error) {
    localStorage.removeItem(key);
    unwritten.delete(key);
    report(TEXT.pageError(`saved review changes unreadable, dropped: ${/** @type {Error} */ (error).message}`), error);
    return {};
  }
}
/** This page's part (OWN_KEY). @returns {Record<string, Kept>} */
const kept = () => keptAt(OWN_KEY);
/** @returns {Record<string, OnDevice>} */
const onDevice = () => keptAt(DEVICE_KEY);
/** `all` written under `key`, none left: the key removed. @param {string} key @param {Record<string, Kept & OnDevice>} all @param {string} id the review it was written for */
function writeAt(key, all, id) {
  const error = put(key, all);
  if (error === undefined) return;
  // Full (a phone's quota) or locked since: this page goes on from its memory, and what waits still goes to the desk
  // from it. The older copy goes: reloaded, it would send again, under a new id, what this page sent since (the bar
  // says so).
  localStorage.removeItem(key);
  unwritten.set(key, JSON.stringify(all));
  const first = notKeptWhy === undefined;
  notKeptWhy = /** @type {Error} */ (error).message;
  if (first) {
    const text = unkeptText(notKeptWhy, id ? [id] : Object.keys(kept()));
    if (current?.id === id) logError(text, error);
    else unsay = report(text, error);
  }
  paintBar();
}
/**
 * `all` written under `key`, none left: the key removed; the storage's error when it refuses, the key then left as
 * it was (a failed setItem changes nothing). @param {string} key @param {Record<string, Kept & OnDevice>} all @returns {unknown}
 */
function put(key, all) {
  const raw = Object.keys(all).length ? JSON.stringify(all) : null;
  try {
    if (raw !== null) deviceStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch (error) {
    return error ?? new Error("the storage refused the write");
  }
  if (key === OWN_KEY) ownPart = raw;
  unwritten.delete(key);
  if (!unwritten.size) {
    notKeptWhy = undefined;
    unsay?.();
    unsay = undefined;
  }
  return undefined;
}
/** What the device keeps under `key`, review `id`'s entry changed as `change` says. @template {Kept & OnDevice} T @param {string} key @param {string} id @param {(k: T) => T} change */
function changedAt(key, id, change) {
  const all = keptAt(key);
  const next = change(/** @type {T} */ (all[id] ?? {}));
  if (Object.values(next).some((v) => v !== undefined)) all[id] = next;
  else delete all[id];
  return all;
}
/** Review `id`'s entry under `key` changed as `change` says. @template {Kept & OnDevice} T @param {string} key @param {string} id @param {(k: T) => T} change */
const keepAt = (key, id, change) => writeAt(key, changedAt(key, id, change), id);
/** In this page's part. @param {string} id @param {(k: Kept) => Kept} change */
const keep = (id, change) => keepAt(OWN_KEY, id, change);
/** In the device's, nothing the developer wrote: let go while the device may be locked, as its copy of the page (`raw`) went at the wipe. @param {string} id @param {(k: OnDevice) => OnDevice} change */
const keepOnDevice = (id, change) => void (keepsDevice() && keepAt(DEVICE_KEY, id, change));
/** The operations kept, read as a page's are (an older desk page's set, remove and clear among them). @param {string} id @param {unknown} ops @returns {Op[]} */
function opsKept(id, ops) {
  if (!Array.isArray(ops)) return [];
  return ops.flatMap((o, i) => {
    const read = readReviewOp(o, `ops[${i}]`);
    if ("op" in read) return [read.op];
    report(TEXT.pageError(`a change of review ${id} kept on this device is unreadable, dropped: ${read.problem}`));
    return [];
  });
}
/** @param {string} id @param {Kept} k @returns {Pending | undefined} */
function pendingOf(id, k) {
  if (!k.ops?.length && k.progress === undefined && k.summary === undefined) return undefined;
  /** @type {Pending} */
  const p = { ops: foldOps([], opsKept(id, k.ops)) };
  if (typeof k.progress === "string") p.progress = k.progress;
  if (typeof k.summary === "string") p.summary = k.summary;
  if (typeof k.round === "number") p.round = k.round;
  return p;
}
/** @param {string} id @param {Kept} k @returns {Batch | undefined} */
function batchOf(id, k) {
  const b = k.sending;
  if (!b) return undefined;
  if (typeof b.id !== "string" || !CHANGE_ID.test(b.id) || typeof b.sender !== "string" || !CHANGE_ID.test(b.sender) || !Number.isSafeInteger(b.round) || b.round < 1) {
    report(TEXT.pageError(`a change of review ${id} on its way to the desk, kept on this device, is unreadable, dropped`));
    return undefined;
  }
  return { ...pendingOf(id, b), ops: opsKept(id, b.ops), id: b.id, sender: b.sender, round: b.round };
}
/** `later` on top of `earlier`, both of one round. @param {Pending | undefined} earlier @param {Pending} later @returns {Pending} */
function combine(earlier, later) {
  /** @type {Pending} */
  const p = { ops: foldOps(earlier?.ops ?? [], later.ops) };
  const progress = later.progress ?? earlier?.progress;
  const summary = later.summary ?? earlier?.summary;
  const round = later.round ?? earlier?.round;
  if (progress !== undefined) p.progress = progress;
  if (summary !== undefined) p.summary = summary;
  if (round !== undefined) p.round = round;
  return p;
}
/** `later` on top of `earlier` (combine) as a shelved change of `round`. @param {number} round @param {Pending | undefined} earlier @param {Pending} later @returns {Shelved} */
function shelvedOf(round, earlier, later) {
  const both = combine(earlier, later);
  /** @type {Shelved} */
  const x = { round, ops: both.ops };
  if (both.progress !== undefined) x.progress = both.progress;
  if (both.summary !== undefined) x.summary = both.summary;
  return x;
}
/** `p` as two changes in a row: its first `n` operations, then the rest with its counter and copied text. @param {Pending} p @param {number} n @returns {[Pending, Pending]} */
function cut(p, n) {
  /** @type {[Pending, Pending]} */
  const both = [{ ops: p.ops.slice(0, n) }, { ops: p.ops.slice(n) }];
  for (const x of both) if (p.round !== undefined) x.round = p.round;
  if (p.progress !== undefined) both[1].progress = p.progress;
  if (p.summary !== undefined) both[1].summary = p.summary;
  return both;
}

// ---------- Saving to the desk ----------

/** @type {Map<string, Pending>} changes of each review waiting to travel */
const pending = new Map();
/** @type {Map<string, Batch>} changes of each review sent, the desk's answer not had yet */
const sending = new Map();
/** Whether anything of a review has not reached the desk yet. @param {string} id */
const waits = (id) => pending.has(id) || sending.has(id);
/** Whether a shelved change goes to the desk from here (handOver): its round known, and not refused since more was added to it. @param {Shelved} x */
const offered = (x) => x.round >= 1 && x.refused === undefined;
/** That the device does not keep, for `why`, what reviews `ids` have not saved to the desk, and what becomes of it. @param {string} why @param {string[]} ids */
function unkeptText(why, ids) {
  const stale = ids.flatMap((id) => kept()[id]?.stale ?? []);
  return TEXT.review.notKeptHere(why, ids.some(waits) || stale.some(offered), !stale.every(offered));
}
/** The same of review `id`, if so: undefined while the device keeps it, or nothing of it waits, its earlier rounds' late answers among it. @param {string} id */
function unkeptOf(id) {
  const why = notKeptWhy ?? (keepsDevice() ? undefined : TEXT.lockedSince);
  return why !== undefined && (waits(id) || kept()[id]?.stale?.length) ? unkeptText(why, [id]) : undefined;
}
/** What is said of review `id`, then what becomes of what it tells of: `ifKept` while the device keeps it, else that it does not. @param {string} id @param {string} text @param {string} [ifKept] */
const withKept = (id, text, ifKept) => [text, unkeptOf(id) ?? ifKept].filter(Boolean).join("; ");
/** What waits for a review and what is on its way, kept on this device as they are in this page. @param {string} id */
function keepQueue(id) {
  keep(id, (k) => queued(id, k));
}
/** `k` with what waits for review `id` and what is on its way as they are in this page. @param {string} id @param {Kept} k @returns {Kept} */
function queued(id, k) {
  const p = pending.get(id);
  return { ...k, ops: p?.ops.length ? p.ops : undefined, progress: p?.progress, summary: p?.summary, round: p?.round, sending: sending.get(id) };
}
// Wiped meanwhile, the device takes back all of this page's part; where it was in each review was of the copies wiped with it.
onKeepsAgain(() => {
  unwritten.delete(DEVICE_KEY);
  for (const key of new Set([OWN_KEY, ...unwritten.keys()])) writeAt(key, keptAt(key), "");
  paintBar();
});
// And until then, the bar says it is not kept.
addEventListener("storage", (e) => e instanceof StorageEvent && e.key === FORGOTTEN_KEY && paintBar());
/** @type {Set<string>} reviews whose changes are on their way */
const flying = new Set();
/** @type {Map<string, number>} */
const timers = new Map();
/** `error`, `note`: what the bar says, `error` as a failure, and `ifKept` after it (withKept). @type {Map<string, "saving" | "saved" | "kept" | { error: string, ifKept?: string | undefined } | { note: string }>} */
const status = new Map();
/** Late answers on their way to the desk, by review and round (`<id> <round>`, handOver). @type {Set<string>} */
const handing = new Set();

// ---------- One live owner a part ----------

/**
 * The lock (Web Locks) a desk page holds while it lives, named by its sender: a part of the device's keeping whose
 * lock is free is a page gone's, and the one page that gets its lock takes it over (adopt) and holds that lock while
 * it lives too, so a change kept there goes from one page only, as it went. What an older desk page kept, under
 * REVIEWS_KEY, goes the same way under REVIEWS_KEY's lock.
 */
const OWNER = "agent-desk:sender:";
/** @param {string} key a part's */
const lockOf = (key) => (key === REVIEWS_KEY ? REVIEWS_KEY : OWNER + key.slice(REVIEWS_KEY.length + 1));
/** "locks": this page holds its own lock and asks for the others' (claim); "alone": a browser without Web Locks. @type {"locks" | "alone" | undefined} */
let owning;
/** Parts whose lock this page holds (claim), as long as it lives: what they keep is this page's to take over. @type {Set<string>} */
const locked = new Set();
/** Parts whose lock this page asked for, no answer yet. @type {Set<string>} */
const claiming = new Set();
/** The keys of every part but this page's: other desk pages' (gone or not), and what an older desk page kept. */
const othersParts = () => Object.keys(localStorage).filter((k) => k === REVIEWS_KEY || (k !== OWN_KEY && k.startsWith(`${REVIEWS_KEY}:`) && CHANGE_ID.test(k.slice(REVIEWS_KEY.length + 1))));
/**
 * Without Web Locks no page can tell a part of a page gone from a live tab's: this page takes over every part there
 * is as it loads, which is what a reload left, and none later.
 */
function alone() {
  owning = "alone";
  for (const key of othersParts()) locked.add(key);
}
/** Asks for a part's lock, had only if no page holds it, and then held while this page lives. @param {string} key */
function claim(key) {
  if (claiming.has(key)) return;
  claiming.add(key);
  navigator.locks
    .request(lockOf(key), { ifAvailable: true }, (lock) => {
      claiming.delete(key);
      if (!lock) return undefined;
      locked.add(key);
      queueMicrotask(sendKept);
      return new Promise(() => {});
    })
    .catch((/** @type {unknown} */ error) => {
      claiming.delete(key);
      report(TEXT.pageError(`could not tell whether the page that kept review changes under ${key} is gone: ${/** @type {Error} */ (error).message}`), error);
    });
}
/** Whether this page has anything of review `id` waiting, on its way, or being handed over as late answers. @param {string} id */
const busy = (id) => waits(id) || flying.has(id) || timers.has(id) || [...handing].some((k) => k.startsWith(`${id} `));
/**
 * Takes over what the part `key` of a page gone keeps, review by review, each once this page has nothing of it
 * waiting or on its way (busy; else at a later sendKept): its change on its way goes first, as it went, under its
 * sender, then what waited after it, and its shelved changes go before this page's (joinStale). Kept here first, then
 * dropped there. What an older desk page kept of where the device was goes to the device's (DEVICE_KEY).
 * @param {string} key
 */
function adopt(key) {
  const theirs = keptAt(key);
  let changed = false;
  for (const [id, entry] of Object.entries(theirs)) {
    const { at, raw, ...k } = entry;
    if (at !== undefined || raw !== undefined) keepOnDevice(id, (d) => ({ ...d, at: d.at ?? at, raw: d.raw ?? raw }));
    const waiting = Object.values(k).some((v) => v !== undefined);
    if (waiting && (busy(id) || !adopted(key, id, k))) {
      if (at !== undefined || raw !== undefined) ((theirs[id] = k), (changed = true));
      continue;
    }
    delete theirs[id];
    changed = true;
  }
  if (changed) writeAt(key, theirs, "");
}
/** Parts this page could not take over for want of room, said once each. @type {Set<string>} */
const untaken = new Set();
/**
 * Review `id`'s entry `k` of part `key` taken into this page and written into its own part, at once: false, nothing
 * taken and this page's part left as it was, when that write fails (the storage full), as kept only in this page's
 * memory it would be lost with it while the part it came from goes; the part keeps it, taken at a later sendKept.
 * @param {string} key @param {string} id @param {Kept} k
 */
function adopted(key, id, k) {
  const p = pendingOf(id, k);
  if (p) pending.set(id, p);
  const b = batchOf(id, k);
  if (b) sending.set(id, b);
  const error = put(
    OWN_KEY,
    changedAt(OWN_KEY, id, (own) => {
      const stale = joinStale(Array.isArray(k.stale) ? k.stale : [], own.stale ?? []);
      return queued(id, { ...own, stale: stale.length ? stale : undefined });
    }),
  );
  if (error === undefined) return true;
  // Not busy: this page had nothing of it waiting or on its way.
  pending.delete(id);
  sending.delete(id);
  if (!untaken.has(key)) (untaken.add(key), logError(TEXT.pageError(`review changes a page gone kept under ${key} stay there until this device's storage has room: ${/** @type {Error} */ (error).message}`), error));
  return false;
}
/**
 * Two lists of shelved changes as one, `earlier`'s before `later`'s: of each round, those sent in that order, then
 * the two not sent yet as one (refused only when both were: else offered again, as shelve does).
 * @param {Shelved[]} earlier @param {Shelved[]} later @returns {Shelved[]}
 */
function joinStale(earlier, later) {
  const all = [...earlier, ...later];
  /** @type {Map<number, Shelved>} */
  const open = new Map();
  for (const x of all) {
    if (x.id !== undefined) continue;
    const was = open.get(x.round);
    if (!was) {
      open.set(x.round, x);
      continue;
    }
    const joined = shelvedOf(x.round, was, x);
    if (was.refused !== undefined && x.refused !== undefined) joined.refused = x.refused;
    open.set(x.round, joined);
  }
  return [...all.filter((x) => x.id !== undefined), ...open.values()];
}
/** The parts of pages gone taken over: those whose lock this page holds, and the others' lock asked for; none while this page could not keep them, for a page that can. */
function takeOver() {
  if (!keepsDevice()) return;
  for (const key of othersParts()) {
    if (locked.has(key)) adopt(key);
    else if (owning === "locks") claim(key);
  }
}
if (navigator.locks)
  navigator.locks
    // Held while the page lives; sendKept after the callback, so a failure of it never lets the lock go.
    .request(OWNER + SENDER, () => ((owning = "locks"), queueMicrotask(sendKept), new Promise(() => {})))
    // Refused before it was had (an opaque origin): as without Web Locks. Once had, it is never let go.
    .catch(alone);
else alone();

/**
 * The round of changes an older desk page kept without one: unambiguous only while the review has one
 * round; else unknown, and they are kept here, never sent. @param {string} id
 */
const roundOfOld = (id) => (R(id)?.rounds.length === 1 ? 1 : undefined);

/** @param {string} id @param {Pending} change */
function queue(id, change) {
  // Of a round the desk knows a newer one replaced, or of none known: the desk would refuse it, or could misplace it.
  if (change.round === undefined || change.round < latestRound(R(id))) {
    const waiting = pending.get(id);
    // What waits of that round was changed before this: it goes to the round's late answers first.
    if (waiting && change.round !== undefined && (waiting.round ?? roundOfOld(id)) === change.round) {
      pending.delete(id);
      keepQueue(id);
      shelve(id, { ...waiting, round: change.round }, "after");
    }
    return (shelve(id, change, "after"), paintBar());
  }
  const waiting = pending.get(id);
  if (waiting) waiting.round ??= roundOfOld(id);
  // Changes of another round still waiting: kept apart, the older one never sent.
  if (waiting && waiting.round !== change.round) {
    if (waiting.round !== undefined && change.round < waiting.round) return (shelve(id, change, "after"), paintBar());
    pending.delete(id);
    shelve(id, waiting, "after");
  }
  pending.set(id, combine(pending.get(id), change));
  keepQueue(id);
  status.set(id, "saving");
  paintBar();
  clearTimeout(timers.get(id));
  timers.set(id, window.setTimeout(() => void flush(id), BATCH_MS));
}

/**
 * A refusal the desk would repeat for these very answers (a closed review 409, a body it cannot read 400): final.
 * Anything else may pass later: the desk out of reach, failing (a busy lock, a full disk, Tailscale Serve's 502 while
 * it restarts), refusing this device (421) or behind the PIN. A body too large (413) is split first (splitOf).
 * @param {unknown} error
 */
const refusedForGood = (error) => error instanceof DeskError && error.status >= 400 && error.status < 500 && error.status !== 421 && !error.locked;
/**
 * A change the desk refused as too large to read (413, so it applied none of it), in two that each carry less, in
 * order, its counter and copied text in the second; undefined when it is one operation alone, which no request
 * can carry. @param {Pending} p @param {unknown} error @returns {[Pending, Pending] | undefined}
 */
function splitOf(p, error) {
  if (!(error instanceof DeskError && error.status === 413)) return undefined;
  return p.ops.length >= 2 || (p.ops.length === 1 && p.summary !== undefined) ? cut(p, Math.max(1, p.ops.length >> 1)) : undefined;
}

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
 * Sends what waits for one review: what is on its way first, as it went (its answer lost, the desk applies it
 * once), then what waits, as a change of its own. Out of reach or failing (refusedForGood), it stays on this
 * device as it is and goes when the desk answers again or at the next try (retryLater); refused, it is dropped
 * and the bar says why (it would be refused again); what waits besides it stays.
 * @param {string} id
 */
async function flush(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (flying.has(id)) return;
  let batch = sending.get(id);
  if (!batch) {
    const waiting = pending.get(id);
    if (!waiting) return;
    pending.delete(id);
    const round = waiting.round ?? roundOfOld(id);
    if (round === undefined) {
      keepQueue(id);
      shelve(id, waiting, "after");
      return paintBar();
    }
    // Past what one change may carry (folded from many writes), the first ones go now and the rest after them.
    const [p, rest] = waiting.ops.length > REVIEW_OPS_MAX ? cut(waiting, REVIEW_OPS_MAX) : [waiting, undefined];
    if (rest) pending.set(id, { ...rest, round });
    batch = { ...p, round, id: newChangeId(), sender: SENDER };
    sending.set(id, batch);
    keepQueue(id);
  }
  flying.add(id);
  /** Kept on this device to go again at its next try: not sent again by this call. */
  let keptBack = false;
  try {
    const { ops, round, progress, summary } = batch;
    const reply = await postJson(`/api/reviews/${id}/state`, { id: batch.id, sender: batch.sender, ops, round, ...(progress !== undefined ? { progress } : {}), ...(summary !== undefined ? { summary } : {}) });
    // A 2xx: the desk saved them, so they are never sent again, even when what follows fails.
    sending.delete(id);
    keepQueue(id);
    answered(id, "state");
    if (typeof (/** @type {{ rev?: unknown }} */ (reply).rev) !== "number") tellFailed(id, TEXT.review.savedOddReply(JSON.stringify(reply)));
    else status.set(id, pending.has(id) ? "saving" : "saved");
  } catch (error) {
    const split = splitOf(batch, error);
    if (error instanceof DeskError && error.status === 409 && /** @type {{ stale?: unknown }} */ (error.body)?.stale === true) {
      answered(id, "state");
      sending.delete(id);
      keepQueue(id);
      // Made before anything shelved of its round since it left: it goes under it, with its id (shelve).
      shelve(id, batch, "before");
    } else if (split) {
      const [first, second] = split;
      sending.set(id, { ...first, round: batch.round, id: newChangeId(), sender: SENDER });
      const later = pending.get(id);
      if (later && later.round !== batch.round) shelve(id, second, "before");
      else pending.set(id, combine(second, later ?? { ops: [] }));
      keepQueue(id);
    } else if (!refusedForGood(error)) {
      keptBack = true;
      keptForLater(id, "state", error);
    } else {
      answered(id, "state");
      sending.delete(id);
      keepQueue(id);
      tellNotSaved(id, /** @type {Error} */ (error).message, error);
    }
  } finally {
    flying.delete(id);
  }
  paintBar();
  // Late answers of its round waited for it, as it may have been refused into them.
  if (!sending.has(id) && due(id, "late") && kept()[id]?.stale?.length) void handOver(id);
  if (waits(id) && !keptBack) await flush(id);
  else await refresh(); // the review's progress, as the desk now reads it, before anything relies on it (Send's line)
}
/** A review's save failed: its window's bar says why while it is open; closed, the status line does. @param {string} id @param {string} why @param {unknown} error @param {string} [ifKept] */
const tellNotSaved = (id, why, error, ifKept) => tellFailed(id, TEXT.review.notSaved(why), error, ifKept);
/** What went wrong saving a review, said in its window's bar while it is open, else on the status line. @param {string} id @param {string} text @param {unknown} [error] @param {string} [ifKept] (withKept) */
function tellFailed(id, text, error = new Error(text), ifKept) {
  status.set(id, { error: text, ifKept });
  (current?.id === id ? logError : report)(withKept(id, text, ifKept), error);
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
  tellNotSaved(id, /** @type {Error} */ (error).message, error, TEXT.review.keptTrying);
}
/**
 * Changes made in a round a newer one replaced (or of a round not known), which the desk refuses or could record
 * as the newer round's: kept on this device in the round's entry not sent yet, never sent as the newer round's;
 * `where` they go in it: `after` what it holds, or `before` it (made before it). A change refused as stale on its
 * way (a Batch) keeps its id and sender, as an entry of its own after the round's others sent, ahead of the one
 * not sent yet: the desk keeps it once however often it goes. Those of a known round are handed to the desk as its
 * late answers (handOver), the others kept here and the developer told once; a counter's text alone is let go.
 * @param {string} id @param {Pending | Batch} p @param {"before" | "after"} where
 */
function shelve(id, p, where) {
  // A counter alone is no answer: the newer round's page counts its own.
  if (!p.ops.length && p.summary === undefined) {
    if (status.get(id) === "saving" && !waits(id)) status.delete(id);
    return;
  }
  const round = p.round ?? 0;
  let known = false;
  keep(id, (k) => {
    const all = k.stale ?? [];
    const open = all.find((x) => x.round === round && x.id === undefined);
    known = open !== undefined;
    if ("id" in p) {
      /** @type {Shelved} */
      const sent = { round, ops: p.ops, id: p.id, sender: p.sender };
      if (p.progress !== undefined) sent.progress = p.progress;
      if (p.summary !== undefined) sent.summary = p.summary;
      return { ...k, stale: [...all, sent] };
    }
    const [earlier, later] = where === "before" ? [p, open] : [open, p];
    // Without `refused`: more changes of the round are offered to the desk again, with what it refused before.
    const entry = shelvedOf(round, earlier, later ?? { ops: [] });
    return { ...k, stale: [...all.filter((x) => x !== open), entry] };
  });
  if (current?.id === id) showSync();
  if (round >= 1) {
    status.set(id, "saving");
    return void handOver(id);
  }
  status.set(id, { error: TEXT.review.notSaved(TEXT.review.staleRound(round)), ifKept: TEXT.review.keptHere });
  if (!known && current?.id !== id) inform(withKept(id, TEXT.review.staleRound(round), TEXT.review.keptHere));
}
/**
 * Hands the desk what this device keeps of rounds a newer one replaced, each as its round's late answers, one
 * entry at a time, oldest round first, and none of a round whose change to the state is still on its way (it may
 * be refused into them, before them). An entry sent keeps its id until the desk answers, so sent again it is kept
 * once; what is shelved meanwhile is an entry of its own, sent after it. Kept, it is dropped here; refused, kept
 * here with why, and offered again only with more changes of that round; anything else (refusedForGood), kept as
 * it was and tried again at the next sendKept (retryLater). @param {string} id
 */
async function handOver(id) {
  // Each entry once a call: one this device could not settle (its storage locked out, another tab) is not sent again.
  const tried = new Set();
  for (;;) {
    const all = kept()[id]?.stale ?? [];
    const onItsWay = sending.get(id)?.round;
    // A round's entries go one at a time, in the order kept: the first with an id, else the one not sent yet.
    const x = all.find((y) => offered(y) && y.round !== onItsWay && !handing.has(`${id} ${y.round}`) && y === (all.find((z) => z.round === y.round && z.id !== undefined) ?? y) && !tried.has(`${y.round} ${y.id ?? ""}`));
    if (!x) return;
    tried.add(`${x.round} ${x.id ?? ""}`);
    /** @type {Shelved & { id: string, sender: string }} */
    let entry;
    if (x.id === undefined) {
      // Past what one change may carry, the first ones go now and the rest stay, not sent yet, after them.
      const [p, rest] = x.ops.length > REVIEW_OPS_MAX ? cut(x, REVIEW_OPS_MAX) : [x, undefined];
      entry = { ...p, round: x.round, id: newChangeId(), sender: SENDER };
      tried.add(`${entry.round} ${entry.id}`);
      const now = entry;
      keep(id, (k) => ({ ...k, stale: (k.stale ?? []).flatMap((y) => (y.round === x.round && y.id === undefined ? (rest ? [now, { ...rest, round: x.round }] : [now]) : [y])) }));
    } else entry = { ...x, id: x.id, sender: x.sender ?? SENDER }; // none: kept before changes said theirs
    /** The entry sent, changed as `change` says (undefined: dropped); those shelved meanwhile left as they are. @param {(y: Shelved) => Shelved[]} change */
    const settle = (change) => keep(id, (k) => ({ ...k, stale: (k.stale ?? []).flatMap((y) => (y.round === entry.round && y.id === entry.id ? change(y) : [y])) }));
    const key = `${id} ${entry.round}`;
    handing.add(key);
    try {
      const reply = await postJson(`/api/reviews/${id}/late`, { id: entry.id, sender: entry.sender, round: entry.round, ops: entry.ops, ...(entry.summary !== undefined ? { summary: entry.summary } : {}) });
      // An answer of 2xx: the desk kept them, so they go from here even when its reply is malformed.
      settle(() => []);
      answered(id, "late");
      if (typeof (/** @type {{ rev?: unknown }} */ (reply).rev) === "number") {
        status.set(id, { note: TEXT.review.lateKept(entry.round) });
        if (current?.id !== id) inform(TEXT.review.lateKept(entry.round));
      } else tellFailed(id, TEXT.review.lateOddReply(entry.round, JSON.stringify(reply)));
    } catch (error) {
      const split = splitOf(entry, error);
      if (split) {
        // Not one of them kept: both go in its place, each as an entry of its own, ahead of the round's later ones.
        settle(() => split.map((half) => ({ ...half, round: entry.round, id: newChangeId(), sender: SENDER })));
        continue;
      }
      if (!refusedForGood(error)) {
        keptForLater(id, "late", error);
        return void paintBar();
      }
      const why = TEXT.review.lateRefused(entry.round, /** @type {Error} */ (error).message);
      // Kept here with why; the round's next entry (one never sent: entries go in order) takes it under its own
      // changes, keeping its id, and the whole is offered again.
      keep(id, (k) => {
        const all = k.stale ?? [];
        const sent = all.find((y) => y.round === entry.round && y.id === entry.id);
        if (!sent) return k;
        const later = all.find((y) => y !== sent && y.round === entry.round && y.id !== undefined) ?? all.find((y) => y.round === entry.round && y.id === undefined);
        const { id: _sent, sender: _by, ...rest } = sent;
        if (!later) return { ...k, stale: all.map((y) => (y === sent ? { ...rest, refused: why } : y)) };
        const { refused: _before, ...next } = later;
        const joined = { ...next, ...shelvedOf(entry.round, rest, next) };
        return { ...k, stale: all.flatMap((y) => (y === sent ? [] : y === later ? [joined] : [y])) };
      });
      answered(id, "late");
      tellNotSaved(id, why, error, TEXT.review.keptHere);
    } finally {
      handing.delete(key);
    }
    paintBar();
  }
}
/** Everything one review has waiting, sent now, and the desk's state fetched after. @param {string} id */
async function flushNow(id) {
  while (flying.has(id)) await new Promise((r) => setTimeout(r, 50));
  if (waits(id)) await flush(id);
}
/**
 * Everything one review has waiting, saved before an action that takes the desk's state as the developer's (Send,
 * Close): refused while any of it is still kept on this device, which the desk would otherwise go on without.
 * @param {string} id
 */
async function savedFirst(id) {
  await flushNow(id);
  if (waits(id)) throw new Error(TEXT.review.unsaved(unkeptOf(id)));
}
/**
 * Changes kept offline go once the desk answers again (those the desk failed, at their next try), and those of rounds
 * a newer one replaced as their late answers; what pages gone kept is taken over first (takeOver).
 */
export function sendKept() {
  takeOver();
  if (ui.offline || !ui.loaded) return void (wasAway = true);
  if (wasAway) for (const r of retries.values()) if (r.away) (clearTimeout(r.timer), (r.timer = 0));
  wasAway = false;
  for (const id of new Set([...sending.keys(), ...pending.keys()])) {
    if (flying.has(id) || timers.has(id) || !due(id, "state")) continue;
    if (R(id)) void flush(id);
    else (pending.delete(id), sending.delete(id), keep(id, (k) => ({ stale: k.stale }))); // the review is gone from the desk: its changes have nowhere to go, those kept apart stay
  }
  for (const [id, k] of Object.entries(kept())) if (due(id, "late") && k.stale?.some((x) => offered(x) && !handing.has(`${id} ${x.round}`))) void handOver(id);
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
  const at = Number(onDevice()[id]?.at);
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
  if (!navigator.serviceWorker?.controller || onDevice()[r.id]?.raw === latestRound(r)) return;
  const get = (/** @type {string} */ url) => fetch(url).then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`${url}: ${res.status}`))));
  run(Promise.all([get(`/review/${encodeURIComponent(r.id)}/raw`), get("/review-shim.js")]).then(() => keepOnDevice(r.id, (k) => ({ ...k, raw: latestRound(r) }))));
}

/** Leaves the page: what it changed is sent, the frame emptied. */
function closeFrame() {
  if (!current) return;
  const { id, frame } = current;
  current = null;
  untellHidden();
  frame.remove();
  if (waits(id)) void flush(id);
}

/** The bar and the frame, drawn again: the frame is kept unless replaced (Update). */
function drawView() {
  const d = dialog("review");
  if (!current) return;
  const r = R(current.id);
  if (!r) return;
  const t = TEXT.review;
  const s = S(r.sessionId);
  const unkept = unkeptOf(r.id);
  const st = status.get(r.id);
  const refused = typeof st === "object" && "error" in st ? st : undefined;
  const failed = refused !== undefined || unkept !== undefined;
  const saved = typeof st === "object" ? withKept(r.id, "error" in st ? st.error : st.note, refused?.ifKept) : (unkept ?? (st === "saving" ? t.saving : st === "kept" ? t.offlineSaved : t.saved));
  const everywhere = !failed && (st === undefined || st === "saved") ? (ON_THIS_MACHINE ? h("span", { class: "lbl-long" }, t.savedEverywhere) : null) : null;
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
          h("span", { class: `rv-saved${failed ? " failed" : st === "saving" ? " saving" : st === undefined || st === "saved" ? " ok" : ""}`, title: saved, role: "status" }, failed ? icon("x") : icon("check"), h("span", {}, saved, everywhere)),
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

/** The marks whatever their order: the desk keeps them in the order they reached it, the page in its own. @param {string} raw */
const marksAsSet = (raw) => {
  const by = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify(readGroups(raw).map((g) => ({ ...g, options: g.options.toSorted((a, b) => by(a.label, b.label)) })).toSorted((a, b) => by(a.name, b.name)));
};
/** A JSON object's properties whatever their order or its spacing, as the desk writes them; undefined for any other value. @param {string} raw */
const propsAsSet = (raw) => {
  try {
    const v = /** @type {unknown} */ (JSON.parse(raw));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? JSON.stringify(Object.entries(v).map(([k, x]) => [k, JSON.stringify(x)]).toSorted((a, b) => ((a[0] ?? "") < (b[0] ?? "") ? -1 : 1))) : undefined;
  } catch {
    return undefined; // not JSON: compared as text
  }
};
/** Whether the desk holds what this frame shows: the marks and an object's properties compared whatever their order, which the desk may keep otherwise. @param {Record<string, string>} saved @param {Map<string, string>} mine */
const sameData = (saved, mine) =>
  Object.keys(saved).length === mine.size &&
  Object.entries(saved).every(([k, v]) => {
    const m = mine.get(k);
    if (m === v) return true;
    if (m === undefined) return false;
    if (k === OPTIONS_KEY) return marksAsSet(m) === marksAsSet(v);
    const p = propsAsSet(m);
    return p !== undefined && p === propsAsSet(v);
  });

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
  if (r.updatedAt !== current.seen && !flying.has(r.id) && !waits(r.id) && !current.sync) {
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
  if (current.progress && r.progress && !waits(r.id) && !flying.has(r.id)) current.progress = r.progress;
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

/**
 * The operations a write of `key` by the page makes (`value`; null, removed): those the shim says, each a field of
 * that key (review-shim.js), or, from a shim that says none (older) or more than one change may carry, the key
 * whole; or why they do not read. @param {string} key @param {string | null} value @param {unknown} said @returns {Op[] | string}
 */
function changesOf(key, value, said) {
  if (said === undefined || (Array.isArray(said) && said.length > REVIEW_OPS_MAX)) return [value === null ? { op: "remove", key } : { op: "set", key, value }];
  if (!Array.isArray(said)) return `changes of "${key.slice(0, 40)}" that are not a list`;
  /** @type {Op[]} */
  const ops = [];
  for (const [i, o] of said.entries()) {
    const read = readReviewOp(o, `ops[${i}]`);
    if ("problem" in read) return read.problem;
    if (opKey(read.op) !== key) return `a change of another key than "${key.slice(0, 40)}"`;
    ops.push(read.op);
  }
  return ops;
}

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
  const raw = said === undefined ? Number(onDevice()[id]?.raw) : NaN;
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
    case "remove": {
      const { key, value } = m;
      if (typeof key !== "string" || !text(key, REVIEW_KEY_MAX)) return bad("a key too long or not text");
      if (m.type === "set" && (typeof value !== "string" || !text(value, REVIEW_STATE_MAX))) return bad(`a value for "${key.slice(0, 40)}" too large or not text`);
      const ops = changesOf(key, m.type === "set" && typeof value === "string" ? value : null, m.ops);
      if (typeof ops === "string") return bad(ops);
      if (typeof value === "string") current.data.set(key, value);
      else current.data.delete(key);
      current.edits++;
      return ops.length ? queue(id, { ops, round }) : paintBar();
    }
    case "clear":
      current.data.clear();
      current.edits++;
      return queue(id, { ops: [{ op: "clear" }], round });
    case "progress": {
      if (!text(m.text, REVIEW_PROGRESS_MAX)) return bad("a progress text too long");
      const p = parseProgress(/** @type {string} */ (m.text));
      const known = R(id)?.progress;
      if (p) current.progress = p;
      // The counter as the page loads says what the desk already knows: nothing to save.
      if (p && known && p.done === known.done && p.total === known.total && !pending.get(id)?.progress) return paintBar();
      return queue(id, { ops: [], progress: /** @type {string} */ (m.text), round });
    }
    case "scroll": {
      const at = Number(m.at);
      if (!(at >= 0 && at <= 1)) return bad("a scroll position out of 0..1");
      return keepOnDevice(id, (k) => ({ ...k, at: at || undefined }));
    }
    case "copy": {
      if (!text(m.text, REVIEW_SUMMARY_MAX)) return bad("answers too long to keep");
      const answers = /** @type {string} */ (m.text);
      if (answers) {
        current.summary = answers;
        queue(id, { ops: [], summary: answers, round });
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
