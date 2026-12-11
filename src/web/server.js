// @ts-check
// Talking to the desk server: the state fetched, writes with the secret, and the drafts kept on this device.
import { DEVICE_KEYS, DRAFTS_KEY, h, icon, patch, topDialog, windowHead } from "./dom.js";
import { LOCKED_HEADER, SAVED_AT_HEADER, SECRET_HEADER, UNLOCK_ENDS_HEADER } from "./headers.js";
import { TEXT } from "./text.js";
import { stamp } from "./format.js";
import { SEND_ID } from "./input-rules.js";
import { logRequestError, passOver } from "./errors.js";
import { placeOf, report, saidLine, saidNow, sayAt } from "./pieces.js";
import { boardWrites, data, ID, ON_THIS_MACHINE, page, S, secret, setData, ui } from "./state.js";

/** @typedef {import("../core/protocol.ts").DeskState} DeskState */
/** @typedef {import("../core/protocol.ts").DeskHistory} DeskHistory */
/** @typedef {import("../core/protocol.ts").LiveState} LiveState */
/** @typedef {import("./state.js").Outgoing} Outgoing */

/** Longer than the service worker's wait (sw.js), so its saved copy arrives first when there is one. */
const NO_ANSWER_MS = 8000;
/** Once the desk answers: the state over a slow link to a phone. */
const BODY_MS = 60_000;

/** Set once a device behind the PIN learns its unlock ended (endUnlock): nothing is kept on the device after. */
export let unlockEnded = false;
/** What is being written stays on this device: a phone may close the app, and the desk may reload it. */
export function saveDrafts() {
  if (unlockEnded) return; // the reload to the PIN page must not write them back
  const drafts = [...ui.drafts].filter(([, text]) => text);
  const images = [...ui.draftImages].filter(([, ids]) => ids.length);
  // What could not be sent is kept too, until it is sent again or taken back into its box.
  const unsent = [...ui.outbox.values()].filter((o) => o.state === "failed").map(({ id, key, sid, text, images, error }) => ({ id, key, sid, text, images, error }));
  if (drafts.length || images.length || unsent.length) localStorage.setItem(DRAFTS_KEY, JSON.stringify({ drafts, images, unsent }));
  else localStorage.removeItem(DRAFTS_KEY);
}
/** A message kept as not sent, as saveDrafts wrote it. @param {unknown} v @returns {v is Omit<Outgoing, "state">} */
function isUnsent(v) {
  if (typeof v !== "object" || v === null) return false;
  const o = /** @type {Record<string, unknown>} */ (v);
  const strings = ["id", "key", "sid", "text", "error"].every((k) => typeof o[k] === "string");
  return strings && Array.isArray(o.images) && o.images.every((i) => typeof i === "string") && ID.test(String(o.sid)) && routeOf(String(o.key)) !== null;
}
const savedDrafts = localStorage.getItem(DRAFTS_KEY);
if (savedDrafts !== null) {
  try {
    const kept = /** @type {{ drafts: [string, string][], images: [string, string[]][], unsent?: unknown[] }} */ (JSON.parse(savedDrafts));
    const unsent = kept.unsent ?? [];
    const bad = unsent.find((o) => !isUnsent(o));
    if (bad !== undefined) throw new Error(`a message not sent is unreadable: ${JSON.stringify(bad)}`);
    ui.drafts = new Map(kept.drafts);
    ui.draftImages = new Map(kept.images);
    // One kept before sends carried a random id has a counter's, which the desk refuses (and another device may share).
    for (const o of unsent.filter(isUnsent)) {
      const id = SEND_ID.test(o.id) ? o.id : crypto.randomUUID();
      ui.outbox.set(id, { ...o, id, state: "failed" });
    }
  } catch (error) {
    localStorage.removeItem(DRAFTS_KEY);
    report(TEXT.pageError(`saved drafts unreadable, dropped: ${/** @type {Error} */ (error).message}`), error);
  }
}
/** Drafts for a question already closed or a session already gone have nowhere to go. */
function dropStaleDrafts() {
  for (const key of [...ui.drafts.keys(), ...ui.draftImages.keys()]) {
    const alive = data.questions.some((q) => q.status === "open" && key === `answer-${q.id}`) || data.sessions.some((s) => key === `message-${s.id}`);
    if (alive) continue;
    ui.drafts.delete(key);
    ui.draftImages.delete(key);
  }
  for (const [id, o] of ui.outbox) if (!S(o.sid)) ui.outbox.delete(id);
  saveDrafts();
}

