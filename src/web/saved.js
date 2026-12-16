// @ts-check
// The copy of the desk a device keeps, to show it when the computer does not answer: the service
// worker (sw.js) keeps it, and the page registers that worker here; both name its cache, and delete
// the copies, from here.

/** Where the service worker keeps that copy; a cache of any other name is an earlier worker's, whose copies do not say when their unlock ends. */
export const SAVED_CACHE = "agent-desk-2";

/** Why the worker last failed to register on this device: said once, not at every load. */
const FAILED_KEY = "agent-desk:no-saved-desk";
/** Why the worker last failed to register on this device, if it did. */
export const registerFailure = () => localStorage.getItem(FAILED_KEY) ?? undefined;

/**
 * Registers the worker as the module it is. A browser that cannot run it as one keeps the classic
 * worker an earlier desk registered, which would serve its own old review shim: its copies, under any
 * name it used, are deleted first (with no worker, nothing deletes them when the unlock ends), then it
 * is unregistered, and a page it still controls reloads without it, so it saves nothing more.
 * @param {(reason: string) => void} say
 */
export async function keepSavedDesk(say) {
  const failed = await navigator.serviceWorker.register("/sw.js", { type: "module" }).then(
    () => null,
    (/** @type {Error} */ e) => e,
  );
  if (!failed) return localStorage.removeItem(FAILED_KEY);
  await dropCaches();
  const earlier = await navigator.serviceWorker.getRegistration();
  if (earlier) await earlier.unregister();
  if (earlier && navigator.serviceWorker.controller) return location.reload();
  if (localStorage.getItem(FAILED_KEY) === failed.message) return;
  localStorage.setItem(FAILED_KEY, failed.message);
  say(failed.message);
}

/**
 * Deletes every cache of the desk's origin but `kept`: also those of earlier workers, under whatever
 * name they used.
 * @param {string} [kept]
 */
export async function dropCaches(kept) {
  for (const name of await caches.keys()) if (name !== kept) await caches.delete(name);
}
