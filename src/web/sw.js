// @ts-check
// Keeps on the device the last desk it saw, to show it when the computer does not answer (off or
// asleep). Network first, always: the saved copy is used only when the request fails, and it is read
// only, since an answer needs the computer. A device that entered the PIN keeps it only while that
// unlock lasts: the copy is deleted when the device learns the unlock ended, and never served after.
// A module worker (registered with type "module", saved.js), so it shares the desk's rules with the server.
/// <reference lib="webworker" />
import { describeError } from "./error-rules.js";
import { LOCKED_HEADER, SAVED_AT_HEADER, UNLOCK_ENDS_HEADER } from "./headers.js";
import { dropCaches, SAVED_CACHE as CACHE } from "./saved.js";
import { REVIEW_ROUND_HEADER, reviewDocument, reviewHeaders } from "./review-rules.js";
import { applyOps, mapView, readReviewOp } from "./review-ops.js";

const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
/** A computer asleep leaves requests hanging, not failing: past this the saved copy answers. */
const NO_ANSWER_MS = 5000;
/** What Tailscale Serve answers when the computer is up and the desk is not. */
const DESK_DOWN = new Set([502, 503, 504]);
/** The page, its files, the state, conversations and images: what the desk needs to draw itself; and
 * each review's page and saved state, to open it offline. The event stream (/api/events) is not among
 * them: it always goes to the network and is never kept. */
const KEPT = /^\/(?:|[\w-]+\.(?:js|css|svg|png|webmanifest)|api\/state|api\/history|api\/sessions\/[\w-]+\/messages|images\/[\w.-]+|review\/[\w-]+\/raw|api\/reviews\/[\w-]+\/state)$/;
/** A review's page as the desk serves it (src/server: the review routes), built here from its kept parts when the computer does not answer. */
const REVIEW_PAGE = /^\/review\/([\w-]+)$/;
const REVIEW_STATE = /^\/api\/reviews\/([\w-]+)\/state$/;

/**
 * A failure of the worker: on its console, and to one open page (the focused one, else a visible one,
 * else the first open), which keeps it in the desk's error log (app.js), since nobody reads a phone's
 * worker console; one page, so N tabs do not log it N times. Every failure but one is told, clearing old notifications too whatever
 * the push said: deleting the saved desk once locked or once the PIN ended, when the desk refuses the
 * pages' posts. @param {string} what @param {unknown} error
 */
function failed(what, error) {
  console.error(`agent-desk: ${what}:`, error);
  const why = describeError(error);
  // Never throws, not even at once: whoever reports must not fail for it.
  Promise.resolve()
    .then(() => sw.clients.matchAll({ type: "window" }))
    .then((open) => (open.find((c) => c.focused) ?? open.find((c) => c.visibilityState === "visible") ?? open[0])?.postMessage({ error: `service worker: ${what}: ${why}` }))
    .catch((/** @type {unknown} */ e) => console.error("agent-desk: could not tell the pages of a failure:", e)); // the console has the failure already
}

sw.addEventListener("install", () => sw.skipWaiting());
sw.addEventListener("activate", (e) => e.waitUntil(Promise.all([sw.clients.claim(), dropCaches(CACHE)])));
sw.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== sw.location.origin) return;
  const review = REVIEW_PAGE.exec(url.pathname)?.[1];
  const saving = REVIEW_STATE.exec(url.pathname)?.[1];
  if (e.request.method === "POST" && saving) return e.respondWith(saveReview(e.request, saving));
  if (e.request.method !== "GET") return;
  if (review) return e.respondWith(networkOrSaved(e, url.pathname, () => reviewOffline(review)));
  if (url.pathname === "/" && e.request.mode === "navigate") return e.respondWith(deskPage(e));
  if (KEPT.test(url.pathname)) e.respondWith(networkOrSaved(e, url.pathname));
});