/** The unlock ended: the reload brings the PIN page, and the same view after it. @param {Response} res */
const needsPin = (res) => res.status === 401 && res.headers.has(LOCKED_HEADER);

/** Nothing written on a device behind the PIN outlives its unlock: drafts, unsent messages and review changes go with the saved desk. */
function endUnlock() {
  unlockEnded = true;
  for (const key of DEVICE_KEYS) localStorage.removeItem(key);
  location.reload();
}

let unlockEnds = 0;
let unlockTimer = 0;
/**
 * On a device that entered the PIN, the page reloads when the unlock ends: online that brings the PIN
 * page, offline nothing, since the device deletes its saved desk then (sw.js). @param {Response} res
 */
function reloadAtUnlockEnd(res) {
  const ends = Number(res.headers.get(UNLOCK_ENDS_HEADER));
  // Already past by this device's clock (ahead of the computer's): left to the desk's locked answer, as a reload now would repeat.
  if (!(ends > Date.now()) || ends === unlockEnds) return;
  unlockEnds = ends;
  clearTimeout(unlockTimer);
  unlockTimer = setTimeout(endUnlock, ends - Date.now() + 1);
}

/** The desk could not be reached: what was sent may be sent again once it answers. */
export class OfflineError extends Error {}

/** A request to the desk; no connection is said as such, not as fetch's own "Load failed". @param {string} route @param {RequestInit} [init] */
async function write(route, init) {
  const res = await fetch(route, init).catch(() => {
    // Given up by the page itself (a bound, or the developer): its own reason, not the desk being away.
    if (init?.signal?.aborted) throw init.signal.reason;
    throw new OfflineError(offlineReason());
  });
  if (needsPin(res)) endUnlock();
  return res;
}

/** Why the desk does not answer, as far as this device can tell. */
function offlineReason() {
  if (ui.refused) return TEXT.offline.refused;
  return ON_THIS_MACHINE ? TEXT.offline.desk : navigator.onLine ? TEXT.offline.computer : TEXT.offline.device;
}
/** What is shown while the desk does not answer: how old the desk shown is, then why. */
function offlineHead() {
  const when = ui.updatedAt ? TEXT.offline.updated(stamp(ui.updatedAt)) : null;
  return [ui.refused ? null : TEXT.offline.title, when].filter(Boolean).join(" · ");
}
const offlineText = () => [offlineHead(), offlineReason()].filter(Boolean).join(" · ");

/** Reconnect: trying now, or when it last found the desk still away (said for STILL_MS). */
let reconnecting = { trying: false, failedAt: 0 };
/** Its icon turns at least this long, so a desk that answers at once still shows it tried. */
const TRYING_MS = 600;
const STILL_MS = 4000;
/** Asks the desk for its state now, as the poll would at its next tick: back, the line leaves and the page catches up. */
/** @param {Event} e */
function reconnect(e) {
  if (reconnecting.trying) return;
  reconnecting = { trying: true, failedAt: 0 };
  // The line leaves with the button once the desk answers: the focus it held goes to the place it was in.
  const button = e.currentTarget instanceof Element && e.currentTarget.contains(document.activeElement) ? e.currentTarget : null;
  const place = button ? placeOf(button) : null;
  page.render();
  const shown = new Promise((r) => setTimeout(r, TRYING_MS));
  run(
    Promise.all([refresh(), shown]).then(() => {
      reconnecting = { trying: false, failedAt: ui.offline ? Date.now() : 0 };
      if (ui.offline) setTimeout(() => page.render(), STILL_MS + 20);
      else if (place && button && (button.contains(document.activeElement) || !document.activeElement || document.activeElement === document.body)) place.focus({ preventScroll: true });
    }),
    () => (reconnecting.trying = false),
  );
}
/** The calm line that says the desk does not answer and since when, with Reconnect. @param {string} cls */
function offlineNotice(cls) {
  const t = TEXT.offline;
  const still = !reconnecting.trying && Date.now() - reconnecting.failedAt < STILL_MS;
  return h(
    "div",
    { class: `offline status-line ${cls}`, role: "status", "data-key": "offline" },
    h("span", { class: "status-text" }, h("b", {}, offlineHead()), " ", h("span", { class: "why" }, offlineReason())),
    h(
      "button",
      { class: "linkish reconnect", type: "button", title: t.reconnectTitle, "aria-busy": reconnecting.trying ? "true" : null, onclick: reconnect },
      icon("refresh"),
      reconnecting.trying ? t.trying : t.reconnect,
    ),
    still ? h("span", { class: "reconnect-still" }, t.still) : null,
  );
}
/**
 * The one status line, in the status bar under the header or a window that covers it: the desk out of reach with Reconnect, and
 * the last failure or notice no element of the page stands for. A window that draws it marks the element
 * it is drawn in `data-status-line`. @param {string} cls
 */
export const statusLine = (cls) => [ui.offline ? offlineNotice(cls) : null, saidLine(cls)];

/**
 * The status line at the top of the window on top when that window does not draw it (a result, a picture,
 * a sheet, a project's checkouts): a modal window covers the status bar and keeps it out of reach. Drawn with the
 * page, and when a window opens, closes or is rebuilt (onWindowChange).
 */
export function renderStatusOver() {
  const top = topDialog();
  const over = top && !top.querySelector("[data-status-line]") ? top : null;
  for (const old of document.querySelectorAll(".status-over")) if (old.parentElement !== over) old.remove();
  if (!over) return;
  const line = statusLine("over-status");
  let slot = over.querySelector(":scope > .status-over");
  if (!line.flat().some(Boolean)) return void slot?.remove();
  if (!slot) {
    // A visitor: the window's own redraws leave it in place.
    slot = h("div", { class: "status-over", "data-visitor": "" });
    const head = windowHead(over);
    if (head) head.after(slot);
    else over.prepend(slot);
  }
  patch(slot, line);
}
/** What the status line shows, for what decides whether a window is drawn again. */
export const statusShows = () => JSON.stringify([ui.offline && offlineText(), reconnecting, Date.now() - reconnecting.failedAt < STILL_MS, saidNow()]);

/** The desk refused a request: its reason, its status, the rest of what it answered and whether the unlock ended (needsPin). */
export class DeskError extends Error {
  /** @param {string} message @param {number} status @param {object} body @param {boolean} [locked] */
  constructor(message, status, body, locked = false) {
    super(message);
    this.status = status;
    this.body = body;
    this.locked = locked;
  }
}
/** The desk's answer as JSON; an error answer throws with the desk's reason. @param {Response} res @returns {Promise<unknown>} */
async function replyOf(res) {
  const body = /** @type {unknown} */ (await res.json().catch(() => ({})));
  if (res.ok) return body;
  const answer = typeof body === "object" && body !== null ? body : {};
  const error = "error" in answer && typeof answer.error === "string" ? answer.error : null;
  throw new DeskError(error ?? `${res.status} ${res.statusText}`, res.status, answer, needsPin(res));
}
/**
 * Whether a request's failure goes to the desk's error log: not a 409, the desk's state having moved on
 * (another device's save, a session no longer taking messages), which the page settles and shows itself,
 * nor one the post of the log would meet too: the desk out of reach, refusing this device (421) or locked
 * behind the PIN. @param {unknown} error
 */
const worthLogging = (error) => !(error instanceof OfflineError) && !(error instanceof DeskError && (error.status === 409 || error.status === 421 || error.locked));
/**
 * A request to the desk and what it answers; a refusal or failure of the desk is kept in its error log when
 * it is worth it, and not when its status is one the caller `shows` in place.
 * @param {string} route @param {RequestInit} [init] @param {number[]} [shows]
 */
async function ask(route, init, shows = []) {
  try {
    return await replyOf(await write(route, init));
  } catch (error) {
    if (!worthLogging(error) || (error instanceof DeskError && shows.includes(error.status))) passOver(error);
    else if (error instanceof DeskError) logRequestError(`${init?.method ?? "GET"} ${route}: the desk answered ${error.status}: ${error.message}`, error);
    throw error;
  }
}
/** A write to the desk, returning what it answers. @param {string} route @param {unknown} [body] @param {"POST" | "PUT"} [method] @param {AbortSignal} [signal] */
export async function postJson(route, body = {}, method = "POST", signal = undefined) {
  return ask(route, jsonInit(body, method, signal));
}
/**
 * A write to the desk whose refusals of the statuses it `shows` the page settles in place (a busy board's
 * Try again), so they are not logged, as a 409 is not. @param {string} route @param {unknown} body @param {number[]} shows
 */