/** Why the desk cannot be shown, on a page of the worker's own: the browser's error page says nothing of what to check. */
const UNREACHABLE = {
  offline: ["Can't reach the computer", "Check that Tailscale is connected on this device and that the computer is on."],
  asleep: ["The computer does not answer", "It may be asleep, or its Tailscale off. Waiting for it."],
  down: ["The desk is not running", "The computer answers, the desk on it does not: start it there."],
};
/** The page, or the saved desk, or why neither can be shown; no saved copy means none to show meanwhile. @param {FetchEvent} e */
async function deskPage(e) {
  const stop = new AbortController();
  const answer = networkOrSaved(e, "/", savedCopy, stop.signal);
  answer.catch(() => {}); // answered by the page below meanwhile: a later failure has nobody waiting
  try {
    // A little past the wait for the network, so a saved copy answers first when there is one.
    const res = await Promise.race([answer, new Promise((/** @type {(v: null) => void} */ done) => setTimeout(() => done(null), NO_ANSWER_MS + 500))]);
    if (!res) {
      stop.abort();
      return unreachable("asleep");
    }
    return DESK_DOWN.has(res.status) ? unreachable("down") : res;
  } catch {
    return unreachable("offline");
  }
}
/** Fixed text, no session's: it tries again on its own every 10 s, and on a tap. @param {keyof typeof UNREACHABLE} why */
function unreachable(why) {
  const [title, text] = UNREACHABLE[why];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="10"><title>Agent Desk: ${title}</title><style>
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
main { max-width: 26rem; padding: 24px; display: grid; gap: 12px; }
h1 { font-size: 1.25rem; margin: 0; }
p { margin: 0; opacity: .8; }
a { justify-self: start; padding: 10px 16px; border-radius: 8px; border: 1px solid; color: inherit; text-decoration: none; }
</style></head><body><main data-unreachable="${why}"><h1>${title}</h1><p>${text}</p><p>This device has no saved copy of the desk to show meanwhile.</p><a href="/">Try again</a></main></body></html>`;
  return new Response(html, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

/**
 * @param {FetchEvent} e @param {string} key
 * @param {(key: string) => Promise<Response | undefined>} [saved] what answers when the network does not: the copy kept for `key`, or one built
 * @param {AbortSignal} [stop] the caller gave up on the answer
 */
async function networkOrSaved(e, key, saved = savedCopy, stop) {
  const { request } = e;
  // Given up on, a hung request is ended: the browser would hold later ones to the same address behind it.
  const giveUp = new AbortController();
  request.signal.addEventListener("abort", () => giveUp.abort());
  stop?.addEventListener("abort", () => giveUp.abort());
  const era = forgotten;
  const network = fetch(request, { signal: giveUp.signal }).then(async (res) => {
    // The PIN page is not the desk, and says this device's unlock ended: what it kept goes too.
    // Not at an answer read late (the computer asleep), all it kept then gone since: what it has is a newer unlock's.
    // A failed delete is logged, not thrown: thrown, it would have the saved copy answer instead of the PIN page.
    if (res.headers.has(LOCKED_HEADER)) {
      if (era === forgotten) await forget().catch((error) => console.error("agent-desk: could not delete the saved desk once locked:", error));
    } else if (res.ok && !unlockEnded(res) && saved === savedCopy) {
      // Kept as it arrives, not before answering: the computer answered, and a slow link may take long to carry it all.
      const keeping = keep(key, res.clone(), era);
      try {
        e.waitUntil(keeping);
      } catch {
        // Answered late, after the saved copy: the event is over, the copy is kept all the same unless the worker stops first.
      }
    }
    return res;
  });
  network.catch(() => {}); // a late failure, once the saved copy has answered: nobody waits for it
  try {
    const first = await Promise.race([network, new Promise((/** @type {(v: undefined) => void} */ done) => setTimeout(done, NO_ANSWER_MS))]);
    if (first && !DESK_DOWN.has(first.status)) return first;
    const copy = await saved(key);
    if (copy && !first) giveUp.abort();
    return copy ?? first ?? (await network);
  } catch (error) {
    const copy = await saved(key);
    if (copy) return copy;
    throw error;
  }
}

/** One change of the kept reviews at a time: two saves must not read the same copy and each drop the other's change. */
let reviewsKept = Promise.resolve();

/**
 * A review's changes go to the desk; this device's copy of its saved state takes them too (sent or
 * not), so the review opened offline shows them. A change the desk refused is not kept, nor one it
 * had applied already (`again`: sent again, its answer lost), which the copy took when it first went.
 * @param {Request} request @param {string} id
 */
async function saveReview(request, id) {
  const sent = await request.clone().json();
  const era = forgotten;
  /** @type {Response | undefined} */
  let res;
  try {
    res = await fetch(request);
  } finally {
    const reply = res?.ok ? await res.clone().json() : {};
    if ((!res || res.ok || DESK_DOWN.has(res.status)) && reply.again !== true) {
      const change = (reviewsKept = reviewsKept.then(() => keepChanges(id, sent, reply.rev, era)));
      // Logged, not thrown: the desk's answer, or its absence, is what the page must hear.
      await change.catch((error) => failed(`could not keep review ${id}'s changes on this device`, error));
    }
  }
  return res;
}

/** @param {string} id @param {{ ops?: unknown, summary?: unknown }} sent @param {unknown} rev @param {number} era `forgotten` when the change left */
async function keepChanges(id, sent, rev, era) {
  const key = `/api/reviews/${id}/state`;
  const cache = await caches.open(CACHE);
  if (era !== forgotten) return; // every copy deleted since the change left: nothing to keep up to date
  const kept = await savedCopy(key, cache);
  if (!kept) return; // never opened on this device: nothing to keep up to date
  const state = await kept.json();
  const data = new Map(Object.entries(/** @type {Record<string, string>} */ (state.data ?? {})));
  // What the page sent, which the desk took (or will check when it answers): an operation that does not read changes nothing here.
  applyOps(mapView(data), (Array.isArray(sent.ops) ? sent.ops : []).flatMap((o, i) => {
    const read = readReviewOp(o, `ops[${i}]`);
    return "op" in read ? [read.op] : [];
  }));
  state.data = Object.fromEntries(data);
  if (typeof sent.summary === "string") state.summary = sent.summary || undefined;
  // What the marks read as is the desk's to build: a stale reading must not be shown offline.
  if (Array.isArray(sent.ops) && sent.ops.length) delete state.options;
  if (typeof rev === "number") state.rev = rev;
  const headers = new Headers(kept.headers);
  if (era === forgotten) await cache.put(key, new Response(JSON.stringify(state), { status: 200, headers }));
}