export async function postShown(route, body, shows) {
  return ask(route, jsonInit(body), shows);
}
/** @param {unknown} body @param {"POST" | "PUT"} [method] @param {AbortSignal} [signal] @returns {RequestInit} */
const jsonInit = (body, method = "POST", signal = undefined) => ({ method, headers: { "Content-Type": "application/json", [SECRET_HEADER]: secret }, body: JSON.stringify(body), signal });
/** A form posted to the desk (a recording and its prompt), returning what it answers. @param {string} route @param {FormData} form @param {AbortSignal} signal */
export async function postForm(route, form, signal) {
  return ask(route, { method: "POST", headers: { [SECRET_HEADER]: secret }, body: form, signal });
}
/** A read from the desk. @param {string} route */
export const getJson = async (route) => ask(route);
/** A write to the desk, then its state fetched again. @param {string} route @param {unknown} [body] */
export async function post(route, body = {}) {
  await postJson(route, body);
  await refresh();
}

let etag = "";
/** The history shown (/api/history), and its version, which the state names. @type {DeskHistory} */
let history = { agents: [], questions: [], version: "" };
/** @type {string | null} */
let loadedBuild = null;
export let requestsWaiting = 0;
/** When the state was last asked for, by the poll or a change. */
export let askedAt = 0;
/** The desk says its state is now `version` (its ETag): fetched unless it is what is shown. @param {string} version */
export function changed(version) {
  if (version !== etag) refresh();
}

/** @type {Promise<void> | null} */
let fetching = null;
/** @type {{ promise: Promise<void>, start: (fetch: Promise<void>) => void } | null} */
let queued = null;
/**
 * Fetches the desk's state, one fetch at a time: over a slow link, a fetch begun at each change would
 * share it with those still on their way, and none would arrive. What is asked meanwhile is fetched
 * once, after it, so a caller always gets a state asked for after it called.
 * @returns {Promise<void>}
 */
export function refresh() {
  if (fetching) {
    if (!queued) {
      /** @type {(fetch: Promise<void>) => void} */
      let start = () => {};
      const promise = /** @type {Promise<void>} */ (new Promise((resolve) => (start = resolve)));
      queued = { promise, start };
    }
    return queued.promise;
  }
  // The next fetch starts from the end of this one, never from a handler on its promise: that handler
  // would take its failure, which is its own callers' to report (unhandled, the page's handler logs it).
  fetching = load().finally(() => {
    fetching = null;
    const next = queued;
    queued = null;
    next?.start(refresh());
  });
  return fetching;
}

/**
 * A read of the state or its history. The answer must begin within NO_ANSWER_MS (a computer asleep
 * leaves the request hanging) and then arrive within BODY_MS: a slow link carries it, slowly.
 * @param {string} route @param {string} version the one shown, answered by a 304 while it is current
 */
async function read(route, version) {
  const stop = new AbortController();
  const noAnswer = AbortSignal.timeout(NO_ANSWER_MS);
  const giveUp = () => stop.abort(noAnswer.reason);
  noAnswer.addEventListener("abort", giveUp);
  const res = await fetch(route, { headers: version ? { "If-None-Match": version } : {}, signal: stop.signal }).finally(() => noAnswer.removeEventListener("abort", giveUp));
  const slow = AbortSignal.timeout(BODY_MS);
  slow.addEventListener("abort", () => stop.abort(slow.reason));
  return { res, body: res.ok ? /** @type {unknown} */ (await res.json()) : null };
}

/** The state with its history in it, as the page reads the desk: a record in both is the history's, fetched after. @param {LiveState} live @param {DeskHistory} past @returns {DeskState} */
function withHistory({ history: _version, ...live }, past) {
  const closed = new Set(past.questions.map((q) => q.id));
  const over = new Set(past.agents.map((a) => `${a.sessionId}/${a.name}`));
  return {
    ...live,
    questions: [...live.questions.filter((q) => !closed.has(q.id)), ...past.questions].sort((a, b) => a.askedAt.localeCompare(b.askedAt)),
    agents: [...live.agents.filter((a) => !over.has(`${a.sessionId}/${a.name}`)), ...past.agents].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
  };
}