/**
 * A review's page built from what this device kept: its page, the shim and its saved state, injected as
 * the desk injects them, under the same headers. None while one of them is missing or its unlock ended.
 * @param {string} id
 */
async function reviewOffline(id) {
  const [raw, shim, state] = await Promise.all([savedCopy(`/review/${id}/raw`), savedCopy("/review-shim.js"), savedCopy(`/api/reviews/${id}/state`)]);
  if (!raw || !shim || !state) return undefined;
  // The round of this copy of the page, as it came; a copy kept before pages said theirs leaves it to the desk page.
  const round = Number(raw.headers.get(REVIEW_ROUND_HEADER));
  const html = reviewDocument(await raw.text(), /** @type {import("../core/protocol.ts").ReviewState} */ (await state.json()), await shim.text(), Number.isSafeInteger(round) && round >= 1 ? round : undefined);
  const headers = new Headers(reviewHeaders(sw.location.origin));
  const ends = raw.headers.get(UNLOCK_ENDS_HEADER);
  if (ends !== null) headers.set(UNLOCK_ENDS_HEADER, ends);
  return new Response(html, { status: 200, headers });
}

/**
 * The copy saved for `key`; none once its unlock has ended, and then every copy is deleted.
 * @param {string} key @param {Cache} [cache] the saved cache already opened, read instead of the one under its name now
 */
async function savedCopy(key, cache) {
  const saved = await (cache ? cache.match(key) : caches.match(key, { cacheName: CACHE }));
  if (!saved || !unlockEnded(saved)) return saved;
  await forget();
  return undefined;
}

/** Whether the unlock an answer was given under has ended; an unreadable end counts as ended. @param {Response} res */
function unlockEnded(res) {
  const ends = res.headers.get(UNLOCK_ENDS_HEADER);
  return ends !== null && !(Number(ends) > Date.now());
}

/** How many times every copy was deleted: an answer whose request left before a deletion is not kept after it. */
let forgotten = 0;

/** Deletes every copy this device kept of the desk. */
async function forget() {
  forgotten++;
  await caches.delete(CACHE);
}

/**
 * Logged, not thrown: the page already has the desk's answer, only this device's copy of it is older.
 * @param {string} key @param {Response} res @param {number} era `forgotten` when its request left
 */
async function keep(key, res, era) {
  try {
    // Opened first and checked last: a deletion before the put stops it, one during it takes the copy with the cache.
    const cache = await caches.open(CACHE);
    const copy = await stamped(res);
    if (era === forgotten) await cache.put(key, copy);
  } catch (error) {
    failed(`could not keep ${key} on this device`, error);
  }
}

/** A copy that says when it was saved, so the page can tell the developer how old it is. @param {Response} res */
async function stamped(res) {
  const headers = new Headers(res.headers);
  headers.set(SAVED_AT_HEADER, new Date().toISOString());
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers });
}

// A push says only how many questions and new review rounds wait (src/server/push.ts); what they are is read in the desk.
sw.addEventListener("push", (e) => {
  /** @type {{ count?: unknown, pinEnded?: unknown }} */
  let message = {};
  try {
    message = e.data?.json() ?? {};
  } catch {
    message = {}; // an unreadable payload still says something waits: iOS requires a notification for every push
  }
  const pinEnded = message.pinEnded === true;
  const count = Number(message.count) || 0;
  const body = pinEnded ? "Enter the PIN to keep getting notifications" : count > 1 ? `${count} need you` : "Something needs you";
  e.waitUntil(
    Promise.all([
      replaceNotification(body),
      // The number is a nicety: a browser that refuses it still shows the notification.
      count > 0 && "setAppBadge" in sw.navigator ? sw.navigator.setAppBadge(count).catch(() => {}) : null,
      // Logged, not thrown: the notice must still show, since iOS requires a notification for every push.
      pinEnded ? forget().catch((error) => console.error("agent-desk: could not delete the saved desk after the PIN ended:", error)) : null,
    ]),
  );
});

/**
 * Leaves one notification on the screen. iOS stacks them whatever their `tag` (WebKit bug 258922), and a
 * same-tag one drops the older from getNotifications while it stays on screen, out of reach: so no tag.
 * @param {string} body
 */
async function replaceNotification(body) {
  try {
    for (const old of await sw.registration.getNotifications()) old.close();
  } catch (error) {
    failed("could not clear the previous notifications", error); // old ones stay on screen; iOS still requires a notification for this push
  }
  await sw.registration.showNotification("Agent Desk", { body, icon: "/icon-192.png" });
}

sw.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    sw.clients.matchAll({ type: "window" }).then(async (open) => {
      if (!open[0]) return sw.clients.openWindow("/#needs");
      await open[0].focus();
      open[0].postMessage({ show: "needs" });
      return null;
    }),
  );
});