/** The failure the last fetch of the state met, logged once while it lasts. */
let loadFailure = "";
async function load() {
  /** @type {string | null} */
  let savedAt = null;
  /** @type {DeskState | null} */
  let next = null;
  /** @type {string | null} */
  let tag = null;
  const writes = boardWrites;
  requestsWaiting++;
  askedAt = Date.now();
  try {
    const { res, body } = await read("/api/state", etag);
    if (needsPin(res)) return endUnlock();
    reloadAtUnlockEnd(res);
    ui.refused = res.status === 421;
    savedAt = res.headers.get(SAVED_AT_HEADER);
    if (res.status !== 304) {
      if (!res.ok) throw new DeskError(`GET /api/state: the desk answered ${res.status}`, res.status, {});
      const live = /** @type {LiveState} */ (body);
      if (live.history !== history.version) {
        const past = await read("/api/history", history.version);
        if (needsPin(past.res)) return endUnlock();
        if (!past.res.ok && past.res.status !== 304) throw new DeskError(`GET /api/history: the desk answered ${past.res.status}`, past.res.status, {});
        if (past.res.ok) history = /** @type {DeskHistory} */ (past.body);
      }
      next = withHistory(live, history);
      if (!savedAt) tag = res.headers.get("ETag") ?? "";
    }
  } catch (error) {
    // A desk that answers with a failure worth logging is logged once until it changes.
    const failure = error instanceof DeskError && worthLogging(error) ? error.message : "";
    if (failure !== "" && failure !== loadFailure) logRequestError(failure, error);
    loadFailure = failure;
    setOffline(true); // shown in the status bar; the poll goes on, and tells when it is back
    return;
  } finally {
    requestsWaiting--;
  }
  // Read before a board a write answered was drawn, it is older than it: the fetch the write queued brings the newer one.
  if (writes !== boardWrites) return;
  if (tag !== null) etag = tag;
  loadFailure = "";
  ui.savedAt = savedAt;
  ui.updatedAt = savedAt ?? new Date().toISOString();
  if (savedAt) {
    // The computer does not answer and the device shows the desk it saved (sw.js): read only.
    if (next) {
      setData({ ...next, listening: [], checking: [], awaited: [] });
      ui.loaded = true;
    }
    return setOffline(true, true);
  }
  page.renewPush();
  if (next) {
    if (loadedBuild === null) {
      loadedBuild = next.build;
      setData(next);
      dropStaleDrafts();
    } else if (next.build !== loadedBuild) return location.reload(); // the desk restarted, maybe with new code
    setData(next);
    ui.loaded = true;
    page.noticeArrivals();
  }
  setOffline(false, next !== null);
}

/** @param {boolean} offline @param {boolean} [changed] */
function setOffline(offline, changed = false) {
  if (offline === ui.offline && !changed) return;
  ui.offline = offline;
  page.render();
}

/** Keeps an image in the store for the reply being written; returns its id. @param {Blob} file */
export async function uploadImage(file) {
  const body = /** @type {{ id?: unknown }} */ (await ask("/api/images", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", [SECRET_HEADER]: secret }, body: file }));
  if (typeof body.id !== "string") throw new Error(`the desk kept the image but gave no id for it (${JSON.stringify(body)})`);
  return body.id;
}

/** Where the desk serves an image kept in the store. @param {string} id */
export const imageUrl = (id) => `/images/${encodeURIComponent(id)}`;

/** The desk answers it does not have the image (404): deleted, not out of reach, which throws. @param {string} id */
export const imageDeleted = async (id) => (await write(imageUrl(id))).status === 404;

/** The route a draft's key sends to (an answer to its question, a message to its session), or null for no such key. @param {string} key */
export function routeOf(key) {
  const [, kind, id] = /^(answer|message)-(.+)$/.exec(key) ?? [];
  if (!id || !ID.test(id)) return null;
  return kind === "answer" ? `/api/questions/${id}/answer` : `/api/sessions/${id}/message`;
}

/**
 * Runs a page action; a failure is said under `at`, the element it was started from, while the developer
 * can see it, else on the status line (sayAt); never swallowed. @param {Promise<unknown>} p @param {() => void} [always] @param {Element | null} [at]
 */
export function run(p, always, at) {
  p.catch((/** @type {Error} */ e) => void sayAt(at, e.message, { cause: e })).finally(() => {
    always?.();
    page.render();
  });
}
